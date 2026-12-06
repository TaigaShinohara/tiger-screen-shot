/**
 * Events the desktop shell sends to an editor window, with the key that proves
 * they came from the shell (see src-tauri/src/event_key.rs).
 *
 * The hidden assistant windows load third-party sites and may emit any event
 * name, so a bare `listen('abs-update-state')` would also hear a page pretending
 * to be the shell. The shell seals each of these events as `{ k, d }`; the key
 * is only handed to editor windows, so a forged event fails the check below.
 */
import { isTauri } from '@/lib/desktop';

let keyPromise: Promise<string> | null = null;

function shellEventKey(): Promise<string> {
  if (!keyPromise) {
    keyPromise = import('@tauri-apps/api/core')
      .then(({ invoke }) => invoke<string>('abs_event_key'))
      .catch((error) => {
        // Try again next time rather than keep a failure for the whole session.
        keyPromise = null;
        throw error;
      });
  }
  return keyPromise;
}

interface Sealed<T> {
  k?: unknown;
  d?: T;
}

/** The payload of a sealed event, or `undefined` when the seal does not match. */
export function openSealed<T>(payload: unknown, key: string): { value: T } | undefined {
  if (!payload || typeof payload !== 'object') return undefined;
  const sealed = payload as Sealed<T>;
  if (sealed.k !== key || !('d' in sealed)) return undefined;
  return { value: sealed.d as T };
}

/**
 * Sends an event to the app's other windows, sealed with the same key, for the
 * buses the windows keep between themselves (project tabs, detached panels).
 * Only a window that can hold the key can send one a listener will believe.
 */
export async function emitSealed(event: string, payload: unknown): Promise<void> {
  const key = await shellEventKey();
  const { emit } = await import('@tauri-apps/api/event');
  await emit(event, { k: key, d: payload });
}

/**
 * Listens for a sealed shell event. `target` narrows it to one window the way
 * `WebviewWindow.listen` does. Returns the unlisten function.
 */
export async function listenToShell<T>(
  event: string,
  handler: (payload: T) => void,
  target?: 'current-window'
): Promise<() => void> {
  if (!isTauri()) return () => {};
  const key = await shellEventKey();
  const onEvent = (message: { payload: unknown }) => {
    const opened = openSealed<T>(message.payload, key);
    if (opened) handler(opened.value);
  };
  if (target === 'current-window') {
    const { getCurrentWebviewWindow } = await import('@tauri-apps/api/webviewWindow');
    return getCurrentWebviewWindow().listen<unknown>(event, onEvent);
  }
  const { listen } = await import('@tauri-apps/api/event');
  return listen<unknown>(event, onEvent);
}
