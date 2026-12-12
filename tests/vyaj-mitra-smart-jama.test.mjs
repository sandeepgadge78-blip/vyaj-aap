import test from "node:test";
import assert from "node:assert/strict";

import { routeMarathiCommand } from "../src/features/vyaj-mitra/intent-router.js";
import {
  buildCommittedPaymentSummary,
  buildPostPaymentBreakdown,
  executeReadOnlyCommand
} from "../src/features/vyaj-mitra/read-adapters.js";

const BORROWERS = [
  {
    id: "b_patil",
    name: "Ramesh Patil",
    mobile: "9820111222",
    principal: 50000,
    rate: 3,
    ratePeriod: "monthly",
    interestType: "reducing",
    startYm: "2025-10",
    loanDate: "2025-10-01",
    accountStatus: "active",
    docVersion: 6,
    paidMonths: { "2025-10": true },
    partialPayments: { "2025-11": 500 }
  }
];

const STATE = {
  borrowers: BORROWERS,
  activeYm: "2026-01",
  profile: { bizName: "संदीप फायनान्स" },
  ui: { hideAmounts: false, isOnline: true, syncStatus: "Synced", pendingOfflineCount: 0 }
};

const REF_DATE = new Date(2026, 0, 15); // 2026-01-15

test("Smart Jama: 'patel ch ya motha 500 jama kar' matches Patil + current month + full remaining breakdown", () => {
  const routed = routeMarathiCommand("patel ch ya motha 500 jama kar", BORROWERS, {}, REF_DATE);
  assert.equal(routed.ok, true);
  assert.equal(routed.intent, "COLLECT_PAYMENT");
  assert.equal(routed.borrowerId, "b_patil");
  assert.equal(routed.targetYm, "2026-01");
  assert.equal(routed.amountPaise, 50000n);

  const res = executeReadOnlyCommand(routed, STATE, "2026-01-15");
  assert.equal(res.ok, true);
  const bd = res.actionPreview?.postPaymentBreakdown;
  assert.ok(bd);
  // Jan 2026 interest 1500 - 500 = 1000 left; Past: Nov 2025 (1000) + Dec 2025 (1500) = 2500; Grand total = 3500
  assert.equal(bd.targetMonthlyInterestPaise, 150000n);
  assert.equal(bd.targetRemainingAfterPaise, 100000n);
  assert.equal(bd.otherPendingMonths.length, 2);
  assert.deepEqual(bd.otherPendingMonths.map((m) => m.ym), ["2025-11", "2025-12"]);
  assert.equal(bd.otherPendingTotalPaise, 250000n);
  assert.equal(bd.grandTotalPendingPaise, 350000n);
  assert.equal(bd.grandTotalPendingMonths, 3);
  assert.equal(bd.principalPaise, 5000000n);
  assert.ok(res.replyMr.includes("अजून बाकी"));
  assert.ok(res.replyMr.includes("मागील इतर बाकी"));
});

test("Post-commit summary gives instant accurate balance BEFORE and AFTER Firestore snapshot (zero double subtraction)", () => {
  const txKey = "vmtx_collect_b_patil_2026-01_50000_abc";

  // Case A: Snapshot not arrived yet (liveBorrower doesn't contain txKey yet)
  const beforeSnap = buildCommittedPaymentSummary(
    BORROWERS[0],
    "2026-01",
    "2026-01",
    50000n,
    "2026-01-15",
    false,
    "संदीप फायनान्स",
    txKey
  );
  assert.equal(beforeSnap.breakdown.alreadyAppliedInLedger, false);
  assert.equal(beforeSnap.breakdown.targetRemainingAfterPaise, 100000n);
  assert.equal(beforeSnap.breakdown.grandTotalPendingPaise, 350000n);
  assert.ok(beforeSnap.actions.some((a) => a.type === "whatsapp" && a.uri?.startsWith("https://wa.me/919820111222?text=")));
  assert.ok(beforeSnap.actions.some((a) => a.type === "sms"));
  assert.ok(beforeSnap.actions.some((a) => a.type === "call"));

  // Case B: Snapshot already arrived with partialPayments["2026-01"] = 500 and paymentIds[txKey] = true
  const updatedBorrower = {
    ...BORROWERS[0],
    partialPayments: { "2025-11": 500, "2026-01": 500 },
    paymentIds: { [txKey]: true }
  };
  const afterSnap = buildCommittedPaymentSummary(
    updatedBorrower,
    "2026-01",
    "2026-01",
    50000n,
    "2026-01-15",
    false,
    "संदीप फायनान्स",
    txKey
  );
  assert.equal(afterSnap.breakdown.alreadyAppliedInLedger, true);
  assert.equal(afterSnap.breakdown.targetRemainingAfterPaise, 100000n);
  assert.equal(afterSnap.breakdown.grandTotalPendingPaise, 350000n);
});

