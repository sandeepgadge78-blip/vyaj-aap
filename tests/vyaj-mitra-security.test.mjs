import test from "node:test";
import assert from "node:assert/strict";

import {
  cancelActionProposal,
  confirmAndExecuteAction,
  createActionProposal,
  restorePendingProposal,
  serializePendingProposal
} from "../src/features/vyaj-mitra/action-gateway.js";

function makeBorrower(overrides = {}) {
  return {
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
    docVersion: 4,
    ...overrides
  };
}

test("Happy path: proposed -> validated -> previewed -> confirmed -> executing -> committed", async () => {
  const b = makeBorrower();
  const created = createActionProposal({
    ownerId: "uid_sandeep",
    borrower: b,
    actionKind: "collect_payment",
    ledgerMonth: "2025-11",
    paymentDate: "2026-12-11",
    amountPaise: 50000n,
    openAccountFirst: true,
    nowMs: 1_000_000
  });
  assert.equal(created.ok, true);
  assert.ok(created.proposal);
  assert.equal(created.proposal.state, "previewed");

  let captured = null;
  const localStore = new Set();
  const res = await confirmAndExecuteAction(created.proposal, {
    liveOwnerId: "uid_sandeep",
    liveBorrower: b,
    nowMs: 1_005_000,
    idempotencyStore: localStore,
    verifyPin: async () => true,
    executor: {
      collectMonthlyPayment: async (args) => {
        captured = args;
      }
    }
  });

  assert.equal(res.ok, true);
  assert.equal(res.state, "committed");
  assert.equal(captured?.amountRupees, 500);
  assert.equal(captured?.amountPaise, 50000n);
  assert.equal(captured?.ym, "2025-11");
  assert.equal(captured?.paymentDate, "2026-12-11");
  assert.equal(captured?.idempotencyKey, created.proposal.idempotencyKey);
  assert.deepEqual(
    created.proposal.history.map((h) => h.state),
    ["proposed", "validated", "previewed", "confirmed", "executing", "committed"]
  );
});

test("Replay & double-commit protection blocks second execution", async () => {
  const b = makeBorrower();
  const created = createActionProposal({
    ownerId: "uid_sandeep",
    borrower: b,
    actionKind: "collect_payment",
    ledgerMonth: "2025-11",
    paymentDate: "2026-12-11",
    amountPaise: 50000n,
    nowMs: 1_000_000
  });
  assert.ok(created.proposal);

  let calls = 0;
  const store = new Set();
  const exec = {
    collectMonthlyPayment: async () => {
      calls += 1;
    }
  };

  const first = await confirmAndExecuteAction(created.proposal, {
    liveOwnerId: "uid_sandeep",
    liveBorrower: b,
    nowMs: 1_001_000,
    idempotencyStore: store,
    executor: exec
  });
  assert.equal(first.ok, true);

  const second = await confirmAndExecuteAction(created.proposal, {
    liveOwnerId: "uid_sandeep",
    liveBorrower: b,
    nowMs: 1_002_000,
    idempotencyStore: store,
    executor: exec
  });
  assert.equal(second.ok, false);
  assert.equal(calls, 1);
});

test("Expired preview (> 2 minutes) transitions to expired and blocks write", async () => {
  const b = makeBorrower();
  const created = createActionProposal({
    ownerId: "uid_sandeep",
    borrower: b,
    actionKind: "collect_payment",
    ledgerMonth: "2025-11",
    paymentDate: "2026-12-11",
    amountPaise: 50000n,
    nowMs: 1_000_000,
    ttlMs: 120_000
  });
  assert.ok(created.proposal);

  let called = false;
  const res = await confirmAndExecuteAction(created.proposal, {
    liveOwnerId: "uid_sandeep",
    liveBorrower: b,
    nowMs: 1_125_000,
    executor: {
      collectMonthlyPayment: async () => {
        called = true;
      }
    }
  });
  assert.equal(res.ok, false);
  assert.equal(res.state, "expired");
  assert.equal(res.requiresFreshPreview, true);
  assert.equal(called, false);
});

