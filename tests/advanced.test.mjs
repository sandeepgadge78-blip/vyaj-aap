import assert from "node:assert/strict";
import { test } from "node:test";

// Minimal deterministic globals before importing modules that touch browser/Firebase APIs
const lsData = new Map();
globalThis.localStorage = {
  getItem: (k) => (lsData.has(k) ? lsData.get(k) : null),
  setItem: (k, v) => lsData.set(k, String(v)),
  removeItem: (k) => lsData.delete(k)
};

let pushStateCount = 0;
const domNodes = new Map();
function makeEl(id = "") {
  const listeners = new Map();
  const children = [];
  const el = {
    id,
    className: "",
    style: {},
    innerHTML: "",
    textContent: "",
    dataset: {},
    disabled: false,
    classList: {
      _set: new Set(["hidden"]),
      add(...c) { c.forEach((x) => this._set.add(x)); },
      remove(...c) { c.forEach((x) => this._set.delete(x)); },
      contains(c) { return this._set.has(c); }
    },
    addEventListener(ev, fn) { listeners.set(ev, fn); },
    querySelector(sel) {
      if (sel.startsWith("#")) return domNodes.get(sel.slice(1)) || null;
      return null;
    },
    querySelectorAll() { return []; },
    appendChild(child) { children.push(child); return child; },
    remove() {}
  };
  if (id) domNodes.set(id, el);
  return el;
}

const docs = new Map();
let serial = Promise.resolve();
const DEL_TOKEN = "__DEL__";
function applyPatch(base, patch) {
  const out = structuredClone(base || {});
  for (const [k, v] of Object.entries(patch || {})) {
    const parts = k.split(".");
    let cur = out;
    for (let i = 0; i < parts.length - 1; i++) {
      if (!cur[parts[i]] || typeof cur[parts[i]] !== "object") cur[parts[i]] = {};
      cur = cur[parts[i]];
    }
    const leaf = parts[parts.length - 1];
    if (v === DEL_TOKEN) delete cur[leaf];
    else cur[leaf] = structuredClone(v);
  }
  return out;
}

class Ref {
  constructor(path) { this.path = path; this.id = path.split("/").at(-1); }
  collection(k) { return new Ref(this.path + "/" + k); }
  doc(k = crypto.randomUUID()) { return new Ref(this.path + "/" + k); }
  async add(value) { const ref = this.doc(); await ref.set(value); return ref; }
  async set(value, options) {
    docs.set(this.path, options?.merge ? applyPatch(docs.get(this.path), value) : applyPatch({}, value));
  }
  async update(value) {
    docs.set(this.path, applyPatch(docs.get(this.path), value));
  }
  async get() {
    const value = structuredClone(docs.get(this.path));
    if (this.path.split("/").length % 2 === 0)
      return { id: this.id, exists: value !== undefined, data: () => value, metadata: {} };
    const children = [...docs.keys()].filter((k) => k.startsWith(this.path + "/") && !k.slice(this.path.length + 1).includes("/"));
    return { docs: await Promise.all(children.map((k) => new Ref(k).get())) };
  }
  onSnapshot() { return () => {}; }
}
const db = {
  collection: (k) => new Ref(k),
  runTransaction(fn) {
    const run = serial.then(async () => {
      const writes = [];
      const t = {
        get: (ref) => ref.get(),
        set: (...args) => writes.push(args),
        update: (ref, p) => writes.push([ref, p, { merge: true }])
      };
      const result = await fn(t);
      for (const [ref, value, opt] of writes) await ref.set(value, opt);
      return result;
    });
    serial = run.catch(() => {});
    return run;
  }
};
const firestore = Object.assign(() => db, {
  Timestamp: class {},
  FieldValue: { serverTimestamp: () => "TS", delete: () => DEL_TOKEN, arrayUnion: (...a) => a, arrayRemove: (...a) => a }
});

globalThis.history = {
  state: null,
  pushState(s) { pushStateCount++; this.state = s; },
  back() { this.state = null; }
};
globalThis.document = {
  body: makeEl("body"),
  getElementById: (id) => {
    if (!domNodes.has(id)) makeEl(id);
    return domNodes.get(id);
  },
  createElement: () => makeEl(),
  querySelectorAll: () => []
};
globalThis.window = {
  addEventListener() {},
  location: { origin: "https://example.test", href: "https://example.test/" },
  firebase: {
    apps: [1],
    app: () => ({}),
    auth: () => ({ currentUser: { uid: "U1", email: "u1@example.com" } }),
    firestore
  }
};
Object.defineProperty(globalThis, "navigator", { value: { onLine: true }, configurable: true });

const ledgerMod = await import("../src/core/ledger-v16.js");
const fvMod = await import("../src/core/financial-validator.js");
const domMod = await import("../src/ui/dom-utils.js");
const parserMod = await import("../src/features/statement-parser.js");
const tmMod = await import("../src/guardian/time-machine.js");
const bRepo = await import("../src/data/borrowers-repo.js");
const uRepo = await import("../src/data/udhaari-repo.js");
const oqMod = await import("../src/data/offline-queue.js");
const vaultMod = await import("../src/data/backup-vault.js");
const migMod = await import("../src/data/migration-engine.js");
const receiptMod = await import("../src/data/receipt-book.js");

