// Where secrets are kept: store keys, API keys, sign-in tokens.
//
// In the desktop app they go to the operating system's keychain (macOS
// Keychain, Windows Credential Manager, Secret Service) through the Rust side
// (src-tauri/src/secrets.rs). On the web there is no keychain API in a page, so
// they stay in localStorage, unencrypted, exactly as before, and the dialogs
// that take a key say so (secretStorageKind()).
//
// Callers keep a plain synchronous API. The desktop keeps a copy in memory that
// `secretsReady()` fills from the keychain before the editor draws
// (SecretsGate), and every change writes through to the keychain in order.
//
// What was saved in localStorage by an earlier version moves over once, on the
// first launch that can reach the keychain:
//   1. read the keychain; 2. if it has no value yet, write the old one and read
//   it back; 3. only when the read-back matches, delete the plaintext.
// Any failure leaves the plaintext where it is, so the next launch tries again.
// A launch that finds both (a delete that failed last time) keeps the
// keychain's value and removes the plaintext. Nothing here prints a value.

import { isTauri } from '@/lib/desktop';
import { readWithLegacyFallback, removeWithLegacy } from '@/lib/legacyStorage';

/** What a secret is called in the keychain, and where an earlier version kept it. */
const SECRETS = {
  'store-credentials': 'open-screenshot-generator.store-credentials',
  'apple-ads': 'open-screenshot-generator.apple-ads',
  account: 'open-screenshot-generator.account',
  'website-github': 'open-screenshot-generator.website.github',
  'ai-settings': 'open-screenshot-generator.ai-settings',
  // Its own key; an earlier version kept it inside the growth settings (growth/settings.ts moves it).
  'slack-webhook': 'open-screenshot-generator.growth.slack-webhook',
  // One JSON map of local project id to live-session room key (collab/roomKeys.ts).
  'collab-room-keys': 'open-screenshot-generator.collab.room-keys',
} as const;

export type SecretName = keyof typeof SECRETS;

const NAMES = Object.keys(SECRETS) as SecretName[];

/** Where the secrets are held right now. */
export type SecretStorageKind = 'keychain' | 'browser';

interface Probe {
  kind: SecretStorageKind;
  /** Names whose plaintext could not be moved yet. They stay readable from localStorage. */
  pending: Set<SecretName>;
}

const cache = new Map<SecretName, string | null>();
/** Names written before the keychain was read: those writes win over what the keychain held. */
const written = new Set<SecretName>();
const listeners = new Set<(name: SecretName | null) => void>();
const errorListeners = new Set<(message: string) => void>();
const queues = new Map<SecretName, Promise<void>>();

let state: Probe = { kind: 'browser', pending: new Set() };
let ready: Promise<void> | null = null;
let channel: BroadcastChannel | null = null;
let storageListening = false;

// --- the page and the shell ----------------------------------------------------

type Invoke = <T>(command: string, args?: Record<string, unknown>) => Promise<T>;

let invokePromise: Promise<Invoke> | null = null;

async function invoke<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  if (!invokePromise) invokePromise = import('@tauri-apps/api/core').then((module) => module.invoke as Invoke);
  const call = await invokePromise;
  return call<T>(command, args);
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : typeof error === 'string' ? error : 'unknown error';
}

function reportError(message: string): void {
  console.error(message);
  errorListeners.forEach((listener) => listener(message));
}

// --- localStorage, which the web keeps and the desktop reads once ---------------

function readPlain(name: SecretName): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return readWithLegacyFallback(SECRETS[name]);
  } catch {
    return null;
  }
}

/** False when localStorage refused (private mode, a full quota): the value will not survive a reload. */
function writePlain(name: SecretName, value: string | null): boolean {
  if (typeof window === 'undefined') return false;
  try {
    if (value === null) removeWithLegacy(SECRETS[name]);
    else window.localStorage.setItem(SECRETS[name], value);
    return true;
  } catch {
    return false;
  }
}

function notify(name: SecretName | null): void {
  listeners.forEach((listener) => listener(name));
}

// --- reading and writing ---------------------------------------------------------

/** The browser keeps secrets in localStorage; so does a desktop whose keychain cannot be reached. */
function usesBrowser(name: SecretName): boolean {
  return state.kind === 'browser' || state.pending.has(name);
}

/** The saved value, or null. Read `secretsReady()` first on the desktop, or this can answer null. */
export function readSecret(name: SecretName): string | null {
  if (usesBrowser(name)) return readPlain(name);
  return cache.get(name) ?? null;
}

/**
 * Save a value, or forget it with null. Resolves true once the keychain has it
 * (or, where there is none, once it is in localStorage), false when it refused.
 * The value is readable at once either way; a false only means it may not survive a restart.
 */
export function writeSecret(name: SecretName, value: string | null): Promise<boolean> {
  if (usesBrowser(name)) {
    const saved = writePlain(name, value);
    // Refused: callers keep their own copy for this session, and a broadcast of the old value would undo it.
    if (saved) announce(name);
    return Promise.resolve(saved);
  }
  written.add(name);
  cache.set(name, value);
  announce(name);
  // One write at a time per name, so a quick save-then-clear lands in that order.
  const previous = queues.get(name) ?? Promise.resolve();
  let saved = false;
  const next = previous.then(async () => {
    try {
      if (value === null) await invoke<void>('abs_secret_delete', { name });
      else await invoke<void>('abs_secret_set', { name, value });
      saved = true;
    } catch (error) {
      reportError(`The keychain did not save "${name}": ${describe(error)}`);
    }
  });
  queues.set(name, next);
  return next.then(() => saved);
}

