import { digest } from "./ai-plan.js";
const statuses = ["reserved", "executing", "unknown", "queued", "failed", "committed"];
const segment = (s) => typeof s === "string" && /^[a-zA-Z0-9_.:-]{1,300}$/.test(s) && s !== "." && s !== "..";
export function legacyOperations(uid, storage) {
    const rows = [];
    let quarantine = 0;
    try {
        if (!uid || uid === "local")
            throw new Error();
        const list = JSON.parse(storage.getItem("vyaj_mitra_op_journal_v2") ?? "[]");
        if (!Array.isArray(list))
            throw new Error();
        const seen = new Set();
        for (const r of list) {
            if (!r || typeof r.ownerId !== "string") {
                quarantine++;
                continue;
            }
            if (r.ownerId !== uid)
                continue;
            if ((r.schemaVersion !== undefined && r.schemaVersion !== 2) ||
                (r.actionKind !== undefined && !segment(r.actionKind)) ||
                !segment(r.idempotencyKey) ||
                !segment(r.borrowerId) ||
                !segment(r.planDigest) ||
                (r.receiptId !== undefined && !segment(r.receiptId)) ||
                !statuses.includes(r.status) ||
                seen.has(r.idempotencyKey)) {
                quarantine++;
                continue;
            }
            seen.add(r.idempotencyKey);
            rows.push({
                ownerId: uid,
                borrowerId: r.borrowerId,
                idempotencyKey: r.idempotencyKey,
                planDigest: r.planDigest,
                status: r.status,
                receiptId: r.receiptId,
                legacy: true,
                actionKind: r.actionKind,
            });
        }
    }
    catch {
        quarantine++;
    }
    return { rows, quarantine };
}
// Resolve on transaction completion, including quota/abort failures after a successful request.
function transact(write, run) {
    return new Promise((resolve, reject) => {
        const open = indexedDB.open("vyaj-assistant-v3", 1);
        let blocked = false;
        open.onblocked = () => {
            blocked = true;
            reject(new Error("Close other tabs"));
        };
        open.onerror = () => reject(open.error);
        open.onupgradeneeded = () => open.result.createObjectStore("entries");
        open.onsuccess = () => {
            const db = open.result;
            db.onversionchange = () => db.close();
            if (blocked) {
                db.close();
                return;
            }
            try {
                const tx = db.transaction("entries", write ? "readwrite" : "readonly");
                tx.onabort = () => reject(tx.error);
                let req;
                try {
                    req = run(tx.objectStore("entries"));
                }
                catch (error) {
                    tx.abort();
                    throw error;
                }
                tx.oncomplete = () => resolve(req.result);
            }
            catch (error) {
                reject(error);
            }
            finally {
                db.close();
            }
        };
    });
}
export async function reserve(op) {
    const row = {
        ownerId: op.ownerId,
        borrowerId: op.borrowerId,
        idempotencyKey: op.idempotencyKey,
        planDigest: op.planDigest,
        status: "unknown",
    };
    await transact(true, (s) => s.add(row, ["op", op.ownerId, op.idempotencyKey]));
}
export async function markCommitted(op) {
    const { ownerId, borrowerId, idempotencyKey, planDigest } = op;
    await transact(true, (s) => s.put({ ownerId, borrowerId, idempotencyKey, planDigest, status: "committed" }, [
        "op",
        ownerId,
        idempotencyKey,
    ]));
}
export async function journal(uid) {
    const legacy = legacyOperations(uid, localStorage);
    const current = await transact(false, (s) => s.getAll(IDBKeyRange.bound(["op", uid], ["op", uid, []])));
    const seen = new Set(legacy.rows.map((r) => r.idempotencyKey));
    for (const r of current) {
        if (r?.ownerId !== uid ||
            r.legacy !== undefined ||
            seen.has(r.idempotencyKey) ||
            !segment(r.idempotencyKey) ||
            !segment(r.borrowerId) ||
            !segment(r.planDigest) ||
            !statuses.includes(r.status))
            legacy.quarantine++;
        else {
            seen.add(r.idempotencyKey);
            legacy.rows.push(r);
        }
    }
    return legacy;
}
export function legacyHistory(uid, storage) {
    if (!uid || uid === "local" || uid.trim() !== uid)
        throw new Error("Owner required");
    const source = storage.getItem("vyaj_mitra_chat_sessions_v1:" + uid);
    if (!source || source.length > 4000000)
        throw new Error("History unavailable");
    return checkedSessions(JSON.parse(source));
}
function checkedSessions(sessions) {
    if (!Array.isArray(sessions) || sessions.length > 25)
        throw new Error("Invalid sessions");
    return sessions.map((session) => {
        if (!segment(session?.id) || !Array.isArray(session.messages) || session.messages.length > 60)
            throw new Error("Invalid session");
        return {
            id: session.id,
            messages: session.messages.map((m) => {
                if (!m ||
                    !["user", "assistant"].includes(m.role) ||
                    typeof m.text !== "string" ||
                    m.text.length > 8000 ||
                    !Number.isSafeInteger(m.ts))
                    throw new Error("Invalid message");
                return { role: m.role, text: m.text, ts: m.ts };
            }),
        };
    });
}
const encode = new TextEncoder();
async function historyKey(password, salt) {
    if (password.length < 12)
        throw new Error("Use a longer passphrase");
    const material = await crypto.subtle.importKey("raw", encode.encode(password), "PBKDF2", false, [
        "deriveKey",
    ]);
    return crypto.subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", iterations: 600000, salt }, material, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}
export async function saveHistory(uid, password, live, messages) {
    if (!live())
        throw new Error("Locked");
    const sessions = messages
        ? checkedSessions([{ id: crypto.randomUUID(), messages }])
        : legacyHistory(uid, localStorage);
    const checksum = await digest([uid, sessions]);
    const salt = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12));
    const key = await historyKey(password, salt);
    const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: encode.encode(uid) }, key, encode.encode(JSON.stringify(sessions)));
    if (!live())
        throw new Error("Locked");
    const id = ["history", uid, checksum];
    const existing = await transact(false, (s) => s.get(id));
    if (!live())
        throw new Error("Locked");
    if (!existing)
        await transact(true, (s) => s.add({ version: 1, checksum, salt, iv, data }, id));
    const saved = await transact(false, (s) => s.get(id));
    if (!live() || saved?.checksum !== checksum)
        throw new Error("History verification failed");
    await decrypt(uid, password, saved);
}
async function decrypt(uid, password, entry) {
    if (entry.version !== 1)
        throw new Error("Unknown version");
    const key = await historyKey(password, entry.salt);
    const clear = await crypto.subtle.decrypt({ name: "AES-GCM", iv: entry.iv, additionalData: encode.encode(uid) }, key, entry.data);
    const sessions = checkedSessions(JSON.parse(new TextDecoder().decode(clear)));
    if ((await digest([uid, sessions])) !== entry.checksum)
        throw new Error("History mismatch");
    return sessions;
}
export async function readHistory(uid, password, live) {
    const rows = await historyRows(uid);
    const messages = [];
    for (const row of rows) {
        if (!live())
            throw new Error("Locked");
        const sessions = await decrypt(uid, password, row).catch(() => []);
        for (const session of sessions)
            messages.push(...session.messages);
    }
    if (!live() || !messages.length)
        throw new Error("No readable history");
    return messages.sort((a, b) => a.ts - b.ts);
}
function historyRows(uid) {
    if (!uid || uid.trim() !== uid || uid === "local")
        throw new Error("Owner required");
    return transact(false, (s) => s.getAll(IDBKeyRange.bound(["history", uid], ["history", uid, []])));
}
// File format is independent of the financial vault. The journal is a report,
// never an instruction stream. Keep original per-chat ciphertext and record IDs.
const archiveVersion = "vyaj-chat-1";
export const archiveLimit = 16 * 1024 * 1024;
function base64(bytes) {
    let bin = "";
    for (let i = 0; i < bytes.length; i += 8192)
        bin += String.fromCharCode(...bytes.subarray(i, i + 8192));
    return btoa(bin);
}
function bytes(value) {
    if (typeof value !== "string")
        throw new Error("Invalid encoding");
    return Uint8Array.from(atob(value), (c) => c.charCodeAt(0));
}
function ensure(live) {
    if (!live())
        throw new Error("Session ended");
}
export async function exportAssistant(uid, password, live) {
    ensure(live);
    const records = await historyRows(uid);
    const { rows, quarantine } = await journal(uid);
    const chats = [];
    for (const r of records) {
        ensure(live);
        await decrypt(uid, password, r);
        chats.push({
            checksum: r.checksum,
            salt: base64(r.salt),
            iv: base64(r.iv),
            data: base64(new Uint8Array(r.data)),
        });
    }
    ensure(live);
    const report = rows
        .filter((r) => r.status !== "committed" || r.legacy)
        .map(({ idempotencyKey, status }) => ({ idempotencyKey, status }));
    const manifest = JSON.stringify({ chats, report, quarantine });
    if (manifest.length > archiveLimit * 0.74)
        throw new Error("Archive too large");
    const salt = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12));
    const key = await historyKey(password, salt);
    const options = {
        name: "AES-GCM",
        iv,
        additionalData: encode.encode(JSON.stringify([archiveVersion, uid])),
    };
    const data = await crypto.subtle.encrypt(options, key, encode.encode(manifest));
    const check = await crypto.subtle.decrypt(options, key, data);
    ensure(live);
    if (new TextDecoder().decode(check) !== manifest)
        throw new Error("Archive verification failed");
    return JSON.stringify({
        version: archiveVersion,
        salt: base64(salt),
        iv: base64(iv),
        data: base64(new Uint8Array(data)),
    });
}
export async function inspectAssistant(uid, password, raw, live) {
    ensure(live);
    if (!uid || uid === "local" || raw.length > archiveLimit)
        throw new Error("Invalid file");
    const file = JSON.parse(raw);
    const salt = bytes(file.salt), iv = bytes(file.iv);
    if (file.version !== archiveVersion || salt.length !== 16 || iv.length !== 12)
        throw new Error("Invalid format");
    const key = await historyKey(password, salt);
    const clear = await crypto.subtle.decrypt({ name: "AES-GCM", iv, additionalData: encode.encode(JSON.stringify([archiveVersion, uid])) }, key, bytes(file.data));
    ensure(live);
    const { chats, report, quarantine } = JSON.parse(new TextDecoder().decode(clear));
    if (!Array.isArray(chats) ||
        !Array.isArray(report) ||
        !Number.isSafeInteger(quarantine) ||
        quarantine < 0 ||
        report.some((r) => !segment(r?.idempotencyKey) || !statuses.includes(r.status)))
        throw new Error("Invalid manifest");
    const existing = new Set((await historyRows(uid)).map((r) => r.checksum));
    const additions = [];
    for (const c of chats) {
        ensure(live);
        const record = {
            version: 1,
            checksum: c.checksum,
            salt: bytes(c.salt),
            iv: bytes(c.iv),
            data: bytes(c.data).buffer,
        };
        await decrypt(uid, password, record);
        if (!existing.has(record.checksum))
            additions.push(record);
        existing.add(record.checksum);
    }
    ensure(live);
    return {
        count: additions.length,
        report: report,
        quarantine,
        async restore() {
            ensure(live);
            if (!additions.length)
                return 0;
            await transact(true, (s) => {
                ensure(live);
                for (const r of additions)
                    s.add(r, ["history", uid, r.checksum]);
                return s.count();
            });
            const saved = await historyRows(uid);
            ensure(live);
            const checksums = new Set(saved.map((r) => r.checksum));
            if (additions.some((r) => !checksums.has(r.checksum)))
                throw new Error("Restore verification failed");
            return additions.length;
        },
    };
}
// Delete only the exact encrypted snapshots reviewed by this owner. Never
// clear the object store, old plaintext source, payment journal or later chats.
export async function reviewRemoval(uid, password, live) {
    ensure(live);
    const rows = await historyRows(uid);
    for (const row of rows) {
        ensure(live);
        await decrypt(uid, password, row);
    }
    ensure(live);
    return {
        count: rows.length,
        async remove() {
            ensure(live);
            await transact(true, (s) => {
                ensure(live);
                for (const r of rows)
                    s.delete(["history", uid, r.checksum]);
                return s.count();
            });
        },
    };
}