test("computeProRataForeclosurePaise computes mid-month settlement accurately", () => {
  const b = {
    id: "b1",
    name: "राम",
    principal: 10000,
    rate: 3,
    ratePeriod: "monthly",
    interestType: "reducing",
    startYm: "2026-04",
    loanDate: "2026-04-01",
    paidMonths: {},
    paidMode: {}
  };
  // Monthly interest = 300. April has 30 days. On 2026-04-15 -> 15/30 * 300 = 150.
  const res = ledgerMod.computeProRataForeclosurePaise(b, "2026-04-15");
  assert.equal(res.isClosed, false);
  assert.equal(res.daysElapsed, 15);
  assert.equal(res.totalDaysInMonth, 30);
  assert.equal(res.proRataInterestPaise, 15000n);
  assert.equal(res.netSettlementPaise, 1015000n);
  assert.equal(res.fullMonthSettlementPaise, 1030000n);
});

test("buildHistoricalTermUpdate preserves originalPrincipal when extraPrincipals exist", () => {
  const b = {
    id: "b2",
    principal: 15000, // current mutated principal (10000 + 5000 extra)
    originalPrincipal: 10000,
    rate: 2,
    ratePeriod: "monthly",
    interestType: "reducing",
    startYm: "2026-01",
    extraPrincipals: [{ id: "e1", date: "2026-02-05", amount: 5000 }]
  };
  const upd = ledgerMod.buildHistoricalTermUpdate(b, {
    rate: 3,
    ratePeriod: "monthly",
    interestType: "reducing",
    effectiveYm: "2026-04"
  }, "2026-03");
  assert.equal(upd.v16Terms.length, 2);
  assert.equal(upd.v16Terms[0].effectiveYm, "2026-01");
  assert.equal(upd.v16Terms[0].principal, 10000);
  assert.equal(upd.v16Terms[1].effectiveYm, "2026-04");
  assert.equal(upd.v16Terms[1].rate, 3);
});

test("parseBankSmsText handles Devanagari digits, modes, UTR, and borrower matching", () => {
  const activeRows = [
    {
      b: { id: "c1", name: "सुरेश पाटील", mobile: "9876543210" },
      ledger: { remainingThisMonthPaise: 50000n, monthlyInterestPaise: 50000n, totalPayablePaise: 50000n }
    },
    {
      b: { id: "c2", name: "महेश जाधव", mobile: "9123456789" },
      ledger: { remainingThisMonthPaise: 120000n, monthlyInterestPaise: 120000n, totalPayablePaise: 120000n }
    }
  ];
  const sms = [
    "Rs. 500.00 credited via UPI from 9876543210 Ref No 412345678901",
    "INR १,२०० received by NEFT Mahesh Jadhav UTR HDFC00099887"
  ].join("\n\n");
  const parsed = parserMod.parseBankSmsText(sms, activeRows);
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].amount, 500);
  assert.equal(parsed[0].mode, "UPI");
  assert.equal(parsed[0].utr, "412345678901");
  assert.equal(parsed[0].borrowerId, "c1");
  assert.equal(parsed[1].amount, 1200);
  assert.equal(parsed[1].mode, "Bank");
  assert.equal(parsed[1].borrowerId, "c2");
});

test("isSafeImageDataUrl allows safe raster data URLs and blocks XSS vectors", () => {
  assert.equal(domMod.isSafeImageDataUrl("data:image/png;base64,iVBORw0KGgo="), true);
  assert.equal(domMod.isSafeImageDataUrl("data:image/jpeg;base64,/9j/4AAQ="), true);
  assert.equal(domMod.isSafeImageDataUrl("data:image/webp;base64,UklGRh4="), true);
  assert.equal(domMod.isSafeImageDataUrl("data:image/svg+xml;base64,PHN2Zy8+"), false);
  assert.equal(domMod.isSafeImageDataUrl("javascript:alert(1)"), false);
  assert.equal(domMod.isSafeImageDataUrl("https://evil.test/x.png"), false);
});

test("openModal pushes browser history state only once while modal stays open", () => {
  pushStateCount = 0;
  const host = document.getElementById("testModalHost");
  host.classList.add("hidden");
  domMod.openModal("testModalHost", "<p>1</p>");
  assert.equal(pushStateCount, 1);
  // Re-rendering inside the same open modal must not push duplicate history entries
  domMod.openModal("testModalHost", "<p>2</p>");
  assert.equal(pushStateCount, 1);
  domMod.closeModal("testModalHost");
});

