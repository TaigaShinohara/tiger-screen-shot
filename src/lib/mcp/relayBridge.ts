// The web half of the MCP server: connect this tab to the relay so an AI client
// can drive it.
//
// The desktop app opens a socket on 127.0.0.1 and Rust hands each JSON-RPC
// request to the webview. A browser tab can open no socket, so instead it dials
// out to the relay (infra/vps/mcp-relay) and holds an event stream open:
//
//     Claude Code ──POST /mcp/<code>──►  relay  ──SSE /tab/<code>──►  this tab
//                 ◄─────── JSON ───────        ◄── POST .../reply ───
//
// Everything below the transport is shared with the desktop path: the same
// protocol, the same tools, the same serial runner in front of runMcpRequest().
// Only the wire differs.
//
// With NEXT_PUBLIC_MCP_RELAY_URL unset the whole feature is off and nothing in
// here ever runs — same shape as NEXT_PUBLIC_DISCOVER_URL.

import { createSerialMcpRunner, type McpDesignApi } from '@/lib/mcp/desktopMcpServer';

/** Base URL of the relay, e.g. https://mcp.openscrgen.app. Empty = feature off. */
export const MCP_RELAY_URL = (process.env.NEXT_PUBLIC_MCP_RELAY_URL ?? '').trim().replace(/\/+$/, '');

/** Whether the web build can offer an MCP connection at all. */
export function relayConfigured(): boolean {
  return MCP_RELAY_URL.length > 0;
}

// The code is the whole credential, so it is generated here and kept here. It
// lives in localStorage rather than memory so that the URL a user pasted into
// their client config still works after a reload — a code that changed every
// refresh would make the feature useless.
const CODE_KEY = 'osg-mcp-relay-code';
const CODE_AT_KEY = 'osg-mcp-relay-code-at';
const ENABLED_KEY = 'osg-mcp-relay-enabled';

/**
 * How long a code lives. Whoever holds it can call every tool that is not the
 * desktop agent's, and it ends up in client configs, shell history and logs, so
 * it is not kept for ever: after this it is replaced, and the client needs the
 * new link. Disconnecting replaces it at once.
 */
export const RELAY_CODE_TTL_MS = 12 * 60 * 60 * 1000;

/** 128 bits of hex, replaced after RELAY_CODE_TTL_MS or on disconnect. */
export function getRelayCode(now = Date.now()): string {
  if (typeof window === 'undefined') return '';
  const existing = window.localStorage.getItem(CODE_KEY);
  const born = Number(window.localStorage.getItem(CODE_AT_KEY));
  // A code from before the expiry existed has no birth time: it counts as old.
  if (existing && /^[a-f0-9]{24,64}$/.test(existing) && Number.isFinite(born) && born > 0 && now - born < RELAY_CODE_TTL_MS) {
    return existing;
  }
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  const code = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  window.localStorage.setItem(CODE_KEY, code);
  window.localStorage.setItem(CODE_AT_KEY, String(now));
  return code;
}

/** Forget the current code so the next connection mints a new one. The way to
 *  revoke a link that got out. */
export function resetRelayCode(): void {
  if (typeof window === 'undefined') return;
  window.localStorage.removeItem(CODE_KEY);
  window.localStorage.removeItem(CODE_AT_KEY);
}

/** Methods a client sends to connect and look around, before it touches the design. */
const HANDSHAKE = new Set(['initialize', 'ping', 'tools/list', 'resources/list', 'prompts/list']);

/** Whether a request (or a batch) does nothing to the design or the tab: the client says hello and reads the tool list. */
export function isHandshake(message: unknown): boolean {
  const list = Array.isArray(message) ? message : [message];
  return list.every((entry) => {
    const method = (entry as { method?: unknown } | null)?.method;
    return typeof method === 'string' && (HANDSHAKE.has(method) || method.startsWith('notifications/'));
  });
}

