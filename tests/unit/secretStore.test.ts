import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  migrateSecret,
  readSecret,
  resetSecretStoreForTests,
  secretStorageKind,
  secretsReady,
  writeSecret,
  type SecretName,
} from '@/lib/secretStore';

// An open BroadcastChannel keeps node alive; the other-window messages are not under test here.
Reflect.deleteProperty(globalThis, 'BroadcastChannel');

const ACCOUNT_KEY = 'open-screenshot-generator.account';
const windowDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'window');

class FakeStorage {
  private items = new Map<string, string>();
  getItem(key: string) { return this.items.has(key) ? this.items.get(key)! : null; }
  setItem(key: string, value: string) { this.items.set(key, value); }
  removeItem(key: string) { this.items.delete(key); }
  get length() { return this.items.size; }
  key(index: number) { return [...this.items.keys()][index] ?? null; }
}

interface Keychain {
  items: Map<string, string>;
  /** Commands that should fail, by name. */
  failing: Set<string>;
}

/** A window that is the desktop shell, with a keychain in memory behind its commands. */
function desktop(keychain: Keychain, storage: FakeStorage) {
  const invoke = async (command: string, args?: { name?: string; value?: string }) => {
    if (keychain.failing.has(command)) throw new Error('the keychain said no');
    if (command === 'abs_secret_get') return keychain.items.get(args!.name!) ?? null;
    if (command === 'abs_secret_set') { keychain.items.set(args!.name!, args!.value!); return undefined; }
    if (command === 'abs_secret_delete') { keychain.items.delete(args!.name!); return undefined; }
    throw new Error(`unexpected command ${command}`);
  };
  Object.defineProperty(globalThis, 'window', {
    value: { localStorage: storage, __TAURI_INTERNALS__: { invoke }, addEventListener() {} },
    configurable: true,
  });
}

function web(storage: FakeStorage) {
  Object.defineProperty(globalThis, 'window', {
    value: { localStorage: storage, addEventListener() {} },
    configurable: true,
  });
}

/** The secret store reports a refusal with console.error; a test that causes one expects it. */
async function quietly<T>(run: () => Promise<T>): Promise<T> {
  const original = console.error;
  console.error = () => {};
  try {
    return await run();
  } finally {
    console.error = original;
  }
}

let keychain: Keychain;
let storage: FakeStorage;

beforeEach(() => {
  resetSecretStoreForTests();
  keychain = { items: new Map(), failing: new Set() };
  storage = new FakeStorage();
});

afterEach(() => {
  if (windowDescriptor) Object.defineProperty(globalThis, 'window', windowDescriptor);
  else Reflect.deleteProperty(globalThis, 'window');
});

test('on the web a secret stays in localStorage, as before', async () => {
  web(storage);
  await secretsReady();
  assert.equal(secretStorageKind(), 'browser');
  assert.equal(await writeSecret('account', '{"a":1}'), true);
  assert.equal(storage.getItem(ACCOUNT_KEY), '{"a":1}');
  assert.equal(readSecret('account'), '{"a":1}');
  await writeSecret('account', null);
  assert.equal(storage.getItem(ACCOUNT_KEY), null);
});

test('the desktop moves an old plaintext value into the keychain and then deletes it', async () => {
  storage.setItem(ACCOUNT_KEY, '{"token":"old"}');
  desktop(keychain, storage);
  await secretsReady();
  assert.equal(secretStorageKind(), 'keychain');
  assert.equal(keychain.items.get('account'), '{"token":"old"}');
  assert.equal(storage.getItem(ACCOUNT_KEY), null);
  assert.equal(readSecret('account'), '{"token":"old"}');
});

test('a value from before the rename is moved too', async () => {
  storage.setItem('artboard-studio.account', '{"token":"older"}');
  desktop(keychain, storage);
  await secretsReady();
  assert.equal(keychain.items.get('account'), '{"token":"older"}');
  assert.equal(storage.getItem('artboard-studio.account'), null);
});

test('a keychain that refuses the write leaves the plaintext where it was', async () => {
  storage.setItem(ACCOUNT_KEY, '{"token":"old"}');
  desktop(keychain, storage);
  keychain.failing.add('abs_secret_set');
  await quietly(() => secretsReady());
  assert.equal(storage.getItem(ACCOUNT_KEY), '{"token":"old"}');
  assert.equal(readSecret('account'), '{"token":"old"}');
});

test('a write the keychain cannot read back keeps the plaintext', async () => {
  const outcome = await migrateSecret('account', {
    get: async () => null,
    set: async () => undefined,
    plain: () => 'secret',
    dropPlain: () => assert.fail('the plaintext was deleted without a successful read-back'),
  });
  assert.equal(outcome.result, 'failed');
  assert.equal(outcome.value, 'secret');
});

test('migrating twice is harmless, and a leftover plaintext never replaces the keychain value', async () => {
  let dropped = 0;
  const held = { value: null as string | null };
  const io = (plain: string | null) => ({
    get: async (_name: SecretName) => held.value,
    set: async (_name: SecretName, value: string) => { held.value = value; },
    plain: () => plain,
    dropPlain: () => { dropped += 1; },
  });
  assert.equal((await migrateSecret('account', io('one'))).result, 'moved');
  assert.equal((await migrateSecret('account', io('one'))).result, 'moved');
  assert.equal(held.value, 'one');
  held.value = 'newer';
  const kept = await migrateSecret('account', io('stale'));
  assert.equal(kept.result, 'kept');
  assert.equal(kept.value, 'newer');
  assert.equal(held.value, 'newer');
  assert.equal(dropped, 3);
});

test('after the move, writes go to the keychain and never back to localStorage', async () => {
  desktop(keychain, storage);
  await secretsReady();
  assert.equal(await writeSecret('ai-settings', '{"keys":{"openai":"k"}}'), true);
  assert.equal(keychain.items.get('ai-settings'), '{"keys":{"openai":"k"}}');
  assert.equal(storage.getItem('open-screenshot-generator.ai-settings'), null);
  assert.equal(readSecret('ai-settings'), '{"keys":{"openai":"k"}}');
  await writeSecret('ai-settings', null);
  assert.equal(keychain.items.has('ai-settings'), false);
  assert.equal(readSecret('ai-settings'), null);
});

test('a refused keychain write reports false, and the value is still readable this session', async () => {
  desktop(keychain, storage);
  await secretsReady();
  keychain.failing.add('abs_secret_set');
  assert.equal(await quietly(() => writeSecret('account', 'v')), false);
  assert.equal(readSecret('account'), 'v');
  assert.equal(storage.getItem(ACCOUNT_KEY), null);
});

test('a desktop with no keychain at all falls back to localStorage, as the web does', async () => {
  storage.setItem(ACCOUNT_KEY, 'kept');
  desktop(keychain, storage);
  keychain.failing.add('abs_secret_get');
  await quietly(() => secretsReady());
  assert.equal(secretStorageKind(), 'browser');
  assert.equal(readSecret('account'), 'kept');
  await writeSecret('account', 'next');
  assert.equal(storage.getItem(ACCOUNT_KEY), 'next');
});
