// Vyaj Hishob Vahi v4.0 - RBAC Roles, Branch Scoping & Maker-Checker Engine (src-ts/core/rbac-engine.ts)
// Layer: core (zero app imports)
export const ROLE_DEFINITIONS = Object.freeze({
    owner: {
        id: "owner",
        labelMr: "मालक (Owner)",
        labelEn: "Owner",
        permissions: ["*"]
    },
    manager: {
        id: "manager",
        labelMr: "मॅनेजर (Manager)",
        labelEn: "Manager",
        permissions: [
            "borrowers.read", "borrowers.write", "loans.approve", "maker_checker.approve",
            "collections.read", "collections.write", "kyc.verify", "reports.read",
            "accounting.read", "agents.settle", "branches.read"
        ]
    },
    accountant: {
        id: "accountant",
        labelMr: "अकाउंटंट (Accountant)",
        labelEn: "Accountant",
        permissions: [
            "borrowers.read", "collections.read", "reports.read", "reports.export",
            "accounting.read", "accounting.write", "itr.export", "tally.export",
            "reconcile.write", "npa.read"
        ]
    },
    agent: {
        id: "agent",
        labelMr: "वसुली एजंट (Collection Agent)",
        labelEn: "Collection Agent",
        permissions: [
            "borrowers.read", "collections.submit_draft", "field.receipt",
            "field.gps", "field.eod_handover", "kyc.submit"
        ]
    },
    viewer: {
        id: "viewer",
        labelMr: "पाहणारा (Viewer / Auditor)",
        labelEn: "Viewer",
        permissions: ["borrowers.read", "collections.read", "reports.read", "accounting.read", "npa.read"]
    }
});
export function normalizeRole(roleId) {
    const k = String(roleId || "viewer").toLowerCase().trim();
    return ROLE_DEFINITIONS[k] ? k : "viewer";
}
export function hasPermission(roleId, perm) {
    const def = ROLE_DEFINITIONS[normalizeRole(roleId)];
    if (!def)
        return false;
    if (def.permissions.includes("*"))
        return true;
    return def.permissions.includes(String(perm || ""));
}
export function canApproveMakerChecker(roleId) {
    return hasPermission(roleId, "maker_checker.approve");
}
export function requiresMakerChecker(roleId, actionType) {
    const r = normalizeRole(roleId);
    if (r === "owner" || r === "manager")
        return false;
    if (r === "agent") {
        return ["FIELD_COLLECTION", "LOAN_APPLICATION", "UDHAARI_RETURN", "EXPENSE_CLAIM"].includes(actionType);
    }
    return true;
}
export function buildMakerCheckerRequest({ id, branchId = "HQ", makerUid, makerName, makerRole = "agent", actionType, amount = 0, targetId = "", targetName = "", payload = {}, gps = null, nowIso = new Date().toISOString() }) {
    if (!makerUid)
        throw new Error("Maker UID आवश्यक आहे.");
    if (!actionType)
        throw new Error("Action type आवश्यक आहे.");
    return {
        id: String(id || `mc_${Date.now()}`),
        branchId: String(branchId || "HQ").trim() || "HQ",
        makerUid: String(makerUid),
        makerName: String(makerName || "Agent").trim(),
        makerRole: normalizeRole(makerRole),
        actionType: String(actionType),
        amount: Number(amount || 0),
        targetId: String(targetId || ""),
        targetName: String(targetName || ""),
        payload,
        gps: gps && Number.isFinite(gps.lat) && Number.isFinite(gps.lng)
            ? { lat: Number(gps.lat), lng: Number(gps.lng), accuracy: Number(gps.accuracy || 0) }
            : null,
        status: "pending_approval",
        createdAt: nowIso,
        reviewedBy: "",
        reviewedAt: "",
        reviewNote: ""
    };
}
export function transitionMakerChecker(record, { decision, checkerUid, checkerRole, note = "", nowIso = new Date().toISOString() }) {
    if (!record || record.status !== "pending_approval") {
        throw new Error("ही नोंद आधीच तपासली गेली आहे.");
    }
    if (!canApproveMakerChecker(checkerRole)) {
        throw new Error("केवळ Owner किंवा Manager ही नोंद मंजूर/नाकारू शकतात.");
    }
    if (String(checkerUid || "") === String(record.makerUid || "") && normalizeRole(checkerRole) !== "owner") {
        throw new Error("Maker आणि Checker एकच व्यक्ती असू शकत नाही.");
    }
    const cleanDecision = decision === "approved" ? "approved" : "rejected";
    return {
        ...record,
        status: cleanDecision,
        reviewedBy: String(checkerUid || ""),
        reviewedAt: nowIso,
        reviewNote: String(note || "").trim()
    };
}
