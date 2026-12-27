export class RlnApiError extends Error {
  readonly status?: number;
  readonly code?: number;
  readonly nameFromApi?: string;
  readonly endpoint: string;
  /** True when the node refuses Lightning operations because it runs on Mainnet. */
  readonly lightningUnsupportedOnMainnet: boolean;

  constructor(
    endpoint: string,
    message: string,
    opts?: {
      status?: number;
      code?: number;
      nameFromApi?: string;
      lightningUnsupportedOnMainnet?: boolean;
    },
  ) {
    super(message);
    this.name = 'RlnApiError';
    this.endpoint = endpoint;
    this.status = opts?.status;
    this.code = opts?.code;
    this.nameFromApi = opts?.nameFromApi;
    this.lightningUnsupportedOnMainnet = opts?.lightningUnsupportedOnMainnet ?? false;
  }
}

export interface RlnNodeInfo {
  pubkey: string;
  num_channels: number;
  num_usable_channels: number;
  local_balance_sat?: number;
  num_peers?: number;
  [key: string]: unknown;
}

export interface RlnNetworkInfo {
  network: string;
  height: number;
}

export interface RlnCreateLnInvoiceParams {
  amtMsat?: number;
  expirySec: number;
  description?: string;
  assetId?: string;
  assetAmount?: number;
}

export interface RlnDecodedLnInvoice {
  amt_msat?: number | null;
  expiry_sec: number;
  timestamp: number;
  asset_id?: string | null;
  asset_amount?: number | null;
  description?: string | null;
  description_hash?: string | null;
  payee_pubkey?: string;
  payment_hash: string;
  payment_secret?: string;
  min_final_cltv_expiry_delta?: number;
  network: string;
}

export interface RlnDecodedRgbInvoice {
  recipient_id: string;
  proxy_recipient_id?: string | null;
  recipient_type: string;
  asset_schema?: string | null;
  asset_id?: string | null;
  assignment?: unknown;
  expiration_timestamp?: number | null;
  network: string;
  transport_endpoints: string[];
  unknown_query_params?: Record<string, string>;
}

export interface RlnBtcBalance {
  vanilla: { settled: number; future: number; spendable: number };
  colored: { settled: number; future: number; spendable: number };
}

export interface RlnAssetBalance {
  settled: number;
  future: number;
  spendable: number;
  offchain_outbound: number;
  offchain_inbound: number;
}

export interface RlnAssetMetadata {
  asset_schema: string;
  initial_supply: number | string;
  max_supply: number | string;
  known_circulating_supply: number | string;
  timestamp: number;
  name: string;
  precision: number;
  ticker?: string | null;
  details?: string | null;
  [key: string]: unknown;
}

export interface RlnListAssetsResponse {
  nia?: Array<Record<string, unknown>> | null;
  uda?: Array<Record<string, unknown>> | null;
  cfa?: Array<Record<string, unknown>> | null;
  ifa?: Array<Record<string, unknown>> | null;
  bfa?: Array<Record<string, unknown>> | null;
  [key: string]: unknown;
}

/**
 * MakerInitRequest / TakerRequest semantics (verified in RLN routes.rs & swap.rs):
 * - `from_asset` / `to_asset` are from the TAKER's perspective:
 *   `from` is what the taker sends (maker receives), `to` is what the taker receives (maker sends).
 * - `null` asset means BTC, and BTC quantities are in **msat** (millisatoshis).
 * - RGB asset quantities are in raw asset base units (e.g. 6 decimals for USDT).
 */
export interface RlnMakerInitParams {
  qtyFrom: number;
  qtyTo: number;
  fromAsset?: string | null;
  toAsset?: string | null;
  timeoutSec: number;
}

export interface RlnMakerInitResponse {
  payment_hash: string;
  payment_secret: string;
  swapstring: string;
}

export interface RlnMakerExecuteParams {
  swapstring: string;
  paymentSecret: string;
  takerPubkey: string;
}

export interface RlnDecodedSwapstring {
  qty_from: number;
  qty_to: number;
  from_asset: string | null;
  to_asset: string | null;
  expiry: number;
  payment_hash: string;
}

export type RlnSwapStatus = 'Waiting' | 'Pending' | 'Succeeded' | 'Expired' | 'Failed' | string;

