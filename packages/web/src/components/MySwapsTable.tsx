import React, { useEffect, useState } from 'react';
import { api } from '../api/client';
import type { TrackedSwap, SwapState } from '../types';

const STATE_BADGE: Record<SwapState, string> = {
  OPEN: 'pill-blue',
  MATCHED: 'pill-purple',
  EXECUTING: 'pill-orange',
  SETTLED: 'pill-green',
  EXPIRED: 'pill-neutral',
  FAILED: 'pill-red',
};

function formatCountdown(ms: number): string {
  if (ms <= 0) return '00:00:00';
  const totalSec = Math.floor(ms / 1000);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

interface MySwapsTableProps {
  swaps: TrackedSwap[];
  refreshTrigger: number;
}

export const MySwapsTable: React.FC<MySwapsTableProps> = ({ swaps, refreshTrigger }) => {
  const [now, setNow] = useState(Date.now());
  const [filterState, setFilterState] = useState<'ALL' | SwapState>('ALL');
  const [selected, setSelected] = useState<TrackedSwap | null>(null);

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  // Keep selected swap in sync with live updates.
  useEffect(() => {
    if (!selected) return;
    const updated = swaps.find((s) => s.id === selected.id);
    if (updated) setSelected(updated);
  }, [swaps, selected, refreshTrigger]);

  const filtered = filterState === 'ALL' ? swaps : swaps.filter((s) => s.state === filterState);

  const inspect = async (id: string) => {
    try {
      const res = await api.get<{ swap: TrackedSwap }>(`/api/swaps/${encodeURIComponent(id)}`, { silent402: true });
      setSelected(res.swap);
    } catch {
      const local = swaps.find((s) => s.id === id);
      if (local) setSelected(local);
    }
  };

  return (
    <section className="card">
      <div className="card-header">
        <div className="card-title">
          My Swaps &amp; Atomic Tracking{' '}
          <span className="pair-sub">{swaps.length} tracked</span>
        </div>
        <select value={filterState} onChange={(e) => setFilterState(e.target.value as 'ALL' | SwapState)} className="sm-select">
          <option value="ALL">All states</option>
          {Object.keys(STATE_BADGE).map((s) => (
            <option key={s} value={s}>{s}</option>
          ))}
        </select>
      </div>

      {filtered.length === 0 ? (
        <div className="empty-state small">
          <span className="muted">No swaps tracked yet. Request an RFQ quote or accept a swapstring to begin.</span>
        </div>
      ) : (
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>State</th>
                <th>Direction</th>
                <th>BTC (sats)</th>
                <th>USDT</th>
                <th>Countdown</th>
                <th>Mode</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((s) => {
                const isBtcFrom = s.fromAsset === null;
                // For taker/maker records, qty_from BTC is msat, for display derive BTC sats and USDT display.
                const btcQtyMsat = isBtcFrom ? s.qtyFrom : s.qtyTo;
                const usdtRaw = isBtcFrom ? s.qtyTo : s.qtyFrom;
                const btcSats = Math.floor(btcQtyMsat / 1000);
                const remaining = s.expiresAt - now;
                return (
                  <tr key={s.id}>
                    <td><span className={`pill ${STATE_BADGE[s.state] ?? 'pill-neutral'}`}>{s.state}</span></td>
                    <td>{isBtcFrom ? 'BTC → USDT' : 'USDT → BTC'}</td>
                    <td className="mono">{btcSats.toLocaleString()}</td>
                    <td className="mono">{(usdtRaw / 1e6).toFixed(2)}</td>
                    <td className={`mono ${remaining <= 0 ? 'muted' : 'text-orange'}`}>
                      {s.state === 'SETTLED' ? 'DONE' : formatCountdown(remaining)}
                    </td>
                    <td className="small muted">{s.mode}</td>
                    <td>
                      <button className="btn btn-ghost btn-xs" onClick={() => inspect(s.id)}>Timeline</button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {selected && (
        <div className="timeline-box">
          <div className="timeline-header">
            <strong>State Machine Timeline · <span className="mono small">{selected.id.slice(0, 16)}…</span></strong>
            <button className="btn btn-ghost btn-xs" onClick={() => setSelected(null)}>Close</button>
          </div>
          {selected.error && <div className="alert alert-error small">{selected.error}</div>}
          <div className="timeline">
            {selected.history.map((h, i) => (
              <div key={`${h.at}-${i}`} className="timeline-item">
                <span className={`pill ${STATE_BADGE[h.state]}`}>{h.state}</span>
                <span className="muted small">{new Date(h.at).toLocaleTimeString()}</span>
                <span className="small">{h.detail ?? ''}</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  );
};
