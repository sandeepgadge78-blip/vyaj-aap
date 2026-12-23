import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { readFileSync } from "node:fs";
import { test, before, after, beforeEach } from "node:test";
import { initializeTestEnvironment, assertSucceeds } from "@firebase/rules-unit-testing";
import firebaseCompat from "firebase/compat/app";
import "firebase/compat/firestore";
import { doc, setDoc, deleteDoc } from "firebase/firestore";

const projectId = "demo-vyaj-spark-rules";
if (!["127.0.0.1:8788", "localhost:8788"].includes(process.env.FIRESTORE_EMULATOR_HOST)) {
  throw new Error("Refusing to run without local Firestore emulator");
}

// =========================================================================
// Minimal Browser Shims + Native Compat Rules-Testing Adapter (Spark Mode)
// =========================================================================
const lsMap = new Map();
globalThis.localStorage = {
  getItem: (k) => (lsMap.has(k) ? lsMap.get(k) : null),
  setItem: (k, v) => lsMap.set(k, String(v)),
  removeItem: (k) => lsMap.delete(k),
  clear: () => lsMap.clear(),
  key: (i) => [...lsMap.keys()][i] ?? null,
  get length() { return lsMap.size; }
};
if (!globalThis.crypto) {
  Object.defineProperty(globalThis, "crypto", { value: webcrypto, configurable: true });
}
try {
  Object.defineProperty(globalThis, "navigator", { value: { onLine: true }, configurable: true });
} catch (_) {
  try { Object.defineProperty(globalThis.navigator, "onLine", { value: true, configurable: true }); } catch (_2) {}
}

const idbStores = new Map();
function createIdbReq(fn) {
  const req = { result: undefined, error: null, onsuccess: null, onerror: null, onupgradeneeded: null };
  queueMicrotask(() => {
    try { fn(req); } catch (err) { req.error = err; req.onerror?.({ target: req }); }
  });
  return req;
}
const idbShim = {
  open(name) {
    return createIdbReq((req) => {
      if (!idbStores.has(name)) {
        const stores = new Map();
        const dbObj = {
          objectStoreNames: { contains: (s) => stores.has(s) },
          createObjectStore: (s, opts = {}) => {
            const rows = new Map();
            stores.set(s, { keyPath: opts.keyPath || "id", rows });
            return { createIndex() {} };
          },
          transaction: () => {
            const tx = { oncomplete: null, onerror: null, onabort: null };
            const finish = () => queueMicrotask(() => tx.oncomplete?.({ target: tx }));
            tx.objectStore = (s) => {
              const st = stores.get(s);
              return {
                get: (k) => createIdbReq((r) => { r.result = st.rows.get(k); r.onsuccess?.({ target: r }); finish(); }),
                getAll: () => createIdbReq((r) => { r.result = [...st.rows.values()]; r.onsuccess?.({ target: r }); finish(); }),
                put: (val) => createIdbReq((r) => {
                  const k = val?.[st.keyPath];
                  st.rows.set(k, structuredClone(val));
                  r.result = k;
                  r.onsuccess?.({ target: r });
                  finish();
                }),
                delete: (k) => createIdbReq((r) => { st.rows.delete(k); r.onsuccess?.({ target: r }); finish(); }),
                clear: () => createIdbReq((r) => { st.rows.clear(); r.onsuccess?.({ target: r }); finish(); })
              };
            };
            return tx;
          }
        };
        idbStores.set(name, dbObj);
        req.result = dbObj;
        req.onupgradeneeded?.({ target: req });
      } else {
        req.result = idbStores.get(name);
      }
      req.onsuccess?.({ target: req });
    });
  }
};
globalThis.indexedDB = idbShim;

const uid = "owner";
let env, ownDb;
let store, ledger, borrowersRepo, udhaariRepo, receiptBook, monthControl, backupVault, firebaseMod, trustedMod;

