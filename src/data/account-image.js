// A logical copy of ledger data. A missing section in an older file means “not backed up”. (src-ts/data/account-image.ts)
import { auth, db, Timestamp, FieldValue, getUserPaths } from "../core/firebase.js";
import { getState, assertNotDemoSandbox, isDemoSandboxActive } from "../core/store.js";
export function buildAuditPayload(uid, action, details, userEmail = "") {
    const safeDetails = String(details || "");
    return {
        action,
        detail: safeDetails,
        details: safeDetails,
        ts: new Date().toISOString(),
        recordedAt: FieldValue.serverTimestamp(),
        by: uid,
        ...(userEmail ? { byEmail: userEmail } : {})
    };
}
export function writeAtomicAuditLog(tx, uid, action, details, userEmail = "") {
    const g = globalThis;
    if (!uid || g.__vyajServer)
        return null;
    assertNotDemoSandbox("ऑडिट नोंद");
    const id = typeof globalThis.crypto?.randomUUID === "function"
        ? `aud_${globalThis.crypto.randomUUID()}`
        : `aud_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
    const ref = getUserPaths(uid).auditLogs.doc(id);
    const payload = buildAuditPayload(uid, action, details, userEmail);
    tx.set(ref, payload);
    return payload;
}
export function requireAccount(uid) {
    assertNotDemoSandbox();
    if (!uid || auth.currentUser?.uid !== uid || isDemoSandboxActive()) {
        throw new Error("खाते बदलले आहे किंवा Demo मोड चालू आहे. पुन्हा उघडा.");
    }
}
export function stableJson(value) {
    return JSON.stringify(value, (_, item) => {
        if (!item || typeof item !== "object" || Array.isArray(item))
            return item;
        return Object.fromEntries(Object.keys(item).sort().map((key) => [key, item[key]]));
    });
}
export function portable(value) {
    if (Array.isArray(value))
        return value.map(portable);
    if (!value || typeof value !== "object")
        return value;
    if (value instanceof Date)
        return value.toISOString();
    const rec = value;
    if (value instanceof Timestamp)
        return { __vyajTimestamp: [rec.seconds, rec.nanoseconds] };
    const win = typeof window !== "undefined" ? window : undefined;
    if ((win?.firebase?.firestore?.Timestamp && value instanceof win.firebase.firestore.Timestamp) ||
        (typeof rec.seconds === "number" && typeof rec.nanoseconds === "number" && typeof rec.toDate === "function")) {
        return { __vyajTimestamp: [rec.seconds, rec.nanoseconds] };
    }
    if (Object.getPrototypeOf(value) !== Object.prototype || "__vyajTimestamp" in value)
        throw new Error("नोंदीत असमर्थित डेटा प्रकार आहे. बॅकअप थांबवला.");
    const obj = value;
    return Object.fromEntries(Object.keys(obj).sort().map((k) => [k, portable(obj[k])]));
}
export function unpack(value) {
    if (Array.isArray(value))
        return value.map(unpack);
    if (!value || typeof value !== "object")
        return value;
    const obj = value;
    if (Object.hasOwn(obj, "__vyajTimestamp")) {
        const t = obj.__vyajTimestamp;
        if (Object.keys(obj).length !== 1 || !Array.isArray(t) || t.length !== 2 ||
            !Number.isInteger(t[0]) || !Number.isInteger(t[1]) || t[0] < -62135596800 ||
            t[0] > 253402300799 || t[1] < 0 || t[1] >= 1000000000)
            throw new Error("बॅकअपमधील टाइमस्टॅम्प अवैध आहे.");
        const [s, n] = t;
        return new Timestamp(s, n);
    }
    return Object.fromEntries(Object.entries(obj).map(([k, v]) => [k, unpack(v)]));
}
export const V4_COLLECTION_NAMES = [
    "cashbookChunks",
    "loanProducts",
    "kycProfiles",
    "guarantors",
    "teamMembers",
    "branches",
    "approvalQueue",
    "agentCollections",
    "accountingLedger"
];
export async function readAccountImage(uid) {
    requireAccount(uid);
    const paths = getUserPaths(uid);
    const source = { source: "server" };
    const revision = paths.ledgerRevision || paths.root.collection("meta").doc("ledgerRevision");
    const version = (await revision.get(source)).data()?.version;
    const readList = async (ref) => (await ref.get(source)).docs.map((d) => ({ ...portable(d.data()), id: d.id }));
    const safeCol = (name) => paths.root?.collection?.(name);
    const safeMeta = (name) => paths.root?.collection?.("meta")?.doc?.(name);
    const readSafeList = async (name) => {
        const col = safeCol(name);
        if (!col)
            return [];
        try {
            return await readList(col);
        }
        catch {
            return [];
        }
    };
    const readSafeDoc = async (name) => {
        const docRef = safeMeta(name);
        if (!docRef)
            return null;
        try {
            const snap = await docRef.get(source);
            return snap?.exists ? portable(snap.data()) : null;
        }
        catch {
            return null;
        }
    };
    const [borrowers, udhaari, cb, root, settings, statements, cashbookChunks, loanProducts, kycProfiles, guarantors, teamMembers, branches, approvalQueue, agentCollections, accountingLedger, capitalLedger, cloudIntegrations] = await Promise.all([
        readList(paths.borrowers), readList(paths.udhaari), paths.cashbook.get(source),
        paths.root.get(source), paths.appSettings.get(source), readList(paths.monthlyArchives),
        ...V4_COLLECTION_NAMES.map((n) => readSafeList(n)),
        readSafeDoc("capitalLedger"),
        readSafeDoc("cloudIntegrations")
    ]);
    const documents = [];
    for (const b of borrowers) {
        for (const doc of await readList(paths.borrowerDocs(String(b.id))))
            documents.push({ borrowerId: String(b.id), doc });
    }
    requireAccount(uid);
    if ((await revision.get(source)).data()?.version !== version)
        throw new Error("बॅकअप घेताना नोंदी बदलल्या. पुन्हा प्रयत्न करा.");
    const d = root.data() || {};
    const cleanBiz = (d.bizProfile ? portable(d.bizProfile) : {});
    return {
        ownerUid: uid, format: 4, borrowers, udhaari, documents, statements,
        cashbook: portable(cb.data()?.entries || []),
        profile: { ...cleanBiz, selfWaNumber: d.selfWaNumber || "", webhookUrl: d.webhookUrl || "", upiId: cleanBiz?.upiId || d.selfUpiId || "" },
        settings: settings.exists ? portable(settings.data()) : null,
        cashbookChunks,
        loanProducts,
        kycProfiles,
        guarantors,
        teamMembers,
        branches,
        approvalQueue,
        agentCollections,
        accountingLedger,
        capitalLedger,
        cloudIntegrations
    };
}
export function localAccountImage(uid) {
    requireAccount(uid);
    const st = getState();
    if (st.user?.uid !== uid)
        throw new Error("खाते लोड होत आहे.");
    return {
        ownerUid: uid, partial: true, ...portable({
            borrowers: st.borrowers, udhaari: st.udhaari, cashbook: st.cashbook,
            profile: st.profile, settings: st.settings
        })
    };
}
export async function wipeAccountCloudData(uid) {
    requireAccount(uid);
    const paths = getUserPaths(uid);
    const refsToDelete = [];
    const borSnap = await paths.borrowers.get().catch(() => null);
    if (borSnap && Array.isArray(borSnap.docs)) {
        for (const d of borSnap.docs) {
            const paySnap = await paths.borrowerPayments(d.id).get().catch(() => null);
            if (paySnap?.docs)
                paySnap.docs.forEach((p) => refsToDelete.push(p.ref));
            const docSnap = await paths.borrowerDocs(d.id).get().catch(() => null);
            if (docSnap?.docs)
                docSnap.docs.forEach((dd) => refsToDelete.push(dd.ref));
            refsToDelete.push(d.ref);
        }
    }
    const colNames = [
        "udhaari",
        "monthlyArchives",
        "teamMembers"
    ];
    for (const colName of colNames) {
        const snap = await paths.root.collection(colName).get().catch(() => null);
        if (snap?.docs)
            snap.docs.forEach((d) => refsToDelete.push(d.ref));
    }
    // Delete client-deletable meta docs (server-only meta docs like saasPlan remain protected by rules)
    for (const metaId of ["cashbook", "appSettings", "ledgerRevision", "bizProfile", "cloudIntegrations", "capitalLedger", "deviceLease"]) {
        refsToDelete.push(paths.root.collection("meta").doc(metaId));
    }
    refsToDelete.push(paths.root);
    let deletedDocs = 0;
    for (let i = 0; i < refsToDelete.length; i += 350) {
        const chunk = refsToDelete.slice(i, i + 350);
        const batch = db.batch();
        chunk.forEach((ref) => batch.delete(ref));
        try {
            await batch.commit();
            deletedDocs += chunk.length;
        }
        catch {
            // Fallback per-doc delete if any optional/server-protected doc rejects in batch
            for (const ref of chunk) {
                try {
                    await ref.delete();
                    deletedDocs += 1;
                }
                catch { /* ignore protected doc */ }
            }
        }
    }
    return { deletedDocs };
}
