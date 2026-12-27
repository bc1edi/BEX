import { describe, it, expect, afterEach } from 'vitest';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';
import { createApp, type BuiltApp } from '../packages/server/app';
import { loadConfig } from '../packages/server/config';
import { Database } from '../packages/server/db';
import { PINNED_MAINNET_USDT_ASSET_ID } from '../packages/core/assetRegistry';

interface TestContext {
  built: BuiltApp;
  server: http.Server;
  baseUrl: string;
  tmpDir: string;
  wsHub?: { close: () => void };
}

const contexts: TestContext[] = [];

async function startTestServer(extraEnv: Record<string, string> = {}, sharedDb?: Database) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bex-test-'));
  const dbPath = path.join(tmpDir, 'bex.sqlite');
  const config = loadConfig({
    HOST: '127.0.0.1',
    PORT: '0',
    SWAP_MODE: 'mock',
    L402_BACKEND: 'mock',
    L402_ROOT_KEY: '11'.repeat(32),
    RATE_LIMIT_RPM: '1000',
    BITCOIN_RPC_URL: 'http://127.0.0.1:1', // unreachable so health is deterministic 'degraded' or stubbed below
    SQLITE_PATH: dbPath,
    ...extraEnv,
  });

  const fakeBitcoin = {
    getBlockchainInfo: async () => ({
      chain: 'main',
      blocks: 981_875,
      headers: 981_875,
      bestblockhash: '0'.repeat(64),
      verificationprogress: 1,
      initialblockdownload: false,
      pruned: false,
      size_on_disk: 1,
    }),
  } as any;

  const db = sharedDb ?? new Database(config.sqlitePath);
  const built = createApp({
    config,
    db,
    bitcoin: fakeBitcoin,
    mempool: {
      getRecommendedFees: async () => ({ fastestFee: 2, halfHourFee: 2, hourFee: 1, economyFee: 1, minimumFee: 1 }),
    } as any,
  });

  const server = http.createServer(built.app);
  const wsHub = built.attachWs(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  const ctx: TestContext = { built, server, baseUrl: `http://127.0.0.1:${port}`, tmpDir, wsHub };
  contexts.push(ctx);
  return ctx;
}

afterEach(async () => {
  while (contexts.length > 0) {
    const ctx = contexts.pop()!;
    ctx.wsHub?.close();
    await new Promise<void>((resolve) => ctx.server.close(() => resolve()));
    ctx.built.db.close();
    fs.rmSync(ctx.tmpDir, { recursive: true, force: true });
  }
});