export function removeSecret(name: SecretName): Promise<boolean> {
  return writeSecret(name, null);
}

/** Tell this window's screens, and the other editor windows, that a secret changed. */
function announce(name: SecretName): void {
  notify(name);
  try {
    channel?.postMessage({ name });
  } catch {
    // A closed channel: the other windows pick the value up when they next start.
  }
}

/** Where a secret entered now would be kept. The dialogs that take a key say so. */
export function secretStorageKind(): SecretStorageKind {
  return state.kind;
}

/** A secret is in localStorage for want of a keychain: the plaintext of a launch that could not move it. */
export function secretsInBrowserStorage(): boolean {
  return state.kind === 'browser' || state.pending.size > 0;
}

/** Called after a secret changes in this window or another, and once the keychain has been read. */
export function subscribeSecrets(listener: (name: SecretName | null) => void): () => void {
  listenAcrossWindows();
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Called when the keychain refuses a write, with a message that holds no secret. */
export function subscribeSecretErrors(listener: (message: string) => void): () => void {
  errorListeners.add(listener);
  return () => errorListeners.delete(listener);
}

function listenAcrossWindows(): void {
  if (typeof window === 'undefined') return;
  if (!channel && typeof BroadcastChannel !== 'undefined') {
    channel = new BroadcastChannel('osg-secrets');
    channel.onmessage = (event: MessageEvent<{ name?: SecretName }>) => {
      const name = event.data?.name;
      if (!name || !(name in SECRETS)) return;
      // The other window wrote the keychain; read it back rather than trust a message.
      void refresh(name);
    };
  }
  if (!storageListening) {
    storageListening = true;
    // The web and a desktop in browser mode: a key saved in another tab arrives as a storage event.
    window.addEventListener('storage', (event) => {
      const name = NAMES.find((candidate) => SECRETS[candidate] === event.key);
      if (name && usesBrowser(name)) notify(name);
    });
  }
}

async function refresh(name: SecretName): Promise<void> {
  if (usesBrowser(name)) return;
  try {
    const value = await invoke<string | null>('abs_secret_get', { name });
    cache.set(name, value ?? null);
    notify(name);
  } catch (error) {
    reportError(`The keychain could not be read for "${name}": ${describe(error)}`);
  }
}

// --- start-up ----------------------------------------------------------------------

/** What moving one name did. */
type Moved = 'moved' | 'kept' | 'none' | 'failed';

/**
 * Bring one secret out of localStorage into the keychain, safely: the plaintext
 * is deleted only after the keychain has been read back with the same value.
 * Exported for the tests.
 */
export async function migrateSecret(
  name: SecretName,
  io: {
    get: (name: SecretName) => Promise<string | null>;
    set: (name: SecretName, value: string) => Promise<void>;
    plain: () => string | null;
    dropPlain: () => void;
  }
): Promise<{ result: Moved; value: string | null }> {
  const old = io.plain();
  let stored: string | null;
  try {
    stored = await io.get(name);
  } catch {
    return { result: 'failed', value: old };
  }
  if (old === null) return { result: 'none', value: stored };
  // The keychain already has a value: it is the newer one. What is in localStorage is
  // what an earlier launch could not delete, so it goes without replacing anything.
  if (stored !== null && stored !== old) {
    io.dropPlain();
    return { result: 'kept', value: stored };
  }
  try {
    if (stored === null) {
      await io.set(name, old);
      if ((await io.get(name)) !== old) return { result: 'failed', value: old };
    }
  } catch {
    return { result: 'failed', value: old };
  }
  io.dropPlain();
  return { result: 'moved', value: old };
}

/** Whether this window may use the keychain: the desktop shell, in an editor window. */
function canUseKeychain(): boolean {
  return isTauri();
}

async function start(): Promise<void> {
  listenAcrossWindows();
  if (!canUseKeychain()) return;

  const pending = new Set<SecretName>();
  let reachable = true;
  for (const name of NAMES) {
    const outcome = await migrateSecret(name, {
      get: (key) => invoke<string | null>('abs_secret_get', { name: key }),
      set: (key, value) => invoke<void>('abs_secret_set', { name: key, value }),
      plain: () => readPlain(name),
      dropPlain: () => writePlain(name, null),
    });
    if (outcome.result === 'failed') {
      pending.add(name);
      continue;
    }
    // A write made before the keychain was read is newer than what it held.
    if (!written.has(name)) cache.set(name, outcome.value);
  }
  // Every name failed: no keychain here (a Linux without a Secret Service, a window that may
  // not use it). Everything stays in localStorage, as on the web, and the dialogs say so.
  if (pending.size === NAMES.length) reachable = false;
  state = { kind: reachable ? 'keychain' : 'browser', pending: reachable ? pending : new Set() };
  if (pending.size) {
    reportError(
      reachable
        ? `The keychain could not take ${pending.size} saved item(s); they stay in this app's local storage for now.`
        : 'The system keychain is not available, so saved keys stay in this app\'s local storage.'
    );
  }
  notify(null);
}

/**
 * Reads the keychain into memory (and moves anything an earlier version left in
 * localStorage). Safe to call many times; every call waits for the same work.
 * On the web it is already done.
 */
export function secretsReady(): Promise<void> {
  if (!ready) ready = start().catch((error) => reportError(`Secret storage could not start: ${describe(error)}`));
  return ready;
}

/** For the tests: forget everything held in memory. */
export function resetSecretStoreForTests(): void {
  cache.clear();
  written.clear();
  queues.clear();
  listeners.clear();
  errorListeners.clear();
  state = { kind: 'browser', pending: new Set() };
  ready = null;
}
