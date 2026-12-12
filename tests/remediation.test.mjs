import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { test } from "node:test";

// =========================================================================
// Deterministic Browser / IndexedDB / WebCrypto / Firestore Shims
// =========================================================================
const lsData = new Map();
const localStorageShim = {
  getItem: (k) => (lsData.has(k) ? lsData.get(k) : null),
  setItem: (k, v) => lsData.set(k, String(v)),
  removeItem: (k) => lsData.delete(k),
  clear: () => lsData.clear(),
  key: (i) => [...lsData.keys()][i] ?? null,
  get length() { return lsData.size; }
};
globalThis.localStorage = localStorageShim;

if (!globalThis.crypto) {
  Object.defineProperty(globalThis, "crypto", { value: webcrypto, configurable: true });
}
if (!globalThis.btoa) {
  globalThis.btoa = (str) => Buffer.from(str, "binary").toString("base64");
}
if (!globalThis.atob) {
  globalThis.atob = (b64) => Buffer.from(b64, "base64").toString("binary");
}

// In-memory IndexedDB shim so encrypted offline-queue works in Node
const idbStores = new Map();
function createIdbRequest(executor) {
  const req = { result: undefined, error: null, onsuccess: null, onerror: null, onupgradeneeded: null };
  queueMicrotask(() => {
    try {
      executor(req);
    } catch (e) {
      req.error = e;
      if (typeof req.onerror === "function") req.onerror({ target: req });
    }
  });
  return req;
}

const indexedDBShim = {
  open(name) {
    return createIdbRequest((req) => {
      if (!idbStores.has(name)) idbStores.set(name, new Map());
      const storeMap = idbStores.get(name);
      const dbObj = {
        objectStoreNames: { contains: () => true },
        createObjectStore() { return {}; },
        transaction(_storeName, _mode) {
          const tx = { oncomplete: null, onerror: null, error: null };
          let pending = 0;
          let closed = false;
          const finishSoon = () => {
            queueMicrotask(() => {
              if (!closed && pending === 0) {
                closed = true;
                if (typeof tx.oncomplete === "function") tx.oncomplete();
              }
            });
          };
          tx.objectStore = () => ({
            get(key) {
              pending++;
              return createIdbRequest((r) => {
                r.result = storeMap.has(key) ? structuredClone(storeMap.get(key)) : undefined;
                if (typeof r.onsuccess === "function") r.onsuccess({ target: r });
                pending--;
                finishSoon();
              });
            },
            getAll() {
              pending++;
              return createIdbRequest((r) => {
                r.result = [...storeMap.values()].map((v) => structuredClone(v));
                if (typeof r.onsuccess === "function") r.onsuccess({ target: r });
                pending--;
                finishSoon();
              });
            },
            add(val) {
              pending++;
              return createIdbRequest((r) => {
                storeMap.set(val.txId, structuredClone(val));
                r.result = val.txId;
                if (typeof r.onsuccess === "function") r.onsuccess({ target: r });
                pending--;
                finishSoon();
              });
            },
            put(val) {
              pending++;
              return createIdbRequest((r) => {
                storeMap.set(val.txId, structuredClone(val));
                r.result = val.txId;
                if (typeof r.onsuccess === "function") r.onsuccess({ target: r });
                pending--;
                finishSoon();
              });
            },
            delete(key) {
              pending++;
              return createIdbRequest((r) => {
                storeMap.delete(key);
                if (typeof r.onsuccess === "function") r.onsuccess({ target: r });
                pending--;
                finishSoon();
              });
            }
          });
          finishSoon();
          return tx;
        }
      };
      req.result = dbObj;
      if (typeof req.onupgradeneeded === "function") req.onupgradeneeded({ target: req });
      if (typeof req.onsuccess === "function") req.onsuccess({ target: req });
    });
  }
};
globalThis.indexedDB = indexedDBShim;

const domNodes = new Map();
function makeEl(id = "", initialHidden = true) {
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
    _children: children,
    classList: {
      _set: new Set(initialHidden ? ["hidden"] : []),
      add(...c) { c.forEach((x) => this._set.add(x)); },
      remove(...c) { c.forEach((x) => this._set.delete(x)); },
      contains(c) { return this._set.has(c); }
    },
    addEventListener(ev, fn) { listeners.set(ev, fn); },
    removeEventListener() {},
    click() {},
    querySelector(sel) {
      if (sel.startsWith("#")) return domNodes.get(sel.slice(1)) || null;
      return null;
    },
    querySelectorAll() { return []; },
    appendChild(child) {
      children.push(child);
      if (child?.id) domNodes.set(child.id, child);
      return child;
    },
    remove() {}
  };
  if (id) domNodes.set(id, el);
  return el;
}

const docs = new Map();
let serial = Promise.resolve();
const DEL_TOKEN = { __fsOp: "delete" };
const arrayUnionToken = (...items) => ({ __fsOp: "arrayUnion", items });
const arrayRemoveToken = (...items) => ({ __fsOp: "arrayRemove", items });

function cloneFieldValue(val, existing) {
  if (val && typeof val === "object") {
    if (val.__fsOp === "arrayUnion") {
      const base = Array.isArray(existing) ? [...existing] : [];
      for (const item of val.items) {
        const key = JSON.stringify(item);
        if (!base.some((x) => JSON.stringify(x) === key)) base.push(structuredClone(item));
      }
      return base;
    }
    if (val.__fsOp === "arrayRemove") {
      const base = Array.isArray(existing) ? [...existing] : [];
      const rm = new Set(val.items.map((x) => JSON.stringify(x)));
      return base.filter((x) => !rm.has(JSON.stringify(x)));
    }
    if (Array.isArray(val)) return val.map((x) => cloneFieldValue(x));
    const copy = {};
    for (const [k, v] of Object.entries(val)) {
      copy[k] = cloneFieldValue(v, existing && typeof existing === "object" ? existing[k] : undefined);
    }
    return copy;
  }
  return structuredClone(val);
}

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
    if (v && v.__fsOp === "delete") delete cur[leaf];
    else cur[leaf] = cloneFieldValue(v, cur[leaf]);
  }
  return out;
}

