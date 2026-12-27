import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import type { SwapMode } from 'core';

function loadDotEnv(cwd: string = process.cwd()): Record<string, string> {
  const envPath = path.join(cwd, '.env');
  if (!fs.existsSync(envPath)) return {};
  const loaded: Record<string, string> = {};
  for (const rawLine of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    loaded[key] = val;
  }
  return loaded;
}

const envSchema = z.object({
  HOST: z.string().min(1).default('127.0.0.1'),
  PORT: z.coerce.number().int().min(0).max(65535).default(4025),
  SWAP_MODE: z.enum(['mock', 'rln-testnet', 'rln-mainnet']).default('mock'),
  BITCOIN_RPC_URL: z.string().url().default('http://127.0.0.1:8332'),
  BITCOIN_COOKIE_FILE: z
    .string()
    .min(1)
    .default('/home/edi/Scrivania/FullNodeBTC - MAIN/datadir/.cookie'),
  BITCOIN_RPC_USER: z.string().default(''),
  BITCOIN_RPC_PASS: z.string().default(''),
  ELECTRS_HOST: z.string().min(1).default('127.0.0.1'),
  ELECTRS_PORT: z.coerce.number().int().min(1).max(65535).default(50001),
  MEMPOOL_API_URL: z.string().url().default('http://127.0.0.1:8999/api'),
  RLN_MAINNET_API_URL: z.string().url().default('http://127.0.0.1:3012'),
  RLN_TESTNET_API_URL: z.string().url().default('http://127.0.0.1:3011'),
  RLN_API_KEY: z.string().default(''),
  L402_BACKEND: z.enum(['mock', 'lnd', 'rln']).default('mock'),
  L402_ROOT_KEY: z
    .string()
    .default('')
    .refine((v) => v === '' || /^[0-9a-fA-F]{64}$/.test(v), 'L402_ROOT_KEY must be 64 hex chars'),
  L402_INVOICE_EXPIRY_SEC: z.coerce.number().int().min(30).max(86400).default(600),
  PRICE_MULTIPLIER: z.coerce.number().positive().max(100).default(1),
  L402_PRICE_READ_SATS: z.coerce.number().int().min(0).default(5),
  L402_PRICE_DECODE_SATS: z.coerce.number().int().min(0).default(10),
  L402_PRICE_WRITE_SATS: z.coerce.number().int().min(0).default(25),
  L402_PRICE_SWAP_SATS: z.coerce.number().int().min(0).default(50),
  LND_REST_URL: z.string().default(''),
  LND_INVOICE_MACAROON_HEX: z.string().default(''),
  LND_INVOICE_MACAROON_PATH: z.string().default(''),
  RATE_LIMIT_RPM: z.coerce.number().int().min(0).max(100000).default(120),
  SQLITE_PATH: z.string().min(1).default('./data/bex.sqlite'),
  WATCHER_INTERVAL_MS: z.coerce.number().int().min(1000).max(3600_000).default(30_000),
  MAX_ORDER_BTC_SATS: z.coerce.number().int().min(1000).default(10_000_000),
  MAX_SLIPPAGE_BPS: z.coerce.number().int().min(1).max(10_000).default(100),
  SPOT_PRICE_USD: z.coerce.number().min(0).default(90_000),
});

export interface PricingTierConfig {
  readSats: number;
  decodeSats: number;
  writeSats: number;
  swapSats: number;
}

export interface AppConfig {
  host: string;
  port: number;
  swapMode: SwapMode;
  bitcoinRpcUrl: string;
  bitcoinCookieFile: string;
  bitcoinRpcUser: string;
  bitcoinRpcPass: string;
  electrsHost: string;
  electrsPort: number;
  mempoolApiUrl: string;
  rlnMainnetApiUrl: string;
  rlnTestnetApiUrl: string;
  rlnApiKey: string;
  l402Backend: 'mock' | 'lnd' | 'rln';
  l402RootKeyHex: string;
  ephemeralRootKey: boolean;
  l402InvoiceExpirySec: number;
  priceMultiplier: number;
  pricing: PricingTierConfig;
  lndRestUrl: string;
  lndInvoiceMacaroonHex: string;
  lndInvoiceMacaroonPath: string;
  rateLimitRpm: number;
  sqlitePath: string;
  watcherIntervalMs: number;
  maxOrderBtcSats: number;
  maxSlippageBps: number;
  spotPriceUsd: number;
}

export function loadConfig(envOverrides?: NodeJS.ProcessEnv): AppConfig {
  const fileEnv = envOverrides ? {} : loadDotEnv();
  const merged: Record<string, string | undefined> = {
    ...fileEnv,
    ...(envOverrides ?? process.env),
  };
  const parsed = envSchema.parse(merged);
  const hasRootKey = parsed.L402_ROOT_KEY.length === 64;

  return {
    host: parsed.HOST,
    port: parsed.PORT,
    swapMode: parsed.SWAP_MODE,
    bitcoinRpcUrl: parsed.BITCOIN_RPC_URL,
    bitcoinCookieFile: parsed.BITCOIN_COOKIE_FILE,
    bitcoinRpcUser: parsed.BITCOIN_RPC_USER,
    bitcoinRpcPass: parsed.BITCOIN_RPC_PASS,
    electrsHost: parsed.ELECTRS_HOST,
    electrsPort: parsed.ELECTRS_PORT,
    mempoolApiUrl: parsed.MEMPOOL_API_URL.replace(/\/+$/, ''),
    rlnMainnetApiUrl: parsed.RLN_MAINNET_API_URL.replace(/\/+$/, ''),
    rlnTestnetApiUrl: parsed.RLN_TESTNET_API_URL.replace(/\/+$/, ''),
    rlnApiKey: parsed.RLN_API_KEY,
    l402Backend: parsed.L402_BACKEND,
    l402RootKeyHex: hasRootKey ? parsed.L402_ROOT_KEY.toLowerCase() : randomBytes(32).toString('hex'),
    ephemeralRootKey: !hasRootKey,
    l402InvoiceExpirySec: parsed.L402_INVOICE_EXPIRY_SEC,
    priceMultiplier: parsed.PRICE_MULTIPLIER,
    pricing: {
      readSats: parsed.L402_PRICE_READ_SATS,
      decodeSats: parsed.L402_PRICE_DECODE_SATS,
      writeSats: parsed.L402_PRICE_WRITE_SATS,
      swapSats: parsed.L402_PRICE_SWAP_SATS,
    },
    lndRestUrl: parsed.LND_REST_URL.replace(/\/+$/, ''),
    lndInvoiceMacaroonHex: parsed.LND_INVOICE_MACAROON_HEX,
    lndInvoiceMacaroonPath: parsed.LND_INVOICE_MACAROON_PATH,
    rateLimitRpm: parsed.RATE_LIMIT_RPM,
    sqlitePath: parsed.SQLITE_PATH,
    watcherIntervalMs: parsed.WATCHER_INTERVAL_MS,
    maxOrderBtcSats: parsed.MAX_ORDER_BTC_SATS,
    maxSlippageBps: parsed.MAX_SLIPPAGE_BPS,
    spotPriceUsd: parsed.SPOT_PRICE_USD || 90_000,
  };
}
