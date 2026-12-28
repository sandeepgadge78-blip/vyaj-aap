// व्याज Infinity X - कॅशबुक, बिझनेस प्रोफाईल व सेटिंग्ज क्लाउड सिंक व रिस्टोर Repository (src-ts/data/cashbook-repo.ts)

import { protectedOperation, isServerManagedAccount } from "./trusted.js";
import { guardMonths } from "./month-control.js";
import { db, getUserPaths, FieldValue } from "../core/firebase.js";
import { getState, updateUi, setState, noteServerSnapshot, isDemoSandboxActive } from "../core/store.js";
import { applyRemoteKillSwitches } from "../core/feature-flags.js";
import { withCircuitBreaker } from "../core/resilience.js";
import { getIstTodayIso, parseStrictDate, toPaise, paiseToRupees } from "../core/ledger-v16.js";
import { assertSafeFirestorePayload } from "../core/financial-validator.js";
import { enqueueOfflineTx, registerOfflineHandler, createTxId } from "./offline-queue.js";

let _cbWriteTimer: ReturnType<typeof setTimeout> | null = null;
function scheduleCashbookCacheWrite(uid: string, entries: any[]): void {
  if (_cbWriteTimer) clearTimeout(_cbWriteTimer);
  _cbWriteTimer = setTimeout(() => {
    _cbWriteTimer = null;
    const run = () => { if (getState().user?.uid !== uid || isDemoSandboxActive()) return; try { localStorage.setItem(CASHBOOK_KEY + ":" + uid, JSON.stringify(entries)); } catch {} };
    if (typeof (globalThis as any).requestIdleCallback === "function") (globalThis as any).requestIdleCallback(run, { timeout: 1000 });
    else run();
  }, 250);
}

const CASHBOOK_KEY = "vyaj_aap_cashbook_v1";
const SETTINGS_KEY = "vyaj_aap_settings_v1";
const PROFILE_KEY = "hishob_biz_profile";
let unsubscribe: (() => void) | null | undefined;

function readCache<T>(uid: string, key: string, fallback: T): T {
  try {
    return JSON.parse(localStorage.getItem(key + ":" + uid) || "null") ?? fallback;
  } catch {
    return fallback;
  }
}

export function stopCashbookSync(): void {
  if (_cbWriteTimer) { clearTimeout(_cbWriteTimer); _cbWriteTimer = null; }
  unsubscribe?.();
  unsubscribe = null;
}

export function accountDefaults(uid: string) {
  return {
    borrowers: [],
    udhaari: [],
    auditLogs: [],
    cashbook: readCache(uid, CASHBOOK_KEY, []),
    profile: readCache(uid, PROFILE_KEY, {}),
    settings: readCache(uid, SETTINGS_KEY, { autoLockMs: 300000, defaultRate: 2, autoCashbookLink: false })
  };
}

