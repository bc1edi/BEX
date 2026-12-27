import React, { useState } from 'react';
import { api } from '../api/client';
import type { OrderBookSnapshot, AssetsInfo } from '../types';

interface OrderbookPanelProps {
  book: OrderBookSnapshot | null;
  assets: AssetsInfo | null;
  onOrderCreated: () => void;
}

export const OrderbookPanel: React.FC<OrderbookPanelProps> = ({ book, assets, onOrderCreated }) => {
  const [side, setSide] = useState<'buy' | 'sell'>('sell');
  const [price, setPrice] = useState('90000');
  const [amountBtc, setAmountBtc] = useState('0.01');
  const [owner, setOwner] = useState('maker-local');
  const [filter, setFilter] = useState<'all' | 'buy' | 'sell'>('all');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    try {
      const payload = {
        side,
        priceUsdtPerBtc: price,
        amountBtc,
        owner,
        ttlSec: 3600,
      };
      const res = await api.post<{ order: { id: string } }>('/api/orderbook/orders', payload, {
        onRetrySuccess: (data) => {
          setMsg({ kind: 'ok', text: `Order ${data.order.id.slice(0, 8)}… added to ${side === 'buy' ? 'bids' : 'asks'}` });
          onOrderCreated();
        },
      });
      setMsg({ kind: 'ok', text: `Order ${res.order.id.slice(0, 8)}… added to ${side === 'buy' ? 'bids' : 'asks'}` });
      onOrderCreated();
    } catch (err) {
      if (err instanceof Error && err.name === 'L402RequiredError') {
        setMsg({ kind: 'ok', text: 'L402 invoice ready: complete payment in the popup — order will be posted automatically.' });
      } else {
        setMsg({ kind: 'err', text: err instanceof Error && err.name === 'L402RequiredError' ? 'Unlock L402 in the popup to place an order.' : err instanceof Error ? err.message : 'Failed to place order' });
      }
    } finally {
      setBusy(false);
    }
  };

  const asks = (book?.asks ?? []).slice().reverse();
  const bids = book?.bids ?? [];
  const maxSats = Math.max(
    1,
    ...[...asks, ...bids].map((l) => Number(l.totalSats)),
  );

  return (
    <section className="card">
      <div className="card-header">
        <div className="card-title">
          Orderbook <span className="pair-sub">{book ? `BTC / USDT` : 'Locked (L402)'}</span>
        </div>
        <div className="filter-tabs">
          {(['all', 'buy', 'sell'] as const).map((f) => (
            <button
              key={f}
              className={`tab-btn ${filter === f ? 'active' : ''}`}
              onClick={() => setFilter(f)}
            >
              {f === 'all' ? 'All' : f === 'buy' ? 'Bids' : 'Asks'}
            </button>
          ))}
        </div>
      </div>

      {!book ? (
        <div className="empty-state">
          <p className="muted">Orderbook feed is L402-protected (5 sats). Unlock to view live bids/asks.</p>
        </div>
      ) : (
        <div className="ob-table-wrap">
          <table className="ob-table">
            <thead>
              <tr>
                <th>Price (USDT)</th>
                <th>Size (BTC)</th>
                <th>Total Sats</th>
              </tr>
            </thead>
            <tbody>
              {(filter === 'all' || filter === 'sell') && (
                <>
                  {asks.length === 0 && filter === 'sell' && (
                    <tr><td colSpan={3} className="muted center">No asks</td></tr>
                  )}
                  {asks.map((lvl) => (
                    <tr key={`a-${lvl.priceUsdtPerBtc}`} className="row-ask">
                      <td className="text-red mono">{Number(lvl.priceUsdtPerBtc).toLocaleString(undefined, { minimumFractionDigits: 2 })}</td>
                      <td className="mono">{(Number(lvl.totalSats) / 1e8).toFixed(8)}</td>
                      <td className="mono relative-bar">
                        <span className="depth-bar depth-ask" style={{ width: `${(Number(lvl.totalSats) / maxSats) * 100}%` }} />
                        <span className="relative">{lvl.totalSats}</span>
                      </td>
                    </tr>
                  ))}
                </>
              )}

              <tr className="spread-row">
                <td colSpan={3}>
                  <span>
                    Spread: <strong>{book.spreadUsdt ?? '—'}</strong> USDT
                    {book.spreadBps !== null ? ` (${book.spreadBps} bps)` : ''}
                  </span>
                  <span className="muted small">Mid: {book.midPriceUsdtPerBtc ?? '—'}</span>
                </td>
              </tr>

              {(filter === 'all' || filter === 'buy') && (
                <>
                  {bids.map((lvl) => (
                    <tr key={`b-${lvl.priceUsdtPerBtc}`} className="row-bid">
                      <td className="text-green mono">{Number(lvl.priceUsdtPerBtc).toLocaleString(undefined, { minimumFractionDigits: 2 })}</td>
                      <td className="mono">{(Number(lvl.totalSats) / 1e8).toFixed(8)}</td>
                      <td className="mono relative-bar">
                        <span className="depth-bar depth-bid" style={{ width: `${(Number(lvl.totalSats) / maxSats) * 100}%` }} />
                        <span className="relative">{lvl.totalSats}</span>
                      </td>
                    </tr>
                  ))}
                  {bids.length === 0 && filter === 'buy' && (
                    <tr><td colSpan={3} className="muted center">No bids</td></tr>
                  )}
                </>
              )}
            </tbody>
          </table>
        </div>
      )}

      <form className="inline-form" onSubmit={submit}>
        <div className="field-row">
          <select value={side} onChange={(e) => setSide(e.target.value as 'buy' | 'sell')}>
            <option value="buy">Buy BTC (Bid)</option>
            <option value="sell">Sell BTC (Ask)</option>
          </select>
          <input value={price} onChange={(e) => setPrice(e.target.value)} placeholder="Price USDT" required />
          <input value={amountBtc} onChange={(e) => setAmountBtc(e.target.value)} placeholder="Amount BTC" required />
        </div>
        <div className="field-row">
          <input value={owner} onChange={(e) => setOwner(e.target.value)} placeholder="Maker ID" />
          <button className="btn btn-primary" type="submit" disabled={busy}>
            {busy ? 'Submitting…' : 'Post Order (25 sats)'}
          </button>
        </div>
        {assets && <div className="muted tiny">USDT = Utexo USDT on Bitcoin (RGB), pinned contract: {assets.quoteAsset.assetId.slice(0, 20)}…</div>}
        {msg && <div className={`alert ${msg.kind === 'ok' ? 'alert-ok' : 'alert-error'} small`}>{msg.text}</div>}
      </form>
    </section>
  );
};
