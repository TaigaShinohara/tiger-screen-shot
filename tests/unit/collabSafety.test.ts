import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as Y from 'yjs';
import { decideSeed } from '@/lib/collab/seed';
import { isMassRemoval, isValidAssetId } from '@/lib/collab/validate';
import { boardMap, isEmptyDoc, readArtboards, writeArtboards } from '@/lib/collab/ydoc';
import type { ArtboardState } from '@/types/artboard';

const el = (id: string, extra: Record<string, unknown> = {}) => ({ id, type: 'text', x: 0, y: 0, ...extra });
const board = (id: string, elements: unknown[]) =>
  ({ id, name: id, elements, position: { x: 0, y: 0 }, size: { width: 100, height: 100 }, backgroundColor: '#fff', zoom: 1 }) as unknown as ArtboardState;

function sync(a: Y.Doc, b: Y.Doc) {
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
  Y.applyUpdate(a, Y.encodeStateAsUpdate(b));
}

// ---- 4. seeding ---------------------------------------------------------

test('two clients that both seed the same board id lose one side whole (the race)', () => {
  const remote = new Y.Doc();
  const late = new Y.Doc();
  writeArtboards(remote, [board('b1', [el('e1'), el('e2'), el('e3')])]);
  // The late client never saw the remote document and seeds an older snapshot.
  writeArtboards(late, [board('b1', [el('e1')])]);
  sync(remote, late);
  const merged = readArtboards(remote)[0].elements.length;
  assert.notEqual(merged, 4, 'sanity: they never merge element by element');
  assert.ok(merged === 1 || merged === 3, `one side's board map wins whole, got ${merged}`);
});

test('a client waits for peers that have not synced, and for signalling, before seeding', () => {
  const base = { docEmpty: true, peerCount: 0, peersSynced: false, signalingUp: true, elapsedMs: 2_500 };
  assert.equal(decideSeed(base), 'seed', 'alone and connected: seed');
  assert.equal(decideSeed({ ...base, peerCount: 1 }), 'wait', 'a peer is there but has not sent its document');
  assert.equal(decideSeed({ ...base, signalingUp: false }), 'wait', 'cannot tell if anybody is there');
  assert.equal(decideSeed({ ...base, peerCount: 1, peersSynced: true }), 'seed', 'peers synced and the room is still empty');
  assert.equal(decideSeed({ ...base, docEmpty: false }), 'skip', 'the room already has a document');
  assert.equal(decideSeed({ ...base, peerCount: 1, elapsedMs: 120_000 }), 'skip', 'never seed over a peer that will not sync');
});

test('a late client that waits ends up with the remote document untouched', () => {
  const remote = new Y.Doc();
  const late = new Y.Doc();
  writeArtboards(remote, [board('b1', [el('e1'), el('e2'), el('e3')])]);
  const state = () => ({ docEmpty: isEmptyDoc(late), peerCount: 1, peersSynced: false, signalingUp: true, elapsedMs: 2_500 });
  assert.equal(decideSeed(state()), 'wait');
  sync(remote, late);
  assert.equal(decideSeed(state()), 'skip');
  assert.equal(readArtboards(late)[0].elements.length, 3);
});

// ---- 5. data from peers -------------------------------------------------

test('an element with a __proto__ key does not change the objects read from the document', () => {
  const doc = new Y.Doc();
  writeArtboards(doc, [board('b1', [el('e1')])]);
  const entry = boardMap(doc).get('b1')!.get('elements') as Y.Map<Y.Map<unknown>>;
  entry.get('e1')!.set('__proto__', { polluted: true } as never);
  entry.get('e1')!.set('constructor', 'x' as never);
  const read = readArtboards(doc)[0].elements[0] as unknown as Record<string, unknown>;
  assert.equal(Object.getPrototypeOf(read), Object.prototype);
  assert.equal((read as { polluted?: boolean }).polluted, undefined);
  assert.equal(Object.prototype.hasOwnProperty.call(read, '__proto__'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(read, 'constructor'), false);
});

test('an image source from a peer must be an asset reference, never an external address', () => {
  const doc = new Y.Doc();
  writeArtboards(doc, [board('b1', [el('e1', { imageSrc: 'asset:ok_1', screenshotSrc: 'https://evil.example/p.png', videoSrc: '//evil.example/v.mp4', posterSrc: '/shipped/poster.png' })])]);
  boardMap(doc).get('b1')!.set('backgroundImage', 'http://evil.example/bg.png');
  const read = readArtboards(doc)[0];
  const element = read.elements[0] as unknown as Record<string, unknown>;
  assert.equal(element.imageSrc, 'asset:ok_1');
  assert.equal(element.posterSrc, '/shipped/poster.png', 'a shipped public path is fine');
  assert.equal(element.screenshotSrc, undefined);
  assert.equal(element.videoSrc, undefined);
  assert.equal((read as unknown as Record<string, unknown>).backgroundImage, undefined);
});

test('an oversize value or a flood of keys from a peer is dropped, the rest of the element stays', () => {
  const doc = new Y.Doc();
  writeArtboards(doc, [board('b1', [el('e1', { text: 'hi' })])]);
  const map = (boardMap(doc).get('b1')!.get('elements') as Y.Map<Y.Map<unknown>>).get('e1')!;
  map.set('huge', 'x'.repeat(2 * 1024 * 1024) as never);
  for (let i = 0; i < 400; i++) map.set(`k${i}`, i as never);
  const read = readArtboards(doc)[0].elements[0] as unknown as Record<string, unknown>;
  assert.equal(read.text, 'hi');
  assert.equal(read.huge, undefined);
  assert.ok(Object.keys(read).length <= 256);
});

test('removing every board, or most of them, is flagged as a mass change', () => {
  const some = [board('a', []), board('b', []), board('c', []), board('d', [])];
  assert.equal(isMassRemoval(some, []), true);
  assert.equal(isMassRemoval(some, some.slice(0, 1)), true);
  assert.equal(isMassRemoval(some, some.slice(0, 3)), false);
  assert.equal(isMassRemoval([], []), false);
  assert.equal(isMassRemoval(some.slice(0, 1), []), true);
});

test('only plain ids may be used to fetch an asset', () => {
  assert.equal(isValidAssetId('img_1-a'), true);
  assert.equal(isValidAssetId('../../admin'), false);
  assert.equal(isValidAssetId('a/b'), false);
  assert.equal(isValidAssetId(''), false);
});
