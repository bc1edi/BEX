/**
 * Mainnet Sync & Readiness Watcher (packages/core/mainnetWatcher.ts)
 * Polls bitcoind, electrs, mempool.space backend and RLN (mainnet) and tracks
 * the launch readiness state machine:
 *   MONITORING -> ONCHAIN_READY -> FULL_LN_MAINNET
 */

import {
  BitcoinNodeInterface,
  MempoolApiInterface,
  ElectrsClientInterface,
  MempoolRecommendedFees,
  RlnClientInterface,
} from 'btc-clients';
import { AssetRegistry, PINNED_MAINNET_USDT_ASSET_ID } from './assetRegistry';

export type MainnetReadinessState = 'MONITORING' | 'ONCHAIN_READY' | 'FULL_LN_MAINNET';

export interface StateTransition {
  from: MainnetReadinessState;
  to: MainnetReadinessState;
  at: number;
  reason: string;
}

export interface MainnetSnapshot {
  state: MainnetReadinessState;
  updatedAt: number;
  lastPollDurationMs: number;
  intervalMs: number;
  polling: boolean;
  pinnedAsset: {
    ticker: string;
    assetId: string;
    schema: string;
    precision: number;
    pinned: true;
    metadataVerified: boolean | null;
    metadataMatchesExpected: boolean;
    reportedName: string | null;
    precisionReported: number | null;
    schemaReported: string | null;
    initialSupply: string | null;
    knownCirculatingSupply: string | null;
    supplyPositive: boolean;
    localBalanceBaseUnits: string | null;
    metadataError: string | null;
  };
  chain: {
    ok: boolean;
    chain: string | null;
    blocks: number | null;
    headers: number | null;
    verificationProgress: number | null;
    initialBlockDownload: boolean | null;
    pruned: boolean | null;
    error: string | null;
  };
  mempool: {
    ok: boolean;
    fees: MempoolRecommendedFees | null;
    error: string | null;
  };
  electrs: {
    ok: boolean;
    version: string | null;
    error: string | null;
  };
  rlnMainnet: {
    reachable: boolean;
    network: string | null;
    height: number | null;
    pubkey: string | null;
    lightningSupported: boolean | null;
    lightningReason: string | null;
    error: string | null;
  };
  checks: {
    assetIdPinned: true;
    supplyPositive: boolean;
    metadataMatches: boolean;
    onchainReady: boolean;
    lightningReady: boolean;
  };
  recentTransitions: StateTransition[];
}

export interface MainnetWatcherDeps {
  bitcoin?: BitcoinNodeInterface;
  mempool?: MempoolApiInterface;
  electrs?: ElectrsClientInterface;
  rlnMainnet?: RlnClientInterface;
  assetRegistry?: AssetRegistry;
  intervalMs?: number;
  expectedSchema?: string;
  expectedPrecision?: number;
  now?: () => number;
}

function errMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function toBigIntOrNull(v: unknown): bigint | null {
  if (typeof v === 'bigint') return v;
  if (typeof v === 'number' && Number.isFinite(v)) return BigInt(Math.trunc(v));
  if (typeof v === 'string' && /^\d+$/.test(v.trim())) return BigInt(v.trim());
  return null;
}

export class MainnetWatcher {
  private readonly deps: MainnetWatcherDeps;
  private readonly assetRegistry: AssetRegistry;
  private readonly intervalMs: number;
  private readonly expectedSchema: string;
  private readonly expectedPrecision: number;
  private readonly now: () => number;
  private timer: ReturnType<typeof setInterval> | null = null;
  private inFlight: Promise<MainnetSnapshot> | null = null;
  private listeners = new Set<(snapshot: MainnetSnapshot) => void>();
  private transitions: StateTransition[] = [];
  private snapshot: MainnetSnapshot;

  constructor(deps: MainnetWatcherDeps = {}) {
    this.deps = deps;
    this.assetRegistry = deps.assetRegistry ?? new AssetRegistry({ network: 'mainnet' });
    this.intervalMs = deps.intervalMs ?? 30_000;
    this.expectedSchema = deps.expectedSchema ?? 'BFA';
    this.expectedPrecision = deps.expectedPrecision ?? 6;
    this.now = deps.now ?? (() => Date.now());
    this.snapshot = this.initialSnapshot();
  }

