export type {
  Order,
  OrderSide,
  OrderStatus,
  OrderBookSnapshot,
  TrackedSwap,
  SwapState,
  SwapKind,
  SwapMode,
  SwapQuote,
  MainnetSnapshot,
  MainnetReadinessState,
} from 'core';

export interface DecodedSwapInfo {
  raw: {
    qty_from: number;
    qty_to: number;
    from_asset: string | null;
    to_asset: string | null;
    expiry: number;
    payment_hash: string;
  };
  paymentHash: string;
  expiry: number;
  expired: boolean;
  from: { isBtc: boolean; assetId: string | null; amountBaseUnits: string; displayAmount: string };
  to: { isBtc: boolean; assetId: string | null; amountBaseUnits: string; displayAmount: string };
  direction: 'btc_to_usdt' | 'usdt_to_btc';
}

export interface AssetsInfo {
  network: string;
  baseAsset: { ticker: string; name: string; precision: number; canonicalId: string; rlnAssetId: string | null };
  quoteAsset: {
    ticker: string;
    name: string;
    assetId: string;
    rlnAssetId: string | null;
    precision: number;
    schema: string;
    pinned: boolean;
  };
  pair: string;
  supportedTickers: string[];
  warning: string;
}
