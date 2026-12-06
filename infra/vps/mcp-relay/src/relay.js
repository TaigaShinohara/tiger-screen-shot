// The MCP relay: a switchboard between an AI client and an open editor tab.
//
// The desktop app can host the MCP server itself — Rust opens a socket on
// 127.0.0.1 and hands each JSON-RPC request to the webview (see
// src-tauri/src/mcp_server.rs). A browser tab has no socket and cannot be
// dialled, so on the web that same bridge needs a meeting point with a public
// address. This is it, and it is the whole of it:
//
//     Claude Code ──POST /mcp ──────────►  relay  ──SSE /tab ──────►  editor tab
//                 ◄─────── JSON ───────        ◄── POST /tab/reply ───
//
// It holds no design state, parses no tool call and knows nothing about
// artboards. It matches a request to a stream by a code, waits for the answer,
// and hands it back. Every tool still runs in the tab, on the same code path
// the desktop app uses.
//
// The code is the only credential. The tab generates 128 bits of it, keeps it
// in localStorage and shows the client URL for you to paste; anyone without it
// can reach no tab at all, and the codes belonging to other people are not
// enumerable from here. That is a deliberately small security model for a
// deliberately small service: it grants no access to anything but one browser
// tab that is already open, and closing the tab ends it.
//
// Because the code is the credential, three things follow:
//
//   * Nothing is read from a caller before the code names a connected tab. A
//     guess costs the caller a small, bounded read and a rate-limit hit.
//   * A code with a live stream cannot be taken over from another address.
//   * The code travels in a header on the current routes. The path forms
//     (`/mcp/<code>`, `/tab/<code>`, `/tab/<code>/reply`) still work during the
//     migration and are switched off with RELAY_LEGACY_PATHS=0, because a path
//     lands in every proxy access log.
//
// No dependencies, on purpose. SSE plus POST needs nothing that node: does not
// already ship, so the image is FROM node + COPY, there is no lockfile to keep
// current and no build-time registry access.

import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { Gauge, RateLimiter, clientIp, isDirectLoopback } from './netutil.js';

const MiB = 1024 * 1024;

/** Read an integer setting, falling back to the default for anything unusable. */
function num(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

export function relayConfigFromEnv(env = process.env) {
  return {
    // An ordinary tool call is a few KB. This is the cap for everything except
    // `upload_asset`, which has its own allowance below.
    maxBody: num(env.MCP_MAX_BODY, 2 * MiB),
    // `upload_asset` sends a base64 image as a tool argument. Matches MAX_BODY
    // in mcp_server.rs. Only a request that names that tool, for a tab that is
    // connected, gets to this size.
    maxUploadBody: num(env.MCP_MAX_UPLOAD_BODY, 32 * MiB),
    // A reply carries an `export_png` result the same way. Only read for a
    // connected tab with a call in flight.
    maxReplyBody: num(env.MCP_MAX_REPLY_BODY, 32 * MiB),
    // What may be read from a request whose code names no connected tab: enough
    // for a JSON-RPC envelope, so the client still gets a readable error.
    maxStrangerBody: 16 * 1024,
    // All request bodies being read at once, across every caller.
    maxBodyBudget: num(env.MCP_BODY_BUDGET, 96 * MiB),
    callTimeoutMs: num(env.MCP_CALL_TIMEOUT_MS, 190_000),
    pingMs: 20_000,
    maxTabs: num(env.MCP_MAX_TABS, 500),
    maxInflightPerTab: 8,
    maxStreamsPerCode: 4,
    maxStreamsPerIp: num(env.MCP_MAX_STREAMS_PER_IP, 12),
    // A stream is closed after this long and the tab reconnects by itself.
    streamMaxAgeMs: num(env.MCP_STREAM_MAX_AGE_MS, 12 * 60 * 60_000),
    // Opening a stream, per address per minute.
    streamsPerMinute: num(env.MCP_STREAMS_PER_MINUTE, 30),
    // Requests per address per minute that name a code with no tab behind it.
    strangerPerMinute: num(env.MCP_STRANGER_PER_MINUTE, 30),
    // Calls per address per minute.
    callsPerMinute: num(env.MCP_CALLS_PER_MINUTE, 600),
    legacyPaths: env.RELAY_LEGACY_PATHS !== '0',
    trustProxy: env.RELAY_TRUST_PROXY !== '0',
  };
}

// What the tab is allowed to call itself. Hex, long enough to be unguessable,
// bounded so the key of a Map cannot be a megabyte of someone's choosing.
export const CODE_RE = /^[a-f0-9]{24,64}$/i;

// Native MCP clients send no Origin; browser-hosted ones do. Nothing here is
// protected by the browser's origin rules — the code is the whole credential —
// so a permissive policy costs nothing and keeps both working.
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Mcp-Session-Id, Mcp-Protocol-Version, Authorization, Last-Event-ID, X-Relay-Code',
  'Access-Control-Expose-Headers': 'Mcp-Session-Id',
  'Access-Control-Max-Age': '86400',
};