before(async () => {
  env = await initializeTestEnvironment({
    projectId,
    firestore: {
      host: "127.0.0.1",
      port: 8788,
      rules: readFileSync(new URL("../firestore.rules", import.meta.url), "utf8")
    }
  });
  ownDb = env.authenticatedContext(uid).firestore();
  const fb = firebaseCompat.default || firebaseCompat;
  const firestoreFn = () => ownDb;
  firestoreFn.Timestamp = fb.firestore.Timestamp;
  firestoreFn.FieldValue = fb.firestore.FieldValue;

  globalThis.window = {
    indexedDB: idbShim,
    firebase: {
      apps: [{ options: { projectId } }],
      app: () => ({ options: { projectId } }),
      initializeApp: () => ({ options: { projectId } }),
      auth: () => ({ currentUser: { uid, email: `${uid}@spark.test` } }),
      firestore: firestoreFn
    },
    __vyajClientDirectOnly: true
  };

  [firebaseMod, store, ledger, borrowersRepo, udhaariRepo, receiptBook, monthControl, backupVault, trustedMod] = await Promise.all([
    import("../src/core/firebase.js"),
    import("../src/core/store.js"),
    import("../src/core/ledger-v16.js"),
    import("../src/data/borrowers-repo.js"),
    import("../src/data/udhaari-repo.js"),
    import("../src/data/receipt-book.js"),
    import("../src/data/month-control.js"),
    import("../src/data/backup-vault.js"),
    import("../src/data/trusted.js")
  ]);
});

after(async () => {
  if (env) await env.cleanup();
});

beforeEach(async () => {
  await env.clearFirestore();
  lsMap.clear();
  trustedMod.resetTrustedModeCache();
  store.resetStoreForUser(uid);
  store.setState({ user: { uid, email: `${uid}@spark.test` }, activeYm: ledger.getIstCurrentYm() });
});

function shiftMonth(ym, delta) {
  let out = ym;
  const fn = delta >= 0 ? ledger.nextYm : ledger.prevYm;
  for (let i = 0; i < Math.abs(delta); i++) out = fn(out);
  return out;
}

test("Spark mode works strictly client-direct without Cloud Functions", async () => {
  assert.equal(await trustedMod.isServerManagedAccount(uid), false);
});

test("Spark Rules E2E: addBorrower, metadata edits on fresh & closed-month accounts, principal 50k->45k, and 7-month softDelete", async () => {
  const curYm = ledger.getIstCurrentYm();
  const start6Ago = shiftMonth(curYm, -6);

  const id = await borrowersRepo.addBorrower(uid, {
    name: "रमेश पाटील",
    mobile: "9876543210",
    principal: 50000,
    rate: 10,
    startYm: start6Ago,
    loanDate: `${start6Ago}-05`
  }, "owner@spark.test");
  assert.ok(id);

  // Close start6Ago so historical ledger is locked while metadata edits still work!
  await monthControl.closeMonth(uid, start6Ago);

  const fetchB = async (bid = id) => ({ ...(await firebaseMod.getUserPaths(uid).borrowerDoc(bid).get()).data(), id: bid });

  // Pure metadata edit (on account with closed startYm and zero touchedYms)
  await assertSucceeds(borrowersRepo.updateBorrower(uid, await fetchB(), {
    name: "रमेश ए. पाटील",
    note: "कॉल अपूर्ण",
    mobile: "9876500000",
    principal: 50000,
    rate: 10,
    interestType: "reducing",
    ratePeriod: "monthly",
    fixedMonthlyInterest: 0,
    startYm: start6Ago,
    loanDate: `${start6Ago}-05`,
    interestDay: 0,
    lateFeePerDay: 0
  }, { userEmail: "owner@spark.test" }));
  let live = await fetchB();
  assert.equal(live.name, "रमेश ए. पाटील");
  assert.equal(live.versionHistory.length, 1);

  // Transactional principal edit 50,000 -> 45,000 in current open month
  store.setState({ activeYm: curYm });
  await assertSucceeds(borrowersRepo.updateBorrower(uid, live, {
    principal: 45000
  }, { userEmail: "owner@spark.test" }));
  live = await fetchB();
  assert.equal(live.principal, 45000);
  assert.equal(live.originalPrincipal, 50000);
  assert.equal(ledger.computeBorrowerLedger(live, curYm).monthlyInterest, 4500);

  // Soft-delete open borrower spanning > 5 open months (shift(-5)..curYm = 6 open months)
  const open6Start = shiftMonth(curYm, -5);
  const idOpen = await borrowersRepo.addBorrower(uid, {
    name: "सुरेश काळे",
    principal: 10000,
    rate: 2,
    startYm: open6Start,
    loanDate: `${open6Start}-10`
  });
  const unclosedSnap = { ...(await firebaseMod.getUserPaths(uid).borrowerDoc(idOpen).get()).data(), id: idOpen };
  await assertSucceeds(borrowersRepo.softDeleteBorrower(uid, unclosedSnap, "owner@spark.test"));
  assert.equal((await fetchB(idOpen)).isDeleted, true);

  // Soft-delete on account touching closed start6Ago should stay blocked!
  await assert.rejects(async () => borrowersRepo.softDeleteBorrower(uid, await fetchB(id), "owner@spark.test"));
});

