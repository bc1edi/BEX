/**
 * Asset Registry (packages/core/assetRegistry.ts)
 * Strict asset whitelist and exact BigInt arithmetic for BTC and USDTBitcoin (RGB).
 *
 * Security invariant: USDTBitcoin is pinned by its official RGB contract ID.
 * Tickers (e.g. "USDTBitcoin", "USDT") only ever resolve to that pinned contract ID;
 * any other `rgb:...` contract ID is rejected even if its ticker/name says "USDT".
 */

export const PINNED_MAINNET_USDT_ASSET_ID =
  'rgb:k5Xrr3uw-jJ38RVZ-dDWbmiW-4qBqh9i-uUR4V7X-R_yHB58';

export const USDT_PRECISION = 6;
export const BTC_PRECISION = 8;
export const SATS_PER_BTC = 100_000_000n;
export const USDT_BASE_PER_UNIT = 1_000_000n;
export const MSAT_PER_SAT = 1000n;

/** Canonical internal identifier for Bitcoin inside BEX. */
export const BTC_CANONICAL_ID = 'BTC';

export type AssetKind = 'btc' | 'usdt';
export type NetworkName = 'mainnet' | 'testnet';

export interface AssetInfo {
  kind: AssetKind;
  ticker: string;
  name: string;
  /** Canonical BEX identifier: 'BTC' or the pinned `rgb:...` contract ID. */
  canonicalId: string;
  /** Value to pass to RLN in `from_asset`/`to_asset` (`null` means BTC). */
  rlnAssetId: string | null;
  precision: number;
}

export interface AssetConfigEntry {
  network: string;
  ticker: string;
  name: string;
  assetId: string;
  schema: string;
  precision: number;
  btcTicker?: string;
  btcPrecision?: number;
}

export interface AssetRegistryOptions {
  network?: NetworkName;
  /** Explicit USDT contract ID to whitelist (defaults to official mainnet pin). */
  usdtAssetId?: string;
  /** Extra pinned asset IDs allowed on testnet only (must still be exact matches). */
  extraAllowedUsdtAssetIds?: string[];
}

export class AssetValidationError extends Error {
  readonly assetId: string;
  constructor(message: string, assetId = '') {
    super(message);
    this.name = 'AssetValidationError';
    this.assetId = assetId;
  }
}

// NOTE: assetRegistry.ts intentionally avoids node:fs / node:path so it can be
// bundled in the browser as well as Node. The mainnet pin is a code-level constant
// (mirrored in config/assets.json for reference), immune to disk/env tampering.

export class AssetRegistry {
  readonly network: NetworkName;
  readonly usdtAssetId: string;
  readonly btc: AssetInfo;
  readonly usdt: AssetInfo;
  private readonly allowedUsdtIds: Set<string>;

  constructor(opts: AssetRegistryOptions = {}) {
    this.network = opts.network ?? 'mainnet';
    const defaultId = opts.usdtAssetId ?? PINNED_MAINNET_USDT_ASSET_ID;

    this.usdtAssetId = opts.usdtAssetId?.trim() || defaultId;

    // On mainnet, NEVER allow anything other than the official pinned contract ID,
    // even if config/assets.json or an env var is tampered with.
    if (this.network === 'mainnet' && this.usdtAssetId !== PINNED_MAINNET_USDT_ASSET_ID) {
      throw new AssetValidationError(
        `Refusing non-canonical USDTBitcoin asset ID on mainnet: ${this.usdtAssetId}`,
        this.usdtAssetId,
      );
    }

    this.allowedUsdtIds = new Set<string>([this.usdtAssetId]);
    if (this.network !== 'mainnet') {
      for (const extra of opts.extraAllowedUsdtAssetIds ?? []) {
        this.allowedUsdtIds.add(extra.trim());
      }
    }

    this.btc = {
      kind: 'btc',
      ticker: 'BTC',
      name: 'Bitcoin',
      canonicalId: BTC_CANONICAL_ID,
      rlnAssetId: null,
      precision: BTC_PRECISION,
    };

    this.usdt = {
      kind: 'usdt',
      ticker: this.network === 'mainnet' ? 'USDTBitcoin' : 'USDT',
      name: this.network === 'mainnet' ? 'USDTBitcoin' : 'USDT (Testnet)',
      canonicalId: this.usdtAssetId,
      rlnAssetId: this.usdtAssetId,
      precision: USDT_PRECISION,
    };
  }

  /**
   * Validates that `assetId` is either BTC or the exact pinned USDT asset.
   * Never uses substring matching (`'usdtfake'`, fake `rgb:` IDs etc. are rejected).
   */
  isValidAsset(assetId: string): boolean {
    try {
      this.resolveAsset(assetId);
      return true;
    } catch {
      return false;
    }
  }

  /** Backwards-compatible static check against the pinned mainnet asset ID. */
  static isValidAsset(assetId: string): boolean {
    return new AssetRegistry({ network: 'mainnet' }).isValidAsset(assetId);
  }

