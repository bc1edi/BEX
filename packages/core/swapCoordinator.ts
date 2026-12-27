/**
 * Swap Coordinator (packages/core/swapCoordinator.ts)
 * Orchestrates non-custodial `swapstring` atomic swaps and MM/RFQ swaps.
 *
 * State machine:
 *   OPEN -> MATCHED -> EXECUTING -> SETTLED
 *     |        |           |
 *     +--------+-----------+--> EXPIRED | FAILED
 */

import { createHash, randomBytes } from 'node:crypto';
import {
  RlnClientInterface,
  RlnApiError,
  decodeSwapStringLocal,
  RlnDecodedSwapstring,
} from 'btc-clients';
import { AssetRegistry, AssetValidationError, formatBaseUnits, USDT_PRECISION } from './assetRegistry';
import { OrderBook, OrderBookError } from './orderbook';
import { computeQuote, normalizeQuoteDirection, SlippageExceededError, SwapQuote } from './pricing';
import type { MainnetReadinessState } from './mainnetWatcher';

export type SwapMode = 'mock' | 'rln-testnet' | 'rln-mainnet';
export type SwapState = 'OPEN' | 'MATCHED' | 'EXECUTING' | 'SETTLED' | 'EXPIRED' | 'FAILED';
export type SwapKind = 'rfq' | 'atomic_swapstring' | 'maker';

export const VALID_TRANSITIONS: Record<SwapState, SwapState[]> = {
  OPEN: ['MATCHED', 'EXPIRED', 'FAILED', 'SETTLED'],
  MATCHED: ['EXECUTING', 'EXPIRED', 'FAILED'],
  EXECUTING: ['SETTLED', 'EXPIRED', 'FAILED'],
  SETTLED: [],
  EXPIRED: [],
  FAILED: [],
};

export interface SwapHistoryEntry {
  state: SwapState;
  at: number;
  detail?: string;
}

export interface TrackedSwap {
  id: string;
  kind: SwapKind;
  mode: SwapMode;
  state: SwapState;
  paymentHash: string;
  paymentSecret?: string;
  swapstring: string;
  qtyFrom: number;
  qtyTo: number;
  fromAsset: string | null;
  toAsset: string | null;
  taker: boolean;
  createdAt: number;
  expiresAt: number;
  updatedAt: number;
  txid?: string;
  error?: string;
  quote?: SwapQuote;
  history: SwapHistoryEntry[];
}

export interface DecodedSwapInfo {
  raw: RlnDecodedSwapstring;
  paymentHash: string;
  expiry: number;
  expired: boolean;
  from: { isBtc: boolean; assetId: string | null; amountBaseUnits: string; displayAmount: string };
  to: { isBtc: boolean; assetId: string | null; amountBaseUnits: string; displayAmount: string };
  direction: 'btc_to_usdt' | 'usdt_to_btc';
}

export interface SwapCoordinatorOptions {
  assetRegistry?: AssetRegistry;
  orderBook?: OrderBook;
  rlnTestnet?: RlnClientInterface;
  rlnMainnet?: RlnClientInterface;
  mode?: SwapMode;
  getMainnetReadiness?: () => MainnetReadinessState;
  getFeeRateSatVb?: () => Promise<number>;
  getSpotPriceUsdtPerBtc?: () => string | number;
  maxOrderBtcSats?: bigint;
  maxSlippageBps?: number;
  defaultSpreadBps?: number;
  defaultSpotPriceUsdtPerBtc?: string | number;
  /** In mock mode, immediately advance EXECUTING -> SETTLED (default true). */
  mockAutoSettle?: boolean;
  now?: () => number;
  onChange?: (swap: TrackedSwap) => void;
}

export class SwapStateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SwapStateError';
  }
}

export function assertValidTransition(from: SwapState, to: SwapState): void {
  if (from === to) return;
  if (!VALID_TRANSITIONS[from].includes(to)) {
    throw new SwapStateError(`Invalid swap state transition: ${from} -> ${to}`);
  }
}

function decodeLocal(swapstring: string): RlnDecodedSwapstring {
  try {
    return decodeSwapStringLocal(swapstring);
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Malformed swapstring';
    throw new AssetValidationError(msg, swapstring);
  }
}