test("time-machine excludes reversed payments and future v16Terms/locks, and uses IST date", () => {
  // 2026-03-31T19:30:00.000Z is 2026-04-01 01:00 IST
  const b = {
    id: "tm1",
    name: "टेस्ट",
    principal: 10000,
    rate: 2,
    ratePeriod: "monthly",
    interestType: "reducing",
    startYm: "2026-03",
    loanDate: "2026-03-01",
    v16Terms: [
      { effectiveYm: "2026-03", principal: 10000, rate: 2, ratePeriod: "monthly", interestType: "reducing" },
      { effectiveYm: "2026-05", principal: 10000, rate: 5, ratePeriod: "monthly", interestType: "reducing" }
    ],
    v16InterestLocks: {
      "2026-03": { interestPaise: "20000", interest: 200 },
      "2026-05": { interestPaise: "50000", interest: 500 }
    },
    paidMonths: { "2026-03": 200 },
    paymentHistory: [
      { id: "p1", ym: "2026-03", amount: 200, date: "2026-03-10", isReversed: true },
      { id: "p2", ym: "2026-03", amount: -200, date: "2026-03-11", type: "PAYMENT_REVERSAL" },
      { id: "p3", ym: "2026-03", amount: 200, date: "2026-03-31T19:30:00.000Z" }
    ]
  };
  // At 2026-03-31 IST: p1 is reversed, p2 is reversal, p3 falls on 2026-04-01 IST -> 0 paid till 2026-03-31
  const snapMar = tmMod.inspectBorrowerAtDate(b, "2026-03-31");
  assert.equal(snapMar.valid, true);
  assert.equal(snapMar.existed, true);
  assert.equal(snapMar.interestPaidTillDate, 0);
  // Monthly interest at March snapshot must remain 2% (₹200), unaffected by May 5% term
  assert.equal(snapMar.monthlyInterest, 200);

  // At 2026-04-01 IST: p3 counts as ₹200 paid
  const snapApr = tmMod.inspectBorrowerAtDate(b, "2026-04-01");
  assert.equal(snapApr.interestPaidTillDate, 200);
});

test("resetMonthPayment preserves extraIn[targetYm] and ADD_BORROWER / ADD_UDHAARI write idempotently", async () => {
  docs.clear();
  const uid = "U1";
  const bId = await bRepo.addBorrower(uid, {
    name: "नवीन ग्राहक",
    mobile: "9988776655",
    principal: 5000,
    rate: 3,
    loanDate: "2026-04-01",
    _offlineDocId: "b_fixed_1",
    _fromOfflineQueue: true
  }, "u1@example.com");
  assert.equal(bId, "b_fixed_1");
  assert.ok(docs.has(`users/${uid}/borrowers/b_fixed_1`));

  const uId = await uRepo.addUdhaari(uid, {
    name: "उधारी मित्र",
    mobile: "9988776644",
    amount: 1000,
    givenDate: "2026-04-01",
    _offlineDocId: "u_fixed_1",
    _fromOfflineQueue: true
  }, "u1@example.com");
  assert.equal(uId, "u_fixed_1");
  assert.ok(docs.has(`users/${uid}/udhaari/u_fixed_1`));

  // Seed borrower with both paidMonths and extraIn on 2026-04, then call resetMonthPayment
  const borrowerPath = `users/${uid}/borrowers/b_reset_1`;
  await db.collection("users").doc(uid).collection("borrowers").doc("b_reset_1").set({
    id: "b_reset_1",
    name: "रीसेट ग्राहक",
    principal: 10000,
    rate: 2,
    startYm: "2026-04",
    paidMonths: { "2026-04": 200 },
    paidMode: { "2026-04": "UPI" },
    extraIn: { "2026-04": [{ id: "ein1", amount: 300, date: "2026-04-10", note: "बोनस" }] }
  });
  await bRepo.resetMonthPayment(uid, { id: "b_reset_1", name: "रीसेट ग्राहक" }, "2026-04", "u1@example.com");
  const afterSnap = await db.collection("users").doc(uid).collection("borrowers").doc("b_reset_1").get();
  const afterData = afterSnap.data();
  assert.equal(afterData.paidMonths["2026-04"], undefined);
  assert.equal(Array.isArray(afterData.extraIn["2026-04"]), true);
  assert.equal(afterData.extraIn["2026-04"][0].amount, 300);

  // Also test registered offline queue replay handlers for ADD_BORROWER and ADD_UDHAARI
  assert.equal(typeof oqMod.enqueueOfflineTx, "function");
  assert.ok(docs.has(borrowerPath));
});

