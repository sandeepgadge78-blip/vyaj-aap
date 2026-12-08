# System Architecture & Feature Map — Vyaj Hishob Vahi Enterprise 360

## 1. Repository Inventory (Verified)

- **Entry & Shell**: [index.html](index.html), [manifest.json](manifest.json), [sw.js](sw.js), [firebase-messaging-sw.js](firebase-messaging-sw.js), [tsconfig.json](tsconfig.json), [src-ts/](src-ts/) -> compiled [src/main.js](src/main.js), [eslint.config.mjs](eslint.config.mjs)
- **Rust WASM Financial Engine (`crates/vyaj-engine/`)**: [Cargo.toml](crates/vyaj-engine/Cargo.toml), [lib.rs](crates/vyaj-engine/src/lib.rs), [math.rs](crates/vyaj-engine/src/math.rs), [hash.rs](crates/vyaj-engine/src/hash.rs), [ledger.rs](crates/vyaj-engine/src/ledger.rs), [search.rs](crates/vyaj-engine/src/search.rs) -> compiled [src/core/wasm/vyaj_engine.wasm](src/core/wasm/vyaj_engine.wasm) (`35,287` bytes)
- **Styles**: [css/design-system.css](css/design-system.css), [css/print-a4.css](css/print-a4.css)
- **Core (`src-ts/core/` -> `src/core/`)**:
  - [firebase.js](src/core/firebase.js): Firebase Compat SDK setup (`auth`, `db`, `FieldValue`), `getUserPaths(uid)` (includes `meta/ledgerRevision`)
  - [feature-flags.js](src/core/feature-flags.js): `simple` / `pro` / `enterprise360` modes with UID-scoped `reloadFeatureFlagsForUser(uid)`, remote kill switches, and `ALWAYS_ON_GUARDS`
  - [resilience.js](src/core/resilience.js): `CircuitBreaker`, `withCircuitBreaker`, exponential backoff retries, PII scrubber, and 5-minute SLO health tracker
  - [financial-validator.js](src/core/financial-validator.js): Strict input, payment (`allowInternalMode`), wallet balance, payload (`undefined`/NaN/negative top-level keys), and `docVersion` conflict guards
  - [ledger-v16.js](src/core/ledger-v16.js): Exact `BigInt` paise arithmetic (`toPaise` with scientific-notation expansion & `scaledDecimal` checks, `calcInterestPaise`, `computeBorrowerLedger` with `asOfIso`, `computeMonthCollectionBreakdown`, `computeProRataForeclosurePaise`, `buildWalletTransaction`, `calculateEmiBigInt`)
  - [wasm-engine.js](src/core/wasm-engine.js) & [ledger.worker.js](src/core/ledger.worker.js): Rust WASM `i128` batch ledger & SHA-256 bridge + 60 FPS Web Worker offload with automatic TS `BigInt` self-healing fallback
  - [store.js](src/core/store.js): Reactive state store with `resetStoreForUser(user)`, `buildMonthReport`, and `getUnifiedMonthReport`
- **Data (`src-ts/data/` -> `src/data/`)**:
  - [trusted.js](src/data/trusted.js): Server-managed cutover & emulator detection (`resetTrustedModeCache`, `isServerManagedAccount`, `protectedOperation` calling `ledgerOperation` Cloud Function)
  - [offline-queue.js](src/data/offline-queue.js): IndexedDB encrypted queue (`createTxId`, `enqueueOfflineTx`, `syncPendingQueue`, `discardPendingTx`) protected by circuit breaker & backoff retries
  - [month-control.js](src/data/month-control.js): `guardMonths`, `closeMonth`, `readMonthlyArchive`, `ledgerRevision` concurrency token
  - [account-image.js](src/data/account-image.js): Full account export, digest packing (`readAccountImage`, `localAccountImage`, `unpack`), and atomic in-transaction audit helper (`writeAtomicAuditLog`)
  - [borrowers-repo.js](src/data/borrowers-repo.js): Atomic borrower CRUD, payments, reversals, principal/rate edits (`principalAdjustments` + `originalPrincipal` immutability), Advance Wallet, `v18Compound`, `v16Terms`, unified promises, self-healing snapshot retry, and borrower document CRUD
  - [udhaari-repo.js](src/data/udhaari-repo.js): Standalone Udhaari CRUD, top-ups (`additions`), partial/full returns, self-healing snapshot retry, and atomic Udhaari-to-Borrower conversion
  - [cashbook-repo.js](src/data/cashbook-repo.js): Cashbook entries (`maybeAutoPostCashbook`), business profile, app settings, remote flag sync, and FCM token persistence
  - [receipt-book.js](src/data/receipt-book.js): Receipt listing, signed daily method reconciliation (`reconcileDay`), atomic receipt corrections (`correctReceipt`)
  - [migration-engine.js](src/data/migration-engine.js): Schema v1 -> v2 non-destructive backfill (`paymentIds`, `processedTxIds`, `docVersion`) with quota-safe recovery snapshot (`migrateBorrower`)
  - [backup-vault.js](src/data/backup-vault.js) & [google-drive-vault.js](src/data/google-drive-vault.js): Chunked Cloud backup manifests (SHA-256 verified + `backupSeals` / recovery jobs), AES-256-GCM encrypted export/restore, zero-knowledge Google Drive vault (`sealZeroKnowledgeBackup`), local 3-snapshot vault, weekly encrypted reminder tracking, recovery snapshots, monthly archives
