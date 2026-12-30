// Read-only inventory. No chunk payloads, borrower information or credentials in output.
import { pathToFileURL } from "node:url";

export function reviewBackups(latest, references, seals, now = Date.now()) {
  if (!latest?.chunkPrefix || !Array.isArray(references) || !Array.isArray(seals)) {
    throw Error("Missing backup inventory");
  }
  const protectedIds = new Set([latest.chunkPrefix]);
  for (const ref of references) {
    if (!ref?.chunkPrefix) throw Error("Incomplete backup reference");
    protectedIds.add(ref.chunkPrefix);
  }
  const current = seals.find(s => s.id === latest.chunkPrefix);
  if (!current || current.manifest?.sha256 !== latest.sha256 || current.manifest?.chunkCount !== latest.chunkCount) {
    throw Error("Latest backup is not sealed");
  }
  const ordered = [...seals].sort((a,b) => b.createdAtMs - a.createdAtMs);
  const months = new Set();
  let review = 0, chunks = 0;
  for (const [i,s] of ordered.entries()) {
    if (!/^copy_[0-9a-f-]{36}_$/i.test(s.id) || s.manifest?.chunkPrefix !== s.id ||
        !/^[0-9a-f]{64}$/i.test(s.manifest.sha256) || !Number.isSafeInteger(s.manifest.chunkCount) ||
        s.manifest.chunkCount < 1 || !Number.isSafeInteger(s.createdAtMs) || s.createdAtMs <= 0 || s.createdAtMs > now + 300000) {
      throw Error("Unverified generation");
    }
    if (s.recovery !== false || protectedIds.has(s.id)) continue;
    const month = new Date(s.createdAtMs + 19800000).toISOString().slice(0,7);
    if (!months.has(month)) {
      months.add(month);
      continue;
    }
    if (i < 3 || now - s.createdAtMs < 30 * 86400000) continue;
    review++;
    chunks += s.manifest.chunkCount;
  }
  return { readOnly: true, sealed: seals.length, keep: seals.length - review, review, reviewChunks: chunks };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const uid = process.env.VYAJ_OWNER_UID;
  const projectId = process.env.GOOGLE_CLOUD_PROJECT;
  if (!projectId || !uid || uid.includes("/")) throw Error("Set GOOGLE_CLOUD_PROJECT and VYAJ_OWNER_UID");
  const { initializeApp } = await import("firebase-admin/app");
  const { getFirestore } = await import("firebase-admin/firestore");
  const db = getFirestore(initializeApp({ projectId }));
  const root = db.collection("users").doc(uid);
  const result = await db.runTransaction(async tx => {
    const [latest,refs,seals] = await Promise.all([
      tx.get(root.collection("proBackups").doc("latest")),
      tx.get(root.collection("cloudBackups").select("chunkPrefix")),
      tx.get(root.collection("backupSeals").select("manifest","createdAt","recovery"))
    ]);
    return reviewBackups(latest.data(), refs.docs.filter(d => !/^copy_|^latest_chunk_/.test(d.id)).map(d => d.data()),
      seals.docs.map(d => ({...d.data(),id:d.id,createdAtMs:d.data().createdAt?.toMillis()})));
  }, {readOnly:true});
  console.log(JSON.stringify(result));
}
