import http from 'node:http';
import crypto from 'node:crypto';
import { createCollab } from '../src/collab.js';
import { createRelay } from '../src/relay.js';

export const CODE = 'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6';
export const CODE2 = 'ffeeddccbbaa99887766554433221100';

/** A relay on a free port, with the collab server wired in. */
export async function startRelay({ relay = {}, collab = {}, collabDeps = {} } = {}) {
  const collabConfig = {
    pocketbaseUrl: 'http://pb.test',
    allowAnonymous: false,
    requireRoom: false,
    allowedOrigins: [],
    maxSockets: 2000,
    maxSocketsPerIp: 20,
    maxSocketsPerUser: 10,
    ticketsPerUser: 5,
    trustProxy: true,
    ...collab,
  };
  const fetchStub = async (url, init) => {
    const token = String(init?.headers?.Authorization || '').replace(/^Bearer /, '');
    if (!token.startsWith('user-')) return { ok: false };
    return { ok: true, json: async () => ({ id: token }) };
  };
  const c = createCollab(collabConfig, { fetch: fetchStub, ...collabDeps });
  const r = createRelay({ collab: c, ...relay });
  await new Promise((resolve) => r.server.listen(0, '127.0.0.1', resolve));
  const port = r.server.address().port;
  return {
    port,
    relay: r,
    collab: c,
    url: `http://127.0.0.1:${port}`,
    async close() {
      r.shutdown();
      r.server.closeAllConnections?.();
      await new Promise((resolve) => r.server.close(resolve));
    },
  };
}

/** Plain request, resolved with status, headers and body text. */
export function request(port, { method = 'GET', path = '/', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

/** An SSE stream, resolved once the headers are in. `events` fills as data arrives. */
export function openSse(port, { path, headers = {} }) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method: 'GET', path, headers }, (res) => {
      const events = [];
      let buf = '';
      res.setEncoding('utf8');
      if (res.statusCode !== 200) {
        let text = '';
        res.on('data', (c) => (text += c));
        res.on('end', () => resolve({ status: res.statusCode, text, close() {} }));
        return;
      }
      res.on('data', (chunk) => {
        buf += chunk;
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, i);
          buf = buf.slice(i + 2);
          if (block.startsWith('data: ')) events.push(JSON.parse(block.slice(6)));
        }
      });
      resolve({ status: 200, events, close: () => req.destroy(), res });
    });
    req.on('error', reject);
    req.end();
  });
}

export const until = async (fn, ms = 2000) => {
  const start = Date.now();
  while (Date.now() - start < ms) {
    const v = fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error('timed out');
};

/** A client WebSocket: masked frames out, unmasked frames in. */
export function openWs(port, { path = '/collab', headers = {} } = {}) {
  return new Promise((resolve) => {
    const key = crypto.randomBytes(16).toString('base64');
    const req = http.request({
      host: '127.0.0.1',
      port,
      path,
      headers: { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Key': key, 'Sec-WebSocket-Version': '13', ...headers },
    });
    req.on('upgrade', (res, socket) => {
      const messages = [];
      let closed = false;
      let buf = Buffer.alloc(0);
      socket.on('data', (chunk) => {
        buf = Buffer.concat([buf, chunk]);
        for (;;) {
          if (buf.length < 2) return;
          let len = buf[1] & 0x7f;
          let off = 2;
          if (len === 126) { len = buf.readUInt16BE(2); off = 4; }
          if (buf.length < off + len) return;
          const op = buf[0] & 0x0f;
          const payload = buf.subarray(off, off + len);
          buf = buf.subarray(off + len);
          if (op === 0x1) messages.push(JSON.parse(payload.toString('utf8')));
        }
      });
      socket.on('close', () => (closed = true));
      socket.on('error', () => (closed = true));
      resolve({
        status: 101,
        messages,
        isClosed: () => closed,
        sendJson: (obj) => socket.write(maskedFrame(0x1, Buffer.from(JSON.stringify(obj)))),
        sendRaw: (buf2) => socket.write(buf2),
        close: () => socket.destroy(),
      });
    });
    req.on('response', (res) => {
      resolve({ status: res.statusCode, messages: [], isClosed: () => true, close() {}, sendJson() {} });
      res.resume();
    });
    req.on('error', () => resolve({ status: 0, messages: [], isClosed: () => true, close() {}, sendJson() {} }));
    req.end();
  });
}

/** A client frame: masked, as the RFC requires. `fin` and `rsv` are tunable for the bad cases. */
export function maskedFrame(opcode, payload, { fin = true, rsv = 0 } = {}) {
  const mask = crypto.randomBytes(4);
  const len = payload.length;
  let header;
  if (len < 126) header = Buffer.from([0, 0x80 | len]);
  else if (len < 65536) { header = Buffer.alloc(4); header[1] = 0x80 | 126; header.writeUInt16BE(len, 2); }
  else { header = Buffer.alloc(10); header[1] = 0x80 | 127; header.writeUInt32BE(len, 6); }
  header[0] = (fin ? 0x80 : 0) | rsv | opcode;
  const body = Buffer.from(payload);
  for (let i = 0; i < body.length; i += 1) body[i] ^= mask[i & 3];
  return Buffer.concat([header, mask, body]);
}

export async function mintTicket(port, token, rooms, extraHeaders = {}) {
  const res = await request(port, {
    method: 'POST',
    path: '/collab/ticket',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...extraHeaders },
    body: rooms ? JSON.stringify({ rooms }) : undefined,
  });
  return { status: res.status, ...(res.text ? JSON.parse(res.text) : {}) };
}
