import { guardMonths } from "./month-control.js";
// व्याज Infinity X - Borrowers Repository (BigInt वसुली + Atomic Wallet Apply + Reset Reversal + Fixed-Interest & Rate Sync + Safe Past-Due Ops) (src/data/borrowers-repo.js)

import { db, getUserPaths, FieldValue } from "../core/firebase.js";
import { getState, setState, updateUi } from "../core/store.js";
import {
  toPaise, paiseToRupees, compareYm, nextYm, fmtYmMr, getIstTodayIso, getIstCurrentYm, getIstParts,
  parseStrictDate, extractYm,
  computeMonthInterestDetails, computeBorrowerLedger, buildHistoricalTermUpdate,
  syncTermsAfterPrincipalOrEdit, evaluateCompound, buildWalletTransaction, getAdvanceWalletBalancePaise
} from "../core/ledger-v16.js";
import {
  assertNoVersionConflict, hasServerDuplicateTx, buildNextProcessedTxIds,
  validateBorrowerCreateInput, validateBorrowerPatch, validatePaymentInput,
  validatePrincipalChange, validateWalletAction, validateSettlementAmount,
  assertSafeFirestorePayload, isConflictError
} from "../core/financial-validator.js";
import {
  createTxId, isDuplicateTx, markTxProcessed, enqueueOfflineTx, registerOfflineHandler
} from "./offline-queue.js";
import { maybeAutoPostCashbook } from "./cashbook-repo.js";

function isOfflineEnv() {
  return typeof navigator !== "undefined" && navigator.onLine === false;
}

let unsubBorrowers = null;
let unsubAudit = null;

const VALID_YM_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

// =========================================================================
// १. रिअल-टाइम Firestore Subscriptions व Audit Trail
// =========================================================================
export function stopBorrowersSync() {
  if (typeof unsubBorrowers === "function") { unsubBorrowers(); unsubBorrowers = null; }
  if (typeof unsubAudit === "function") { unsubAudit(); unsubAudit = null; }
}

export function startBorrowersSync(uid) {
  stopBorrowersSync();
  const paths = getUserPaths(uid);

  unsubBorrowers = paths.borrowers.onSnapshot(
    (snap) => {
      if (getState().user?.uid !== uid) return;
      const list = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      setState({ borrowers: list });
      updateUi({ syncStatus: navigator.onLine ? "Synced" : "Offline Mode" });
    },
    (err) => {
      console.error("Borrowers Snapshot Error:", err);
      updateUi({ syncStatus: "Sync Error" });
    }
  );

  unsubAudit = paths.auditLogs.orderBy("ts", "desc").limit(60).onSnapshot(
    (snap) => {
      if (getState().user?.uid !== uid) return;
      setState({ auditLogs: snap.docs.map((d) => ({ id: d.id, ...d.data() })) });
    },
    () => {
      paths.auditLogs.limit(60).get().then((snap) => {
        if (getState().user?.uid !== uid) return;
        setState({ auditLogs: snap.docs.map((d) => ({ id: d.id, ...d.data() })) });
      }).catch(() => {});
    }
  );
}

export async function appendAuditLog(uid, action, details, userEmail = "") {
  if (!uid) return;
  try {
    const paths = getUserPaths(uid);
    const entry = {
      action,
      details,
      by: userEmail || uid,
      ts: new Date().toISOString()
    };
    if (typeof FieldValue?.serverTimestamp === "function") {
      entry.recordedAt = FieldValue.serverTimestamp();
    }
    await paths.auditLogs.add(entry);
  } catch (_) {}
}

const MONTH_MAP_KEYS = [
  "paidMonths",
  "partialPayments",
  "customPastDues",
  "customCashPaid",
  "extraOut",
  "extraIn",
  "v16InterestLocks"
];

export function computeTouchedMonths(liveDoc, patch, extraYms = []) {
  const set = new Set();
  for (const ym of extraYms || []) {
    const s = String(ym || "").slice(0, 7);
    if (VALID_YM_RE.test(s)) set.add(s);
  }
  for (const [k, v] of Object.entries(patch || {})) {
    const dm = k.match(/^(?:paidMonths|partialPayments|customPastDues|customCashPaid|extraOut|extraIn|v16InterestLocks)\.(\d{4}-\d{2})$/);
    if (dm) {
      set.add(dm[1]);
      continue;
    }
    if (MONTH_MAP_KEYS.includes(k) && v && typeof v === "object" && Object.getPrototypeOf(v) === Object.prototype) {
      const prev = liveDoc && liveDoc[k] && typeof liveDoc[k] === "object" ? liveDoc[k] : {};
      const allKeys = new Set([...Object.keys(prev), ...Object.keys(v)]);
      for (const mk of allKeys) {
        if (VALID_YM_RE.test(mk) && prev[mk] !== v[mk] && JSON.stringify(prev[mk] ?? null) !== JSON.stringify(v[mk] ?? null)) {
          set.add(mk);
        }
      }
    }
  }
  if (Array.isArray(patch?.paymentHistory)) {
    const prevLen = Array.isArray(liveDoc?.paymentHistory) ? liveDoc.paymentHistory.length : 0;
    patch.paymentHistory.forEach((p, idx) => {
      const pYm = String(p?.ym || "").slice(0, 7);
      if (!VALID_YM_RE.test(pYm)) return;
      if (idx >= prevLen || JSON.stringify(liveDoc?.paymentHistory?.[idx] ?? null) !== JSON.stringify(p)) {
        set.add(pYm);
      }
    });
  }
  if (Array.isArray(patch?.receiptCorrections)) {
    const prevLen = Array.isArray(liveDoc?.receiptCorrections) ? liveDoc.receiptCorrections.length : 0;
    patch.receiptCorrections.slice(prevLen).forEach((c) => {
      const cYm = String(c?.ym || "").slice(0, 7);
      if (VALID_YM_RE.test(cYm)) set.add(cYm);
    });
  }
  return [...set].sort();
}

export function buildPaymentSubdoc(txId, { ym, amount, mode, type = "PAYMENT", nowIso = new Date().toISOString() }) {
  const docObj = { id: txId, txId, ym, amount, mode, type, createdAt: nowIso };
  if (typeof FieldValue?.serverTimestamp === "function") {
    docObj.recordedAt = FieldValue.serverTimestamp();
  }
  return docObj;
}

// सर्व ग्राहक बदलांसाठी सुरक्षित Atomic Transaction + Conflict Check + Offline Fallback हँडलर
async function runAtomicBorrowerMutation(uid, borrower, buildMutationFn, { checkConflict = true, ym = getState().activeYm, extraYms = [], paymentTxId = "" } = {}) {
  if (!uid || !borrower?.id) throw new Error("अवैध ग्राहक ID.");
  const paths = getUserPaths(uid);
  const ref = paths.borrowerDoc(borrower.id);
  const payRef = paymentTxId ? paths.borrowerPaymentDoc(borrower.id, paymentTxId) : null;
  return db.runTransaction(async tx => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw new Error("ग्राहक खाते सापडले नाही.");
    const paySnap = payRef ? await tx.get(payRef) : null;
    if (paySnap?.exists) return { status: "duplicate", txId: paymentTxId };
    const live = { ...snap.data(), id: snap.id };
    if (checkConflict) assertNoVersionConflict(borrower, live);
    const version = Number(live.docVersion || 0);
    const out = buildMutationFn(live, { isOffline: false, serverVersion: version });
    if (!out || out.skip) return out?.result;
    const touched = computeTouchedMonths(live, out.payload, [...extraYms, ...(out.touchedYms || [])]);
    const ledgerKeys = [
      "paymentHistory", "receiptCorrections", "v16Terms",
      "principal", "rate", "fixedMonthlyInterest", "fixedInterest",
      "originalPrincipal", "v17OpeningPrincipal", "startYm",
      "extraPrincipals", "principalReductions", "v16AdvanceWallet",
      "v18Compound", "accountStatus", "settlement"
    ];
    const needsTouchedYms = touched.length > 0 || ledgerKeys.some((k) => k in out.payload);
    const safeTouched = needsTouchedYms
      ? (touched.length ? touched : [ym || getIstCurrentYm()].filter((m) => VALID_YM_RE.test(String(m || ""))))
      : [];
    const payload = {
      ...out.payload,
      ...(safeTouched.length ? { touchedYms: safeTouched } : {}),
      docVersion: version + 1,
      updatedAt: out.payload.updatedAt || new Date().toISOString()
    };
    assertSafeFirestorePayload(payload);
    await guardMonths(tx, uid, [ym, ...safeTouched]);
    tx.update(ref, payload);
    if (out.paymentRecord && out.paymentRecord.id) {
      tx.set(paths.borrowerPaymentDoc(borrower.id, out.paymentRecord.id), out.paymentRecord);
    }
    return out.result;
  });
}