- **Trusted Server Functions (`functions/`)**:
  - [functions/index.js](functions/index.js), [functions/integrity.js](functions/integrity.js), [functions/ledger.js](functions/ledger.js): Gen-2 `ledgerOperation` callable plus `sealBackup` and `stampLegacyAudit` Firestore triggers enforcing strict server timestamps, backup seals, recovery jobs, idempotency (`transactionIds`), and closed-month guards
- **UI (`src-ts/ui/` -> `src/ui/`)**:
  - [dom-utils.js](src/ui/dom-utils.js): `esc`, IST `fmtDateShort`, phonetic search, toast, `openModal` with `onClose` stack lifecycle, `openConfirmDialog`, `openPromptDialog`, `printPureWhiteA4`
  - [icons.js](src/ui/icons.js): Offline SVG icon paths (`ICON_PATHS`)
  - [qr-offline.js](src/ui/qr-offline.js): Offline ISO-18004 vector UPI QR generator
  - [virtual-list.js](src/ui/virtual-list.js): Viewport windowing (`computeVirtualWindow`) for 60 FPS rendering on 250+ borrower lists
- **Guardian (`src-ts/guardian/` -> `src/guardian/`)**:
  - [self-healer.js](src/guardian/self-healer.js): Section Error Boundaries (`runWithErrorBoundary`), corrupted non-vault cache auto-repair (`verifyAndRepairLocalStorage`), and PII-scrubbed diagnostic reports (`runSystemSelfHealPass`)
  - [error-detector.js](src/guardian/error-detector.js): Duplicate tx/timestamp, ledger mismatch, rate/date/Udhaari sanity scanner
  - [error-monitor.js](src/guardian/error-monitor.js): Global error & promise listener, burst crash recovery banner
  - [financial-audit.js](src/guardian/financial-audit.js): Independent BigInt portfolio audit (accounts, totals, principal history, `principalAdjustments`, collections + receipt corrections, Advance Wallet integrity)
  - [self-tests.js](src/guardian/self-tests.js): In-app financial & idempotency self-test suite (non-polluting)
  - [time-machine.js](src/guardian/time-machine.js): Historical portfolio reconstruction filtering future payments, corrections, principals, `principalAdjustments`, terms, locks, and late fees via `asOfIso`
  - [version-compare.js](src/guardian/version-compare.js): UID-scoped baseline capture & account-level delta audit
- **Features (`src-ts/features/` -> `src/features/`)**:
  - [dashboard.js](src/features/dashboard.js), [borrowers.js](src/features/borrowers.js), [borrowers-modals.js](src/features/borrowers-modals.js), [udhaari.js](src/features/udhaari.js), [foreclosure.js](src/features/foreclosure.js), [month-activity.js](src/features/month-activity.js), [pdf-reports.js](src/features/pdf-reports.js), [ledger-controls.js](src/features/ledger-controls.js), [analytics-pro.js](src/features/analytics-pro.js), [recovery-queue.js](src/features/recovery-queue.js), [reminders-fcm.js](src/features/reminders-fcm.js), [security-pin.js](src/features/security-pin.js), [smart-suite.js](src/features/smart-suite.js), [statement-parser.js](src/features/statement-parser.js), [ocr-scanner.js](src/features/ocr-scanner.js), [tools-suite.js](src/features/tools-suite.js)