export class SwapCoordinator {
  readonly assetRegistry: AssetRegistry;
  readonly orderBook: OrderBook;
  private readonly rlnTestnet?: RlnClientInterface;
  private readonly rlnMainnet?: RlnClientInterface;
  private readonly getMainnetReadiness?: () => MainnetReadinessState;
  private readonly getFeeRateSatVb: () => Promise<number>;
  private readonly getSpotPrice: () => string | number;
  private readonly maxOrderBtcSats: bigint;
  private readonly maxSlippageBps: number;
  private readonly defaultSpreadBps: number;
  private readonly mockAutoSettle: boolean;
  private readonly now: () => number;
  private readonly onChange?: (swap: TrackedSwap) => void;

  private mode: SwapMode;
  private readonly swaps = new Map<string, TrackedSwap>();
  private readonly quotes = new Map<string, SwapQuote>();

  constructor(optionsOrClient?: SwapCoordinatorOptions | RlnClientInterface | any, legacyOrderBook?: OrderBook) {
    // Support both options object and legacy `new SwapCoordinator(rlnClient, orderBook)`.
    const looksLikeOptions =
      optionsOrClient &&
      typeof optionsOrClient === 'object' &&
      ('mode' in optionsOrClient ||
        'assetRegistry' in optionsOrClient ||
        'rlnTestnet' in optionsOrClient ||
        'rlnMainnet' in optionsOrClient ||
        'orderBook' in optionsOrClient);

    const opts: SwapCoordinatorOptions = looksLikeOptions
      ? (optionsOrClient as SwapCoordinatorOptions)
      : {
          rlnTestnet: (optionsOrClient as RlnClientInterface | undefined) ?? undefined,
          orderBook: legacyOrderBook,
        };

    this.assetRegistry = opts.assetRegistry ?? new AssetRegistry({ network: 'mainnet' });
    this.orderBook = opts.orderBook ?? new OrderBook({ maxOrderBtcSats: opts.maxOrderBtcSats });
    this.rlnTestnet = opts.rlnTestnet;
    this.rlnMainnet = opts.rlnMainnet;
    this.mode = opts.mode ?? 'mock';
    this.getMainnetReadiness = opts.getMainnetReadiness;
    this.getFeeRateSatVb = opts.getFeeRateSatVb ?? (async () => 2);
    this.getSpotPrice = opts.getSpotPriceUsdtPerBtc
      ? opts.getSpotPriceUsdtPerBtc
      : () => opts.defaultSpotPriceUsdtPerBtc ?? 90_000;
    this.maxOrderBtcSats = opts.maxOrderBtcSats ?? 10_000_000n; // 0.1 BTC circuit breaker default
    this.maxSlippageBps = opts.maxSlippageBps ?? 100;
    this.defaultSpreadBps = opts.defaultSpreadBps ?? 25;
    this.mockAutoSettle = opts.mockAutoSettle ?? true;
    this.now = opts.now ?? (() => Date.now());
    this.onChange = opts.onChange;
  }

  getMode(): SwapMode {
    return this.mode;
  }

  setMode(mode: SwapMode): void {
    if (!['mock', 'rln-testnet', 'rln-mainnet'].includes(mode)) {
      throw new Error(`Unsupported SWAP_MODE: ${mode}`);
    }
    this.mode = mode;
  }

  private activeRln(): RlnClientInterface | undefined {
    if (this.mode === 'rln-testnet') return this.rlnTestnet;
    if (this.mode === 'rln-mainnet') return this.rlnMainnet;
    return undefined;
  }

  /** Restores persisted swaps from SQLite on server boot. */
  restoreSwaps(records: TrackedSwap[]): void {
    for (const r of records) {
      this.swaps.set(r.id, { ...r, history: [...r.history] });
    }
    this.expireStale();
  }

