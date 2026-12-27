/**
 * Pricing & RFQ quote math (packages/core/pricing.ts)
 * Pure BigInt arithmetic for BTC <-> USDTBitcoin quotes, fees and slippage checks.
 */

import { createHash } from 'node:crypto';
import {
  parseAmountToBaseUnits,
  formatBaseUnits,
  USDT_PRECISION,
  BTC_PRECISION,
  btcSatsToMsat,
} from './assetRegistry';
import { quoteUsdtBaseForSats } from './orderbook';

export interface QuoteInput {
  /** Direction from the taker's point of view: 'btc_to_usdt' = sell BTC, 'usdt_to_btc' = buy BTC. */
  direction: 'btc_to_usdt' | 'usdt_to_btc';
  /** Exact amount of the input asset: sats when direction is btc_to_usdt, USDT base units when usdt_to_btc. */
  inputAmountBase: bigint;
  /** Reference spot price in USDT per 1 BTC (decimal string/number, e.g. "95000.5"). */
  spotPriceUsdtPerBtc: string | number;
  /** Mempool fee rate in sat/vB. */
  feeRateSatVb: number;
  /** Estimated on-chain fee impact vsize (only used to compute informational fee sats). */
  estimatedVsize?: number;
  /** Market-maker spread in basis points applied to spot. */
  spreadBps?: number;
  /** Maximum acceptable slippage in basis points compared to spot. */
  maxSlippageBps?: number;
  /** Quote TTL in seconds. */
  ttlSec?: number;
  nowMs?: number;
  mode?: string;
}

export interface SwapQuote {
  quoteId: string;
  direction: 'btc_to_usdt' | 'usdt_to_btc';
  btcSats: string;
  btcMsat: string;
  usdtBaseUnits: string;
  /** Effective execution price in USDT per 1 BTC. */
  effectivePriceUsdtPerBtc: string;
  spotPriceUsdtPerBtc: string;
  spreadBps: number;
  /** Absolute price deviation from spot in basis points (before user's slippage cap). */
  deviationBps: number;
  maxSlippageBps: number;
  estimatedNetworkFeeSats: string;
  feeRateSatVb: number;
  createdAt: number;
  expiresAt: number;
  mode: string;
}

export class SlippageExceededError extends Error {
  readonly deviationBps: number;
  readonly maxSlippageBps: number;
  constructor(deviationBps: number, maxSlippageBps: number) {
    super(`Quote deviation ${deviationBps} bps exceeds max slippage ${maxSlippageBps} bps`);
    this.name = 'SlippageExceededError';
    this.deviationBps = deviationBps;
    this.maxSlippageBps = maxSlippageBps;
  }
}

export function computeQuote(input: QuoteInput): SwapQuote {
  if (input.inputAmountBase <= 0n) {
    throw new Error('Quote input amount must be positive');
  }
  const spotBase = parseAmountToBaseUnits(input.spotPriceUsdtPerBtc, USDT_PRECISION);
  if (spotBase <= 0n) throw new Error('Spot price must be positive');

  const spreadBps = input.spreadBps ?? 0;
  if (!Number.isFinite(spreadBps) || spreadBps < 0 || spreadBps > 10_000) {
    throw new Error(`Invalid spreadBps: ${spreadBps}`);
  }
  const maxSlippageBps = input.maxSlippageBps ?? 100;

  let execPriceBase: bigint;
  if (input.direction === 'usdt_to_btc') {
    // Buying BTC: price moves UP against the taker by spread.
    execPriceBase = (spotBase * BigInt(10_000 + Math.round(spreadBps))) / 10_000n;
  } else {
    // Selling BTC: execution price moves DOWN against the taker by spread.
    execPriceBase = (spotBase * BigInt(10_000 - Math.round(spreadBps))) / 10_000n;
  }
  if (execPriceBase <= 0n) throw new Error('Computed execution price must be positive');

  let btcSats: bigint;
  let usdtBaseUnits: bigint;
  if (input.direction === 'usdt_to_btc') {
    usdtBaseUnits = input.inputAmountBase;
    // sats = usdtBase * 1e8 / priceBase
    btcSats = (usdtBaseUnits * 100_000_000n) / execPriceBase;
    if (btcSats <= 0n) throw new Error('USDT input is too small to buy 1 satoshi at this price');
  } else {
    btcSats = input.inputAmountBase;
    usdtBaseUnits = quoteUsdtBaseForSats(btcSats, execPriceBase);
  }

  const deviationBps = Number(((execPriceBase > spotBase ? execPriceBase - spotBase : spotBase - execPriceBase) * 10_000n) / spotBase);
  if (deviationBps > maxSlippageBps) {
    throw new SlippageExceededError(deviationBps, maxSlippageBps);
  }

  const nowMs = input.nowMs ?? Date.now();
  const ttlSec = input.ttlSec ?? 60;
  const estimatedNetworkFeeSats = Math.max(0, Math.ceil((input.estimatedVsize ?? 225) * input.feeRateSatVb));

  const idMaterial = `${input.direction}:${btcSats.toString()}:${usdtBaseUnits.toString()}:${execPriceBase.toString()}:${nowMs}`;
  const quoteId = createHash('sha256').update(idMaterial).digest('hex').slice(0, 32);

  return {
    quoteId,
    direction: input.direction,
    btcSats: btcSats.toString(),
    btcMsat: btcSatsToMsat(btcSats).toString(),
    usdtBaseUnits: usdtBaseUnits.toString(),
    effectivePriceUsdtPerBtc: formatBaseUnits(execPriceBase, USDT_PRECISION),
    spotPriceUsdtPerBtc: formatBaseUnits(spotBase, USDT_PRECISION),
    spreadBps,
    deviationBps,
    maxSlippageBps,
    estimatedNetworkFeeSats: estimatedNetworkFeeSats.toString(),
    feeRateSatVb: input.feeRateSatVb,
    createdAt: nowMs,
    expiresAt: nowMs + ttlSec * 1000,
    mode: input.mode ?? 'mock',
  };
}

export function normalizeQuoteDirection(input: string): 'btc_to_usdt' | 'usdt_to_btc' {
  const d = input.trim().toLowerCase();
  if (d === 'btc_to_usdt' || d === 'sell' || d === 'sell_btc') return 'btc_to_usdt';
  if (d === 'usdt_to_btc' || d === 'buy' || d === 'buy_btc') return 'usdt_to_btc';
  throw new Error(`Invalid quote direction: ${input}`);
}
