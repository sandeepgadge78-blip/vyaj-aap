// व्याज Infinity X - सुरक्षित Database Migration Engine (जुना डेटा न बदलता नवीन Schema अपग्रेड) (src/data/migration-engine.js)

import { db, getUserPaths } from "../core/firebase.js";
import { toPaise, paiseToRupees } from "../core/ledger-v16.js";
import { assertSafeFirestorePayload } from "../core/financial-validator.js";
import { appendAuditLog } from "./borrowers-repo.js";

export const CURRENT_SCHEMA_VERSION = 2;

const migratedSessionUids = new Set();
let migrationInProgress = false;

// खात्याला Migration ची गरज आहे का ते तपासा (Read-Only)
export function needsBorrowerMigration(b) {
  if (!b || !b.id) return false;
  if (Number(b.schemaVersion || 0) < CURRENT_SCHEMA_VERSION) return true;
  if (b.docVersion === undefined || b.docVersion === null) return true;
  if (!Array.isArray(b.processedTxIds)) return true;
  if (b.v17OpeningPrincipal === undefined || b.v17OpeningPrincipal === null || b.v17OpeningPrincipal === "") return true;
  if (!Array.isArray(b.promiseList)) return true;
  return false;
}

// जुन्या खात्यातून फक्त कमी असलेली सुरक्षित फील्ड्स तयार करा (मुद्दल/व्याज/इतिहास कधीही बदलू नका)
export function buildBorrowerMigrationPatch(b) {
  const patch = {};

  if (Number(b.schemaVersion || 0) < CURRENT_SCHEMA_VERSION) {
    patch.schemaVersion = CURRENT_SCHEMA_VERSION;
  }

  if (b.docVersion === undefined || b.docVersion === null) {
    patch.docVersion = 1;
  }

  // जुन्या paymentHistory मधून आधीचे txId गोळा करा (Duplicate Guard साठी)
  if (!Array.isArray(b.processedTxIds)) {
    const hist = Array.isArray(b.paymentHistory) ? b.paymentHistory : [];
    const txIds = [];
    hist.forEach((p) => {
      const idVal = p?.txId || p?.id;
      if (idVal && typeof idVal === "string" && !txIds.includes(idVal)) txIds.push(idVal);
    });
    patch.processedTxIds = txIds.slice(-80);
  }

  // सुरुवातीचे खरे मुद्दल सुरक्षित जतन करा (Passbook व Flat व्याज अचूकतेसाठी)
  if (b.v17OpeningPrincipal === undefined || b.v17OpeningPrincipal === null || b.v17OpeningPrincipal === "") {
    const curP = toPaise(b.principal || 0);
    let extraP = 0n;
    (Array.isArray(b.extraPrincipals) ? b.extraPrincipals : []).forEach((x) => {
      if (x && toPaise(x.amount || 0) > 0n) extraP += toPaise(x.amount || 0);
    });
    let redP = 0n;
    (Array.isArray(b.principalReductions) ? b.principalReductions : []).forEach((x) => {
      if (x && toPaise(x.amount || 0) > 0n) redP += toPaise(x.amount || 0);
    });

    const origP = b.originalPrincipal !== undefined && b.originalPrincipal !== null && b.originalPrincipal !== ""
      ? toPaise(b.originalPrincipal)
      : null;

    let safeOpeningP = origP ?? curP;
    // जुन्या बगमुळे originalPrincipal चुकून वाढले असल्यास खरे सुरुवातीचे मुद्दल काढा
    if (b.accountStatus !== "closed" && extraP > 0n && origP !== null && origP === curP && curP - extraP + redP > 0n) {
      safeOpeningP = curP - extraP + redP;
    }
    patch.v17OpeningPrincipal = Math.max(0, paiseToRupees(safeOpeningP));
  }

  // जुन्या promiseDate1/2/3 मधून unified promiseList तयार करा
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

  // आवश्यक रिकामे Containers नसल्यास सुरक्षितपणे जोडा
  if (!b.paidMonths || typeof b.paidMonths !== "object" || Array.isArray(b.paidMonths)) patch.paidMonths = {};
  if (!b.partialPayments || typeof b.partialPayments !== "object" || Array.isArray(b.partialPayments)) patch.partialPayments = {};
  if (!Array.isArray(b.paymentHistory)) patch.paymentHistory = [];
  if (!Array.isArray(b.extraPrincipals)) patch.extraPrincipals = [];
  if (!Array.isArray(b.principalReductions)) patch.principalReductions = [];
  if (!b.customPastDues || typeof b.customPastDues !== "object" || Array.isArray(b.customPastDues)) patch.customPastDues = {};
  if (!b.customCashPaid || typeof b.customCashPaid !== "object" || Array.isArray(b.customCashPaid)) patch.customCashPaid = {};
  if (!b.accountStatus) patch.accountStatus = "active";
  if (typeof b.isDeleted !== "boolean") patch.isDeleted = Boolean(b.isDeleted);

  return patch;
}

// लॉगिननंतर बॅकग्राउंडमध्ये सुरक्षित Auto-Migration चालवा (एका सेशनमध्ये एकदाच)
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

  try {
    const paths = getUserPaths(uid);
    const nowIso = new Date().toISOString();

    // Firestore मर्यादेनुसार २५–२५ खात्यांच्या सुरक्षित बॅचमध्ये अपडेट करा
    for (let i = 0; i < targets.length; i += 25) {
      const chunk = targets.slice(i, i + 25);
      const batch = db.batch();
      let chunkWrites = 0;

      chunk.forEach((b) => {
        const patch = buildBorrowerMigrationPatch(b);
        if (Object.keys(patch).length > 0) {
          patch.migratedAt = nowIso;
          assertSafeFirestorePayload(patch);
          batch.update(paths.borrowerDoc(b.id), patch);
          chunkWrites += 1;
        }
      });

      if (chunkWrites > 0) {
        await batch.commit();
        migratedCount += chunkWrites;
      }
    }

    migratedSessionUids.add(uid);
    if (migratedCount > 0) {
      await appendAuditLog(
        uid,
        "DB_MIGRATED",
        `${migratedCount} खाती सुरक्षितपणे Schema v${CURRENT_SCHEMA_VERSION} वर अपग्रेड झाली`,
        userEmail
      );
    }
    return { ran: true, migratedCount };
  } catch (err) {
    console.warn("Database Migration Warning:", err?.message || err);
    return { ran: false, migratedCount, error: err?.message };
  } finally {
    migrationInProgress = false;
  }
}

export function resetMigrationSession() {
  migratedSessionUids.clear();
  migrationInProgress = false;
}
