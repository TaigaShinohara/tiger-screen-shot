// Where the store API keys live.
//
// The desktop app keeps them in the operating system's keychain; the web has no
// keychain API in a page, so there they stay in localStorage, unencrypted, on the
// user's own machine, and the dialog says so out loud (src/lib/secretStore.ts).
// There is no server to hold them.

import { useCallback, useEffect, useState } from 'react';
import { readSecret, subscribeSecrets, writeSecret } from '@/lib/secretStore';
import type { AppStoreCredentials, PlayCredentials, StoreCredentials, StoreId } from './types';

let current: StoreCredentials | null = null;
let hydrated = false;
const listeners = new Set<() => void>();

function read(): StoreCredentials {
  try {
    const raw = readSecret('store-credentials');
    if (!raw) return {};
    const parsed = JSON.parse(raw) as StoreCredentials;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function write(value: StoreCredentials): void {
  const empty = !value.appstore && !value.playstore;
  // A refusal is reported by the secret store; the keys then last until the app closes.
  void writeSecret('store-credentials', empty ? null : JSON.stringify(value));
}

function hydrate(): void {
  if (hydrated) return;
  hydrated = true;
  current = read();
  // The keychain is read once at start-up, and another window can change it later.
  subscribeSecrets((name) => {
    if (name !== null && name !== 'store-credentials') return;
    current = read();
    listeners.forEach((fn) => fn());
  });
}

export function getStoreCredentials(): StoreCredentials {
  hydrate();
  return current ?? {};
}

export function setAppStoreCredentials(value: AppStoreCredentials | null): void {
  hydrate();
  current = { ...getStoreCredentials(), appstore: value ?? undefined };
  write(current);
  listeners.forEach((fn) => fn());
}

export function setPlayCredentials(value: PlayCredentials | null): void {
  hydrate();
  current = { ...getStoreCredentials(), playstore: value ?? undefined };
  write(current);
  listeners.forEach((fn) => fn());
}

export function clearStoreCredentials(store: StoreId): void {
  if (store === 'appstore') setAppStoreCredentials(null);
  else setPlayCredentials(null);
}

export function subscribeToStoreCredentials(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * The saved keys, re-rendering on change. Starts empty on the server and on
 * the first client render so the static export never hydrate-mismatches, the
 * same contract as useAccount().
 */
export function useStoreCredentials(): {
  credentials: StoreCredentials;
  saveAppStore: (value: AppStoreCredentials | null) => void;
  savePlay: (value: PlayCredentials | null) => void;
} {
  const [credentials, setLocal] = useState<StoreCredentials>({});

  useEffect(() => {
    setLocal(getStoreCredentials());
    return subscribeToStoreCredentials(() => setLocal({ ...getStoreCredentials() }));
  }, []);

  return {
    credentials,
    saveAppStore: useCallback((value: AppStoreCredentials | null) => setAppStoreCredentials(value), []),
    savePlay: useCallback((value: PlayCredentials | null) => setPlayCredentials(value), []),
  };
}