export function sendJson(res, status, body, extraHeaders) {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(text),
    ...CORS,
    ...extraHeaders,
  });
  res.end(text);
}

export function sendEmpty(res, status, extraHeaders) {
  res.writeHead(status, { ...CORS, ...extraHeaders });
  res.end();
}

function rpcError(id, code, message) {
  return { jsonrpc: '2.0', id: id ?? null, error: { code, message } };
}

/** A JSON-RPC message with a method and a real id expects an answer. Anything
 *  else (a notification, a stray response) is acknowledged and dropped —
 *  matches is_request() in mcp_server.rs. */
export function isRequest(msg) {
  return (
    msg && typeof msg === 'object' && !Array.isArray(msg) &&
    typeof msg.method === 'string' && msg.id !== undefined && msg.id !== null
  );
}

/**
 * The code a request presents, and how it presented it.
 *
 * Header forms win over the path. `Authorization: Bearer <code>` is what an MCP
 * client sends; `X-Relay-Code` is for the editor tab, whose fetch stream can set
 * a header where EventSource cannot.
 */
export function codeFromHeaders(req) {
  const custom = String(req.headers['x-relay-code'] || '').trim();
  if (custom) return custom;
  const auth = String(req.headers.authorization || '');
  const m = auth.match(/^Bearer\s+(\S+)$/i);
  return m ? m[1] : '';
}

/**
 * Read a body, refusing to hold more than `limit` bytes.
 *
 * `limitFor(prefix)` may raise the limit once the first bytes are in: the
 * upload allowance is granted only to a body that names `upload_asset` near its
 * start. `budget` is the shared pool of bytes all callers may hold at once.
 */
export function readBody(req, limit, { limitFor, budget, timeoutMs = 120_000 } = {}) {
  return new Promise((resolve, reject) => {
    let size = 0;
    let timer;
    let effective = limit;
    let checked = false;
    const chunks = [];
    let done = false;
    const release = () => {
      if (budget) budget.used -= size;
      size = 0;
    };
    const fail = (error) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      release();
      chunks.length = 0;
      reject(error);
    };
    // A sender that stops sending cannot hold what it has already sent forever.
    timer = setTimeout(() => {
      fail(Object.assign(new Error('body timed out'), { timedOut: true }));
      req.destroy();
    }, timeoutMs);
    timer.unref?.();
    // After a refusal the rest of the body is read and thrown away for a few
    // seconds rather than cutting the socket: a client that is cut off while it
    // is still writing sees a reset, not the status that explains it.
    const linger = () => {
      const kill = setTimeout(() => req.destroy(), 5_000);
      kill.unref?.();
      req.on('close', () => clearTimeout(kill));
    };
    const declared = Number(req.headers['content-length']);
    if (Number.isFinite(declared) && declared > Math.max(limit, limitFor ? limitFor.max : 0)) {
      fail(Object.assign(new Error('body too large'), { tooLarge: true }));
      linger();
      req.resume();
      return;
    }
    req.on('data', (chunk) => {
      if (done) return;
      size += chunk.length;
      if (budget) {
        budget.used += chunk.length;
        if (budget.used > budget.max) {
          fail(Object.assign(new Error('busy'), { busy: true }));
          linger();
          return;
        }
      }
      chunks.push(chunk);
      if (!checked && limitFor && size > limit) {
        // Past the ordinary limit: decide from what has arrived so far.
        checked = true;
        const prefix = Buffer.concat(chunks).subarray(0, 4096).toString('utf8');
        effective = limitFor(prefix, limit);
      }
      if (size > effective) {
        fail(Object.assign(new Error('body too large'), { tooLarge: true }));
        linger();
      }
    });
    req.on('end', () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      const text = Buffer.concat(chunks).toString('utf8');
      release();
      resolve(text);
    });
    req.on('error', fail);
    req.on('close', () => {
      if (!done && !req.complete) fail(new Error('aborted'));
    });
  });
}

