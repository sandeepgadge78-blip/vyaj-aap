// व्याज Infinity X - Zero-Knowledge AES-256-GCM Google Drive Auto-Backup Vault (src-ts/data/google-drive-vault.ts)
// क्लायंट-साइड AES-256-GCM + SHA-256 एन्क्रिप्शननंतरच Google Drive मध्ये सुरक्षित बॅकअप ठेवते.
// Circuit Breaker आणि Exponential Backoff ने संरक्षित.

import { recordHealAction, retryWithBackoff, withCircuitBreaker } from "../core/resilience.js";
import { sha256HexFast } from "../core/wasm-engine.js";

const DRIVE_API_BASE = "https://www.googleapis.com/drive/v3";
const DRIVE_UPLOAD_BASE = "https://www.googleapis.com/upload/drive/v3";
const BACKUP_FOLDER_NAME = "Vyaj-Hishob-Encrypted-Backups";
const LEGACY_BACKUP_FOLDER_NAME = "Vyaj-Hishob-Backups";
const DRIVE_META_KEY = "vyaj_google_drive_backup_meta_v1";

function driveMetaStorageKey(uid?: string): string {
  const clean = String(uid || "").trim();
  return clean ? `${DRIVE_META_KEY}:${clean}` : DRIVE_META_KEY;
}

export type DriveBackupStorageMode = "visible_folder" | "app_data";

export interface DriveBackupRecord {
  fileId: string;
  name: string;
  sha256: string;
  sizeBytes: number;
  createdAt: string;
  mode: DriveBackupStorageMode;
}

function uint8ToBase64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + 0x8000)));
  }
  return btoa(bin);
}

function base64ToUint8(str: string): Uint8Array {
  const bin = atob(str);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function deriveAesKey(passkey: string, salt: Uint8Array): Promise<CryptoKey> {
  const km = await crypto.subtle.importKey("raw", new TextEncoder().encode(passkey), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", salt: salt as BufferSource, iterations: 150000, hash: "SHA-256" },
    km,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  );
}

/**
 * Encrypts full backup payload client-side (zero-knowledge) before leaving the device.
 * Compatible with VyajInfinityX v16 encrypted JSON format.
 */
export async function sealZeroKnowledgeBackup(payload: unknown, passkey: string): Promise<{ sha256: string; envelopeJson: string }> {
  const cleanPass = String(passkey || "").trim();
  if (cleanPass.length < 6) {
    throw new Error("Google Drive बॅकअपसाठी किमान ६ अक्षरांची Passkey आवश्यक आहे.");
  }
  const plainText = JSON.stringify(payload);
  const sha256 = await sha256HexFast(plainText);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveAesKey(cleanPass, salt);
  const cipherBuf = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(plainText));

  const envelopeJson = JSON.stringify({
    v: 16,
    app: "VyajInfinityX",
    sha256,
    salt: uint8ToBase64(salt),
    iv: uint8ToBase64(iv),
    data: uint8ToBase64(new Uint8Array(cipherBuf))
  });
  return { sha256, envelopeJson };
}

export async function unsealZeroKnowledgeBackup<T = unknown>(envelopeJson: string, passkey: string): Promise<T> {
  const cleanPass = String(passkey || "").trim();
  if (cleanPass.length < 6) throw new Error("योग्य Passkey टाका.");
  const parsed = JSON.parse(envelopeJson);
  if (!parsed || !parsed.salt || !parsed.iv || !parsed.data) {
    throw new Error("बॅकअप फाईल स्वरूप अवैध आहे.");
  }
  const key = await deriveAesKey(cleanPass, base64ToUint8(parsed.salt));
  const plainBuf = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: base64ToUint8(parsed.iv) as BufferSource },
    key,
    base64ToUint8(parsed.data) as BufferSource
  );
  const plainText = new TextDecoder().decode(plainBuf);
  if (parsed.sha256) {
    const actualHash = await sha256HexFast(plainText);
    if (actualHash !== parsed.sha256) {
      throw new Error("SHA-256 अखंडता तपासणी अयशस्वी! फाईल खराब झाली आहे.");
    }
  }
  return JSON.parse(plainText) as T;
}

