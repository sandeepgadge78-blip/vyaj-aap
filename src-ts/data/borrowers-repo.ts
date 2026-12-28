// व्याज Infinity X - Borrowers Repository (BigInt वसुली + Atomic Wallet Apply + Reset Reversal + Fixed-Interest & Rate Sync + Safe Past-Due Ops) (src-ts/data/borrowers-repo.ts)

import { protectedOperation } from "./trusted.js";
import { guardMonths } from "./month-control.js";
import { db, getUserPaths, FieldValue } from "../core/firebase.js";
import { getState, setState, noteServerSnapshot, updateUi, isDemoSandboxActive } from "../core/store.js";
import { recordHealAction, recordOperationOutcome } from "../core/resilience.js";
import {
  toPaise, paiseToRupees, compareYm, nextYm, fmtYmMr, getIstTodayIso, getIstCurrentYm, getIstParts,
  parseStrictDate, extractYm,
  computeMonthInterestDetails, computeBorrowerLedger, computeLateFeeIstPaise, buildHistoricalTermUpdate,
  getOpeningPrincipalPaise, syncTermsAfterPrincipalOrEdit, evaluateCompound, buildWalletTransaction, getAdvanceWalletBalancePaise
} from "../core/ledger-v16.js";
import {
  assertNoVersionConflict, hasServerDuplicateTx, buildNextProcessedTxIds,
  validateBorrowerCreateInput, validateBorrowerPatch, validatePaymentInput,
  validatePrincipalChange, validateWalletAction, validateSettlementAmount,
  assertSafeFirestorePayload, isConflictError
} from "../core/financial-validator.js";
import { writeAtomicAuditLog, requireAccount } from "./account-image.js";
import {
  createTxId, markTxProcessed, enqueueOfflineTx, registerOfflineHandler
} from "./offline-queue.js";
import { maybeAutoPostCashbook } from "./cashbook-repo.js";

function isOfflineEnv(): boolean {
  return typeof navigator !== "undefined" && navigator.onLine === false;
}

let unsubBorrowers: (() => void) | null = null;
let unsubAudit: (() => void) | null = null;
let borrowersResyncTimer: ReturnType<typeof setTimeout> | null = null;
let borrowersRetryCount = 0;

const VALID_YM_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

interface MutationOutput {
  skip?: boolean;
  result?: any;
  payload?: Record<string, any>;
  paymentRecord?: Record<string, any> | null;
  touchedYms?: string[];
  guardOnlyYms?: string[];
  audit?: {
    action: string;
    details: string;
    userEmail?: string;
  };
}

interface MutationOptions {
  checkConflict?: boolean;
  ym?: string;
  extraYms?: string[];
  guardOnlyYms?: string[];
  paymentTxId?: string;
}

// =========================================================================
// १. रिअल-टाइम Firestore Subscriptions व Audit Trail
// =========================================================================
export function stopBorrowersSync(): void {
  if (borrowersResyncTimer) {
    clearTimeout(borrowersResyncTimer);
    borrowersResyncTimer = null;
  }
  if (typeof unsubBorrowers === "function") {
    unsubBorrowers();
    unsubBorrowers = null;
  }
  if (typeof unsubAudit === "function") {
    unsubAudit();
    unsubAudit = null;
  }
}

export function startBorrowersSync(uid: string, isRetry = false): void {
  stopBorrowersSync();
  if (!isRetry) borrowersRetryCount = 0;
  const paths = getUserPaths(uid);

  let previous: any[] | undefined;
  unsubBorrowers = paths.borrowers.onSnapshot(
    { includeMetadataChanges: true },
    (snap: any) => {
      noteServerSnapshot(uid, "borrowers", snap.metadata);
      if (getState().user?.uid !== uid || isDemoSandboxActive()) return;
      borrowersRetryCount = 0;
      recordOperationOutcome(true);
      const changes = previous && snap.docChanges?.();
      if (!previous || !changes || changes.length) {
        let list: any[];
        if (!previous || !changes || changes.length > snap.size / 4) {
          list = snap.docs.map((d: any) => ({ ...d.data(), id: d.id }));
        } else {
          list = previous.slice();
          for (const change of changes) {
            if (change.oldIndex >= 0) list.splice(change.oldIndex, 1);
            if (change.newIndex >= 0) list.splice(change.newIndex, 0, { ...change.doc.data(), id: change.doc.id });
          }
        }
        previous = list;
        setState({ borrowers: list });
      }
      updateUi({ syncStatus: navigator.onLine ? "Synced" : "Offline Mode" });
    },
    (err: unknown) => {
      noteServerSnapshot(uid, "borrowers");
      console.error("Borrowers Snapshot Error:", err);
      recordOperationOutcome(false);
      updateUi({ syncStatus: "Sync Error" });
      if (typeof navigator !== "undefined" && navigator.onLine && getState().user?.uid === uid && borrowersRetryCount < 3) {
        borrowersRetryCount += 1;
        const delayMs = 2000 * (2 ** (borrowersRetryCount - 1));
        recordHealAction({
          layer: "network",
          action: "Borrowers Sync Self-Heal Retry",
          outcome: "recovered",
          detail: `Attempt ${borrowersRetryCount}/3 scheduled in ${delayMs}ms`
        });
        borrowersResyncTimer = setTimeout(() => {
          borrowersResyncTimer = null;
          if (getState().user?.uid === uid) startBorrowersSync(uid, true);
        }, delayMs);
      }
    }
  );

  const feeds = new Map<string, Array<Record<string, any>>>();
  let auditMergeTimer: ReturnType<typeof setTimeout> | null = null;
  const flushAudit = () => {
    auditMergeTimer = null;
    if (getState().user?.uid !== uid || isDemoSandboxActive()) return;
    const rows = new Map<string, Record<string, any>>([...feeds.values()].flat().map((row) => [row.id, row]));
    setState({ auditLogs: [...rows.values()].sort((a, b) => String(b.ts).localeCompare(String(a.ts))).slice(0, 60) });
  };
  const listen = (key: string) => paths.auditLogs.orderBy(key, "desc").limit(60).onSnapshot(
    (snap: any) => {
      if (getState().user?.uid !== uid || isDemoSandboxActive()) return;
      feeds.set(key, snap.docs.map((d: any) => {
        const value = d.data();
        return { ...value, id: d.id, ts: value.recordedAt?.toDate?.().toISOString() || value.ts };
      }));
      if (!auditMergeTimer) auditMergeTimer = setTimeout(flushAudit, 150);
    },
    (err: any) => console.warn("Audit sync", err?.code || err?.message)
  );
  const stops = [listen("recordedAt"), listen("ts")];
  unsubAudit = () => {
    if (auditMergeTimer) { clearTimeout(auditMergeTimer); auditMergeTimer = null; }
    stops.forEach((stop) => stop());
  };
}

export async function appendAuditLog(uid: string, action: string, details: string, userEmail = ""): Promise<void> {
  if (!uid || (globalThis as unknown as { __vyajServer?: unknown }).__vyajServer) return;
  try {
    const paths = getUserPaths(uid);
    await paths.auditLogs.add({
      action,
      detail: details,
      details,
      by: uid,
      ...(userEmail ? { byEmail: userEmail } : {}),
      ts: new Date().toISOString(),
      recordedAt: FieldValue.serverTimestamp()
    });
  } catch (err: any) {
    console.warn("Audit Log Write Warning:", err?.message || err);
    try {
      const k = `vyaj_failed_audit_count_v1:${uid}`;
      const next = Number(localStorage.getItem(k) || 0) + 1;
      localStorage.setItem(k, String(next));
      if (getState().user?.uid === uid) {
        updateUi({ syncError: `ऑडिट नोंद जतन करताना अडचण (${next})` });
      }
    } catch {}
  }
}

