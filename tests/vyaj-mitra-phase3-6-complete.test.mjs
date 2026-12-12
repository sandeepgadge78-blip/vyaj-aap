import test from "node:test";
import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";

import {
  buildAnnualClosingAndStatement,
  buildCashbookVoicePreview,
  buildCrossMonthTransferPreview,
  buildDateOrModeCorrectionPreview,
  buildPaymentAdjustmentPreview,
  buildPaymentReversalPreview,
  buildPrincipalOrRatePreview,
  neutralizeCsvCell,
  previewCombinedAdjustments,
  resolveAppNavigationTarget,
  runWhatIfSimulator
} from "../src/features/vyaj-mitra/financial-control-engine.js";
import {
  buildMorningRecoveryPriorityList,
  buildOfflineReceiptWithUpiQr,
  computeBusinessIntelligence,
  evaluateBusinessAlerts,
  explainBorrowerOutstanding,
  reconcileBankEntries,
  runDataQualityAndIntegrityAudit
} from "../src/features/vyaj-mitra/intelligence-and-audit.js";
import {
  detectHardwareProfile,
  LocalSemanticSearchIndex,
  RealLatencyTelemetry,
  RevisionKeyedLedgerCache,
  runNonBlockingTask
} from "../src/features/vyaj-mitra/perf-and-search.js";
import {
  createSafeBiometricBridge,
  evaluateBackupHealth,
  evaluateComplianceAndDpdp,
  MASTER_COVERAGE_MATRIX,
  OptInCloudAiSecurityGateway,
  RedactedAuditTimeline,
  redactSensitiveText,
  runIsolatedRestoreDrill,
  SafeLocalAliasStore,
  summarizeOfflineOperationCenter,
  verifyOptionalModelBeforeEnable
} from "../src/features/vyaj-mitra/governance-and-runtimes.js";
import { computeCanonicalDigest } from "../src/features/vyaj-mitra/canonical-plan.js";

// Synthetic borrower reproducing Master PDF Page 12 scenario cleanly:
// Monthly interest = Rs 1,000 (Rs 50,000 @ 2%), start 2025-07, active 2025-11 (5 months = Rs 5,000 total accrued).
// July paid Rs 500 -> July remaining Rs 500; Aug Rs 1,000; Sep Rs 1,000; Oct Rs 1,000; Nov Rs 500 paid -> Nov remaining Rs 500.
// Total outstanding = 500 + 1000 + 1000 + 1000 + 500 = Rs 4,000!
const PDF_SYNTHETIC_BORROWER = {
  id: "b_pdf12",
  name: "Ramesh Patil",
  mobile: "9820111222",
  principal: 50000,
  rate: 2,
  ratePeriod: "monthly",
  interestType: "reducing",
  startYm: "2025-07",
  loanDate: "2025-07-01",
  accountStatus: "active",
  docVersion: 7,
  paidMonths: {},
  partialPayments: { "2025-07": 500, "2025-11": 500 },
  paymentHistory: [
    { id: "tx_jul", txId: "tx_jul", ym: "2025-07", date: "2025-07-10", amount: 500, mode: "Cash" },
    { id: "tx_nov", txId: "tx_nov", ym: "2025-11", date: "2025-11-12", amount: 500, mode: "UPI" }
  ],
  promiseList: [{ date: "2025-11-15", note: "आज देणार", status: "pending" }]
};

test("C02 + C07 (Master PDF Page 12 exact synthetic scenario): Reduce July by Rs 200 & waive Oct Rs 500 -> July 700, Oct 500, Total 3700", () => {
  const combined = previewCombinedAdjustments(PDF_SYNTHETIC_BORROWER, "2025-11", [
    { kind: "decrease_payment", targetYm: "2025-07", amountPaise: 20000n, reason: "जास्त नोंदवलेली रक्कम कमी" },
    { kind: "interest_waiver", targetYm: "2025-10", amountPaise: 50000n, reason: "सणानिमित्त व्याज माफी" }
  ]);
  assert.equal(combined.ok, true);
  assert.equal(combined.beforeTotalOutstandingPaise, 400000n); // Rs 4,000
  assert.equal(combined.monthAfterMap["2025-07"], 70000n);     // Rs 700
  assert.equal(combined.monthAfterMap["2025-10"], 50000n);     // Rs 500
  assert.equal(combined.afterTotalOutstandingPaise, 370000n);  // Rs 3,700
  assert.equal(combined.steps[1].isCashReceipt, false);        // Waiver is distinct from cash
});

