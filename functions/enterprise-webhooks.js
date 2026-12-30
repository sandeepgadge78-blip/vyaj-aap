"use strict";

const crypto = require("node:crypto");
const { getFirestore, FieldValue } = require("firebase-admin/firestore");
const { onRequest, onCall, HttpsError } = require("firebase-functions/v2/https");

const ALLOWED_UID_RE = /^[A-Za-z0-9_-]{8,128}$/;
const ALLOWED_EVENT_ID_RE = /^[A-Za-z0-9_-]{4,128}$/;
const ALLOWED_TEMPLATE_RE = /^[a-z0-9_]{2,128}$/;
const MAX_DAILY_COMMS_DEFAULT = 100;

function isSafeDocId(id, re) {
  const s = String(id || "").trim();
  return Boolean(s && re.test(s) && !s.startsWith("__") && !s.includes("..") && !s.includes("/"));
}

function timingSafeStrEq(expected, actual) {
  const a = Buffer.from(String(expected || ""), "utf8");
  const b = Buffer.from(String(actual || ""), "utf8");
  return a.length > 0 && a.length === b.length && crypto.timingSafeEqual(a, b);
}

function verifyHmacSignature(rawBody, signature, secret, timestamp = "") {
  if (!secret || !signature) return false;
  const sig = String(signature).trim();
  const hexExpected = crypto.createHmac("sha256", secret).update(rawBody).digest("hex");
  if (timingSafeStrEq(hexExpected, sig.toLowerCase())) return true;
  const b64RawExpected = crypto.createHmac("sha256", secret).update(rawBody).digest("base64");
  if (timingSafeStrEq(b64RawExpected, sig)) return true;
  if (timestamp) {
    const b64TsExpected = crypto.createHmac("sha256", secret).update(String(timestamp) + rawBody).digest("base64");
    if (timingSafeStrEq(b64TsExpected, sig)) return true;
  }
  return false;
}

function parseRupeeStringToPaise(val) {
  const s = String(val ?? "").trim();
  if (!/^\d+(?:\.\d{1,2})?$/.test(s)) return 0n;
  const [whole, frac = ""] = s.split(".");
  return BigInt(whole) * 100n + BigInt(frac.padEnd(2, "0"));
}

function formatPaiseDisplay(paise) {
  const whole = paise / 100n;
  const rem = paise % 100n;
  return Number(`${whole}.${rem.toString().padStart(2, "0")}`);
}

function getIstDateIso() {
  return new Date(Date.now() + 19800000).toISOString().slice(0, 10);
}

async function assertCommsAuthorizedAndCountQuota(uid, authToken) {
  const db = getFirestore();
  const entRef = db.collection("users").doc(uid).collection("meta").doc("entitlements");
  const quotaRef = db.collection("users").doc(uid).collection("meta").doc(`commsQuota_${getIstDateIso()}`);

  await db.runTransaction(async (tx) => {
    const [entSnap, quotaSnap] = await Promise.all([tx.get(entRef), tx.get(quotaRef)]);
    const ent = entSnap.exists ? entSnap.data() || {} : {};
    const claimAllowed = authToken?.canSendComms === true;
    const entAllowed = ent.canSendComms === true;
    if (!claimAllowed && !entAllowed) {
      throw new HttpsError("permission-denied", "Messaging entitlement (canSendComms) is not enabled for this account.");
    }
    const maxLimit = Number.isInteger(Number(ent.dailyCommsLimit)) && Number(ent.dailyCommsLimit) > 0
      ? Number(ent.dailyCommsLimit)
      : MAX_DAILY_COMMS_DEFAULT;
    const used = Number(quotaSnap.exists ? quotaSnap.data()?.count || 0 : 0);
    if (used >= maxLimit) {
      throw new HttpsError("resource-exhausted", `Daily messaging quota (${maxLimit}) reached.`);
    }
    tx.set(quotaRef, {
      date: getIstDateIso(),
      count: used + 1,
      updatedAt: FieldValue.serverTimestamp()
    }, { merge: true });
  });
}

// 1. Health Check endpoint for the in-app Google Cloud Setup Hub
exports.enterpriseHealthCheck = onRequest({ cors: true, maxInstances: 10 }, (_req, res) => {
  res.status(200).json({
    ok: true,
    service: "vyaj-aap-enterprise-v4",
    projectId: process.env.GCLOUD_PROJECT || "hishob-4b548",
    timestamp: new Date().toISOString()
  });
});

