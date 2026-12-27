import { describe, it, expect } from 'vitest';
import {
  AssetRegistry,
  AssetValidationError,
  PINNED_MAINNET_USDT_ASSET_ID,
  parseAmountToBaseUnits,
  formatBaseUnits,
  usdtDisplayToBase,
  baseToUsdtDisplay,
  btcDisplayToSats,
  satsToBtcDisplay,
  btcSatsToMsat,
  btcMsatToSats,
} from '../packages/core/assetRegistry';

describe('AssetRegistry — strict USDTBitcoin pinning', () => {
  const registry = new AssetRegistry({ network: 'mainnet' });

  it('pins the official USDTBitcoin contract ID', () => {
    expect(registry.usdtAssetId).toBe(PINNED_MAINNET_USDT_ASSET_ID);
    expect(registry.usdtAssetId).toBe('rgb:k5Xrr3uw-jJ38RVZ-dDWbmiW-4qBqh9i-uUR4V7X-R_yHB58');
    expect(registry.getUsdtMetadata().schema).toBe('BFA');
    expect(registry.getUsdtMetadata().precision).toBe(6);
  });

  it('accepts BTC and the pinned USDT asset (by ID or canonical ticker alias)', () => {
    expect(registry.isValidAsset('BTC')).toBe(true);
    expect(registry.isValidAsset('btc')).toBe(true);
    expect(registry.isValidAsset(PINNED_MAINNET_USDT_ASSET_ID)).toBe(true);
    expect(registry.isValidAsset('USDT')).toBe(true);
    expect(registry.isValidAsset('USDTBitcoin')).toBe(true);
    expect(registry.resolveAsset('USDTBitcoin').canonicalId).toBe(PINNED_MAINNET_USDT_ASSET_ID);
  });

  it('rejects any other RGB contract ID even if ticker says USDT', () => {
    const fakeIds = [
      'rgb:k5Xrr3uw-jJ38RVZ-dDWbmiW-4qBqh9i-uUR4V7X-R_yHB59', // last char changed
      'rgb:CJkb4YZw-jRiz2sk-~PARPio-wtVYI1c-XAEYCqO-wTfvRZ8',
      'rgb:fakeusdt',
      'USDTFake',
      'USDT-USD',
      'FAKEUSDTTOKEN',
      'XAUT',
      'USDt',
      '',
      '   ',
      'LIGHTNING',
      'USDT-Bitcoin',
    ];
    // Note: exact case-insensitive canonical ticker alias 'USDT'/'USDTBitcoin' is allowed and maps ONLY
    // to the pinned asset ID — never to an arbitrary string containing "USDT".
    expect(registry.isValidAsset('USDt')).toBe(true); // maps to pinned ID only
    expect(registry.resolveAsset('USDt').canonicalId).toBe(PINNED_MAINNET_USDT_ASSET_ID);

    for (const id of fakeIds.filter((x) => x !== 'USDt')) {
      expect(registry.isValidAsset(id), `Expected ${id} to be rejected`).toBe(false);
    }
    expect(() => registry.resolveAsset('rgb:scamcoin')).toThrow(AssetValidationError);
    expect(AssetRegistry.isValidAsset('rgb:other-contract')).toBe(false);
  });

  it('refuses tampered mainnet override asset IDs', () => {
    expect(
      () => new AssetRegistry({ network: 'mainnet', usdtAssetId: 'rgb:evil-usdt-id' }),
    ).toThrow(AssetValidationError);
  });

  it('enforces BTC <-> USDT pair rule (no BTC/BTC or USDT/USDT)', () => {
    expect(registry.validatePair('BTC', PINNED_MAINNET_USDT_ASSET_ID).direction).toBe('btc_to_usdt');
    expect(registry.validatePair(PINNED_MAINNET_USDT_ASSET_ID, 'BTC').direction).toBe('usdt_to_btc');
    expect(() => registry.validatePair('BTC', 'BTC')).toThrow(AssetValidationError);
    expect(() =>
      registry.validatePair('USDT', PINNED_MAINNET_USDT_ASSET_ID),
    ).toThrow(AssetValidationError);
  });
});

describe('BigInt unit arithmetic (8 decimals BTC, 6 decimals USDT)', () => {
  it('converts decimal USDT strings to 6-decimal base units without float loss', () => {
    expect(usdtDisplayToBase('1')).toBe(1_000_000n);
    expect(usdtDisplayToBase('1.000001')).toBe(1_000_001n);
    expect(usdtDisplayToBase('0.000001')).toBe(1n);
    expect(usdtDisplayToBase('123456.789012')).toBe(123_456_789_012n);
    expect(usdtDisplayToBase('10.0000000')).toBe(10_000_000n); // trailing zeros ok
    expect(() => usdtDisplayToBase('0.0000001')).toThrow(); // 7th non-zero decimal
    expect(() => usdtDisplayToBase('-5')).toThrow();
    expect(() => usdtDisplayToBase('NaN')).toThrow();
    expect(baseToUsdtDisplay(1_500_000n)).toBe('1.5');
  });

  it('converts BTC decimals and sats/msat exactly', () => {
    expect(btcDisplayToSats('1')).toBe(100_000_000n);
    expect(btcDisplayToSats('0.00000001')).toBe(1n);
    expect(btcDisplayToSats('0.00123456')).toBe(123_456n);
    expect(satsToBtcDisplay(123_456n)).toBe('0.00123456');
    expect(btcSatsToMsat(1n)).toBe(1000n);
    expect(btcMsatToSats(123_456_000n)).toBe(123_456n);
    expect(parseAmountToBaseUnits('2.5', 3)).toBe(2500n);
    expect(formatBaseUnits(2500n, 3)).toBe('2.5');
  });
});