test("C08, C11-C18, C20, C26, F11, S16, X05, X07: Transfers, reversal, date/mode, principal/rate, closed-month guard, What-If, Cashbook & Annual Export", () => {
  // C08 Cross-month transfer (zero double counting)
  const xfer = buildCrossMonthTransferPreview({
    borrower: PDF_SYNTHETIC_BORROWER,
    fromYm: "2025-07",
    toYm: "2025-10",
    amountPaise: 20000n
  });
  assert.equal(xfer.ok, true);
  assert.equal(xfer.fromMonthAfterRemainingPaise, 70000n);
  assert.equal(xfer.toMonthAfterRemainingPaise, 80000n);
  assert.equal(xfer.netTotalOutstandingChangePaise, 0n);

  // C18 Closed month refuses direct edit but allows explicit compensating entry
  const directClosed = buildPaymentAdjustmentPreview({
    borrower: PDF_SYNTHETIC_BORROWER,
    kind: "decrease_payment",
    targetYm: "2025-07",
    activeYm: "2025-11",
    amountPaise: 10000n,
    reason: "test",
    isTargetMonthClosed: true
  });
  assert.equal(directClosed.ok, false);

  const compClosed = buildPaymentAdjustmentPreview({
    borrower: PDF_SYNTHETIC_BORROWER,
    kind: "closed_month_compensating",
    targetYm: "2025-07",
    activeYm: "2025-11",
    amountPaise: 10000n,
    reason: "अधिकृत समायोजन",
    isTargetMonthClosed: true
  });
  assert.equal(compClosed.ok, true);
  assert.equal(compClosed.preservesSealedHistory, true);

  // C11 + X05 Reversal
  const rev = buildPaymentReversalPreview({ borrower: PDF_SYNTHETIC_BORROWER, reason: "चुकीची नोंद" });
  assert.equal(rev.ok, true);
  assert.equal(rev.targetTxId, "tx_nov");
  assert.equal(rev.reversedAmountPaise, 50000n);

  // C12 + C13 Date & Mode correction
  const modeFix = buildDateOrModeCorrectionPreview({
    borrower: PDF_SYNTHETIC_BORROWER,
    targetTxId: "tx_jul",
    newMode: "UPI",
    reason: "ऑनलाइन आले होते"
  });
  assert.equal(modeFix.ok, true);
  assert.equal(modeFix.capabilityCode, "C13");
  assert.equal(modeFix.newMode, "UPI");

  // C14 + C16 Principal decrease & effective-dated rate change
  const pDec = buildPrincipalOrRatePreview({
    borrower: PDF_SYNTHETIC_BORROWER,
    capabilityCode: "C14",
    effectiveDate: "2025-11-15",
    amountPaise: 1000000n,
    activeYm: "2025-11"
  });
  assert.equal(pDec.ok, true);
  assert.equal(pDec.newPrincipalPaise, 4000000n);
  assert.equal(pDec.retroactiveRecalcBlocked, true);

  const rChg = buildPrincipalOrRatePreview({
    borrower: PDF_SYNTHETIC_BORROWER,
    capabilityCode: "C16",
    effectiveDate: "2025-12-01",
    newRatePercent: 1.5,
    activeYm: "2025-11"
  });
  assert.equal(rChg.ok, true);
  assert.equal(rChg.newMonthlyInterestPaise, 75000n);

  // C20 + X07 Voice Cashbook
  const cb = buildCashbookVoicePreview("आज ३०० पेट्रोल खर्च लिहून ठेव", "2025-11-15");
  assert.equal(cb.ok, true);
  assert.equal(cb.entryType, "out");
  assert.equal(cb.amountPaise, 30000n);

  // F11 What-If Simulator
  const sim = runWhatIfSimulator({
    borrower: PDF_SYNTHETIC_BORROWER,
    activeYm: "2025-11",
    principalRepaymentPaise: 1000000n,
    horizonMonths: 6
  });
  assert.equal(sim.monthlyInterestSavedPaise, 20000n);
  assert.equal(sim.horizonInterestSavedPaise, 120000n);

  // S16 Annual Closing & Formula-Neutralized CSV
  assert.equal(neutralizeCsvCell("=CMD()"), `"'=CMD()"`);
  const annual = buildAnnualClosingAndStatement(PDF_SYNTHETIC_BORROWER, 2025, "2025-11");
  assert.equal(annual.totalInterestCollectedPaise, 100000n);
  assert.ok(annual.csvContent.includes("tx_jul"));

  // C26 Navigation + Restricted disclosure
  assert.equal(resolveAppNavigationTarget("कॅशबुक उघड").screenId, "cashbook");
  assert.equal(resolveAppNavigationTarget("drop database").isRestricted, true);
  assert.equal(resolveAppNavigationTarget("crypto wallet").ok, false);
});

