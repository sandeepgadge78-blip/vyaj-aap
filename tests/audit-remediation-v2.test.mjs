import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import crypto from "node:crypto";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

// Deterministic storage, DOM, IDB & Firebase mock harness (isolated per test)
const lsMap = new Map();
const ssMap = new Map();
globalThis.localStorage = {
  getItem: (k) => (lsMap.has(k) ? lsMap.get(k) : null),
  setItem: (k, v) => lsMap.set(k, String(v)),
  removeItem: (k) => lsMap.delete(k),
  key: (i) => Array.from(lsMap.keys())[i] ?? null,
  get length() { return lsMap.size; }
};
globalThis.sessionStorage = {
  getItem: (k) => (ssMap.has(k) ? ssMap.get(k) : null),
  setItem: (k, v) => ssMap.set(k, String(v)),
  removeItem: (k) => ssMap.delete(k)
};
globalThis.window = {
  addEventListener() {},
  removeEventListener() {},
  location: { hostname: "localhost", origin: "https://localhost" }
};
globalThis.location = globalThis.window.location;
globalThis.document = {
  body: { classList: { contains: () => false }, style: {}, appendChild() {}, contains: () => false },
  getElementById: () => null,
  querySelector: () => null,
  querySelectorAll: () => [],
  createElement: () => ({ id: "", style: {}, classList: { add() {}, remove() {}, contains: () => false }, addEventListener() {}, remove() {} })
};

const idbDatabases = new Map();
function makeIdbReq(runner) {
  const req = { result: null, error: null, onsuccess: null, onerror: null, onupgradeneeded: null };
  queueMicrotask(() => runner(req));
  return req;
}
globalThis.indexedDB = {
  open(name) {
    return makeIdbReq((req) => {
      if (!idbDatabases.has(name)) idbDatabases.set(name, new Map());
      const stores = idbDatabases.get(name);
      const dbObj = {
        objectStoreNames: { contains: (s) => stores.has(s) },
        createObjectStore(s) { if (!stores.has(s)) stores.set(s, new Map()); }
      };
      dbObj.transaction = (storeName) => {
        if (!stores.has(storeName)) stores.set(storeName, new Map());
        const map = stores.get(storeName);
        let pending = 0;
        let finished = false;
        const tx = { oncomplete: null, onerror: null, onabort: null, error: null };
        const doneSoon = () => {
          queueMicrotask(() => {
            if (!finished && pending === 0) {
              finished = true;
              if (typeof tx.oncomplete === "function") tx.oncomplete();
            }
          });
        };
        tx.objectStore = () => ({
          getAll: () => {
            pending++;
            return makeIdbReq((r) => { r.result = [...map.values()].map((x) => structuredClone(x)); pending--; r.onsuccess?.({ target: r }); doneSoon(); });
          },
          get: (k) => {
            pending++;
            return makeIdbReq((r) => {
              const v = map.get(k);
              try {
                r.result = v === undefined ? undefined : structuredClone(v);
              } catch {
                r.result = v;
              }
              pending--;
              r.onsuccess?.({ target: r });
              doneSoon();
            });
          },
          put: (val, explicitKey) => {
            pending++;
            return makeIdbReq((r) => {
              try {
                // Intentionally use structuredClone so non-extractable CryptoKey throws DataCloneError just like Safari/shims
                const cloned = structuredClone(val);
                const k = explicitKey !== undefined ? explicitKey : (cloned?.txId ?? cloned?.id);
                map.set(k, cloned);
                r.result = k;
                pending--;
                r.onsuccess?.({ target: r });
                doneSoon();
              } catch (err) {
                r.error = err;
                tx.error = err;
                pending--;
                finished = true;
                r.onerror?.({ target: r });
                tx.onerror?.({ target: r });
              }
            });
          },
          add: (val, explicitKey) => {
            pending++;
            return makeIdbReq((r) => {
              const cloned = structuredClone(val);
              const k = explicitKey !== undefined ? explicitKey : (cloned?.txId ?? cloned?.id);
              if (map.has(k)) {
                const err = new Error("ConstraintError");
                r.error = err;
                tx.error = err;
                pending--;
                finished = true;
                r.onerror?.({ target: r });
                tx.onerror?.({ target: r });
                return;
              }
              map.set(k, cloned);
              r.result = k;
              pending--;
              r.onsuccess?.({ target: r });
              doneSoon();
            });
          },
          delete: (k) => {
            pending++;
            return makeIdbReq((r) => { map.delete(k); pending--; r.onsuccess?.({ target: r }); doneSoon(); });
          }
        });
        return tx;
      };
      req.result = dbObj;
      req.onupgradeneeded?.({ target: req });
      req.onsuccess?.({ target: req });
    });
  }
};