class Ref {
  constructor(path) { this.path = path; this.id = path.split("/").at(-1); }
  collection(k) { return new Ref(this.path + "/" + k); }
  doc(k = crypto.randomUUID()) { return new Ref(this.path + "/" + k); }
  where() { return this; }
  limit() { return this; }
  orderBy() { return this; }
  async add(value) { const ref = this.doc(); await ref.set(value); return ref; }
  async set(value, options) {
    docs.set(this.path, options?.merge ? applyPatch(docs.get(this.path), value) : applyPatch({}, value));
  }
  async update(value) {
    docs.set(this.path, applyPatch(docs.get(this.path), value));
  }
  async delete() { docs.delete(this.path); }
  async get() {
    const value = structuredClone(docs.get(this.path));
    if (this.path.split("/").length % 2 === 0) {
      return { id: this.id, exists: value !== undefined, data: () => value, metadata: {} };
    }
    const prefix = this.path + "/";
    const children = [...docs.keys()].filter((k) => k.startsWith(prefix) && !k.slice(prefix.length).includes("/"));
    return { docs: await Promise.all(children.map((k) => new Ref(k).get())) };
  }
  onSnapshot() { return () => {}; }
}

const db = {
  collection: (k) => new Ref(k),
  batch() {
    const ops = [];
    return {
      set: (ref, val, opt) => ops.push(["set", ref, val, opt]),
      update: (ref, val) => ops.push(["update", ref, val]),
      delete: (ref) => ops.push(["delete", ref]),
      async commit() {
        for (const [kind, ref, val, opt] of ops) {
          if (kind === "set") await ref.set(val, opt);
          else if (kind === "update") await ref.update(val);
          else if (kind === "delete") await ref.delete();
        }
      }
    };
  },
  runTransaction(fn) {
    const run = serial.then(async () => {
      const writes = [];
      const t = {
        get: (ref) => ref.get(),
        set: (...args) => writes.push(["set", ...args]),
        update: (ref, p) => writes.push(["set", ref, p, { merge: true }]),
        delete: (ref) => writes.push(["delete", ref])
      };
      const result = await fn(t);
      for (const [op, ref, value, opt] of writes) {
        if (op === "delete") await ref.delete();
        else await ref.set(value, opt);
      }
      return result;
    });
    serial = run.catch(() => {});
    return run;
  }
};

const firestore = Object.assign(() => db, {
  Timestamp: class {},
  FieldValue: {
    serverTimestamp: () => "TS",
    delete: () => DEL_TOKEN,
    arrayUnion: arrayUnionToken,
    arrayRemove: arrayRemoveToken
  }
});

let mockUser = { uid: "U1", email: "u1@example.com" };

globalThis.location = { origin: "https://example.test", href: "https://example.test/" };
globalThis.history = {
  state: null,
  pushState(s) { this.state = s; },
  back() { this.state = null; }
};
globalThis.document = {
  body: makeEl("body", false),
  getElementById: (id) => domNodes.get(id) || null,
  createElement: () => makeEl("", false),
  querySelectorAll: () => []
};
globalThis.window = {
  addEventListener() {},
  indexedDB: indexedDBShim,
  crypto: globalThis.crypto,
  localStorage: localStorageShim,
  location: { origin: "https://example.test", href: "https://example.test/" },
  firebase: {
    apps: [1],
    app: () => ({}),
    auth: () => ({ get currentUser() { return mockUser; } }),
    firestore
  }
};
Object.defineProperty(globalThis, "navigator", { value: { onLine: true }, configurable: true });

// Import modules under test AFTER globals are registered
const ledgerMod = await import("../src/core/ledger-v16.js");
const fvMod = await import("../src/core/financial-validator.js");
const storeMod = await import("../src/core/store.js");
const flagsMod = await import("../src/core/feature-flags.js");
const domMod = await import("../src/ui/dom-utils.js");
const bRepo = await import("../src/data/borrowers-repo.js");
const oqMod = await import("../src/data/offline-queue.js");
const receiptMod = await import("../src/data/receipt-book.js");
const migMod = await import("../src/data/migration-engine.js");
const errDetMod = await import("../src/guardian/error-detector.js");
const errMonMod = await import("../src/guardian/error-monitor.js");
const auditMod = await import("../src/guardian/financial-audit.js");
const selfTestMod = await import("../src/guardian/self-tests.js");
const tmMod = await import("../src/guardian/time-machine.js");
const vcMod = await import("../src/guardian/version-compare.js");
const monthActMod = await import("../src/features/month-activity.js");
const ocrMod = await import("../src/features/ocr-scanner.js");
const bvMod = await import("../src/data/backup-vault.js");

function resetEnv(uid = "U1") {
  docs.clear();
  lsData.clear();
  idbStores.clear();
  mockUser = { uid, email: `${uid.toLowerCase()}@example.com` };
  storeMod.resetStoreForUser(mockUser);
  flagsMod.reloadFeatureFlagsForUser(uid);
  migMod.resetMigrationSession();
}

// =========================================================================
// 1. Core BigInt & Boundary Math
// =========================================================================
test("toPaise and rateToScaled expand large and tiny scientific notation safely", () => {
  assert.equal(ledgerMod.toPaise("1e25"), 10n ** 27n);
  assert.equal(ledgerMod.toPaise("1e-7"), 0n);
  assert.equal(ledgerMod.toPaise("2.555e-2"), 3n);
  assert.equal(ledgerMod.rateToScaled("1e-6"), 0n);
  assert.equal(ledgerMod.rateToScaled("2.5e-2"), 250n);
  assert.equal(ledgerMod.rateToScaled("2.5"), 25000n);
});

test("calcInterestPaise treats months: 0 explicitly as 0n while undefined defaults to 1", () => {
  assert.equal(
    ledgerMod.calcInterestPaise({ principalPaise: 1000000n, rate: 2, ratePeriod: "monthly", months: 0 }),
    0n
  );
  assert.equal(
    ledgerMod.calcInterestPaise({ principalPaise: 1000000n, rate: 2, ratePeriod: "monthly" }),
    20000n
  );
});

