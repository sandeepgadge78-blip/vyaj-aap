// व्याज Infinity X - AES-256-GCM Encrypted IndexedDB Offline Queue + Self-Healing Sync (src-ts/data/offline-queue.ts)

import { getState, updateUi, isDemoSandboxActive, assertNotDemoSandbox } from "../core/store.js";
import { recordHealAction, recordOperationOutcome, retryWithBackoff, withCircuitBreaker } from "../core/resilience.js";
import { stableJson } from "./account-image.js";

const DB_NAME = "vyaj_infinity_offline_v1";
const DB_VERSION = 1;
const STORE_NAME = "pending_tx";
const KEY_DB_NAME = "vyaj_infinity_keystore_v1";
const KEY_STORE_NAME = "queue_keys";
const RECENT_TX_KEY = "vyaj_recent_tx_ids_v1";
const LEGACY_DEVICE_SALT_KEY = "vyaj_offline_device_salt_v1";

type OfflineHandler = (payload: Record<string, any>) => Promise<{ status?: string } | undefined>;

let dbPromise: Promise<IDBDatabase> | null = null;
let keyDbPromise: Promise<IDBDatabase> | null = null;
let keyStoreSupported: boolean | null = null;
const cachedQueueKeys = new Map<string, CryptoKey>();
let syncAllowed: (uid: string) => boolean = () => true;
let syncRunning = false;
const handlers = new Map<string, OfflineHandler>();

export function createTxId(prefix = "tx"): string {
  return `${prefix}_${crypto.randomUUID()}`;
}

function loadRecentTxMap(): Record<string, number> {
  try {
    const obj = JSON.parse(localStorage.getItem(RECENT_TX_KEY + ":" + (getState().user?.uid || "local")) || "{}");
    const now = Date.now();
    const clean: Record<string, number> = {};
    Object.entries(obj).forEach(([id, ts]) => {
      if (now - Number(ts || 0) < 86400000) clean[id] = Number(ts);
    });
    return clean;
  } catch {
    return {};
  }
}

export function isDuplicateTx(txId: string): boolean {
  if (!txId) return false;
  const map = loadRecentTxMap();
  return Boolean(map[txId]);
}

export function markTxProcessed(txId: string): void {
  if (!txId) return;
  try {
    const map = loadRecentTxMap();
    map[txId] = Date.now();
    localStorage.setItem(RECENT_TX_KEY + ":" + (getState().user?.uid || "local"), JSON.stringify(map));
  } catch {}
}

function getLegacyDeviceSaltBytes(): Uint8Array | null {
  try {
    const b64 = localStorage.getItem(LEGACY_DEVICE_SALT_KEY);
    if (!b64) return null;
    const bin = atob(b64);
    const arr = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
    return arr;
  } catch {
    return null;
  }
}

