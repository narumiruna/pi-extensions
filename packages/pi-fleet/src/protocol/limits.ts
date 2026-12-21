export class ReplayWindow {
  private readonly entries = new Map<string, number>();

  constructor(
    private readonly capacity: number,
    private readonly ttlMs: number,
  ) {
    if (!Number.isInteger(capacity) || capacity < 1) throw new Error("Replay capacity is invalid");
    if (!Number.isFinite(ttlMs) || ttlMs < 1) throw new Error("Replay TTL is invalid");
  }

  accept(key: string, now: number): boolean {
    if (this.has(key, now)) return false;
    this.record(key, now);
    return true;
  }

  has(key: string, now: number): boolean {
    this.prune(now);
    return this.entries.has(key);
  }

  record(key: string, now: number): void {
    this.prune(now);
    this.entries.delete(key);
    this.entries.set(key, now + this.ttlMs);
    while (this.entries.size > this.capacity) {
      const oldest = this.entries.keys().next().value as string | undefined;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
  }

  get size(): number {
    return this.entries.size;
  }

  private prune(now: number): void {
    for (const [key, expiresAt] of this.entries) {
      if (expiresAt > now) continue;
      this.entries.delete(key);
    }
  }
}

export class FixedWindowRateLimiter {
  private readonly entries = new Map<string, { start: number; count: number }>();

  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
    private readonly maxKeys = 128,
  ) {
    if (!Number.isInteger(limit) || limit < 1) throw new Error("Rate limit is invalid");
    if (!Number.isFinite(windowMs) || windowMs < 1) throw new Error("Rate window is invalid");
    if (!Number.isInteger(maxKeys) || maxKeys < 1) throw new Error("Rate key limit is invalid");
  }

  accept(key: string, now: number): boolean {
    const current = this.entries.get(key);
    if (!current || now - current.start >= this.windowMs || now < current.start) {
      this.entries.delete(key);
      this.entries.set(key, { start: now, count: 1 });
      this.trim();
      return true;
    }
    if (current.count >= this.limit) return false;
    current.count += 1;
    this.entries.delete(key);
    this.entries.set(key, current);
    return true;
  }

  retryAfterMs(key: string, now: number): number {
    const current = this.entries.get(key);
    if (!current || now < current.start || now - current.start >= this.windowMs) return 0;
    return Math.max(1, current.start + this.windowMs - now);
  }

  private trim(): void {
    while (this.entries.size > this.maxKeys) {
      const oldest = this.entries.keys().next().value as string | undefined;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
  }
}
