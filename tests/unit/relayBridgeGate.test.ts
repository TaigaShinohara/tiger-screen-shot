import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RELAY_CODE_TTL_MS, getRelayCode, isHandshake, refusedResponse, resetRelayCode } from '@/lib/mcp/relayBridge';

function fakeStorage() {
  const data = new Map<string, string>();
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    removeItem: (k: string) => void data.delete(k),
  };
}

test('saying hello needs no yes, a tool call does', () => {
  assert.equal(isHandshake({ jsonrpc: '2.0', id: 1, method: 'initialize' }), true);
  assert.equal(isHandshake({ jsonrpc: '2.0', method: 'notifications/initialized' }), true);
  assert.equal(isHandshake({ jsonrpc: '2.0', id: 2, method: 'tools/list' }), true);
  assert.equal(isHandshake({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'export_png' } }), false);
  assert.equal(isHandshake([{ method: 'ping' }, { method: 'tools/call' }]), false, 'one call in a batch gates the batch');
  assert.equal(isHandshake(null), false);
});

test('a refused call gets an error with its own id, a notification gets nothing', () => {
  assert.deepEqual(refusedResponse({ jsonrpc: '2.0', id: 7, method: 'tools/call' }), {
    jsonrpc: '2.0',
    id: 7,
    error: { code: -32001, message: 'The person using this tab did not allow an AI client to use it.' },
  });
  assert.equal(refusedResponse({ jsonrpc: '2.0', method: 'notifications/cancelled' }), null);
});

test('the link code is replaced after its time and when reset', () => {
  const store = fakeStorage();
  (globalThis as any).window = { localStorage: store };
  try {
    const first = getRelayCode(1_000);
    assert.match(first, /^[a-f0-9]{32}$/);
    assert.equal(getRelayCode(1_000 + RELAY_CODE_TTL_MS - 1), first, 'still the same inside its time');
    const second = getRelayCode(1_000 + RELAY_CODE_TTL_MS + 1);
    assert.notEqual(second, first, 'a new one after it');
    resetRelayCode();
    assert.notEqual(getRelayCode(2_000_000_000), second);
    // A code stored before expiry existed has no birth time and is replaced.
    store.setItem('osg-mcp-relay-code', 'a'.repeat(32));
    store.removeItem('osg-mcp-relay-code-at');
    assert.notEqual(getRelayCode(3_000_000_000), 'a'.repeat(32));
  } finally {
    delete (globalThis as any).window;
  }
});