function openKeyDb(): Promise<IDBDatabase> {
  if (keyDbPromise) return keyDbPromise;
  keyDbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    if (!("indexedDB" in window)) {
      reject(new Error("IndexedDB unavailable"));
      return;
    }
    const req = indexedDB.open(KEY_DB_NAME, 1);
    req.onupgradeneeded = (ev) => {
      const db = (ev.target as IDBOpenDBRequest).result;
      if (!db.objectStoreNames.contains(KEY_STORE_NAME)) {
        db.createObjectStore(KEY_STORE_NAME, { keyPath: "id" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  keyDbPromise = keyDbPromise.catch((err) => {
    keyDbPromise = null;
    throw err;
  });
  return keyDbPromise;
}

export async function getOrCreateNonExtractableQueueKey(uid: string): Promise<CryptoKey | null> {
  const keyId = `qkey_${uid || "local"}`;
  if (cachedQueueKeys.has(keyId)) return cachedQueueKeys.get(keyId)!;
  if (keyStoreSupported === false) return null;
  try {
    const kdb = await openKeyDb();
    const existing = await new Promise<any>((resolve, reject) => {
      const tx = kdb.transaction(KEY_STORE_NAME, "readonly");
      const req = tx.objectStore(KEY_STORE_NAME).get(keyId);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    if (existing?.id === keyId && existing?.key) {
      cachedQueueKeys.set(keyId, existing.key as CryptoKey);
      keyStoreSupported = true;
      return existing.key as CryptoKey;
    }
    const generated = await crypto.subtle.generateKey(
      { name: "AES-GCM", length: 256 },
      false,
      ["encrypt", "decrypt"]
    );
    const chosen = await new Promise<CryptoKey>((resolve, reject) => {
      const tx = kdb.transaction(KEY_STORE_NAME, "readwrite");
      const store = tx.objectStore(KEY_STORE_NAME);
      const check = store.get(keyId);
      let selected = generated;
      check.onsuccess = () => {
        if (check.result?.key) {
          selected = check.result.key;
        } else {
          store.put({ id: keyId, key: generated, createdAt: Date.now() });
        }
      };
      tx.oncomplete = () => resolve(selected);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
    cachedQueueKeys.set(keyId, chosen);
    keyStoreSupported = true;
    return chosen;
  } catch {
    keyStoreSupported = false;
    return null;
  }
}

const FALLBACK_SESSION_SECRET_KEY = "vyaj_q_sess_secret_v1";

function getOrCreateFallbackSessionSecret(): string {
  try {
    let token = globalThis.sessionStorage?.getItem(FALLBACK_SESSION_SECRET_KEY) || "";
    if (!token && typeof globalThis.crypto?.getRandomValues === "function") {
      const bytes = crypto.getRandomValues(new Uint8Array(24));
      token = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
      globalThis.sessionStorage?.setItem(FALLBACK_SESSION_SECRET_KEY, token);
    }
    return token;
  } catch {
    return "";
  }
}

async function deriveSaltQueueKey(uid: string, salt: Uint8Array, sessionBound = false): Promise<CryptoKey> {
  const sess = sessionBound ? getOrCreateFallbackSessionSecret() : "";
  const origin = typeof location !== "undefined" ? location.origin : "local";
  const secret = `vyaj_infinity_q_${uid || "local"}_${origin}_${sess}`;
  const km = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    "PBKDF2",
    false,
    ["deriveKey"]
  );
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", salt: salt as BufferSource, iterations: 100000, hash: "SHA-256" },
    km,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  );
}

async function encryptObj(uid: string, obj: unknown) {
  if (!globalThis.crypto?.subtle) {
    throw new Error("Secure storage unavailable");
  }
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plainBytes = new TextEncoder().encode(JSON.stringify(obj));

  const nonExtractableKey = await getOrCreateNonExtractableQueueKey(uid);
  if (nonExtractableKey) {
    const cipher = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, nonExtractableKey, plainBytes);
    return {
      v: 2,
      mode: "idb_key",
      plain: false,
      iv: Array.from(iv),
      data: Array.from(new Uint8Array(cipher))
    };
  }

  // Fallback for test IDB shims that cannot structuredClone non-extractable CryptoKey:
  // store per-record random salt alongside encrypted payload inside IndexedDB itself (zero localStorage dependency)
  console.warn("[offline-queue] IDB CryptoKey unavailable; using session-bound record_salt fallback.");
  const recordSalt = crypto.getRandomValues(new Uint8Array(16));
  const key = await deriveSaltQueueKey(uid, recordSalt, true);
  const cipher = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, plainBytes);
  return {
    v: 3,
    mode: "record_salt",
    sessionBound: true,
    plain: false,
    salt: Array.from(recordSalt),
    iv: Array.from(iv),
    data: Array.from(new Uint8Array(cipher))
  };
}

async function decryptObj(uid: string, record: any) {
  if (!record) return null;
  if (record.plain) return JSON.parse(record.data);

  const iv = new Uint8Array(record.iv);
  const data = new Uint8Array(record.data);

  if (record.mode === "idb_key") {
    const key = await getOrCreateNonExtractableQueueKey(uid);
    if (!key) throw new Error("डिक्रिप्शन की उपलब्ध नाही");
    const plainBuf = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, data);
    return JSON.parse(new TextDecoder().decode(plainBuf));
  }

  if (Array.isArray(record.salt)) {
    const key = await deriveSaltQueueKey(uid, new Uint8Array(record.salt), Boolean(record.sessionBound));
    const plainBuf = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, data);
    return JSON.parse(new TextDecoder().decode(plainBuf));
  }

  // Backward compatibility for legacy v1 records that relied on localStorage salt
  const legacySalt = getLegacyDeviceSaltBytes();
  if (!legacySalt) throw new Error("जुना salt उपलब्ध नाही");
  const km = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(`vyaj_infinity_q_${uid || "local"}_${location.origin}`),
    "PBKDF2",
    false,
    ["deriveKey"]
  );
  const legacyKey = await crypto.subtle.deriveKey(
    { name: "PBKDF2", salt: legacySalt as BufferSource, iterations: 80000, hash: "SHA-256" },
    km,
    { name: "AES-GCM", length: 256 },
    false,
    ["decrypt"]
  );
  const plainBuf = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, legacyKey, data);
  return JSON.parse(new TextDecoder().decode(plainBuf));
}

function openQueueDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    if (!("indexedDB" in window)) {
      reject(new Error("IndexedDB उपलब्ध नाही."));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = (ev) => {
      const db = (ev.target as IDBOpenDBRequest).result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: "txId" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  dbPromise = dbPromise.catch((err) => {
    dbPromise = null;
    throw err;
  });
  return dbPromise;
}

export interface PendingTxItem {
  txId: string;
  uid: string;
  action: string;
  createdAt: number;
  retries?: number;
  lastError: string;
  isPermanent: boolean;
  payload?: any;
  unreadable?: boolean;
}

export async function getPendingTxList(uid: string, { strict = false } = {}): Promise<PendingTxItem[]> {
  try {
    const db = await openQueueDb();
    const rawItems = await new Promise<any[]>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readonly");
      const req = tx.objectStore(STORE_NAME).getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
    });
    const out: PendingTxItem[] = [];
    for (const row of rawItems) {
      if (!row?.txId || !uid || row.uid !== uid) continue;
      try {
        const payload = await decryptObj(row.uid, row.encrypted);
        out.push({
          txId: row.txId,
          uid: row.uid,
          action: row.action,
          createdAt: row.createdAt,
          retries: row.retries || 0,
          lastError: row.lastError || "",
          isPermanent: Boolean(row.isPermanent),
          payload
        });
      } catch {
        out.push({
          txId: row.txId,
          uid: row.uid,
          action: row.action,
          createdAt: row.createdAt,
          lastError: "डिक्रिप्शन अयशस्वी",
          isPermanent: true,
          unreadable: true
        });
      }
    }
    out.sort((a, b) => Number(a.createdAt || 0) - Number(b.createdAt || 0));
    return out;
  } catch (err) {
    if (strict) throw err;
    return [];
  }
}

export async function refreshPendingCount(uid: string): Promise<number | null> {
  let list: PendingTxItem[];
  try {
    list = await getPendingTxList(uid, { strict: true });
  } catch (err: any) {
    if (getState().user?.uid === uid) updateUi({ syncStatus: "Sync अपूर्ण", syncError: err.message });
    return null;
  }
  if (getState().user?.uid === uid) updateUi({ pendingOfflineCount: list.length });
  return list.length;
}

