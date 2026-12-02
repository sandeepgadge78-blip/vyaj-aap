import { protectedOperation } from "./trusted.js";
import { guardMonths } from "./month-control.js";
// व्याज Infinity X - १००% स्वतंत्र उधारी Repository (Repeat Top-Up, Edit, Passbook, Conversion) (src/data/udhaari-repo.js)

import { db, getUserPaths } from "../core/firebase.js";
import { getState, setState } from "../core/store.js";
import { toPaise, paiseToRupees, getIstTodayIso, getIstParts, getIstCurrentYm, parseStrictDate } from "../core/ledger-v16.js";
import { validateBorrowerCreateInput, assertSafeFirestorePayload } from "../core/financial-validator.js";
import { createTxId, markTxProcessed, enqueueOfflineTx, registerOfflineHandler } from "./offline-queue.js";
import { appendAuditLog, normalizeMobile } from "./borrowers-repo.js";

const VALID_YM_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

let unsubUdhaari = null;

function isOfflineEnv() {
  return typeof navigator !== "undefined" && navigator.onLine === false;
}

export function stopUdhaariSync() {
  if (typeof unsubUdhaari === "function") { unsubUdhaari(); unsubUdhaari = null; }
}

export function startUdhaariSync(uid) {
  stopUdhaariSync();
  const paths = getUserPaths(uid);
  unsubUdhaari = paths.udhaari.onSnapshot(
    (snap) => {
      if (getState().user?.uid !== uid) return;
      const list = snap.docs.map((d) => ({ ...d.data(), id: d.id }));
      setState({ udhaari: list });
    },
    (err) => console.warn("Udhaari Sync Warning:", err)
  );
}

