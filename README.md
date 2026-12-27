# BEX — Bitcoin / USDT DEX

<!-- ALL-CONTRIBUTORS-BADGE:START - Do not remove or modify this section -->
[![All Contributors](https://img.shields.io/badge/all_contributors-2-orange.svg?style=flat-square)](#contributors-)
<!-- ALL-CONTRIBUTORS-BADGE:END -->
[![Repository](https://img.shields.io/badge/GitHub-bc1edi%2FBEX-f7931a?logo=github)](https://github.com/bc1edi/BEX)
![Tests](https://img.shields.io/badge/tests-35%2F35%20passed-16c784)
![TypeScript](https://img.shields.io/badge/TypeScript-strict-blue)

**Repository:** <https://github.com/bc1edi/BEX>

<p>
  <strong>Coding agent contributor:</strong>
  <a href="https://github.com/bc1edi/bitcode"><img src="https://raw.githubusercontent.com/bc1edi/BEX/main/.github/bitcode-mark.svg" alt="bitcode logo" width="22" height="28" align="absmiddle" /></a>
  <a href="https://github.com/bc1edi/bitcode"><strong>https://github.com/bc1edi/bitcode</strong></a>
</p>

BEX è un **Bitcoin / USDT DEX non-custodial**: la coppia di trading è **BTC / USDT**, dove **USDT sono gli asset Tether USDT su Bitcoin emessi tramite il mint di [Utexo](https://utexo.com)** su protocollo **RGB** (non USDT ERC-20 o di altre chain).

Sul registro RGB il contratto ufficiale Utexo ha ticker/nome `USDTBitcoin` (schema `BFA`, 6 decimali, collateralizzato 1:1 con `USDT0` su Arbitrum One). BEX parte oggi con i nodi **mainnet locali in sola lettura** e adapter `mock`, è commutabile su `rln-testnet` per provare gli atomic swap reali ed è pronto per l'apertura del minting pubblico e del supporto Lightning di **USDT Utexo su Mainnet** (prevista Q1 2027).

## Modello DEX (Dual-mode)

1. **Bacheca non-custodial + `swapstring` atomiche** (`POST /taker`, `/makerinit`, `/makerexecute`, `/decodeswapstring`, `/getswap`, `/listswaps` di RGB-Lightning-Node).
2. **Market Maker / RFQ** del proprio nodo con quote a scadenza (`quoteId`), aritmetica `BigInt` esatta, controllo slippage massimo rispetto allo spot e **circuit breaker** sul volume massimo per singolo ordine (`MAX_ORDER_BTC_SATS`).

## Asset pinnato (Anti-Scam)

Chiunque può emettere su RGB un token con ticker/nome `"USDTBitcoin"` o `"USDT"`. Per questo BEX **pinna** nel codice (`AssetRegistry`) e in `config/assets.json` esclusivamente il contract ID ufficiale emesso da **Utexo**:

```
rgb:k5Xrr3uw-jJ38RVZ-dDWbmiW-4qBqh9i-uUR4V7X-R_yHB58
```

| Proprietà | Valore |
| --- | --- |
| Asset mostrato nel DEX | **USDT** (coppia `BTC/USDT`) |
| Emittente / Bridge | **Utexo** — mint USDT su Bitcoin (RGB), 1:1 con `USDT0` su Arbitrum One |
| Ticker del contratto RGB | `USDTBitcoin` |
| Schema RGB | `BFA` (Bridged Fungible Asset) |
| Decimali USDT | **6** (`1 USDT = 1_000_000` unità base) |
| Decimali BTC | **8** (`1 BTC = 100_000_000 sats`; **msat** all'interno dei `swapstring` RLN) |
| Convenzione RLN | `null` = BTC; `from`/`to` espressi **dal punto di vista del taker** (`from` = ciò che il taker spende) |

Qualsiasi altro `rgb:...` viene **rifiutato** (`400 asset_validation_error`), anche se il token si chiama "USDT". Non viene mai fatto substring matching sui ticker.

## Paywall L402

| Endpoint / Stream | Accesso | Prezzo base |
| --- | --- | --- |
| `GET /api/health` | **Pubblico (0 sats)** | Gratuito |
| `GET /api/mainnet-status` | **Pubblico (0 sats)** | Gratuito |
| Stream WebSocket `mainnet-status` (`/ws`) | **Pubblico (0 sats)** | Gratuito |
| `GET /api/assets`, `/api/orderbook`, `/api/swaps`, `/api/swaps/:hash` | L402 | 5 sats (`L402_PRICE_READ_SATS`) |
| `POST /api/swaps/decode` | L402 | 10 sats (`L402_PRICE_DECODE_SATS`) |
| `POST /api/orders`, `DELETE /api/orders/:id` (anche sotto `/api/orderbook/...`) | L402 | 25 sats (`L402_PRICE_WRITE_SATS`) |
| `POST /api/swaps/quote`, `/accept`, `/maker` | L402 | 50 sats (`L402_PRICE_SWAP_SATS`) |

Dettagli del protocollo:
- Su `402` il server risponde con header `WWW-Authenticate: L402 macaroon="...", invoice="..."` e body JSON contenente `macaroon`, `invoice`, `paymentHash`, `amountSats`, `expiresAt`.
- Header per autenticarsi: `Authorization: L402 <macaroon>:<preimage>`.
- **Anti-replay persistente in SQLite** (`l402_consumption`):
  - Token **lettura** (`api-read`): sessione multi-chiamata limitata (`L402_READ_MAX_CALLS`, default `20`).
  - Token **decode / write / swap**: **single-use** (`maxCalls=1`); un secondo utilizzo restituisce `402` con `reason: "token_exhausted"`.
- Backend selezionabile via `L402_BACKEND=mock|lnd|rln`. Solo con `mock` è attivo `POST /dev/mock-pay` (simula il pagamento e restituisce il preimage in chiaro per lo sviluppo locale).
- I prezzi sono moltiplicabili con `PRICE_MULTIPLIER`.

## Avvio rapido

### Prerequisiti
- **Node.js >= 22.5** (`node:sqlite` integrato: nessuna dipendenza nativa da compilare; verificato su **Node v24.18.0**).
- Facoltativo ma consigliato per i dati mainnet reali in sola lettura: **Bitcoin Core** (`127.0.0.1:8332`), **electrs** (`127.0.0.1:50001`), backend **mempool.space** (`127.0.0.1:8999`).

### Installazione e avvio

```bash
git clone https://github.com/bc1edi/BEX.git
cd BEX
npm install
npm run build

# Avvia API + WebSocket + Web UI statica su http://127.0.0.1:4025
npm start
```

Per personalizzare la configurazione, copiare `config/.env.example` in `.env` nella root del progetto (mai committare `.env`).

Aprire **`http://127.0.0.1:4025`** nel browser:
- La barra **Mainnet Readiness & USDTBitcoin Status** è libera (0 sats) e mostra altezza blocco reale, fee raccomandate da mempool, stato di electrs e lo stato `MONITORING`.
- Cliccare **Unlock L402** → **Pay ... sats (Mock)** per sbloccare l'orderbook e il trading.
- In alternativa, attivare la checkbox **Dev Auto-Pay L402** per pagare automaticamente in locale le invoice mock (l'opzione è disabilitata automaticamente se `L402_BACKEND` non è `mock`).

### Sviluppo con hot-reload

```bash
npm run dev:server   # Terminale 1: API + WS su 127.0.0.1:4025 (tsx)
npm run dev:web      # Terminale 2: Vite dev server su 127.0.0.1:5173 (proxy automatico /api, /dev, /ws)
```

## Modalità Swap (`SWAP_MODE`)

| `SWAP_MODE` | Comportamento |
| --- | --- |
| `mock` (default) | Nessun fondo reale si muove. La state machine `OPEN -> MATCHED -> EXECUTING -> SETTLED / EXPIRED / FAILED` gira localmente e persiste in SQLite. |
| `rln-testnet` | Esegue chiamate reali a RLN su `127.0.0.1:3011` (`/makerinit`, `/makerexecute`, `/taker`, ecc.). Richiede canali LN/RGB con liquidità. |
| `rln-mainnet` | Prepara l'integrazione con RLN su `127.0.0.1:3012`; l'esecuzione di atomic swap Lightning viene **bloccata dal circuit breaker di readiness** finché lo stato non è `FULL_LN_MAINNET`. |

## Mainnet Readiness Switch (`MainnetWatcher`)

Ogni `WATCHER_INTERVAL_MS` (default `30.000 ms`, cioè 30 secondi), BEX interroga `bitcoind`, `mempool.space`, `electrs` e `rln-mainnet` e aggiorna lo stato pubblico:

1. **`MONITORING`** (stato attuale al 27 dicembre 2026): supply di `USDTBitcoin` = `0` oppure RLN mainnet risponde `LightningUnsupportedOnMainnet`. Swap in `mock` o `rln-testnet`.
2. **`ONCHAIN_READY`**: `known_circulating_supply > 0` su Mainnet **e** metadata verificati (`asset_schema == BFA`, `precision == 6`), mentre Lightning mainnet non è ancora supportato. Abilita quote RFQ on-chain.
3. **`FULL_LN_MAINNET`**: supply > 0 e probe Lightning su RLN mainnet positivo → abilita automaticamente gli atomic swap istantanei BTC/USDTBitcoin sul book esistente **senza refactoring del codice**.

## Struttura del Monorepo

```text
config/
  assets.json              # Asset ID pinnato mainnet (BFA, 6 dec) e configurazione testnet
  .env.example             # Tutte le variabili d'ambiente documentate
packages/
  btc-clients/             # Client Bitcoin Core JSON-RPC, Electrs TCP, Mempool API, RlnClient esteso
    bitcoinRpc.ts
    electrsClient.ts
    mempoolApi.ts
    rlnClient.ts           # 6 endpoint swap + RGB invoice/send/balance/metadata/utxos/refresh
  core/                    # Logica DEX pura, BigInt-only, testabile in Node e browser
    assetRegistry.ts       # Pinning Asset ID USDTBitcoin e conversioni BigInt
    orderbook.ts           # Orderbook price-time priority, matching, scadenze, circuit breaker
    pricing.ts             # Quote RFQ, spread, fee mempool, slippage check
    swapCoordinator.ts     # State machine + adapter mock / rln-testnet / rln-mainnet
    mainnetWatcher.ts      # Monitoraggio readiness MONITORING -> ONCHAIN_READY -> FULL_LN_MAINNET
  server/                  # Backend Express 5 + SQLite (node:sqlite) + WS + L402
    app.ts                 # Policy L402, route mounting, rate limiter SQLite
    db.ts                  # Schema SQLite: orders, swaps, quotes, watcher_snapshots, rate_limits, l402_consumption
    config.ts              # Parsing env con Zod
    ws.ts                  # WebSocket hub (mainnet-status pubblico, orderbook/swaps protetti)
    l402/                  # backend.ts (mock/lnd/rln), macaroon.ts, middleware.ts, replayStore.ts
    routes/                # health.ts (pubblico), assets.ts, orderbook.ts, swaps.ts
  web/                     # Web UI dark-style exchange (Vite + React 19 + TypeScript)
    index.html
    src/
      App.tsx
      api/client.ts        # Client REST con gestione 402, mock-pay, credenziali per-tier
      components/          # Header, MainnetStatusBar, L402UnlockModal, SwapPanel, OrderbookPanel, MySwapsTable
tests/                     # 35 test unit e integration (vitest), incluse chiamate HTTP e WebSocket reali
BUILD_PHASES.md            # Piano di implementazione originale
```

## Verifica e qualità

Stato verificato (27 dicembre 2026):

```bash
npm run typecheck   # tsc strict su tutti i workspace e tests -> PASS
npm test            # vitest run -> 6 file, 35/35 test passati
npm run build       # build tsc workspace Node + bundle produzione Vite -> PASS
```

Copertura dei test automatici:
- `assetRegistry`: pinning ufficiale, rifiuto contract RGB falsi, tampering dell'override mainnet, aritmetica `BigInt` (sats/msat/unità base 6 dec).
- `orderbook`: priorità prezzo-tempo, spread, scadenze, cancellazioni, limiti massimi ordine.
- `swapCoordinator`: transizioni valide/non valide, scadenza `EXPIRED`, validazione swapstring, round-trip coerente `direction -> swapstring -> direction`, mock settlement, guardia mainnet e gestione errori RLN.
- `rlnClient`: serializzazione JSON corretta dei 6 endpoint swap e degli endpoint RGB, gestione `LightningUnsupportedOnMainnet` (errori 400/403, `name`, message) e `probeLightningSupport`.
- `mainnetWatcher`: `MONITORING` a supply 0, transizioni a `ONCHAIN_READY` e `FULL_LN_MAINNET`, rifiuto metadata non `BFA`/6-dec, gestione RLN offline.
- `L402` & API: `/api/health` e `/api/mainnet-status` sempre `200`, tutti gli altri endpoint `402` con `WWW-Authenticate: L402`, flusso completo `402 -> /dev/mock-pay -> 201/200`, anti-replay single-use (`token_exhausted`), persistenza swap su file SQLite, rate limiting (`429`) e canali WebSocket pubblici/protetti.

## Roadmap futura (Fase 5 — Q1 2027)

- Attivazione `L402_BACKEND=lnd` con `invoice.macaroon` su nodo LND dedicato.
- Servizi `systemd` (`bex-server`) per deployment continuo su Mainnet.
- Apertura del minting pubblico `USDTBitcoin` da parte di Utexo e passaggio automatico degli swap in `FULL_LN_MAINNET`.

## Sicurezza e custodia

- In modalità non-custodial (`swapstring`), BEX **non detiene mai** i fondi degli utenti né richiede chiavi private.
- In modalità Market Maker / RFQ, applica limiti per ordine (`MAX_ORDER_BTC_SATS`) e banda massima di slippage (`MAX_SLIPPAGE_BPS`) rispetto al prezzo spot di riferimento.
- Nessun file `.env`, cookie RPC, macaroon o database `.sqlite` viene tracciato da Git (vedi `.gitignore`).

## Contributors

Grazie alle persone e agli agenti che costruiscono BEX ([emoji key](https://allcontributors.org/docs/en/emoji-key), standard [All Contributors](https://allcontributors.org)):

<!-- ALL-CONTRIBUTORS-LIST:START - Do not remove or modify this section -->
<!-- prettier-ignore-start -->
<!-- markdownlint-disable -->
<table>
  <tbody>
    <tr>
      <td align="center" valign="top" width="14.28%"><a href="https://github.com/bc1edi"><img src="https://github.com/bc1edi.png?size=100" width="60px;" alt="Edi"/><br /><sub><b>Edi (bc1edi)</b></sub></a><br /><span title="Project Owner">👑</span> <span title="Code">💻</span> <span title="Design">🎨</span></td>
      <td align="center" valign="top" width="14.28%"><a href="https://github.com/bc1edi/bitcode"><img src="https://raw.githubusercontent.com/bc1edi/BEX/main/.github/bitcode-mark.svg" width="48px;" alt="bitcode logo"/><br /><sub><b>bitcode</b></sub><br /><sub>(coding agent)</sub></a><br /><span title="Code">💻</span> <span title="Tests">⚠️</span> <span title="Docs">📖</span> <span title="Maintenance">🚧</span></td>
    </tr>
  </tbody>
</table>

<!-- markdownlint-restore -->
<!-- prettier-ignore-end -->

<!-- ALL-CONTRIBUTORS-LIST:END -->

- **Edi (`bc1edi`)** — Project owner, architettura e specifiche di prodotto.
- **bitcode (coding agent)** — Il coding agent AI che ha realizzato l'implementazione del monorepo (Fasi 1–4), `btc-clients`, core DEX, backend L402/SQLite/WS, Web UI, suite di test e documentazione. Repository ufficiale del coding agent:

<p>
  <a href="https://github.com/bc1edi/bitcode"><img src="https://raw.githubusercontent.com/bc1edi/BEX/main/.github/bitcode-mark.svg" alt="bitcode logo" width="32" height="40" align="absmiddle" /></a>
  &nbsp;<a href="https://github.com/bc1edi/bitcode"><strong>https://github.com/bc1edi/bitcode</strong></a>
</p>