test("F02, F03, F04, F10, F13, F15, F25, F26, S15, X04, X06: BI, Explainability, Recovery Priority, Reconciliation, Alerts & Offline UPI QR", () => {
  const exp = explainBorrowerOutstanding(PDF_SYNTHETIC_BORROWER, "2025-11", "2025-11-15");
  assert.equal(exp.valuePaise, 400000n);
  assert.ok(exp.formulaMr.includes("4,000"));

  const bi = computeBusinessIntelligence([PDF_SYNTHETIC_BORROWER], "2025-11", "2025-11-15");
  assert.equal(bi.totalPrincipalPaise, 5000000n);
  assert.equal(bi.collectionRatePercent, 50);
  assert.ok(bi.forecastDisclaimerMr.includes("अंदाज"));

  const priority = buildMorningRecoveryPriorityList([PDF_SYNTHETIC_BORROWER], "2025-11", "2025-11-15", "संदीप फायनान्स");
  assert.equal(priority.length, 1);
  assert.equal(priority[0].hasTodayPromise, true);
  assert.equal(priority[0].requiresExplicitUserTap, true);
  assert.ok(priority[0].respectfulReminderMr.includes("नम्र आठवण"));

  const recon = reconcileBankEntries(
    [
      { refId: "UTR1", date: "2025-11-12", amountPaise: 50000n, narration: "UPI/Ramesh Patil" },
      { refId: "UTR2", date: "2025-11-14", amountPaise: 99900n, narration: "Unknown credit" }
    ],
    [PDF_SYNTHETIC_BORROWER]
  );
  assert.equal(recon[0].status, "matched");
  assert.equal(recon[0].matchedTxId, "tx_nov");
  assert.equal(recon[1].status, "unmatched");

  const dq = runDataQualityAndIntegrityAudit([
    { ...PDF_SYNTHETIC_BORROWER, mobile: "123", loanDate: "2025-02-31" }
  ]);
  assert.ok(dq.some((i) => i.code === "missing_mobile"));
  assert.ok(dq.some((i) => i.code === "invalid_date"));

  const alerts = evaluateBusinessAlerts([PDF_SYNTHETIC_BORROWER], "2025-11");
  assert.ok(alerts.length >= 1);

  // X04 Offline Marathi Receipt + Local SVG UPI QR
  const rcpt = buildOfflineReceiptWithUpiQr({
    borrower: PDF_SYNTHETIC_BORROWER,
    paidAmountPaise: 50000n,
    remainingBalancePaise: 350000n,
    ledgerMonth: "2025-11",
    paymentDate: "2025-11-15",
    bizName: "संदीप फायनान्स",
    merchantUpiId: "sandeep@upi"
  });
  assert.equal(rcpt.ok, true);
  assert.ok(rcpt.upiUri?.startsWith("upi://pay?"));
  assert.ok(rcpt.qrSvgDataUrl?.startsWith("data:image/svg+xml"));
});

