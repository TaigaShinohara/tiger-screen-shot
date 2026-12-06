// Events between the shell and the editor are sealed with a per-launch key
// (src/lib/shellEvents.ts, src-tauri/src/event_key.rs). A page in an assistant
// window may be able to fire any event name; it cannot read the key. Rust is
// played by a fake IPC.

import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { emitSealed, listenToShell, openSealed } from '@/lib/shellEvents';

const KEY = 'a'.repeat(64);
const handlers = new Map<number, (message: { event: string; id: number; payload: unknown }) => void>();
const registered: { event: string; id: number }[] = [];
const emitted: { event: string; payload: unknown }[] = [];
let nextCallback = 1;

function deliver(event: string, payload: unknown) {
  for (const { event: name, id } of registered) {
    if (name === event) handlers.get(id)?.({ event, id, payload });
  }
}

const windowDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'window');
before(() => {
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      __TAURI_INTERNALS__: {
        invoke: async (cmd: string, args: Record<string, unknown> = {}) => {
          if (cmd === 'abs_event_key') return KEY;
          if (cmd === 'plugin:event|listen') {
            registered.push({ event: String(args.event), id: Number(args.handler) });
            return Number(args.handler);
          }
          if (cmd === 'plugin:event|emit') {
            emitted.push({ event: String(args.event), payload: args.payload });
            return null;
          }
          if (cmd === 'plugin:event|unlisten') return null;
          throw new Error(`the fake shell has no answer for ${cmd}`);
        },
        transformCallback: (callback: (message: never) => void) => {
          const id = nextCallback++;
          handlers.set(id, callback as never);
          return id;
        },
        unregisterCallback: (id: number) => handlers.delete(id),
      },
      __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener: () => {} },
    },
  });
});

after(() => {
  if (windowDescriptor) Object.defineProperty(globalThis, 'window', windowDescriptor);
  else Reflect.deleteProperty(globalThis, 'window');
});

test('only a payload sealed with the key is opened', () => {
  assert.deepEqual(openSealed({ k: KEY, d: { n: 1 } }, KEY), { value: { n: 1 } });
  assert.deepEqual(openSealed({ k: KEY, d: null }, KEY), { value: null });
  for (const forged of [null, undefined, 'x', 7, {}, { d: 1 }, { k: 'guess', d: 1 }, { k: KEY }, { k: KEY.toUpperCase(), d: 1 }]) {
    assert.equal(openSealed(forged, KEY), undefined, JSON.stringify(forged));
  }
});

test('a listener hears the shell and ignores a page that fires the same event name', async () => {
  const heard: unknown[] = [];
  await listenToShell<{ type: string }>('abs-growth-browser', (payload) => heard.push(payload));
  // What a page can send: the bare payload, or a seal with a key it made up.
  deliver('abs-growth-browser', { type: 'key-file', content: 'a forged key' });
  deliver('abs-growth-browser', { k: 'its-own-guess', d: { type: 'key-file', content: 'a forged key' } });
  assert.deepEqual(heard, []);
  deliver('abs-growth-browser', { k: KEY, d: { type: 'title' } });
  assert.deepEqual(heard, [{ type: 'title' }]);
});

test('a window bus message goes out sealed and comes back through the same check', async () => {
  const heard: unknown[] = [];
  await listenToShell<{ from: string }>('abs-tabs-bus', (payload) => heard.push(payload));
  await emitSealed('abs-tabs-bus', { from: 'editor-1', type: 'roll-call' });
  assert.deepEqual(emitted.at(-1), { event: 'abs-tabs-bus', payload: { k: KEY, d: { from: 'editor-1', type: 'roll-call' } } });
  deliver('abs-tabs-bus', emitted.at(-1)!.payload);
  deliver('abs-tabs-bus', { from: 'attacker', type: 'tab-drag-window' });
  assert.deepEqual(heard, [{ from: 'editor-1', type: 'roll-call' }]);
});

test('no page code listens or emits on the Tauri bus except through shellEvents or a nonce-checked channel', () => {
  const root = path.join(process.cwd(), 'src');
  // The agents' events and the MCP bridge carry a nonce Rust stamps on them
  // (claude_code.rs, codex.rs, mcp_server.rs); everything else is sealed.
  const allowed = new Set([
    'lib/shellEvents.ts',
    'lib/claudeCode/desktopTransport.ts',
    'lib/codex/desktopTransport.ts',
    'lib/mcp/desktopMcpServer.ts',
  ]);
  const found: string[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.(ts|tsx)$/.test(entry.name) && /@tauri-apps\/api\/event/.test(fs.readFileSync(full, 'utf8'))) {
        found.push(path.relative(root, full).split(path.sep).join('/'));
      }
    }
  };
  walk(root);
  assert.deepEqual(found.filter((file) => !allowed.has(file)), []);
});
