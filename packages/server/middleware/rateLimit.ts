import type { NextFunction, Request, Response } from 'express';
import type { Database } from '../db';

export interface RateLimiterOptions {
  requestsPerMinute: number;
  windowMs?: number;
  db?: Database;
  now?: () => number;
}

/**
 * Fixed/sliding-window rate limiter persisted in SQLite (rate_limits table).
 * Never rate-limits `/dev/mock-pay` so local dev payment unlocks never deadlock.
 */
export function createRateLimiter(options: RateLimiterOptions) {
  const { requestsPerMinute, windowMs = 60_000, db, now = () => Date.now() } = options;
  const hits = new Map<string, number[]>();
  let opCount = 0;

  return (req: Request, res: Response, next: NextFunction): void => {
    if (requestsPerMinute <= 0 || req.path.startsWith('/dev/mock-pay')) {
      next();
      return;
    }

    const currentMs = now();
    const cutoff = currentMs - windowMs;
    const forwarded = req.header('x-forwarded-for')?.split(',')[0]?.trim();
    const key = `${req.method}:${forwarded || req.ip || req.socket.remoteAddress || 'unknown'}`;

    let count: number;
    let oldest: number | null;
    if (db) {
      opCount++;
      if (opCount % 200 === 0) db.pruneRateLimits(currentMs - windowMs * 2);
      count = db.countRateHits(key, cutoff);
      oldest = db.oldestRateHit(key, cutoff);
      if (count < requestsPerMinute) {
        db.recordRateHit(key, currentMs);
      }
    } else {
      if (hits.size > 5000) {
        for (const [k, list] of hits.entries()) {
          const recent = list.filter((ts) => ts > cutoff);
          if (recent.length === 0) hits.delete(k);
          else hits.set(k, recent);
        }
      }
      const list = (hits.get(key) ?? []).filter((ts) => ts > cutoff);
      count = list.length;
      oldest = list[0] ?? null;
      if (count < requestsPerMinute) {
        list.push(currentMs);
        hits.set(key, list);
      }
    }

    if (count >= requestsPerMinute) {
      const ref = oldest ?? currentMs;
      const retryAfterSec = Math.max(1, Math.ceil((ref + windowMs - currentMs) / 1000));
      res.setHeader('Retry-After', String(retryAfterSec));
      res.status(429).json({
        error: 'rate_limit_exceeded',
        limitPerMinute: requestsPerMinute,
        retryAfterSec,
      });
      return;
    }

    res.setHeader('X-RateLimit-Limit', String(requestsPerMinute));
    res.setHeader('X-RateLimit-Remaining', String(Math.max(0, requestsPerMinute - count - 1)));
    next();
  };
}
