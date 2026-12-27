import fs from 'node:fs/promises';
import { createHash, randomBytes } from 'node:crypto';
import { RlnClient, type RlnClientInterface } from 'btc-clients';
import type { AppConfig } from '../config';

export interface InvoiceResult {
  bolt11: string;
  paymentHash: string;
  expiresAt: number;
}

export interface LightningBackend {
  readonly name: 'mock' | 'lnd' | 'rln';
  createInvoice(amountSats: number, memo: string, expirySec: number): Promise<InvoiceResult>;
  payMockInvoice?(paymentHash: string): { preimage: string; paymentHash: string };
}

export class MockLightningBackend implements LightningBackend {
  readonly name = 'mock' as const;
  private readonly invoices = new Map<
    string,
    { preimage: string; amountSats: number; expiresAt: number }
  >();

  async createInvoice(
    amountSats: number,
    _memo: string,
    expirySec: number,
  ): Promise<InvoiceResult> {
    if (this.invoices.size > 2000) {
      const now = Math.floor(Date.now() / 1000);
      for (const [k, v] of this.invoices.entries()) {
        if (now > v.expiresAt) this.invoices.delete(k);
      }
    }

    const preimage = randomBytes(32).toString('hex');
    const paymentHash = createHash('sha256')
      .update(Buffer.from(preimage, 'hex'))
      .digest('hex');
    const expiresAt = Math.floor(Date.now() / 1000) + expirySec;

    this.invoices.set(paymentHash, { preimage, amountSats, expiresAt });

    const bolt11 = `lnbc${amountSats}0n1mock${paymentHash.slice(0, 24)}`;
    return { bolt11, paymentHash, expiresAt };
  }

  payMockInvoice(paymentHash: string): { preimage: string; paymentHash: string } {
    const normalized = paymentHash.trim().toLowerCase();
    const record = this.invoices.get(normalized);
    if (!record) {
      throw new Error(`Mock invoice not found for paymentHash ${normalized}`);
    }
    if (Math.floor(Date.now() / 1000) > record.expiresAt) {
      this.invoices.delete(normalized);
      throw new Error(`Mock invoice expired for paymentHash ${normalized}`);
    }
    return { preimage: record.preimage, paymentHash: normalized };
  }
}

export class LndLightningBackend implements LightningBackend {
  readonly name = 'lnd' as const;
  private readonly restUrl: string;
  private readonly macaroonHex?: string;
  private readonly macaroonPath?: string;

  constructor(opts: {
    restUrl: string;
    macaroonHex?: string;
    macaroonPath?: string;
  }) {
    if (!opts.restUrl) {
      throw new Error('LND_REST_URL is required when L402_BACKEND=lnd');
    }
    if (!opts.macaroonHex && !opts.macaroonPath) {
      throw new Error(
        'LND_INVOICE_MACAROON_HEX or LND_INVOICE_MACAROON_PATH is required when L402_BACKEND=lnd',
      );
    }
    this.restUrl = opts.restUrl.replace(/\/+$/, '');
    this.macaroonHex = opts.macaroonHex || undefined;
    this.macaroonPath = opts.macaroonPath || undefined;
  }

  private async getMacaroonHex(): Promise<string> {
    if (this.macaroonHex) return this.macaroonHex;
    const buf = await fs.readFile(this.macaroonPath!);
    return buf.toString('hex');
  }

  async createInvoice(
    amountSats: number,
    memo: string,
    expirySec: number,
  ): Promise<InvoiceResult> {
    const macaroon = await this.getMacaroonHex();
    const res = await fetch(`${this.restUrl}/v1/invoices`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Grpc-Metadata-macaroon': macaroon,
      },
      body: JSON.stringify({
        value: String(amountSats),
        memo,
        expiry: String(expirySec),
      }),
      signal: AbortSignal.timeout(10_000),
    });

    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`LND createInvoice HTTP ${res.status}: ${errText}`);
    }

    const data = (await res.json()) as { r_hash: string; payment_request: string };
    const paymentHash = Buffer.from(data.r_hash, 'base64').toString('hex');
    if (!/^[0-9a-f]{64}$/.test(paymentHash)) {
      throw new Error('LND returned invalid r_hash');
    }

    return {
      bolt11: data.payment_request,
      paymentHash,
      expiresAt: Math.floor(Date.now() / 1000) + expirySec,
    };
  }
}

export class RlnLightningBackend implements LightningBackend {
  readonly name = 'rln' as const;
  private readonly client: RlnClientInterface;

  constructor(opts: { apiUrl: string; apiKey?: string } | RlnClientInterface) {
    if ('createLnInvoice' in opts) {
      this.client = opts;
    } else {
      if (!opts.apiUrl) {
        throw new Error('RLN_API_URL is required when L402_BACKEND=rln');
      }
      this.client = new RlnClient({ apiUrl: opts.apiUrl, apiKey: opts.apiKey });
    }
  }

  async createInvoice(
    amountSats: number,
    memo: string,
    expirySec: number,
  ): Promise<InvoiceResult> {
    const { invoice } = await this.client.createLnInvoice({
      amtMsat: amountSats * 1000,
      expirySec,
      description: memo,
    });
    const decoded = await this.client.decodeLnInvoice(invoice);
    const paymentHash = decoded.payment_hash.toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(paymentHash)) {
      throw new Error('RLN decodelninvoice returned invalid payment_hash');
    }
    return {
      bolt11: invoice,
      paymentHash,
      expiresAt: Math.floor(Date.now() / 1000) + (decoded.expiry_sec || expirySec),
    };
  }
}

export function createLightningBackend(
  config: AppConfig,
  rlnClient?: RlnClientInterface,
): LightningBackend {
  switch (config.l402Backend) {
    case 'mock':
      return new MockLightningBackend();
    case 'lnd':
      return new LndLightningBackend({
        restUrl: config.lndRestUrl,
        macaroonHex: config.lndInvoiceMacaroonHex,
        macaroonPath: config.lndInvoiceMacaroonPath,
      });
    case 'rln':
      return new RlnLightningBackend(
        rlnClient ?? {
          apiUrl: config.rlnTestnetApiUrl,
          apiKey: config.rlnApiKey,
        },
      );
  }
}
