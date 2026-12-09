// Vyaj Hishob Vahi v4.0 - Enterprise Loan Products, KYC/Guarantors & Double-Entry Accounting Repo (src-ts/data/enterprise-products-repo.ts)
// Layer: data (Spark + Blaze compatible; accounting entries sharded monthly to prevent 1 MiB overflow)

import { db, getUserPaths } from "../core/firebase.js";
import { validateKycProfileInput } from "../core/kyc-engine.js";
import { buildJournalEntry, type JournalEntry, type JournalLineInput } from "../core/accounting-engine.js";
import { getIstCurrentYm, toPaise, paiseToRupees, getIstTodayIso } from "../core/ledger-v16.js";
import { assertSafeFirestorePayload, assertNoVersionConflict } from "../core/financial-validator.js";
import { requireAccount, writeAtomicAuditLog } from "./account-image.js";
import { guardMonths } from "./month-control.js";
import { createTxId } from "./offline-queue.js";

function col(uid: string, name: string) {
  return getUserPaths(uid).root.collection(name);
}

export async function fetchLoanProducts(uid: string): Promise<Array<Record<string, any>>> {
  requireAccount(uid);
  const snap = await col(uid, "loanProducts").get();
  return snap.docs
    .map((d: any) => ({ ...d.data(), id: d.id }))
    .filter((x: any) => !x.isDeleted)
    .sort((a: any, b: any) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")));
}

export async function saveLoanProduct(uid: string, productObj: Record<string, any>, userEmail = ""): Promise<Record<string, any>> {
  requireAccount(uid);
  const id = String(productObj?.id || createTxId("lp"));
  const startYm = String(productObj?.startDate || getIstTodayIso()).slice(0, 7);
  const docData: Record<string, any> = { ...productObj, id, updatedAt: new Date().toISOString() };
  assertSafeFirestorePayload(docData);
  const ref = col(uid, "loanProducts").doc(id);
  await db.runTransaction(async (tx: any) => {
    const existing = await tx.get(ref);
    await guardMonths(tx, uid, /^\d{4}-\d{2}$/.test(startYm) ? [startYm] : []);
    const nextDocVersion = Number((existing.exists ? existing.data()?.docVersion : 0) || 0) + 1;
    tx.set(ref, { ...docData, docVersion: nextDocVersion }, { merge: true });
    writeAtomicAuditLog(tx, uid, "LOAN_PRODUCT_SAVED", `कर्ज उत्पादन (${docData.productType}): ${docData.customerName} ₹${docData.principal}`, userEmail);
  });
  return docData;
}

export async function markProductInstallmentPaid(
  uid: string,
  productId: string,
  installmentNo: number,
  paidAmount: number | string,
  userEmail = "",
  opts: { txId?: string; docVersion?: number } = {}
): Promise<Record<string, any>> {
  requireAccount(uid);
  const amtP = toPaise(paidAmount || 0);
  if (amtP <= 0n) throw new Error("वैध हप्ता रक्कम टाका.");
  const cleanTxId = String(opts?.txId || createTxId("epay"));
  const payYm = getIstCurrentYm();
  const ref = col(uid, "loanProducts").doc(String(productId));
  return db.runTransaction(async (tx: any) => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw new Error("कर्ज खाते सापडले नाही.");
    const data = snap.data();
    if (data.isDeleted || data.stage === "closed" || data.stage === "rejected") {
      throw new Error("हे कर्ज खाते बंद/नाकारलेले आहे.");
    }
    if (opts?.docVersion !== undefined) {
      assertNoVersionConflict({ docVersion: opts.docVersion } as any, data);
    }
    const sched: Array<Record<string, any>> = Array.isArray(data.schedule) ? [...data.schedule] : [];
    const idx = sched.findIndex((r) => Number(r.installmentNo) === Number(installmentNo));
    if (idx === -1) throw new Error("हप्ता क्रमांक सापडला नाही.");
    const row = { ...sched[idx] };
    const processedTxIds: string[] = Array.isArray(row.processedTxIds) ? row.processedTxIds : [];
    if (processedTxIds.includes(cleanTxId)) {
      return { ...data, status: "duplicate", duplicate: true };
    }
    if (row.status === "paid") {
      throw new Error("हा हप्ता आधीच पूर्ण जमा आहे.");
    }
    const dueP = toPaise(row.emi ?? row.amount ?? 0);
    const nextPaidP = toPaise(row.paidAmount || 0) + amtP;
    if (dueP > 0n && nextPaidP > dueP) {
      throw new Error(`हप्त्यापेक्षा जास्त रक्कम स्वीकारता येत नाही (कमाल शिल्लक ₹${paiseToRupees(dueP - toPaise(row.paidAmount || 0))}).`);
    }
    await guardMonths(tx, uid, [payYm]);
    row.paidAmount = paiseToRupees(nextPaidP);
    row.paidDate = getIstTodayIso();
    row.status = nextPaidP >= dueP ? "paid" : "partial";
    row.processedTxIds = [...processedTxIds, cleanTxId].slice(-100);
    sched[idx] = row;
    const allPaid = sched.every((r) => r.status === "paid");
    const nextStage = allPaid ? "closed" : (data.stage || "disbursed");
    const patch = {
      schedule: sched,
      stage: nextStage,
      docVersion: Number(data.docVersion || 0) + 1,
      updatedAt: new Date().toISOString()
    };
    assertSafeFirestorePayload(patch);
    tx.update(ref, patch);
    writeAtomicAuditLog(tx, uid, "PRODUCT_INSTALLMENT_PAID", `${data.customerName} हप्ता #${installmentNo} जमा ₹${paiseToRupees(amtP)}`, userEmail);
    return { ...data, ...patch, status: "committed", txId: cleanTxId };
  });
}

