import { db, FieldValue, getUserPaths } from "../core/firebase.js";
import { requireAccount, writeAtomicAuditLog } from "./account-image.js";
const DEVICE_ID_KEY = "vyaj_device_instance_id_v1";
const LEASE_TTL_MS = 90000;
let heartbeatTimer = null;
let leaseLostCallback = null;
function serverTs() {
    return typeof FieldValue?.serverTimestamp === "function"
        ? FieldValue.serverTimestamp()
        : new Date().toISOString();
}
export function getDeviceInstanceId() {
    try {
        let id = localStorage.getItem(DEVICE_ID_KEY);
        if (!id) {
            id = `dev_${crypto.randomUUID()}`;
            localStorage.setItem(DEVICE_ID_KEY, id);
        }
        return id;
    }
    catch {
        return "dev_ephemeral";
    }
}
function leaseRef(uid) {
    return getUserPaths(uid).root.collection("meta").doc("deviceLease");
}
function sessionsCol(uid) {
    return getUserPaths(uid).root.collection("sessions");
}
export async function registerActiveSession(uid, userEmail = "") {
    requireAccount(uid);
    const deviceId = getDeviceInstanceId();
    const ua = typeof navigator !== "undefined" ? String(navigator.userAgent || "").slice(0, 120) : "Unknown Device";
    const platform = typeof navigator !== "undefined" ? String(navigator.platform || "Web").slice(0, 40) : "Web";
    const now = new Date().toISOString();
    const ref = sessionsCol(uid).doc(deviceId);
    return db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        const existing = snap.exists ? snap.data() : null;
        if (existing?.revoked === true) {
            return { ...existing, id: deviceId, revoked: true };
        }
        const payload = {
            deviceId,
            userEmail: String(userEmail || ""),
            platform,
            userAgent: ua,
            revoked: false,
            lastSeenAt: now,
            updatedAt: Date.now(),
            updatedAtServer: serverTs()
        };
        tx.set(ref, payload, { merge: true });
        return payload;
    });
}
export function watchDeviceSessionRevocation(uid, onRevoked) {
    if (!uid)
        return () => { };
    const deviceId = getDeviceInstanceId();
    let fired = false;
    try {
        return sessionsCol(uid).doc(deviceId).onSnapshot((snap) => {
            if (fired)
                return;
            if (snap?.exists && snap.data()?.revoked === true) {
                fired = true;
                onRevoked();
            }
        }, () => { });
    }
    catch {
        return () => { };
    }
}
export async function listActiveSessions(uid) {
    requireAccount(uid);
    const snap = await sessionsCol(uid).get();
    return snap.docs
        .map((d) => ({ ...d.data(), id: d.id }))
        .sort((a, b) => Number(b.updatedAt || 0) - Number(a.updatedAt || 0));
}
export async function revokeDeviceSession(uid, targetDeviceId, userEmail = "") {
    requireAccount(uid);
    if (!targetDeviceId)
        throw new Error("अवैध डिव्हाइस ID.");
    const ref = sessionsCol(uid).doc(String(targetDeviceId));
    await db.runTransaction(async (tx) => {
        tx.set(ref, {
            revoked: true,
            revokedAt: new Date().toISOString(),
            updatedAt: Date.now(),
            updatedAtServer: serverTs()
        }, { merge: true });
        writeAtomicAuditLog(tx, uid, "SESSION_REVOKED", `डिव्हाइस सेशन बंद केले: ${targetDeviceId}`, userEmail);
    });
    return true;
}
export async function acquireOwnerLease(uid, { force = false, label = "", onLeaseLost } = {}) {
    requireAccount(uid);
    if (onLeaseLost)
        leaseLostCallback = onLeaseLost;
    const deviceId = getDeviceInstanceId();
    const deviceLabel = label || (typeof navigator !== "undefined" ? String(navigator.userAgent || "").slice(0, 60) : "Device");
    const now = Date.now();
    const ref = leaseRef(uid);
    const outcome = await db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        const cur = snap.exists ? snap.data() : null;
        const srvMs = typeof cur?.updatedAtServer?.toMillis === "function" ? Number(cur.updatedAtServer.toMillis()) : 0;
        const effectiveExpiresAt = srvMs > 0 ? Math.max(Number(cur?.expiresAt || 0), srvMs + LEASE_TTL_MS) : Number(cur?.expiresAt || 0);
        const isExpired = !cur || effectiveExpiresAt <= now;
        const isMine = cur && cur.deviceId === deviceId;
        if (!isExpired && !isMine && !force) {
            return {
                acquired: false,
                heldBy: cur.deviceId,
                heldLabel: cur.deviceLabel || "Other Device",
                expiresAt: cur.expiresAt
            };
        }
        const next = {
            deviceId,
            deviceLabel,
            acquiredAt: isMine && cur?.acquiredAt ? cur.acquiredAt : now,
            heartbeatAt: now,
            expiresAt: now + LEASE_TTL_MS,
            updatedAtServer: serverTs()
        };
        tx.set(ref, next, { merge: true });
        return { acquired: true, lease: next };
    });
    if (outcome.acquired)
        startLeaseHeartbeat(uid, onLeaseLost);
    return outcome;
}
export function startLeaseHeartbeat(uid, onLeaseLost) {
    stopLeaseHeartbeat();
    if (onLeaseLost)
        leaseLostCallback = onLeaseLost;
    if (!uid)
        return;
    heartbeatTimer = setInterval(() => {
        if (typeof navigator !== "undefined" && navigator.onLine === false)
            return;
        renewOwnerLease(uid).then((ok) => {
            if (!ok) {
                stopLeaseHeartbeat();
                try {
                    leaseLostCallback?.();
                }
                catch { }
            }
        }).catch(() => { });
    }, 45000);
}
export function stopLeaseHeartbeat() {
    if (heartbeatTimer) {
        clearInterval(heartbeatTimer);
        heartbeatTimer = null;
    }
}
export async function renewOwnerLease(uid) {
    if (!uid)
        return false;
    const deviceId = getDeviceInstanceId();
    const now = Date.now();
    const ref = leaseRef(uid);
    return db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        const cur = snap.exists ? snap.data() : null;
        if (cur && cur.deviceId !== deviceId && Number(cur.expiresAt || 0) > now) {
            return false;
        }
        const isMine = cur && cur.deviceId === deviceId;
        tx.set(ref, {
            deviceId,
            acquiredAt: isMine && cur?.acquiredAt ? cur.acquiredAt : now,
            heartbeatAt: now,
            expiresAt: now + LEASE_TTL_MS,
            updatedAtServer: serverTs()
        }, { merge: true });
        return true;
    });
}
export async function releaseOwnerLease(uid) {
    stopLeaseHeartbeat();
    leaseLostCallback = null;
    if (!uid)
        return;
    const deviceId = getDeviceInstanceId();
    const ref = leaseRef(uid);
    await db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        if (snap.exists && snap.data()?.deviceId === deviceId) {
            tx.set(ref, { deviceId, expiresAt: 0, releasedAt: Date.now(), updatedAtServer: serverTs() }, { merge: true });
        }
    }).catch(() => { });
}
