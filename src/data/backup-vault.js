// व्याज Infinity X - PBKDF2 + AES-256-GCM + SHA-256 Encrypted Backup Vault, Chunked Cloud Backup, Full Cashbook/Profile Restore व True Rollback (src-ts/data/backup-vault.ts)
import { protectedOperation, isServerManagedAccount } from "./trusted.js";
import { getOrCreateNonExtractableQueueKey } from "./offline-queue.js";
import { guardMonths } from "./month-control.js";
import { auth, db, getUserPaths } from "../core/firebase.js";
import { getUnifiedMonthReport, buildMonthReport } from "../core/store.js";
import { getIstTodayIso, getIstCurrentYm, toPaise, paiseToRupees } from "../core/ledger-v16.js";
import { assertSafeFirestorePayload } from "../core/financial-validator.js";
import { sha256HexFast } from "../core/wasm-engine.js";
import { buildBorrowerMigrationPatch, CURRENT_SCHEMA_VERSION } from "./migration-engine.js";
import { computeTouchedMonths, buildPaymentSubdoc } from "./borrowers-repo.js";
import { readAccountImage, localAccountImage, requireAccount, stableJson, portable, unpack, writeAtomicAuditLog, V4_COLLECTION_NAMES } from "./account-image.js";
const SNAPSHOTS_KEY = "vyaj_aap_auto_snapshot_backups_v2";
const LAST_META_KEY = "vyaj_aap_settings_live_backup_meta_v2";
const LOCAL_VAULT_KEY = "hishob_emergency_vault";
const WEEKLY_EXPORT_META_KEY = "vyaj_aap_weekly_enc_export_v1";
const WEEKLY_DISMISS_DATE_KEY = "vyaj_aap_weekly_enc_dismiss_v1";
const BACKUP_HEALTH_KEY = "vyaj_aap_backup_health_v1";
const PBKDF2_ITER_V16 = 150000;
const PBKDF2_ITER_V17 = 600000;
const WEEKLY_BACKUP_INTERVAL_DAYS = 7;
const CHUNK_CHAR_LIMIT = 140000;
function uint8ToBase64(bytes) {
    let bin = "";
    for (let i = 0; i < bytes.length; i += 0x8000) {
        bin += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + 0x8000)));
    }
    return btoa(bin);
}
function base64ToUint8(str) {
    const bin = atob(str);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++)
        out[i] = bin.charCodeAt(i);
    return out;
}
function computeQuickChecksum(str) {
    let h = 2166136261;
    for (let i = 0; i < str.length; i++) {
        h ^= str.charCodeAt(i);
        h = Math.imul(h, 16777619);
    }
    return (h >>> 0).toString(16).padStart(8, "0");
}
export async function computeSha256Hex(text) {
    return sha256HexFast(text);
}
async function deriveAesKey(passkey, saltBytes, iterations = PBKDF2_ITER_V17) {
    const safeIter = Number.isInteger(iterations) && iterations >= 100000 && iterations <= 2000000 ? iterations : PBKDF2_ITER_V17;
    const km = await crypto.subtle.importKey("raw", new TextEncoder().encode(passkey), "PBKDF2", false, ["deriveKey"]);
    return crypto.subtle.deriveKey({ name: "PBKDF2", salt: saltBytes, iterations: safeIter, hash: "SHA-256" }, km, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}
async function compressPayloadBytes(rawBytes) {
    const CS = globalThis.CompressionStream;
    if (typeof CS !== "function" || typeof Response !== "function") {
        return { bytes: rawBytes, encoding: "raw" };
    }
    try {
        const stream = new Blob([rawBytes]).stream().pipeThrough(new CS("gzip"));
        const buf = await new Response(stream).arrayBuffer();
        const gz = new Uint8Array(buf);
        return gz.length > 0 && gz.length < rawBytes.length
            ? { bytes: gz, encoding: "gzip" }
            : { bytes: rawBytes, encoding: "raw" };
    }
    catch {
        return { bytes: rawBytes, encoding: "raw" };
    }
}
async function decompressPayloadBytes(bytes, encoding) {
    if (encoding !== "gzip")
        return bytes;
    const DS = globalThis.DecompressionStream;
    if (typeof DS !== "function" || typeof Response !== "function") {
        throw new Error("या ब्राउझरमध्ये gzip डीकॉम्प्रेशन उपलब्ध नाही.");
    }
    const stream = new Blob([bytes]).stream().pipeThrough(new DS("gzip"));
    const buf = await new Response(stream).arrayBuffer();
    return new Uint8Array(buf);
}
function buildV17Aad(iter, encoding, sha256) {
    return new TextEncoder().encode(`VyajInfinityX|v17|${iter}|${encoding}|${sha256}`);
}
export function generateRecoveryPasskey() {
    const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    const bytes = crypto.getRandomValues(new Uint8Array(20));
    const chars = Array.from(bytes, (b) => alphabet[b % alphabet.length]);
    const groups = [0, 4, 8, 12, 16].map((i) => chars.slice(i, i + 4).join(""));
    return `VYAJ-${groups.join("-")}`;
}
export async function encryptBackupPayload(obj, passkey) {
    if (!passkey || String(passkey).trim().length < 6) {
        throw new Error("सुरक्षिततेसाठी किमान ६ अक्षरांची Passkey टाका.");
    }
    const plainText = JSON.stringify(obj);
    const rawBytes = new TextEncoder().encode(plainText);
    const sha256 = await computeSha256Hex(plainText);
    const { bytes: packedBytes, encoding } = await compressPayloadBytes(rawBytes);
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const iter = PBKDF2_ITER_V17;
    const key = await deriveAesKey(passkey, salt, iter);
    const aad = buildV17Aad(iter, encoding, sha256);
    const cipherBuf = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: aad }, key, packedBytes);
    return {
        sha256,
        encoding,
        rawBytes: rawBytes.length,
        compressedBytes: packedBytes.length,
        jsonString: JSON.stringify({
            v: 17,
            app: "VyajInfinityX",
            kdf: "PBKDF2-SHA256",
            iter,
            encoding,
            sha256,
            salt: uint8ToBase64(salt),
            iv: uint8ToBase64(iv),
            data: uint8ToBase64(new Uint8Array(cipherBuf))
        })
    };
}
export async function decryptBackupPayload(jsonText, passkey) {
    if (!passkey || String(passkey).trim().length < 6) {
        throw new Error("कृपया योग्य Passkey टाका.");
    }
    let parsed;
    try {
        parsed = JSON.parse(jsonText);
    }
    catch {
        throw new Error("ही बॅकअप फाईल खराब (Corrupted JSON) आहे.");
    }
    if (!parsed || !parsed.salt || !parsed.iv || !parsed.data) {
        throw new Error("ही वैध Encrypted Backup फाईल नाही.");
    }
    const isV17 = Number(parsed.v || 16) >= 17;
    const iter = isV17 ? Number(parsed.iter || PBKDF2_ITER_V17) : PBKDF2_ITER_V16;
    const encoding = isV17 ? String(parsed.encoding || "raw") : "raw";
    const key = await deriveAesKey(passkey, base64ToUint8(parsed.salt), iter);
    let plainText = "";
    try {
        const decryptParams = isV17
            ? {
                name: "AES-GCM",
                iv: base64ToUint8(parsed.iv),
                additionalData: buildV17Aad(iter, encoding, String(parsed.sha256 || ""))
            }
            : { name: "AES-GCM", iv: base64ToUint8(parsed.iv) };
        const plainBuf = await crypto.subtle.decrypt(decryptParams, key, base64ToUint8(parsed.data));
        const outBytes = await decompressPayloadBytes(new Uint8Array(plainBuf), encoding);
        plainText = new TextDecoder().decode(outBytes);
    }
    catch {
        throw new Error("चुकीची Passkey किंवा खराब झालेली बॅकअप फाईल.");
    }
    if (parsed.sha256) {
        const actualHash = await computeSha256Hex(plainText);
        if (actualHash !== parsed.sha256) {
            throw new Error("SHA-256 अखंडता तपासणी अयशस्वी! फाईलमध्ये बदल झाला आहे.");
        }
    }
    try {
        return JSON.parse(plainText);
    }
    catch {
        throw new Error("डिक्रिप्ट केलेला डेटा खराब (Corrupted) आढळला.");
    }
}
export function getBackupHealthMeta(uid = auth.currentUser?.uid) {
    return readLocal(scopedKey(BACKUP_HEALTH_KEY, uid), null);
}
export async function runZeroWriteRestoreDrill(encryptedJson, passkey, uid = auth.currentUser?.uid) {
    const meta = JSON.parse(encryptedJson);
    const decrypted = await decryptBackupPayload(encryptedJson, passkey);
    const verification = verifyBackupPayload(decrypted);
    if (!verification.valid)
        throw new Error(verification.errors[0]);
    const version = Number(meta?.v || 16);
    const encoding = String(meta?.encoding || "raw");
    const borrowers = Array.isArray(decrypted?.borrowers) ? decrypted.borrowers.length : 0;
    const udhaari = Array.isArray(decrypted?.udhaari) ? decrypted.udhaari.length : 0;
    const cashbook = countCashbookEntries(decrypted);
    let healthScore = 70;
    if (version >= 17)
        healthScore += 15;
    if (encoding === "gzip")
        healthScore += 5;
    if (meta?.sha256 && String(meta.sha256).length === 64)
        healthScore += 10;
    const verifiedAt = new Date().toISOString();
    const report = {
        ok: true,
        healthScore: Math.min(100, healthScore),
        version,
        encoding,
        verifiedAt,
        counts: { borrowers, udhaari, cashbook }
    };
    if (uid) {
        try {
            localStorage.setItem(scopedKey(BACKUP_HEALTH_KEY, uid), JSON.stringify(report));
        }
        catch { }
    }
    return report;
}
export function verifyBackupPayload(parsedData) {
    const errors = [];
    const warnings = [];
    if (!parsedData || typeof parsedData !== "object" || Array.isArray(parsedData)) {
        return {
            valid: false,
            errors: ["बॅकअप डेटाचे स्ट्रक्चर अवैध आहे."],
            warnings,
            cleanBorrowers: [],
            cleanUdhaari: [],
            cleanCashbook: null,
            cleanProfile: null,
            cleanSettings: null
        };
    }
    if (parsedData.checksum && Array.isArray(parsedData.borrowers) && Array.isArray(parsedData.udhaari)) {
        const baseStr = JSON.stringify({ borrowers: parsedData.borrowers, udhaari: parsedData.udhaari });
        const actual = computeQuickChecksum(baseStr);
        if (actual !== parsedData.checksum) {
            errors.push("Snapshot ची Checksum तपासणी अयशस्वी झाली (डेटा खराब असू शकतो).");
        }
    }
    const rawBorrowers = parsedData.borrowers === undefined ? [] : parsedData.borrowers;
    const rawUdhaari = parsedData.udhaari === undefined ? [] : parsedData.udhaari;
    const hasCashbook = parsedData.cashbook !== undefined && parsedData.cashbook !== null;
    if (!Array.isArray(rawBorrowers))
        errors.push("ग्राहक खात्यांची यादी (borrowers) खराब आहे.");
    if (!Array.isArray(rawUdhaari))
        errors.push("उधारी यादी (udhaari) खराब आहे.");
    if (hasCashbook && !Array.isArray(parsedData.cashbook))
        errors.push("कॅशबुक यादी (cashbook) खराब आहे.");
    if (errors.length) {
        return {
            valid: false,
            errors,
            warnings,
            cleanBorrowers: [],
            cleanUdhaari: [],
            cleanCashbook: null,
            cleanProfile: null,
            cleanSettings: null
        };
    }
    const hasV4Data = Boolean(parsedData.courtCases?.length) || V4_COLLECTION_NAMES.some((k) => Array.isArray(parsedData[k]) && parsedData[k].length > 0)
        || Boolean(parsedData.capitalLedger)
        || Boolean(parsedData.cloudIntegrations);
    if (!rawBorrowers.length && !rawUdhaari.length && (!hasCashbook || !parsedData.cashbook.length) && !parsedData.profile && !parsedData.settings && !parsedData.statements?.length && !hasV4Data) {
        return {
            valid: false,
            errors: ["बॅकअपमध्ये रिस्टोर करण्यासाठी कोणताही डेटा नाही."],
            warnings,
            cleanBorrowers: [],
            cleanUdhaari: [],
            cleanCashbook: null,
            cleanProfile: null,
            cleanSettings: null
        };
    }
    const cleanBorrowers = [];
    const seenBorrowerIds = new Set();
    rawBorrowers.forEach((b, idx) => {
        if (!b || typeof b !== "object" || Array.isArray(b)) {
            errors.push(`ग्राहक नोंद #${idx + 1} खराब (अवैध ऑब्जेक्ट) आहे.`);
            return;
        }
        if (b.id) {
            if (seenBorrowerIds.has(String(b.id))) {
                errors.push(`ग्राहक '${b.name || b.id}' चा ID बॅकअपमध्ये दुबार आहे.`);
                return;
            }
            seenBorrowerIds.add(String(b.id));
        }
        if (Array.isArray(b.paymentHistory)) {
            const seenPayIds = new Set();
            for (const p of b.paymentHistory) {
                const pid = p && (p.id || p.txId);
                if (pid) {
                    if (seenPayIds.has(pid)) {
                        errors.push(`ग्राहक '${b.name || "#" + (idx + 1)}' च्या पेमेंट इतिहासात दुबार Transaction ID (${pid}) आढळला.`);
                        return;
                    }
                    seenPayIds.add(pid);
                }
            }
        }
        const prin = Number(b.principal ?? 0);
        const rate = Number(b.rate ?? 0);
        if (!Number.isFinite(prin) || prin < 0) {
            errors.push(`ग्राहक '${b.name || "#" + (idx + 1)}' चे मुद्दल अवैध किंवा निगेटिव्ह आहे.`);
            return;
        }
        if (!Number.isFinite(rate) || rate < 0) {
            errors.push(`ग्राहक '${b.name || "#" + (idx + 1)}' चा व्याज दर अवैध किंवा निगेटिव्ह आहे.`);
            return;
        }
        const sanitized = {
            ...b,
            name: String(b.name || "").trim() || `ग्राहक #${idx + 1}`,
            principal: prin,
            rate
        };
        if (!String(b.name || "").trim())
            warnings.push(`नोंद #${idx + 1} मध्ये नाव नसल्याने तात्पुरते नाव दिले.`);
        const migPatch = buildBorrowerMigrationPatch({ ...sanitized, id: sanitized.id || `tmp_${idx}` });
        const merged = { ...sanitized, ...migPatch, schemaVersion: CURRENT_SCHEMA_VERSION };
        try {
            assertSafeFirestorePayload(merged);
            cleanBorrowers.push(merged);
        }
        catch (err) {
            errors.push(`ग्राहक '${sanitized.name}': ${err.message}`);
        }
    });
    const cleanUdhaari = [];
    const seenUdhaariIds = new Set();
    rawUdhaari.forEach((u, idx) => {
        if (!u || typeof u !== "object" || Array.isArray(u)) {
            errors.push(`उधारी नोंद #${idx + 1} खराब आहे.`);
            return;
        }
        if (u.id) {
            if (seenUdhaariIds.has(String(u.id))) {
                errors.push(`उधारी '${u.name || u.id}' चा ID बॅकअपमध्ये दुबार आहे.`);
                return;
            }
            seenUdhaariIds.add(String(u.id));
        }
        if (Array.isArray(u.payments)) {
            const seenUdPay = new Set();
            for (const p of u.payments) {
                if (p?.id) {
                    if (seenUdPay.has(p.id)) {
                        errors.push(`उधारी '${u.name || "#" + (idx + 1)}' मध्ये दुबार परतफेड ID (${p.id}) आढळला.`);
                        return;
                    }
                    seenUdPay.add(p.id);
                }
            }
        }
        const amt = Number(u.amount ?? 0);
        const paid = Number(u.paidAmount ?? 0);
        if (!Number.isFinite(amt) || amt < 0 || !Number.isFinite(paid) || paid < 0) {
            errors.push(`उधारी '${u.name || "#" + (idx + 1)}' ची रक्कम अवैध किंवा निगेटिव्ह आहे.`);
            return;
        }
        const sanitizedU = {
            ...u,
            name: String(u.name || "").trim() || `व्यक्ती #${idx + 1}`,
            amount: amt,
            paidAmount: paid
        };
        try {
            assertSafeFirestorePayload(sanitizedU);
            cleanUdhaari.push(sanitizedU);
        }
        catch (err) {
            errors.push(`उधारी '${sanitizedU.name}': ${err.message}`);
        }
    });
    let cleanCashbook = null;
    if (hasCashbook) {
        cleanCashbook = [];
        parsedData.cashbook.forEach((c, idx) => {
            if (!c || typeof c !== "object" || Array.isArray(c)) {
                errors.push(`कॅशबुक नोंद #${idx + 1} खराब आहे.`);
                return;
            }
            const amt = Number(c.amount ?? 0);
            if (!Number.isFinite(amt) || amt < 0) {
                errors.push(`कॅशबुक नोंद #${idx + 1} ची रक्कम अवैध किंवा निगेटिव्ह आहे.`);
                return;
            }
            const dt = String(c.date || getIstTodayIso());
            const entry = {
                ...(c.receiptKey ? { receiptKey: String(c.receiptKey) } : {}),
                id: String(c.id || `cb_res_${idx}_${Date.now()}`),
                date: dt,
                ym: String(c.ym || dt.slice(0, 7)),
                type: c.type === "out" ? "out" : "in",
                amount: amt,
                mode: String(c.mode || "Cash"),
                note: String(c.note || "").trim() || "नोंद",
                createdAt: Number(c.createdAt || Date.now())
            };
            try {
                assertSafeFirestorePayload(entry);
                cleanCashbook.push(entry);
            }
            catch (err) {
                errors.push(`कॅशबुक #${idx + 1}: ${err.message}`);
            }
        });
    }
    let cleanProfile = null;
    if (parsedData.profile && typeof parsedData.profile === "object" && !Array.isArray(parsedData.profile)) {
        cleanProfile = {
            bizName: String(parsedData.profile.bizName || ""),
            ownerName: String(parsedData.profile.ownerName || ""),
            mobile: String(parsedData.profile.mobile || ""),
            upiId: String(parsedData.profile.upiId || ""),
            selfWaNumber: String(parsedData.profile.selfWaNumber || ""),
            webhookUrl: String(parsedData.profile.webhookUrl || "")
        };
    }
    let cleanSettings = null;
    if (parsedData.settings && typeof parsedData.settings === "object" && !Array.isArray(parsedData.settings)) {
        cleanSettings = {
            autoLockMs: Number(parsedData.settings.autoLockMs) || 300000,
            defaultRate: Number.isFinite(Number(parsedData.settings.defaultRate)) ? Number(parsedData.settings.defaultRate) : 2,
            autoCashbookLink: Boolean(parsedData.settings.autoCashbookLink)
        };
    }
    return {
        valid: errors.length === 0,
        errors,
        warnings,
        cleanBorrowers,
        cleanUdhaari,
        cleanCashbook,
        cleanProfile,
        cleanSettings
    };
}
function scopedKey(base, uid = auth.currentUser?.uid) {
    return base + ":" + uid;
}
function readLocal(key, fallback) {
    try {
        return JSON.parse(localStorage.getItem(key) || "null") ?? fallback;
    }
    catch {
        return fallback;
    }
}
export function getLocalSnapshots(uid = auth.currentUser?.uid) { return readLocal(scopedKey(SNAPSHOTS_KEY, uid), []); }
export function getLastBackupMeta(uid = auth.currentUser?.uid) { return readLocal(scopedKey(LAST_META_KEY, uid), null); }
export function getLastEncryptedExportMeta(uid = auth.currentUser?.uid) {
    return uid ? readLocal(scopedKey(WEEKLY_EXPORT_META_KEY, uid), null) : null;
}
function isoToUtcDayMs(iso) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || "").trim());
    if (!m)
        return NaN;
    return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}
