/**
 * SQLite persistence layer using Node's built-in `node:sqlite` (DatabaseSync).
 * Zero native build dependencies, fully ACID, persists orders, swaps, quotes,
 * watcher snapshots and rate-limit buckets.
 */

import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { Order, OrderSide, OrderStatus, TrackedSwap, SwapState, SwapKind, SwapMode, SwapQuote, MainnetSnapshot } from './types';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS orders (
  id TEXT PRIMARY KEY,
  side TEXT NOT NULL,
  price_usdt_per_btc TEXT NOT NULL,
  amount_sats TEXT NOT NULL,
  remaining_sats TEXT NOT NULL,
  owner TEXT NOT NULL,
  swapstring TEXT,
  status TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_orders_status_side ON orders(status, side);

CREATE TABLE IF NOT EXISTS swaps (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  mode TEXT NOT NULL,
  state TEXT NOT NULL,
  payment_hash TEXT NOT NULL,
  swapstring TEXT NOT NULL,
  taker INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  error TEXT,
  data_json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_swaps_state ON swaps(state);

CREATE TABLE IF NOT EXISTS quotes (
  quote_id TEXT PRIMARY KEY,
  direction TEXT NOT NULL,
  btc_sats TEXT NOT NULL,
  usdt_base TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  data_json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS watcher_snapshots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  state TEXT NOT NULL,
  block_height INTEGER,
  supply_positive INTEGER NOT NULL,
  lightning_supported INTEGER,
  recorded_at INTEGER NOT NULL,
  data_json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_watcher_recorded ON watcher_snapshots(recorded_at);

CREATE TABLE IF NOT EXISTS rate_limits (
  key TEXT NOT NULL,
  ts INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_rate_limits_key_ts ON rate_limits(key, ts);

CREATE TABLE IF NOT EXISTS l402_consumption (
  token_id TEXT PRIMARY KEY,
  count INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
`;

export class Database {
  readonly db: DatabaseSync;
  readonly filePath: string;

  constructor(filePath: string) {
    this.filePath = filePath;
    if (filePath !== ':memory:') {
      fs.mkdirSync(path.dirname(path.resolve(filePath)), { recursive: true });
    }
    this.db = new DatabaseSync(filePath);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.db.exec(SCHEMA);
  }

  close(): void {
    this.db.close();
  }

  saveOrder(order: Order): void {
    this.db
      .prepare(
        `INSERT INTO orders (id, side, price_usdt_per_btc, amount_sats, remaining_sats, owner, swapstring, status, created_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           remaining_sats = excluded.remaining_sats,
           status = excluded.status,
           expires_at = excluded.expires_at`,
      )
      .run(
        order.id,
        order.side,
        order.priceUsdtPerBtc,
        order.amountSats,
        order.remainingSats,
        order.owner,
        order.swapstring ?? null,
        order.status,
        order.createdAt,
        order.expiresAt,
      );
  }

  deleteOrder(id: string): void {
    this.db.prepare('DELETE FROM orders WHERE id = ?').run(id);
  }

  loadOpenOrders(): Order[] {
    const rows = this.db
      .prepare("SELECT * FROM orders WHERE status IN ('open', 'partially_filled')")
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      side: String(r.side) as OrderSide,
      priceUsdtPerBtc: String(r.price_usdt_per_btc),
      amountSats: String(r.amount_sats),
      remainingSats: String(r.remaining_sats),
      owner: String(r.owner),
      ...(r.swapstring ? { swapstring: String(r.swapstring) } : {}),
      status: String(r.status) as OrderStatus,
      createdAt: Number(r.created_at),
      expiresAt: Number(r.expires_at),
    }));
  }

  saveSwap(swap: TrackedSwap): void {
    this.db
      .prepare(
        `INSERT INTO swaps (id, kind, mode, state, payment_hash, swapstring, taker, created_at, expires_at, updated_at, error, data_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           state = excluded.state,
           updated_at = excluded.updated_at,
           error = excluded.error,
           data_json = excluded.data_json`,
      )
      .run(
        swap.id,
        swap.kind,
        swap.mode,
        swap.state,
        swap.paymentHash,
        swap.swapstring,
        swap.taker ? 1 : 0,
        swap.createdAt,
        swap.expiresAt,
        swap.updatedAt,
        swap.error ?? null,
        JSON.stringify(swap),
      );
  }

  saveQuote(quote: SwapQuote): void {
    this.db
      .prepare(
        `INSERT INTO quotes (quote_id, direction, btc_sats, usdt_base, created_at, expires_at, data_json)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(quote_id) DO NOTHING`,
      )
      .run(
        quote.quoteId,
        quote.direction,
        quote.btcSats,
        quote.usdtBaseUnits,
        quote.createdAt,
        quote.expiresAt,
        JSON.stringify(quote),
      );
  }

  loadSwaps(): TrackedSwap[] {
    const rows = this.db.prepare('SELECT data_json FROM swaps ORDER BY created_at ASC').all() as Array<{
      data_json: string;
    }>;
    const out: TrackedSwap[] = [];
    for (const r of rows) {
      try {
        out.push(JSON.parse(r.data_json) as TrackedSwap);
      } catch {
        // skip corrupt row
      }
    }
    return out;
  }

  recordWatcherSnapshot(snap: MainnetSnapshot): void {
    this.db
      .prepare(
        `INSERT INTO watcher_snapshots (state, block_height, supply_positive, lightning_supported, recorded_at, data_json)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        snap.state,
        snap.chain.blocks,
        snap.pinnedAsset.supplyPositive ? 1 : 0,
        snap.rlnMainnet.lightningSupported === null ? null : snap.rlnMainnet.lightningSupported ? 1 : 0,
        snap.updatedAt,
        JSON.stringify(snap),
      );
    // Keep table bounded (last 5000 snapshots).
    this.db
      .prepare(
        `DELETE FROM watcher_snapshots WHERE id NOT IN (
           SELECT id FROM watcher_snapshots ORDER BY id DESC LIMIT 5000
         )`,
      )
      .run();
  }

  getRecentSnapshots(limit = 20): Array<{ recordedAt: number; state: string }> {
    const rows = this.db
      .prepare('SELECT recorded_at, state FROM watcher_snapshots ORDER BY id DESC LIMIT ?')
      .all(Math.min(200, Math.max(1, limit))) as Array<{ recorded_at: number; state: string }>;
    return rows.map((r) => ({ recordedAt: Number(r.recorded_at), state: r.state }));
  }

  recordRateHit(key: string, nowMs: number): void {
    this.db.prepare('INSERT INTO rate_limits (key, ts) VALUES (?, ?)').run(key, nowMs);
  }

  pruneRateLimits(olderThanMs: number): void {
    this.db.prepare('DELETE FROM rate_limits WHERE ts < ?').run(olderThanMs);
  }

  countRateHits(key: string, sinceMs: number): number {
    const row = this.db
      .prepare('SELECT COUNT(*) as n FROM rate_limits WHERE key = ? AND ts > ?')
      .get(key, sinceMs) as { n: number };
    return Number(row.n);
  }

  oldestRateHit(key: string, sinceMs: number): number | null {
    const row = this.db
      .prepare('SELECT MIN(ts) as oldest FROM rate_limits WHERE key = ? AND ts > ?')
      .get(key, sinceMs) as { oldest: number | null };
    return row.oldest === null ? null : Number(row.oldest);
  }

  getConsumedCount(tokenId: string, nowSec: number): number | null {
    const row = this.db
      .prepare('SELECT count, expires_at FROM l402_consumption WHERE token_id = ?')
      .get(tokenId) as { count: number; expires_at: number } | undefined;
    if (!row || nowSec > row.expires_at) return null;
    return Number(row.count);
  }

  setConsumedCount(tokenId: string, count: number, expiresAt: number): void {
    this.db
      .prepare(
        `INSERT INTO l402_consumption (token_id, count, expires_at) VALUES (?, ?, ?)
         ON CONFLICT(token_id) DO UPDATE SET count = excluded.count, expires_at = excluded.expires_at`,
      )
      .run(tokenId, count, expiresAt);
  }

  pruneExpiredTokens(nowSec: number): void {
    this.db.prepare('DELETE FROM l402_consumption WHERE expires_at < ?').run(nowSec);
  }
}

export type { TrackedSwap, SwapState, SwapKind, SwapMode };
