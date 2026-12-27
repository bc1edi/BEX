import { describe, it, expect } from 'vitest';
import { MainnetWatcher } from '../packages/core/mainnetWatcher';
import { PINNED_MAINNET_USDT_ASSET_ID } from '../packages/core/assetRegistry';

function makeDeps(overrides: {
  blocks?: number;
  supply?: string;
  assetSchema?: string;
  precision?: number;
  lnSupported?: boolean;
  rlnOnline?: boolean;
}) {
  const {
    blocks = 981_000,
    supply = '0',
    assetSchema = 'BFA',
    precision = 6,
    lnSupported = false,
    rlnOnline = false,
  } = overrides;

  return {
    bitcoin: {
      getBlockchainInfo: async () => ({
        chain: 'main',
        blocks,
        headers: blocks,
        bestblockhash: '00'.repeat(32),
        verificationprogress: 1,
        initialblockdownload: false,
        pruned: false,
        size_on_disk: 1000,
      }),
      getMempoolInfo: async () => ({} as any),
      estimateSmartFee: async () => ({ blocks: 1, feerate: 0.00001 }),
    } as any,
    mempool: {
      getRecommendedFees: async () => ({
        fastestFee: 5,
        halfHourFee: 3,
        hourFee: 2,
        economyFee: 1,
        minimumFee: 1,
      }),
    } as any,
    electrs: {
      ping: async () => ['electrs/0.12.0'],
    } as any,
    rlnMainnet: {
      getNetworkInfo: async () => {
        if (!rlnOnline) throw new Error('connect ECONNREFUSED 127.0.0.1:3012');
        return { network: 'Mainnet', height: blocks };
      },
      getNodeInfo: async () => {
        if (!rlnOnline) throw new Error('connect ECONNREFUSED 127.0.0.1:3012');
        return { pubkey: '02'.padEnd(66, 'a'), num_channels: 0, num_usable_channels: 0 };
      },
      getAssetMetadata: async () => {
        if (!rlnOnline) throw new Error('connect ECONNREFUSED 127.0.0.1:3012');
        return {
          asset_schema: assetSchema,
          initial_supply: supply,
          max_supply: '21000000000000',
          known_circulating_supply: supply,
          timestamp: 1_700_000_000,
          name: 'USDTBitcoin',
          precision,
          ticker: 'USDTBitcoin',
        };
      },
      getAssetBalance: async () => ({ settled: 0, future: 0, spendable: 0, offchain_outbound: 0, offchain_inbound: 0 }),
      probeLightningSupport: async () => ({
        supported: lnSupported,
        ...(lnSupported ? {} : { reason: 'LightningUnsupportedOnMainnet' }),
      }),
    } as any,
  };
}

describe('MainnetWatcher — readiness state machine', () => {
  it('stays MONITORING when supply is 0, even with real bitcoind/electrs/mempool healthy', async () => {
    const watcher = new MainnetWatcher(makeDeps({ supply: '0', rlnOnline: true, lnSupported: false }));
    const snap = await watcher.poll();
    expect(snap.state).toBe('MONITORING');
    expect(snap.chain.ok).toBe(true);
    expect(snap.chain.blocks).toBe(981_000);
    expect(snap.mempool.ok).toBe(true);
    expect(snap.electrs.ok).toBe(true);
    expect(snap.pinnedAsset.assetId).toBe(PINNED_MAINNET_USDT_ASSET_ID);
    expect(snap.pinnedAsset.supplyPositive).toBe(false);
    expect(snap.rlnMainnet.lightningSupported).toBe(false);
    expect(snap.rlnMainnet.lightningReason).toBe('LightningUnsupportedOnMainnet');
  });

  it('transitions MONITORING -> ONCHAIN_READY -> FULL_LN_MAINNET when conditions are met', async () => {
    let state = { supply: '0', ln: false };
    const baseDeps = makeDeps({ rlnOnline: true });
    const deps = {
      ...baseDeps,
      rlnMainnet: {
        ...baseDeps.rlnMainnet,
        getAssetMetadata: async () => ({
          asset_schema: 'BFA',
          initial_supply: state.supply,
          max_supply: '21000000000000',
          known_circulating_supply: state.supply,
          timestamp: 1_700_000_000,
          name: 'USDTBitcoin',
          precision: 6,
          ticker: 'USDTBitcoin',
        }),
        probeLightningSupport: async () => ({
          supported: state.ln,
          ...(state.ln ? {} : { reason: 'LightningUnsupportedOnMainnet' }),
        }),
      },
    };

    const watcher = new MainnetWatcher(deps);
    expect((await watcher.poll()).state).toBe('MONITORING');

    state.supply = '1_000_000'.replace(/_/g, ''); // 1 USDT circulating
    const onchainSnap = await watcher.poll();
    expect(onchainSnap.state).toBe('ONCHAIN_READY');
    expect(onchainSnap.checks.onchainReady).toBe(true);
    expect(onchainSnap.checks.lightningReady).toBe(false);

    state.ln = true;
    const lnSnap = await watcher.poll();
    expect(lnSnap.state).toBe('FULL_LN_MAINNET');
    expect(lnSnap.checks.lightningReady).toBe(true);
    expect(lnSnap.recentTransitions.length).toBe(2);
    expect(lnSnap.recentTransitions[0].from).toBe('ONCHAIN_READY');
    expect(lnSnap.recentTransitions[0].to).toBe('FULL_LN_MAINNET');
  });

  it('refuses to advance to ONCHAIN_READY if schema/precision do not match expected BFA/6', async () => {
    const watcher = new MainnetWatcher(
      makeDeps({ supply: '5000000', assetSchema: 'Nia', precision: 8, rlnOnline: true }),
    );
    const snap = await watcher.poll();
    expect(snap.state).toBe('MONITORING');
    expect(snap.pinnedAsset.metadataMatchesExpected).toBe(false);
  });

  it('handles RLN :3012 offline gracefully while still reporting real chain height', async () => {
    const watcher = new MainnetWatcher(makeDeps({ rlnOnline: false, blocks: 981_874 }));
    const snap = await watcher.poll();
    expect(snap.state).toBe('MONITORING');
    expect(snap.rlnMainnet.reachable).toBe(false);
    expect(snap.rlnMainnet.error).toContain('ECONNREFUSED');
    expect(snap.chain.blocks).toBe(981_874);
  });
});
