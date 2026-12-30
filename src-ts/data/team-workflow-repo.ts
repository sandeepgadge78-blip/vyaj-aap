// Vyaj Hishob Vahi v4.0 - Team Roles, Branches, Maker-Checker Queue & Agent Field Collection Repo (src-ts/data/team-workflow-repo.ts)
// Layer: data (Spark + Blaze compatible)

import { auth, db, getUserPaths } from "../core/firebase.js";
import { normalizeRole, buildMakerCheckerRequest, transitionMakerChecker, type MakerCheckerRecord } from "../core/rbac-engine.js";
import { toPaise, paiseToRupees, getIstTodayIso } from "../core/ledger-v16.js";
import { assertSafeFirestorePayload } from "../core/financial-validator.js";
import { requireAccount, writeAtomicAuditLog } from "./account-image.js";
import { createTxId } from "./offline-queue.js";

function col(uid: string, name: string) {
  return getUserPaths(uid).root.collection(name);
}

export async function fetchTeamAndBranches(uid: string): Promise<{
  members: Array<Record<string, any>>;
  branches: Array<Record<string, any>>;
}> {
  requireAccount(uid);
  const [membersSnap, branchesSnap] = await Promise.all([
    col(uid, "teamMembers").get(),
    col(uid, "branches").get()
  ]);
  return {
    members: membersSnap.docs.map((d: any) => ({ ...d.data(), id: d.id })),
    branches: branchesSnap.docs.map((d: any) => ({ ...d.data(), id: d.id }))
  };
}

export async function upsertTeamMember(
  uid: string,
  { memberUid, name, email, mobile = "", role = "agent", branchId = "HQ" }: {
    memberUid?: string;
    name: string;
    email: string;
    mobile?: string;
    role?: string;
    branchId?: string;
  },
  userEmail = ""
) {
  requireAccount(uid);
  const cleanName = String(name || "").trim();
  const cleanEmail = String(email || "").trim().toLowerCase();
  const cleanUid = String(memberUid || "").trim();
  if (!cleanName || !cleanEmail) throw new Error("सदस्याचे नाव व ईमेल आवश्यक आहे.");
  if (!cleanUid || cleanUid.length < 4 || cleanUid.includes("@") || /[^a-zA-Z0-9_-]/.test(cleanUid)) {
    throw new Error("वैध Firebase Auth UID आवश्यक आहे (ईमेल किंवा रिकामे UID चालणार नाही).");
  }
  const normalizedRole = normalizeRole(role);
  if (normalizedRole === "owner") {
    throw new Error("टीम सदस्याला 'owner' रोल देता येत नाही.");
  }
  const id = cleanUid.slice(0, 64);
  const record = {
    id,
    memberUid: id,
    name: cleanName,
    email: cleanEmail,
    mobile: String(mobile || "").replace(/\D/g, "").slice(-10),
    role: normalizedRole,
    branchId: String(branchId || "HQ").trim() || "HQ",
    active: true,
    updatedAt: new Date().toISOString()
  };
  assertSafeFirestorePayload(record);
  await db.runTransaction(async (tx: any) => {
    tx.set(col(uid, "teamMembers").doc(id), record, { merge: true });
    writeAtomicAuditLog(tx, uid, "TEAM_MEMBER_SAVED", `टीम सदस्य: ${cleanName} (${record.role} • ${record.branchId})`, userEmail);
  });
  return record;
}

export async function upsertBranch(
  uid: string,
  { id, name, city = "", managerName = "" }: { id?: string; name: string; city?: string; managerName?: string },
  userEmail = ""
) {
  requireAccount(uid);
  const cleanName = String(name || "").trim();
  if (!cleanName) throw new Error("शाखेचे (Branch) नाव आवश्यक आहे.");
  const branchId = String(id || `br_${Date.now()}`).trim();
  const record = {
    id: branchId,
    name: cleanName,
    city: String(city || "").trim(),
    managerName: String(managerName || "").trim(),
    active: true,
    updatedAt: new Date().toISOString()
  };
  assertSafeFirestorePayload(record);
  await db.runTransaction(async (tx: any) => {
    tx.set(col(uid, "branches").doc(branchId), record, { merge: true });
    writeAtomicAuditLog(tx, uid, "BRANCH_SAVED", `शाखा जतन: ${cleanName} (${city})`, userEmail);
  });
  return record;
}

