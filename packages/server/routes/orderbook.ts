import { Router } from 'express';
import { z } from 'zod';
import { OrderBookError, AssetRegistry, AssetValidationError } from 'core';
import type { OrderBook } from 'core';
import type { Database } from '../db';

const addOrderSchema = z.object({
  side: z.enum(['buy', 'sell']),
  priceUsdtPerBtc: z.union([z.string().min(1), z.number().positive()]),
  amountSats: z.union([z.string().regex(/^\d+$/), z.number().int().positive()]).optional(),
  amountBtc: z.union([z.string().min(1), z.number().positive()]).optional(),
  owner: z.string().min(1).max(128).optional(),
  swapstring: z.string().min(10).max(1024).optional(),
  ttlSec: z.coerce.number().int().min(5).max(86_400).optional(),
});

export function createOrderBookRouter(deps: {
  orderBook: OrderBook;
  db: Database;
  assetRegistry: AssetRegistry;
}): Router {
  const router = Router();

  router.get('/', (req, res) => {
    const depthRaw = req.query.depth;
    const depth = Math.min(100, Math.max(1, Number(depthRaw ?? 20) || 20));
    const snap = deps.orderBook.getSnapshot();
    res.json({
      pair: 'BTC/USDTBitcoin',
      ...snap,
      bids: snap.bids.slice(0, depth),
      asks: snap.asks.slice(0, depth),
    });
  });

  router.get('/orders', (req, res) => {
    const side = req.query.side === 'buy' || req.query.side === 'sell' ? req.query.side : undefined;
    res.json({ orders: deps.orderBook.getOpenOrders(side) });
  });

  router.post('/orders', (req, res) => {
    const parsed = addOrderSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: 'invalid_input', details: parsed.error.flatten() });
      return;
    }
    try {
      const order = deps.orderBook.addOrder({
        ...parsed.data,
        ttlMs: (parsed.data.ttlSec ?? 3600) * 1000,
      });
      deps.db.saveOrder(order);
      res.status(201).json({ order });
    } catch (err) {
      if (err instanceof OrderBookError) {
        const status = err.code === 'MAX_ORDER_EXCEEDED' || err.code === 'CAPACITY_EXCEEDED' ? 403 : 400;
        res.status(status).json({ error: err.code, message: err.message });
        return;
      }
      if (err instanceof AssetValidationError) {
        res.status(400).json({ error: 'asset_validation_error', message: err.message });
        return;
      }
      res.status(500).json({ error: 'internal_error', message: err instanceof Error ? err.message : 'unknown' });
    }
  });

  router.delete('/orders/:id', (req, res) => {
    try {
      const cancelled = deps.orderBook.cancelOrder(String(req.params.id));
      deps.db.saveOrder(cancelled);
      res.json({ order: cancelled });
    } catch (err) {
      if (err instanceof OrderBookError) {
        const status = err.code === 'ORDER_NOT_FOUND' ? 404 : 400;
        res.status(status).json({ error: err.code, message: err.message });
        return;
      }
      res.status(500).json({ error: 'internal_error', message: err instanceof Error ? err.message : 'unknown' });
    }
  });

  return router;
}
