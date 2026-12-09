// Vyaj Hishob Vahi - Owner Capital Management Repository (src-ts/data/capital-repo.ts)
// Layer: data (imports core & data only; Spark + Blaze compatible)

import { db, getUserPaths } from "../core/firebase.js";
import { validateCapitalEntryInput, type CapitalEntryRecord } from "../core/capital-math.js";
import { assertSafeFirestorePayload } from "../core/financial-validator.js";
import { requireAccount, writeAtomicAuditLog } from "./account-image.js";
import { guardMonths } from "./month-control.js";
import { createTxId } from "./offline-queue.js";

const CAPITAL_CACHE_KEY = "vyaj_aap_capital_ledger_v1";

function capitalDocRef(uid: string) {
  return getUserPaths(uid).root.collection("meta").doc("capitalLedger");
}

export function readCachedCapitalEntries(uid: string): Array<Record<string, any>> {
  if (!uid) return [];
  try {
    const raw = JSON.parse(localStorage.getItem(`${CAPITAL_CACHE_KEY}:${uid}`) || "[]");
    return Array.isArray(raw) ? raw : [];
  } catch {
    return [];
  }
}

function writeCachedCapitalEntries(uid: string, entries: Array<Record<string, any>>): void {
  try {
    localStorage.setItem(`${CAPITAL_CACHE_KEY}:${uid}`, JSON.stringify(entries));
  } catch {}
}

export async function fetchCapitalEntries(uid: string): Promise<Array<Record<string, any>>> {
  requireAccount(uid);
  try {
    const snap = await capitalDocRef(uid).get();
    const entries = snap.exists && Array.isArray(snap.data()?.entries) ? snap.data().entries : [];
    writeCachedCapitalEntries(uid, entries);
    return entries;
  } catch (err: any) {
    console.warn("Capital Fetch Warning:", err?.message || err);
    return readCachedCapitalEntries(uid);
  }
}

export async function addCapitalEntry(
  uid: string,
  input: { type?: string; amount: number | string; date: string; note: string; source?: string },
  userEmail = ""
): Promise<{ entry: Record<string, any>; entries: Array<Record<string, any>> }> {
  requireAccount(uid);
  const clean: CapitalEntryRecord = validateCapitalEntryInput(input);
  const entry: Record<string, any> = {
    id: createTxId("cap"),
    ...clean,
    createdAt: Date.now()
  };
  assertSafeFirestorePayload(entry);

  const ref = capitalDocRef(uid);
  const entryYm = String(clean.date || "").slice(0, 7);
  const updatedEntries = await db.runTransaction(async (tx: any) => {
    const snap = await tx.get(ref);
    await guardMonths(tx, uid, entryYm ? [entryYm] : []);
    const data = snap.exists ? snap.data() : {};
    const prev: Array<Record<string, any>> = Array.isArray(data.entries) ? data.entries : [];
    const next = [entry, ...prev];
    const docVersion = Number(data.docVersion || 0) + 1;
    tx.set(ref, { entries: next, docVersion, updatedAt: new Date().toISOString() }, { merge: true });
    writeAtomicAuditLog(
      tx,
      uid,
      clean.type === "withdraw" || clean.type === "profit_draw" || clean.type === "capital_withdraw" ? "CAPITAL_WITHDRAWN" : "CAPITAL_ADDED",
      `भांडवल ${clean.type === "add" ? "वाढ" : "कपात"} ₹${clean.amount} (${clean.source}) • ${clean.note}`,
      userEmail
    );
    return next;
  });

  writeCachedCapitalEntries(uid, updatedEntries);
  return { entry, entries: updatedEntries };
}

export async function deleteCapitalEntry(uid: string, entryId: string, userEmail = ""): Promise<Array<Record<string, any>>> {
  requireAccount(uid);
  if (!entryId) throw new Error("अवैध भांडवल नोंद ID.");
  const ref = capitalDocRef(uid);
  const updatedEntries = await db.runTransaction(async (tx: any) => {
    const snap = await tx.get(ref);
    const data = snap.exists ? snap.data() : {};
    const prev: Array<Record<string, any>> = Array.isArray(data.entries) ? data.entries : [];
    const target = prev.find((x) => x && x.id === entryId);
    if (!target) return prev;
    const entryYm = String(target.date || "").slice(0, 7);
    await guardMonths(tx, uid, entryYm ? [entryYm] : []);
    const next = prev.filter((x) => x && x.id !== entryId);
    const docVersion = Number(data.docVersion || 0) + 1;
    tx.set(ref, { entries: next, docVersion, updatedAt: new Date().toISOString() }, { merge: true });
    writeAtomicAuditLog(
      tx,
      uid,
      "CAPITAL_ENTRY_DELETED",
      `भांडवल नोंद काढली: ₹${target.amount} (${target.note || ""})`,
      userEmail
    );
    return next;
  });

  writeCachedCapitalEntries(uid, updatedEntries);
  return updatedEntries;
}
