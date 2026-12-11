import test from "node:test";
import assert from "node:assert/strict";

import { routeMarathiCommand } from "../src/features/vyaj-mitra/intent-router.js";
import { executeReadOnlyCommand } from "../src/features/vyaj-mitra/read-adapters.js";
import {
  confirmAndExecuteAction,
  createActionProposal
} from "../src/features/vyaj-mitra/action-gateway.js";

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

test("E2E Marathi compound flow: voice command -> preview -> PIN -> verified repo commit", async () => {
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

  // Step 3: Security Gateway creates bounded proposal
  const created = createActionProposal({
    ownerId: "uid_sandeep",
    borrower: E2E_BORROWERS[0],
    actionKind: "collect_payment",
    ledgerMonth: routed.targetYm,
    paymentDate: routed.paymentDate,
    amountPaise: routed.amountPaise,
    openAccountFirst: true
  });
  assert.equal(created.ok, true);
  assert.ok(created.proposal);

  // Step 4: User confirms + PIN passes -> verified executor receives exact args
  const committedCalls = [];
  const res = await confirmAndExecuteAction(created.proposal, {
    liveOwnerId: "uid_sandeep",
    liveBorrower: E2E_BORROWERS[0],
    isDemoSandbox: false,
    isMonthClosed: async () => false,
    verifyPin: async () => true,
    idempotencyStore: new Set(),
    executor: {
      collectMonthlyPayment: async (args) => {
        committedCalls.push(args);
      }
    }
  });

  assert.equal(res.ok, true);
  assert.equal(res.state, "committed");
  assert.equal(committedCalls.length, 1);
  assert.equal(committedCalls[0].ym, "2025-11");
  assert.equal(committedCalls[0].amountRupees, 500);
  assert.equal(committedCalls[0].paymentDate, "2026-01-15");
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