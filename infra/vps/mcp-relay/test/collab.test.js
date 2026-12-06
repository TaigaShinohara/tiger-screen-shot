import test from 'node:test';
import assert from 'node:assert/strict';
import { createCollab, collabConfigFromEnv, frame } from '../src/collab.js';
import { startRelay, openWs, mintTicket, maskedFrame, until, request } from './helpers.js';

test('refuses to start without POCKETBASE_URL unless anonymous is switched on', () => {
  assert.throws(() => createCollab(collabConfigFromEnv({})), /POCKETBASE_URL/);
  assert.doesNotThrow(() => createCollab(collabConfigFromEnv({ COLLAB_ALLOW_ANONYMOUS: '1' })));
  assert.doesNotThrow(() => createCollab(collabConfigFromEnv({ POCKETBASE_URL: 'http://pb' })));
});

test('server frames: short, 16 bit and 64 bit lengths', () => {
  assert.deepEqual([...frame(0x1, 'hi')], [0x81, 2, 0x68, 0x69]);
  const mid = frame(0x1, Buffer.alloc(300));
  assert.equal(mid[1], 126);
  assert.equal(mid.readUInt16BE(2), 300);
  const big = frame(0x1, Buffer.alloc(70_000));
  assert.equal(big[1], 127);
  assert.equal(big.readUInt32BE(6), 70_000);
});

test('ticket: needs a signed-in caller', async () => {
  const s = await startRelay();
  try {
    assert.equal((await mintTicket(s.port, 'nope')).status, 401);
    const ok = await mintTicket(s.port, 'user-a', ['room1']);
    assert.equal(ok.status, 200);
    assert.match(ok.ticket, /^[a-f0-9]{48}$/);
  } finally { await s.close(); }
});

test('socket: refused without a ticket, accepted with one', async () => {
  const s = await startRelay();
  try {
    assert.equal((await openWs(s.port)).status, 401);
    assert.equal((await openWs(s.port, { path: '/collab?t=bogus' })).status, 401);
    const { ticket } = await mintTicket(s.port, 'user-a', ['r1']);
    const ws = await openWs(s.port, { path: `/collab?t=${ticket}` });
    assert.equal(ws.status, 101);
    ws.sendJson({ type: 'ping' });
    await until(() => ws.messages.some((m) => m.type === 'pong'));
    ws.close();
  } finally { await s.close(); }
});

test('ticket: a user holds at most five, the oldest is replaced', async () => {
  const s = await startRelay();
  try {
    const first = await mintTicket(s.port, 'user-a', ['r']);
    for (let i = 0; i < 5; i += 1) await mintTicket(s.port, 'user-a', ['r']);
    assert.equal((await openWs(s.port, { path: `/collab?t=${first.ticket}` })).status, 401);
    assert.equal(s.collab.stats().tickets, 5);
    // another user is not squeezed out
    const other = await mintTicket(s.port, 'user-b', ['r']);
    assert.equal((await openWs(s.port, { path: `/collab?t=${other.ticket}` })).status, 101);
  } finally { await s.close(); }
});

test('ticket: bad room lists are refused, and requireRoom insists on one', async () => {
  const s = await startRelay({ collab: { requireRoom: true } });
  try {
    assert.equal((await mintTicket(s.port, 'user-a')).status, 400);
    assert.equal((await mintTicket(s.port, 'user-a', Array.from({ length: 9 }, (_, i) => `r${i}`))).status, 400);
    assert.equal((await mintTicket(s.port, 'user-a', [''])).status, 400);
    assert.equal((await mintTicket(s.port, 'user-a', ['ok'])).status, 200);
  } finally { await s.close(); }
});

test('ticket: bound to its rooms, others are not joined', async () => {
  const s = await startRelay();
  try {
    const { ticket } = await mintTicket(s.port, 'user-a', ['mine']);
    const ws = await openWs(s.port, { path: `/collab?t=${ticket}` });
    ws.sendJson({ type: 'subscribe', topics: ['mine', 'theirs'] });
    await until(() => s.collab.stats().rooms === 1);
    ws.sendJson({ type: 'publish', topic: 'mine', data: 1 });
    await until(() => ws.messages.some((m) => m.type === 'publish' && m.topic === 'mine'));
    ws.sendJson({ type: 'publish', topic: 'theirs', data: 1 });
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(ws.messages.filter((m) => m.topic === 'theirs').length, 0);
    ws.close();
  } finally { await s.close(); }
});