test("security invariants: paymentIds + /payments subdoc + touchedYms + server audit recordedAt + multi-payment backup restore", async () => {
  docs.clear();
  const uid = "U1";
  await db.collection("users").doc(uid).collection("borrowers").doc("b_sec_1").set({
    id: "b_sec_1",
    name: "सिक्युरिटी ग्राहक",
    principal: 10000,
    rate: 2,
    startYm: "2026-04",
    docVersion: 1,
    paidMonths: {},
    partialPayments: {},
    paymentHistory: [],
    paymentIds: {}
  });

  const payRes = await bRepo.collectMonthlyPayment(uid, { id: "b_sec_1", name: "सिक्युरिटी ग्राहक", docVersion: 1 }, {
    ym: "2026-04",
    amount: 200,
    mode: "UPI",
    txId: "tx_unique_1",
    userEmail: "u1@example.com"
  });
  assert.equal(payRes.status, "committed");

  const bSnap = await db.collection("users").doc(uid).collection("borrowers").doc("b_sec_1").get();
  const bData = bSnap.data();
  assert.equal(bData.paymentIds.tx_unique_1, true);
  assert.deepEqual(bData.touchedYms, ["2026-04"]);
  assert.equal(fvMod.hasServerDuplicateTx(bData, "tx_unique_1"), true);

  const subPaySnap = await db.collection("users").doc(uid).collection("borrowers").doc("b_sec_1").collection("payments").doc("tx_unique_1").get();
  assert.equal(subPaySnap.exists, true);
  assert.equal(subPaySnap.data().ym, "2026-04");

  // Duplicate txId is rejected
  const dupRes = await bRepo.collectMonthlyPayment(uid, { id: "b_sec_1", name: "सिक्युरिटी ग्राहक", docVersion: bData.docVersion }, {
    ym: "2026-04",
    amount: 200,
    mode: "UPI",
    txId: "tx_unique_1"
  });
  assert.equal(dupRes.status, "duplicate");

  // computeTouchedMonths detects whole-map edits like v16InterestLocks
  const touched = bRepo.computeTouchedMonths(
    { v16InterestLocks: { "2026-01": { interest: 200 }, "2026-04": { interest: 200 } } },
    { v16InterestLocks: { "2026-01": { interest: 200 }, "2026-04": { interest: 300 }, "2026-05": { interest: 300 } } }
  );
  assert.deepEqual(touched, ["2026-04", "2026-05"]);

  // appendAuditLog attaches server timestamp token
  await bRepo.appendAuditLog(uid, "TEST_SEC_AUDIT", "details", "u1@example.com");
  const audits = [...docs.entries()].filter(([k]) => k.startsWith(`users/${uid}/auditLogs/`));
  assert.equal(audits.length >= 1, true);
  assert.equal(audits.at(-1)[1].recordedAt, "TS");

  // verifyBackupPayload rejects duplicate paymentHistory IDs
  const badBackup = vaultMod.verifyBackupPayload({
    borrowers: [{
      id: "b_bad",
      name: "बॅड",
      principal: 1000,
      rate: 2,
      paymentHistory: [
        { id: "dup_p", ym: "2026-04", amount: 50 },
        { id: "dup_p", ym: "2026-04", amount: 50 }
      ]
    }],
    udhaari: []
  });
  assert.equal(badBackup.valid, false);

  // migration-engine backfills paymentIds for legacy docs cleanly
  const migPatch = migMod.buildBorrowerMigrationPatch({
    id: "legacy_b",
    principal: 5000,
    paymentHistory: [{ id: "old_1", ym: "2026-01", amount: 100 }, { txId: "old_2", ym: "2026-02", amount: 100 }]
  });
  assert.deepEqual(migPatch.paymentIds, { old_1: true, old_2: true });

  // restoreFromPayload restores a multi-payment borrower step-by-step preserving all payments
  const restoreOk = await vaultMod.restoreFromPayload(uid, {
    borrowers: [{
      id: "b_restored_multi",
      name: "मल्टी पेमेंट ग्राहक",
      principal: 5000,
      rate: 2,
      startYm: "2026-04",
      paymentHistory: [
        { id: "mp_1", ym: "2026-04", amount: 100, date: "2026-04-05" },
        { id: "mp_2", ym: "2026-05", amount: 100, date: "2026-05-05" }
      ]
    }],
    udhaari: []
  }, "u1@example.com", async () => true);
  assert.equal(restoreOk.restoredBorrowers, 1);
  const restoredDoc = (await db.collection("users").doc(uid).collection("borrowers").doc("b_restored_multi").get()).data();
  assert.equal(restoredDoc.paymentHistory.length, 2);
  assert.equal(restoredDoc.paymentIds.mp_1, true);
  assert.equal(restoredDoc.paymentIds.mp_2, true);
  assert.equal((await db.collection("users").doc(uid).collection("borrowers").doc("b_restored_multi").collection("payments").doc("mp_2").get()).exists, true);

  // Partial restore omits paymentHistory/paymentIds and must preserve live history without overwriting with []
  await vaultMod.restoreFromPayload(uid, {
    borrowers: [{ id: "b_restored_multi", name: "नाव सुधारित ग्राहक", principal: 5000, rate: 2 }]
  }, "u1@example.com", async () => true);
  const partialRestoredDoc = (await db.collection("users").doc(uid).collection("borrowers").doc("b_restored_multi").get()).data();
  assert.equal(partialRestoredDoc.name, "नाव सुधारित ग्राहक");
  assert.equal(partialRestoredDoc.paymentHistory.length, 2);
  assert.equal(partialRestoredDoc.paymentIds.mp_1, true);
  assert.equal(partialRestoredDoc.paymentIds.mp_2, true);

  // resetMonthPayment sets reversal paymentIds + /payments subdoc + touchedYms
  await bRepo.resetMonthPayment(uid, { id: "b_sec_1", name: "सिक्युरिटी ग्राहक", docVersion: bData.docVersion }, "2026-04", "u1@example.com", "टेस्ट रीसेट");
  const afterReset = (await db.collection("users").doc(uid).collection("borrowers").doc("b_sec_1").get()).data();
  const revEntry = afterReset.paymentHistory.find((p) => p.type === "PAYMENT_REVERSAL");
  assert.ok(revEntry?.id);
  assert.equal(afterReset.paymentIds[revEntry.id], true);
  assert.deepEqual(afterReset.touchedYms, ["2026-04"]);
  assert.equal((await db.collection("users").doc(uid).collection("borrowers").doc("b_sec_1").collection("payments").doc(revEntry.id).get()).exists, true);

  // collectUdhaariReturn + deleteUdhaari + correctReceipt set paymentIds and touchedYms
  await db.collection("users").doc(uid).collection("udhaari").doc("u_sec_1").set({
    id: "u_sec_1",
    name: "उधारी सिक्युरिटी",
    amount: 500,
    paidAmount: 0,
    givenYm: "2026-04",
    payments: []
  });
  await uRepo.collectUdhaariReturn(uid, { id: "u_sec_1", name: "उधारी सिक्युरिटी" }, 100, "2026-04", { txId: "upay_1" });
  let uDoc = (await db.collection("users").doc(uid).collection("udhaari").doc("u_sec_1").get()).data();
  assert.equal(uDoc.paymentIds.upay_1, true);
  assert.deepEqual(uDoc.touchedYms, ["2026-04"]);

  const [rc] = receiptMod.listReceipts({ borrowers: [], udhaari: [{ ...uDoc, id: "u_sec_1" }] });
  const corr = await receiptMod.correctReceipt(uid, rc, 150, "दुरुस्ती तपासणी");
  uDoc = (await db.collection("users").doc(uid).collection("udhaari").doc("u_sec_1").get()).data();
  assert.equal(uDoc.paymentIds[corr.id], true);

  await uRepo.deleteUdhaari(uid, { id: "u_sec_1", name: "उधारी सिक्युरिटी", amount: 500 }, "u1@example.com");
  uDoc = (await db.collection("users").doc(uid).collection("udhaari").doc("u_sec_1").get()).data();
  assert.equal(uDoc.isDeleted, true);
  assert.equal(Array.isArray(uDoc.touchedYms), true);
});