export async function advanceLoanOriginationStage(
  uid: string,
  productId: string,
  nextStage: string,
  note = "",
  userEmail = ""
): Promise<Record<string, any>> {
  requireAccount(uid);
  const allowed = ["applied", "under_review", "approved", "disbursed", "rejected", "closed"];
  if (!allowed.includes(nextStage)) throw new Error("अवैध कर्ज टप्पा.");
  const ref = col(uid, "loanProducts").doc(String(productId));
  return db.runTransaction(async (tx: any) => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw new Error("कर्ज अर्ज सापडला नाही.");
    const data = snap.data();
    if (data.stage === "closed" || data.stage === "rejected") {
      throw new Error("बंद किंवा नाकारलेल्या अर्जाचा टप्पा बदलता येत नाही.");
    }
    await guardMonths(tx, uid, [getIstCurrentYm()]);
    const patch = {
      stage: nextStage,
      stageNote: String(note || "").trim(),
      docVersion: Number(data.docVersion || 0) + 1,
      updatedAt: new Date().toISOString(),
      ...(nextStage === "disbursed" ? { disbursedAt: new Date().toISOString() } : {})
    };
    tx.update(ref, patch);
    writeAtomicAuditLog(tx, uid, "LOAN_STAGE_CHANGED", `${data.customerName}: टप्पा ${data.stage} → ${nextStage}`, userEmail);
    return { ...data, ...patch };
  });
}

export async function fetchKycAndGuarantors(uid: string): Promise<{
  kycProfiles: Array<Record<string, any>>;
  guarantors: Array<Record<string, any>>;
}> {
  requireAccount(uid);
  const [kycSnap, guarSnap] = await Promise.all([
    col(uid, "kycProfiles").get(),
    col(uid, "guarantors").get()
  ]);
  return {
    kycProfiles: kycSnap.docs.map((d: any) => ({ ...d.data(), id: d.id })),
    guarantors: guarSnap.docs.map((d: any) => ({ ...d.data(), id: d.id }))
  };
}