async function unlockViaMock(baseUrl: string, method: string, pathUrl: string, body?: unknown, opts?: { keepAuthForReuse?: boolean }) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  const first = await fetch(`${baseUrl}${pathUrl}`, {
    method,
    headers,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  expect(first.status).toBe(402);
  const challenge = await first.json();
  const authHeaderFirst = first.headers.get('www-authenticate');
  expect(authHeaderFirst).toMatch(/^L402 macaroon="/);

  const payRes = await fetch(`${baseUrl}/dev/mock-pay`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ paymentHash: challenge.paymentHash }),
  });
  expect(payRes.status).toBe(200);
  const { preimage } = (await payRes.json()) as { preimage: string };
  const macaroon = challenge.macaroon;

  const res = await fetch(`${baseUrl}${pathUrl}`, {
    method,
    headers: { ...headers, Authorization: `L402 ${macaroon}:${preimage}` },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  return { res, macaroon, preimage };
}

describe('BEX API — L402 paywall policy, SQLite and anti-replay', () => {
  it('serves GET /api/health and GET /api/mainnet-status publicly without macaroon (200)', async () => {
    const { baseUrl } = await startTestServer();

    const health = await fetch(`${baseUrl}/api/health`);
    expect(health.status).toBe(200);
    const healthBody = await health.json();
    expect(healthBody.service).toBe('bex-api');
    expect(healthBody.bitcoind.blocks).toBe(981_875);

    const status = await fetch(`${baseUrl}/api/mainnet-status`);
    expect(status.status).toBe(200);
    const statusBody = await status.json();
    expect(statusBody.state).toBe('MONITORING');
    expect(statusBody.pinnedAsset.assetId).toBe(PINNED_MAINNET_USDT_ASSET_ID);
  });

  it('returns 402 with WWW-Authenticate: L402 for EVERY other endpoint without credentials', async () => {
    const { baseUrl } = await startTestServer();

    const cases: Array<[string, string, unknown?]> = [
      ['GET', '/api/assets'],
      ['GET', '/api/orderbook'],
      ['GET', '/api/orderbook/orders'],
      ['POST', '/api/orders', { side: 'buy', priceUsdtPerBtc: 90000, amountSats: 10000 }],
      ['POST', '/api/orderbook/orders', { side: 'buy', priceUsdtPerBtc: 90000, amountSats: 10000 }],
      ['DELETE', '/api/orders/some-id'],
      ['DELETE', '/api/orderbook/orders/some-id'],
      ['POST', '/api/swaps/decode', { swapstring: 'abc' }],
      ['POST', '/api/swaps/quote', { direction: 'btc_to_usdt', amountSats: 10000 }],
      ['POST', '/api/swaps/accept', { quoteId: '1234567890abcdef' }],
      ['GET', '/api/swaps'],
      ['GET', '/api/swaps/' + 'a'.repeat(64)],
      ['GET', '/api/unknown-endpoint'],
    ];

    for (const [method, pathUrl, body] of cases) {
      const res = await fetch(`${baseUrl}${pathUrl}`, {
        method,
        headers: { 'Content-Type': 'application/json' },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      expect(res.status, `${method} ${pathUrl} should be 402`).toBe(402);
      expect(res.headers.get('www-authenticate')).toMatch(/^L402 macaroon="/);
      const json = await res.json();
      expect(json.protocol).toBe('L402');
      expect(typeof json.macaroon).toBe('string');
      expect(typeof json.invoice).toBe('string');
      expect(typeof json.paymentHash).toBe('string');
      expect(json.amountSats).toBeGreaterThan(0);
    }
  });

  it('applies pricing tiers (5 read, 10 decode, 25 write, 50 swap)', async () => {
    const { baseUrl } = await startTestServer();
    const read = await fetch(`${baseUrl}/api/assets`);
    expect((await read.json()).amountSats).toBe(5);
    const dec = await fetch(`${baseUrl}/api/swaps/decode`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    expect((await dec.json()).amountSats).toBe(10);
    const write = await fetch(`${baseUrl}/api/orders`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    expect((await write.json()).amountSats).toBe(25);
    const swap = await fetch(`${baseUrl}/api/swaps/quote`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    expect((await swap.json()).amountSats).toBe(50);
  });

  it('unlocks with valid macaroon+preimage after mock payment and enforces anti-replay', async () => {
    const { baseUrl } = await startTestServer();

    // Orderbook write -> pay -> 200/201.
    const placed = await unlockViaMock(baseUrl, 'POST', '/api/orders', {
      side: 'buy',
      priceUsdtPerBtc: '90000',
      amountSats: 100_000,
      owner: 'alice',
    });
    expect(placed.res.status).toBe(201);
    const orderBody = await placed.res.json();
    expect(orderBody.order.side).toBe('buy');

    // Replay the exact same token on POST /api/orders -> 402 token_exhausted.
    const replay = await fetch(`${baseUrl}/api/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `L402 ${placed.macaroon}:${placed.preimage}` },
      body: JSON.stringify({ side: 'buy', priceUsdtPerBtc: '90000', amountSats: 100_000 }),
    });
    expect(replay.status).toBe(402);
    expect((await replay.json()).reason).toBe('token_exhausted');

    // Wrong preimage for a fresh invoice -> 402 invalid_preimage.
    const fresh = await fetch(`${baseUrl}/api/assets`);
    const freshBody = await fresh.json();
    const badPre = await fetch(`${baseUrl}/api/assets`, {
      headers: { Authorization: `L402 ${freshBody.macaroon}:${'0'.repeat(64)}` },
    });
    expect(badPre.status).toBe(402);
    expect((await badPre.json()).reason).toBe('invalid_preimage');

    // DELETE order (L402-protected) -> 200.
    const del = await unlockViaMock(baseUrl, 'DELETE', `/api/orders/${orderBody.order.id}`);
    expect(del.res.status).toBe(200);

    // Decode swapstring with L402: rejects fake USDT contract IDs with 400 even when authenticated.
    const hash = 'a'.repeat(64);
    const expiry = Math.floor(Date.now() / 1000) + 3600;
    const badDecode = await unlockViaMock(baseUrl, 'POST', '/api/swaps/decode', {
      swapstring: `1000/rgb:not-the-pinned-id/50000/btc/${expiry}/${hash}`,
    });
    expect(badDecode.res.status).toBe(400);

    const goodDecode = await unlockViaMock(baseUrl, 'POST', '/api/swaps/decode', {
      swapstring: `1000000/${PINNED_MAINNET_USDT_ASSET_ID}/50000000/btc/${expiry}/${hash}`,
    });
    expect(goodDecode.res.status).toBe(200);
    const goodJson = await goodDecode.res.json();
    expect(goodJson.decoded.direction).toBe('usdt_to_btc');
  });

  it('full RFQ quote -> accept flow behind L402 with mock adapter -> SETTLED and persisted in SQLite', async () => {
    const tmpFile = fs.mkdtempSync(path.join(os.tmpdir(), 'bex-persist-'));
    const sqlitePath = path.join(tmpFile, 'state.sqlite');

    const { baseUrl } = await startTestServer({ SQLITE_PATH: sqlitePath });
    const quoteRes = await unlockViaMock(baseUrl, 'POST', '/api/swaps/quote', {
      direction: 'btc_to_usdt',
      amountSats: 50_000,
    });
    expect(quoteRes.res.status).toBe(200);
    const { quote } = await quoteRes.res.json();

    const acceptRes = await unlockViaMock(baseUrl, 'POST', '/api/swaps/accept', { quoteId: quote.quoteId });
    expect(acceptRes.res.status).toBe(201);
    const { swap } = await acceptRes.res.json();
    expect(swap.state).toBe('SETTLED');

    // Verify on-disk SQLite persistence directly via a separate Database connection.
    const db2 = new Database(sqlitePath);
    const loaded = db2.loadSwaps();
    expect(loaded.length).toBeGreaterThanOrEqual(1);
    expect(loaded.some((s) => s.id === swap.id && s.state === 'SETTLED')).toBe(true);
    db2.close();
    fs.rmSync(tmpFile, { recursive: true, force: true });
  });

  it('disables /dev/mock-pay when L402_BACKEND=lnd and rate-limits using SQLite', async () => {
    const { baseUrl } = await startTestServer({
      L402_BACKEND: 'lnd',
      LND_REST_URL: 'http://127.0.0.1:1',
      LND_INVOICE_MACAROON_HEX: 'abcd',
    });
    const mockPay = await fetch(`${baseUrl}/dev/mock-pay`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ paymentHash: 'a'.repeat(64) }),
    });
    expect(mockPay.status).toBe(404);

    const { baseUrl: base2 } = await startTestServer({ RATE_LIMIT_RPM: '5' });
    let got429 = false;
    for (let i = 0; i < 8; i++) {
      const res = await fetch(`${base2}/api/health`);
      if (res.status === 429) {
        got429 = true;
        expect(Number(res.headers.get('retry-after'))).toBeGreaterThan(0);
        break;
      }
    }
    expect(got429).toBe(true);
  });

  it('WebSocket: mainnet-status is public, orderbook requires L402 token', async () => {
    const ctx = await startTestServer();
    const wsUrl = ctx.baseUrl.replace('http://', 'ws://') + '/ws';
    const messages: any[] = [];

    const ws = new WebSocket(wsUrl);
    ws.on('message', (raw) => messages.push(JSON.parse(raw.toString())));
    await new Promise<void>((resolve) => ws.on('open', resolve));

    await new Promise((r) => setTimeout(r, 150));
    const publicMsg = messages.find((m) => m.type === 'mainnet-status');
    expect(publicMsg).toBeDefined();
    expect(publicMsg.protected).toBe(false);

    // Attempt orderbook without credentials -> payment_required.
    ws.send(JSON.stringify({ action: 'subscribe', channel: 'orderbook' }));
    await new Promise((r) => setTimeout(r, 150));
    expect(messages.some((m) => m.type === 'payment_required' && m.channel === 'orderbook')).toBe(true);

    // Unlock api-read via HTTP mock-pay and use it for WS subscription.
    const first = await fetch(`${ctx.baseUrl}/api/orderbook`);
    const ch = await first.json();
    const pay = await fetch(`${ctx.baseUrl}/dev/mock-pay`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ paymentHash: ch.paymentHash }),
    });
    const { preimage } = await pay.json();

    ws.send(JSON.stringify({ action: 'subscribe', channel: 'orderbook', macaroon: ch.macaroon, preimage }));
    await new Promise((r) => setTimeout(r, 200));
    expect(messages.some((m) => m.type === 'subscribed' && m.channel === 'orderbook')).toBe(true);

    ws.close();
  });
});