// =========================================================================
// २. ग्राहक जोडणे, एडिट, Version Snapshot व Delete/Restore
// =========================================================================
export function normalizeMobile(raw) {
  const digits = String(raw || "").replace(/\D/g, "");
  if (digits.length === 12 && digits.startsWith("91")) return digits.slice(2);
  if (digits.length === 11 && digits.startsWith("0")) return digits.slice(1);
  return digits.length > 10 ? digits.slice(-10) : digits;
}

export function buildVersionSnapshot(b) {
  return {
    savedAt: new Date().toISOString(),
    name: b.name || "",
    mobile: b.mobile || "",
    principal: Number(b.principal || 0),
    originalPrincipal: Number(b.originalPrincipal || b.principal || 0),
    rate: Number(b.rate || 0),
    fixedMonthlyInterest: Number(b.fixedMonthlyInterest || 0),
    interestType: b.interestType || "reducing",
    ratePeriod: b.ratePeriod || "monthly",
    interestDay: Number(b.interestDay || 0),
    guarantor: b.guarantor || "",
    extraGuarantors: b.extraGuarantors || "",
    note: b.note || ""
  };
}

export async function addBorrower(uid, input, userEmail = "") {
  validateBorrowerCreateInput(input);

  const name = String(input.name || "").trim();
  const principal = paiseToRupees(toPaise(input.principal || 0));
  const nowIso = new Date().toISOString();
  const startYm = input.startYm || getIstCurrentYm();
  const customDue = paiseToRupees(toPaise(Math.max(0, Number(input.customDue || 0))));

  const docData = {
    name,
    loanLabel: String(input.loanLabel || "").trim(),
    mobile: normalizeMobile(input.mobile),
    principal,
    originalPrincipal: principal,
    v17OpeningPrincipal: principal,
    loanDate: input.loanDate || getIstTodayIso(),
    startYm,
    rate: Number(input.rate ?? 2),
    ratePeriod: String(input.ratePeriod || "monthly").toLowerCase(),
    fixedMonthlyInterest: Number(input.fixedMonthlyInterest || 0),
    interestType: input.interestType === "flat" ? "flat" : "reducing",
    interestDay: Number(input.interestDay || 0),
    lateFeePerDay: Number(input.lateFeePerDay || 0),
    guarantor: String(input.guarantor || "").trim(),
    extraGuarantors: String(input.extraGuarantors || "").trim(),
    jobType: String(input.jobType || ""),
    companyDept: String(input.companyDept || "").trim(),
    retirementDate: String(input.retirementDate || ""),
    promiseDate1: String(input.promiseDate1 || ""),
    promiseDate2: String(input.promiseDate2 || ""),
    promiseDate3: String(input.promiseDate3 || ""),
    promiseList: [],
    note: String(input.note || "").trim(),
    accountStatus: "active",
    isDeleted: false,
    isManualNew: true,
    schemaVersion: 2,
    docVersion: 1,
    processedTxIds: [],
    paymentIds: {},
    paidMonths: {},
    partialPayments: {},
    paymentHistory: [],
    extraPrincipals: [],
    principalReductions: [],
    versionHistory: [],
    followUps: [],
    customPastDues: customDue > 0 ? { [startYm]: customDue } : {},
    customCashPaid: {},
    createdAt: nowIso,
    updatedAt: nowIso
  };

  assertSafeFirestorePayload(docData);
  const paths = getUserPaths(uid);
  const safeTxId = input?._txId || createTxId("addb");

  const enqueueAdd = async () => {
    const res = await enqueueOfflineTx({
      uid,
      action: "ADD_BORROWER",
      txId: safeTxId,
      payload: { input: { ...input, _txId: safeTxId }, userEmail }
    });
    return { status: "queued_offline", txId: res.txId };
  };

  if (isOfflineEnv() && !input?._fromOfflineQueue) {
    return enqueueAdd();
  }

  const docRef = input?._offlineDocId ? paths.borrowers.doc(input._offlineDocId) : paths.borrowers.doc();
  let created = false;
  try {
    await db.runTransaction(async tx => {
      const existing = await tx.get(docRef);
      if (existing.exists) return;
      await guardMonths(tx, uid, [startYm]);
      tx.set(docRef, docData);
      created = true;
    });
  } catch (err) {
    if (!input?._fromOfflineQueue && !isConflictError(err) && (err?.code === "unavailable" || err?.code === "failed-precondition")) {
      return enqueueAdd();
    }
    throw err;
  }
  if (created) {
    await appendAuditLog(uid, "BORROWER_ADDED", `${name} (₹${principal})`, userEmail);
  }
  return docRef.id;
}

export async function updateBorrower(uid, borrower, patch, { saveVersion = true, userEmail = "" } = {}) {
  validateBorrowerPatch(borrower, patch);

  const curActiveYm = getState().activeYm || getIstCurrentYm();
  const hasFinancialChange = (
    "principal" in patch ||
    "rate" in patch ||
    "fixedMonthlyInterest" in patch ||
    "interestType" in patch ||
    "ratePeriod" in patch ||
    "startYm" in patch ||
    "originalPrincipal" in patch ||
    "v17OpeningPrincipal" in patch
  );
  const extraYms = hasFinancialChange
    ? Array.from(new Set([
        curActiveYm,
        getIstCurrentYm(),
        patch.startYm ? String(patch.startYm).slice(0, 7) : "",
        borrower?.startYm ? String(borrower.startYm).slice(0, 7) : ""
      ].filter((m) => VALID_YM_RE.test(m))))
    : [];

  await runAtomicBorrowerMutation(uid, borrower, (liveDoc) => {
    const nextPayload = { ...patch, updatedAt: new Date().toISOString() };

    // जर fixedMonthlyInterest शून्य केले तर जुने legacy fixedInterest फील्ड कायमचे काढा
    if ("fixedMonthlyInterest" in patch && Number(patch.fixedMonthlyInterest || 0) === 0) {
      nextPayload.fixedInterest = FieldValue.delete();
    }

    if (hasFinancialChange) {
      const termSync = syncTermsAfterPrincipalOrEdit(liveDoc, {
        effectiveYm: curActiveYm,
        nextPrincipal: "principal" in patch ? Number(patch.principal) : undefined,
        nextRate: "rate" in patch ? Number(patch.rate) : undefined,
        nextFixedInterest: "fixedMonthlyInterest" in patch ? Number(patch.fixedMonthlyInterest) : undefined,
        nextInterestType: "interestType" in patch ? patch.interestType : undefined,
        nextRatePeriod: "ratePeriod" in patch ? patch.ratePeriod : undefined,
        propagateTermsToFuture: false
      });
      Object.assign(nextPayload, termSync);
    }

    if (saveVersion) {
      const prevVersions = Array.isArray(liveDoc.versionHistory) ? liveDoc.versionHistory : [];
      nextPayload.versionHistory = [...prevVersions, buildVersionSnapshot(liveDoc)].slice(-8);
    }
    return { payload: nextPayload };
  }, { ym: curActiveYm, extraYms });

  await appendAuditLog(uid, "BORROWER_UPDATED", `${patch.name || borrower.name} माहिती अपडेट`, userEmail);
}

// १-क्लिक सुरक्षित सिंक: निश्चित व्याज व चालू महिन्याचा जुना लॉक साफ करून सध्याच्या मुद्दल व % दराने व्याज लागू करा
export async function syncInterestToCurrentRate(uid, borrower, activeYm, userEmail = "") {
  const effYm = String(activeYm || getState().activeYm || getIstCurrentYm()).trim().slice(0, 7);

  const info = await runAtomicBorrowerMutation(uid, borrower, (liveDoc) => {
    const curPrin = paiseToRupees(toPaise(liveDoc.principal || 0));
    const curRate = Number(liveDoc.rate || 0);
    const curType = String(liveDoc.interestType || "reducing").toLowerCase();
    const curPer = String(liveDoc.ratePeriod || "monthly").toLowerCase();

    const termSync = syncTermsAfterPrincipalOrEdit(liveDoc, {
      effectiveYm: effYm,
      nextPrincipal: curPrin,
      nextRate: curRate,
      nextFixedInterest: 0,
      nextInterestType: curType,
      nextRatePeriod: curPer,
      propagateTermsToFuture: false
    });

    return {
      payload: {
        ...termSync,
        fixedMonthlyInterest: 0,
        fixedInterest: FieldValue.delete(),
        updatedAt: new Date().toISOString()
      },
      result: { curPrin, curRate, name: liveDoc.name }
    };
  }, { ym: effYm, extraYms: Array.from(new Set([effYm, getIstCurrentYm()])) });

  await appendAuditLog(
    uid,
    "INTEREST_SYNCED_TO_RATE",
    `${info?.name || borrower.name} (${effYm}) ₹${info?.curPrin} @ ${info?.curRate}% लागू`,
    userEmail
  );
  return info;
}

