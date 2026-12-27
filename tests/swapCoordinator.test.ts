import { describe, it, expect } from 'vitest';
import {
  SwapCoordinator,
  assertValidTransition,
  SwapStateError,
  type TrackedSwap,
} from '../packages/core/swapCoordinator';
import { SlippageExceededError } from '../packages/core/pricing';
import { AssetValidationError, PINNED_MAINNET_USDT_ASSET_ID } from '../packages/core/assetRegistry';

function makeHash(seed: string): string {
  const base = Buffer.from(seed).toString('hex');
  return (base + 'a'.repeat(64)).slice(0, 64);
}

describe('SwapCoordinator — state machine & adapters', () => {
  it('enforces valid state machine transitions', () => {
    expect(() => assertValidTransition('OPEN', 'MATCHED')).not.toThrow();
    expect(() => assertValidTransition('MATCHED', 'EXECUTING')).not.toThrow();
    expect(() => assertValidTransition('EXECUTING', 'SETTLED')).not.toThrow();
    expect(() => assertValidTransition('OPEN', 'EXPIRED')).not.toThrow();
    expect(() => assertValidTransition('OPEN', 'SETTLED')).not.toThrow(); // instant settlement allowed
    expect(() => assertValidTransition('SETTLED', 'EXECUTING')).toThrow(SwapStateError);
    expect(() => assertValidTransition('EXPIRED', 'OPEN')).toThrow(SwapStateError);
    expect(() => assertValidTransition('FAILED', 'MATCHED')).toThrow(SwapStateError);
  });

  it('executes mock RFQ quote -> accept flow to SETTLED', async () => {
    let nowMs = 1_700_000_000_000;
    const coordinator = new SwapCoordinator({
      mode: 'mock',
      defaultSpotPriceUsdtPerBtc: 90_000,
      getFeeRateSatVb: async () => 2,
      now: () => nowMs,
    });

    const quote = await coordinator.createQuote({ direction: 'btc_to_usdt', amountSats: 100_000 });
    expect(quote.btcSats).toBe('100000');
    expect(BigInt(quote.usdtBaseUnits)).toBeGreaterThan(0n);

    const swap = await coordinator.acceptQuote(quote.quoteId);
    expect(swap.state).toBe('SETTLED');
    expect(swap.mode).toBe('mock');
    expect(swap.history.map((h) => h.state)).toEqual(['OPEN', 'MATCHED', 'EXECUTING', 'SETTLED']);
    expect(coordinator.getSwap(swap.id)?.state).toBe('SETTLED');

    // Regression check: taker sends BTC, receives USDT -> swapstring must decode as btc_to_usdt.
    const roundTrip = await coordinator.decodeSwap(swap.swapstring);
    expect(roundTrip.direction).toBe('btc_to_usdt');
    expect(roundTrip.from.isBtc).toBe(true);
    expect(roundTrip.to.isBtc).toBe(false);
    expect(roundTrip.to.assetId).toBe(PINNED_MAINNET_USDT_ASSET_ID);

    // Opposite direction: taker spends USDT, receives BTC.
    const buyQuote = await coordinator.createQuote({ direction: 'usdt_to_btc', amountUsdt: 50 });
    const buySwap = await coordinator.acceptQuote(buyQuote.quoteId);
    const buyDecoded = await coordinator.decodeSwap(buySwap.swapstring);
    expect(buyDecoded.direction).toBe('usdt_to_btc');
    expect(buyDecoded.from.isBtc).toBe(false);
    expect(buyDecoded.from.assetId).toBe(PINNED_MAINNET_USDT_ASSET_ID);
    expect(buyDecoded.to.isBtc).toBe(true);
  });

  it('rejects quotes that exceed slippage or max order size (circuit breaker)', async () => {
    const coordinator = new SwapCoordinator({
      mode: 'mock',
      defaultSpotPriceUsdtPerBtc: 90_000,
      maxOrderBtcSats: 1_000_000n,
    });

    await expect(
      coordinator.createQuote({ direction: 'usdt_to_btc', amountUsdt: 100, maxSlippageBps: 5 }),
    ).rejects.toThrow(SlippageExceededError);

    await expect(
      coordinator.createQuote({ direction: 'btc_to_usdt', amountSats: 5_000_000 }),
    ).rejects.toThrow(/exceeds max per-order limit/);
  });

  it('enforces strict USDT asset validation on external swapstrings', async () => {
    const coordinator = new SwapCoordinator({ mode: 'mock' });
    const hash = makeHash('swap1');

    // Valid swapstring: taker sends USDT (pinned), receives BTC (msat).
    const validSs = `1000000/${PINNED_MAINNET_USDT_ASSET_ID}/50000/btc/${Math.floor(Date.now() / 1000) + 3600}/${hash}`;
    const decoded = await coordinator.decodeSwap(validSs);
    expect(decoded.direction).toBe('usdt_to_btc');
    expect(decoded.from.amountBaseUnits).toBe('1000000');
    expect(decoded.to.amountBaseUnits).toBe('50'); // 50_000 msat = 50 sats
    expect(decoded.expired).toBe(false);

    // Reject fake USDT RGB asset IDs.
    const fakeUsdtSs = `1000000/rgb:fake-usdt-contract/50000/btc/${Math.floor(Date.now() / 1000) + 3600}/${makeHash('fake')}`;
    await expect(coordinator.decodeSwap(fakeUsdtSs)).rejects.toThrow(AssetValidationError);

    // Reject BTC-to-BTC and asset-to-asset.
    const btcBtc = `100000/btc/50000/btc/${Math.floor(Date.now() / 1000) + 3600}/${makeHash('btcb')}`;
    await expect(coordinator.decodeSwap(btcBtc)).rejects.toThrow(AssetValidationError);
    const assetAsset = `100/rgb:abc/50/${PINNED_MAINNET_USDT_ASSET_ID}/${Math.floor(Date.now() / 1000) + 3600}/${makeHash('aa')}`;
    await expect(coordinator.decodeSwap(assetAsset)).rejects.toThrow(AssetValidationError);
  });

  it('expires pending swaps when timeout_sec / expiry passes', async () => {
    let nowMs = 1_700_000_000_000;
    const coordinator = new SwapCoordinator({
      mode: 'mock',
      mockAutoSettle: false,
      defaultSpotPriceUsdtPerBtc: 90_000,
      getFeeRateSatVb: async () => 1,
      now: () => nowMs,
    });
    const quote = await coordinator.createQuote({
      direction: 'usdt_to_btc',
      amountUsdt: 50,
      ttlSec: 10,
    });
    const accepted = await coordinator.acceptQuote(quote.quoteId);
    expect(accepted.state).toBe('EXECUTING');
    expect(accepted.expiresAt).toBe(nowMs + 10_000);

    // Advance clock past timeout.
    nowMs += 11_000;
    const after = coordinator.getSwap(accepted.id)!;
    expect(after.state).toBe('EXPIRED');
    expect(after.history.at(-1)?.detail).toMatch(/timeout/i);
  });

  it('executes external swapstring in mock mode and records EXECUTING -> SETTLED', async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    const coordinator = new SwapCoordinator({ mode: 'mock' });
    const ss = `25000/btc/1000000/${PINNED_MAINNET_USDT_ASSET_ID}/${nowSec + 120}/${makeHash('external')}`;
    const res = await coordinator.acceptSwapString(ss);
    expect(res.state).toBe('SETTLED');
    expect(res.taker).toBe(true);
  });

  it('handles RLN taker adapter calls and propagates LightningUnsupportedOnMainnet failure cleanly', async () => {
    const calls: string[] = [];
    const mockRln = {
      taker: async (swapstring: string) => {
        calls.push(swapstring);
        throw Object.assign(new Error('LightningUnsupportedOnMainnet'), { lightningUnsupportedOnMainnet: true });
      },
    };
    const coordinator = new SwapCoordinator({ mode: 'rln-testnet', rlnTestnet: mockRln as any });
    const ss = `25000/btc/1000000/${PINNED_MAINNET_USDT_ASSET_ID}/${Math.floor(Date.now() / 1000) + 120}/${makeHash('rlnfail')}`;
    const res = await coordinator.acceptSwapString(ss);
    expect(calls).toEqual([ss]);
    expect(res.state).toBe('FAILED');
    expect(res.error).toContain('LightningUnsupportedOnMainnet');
  });

  it('refuses mainnet LN execution unless readiness is FULL_LN_MAINNET', async () => {
    let takerCalled = false;
    const mockRln = {
      taker: async () => {
        takerCalled = true;
        return {};
      },
    };
    const coordinator = new SwapCoordinator({
      mode: 'rln-mainnet',
      rlnMainnet: mockRln as any,
      getMainnetReadiness: () => 'MONITORING',
    });
    const ss = `25000/btc/1000000/${PINNED_MAINNET_USDT_ASSET_ID}/${Math.floor(Date.now() / 1000) + 120}/${makeHash('mainnetguard')}`;
    const res = await coordinator.acceptSwapString(ss);
    expect(takerCalled).toBe(false);
    expect(res.state).toBe('FAILED');
    expect(res.error).toContain('Mainnet Lightning is not ready');
  });
});
