"use strict";
const { createHash } = require("node:crypto");

const generation = /^(copy_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}_)(0|[1-9][0-9]*)$/i;

const { isDeepStrictEqual } = require("node:util");
const { Timestamp } = require("firebase-admin/firestore");

const V4_COLLECTION_NAMES = [
  "cashbookChunks",
  "loanProducts",
  "kycProfiles",
  "guarantors",
  "teamMembers",
  "branches",
  "approvalQueue",
  "agentCollections",
  "accountingLedger"
];

function portable(value) {
  if (value instanceof Timestamp) return { __vyajTimestamp: [value.seconds, value.nanoseconds] };
  if (Array.isArray(value)) return value.map(portable);
  if (value && typeof value === "object") {
    if (Object.getPrototypeOf(value) !== Object.prototype) throw new Error("Unsupported backup value");
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, portable(v)]));
  }
  return value;
}

async function verifySource(root, image) {
  await root.firestore.runTransaction(async (tx) => {
    const readList = async (col) => (await tx.get(col)).docs.map((d) => ({ ...portable(d.data()), id: d.id }));
    const borrowers = await readList(root.collection("borrowers"));
    const udhaari = await readList(root.collection("udhaari"));
    const statements = await readList(root.collection("monthlyArchives"));
    const documents = [];
    for (const b of borrowers) {
      for (const doc of await readList(root.collection("borrowers").doc(b.id).collection("documents"))) {
        documents.push({ borrowerId: b.id, doc });
      }
    }
    const d = (await tx.get(root)).data() || {};
    const meta = root.collection("meta");
    const cashbook = portable((await tx.get(meta.doc("cashbook"))).data()?.entries || []);
    const settings = portable((await tx.get(meta.doc("appSettings"))).data() || null);
    const cleanBiz = d.bizProfile ? portable(d.bizProfile) : {};
    const profile = {
      ...cleanBiz,
      selfWaNumber: d.selfWaNumber || "",
      webhookUrl: d.webhookUrl || "",
      upiId: cleanBiz?.upiId || d.selfUpiId || ""
    };

    const checks = { borrowers, udhaari, statements, documents, cashbook, settings, profile };
    if ("courtCases" in image || "courtDocuments" in image) {
      checks.courtCases = await readList(root.collection("courtCases"));
      checks.courtDocuments = [];
      for (const row of checks.courtCases) {
        const pages = await readList(root.collection("courtCases").doc(row.id).collection("docs"));
        for (const doc of pages) checks.courtDocuments.push({caseId: row.id, doc});
      }
    }
    if (image.format === 4) {
      for (const name of V4_COLLECTION_NAMES) {
        checks[name] = await readList(root.collection(name));
      }
      const capSnap = await tx.get(meta.doc("capitalLedger"));
      checks.capitalLedger = capSnap.exists ? portable(capSnap.data()) : null;
      const cloudSnap = await tx.get(meta.doc("cloudIntegrations"));
      checks.cloudIntegrations = cloudSnap.exists ? portable(cloudSnap.data()) : null;
    }

    for (const [key, value] of Object.entries(checks)) {
      if (!isDeepStrictEqual(image[key], value)) throw new Error("Snapshot does not match stored " + key);
    }
  }, { readOnly: true });
}

// The last chunk is created after all previous writes have been acknowledged.
// Client rules prohibit replacing or deleting any generation chunk.
async function sealGeneration(root, chunkId, last) {
  const match = generation.exec(chunkId);
  if (!match || !last || !Number.isSafeInteger(last.total) || last.total <= 0 ||
      last.index !== last.total - 1 || Number(match[2]) !== last.index) return;
  const prefix = match[1];
  const seal = root.collection("backupSeals").doc(prefix);
  if ((await seal.get()).exists) return;
  // Match firestore.rules validManifest chunk count cap (500).
  if (last.total > 500) throw new Error("Backup exceeds seal capacity");
  let bytes = 0;
  const parts = [];
  const digest = createHash("sha256");
  for (let i = 0; i < last.total; i++) {
    const part = (await root.collection("cloudBackups").doc(prefix + i).get()).data();
    if (!part || part.index !== i || part.total !== last.total || typeof part.data !== "string") {
      throw new Error("Incomplete backup generation");
    }
    bytes += Buffer.byteLength(part.data);
    if (bytes > 64 * 1024 * 1024) throw new Error("Backup exceeds seal capacity");
    digest.update(part.data);
    parts.push(part.data);
  }
  const image = JSON.parse(parts.join(""));
  const validFormat = image?.format === 3 || image?.format === 4;
  if (image?.ownerUid !== root.id || !validFormat || image.partial ||
      !["borrowers", "udhaari", "cashbook", "statements", "documents"].every((k) => Array.isArray(image[k]))) {
    throw new Error("Invalid account image");
  }
  if (image.format === 4 && !V4_COLLECTION_NAMES.every((k) => Array.isArray(image[k]))) {
    throw new Error("Incomplete v4 account image");
  }
  await verifySource(root, image);
  const createdAt = (await root.collection("cloudBackups").doc(chunkId).get()).createTime;
  const manifest = { isChunked: true, chunkPrefix: prefix, chunkCount: last.total, sha256: digest.digest("hex") };
  try {
    await seal.create({ manifest, createdAt, recovery: image.reason === "pre_restore" });
  } catch (e) {
    if (e.code !== 6) throw e; // Event redelivery can race another successful seal.
  }
}

module.exports = { sealGeneration };