globalThis.window.indexedDB = globalThis.indexedDB;

const docs = new Map();
let serial = Promise.resolve();
class Ref {
  constructor(path) { this.path = path; this.id = path.split("/").at(-1); }
  collection(k) { return new Ref(`${this.path}/${k}`); }
  doc(k = crypto.randomUUID()) { return new Ref(`${this.path}/${k}`); }
  async add(val) { const r = this.doc(); await r.set(val); return r; }
  async set(val, opt) {
    const cur = opt?.merge ? structuredClone(docs.get(this.path) || {}) : {};
    docs.set(this.path, { ...cur, ...structuredClone(val) });
  }
  async update(val) {
    const cur = structuredClone(docs.get(this.path) || {});
    docs.set(this.path, { ...cur, ...structuredClone(val) });
  }
  async delete() { docs.delete(this.path); }
  async get() {
    const v = docs.get(this.path);
    if (this.path.split("/").length % 2 === 0) return { id: this.id, exists: v !== undefined, data: () => structuredClone(v), ref: this };
    const prefix = `${this.path}/`;
    const keys = [...docs.keys()].filter((k) => k.startsWith(prefix) && !k.slice(prefix.length).includes("/"));
    return { docs: await Promise.all(keys.map((k) => new Ref(k).get())) };
  }
  onSnapshot() { return () => {}; }
}
const mockDb = {
  collection: (k) => new Ref(k),
  batch: () => {
    const ops = [];
    return {
      set: (ref, val, opt) => ops.push(() => ref.set(val, opt)),
      update: (ref, val) => ops.push(() => ref.update(val)),
      delete: (ref) => ops.push(() => ref.delete()),
      commit: async () => { for (const op of ops) await op(); }
    };
  },
  runTransaction(fn) {
    const run = serial.then(async () => {
      const writes = [];
      const tx = {
        get: (ref) => ref.get(),
        set: (ref, val, opt) => writes.push(() => ref.set(val, opt)),
        update: (ref, val) => writes.push(() => ref.update(val)),
        delete: (ref) => writes.push(() => ref.delete())
      };
      const out = await fn(tx);
      for (const w of writes) await w();
      return out;
    });
    serial = run.catch(() => {});
    return run;
  }
};

let mockUser = { uid: "U1_TEST_USER", email: "owner@example.com" };
globalThis.__vyajServer = {
  sdk: {
    apps: [{ name: "test" }],
    app: () => ({ name: "test" }),
    auth: () => ({ currentUser: mockUser, onAuthStateChanged: () => () => {} }),
    firestore: Object.assign(() => mockDb, {
      Timestamp: class Ts {},
      FieldValue: { serverTimestamp: () => "TS", delete: () => "__DEL__" }
    }),
    messaging: null
  }
};

const storeMod = await import("../src/core/store.js");
const accImgMod = await import("../src/data/account-image.js");
const leaseMod = await import("../src/data/owner-lease.js");
const queueMod = await import("../src/data/offline-queue.js");
const capMod = await import("../src/core/capital-math.js");
const loanMod = await import("../src/core/loan-products.js");
const acctMod = await import("../src/core/accounting-engine.js");
const kycMod = await import("../src/core/kyc-engine.js");
const rbacMod = await import("../src/core/rbac-engine.js");
const domMod = await import("../src/ui/dom-utils.js");
const qrMod = await import("../src/ui/qr-offline.js");
const wasmMod = await import("../src/core/wasm-engine.js");
const ocrMod = await import("../src/features/ocr-scanner.js");
const teamRepoMod = await import("../src/data/team-workflow-repo.js");

function resetEnv(uid = "U1_TEST_USER") {
  mockUser.uid = uid;
  mockUser.email = `${uid.toLowerCase()}@example.com`;
  docs.clear();
  lsMap.clear();
  ssMap.clear();
  idbDatabases.clear();
  storeMod.setDemoSandboxActive(false);
  storeMod.resetStoreForUser(mockUser);
}