// 2. Automated Payment Gateway Webhook Receiver (Razorpay / Cashfree / UPI) — Fail-Closed & Idempotent
exports.paymentWebhook = onRequest({ timeoutSeconds: 60, maxInstances: 10 }, async (req, res) => {
  if (req.method !== "POST") {
    res.status(405).json({ error: "POST required" });
    return;
  }

  const secret = String(process.env.PAYMENT_WEBHOOK_SECRET || "").trim();
  if (!secret) {
    res.status(503).json({ error: "PAYMENT_WEBHOOK_SECRET is not configured on server (fail-closed)" });
    return;
  }

  const sig = req.headers["x-razorpay-signature"] || req.headers["x-webhook-signature"] || "";
  const webhookTs = String(req.headers["x-webhook-timestamp"] || "").trim();
  const allowLegacyNoTs = String(process.env.ALLOW_LEGACY_WEBHOOK_NO_TS || "") === "1";
  if (!webhookTs && !allowLegacyNoTs) {
    res.status(401).json({ error: "Missing required x-webhook-timestamp header" });
    return;
  }
  if (webhookTs) {
    const tsNum = Number(webhookTs);
    const tsMs = tsNum > 1e12 ? tsNum : tsNum * 1000;
    if (!Number.isFinite(tsMs) || Math.abs(Date.now() - tsMs) > 300_000) {
      res.status(401).json({ error: "Stale or replayed webhook timestamp" });
      return;
    }
  }
  const rawBody = req.rawBody ? req.rawBody.toString("utf8") : JSON.stringify(req.body || {});
  if (Buffer.byteLength(rawBody, "utf8") > 262144) {
    res.status(413).json({ error: "Webhook payload too large" });
    return;
  }
  if (!verifyHmacSignature(rawBody, sig, secret, webhookTs)) {
    res.status(401).json({ error: "Invalid webhook signature" });
    return;
  }

  const body = req.body && typeof req.body === "object" ? req.body : {};
  const uid = String(req.query?.uid || body.notes?.uid || body.data?.order?.order_tags?.uid || body.uid || "").trim();
  if (!isSafeDocId(uid, ALLOWED_UID_RE)) {
    res.status(400).json({ error: "Invalid or missing owner uid" });
    return;
  }

  const eventType = String(body.event || body.type || "").trim();
  if (eventType !== "payment.captured" && eventType !== "PAYMENT_SUCCESS_WEBHOOK") {
    res.status(202).json({ ok: true, ignored: true, reason: "Unsupported event type" });
    return;
  }

  const rpEntity = body.payload?.payment?.entity;
  const cfPayment = body.data?.payment;
  const currency = String(rpEntity?.currency || cfPayment?.payment_currency || body.currency || "").toUpperCase();
  if (currency !== "INR") {
    res.status(400).json({ error: "Only INR currency is accepted" });
    return;
  }

  if (rpEntity && rpEntity.status && String(rpEntity.status).toLowerCase() !== "captured") {
    res.status(202).json({ ok: true, ignored: true, reason: "Payment not captured" });
    return;
  }
  if (cfPayment && cfPayment.payment_status && String(cfPayment.payment_status).toUpperCase() !== "SUCCESS") {
    res.status(202).json({ ok: true, ignored: true, reason: "Cashfree payment not SUCCESS" });
    return;
  }

  let amountPaise = 0n;
  if (rpEntity?.amount !== undefined && rpEntity?.amount !== null && /^\d+$/.test(String(rpEntity.amount))) {
    amountPaise = BigInt(String(rpEntity.amount));
  } else if (cfPayment?.payment_amount !== undefined && cfPayment?.payment_amount !== null) {
    amountPaise = parseRupeeStringToPaise(cfPayment.payment_amount);
  } else if (body.amountPaise !== undefined && /^\d+$/.test(String(body.amountPaise))) {
    amountPaise = BigInt(String(body.amountPaise));
  } else if (body.amount !== undefined) {
    amountPaise = parseRupeeStringToPaise(body.amount);
  }

  if (amountPaise <= 0n || amountPaise > 100000000000n) {
    res.status(400).json({ error: "Invalid payment amount" });
    return;
  }

  const rawEventId = String(body.event_id || rpEntity?.id || cfPayment?.cf_payment_id || "").trim();
  if (!isSafeDocId(rawEventId, ALLOWED_EVENT_ID_RE)) {
    res.status(400).json({ error: "Missing or invalid event_id / payment id" });
    return;
  }

  const db = getFirestore();
  const userSnap = await db.collection("users").doc(uid).get();
  if (!userSnap.exists) {
    res.status(404).json({ error: "Owner account does not exist" });
    return;
  }

  const docRef = db.collection("users").doc(uid).collection("webhookEvents").doc(rawEventId);
  try {
    await docRef.create({
      id: rawEventId,
      provider: String(body.provider || (req.headers["x-razorpay-signature"] ? "razorpay" : "cashfree")),
      eventType,
      currency: "INR",
      amountPaise: amountPaise.toString(),
      amount: formatPaiseDisplay(amountPaise),
      referenceId: String(rpEntity?.acquirer_data?.upi_transaction_id || cfPayment?.bank_reference || rawEventId).slice(0, 128),
      status: "received",
      receivedAt: new Date().toISOString()
    });
  } catch (err) {
    if (err?.code === 6 || String(err?.message || "").includes("ALREADY_EXISTS")) {
      res.status(200).json({ ok: true, duplicate: true, eventId: rawEventId });
      return;
    }
    throw err;
  }

  res.status(200).json({ ok: true, eventId: rawEventId });
});

