// व्याज Infinity X - AES-256-GCM Encrypted IndexedDB Offline Queue + Self-Healing Sync (src-ts/data/offline-queue.ts)
import { getState, updateUi } from "../core/store.js";
import { recordHealAction, recordOperationOutcome, retryWithBackoff, withCircuitBreaker } from "../core/resilience.js";
import { stableJson } from "./account-image.js";
const DB_NAME = "vyaj_infinity_offline_v1";
const DB_VERSION = 1;
const STORE_NAME = "pending_tx";
const RECENT_TX_KEY = "vyaj_recent_tx_ids_v1";
const DEVICE_SALT_KEY = "vyaj_offline_device_salt_v1";
let dbPromise = null;
let syncRunning = false;
const handlers = new Map();
export function createTxId(prefix = "tx") {
    return `${prefix}_${crypto.randomUUID()}`;
}
function loadRecentTxMap() {
    try {
        const obj = JSON.parse(localStorage.getItem(RECENT_TX_KEY + ":" + (getState().user?.uid || "local")) || "{}");
        const now = Date.now();
        const clean = {};
        Object.entries(obj).forEach(([id, ts]) => {
            if (now - Number(ts || 0) < 86400000)
                clean[id] = Number(ts);
        });
        return clean;
    }
    catch {
        return {};
    }
}
export function isDuplicateTx(txId) {
    if (!txId)
        return false;
    const map = loadRecentTxMap();
    return Boolean(map[txId]);
}
export function markTxProcessed(txId) {
    if (!txId)
        return;
    try {
        const map = loadRecentTxMap();
        map[txId] = Date.now();
        localStorage.setItem(RECENT_TX_KEY + ":" + (getState().user?.uid || "local"), JSON.stringify(map));
    }
    catch { }
}
function getDeviceSaltBytes() {
    let b64 = localStorage.getItem(DEVICE_SALT_KEY);
    if (!b64) {
        const bytes = crypto.getRandomValues(new Uint8Array(16));
        b64 = btoa(String.fromCharCode(...bytes));
        localStorage.setItem(DEVICE_SALT_KEY, b64);
    }
    const bin = atob(b64);
    const arr = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++)
        arr[i] = bin.charCodeAt(i);
    return arr;
}
async function deriveQueueKey(uid) {
    const secret = `vyaj_infinity_q_${uid || "local"}_${location.origin}`;
    const km = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), "PBKDF2", false, ["deriveKey"]);
    return crypto.subtle.deriveKey({ name: "PBKDF2", salt: getDeviceSaltBytes(), iterations: 80000, hash: "SHA-256" }, km, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}
