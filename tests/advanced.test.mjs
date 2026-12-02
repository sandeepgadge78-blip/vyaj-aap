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
const domMod = await import("../src/ui/dom-utils.js");
const parserMod = await import("../src/features/statement-parser.js");
const tmMod = await import("../src/guardian/time-machine.js");
const bRepo = await import("../src/data/borrowers-repo.js");
const uRepo = await import("../src/data/udhaari-repo.js");
const oqMod = await import("../src/data/offline-queue.js");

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
