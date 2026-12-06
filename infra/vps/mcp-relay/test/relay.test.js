import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { startRelay, request, openSse, until, CODE, CODE2 } from './helpers.js';

const rpc = (id, method = 'tools/list', params) => JSON.stringify({ jsonrpc: '2.0', id, method, params });
const post = (port, path, body, headers = {}) =>
  request(port, { method: 'POST', path, headers: { 'Content-Type': 'application/json', ...headers }, body });

/** A tab that answers every call with `result`. */
async function answeringTab(port, { path, headers }) {
  const sse = await openSse(port, { path, headers });
  const replyPath = headers ? '/tab/reply' : `${path}/reply`;
  let n = 0;
  const timer = setInterval(async () => {
    while (n < (sse.events?.length ?? 0)) {
      const ev = sse.events[n++];
      await post(port, replyPath, JSON.stringify({ callId: ev.callId, response: { jsonrpc: '2.0', id: ev.message.id, result: { echo: ev.message.method } } }), headers || {});
    }
  }, 10);
  return { sse, stop: () => { clearInterval(timer); sse.close(); } };
}

test('legacy path: a call reaches the tab and the answer comes back', async () => {
  const s = await startRelay();
  try {
    const tab = await answeringTab(s.port, { path: `/tab/${CODE}` });
    const res = await post(s.port, `/mcp/${CODE}`, rpc(7, 'tools/list'));
    assert.equal(res.status, 200);
    assert.equal(JSON.parse(res.text).result.echo, 'tools/list');
    tab.stop();
  } finally { await s.close(); }
});

test('header form: Bearer code for the client, X-Relay-Code for the tab', async () => {
  const s = await startRelay();
  try {
    const tab = await answeringTab(s.port, { path: '/tab', headers: { 'X-Relay-Code': CODE } });
    const res = await post(s.port, '/mcp', rpc(1, 'ping'), { Authorization: `Bearer ${CODE}` });
    assert.equal(JSON.parse(res.text).result.echo, 'ping');
    tab.stop();
  } finally { await s.close(); }
});

test('legacy paths can be switched off, the header form keeps working', async () => {
  const s = await startRelay({ relay: { legacyPaths: false } });
  try {
    assert.equal((await post(s.port, `/mcp/${CODE}`, rpc(1))).status, 410);
    assert.equal((await openSse(s.port, { path: `/tab/${CODE}` })).status, 410);
    const sse = await openSse(s.port, { path: '/tab', headers: { 'X-Relay-Code': CODE } });
    assert.equal(sse.status, 200);
    sse.close();
  } finally { await s.close(); }
});

test('a malformed code is refused without reading the body', async () => {
  const s = await startRelay();
  try {
    assert.equal((await post(s.port, '/mcp/nothex', rpc(1))).status, 404);
    assert.equal((await post(s.port, '/mcp', rpc(1))).status, 404);
    assert.equal((await post(s.port, '/tab/reply', '{}', { 'X-Relay-Code': 'zz' })).status, 404);
  } finally { await s.close(); }
});

test('no tab behind the code: a readable error, and nothing past a small read is accepted', async () => {
  const s = await startRelay();
  try {
    const res = await post(s.port, `/mcp/${CODE}`, rpc(3));
    assert.equal(res.status, 200);
    assert.match(JSON.parse(res.text).error.message, /No editor tab/);
    assert.equal(JSON.parse(res.text).id, 3);
    // 1MB for a code nobody holds: refused at the declared length, nothing buffered
    const big = await post(s.port, `/mcp/${CODE}`, 'x'.repeat(1024 * 1024));
    assert.equal(big.status, 413);
    assert.equal(s.relay.budget.used, 0);
  } finally { await s.close(); }
});

