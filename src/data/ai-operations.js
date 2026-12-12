import { auth, firebaseApp, getUserPaths } from "../core/firebase.js";
import { getState, isDemoSandboxActive } from "../core/store.js";
import { journal, markCommitted, reserve } from "./ai-journal.js";
import { verifyPlan } from "./ai-plan.js";
export function canPost() {
    return (firebaseApp.options?.projectId === "demo-vyaj-security" &&
        ["127.0.0.1", "localhost"].includes(location.hostname) &&
        navigator.onLine &&
        !isDemoSandboxActive());
}
export async function reconcile(uid, live) {
    const { rows, quarantine } = await journal(uid);
    let verified = 0;
    for (const r of rows) {
        if (!live() || auth.currentUser?.uid !== uid || !navigator.onLine)
            break;
        const txId = r.receiptId || r.idempotencyKey;
        const ref = getUserPaths(uid).borrowerPaymentDoc(r.borrowerId, txId);
        const receipt = (await ref.get({ source: "server" })).data();
        if (!live())
            break;
        if (receipt?.txId === txId && txId === r.idempotencyKey && receipt?.planDigest === r.planDigest) {
            verified++;
            if (r.status === "unknown" && receipt.aiSchema === 3)
                await markCommitted(r);
        }
    }
    return { verified, unresolved: rows.length - verified, quarantine };
}
export async function liveRevision(uid) {
    if (!canPost() || auth.currentUser?.uid !== uid)
        throw new Error("Not authorized");
    const ref = getUserPaths(uid).root.collection("meta").doc("ledgerRevision");
    return (await ref.get({ source: "server" })).data()?.version;
}
const active = new Set();
export async function confirmInterest(plan, approval, session, live, verifyOwner) {
    const id = plan.planId, uid = plan.ownerId;
    const check = () => {
        const state = getState();
        if (!live() ||
            !canPost() ||
            auth.currentUser?.uid !== uid ||
            state.user?.uid !== uid ||
            state.ui.pendingOfflineCount ||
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
        const revision = await liveRevision(uid);
        const safe = await verifyPlan(plan, check(), uid, session, revision);
        check();
        const token = await auth.currentUser.getIdToken();
        check();
        const op = { ...safe, status: "unknown" };
        await reserve(op);
        check();
        const response = await fetch("http://127.0.0.1:5001/demo-vyaj-security/us-central1/ledgerOperation", {
            method: "POST",
            signal: AbortSignal.timeout(15000),
            headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
            body: JSON.stringify({
                data: { name: "confirmInterestV3", args: [safe, approval], ym: safe.ledgerMonth, requestId: id },
            }),
        });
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