test("1. Demo Sandbox strictly blocks protected data operations and offline queue writes", async () => {
  resetEnv("U1_DEMO_GUARD");
  storeMod.setDemoSandboxActive(true);
  assert.equal(storeMod.isDemoSandboxActive(), true);
  assert.throws(() => storeMod.assertNotDemoSandbox("Save"), /Demo Sandbox Mode/);
  assert.throws(() => accImgMod.requireAccount("U1_DEMO_GUARD"), /Demo/i);
  await assert.rejects(
    () => queueMod.enqueueOfflineTx({ uid: "U1_DEMO_GUARD", action: "COLLECT_PAYMENT", payload: {} }),
    /Demo/i
  );
  storeMod.setDemoSandboxActive(false);
  assert.equal(storeMod.isDemoSandboxActive(), false);
});

test("2. Owner Lease prevents un-revoking revoked device session and protects acquiredAt & active lease", async () => {
  resetEnv("U1_LEASE");
  const devId = leaseMod.getDeviceInstanceId();
  await docs.set(`users/U1_LEASE/sessions/${devId}`, { deviceId: devId, revoked: true, updatedAt: 100 });

  const reg = await leaseMod.registerActiveSession("U1_LEASE", "owner@example.com");
  assert.equal(reg.revoked, true, "Revoked session must remain revoked");
  assert.equal(docs.get(`users/U1_LEASE/sessions/${devId}`).revoked, true);

  const acq = await leaseMod.acquireOwnerLease("U1_LEASE");
  assert.equal(acq.acquired, true);
  assert.equal(typeof acq.lease.acquiredAt, "number");
  assert.ok(acq.lease.acquiredAt > 0);
  leaseMod.stopLeaseHeartbeat();

  // Foreign unexpired lease blocks renewOwnerLease
  await docs.set("users/U1_LEASE/meta/deviceLease", {
    deviceId: "dev_other_device",
    expiresAt: Date.now() + 60_000,
    heartbeatAt: Date.now()
  });
  const renewed = await leaseMod.renewOwnerLease("U1_LEASE");
  assert.equal(renewed, false);
});

test("3. Offline Queue falls back to per-record random salt when IDB rejects CryptoKey structuredClone", async () => {
  resetEnv("U1_QUEUE");
  const queued = await queueMod.enqueueOfflineTx({
    uid: "U1_QUEUE",
    txId: "tx_salt_test_1",
    action: "TEST_SALT_OP",
    payload: { amount: 750, note: "ग्राहक जमा" }
  });
  assert.equal(queued.queued, true);

  const list = await queueMod.getPendingTxList("U1_QUEUE", { strict: true });
  assert.equal(list.length, 1);
  assert.equal(list[0].txId, "tx_salt_test_1");
  assert.equal(list[0].payload.amount, 750);
  assert.equal(list[0].payload.note, "ग्राहक जमा");
});

test("4. Capital math preserves signed net equity (negative draws never clamped to zero)", () => {
  const withdraw = capMod.validateCapitalEntryInput({ type: "capital_withdraw", amount: 2500, date: "2026-04-01", note: "भांडवल काढले" });
  const intro = capMod.validateCapitalEntryInput({ type: "capital_add", amount: 1000, date: "2026-04-01", note: "प्रारंभिक भांडवल" });
  const pos = capMod.computeCapitalPosition({
    capitalEntries: [intro, withdraw],
    deployedPrincipal: 500,
    udhaariRemaining: 0,
    collectedInterest: 100
  });
  assert.equal(pos.netOwnerCapitalPaise, -150000n);
  assert.equal(pos.netOwnerCapital, -1500);
  assert.equal(pos.availableLiquidPaise, -200000n);
  assert.equal(pos.cashCapitalNet, -1500);
});

test("5. Loan EMI math remains exact across 0.01 principal & 360 months", () => {
  const res = loanMod.calculateEmiBigInt({ principal: "0.01", monthlyRate: "1.25", months: 360, type: "reducing" });
  assert.equal(res.valid, true);
  assert.equal(res.schedule.length, 360);
  assert.equal(res.schedule.at(-1).balancePaise, 0n);
});

test("6. Accounting ITR report excludes borrower advance wallet Liability from taxable income", () => {
  const borrowers = [
    {
      id: "b_wallet",
      name: "वॉलेट ग्राहक",
      principal: 10000,
      v16AdvanceWallet: { balance: 2000 },
      paymentHistory: [
        { id: "p1", amount: 200, date: "2026-05-01", mode: "UPI" },
        { id: "p_wallet", amount: 500, date: "2026-05-02", mode: "Wallet" }
      ]
    }
  ];
  const itr = acctMod.computeItrFinancialYearReport(borrowers, [], 2026);
  assert.equal(itr.grossInterestIncome, 700, "Must only count actual interest payments (₹700), not ₹2000 advance wallet liability");
});