function checkPaymentReplay(live: Record<string, any>, id: string, ym: string, amount: bigint, mode: string): boolean {
  if (!hasServerDuplicateTx(live, id)) return false;
  const row = (live.paymentHistory || []).find((p: any) => p?.id === id || p?.txId === id);
  if (!row || row.ym !== ym || toPaise(row.originalAmount ?? row.amount) !== amount || row.mode !== mode) {
    throw new Error("हा व्यवहार ID वेगळ्या जमा नोंदीसाठी वापरला आहे.");
  }
  return true;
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

export function computeTouchedMonths(liveDoc: Record<string, any>, patch: Record<string, any>, extraYms: string[] = []): string[] {
  const set = new Set<string>();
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
    patch.paymentHistory.forEach((p: any, idx: number) => {
      const pYm = String(p?.ym || "").slice(0, 7);
      if (!VALID_YM_RE.test(pYm)) return;
      if (idx >= prevLen || JSON.stringify(liveDoc?.paymentHistory?.[idx] ?? null) !== JSON.stringify(p)) {
        set.add(pYm);
      }
    });
  }
  if (Array.isArray(patch?.receiptCorrections)) {
    const prevLen = Array.isArray(liveDoc?.receiptCorrections) ? liveDoc.receiptCorrections.length : 0;
    patch.receiptCorrections.slice(prevLen).forEach((c: any) => {
      const cYm = String(c?.ym || "").slice(0, 7);
      if (VALID_YM_RE.test(cYm)) set.add(cYm);
    });
  }
  return [...set].sort();
}

export function buildPaymentSubdoc(
  txId: string,
  { ym, amount, mode, type = "PAYMENT", nowIso = new Date().toISOString() }: {
    ym?: string;
    amount?: number;
    mode?: string;
    type?: string;
    nowIso?: string;
  }
): Record<string, any> {
  const docObj: Record<string, any> = { id: txId, txId, ym, amount, mode, type, createdAt: nowIso };
  if (typeof FieldValue?.serverTimestamp === "function") {
    docObj.recordedAt = FieldValue.serverTimestamp();
  }
  return docObj;
}

// सर्व ग्राहक बदलांसाठी सुरक्षित Atomic Transaction + Conflict Check + Offline Fallback हँडलर
async function runAtomicBorrowerMutation(
  uid: string,
  borrower: Record<string, any>,
  buildMutationFn: (live: Record<string, any>, meta: { isOffline: boolean; serverVersion: number }) => MutationOutput | null | undefined,
  {
    checkConflict = true,
    ym = getState().activeYm,
    extraYms = [],
    guardOnlyYms = [],
    paymentTxId = ""
  }: MutationOptions = {}
): Promise<any> {
  if (!uid || !borrower?.id) throw new Error("अवैध ग्राहक ID.");
  const paths = getUserPaths(uid);
  const ref = paths.borrowerDoc(borrower.id);
  const payRef = paymentTxId ? paths.borrowerPaymentDoc(borrower.id, paymentTxId) : null;
  return db.runTransaction(async (tx: any) => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw new Error("ग्राहक खाते सापडले नाही.");
    const paySnap = payRef ? await tx.get(payRef) : null;
    if (paySnap?.exists) return { status: "duplicate", txId: paymentTxId };
    const live: Record<string, any> = { ...snap.data(), id: snap.id };
    if (checkConflict) assertNoVersionConflict(borrower, live);
    const version = Number(live.docVersion || 0);
    const out = buildMutationFn(live, { isOffline: false, serverVersion: version });
    if (!out || out.skip) return out?.result;
    const outPayload = out.payload || {};
    const touched = computeTouchedMonths(live, outPayload, [...extraYms, ...(out.touchedYms || [])]);
    const ledgerKeys = [
      "paymentHistory", "receiptCorrections", "v16Terms",
      "principal", "rate", "fixedMonthlyInterest", "fixedInterest",
      "originalPrincipal", "v17OpeningPrincipal", "startYm", "loanDate",
      "interestDay", "lateFeePerDay", "extraPrincipals", "principalReductions",
      "v16AdvanceWallet", "v18Compound", "accountStatus", "settlement"
    ];
    const needsTouchedYms = touched.length > 0 || ledgerKeys.some((k) => k in outPayload);
    const safeTouched = needsTouchedYms
      ? (touched.length ? touched : [ym || getIstCurrentYm()].filter((m) => VALID_YM_RE.test(String(m || ""))))
      : [];
    const payload: Record<string, any> = {
      ...outPayload,
      ...(safeTouched.length ? { touchedYms: safeTouched } : {}),
      docVersion: version + 1,
      updatedAt: outPayload.updatedAt || new Date().toISOString()
    };
    assertSafeFirestorePayload(payload);
    const allGuardYms = Array.from(new Set([
      ...(safeTouched.length ? [ym, ...safeTouched] : []),
      ...(guardOnlyYms || []),
      ...(out.guardOnlyYms || [])
    ].filter(Boolean) as string[]));
    await guardMonths(tx, uid, allGuardYms);
    tx.update(ref, payload);
    if (out.paymentRecord && out.paymentRecord.id) {
      tx.set(paths.borrowerPaymentDoc(borrower.id, out.paymentRecord.id), out.paymentRecord);
    }
    if (out.audit) {
      writeAtomicAuditLog(tx, uid, out.audit.action, out.audit.details, out.audit.userEmail || "");
    }
    return out.result;
  });
}

// =========================================================================
// २. ग्राहक जोडणे, एडिट, Version Snapshot व Delete/Restore
// =========================================================================
export function normalizeMobile(raw: unknown): string {
  const digits = String(raw || "").replace(/\D/g, "");
  if (digits.length === 12 && digits.startsWith("91")) return digits.slice(2);
  if (digits.length === 11 && digits.startsWith("0")) return digits.slice(1);
  return digits.length > 10 ? digits.slice(-10) : digits;
}

