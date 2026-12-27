import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';

const macaroonPayloadSchema = z.object({
  v: z.literal(1),
  id: z.object({
    paymentHash: z.string().regex(/^[0-9a-f]{64}$/),
    tokenId: z.string().min(8),
  }),
  caveats: z.array(z.string()),
  sig: z.string().regex(/^[0-9a-f]{64}$/),
});

export type MacaroonPayload = z.infer<typeof macaroonPayloadSchema>;

export interface MintMacaroonParams {
  paymentHash: string;
  resource: string;
  expiresAt: number;
  amountSats: number;
  maxCalls?: number;
  tokenId?: string;
}

export interface VerifiedL402Token {
  valid: true;
  tokenId: string;
  paymentHash: string;
  resource: string;
  expiresAt: number;
  maxCalls: number;
  amountSats?: number;
}

export interface RejectedL402Token {
  valid: false;
  reason:
    | 'malformed_macaroon'
    | 'malformed_preimage'
    | 'invalid_signature'
    | 'invalid_preimage'
    | 'resource_mismatch'
    | 'expired'
    | 'invalid_caveats';
}

function hmacSha256(key: Buffer, data: string): Buffer {
  return createHmac('sha256', key).update(data, 'utf8').digest();
}

function computeChainedSignature(
  rootKeyHex: string,
  paymentHash: string,
  tokenId: string,
  caveats: string[],
): string {
  const rootKey = Buffer.from(rootKeyHex, 'hex');
  if (rootKey.length !== 32) {
    throw new Error('L402 root key must be 32 bytes (64 hex chars)');
  }
  let sig = hmacSha256(rootKey, `v1:${paymentHash}:${tokenId}`);
  for (const caveat of caveats) {
    sig = hmacSha256(sig, caveat);
  }
  return sig.toString('hex');
}

export function mintMacaroon(
  rootKeyHex: string,
  params: MintMacaroonParams,
): { macaroonB64: string; tokenId: string; caveats: string[]; expiresAt: number } {
  const paymentHash = params.paymentHash.toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(paymentHash)) {
    throw new Error('paymentHash must be a 64-char hex string');
  }

  const tokenId = params.tokenId ?? randomBytes(16).toString('hex');
  const maxCalls = params.maxCalls ?? 1;
  const caveats = [
    `resource=${params.resource}`,
    `expires=${Math.floor(params.expiresAt)}`,
    `max_calls=${maxCalls}`,
    `amount_sats=${params.amountSats}`,
  ];

  const sig = computeChainedSignature(rootKeyHex, paymentHash, tokenId, caveats);
  const payload: MacaroonPayload = {
    v: 1,
    id: { paymentHash, tokenId },
    caveats,
    sig,
  };

  const macaroonB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  return { macaroonB64, tokenId, caveats, expiresAt: Math.floor(params.expiresAt) };
}

export function parseAuthorizationHeader(
  headerValue: string | undefined,
): { macaroonB64: string; preimageHex: string } | null {
  if (!headerValue) return null;
  const match = headerValue.trim().match(/^(?:L402|LSAT)\s+([^:\s]+):([0-9a-fA-F]{64})$/i);
  if (!match) return null;
  return {
    macaroonB64: match[1],
    preimageHex: match[2].toLowerCase(),
  };
}

export function verifyL402Token(input: {
  macaroonB64: string;
  preimageHex: string;
  rootKeyHex: string;
  expectedResource: string;
  nowSec?: number;
}): VerifiedL402Token | RejectedL402Token {
  if (!/^[0-9a-fA-F]{64}$/.test(input.preimageHex)) {
    return { valid: false, reason: 'malformed_preimage' };
  }

  let payload: MacaroonPayload;
  try {
    const decoded = Buffer.from(input.macaroonB64, 'base64url').toString('utf8');
    const json = JSON.parse(decoded) as unknown;
    const parsed = macaroonPayloadSchema.safeParse(json);
    if (!parsed.success) {
      return { valid: false, reason: 'malformed_macaroon' };
    }
    payload = parsed.data;
  } catch {
    return { valid: false, reason: 'malformed_macaroon' };
  }

  const expectedSigHex = computeChainedSignature(
    input.rootKeyHex,
    payload.id.paymentHash,
    payload.id.tokenId,
    payload.caveats,
  );
  const sigActual = Buffer.from(payload.sig, 'hex');
  const sigExpected = Buffer.from(expectedSigHex, 'hex');
  if (sigActual.length !== sigExpected.length || !timingSafeEqual(sigActual, sigExpected)) {
    return { valid: false, reason: 'invalid_signature' };
  }

  const computedHash = createHash('sha256')
    .update(Buffer.from(input.preimageHex.toLowerCase(), 'hex'))
    .digest();
  const expectedHash = Buffer.from(payload.id.paymentHash, 'hex');
  if (computedHash.length !== expectedHash.length || !timingSafeEqual(computedHash, expectedHash)) {
    return { valid: false, reason: 'invalid_preimage' };
  }

  let resource: string | undefined;
  let expiresAt: number | undefined;
  let maxCalls = 1;
  let amountSats: number | undefined;

  for (const caveat of payload.caveats) {
    const eq = caveat.indexOf('=');
    if (eq <= 0) {
      return { valid: false, reason: 'invalid_caveats' };
    }
    const key = caveat.slice(0, eq);
    const val = caveat.slice(eq + 1);
    if (key === 'resource') {
      resource = val;
    } else if (key === 'expires') {
      const n = Number(val);
      if (!Number.isInteger(n) || n <= 0) {
        return { valid: false, reason: 'invalid_caveats' };
      }
      expiresAt = n;
    } else if (key === 'max_calls') {
      const n = Number(val);
      if (!Number.isInteger(n) || n < 1) {
        return { valid: false, reason: 'invalid_caveats' };
      }
      maxCalls = n;
    } else if (key === 'amount_sats') {
      const n = Number(val);
      if (!Number.isFinite(n) || n < 0) {
        return { valid: false, reason: 'invalid_caveats' };
      }
      amountSats = n;
    }
  }

  if (!resource || resource !== input.expectedResource) {
    return { valid: false, reason: 'resource_mismatch' };
  }

  if (expiresAt === undefined) {
    return { valid: false, reason: 'invalid_caveats' };
  }

  const nowSec = input.nowSec ?? Math.floor(Date.now() / 1000);
  if (nowSec > expiresAt) {
    return { valid: false, reason: 'expired' };
  }

  return {
    valid: true,
    tokenId: payload.id.tokenId,
    paymentHash: payload.id.paymentHash,
    resource,
    expiresAt,
    maxCalls,
    amountSats,
  };
}