test("computeBorrowerLedger respects asOfIso against future late-fee leakage and preserves closed-month collections", () => {
  const b = {
    id: "b_closed_apr",
    name: "सुरेश",
    principal: 10000,
    rate: 3,
    ratePeriod: "monthly",
    interestType: "reducing",
    startYm: "2026-01",
    interestDay: 10,
    lateFeePerDay: 50,
    accountStatus: "closed",
    settlement: { date: "2026-04-20", amount: 10000 },
    paidMonths: { "2026-04": { amount: 300, paidAt: "2026-04-05T10:00:00.000Z" } },
    paymentHistory: [{ id: "tx_apr", ym: "2026-04", amount: 300, date: "2026-04-05T10:00:00.000Z" }]
  };
  const apr = ledgerMod.computeBorrowerLedger(b, "2026-04");
  assert.equal(apr.isClosed, true);
  assert.equal(apr.collectedInMonthPaise, 30000n);
  assert.equal(apr.paidThisMonthPaise, 30000n);

  const openLate = {
    id: "b_late",
    name: "महेश",
    principal: 10000,
    rate: 2,
    startYm: "2026-04",
    interestDay: 10,
    lateFeePerDay: 20,
    paidMonths: {},
    partialPayments: {}
  };
  const beforeDue = ledgerMod.computeBorrowerLedger(openLate, "2026-04", { asOfIso: "2026-04-08" });
  const afterDue = ledgerMod.computeBorrowerLedger(openLate, "2026-04", { asOfIso: "2026-04-15" });
  assert.equal(beforeDue.lateFeePaise, 0n);
  assert.equal(afterDue.lateDays, 5);
  assert.equal(afterDue.lateFeePaise, 10000n);
});

test("buildHistoricalTermUpdate leaves future term edits untouched unless propagateTermsToFuture is enabled", () => {
  const b = {
    id: "b_terms",
    principal: 10000,
    originalPrincipal: 10000,
    rate: 2,
    startYm: "2026-01",
    v16Terms: [
      { effectiveYm: "2026-01", principal: 10000, rate: 2, ratePeriod: "monthly", interestType: "reducing" },
      { effectiveYm: "2026-05", principal: 10000, rate: 4, ratePeriod: "monthly", interestType: "reducing" }
    ]
  };
  const upd = ledgerMod.buildHistoricalTermUpdate(b, {
    rate: 3,
    ratePeriod: "monthly",
    interestType: "reducing",
    effectiveYm: "2026-03"
  }, "2026-06");
  const mayTerm = upd.v16Terms.find((t) => t.effectiveYm === "2026-05");
  assert.equal(mayTerm.rate, 4);
  const marTerm = upd.v16Terms.find((t) => t.effectiveYm === "2026-03");
  assert.equal(marTerm.rate, 3);
});

// =========================================================================
// 2. Financial Validator
// =========================================================================
test("validatePaymentInput blocks forged internal modes by default and allows with allowInternalMode", () => {
  const b = { id: "b1", principal: 5000, rate: 2, accountStatus: "active" };
  assert.throws(
    () => fvMod.validatePaymentInput(b, { ym: "2026-04", amount: 500, mode: "Advance Wallet" }),
    /अंतर्गत व्यवहार/
  );
  assert.throws(
    () => fvMod.validatePaymentInput(b, { ym: "2026-04", amount: 500, mode: "Reversal" }),
    /अंतर्गत व्यवहार/
  );
  assert.throws(
    () => fvMod.validatePaymentInput(b, { ym: "2026-13", amount: 500, mode: "Cash" }),
    /अवैध महिना/
  );
  const internalOk = fvMod.validatePaymentInput(b, {
    ym: "2026-04",
    amount: 500,
    mode: "Advance Wallet",
    allowInternalMode: true
  });
  assert.equal(internalOk.amtPaise, 50000n);
});

test("assertNoVersionConflict handles NaN docVersion safely and assertSafeFirestorePayload protects adjustmentOf", () => {
  assert.doesNotThrow(() =>
    fvMod.assertNoVersionConflict({ docVersion: "bad" }, { docVersion: 0 })
  );
  assert.throws(
    () => fvMod.assertSafeFirestorePayload({ badUndef: undefined }),
    /undefined/
  );
  assert.throws(
    () => fvMod.assertSafeFirestorePayload({ amount: -10 }),
    /Negative/
  );
  assert.doesNotThrow(() =>
    fvMod.assertSafeFirestorePayload({
      receiptCorrections: [{ id: "rc1", adjustmentOf: "tx1", delta: -150, amount: -150 }]
    })
  );
});

// =========================================================================
// 3. Data & Repo Workflows
// =========================================================================
test("runOptInCompound rolls past due into principal cleanly and blocks duplicate run in same month", async () => {
  resetEnv("U1");
  const uid = "U1";
  const bRef = db.collection("users").doc(uid).collection("borrowers").doc("b_comp");
  const bInit = {
    id: "b_comp",
    name: "रमेश",
    principal: 10000,
    originalPrincipal: 10000,
    rate: 2,
    ratePeriod: "monthly",
    interestType: "reducing",
    startYm: "2026-01",
    v18Compound: { enabled: true },
    paidMonths: {},
    partialPayments: {},
    paymentHistory: [],
    extraPrincipals: []
  };
  await bRef.set(bInit);

  const res = await bRepo.runOptInCompound(uid, bInit, "2026-03", "u1@example.com");
  assert.equal(res.addedInterestRupees, 400);
  assert.equal(res.newPrincipalRupees, 10400);

  const saved = (await bRef.get()).data();
  const afterLedger = ledgerMod.computeBorrowerLedger(saved, "2026-03");
  assert.equal(afterLedger.pastDuePaise, 0n);
  assert.equal(afterLedger.principalPaise, 1040000n);

  await assert.rejects(
    () => bRepo.runOptInCompound(uid, saved, "2026-03", "u1@example.com"),
    /आधीच पूर्ण झाले/
  );
});

