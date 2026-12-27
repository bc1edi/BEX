import { describe, it, expect, vi, afterEach } from 'vitest';
import { RlnClient, RlnApiError, decodeSwapStringLocal } from '../packages/btc-clients/rlnClient';
import { PINNED_MAINNET_USDT_ASSET_ID } from '../packages/core/assetRegistry';

afterEach(() => {
  vi.restoreAllMocks();
});

function mockFetchOnce(status: number, body: unknown) {
  const spy = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => {
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json' },
    });
  });
  vi.stubGlobal('fetch', spy);
  return spy;
}

describe('RlnClient — swap & RGB endpoint serialization', () => {
  const client = new RlnClient({ apiUrl: 'http://127.0.0.1:3011/', apiKey: 'secret-token' });

  it('serializes makerInit with taker-perspective asset fields and null for BTC', async () => {
    const spy = mockFetchOnce(200, {
      payment_hash: 'a'.repeat(64),
      payment_secret: 'b'.repeat(64),
      swapstring: 'x',
    });
    const res = await client.makerInit({
      qtyFrom: 100_000_000,
      qtyTo: 95_000_000,
      fromAsset: null,
      toAsset: PINNED_MAINNET_USDT_ASSET_ID,
      timeoutSec: 3600,
    });
    expect(res.payment_hash).toBe('a'.repeat(64));
    const [url, init] = spy.mock.calls[0];
    expect(url).toBe('http://127.0.0.1:3011/makerinit');
    expect(init?.method).toBe('POST');
    expect((init?.headers as Record<string, string>).Authorization).toBe('Bearer secret-token');
    expect(JSON.parse(init?.body as string)).toEqual({
      qty_from: 100_000_000,
      qty_to: 95_000_000,
      from_asset: null,
      to_asset: PINNED_MAINNET_USDT_ASSET_ID,
      timeout_sec: 3600,
    });
  });

  it('serializes makerExecute, taker and decodeSwapString correctly', async () => {
    let spy = mockFetchOnce(200, {});
    await client.makerExecute({ swapstring: 'ss', paymentSecret: 'sec', takerPubkey: 'pk' });
    expect(spy.mock.calls[0][0]).toBe('http://127.0.0.1:3011/makerexecute');
    expect(JSON.parse(spy.mock.calls[0][1]?.body as string)).toEqual({
      swapstring: 'ss',
      payment_secret: 'sec',
      taker_pubkey: 'pk',
    });

    spy = mockFetchOnce(200, {});
    await client.taker('ss');
    expect(spy.mock.calls[0][0]).toBe('http://127.0.0.1:3011/taker');
    expect(JSON.parse(spy.mock.calls[0][1]?.body as string)).toEqual({ swapstring: 'ss' });

    spy = mockFetchOnce(200, {
      qty_from: 1,
      qty_to: 2,
      from_asset: null,
      to_asset: PINNED_MAINNET_USDT_ASSET_ID,
      expiry: 123,
      payment_hash: 'c'.repeat(64),
    });
    const dec = await client.decodeSwapString('ss');
    expect(dec.qty_from).toBe(1);
    expect(spy.mock.calls[0][0]).toBe('http://127.0.0.1:3011/decodeswapstring');
  });

  it('serializes getSwap, listSwaps (GET) and RGB helper methods', async () => {
    let spy = mockFetchOnce(200, {
      swap: { payment_hash: 'd'.repeat(64), status: 'Waiting' },
    });
    const sw = await client.getSwap('d'.repeat(64), true);
    expect(sw?.status).toBe('Waiting');
    expect(JSON.parse(spy.mock.calls[0][1]?.body as string)).toEqual({
      payment_hash: 'd'.repeat(64),
      taker: true,
    });

    spy = mockFetchOnce(200, { maker: [], taker: [] });
    const lists = await client.listSwaps();
    expect(spy.mock.calls[0][0]).toBe('http://127.0.0.1:3011/listswaps');
    expect(spy.mock.calls[0][1]?.method).toBe('GET');
    expect(lists).toEqual({ maker: [], taker: [] });

    spy = mockFetchOnce(200, {
      recipient_id: 'utxob:abc',
      invoice: 'rgb:...',
      batch_transfer_idx: 0,
      expiration_timestamp: 123,
    });
    await client.createRgbInvoice({ assetId: PINNED_MAINNET_USDT_ASSET_ID, amount: 500 });
    const invBody = JSON.parse(spy.mock.calls[0][1]?.body as string);
    expect(spy.mock.calls[0][0]).toBe('http://127.0.0.1:3011/rgbinvoice');
    expect(invBody.assignment).toEqual({ type: 'Fungible', value: 500 });
    expect(invBody.asset_id).toBe(PINNED_MAINNET_USDT_ASSET_ID);

    spy = mockFetchOnce(200, { settled: 10, future: 10, spendable: 5, offchain_outbound: 0, offchain_inbound: 0 });
    const bal = await client.getAssetBalance(PINNED_MAINNET_USDT_ASSET_ID);
    expect(bal.spendable).toBe(5);
    expect(spy.mock.calls[0][0]).toBe('http://127.0.0.1:3011/assetbalance');

    spy = mockFetchOnce(200, { transfers: {} });
    await client.refreshTransfers({ assetId: PINNED_MAINNET_USDT_ASSET_ID });
    expect(spy.mock.calls[0][0]).toBe('http://127.0.0.1:3011/refreshtransfers');

    spy = mockFetchOnce(200, {});
    await client.createUtxos({ num: 5, size: 100_000, feeRate: 3 });
    expect(spy.mock.calls[0][0]).toBe('http://127.0.0.1:3011/createutxos');
    expect(JSON.parse(spy.mock.calls[0][1]?.body as string)).toMatchObject({
      num: 5,
      size: 100000,
      fee_rate: 3,
    });

    spy = mockFetchOnce(200, { txid: 'e'.repeat(64), batch_transfer_idx: 1 });
    const sent = await client.sendRgb({
      recipientMap: { [PINNED_MAINNET_USDT_ASSET_ID]: [{ recipientId: 'utxob:xyz', amount: 100 }] },
    });
    expect(sent.txid).toBe('e'.repeat(64));
    expect(spy.mock.calls[0][0]).toBe('http://127.0.0.1:3011/sendrgb');
  });
});

