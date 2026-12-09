// व्याज Infinity X - सुरक्षित Database Migration Engine (src-ts/data/migration-engine.ts)
import { protectedOperation } from "./trusted.js";
import { stableJson } from "./account-image.js";
import { db, getUserPaths } from "../core/firebase.js";
import { toPaise, paiseToRupees } from "../core/ledger-v16.js";
import { assertSafeFirestorePayload } from "../core/financial-validator.js";
import { appendAuditLog } from "./borrowers-repo.js";
import { guardMonths } from "./month-control.js";
export const CURRENT_SCHEMA_VERSION = 2;
const PRE_MIGRATION_SNAP_KEY = "vyaj_pre_migration_safety_snap_v1";
const migratedSessionUids = new Set();
let migrationInProgress = false;
function savePreMigrationSnapshot(uid, borrowers) {
    try {
        const slimBorrowers = (Array.isArray(borrowers) ? borrowers : []).map((b) => ({
            id: b.id,
            name: b.name || "",
            principal: b.principal,
            originalPrincipal: b.originalPrincipal,
            v17OpeningPrincipal: b.v17OpeningPrincipal,
            rate: b.rate,
            startYm: b.startYm,
            schemaVersion: b.schemaVersion,
            docVersion: b.docVersion
        }));
        const snap = {
            uid,
            savedAt: new Date().toISOString(),
            targetSchema: CURRENT_SCHEMA_VERSION,
            count: slimBorrowers.length,
            borrowers: slimBorrowers
        };
        const raw = JSON.stringify(snap);
        const key = PRE_MIGRATION_SNAP_KEY + ":" + uid;
        localStorage.setItem(key, raw);
        return localStorage.getItem(key) === raw;
    }
    catch {
        return false;
    }
}
export function needsBorrowerMigration(b) {
    if (!b || !b.id)
        return false;
    if (Number(b.schemaVersion || 0) < CURRENT_SCHEMA_VERSION)
        return true;
    if (b.docVersion === undefined || b.docVersion === null)
        return true;
    if (!Array.isArray(b.processedTxIds))
        return true;
    if (b.v17OpeningPrincipal === undefined || b.v17OpeningPrincipal === null || b.v17OpeningPrincipal === "")
        return true;
    if (!b.paymentIds || typeof b.paymentIds !== "object" || Array.isArray(b.paymentIds))
        return true;
    if (!Array.isArray(b.promiseList))
        return true;
    return false;
}
export function buildBorrowerMigrationPatch(b) {
    const patch = {};
    for (const k of ["processedTxIds", "promiseList", "paymentHistory", "extraPrincipals", "principalReductions"]) {
        if (b[k] != null && !Array.isArray(b[k]))
            throw new Error("जुन्या नोंदीची रचना तपासा: " + k);
    }
    for (const k of ["paidMonths", "partialPayments", "customPastDues", "customCashPaid"]) {
        if (b[k] != null && (typeof b[k] !== "object" || Array.isArray(b[k]))) {
            throw new Error("जुन्या नोंदीची रचना तपासा: " + k);
        }
    }
    if (Number(b.schemaVersion || 0) < CURRENT_SCHEMA_VERSION) {
        patch.schemaVersion = CURRENT_SCHEMA_VERSION;
    }
    if (b.docVersion === undefined || b.docVersion === null) {
        patch.docVersion = 1;
    }
    if (!Array.isArray(b.processedTxIds)) {
        const hist = Array.isArray(b.paymentHistory) ? b.paymentHistory : [];
        const txIds = [];
        hist.forEach((p) => {
            const idVal = p?.txId || p?.id;
            if (idVal && typeof idVal === "string" && !txIds.includes(idVal))
                txIds.push(idVal);
        });
        patch.processedTxIds = txIds.slice(-80);
    }
    if (!b.paymentIds || typeof b.paymentIds !== "object" || Array.isArray(b.paymentIds)) {
        const nextIds = {};
        (Array.isArray(b.paymentHistory) ? b.paymentHistory : []).forEach((p) => {
            const idVal = p?.id || p?.txId;
            if (idVal && typeof idVal === "string")
                nextIds[idVal] = true;
        });
        patch.paymentIds = nextIds;
    }
    if (b.v17OpeningPrincipal === undefined || b.v17OpeningPrincipal === null || b.v17OpeningPrincipal === "") {
        const curP = toPaise(b.principal || 0);
        let extraP = 0n;
        (Array.isArray(b.extraPrincipals) ? b.extraPrincipals : []).forEach((x) => {
            if (x && toPaise(x.amount || 0) > 0n)
                extraP += toPaise(x.amount || 0);
        });
        let redP = 0n;
        (Array.isArray(b.principalReductions) ? b.principalReductions : []).forEach((x) => {
            if (x && toPaise(x.amount || 0) > 0n)
                redP += toPaise(x.amount || 0);
        });
        const origP = b.originalPrincipal !== undefined && b.originalPrincipal !== null && b.originalPrincipal !== ""
            ? toPaise(b.originalPrincipal)
            : null;
        let safeOpeningP = origP ?? curP;
        if (b.accountStatus !== "closed" && extraP > 0n && origP !== null && origP === curP && curP - extraP + redP > 0n) {
            safeOpeningP = curP - extraP + redP;
        }
        patch.v17OpeningPrincipal = Math.max(0, paiseToRupees(safeOpeningP));
    }
    if (!Array.isArray(b.promiseList)) {
        const list = [];
        const seen = new Set();
        [b.promiseDate1, b.promiseDate2, b.promiseDate3].forEach((d, idx) => {
            const s = String(d || "").trim();
            if (/^\d{4}-\d{2}-\d{2}$/.test(s) && !seen.has(s)) {
                seen.add(s);
                list.push({ id: `mig_${idx + 1}_${s}`, date: s, amount: 0, note: "", status: "pending" });
            }
        });
        patch.promiseList = list;
    }
    if (!b.paidMonths || typeof b.paidMonths !== "object" || Array.isArray(b.paidMonths))
        patch.paidMonths = {};
    if (!b.partialPayments || typeof b.partialPayments !== "object" || Array.isArray(b.partialPayments))
        patch.partialPayments = {};
    if (!Array.isArray(b.paymentHistory))
        patch.paymentHistory = [];
    if (!Array.isArray(b.extraPrincipals))
        patch.extraPrincipals = [];
    if (!Array.isArray(b.principalReductions))
        patch.principalReductions = [];
    if (!b.customPastDues || typeof b.customPastDues !== "object" || Array.isArray(b.customPastDues))
        patch.customPastDues = {};
    if (!b.customCashPaid || typeof b.customCashPaid !== "object" || Array.isArray(b.customCashPaid))
        patch.customCashPaid = {};
    if (!b.accountStatus)
        patch.accountStatus = "active";
    if (typeof b.isDeleted !== "boolean") {
        if (![undefined, null, 0, 1, "true", "false"].includes(b.isDeleted)) {
            throw new Error("Recycle Bin स्थिती तपासा.");
        }
        patch.isDeleted = [1, "true"].includes(b.isDeleted);
    }
    return patch;
}
export async function runAutoMigrationIfNeeded(uid, borrowers, userEmail = "") {
    if (!uid || !navigator.onLine || migrationInProgress || migratedSessionUids.has(uid)) {
        return { ran: false, migratedCount: 0 };
    }
    if (!Array.isArray(borrowers) || borrowers.length === 0) {
        return { ran: false, migratedCount: 0 };
    }
    const targets = borrowers.filter((b) => needsBorrowerMigration(b));
    if (!targets.length) {
        migratedSessionUids.add(uid);
        return { ran: false, migratedCount: 0 };
    }
    migrationInProgress = true;
    let migratedCount = 0;
    let skippedCount = 0;
    try {
        if (!savePreMigrationSnapshot(uid, borrowers)) {
            console.warn("Pre-migration snapshot skipped due to localStorage quota.");
        }
        for (const target of targets) {
            const outcome = await migrateBorrower(uid, target);
            if (outcome === "migrated" || outcome === true)
                migratedCount++;
            else if (outcome === "stale")
                skippedCount++;
        }
        if (skippedCount === 0) {
            migratedSessionUids.add(uid);
        }
        if (migratedCount > 0) {
            await appendAuditLog(uid, "DB_MIGRATED", `${migratedCount} खाती Schema v${CURRENT_SCHEMA_VERSION} वर सुरक्षित अपग्रेड झाली`, userEmail);
        }
        return { ran: true, migratedCount, skippedCount };
    }
    catch (err) {
        console.warn("Database Migration Warning:", err?.message || err);
        return { ran: false, migratedCount, skippedCount, error: err?.message };
    }
    finally {
        migrationInProgress = false;
    }
}
export function resetMigrationSession() {
    migratedSessionUids.clear();
    migrationInProgress = false;
}
export const migrateBorrower = protectedOperation("migrateBorrower", async (uid, target) => {
    const ref = getUserPaths(uid).borrowerDoc(target.id);
    const g = globalThis;
    return db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        if (!snap.exists)
            return g.__vyajServer ? false : "missing";
        const live = { ...snap.data(), id: snap.id };
        if (!needsBorrowerMigration(live))
            return g.__vyajServer ? false : "up_to_date";
        if (stableJson(live) !== stableJson(target))
            return g.__vyajServer ? false : "stale";
        const nowIso = new Date().toISOString();
        const patch = buildBorrowerMigrationPatch(live);
        assertSafeFirestorePayload(patch);
        await guardMonths(tx, uid, []);
        tx.update(ref, { ...patch, updatedAt: nowIso, migratedAt: nowIso });
        return g.__vyajServer ? true : "migrated";
    });
});