  private transition(swap: TrackedSwap, to: SwapState, detail?: string): TrackedSwap {
    assertValidTransition(swap.state, to);
    if (swap.state !== to) {
      swap.state = to;
      const nowMs = this.now();
      swap.updatedAt = nowMs;
      swap.history.push({ state: to, at: nowMs, ...(detail ? { detail } : {}) });
      this.onChange?.({ ...swap, history: [...swap.history] });
    }
    return swap;
  }

  private expireStale(): void {
    const nowMs = this.now();
    for (const s of this.swaps.values()) {
      if (!['SETTLED', 'EXPIRED', 'FAILED'].includes(s.state) && nowMs >= s.expiresAt) {
        this.transition(s, 'EXPIRED', 'Swap timeout reached');
      }
    }
    for (const [id, q] of this.quotes.entries()) {
      if (nowMs >= q.expiresAt) this.quotes.delete(id);
    }
  }

  /**
   * Validates and decodes a swapstring. Enforces the USDT pinning policy:
   * - one leg must be BTC (`btc` / null)
   * - the other leg MUST be the exact pinned USDTBitcoin contract ID
   * - BTC amounts in swapstring are msat; converted to sats for display.
   */
  async decodeSwap(swapstring: string): Promise<DecodedSwapInfo> {
    if (typeof swapstring !== 'string' || !swapstring.trim()) {
      throw new AssetValidationError('swapstring is required');
    }

    let raw: RlnDecodedSwapstring;
    const rln = this.activeRln();
    if (rln?.decodeSwapString) {
      try {
        raw = await rln.decodeSwapString(swapstring.trim());
      } catch (err) {
        // Fall back to local parsing for well-formed strings when node is unreachable,
        // but surface RLN semantic rejections when connected.
        if (err instanceof RlnApiError && err.status && err.status >= 400 && err.status < 500) {
          try {
            raw = decodeLocal(swapstring);
          } catch {
            throw new AssetValidationError(`Invalid swapstring rejected by RLN: ${err.message}`, swapstring);
          }
        } else {
          raw = decodeLocal(swapstring);
        }
      }
    } else {
      raw = decodeLocal(swapstring.trim());
    }

    const fromAsset = raw.from_asset === null || raw.from_asset === undefined ? null : raw.from_asset;
    const toAsset = raw.to_asset === null || raw.to_asset === undefined ? null : raw.to_asset;
    if (fromAsset === null && toAsset === null) {
      throw new AssetValidationError('Invalid swapstring: BTC-to-BTC swap is not allowed');
    }
    if (fromAsset !== null && toAsset !== null) {
      throw new AssetValidationError('Invalid swapstring: only BTC <-> USDTBitcoin pairs are supported');
    }

    // Validate the RGB leg is strictly our pinned USDT contract ID.
    const rgbLeg = fromAsset ?? toAsset!;
    const resolvedRgb = this.assetRegistry.resolveAsset(rgbLeg); // throws on fake IDs
    if (resolvedRgb.kind !== 'usdt') {
      throw new AssetValidationError(`Unsupported RGB asset in swapstring: ${rgbLeg}`, rgbLeg);
    }

    // Convert quantities into canonical base units (sats for BTC, raw units for USDT).
    // RLN uses msat for BTC amounts inside swapstrings.
    const qtyFromBig = BigInt(raw.qty_from);
    const qtyToBig = BigInt(raw.qty_to);
    const fromBaseUnits = fromAsset === null ? qtyFromBig / 1000n : qtyFromBig;
    const toBaseUnits = toAsset === null ? qtyToBig / 1000n : qtyToBig;

    const fromDisplay =
      fromAsset === null
        ? formatBaseUnits(fromBaseUnits, 8)
        : formatBaseUnits(fromBaseUnits, USDT_PRECISION);
    const toDisplay =
      toAsset === null
        ? formatBaseUnits(toBaseUnits, 8)
        : formatBaseUnits(toBaseUnits, USDT_PRECISION);

    return {
      raw: { ...raw, from_asset: fromAsset, to_asset: toAsset },
      paymentHash: raw.payment_hash,
      expiry: raw.expiry,
      expired: Math.floor(this.now() / 1000) > raw.expiry,
      from: {
        isBtc: fromAsset === null,
        assetId: fromAsset,
        amountBaseUnits: fromBaseUnits.toString(),
        displayAmount: fromDisplay,
      },
      to: {
        isBtc: toAsset === null,
        assetId: toAsset,
        amountBaseUnits: toBaseUnits.toString(),
        displayAmount: toDisplay,
      },
      direction: fromAsset === null ? 'btc_to_usdt' : 'usdt_to_btc',
    };
  }

