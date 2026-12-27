import React, { useState } from 'react';
import { api, type L402Credentials } from '../api/client';

interface L402UnlockModalProps {
  open: boolean;
  challenge: {
    amountSats: number;
    macaroon: string;
    invoice: string;
    paymentHash: string;
    resource?: string;
    endpoint?: string;
    reason?: string;
  } | null;
  l402Backend: string;
  error: string | null;
  onClose: () => void;
  onUnlocked: (creds: L402Credentials) => void;
}

export const L402UnlockModal: React.FC<L402UnlockModalProps> = ({
  open,
  challenge,
  l402Backend,
  error,
  onClose,
  onUnlocked,
}) => {
  const [preimage, setPreimage] = useState('');
  const [macaroonInput, setMacaroonInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  if (!open) return null;

  const handleMockPay = async () => {
    if (!challenge) return;
    setBusy(true);
    setLocalError(null);
    try {
      const paid = await api.mockPay(challenge.paymentHash);
      onUnlocked({ macaroon: challenge.macaroon, preimage: paid.preimage });
      setPreimage('');
      setMacaroonInput('');
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : 'Mock payment failed');
    } finally {
      setBusy(false);
    }
  };

  const handleManualUnlock = () => {
    const mac = macaroonInput.trim() || challenge?.macaroon || '';
    const pre = preimage.trim().toLowerCase();
    if (!mac || !/^[0-9a-f]{64}$/.test(pre)) {
      setLocalError('Provide a valid macaroon and a 64-character hex preimage.');
      return;
    }
    onUnlocked({ macaroon: mac, preimage: pre });
    setPreimage('');
    setMacaroonInput('');
    setLocalError(null);
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h3>🔒 L402 Payment Required</h3>
          <button className="btn btn-ghost btn-sm" onClick={onClose}>✕</button>
        </div>

        <p className="muted small">
          This resource is protected by the L402 paywall. Pay the Lightning invoice to receive the preimage
          and access the requested endpoint.
        </p>

        {challenge ? (
          <div className="l402-box">
            <div className="kv">
              <span>Resource</span>
              <strong className="mono">{challenge.endpoint ?? challenge.resource}</strong>
            </div>
            <div className="kv">
              <span>Amount</span>
              <strong className="text-orange">{challenge.amountSats} sats</strong>
            </div>
            {challenge.reason && challenge.reason !== 'payment_required' && (
              <div className="alert alert-warn small">Re-issued invoice reason: {challenge.reason}</div>
            )}
            <div className="field">
              <label>BOLT11 Invoice</label>
              <textarea readOnly rows={3} value={challenge.invoice} className="mono small" />
            </div>
            <div className="field">
              <label>Macaroon (Base64URL)</label>
              <textarea readOnly rows={2} value={challenge.macaroon} className="mono small" />
            </div>
          </div>
        ) : (
          <div className="l402-box">
            <p className="small">Enter an existing L402 credential pair to pre-authorize API calls.</p>
            <div className="field">
              <label>Macaroon</label>
              <input value={macaroonInput} onChange={(e) => setMacaroonInput(e.target.value)} placeholder="eyJ2Ijox..." className="mono" />
            </div>
          </div>
        )}

        {l402Backend === 'mock' && challenge && (
          <div className="dev-pay-banner">
            <strong>Dev Mode (L402_BACKEND=mock)</strong>
            <span>Simulate paying the invoice without Lightning funds:</span>
            <button className="btn btn-primary" onClick={handleMockPay} disabled={busy}>
              {busy ? 'Paying…' : `⚡ Pay ${challenge.amountSats} sats (Mock)`}
            </button>
          </div>
        )}

        <div className="field">
          <label>Or paste payment preimage (after paying invoice externally)</label>
          <input
            value={preimage}
            onChange={(e) => setPreimage(e.target.value)}
            placeholder="64 hex characters"
            className="mono"
          />
        </div>

        {(error || localError) && <div className="alert alert-error">{error || localError}</div>}

        <div className="modal-actions">
          <button className="btn btn-ghost" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" onClick={handleManualUnlock}>
            Unlock with Preimage
          </button>
        </div>
      </div>
    </div>
  );
};
