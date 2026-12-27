import React from 'react';
import type { SwapMode } from '../types';

interface HeaderProps {
  swapMode: SwapMode | string;
  l402Backend: string;
  autoPay: boolean;
  onToggleAutoPay: (value: boolean) => void;
  connected: boolean;
  wsConnected: boolean;
  hasUnlockToken: boolean;
  onOpenL402: () => void;
}

const MODE_LABELS: Record<string, { label: string; cls: string }> = {
  mock: { label: 'MOCK SWAP', cls: 'badge-mock' },
  'rln-testnet': { label: 'RLN TESTNET', cls: 'badge-testnet' },
  'rln-mainnet': { label: 'RLN MAINNET', cls: 'badge-mainnet' },
};

export const Header: React.FC<HeaderProps> = ({
  swapMode,
  l402Backend,
  autoPay,
  onToggleAutoPay,
  connected,
  wsConnected,
  hasUnlockToken,
  onOpenL402,
}) => {
  const mode = MODE_LABELS[swapMode] ?? { label: swapMode.toUpperCase(), cls: 'badge-mock' };
  return (
    <header className="header">
      <div className="brand">
        <div className="brand-mark">₿</div>
        <div>
          <div className="brand-title">BEX</div>
          <div className="brand-subtitle">BTC / USDTBitcoin · Non-Custodial RGB DEX</div>
        </div>
      </div>

      <div className="header-badges">
        <span className={`badge ${mode.cls}`} title="Swap execution adapter mode">
          ● {mode.label}
        </span>
        <span className="badge badge-l402" title="L402 paywall backend">
          L402 · {l402Backend.toUpperCase()}
        </span>
        <span className={`badge ${connected ? 'badge-ok' : 'badge-warn'}`}>
          API {connected ? 'ONLINE' : 'OFFLINE'}
        </span>
        <span className={`badge ${wsConnected ? 'badge-ok' : 'badge-neutral'}`}>
          WS {wsConnected ? 'LIVE' : 'POLLING'}
        </span>
      </div>

      <div className="header-actions">
        <label className="toggle-label" title="Automatically pay mock L402 invoices in dev (never active with real LND/RLN backends)">
          <input
            type="checkbox"
            checked={autoPay}
            disabled={l402Backend !== 'mock'}
            onChange={(e) => onToggleAutoPay(e.target.checked)}
          />
          Dev Auto-Pay L402
        </label>
        <button className="btn btn-outline btn-sm" onClick={onOpenL402}>
          {hasUnlockToken ? '🔓 L402 Active' : '🔒 Unlock L402'}
        </button>
      </div>
    </header>
  );
};