test("Spark Rules E2E: legacy borrower without originalPrincipal allows addExtraPrincipal, reducePrincipal & historical terms", async () => {
  const curYm = ledger.getIstCurrentYm();
  const prev1 = shiftMonth(curYm, -1);
  const legId = "legacy_no_orig";
  await env.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), `users/${uid}/borrowers/${legId}`), {
      name: "विलास देशमुख",
      principal: 20000,
      rate: 3,
      startYm: prev1,
      loanDate: `${prev1}-01`,
      accountStatus: "active",
      isDeleted: false,
      docVersion: 1,
      paymentHistory: [],
      paidMonths: {},
      partialPayments: {},
      paymentIds: {}
    });
  });

  const getLeg = async () => ({ ...(await firebaseMod.getUserPaths(uid).borrowerDoc(legId).get()).data(), id: legId });

  await assertSucceeds(borrowersRepo.addExtraPrincipal(uid, await getLeg(), 5000, "अतिरिक्त मुद्दल", "owner@spark.test"));
  let live = await getLeg();
  assert.equal(live.principal, 25000);
  assert.equal("originalPrincipal" in live, false);
  assert.equal(live.v17OpeningPrincipal, 20000);

  await assertSucceeds(borrowersRepo.reducePrincipal(uid, live, 3000, "मुद्दल परत", "owner@spark.test"));
  live = await getLeg();
  assert.equal(live.principal, 22000);

  await assertSucceeds(borrowersRepo.saveHistoricalTerms(uid, live, {
    effectiveYm: curYm,
    rate: 2.5,
    interestType: "reducing",
    principal: 22000
  }, curYm, "owner@spark.test"));
  live = await getLeg();
  assert.equal(live.rate, 2.5);
});