test("buildPaymentAllocationPayload respects net customPastDues after customCashPaid", () => {
  const b = {
    id: "b_cust",
    principal: 10000,
    rate: 2,
    startYm: "2026-01",
    paidMonths: {
      "2026-01": { amount: 200 },
      "2026-02": { amount: 200 }
    },
    customPastDues: { "2026-01": 500 },
    customCashPaid: { "2026-02": 300 }, // 200 net past custom remains!
    v16AdvanceWallet: { balance: 0, balancePaise: "0", transactions: [] }
  };
  const { updatePayload } = bRepo.buildPaymentAllocationPayload(b, {
    targetYm: "2026-03",
    amtPaise: 50000n, // 200 for March + 200 net custom past due + 100 leftover -> wallet
    safeMode: "Cash",
    sendExtraToWallet: false,
    safeTxId: "tx_cust_1",
    nowIso: "2026-03-10T10:00:00.000Z"
  });
  assert.equal(updatePayload["paidMonths.2026-03"].amount, 200);
  assert.equal(updatePayload["customCashPaid.2026-03"], 200);
  assert.equal(updatePayload.v16AdvanceWallet.balance, 100);
});

test("resetMonthPayment reverses wallet credit, blocks negative wallet reset, and preserves unrelated extraIn", async () => {
  resetEnv("U1");
  const uid = "U1";
  const bRef = db.collection("users").doc(uid).collection("borrowers").doc("b_rst");
  const initialDoc = {
    id: "b_rst",
    name: "सतीश",
    principal: 10000,
    rate: 2,
    startYm: "2026-01",
    paidMonths: { "2026-02": { amount: 200 } },
    extraIn: {
      "2026-02": [{ fromYm: "2026-04", amount: 50 }] // unrelated source month -> must remain
    },
    extraOut: {
      "2026-02": [{ kind: "wallet", amount: 150 }]
    },
    v16AdvanceWallet: { balance: 150, balancePaise: "15000", transactions: [] },
    paymentHistory: [
      { id: "tx_w", ym: "2026-02", amount: 350, mode: "Cash", date: "2026-02-05T10:00:00.000Z" }
    ]
  };
  await bRef.set(initialDoc);

  await bRepo.resetMonthPayment(uid, initialDoc, "2026-02", "u1@example.com", "चूक सुधारणा");
  const after = (await bRef.get()).data();
  assert.equal(ledgerMod.getAdvanceWalletBalancePaise(after), 0n);
  assert.equal(after.extraIn["2026-02"].length, 1);
  assert.equal(after.paymentHistory[0].isReversed, true);

  // When wallet credit was already spent, reset must fail rather than creating negative wallet
  const spentRef = db.collection("users").doc(uid).collection("borrowers").doc("b_rst_spent");
  const spentDoc = {
    id: "b_rst_spent",
    name: "किशोर",
    principal: 10000,
    rate: 2,
    startYm: "2026-02",
    paidMonths: { "2026-02": { amount: 200 } },
    extraOut: { "2026-02": [{ kind: "wallet", amount: 200 }] },
    v16AdvanceWallet: { balance: 50, balancePaise: "5000", transactions: [] },
    paymentHistory: [{ id: "tx_w2", ym: "2026-02", amount: 400, mode: "Cash", date: "2026-02-05T10:00:00.000Z" }]
  };
  await spentRef.set(spentDoc);
  await assert.rejects(
    () => bRepo.resetMonthPayment(uid, spentDoc, "2026-02", "u1@example.com", "रद्द"),
    /नंतर वापरली आहे/
  );
});

test("closeAccount clears wallet cleanly when clearWallet: true and blocks double closure", async () => {
  resetEnv("U1");
  const uid = "U1";
  const bRef = db.collection("users").doc(uid).collection("borrowers").doc("b_fc");
  const bDoc = {
    id: "b_fc",
    name: "विजय",
    principal: 10000,
    rate: 2,
    startYm: "2026-01",
    accountStatus: "active",
    v16AdvanceWallet: { balance: 250, balancePaise: "25000", transactions: [] }
  };
  await bRef.set(bDoc);

  await bRepo.closeAccount(uid, bDoc, 9950, "Foreclosure", "u1@example.com", {
    date: "2026-04-15",
    clearWallet: true,
    txId: "fc_tx_1"
  });

  const saved = (await bRef.get()).data();
  assert.equal(saved.accountStatus, "closed");
  assert.equal(saved.settlement.date, "2026-04-15");
  assert.equal(saved.settlement.txId, "fc_tx_1");
  assert.equal(saved.settlement.walletDeducted, 250);
  assert.equal(ledgerMod.getAdvanceWalletBalancePaise(saved), 0n);

  await assert.rejects(
    () => bRepo.closeAccount(uid, saved, 0, "Again", "u1@example.com", { date: "2026-04-16" }),
    /आधीच बंद/
  );
});

test("enqueueOfflineTx deduplicates identical txId and discardPendingTx removes queued item", async () => {
  resetEnv("U1");
  const uid = "U1";
  const first = await oqMod.enqueueOfflineTx({
    uid,
    action: "collectPayment",
    payload: { amount: 500 },
    txId: "off_tx_99"
  });
  const second = await oqMod.enqueueOfflineTx({
    uid,
    action: "collectPayment",
    payload: { amount: 500 },
    txId: "off_tx_99"
  });
  assert.equal(first.duplicate, false);
  assert.equal(second.duplicate, true);
  let pending = await oqMod.getPendingTxList(uid);
  assert.equal(pending.length, 1);

  await oqMod.discardPendingTx("off_tx_99", uid);
  pending = await oqMod.getPendingTxList(uid);
  assert.equal(pending.length, 0);
});