export async function softDeleteBorrower(uid, borrower, userEmail = "") {
  await runAtomicBorrowerMutation(uid, borrower, (liveDoc) => {
    const touched = Array.from(new Set([
      liveDoc.startYm,
      ...(Array.isArray(liveDoc.paymentHistory) ? liveDoc.paymentHistory.map((p) => p?.ym) : []),
      ...Object.keys(liveDoc.paidMonths || {}),
      ...Object.keys(liveDoc.partialPayments || {}),
      ...Object.keys(liveDoc.customCashPaid || {})
    ].map((m) => String(m || "").slice(0, 7)).filter((m) => VALID_YM_RE.test(m))));
    return {
      payload: { isDeleted: true, deletedAt: new Date().toISOString(), updatedAt: new Date().toISOString() },
      touchedYms: touched
    };
  }, { extraYms: [getIstCurrentYm()] });
  await appendAuditLog(uid, "BORROWER_SOFT_DELETE", `${borrower.name} Recycle Bin मध्ये`, userEmail);
}

export async function restoreBorrower(uid, borrower, userEmail = "") {
  await runAtomicBorrowerMutation(uid, borrower, () => ({
    payload: { isDeleted: false, deletedAt: FieldValue.delete(), updatedAt: new Date().toISOString() }
  }), { checkConflict: false });
  await appendAuditLog(uid, "BORROWER_RESTORED", `${borrower.name} Restore केले`, userEmail);
}

export async function permanentDeleteBorrower(uid, borrower, userEmail = "") {
  const paths = getUserPaths(uid);
  const ref = paths.borrowerDoc(borrower.id);
  const [attachments, paymentDocs] = await Promise.all([
    paths.borrowerDocs(borrower.id).get({ source: "server" }),
    paths.borrowerPayments(borrower.id).get({ source: "server" })
  ]);
  await db.runTransaction(async tx => {
    const live = (await tx.get(ref)).data();
    if (!live) return;
    if (!live.isDeleted) throw new Error("आधी खाते Recycle Bin मध्ये हलवा.");
    await guardMonths(tx, uid, [live.startYm, ...(live.paymentHistory || []).map(p => p.ym)].filter((m) => VALID_YM_RE.test(String(m || ""))));
    attachments.docs.forEach(d => tx.delete(d.ref));
    paymentDocs.docs.forEach(d => tx.delete(d.ref));
    tx.delete(ref);
  });
  await appendAuditLog(uid, "BORROWER_PERM_DELETE", `${borrower.name} कायमचे डिलीट`, userEmail);
}

export async function closeAccount(uid, borrower, settlementAmount, note = "", userEmail = "", {
  date = getIstTodayIso(),
  clearWallet = false,
  txId = ""
} = {}) {
  const safeSettle = validateSettlementAmount(settlementAmount);
  const parsedDate = parseStrictDate(String(date || getIstTodayIso()).trim());
  if (!parsedDate.valid) throw new Error(parsedDate.error || "खाते बंद करण्याची तारीख अवैध आहे.");
  const settleDate = parsedDate.iso;
  const settleYm = settleDate.slice(0, 7);
  const nowIso = new Date().toISOString();

  await runAtomicBorrowerMutation(uid, borrower, (liveDoc) => {
    if (liveDoc.isDeleted) throw new Error("हे खाते Recycle Bin मध्ये आहे.");
    if (liveDoc.accountStatus === "closed") throw new Error("हे खाते आधीच बंद झाले आहे.");
    const walletBalP = getAdvanceWalletBalancePaise(liveDoc);
    const payload = {
      accountStatus: "closed",
      settlement: {
        amount: safeSettle,
        date: settleDate,
        note: String(note || "").trim(),
        closedAt: nowIso,
        ...(clearWallet && walletBalP > 0n ? { walletDeducted: paiseToRupees(walletBalP) } : {}),
        ...(txId ? { txId } : {})
      },
      updatedAt: nowIso
    };
    if (clearWallet && walletBalP > 0n) {
      const wRes = buildWalletTransaction(
        liveDoc,
        "apply",
        paiseToRupees(walletBalP),
        settleYm,
        "खाते बंद सेटलमेंटमध्ये वॉलेट समायोजित"
      );
      if (!wRes.error) payload.v16AdvanceWallet = wRes.v16AdvanceWallet;
    }
    return { payload };
  }, { ym: settleYm, extraYms: Array.from(new Set([settleYm, getIstCurrentYm()])) });
  await appendAuditLog(uid, "ACCOUNT_CLOSED", `${borrower.name} खाते बंद (₹${safeSettle})`, userEmail);
}

export async function reopenAccount(uid, borrower, userEmail = "") {
  await runAtomicBorrowerMutation(uid, borrower, () => ({
    payload: { accountStatus: "active", updatedAt: new Date().toISOString() }
  }));
  await appendAuditLog(uid, "ACCOUNT_REOPENED", `${borrower.name} पुन्हा सुरू`, userEmail);
}

