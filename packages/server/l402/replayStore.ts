import type { Database } from '../db';

/**
 * Anti-replay store for single-use / max-calls L402 macaroons.
 * When a SQLite `Database` is provided, consumption counters persist across restarts.
 */
export class ReplayStore {
  private readonly memory = new Map<string, { count: number; expiresAt: number }>();
  private readonly db?: Database;
  private ops = 0;

  constructor(db?: Database) {
    this.db = db;
  }

  consume(
    tokenId: string,
    maxCalls: number,
    expiresAt: number,
    nowSec: number = Math.floor(Date.now() / 1000),
  ): boolean {
    this.ops += 1;
    if (this.db) {
      if (this.ops % 100 === 0) this.db.pruneExpiredTokens(nowSec);
      const current = this.db.getConsumedCount(tokenId, nowSec) ?? 0;
      if (current >= maxCalls || maxCalls < 1) return false;
      this.db.setConsumedCount(tokenId, current + 1, expiresAt);
      return true;
    }

    if (this.ops % 100 === 0 || this.memory.size > 1000) {
      this.prune(nowSec);
    }
    const existing = this.memory.get(tokenId);
    if (existing && nowSec <= existing.expiresAt) {
      if (existing.count >= maxCalls) return false;
      existing.count += 1;
      return true;
    }
    if (maxCalls < 1) return false;
    this.memory.set(tokenId, { count: 1, expiresAt });
    return true;
  }

  prune(nowSec: number = Math.floor(Date.now() / 1000)): void {
    for (const [key, entry] of this.memory.entries()) {
      if (nowSec > entry.expiresAt) this.memory.delete(key);
    }
    if (this.db) this.db.pruneExpiredTokens(nowSec);
  }

  get size(): number {
    return this.memory.size;
  }
}