test("Spark Rules E2E: payment collection, advance wallet credit/apply, resetMonthPayment & closeAccount", async () => {
  const curYm = ledger.getIstCurrentYm();
  const id = await borrowersRepo.addBorrower(uid, {
    name: "महेश जोशी",
    principal: 10000,
    rate: 5,
    startYm: curYm,
    loanDate: `${curYm}-01`
  });
  const getB = async () => ({ ...(await firebaseMod.getUserPaths(uid).borrowerDoc(id).get()).data(), id });

  await assertSucceeds(borrowersRepo.collectMonthlyPayment(uid, await getB(), {
    ym: curYm, amount: 300, mode: "Cash", txId: "pay_spark_1", userEmail: "owner@spark.test"
  }));
  let live = await getB();
  assert.equal(live.partialPayments[curYm], 300);

  await assertSucceeds(borrowersRepo.creditAdvanceWallet(uid, live, 400, curYm, "वॉलेट जमा", "owner@spark.test"));
  live = await getB();
  assert.equal(live.v16AdvanceWallet.balance, 400);

  await assertSucceeds(borrowersRepo.applyAdvanceWalletToMonth(uid, live, 200, curYm, "owner@spark.test"));
  live = await getB();
  assert.equal(live.v16AdvanceWallet.balance, 200);
  assert.equal(live.paidMonths[curYm]?.amount, 500);

  await assertSucceeds(borrowersRepo.resetMonthPayment(uid, live, curYm, "owner@spark.test", "टेस्ट रीसेट"));
  live = await getB();
  assert.equal(live.paidMonths?.[curYm], undefined);
  assert.equal(live.v16AdvanceWallet.balance, 400);

  await assertSucceeds(borrowersRepo.closeAccount(uid, live, 10000, "पूर्ण परतफेड", "owner@spark.test", {
    date: `${curYm}-02`,
    clearWallet: true
  }));
  live = await getB();
  assert.equal(live.accountStatus, "closed");
  assert.equal(live.v16AdvanceWallet.balance, 0);
});

test("Spark Rules E2E: udhaari create, topUp, return, and receipt correction on legacy paid udhaari without paidAmount", async () => {
  const curYm = ledger.getIstCurrentYm();
  const uId = await udhaariRepo.addUdhaari(uid, {
    name: "संतोष मोरे",
    amount: 2000,
    givenDate: `${curYm}-01`,
    mode: "Cash"
  }, "owner@spark.test");
  const getU = async (id = uId) => ({ ...(await firebaseMod.getUserPaths(uid).udhaariDoc(id).get()).data(), id });

  await assertSucceeds(udhaariRepo.topUpUdhaari(uid, await getU(), 500, {
    date: `${curYm}-02`, mode: "UPI", txId: "utop_1", userEmail: "owner@spark.test"
  }));
  let uLive = await getU();
  assert.equal(uLive.amount, 2500);

  await assertSucceeds(udhaariRepo.collectUdhaariReturn(uid, uLive, 1000, curYm, {
    txId: "uret_1", mode: "Cash", userEmail: "owner@spark.test"
  }));
  uLive = await getU();
  assert.equal(uLive.paidAmount, 1000);

  // Legacy status:'paid' without paidAmount field must succeed on correctReceipt!
  const legU = "legacy_paid_ud";
  await env.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), `users/${uid}/udhaari/${legU}`), {
      name: "जुनी उधारी",
      amount: 1000,
      status: "paid",
      givenYm: curYm,
      payments: [{ id: "legacy_row", txId: "legacy_row", amount: 1000, ym: curYm, date: `${curYm}-01`, mode: "Cash" }]
    });
  });
  const legDoc = await getU(legU);
  assert.equal(legDoc.status, "paid");
  const [legReceipt] = receiptBook.listReceipts({ borrowers: [], udhaari: [legDoc] });
  const corrRes = await receiptBook.correctReceipt(uid, legReceipt, 750, "अचूक रक्कम दुरुस्ती", "owner@spark.test");
  assert.equal(corrRes.balanceAfter, 250);
  const legAfter = await getU(legU);
  assert.equal(legAfter.paidAmount, 750);
  assert.equal(legAfter.status, "partial");
});

