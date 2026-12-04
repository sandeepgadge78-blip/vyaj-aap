# Backup integrity checkpoint — draft only

Baseline dc7070c032c72028d076b94ad8cef7ab4c795b6b passed 73/73 security assertions on both Firestore emulators with zero expression-limit, RPC and lock-timeout entries, plus 58/58 unit/regression tests and authenticated ledger/browser checks. No production release was approved.

## Changes
- Validate current account before/after every generation read and before chunk writes/pointer publication. Reject a backup owned by another account.
- New UUID generations require a SHA-256 manifest, full format-3 account image and imageDigest; verify every chunk index/count and nonempty content, full SHA-256 and imageDigest before accepting. Existing unchunked and latest_chunk_ legacy files can still be read, with no claim of authenticity if they lack a digest.
- Bound new writes to 500 chunks and 64 MiB, matching the client Rules count and server seal byte limit. Legacy reads have a defensive 512 chunk / 64 MiB bound; exceptionally large historical copies need an isolated recovery process rather than an unbounded client read. Reject malformed prefixes and counts. Never delete prior backups or overwrite their chunks. Interrupted writes can leave orphan chunks; no automatic cleanup.
- Add actual WebCrypto encrypted round-trip, wrong-password, ciphertext/hash tamper tests and mocked Firestore I/O for chunk corruption, missing middle chunk, count/path validation and legacy read compatibility. Bump service worker cache.
- The tests are not a physical Android file picker or filesystem test. The account-image format still excludes audit/subcollection/queue/server metadata; an unkeyed cloud hash does not prove authenticity against an authorized malicious writer. Spark-only restore/seal limitations remain.

## Android isolated acceptance
Do not use the production account. Use an isolated emulator/staging build, sample borrower with ₹45,000.25, an Udhaari and Cashbook row. Open in a supporting Android browser on a secure origin. Enable device folder backup and choose a separate recovery passphrase and test folder. Confirm initial file exists, unchanged rerun does not duplicate, changed sample data generates a second file, lock/offline/pending writes prevent capture, permission revoke/regrant works, clearing test browser storage and reselecting the same folder recovers dedup. Copy the encrypted file to a fresh test browser, verify wrong password fails, correct password restores only into the isolated account, and balances/counts reconcile. Test interrupted writes, full storage, account switch and reopening. Do not clear actual app storage or restore into production. Unsupported Android directory API must use the existing manual encrypted download instead. No native device claims without evidence.

## Remaining release gates
Reversal and Cashbook immutable per-entry data model, full trusted cloud sealing/restore without enabling paid services, cross-device consistency and full Android acceptance remain unresolved. Keep the green baseline and this candidate separately identifiable. No merge, production deployment, billing changes or data migration without approval. Actual new CI results pending.
