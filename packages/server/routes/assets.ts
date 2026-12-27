import { Router } from 'express';
import type { AssetRegistry } from 'core';

export function createAssetsRouter(assetRegistry: AssetRegistry): Router {
  const router = Router();
  router.get('/', (_req, res) => {
    const meta = assetRegistry.getUsdtMetadata();
    res.json({
      network: meta.network,
      baseAsset: {
        ticker: 'BTC',
        name: 'Bitcoin',
        precision: 8,
        canonicalId: 'BTC',
        rlnAssetId: null,
      },
      quoteAsset: {
        ticker: meta.ticker,
        name: meta.name,
        assetId: meta.assetId,
        rlnAssetId: meta.assetId,
        precision: meta.precision,
        schema: meta.schema,
        pinned: true,
      },
      pair: 'BTC/USDT',
      supportedTickers: ['BTC', meta.ticker],
      warning:
        'USDT on BEX is Utexo USDT on Bitcoin (RGB): only the pinned Utexo USDTBitcoin RGB contract ID is accepted. Any other RGB asset ID or fake ticker is rejected.',
    });
  });
  return router;
}