export async function enqueueOfflineTx({
  uid,
  action,
  payload,
  txId
}: {
  uid: string;
  action: string;
  payload: Record<string, any>;
  txId?: string;
}) {
  const id = txId || createTxId(action || "tx");
  assertNotDemoSandbox("ऑफलाइन नोंद");
  if (!uid) throw new Error("लॉगिन आवश्यक आहे.");

  const encrypted = await encryptObj(uid, payload);
  const db = await openQueueDb();
  const prior = await new Promise<any>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readwrite");
    const store = tx.objectStore(STORE_NAME);
    const checkReq = store.get(id);
    let existing: any;
    checkReq.onsuccess = () => {
      existing = checkReq.result;
      if (!existing) {
        store.add({
          txId: id,
          uid,
          action,
          encrypted,
          retries: 0,
          createdAt: Date.now()
        });
      }
    };
    tx.oncomplete = () => resolve(existing);
    tx.onabort = () => reject(tx.error);
    tx.onerror = () => reject(tx.error);
  });

  if (prior) {
    if (prior.uid !== uid || prior.action !== action) throw new Error("दुबार व्यवहार ID.");
    const previous = await decryptObj(uid, prior.encrypted);
    const intent = ({ recordedAt: _r, userEmail: _e, ...fields }: Record<string, any>) => fields;
    if (stableJson(intent(previous)) !== stableJson(intent(payload))) {
      throw new Error("दुबार ID ची रक्कम किंवा खाते वेगळे आहे.");
    }
  }

  await refreshPendingCount(uid);
  return { queued: true, duplicate: !!prior, txId: id };
}

export async function removePendingTx(txId: string, uid: string): Promise<void> {
  const db = await openQueueDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readwrite");
    const store = tx.objectStore(STORE_NAME);
    const req = store.get(txId);
    req.onsuccess = () => {
      if (uid && req.result?.uid === uid) store.delete(txId);
    };
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  await refreshPendingCount(uid);
}

export async function discardPendingTx(txId: string, uid: string): Promise<void> {
  if (!txId || !uid) return;
  await removePendingTx(txId, uid);
}

export function registerOfflineHandler(actionName: string, fn: OfflineHandler): void {
  if (actionName && typeof fn === "function") handlers.set(actionName, fn);
}

function isPermanentSyncError(msg: string): boolean {
  const s = String(msg || "");
  return (
    s.includes("बंद आहे") ||
    s.includes("आधीच व्याज खात्यात") ||
    s.includes("permission-denied") ||
    s.includes("invalid-argument") ||
    s.includes("मर्यादा ओलांडली") ||
    s.includes("वैध Firebase Auth UID") ||
    s.includes("वाचता आली नाही")
  );
}

