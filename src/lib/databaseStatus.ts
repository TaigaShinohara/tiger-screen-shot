// Whether this window can still write to the local database.
//
// Dexie closes the connection when another window opens a newer schema, and
// from then on every write rejects with DatabaseClosedError. The savers catch
// that and carry on, so without this the app looks fine while nothing is kept.
// This keeps one fact, "the database is closed", and tells whoever listens.

export const DATABASE_CLOSED_EVENT = 'osg-database-closed';

let closed = false;
const listeners = new Set<() => void>();

export function isDatabaseClosed(): boolean {
  return closed;
}

export function subscribeDatabaseStatus(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export function markDatabaseClosed(): void {
  if (closed) return;
  closed = true;
  for (const listener of [...listeners]) listener();
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    window.dispatchEvent(new Event(DATABASE_CLOSED_EVENT));
  }
}

/** For a catch block that would otherwise swallow the error. */
export function noteDatabaseError(error: unknown): void {
  const name = (error as { name?: string } | null)?.name;
  if (name === 'DatabaseClosedError') markDatabaseClosed();
}

/** Test seam. */
export function resetDatabaseStatusForTests(): void {
  closed = false;
}