export const addUdhaari = protectedOperation("addUdhaari", addUdhaariLocal);
async function addUdhaariLocal(uid, data, userEmail = "") {
  const name = String(data.name || "").trim();
  const amtP = toPaise(data.amount || 0);
  if (!name || amtP <= 0n) throw new Error("कृपया व्यक्तीचे नाव आणि वैध उधारी रक्कम (₹) टाका.");

  const rawGivenDate = String(data.givenDate || getIstTodayIso()).trim();
  const parsedGiven = parseStrictDate(rawGivenDate);
  if (!parsedGiven.valid) throw new Error(parsedGiven.error || "उधारीची तारीख अयोग्य आहे.");

  const rawProm = String(data.promiseDate || "").trim();
  let promiseDate = "";
  if (rawProm) {
    const parsedProm = parseStrictDate(rawProm);
    if (!parsedProm.valid) throw new Error(parsedProm.error || "वायदा तारीख अयोग्य आहे.");
    promiseDate = parsedProm.iso;
  }

  const nowIso = new Date().toISOString();
  const givenDate = parsedGiven.iso;
  const givenMode = String(data.mode || data.givenMode || "Cash").trim() || "Cash";
  const amountNum = paiseToRupees(amtP);

  const docData = {
    name,
    mobile: normalizeMobile(data.mobile),
    amount: amountNum,
    originalAmount: amountNum,
    paidAmount: 0,
    givenDate,
    givenYm: givenDate.slice(0, 7),
    givenMode,
    promiseDate,
    note: String(data.note || "").trim(),
    status: "pending",
    returnedDate: "",
    returnedYm: "",
    additions: [],
    additionIds: {},
    paymentIds: {},
    payments: [],
    isDeleted: false,
    createdAt: nowIso,
    updatedAt: nowIso
  };
  assertSafeFirestorePayload(docData);

  const safeTxId = data?._txId || createTxId("addud");
  const enqueueAdd = async () => {
    const res = await enqueueOfflineTx({
      uid,
      action: "ADD_UDHAARI",
      txId: safeTxId,
      payload: { data: { ...data, givenDate, promiseDate, mode: givenMode, _txId: safeTxId }, userEmail }
    });
    return { status: "queued_offline", txId: res.txId };
  };

  if (isOfflineEnv() && !data?._fromOfflineQueue) {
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

export const topUpUdhaari = protectedOperation("topUpUdhaari", topUpUdhaariLocal);
async function topUpUdhaariLocal(uid, u, addAmount, {
  date = getIstTodayIso(),
  mode = "Cash",
  note = "",
  promiseDate = undefined,
  postCashbook,
  txId,
  userEmail = "",
  _fromOfflineQueue = false
} = {}) {
  const addP = toPaise(addAmount || 0);
  if (addP <= 0n) throw new Error("कृपया शून्यापेक्षा जास्त वाढीव उधारी रक्कम (₹) टाका.");
  if (!u?.id) throw new Error("उधारी नोंद सापडली नाही.");

  const parsedDate = parseStrictDate(String(date || getIstTodayIso()).trim());
  if (!parsedDate.valid) throw new Error(parsedDate.error || "वाढीव उधारीची तारीख अयोग्य आहे.");
  const addDate = parsedDate.iso;
  const addYm = addDate.slice(0, 7);

  let cleanPromiseDate = undefined;
  if (promiseDate !== undefined) {
    const rawProm = String(promiseDate || "").trim();
    if (!rawProm) {
      cleanPromiseDate = "";
    } else {
      const parsedProm = parseStrictDate(rawProm);
      if (!parsedProm.valid) throw new Error(parsedProm.error || "वायदा तारीख अयोग्य आहे.");
      cleanPromiseDate = parsedProm.iso;
    }
  }

  const safeTxId = txId || createTxId("udtop");
  const cleanMode = String(mode || "Cash").trim() || "Cash";
  const cleanNote = String(note || "").trim();

  const enqueueTopUp = async () => {
    const res = await enqueueOfflineTx({
      uid,
      action: "UDHAARI_TOPUP",
      txId: safeTxId,
      payload: {
        udhaariId: u.id,
        addAmount: paiseToRupees(addP),
        postCashbook:postCashbook ?? null,
        date: addDate,
        mode: cleanMode,
        note: cleanNote,
        promiseDate: cleanPromiseDate,
        userEmail
      }
    });
    return { status: "queued_offline", txId: res.txId };
  };

  if (isOfflineEnv() && !_fromOfflineQueue) {
    return enqueueTopUp();
  }

  const ref = getUserPaths(uid).udhaariDoc(u.id);
  let result;
  try {
    result = await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists || snap.data().isDeleted) throw new Error("उधारी सापडली नाही. नोंद तपासा.");
      const live = snap.data();
      if (live.convertedToBorrowerId || live.status === "converted") {
        throw new Error("ही उधारी आधीच व्याज खात्यात वर्ग केली आहे.");
      }

      const additions = Array.isArray(live.additions) ? live.additions : [];
      if (Object.hasOwn(live.additionIds || {}, safeTxId) || additions.some((a) => a && a.id === safeTxId)) {
        return { status: "duplicate" };
      }

      if (live.givenYm && VALID_YM_RE.test(live.givenYm) && addYm < live.givenYm) {
        throw new Error("वाढीव उधारीचा महिना मूळ उधारी महिन्यापेक्षा आधीचा असू शकत नाही.");
      }

      await guardMonths(tx, uid, [addYm]);

      const prevTotalP = toPaise(live.amount || 0);
      const prevAdditionsP = additions.reduce((s, a) => s + toPaise(a?.amount || 0), 0n);
      const origP = live.originalAmount != null
        ? toPaise(live.originalAmount)
        : (prevTotalP > prevAdditionsP ? prevTotalP - prevAdditionsP : prevTotalP);
      const nextTotalP = prevTotalP + addP;
      const paidP = toPaise(live.paidAmount ?? (live.status === "paid" ? live.amount : 0));
      const nextStatus = paidP >= nextTotalP ? "paid" : (paidP > 0n ? "partial" : "pending");
      const ts = new Date().toISOString();
      const entry = {
        id: safeTxId,
        amount: paiseToRupees(addP),
        date: addDate,
        ym: addYm,
        mode: cleanMode,
        note: cleanNote,
        ts,
        totalAfter: paiseToRupees(nextTotalP)
      };

      const patch = {
        originalAmount: paiseToRupees(origP),
        amount: paiseToRupees(nextTotalP),
        status: nextStatus,
        returnedDate: "",
        returnedYm: "",
        additions: [...additions, entry],
        [`additionIds.${safeTxId}`]: true,
        touchedYms: [addYm],
        updatedAt: ts
      };
      if (cleanPromiseDate !== undefined) patch.promiseDate = cleanPromiseDate;

      assertSafeFirestorePayload(patch);
      tx.update(ref, patch);
      return {
        status: "committed",
        name: live.name || u.name || "",
        nextTotal: paiseToRupees(nextTotalP)
      };
    });
  } catch (err) {
    if (!_fromOfflineQueue && (err?.code === "unavailable" || err?.code === "failed-precondition")) {
      return enqueueTopUp();
    }
    throw err;
  }

  if (result.status === "duplicate") return { status: "duplicate", txId: safeTxId };
  markTxProcessed(safeTxId);
  await appendAuditLog(
    uid,
    "UDHAARI_TOPUP",
    `${result.name} +₹${paiseToRupees(addP)} (एकूण ₹${result.nextTotal})`,
    userEmail
  );
  return { status: "committed", txId: safeTxId, amount: result.nextTotal };
}

