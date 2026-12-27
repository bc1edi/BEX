/**
 * Order Book (packages/core/orderbook.ts)
 * Non-custodial BTC/USDTBitcoin order book with price-time priority.
 *
 * Convention:
 * - Base asset = BTC (quantities stored and matched in satoshis as BigInt).
 * - Quote asset = USDTBitcoin (prices expressed in USDT per 1 BTC).
 * - side = 'buy'  -> maker bids to BUY BTC (taker sells BTC -> receives USDT).
 * - side = 'sell' -> maker offers to SELL BTC (taker buys BTC -> pays USDT).
 */

import { randomUUID } from 'node:crypto';
import {
  parseAmountToBaseUnits,
  formatBaseUnits,
  BTC_PRECISION,
  USDT_PRECISION,
} from './assetRegistry';

export type OrderSide = 'buy' | 'sell';
export type OrderStatus = 'open' | 'partially_filled' | 'filled' | 'cancelled' | 'expired';

export interface Order {
  id: string;
  side: OrderSide;
  /** Price in USDT per 1 BTC (decimal string, up to 6 decimals). */
  priceUsdtPerBtc: string;
  /** Original order size in satoshis (decimal string). */
  amountSats: string;
  /** Remaining unfilled size in satoshis (decimal string). */
  remainingSats: string;
  owner: string;
  /** Optional atomic swapstring committed by an external maker (non-custodial). */
  swapstring?: string;
  status: OrderStatus;
  createdAt: number;
  expiresAt: number;
}

export interface AddOrderInput {
  id?: string;
  side: OrderSide;
  priceUsdtPerBtc: string | number;
  /** Base BTC size expressed in satoshis. */
  amountSats?: string | number | bigint;
  /** Alternative: size in BTC decimal units. */
  amountBtc?: string | number;
  owner?: string;
  swapstring?: string;
  ttlMs?: number;
  expiresAt?: number;
}

export interface OrderBookLevel {
  priceUsdtPerBtc: string;
  totalSats: string;
  orderCount: number;
}

export interface OrderBookSnapshot {
  bids: OrderBookLevel[];
  asks: OrderBookLevel[];
  bestBid: OrderBookLevel | null;
  bestAsk: OrderBookLevel | null;
  spreadUsdt: string | null;
  spreadBps: number | null;
  midPriceUsdtPerBtc: string | null;
  timestamp: number;
}

export interface MatchFill {
  orderId: string;
  maker: string;
  side: OrderSide;
  fillSats: bigint;
  priceUsdtPerBtc: string;
  /** USDT base units owed/received for this fill (floor rounded). */
  quoteUsdtBaseUnits: bigint;
  swapstring?: string;
}

export interface MatchResult {
  takerSide: OrderSide;
  requestedSats: bigint;
  filledSats: bigint;
  remainingSats: bigint;
  averagePriceUsdtPerBtc: string | null;
  totalQuoteBaseUnits: bigint;
  fills: MatchFill[];
}

export interface OrderBookOptions {
  capacity?: number;
  maxOrderBtcSats?: bigint;
  now?: () => number;
}

export class OrderBookError extends Error {
  readonly code:
    | 'INVALID_ORDER'
    | 'CAPACITY_EXCEEDED'
    | 'MAX_ORDER_EXCEEDED'
    | 'ORDER_NOT_FOUND'
    | 'ORDER_NOT_OPEN'
    | 'DUPLICATE_ORDER';
  constructor(code: OrderBookError['code'], message: string) {
    super(message);
    this.name = 'OrderBookError';
    this.code = code;
  }
}

function priceToBaseUnits(priceUsdtPerBtc: string | number): bigint {
  const base = parseAmountToBaseUnits(priceUsdtPerBtc, USDT_PRECISION);
  if (base <= 0n) throw new OrderBookError('INVALID_ORDER', 'Order price must be greater than zero');
  return base;
}

