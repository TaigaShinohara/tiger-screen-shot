// Which pages the companion extension answers: the manifest is the list, a
// wildcard host never counts, and every origin but the shipped editor needs the
// user's yes.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  judgeOrigin,
  originOfMatch,
  originOfUrl,
  originsOfMatches,
  validateGenerate,
} from '../../extension/src/origins';

const manifest = JSON.parse(fs.readFileSync('extension/manifest.json', 'utf8'));
const listed = originsOfMatches(manifest.content_scripts[0].matches);

test('a match pattern is one exact origin, or nothing', () => {
  assert.equal(originOfMatch('https://editor.openscrgen.app/*'), 'https://editor.openscrgen.app');
  assert.equal(originOfMatch('http://localhost:9002/*'), 'http://localhost:9002');
  assert.equal(originOfMatch('https://*.github.io/*'), null);
  assert.equal(originOfMatch('*://*/*'), null);
  assert.equal(originOfMatch('<all_urls>'), null);
});

test('the shipped manifest lists no wildcard host and no localhost:3000', () => {
  for (const pattern of manifest.content_scripts[0].matches as string[]) {
    assert.notEqual(originOfMatch(pattern), null, `${pattern} is not one origin`);
  }
  assert.ok(!listed.includes('http://localhost:3000'));
  assert.ok(!listed.some((o) => o.endsWith('.github.io') && o.startsWith('https://*')));
});

test('origins come out of URLs the way the browser reports them', () => {
  assert.equal(originOfUrl('https://editor.openscrgen.app/x?y#z'), 'https://editor.openscrgen.app');
  assert.equal(originOfUrl('chrome-extension://abc/page.html'), null);
  assert.equal(originOfUrl('not a url'), null);
  assert.equal(originOfUrl(undefined), null);
});

test('judging an origin: refused, needs approval, allowed', () => {
  const policy = { listed, approved: ['http://localhost:9002'] };
  assert.equal(judgeOrigin('https://editor.openscrgen.app', policy), 'allowed');
  assert.equal(judgeOrigin('http://localhost:9002', policy), 'allowed');
  assert.equal(judgeOrigin('https://taigashinohara.github.io', policy), 'needs-approval');
  assert.equal(judgeOrigin('https://evil.github.io', policy), 'refused');
  assert.equal(judgeOrigin(null, policy), 'refused');
  // an approval stored for an origin the manifest no longer lists grants nothing
  assert.equal(judgeOrigin('https://evil.github.io', { listed, approved: ['https://evil.github.io'] }), 'refused');
});

test('a generate request is checked before it reaches an account', () => {
  const providers = ['claude', 'chatgpt'];
  const image = { fileName: 'a.png', dataUrl: 'data:image/png;base64,AAAA' };
  assert.deepEqual(validateGenerate({ provider: 'claude', prompt: 'hi', images: [image] }, providers), { ok: true });
  assert.equal(validateGenerate({ provider: 'bing', prompt: 'hi', images: [] }, providers).ok, false);
  assert.equal(validateGenerate({ provider: 'claude', prompt: '', images: [] }, providers).ok, false);
  assert.equal(validateGenerate({ provider: 'claude', prompt: 'x'.repeat(400_001), images: [] }, providers).ok, false);
  assert.equal(validateGenerate({ provider: 'claude', prompt: 'hi', images: Array(13).fill(image) }, providers).ok, false);
  assert.equal(
    validateGenerate({ provider: 'claude', prompt: 'hi', images: [{ fileName: 'a', dataUrl: 'javascript:alert(1)' }] }, providers).ok,
    false
  );
  assert.equal(validateGenerate(null, providers).ok, false);
});
