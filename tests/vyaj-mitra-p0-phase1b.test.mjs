import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { routeMarathiCommand } from "../src/features/vyaj-mitra/intent-router.js";
import {
  cancelActionProposal,
  confirmAndExecuteAction,
  createActionProposal,
  restorePendingProposal,
  savePendingProposal
} from "../src/features/vyaj-mitra/action-gateway.js";
import { DurableOperationJournal } from "../src/features/vyaj-mitra/canonical-plan.js";

const BORROWERS = [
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
    paidMonths: { "2025-10": true }
  }
];

const REF = new Date("2026-01-15T06:00:00Z");

test("003 (P0): Rejects negative, hypothetical, and quoted financial write commands", () => {
  const negMr = routeMarathiCommand("रमेशचे ५०० जमा करू नको", BORROWERS, {}, REF);
  assert.equal(negMr.ok, false);
  assert.equal(negMr.requiresConfirmation, false);

  const negRom = routeMarathiCommand("ramesh che 500 jama karu nako", BORROWERS, {}, REF);
  assert.equal(negRom.ok, false);

  const negEng = routeMarathiCommand("don't collect 500 from ramesh", BORROWERS, {}, REF);
  assert.equal(negEng.ok, false);

  const hypo = routeMarathiCommand("जर रमेशचे ५०० जमा केले तर किती बाकी राहील?", BORROWERS, {}, REF);
  assert.equal(hypo.ok, false);

  const quoted = routeMarathiCommand('रमेश म्हणाला "५०० जमा कर"', BORROWERS, {}, REF);
  assert.equal(quoted.ok, false);
});

test("N12 (P1): Detects explicit UPI/Bank/Cash payment modes vs implicit default", () => {
  const upi = routeMarathiCommand("रमेशचे ५०० यूपीआय जमा कर", BORROWERS, {}, REF);
  assert.equal(upi.paymentMode, "UPI");
  assert.equal(upi.modeExplicitlySpecified, true);

  const bank = routeMarathiCommand("ramesh 500 bank transfer jama kar", BORROWERS, {}, REF);
  assert.equal(bank.paymentMode, "Bank");
  assert.equal(bank.modeExplicitlySpecified, true);

  const implicit = routeMarathiCommand("रमेशचे ५०० जमा कर", BORROWERS, {}, REF);
  assert.equal(implicit.paymentMode, "Cash");
  assert.equal(implicit.modeExplicitlySpecified, false);
});

test("N02 (P0): Archive read failure fails CLOSED (blocks commit)", async () => {
  const created = createActionProposal({
    ownerId: "uid_1",
    borrower: BORROWERS[0],
    actionKind: "collect_payment",
    ledgerMonth: "2025-11",
    paymentDate: "2026-01-15",
    amountPaise: 50000n,
    nowMs: 10_000
  });
  assert.ok(created.proposal);

  let called = 0;
  const res = await confirmAndExecuteAction(created.proposal, {
    liveOwnerId: "uid_1",
    liveBorrower: BORROWERS[0],
    isDemoSandbox: false,
    isMonthClosed: async () => { throw new Error("Network archive failure"); },
    verifyPin: async () => true,
    idempotencyStore: new Set(),
    journal: new DurableOperationJournal(null),
    nowMs: 11_000,
    executor: { collectMonthlyPayment: async () => { called += 1; } }
  });
  assert.equal(res.ok, false);
  assert.equal(called, 0);
});

test("N03 (P0): Synchronous execution lock blocks concurrent double-tap before PIN resolves", async () => {
  const created = createActionProposal({
    ownerId: "uid_1",
    borrower: BORROWERS[0],
    actionKind: "collect_payment",
    ledgerMonth: "2025-11",
    paymentDate: "2026-01-15",
    amountPaise: 50000n,
    nowMs: 20_000
  });
  assert.ok(created.proposal);

  let resolvePin;
  const pinPromise = new Promise((r) => { resolvePin = r; });
  let commits = 0;
  const sharedJournal = new DurableOperationJournal(null);
  const sharedIdem = new Set();

  const p1 = confirmAndExecuteAction(created.proposal, {
    liveOwnerId: "uid_1",
    liveBorrower: BORROWERS[0],
    isDemoSandbox: false,
    isMonthClosed: async () => false,
    verifyPin: () => pinPromise,
    idempotencyStore: sharedIdem,
    journal: sharedJournal,
    nowMs: 21_000,
    executor: { collectMonthlyPayment: async () => { commits += 1; } }
  });

  // Second concurrent tap while first is awaiting PIN
  const res2 = await confirmAndExecuteAction(created.proposal, {
    liveOwnerId: "uid_1",
    liveBorrower: BORROWERS[0],
    isDemoSandbox: false,
    isMonthClosed: async () => false,
    verifyPin: async () => true,
    idempotencyStore: sharedIdem,
    journal: sharedJournal,
    nowMs: 21_010,
    executor: { collectMonthlyPayment: async () => { commits += 1; } }
  });

  assert.equal(res2.ok, false);
  assert.equal(res2.replayed, true);

  resolvePin(true);
  const res1 = await p1;
  assert.equal(res1.ok, true);
  assert.equal(commits, 1);
});