/** USDT base units for `sats` satoshis at `priceBaseUnits` (USDT*1e6 per BTC) without floating point. */
export function quoteUsdtBaseForSats(sats: bigint, priceBaseUnits: bigint): bigint {
  // priceUsdt = priceBase / 1e6; amountBtc = sats / 1e8; usdtBase = priceBase * sats / 1e8
  return (priceBaseUnits * sats) / 100_000_000n;
}

export class OrderBook {
  private readonly orders = new Map<string, Order>();
  private readonly capacity: number;
  private readonly maxOrderBtcSats: bigint;
  private readonly now: () => number;

  constructor(capacityOrOptions: number | OrderBookOptions = 1000) {
    const opts: OrderBookOptions =
      typeof capacityOrOptions === 'number'
        ? { capacity: capacityOrOptions }
        : capacityOrOptions;
    this.capacity = opts.capacity ?? 1000;
    this.maxOrderBtcSats = opts.maxOrderBtcSats ?? 100_000_000n; // default 1 BTC safety cap
    this.now = opts.now ?? (() => Date.now());
  }

  private expireStale(nowMs: number): void {
    for (const order of this.orders.values()) {
      if ((order.status === 'open' || order.status === 'partially_filled') && nowMs >= order.expiresAt) {
        order.status = 'expired';
      }
    }
  }

  private countActive(): number {
    let count = 0;
    for (const o of this.orders.values()) {
      if (o.status === 'open' || o.status === 'partially_filled') count++;
    }
    return count;
  }

  addOrder(input: AddOrderInput): Order {
    const nowMs = this.now();
    this.expireStale(nowMs);

    if (input.side !== 'buy' && input.side !== 'sell') {
      throw new OrderBookError('INVALID_ORDER', `Invalid order side: ${String(input.side)}`);
    }
    const id = input.id ?? randomUUID();
    if (this.orders.has(id)) {
      throw new OrderBookError('DUPLICATE_ORDER', `Order ${id} already exists`);
    }

    const priceBase = priceToBaseUnits(input.priceUsdtPerBtc);

    let amountSats: bigint;
    if (input.amountSats !== undefined) {
      amountSats =
        typeof input.amountSats === 'bigint'
          ? input.amountSats
          : parseAmountToBaseUnits(input.amountSats, 0);
    } else if (input.amountBtc !== undefined) {
      amountSats = parseAmountToBaseUnits(input.amountBtc, BTC_PRECISION);
    } else {
      throw new OrderBookError('INVALID_ORDER', 'amountSats or amountBtc is required');
    }

    if (amountSats <= 0n) {
      throw new OrderBookError('INVALID_ORDER', 'Order amount must be greater than zero');
    }
    if (amountSats > this.maxOrderBtcSats) {
      throw new OrderBookError(
        'MAX_ORDER_EXCEEDED',
        `Order size ${amountSats} sats exceeds max per-order limit of ${this.maxOrderBtcSats} sats`,
      );
    }
    if (this.countActive() >= this.capacity) {
      throw new OrderBookError('CAPACITY_EXCEEDED', 'Order book is at maximum capacity');
    }

    const expiresAt = input.expiresAt ?? nowMs + (input.ttlMs ?? 60 * 60 * 1000);
    if (!Number.isFinite(expiresAt) || expiresAt <= nowMs) {
      throw new OrderBookError('INVALID_ORDER', 'Order expiry must be in the future');
    }

    const order: Order = {
      id,
      side: input.side,
      priceUsdtPerBtc: formatBaseUnits(priceBase, USDT_PRECISION),
      amountSats: amountSats.toString(),
      remainingSats: amountSats.toString(),
      owner: input.owner ?? 'external',
      ...(input.swapstring ? { swapstring: input.swapstring } : {}),
      status: 'open',
      createdAt: nowMs,
      expiresAt,
    };

    this.orders.set(id, order);
    return { ...order };
  }

  getOrder(id: string): Order | undefined {
    this.expireStale(this.now());
    const o = this.orders.get(id);
    return o ? { ...o } : undefined;
  }

