import { afterEach, beforeEach, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { db } from '@/database';
import { importBundle, type ProjectBundle } from '@/lib/account/projectBundle';
import type { ProjectVersion } from '@/lib/versions/store';
import type { ArtboardState, Project } from '@/types/artboard';

const versions = new Map<string, ProjectVersion>();
const projects = new Map<string, Project>();
const compression = Object.getOwnPropertyDescriptor(globalThis, 'CompressionStream');
const boardOf = (name: string) => ({ id: 'b', name, elements: [], position: { x: 0, y: 0 }, size: { width: 10, height: 10 }, backgroundColor: '#fff', zoom: 1 }) as unknown as ArtboardState;
const bundleOf = (name: string): ProjectBundle => ({
  manifest: { id: 'p', name: 'Remote', projectData: [boardOf(name)] },
  media: [],
  fonts: [],
  missingMedia: [],
}) as unknown as ProjectBundle;

beforeEach(() => {
  versions.clear(); projects.clear();
  Object.defineProperty(globalThis, 'CompressionStream', { configurable: true, value: undefined });
  mock.method(db.projects, 'get', async (id: string) => projects.get(id));
  mock.method(db.projects, 'put', async (row: Project) => { projects.set(row.id, row); return row.id; });
  mock.method(db.projectVersions, 'put', async (row: ProjectVersion) => { versions.set(row.id, row); return row.id; });
  mock.method(db.projectVersions, 'get', async (id: string) => versions.get(id));
  mock.method(db.projectVersions, 'bulkDelete', async () => undefined);
  mock.method(db.projectVersions, 'where', () => ({ equals: () => ({ toArray: async () => [...versions.values()] }) }));
});

afterEach(() => {
  mock.restoreAll();
  if (compression) Object.defineProperty(globalThis, 'CompressionStream', compression);
  else delete (globalThis as { CompressionStream?: unknown }).CompressionStream;
});

test('opening an older remote copy over unsynced local edits keeps the local copy first', async () => {
  projects.set('p', { id: 'p', name: 'Local', timestamp: new Date(), projectData: [boardOf('offline edit')] });
  await importBundle(bundleOf('old remote'));
  const kept = [...versions.values()];
  assert.equal(kept.length, 1, 'the local edits survive as a version');
  assert.equal(kept[0].kind, 'safety');
  assert.equal(projects.get('p')?.projectData[0].name, 'old remote');
});

test('the overwrite is refused when the local copy cannot be kept', async () => {
  projects.set('p', { id: 'p', name: 'Local', timestamp: new Date(), projectData: [boardOf('offline edit')] });
  mock.method(db.projectVersions, 'put', async () => { throw new Error('quota'); });
  await assert.rejects(importBundle(bundleOf('old remote')), /could not be kept/);
  assert.equal(projects.get('p')?.projectData[0].name, 'offline edit', 'row untouched');
});

test('a first open, or an identical row, writes no version', async () => {
  await importBundle(bundleOf('x'));
  assert.equal(versions.size, 0);
  await importBundle(bundleOf('x'));
  assert.equal(versions.size, 0);
});
