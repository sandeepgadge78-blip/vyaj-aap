// व्याज Infinity X - पावती पुस्तिका, दैनंदिन ताळमेळ व सुरक्षित दुरुस्ती (src-ts/data/receipt-book.ts)
import { protectedOperation } from "./trusted.js";
import { db, getUserPaths } from "../core/firebase.js";
import { projectInterestWaiver, toPaise, paiseToRupees, getIstParts, getIstTodayIso, getIstCurrentYm, extractYm, computeBorrowerLedger } from "../core/ledger-v16.js";
import { hasServerDuplicateTx, buildNextProcessedTxIds, assertSafeFirestorePayload } from "../core/financial-validator.js";
import { requireAccount, writeAtomicAuditLog } from "./account-image.js";
import { guardMonths } from "./month-control.js";
import { buildPaymentAllocationPayload, computeTouchedMonths } from "./borrowers-repo.js";
function entryDay(raw) {
    if (typeof raw === "string" && /^\d{4}-\d{2}-\d{2}$/.test(raw))
        return raw;
    const obj = raw;
    const d = obj?.toDate?.() || new Date(raw);
    return raw && Number.isFinite(d.getTime()) ? getIstParts(d).isoDate : "";
}
export function listReceipts(data) {
    const receipts = [];
    for (const [kind, accounts] of [["borrower", data?.borrowers || []], ["udhaari", data?.udhaari || []]]) {
        for (const account of accounts) {
            if (!account || account.isDeleted)
                continue;
            const changes = account.receiptCorrections || [];
            const payments = (kind === "borrower" ? account.paymentHistory : account.payments) || [];
            for (const [index, p] of payments.entries()) {
                if (!p || p.type === "PAYMENT_REVERSAL" || p.adjustmentOf || changes.some((c) => c.id === p.id))
                    continue;
                const amount = p.originalAmount ?? p.amount;
                if (toPaise(amount) <= 0n)
                    continue;
                const id = p.txId || p.id || "";
                const key = [kind, account.id, id || "legacy-" + index].join("/");
                const mode = p.mode || "अज्ञात";
                const corrections = changes.filter((c) => c.originalId === id);
                receipts.push({
                    key, kind, accountId: account.id, name: account.name, id, date: entryDay(p.ts || p.date),
                    ym: p.ym, mode, amount, balanceAfter: p.balanceAfter, corrections,
                    currentAmount: corrections.at(-1)?.newAmount ?? amount,
                    canCorrect: !!id && !p.isReversed && !account.isDeleted && account.accountStatus !== "closed" && !account.convertedToBorrowerId && account.status !== "converted" && mode !== "Advance Wallet"
                });
                if (p.isReversed && p.reversedAt) {
                    receipts.push({
                        key: key + "/reset", id, name: account.name, date: entryDay(p.reversedAt), mode,
                        amount: -Number(amount), reason: p.reversalReason || "महिन्याची जमा रद्द"
                    });
                }
            }
            for (const c of changes) {
                receipts.push({
                    ...c, key: [kind, account.id, c.id].join("/"), date: entryDay(c.date),
                    name: account.name, amount: c.delta, reason: c.reason
                });
            }
        }
    }
    return receipts.sort((a, b) => b.date.localeCompare(a.date) || a.key.localeCompare(b.key));
}
export function reconcileDay(data, date) {
    const receipts = listReceipts(data).filter((r) => r.date === date && r.mode !== "Advance Wallet");
    const entries = (data?.cashbook || []).filter((e) => e.date === date);
    const modes = [...new Set(["Cash", "UPI", "Bank", ...receipts.map((r) => r.mode), ...entries.map((e) => e.mode || "अज्ञात")])];
    const isLinkedRefundOut = (e) => {
        const rk = String(e.receiptKey || "");
        return Boolean(rk) && !rk.startsWith("udhaari_out/") && !rk.startsWith("DEBIT/");
    };
    const signedPaise = (n) => {
        const v = Number(n || 0);
        return Number.isFinite(v) && v < 0 ? -toPaise(-v) : toPaise(n);
    };
    const totals = modes.map((mode) => {
        const collected = receipts.filter((r) => r.mode === mode).reduce((s, r) => s + signedPaise(r.amount), 0n);
        const booked = entries.filter((e) => (e.mode || "अज्ञात") === mode && (e.type !== "out" || isLinkedRefundOut(e)))
            .reduce((s, e) => s + (e.type === "out" ? -1n : 1n) * toPaise(e.amount), 0n);
        return { mode, collected: paiseToRupees(collected), booked: paiseToRupees(booked), difference: paiseToRupees(collected - booked) };
    });
    return { totals, receipts, entries };
}
export const correctReceipt = protectedOperation("correctReceipt", correctReceiptLocal);
// Different operation name makes older deployed Functions fail closed instead of
// silently ignoring the AI's mandatory optimistic concurrency proof.
export const correctReceiptAtRevision = protectedOperation("correctReceiptAtRevision", async (uid, receipt, revised, reason, userEmail = "") => {
    if (receipt?.kind !== "borrower" || !Number.isSafeInteger(receipt.expectedDocVersion) ||
        receipt.expectedDocVersion < 0)
        throw new Error("वैध खाते आवृत्ती आवश्यक आहे.");
    return correctReceiptLocal(uid, receipt, revised, reason, userEmail);
});
async function correctReceiptLocal(uid, receipt, revised, reason, userEmail = "") {
    requireAccount(uid);
    const reasonText = String(reason || "").trim();
    if (!reasonText || revised === "" || revised === null || !Number.isFinite(Number(revised)) || Number(revised) < 0)
        throw new Error("योग्य रक्कम आणि दुरुस्तीचे कारण लिहा.");
    const date = new Date().toISOString(), id = "adj_" + crypto.randomUUID();
    const paths = getUserPaths(uid);
    const isLoan = receipt.kind === "borrower";
    const ref = isLoan ? paths.borrowerDoc(receipt.accountId) : paths.udhaariDoc(receipt.accountId);
    const payRef = isLoan ? paths.borrowerPaymentDoc(receipt.accountId, id) : null;
    const res = await db.runTransaction(async (tx) => {
        const [snap, paySnap] = await Promise.all([tx.get(ref), payRef ? tx.get(payRef) : Promise.resolve(null)]);
        if (paySnap?.exists)
            throw new Error("पावती दुरुस्ती ID आधीच वापरला आहे.");
        const live = snap.data();
        if (!live || live.isDeleted || live.accountStatus === "closed" || live.convertedToBorrowerId || live.status === "converted") {
            throw new Error("खाते उपलब्ध नाही किंवा बंद/वर्ग केलेले आहे.");
        }
        if (receipt.expectedDocVersion !== undefined &&
            (!Number.isSafeInteger(receipt.expectedDocVersion) ||
                Number(live.docVersion || 0) !== receipt.expectedDocVersion)) {
            throw new Error("खाते बदलले आहे. नवीन प्रिव्ह्यू आवश्यक आहे.");
        }
        if (hasServerDuplicateTx(live, id))
            throw new Error("पावती दुरुस्ती ID आधीच वापरला आहे.");
        const rows = (isLoan ? live.paymentHistory : live.payments) || [];
        const original = rows.find((p) => (p.txId || p.id) === receipt.id);
        if (!receipt.id || !original || original.isReversed || original.mode === "Advance Wallet")
            throw new Error("मूळ पावती तपासा.");
        const ym = extractYm(original.ym || original.date) || getIstCurrentYm();
        const changes = live.receiptCorrections || [];
        const previous = changes.filter((c) => c.originalId === receipt.id).at(-1)?.newAmount ?? original.amount;
        if (toPaise(previous) !== toPaise(receipt.currentAmount))
            throw new Error("पावती बदलली आहे. पुन्हा उघडा.");
        const delta = toPaise(revised) - toPaise(previous);
        if (!delta)
            throw new Error("रक्कम आधीच समान आहे.");
        const correction = {
            id, originalId: receipt.id, previousAmount: previous, newAmount: paiseToRupees(toPaise(revised)),
            delta: paiseToRupees(delta), reason: reasonText, date, ym, mode: original.mode || "अज्ञात"
        };
        let patch = {};
        let allocPayRecord = null;
        if (isLoan) {
            if (delta > 0n) {
                const ledger = computeBorrowerLedger(live, ym);
                const past = ledger.pastDuePaise < delta ? ledger.pastDuePaise : delta;
                const baseCustomCashP = toPaise(live.customCashPaid?.[ym]) + past;
                if (past)
                    patch["customCashPaid." + ym] = paiseToRupees(baseCustomCashP);
                if (delta > past) {
                    const preCustomBorrower = past
                        ? { ...live, customCashPaid: { ...(live.customCashPaid || {}), [ym]: paiseToRupees(baseCustomCashP) } }
                        : live;
                    const alloc = buildPaymentAllocationPayload(preCustomBorrower, {
                        targetYm: ym, amtPaise: delta - past,
                        safeMode: correction.mode, sendExtraToWallet: true, safeTxId: id, nowIso: date
                    });
                    Object.assign(patch, alloc.updatePayload);
                    if (past && alloc.updatePayload["customCashPaid." + ym] === undefined) {
                        patch["customCashPaid." + ym] = paiseToRupees(baseCustomCashP);
                    }
                    allocPayRecord = alloc.paymentRecord;
                }
            }
            else {
                patch["customPastDues." + ym] = paiseToRupees(toPaise(live.customPastDues?.[ym]) - delta);
            }
            patch[`paymentIds.${id}`] = true;
            if (!patch.processedTxIds) {
                patch.processedTxIds = buildNextProcessedTxIds(live, id);
            }
            if (!allocPayRecord) {
                allocPayRecord = {
                    id,
                    txId: id,
                    ym,
                    amount: correction.delta,
                    originalAmount: correction.delta,
                    mode: correction.mode,
                    type: "RECEIPT_CORRECTION",
                    adjustmentOf: receipt.id,
                    date,
                    ts: date
                };
            }
            patch.docVersion = Number(live.docVersion || 0) + 1;
            patch.touchedYms = computeTouchedMonths(live, { ...patch, receiptCorrections: [...changes, correction] }, [ym]);
            const projected = { ...live };
            for (const [k, v] of Object.entries(patch)) {
                const [field, month] = k.split(".");
                if (field === "paymentHistory")
                    continue;
                if (month)
                    projected[field] = { ...projected[field], [month]: field === "partialPayments" && typeof v === "object" ? 0 : v };
                else
                    projected[field] = v;
            }
            const after = computeBorrowerLedger(projected, ym);
            const netBalP = after.totalPayablePaise > after.walletBalancePaise
                ? after.totalPayablePaise - after.walletBalancePaise
                : 0n;
            correction.balanceAfter = paiseToRupees(netBalP);
        }
        else {
            const paid = toPaise(live.paidAmount ?? (live.status === "paid" ? live.amount : 0)) + delta, total = toPaise(live.amount);
            if (paid < 0n || paid > total)
                throw new Error("दुरुस्तीमुळे शिल्लक मर्यादेबाहेर जाते.");
            correction.balanceAfter = paiseToRupees(total - paid);
            patch = {
                paidAmount: paiseToRupees(paid),
                status: paid === total ? "paid" : paid ? "partial" : "pending",
                returnedDate: paid === total ? getIstTodayIso() : "",
                returnedYm: paid === total ? ym : "",
                [`paymentIds.${id}`]: true,
                touchedYms: [ym],
                payments: [...rows, { id, amount: correction.delta, date, ym, mode: correction.mode, adjustmentOf: receipt.id }]
            };
        }
        const fullUpdate = { ...patch, receiptCorrections: [...changes, correction], updatedAt: date };
        assertSafeFirestorePayload(fullUpdate);
        const guardList = patch.touchedYms?.length ? patch.touchedYms : [extractYm(correction.ym || date) || getIstCurrentYm()];
        await guardMonths(tx, uid, guardList);
        tx.update(ref, fullUpdate);
        if (allocPayRecord && payRef)
            tx.set(payRef, allocPayRecord);
        const accName = live.name || receipt.name || "";
        writeAtomicAuditLog(tx, uid, "RECEIPT_CORRECTED", `${accName} पावती दुरुस्ती ₹${correction.previousAmount} → ₹${correction.newAmount} (${reasonText})`, userEmail);
        return { correction, accountName: accName };
    });
    return res.correction;
}
export const waiveInterestAtRevision = protectedOperation("waiveInterestAtRevision", async (uid, accountId, ym, amountPaise, version, operationId, reason) => {
    requireAccount(uid);
    if (!/^[1-9]\d{0,13}$/.test(amountPaise) || !Number.isSafeInteger(version) || version < 0 ||
        typeof operationId !== "string" || !operationId.trim() || operationId.length > 300 ||
        typeof reason !== "string" || !reason.trim())
        throw new Error("माफीची नोंद अवैध आहे.");
    const ref = getUserPaths(uid).borrowerDoc(accountId);
    return db.runTransaction(async (tx) => {
        const live = (await tx.get(ref)).data();
        if (!live || Number(live.docVersion || 0) !== version)
            throw new Error("खाते बदलले आहे. नवीन प्रिव्ह्यू आवश्यक आहे.");
        const at = new Date().toISOString();
        const { lock } = projectInterestWaiver(live, ym, BigInt(amountPaise), operationId, reason, at);
        await guardMonths(tx, uid, [ym]);
        tx.update(ref, { [`v16InterestLocks.${ym}`]: lock, docVersion: version + 1, touchedYms: [ym], updatedAt: at });
        writeAtomicAuditLog(tx, uid, "INTEREST_WAIVED", `${accountId} ${ym} ${amountPaise} paise ${operationId}`, "");
        return { accountId, ym, amountPaise, operationId };
    });
});