test('a body streamed without a connected tab is cut off at the small limit', async () => {
  const s = await startRelay();
  try {
    const status = await new Promise((resolve) => {
      const req = http.request({ host: '127.0.0.1', port: s.port, method: 'POST', path: `/mcp/${CODE}`, headers: { 'Transfer-Encoding': 'chunked' } }, (res) => { resolve(res.statusCode); res.resume(); });
      req.on('error', () => resolve('reset'));
      for (let i = 0; i < 40; i += 1) req.write('x'.repeat(1024));
      setTimeout(() => req.destroy(), 300);
    });
    assert.ok(status === 413 || status === 'reset', String(status));
    assert.equal(s.relay.budget.used, 0);
  } finally { await s.close(); }
});

test('reply for a tab that does not exist is not read', async () => {
  const s = await startRelay();
  try {
    const res = await post(s.port, `/tab/${CODE}/reply`, 'x'.repeat(5 * 1024 * 1024));
    assert.equal(res.status, 404);
    assert.equal(s.relay.budget.used, 0);
  } finally { await s.close(); }
});

test('ordinary calls are capped at the lower limit, upload_asset gets the larger one', async () => {
  const s = await startRelay({ relay: { maxBody: 64 * 1024, maxUploadBody: 512 * 1024 } });
  try {
    const tab = await answeringTab(s.port, { path: `/tab/${CODE}` });
    const filler = 'a'.repeat(200 * 1024);
    const plain = rpc(1, 'tools/call', { name: 'export_png', arguments: { pad: filler } });
    assert.equal((await post(s.port, `/mcp/${CODE}`, plain)).status, 413);
    const upload = rpc(2, 'tools/call', { name: 'upload_asset', arguments: { data: filler } });
    const ok = await post(s.port, `/mcp/${CODE}`, upload);
    assert.equal(ok.status, 200);
    const tooBig = rpc(3, 'tools/call', { name: 'upload_asset', arguments: { data: 'a'.repeat(600 * 1024) } });
    assert.equal((await post(s.port, `/mcp/${CODE}`, tooBig)).status, 413);
    // naming the tool late in the body does not earn the allowance
    const late = JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { pad: 'b'.repeat(8000), name: 'upload_asset', arguments: { data: filler } } });
    assert.equal((await post(s.port, `/mcp/${CODE}`, late)).status, 413);
    assert.equal(s.relay.budget.used, 0);
    tab.stop();
  } finally { await s.close(); }
});

test('the shared body budget turns away a flood with 503 and gives the bytes back', async () => {
  const s = await startRelay({ relay: { maxBody: 1024 * 1024, maxBodyBudget: 100 * 1024 } });
  try {
    const tab = await answeringTab(s.port, { path: `/tab/${CODE}` });
    const res = await post(s.port, `/mcp/${CODE}`, rpc(1, 'tools/call', { name: 'x', arguments: { pad: 'a'.repeat(300 * 1024) } }));
    assert.equal(res.status, 503);
    await until(() => s.relay.budget.used === 0);
    tab.stop();
  } finally { await s.close(); }
});

test('a second address cannot take over a code that has a live stream', async () => {
  const s = await startRelay();
  try {
    const owner = await openSse(s.port, { path: `/tab/${CODE}`, headers: { 'X-Forwarded-For': '1.1.1.1' } });
    assert.equal(owner.status, 200);
    const thief = await openSse(s.port, { path: `/tab/${CODE}`, headers: { 'X-Forwarded-For': '2.2.2.2' } });
    assert.equal(thief.status, 409);
    // the owner's other tab, same address, is fine
    const second = await openSse(s.port, { path: `/tab/${CODE}`, headers: { 'X-Forwarded-For': '1.1.1.1' } });
    assert.equal(second.status, 200);
    owner.close(); second.close();
    // once nobody is connected the code is free again
    await until(() => s.relay.tabs.size === 0);
    const later = await openSse(s.port, { path: `/tab/${CODE}`, headers: { 'X-Forwarded-For': '2.2.2.2' } });
    assert.equal(later.status, 200);
    later.close();
  } finally { await s.close(); }
});

