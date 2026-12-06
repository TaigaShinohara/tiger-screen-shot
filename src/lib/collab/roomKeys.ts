// Where the room key for a project is kept.
//
// The key used to sit on the project's `cloudLinks` row in IndexedDB, in
// plaintext, next to everything an export or a profile copy can reach. On the
// desktop it now lives in the system keychain through the secret store
// (src/lib/secretStore.ts), as one map of local project id to key. The web has
// no keychain, so there the key stays on the row exactly as before, and the
// invite dialog says it is stored unencrypted.
//
// A key never leaves this device by any route but the invite link: not the
// bundle, the Drive or gist copy, the cloud save, or a log. The unit test in
// tests/unit/roomKeys.test.ts fails if another file starts reading the field.

import { db } from '@/database';
import {
  readSecret,
  secretStorageKind,
  secretsInBrowserStorage,
  secretsReady,
  writeSecret,
} from '@/lib/secretStore';
import type { CloudProjectLink } from '@/lib/cloud/links';
import { moveLegacyRoomKeys, parseRoomKeys, serializeRoomKeys, type RoomKeyMap } from './roomKeysCore';

/** True when keys go to the keychain; false means they stay on the cloud link row. */
export function roomKeysInKeychain(): boolean {
  return secretStorageKind() === 'keychain' && !secretsInBrowserStorage();
}

function stored(): RoomKeyMap {
  return parseRoomKeys(readSecret('collab-room-keys'));
}

/** The key for this link: the keychain's, else one an earlier version left on the row. */
export function roomKeyFor(link: Pick<CloudProjectLink, 'projectId' | 'collabKey'> | null | undefined): string | null {
  if (!link) return null;
  return stored()[link.projectId] ?? link.collabKey ?? null;
}

// One change at a time: each reads the map, edits it and writes it all back.
let chain: Promise<unknown> = Promise.resolve();
function serial<T>(job: () => Promise<T>): Promise<T> {
  const next = chain.then(job, job);
  chain = next.catch(() => undefined);
  return next;
}

async function putOnRow(projectId: string, key: string | undefined): Promise<void> {
  await db.transaction('rw', db.cloudLinks, async () => {
    const row = await db.cloudLinks.get(projectId);
    if (!row) return;
    const { collabKey: _old, ...rest } = row;
    await db.cloudLinks.put(key ? { ...rest, collabKey: key } : rest);
  });
}

/**
 * Keep a room key for a project. Where the keychain takes it, the row loses any
 * old copy; where it refuses, the key goes on the row so it is never lost.
 */
export function saveRoomKey(projectId: string, key: string): Promise<void> {
  return serial(async () => {
    await secretsReady();
    if (roomKeysInKeychain()) {
      const ok = await writeSecret('collab-room-keys', serializeRoomKeys({ ...stored(), [projectId]: key }));
      if (ok) {
        await putOnRow(projectId, undefined);
        return;
      }
    }
    await putOnRow(projectId, key);
  });
}

/** Forget a project's key, when its cloud link goes away. */
export function forgetRoomKey(projectId: string): Promise<void> {
  return serial(async () => {
    await secretsReady();
    const keys = stored();
    if (!(projectId in keys)) return;
    delete keys[projectId];
    await writeSecret('collab-room-keys', serializeRoomKeys(keys));
  });
}

/**
 * Move keys an earlier version left in IndexedDB into the keychain. Safe to run
 * on every start: it does nothing on the web, and a failure keeps every key
 * where it was for the next try.
 */
export function migrateRoomKeys(): Promise<'none' | 'moved' | 'failed'> {
  return serial(async () => {
    await secretsReady();
    if (!roomKeysInKeychain()) return 'none';
    return moveLegacyRoomKeys({
      readStore: stored,
      writeStore: (keys) => writeSecret('collab-room-keys', serializeRoomKeys(keys)),
      rows: () => db.cloudLinks.toArray(),
      clearRows: async (ids) => {
        await db.transaction('rw', db.cloudLinks, async () => {
          for (const id of ids) {
            const row = await db.cloudLinks.get(id);
            if (!row) continue;
            const { collabKey: _old, ...rest } = row;
            await db.cloudLinks.put(rest);
          }
        });
      },
    });
  });
}
