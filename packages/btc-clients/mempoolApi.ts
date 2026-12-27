export interface MempoolRecommendedFees {
  fastestFee: number;
  halfHourFee: number;
  hourFee: number;
  economyFee: number;
  minimumFee: number;
}

export interface MempoolProjectedBlock {
  blockSize: number;
  blockVSize: number;
  nTx: number;
  totalFees: number;
  medianFee: number;
  feeRange: number[];
}

export interface MempoolCpfpTxEntry {
  txid: string;
  weight: number;
  fee: number;
}

export interface MempoolCpfpInfo {
  ancestors: MempoolCpfpTxEntry[];
  descendants: MempoolCpfpTxEntry[];
  bestDescendant?: MempoolCpfpTxEntry | null;
  effectiveFeePerVsize?: number | null;
  fee?: number;
  adjustedVsize?: number;
}

export interface MempoolRbfTree {
  tx: {
    txid: string;
    fee: number;
    vsize: number;
    value?: number;
    rate?: number;
    time?: number;
    fullRbf?: boolean;
  };
  time?: number;
  interval?: number;
  fullRbf?: boolean;
  replaces?: MempoolRbfTree[];
}

export interface MempoolRbfHistory {
  replacements: MempoolRbfTree | null;
  replaces: string[] | null;
}

export interface MempoolApiInterface {
  getRecommendedFees(): Promise<MempoolRecommendedFees>;
  getMempoolBlocks(): Promise<MempoolProjectedBlock[]>;
  getCpfpInfo(txid: string): Promise<MempoolCpfpInfo>;
  getRbfHistory(txid: string): Promise<MempoolRbfHistory>;
}

export class MempoolApiClient implements MempoolApiInterface {
  private readonly baseUrl: string;
  private readonly timeoutMs: number;

  constructor(baseUrl: string, timeoutMs = 5_000) {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.timeoutMs = timeoutMs;
  }

  private async fetchJson<T>(pathSuffix: string): Promise<T> {
    const res = await fetch(`${this.baseUrl}${pathSuffix}`, {
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (!res.ok) {
      throw new Error(`Mempool API HTTP ${res.status} on ${pathSuffix}`);
    }
    return (await res.json()) as T;
  }

  getRecommendedFees(): Promise<MempoolRecommendedFees> {
    return this.fetchJson<MempoolRecommendedFees>('/v1/fees/recommended');
  }

  getMempoolBlocks(): Promise<MempoolProjectedBlock[]> {
    return this.fetchJson<MempoolProjectedBlock[]>('/v1/fees/mempool-blocks');
  }

  getCpfpInfo(txid: string): Promise<MempoolCpfpInfo> {
    return this.fetchJson<MempoolCpfpInfo>(`/v1/cpfp/${encodeURIComponent(txid)}`);
  }

  getRbfHistory(txid: string): Promise<MempoolRbfHistory> {
    return this.fetchJson<MempoolRbfHistory>(`/v1/tx/${encodeURIComponent(txid)}/rbf`);
  }
}
