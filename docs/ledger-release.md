# Ledger release gate

The reference revision is `c91886a69b0879b6aea31088bebc03d5518140e4`. This draft introduces a coordinated PWA, Firestore Rules and Node 22 Functions release. Production approval is pending.

## Historical interpretation

A current principal edit creates an effective monthly term and a non-cash adjustment. The first edit retains the pre-edit terms for earlier months. The original loan amount and historical receipts stay available for reconciliation. Existing fixed monthly interest takes precedence until explicitly changed. A future scheduled term or lock remains effective on its own date. A previously ambiguous legacy edit cannot be reconstructed from today's balance alone.

## Backup and rehearsal

1. Record the current deployed application revision, Functions versions, ruleset ID, runtime configuration, IAM bindings and index definitions. Inventory legacy subcollections including per-borrower payment documents and attachments.
2. Under separately approved maintenance, pause client and scheduled writes, drain each device queue and record the restore point. Take a Firestore managed export into an access-controlled versioned bucket. Retain the previous app and rules independently. Export Authentication users and provider configuration through the authorized administrator where required. An in-app copy does not include IAM, Authentication or all server metadata.
3. Restore the export to a separately authorized isolated environment. Reconcile account and document counts, opening/current balances and monthly receipts in integer paise. Check sample attachments and closed statements. Keep the original export immutable. Exercise interrupted restore and a second restore of the same image.
4. Run the cutover inventory in dry-run mode. It scans collection groups even when an account root document is missing. Reconcile conflicting or missing payment identities against evidence. Preserve unresolved historical rows. Do not invent identifiers or payment dates.
5. With writes frozen and the rollout independently approved, apply the idempotent index migration. It reserves existing transaction IDs, detects conflicting registry entries and sets the server-owned `integrity/strictLedger` marker. Verify the marker, registry counts, balances and original document counts. Compatibility rules permit older client contracts before the marker exists, including chunk-shape validation. The marker is a release prerequisite.
6. Verify the Functions region, database location, least-privilege service identity, billing, quotas, deployment artifact and Firestore trigger delivery. Release Functions, candidate rules and the versioned PWA as one coordinated change during maintenance. Test authenticated, denied, offline/reconnect, archive, settlement and restore paths before accepting writes. Retain logs and observe rejection rates, pending queues and failed backup seals.

## Rollback

Pause writes and preserve a fresh snapshot of all post-cutover records and operation receipts. Retain the strict marker, immutable chunks and transaction reservations. Roll back UI and backend only to a tested mutually compatible revision under the strict rules. If the previous direct-write client is incompatible, keep maintenance mode active. Restore into an isolated target, compare every post-cutover operation and replay reconciled entries once. A whole-database rollback needs separate approval and accounting sign-off. Rehearsing a rollback and recovering a single account are independent release gates.

## Remaining release evidence

No production data or configuration was used to test this draft. Historical legacy fixture parity, physically disconnected multi-device recovery, real provider sign-in, biometrics, voice/OCR, bank/UPI handoffs, notification delivery, device printing, and production-size transaction limits need separate evidence. Closed-month checking reads the account's closed archives. Full backup sealing reads each attachment and verifies the manifest against a consistent account snapshot. Measure both against the largest supported account. Treat missing coverage or failed checks as NO-GO.