  resolveAsset(assetIdOrTicker: string): AssetInfo {
    if (typeof assetIdOrTicker !== 'string') {
      throw new AssetValidationError('Asset identifier must be a string');
    }
    const trimmed = assetIdOrTicker.trim();
    if (!trimmed) {
      throw new AssetValidationError('Asset identifier must not be empty');
    }
    const upper = trimmed.toUpperCase();
    if (upper === 'BTC' || trimmed.toLowerCase() === 'btc') {
      return this.btc;
    }
    // Explicit tickers resolve ONLY to the pinned asset ID, never to an arbitrary contract.
    if (upper === 'USDT' || upper === 'USDTBITCOIN') {
      return this.usdt;
    }
    if (this.allowedUsdtIds.has(trimmed)) {
      return this.usdt;
    }
    if (trimmed.toLowerCase().startsWith('rgb:')) {
      throw new AssetValidationError(
        `Unrecognized RGB asset ID (not the pinned USDTBitcoin contract): ${trimmed}`,
        trimmed,
      );
    }
    throw new AssetValidationError(`Unsupported asset identifier: ${trimmed}`, trimmed);
  }

  /**
   * Validates a swap pair: exactly one leg must be BTC and the other pinned USDT.
   * Returns the resolved pair plus convenience fields.
   */
  validatePair(assetIn: string, assetOut: string): {
    from: AssetInfo;
    to: AssetInfo;
    direction: 'btc_to_usdt' | 'usdt_to_btc';
  } {
    const from = this.resolveAsset(assetIn);
    const to = this.resolveAsset(assetOut);
    if (from.kind === to.kind) {
      throw new AssetValidationError(
        `Invalid pair: cannot swap ${from.ticker} for ${to.ticker} (one leg must be BTC and the other USDTBitcoin)`,
      );
    }
    return {
      from,
      to,
      direction: from.kind === 'btc' ? 'btc_to_usdt' : 'usdt_to_btc',
    };
  }

  getSupportedAssets(): string[] {
    return ['BTC', this.usdtAssetId];
  }

  getUsdtMetadata(): {
    ticker: string;
    name: string;
    assetId: string;
    precision: number;
    schema: string;
    network: NetworkName;
  } {
    return {
      ticker: this.usdt.ticker,
      name: this.usdt.name,
      assetId: this.usdtAssetId,
      precision: this.usdt.precision,
      schema: this.network === 'mainnet' ? 'BFA' : 'Nia',
      network: this.network,
    };
  }
}

/**
 * Exact decimal string -> integer base units (BigInt). Rejects negative, non-finite,
 * scientific notation ambiguities and excess fractional digits.
 */
export function parseAmountToBaseUnits(amount: string | number | bigint, precision: number): bigint {
  if (!Number.isInteger(precision) || precision < 0 || precision > 18) {
    throw new Error(`Invalid precision: ${precision}`);
  }
  let str: string;
  if (typeof amount === 'bigint') {
    if (amount < 0n) throw new Error('Amount must be non-negative');
    return amount * 10n ** BigInt(precision);
  } else if (typeof amount === 'number') {
    if (!Number.isFinite(amount) || amount < 0) {
      throw new Error(`Amount must be a finite non-negative number, got ${amount}`);
    }
    str = amount.toFixed(precision + 1).replace(/0+$/, '').replace(/\.$/, '');
  } else {
    str = amount.trim();
  }

  if (!/^\d+(\.\d+)?$/.test(str)) {
    throw new Error(`Invalid decimal amount: ${str}`);
  }
  const [wholePart, fracPart = ''] = str.split('.');
  if (fracPart.length > precision) {
    // Check that extra digits are all zeros (e.g. "10.0000000" with precision 6 is exact).
    if (/[^0]/.test(fracPart.slice(precision))) {
      throw new Error(`Too many decimal places for precision ${precision}: ${str}`);
    }
  }
  const paddedFrac = (fracPart + '0'.repeat(precision)).slice(0, precision);
  const value = BigInt(wholePart) * 10n ** BigInt(precision) + BigInt(paddedFrac || '0');
  return value;
}

export function formatBaseUnits(base: bigint, precision: number): string {
  if (base < 0n) return `-${formatBaseUnits(-base, precision)}`;
  const unit = 10n ** BigInt(precision);
  const whole = base / unit;
  const frac = (base % unit).toString().padStart(precision, '0').replace(/0+$/, '');
  return frac ? `${whole.toString()}.${frac}` : whole.toString();
}

export function btcSatsToMsat(sats: bigint): bigint {
  if (sats < 0n) throw new Error('Satoshi amount must be non-negative');
  return sats * MSAT_PER_SAT;
}

export function btcMsatToSats(msat: bigint): bigint {
  if (msat < 0n) throw new Error('Millisatoshi amount must be non-negative');
  return msat / MSAT_PER_SAT;
}

export function usdtDisplayToBase(display: string | number): bigint {
  return parseAmountToBaseUnits(display, USDT_PRECISION);
}

export function baseToUsdtDisplay(base: bigint): string {
  return formatBaseUnits(base, USDT_PRECISION);
}

export function satsToBtcDisplay(sats: bigint): string {
  return formatBaseUnits(sats, BTC_PRECISION);
}

export function btcDisplayToSats(display: string | number): bigint {
  return parseAmountToBaseUnits(display, BTC_PRECISION);
}

export default AssetRegistry;