export const updateUdhaari = protectedOperation("updateUdhaari", updateUdhaariLocal);
async function updateUdhaariLocal(uid, u, patchData = {}, userEmail = "") {
  if (!u?.id) throw new Error("उधारी नोंद सापडली नाही.");

  const cleanPatch = {};
  if ("name" in patchData) {
    const nextName = String(patchData.name || "").trim();
    if (!nextName) throw new Error("कृपया व्यक्तीचे नाव टाका.");
    cleanPatch.name = nextName;
  }
  if ("mobile" in patchData) {
    cleanPatch.mobile = normalizeMobile(patchData.mobile);
  }
  if ("note" in patchData) {
    cleanPatch.note = String(patchData.note || "").trim();
  }
  if ("promiseDate" in patchData) {
    const rawProm = String(patchData.promiseDate || "").trim();
    if (!rawProm) {
      cleanPatch.promiseDate = "";
    } else {
      const parsedProm = parseStrictDate(rawProm);
      if (!parsedProm.valid) throw new Error(parsedProm.error || "वायदा तारीख अयोग्य आहे.");
      cleanPatch.promiseDate = parsedProm.iso;
    }
  }
  let nextGivenDate = "";
  let nextGivenYm = "";
  if ("givenDate" in patchData) {
    const parsedGiven = parseStrictDate(String(patchData.givenDate || "").trim());
    if (!parsedGiven.valid) throw new Error(parsedGiven.error || "उधारीची तारीख अयोग्य आहे.");
    nextGivenDate = parsedGiven.iso;
    nextGivenYm = nextGivenDate.slice(0, 7);
    cleanPatch.givenDate = nextGivenDate;
    cleanPatch.givenYm = nextGivenYm;
  }

  const ref = getUserPaths(uid).udhaariDoc(u.id);
  const updatedName = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists || snap.data().isDeleted) throw new Error("उधारी सापडली नाही. नोंद तपासा.");
    const live = snap.data();

    const monthsToGuard = [];
    if (nextGivenYm && nextGivenYm !== (live.givenYm || "")) {
      const activityYms = [
        ...(Array.isArray(live.additions) ? live.additions.map((a) => a?.ym) : []),
        ...(Array.isArray(live.payments) ? live.payments.map((p) => p?.ym) : []),
        live.convertedYm
      ].filter((m) => VALID_YM_RE.test(String(m || "")));
      const earliestActivity = activityYms.sort()[0] || "";
      if (earliestActivity && nextGivenYm > earliestActivity) {
        throw new Error("मूळ उधारी महिना वाढीव किंवा परतफेडीच्या महिन्यापेक्षा पुढचा ठेवता येणार नाही.");
      }
      if (VALID_YM_RE.test(String(live.givenYm || ""))) monthsToGuard.push(live.givenYm);
      monthsToGuard.push(nextGivenYm);
    }

    await guardMonths(tx, uid, monthsToGuard);

    const payload = {
      ...cleanPatch,
      ...(monthsToGuard.length ? { touchedYms: Array.from(new Set(monthsToGuard)) } : {}),
      updatedAt: new Date().toISOString()
    };
    assertSafeFirestorePayload(payload);
    tx.update(ref, payload);
    return cleanPatch.name || live.name || u.name || "";
  });

  await appendAuditLog(uid, "UDHAARI_UPDATED", `${updatedName} (माहिती अपडेट)`, userEmail);
  return { status: "committed" };
}

