import type { Clock } from './time.ts';

interface SlidingWindow {
  entries: Array<{ id: number; at: number; amount: number }>;
}

export interface RateLimitResult {
  allowed: boolean;
  retryAfterSeconds: number;
  entryId: number | null;
}

export class RateLimiter {
  private readonly windows = new Map<string, SlidingWindow>();
  private readonly clock: Clock;
  private nextEntryId = 1;

  constructor(clock: Clock) {
    this.clock = clock;
  }

  consume(key: string, limit: number, windowMs: number, amount = 1): RateLimitResult {
    const now = this.clock.now().getTime();
    const cutoff = now - windowMs;
    const existing = this.windows.get(key) ?? { entries: [] };
    const entries = existing.entries.filter((entry) => entry.at > cutoff);
    const used = entries.reduce((sum, entry) => sum + entry.amount, 0);
    if (used + amount > limit) {
      this.windows.set(key, { entries });
      const oldest = entries.find((entry) => entry.amount > 0) ?? entries[0];
      const retryAfterMs = oldest ? Math.max(1, oldest.at + windowMs - now) : windowMs;
      return { allowed: false, retryAfterSeconds: Math.ceil(retryAfterMs / 1000), entryId: null };
    }
    const entry = { id: this.nextEntryId++, at: now, amount };
    entries.push(entry);
    this.windows.set(key, { entries });
    this.prune(cutoff);
    return { allowed: true, retryAfterSeconds: 0, entryId: entry.id };
  }

  reconcile(key: string, entryId: number | null, actualAmount: number, windowMs: number): void {
    if (entryId === null || !Number.isSafeInteger(actualAmount) || actualAmount < 0) return;
    const now = this.clock.now().getTime();
    const cutoff = now - windowMs;
    const existing = this.windows.get(key);
    const entries = (existing?.entries ?? []).filter((entry) => entry.at > cutoff);
    const reserved = entries.find((entry) => entry.id === entryId);
    if (reserved) {
      reserved.amount = actualAmount;
    } else if (actualAmount > 0) {
      entries.push({ id: this.nextEntryId++, at: now, amount: actualAmount });
    }
    this.windows.set(key, { entries });
    this.prune(cutoff);
  }

  reset(key?: string): void {
    if (key === undefined) {
      this.windows.clear();
      return;
    }
    this.windows.delete(key);
  }

  private prune(cutoff: number): void {
    if (this.windows.size < 5000) return;
    for (const [key, window] of this.windows) {
      if (window.entries.length === 0 || window.entries[window.entries.length - 1]!.at <= cutoff) {
        this.windows.delete(key);
      }
    }
  }
}
