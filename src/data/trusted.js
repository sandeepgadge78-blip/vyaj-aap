import { auth, db, firebaseApp } from "../core/firebase.js";
import { getState, assertNotDemoSandbox } from "../core/store.js";
const paymentOptions = {
    collectMonthlyPayment: 1,
    payPastDueAmount: 1,
    collectUdhaariReturn: 3,
    topUpUdhaari: 2
};
const accountCommands = new Set(("updateBorrower syncInterestToCurrentRate softDeleteBorrower restoreBorrower permanentDeleteBorrower " +
    "closeAccount reopenAccount collectMonthlyPayment resetMonthPayment payPastDueAmount saveManualPastDue " +
    "deleteManualPastDue addExtraPrincipal reducePrincipal saveHistoricalTerms toggleOptInCompound " +
    "runOptInCompound creditAdvanceWallet applyAdvanceWalletToMonth collectUdhaariReturn deleteUdhaari " +
    "topUpUdhaari updateUdhaari convertUdhaariToBorrower").split(" "));
const managedStateByUid = new Map();
export function resetTrustedModeCache(uid = "") {
    if (uid)
        managedStateByUid.delete(uid);
    else
        managedStateByUid.clear();
}
export async function isServerManagedAccount(uid) {
    const g = globalThis;
    if (!uid || g.__vyajServer)
        return Boolean(g.__vyajServer);
    const project = firebaseApp.options?.projectId;
    const user = auth.currentUser;
    if (!project || (project.startsWith("demo-") && user && !user.getIdToken))
        return false;
    if (project.startsWith("demo-")) {
        if (g.window?.__vyajClientDirectOnly === true)
            return false;
        return typeof location !== "undefined" && ["localhost", "127.0.0.1"].includes(location.hostname) && Boolean(user?.getIdToken);
    }
    if (g.window?.__vyajForceTrustedFunctions === true)
        return true;
    if (managedStateByUid.has(uid))
        return Boolean(managedStateByUid.get(uid));
    try {
        const [strictSnap, managedSnap] = await Promise.all([
            db.collection("integrity").doc("strictLedger").get(),
            db.collection("users").doc(uid).collection("meta").doc("managedLedger").get()
        ]);
        const active = Boolean(strictSnap?.exists || managedSnap?.exists);
        managedStateByUid.set(uid, active);
        return active;
    }
    catch (err) {
        const code = String(err?.code || "");
        if (code === "not-found" || code === "permission-denied") {
            return false;
        }
        throw new Error(`सर्व्हर लेजर स्थिती तपासता आली नाही (${code || "network-error"}). कृपया पुन्हा प्रयत्न करा.`);
    }
}
export function protectedOperation(name, local) {
    return async function (uid, ...args) {
        const index = paymentOptions[name];
        if (index !== undefined) {
            args[index] = { ...args[index], txId: args[index]?.txId || crypto.randomUUID() };
        }
        const project = firebaseApp.options?.projectId;
        const user = auth.currentUser;
        const g = globalThis;
        if (g.__vyajServer || !project || (project.startsWith("demo-") && user && !user.getIdToken)) {
            return local(uid, ...args);
        }
        assertNotDemoSandbox();
        if (!user || user.uid !== uid)
            throw new Error("खाते बदलले आहे.");
        const useServerEndpoint = await isServerManagedAccount(uid);
        if (!useServerEndpoint) {
            return local(uid, ...args);
        }
        if (navigator.onLine === false) {
            if (["collectMonthlyPayment", "collectUdhaariReturn", "addBorrower", "addUdhaari", "topUpUdhaari"].includes(name)) {
                return local(uid, ...args);
            }
            throw Object.assign(new Error("इंटरनेट कनेक्शन आवश्यक आहे."), { code: "unavailable" });
        }
        if (name === "closeMonth") {
            const { getPendingTxList } = await import("./offline-queue.js");
            if ((await getPendingTxList(uid, { strict: true })).length) {
                throw new Error("आधी या डिव्हाइसवरील ऑफलाइन नोंदी Sync करा.");
            }
        }
        const remoteArgs = [...args];
        const adding = name === "addBorrower" || name === "addUdhaari";
        if (adding) {
            const id = args[0]?._offlineDocId || args[0]?._txId || crypto.randomUUID();
            remoteArgs[0] = { ...args[0], _offlineDocId: id, _txId: id };
        }
        if (accountCommands.has(name)) {
            const { id, docVersion, updatedAt } = (args[0] || {});
            remoteArgs[0] = { id, docVersion, updatedAt };
        }
        const endpoint = project.startsWith("demo-") && typeof location !== "undefined" && ["localhost", "127.0.0.1"].includes(location.hostname)
            ? `http://127.0.0.1:5001/${project}/us-central1/ledgerOperation`
            : `https://us-central1-${project}.cloudfunctions.net/ledgerOperation`;
        const token = await user.getIdToken();
        const body = JSON.stringify({ data: { name, args: remoteArgs, requestId: crypto.randomUUID(), ym: getState().activeYm } }, (_, v) => (typeof v === "bigint" ? v.toString() : v));
        const post = () => fetch(endpoint, {
            method: "POST",
            headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
            body
        });
        let response;
        try {
            response = await post();
        }
        catch {
            try {
                response = await post();
            }
            catch {
                if (name === "writeCashbook") {
                    throw Object.assign(new Error("कॅशबुक Sync प्रलंबित."), { code: "unavailable" });
                }
                if (["collectMonthlyPayment", "collectUdhaariReturn", "addBorrower", "addUdhaari", "topUpUdhaari"].includes(name) && !args[adding ? 0 : index]?._fromOfflineQueue) {
                    const { enqueueOfflineTx, createTxId } = await import("./offline-queue.js");
                    if (name === "collectMonthlyPayment" || name === "collectUdhaariReturn") {
                        const options = args[index];
                        const txId = options.txId;
                        const loan = name === "collectMonthlyPayment";
                        const payload = loan
                            ? { ...options, expectedVersion: Number(args[0].docVersion || 0), expectedUpdatedAt: args[0].updatedAt || "", borrowerId: args[0].id, borrowerName: args[0].name || "ग्राहक" }
                            : { ...options, udhaariId: args[0].id, payAmount: args[1], activeYm: args[2] };
                        payload.recordedAt ||= new Date().toISOString();
                        await enqueueOfflineTx({ uid, txId, action: loan ? "COLLECT_PAYMENT" : "UDHAARI_RETURN", payload });
                        return { status: "queued_offline", txId };
                    }
                    if (name === "addBorrower") {
                        const txId = remoteArgs[0]._offlineDocId;
                        await enqueueOfflineTx({ uid, txId, action: "ADD_BORROWER", payload: { input: remoteArgs[0], userEmail: args[1] || "" } });
                        return { status: "queued_offline", txId };
                    }
                    if (name === "addUdhaari") {
                        const txId = remoteArgs[0]._offlineDocId;
                        await enqueueOfflineTx({ uid, txId, action: "ADD_UDHAARI", payload: { data: remoteArgs[0], autoCashbook: Boolean(args[0]?.autoCashbook), userEmail: args[1] || "" } });
                        return { status: "queued_offline", txId };
                    }
                    if (name === "topUpUdhaari") {
                        const txId = args[2]?.txId || createTxId("top_u");
                        await enqueueOfflineTx({ uid, txId, action: "UDHAARI_TOPUP", payload: { udhaariId: args[0]?.id, addAmount: args[1], ...(args[2] || {}), userEmail: args[3] || "" } });
                        return { status: "queued_offline", txId };
                    }
                }
                throw new Error("सर्व्हरची पुष्टी मिळाली नाही. पुन्हा नोंद करण्यापूर्वी वही तपासा.");
            }
        }
        const reply = (await response.json());
        if (!response.ok || reply.error) {
            throw new Error(reply.error?.message || "व्यवहार पूर्ण झाला नाही.");
        }
        return reply.result;
    };
}