// =========================================================================
// ३. समान BigInt पेमेंट वाटप इंजिन (नियमित वसुली व Atomic Wallet Apply दोन्हींसाठी)
// =========================================================================
export function buildPaymentAllocationPayload(liveBorrower, {
  targetYm,
  amtPaise,
  safeMode,
  sendExtraToWallet = false,
  safeTxId,
  nowIso,
  preDebitedWallet = null
}) {
  const workingBorrower = preDebitedWallet
    ? { ...liveBorrower, v16AdvanceWallet: preDebitedWallet }
    : liveBorrower;

  const paidMonths = { ...(workingBorrower.paidMonths || {}) };
  const partialPayments = { ...(workingBorrower.partialPayments || {}) };
  const customPastDues = workingBorrower.customPastDues || {};
  const customCashPaid = { ...(workingBorrower.customCashPaid || {}) };
  const extraOut = { ...(workingBorrower.extraOut || {}) };
  const extraIn = { ...(workingBorrower.extraIn || {}) };

  const curDet = computeMonthInterestDetails(workingBorrower, targetYm);
  const mIntP = curDet.interestPaise;
  const curPaidP = paidMonths[targetYm]
    ? mIntP
    : (toPaise(partialPayments[targetYm] || 0) > mIntP ? mIntP : toPaise(partialPayments[targetYm] || 0));
  const remCurP = mIntP > curPaidP ? mIntP - curPaidP : 0n;

  const applyCurP = amtPaise < remCurP ? amtPaise : remCurP;
  let extraLeftP = amtPaise > applyCurP ? amtPaise - applyCurP : 0n;

  const serverVer = Number(liveBorrower.docVersion || 0);
  const updatePayload = {
    docVersion: serverVer + 1,
    processedTxIds: buildNextProcessedTxIds(liveBorrower, safeTxId),
    [`paymentIds.${safeTxId}`]: true,
    updatedAt: nowIso
  };
  if (preDebitedWallet) {
    updatePayload.v16AdvanceWallet = preDebitedWallet;
  }

  const newTransfers = [];

  const nextCurPaidP = curPaidP + applyCurP;
  const isNowFull = mIntP > 0n && nextCurPaidP >= mIntP;
  if (applyCurP > 0n || isNowFull) {
    if (isNowFull) {
      updatePayload[`paidMonths.${targetYm}`] = { paidAt: nowIso, amount: paiseToRupees(mIntP), mode: safeMode, txId: safeTxId };
      updatePayload[`partialPayments.${targetYm}`] = FieldValue.delete();
      paidMonths[targetYm] = { paidAt: nowIso, amount: paiseToRupees(mIntP) };
      delete partialPayments[targetYm];
    } else {
      updatePayload[`partialPayments.${targetYm}`] = paiseToRupees(nextCurPaidP);
      partialPayments[targetYm] = paiseToRupees(nextCurPaidP);
    }
  }

  if (extraLeftP > 0n && !sendExtraToWallet) {
    let remainingCashPool = 0n;
    Object.entries(customCashPaid).forEach(([k, v]) => {
      if (VALID_YM_RE.test(k) && compareYm(k, targetYm) <= 0) remainingCashPool += toPaise(v || 0);
    });
    (Array.isArray(workingBorrower?.v18Compound?.history) ? workingBorrower.v18Compound.history : []).forEach((h) => {
      const hYm = extractYm(h?.ym || h?.date);
      if (hYm && compareYm(hYm, targetYm) <= 0 && toPaise(h?.addedInterest || 0) > 0n) {
        remainingCashPool += toPaise(h.addedInterest);
      }
    });

    let netCustomP = 0n;
    Object.keys(customPastDues)
      .filter((k) => VALID_YM_RE.test(k) && compareYm(k, targetYm) <= 0 && toPaise(customPastDues[k] || 0) > 0n)
      .sort(compareYm)
      .forEach((mKey) => {
        const origP = toPaise(customPastDues[mKey] || 0);
        const cutP = origP < remainingCashPool ? origP : remainingCashPool;
        remainingCashPool -= cutP;
        netCustomP += (origP - cutP);
      });

    let cursor = extractYm(workingBorrower.startYm || workingBorrower.loanDate) || targetYm;
    let guard = 0;
    while (compareYm(cursor, targetYm) < 0 && extraLeftP > 0n && guard < 240) {
      guard++;
      const cIntP = computeMonthInterestDetails(workingBorrower, cursor).interestPaise;
      const cPaidP = paidMonths[cursor] ? cIntP : toPaise(partialPayments[cursor] || 0);
      let cRemP = cIntP > cPaidP ? cIntP - cPaidP : 0n;
      if (cRemP > 0n && remainingCashPool > 0n) {
        const poolCutP = cRemP < remainingCashPool ? cRemP : remainingCashPool;
        cRemP -= poolCutP;
        remainingCashPool -= poolCutP;
      }
      if (cRemP > 0n) {
        const cutP = extraLeftP < cRemP ? extraLeftP : cRemP;
        const nextCPaidP = cPaidP + cutP;
        if (nextCPaidP >= cIntP) {
          updatePayload[`paidMonths.${cursor}`] = { paidAt: nowIso, amount: paiseToRupees(cIntP), fromExtra: targetYm };
          updatePayload[`partialPayments.${cursor}`] = FieldValue.delete();
          paidMonths[cursor] = { paidAt: nowIso, amount: paiseToRupees(cIntP) };
          delete partialPayments[cursor];
        } else {
          updatePayload[`partialPayments.${cursor}`] = paiseToRupees(nextCPaidP);
          partialPayments[cursor] = paiseToRupees(nextCPaidP);
        }
        newTransfers.push({ fromYm: targetYm, toYm: cursor, amount: paiseToRupees(cutP), kind: "past", ts: nowIso });
        extraLeftP -= cutP;
      }
      cursor = nextYm(cursor);
    }

    if (extraLeftP > 0n && netCustomP > 0n) {
      const cutCustomP = extraLeftP < netCustomP ? extraLeftP : netCustomP;
      const nextCustomCashP = toPaise(customCashPaid[targetYm] || 0) + cutCustomP;
      updatePayload[`customCashPaid.${targetYm}`] = paiseToRupees(nextCustomCashP);
      newTransfers.push({ fromYm: targetYm, toYm: "custom", amount: paiseToRupees(cutCustomP), kind: "past_custom", ts: nowIso });
      extraLeftP -= cutCustomP;
    }
  }

  if (extraLeftP > 0n) {
    const walletRes = buildWalletTransaction(
      workingBorrower,
      "credit",
      paiseToRupees(extraLeftP),
      targetYm,
      `${fmtYmMr(targetYm)} मधून एक्स्ट्रा अ‍ॅडव्हान्स वॉलेटमध्ये जमा`
    );
    if (!walletRes.error) {
      updatePayload.v16AdvanceWallet = walletRes.v16AdvanceWallet;
      newTransfers.push({ fromYm: targetYm, toYm: "wallet", amount: paiseToRupees(extraLeftP), kind: "wallet", ts: nowIso });
      extraLeftP = 0n;
    }
  }

  if (newTransfers.length > 0) {
    const existingOut = Array.isArray(extraOut[targetYm]) ? [...extraOut[targetYm]] : [];
    updatePayload[`extraOut.${targetYm}`] = [...existingOut, ...newTransfers];

    const groupedIn = {};
    newTransfers.forEach((tr) => {
      if (tr.toYm && tr.toYm !== "custom" && tr.toYm !== "wallet") {
        if (!groupedIn[tr.toYm]) groupedIn[tr.toYm] = Array.isArray(extraIn[tr.toYm]) ? [...extraIn[tr.toYm]] : [];
        groupedIn[tr.toYm].push(tr);
      }
    });
    Object.entries(groupedIn).forEach(([tYm, arr]) => { updatePayload[`extraIn.${tYm}`] = arr; });
  }

  const amtRupees = paiseToRupees(amtPaise);
  const noteParts = newTransfers.map((tr) => {
    if (tr.kind === "past") return `एक्स्ट्रा ₹${tr.amount} → ${fmtYmMr(tr.toYm)} बाकी कपात`;
    if (tr.kind === "past_custom") return `एक्स्ट्रा ₹${tr.amount} → मागील मॅन्युअल बाकी कपात`;
    return `एक्स्ट्रा ₹${tr.amount} → स्वतंत्र अ‍ॅडव्हान्स वॉलेट`;
  });

  const payType = newTransfers.length ? "EXTRA_ADJUSTED" : (isNowFull ? "FULL_INTEREST" : "PARTIAL_INTEREST");
  updatePayload.paymentHistory = FieldValue.arrayUnion({
    id: safeTxId,
    txId: safeTxId,
    date: nowIso,
    ym: targetYm,
    mode: safeMode,
    type: payType,
    amount: amtRupees,
    note: noteParts.length ? `${targetYm} जमा ₹${amtRupees} (${noteParts.join(", ")})` : `${targetYm} ${isNowFull ? "पूर्ण जमा" : "अर्धवट जमा"} (${safeMode})`
  });
  const touchedYms = computeTouchedMonths(liveBorrower, updatePayload, [targetYm]);
  updatePayload.touchedYms = touchedYms;
  const paymentRecord = buildPaymentSubdoc(safeTxId, { ym: targetYm, amount: amtRupees, mode: safeMode, type: payType, nowIso });

  return { updatePayload, newTransfers, isNowFull, amtRupees, touchedYms, paymentRecord };
}

// =========================================================================
// ४. BigInt अचूक पेमेंट वसुली (Server Transaction + Duplicate Guard + Conflict Check + Offline Queue)
// =========================================================================
export async function collectMonthlyPayment(uid, borrower, { ym, amount, mode = "Cash", sendExtraToWallet = false, autoCashbook = false, txId, userEmail = "", _fromOfflineQueue = false, recordedAt = new Date().toISOString() }) {
  const { amtPaise, targetYm, safeMode } = validatePaymentInput(borrower, {
    ym: ym || getIstCurrentYm(),
    amount,
    mode
  });

  const safeTxId = txId || createTxId("pay");
  if (!_fromOfflineQueue && isDuplicateTx(safeTxId)) {
    return { status: "duplicate", txId: safeTxId };
  }

  const enqueueForLater = async () => {
    const res = await enqueueOfflineTx({
      uid,
      action: "COLLECT_PAYMENT",
      txId: safeTxId,
      payload: {
        recordedAt,
        borrowerId: borrower.id,
        borrowerName: borrower.name || "",
        ym: targetYm,
        amount: paiseToRupees(amtPaise),
        mode: safeMode,
        sendExtraToWallet,
        autoCashbook: Boolean(autoCashbook),
        txId: safeTxId,
        userEmail
      }
    });
    return { status: "queued_offline", txId: res.txId };
  };

  if (isOfflineEnv() && !_fromOfflineQueue) {
    return enqueueForLater();
  }

  const paths = getUserPaths(uid);
  const docRef = paths.borrowerDoc(borrower.id);
  const payRef = paths.borrowerPaymentDoc(borrower.id, safeTxId);

  let txResult;
  try {
    txResult = await db.runTransaction(async (tx) => {
      const [snap, paySnap] = await Promise.all([tx.get(docRef), tx.get(payRef)]);
      if (!snap.exists) throw new Error("हे ग्राहक खाते सापडले नाही.");
      if (paySnap.exists) return { status: "duplicate", txId: safeTxId };
      const liveBorrower = { id: snap.id, ...snap.data() };

      if (hasServerDuplicateTx(liveBorrower, safeTxId)) {
        return { status: "duplicate", txId: safeTxId };
      }

      if (liveBorrower.isDeleted || liveBorrower.accountStatus === "closed") {
        throw new Error("हे खाते बंद झाले आहे. पेमेंट सेव्ह करता येणार नाही.");
      }
      if (!_fromOfflineQueue) {
        assertNoVersionConflict(borrower, liveBorrower);
      }

      if (liveBorrower.startYm && targetYm < liveBorrower.startYm) throw new Error("कर्ज सुरू होण्यापूर्वी जमा नोंदवता येत नाही.");
      const nowIso = recordedAt;
      const { updatePayload, newTransfers, isNowFull, amtRupees, touchedYms, paymentRecord } = buildPaymentAllocationPayload(liveBorrower, {
        targetYm,
        amtPaise,
        safeMode,
        sendExtraToWallet,
        safeTxId,
        nowIso
      });

      assertSafeFirestorePayload(updatePayload);
      await guardMonths(tx, uid, touchedYms);
      tx.update(docRef, updatePayload);
      tx.set(payRef, paymentRecord);
      return { status: "committed", txId: safeTxId, transfers: newTransfers, isNowFull, amtRupees, liveName: liveBorrower.name };
    });
  } catch (err) {
    if (!_fromOfflineQueue && !isConflictError(err) && (err?.code === "unavailable" || err?.code === "failed-precondition")) {
      return enqueueForLater();
    }
    throw err;
  }

  if (txResult?.status === "duplicate") {
    markTxProcessed(safeTxId);
    return txResult;
  }

  markTxProcessed(safeTxId);
  await appendAuditLog(
    uid,
    txResult.isNowFull ? "PAYMENT_MARKED" : "PARTIAL_PAYMENT",
    `${txResult.liveName || borrower.name} (${targetYm}) ₹${txResult.amtRupees} [${safeMode}]`,
    userEmail
  );
  return { status: "committed", txId: safeTxId, transfers: txResult.transfers };
}