test('rooms: two sockets in one room hear each other, outsiders do not', async () => {
  const s = await startRelay();
  try {
    const t1 = await mintTicket(s.port, 'user-a', ['room']);
    const t2 = await mintTicket(s.port, 'user-b', ['room']);
    const t3 = await mintTicket(s.port, 'user-c', ['other']);
    const a = await openWs(s.port, { path: `/collab?t=${t1.ticket}` });
    const b = await openWs(s.port, { path: `/collab?t=${t2.ticket}` });
    const c = await openWs(s.port, { path: `/collab?t=${t3.ticket}` });
    for (const [w, t] of [[a, 'room'], [b, 'room'], [c, 'other']]) w.sendJson({ type: 'subscribe', topics: [t] });
    await until(() => s.collab.stats().rooms === 2);
    a.sendJson({ type: 'publish', topic: 'room', hello: 'b' });
    const got = await until(() => b.messages.find((m) => m.hello === 'b'));
    assert.equal(got.clients, 2);
    // c is not in `room`, so its publish goes nowhere and a never hears it
    c.sendJson({ type: 'publish', topic: 'room', hello: 'inject' });
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(a.messages.filter((m) => m.hello === 'inject').length, 0);
    [a, b, c].forEach((w) => w.close());
  } finally { await s.close(); }
});

test('subscribe: a non-array topics value does not crash the process, a long list is dropped', async () => {
  const s = await startRelay({ collab: { pocketbaseUrl: '', allowAnonymous: true } });
  try {
    const ws = await openWs(s.port);
    assert.equal(ws.status, 101);
    ws.sendJson({ type: 'subscribe', topics: 5 });
    ws.sendJson({ type: 'subscribe', topics: { a: 1 } });
    ws.sendJson({ type: 'subscribe', topics: 'abc' });
    ws.sendJson({ type: 'subscribe', topics: Array.from({ length: 9 }, (_, i) => `t${i}`) });
    ws.sendJson({ type: 'ping' });
    await until(() => ws.messages.some((m) => m.type === 'pong'));
    assert.equal(s.collab.stats().rooms, 0);
    ws.sendJson({ type: 'subscribe', topics: Array.from({ length: 8 }, (_, i) => `t${i}`) });
    await until(() => s.collab.stats().rooms === 8);
    // a ninth topic in a later message is over the per-socket cap
    ws.sendJson({ type: 'subscribe', topics: ['t9'] });
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(s.collab.stats().rooms, 8);
    ws.close();
  } finally { await s.close(); }
});

test('sockets: per address, per user and total caps', async () => {
  const s = await startRelay({ collab: { maxSocketsPerIp: 2, maxSocketsPerUser: 3, maxSockets: 100 } });
  try {
    const mk = async (user, ip) => {
      const { ticket } = await mintTicket(s.port, user, ['r']);
      return openWs(s.port, { path: `/collab?t=${ticket}`, headers: { 'X-Forwarded-For': ip } });
    };
    const a1 = await mk('user-a', '1.1.1.1');
    const a2 = await mk('user-b', '1.1.1.1');
    assert.equal(a1.status, 101);
    assert.equal(a2.status, 101);
    assert.equal((await mk('user-c', '1.1.1.1')).status, 429);
    // user cap: three sockets from different addresses, the fourth is refused
    const u = [await mk('user-d', '2.2.2.1'), await mk('user-d', '2.2.2.2'), await mk('user-d', '2.2.2.3')];
    u.forEach((w) => assert.equal(w.status, 101));
    assert.equal((await mk('user-d', '2.2.2.4')).status, 429);
  } finally { await s.close(); }
});

