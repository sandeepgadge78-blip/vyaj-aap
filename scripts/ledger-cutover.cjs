"use strict";
// Read-only by default. Applying requires an explicit project and independent write freeze.
const {initializeApp} = require("firebase-admin/app");
const {getFirestore,FieldPath,FieldValue} = require("firebase-admin/firestore");
const {createHash} = require("node:crypto");

async function inventory(db,apply) {
  const totals = {accounts:0, payments:0, missingIds:0, conflicts:0, reserved:0};
  const reservations = new Map();
  for (const [kind,field] of [["borrowers","paymentHistory"],["udhaari","payments"]]) {
    let cursor;
    for (;;) {
      let q = db.collectionGroup(kind).orderBy(FieldPath.documentId()).limit(200);
      if (cursor) q = q.startAfter(cursor);
      const page = await q.get();
      for (const doc of page.docs) {
        const [group,uid,col,id,...extra] = doc.ref.path.split("/");
        if (group !== "users" || col !== kind || extra.length) continue;
        totals.accounts++;
        const rows = doc.get(field) ?? [];
        if (!Array.isArray(rows)) { totals.conflicts++; continue; }
        const found = new Set();
        for (const r of rows) {
          totals.payments++;
          const key = r?.txId || r?.id;
          if (!key) { totals.missingIds++; continue; }
          if (typeof key !== "string" || (r.txId && r.id && r.txId !== r.id) || found.has(key)) {
            totals.conflicts++; continue;
          }
          found.add(key);
        }
        // Keep old processed IDs even if the original client retained a shortened history.
        const prior = doc.get("processedTxIds") ?? [];
        if (!Array.isArray(prior)) { totals.conflicts++; continue; }
        for (const key of prior) {
          if (typeof key !== "string" || !key) totals.conflicts++;
          else found.add(key);
        }
        for (const paymentId of found) {
          const hash = createHash("sha256").update(paymentId).digest("hex");
          const path = "users/" + uid + "/transactionIds/" + hash;
          if (reservations.has(path)) totals.conflicts++;
          else reservations.set(path,{paymentId,account:kind + "/" + id});
        }
      }
      if (page.size < 200) break;
      cursor = page.docs.at(-1);
    }
  }
  if (totals.conflicts || !apply) return totals;
  for (const [path,record] of reservations) {
    await db.runTransaction(async tx=>{
      const ref=db.doc(path), prior=(await tx.get(ref)).data();
      if (prior) {
        if (prior.account !== record.account || prior.paymentId !== record.paymentId) throw new Error("Existing registry conflict");
      } else tx.create(ref,{...record,recordedAt:FieldValue.serverTimestamp()});
    });
    totals.reserved++;
  }
  // Presence activates the strict rules. Never clear this marker on rollback.
  await db.doc("integrity/strictLedger").set({enabled:true},{merge:true});
  return totals;
}

if (require.main === module) (async()=>{
  const [project,mode,confirmation] = process.argv.slice(2);
  if (!project || !["--dry-run","--apply"].includes(mode)) throw Error("Supply project ID and --dry-run or --apply");
  const host=process.env.FIRESTORE_EMULATOR_HOST;
  if (host && (!/^(127\.0\.0\.1|localhost):\d+$/.test(host) || !project.startsWith("demo-"))) throw Error("Invalid demo emulator");
  if (!host && (!process.env.GOOGLE_CLOUD_PROJECT || process.env.GOOGLE_CLOUD_PROJECT !== project || project.startsWith("demo-")))
    throw Error("Explicit live project identity required");
  if (mode==="--apply" && confirmation !== project) throw Error("Repeat exact project ID to authorize indexing");
  initializeApp({projectId:project});
  const totals=await inventory(getFirestore(),mode==="--apply");
  console.log(JSON.stringify(totals));
  if (totals.conflicts) process.exitCode=1;
})().catch(e=>{console.error(e.message);process.exitCode=1;});
module.exports={inventory};