// =========================================================================
// ५. Reset Payment (Atomic Transaction + Passbook Reversal + Wallet balancePaise Auto-Sync)
// =========================================================================
export async function resetMonthPayment(uid, borrower, ym, userEmail = "", reason = "जमा रद्द") {
  if (!reason.trim()) throw new Error("रद्द करण्याचे कारण आवश्यक आहे.");
  const targetYm = String(ym || getIstCurrentYm()).slice(0, 7);

  const resetInfo = await runAtomicBorrowerMutation(uid, borrower, (liveDoc) => {
    const nowIso = new Date().toISOString();
    if (liveDoc.receiptCorrections?.some(c => c.ym === targetYm || liveDoc.paymentHistory?.some(p => p.ym === targetYm && (p.id || p.txId) === c.originalId)))
      throw new Error("या महिन्यात पावतीची दुरुस्ती आहे. पुढील बदल पावतीमधून करा.");
    const outList = liveDoc.extraOut && Array.isArray(liveDoc.extraOut[targetYm]) ? liveDoc.extraOut[targetYm] : [];
    const paidMonths = { ...(liveDoc.paidMonths || {}) };
    const partialPayments = { ...(liveDoc.partialPayments || {}) };
    const customCashPaid = { ...(liveDoc.customCashPaid || {}) };
    const extraIn = { ...(liveDoc.extraIn || {}) };

    const updatePayload = {
      [`paidMonths.${targetYm}`]: FieldValue.delete(),
      [`partialPayments.${targetYm}`]: FieldValue.delete(),
      updatedAt: nowIso
    };

    let walletCreditRevertP = 0n;
    if (outList.length > 0) {
      let customRevertP = 0n;
      const targetRevertMap = {};

      outList.forEach((tr) => {
        if (tr.kind === "past_custom") customRevertP += toPaise(tr.amount || 0);
        else if (tr.kind === "wallet") walletCreditRevertP += toPaise(tr.amount || 0);
        else if (tr.toYm && tr.toYm !== "wallet") {
          targetRevertMap[tr.toYm] = (targetRevertMap[tr.toYm] || 0n) + toPaise(tr.amount || 0);
        }
      });

      if (customRevertP > 0n) {
        const curCustomP = toPaise(customCashPaid[targetYm] || 0);
        const nextCustomP = curCustomP > customRevertP ? curCustomP - customRevertP : 0n;
        updatePayload[`customCashPaid.${targetYm}`] = nextCustomP > 0n ? paiseToRupees(nextCustomP) : FieldValue.delete();
      }

      Object.entries(targetRevertMap).forEach(([tYm, revP]) => {
        const mIntP = computeMonthInterestDetails(liveDoc, tYm).interestPaise;
        const curPaidP = paidMonths[tYm] ? mIntP : toPaise(partialPayments[tYm] || 0);
        const nextPaidP = curPaidP > revP ? curPaidP - revP : 0n;
        updatePayload[`paidMonths.${tYm}`] = FieldValue.delete();
        if (nextPaidP >= mIntP && mIntP > 0n) {
          updatePayload[`paidMonths.${tYm}`] = { paidAt: nowIso, amount: paiseToRupees(mIntP) };
          updatePayload[`partialPayments.${tYm}`] = FieldValue.delete();
        } else if (nextPaidP > 0n) {
          updatePayload[`partialPayments.${tYm}`] = paiseToRupees(nextPaidP);
        } else {
          updatePayload[`partialPayments.${tYm}`] = FieldValue.delete();
        }
        if (Array.isArray(extraIn[tYm])) {
          const remIn = extraIn[tYm].filter((x) => x.fromYm !== targetYm);
          updatePayload[`extraIn.${tYm}`] = remIn.length ? remIn : FieldValue.delete();
        }
      });

      updatePayload[`extraOut.${targetYm}`] = FieldValue.delete();
    }

    // टीप: extraIn[targetYm] मध्ये इतर महिन्यांतून आलेले एक्स्ट्रा हस्तांतरण असते, ते येथे पुसू नका.
    // परंतु जर हा महिना स्वतः दुसऱ्या महिन्याच्या (fromExtra) हस्तांतरणाने पूर्ण झाला असेल तर आधी तो मूळ महिना Reset करा.
    if (paidMonths[targetYm] && typeof paidMonths[targetYm] === "object" && paidMonths[targetYm].fromExtra) {
      throw new Error(`या महिन्याची बाकी (${paidMonths[targetYm].fromExtra}) मधून एक्स्ट्रा वसुलीने भरलेली आहे. कृपया आधी तो महिना Reset करा.`);
    }

    const rawHistory = Array.isArray(liveDoc.paymentHistory) ? liveDoc.paymentHistory : [];
    let reversedTotalP = 0n;
    let walletApplyRefundP = 0n;
    let historyChanged = false;

    const nextHistory = rawHistory.map((p) => {
      if (
        !p ||
        p.ym !== targetYm ||
        p.isReversed ||
        p.type === "PAST_DUE_PAID" ||
        p.type === "PAYMENT_REVERSAL"
      ) {
        return p;
      }
      const amtP = toPaise(p.amount || 0);
      if (amtP <= 0n) return p;

      historyChanged = true;
      reversedTotalP += amtP;
      if (String(p.mode || "").toLowerCase() === "advance wallet") {
        walletApplyRefundP += amtP;
      }

      return {
        ...p,
        isReversed: true,
        reversedAt: nowIso,
        reversalReason: reason.trim(),
        originalAmount: paiseToRupees(amtP),
        amount: 0,
        note: `${p.note || targetYm} [↺ Reset रद्द]`
      };
    });

    let paymentRecord = null;
    if (historyChanged && reversedTotalP > 0n) {
      const revId = createTxId("rev");
      const revRupees = paiseToRupees(reversedTotalP);
      nextHistory.push({
        id: revId,
        date: nowIso,
        ym: targetYm,
        mode: "Reversal",
        type: "PAYMENT_REVERSAL",
        amount: 0,
        reversedAmount: revRupees,
        note: `${fmtYmMr(targetYm)} जमा Reset (₹${revRupees.toLocaleString("en-IN")} रद्द)`
      });
      updatePayload.paymentHistory = nextHistory;
      updatePayload[`paymentIds.${revId}`] = true;
      updatePayload.processedTxIds = buildNextProcessedTxIds(liveDoc, revId);
      paymentRecord = buildPaymentSubdoc(revId, { ym: targetYm, amount: 0, mode: "Reversal", type: "PAYMENT_REVERSAL", nowIso });
    }

    if (walletCreditRevertP > 0n || walletApplyRefundP > 0n) {
      const prevW = liveDoc.v16AdvanceWallet && typeof liveDoc.v16AdvanceWallet === "object"
        ? liveDoc.v16AdvanceWallet
        : { balance: 0, balancePaise: "0", transactions: [] };
      const curBalP = getAdvanceWalletBalancePaise(liveDoc);
      const nextBalP = curBalP + walletApplyRefundP - walletCreditRevertP;
      if (nextBalP < 0n) {
        throw new Error("या महिन्यातून अ‍ॅडव्हान्स वॉलेटमध्ये जमा झालेली रक्कम नंतर वापरली आहे. कृपया आधी तो व्यवहार Reset करा.");
      }

      const prevTxs = Array.isArray(prevW.transactions) ? [...prevW.transactions] : [];
      if (walletCreditRevertP > 0n) {
        prevTxs.push({
          id: createTxId("wrev"),
          type: "reset_revert",
          amountPaise: walletCreditRevertP.toString(),
          amount: paiseToRupees(walletCreditRevertP),
          ym: targetYm,
          note: `${fmtYmMr(targetYm)} Reset मुळे एक्स्ट्रा वॉलेट जमा परत वजा`,
          ts: nowIso
        });
      }
      if (walletApplyRefundP > 0n) {
        prevTxs.push({
          id: createTxId("wref"),
          type: "reset_refund",
          amountPaise: walletApplyRefundP.toString(),
          amount: paiseToRupees(walletApplyRefundP),
          ym: targetYm,
          note: `${fmtYmMr(targetYm)} Reset मुळे वॉलेट रक्कम परत जमा`,
          ts: nowIso
        });
      }

      updatePayload.v16AdvanceWallet = {
        ...prevW,
        balancePaise: nextBalP.toString(),
        balance: paiseToRupees(nextBalP),
        updatedAt: nowIso,
        transactions: prevTxs.slice(-120)
      };
    }

    return {
      payload: updatePayload,
      paymentRecord,
      touchedYms: [targetYm],
      result: {
        reversedRupees: paiseToRupees(reversedTotalP),
        walletAdjusted: walletCreditRevertP > 0n || walletApplyRefundP > 0n
      }
    };
  }, { ym: targetYm, extraYms: [targetYm] });

  await appendAuditLog(
    uid,
    "PAYMENT_RESET",
    `${borrower.name} (${targetYm}) Reset${resetInfo?.reversedRupees ? ` • ₹${resetInfo.reversedRupees} रद्द` : ""}`,
    userEmail
  );
  return resetInfo;
}