  cancelOrder(id: string, owner?: string): Order {
    this.expireStale(this.now());
    const o = this.orders.get(id);
    if (!o) throw new OrderBookError('ORDER_NOT_FOUND', `Order ${id} not found`);
    if (o.status !== 'open' && o.status !== 'partially_filled') {
      throw new OrderBookError('ORDER_NOT_OPEN', `Order ${id} is not open (status=${o.status})`);
    }
    if (owner !== undefined && o.owner !== owner) {
      throw new OrderBookError('ORDER_NOT_OPEN', `Order ${id} belongs to a different maker`);
    }
    o.status = 'cancelled';
    return { ...o };
  }

  getOpenOrders(side?: OrderSide): Order[] {
    this.expireStale(this.now());
    const list = [...this.orders.values()].filter(
      (o) =>
        (o.status === 'open' || o.status === 'partially_filled') &&
        (!side || o.side === side),
    );
    if (side === 'buy') list.sort(this.sortBids);
    else if (side === 'sell') list.sort(this.sortAsks);
    else list.sort((a, b) => a.createdAt - b.createdAt);
    return list.map((o) => ({ ...o }));
  }

  getAllOrders(): Order[] {
    this.expireStale(this.now());
    return [...this.orders.values()].map((o) => ({ ...o }));
  }

  restoreOrders(orders: Order[]): void {
    for (const o of orders) {
      if (o.status === 'open' || o.status === 'partially_filled') {
        this.orders.set(o.id, { ...o });
      }
    }
    this.expireStale(this.now());
  }

  /** Raw sorted order lists (price-time priority). */
  private sortBids(a: Order, b: Order): number {
    const pa = parseAmountToBaseUnits(a.priceUsdtPerBtc, USDT_PRECISION);
    const pb = parseAmountToBaseUnits(b.priceUsdtPerBtc, USDT_PRECISION);
    if (pa !== pb) return pa > pb ? -1 : 1; // higher bid first
    return a.createdAt - b.createdAt;
  }

  private sortAsks(a: Order, b: Order): number {
    const pa = parseAmountToBaseUnits(a.priceUsdtPerBtc, USDT_PRECISION);
    const pb = parseAmountToBaseUnits(b.priceUsdtPerBtc, USDT_PRECISION);
    if (pa !== pb) return pa < pb ? -1 : 1; // lower ask first
    return a.createdAt - b.createdAt;
  }

  private aggregateLevels(orders: Order[]): OrderBookLevel[] {
    const map = new Map<string, { sats: bigint; count: number }>();
    for (const o of orders) {
      const key = o.priceUsdtPerBtc;
      const cur = map.get(key) ?? { sats: 0n, count: 0 };
      cur.sats += BigInt(o.remainingSats);
      cur.count += 1;
      map.set(key, cur);
    }
    return [...map.entries()].map(([price, { sats, count }]) => ({
      priceUsdtPerBtc: price,
      totalSats: sats.toString(),
      orderCount: count,
    }));
  }

  getSnapshot(): OrderBookSnapshot {
    const bidsOrders = this.getOpenOrders('buy');
    const asksOrders = this.getOpenOrders('sell');
    const bids = this.aggregateLevels(bidsOrders);
    const asks = this.aggregateLevels(asksOrders);
    const bestBid = bids[0] ?? null;
    const bestAsk = asks[0] ?? null;

    let spreadUsdt: string | null = null;
    let spreadBps: number | null = null;
    let midPriceUsdtPerBtc: string | null = null;
    if (bestBid && bestAsk) {
      const bidP = parseAmountToBaseUnits(bestBid.priceUsdtPerBtc, USDT_PRECISION);
      const askP = parseAmountToBaseUnits(bestAsk.priceUsdtPerBtc, USDT_PRECISION);
      const diff = askP - bidP;
      if (diff >= 0n) {
        spreadUsdt = formatBaseUnits(diff, USDT_PRECISION);
        midPriceUsdtPerBtc = formatBaseUnits((askP + bidP) / 2n, USDT_PRECISION);
        const mid = (askP + bidP) / 2n;
        if (mid > 0n) spreadBps = Number((diff * 10_000n) / mid);
      }
    }

    return {
      bids,
      asks,
      bestBid,
      bestAsk,
      spreadUsdt,
      spreadBps,
      midPriceUsdtPerBtc,
      timestamp: this.now(),
    };
  }

