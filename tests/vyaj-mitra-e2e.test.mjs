import test from "node:test";
import assert from "node:assert/strict";

import { routeMarathiCommand } from "../src/features/ai-next/intent.js";
import { executeReadOnlyCommand } from "../src/features/ai-next/reports.js";
const E2E_BORROWERS = [
  {
    id: "b_ramesh",
    name: "Ramesh Patil",
    mobile: "9820111222",
    principal: 50000,
    rate: 3,
    ratePeriod: "monthly",
    interestType: "reducing",
    startYm: "2025-10",
    loanDate: "2025-10-01",
    accountStatus: "active",
    docVersion: 7,
    paidMonths: { "2025-10": true }
  }
];

const E2E_STATE = {
  borrowers: E2E_BORROWERS,
  activeYm: "2026-01",
  profile: { bizName: "व्याज हिशोब वही" },
  ui: { hideAmounts: false, isOnline: true, syncStatus: "Synced", pendingOfflineCount: 0 }
};

test("E2E Marathi compound flow: voice command -> historical preview -> no direct posting", async () => {
  const refDate = new Date(2026, 0, 15);

  // Step 1: User speaks compound Marathi command
  const routed = routeMarathiCommand(
    "रमेश पाटीलचे खाते उघड आणि नोव्हेंबर २०२५ चे ५०० जमा कर",
    E2E_BORROWERS,
    {},
    refDate
  );
  assert.equal(routed.intent, "OPEN_AND_COLLECT_PAYMENT");
  assert.equal(routed.borrowerId, "b_ramesh");
  assert.equal(routed.targetYm, "2025-11");
  assert.equal(routed.amountPaise, 50000n);

  // Step 2: Verified read-only preview built from real BigInt ledger
  const previewRes = executeReadOnlyCommand(routed, E2E_STATE, "2026-01-15");
  assert.equal(previewRes.ok, true);
  assert.equal(previewRes.shouldOpenAccountId, "b_ramesh");
  assert.equal(previewRes.actionPreview?.ledgerMonth, "2025-11");

  // Historical receipts must go through manual review. The current-month server path
  // is exercised through the Functions + Auth emulator in authenticated_browser.py.
  const {preview}=await import("../src/data/ai-plan.js");
  await assert.rejects(preview(E2E_BORROWERS[0],{ownerId:"owner",ledgerMonth:"2025-11",amountPaise:"50000",
    sessionGeneration:crypto.randomUUID(),ledgerRevision:"r1",paymentMode:"Cash"},refDate.getTime()));
});

test("E2E multi-turn Marathi conversation: check pending months -> follow-up call", () => {
  const refDate = new Date(2026, 0, 15);
  const turn1 = routeMarathiCommand("रमेश पाटीलचे मागील किती महिने बाकी आहेत?", E2E_BORROWERS, {}, refDate);
  const res1 = executeReadOnlyCommand(turn1, E2E_STATE, "2026-01-15");
  assert.equal(res1.ok, true);
  assert.equal(res1.pendingMonthsReport?.totalPendingMonths, 3);
  assert.deepEqual(res1.pendingMonthsReport?.yearsCovered, [2025, 2026]);

  const turn2 = routeMarathiCommand(
    "त्याला कॉल कर",
    E2E_BORROWERS,
    { activeBorrowerId: res1.activeBorrowerId, activeBorrowerName: res1.activeBorrowerName },
    refDate
  );
  const res2 = executeReadOnlyCommand(turn2, E2E_STATE, "2026-01-15");
  assert.equal(res2.ok, true);
  assert.equal(res2.communicationPreview?.uri, "tel:+919820111222");
});