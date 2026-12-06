// Moving room keys out of Dexie and into the secret store, without losing one.
//
// A room key cannot be recovered: it is the only copy, and the server never has
// it. So the move is written as a sequence in which every failure leaves the
// key where it was:
//   1. merge the keys still on `cloudLinks` rows into the stored map (a key the
//      store already has wins: it is the newer one),
//   2. write the map, and read it back,
//   3. only when the read-back holds every moved key, clear the rows.
// Run it again after any failure and it picks up from the same place. This file
// has no database or storage of its own so the tests can drive each step.

/** What the store holds: local project id to room key. */
export type RoomKeyMap = Record<string, string>;

export interface LegacyRow {
  projectId: string;
  collabKey?: string;
}

const KEY_SHAPE = /^[A-Za-z0-9_-]{16,64}$/;

/** The stored map, tolerant of anything: a bad value is no keys, never a throw. */
export function parseRoomKeys(raw: string | null): RoomKeyMap {
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: RoomKeyMap = Object.create(null) as RoomKeyMap;
    for (const [id, key] of Object.entries(parsed)) {
      if (typeof key === 'string' && KEY_SHAPE.test(key)) out[id] = key;
    }
    return { ...out };
  } catch {
    return {};
  }
}

export function serializeRoomKeys(keys: RoomKeyMap): string {
  return JSON.stringify(keys);
}

export interface RoomKeyMoveIo {
  readStore: () => RoomKeyMap;
  /** True only once the secret store holds the value (keychain, or localStorage where there is none). */
  writeStore: (keys: RoomKeyMap) => Promise<boolean>;
  rows: () => Promise<LegacyRow[]>;
  clearRows: (projectIds: string[]) => Promise<void>;
}

export type RoomKeyMoveResult = 'none' | 'moved' | 'failed';

export async function moveLegacyRoomKeys(io: RoomKeyMoveIo): Promise<RoomKeyMoveResult> {
  let rows: LegacyRow[];
  try {
    rows = (await io.rows()).filter((row) => !!row.collabKey);
  } catch {
    return 'failed';
  }
  if (!rows.length) return 'none';

  const stored = io.readStore();
  const merged: RoomKeyMap = { ...stored };
  for (const row of rows) if (!(row.projectId in merged)) merged[row.projectId] = row.collabKey!;

  if (rows.some((row) => !(row.projectId in stored))) {
    if (!(await io.writeStore(merged))) return 'failed';
    const back = io.readStore();
    if (rows.some((row) => back[row.projectId] !== merged[row.projectId])) return 'failed';
  }
  try {
    await io.clearRows(rows.map((row) => row.projectId));
  } catch {
    return 'failed';
  }
  return 'moved';
}
