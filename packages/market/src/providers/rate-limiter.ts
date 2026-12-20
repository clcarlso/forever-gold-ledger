import type { RateLimit } from "./policy";

/** Sliding-window limiter that keeps each provider under its published limits. */
export class RateLimiter {
  private readonly calls: number[] = [];
  constructor(
    private readonly limit: RateLimit,
    private readonly now: () => number = Date.now,
  ) {}

  private count(windowMs: number): number {
    const t = this.now();
    return this.calls.filter((c) => t - c < windowMs).length;
  }

  /** True if a call may be made now; records it when it may. */
  tryAcquire(): boolean {
    const windows: [number | undefined, number][] = [
      [this.limit.perMinute, 60_000],
      [this.limit.perHour, 3_600_000],
      [this.limit.perDay, 86_400_000],
    ];
    for (const [max, ms] of windows) if (max !== undefined && this.count(ms) >= max) return false;
    this.calls.push(this.now());
    const dayAgo = this.now() - 86_400_000;
    while (this.calls.length && this.calls[0]! < dayAgo) this.calls.shift();
    return true;
  }
}

/** Read max-age seconds from a Cache-Control header. */
export function cacheMaxAge(header: string | null): number | null {
  if (!header) return null;
  if (/no-store/i.test(header)) return 0;
  const m = header.match(/max-age=(\d+)/i);
  return m ? Number(m[1]) : null;
}
