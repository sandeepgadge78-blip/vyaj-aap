"use strict";

const crypto = require("node:crypto");
const { getFirestore } = require("firebase-admin/firestore");
const { onRequest, onCall, HttpsError } = require("firebase-functions/v2/https");

function verifyHmacSignature(rawBody, signature, secret) {
  if (!secret || !signature) return false;
  const expected = crypto.createHmac("sha256", secret).update(rawBody).digest("hex");
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(String(signature), "utf8");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// 1. Health Check endpoint for the in-app Google Cloud Setup Hub
exports.enterpriseHealthCheck = onRequest({ cors: true }, (req, res) => {
  res.status(200).json({
    ok: true,
    service: "vyaj-aap-enterprise-v4",
    projectId: process.env.GCLOUD_PROJECT || "hishob-4b548",
    timestamp: new Date().toISOString()
  });
});

// 2. Automated Payment Gateway Webhook Receiver (Razorpay / Cashfree / UPI)
exports.paymentWebhook = onRequest({ timeoutSeconds: 60 }, async (req, res) => {
  if (req.method !== "POST") {
    res.status(405).json({ error: "POST required" });
    return;
  }
  const secret = process.env.PAYMENT_WEBHOOK_SECRET || "";
  const sig = req.headers["x-razorpay-signature"] || req.headers["x-webhook-signature"] || "";
  const rawBody = req.rawBody ? req.rawBody.toString("utf8") : JSON.stringify(req.body || {});
  if (secret && !verifyHmacSignature(rawBody, sig, secret)) {
    res.status(401).json({ error: "Invalid webhook signature" });
    return;
  }

  const body = req.body || {};
  const uid = String(req.query.uid || body.notes?.uid || body.uid || "").trim();
  if (!uid) {
    res.status(400).json({ error: "Missing owner uid in query or payload.notes.uid" });
    return;
  }

  const eventId = String(body.event_id || body.payload?.payment?.entity?.id || `wh_${Date.now()}`).replace(/[^a-zA-Z0-9_-]/g, "_");
  const amountPaise = Number(body.payload?.payment?.entity?.amount || 0);
  const amount = amountPaise > 0 ? amountPaise / 100 : Number(body.amount || 0);
  const db = getFirestore();
  await db.collection("users").doc(uid).collection("webhookEvents").doc(eventId).set({
    id: eventId,
    provider: String(body.provider || (req.headers["x-razorpay-signature"] ? "razorpay" : "gateway")),
    eventType: String(body.event || "payment.captured"),
    amount,
    referenceId: String(body.payload?.payment?.entity?.acquirer_data?.upi_transaction_id || eventId),
    status: "received",
    receivedAt: new Date().toISOString()
  }, { merge: true });

  res.status(200).json({ ok: true, eventId });
});

// 3. Server-Side WhatsApp Business Cloud API Proxy (keeps Meta token in Google Cloud Secret Manager)
exports.sendWhatsAppTemplate = onCall({ timeoutSeconds: 30 }, async (request) => {
  if (!request.auth) throw new HttpsError("unauthenticated", "Login required.");
  const token = process.env.WHATSAPP_CLOUD_TOKEN || "";
  const phoneNumberId = String(request.data?.phoneNumberId || process.env.WHATSAPP_PHONE_NUMBER_ID || "").trim();
  const to = String(request.data?.to || "").replace(/\D/g, "");
  const templateName = String(request.data?.templateName || "vyaj_due_reminder_mr").trim();
  if (!token || !phoneNumberId) {
    throw new HttpsError("failed-precondition", "Configure WHATSAPP_CLOUD_TOKEN in Google Cloud Secret Manager.");
  }
  if (to.length < 10) throw new HttpsError("invalid-argument", "Invalid recipient phone number.");

  const resp = await fetch(`https://graph.facebook.com/v21.0/${encodeURIComponent(phoneNumberId)}/messages`, {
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
    })
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) throw new HttpsError("internal", `WhatsApp API error: ${JSON.stringify(data).slice(0, 180)}`);
  return { ok: true, data };
});

// 4. Server-Side Indian DLT SMS Gateway Proxy
exports.sendDltSms = onCall({ timeoutSeconds: 30 }, async (request) => {
  if (!request.auth) throw new HttpsError("unauthenticated", "Login required.");
  const apiKey = process.env.SMS_DLT_API_KEY || "";
  const gatewayUrl = process.env.SMS_DLT_GATEWAY_URL || "";
  if (!apiKey || !gatewayUrl) {
    throw new HttpsError("failed-precondition", "Configure SMS_DLT_API_KEY and SMS_DLT_GATEWAY_URL in Google Cloud env.");
  }
  const resp = await fetch(gatewayUrl, {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      to: String(request.data?.to || ""),
      senderId: String(request.data?.senderId || ""),
      peId: String(request.data?.peId || ""),
      templateId: String(request.data?.templateId || ""),
      message: String(request.data?.message || "")
    })
  });
  const out = await resp.text().catch(() => "");
  if (!resp.ok) throw new HttpsError("internal", `DLT SMS error (${resp.status}): ${out.slice(0, 140)}`);
  return { ok: true, response: out.slice(0, 200) };
});