- **Security Rules, Automation, Release Docs & Tests**:
  - [firestore.rules](firestore.rules), [firebase.json](firebase.json), [docs/ledger-release.md](docs/ledger-release.md), [docs/BUG_REGISTER.md](docs/BUG_REGISTER.md)
  - [scripts/check-architecture.mjs](scripts/check-architecture.mjs), [scripts/build.mjs](scripts/build.mjs), [scripts/benchmark.mjs](scripts/benchmark.mjs), [scripts/perf-budget.mjs](scripts/perf-budget.mjs), [scripts/send-reminders.js](scripts/send-reminders.js), [scripts/ledger-cutover.cjs](scripts/ledger-cutover.cjs)
  - [tests/ledger.test.mjs](tests/ledger.test.mjs), [tests/advanced.test.mjs](tests/advanced.test.mjs), [tests/remediation.test.mjs](tests/remediation.test.mjs), [tests/finance.test.mjs](tests/finance.test.mjs), [tests/enterprise-upgrade.test.mjs](tests/enterprise-upgrade.test.mjs), [tests/wasm-selfheal.test.mjs](tests/wasm-selfheal.test.mjs), [tests/firestore-security.test.mjs](tests/firestore-security.test.mjs), [tests/spark-rules.test.mjs](tests/spark-rules.test.mjs), [tests/emulator_browser.py](tests/emulator_browser.py), [tests/authenticated_browser.py](tests/authenticated_browser.py)
  - [.github/workflows/checks.yml](.github/workflows/checks.yml), [.github/workflows/firestore-security.yml](.github/workflows/firestore-security.yml), [.github/workflows/promise-reminders.yml](.github/workflows/promise-reminders.yml), [.github/workflows/ai-selfheal-triage.yml](.github/workflows/ai-selfheal-triage.yml)

---

## 2. Database Relationship Map (`/users/{uid}/...`)

```
integrity/strictLedger                (optional global cutover marker disabling client-direct legacy ledger mutations)
users/{uid}                           (bizProfile, selfUpiId, fcmTokens[])
 ├── borrowers/{borrowerId}           (principal, originalPrincipal, rate, paidMonths, partialPayments, customPastDues,
 │    │                                customCashPaid, extraOut, extraIn, paymentHistory[], paymentIds{},
 │    │                                receiptCorrections[], v16Terms[], v16InterestLocks{}, v18Compound{},
 │    │                                principalAdjustments[], v16AdvanceWallet{}, processedTxIds[], touchedYms[], docVersion, isDeleted)
 │    ├── payments/{txId}             (immutable payment subdoc created atomically alongside borrower update)
 │    └── documents/{docId}           (uploaded ID/document raster images)
 ├── udhaari/{udhaariId}              (amount, originalAmount, paidAmount, givenDate, givenYm, additions[],
 │                                     additionIds{}, payments[], paymentIds{}, convertedToBorrowerId, isDeleted)
 ├── auditLogs/{logId}                (append-only; committed atomically via writeAtomicAuditLog with ts + server request.time recordedAt + by)
 ├── monthlyArchives/{ym}             (closed: true makes statement & historical month writes immutable)
 ├── cloudBackups/{copyId}            (immutable chunked JSON backup records + recovery markers)
 ├── backupSeals/{prefix}             (server-issued SHA-256 backup manifest seals)
 ├── proBackups/latest                (chunked backup manifest verified with SHA-256 + chunk count/bounds + monotonic seal advancement)
 ├── transactionIds/{txId}            (server-issued idempotency reservations)
 └── meta/
      ├── cashbook                    (daily cashbook entries[])
      ├── appSettings                 (autoLockMs, defaultRate, autoCashbookLink)
      ├── ledgerRevision              (UUID concurrency token updated on ledger mutations & verified by closeMonth)
      └── managedLedger               (per-user server-managed cutover marker)
```

---

## 3. Feature Interaction Matrix

