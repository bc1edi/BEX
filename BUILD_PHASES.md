# Piano di Implementazione: BEX — DEX Bitcoin-Only (BTC / USDTBitcoin)

## Obiettivo

Costruire **BEX**, un DEX Bitcoin-only focalizzato sulla coppia **BTC / USDT (RGB)**, pronto a partire subito con i nodi mainnet locali in sola lettura + swap `mock`, facilmente commutabile su `rln-testnet` per provare atomic swap reali, e progettato per sincronizzarsi con l'apertura del minting pubblico e del supporto Lightning su **Mainnet** attesi da Utexo nel Q1 2027.

### Decisioni confermate

| Area | Scelta confermata |
| --- | --- |
| Nome | **BEX** (package, URL, CLI e branding) |
| Modello DEX v1 | **C — Dual-mode**: bacheca non-custodial di `swapstring` atomiche + market maker / RFQ del tuo nodo |
| Ambiente di avvio | **Mainnet read-only** (`bitcoind :8332`, `electrs :50001`, `mempool :8999`) + **swap `mock`** (switch pronto a `rln-testnet :3011` e poi `rln-mainnet :3012`) |
| Paywall L402 | **Attivo subito**, estratto da `btc-l402-service/src/l402`: tutto a pagamento **tranne** `GET /api/health` e `GET /api/mainnet-status` |

### Contesto reale verificato (27 dicembre 2026)

| Dato | Valore verificato |
| --- | --- |
| Asset Utexo mainnet | `USDTBitcoin` (emesso il 23 dicembre 2026, supply iniziale **0**) |
| Asset ID ufficiale | `rgb:k5Xrr3uw-jJ38RVZ-dDWbmiW-4qBqh9i-uUR4V7X-R_yHB58` |
| Schema RGB | `BFA` (Bridged Fungible Asset), 6 decimali (`1.000.000` unità base = `1 USDT`) |
| Collateralizzazione | 1:1 con `USDT0` su Arbitrum One (minting pubblico e Lightning previsti Q1 2027) |
| Limite attuale RLN su mainnet | Solo operazioni RGB on-chain (`LightningUnsupportedOnMainnet`) |

> [!IMPORTANT]
> Il nome "USDTBitcoin" può essere replicato da chiunque su RGB. BEX deve **pinnare** l'Asset ID ufficiale in `config/assets.json` e rifiutare qualsiasi altro ID che provi a spacciarsi per USDT.

---

## Asset locali già disponibili e riutilizzabili

### 1. Infrastruttura attiva su questa macchina (`FullNodeBTC - MAIN`)
- **Bitcoin Core 31.1** (unpruned mainnet, RPC `127.0.0.1:8332`) — **attivo**
- **electrs 0.12.0** (`127.0.0.1:50001`) — **attivo**
- **mempool.space backend** (`127.0.0.1:8999`) e frontend (`127.0.0.1:8080`) — **attivo**
- **rgb-lightning-node (RLN)** già compilato (`bin/rgb-lightning-node`) con script per:
  - Testnet: `scripts/rln-start-testnet.sh` (porta `3011`, LDK `9745`)
  - Mainnet: `scripts/rln-start-mainnet.sh` (porta `3012`, LDK `9746`)
- **Endpoint swap nativi già presenti in RLN** (`rln-src/openapi.yaml`):
  - `POST /makerinit`, `POST /makerexecute`, `POST /taker`, `POST /decodeswapstring`, `POST /getswap`, `GET /listswaps`

### 2. Codice da estrarre da `FAKTOTUM_project/btc-l402-service`
Estrazione pulita (copia adattata, senza modificare il repo originale):
- `src/clients/`: `bitcoinRpc.ts`, `electrsClient.ts`, `mempoolApi.ts`, `rlnClient.ts` (esteso con i 6 endpoint swap + `createRgbInvoice`, `sendRgb`, `refreshTransfers`, `getAssetBalance`, `createUtxos`).
- `src/l402/`: `backend.ts` (`mock`, `rln`, `lnd`), `macaroon.ts`, `middleware.ts`, `replayStore.ts`.
- Pattern Express 5 + Zod + rate limiter + middleware health check.

### 3. Valutazione dei repo in `Repo Cosa prendere Uso.txt` (Apache 2.0)
| Repo | Decisione per BEX v1 | Motivazione tecnica |
| --- | --- | --- |
| `SmartBFT` | **Rinviare a Fase 5 (opzionale)** | Utile solo per un futuro quorum federato multi-operatore; per un DEX non-custodial su RLN non serve consenso BFT esterno. |
| `fabric-samples` | **Non includere** | `token-utxo` gira su Fabric; RGB gestisce single-use seals e client-side validation nativamente. |
| `fabric-lib-go` | **Solo riferimento concettuale** | Health/logging/metriche in Go; il backend è TypeScript/Node per riutilizzare subito i tuoi client. |
| `fabric-amcl` | **Non includere** | Crittografia sperimentale FP256BN; Bitcoin/RGB usano `secp256k1` e Schnorr. |

---

## Architettura proposta

