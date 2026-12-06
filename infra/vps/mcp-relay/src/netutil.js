// Small helpers shared by the relay and the signalling server: who is calling,
// and how often.

/**
 * The address a request came from.
 *
 * The container is never published to the host, so every request arrives
 * through Caddy, and Caddy writes the real peer into X-Forwarded-For. The
 * rightmost entry is the one the nearest proxy appended, so it is the only one
 * a caller cannot choose. With `trustProxy` off, or with no header, the socket
 * address is used.
 */
export function clientIp(req, trustProxy = true) {
  if (trustProxy) {
    const forwarded = String(req.headers['x-forwarded-for'] || '');
    if (forwarded) {
      const last = forwarded.split(',').pop().trim();
      if (last) return last.slice(0, 64);
    }
  }
  return String(req.socket?.remoteAddress || 'unknown');
}

/** True for a request that reached the container directly, not through Caddy. */
export function isDirectLoopback(req) {
  if (req.headers['x-forwarded-for']) return false;
  const addr = String(req.socket?.remoteAddress || '');
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
}

/**
 * A fixed-window counter per key: `hit(key)` is false once the key has been
 * seen more than `limit` times inside `windowMs`. Keys are swept as windows
 * expire, and the table is capped so a flood of distinct keys cannot grow it
 * without bound (past the cap, new keys are refused).
 */
export class RateLimiter {
  constructor({ limit, windowMs, maxKeys = 20_000, now = () => Date.now() }) {
    this.limit = limit;
    this.windowMs = windowMs;
    this.maxKeys = maxKeys;
    this.now = now;
    this.hits = new Map();
  }

  hit(key) {
    const t = this.now();
    let entry = this.hits.get(key);
    if (entry && t - entry.start >= this.windowMs) entry = undefined;
    if (!entry) {
      if (this.hits.size >= this.maxKeys) {
        this.sweep();
        if (this.hits.size >= this.maxKeys) return false;
      }
      entry = { start: t, count: 0 };
      this.hits.set(key, entry);
    }
    entry.count += 1;
    return entry.count <= this.limit;
  }

  sweep() {
    const t = this.now();
    for (const [key, entry] of this.hits) {
      if (t - entry.start >= this.windowMs) this.hits.delete(key);
    }
  }
}

/** A counter of live things per key (sockets per address, say). */
export class Gauge {
  constructor() {
    this.counts = new Map();
  }
  get(key) {
    return this.counts.get(key) || 0;
  }
  up(key) {
    this.counts.set(key, this.get(key) + 1);
  }
  down(key) {
    const n = this.get(key) - 1;
    if (n <= 0) this.counts.delete(key);
    else this.counts.set(key, n);
  }
}