test("F09, F21, S10, X09-X12 (High-Performance Architecture): 500-borrower scale benchmark, revision cache, worker dispatch & hardware tiers", async () => {
  const synth500 = [];
  for (let i = 1; i <= 500; i += 1) {
    synth500.push({
      id: `b_${i}`,
      name: i === 387 ? "Suresh Deshmukh" : `Customer Marathi ${i}`,
      mobile: `9820${String(100000 + i).slice(-6)}`,
      principal: 25000 + i * 100,
      rate: 2,
      ratePeriod: "monthly",
      interestType: "reducing",
      startYm: "2025-08",
      loanDate: "2025-08-01",
      accountStatus: "active",
      docVersion: 1,
      paymentHistory: [{ id: `tx_${i}`, txId: `tx_${i}`, ym: "2025-11", date: "2025-11-10", amount: 500 }]
    });
  }

  const idx = new LocalSemanticSearchIndex();
  idx.indexBatch("uid_sandeep", synth500);
  assert.equal(idx.size(), 500);

  const telemetry = new RealLatencyTelemetry();
  const t0 = performance.now();
  const hits = idx.search("uid_sandeep", "deshmukh");
  const searchMs = performance.now() - t0;
  telemetry.recordMs("fts_search_500", searchMs);
  assert.equal(hits[0]?.borrowerId, "b_387");
  assert.ok(searchMs < 100, `Expected <100ms indexed search over 500 borrowers, got ${searchMs.toFixed(2)}ms`);

  // Cross-owner isolation in local index
  assert.equal(idx.search("uid_other", "deshmukh").length, 0);
  // O(1) txId lookup
  assert.equal(idx.search("uid_sandeep", "tx_387")[0]?.borrowerId, "b_387");

  // X09 Revision-keyed cache hit rate
  const cache = new RevisionKeyedLedgerCache();
  for (const b of synth500) cache.getOrCompute(b, "2025-11");
  for (const b of synth500) cache.getOrCompute(b, "2025-11");
  const stats = cache.getStats();
  assert.equal(stats.hits, 500);
  assert.equal(stats.misses, 500);
  assert.equal(stats.hitRatePercent, 50);

  // X11 Hardware profiler tiers
  assert.equal(detectHardwareProfile({ deviceMemoryGb: 4, cpuCores: 4, wasmSupported: true }).tier, "lite");
  assert.equal(detectHardwareProfile({ deviceMemoryGb: 6, cpuCores: 6, wasmSupported: true }).tier, "pro");
  assert.equal(detectHardwareProfile({ deviceMemoryGb: 12, cpuCores: 8, wasmSupported: true }).tier, "ultra");

  // X10 Non-blocking task & X12 Telemetry summary
  const bgCount = await runNonBlockingTask(() => synth500.length);
  assert.equal(bgCount, 500);
  assert.equal(telemetry.summarize("fts_search_500").count, 1);
});

