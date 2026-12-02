// What a template's own words claim, and what language they are in.
//
// A template ships with copy written for an imaginary app: "4.8 rating",
// "#1 Users' choice award". Dropped into a real project and uploaded as is,
// those are statements about the user's app that nobody has checked. Both
// stores reject listings that make claims the app cannot back up, so the
// intake flow points them out. Pure, so it is tested without a browser.

import type { ArtboardState, TextElementProps } from '@/types/artboard';

export interface SampleClaim {
  boardName: string;
  elementId: string;
  text: string;
}

const CLAIM_PATTERNS: RegExp[] = [
  /#\s?1\b/,
  /\bno\.?\s?1\b/i,
  /\b\d[\d,.]*\s?(\+|k\b|m\b)/i,
  /\b[1-5]\.\d\s?(★|stars?|\/\s?5)/i,
  /\b(rating|rated|award|awards|winner|million|billion|best app|top[- ]rated|app of the day)\b/i,
  /\b(users|editors?)['’]?s?\s+choice\b/i,
  /\bfeatured (by|in|on)\b/i,
  /★{2,}/,
  /(受賞|第\s?1位|ランキング|満足度|万人|累計|ダウンロード数)/,
];

const JAPANESE = /[぀-ヿ一-鿿]/;
const LATIN_WORD = /[A-Za-z]{3,}/;

function textElements(boards: ArtboardState[]) {
  return boards.flatMap((board) =>
    (board.elements ?? [])
      .filter((el): el is TextElementProps => el.type === 'text')
      .map((el) => ({ board, el }))
  );
}

/** Text that reads as a fact about the app: a rating, an award, a count of users. */
export function findSampleClaims(boards: ArtboardState[]): SampleClaim[] {
  const found: SampleClaim[] = [];
  for (const { board, el } of textElements(boards)) {
    const text = (el.content ?? '').trim();
    if (!text) continue;
    if (CLAIM_PATTERNS.some((pattern) => pattern.test(text))) {
      found.push({ boardName: board.name, elementId: el.id, text });
    }
  }
  return found;
}

/**
 * The language the template's own copy is written in. Japanese wins when both
 * appear, because a Japanese layout with an English brand name is still
 * Japanese. Null when there is no real copy to judge.
 */
export function detectCopyLocale(boards: ArtboardState[]): 'ja' | 'en-US' | null {
  const all = textElements(boards).map(({ el }) => el.content ?? '').join(' ');
  if (JAPANESE.test(all)) return 'ja';
  if (LATIN_WORD.test(all)) return 'en-US';
  return null;
}