test('sockets: total cap', async () => {
  const s = await startRelay({ collab: { pocketbaseUrl: '', allowAnonymous: true, maxSockets: 2, maxSocketsPerIp: 50 } });
  try {
    assert.equal((await openWs(s.port)).status, 101);
    assert.equal((await openWs(s.port)).status, 101);
    assert.equal((await openWs(s.port)).status, 429);
  } finally { await s.close(); }
});

test('origin list: a page from elsewhere is refused', async () => {
  const s = await startRelay({ collab: { pocketbaseUrl: '', allowAnonymous: true, allowedOrigins: ['https://good.example'] } });
  try {
    assert.equal((await openWs(s.port, { headers: { Origin: 'https://evil.example' } })).status, 403);
    assert.equal((await openWs(s.port, { headers: { Origin: 'https://good.example' } })).status, 101);
  } finally { await s.close(); }
});

test('frames: unmasked, reserved bits and oversize frames close the socket', async () => {
  const s = await startRelay({ collab: { pocketbaseUrl: '', allowAnonymous: true } });
  try {
    const unmasked = await openWs(s.port);
    unmasked.sendRaw(Buffer.from([0x81, 0x02, 0x68, 0x69]));
    await until(() => unmasked.isClosed());

    const rsv = await openWs(s.port);
    rsv.sendRaw(maskedFrame(0x1, Buffer.from('{}'), { rsv: 0x40 }));
    await until(() => rsv.isClosed());

    const big = await openWs(s.port);
    // claims 600KB; the server must close on the header, not wait for the bytes
    const header = Buffer.alloc(14);
    header[0] = 0x81; header[1] = 0x80 | 127; header.writeUInt32BE(600 * 1024, 6);
    big.sendRaw(header);
    await until(() => big.isClosed());

    const ctl = await openWs(s.port);
    ctl.sendRaw(maskedFrame(0x9, Buffer.alloc(200)));
    await until(() => ctl.isClosed());
  } finally { await s.close(); }
});

test('frames: ping is answered, fragmented text is joined, 16 bit lengths parse', async () => {
  const s = await startRelay({ collab: { pocketbaseUrl: '', allowAnonymous: true } });
  try {
    const ws = await openWs(s.port);
    const text = Buffer.from(JSON.stringify({ type: 'ping' }));
    ws.sendRaw(Buffer.concat([
      maskedFrame(0x1, text.subarray(0, 5), { fin: false }),
      maskedFrame(0x0, text.subarray(5)),
    ]));
    await until(() => ws.messages.some((m) => m.type === 'pong'));
    // a 300 byte JSON message uses the 16 bit length form
    ws.sendJson({ type: 'ping', pad: 'x'.repeat(300) });
    await until(() => ws.messages.filter((m) => m.type === 'pong').length === 2);
    ws.close();
  } finally { await s.close(); }
});

test('frames: a socket that talks too much is cut off', async () => {
  let t = 1_000_000;
  const s = await startRelay({ collab: { pocketbaseUrl: '', allowAnonymous: true }, collabDeps: { now: () => t } });
  try {
    const ws = await openWs(s.port);
    for (let i = 0; i < 260; i += 1) ws.sendJson({ type: 'ping' });
    await until(() => ws.isClosed());
  } finally { await s.close(); }
});

test('ticket requests are rate limited per address before the account check', async () => {
  let calls = 0;
  const s = await startRelay({ collabDeps: { fetch: async () => { calls += 1; return { ok: false }; } } });
  try {
    let last;
    for (let i = 0; i < 70; i += 1) last = await mintTicket(s.port, 'user-x', null, { 'X-Forwarded-For': '9.9.9.9' });
    assert.equal(last.status, 429);
    assert.ok(calls <= 60);
  } finally { await s.close(); }
});

test('healthz: public answer carries no counts', async () => {
  const s = await startRelay();
  try {
    const open = await request(s.port, { path: '/healthz', headers: { 'X-Forwarded-For': '8.8.8.8' } });
    assert.deepEqual(JSON.parse(open.text), { ok: true });
    const local = await request(s.port, { path: '/healthz' });
    assert.equal(JSON.parse(local.text).collab.auth, true);
  } finally { await s.close(); }
});
