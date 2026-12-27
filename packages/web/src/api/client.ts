export interface L402Challenge {
  protocol: string;
  resource?: string;
  endpoint?: string;
  amountSats: number;
  macaroon: string;
  invoice: string;
  paymentHash: string;
  expiresAt: number;
  reason?: string;
}

export interface ApiErrorShape {
  error?: string;
  message?: string;
  [key: string]: unknown;
}

export class ApiError extends Error {
  readonly status: number;
  readonly body: unknown;
  constructor(status: number, message: string, body?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.body = body;
  }
}

export class L402RequiredError extends Error {
  readonly challenge: L402Challenge;
  readonly retry: (credential: { macaroon: string; preimage: string }) => Promise<unknown>;
  constructor(
    challenge: L402Challenge,
    retry: (credential: { macaroon: string; preimage: string }) => Promise<unknown>,
  ) {
    super(`L402 Payment Required: ${challenge.amountSats} sats`);
    this.name = 'L402RequiredError';
    this.challenge = challenge;
    this.retry = retry;
  }
}

export interface L402Credentials {
  macaroon: string;
  preimage: string;
  resource?: string;
}

function parseWwwAuthenticate(header: string | null): Partial<L402Challenge> {
  if (!header) return {};
  const mac = header.match(/macaroon="([^"]+)"/);
  const inv = header.match(/invoice="([^"]+)"/);
  return {
    ...(mac ? { macaroon: mac[1] } : {}),
    ...(inv ? { invoice: inv[1] } : {}),
  };
}

export interface RequestOptions extends RequestInit {
  /** When true, a 402 rejects with L402RequiredError WITHOUT opening the global unlock modal. */
  silent402?: boolean;
  /** Called with the response body if the request succeeds automatically after L402 unlock in the modal. */
  onRetrySuccess?: (data: unknown) => void;
}

export type PendingUnlockHandler = (err: L402RequiredError) => void;

function resourceForPath(method: string, path: string): string {
  if (method === 'GET') return 'api-read';
  if (path.includes('/swaps/decode')) return 'api-decode';
  if (path.includes('/swaps/quote') || path.includes('/swaps/accept') || path.includes('/swaps/maker')) {
    return 'api-swap';
  }
  return 'api-write';
}

class BexApiClient {
  private credentialsByResource = new Map<string, L402Credentials>();
  private unlockHandler: PendingUnlockHandler | null = null;
  private autoPayHandler: (() => boolean) | null = null;
  private backendName: string = 'mock';

  setBackendName(name: string) {
    this.backendName = name;
  }

  getBackendName() {
    return this.backendName;
  }

  setUnlockHandler(handler: PendingUnlockHandler | null) {
    this.unlockHandler = handler;
  }

  setAutoPayHandler(handler: (() => boolean) | null) {
    this.autoPayHandler = handler;
  }

  setCredentials(creds: L402Credentials | null) {
    if (!creds) {
      this.credentialsByResource.clear();
      return;
    }
    const key = creds.resource ?? 'api-read';
    this.credentialsByResource.set(key, { ...creds, resource: key });
  }

  getCredentials(resource?: string): L402Credentials | null {
    if (resource) return this.credentialsByResource.get(resource) ?? null;
    return this.credentialsByResource.values().next().value ?? null;
  }

  hasResourceCredential(resource: string): boolean {
    return this.credentialsByResource.has(resource);
  }

  async mockPay(paymentHash: string): Promise<{ preimage: string; paymentHash: string }> {
    const res = await fetch('/dev/mock-pay', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ paymentHash }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new ApiError(
        res.status,
        (data as ApiErrorShape).message || 'Mock payment failed (is L402_BACKEND=mock?)',
        data,
      );
    }
    return data as { preimage: string; paymentHash: string };
  }

  async request<T>(path: string, options: RequestOptions = {}): Promise<T> {
    const { silent402 = false, onRetrySuccess, ...fetchInit } = options;
    const method = (fetchInit.method ?? 'GET').toUpperCase();
    const expectedResource = resourceForPath(method, path);

    const doFetch = async (creds: L402Credentials | undefined): Promise<Response> => {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        ...((fetchInit.headers as Record<string, string>) ?? {}),
      };
      if (creds) {
        headers.Authorization = `L402 ${creds.macaroon}:${creds.preimage}`;
      }
      return fetch(path, { ...fetchInit, headers });
    };

    // Only send a credential scoped to this exact resource tier (avoid cross-resource mismatch).
    const cached = this.credentialsByResource.get(expectedResource);
    let res = await doFetch(cached);

    if (res.status === 402) {
      // If a cached credential failed (expired / exhausted), drop it from cache.
      if (cached) this.credentialsByResource.delete(expectedResource);

      const text = await res.text();
      let body: Record<string, unknown> = {};
      try {
        body = JSON.parse(text) as Record<string, unknown>;
      } catch {
        body = {};
      }
      const www = parseWwwAuthenticate(res.headers.get('www-authenticate'));
      const macaroon = (body.macaroon as string) || www.macaroon || '';
      const invoice = (body.invoice as string) || www.invoice || '';
      const paymentHash = (body.paymentHash as string) || '';
      const resourceKey = (body.resource as string) || expectedResource;
      const challenge: L402Challenge = {
        protocol: 'L402',
        resource: resourceKey,
        endpoint: (body.endpoint as string) || `${method} ${path}`,
        amountSats: Number(body.amountSats ?? 0),
        macaroon,
        invoice,
        paymentHash,
        expiresAt: Number(body.expiresAt ?? 0),
        reason: body.reason as string | undefined,
      };

      const retry = async (credential: L402Credentials): Promise<unknown> => {
        this.credentialsByResource.set(resourceKey, { ...credential, resource: resourceKey });
        const r = await doFetch(credential);
        const data = await r.json().catch(() => ({}));
        if (!r.ok) {
          if (r.status === 402) this.credentialsByResource.delete(resourceKey);
          throw new ApiError(
            r.status,
            (data as ApiErrorShape).message || (data as ApiErrorShape).error || `HTTP ${r.status}`,
            data,
          );
        }
        onRetrySuccess?.(data);
        return data;
      };

      if (
        !silent402 &&
        this.autoPayHandler &&
        this.autoPayHandler() &&
        this.backendName === 'mock' &&
        paymentHash
      ) {
        try {
          const paid = await this.mockPay(paymentHash);
          return (await retry({ macaroon, preimage: paid.preimage })) as T;
        } catch {
          // Fall through to manual modal if mock-pay failed.
        }
      }

      const err = new L402RequiredError(challenge, retry);
      if (!silent402 && this.unlockHandler) {
        this.unlockHandler(err);
      }
      throw err;
    }

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new ApiError(
        res.status,
        (data as ApiErrorShape).message || (data as ApiErrorShape).error || `HTTP ${res.status}`,
        data,
      );
    }
    return data as T;
  }

  get<T>(path: string, opts?: { silent402?: boolean }) {
    return this.request<T>(path, { method: 'GET', silent402: opts?.silent402 });
  }

  post<T>(path: string, body: unknown, opts?: { onRetrySuccess?: (data: T) => void }) {
    return this.request<T>(
      path,
      { method: 'POST', body: JSON.stringify(body), onRetrySuccess: opts?.onRetrySuccess as ((d: unknown) => void) | undefined },
    );
  }

  del<T>(path: string) {
    return this.request<T>(path, { method: 'DELETE' });
  }
}

export const api = new BexApiClient();
