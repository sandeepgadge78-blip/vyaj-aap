import { getState } from "../core/store.js";
import { toPaise, paiseToRupees, parseStrictDate, getOpeningPrincipalPaise, computeBorrowerLedger, extractYm, getIstParts, compareYm } from "../core/ledger-v16.js";
function toIsoDateOnly(val) {
    if (!val)
        return "";
    if (typeof val === "object") {
        const obj = val;
        if (typeof obj.toDate === "function")
            return getIstParts(obj.toDate()).isoDate;
        if (typeof obj.seconds === "number")
            return getIstParts(new Date(obj.seconds * 1000)).isoDate;
    }
    if (typeof val === "number" && val > 100000000000)
        return getIstParts(new Date(val)).isoDate;
    const s = String(val).trim();
    const m = s.match(/^(\d{4}-\d{2}-\d{2})/);
    if (m) {
        if (s.includes("T") || s.endsWith("Z")) {
            const d = new Date(s);
            if (!Number.isNaN(d.getTime()))
                return getIstParts(d).isoDate;
        }
        return m[1];
    }
    return "";
}
export function inspectBorrowerAtDate(b, targetIso) {
    const chk = parseStrictDate(targetIso);
    if (!chk.valid)
        return { valid: false, error: chk.error };
    const cutDate = chk.iso;
    const cutYm = cutDate.slice(0, 7);
    const startIso = toIsoDateOnly(b.loanDate) || (b.startYm ? `${b.startYm}-01` : toIsoDateOnly(b.createdAt));
    if (startIso && startIso > cutDate) {
        return { valid: true, existed: false, cutDate, cutYm };
    }
    const closedDate = toIsoDateOnly(b.settlement?.date || b.settlement?.closedAt);
    const wasClosed = Boolean(b.accountStatus === "closed" && closedDate && closedDate <= cutDate);
    let prinP = getOpeningPrincipalPaise(b);
    const adjs = Array.isArray(b.principalAdjustments) ? b.principalAdjustments : [];
    for (const adj of adjs) {
        const dt = toIsoDateOnly(adj?.date) || (adj?.ym ? `${String(adj.ym).slice(0, 7)}-01` : "");
        if (!dt || dt <= cutDate)
            prinP += toPaise(adj?.amount || 0);
    }
    const seenPrinKeys = new Set();
    const filteredExtraPrin = [];
    (Array.isArray(b.extraPrincipals) ? b.extraPrincipals : []).forEach((ep) => {
        const dt = toIsoDateOnly(ep?.date);
        const amtP = toPaise(ep?.amount || 0);
        seenPrinKeys.add(`ADD|${dt}|${amtP}`);
        if (!dt || dt <= cutDate) {
            prinP += amtP;
            if (ep)
                filteredExtraPrin.push(ep);
        }
    });
    const filteredRedPrin = [];
    (Array.isArray(b.principalReductions) ? b.principalReductions : []).forEach((pr) => {
        const dt = toIsoDateOnly(pr?.date);
        const amtP = toPaise(pr?.amount || 0);
        seenPrinKeys.add(`SUB|${dt}|${amtP}`);
        if (!dt || dt <= cutDate) {
            prinP = prinP > amtP ? prinP - amtP : 0n;
            if (pr)
                filteredRedPrin.push(pr);
        }
    });
    (Array.isArray(b.principalHistory) ? b.principalHistory : []).forEach((ph) => {
        if (!ph)
            return;
        const rawNum = Number(ph.delta ?? ph.amount ?? 0);
        if (!Number.isFinite(rawNum) || rawNum === 0)
            return;
        const dt = toIsoDateOnly(ph.date);
        const absP = toPaise(Math.abs(rawNum));
        const isRed = ph.type === "SUB" || ph.type === "RED" || ph.type === "REDUCTION" || rawNum < 0;
        const sig = `${isRed ? "SUB" : "ADD"}|${dt}|${absP}`;
        if (seenPrinKeys.has(sig))
            return;
        seenPrinKeys.add(sig);
        if (!dt || dt <= cutDate) {
            if (isRed)
                prinP = prinP > absP ? prinP - absP : 0n;
            else
                prinP += absP;
        }
    });
    let interestPaidTillDateP = 0n;
    const filteredPayHist = [];
    const futurePaidByYm = new Map();
    (Array.isArray(b.paymentHistory) ? b.paymentHistory : []).forEach((ph) => {
        if (!ph || ph.isReversed || ph.type === "PAYMENT_REVERSAL")
            return;
        const dt = toIsoDateOnly(ph?.date);
        const amtP = toPaise(ph?.amount || 0);
        if (dt && dt <= cutDate) {
            interestPaidTillDateP += amtP;
            filteredPayHist.push(ph);
        }
        else if (dt && dt > cutDate) {
            const m = extractYm(ph.ym || dt);
            if (m)
                futurePaidByYm.set(m, (futurePaidByYm.get(m) || 0n) + amtP);
        }
    });
    const rawCorrections = Array.isArray(b.receiptCorrections) ? b.receiptCorrections : [];
    const filteredCorrections = rawCorrections.filter((c) => {
        if (!c || c.isReversed)
            return false;
        const dt = toIsoDateOnly(c.correctedAt || c.date);
        return !dt || dt <= cutDate;
    });
    filteredCorrections.forEach((c) => {
        const dNum = Number(c.delta || 0);
        if (!Number.isFinite(dNum) || dNum === 0)
            return;
        interestPaidTillDateP += dNum < 0 ? -toPaise(-dNum) : toPaise(dNum);
    });
    if (interestPaidTillDateP < 0n)
        interestPaidTillDateP = 0n;
    const filterMonthMap = (obj) => {
        if (!obj || typeof obj !== "object")
            return {};
        const out = {};
        Object.keys(obj).forEach((k) => {
            if (/^\d{4}-\d{2}$/.test(k) && compareYm(k, cutYm) <= 0) {
                out[k] = obj[k];
            }
        });
        return out;
    };
    const cutPaidMonths = filterMonthMap(b.paidMonths);
    const cutPartialPayments = filterMonthMap(b.partialPayments);
    const cutCustomCashPaid = filterMonthMap(b.customCashPaid);
    for (const [m, futP] of futurePaidByYm.entries()) {
        if (futP <= 0n)
            continue;
        const curPartial = toPaise(cutPartialPayments[m] || 0);
        if (curPartial > 0n) {
            const rem = curPartial > futP ? curPartial - futP : 0n;
            if (rem > 0n)
                cutPartialPayments[m] = paiseToRupees(rem);
            else
                delete cutPartialPayments[m];
        }
        const curCustom = toPaise(cutCustomCashPaid[m] || 0);
        if (curCustom > 0n) {
            const rem = curCustom > futP ? curCustom - futP : 0n;
            if (rem > 0n)
                cutCustomCashPaid[m] = paiseToRupees(rem);
            else
                delete cutCustomCashPaid[m];
        }
        if (cutPaidMonths[m]) {
            const pmVal = cutPaidMonths[m];
            const pmAmtP = toPaise(typeof pmVal === "object" ? (pmVal.amount || 0) : 0);
            if (futP > 0n) {
                const rem = pmAmtP > futP ? pmAmtP - futP : 0n;
                if (rem > 0n) {
                    delete cutPaidMonths[m];
                    cutPartialPayments[m] = paiseToRupees(rem);
                }
                else {
                    delete cutPaidMonths[m];
                }
            }
        }
    }
    const pastTerms = Array.isArray(b.v16Terms)
        ? b.v16Terms.filter((t) => t && t.effectiveYm && compareYm(t.effectiveYm, cutYm) <= 0)
        : undefined;
    const pastLocks = b.v16InterestLocks && typeof b.v16InterestLocks === "object"
        ? Object.fromEntries(Object.entries(b.v16InterestLocks).filter(([k]) => compareYm(k, cutYm) <= 0))
        : undefined;
    const virtualBorrower = {
        ...b,
        principal: paiseToRupees(prinP),
        accountStatus: wasClosed ? "closed" : "active",
        extraPrincipals: filteredExtraPrin,
        principalReductions: filteredRedPrin,
        paymentHistory: filteredPayHist,
        receiptCorrections: filteredCorrections,
        paidMonths: cutPaidMonths,
        partialPayments: cutPartialPayments,
        customCashPaid: cutCustomCashPaid,
        customPastDues: filterMonthMap(b.customPastDues),
        extraOut: filterMonthMap(b.extraOut),
        extraIn: filterMonthMap(b.extraIn),
        manualDueCollected: filterMonthMap(b.manualDueCollected),
        ...(pastTerms !== undefined ? { v16Terms: pastTerms } : {}),
        ...(pastLocks !== undefined ? { v16InterestLocks: pastLocks } : {})
    };
    const ledger = computeBorrowerLedger(virtualBorrower, cutYm, { asOfIso: cutDate });
    return {
        valid: true,
        existed: true,
        wasClosed,
        cutDate,
        cutYm,
        borrowerId: b.id,
        name: b.name || "ग्राहक",
        principalPaise: wasClosed ? 0n : prinP,
        principal: wasClosed ? 0 : paiseToRupees(prinP),
        monthlyInterestPaise: ledger.monthlyInterestPaise,
        monthlyInterest: ledger.monthlyInterest,
        interestPaidTillDatePaise: interestPaidTillDateP,
        interestPaidTillDate: paiseToRupees(interestPaidTillDateP),
        pendingAsOfMonthPaise: ledger.totalPayablePaise,
        pendingAsOfMonth: ledger.totalPayable
    };
}
export function inspectPortfolioAtDate(targetIso) {
    const chk = parseStrictDate(targetIso);
    if (!chk.valid)
        return { valid: false, error: chk.error };
    const cutDate = chk.iso;
    const cutYm = cutDate.slice(0, 7);
    const { borrowers, udhaari } = getState();
    let activeCount = 0;
    let closedCount = 0;
    let totalPrincipalP = 0n;
    let expectedMonthlyIntP = 0n;
    let totalInterestCollectedTillDateP = 0n;
    let pendingAsOfMonthP = 0n;
    const accountSnapshots = [];
    (borrowers || []).forEach((b) => {
        if (!b || b.isDeleted)
            return;
        const res = inspectBorrowerAtDate(b, cutDate);
        if (!res.valid || !res.existed)
            return;
        if (res.wasClosed)
            closedCount += 1;
        else
            activeCount += 1;
        totalPrincipalP += res.principalPaise;
        expectedMonthlyIntP += res.monthlyInterestPaise;
        totalInterestCollectedTillDateP += res.interestPaidTillDatePaise;
        pendingAsOfMonthP += res.pendingAsOfMonthPaise;
        accountSnapshots.push(res);
    });
    let udActiveCount = 0;
    let udGivenP = 0n;
    let udReturnedTillDateP = 0n;
    let udRemainingP = 0n;
    (udhaari || []).forEach((u) => {
        if (!u || u.isDeleted)
            return;
        const gDate = toIsoDateOnly(u.givenDate) || (extractYm(u.givenYm) ? `${extractYm(u.givenYm)}-01` : "");
        if (gDate && gDate > cutDate)
            return;
        const totalAmtP = toPaise(u.amount || 0);
        const adds = Array.isArray(u.additions) ? u.additions : [];
        let amtP = totalAmtP;
        if (adds.length) {
            let totalAddP = 0n;
            let addTillDateP = 0n;
            adds.forEach((a) => {
                if (!a)
                    return;
                const aP = toPaise(a.amount || 0);
                if (aP <= 0n)
                    return;
                totalAddP += aP;
                const ad = toIsoDateOnly(a.date || a.ts);
                if (!ad || ad <= cutDate)
                    addTillDateP += aP;
            });
            const baseP = u.originalAmount !== undefined && u.originalAmount !== null && String(u.originalAmount) !== ""
                ? toPaise(u.originalAmount)
                : (totalAmtP > totalAddP ? totalAmtP - totalAddP : 0n);
            amtP = baseP + addTillDateP;
        }
        let paidTillDateP = 0n;
        const pays = Array.isArray(u.payments) ? u.payments : [];
        if (pays.length) {
            pays.forEach((p) => {
                const pd = toIsoDateOnly(p?.date || p?.ts);
                if (!pd || pd <= cutDate) {
                    const rawNum = Number(p?.amount || 0);
                    if (Number.isFinite(rawNum)) {
                        paidTillDateP += rawNum < 0 ? -toPaise(-rawNum) : toPaise(rawNum);
                    }
                }
            });
            if (paidTillDateP < 0n)
                paidTillDateP = 0n;
        }
        else if (u.returnedDate && toIsoDateOnly(u.returnedDate) <= cutDate) {
            paidTillDateP = toPaise(u.paidAmount || 0);
        }
        const convDate = toIsoDateOnly(u.convertedAt);
        const wasConverted = Boolean(u.convertedToBorrowerId && (!convDate || convDate <= cutDate));
        const remP = wasConverted ? 0n : (amtP > paidTillDateP ? amtP - paidTillDateP : 0n);
        if (remP > 0n)
            udActiveCount += 1;
        udGivenP += amtP;
        udReturnedTillDateP += paidTillDateP;
        udRemainingP += remP;
    });
    return {
        valid: true,
        cutDate,
        cutYm,
        activeCount,
        closedCount,
        totalPrincipal: paiseToRupees(totalPrincipalP),
        expectedMonthlyInterest: paiseToRupees(expectedMonthlyIntP),
        totalInterestCollectedTillDate: paiseToRupees(totalInterestCollectedTillDateP),
        pendingAsOfMonth: paiseToRupees(pendingAsOfMonthP),
        udhaari: {
            activeCount: udActiveCount,
            totalGiven: paiseToRupees(udGivenP),
            totalReturnedTillDate: paiseToRupees(udReturnedTillDateP),
            totalRemaining: paiseToRupees(udRemainingP)
        },
        accounts: accountSnapshots.sort((a, c) => c.principal - a.principal)
    };
}