| Action / Trigger | Primary Repository | Cross-Module Effects | Security & Integrity Guards |
|---|---|---|---|
| Collect Monthly Payment | `borrowers-repo.collectMonthlyPayment` | Updates `paymentHistory`, `paymentIds`, `paidMonths`/`partialPayments`, `extraOut`/`extraIn`/`v16AdvanceWallet`; optionally posts Cashbook; triggers audit log | `guardMonths`, `hasServerDuplicateTx`, `/payments/{txId}` subdoc, `touchedYms`, `docVersion`, offline queue fallback |
| Reset Month Payment | `borrowers-repo.resetMonthPayment` | Reverses month marks, preserves direct `extraIn`, reconciles wallet, appends `PAYMENT_REVERSAL` | Closed-month lock on earliest reversal entry in Rules, `guardMonths` |
| Correct Receipt | `receipt-book.correctReceipt` | Adjusts `customCashPaid` / `partialPayments` / `paidMonths` or Udhaari `payments`, appends signed adjustment | `guardMonths`, `docVersion` conflict check, blocks converted Udhaari & closed months |
| Compound Past Due | `borrowers-repo.runOptInCompound` | Increases `principal` + records `v18Compound.history` + reduces active due cleanly without cash inflation | Idempotent monthly lock via `lastCompoundedYm` |
| Close Account (Foreclosure) | `foreclosure.js` -> `borrowers-repo.closeAccount` | Sets `accountStatus: "closed"`, settles wallet if `clearWallet: true`, optionally posts Cashbook | Strict date check, double-close guard, shared unique `txId` |
| Convert Udhaari -> Borrower | `udhaari-repo.convertUdhaariToBorrower` | Atomically creates active Borrower + sets `udhaari.status = "converted"` (`convertedToBorrowerId`) | Blocks pending offline txs; excluded from Cashbook new-loan cash-out, notifications, reminders, and active Udhaari pending totals |
| Close Month & Statement | `month-control.closeMonth` | Snapshots portfolio, Udhaari, cashbook into immutable `monthlyArchives/{ym}` | Fails if offline queue non-empty or `meta/ledgerRevision` changed mid-read |
| Backup & Restore | `backup-vault.js` | Chunks + SHA-256 manifests (`proBackups/latest`), local pre-restore recovery snapshot, atomic multi-payment restore | Rules verify manifest chunk existence & digest format; client verifies SHA-256 & sanitized schema |

---

## 4. Feature-to-Module Dependency Impact Matrix (Strict DAG)

Enforced automatically by [scripts/check-architecture.mjs](scripts/check-architecture.mjs) (`72` modules compiled from `src-ts/`, zero cycles, `sw.js` precache completeness):

```
src/core/*       ──► (zero app imports; pure config, validators, BigInt math, reactive store)
src/ui/*         ──► src/core/* only
src/data/*       ──► src/core/* (+ offline/account/month/trusted helpers inside src/data/*)
src/guardian/*   ──► src/core/*, src/ui/*, readonly src/data/* helpers
src/features/*   ──► src/core/*, src/ui/*, src/data/* (no direct firebase DB calls in UI/guardian)
src/main.js      ──► orchestrates src/core/*, src/ui/*, src/data/*, src/features/*, src/guardian/*
```

| Screen / Feature | Owner UI Module | Data / Core Dependencies | Downstream Recalculation Scope |
|---|---|---|---|
| Borrower List, Cards & Loans | [src/features/borrowers.js](src/features/borrowers.js) | `borrowers-repo.js`, `cashbook-repo.js`, `analytics-pro.js`, `foreclosure.js`, `borrowers-modals.js` | Changing any borrower field clears `reportCacheByYm` (`store.js`) and recomputes `dashboard.js`, `month-activity.js`, `financial-audit.js`, `pdf-reports.js`. |
| Passbook, Receipts, Vachan, Docs, Drill Lists | [src/features/borrowers-modals.js](src/features/borrowers-modals.js) | `store.js`, `ledger-v16.js`, `borrowers-repo.js` (docs), `qr-offline.js`, `dom-utils.js` | Read/print/doc-attachment modal views cleanly decoupled from borrower card event bindings; re-exports `buildPassbookData`, `openDrillListModal` in `borrowers.js`. |
| Udhaari Portfolio | [src/features/udhaari.js](src/features/udhaari.js) | `udhaari-repo.js`, `store.js`, `ledger-v16.js`, `dom-utils.js` | Mutating Udhaari recomputes `buildMonthReport` Udhaari buckets & cashbook auto-postings. |
| Daily Receipts & Closed Statements | [src/features/ledger-controls.js](src/features/ledger-controls.js) | `receipt-book.js`, `month-control.js`, `backup-vault.js`, `borrowers-repo.js` | Receipt corrections adjust borrower/Udhaari balances & `ledgerRevision`; closing a month freezes `monthlyArchives/{ym}` against client/server mutations. |