// 3. Server-Side WhatsApp Business Cloud API Proxy (App Check + Entitlement + Daily Quota + Server phoneNumberId)
exports.sendWhatsAppTemplate = onCall({ timeoutSeconds: 30, enforceAppCheck: true, maxInstances: 10 }, async (request) => {
  if (!request.auth) throw new HttpsError("unauthenticated", "Login required.");

  const token = String(process.env.WHATSAPP_CLOUD_TOKEN || "").trim();
  const phoneNumberId = String(process.env.WHATSAPP_PHONE_NUMBER_ID || "").trim();
  if (!token || !/^\d{5,32}$/.test(phoneNumberId)) {
    throw new HttpsError("failed-precondition", "Configure WHATSAPP_CLOUD_TOKEN and WHATSAPP_PHONE_NUMBER_ID on server.");
  }

  const to = String(request.data?.to || "").replace(/\D/g, "");
  const templateName = String(request.data?.templateName || "vyaj_due_reminder_mr").trim();
  if (to.length < 10 || to.length > 15) {
    throw new HttpsError("invalid-argument", "Invalid recipient phone number.");
  }
  if (!ALLOWED_TEMPLATE_RE.test(templateName)) {
    throw new HttpsError("invalid-argument", "Invalid WhatsApp template name.");
  }

  await assertCommsAuthorizedAndCountQuota(request.auth.uid, request.auth.token);

  const resp = await fetch(`https://graph.facebook.com/v21.0/${phoneNumberId}/messages`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      messaging_product: "whatsapp",
      to: to.length === 10 ? `91${to}` : to,
      type: "template",
      template: { name: templateName, language: { code: "mr" } }
    }),
    signal: AbortSignal.timeout(10000)
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    throw new HttpsError("internal", `WhatsApp API failed (${resp.status}).`);
  }
  return { ok: true, messageId: String(data?.messages?.[0]?.id || "") };
});

// 4. Server-Side Indian DLT SMS Gateway Proxy (App Check + Entitlement + Daily Quota + Strict Validation)
exports.sendDltSms = onCall({ timeoutSeconds: 30, enforceAppCheck: true, maxInstances: 10 }, async (request) => {
  if (!request.auth) throw new HttpsError("unauthenticated", "Login required.");

  const apiKey = String(process.env.SMS_DLT_API_KEY || "").trim();
  const gatewayUrl = String(process.env.SMS_DLT_GATEWAY_URL || "").trim();
  if (!apiKey || !gatewayUrl.startsWith("https://")) {
    throw new HttpsError("failed-precondition", "Configure SMS_DLT_API_KEY and HTTPS SMS_DLT_GATEWAY_URL in server env.");
  }

  const to = String(request.data?.to || "").replace(/\D/g, "");
  const message = String(request.data?.message || "").trim();
  if (to.length < 10 || to.length > 15 || !message || message.length > 640) {
    throw new HttpsError("invalid-argument", "Invalid SMS recipient or message length.");
  }

  await assertCommsAuthorizedAndCountQuota(request.auth.uid, request.auth.token);

  const resp = await fetch(gatewayUrl, {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      to,
      senderId: String(request.data?.senderId || "").trim().slice(0, 16),
      peId: String(request.data?.peId || "").trim().slice(0, 32),
      templateId: String(request.data?.templateId || "").trim().slice(0, 32),
      message
    }),
    signal: AbortSignal.timeout(10000)
  });
  if (!resp.ok) {
    throw new HttpsError("internal", `DLT SMS request failed (${resp.status}).`);
  }
  return { ok: true };
});
