import { Router } from 'express';
import type { MainnetWatcher } from 'core';
import type { BitcoinNodeInterface } from 'btc-clients';
import type { AppConfig } from '../config';

export interface HealthRouteDeps {
  config: AppConfig;
  watcher: MainnetWatcher;
  bitcoin: BitcoinNodeInterface;
  getSwapMode: () => string;
}

export function createHealthRouter(deps: HealthRouteDeps): Router {
  const router = Router();

  router.get('/health', async (_req, res) => {
    const started = Date.now();
    const chainRes = await deps.bitcoin.getBlockchainInfo().then(
      (v) => ({ ok: true as const, v }),
      (e) => ({ ok: false as const, err: e instanceof Error ? e.message : String(e) }),
    );
    const healthy = chainRes.ok;
    res.status(200).json({
      status: healthy ? 'ok' : 'degraded',
      service: 'bex-api',
      version: '1.0.0',
      swapMode: deps.getSwapMode(),
      l402Backend: deps.config.l402Backend,
      bitcoind: chainRes.ok
        ? { ok: true, chain: chainRes.v.chain, blocks: chainRes.v.blocks }
        : { ok: false, error: chainRes.err },
      responseTimeMs: Date.now() - started,
      timestamp: Date.now(),
    });
  });

  router.get('/mainnet-status', (_req, res) => {
    const snap = deps.watcher.getSnapshot();
    res.json({
      ...snap,
      swapMode: deps.getSwapMode(),
      l402ProtectedStreams: true,
      publicEndpoints: ['GET /api/health', 'GET /api/mainnet-status'],
    });
  });

  return router;
}
