# Cashbook mutation integrity — candidate only

Baseline fd89a709a4b2119e712f019fd517f133b5a536af completed the Ledger and both Firestore security workflows successfully. The previously added backup integrity checkpoint remains unchanged.

This candidate adds a shared, non-mutating planner to direct cashbook writes, offline replay (same repository handler) and trusted server linked cashbook generation. It checks exact safe integer paise round-trip, positive numeric amount, valid dates and matching month, entry/receipt identity, and preserves prior rows. A replay is a no-op only if exactly one existing matching financial movement is identical; a conflicting movement is rejected. Deletion refuses ambiguous duplicate IDs and month/date mismatches rather than deleting multiple old entries. Legacy rows without a month can use their valid date for deletion. Existing backup restore and list storage are unchanged. The service worker cache is bumped.

The regression test covers replay conflicts, fractional paise, non-finite values, invalid dates, ambiguous deletion, legacy missing month, valid additions and unchanged source rows. CI must actually run; no local or physical Android verification is claimed.

## Remaining limitations

- The client-only Firestore legacy cashbook rule still cannot validate every row of an arbitrarily long mutable list or protect every closed-month row against a malicious authenticated direct writer. This is defense in depth in the shared repository/server code, not a new Firestore authorization guarantee. Full per-entry document migration and reconciliation, including linked receipts, restore, offline queue and month archives, need an isolated compatibility rehearsal before any cutover.
- Reversal still uses mutable historical arrays. No schema changes or data migration in this commit.
- The manual delete feature is preserved for a uniquely identified entry in an open month. Conflicting legacy rows require reconciliation, not silent modification. Identical replays preserve existing note/timestamp; financial identity includes amount/date/month/type/mode and receiptKey.
- No paid services, production data writes, deploy or merge. Physical Android and large legacy account tests remain NOT TESTED.