  private initialSnapshot(): MainnetSnapshot {
    const meta = this.assetRegistry.getUsdtMetadata();
    return {
      state: 'MONITORING',
      updatedAt: 0,
      lastPollDurationMs: 0,
      intervalMs: this.intervalMs,
      polling: false,
      pinnedAsset: {
        ticker: meta.ticker,
        assetId: PINNED_MAINNET_USDT_ASSET_ID,
        schema: this.expectedSchema,
        precision: this.expectedPrecision,
        pinned: true,
        metadataVerified: null,
        metadataMatchesExpected: false,
        reportedName: null,
        precisionReported: null,
        schemaReported: null,
        initialSupply: null,
        knownCirculatingSupply: null,
        supplyPositive: false,
        localBalanceBaseUnits: null,
        metadataError: null,
      },
      chain: {
        ok: false,
        chain: null,
        blocks: null,
        headers: null,
        verificationProgress: null,
        initialBlockDownload: null,
        pruned: null,
        error: 'Not polled yet',
      },
      mempool: { ok: false, fees: null, error: 'Not polled yet' },
      electrs: { ok: false, version: null, error: 'Not polled yet' },
      rlnMainnet: {
        reachable: false,
        network: null,
        height: null,
        pubkey: null,
        lightningSupported: null,
        lightningReason: null,
        error: 'Not polled yet',
      },
      checks: {
        assetIdPinned: true,
        supplyPositive: false,
        metadataMatches: false,
        onchainReady: false,
        lightningReady: false,
      },
      recentTransitions: [],
    };
  }

  start(): void {
    if (this.timer) return;
    this.snapshot.polling = true;
    void this.poll().catch(() => undefined);
    this.timer = setInterval(() => {
      void this.poll().catch(() => undefined);
    }, this.intervalMs);
    if (typeof this.timer.unref === 'function') this.timer.unref();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.snapshot.polling = false;
  }

  getSnapshot(): MainnetSnapshot {
    return JSON.parse(JSON.stringify(this.snapshot)) as MainnetSnapshot;
  }

