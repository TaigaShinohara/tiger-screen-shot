// What a peer's document is allowed to contain.
//
// Anybody holding the invite link can write any key and any value into the
// shared document, and the editor reads it straight onto the canvas. So what
// comes out of the document is cleaned here before it reaches the editor:
//
//   - keys that would change an object's prototype are dropped
//   - an element or board has a bounded number of keys, and a value a bounded size
//   - a field that names an image or video source may only be an `asset:` id,
//     a data image, or a path the app itself ships. An address on another host
//     would make every browser in the room fetch it and tell its owner who is
//     there and from where.
//   - a CSS `url(...)` pointing at another host goes the same way

import type { ArtboardState } from '@/types/artboard';

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_KEYS = 256;
const MAX_KEY_LENGTH = 64;
/** A WebRTC message over ~256KB fails (rule 26), so nothing in a document is bigger. */
const MAX_VALUE_CHARS = 256 * 1024;
const MAX_ELEMENT_CHARS = 1024 * 1024;
const MAX_DEPTH = 8;
const MAX_ELEMENTS_PER_BOARD = 2_000;
const MAX_BOARDS = 200;

/** Fields that hold a picture or video source. */
const SOURCE_KEY = /(src|url|image|poster)$/i;
const EXTERNAL_URL_FN = /url\(\s*['"]?\s*(?:[a-z][a-z0-9+.-]*:|\/\/)/i;

/** An id the cloud copy can be asked for. Nothing that can climb a path. */
export function isValidAssetId(id: unknown): id is string {
  return typeof id === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(id);
}

export function isSafeSource(value: string): boolean {
  if (value.startsWith('asset:')) return isValidAssetId(value.slice('asset:'.length));
  if (/^data:image\/(png|jpe?g|webp|gif|avif|svg\+xml);/i.test(value)) return true;
  // A path of the app's own, never protocol-relative.
  if (value.startsWith('/') && !value.startsWith('//') && !value.includes('\\')) return true;
  return false;
}

function cleanValue(key: string, value: unknown, depth: number): { ok: boolean; value?: unknown } {
  if (value === null || typeof value === 'boolean') return { ok: true, value };
  if (typeof value === 'number') return Number.isFinite(value) ? { ok: true, value } : { ok: false };
  if (typeof value === 'string') {
    if (value.length > MAX_VALUE_CHARS) return { ok: false };
    if (SOURCE_KEY.test(key) && value !== '' && !isSafeSource(value)) return { ok: false };
    if (EXTERNAL_URL_FN.test(value)) return { ok: false };
    return { ok: true, value };
  }
  if (typeof value !== 'object' || depth >= MAX_DEPTH) return { ok: false };
  if (Array.isArray(value)) {
    if (value.length > 4_096) return { ok: false };
    const out: unknown[] = [];
    for (const item of value) {
      const cleaned = cleanValue(key, item, depth + 1);
      if (cleaned.ok) out.push(cleaned.value);
    }
    return { ok: true, value: out };
  }
  const out: Record<string, unknown> = {};
  let count = 0;
  for (const [childKey, child] of Object.entries(value as Record<string, unknown>)) {
    if (FORBIDDEN_KEYS.has(childKey) || childKey.length > MAX_KEY_LENGTH) continue;
    if (++count > MAX_KEYS) break;
    const cleaned = cleanValue(childKey, child, depth + 1);
    if (cleaned.ok) out[childKey] = cleaned.value;
  }
  return { ok: true, value: out };
}

/**
 * One element or board as read out of the document: a plain object with only
 * safe keys and values. Keys that do not pass are left out, the rest is kept.
 */
export function cleanRecord(source: Iterable<[string, unknown]>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  let count = 0;
  let chars = 0;
  for (const [key, value] of source) {
    if (FORBIDDEN_KEYS.has(key) || key.length > MAX_KEY_LENGTH) continue;
    if (++count > MAX_KEYS) break;
    const cleaned = cleanValue(key, value, 0);
    if (!cleaned.ok) continue;
    if (typeof cleaned.value === 'string') chars += cleaned.value.length;
    else if (cleaned.value && typeof cleaned.value === 'object') chars += JSON.stringify(cleaned.value).length;
    if (chars > MAX_ELEMENT_CHARS) continue;
    out[key] = cleaned.value;
  }
  return out;
}

export const COLLAB_LIMITS = { MAX_BOARDS, MAX_ELEMENTS_PER_BOARD };

/**
 * True when applying `next` over `current` would throw away most of the
 * canvas: every board, or more than half of four or more. One person doing that
 * on purpose is rare enough that the others are asked before it lands.
 */
export function isMassRemoval(current: ArtboardState[], next: ArtboardState[]): boolean {
  if (current.length === 0) return false;
  if (next.length === 0) return true;
  return current.length >= 4 && next.length * 2 < current.length;
}
