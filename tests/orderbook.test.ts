import { describe, it, expect } from 'vitest';
import { OrderBook, OrderBookError, quoteUsdtBaseForSats } from '../packages/core/orderbook';

describe('OrderBook — price-time priority and circuit breaker', () => {
  it('tracks best bid/ask and computes spread', () => {
    const book = new OrderBook({ capacity: 100, maxOrderBtcSats: 100_000_000n });
    book.addOrder({ id: 'b1', side: 'buy', priceUsdtPerBtc: '89000', amountSats: 100_000n });
    book.addOrder({ id: 'b2', side: 'buy', priceUsdtPerBtc: '89500', amountSats: 50_000n });
    book.addOrder({ id: 'a1', side: 'sell', priceUsdtPerBtc: '91000', amountSats: 200_000n });
    book.addOrder({ id: 'a2', side: 'sell', priceUsdtPerBtc: '90500', amountSats: 100_000n });

    const snap = book.getSnapshot();
    expect(snap.bestBid?.priceUsdtPerBtc).toBe('89500');
    expect(snap.bestAsk?.priceUsdtPerBtc).toBe('90500');
    expect(snap.bestBid?.totalSats).toBe('50000');
    expect(snap.spreadUsdt).toBe('1000');
  });

  it('matches with price-time priority and updates remaining quantities', () => {
    let nowMs = 1_000_000;
    const book = new OrderBook({ maxOrderBtcSats: 100_000_000n, now: () => nowMs });
    nowMs += 1;
    book.addOrder({ id: 'a-early', side: 'sell', priceUsdtPerBtc: '90000', amountSats: 50_000n });
    nowMs += 1;
    book.addOrder({ id: 'a-late-same-price', side: 'sell', priceUsdtPerBtc: '90000', amountSats: 50_000n });
    book.addOrder({ id: 'a-cheap', side: 'sell', priceUsdtPerBtc: '89000', amountSats: 30_000n });

    // Taker buys 60,000 sats -> fills a-cheap (30k) then a-early (30k).
    const res = book.matchOrder({ side: 'buy', amountSats: 60_000n });
    expect(res.filledSats).toBe(60_000n);
    expect(res.remainingSats).toBe(0n);
    expect(res.fills).toHaveLength(2);
    expect(res.fills[0].orderId).toBe('a-cheap');
    expect(res.fills[1].orderId).toBe('a-early');
    expect(res.fills[0].quoteUsdtBaseUnits).toBe(quoteUsdtBaseForSats(30_000n, 89_000_000_000n));
    expect(book.getOrder('a-early')?.status).toBe('partially_filled');
    expect(book.getOrder('a-early')?.remainingSats).toBe('20000');
  });

  it('enforces limit price, expiry, cancellation and circuit-breaker max size', () => {
    let nowMs = 1_000_000;
    const book = new OrderBook({ maxOrderBtcSats: 1_000_000n, now: () => nowMs });
    book.addOrder({ id: 'expensive', side: 'sell', priceUsdtPerBtc: '95000', amountSats: 10_000n, ttlMs: 5000 });
    const noFill = book.matchOrder({ side: 'buy', amountSats: 10_000n, limitPriceUsdtPerBtc: '90000' });
    expect(noFill.filledSats).toBe(0n);

    expect(() =>
      book.addOrder({ side: 'buy', priceUsdtPerBtc: '90000', amountSats: 2_000_000n }),
    ).toThrow(OrderBookError);

    book.cancelOrder('expensive');
    expect(book.getOrder('expensive')?.status).toBe('cancelled');

    book.addOrder({ id: 'short', side: 'buy', priceUsdtPerBtc: '88000', amountSats: 10_000n, ttlMs: 1000 });
    nowMs += 2000;
    expect(book.getOrder('short')?.status).toBe('expired');
    expect(book.getOpenOrders()).toHaveLength(0);
  });
});
