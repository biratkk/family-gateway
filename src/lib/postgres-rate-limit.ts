import type { Db } from '../db/app-db.ts';
import type { Clock } from './time.ts';
import type { RateLimitResult } from './rate-limit.ts';

export class PostgresRateLimiter {
  private readonly db: Db;
  private readonly clock: Clock;

  constructor(db: Db, clock: Clock) {
    this.db = db;
    this.clock = clock;
  }

  async consume(key: string, limit: number, windowMs: number, amount = 1): Promise<RateLimitResult> {
    return this.db.transaction(async (tx) => {
      const startedAt = this.clock.now().getTime();
      await tx.run(
        `DELETE FROM rate_limit_windows WHERE key IN (
          SELECT key FROM rate_limit_windows WHERE expires_at <= ? ORDER BY expires_at
          LIMIT 32 FOR UPDATE SKIP LOCKED
        )`,
        [startedAt],
      );
      await tx.run(
        'INSERT INTO rate_limit_windows (key, expires_at) VALUES (?, ?) ON CONFLICT (key) DO NOTHING',
        [key, startedAt + windowMs],
      );
      const row = await tx.get<{ entries: Array<{ at: number; amount: number }> }>(
        'SELECT entries FROM rate_limit_windows WHERE key = ? FOR UPDATE',
        [key],
      );
      if (!row) throw new Error('Could not lock the rate limit window.');
      const now = this.clock.now().getTime();
      const entries = row.entries.filter(({ at }) => at > now - windowMs);
      if (entries.reduce((sum, entry) => sum + entry.amount, 0) + amount > limit) {
        const oldest = entries[0];
        const remaining = oldest ? oldest.at + windowMs - now : windowMs;
        return { allowed: false, retryAfterSeconds: Math.ceil(remaining / 1000), entryId: null };
      }
      entries.push({ at: now, amount });
      await tx.run('UPDATE rate_limit_windows SET entries = ?::jsonb, expires_at = ? WHERE key = ?', [
        JSON.stringify(entries),
        now + windowMs,
        key,
      ]);
      return { allowed: true, retryAfterSeconds: 0, entryId: null };
    });
  }
}