export async function pullUserMetaAndCashbook(uid: string): Promise<void> {
  if (!uid) return;
  const paths = getUserPaths(uid);
  let legacyCashbookEntries: any[] = [];
  let shardedCashbookEntries: any[] = [];
  const mergeAndPublishCashbook = () => {
    const byId = new Map<string, any>();
    for (const e of legacyCashbookEntries) {
      if (e?.id) byId.set(e.id, e);
    }
    for (const e of shardedCashbookEntries) {
      if (e?.id) byId.set(e.id, e);
    }
    const entries = Array.from(byId.values()).sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0));
    setState({ cashbook: entries });
    scheduleCashbookCacheWrite(uid, entries);
  };

  stopCashbookSync();
  const unsubLegacy = paths.cashbook.onSnapshot(
    { includeMetadataChanges: true },
    (snap: any) => {
      noteServerSnapshot(uid, "legacyCashbook", snap.metadata);
      if (getState().user?.uid !== uid || isDemoSandboxActive() || (!snap.exists && snap.metadata?.fromCache)) return;
      legacyCashbookEntries = snap.data()?.entries || [];
      mergeAndPublishCashbook();
    },
    (err: unknown) => {
      noteServerSnapshot(uid, "legacyCashbook");
      console.warn("Cashbook Sync Warning:", err);
    }
  );
  const chunksCol = paths.root?.collection?.("cashbookChunks");
  const unsubShards = typeof chunksCol?.onSnapshot === "function"
    ? chunksCol.onSnapshot(
      { includeMetadataChanges: true },
      (snap: any) => {
        noteServerSnapshot(uid, "cashbookChunks", snap.metadata);
        if (getState().user?.uid !== uid || isDemoSandboxActive()) return;
        const rows: any[] = [];
        for (const d of snap.docs || []) {
          const list = d.data()?.entries;
          if (Array.isArray(list)) rows.push(...list);
        }
        shardedCashbookEntries = rows;
        mergeAndPublishCashbook();
      },
      () => noteServerSnapshot(uid, "cashbookChunks")
    )
    : null;
  unsubscribe = () => {
    unsubLegacy?.();
    unsubShards?.();
  };

  try {
    const rootSnap = await paths.root.get();
    if (getState().user?.uid !== uid || isDemoSandboxActive()) return;
    if (rootSnap.exists) {
      const d = rootSnap.data() || {};
      const nextProfile = {
        ...(getState().profile || {}),
        ...(d.bizProfile || {}),
        selfWaNumber: d.selfWaNumber || d.bizProfile?.selfWaNumber || "",
        upiId: d.bizProfile?.upiId || d.selfUpiId || "",
        webhookUrl: d.webhookUrl || ""
      };
      localStorage.setItem(PROFILE_KEY + ":" + uid, JSON.stringify(nextProfile));
      setState({ profile: nextProfile });
    }
  } catch (err: any) {
    console.warn("Profile Pull Warning:", err?.message);
  }

  try {
    const setSnap = await paths.appSettings.get();
    if (getState().user?.uid !== uid || isDemoSandboxActive()) return;
    if (setSnap.exists) {
      const cloud = setSnap.data() || {};
      const local = getState().settings || {};
      if (Number(cloud.updatedAt || 0) >= Number((local as { updatedAt?: number }).updatedAt || 0)) {
        const merged = {
          autoLockMs: Number(cloud.autoLockMs) || 300000,
          defaultRate: cloud.defaultRate !== undefined ? Number(cloud.defaultRate) : 2,
          autoCashbookLink: Boolean(cloud.autoCashbookLink),
          updatedAt: Number(cloud.updatedAt) || Date.now()
        };
        localStorage.setItem(SETTINGS_KEY + ":" + uid, JSON.stringify(merged));
        setState({ settings: merged });
      } else if (Number((local as { updatedAt?: number }).updatedAt || 0) > Number(cloud.updatedAt || 0) && navigator.onLine) {
        await paths.appSettings.set(local, { merge: true }).catch(() => {});
      }
    }
  } catch (err: any) {
    console.warn("Settings Pull Warning:", err?.message);
  }

  // क) Live Remote Kill Switch & Canary Flags (users/{uid}/meta/remoteFlags)
  try {
    await withCircuitBreaker(
      "remote_kill_switch_sync",
      async () => {
        const rfRef = paths.root?.collection?.("meta")?.doc?.("remoteFlags");
        if (!rfRef) return;
        const rfSnap = await rfRef.get();
        if (getState().user?.uid !== uid) return;
        if (rfSnap?.exists) {
          applyRemoteKillSwitches(rfSnap.data() || {});
        }
      },
      { failureThreshold: 2, cooldownMs: 60_000, fallback: () => {}, layer: "feature" }
    );
  } catch {}
}

// The monthly document remains authoritative after the compatibility copy fills up.
export function canMirrorCashbook(rows: any[]) {
  return rows.length <= 1500 && new TextEncoder().encode(JSON.stringify(rows)).length <= 524288;
}
const mutateCashbook = ({ uid, entry, removeId, removeYm }: Record<string, any>) => writeCashbook(uid, { entry, removeId, removeYm });

