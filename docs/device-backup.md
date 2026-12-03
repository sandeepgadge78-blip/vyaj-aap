# Device folder backup — review checkpoint

Baseline: cf979b40c22a0f6c1dd2f529dcb0e789c156d73b.
Scope: add an opt-in device-file backup, independent of the existing cloud backup, ledger, and Firebase rules. No production deployment or billing change.

## Behavior
- Select a dedicated directory in a supporting HTTPS browser; set a separate 12+ character recovery passphrase. Keep a copy of this passphrase outside the device.
- First configuration saves immediately. On the 15th and last calendar day (Asia/Kolkata), the unlocked, visible application checks and saves on the first eligible execution. It checks on return to foreground and network reconnection; one bounded timer is used while visible.
- A missed slot captures current data, not a reconstructed historical month-end image. The filename contains the actual capture date and random ID.
- Files are inside Vyaj_Hishob_Backup/account-<hash>/YYYY/MM. Existing validated files with identical canonical content are reused while the device's index is retained, including prior versions and interrupted publication. Changing passphrase/folder, clearing browser storage or disabling the feature resets this index. No prior file is deleted.
- Backups use the existing encrypted export/restore format, not a new cryptosystem. The passphrase is wrapped with a non-extractable device AES-GCM CryptoKey in IndexedDB and decrypted when needed. This is not a hardware-backed secret or defense against malicious same-origin JavaScript or a compromised unlocked browser. The UI explicitly opts into remembering it; disabling removes the saved configuration and wrapped secret. Existing encrypted files remain.
- Only the existing account-image contract is included: borrowers, Udhaari, cashbook, statements, borrower documents, profile and settings. Audit collection, transaction subcollections, unsynced IndexedDB operations, IAM/Auth, server metadata and other collections are not included by that existing format. Never claim a whole Firestore disaster-recovery image. Pending offline transactions block capture until synchronization; manual existing emergency export remains available.
- Browser folder permission, Web Locks and IndexedDB support are required for automatic folder writes; existing manual encrypted download remains available. No guarantee while the PWA is closed. Folder permission can expire. A failed write may leave an unverified file; it is never marked successful and existing verified files are preserved.
- Cloud rolling backup/monthly retention is out of scope in this patch. No changes to production rules, cloud storage or Spark plan.

## Testing and release
New Node tests use deterministic folder and IndexedDB mocks; they do not certify actual Android folder access or browser key persistence. Existing CI suites must pass on the exact candidate revision. Before merge, verify on an isolated account in Android Chrome: setup, background/foreground and reopening, permissions revoked/regranted, browser storage clearing, same-data dedup, readback/decryption using a fresh browser and independent recovery passphrase, wrong password, interrupted write, device lock/account switch, storage exhaustion, offline/reconnect, and complete restore preview without production writes. Verify no impact on financial flows or existing backup and restore. Do not merge/deploy until approved and all mandatory release evidence is available.

Rollback: disable the new feature in the vault (removes local configuration only); revert the isolated code changes with a new service-worker cache version. Keep encrypted backup files and passphrase.

Status: candidate code and tests added. Actual CI status must be obtained from GitHub Actions; actual Android tests NOT TESTED.
