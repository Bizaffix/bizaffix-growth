/**
 * Fixed-window counter kept in memory. The API runs as a single process, so this is
 * enough; switch to Redis if the API is ever scaled to several replicas.
 */
export class RateLimiter {
  private readonly hits = new Map<string, { count: number; resetAt: number }>();

  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
  ) {}

  /** Records one hit for `key`; false when the key is over its limit for this window. */
  take(key: string, now = Date.now()): boolean {
    if (this.hits.size > 10_000) this.purge(now);
    const entry = this.hits.get(key);
    if (!entry || entry.resetAt <= now) {
      this.hits.set(key, { count: 1, resetAt: now + this.windowMs });
      return this.limit >= 1;
    }
    entry.count++;
    return entry.count <= this.limit;
  }

  private purge(now: number) {
    for (const [k, v] of this.hits) if (v.resetAt <= now) this.hits.delete(k);
  }
}