  /** Compatibility helper returning numeric best prices in USDT/BTC and remaining size in BTC. */
  getBestPrices(): {
    bestBid: { price: number; amount: number } | null;
    bestAsk: { price: number; amount: number } | null;
  } {
    const snap = this.getSnapshot();
    return {
      bestBid: snap.bestBid
        ? {
            price: Number(snap.bestBid.priceUsdtPerBtc),
            amount: Number(snap.bestBid.totalSats) / 100_000_000,
          }
        : null,
      bestAsk: snap.bestAsk
        ? {
            price: Number(snap.bestAsk.priceUsdtPerBtc),
            amount: Number(snap.bestAsk.totalSats) / 100_000_000,
          }
        : null,
    };
  }

  /**
   * Matches a taker order against resting liquidity.
   * Taker side = what the TAKER wants to do:
   *  - taker side 'buy' -> matches against resting asks (sells).
   *  - taker side 'sell' -> matches against resting bids (buys).
   */
  matchOrder(params: {
    side: OrderSide;
    amountSats: bigint;
    limitPriceUsdtPerBtc?: string | number;
  }): MatchResult {
    if (params.amountSats <= 0n) {
      throw new OrderBookError('INVALID_ORDER', 'Match amount must be positive');
    }
    this.expireStale(this.now());
    const restingSide: OrderSide = params.side === 'buy' ? 'sell' : 'buy';
    const book = restingSide === 'sell' ? this.getOpenOrders('sell') : this.getOpenOrders('buy');
    const limitBase =
      params.limitPriceUsdtPerBtc !== undefined
        ? priceToBaseUnits(params.limitPriceUsdtPerBtc)
        : null;

    let remaining = params.amountSats;
    const fills: MatchFill[] = [];
    let totalQuote = 0n;

    for (const resting of book) {
      if (remaining <= 0n) break;
      const priceBase = parseAmountToBaseUnits(resting.priceUsdtPerBtc, USDT_PRECISION);
      if (limitBase !== null) {
        if (params.side === 'buy' && priceBase > limitBase) break;
        if (params.side === 'sell' && priceBase < limitBase) break;
      }

      const restingRemaining = BigInt(resting.remainingSats);
      const fillSats = remaining < restingRemaining ? remaining : restingRemaining;
      if (fillSats <= 0n) continue;

      const quoteBase = quoteUsdtBaseForSats(fillSats, priceBase);
      const stored = this.orders.get(resting.id)!;
      const newRemaining = restingRemaining - fillSats;
      stored.remainingSats = newRemaining.toString();
      stored.status = newRemaining === 0n ? 'filled' : 'partially_filled';

      fills.push({
        orderId: stored.id,
        maker: stored.owner,
        side: resting.side,
        fillSats,
        priceUsdtPerBtc: stored.priceUsdtPerBtc,
        quoteUsdtBaseUnits: quoteBase,
        ...(stored.swapstring ? { swapstring: stored.swapstring } : {}),
      });

      remaining -= fillSats;
      totalQuote += quoteBase;
    }

    const filledSats = params.amountSats - remaining;
    let averagePriceUsdtPerBtc: string | null = null;
    if (filledSats > 0n) {
      // totalQuote is USDT base units (1e6 per USDT). For 1 BTC (1e8 sats):
      // usdtBase = priceBase * sats / 1e8  =>  priceBase = totalQuote * 1e8 / sats.
      const avgPriceBase = (totalQuote * 100_000_000n) / filledSats;
      averagePriceUsdtPerBtc = formatBaseUnits(avgPriceBase, USDT_PRECISION);
    }

    return {
      takerSide: params.side,
      requestedSats: params.amountSats,
      filledSats,
      remainingSats: remaining,
      averagePriceUsdtPerBtc,
      totalQuoteBaseUnits: totalQuote,
      fills,
    };
  }
}

export default OrderBook;
