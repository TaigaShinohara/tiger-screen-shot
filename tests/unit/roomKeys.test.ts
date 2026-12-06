import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { moveLegacyRoomKeys, parseRoomKeys, type LegacyRow, type RoomKeyMap } from '@/lib/collab/roomKeysCore';

const A = 'aaaaaaaaaaaaaaaaaaaaaa';
const B = 'bbbbbbbbbbbbbbbbbbbbbb';

function world(rows: LegacyRow[], opts: { writeOk?: boolean; dropWrite?: boolean; clearFails?: boolean } = {}) {
  const state = { store: {} as RoomKeyMap, rows: rows.map((r) => ({ ...r })) };
  const io = {
    readStore: () => ({ ...state.store }),
    writeStore: async (keys: RoomKeyMap) => {
      if (opts.writeOk === false) return false;
      if (!opts.dropWrite) state.store = { ...keys };
      return true;
    },
    rows: async () => state.rows.map((r) => ({ ...r })),
    clearRows: async (ids: string[]) => {
      if (opts.clearFails) throw new Error('db');
      for (const row of state.rows) if (ids.includes(row.projectId)) delete row.collabKey;
    },
  };
  return { state, io };
}

test('a legacy key is written, read back, and only then removed from its row', async () => {
  const { state, io } = world([{ projectId: 'p1', collabKey: A }]);
  assert.equal(await moveLegacyRoomKeys(io), 'moved');
  assert.deepEqual(state.store, { p1: A });
  assert.equal(state.rows[0].collabKey, undefined);
});

test('a store that refuses the write keeps the key on the row', async () => {
  const { state, io } = world([{ projectId: 'p1', collabKey: A }], { writeOk: false });
  assert.equal(await moveLegacyRoomKeys(io), 'failed');
  assert.equal(state.rows[0].collabKey, A);
});

test('a write that cannot be read back keeps the key on the row', async () => {
  const { state, io } = world([{ projectId: 'p1', collabKey: A }], { dropWrite: true });
  assert.equal(await moveLegacyRoomKeys(io), 'failed');
  assert.equal(state.rows[0].collabKey, A);
});

test('a row that cannot be cleared is retried, and the stored key is not replaced', async () => {
  const first = world([{ projectId: 'p1', collabKey: A }], { clearFails: true });
  assert.equal(await moveLegacyRoomKeys(first.io), 'failed');
  assert.deepEqual(first.state.store, { p1: A });
  first.state.store = { p1: B };
  const second = world([{ projectId: 'p1', collabKey: A }]);
  second.state.store = { p1: B };
  assert.equal(await moveLegacyRoomKeys(second.io), 'moved');
  assert.deepEqual(second.state.store, { p1: B });
  assert.equal(second.state.rows[0].collabKey, undefined);
});

test('running it again with nothing left does nothing', async () => {
  const { io } = world([{ projectId: 'p1' }]);
  assert.equal(await moveLegacyRoomKeys(io), 'none');
});

test('the stored map tolerates garbage and drops malformed keys', () => {
  assert.deepEqual(parseRoomKeys(null), {});
  assert.deepEqual(parseRoomKeys('not json'), {});
  assert.deepEqual(parseRoomKeys('[1]'), {});
  assert.deepEqual(parseRoomKeys(JSON.stringify({ p1: A, p2: 'short', p3: 5 })), { p1: A });
});

// Regression: the key is a secret. Only these files may name the row's field or
// the stored map; a bundle, export, backup, cloud save or log that starts reading
// it fails here, and has to be added on purpose.
test('only the room key modules touch the stored key', () => {
  const root = path.resolve('src');
  const allowed = new Set([
    'lib/collab/roomKeys.ts',
    'lib/collab/roomKeysCore.ts',
    'lib/collab/agent.ts',
    'lib/cloud/links.ts',
    'lib/secretStore.ts',
    'components/open-screenshot-generator/OpenScreenshotGeneratorLayout.tsx',
  ]);
  const hits: string[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.(ts|tsx)$/.test(entry.name)) {
        const rel = path.relative(root, full).split(path.sep).join('/');
        if (/collabKey|collab-room-keys/.test(fs.readFileSync(full, 'utf8')) && !allowed.has(rel)) hits.push(rel);
      }
    }
  };
  walk(root);
  assert.deepEqual(hits, []);
});

test('the key is never put in a query string or a log line', () => {
  const root = path.resolve('src/lib/collab');
  for (const name of fs.readdirSync(root)) {
    const text = fs.readFileSync(path.join(root, name), 'utf8');
    assert.doesNotMatch(text, /console\.\w+\([^)]*\bkey\b/, `${name} logs a key`);
    assert.doesNotMatch(text, /\?(k|key)=/, `${name} puts a key in a query`);
  }
});