  /**
   * Creates an RFQ quote for a taker wanting to buy or sell BTC.
   * Checks orderbook liquidity, slippage and circuit breaker limits.
   */
  async createQuote(params: {
    direction?: string;
    side?: string;
    amountSats?: string | number | bigint;
    amountUsdtBase?: string | number | bigint;
    amountBtc?: string | number;
    amountUsdt?: string | number;
    spotPriceUsdtPerBtc?: string | number;
    maxSlippageBps?: number;
    ttlSec?: number;
  }): Promise<SwapQuote> {
    this.expireStale();
    const direction = normalizeQuoteDirection(params.direction ?? params.side ?? 'buy');
    const spot = params.spotPriceUsdtPerBtc ?? this.getSpotPrice();
    const maxSlippageBps = params.maxSlippageBps ?? this.maxSlippageBps;

    // Try matching against internal orderbook first (MM liquidity).
    let btcSats = 0n;
    if (direction === 'btc_to_usdt') {
      if (params.amountSats !== undefined) {
        btcSats = typeof params.amountSats === 'bigint' ? params.amountSats : BigInt(params.amountSats);
      } else if (params.amountBtc !== undefined) {
        btcSats = BigInt(Math.round(Number(params.amountBtc) * 100_000_000));
      }
    } else if (params.amountSats !== undefined) {
      btcSats = typeof params.amountSats === 'bigint' ? params.amountSats : BigInt(params.amountSats);
    } else if (params.amountBtc !== undefined) {
      btcSats = BigInt(Math.round(Number(params.amountBtc) * 100_000_000));
    }

    if (btcSats > this.maxOrderBtcSats) {
      throw new OrderBookError(
        'MAX_ORDER_EXCEEDED',
        `Requested ${btcSats} sats exceeds max per-order limit ${this.maxOrderBtcSats} sats`,
      );
    }

    if (btcSats > 0n) {
      const takerSide = direction === 'usdt_to_btc' ? 'buy' : 'sell';
      // Dry-run match on a clone to check liquidity without mutating the book.
      const dryBook = new OrderBook({ maxOrderBtcSats: this.maxOrderBtcSats });
      dryBook.restoreOrders(this.orderBook.getOpenOrders());
      const match = dryBook.matchOrder({ side: takerSide, amountSats: btcSats });
      if (match.filledSats === btcSats && match.averagePriceUsdtPerBtc) {
        // Check slippage vs spot before honoring book quote.
        const spotNum = Number(spot);
        const execNum = Number(match.averagePriceUsdtPerBtc);
        const devBps = Math.ceil((Math.abs(execNum - spotNum) / spotNum) * 10_000);
        if (devBps > maxSlippageBps) {
          throw new SlippageExceededError(devBps, maxSlippageBps);
        }
        const feeRate = await this.getFeeRateSatVb();
        const quote = computeQuote({
          direction,
          inputAmountBase: direction === 'usdt_to_btc' ? match.totalQuoteBaseUnits : btcSats,
          spotPriceUsdtPerBtc: match.averagePriceUsdtPerBtc,
          feeRateSatVb: feeRate,
          spreadBps: 0,
          maxSlippageBps: 10_000, // slippage already checked against spot above
          ttlSec: params.ttlSec ?? 60,
          nowMs: this.now(),
          mode: this.mode,
        });
        quote.spotPriceUsdtPerBtc = String(spot);
        quote.deviationBps = devBps;
        this.quotes.set(quote.quoteId, quote);
        return quote;
      }
    }

    // Fall back to MM RFQ at reference spot +/- spread.
    const feeRate = await this.getFeeRateSatVb();
    let inputAmountBase: bigint;
    if (direction === 'usdt_to_btc') {
      if (params.amountUsdtBase !== undefined) {
        inputAmountBase = BigInt(params.amountUsdtBase);
      } else if (params.amountUsdt !== undefined) {
        inputAmountBase = BigInt(Math.round(Number(params.amountUsdt) * 1_000_000));
      } else if (btcSats > 0n) {
        inputAmountBase = (btcSats * BigInt(Math.round(Number(spot) * 1_000_000))) / 100_000_000n;
      } else {
        throw new Error('amountUsdtBase, amountUsdt or amountSats is required for a quote');
      }
    } else {
      if (btcSats <= 0n) throw new Error('amountSats or amountBtc is required for a BTC -> USDT quote');
      inputAmountBase = btcSats;
    }

    const quote = computeQuote({
      direction,
      inputAmountBase,
      spotPriceUsdtPerBtc: spot,
      feeRateSatVb: feeRate,
      spreadBps: this.defaultSpreadBps,
      maxSlippageBps,
      ttlSec: params.ttlSec ?? 60,
      nowMs: this.now(),
      mode: this.mode,
    });
    this.quotes.set(quote.quoteId, quote);
    return quote;
  }

