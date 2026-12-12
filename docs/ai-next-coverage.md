# AI X coverage at cutover

The source inventory is from 1facadbb533e408c28e4e5401a3d9be4ed4f4efa. Each row identifies the nearest successor or manual destination. The evidence column names a related suite. A suite alone does not certify every action in a group. Abbreviations refer to tests/vyaj-mitra-*.test.mjs. Some screens support review only. Only current-month interest has an AI posting path. Live use requires the [cutover checks](ai-next-cutover.md). All test evidence uses synthetic accounts.

| ID | User action or control | Implementation or screen | Related checks | Boundary |
|---|---|---|---|---|
| 001 | Amounts and dates | intent | p0-phase1a | Draft only for promises |
| 002 | Identity, expiry and replay | ai-plan, ai-operations, ai-journal | security + authenticated_browser.py | Current interest only |
| 003 | Classification and ambiguity | intent | phase2-brain + nlp + typo | No financial authority |
| 004 | Classification and ambiguity | intent | phase2-brain + nlp + typo | No financial authority |
| 005 | Owner and conversation lifecycle | entry | e2e + authenticated_browser.py | One borrower, bounded memory |
| 006 | Separate steps and fail-stop | intent | phase2-brain | Batch execution disabled |
| 007 | Local speech and optional models | entry | v330-ui | Device required, no model installation |
| 008 | Recovery and restore | backup-vault, Guardian | authenticated_browser.py + emulator_browser.py | Manual, device restore pending |
| 009 | Identity, expiry and replay | ai-plan, ai-operations, ai-journal | security + authenticated_browser.py | Current interest only |
| N01 | Owner gate and closed months | ai-operations, functions/ledger.js | authenticated_browser.py | Managed accounts only |
| N02 | Owner gate and closed months | ai-operations, functions/ledger.js | authenticated_browser.py | Managed accounts only |
| N03 | Identity, expiry and replay | ai-plan, ai-operations, ai-journal | security + authenticated_browser.py | Current interest only |
| N04 | Owner gate and closed months | ai-operations, functions/ledger.js | authenticated_browser.py | Managed accounts only |
| N05 | Identity, expiry and replay | ai-plan, ai-operations, ai-journal | security + authenticated_browser.py | Current interest only |
| N06 | Identity, expiry and replay | ai-plan, ai-operations, ai-journal | security + authenticated_browser.py | Current interest only |
| N07 | Identity, expiry and replay | ai-plan, ai-operations, ai-journal | security + authenticated_browser.py | Current interest only |
| N08 | Amounts and dates | intent | p0-phase1a | Draft only for promises |
| N09 | Amounts and dates | intent | p0-phase1a | Draft only for promises |
| N10 | Amounts and dates | intent | p0-phase1a | Draft only for promises |
| N11 | Mode and allocation review | entry, reports | smart-jama + read | No automatic split posting |
| N12 | Classification and ambiguity | intent | phase2-brain + nlp + typo | No financial authority |
| N13 | Duplicate audit and daily status | reports | p0-phase1c | Local |
| N14 | Duplicate audit and daily status | reports | p0-phase1c | Local |
| N15 | Drawer, local chat and cancellation | entry, ai-journal | authenticated_browser.py + v330-ui | Mobile browser only |
| N16 | Drawer, local chat and cancellation | entry, ai-journal | authenticated_browser.py + v330-ui | Mobile browser only |
| N17 | Identity, expiry and replay | ai-plan, ai-operations, ai-journal | security + authenticated_browser.py | Current interest only |
| N18 | Identity, expiry and replay | ai-plan, ai-operations, ai-journal | security + authenticated_browser.py | Current interest only |
| N19 | Duplicate audit and daily status | reports | p0-phase1c | Local |
| N20 | Identity, expiry and replay | ai-plan, ai-operations, ai-journal | security + authenticated_browser.py | Current interest only |
| F01 | Classification and ambiguity | intent | phase2-brain + nlp + typo | No financial authority |
| F02 | Totals, priority and diagnostics | insights, reports | phase3-6-complete | Local projections, bank matches require review |
| F03 | Totals, priority and diagnostics | insights, reports | phase3-6-complete | Local projections, bank matches require review |
| F04 | Totals, priority and diagnostics | insights, reports | phase3-6-complete | Local projections, bank matches require review |
| F05 | Recovery and restore | backup-vault, Guardian | authenticated_browser.py + emulator_browser.py | Manual, device restore pending |
| F06 | Annual statement, simulations, reversals | projections | phase3-6-complete | No automatic corrections |
| F07 | Receipt scan | ocr-scanner | emulator_browser.py | Manual, device validation pending |
| F08 | Local speech and optional models | entry | v330-ui | Device required, no model installation |
| F09 | Search and acceleration | intent, store, wasm-engine | phase3-6-complete + wasm-selfheal | Synthetic only, hardware tiers unverified |
| F10 | Totals, priority and diagnostics | insights, reports | phase3-6-complete | Local projections, bank matches require review |
| F11 | Annual statement, simulations, reversals | projections | phase3-6-complete | No automatic corrections |
| F12 | Mode and allocation review | entry, reports | smart-jama + read | No automatic split posting |
| F13 | Totals, priority and diagnostics | insights, reports | phase3-6-complete | Local projections, bank matches require review |
| F14 | Annual statement, simulations, reversals | projections | phase3-6-complete | No automatic corrections |
| F15 | Totals, priority and diagnostics | insights, reports | phase3-6-complete | Local projections, bank matches require review |
| F16 | Guided category and mode | entry | authenticated_browser.py | No automatic choice |
| F17 | Privacy, history and status | ai-journal, provider | security + authenticated_browser.py | No raw diagnostic export |
| F18 | Owner and conversation lifecycle | entry | e2e + authenticated_browser.py | One borrower, bounded memory |
| F19 | Identity, expiry and replay | ai-plan, ai-operations, ai-journal | security + authenticated_browser.py | Current interest only |
| F20 | Owner-only tool lookup | tools | v330-ui | Manual allowlist |
| F21 | Search and acceleration | intent, store, wasm-engine | phase3-6-complete + wasm-selfheal | Synthetic only, hardware tiers unverified |
| F22 | Classification and ambiguity | intent | phase2-brain + nlp + typo | No financial authority |
| F23 | Drawer, local chat and cancellation | entry, ai-journal | authenticated_browser.py + v330-ui | Mobile browser only |
| F24 | Privacy, history and status | ai-journal, provider | security + authenticated_browser.py | No raw diagnostic export |
| F25 | Totals, priority and diagnostics | insights, reports | phase3-6-complete | Local projections, bank matches require review |
| F26 | Totals, priority and diagnostics | insights, reports | phase3-6-complete | Local projections, bank matches require review |
| F27 | Learned aliases | intent | nlp | Learning disabled, phonetic suggestions only |
| F28 | Local speech and optional models | entry | v330-ui | Device required, no model installation |
| C01 | payment.create | ai-plan → ai-operations | authenticated_browser.py | Current interest only |
| C02 | payment.decrease | projections / insights → dailyLedger | phase3-6-complete | Preview or manual only |
| C03 | payment.increase | projections / insights → dailyLedger | phase3-6-complete | Preview or manual only |
| C04 | payment.historical | tools → qpay | v330-ui | Manual screen only |
| C05 | interest.decrease | tools → preview | v330-ui | Manual screen only |
| C06 | interest.increase | tools → preview | v330-ui | Manual screen only |
| C07 | interest.waiver | projections / insights → account | phase3-6-complete | Preview or manual only |
| C08 | payment.transfer | projections / insights → dailyLedger | phase3-6-complete | Preview or manual only |
| C09 | payment.advance | tools → account | v330-ui | Manual screen only |
| C10 | payment.multi_month | tools → qpay | v330-ui | Manual screen only |
| C11 | payment.reverse | projections / insights → dailyLedger | phase3-6-complete | Preview or manual only |
| C12 | payment.date_correct | projections / insights → dailyLedger | phase3-6-complete | Preview or manual only |
| C13 | payment.mode_correct | projections / insights → dailyLedger | phase3-6-complete | Preview or manual only |
| C14 | principal.decrease | projections / insights → account | phase3-6-complete | Preview or manual only |
| C15 | principal.increase | tools → account | v330-ui | Manual screen only |
| C16 | loan.rate_change | projections / insights → account | phase3-6-complete | Preview or manual only |
| C17 | loan.settlement | tools → account | v330-ui | Manual screen only |
| C18 | period.closed_compensate | projections / insights → dailyLedger | phase3-6-complete | Preview or manual only |
| C19 | account.manage | tools → account | v330-ui | Manual screen only |
| C20 | cashbook.daily_entry | projections / insights → cashbook | phase3-6-complete | Preview or manual only |
| C21 | account.guarantor_promise | tools → account | v330-ui | Manual screen only |
| C22 | period.month_close | tools → statement | v330-ui | Manual screen only |
| C23 | reports.comms | tools → analytics | v330-ui | Manual screen only |
| C24 | system.backup_sync | tools → backup | v330-ui | Manual screen only |
| C25 | dashboard.audit | tools → audit | v330-ui | Manual screen only |
| C26 | app.navigate | tools → usearch | v330-ui | Manual screen only |
| S01 | WASM parity | wasm-engine | wasm-selfheal + perf:budget | Local |
| S02 | Identity, expiry and replay | ai-plan, ai-operations, ai-journal | security + authenticated_browser.py | Current interest only |
| S03 | Firestore isolation | firestore.rules | test:rules | Expression-limit warnings on denied updates |
| S04 | Recovery and restore | backup-vault, Guardian | authenticated_browser.py + emulator_browser.py | Manual, device restore pending |
| S05 | Drawer, local chat and cancellation | entry, ai-journal | authenticated_browser.py + v330-ui | Mobile browser only |
| S06 | Offline app and recovery | sw.js, main | v330-ui | Old clients must close |
| S07 | Domain migration | migration-engine | remediation | No live migration |
| S08 | Build integrity | scripts/check-architecture.mjs | verify | Local |
| S09 | Privacy, history and status | ai-journal, provider | security + authenticated_browser.py | No raw diagnostic export |
| S10 | Search and acceleration | intent, store, wasm-engine | phase3-6-complete + wasm-selfheal | Synthetic only, hardware tiers unverified |
| S11 | Lending and privacy compliance | manual review | none | Legal review required |
| S12 | Lending and privacy compliance | manual review | none | Legal review required |
| S13 | Gemini consent and schema | provider | security | Mock only, no account text |
| S14 | Owner-only tool lookup | tools | v330-ui | Manual allowlist |
| S15 | Totals, priority and diagnostics | insights, reports | phase3-6-complete | Local projections, bank matches require review |
| S16 | Annual statement, simulations, reversals | projections | phase3-6-complete | No automatic corrections |
| S17 | Classification and ambiguity | intent | phase2-brain + nlp + typo | No financial authority |
| S18 | Recovery and restore | backup-vault, Guardian | authenticated_browser.py + emulator_browser.py | Manual, device restore pending |
| X01 | Drawer, local chat and cancellation | entry, ai-journal | authenticated_browser.py + v330-ui | Mobile browser only |
| X02 | Offline app and recovery | sw.js, main | v330-ui | Old clients must close |
| X03 | batch.collect | intent → qpay | phase2-brain | Separate manual review |
| X04 | receipt.upi_qr | projections / insights → account | phase3-6-complete | Preview or manual only |
| X05 | action.undo_reverse | projections / insights → dailyLedger | phase3-6-complete | Preview or manual only |
| X06 | recovery.priority_list | projections / insights → recovery | phase3-6-complete | Preview or manual only |
| X07 | cashbook.voice_entry | projections / insights → cashbook | phase3-6-complete | Preview or manual only |
| X08 | Device identity | security-pin | authenticated_browser.py | Physical biometric verification pending |
| X09 | Search and acceleration | intent, store, wasm-engine | phase3-6-complete + wasm-selfheal | Synthetic only, hardware tiers unverified |
| X10 | Search and acceleration | intent, store, wasm-engine | phase3-6-complete + wasm-selfheal | Synthetic only, hardware tiers unverified |
| X11 | Search and acceleration | intent, store, wasm-engine | phase3-6-complete + wasm-selfheal | Synthetic only, hardware tiers unverified |
| X12 | Search and acceleration | intent, store, wasm-engine | phase3-6-complete + wasm-selfheal | Synthetic only, hardware tiers unverified |