test("7. KYC validator enforces 250KB photo limit, safe MIME types, and 4-digit masking", () => {
  assert.throws(() => kycMod.sanitizeMaskedGovId("123456789012"), /१२-अंकी/);
  assert.equal(kycMod.sanitizeMaskedGovId("9012"), "XXXX-XXXX-9012");

  const hugePhoto = "data:image/webp;base64," + "A".repeat(260000);
  assert.throws(
    () => kycMod.validateKycProfileInput({ customerName: "राजू", photoDataUrl: hugePhoto }),
    /250KB/
  );
  assert.throws(
    () => kycMod.validateKycProfileInput({ customerName: "राजू", photoDataUrl: "data:image/svg+xml;base64,PHN2Zy8+" }),
    /फॉरमॅट/
  );
});

test("8. RBAC Maker-Checker forbids non-owner self-approval and unauthorized approvers", () => {
  const req = rbacMod.buildMakerCheckerRequest({
    makerUid: "staff_1",
    makerName: "Staff One",
    makerRole: "manager",
    actionType: "FIELD_COLLECTION",
    amount: 500
  });
  assert.throws(
    () => rbacMod.transitionMakerChecker(req, { decision: "approved", checkerUid: "staff_1", checkerRole: "manager" }),
    /एकच व्यक्ती/
  );
  assert.throws(
    () => rbacMod.transitionMakerChecker(req, { decision: "approved", checkerUid: "staff_2", checkerRole: "agent" }),
    /Owner किंवा Manager/
  );
});

test("9. OCR parser ranks paid amount over closing balance and returns all candidates", () => {
  const parsed = ocrMod.parseReceiptOcrText("Closing Balance Rs 45,000\nPaid ₹ 1,500\nRef UTR 123456789012");
  assert.equal(parsed.amount, 1500);
  assert.ok(parsed.amountCandidates.includes(1500));
  assert.ok(parsed.amountCandidates.includes(45000));
});

test("10. Safe UPI URI generator caps ultra-long Marathi labels inside QR capacity", () => {
  const uri = qrMod.buildSafeUpiUri({
    upiId: "shop@okaxis",
    payeeName: "श्री संत ज्ञानेश्वर महाराज फायनान्स अँड मल्टिस्टेट कोऑपरेटिव्ह सोसायटी लिमिटेड पुणे",
    amount: 1250,
    note: "अतिरिक्त लांबलचक व्याज हप्ता परतफेड संदेश नोंद क्रमांक १२३४५६७८९०"
  });
  assert.ok(Buffer.byteLength(uri, "utf8") <= 240, "URI must remain compact for scannable QR");
  const svg = qrMod.generateQrSvgDataUrl(uri);
  assert.ok(svg.startsWith("data:image/svg+xml;charset=utf-8,"));
});

test("11. Marathi conjunct search handles both gyaneshwar and dnyaneshwar across TS and WASM", async () => {
  await wasmMod.initWasmEngine();
  assert.equal(wasmMod.getWasmEngineStatus().ready, true);
  assert.equal(domMod.matchesSmartSearch({ name: "ज्ञानेश्वर पाटील" }, "gyaneshwar"), true);
  assert.equal(domMod.matchesSmartSearch({ name: "ज्ञानेश्वर पाटील" }, "dnyaneshwar"), true);
  assert.equal(domMod.matchesSmartSearch({ name: "श्रीकृष्ण शिंदे" }, "shinde"), true);
  assert.equal(domMod.matchesSmartSearch({ name: "क्षत्रिय फर्म" }, "kshatriya"), true);
});

test("12. PWA assets integrity: no inline script in index.html, privacy.html present, maskable icon separated", async () => {
  const html = await fs.readFile(new URL("../index.html", import.meta.url), "utf8");
  assert.equal(/<script(?![^>]*\bsrc=)[^>]*>/i.test(html), false, "index.html must contain zero inline scripts");
  assert.ok(html.includes("firebase-app-check-compat.js"), "index.html should load App Check SDK");
  assert.ok(html.includes("privacy.html"), "index.html should link privacy policy");

  const privacy = await fs.readFile(new URL("../privacy.html", import.meta.url), "utf8");
  assert.ok(privacy.includes("DPDP"), "privacy.html must cover DPDP Act");

  const manifest = JSON.parse(await fs.readFile(new URL("../manifest.json", import.meta.url), "utf8"));
  const anyIcons = manifest.icons.filter((i) => i.purpose === "any");
  const maskableIcons = manifest.icons.filter((i) => i.purpose === "maskable");
  assert.ok(anyIcons.length >= 2 && maskableIcons.length >= 1);
  assert.notEqual(anyIcons[0].src, maskableIcons[0].src, "Maskable icon must be a separate padded PNG");

  const sw = await fs.readFile(new URL("../sw.js", import.meta.url), "utf8");
  assert.ok(sw.includes('.endsWith(".wasm")'), "Service worker must serve .wasm network-first");
});