export interface RlnSwap {
  qty_from: number;
  qty_to: number;
  from_asset: string | null;
  to_asset: string | null;
  payment_hash: string;
  status: RlnSwapStatus;
  requested_at: number;
  initiated_at?: number | null;
  expires_at: number;
  completed_at?: number | null;
}

export interface RlnListSwapsResponse {
  maker: RlnSwap[];
  taker: RlnSwap[];
}

export interface RlnCreateRgbInvoiceParams {
  assetId?: string | null;
  /** Raw asset base units (integer). Omit for Any assignment. */
  amount?: number | null;
  expirationTimestamp?: number;
  minConfirmations?: number;
  witness?: boolean;
  transportEndpoints?: string[];
}

export interface RlnRgbInvoiceResponse {
  recipient_id: string;
  invoice: string;
  batch_transfer_idx: number;
  expiration_timestamp: number;
}

export interface RlnSendRgbRecipient {
  recipientId: string;
  amount: number;
  transportEndpoints?: string[];
}

export interface RlnSendRgbParams {
  /** Map of RGB asset_id -> recipients. */
  recipientMap: Record<string, RlnSendRgbRecipient[]>;
  feeRate?: number;
  minConfirmations?: number;
  expirationTimestamp?: number;
  donation?: boolean;
}

export interface RlnSendRgbResponse {
  txid: string;
  batch_transfer_idx: number;
}

export interface RlnRefreshTransfersParams {
  assetId?: string;
  filter?: Array<{ status: string; incoming: boolean }>;
  skipSync?: boolean;
}

export interface RlnRefreshTransfersResponse {
  transfers: Record<
    string,
    {
      updated_status?: string | null;
      failure?: unknown;
    }
  >;
}

export interface RlnCreateUtxosParams {
  num?: number | null;
  size?: number | null;
  feeRate?: number;
  upTo?: boolean;
  skipSync?: boolean;
}

export interface RlnClientInterface {
  getNodeInfo(): Promise<RlnNodeInfo>;
  getNetworkInfo(): Promise<RlnNetworkInfo>;
  createLnInvoice(params: RlnCreateLnInvoiceParams): Promise<{ invoice: string }>;
  decodeLnInvoice(invoice: string): Promise<RlnDecodedLnInvoice>;
  decodeRgbInvoice(invoice: string): Promise<RlnDecodedRgbInvoice>;
  listAssets(filterAssetSchemas?: string[]): Promise<RlnListAssetsResponse>;
  getBtcBalance?(skipSync?: boolean): Promise<RlnBtcBalance>;
  getAssetBalance?(assetId: string): Promise<RlnAssetBalance>;
  getAssetMetadata?(assetId: string): Promise<RlnAssetMetadata>;
  createRgbInvoice?(params: RlnCreateRgbInvoiceParams): Promise<RlnRgbInvoiceResponse>;
  sendRgb?(params: RlnSendRgbParams): Promise<RlnSendRgbResponse>;
  refreshTransfers?(params?: RlnRefreshTransfersParams): Promise<RlnRefreshTransfersResponse>;
  createUtxos?(params?: RlnCreateUtxosParams): Promise<Record<string, never>>;
  makerInit?(params: RlnMakerInitParams): Promise<RlnMakerInitResponse>;
  makerExecute?(params: RlnMakerExecuteParams): Promise<Record<string, never>>;
  taker?(swapstring: string): Promise<Record<string, never>>;
  decodeSwapString?(swapstring: string): Promise<RlnDecodedSwapstring>;
  getSwap?(paymentHash: string, taker?: boolean): Promise<RlnSwap | null>;
  listSwaps?(): Promise<RlnListSwapsResponse>;
  listChannels?(): Promise<Array<Record<string, unknown>>>;
  probeLightningSupport?(): Promise<{ supported: boolean; reason?: string }>;
}

export interface RlnClientOptions {
  apiUrl: string;
  apiKey?: string;
  timeoutMs?: number;
}

function isHex64(s: string): boolean {
  return /^[0-9a-f]{64}$/i.test(s);
}

/**
 * Pure offline parser for RLN swapstrings:
 * `qty_from/from_asset/qty_to/to_asset/expiry/payment_hash`
 * where BTC is represented as the literal string `btc` and its qty in msat.
 */
