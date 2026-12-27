import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import type { Server as HttpServer } from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import {
  BitcoinRpcClient,
  ElectrsClient,
  MempoolApiClient,
  RlnClient,
  type BitcoinNodeInterface,
  type ElectrsClientInterface,
  type MempoolApiInterface,
  type RlnClientInterface,
} from 'btc-clients';
import {
  AssetRegistry,
  OrderBook,
  SwapCoordinator,
  MainnetWatcher,
  type MainnetSnapshot,
  type TrackedSwap,
} from 'core';
import { loadConfig, type AppConfig } from './config';
import { Database } from './db';
import { createLightningBackend, type LightningBackend } from './l402/backend';
import { createL402Middleware, type L402GateDeps } from './l402/middleware';
import { ReplayStore } from './l402/replayStore';
import { createRateLimiter } from './middleware/rateLimit';
import { createHealthRouter } from './routes/health';
import { createAssetsRouter } from './routes/assets';
import { createOrderBookRouter } from './routes/orderbook';
import { createSwapsRouter } from './routes/swaps';
import { createWsHub, type WsHub } from './ws';

export interface AppOverrides {
  config?: AppConfig;
  bitcoin?: BitcoinNodeInterface;
  mempool?: MempoolApiInterface;
  electrs?: ElectrsClientInterface;
  rlnMainnet?: RlnClientInterface;
  rlnTestnet?: RlnClientInterface;
  backend?: LightningBackend;
  db?: Database;
  orderBook?: OrderBook;
}

export interface BuiltApp {
  app: Express;
  config: AppConfig;
  db: Database;
  assetRegistry: AssetRegistry;
  orderBook: OrderBook;
  coordinator: SwapCoordinator;
  watcher: MainnetWatcher;
  l402GateDeps: L402GateDeps;
  bitcoin: BitcoinNodeInterface;
  attachWs: (server: HttpServer) => WsHub;
  close: () => void;
}

type PricingTier = 'read' | 'decode' | 'write' | 'swap';

function classifyEndpoint(method: string, path: string): { name: string; tier: PricingTier } | null {
  if (method === 'GET') {
    if (path === '/assets') return { name: 'api-read', tier: 'read' };
    if (path === '/orderbook' || path === '/orders') return { name: 'api-read', tier: 'read' };
    if (path === '/swaps' || path.startsWith('/swaps/')) return { name: 'api-read', tier: 'read' };
    return { name: 'api-read', tier: 'read' };
  }
  if (method === 'POST') {
    if (path === '/swaps/decode') return { name: 'api-decode', tier: 'decode' };
    if (path === '/orders') return { name: 'api-write', tier: 'write' };
    if (path === '/swaps/quote' || path === '/swaps/accept' || path === '/swaps/maker') {
      return { name: 'api-swap', tier: 'swap' };
    }
    return { name: 'api-write', tier: 'write' };
  }
  if (method === 'DELETE') {
    return { name: 'api-write', tier: 'write' };
  }
  return { name: 'api-read', tier: 'read' };
}

