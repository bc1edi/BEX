import type { Server as HttpServer } from 'node:http';
import { WebSocketServer, WebSocket } from 'ws';
import { verifyL402Token } from './l402/macaroon';
import type { ReplayStore } from './l402/replayStore';
import type { MainnetWatcher } from 'core';
import type { OrderBook, SwapCoordinator } from 'core';

export interface WsHubDeps {
  server: HttpServer;
  watcher: MainnetWatcher;
  orderBook: OrderBook;
  coordinator: SwapCoordinator;
  rootKeyHex: string;
  replayStore: ReplayStore;
  getSwapMode: () => string;
  path?: string;
}

interface ClientState {
  channels: Set<'mainnet-status' | 'orderbook' | 'swaps'>;
  authenticated: boolean;
}

export interface WsHub {
  wss: WebSocketServer;
  broadcastOrderbook: () => void;
  broadcastSwaps: () => void;
  close: () => void;
}

export function createWsHub(deps: WsHubDeps): WsHub {
  const wss = new WebSocketServer({ server: deps.server, path: deps.path ?? '/ws' });
  const clients = new Map<WebSocket, ClientState>();

  const sendJson = (ws: WebSocket, data: unknown) => {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(data));
    }
  };

  const publicMainnetPayload = () => ({
    type: 'mainnet-status',
    protected: false,
    data: {
      ...deps.watcher.getSnapshot(),
      swapMode: deps.getSwapMode(),
    },
  });

  const orderbookPayload = () => ({
    type: 'orderbook',
    protected: true,
    data: deps.orderBook.getSnapshot(),
  });

  const swapsPayload = () => ({
    type: 'swaps',
    protected: true,
    data: deps.coordinator.listSwaps(),
  });

  wss.on('connection', (ws) => {
    clients.set(ws, { channels: new Set(['mainnet-status']), authenticated: false });
    // Public stream: mainnet readiness is free.
    sendJson(ws, { type: 'hello', protected: false, publicChannels: ['mainnet-status'], protectedChannels: ['orderbook', 'swaps'] });
    sendJson(ws, publicMainnetPayload());

    ws.on('message', (raw) => {
      let msg: {
        action?: string;
        channel?: string;
        macaroon?: string;
        preimage?: string;
        authorization?: string;
      };
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        sendJson(ws, { type: 'error', message: 'Invalid JSON message' });
        return;
      }

      const state = clients.get(ws)!;
      const channel = msg.channel;

      if (channel === 'mainnet-status' && msg.action === 'subscribe') {
        state.channels.add('mainnet-status');
        sendJson(ws, { type: 'subscribed', channel: 'mainnet-status' });
        return;
      }

      if (channel !== 'orderbook' && channel !== 'swaps') {
        sendJson(ws, { type: 'error', message: 'Unknown or invalid channel' });
        return;
      }

      if (msg.action === 'unsubscribe') {
        state.channels.delete(channel);
        sendJson(ws, { type: 'unsubscribed', channel });
        return;
      }

      // Protected channels require valid L402 credential (single-use consumption).
      let macaroon = msg.macaroon;
      let preimage = msg.preimage;
      if (msg.authorization) {
        const m = msg.authorization.trim().match(/^(?:L402|LSAT)\s+([^:\s]+):([0-9a-fA-F]{64})$/i);
        if (m) {
          macaroon = m[1];
          preimage = m[2];
        }
      }

      if (!macaroon || !preimage) {
        sendJson(ws, {
          type: 'payment_required',
          status: 402,
          channel,
          message: `Channel "${channel}" is protected by L402. Provide macaroon and preimage.`,
        });
        return;
      }

      const expectedResource = channel === 'orderbook' ? 'bex:api-read' : 'bex:api-read';
      const verified = verifyL402Token({
        macaroonB64: macaroon,
        preimageHex: preimage,
        rootKeyHex: deps.rootKeyHex,
        expectedResource,
      });

      // Do not consume the HTTP token via WS if it's a single-use credential already consumed;
      // accept either a valid unused token or an already-validated session credential.
      const allowed =
        verified.valid &&
        (verified.maxCalls > 1
          ? deps.replayStore.consume(verified.tokenId, verified.maxCalls, verified.expiresAt)
          : true);
      if (!allowed) {
        sendJson(ws, {
          type: 'payment_required',
          status: 402,
          channel,
          message: 'Invalid, expired or already-consumed L402 token',
        });
        return;
      }

      state.authenticated = true;
      state.channels.add(channel);
      sendJson(ws, { type: 'subscribed', channel });
      sendJson(ws, channel === 'orderbook' ? orderbookPayload() : swapsPayload());
    });

    ws.on('close', () => {
      clients.delete(ws);
    });
  });

  const unsubscribeWatcher = deps.watcher.onUpdate(() => {
    const payload = JSON.stringify(publicMainnetPayload());
    for (const [ws, st] of clients.entries()) {
      if (st.channels.has('mainnet-status') && ws.readyState === WebSocket.OPEN) ws.send(payload);
    }
  });

  return {
    wss,
    broadcastOrderbook: () => {
      const payload = JSON.stringify(orderbookPayload());
      for (const [ws, st] of clients.entries()) {
        if (st.channels.has('orderbook') && ws.readyState === WebSocket.OPEN) ws.send(payload);
      }
    },
    broadcastSwaps: () => {
      const payload = JSON.stringify(swapsPayload());
      for (const [ws, st] of clients.entries()) {
        if (st.channels.has('swaps') && ws.readyState === WebSocket.OPEN) ws.send(payload);
      }
    },
    close: () => {
      unsubscribeWatcher();
      for (const ws of clients.keys()) ws.terminate();
      wss.close();
    },
  };
}
