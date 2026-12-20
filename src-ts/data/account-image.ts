// A logical copy of ledger data. A missing section in an older file means “not backed up”. (src-ts/data/account-image.ts)
import { auth, Timestamp, FieldValue, getUserPaths } from "../core/firebase.js";
import { getState, assertNotDemoSandbox, isDemoSandboxActive } from "../core/store.js";

export function buildAuditPayload(uid: string, action: string, details: unknown, userEmail = "") {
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

export function writeAtomicAuditLog(tx: any, uid: string, action: string, details: unknown, userEmail = "", auditId?: string) {
  const g = globalThis as unknown as { __vyajServer?: unknown };
  if (!uid || g.__vyajServer) return null;
  assertNotDemoSandbox("ऑडिट नोंद");
  const id = typeof globalThis.crypto?.randomUUID === "function"
    ? `aud_${globalThis.crypto.randomUUID()}`
    : `aud_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
  const ref = getUserPaths(uid).auditLogs.doc(auditId || id);
  const payload = buildAuditPayload(uid, action, details, userEmail);
  tx.set(ref, payload);
  return payload;
}

export function requireAccount(uid: string): void {
  assertNotDemoSandbox();
  if (!uid || auth.currentUser?.uid !== uid || isDemoSandboxActive()) {
    throw new Error("खाते बदलले आहे किंवा Demo मोड चालू आहे. पुन्हा उघडा.");
  }
}

export function stableJson(value: unknown): string {
  return JSON.stringify(value, (_, item) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return item;
    return Object.fromEntries(Object.keys(item).sort().map((key) => [key, (item as Record<string, unknown>)[key]]));
  });
}

export function portable(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(portable);
  if (!value || typeof value !== "object") return value;
  if (value instanceof Date) return value.toISOString();
  const rec = value as { seconds?: unknown; nanoseconds?: unknown; toDate?: unknown };
  if (value instanceof Timestamp) return { __vyajTimestamp: [rec.seconds as number, rec.nanoseconds as number] };
  const win = typeof window !== "undefined" ? (window as unknown as { firebase?: { firestore?: { Timestamp?: new (...args: unknown[]) => unknown } } }) : undefined;
  if (
    (win?.firebase?.firestore?.Timestamp && value instanceof win.firebase.firestore.Timestamp) ||
    (typeof rec.seconds === "number" && typeof rec.nanoseconds === "number" && typeof rec.toDate === "function")
  ) {
    return { __vyajTimestamp: [rec.seconds, rec.nanoseconds] };
  }
  if (Object.getPrototypeOf(value) !== Object.prototype || "__vyajTimestamp" in value)
    throw new Error("नोंदीत असमर्थित डेटा प्रकार आहे. बॅकअप थांबवला.");
  const obj = value as Record<string, unknown>;
  return Object.fromEntries(
    Object.keys(obj).sort().map((k) => [k, portable(obj[k])])
  );
}

export function unpack(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(unpack);
  if (!value || typeof value !== "object") return value;
  const obj = value as Record<string, unknown>;
  if (Object.hasOwn(obj, "__vyajTimestamp")) {
    const t = obj.__vyajTimestamp;
    if (Object.keys(obj).length !== 1 || !Array.isArray(t) || t.length !== 2 ||
        !Number.isInteger(t[0]) || !Number.isInteger(t[1]) || t[0] < -62135596800 ||
        t[0] > 253402300799 || t[1] < 0 || t[1] >= 1000000000)
      throw new Error("बॅकअपमधील टाइमस्टॅम्प अवैध आहे.");
    const [s, n] = t;
    return new Timestamp(s, n);
  }
  return Object.fromEntries(Object.entries(obj).map(([k, v]) => [k, unpack(v)]));
}

export const V4_COLLECTION_NAMES = [
  "cashbookChunks",
  "loanProducts",
  "kycProfiles",
  "guarantors",
  "teamMembers",
  "branches",
  "approvalQueue",
  "agentCollections",
  "accountingLedger"
] as const;

export async function readAccountImage(uid: string) {
  requireAccount(uid);
  const paths = getUserPaths(uid);
  const source = { source: "server" };
  const revision = paths.ledgerRevision || paths.root.collection("meta").doc("ledgerRevision");
  const version = (await revision.get(source)).data()?.version;
  const readList = async (ref: any) => (await ref.get(source)).docs.map((d: any) => ({ ...(portable(d.data()) as Record<string, unknown>), id: d.id }));
  const safeCol = (name: string) => paths.root?.collection?.(name);
  const safeMeta = (name: string) => paths.root?.collection?.("meta")?.doc?.(name);
  const readSafeList = async (name: string) => {
    const col = safeCol(name);
    if (!col) return [];
    return readList(col);
  };
  const readSafeDoc = async (name: string) => {
    const docRef = safeMeta(name);
    if (!docRef) return null;
    const snap = await docRef.get(source);
    return snap?.exists ? portable(snap.data()) : null;
  };

  const [
    borrowers, udhaari, cb, root, settings, statements,
    cashbookChunks, loanProducts, kycProfiles, guarantors,
    teamMembers, branches, approvalQueue, agentCollections, accountingLedger,
    capitalLedger, cloudIntegrations
  ] = await Promise.all([
    readList(paths.borrowers), readList(paths.udhaari), paths.cashbook.get(source),
    paths.root.get(source), paths.appSettings.get(source), readList(paths.monthlyArchives),
    ...V4_COLLECTION_NAMES.map((n) => readSafeList(n)),
    readSafeDoc("capitalLedger"),
    readSafeDoc("cloudIntegrations")
  ]);
  const courtCases = await readSafeList("courtCases");
  const courtDocuments: Array<{ caseId: string; doc: any }> = [];
  for (const row of courtCases) {
    const collection = safeCol("courtCases").doc(row.id).collection("docs");
    const pages = await readList(collection);
    const ids = new Set(pages.map((page: any) => page.id));
    for (const file of row.caseFiles || []) {
        if (!Array.isArray(file.pageSubDocIds) || !file.pageSubDocIds.length || !/^[a-f0-9]{64}$/.test(file.sha256)) throw new Error("Incomplete PDF manifest");
      }
      for (const meta of [...(row.courtDocs || []), ...(row.caseFiles || [])]) {
      for (const id of [...(meta.pageSubDocIds || []), ...(meta.subDocId ? [meta.subDocId] : [])]) {
        if (!ids.has(id)) throw new Error("केसचे कागदपत्र अपूर्ण आहे. पुन्हा प्रयत्न करा.");
      }
    }
    for (const doc of pages) courtDocuments.push({ caseId: row.id, doc });
  }
  if (stableJson(courtCases) !== stableJson(await readSafeList("courtCases"))) {
    throw new Error("केस बदलली आहे. पुन्हा बॅकअप घ्या.");
  }
  const documents: Array<{ borrowerId: string; doc: unknown }> = [];
  for (let i = 0; i < borrowers.length; i += 6) {
    const batch = borrowers.slice(i, i + 6);
    const lists = await Promise.all(batch.map((row: any) => readList(paths.borrowerDocs(String(row.id)))));
    lists.forEach((list, index) => {
      for (const doc of list) {
        documents.push({ borrowerId: String(batch[index].id), doc });
      }
    });
  }
  requireAccount(uid);
  if ((await revision.get(source)).data()?.version !== version) throw new Error("बॅकअप घेताना नोंदी बदलल्या. पुन्हा प्रयत्न करा.");
  const d = root.data() || {};
  const cleanBiz = (d.bizProfile ? portable(d.bizProfile) : {}) as Record<string, unknown>;
  return {
    ownerUid: uid, format: 4, borrowers, udhaari, documents, statements, courtCases, courtDocuments,
    cashbook: portable(cb.data()?.entries || []),
    profile: { ...cleanBiz, selfWaNumber: d.selfWaNumber || "", webhookUrl: d.webhookUrl || "", upiId: cleanBiz?.upiId || d.selfUpiId || "" },
    settings: settings.exists ? portable(settings.data()) : null,
    cashbookChunks,
    loanProducts,
    kycProfiles,
    guarantors,
    teamMembers,
    branches,
    approvalQueue,
    agentCollections,
    accountingLedger,
    capitalLedger,
    cloudIntegrations
  };
}

export function localAccountImage(uid: string) {
  requireAccount(uid);
  const st = getState();
  if (st.user?.uid !== uid) throw new Error("खाते लोड होत आहे.");
  return {
    ownerUid: uid, partial: true, ...(portable({
      borrowers: st.borrowers, udhaari: st.udhaari, cashbook: st.cashbook,
      profile: st.profile, settings: st.settings
    }) as Record<string, unknown>)
  };
}

export async function wipeAccountCloudData(uid: string): Promise<never> {
  requireAccount(uid);
  // Protected records cannot be recursively verified or erased by a client.
  throw new Error("पूर्ण डेटा हटवण्यासाठी सुरक्षित सर्व्हर सेवा आवश्यक आहे. कोणताही डेटा हटवलेला नाही.");
}
