import React, { useCallback, useEffect, useRef, useState } from 'react';
import { api, L402RequiredError, type L402Credentials } from './api/client';
import type { MainnetSnapshot, OrderBookSnapshot, TrackedSwap, AssetsInfo } from './types';
import { Header } from './components/Header';
import { MainnetStatusBar } from './components/MainnetStatusBar';
import { L402UnlockModal } from './components/L402UnlockModal';
import { OrderbookPanel } from './components/OrderbookPanel';
import { SwapPanel } from './components/SwapPanel';
import { MySwapsTable } from './components/MySwapsTable';

interface ChallengeState {
  amountSats: number;
  macaroon: string;
  invoice: string;
  paymentHash: string;
  resource?: string;
  endpoint?: string;
  reason?: string;
}

export const App: React.FC = () => {
  const [mainnetStatus, setMainnetStatus] = useState<MainnetSnapshot | null>(null);
  const [mainnetError, setMainnetError] = useState<string | null>(null);
  const [statusRefreshing, setStatusRefreshing] = useState(false);
  const [swapMode, setSwapMode] = useState<string>('mock');
  const [l402Backend, setL402Backend] = useState<string>('mock');
  const [apiConnected, setApiConnected] = useState(false);
  const [wsConnected, setWsConnected] = useState(false);

  const [autoPay, setAutoPay] = useState(false);
  const autoPayRef = useRef(false);
  useEffect(() => {
    autoPayRef.current = autoPay;
    api.setAutoPayHandler(() => autoPayRef.current);
  }, [autoPay]);

  const [modalOpen, setModalOpen] = useState(false);
  const [challenge, setChallenge] = useState<ChallengeState | null>(null);
  const [modalError, setModalError] = useState<string | null>(null);
  const retryActionRef = useRef<((creds: L402Credentials) => Promise<unknown>) | null>(null);
  const onRetrySuccessRef = useRef<(() => void) | null>(null);

  const [orderbook, setOrderbook] = useState<OrderBookSnapshot | null>(null);
  const [assets, setAssets] = useState<AssetsInfo | null>(null);
  const [swaps, setSwaps] = useState<TrackedSwap[]>([]);
  const [swapsRefresh, setSwapsRefresh] = useState(0);
  const [, setUnlockedTick] = useState(0);
  const [hasToken, setHasToken] = useState(false);

  useEffect(() => {
    api.setUnlockHandler((err: L402RequiredError) => {
      setChallenge({
        amountSats: err.challenge.amountSats,
        macaroon: err.challenge.macaroon,
        invoice: err.challenge.invoice,
        paymentHash: err.challenge.paymentHash,
        ...(err.challenge.resource ? { resource: err.challenge.resource } : {}),
        ...(err.challenge.endpoint ? { endpoint: err.challenge.endpoint } : {}),
        ...(err.challenge.reason ? { reason: err.challenge.reason } : {}),
      });
      setModalError(null);
      retryActionRef.current = err.retry;
      setModalOpen(true);
    });
  }, []);

  const fetchMainnetStatus = useCallback(async () => {
    try {
      const res = await fetch('/api/mainnet-status');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as MainnetSnapshot & { swapMode?: string; l402Backend?: string };
      setMainnetStatus(data);
      setMainnetError(null);
      if (data.swapMode) setSwapMode(data.swapMode);
      setApiConnected(true);
    } catch (err) {
      setApiConnected(false);
      setMainnetError(err instanceof Error ? err.message : 'Cannot reach BEX server');
    } finally {
      setStatusRefreshing(false);
    }
  }, []);

  const fetchHealthBackend = useCallback(async () => {
    try {
      const res = await fetch('/api/health');
      const data = (await res.json()) as { l402Backend?: string; swapMode?: string };
      if (data.l402Backend) {
        setL402Backend(data.l402Backend);
        api.setBackendName(data.l402Backend);
      }
      if (data.swapMode) setSwapMode(data.swapMode);
    } catch {
      // ignore
    }
  }, []);

  // Background refresh of already-unlocked resources (never triggers modal popups).
  const refreshUnlockedFeeds = useCallback(async () => {
    if (api.hasResourceCredential('api-read')) {
      try {
        const book = await api.get<OrderBookSnapshot>('/api/orderbook', { silent402: true });
        setOrderbook(book);
      } catch {
        // ignore
      }
      try {
        const a = await api.get<AssetsInfo>('/api/assets', { silent402: true });
        setAssets(a);
      } catch {
        // ignore
      }
      try {
        const s = await api.get<{ swaps: TrackedSwap[] }>('/api/swaps', { silent402: true });
        setSwaps(s.swaps);
      } catch {
        // ignore
      }
    }
  }, []);

  const refreshSwapsOnly = useCallback(async () => {
    const silent = !autoPayRef.current;
    if (api.hasResourceCredential('api-read') || !silent) {
      try {
        const s = await api.get<{ swaps: TrackedSwap[] }>('/api/swaps', { silent402: silent });
        setSwaps(s.swaps);
      } catch {
        // ignore (402 silent or other non-fatal read errors)
      }
      try {
        const book = await api.get<OrderBookSnapshot>('/api/orderbook', { silent402: silent });
        setOrderbook(book);
      } catch {
        // ignore
      }
    }
  }, []);

  useEffect(() => {
    fetchMainnetStatus();
    fetchHealthBackend();
    const t = setInterval(fetchMainnetStatus, 15_000);
    return () => clearInterval(t);
  }, [fetchMainnetStatus, fetchHealthBackend]);

  useEffect(() => {
    const t = setInterval(() => void refreshUnlockedFeeds(), 15_000);
    return () => clearInterval(t);
  }, [refreshUnlockedFeeds]);

  // WebSocket live streams (public mainnet-status is free; protected channels only with fresh credentials).
  useEffect(() => {
    let ws: WebSocket | null = null;
    let closed = false;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;

    const connect = () => {
      if (closed) return;
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      ws = new WebSocket(`${proto}//${window.location.host}/ws`);
      ws.onopen = () => {
        setWsConnected(true);
        ws?.send(JSON.stringify({ action: 'subscribe', channel: 'mainnet-status' }));
      };
      ws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(ev.data) as { type: string; data?: unknown };
          if (msg.type === 'mainnet-status' && msg.data) {
            const data = msg.data as MainnetSnapshot & { swapMode?: string };
            setMainnetStatus(data);
            if (data.swapMode) setSwapMode(data.swapMode);
            setMainnetError(null);
          } else if (msg.type === 'orderbook' && msg.data) {
            setOrderbook(msg.data as OrderBookSnapshot);
          } else if (msg.type === 'swaps' && Array.isArray(msg.data)) {
            setSwaps(msg.data as TrackedSwap[]);
          }
        } catch {
          // ignore malformed frame
        }
      };
      ws.onclose = () => {
        setWsConnected(false);
        if (!closed) retryTimer = setTimeout(connect, 4000);
      };
      ws.onerror = () => {
        ws?.close();
      };
    };
    connect();
    return () => {
      closed = true;
      if (retryTimer) clearTimeout(retryTimer);
      ws?.close();
    };
  }, []);

  const handleUnlocked = useCallback(
    async (creds: L402Credentials) => {
      setModalError(null);
      try {
        if (retryActionRef.current) {
          await retryActionRef.current(creds);
        }
        setHasToken(api.getCredentials() !== null);
        setModalOpen(false);
        setChallenge(null);
        retryActionRef.current = null;
        setUnlockedTick((n) => n + 1);
        await refreshUnlockedFeeds();
        onRetrySuccessRef.current?.();
        onRetrySuccessRef.current = null;
      } catch (err) {
        if (err instanceof L402RequiredError) {
          setModalError('Credential was rejected or expired — click Pay again for a fresh invoice.');
        } else {
          setModalError(err instanceof Error ? err.message : 'Unlock failed');
        }
      }
    },
    [refreshUnlockedFeeds],
  );

  const handleOpenManualUnlock = () => {
    api.get('/api/orderbook').catch(() => {
      // Handled by unlockHandler modal.
    });
  };

  return (
    <div className="app-shell">
      <Header
        swapMode={swapMode}
        l402Backend={l402Backend}
        autoPay={autoPay}
        onToggleAutoPay={setAutoPay}
        connected={apiConnected}
        wsConnected={wsConnected}
        hasUnlockToken={hasToken}
        onOpenL402={handleOpenManualUnlock}
      />

      <main className="container">
        <MainnetStatusBar
          status={mainnetStatus}
          error={mainnetError}
          refreshing={statusRefreshing}
          onRefresh={() => {
            setStatusRefreshing(true);
            void fetchMainnetStatus();
          }}
        />

        <div className="main-grid">
          <OrderbookPanel
            book={orderbook}
            assets={assets}
            onOrderCreated={() => {
              void refreshSwapsOnly();
            }}
          />
          <SwapPanel
            onSwapExecuted={() => {
              void refreshSwapsOnly();
              setSwapsRefresh((n) => n + 1);
            }}
          />
        </div>

        <MySwapsTable swaps={swaps} refreshTrigger={swapsRefresh} />

        <footer className="footer">
          <span>BEX — Bitcoin / USDT DEX · Utexo USDT on Bitcoin (RGB) · Non-custodial atomic swaps + MM RFQ</span>
          <span className="mono small">Asset ID: rgb:k5Xrr3uw-jJ38RVZ-dDWbmiW-4qBqh9i-uUR4V7X-R_yHB58</span>
        </footer>
      </main>

      <L402UnlockModal
        open={modalOpen}
        challenge={challenge}
        l402Backend={l402Backend}
        error={modalError}
        onClose={() => {
          setModalOpen(false);
          setModalError(null);
          retryActionRef.current = null;
        }}
        onUnlocked={(creds) => void handleUnlocked(creds)}
      />
    </div>
  );
};

export default App;