// =========================================================================
// ६. सुरक्षित मागील बाकी कपात व मॅन्युअल मागील बाकी (Atomic + Conflict + Duplicate Guard)
// =========================================================================
export async function payPastDueAmount(uid, borrower, { ym, amount, mode = "Cash", txId, userEmail = "" }) {
  const { amtPaise, targetYm, safeMode } = validatePaymentInput(borrower, {
    ym: ym || getIstCurrentYm(),
    amount,
    mode
  });

  const safeTxId = txId || createTxId("past");
  if (isDuplicateTx(safeTxId)) {
    return { status: "duplicate", txId: safeTxId };
  }

  const res = await runAtomicBorrowerMutation(uid, borrower, (liveDoc) => {
    if (hasServerDuplicateTx(liveDoc, safeTxId)) {
      return { skip: true, result: { status: "duplicate", txId: safeTxId } };
    }
    if (liveDoc.accountStatus === "closed") {
      throw new Error("हे खाते बंद झाले आहे. मागील बाकी जमा करता येणार नाही.");
    }

    const liveLedger = computeBorrowerLedger(liveDoc, targetYm);
    if (liveLedger.pastDuePaise <= 0n) {
      throw new Error("या खात्याची कोणतीही मागील बाकी शिल्लक नाही.");
    }
    if (amtPaise > liveLedger.pastDuePaise) {
      throw new Error(
        `रक्कम सध्याच्या मागील बाकीपेक्षा (₹${paiseToRupees(liveLedger.pastDuePaise).toLocaleString("en-IN")}) जास्त असू शकत नाही.`
      );
    }

    const nowIso = new Date().toISOString();
    const prevCashP = toPaise(liveDoc.customCashPaid?.[targetYm] || 0);
    const nextCashRupees = paiseToRupees(prevCashP + amtPaise);
    const amtRupees = paiseToRupees(amtPaise);

    return {
      payload: {
        [`customCashPaid.${targetYm}`]: nextCashRupees,
        processedTxIds: buildNextProcessedTxIds(liveDoc, safeTxId),
        [`paymentIds.${safeTxId}`]: true,
        paymentHistory: FieldValue.arrayUnion({
          id: safeTxId,
          txId: safeTxId,
          date: nowIso,
          ym: targetYm,
          mode: safeMode,
          type: "PAST_DUE_PAID",
          amount: amtRupees,
          note: `${fmtYmMr(targetYm)} मागील बाकी जमा (${safeMode})`
        }),
        updatedAt: nowIso
      },
      paymentRecord: buildPaymentSubdoc(safeTxId, { ym: targetYm, amount: amtRupees, mode: safeMode, type: "PAST_DUE_PAID", nowIso }),
      touchedYms: [targetYm],
      result: { status: "committed", txId: safeTxId, amtRupees, liveName: liveDoc.name }
    };
  }, { ym: targetYm, extraYms: [targetYm], paymentTxId: safeTxId });

  markTxProcessed(safeTxId);
  if (res?.status === "committed") {
    await appendAuditLog(
      uid,
      "PAST_DUE_PAID",
      `${res.liveName || borrower.name} (${targetYm}) मागील बाकी ₹${res.amtRupees} [${safeMode}]`,
      userEmail
    );
  }
  return res;
}

export async function saveManualPastDue(uid, borrower, targetYm, amount, userEmail = "") {
  const safeYm = String(targetYm || "").slice(0, 7);
  if (!VALID_YM_RE.test(safeYm)) {
    throw new Error("कृपया वैध महिना (YYYY-MM) निवडा.");
  }
  const numAmt = Number(amount);
  if (!Number.isFinite(numAmt) || toPaise(numAmt) <= 0n) {
    throw new Error("कृपया शून्यापेक्षा जास्त वैध बाकी रक्कम (₹) टाका.");
  }
  const amtRupees = paiseToRupees(toPaise(numAmt));

  await runAtomicBorrowerMutation(uid, borrower, () => ({
    payload: {
      [`customPastDues.${safeYm}`]: amtRupees,
      updatedAt: new Date().toISOString()
    }
  }), { ym: safeYm, extraYms: [safeYm] });

  await appendAuditLog(uid, "MANUAL_PAST_DUE_SAVED", `${borrower.name} (${safeYm}) ₹${amtRupees}`, userEmail);
  return amtRupees;
}

export async function deleteManualPastDue(uid, borrower, targetYm, userEmail = "") {
  const safeYm = String(targetYm || "").slice(0, 7);
  if (!VALID_YM_RE.test(safeYm)) {
    throw new Error("अवैध महिना.");
  }

  await runAtomicBorrowerMutation(uid, borrower, () => ({
    payload: {
      [`customPastDues.${safeYm}`]: FieldValue.delete(),
      updatedAt: new Date().toISOString()
    }
  }), { ym: safeYm, extraYms: [safeYm] });

  await appendAuditLog(uid, "MANUAL_PAST_DUE_DELETED", `${borrower.name} (${safeYm}) बाकी काढली`, userEmail);
}

// =========================================================================
// ७. अतिरिक्त मुद्दल, मुद्दल कपात, Historical Lock, Compound, Atomic Wallet व Promises
// =========================================================================
export async function addExtraPrincipal(uid, borrower, amount, note = "अतिरिक्त मुद्दल", userEmail = "", { clearFixedInterest = false } = {}) {
  validatePrincipalChange(borrower, amount, "add");
  const curActiveYm = getState().activeYm || getIstCurrentYm();

  const addedRupees = await runAtomicBorrowerMutation(uid, borrower, (liveDoc) => {
    const { amtP, curP } = validatePrincipalChange(liveDoc, amount, "add");
    const nextP = paiseToRupees(curP + amtP);
    const addedAmt = paiseToRupees(amtP);
    const nowIso = new Date().toISOString();

    const termSync = syncTermsAfterPrincipalOrEdit(liveDoc, {
      effectiveYm: curActiveYm,
      nextPrincipal: nextP,
      principalDelta: addedAmt,
      nextFixedInterest: clearFixedInterest ? 0 : undefined
    });

    const updatePayload = {
      ...termSync,
      principal: nextP,
      extraPrincipals: FieldValue.arrayUnion({
        date: nowIso,
        amount: addedAmt,
        balanceAfter: nextP,
        note: String(note).trim()
      }),
      updatedAt: nowIso
    };

    if (clearFixedInterest) {
      updatePayload.fixedMonthlyInterest = 0;
      updatePayload.fixedInterest = FieldValue.delete();
    }

    if (liveDoc.v17OpeningPrincipal === undefined || liveDoc.v17OpeningPrincipal === null || liveDoc.v17OpeningPrincipal === "") {
      updatePayload.v17OpeningPrincipal = Number(liveDoc.originalPrincipal ?? liveDoc.principal ?? 0);
    }
    if (liveDoc.originalPrincipal === undefined || liveDoc.originalPrincipal === null || liveDoc.originalPrincipal === "") {
      updatePayload.originalPrincipal = Number(liveDoc.principal || 0);
    }

    return { payload: updatePayload, result: addedAmt };
  }, { ym: curActiveYm, extraYms: Array.from(new Set([curActiveYm, getIstCurrentYm()])) });

  await appendAuditLog(uid, "PRINCIPAL_ADDED", `${borrower.name} +₹${addedRupees}`, userEmail);
}