test("reconcileDay uses signed paise so negative receipt corrections subtract without clamping", () => {
  const rec = receiptMod.reconcileDay(
    {
      borrowers: [
        {
          id: "b_rc",
          name: "अमित",
          paymentHistory: [
            { id: "p1", date: "2026-05-10T06:00:00.000Z", amount: 500, mode: "Cash" }
          ],
          receiptCorrections: [
            { id: "c1", adjustmentOf: "p1", date: "2026-05-10T08:00:00.000Z", delta: -800, amount: -800, mode: "Cash" }
          ]
        }
      ],
      udhaari: []
    },
    "2026-05-10"
  );
  const cashRow = rec.totals.find((t) => t.mode === "Cash");
  assert.equal(cashRow?.collected, -300);
  assert.equal(cashRow?.difference, -300);
});

test("runAutoMigrationIfNeeded does not cache session completion when a borrower hits stale server conflict", async () => {
  resetEnv("U1");
  const uid = "U1";
  const colRef = db.collection("users").doc(uid).collection("borrowers");
  await colRef.doc("b_m1").set({ id: "b_m1", name: "मगनलाल", principal: 5000, rate: 2 });
  // Client passes stale snapshot for b_m2 (missing schemaVersion, different principal than server)
  await colRef.doc("b_m2").set({ id: "b_m2", name: "छगन", principal: 9000, rate: 2 });

  const staleClientList = [
    { id: "b_m1", name: "मगनलाल", principal: 5000, rate: 2 },
    { id: "b_m2", name: "छगन", principal: 7000, rate: 2 } // differs from server -> "stale"
  ];
  const r1 = await migMod.runAutoMigrationIfNeeded(uid, staleClientList, "u1@example.com");
  assert.equal(r1.migratedCount, 1);
  assert.equal(r1.skippedCount, 1);

  // Now retry with fresh snapshot for b_m2 -> must NOT be skipped by migratedSessionUids!
  const freshList = [
    (await colRef.doc("b_m1").get()).data(),
    (await colRef.doc("b_m2").get()).data()
  ];
  const r2 = await migMod.runAutoMigrationIfNeeded(uid, freshList, "u1@example.com");
  assert.equal(r2.ran, true);
  assert.equal(r2.migratedCount, 1);
  assert.equal(r2.skippedCount, 0);
});

// =========================================================================
// 4. Store, Feature Flags, Guardian & Features
// =========================================================================
test("resetStoreForUser and reloadFeatureFlagsForUser isolate data between users", () => {
  resetEnv("U1");
  flagsMod.setOperatingMode("simple");
  assert.equal(flagsMod.isFeatureEnabled("timeMachine"), false);
  storeMod.setState({ borrowers: [{ id: "u1_b", principal: 1000, rate: 2 }], activeYm: "2026-01" });

  mockUser = { uid: "U2", email: "u2@example.com" };
  storeMod.resetStoreForUser(mockUser);
  flagsMod.reloadFeatureFlagsForUser("U2");

  const st = storeMod.getState();
  assert.equal(st.user.uid, "U2");
  assert.equal(st.borrowers.length, 0);
  assert.equal(flagsMod.getOperatingMode(), "enterprise360");
  assert.equal(flagsMod.isFeatureEnabled("timeMachine"), true);
});

test("runFinancialErrorScan skips reversed/reversal/date-only logs and evaluates fixedInterest properly", () => {
  resetEnv("U1");
  storeMod.setState({
    activeYm: "2026-04",
    borrowers: [
      {
        id: "b_fix",
        name: "गणेश",
        principal: 10000,
        rate: 2,
        fixedInterest: 500,
        startYm: "2026-01",
        paidMonths: { "2026-04": { amount: 500 } },
        paymentHistory: [
          { id: "p_ok", ym: "2026-04", amount: 500, date: "2026-04-05" }, // date-only -> skipped in dup/history diff check
          { id: "p_rev", ym: "2026-04", amount: 0, isReversed: true, date: "2026-04-04T09:00:00.000Z" },
          { id: "p_rev2", ym: "2026-04", amount: 0, type: "PAYMENT_REVERSAL", date: "2026-04-04T09:01:00.000Z" }
        ]
      }
    ],
    udhaari: []
  });
  const scan = errDetMod.runFinancialErrorScan("2026-04");
  const rateIssues = scan.issues.filter((i) => i.code === "MONTHLY_INT_MISMATCH" || i.code === "HISTORY_PAID_MISMATCH");
  assert.equal(rateIssues.length, 0);
});

test("captureAppError triggers recovery banner after burst repeats even when deduplicated", () => {
  resetEnv("U1");
  errMonMod.clearErrorLogs();
  for (let i = 0; i < 7; i++) {
    errMonMod.captureAppError("TEST_MOD", new Error("Boom repeat"));
  }
  const logs = errMonMod.getErrorLogs();
  assert.equal(logs.length, 1);
  assert.equal(logs[0].count, 7);
  const bar = domNodes.get("vyajCrashRecoveryBar");
  assert.ok(bar);
  assert.equal(bar.classList.contains("hidden"), false);
});

test("runFinancialReconciliationAudit scopes ym-specific principal changes, counts corrections & wallet discrepancies", () => {
  resetEnv("U1");
  storeMod.setState({
    activeYm: "2026-04",
    borrowers: [
      {
        id: "b_aud",
        name: "दत्ता",
        principal: 10000,
        rate: 2,
        startYm: "2026-01",
        paidMonths: { "2026-04": { amount: 200 } },
        receiptCorrections: [{ id: "rc1", adjustmentOf: "tx1", ym: "2026-04", delta: -50, date: "2026-04-10" }],
        paymentHistory: [{ id: "tx1", ym: "2026-04", amount: 200, date: "2026-04-05" }],
        // Deliberate mismatch: balancePaise 99999 vs balance 100
        v16AdvanceWallet: {
          balance: 100,
          balancePaise: "99999",
          transactions: [{ type: "credit", amount: 50, amountPaise: "5000", ym: "2026-04" }]
        }
      }
    ],
    udhaari: []
  });
  const audit = auditMod.runFinancialReconciliationAudit("2026-04");
  assert.equal(audit.walletDiscrepancies.length, 1);
  assert.equal(audit.walletDiscrepancies[0].id, "b_aud");
});

