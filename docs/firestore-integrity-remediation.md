# Firestore integrity remediation — draft only

## Verified baseline
Commit 8f4d07f8c1c37ff13a2b7191c81a837b52fec4b4: 69/69 security assertions on both emulator versions, 44 expression-limit log entries in each; strict workflow failed. Authenticated browser ledger and Ledger checks passed. Neither a denied request nor a passing assertion proves all rules are below the expression limit.

## Consolidated candidate
- Explicit metadata-vs-financial route selection, preserving legacy and strict follow-up authorization. Removing a redundant catch-all false rule retains implicit default denial.
- Borrower receipt documents must match the corresponding new history row's month and any recorded amount, in the same atomic write.
- Preserve existing correction history and reject legacy migration replacements of opening principal and existing principal adjustment or custom due/cash records. Missing/null legacy fields may be initialized only with the expected empty list/map where applicable.
- Add four regression/adversarial cases without removing or inverting any existing test. The existing expression/RPC gates and both emulator versions remain mandatory.
- No client schema, cash calculations, live rules, account data, or deployment changed.

## Unresolved release gates
- Expression limit: candidate must pass on both versions; compare complete workflow logs, never suppress expected-denial diagnostics. A passing subset is insufficient.
- Reversal currently rewrites old payment-history rows. Full immutable reversal semantics require changes to reset, display, reconciliation, restore and offline replay code, plus a rehearsed migration. Do not silently replace the old behavior.
- Cashbook currently permits a mutable list; per-entry documents with immutable identifiers and reconciled totals need coordinated client/restore changes. Legacy backup manifest checks a bounded subset of chunks; full verification of arbitrarily large archives needs the trusted seal path or a separately designed bounded protocol. No claim of full integrity for the legacy path.
- Existing docs/ledger-release.md governs strict server-backed release; the Spark-only deployment constraint rules out silently enabling a paid backend. Do not enable cutover markers or publish production rules without an independently approved, compatible plan.
- Real Android file backup/restore, live authentication, large legacy fixtures and migration rollback are NOT TESTED in this draft.
- Local full suite unavailable in this environment; GitHub Actions is the actual execution gate. No merge/deploy while any required gate fails.
