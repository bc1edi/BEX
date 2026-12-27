# Contributors di BEX

## Maintainer / Owner
- **Edi ([`bc1edi`](https://github.com/bc1edi))** — Project owner, architettura di prodotto, decisioni di design e sicurezza.

## Agenti di sviluppo
- **`bitcode` (coding agent)** ([repo: `bc1edi/bitcode`](https://github.com/bc1edi/bitcode)) — Agente di coding AI che opera localmente sulla macchina del maintainer (non è un account GitHub e non possiede token GitHub propri).
  - Contributi: architettura monorepo, implementazione Fasi 1–4 (`btc-clients`, `core`, `server` con paywall L402 + SQLite + WebSocket, Web UI React/Vite), test automatici (`vitest`) e documentazione (`README.md`).
  - I commit realizzati da questo agente riportano autore/co-autore testuale `bitcode (coding agent)` con indirizzo non associato ad account esterni, così l'attribuzione resta chiara nella history Git senza collegarsi a profili di terze parti.

## Linee guida per i contributi
1. Non disabilitare mai la validazione rigorosa sull'Asset ID pinnato di **USDT su Bitcoin emesso da Utexo** (contratto RGB `USDTBitcoin`) su Mainnet (`rgb:k5Xrr3uw-jJ38RVZ-dDWbmiW-4qBqh9i-uUR4V7X-R_yHB58`).
2. Mantenere dietro paywall L402 tutti gli endpoint sensibili; pubblici sono solo `GET /api/health` e `GET /api/mainnet-status` (e lo stream pubblico `mainnet-status`).
3. Usare aritmetica `BigInt` per tutti gli importi monetari e per le quantità asset (mai `number` per calcoli finanziari).
4. Prima di ogni PR o commit su `main`, eseguire e verificare:
   ```bash
   npm run typecheck
   npm test
   npm run build
   ```