export function createApp(overrides: AppOverrides = {}): BuiltApp {
  const config = overrides.config ?? loadConfig();

  const assetRegistry = new AssetRegistry({ network: 'mainnet' });

  const bitcoin: BitcoinNodeInterface =
    overrides.bitcoin ??
    new BitcoinRpcClient({
      url: config.bitcoinRpcUrl,
      cookieFile: config.bitcoinCookieFile,
      rpcUser: config.bitcoinRpcUser || undefined,
      rpcPass: config.bitcoinRpcPass || undefined,
    });
  const mempool: MempoolApiInterface =
    overrides.mempool ?? new MempoolApiClient(config.mempoolApiUrl);
  const electrs: ElectrsClientInterface =
    overrides.electrs ?? new ElectrsClient({ host: config.electrsHost, port: config.electrsPort });

  const rlnMainnet: RlnClientInterface =
    overrides.rlnMainnet ??
    new RlnClient({ apiUrl: config.rlnMainnetApiUrl, apiKey: config.rlnApiKey || undefined });
  const rlnTestnet: RlnClientInterface =
    overrides.rlnTestnet ??
    new RlnClient({ apiUrl: config.rlnTestnetApiUrl, apiKey: config.rlnApiKey || undefined });

  const db = overrides.db ?? new Database(config.sqlitePath);

  // Circuit breaker limits apply to orders too.
  const orderBook = overrides.orderBook ?? new OrderBook({ maxOrderBtcSats: BigInt(config.maxOrderBtcSats) });
  orderBook.restoreOrders(db.loadOpenOrders());

  const watcher = new MainnetWatcher({
    bitcoin,
    mempool,
    electrs,
    rlnMainnet,
    assetRegistry,
    intervalMs: config.watcherIntervalMs,
  });

  const backend: LightningBackend =
    overrides.backend ?? createLightningBackend(config, rlnTestnet);
  const replayStore = new ReplayStore(db);

  const priceForTier = (tier: PricingTier): number => {
    const p = config.pricing;
    const base = tier === 'read' ? p.readSats : tier === 'decode' ? p.decodeSats : tier === 'write' ? p.writeSats : p.swapSats;
    if (base <= 0) return 0;
    return Math.max(1, Math.round(base * config.priceMultiplier));
  };

  const l402GateDeps: L402GateDeps = {
    rootKeyHex: config.l402RootKeyHex,
    invoiceExpirySec: config.l402InvoiceExpirySec,
    backend,
    replayStore,
    resolveResourcePricing: (resourceKey) => {
      const tierMap: Record<string, PricingTier> = {
        'api-read': 'read',
        'api-decode': 'decode',
        'api-write': 'write',
        'api-swap': 'swap',
      };
      const tier = tierMap[resourceKey];
      if (!tier) return undefined;
      return { name: resourceKey, priceSats: priceForTier(tier) };
    },
  };

  let wsHubRef: WsHub | null = null;
  const coordinator = new SwapCoordinator({
    assetRegistry,
    orderBook: orderBook as OrderBook,
    rlnTestnet,
    rlnMainnet,
    mode: config.swapMode,
    getMainnetReadiness: () => watcher.getSnapshot().state,
    getFeeRateSatVb: async () => {
      try {
        const fees = await mempool.getRecommendedFees();
        return fees.halfHourFee || fees.fastestFee || 1;
      } catch {
        return 2;
      }
    },
    getSpotPriceUsdtPerBtc: () => config.spotPriceUsd,
    maxOrderBtcSats: BigInt(config.maxOrderBtcSats),
    maxSlippageBps: config.maxSlippageBps,
    defaultSpreadBps: 15,
    onChange: (swap: TrackedSwap) => {
      try {
        db.saveSwap(swap);
      } catch {
        // ignore persistence error
      }
      wsHubRef?.broadcastSwaps();
    },
  });
  coordinator.restoreSwaps(db.loadSwaps());

  watcher.onUpdate((snap: MainnetSnapshot) => {
    try {
      db.recordWatcherSnapshot(snap);
    } catch {
      // ignore persistence errors
    }
  });

  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '2mb' }));

  // CORS for local web dev (Vite on 5173).
  app.use((req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-L402');
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,DELETE,OPTIONS');
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  app.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (err instanceof SyntaxError && 'status' in err) {
      res.status(400).json({ error: 'invalid_json', message: err.message });
      return;
    }
    next(err);
  });

  // SQLite-backed rate limiter across all /api and /dev requests.
  app.use(['/api', '/dev'], createRateLimiter({ requestsPerMinute: config.rateLimitRpm, db }));

  // L402 policy: EVERYTHING is paywalled except GET /api/health, GET /api/mainnet-status
  // and the dev-only mock payment endpoint (which only exists with L402_BACKEND=mock).
  // Read tokens are bounded multi-call session tokens (env L402_READ_MAX_CALLS, default 20);
  // decode/write/swap tokens are strictly single-use (anti-replay enforced per token).
  const readMaxCalls = Math.max(
    1,
    Number(process.env.L402_READ_MAX_CALLS ?? 20) || 20,
  );
  app.use('/api', async (req: Request, res: Response, next: NextFunction) => {
    const routePath = req.path;
    if (req.method === 'GET' && (routePath === '/health' || routePath === '/mainnet-status')) {
      next();
      return;
    }
    const classified = classifyEndpoint(req.method, routePath);
    const resourceKey = classified?.name ?? 'api-read';
    const maxCalls = resourceKey === 'api-read' ? readMaxCalls : 1;
    await createL402Middleware(l402GateDeps, resourceKey, { maxCalls })(req, res, next);
  });

  app.use('/api', createHealthRouter({ config, watcher, bitcoin, getSwapMode: () => coordinator.getMode() }));
  app.use('/api/assets', createAssetsRouter(assetRegistry));
  app.use(
    '/api/orderbook',
    createOrderBookRouter({ orderBook, db, assetRegistry }),
  );
  // Also expose DELETE /api/orders/:id at top-level per spec.
  app.use('/api', createOrderBookRouter({ orderBook, db, assetRegistry }));
  app.use(
    '/api/swaps',
    createSwapsRouter({
      coordinator,
      db,
      getRlnClient: () => (coordinator.getMode() === 'rln-mainnet' ? rlnMainnet : coordinator.getMode() === 'rln-testnet' ? rlnTestnet : undefined),
      getSwapMode: () => coordinator.getMode(),
    }),
  );

  // Dev-only mock pay endpoint (never exposed with lnd/rln backends).
  if (config.l402Backend === 'mock' && backend.payMockInvoice) {
    const payMock = backend.payMockInvoice.bind(backend);
    app.post('/dev/mock-pay', (req, res) => {
      const paymentHash = typeof req.body?.paymentHash === 'string' ? req.body.paymentHash : '';
      if (!/^[0-9a-fA-F]{64}$/.test(paymentHash)) {
        res.status(400).json({ error: 'invalid_input', message: 'paymentHash must be 64 hex chars' });
        return;
      }
      try {
        res.json(payMock(paymentHash));
      } catch (err) {
        res.status(404).json({
          error: 'mock_invoice_error',
          message: err instanceof Error ? err.message : 'Mock invoice error',
        });
      }
    });
  }

  // Serve built Web UI (packages/web/dist) when present.
  const webDistCandidates = [
    path.resolve(process.cwd(), 'packages/web/dist'),
    path.resolve(__dirname, '../../web/dist'),
  ];
  for (const dir of webDistCandidates) {
    if (fs.existsSync(path.join(dir, 'index.html'))) {
      app.use(express.static(dir));
      app.get('/', (_req, res) => res.sendFile(path.join(dir, 'index.html')));
      break;
    }
  }

  app.use((req: Request, res: Response) => {
    res.status(404).json({ error: 'not_found', path: `${req.method} ${req.path}` });
  });

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    res.status(500).json({
      error: 'internal_error',
      message: err instanceof Error ? err.message : 'Internal server error',
    });
  });

  return {
    app,
    config,
    db,
    assetRegistry,
    orderBook,
    coordinator,
    watcher,
    l402GateDeps,
    bitcoin,
    attachWs: (server: HttpServer) => {
      const hub = createWsHub({
        server,
        watcher,
        orderBook,
        coordinator,
        rootKeyHex: config.l402RootKeyHex,
        replayStore,
        getSwapMode: () => coordinator.getMode(),
      });
      wsHubRef = hub;
      return hub;
    },
    close: () => {
      watcher.stop();
      db.close();
    },
  };
}
