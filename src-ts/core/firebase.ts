// व्याज Infinity X - केंद्रीय Firebase कनेक्शन व Firestore पाथ मॅप (src-ts/core/firebase.ts)
// टीप: विद्यमान hishob-4b548 डेटाबेसशी १००% सुसंगत — एकाही जुन्या रकान्याचा डेटा बदलणार नाही.

export const FIREBASE_CONFIG = {
  apiKey: "AIzaSyDYpC1Pdm9jDtmNlT2J6BOPzk88QvBo8ds",
  authDomain: "hishob-4b548.firebaseapp.com",
  projectId: "hishob-4b548",
  storageBucket: "hishob-4b548.firebasestorage.app",
  messagingSenderId: "528801714157",
  appId: "1:528801714157:web:c7e43ad3b05203b87be1e4",
  measurementId: "G-RH91B88LZB"
} as const;

export const FIREBASE_VAPID_KEY =
  "BD38I1uOSqyA6lfr11cE3WQkwJGXONEKQi4DiALA0ObadWcmwWGgA1pvm2ZgGwllZ4FvhzD7Dfe9g3pS42npV_M";

interface VyajServerShim {
  sdk?: any;
  state?: () => any;
}

const g = globalThis as unknown as { __vyajServer?: VyajServerShim; window?: { firebase?: any } };
const sdk = g.__vyajServer?.sdk || g.window?.firebase;
if (!sdk) {
  throw new Error("Firebase SDK लोड झालेले नाही. index.html मधील स्क्रिप्ट्स तपासा.");
}

if (!sdk.apps.length) {
  sdk.initializeApp(FIREBASE_CONFIG);
}

export const firebaseApp: any = sdk.app();
export const auth: any = sdk.auth();
export const db: any = sdk.firestore();
export const Timestamp: any = sdk.firestore.Timestamp;
export const FieldValue: any = sdk.firestore.FieldValue;

const APP_CHECK_SITE_KEY_CACHE = "vyaj_appcheck_sitekey_v1";
let appCheckActivated = false;

export function activateAppCheck(siteKey?: string): boolean {
  const cleanKey = String(siteKey || "").trim();
  if (typeof window !== "undefined") {
    try {
      if (cleanKey) localStorage.setItem(APP_CHECK_SITE_KEY_CACHE, cleanKey);
    } catch { /* ignore */ }
  }
  if (appCheckActivated || !cleanKey) return appCheckActivated;
  try {
    if (typeof sdk.appCheck === "function") {
      sdk.appCheck().activate(cleanKey, true);
      appCheckActivated = true;
      return true;
    }
  } catch (err: any) {
    console.warn("App Check Note:", err?.message || err);
  }
  return false;
}

if (typeof window !== "undefined") {
  try {
    const cachedKey = localStorage.getItem(APP_CHECK_SITE_KEY_CACHE);
    if (cachedKey) activateAppCheck(cachedKey);
  } catch { /* ignore */ }
}

let persistenceEnabled = false;

// ऑफलाइन मोडसाठी Firestore स्थानिक कॅश सुरक्षितपणे सुरू करा
export async function initOfflinePersistence(): Promise<boolean> {
  if (persistenceEnabled) return true;
  try {
    await db.enablePersistence({ synchronizeTabs: true });
    persistenceEnabled = true;
    return true;
  } catch (err: any) {
    // एकापेक्षा जास्त टॅब किंवा ब्राउझर मर्यादा असल्यास शांतपणे पुढे जा
    console.warn("Firestore Persistence Note:", err?.code || err?.message);
    return false;
  }
}

export function isPersistenceReady(): boolean {
  return persistenceEnabled;
}

export interface UserPaths {
  root: any;
  borrowers: any;
  borrowerDoc: (id: string) => any;
  borrowerDocs: (id: string) => any;
  borrowerPayments: (id: string) => any;
  borrowerPaymentDoc: (id: string, txId: string) => any;
  udhaari: any;
  udhaariDoc: (id: string) => any;
  auditLogs: any;
  cloudBackups: any;
  monthlyArchives: any;
  latestProBackup: any;
  appSettings: any;
  cashbook: any;
  ledgerRevision: any;
}

// सर्व विद्यमान Firestore Collections चे अचूक पत्ते (जुना डेटा जसाच्या तसा वाचण्यासाठी)
export function getUserPaths(uid: string): UserPaths {
  const segment = (id: string): string => {
    if (typeof id !== "string" || !id || id.includes("/") || id === "." || id === "..") {
      throw new Error("अवैध नोंद ID.");
    }
    return id;
  };
  if (!uid) throw new Error("लॉगिन आवश्यक आहे (UID उपलब्ध नाही).");
  const root = db.collection("users").doc(segment(uid));
  return {
    root,
    borrowers: root.collection("borrowers"),
    borrowerDoc: (id: string) => root.collection("borrowers").doc(segment(id)),
    borrowerDocs: (id: string) => root.collection("borrowers").doc(segment(id)).collection("documents"),
    borrowerPayments: (id: string) => root.collection("borrowers").doc(segment(id)).collection("payments"),
    borrowerPaymentDoc: (id: string, txId: string) =>
      root.collection("borrowers").doc(segment(id)).collection("payments").doc(segment(txId)),
    udhaari: root.collection("udhaari"),
    udhaariDoc: (id: string) => root.collection("udhaari").doc(segment(id)),
    auditLogs: root.collection("auditLogs"),
    cloudBackups: root.collection("cloudBackups"),
    monthlyArchives: root.collection("monthlyArchives"),
    latestProBackup: root.collection("proBackups").doc("latest"),
    appSettings: root.collection("meta").doc("appSettings"),
    cashbook: root.collection("meta").doc("cashbook"),
    ledgerRevision: root.collection("meta").doc("ledgerRevision")
  };
}
