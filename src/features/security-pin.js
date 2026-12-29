import { auth } from "../core/firebase.js";
import { getState, updateUi } from "../core/store.js";
import { getFeatureState, setFeatureOverride } from "../core/feature-flags.js";
import { saveBusinessProfile, saveAppSettings } from "../data/cashbook-repo.js";
import { restoreBorrower, permanentDeleteBorrower } from "../data/borrowers-repo.js";
import { esc, fmtDateShort, openModal, closeModal, openConfirmDialog, openPromptDialog, showToast } from "../ui/dom-utils.js";
const PIN_HASH_KEY = "vyaj_aap_pin_hash_v1";
const PIN_ENABLED_KEY = "vyaj_aap_pin_enabled_v1";
const PIN_FAILS_KEY = "vyaj_aap_pin_fails_v1";
const PIN_LOCK_UNTIL_KEY = "vyaj_aap_pin_lock_until_v1";
const BIO_ENABLED_KEY = "vyaj_aap_bio_enabled_v1";
const BIO_CRED_ID_KEY = "vyaj_aap_bio_cred_id_v1";
const SESSION_UNLOCKED_KEY = "vyaj_aap_pin_unlocked_session";
const MAX_PIN_ATTEMPTS = 5;
const PIN_LOCKOUT_MS = 30000;
const BIO_PUBKEY_KEY = "vyaj_aap_bio_pubkey_v1";
const PIN_PBKDF2_ITERATIONS = 200000;
let inactivityTimer = null;
let lastActiveTs = Date.now();
let watcherBound = false;
let activeOverlayMode = null;
function getSecurityUid() {
    return getState().user?.uid || auth?.currentUser?.uid || "local";
}
function secKey(baseKey) {
    const uid = getSecurityUid();
    return uid === "local" ? baseKey : `${baseKey}:${uid}`;
}
function getSecStorage(baseKey) {
    try {
        const sk = secKey(baseKey);
        const val = localStorage.getItem(sk);
        if (val !== null)
            return val;
        if (sk !== baseKey) {
            const legacyOwner = localStorage.getItem("vyaj_legacy_pin_owner");
            const uid = getSecurityUid();
            if (!legacyOwner || legacyOwner === uid) {
                const leg = localStorage.getItem(baseKey);
                if (leg !== null) {
                    try {
                        if (!legacyOwner && uid !== "local")
                            localStorage.setItem("vyaj_legacy_pin_owner", uid);
                        localStorage.setItem(sk, leg);
                    }
                    catch { }
                    return leg;
                }
            }
        }
    }
    catch { }
    return null;
}
function setSecStorage(baseKey, value) {
    try {
        localStorage.setItem(secKey(baseKey), value);
    }
    catch { }
}
function removeSecStorage(baseKey) {
    try {
        const sk = secKey(baseKey);
        localStorage.removeItem(sk);
        if (sk !== baseKey && localStorage.getItem("vyaj_legacy_pin_owner") === getSecurityUid()) {
            localStorage.removeItem(baseKey);
        }
    }
    catch { }
}
function bufToBase64Url(buf) {
    const bytes = new Uint8Array(buf);
    let bin = "";
    for (let i = 0; i < bytes.length; i++)
        bin += String.fromCharCode(bytes[i]);
    return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}
