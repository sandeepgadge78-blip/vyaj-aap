// व्याज Infinity X - Closed Month Immutability & Revision Guard (src-ts/data/month-control.ts)
import { protectedOperation } from "./trusted.js";
import { db, getUserPaths } from "../core/firebase.js";
import { getIstCurrentYm } from "../core/ledger-v16.js";
import { buildMonthReport } from "../core/store.js";
import { getPendingTxList } from "./offline-queue.js";
import { requireAccount, writeAtomicAuditLog } from "./account-image.js";
const validMonth = /^\d{4}-(0[1-9]|1[0-2])$/;
export const revisionRef = (uid) => getUserPaths(uid).root.collection("meta").doc("ledgerRevision");
export async function readMonthlyArchive(uid, ym) {
    requireAccount(uid);
    if (!validMonth.test(String(ym || "")))
        throw new Error("महिना अवैध आहे.");
    const snap = await getUserPaths(uid).monthlyArchives.doc(ym).get();
    return snap.exists ? snap.data() : null;
}
export async function guardMonths(tx, uid, months) {
    requireAccount(uid);
    const paths = getUserPaths(uid);
    for (const ym of new Set(months.filter((m) => Boolean(m)))) {
        if (!validMonth.test(ym))
            throw new Error("महिना अवैध आहे.");
        if ((await tx.get(paths.monthlyArchives.doc(ym))).data()?.closed)
            throw new Error(ym + " बंद आहे. दुरुस्ती खुल्या महिन्यात नोंदवा.");
    }
    tx.set(revisionRef(uid), { version: crypto.randomUUID() }, { merge: true });
}
export const closeMonth = protectedOperation("closeMonth", closeMonthLocal);
async function closeMonthLocal(uid, ym) {
    requireAccount(uid);
    if (!validMonth.test(ym) || ym > getIstCurrentYm())
        throw new Error("योग्य महिना निवडा.");
    const g = globalThis;
    if (!g.__vyajServer && (await getPendingTxList(uid, { strict: true })).length) {
        throw new Error("आधी या डिव्हाइसवरील ऑफलाइन नोंदी Sync करा.");
    }
    const paths = getUserPaths(uid);
    const ref = paths.monthlyArchives.doc(ym);
    const source = { source: "server" };
    const revision = (await revisionRef(uid).get(source)).data()?.version;
    const chunkRef = paths.root?.collection?.("cashbookChunks")?.doc?.(ym);
    const [bs, us, cb, chunkSnap] = await Promise.all([
        paths.borrowers.get(source),
        paths.udhaari.get(source),
        paths.cashbook.get(source),
        chunkRef ? chunkRef.get(source) : Promise.resolve(null)
    ]);
    const rows = (snap) => snap.docs.map((x) => ({ ...x.data(), id: x.id }));
    const report = buildMonthReport({ borrowers: rows(bs), udhaari: rows(us) }, ym);
    const mergedCb = new Map();
    for (const e of cb.data()?.entries || []) {
        if (e && (e.ym === ym || String(e.date || "").slice(0, 7) === ym) && e.id)
            mergedCb.set(e.id, e);
    }
    if (chunkSnap?.exists && !Array.isArray(chunkSnap.data()?.entries)) {
        throw new Error("कॅशबुक अपूर्ण आहे. महिना बंद केला नाही.");
    }
    const chunkRows = chunkSnap?.exists && Array.isArray(chunkSnap.data()?.entries) ? chunkSnap.data().entries : [];
    for (const e of chunkRows) {
        if (e && (e.ym === ym || String(e.date || "").slice(0, 7) === ym) && e.id)
            mergedCb.set(e.id, e);
    }
    const cashbookEntries = Array.from(mergedCb.values());
    const statement = {
        ym,
        closed: true,
        archivedAt: new Date().toISOString(),
        summary: report.summary,
        records: report.rows.map(({ b, ledger }) => ({
            id: b.id,
            name: b.name || "",
            principal: ledger.principal,
            monthlyInterest: ledger.monthlyInterest,
            collectedInMonth: ledger.collectedInMonth,
            totalPayable: ledger.totalPayable
        })),
        udhaari: report.udhaari.rows.map((u) => ({
            id: u.id,
            name: u.name || "",
            amount: Number(u.amtP) / 100,
            paid: Number(u.paidP) / 100,
            remaining: Number(u.remP) / 100,
            uncertain: u.uncertain
        })),
        cashbook: cashbookEntries
    };
    return db.runTransaction(async (tx) => {
        const existing = (await tx.get(ref)).data();
        if (existing?.closed)
            return existing;
        if ((await tx.get(revisionRef(uid))).data()?.version !== revision)
            throw new Error("नोंदी बदलल्या. स्टेटमेंट पुन्हा तपासा.");
        tx.set(ref, statement);
        tx.set(revisionRef(uid), { version: crypto.randomUUID() }, { merge: true });
        writeAtomicAuditLog(tx, uid, "MONTH_CLOSED", ym + " महिना बंद केला");
        return statement;
    });
}
