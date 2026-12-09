// Vyaj Hishob Vahi - Monthly Sharded Cashbook Engine (Solves Firestore 1 MiB Document Cap) (src-ts/data/cashbook-sharded.ts)
// Layer: data (100% backward-compatible with legacy meta/cashbook)

import { db, getUserPaths } from "../core/firebase.js";
import { getIstCurrentYm, getIstTodayIso, parseStrictDate, toPaise, paiseToRupees } from "../core/ledger-v16.js";
import { assertSafeFirestorePayload } from "../core/financial-validator.js";
import { requireAccount, writeAtomicAuditLog } from "./account-image.js";
import { guardMonths } from "./month-control.js";
import { createTxId } from "./offline-queue.js";

const VALID_YM = /^\d{4}-(0[1-9]|1[0-2])$/;

function shardRef(uid: string, ym: string) {
  if (!VALID_YM.test(String(ym || ""))) {
    throw new Error("अवैध कॅशबुक महिना (YYYY-MM आवश्यक).");
  }
  return getUserPaths(uid).root.collection("cashbookChunks").doc(ym);
}

export async function readMonthCashbookSharded(uid: string, ym = getIstCurrentYm()): Promise<Array<Record<string, any>>> {
  requireAccount(uid);
  const paths = getUserPaths(uid);
  const [shardSnap, legacySnap] = await Promise.all([
    shardRef(uid, ym).get(),
    paths.cashbook.get()
  ]);

  const shardEntries: Array<Record<string, any>> = shardSnap.exists && Array.isArray(shardSnap.data()?.entries)
    ? shardSnap.data().entries
    : [];
  const legacyEntries: Array<Record<string, any>> = legacySnap.exists && Array.isArray(legacySnap.data()?.entries)
    ? legacySnap.data().entries.filter((e: any) => e && (e.ym === ym || String(e.date || "").slice(0, 7) === ym))
    : [];

  const byId = new Map<string, Record<string, any>>();
  for (const e of legacyEntries) {
    if (e?.id) byId.set(e.id, e);
  }
  for (const e of shardEntries) {
    if (e?.id) byId.set(e.id, e);
  }

  return Array.from(byId.values()).sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0));
}

export async function addShardedCashbookEntry(
  uid: string,
  {
    date,
    type,
    amount,
    mode = "Cash",
    note,
    receiptKey = ""
  }: { date?: string; type: string; amount: number | string; mode?: string; note: string; receiptKey?: string },
  userEmail = ""
) {
  requireAccount(uid);
  const amtP = toPaise(amount || 0);
  if (amtP <= 0n) throw new Error("कृपया योग्य रक्कम (₹) टाका.");
  const cleanNote = String(note || "").trim();
  if (!cleanNote) throw new Error("कृपया कॅशबुक तपशील लिहा.");

  const parsed = parseStrictDate(date || getIstTodayIso());
  if (!parsed.valid) throw new Error(parsed.error || "तारीख अवैध आहे.");

  const ym = parsed.iso.slice(0, 7);
  const entry = {
    id: createTxId("cbs"),
    ...(receiptKey ? { receiptKey } : {}),
    date: parsed.iso,
    ym,
    type: type === "out" ? "out" : "in",
    amount: paiseToRupees(amtP),
    mode: String(mode || "Cash").trim() || "Cash",
    note: cleanNote,
    createdAt: Date.now()
  };
  assertSafeFirestorePayload(entry);

  const ref = shardRef(uid, ym);
  await db.runTransaction(async (tx: any) => {
    const snap = await tx.get(ref);
    await guardMonths(tx, uid, [ym]);
    const rows: Array<Record<string, any>> = snap.exists && Array.isArray(snap.data()?.entries) ? snap.data().entries : [];
    if (rows.some((r) => r.id === entry.id || (entry.receiptKey && r.receiptKey === entry.receiptKey))) {
      return;
    }
    tx.set(ref, { ym, entries: [entry, ...rows], updatedAt: Date.now() }, { merge: true });
    writeAtomicAuditLog(tx, uid, "CASHBOOK_SHARD_ADD", `${ym} कॅशबुक नोंद: ₹${entry.amount} (${entry.type})`, userEmail);
  });

  return entry;
}

export async function migrateLegacyCashbookToShards(uid: string, userEmail = ""): Promise<{ migratedMonths: number; migratedEntries: number }> {
  requireAccount(uid);
  const paths = getUserPaths(uid);
  const legacySnap = await paths.cashbook.get();
  const legacyRows: Array<Record<string, any>> = legacySnap.exists && Array.isArray(legacySnap.data()?.entries) ? legacySnap.data().entries : [];
  if (!legacyRows.length) return { migratedMonths: 0, migratedEntries: 0 };

  const grouped = new Map<string, Array<Record<string, any>>>();
  for (const row of legacyRows) {
    if (!row || !row.id) continue;
    const ym = VALID_YM.test(String(row.ym || "")) ? String(row.ym) : String(row.date || "").slice(0, 7);
    if (!VALID_YM.test(ym)) continue;
    if (!grouped.has(ym)) grouped.set(ym, []);
    grouped.get(ym)!.push({ ...row, ym });
  }

  let migratedEntries = 0;
  let migratedMonths = 0;
  for (const [ym, items] of grouped.entries()) {
    const ref = shardRef(uid, ym);
    await db.runTransaction(async (tx: any) => {
      const [snap, archSnap] = await Promise.all([
        tx.get(ref),
        tx.get(paths.monthlyArchives.doc(ym))
      ]);
      if (archSnap.exists && archSnap.data()?.closed) return;
      const existing: Array<Record<string, any>> = snap.exists && Array.isArray(snap.data()?.entries) ? snap.data().entries : [];
      const seen = new Set(existing.map((e) => e?.id).filter(Boolean));
      const additions = items.filter((e) => !seen.has(e.id));
      if (!additions.length) return;
      await guardMonths(tx, uid, []);
      migratedMonths += 1;
      migratedEntries += additions.length;
      tx.set(ref, { ym, entries: [...existing, ...additions], updatedAt: Date.now() }, { merge: true });
    });
  }

  if (migratedEntries > 0) {
    await db.runTransaction(async (tx: any) => {
      writeAtomicAuditLog(tx, uid, "CASHBOOK_SHARD_MIGRATED", `${migratedMonths} महिन्यांतील ${migratedEntries} नोंदी Shards मध्ये सुरक्षित वर्ग झाल्या`, userEmail);
    });
  }

  return { migratedMonths, migratedEntries };
}