export const writeCashbook = protectedOperation("writeCashbook", async (uid: string, { entry, removeId, removeYm }: { entry?: any; removeId?: string; removeYm?: string }) => {
  const paths = getUserPaths(uid);
  const ref = paths.cashbook;
  await db.runTransaction(async (tx: any) => {
    const snap = await tx.get(ref);
    const rows: any[] = snap.data()?.entries || [];
    if (entry && rows.some((r) => r.id === entry.id || (entry.receiptKey && r.receiptKey === entry.receiptKey))) return;
    const target = entry || rows.find((r) => r.id === removeId);
    const targetYm = String(target?.ym || target?.date?.slice?.(0, 7) || removeYm || "");
    const shardRef = targetYm && /^\d{4}-(0[1-9]|1[0-2])$/.test(targetYm)
      ? paths.root?.collection?.("cashbookChunks")?.doc?.(targetYm)
      : null;
    const shardSnap = shardRef ? await tx.get(shardRef) : null;
    const shardRows: any[] = shardSnap?.exists && Array.isArray(shardSnap.data()?.entries) ? shardSnap.data().entries : [];
    if (shardSnap?.exists && !Array.isArray(shardSnap.data()?.entries)) {
      throw new Error("मासिक कॅशबुक अपूर्ण आहे.");
    }
    if (entry && shardRows.some((row) => row.id === entry.id || (entry.receiptKey && row.receiptKey === entry.receiptKey))) {
      return;
    }
    const shardHasTarget = Boolean(target || shardRows.some((r) => r.id === removeId));
    if (!target && !shardHasTarget && removeId && !targetYm) {
      throw new Error("कॅशबुक नोंद सापडली नाही. पुन्हा तपासा.");
    }
    if (!target && !shardHasTarget) return;
    const ym = targetYm || String(shardRows.find((r) => r.id === removeId)?.ym || "");
    await guardMonths(tx, uid, ym ? [ym] : []);
    if (target) {
      const entries = entry ? [entry, ...rows] : rows.filter((r) => r.id !== removeId);
      if (!entry || !shardRef || canMirrorCashbook(entries)) {
        tx.set(ref, { entries, updatedAt: Date.now() }, { merge: true });
      }
    }
    if (shardRef && ym) {
      const nextShard = entry
        ? [entry, ...shardRows]
        : shardRows.filter((r) => r.id !== removeId);
      tx.set(shardRef, { ym, entries: nextShard, updatedAt: Date.now() }, { merge: true });
    }
  });
  return { status: "committed" };
});

registerOfflineHandler("CASHBOOK_CHANGE", mutateCashbook);

async function submitChange(uid: string, payload: { entry?: any; removeId?: string; removeYm?: string }) {
  if (navigator.onLine) {
    try { return await mutateCashbook({ uid, ...payload }); }
    catch (err: any) {
      if (err?.code !== "unavailable" && !payload.entry?.receiptKey) throw err;
    }
  }
  await enqueueOfflineTx({ uid, action: "CASHBOOK_CHANGE", payload });
  return { status: "queued_offline" };
}

export async function addCashbookEntry(
  uid: string,
  { date, type, amount, mode, note, receiptKey }: {
    date?: string; type?: string; amount: unknown; mode?: string; note?: string; receiptKey?: string;
  }
) {
  const amtP = toPaise(amount || 0);
  const amt = paiseToRupees(amtP);
  const cleanNote = String(note || "").trim();
  if (!Number.isFinite(amt) || amtP <= 0n) throw new Error("कृपया योग्य रक्कम (₹) टाका.");
  if (!cleanNote) throw new Error("कृपया तपशील किंवा कारण लिहा.");

  const rawDate = String(date || getIstTodayIso()).trim();
  const parsedDate = parseStrictDate(rawDate);
  if (!parsedDate.valid) throw new Error(parsedDate.error || "कॅशबुकची तारीख अयोग्य आहे.");

  const now = Date.now();
  const dt = parsedDate.iso;
  const entry = {
    id: createTxId("cb"),
    ...(receiptKey ? { receiptKey } : {}),
    date: dt,
    ym: dt.slice(0, 7),
    type: type === "out" ? "out" : "in",
    amount: amt,
    mode: String(mode || "Cash").trim() || "Cash",
    note: cleanNote,
    createdAt: now
  };
  assertSafeFirestorePayload(entry);

  return { ...entry, ...(await submitChange(uid, { entry })) };
}

