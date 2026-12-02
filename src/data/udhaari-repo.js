import { guardMonths } from "./month-control.js";
// व्याज Infinity X - १००% स्वतंत्र उधारी Repository (व्याजाच्या हिशोबापेक्षा वेगळे) (src/data/udhaari-repo.js)

import { db, getUserPaths } from "../core/firebase.js";
import { getState, setState } from "../core/store.js";
import { toPaise, paiseToRupees, getIstTodayIso, getIstParts, getIstCurrentYm } from "../core/ledger-v16.js";
import { createTxId, markTxProcessed, enqueueOfflineTx, registerOfflineHandler } from "./offline-queue.js";
import { appendAuditLog, normalizeMobile } from "./borrowers-repo.js";

let unsubUdhaari = null;

export function stopUdhaariSync() {
  if (typeof unsubUdhaari === "function") { unsubUdhaari(); unsubUdhaari = null; }
}

export function startUdhaariSync(uid) {
  stopUdhaariSync();
  const paths = getUserPaths(uid);
  unsubUdhaari = paths.udhaari.onSnapshot(
    (snap) => {
      if (getState().user?.uid !== uid) return;
      const list = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      setState({ udhaari: list });
    },
    (err) => console.warn("Udhaari Sync Warning:", err)
  );
}

export async function addUdhaari(uid, data, userEmail = "") {
  const name = String(data.name || "").trim();
  const amtP = toPaise(data.amount || 0);
  if (!name || amtP <= 0n) throw new Error("कृपया व्यक्तीचे नाव आणि वैध उधारी रक्कम (₹) टाका.");

  const nowIso = new Date().toISOString();
  const givenDate = data.givenDate || getIstTodayIso();
  const docData = {
    name,
    mobile: normalizeMobile(data.mobile),
    amount: paiseToRupees(amtP),
    paidAmount: 0,
    givenDate,
    givenYm: givenDate.slice(0, 7),
    promiseDate: String(data.promiseDate || ""),
    note: String(data.note || "").trim(),
    status: "pending",
    returnedDate: "",
    returnedYm: "",
    payments: [],
    isDeleted: false,
    createdAt: nowIso,
    updatedAt: nowIso
  };

  const safeTxId = data?._txId || createTxId("addud");
  const enqueueAdd = async () => {
    const res = await enqueueOfflineTx({
      uid,
      action: "ADD_UDHAARI",
      txId: safeTxId,
      payload: { data: { ...data, _txId: safeTxId }, userEmail }
    });
    return { status: "queued_offline", txId: res.txId };
  };

  if (!navigator.onLine && !data?._fromOfflineQueue) {
    return enqueueAdd();
  }

  const ref = data?._offlineDocId ? getUserPaths(uid).udhaari.doc(data._offlineDocId) : getUserPaths(uid).udhaari.doc();
  try {
    await db.runTransaction(async tx => {
      const existing = await tx.get(ref);
      if (existing.exists) return;
      await guardMonths(tx, uid, [docData.givenYm]);
      tx.set(ref, docData);
    });
  } catch (err) {
    if (!data?._fromOfflineQueue && (err?.code === "unavailable" || err?.code === "failed-precondition")) {
      return enqueueAdd();
    }
    throw err;
  }
  await appendAuditLog(uid, "UDHAARI_ADDED", `${name} (₹${docData.amount})`, userEmail);
  return ref.id;
}

export async function collectUdhaariReturn(uid, u, payAmount, activeYm, { txId, userEmail = "", _fromOfflineQueue = false, mode = "Cash", recordedAt = new Date().toISOString() } = {}) {
  const payP = toPaise(payAmount);
  if (payP <= 0n) throw new Error("कृपया शून्यापेक्षा जास्त रक्कम टाका.");
  if (!u?.id) throw new Error("उधारी नोंद सापडली नाही.");

  const safeTxId = txId || createTxId("udpay");


  if (!navigator.onLine && !_fromOfflineQueue) {
    const res = await enqueueOfflineTx({
      uid,
      action: "UDHAARI_RETURN",
      txId: safeTxId,
      payload: { udhaariId: u.id, payAmount: paiseToRupees(payP), activeYm: activeYm || getIstCurrentYm(), mode, recordedAt, userEmail }
    });
    return { status: "queued_offline", txId: res.txId };
  }

  const ref = getUserPaths(uid).udhaariDoc(u.id);
  const ym = activeYm || getIstCurrentYm();
  const result = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists || snap.data().isDeleted) throw new Error("उधारी सापडली नाही. नोंद तपासा.");
    const live = snap.data();
    const payments = live.payments || [];
    if (Object.hasOwn(live.paymentIds || {}, safeTxId) || payments.some(p => p.id === safeTxId)) return "duplicate";
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(ym) || ym < (live.givenYm || "")) throw new Error("परतफेडीचा महिना तपासा.");
    const total = toPaise(live.amount);
    const next = toPaise(live.paidAmount || 0) + payP;
    if (next > total) throw new Error("परतफेड सध्याच्या बाकीपेक्षा जास्त आहे.");
    const full = next === total;
    const ts = recordedAt;
    const date = getIstParts(new Date(ts)).isoDate;
    await guardMonths(tx, uid, [ym]);
    tx.update(ref, {
      paidAmount: paiseToRupees(next), status: full ? "paid" : "partial",
      returnedDate: full ? date : "", returnedYm: full ? ym : "",
      [`paymentIds.${safeTxId}`]: true,
      touchedYms: [ym],
      payments: [...payments, { id: safeTxId, amount: paiseToRupees(payP), date, ym, ts, mode, balanceAfter: paiseToRupees(total - next) }],
      updatedAt: ts
    });
    return "committed";
  });
  if (result === "duplicate") return { status: result, txId: safeTxId };
  markTxProcessed(safeTxId);
  await appendAuditLog(uid, "UDHAARI_RETURNED", `${u.name} परत ₹${paiseToRupees(payP)}`, userEmail);
  return { status: "committed", txId: safeTxId };
}

export async function deleteUdhaari(uid, u, userEmail = "") {
  if (!u?.id) return;
  const ref = getUserPaths(uid).udhaariDoc(u.id);
  await db.runTransaction(async tx => {
    const row = (await tx.get(ref)).data();
    if (!row) return;
    const touched = Array.from(new Set([row.givenYm, row.returnedYm, ...(row.payments || []).map(p => p.ym)].filter((m) => /^\d{4}-(0[1-9]|1[0-2])$/.test(String(m || "")))));
    await guardMonths(tx, uid, touched);
    tx.update(ref, { isDeleted: true, ...(touched.length ? { touchedYms: touched } : {}), deletedAt: new Date().toISOString() });
  });
  await appendAuditLog(uid, "UDHAARI_DELETED", `${u.name} (₹${u.amount}) डिलीट`, userEmail);
}

registerOfflineHandler("UDHAARI_RETURN", async (payload) => {
  return collectUdhaariReturn(payload.uid, { id: payload.udhaariId }, payload.payAmount, payload.activeYm, {
    txId: payload.txId, recordedAt: payload.recordedAt, mode: payload.mode || "Cash", userEmail: payload.userEmail, _fromOfflineQueue: true
  });
});

registerOfflineHandler("ADD_UDHAARI", async (payload) => {
  const id = await addUdhaari(payload.uid, { ...(payload.data || {}), _txId: payload.txId, _offlineDocId: payload.txId, _fromOfflineQueue: true }, payload.userEmail);
  return { status: "committed", id };
});
