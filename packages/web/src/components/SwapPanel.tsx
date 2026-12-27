import React, { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { api } from '../api/client';
import type { SwapQuote, TrackedSwap, DecodedSwapInfo } from '../types';

interface SwapPanelProps {
  onSwapExecuted: () => void;
}

export const SwapPanel: React.FC<SwapPanelProps> = ({ onSwapExecuted }) => {
  const [tab, setTab] = useState<'rfq' | 'swapstring'>('rfq');
  const [direction, setDirection] = useState<'btc_to_usdt' | 'usdt_to_btc'>('usdt_to_btc');
  const [amount, setAmount] = useState('100');
  const [spotOverride, setSpotOverride] = useState('');
  const [slippageBps, setSlippageBps] = useState('100');
  const [quote, setQuote] = useState<SwapQuote | null>(null);
  const [lastSwap, setLastSwap] = useState<TrackedSwap | null>(null);
  const [swapstringInput, setSwapstringInput] = useState('');
  const [decoded, setDecoded] = useState<DecodedSwapInfo | null>(null);
  const [takerPubkey, setTakerPubkey] = useState('');
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    const ss = lastSwap?.swapstring || '';
    if (!ss) {
      setQrDataUrl(null);
      return;
    }
    QRCode.toDataURL(ss, { margin: 1, width: 180, color: { dark: '#f7931a', light: '#12161f' } })
      .then(setQrDataUrl)
      .catch(() => setQrDataUrl(null));
  }, [lastSwap?.swapstring]);

  const requestQuote = async () => {
    setBusy(true);
    setFeedback(null);
    setQuote(null);
    try {
      const body: Record<string, unknown> = {
        direction,
        maxSlippageBps: Number(slippageBps),
      };
      if (direction === 'btc_to_usdt') {
        body.amountBtc = amount;
      } else {
        body.amountUsdt = amount;
      }
      if (spotOverride.trim()) body.spotPriceUsdtPerBtc = spotOverride.trim();
      const res = await api.post<{ quote: SwapQuote }>('/api/swaps/quote', body, {
        onRetrySuccess: (data) => {
          setQuote(data.quote);
          setFeedback(null);
        },
      });
      setQuote(res.quote);
    } catch (err) {
      if (err instanceof Error && err.name === 'L402RequiredError') {
        setFeedback({ kind: 'ok', text: 'L402 invoice ready: complete payment in the popup — quote will appear automatically.' });
      } else {
        setFeedback({ kind: 'err', text: err instanceof Error ? err.message : 'Quote failed' });
      }
    } finally {
      setBusy(false);
    }
  };

  const acceptQuote = async () => {
    if (!quote) return;
    setBusy(true);
    setFeedback(null);
    try {
      const payload = {
        quoteId: quote.quoteId,
        ...(takerPubkey.trim() ? { takerPubkey: takerPubkey.trim() } : {}),
      };
      const res = await api.post<{ swap: TrackedSwap }>('/api/swaps/accept', payload, {
        onRetrySuccess: (data) => {
          setLastSwap(data.swap);
          setQuote(null);
          setFeedback({ kind: 'ok', text: `Swap accepted → state ${data.swap.state}` });
          onSwapExecuted();
        },
      });
      setLastSwap(res.swap);
      setQuote(null);
      setFeedback({ kind: 'ok', text: `Swap accepted → state ${res.swap.state}` });
      onSwapExecuted();
    } catch (err) {
      setFeedback({
        kind: err instanceof Error && err.name === 'L402RequiredError' ? 'ok' : 'err',
        text:
          err instanceof Error && err.name === 'L402RequiredError'
            ? 'L402 invoice ready: complete payment in the popup — swap will execute automatically.'
            : err instanceof Error
              ? err.message
              : 'Accept failed',
      });
    } finally {
      setBusy(false);
    }
  };

  const decodeString = async () => {
    setBusy(true);
    setFeedback(null);
    setDecoded(null);
    try {
      const res = await api.post<{ decoded: DecodedSwapInfo }>('/api/swaps/decode', {
        swapstring: swapstringInput.trim(),
      }, {
        onRetrySuccess: (data) => {
          setDecoded(data.decoded);
          setFeedback({ kind: 'ok', text: 'Swapstring valid — asset pinning verified.' });
        },
      });
      setDecoded(res.decoded);
      setFeedback({ kind: 'ok', text: 'Swapstring valid — asset pinning verified.' });
    } catch (err) {
      setFeedback({
        kind: err instanceof Error && err.name === 'L402RequiredError' ? 'ok' : 'err',
        text:
          err instanceof Error && err.name === 'L402RequiredError'
            ? 'L402 invoice ready: complete payment in the popup — swapstring will be decoded automatically.'
            : err instanceof Error
              ? err.message
              : 'Invalid swapstring',
      });
    } finally {
      setBusy(false);
    }
  };

  const acceptString = async () => {
    setBusy(true);
    setFeedback(null);
    try {
      const payload = {
        swapstring: swapstringInput.trim(),
        ...(takerPubkey.trim() ? { takerPubkey: takerPubkey.trim() } : {}),
      };
      const res = await api.post<{ swap: TrackedSwap }>('/api/swaps/accept', payload, {
        onRetrySuccess: (data) => {
          setLastSwap(data.swap);
          setFeedback({ kind: 'ok', text: `Atomic swap submitted → state ${data.swap.state}` });
          onSwapExecuted();
        },
      });
      setLastSwap(res.swap);
      setFeedback({ kind: 'ok', text: `Atomic swap submitted → state ${res.swap.state}` });
      onSwapExecuted();
    } catch (err) {
      setFeedback({
        kind: err instanceof Error && err.name === 'L402RequiredError' ? 'ok' : 'err',
        text:
          err instanceof Error && err.name === 'L402RequiredError'
            ? 'L402 invoice ready: complete payment in the popup — swap will be accepted automatically.'
            : err instanceof Error
              ? err.message
              : 'Failed to accept swapstring',
      });
    } finally {
      setBusy(false);
    }
  };

  const copySwapstring = async () => {
    if (!lastSwap?.swapstring) return;
    try {
      await navigator.clipboard.writeText(lastSwap.swapstring);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // ignore
    }
  };

  return (
    <section className="card">
      <div className="card-header">
        <div className="card-title">Swap / RFQ Terminal</div>
        <div className="filter-tabs">
          <button className={`tab-btn ${tab === 'rfq' ? 'active' : ''}`} onClick={() => setTab('rfq')}>RFQ Quote</button>
          <button className={`tab-btn ${tab === 'swapstring' ? 'active' : ''}`} onClick={() => setTab('swapstring')}>Atomic Swapstring</button>
        </div>
      </div>

      {tab === 'rfq' ? (
        <div className="swap-body">
          <div className="dir-toggle">
            <button
              className={`btn ${direction === 'usdt_to_btc' ? 'btn-buy-active' : 'btn-ghost'}`}
              onClick={() => {
                setDirection('usdt_to_btc');
                setAmount('100');
                setQuote(null);
              }}
            >
              Buy BTC (Pay USDT)
            </button>
            <button
              className={`btn ${direction === 'btc_to_usdt' ? 'btn-sell-active' : 'btn-ghost'}`}
              onClick={() => {
                setDirection('btc_to_usdt');
                setAmount('0.001');
                setQuote(null);
              }}
            >
              Sell BTC (Receive USDT)
            </button>
          </div>

          <div className="field">
            <label>{direction === 'usdt_to_btc' ? 'Amount in USDT (6 dec base units on-chain)' : 'Amount in BTC (1 BTC = 100,000,000 sats)'}</label>
            <input value={amount} onChange={(e) => { setAmount(e.target.value); setQuote(null); }} />
          </div>

          <div className="field-row">
            <div className="field">
              <label>Max Slippage (bps)</label>
              <input value={slippageBps} onChange={(e) => setSlippageBps(e.target.value)} />
            </div>
            <div className="field">
              <label>Spot Override (USDT/BTC, optional)</label>
              <input value={spotOverride} onChange={(e) => setSpotOverride(e.target.value)} placeholder="e.g. 90000" />
            </div>
          </div>

          <button className="btn btn-primary full" onClick={requestQuote} disabled={busy}>
            {busy ? 'Requesting Quote…' : 'Get RFQ Quote (50 sats L402)'}
          </button>

          {quote && (
            <div className="quote-box">
              <div className="quote-title">Quote Ready · Expires {new Date(quote.expiresAt).toLocaleTimeString()}</div>
              <div className="kv"><span>You pay (approx)</span><strong>{quote.direction === 'usdt_to_btc' ? `${(Number(quote.usdtBaseUnits) / 1e6).toFixed(6)} USDT` : `${(Number(quote.btcSats) / 1e8).toFixed(8)} BTC`}</strong></div>
              <div className="kv"><span>You receive (approx)</span><strong className="text-green">{quote.direction === 'usdt_to_btc' ? `${(Number(quote.btcSats) / 1e8).toFixed(8)} BTC` : `${(Number(quote.usdtBaseUnits) / 1e6).toFixed(6)} USDT`}</strong></div>
              <div className="kv"><span>Rate</span><span className="mono">{quote.effectivePriceUsdtPerBtc} USDT/BTC</span></div>
              <div className="kv"><span>Network fee est.</span><span className="mono">{quote.estimatedNetworkFeeSats} sats (@{quote.feeRateSatVb} sat/vB)</span></div>
              <div className="field" style={{ marginTop: 8 }}>
                <input
                  value={takerPubkey}
                  onChange={(e) => setTakerPubkey(e.target.value)}
                  placeholder="Optional taker_pubkey (66 hex chars) for real RLN makerexecute"
                  className="mono small"
                />
              </div>
              <button className="btn btn-buy-active full" onClick={acceptQuote} disabled={busy}>
                {busy ? 'Executing…' : 'Accept Quote & Execute Atomic Swap'}
              </button>
            </div>
          )}
        </div>
      ) : (
        <div className="swap-body">
          <div className="field">
            <label>Paste Atomic Swapstring (qty_from/from/qty_to/to/expiry/hash)</label>
            <textarea
              rows={4}
              className="mono small"
              value={swapstringInput}
              onChange={(e) => setSwapstringInput(e.target.value)}
              placeholder="30000/rgb:k5Xrr3uw-.../500000/btc/1735400000/a1b2..."
            />
          </div>
          <div className="field">
            <input
              value={takerPubkey}
              onChange={(e) => setTakerPubkey(e.target.value)}
              placeholder="Optional taker_pubkey for RLN execution"
              className="mono small"
            />
          </div>
          <div className="btn-row">
            <button className="btn btn-outline" onClick={decodeString} disabled={busy || !swapstringInput.trim()}>
              Decode &amp; Verify (10 sats)
            </button>
            <button className="btn btn-primary" onClick={acceptString} disabled={busy || !swapstringInput.trim()}>
              Accept as Taker
            </button>
          </div>

          {decoded && (
            <div className="quote-box small">
              <div className="quote-title">Decoded Swap {decoded.expired ? '(EXPIRED)' : '(Valid Time Window)'}</div>
              <div className="kv"><span>From</span><span className="mono">{decoded.from.displayAmount} {decoded.from.isBtc ? 'BTC' : 'USDT'}</span></div>
              <div className="kv"><span>To</span><span className="mono">{decoded.to.displayAmount} {decoded.to.isBtc ? 'BTC' : 'USDT'}</span></div>
              <div className="kv"><span>Payment Hash</span><span className="mono wrap">{decoded.paymentHash}</span></div>
              <div className="kv"><span>Expiry</span><span>{new Date(decoded.expiry * 1000).toLocaleString()}</span></div>
            </div>
          )}
        </div>
      )}

      {feedback && <div className={`alert ${feedback.kind === 'ok' ? 'alert-ok' : 'alert-error'} small`}>{feedback.text}</div>}

      {lastSwap?.swapstring && (
        <div className="swapstring-result">
          <div className="result-label">Generated Atomic Swapstring</div>
          <div className="swapstring-flex">
            <div className="mono small wrap swapstring-text">{lastSwap.swapstring}</div>
            {qrDataUrl && <img src={qrDataUrl} alt="Swapstring QR" className="qr-img" />}
          </div>
          <button className="btn btn-ghost btn-sm" onClick={copySwapstring}>
            {copied ? '✓ Copied!' : '⧉ Copy swapstring'}
          </button>
        </div>
      )}
    </section>
  );
};
