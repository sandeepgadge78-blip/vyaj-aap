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
} from "../src/features/ai-next/projections.js";
import {
  buildMorningRecoveryPriorityList,
  buildOfflineReceiptWithUpiQr,
  computeBusinessIntelligence,
  evaluateBusinessAlerts,
  explainBorrowerOutstanding,
  reconcileBankEntries,
  runDataQualityAndIntegrityAudit
} from "../src/features/ai-next/insights.js";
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

test("AI month-specific correction intents never become principal additions; exact receipt deltas", async () => {
  const { routeMarathiCommand } = await import("../src/features/ai-next/intent.js");
  const { planReceiptAdjustment } = await import("../src/features/ai-next/projections.js");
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

test("Warm lookup over 500 and 5,000 synthetic records has p95 under 200 ms",async()=>{
  const {matchBorrowersCrossScript}=await import("../src/features/ai-next/intent.js");
  for(const n of [500,5000]){
    const data=Array.from({length:n},(_,i)=>({id:"b_"+i,name:i===387?"Suresh Deshmukh":"Example Customer "+i}));
    const times=[];
    for(let i=0;i<22;i++){
      const start=performance.now();
      const found=matchBorrowersCrossScript("Deshmukh",data);
      if(i>=2)times.push(performance.now()-start);
      assert.equal(found[0]?.borrower.id,"b_387");
    }
    times.sort((a,b)=>a-b);
    assert.ok(times[18]<(n===500?100:200));
    console.info("Lookup",n,"p50",times[9],"p95",times[18]);
  }
});
