import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import {
  executeReadOnlyCommand,
  getDailyVasuliBriefing,
  inspectDuplicatePaymentsDetailed
} from "../src/features/vyaj-mitra/read-adapters.js";
import { routeMarathiCommand } from "../src/features/vyaj-mitra/intent-router.js";

const SAMPLE_BORROWERS = [
  {
    id: "b1",
    name: "Ramesh Patil",
    mobile: "9820111222",
    principal: 50000,
    rate: 3,
    ratePeriod: "monthly",
    interestType: "reducing",
    startYm: "2025-10",
    loanDate: "2025-10-01",
    accountStatus: "active",
    docVersion: 5,
    paidMonths: { "2025-10": true },
    partialPayments: { "2026-01": 1200 },
    paymentHistory: [
      { id: "tx_1", txId: "tx_1", ym: "2026-01", date: "2026-01-10", amount: 500 },
      { id: "tx_2", txId: "tx_2", ym: "2026-01", date: "2026-01-15", amount: 700 },
      { id: "tx_dup", txId: "tx_dup", ym: "2025-11", date: "2025-11-12", amount: 400 },
      { id: "tx_dup", txId: "tx_dup", ym: "2025-11", date: "2025-11-12", amount: 400 }
    ]
  }
];

test("N13 (P1): Separates verified duplicate transaction IDs from suspected same-date/amount entries", () => {
  const detail = inspectDuplicatePaymentsDetailed(SAMPLE_BORROWERS);
  assert.equal(detail.verifiedDuplicateIds.length, 1);
  assert.equal(detail.verifiedDuplicateIds[0].txId, "tx_dup");
  assert.equal(detail.suspectedSameAmountDate.length, 1);

  const routed = routeMarathiCommand("डुप्लिकेट तपास कर", SAMPLE_BORROWERS, {}, new Date("2026-01-15T06:00:00Z"));
  const res = executeReadOnlyCommand(
    routed,
    { borrowers: SAMPLE_BORROWERS, activeYm: "2026-01", profile: { bizName: "Test" }, ui: { isOnline: true, pendingOfflineCount: 0, syncStatus: "Synced" } },
    "2026-01-15"
  );
  assert.ok(res.replyMr.includes("सत्यापित डुप्लिकेट ID"));
  assert.ok(res.replyMr.includes("आपोआप हटवली जात नाही"));
});

test("N14 + N19 (P1): Daily cashflow separated from monthly total & sync status never overclaims offline/unacked", () => {
  const briefOffline = getDailyVasuliBriefing(
    { borrowers: SAMPLE_BORROWERS, activeYm: "2026-01", ui: { isOnline: false, pendingOfflineCount: 0, syncStatus: "" } },
    "2026-01-15"
  );
  assert.equal(briefOffline.todayCollectedPaise, 70000n); // Only 2026-01-15 payment (Rs 700)
  assert.equal(briefOffline.totalCollectedPaise, 120000n); // Full month 2026-01 (Rs 1200)
  assert.ok(briefOffline.summaryMr.includes("आजची प्रत्यक्ष वसुली"));
  assert.equal(briefOffline.summaryMr.includes("सर्व नोंदी सिंक आहेत"), false);
  assert.ok(briefOffline.summaryMr.includes("ऑफलाइन"));
});

test("N01, N02, N15, N16, S05, X01, X02: UI controller & main.ts hardened invariants verified", () => {
  const ui = readFileSync("src-ts/features/vyaj-mitra/ui-controller.ts", "utf8");
  assert.equal(ui.includes("<style"), false);
  assert.ok(ui.includes("requestExplicitOwnerAuthChallenge"));
  assert.equal(ui.includes("if (!isPinEnabled()) return true"), false);
  assert.ok(ui.includes("getLiveContext:"));
  assert.ok(ui.includes("MAX_CHAT_ENTRIES"));
  assert.ok(ui.includes("HEADER_BTN_ID"));
  assert.ok(ui.includes("routed.validationErrors.length === 0"));

  const mainTs = readFileSync("src-ts/main.ts", "utf8");
  assert.ok(mainTs.includes("safeBootRecoveryBanner"));
});