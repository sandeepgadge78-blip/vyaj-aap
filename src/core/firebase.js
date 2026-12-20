export const FIREBASE_CONFIG = {
    apiKey: "AIzaSyDYpC1Pdm9jDtmNlT2J6BOPzk88QvBo8ds",
    authDomain: "hishob-4b548.firebaseapp.com",
    projectId: "hishob-4b548",
    storageBucket: "hishob-4b548.firebasestorage.app",
    messagingSenderId: "528801714157",
    appId: "1:528801714157:web:c7e43ad3b05203b87be1e4",
    measurementId: "G-RH91B88LZB"
};
export const FIREBASE_VAPID_KEY = "BD38I1uOSqyA6lfr11cE3WQkwJGXONEKQi4DiALA0ObadWcmwWGgA1pvm2ZgGwllZ4FvhzD7Dfe9g3pS42npV_M";
const g = globalThis;
const sdk = g.__vyajServer?.sdk || g.window?.firebase;
if (!sdk) {
    throw new Error("Firebase SDK लोड झालेले नाही. index.html मधील स्क्रिप्ट्स तपासा.");
}
if (!sdk.apps.length) {
    sdk.initializeApp(FIREBASE_CONFIG);
}
export const firebaseApp = sdk.app();
export const auth = sdk.auth();
export const db = sdk.firestore();
export const Timestamp = sdk.firestore.Timestamp;
export const FieldValue = sdk.firestore.FieldValue;
const APP_CHECK_SITE_KEY_CACHE = "vyaj_appcheck_sitekey_v1";
let appCheckActivated = false;
export function activateAppCheck(siteKey) {
    const cleanKey = String(siteKey || "").trim();
    if (typeof window !== "undefined") {
        try {
            if (cleanKey)
                localStorage.setItem(APP_CHECK_SITE_KEY_CACHE, cleanKey);
        }
        catch { }
    }
    if (appCheckActivated || !cleanKey)
        return appCheckActivated;
    try {
        if (typeof sdk.appCheck === "function") {
            sdk.appCheck().activate(cleanKey, true);
            appCheckActivated = true;
            return true;
        }
    }
    catch (err) {
        console.warn("App Check Note:", err?.message || err);
    }
    return false;
}
if (typeof window !== "undefined") {
    try {
        const cachedKey = localStorage.getItem(APP_CHECK_SITE_KEY_CACHE);
        if (cachedKey)
            activateAppCheck(cachedKey);
    }
    catch { }
}
let persistenceEnabled = false;
export async function initOfflinePersistence() {
    if (persistenceEnabled)
        return true;
    try {
        await db.enablePersistence({ synchronizeTabs: true });
        persistenceEnabled = true;
        return true;
    }
    catch (err) {
        console.warn("Firestore Persistence Note:", err?.code || err?.message);
        return false;
    }
}
export function isPersistenceReady() {
    return persistenceEnabled;
}
export function getUserPaths(uid) {
    const segment = (id) => {
        if (typeof id !== "string" || !id || id.includes("/") || id === "." || id === "..") {
            throw new Error("अवैध नोंद ID.");
        }
        return id;
    };
    if (!uid)
        throw new Error("लॉगिन आवश्यक आहे (UID उपलब्ध नाही).");
    const root = db.collection("users").doc(segment(uid));
    return {
        root,
        borrowers: root.collection("borrowers"),
        borrowerDoc: (id) => root.collection("borrowers").doc(segment(id)),
        borrowerDocs: (id) => root.collection("borrowers").doc(segment(id)).collection("documents"),
        borrowerPayments: (id) => root.collection("borrowers").doc(segment(id)).collection("payments"),
        borrowerPaymentDoc: (id, txId) => root.collection("borrowers").doc(segment(id)).collection("payments").doc(segment(txId)),
        udhaari: root.collection("udhaari"),
        udhaariDoc: (id) => root.collection("udhaari").doc(segment(id)),
        auditLogs: root.collection("auditLogs"),
        cloudBackups: root.collection("cloudBackups"),
        monthlyArchives: root.collection("monthlyArchives"),
        latestProBackup: root.collection("proBackups").doc("latest"),
        appSettings: root.collection("meta").doc("appSettings"),
        cashbook: root.collection("meta").doc("cashbook"),
        ledgerRevision: root.collection("meta").doc("ledgerRevision")
    };
}