/** The answer to a request the person in the tab did not allow. */
export function refusedResponse(message: unknown): unknown {
  const reply = (entry: unknown) => ({
    jsonrpc: '2.0',
    id: (entry as { id?: unknown } | null)?.id ?? null,
    error: { code: -32001, message: 'The person using this tab did not allow an AI client to use it.' },
  });
  if (Array.isArray(message)) return message.filter((entry) => (entry as { id?: unknown })?.id !== undefined).map(reply);
  return (message as { id?: unknown } | null)?.id === undefined ? null : reply(message);
}

/** The URL to paste into Claude Code, Cursor, VS Code or Claude Desktop. */
export function relayClientUrl(code: string): string {
  return `${MCP_RELAY_URL}/mcp/${code}`;
}

/** Opt-in, and it stays opt-in across reloads: nothing connects until asked. */
export function relayEnabled(): boolean {
  if (typeof window === 'undefined') return false;
  return window.localStorage.getItem(ENABLED_KEY) === '1';
}

export function setRelayEnabled(enabled: boolean): void {
  if (typeof window === 'undefined') return;
  if (enabled) window.localStorage.setItem(ENABLED_KEY, '1');
  else window.localStorage.removeItem(ENABLED_KEY);
}

export type RelayState = 'off' | 'connecting' | 'connected' | 'error';

/**
 * Hold the connection open until the returned function is called.
 *
 * EventSource reconnects on its own, so a dropped stream (relay restart, laptop
 * lid, flaky wifi) needs nothing here beyond reporting the state; the code and
 * therefore the client URL survive it.
 */
export function startRelayMcpBridge(options: {
  getApi: () => McpDesignApi | null;
  code: string;
  onState?: (state: RelayState) => void;
  /**
   * Asked once per connection, before the first call that does more than say
   * hello. The code alone is not enough: someone who read it from a log must
   * not get the design by holding it, so the person at the tab says yes. An
   * answer of false refuses every call until the connection is switched off.
   * Without this, nothing is let through.
   */
  authorize?: () => Promise<boolean>;
}): () => void {
  const { getApi, code, onState, authorize } = options;
  if (!relayConfigured() || !code || typeof window === 'undefined') return () => {};

  let closed = false;
  onState?.('connecting');

  // The relay lets a client have several calls in flight at once; the runner
  // puts them in one line so two writes cannot start from the same render.
  // Closing the connection also stops the calls still waiting in that line:
  // they get a null api, so none of them touches the design.
  const run = createSerialMcpRunner(getApi, { isOpen: () => !closed });
  let allowed: Promise<boolean> | null = null;
  const permitted = () => {
    if (!authorize) return Promise.resolve(false);
    allowed ??= authorize().catch(() => false);
    return allowed;
  };
  const source = new EventSource(`${MCP_RELAY_URL}/tab/${code}`);

  source.onopen = () => {
    if (!closed) onState?.('connected');
  };

  // EventSource retries by itself; readyState tells the two cases apart, and
  // CLOSED here means it gave up (a 4xx from the relay, typically).
  source.onerror = () => {
    if (closed) return;
    onState?.(source.readyState === EventSource.CLOSED ? 'error' : 'connecting');
  };

  source.onmessage = async (event) => {
    if (closed) return;
    let callId: string | undefined;
    let message: unknown;
    try {
      ({ callId, message } = JSON.parse(event.data));
    } catch {
      return;
    }
    if (!callId) return;

    // Nothing on the relay is the desktop app's own agent.
    const response =
      isHandshake(message) || (await permitted())
        ? await run(message as any, { agent: false })
        : refusedResponse(message);
    if (closed) return;
    try {
      await fetch(`${MCP_RELAY_URL}/tab/${code}/reply`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        // Deliberately not `keepalive: true`: that caps the body at 64KB, and
        // an export_png reply is a base64 image well past it.
        body: JSON.stringify({ callId, response }),
      });
    } catch {
      // The relay drops the call at its own deadline; the client sees a timeout
      // rather than a hang, and there is nothing useful to do from here.
    }
  };

  return () => {
    closed = true;
    source.close();
    onState?.('off');
  };
}