```mermaid
flowchart LR
    UI["Web UI BEX<br/>(Orderbook + RFQ + Status Mainnet)"]
    API["bex-api<br/>(Express 5 + WS + Zod + L402)"]
    ENGINE["Swap Engine<br/>(Orderbook + Matching + Adapter)"]
    WATCHER["Mainnet Sync Watcher<br/>(USDTBitcoin Genesis/Supply/LN Flag)"]
    RLN_T["RLN Testnet/Signet<br/>(:3011 — Atomic Swaps LN)"]
    RLN_M["RLN Mainnet<br/>(:3012 — On-chain RGB oggi,<br/>LN quando Q1 2027)"]
    BTC["bitcoind :8332<br/>electrs :50001<br/>mempool :8999"]
    DB[("SQLite<br/>(ordini, RFQ, swap, storico)")]

    UI <-->|"REST (L402) + WebSocket"| API
    API --> ENGINE
    API --> WATCHER
    ENGINE --> DB
    ENGINE -->|"swap mode: rln-testnet"| RLN_T
    ENGINE -->|"swap mode: rln-mainnet"| RLN_M
    WATCHER --> BTC
    WATCHER --> RLN_M
    RLN_M --> BTC
```

### Mainnet Readiness Switch (Zero-refactor al lancio Q1 2027)
`NetworkCapabilityProbe` interroga periodicamente `bitcoind`, `electrs`, `mempool` e `rln-mainnet`:
1. **`MONITORING` (stato attuale mainnet):** supply `USDTBitcoin == 0` oppure RLN risponde `LightningUnsupportedOnMainnet`. La UI mostra in tempo reale la dashboard di lancio (Asset ID verificato, altezza blocco, stato nodi, readiness) e gli swap girano in `mock` o su `rln-testnet`.
2. **`ONCHAIN_READY`:** appena la supply su mainnet diventa `> 0`, abilita verifiche RGB on-chain e quote RFQ on-chain.
3. **`FULL_LN_MAINNET`:** appena RLN/Utexo sblocca Lightning su mainnet, abilita gli atomic swap istantanei BTC/USDTBitcoin senza cambiare il codice dell'orderbook.

> [!WARNING]
> **Sicurezza e custodia:** in modalità non-custodial (`swapstring`), BEX non detiene i fondi degli utenti. Quando il nodo opera anche come market maker/RFQ, applica limiti massimi per ordine e circuit breaker rispetto al prezzo spot.

---

## Struttura del progetto (`/home/edi/Scrivania/bitswap`)

```text
bitswap/
├── package.json                 # workspace monorepo (npm workspaces)
├── tsconfig.base.json
├── config/
│   ├── assets.json              # whitelist Asset ID (USDTBitcoin mainnet pinnato + testnet)
│   └── .env.example
├── packages/
│   ├── btc-clients/             # estratto da btc-l402-service/src/clients + estensioni swap RLN
│   │   ├── bitcoinRpc.ts
│   │   ├── electrsClient.ts
│   │   ├── mempoolApi.ts
│   │   ├── rlnClient.ts         # esteso con /makerinit, /makerexecute, /taker, /decodeswapstring, /getswap, /listswaps
│   │   └── index.ts
│   ├── core/                    # logica DEX pura e testabile
│   │   ├── assetRegistry.ts     # validazione rigorosa Asset ID e decimali (BigInt: 6 vs 8)
│   │   ├── orderbook.ts         # gestione ordini maker/taker, spread, scadenze
│   │   ├── swapCoordinator.ts   # adapter mock/rln + state machine (OPEN -> MATCHED -> EXECUTING -> SETTLED/EXPIRED/FAILED)
│   │   ├── pricing.ts           # quote BTC/USDT con fee stimate da mempool e slippage max
│   │   └── mainnetWatcher.ts    # probe periodico mainnet + capability LN
│   ├── server/                  # API REST + WebSocket (Express 5 + SQLite + L402)
│   │   ├── app.ts
│   │   ├── db.ts                # schema SQLite (orders, swaps, quotes, watcher_snapshots)
│   │   ├── l402/                # estratto da btc-l402-service/src/l402 (backend, macaroon, middleware, replayStore)
│   │   ├── routes/
│   │   │   ├── health.ts        # PUBBLICI (0 sats): GET /api/health, GET /api/mainnet-status
│   │   │   ├── assets.ts        # L402: GET /api/assets
│   │   │   ├── orderbook.ts     # L402: GET /api/orderbook, POST /api/orders, DELETE /api/orders/:id
│   │   │   └── swaps.ts         # L402: POST /api/swaps/decode, POST /api/swaps/quote, POST /api/swaps/accept, GET /api/swaps/:hash
│   │   └── ws.ts                # stream real-time (stato mainnet pubblico; feed orderbook/swap protetto)
│   └── web/                     # UI trading terminal (Vite + React + TypeScript)
│       ├── index.html
│       └── src/
│           ├── App.tsx
│           ├── components/
│           │   ├── Header.tsx             # branding BEX + indicatore swap mode (Mock / Testnet / Mainnet)
│           │   ├── MainnetStatusBar.tsx   # Asset ID USDTBitcoin, stato supply, flag RLN LN
│           │   ├── L402UnlockModal.tsx    # gestione fattura HTTP 402 + pulsante dev mock-pay
│           │   ├── SwapPanel.tsx          # box RFQ / swap BTC <-> USDT + copy swapstring / QR
│           │   ├── OrderbookPanel.tsx     # bid/ask live + filtri
│           │   └── MySwapsTable.tsx       # tracking stato atomic swap con countdown timeout
│           └── api/client.ts
└── tests/                       # unit + integration test (vitest)
```

