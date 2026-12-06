import test from 'node:test';
import assert from 'node:assert/strict';
import worker, { scopeFor } from '../src/index.js';

const state = (origin) => Buffer.from(JSON.stringify({ n: 'nonce', o: origin })).toString('base64url');
const prod = {
  GITHUB_CLIENT_ID: 'id',
  GITHUB_CLIENT_SECRET: 's',
  ALLOWED_ORIGINS: 'https://editor.openscrgen.app',
  PUBLIC_REPO_ORIGINS: 'https://editor.openscrgen.app',
};

const start = (env, origin, scope) =>
  worker.fetch(new Request(`https://w.example/start?state=${state(origin)}${scope ? `&scope=${encodeURIComponent(scope)}` : ''}`), env);

test('production refuses localhost', async () => {
  const res = await start(prod, 'http://localhost:9002', 'gist');
  assert.equal(res.status, 400);
});

test('the shipped wrangler.toml production vars hold no localhost', async () => {
  const { readFileSync } = await import('node:fs');
  const toml = readFileSync(new URL('../wrangler.toml', import.meta.url), 'utf8');
  const production = toml.slice(0, toml.indexOf('[env.dev]'));
  assert.ok(!/localhost|127\.0\.0\.1/.test(production.replace(/^#.*$/gm, '')));
  const dev = toml.slice(toml.indexOf('[env.dev.vars]'));
  assert.match(dev, /localhost:9002/);
});

test('the editor origin gets what it asks for, up to the wide scope', async () => {
  const wide = await start(prod, 'https://editor.openscrgen.app', 'gist public_repo');
  assert.equal(new URL(wide.headers.get('location')).searchParams.get('scope'), 'gist public_repo');
  const narrow = await start(prod, 'https://editor.openscrgen.app');
  assert.equal(new URL(narrow.headers.get('location')).searchParams.get('scope'), 'gist');
  const greedy = await start(prod, 'https://editor.openscrgen.app', 'repo delete_repo');
  assert.equal(new URL(greedy.headers.get('location')).searchParams.get('scope'), 'gist');
});

test('an origin outside PUBLIC_REPO_ORIGINS is held to gist', async () => {
  const env = { ...prod, ALLOWED_ORIGINS: 'https://editor.openscrgen.app,https://other.example', PUBLIC_REPO_ORIGINS: 'https://editor.openscrgen.app' };
  const res = await start(env, 'https://other.example', 'gist public_repo');
  assert.equal(new URL(res.headers.get('location')).searchParams.get('scope'), 'gist');
  assert.equal(scopeFor({ ...env, PUBLIC_REPO_ORIGINS: '' }, 'https://editor.openscrgen.app', 'gist public_repo'), 'gist');
  assert.equal(scopeFor({ ...env, PUBLIC_REPO_ORIGINS: undefined }, 'https://editor.openscrgen.app', 'gist public_repo'), 'gist');
});

test('the callback refuses a state naming a site that is not allowed', async () => {
  const res = await worker.fetch(new Request(`https://w.example/callback?code=x&state=${state('http://localhost:9002')}`), prod);
  assert.equal(res.status, 400);
});
