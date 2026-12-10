"use strict";
const {initializeApp} = require("firebase-admin/app");
const {onDocumentCreated} = require("firebase-functions/v2/firestore");
const {sealGeneration} = require("./integrity");
initializeApp();

exports.sealBackup = onDocumentCreated({
  document:"users/{uid}/cloudBackups/{chunkId}", memory:"512MiB", timeoutSeconds:300, retry:true, maxInstances:10
}, async event => {
  const snap = event.data;
  if (snap) await sealGeneration(snap.ref.parent.parent, snap.id, snap.data());
});

exports.stampLegacyAudit = onDocumentCreated({
  document:"users/{uid}/auditLogs/{id}", retry:true, maxInstances:10
}, async event => {
  const snap = event.data;
  if (snap && !snap.data().recordedAt)
    await snap.ref.update({recordedAt:snap.createTime}, {lastUpdateTime:snap.updateTime}).catch(e => {
      // Another delivery already stamped this immutable entry.
      if (e.code !== 9) throw e;
    });
});

const {onCall} = require("firebase-functions/v2/https");
const {execute} = require("./ledger");
exports.ledgerOperation = onCall({timeoutSeconds:120, maxInstances:20},execute);

// Enterprise v4.0 Google Cloud Functions (Webhooks, WhatsApp Cloud API, DLT SMS, Health Check)
const enterpriseWebhooks = require("./enterprise-webhooks");
exports.enterpriseHealthCheck = enterpriseWebhooks.enterpriseHealthCheck;
exports.paymentWebhook = enterpriseWebhooks.paymentWebhook;
exports.sendWhatsAppTemplate = enterpriseWebhooks.sendWhatsAppTemplate;
exports.sendDltSms = enterpriseWebhooks.sendDltSms;