test("N04 + N05 + N18 (P0): Post-PIN stale revision, post-PIN expiry, and cancel/session-change abort safely", async () => {
  // 1. Stale revision discovered AFTER PIN via getLiveContext
  const pRev = createActionProposal({
    ownerId: "uid_1",
    borrower: BORROWERS[0],
    actionKind: "collect_payment",
    ledgerMonth: "2025-11",
    paymentDate: "2026-01-15",
    amountPaise: 50000n,
    nowMs: 30_000
  }).proposal;
  let commits = 0;
  const rRev = await confirmAndExecuteAction(pRev, {
    liveOwnerId: "uid_1",
    liveBorrower: BORROWERS[0],
    getLiveContext: async () => ({
      liveOwnerId: "uid_1",
      liveBorrower: { ...BORROWERS[0], docVersion: 6 }
    }),
    isDemoSandbox: false,
    isMonthClosed: async () => false,
    verifyPin: async () => true,
    idempotencyStore: new Set(),
    journal: new DurableOperationJournal(null),
    nowMs: 31_000,
    executor: { collectMonthlyPayment: async () => { commits += 1; } }
  });
  assert.equal(rRev.ok, false);
  assert.equal(commits, 0);

  // 2. TTL expires DURING PIN wait (nowFn advances past expiresAtMs)
  let clock = 40_000;
  const pExp = createActionProposal({
    ownerId: "uid_1",
    borrower: BORROWERS[0],
    actionKind: "collect_payment",
    ledgerMonth: "2025-11",
    paymentDate: "2026-01-15",
    amountPaise: 50000n,
    nowMs: clock,
    ttlMs: 30_000
  }).proposal;
  const rExp = await confirmAndExecuteAction(pExp, {
    liveOwnerId: "uid_1",
    liveBorrower: BORROWERS[0],
    isDemoSandbox: false,
    isMonthClosed: async () => false,
    verifyPin: async () => { clock = 90_000; return true; },
    idempotencyStore: new Set(),
    journal: new DurableOperationJournal(null),
    nowFn: () => clock,
    executor: { collectMonthlyPayment: async () => { commits += 1; } }
  });
  assert.equal(rExp.ok, false);
  assert.equal(rExp.state, "expired");
  assert.equal(commits, 0);

  // 3. Session logout/lock during PIN wait aborts commit
  let sessGen = 7;
  const pSess = createActionProposal({
    ownerId: "uid_1",
    sessionGeneration: sessGen,
    borrower: BORROWERS[0],
    actionKind: "collect_payment",
    ledgerMonth: "2025-11",
    paymentDate: "2026-01-15",
    amountPaise: 50000n,
    nowMs: 50_000
  }).proposal;
  const rSess = await confirmAndExecuteAction(pSess, {
    liveOwnerId: "uid_1",
    liveBorrower: BORROWERS[0],
    isDemoSandbox: false,
    isMonthClosed: async () => false,
    verifyPin: async () => { sessGen = 8; return true; },
    getSessionGeneration: () => sessGen,
    idempotencyStore: new Set(),
    journal: new DurableOperationJournal(null),
    nowMs: 51_000,
    executor: { collectMonthlyPayment: async () => { commits += 1; } }
  });
  assert.equal(rSess.ok, false);
  assert.equal(rSess.state, "cancelled");
  assert.equal(commits, 0);
});

test("N07 + 009 (P0): Operation ID propagates to extra principal/settlement/promise & restore rejects wrong owner", async () => {
  const seenIds = [];
  const pLoan = createActionProposal({
    ownerId: "uid_1",
    borrower: BORROWERS[0],
    actionKind: "add_extra_principal",
    ledgerMonth: "2026-01",
    paymentDate: "2026-01-15",
    amountPaise: 200000n,
    nowMs: 60_000
  }).proposal;

  const store = new Map();
  const fakeStorage = {
    getItem: (k) => store.get(k) ?? null,
    setItem: (k, v) => store.set(k, v),
    removeItem: (k) => store.delete(k)
  };
  savePendingProposal(pLoan, fakeStorage);
  assert.equal(restorePendingProposal("uid_wrong", fakeStorage, 61_000), null);
  savePendingProposal(pLoan, fakeStorage);
  const restored = restorePendingProposal("uid_1", fakeStorage, 61_000);
  assert.ok(restored);
  assert.equal(restored.planDigest, pLoan.planDigest);

  const rLoan = await confirmAndExecuteAction(restored, {
    liveOwnerId: "uid_1",
    liveBorrower: BORROWERS[0],
    isDemoSandbox: false,
    isMonthClosed: async () => false,
    verifyPin: async () => true,
    idempotencyStore: new Set(),
    journal: new DurableOperationJournal(null),
    nowMs: 62_000,
    executor: {
      addExtraPrincipal: async (args) => { seenIds.push(args.idempotencyKey); }
    }
  });
  assert.equal(rLoan.ok, true);
  assert.equal(seenIds.length, 1);
  assert.equal(seenIds[0], restored.idempotencyKey);
  cancelActionProposal(restored); // committed cannot revert to cancelled
  assert.equal(restored.state, "committed");
});

test("S05 + S06 (P1): sw.js avoids navigate new-Request bug & index.html links external vyaj-mitra.css + header button", () => {
  const sw = readFileSync("sw.js", "utf8");
  assert.equal(sw.includes('new Request(request, { cache: "no-cache" })'), false);
  assert.ok(sw.includes("isValidResponseForPath"));
  assert.ok(sw.includes("./css/vyaj-mitra.css"));

  const html = readFileSync("index.html", "utf8");
  assert.ok(html.includes("./css/vyaj-mitra.css"));
  assert.ok(html.includes('id="headerVyajMitraBtn"'));
});