import { protectedOperation, isServerManagedAccount } from "./trusted.js";
import { guardMonths } from "./month-control.js";
// व्याज Infinity X - कॅशबुक, बिझनेस प्रोफाईल व सेटिंग्ज क्लाउड सिंक व रिस्टोर Repository (src/data/cashbook-repo.js)

import { db, getUserPaths, FieldValue } from "../core/firebase.js";
import { getState, setState } from "../core/store.js";
import { getIstTodayIso, parseStrictDate, toPaise, paiseToRupees } from "../core/ledger-v16.js";
import { assertSafeFirestorePayload } from "../core/financial-validator.js";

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
    settings: readCache(uid, SETTINGS_KEY, { autoLockMs: 300000, defaultRate: 2, autoCashbookLink: false })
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
          autoCashbookLink: Boolean(cloud.autoCashbookLink),
          updatedAt: Number(cloud.updatedAt) || Date.now()
        };
        localStorage.setItem(SETTINGS_KEY + ":" + uid, JSON.stringify(merged));
        setState({ settings: merged });
      } else if (Number(local.updatedAt || 0) > Number(cloud.updatedAt || 0) && navigator.onLine) {
        await paths.appSettings.set(local, { merge: true }).catch(() => {});
      }
    }
  } catch (err) {
    console.warn("Settings Pull Warning:", err?.message);
  }

}

// कॅशबुकच्या कोणत्याही बदलापूर्वी दिनांक आणि महिना एकमेकांशी जुळतात का तपासा.
function cashbookMonth(row) {
  const parsed = typeof row?.date === "string" ? parseStrictDate(row.date) : { valid: false };
  if (!parsed.valid || (row.ym !== undefined && row.ym !== null && row.ym !== "" && row.ym !== parsed.iso.slice(0, 7))) {
    throw new Error("कॅशबुक नोंदीची तारीख आणि महिना जुळत नाहीत. जुनी नोंद तपासा.");
  }
  return parsed.iso.slice(0, 7);
}

function validCashbookId(id) {
  return typeof id === "string" && id.trim().length > 0 && id.length <= 256 && !id.includes("/");
}

// समान ID किंवा receiptKey चा पुनर्प्रयत्न फक्त आर्थिक तपशील समान असतील तेव्हाच सुरक्षित आहे.
function sameCashMovement(a, b) {
  return a.date === b.date && cashbookMonth(a) === cashbookMonth(b)
    && a.type === b.type && (a.receiptKey || "") === (b.receiptKey || "")
    && typeof a.amount === "number" && Number.isFinite(a.amount)
    && paiseToRupees(toPaise(a.amount)) === a.amount
    && toPaise(a.amount) === toPaise(b.amount)
    && (a.mode || "Cash") === (b.mode || "Cash");
}

// हा pure planner direct-write, offline replay आणि trusted server cashbook साठी समान आहे.
// जुन्या नोंदी normalize किंवा delete करू नका; संदिग्ध नोंदी reconciliation साठी जतन करा.
export function planCashbookMutation(rows, { entry, removeId } = {}) {
  if (!Array.isArray(rows) || rows.some(r => !r || typeof r !== "object" || Array.isArray(r))) {
    throw new Error("कॅशबुकची जुनी रचना अवैध आहे. डेटा बदलण्याआधी तपासणी करा.");
  }
  const adding = entry !== undefined && entry !== null;
  const removing = removeId !== undefined && removeId !== null;
  if (adding === removing) throw new Error("कॅशबुक बदलाचा प्रकार अवैध आहे.");
  if (adding) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry) || !validCashbookId(entry.id)
        || !["in", "out"].includes(entry.type) || typeof entry.amount !== "number"
        || !Number.isFinite(entry.amount) || toPaise(entry.amount) <= 0n
        || paiseToRupees(toPaise(entry.amount)) !== entry.amount
        || (entry.receiptKey !== undefined && (typeof entry.receiptKey !== "string" || !entry.receiptKey.trim()))) {
      throw new Error("कॅशबुक नोंदीची रक्कम किंवा माहिती अवैध आहे.");
    }
    const ym = cashbookMonth(entry);
    if (entry.ym !== ym) throw new Error("नवीन कॅशबुक नोंदीचा महिना आवश्यक आहे.");
    assertSafeFirestorePayload(entry);
    const matches = rows.filter(r => r.id === entry.id || (entry.receiptKey && r.receiptKey === entry.receiptKey));
    if (matches.length > 0) {
      if (matches.length === 1 && sameCashMovement(matches[0], entry)) return null;
      throw Object.assign(new Error("कॅशबुक ID किंवा पावतीचा डेटा वेगळा आहे. दुहेरी नोंद तपासा."), { code: "VYAJ_CONFLICT" });
    }
    return { entries: [entry, ...rows], ym };
  }
  if (!validCashbookId(removeId)) throw new Error("कॅशबुक नोंदीचा ID अवैध आहे.");
  const matches = rows.filter(r => r.id === removeId);
  if (!matches.length) return null;
  if (matches.length !== 1) {
    throw Object.assign(new Error("समान ID च्या अनेक जुन्या कॅशबुक नोंदी आहेत. एकत्र हटवू नका."), { code: "VYAJ_CONFLICT" });
  }
  return { entries: rows.filter(r => r.id !== removeId), ym: cashbookMonth(matches[0]) };
}