export async function fetchApprovalQueue(uid: string): Promise<MakerCheckerRecord[]> {
  requireAccount(uid);
  const snap = await col(uid, "approvalQueue").get();
  return snap.docs
    .map((d: any) => ({ ...d.data(), id: d.id }))
    .sort((a: any, b: any) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")));
}

export async function submitMakerRequest(uid: string, reqInput: Record<string, any>, userEmail = ""): Promise<MakerCheckerRecord> {
  requireAccount(uid);
  const amtP = toPaise(reqInput.amount || 0);
  if (amtP <= 0n) throw new Error("मंजुरीसाठी वैध रक्कम (> ₹0) टाका.");
  const id = createTxId("mc");
  const actorUid = String(auth?.currentUser?.uid || uid);
  const record = buildMakerCheckerRequest({
    ...(reqInput as any),
    id,
    amount: paiseToRupees(amtP),
    makerUid: actorUid,
    actionType: String(reqInput.actionType || "FIELD_COLLECTION")
  });
  assertSafeFirestorePayload(record);
  await db.runTransaction(async (tx: any) => {
    tx.set(col(uid, "approvalQueue").doc(id), record);
    writeAtomicAuditLog(tx, uid, "MAKER_SUBMITTED", `मंजुरीसाठी नोंद: ${record.actionType} ₹${record.amount} (${record.targetName})`, userEmail);
  });
  return record;
}

export async function reviewMakerRequest(
  uid: string,
  requestId: string,
  { decision, checkerRole: _ignoredClientRole, note = "" }: { decision: string; checkerRole?: string; note?: string },
  userEmail = ""
): Promise<MakerCheckerRecord> {
  requireAccount(uid);
  const ref = col(uid, "approvalQueue").doc(String(requestId));
  const actorUid = String(auth?.currentUser?.uid || uid);
  return db.runTransaction(async (tx: any) => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw new Error("मंजुरी विनंती सापडली नाही.");
    let resolvedRole = "owner";
    if (actorUid !== uid) {
      const mSnap = await tx.get(col(uid, "teamMembers").doc(actorUid));
      if (!mSnap.exists || mSnap.data()?.active === false) {
        throw new Error("सक्रिय टीम सदस्य नोंद सापडली नाही.");
      }
      resolvedRole = normalizeRole(mSnap.data()?.role);
    }
    const next = transitionMakerChecker(snap.data(), {
      decision,
      checkerUid: actorUid,
      checkerRole: resolvedRole,
      note
    });
    assertSafeFirestorePayload(next);
    tx.set(ref, next, { merge: true });
    writeAtomicAuditLog(tx, uid, `MAKER_${next.status.toUpperCase()}`, `मंजुरी निर्णय (${next.status}): ${next.targetName} ₹${next.amount}`, userEmail);
    return next;
  });
}

export async function fetchAgentCollections(uid: string, dateIso = getIstTodayIso()): Promise<Array<Record<string, any>>> {
  requireAccount(uid);
  const snap = await col(uid, "agentCollections").get();
  return snap.docs
    .map((d: any) => ({ ...d.data(), id: d.id }))
    .filter((r: any) => !dateIso || r.date === dateIso)
    .sort((a: any, b: any) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")));
}

export async function recordAgentFieldReceipt(
  uid: string,
  {
    agentName,
    branchId = "HQ",
    borrowerName,
    amount,
    mode = "Cash",
    gps = null,
    note = ""
  }: {
    agentName?: string;
    branchId?: string;
    borrowerName?: string;
    amount: number | string;
    mode?: string;
    gps?: { lat?: number; lng?: number; accuracy?: number } | null;
    note?: string;
  },
  userEmail = ""
) {
  requireAccount(uid);
  const amtP = toPaise(amount || 0);
  if (amtP <= 0n) throw new Error("वैध वसुली रक्कम टाका.");
  const id = createTxId("fld");
  const entry = {
    id,
    date: getIstTodayIso(),
    agentUid: String(auth?.currentUser?.uid || uid),
    agentName: String(agentName || "Field Agent").trim(),
    branchId: String(branchId || "HQ"),
    borrowerName: String(borrowerName || "ग्राहक").trim(),
    amount: paiseToRupees(amtP),
    mode: String(mode || "Cash"),
    gps: gps && Number.isFinite(gps.lat) && Number.isFinite(gps.lng)
      ? { lat: Number(gps.lat), lng: Number(gps.lng), accuracy: Number(gps.accuracy || 0) }
      : null,
    note: String(note || "").trim(),
    status: "collected",
    eodSettled: false,
    settledAt: "",
    createdAt: new Date().toISOString()
  };
  assertSafeFirestorePayload(entry);
  await db.runTransaction(async (tx: any) => {
    tx.set(col(uid, "agentCollections").doc(id), entry);
    writeAtomicAuditLog(tx, uid, "AGENT_FIELD_RECEIPT", `एजंट पावती (${entry.agentName}): ${entry.borrowerName} ₹${entry.amount}`, userEmail);
  });
  return entry;
}

export async function settleAgentEodCash(uid: string, receiptIds: string[] = [], userEmail = ""): Promise<number> {
  requireAccount(uid);
  const uniqueIds = Array.from(new Set((Array.isArray(receiptIds) ? receiptIds : []).map((x) => String(x || "").trim()).filter(Boolean)));
  if (!uniqueIds.length) return 0;

  let settledCount = 0;
  const now = new Date().toISOString();
  const actorUid = String(auth?.currentUser?.uid || uid);
  const CHUNK_SIZE = 40;

  for (let i = 0; i < uniqueIds.length; i += CHUNK_SIZE) {
    const chunk = uniqueIds.slice(i, i + CHUNK_SIZE);
    await db.runTransaction(async (tx: any) => {
      const refs = chunk.map((rid) => col(uid, "agentCollections").doc(rid));
      const snaps = await Promise.all(refs.map((ref) => tx.get(ref)));
      const toSettle = snaps
        .map((snap, idx) => ({ snap, ref: refs[idx] }))
        .filter(({ snap }) => snap.exists && !snap.data()?.eodSettled);

      for (const { ref } of toSettle) {
        tx.update(ref, { eodSettled: true, status: "settled", settledAt: now, settledBy: actorUid });
      }
      if (toSettle.length > 0) {
        settledCount += toSettle.length;
        writeAtomicAuditLog(
          tx,
          uid,
          "AGENT_EOD_SETTLED",
          `${toSettle.length} फिल्ड पावत्यांचा दिवसाअखेरचा रोख हिशोब जमा झाला`,
          userEmail
        );
      }
    });
  }
  return settledCount;
}
