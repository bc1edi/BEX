import React, { useState } from 'react';
import type { MainnetSnapshot } from '../types';

interface MainnetStatusBarProps {
  status: MainnetSnapshot | null;
  error: string | null;
  onRefresh: () => void;
  refreshing: boolean;
}

const STATE_ORDER = ['MONITORING', 'ONCHAIN_READY', 'FULL_LN_MAINNET'] as const;

export const MainnetStatusBar: React.FC<MainnetStatusBarProps> = ({
  status,
  error,
  onRefresh,
  refreshing,
}) => {
  const [copied, setCopied] = useState(false);

  const copyAssetId = async () => {
    if (!status?.pinnedAsset.assetId) return;
    try {
      await navigator.clipboard.writeText(status.pinnedAsset.assetId);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // ignore clipboard failure
    }
  };

  const activeIdx = status ? STATE_ORDER.indexOf(status.state) : 0;

  return (
    <section className="card status-card">
      <div className="card-header">
        <div className="card-title">
          <span className="dot dot-orange" /> Mainnet Readiness &amp; Utexo USDT Status
          <span className="public-tag">PUBLIC · FREE (0 sats)</span>
        </div>
        <button className="btn btn-ghost btn-sm" onClick={onRefresh} disabled={refreshing}>
          {refreshing ? 'Refreshing…' : '↻ Refresh'}
        </button>
      </div>

      {error && <div className="alert alert-warn">Mainnet status unavailable: {error}</div>}

      {!status ? (
        <div className="muted">Loading mainnet status…</div>
      ) : (
        <>
          <div className="readiness-steps">
            {STATE_ORDER.map((s, idx) => (
              <div
                key={s}
                className={`step ${idx === activeIdx ? 'step-active' : ''} ${idx < activeIdx ? 'step-done' : ''}`}
              >
                <div className="step-num">{idx + 1}</div>
                <div>
                  <div className="step-name">{s}</div>
                  <div className="step-desc">
                    {s === 'MONITORING'
                      ? 'Supply = 0 · Monitoring genesis'
                      : s === 'ONCHAIN_READY'
                        ? 'Supply > 0 · On-chain RGB'
                        : 'Lightning atomic swaps live'}
                  </div>
                </div>
              </div>
            ))}
          </div>

          <div className="status-grid">
            <div className="status-item wide">
              <div className="label">Pinned USDT Asset ID (Utexo USDTBitcoin · Official Contract)</div>
              <div className="value mono wrap">
                {status.pinnedAsset.assetId}
                <button className="btn btn-ghost btn-xs" onClick={copyAssetId}>
                  {copied ? '✓ Copied' : 'Copy'}
                </button>
              </div>
            </div>
            <div className="status-item">
              <div className="label">Schema / Precision</div>
              <div className="value">
                {status.pinnedAsset.schemaReported ?? status.pinnedAsset.schema} ·{' '}
                {status.pinnedAsset.precisionReported ?? status.pinnedAsset.precision} dec
                {status.pinnedAsset.metadataVerified === false && (
                  <span className="tag-warn" title={status.pinnedAsset.metadataError ?? ''}> (RLN :3012 unreachable)</span>
                )}
              </div>
            </div>
            <div className="status-item">
              <div className="label">Circulating Supply</div>
              <div className="value mono">
                {status.pinnedAsset.knownCirculatingSupply ?? status.pinnedAsset.initialSupply ?? '—'}{' '}
                <span className={`pill ${status.pinnedAsset.supplyPositive ? 'pill-green' : 'pill-orange'}`}>
                  {status.pinnedAsset.supplyPositive ? '&gt; 0' : '0 (Genesis)'}
                </span>
              </div>
            </div>
            <div className="status-item">
              <div className="label">RLN Mainnet (:3012) Lightning</div>
              <div className="value">
                {status.rlnMainnet.lightningSupported === true ? (
                  <span className="text-green">ENABLED</span>
                ) : status.rlnMainnet.lightningSupported === false ? (
                  <span className="text-orange" title={status.rlnMainnet.lightningReason ?? ''}>
                    {status.rlnMainnet.lightningReason === 'LightningUnsupportedOnMainnet'
                      ? 'LightningUnsupportedOnMainnet'
                      : 'LN Disabled'}
                  </span>
                ) : (
                  <span className="muted">Node offline / unknown</span>
                )}
              </div>
            </div>
            <div className="status-item">
              <div className="label">Bitcoin Core</div>
              <div className="value">
                {status.chain.ok ? (
                  <>
                    Block <strong className="mono">{status.chain.blocks?.toLocaleString()}</strong>
                    <span className="muted"> ({status.chain.chain})</span>
                  </>
                ) : (
                  <span className="text-red">Offline</span>
                )}
              </div>
            </div>
            <div className="status-item">
              <div className="label">Fees (sat/vB)</div>
              <div className="value mono">
                {status.mempool.ok && status.mempool.fees
                  ? `fast ${status.mempool.fees.fastestFee} · ~30m ${status.mempool.fees.halfHourFee} · 1h ${status.mempool.fees.hourFee}`
                  : '—'}
              </div>
            </div>
            <div className="status-item">
              <div className="label">electrs Indexer (:50001)</div>
              <div className="value">
                {status.electrs.ok ? (
                  <span className="text-green">{status.electrs.version}</span>
                ) : (
                  <span className="text-red">Offline</span>
                )}
              </div>
            </div>
          </div>
        </>
      )}
    </section>
  );
};