async function ensureBackupFolderId(accessToken: string): Promise<string> {
  const names = [BACKUP_FOLDER_NAME, LEGACY_BACKUP_FOLDER_NAME];
  for (const fname of names) {
    const q = encodeURIComponent(`name='${fname}' and mimeType='application/vnd.google-apps.folder' and trashed=false`);
    const listRes = await fetch(`${DRIVE_API_BASE}/files?q=${q}&fields=files(id,name)&spaces=drive`, {
      headers: { Authorization: `Bearer ${accessToken}` }
    });
    if (!listRes.ok) throw new Error(`Drive folder query failed (${listRes.status})`);
    const data = (await listRes.json()) as { files?: Array<{ id: string }> };
    if (data.files && data.files.length > 0) return data.files[0].id;
    break; // Create unified BACKUP_FOLDER_NAME if missing; legacy checked in restore list
  }

  const createRes = await fetch(`${DRIVE_API_BASE}/files`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      name: BACKUP_FOLDER_NAME,
      mimeType: "application/vnd.google-apps.folder"
    })
  });
  if (!createRes.ok) throw new Error(`Drive folder creation failed (${createRes.status})`);
  const created = (await createRes.json()) as { id: string };
  return created.id;
}

export async function uploadEncryptedBackupToGoogleDrive({
  accessToken,
  payload,
  passkey,
  fileName,
  uid,
  mode = "visible_folder"
}: {
  accessToken: string;
  payload: unknown;
  passkey: string;
  fileName?: string;
  uid?: string;
  mode?: DriveBackupStorageMode;
}): Promise<DriveBackupRecord> {
  if (!accessToken) throw new Error("Google Drive OAuth Token उपलब्ध नाही.");
  const { sha256, envelopeJson } = await sealZeroKnowledgeBackup(payload, passkey);
  const cleanName = fileName || `vyaj-backup-${new Date().toISOString().slice(0, 10)}.vyajenc`;

  return withCircuitBreaker(
    "google_drive_upload",
    () =>
      retryWithBackoff(async () => {
        const parents =
          mode === "app_data"
            ? ["appDataFolder"]
            : [await ensureBackupFolderId(accessToken)];

        const metadata = {
          name: cleanName,
          mimeType: "application/json",
          parents,
          appProperties: {
            app: "VyajInfinityX",
            sha256
          }
        };

        const boundary = `vyaj_boundary_${Date.now()}`;
        const body = [
          `--${boundary}`,
          "Content-Type: application/json; charset=UTF-8",
          "",
          JSON.stringify(metadata),
          `--${boundary}`,
          "Content-Type: application/json",
          "",
          envelopeJson,
          `--${boundary}--`
        ].join("\r\n");

        const res = await fetch(`${DRIVE_UPLOAD_BASE}/files?uploadType=multipart&fields=id,name,size,createdTime`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${accessToken}`,
            "Content-Type": `multipart/related; boundary=${boundary}`
          },
          body
        });
        if (!res.ok) {
          throw new Error(`Google Drive upload failed (${res.status})`);
        }
        const uploaded = (await res.json()) as { id: string; name: string; size?: string; createdTime?: string };
        const rec: DriveBackupRecord = {
          fileId: uploaded.id,
          name: uploaded.name || cleanName,
          sha256,
          sizeBytes: Number(uploaded.size || envelopeJson.length),
          createdAt: uploaded.createdTime || new Date().toISOString(),
          mode
        };
        try {
          localStorage.setItem(driveMetaStorageKey(uid), JSON.stringify(rec));
        } catch {}
        recordHealAction({
          layer: "sync",
          action: "Google Drive Encrypted Backup",
          outcome: "recovered",
          detail: `Synced ${rec.name} (${rec.sizeBytes} bytes)`
        });
        return rec;
      }, { maxAttempts: 3, baseDelayMs: 300 }),
    { failureThreshold: 3, cooldownMs: 60_000, layer: "sync" }
  );
}

export function getLastGoogleDriveBackupMeta(uid?: string): DriveBackupRecord | null {
  try {
    const scoped = localStorage.getItem(driveMetaStorageKey(uid));
    if (scoped) return JSON.parse(scoped);
    return JSON.parse(localStorage.getItem(DRIVE_META_KEY) || "null");
  } catch {
    return null;
  }
}