export function buildVersionSnapshot(b: Record<string, any>): Record<string, any> {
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

export const addBorrower = protectedOperation("addBorrower", addBorrowerLocal);
async function addBorrowerLocal(uid: string, input: Record<string, any>, userEmail = ""): Promise<string | { status: string; txId: string }> {
  validateBorrowerCreateInput(input);

  const name = String(input.name || "").trim();
  const principal = paiseToRupees(toPaise(input.principal || 0));
  const nowIso = new Date().toISOString();
  const startYm = input.startYm || getIstCurrentYm();
  const customDue = paiseToRupees(toPaise(Math.max(0, Number(input.customDue || 0))));

  const docData: Record<string, any> = {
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

  const docRef = paths.borrowers.doc(input?._offlineDocId || safeTxId);
  try {
    await db.runTransaction(async (tx: any) => {
      const existing = await tx.get(docRef);
      if (existing.exists) return;
      await guardMonths(tx, uid, [startYm]);
      tx.set(docRef, docData);
      writeAtomicAuditLog(tx, uid, "BORROWER_ADDED", `${name} (₹${principal})`, userEmail);
    });
  } catch (err: any) {
    if (!input?._fromOfflineQueue && !isConflictError(err) && err?.code === "unavailable") {
      return enqueueAdd();
    }
    throw err;
  }
  return docRef.id;
}

export const updateBorrower = protectedOperation("updateBorrower", updateBorrowerLocal);
async function updateBorrowerLocal(
  uid: string,
  borrower: Record<string, any>,
  patch: Record<string, any>,
  { saveVersion = true, userEmail = "", effectiveYm = "" }: { saveVersion?: boolean; userEmail?: string; effectiveYm?: string } = {}
): Promise<void> {
  validateBorrowerPatch(borrower, patch);

  const rawActiveYm = getState().activeYm || getIstCurrentYm();
  const curActiveYm = VALID_YM_RE.test(String(effectiveYm || "").trim())
    ? String(effectiveYm).trim()
    : rawActiveYm;

  await runAtomicBorrowerMutation(uid, borrower, (liveDoc) => {
    if (patch.originalPrincipal != null && toPaise(patch.originalPrincipal) !== getOpeningPrincipalPaise(liveDoc)) {
      throw new Error("मूळ मुद्दल बदलल्याने जुना हिशोब बदलेल. चालू मुद्दल सुधारा.");
    }

    // Omit unchanged defaults from modal/legacy patches so pure metadata edits stay in borrowerBasicUpdate.
    const normalizedPatch: Record<string, any> = { ...patch };
    const equalChecks: Record<string, (a: any, b: any) => boolean> = {
      principal: (a, b) => toPaise(a ?? 0) === toPaise(b ?? 0),
      rate: (a, b) => Number(a ?? 0) === Number(b ?? 0),
      fixedMonthlyInterest: (a, b) => toPaise(a ?? 0) === toPaise(b ?? liveDoc.fixedInterest ?? 0),
      interestType: (a, b) => String(a || "reducing").toLowerCase() === String(b || "reducing").toLowerCase(),
      ratePeriod: (a, b) => String(a || "monthly").toLowerCase() === String(b || "monthly").toLowerCase(),
      startYm: (a, b) => String(a || "") === String(b || ""),
      loanDate: (a, b) => String(a || "") === String(b || ""),
      interestDay: (a, b) => Number(a || 0) === Number(b || 0),
      lateFeePerDay: (a, b) => Number(a || 0) === Number(b || 0)
    };
    for (const [k, isEq] of Object.entries(equalChecks)) {
      if (k in normalizedPatch && isEq(normalizedPatch[k], liveDoc[k])) {
        delete normalizedPatch[k];
      }
    }

    const nextPayload: Record<string, any> = { ...normalizedPatch, updatedAt: new Date().toISOString() };

    // जर fixedMonthlyInterest शून्य केले तर जुने legacy fixedInterest फील्ड कायमचे काढा
    if ("fixedMonthlyInterest" in normalizedPatch && Number(normalizedPatch.fixedMonthlyInterest || 0) === 0 && "fixedInterest" in liveDoc) {
      nextPayload.fixedInterest = FieldValue.delete();
    }

    const principalChanged = "principal" in normalizedPatch && toPaise(normalizedPatch.principal) !== toPaise(liveDoc.principal || 0);
    const hasTermChange = (
      principalChanged ||
      "rate" in normalizedPatch ||
      "fixedMonthlyInterest" in normalizedPatch ||
      "interestType" in normalizedPatch ||
      "ratePeriod" in normalizedPatch ||
      "startYm" in normalizedPatch
    );

    if (hasTermChange) {
      const hasRateOrPrincipalTermEdit = (
        principalChanged ||
        "rate" in normalizedPatch ||
        "fixedMonthlyInterest" in normalizedPatch ||
        "interestType" in normalizedPatch ||
        "ratePeriod" in normalizedPatch
      );
      const alreadyPaidInEditMonth = Boolean(
        liveDoc.paidMonths?.[curActiveYm] ||
        toPaise(liveDoc.partialPayments?.[curActiveYm] || 0) > 0n
      );
      if (hasRateOrPrincipalTermEdit && alreadyPaidInEditMonth) {
        throw new Error(
          `${curActiveYm} महिन्याचे व्याज आधीच जमा झाले आहे. या महिन्याचे मुद्दल किंवा व्याजदर बदलता येणार नाही; कृपया पुढचा महिना (${nextYm(curActiveYm)}) निवडा किंवा आधी या महिन्याचे पेमेंट रीसेट करा.`
        );
      }
      const termSync = syncTermsAfterPrincipalOrEdit(liveDoc, {
        effectiveYm: curActiveYm,
        nextPrincipal: principalChanged ? paiseToRupees(toPaise(normalizedPatch.principal)) : undefined,
        nextRate: "rate" in normalizedPatch ? Number(normalizedPatch.rate) : undefined,
        nextFixedInterest: "fixedMonthlyInterest" in normalizedPatch ? Number(normalizedPatch.fixedMonthlyInterest) : undefined,
        nextInterestType: "interestType" in normalizedPatch ? normalizedPatch.interestType : undefined,
        nextRatePeriod: "ratePeriod" in normalizedPatch ? normalizedPatch.ratePeriod : undefined,
        propagateTermsToFuture: false
      });
      if (principalChanged) {
        const beforeVal = liveDoc.principal ?? 0;
        const afterVal = paiseToRupees(toPaise(normalizedPatch.principal));
        const adjId = typeof globalThis.crypto?.randomUUID === "function"
          ? globalThis.crypto.randomUUID()
          : `adj_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
        nextPayload.principalAdjustments = [
          ...(Array.isArray(liveDoc.principalAdjustments) ? liveDoc.principalAdjustments : []),
          {
            id: adjId,
            ym: curActiveYm,
            date: curActiveYm + "-01",
            before: beforeVal,
            after: afterVal,
            amount: paiseToRupees(toPaise(normalizedPatch.principal) - toPaise(beforeVal))
          }
        ];
      }
      Object.assign(nextPayload, termSync);
    }

    if (saveVersion) {
      const prevVersions = Array.isArray(liveDoc.versionHistory) ? liveDoc.versionHistory : [];
      nextPayload.versionHistory = [...prevVersions, buildVersionSnapshot(liveDoc)];
    }

    const ledgerEdited = hasTermChange || "loanDate" in normalizedPatch || "interestDay" in normalizedPatch || "lateFeePerDay" in normalizedPatch;
    const touchedYms = ledgerEdited
      ? Array.from(new Set([
          curActiveYm,
          getIstCurrentYm(),
          ...("startYm" in normalizedPatch ? [String(normalizedPatch.startYm || "").slice(0, 7), String(liveDoc.startYm || "").slice(0, 7)] : [])
        ].filter((m) => VALID_YM_RE.test(m))))
      : [];

    return {
      payload: nextPayload,
      ...(touchedYms.length ? { touchedYms } : {}),
      audit: { action: "BORROWER_UPDATED", details: `${patch.name || liveDoc.name} माहिती अपडेट`, userEmail }
    };
  }, { ym: curActiveYm });
}

// १-क्लिक सुरक्षित सिंक: निश्चित व्याज व चालू महिन्याचा जुना लॉक साफ करून सध्याच्या मुद्दल व % दराने व्याज लागू करा
export const syncInterestToCurrentRate = protectedOperation("syncInterestToCurrentRate", syncInterestToCurrentRateLocal);
async function syncInterestToCurrentRateLocal(uid: string, borrower: Record<string, any>, activeYm: string, userEmail = ""): Promise<any> {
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
      result: { curPrin, curRate, name: liveDoc.name },
      audit: {
        action: "INTEREST_SYNCED_TO_RATE",
        details: `${liveDoc.name || borrower.name} (${effYm}) ₹${curPrin} @ ${curRate}% लागू`,
        userEmail
      }
    };
  }, { ym: effYm, extraYms: Array.from(new Set([effYm, getIstCurrentYm()])) });

  return info;
}

export const softDeleteBorrower = protectedOperation("softDeleteBorrower", softDeleteBorrowerLocal);
async function softDeleteBorrowerLocal(uid: string, borrower: Record<string, any>, userEmail = ""): Promise<void> {
  await runAtomicBorrowerMutation(uid, borrower, (liveDoc) => {
    const touched = Array.from(new Set([
      liveDoc.startYm,
      ...(Array.isArray(liveDoc.paymentHistory) ? liveDoc.paymentHistory.map((p: any) => p?.ym) : []),
      ...Object.keys(liveDoc.paidMonths || {}),
      ...Object.keys(liveDoc.partialPayments || {}),
      ...Object.keys(liveDoc.customCashPaid || {})
    ].map((m) => String(m || "").slice(0, 7)).filter((m) => VALID_YM_RE.test(m))));
    return {
      payload: { isDeleted: true, deletedAt: new Date().toISOString(), updatedAt: new Date().toISOString() },
      guardOnlyYms: touched,
      audit: { action: "BORROWER_SOFT_DELETE", details: `${liveDoc.name || borrower.name} Recycle Bin मध्ये`, userEmail }
    };
  }, {
    ym: getIstCurrentYm()
  });
}

export const restoreBorrower = protectedOperation("restoreBorrower", restoreBorrowerLocal);
async function restoreBorrowerLocal(uid: string, borrower: Record<string, any>, userEmail = ""): Promise<void> {
  await runAtomicBorrowerMutation(uid, borrower, (liveDoc) => ({
    payload: { isDeleted: false, deletedAt: FieldValue.delete(), updatedAt: new Date().toISOString() },
    audit: { action: "BORROWER_RESTORED", details: `${liveDoc.name || borrower.name} Restore केले`, userEmail }
  }), { checkConflict: false });
}

export const permanentDeleteBorrower = protectedOperation("permanentDeleteBorrower", permanentDeleteBorrowerLocal);
async function permanentDeleteBorrowerLocal(uid: string, borrower: Record<string, any>, userEmail = ""): Promise<void> {
  const paths = getUserPaths(uid);
  const ref = paths.borrowerDoc(borrower.id);
  const [attachments, paymentDocs] = await Promise.all([
    paths.borrowerDocs(borrower.id).get({ source: "server" }),
    paths.borrowerPayments(borrower.id).get({ source: "server" })
  ]);
  await db.runTransaction(async (tx: any) => {
    const live = (await tx.get(ref)).data();
    if (!live) return;
    if (!live.isDeleted) throw new Error("आधी खाते Recycle Bin मध्ये हलवा.");
    await guardMonths(tx, uid, [live.startYm, ...(live.paymentHistory || []).map((p: any) => p.ym)].filter((m) => VALID_YM_RE.test(String(m || ""))));
    attachments.docs.forEach((d: any) => tx.delete(d.ref));
    paymentDocs.docs.forEach((d: any) => tx.delete(d.ref));
    tx.delete(ref);
    writeAtomicAuditLog(tx, uid, "BORROWER_PERM_DELETE", `${live.name || borrower.name} कायमचे डिलीट`, userEmail);
  });
}

export const closeAccount = protectedOperation("closeAccount", closeAccountLocal);
async function closeAccountLocal(
  uid: string,
  borrower: Record<string, any>,
  settlementAmount: number | string,
  note = "",
  userEmail = "",
  {
    date = getIstTodayIso(),
    clearWallet = false,
    txId = "",
    postCashbook = false,
    mode = "Cash"
  }: {
    date?: string;
    clearWallet?: boolean;
    txId?: string;
    postCashbook?: boolean;
    mode?: string;
  } = {}
): Promise<void> {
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
    const payload: Record<string, any> = {
      accountStatus: "closed",
      settlement: {
        amount: safeSettle,
        date: settleDate,
        note: String(note || "").trim(),
        closedAt: nowIso,
        mode: String(mode || "Cash").trim() || "Cash",
        postCashbook: Boolean(postCashbook),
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
    return {
      payload,
      audit: { action: "ACCOUNT_CLOSED", details: `${liveDoc.name || borrower.name} खाते बंद (₹${safeSettle})`, userEmail }
    };
  }, { ym: settleYm, extraYms: Array.from(new Set([settleYm, getIstCurrentYm()])) });
}

export const reopenAccount = protectedOperation("reopenAccount", reopenAccountLocal);
async function reopenAccountLocal(uid: string, borrower: Record<string, any>, userEmail = ""): Promise<void> {
  await runAtomicBorrowerMutation(uid, borrower, (liveDoc) => ({
    payload: { accountStatus: "active", updatedAt: new Date().toISOString() },
    audit: { action: "ACCOUNT_REOPENED", details: `${liveDoc.name || borrower.name} पुन्हा सुरू`, userEmail }
  }));
}

// =========================================================================
// ३. समान BigInt पेमेंट वाटप इंजिन (नियमित वसुली व Atomic Wallet Apply दोन्हींसाठी)
// =========================================================================
export function buildPaymentAllocationPayload(
  liveBorrower: Record<string, any>,
  {
    targetYm,
    amtPaise,
    safeMode,
    sendExtraToWallet = false,
    safeTxId,
    nowIso,
    preDebitedWallet = null
  }: {
    targetYm: string;
    amtPaise: bigint;
    safeMode: string;
    sendExtraToWallet?: boolean;
    safeTxId: string;
    nowIso: string;
    preDebitedWallet?: Record<string, any> | null;
  }
): {
  updatePayload: Record<string, any>;
  newTransfers: Array<Record<string, any>>;
  isNowFull: boolean;
  amtRupees: number;
  touchedYms: string[];
  paymentRecord: Record<string, any>;
} {
  const workingBorrower = preDebitedWallet
    ? { ...liveBorrower, v16AdvanceWallet: preDebitedWallet }
    : liveBorrower;

  const paidMonths: Record<string, any> = { ...(workingBorrower.paidMonths || {}) };
  const partialPayments: Record<string, any> = { ...(workingBorrower.partialPayments || {}) };
  const customPastDues: Record<string, any> = workingBorrower.customPastDues || {};
  const customCashPaid: Record<string, any> = { ...(workingBorrower.customCashPaid || {}) };
  const extraOut: Record<string, any[]> = { ...(workingBorrower.extraOut || {}) };
  const extraIn: Record<string, any[]> = { ...(workingBorrower.extraIn || {}) };

  const curDet = computeMonthInterestDetails(workingBorrower, targetYm);
  const mIntP = curDet.interestPaise;
  const curPaidP = paidMonths[targetYm]
    ? mIntP
    : (toPaise(partialPayments[targetYm] || 0) > mIntP ? mIntP : toPaise(partialPayments[targetYm] || 0));
  const remCurP = mIntP > curPaidP ? mIntP - curPaidP : 0n;

  const applyCurP = amtPaise < remCurP ? amtPaise : remCurP;
  let extraLeftP = amtPaise > applyCurP ? amtPaise - applyCurP : 0n;

  const serverVer = Number(liveBorrower.docVersion || 0);
  const updatePayload: Record<string, any> = {
    docVersion: serverVer + 1,
    processedTxIds: buildNextProcessedTxIds(liveBorrower, safeTxId),
    [`paymentIds.${safeTxId}`]: true,
    updatedAt: nowIso
  };
  if (preDebitedWallet) {
    updatePayload.v16AdvanceWallet = preDebitedWallet;
  }

  const newTransfers: Array<Record<string, any>> = [];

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
    const asOfDate = getIstParts(new Date(nowIso)).isoDate;
    const prevLatePaidP = (Array.isArray(extraOut[targetYm]) ? extraOut[targetYm] : [])
      .filter((x: any) => x && x.kind === "late_fee")
      .reduce((s: bigint, x: any) => s + toPaise(x.amount || 0), 0n);
    const lateInfo = computeLateFeeIstPaise(workingBorrower, targetYm, false, /^\d{4}-\d{2}-\d{2}$/.test(asOfDate) ? asOfDate : "");
    const netLateFeeP = lateInfo.feePaise > prevLatePaidP ? lateInfo.feePaise - prevLatePaidP : 0n;
    if (netLateFeeP > 0n) {
      const cutLateP = extraLeftP < netLateFeeP ? extraLeftP : netLateFeeP;
      newTransfers.push({ fromYm: targetYm, toYm: "late_fee", amount: paiseToRupees(cutLateP), kind: "late_fee", ts: nowIso });
      extraLeftP -= cutLateP;
    }

    let remainingCashPool = 0n;
    Object.entries(customCashPaid).forEach(([k, v]) => {
      if (VALID_YM_RE.test(k) && compareYm(k, targetYm) <= 0) remainingCashPool += toPaise(v || 0);
    });
    (Array.isArray(workingBorrower?.v18Compound?.history) ? workingBorrower.v18Compound.history : []).forEach((h: any) => {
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

    const groupedIn: Record<string, any[]> = {};
    newTransfers.forEach((tr) => {
      if (tr.toYm && tr.toYm !== "custom" && tr.toYm !== "wallet" && tr.toYm !== "late_fee") {
        if (!groupedIn[tr.toYm]) groupedIn[tr.toYm] = Array.isArray(extraIn[tr.toYm]) ? [...extraIn[tr.toYm]] : [];
        groupedIn[tr.toYm].push(tr);
      }
    });
    Object.entries(groupedIn).forEach(([tYm, arr]) => { updatePayload[`extraIn.${tYm}`] = arr; });
  }

  const amtRupees = paiseToRupees(amtPaise);
  const noteParts = newTransfers.map((tr) => {
    if (tr.kind === "past") return `एक्स्ट्रा ₹${tr.amount} → ${fmtYmMr(tr.toYm)} बाकी कपात`;
    if (tr.kind === "late_fee") return `एक्स्ट्रा ₹${tr.amount} → विलंब दंड (Late Fee) जमा`;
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
    ...(newTransfers.length ? {
      walletAddedPaise: toPaise(newTransfers.find(t => t.kind === "wallet")?.amount).toString(),
      lateFeePaidPaise: toPaise(newTransfers.find(t => t.kind === "late_fee")?.amount).toString()
    } : {}),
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
export const collectMonthlyPayment = protectedOperation("collectMonthlyPayment", collectMonthlyPaymentLocal);
async function collectMonthlyPaymentLocal(
  uid: string,
  borrower: Record<string, any>,
  {
    ym,
    amount,
    mode = "Cash",
    sendExtraToWallet = false,
    autoCashbook = false,
    txId,
    userEmail = "",
    _fromOfflineQueue = false,
    recordedAt = new Date().toISOString()
  }: {
    ym?: string;
    amount: number | string;
    mode?: string;
    sendExtraToWallet?: boolean;
    autoCashbook?: boolean;
    txId?: string;
    userEmail?: string;
    _fromOfflineQueue?: boolean;
    recordedAt?: string;
  }
): Promise<any> {
  const { amtPaise, targetYm, safeMode } = validatePaymentInput(borrower, {
    ym: ym || getIstCurrentYm(),
    amount,
    mode
  });

  const safeTxId = txId || createTxId("pay");

  const enqueueForLater = async () => {
    const res = await enqueueOfflineTx({
      uid,
      action: "COLLECT_PAYMENT",
      txId: safeTxId,
      payload: {
        recordedAt,
        expectedVersion: Number(borrower.docVersion || 0),
        expectedUpdatedAt: borrower.updatedAt || "",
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

  let txResult: any;
  try {
    txResult = await db.runTransaction(async (tx: any) => {
      const [snap, paySnap] = await Promise.all([tx.get(docRef), tx.get(payRef)]);
      if (!snap.exists) throw new Error("हे ग्राहक खाते सापडले नाही.");
      const liveData = snap.data();
      if (paySnap.exists && !checkPaymentReplay(liveData, safeTxId, targetYm, amtPaise, safeMode)) {
        throw new Error("मूळ पावतीशी व्यवहार जुळत नाही.");
      }
      const liveBorrower: Record<string, any> = { ...liveData, id: snap.id };

      if (checkPaymentReplay(liveBorrower, safeTxId, targetYm, amtPaise, safeMode)) {
        return { status: "duplicate", txId: safeTxId };
      }

      if (liveBorrower.isDeleted || liveBorrower.accountStatus === "closed") {
        throw new Error("हे खाते बंद झाले आहे. पेमेंट सेव्ह करता येणार नाही.");
      }
      if (!_fromOfflineQueue || borrower.docVersion !== undefined) {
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
      writeAtomicAuditLog(
        tx,
        uid,
        isNowFull ? "PAYMENT_MARKED" : "PARTIAL_PAYMENT",
        `${liveBorrower.name || borrower.name} (${targetYm}) ₹${amtRupees} [${safeMode}]`,
        userEmail
      );
      return { status: "committed", txId: safeTxId, transfers: newTransfers, isNowFull, amtRupees, liveName: liveBorrower.name };
    });
  } catch (err: any) {
    if (!_fromOfflineQueue && !isConflictError(err) && err?.code === "unavailable") {
      return enqueueForLater();
    }
    throw err;
  }

  if (txResult?.status === "duplicate") {
    markTxProcessed(safeTxId);
    return txResult;
  }

  markTxProcessed(safeTxId);
  return { status: "committed", txId: safeTxId, transfers: txResult.transfers };
}

// =========================================================================
// ५. Reset Payment (Atomic Transaction + Passbook Reversal + Wallet balancePaise Auto-Sync)
// =========================================================================
export const resetMonthPayment = protectedOperation("resetMonthPayment", resetMonthPaymentLocal);
async function resetMonthPaymentLocal(uid: string, borrower: Record<string, any>, ym: string, userEmail = "", reason = "जमा रद्द"): Promise<any> {
  if (!reason.trim()) throw new Error("रद्द करण्याचे कारण आवश्यक आहे.");
  const targetYm = String(ym || getIstCurrentYm()).slice(0, 7);

  const resetInfo = await runAtomicBorrowerMutation(uid, borrower, (liveDoc) => {
    const nowIso = new Date().toISOString();
    if (liveDoc.receiptCorrections?.some((c: any) => c.ym === targetYm || liveDoc.paymentHistory?.some((p: any) => p.ym === targetYm && (p.id || p.txId) === c.originalId)))
      throw new Error("या महिन्यात पावतीची दुरुस्ती आहे. पुढील बदल पावतीमधून करा.");
    const outList: any[] = liveDoc.extraOut && Array.isArray(liveDoc.extraOut[targetYm]) ? liveDoc.extraOut[targetYm] : [];
    const paidMonths = { ...(liveDoc.paidMonths || {}) };
    const partialPayments = { ...(liveDoc.partialPayments || {}) };
    const customCashPaid = { ...(liveDoc.customCashPaid || {}) };
    const extraIn = { ...(liveDoc.extraIn || {}) };

    const updatePayload: Record<string, any> = {
      [`paidMonths.${targetYm}`]: FieldValue.delete(),
      [`partialPayments.${targetYm}`]: FieldValue.delete(),
      updatedAt: nowIso
    };

    let walletCreditRevertP = 0n;
    if (outList.length > 0) {
      let customRevertP = 0n;
      const targetRevertMap: Record<string, bigint> = {};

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
          const remIn = extraIn[tYm].filter((x: any) => x.fromYm !== targetYm);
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

    const nextHistory = rawHistory.map((p: any) => {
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

    let paymentRecord: Record<string, any> | null = null;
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
        transactions: prevTxs
      };
    }

    const revRupees = paiseToRupees(reversedTotalP);
    return {
      payload: updatePayload,
      paymentRecord,
      touchedYms: [targetYm],
      result: {
        reversedRupees: revRupees,
        walletAdjusted: walletCreditRevertP > 0n || walletApplyRefundP > 0n
      },
      audit: {
        action: "PAYMENT_RESET",
        details: `${liveDoc.name || borrower.name} (${targetYm}) Reset${revRupees ? ` • ₹${revRupees} रद्द` : ""}`,
        userEmail
      }
    };
  }, { ym: targetYm, extraYms: [targetYm] });

  return resetInfo;
}

// =========================================================================
// ६. सुरक्षित मागील बाकी कपात व मॅन्युअल मागील बाकी (Atomic + Conflict + Duplicate Guard)
// =========================================================================
export const payPastDueAmount = protectedOperation("payPastDueAmount", payPastDueAmountLocal);
async function payPastDueAmountLocal(
  uid: string,
  borrower: Record<string, any>,
  { ym, amount, mode = "Cash", txId, userEmail = "" }: {
    ym?: string;
    amount: number | string;
    mode?: string;
    txId?: string;
    userEmail?: string;
  }
): Promise<any> {
  const { amtPaise, targetYm, safeMode } = validatePaymentInput(borrower, {
    ym: ym || getIstCurrentYm(),
    amount,
    mode
  });

  const safeTxId = txId || createTxId("past");

  const res = await runAtomicBorrowerMutation(uid, borrower, (liveDoc) => {
    if (checkPaymentReplay(liveDoc, safeTxId, targetYm, amtPaise, safeMode)) {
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
      result: { status: "committed", txId: safeTxId, amtRupees, liveName: liveDoc.name },
      audit: {
        action: "PAST_DUE_PAID",
        details: `${liveDoc.name || borrower.name} (${targetYm}) मागील बाकी ₹${amtRupees} [${safeMode}]`,
        userEmail
      }
    };
  }, { ym: targetYm, extraYms: [targetYm], paymentTxId: safeTxId });

  markTxProcessed(safeTxId);
  return res;
}

export const saveManualPastDue = protectedOperation("saveManualPastDue", saveManualPastDueLocal);
async function saveManualPastDueLocal(uid: string, borrower: Record<string, any>, targetYm: string, amount: number | string, userEmail = ""): Promise<number> {
  const safeYm = String(targetYm || "").slice(0, 7);
  if (!VALID_YM_RE.test(safeYm)) {
    throw new Error("कृपया वैध महिना (YYYY-MM) निवडा.");
  }
  const numAmt = Number(amount);
  if (!Number.isFinite(numAmt) || toPaise(numAmt) <= 0n) {
    throw new Error("कृपया शून्यापेक्षा जास्त वैध बाकी रक्कम (₹) टाका.");
  }
  const amtRupees = paiseToRupees(toPaise(numAmt));

  await runAtomicBorrowerMutation(uid, borrower, (liveDoc) => ({
    payload: {
      [`customPastDues.${safeYm}`]: amtRupees,
      updatedAt: new Date().toISOString()
    },
    audit: {
      action: "MANUAL_PAST_DUE_SAVED",
      details: `${liveDoc.name || borrower.name} (${safeYm}) ₹${amtRupees}`,
      userEmail
    }
  }), { ym: safeYm, extraYms: [safeYm] });

  return amtRupees;
}

export const deleteManualPastDue = protectedOperation("deleteManualPastDue", deleteManualPastDueLocal);
async function deleteManualPastDueLocal(uid: string, borrower: Record<string, any>, targetYm: string, userEmail = ""): Promise<void> {
  const safeYm = String(targetYm || "").slice(0, 7);
  if (!VALID_YM_RE.test(safeYm)) {
    throw new Error("अवैध महिना.");
  }

  await runAtomicBorrowerMutation(uid, borrower, (liveDoc) => ({
    payload: {
      [`customPastDues.${safeYm}`]: FieldValue.delete(),
      updatedAt: new Date().toISOString()
    },
    audit: {
      action: "MANUAL_PAST_DUE_DELETED",
      details: `${liveDoc.name || borrower.name} (${safeYm}) बाकी काढली`,
      userEmail
    }
  }), { ym: safeYm, extraYms: [safeYm] });
}

// =========================================================================
// ७. अतिरिक्त मुद्दल, मुद्दल कपात, Historical Lock, Compound, Atomic Wallet व Promises
// =========================================================================
export const addExtraPrincipal = protectedOperation("addExtraPrincipal", addExtraPrincipalLocal);
async function addExtraPrincipalLocal(
  uid: string,
  borrower: Record<string, any>,
  amount: number | string,
  note = "अतिरिक्त मुद्दल",
  userEmail = "",
  { clearFixedInterest = false, effectiveYm = "" }: { clearFixedInterest?: boolean; effectiveYm?: string } = {}
): Promise<void> {
  validatePrincipalChange(borrower, amount, "add");
  const curActiveYm = (effectiveYm && VALID_YM_RE.test(effectiveYm))
    ? effectiveYm
    : (getState().activeYm || getIstCurrentYm());

  await runAtomicBorrowerMutation(uid, borrower, (liveDoc) => {
    const alreadyPaidInTarget = Boolean(liveDoc.paidMonths?.[curActiveYm]) || toPaise(liveDoc.partialPayments?.[curActiveYm] || 0) > 0n;
    if (alreadyPaidInTarget) {
      throw new Error(`${fmtYmMr(curActiveYm)} मध्ये आधीच व्याज जमा झाले आहे! नवीन मुद्दल पुढच्या महिन्यापासून निवडा.`);
    }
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

    const updatePayload: Record<string, any> = {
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

    return {
      payload: updatePayload,
      result: addedAmt,
      audit: {
        action: "PRINCIPAL_ADDED",
        details: `${liveDoc.name || borrower.name} +₹${addedAmt}`,
        userEmail
      }
    };
  }, { ym: curActiveYm, extraYms: Array.from(new Set([curActiveYm, getIstCurrentYm()])) });
}

export const reducePrincipal = protectedOperation("reducePrincipal", reducePrincipalLocal);
async function reducePrincipalLocal(
  uid: string,
  borrower: Record<string, any>,
  amount: number | string,
  note = "मुद्दल कपात",
  userEmail = "",
  { clearFixedInterest = false, effectiveYm = "" }: { clearFixedInterest?: boolean; effectiveYm?: string } = {}
): Promise<void> {
  validatePrincipalChange(borrower, amount, "reduce");
  const curActiveYm = (effectiveYm && VALID_YM_RE.test(effectiveYm))
    ? effectiveYm
    : (getState().activeYm || getIstCurrentYm());

  await runAtomicBorrowerMutation(uid, borrower, (liveDoc) => {
    const alreadyPaidInTarget = Boolean(liveDoc.paidMonths?.[curActiveYm]) || toPaise(liveDoc.partialPayments?.[curActiveYm] || 0) > 0n;
    if (alreadyPaidInTarget) {
      throw new Error(`${fmtYmMr(curActiveYm)} मध्ये आधीच व्याज जमा झाले आहे! मुद्दल कपात पुढच्या महिन्यापासून निवडा.`);
    }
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

    const updatePayload: Record<string, any> = {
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

    return {
      payload: updatePayload,
      result: reducedAmt,
      audit: {
        action: "PRINCIPAL_REDUCED",
        details: `${liveDoc.name || borrower.name} -₹${reducedAmt}`,
        userEmail
      }
    };
  }, { ym: curActiveYm, extraYms: Array.from(new Set([curActiveYm, getIstCurrentYm()])) });
}

export const saveHistoricalTerms = protectedOperation("saveHistoricalTerms", saveHistoricalTermsLocal);
async function saveHistoricalTermsLocal(uid: string, borrower: Record<string, any>, newTerms: Record<string, any>, activeYm: string, userEmail = ""): Promise<void> {
  validateBorrowerPatch(borrower, {
    rate: newTerms?.rate,
    principal: newTerms?.principal,
    ...(newTerms?.fixedInterest !== undefined ? { fixedMonthlyInterest: newTerms.fixedInterest } : {})
  });

  await runAtomicBorrowerMutation(uid, borrower, (liveDoc) => {
    const payload: Record<string, any> = buildHistoricalTermUpdate(liveDoc, newTerms, activeYm);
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
    return {
      payload,
      audit: {
        action: "HISTORICAL_TERM_LOCKED",
        details: `${liveDoc.name || borrower.name} (${newTerms.effectiveYm})`,
        userEmail
      }
    };
  }, { ym: newTerms.effectiveYm || activeYm, extraYms: [newTerms.effectiveYm || activeYm] });
}

export const toggleOptInCompound = protectedOperation("toggleOptInCompound", toggleOptInCompoundLocal);
async function toggleOptInCompoundLocal(uid: string, borrower: Record<string, any>, userEmail = ""): Promise<void> {
  await runAtomicBorrowerMutation(uid, borrower, (liveDoc) => {
    const prev = liveDoc.v18Compound && typeof liveDoc.v18Compound === "object" ? liveDoc.v18Compound : {};
    const nextState = !prev.enabled;
    return {
      payload: {
        v18Compound: { ...prev, enabled: nextState, updatedAt: new Date().toISOString() },
        updatedAt: new Date().toISOString()
      },
      result: nextState,
      audit: {
        action: "COMPOUND_TOGGLED",
        details: `${liveDoc.name || borrower.name} चक्रवाढ ${nextState ? "ON" : "OFF"}`,
        userEmail
      }
    };
  });
}

export const runOptInCompound = protectedOperation("runOptInCompound", runOptInCompoundLocal);
async function runOptInCompoundLocal(uid: string, borrower: Record<string, any>, activeYm: string, userEmail = ""): Promise<any> {
  const evRes = await runAtomicBorrowerMutation(uid, borrower, (liveDoc) => {
    const alreadyPaidInCompoundMonth = Boolean(
      liveDoc.paidMonths?.[activeYm] ||
      toPaise(liveDoc.partialPayments?.[activeYm] || 0) > 0n
    );
    if (alreadyPaidInCompoundMonth) {
      throw new Error(
        `${activeYm} महिन्याचे व्याज आधीच जमा झाले आहे. चक्रवाढ करण्यासाठी पुढचा महिना (${nextYm(activeYm)}) निवडा.`
      );
    }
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
      result: ev,
      audit: {
        action: "COMPOUND_APPLIED",
        details: `${liveDoc.name || borrower.name} ₹${ev.addedInterestRupees} मुद्दलात जोडले`,
        userEmail
      }
    };
  }, { ym: activeYm, extraYms: Array.from(new Set([activeYm, getIstCurrentYm()])) });

  return evRes;
}

export const creditAdvanceWallet = protectedOperation("creditAdvanceWallet", creditAdvanceWalletLocal);
async function creditAdvanceWalletLocal(uid: string, borrower: Record<string, any>, amount: number | string, activeYm: string, note = "", userEmail = ""): Promise<void> {
  validateWalletAction(borrower, amount, "credit");
  const curYm = activeYm || getState().activeYm || getIstCurrentYm();

  await runAtomicBorrowerMutation(uid, borrower, (liveDoc) => {
    validateWalletAction(liveDoc, amount, "credit");
    const res = buildWalletTransaction(liveDoc, "credit", amount, curYm, note || "अ‍ॅडव्हान्स वॉलेट जमा");
    if (res.error) throw new Error(res.error);
    return {
      payload: { v16AdvanceWallet: res.v16AdvanceWallet, updatedAt: new Date().toISOString() },
      audit: {
        action: "WALLET_CREDITED",
        details: `${liveDoc.name || borrower.name} +₹${amount}`,
        userEmail
      }
    };
  }, { ym: curYm, extraYms: Array.from(new Set([curYm, getIstCurrentYm()])) });
}

export const applyAdvanceWalletToMonth = protectedOperation("applyAdvanceWalletToMonth", applyAdvanceWalletToMonthLocal);
async function applyAdvanceWalletToMonthLocal(uid: string, borrower: Record<string, any>, amount: number | string, activeYm: string, userEmail = ""): Promise<any> {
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

  const paths = getUserPaths(uid);
  const docRef = paths.borrowerDoc(borrower.id);
  const payRef = paths.borrowerPaymentDoc(borrower.id, safeTxId);
  const txResult = await db.runTransaction(async (tx: any) => {
    const [snap, paySnap] = await Promise.all([tx.get(docRef), tx.get(payRef)]);
    if (!snap.exists) throw new Error("हे ग्राहक खाते सापडले नाही.");
    if (paySnap.exists) return { status: "duplicate", txId: safeTxId };
    const liveBorrower: Record<string, any> = { ...snap.data(), id: snap.id };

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
    writeAtomicAuditLog(
      tx,
      uid,
      "WALLET_APPLIED",
      `${liveBorrower.name || borrower.name} (${targetYm}) वॉलेटमधून ₹${amtRupees} लागू`,
      userEmail
    );
    return { status: "committed", txId: safeTxId, transfers: newTransfers, isNowFull, amtRupees, liveName: liveBorrower.name };
  });

  markTxProcessed(safeTxId);
  return txResult;
}

export async function saveUnifiedPromises(
  uid: string,
  borrowerIdOrObj: string | Record<string, any>,
  promiseList: Array<Record<string, any>>,
  { _fromOfflineQueue = false, userEmail = "" }: { _fromOfflineQueue?: boolean; userEmail?: string } = {}
): Promise<{ status: string }> {
  requireAccount(uid);
  const borrower: Record<string, any> = typeof borrowerIdOrObj === "string"
    ? (getState().borrowers.find((x: any) => x.id === borrowerIdOrObj) || { id: borrowerIdOrObj })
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
    const docRef = getUserPaths(uid).borrowerDoc(borrowerId);
    await db.runTransaction(async (tx: any) => {
      const snap = await tx.get(docRef);
      if (!snap.exists) throw new Error("हे ग्राहक खाते सापडले नाही.");
      const liveDoc = snap.data();
      if (liveDoc.isDeleted) throw new Error("हे खाते Recycle Bin मध्ये आहे.");
      if (!_fromOfflineQueue && borrower.docVersion !== undefined) {
        assertNoVersionConflict(borrower, liveDoc);
      }
      const payload = { ...basePayload, docVersion: Number(liveDoc.docVersion || 0) + 1 };
      assertSafeFirestorePayload(payload);
      tx.update(docRef, payload);
      writeAtomicAuditLog(tx, uid, "PROMISES_UPDATED", `${liveDoc.name || borrower.name || borrowerId} (${clean.length} वायदे)`, userEmail);
    });
    return { status: "committed" };
  } catch (err: any) {
    if (!_fromOfflineQueue && !isConflictError(err) && err?.code === "unavailable") {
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
  const res = await collectMonthlyPayment(uid, { id: borrowerId, name: borrowerName || "", docVersion: payload.expectedVersion, updatedAt: payload.expectedUpdatedAt }, {
    ym, amount, mode, sendExtraToWallet, txId, userEmail, recordedAt: payload.recordedAt, _fromOfflineQueue: true
  });
  if (res?.status === "committed" || res?.status === "duplicate") {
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
  const { uid, input, userEmail, txId, _fromOfflineQueue, ...legacyInput } = payload;
  const id = await addBorrower(uid, { ...(input || legacyInput), _txId: txId, _offlineDocId: txId, _fromOfflineQueue }, userEmail);
  return { status: "committed", id };
});

export async function listBorrowerDocuments(uid: string, borrowerId: string): Promise<Array<Record<string, any>>> {
  if (!uid || !borrowerId) throw new Error("अवैध ग्राहक ID.");
  const snap = await getUserPaths(uid).borrowerDocs(borrowerId).get();
  return snap.docs.map((d: any) => {
    const doc = d.data();
    if (/^paper1_[a-f0-9]{64}$/.test(d.id) && doc.docName === "Loan papers v2" && doc.data) {
      doc.dataUrl = doc.dataUrl + doc.data;
    }
    return { ...doc, id:d.id };
  });
}

export async function addBorrowerDocument(
  uid: string,
  borrower: Record<string, any>,
  { docName, dataUrl, userEmail = "" }: { docName: string; dataUrl: string; userEmail?: string }
): Promise<string> {
  requireAccount(uid);
  if (!borrower?.id || borrower.isDeleted) throw new Error("अवैध किंवा काढलेले ग्राहक खाते.");
  const cleanName = String(docName || "").trim();
  const cleanUrl = String(dataUrl || "").trim();
  if (!cleanName || !cleanUrl) throw new Error("कृपया कागदपत्राचे नाव व वैध फाईल निवडा.");
  if (!/^data:(?:image\/(png|jpe?g|webp)|application\/pdf);base64,[a-zA-Z0-9+/=\s]+$/i.test(cleanUrl)) {
    throw new Error("कागदपत्र फक्त वैध PNG, JPEG, WebP किंवा PDF फॉरमॅटमध्येच अपलोड करा.");
  }
  if (cleanUrl.length > 350_000) {
    throw new Error("कागदपत्र फाईल साईझ कमाल 250 KB पर्यंत मर्यादित आहे. कृपया फोटो लहान करून अपलोड करा.");
  }
  const paths = getUserPaths(uid);
  const payload = { docName: cleanName, dataUrl: cleanUrl, uploadedAt: new Date().toISOString() };
  assertSafeFirestorePayload(payload);
  const ref = await paths.borrowerDocs(borrower.id).add(payload);
  await paths.ledgerRevision.set({ version: crypto.randomUUID() }, { merge: true }).catch((e: unknown) => {
    console.warn("Revision bump warning:", e);
  });
  await appendAuditLog(uid, "DOC_ADDED", `${borrower.name || borrower.id}: ${cleanName}`, userEmail);
  return ref.id;
}

export async function deleteBorrowerDocument(uid: string, borrower: Record<string, any>, docId: string, docName = "", userEmail = ""): Promise<void> {
  requireAccount(uid);
  if (!borrower?.id || !docId) throw new Error("अवैध कागदपत्र ID.");
  const paths = getUserPaths(uid);
  await paths.borrowerDocs(borrower.id).doc(docId).delete();
  await paths.ledgerRevision.set({ version: crypto.randomUUID() }, { merge: true }).catch((e: unknown) => {
    console.warn("Revision bump warning:", e);
  });
  await appendAuditLog(uid, "DOC_DELETED", `${borrower.name || borrower.id}: ${docName || docId}`, userEmail);
}

// Versioned paper records are part of the existing full documents backup.
// Never write to the borrower, its payments, the cashbook or month archives.
export async function saveLoanPaper(uid: string, b: Record<string, any>, payload: string, dataUrl: string, active: () => boolean) {
  requireAccount(uid);
  if (!b.id || !active() || payload.length > 40000 || dataUrl.length > 670000 ||
      (dataUrl && !/^data:(application\/pdf|image\/(png|jpeg|webp));base64,[a-zA-Z0-9+/=]+$/.test(dataUrl))) throw Error("Invalid paper");
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify([payload, dataUrl])));
  const id = "paper1_" + Array.from(new Uint8Array(hash), x => x.toString(16).padStart(2, "0")).join("");
  const paths = getUserPaths(uid), ref = paths.borrowerDocs(b.id).doc(id);
  const saved = await db.runTransaction(async (tx: any) => {
    const account = await tx.get(paths.borrowerDoc(b.id));
    const existing = await tx.get(ref);
    requireAccount(uid);
    if (!active() || !account.exists || account.data().isDeleted) throw Error("Inactive account");
    assertNoVersionConflict(b, account.data());
    if (existing.exists) return false;
    // Keep the entire signed document atomic within the two existing bounded fields.
    const file = dataUrl.length > 350000
      ? {docName:"Loan papers v2",dataUrl:dataUrl.slice(0,340000),data:dataUrl.slice(340000)}
      : {docName:"Loan papers v1",dataUrl};
    tx.set(ref, {...file, payload, uploadedAt:new Date().toISOString()});
    writeAtomicAuditLog(tx, uid, "DOC_ADDED", b.id + " / " + id);
    return true;
  });
  // Managed accounts restrict revision writes. Use the same best-effort hint as other attachments.
  if (saved && active()) await paths.ledgerRevision.set({version:crypto.randomUUID()}, {merge:true})
    .catch(() => console.warn("Document backup revision hint unavailable"));
  return saved;
}
