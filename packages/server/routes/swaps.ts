import { Router } from 'express';
import { z } from 'zod';
import { AssetValidationError, OrderBookError, SlippageExceededError, SwapStateError } from 'core';
import type { SwapCoordinator } from 'core';
import type { Database } from '../db';
import type { RlnClientInterface } from 'btc-clients';

export function createSwapsRouter(deps: {
  coordinator: SwapCoordinator;
  db: Database;
  getRlnClient: () => RlnClientInterface | undefined;
  getSwapMode: () => string;
}): Router {
  const router = Router();

  const wrap = (fn: (req: import('express').Request, res: import('express').Response) => Promise<void> | void) =>
    async (req: import('express').Request, res: import('express').Response) => {
      try {
        await fn(req, res);
      } catch (err) {
        if (err instanceof AssetValidationError) {
          res.status(400).json({ error: 'asset_validation_error', message: err.message, assetId: err.assetId });
          return;
        }
        if (err instanceof OrderBookError) {
          const status = err.code === 'MAX_ORDER_EXCEEDED' ? 403 : 400;
          res.status(status).json({ error: err.code, message: err.message });
          return;
        }
        if (err instanceof SlippageExceededError) {
          res.status(422).json({ error: 'slippage_exceeded', message: err.message });
          return;
        }
        if (err instanceof SwapStateError) {
          res.status(409).json({ error: 'swap_state_error', message: err.message });
          return;
        }
        const msg = err instanceof Error ? err.message : 'Internal error';
        const status = /not found|expired/i.test(msg) ? 404 : 500;
        res.status(status).json({ error: 'swap_error', message: msg });
      }
    };

  // List my/tracked swaps (L402-protected at router gate level).
  router.get(
    '/',
    wrap(async (_req, res) => {
      await deps.coordinator.refreshFromRln();
      res.json({
        swapMode: deps.getSwapMode(),
        swaps: deps.coordinator.listSwaps(),
      });
    }),
  );

  // Decode a swapstring (read-only; verifies pinned USDT ID).
  router.post(
    '/decode',
    wrap(async (req, res) => {
      const body = z.object({ swapstring: z.string().min(1) }).safeParse(req.body ?? {});
      if (!body.success) {
        res.status(400).json({ error: 'invalid_input', details: body.success ? undefined : body.error.flatten() });
        return;
      }
      const decoded = await deps.coordinator.decodeSwap(body.data.swapstring);
      res.json({ mode: deps.getSwapMode(), decoded });
    }),
  );

  // RFQ quote (price discovery + circuit breaker).
  router.post(
    '/quote',
    wrap(async (req, res) => {
      const body = z
        .object({
          direction: z.enum(['btc_to_usdt', 'usdt_to_btc', 'buy', 'sell', 'buy_btc', 'sell_btc']).optional(),
          side: z.string().optional(),
          amountSats: z.union([z.string().regex(/^\d+$/), z.number().int().positive()]).optional(),
          amountBtc: z.union([z.string().min(1), z.number().positive()]).optional(),
          amountUsdt: z.union([z.string().min(1), z.number().positive()]).optional(),
          amountUsdtBase: z.union([z.string().regex(/^\d+$/), z.number().int().positive()]).optional(),
          maxSlippageBps: z.coerce.number().int().min(1).max(10_000).optional(),
          spotPriceUsdtPerBtc: z.union([z.string(), z.number().positive()]).optional(),
          ttlSec: z.coerce.number().int().min(5).max(3600).optional(),
        })
        .safeParse(req.body ?? {});
      if (!body.success) {
        res.status(400).json({ error: 'invalid_input', details: body.error.flatten() });
        return;
      }
      const quote = await deps.coordinator.createQuote(body.data);
      deps.db.saveQuote(quote);
      res.json({ quote });
    }),
  );

  // Accept an RFQ quote OR a raw swapstring.
  router.post(
    '/accept',
    wrap(async (req, res) => {
      const body = z
        .union([
          z.object({ quoteId: z.string().min(8), takerPubkey: z.string().min(60).max(80).optional() }),
          z.object({ swapstring: z.string().min(10), takerPubkey: z.string().min(60).max(80).optional() }),
        ])
        .safeParse(req.body ?? {});
      if (!body.success) {
        res.status(400).json({
          error: 'invalid_input',
          message: 'Provide either { quoteId } or { swapstring }',
          details: body.error.flatten(),
        });
        return;
      }
      const swap =
        'quoteId' in body.data
          ? await deps.coordinator.acceptQuote(body.data.quoteId, body.data.takerPubkey)
          : await deps.coordinator.acceptSwapString(body.data.swapstring, body.data.takerPubkey);
      deps.db.saveSwap(swap);
      res.status(201).json({ swap });
    }),
  );

  // Maker-initiated swapstring creation (non-custodial, or via configured RLN).
  router.post(
    '/maker',
    wrap(async (req, res) => {
      const body = z
        .object({
          fromAsset: z.string().nullable().default(null),
          toAsset: z.string().nullable().default(null),
          qtyFrom: z.coerce.number().int().positive(),
          qtyTo: z.coerce.number().int().positive(),
          timeoutSec: z.coerce.number().int().min(30).max(86_400).default(3600),
          takerPubkey: z.string().min(60).max(80).optional(),
        })
        .safeParse(req.body ?? {});
      if (!body.success) {
        res.status(400).json({ error: 'invalid_input', details: body.error.flatten() });
        return;
      }
      const swap = await deps.coordinator.initMakerSwap(body.data);
      deps.db.saveSwap(swap);
      res.status(201).json({ swap });
    }),
  );

  router.get(
    '/:hash',
    wrap(async (req, res) => {
      const key = String(req.params.hash);
      const swap = deps.coordinator.getSwap(key);
      if (swap) {
        res.json({ swap });
        return;
      }
      const rln = deps.getRlnClient();
      if (rln?.getSwap && /^[0-9a-f]{64}$/i.test(key)) {
        try {
          const remote = await rln.getSwap(key, false);
          if (remote) {
            res.json({ swap: remote, source: 'rln' });
            return;
          }
        } catch {
          // ignore remote lookup error
        }
      }
      res.status(404).json({ error: 'not_found', message: `Swap ${key} not found` });
    }),
  );

  return router;
}
