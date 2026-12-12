"use strict";
const { createHash, randomUUID } = require("node:crypto");
const { getAuth } = require("firebase-admin/auth");
const { getFirestore } = require("firebase-admin/firestore");
const { HttpsError } = require("firebase-functions/v2/https");

const hash = (value) => createHash("sha256").update(value).digest("hex");
const deny = () => {
  throw new HttpsError("failed-precondition", "Refresh the preview and verify the owner");
};

// The callable SDK authenticates the ID token. Live confirmations also require
// a verified App Check token from this web app and an unrevoked login.
async function identify(request, uid) {
  const project = process.env.GCLOUD_PROJECT;
  const token = request.auth.token;
  if (!["password", "google.com"].includes(token?.firebase?.sign_in_provider)) deny();
  const authTime = token.auth_time * 1000;
  if (!Number.isSafeInteger(authTime) || authTime <= 0 || authTime > Date.now()) deny();
  if (process.env.FUNCTIONS_EMULATOR === "true") {
    if (project !== "demo-vyaj-security") deny();
  } else {
    if (project !== "hishob-4b548" || request.app?.appId !== "1:528801714157:web:c7e43ad3b05203b87be1e4")
      deny();
    const raw = request.rawRequest.get("Authorization")?.match(/^Bearer (\S+)$/i)?.[1];
    if (!raw || (await getAuth().verifyIdToken(raw, true)).uid !== uid) deny();
  }
  return authTime;
}

async function validate(tx, root, plan, device, session) {
  const borrower = root.collection("borrowers").doc(plan.borrowerId);
  const meta = root.collection("meta");
  const [account, revision, receipt, archive, managed, strict, flags, registration] = await Promise.all([
    tx.get(borrower),
    tx.get(meta.doc("ledgerRevision")),
    tx.get(borrower.collection("payments").doc(plan.planId)),
    tx.get(root.collection("monthlyArchives").doc(plan.ledgerMonth)),
    tx.get(meta.doc("managedLedger")),
    tx.get(getFirestore().doc("integrity/strictLedger")),
    tx.get(meta.doc("remoteFlags")),
    tx.get(root.collection("sessions").doc(device)),
  ]);
  const killed = flags.data()?.killedFeatures;
  if (
    ["vyajMitraAi", "aiNext", "vyaj_mitra_core"].some((k) => killed?.[k] === true) ||
    (!managed.exists && !strict.exists) ||
    !account.exists ||
    receipt.exists ||
    account.data().paymentIds?.[plan.planId] ||
    archive.data()?.closed ||
    registration.data()?.deviceId !== device ||
    registration.data()?.revoked !== false
  )
    deny();
  const { verifyPlan } = await import("../src/data/ai-plan.js");
  try {
    await verifyPlan(plan, { ...account.data(), id: account.id }, root.id, session, revision.data()?.version);
  } catch {
    deny();
  }
  return registration.updateTime;
}

async function prepare(uid, plan, device, authTime) {
  const root = getFirestore().collection("users").doc(uid);
  const nonce = randomUUID();
  return getFirestore().runTransaction(async (tx) => {
    const registered = await validate(tx, root, plan, device, plan.sessionGeneration);
    // auth_time has second precision. Require a login in a later second.
    const reauthAfter = (Math.floor(Date.now() / 1000) + 1) * 1000;
    if (reauthAfter >= plan.expiresAtMs || authTime >= reauthAfter) deny();
    tx.set(root.collection("aiApprovals").doc(device), {
      registered,
      reauthAfter,
      nonceHash: hash(nonce),
      session: plan.sessionGeneration,
      digest: plan.planDigest,
      planId: plan.planId,
      expires: plan.expiresAtMs,
    });
    return { nonce, reauthAfter };
  });
}

async function verify(tx, root, plan, { device, nonce, authTime }) {
  const ref = root.collection("aiApprovals").doc(device);
  const grant = (await tx.get(ref)).data();
  if (
    !grant ||
    grant.nonceHash !== hash(nonce) ||
    grant.digest !== plan.planDigest ||
    grant.planId !== plan.planId ||
    Date.now() >= grant.expires ||
    authTime < grant.reauthAfter ||
    Date.now() - authTime > 120000
  )
    deny();
  const registered = await validate(tx, root, plan, device, grant.session);
  if (!registered.isEqual(grant.registered)) deny();
  return ref;
}
// V2 receipts predate plan hashes in payment documents. Only the shared
// transaction registry can attest which account actually received this ID.
// This lookup never creates receipts, edits journals or executes an old plan.
async function legacyReceipt(uid, borrowerId, txId) {
  const prefix = "vmop_collect_payment_" + borrowerId + "_";
  if (
    !txId.startsWith(prefix) ||
    !/^\d{4}-(0[1-9]|1[0-2])_[a-z0-9]+_\d+_[a-f0-9]{6}$/.test(txId.slice(prefix.length))
  )
    deny();
  const db = getFirestore();
  const root = db.collection("users").doc(uid);
  const account = root.collection("borrowers").doc(borrowerId);
  const { toPaise } = await import("../src/core/ledger-v16.js");
  return db.runTransaction(
    async (tx) => {
      const [reservation, borrower, receipt] = await tx.getAll(
        root.collection("transactionIds").doc(hash(txId)),
        account,
        account.collection("payments").doc(txId),
      );
      const payment = receipt.data(),
        ledger = borrower.data(),
        record = reservation.data();
      const rows = ledger?.paymentHistory?.filter((row) => row.txId === txId);
      const row = rows?.[0];
      const matched =
        record?.paymentId === txId &&
        record.account === "borrowers/" + borrowerId &&
        ledger?.paymentIds?.[txId] === true &&
        rows?.length === 1 &&
        row.id === txId &&
        payment?.txId === txId &&
        payment.id === txId &&
        !("aiSchema" in payment) &&
        !("planDigest" in payment) &&
        payment.ym === txId.slice(prefix.length, prefix.length + 7) &&
        payment.ym === row.ym &&
        payment.createdAt === row.date &&
        payment.mode === row.mode &&
        payment.type === row.type &&
        typeof payment.amount === "number" &&
        toPaise(payment.amount) > 0n &&
        toPaise(payment.amount) === toPaise(row.amount);
      return { matched, txId };
    },
    { readOnly: true },
  );
}
module.exports = { identify, prepare, verify, legacyReceipt };
