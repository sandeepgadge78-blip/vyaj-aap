# AI X v3.5 review candidate

## Baseline and cutover

The clean checkout of main at 1facadbb533e408c28e4e5401a3d9be4ed4f4efa passed 161 tests before changes. The original lockfile SHA-256 was 18824d738f7216884c13d416f0f04bf8b14b516a2c83997b6f73f2c0412762d4. No other PR or local patches were included.

The previous 18 TypeScript modules and 18 generated modules, their CSS, worker entries and header controller have been retired. Main loads one assistant after owner authentication and the existing unlock gate. The separate application screens remain available. The [coverage table](ai-next-coverage.md) records all 113 source identifiers, including the 31 tool destinations. Some old tests asserted internals that no longer exist. The new suite retains the 105 language examples, tests the new contract, and exercises the real repository with synthetic emulator accounts. The two suite counts measure different behaviors. Full legacy parity has not been established.

## Financial safety

- Production AI can read local data and suggest drafts. The catalogue opens manual screens. No AI posting is enabled for live Firebase accounts. The client and Functions each reject non-demo AI posting. Never point the test harness at a real project.
- Only current-month interest within the remaining amount is exercised end to end on the demo emulator. After owner approval the client reserves an ID in IndexedDB. The server reconstructs the plan from the borrower and revision inside its transaction, checks recent Firebase auth, verifies the amount, rejects expired or altered plans and uses the existing closed-month, receipt, audit and linked cashbook paths. An ambiguous result stays unknown. The local PIN is a UI gate. The emulator does not establish server-side proof of a device unlock or a live session generation.
- Open Doctor to inspect unresolved items. Server receipt checks require an explicit tap and connectivity. A legacy receipt without a matching digest remains unresolved. Never replay an old proposal. Corrupt or duplicate entries prevent demo posting. There is no background financial retry.
- The old global journal is read only for the signed-in UID. Old proposal checkpoints remain inert. The previous disabled preference and remote kill switch remain effective. Old chat is read only on request and copied with AES-GCM under an owner-bound key derived from a separate passphrase. The source stays intact, including any prior plaintext on the device. Existing backups do not include the new local assistant database. Preserve the passphrase separately.
- Gemini accepts only two fixed language exercises under explicit consent. Its key lives in memory. No user question or ledger field goes to this adapter. Model availability, price and real quota have not been checked. No provider call is required for local use.

## Verification

Local Node 22.24.0 verification passed type checking, build, architecture, lint, 163 tests and performance budgets. The release directory contained 2,646,653 bytes. The sorted file checksum manifest SHA-256 was 858d94a9cfb9fea6fa266f87d6966d7dd5aa79434081dc1e9f03ce9b8736da11. Recompute from dist using the following command.

~~~sh
find . -type f -print0 | LC_ALL=C sort -z | xargs -0 sha256sum | sha256sum
~~~

The rules suite passed 71 tests. Denied borrower updates logged the Firestore 1,000-expression ceiling. These denials need separate review before a release. Production rules were unchanged. The standalone emulator browser suite covered 16 destinations at 390 and 1280 pixels, backup reminders and ledger controls. The authenticated browser harness uses isolated Firestore, Auth and Functions emulators. It checks replay, journal persistence, owner isolation, history import, mobile receipt selection and cancellation. The worker install test uses a simulated cache.

## Release holds and rollback

Keep the build under review. No production data, live migration, cloud settings, billing, deployment, APK signing or physical device tests are part of this change. Close prior tabs before installing the new worker. Existing cached clients cannot be revoked by this change. Rehearse a mixed-version upgrade and a recovery with an isolated encrypted backup before rollout. Check Android PIN, microphone, back navigation and folder permissions on hardware. Validate provider availability, fresh identity and server-side session enforcement before considering any live AI transaction path.

For a local rollback, set localStorage key aiNext.disabled to 1 and reload. The remote vyajMitraAi kill switch is also honored. Leave app data, pending operations and both history formats intact. Do not reinstall the previous runtime as a fallback.
