# AGENTS.md — Vyaj Hishob Vahi Enterprise 360 Engineering & Safety Contract

This repository manages **real financial lending records, Udhaari ledgers, monthly closing archives, cashbook entries, and encrypted backups**. Every future change MUST uphold these non-negotiable architectural, financial, and security invariants.

---

## 1. Strict Layered DAG Architecture (Automatically Enforced)

Run `node scripts/check-architecture.mjs --syntax` before committing. Circular imports and layer violations fail CI automatically.

```
src/core/          Pure config, state store, feature flags, BigInt math, validation
   ▲
src/ui/            DOM helpers, icons, offline QR (imports: core, ui only)
src/data/          Firestore transactions, offline queue, backups (imports: core, data only)
   ▲
src/guardian/      Audit, error detection, time machine, self-tests (imports: core, data, ui, guardian)
   ▲
src/features/      Modals and screens (imports: core, data, ui, guardian, features)
   ▲
src/main.js        Bootstrap, auth/PIN gate, routing, top-level wiring
```

### Hard Boundaries
1. **No Firestore Primitives Outside `src/data/` and `src/core/firebase.js`**: `src/features/` and `src/guardian/` MUST NEVER import `db`, `getUserPaths`, or `FieldValue` directly. All Firestore reads/writes and server callables (`src/data/trusted.js`, `functions/*`) go through repository functions in `src/data/`.
2. **No Circular Imports**: Zero ESM cycles across `src/`.
3. **Service Worker & Packaging Completeness**: Every `.js` module created under `src/` MUST be added to `CORE_ASSETS` in `sw.js`, and `CACHE_NAME` MUST be bumped on asset/behavior updates. Keep `scripts/build.mjs` (`dist/`) packaging in sync.
4. **Icon Safety**: Every `svgIcon("<key>")` call MUST reference an existing key in `src/ui/icons.js`.
5. **CommonJS Compatibility**: `scripts/send-reminders.js` and `scripts/ledger-cutover.cjs` / `functions/*.js` are CommonJS (`require("firebase-admin")`) executed in Node / Cloud Functions / `.github/workflows/promise-reminders.yml`. Do NOT add `"type": "module"` to `package.json`.

---

## 2. Financial Accuracy & Data Integrity Invariants

1. **Exact `BigInt` Paise Arithmetic**:
   - ALL rupee-to-paise conversions, interest computations, allocations, rounding (`divRoundHalfUp`), and ledger totals MUST use `src/core/ledger-v16.js` helpers (`toPaise`, `paiseToRupees`, `calcInterestPaise`, `computeBorrowerLedger`).
   - Do NOT use raw IEEE-754 floating-point math for balances, interest rates, or cumulative sums.
2. **Single Source of Truth**:
   - UI cards, Passbook, Foreclosure, Dashboard summary, PDF/CSV exports, Month Activity, Financial Audit, and Time Machine MUST agree on collections, compounding (`v18Compound.history`), receipt corrections (`receiptCorrections`), and `principalHistory`.
3. **Non-Cash vs Cash Boundary**:
   - Opt-in compounding (`v18Compound`), `"Advance Wallet"` applications, and Udhaari-to-Borrower conversions (`convertedFromUdhaariId`) MUST NEVER inflate cash collections or cash-out expenses in Dashboard/Month Activity/Reconciliation.
4. **Valid Cashbook `kind` Values**:
   - Callers of `maybeAutoPostCashbook` MUST pass `kind` as `"borrower"`, `"udhaari"`, or `"udhaari_out"` — NEVER `"CREDIT"` or `"DEBIT"`.
5. **CSV Formula Sanitization & XSS Safety**:
   - Every HTML interpolation MUST pass user/stored text through `esc(...)` from `src/ui/dom-utils.js`.
   - Every CSV export MUST neutralize leading `=`, `+`, `-`, `@`, `\t`, `\r`.

---

## 3. Security, Concurrency & Closed-Month Protection

1. **Closed Months Are Immutable (`firestore.rules` + `guardMonths`)**:
   - Once `monthlyArchives/{ym}` has `closed: true`, historical ledger fields (`paidMonths`, `partialPayments`, `customCashPaid`, `customPastDues`, `extraOut`, `extraIn`, `v16InterestLocks`, `startYm`, Udhaari `givenYm`) MUST NOT be mutated for that month. Corrections belong in open months (`receiptCorrections` / `PAYMENT_REVERSAL` / adjustment rows).
2. **Every Ledger Write Includes Audit & Idempotency Proofs**:
   - Payments MUST record unique `txId`, update `paymentIds.{txId}: true`, append to `paymentHistory`, create `/users/{uid}/borrowers/{id}/payments/{txId}`, list modified open months in `touchedYms`, bump `docVersion`, and update `meta/ledgerRevision`.
3. **PIN Gate Before Sync**:
   - In `src/main.js`, `#appShell` stays hidden and `startBorrowersSync` / `startUdhaariSync` / `pullUserMetaAndCashbook` MUST NOT start until PIN/biometric verification completes when PIN lock is enabled.
4. **Never Weaken Security Rules or Tests**:
   - Do NOT relax `firestore.rules` or skip/invert assertions in `tests/firestore-security.test.mjs`, `tests/ledger.test.mjs`, `tests/advanced.test.mjs`, `tests/remediation.test.mjs`, or `tests/emulator_browser.py` just to force green CI.

---

## 4. Verification Protocol Before Pushing

Run all applicable local checks cleanly:
```bash
npm run verify
```
(`npm run verify` runs `node scripts/check-architecture.mjs --syntax`, `eslint .`, `node scripts/build.mjs`, and `node --test tests/ledger.test.mjs tests/advanced.test.mjs tests/remediation.test.mjs tests/finance.test.mjs`.)
For changes touching `firestore.rules`, `firebase.json`, `functions/*`, `src/data/*`, or `tests/firestore-security.test.mjs`, run the Firebase Emulator security suite (`tests/firestore-security.test.mjs`) as well.
