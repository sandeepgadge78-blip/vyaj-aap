// A logical copy of ledger data. A missing section in an older file means “not backed up”.
import { auth, Timestamp, FieldValue, getUserPaths } from "../core/firebase.js";
import { getState } from "../core/store.js";

export function buildAuditPayload(uid, action, details, userEmail = "") {
  const safeDetails = String(details || "");
  return {
    action,
    detail: safeDetails,
    details: safeDetails,
    ts: new Date().toISOString(),
    recordedAt: FieldValue.serverTimestamp(),
    by: uid,
    ...(userEmail ? { byEmail: userEmail } : {})
  };
}

export function writeAtomicAuditLog(tx, uid, action, details, userEmail = "") {
  if (!uid || globalThis.__vyajServer) return null;
  const id = typeof globalThis.crypto?.randomUUID === "function"
    ? `aud_${globalThis.crypto.randomUUID()}`
    : `aud_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
  const ref = getUserPaths(uid).auditLogs.doc(id);
  const payload = buildAuditPayload(uid, action, details, userEmail);
  tx.set(ref, payload);
  return payload;
}

export function requireAccount(uid) {
  if (!uid || auth.currentUser?.uid !== uid) throw new Error("खाते बदलले आहे. पुन्हा उघडा.");
}

export function stableJson(value) {
  return JSON.stringify(value, (_, item) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return item;
    return Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]]));
  });
}

export function portable(value) {
  if (Array.isArray(value)) return value.map(portable);
  if (!value || typeof value !== "object") return value;
  if (value instanceof Date) return value.toISOString();
  if (value instanceof Timestamp) return { __vyajTimestamp: [value.seconds, value.nanoseconds] };
  if (
    (typeof window !== "undefined" && window.firebase?.firestore?.Timestamp && value instanceof window.firebase.firestore.Timestamp) ||
    (typeof value.seconds === "number" && typeof value.nanoseconds === "number" && typeof value.toDate === "function")
  ) {
    return { __vyajTimestamp: [value.seconds, value.nanoseconds] };
  }
  if (Object.getPrototypeOf(value) !== Object.prototype || "__vyajTimestamp" in value)
    throw new Error("नोंदीत असमर्थित डेटा प्रकार आहे. बॅकअप थांबवला.");
  return Object.fromEntries(
    Object.keys(value).sort().map((k) => [k, portable(value[k])])
  );
}

export function unpack(value) {
  if (Array.isArray(value)) return value.map(unpack);
  if (!value || typeof value !== "object") return value;
  if (Object.hasOwn(value, "__vyajTimestamp")) {
    const t = value.__vyajTimestamp;
    if (Object.keys(value).length !== 1 || !Array.isArray(t) || t.length !== 2 ||
        !Number.isInteger(t[0]) || !Number.isInteger(t[1]) || t[0] < -62135596800 ||
        t[0] > 253402300799 || t[1] < 0 || t[1] >= 1000000000)
      throw new Error("बॅकअपमधील टाइमस्टॅम्प अवैध आहे.");
    const [s, n] = t;
    return new Timestamp(s, n);
  }
  return Object.fromEntries(Object.entries(value).map(([k,v]) => [k, unpack(v)]));
}

export async function readAccountImage(uid) {
  requireAccount(uid);
  const paths = getUserPaths(uid);
  const source = { source: "server" };
  const revision = paths.ledgerRevision || paths.root.collection("meta").doc("ledgerRevision");
  const version = (await revision.get(source)).data()?.version;
  const readList = async ref => (await ref.get(source)).docs.map(d => ({ ...portable(d.data()), id: d.id }));
  const [borrowers, udhaari, cb, root, settings, statements] = await Promise.all([
    readList(paths.borrowers), readList(paths.udhaari), paths.cashbook.get(source),
    paths.root.get(source), paths.appSettings.get(source), readList(paths.monthlyArchives)
  ]);
  const documents = [];
  for (const b of borrowers) {
    for (const doc of await readList(paths.borrowerDocs(b.id))) documents.push({ borrowerId: b.id, doc });
  }
  requireAccount(uid);
  if ((await revision.get(source)).data()?.version !== version) throw new Error("बॅकअप घेताना नोंदी बदलल्या. पुन्हा प्रयत्न करा.");
  const d = root.data() || {};
  const cleanBiz = d.bizProfile ? portable(d.bizProfile) : {};
  return { ownerUid: uid, format: 3, borrowers, udhaari, documents, statements,
    cashbook: portable(cb.data()?.entries || []),
    profile: { ...cleanBiz, selfWaNumber: d.selfWaNumber || "", webhookUrl: d.webhookUrl || "", upiId: cleanBiz?.upiId || d.selfUpiId || "" },
    settings: settings.exists ? portable(settings.data()) : null
  };
}

export function localAccountImage(uid) {
  requireAccount(uid);
  const st = getState();
  if (st.user?.uid !== uid) throw new Error("खाते लोड होत आहे.");
  return { ownerUid: uid, partial: true, ...portable({
    borrowers: st.borrowers, udhaari: st.udhaari, cashbook: st.cashbook,
    profile: st.profile, settings: st.settings
  }) };
}
