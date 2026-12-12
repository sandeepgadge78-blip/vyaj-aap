# AI X v3.5.2 review candidate

[Phone test checklist in Roman Marathi](ai-next-phone-test.md)

## Baseline and cutover

The clean checkout of main at 1facadbb533e408c28e4e5401a3d9be4ed4f4efa passed 161 tests before changes. The original lockfile SHA-256 was 18824d738f7216884c13d416f0f04bf8b14b516a2c83997b6f73f2c0412762d4. No other PR or local patches were included.

The previous 18 TypeScript modules and 18 generated modules, their CSS, worker entries and header controller have been retired. Main loads one assistant after owner authentication and the existing unlock gate. The separate application screens remain available. The [coverage table](ai-next-coverage.md) records all 113 source identifiers, including the 31 tool destinations. Some old tests asserted internals that no longer exist. The new suite retains the 105 language examples, tests the new contract, and exercises the real repository with synthetic emulator accounts. The two suite counts measure different behaviors. Full legacy parity has not been established.

## Financial safety

The candidate supports one owner-confirmed AI action, a receipt for today's payment toward current-month interest within the outstanding amount. Other actions use previews or existing manual screens. No automatic payment, cloud model execution or offline posting is supported. No production configuration was changed.

1. The client checks the active owner, unlock state, connectivity, pending queue and account version. It shows the name, ID, mode, date, amount, principal, interest, paid and remaining balances.
2. The callable requires Firebase password or Google authentication. Outside the isolated demo emulator it requires the configured Firebase project, a verified App Check token from its web app and a non-revoked ID token. An existing managed ledger or strict cutover is required. The transaction checks the registered session and remote kill switches.
3. The server reconstructs the BigInt plan and issues a challenge scoped to its digest, session, device registration timestamp and two-minute deadline. The next preview on that device supersedes it. A new Firebase login must occur in a later second. The PIN or biometric prompt protects the local UI. It cannot serve as remote proof of identity.
4. After approval the client reserves the operation ID in IndexedDB. The server transaction rechecks the live plan, revision, month, registration and grant, then verifies the repository's projected totals against the preview. The receipt, audit, optional linked cashbook entry, ledger revision and grant consumption commit together. An identical retry returns the existing result.
5. After an uncertain result, use Doctor to check server receipts. Never resubmit an old proposal. V3 requires the exact digest. V2 collection receipts created before receipt hashes are checked separately against the owner’s server-only transaction registry, payment ID, original payment history and receipt. The comparison includes amount in paise, account, month, timestamp, type and payment mode. A match establishes that a receipt was recorded. It does not authenticate the old plan. Missing evidence or a conflict still blocks posting. Check the ledger before recording any replacement.

Legacy chat import requires an explicit owner action and a separate passphrase. The original source stays intact, including any old plaintext. The financial backup excludes the local assistant database. The separate encrypted chat file contains saved chats and a read-only review report for pending and legacy entries. The report never becomes a payment queue. The 16 MB file requires the same owner and one common passphrase across the saved chats, checks every chat before the import preview, and adds only new snapshots in one IndexedDB transaction. Explicit removal targets only reviewed encrypted chats and preserves the source and ledger. Gemini receives only fixed synthetic exercises after consent. Its key lives in memory.

## Evidence for this candidate

| Suite | Local result |
|---|---|
| Node 22.24.0, `npm run verify` | 167 passed, zero failed or skipped. Typecheck, generated JS, 82-module architecture and syntax check, lint, build, WASM parity and performance budgets passed. |
| `npm run test:rules` | 73 passed, zero failed or skipped. No 1,000-expression diagnostics. Borrower update dispatch now separates migration and ordinary edits. |
| `tests/authenticated_browser.py` | 97 checks passed on loopback Auth, Firestore and Functions emulators with synthetic credentials. |
| `tests/emulator_browser.py` | 16 destinations at 390 and 1280 pixels, manual ledger controls, backup reminder, encrypted export tracking and 200-borrower rendering passed. |
| `python tests/ai_worker_upgrade.py` | Chromium waited for two prior clients, retained unrelated cache and local storage, and loaded the built shell, JS, CSS, WASM and parser offline. Uses a synthetic prior worker and locally supplied Firebase SDK. |
| `npm audit --audit-level=moderate` | Zero reported vulnerabilities. |

Run the two Firebase browser suites using their respective workflow environments in .github/workflows. Use the demo project only. Run the worker check from the repository root after the build with Playwright Chromium installed. VYAJ_CHROME can point to local Chromium.

The release directory measured 2,667,054 bytes. Sorted checksum manifest SHA-256 was `b878cc609e215bfba2552254ffa0c8b1c4db9eb90f90152bc4bbf7be17ec6c9f`. Recompute inside dist with the following command.