test("Cross-owner security boundary rejects mismatched ownerId", async () => {
  const b = makeBorrower();
  const created = createActionProposal({
    ownerId: "uid_owner_A",
    borrower: b,
    actionKind: "collect_payment",
    ledgerMonth: "2025-11",
    paymentDate: "2026-12-11",
    amountPaise: 50000n,
    nowMs: 1_000_000
  });
  assert.ok(created.proposal);

  const res = await confirmAndExecuteAction(created.proposal, {
    liveOwnerId: "uid_attacker_B",
    liveBorrower: b,
    nowMs: 1_001_000,
    executor: { collectMonthlyPayment: async () => {} }
  });
  assert.equal(res.ok, false);
  assert.equal(res.state, "failed");
});

test("Stale docVersion conflict aborts commit and forces fresh preview", async () => {
  const b = makeBorrower({ docVersion: 4 });
  const created = createActionProposal({
    ownerId: "uid_sandeep",
    borrower: b,
    actionKind: "collect_payment",
    ledgerMonth: "2025-11",
    paymentDate: "2026-12-11",
    amountPaise: 50000n,
    nowMs: 1_000_000
  });
  assert.ok(created.proposal);

  const updatedBorrower = makeBorrower({ docVersion: 5 });
  const res = await confirmAndExecuteAction(created.proposal, {
    liveOwnerId: "uid_sandeep",
    liveBorrower: updatedBorrower,
    nowMs: 1_001_000,
    executor: { collectMonthlyPayment: async () => {} }
  });
  assert.equal(res.ok, false);
  assert.equal(res.requiresFreshPreview, true);
});

test("Closed month guard blocks write immediately before commit", async () => {
  const b = makeBorrower();
  const created = createActionProposal({
    ownerId: "uid_sandeep",
    borrower: b,
    actionKind: "collect_payment",
    ledgerMonth: "2025-11",
    paymentDate: "2026-12-11",
    amountPaise: 50000n,
    nowMs: 1_000_000
  });
  assert.ok(created.proposal);

  const res = await confirmAndExecuteAction(created.proposal, {
    liveOwnerId: "uid_sandeep",
    liveBorrower: b,
    nowMs: 1_001_000,
    isMonthClosed: async (ym) => ym === "2025-11",
    executor: { collectMonthlyPayment: async () => {} }
  });
  assert.equal(res.ok, false);
  assert.equal(res.state, "failed");
});

test("PIN rejection and Demo Sandbox both block execution safely", async () => {
  const b = makeBorrower();
  const p1 = createActionProposal({
    ownerId: "uid_sandeep",
    borrower: b,
    actionKind: "collect_payment",
    ledgerMonth: "2025-11",
    paymentDate: "2026-12-11",
    amountPaise: 50000n,
    nowMs: 1_000_000
  }).proposal;
  assert.ok(p1);

  const pinRes = await confirmAndExecuteAction(p1, {
    liveOwnerId: "uid_sandeep",
    liveBorrower: b,
    nowMs: 1_001_000,
    verifyPin: async () => false,
    executor: { collectMonthlyPayment: async () => { throw new Error("must not run"); } }
  });
  assert.equal(pinRes.ok, false);
  assert.equal(pinRes.state, "cancelled");

  const p2 = createActionProposal({
    ownerId: "uid_sandeep",
    borrower: b,
    actionKind: "collect_payment",
    ledgerMonth: "2025-11",
    paymentDate: "2026-12-11",
    amountPaise: 50000n,
    nowMs: 1_000_000
  }).proposal;
  assert.ok(p2);

  const demoRes = await confirmAndExecuteAction(p2, {
    liveOwnerId: "uid_sandeep",
    liveBorrower: b,
    nowMs: 1_001_000,
    isDemoSandbox: true,
    executor: { collectMonthlyPayment: async () => { throw new Error("must not run"); } }
  });
  assert.equal(demoRes.ok, false);
});

