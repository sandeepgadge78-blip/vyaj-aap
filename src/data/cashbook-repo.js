import { guardMonths } from "./month-control.js";
// व्याज Infinity X - कॅशबुक, बिझनेस प्रोफाईल व सेटिंग्ज क्लाउड सिंक व रिस्टोर Repository (src/data/cashbook-repo.js)

import { db, getUserPaths } from "../core/firebase.js";
import { getState, setState } from "../core/store.js";
import { getIstTodayIso } from "../core/ledger-v16.js";

import { enqueueOfflineTx, registerOfflineHandler, createTxId } from "./offline-queue.js";

const CASHBOOK_KEY = "vyaj_aap_cashbook_v1";
const SETTINGS_KEY = "vyaj_aap_settings_v1";
const PROFILE_KEY = "hishob_biz_profile";
let unsubscribe;

function readCache(uid, key, fallback) {
  try { return JSON.parse(localStorage.getItem(key + ":" + uid)) ?? fallback; }
  catch { return fallback; }
}

export function stopCashbookSync() {
  unsubscribe?.();
  unsubscribe = null;
}

export function accountDefaults(uid) {
  return {
    borrowers: [], udhaari: [], auditLogs: [],
    cashbook: readCache(uid, CASHBOOK_KEY, []),
    profile: readCache(uid, PROFILE_KEY, {}),
    settings: readCache(uid, SETTINGS_KEY, { autoLockMs: 300000, defaultRate: 2 })
  };
}

export async function pullUserMetaAndCashbook(uid) {
  if (!uid) return;
  const paths = getUserPaths(uid);

  stopCashbookSync();
  unsubscribe = paths.cashbook.onSnapshot(snap => {
    if (getState().user?.uid !== uid || (!snap.exists && snap.metadata?.fromCache)) return;
    const entries = snap.data()?.entries || [];
    setState({ cashbook: entries });
    try { localStorage.setItem(CASHBOOK_KEY + ":" + uid, JSON.stringify(entries)); } catch {}
  });
  // अ) मुख्य प्रोफाईल (bizProfile, selfWaNumber, selfUpiId, webhookUrl)
  try {
    const rootSnap = await paths.root.get();
    if (getState().user?.uid !== uid) return;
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
  } catch (err) {
    console.warn("Profile Pull Warning:", err?.message);
  }

  // ब) अ‍ॅप सेटिंग्ज (autoLockMs, defaultRate)
  try {
    const setSnap = await paths.appSettings.get();
    if (getState().user?.uid !== uid) return;
    if (setSnap.exists) {
      const cloud = setSnap.data() || {};
      const local = getState().settings || {};
      if (Number(cloud.updatedAt || 0) >= Number(local.updatedAt || 0)) {
        const merged = {
          autoLockMs: Number(cloud.autoLockMs) || 300000,
          defaultRate: cloud.defaultRate !== undefined ? Number(cloud.defaultRate) : 2,
          updatedAt: Number(cloud.updatedAt) || Date.now()
        };
        localStorage.setItem(SETTINGS_KEY + ":" + uid, JSON.stringify(merged));
        setState({ settings: merged });
      }
    }
  } catch (err) {
    console.warn("Settings Pull Warning:", err?.message);
  }

}

async function mutateCashbook({ uid, entry, removeId }) {
  const ref = getUserPaths(uid).cashbook;
  await db.runTransaction(async tx => {
    const snap = await tx.get(ref);
    const rows = snap.data()?.entries || [];
    if (entry && rows.some(r => r.id === entry.id || (entry.receiptKey && r.receiptKey === entry.receiptKey))) return;
    const target = entry || rows.find(r => r.id === removeId);
    if (!target) return;
    await guardMonths(tx, uid, [target.ym || target.date.slice(0,7)]);
    const entries = entry ? [entry, ...rows] : rows.filter(r => r.id !== removeId);
    tx.set(ref, { entries, updatedAt: Date.now() }, { merge: true });
  });
  return { status: "committed" };
}

registerOfflineHandler("CASHBOOK_CHANGE", mutateCashbook);

async function submitChange(uid, payload) {
  if (navigator.onLine) {
    try { return await mutateCashbook({ uid, ...payload }); }
    catch (err) { if (err.code !== "unavailable") throw err; }
  }
  await enqueueOfflineTx({ uid, action: "CASHBOOK_CHANGE", payload });
  return { status: "queued_offline" };
}

export async function addCashbookEntry(uid, { date, type, amount, mode, note, receiptKey }) {
  const amt = Number(amount || 0);
  const cleanNote = String(note || "").trim();
  if (!Number.isFinite(amt) || amt <= 0) throw new Error("कृपया योग्य रक्कम (₹) टाका.");
  if (!cleanNote) throw new Error("कृपया तपशील किंवा कारण लिहा.");

  const now = Date.now();
  const dt = date || getIstTodayIso();
  const entry = {
    id: createTxId("cb"),
    ...(receiptKey ? { receiptKey } : {}),
    date: dt,
    ym: dt.slice(0, 7),
    type: type === "out" ? "out" : "in",
    amount: amt,
    mode: mode || "Cash",
    note: cleanNote,
    createdAt: now
  };

  return { ...entry, ...await submitChange(uid, { entry }) };
}

export async function deleteCashbookEntry(uid, entryId) {
  return submitChange(uid, { removeId: entryId });
}

// =========================================================================
// ३. बिझनेस प्रोफाईल व अ‍ॅप सेटिंग्ज सेव्ह करणे
// =========================================================================
export async function saveBusinessProfile(uid, profilePatch) {
  const next = { ...(getState().profile || {}), ...profilePatch };
  localStorage.setItem(PROFILE_KEY + ":" + uid, JSON.stringify(next));
  setState({ profile: next });

  if (uid && navigator.onLine) {
    await getUserPaths(uid).root.set({
      bizProfile: {
        bizName: next.bizName || "",
        ownerName: next.ownerName || "",
        mobile: next.mobile || "",
        upiId: next.upiId || ""
      },
      selfUpiId: next.upiId || "",
      selfWaNumber: next.selfWaNumber || "",
      webhookUrl: next.webhookUrl || ""
    }, { merge: true });
  }
}

export async function saveAppSettings(uid, { autoLockMs, defaultRate }) {
  const next = {
    autoLockMs: Number(autoLockMs) || 300000,
    defaultRate: Number.isFinite(Number(defaultRate)) ? Number(defaultRate) : 2,
    updatedAt: Date.now()
  };
  localStorage.setItem(SETTINGS_KEY + ":" + uid, JSON.stringify(next));
  setState({ settings: next });

  if (uid && navigator.onLine) {
    await getUserPaths(uid).appSettings.set(next, { merge: true });
  }
}

// =========================================================================