test("Spark Rules E2E: full multi-payment restoreFromPayload works end-to-end against firestore.rules", async () => {
  const curYm = ledger.getIstCurrentYm();
  const prev1 = shiftMonth(curYm, -1);

  const bId = await borrowersRepo.addBorrower(uid, {
    name: "अमित कुलकर्णी",
    principal: 15000,
    rate: 4,
    startYm: prev1,
    loanDate: `${prev1}-01`
  });
  const getB = async () => ({ ...(await firebaseMod.getUserPaths(uid).borrowerDoc(bId).get()).data(), id: bId });

  await borrowersRepo.collectMonthlyPayment(uid, await getB(), {
    ym: prev1, amount: 600, mode: "Cash", txId: "rst_pay_1"
  });
  await borrowersRepo.collectMonthlyPayment(uid, await getB(), {
    ym: curYm, amount: 250, mode: "UPI", txId: "rst_pay_2"
  });

  const udId = await udhaariRepo.addUdhaari(uid, {
    name: "निखिल सावंत",
    amount: 3000,
    givenDate: `${curYm}-01`
  });
  await udhaariRepo.collectUdhaariReturn(uid, { ...(await firebaseMod.getUserPaths(uid).udhaariDoc(udId).get()).data(), id: udId }, 500, curYm, { txId: "rst_ud_1" });
  await udhaariRepo.collectUdhaariReturn(uid, { ...(await firebaseMod.getUserPaths(uid).udhaariDoc(udId).get()).data(), id: udId }, 1000, curYm, { txId: "rst_ud_2" });

  // Capture portable backup payload directly from current Spark state
  const bSnap = (await firebaseMod.getUserPaths(uid).borrowerDoc(bId).get()).data();
  const uSnap = (await firebaseMod.getUserPaths(uid).udhaariDoc(udId).get()).data();
  const expectedB = ledger.computeBorrowerLedger({ ...bSnap, id: bId }, curYm);

  const backupPayload = {
    version: "v16.1",
    borrowers: [{ ...bSnap, id: bId }],
    udhaari: [{ ...uSnap, id: udId }],
    cashbook: [{ id: "cb_1", date: `${curYm}-02`, ym: curYm, type: "in", amount: 500, note: "Restore test" }],
    profile: { businessName: "श्री व्याज कॅपिटल" }
  };

  // Wipe borrower & udhaari docs cleanly under admin context, then run client-direct restoreFromPayload
  await env.withSecurityRulesDisabled(async (ctx) => {
    await deleteDoc(doc(ctx.firestore(), `users/${uid}/borrowers/${bId}`));
    await deleteDoc(doc(ctx.firestore(), `users/${uid}/udhaari/${udId}`));
    await deleteDoc(doc(ctx.firestore(), `users/${uid}/borrowers/${bId}/payments/rst_pay_1`));
    await deleteDoc(doc(ctx.firestore(), `users/${uid}/borrowers/${bId}/payments/rst_pay_2`));
  });

  const res = await backupVault.restoreFromPayload(uid, backupPayload, "owner@spark.test", () => true);
  assert.equal(res.restoredBorrowers, 1);
  assert.equal(res.restoredUdhaari, 1);
  assert.equal(res.restoredCashbook, 1);
  assert.equal(res.restoredProfile, true);

  const restoredB = (await firebaseMod.getUserPaths(uid).borrowerDoc(bId).get()).data();
  const restoredU = (await firebaseMod.getUserPaths(uid).udhaariDoc(udId).get()).data();
  assert.equal(restoredB.paymentHistory.length, 2);
  assert.equal(restoredB.paidMonths[prev1]?.amount, 600);
  assert.equal(restoredB.partialPayments[curYm], 250);
  const sub1 = await firebaseMod.getUserPaths(uid).borrowerPaymentDoc(bId, "rst_pay_1").get();
  const sub2 = await firebaseMod.getUserPaths(uid).borrowerPaymentDoc(bId, "rst_pay_2").get();
  assert.equal(sub1.exists, true);
  assert.equal(sub2.exists, true);

  const actualB = ledger.computeBorrowerLedger({ ...restoredB, id: bId }, curYm);
  assert.equal(actualB.totalCollectedTillDate, expectedB.totalCollectedTillDate);
  assert.equal(actualB.totalPayable, expectedB.totalPayable);
  assert.equal(restoredU.paidAmount, 1500);
  assert.equal(restoredU.payments.length, 2);
});