  /**
   * Accepts a previously issued RFQ quote (market-maker execution path).
   */
  async acceptQuote(quoteId: string, takerPubkey?: string): Promise<TrackedSwap> {
    this.expireStale();
    const quote = this.quotes.get(quoteId);
    if (!quote) {
      throw new Error(`Quote ${quoteId} not found or expired`);
    }
    if (this.now() >= quote.expiresAt) {
      this.quotes.delete(quoteId);
      throw new Error(`Quote ${quoteId} has expired`);
    }

    // RLN atomic swap maker flow when a real RLN adapter is selected and capable.
    const rln = this.activeRln();
    if (
      rln &&
      rln.makerInit &&
      (this.mode !== 'rln-mainnet' || this.getMainnetReadiness?.() === 'FULL_LN_MAINNET')
    ) {
      // Taker sends `from` and receives `to` in RLN's swapstring convention:
      // - direction 'btc_to_usdt'  -> taker spends BTC (from=BTC) and receives USDT (to=USDT)
      // - direction 'usdt_to_btc'  -> taker spends USDT (from=USDT) and receives BTC (to=BTC)
      const takerSendsBtc = quote.direction === 'btc_to_usdt';
      const qtyFrom = Number(takerSendsBtc ? BigInt(quote.btcMsat) : BigInt(quote.usdtBaseUnits));
      const qtyTo = Number(takerSendsBtc ? BigInt(quote.usdtBaseUnits) : BigInt(quote.btcMsat));
      try {
        const initRes = await rln.makerInit({
          qtyFrom,
          qtyTo,
          fromAsset: takerSendsBtc ? null : this.assetRegistry.usdtAssetId,
          toAsset: takerSendsBtc ? this.assetRegistry.usdtAssetId : null,
          timeoutSec: Math.max(60, Math.floor((quote.expiresAt - this.now()) / 1000)),
        });

        const record = this.newTrackedSwap({
          kind: 'rfq',
          paymentHash: initRes.payment_hash,
          paymentSecret: initRes.payment_secret,
          swapstring: initRes.swapstring,
          qtyFrom,
          qtyTo,
          fromAsset: takerSendsBtc ? null : this.assetRegistry.usdtAssetId,
          toAsset: takerSendsBtc ? this.assetRegistry.usdtAssetId : null,
          taker: false,
          expiresAt: quote.expiresAt,
          quote,
        });

        this.transition(record, 'MATCHED', 'Quote accepted by taker');
        if (takerPubkey && rln.makerExecute) {
          this.transition(record, 'EXECUTING', 'Executing maker swap via RLN');
          await rln.makerExecute({
            swapstring: initRes.swapstring,
            paymentSecret: initRes.payment_secret,
            takerPubkey,
          });
          // RLN settles asynchronously over LN HTLCs; pollSync tracks status.
        } else {
          this.transition(
            record,
            'EXECUTING',
            'Maker swapstring issued; awaiting takerPubkey to call makerexecute',
          );
        }
        return record;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const rec = this.buildFailedFromError('rfq', msg, quote);
        throw err;
      }
    }

    // Mock execution path (default when no mainnet LN or SWAP_MODE=mock).
    const btcMsat = BigInt(quote.btcMsat);
    const usdtBase = BigInt(quote.usdtBaseUnits);
    // Taker sends `from`, receives `to` (same convention for mock and RLN).
    const takerSendsBtc = quote.direction === 'btc_to_usdt';
    const fromAsset = takerSendsBtc ? null : this.assetRegistry.usdtAssetId;
    const toAsset = takerSendsBtc ? this.assetRegistry.usdtAssetId : null;
    const qtyFrom = Number(takerSendsBtc ? btcMsat : usdtBase);
    const qtyTo = Number(takerSendsBtc ? usdtBase : btcMsat);
    const paymentSecret = randomBytes(32).toString('hex');
    const paymentHash = createHash('sha256').update(Buffer.from(paymentSecret, 'hex')).digest('hex');
    const expirySec = Math.floor(quote.expiresAt / 1000);
    const swapstring = `${qtyFrom}/${fromAsset ?? 'btc'}/${qtyTo}/${toAsset ?? 'btc'}/${expirySec}/${paymentHash}`;

    const record = this.newTrackedSwap({
      kind: 'rfq',
      paymentHash,
      paymentSecret,
      swapstring,
      qtyFrom,
      qtyTo,
      fromAsset,
      toAsset,
      taker: false,
      expiresAt: quote.expiresAt,
      quote,
    });

    this.transition(record, 'MATCHED', 'Mock RFQ quote matched');
    this.transition(record, 'EXECUTING', 'Mock swap execution started');
    if (this.mockAutoSettle) {
      this.transition(record, 'SETTLED', 'Mock atomic settlement confirmed');
    }
    this.quotes.delete(quoteId);
    return { ...record, history: [...record.history] };
  }