export async function reducePrincipal(uid, borrower, amount, note = "मुद्दल कपात", userEmail = "", { clearFixedInterest = false } = {}) {
  validatePrincipalChange(borrower, amount, "reduce");
  const curActiveYm = getState().activeYm || getIstCurrentYm();

  const reducedRupees = await runAtomicBorrowerMutation(uid, borrower, (liveDoc) => {
    const { amtP, curP } = validatePrincipalChange(liveDoc, amount, "reduce");
    const nextP = paiseToRupees(curP - amtP);
    const reducedAmt = paiseToRupees(amtP);
    const nowIso = new Date().toISOString();

    const termSync = syncTermsAfterPrincipalOrEdit(liveDoc, {
      effectiveYm: curActiveYm,
      nextPrincipal: nextP,
      principalDelta: -reducedAmt,
      nextFixedInterest: clearFixedInterest ? 0 : undefined
    });

    const updatePayload = {
      ...termSync,
      principal: nextP,
      principalReductions: FieldValue.arrayUnion({
        date: nowIso,
        amount: reducedAmt,
        balanceAfter: nextP,
        note: String(note).trim()
      }),
      updatedAt: nowIso
    };

    if (clearFixedInterest) {
      updatePayload.fixedMonthlyInterest = 0;
      updatePayload.fixedInterest = FieldValue.delete();
    }

    return { payload: updatePayload, result: reducedAmt };
  }, { ym: curActiveYm, extraYms: Array.from(new Set([curActiveYm, getIstCurrentYm()])) });

  await appendAuditLog(uid, "PRINCIPAL_REDUCED", `${borrower.name} -₹${reducedRupees}`, userEmail);
}

export async function saveHistoricalTerms(uid, borrower, newTerms, activeYm, userEmail = "") {
  validateBorrowerPatch(borrower, {
    rate: newTerms?.rate,
    principal: newTerms?.principal,
    ...(newTerms?.fixedInterest !== undefined ? { fixedMonthlyInterest: newTerms.fixedInterest } : {})
  });

  await runAtomicBorrowerMutation(uid, borrower, (liveDoc) => {
    const payload = buildHistoricalTermUpdate(liveDoc, newTerms, activeYm);
    const effYm = String(newTerms.effectiveYm || "").trim().slice(0, 7);
    if (effYm && compareYm(effYm, activeYm) <= 0) {
      payload.rate = Number(newTerms.rate);
      payload.interestType = newTerms.interestType;
      if (newTerms.principal !== undefined && Number.isFinite(Number(newTerms.principal))) {
        payload.principal = paiseToRupees(toPaise(newTerms.principal));
      }
      if (newTerms.fixedInterest !== undefined && Number.isFinite(Number(newTerms.fixedInterest))) {
        const fx = Math.max(0, Number(newTerms.fixedInterest));
        payload.fixedMonthlyInterest = fx;
        if (fx === 0) payload.fixedInterest = FieldValue.delete();
      }
    }
    return { payload };
  }, { ym: newTerms.effectiveYm || activeYm, extraYms: [newTerms.effectiveYm || activeYm] });

  await appendAuditLog(uid, "HISTORICAL_TERM_LOCKED", `${borrower.name} (${newTerms.effectiveYm})`, userEmail);
}

export async function toggleOptInCompound(uid, borrower, userEmail = "") {
  const nextEnabled = await runAtomicBorrowerMutation(uid, borrower, (liveDoc) => {
    const prev = liveDoc.v18Compound && typeof liveDoc.v18Compound === "object" ? liveDoc.v18Compound : {};
    const nextState = !prev.enabled;
    return {
      payload: {
        v18Compound: { ...prev, enabled: nextState, updatedAt: new Date().toISOString() },
        updatedAt: new Date().toISOString()
      },
      result: nextState
    };
  });

  await appendAuditLog(uid, "COMPOUND_TOGGLED", `${borrower.name} चक्रवाढ ${nextEnabled ? "ON" : "OFF"}`, userEmail);
}

export async function runOptInCompound(uid, borrower, activeYm, userEmail = "") {
  const evRes = await runAtomicBorrowerMutation(uid, borrower, (liveDoc) => {
    const ledger = computeBorrowerLedger(liveDoc, activeYm);
    const curDet = computeMonthInterestDetails(liveDoc, activeYm);
    const ev = evaluateCompound(liveDoc, activeYm, ledger.pastDuePaise);
    if (!ev.eligible) {
      throw new Error(ev.reason === "already_compounded_this_month" ? "या महिन्याचे चक्रवाढ आधीच पूर्ण झाले आहे." : "चक्रवाढसाठी थकीत बाकी नाही.");
    }

    const nowIso = new Date().toISOString();
    const todayIst = getIstTodayIso();
    const lockPayload = buildHistoricalTermUpdate(liveDoc, {
      effectiveYm: activeYm,
      principal: ev.newPrincipalRupees,
      rate: curDet.terms.rate,
      ratePeriod: curDet.terms.ratePeriod,
      interestType: curDet.terms.interestType,
      fixedInterest: paiseToRupees(curDet.fixedInterestPaise)
    }, activeYm);

    const prevComp = liveDoc.v18Compound || {};
    const prevHist = Array.isArray(prevComp.history) ? prevComp.history : [];

    return {
      payload: {
        ...lockPayload,
        principal: ev.newPrincipalRupees,
        extraPrincipals: FieldValue.arrayUnion({
          date: nowIso, amount: ev.addedInterestRupees, balanceAfter: ev.newPrincipalRupees,
          isCompound: true, note: `थकीत व्याज चक्रवाढ (${activeYm})`
        }),
        v18Compound: {
          ...prevComp, enabled: true, lastCompoundedYm: activeYm,
          history: [...prevHist, { ym: activeYm, date: todayIst, addedInterest: ev.addedInterestRupees, newPrincipal: ev.newPrincipalRupees, ts: nowIso }]
        },
        updatedAt: nowIso
      },
      result: ev
    };
  }, { ym: activeYm, extraYms: Array.from(new Set([activeYm, getIstCurrentYm()])) });

  await appendAuditLog(uid, "COMPOUND_APPLIED", `${borrower.name} ₹${evRes.addedInterestRupees} मुद्दलात जोडले`, userEmail);
  return evRes;
}

export async function creditAdvanceWallet(uid, borrower, amount, activeYm, note = "", userEmail = "") {
  validateWalletAction(borrower, amount, "credit");
  const curYm = activeYm || getState().activeYm || getIstCurrentYm();

  await runAtomicBorrowerMutation(uid, borrower, (liveDoc) => {
    validateWalletAction(liveDoc, amount, "credit");
    const res = buildWalletTransaction(liveDoc, "credit", amount, curYm, note || "अ‍ॅडव्हान्स वॉलेट जमा");
    if (res.error) throw new Error(res.error);
    return {
      payload: { v16AdvanceWallet: res.v16AdvanceWallet, updatedAt: new Date().toISOString() }
    };
  }, { ym: curYm, extraYms: Array.from(new Set([curYm, getIstCurrentYm()])) });

  await appendAuditLog(uid, "WALLET_CREDITED", `${borrower.name} +₹${amount}`, userEmail);
}