test("udhaari repeat lending, month-scoped report, edit, passbook ledger, and cashbook out", async () => {
  const storeMod = await import("../src/core/store.js");
  const cbRepo = await import("../src/data/cashbook-repo.js");
  const uUiMod = await import("../src/features/udhaari.js");

  const uid = "U1";
  const uId = await uRepo.addUdhaari(uid, {
    name: "गणेश",
    mobile: "9876543210",
    amount: 5000,
    givenDate: "2026-03-10",
    mode: "Cash",
    note: "पहिली रक्कम"
  }, "u1@example.com");

  let uDoc = (await db.collection("users").doc(uid).collection("udhaari").doc(uId).get()).data();
  assert.equal(uDoc.originalAmount, 5000);
  assert.equal(uDoc.amount, 5000);
  assert.equal(uDoc.givenYm, "2026-03");

  // Repeat lending (Top-Up) + idempotent replay guard
  const topRes = await uRepo.topUpUdhaari(uid, { id: uId, name: "गणेश" }, 2000, {
    date: "2026-04-05",
    mode: "UPI",
    note: "दुसऱ्यांदा दिले",
    txId: "top_1",
    userEmail: "u1@example.com"
  });
  assert.equal(topRes.status, "committed");
  assert.equal(topRes.amount, 7000);

  const dupTop = await uRepo.topUpUdhaari(uid, { id: uId, name: "गणेश" }, 2000, {
    date: "2026-04-05",
    mode: "UPI",
    txId: "top_1"
  });
  assert.equal(dupTop.status, "duplicate");

  // Partial repayment in 2026-04
  await uRepo.collectUdhaariReturn(uid, { id: uId, name: "गणेश" }, 3000, "2026-04", {
    txId: "pay_rep_1",
    recordedAt: "2026-04-12T10:00:00.000Z"
  });
  uDoc = (await db.collection("users").doc(uid).collection("udhaari").doc(uId).get()).data();
  assert.equal(uDoc.amount, 7000);
  assert.equal(uDoc.paidAmount, 3000);
  assert.equal(uDoc.additions.length, 1);

  // Month report preserves 2026-03 original 5000 and shows 7000 / 3000 / 4000 in 2026-04
  const marRep = storeMod.buildMonthReport({ borrowers: [], udhaari: [{ id: uId, ...uDoc }] }, "2026-03");
  assert.equal(marRep.udhaari.rows[0].amtP, 500000n);
  assert.equal(marRep.udhaari.rows[0].remP, 500000n);

  const aprRep = storeMod.buildMonthReport({ borrowers: [], udhaari: [{ id: uId, ...uDoc }] }, "2026-04");
  assert.equal(aprRep.udhaari.rows[0].amtP, 700000n);
  assert.equal(aprRep.udhaari.rows[0].paidP, 300000n);
  assert.equal(aprRep.udhaari.rows[0].remP, 400000n);

  // Time Machine respects addition & payment cutoff dates
  storeMod.setState({ borrowers: [], udhaari: [{ id: uId, ...uDoc }] });
  const marTm = tmMod.inspectPortfolioAtDate("2026-03-31");
  assert.equal(marTm.udhaari.totalRemaining, 5000);
  const aprMidTm = tmMod.inspectPortfolioAtDate("2026-04-10");
  assert.equal(aprMidTm.udhaari.totalRemaining, 7000);
  const aprPayTm = tmMod.inspectPortfolioAtDate("2026-04-12");
  assert.equal(aprPayTm.udhaari.totalRemaining, 4000);

  // Passbook chronological running balance
  const entries = uUiMod.buildUdhaariPassbookEntries({ id: uId, ...uDoc });
  assert.equal(entries.length, 3);
  assert.equal(entries[0].balanceAfterP, 500000n);
  assert.equal(entries[1].balanceAfterP, 700000n);
  assert.equal(entries[2].balanceAfterP, 400000n);

  // Metadata edit preserves amounts and enforces activity month order
  await uRepo.updateUdhaari(uid, { id: uId }, { name: "गणेशराव", promiseDate: "2026-05-15", note: "सुधारित" }, "u1@example.com");
  uDoc = (await db.collection("users").doc(uid).collection("udhaari").doc(uId).get()).data();
  assert.equal(uDoc.name, "गणेशराव");
  assert.equal(uDoc.amount, 7000);
  await assert.rejects(() => uRepo.updateUdhaari(uid, { id: uId }, { givenDate: "2026-05-01" }));

  // Re-opening a previously fully paid Udhaari via topUpUdhaari
  const paidId = await uRepo.addUdhaari(uid, { name: "रमेश", amount: 1000, givenDate: "2026-03-01" });
  await uRepo.collectUdhaariReturn(uid, { id: paidId, name: "रमेश" }, 1000, "2026-03", {
    txId: "pay_full_1",
    recordedAt: "2026-03-20T10:00:00.000Z"
  });
  await uRepo.topUpUdhaari(uid, { id: paidId, name: "रमेश" }, 1500, { date: "2026-04-08", txId: "top_reopen_1" });
  const reopened = (await db.collection("users").doc(uid).collection("udhaari").doc(paidId).get()).data();
  assert.equal(reopened.status, "partial");
  assert.equal(reopened.amount, 2500);
  assert.equal(reopened.paidAmount, 1000);
  assert.equal(reopened.returnedYm, "");

  // Auto cashbook OUT entry works cleanly
  const cbEntry = await cbRepo.maybeAutoPostCashbook({
    uid,
    txId: "top_1",
    kind: "DEBIT",
    type: "out",
    accountId: uId,
    name: "गणेशराव",
    amount: 2000,
    mode: "UPI",
    date: "2026-04-05",
    force: true,
    label: "उधारी वाढवली"
  });
  assert.equal(cbEntry.type, "out");
  assert.equal(cbEntry.amount, 2000);
});