export function getWeeklyBackupReminderState(uid = auth.currentUser?.uid, todayIso = getIstTodayIso()) {
    if (!uid) {
        return { due: false, reason: "fresh", daysSince: null, lastExport: null, snoozedToday: false, intervalDays: WEEKLY_BACKUP_INTERVAL_DAYS };
    }
    const lastExport = getLastEncryptedExportMeta(uid);
    const dismissedDate = readLocal(scopedKey(WEEKLY_DISMISS_DATE_KEY, uid), "");
    const snoozedToday = dismissedDate === todayIso;
    if (!lastExport?.date) {
        return { due: !snoozedToday, reason: "never", daysSince: null, lastExport: null, snoozedToday, intervalDays: WEEKLY_BACKUP_INTERVAL_DAYS };
    }
    const fromMs = isoToUtcDayMs(lastExport.date);
    const toMs = isoToUtcDayMs(todayIso);
    if (!Number.isFinite(fromMs) || !Number.isFinite(toMs)) {
        return { due: !snoozedToday, reason: "never", daysSince: null, lastExport, snoozedToday, intervalDays: WEEKLY_BACKUP_INTERVAL_DAYS };
    }
    const daysSince = Math.max(0, Math.floor((toMs - fromMs) / 86400000));
    const overdue = daysSince >= WEEKLY_BACKUP_INTERVAL_DAYS;
    return {
        due: overdue && !snoozedToday,
        reason: overdue ? "overdue" : "fresh",
        daysSince,
        lastExport,
        snoozedToday,
        intervalDays: WEEKLY_BACKUP_INTERVAL_DAYS
    };
}
export function dismissWeeklyBackupReminder(uid = auth.currentUser?.uid, todayIso = getIstTodayIso()) {
    if (!uid)
        return;
    try {
        localStorage.setItem(scopedKey(WEEKLY_DISMISS_DATE_KEY, uid), JSON.stringify(todayIso));
    }
    catch { }
}
export async function checkImageDigest(payload) {
    if (!payload?.imageDigest) {
        if (payload?.format >= 3 && payload?.reason) {
            throw new Error("बॅकअपची SHA-256 पडताळणी माहिती गहाळ आहे.");
        }
        return;
    }
    const { imageDigest, ...fields } = payload;
    if ((await computeSha256Hex(stableJson(fields))) !== imageDigest)
        throw new Error("प्रत बदलली आहे. SHA-256 जुळत नाही.");
}
async function snapshotKey(uid) {
    const key = await getOrCreateNonExtractableQueueKey("snapshot:" + uid);
    if (!key) {
        throw new Error("सुरक्षित स्थानिक साठवण उपलब्ध नाही.");
    }
    return key;
}
export async function openSnapshot(uid, record) {
    requireAccount(uid);
    let payload = record;
    if (record?.sealedLocal) {
        const key = await snapshotKey(uid);
        const data = await crypto.subtle.decrypt({ name: "AES-GCM", iv: base64ToUint8(record.iv) }, key, base64ToUint8(record.data));
        payload = JSON.parse(new TextDecoder().decode(data));
    }
    requireAccount(uid);
    if (!payload || (payload.ownerUid && payload.ownerUid !== uid)) {
        throw new Error("प्रत या खात्याची नाही.");
    }
    await checkImageDigest(payload);
    return payload;
}
async function sealSnapshot(uid, payload) {
    if (payload.sealedLocal) {
        return payload;
    }
    const key = await snapshotKey(uid);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const bytes = new TextEncoder().encode(JSON.stringify(payload));
    const cipher = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, bytes);
    const { ts, count, udhaariCount, cashbookCount, reason, partial } = payload;
    return { sealedLocal: true, ts, count, udhaariCount, cashbookCount, reason, partial, iv: uint8ToBase64(iv), data: uint8ToBase64(new Uint8Array(cipher)) };
}
async function persistSnapshot(uid, payload) {
    const key = scopedKey(SNAPSHOTS_KEY, uid);
    const previous = localStorage.getItem(key);
    const prior = JSON.parse(previous || "[]");
    const sealed = await sealSnapshot(uid, payload);
    await openSnapshot(uid, sealed);
    const copies = [sealed];
    for (const older of prior.slice(0, 2)) {
        copies.push(await sealSnapshot(uid, older));
    }
    requireAccount(uid);
    if (localStorage.getItem(key) !== previous) {
        throw new Error("स्थानिक प्रत बदलली आहे.");
    }
    const raw = JSON.stringify(copies);
    localStorage.setItem(key, raw);
    if (localStorage.getItem(key) !== raw) {
        throw new Error("स्थानिक प्रत पडताळता आली नाही.");
    }
}
async function readChunks(paths, manifest) {
    if (!manifest?.isChunked)
        return manifest;
    const total = Number(manifest.chunkCount);
    if (!Number.isSafeInteger(total) || total <= 0)
        throw new Error("बॅकअप अपूर्ण आहे.");
    const parts = [];
    for (let i = 0; i < total; i++) {
        const snap = await paths.cloudBackups.doc((manifest.chunkPrefix || "latest_chunk_") + i).get({ source: "server" });
        const chunk = snap.data();
        if (!chunk || chunk.index !== i || chunk.total !== total || typeof chunk.data !== "string")
            throw new Error("बॅकअपचा तुकडा तपासा.");
        parts.push(chunk.data);
    }
    const raw = parts.join("");
    if (manifest.sha256 && (await computeSha256Hex(raw)) !== manifest.sha256)
        throw new Error("बॅकअपची SHA-256 पडताळणी अयशस्वी.");
    const parsed = JSON.parse(raw);
    await checkImageDigest(parsed);
    return parsed;
}
async function saveGeneration(uid, payload) {
    requireAccount(uid);
    const paths = getUserPaths(uid);
    const stampedPayload = payload?.imageDigest
        ? payload
        : { ...payload, imageDigest: await computeSha256Hex(stableJson(payload)) };
    const raw = stableJson(stampedPayload);
    const sha256 = await computeSha256Hex(raw);
    const prefix = "copy_" + crypto.randomUUID() + "_";
    const parts = [];
    for (let i = 0; i < raw.length;) {
        let end = Math.min(i + CHUNK_CHAR_LIMIT, raw.length);
        if (end < raw.length && /[\uD800-\uDBFF]/.test(raw[end - 1]))
            end--;
        parts.push(raw.slice(i, end));
        i = end;
    }
    if (parts.length > 500 || new TextEncoder().encode(raw).byteLength > 64 * 1024 * 1024)
        throw new Error("Cloud मर्यादा ओलांडली. पूर्ण एन्क्रिप्टेड फाइल डाउनलोड करा.");
    for (let i = 0; i < parts.length; i++)
        await paths.cloudBackups.doc(prefix + i).set({ index: i, total: parts.length, data: parts[i] });
    const manifest = { isChunked: true, chunkPrefix: prefix, chunkCount: parts.length, sha256 };
    await readChunks(paths, manifest);
    return manifest;
}
async function publishGeneration(ref, manifest) {
    const deadline = Date.now() + 60000;
    for (;;) {
        try {
            await ref.set(manifest);
            return;
        }
        catch (err) {
            if (err?.code !== "permission-denied" || Date.now() >= deadline)
                throw err;
            await new Promise((resolve) => setTimeout(resolve, 1500));
        }
    }
}
export function countCashbookEntries(image) {
    const ids = new Set();
    for (const row of image.cashbook || []) {
        ids.add(row.id);
    }
    for (const chunk of image.cashbookChunks || []) {
        for (const row of chunk.entries || []) {
            ids.add(row.id);
        }
    }
    return ids.size;
}
export async function performLiveBackup(uid, { reason = "manual" } = {}) {
    let cloudOk = false, localOk = false, manifest, payload;
    try {
        requireAccount(uid);
        const online = navigator.onLine;
        const image = online ? await readAccountImage(uid) : localAccountImage(uid);
        const ts = Date.now();
        if (online && reason === "scheduled_auto" && getLastBackupMeta(uid)) {
            const previous = await loadLatestCloudBackup(uid).catch(() => null);
            if (previous?.imageDigest) {
                const fields = { ...previous };
                for (const field of ["imageDigest", "reason", "ts", "count", "udhaariCount", "cashbookCount"]) {
                    delete fields[field];
                }
                if (stableJson(fields) === stableJson(image)) {
                    requireAccount(uid);
                    localStorage.setItem(scopedKey(LAST_META_KEY, uid), JSON.stringify({ ts: previous.ts, checkedAt: ts, date: getIstTodayIso(), cloudOk: true, verified: true, count: image.borrowers.length, reason }));
                    return { ok: true, cloudOk: true, localOk: false, unchanged: true, message: "बदल नाहीत. Cloud प्रत पडताळली." };
                }
            }
        }
        payload = { ...image, reason, ts, count: image.borrowers.length, udhaariCount: image.udhaari.length, cashbookCount: countCashbookEntries(image) };
        payload.imageDigest = await computeSha256Hex(stableJson(payload));
        try {
            await persistSnapshot(uid, payload);
            localOk = true;
        }
        catch { }
        if (online) {
            manifest = await saveGeneration(uid, payload);
            await publishGeneration(getUserPaths(uid).latestProBackup, manifest);
            cloudOk = true;
        }
    }
    catch (err) {
        if (!localOk)
            return { ok: false, cloudOk, localOk, message: err?.message || "बॅकअप सेव्ह करताना एरर आला." };
    }
    const ok = localOk || cloudOk;
    const meta = { ts: Date.now(), date: getIstTodayIso(), count: payload.count, localOk, cloudOk, partial: Boolean(payload.partial), verified: ok && !payload.partial, reason };
    const message = cloudOk
        ? (localOk ? "Cloud आणि स्थानिक प्रत पडताळली." : "Cloud प्रत पडताळली. स्थानिक जागा अपुरी.")
        : localOk
            ? (payload.partial ? "स्थानिक नोंदी सेव्ह. कागदपत्रांसह पूर्ण प्रतीसाठी इंटरनेट जोडा." : "स्थानिक प्रत पडताळली. Cloud सेव्ह अयशस्वी.")
            : "बॅकअप सेव्ह झाला नाही.";
    try {
        if (ok)
            localStorage.setItem(scopedKey(LAST_META_KEY, uid), JSON.stringify(meta));
    }
    catch { }
    return { ok, localOk, cloudOk, message, meta, chunked: !!manifest, chunkCount: manifest?.chunkCount || 0 };
}
export async function loadLatestCloudBackup(uid) {
    requireAccount(uid);
    const paths = getUserPaths(uid);
    const snap = await paths.latestProBackup.get({ source: "server" });
    if (!snap.exists)
        throw new Error("Cloud बॅकअप सापडला नाही.");
    return readChunks(paths, snap.data());
}
export async function maybeRunDailyAutoBackup(uid) {
    const last = getLastBackupMeta(uid);
    if (last?.cloudOk && Date.now() >= (last.checkedAt || last.ts) && Date.now() - (last.checkedAt || last.ts) < 18000000)
        return { ran: false };
    return { ran: true, ...(await performLiveBackup(uid, { reason: "scheduled_auto" })) };
}
async function currentExport() {
    const uid = auth.currentUser?.uid;
    return navigator.onLine ? readAccountImage(uid) : localAccountImage(uid);
}
export async function exportEncryptedBackupFile(passkey, { share = false } = {}) {
    const payload = await currentExport();
    const res = await encryptBackupPayload(payload, passkey);
    const todayIso = getIstTodayIso();
    const fileName = "vyaj-" + (payload.partial ? "partial-" : "") + todayIso + ".enc.json";
    let shared = false;
    if (share && typeof navigator !== "undefined" && typeof navigator.share === "function" && typeof File === "function") {
        const file = new File([res.jsonString], fileName, { type: "application/json" });
        const shareData = {
            title: "व्याज हिशोब वही - Encrypted Backup",
            text: `Vyaj Encrypted Backup (${todayIso}) • SHA-256: ${res.sha256}`,
            files: [file]
        };
        const canShareFile = typeof navigator.canShare === "function" ? navigator.canShare({ files: [file] }) : true;
        if (canShareFile) {
            try {
                await navigator.share(shareData);
                shared = true;
            }
            catch (err) {
                if (err?.name === "AbortError")
                    throw new Error("बॅकअप शेअर रद्द केले.");
            }
        }
    }
    if (!shared) {
        const url = URL.createObjectURL(new Blob([res.jsonString], { type: "application/json" }));
        const a = document.createElement("a");
        a.href = url;
        a.download = fileName;
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
    try {
        const ownerUid = payload.ownerUid || auth.currentUser?.uid;
        if (ownerUid) {
            localStorage.setItem(scopedKey(WEEKLY_EXPORT_META_KEY, ownerUid), JSON.stringify({ date: todayIso, ts: Date.now(), partial: Boolean(payload.partial), sha256: res.sha256, fileName, shared }));
            localStorage.removeItem(scopedKey(WEEKLY_DISMISS_DATE_KEY, ownerUid));
        }
    }
    catch { }
    return { ...res, fileName, shared, partial: Boolean(payload.partial) };
}
const IDB_VAULT_DB = "vyaj_idb_vault_v1";
const IDB_VAULT_STORE = "snapshots";
const IDB_MAX_SNAPSHOTS = 20;
function openVaultIdb() {
    if (typeof indexedDB === "undefined")
        return Promise.resolve(null);
    return new Promise((resolve) => {
        try {
            const req = indexedDB.open(IDB_VAULT_DB, 1);
            req.onupgradeneeded = () => {
                const dbInst = req.result;
                if (!dbInst.objectStoreNames.contains(IDB_VAULT_STORE)) {
                    const store = dbInst.createObjectStore(IDB_VAULT_STORE, { keyPath: "id" });
                    store.createIndex("uid_ts", ["uid", "ts"], { unique: false });
                }
            };
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => resolve(null);
        }
        catch {
            resolve(null);
        }
    });
}
export async function saveIdbEncryptedSnapshot(uid, passkey, label = "Manual Vault Snapshot") {
    const payload = await currentExport();
    const res = await encryptBackupPayload(payload, passkey);
    const ts = Date.now();
    const id = `idb_${uid}_${ts}`;
    const ownerUid = uid || payload.ownerUid || "anon";
    const record = {
        id,
        uid: ownerUid,
        ts,
        label,
        sha256: res.sha256,
        encoding: res.encoding,
        bytes: res.jsonString.length,
        borrowerCount: Array.isArray(payload.borrowers) ? payload.borrowers.length : 0,
        envelopeJson: res.jsonString
    };
    const idb = await openVaultIdb();
    if (!idb) {
        return { savedToIdb: false, sha256: res.sha256, encoding: res.encoding, rawBytes: res.rawBytes, compressedBytes: res.compressedBytes, id };
    }
    await new Promise((resolve, reject) => {
        const tx = idb.transaction(IDB_VAULT_STORE, "readwrite");
        tx.objectStore(IDB_VAULT_STORE).put(record);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error || new Error("IndexedDB write failed"));
    });
    const all = await listIdbEncryptedSnapshots(ownerUid);
    if (all.length > IDB_MAX_SNAPSHOTS) {
        const toDelete = all.slice(IDB_MAX_SNAPSHOTS).map((x) => x.id);
        await new Promise((resolve) => {
            const tx = idb.transaction(IDB_VAULT_STORE, "readwrite");
            const store = tx.objectStore(IDB_VAULT_STORE);
            toDelete.forEach((delId) => store.delete(delId));
            tx.oncomplete = () => resolve();
            tx.onerror = () => resolve();
        });
    }
    return { savedToIdb: true, sha256: res.sha256, encoding: res.encoding, rawBytes: res.rawBytes, compressedBytes: res.compressedBytes, id };
}
export async function listIdbEncryptedSnapshots(uid) {
    const idb = await openVaultIdb();
    if (!idb || !uid)
        return [];
    return new Promise((resolve) => {
        try {
            const tx = idb.transaction(IDB_VAULT_STORE, "readonly");
            const req = tx.objectStore(IDB_VAULT_STORE).getAll();
            req.onsuccess = () => {
                const items = (Array.isArray(req.result) ? req.result : [])
                    .filter((r) => r && r.uid === uid)
                    .sort((a, b) => Number(b.ts || 0) - Number(a.ts || 0))
                    .map((r) => ({
                    id: String(r.id),
                    uid: String(r.uid),
                    ts: Number(r.ts || 0),
                    label: String(r.label || "Vault Snapshot"),
                    sha256: String(r.sha256 || ""),
                    encoding: String(r.encoding || "raw"),
                    bytes: Number(r.bytes || 0),
                    borrowerCount: Number(r.borrowerCount || 0)
                }));
                resolve(items);
            };
            req.onerror = () => resolve([]);
        }
        catch {
            resolve([]);
        }
    });
}
export async function loadIdbEncryptedSnapshot(id) {
    const idb = await openVaultIdb();
    if (!idb || !id)
        return null;
    return new Promise((resolve) => {
        try {
            const tx = idb.transaction(IDB_VAULT_STORE, "readonly");
            const req = tx.objectStore(IDB_VAULT_STORE).get(id);
            req.onsuccess = () => resolve(req.result?.envelopeJson ? String(req.result.envelopeJson) : null);
            req.onerror = () => resolve(null);
        }
        catch {
            resolve(null);
        }
    });
}
export function computeBackupDiffPreview(backupPayload, liveBorrowers = []) {
    const liveMap = new Map();
    (Array.isArray(liveBorrowers) ? liveBorrowers : []).forEach((b) => {
        if (b && b.id)
            liveMap.set(String(b.id), b);
    });
    const backupBorrowers = Array.isArray(backupPayload?.borrowers) ? backupPayload.borrowers : [];
    const added = [];
    const modified = [];
    let unchangedCount = 0;
    for (const b of backupBorrowers) {
        if (!b || !b.id)
            continue;
        const id = String(b.id);
        const name = String(b.name || id);
        const live = liveMap.get(id);
        if (!live) {
            added.push({
                id,
                name,
                kind: "added",
                summary: `नवीन खाते (मुद्दल ₹${Number(b.principal || 0)})`
            });
            continue;
        }
        const changes = [];
        if (Number(live.principal || 0) !== Number(b.principal || 0)) {
            changes.push(`मुद्दल ₹${Number(live.principal || 0)} → ₹${Number(b.principal || 0)}`);
        }
        if (Number(live.rate || 0) !== Number(b.rate || 0)) {
            changes.push(`दर ${Number(live.rate || 0)}% → ${Number(b.rate || 0)}%`);
        }
        if (String(live.accountStatus || "active") !== String(b.accountStatus || "active")) {
            changes.push(`स्थिती ${live.accountStatus || "active"} → ${b.accountStatus || "active"}`);
        }
        const livePayCount = Array.isArray(live.paymentHistory) ? live.paymentHistory.length : 0;
        const bakPayCount = Array.isArray(b.paymentHistory) ? b.paymentHistory.length : 0;
        if (livePayCount !== bakPayCount) {
            changes.push(`पावत्या ${livePayCount} → ${bakPayCount}`);
        }
        if (changes.length > 0) {
            modified.push({ id, name, kind: "modified", summary: changes.join(" • ") });
        }
        else {
            unchangedCount++;
        }
    }
    return { added, modified, unchangedCount, totalInBackup: backupBorrowers.length };
}
export async function restoreSingleBorrowerFromBackup(uid, backupPayload, borrowerId, email, confirmChanges) {
    const target = (Array.isArray(backupPayload?.borrowers) ? backupPayload.borrowers : [])
        .find((b) => b && String(b.id) === String(borrowerId));
    if (!target) {
        throw new Error("निवडलेले खाते या बॅकअप फाईलमध्ये सापडले नाही.");
    }
    const singlePayload = {
        ...backupPayload,
        borrowers: [target],
        udhaari: [],
        cashbook: [],
        documents: [],
        monthlyArchives: []
    };
    delete singlePayload.profile;
    delete singlePayload.appSettings;
    return restoreFromPayload(uid, singlePayload, email, confirmChanges);
}
export async function saveEmergencyLocalVault(passkey) {
    const payload = await currentExport();
    const res = await encryptBackupPayload(payload, passkey);
    const key = scopedKey(LOCAL_VAULT_KEY, payload.ownerUid);
    let savedLocal = false;
    try {
        localStorage.setItem(key, res.jsonString);
        await decryptBackupPayload(localStorage.getItem(key) || "", passkey);
        savedLocal = true;
    }
    catch {
        savedLocal = false;
    }
    const idbRes = await saveIdbEncryptedSnapshot(payload.ownerUid || auth.currentUser?.uid || "", passkey, "Emergency Local Vault").catch(() => null);
    if (!savedLocal && !idbRes?.savedToIdb) {
        throw new Error("स्थानिक स्टोरेज पूर्ण भरले आहे; कृपया Google Drive किंवा फाईल डाउनलोड वापरा.");
    }
    return { sha256: res.sha256, encoding: res.encoding, savedToIdb: Boolean(idbRes?.savedToIdb) };
}
function safeId(value) {
    if (typeof value !== "string" || !value || /[/]/.test(value) || value === "." || value === ".." || /^__.*__$/.test(value))
        throw new Error("बॅकअपमधील नोंदीचा ID अवैध आहे.");
    return value;
}
function stripId({ id: _id, ...fields }) { return fields; }
function restoreOperations(paths, payload, current, verifiedCheck = null) {
    const check = verifiedCheck || verifyBackupPayload(payload);
    if (!check.valid)
        throw new Error(check.errors[0]);
    const ops = [], seen = new Set();
    function add(ref, before, after, label, extraMeta = {}) {
        if (seen.has(ref.path))
            throw new Error("बॅकअपमध्ये दुबार ID आहे: " + label);
        seen.add(ref.path);
        if (stableJson(before) !== stableJson(after))
            ops.push({ ref, before, after, label, ...extraMeta });
    }
    function records(rawItems, cleanItems, live, collection, label, migrateBorrower = false) {
        const existing = new Map(live.map((v) => [v.id, v]));
        const sourceItems = cleanItems || rawItems || [];
        sourceItems.forEach((cleanRow, idx) => {
            const rawRow = rawItems?.[idx] || cleanRow;
            const id = safeId(cleanRow.id);
            const before = existing.has(id) ? stripId(existing.get(id)) : null;
            let after;
            if (!before) {
                after = stripId(cleanRow);
            }
            else {
                const cleanBody = stripId(cleanRow);
                const overlay = {};
                for (const k of Object.keys(stripId(rawRow))) {
                    overlay[k] = k in cleanBody ? cleanBody[k] : rawRow[k];
                }
                const merged = { ...before, ...overlay };
                if (migrateBorrower) {
                    for (const [period, lock] of Object.entries(before.v16InterestLocks || {})) {
                        if (lock?.waivers?.length && stableJson(lock) !== stableJson(merged.v16InterestLocks?.[period]))
                            throw new Error("व्याज माफी बदलणारा जुना बॅकअप स्वीकारता येत नाही.");
                    }
                    const migPatch = buildBorrowerMigrationPatch({ ...merged, id });
                    const nextSchema = merged.schemaVersion && Number(merged.schemaVersion) >= CURRENT_SCHEMA_VERSION
                        ? merged.schemaVersion : CURRENT_SCHEMA_VERSION;
                    after = { ...merged, ...migPatch, ...(nextSchema !== merged.schemaVersion ? { schemaVersion: nextSchema } : {}) };
                }
                else {
                    after = merged;
                }
            }
            add(collection.doc(id), before, after, label + " " + (cleanRow.name || id));
        });
    }
    records(payload.borrowers || [], check.cleanBorrowers, current.borrowers, paths.borrowers, "ग्राहक", true);
    records(payload.udhaari || [], check.cleanUdhaari, current.udhaari, paths.udhaari, "उधारी", false);
    for (const { borrowerId, doc } of payload.documents || []) {
        const owner = safeId(borrowerId);
        if (!current.borrowers.some((b) => b.id === owner) && !payload.borrowers?.some((b) => b.id === owner))
            throw new Error("कागदपत्राचा ग्राहक सापडला नाही.");
        records([doc], null, current.documents.filter((v) => v.borrowerId === owner).map((v) => v.doc), paths.borrowerDocs(owner), "कागदपत्र", false);
    }
    // Restore missing records only. Never replace a newer court ledger or an existing page.
    if (payload.courtCases != null || payload.courtDocuments != null) {
        if (!Array.isArray(payload.courtCases) || !Array.isArray(payload.courtDocuments))
            throw new Error("केस बॅकअप अपूर्ण आहे.");
        const cases = new Map();
        for (const row of payload.courtCases) {
            const id = safeId(row.id);
            if (cases.has(id))
                throw new Error("दुबार केस ID.");
            cases.set(id, row);
        }
        const pages = new Map();
        for (const { caseId, doc } of payload.courtDocuments) {
            const id = safeId(doc.id);
            if (!cases.has(caseId) || typeof doc.dataUrl !== "string" || !doc.dataUrl)
                throw new Error("अवैध केस पान.");
            const ids = pages.get(caseId) || new Set();
            if (ids.has(id))
                throw new Error("दुबार केस पान.");
            ids.add(id);
            pages.set(caseId, ids);
            const existing = current.courtDocuments?.find((x) => x.caseId === caseId && x.doc.id === id);
            if (existing && stableJson(existing.doc) !== stableJson(doc))
                throw new Error("केसचे पान बदलले आहे.");
            if (!existing)
                add(paths.root.collection("courtCases").doc(caseId).collection("docs").doc(id), null, stripId(doc), "केस पान " + id, { court: true });
        }
        for (const [id, row] of cases) {
            for (const file of row.caseFiles || []) {
                if (!Array.isArray(file.pageSubDocIds) || !file.pageSubDocIds.length || !/^[a-f0-9]{64}$/.test(file.sha256))
                    throw new Error("Incomplete PDF manifest");
            }
            for (const meta of [...(row.courtDocs || []), ...(row.caseFiles || [])]) {
                for (const key of [...(meta.pageSubDocIds || []), ...(meta.subDocId ? [meta.subDocId] : [])])
                    if (!pages.get(id)?.has(key))
                        throw new Error("केसचे पान बॅकअपमध्ये नाही.");
            }
            const live = current.courtCases?.find((x) => x.id === id);
            const content = ({ caseRevision: _revision, caseAuditId: _audit, ...rest }) => stableJson(rest);
            if (live && content(live) !== content(row))
                throw new Error("केस बदलली आहे. ओव्हरराइट केले नाही: " + id);
            if (!live)
                add(paths.root.collection("courtCases").doc(id), null, { ...row, caseRevision: 1, caseAuditId: crypto.randomUUID() }, "केस " + id, { court: true });
        }
    }
    for (const row of payload.statements || []) {
        const existing = current.statements.find((v) => v.id === row.id);
        if (existing?.closed && stableJson(existing) !== stableJson(row))
            throw new Error("बंद स्टेटमेंटवर दुसरी प्रत लिहिता येत नाही.");
    }
    records(payload.statements || [], null, current.statements, paths.monthlyArchives, "स्टेटमेंट", false);
    for (const colName of V4_COLLECTION_NAMES) {
        if (colName === "cashbookChunks" && payload.cashbookChunks != null) {
            if (!Array.isArray(payload.cashbookChunks)) {
                throw new Error("मासिक कॅशबुक यादी अवैध आहे.");
            }
            const chunks = current.cashbookChunks || [];
            for (const chunk of payload.cashbookChunks) {
                const ym = safeId(chunk?.id);
                if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(ym) || chunk.ym !== ym || !Array.isArray(chunk.entries)) {
                    throw new Error("मासिक कॅशबुक तपासा.");
                }
                const live = chunks.find((row) => row.id === ym);
                const before = live ? stripId(live) : null;
                const rows = [...(before?.entries || [])];
                const byId = new Map();
                const receipts = new Set();
                for (const row of rows) {
                    byId.set(safeId(row.id), row);
                    if (row.receiptKey) {
                        receipts.add(row.receiptKey);
                    }
                }
                const seenIds = new Set();
                for (const row of chunk.entries) {
                    const id = safeId(row?.id);
                    if (seenIds.has(id) || row.ym !== ym || String(row.date).slice(0, 7) !== ym || !["in", "out"].includes(row.type) || toPaise(row.amount) <= 0n) {
                        throw new Error("मासिक कॅशबुक नोंद अवैध आहे.");
                    }
                    seenIds.add(id);
                    if (byId.has(id)) {
                        if (stableJson(byId.get(id)) !== stableJson(row)) {
                            throw new Error("कॅशबुक नोंद बदलली आहे. रिस्टोर थांबवले.");
                        }
                        continue;
                    }
                    if (row.receiptKey && receipts.has(row.receiptKey)) {
                        throw new Error("दुबार कॅशबुक पावती.");
                    }
                    if (row.receiptKey) {
                        receipts.add(row.receiptKey);
                    }
                    rows.push(row);
                }
                if (rows.length > 5000 || new TextEncoder().encode(JSON.stringify(rows)).length > 950000) {
                    throw new Error("मासिक कॅशबुक मोठे आहे. रिस्टोर थांबवले.");
                }
                if (!live || rows.length !== live.entries.length) {
                    add(paths.root.collection(colName).doc(ym), before, { ym, entries: rows, updatedAt: chunk.updatedAt ?? 0 }, "cashbookChunks " + ym, { guardYms: [ym] });
                }
            }
            continue;
        }
        if (Array.isArray(payload[colName]) && payload[colName].length && paths.root?.collection) {
            records(payload[colName], null, Array.isArray(current[colName]) ? current[colName] : [], paths.root.collection(colName), colName, false);
        }
    }
    return ops;
}
async function prepareRestore(uid, payload, current) {
    if (payload.ownerUid && payload.ownerUid !== uid)
        throw new Error("हा बॅकअप दुसऱ्या खात्याचा आहे.");
    const check = verifyBackupPayload(payload);
    if (!check.valid)
        throw new Error(check.errors[0]);
    const paths = getUserPaths(uid);
    const ops = restoreOperations(paths, payload, current, check);
    async function addMeta(ref, patch, label) {
        const snap = await ref.get({ source: "server" });
        const before = snap.exists ? portable(snap.data()) : null;
        const after = { ...before, ...patch };
        if (stableJson(before) !== stableJson(after))
            ops.push({ ref, before, after, label });
    }
    if (Array.isArray(check.cleanCashbook)) {
        const liveMap = new Map();
        const combined = new Map();
        for (const row of current.cashbook) {
            const id = safeId(row?.id);
            if (liveMap.has(id))
                throw new Error("सध्याच्या कॅशबुकमध्ये दुबार ID आहे.");
            liveMap.set(id, row);
            combined.set(id, row);
        }
        const ids = new Set();
        const cashbookYms = new Set();
        for (const x of check.cleanCashbook) {
            const id = safeId(x.id);
            if (ids.has(id))
                throw new Error("कॅशबुकमध्ये दुबार ID आहे.");
            ids.add(id);
            const mergedEntry = { ...combined.get(id), ...x };
            if (stableJson(liveMap.get(id) || null) !== stableJson(mergedEntry)) {
                const entryYm = String(mergedEntry.ym || mergedEntry.date || "").slice(0, 7);
                if (/^\d{4}-(0[1-9]|1[0-2])$/.test(entryYm))
                    cashbookYms.add(entryYm);
            }
            combined.set(id, mergedEntry);
        }
        const ref = paths.cashbook;
        const snap = await ref.get({ source: "server" });
        const before = (snap.exists ? portable(snap.data()) : null);
        if (stableJson(before?.entries || []) !== stableJson(current.cashbook))
            throw new Error("कॅशबुक बदलले. पुन्हा तपासा.");
        const entries = [...combined.values()];
        if (stableJson(entries) !== stableJson(current.cashbook))
            ops.push({ ref, before, after: { ...before, entries }, label: "कॅशबुक", guardYms: [...cashbookYms] });
    }
    if (check.cleanSettings)
        await addMeta(paths.appSettings, check.cleanSettings, "सेटिंग्ज");
    if (payload.capitalLedger && paths.root?.collection) {
        await addMeta(paths.root.collection("meta").doc("capitalLedger"), payload.capitalLedger, "भांडवल खातेवही");
    }
    if (payload.cloudIntegrations && paths.root?.collection) {
        await addMeta(paths.root.collection("meta").doc("cloudIntegrations"), payload.cloudIntegrations, "क्लाउड सेटिंग्ज");
    }
    if (check.cleanProfile || payload.profile) {
        const p = { ...current.profile, ...(check.cleanProfile || payload.profile) };
        const { selfWaNumber: _sw, webhookUrl: _wh, ...bizProfile } = p;
        await addMeta(paths.root, {
            bizProfile,
            selfUpiId: p.upiId || "",
            selfWaNumber: p.selfWaNumber || "",
            webhookUrl: p.webhookUrl || ""
        }, "प्रोफाईल");
    }
    return ops;
}
export async function restoreFromPayload(uid, payload, email = "", confirmChanges = () => false) {
    requireAccount(uid);
    if (!navigator.onLine)
        throw new Error("रिस्टोरसाठी इंटरनेट आवश्यक आहे.");
    if (!payload || typeof payload !== "object")
        throw new Error("अवैध बॅकअप.");
    payload = { ...payload };
    await checkImageDigest(payload);
    const preliminary = verifyBackupPayload(payload);
    if (!preliminary.valid)
        throw new Error(preliminary.errors[0]);
    delete payload.checksum;
    for (const key of ["borrowers", "udhaari", "cashbook"]) {
        if (!Array.isArray(payload[key]))
            continue;
        payload[key] = await Promise.all(payload[key].map(async (row, i) => row && !row.id
            ? { ...row, id: "legacy_" + i + "_" + (await computeSha256Hex(stableJson(row))).slice(0, 24) } : row));
    }
    const current = await readAccountImage(uid);
    const ops = await prepareRestore(uid, payload, current);
    const result = { restoredBorrowers: 0, restoredUdhaari: 0, restoredCashbook: 0, restoredProfile: false };
    if (!ops.length)
        return result;
    if (!(await confirmChanges(ops.map((x) => x.label), payload)))
        throw new Error("रिस्टोर रद्द केला.");
    requireAccount(uid);
    const paths = getUserPaths(uid);
    const jobId = await computeSha256Hex(stableJson(payload));
    const recovery = paths.cloudBackups.doc("restore_" + jobId);
    let job = (await recovery.get({ source: "server" })).data();
    if (!job || job.completed) {
        const manifest = await saveGeneration(uid, { ...current, reason: "pre_restore", ts: Date.now() });
        const recoveryId = "pre_restore_" + crypto.randomUUID();
        await publishGeneration(paths.cloudBackups.doc(recoveryId), manifest);
        job = { ...manifest, recoveryId, completed: false };
        await recovery.set(job);
    }
    await paths.cloudBackups.doc("last_pre_restore").set(job);
    const serverManaged = await isServerManagedAccount(uid);
    const readBefore = (snap) => (snap.exists ? portable(snap.data()) : null);
    const stripVolatile = (obj) => {
        if (!obj || typeof obj !== "object")
            return obj;
        const copy = { ...obj };
        delete copy.touchedYms;
        return copy;
    };
    const txPaymentIdsFor = (rows) => {
        const map = {};
        (Array.isArray(rows) ? rows : []).forEach((p) => {
            const pid = p && (p.id || p.txId);
            if (pid)
                map[pid] = true;
        });
        return map;
    };
    const restoredCashIds = new Set();
    for (const op of ops) {
        if (op.label === "कॅशबुक" || op.label.startsWith("cashbookChunks ")) {
            const previous = new Map();
            for (const row of op.before?.entries || []) {
                previous.set(row.id, row);
            }
            for (const row of op.after.entries) {
                if (!previous.has(row.id) || stableJson(previous.get(row.id)) !== stableJson(row)) {
                    restoredCashIds.add(row.id);
                }
            }
            result.restoredCashbook = restoredCashIds.size;
        }
        if (op.court) {
            await db.runTransaction(async (tx) => {
                const snap = await tx.get(op.ref);
                requireAccount(uid);
                if (snap.exists) {
                    if (stableJson(portable(snap.data())) !== stableJson(op.after))
                        throw new Error("केस बदलली. पुन्हा तपासा.");
                    return;
                }
                tx.set(op.ref, unpack(op.after));
                writeAtomicAuditLog(tx, uid, "CASE_RESTORED", op.ref.id, email, op.after.caseAuditId);
            });
            continue;
        }
        if (serverManaged) {
            await restoreFinancialRow(uid, { path: op.ref.path, before: op.before, after: op.after, jobId });
            if (op.label.startsWith("ग्राहक "))
                result.restoredBorrowers++;
            if (op.label.startsWith("उधारी "))
                result.restoredUdhaari++;
            if (op.label === "प्रोफाईल")
                result.restoredProfile = true;
            continue;
        }
        const isBorrowerOp = op.label.startsWith("ग्राहक ");
        const isUdhaariOp = op.label.startsWith("उधारी ");
        const targetHist = isBorrowerOp && Array.isArray(op.after?.paymentHistory) ? op.after.paymentHistory : null;
        const targetUdPays = isUdhaariOp && Array.isArray(op.after?.payments) ? op.after.payments : null;
        const beforeHist = isBorrowerOp && Array.isArray(op.before?.paymentHistory) ? op.before.paymentHistory : [];
        const beforeUdPays = isUdhaariOp && Array.isArray(op.before?.payments) ? op.before.payments : [];
        const beforeHistIds = new Set(beforeHist.map((p) => p?.id || p?.txId).filter(Boolean));
        const beforeUdIds = new Set(beforeUdPays.map((p) => p?.id).filter(Boolean));
        const extraBorrowerPays = targetHist ? targetHist.filter((p) => p && (p.id || p.txId) && !beforeHistIds.has(p.id || p.txId)) : [];
        const extraUdPays = targetUdPays ? targetUdPays.filter((p) => p?.id && !beforeUdIds.has(p.id)) : [];
        const extraBIds = new Set(extraBorrowerPays.map((p) => p?.id || p?.txId).filter(Boolean));
        const extraUIds = new Set(extraUdPays.map((p) => p?.id).filter(Boolean));
        const filterPidMap = (pidObj, excludeSet) => {
            const out = {};
            if (!pidObj || typeof pidObj !== "object")
                return out;
            for (const [k, v] of Object.entries(pidObj)) {
                if (!excludeSet.has(k))
                    out[k] = v;
            }
            return out;
        };
        let baseAfter;
        const deferredBorrowerMaps = {};
        if (extraBorrowerPays.length) {
            const prevIds = op.before?.paymentIds ? op.before.paymentIds : filterPidMap(op.after?.paymentIds, extraBIds);
            const prevProcessed = Array.isArray(op.before?.processedTxIds)
                ? op.before.processedTxIds
                : (Array.isArray(op.after?.processedTxIds) ? op.after.processedTxIds.filter((id) => !extraBIds.has(id)) : []);
            baseAfter = { ...op.after, paymentHistory: beforeHist, paymentIds: prevIds, processedTxIds: prevProcessed };
            for (const mk of ["paidMonths", "partialPayments", "customCashPaid", "extraOut", "extraIn"]) {
                if (mk in op.after && stableJson(op.after[mk] ?? null) !== stableJson(op.before?.[mk] ?? null)) {
                    deferredBorrowerMaps[mk] = op.after[mk];
                    baseAfter[mk] = op.before?.[mk] ?? {};
                }
            }
        }
        else if (extraUdPays.length) {
            const prevIds = op.before?.paymentIds ? op.before.paymentIds : filterPidMap(op.after?.paymentIds, extraUIds);
            const prevPaid = Number(op.before?.paidAmount ?? (op.before?.status === "paid" ? op.before?.amount : 0) ?? 0);
            baseAfter = {
                ...op.after,
                payments: beforeUdPays,
                paymentIds: prevIds,
                paidAmount: prevPaid,
                status: op.before?.status || (prevPaid > 0 ? "partial" : "pending"),
                returnedDate: op.before?.returnedDate || "",
                returnedYm: op.before?.returnedYm || ""
            };
        }
        else {
            baseAfter = { ...op.after };
            if (isBorrowerOp && targetHist?.length) {
                baseAfter.paymentIds = { ...(op.before?.paymentIds || {}), ...txPaymentIdsFor(targetHist) };
            }
            if (isUdhaariOp && targetUdPays?.length) {
                baseAfter.paymentIds = { ...(op.before?.paymentIds || {}), ...txPaymentIdsFor(targetUdPays) };
            }
        }
        await db.runTransaction(async (tx) => {
            requireAccount(uid);
            const existing = readBefore(await tx.get(op.ref));
            if (existing && ![paths.root.path, paths.cashbook.path, paths.appSettings.path].includes(op.ref.path))
                delete existing.id;
            const existCmp = stripVolatile(existing);
            if (stableJson(existCmp) === stableJson(stripVolatile(op.after)) || stableJson(existCmp) === stableJson(stripVolatile(baseAfter)))
                return;
            if (stableJson(existCmp) !== stableJson(stripVolatile(op.before)))
                throw new Error("दरम्यान नोंद बदलली: " + op.label + ". पूर्वावलोकन पुन्हा तपासा.");
            let writePayload = stripVolatile(baseAfter);
            let guardList = Array.isArray(op.guardYms) ? [...op.guardYms] : [];
            if (isBorrowerOp && op.before) {
                if (!("originalPrincipal" in op.before))
                    delete writePayload.originalPrincipal;
                const touched = computeTouchedMonths(op.before, writePayload);
                const ledgerKeysChanged = [
                    "v16Terms", "receiptCorrections", "principal", "rate", "fixedMonthlyInterest",
                    "fixedInterest", "interestType", "ratePeriod", "startYm", "loanDate",
                    "accountStatus", "v16AdvanceWallet", "v18Compound", "extraPrincipals", "principalReductions"
                ].some((k) => k in writePayload && stableJson(writePayload[k] ?? null) !== stableJson(op.before[k] ?? null));
                if (touched.length || ledgerKeysChanged) {
                    const safeTouched = touched.length ? touched : [getIstCurrentYm()];
                    guardList = safeTouched;
                    writePayload = { ...writePayload, touchedYms: safeTouched };
                }
            }
            else if (isUdhaariOp && writePayload.isDeleted && writePayload.givenYm) {
                guardList = [writePayload.givenYm];
            }
            assertSafeFirestorePayload(writePayload);
            await guardMonths(tx, uid, guardList);
            tx.set(op.ref, unpack(writePayload), { mergeFields: Object.keys(writePayload) });
        });
        const appliedDeferredMonths = new Set();
        for (let idx = 0; idx < extraBorrowerPays.length; idx++) {
            const p = extraBorrowerPays[idx];
            const pid = p.id || p.txId;
            const pYm = String(p.ym || "").slice(0, 7);
            const payRef = paths.borrowerPaymentDoc(op.ref.id, pid);
            const isLast = idx === extraBorrowerPays.length - 1;
            await db.runTransaction(async (tx) => {
                requireAccount(uid);
                const [snap, paySnap] = await Promise.all([tx.get(op.ref), tx.get(payRef)]);
                const live = readBefore(snap) || {};
                if ((live.paymentHistory || []).some((x) => (x?.id || x?.txId) === pid))
                    return;
                const normalizedP = p.id ? p : { ...p, id: pid };
                const nextHist = [...(live.paymentHistory || []), normalizedP];
                const prevProc = Array.isArray(live.processedTxIds) ? live.processedTxIds : [];
                const nextProc = prevProc.includes(pid) ? prevProc : [...prevProc, pid].slice(-80);
                const upd = {
                    paymentHistory: nextHist,
                    [`paymentIds.${pid}`]: true,
                    processedTxIds: nextProc,
                    docVersion: Number(live.docVersion || 0) + 1
                };
                const touchedSet = new Set(pYm ? [pYm] : []);
                for (const [mk, mv] of Object.entries(deferredBorrowerMaps)) {
                    if (!mv || typeof mv !== "object")
                        continue;
                    if (pYm && Object.hasOwn(mv, pYm) && !appliedDeferredMonths.has(`${mk}:${pYm}`)) {
                        upd[`${mk}.${pYm}`] = mv[pYm];
                        appliedDeferredMonths.add(`${mk}:${pYm}`);
                    }
                    if (isLast) {
                        for (const [ymKey, ymVal] of Object.entries(mv)) {
                            if (!appliedDeferredMonths.has(`${mk}:${ymKey}`) && touchedSet.size < 5) {
                                upd[`${mk}.${ymKey}`] = ymVal;
                                touchedSet.add(ymKey);
                                appliedDeferredMonths.add(`${mk}:${ymKey}`);
                            }
                        }
                    }
                }
                const txTouched = [...touchedSet].filter(Boolean);
                if (txTouched.length)
                    upd.touchedYms = txTouched;
                assertSafeFirestorePayload(upd);
                await guardMonths(tx, uid, txTouched);
                tx.update(op.ref, unpack(upd));
                if (!paySnap.exists) {
                    tx.set(payRef, buildPaymentSubdoc(pid, {
                        ym: pYm || getIstCurrentYm(),
                        amount: Number(p.amount || 0),
                        mode: p.mode || "Cash",
                        type: p.type || "PAYMENT",
                        nowIso: typeof p.date === "string" ? p.date : new Date().toISOString()
                    }));
                }
            });
        }
        // Batch any remaining deferred months (beyond the per-transaction rule cap) across 4-month chunks
        // so NO historical months are ever silently dropped during multi-month borrower restore.
        const remainingByYm = new Map();
        for (const [mk, mv] of Object.entries(deferredBorrowerMaps)) {
            if (!mv || typeof mv !== "object")
                continue;
            for (const [ymKey, ymVal] of Object.entries(mv)) {
                if (appliedDeferredMonths.has(`${mk}:${ymKey}`))
                    continue;
                if (!remainingByYm.has(ymKey))
                    remainingByYm.set(ymKey, {});
                remainingByYm.get(ymKey)[`${mk}.${ymKey}`] = ymVal;
            }
        }
        const remainingYms = Array.from(remainingByYm.keys());
        for (let i = 0; i < remainingYms.length; i += 4) {
            const batchYms = remainingYms.slice(i, i + 4);
            await db.runTransaction(async (tx) => {
                requireAccount(uid);
                const snap = await tx.get(op.ref);
                const live = readBefore(snap) || {};
                const batchUpd = {
                    docVersion: Number(live.docVersion || 0) + 1
                };
                const batchGuardYms = [];
                for (const ymKey of batchYms) {
                    Object.assign(batchUpd, remainingByYm.get(ymKey));
                    if (/^\d{4}-(0[1-9]|1[0-2])$/.test(ymKey))
                        batchGuardYms.push(ymKey);
                }
                if (batchGuardYms.length)
                    batchUpd.touchedYms = batchGuardYms;
                assertSafeFirestorePayload(batchUpd);
                await guardMonths(tx, uid, batchGuardYms);
                tx.update(op.ref, unpack(batchUpd));
            });
        }
        for (let idx = 0; idx < extraUdPays.length; idx++) {
            const p = extraUdPays[idx];
            const pYm = String(p.ym || "").slice(0, 7);
            const isLast = idx === extraUdPays.length - 1;
            await db.runTransaction(async (tx) => {
                requireAccount(uid);
                const live = readBefore(await tx.get(op.ref)) || {};
                if ((live.payments || []).some((x) => x?.id === p.id))
                    return;
                const prevPaidP = toPaise(live.paidAmount ?? (live.status === "paid" ? live.amount : 0));
                const nextPaidP = prevPaidP + toPaise(p.amount || 0);
                const targetTotalP = toPaise(live.amount || 0);
                const nextPaid = paiseToRupees(nextPaidP);
                const nextStatus = nextPaidP >= targetTotalP ? "paid" : (nextPaidP > 0n ? "partial" : "pending");
                const upd = {
                    payments: [...(live.payments || []), p],
                    [`paymentIds.${p.id}`]: true,
                    paidAmount: nextPaid,
                    status: nextStatus,
                    ...(nextPaidP >= targetTotalP ? {
                        returnedYm: pYm || op.after.returnedYm || getIstCurrentYm(),
                        returnedDate: p.date || op.after.returnedDate || getIstTodayIso()
                    } : {}),
                    ...(isLast && op.after.returnedYm !== undefined ? { returnedYm: op.after.returnedYm, returnedDate: op.after.returnedDate || "" } : {}),
                    docVersion: Number(live.docVersion || 0) + 1,
                    ...(pYm ? { touchedYms: [pYm] } : {})
                };
                assertSafeFirestorePayload(upd);
                await guardMonths(tx, uid, pYm ? [pYm] : []);
                tx.update(op.ref, unpack(upd));
            });
        }
        if (op.label.startsWith("ग्राहक "))
            result.restoredBorrowers++;
        if (op.label.startsWith("उधारी "))
            result.restoredUdhaari++;
        if (op.label === "प्रोफाईल")
            result.restoredProfile = true;
    }
    await db.runTransaction(async (tx) => {
        tx.set(recovery, { completed: true }, { merge: true });
        writeAtomicAuditLog(tx, uid, "BACKUP_RESTORED", ops.length + " नोंदी • " + recovery.id, email);
    });
    return result;
}
export const restoreFinancialRow = protectedOperation("restoreFinancialRow", async (uid, { path, before, after, jobId }) => {
    requireAccount(uid);
    if (!/^[0-9a-f]{64}$/.test(jobId))
        throw new Error("अवैध रिस्टोर संदर्भ.");
    const paths = getUserPaths(uid);
    const parts = String(path).split("/");
    if (parts[0] !== "users" || parts[1] !== uid)
        throw new Error("अवैध खाते.");
    const [, , kind, id, nested, child] = parts;
    let ref;
    if (parts.length === 2)
        ref = paths.root;
    else if (parts.length === 4 && ["borrowers", "udhaari", "monthlyArchives"].includes(kind))
        ref = paths[kind].doc(safeId(id));
    else if (parts.length === 4 && V4_COLLECTION_NAMES.includes(kind))
        ref = paths.root.collection(kind).doc(safeId(id));
    else if (parts.length === 4 && kind === "meta" && ["appSettings", "cashbook"].includes(id))
        ref = paths[id];
    else if (parts.length === 4 && kind === "meta" && ["capitalLedger", "cloudIntegrations"].includes(id))
        ref = paths.root.collection("meta").doc(id);
    else if (parts.length === 6 && kind === "borrowers" && nested === "documents")
        ref = paths.borrowerDocs(safeId(id)).doc(safeId(child));
    else
        throw new Error("अवैध रिस्टोर विभाग.");
    if (!after || typeof after !== "object" || Array.isArray(after))
        throw new Error("अवैध रिस्टोर नोंद.");
    if ((kind === "borrowers" && parts.length === 4) || kind === "udhaari") {
        const check = verifyBackupPayload({ [kind]: [{ ...after, id }] });
        if (!check.valid)
            throw new Error(check.errors[0]);
    }
    const g = globalThis;
    if (g.__vyajServer && ["borrowers", "udhaari", "monthlyArchives"].includes(kind)) {
        const job = (await paths.cloudBackups.doc("restore_" + jobId).get()).data();
        if (!job || job.completed)
            throw new Error("रिस्टोर संदर्भ तपासा.");
        const image = await readChunks(paths, job);
        if (image.ownerUid !== uid)
            throw new Error("अवैध पूर्वप्रत.");
        const rows = nested === "documents" ? image.documents.filter((x) => x.borrowerId === id).map((x) => x.doc)
            : image[kind === "monthlyArchives" ? "statements" : kind];
        const original = rows.find((x) => x.id === (child || id));
        if (stableJson(original ? stripId(original) : null) !== stableJson(before))
            throw new Error("पूर्वप्रत आणि मूळ नोंद जुळत नाही.");
    }
    const restored = unpack(after);
    await db.runTransaction(async (tx) => {
        const job = (await tx.get(paths.cloudBackups.doc("restore_" + jobId))).data();
        if (!job || job.completed)
            throw new Error("सुरक्षित पूर्वप्रत उपलब्ध नाही.");
        if (g.__vyajServer) {
            const seal = (await tx.get(paths.root.collection("backupSeals").doc(safeId(job.chunkPrefix)))).data();
            if (!seal?.recovery || seal.manifest.sha256 !== job.sha256)
                throw new Error("पूर्वप्रत पडताळता आली नाही.");
        }
        const extraPayments = kind === "borrowers" && !nested ? (after.paymentHistory || []).filter((p) => (p?.id || p?.txId) && !(before?.paymentHistory || []).some((old) => (old?.id || old?.txId) === (p.id || p.txId))) : [];
        const paymentWrites = [];
        for (const p of extraPayments) {
            const pid = safeId(p.id || p.txId);
            const paymentRef = paths.borrowerPaymentDoc(id, pid);
            if (!(await tx.get(paymentRef)).exists) {
                paymentWrites.push([paymentRef, buildPaymentSubdoc(pid, {
                        ym: p.ym, amount: p.amount, mode: p.mode || "Cash", type: p.type || "PAYMENT", nowIso: p.date || new Date().toISOString()
                    })]);
            }
        }
        const history = kind === "udhaari" ? after.payments : (kind === "borrowers" && !nested ? after.paymentHistory : null);
        if (Array.isArray(history)) {
            restored.paymentIds = {
                ...before?.paymentIds, ...after.paymentIds,
                ...Object.fromEntries(history.filter((p) => p?.id || p?.txId).map((p) => [p.id || p.txId, true]))
            };
        }
        const snap = await tx.get(ref);
        const existing = (snap.exists ? portable(snap.data()) : null);
        if (existing && ![paths.root.path, paths.cashbook.path, paths.appSettings.path].includes(path))
            delete existing.id;
        if (stableJson(existing) === stableJson(after))
            return;
        if (stableJson(existing) !== stableJson(before))
            throw new Error("दरम्यान नोंद बदलली. पुन्हा तपासा.");
        if (kind === "monthlyArchives" && existing?.closed)
            throw new Error("बंद स्टेटमेंट बदलता येत नाही.");
        await guardMonths(tx, uid, []);
        tx.set(ref, restored, { mergeFields: Object.keys(restored) });
        for (const [paymentRef, record] of paymentWrites)
            tx.set(paymentRef, record);
    });
});
export async function loadRecovery(uid) {
    requireAccount(uid);
    const paths = getUserPaths(uid);
    const snap = await paths.cloudBackups.doc("last_pre_restore").get({ source: "server" });
    if (!snap.exists)
        throw new Error("पूर्वीची सुरक्षित प्रत सापडली नाही.");
    return readChunks(paths, snap.data());
}
export async function restoreFromEncryptedText(uid, raw, passkey, email, confirmChanges) {
    return restoreFromPayload(uid, await decryptBackupPayload(raw, passkey), email, confirmChanges);
}
export const saveMonthlyArchive = protectedOperation("saveMonthlyArchive", saveMonthlyArchiveLocal);
async function saveMonthlyArchiveLocal(uid, ym, userEmail = "") {
    const targetYm = ym || getIstCurrentYm();
    const report = navigator.onLine
        ? buildMonthReport(await readAccountImage(uid), targetYm)
        : getUnifiedMonthReport(targetYm);
    const paths = getUserPaths(uid);
    const snapshot = {
        ym: targetYm,
        archivedAt: new Date().toISOString(),
        summary: report.summary,
        udhaariSummary: {
            count: report.udhaari.rows.length,
            totalGiven: report.udhaari.totalGiven,
            totalReturned: report.udhaari.totalReturned,
            totalRemaining: report.udhaari.totalRemaining
        },
        records: report.rows.map(({ b, ledger }) => ({
            id: b.id,
            name: b.name || "",
            principal: ledger.principal,
            monthlyInterest: ledger.monthlyInterest,
            collectedInMonth: ledger.collectedInMonth,
            pastDue: ledger.pastDue,
            totalPayable: ledger.totalPayable,
            status: ledger.status
        }))
    };
    await db.runTransaction(async (tx) => {
        const ref = paths.monthlyArchives.doc(targetYm);
        const existing = (await tx.get(ref)).data();
        if (existing?.closed)
            throw new Error(`${targetYm} महिना आधीच बंद व लॉक आहे.`);
        await guardMonths(tx, uid, [targetYm]);
        tx.set(ref, snapshot);
        writeAtomicAuditLog(tx, uid, "MONTHLY_ARCHIVE", `${targetYm} Archive सेव्ह`, userEmail);
    });
}