export function decodeSwapStringLocal(swapstring: string): RlnDecodedSwapstring {
  const parts = swapstring.trim().split('/');
  if (parts.length !== 6) {
    throw new Error('Invalid swapstring: expected 6 slash-separated fields');
  }
  const [rawQtyFrom, rawFromAsset, rawQtyTo, rawToAsset, rawExpiry, paymentHash] = parts;
  if (!/^\d+$/.test(rawQtyFrom) || !/^\d+$/.test(rawQtyTo) || !/^\d+$/.test(rawExpiry)) {
    throw new Error('Invalid swapstring: quantities and expiry must be unsigned integers');
  }
  if (!isHex64(paymentHash)) {
    throw new Error('Invalid swapstring: payment_hash must be 32-byte hex');
  }
  const qtyFrom = Number(rawQtyFrom);
  const qtyTo = Number(rawQtyTo);
  const expiry = Number(rawExpiry);
  if (![qtyFrom, qtyTo, expiry].every((n) => Number.isSafeInteger(n))) {
    throw new Error('Invalid swapstring: numeric values exceed safe integer range');
  }
  const parseAsset = (a: string): string | null => {
    if (a.toLowerCase() === 'btc') return null;
    if (!a.startsWith('rgb:')) throw new Error(`Invalid swapstring asset identifier: ${a}`);
    return a;
  };
  const fromAsset = parseAsset(rawFromAsset);
  const toAsset = parseAsset(rawToAsset);
  if (fromAsset === toAsset) {
    throw new Error('Invalid swapstring: cannot swap identical assets');
  }
  return {
    qty_from: qtyFrom,
    qty_to: qtyTo,
    from_asset: fromAsset,
    to_asset: toAsset,
    expiry,
    payment_hash: paymentHash.toLowerCase(),
  };
}

export class RlnClient implements RlnClientInterface {
  private readonly apiUrl: string;
  private readonly apiKey?: string;
  private readonly timeoutMs: number;

  constructor(opts: RlnClientOptions) {
    if (!opts.apiUrl) {
      throw new Error('RLN_API_URL must not be empty');
    }
    this.apiUrl = opts.apiUrl.replace(/\/+$/, '');
    this.apiKey = opts.apiKey || undefined;
    this.timeoutMs = opts.timeoutMs ?? 10_000;
  }

  get baseUrl(): string {
    return this.apiUrl;
  }

  private buildHeaders(includeJsonBody: boolean): Record<string, string> {
    const headers: Record<string, string> = {};
    if (includeJsonBody) {
      headers['Content-Type'] = 'application/json';
    }
    if (this.apiKey) {
      headers.Authorization = `Bearer ${this.apiKey}`;
    }
    return headers;
  }