export async function saveKycProfile(uid: string, rawInput: Record<string, any>, userEmail = "") {
  requireAccount(uid);
  const clean = validateKycProfileInput(rawInput);
  const id = String(rawInput.id || clean.customerId);
  const record = { ...clean, id };
  assertSafeFirestorePayload(record);
  await db.runTransaction(async (tx: any) => {
    tx.set(col(uid, "kycProfiles").doc(id), record, { merge: true });
    writeAtomicAuditLog(tx, uid, "KYC_PROFILE_SAVED", `KYC जतन: ${record.customerName} (${record.verificationStatus})`, userEmail);
  });
  return record;
}

export async function saveGuarantorProfile(
  uid: string,
  { id, name, mobile = "", address = "", occupation = "", relation = "", note = "" }: {
    id?: string;
    name: string;
    mobile?: string;
    address?: string;
    occupation?: string;
    relation?: string;
    note?: string;
  },
  userEmail = ""
) {
  requireAccount(uid);
  const cleanName = String(name || "").trim();
  if (!cleanName) throw new Error("जामीनदाराचे नाव आवश्यक आहे.");
  const gid = String(id || createTxId("gr"));
  const record = {
    id: gid,
    name: cleanName,
    mobile: String(mobile || "").replace(/\D/g, "").slice(-10),
    address: String(address || "").trim(),
    occupation: String(occupation || "").trim(),
    relation: String(relation || "").trim(),
    note: String(note || "").trim(),
    updatedAt: new Date().toISOString()
  };
  assertSafeFirestorePayload(record);
  await db.runTransaction(async (tx: any) => {
    tx.set(col(uid, "guarantors").doc(gid), record, { merge: true });
    writeAtomicAuditLog(tx, uid, "GUARANTOR_SAVED", `स्वतंत्र जामीनदार प्रोफाईल: ${cleanName}`, userEmail);
  });
  return record;
}

export async function fetchAccountingJournals(uid: string, ym = getIstCurrentYm()): Promise<JournalEntry[]> {
  requireAccount(uid);
  if (ym && ym !== "ALL" && /^\d{4}-(0[1-9]|1[0-2])$/.test(ym)) {
    const docSnap = await col(uid, "accountingLedger").doc(ym).get();
    const entries = docSnap.exists && Array.isArray(docSnap.data()?.entries) ? docSnap.data().entries : [];
    return [...entries].sort((a: JournalEntry, b: JournalEntry) => String(b.date || "").localeCompare(String(a.date || "")));
  }
  const snap = await col(uid, "accountingLedger").get();
  const all: JournalEntry[] = [];
  snap.docs.forEach((d: any) => {
    const entries = d.data()?.entries;
    if (Array.isArray(entries)) {
      entries.forEach((e: JournalEntry) => {
        if (!ym || ym === "ALL" || e.ym === ym) all.push(e);
      });
    }
  });
  return all.sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")));
}

export async function postJournalEntry(
  uid: string,
  { date, narration, lines }: { date?: string; narration: string; lines: JournalLineInput[] },
  userEmail = ""
): Promise<JournalEntry> {
  requireAccount(uid);
  const jv = buildJournalEntry({ id: createTxId("jv"), date, narration, lines });
  assertSafeFirestorePayload(jv);
  const ref = col(uid, "accountingLedger").doc(jv.ym);
  await db.runTransaction(async (tx: any) => {
    const snap = await tx.get(ref);
    await guardMonths(tx, uid, [jv.ym]);
    const prev = snap.exists && Array.isArray(snap.data()?.entries) ? snap.data().entries : [];
    tx.set(ref, { ym: jv.ym, entries: [jv, ...prev], updatedAt: new Date().toISOString() }, { merge: true });
    writeAtomicAuditLog(tx, uid, "JOURNAL_POSTED", `डबल-एंट्री जर्नल ₹${jv.totalAmount}: ${jv.narration}`, userEmail);
  });
  return jv;
}
