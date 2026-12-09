// Vyaj Hishob Vahi v4.0 - Unified Firebase, Google Drive, Google Cloud, Payment Gateway & Comms Config Repo (src-ts/data/cloud-config-repo.ts)
// Layer: data (stores non-secret client config in meta/cloudIntegrations + localStorage cache)

import { activateAppCheck, auth, db, FIREBASE_CONFIG, getUserPaths } from "../core/firebase.js";
import { assertSafeFirestorePayload } from "../core/financial-validator.js";
import { requireAccount, writeAtomicAuditLog } from "./account-image.js";

const CLOUD_CFG_CACHE = "vyaj_aap_cloud_integrations_v1";

export interface CloudIntegrationsConfig {
  firebaseProjectId: string;
  gcpRegion: string;
  gcpFunctionsBaseUrl: string;
  googleDriveClientId: string;
  autoMonthlyDriveExcel: boolean;
  firebaseAppCheckSiteKey: string;
  paymentGateway: string;
  paymentGatewayKeyId: string;
  paymentWebhookUrl: string;
  upiAutoPayEnabled: boolean;
  whatsappCloudPhoneId: string;
  whatsappDefaultTemplate: string;
  smsDltPeId: string;
  smsDltSenderId: string;
  smsDltTemplateId: string;
  saasPlan: string;
  maxBranches: number;
  maxTeamMembers: number;
  updatedAt: string;
}

export function defaultCloudConfig(): CloudIntegrationsConfig {
  const projectId = FIREBASE_CONFIG?.projectId || "hishob-4b548";
  return {
    firebaseProjectId: projectId,
    gcpRegion: "us-central1",
    gcpFunctionsBaseUrl: `https://us-central1-${projectId}.cloudfunctions.net`,
    googleDriveClientId: "",
    autoMonthlyDriveExcel: false,
    firebaseAppCheckSiteKey: "",
    paymentGateway: "upi_direct",
    paymentGatewayKeyId: "",
    paymentWebhookUrl: `https://us-central1-${projectId}.cloudfunctions.net/paymentWebhook`,
    upiAutoPayEnabled: false,
    whatsappCloudPhoneId: "",
    whatsappDefaultTemplate: "vyaj_due_reminder_mr",
    smsDltPeId: "",
    smsDltSenderId: "",
    smsDltTemplateId: "",
    saasPlan: "enterprise_360",
    maxBranches: 10,
    maxTeamMembers: 25,
    updatedAt: ""
  };
}

function configRef(uid: string) {
  return getUserPaths(uid).root.collection("meta").doc("cloudIntegrations");
}

export function readCachedCloudConfig(uid: string): CloudIntegrationsConfig {
  const base = defaultCloudConfig();
  if (!uid) return base;
  try {
    const raw = JSON.parse(localStorage.getItem(`${CLOUD_CFG_CACHE}:${uid}`) || "null");
    return raw && typeof raw === "object" ? { ...base, ...raw } : base;
  } catch {
    return base;
  }
}

export async function fetchCloudConfig(uid: string): Promise<CloudIntegrationsConfig> {
  requireAccount(uid);
  const base = defaultCloudConfig();
  try {
    const snap = await configRef(uid).get();
    const merged: CloudIntegrationsConfig = snap.exists ? { ...base, ...(snap.data() || {}) } : base;
    try {
      localStorage.setItem(`${CLOUD_CFG_CACHE}:${uid}`, JSON.stringify(merged));
    } catch {}
    if (merged.firebaseAppCheckSiteKey) activateAppCheck(merged.firebaseAppCheckSiteKey);
    return merged;
  } catch (err: any) {
    console.warn("Cloud Config Fetch Warning:", err?.message || err);
    return readCachedCloudConfig(uid);
  }
}

export async function saveCloudConfig(uid: string, patch: Partial<CloudIntegrationsConfig>, userEmail = ""): Promise<CloudIntegrationsConfig> {
  requireAccount(uid);
  const cur = readCachedCloudConfig(uid);
  const next: CloudIntegrationsConfig = {
    ...cur,
    ...patch,
    updatedAt: new Date().toISOString()
  };
  assertSafeFirestorePayload(next);
  const ref = configRef(uid);
  await db.runTransaction(async (tx: any) => {
    tx.set(ref, next, { merge: true });
    writeAtomicAuditLog(tx, uid, "CLOUD_CONFIG_UPDATED", "Firebase / Google Drive / Cloud सेटअप अपडेट केला", userEmail);
  });
  try {
    localStorage.setItem(`${CLOUD_CFG_CACHE}:${uid}`, JSON.stringify(next));
  } catch {}
  if (next.firebaseAppCheckSiteKey) activateAppCheck(next.firebaseAppCheckSiteKey);
  return next;
}

export async function probeGoogleCloudHealth(baseUrl: string): Promise<{ ok: boolean; message: string; data?: Record<string, any> }> {
  const clean = String(baseUrl || "").replace(/\/+$/, "");
  if (!clean) return { ok: false, message: "Cloud Functions Base URL रिकामी आहे." };
  try {
    const res = await fetch(`${clean}/enterpriseHealthCheck`, { method: "GET" });
    if (!res.ok) return { ok: false, message: `HTTP ${res.status} — Functions डिप्लॉय तपासा.` };
    const data = (await res.json().catch(() => ({}))) as Record<string, any>;
    return { ok: true, message: `Google Cloud Functions सक्रिय (${data.projectId || "Connected"})`, data };
  } catch (err: any) {
    return { ok: false, message: `कनेक्ट झाले नाही: ${err?.message || "Deploy pending"}` };
  }
}

export async function fetchWebhookEvents(uid: string): Promise<Array<Record<string, any>>> {
  requireAccount(uid);
  try {
    const snap = await getUserPaths(uid).root.collection("webhookEvents").get();
    return snap.docs
      .map((d: any) => ({ ...d.data(), id: d.id }))
      .sort((a: any, b: any) => String(b.receivedAt || "").localeCompare(String(a.receivedAt || "")));
  } catch {
    return [];
  }
}

export async function callEnterpriseFunctionEndpoint(
  baseUrl: string,
  endpointName: string,
  payload: Record<string, unknown> = {}
): Promise<{ ok: boolean; status: number; message: string; data?: Record<string, unknown> }> {
  const cleanBase = String(baseUrl || "").replace(/\/+$/, "");
  const cleanEndpoint = String(endpointName || "").replace(/^\/+/, "");
  if (!cleanBase || !cleanEndpoint) {
    return { ok: false, status: 0, message: "Cloud Functions URL किंवा Endpoint उपलब्ध नाही." };
  }
  const user = auth?.currentUser;
  if (!user || typeof user.getIdToken !== "function") {
    return { ok: false, status: 401, message: "प्रथम लॉगिन आवश्यक आहे." };
  }
  try {
    const idToken = await user.getIdToken();
    const res = await fetch(`${cleanBase}/${cleanEndpoint}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${idToken}`
      },
      body: JSON.stringify(payload),
      signal: typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
        ? AbortSignal.timeout(10000)
        : undefined
    });
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        message: String(data?.error || data?.message || `HTTP ${res.status} — Server / Secrets तपासा.`),
        data
      };
    }
    return { ok: true, status: res.status, message: "यशस्वी!", data };
  } catch (err: any) {
    return {
      ok: false,
      status: 0,
      message: `कनेक्शन त्रुटी: ${err?.message || "Functions अद्याप डिप्लॉय नसावेत."}`
    };
  }
}