  /**
   * Taker path for an external atomic `swapstring`.
   */
  async acceptSwapString(swapstring: string, takerPubkey?: string): Promise<TrackedSwap> {
    const decoded = await this.decodeSwap(swapstring);
    if (decoded.expired) {
      throw new SwapStateError('Cannot accept an expired swapstring');
    }

    // Reject if already tracked in a non-failed state.
    for (const s of this.swaps.values()) {
      if (s.paymentHash === decoded.paymentHash && s.state !== 'FAILED' && s.state !== 'EXPIRED') {
        return { ...s, history: [...s.history] };
      }
    }

    const record = this.newTrackedSwap({
      kind: 'atomic_swapstring',
      paymentHash: decoded.paymentHash,
      swapstring: swapstring.trim(),
      qtyFrom: decoded.raw.qty_from,
      qtyTo: decoded.raw.qty_to,
      fromAsset: decoded.raw.from_asset,
      toAsset: decoded.raw.to_asset,
      taker: true,
      expiresAt: decoded.expiry * 1000,
    });

    this.transition(record, 'MATCHED', 'External swapstring validated and matched');

    try {
      const rln = this.activeRln();
      this.transition(record, 'EXECUTING', `Executing taker swap in mode=${this.mode}`);

      if (rln?.taker) {
        if (
          this.mode === 'rln-mainnet' &&
          this.getMainnetReadiness &&
          this.getMainnetReadiness() !== 'FULL_LN_MAINNET'
        ) {
          throw new Error(
            `Mainnet Lightning is not ready (readiness=${this.getMainnetReadiness()}); refusing to execute LN atomic swap`,
          );
        }
        await rln.taker(swapstring.trim());
      } else if (this.mode !== 'mock' && !rln) {
        throw new Error(`RLN client for mode ${this.mode} is not configured`);
      }

      if (this.mode === 'mock' && this.mockAutoSettle) {
        this.transition(record, 'SETTLED', 'Mock taker atomic settlement confirmed');
      }
      void takerPubkey;
      return { ...record, history: [...record.history] };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.transition(record, 'FAILED', msg);
      record.error = msg;
      this.onChange?.(record);
      return { ...record, history: [...record.history] };
    }
  }