export function createRelay(overrides = {}) {
  const config = { ...relayConfigFromEnv(), ...overrides };
  const { collab } = config;

  /**
   * code -> { streams, pending, ip }
   *
   * `streams` is a list rather than one socket because two editor tabs on the
   * same browser share a code (localStorage is per origin, not per tab).
   * Requests go to the newest one. `ip` is the address the first stream came
   * from: a stream from anywhere else is refused while any stream is live.
   */
  const tabs = new Map();
  const streamsByIp = new Gauge();
  const streamRate = new RateLimiter({ limit: config.streamsPerMinute, windowMs: 60_000 });
  const strangerRate = new RateLimiter({ limit: config.strangerPerMinute, windowMs: 60_000 });
  const callRate = new RateLimiter({ limit: config.callsPerMinute, windowMs: 60_000 });
  const budget = { used: 0, max: config.maxBodyBudget };
  let sessionSeq = 0;

  const ipOf = (req) => clientIp(req, config.trustProxy);

  function dropIfIdle(code, entry) {
    if (entry.streams.length === 0 && entry.pending.size === 0 && tabs.get(code) === entry) tabs.delete(code);
  }

  /** Live stream for a code, or undefined. Looking never creates an entry. */
  function liveEntry(code) {
    const entry = tabs.get(code);
    return entry && entry.streams.length > 0 ? entry : undefined;
  }

  /** Count a request that named a code with no tab, true while under the limit. */
  function strangerAllowed(req) {
    return strangerRate.hit(ipOf(req));
  }

  function openStream(code, req, res) {
    const ip = ipOf(req);
    if (!streamRate.hit(ip)) {
      return sendJson(res, 429, { error: 'too many connections, try later' }, { 'Retry-After': '60' });
    }
    if (streamsByIp.get(ip) >= config.maxStreamsPerIp) {
      return sendJson(res, 429, { error: 'too many connections from this address' }, { 'Retry-After': '30' });
    }
    let entry = tabs.get(code);
    if (entry && entry.streams.length > 0) {
      // The code already has a tab. A second stream from the same address is the
      // same person (another tab, or a reconnect before the old socket was
      // noticed to be dead); anything else is somebody who only knows the code.
      if (entry.ip !== ip) {
        return sendJson(res, 409, { error: 'this link is already connected from another address' });
      }
      if (entry.streams.length >= config.maxStreamsPerCode) {
        return sendJson(res, 429, { error: 'too many tabs on this link' });
      }
    } else if (!entry) {
      if (tabs.size >= config.maxTabs) return sendJson(res, 503, { error: 'too many connected tabs, try later' });
      entry = { streams: [], pending: new Map(), ip };
      tabs.set(code, entry);
    } else {
      entry.ip = ip;
    }

    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      // no-transform matters as much as no-cache: a proxy that gzips this stream
      // buffers it, and a buffered event stream is silence.
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
      ...CORS,
    });
    res.write(': connected\n\n');
    // Nagle would sit on the small frames this sends.
    req.socket.setNoDelay(true);
    // The stream is meant to be idle for long stretches; nothing may time it out.
    req.socket.setTimeout(0);

    entry.streams.push(res);
    streamsByIp.up(ip);

    const ping = setInterval(() => {
      if (!res.writableEnded) res.write(': ping\n\n');
    }, config.pingMs);
    // The tab reconnects by itself, so ending the stream is invisible to it.
    const expiry = setTimeout(() => {
      if (!res.writableEnded) res.end();
    }, config.streamMaxAgeMs);
    ping.unref?.();
    expiry.unref?.();

    let closed = false;
    const close = () => {
      if (closed) return;
      closed = true;
      clearInterval(ping);
      clearTimeout(expiry);
      streamsByIp.down(ip);
      const i = entry.streams.indexOf(res);
      if (i >= 0) entry.streams.splice(i, 1);
      dropIfIdle(code, entry);
    };
    res.on('close', close);
    res.on('error', close);
  }

  function pushToTab(entry, payload) {
    // Newest stream first: with two tabs open on one code, the one the user just
    // opened is the one they are looking at.
    for (let i = entry.streams.length - 1; i >= 0; i--) {
      const stream = entry.streams[i];
      if (stream.writableEnded) continue;
      stream.write(`data: ${JSON.stringify(payload)}\n\n`);
      return true;
    }
    return false;
  }

  async function handleReply(code, req, res) {
    // Checked before a byte of the body is read: a reply only means something
    // for a tab that is connected and waiting on a call.
    const entry = liveEntry(code);
    if (!entry || entry.pending.size === 0) {
      if (!entry && !strangerAllowed(req)) return sendJson(res, 429, { error: 'too many requests' }, { 'Retry-After': '60' });
      req.resume();
      return sendEmpty(res, entry ? 204 : 404);
    }
    let parsed;
    try {
      parsed = JSON.parse(await readBody(req, config.maxReplyBody, { budget }));
    } catch (e) {
      if (e?.busy) return sendJson(res, 503, { error: 'busy, try again' }, { Connection: 'close' });
      return sendJson(res, e?.tooLarge ? 413 : 400, { error: 'bad reply body' }, { Connection: 'close' });
    }
    const waiter = entry.pending.get(parsed?.callId);
    // A late reply (the call already timed out) is not an error worth reporting:
    // the client has moved on and the tab did nothing wrong.
    if (waiter) waiter.resolve(parsed.response);
    sendEmpty(res, 204);
  }

  function bridge(code, message) {
    const id = message.id ?? null;
    const entry = liveEntry(code);
    if (!entry) {
      return Promise.resolve(
        rpcError(id, -32000, 'No editor tab is connected to this link. Open the editor, then turn on the MCP connection from the MCP pill at the bottom right of the canvas.')
      );
    }
    if (entry.pending.size >= config.maxInflightPerTab) {
      return Promise.resolve(rpcError(id, -32000, 'too many requests in flight for this tab'));
    }

    const callId = randomUUID();
    return new Promise((resolve) => {
      const settle = (value) => {
        const waiter = entry.pending.get(callId);
        if (!waiter) return;
        clearTimeout(waiter.timer);
        entry.pending.delete(callId);
        dropIfIdle(code, entry);
        resolve(value);
      };

      const timer = setTimeout(
        () => settle(rpcError(id, -32001, `The editor tab did not answer within ${Math.round(config.callTimeoutMs / 1000)}s, so the call was dropped. Check that the tab is still open and try again.`)),
        config.callTimeoutMs
      );
      entry.pending.set(callId, { resolve: settle, timer });

      if (!pushToTab(entry, { callId, message })) {
        settle(rpcError(id, -32000, 'the editor tab disconnected'));
      }
    });
  }

  // The upload allowance goes to a body that names the tool in its first few KB.
  // JSON-RPC puts `params.name` ahead of `params.arguments`, and the arguments
  // are where the megabytes are.
  const uploadLimitFor = (prefix, limit) =>
    /"name"\s*:\s*"upload_asset"/.test(prefix) ? Math.max(limit, config.maxUploadBody) : limit;
  uploadLimitFor.max = config.maxUploadBody;

  async function handleMcp(code, req, res) {
    switch (req.method) {
      case 'OPTIONS':
        return sendEmpty(res, 204);
      // No server->client stream is ever opened, so there is nothing to GET.
      case 'GET':
        return sendEmpty(res, 405);
      // Session teardown is a no-op: all state lives in the tab.
      case 'DELETE':
        return sendEmpty(res, 200);
      case 'POST':
        break;
      default:
        return sendEmpty(res, 405);
    }

    const ip = ipOf(req);
    if (!callRate.hit(ip)) {
      req.resume();
      return sendJson(res, 429, rpcError(null, -32000, 'too many requests'), { 'Retry-After': '60' });
    }

    // The tab is looked up before the body is read. A code with no tab behind it
    // gets a small read, enough to answer in the caller's own request id.
    const connected = liveEntry(code);
    if (!connected && !strangerAllowed(req)) {
      req.resume();
      return sendJson(res, 429, rpcError(null, -32000, 'too many requests'), { 'Retry-After': '60' });
    }

    let raw;
    try {
      raw = connected
        ? await readBody(req, config.maxBody, { limitFor: uploadLimitFor, budget })
        : await readBody(req, config.maxStrangerBody, { budget });
    } catch (e) {
      if (e?.busy) return sendJson(res, 503, rpcError(null, -32000, 'busy, try again'), { Connection: 'close' });
      return sendJson(res, e?.tooLarge ? 413 : 400, rpcError(null, -32700, 'could not read request body'), { Connection: 'close' });
    }

    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return sendJson(res, 400, rpcError(null, -32700, 'invalid JSON'));
    }

    if (Array.isArray(parsed)) {
      // Batch: answer the requests, drop the notifications. Rare, but cheap.
      const out = [];
      for (const item of parsed) {
        if (isRequest(item)) out.push(await bridge(code, item));
      }
      return out.length ? sendJson(res, 200, out) : sendEmpty(res, 202);
    }

    if (!parsed || typeof parsed !== 'object') {
      return sendJson(res, 400, rpcError(null, -32600, 'invalid request'));
    }
    if (!isRequest(parsed)) return sendEmpty(res, 202);

    const response = await bridge(code, parsed);
    const headers = parsed.method === 'initialize' ? { 'Mcp-Session-Id': `osg-mcp-${++sessionSeq}` } : undefined;
    sendJson(res, 200, response, headers);
  }

  /**
   * Which of the relay's routes a path is, and the code in it if there is one.
   * `legacy` marks a code that came in the path.
   */
  function route(path) {
    let m;
    if (path === '/mcp') return { kind: 'mcp', code: '', legacy: false };
    if (path === '/tab') return { kind: 'tab', code: '', legacy: false };
    if (path === '/tab/reply') return { kind: 'reply', code: '', legacy: false };
    if ((m = path.match(/^\/mcp\/([^/]+)$/))) return { kind: 'mcp', code: m[1], legacy: true };
    if ((m = path.match(/^\/tab\/([^/]+)\/reply$/))) return { kind: 'reply', code: m[1], legacy: true };
    if ((m = path.match(/^\/tab\/([^/]+)$/))) return { kind: 'tab', code: m[1], legacy: true };
    return null;
  }

  const server = http.createServer((req, res) => {
    const path = (req.url || '/').split('?')[0].replace(/\/+$/, '') || '/';

    if (path === '/healthz') {
      // The public answer says only that the process is up. Counts of tabs and
      // rooms are for the operator, who reaches this from inside the container.
      if (isDirectLoopback(req)) {
        return sendJson(res, 200, { ok: true, tabs: tabs.size, collab: collab?.stats() ?? null });
      }
      return sendJson(res, 200, { ok: true });
    }

    // POST /collab/ticket, and nothing else. Answers false for every other path.
    if (collab && collab.handleHttp(req, res, { sendJson, sendEmpty })) return;

    const r = route(path);
    if (!r) return sendEmpty(res, 404);

    // The preflights are answered whatever the code: browsers ask first for
    // anything with a JSON content type or a custom header, and a non-2xx answer
    // means the real request never leaves the tab.
    if (req.method === 'OPTIONS') return sendEmpty(res, 204);

    if (r.legacy && !config.legacyPaths) {
      return sendJson(res, 410, { error: 'this link format is retired, update the editor and reconnect' });
    }
    const code = r.legacy ? r.code : codeFromHeaders(req);
    if (!CODE_RE.test(code)) {
      if (!strangerAllowed(req)) return sendJson(res, 429, { error: 'too many requests' }, { 'Retry-After': '60' });
      return sendJson(res, 404, r.kind === 'mcp' ? rpcError(null, -32000, 'unknown link') : { error: 'unknown link' });
    }

    switch (r.kind) {
      case 'mcp':
        return void handleMcp(code, req, res);
      case 'reply':
        // This POST is JSON, which is not a CORS-safelisted content type, so the
        // browser preflights it: that is the OPTIONS answer above.
        if (req.method !== 'POST') return sendEmpty(res, 405);
        return void handleReply(code, req, res);
      case 'tab':
        if (req.method !== 'GET') return sendEmpty(res, 405);
        return openStream(code, req, res);
      default:
        return sendEmpty(res, 404);
    }
  });

  // Node's default 5-minute request timeout would cut a slow tool call short at
  // the wrong end. The call has its own budget above.
  server.requestTimeout = 0;
  // A body that stops arriving is cut off, though: this bounds how long a slow
  // sender can hold the bytes it has already sent.
  server.headersTimeout = 30_000;
  server.maxHeadersCount = 64;
  server.maxRequestsPerSocket = 0;

  if (collab) collab.attach(server);

  function shutdown() {
    // End the streams first: they are long-lived by design, so close() on its
    // own would wait for every tab to leave.
    for (const entry of tabs.values()) for (const stream of entry.streams) stream.end();
    collab?.closeAll();
  }

  return { server, tabs, config, budget, shutdown };
}