test("runAllFinancialSelfTests preserves pre-existing localStorage processed tx IDs", () => {
  resetEnv("U1");
  const sentinel = JSON.stringify(["existing_live_tx_123"]);
  localStorage.setItem("vyaj_recent_tx_ids_v1", sentinel);
  const res = selfTestMod.runAllFinancialSelfTests();
  assert.equal(res.allPassed, true);
  assert.equal(res.passed, res.total);
  assert.equal(localStorage.getItem("vyaj_recent_tx_ids_v1"), sentinel);
});

test("Time Machine blocks future payments, corrections, principals, terms, late fees, and handles signed udhaari payments", () => {
  resetEnv("U1");
  const b = {
    id: "b_tm",
    name: "रोहित",
    principal: 15000, // after May +5000 addition
    originalPrincipal: 10000,
    rate: 3, // raised in May
    ratePeriod: "monthly",
    interestType: "reducing",
    startYm: "2026-03",
    interestDay: 20,
    lateFeePerDay: 50,
    v16Terms: [
      { effectiveYm: "2026-03", principal: 10000, rate: 2, ratePeriod: "monthly", interestType: "reducing" },
      { effectiveYm: "2026-05", principal: 15000, rate: 3, ratePeriod: "monthly", interestType: "reducing" }
    ],
    extraPrincipals: [
      { id: "ep_may", date: "2026-05-02", amount: 5000, note: "Future add" }
    ],
    paidMonths: {
      "2026-04": { paidAt: "2026-04-28T10:00:00.000Z", amount: 200 }
    },
    receiptCorrections: [
      { id: "rc_fut", ym: "2026-04", date: "2026-05-01T10:00:00.000Z", delta: -50 }
    ],
    paymentHistory: [
      { id: "p_apr_fut", ym: "2026-04", date: "2026-04-28T10:00:00.000Z", amount: 200 }
    ]
  };

  // On 2026-04-15: neither April 28 payment, nor May 2 extra principal, nor April 20 late fee has happened yet
  const snapApr15 = tmMod.inspectBorrowerAtDate(b, "2026-04-15");
  assert.equal(snapApr15.principalPaise, 1000000n);
  assert.equal(snapApr15.interestPaidTillDatePaise, 0n);
  // Mar 200 + Apr 200 pending with 0 late fee
  assert.equal(snapApr15.pendingAsOfMonthPaise, 40000n);

  storeMod.setState({
    borrowers: [b],
    udhaari: [
      {
        id: "u_tm",
        name: "अजय",
        amount: 1000,
        paidAmount: 200,
        givenDate: "2026-04-01",
        payments: [
          { id: "up1", date: "2026-04-05", amount: 300 },
          { id: "up2", date: "2026-04-10", adjustmentOf: "up1", amount: -100 },
          { id: "up3", date: "2026-04-25", amount: 150 } // future relative to 2026-04-15
        ]
      }
    ]
  });
  const port = tmMod.inspectPortfolioAtDate("2026-04-15");
  assert.equal(port.udhaari.totalReturnedTillDate, 200);
  assert.equal(port.udhaari.totalRemaining, 800);
});

test("captureVersionBaseline and compareWithBaseline are scoped by UID", () => {
  resetEnv("U1");
  storeMod.setState({ activeYm: "2026-04", borrowers: [{ id: "b1", principal: 1000, rate: 2, startYm: "2026-01" }] });
  vcMod.captureVersionBaseline("U1 Snap", "2026-04");
  assert.ok(vcMod.getSavedBaseline());

  mockUser = { uid: "U2", email: "u2@example.com" };
  storeMod.resetStoreForUser(mockUser);
  assert.equal(vcMod.getSavedBaseline(), null);
  const cmp = vcMod.compareWithBaseline();
  assert.equal(cmp.hasBaseline, false);
});

test("analyzeMonthlyActivity subtracts negative udhaari adjustments cleanly", () => {
  resetEnv("U1");
  storeMod.setState({
    activeYm: "2026-05",
    borrowers: [],
    udhaari: [
      {
        id: "u_ma",
        name: "दीपक",
        amount: 1000,
        givenDate: "2026-05-01",
        payments: [
          { id: "u1", date: "2026-05-02", amount: 400 },
          { id: "u2", date: "2026-05-03", adjustmentOf: "u1", amount: -150 }
        ]
      }
    ]
  });
  const act = monthActMod.analyzeMonthlyActivity("2026-05");
  assert.equal(act.totals.udRetInMonth, 250);
  assert.equal(act.totals.totalInCash, 250);
});

test("parseReceiptOcrText matches comma-separated multi-mobile borrowers", () => {
  const rows = [
    {
      b: { id: "b_mm", name: "विलास पाटील", mobile: "9876543210, 9123456789" },
      ledger: { monthlyInterest: 500, totalPayable: 500 }
    }
  ];
  const parsed = ocrMod.parseReceiptOcrText("Paid to 9123456789 Rs. 500 via UPI", rows);
  assert.equal(parsed.matched?.b?.id, "b_mm");
  assert.equal(parsed.amount, 500);
});

test("fmtDateShort formats UTC ISO timestamps in IST and matchesSmartSearch resolves Marathi conjuncts", () => {
  // 2026-04-30T20:00:00Z = 2026-05-01 01:30 AM IST -> must display 01/05/2026 (IST), NOT 30/04/2026 (UTC)!
  const istLabel = domMod.fmtDateShort("2026-04-30T20:00:00.000Z");
  assert.equal(istLabel, "01/05/2026");

  assert.equal(domMod.matchesSmartSearch({ name: "अक्षय पाटील" }, "akshay"), true);
  assert.equal(domMod.matchesSmartSearch({ name: "ज्ञानदेव शिंदे" }, "dnyandev"), true);
});