export const collectUdhaariReturn = protectedOperation("collectUdhaariReturn", collectUdhaariReturnLocal);
async function collectUdhaariReturnLocal(uid, u, payAmount, activeYm, { txId, userEmail = "", _fromOfflineQueue = false, mode = "Cash", recordedAt = new Date().toISOString() } = {}) {
  const payP = toPaise(payAmount);
  if (payP <= 0n) throw new Error("कृपया शून्यापेक्षा जास्त रक्कम टाका.");
  if (!u?.id) throw new Error("उधारी नोंद सापडली नाही.");

  const safeTxId = txId || createTxId("udpay");


  if (isOfflineEnv() && !_fromOfflineQueue) {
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
    if (live.convertedToBorrowerId || live.status === "converted") {
      throw new Error("ही उधारी आधीच व्याज खात्यात वर्ग केली आहे. कृपया व्याज खात्यातून वसुली नोंदवा.");
    }
    const payments = live.payments || [];
    if (Object.hasOwn(live.paymentIds || {},safeTxId) || payments.some(p=>p?.id === safeTxId)) {
      const prior = payments.find(p=>p?.id === safeTxId);
      if (!prior || toPaise(prior.amount)!==payP || prior.ym!==ym || (prior.mode || "Cash") !== mode)
        throw new Error("हा ID वेगळ्या परतफेडीसाठी वापरला आहे.");
      return "duplicate";
    }
    if (!VALID_YM_RE.test(ym) || ym < (live.givenYm || "")) throw new Error("परतफेडीचा महिना तपासा.");
    const total = toPaise(live.amount);
    const next = toPaise(live.paidAmount ?? (live.status === "paid" ? live.amount : 0)) + payP;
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

export const convertUdhaariToBorrower = protectedOperation("convertUdhaariToBorrower", convertUdhaariToBorrowerLocal);
async function convertUdhaariToBorrowerLocal(uid, u, loanInput = {}, userEmail = "") {
  if (!u?.id) throw new Error("उधारी नोंद सापडली नाही.");
  if (isOfflineEnv()) {
    throw new Error("उधारी व्याज खात्यात वर्ग करण्यासाठी इंटरनेट (Online) आवश्यक आहे.");
  }

  const parsedLoanDate = parseStrictDate(String(loanInput.loanDate || getIstTodayIso()).trim());
  if (!parsedLoanDate.valid) throw new Error(parsedLoanDate.error || "कर्ज सुरू करण्याची तारीख अयोग्य आहे.");
  const loanDate = parsedLoanDate.iso;
  const startYm = loanDate.slice(0, 7);

  const rate = Number(loanInput.rate ?? 2);
  const rawPeriod = String(loanInput.ratePeriod || "monthly").toLowerCase();
  const ratePeriod = ["monthly", "daily", "yearly"].includes(rawPeriod) ? rawPeriod : "monthly";
  const interestType = loanInput.interestType === "flat" ? "flat" : "reducing";
  const fixedMonthlyInterest = Math.max(0, Number(loanInput.fixedMonthlyInterest || 0));
  const interestDay = Math.max(0, Math.min(31, Math.trunc(Number(loanInput.interestDay || 0))));
  const lateFeePerDay = Math.max(0, Number(loanInput.lateFeePerDay || 0));
  const guarantor = String(loanInput.guarantor || "").trim();
  const customNote = String(loanInput.note || "").trim();

  const paths = getUserPaths(uid);
  const uRef = paths.udhaariDoc(u.id);
  const bRef = paths.borrowers.doc();

  const res = await db.runTransaction(async (tx) => {
    const uSnap = await tx.get(uRef);
    const bSnap = await tx.get(bRef);
    if (!uSnap.exists || uSnap.data().isDeleted) throw new Error("उधारी सापडली नाही. नोंद तपासा.");
    if (bSnap.exists) throw new Error("तांत्रिक त्रुटी: खाते आयडी आधीपासून अस्तित्वात आहे. पुन्हा प्रयत्न करा.");

    const live = uSnap.data();
    if (live.convertedToBorrowerId || live.status === "converted") {
      throw new Error("ही उधारी आधीच व्याज खात्यात वर्ग केली आहे.");
    }

    const totalP = toPaise(live.amount || 0);
    const paidP = toPaise(live.paidAmount ?? (live.status === "paid" ? live.amount : 0));
    const remP = totalP - paidP;
    if (remP <= 0n) {
      throw new Error("उधारीची बाकी शून्य आहे. व्याज खात्यात वर्ग करता येणार नाही.");
    }

    const activityYms = [
      live.givenYm,
      ...(Array.isArray(live.additions) ? live.additions.map((a) => a?.ym) : []),
      ...(Array.isArray(live.payments) ? live.payments.map((p) => p?.ym) : [])
    ].filter((m) => VALID_YM_RE.test(String(m || "")));
    const latestYm = activityYms.sort().slice(-1)[0] || "";
    if (latestYm && startYm < latestYm) {
      throw new Error("व्याज खात्याचा महिना उधारीच्या शेवटच्या व्यवहारापेक्षा आधीचा असू शकत नाही.");
    }

    const principal = paiseToRupees(remP);
    const name = String(live.name || u.name || "").trim();
    validateBorrowerCreateInput({
      name,
      principal,
      rate,
      fixedMonthlyInterest,
      ratePeriod,
      interestType,
      loanDate,
      startYm,
      interestDay,
      lateFeePerDay
    });

    await guardMonths(tx, uid, [startYm]);

    const nowIso = new Date().toISOString();
    const noteText = customNote || (live.note ? `उधारीतून वर्ग (${live.givenDate || ""}) - ${live.note}` : `उधारीतून वर्ग (${live.givenDate || ""})`);
    const borrowerDoc = {
      name,
      loanLabel: String(loanInput.loanLabel || "उधारीतून व्याज खाते").trim(),
      mobile: normalizeMobile(live.mobile || u.mobile || ""),
      principal,
      originalPrincipal: principal,
      v17OpeningPrincipal: principal,
      loanDate,
      startYm,
      rate,
      ratePeriod,
      fixedMonthlyInterest,
      interestType,
      interestDay,
      lateFeePerDay,
      guarantor,
      extraGuarantors: "",
      jobType: "",
      companyDept: "",
      retirementDate: "",
      promiseDate1: "",
      promiseDate2: "",
      promiseDate3: "",
      promiseList: [],
      note: noteText,
      accountStatus: "active",
      isDeleted: false,
      isManualNew: true,
      schemaVersion: 2,
      docVersion: 1,
      processedTxIds: [],
      paymentIds: {},
      paidMonths: {},
      partialPayments: {},
      paymentHistory: [],
      extraPrincipals: [],
      principalReductions: [],
      versionHistory: [],
      followUps: [],
      customPastDues: {},
      customCashPaid: {},
      convertedFromUdhaariId: u.id,
      convertedFromUdhaariDate: live.givenDate || "",
      createdAt: nowIso,
      updatedAt: nowIso
    };

    const udhaariPatch = {
      status: "converted",
      convertedToBorrowerId: bRef.id,
      convertedYm: startYm,
      convertedAt: loanDate,
      convertedAmount: principal,
      touchedYms: [startYm],
      updatedAt: nowIso
    };

    assertSafeFirestorePayload(borrowerDoc);
    assertSafeFirestorePayload(udhaariPatch);

    tx.set(bRef, borrowerDoc);
    tx.update(uRef, udhaariPatch);
    return { borrowerId: bRef.id, name, principal, startYm };
  });

  await appendAuditLog(
    uid,
    "UDHAARI_CONVERTED_TO_LOAN",
    `${res.name} बाकी ₹${res.principal} व्याज खात्यात वर्ग (ID: ${res.borrowerId})`,
    userEmail
  );
  return { status: "committed", borrowerId: res.borrowerId, principal: res.principal, startYm: res.startYm };
}

export const deleteUdhaari = protectedOperation("deleteUdhaari", deleteUdhaariLocal);
async function deleteUdhaariLocal(uid, u, userEmail = "") {
  if (!u?.id) return;
  const ref = getUserPaths(uid).udhaariDoc(u.id);
  await db.runTransaction(async tx => {
    const row = (await tx.get(ref)).data();
    if (!row) return;
    if (row.convertedToBorrowerId || row.status === "converted") {
      throw new Error("ही उधारी व्याज खात्यात वर्ग केलेली असल्यामुळे डिलीट करता येणार नाही.");
    }
    const touched = Array.from(new Set([
      row.givenYm,
      row.returnedYm,
      ...(row.additions || []).map(a => a?.ym),
      ...(row.payments || []).map(p => p?.ym)
    ].filter((m) => VALID_YM_RE.test(String(m || "")))));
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

registerOfflineHandler("UDHAARI_TOPUP", async (payload) => {
  return topUpUdhaari(payload.uid, { id: payload.udhaariId }, payload.addAmount, {
    postCashbook:payload.postCashbook,
    date: payload.date,
    mode: payload.mode || "Cash",
    note: payload.note || "",
    promiseDate: payload.promiseDate,
    txId: payload.txId,
    userEmail: payload.userEmail,
    _fromOfflineQueue: true
  });
});

registerOfflineHandler("ADD_UDHAARI", async (payload) => {
  const id = await addUdhaari(payload.uid, { ...(payload.data || {}), _txId: payload.txId, _offlineDocId: payload.txId, _fromOfflineQueue: true }, payload.userEmail);
  return { status: "committed", id };
});