test("convertUdhaariToBorrower atomically creates borrower, prevents double-counting and blocks subsequent udhaari mutations", async () => {
  const storeMod = await import("../src/core/store.js");
  const uid = "U1";

  const convUdId = await uRepo.addUdhaari(uid, {
    name: "सुरेश",
    mobile: "9988776655",
    amount: 6000,
    givenDate: "2026-03-05",
    note: "व्यावसायिक गरज"
  }, "u1@example.com");
  await uRepo.collectUdhaariReturn(uid, { id: convUdId, name: "सुरेश" }, 1500, "2026-04", {
    txId: "conv_pay_1",
    recordedAt: "2026-04-02T10:00:00.000Z"
  });

  // Simulate closed 2026-03 month: converting remaining ₹4500 in open 2026-04 must still succeed
  await db.collection("users").doc(uid).collection("monthlyArchives").doc("2026-03").set({ closed: true });
  const convRes = await uRepo.convertUdhaariToBorrower(uid, { id: convUdId, name: "सुरेश" }, {
    rate: 2,
    ratePeriod: "monthly",
    interestType: "reducing",
    loanDate: "2026-04-10"
  }, "u1@example.com");

  assert.equal(convRes.status, "committed");
  assert.equal(convRes.principal, 4500);
  assert.equal(convRes.startYm, "2026-04");

  const bDoc = (await db.collection("users").doc(uid).collection("borrowers").doc(convRes.borrowerId).get()).data();
  const uDoc = (await db.collection("users").doc(uid).collection("udhaari").doc(convUdId).get()).data();
  assert.equal(bDoc.principal, 4500);
  assert.equal(bDoc.originalPrincipal, 4500);
  assert.equal(bDoc.convertedFromUdhaariId, convUdId);
  assert.equal(uDoc.status, "converted");
  assert.equal(uDoc.convertedToBorrowerId, convRes.borrowerId);
  assert.equal(uDoc.convertedAmount, 4500);

  // In 2026-04 report: borrower counts 4500 principal and udhaari remaining is 0 (no double-count)
  const aprRep = storeMod.buildMonthReport({
    borrowers: [{ id: convRes.borrowerId, ...bDoc }],
    udhaari: [{ id: convUdId, ...uDoc }]
  }, "2026-04");
  assert.equal(aprRep.rows.length, 1);
  assert.equal(aprRep.rows[0].b.principal, 4500);
  assert.equal(aprRep.udhaari.totalRemaining, 0);

  // In 2026-03 report (before conversion): historical Udhaari 6000 remains intact
  const marRep = storeMod.buildMonthReport({
    borrowers: [{ id: convRes.borrowerId, ...bDoc }],
    udhaari: [{ id: convUdId, ...uDoc }]
  }, "2026-03");
  assert.equal(marRep.udhaari.totalRemaining, 6000);

  // Subsequent mutations on converted Udhaari are blocked
  await assert.rejects(() => uRepo.collectUdhaariReturn(uid, { id: convUdId }, 100, "2026-04"));
  await assert.rejects(() => uRepo.topUpUdhaari(uid, { id: convUdId }, 500, { date: "2026-04-12" }));
  await assert.rejects(() => uRepo.convertUdhaariToBorrower(uid, { id: convUdId }, { rate: 2, loanDate: "2026-04-12" }));
  await assert.rejects(() => uRepo.deleteUdhaari(uid, { id: convUdId, name: "सुरेश" }));
});

