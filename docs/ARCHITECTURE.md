# System Architecture & Feature Map — Vyaj Hishob Vahi Enterprise 360

## 1. Repository Inventory (Verified)

- **Entry & Shell**: [index.html](index.html), [manifest.json](manifest.json), [sw.js](sw.js), [firebase-messaging-sw.js](firebase-messaging-sw.js), [src/main.js](src/main.js), [eslint.config.mjs](eslint.config.mjs)
- **Styles**: [css/design-system.css](css/design-system.css), [css/print-a4.css](css/print-a4.css)
- **Core (`src/core/`)**:
  - [firebase.js](src/core/firebase.js): Firebase Compat SDK setup (`auth`, `db`, `FieldValue`), `getUserPaths(uid)` (includes `meta/ledgerRevision`)
  - [feature-flags.js](src/core/feature-flags.js): `simple` / `pro` / `enterprise360` modes with UID-scoped `reloadFeatureFlagsForUser(uid)`
  - [financial-validator.js](src/core/financial-validator.js): Strict input, payment (`allowInternalMode`), wallet balance, payload (`undefined`/NaN/negative top-level keys), and `docVersion` conflict guards
  - [ledger-v16.js](src/core/ledger-v16.js): Exact `BigInt` paise arithmetic (`toPaise` with scientific-notation expansion & `scaledDecimal` checks, `calcInterestPaise`, `computeBorrowerLedger` with `asOfIso`, `computeMonthCollectionBreakdown`, `computeProRataForeclosurePaise`, `buildWalletTransaction`, `calculateEmiBigInt`)
  - [store.js](src/core/store.js): Reactive state store with `resetStoreForUser(user)`, `buildMonthReport`, and `getUnifiedMonthReport`
- **Data (`src/data/`)**:
  - [trusted.js](src/data/trusted.js): Server-managed cutover & emulator detection (`resetTrustedModeCache`, `isServerManagedAccount`, `protectedOperation` calling `ledgerOperation` Cloud Function)
  - [offline-queue.js](src/data/offline-queue.js): IndexedDB encrypted queue (`createTxId`, `enqueueOfflineTx`, `syncPendingQueue`, `discardPendingTx`)
  - [month-control.js](src/data/month-control.js): `guardMonths`, `closeMonth`, `readMonthlyArchive`, `ledgerRevision` concurrency token
  - [account-image.js](src/data/account-image.js): Full account export, digest packing (`readAccountImage`, `localAccountImage`, `unpack`), and atomic in-transaction audit helper (`writeAtomicAuditLog`)
  - [borrowers-repo.js](src/data/borrowers-repo.js): Atomic borrower CRUD, payments, reversals, principal/rate edits (`principalAdjustments` + `originalPrincipal` immutability), Advance Wallet, `v18Compound`, `v16Terms`, unified promises, and borrower document CRUD
  - [udhaari-repo.js](src/data/udhaari-repo.js): Standalone Udhaari CRUD, top-ups (`additions`), partial/full returns, atomic Udhaari-to-Borrower conversion
  - [cashbook-repo.js](src/data/cashbook-repo.js): Cashbook entries (`maybeAutoPostCashbook`), business profile, app settings, and FCM token persistence
  - [receipt-book.js](src/data/receipt-book.js): Receipt listing, signed daily method reconciliation (`reconcileDay`), atomic receipt corrections (`correctReceipt`)
  - [migration-engine.js](src/data/migration-engine.js): Schema v1 -> v2 non-destructive backfill (`paymentIds`, `processedTxIds`, `docVersion`) with quota-safe recovery snapshot (`migrateBorrower`)
  - [backup-vault.js](src/data/backup-vault.js): Chunked Cloud backup manifests (SHA-256 verified + `backupSeals` / recovery jobs), AES-256-GCM encrypted export/restore, local 3-snapshot vault, recovery snapshots, monthly archives
