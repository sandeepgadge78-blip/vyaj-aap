# व्याज हिशोब वही — Enterprise 360 (Vyaj Hishob Vahi)

Precision BigInt-paise ledger & accounting PWA/TWA with offline-first encrypted queue, Rust WebAssembly (`vyaj_engine.wasm`) computation & Marathi phonetic search, Google Drive zero-knowledge backups, and Firebase backend support.

## Core Architecture

```
src-ts/core       -> Zero-DOM BigInt paise math, WASM bridge, state store, RBAC, KYC validation
src-ts/data       -> Firestore repos, sharded cashbook, encrypted IDB offline queue, Drive/backup vault, owner lease
src-ts/ui         -> DOM escaping, modals, virtual scroll, offline QR generator, SVG icons
src-ts/guardian   -> Error monitoring, self-healer, financial audit, time machine
src-ts/features   -> Dashboard, borrowers, udhaari, OCR scanner, recovery queue, analytics, capital & accounting centers
src-ts/main.ts    -> Bootstrapping, auth lifecycle, navigation & wiring
crates/vyaj-engine-> Rust/WASM accelerated math & Marathi phonetic skeleton search
functions/        -> Firebase Cloud Functions (ledger transactions, webhooks, scheduled reminders, WhatsApp/DLT comms)
```

Runtime JS is compiled from `src-ts/` to `src/` via `npm run build:ts` and deployed alongside `dist/`.

## Setup & Verification Commands

```bash
npm ci
npm run verify          # tsc --noEmit + build:ts + architecture DAG check + unit tests + perf budget
npm run check:arch      # Strict DAG boundary check (core -> data -> ui/guardian -> features -> main)
npm test                # Node built-in test runner
npm run test:rules      # Firestore Security Rules suite (requires Firebase Firestore emulator)
```

### Rust WASM Build (Optional when editing `crates/vyaj-engine`)

```bash
rustup target add wasm32-unknown-unknown
cargo build --target wasm32-unknown-unknown --release
cp target/wasm32-unknown-unknown/release/vyaj_engine.wasm src/core/wasm/vyaj_engine.wasm
```

## Documentation & Legal

- [Privacy Policy, Terms & Regulatory Disclaimer](./privacy.html)
- Licensed under the [MIT License](./LICENSE).