const mutateCashbook = ({ uid, entry, removeId }) => writeCashbook(uid, { entry, removeId });
export const writeCashbook = protectedOperation("writeCashbook", async (uid, { entry, removeId }) => {
  const ref = getUserPaths(uid).cashbook;
  await db.runTransaction(async tx => {
    const snap = await tx.get(ref);
    const stored = snap.data()?.entries;
    const change = planCashbookMutation(stored === undefined ? [] : stored, { entry, removeId });
    if (!change) return;
    await guardMonths(tx, uid, [change.ym]);
    tx.set(ref, { entries: change.entries, updatedAt: Date.now() }, { merge: true });
  });
  return { status: "committed" };
});

registerOfflineHandler("CASHBOOK_CHANGE", mutateCashbook);

async function submitChange(uid, payload) {
  if (navigator.onLine) {
    try { return await mutateCashbook({ uid, ...payload }); }
    catch (err) {
      if (err?.code !== "unavailable" && err?.code !== "failed-precondition") throw err;
    }
  }
  await enqueueOfflineTx({ uid, action: "CASHBOOK_CHANGE", payload });
  return { status: "queued_offline" };
}

export async function addCashbookEntry(uid, { date, type, amount, mode, note, receiptKey }) {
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

  return { ...entry, ...await submitChange(uid, { entry }) };
}

// वसुली किंवा सेटलमेंट झाल्यावर सेटिंग चालू असल्यास कॅशबुकमध्ये आपोआप नोंदवा (Duplicate Safe)
export async function maybeAutoPostCashbook({ uid, txId, kind = "borrower", type = "", accountId = "", name = "", amount = 0, mode = "Cash", date = getIstTodayIso(), force = false, label = "व्याज जमा" }) {
  const st = getState();
  if (!uid || globalThis.__vyajServer || (!force && !st.settings?.autoCashbookLink)) return null;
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
  } catch (err) {
    console.warn("Auto-Cashbook Sync Warning:", err?.message || err);
    return null;
  }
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

export async function saveAppSettings(uid, { autoLockMs, defaultRate, autoCashbookLink }) {
  const cur = getState().settings || {};
  const next = {
    autoLockMs: Number(autoLockMs) || 300000,
    defaultRate: Number.isFinite(Number(defaultRate)) ? Number(defaultRate) : 2,
    autoCashbookLink: autoCashbookLink !== undefined ? Boolean(autoCashbookLink) : Boolean(cur.autoCashbookLink),
    updatedAt: Date.now()
  };
  localStorage.setItem(SETTINGS_KEY + ":" + uid, JSON.stringify(next));
  setState({ settings: next });

  if (uid && navigator.onLine) {
    await getUserPaths(uid).appSettings.set(next, { merge: true });
  }
}

export async function saveUserFcmToken(uid, token) {
  if (!uid || !token) return;
  await getUserPaths(uid).root.set(
    { fcmTokens: FieldValue.arrayUnion(token), fcmUpdatedAt: new Date().toISOString() },
    { merge: true }
  );
}

export async function removeUserFcmToken(uid, token) {
  if (!uid || !token) return;
  await getUserPaths(uid).root.update({ fcmTokens: FieldValue.arrayRemove(token) });
}

// =========================================================================