test("008, F17, F19, F24, F27, F28, S08, S09, S11-S14, S18, X08: Governance, Redaction, Restore Drill, Model Integrity, Cloud AI Gateway & 113-ID Coverage Matrix", async () => {
  // F17 + S09 Redaction
  const cleanLog = redactSensitiveText("Call 9820111222 PAN ABCDE1234F ID 1234 5678 9012 paid ₹500", true);
  assert.equal(cleanLog.includes("9820111222"), false);
  assert.equal(cleanLog.includes("ABCDE1234F"), false);
  assert.equal(cleanLog.includes("1234 5678 9012"), false);
  assert.equal(cleanLog.includes("₹500"), false);

  const timeline = new RedactedAuditTimeline();
  timeline.record({
    atMs: 1_000,
    ownerId: "uid_sandeep",
    category: "write",
    action: "payment.create",
    planDigest: "abc",
    rawMessage: "9820111222 ₹500"
  }, true);
  assert.equal(timeline.listForOwner("uid_sandeep").length, 1);
  assert.equal(timeline.listForOwner("uid_other").length, 0);

  // 008 + S18 Backup health & Isolated Restore Drill
  const bkpHealth = evaluateBackupHealth({ verifiedAtIso: "2026-12-10", checksum: "0123456789abcdef", lastDrillPassed: true }, "2026-12-11");
  assert.equal(bkpHealth.ok, true);

  const payload = { borrowers: [PDF_SYNTHETIC_BORROWER] };
  const checksum = computeCanonicalDigest(JSON.stringify(payload));
  const rawBackup = JSON.stringify({ schemaVersion: 4, ownerId: "uid_sandeep", checksum, payload });
  const drillOk = runIsolatedRestoreDrill(rawBackup, "uid_sandeep");
  assert.equal(drillOk.ok, true);
  assert.equal(drillOk.borrowersCount, 1);
  assert.equal(drillOk.liveStoreModified, false);
  assert.equal(runIsolatedRestoreDrill(rawBackup, "uid_wrong").ok, false);

  // F19 Offline Operation Center
  const opSummary = summarizeOfflineOperationCenter([
    { idempotencyKey: "k1", ownerId: "u", actionKind: "collect_payment", borrowerId: "b", planDigest: "d", status: "queued", createdAtMs: 1, updatedAtMs: 1 },
    { idempotencyKey: "k2", ownerId: "u", actionKind: "collect_payment", borrowerId: "b", planDigest: "d", status: "committed", createdAtMs: 1, updatedAtMs: 1 }
  ]);
  assert.equal(opSummary.queued, 1);
  assert.equal(opSummary.committed, 1);
  assert.equal(opSummary.hasUnverifiedReceipts, true);

  // F27 Local alias store
  const aliasStore = new SafeLocalAliasStore();
  assert.equal(aliasStore.learnAlias("uid_sandeep", "patel", "Ramesh Patil", false), false);
  assert.equal(aliasStore.learnAlias("uid_sandeep", "patel", "Ramesh Patil", true), true);
  assert.equal(aliasStore.resolveAlias("uid_sandeep", "patel"), "Ramesh Patil");

  // F28 Signed model checksum check
  const mCheck = verifyOptionalModelBeforeEnable(
    {
      modelId: "whisper-tiny-mr",
      runtime: "whisper.cpp",
      version: "1.0.0",
      license: "MIT",
      sizeMb: 75,
      minRamGb: 6,
      sha256Checksum: "deadbeef12345678",
      featureFlag: "vyaj_mitra_local_asr"
    },
    { featureEnabled: true, deviceRamGb: 12, actualChecksum: "deadbeef12345678" }
  );
  assert.equal(mCheck.ok, true);

  // X08 Safe Biometric Bridge fallback
  const bio = createSafeBiometricBridge();
  assert.equal(await bio.isHardwareBiometricAvailable(), false);
  assert.equal((await bio.authenticateCriticalAction("Test")).method, "fallback_pin");

  // S13 + S14 Opt-in Cloud AI Security Gateway
  const cloudGw = new OptInCloudAiSecurityGateway();
  const pseudo = cloudGw.pseudonymizePrompt("Ramesh Patil 9820111222 pending?", [PDF_SYNTHETIC_BORROWER]);
  assert.equal(pseudo.sanitizedPrompt.includes("Ramesh Patil"), false);
  assert.equal(pseudo.sanitizedPrompt.includes("9820111222"), false);
  assert.ok(pseudo.sanitizedPrompt.includes("BORROWER_1"));
  assert.equal(
    cloudGw.validateCloudToolCall(
      { toolId: "dashboard.audit", args: {}, stepIndex: 0 },
      { optInConsentGiven: false, appCheckVerified: true, isOnline: true }
    ).ok,
    false
  );
  assert.equal(
    cloudGw.validateCloudToolCall(
      { toolId: "unknown.drop_db", args: {}, stepIndex: 0 },
      { optInConsentGiven: true, appCheckVerified: true, isOnline: true }
    ).ok,
    false
  );

  // S11 + S12 Configurable Compliance & DPDP Guard
  const comp = evaluateComplianceAndDpdp(
    {
      licenceNumber: "MH-ML-2026-001",
      licenceValidUntilIso: "2027-03-31",
      configuredMaxMonthlyRatePercent: 3,
      dpdpConsentRecordedAtIso: "2026-12-01",
      legalReviewDisclaimerMr: "Qualified Maharashtra legal review required."
    },
    [PDF_SYNTHETIC_BORROWER],
    "2026-12-11"
  );
  assert.equal(comp.ok, true);
  assert.equal(comp.requiresQualifiedLegalReview, true);

  // S08 Complete 101 Master PDF IDs + 12 Ultra Addons (X01-X12) = 113 Tracked IDs, ZERO missed
  const allIds = new Set(MASTER_COVERAGE_MATRIX.map((e) => e.id));
  assert.equal(allIds.size, 113);
  for (let i = 1; i <= 9; i += 1) assert.ok(allIds.has(`00${i}`), `Missing 00${i}`);
  for (let i = 1; i <= 20; i += 1) assert.ok(allIds.has(`N${String(i).padStart(2, "0")}`), `Missing N${i}`);
  for (let i = 1; i <= 28; i += 1) assert.ok(allIds.has(`F${String(i).padStart(2, "0")}`), `Missing F${i}`);
  for (let i = 1; i <= 26; i += 1) assert.ok(allIds.has(`C${String(i).padStart(2, "0")}`), `Missing C${i}`);
  for (let i = 1; i <= 18; i += 1) assert.ok(allIds.has(`S${String(i).padStart(2, "0")}`), `Missing S${i}`);
  for (let i = 1; i <= 12; i += 1) assert.ok(allIds.has(`X${String(i).padStart(2, "0")}`), `Missing X${i}`);
});
test("AI month-specific correction intents never become principal additions; exact receipt deltas", async () => {
  const { routeMarathiCommand } = await import("../src/features/vyaj-mitra/intent-router.js");
  const { planReceiptAdjustment } = await import("../src/features/vyaj-mitra/financial-control-engine.js");
  const b = { ...PDF_SYNTHETIC_BORROWER, name: "Patel", startYm: "2026-11",
    partialPayments: { "2026-11": 800 }, paymentHistory: [
      { id: "r1", ym: "2026-11", amount: 800, type: "PARTIAL_INTEREST", mode: "Cash" }
    ] };
  const route = text => routeMarathiCommand(text, [b], { activeYm: "2026-12" }, new Date("2026-12-12T08:00Z"));
  for (const [text, intent] of [
    ["patel ch magch month jama 500 kami kar", "DECREASE_PAYMENT"],
    ["patel ch magch month jama 500 ne vadhav", "INCREASE_PAYMENT"],
    ["patel ch magch month jama radd kar", "REVERSE_PAYMENT"]
  ]) {
    const r = route(text);
    assert.equal(r.intent, intent, text);
    assert.equal(r.targetYm, "2026-11", text);
  }
  const decrease = planReceiptAdjustment(b, "2026-11", "decrease_payment", 50000n);
  assert.equal(decrease.ok, true);
  assert.equal(decrease.newPaise, 30000n);
  assert.equal(decrease.deltaPaise, -50000n);
  assert.equal(planReceiptAdjustment(b, "2026-11", "decrease_payment", 90000n).ok, false);
  const increase = planReceiptAdjustment(b, "2026-11", "increase_payment", 10000n);
  assert.equal(increase.ok, true);
  assert.equal(increase.newPaise, 90000n);
  const reversal = planReceiptAdjustment(b, "2026-11", "payment_reversal", null);
  assert.equal(reversal.newPaise, 0n);
  assert.equal(reversal.deltaPaise, -80000n);
  assert.equal(planReceiptAdjustment({ ...b, paymentHistory: [...b.paymentHistory, { ...b.paymentHistory[0], id: "r2" }] }, "2026-11", "decrease_payment", 50000n).ok, false);
  assert.equal(planReceiptAdjustment({ ...b, receiptCorrections: [{ originalId: "r1" }] }, "2026-11", "decrease_payment", 50000n).ok, false);
});