  /** Maker flow starting directly from makerInit params (no prior quote). */
  async initMakerSwap(params: {
    fromAsset: string | null;
    toAsset: string | null;
    qtyFrom: number;
    qtyTo: number;
    timeoutSec?: number;
    takerPubkey?: string;
  }): Promise<TrackedSwap> {
    // Validate pair with strict USDT pinning (null = BTC).
    this.assetRegistry.validatePair(params.fromAsset ?? 'BTC', params.toAsset ?? 'BTC');

    const timeoutSec = params.timeoutSec ?? 3600;
    const rln = this.activeRln();
    const expiresAt = this.now() + timeoutSec * 1000;

    if (rln?.makerInit) {
      const res = await rln.makerInit({
        qtyFrom: params.qtyFrom,
        qtyTo: params.qtyTo,
        fromAsset: params.fromAsset,
        toAsset: params.toAsset,
        timeoutSec,
      });
      const record = this.newTrackedSwap({
        kind: 'maker',
        paymentHash: res.payment_hash,
        paymentSecret: res.payment_secret,
        swapstring: res.swapstring,
        qtyFrom: params.qtyFrom,
        qtyTo: params.qtyTo,
        fromAsset: params.fromAsset,
        toAsset: params.toAsset,
        taker: false,
        expiresAt,
      });
      if (params.takerPubkey && rln.makerExecute) {
        this.transition(record, 'MATCHED', 'Taker pubkey provided');
        this.transition(record, 'EXECUTING', 'makerexecute sent to RLN');
        await rln.makerExecute({
          swapstring: res.swapstring,
          paymentSecret: res.payment_secret,
          takerPubkey: params.takerPubkey,
        });
      }
      return { ...record, history: [...record.history] };
    }

    const paymentSecret = randomBytes(32).toString('hex');
    const paymentHash = createHash('sha256').update(Buffer.from(paymentSecret, 'hex')).digest('hex');
    const expirySec = Math.floor(expiresAt / 1000);
    const swapstring = `${params.qtyFrom}/${params.fromAsset ?? 'btc'}/${params.qtyTo}/${params.toAsset ?? 'btc'}/${expirySec}/${paymentHash}`;
    const record = this.newTrackedSwap({
      kind: 'maker',
      paymentHash,
      paymentSecret,
      swapstring,
      qtyFrom: params.qtyFrom,
      qtyTo: params.qtyTo,
      fromAsset: params.fromAsset,
      toAsset: params.toAsset,
      taker: false,
      expiresAt,
    });
    if (params.takerPubkey) {
      this.transition(record, 'MATCHED');
      this.transition(record, 'EXECUTING');
      if (this.mockAutoSettle) this.transition(record, 'SETTLED');
    }
    return { ...record, history: [...record.history] };
  }

  private buildFailedFromError(kind: SwapKind, error: string, quote?: SwapQuote): TrackedSwap {
    const nowMs = this.now();
    const rec: TrackedSwap = {
      id: `failed-${nowMs}-${randomBytes(4).toString('hex')}`,
      kind,
      mode: this.mode,
      state: 'FAILED',
      paymentHash: createHash('sha256').update(error + nowMs).digest('hex'),
      swapstring: '',
      qtyFrom: 0,
      qtyTo: 0,
      fromAsset: null,
      toAsset: null,
      taker: false,
      createdAt: nowMs,
      updatedAt: nowMs,
      expiresAt: nowMs,
      error,
      ...(quote ? { quote } : {}),
      history: [{ state: 'OPEN', at: nowMs }, { state: 'FAILED', at: nowMs, detail: error }],
    };
    this.swaps.set(rec.id, rec);
    return rec;
  }