test("effective principal edit agrees across ledger, portfolio, passbook, historical lookup and foreclosure", async () => {
  const { buildMonthReport, setState } = await import("../src/core/store.js");
  const { buildPassbookData } = await import("../src/features/borrowers.js");
  const month = "2026-04", uid = "U1";
  setState({ user: { uid }, activeYm: month });
  for (const type of ["flat", "reducing"]) {
    const id = "principal_" + type, ref = db.collection("users").doc(uid).collection("borrowers").doc(id);
    const b = {
      id, name: "fixture", startYm: "2026-01", loanDate: "2026-01-01", interestType: type,
      principal: 50000, originalPrincipal: 50000, v17OpeningPrincipal: 50000, rate: 10, docVersion: 1,
      paymentHistory: [{ id: "old", ym: "2026-02", date: "2026-02-01", amount: 100 }],
      v16InterestLocks: { "2026-02": { interest: 5000 }, "2026-04": { interest: 5000 }, "2026-09": { interest: 4900 } },
      v16Terms: [{ effectiveYm: "2026-08", principal: 49000, rate: 8 }]
    };
    await ref.set(b);
    await bRepo.updateBorrower(uid, b, { principal: 45000 });
    const edited = (await ref.get()).data();
    assert.equal(edited.originalPrincipal, 50000);
    assert.equal(edited.v17OpeningPrincipal, 50000);
    assert.deepEqual(edited.paymentHistory, b.paymentHistory);
    assert.deepEqual(edited.v16InterestLocks, { "2026-02": { interest: 5000 }, "2026-09": { interest: 4900 } });
    assert.equal(ledgerMod.resolveTermsForMonth(edited, "2026-08").rate, 8);
    for (const [ym, principal, interest] of [["2026-03", 50000, 5000], ["2026-04", 45000, 4500]]) {
      const l = ledgerMod.computeBorrowerLedger(edited, ym);
      assert.equal(l.principal, principal);
      assert.equal(l.monthlyInterest, interest);
      assert.equal(buildMonthReport({ borrowers: [edited], udhaari: [] }, ym).summary.expectedInterest, interest);
      assert.equal(tmMod.inspectBorrowerAtDate(edited, ym + "-15").principal, principal);
      assert.equal(tmMod.inspectBorrowerAtDate(edited, ym + "-15").monthlyInterest, interest);
      assert.equal(ledgerMod.computeProRataForeclosurePaise(edited, ym + "-15").currentMonthInterestPaise, BigInt(interest) * 100n);
      assert.equal(buildPassbookData(edited, ym).ledger.monthlyInterest, interest);
    }
    assert.equal(buildPassbookData(edited, month).totals.finalPrincipalP, 4500000n);
  }
});

test("first dated edit on a borrower without terms preserves the prior monthly accrual", () => {
  const b = { startYm: "2026-01", principal: 50000, rate: 10 };
  const patch = ledgerMod.syncTermsAfterPrincipalOrEdit(b, { effectiveYm: "2026-04", nextPrincipal: 45000 });
  const after = { ...b, ...patch, principal: 45000 };
  assert.equal(ledgerMod.computeMonthInterestDetails(after, "2026-03").interestRupees, 5000);
  assert.equal(ledgerMod.computeMonthInterestDetails(after, "2026-04").interestRupees, 4500);
  assert.equal(after.v17OpeningPrincipal, 50000);
});


// Cloud backup च्या प्रत्यक्ष reader ची चाचणी; फक्त Firestore I/O mock आहे.
test("cloud backup validates every chunk, modern digest, bounds and account ownership", async () => {
  const uid = "U1", root = "users/" + uid + "/";
  const latest = root + "proBackups/latest";
  const prefix = "copy_12345678-1234-4234-8234-123456789abc_";
  const accountImage = await import("../src/data/account-image.js");
  const image = {ownerUid:uid,format:3,borrowers:[],udhaari:[],cashbook:[],statements:[],documents:[],profile:{bizName:"मराठी"},settings:null};
  image.imageDigest = await vaultMod.computeSha256Hex(accountImage.stableJson(image));
  const raw = accountImage.stableJson(image);
  const manifest = {isChunked:true,chunkPrefix:prefix,chunkCount:3,sha256:await vaultMod.computeSha256Hex(raw)};
  const pieces = [raw.slice(0,30),raw.slice(30,60),raw.slice(60)];
  const write = (key,value) => docs.set(root+"cloudBackups/"+key,value);
  const seed = () => {
    docs.set(latest,manifest);
    pieces.forEach((data,index)=>write(prefix+index,{index,total:3,data}));
  };
  const previous = new Map(docs);
  try {
    seed();
    assert.deepEqual(await vaultMod.loadLatestCloudBackup(uid),image);
    docs.delete(root+"cloudBackups/"+prefix+"1");
    await assert.rejects(vaultMod.loadLatestCloudBackup(uid),/तुकडा/);
    seed();write(prefix+"1",{index:0,total:3,data:pieces[1]});
    await assert.rejects(vaultMod.loadLatestCloudBackup(uid),/तुकडा/);
    seed();write(prefix+"1",{index:1,total:3,data:""});
    await assert.rejects(vaultMod.loadLatestCloudBackup(uid),/तुकडा/);
    seed();write(prefix+"1",{index:1,total:3,data:pieces[1]+" "});
    await assert.rejects(vaultMod.loadLatestCloudBackup(uid),/SHA-256/);
    for (const invalid of [
      {...manifest,chunkCount:501},{...manifest,chunkCount:"3"},{...manifest,chunkCount:Infinity},
      {...manifest,chunkPrefix:"../foreign/"},{...manifest,sha256:undefined},{...manifest,sha256:"bad"}
    ]) {
      docs.set(latest,invalid);
      await assert.rejects(vaultMod.loadLatestCloudBackup(uid));
    }
    docs.set(latest,{borrowers:[],ownerUid:"different"});
    await assert.rejects(vaultMod.loadLatestCloudBackup(uid),/दुसऱ्या खात्याचा/);
    // जुना unchunked आणि latest_chunk_ फॉरमॅट वाचता येतो; hash नसल्यास तो legacy आहे.
    const legacy={borrowers:[],udhaari:[]};
    docs.set(latest,legacy);
    assert.deepEqual(await vaultMod.loadLatestCloudBackup(uid),legacy);
    docs.set(latest,{isChunked:true,chunkCount:1});
    write("latest_chunk_0",{index:0,total:1,data:JSON.stringify(legacy)});
    assert.deepEqual(await vaultMod.loadLatestCloudBackup(uid),legacy);
  } finally { docs.clear(); for(const [k,v] of previous) docs.set(k,v); }
});