test("Cancelled proposal cannot be executed and durable checkpoint expires stale restart", async () => {
  const b = makeBorrower();
  const created = createActionProposal({
    ownerId: "uid_sandeep",
    borrower: b,
    actionKind: "collect_payment",
    ledgerMonth: "2025-11",
    paymentDate: "2026-12-11",
    amountPaise: 50000n,
    nowMs: 1_000_000
  });
  assert.ok(created.proposal);

  const serialized = serializePendingProposal(created.proposal);
  const restoredFresh = restorePendingProposal(serialized, 1_010_000);
  assert.equal(restoredFresh?.amountPaise, 50000n);
  assert.equal(restoredFresh?.state, "previewed");

  const restoredStale = restorePendingProposal(serialized, 1_500_000);
  assert.equal(restoredStale?.state, "expired");

  cancelActionProposal(created.proposal, 1_002_000);
  const res = await confirmAndExecuteAction(created.proposal, {
    liveOwnerId: "uid_sandeep",
    liveBorrower: b,
    nowMs: 1_003_000,
    executor: { collectMonthlyPayment: async () => {} }
  });
  assert.equal(res.ok, false);
  assert.equal(res.state, "cancelled");
});
test("Reduction dispatches only dedicated principal decrease executor; proof preserves payment fields", async () => {
  const b = makeBorrower();
  const result = createActionProposal({
    ownerId: "owner-reduction", borrower: b, actionKind: "reduce_principal",
    ledgerMonth: "2026-12", paymentDate: "2026-12-12", amountPaise: 50000n
  });
  assert.ok(result.proposal);
  const p = result.proposal;
  assert.equal(p.canonicalPlan.beforeSnapshot.principalPaise - p.canonicalPlan.projectedAfterSnapshot.principalPaise, 50000n);
  assert.equal(p.canonicalPlan.beforeSnapshot.paidThisMonthPaise, p.canonicalPlan.projectedAfterSnapshot.paidThisMonthPaise);
  let reduced = 0;
  const r = await confirmAndExecuteAction(p, {
    liveOwnerId: "owner-reduction", liveBorrower: b, verifyPin: () => true,
    executor: {
      reducePrincipal: async a => { assert.equal(a.amountPaise, 50000n); reduced++; },
      addExtraPrincipal: async () => assert.fail("Wrong direction"),
      collectMonthlyPayment: async () => assert.fail("Wrong financial category")
    }
  });
  assert.equal(r.state, "committed");
  assert.equal(reduced, 1);
});

test("Financial proposal mutation during authentication never changes original action or amount", async () => {
  const b = makeBorrower();
  const p = createActionProposal({ ownerId: "owner-mutation", borrower: b, actionKind: "collect_payment",
    ledgerMonth: "2026-12", paymentDate: "2026-12-12", amountPaise: 50000n }).proposal;
  assert.ok(p);
  const result = await confirmAndExecuteAction(p, {
    liveOwnerId: "owner-mutation", liveBorrower: b,
    verifyPin: () => { p.actionKind = "add_extra_principal"; p.amountPaise = 100000n; return true; },
    executor: { addExtraPrincipal: async () => assert.fail("Tampered write"), collectMonthlyPayment: async () => assert.fail("Tampered write") }
  });
  assert.equal(result.ok, false);
});

test("Offline payment is queued, not committed; replay cannot generate duplicate receipt", async () => {
  const b = makeBorrower();
  const p = createActionProposal({ ownerId: "owner-offline", borrower: b, actionKind: "collect_payment",
    ledgerMonth: "2026-12", paymentDate: "2026-12-12", amountPaise: 50000n }).proposal;
  assert.ok(p);
  let calls = 0;
  const options = { liveOwnerId: "owner-offline", liveBorrower: b, verifyPin: () => true,
    executor: { collectMonthlyPayment: async () => { calls++; return { status: "queued_offline" }; } } };
  const result = await confirmAndExecuteAction(p, options);
  assert.equal(result.state, "queued");
  assert.equal(result.ok, false);
  assert.equal((await confirmAndExecuteAction(p, options)).ok, false);
  assert.equal(calls, 1);
});