  private async request<T>(method: 'GET' | 'POST', endpoint: string, body?: unknown): Promise<T> {
    let res: Response;
    try {
      res = await fetch(`${this.apiUrl}${endpoint}`, {
        method,
        headers: this.buildHeaders(body !== undefined),
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (err) {
      throw new RlnApiError(
        endpoint,
        `RLN ${endpoint} network error: ${err instanceof Error ? err.message : 'unreachable'}`,
      );
    }

    const text = await res.text();
    let parsed: unknown;
    try {
      parsed = text ? JSON.parse(text) : undefined;
    } catch {
      parsed = undefined;
    }

    if (!res.ok) {
      const apiErr =
        parsed && typeof parsed === 'object'
          ? (parsed as { error?: unknown; code?: unknown; name?: unknown; message?: unknown })
          : undefined;
      const errName = typeof apiErr?.name === 'string' ? apiErr.name : undefined;
      const errCode = typeof apiErr?.code === 'number' ? apiErr.code : undefined;
      const rawMsg =
        typeof apiErr?.error === 'string'
          ? apiErr.error
          : typeof apiErr?.message === 'string'
            ? apiErr.message
            : text || `RLN ${endpoint} returned HTTP ${res.status}`;

      const lower = rawMsg.toLowerCase();
      const isMainnetLnUnsupported =
        errName === 'LightningUnsupportedOnMainnet' ||
        rawMsg.includes('LightningUnsupportedOnMainnet') ||
        lower.includes('only on-chain methods') ||
        ((res.status === 403 || res.status === 400) &&
          lower.includes('lightning') &&
          lower.includes('mainnet')) ||
        ((res.status === 403 || res.status === 400) && lower.includes('network does not support'));

      const message = isMainnetLnUnsupported
        ? `RLN LightningUnsupportedOnMainnet (${endpoint}): RLN on Mainnet supports on-chain RGB only (${rawMsg}).`
        : `RLN ${endpoint} HTTP ${res.status}: ${rawMsg}`;

      throw new RlnApiError(endpoint, message, {
        status: res.status,
        code: errCode,
        nameFromApi: errName,
        lightningUnsupportedOnMainnet: isMainnetLnUnsupported,
      });
    }

    // Some RLN endpoints (/createutxos, /makerexecute, /taker) return `{}` or empty body.
    if (parsed === undefined) {
      if (method === 'POST' && text.trim() === '') {
        return {} as T;
      }
      throw new RlnApiError(endpoint, `RLN ${endpoint} returned non-JSON response`, {
        status: res.status,
      });
    }

    return parsed as T;
  }

  getNodeInfo(): Promise<RlnNodeInfo> {
    return this.request<RlnNodeInfo>('GET', '/nodeinfo');
  }

  getNetworkInfo(): Promise<RlnNetworkInfo> {
    return this.request<RlnNetworkInfo>('GET', '/networkinfo');
  }

  createLnInvoice(params: RlnCreateLnInvoiceParams): Promise<{ invoice: string }> {
    return this.request<{ invoice: string }>('POST', '/lninvoice', {
      ...(params.amtMsat !== undefined ? { amt_msat: params.amtMsat } : {}),
      expiry_sec: params.expirySec,
      ...(params.description ? { description: params.description } : {}),
      ...(params.assetId ? { asset_id: params.assetId } : {}),
      ...(params.assetAmount !== undefined ? { asset_amount: params.assetAmount } : {}),
    });
  }

  decodeLnInvoice(invoice: string): Promise<RlnDecodedLnInvoice> {
    return this.request<RlnDecodedLnInvoice>('POST', '/decodelninvoice', { invoice });
  }

  decodeRgbInvoice(invoice: string): Promise<RlnDecodedRgbInvoice> {
    return this.request<RlnDecodedRgbInvoice>('POST', '/decodergbinvoice', { invoice });
  }

  listAssets(filterAssetSchemas?: string[]): Promise<RlnListAssetsResponse> {
    return this.request<RlnListAssetsResponse>('POST', '/listassets', {
      filter_asset_schemas: filterAssetSchemas ?? ['Nia', 'Uda', 'Cfa', 'Ifa'],
    });
  }

  getBtcBalance(skipSync = true): Promise<RlnBtcBalance> {
    return this.request<RlnBtcBalance>('POST', '/btcbalance', { skip_sync: skipSync });
  }

  getAssetBalance(assetId: string): Promise<RlnAssetBalance> {
    return this.request<RlnAssetBalance>('POST', '/assetbalance', { asset_id: assetId });
  }

  getAssetMetadata(assetId: string): Promise<RlnAssetMetadata> {
    return this.request<RlnAssetMetadata>('POST', '/assetmetadata', { asset_id: assetId });
  }

  createRgbInvoice(params: RlnCreateRgbInvoiceParams): Promise<RlnRgbInvoiceResponse> {
    const nowSec = Math.floor(Date.now() / 1000);
    return this.request<RlnRgbInvoiceResponse>('POST', '/rgbinvoice', {
      asset_id: params.assetId ?? null,
      assignment:
        params.amount !== undefined && params.amount !== null
          ? { type: 'Fungible', value: params.amount }
          : null,
      expiration_timestamp: params.expirationTimestamp ?? nowSec + 3600,
      min_confirmations: params.minConfirmations ?? 1,
      witness: params.witness ?? false,
      transport_endpoints: params.transportEndpoints ?? ['rpc://127.0.0.1:3000/json-rpc'],
    });
  }

  sendRgb(params: RlnSendRgbParams): Promise<RlnSendRgbResponse> {
    const recipientMap: Record<string, unknown[]> = {};
    for (const [assetId, recipients] of Object.entries(params.recipientMap)) {
      recipientMap[assetId] = recipients.map((r) => ({
        recipient_id: r.recipientId,
        assignment: { type: 'Fungible', value: r.amount },
        transport_endpoints: r.transportEndpoints ?? ['rpc://127.0.0.1:3000/json-rpc'],
      }));
    }
    return this.request<RlnSendRgbResponse>('POST', '/sendrgb', {
      donation: params.donation ?? false,
      fee_rate: params.feeRate ?? 2,
      min_confirmations: params.minConfirmations ?? 1,
      expiration_timestamp:
        params.expirationTimestamp ?? Math.floor(Date.now() / 1000) + 3600,
      recipient_map: recipientMap,
    });
  }

  refreshTransfers(params: RlnRefreshTransfersParams = {}): Promise<RlnRefreshTransfersResponse> {
    return this.request<RlnRefreshTransfersResponse>('POST', '/refreshtransfers', {
      ...(params.assetId ? { asset_id: params.assetId } : {}),
      filter: params.filter ?? [],
      skip_sync: params.skipSync ?? false,
    });
  }

  createUtxos(params: RlnCreateUtxosParams = {}): Promise<Record<string, never>> {
    return this.request<Record<string, never>>('POST', '/createutxos', {
      up_to: params.upTo ?? false,
      ...(params.num !== undefined ? { num: params.num } : { num: null }),
      ...(params.size !== undefined ? { size: params.size } : { size: null }),
      fee_rate: params.feeRate ?? 2,
      skip_sync: params.skipSync ?? false,
    });
  }

  makerInit(params: RlnMakerInitParams): Promise<RlnMakerInitResponse> {
    return this.request<RlnMakerInitResponse>('POST', '/makerinit', {
      qty_from: params.qtyFrom,
      qty_to: params.qtyTo,
      from_asset: params.fromAsset ?? null,
      to_asset: params.toAsset ?? null,
      timeout_sec: params.timeoutSec,
    });
  }

  makerExecute(params: RlnMakerExecuteParams): Promise<Record<string, never>> {
    return this.request<Record<string, never>>('POST', '/makerexecute', {
      swapstring: params.swapstring,
      payment_secret: params.paymentSecret,
      taker_pubkey: params.takerPubkey,
    });
  }

  taker(swapstring: string): Promise<Record<string, never>> {
    return this.request<Record<string, never>>('POST', '/taker', { swapstring });
  }

  decodeSwapString(swapstring: string): Promise<RlnDecodedSwapstring> {
    return this.request<RlnDecodedSwapstring>('POST', '/decodeswapstring', { swapstring });
  }

  async getSwap(paymentHash: string, taker = false): Promise<RlnSwap | null> {
    const res = await this.request<{ swap?: RlnSwap | null }>('POST', '/getswap', {
      payment_hash: paymentHash,
      taker,
    });
    return res.swap ?? null;
  }

  async listSwaps(): Promise<RlnListSwapsResponse> {
    const res = await this.request<{ maker?: RlnSwap[]; taker?: RlnSwap[] }>('GET', '/listswaps');
    return {
      maker: Array.isArray(res.maker) ? res.maker : [],
      taker: Array.isArray(res.taker) ? res.taker : [],
    };
  }

  async listChannels(): Promise<Array<Record<string, unknown>>> {
    const res = await this.request<{ channels?: Array<Record<string, unknown>> }>(
      'GET',
      '/listchannels',
    );
    return Array.isArray(res.channels) ? res.channels : [];
  }

  /**
   * Non-custodial capability probe: attempts to create a tiny self-expiring LN invoice
   * on this RLN instance. Never pays anything. Catches `LightningUnsupportedOnMainnet`
   * (or mainnet LN policy rejections) and reports `supported: false`.
   */
  async probeLightningSupport(): Promise<{ supported: boolean; reason?: string }> {
    try {
      const net = await this.getNetworkInfo();
      const inv = await this.createLnInvoice({
        amtMsat: 1000,
        expirySec: 60,
        description: 'bex-readiness-probe',
      });
      if (inv && typeof inv.invoice === 'string' && inv.invoice.length > 0) {
        return { supported: true };
      }
      // If node returns 200 on mainnet with a dummy invoice without network check, verify network.
      if (net.network.toLowerCase() === 'mainnet') {
        return { supported: true };
      }
      return { supported: false, reason: 'Unexpected empty invoice from RLN' };
    } catch (err) {
      if (err instanceof RlnApiError) {
        if (err.lightningUnsupportedOnMainnet) {
          return { supported: false, reason: 'LightningUnsupportedOnMainnet' };
        }
        return { supported: false, reason: err.message };
      }
      return { supported: false, reason: err instanceof Error ? err.message : 'unknown error' };
    }
  }
}