test("Full month payment marks current month complete while preserving past pending months list", () => {
  const bd = buildPostPaymentBreakdown(BORROWERS[0], "2026-01", "2026-01", 150000n, "2026-01-15", false);
  assert.equal(bd.targetRemainingAfterPaise, 0n);
  assert.equal(bd.otherPendingMonths.length, 2);
  assert.equal(bd.grandTotalPendingPaise, 250000n);
  assert.equal(bd.grandTotalPendingMonths, 2);
  assert.ok(bd.committedSummaryMr.includes("पूर्ण जमा झाले"));
});
test("Voice month aliases use IST, preserve the intended month through preview and never touch principal", () => {
  const borrowers = [{ ...BORROWERS[0], name: "नमुना पाटील", principal: 65000, rate: 10, startYm: "2026-03", paidMonths: {}, partialPayments: {} }];
  const state = { ...STATE, borrowers, activeYm: "2026-12" };
  const initial = structuredClone(borrowers);
  for (const suffix of ["या मंच", "या मंथ", "या महिन्यात", "चालू महिना", "ya manch", "this month", "ya mnth"]) {
    const r = routeMarathiCommand("नमुना पाटील यांच्या व्याजामध्ये पाचशे रुपये जमा कर " + suffix, borrowers,
      { activeYm: "2026-03" }, new Date("2026-12-12T08:00Z"));
    assert.equal(r.intent, "COLLECT_PAYMENT", suffix);
    assert.equal(r.targetYm, "2026-12", suffix);
    assert.equal(r.amountPaise, 50000n);
    const preview = executeReadOnlyCommand(r, state, "2026-12-12").actionPreview;
    assert.equal(preview.ledgerMonth, "2026-12");
    assert.equal(preview.postPaymentBreakdown.targetRemainingAfterPaise, 600000n);
    assert.equal(preview.postPaymentBreakdown.principalPaise, 6500000n);
  }
  assert.deepEqual(borrowers, initial);
  const explicit = routeMarathiCommand("नमुना पाटील मार्च २०२६ चे ५०० जमा कर", borrowers, {}, new Date("2026-12-12T08:00Z"));
  assert.equal(explicit.targetYm, "2026-03");
  const reply = executeReadOnlyCommand(explicit, state, "2026-12-12").replyMr;
  assert.doesNotMatch(reply, /मागील इतर बाकी|• या महिन्याचे/);
  assert.match(reply, /डिसेंबर/);
});

test("Year rollover in India, conflicting months, ambiguous amounts and payment modes", () => {
  const at = new Date("2026-12-31T19:00Z");
  const route = t => routeMarathiCommand("Ramesh Patil " + t, BORROWERS, { activeYm: "2026-03" }, at);
  assert.equal(route("500 jama kar ya month").targetYm, "2027-01");
  assert.equal(route("500 jama kar magch month").targetYm, "2026-12");
  assert.equal(route("500 jama kar kal").paymentDate, "2026-12-31");
  assert.equal(route("500 jama kar March 2026").targetYm, "2026-03");
  for (const command of ["march april 500 jama kar", "this month march 500 jama kar", "500 jama kar 2027-13",
    "500 jama kar pudhchya month", "march 2025 jama kar", "500 jama kar cash upi", "500 jama kar 2027-02",
    "500 jama kar manch", "500 jama kar 2026-11-01 2026-12-02", "500 jama kar ya month 2025"]) {
    const r = route(command);
    assert.ok(!r.ok || r.validationErrors.length, command);
    assert.equal(executeReadOnlyCommand(r, STATE, "2027-01-01").actionPreview, undefined, command);
  }
});