- **Trusted Server Functions (`functions/`)**:
  - [functions/index.js](functions/index.js), [functions/integrity.js](functions/integrity.js), [functions/ledger.js](functions/ledger.js): Gen-2 `ledgerOperation` callable plus `sealBackup` and `stampLegacyAudit` Firestore triggers enforcing strict server timestamps, backup seals, recovery jobs, idempotency (`transactionIds`), and closed-month guards
- **UI (`src/ui/`)**:
  - [dom-utils.js](src/ui/dom-utils.js): `esc`, IST `fmtDateShort`, phonetic search, toast, `openModal` with `onClose` stack lifecycle, `openConfirmDialog`, `openPromptDialog`, `printPureWhiteA4`
  - [icons.js](src/ui/icons.js): Offline SVG icon paths (`ICON_PATHS`)
  - [qr-offline.js](src/ui/qr-offline.js): Offline ISO-18004 vector UPI QR generator
- **Guardian (`src/guardian/`)**:
  - [error-detector.js](src/guardian/error-detector.js): Duplicate tx/timestamp, ledger mismatch, rate/date/Udhaari sanity scanner
  - [error-monitor.js](src/guardian/error-monitor.js): Global error & promise listener, burst crash recovery banner
  - [financial-audit.js](src/guardian/financial-audit.js): Independent BigInt portfolio audit (accounts, totals, principal history, `principalAdjustments`, collections + receipt corrections, Advance Wallet integrity)
  - [self-tests.js](src/guardian/self-tests.js): In-app financial & idempotency self-test suite (non-polluting)
  - [time-machine.js](src/guardian/time-machine.js): Historical portfolio reconstruction filtering future payments, corrections, principals, `principalAdjustments`, terms, locks, and late fees via `asOfIso`
  - [version-compare.js](src/guardian/version-compare.js): UID-scoped baseline capture & account-level delta audit
- **Features (`src/features/`)**:
  - [dashboard.js](src/features/dashboard.js), [borrowers.js](src/features/borrowers.js), [udhaari.js](src/features/udhaari.js), [foreclosure.js](src/features/foreclosure.js), [month-activity.js](src/features/month-activity.js), [pdf-reports.js](src/features/pdf-reports.js), [ledger-controls.js](src/features/ledger-controls.js), [analytics-pro.js](src/features/analytics-pro.js), [recovery-queue.js](src/features/recovery-queue.js), [reminders-fcm.js](src/features/reminders-fcm.js), [security-pin.js](src/features/security-pin.js), [smart-suite.js](src/features/smart-suite.js), [statement-parser.js](src/features/statement-parser.js), [ocr-scanner.js](src/features/ocr-scanner.js), [tools-suite.js](src/features/tools-suite.js)
- **Security Rules, Automation, Release Docs & Tests**:
  - [firestore.rules](firestore.rules), [firebase.json](firebase.json), [docs/ledger-release.md](docs/ledger-release.md)
  - [scripts/check-architecture.mjs](scripts/check-architecture.mjs), [scripts/build.mjs](scripts/build.mjs), [scripts/send-reminders.js](scripts/send-reminders.js), [scripts/ledger-cutover.cjs](scripts/ledger-cutover.cjs)
  - [tests/ledger.test.mjs](tests/ledger.test.mjs), [tests/advanced.test.mjs](tests/advanced.test.mjs), [tests/remediation.test.mjs](tests/remediation.test.mjs), [tests/finance.test.mjs](tests/finance.test.mjs), [tests/firestore-security.test.mjs](tests/firestore-security.test.mjs), [tests/emulator_browser.py](tests/emulator_browser.py), [tests/authenticated_browser.py](tests/authenticated_browser.py)
  - [.github/workflows/checks.yml](.github/workflows/checks.yml), [.github/workflows/firestore-security.yml](.github/workflows/firestore-security.yml), [.github/workflows/promise-reminders.yml](.github/workflows/promise-reminders.yml)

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
