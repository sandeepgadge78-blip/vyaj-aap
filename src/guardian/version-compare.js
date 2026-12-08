// व्याज Infinity X - Smart Version Comparison (अपडेटपूर्वी आणि नंतरच्या हिशोबाची पैशा-पैशाची तुलना) (src-ts/guardian/version-compare.ts)
import { getState, getUnifiedMonthReport } from "../core/store.js";
import { toPaise, paiseToRupees } from "../core/ledger-v16.js";
const BASELINE_KEY = "vyaj_infinity_version_baseline_v1";
function getBaselineKey() {
    const uid = getState().user?.uid;
    return uid ? `${BASELINE_KEY}:${uid}` : BASELINE_KEY;
}
export function captureVersionBaseline(label = "अपडेटपूर्वीचा Snapshot", forceYm) {
    const r = getUnifiedMonthReport(forceYm);
    const perAccount = {};
    r.rows.forEach(({ b, ledger }) => {
        if (!b.id)
            return;
        perAccount[b.id] = {
            name: b.name || "ग्राहक",
            principal: ledger.principal,
            monthlyInterest: ledger.monthlyInterest,
            collected: ledger.collectedInMonth,
            pastDue: ledger.pastDue || 0,
            wallet: ledger.walletBalance || 0,
            pending: ledger.totalPayable,
            status: ledger.isClosed ? "closed" : ledger.status
        };
    });
    const baseline = {
        label,
        savedAt: new Date().toISOString(),
        ym: r.ym,
        summary: { ...r.summary },
        udhaari: {
            count: r.udhaari.rows.length,
            totalGiven: r.udhaari.totalGiven,
            totalReturned: r.udhaari.totalReturned,
            totalRemaining: r.udhaari.totalRemaining
        },
        perAccount
    };
    try {
        localStorage.setItem(getBaselineKey(), JSON.stringify(baseline));
    }
    catch { }
    return baseline;
}
export function getSavedBaseline() {
    try {
        const uid = getState().user?.uid;
        const raw = uid
            ? localStorage.getItem(getBaselineKey())
            : (localStorage.getItem(BASELINE_KEY) || null);
        return JSON.parse(raw || "null");
    }
    catch {
        return null;
    }
}
export function compareWithBaseline() {
    const before = getSavedBaseline();
    if (!before) {
        return { hasBaseline: false, message: "तुलनेसाठी आधी 'Baseline जतन करा' दाबा." };
    }
    const afterReport = getUnifiedMonthReport(before.ym);
    const sBefore = before.summary || {};
    const sAfter = afterReport.summary || {};
    const diffMetric = (key, labelMr, isMoney = true) => {
        const bVal = Number(sBefore[key] || 0);
        const aVal = Number(sAfter[key] || 0);
        const delta = isMoney
            ? paiseToRupees(toPaise(aVal) - toPaise(bVal))
            : aVal - bVal;
        return { key, labelMr, before: bVal, after: aVal, delta, matched: delta === 0, isMoney };
    };
    const metrics = [
        diffMetric("activeCount", "सक्रिय खाती", false),
        diffMetric("totalPrincipal", "एकूण मुद्दल", true),
        diffMetric("expectedInterest", "मासिक अपेक्षित व्याज", true),
        diffMetric("collectedInterest", "जमा व्याज", true),
        diffMetric("totalPending", "एकूण बाकी व्याज", true)
    ];
    const udBeforeRem = Number(before.udhaari?.totalRemaining || 0);
    const udAfterRem = Number(afterReport.udhaari?.totalRemaining || 0);
    const udDelta = paiseToRupees(toPaise(udAfterRem) - toPaise(udBeforeRem));
    metrics.push({
        key: "totalRemaining",
        labelMr: "स्वतंत्र उधारी बाकी",
        before: udBeforeRem,
        after: udAfterRem,
        delta: udDelta,
        matched: udDelta === 0,
        isMoney: true
    });
    const changedAccounts = [];
    const afterMap = new Map();
    afterReport.rows.forEach(({ b, ledger }) => {
        if (!b.id)
            return;
        afterMap.set(b.id, {
            name: b.name || "ग्राहक",
            principal: ledger.principal,
            monthlyInterest: ledger.monthlyInterest,
            collected: ledger.collectedInMonth,
            pastDue: ledger.pastDue || 0,
            wallet: ledger.walletBalance || 0,
            pending: ledger.totalPayable,
            status: ledger.isClosed ? "closed" : ledger.status
        });
    });
    const beforeAccounts = before.perAccount || {};
    const allIds = new Set([...Object.keys(beforeAccounts), ...afterMap.keys()]);
    allIds.forEach((id) => {
        const bAcc = beforeAccounts[id];
        const aAcc = afterMap.get(id);
        if (!bAcc && aAcc) {
            changedAccounts.push({ id, name: aAcc.name, change: "नवीन खाते जोडले गेले" });
        }
        else if (bAcc && !aAcc) {
            changedAccounts.push({ id, name: bAcc.name, change: "खाते डिलीट / काढले गेले" });
        }
        else if (bAcc && aAcc) {
            const pDiff = paiseToRupees(toPaise(aAcc.principal) - toPaise(bAcc.principal));
            const cDiff = paiseToRupees(toPaise(aAcc.collected || 0) - toPaise(bAcc.collected || 0));
            const dDiff = paiseToRupees(toPaise(aAcc.pending) - toPaise(bAcc.pending));
            const wDiff = paiseToRupees(toPaise(aAcc.wallet || 0) - toPaise(bAcc.wallet || 0));
            if (pDiff !== 0 || cDiff !== 0 || dDiff !== 0 || wDiff !== 0) {
                const parts = [];
                if (pDiff !== 0)
                    parts.push(`मुद्दल: ${pDiff > 0 ? "+" : ""}₹${pDiff}`);
                if (cDiff !== 0)
                    parts.push(`जमा: ${cDiff > 0 ? "+" : ""}₹${cDiff}`);
                if (dDiff !== 0)
                    parts.push(`बाकी: ${dDiff > 0 ? "+" : ""}₹${dDiff}`);
                if (wDiff !== 0)
                    parts.push(`वॉलेट: ${wDiff > 0 ? "+" : ""}₹${wDiff}`);
                changedAccounts.push({
                    id,
                    name: aAcc.name,
                    change: parts.join(" | ")
                });
            }
        }
    });
    const allMatched = metrics.every((m) => m.matched) && changedAccounts.length === 0;
    return {
        hasBaseline: true,
        ym: before.ym,
        baselineLabel: before.label,
        baselineSavedAt: before.savedAt,
        allMatched,
        metrics,
        changedAccounts
    };
}
