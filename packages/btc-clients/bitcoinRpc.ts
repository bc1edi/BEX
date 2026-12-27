import fs from 'node:fs/promises';

export class BitcoinRpcError extends Error {
  readonly code?: number;
  readonly status?: number;
  readonly method: string;

  constructor(method: string, message: string, opts?: { code?: number; status?: number }) {
    super(message);
    this.name = 'BitcoinRpcError';
    this.method = method;
    this.code = opts?.code;
    this.status = opts?.status;
  }
}

export interface BitcoinRpcClientOptions {
  url: string;
  cookieFile?: string;
  rpcUser?: string;
  rpcPass?: string;
  timeoutMs?: number;
}

export interface BlockchainInfo {
  chain: string;
  blocks: number;
  headers: number;
  bestblockhash: string;
  verificationprogress: number;
  initialblockdownload: boolean;
  pruned: boolean;
  size_on_disk: number;
}

export interface MempoolInfo {
  loaded: boolean;
  size: number;
  bytes: number;
  usage: number;
  total_fee: number;
  maxmempool: number;
  mempoolminfee: number;
  minrelaytxfee: number;
  incrementalrelayfee: number;
  fullrbf: boolean;
}

export interface EstimateSmartFeeResult {
  feerate?: number;
  errors?: string[];
  blocks: number;
}

export interface DecodedScriptPubKey {
  asm: string;
  desc?: string;
  hex: string;
  address?: string;
  type: string;
}

export interface DecodedTxInput {
  coinbase?: string;
  txid?: string;
  vout?: number;
  scriptSig?: { asm: string; hex: string };
  txinwitness?: string[];
  sequence: number;
  prevout?: {
    generated: boolean;
    height: number;
    value: number;
    scriptPubKey: DecodedScriptPubKey;
  };
}

export interface DecodedTxOutput {
  value: number;
  n: number;
  scriptPubKey: DecodedScriptPubKey;
}

export interface DecodedRawTransaction {
  txid: string;
  hash: string;
  size: number;
  vsize: number;
  weight: number;
  version: number;
  locktime: number;
  vin: DecodedTxInput[];
  vout: DecodedTxOutput[];
}

export interface RawTransactionVerbose extends DecodedRawTransaction {
  hex?: string;
  blockhash?: string;
  confirmations?: number;
  time?: number;
  blocktime?: number;
  fee?: number;
}

export interface DecodedPsbt {
  tx: DecodedRawTransaction;
  psbt_version?: number;
  inputs: Array<{
    non_witness_utxo?: DecodedRawTransaction;
    witness_utxo?: {
      amount: number;
      scriptPubKey: DecodedScriptPubKey;
    };
    partial_signatures?: Record<string, string>;
    final_scriptSig?: { asm: string; hex: string };
    final_scriptwitness?: string[];
  }>;
  outputs: unknown[];
  fee?: number;
}

export interface AnalyzedPsbt {
  inputs?: Array<{
    has_utxo: boolean;
    is_final: boolean;
    missing?: {
      pubkeys?: string[];
      signatures?: string[];
      redeemscript?: string;
      witnessscript?: string;
    };
    next?: string;
  }>;
  estimated_vsize?: number;
  estimated_feerate?: number;
  fee?: number;
  next: string;
  error?: string;
}

export interface TestMempoolAcceptResult {
  txid: string;
  wtxid: string;
  'package-error'?: string;
  allowed?: boolean;
  vsize?: number;
  fees?: {
    base: number;
    'effective-feerate': number;
    'effective-includes'?: string[];
  };
  'reject-reason'?: string;
  'reject-details'?: string;
}

export interface SubmitPackageResult {
  package_msg: string;
  'tx-results': Record<
    string,
    {
      txid: string;
      'other-wtxid'?: string;
      vsize?: number;
      fees?: {
        base: number;
        'effective-feerate'?: number;
        'effective-includes'?: string[];
      };
      error?: string;
    }
  >;
  'replaced-transactions'?: string[];
}

export interface BlockHeaderVerbose {
  hash: string;
  confirmations: number;
  height: number;
  version: number;
  versionHex: string;
  merkleroot: string;
  time: number;
  mediantime: number;
  nonce: number;
  bits: string;
  target?: string;
  difficulty: number;
  chainwork: string;
  nTx: number;
  previousblockhash?: string;
  nextblockhash?: string;
}

export interface ValidateAddressResult {
  isvalid: boolean;
  address?: string;
  scriptPubKey?: string;
  isscript?: boolean;
  iswitness?: boolean;
  witness_version?: number;
  witness_program?: string;
  error?: string;
}