function base64UrlToBuf(str) {
    const pad = "=".repeat((4 - (str.length % 4)) % 4);
    const b64 = (str + pad).replace(/-/g, "+").replace(/_/g, "/");
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++)
        bytes[i] = bin.charCodeAt(i);
    return bytes.buffer;
}
function getValidRpId() {
    const host = window.location.hostname || "";
    if (!host || /^\d+\.\d+\.\d+\.\d+$/.test(host))
        return undefined;
    return host;
}
export async function isBiometricSupported() {
    try {
        if (!window.isSecureContext || !window.PublicKeyCredential || !navigator.credentials)
            return false;
        if (typeof PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable === "function") {
            return await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable();
        }
        return false;
    }
    catch {
        return false;
    }
}
export function isBiometricEnabled() {
    return isPinEnabled()
        && getSecStorage(BIO_ENABLED_KEY) === "true"
        && Boolean(getSecStorage(BIO_CRED_ID_KEY));
}
async function registerBiometricCredential() {
    if (!window.isSecureContext)
        throw new Error("फिंगरप्रिंट लॉकसाठी सुरक्षित HTTPS लिंक आवश्यक आहे.");
    const supported = await isBiometricSupported();
    if (!supported)
        throw new Error("या डिव्हाइस किंवा ब्राउझरवर Fingerprint सेन्सर उपलब्ध नाही.");
    const st = getState();
    const uid = st.user?.uid || "vyaj_local_user";
    const email = st.user?.email || "user@vyaj-hishob.app";
    const displayName = String(st.profile?.ownerName || st.profile?.bizName || "व्याज हिशोब वही");
    const challenge = new Uint8Array(32);
    crypto.getRandomValues(challenge);
    const rp = { name: "व्याज हिशोब वही" };
    const rpId = getValidRpId();
    if (rpId)
        rp.id = rpId;
    const cred = await navigator.credentials.create({
        publicKey: {
            challenge,
            rp,
            user: {
                id: new TextEncoder().encode(uid.slice(0, 64)),
                name: email,
                displayName
            },
            pubKeyCredParams: [
                { alg: -7, type: "public-key" },
                { alg: -257, type: "public-key" }
            ],
            authenticatorSelection: {
                authenticatorAttachment: "platform",
                userVerification: "required",
                residentKey: "discouraged"
            },
            timeout: 60000,
            attestation: "none"
        }
    });
    if (!cred || !cred.rawId)
        throw new Error("फिंगरप्रिंट नोंदणी पूर्ण झाली नाही.");
    setSecStorage(BIO_CRED_ID_KEY, bufToBase64Url(cred.rawId));
    try {
        const att = cred.response;
        const spki = typeof att?.getPublicKey === "function" ? att.getPublicKey() : null;
        const alg = typeof att?.getPublicKeyAlgorithm === "function" ? att.getPublicKeyAlgorithm() : -7;
        if (spki) {
            setSecStorage(BIO_PUBKEY_KEY, JSON.stringify({ alg, spki: bufToBase64Url(spki) }));
        }
        else {
            removeSecStorage(BIO_PUBKEY_KEY);
        }
    }
    catch { }
    setSecStorage(BIO_ENABLED_KEY, "true");
    return true;
}
function concatUint8Arrays(a, b) {
    const out = new Uint8Array(a.length + b.length);
    out.set(a, 0);
    out.set(b, a.length);
    return out;
}
function derToP1363(sigBytes, partLen = 32) {
    if (sigBytes.length === partLen * 2)
        return sigBytes;
    if (sigBytes[0] !== 0x30)
        return null;
    let idx = 2;
    if ((sigBytes[1] & 0x80) !== 0) {
        idx += sigBytes[1] & 0x7f;
    }
    if (sigBytes[idx] !== 0x02)
        return null;
    const rLen = sigBytes[idx + 1];
    const rStart = idx + 2;
    const r = sigBytes.slice(rStart, rStart + rLen);
    const sTag = rStart + rLen;
    if (sigBytes[sTag] !== 0x02)
        return null;
    const sLen = sigBytes[sTag + 1];
    const sStart = sTag + 2;
    const s = sigBytes.slice(sStart, sStart + sLen);
    const out = new Uint8Array(partLen * 2);
    const rTrim = r.length > partLen ? r.slice(r.length - partLen) : r;
    const sTrim = s.length > partLen ? s.slice(s.length - partLen) : s;
    out.set(rTrim, partLen - rTrim.length);
    out.set(sTrim, partLen * 2 - sTrim.length);
    return out;
}
async function verifyBiometricCredential() {
    const credIdStr = getSecStorage(BIO_CRED_ID_KEY);
    if (!credIdStr)
        throw new Error("फिंगरप्रिंट सेट केलेले नाही.");
    const challenge = new Uint8Array(32);
    crypto.getRandomValues(challenge);
    const publicKey = {
        challenge,
        allowCredentials: [{
                id: base64UrlToBuf(credIdStr),
                type: "public-key",
                transports: ["internal"]
            }],
        userVerification: "required",
        timeout: 60000
    };
    const rpId = getValidRpId();
    if (rpId)
        publicKey.rpId = rpId;
    const assertion = await navigator.credentials.get({ publicKey });
    if (!assertion || !assertion.rawId)
        return false;
    if (bufToBase64Url(assertion.rawId) !== credIdStr)
        return false;
    const resp = assertion.response;
    if (!resp?.clientDataJSON || !resp?.authenticatorData || !resp?.signature?.byteLength)
        return false;
    const clientData = JSON.parse(new TextDecoder().decode(resp.clientDataJSON));
    if (clientData.type !== "webauthn.get")
        return false;
    if (clientData.challenge !== bufToBase64Url(challenge.buffer))
        return false;
    if (clientData.origin && window.location?.origin && clientData.origin !== window.location.origin) {
        return false;
    }
    const pubKeyJson = getSecStorage(BIO_PUBKEY_KEY);
    if (pubKeyJson && window.crypto?.subtle) {
        try {
            const parsed = JSON.parse(pubKeyJson);
            if (parsed?.spki) {
                const clientHash = new Uint8Array(await crypto.subtle.digest("SHA-256", resp.clientDataJSON));
                const signedData = concatUint8Arrays(new Uint8Array(resp.authenticatorData), clientHash);
                const rawSig = new Uint8Array(resp.signature);
                if (parsed.alg === -257) {
                    const key = await crypto.subtle.importKey("spki", base64UrlToBuf(parsed.spki), { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
                    if (!(await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, rawSig, signedData))) {
                        return false;
                    }
                }
                else {
                    const key = await crypto.subtle.importKey("spki", base64UrlToBuf(parsed.spki), { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
                    const p1363 = derToP1363(rawSig, 32);
                    if (!p1363 || !(await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, p1363, signedData))) {
                        return false;
                    }
                }
            }
        }
        catch {
            return false;
        }
    }
    return true;
}
function constantTimeHexEqual(a, b) {
    if (a.length !== b.length)
        return false;
    let diff = 0;
    for (let i = 0; i < a.length; i++) {
        diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
    }
    return diff === 0;
}
async function legacyHashPin(pin) {
    if (!window.crypto?.subtle) {
        throw new Error("सुरक्षित क्रिप्टो इंजिन (WebCrypto) उपलब्ध नाही.");
    }
    const data = new TextEncoder().encode("vyaj_salt_v14_" + pin);
    const buf = await crypto.subtle.digest("SHA-256", data);
    return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("");
}
async function hashPin(pin) {
    if (!window.crypto?.subtle) {
        throw new Error("सुरक्षित क्रिप्टो इंजिन (WebCrypto) उपलब्ध नाही — HTTPS आवश्यक.");
    }
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const km = await crypto.subtle.importKey("raw", new TextEncoder().encode(`${getSecurityUid()}:${pin}`), "PBKDF2", false, ["deriveBits"]);
    const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", salt, iterations: PIN_PBKDF2_ITERATIONS, hash: "SHA-256" }, km, 256);
    const toHex = (arr) => Array.from(arr).map((b) => b.toString(16).padStart(2, "0")).join("");
    return `pbkdf2_v2:${toHex(salt)}:${toHex(new Uint8Array(bits))}`;
}
async function verifySavedPin(pin, savedHash) {
    if (!savedHash || !window.crypto?.subtle)
        return false;
    const raw = String(savedHash);
    if (raw.startsWith("pbkdf2_v2:") || raw.startsWith("pbkdf2_v1:")) {
        const [prefix, saltHex, hashHex] = raw.split(":");
        if (!saltHex || !hashHex)
            return false;
        const iterations = prefix === "pbkdf2_v2" ? PIN_PBKDF2_ITERATIONS : 100000;
        const salt = new Uint8Array((saltHex.match(/.{1,2}/g) || []).map((x) => parseInt(x, 16)));
        const km = await crypto.subtle.importKey("raw", new TextEncoder().encode(`${getSecurityUid()}:${pin}`), "PBKDF2", false, ["deriveBits"]);
        const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", salt, iterations, hash: "SHA-256" }, km, 256);
        const actualHex = Array.from(new Uint8Array(bits)).map((b) => b.toString(16).padStart(2, "0")).join("");
        return constantTimeHexEqual(actualHex, hashHex);
    }
    return constantTimeHexEqual(await legacyHashPin(pin), raw);
}
function getPinLockUntil() {
    return Number(getSecStorage(PIN_LOCK_UNTIL_KEY) || 0);
}
function getPinFailCount() {
    return Number(getSecStorage(PIN_FAILS_KEY) || 0);
}
function resetPinFailures() {
    try {
        removeSecStorage(PIN_FAILS_KEY);
        removeSecStorage(PIN_LOCK_UNTIL_KEY);
    }
    catch { }
}
export function isPinEnabled() {
    return getSecStorage(PIN_ENABLED_KEY) === "true" && Boolean(getSecStorage(PIN_HASH_KEY));
}
export function isUnlockedInSession() {
    return sessionStorage.getItem(secKey(SESSION_UNLOCKED_KEY)) === "true";
}
export function markSessionUnlocked() {
    sessionStorage.setItem(secKey(SESSION_UNLOCKED_KEY), "true");
    lastActiveTs = Date.now();
}
let activeOverlayCleanup = null;
export function dismissPinOverlay() {
    if (typeof activeOverlayCleanup === "function") {
        try {
            activeOverlayCleanup();
        }
        catch { }
    }
    else {
        document.getElementById("vyajPinOverlay")?.remove();
    }
}
export function showPinOverlay({ mode = "unlock", title = "", onVerified } = {}) {
    if (!isPinEnabled()) {
        onVerified?.();
        return;
    }
    const existingOverlay = document.getElementById("vyajPinOverlay");
    if (existingOverlay) {
        if (mode === "unlock" && activeOverlayMode === "confirm") {
            try {
                activeOverlayCleanup?.();
            }
            catch {
                existingOverlay.remove();
            }
        }
        else {
            return;
        }
    }
    activeOverlayMode = mode;
    if (mode === "unlock")
        sessionStorage.removeItem(secKey(SESSION_UNLOCKED_KEY));
    const bioReady = isBiometricEnabled();
    const headingTxt = title || (mode === "confirm" ? "सुरक्षा पडताळणी" : "व्याज हिशोब वही लॉक");
    let entered = "";
    let done = false;
    let bioBusy = false;
    let checkingPin = false;
    let lockInterval = null;
    const overlay = document.createElement("div");
    overlay.id = "vyajPinOverlay";
    overlay.style.cssText = "position:fixed; inset:0; z-index:9990; background:radial-gradient(circle at 50% 25%, #161c2e 0%, #06080d 80%); display:flex; flex-direction:column; align-items:center; justify-content:center; padding:20px; color:#f8fafc;";
    overlay.innerHTML = `
    <div style="font-size:2.2rem; margin-bottom:6px;">${bioReady ? "👆🔐" : "🔐"}</div>
    <h2 style="margin:0 0 6px; font-size:1.18rem; text-align:center;">${esc(headingTxt)}</h2>
    <div id="pinMsgTxt" style="font-size:0.8rem; color:#98a1b0; margin-bottom:14px; text-align:center; min-height:20px;">
      ${bioReady ? "फिंगरप्रिंट द्या किंवा ४-अंकी PIN टाका" : "४-अंकी सुरक्षा PIN टाका"}
    </div>

    ${bioReady ? `
      <button type="button" id="pinBioBtn" style="margin-bottom:16px; padding:11px 22px; border-radius:14px; background:linear-gradient(135deg, #0ea5e9, #2563eb); color:#fff; border:1px solid rgba(125,211,252,0.45); font-weight:800; font-size:0.9rem; display:flex; align-items:center; gap:8px; cursor:pointer; box-shadow:0 6px 20px rgba(37,99,235,0.35);">
        <span style="font-size:1.2rem;">👆</span>
        <span>${mode === "confirm" ? "फिंगरप्रिंटने पडताळणी करा" : "फिंगरप्रिंटने अनलॉक करा"}</span>
      </button>
    ` : ""}

    <div id="pinDots" style="display:flex; gap:12px; margin-bottom:16px;">
      ${[0, 1, 2, 3].map(() => `<span class="pdot" style="width:14px; height:14px; border-radius:50%; border:2px solid #7dd3fc;"></span>`).join("")}
    </div>
    <div id="pinKeypadGrid" style="display:grid; grid-template-columns:repeat(3, 68px); gap:10px;">
      ${[1, 2, 3, 4, 5, 6, 7, 8, 9, "C", 0, "⌫"].map((k) => `<button type="button" data-pk="${k}" style="height:54px; font-size:1.1rem; border-radius:14px; background:#1c2230; color:#fff; border:1px solid rgba(255,255,255,0.16); cursor:pointer;">${k}</button>`).join("")}
    </div>
    <div class="muted" style="font-size:0.68rem; margin-top:12px; opacity:0.75;">PC/लॅपटॉपवर कीबोर्डचे 0-9 अंक वापरता येतात</div>
    ${mode === "confirm"
        ? `<button type="button" id="pinCancelBtn" class="sm" style="margin-top:12px;">रद्द करा</button>`
        : `<button type="button" id="pinSignOutBtn" class="sm" style="margin-top:12px; color:#f07178; background:transparent; border:1px solid rgba(240,113,120,0.35);">खाते बदला / लॉगआउट (Sign Out)</button>`}
  `;
    document.body.appendChild(overlay);
    const msgEl = overlay.querySelector("#pinMsgTxt");
    const keypadBtns = Array.from(overlay.querySelectorAll("[data-pk]"));
    const defaultMsg = bioReady ? "फिंगरप्रिंट द्या किंवा ४-अंकी PIN टाका" : "४-अंकी सुरक्षा PIN टाका";
    const updateDots = () => {
        overlay.querySelectorAll(".pdot").forEach((el, i) => {
            el.style.background = i < entered.length ? "#7dd3fc" : "transparent";
        });
    };
    const setKeypadDisabled = (disabled) => {
        keypadBtns.forEach((b) => {
            b.disabled = disabled;
            b.style.opacity = disabled ? "0.4" : "1";
        });
    };
    const isLockedOutNow = () => Date.now() < getPinLockUntil();
    const syncLockoutUi = () => {
        const remMs = getPinLockUntil() - Date.now();
        if (remMs > 0) {
            const remSec = Math.ceil(remMs / 1000);
            setKeypadDisabled(true);
            if (msgEl) {
                msgEl.textContent = `⏳ जास्त चुकीचे प्रयत्न! कृपया ${remSec} सेकंद थांबा...`;
                msgEl.style.color = "#f07178";
            }
            if (!lockInterval) {
                lockInterval = setInterval(() => {
                    if (done) {
                        if (lockInterval)
                            clearInterval(lockInterval);
                        lockInterval = null;
                        return;
                    }
                    const leftMs = getPinLockUntil() - Date.now();
                    if (leftMs <= 0) {
                        if (lockInterval)
                            clearInterval(lockInterval);
                        lockInterval = null;
                        resetPinFailures();
                        setKeypadDisabled(false);
                        if (msgEl) {
                            msgEl.textContent = defaultMsg;
                            msgEl.style.color = "#98a1b0";
                        }
                    }
                    else if (msgEl) {
                        msgEl.textContent = `⏳ जास्त चुकीचे प्रयत्न! कृपया ${Math.ceil(leftMs / 1000)} सेकंद थांबा...`;
                        msgEl.style.color = "#f07178";
                    }
                }, 500);
            }
            return true;
        }
        setKeypadDisabled(false);
        return false;
    };
    const handleKeyDown = (ev) => {
        if (done)
            return;
        if (ev.key === "Escape") {
            ev.preventDefault();
            ev.stopPropagation();
            if (mode === "confirm") {
                const ms = Number(getState().settings?.autoLockMs || 300000);
                const expired = ms >= 15000 && Date.now() - lastActiveTs >= ms;
                cleanupAndClose();
                if (expired || !isUnlockedInSession())
                    showPinOverlay({ mode: "unlock" });
            }
            else {
                handlePinKey("C");
            }
            return;
        }
        if (ev.key === "Backspace") {
            ev.preventDefault();
            ev.stopPropagation();
            handlePinKey("⌫");
            return;
        }
        if (ev.key === "Delete") {
            ev.preventDefault();
            ev.stopPropagation();
            handlePinKey("C");
            return;
        }
        if (/^[0-9]$/.test(ev.key)) {
            ev.preventDefault();
            ev.stopPropagation();
            handlePinKey(ev.key);
        }
    };
    const cleanupAndClose = () => {
        if (done)
            return;
        done = true;
        activeOverlayMode = null;
        activeOverlayCleanup = null;
        if (lockInterval) {
            clearInterval(lockInterval);
            lockInterval = null;
        }
        window.removeEventListener("keydown", handleKeyDown, true);
        overlay.remove();
    };
    activeOverlayCleanup = cleanupAndClose;
    const completeUnlock = () => {
        if (done)
            return;
        resetPinFailures();
        markSessionUnlocked();
        cleanupAndClose();
        onVerified?.();
    };
    const handlePinKey = async (v) => {
        if (done || checkingPin || isLockedOutNow() || !v)
            return;
        if (v === "C") {
            entered = "";
            updateDots();
            return;
        }
        if (v === "⌫") {
            entered = entered.slice(0, -1);
            updateDots();
            return;
        }
        if (!/^\d$/.test(String(v)))
            return;
        if (entered.length < 4) {
            entered += String(v);
            updateDots();
        }
        if (entered.length === 4) {
            checkingPin = true;
            try {
                const saved = getSecStorage(PIN_HASH_KEY);
                if (await verifySavedPin(entered, saved)) {
                    if (saved && !String(saved).startsWith("pbkdf2_v2:")) {
                        try {
                            setSecStorage(PIN_HASH_KEY, await hashPin(entered));
                        }
                        catch { }
                    }
                    completeUnlock();
                    return;
                }
                const nextFails = getPinFailCount() + 1;
                setSecStorage(PIN_FAILS_KEY, String(nextFails));
                entered = "";
                updateDots();
                if (nextFails >= MAX_PIN_ATTEMPTS) {
                    setSecStorage(PIN_LOCK_UNTIL_KEY, String(Date.now() + PIN_LOCKOUT_MS));
                    syncLockoutUi();
                }
                else {
                    const leftTries = MAX_PIN_ATTEMPTS - nextFails;
                    if (msgEl) {
                        msgEl.textContent = `❌ चुकीचा PIN! (अजून ${leftTries} प्रयत्न शिल्लक)`;
                        msgEl.style.color = "#f07178";
                    }
                    setTimeout(() => {
                        if (!done && !isLockedOutNow() && msgEl) {
                            msgEl.textContent = defaultMsg;
                            msgEl.style.color = "#98a1b0";
                        }
                    }, 1200);
                }
            }
            finally {
                checkingPin = false;
            }
        }
    };
    window.addEventListener("keydown", handleKeyDown, true);
    const triggerBioUnlock = async (silent = false) => {
        if (!bioReady || bioBusy || done || !document.getElementById("vyajPinOverlay"))
            return;
        bioBusy = true;
        const bioBtn = overlay.querySelector("#pinBioBtn");
        if (bioBtn)
            bioBtn.style.opacity = "0.7";
        try {
            const ok = await verifyBiometricCredential();
            if (ok && !done && document.getElementById("vyajPinOverlay")) {
                completeUnlock();
            }
        }
        catch (err) {
            if (!silent && !done && !isLockedOutNow() && msgEl) {
                msgEl.textContent = err?.name === "NotAllowedError"
                    ? "फिंगरप्रिंट रद्द झाले — पुन्हा टॅप करा किंवा ४-अंकी PIN टाका."
                    : "फिंगरप्रिंट चालले नाही — कृपया ४-अंकी PIN टाका.";
                msgEl.style.color = "#e5a952";
                setTimeout(() => {
                    if (!done && !isLockedOutNow() && msgEl) {
                        msgEl.textContent = defaultMsg;
                        msgEl.style.color = "#98a1b0";
                    }
                }, 2200);
            }
        }
        finally {
            bioBusy = false;
            if (bioBtn)
                bioBtn.style.opacity = "1";
        }
    };
    overlay.querySelector("#pinCancelBtn")?.addEventListener("click", () => {
        const ms = Number(getState().settings?.autoLockMs || 300000);
        const expired = ms >= 15000 && Date.now() - lastActiveTs >= ms;
        cleanupAndClose();
        if (expired || !isUnlockedInSession()) {
            showPinOverlay({ mode: "unlock" });
        }
    });
    overlay.querySelector("#pinSignOutBtn")?.addEventListener("click", async () => {
        const uid = getSecurityUid();
        cleanupAndClose();
        try {
            sessionStorage.removeItem(secKey(SESSION_UNLOCKED_KEY));
        }
        catch { }
        if (uid && uid !== "local") {
            const { removeFcmTokenOnSignOut } = await import("./reminders-fcm.js");
            await removeFcmTokenOnSignOut(uid);
        }
        try {
            await auth.signOut();
        }
        catch { }
        showToast("🔒 खाते लॉगआउट झाले.", "ok");
    });
    overlay.querySelector("#pinBioBtn")?.addEventListener("click", () => triggerBioUnlock(false));
    keypadBtns.forEach((btn) => {
        btn.addEventListener("click", () => handlePinKey(btn.getAttribute("data-pk")));
    });
    syncLockoutUi();
    if (bioReady && document.visibilityState === "visible") {
        setTimeout(() => triggerBioUnlock(true), 280);
    }
}
export function resetAutoLockTimer() {
    if (!document.getElementById("vyajPinOverlay") && isUnlockedInSession()) {
        lastActiveTs = Date.now();
    }
    if (inactivityTimer)
        clearTimeout(inactivityTimer);
    const ms = Number(getState().settings?.autoLockMs || 300000);
    if (ms < 15000 || !getState().user)
        return;
    inactivityTimer = setTimeout(() => {
        if (isPinEnabled())
            showPinOverlay({ mode: "unlock" });
    }, ms);
}
export function initSecurityWatcher() {
    if (watcherBound)
        return;
    watcherBound = true;
    let lastActivityReset = 0;
    const onUserActivity = () => {
        const now = Date.now();
        if (now - lastActivityReset < 2000)
            return;
        lastActivityReset = now;
        resetAutoLockTimer();
    };
    ["click", "touchstart", "keydown", "scroll"].forEach((evt) => {
        window.addEventListener(evt, onUserActivity, { passive: true });
    });
    document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "visible") {
            const ms = Number(getState().settings?.autoLockMs || 300000);
            if (ms >= 15000 && getState().user && isPinEnabled() && (Date.now() - lastActiveTs >= ms)) {
                showPinOverlay({ mode: "unlock" });
            }
        }
    });
}
export async function secureSignOut() {
    const doLogout = async () => {
        const uid = getSecurityUid();
        sessionStorage.removeItem(secKey(SESSION_UNLOCKED_KEY));
        if (uid && uid !== "local") {
            const { removeFcmTokenOnSignOut } = await import("./reminders-fcm.js");
            await removeFcmTokenOnSignOut(uid);
        }
        try {
            await auth.signOut();
        }
        catch { }
        showToast("🔒 सुरक्षित लॉगआउट झाले.", "ok");
    };
    if (isPinEnabled()) {
        showPinOverlay({ mode: "confirm", title: "लॉगआउटसाठी सुरक्षा पडताळणी", onVerified: doLogout });
    }
    else if (await openConfirmDialog({ title: "सुरक्षित लॉगआउट", message: "तुम्हाला अ‍ॅपमधून लॉगआउट करायचे आहे का?", confirmText: "लॉगआउट करा", danger: true })) {
        await doLogout();
    }
}
export function openProfileModal() {
    const p = getState().profile || {};
    const uidCur = getState().user?.uid || "";
    const logoKey = uidCur ? "hishob_biz_logo:" + uidCur : "";
    let curLogo = "";
    try {
        curLogo = logoKey ? (localStorage.getItem(logoKey) || "") : "";
    }
    catch { }
    openModal("profileModal", `
    <div class="modal-head">
      <h3>👤 बिझनेस प्रोफाईल (Auto-Branding)</h3>
      <button type="button" class="sm" id="prCloseBtn">✕ बंद</button>
    </div>
    <p class="muted" style="margin-top:0;">इथे सेव्ह केलेली माहिती तुमच्या PDF अहवाल, पावती, वचनचिट्ठी आणि डिजिटल बिझनेस कार्डवर आपोआप येईल.</p>
    <div style="display:flex; flex-direction:column; gap:8px; max-height:66vh; overflow-y:auto; padding-right:2px;">
      <div class="field"><label>व्यवसायाचे / फर्मचे नाव</label><input type="text" id="prBiz" value="${esc(p.bizName || "")}" placeholder="उदा. श्री गणेश फायनान्स" /></div>
      <div class="field"><label>तुमचे पूर्ण नाव</label><input type="text" id="prOwner" value="${esc(p.ownerName || "")}" /></div>
      <div class="grid-2" style="gap:8px;">
        <div class="field"><label>मोबाईल नंबर</label><input type="tel" id="prMob" value="${esc(p.mobile || "")}" /></div>
        <div class="field"><label>WhatsApp (91XXXXXXXXXX)</label><input type="tel" id="prWa" value="${esc(p.selfWaNumber || "")}" /></div>
      </div>
      <div class="field"><label>तुमचा UPI ID (QR साठी)</label><input type="text" id="prUpi" value="${esc(p.upiId || "")}" placeholder="name@okaxis" /></div>
      <details style="border:1px solid var(--border); border-radius:10px; padding:8px; background:var(--meta-bg);">
        <summary style="cursor:pointer; font-weight:800; font-size:0.8rem; color:var(--accent);">🪪 बिझनेस कार्ड व बँक तपशील (ऐच्छिक)</summary>
        <div style="display:flex; flex-direction:column; gap:8px; margin-top:8px;">
          <div class="field"><label>टॅगलाइन / कामाचे वर्णन</label><input type="text" id="prTag" value="${esc(p.tagline || "")}" placeholder="उदा. विश्वासार्ह आर्थिक व्यवहार व हिशोब सेवा" /></div>
          <div class="grid-2" style="gap:8px;">
            <div class="field"><label>परवाना / शॉप अ‍ॅक्ट क्र.</label><input type="text" id="prLic" value="${esc(p.licenseNo || "")}" placeholder="उदा. RBE-1897" /></div>
            <div class="field"><label>ऑफिस वेळ</label><input type="text" id="prHours" value="${esc(p.officeHours || "")}" placeholder="स. १० ते सायं. ७" /></div>
          </div>
          <div class="field"><label>ईमेल</label><input type="email" id="prEmail" value="${esc(p.email || "")}" placeholder="name@gmail.com" /></div>
          <div class="field"><label>ऑफिस पत्ता</label><input type="text" id="prAddr" value="${esc(p.address || "")}" placeholder="पूर्ण पत्ता व शहर" /></div>
          <div class="field"><label>बँकेचे नाव</label><input type="text" id="prBank" value="${esc(p.bankName || "")}" placeholder="उदा. State Bank of India" /></div>
          <div class="grid-2" style="gap:8px;">
            <div class="field"><label>खाते क्रमांक (A/C No.)</label><input type="text" id="prAcc" value="${esc(p.bankAccount || "")}" /></div>
            <div class="field"><label>IFSC कोड</label><input type="text" id="prIfsc" value="${esc(p.bankIfsc || "")}" placeholder="SBIN0001234" /></div>
          </div>
          <div class="field">
            <label>🖼️ कंपनी लोगो (कार्डसाठी — फोनवर सुरक्षित)</label>
            <div style="display:flex; align-items:center; gap:8px; margin-bottom:4px;">
              <span id="prLogoStatus" class="muted" style="font-size:0.74rem;">${curLogo ? "✅ लोगो सेव्ह आहे" : "लोगो अपलोड केलेला नाही"}</span>
              ${curLogo ? `<button type="button" class="sm" id="prClearLogoBtn" style="padding:3px 7px;">🗑️ काढा</button>` : ""}
            </div>
            <input type="file" id="prLogoFile" accept="image/*" />
          </div>
        </div>
      </details>
    </div>
    <div style="display:flex; gap:6px; margin-top:10px;">
      <button type="button" class="success" id="prSaveBtn" style="flex:1.4;">✅ प्रोफाईल सेव्ह करा</button>
      <button type="button" class="primary" id="prCardBtn" style="flex:0.8;">📲 कार्ड</button>
    </div>
  `, {
        maxWidth: "510px",
        onAfterRender: (card) => {
            if (!card)
                return;
            const readDraft = () => ({
                bizName: card.querySelector("#prBiz")?.value.trim() || "",
                ownerName: card.querySelector("#prOwner")?.value.trim() || "",
                mobile: card.querySelector("#prMob")?.value.trim() || "",
                upiId: card.querySelector("#prUpi")?.value.trim() || "",
                selfWaNumber: card.querySelector("#prWa")?.value.trim() || "",
                tagline: card.querySelector("#prTag")?.value.trim() || "",
                licenseNo: card.querySelector("#prLic")?.value.trim() || "",
                officeHours: card.querySelector("#prHours")?.value.trim() || "",
                email: card.querySelector("#prEmail")?.value.trim() || "",
                address: card.querySelector("#prAddr")?.value.trim() || "",
                bankName: card.querySelector("#prBank")?.value.trim() || "",
                bankAccount: card.querySelector("#prAcc")?.value.trim() || "",
                bankIfsc: card.querySelector("#prIfsc")?.value.trim().toUpperCase() || ""
            });
            card.querySelector("#prCloseBtn")?.addEventListener("click", () => closeModal("profileModal"));
            card.querySelector("#prClearLogoBtn")?.addEventListener("click", () => {
                try {
                    if (logoKey)
                        localStorage.removeItem(logoKey);
                }
                catch { }
                const stEl = card.querySelector("#prLogoStatus");
                if (stEl)
                    stEl.textContent = "लोगो काढला";
                showToast("🗑️ लोगो काढला.", "ok");
            });
            card.querySelector("#prLogoFile")?.addEventListener("change", (ev) => {
                const f = ev.target?.files?.[0];
                if (!f || !logoKey)
                    return;
                const r = new FileReader();
                r.onload = () => {
                    const img = new Image();
                    img.onload = () => {
                        const sc = Math.min(1, 320 / Math.max(img.width, img.height, 1));
                        const c = document.createElement("canvas");
                        c.width = Math.max(1, Math.round(img.width * sc));
                        c.height = Math.max(1, Math.round(img.height * sc));
                        const ctx = c.getContext("2d");
                        if (ctx) {
                            ctx.drawImage(img, 0, 0, c.width, c.height);
                            try {
                                localStorage.setItem(logoKey, c.toDataURL("image/jpeg", 0.82));
                                const stEl = card.querySelector("#prLogoStatus");
                                if (stEl)
                                    stEl.textContent = "✅ लोगो अपलोड झाला";
                                showToast("✅ लोगो सेव्ह झाला!", "ok");
                            }
                            catch {
                                showToast("लोगो सेव्ह करता आला नाही.", "err");
                            }
                        }
                    };
                    img.src = String(r.result || "");
                };
                r.readAsDataURL(f);
            });
            card.querySelector("#prCardBtn")?.addEventListener("click", () => {
                const draft = readDraft();
                void import("./biz-card-studio.js").then((m) => m.openBizCardStudioModal(draft)).catch(() => {
                    showToast("कार्ड स्टुडिओ उघडता आला नाही.", "err");
                });
            });
            card.querySelector("#prSaveBtn")?.addEventListener("click", async (ev) => {
                const btn = ev.currentTarget;
                if (btn?.disabled)
                    return;
                const uid = getState().user?.uid;
                if (!uid)
                    return;
                btn.disabled = true;
                try {
                    await saveBusinessProfile(uid, readDraft());
                    closeModal("profileModal");
                    showToast("✅ बिझनेस प्रोफाईल सेव्ह झाले!", "ok");
                }
                catch (err) {
                    btn.disabled = false;
                    showToast("❌ " + (err?.message || "एरर आला"), "err");
                }
            });
        }
    });
}
export function openSettingsModal() {
    const renderInner = () => {
        const st = getState();
        const s = st.settings || {};
        const curLockMs = Number(s.autoLockMs || 300000);
        const pinOn = isPinEnabled();
        const bioOn = isBiometricEnabled();
        const flags = getFeatureState().features;
        openModal("settingsModal", `
      <div class="modal-head">
        <h3>⚙️ अ‍ॅप सेटिंग्ज व सुरक्षा</h3>
        <button type="button" class="sm" id="stCloseBtn">✕ बंद</button>
      </div>

      <div class="meta-box" style="margin-bottom:9px;">
        <div class="grid-2" style="gap:7px;">
          <div class="field">
            <label>⏱️ Auto-Lock टाईमर</label>
            <select id="stLockMs">
              <option value="30000" ${curLockMs === 30000 ? "selected" : ""}>३० सेकंद</option>
              <option value="60000" ${curLockMs === 60000 ? "selected" : ""}>१ मिनिट</option>
              <option value="120000" ${curLockMs === 120000 ? "selected" : ""}>२ मिनिटे</option>
              <option value="300000" ${curLockMs === 300000 ? "selected" : ""}>५ मिनिटे</option>
              <option value="600000" ${curLockMs === 600000 ? "selected" : ""}>१० मिनिटे</option>
              <option value="900000" ${curLockMs === 900000 ? "selected" : ""}>१५ मिनिटे</option>
            </select>
          </div>
          <div class="field">
            <label>📊 Default मासिक दर (%)</label>
            <input type="number" step="0.1" id="stDefRate" value="${esc(s.defaultRate ?? 2)}" />
          </div>
        </div>
        <label class="row" style="gap:8px; margin-top:8px; font-size:0.74rem; cursor:pointer;">
          <input type="checkbox" id="stAutoCb" ${s.autoCashbookLink ? "checked" : ""} />
          <span>📒 वसुली झाल्यावर रोजच्या कॅशबुकमध्ये आपोआप जमा नोंदवा</span>
        </label>
        <button type="button" class="primary sm" style="width:100%; margin-top:8px;" id="stSaveBtn">💾 सेटिंग्ज सेव्ह करा</button>
      </div>

      <!-- ४-अंकी अ‍ॅप PIN लॉक (जुना PIN पडताळणी + ५ चुकीच्या प्रयत्नांवर Lockout) -->
      <div class="meta-box" style="margin-bottom:9px;">
        <div class="row-between" style="margin-bottom:6px;">
          <strong>🔐 ४-अंकी अ‍ॅप PIN लॉक</strong>
          <span class="badge ${pinOn ? "paid" : ""}">${pinOn ? "चालू (ON)" : "बंद (OFF)"}</span>
        </div>
        <div class="muted" style="font-size:0.68rem; margin-bottom:6px;">
          ${pinOn ? "PIN बदलताना किंवा बंद करताना जुन्या PIN / फिंगरप्रिंटची पडताळणी आवश्यक राहील." : "५ चुकीच्या प्रयत्नांनंतर ३० सेकंद सुरक्षा Lockout सक्रिय राहील."}
        </div>
        <div class="row" style="gap:6px;">
          <input type="password" inputmode="numeric" maxlength="4" id="stPinInp" placeholder="${pinOn ? "नवीन ४-अंकी PIN" : "४-अंकी PIN टाका"}" style="flex:1;" />
          <button type="button" class="success sm" id="stPinSaveBtn">${pinOn ? "बदला" : "सेव्ह"}</button>
          ${pinOn ? `<button type="button" class="warn sm" id="stPinLockNowBtn">🔒 लॉक</button><button type="button" class="danger sm" id="stPinOffBtn">बंद</button>` : ""}
        </div>
      </div>

      <!-- फिंगरप्रिंट लॉक (Biometric Unlock) -->
      <div class="meta-box" style="margin-bottom:9px; border-left:3px solid ${bioOn ? "var(--accent-2)" : "var(--accent)"};">
        <div class="row-between" style="margin-bottom:6px;">
          <strong>👆 फिंगरप्रिंट लॉक (Biometric)</strong>
          <span class="badge ${bioOn ? "paid" : ""}">${bioOn ? "चालू (ON)" : "बंद (OFF)"}</span>
        </div>
        <div id="stBioSubTxt" class="muted" style="font-size:0.71rem; margin-bottom:7px;">
          ${!pinOn
            ? "फिंगरप्रिंट चालू करण्यासाठी आधी वरती ४-अंकी Backup PIN सेव्ह करा."
            : bioOn
                ? "या डिव्हाइसवर फोनच्या फिंगरप्रिंटने अ‍ॅप अनलॉक होईल (Backup: ४-अंकी PIN)."
                : "फोनच्या फिंगरप्रिंट सेन्सरने झटपट अ‍ॅप अनलॉक करण्यासाठी खालील बटण दाबा."}
        </div>
        <div class="row" style="gap:6px;">
          ${bioOn
            ? `<button type="button" class="primary sm" style="flex:1;" id="stBioTestBtn">🧪 फिंगरप्रिंट तपासा</button>
               <button type="button" class="danger sm" id="stBioOffBtn">बंद करा</button>`
            : `<button type="button" class="success sm" id="stBioOnBtn" ${pinOn ? `style="width:100%;"` : `disabled style="opacity:0.5; width:100%;"`}>👆 फिंगरप्रिंट लॉक चालू करा</button>`}
        </div>
      </div>

      <div class="meta-box" style="margin-bottom:9px;">
        <strong style="font-size:0.78rem; display:block; margin-bottom:6px;">🎛️ Adaptive Feature Flags (गरजेनुसार ON/OFF)</strong>
        <div class="grid-2" style="gap:5px; font-size:0.75rem;">
          ${[
            ["bankingV16Controls", "🏦 बँकिंग V16 कंट्रोल्स"],
            ["systemGuardian", "🛡️ System Guardian"],
            ["timeMachine", "⏳ Time Machine"],
            ["cashbook", "📒 रोजचा कॅशबुक"]
        ].map(([k, lbl]) => `
            <label class="row-between" style="background:var(--card); padding:6px 8px; border-radius:8px; border:1px solid var(--border);">
              <span>${lbl}</span>
              <input type="checkbox" data-flag-key="${k}" ${flags[k] ? "checked" : ""} />
            </label>
          `).join("")}
        </div>
      </div>

      <div class="row" style="gap:6px; margin-bottom:8px;">
        <button type="button" class="sm" style="flex:1;" id="stThemeBtn">${st.ui.theme === "light" ? "🌙 Dark Mode" : "☀️ Light Mode"}</button>
        <button type="button" class="sm" style="flex:1;" id="stHideBtn">${st.ui.hideAmounts ? "👁️ रकमा दाखवा" : "🙈 रकमा लपवा"}</button>
      </div>
      <div class="row" style="gap:6px; margin-bottom:9px;">
        <button type="button" class="primary sm" style="flex:1;" id="stCacheBtn">🧹 Safe Cache Clean</button>
        <button type="button" class="warn sm" style="flex:1;" id="stResetPassBtn">🔑 Password Reset</button>
      </div>
      <div class="meta-box" style="border-left:3px solid var(--danger);">
        <div style="font-size:0.75rem; font-weight:800; margin-bottom:4px;">⚖️ गोपनीयता, कायदेशीर माहिती व खाते हटवा</div>
        <div class="muted" style="font-size:0.68rem; margin-bottom:7px;">
          DPDP Act 2023 व Play Store नियमांनुसार तुम्ही सर्व डेटा कायमस्वरूपी डिलीट करू शकता. सावकारी व्यवसायासाठी वैध परवाना (महाराष्ट्र सावकारी नियम २०१४) असणे आवश्यक आहे.
        </div>
        <div class="row" style="gap:6px;">
          <a href="./privacy.html" target="_blank" rel="noopener" class="badge" style="padding:7px 10px; text-decoration:none;">📜 Privacy Policy व अटी</a>
          <button type="button" class="danger sm" style="flex:1;" id="stDeleteAccountBtn">🗑️ Delete Account & All Data</button>
        </div>
      </div>
    `, {
            maxWidth: "520px",
            onAfterRender: (card) => {
                if (!card)
                    return;
                card.querySelector("#stCloseBtn")?.addEventListener("click", () => closeModal("settingsModal"));
                isBiometricSupported().then((ok) => {
                    if (!ok) {
                        const sub = card.querySelector("#stBioSubTxt");
                        const onBtn = card.querySelector("#stBioOnBtn");
                        if (sub)
                            sub.textContent = "या डिव्हाइस / ब्राउझरवर Fingerprint सेन्सर उपलब्ध नाही (फक्त ४-अंकी PIN वापरा).";
                        if (onBtn) {
                            onBtn.disabled = true;
                            onBtn.style.opacity = "0.45";
                        }
                    }
                });
                card.querySelector("#stSaveBtn")?.addEventListener("click", async () => {
                    const uid = getState().user?.uid;
                    if (!uid)
                        return;
                    await saveAppSettings(uid, {
                        autoLockMs: Number(card.querySelector("#stLockMs")?.value || 300000),
                        defaultRate: Number(card.querySelector("#stDefRate")?.value || 2),
                        autoCashbookLink: Boolean(card.querySelector("#stAutoCb")?.checked)
                    });
                    resetAutoLockTimer();
                    showToast("✅ सेटिंग्ज सेव्ह झाल्या!", "ok");
                });
                card.querySelector("#stPinSaveBtn")?.addEventListener("click", async () => {
                    const val = (card.querySelector("#stPinInp")?.value || "").trim();
                    if (!/^\d{4}$/.test(val)) {
                        showToast("फक्त ४ अंकी (0-9) PIN टाका.", "err");
                        return;
                    }
                    const applyNewPin = async () => {
                        setSecStorage(PIN_HASH_KEY, await hashPin(val));
                        setSecStorage(PIN_ENABLED_KEY, "true");
                        resetPinFailures();
                        markSessionUnlocked();
                        showToast("✅ ४-अंकी PIN सुरक्षित सेव्ह झाला!", "ok");
                        renderInner();
                    };
                    if (isPinEnabled()) {
                        showPinOverlay({
                            mode: "confirm",
                            title: "PIN बदलण्यासाठी जुना PIN पडताळा",
                            onVerified: applyNewPin
                        });
                    }
                    else {
                        await applyNewPin();
                    }
                });
                card.querySelector("#stPinLockNowBtn")?.addEventListener("click", () => {
                    closeModal("settingsModal");
                    showPinOverlay({ mode: "unlock" });
                });
                card.querySelector("#stPinOffBtn")?.addEventListener("click", async () => {
                    if (!await openConfirmDialog({ title: "PIN लॉक बंद करा", message: "PIN लॉक बंद करायचा का? (सोबत फिंगरप्रिंट लॉकसुद्धा बंद होईल.)", confirmText: "हो, बंद करा", danger: true }))
                        return;
                    showPinOverlay({
                        mode: "confirm",
                        title: "PIN लॉक बंद करण्यासाठी पडताळणी",
                        onVerified: () => {
                            removeSecStorage(PIN_HASH_KEY);
                            setSecStorage(PIN_ENABLED_KEY, "false");
                            removeSecStorage(BIO_CRED_ID_KEY);
                            setSecStorage(BIO_ENABLED_KEY, "false");
                            resetPinFailures();
                            showToast("PIN व फिंगरप्रिंट लॉक बंद केला.", "ok");
                            renderInner();
                        }
                    });
                });
                card.querySelector("#stBioOnBtn")?.addEventListener("click", async () => {
                    if (!isPinEnabled()) {
                        showToast("आधी ४-अंकी Backup PIN सेव्ह करा.", "err");
                        return;
                    }
                    try {
                        await registerBiometricCredential();
                        showToast("✅ फिंगरप्रिंट लॉक यशस्वीरीत्या चालू झाले!", "ok");
                        renderInner();
                    }
                    catch (err) {
                        const msg = err?.name === "NotAllowedError"
                            ? "फिंगरप्रिंट पडताळणी रद्द झाली. पुन्हा प्रयत्न करा."
                            : (err?.message || "फिंगरप्रिंट सेटअप अयशस्वी.");
                        showToast("❌ " + msg, "err");
                    }
                });
                card.querySelector("#stBioTestBtn")?.addEventListener("click", async () => {
                    try {
                        const ok = await verifyBiometricCredential();
                        if (ok)
                            showToast("✅ फिंगरप्रिंट अचूक काम करत आहे!", "ok");
                    }
                    catch {
                        showToast("❌ फिंगरप्रिंट तपासणी रद्द किंवा अयशस्वी.", "err");
                    }
                });
                card.querySelector("#stBioOffBtn")?.addEventListener("click", async () => {
                    if (!await openConfirmDialog({ title: "फिंगरप्रिंट बंद करा", message: "फिंगरप्रिंट लॉक बंद करायचे का? (४-अंकी PIN चालू राहील.)", confirmText: "हो, बंद करा", danger: true }))
                        return;
                    showPinOverlay({
                        mode: "confirm",
                        title: "फिंगरप्रिंट बंद करण्यासाठी पडताळणी",
                        onVerified: () => {
                            removeSecStorage(BIO_CRED_ID_KEY);
                            setSecStorage(BIO_ENABLED_KEY, "false");
                            showToast("फिंगरप्रिंट लॉक बंद केले.", "ok");
                            renderInner();
                        }
                    });
                });
                card.querySelectorAll("[data-flag-key]").forEach((el) => {
                    const chk = el;
                    chk.addEventListener("change", () => {
                        setFeatureOverride(chk.getAttribute("data-flag-key") || "", chk.checked);
                        showToast("✅ Feature Flag अपडेट झाले!", "ok");
                    });
                });
                card.querySelector("#stThemeBtn")?.addEventListener("click", () => {
                    const nextTheme = getState().ui.theme === "light" ? "dark" : "light";
                    const nextEnt = nextTheme === "light" ? "pro-light" : "midnight";
                    try {
                        localStorage.setItem("vyaj_theme", nextTheme);
                        localStorage.setItem("vyaj_theme_ent", nextEnt);
                    }
                    catch { }
                    document.documentElement.setAttribute("data-theme", nextEnt);
                    document.body.classList.toggle("light-mode", nextTheme === "light");
                    updateUi({ theme: nextTheme });
                    renderInner();
                });
                card.querySelector("#stHideBtn")?.addEventListener("click", () => {
                    updateUi({ hideAmounts: !getState().ui.hideAmounts });
                    renderInner();
                });
                card.querySelector("#stCacheBtn")?.addEventListener("click", async () => {
                    if (!await openConfirmDialog({ title: "तात्पुरता कॅश साफ करा", message: "तात्पुरता कॅश साफ करून अ‍ॅप रीलोड करायचे का? (तुमचा Firebase डेटा १००% सुरक्षित राहील.)", confirmText: "हो, रीलोड करा" }))
                        return;
                    if ("caches" in window) {
                        const keys = await caches.keys();
                        await Promise.all(keys.map((k) => caches.delete(k)));
                    }
                    window.location.reload();
                });
                card.querySelector("#stResetPassBtn")?.addEventListener("click", async () => {
                    const email = getState().user?.email;
                    if (!email)
                        return;
                    try {
                        await auth.sendPasswordResetEmail(email);
                        showToast(`✅ ${email} वर लिंक पाठवली!`, "ok");
                    }
                    catch (err) {
                        showToast("❌ " + (err?.message || "एरर आला"), "err");
                    }
                });
                card.querySelector("#stDeleteAccountBtn")?.addEventListener("click", async (ev) => {
                    const uid = getState().user?.uid;
                    if (!uid || !auth.currentUser)
                        return;
                    const ok = await openConfirmDialog({
                        title: "⚠️ खाते कायमचे डिलीट करायचे का?",
                        message: "तुमचा सर्व क्लाउड डेटा (ग्राहक, उधारी, कॅशबुक, पावत्या, बॅकअप) आणि लॉगिन खाते कायमस्वरूपी पुसले जाईल. आधी Encrypted Backup डाउनलोड करण्याची खात्री करा!",
                        confirmText: "हो, सर्व डेटा डिलीट करा",
                        danger: true
                    });
                    if (!ok)
                        return;
                    const runPermanentDelete = async () => {
                        const btn = ev.currentTarget;
                        if (btn)
                            btn.disabled = true;
                        try {
                            const { wipeAccountCloudData } = await import("../data/account-image.js");
                            await wipeAccountCloudData(uid);
                        }
                        catch (err) {
                            showToast("❌ डिलीट एरर: " + (err?.message || "अज्ञात त्रुटी"), "err");
                        }
                        finally {
                            if (btn)
                                btn.disabled = false;
                        }
                    };
                    if (isPinEnabled()) {
                        showPinOverlay({ mode: "confirm", title: "खाते डिलीटसाठी PIN पडताळणी", onVerified: () => void runPermanentDelete() });
                    }
                    else {
                        await runPermanentDelete();
                    }
                });
            }
        });
    };
    renderInner();
}
async function runEncryptedExportAction({ btn, passInput, share = false, shaOutEl = null, onDone = null }) {
    if (btn?.disabled)
        return;
    if (btn)
        btn.disabled = true;
    try {
        const { exportEncryptedBackupFile } = await import("../data/backup-vault.js");
        const r = await exportEncryptedBackupFile(passInput?.value || "", { share });
        if (shaOutEl)
            shaOutEl.textContent = `SHA-256: ${r.sha256}`;
        showToast(r.shared
            ? "📤 Encrypted बॅकअप शेअरसाठी तयार झाला!"
            : (r.partial ? "⬇️ ऑफलाइन स्थानिक बॅकअप डाउनलोड झाला (ऑनलाइन पूर्ण प्रत घ्या)." : "🔐 पूर्ण Encrypted बॅकअप Downloads मध्ये सेव्ह झाला!"), "ok");
        onDone?.(r);
    }
    catch (err) {
        showToast("❌ " + (err?.message || "एरर आला"), "err");
    }
    finally {
        if (btn)
            btn.disabled = false;
    }
}
function formatWeeklyStatusLine(wk) {
    if (!wk || wk.reason === "never")
        return "मोबाईल फाइल बॅकअप: अजून एकदाही डाउनलोड केलेला नाही";
    if (wk.daysSince === 0)
        return `शेवटचा मोबाईल डाउनलोड: आज (${fmtDateShort(wk.lastExport.date)})`;
    return `शेवटचा मोबाईल डाउनलोड: ${wk.daysSince} दिवसांपूर्वी (${fmtDateShort(wk.lastExport.date)})`;
}
export function openWeeklyEncryptedBackupPrompt({ share = false, onComplete = null } = {}) {
    void import("../data/backup-vault.js").then(({ getWeeklyBackupReminderState }) => {
        const st = getState();
        const wk = getWeeklyBackupReminderState(st.user?.uid);
        const onlineHint = navigator.onLine
            ? "तुम्ही ऑनलाइन आहात — कागदपत्रांसह १००% पूर्ण Encrypted फाईल तयार होईल."
            : "तुम्ही ऑफलाइन आहात — सध्या फक्त स्थानिक नोंदी डाउनलोड होतील.";
        openModal("weeklyBackupPromptModal", `
    <div class="modal-head">
      <div>
        <h3>${share ? "📤 Drive / WhatsApp साप्ताहिक बॅकअप" : "⬇️ साप्ताहिक मोबाईल Encrypted बॅकअप"}</h3>
        <div class="muted" style="font-size:0.7rem;">${esc(formatWeeklyStatusLine(wk))}</div>
      </div>
      <button type="button" class="sm" id="wkBvCloseBtn">✕ बंद</button>
    </div>
    <div class="meta-box" style="margin-bottom:9px; font-size:0.74rem; line-height:1.45;">
      <div>${esc(onlineHint)}</div>
      <div class="muted" style="margin-top:4px;">ही पासकी कुठेही सेव्ह होत नाही — रिस्टोर करताना तीच पासकी लागेल.</div>
    </div>
    <input type="password" id="wkBvPass" placeholder="Passkey टाका (किमान ६ अक्षरे)" style="width:100%; margin-bottom:8px;" />
    <div class="row" style="gap:6px;">
      <button type="button" class="success sm" style="flex:1;" id="wkBvDlBtn">⬇️ Downloads मध्ये सेव्ह करा</button>
      <button type="button" class="primary sm" style="flex:1;" id="wkBvShareBtn">📤 Drive / WhatsApp पाठवा</button>
    </div>
    <div id="wkBvShaOut" class="muted" style="font-size:0.68rem; margin-top:7px; word-break:break-all;"></div>
  `, {
            maxWidth: "460px",
            onAfterRender: (card) => {
                if (!card)
                    return;
                const passInp = card.querySelector("#wkBvPass");
                const shaOutEl = card.querySelector("#wkBvShaOut");
                card.querySelector("#wkBvCloseBtn")?.addEventListener("click", () => closeModal("weeklyBackupPromptModal"));
                const doneCb = (res) => {
                    onComplete?.(res);
                    setTimeout(() => closeModal("weeklyBackupPromptModal"), 350);
                };
                card.querySelector("#wkBvDlBtn")?.addEventListener("click", (ev) => runEncryptedExportAction({ btn: ev.currentTarget, passInput: passInp, share: false, shaOutEl, onDone: doneCb }));
                card.querySelector("#wkBvShareBtn")?.addEventListener("click", (ev) => runEncryptedExportAction({ btn: ev.currentTarget, passInput: passInp, share: true, shaOutEl, onDone: doneCb }));
                if (share)
                    card.querySelector("#wkBvShareBtn")?.focus();
                else
                    passInp?.focus();
            }
        });
    });
}
export function openBackupVaultModal(onVaultUpdated = null) {
    void Promise.all([
        import("../data/backup-vault.js"),
        import("../data/gdrive-backup.js"),
        import("../data/google-drive-vault.js"),
        import("../data/account-image.js")
    ]).then(([bv, gd, gdv, ai]) => {
        const { loadRecovery, performLiveBackup, loadLatestCloudBackup, openSnapshot, getLocalSnapshots, restoreFromEncryptedText, restoreFromPayload, saveEmergencyLocalVault, saveMonthlyArchive, getWeeklyBackupReminderState, encryptBackupPayload, decryptBackupPayload, generateRecoveryPasskey, runZeroWriteRestoreDrill, getBackupHealthMeta, listIdbEncryptedSnapshots, computeBackupDiffPreview, restoreSingleBorrowerFromBackup } = bv;
        const { weeklyDriveState, disableWeeklyDrive, weeklyDriveBackup } = gd;
        const { uploadEncryptedBackupToGoogleDrive, getLastGoogleDriveBackupMeta } = gdv;
        const { readAccountImage } = ai;
        const confirmChanges = (labels, payload) => openConfirmDialog({
            title: "बॅकअप रिस्टोर खात्री",
            message: (payload.noticeVault ? "नोटीस इतिहास स्वतंत्रपणे Notice Vault मधून आयात करा.\n" : "") + (payload.partial ? "अपूर्ण स्थानिक प्रत.\n" : "") + `बदलणाऱ्या नोंदी (${labels.length}):\n${labels.slice(0, 12).join("\n")}${labels.length > 12 ? `\n...आणखी ${labels.length - 12}` : ""}\nपूर्ण सुरक्षित प्रत पडताळून रिस्टोर करायची का?`,
            confirmText: "हो, रिस्टोर करा",
            danger: true
        });
        const formatRestoreToast = (res) => {
            const parts = [`${res.restoredBorrowers} खाती`, `${res.restoredUdhaari} उधारी`];
            if (res.restoredCashbook)
                parts.push(`${res.restoredCashbook} कॅशबुक`);
            if (res.restoredProfile)
                parts.push("प्रोफाईल");
            if (res.noticeRecoveryRequired)
                parts.push("नोटीस इतिहासासाठी Notice Vault उघडा");
            return `✅ ${parts.join(" + ")} रिस्टोर झाले!`;
        };
        const renderInner = () => {
            const st = getState();
            const snaps = getLocalSnapshots();
            const snapRows = snaps.length
                ? snaps.map((s, idx) => `
          <div class="meta-box row-between" style="margin-bottom:6px;">
            <div>
              <strong>#${idx + 1} • ${new Date(s.ts).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" })}</strong>
              <div class="muted" style="font-size:0.7rem;">खाती: ${s.count} • उधारी: ${s.udhaariCount || 0}${s.cashbookCount ? ` • कॅशबुक: ${s.cashbookCount}` : ""} (${esc(s.reason)})</div>
            </div>
            <div class="row" style="gap:4px;">
              <button type="button" class="primary xs" data-sn-dl="${idx}">📥</button>
              <button type="button" class="warn xs" data-sn-res="${idx}">♻️ Restore</button>
            </div>
          </div>
        `).join("")
                : `<div class="muted" style="text-align:center; padding:12px;">अजून कोणताही Snapshot नाही.</div>`;
            openModal("backupVaultModal", `
      <div class="modal-head">
        <h3>☁️ Backup Vault व Encrypted Restore</h3>
        <button type="button" class="sm" id="bvCloseBtn">✕ बंद</button>
      </div>

      <div class="row" style="gap:6px; margin-bottom:7px;">
        <button type="button" class="success sm" style="flex:1;" id="bvLiveBtn">⚡ Cloud + Local बॅकअप</button>
        <button type="button" class="warn sm" style="flex:1;" id="bvCloudResBtn">☁️ Cloud Restore</button>
      </div>
      <div style="margin-bottom:10px;">
        <button type="button" class="sm" id="bvRecovery">रिस्टोरपूर्वीची प्रत उघडा</button>
        <button type="button" class="primary sm" style="width:100%;" id="bvArchBtn">📦 महिना Archive सेव्ह करा</button>
      </div>

      <div class="meta-box" style="margin-bottom:10px;">
        <strong style="font-size:0.78rem; display:block; margin-bottom:2px;">🔐 AES-256-GCM v17 (600k + gzip + AAD) Vault</strong>
        <div class="muted" style="font-size:0.68rem; margin-bottom:4px;">${esc(formatWeeklyStatusLine(getWeeklyBackupReminderState(st.user?.uid)))}</div>
        ${(() => {
                const hMeta = getBackupHealthMeta(st.user?.uid);
                return hMeta
                    ? `<div class="ok" style="font-size:0.67rem; margin-bottom:6px;">${hMeta.partial ? "⚠️ अपूर्ण प्रत" : "🩺 फाइल तपासणी"} • कागदपत्रे ${Number(hMeta.counts?.documents || 0)} • महिने ${Number(hMeta.counts?.statements || 0)} • <strong>${Number(hMeta.healthScore || 0)}/100</strong> (v${hMeta.version || 17} • ${esc(hMeta.encoding || "raw")} • ${new Date(hMeta.verifiedAt).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" })})</div>`
                    : `<div class="muted" style="font-size:0.67rem; margin-bottom:6px;">🩺 Backup Health: अजून Restore Drill तपासलेला नाही.</div>`;
            })()}
        ${(() => {
                const gMeta = getLastGoogleDriveBackupMeta(st.user?.uid);
                return gMeta
                    ? `<div class="ok" style="font-size:0.67rem; margin-bottom:6px;">☁️ Google Drive Sync: ${esc(gMeta.name)} (${new Date(gMeta.createdAt).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })})</div>`
                    : `<div class="muted" style="font-size:0.67rem; margin-bottom:6px;">☁️ Google Drive बॅकअप अजून पडताळलेला नाही.</div>`;
            })()}
        <label class="muted"><input type="checkbox" id="bvWeeklyDrive" ${weeklyDriveState(st.user?.uid) ? "checked" : ""} />
          दर ७ दिवसांनी Drive प्रत अपडेट करा (अ‍ॅप उघडे आणि Drive जोडलेले असताना). पासकी या डिव्हाइसवर एन्क्रिप्ट होईल. सुरू करण्यासाठी Direct Drive दाबा.</label>
        <input type="password" id="bvPass" placeholder="Passkey (किमान ६ अक्षरे)" style="width:100%; margin-bottom:7px;" />
        <div class="row" style="gap:6px; margin-bottom:7px;">
          <button type="button" class="success xs" style="flex:1;" id="bvExpEncBtn">🔐 डाउनलोड</button>
          <button type="button" class="primary xs" style="flex:1;" id="bvShareEncBtn">📤 Drive / WA</button>
          <button type="button" class="teal xs" style="flex:1;" id="bvDriveDirectBtn">☁️ Direct Drive</button>
          <button type="button" class="warn xs" style="flex:1;" id="bvVaultSaveBtn">🛡️ Vault</button>
        </div>
        <div class="row" style="gap:6px; margin-bottom:7px;">
          <button type="button" class="sm" style="flex:1; font-size:0.72rem;" id="bvGenKeyBtn">🔑 Recovery Key</button>
          <button type="button" class="teal xs" style="flex:1;" id="bvDrillBtn">🩺 Restore Drill</button>
          <button type="button" class="primary xs" style="flex:1;" id="bvDiffBtn">🔍 Diff / १ खाते</button>
        </div>
        <div class="row" style="gap:6px;">
          <input type="file" id="bvFileInp" accept=".json,.txt" style="flex:1; font-size:0.72rem;" />
          <button type="button" class="primary xs" id="bvImpEncBtn">🔓 Restore</button>
        </div>
        <div style="margin-top:8px; padding:7px 8px; border:1px dashed var(--border); border-radius:8px; display:flex; align-items:center; justify-content:space-between; gap:6px; flex-wrap:wrap;">
          <div id="bvFolderStatus" class="muted" style="font-size:0.68rem; flex:1; min-width:150px;">📁 सेव्ह फोल्डर तपासत आहे...</div>
          <div style="display:flex; gap:5px;">
            <button type="button" class="sm" id="bvPickFolderBtn" style="font-size:0.7rem;">📁 फोल्डर निवडा</button>
            <button type="button" class="sm hidden" id="bvClearFolderBtn" style="font-size:0.7rem;">✕ काढा</button>
          </div>
        </div>
        <div id="bvShaOut" class="muted" style="font-size:0.68rem; margin-top:6px; word-break:break-all;"></div>
        <div id="bvIdbInfo" class="muted" style="font-size:0.66rem; margin-top:4px;"></div>
      </div>

      <strong style="font-size:0.78rem; display:block; margin-bottom:6px;">🕒 शेवटचे ३ सेफ्टी Snapshots (व्याज + उधारी + कॅशबुक)</strong>
      ${snapRows}
    `, {
                onAfterRender: (card) => {
                    if (!card)
                        return;
                    card.querySelector("#bvCloseBtn")?.addEventListener("click", () => closeModal("backupVaultModal"));
                    void import("../data/export-folder.js").then(async (ef) => {
                        const statusEl = card.querySelector("#bvFolderStatus");
                        const pickBtn = card.querySelector("#bvPickFolderBtn");
                        const clrBtn = card.querySelector("#bvClearFolderBtn");
                        const refreshFolderUi = async () => {
                            if (!statusEl)
                                return;
                            if (ef.isNativeAndroidFolderSupported()) {
                                statusEl.textContent = "📁 Android APK कायमचा फोल्डर सक्रिय: सर्व Backup/Excel थेट Documents/VyajHishob मध्ये सेव्ह होतील.";
                                if (pickBtn)
                                    pickBtn.classList.add("hidden");
                                clrBtn?.classList.add("hidden");
                                return;
                            }
                            if (!ef.isDirectoryPickerSupported()) {
                                statusEl.textContent = "📁 Smart Auto-Naming सक्रिय: सर्व फाईल्स vyaj-hishob- नावाने Downloads मध्ये एकत्र सेव्ह होतील.";
                                if (pickBtn)
                                    pickBtn.textContent = "ℹ️ माहिती";
                                clrBtn?.classList.add("hidden");
                                return;
                            }
                            const name = await ef.getSavedExportFolderName();
                            if (name) {
                                statusEl.textContent = `📁 कायमचा सेव्ह फोल्डर: ${name} (बदलेपर्यंत सर्व Backup/Excel येथेच सेव्ह होतील)`;
                                if (pickBtn)
                                    pickBtn.textContent = "📁 फोल्डर बदला";
                                clrBtn?.classList.remove("hidden");
                            }
                            else {
                                statusEl.textContent = "📁 कायमचा फोल्डर निवडलेला नाही (डिफॉल्ट Downloads + VyajHishob_ नाव).";
                                if (pickBtn)
                                    pickBtn.textContent = "📁 फोल्डर निवडा";
                                clrBtn?.classList.add("hidden");
                            }
                        };
                        await refreshFolderUi();
                        pickBtn?.addEventListener("click", async () => {
                            const res = await ef.pickAndSaveExportFolder();
                            if (res.ok) {
                                showToast(`📁 "${res.name}" हा कायमचा सेव्ह फोल्डर सेट झाला!`, "ok", 3000);
                                await refreshFolderUi();
                            }
                            else if (res.unsupported) {
                                showToast(res.error || "मोबाईल ब्राउझरवर VyajHishob_ Smart Naming सक्रिय आहे.", "info", 4200);
                            }
                            else if (!res.cancelled && res.error) {
                                showToast(res.error, "err");
                            }
                        });
                        clrBtn?.addEventListener("click", async () => {
                            await ef.clearSavedExportFolder();
                            showToast("सेव्ह फोल्डर काढला गेला — आता डिफॉल्ट Downloads वापरले जाईल.", "info");
                            await refreshFolderUi();
                        });
                    }).catch(() => { });
                    card.querySelector("#bvLiveBtn")?.addEventListener("click", async (ev) => {
                        const btn = ev.currentTarget;
                        if (btn?.disabled || !st.user?.uid)
                            return;
                        btn.disabled = true;
                        try {
                            const res = await performLiveBackup(st.user.uid, { reason: "manual", userEmail: st.user.email });
                            showToast(res.message, res.ok ? "ok" : "err");
                            renderInner();
                        }
                        finally {
                            btn.disabled = false;
                        }
                    });
                    card.querySelector("#bvCloudResBtn")?.addEventListener("click", async (ev) => {
                        const btn = ev.currentTarget;
                        if (!st.user || btn?.disabled)
                            return;
                        if (!await openConfirmDialog({ title: "Cloud Backup Restore", message: "ताजा Cloud Backup रिस्टोर करायचा का? आधी सध्याच्या डेटाचा Local Safety Snapshot जतन केला जाईल.", confirmText: "पुढे चला" }))
                            return;
                        btn.disabled = true;
                        try {
                            showToast("⏳ Cloud Backup लोड होत आहे...", "info", 1600);
                            const cloudPayload = await loadLatestCloudBackup(st.user.uid);
                            const res = await restoreFromPayload(st.user.uid, cloudPayload, st.user.email, confirmChanges);
                            showToast(formatRestoreToast(res), "ok");
                            renderInner();
                        }
                        catch (err) {
                            showToast("❌ " + (err?.message || "एरर आला"), "err");
                        }
                        finally {
                            btn.disabled = false;
                        }
                    });
                    const bvRecovery = card.querySelector("#bvRecovery");
                    if (bvRecovery)
                        bvRecovery.onclick = async (ev) => {
                            const btn = ev.currentTarget;
                            if (btn?.disabled || !st.user)
                                return;
                            btn.disabled = true;
                            try {
                                const r = await restoreFromPayload(st.user.uid, await loadRecovery(st.user.uid), st.user.email, confirmChanges);
                                showToast(formatRestoreToast(r), "ok");
                            }
                            catch (err) {
                                showToast(err?.message || "एरर आला", "err");
                            }
                            finally {
                                btn.disabled = false;
                            }
                        };
                    card.querySelector("#bvArchBtn")?.addEventListener("click", async (ev) => {
                        const btn = ev.currentTarget;
                        if (!st.user || btn?.disabled)
                            return;
                        btn.disabled = true;
                        try {
                            await saveMonthlyArchive(st.user.uid, st.activeYm, st.user.email);
                            showToast(`📦 ${st.activeYm} Archive सेव्ह झाले!`, "ok");
                        }
                        catch (err) {
                            showToast(err?.message || "एरर आला", "err");
                        }
                        finally {
                            btn.disabled = false;
                        }
                    });
                    card.querySelector("#bvExpEncBtn")?.addEventListener("click", (ev) => runEncryptedExportAction({
                        btn: ev.currentTarget,
                        passInput: card.querySelector("#bvPass"),
                        share: false,
                        shaOutEl: card.querySelector("#bvShaOut"),
                        onDone: () => { onVaultUpdated?.(); renderInner(); }
                    }));
                    card.querySelector("#bvShareEncBtn")?.addEventListener("click", (ev) => runEncryptedExportAction({
                        btn: ev.currentTarget,
                        passInput: card.querySelector("#bvPass"),
                        share: true,
                        shaOutEl: card.querySelector("#bvShaOut"),
                        onDone: () => { onVaultUpdated?.(); renderInner(); }
                    }));
                    card.querySelector("#bvWeeklyDrive")?.addEventListener("change", ev => {
                        if (st.user && !ev.target.checked) {
                            disableWeeklyDrive(st.user.uid);
                            showToast("साप्ताहिक Drive अपडेट बंद.", "info");
                        }
                    });
                    card.querySelector("#bvDriveDirectBtn")?.addEventListener("click", async (ev) => {
                        const btn = ev.currentTarget;
                        if (btn?.disabled || !st.user)
                            return;
                        const passEl = card.querySelector("#bvPass");
                        const pass = String(passEl?.value || "").trim();
                        if (pass.length < 6) {
                            showToast("Google Drive बॅकअपसाठी आधी किमान ६ अक्षरांची Passkey टाका.", "err");
                            passEl?.focus();
                            return;
                        }
                        if (!window.firebase?.auth?.GoogleAuthProvider || !auth.currentUser) {
                            showToast("Google Sign-In उपलब्ध नाही.", "err");
                            return;
                        }
                        const uid = st.user.uid;
                        btn.disabled = true;
                        try {
                            showToast("Google Drive परवानगी तपासत आहे...", "info", 1800);
                            const provider = new window.firebase.auth.GoogleAuthProvider();
                            provider.addScope("https://www.googleapis.com/auth/drive.file");
                            const cred = await auth.currentUser.reauthenticateWithPopup(provider);
                            const accessToken = cred?.credential?.accessToken;
                            if (!accessToken)
                                throw new Error("Google Drive Access Token मिळाला नाही.");
                            if (!navigator.onLine)
                                throw new Error("पूर्ण Drive बॅकअपसाठी इंटरनेट आवश्यक आहे.");
                            if (card.querySelector("#bvWeeklyDrive")?.checked) {
                                const result = await weeklyDriveBackup(uid, { pass, token: accessToken });
                                showToast(result === "unchanged" ? "Drive प्रत पडताळली. बदल नाहीत." : "साप्ताहिक Drive प्रत पडताळली.", "ok");
                                renderInner();
                                return;
                            }
                            const payload = await readAccountImage(uid);
                            const rec = await uploadEncryptedBackupToGoogleDrive({
                                accessToken,
                                payload: payload,
                                passkey: pass,
                                uid,
                                mode: "visible_folder"
                            });
                            const shaOutEl = card.querySelector("#bvShaOut");
                            if (shaOutEl)
                                shaOutEl.textContent = `☁️ Google Drive Synced: ${rec.name} | SHA-256: ${rec.sha256}`;
                            showToast(`☁️ Google Drive वर सुरक्षित AES-256 बॅकअप सेव्ह झाला!`, "ok");
                            onVaultUpdated?.();
                            renderInner();
                        }
                        catch (err) {
                            showToast("❌ " + (err?.message || "Drive upload अयशस्वी"), "err");
                        }
                        finally {
                            btn.disabled = false;
                        }
                    });
                    if (st.user?.uid) {
                        listIdbEncryptedSnapshots(st.user.uid).then((idbList) => {
                            const el = card.querySelector("#bvIdbInfo");
                            if (el) {
                                el.textContent = idbList.length
                                    ? `💾 IndexedDB Unlimited Vault: ${idbList.length} एन्क्रिप्टेड प्रती जतन (${Math.round((idbList[0]?.bytes || 0) / 1024)} KB ताजी प्रत • ${idbList[0]?.encoding || "raw"})`
                                    : "💾 IndexedDB Unlimited Vault तयार आहे (5 MB मर्यादा मुक्त).";
                            }
                        }).catch(() => { });
                    }
                    card.querySelector("#bvGenKeyBtn")?.addEventListener("click", async () => {
                        const key = generateRecoveryPasskey();
                        const passEl = card.querySelector("#bvPass");
                        if (passEl) {
                            passEl.value = key;
                            passEl.type = "text";
                        }
                        try {
                            await navigator.clipboard?.writeText(key);
                        }
                        catch { }
                        const out = card.querySelector("#bvShaOut");
                        if (out)
                            out.textContent = `🔑 नवीन Recovery Key (वहीत सुरक्षित लिहून ठेवा): ${key}`;
                        showToast("🔑 मजबूत Recovery Key तयार व कॉपी झाली!", "ok");
                    });
                    card.querySelector("#bvDrillBtn")?.addEventListener("click", async (ev) => {
                        const btn = ev.currentTarget;
                        if (btn?.disabled)
                            return;
                        const pass = card.querySelector("#bvPass")?.value || "";
                        if (pass.trim().length < 6) {
                            showToast("Restore Drill साठी किमान ६ अक्षरांची Passkey टाका.", "err");
                            return;
                        }
                        btn.disabled = true;
                        try {
                            const file = card.querySelector("#bvFileInp")?.files?.[0];
                            let encJson = "";
                            let savePct = "";
                            if (file) {
                                encJson = await file.text();
                            }
                            else {
                                const liveSnap = { borrowers: st.borrowers || [], udhaari: st.udhaari || [], cashbook: st.cashbook || [], documents: [] };
                                const enc = await encryptBackupPayload(liveSnap, pass);
                                encJson = enc.jsonString;
                                const ratio = enc.rawBytes > 0 ? Math.max(0, Math.round((1 - enc.compressedBytes / enc.rawBytes) * 100)) : 0;
                                savePct = ` • साईज बचत ${ratio}%`;
                            }
                            const report = await runZeroWriteRestoreDrill(encJson, pass, st.user?.uid);
                            const out = card.querySelector("#bvShaOut");
                            if (out)
                                out.textContent = `${report.partial ? "⚠️ अपूर्ण प्रत" : "🩺 फाइल तपासणी"} ${report.healthScore}/100 (v${report.version} • ${report.encoding}${savePct}) • खाती: ${report.counts.borrowers}, उधारी: ${report.counts.udhaari}, कॅशबुक: ${report.counts.cashbook}`;
                            showToast(report.partial ? "अपूर्ण प्रत. ऑनलाइन पूर्ण बॅकअप घ्या." : `फाइल तपासणी ${report.healthScore}/100`, report.partial ? "err" : "ok");
                            renderInner();
                        }
                        catch (err) {
                            showToast("❌ Restore Drill अयशस्वी: " + (err?.message || "Passkey/फाईल तपासा"), "err");
                        }
                        finally {
                            btn.disabled = false;
                        }
                    });
                    card.querySelector("#bvDiffBtn")?.addEventListener("click", async (ev) => {
                        const btn = ev.currentTarget;
                        if (btn?.disabled || !st.user)
                            return;
                        const file = card.querySelector("#bvFileInp")?.files?.[0];
                        const pass = card.querySelector("#bvPass")?.value || "";
                        if (!file || pass.trim().length < 6) {
                            showToast("Diff पाहण्यासाठी Encrypted फाईल निवडा व Passkey टाका.", "err");
                            return;
                        }
                        btn.disabled = true;
                        try {
                            const decrypted = await decryptBackupPayload(await file.text(), pass);
                            const diff = computeBackupDiffPreview(decrypted, st.borrowers || []);
                            const changedItems = [...diff.added, ...diff.modified];
                            const out = card.querySelector("#bvShaOut");
                            if (out) {
                                out.textContent = `🔍 Diff: नवीन ${diff.added.length} • बदललेली ${diff.modified.length} • सारखी ${diff.unchangedCount} (एकूण ${diff.totalInBackup} खाती)`;
                            }
                            if (!changedItems.length) {
                                showToast("✅ बॅकअप आणि सध्याचा डेटा १००% सारखा आहे — कोणताही बदल नाही.", "ok");
                                return;
                            }
                            const pick = await openPromptDialog({
                                title: "🔍 Visual Diff — १ खाते Selective Restore",
                                message: `बॅकअपमध्ये ${diff.added.length} नवीन व ${diff.modified.length} बदललेली खाती आढळली. फक्त एकच खाते रिस्टोर करण्यासाठी खालील यादीतून निवडा:`,
                                selectLabel: "रिस्टोर करायचे खाते निवडा",
                                selectOptions: changedItems.slice(0, 40).map((it) => ({
                                    value: it.id,
                                    label: `${it.kind === "added" ? "🆕" : "✏️"} ${it.name} — ${it.summary}`
                                })),
                                defaultValue: "YES",
                                placeholder: "खात्रीसाठी YES ठेवा",
                                confirmText: "♻️ फक्त हे १ खाते Restore करा"
                            });
                            if (!pick || typeof pick === "string" || !pick.selected)
                                return;
                            const res = await restoreSingleBorrowerFromBackup(st.user.uid, decrypted, pick.selected, st.user.email, confirmChanges);
                            showToast(formatRestoreToast(res), "ok");
                        }
                        catch (err) {
                            showToast("❌ " + (err?.message || "Diff तपासताना एरर आला"), "err");
                        }
                        finally {
                            btn.disabled = false;
                        }
                    });
                    card.querySelector("#bvVaultSaveBtn")?.addEventListener("click", async (ev) => {
                        const btn = ev.currentTarget;
                        if (btn?.disabled)
                            return;
                        btn.disabled = true;
                        try {
                            const vRes = await saveEmergencyLocalVault(card.querySelector("#bvPass")?.value || "");
                            showToast(`🛡️ Emergency + IndexedDB Vault सेव्ह झाले! (${vRes.encoding})`, "ok");
                            renderInner();
                        }
                        catch (err) {
                            showToast("❌ " + (err?.message || "एरर आला"), "err");
                        }
                        finally {
                            btn.disabled = false;
                        }
                    });
                    card.querySelector("#bvImpEncBtn")?.addEventListener("click", async (ev) => {
                        const btn = ev.currentTarget;
                        if (btn?.disabled)
                            return;
                        const file = card.querySelector("#bvFileInp")?.files?.[0];
                        const pass = card.querySelector("#bvPass")?.value || "";
                        if (!file || !st.user) {
                            showToast("कृपया फाईल व Passkey द्या.", "err");
                            return;
                        }
                        if (!await openConfirmDialog({ title: "Encrypted Backup Restore", message: "Encrypted Backup रिस्टोर करायचा का? आधी सेफ्टी Snapshot जतन केला जाईल.", confirmText: "पुढे चला" }))
                            return;
                        btn.disabled = true;
                        try {
                            const res = await restoreFromEncryptedText(st.user.uid, await file.text(), pass, st.user.email, confirmChanges);
                            showToast(formatRestoreToast(res), "ok");
                        }
                        catch (err) {
                            showToast("❌ " + (err?.message || "एरर आला"), "err");
                        }
                        finally {
                            btn.disabled = false;
                        }
                    });
                    card.querySelectorAll("[data-sn-dl]").forEach((btn) => {
                        btn.addEventListener("click", async () => {
                            const snap = await openSnapshot(st.user?.uid || "", snaps[Number(btn.getAttribute("data-sn-dl"))]).catch(() => showToast("प्रत उघडता आली नाही.", "err"));
                            if (!snap)
                                return;
                            const url = URL.createObjectURL(new Blob([JSON.stringify(snap, null, 2)], { type: "application/json" }));
                            const a = document.createElement("a");
                            a.href = url;
                            a.download = `vyaj-snapshot-${new Date(Number(snap.ts) + 19_800_000).toISOString().slice(0, 10)}.json`;
                            a.click();
                            setTimeout(() => URL.revokeObjectURL(url), 1000);
                        });
                    });
                    card.querySelectorAll("[data-sn-res]").forEach((el) => {
                        const btn = el;
                        btn.addEventListener("click", async () => {
                            if (btn.disabled)
                                return;
                            const snap = await openSnapshot(st.user?.uid || "", snaps[Number(btn.getAttribute("data-sn-res"))]).catch(() => showToast("प्रत उघडता आली नाही.", "err"));
                            if (!snap || !st.user || !await openConfirmDialog({ title: "Snapshot Restore", message: `हा Snapshot (${snap.count} खाती) Restore करायचा का?`, confirmText: "हो, Restore करा" }))
                                return;
                            btn.disabled = true;
                            try {
                                const r = await restoreFromPayload(st.user.uid, snap, st.user.email, confirmChanges);
                                showToast(formatRestoreToast(r), "ok");
                            }
                            catch (err) {
                                showToast("❌ " + (err?.message || "एरर आला"), "err");
                            }
                            finally {
                                btn.disabled = false;
                            }
                        });
                    });
                }
            });
        };
        renderInner();
    });
}
export function openRecycleAndAuditModal(initialTab = "recycle") {
    let tab = initialTab;
    const renderInner = () => {
        const st = getState();
        const deleted = (st.borrowers || []).filter((b) => b && b.isDeleted);
        const logs = st.auditLogs || [];
        const content = tab === "recycle"
            ? (deleted.length
                ? deleted.map((b) => `
              <div class="meta-box row-between" style="margin-bottom:6px;">
                <div><strong>${esc(b.name)}</strong><div class="muted" style="font-size:0.7rem;">मुद्दल: ₹${Number(b.principal || 0).toLocaleString("en-IN")}</div></div>
                <div class="row" style="gap:5px;">
                  <button type="button" class="success xs" data-rb-res="${esc(b.id)}">♻️ Restore</button>
                  <button type="button" class="danger xs" data-rb-del="${esc(b.id)}">❌ Delete</button>
                </div>
              </div>
            `).join("")
                : `<div class="muted" style="text-align:center; padding:18px;">Recycle Bin रिकामा आहे.</div>`)
            : (logs.length
                ? logs.map((l) => {
                    const serverDt = l.recordedAt?.toDate ? l.recordedAt.toDate() : null;
                    const dispIso = serverDt ? serverDt.toISOString() : String(l.ts || "");
                    const trustTag = serverDt
                        ? `<span class="badge paid" style="font-size:0.6rem;">✓ सर्व्हर वेळ</span>`
                        : `<span class="badge warn" style="font-size:0.6rem;">⚠ स्थानिक वेळ</span>`;
                    return `<div style="padding:5px 0; border-bottom:1px dashed var(--border); font-size:0.74rem;"><span class="muted">[${esc(fmtDateShort(dispIso))} ${esc(dispIso.slice(11, 16))}]</span> ${trustTag} <strong>${esc(l.action)}</strong> — ${esc(l.details)}</div>`;
                }).join("")
                : `<div class="muted" style="text-align:center; padding:18px;">कोणत्याही नोंदी नाहीत.</div>`);
        openModal("recycleAuditModal", `
      <div class="modal-head">
        <h3>${tab === "recycle" ? "🗑️ Recycle Bin" : "📜 Audit Log"}</h3>
        <button type="button" class="sm" id="raCloseBtn">✕ बंद</button>
      </div>
      <div class="tab-row-2">
        <button type="button" class="seg-btn ${tab === "recycle" ? "is-active" : ""}" data-ratab="recycle">🗑️ Recycle Bin (${deleted.length})</button>
        <button type="button" class="seg-btn ${tab === "audit" ? "is-active" : ""}" data-ratab="audit">📜 Audit Log (${logs.length})</button>
      </div>
      <div style="max-height:54vh; overflow-y:auto;">${content}</div>
    `, {
            onAfterRender: (card) => {
                if (!card)
                    return;
                card.querySelector("#raCloseBtn")?.addEventListener("click", () => closeModal("recycleAuditModal"));
                card.querySelectorAll("[data-ratab]").forEach((btn) => {
                    btn.addEventListener("click", () => {
                        tab = btn.getAttribute("data-ratab");
                        renderInner();
                    });
                });
                card.querySelectorAll("[data-rb-res]").forEach((el) => {
                    const btn = el;
                    btn.addEventListener("click", async () => {
                        if (btn.disabled)
                            return;
                        const b = deleted.find((x) => x.id === btn.getAttribute("data-rb-res"));
                        if (!b || !st.user)
                            return;
                        btn.disabled = true;
                        try {
                            await restoreBorrower(st.user.uid, b, st.user.email);
                            showToast("♻️ खाते Restore झाले!", "ok");
                            setTimeout(() => {
                                const modalEl = document.getElementById("recycleAuditModal");
                                if (modalEl && !modalEl.classList.contains("hidden"))
                                    renderInner();
                            }, 220);
                        }
                        catch (err) {
                            btn.disabled = false;
                            showToast("❌ " + (err?.message || "एरर"), "err");
                        }
                    });
                });
                card.querySelectorAll("[data-rb-del]").forEach((el) => {
                    const btn = el;
                    btn.addEventListener("click", async () => {
                        if (btn.disabled)
                            return;
                        const b = deleted.find((x) => x.id === btn.getAttribute("data-rb-del"));
                        if (!b || !st.user || !await openConfirmDialog({ title: "कायमचे डिलीट करा", message: `'${b.name}' कायमचे डिलीट करायचे का? (पूर्ववत करता येणार नाही.)`, confirmText: "हो, डिलीट करा", danger: true }))
                            return;
                        btn.disabled = true;
                        try {
                            await permanentDeleteBorrower(st.user.uid, b, st.user.email);
                            showToast("❌ खाते कायमचे डिलीट झाले.", "ok");
                            setTimeout(() => {
                                const modalEl = document.getElementById("recycleAuditModal");
                                if (modalEl && !modalEl.classList.contains("hidden"))
                                    renderInner();
                            }, 220);
                        }
                        catch (err) {
                            btn.disabled = false;
                            showToast("❌ " + (err?.message || "एरर"), "err");
                        }
                    });
                });
            }
        });
    };
    renderInner();
}
