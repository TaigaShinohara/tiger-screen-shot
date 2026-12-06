/**
 * Which pages may talk to this extension.
 *
 * The content script that carries a page's messages is injected only on the
 * origins in the manifest's `content_scripts[0].matches`, and that list is the
 * one source of truth: the bridge and the background worker both read it back
 * from the manifest instead of keeping a second copy that could drift.
 *
 * Being listed is not enough on its own. A page that can reach the bridge can
 * ask for a prompt to be run in the user's signed-in Claude, ChatGPT or Gemini
 * and read the answer, so every origin outside `TRUSTED_ORIGINS` also has to be
 * approved by the user once (see approval.ts).
 */

/** The editor this extension ships for. Installing the extension is the consent. */
export const TRUSTED_ORIGINS: readonly string[] = [
  'https://editor.openscrgen.app',
  'https://openscrgen.app',
];

/**
 * The origin a match pattern covers, or null for a pattern that is not one exact
 * origin. A wildcard host (`https://*.github.io/*`) names every site under it,
 * which is exactly the reach this list exists to avoid, so it never counts.
 */
export function originOfMatch(pattern: string): string | null {
  const m = /^(https?):\/\/([^/*]+)(?:\/.*)?$/.exec(pattern);
  if (!m) return null;
  const host = m[2];
  if (host.includes('*')) return null;
  return `${m[1]}://${host}`;
}

export function originsOfMatches(patterns: readonly string[]): string[] {
  const out: string[] = [];
  for (const pattern of patterns) {
    const origin = originOfMatch(pattern);
    if (origin && !out.includes(origin)) out.push(origin);
  }
  return out;
}

/** The origin of a URL as a string, or null when it is not an http(s) page. */
export function originOfUrl(url: string | undefined): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

export function isTrusted(origin: string): boolean {
  return TRUSTED_ORIGINS.includes(origin);
}

/** What the user may be asked about, and what they have already said yes to. */
export interface OriginPolicy {
  /** From the manifest: the only origins the bridge runs on. */
  listed: readonly string[];
  /** Origins the user approved, from storage. */
  approved: readonly string[];
}

export type OriginVerdict = 'allowed' | 'needs-approval' | 'refused';

export function judgeOrigin(origin: string | null, policy: OriginPolicy): OriginVerdict {
  if (!origin || !policy.listed.includes(origin)) return 'refused';
  if (isTrusted(origin) || policy.approved.includes(origin)) return 'allowed';
  return 'needs-approval';
}

/** Limits on what one request may carry into the user's assistant account. */
export const MAX_PROMPT_CHARS = 400_000;
export const MAX_IMAGES = 12;
export const MAX_IMAGE_DATA_URL_CHARS = 16 * 1024 * 1024;
export const MAX_FILE_NAME_CHARS = 200;

export function validateGenerate(
  payload: unknown,
  providers: readonly string[]
): { ok: true } | { ok: false; reason: string } {
  if (!payload || typeof payload !== 'object') return { ok: false, reason: 'missing payload' };
  const { provider, prompt, images } = payload as Record<string, unknown>;
  if (typeof provider !== 'string' || !providers.includes(provider)) return { ok: false, reason: 'unknown provider' };
  if (typeof prompt !== 'string' || prompt.length === 0 || prompt.length > MAX_PROMPT_CHARS) {
    return { ok: false, reason: 'the prompt is empty or too long' };
  }
  if (!Array.isArray(images) || images.length > MAX_IMAGES) return { ok: false, reason: 'too many images' };
  for (const image of images) {
    const { fileName, dataUrl } = (image ?? {}) as Record<string, unknown>;
    if (typeof fileName !== 'string' || fileName.length > MAX_FILE_NAME_CHARS) return { ok: false, reason: 'bad image name' };
    if (typeof dataUrl !== 'string' || dataUrl.length > MAX_IMAGE_DATA_URL_CHARS || !/^data:image\/[a-z0-9.+-]+;base64,/i.test(dataUrl)) {
      return { ok: false, reason: 'an image is not a picture data URL, or is too large' };
    }
  }
  return { ok: true };
}