async function rememberFailure(item: PendingTxItem, message: string): Promise<void> {
  const db = await openQueueDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readwrite");
    const store = tx.objectStore(STORE_NAME);
    const read = store.get(item.txId);
    read.onsuccess = () => {
      if (read.result?.uid === item.uid) {
        store.put({
          ...read.result,
          retries: (read.result.retries || 0) + 1,
          lastError: message,
          isPermanent: isPermanentSyncError(message)
        });
      }
    };
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

function getOfflineEntityKey(item: PendingTxItem): string {
  if (item.action === "CASHBOOK_CHANGE") return "cashbook";
  const p = item.payload;
  if (!p || typeof p !== "object") return "";
  const raw =
    p.borrowerId ||
    p.accountId ||
    p.udhaariId ||
    p._offlineDocId ||
    p.id ||
    p.input?._offlineDocId ||
    p.input?.id ||
    p.input?._txId ||
    p.data?._offlineDocId ||
    p.data?.id ||
    p.data?._txId ||
    p.borrower?.id ||
    p.udhaari?.id ||
    "";
  return typeof raw === "string" ? raw.trim() : "";
}

export async function syncPendingQueue(uid: string): Promise<{ synced: number; failed: number }> {
  const navLocks = typeof navigator !== "undefined" ? (navigator as unknown as { locks?: { request?: <T>(name: string, opts: { ifAvailable?: boolean }, cb: (lock: unknown) => Promise<T>) => Promise<T> } }).locks : undefined;
  if (navLocks?.request && uid) {
    return navLocks.request(`vyaj_offline_sync_${uid}`, { ifAvailable: true }, async (lock) => {
      if (!lock) return { synced: 0, failed: 0 };
      return runSyncPendingQueueInternal(uid);
    });
  }
  return runSyncPendingQueueInternal(uid);
}

async function runSyncPendingQueueInternal(uid: string): Promise<{ synced: number; failed: number }> {
  if (!uid || !navigator.onLine || !syncAllowed(uid) || syncRunning || isDemoSandboxActive()) return { synced: 0, failed: 0 };
  syncRunning = true;
  let synced = 0;
  let failed = 0;

  try {
    const items = await getPendingTxList(uid, { strict: true });
    if (!items.length) return { synced: 0, failed: 0 };

    updateUi({ syncStatus: "Syncing..." });
    const blockedEntities = new Set<string>();
    for (const item of items) {
      if (!syncAllowed(uid) || getState().user?.uid !== uid) break;
      const entityKey = getOfflineEntityKey(item);
      if (item.isPermanent || item.unreadable) {
        if (!entityKey || item.unreadable) {
          failed = items.length - synced;
          break;
        }
        blockedEntities.add(entityKey);
        failed += 1;
        continue;
      }
      if (entityKey && blockedEntities.has(entityKey)) {
        failed += 1;
        continue;
      }
      const handler = handlers.get(item.action);
      try {
        if (!handler || item.unreadable) throw new Error("ऑफलाइन नोंद वाचता आली नाही.");

        // Self-Healing: Circuit Breaker + Exponential Backoff for transient network failures
        // Permanent validation errors return a sentinel so they do not trip the shared network Circuit Breaker.
        const outcome = await withCircuitBreaker(
          "offline_queue_sync",
          async () => {
            try {
              const res = await retryWithBackoff(
                () => handler({ ...item.payload, uid, txId: item.txId, _fromOfflineQueue: true }),
                {
                  maxAttempts: 3,
                  baseDelayMs: 250,
                  shouldRetry: (err) => !isPermanentSyncError(err instanceof Error ? err.message : String(err))
                }
              );
              return { ok: true as const, res };
            } catch (err: any) {
              if (isPermanentSyncError(err?.message || String(err))) {
                return { ok: false as const, err };
              }
              throw err;
            }
          },
          { failureThreshold: 4, cooldownMs: 20_000, layer: "sync" }
        );
        if (!outcome.ok) throw outcome.err;
        const result = outcome.res;

        if (!["committed", "duplicate"].includes(String(result?.status))) {
          throw new Error("जमा झाल्याची खात्री मिळाली नाही.");
        }
        markTxProcessed(item.txId);
        await removePendingTx(item.txId, uid);
        recordOperationOutcome(true);
        synced += 1;
      } catch (err: any) {
        if (entityKey) blockedEntities.add(entityKey);
        recordOperationOutcome(false);
        await rememberFailure(item, err.message);
        if (getState().user?.uid === uid) updateUi({ syncError: err.message });
        recordHealAction({
          layer: "sync",
          action: "Offline Sync Deferred",
          outcome: "fallback",
          detail: `${item.action}: ${err.message}`
        });
        failed += 1;
      }
    }
    if (getState().user?.uid === uid) {
      updateUi({ syncStatus: failed ? "Sync अपूर्ण" : "Synced", ...(failed ? {} : { syncError: "" }) });
    }
  } catch (err: any) {
    failed += 1;
    if (getState().user?.uid === uid) updateUi({ syncStatus: "Sync अपूर्ण", syncError: err.message });
  } finally {
    syncRunning = false;
    try { await refreshPendingCount(uid); } catch {}
  }
  return { synced, failed };
}

let offlineWatcherBound = false;
let offlineGetUidFn: () => string | null | undefined = () => null;

export function initOfflineQueueWatcher(getUidFn: () => string | null | undefined): void {
  offlineGetUidFn = typeof getUidFn === "function" ? getUidFn : () => null;
  syncAllowed = (uid) => offlineGetUidFn() === uid;
  if (offlineWatcherBound || typeof window === "undefined") return;
  offlineWatcherBound = true;
  window.addEventListener("online", () => {
    updateUi({ isOnline: true });
    const uid = offlineGetUidFn();
    if (uid) setTimeout(() => void syncPendingQueue(uid), 1200);
  });
  window.addEventListener("offline", () => {
    updateUi({ isOnline: false, syncStatus: "Offline Mode" });
  });
}
