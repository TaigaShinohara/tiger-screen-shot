import { db } from '@/database';
import { saveVersion } from './store';
import type { ArtboardState } from '@/types/artboard';

/**
 * Keep the local copy of a project as a safety version before something writes
 * another document over the same id (opening the account's or the cloud's copy).
 *
 * A same-id open replaces the row, and the local row can be ahead of the remote
 * one: edits made offline that no save has pushed yet. Without this, opening the
 * older remote copy is the only place those edits ever lived.
 *
 * Nothing is kept when there is no row, or when it already equals what is about
 * to be written. Throws when the copy could not be kept, so the caller stops
 * before the overwrite instead of after it.
 */
export async function keepLocalCopyBeforeOverwrite(
  projectId: string,
  incoming: ArtboardState[],
  label: string
): Promise<void> {
  const row = await db.projects.get(projectId);
  if (!row?.projectData?.length) return;
  if (JSON.stringify(row.projectData) === JSON.stringify(incoming)) return;
  const saved = await saveVersion(projectId, row.projectData, row.name, { kind: 'safety', label });
  if (!saved) {
    throw new Error('Your current copy of this project could not be kept as a version, so it was left as it is.');
  }
}