export async function applyAdvanceWalletToMonth(uid, borrower, amount, activeYm, userEmail = "") {
  validateWalletAction(borrower, amount, "apply");
  const { amtPaise, targetYm } = validatePaymentInput(borrower, {
    ym: activeYm || getIstCurrentYm(),
    amount,
    mode: "Advance Wallet",
    allowInternalMode: true
  });

  if (isOfflineEnv()) {
    throw new Error("अ‍ॅडव्हान्स वॉलेट लागू करण्यासाठी इंटरनेट कनेक्शन आवश्यक आहे.");
  }

  const safeTxId = createTxId("wpay");
  if (isDuplicateTx(safeTxId)) {
    return { status: "duplicate", txId: safeTxId };
  }

  const paths = getUserPaths(uid);
  const docRef = paths.borrowerDoc(borrower.id);
  const payRef = paths.borrowerPaymentDoc(borrower.id, safeTxId);
  const txResult = await db.runTransaction(async (tx) => {
    const [snap, paySnap] = await Promise.all([tx.get(docRef), tx.get(payRef)]);
    if (!snap.exists) throw new Error("हे ग्राहक खाते सापडले नाही.");
    if (paySnap.exists) return { status: "duplicate", txId: safeTxId };
    const liveBorrower = { id: snap.id, ...snap.data() };

    if (hasServerDuplicateTx(liveBorrower, safeTxId)) {
      return { status: "duplicate", txId: safeTxId };
    }
    if (liveBorrower.isDeleted || liveBorrower.accountStatus === "closed") {
      throw new Error("हे खाते बंद झाले आहे. वॉलेट लागू करता येणार नाही.");
    }
    assertNoVersionConflict(borrower, liveBorrower);
    validateWalletAction(liveBorrower, paiseToRupees(amtPaise), "apply");

    const nowIso = new Date().toISOString();
    const walletRes = buildWalletTransaction(
      liveBorrower,
      "apply",
      paiseToRupees(amtPaise),
      targetYm,
      `${fmtYmMr(targetYm)} व्याजात लागू`
    );
    if (walletRes.error) throw new Error(walletRes.error);

    const { updatePayload, newTransfers, isNowFull, amtRupees, touchedYms, paymentRecord } = buildPaymentAllocationPayload(liveBorrower, {
      targetYm,
      amtPaise,
      safeMode: "Advance Wallet",
      sendExtraToWallet: false,
      safeTxId,
      nowIso,
      preDebitedWallet: walletRes.v16AdvanceWallet
    });

    assertSafeFirestorePayload(updatePayload);
    await guardMonths(tx, uid, touchedYms);
    tx.update(docRef, updatePayload);
    tx.set(payRef, paymentRecord);
    return { status: "committed", txId: safeTxId, transfers: newTransfers, isNowFull, amtRupees, liveName: liveBorrower.name };
  });

  markTxProcessed(safeTxId);
  if (txResult?.status === "committed") {
    await appendAuditLog(
      uid,
      "WALLET_APPLIED",
      `${txResult.liveName || borrower.name} (${targetYm}) वॉलेटमधून ₹${txResult.amtRupees} लागू`,
      userEmail
    );
  }
  return txResult;
}

export async function saveUnifiedPromises(uid, borrowerIdOrObj, promiseList, { _fromOfflineQueue = false, userEmail = "" } = {}) {
  const borrower = typeof borrowerIdOrObj === "string"
    ? (getState().borrowers.find((x) => x.id === borrowerIdOrObj) || { id: borrowerIdOrObj })
    : borrowerIdOrObj;
  const borrowerId = borrower?.id;
  if (!borrowerId) throw new Error("ग्राहक ID उपलब्ध नाही.");

  const clean = (Array.isArray(promiseList) ? promiseList : [])
    .filter((p) => p && /^\d{4}-\d{2}-\d{2}$/.test(String(p.date || "")))
    .map((p) => ({
      id: p.id || `pr_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      date: String(p.date),
      amount: Math.max(0, Number(p.amount || 0)),
      note: String(p.note || "").trim(),
      status: p.status === "done" ? "done" : "pending",
      createdAt: p.createdAt || new Date().toISOString()
    }));

  const todayIso = getIstTodayIso(0);
  const pendingDates = Array.from(new Set(clean.filter((p) => p.status !== "done").map((p) => p.date)));
  const upcomingDates = pendingDates.filter((d) => d >= todayIso).sort((a, b) => a.localeCompare(b));
  const expiredDates = pendingDates.filter((d) => d < todayIso).sort((a, b) => b.localeCompare(a));
  const top3 = [...upcomingDates, ...expiredDates].slice(0, 3);

  const basePayload = {
    promiseList: clean,
    promiseDate1: top3[0] || "",
    promiseDate2: top3[1] || "",
    promiseDate3: top3[2] || "",
    updatedAt: new Date().toISOString()
  };

  if (isOfflineEnv() && !_fromOfflineQueue) {
    await enqueueOfflineTx({
      uid,
      action: "UPDATE_PROMISES",
      payload: { borrowerId, promiseList: clean, userEmail }
    });
    return { status: "queued_offline" };
  }

  try {
    await runAtomicBorrowerMutation(uid, borrower, () => ({ payload: basePayload }), {
      checkConflict: !_fromOfflineQueue && borrower.docVersion !== undefined,
      ym: getIstCurrentYm(),
      extraYms: [getIstCurrentYm()]
    });
    await appendAuditLog(uid, "PROMISES_UPDATED", `${borrower.name || borrowerId} (${clean.length} वायदे)`, userEmail);
    return { status: "committed" };
  } catch (err) {
    if (!_fromOfflineQueue && !isConflictError(err) && (err?.code === "unavailable" || err?.code === "failed-precondition")) {
      await enqueueOfflineTx({
        uid,
        action: "UPDATE_PROMISES",
        payload: { borrowerId, promiseList: clean, userEmail }
      });
      return { status: "queued_offline" };
    }
    throw err;
  }
}

registerOfflineHandler("UPDATE_PROMISES", async (payload) => {
  return saveUnifiedPromises(payload.uid, payload.borrowerId, payload.promiseList, {
    userEmail: payload.userEmail || "",
    _fromOfflineQueue: true
  });
});

registerOfflineHandler("COLLECT_PAYMENT", async (payload) => {
  const { borrowerId, borrowerName, ym, amount, mode, sendExtraToWallet, autoCashbook, txId, userEmail } = payload;
  const uid = payload.uid;
  if (!borrowerId) throw new Error("ग्राहक ID उपलब्ध नाही.");
  const res = await collectMonthlyPayment(uid, { id: borrowerId, name: borrowerName || "" }, {
    ym, amount, mode, sendExtraToWallet, txId, userEmail, recordedAt: payload.recordedAt, _fromOfflineQueue: true
  });
  if (res?.status === "committed") {
    const dt = payload.recordedAt ? getIstParts(new Date(payload.recordedAt)).isoDate : getIstTodayIso();
    await maybeAutoPostCashbook({
      uid,
      txId: res.txId,
      kind: "borrower",
      type: "in",
      accountId: borrowerId,
      name: borrowerName || "ग्राहक",
      amount,
      mode: mode || "Cash",
      date: dt,
      force: Boolean(autoCashbook),
      label: "मासिक व्याज जमा"
    }).catch(() => {});
  }
  return res;
});

registerOfflineHandler("ADD_BORROWER", async (payload) => {
  const { uid, input, userEmail, txId } = payload;
  const id = await addBorrower(uid, { ...(input || {}), _txId: txId, _offlineDocId: txId, _fromOfflineQueue: true }, userEmail);
  return { status: "committed", id };
});

export async function listBorrowerDocuments(uid, borrowerId) {
  if (!uid || !borrowerId) throw new Error("अवैध ग्राहक ID.");
  const snap = await getUserPaths(uid).borrowerDocs(borrowerId).get();
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
}

export async function addBorrowerDocument(uid, borrower, { docName, dataUrl, userEmail = "" }) {
  if (!uid || !borrower?.id) throw new Error("अवैध ग्राहक ID.");
  const cleanName = String(docName || "").trim();
  if (!cleanName || !dataUrl) throw new Error("कृपया कागदपत्राचे नाव व वैध फाईल निवडा.");
  const paths = getUserPaths(uid);
  const payload = { docName: cleanName, dataUrl: String(dataUrl), uploadedAt: new Date().toISOString() };
  assertSafeFirestorePayload(payload);
  const ref = await paths.borrowerDocs(borrower.id).add(payload);
  await paths.ledgerRevision.set({ version: crypto.randomUUID() }, { merge: true }).catch(() => {});
  await appendAuditLog(uid, "DOC_ADDED", `${borrower.name || borrower.id}: ${cleanName}`, userEmail);
  return ref.id;
}

export async function deleteBorrowerDocument(uid, borrower, docId, docName = "", userEmail = "") {
  if (!uid || !borrower?.id || !docId) throw new Error("अवैध कागदपत्र ID.");
  const paths = getUserPaths(uid);
  await paths.borrowerDocs(borrower.id).doc(docId).delete();
  await paths.ledgerRevision.set({ version: crypto.randomUUID() }, { merge: true }).catch(() => {});
  await appendAuditLog(uid, "DOC_DELETED", `${borrower.name || borrower.id}: ${docName || docId}`, userEmail);
}
