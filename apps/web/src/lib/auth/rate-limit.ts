/**
 * Fixed-window attempt counter kept in process memory.
 *
 * Limitation: state is per server instance and is lost on restart. Behind several instances or a
 * serverless platform, replace the store with a shared one (Redis, PostgreSQL) keyed the same way.
 */
export class AttemptLimiter {
  private hits = new Map<string, { count: number; reset: number }>();
  readonly limit: number;
  readonly windowMs: number;
  private now: () => number;
  constructor(limit: number, windowMs: number, now: () => number = Date.now) {
    this.limit = limit;
    this.windowMs = windowMs;
    this.now = now;
  }

  /** Remaining attempts before the key is blocked; 0 means blocked. */
  remaining(key: string) {
    const e = this.entry(key);
    return e ? Math.max(0, this.limit - e.count) : this.limit;
  }

  blocked(key: string) {
    return this.remaining(key) === 0;
  }

  /** Records one attempt and returns the count in the current window. */
  hit(key: string) {
    const e = this.entry(key) ?? { count: 0, reset: this.now() + this.windowMs };
    e.count++;
    this.hits.set(key, e);
    if (this.hits.size > 10_000) this.sweep();
    return e.count;
  }

  clear(key: string) {
    this.hits.delete(key);
  }

  private entry(key: string) {
    const e = this.hits.get(key);
    if (e && e.reset <= this.now()) {
      this.hits.delete(key);
      return undefined;
    }
    return e;
  }

  private sweep() {
    const t = this.now();
    for (const [k, e] of this.hits) if (e.reset <= t) this.hits.delete(k);
  }
}
