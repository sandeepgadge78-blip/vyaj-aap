// Vyaj Hishob Vahi v4.0.1 - Google Drive GIS OAuth 2.0 + Firebase Google Fallback + 3-Tier Encrypted Backup (src-ts/data/gdrive-backup.ts)
// Layer: data (reuses readAccountImage + encryptBackupPayload + SHA-256 verification; zero boot load)
import { auth } from "../core/firebase.js";
import { getOrCreateNonExtractableQueueKey } from "./offline-queue.js";
import { unsealZeroKnowledgeBackup, sealZeroKnowledgeBackup, uploadEncryptedBackupToGoogleDrive } from "./google-drive-vault.js";
import { readAccountImage, requireAccount, stableJson } from "./account-image.js";
import { encryptBackupPayload, decryptBackupPayload, computeSha256Hex } from "./backup-vault.js";
import { getIstTodayIso } from "../core/ledger-v16.js";
const DRIVE_API = "https://www.googleapis.com/drive/v3";
const DRIVE_UPLOAD = "https://www.googleapis.com/upload/drive/v3";
const GIS_SCRIPT_URL = "https://accounts.google.com/gsi/client";
const FOLDER_NAME = "Vyaj-Hishob-Encrypted-Backups";
const DRIVE_SCOPE = "https://www.googleapis.com/auth/drive.file";
let gisLoadPromise = null;
let tokenOwner = "";
let cachedToken = "";
let cachedTokenExp = 0;
export function getCachedDriveToken() {
    return tokenOwner === auth.currentUser?.uid && cachedToken && Date.now() < cachedTokenExp ? cachedToken : "";
}
export function clearCachedDriveToken() {
    cachedToken = "";
    cachedTokenExp = 0;
}
export function loadGoogleIdentityServices() {
    const g = globalThis.google;
    if (g?.accounts?.oauth2)
        return Promise.resolve(g);
    if (gisLoadPromise)
        return gisLoadPromise;
    gisLoadPromise = new Promise((resolve, reject) => {
        if (typeof document === "undefined") {
            reject(new Error("Browser DOM उपलब्ध नाही."));
            return;
        }
        const existing = document.querySelector(`script[src="${GIS_SCRIPT_URL}"]`);
        if (existing)
            existing.remove();
        const script = document.createElement("script");
        script.src = GIS_SCRIPT_URL;
        script.async = true;
        script.defer = true;
        const finishLoad = () => {
            const gg = globalThis.google;
            if (gg?.accounts?.oauth2) {
                resolve(gg);
            }
            else {
                gisLoadPromise = null;
                reject(new Error("Google Identity Services ऑब्जेक्ट लोड झाले नाही."));
            }
        };
        const timer = setTimeout(() => {
            gisLoadPromise = null;
            script.remove();
            reject(new Error("Google Identity Services लोड होण्यास खूप वेळ लागला. नेटवर्क किंवा AdBlocker तपासा."));
        }, 12000);
        script.onload = () => {
            clearTimeout(timer);
            finishLoad();
        };
        script.onerror = () => {
            clearTimeout(timer);
            gisLoadPromise = null;
            script.remove();
            reject(new Error("Google Identity Services स्क्रिप्ट लोड करण्यात अडचण (CSP किंवा AdBlocker तपासा)."));
        };
        document.head.appendChild(script);
    });
    return gisLoadPromise;
}
async function tryFirebaseGoogleDriveFallback() {
    const fb = globalThis.window?.firebase;
    const user = auth?.currentUser;
    if (!fb?.auth?.GoogleAuthProvider || !user)
        return "";
    const hasGoogle = Array.isArray(user.providerData)
        && user.providerData.some((p) => p?.providerId === "google.com");
    if (!hasGoogle || typeof user.reauthenticateWithPopup !== "function")
        return "";
    const provider = new fb.auth.GoogleAuthProvider();
    provider.addScope(DRIVE_SCOPE);
    provider.setCustomParameters({ prompt: "consent" });
    const res = await user.reauthenticateWithPopup(provider);
    const token = res?.credential?.accessToken || "";
    if (token) {
        if (auth.currentUser?.uid !== user.uid)
            throw new Error("खाते बदलले.");
        tokenOwner = user.uid;
        cachedToken = token;
        cachedTokenExp = Date.now() + 50 * 60 * 1000;
    }
    return token;
}
export async function requestGoogleDriveAccessToken(clientId, { prompt = "consent" } = {}) {
    const owner = auth.currentUser?.uid;
    const cleanId = String(clientId || "").trim();
    if (!cleanId) {
        throw new Error("Google Cloud OAuth 2.0 Client ID सेटिंगमध्ये सेव्ह करा.");
    }
    const existing = getCachedDriveToken();
    if (existing && prompt === "")
        return existing;
    let googleSdk = null;
    try {
        googleSdk = await loadGoogleIdentityServices();
    }
    catch (gisErr) {
        const fbToken = await tryFirebaseGoogleDriveFallback().catch(() => "");
        if (fbToken)
            return fbToken;
        throw gisErr;
    }
    return new Promise((resolve, reject) => {
        let settled = false;
        const timeoutId = setTimeout(() => {
            if (settled)
                return;
            settled = true;
            reject(new Error("Google Drive लॉगिन पॉपअपची वेळ संपली (Popup Blocked किंवा रद्द झाले)."));
        }, 90000);
        const finishErr = (msg) => {
            if (settled)
                return;
            settled = true;
            clearTimeout(timeoutId);
            reject(new Error(msg));
        };
        try {
            const tokenClient = googleSdk.accounts.oauth2.initTokenClient({
                client_id: cleanId,
                scope: DRIVE_SCOPE,
                callback: (resp) => {
                    if (settled)
                        return;
                    if (resp?.error) {
                        finishErr(`Google Drive OAuth त्रुटी: ${resp.error}`);
                        return;
                    }
                    if (!resp?.access_token) {
                        finishErr("Google Drive Access Token मिळाला नाही.");
                        return;
                    }
                    settled = true;
                    clearTimeout(timeoutId);
                    if (!owner || auth.currentUser?.uid !== owner) {
                        reject(new Error("खाते बदलले."));
                        return;
                    }
                    tokenOwner = owner;
                    cachedToken = resp.access_token;
                    cachedTokenExp = Date.now() + Math.max(60, Number(resp.expires_in || 3500) - 60) * 1000;
                    resolve(cachedToken);
                },
                error_callback: (err) => {
                    const reason = err?.type || err?.message || "popup_closed";
                    finishErr(`Google Drive लॉगिन रद्द/अयशस्वी (${reason}).`);
                }
            });
            tokenClient.requestAccessToken({ prompt });
        }
        catch (err) {
            if (!settled) {
                settled = true;
                clearTimeout(timeoutId);
                reject(err);
            }
        }
    });
}
async function driveFetch(url, accessToken, options = {}) {
    if (!accessToken)
        throw new Error("Google Drive Access Token आवश्यक आहे.");
    const res = await fetch(url, {
        signal: AbortSignal.timeout(45000), redirect: "error",
        ...options,
        headers: {
            Authorization: `Bearer ${accessToken}`,
            ...(options.headers || {})
        }
    });
    if (!res.ok) {
        const txt = await res.text().catch(() => "");
        throw new Error(`Google Drive त्रुटी (${res.status}): ${txt.slice(0, 160)}`);
    }
    return res;
}
export async function ensureBackupFolder(accessToken) {
    const q = encodeURIComponent(`name='${FOLDER_NAME}' and mimeType='application/vnd.google-apps.folder' and trashed=false`);
    const listRes = await driveFetch(`${DRIVE_API}/files?q=${q}&fields=files(id,name)&spaces=drive`, accessToken);
    const data = (await listRes.json());
    if (Array.isArray(data.files) && data.files.length > 0) {
        return data.files[0].id;
    }
    const createRes = await driveFetch(`${DRIVE_API}/files`, accessToken, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
            name: FOLDER_NAME,
            mimeType: "application/vnd.google-apps.folder"
        })
    });
    const created = (await createRes.json());
    return created.id;
}
export async function uploadEncryptedBackupToDrive({ uid, accessToken, passphrase, tier = "daily" }) {
    if (!passphrase || String(passphrase).trim().length < 6) {
        throw new Error("एन्क्रिप्शनसाठी किमान ६ अक्षरांचा पासवर्ड आवश्यक आहे.");
    }
    const cleanTier = ["daily", "weekly", "monthly"].includes(tier) ? tier : "daily";
    const image = await readAccountImage(uid);
    const encrypted = await encryptBackupPayload(image, passphrase);
    const sha256 = await computeSha256Hex(encrypted.jsonString);
    const folderId = await ensureBackupFolder(accessToken);
    const fileName = `vyaj-${cleanTier}-${getIstTodayIso()}.vyajbkp.json`;
    const metadata = {
        name: fileName,
        parents: [folderId],
        description: `Vyaj Hishob Vahi Encrypted Backup | tier=${cleanTier} | sha256=${sha256}`
    };
    const boundary = `vyaj_bkp_${Date.now()}`;
    const multipartBody = [
        `--${boundary}`,
        "Content-Type: application/json; charset=UTF-8",
        "",
        JSON.stringify(metadata),
        `--${boundary}`,
        "Content-Type: application/json",
        "",
        encrypted.jsonString,
        `--${boundary}--`
    ].join("\r\n");
    const uploadRes = await driveFetch(`${DRIVE_UPLOAD}/files?uploadType=multipart&fields=id,name,size,createdTime`, accessToken, {
        method: "POST",
        headers: { "Content-Type": `multipart/related; boundary=${boundary}` },
        body: multipartBody
    });
    const fileInfo = (await uploadRes.json());
    return { ...fileInfo, name: String(fileInfo.name || fileName), tier: cleanTier, sha256 };
}
export async function uploadBinaryReportToDrive({ accessToken, fileName, mimeType, bytes }) {
    const folderId = await ensureBackupFolder(accessToken);
    const metadata = { name: fileName, parents: [folderId] };
    const boundary = `vyaj_bin_${Date.now()}`;
    const enc = new TextEncoder();
    const part1 = enc.encode(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n`
        + `--${boundary}\r\nContent-Type: ${mimeType}\r\n\r\n`);
    const part3 = enc.encode(`\r\n--${boundary}--`);
    const body = new Uint8Array(part1.length + bytes.length + part3.length);
    body.set(part1, 0);
    body.set(bytes, part1.length);
    body.set(part3, part1.length + bytes.length);
    const res = await driveFetch(`${DRIVE_UPLOAD}/files?uploadType=multipart&fields=id,name,size,createdTime`, accessToken, {
        method: "POST",
        headers: { "Content-Type": `multipart/related; boundary=${boundary}` },
        body
    });
    return res.json();
}
export async function listDriveBackups(accessToken) {
    const folderIds = [await ensureBackupFolder(accessToken)];
    try {
        const legQ = encodeURIComponent("name='Vyaj-Hishob-Backups' and mimeType='application/vnd.google-apps.folder' and trashed=false");
        const legRes = await driveFetch(`${DRIVE_API}/files?q=${legQ}&fields=files(id)&spaces=drive`, accessToken);
        const legData = (await legRes.json());
        if (Array.isArray(legData.files)) {
            legData.files.forEach((f) => {
                if (f?.id && !folderIds.includes(f.id))
                    folderIds.push(f.id);
            });
        }
    }
    catch { /* ignore legacy folder lookup */ }
    const parentClause = folderIds.map((id) => `'${id}' in parents`).join(" or ");
    const q = encodeURIComponent(`(${parentClause}) and trashed=false`);
    const res = await driveFetch(`${DRIVE_API}/files?q=${q}&orderBy=createdTime desc&pageSize=30&fields=files(id,name,size,createdTime,description)`, accessToken);
    const data = (await res.json());
    return Array.isArray(data.files) ? data.files : [];
}
export async function downloadAndDecryptDriveBackup({ fileId, accessToken, passphrase }) {
    const res = await driveFetch(`${DRIVE_API}/files/${encodeURIComponent(fileId)}?alt=media`, accessToken);
    const rawJson = await res.text();
    return decryptBackupPayload(rawJson, passphrase);
}
const weeklyKey = (uid) => "vyaj_weekly_drive_v1:" + uid;
let weeklyBusy = false;
let notified = "";
export function weeklyDriveState(uid) {
    try {
        return uid ? JSON.parse(localStorage.getItem(weeklyKey(uid)) || "null") : null;
    }
    catch {
        return null;
    }
}
export function disableWeeklyDrive(uid) {
    localStorage.removeItem(weeklyKey(uid));
}
export async function weeklyDriveBackup(uid, setup) {
    const saved = weeklyDriveState(uid);
    if (!setup && (!saved || Date.now() - saved.checked < 7 * 86400000))
        return "idle";
    requireAccount(uid);
    if (weeklyBusy)
        throw new Error("Drive बॅकअप सुरू आहे.");
    const token = setup?.token || getCachedDriveToken();
    if (!token) {
        if (notified === uid)
            return "idle";
        notified = uid;
        return "connect";
    }
    weeklyBusy = true;
    try {
        const key = await getOrCreateNonExtractableQueueKey("weekly-drive:" + uid);
        if (!key)
            throw new Error("सुरक्षित डिव्हाइस स्टोरेज उपलब्ध नाही.");
        const encoder = new TextEncoder();
        const pass = setup?.pass || (saved && new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: new Uint8Array(saved.iv), additionalData: encoder.encode(uid) }, key, new Uint8Array(saved.wrapped))));
        if (!pass)
            throw new Error("पासकी आवश्यक आहे.");
        const image = await readAccountImage(uid);
        let fileId = saved?.fileId;
        let unchanged = false;
        if (fileId) {
            const path = "/files/" + encodeURIComponent(fileId);
            const download = () => driveFetch(DRIVE_API + path + "?alt=media", token, { cache: "no-store" });
            const previous = await download();
            const prior = await unsealZeroKnowledgeBackup(await previous.text(), pass);
            if (prior.ownerUid !== uid)
                throw new Error("Drive खात्याची पडताळणी अयशस्वी.");
            unchanged = stableJson(prior) === stableJson(image);
            if (!unchanged) {
                const { envelopeJson } = await sealZeroKnowledgeBackup(image, pass);
                requireAccount(uid);
                if (weeklyDriveState(uid)?.fileId !== fileId)
                    throw new Error("Drive सेटिंग बदलले.");
                const etag = previous.headers.get("etag");
                await driveFetch(DRIVE_UPLOAD + path + "?uploadType=media", token, {
                    method: "PATCH", body: envelopeJson, headers: { "Content-Type": "application/json", ...(etag ? { "If-Match": etag } : {}) }
                });
                if (await (await download()).text() !== envelopeJson)
                    throw new Error("Drive प्रत तपासता आली नाही.");
            }
        }
        else {
            if (!setup)
                throw new Error("Drive पुन्हा जोडा.");
            fileId = (await uploadEncryptedBackupToGoogleDrive({
                uid, passkey: pass, accessToken: token, payload: image, fileName: "vyaj-weekly.vyajenc"
            })).fileId;
        }
        const iv = crypto.getRandomValues(new Uint8Array(12));
        const wrapped = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: encoder.encode(uid) }, key, encoder.encode(pass));
        requireAccount(uid);
        if (saved && weeklyDriveState(uid)?.fileId !== saved.fileId)
            return "idle";
        localStorage.setItem(weeklyKey(uid), JSON.stringify({ fileId, checked: Date.now(), iv: Array.from(iv), wrapped: Array.from(new Uint8Array(wrapped)) }));
        notified = "";
        return unchanged ? "unchanged" : "uploaded";
    }
    finally {
        weeklyBusy = false;
    }
}
