// Vyaj Hishob Vahi v4.0 - Enterprise Loan Products, KYC/Guarantors & Double-Entry Accounting Repo (src-ts/data/enterprise-products-repo.ts)
// Layer: data (Spark + Blaze compatible; accounting entries sharded monthly to prevent 1 MiB overflow)
import { db, getUserPaths } from "../core/firebase.js";
import { validateKycProfileInput } from "../core/kyc-engine.js";
import { buildJournalEntry } from "../core/accounting-engine.js";
import { getIstCurrentYm, toPaise, paiseToRupees, getIstTodayIso } from "../core/ledger-v16.js";
import { assertSafeFirestorePayload } from "../core/financial-validator.js";
import { requireAccount, writeAtomicAuditLog } from "./account-image.js";
import { createTxId } from "./offline-queue.js";
function col(uid, name) {
    return getUserPaths(uid).root.collection(name);
}
export async function fetchLoanProducts(uid) {
    requireAccount(uid);
    const snap = await col(uid, "loanProducts").get();
    return snap.docs
        .map((d) => ({ ...d.data(), id: d.id }))
        .filter((x) => !x.isDeleted)
        .sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")));
}
export async function saveLoanProduct(uid, productObj, userEmail = "") {
    requireAccount(uid);
    const id = String(productObj?.id || createTxId("lp"));
    const docData = { ...productObj, id, updatedAt: new Date().toISOString() };
    assertSafeFirestorePayload(docData);
    await db.runTransaction(async (tx) => {
        tx.set(col(uid, "loanProducts").doc(id), docData, { merge: true });
        writeAtomicAuditLog(tx, uid, "LOAN_PRODUCT_SAVED", `कर्ज उत्पादन (${docData.productType}): ${docData.customerName} ₹${docData.principal}`, userEmail);
    });
    return docData;
}
export async function markProductInstallmentPaid(uid, productId, installmentNo, paidAmount, userEmail = "") {
    requireAccount(uid);
    const amtP = toPaise(paidAmount || 0);
    if (amtP <= 0n)
        throw new Error("वैध हप्ता रक्कम टाका.");
    const ref = col(uid, "loanProducts").doc(String(productId));
    return db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        if (!snap.exists)
            throw new Error("कर्ज खाते सापडले नाही.");
        const data = snap.data();
        const sched = Array.isArray(data.schedule) ? [...data.schedule] : [];
        const idx = sched.findIndex((r) => Number(r.installmentNo) === Number(installmentNo));
        if (idx === -1)
            throw new Error("हप्ता क्रमांक सापडला नाही.");
        const row = { ...sched[idx] };
        const dueP = toPaise(row.emi ?? row.amount ?? 0);
        const nextPaidP = toPaise(row.paidAmount || 0) + amtP;
        row.paidAmount = paiseToRupees(nextPaidP);
        row.paidDate = getIstTodayIso();
        row.status = nextPaidP >= dueP ? "paid" : "partial";
        sched[idx] = row;
        const allPaid = sched.every((r) => r.status === "paid");
        const nextStage = allPaid ? "closed" : (data.stage || "disbursed");
        const patch = { schedule: sched, stage: nextStage, updatedAt: new Date().toISOString() };
        assertSafeFirestorePayload(patch);
        tx.update(ref, patch);
        writeAtomicAuditLog(tx, uid, "PRODUCT_INSTALLMENT_PAID", `${data.customerName} हप्ता #${installmentNo} जमा ₹${paiseToRupees(amtP)}`, userEmail);
        return { ...data, ...patch };
    });
}
export async function advanceLoanOriginationStage(uid, productId, nextStage, note = "", userEmail = "") {
    requireAccount(uid);
    const allowed = ["applied", "under_review", "approved", "disbursed", "rejected", "closed"];
    if (!allowed.includes(nextStage))
        throw new Error("अवैध कर्ज टप्पा.");
    const ref = col(uid, "loanProducts").doc(String(productId));
    return db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        if (!snap.exists)
            throw new Error("कर्ज अर्ज सापडला नाही.");
        const data = snap.data();
        const patch = {
            stage: nextStage,
            stageNote: String(note || "").trim(),
            updatedAt: new Date().toISOString(),
            ...(nextStage === "disbursed" ? { disbursedAt: new Date().toISOString() } : {})
        };
        tx.update(ref, patch);
        writeAtomicAuditLog(tx, uid, "LOAN_STAGE_CHANGED", `${data.customerName}: टप्पा ${data.stage} → ${nextStage}`, userEmail);
        return { ...data, ...patch };
    });
}
export async function fetchKycAndGuarantors(uid) {
    requireAccount(uid);
    const [kycSnap, guarSnap] = await Promise.all([
        col(uid, "kycProfiles").get(),
        col(uid, "guarantors").get()
    ]);
    return {
        kycProfiles: kycSnap.docs.map((d) => ({ ...d.data(), id: d.id })),
        guarantors: guarSnap.docs.map((d) => ({ ...d.data(), id: d.id }))
    };
}
export async function saveKycProfile(uid, rawInput, userEmail = "") {
    requireAccount(uid);
    const clean = validateKycProfileInput(rawInput);
    const id = String(rawInput.id || clean.customerId);
    const record = { ...clean, id };
    assertSafeFirestorePayload(record);
    await db.runTransaction(async (tx) => {
        tx.set(col(uid, "kycProfiles").doc(id), record, { merge: true });
        writeAtomicAuditLog(tx, uid, "KYC_PROFILE_SAVED", `KYC जतन: ${record.customerName} (${record.verificationStatus})`, userEmail);
    });
    return record;
}
export async function saveGuarantorProfile(uid, { id, name, mobile = "", address = "", occupation = "", relation = "", note = "" }, userEmail = "") {
    requireAccount(uid);
    const cleanName = String(name || "").trim();
    if (!cleanName)
        throw new Error("जामीनदाराचे नाव आवश्यक आहे.");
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
    await db.runTransaction(async (tx) => {
        tx.set(col(uid, "guarantors").doc(gid), record, { merge: true });
        writeAtomicAuditLog(tx, uid, "GUARANTOR_SAVED", `स्वतंत्र जामीनदार प्रोफाईल: ${cleanName}`, userEmail);
    });
    return record;
}
export async function fetchAccountingJournals(uid, ym = getIstCurrentYm()) {
    requireAccount(uid);
    const snap = await col(uid, "accountingLedger").get();
    const all = [];
    snap.docs.forEach((d) => {
        const entries = d.data()?.entries;
        if (Array.isArray(entries)) {
            entries.forEach((e) => {
                if (!ym || ym === "ALL" || e.ym === ym)
                    all.push(e);
            });
        }
    });
    return all.sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")));
}
export async function postJournalEntry(uid, { date, narration, lines }, userEmail = "") {
    requireAccount(uid);
    const jv = buildJournalEntry({ id: createTxId("jv"), date, narration, lines });
    assertSafeFirestorePayload(jv);
    const ref = col(uid, "accountingLedger").doc(jv.ym);
    await db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        const prev = snap.exists && Array.isArray(snap.data()?.entries) ? snap.data().entries : [];
        tx.set(ref, { ym: jv.ym, entries: [jv, ...prev], updatedAt: new Date().toISOString() }, { merge: true });
        writeAtomicAuditLog(tx, uid, "JOURNAL_POSTED", `डबल-एंट्री जर्नल ₹${jv.totalAmount}: ${jv.narration}`, userEmail);
    });
    return jv;
}