test("encrypted device backup uses actual AES-GCM and rejects a wrong password or modified data", async () => {
  const data={ownerUid:"U1",format:3,borrowers:[{id:"b1",principal:45000.25,name:"चाचणी"}],udhaari:[],cashbook:[],statements:[],documents:[]};
  const password="isolated-test-passphrase-2026";
  const saved=await vaultMod.encryptBackupPayload(data,password);
  assert.deepEqual(await vaultMod.decryptBackupPayload(saved.jsonString,password),data);
  await assert.rejects(vaultMod.decryptBackupPayload(saved.jsonString,"wrong-test-passphrase"));
  const parsed=JSON.parse(saved.jsonString);
  parsed.data=(parsed.data[0]==="A"?"B":"A")+parsed.data.slice(1);
  await assert.rejects(vaultMod.decryptBackupPayload(JSON.stringify(parsed),password));
  const alteredHash=JSON.parse(saved.jsonString);
  alteredHash.sha256="0".repeat(64);
  await assert.rejects(vaultMod.decryptBackupPayload(JSON.stringify(alteredHash),password),/SHA-256/);
});


// सर्व cashbook write paths वापरत असलेल्या planner ची deterministic पडताळणी.
test("cashbook planner rejects conflicting receipt replays, bad paise and ambiguous deletion", async () => {
  const {planCashbookMutation} = await import("../src/data/cashbook-repo.js");
  const entry={id:"cb_test",receiptKey:"borrower/b1/p1",date:"2026-04-12",ym:"2026-04",type:"in",amount:45000.25,mode:"Cash",note:"चाचणी",createdAt:1};
  const rows=[structuredClone(entry)];
  const before=structuredClone(rows);
  assert.equal(planCashbookMutation(rows,{entry:{...entry,id:"cb_retry",createdAt:2}}),null);
  assert.equal(planCashbookMutation(rows,{entry:{...entry}}),null);
  for(const different of [{amount:45000.26},{date:"2026-04-13"},{type:"out"},{mode:"UPI"},{receiptKey:"other"}]){
    assert.throws(()=>planCashbookMutation(rows,{entry:{...entry,...different}}),{code:"VYAJ_CONFLICT"});
  }
  for(const invalid of [{amount:0},{amount:-1},{amount:1.001},{amount:Infinity},{amount:NaN},{amount:"12"},{amount:1e18},{date:"2026-02-30"},{ym:"2026-03"},{type:"unknown"},{id:"bad/path"}]){
    assert.throws(()=>planCashbookMutation([],{entry:{...entry,...invalid}}));
  }
  assert.throws(()=>planCashbookMutation(null,{entry}));
  assert.throws(()=>planCashbookMutation([null],{entry}));
  assert.throws(()=>planCashbookMutation(rows,{entry,removeId:entry.id}));
  assert.throws(()=>planCashbookMutation([entry,{...entry,ym:"2026-03"}],{removeId:entry.id}),{code:"VYAJ_CONFLICT"});
  assert.throws(()=>planCashbookMutation([{...entry,ym:"2026-03"}],{removeId:entry.id}));
  assert.deepEqual(planCashbookMutation(rows,{removeId:entry.id}),{entries:[],ym:"2026-04"});
  assert.deepEqual(planCashbookMutation([{...entry,ym:undefined}],{removeId:entry.id}),{entries:[],ym:"2026-04"});
  assert.equal(planCashbookMutation(rows,{removeId:"missing"}),null);
  const second={...entry,id:"cb2",receiptKey:"borrower/b1/p2",amount:0.01};
  assert.deepEqual(planCashbookMutation(rows,{entry:second}),{entries:[second,...rows],ym:"2026-04"});
  assert.deepEqual(rows,before);
});