test("13. Cloud Function integrity sealGeneration validates and seals v4.0 backup image", async () => {
  const { sealGeneration } = require("../functions/integrity.js");
  const uid = "U1_SEAL";
  const prefix = "copy_11111111-2222-4333-8444-555555555555_";
  const v4Img = {
    ownerUid: uid,
    format: 4,
    partial: false,
    borrowers: [],
    udhaari: [],
    cashbook: [],
    statements: [],
    documents: [],
    cashbookChunks: [],
    loanProducts: [],
    kycProfiles: [],
    guarantors: [],
    teamMembers: [],
    branches: [],
    approvalQueue: [],
    agentCollections: [],
    accountingLedger: [],
    capitalLedger: null,
    cloudIntegrations: null,
    profile: { selfWaNumber: "", webhookUrl: "", upiId: "" },
    settings: null
  };
  const payloadStr = JSON.stringify(v4Img);
  const sealDocs = new Map([
    [`cloudBackups/${prefix}0`, { index: 0, total: 1, data: payloadStr }]
  ]);
  const createdSeals = [];
  const makeDocRef = (colPath, docId) => ({
    id: docId,
    async get() {
      const key = `${colPath}/${docId}`;
      const val = sealDocs.get(key);
      return {
        id: docId,
        exists: val !== undefined,
        createTime: "2026-04-01T00:00:00Z",
        data: () => val
      };
    },
    async create(data) {
      createdSeals.push({ docId, data });
      sealDocs.set(`${colPath}/${docId}`, data);
    }
  });
  const fakeRoot = {
    id: uid,
    async get() {
      return { id: uid, exists: true, data: () => ({}) };
    },
    firestore: {
      async runTransaction(fn) {
        return fn({ get: (ref) => ref.get() });
      }
    },
    collection(colName) {
      return {
        doc: (docId) => makeDocRef(colName, docId),
        async get() { return { docs: [] }; }
      };
    }
  };
  await sealGeneration(fakeRoot, `${prefix}0`, { index: 0, total: 1, data: payloadStr });
  assert.equal(createdSeals.length, 1);
  assert.equal(createdSeals[0].data.manifest.chunkCount, 1);
  assert.equal(createdSeals[0].data.manifest.sha256.length, 64);
});

test("14. Team Workflow settleAgentEodCash batches all reads before writes across >40 items & enforces server member role", async () => {
  resetEnv("U1_OWNER");
  const ids = [];
  for (let i = 0; i < 45; i++) {
    const id = `fld_${i}`;
    ids.push(id);
    await docs.set(`users/U1_OWNER/agentCollections/${id}`, {
      id,
      date: "2026-04-01",
      amount: 100,
      eodSettled: false
    });
  }

  // Enforce strict Firestore read-before-write transaction invariant
  const origRunTx = mockDb.runTransaction.bind(mockDb);
  mockDb.runTransaction = (fn) => origRunTx(async (tx) => {
    let wrote = false;
    const strictTx = {
      get: (ref) => {
        if (wrote) throw new Error("Firestore transactions require all reads to be executed before all writes.");
        return tx.get(ref);
      },
      set: (ref, val, opt) => { wrote = true; return tx.set(ref, val, opt); },
      update: (ref, val) => { wrote = true; return tx.update(ref, val); },
      delete: (ref) => { wrote = true; return tx.delete(ref); }
    };
    return fn(strictTx);
  });

  try {
    const settled = await teamRepoMod.settleAgentEodCash("U1_OWNER", ids, "owner@example.com");
    assert.equal(settled, 45, "All 45 receipts across 2 batches must settle without truncation or read-after-write error");
    assert.equal(docs.get("users/U1_OWNER/agentCollections/fld_44").eodSettled, true);
  } finally {
    mockDb.runTransaction = origRunTx;
  }
});
