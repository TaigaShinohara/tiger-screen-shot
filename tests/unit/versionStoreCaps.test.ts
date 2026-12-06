import { afterEach, beforeEach, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { db } from '@/database';
import { saveVersion, type ProjectVersion } from '@/lib/versions/store';
import type { ArtboardState } from '@/types/artboard';

const rows = new Map<string, ProjectVersion>();
const compression = Object.getOwnPropertyDescriptor(globalThis, 'CompressionStream');
const board = { id: 'b', name: 'B', elements: [], position: { x: 0, y: 0 }, size: { width: 10, height: 10 }, backgroundColor: '#fff', zoom: 1 } as unknown as ArtboardState;

function seedNamed(count: number, bytes = 1) {
  for (let i = 0; i < count; i++) {
    const id = `named-${i}`;
    rows.set(id, {
      id, projectId: 'p', createdAt: new Date(Date.now() - (i + 2) * 60_000), label: `n${i}`, kind: 'named',
      projectName: 'P', boards: 1, doc: new Blob(['x']), encoding: 'none', bytes, assetIds: [],
    });
  }
}

beforeEach(() => {
  rows.clear();
  Object.defineProperty(globalThis, 'CompressionStream', { configurable: true, value: undefined });
  mock.method(db.projectVersions, 'put', async (row: ProjectVersion) => { rows.set(row.id, row); return row.id; });
  mock.method(db.projectVersions, 'get', async (id: string) => rows.get(id));
  mock.method(db.projectVersions, 'bulkDelete', async (ids: string[]) => { for (const id of ids) rows.delete(id); });
  mock.method(db.projectVersions, 'where', () => ({
    equals: () => ({ toArray: async () => [...rows.values()] }),
  }));
});

afterEach(() => {
  mock.restoreAll();
  if (compression) Object.defineProperty(globalThis, 'CompressionStream', compression);
  else delete (globalThis as { CompressionStream?: unknown }).CompressionStream;
});

test('a safety version survives thinning when named versions alone exceed the count cap', async () => {
  seedNamed(61);
  const meta = await saveVersion('p', [board], 'P', { kind: 'safety', label: 'Before restore' });
  assert.ok(meta, 'saveVersion reports success');
  assert.ok(rows.has(meta.id), 'the row it reported must still exist, or a restore has no way back');
});

test('a safety version survives when named versions exceed the byte cap', async () => {
  seedNamed(3, 9 * 1024 * 1024);
  const meta = await saveVersion('p', [board], 'P', { kind: 'safety', label: 'Before restore' });
  assert.ok(meta && rows.has(meta.id));
});

test('saveVersion reports failure when the row cannot be found after thinning', async () => {
  mock.method(db.projectVersions, 'get', async () => undefined);
  const meta = await saveVersion('p', [board], 'P', { kind: 'safety', label: 'x' });
  assert.equal(meta, null);
});