test('connections per address: capped, and the limit leaves other addresses alone', async () => {
  const s = await startRelay({ relay: { maxStreamsPerIp: 3 } });
  try {
    const codes = ['a', 'b', 'c', 'd'].map((c) => c.repeat(24));
    const open = [];
    for (const c of codes.slice(0, 3)) open.push(await openSse(s.port, { path: `/tab/${c}`, headers: { 'X-Forwarded-For': '5.5.5.5' } }));
    open.forEach((o) => assert.equal(o.status, 200));
    assert.equal((await openSse(s.port, { path: `/tab/${codes[3]}`, headers: { 'X-Forwarded-For': '5.5.5.5' } })).status, 429);
    const other = await openSse(s.port, { path: `/tab/${codes[3]}`, headers: { 'X-Forwarded-For': '6.6.6.6' } });
    assert.equal(other.status, 200);
    [...open, other].forEach((o) => o.close());
  } finally { await s.close(); }
});

test('stream registrations per minute are limited per address', async () => {
  const s = await startRelay({ relay: { streamsPerMinute: 5, maxStreamsPerIp: 100 } });
  try {
    const statuses = [];
    for (let i = 0; i < 8; i += 1) {
      const code = String(i).repeat(24);
      const sse = await openSse(s.port, { path: `/tab/${code}`, headers: { 'X-Forwarded-For': '7.7.7.7' } });
      statuses.push(sse.status);
      sse.close();
    }
    assert.deepEqual(statuses, [200, 200, 200, 200, 200, 429, 429, 429]);
  } finally { await s.close(); }
});

test('the tab table cannot be filled past maxTabs', async () => {
  const s = await startRelay({ relay: { maxTabs: 2, maxStreamsPerIp: 100, streamsPerMinute: 100 } });
  try {
    const a = await openSse(s.port, { path: `/tab/${'1'.repeat(24)}` });
    const b = await openSse(s.port, { path: `/tab/${'2'.repeat(24)}` });
    const c = await openSse(s.port, { path: `/tab/${'3'.repeat(24)}` });
    assert.deepEqual([a.status, b.status, c.status], [200, 200, 503]);
    a.close(); b.close();
  } finally { await s.close(); }
});

test('guessing codes is rate limited per address', async () => {
  const s = await startRelay({ relay: { strangerPerMinute: 5 } });
  try {
    const out = [];
    for (let i = 0; i < 8; i += 1) {
      out.push((await post(s.port, `/mcp/${String(i).repeat(24)}`, rpc(1), { 'X-Forwarded-For': '3.3.3.3' })).status);
    }
    assert.equal(out.filter((x) => x === 429).length, 3);
    // a different address is unaffected
    assert.equal((await post(s.port, `/mcp/${CODE2}`, rpc(1), { 'X-Forwarded-For': '4.4.4.4' })).status, 200);
  } finally { await s.close(); }
});

test('a stream is closed at its maximum age so the tab reconnects', async () => {
  const s = await startRelay({ relay: { streamMaxAgeMs: 100 } });
  try {
    const sse = await openSse(s.port, { path: `/tab/${CODE}` });
    await until(() => sse.res.destroyed || sse.res.readableEnded);
    await until(() => s.relay.tabs.size === 0);
  } finally { await s.close(); }
});

test('healthz without the proxy header reports counts, with it only ok', async () => {
  const s = await startRelay();
  try {
    assert.deepEqual(JSON.parse((await request(s.port, { path: '/healthz', headers: { 'X-Forwarded-For': '1.2.3.4' } })).text), { ok: true });
    assert.equal(JSON.parse((await request(s.port, { path: '/healthz' })).text).tabs, 0);
  } finally { await s.close(); }
});

test('notifications are acknowledged, batches answered', async () => {
  const s = await startRelay();
  try {
    const tab = await answeringTab(s.port, { path: `/tab/${CODE}` });
    const note = await post(s.port, `/mcp/${CODE}`, JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }));
    assert.equal(note.status, 202);
    const batch = await post(s.port, `/mcp/${CODE}`, JSON.stringify([JSON.parse(rpc(1, 'a')), JSON.parse(rpc(2, 'b'))]));
    assert.equal(JSON.parse(batch.text).length, 2);
    tab.stop();
  } finally { await s.close(); }
});