async function encryptObj(uid, obj) {
    if (!window.crypto || !window.crypto.subtle) {
        return { plain: true, data: JSON.stringify(obj) };
    }
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const key = await deriveQueueKey(uid);
    const cipher = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(JSON.stringify(obj)));
    return {
        plain: false,
        iv: Array.from(iv),
        data: Array.from(new Uint8Array(cipher))
    };
}
async function decryptObj(uid, record) {
    if (!record)
        return null;
    if (record.plain)
        return JSON.parse(record.data);
    const key = await deriveQueueKey(uid);
    const plainBuf = await crypto.subtle.decrypt({ name: "AES-GCM", iv: new Uint8Array(record.iv) }, key, new Uint8Array(record.data));
    return JSON.parse(new TextDecoder().decode(plainBuf));
}
function openQueueDb() {
    if (dbPromise)
        return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
        if (!("indexedDB" in window)) {
            reject(new Error("IndexedDB उपलब्ध नाही."));
            return;
        }
        const req = indexedDB.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = (ev) => {
            const db = ev.target.result;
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
export async function getPendingTxList(uid, { strict = false } = {}) {
    try {
        const db = await openQueueDb();
        const rawItems = await new Promise((resolve, reject) => {
            const tx = db.transaction(STORE_NAME, "readonly");
            const req = tx.objectStore(STORE_NAME).getAll();
            req.onsuccess = () => resolve(req.result || []);
            req.onerror = () => reject(req.error);
        });
        const out = [];
        for (const row of rawItems) {
            if (!uid || row.uid !== uid)
                continue;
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
            }
            catch {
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
    }
    catch (err) {
        if (strict)
            throw err;
        return [];
    }
}
export async function refreshPendingCount(uid) {
    let list;
    try {
        list = await getPendingTxList(uid, { strict: true });
    }
    catch (err) {
        if (getState().user?.uid === uid)
            updateUi({ syncStatus: "Sync अपूर्ण", syncError: err.message });
        return null;
    }
    if (getState().user?.uid === uid)
        updateUi({ pendingOfflineCount: list.length });
    return list.length;
}
export async function enqueueOfflineTx({ uid, action, payload, txId }) {
    const id = txId || createTxId(action || "tx");
    if (!uid)
        throw new Error("लॉगिन आवश्यक आहे.");
    const encrypted = await encryptObj(uid, payload);
    const db = await openQueueDb();
    const prior = await new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, "readwrite");
        const store = tx.objectStore(STORE_NAME);
        const checkReq = store.get(id);
        let existing;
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
        if (prior.uid !== uid || prior.action !== action)
            throw new Error("दुबार व्यवहार ID.");
        const previous = await decryptObj(uid, prior.encrypted);
        const intent = ({ recordedAt: _r, userEmail: _e, ...fields }) => fields;
        if (stableJson(intent(previous)) !== stableJson(intent(payload))) {
            throw new Error("दुबार ID ची रक्कम किंवा खाते वेगळे आहे.");
        }
    }
    await refreshPendingCount(uid);
    return { queued: true, duplicate: !!prior, txId: id };
}
export async function removePendingTx(txId, uid) {
    const db = await openQueueDb();
    await new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, "readwrite");
        const store = tx.objectStore(STORE_NAME);
        const req = store.get(txId);
        req.onsuccess = () => {
            if (uid && req.result?.uid === uid)
                store.delete(txId);
        };
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
    });
    await refreshPendingCount(uid);
}
export async function discardPendingTx(txId, uid) {
    if (!txId || !uid)
        return;
    await removePendingTx(txId, uid);
}
export function registerOfflineHandler(actionName, fn) {
    if (actionName && typeof fn === "function")
        handlers.set(actionName, fn);
}
function isPermanentSyncError(msg) {
    const s = String(msg || "");
    return (s.includes("बंद आहे") ||
        s.includes("सापडले नाही") ||
        s.includes("सापडली नाही") ||
        s.includes("आधीच व्याज खात्यात") ||
        s.includes("permission-denied") ||
        s.includes("वाचता आली नाही"));
}
async function rememberFailure(item, message) {
    const db = await openQueueDb();
    await new Promise((resolve, reject) => {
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
        tx.onabort = () => reject(tx.error);
    });
}
export async function syncPendingQueue(uid) {
    if (!uid || !navigator.onLine || syncRunning)
        return { synced: 0, failed: 0 };
    syncRunning = true;
    let synced = 0;
    let failed = 0;
    try {
        const items = await getPendingTxList(uid, { strict: true });
        if (!items.length)
            return { synced: 0, failed: 0 };
        updateUi({ syncStatus: "Syncing..." });
        for (const item of items) {
            if (getState().user?.uid !== uid)
                break;
            const handler = handlers.get(item.action);
            try {
                if (!handler || item.unreadable)
                    throw new Error("ऑफलाइन नोंद वाचता आली नाही.");
                // Self-Healing: Circuit Breaker + Exponential Backoff for transient network failures
                const result = await withCircuitBreaker("offline_queue_sync", () => retryWithBackoff(() => handler({ ...item.payload, uid, txId: item.txId, _fromOfflineQueue: true }), {
                    maxAttempts: 3,
                    baseDelayMs: 250,
                    shouldRetry: (err) => !isPermanentSyncError(err instanceof Error ? err.message : String(err))
                }), { failureThreshold: 4, cooldownMs: 20_000, layer: "sync" });
                if (!["committed", "duplicate"].includes(String(result?.status))) {
                    throw new Error("जमा झाल्याची खात्री मिळाली नाही.");
                }
                markTxProcessed(item.txId);
                await removePendingTx(item.txId, uid);
                recordOperationOutcome(true);
                synced += 1;
            }
            catch (err) {
                recordOperationOutcome(false);
                await rememberFailure(item, err.message);
                if (getState().user?.uid === uid)
                    updateUi({ syncError: err.message });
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
    }
    catch (err) {
        failed += 1;
        if (getState().user?.uid === uid)
            updateUi({ syncStatus: "Sync अपूर्ण", syncError: err.message });
    }
    finally {
        syncRunning = false;
        await refreshPendingCount(uid);
    }
    return { synced, failed };
}
export function initOfflineQueueWatcher(getUidFn) {
    window.addEventListener("online", () => {
        updateUi({ isOnline: true });
        const uid = typeof getUidFn === "function" ? getUidFn() : null;
        if (uid)
            setTimeout(() => void syncPendingQueue(uid), 1200);
    });
    window.addEventListener("offline", () => {
        updateUi({ isOnline: false, syncStatus: "Offline Mode" });
    });
}