~~~sh
find . -type f -print0 | LC_ALL=C sort -z | xargs -0 sha256sum | sha256sum
~~~

## Blueprint acceptance review

The observations below cover the synthetic fixtures only. The last column distinguishes remaining field checks and unsupported operations.

| ID | Verified behavior and evidence | Remaining limit |
|---|---|---|
| T01 | Security and ledger tests preserve 0.01, 0.10 and 999999.99, reject unsafe numeric inputs and compare exact balances. | Existing Number adapters require exact round trips. |
| T02 | Ledger and browser tests isolate noncash waivers and corrections, keep principal intact and link cash once. | Split and principal receipts still use manual screens. Full cross-report parity is unverified. |
| T03 | The 105-case harness plus typo, ambiguous name, month, mode and negation tests pass. | Language coverage is bounded by fixtures. |
| T04 | Changed account, mode, digest, expiry, revision and late provider responses are rejected. | Every possible interruption point has not been simulated. |
| T05 | Missing or stale login, forged challenge, wrong PIN, cross-owner writes, revoked registration, direct payment and grant access fail. A mocked HTTPS client loads the configured site key, refuses absent configuration and sends the App Check header only after renewed identity checks. | Real App Check, Google popup and live token revocation require separate validation. |
| T06 | Two synthetic device registrations racing one revision produce one effect. Two tabs reserve once. A lost acknowledgement recovers without replay. | Separate hardware remains untested. |
| T07 | Offline AI writes stop, manual queue replay is idempotent, quota failure preserves pending IDs. | Physical storage exhaustion and crash timings remain unverified. |
| T08 | Closing after approval blocks commit. Closed archive tests and rules pass within expression limits. | Historical transfer and reversal remain manual. |
| T09 | Provider payload allowlist, schema, untrusted text, unknown tool and owner boundaries are tested. | No automated OCR-to-ledger path. Full device OCR review is pending. |
| T10 | Mocked 401, 403, 429, 5xx, timeout, local quota, cancellation and malformed output fail safely. | Live model availability and price have not been checked. |
| T11 | Financial backup seal, readback, wrong key, corrupt file, cancellation and repeated encrypted recovery pass on emulators. Encrypted chat import passes in a fresh Chromium profile. | Physical device recovery is pending. |
| T12 | Mobile viewport interactions, PIN, cancellation, exact receipt selection and editable local voice drafts with simulated speech pass. | Physical Samsung PWA, microphone, biometrics, back button, accessibility and folder permissions remain unverified. |
| M01 | Tests enumerate 113 IDs. Browser clicks on each of 31 owner-scoped controls trigger the expected navigation callback once. | Mapping does not establish end-to-end parity for every tool. |
| M02 | Retirement scan covers source, generated JS, CSS, worker and dist. | Installed older clients may persist. |
| M03 | Repeated mount creates one dialog. Owner change and unmount clear it. | Hardware background transitions remain unverified. |
| M04 | Opt-in encrypted import preserves source, rejects another owner, tampered files and wrong keys. Reviewed removal keeps later chats. | Only synthetic histories tested. |
| M05 | Repeated import, 300 legacy IDs, corruption quarantine, duplicate reservation and quota failure pass. | Interruption at every migration step remains unverified. |
| M06 | Lost V3 reply resolves from receipt. Synthetic committed, queued and unknown V2 collections match the authoritative receipt without replay. Conflicting IDs and malformed hashes remain blocked. | Customer data was not accessed. Direct legacy writes without a server registry entry need manual review. |
| M07 | Two open tabs delay worker activation. Changed session and revision invalidate approval. | Full prior APK upgrade and blocked database upgrade remain unverified. |
| M08 | Fresh build, offline worker and retired asset checks pass. | Local SDK fixtures replace CDN requests. |
| M09 | Kill switch closes the dialog, retains the ledger and allows a fresh session when cleared. | No live rollback exercised. |
| M10 | Fixed prompts exclude history. Cancellation and clearing the session key prevent reuse. | No live provider traffic. |

## Release and rollback

Keep this candidate under review until the applicable device and cloud checks above pass. A Git merge alone does not configure App Check, publish the rules or install the updated callable. Review rules and server changes together before any separately authorized rollout. Do not enable billing or migrate live accounts as part of testing.

To disable locally, set aiNext.disabled to 1 in localStorage and reload. The server and UI honor the existing remote killedFeatures keys vyajMitraAi, aiNext and vyaj_mitra_core. Close old tabs during upgrades. Preserve receipts, both journals and history. Never replay proposals or reinstall the retired runtime as a fallback.
