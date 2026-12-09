// व्याज Infinity X - Financial Validation, Conflict Resolution व Server Duplicate Guard Engine (src-ts/core/financial-validator.ts)
import { toPaise, paiseToRupees, parseStrictDate, getAdvanceWalletBalancePaise } from "./ledger-v16.js";
const VALID_YM_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const NON_NEGATIVE_KEYS = new Set([
    "principal",
    "originalPrincipal",
    "v17OpeningPrincipal",
    "rate",
    "fixedMonthlyInterest",
    "fixedInterest",
    "lateFeePerDay",
    "balance"
]);
const TOP_LEVEL_NON_NEGATIVE_KEYS = new Set([
    "amount",
    "paidAmount",
    "originalAmount",
    "convertedAmount",
    "customDue"
]);
export function isConflictError(err) {
    return Boolean(err && err.code === "VYAJ_CONFLICT");
}
function createConflictError(message) {
    const err = new Error(message);
    err.code = "VYAJ_CONFLICT";
    return err;
}
function normalizeTimestampString(val) {
    if (!val)
        return "";
    if (typeof val === "object" && val !== null) {
        const rec = val;
        if (typeof rec.toDate === "function") {
            try {
                return rec.toDate().toISOString();
            }
            catch { }
        }
        if (typeof rec.seconds === "number") {
            return new Date(rec.seconds * 1000).toISOString();
        }
    }
    return String(val);
}
export function assertNoVersionConflict(clientDoc, serverDoc) {
    if (!clientDoc || !serverDoc)
        return;
    const rawClientVer = Number(clientDoc.docVersion || 0);
    const rawServerVer = Number(serverDoc.docVersion || 0);
    const clientVer = Number.isFinite(rawClientVer) ? rawClientVer : 0;
    const serverVer = Number.isFinite(rawServerVer) ? rawServerVer : 0;
    if (serverVer !== clientVer) {
        throw createConflictError("⚠️ डेटा संघर्ष (Conflict): हे खाते दुसऱ्या डिव्हाइसवरून आत्ताच अपडेट झाले आहे. कृपया स्क्रीन तपासून नवीन माहितीवर पुन्हा प्रयत्न करा.");
    }
    const clientUpd = normalizeTimestampString(clientDoc.updatedAt);
    const serverUpd = normalizeTimestampString(serverDoc.updatedAt);
    if (serverVer === 0 && clientUpd && serverUpd && clientUpd !== serverUpd) {
        throw createConflictError("⚠️ डेटा संघर्ष (Conflict): या खात्यात दुसरीकडून बदल झाला आहे. ताजा डेटा लोड झाल्यावर पुन्हा सेव्ह करा.");
    }
}
export function hasServerDuplicateTx(serverDoc, txId) {
    if (!serverDoc || !txId)
        return false;
    if (serverDoc.paymentIds && typeof serverDoc.paymentIds === "object" && Object.hasOwn(serverDoc.paymentIds, txId)) {
        return true;
    }
    const processed = Array.isArray(serverDoc.processedTxIds) ? serverDoc.processedTxIds : [];
    if (processed.includes(txId))
        return true;
    const history = Array.isArray(serverDoc.paymentHistory) ? serverDoc.paymentHistory : [];
    return history.some((p) => p && (p.txId === txId || p.id === txId));
}
export function buildNextProcessedTxIds(serverDoc, txId, limit = 250) {
    const prev = Array.isArray(serverDoc?.processedTxIds) ? serverDoc.processedTxIds : [];
    const next = prev.includes(txId) ? [...prev] : [...prev, txId];
    return next.slice(-limit);
}
export function validateBorrowerCreateInput(input) {
    const name = String(input?.name || "").trim();
    if (!name)
        throw new Error("कृपया ग्राहकाचे नाव टाका.");
    const prinNum = Number(input?.principal);
    if (!Number.isFinite(prinNum) || toPaise(prinNum) <= 0n) {
        throw new Error("कृपया शून्यापेक्षा जास्त वैध मुद्दल (₹) टाका.");
    }
    const rateNum = Number(input?.rate ?? 2);
    if (!Number.isFinite(rateNum) || rateNum < 0 || rateNum > 200) {
        throw new Error("कृपया वैध व्याज दर (0 ते 200%) टाका.");
    }
    const fixedInt = Number(input?.fixedMonthlyInterest || 0);
    if (!Number.isFinite(fixedInt) || fixedInt < 0) {
        throw new Error("निश्चित मासिक व्याज शून्यापेक्षा कमी असू शकत नाही.");
    }
    const customDue = Number(input?.customDue || 0);
    if (!Number.isFinite(customDue) || customDue < 0) {
        throw new Error("मागील बाकी शून्यापेक्षा कमी असू शकत नाही.");
    }
    const lateFee = Number(input?.lateFeePerDay || 0);
    if (!Number.isFinite(lateFee) || lateFee < 0) {
        throw new Error("विलंब दंड शून्यापेक्षा कमी असू शकत नाही.");
    }
    const interestDay = Number(input?.interestDay || 0);
    if (!Number.isFinite(interestDay) || interestDay < 0 || interestDay > 31) {
        throw new Error("व्याज तारीख 1 ते 31 दरम्यान असावी.");
    }
    if (input?.startYm && !VALID_YM_RE.test(String(input.startYm).trim())) {
        throw new Error("हिशोब सुरू महिना (YYYY-MM) अवैध आहे.");
    }
    if (input?.loanDate && !parseStrictDate(input.loanDate).valid) {
        throw new Error("मुद्दल तारीख अवैध आहे.");
    }
}
export function validateBorrowerPatch(_borrower, patch) {
    if (!patch || typeof patch !== "object")
        throw new Error("अपडेट माहिती अवैध आहे.");
    if ("name" in patch && patch.name !== undefined && !String(patch.name || "").trim()) {
        throw new Error("ग्राहकाचे नाव रिकामे ठेवता येणार नाही.");
    }
    if ("principal" in patch && patch.principal !== undefined) {
        const p = Number(patch.principal);
        if (!Number.isFinite(p) || p < 0)
            throw new Error("मुद्दल शून्यापेक्षा कमी असू शकत नाही.");
    }
    if ("originalPrincipal" in patch && patch.originalPrincipal !== undefined) {
        const op = Number(patch.originalPrincipal);
        if (!Number.isFinite(op) || op < 0)
            throw new Error("मूळ मुद्दल शून्यापेक्षा कमी असू शकत नाही.");
    }
    if ("v17OpeningPrincipal" in patch && patch.v17OpeningPrincipal !== undefined) {
        const op17 = Number(patch.v17OpeningPrincipal);
        if (!Number.isFinite(op17) || op17 < 0)
            throw new Error("मूळ मुद्दल शून्यापेक्षा कमी असू शकत नाही.");
    }
    if ("rate" in patch && patch.rate !== undefined) {
        const r = Number(patch.rate);
        if (!Number.isFinite(r) || r < 0 || r > 200)
            throw new Error("व्याज दर 0 ते 200% दरम्यान असावा.");
    }
    if ("fixedMonthlyInterest" in patch && patch.fixedMonthlyInterest !== undefined) {
        const f = Number(patch.fixedMonthlyInterest);
        if (!Number.isFinite(f) || f < 0)
            throw new Error("निश्चित व्याज शून्यापेक्षा कमी असू शकत नाही.");
    }
    if ("lateFeePerDay" in patch && patch.lateFeePerDay !== undefined) {
        const lf = Number(patch.lateFeePerDay);
        if (!Number.isFinite(lf) || lf < 0)
            throw new Error("विलंब दंड शून्यापेक्षा कमी असू शकत नाही.");
    }
    if ("interestDay" in patch && patch.interestDay !== undefined) {
        const iday = Number(patch.interestDay || 0);
        if (!Number.isFinite(iday) || iday < 0 || iday > 31)
            throw new Error("व्याज तारीख 1 ते 31 दरम्यान असावी.");
    }
    if ("startYm" in patch && patch.startYm !== undefined && patch.startYm !== "" && !VALID_YM_RE.test(String(patch.startYm).trim())) {
        throw new Error("हिशोब सुरू महिना (YYYY-MM) अवैध आहे.");
    }
    if ("loanDate" in patch && patch.loanDate !== undefined && patch.loanDate !== "" && !parseStrictDate(patch.loanDate).valid) {
        throw new Error("मुद्दल तारीख अवैध आहे.");
    }
    if ("ratePeriod" in patch && patch.ratePeriod !== undefined) {
        const rp = String(patch.ratePeriod).toLowerCase();
        if (!["monthly", "daily", "yearly"].includes(rp))
            throw new Error("व्याज कालावधी अवैध आहे.");
    }
    if ("interestType" in patch && patch.interestType !== undefined) {
        const it = String(patch.interestType).toLowerCase();
        if (!["reducing", "flat"].includes(it))
            throw new Error("व्याज पद्धत अवैध आहे.");
    }
    if ("accountStatus" in patch && patch.accountStatus !== undefined) {
        if (!["active", "closed"].includes(String(patch.accountStatus)))
            throw new Error("खाते स्थिती अवैध आहे.");
    }
}
export function validatePaymentInput(borrower, { ym, amount, mode, allowInternalMode = false }) {
    if (!borrower?.id)
        throw new Error("ग्राहक खाते सापडले नाही.");
    if (borrower.accountStatus === "closed") {
        throw new Error("हे खाते बंद (Closed) आहे. पेमेंट नोंदवण्यासाठी आधी खाते Re-open करा.");
    }
    if (borrower.isDeleted) {
        throw new Error("हे खाते Recycle Bin मध्ये आहे. आधी खाते Restore करा.");
    }
    const numAmt = Number(amount);
    if (!Number.isFinite(numAmt))
        throw new Error("कृपया वैध रक्कम (₹) टाका.");
    const amtPaise = toPaise(amount);
    if (amtPaise <= 0n)
        throw new Error("कृपया शून्यापेक्षा जास्त रक्कम (₹) टाका.");
    const targetYm = String(ym || "").trim();
    if (!VALID_YM_RE.test(targetYm)) {
        throw new Error("अवैध महिना निवडला आहे (YYYY-MM आवश्यक).");
    }
    const safeMode = String(mode || "Cash").trim();
    if (!safeMode)
        throw new Error("कृपया पेमेंट माध्यम (Cash / UPI / Bank) निवडा.");
    if (!allowInternalMode && ["advance wallet", "reversal"].includes(safeMode.toLowerCase())) {
        throw new Error("हा अंतर्गत व्यवहार प्रकार आहे; थेट वसुलीसाठी Cash / UPI / Bank निवडा.");
    }
    return { amtPaise, targetYm, safeMode };
}
export function validatePrincipalChange(borrower, amount, direction = "add") {
    if (!borrower?.id)
        throw new Error("ग्राहक खाते सापडले नाही.");
    if (borrower.isDeleted) {
        throw new Error("हे खाते Recycle Bin मध्ये आहे. आधी खाते Restore करा.");
    }
    if (borrower.accountStatus === "closed") {
        throw new Error("बंद खात्याचे मुद्दल बदलता येणार नाही. आधी खाते Re-open करा.");
    }
    const numAmt = Number(amount);
    if (!Number.isFinite(numAmt))
        throw new Error("कृपया वैध रक्कम (₹) टाका.");
    const amtP = toPaise(amount);
    if (amtP <= 0n)
        throw new Error("कृपया शून्यापेक्षा जास्त रक्कम (₹) टाका.");
    const curP = toPaise(borrower.principal || 0);
    if (direction === "reduce" && amtP > curP) {
        throw new Error(`मुद्दल कपात (₹${paiseToRupees(amtP).toLocaleString("en-IN")}) सध्याच्या मुद्दलापेक्षा (₹${paiseToRupees(curP).toLocaleString("en-IN")}) जास्त असू शकत नाही.`);
    }
    return { amtP, curP };
}
export function validateWalletAction(borrower, amount, type = "credit") {
    if (!borrower?.id)
        throw new Error("ग्राहक खाते सापडले नाही.");
    if (borrower.isDeleted)
        throw new Error("हे खाते Recycle Bin मध्ये आहे.");
    if (borrower.accountStatus === "closed")
        throw new Error("बंद खात्यावर वॉलेट व्यवहार करता येणार नाही.");
    const numAmt = Number(amount);
    if (!Number.isFinite(numAmt) || toPaise(numAmt) <= 0n) {
        throw new Error("कृपया वॉलेटसाठी शून्यापेक्षा जास्त वैध रक्कम टाका.");
    }
    if (type === "apply") {
        const balP = getAdvanceWalletBalancePaise(borrower);
        const reqP = toPaise(numAmt);
        if (reqP > balP) {
            throw new Error(`वॉलेटमध्ये फक्त ₹${paiseToRupees(balP).toLocaleString("en-IN")} शिल्लक आहे.`);
        }
    }
}
export function validateSettlementAmount(amount) {
    const num = Number(amount);
    if (!Number.isFinite(num) || num < 0) {
        throw new Error("सेटलमेंट रक्कम शून्यापेक्षा कमी किंवा अवैध असू शकत नाही.");
    }
    return num;
}
export function assertSafeFirestorePayload(payload) {
    const inspect = (obj, path = "") => {
        if (obj === undefined) {
            if (path)
                throw new Error(`तांत्रिक सुरक्षा त्रुटी: '${path}' मध्ये undefined मूल्य सापडले.`);
            return;
        }
        if (obj === null)
            return;
        const t = typeof obj;
        if (t === "bigint") {
            throw new Error(`तांत्रिक सुरक्षा त्रुटी: '${path}' मध्ये कच्चा BigInt सापडला.`);
        }
        if (t === "number" && !Number.isFinite(obj)) {
            throw new Error(`आर्थिक तपासणी त्रुटी: '${path}' मध्ये अवैध आकडा (NaN/Infinity) आढळला.`);
        }
        if (Array.isArray(obj)) {
            obj.forEach((item, idx) => inspect(item, `${path}[${idx}]`));
            return;
        }
        if (t === "object" && Object.getPrototypeOf(obj) === Object.prototype) {
            const rec = obj;
            const isAdjustmentItem = Boolean(rec.adjustmentOf);
            Object.entries(rec).forEach(([k, v]) => {
                const nextPath = path ? `${path}.${k}` : k;
                const leafKey = String(k).split(".").at(-1) || "";
                const topLevelKey = !path && !isAdjustmentItem && TOP_LEVEL_NON_NEGATIVE_KEYS.has(leafKey);
                if ((NON_NEGATIVE_KEYS.has(leafKey) || topLevelKey) && typeof v === "number" && v < 0) {
                    throw new Error(`आर्थिक सुरक्षा त्रुटी: '${k}' शून्यापेक्षा कमी (Negative) सेव्ह करता येणार नाही.`);
                }
                inspect(v, nextPath);
            });
        }
    };
    inspect(payload);
}
