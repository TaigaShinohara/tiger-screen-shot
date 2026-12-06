import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createModel, insecureKeyProblem, listCompatibleModels } from '@/lib/ai/providers';

test('a key never goes over plain http to a public host', () => {
  assert.ok(insecureKeyProblem('http://api.example.com/v1', 'sk-test'));
  assert.ok(insecureKeyProblem('http://10.evil.com/v1', 'sk-test'), '10.evil.com is a name, not the 10.x range');
  assert.ok(insecureKeyProblem('http://203.0.113.9/v1', 'sk-test'));
  assert.equal(insecureKeyProblem('https://api.example.com/v1', 'sk-test'), null);
  // Local and LAN boxes have no certificate to offer, and no key is no problem.
  assert.equal(insecureKeyProblem('http://localhost:11434/v1', 'sk-test'), null);
  assert.equal(insecureKeyProblem('http://127.0.0.1:1234/v1', 'sk-test'), null);
  assert.equal(insecureKeyProblem('http://192.168.1.20:8000/v1', 'sk-test'), null);
  assert.equal(insecureKeyProblem('http://api.example.com/v1', ''), null);
  assert.equal(insecureKeyProblem('http://api.example.com/v1', 'no-key-required'), null);
});

test('http with a key is refused where the request would be made', async () => {
  assert.throws(
    () => createModel({ provider: 'openai', model: 'm', apiKey: 'sk-test', baseUrl: 'http://api.example.com/v1' } as never),
    /unencrypted/
  );
  await assert.rejects(listCompatibleModels({ baseUrl: 'http://api.example.com/v1', apiKey: 'sk-test' }), /unencrypted/);
});

test('the CLI treats only real addresses as this machine or its LAN', async () => {
  const { isLocalEndpoint } = await import('../../cli/src/commands/design');
  for (const url of ['http://localhost:11434/v1', 'http://127.0.0.1:8000', 'http://10.0.0.5/v1', 'http://192.168.1.2:1234', 'http://172.20.1.1/v1', 'http://[::1]:8000/v1', 'http://studio.local:8000']) {
    assert.equal(isLocalEndpoint(url), true, url);
  }
  for (const url of ['https://10.evil.com/v1', 'https://127.evil.example', 'https://192.168.evil.com', 'https://172.16.evil.org', 'https://api.example.com', 'https://172.32.0.1/v1', 'https://a.b.local']) {
    assert.equal(isLocalEndpoint(url), false, url);
  }
});
