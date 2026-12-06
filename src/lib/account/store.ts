// Where the signed-in account lives.
//
// One session at a time (you are connected to Drive *or* GitHub, not both),
// persisted with the other secrets (src/lib/secretStore.ts): the system keychain
// in the desktop app, localStorage on the web. A tiny subscribe/notify store rather than context so
// the sidebar button, the dialog and the toolbar all read the same value
// without threading props through OpenScreenshotGeneratorLayout.

import { useCallback, useEffect, useState } from 'react';
import { readSecret, subscribeSecrets, writeSecret } from '@/lib/secretStore';
import type { AccountSession, CloudProviderId } from './types';

let current: AccountSession | null = null;
let hydrated = false;
let generation = 0;
const listeners = new Set<() => void>();

function read(): AccountSession | null {
  try {
    const raw = readSecret('account');
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<AccountSession>;
    if (!parsed.provider || !parsed.accessToken || !parsed.account?.id) return null;
    return parsed as AccountSession;
  } catch {
    return null;
  }
}

function write(session: AccountSession | null): void {
  // A refusal is reported by the secret store; the sign-in then lasts until the app closes.
  void writeSecret('account', session ? JSON.stringify(session) : null);
}

function hydrate(): void {
  if (hydrated) return;
  hydrated = true;
  current = read();
  // Another window signed in or out, or the keychain finished loading.
  subscribeSecrets((name) => {
    if (name !== null && name !== 'account') return;
    const next = read();
    if (JSON.stringify(next) === JSON.stringify(current)) return;
    generation += 1;
    current = next;
    listeners.forEach((fn) => fn());
  });
}

export function getSession(): AccountSession | null {
  hydrate();
  return current;
}

export function setSession(session: AccountSession | null): void {
  hydrate();
  generation += 1;
  publishSession(session);
}

function publishSession(session: AccountSession | null): void {
  current = session;
  write(session);
  listeners.forEach((fn) => fn());
}

export function getSessionGeneration(): number {
  hydrate();
  return generation;
}

export function updateSessionIfCurrent(expected: number, session: AccountSession): boolean {
  hydrate();
  if (generation !== expected) return false;
  publishSession(session);
  return true;
}

export function clearSession(): void {
  setSession(null);
}

export function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * The current sign-in, re-rendering on change.
 * Starts null on the server and on the first client render so static export
 * hydration never mismatches; the real value lands in the effect.
 */
export function useAccount(): {
  session: AccountSession | null;
  isSignedIn: boolean;
  provider: CloudProviderId | null;
  signOut: () => void;
} {
  const [session, setLocal] = useState<AccountSession | null>(null);

  useEffect(() => {
    setLocal(getSession());
    return subscribe(() => setLocal(getSession()));
  }, []);

  const signOut = useCallback(() => clearSession(), []);

  return {
    session,
    isSignedIn: !!session,
    provider: session?.provider ?? null,
    signOut,
  };
}
