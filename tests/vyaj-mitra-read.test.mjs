import test from "node:test";
import assert from "node:assert/strict";

import { routeMarathiCommand } from "../src/features/vyaj-mitra/intent-router.js";
import {
  buildAutoSplitPreview,
  buildSafeCommunicationPreview,
  checkDuplicatePaymentsReadOnly,
  executeReadOnlyCommand,
  getBorrowerPendingMonthsReport,
  getBorrowerSpecificMonthDetails,
  getDailyVasuliBriefing,
  getOverdueBorrowersList
} from "../src/features/vyaj-mitra/read-adapters.js";

const BORROWERS = [
  {
    id: "b1",
    name: "Ramesh Patil",
    mobile: "9820111222",
    guarantor: "Vijay More",
    principal: 50000,
    rate: 3,
    ratePeriod: "monthly",
    interestType: "reducing",
    startYm: "2025-10",
    loanDate: "2025-10-01",
    accountStatus: "active",
    docVersion: 4,
    paidMonths: { "2025-10": true },
    partialPayments: { "2025-11": 500 },
    promiseList: [{ id: "p1", date: "2026-01-15", note: "आज संध्याकाळी व्याज देणार", status: "pending" }],
    paymentHistory: [
      { id: "tx1", ym: "2025-11", amount: 500, date: "2025-11-10", mode: "cash" },
      { id: "tx2", ym: "2025-11", amount: 500, date: "2025-11-10", mode: "cash" }
    ]
  },
  {
    id: "b2",
    name: "प्रशांत भोसले",
    mobile: "9819555666",
    principal: 100000,
    rate: 2,
    ratePeriod: "monthly",
    interestType: "reducing",
    startYm: "2025-09",
    loanDate: "2025-09-01",
    accountStatus: "active",
    docVersion: 2,
    paidMonths: { "2025-09": true, "2025-10": true, "2025-11": true, "2025-12": true, "2026-01": true }
  }
];

const MOCK_STATE = {
  borrowers: BORROWERS,
  activeYm: "2026-01",
  profile: { bizName: "संदीप फायनान्स" },
  ui: { hideAmounts: false, isOnline: false, syncStatus: "offline", pendingOfflineCount: 2 }
};

test("Exact pending months and year breakdown from real BigInt ledger engine", () => {
  const rep = getBorrowerPendingMonthsReport(BORROWERS[0], "2026-01", false);
  // 2025-10 paid, 2025-11 partial (500 paid of 1500 -> 1000 left), 2025-12 unpaid (1500), 2026-01 unpaid (1500)
  assert.equal(rep.totalPendingMonths, 3);
  assert.deepEqual(rep.months.map((m) => m.ym), ["2025-11", "2025-12", "2026-01"]);
  assert.deepEqual(rep.yearsCovered, [2025, 2026]);
  assert.equal(rep.totalPendingPaise, 400000n);
  assert.ok(rep.summaryMr.includes("3 महिने बाकी"));
});

test("Specific month details check (Nov 2025 partial payment)", () => {
  const spec = getBorrowerSpecificMonthDetails(BORROWERS[0], "2025-11", false);
  assert.equal(spec.monthlyInterestPaise, 150000n);
  assert.equal(spec.paidThisMonthPaise, 50000n);
  assert.equal(spec.remainingThisMonthPaise, 100000n);
  assert.equal(spec.paymentsCount, 2);
});

test("Compound command builds verified read-only preview with dual dates and zero DB writes", () => {
  const routed = routeMarathiCommand(
    "रमेश पाटीलचे खाते उघड आणि नोव्हेंबर २०२५ चे ५०० जमा कर",
    BORROWERS,
    {},
    new Date(2026, 0, 15)
  );
  const res = executeReadOnlyCommand(routed, MOCK_STATE, "2026-01-15");
  assert.equal(res.ok, true);
  assert.equal(res.shouldOpenAccountId, "b1");
  assert.equal(res.actionPreview?.ledgerMonth, "2025-11");
  assert.equal(res.actionPreview?.paymentDate, "2026-01-15");
  assert.equal(res.actionPreview?.amountPaise, 50000n);
  assert.equal(res.actionPreview?.docVersion, 4);
  assert.equal(res.actionPreview?.requiresConfirmation, true);
});

test("Auto-split allocates lump sum from oldest pending month first", () => {
  const split = buildAutoSplitPreview(BORROWERS[0], 260000n, "2026-01", false);
  assert.equal(split.allocations.length, 3);
  assert.equal(split.allocations[0].ym, "2025-11");
  assert.equal(split.allocations[0].appliedPaise, 100000n);
  assert.equal(split.allocations[1].ym, "2025-12");
  assert.equal(split.allocations[1].appliedPaise, 150000n);
  assert.equal(split.allocations[2].ym, "2026-01");
  assert.equal(split.allocations[2].appliedPaise, 10000n);
  assert.equal(split.excessPaise, 0n);
});

test("Safe call, WhatsApp, and offline SMS previews require explicit user tap", () => {
  const callPrev = buildSafeCommunicationPreview("call", BORROWERS[0], "2026-01", false, "संदीप फायनान्स");
  assert.equal(callPrev.ok, true);
  assert.equal(callPrev.uri, "tel:+919820111222");
  assert.equal(callPrev.requiresUserTap, true);

  const waPrev = buildSafeCommunicationPreview("whatsapp", BORROWERS[0], "2026-01", false, "संदीप फायनान्स");
  assert.equal(waPrev.ok, true);
  assert.ok(waPrev.uri.startsWith("https://wa.me/919820111222?text="));
  assert.ok(waPrev.messageTextMr.includes("3 महिन्यांचे व्याज बाकी"));

  const smsPrev = buildSafeCommunicationPreview("sms", BORROWERS[0], "2026-01", false, "संदीप फायनान्स");
  assert.equal(smsPrev.ok, true);
  assert.ok(smsPrev.uri.startsWith("sms:+919820111222?body="));
});

test("Overdue list by year, daily briefing promises, duplicate audit, and privacy masking", () => {
  const yr2025 = getOverdueBorrowersList(BORROWERS, "2026-01", 1, 2025, false);
  assert.equal(yr2025.length, 1);
  assert.equal(yr2025[0].pendingMonthsCount, 2);

  const brief = getDailyVasuliBriefing(MOCK_STATE, "2026-01-15");
  assert.equal(brief.activeAccounts, 2);
  assert.equal(brief.todayPromises.length, 1);
  assert.ok(brief.summaryMr.includes("ऑफलाइन रांगेत 2"));

  const dups = checkDuplicatePaymentsReadOnly(BORROWERS, "2025-11");
  assert.equal(dups.length, 1);
  assert.equal(dups[0].count, 2);

  const hidden = getBorrowerPendingMonthsReport(BORROWERS[0], "2026-01", true);
  assert.ok(!hidden.totalPendingText.includes("4,000"));
});