export interface MempoolEntry {
  vsize: number;
  weight: number;
  time: number;
  height: number;
  descendantcount: number;
  descendantsize: number;
  ancestorcount: number;
  ancestorsize: number;
  wtxid: string;
  fees: {
    base: number;
    modified: number;
    ancestor: number;
    descendant: number;
    chunk?: number;
  };
  depends: string[];
  spentby: string[];
  'bip125-replaceable': boolean;
  unbroadcast: boolean;
}

export interface TxOutResult {
  bestblock: string;
  confirmations: number;
  value: number;
  scriptPubKey: DecodedScriptPubKey;
  coinbase: boolean;
}

export interface BitcoinNodeInterface {
  getBlockchainInfo(): Promise<BlockchainInfo>;
  getMempoolInfo(): Promise<MempoolInfo>;
  estimateSmartFee(
    confTarget: number,
    estimateMode?: 'unset' | 'economical' | 'conservative',
  ): Promise<EstimateSmartFeeResult>;
  decodeRawTransaction(hexString: string): Promise<DecodedRawTransaction>;
  decodePsbt(psbtBase64: string): Promise<DecodedPsbt>;
  analyzePsbt(psbtBase64: string): Promise<AnalyzedPsbt>;
  testMempoolAccept(rawtxs: string[], maxfeerate?: number): Promise<TestMempoolAcceptResult[]>;
  sendRawTransaction(hexString: string, maxfeerate?: number): Promise<string>;
  submitPackage(rawtxs: string[], maxfeerate?: number): Promise<SubmitPackageResult>;
  getRawTransactionVerbose(txid: string, blockhash?: string): Promise<RawTransactionVerbose>;
  getTxOutProof(txids: string[], blockhash?: string): Promise<string>;
  verifyTxOutProof(proofHex: string): Promise<string[]>;
  getBlockHeaderVerbose(blockhash: string): Promise<BlockHeaderVerbose>;
  getBlockHeaderHex(blockhash: string): Promise<string>;
  validateAddress(address: string): Promise<ValidateAddressResult>;
  getMempoolEntry(txid: string): Promise<MempoolEntry>;
  getMempoolAncestors(txid: string): Promise<Record<string, MempoolEntry>>;
  getMempoolDescendants(txid: string): Promise<Record<string, MempoolEntry>>;
  getTxOut(txid: string, vout: number, includeMempool?: boolean): Promise<TxOutResult | null>;
  verifyMessage(address: string, signature: string, message: string): Promise<boolean>;
}

export class BitcoinRpcClient implements BitcoinNodeInterface {
  private readonly url: string;
  private readonly cookieFile?: string;
  private readonly rpcUser?: string;
  private readonly rpcPass?: string;
  private readonly timeoutMs: number;
  private cachedCookieHeader?: string;

  constructor(options: BitcoinRpcClientOptions) {
    this.url = options.url;
    this.cookieFile = options.cookieFile;
    this.rpcUser = options.rpcUser;
    this.rpcPass = options.rpcPass;
    this.timeoutMs = options.timeoutMs ?? 15_000;
  }

  private async getAuthHeader(forceReloadCookie = false): Promise<string> {
    if (this.rpcUser && this.rpcPass) {
      const encoded = Buffer.from(`${this.rpcUser}:${this.rpcPass}`, 'utf8').toString('base64');
      return `Basic ${encoded}`;
    }

    if (!this.cookieFile) {
      throw new BitcoinRpcError('auth', 'Neither RPC credentials nor BITCOIN_COOKIE_FILE configured');
    }

    if (this.cachedCookieHeader && !forceReloadCookie) {
      return this.cachedCookieHeader;
    }

    let rawCookie: string;
    try {
      rawCookie = (await fs.readFile(this.cookieFile, 'utf8')).trim();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'unknown fs error';
      throw new BitcoinRpcError('auth', `Failed to read Bitcoin cookie file: ${msg}`);
    }

    if (!rawCookie.includes(':')) {
      throw new BitcoinRpcError('auth', 'Invalid Bitcoin cookie file format');
    }

    this.cachedCookieHeader = `Basic ${Buffer.from(rawCookie, 'utf8').toString('base64')}`;
    return this.cachedCookieHeader;
  }

  async call<T>(method: string, params: unknown[] = []): Promise<T> {
    const attempt = async (forceReloadCookie: boolean): Promise<Response> => {
      const authHeader = await this.getAuthHeader(forceReloadCookie);
      return fetch(this.url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: authHeader,
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: `${method}-${Date.now()}`,
          method,
          params,
        }),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    };

    let res = await attempt(false);
    if (res.status === 401 && !(this.rpcUser && this.rpcPass)) {
      res = await attempt(true);
    }