export async function maybeAutoPostCashbook({
  uid,
  txId,
  kind = "borrower",
  type = "",
  accountId = "",
  name = "",
  amount = 0,
  mode = "Cash",
  date = getIstTodayIso(),
  force = false,
  label = "व्याज जमा"
}: {
  uid: string;
  txId?: string;
  kind?: string;
  type?: string;
  accountId?: string;
  name?: string;
  amount?: unknown;
  mode?: string;
  date?: string;
  force?: boolean;
  label?: string;
}) {
  const st = getState();
  const g = globalThis as unknown as { __vyajServer?: unknown };
  if (!uid || g.__vyajServer || (!force && !st.settings?.autoCashbookLink)) return null;
  if (await isServerManagedAccount(uid)) return null;
  const m = String(mode || "Cash").trim();
  if (m.toLowerCase() === "advance wallet" || m.toLowerCase() === "reversal") return null;
  const amtP = toPaise(amount || 0);
  const amt = paiseToRupees(amtP);
  if (!Number.isFinite(amt) || amtP <= 0n) return null;
  const cbType = type === "out" || kind === "DEBIT" || kind === "udhaari_out" ? "out" : "in";
  const receiptKey = txId && accountId ? `${kind}/${accountId}/${txId}` : "";
  try {
    return await addCashbookEntry(uid, {
      date,
      type: cbType,
      amount: amt,
      mode: m,
      note: `${name || "ग्राहक"} • ${label}`,
      receiptKey
    });
  } catch (err: any) {
    if (getState().user?.uid === uid) updateUi({syncError:"जमा झाली. कॅशबुक नोंद अपूर्ण आहे. पावती ताळमेळ तपासा."});
    console.warn("Auto-Cashbook Sync Warning:", err?.code || "write_failed");
    return null;
  }
}

export async function deleteCashbookEntry(uid: string, entryId: string) {
  return submitChange(uid, { removeId: entryId, removeYm: String(getState().cashbook.find((row) => row.id === entryId)?.date || "").slice(0, 7) });
}

export async function saveBusinessProfile(uid: string, profilePatch: Record<string, any>): Promise<void> {
  const next = { ...(getState().profile || {}), ...profilePatch };
  localStorage.setItem(PROFILE_KEY + ":" + uid, JSON.stringify(next));
  setState({ profile: next });

  if (uid && navigator.onLine) {
    await getUserPaths(uid).root.set({
      bizProfile: {
        bizName: String(next.bizName || "").slice(0, 160),
        ownerName: String(next.ownerName || "").slice(0, 120),
        mobile: String(next.mobile || "").slice(0, 32),
        upiId: String(next.upiId || "").slice(0, 128),
        tagline: String(next.tagline || "").slice(0, 140),
        licenseNo: String(next.licenseNo || "").slice(0, 80),
        email: String(next.email || "").slice(0, 120),
        address: String(next.address || "").slice(0, 220),
        officeHours: String(next.officeHours || "").slice(0, 80),
        bankName: String(next.bankName || "").slice(0, 100),
        bankAccount: String(next.bankAccount || "").slice(0, 48),
        bankIfsc: String(next.bankIfsc || "").slice(0, 24)
      },
      selfUpiId: next.upiId || "",
      selfWaNumber: next.selfWaNumber || "",
      webhookUrl: next.webhookUrl || ""
    }, { merge: true });
  }
}

export async function saveAppSettings(
  uid: string,
  { autoLockMs, defaultRate, autoCashbookLink }: { autoLockMs?: number; defaultRate?: number; autoCashbookLink?: boolean }
): Promise<void> {
  const cur = getState().settings || {};
  const next = {
    autoLockMs: Number(autoLockMs) || 300000,
    defaultRate: Number.isFinite(Number(defaultRate)) ? Number(defaultRate) : 2,
    autoCashbookLink: autoCashbookLink !== undefined ? Boolean(autoCashbookLink) : Boolean(cur.autoCashbookLink),
    updatedAt: Date.now()
  };
  try { localStorage.setItem(SETTINGS_KEY + ":" + uid, JSON.stringify(next)); } catch {}
  setState({ settings: next });

  if (uid && navigator.onLine) {
    await getUserPaths(uid).appSettings.set(next, { merge: true });
  }
}

export async function saveUserFcmToken(uid: string, token: string): Promise<void> {
  if (!uid || !token) return;
  await getUserPaths(uid).root.set(
    { fcmTokens: FieldValue.arrayUnion(token), fcmUpdatedAt: new Date().toISOString() },
    { merge: true }
  );
}

export async function removeUserFcmToken(uid: string, token: string): Promise<void> {
  if (!uid || !token) return;
  await getUserPaths(uid).root.update({ fcmTokens: FieldValue.arrayRemove(token) });
}