test("consolidated Rs 50,000 -> Rs 45,000 principal edit at 10% holds across all screens, audit, and closed history", async () => {
  const { buildPassbookData } = await import("../src/features/borrowers.js");
  resetEnv("U1");

  for (const interestType of ["reducing", "flat"]) {
    const uid = "U1";
    const id = `b_50_45_${interestType}`;
    storeMod.setState({ user: mockUser, activeYm: "2026-04" });

    // Archive closed 2026-01..2026-03 to ensure open-month edit is NOT blocked by closed startYm
    for (const closedYm of ["2026-01", "2026-02", "2026-03"]) {
      await docs.set(`users/${uid}/monthlyArchives/${closedYm}`, { ym: closedYm, closed: true });
    }

    const baseDoc = {
      id,
      name: `चाचणी_${interestType}`,
      startYm: "2026-01",
      loanDate: "2026-01-01",
      interestType,
      ratePeriod: "monthly",
      principal: 50000,
      originalPrincipal: 50000,
      v17OpeningPrincipal: 50000,
      rate: 10,
      docVersion: 1,
      paymentHistory: [{ id: "p_feb", ym: "2026-02", date: "2026-02-05", amount: 5000 }]
    };
    await docs.set(`users/${uid}/borrowers/${id}`, baseDoc);

    await bRepo.updateBorrower(uid, baseDoc, { principal: 45000 }, { userEmail: "u1@example.com" });
    const edited = { ...docs.get(`users/${uid}/borrowers/${id}`), id };

    // Attempt to tamper originalPrincipal is rejected
    await assert.rejects(
      () => bRepo.updateBorrower(uid, edited, { originalPrincipal: 40000 }),
      /मूळ मुद्दल/
    );

    assert.equal(edited.originalPrincipal, 50000);
    assert.equal(edited.v17OpeningPrincipal, 50000);

    // Closed historical month (2026-03) retains 50,000 principal and 5,000 monthly interest
    for (const [ym, expPrincipal, expInt] of [["2026-03", 50000, 5000], ["2026-04", 45000, 4500]]) {
      const ledger = ledgerMod.computeBorrowerLedger(edited, ym);
      assert.equal(ledger.principal, expPrincipal);
      assert.equal(ledger.monthlyInterest, expInt);
      assert.equal(ledger.effectivePrincipal, expPrincipal);

      const rep = storeMod.buildMonthReport({ borrowers: [edited], udhaari: [] }, ym);
      assert.equal(rep.summary.expectedInterest, expInt);

      const pb = buildPassbookData(edited, ym);
      assert.equal(pb.ledger.monthlyInterest, expInt);

      const fc = ledgerMod.computeProRataForeclosurePaise(edited, `${ym}-15`);
      assert.equal(fc.currentMonthInterestPaise, BigInt(expInt) * 100n);

      const tm = tmMod.inspectBorrowerAtDate(edited, `${ym}-15`);
      assert.equal(tm.principal, expPrincipal);
      assert.equal(tm.monthlyInterest, expInt);

      storeMod.setState({ borrowers: [edited], udhaari: [], activeYm: ym });
      const audit = auditMod.runFinancialReconciliationAudit(ym);
      assert.equal(audit.principalDiscrepancies.length, 0);
      assert.equal(audit.collectionDiscrepancies.length, 0);
      assert.equal(audit.allClean, true);
      assert.equal(audit.totals.expectedInterest, expInt);
    }

    assert.equal(buildPassbookData(edited, "2026-04").totals.finalPrincipalP, 4500000n);
  }

  // Atomic audit log entry written alongside BORROWER_UPDATED with server timestamp marker
  const auditEntries = [...docs.entries()].filter(([k]) => k.startsWith("users/U1/auditLogs/")).map(([, v]) => v);
  assert.equal(auditEntries.some((e) => e.action === "BORROWER_UPDATED" && e.recordedAt === "TS" && e.by === "U1"), true);
});

test("weekly encrypted mobile backup tracks 7-day cadence, snooze, Web Share fallback & AbortError guard", async () => {
  resetEnv("U1");
  await docs.set("users/U1/borrowers/b_wk", { name: "रमेश", principal: 5000, rate: 2, startYm: "2026-03" });

  // Initially never downloaded -> due right away
  let wk = bvMod.getWeeklyBackupReminderState("U1", "2026-12-04");
  assert.equal(wk.due, true);
  assert.equal(wk.reason, "never");
  assert.equal(wk.daysSince, null);

  // Snooze hides only for today, wakes up tomorrow
  bvMod.dismissWeeklyBackupReminder("U1", "2026-12-04");
  assert.equal(bvMod.getWeeklyBackupReminderState("U1", "2026-12-04").due, false);
  assert.equal(bvMod.getWeeklyBackupReminderState("U1", "2026-12-05").due, true);

  // Web Share cancellation (AbortError) must NOT mark weekly backup completed
  const prevShare = globalThis.navigator.share;
  const prevCanShare = globalThis.navigator.canShare;
  const prevCreateEl = globalThis.document.createElement;
  const downloads = [];
  globalThis.document.createElement = () => {
    const a = makeEl("", false);
    a.click = () => downloads.push(a.download);
    return a;
  };
  try {
    Object.defineProperty(globalThis.navigator, "canShare", { value: () => true, configurable: true });
    Object.defineProperty(globalThis.navigator, "share", {
      value: async () => { throw Object.assign(new Error("cancelled"), { name: "AbortError" }); },
      configurable: true
    });
    await assert.rejects(
      () => bvMod.exportEncryptedBackupFile("pass1234", { share: true }),
      /रद्द/
    );
    assert.equal(bvMod.getWeeklyBackupReminderState("U1", "2026-12-05").due, true);

    // Successful Web Share records completion without double-downloading
    Object.defineProperty(globalThis.navigator, "share", {
      value: async (data) => {
        assert.equal(Array.isArray(data.files) && data.files.length === 1, true);
        assert.match(data.files[0].name, /^vyaj-.*\.enc\.json$/);
      },
      configurable: true
    });
    const sharedRes = await bvMod.exportEncryptedBackupFile("pass1234", { share: true });
    assert.equal(sharedRes.shared, true);
    assert.equal(downloads.length, 0);

    // Download fallback when share not supported works and sets export date
    Object.defineProperty(globalThis.navigator, "canShare", { value: () => false, configurable: true });
    const dlRes = await bvMod.exportEncryptedBackupFile("pass1234", { share: true });
    assert.equal(dlRes.shared, false);
    assert.equal(downloads.length, 1);
    assert.match(downloads[0], /^vyaj-.*\.enc\.json$/);

    // Immediately fresh, still fresh at +6 days, overdue again at +7 days
    const todayIso = ledgerMod.getIstTodayIso(0);
    const plus6 = new Date(Date.parse(todayIso + "T00:00:00Z") + 6 * 86400000).toISOString().slice(0, 10);
    const plus7 = new Date(Date.parse(todayIso + "T00:00:00Z") + 7 * 86400000).toISOString().slice(0, 10);
    assert.equal(bvMod.getWeeklyBackupReminderState("U1", todayIso).due, false);
    assert.equal(bvMod.getWeeklyBackupReminderState("U1", plus6).due, false);
    const due7 = bvMod.getWeeklyBackupReminderState("U1", plus7);
    assert.equal(due7.due, true);
    assert.equal(due7.reason, "overdue");
    assert.equal(due7.daysSince, 7);
  } finally {
    globalThis.document.createElement = prevCreateEl;
    if (prevShare === undefined) delete globalThis.navigator.share;
    else Object.defineProperty(globalThis.navigator, "share", { value: prevShare, configurable: true });
    if (prevCanShare === undefined) delete globalThis.navigator.canShare;
    else Object.defineProperty(globalThis.navigator, "canShare", { value: prevCanShare, configurable: true });
  }
});

