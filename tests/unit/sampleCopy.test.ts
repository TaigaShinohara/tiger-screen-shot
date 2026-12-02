import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { detectCopyLocale, findSampleClaims } from '@/lib/intake/sampleCopy';
import type { ArtboardState } from '@/types/artboard';

const board = (...contents: string[]) =>
  [{
    id: 'b', name: 'Hero',
    elements: contents.map((content, i) => ({ id: `t${i}`, type: 'text', content })),
  }] as unknown as ArtboardState[];

test('flags ratings, awards and user counts', () => {
  const claims = findSampleClaims(board('#1', 'Users’ choice award', '3,000,000+', '4.8 rating', 'Featured by experts'));
  assert.equal(claims.length, 5);
});

test('leaves ordinary headlines alone', () => {
  assert.deepEqual(findSampleClaims(board('Beauty curated', 'Plan your day', '5x faster')), []);
});

test('flags Japanese claims', () => {
  assert.equal(findSampleClaims(board('累計100万ダウンロード', '第1位受賞')).length, 2);
});

test('copy language follows the text, and Japanese wins a mix', () => {
  assert.equal(detectCopyLocale(board('Beauty curated')), 'en-US');
  assert.equal(detectCopyLocale(board('美しさを届ける', 'Zyluxe')), 'ja');
  assert.equal(detectCopyLocale(board('', '12')), null);
});

test('the Taiga template reads as Japanese', () => {
  const read = (slug: string) => JSON.parse(readFileSync(`public/data/projects/${slug}.json`, 'utf8')).projectData;
  assert.equal(detectCopyLocale(read('taiga-md3')), 'ja');
});
