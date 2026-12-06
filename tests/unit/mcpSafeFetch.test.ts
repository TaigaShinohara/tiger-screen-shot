import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_IMAGE_BYTES,
  assertPublicUrl,
  blobFromBase64,
  dataUrlBytes,
  fetchBlobLimited,
  isPrivateHost,
  readLimited,
} from '@/lib/mcp/safeFetch';

test('private, loopback and link-local hosts are refused, public ones are not', () => {
  for (const host of [
    'localhost', 'app.localhost', 'printer.local', 'db.internal', '127.0.0.1', '127.1.2.3', '10.0.0.1', '172.16.0.1',
    '172.31.255.255', '192.168.1.1', '169.254.169.254', '0.0.0.0', '100.64.0.1', '[::1]', '::1', '[fe80::1]', '[fd00::1]',
    '[::ffff:127.0.0.1]', '[::ffff:7f00:1]', '2130706433', '0x7f.1', '224.0.0.1',
  ]) {
    assert.equal(isPrivateHost(host), true, host);
  }
  for (const host of ['example.com', '10.evil.com', '192.168.evil.com', '8.8.8.8', '172.32.0.1', '203.0.113.5', 'cdn.example.co.jp']) {
    assert.equal(isPrivateHost(host), false, host);
  }
});

test('assertPublicUrl takes only http(s) on a public host without credentials', () => {
  assert.doesNotThrow(() => assertPublicUrl('https://example.com/a.png'));
  for (const url of ['http://127.0.0.1:8722/x', 'http://[::1]/x', 'https://user:pw@example.com/', 'ftp://example.com/a', 'file:///etc/passwd', 'nope', 'http://169.254.169.254/latest/meta-data']) {
    assert.throws(() => assertPublicUrl(url), url);
  }
});

test('a data URL over the limit is refused before it is decoded', async () => {
  const big = `data:image/png;base64,${'A'.repeat(Math.ceil((MAX_IMAGE_BYTES * 4) / 3) + 8)}`;
  assert.ok(dataUrlBytes(big) > MAX_IMAGE_BYTES);
  await assert.rejects(fetchBlobLimited(big, { limit: MAX_IMAGE_BYTES, what: 'image', kind: 'image' }), /larger than 20MB/);
  await assert.rejects(blobFromBase64('A'.repeat(100), 'image/png', { limit: 10, what: 'image' }), /larger than/);
});

test('a body is cut off at the limit, by header and by the bytes that arrive', async () => {
  let cancelled = false;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      controller.enqueue(new Uint8Array(1024));
    },
    cancel() {
      cancelled = true;
    },
  });
  const endless = new Response(stream, { headers: { 'content-type': 'image/png' } });
  await assert.rejects(readLimited(endless, 4096, 'image'), /larger than/);
  assert.equal(cancelled, true, 'the transfer is stopped, not drained');

  const declared = new Response('x', { headers: { 'content-length': String(50 * 1024 * 1024) } });
  await assert.rejects(readLimited(declared, MAX_IMAGE_BYTES, 'image'), /larger than 20MB/);

  const small = await readLimited(new Response(new Uint8Array(100), { headers: { 'content-type': 'image/png' } }), 4096, 'image');
  assert.equal(small.size, 100);
  assert.equal(small.type, 'image/png');
});

test('the fetch goes to a public address only, and the type must match', async () => {
  const real = globalThis.fetch;
  const seen: string[] = [];
  try {
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      seen.push(String(input));
      return new Response(new Uint8Array(10), { headers: { 'content-type': 'text/html' } });
    }) as typeof fetch;
    await assert.rejects(fetchBlobLimited('http://127.0.0.1:8722/x', { limit: 100, what: 'image', kind: 'image' }), /local network/);
    assert.deepEqual(seen, [], 'nothing was sent to the private address');
    await assert.rejects(fetchBlobLimited('https://example.com/x', { limit: 100, what: 'image', kind: 'image' }), /not an image/);
  } finally {
    globalThis.fetch = real;
  }
});