---

## 5. Listeners, Timers & Client Storage Inventory

| Kind | Source (`file:line`) | Scope / Resource | Lifecycle & Cleanup |
|---|---|---|---|
| Firestore `onSnapshot` | `src-ts/data/borrowers-repo.ts` | `users/{uid}/borrowers` (+ self-heal retry timer) | Unsubscribed & retry timer cleared via `stopBorrowersSync()` on user switch/logout |
| Firestore `onSnapshot` | `src-ts/data/borrowers-repo.ts` | `users/{uid}/auditLogs` (`limit(60)`, ordered by `recordedAt`/`ts`) | Unsubscribed cleanly via `stopBorrowersSync()` |
| Firestore `onSnapshot` | `src-ts/data/udhaari-repo.ts` | `users/{uid}/udhaari` (+ self-heal retry timer) | Unsubscribed & retry timer cleared via `stopUdhaariSync()` on logout |
| Firestore `onSnapshot` | `src-ts/data/cashbook-repo.ts` | `users/{uid}/meta/cashbook` (`root`, `appSettings`, `meta/remoteFlags` via `.get()`) | Unsubscribed cleanly via `stopCashbookSync()` on logout |
| Interval Timer | `src-ts/features/reminders-fcm.ts` | Periodic IST reminder check (`intervalId`) | Stopped on user sign-out / teardown |
| Inactivity Timer | `src-ts/features/security-pin.ts` | App auto-lock timeout (`inactivityTimer`) | Cleared and reset on user activity / lock modal / logout |
| Interval Timer | `src-ts/main.ts` | Periodic 5-minute `runSystemSelfHealPass()` & WASM recovery check (`300_000` ms) | Non-destructive local cache repair & SLO health verification |
| Dedicated Web Worker | `src-ts/core/ledger.worker.ts` | Background Rust WASM initialization & heavy batch offload | Circuit breaker (`ledger_worker`) + auto-fallback to main thread |
| IndexedDB | `src/data/offline-queue.js:5` | DB `vyaj_infinity_offline_v1` (AES-GCM encrypted offline mutation queue using per-device salt) | Replayed FIFO via `syncPendingQueue(uid)`; cleared per item or `discardPendingTx` |
| `localStorage` Keys | `feature-flags.js`, `store.js`, `backup-vault.js`, `cashbook-repo.js`, `migration-engine.js`, `offline-queue.js`, `recovery-queue.js`, `reminders-fcm.js`, `security-pin.js`, `smart-suite.js`, `error-monitor.js`, `version-compare.js` | Scoped per `uid` where multi-user sensitive (`vyaj_infinity_modes_v1`, `vyaj_theme`, `vyaj_aap_auto_snapshot_backups_v2`, `vyaj_aap_settings_live_backup_meta_v2`, `vyaj_aap_weekly_enc_export_v1`, `vyaj_aap_weekly_enc_dismiss_v1`, `vyaj_aap_cashbook_v1`, `vyaj_aap_settings_v1`, `vyaj_pre_migration_safety_snap_v1`, `vyaj_recent_tx_ids_v1`, `vyaj_offline_device_salt_v1`, `vyaj_wa_recovery_sent_v1`, `vyaj_auto_push_sent_slots_v2`, `vyaj_device_fcm_token_v1`, `vyaj_aap_pin_*`, `vyaj_aap_bio_*`, `vyaj_custom_dash_layout_v1`, `vyaj_aap_error_logs_v1`, `vyaj_infinity_version_baseline_v1`) | `resetStoreForUser(user)` + `reloadFeatureFlagsForUser(uid)` isolate runtime state across accounts |

---

## 6. Backup & Recovery Inclusion / Exclusion Contract

- **Included in `readAccountImage` / Encrypted JSON Vault / Chunked `cloudBackups`:**
  - All `users/{uid}/borrowers/{id}` docs (including active, closed, soft-deleted, payment histories, terms, adjustments, wallets, promises, and `users/{uid}/borrowers/{id}/documents/{docId}` attachments).
  - All `users/{uid}/udhaari/{id}` docs (active, partial, paid, converted, soft-deleted).
  - `users/{uid}/meta/cashbook`, `users/{uid}/meta/appSettings`, and `users/{uid}` `bizProfile` (`selfUpiId`, `selfWaNumber`, `webhookUrl`).
  - Monthly archive snapshots (`monthlyArchives`) and `cloudBackups/pre_restore_*` pre-restore safety copies.
