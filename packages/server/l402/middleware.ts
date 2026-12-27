import type { NextFunction, Request, Response } from 'express';
import type { LightningBackend } from './backend';
import {
  mintMacaroon,
  parseAuthorizationHeader,
  verifyL402Token,
  type VerifiedL402Token,
} from './macaroon';
import type { ReplayStore } from './replayStore';

export interface L402Request extends Request {
  l402?: VerifiedL402Token;
}

export interface ResourcePricing {
  name: string;
  priceSats: number;
}

export interface L402GateDeps {
  rootKeyHex: string;
  invoiceExpirySec: number;
  backend: LightningBackend;
  replayStore: ReplayStore;
  resolveResourcePricing: (resourceKey: string) => ResourcePricing | undefined;
}

export function extractL402Credential(req: Request): {
  macaroonB64: string;
  preimageHex: string;
} | null {
  const headerCred = parseAuthorizationHeader(req.header('authorization'));
  if (headerCred) return headerCred;

  // Also allow L402 credentials via `X-L402` header (`macaroon:preimage`).
  const xL402 = req.header('x-l402');
  if (xL402) {
    return parseAuthorizationHeader(`L402 ${xL402.trim()}`);
  }
  return null;
}

export function createL402Middleware(
  deps: L402GateDeps,
  resourceKey: string,
  opts?: { maxCalls?: number },
) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const pricing = deps.resolveResourcePricing(resourceKey);
    if (!pricing || pricing.priceSats <= 0) {
      next();
      return;
    }

    const expectedResource = `bex:${pricing.name}`;
    const credential = extractL402Credential(req);
    let rejectReason = 'payment_required';
    const maxCalls = opts?.maxCalls ?? 1;

    if (credential) {
      const verified = verifyL402Token({
        macaroonB64: credential.macaroonB64,
        preimageHex: credential.preimageHex,
        rootKeyHex: deps.rootKeyHex,
        expectedResource,
      });
      if (verified.valid) {
        const consumed = deps.replayStore.consume(
          verified.tokenId,
          maxCalls,
          verified.expiresAt,
        );
        if (consumed) {
          (req as L402Request).l402 = verified;
          next();
          return;
        }
        rejectReason = 'token_exhausted';
      } else {
        rejectReason = verified.reason;
      }
    } else if (req.header('authorization') || req.header('x-l402')) {
      rejectReason = 'malformed_authorization_header';
    }

    try {
      const invoice = await deps.backend.createInvoice(
        pricing.priceSats,
        `BEX L402:${pricing.name}`,
        deps.invoiceExpirySec,
      );
      const { macaroonB64, expiresAt } = mintMacaroon(deps.rootKeyHex, {
        paymentHash: invoice.paymentHash,
        resource: expectedResource,
        expiresAt: invoice.expiresAt,
        amountSats: pricing.priceSats,
        maxCalls,
      });

      res.setHeader(
        'WWW-Authenticate',
        `L402 macaroon="${macaroonB64}", invoice="${invoice.bolt11}"`,
      );

      res.status(402).json({
        protocol: 'L402',
        resource: pricing.name,
        endpoint: `${req.method} ${req.originalUrl.split('?')[0]}`,
        amountSats: pricing.priceSats,
        macaroon: macaroonB64,
        invoice: invoice.bolt11,
        paymentHash: invoice.paymentHash,
        expiresAt,
        reason: rejectReason,
      });
    } catch (err) {
      res.status(503).json({
        error: 'lightning_backend_unavailable',
        message: err instanceof Error ? err.message : 'Lightning backend error',
      });
    }
  };
}