describe('RlnClient — LightningUnsupportedOnMainnet handling & local decode', () => {
  it('detects 403 name=LightningUnsupportedOnMainnet and flags the error', async () => {
    mockFetchOnce(403, { name: 'LightningUnsupportedOnMainnet', error: 'Lightning is only supported on test networks' });
    const c = new RlnClient({ apiUrl: 'http://127.0.0.1:3012' });
    try {
      await c.createLnInvoice({ amtMsat: 10_000, expirySec: 60 });
      expect.unreachable('Should have thrown');
    } catch (err) {
      expect(err).toBeInstanceOf(RlnApiError);
      const e = err as RlnApiError;
      expect(e.lightningUnsupportedOnMainnet).toBe(true);
      expect(e.message).toContain('LightningUnsupportedOnMainnet');
    }
  });

  it('detects textual "only on-chain methods" / mainnet policy rejections on HTTP 400 or 403', async () => {
    mockFetchOnce(400, { name: 'UnsupportedNetwork', error: 'Lightning operations are available only on-chain methods on mainnet' });
    const c = new RlnClient({ apiUrl: 'http://127.0.0.1:3012' });
    const probe = await c.probeLightningSupport();
    expect(probe.supported).toBe(false);
    expect(probe.reason).toBe('LightningUnsupportedOnMainnet');
  });

  it('parses valid local swapstrings and rejects malformed ones', () => {
    const h = '9'.repeat(64);
    const dec = decodeSwapStringLocal(`1000000/${PINNED_MAINNET_USDT_ASSET_ID}/50000/btc/1700000000/${h}`);
    expect(dec.from_asset).toBe(PINNED_MAINNET_USDT_ASSET_ID);
    expect(dec.to_asset).toBeNull();
    expect(() => decodeSwapStringLocal('bad')).toThrow();
    expect(() => decodeSwapStringLocal(`10/btc/20/btc/1700000000/${h}`)).toThrow();
    expect(() => decodeSwapStringLocal(`10/btc/20/rgb:abc/1700000000/zz`)).toThrow();
  });
});