- **Explicitly Excluded:**
  - Server-only integrity documents (`integrity/strictLedger`, `users/{uid}/meta/managedLedger`, `users/{uid}/backupSeals/*`, `users/{uid}/transactionIds/*`).
  - Firebase Authentication accounts/providers, Google OAuth tokens, Cloud Functions IAM/secrets (`FIREBASE_SERVICE_ACCOUNT`).
  - Ephemeral client device state (`vyaj_infinity_offline_v1` pending unsynced IndexedDB queue — must be drained before restore/month close — and local UI PIN/biometric credentials).

---

## 7. Future Feature Onboarding Contract & PR Checklist

Before adding or editing any feature:
1. **DAG & SW Precache:** Respect layer direction (`core -> ui/data -> guardian/features -> main.js`), add every new `src/**/*.js` path to `CORE_ASSETS` in [sw.js](sw.js), and bump `CACHE_NAME`.
2. **Exact Integer Money Math:** Perform all currency arithmetic in `BigInt` paise (`toPaise`, `paiseToRupees`, `calcInterestPaise` in `src/core/ledger-v16.js`); never introduce floating-point rupees into balances or ledgers.
3. **Spark + Blaze Dual Compatibility:**
   - Any direct client Firestore write in `src/data/*` must respect `firestore.rules` in `legacy(uid)` mode: check `guardMonths`, keep `touchedYms <= 5` (route >5-month metadata/delete checks via `guardOnlyYms`), preserve immutable `originalPrincipal`, bump `meta/ledgerRevision` on ledger/balance mutations, and avoid unrequested Blaze Cloud Function dependencies.
   - Any command wrapped in `protectedOperation` must also maintain parity with `functions/ledger.js` and `functions/integrity.js`.
4. **Validation & Conflict Safety:** Validate payloads with `assertSafeFirestorePayload` (`no undefined / NaN`), enforce `docVersion` checks (`assertNoVersionConflict`), and never forge internal payment modes (`allowInternalMode: false` by default).
5. **Required Pre-Merge Verification:**
   - `npm run verify` (`check-architecture.mjs --syntax`, `eslint .`, `npm run build`, `npm test`)
   - `npm audit --audit-level=moderate`
   - Firestore Emulator suites (`tests/firestore-security.test.mjs` + `tests/spark-rules.test.mjs`)
   - Chromium Playwright emulator checks (`tests/emulator_browser.py` + `tests/authenticated_browser.py`)

---

## 8. Performance Benchmark & Verification Summary

Measured locally with `node scripts/benchmark.mjs` on a synthetic **1,000-borrower (12 months history each) + 500-udhaari** portfolio (`ts-bigint` vs `rust-wasm` parity `wasmParityOk: true`):

| Metric | Baseline (`cf979b4`) | TypeScript + Rust WASM (`feat/ts-rust-self-healing`) | Notes |
|---|---|---|---|
| `computeBorrowerLedger_x1000` (JS vs Rust WASM) | `184.06 ms` | `145.15 ms` JS / **`42.42 ms` Rust WASM (`3.42x`)** | Exact `i128`/`BigInt` paise parity (`35,287` B WASM) |
| `getUnifiedMonthReport_cold` | `120.11 ms` | `138.80 ms` | Cold report cache fill |
| `getUnifiedMonthReport_memoized` | `0.25 ms` | **`0.22 ms`** | ~`630x` faster on warm UI reads |
| `runFinancialReconciliationAudit` | `5.40 ms` | **`4.96 ms`** (`auditClean: true`) | Zero discrepancy audit check |
| `timeMachine_inspectPortfolioAtDate` | *(arg fix applied)* | `115.74 ms` (`1000` active) | Historical point-in-time snapshot |
| `matchesSmartSearch_x1000` | `6.79 ms` (`334` hits) | `7.39 ms` (`334` hits) | Bilingual phonetic Marathi/English match |
| `heapDeltaMb` | `10.22 MB` | **`7.84 MB`** | Peak heap delta over full benchmark run |

