import { FIREBASE_CONFIG, activateAppCheck, auth, firebaseApp, getUserPaths } from "../core/firebase.js";
import { getState, isDemoSandboxActive } from "../core/store.js";
import { getPendingTxList } from "./offline-queue.js";
import { getDeviceInstanceId } from "./owner-lease.js";
import { journal, markCommitted, reserve } from "./ai-journal.js";
import { verifyPlan } from "./ai-plan.js";
function endpoint() {
    const project = firebaseApp.options?.projectId;
    if (project === "demo-vyaj-security" && ["127.0.0.1", "localhost"].includes(location.hostname))
        return "http://127.0.0.1:5001/demo-vyaj-security/us-central1/ledgerOperation";
    if (project === FIREBASE_CONFIG.projectId &&
        location.protocol === "https:" &&
        firebaseApp.options.appId === FIREBASE_CONFIG.appId)
        return "https://us-central1-" + FIREBASE_CONFIG.projectId + ".cloudfunctions.net/ledgerOperation";
    return "";
}
export function canPost() {
    return (!!endpoint() &&
        !!auth.currentUser &&
        !auth.currentUser.isAnonymous &&
        navigator.onLine &&
        !isDemoSandboxActive());
}
async function credentials(check) {
    check();
    const token = await auth.currentUser.getIdToken(true);
    check();
    const headers = {
        "Content-Type": "application/json",
        Authorization: "Bearer " + token,
    };
    if (firebaseApp.options.projectId === FIREBASE_CONFIG.projectId) {
        // A fresh browser may never have opened the cloud settings screen.
        if (!activateAppCheck()) {
            const settings = getUserPaths(auth.currentUser.uid).root.collection("meta").doc("cloudIntegrations");
            const siteKey = (await settings.get({ source: "server" })).data()?.firebaseAppCheckSiteKey;
            check();
            if (typeof siteKey !== "string" || !activateAppCheck(siteKey))
                throw new Error("App Check unavailable");
        }
        const attestation = await window.firebase.appCheck().getToken(false);
        check();
        if (!attestation?.token)
            throw new Error("App Check unavailable");
        headers["X-Firebase-AppCheck"] = attestation.token;
    }
    return headers;
}
function submit(name, plan, proof, headers) {
    return fetch(endpoint(), {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(15000),
        headers,
        body: JSON.stringify({
            data: { name, args: [plan, ...proof], ym: plan.ledgerMonth, requestId: plan.planId },
        }),
    });
}
export async function prepareInterest(plan, live) {
    const device = getDeviceInstanceId();
    const check = () => {
        if (!canPost() ||
            !live() ||
            auth.currentUser?.uid !== plan.ownerId ||
            getState().user?.uid !== plan.ownerId ||
            getState().ui.pendingOfflineCount ||
            Date.now() >= plan.expiresAtMs)
            throw new Error("Not available");
    };
    const headers = await credentials(check);
    check();
    const response = await submit("prepareInterestV3", plan, [device], headers);
    const grant = (await response.json()).result;
    check();
    if (!response.ok || typeof grant?.nonce !== "string" || !Number.isSafeInteger(grant.reauthAfter))
        throw new Error("Missing approval");
    return { device, nonce: grant.nonce, reauthAfter: grant.reauthAfter };
}
export async function reconcile(uid, live) {
    const { rows, quarantine } = await journal(uid);
    let verified = 0, legacyMatched = 0;
    const check = () => {
        if (!live() || auth.currentUser?.uid !== uid || getState().user?.uid !== uid || !navigator.onLine)
            throw new Error("Session changed");
    };
    let headers;
    for (const r of rows) {
        check();
        const txId = r.receiptId || r.idempotencyKey;
        if (txId !== r.idempotencyKey)
            continue;
        const ref = getUserPaths(uid).borrowerPaymentDoc(r.borrowerId, txId);
        const receipt = (await ref.get({ source: "server" })).data();
        check();
        if (receipt?.txId !== txId)
            continue;
        if (receipt.planDigest === r.planDigest && receipt.aiSchema === 3 && !r.legacy) {
            verified++;
            if (r.status === "unknown")
                await markCommitted(r);
        }
        else if (r.legacy &&
            r.actionKind === "collect_payment" &&
            /^[a-f0-9]{32}$/.test(r.planDigest) &&
            txId.startsWith("vmop_collect_payment_" + r.borrowerId + "_") &&
            !("planDigest" in receipt) &&
            !("aiSchema" in receipt) &&
            canPost()) {
            headers ??= await credentials(check);
            check();
            const response = await fetch(endpoint(), {
                method: "POST",
                redirect: "error",
                signal: AbortSignal.timeout(15000),
                headers,
                body: JSON.stringify({ data: { name: "verifyLegacyReceipt", args: [r.borrowerId, txId] } }),
            });
            const result = (await response.json()).result;
            check();
            if (response.ok && result?.matched === true && result.txId === txId)
                legacyMatched++;
        }
    }
    check();
    return { verified, legacyMatched, unresolved: rows.length - verified - legacyMatched, quarantine };
}
export async function liveRevision(uid) {
    if (!canPost() || auth.currentUser?.uid !== uid)
        throw new Error("Not authorized");
    const ref = getUserPaths(uid).root.collection("meta").doc("ledgerRevision");
    return (await ref.get({ source: "server" })).data()?.version;
}
const active = new Set();
export async function confirmInterest(plan, approval, session, live, verifyOwner, grant) {
    const id = plan.planId, uid = plan.ownerId;
    const check = () => {
        const state = getState();
        if (!live() ||
            !canPost() ||
            auth.currentUser?.uid !== uid ||
            state.user?.uid !== uid ||
            state.ui.pendingOfflineCount ||
            !grant ||
            grant.device !== getDeviceInstanceId() ||
            Date.now() < grant.reauthAfter ||
            session !== plan.sessionGeneration ||
            approval !== plan.planDigest ||
            Date.now() >= plan.expiresAtMs)
            throw new Error("Approval expired");
        const b = state.borrowers.find((x) => x.id === plan.borrowerId);
        if (!b || b.docVersion !== plan.expectedDocVersion || b.isDeleted || b.accountStatus === "closed")
            throw new Error("Account changed");
        return b;
    };
    check();
    if (active.has(id))
        throw new Error("In progress");
    active.add(id);
    try {
        if (!(await verifyOwner()))
            throw new Error("Owner required");
        check();
        const status = await reconcile(uid, live);
        check();
        if (status.unresolved || status.quarantine)
            throw new Error("Review unresolved operations");
        if ((await getPendingTxList(uid, { strict: true })).length)
            throw new Error("Pending queue");
        check();
        const revision = await liveRevision(uid);
        const safe = await verifyPlan(plan, check(), uid, session, revision);
        check();
        const headers = await credentials(check);
        check();
        const op = { ...safe, status: "unknown" };
        await reserve(op);
        check();
        const response = await submit("confirmInterestV3", safe, [grant.device, approval, grant.nonce], headers);
        const result = (await response.json()).result;
        if (!response.ok || result?.status !== "committed" || result.txId !== id)
            throw new Error("Check receipt");
        await markCommitted(op);
        return id;
    }
    finally {
        active.delete(id);
    }
}
