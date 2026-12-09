// Vyaj Hishob Vahi v4.0 - Privacy-First KYC, Guarantor Directory & Borrower Portal Engine (src-ts/core/kyc-engine.ts)
// Layer: core (strictly forbids storing full 12-digit national IDs — last 4 masked digits only)
const PAN_REGEX = /^[A-Z]{5}[0-9]{4}[A-Z]$/;
export function normalizePan(raw) {
    const s = String(raw || "").trim().toUpperCase();
    if (!s)
        return "";
    if (!PAN_REGEX.test(s)) {
        throw new Error("PAN क्रमांक अवैध आहे (उदा. ABCDE1234F फॉरमॅट वापरा).");
    }
    return s;
}
// Privacy Guard: Never accept or persist a full 12-digit government ID; only store last 4 digits masked.
export function sanitizeMaskedGovId(raw) {
    const s = String(raw || "").trim();
    if (!s)
        return "";
    const digitsOnly = s.replace(/\D/g, "");
    if (digitsOnly.length > 4) {
        throw new Error("सुरक्षा नियम: पूर्ण १२-अंकी ओळखपत्र क्रमांक सेव्ह करू नका; फक्त शेवटचे ४ अंक टाका.");
    }
    if (digitsOnly.length === 4) {
        return `XXXX-XXXX-${digitsOnly}`;
    }
    throw new Error("मास्क केलेल्या ओळखपत्रासाठी फक्त शेवटचे ४ अंक टाका.");
}
export function validateKycProfileInput(input = {}) {
    const customerName = String(input.customerName || "").trim();
    if (!customerName)
        throw new Error("KYC साठी ग्राहकाचे नाव आवश्यक आहे.");
    const pan = input.pan ? normalizePan(input.pan) : "";
    const maskedGovId = input.maskedGovId ? sanitizeMaskedGovId(input.maskedGovId) : "";
    const address = String(input.address || "").trim();
    const mobile = String(input.mobile || "").replace(/\D/g, "").slice(-10);
    const photoDataUrl = String(input.photoDataUrl || "").trim();
    if (photoDataUrl) {
        if (!/^data:image\/(png|jpe?g|webp);base64,[a-zA-Z0-9+/=\s]+$/i.test(photoDataUrl)) {
            throw new Error("ग्राहकाचा फोटो वैध इमेज फॉरमॅटमध्ये नाही.");
        }
        if (photoDataUrl.length > 250000) {
            throw new Error("फोटो आकार 250KB पेक्षा जास्त आहे — कृपया छोटा/कॉम्प्रेस फोटो निवडा.");
        }
    }
    let score = 0;
    if (mobile.length === 10)
        score += 25;
    if (address.length >= 8)
        score += 25;
    if (pan)
        score += 25;
    if (maskedGovId)
        score += 25;
    const verificationStatus = input.verified === true
        ? "verified"
        : (score >= 75 ? "ready_for_review" : "incomplete");
    return {
        customerId: String(input.customerId || `cust_${Date.now()}`),
        customerName,
        mobile,
        pan,
        maskedGovId,
        address,
        photoDataUrl,
        kycScore: score,
        verificationStatus,
        verifiedBy: input.verified === true ? String(input.verifiedBy || "") : "",
        verifiedAt: input.verified === true ? String(input.verifiedAt || new Date().toISOString()) : "",
        updatedAt: new Date().toISOString()
    };
}
export function buildGuarantorExposureMap(guarantors = [], borrowers = []) {
    const index = new Map();
    for (const g of guarantors || []) {
        if (!g || g.isDeleted)
            continue;
        index.set(String(g.id), {
            ...g,
            linkedBorrowers: [],
            totalGuaranteedPrincipal: 0
        });
    }
    for (const b of borrowers || []) {
        if (!b || b.isDeleted || b.accountStatus === "closed")
            continue;
        const gName = String(b.guarantor || "").trim().toLowerCase();
        for (const entry of index.values()) {
            const matchById = b.guarantorId && b.guarantorId === entry.id;
            const matchByName = gName && String(entry.name || "").trim().toLowerCase() === gName;
            if (matchById || matchByName) {
                entry.linkedBorrowers.push({ id: b.id, name: b.name, principal: Number(b.principal || 0) });
                entry.totalGuaranteedPrincipal += Number(b.principal || 0);
            }
        }
    }
    return Array.from(index.values());
}
export function buildBorrowerPortalSummary(borrower, ledger, bizName = "व्याज हिशोब वही") {
    if (!borrower || !ledger)
        throw new Error("पोर्टल माहितीसाठी ग्राहक लेजर आवश्यक आहे.");
    const recentPayments = (Array.isArray(borrower.paymentHistory) ? borrower.paymentHistory : [])
        .filter((p) => p && !p.isReversed && p.type !== "PAYMENT_REVERSAL")
        .slice(-10)
        .map((p) => ({
        date: String(p.date || "").slice(0, 10),
        ym: p.ym || "",
        amount: Number(p.amount || 0),
        mode: p.mode || "Cash"
    }));
    return {
        portalVersion: "v4.0-readonly",
        generatedAt: new Date().toISOString(),
        businessName: String(bizName || "व्याज हिशोब वही"),
        accountRef: String(borrower.id || "").slice(-8).toUpperCase(),
        customerName: borrower.name || "ग्राहक",
        principal: ledger.principal,
        monthlyInterest: ledger.monthlyInterest,
        collectedThisMonth: ledger.collectedInMonth,
        pastDue: ledger.pastDue,
        totalPayable: ledger.totalPayable,
        walletBalance: ledger.walletBalance || 0,
        statusLabel: ledger.statusLabel || "",
        recentPayments
    };
}