test("Patel current-month ₹500 payment allocation cannot edit principal or other months", () => {
  const b = { id: "patel", principal: 50000, rate: 5, startYm: "2026-11",
    partialPayments: { "2026-11": 100 }, paidMonths: {}, customPastDues: {} };
  const before = JSON.stringify(b);
  const { updatePayload, newTransfers, touchedYms } = bRepo.buildPaymentAllocationPayload(b, {
    targetYm: "2026-12", amtPaise: 50000n, safeMode: "Cash",
    safeTxId: "patel_demo_payment", nowIso: "2026-12-12T06:00:00.000Z"
  });
  assert.equal(updatePayload["partialPayments.2026-12"], 500);
  assert.equal(updatePayload.principal, undefined);
  assert.equal(updatePayload["partialPayments.2026-11"], undefined);
  assert.deepEqual(newTransfers, []);
  assert.deepEqual(touchedYms, ["2026-12"]);
  assert.equal(JSON.stringify(b), before);
});

test("Versioned receipt reduction uses protected compensating entry; stale revision fails", async () => {
  resetEnv("U1");
  const ref = db.collection("users").doc("U1").collection("borrowers").doc("b_ai");
  const b = { id: "b_ai", name: "Patel", principal: 50000, rate: 2,
    ratePeriod: "monthly", interestType: "reducing", startYm: "2026-11", docVersion: 7,
    partialPayments: { "2026-11": 800 }, paidMonths: {},
    paymentHistory: [{ id: "r1", txId: "r1", ym: "2026-11", amount: 800, date: "2026-11-12", type: "PARTIAL_INTEREST", mode: "Cash" }] };
  await ref.set(b);
  const receipt = receiptMod.listReceipts({ borrowers: [b] })[0];
  await assert.rejects(() => receiptMod.correctReceiptAtRevision("U1", receipt, "300", "revision test"), /वैध खाते आवृत्ती/);
  await assert.rejects(() => receiptMod.correctReceiptAtRevision("U1", { ...receipt, expectedDocVersion: 6 }, "300", "revision test"), /खाते बदलले/);
  assert.deepEqual((await ref.get()).data(), b);
  const result = await receiptMod.correctReceiptAtRevision("U1", { ...receipt, expectedDocVersion: 7 }, "300", "revision test");
  assert.equal(result.originalId, "r1");
  assert.equal(result.delta, -500);
  assert.equal(result.newAmount, 300);
  const after = (await ref.get()).data();
  assert.equal(after.principal, 50000);
  assert.deepEqual(after.paymentHistory, b.paymentHistory);
  assert.equal(after.receiptCorrections[0].delta, -500);
  await assert.rejects(() => receiptMod.correctReceiptAtRevision("U1", { ...receipt, expectedDocVersion: 7 }, "300", "revision retry"), /खाते बदलले/);
});

test("Waiver fixes net interest without adding receipts, rejects replay, overage, stale and closed months", async () => {
  resetEnv("U1");
  const ym = ledgerMod.getIstCurrentYm();
  const b = { id: "waive", name: "Demo", startYm: ym, principal: 50000, rate: 2, docVersion: 4,
    partialPayments: { [ym]: 200 }, paymentHistory: [], paidMonths: {} };
  const ref = db.collection("users").doc("U1").collection("borrowers").doc("waive");
  await ref.set(b);
  const apply = (amount, version, id) => receiptMod.waiveInterestAtRevision("U1", "waive", ym, amount, version, id, "Test");
  await assert.rejects(apply("80001", 4, "excess"));
  await assert.rejects(apply("50000", 3, "stale"));
  await apply("50001", 4, "w1");
  await assert.rejects(apply("50001", 4, "w1"));
  await assert.rejects(apply("1", 5, "w1"));
  const saved = (await ref.get()).data();
  const after = ledgerMod.computeBorrowerLedger(saved, ym);
  assert.equal(after.remainingThisMonthPaise, 29999n);
  assert.equal(after.paidThisMonthPaise, 20000n);
  assert.equal(after.collectedInMonthPaise, ledgerMod.computeBorrowerLedger(b, ym).collectedInMonthPaise);
  assert.equal(after.principalPaise, 5000000n);
  assert.deepEqual(saved.paymentHistory, []);
  assert.equal(ledgerMod.computeBorrowerLedger(saved, ledgerMod.nextYm(ym)).pastDuePaise, 29999n);
  docs.set("users/U1/monthlyArchives/" + ym, { closed: true, ym });
  await assert.rejects(apply("29999", 5, "closed"), /बंद/);
  assert.deepEqual((await ref.get()).data(), saved);
});