    const bodyText = await res.text();
    let parsed: { result?: T; error?: { code?: number; message?: string } | null } | undefined;
    try {
      parsed = JSON.parse(bodyText) as typeof parsed;
    } catch {
      parsed = undefined;
    }

    if (parsed?.error) {
      throw new BitcoinRpcError(method, parsed.error.message ?? `RPC error ${method}`, {
        code: parsed.error.code,
        status: res.status,
      });
    }

    if (!res.ok) {
      throw new BitcoinRpcError(
        method,
        `Bitcoin RPC HTTP ${res.status} calling ${method}`,
        { status: res.status },
      );
    }

    if (!parsed || !('result' in parsed)) {
      throw new BitcoinRpcError(method, `Malformed JSON-RPC response from ${method}`);
    }

    return parsed.result as T;
  }

  getBlockchainInfo(): Promise<BlockchainInfo> {
    return this.call<BlockchainInfo>('getblockchaininfo');
  }

  getMempoolInfo(): Promise<MempoolInfo> {
    return this.call<MempoolInfo>('getmempoolinfo');
  }

  estimateSmartFee(
    confTarget: number,
    estimateMode: 'unset' | 'economical' | 'conservative' = 'economical',
  ): Promise<EstimateSmartFeeResult> {
    return this.call<EstimateSmartFeeResult>('estimatesmartfee', [confTarget, estimateMode]);
  }

  decodeRawTransaction(hexString: string): Promise<DecodedRawTransaction> {
    return this.call<DecodedRawTransaction>('decoderawtransaction', [hexString]);
  }

  decodePsbt(psbtBase64: string): Promise<DecodedPsbt> {
    return this.call<DecodedPsbt>('decodepsbt', [psbtBase64]);
  }

  analyzePsbt(psbtBase64: string): Promise<AnalyzedPsbt> {
    return this.call<AnalyzedPsbt>('analyzepsbt', [psbtBase64]);
  }

  testMempoolAccept(rawtxs: string[], maxfeerate = 0.1): Promise<TestMempoolAcceptResult[]> {
    return this.call<TestMempoolAcceptResult[]>('testmempoolaccept', [rawtxs, maxfeerate]);
  }

  sendRawTransaction(hexString: string, maxfeerate = 0.1): Promise<string> {
    return this.call<string>('sendrawtransaction', [hexString, maxfeerate]);
  }

  submitPackage(rawtxs: string[], maxfeerate = 0.1): Promise<SubmitPackageResult> {
    return this.call<SubmitPackageResult>('submitpackage', [rawtxs, maxfeerate]);
  }

  getRawTransactionVerbose(txid: string, blockhash?: string): Promise<RawTransactionVerbose> {
    const params: unknown[] = blockhash ? [txid, 2, blockhash] : [txid, 2];
    return this.call<RawTransactionVerbose>('getrawtransaction', params);
  }

  getTxOutProof(txids: string[], blockhash?: string): Promise<string> {
    const params: unknown[] = blockhash ? [txids, blockhash] : [txids];
    return this.call<string>('gettxoutproof', params);
  }

  verifyTxOutProof(proofHex: string): Promise<string[]> {
    return this.call<string[]>('verifytxoutproof', [proofHex]);
  }

  getBlockHeaderVerbose(blockhash: string): Promise<BlockHeaderVerbose> {
    return this.call<BlockHeaderVerbose>('getblockheader', [blockhash, true]);
  }

  getBlockHeaderHex(blockhash: string): Promise<string> {
    return this.call<string>('getblockheader', [blockhash, false]);
  }

  validateAddress(address: string): Promise<ValidateAddressResult> {
    return this.call<ValidateAddressResult>('validateaddress', [address]);
  }

  getMempoolEntry(txid: string): Promise<MempoolEntry> {
    return this.call<MempoolEntry>('getmempoolentry', [txid]);
  }

  getMempoolAncestors(txid: string): Promise<Record<string, MempoolEntry>> {
    return this.call<Record<string, MempoolEntry>>('getmempoolancestors', [txid, true]);
  }

  getMempoolDescendants(txid: string): Promise<Record<string, MempoolEntry>> {
    return this.call<Record<string, MempoolEntry>>('getmempooldescendants', [txid, true]);
  }

  getTxOut(txid: string, vout: number, includeMempool = true): Promise<TxOutResult | null> {
    return this.call<TxOutResult | null>('gettxout', [txid, vout, includeMempool]);
  }

  verifyMessage(address: string, signature: string, message: string): Promise<boolean> {
    return this.call<boolean>('verifymessage', [address, signature, message]);
  }
}
