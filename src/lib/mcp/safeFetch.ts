// Fetching a URL an MCP client hands us (upload_asset, upload_recording).
//
// The URL comes from a tool call, and a relay client (`ctx.agent === false`)
// can send anything. So the fetch is bounded in size and time, never aims at
// the machine's own network, and the bytes are read as a stream that stops at
// the limit instead of `.blob()` pulling a whole body into WKWebView memory
// (issue #19).

export const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
export const MAX_VIDEO_BYTES = 96 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 30_000;

/** Whether `host` is an IPv4 literal in a private, loopback, link-local or otherwise non-public range. */
function privateIPv4(host: string): boolean {
  const parts = host.split('.');
  if (parts.length !== 4 || !parts.every((p) => /^\d{1,3}$/.test(p))) return false;
  const [a, b] = parts.map(Number);
  if (parts.some((p) => Number(p) > 255)) return false;
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0) ||
    (a === 198 && (b === 18 || b === 19)) ||
    a >= 224
  );
}

/** Whether `host` (as `URL.hostname` prints it) names this machine or its network. */
export function isPrivateHost(hostname: string): boolean {
  let host = hostname.toLowerCase().replace(/\.$/, '');
  if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1);
  if (!host) return true;
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal') || host.endsWith('.lan') || host.endsWith('.home.arpa')) {
    return true;
  }
  if (host.includes(':')) {
    // IPv6 literal. A mapped IPv4 address is judged as that address.
    const mapped = /^(?:0{0,4}:){0,5}(?:ffff:)?(\d{1,3}(?:\.\d{1,3}){3})$/.exec(host) ?? /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(host);
    if (mapped) return privateIPv4(mapped[1]);
    const hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(host);
    if (hex) {
      const hi = parseInt(hex[1], 16);
      const lo = parseInt(hex[2], 16);
      return privateIPv4(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
    }
    return (
      host === '::' ||
      host === '::1' ||
      /^f[cd][0-9a-f]{2}:/.test(host) || // unique local
      /^fe[89ab][0-9a-f]:/.test(host) || // link local
      /^ff[0-9a-f]{2}:/.test(host) // multicast
    );
  }
  if (privateIPv4(host)) return true;
  // 2130706433, 0x7f.1 and 0177.0.0.1 are read as addresses by some stacks.
  if (/^(?:0x[0-9a-f]+|\d+)(?:\.(?:0x[0-9a-f]+|\d+))*$/i.test(host) && !/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) return true;
  return false;
}

/** Throws when `address` is not an http(s) URL on a public host. */
export function assertPublicUrl(address: string): URL {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    throw new Error('That is not a valid URL.');
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('Only http(s) URLs can be fetched.');
  if (url.username || url.password) throw new Error('A URL with a user name or password is not fetched.');
  if (isPrivateHost(url.hostname)) {
    throw new Error('That address is on this computer or its local network, so it is not fetched.');
  }
  return url;
}

/** The size a data: URL will decode to, from its text, before anything decodes it. */
export function dataUrlBytes(source: string): number {
  const comma = source.indexOf(',');
  if (comma === -1) return source.length;
  const head = source.slice(0, comma);
  const body = source.length - comma - 1;
  return /;base64/i.test(head) ? Math.floor((body * 3) / 4) : body;
}

function tooBig(limit: number, what: string): Error {
  return new Error(`That ${what} is larger than ${Math.round(limit / (1024 * 1024))}MB.`);
}

/** Read a response body up to `limit` bytes, stopping the transfer as soon as it is passed. */
export async function readLimited(response: Response, limit: number, what: string): Promise<Blob> {
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > limit) {
    void response.body?.cancel().catch(() => {});
    throw tooBig(limit, what);
  }
  const type = response.headers.get('content-type')?.split(';')[0].trim() ?? '';
  if (!response.body) {
    const blob = await response.blob();
    if (blob.size > limit) throw tooBig(limit, what);
    return blob;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      void reader.cancel().catch(() => {});
      throw tooBig(limit, what);
    }
    chunks.push(value);
  }
  return new Blob(chunks as BlobPart[], { type });
}

/** Whether a blob's declared type is one of `prefix/` kinds (an empty type is judged later, by decoding). */
export function assertMime(blob: Blob, prefix: 'image' | 'video', what: string): void {
  if (blob.type && !blob.type.startsWith(`${prefix}/`)) {
    throw new Error(`That ${what} came back as ${blob.type}, not ${prefix === 'image' ? 'an image' : 'a video'}.`);
  }
}

/**
 * Fetch a data: URL or a public http(s) URL as a blob no larger than `limit`.
 * A browser cannot show where a redirect goes before following it, so the
 * address the response ends at is checked too and its body is thrown away
 * when that is a private one.
 */
export async function fetchBlobLimited(
  source: string,
  options: { limit: number; what: string; kind: 'image' | 'video' }
): Promise<Blob> {
  const { limit, what, kind } = options;
  if (source.startsWith('data:')) {
    if (dataUrlBytes(source) > limit) throw tooBig(limit, what);
    const blob = await (await fetch(source)).blob();
    if (blob.size > limit) throw tooBig(limit, what);
    assertMime(blob, kind, what);
    return blob;
  }
  assertPublicUrl(source);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const response = await fetch(source, { signal: controller.signal, credentials: 'omit', redirect: 'follow', referrerPolicy: 'no-referrer' });
    if (response.url) assertPublicUrl(response.url);
    if (!response.ok) throw new Error(`Could not fetch that ${what} (HTTP ${response.status}).`);
    const blob = await readLimited(response, limit, what);
    assertMime(blob, kind, what);
    return blob;
  } catch (error) {
    if (controller.signal.aborted) throw new Error(`Fetching that ${what} took longer than ${FETCH_TIMEOUT_MS / 1000} seconds.`);
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

/** Decode bare base64 into a blob, refusing one that would pass `limit` before decoding it. */
export async function blobFromBase64(base64: string, mime: string, options: { limit: number; what: string }): Promise<Blob> {
  const clean = base64.replace(/\s+/g, '');
  if (Math.floor((clean.length * 3) / 4) > options.limit) throw tooBig(options.limit, options.what);
  return (await fetch(`data:${mime};base64,${clean}`)).blob();
}