  onUpdate(listener: (snapshot: MainnetSnapshot) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Pure state transition decision (exposed for deterministic testing). */
  computeReadiness(input: {
    supplyPositive: boolean;
    metadataMatches: boolean;
    lightningSupported: boolean | null;
  }): MainnetReadinessState {
    if (!input.supplyPositive) return 'MONITORING';
    if (input.lightningSupported === true) return 'FULL_LN_MAINNET';
    return 'ONCHAIN_READY';
  }

  async poll(): Promise<MainnetSnapshot> {
    if (this.inFlight) return this.inFlight;
    this.inFlight = this.doPoll().finally(() => {
      this.inFlight = null;
    });
    return this.inFlight;
  }

  private async doPoll(): Promise<MainnetSnapshot> {
    const startMs = this.now();
    const {
      bitcoin,
      mempool,
      electrs,
      rlnMainnet,
    } = this.deps;

    const [chainRes, feesRes, electrsRes, netRes, nodeRes, metaRes, balRes] = await Promise.allSettled([
      bitcoin ? bitcoin.getBlockchainInfo() : Promise.reject(new Error('bitcoind client not configured')),
      mempool ? mempool.getRecommendedFees() : Promise.reject(new Error('mempool client not configured')),
      electrs ? electrs.ping() : Promise.reject(new Error('electrs client not configured')),
      rlnMainnet ? rlnMainnet.getNetworkInfo() : Promise.reject(new Error('rln-mainnet client not configured')),
      rlnMainnet ? rlnMainnet.getNodeInfo() : Promise.reject(new Error('rln-mainnet client not configured')),
      rlnMainnet?.getAssetMetadata
        ? rlnMainnet.getAssetMetadata(PINNED_MAINNET_USDT_ASSET_ID)
        : Promise.reject(new Error('getAssetMetadata not supported by RLN client')),
      rlnMainnet?.getAssetBalance
        ? rlnMainnet.getAssetBalance(PINNED_MAINNET_USDT_ASSET_ID)
        : Promise.reject(new Error('getAssetBalance not supported by RLN client')),
    ]);

    // Lightning capability probe (only when RLN is reachable).
    let lightningSupported: boolean | null = null;
    let lightningReason: string | null = null;
    if (rlnMainnet && netRes.status === 'fulfilled') {
      const net = netRes.value.network.toLowerCase();
      if (net !== 'mainnet' && net !== 'bitcoin') {
        lightningSupported = true;
      } else if (rlnMainnet.probeLightningSupport) {
        try {
          const probe = await rlnMainnet.probeLightningSupport();
          lightningSupported = probe.supported;
          lightningReason = probe.reason ?? null;
        } catch (err) {
          lightningSupported = false;
          lightningReason = errMessage(err);
        }
      } else {
        lightningSupported = false;
        lightningReason = 'RLN client does not implement Lightning capability probe';
      }
    }

    const prevState = this.snapshot.state;
    let state: MainnetReadinessState = prevState;
    let supplyPositive = false;
    let metadataMatches = false;
    let metadataVerified: boolean | null = null;
    let initialSupply: string | null = null;
    let knownCirculatingSupply: string | null = null;
    let metadataError: string | null = null;
    let name: string | null = null;
    let precisionReported: number | null = null;
    let schemaReported: string | null = null;

    if (metaRes.status === 'fulfilled') {
      const md = metaRes.value;
      metadataVerified = true;
      schemaReported = md.asset_schema;
      precisionReported = md.precision;
      name = md.name;
      initialSupply = md.initial_supply !== undefined ? String(md.initial_supply) : null;
      knownCirculatingSupply =
        md.known_circulating_supply !== undefined ? String(md.known_circulating_supply) : null;

      const supplyBig = toBigIntOrNull(md.known_circulating_supply) ?? toBigIntOrNull(md.initial_supply) ?? 0n;
      supplyPositive = supplyBig > 0n;

      metadataMatches =
        typeof md.asset_schema === 'string' &&
        md.asset_schema.toUpperCase() === this.expectedSchema.toUpperCase() &&
        md.precision === this.expectedPrecision;
    } else {
      metadataVerified = false;
      metadataError = errMessage(metaRes.reason);
    }

    // Onchain readiness requires confirmed positive circulating supply for the pinned asset.
    // We still report supplyPositive from metadata, and gate transitions on both supply and metadata.
    const effectiveSupplyPositive = supplyPositive && metadataMatches;
    state = this.computeReadiness({
      supplyPositive: effectiveSupplyPositive,
      metadataMatches,
      lightningSupported,
    });

    const localBalanceBaseUnits =
      balRes.status === 'fulfilled' ? String(balRes.value.spendable ?? balRes.value.settled ?? 0) : null;

    const transitionReason =
      state === prevState
        ? 'unchanged'
        : state === 'MONITORING'
          ? 'Supply is zero (or metadata not yet verified)'
          : state === 'ONCHAIN_READY'
            ? 'USDTBitcoin supply > 0 detected on mainnet; Lightning not yet enabled'
            : 'USDTBitcoin supply > 0 and Lightning supported by mainnet RLN';

    if (state !== prevState) {
      this.transitions.unshift({
        from: prevState,
        to: state,
        at: this.now(),
        reason: transitionReason,
      });
      this.transitions = this.transitions.slice(0, 20);
    }

    this.snapshot = {
      state,
      updatedAt: this.now(),
      lastPollDurationMs: Math.max(0, this.now() - startMs),
      intervalMs: this.intervalMs,
      polling: this.timer !== null,
      pinnedAsset: {
        ticker: this.assetRegistry.getUsdtMetadata().ticker,
        assetId: PINNED_MAINNET_USDT_ASSET_ID,
        schema: this.expectedSchema,
        precision: this.expectedPrecision,
        pinned: true,
        metadataVerified,
        metadataMatchesExpected: metadataMatches,
        reportedName: name,
        precisionReported,
        schemaReported,
        initialSupply,
        knownCirculatingSupply,
        supplyPositive,
        localBalanceBaseUnits,
        metadataError,
      },
      chain:
        chainRes.status === 'fulfilled'
          ? {
              ok: true,
              chain: chainRes.value.chain,
              blocks: chainRes.value.blocks,
              headers: chainRes.value.headers,
              verificationProgress: chainRes.value.verificationprogress,
              initialBlockDownload: chainRes.value.initialblockdownload,
              pruned: chainRes.value.pruned,
              error: null,
            }
          : {
              ok: false,
              chain: null,
              blocks: null,
              headers: null,
              verificationProgress: null,
              initialBlockDownload: null,
              pruned: null,
              error: errMessage(chainRes.reason),
            },
      mempool:
        feesRes.status === 'fulfilled'
          ? { ok: true, fees: feesRes.value, error: null }
          : { ok: false, fees: null, error: errMessage(feesRes.reason) },
      electrs:
        electrsRes.status === 'fulfilled'
          ? { ok: true, version: electrsRes.value[0] ?? 'electrs', error: null }
          : { ok: false, version: null, error: errMessage(electrsRes.reason) },
      rlnMainnet: {
        reachable: netRes.status === 'fulfilled' && nodeRes.status === 'fulfilled',
        network: netRes.status === 'fulfilled' ? netRes.value.network : null,
        height: netRes.status === 'fulfilled' ? netRes.value.height : null,
        pubkey: nodeRes.status === 'fulfilled' ? nodeRes.value.pubkey : null,
        lightningSupported,
        lightningReason,
        error:
          netRes.status === 'rejected'
            ? errMessage(netRes.reason)
            : nodeRes.status === 'rejected'
              ? errMessage(nodeRes.reason)
              : null,
      },
      checks: {
        assetIdPinned: true,
        supplyPositive,
        metadataMatches,
        onchainReady: state === 'ONCHAIN_READY' || state === 'FULL_LN_MAINNET',
        lightningReady: state === 'FULL_LN_MAINNET',
      },
      recentTransitions: [...this.transitions],
    };

    for (const l of this.listeners) {
      try {
        l(this.getSnapshot());
      } catch {
        // ignore listener errors
      }
    }

    return this.getSnapshot();
  }
}

export default MainnetWatcher;