  private newTrackedSwap(init: {
    kind: SwapKind;
    paymentHash: string;
    paymentSecret?: string;
    swapstring: string;
    qtyFrom: number;
    qtyTo: number;
    fromAsset: string | null;
    toAsset: string | null;
    taker: boolean;
    expiresAt: number;
    quote?: SwapQuote;
  }): TrackedSwap {
    const nowMs = this.now();
    const id = init.paymentHash || randomBytes(32).toString('hex');
    const rec: TrackedSwap = {
      id,
      kind: init.kind,
      mode: this.mode,
      state: 'OPEN',
      paymentHash: init.paymentHash,
      ...(init.paymentSecret ? { paymentSecret: init.paymentSecret } : {}),
      swapstring: init.swapstring,
      qtyFrom: init.qtyFrom,
      qtyTo: init.qtyTo,
      fromAsset: init.fromAsset,
      toAsset: init.toAsset,
      taker: init.taker,
      createdAt: nowMs,
      updatedAt: nowMs,
      expiresAt: init.expiresAt,
      ...(init.quote ? { quote: init.quote } : {}),
      history: [{ state: 'OPEN', at: nowMs }],
    };
    this.swaps.set(rec.id, rec);
    this.onChange?.({ ...rec, history: [...rec.history] });
    return rec;
  }

  /** Syncs tracked swaps with RLN status when operating against a real node. */
  async refreshFromRln(): Promise<void> {
    const rln = this.activeRln();
    if (!rln) return;
    if (rln.listSwaps) {
      try {
        const lists = await rln.listSwaps();
        const all = [...lists.maker.map((s) => ({ s, taker: false })), ...lists.taker.map((s) => ({ s, taker: true }))];
        for (const { s, taker } of all) {
          const existing = this.swaps.get(s.payment_hash);
          const mapped = mapRlnStatus(s.status);
          if (existing) {
            if (mapped !== existing.state && VALID_TRANSITIONS[existing.state].includes(mapped)) {
              this.transition(existing, mapped, `RLN status: ${s.status}`);
            }
          }
        }
      } catch {
        // Non-fatal: node might be unreachable or locked.
      }
    }
    this.expireStale();
  }

  getSwap(idOrHash: string): TrackedSwap | undefined {
    this.expireStale();
    const byId = this.swaps.get(idOrHash);
    if (byId) return { ...byId, history: [...byId.history] };
    for (const s of this.swaps.values()) {
      if (s.paymentHash === idOrHash) return { ...s, history: [...s.history] };
    }
    return undefined;
  }

  listSwaps(): TrackedSwap[] {
    this.expireStale();
    return [...this.swaps.values()]
      .sort((a, b) => b.createdAt - a.createdAt)
      .map((s) => ({ ...s, history: [...s.history] }));
  }

  /** Force a state transition (useful for testing and admin reconciliation). */
  transitionSwap(id: string, to: SwapState, detail?: string): TrackedSwap {
    const s = this.swaps.get(id);
    if (!s) throw new Error(`Swap ${id} not found`);
    this.transition(s, to, detail);
    return { ...s, history: [...s.history] };
  }

  /** Legacy helper kept for interface compatibility. */
  async monitorIncomingPayment(txId: string, assetExpected: string): Promise<boolean> {
    this.assetRegistry.resolveAsset(assetExpected);
    const rln = this.activeRln();
    if (rln?.refreshTransfers) {
      try {
        await rln.refreshTransfers({ assetId: this.assetRegistry.usdtAssetId });
      } catch {
        return false;
      }
    }
    return Boolean(txId);
  }

  /** Legacy helper: coordinate a simple RFQ by asset IDs. */
  async coordinateSwap(
    assetIn: string,
    amountIn: number,
    assetOut: string,
    amountOut: number,
  ): Promise<boolean> {
    const pair = this.assetRegistry.validatePair(assetIn, assetOut);
    const direction = pair.direction;
    const amountSats =
      direction === 'btc_to_usdt'
        ? Math.round(amountIn)
        : Math.round(amountOut);
    try {
      await this.createQuote({
        direction,
        amountSats: BigInt(amountSats),
      });
      return true;
    } catch {
      return false;
    }
  }
}

function mapRlnStatus(status: string): SwapState {
  switch (status) {
    case 'Waiting':
      return 'OPEN';
    case 'Pending':
      return 'EXECUTING';
    case 'Succeeded':
      return 'SETTLED';
    case 'Expired':
      return 'EXPIRED';
    case 'Failed':
    default:
      return 'FAILED';
  }
}

export default SwapCoordinator;