---

## Fasi di implementazione

### Fase 1 — Fondazione e riutilizzo codice
- Creare monorepo (`package.json`, `tsconfig.base.json`, `config/assets.json`, `config/.env.example`).
- Copiare e adattare `packages/btc-clients/` da `btc-l402-service/src/clients/`, estendendo `RlnClient` con `makerInit`, `makerExecute`, `taker`, `decodeSwapString`, `getSwap`, `listSwaps`, `createRgbInvoice`, `getAssetBalance`, `refreshTransfers`, `createUtxos` (verificando gli schemi esatti in `FullNodeBTC - MAIN/rln-src/openapi.yaml`).

### Fase 2 — Core DEX e Mainnet Sync Watcher
- `assetRegistry.ts` con aritmetica `BigInt` (`1 BTC = 100_000_000 sats`, `1 USDT = 1_000_000 base units`) e pinning stretto di `USDTBitcoin`.
- `orderbook.ts` e `swapCoordinator.ts` con adapter intercambiabile (`mock` di default, `rln` pronto per porta `3011`/`3012`).
- `mainnetWatcher.ts` per monitorare ogni 30s `bitcoind`, `electrs`, `mempool`, `rln-mainnet` e lo stato `MONITORING -> ONCHAIN_READY -> FULL_LN_MAINNET`.

### Fase 3 — Server API/WS + Paywall L402 + SQLite
- Estrarre `backend.ts`, `macaroon.ts`, `middleware.ts`, `replayStore.ts` in `packages/server/l402/`.
- **Policy L402:**
  - **Pubblici (0 sats):** `GET /api/health`, `GET /api/mainnet-status`.
  - **Dietro L402:** tutti gli altri endpoint REST (`/api/assets`, `/api/orderbook`, `POST /api/orders`, `DELETE /api/orders/:id`, `/api/swaps/*`).
  - Prezzi configurabili via env (`PRICE_MULTIPLIER`): default `5 sats` letture, `10 sats` decode/validazione, `25–50 sats` creazione ordini/quote RFQ/accettazione swap.
  - Con `L402_BACKEND=mock` in dev locale, abilita `POST /dev/mock-pay` per testare il flusso completo `402 -> pagamento -> 200` senza LND.

### Fase 4 — Web UI BEX
- UI scura stile exchange Bitcoin-only con barra stato mainnet, modal/banner L402 automatico quando l'API risponde `402` (con pulsante di pagamento mock in dev), pannello Swap/RFQ con copy `swapstring`, orderbook live e tabella swap.

### Fase 5 — Preparazione Mainnet Q1 2027 (post-MVP)
- Unit `systemd` per `bex-server`, passaggio a `L402_BACKEND=lnd` con `invoice.macaroon` e attivazione `rln-mainnet` quando Utexo aprirà il minting pubblico e LN mainnet.

---

## Piano di verifica

### Automated Tests
```bash
npm run typecheck
npm test
npm run build
```
Copriranno:
- `assetRegistry`: pinning Asset ID ufficiale `USDTBitcoin`, rifiuto ID falsi, aritmetica `BigInt`.
- `swapCoordinator`: transizioni di stato valide/invalide, scadenza `timeout_sec`, adapter `mock` e limiti slippage.
- `rlnClient`: serializzazione chiamate swap e gestione `LightningUnsupportedOnMainnet`.
- `mainnetWatcher`: transizione `MONITORING -> ONCHAIN_READY -> FULL_LN_MAINNET`.
- `L402`: `GET /api/health` e `GET /api/mainnet-status` rispondono `200`; tutti gli altri endpoint rispondono `402` con `WWW-Authenticate: L402` senza macaroon/preimage e `200` dopo pagamento valido (con anti-replay).

### Manual Verification
1. Avviare `bex-server` puntando a `bitcoind :8332`, `electrs :50001`, `mempool :8999` reali con `SWAP_MODE=mock` e `L402_BACKEND=mock`.
2. Verificare che `/api/mainnet-status` mostri l'altezza blocco reale mainnet, le fee raccomandate e stato `MONITORING` per `USDTBitcoin`.
3. Verificare nella Web UI il flusso completo: ricezione `402` -> unlock L402 (via `mock-pay` in dev) -> visualizzazione orderbook -> creazione/decodifica/accettazione swap.

---

## Approvazione

Tutte le decisioni sono confermate. Rispondi per approvare l'avvio dell'implementazione (Fase 1 in `/home/edi/Scrivania/bitswap`).
