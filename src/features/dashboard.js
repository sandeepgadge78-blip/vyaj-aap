// व्याज Infinity X - Compact Enterprise 360 Dashboard (Lucide Vector Icons + Zero-Load Memoization + Custom Layout + Business Health Score + Dual-Ring Split + Day Summary) (src-ts/features/dashboard.ts)
import { getState, setState, getUnifiedMonthReport } from "../core/store.js";
import { getOperatingMode, setOperatingMode, isFeatureEnabled } from "../core/feature-flags.js";
import { formatRupeesInr, formatPaiseInr, divRoundHalfUp, fmtYmMr, getIstTodayIso, getIstParts, parseStrictDate, toPaise, paiseToRupees } from "../core/ledger-v16.js";
import { getLastBackupMeta, getWeeklyBackupReminderState, dismissWeeklyBackupReminder } from "../data/backup-vault.js";
import { saveUnifiedPromises } from "../data/borrowers-repo.js";
import { computeCustomerRisk } from "./analytics-pro.js";
import { getDashboardLayout, computeBusinessHealthScore } from "./smart-suite.js";
import { esc, fmtDateShort, cleanMobile, triggerCall, openWhatsApp, openModal, closeModal, buildRingSvg, showToast, openPromptDialog, printPureWhiteA4 } from "../ui/dom-utils.js";
import { svgIcon } from "../ui/icons.js";
let promiseExpanded = false;
let promiseTab = "today";
let lastDashSig = "";
let pendingModalTab = "current";
let pendingSearch = "";
let daySummaryDateIso = "";
let dayModalTab = "all";
let daySearch = "";
// Zero-Load Memoization Cache (सर्च टाइप करताना Risk / Health / Promises पुन्हा मोजू नका)
let derivedCacheReportRef = null;
let derivedCacheMetaKey = "";
let derivedCacheVal = null;
function getMemoizedDashboardMetrics(st, report, bkMeta, todayIso) {
    const metaKey = `${todayIso}|${st.ui.pendingOfflineCount}|${bkMeta?.ts || 0}`;
    if (derivedCacheReportRef === report && derivedCacheMetaKey === metaKey && derivedCacheVal) {
        return derivedCacheVal;
    }
    const promises = collectPromiseBuckets(report);
    const health = computeBusinessHealthScore(st, report);
    const dueUdhaari = report.udhaari.rows.filter((u) => !u.isFull && !u.isConverted && u.promiseDate && u.promiseDate <= todayIso);
    const dueUdSum = dueUdhaari.reduce((acc, u) => acc + u.remP, 0n);
    let highRiskCount = 0;
    (report.rows || []).forEach(({ b, ledger }) => {
        if (ledger.isClosed)
            return;
        if (computeCustomerRisk(b, ledger, todayIso).level === "high")
            highRiskCount += 1;
    });
    derivedCacheReportRef = report;
    derivedCacheMetaKey = metaKey;
    derivedCacheVal = { promises, health, dueUdhaari, dueUdSum, highRiskCount };
    return derivedCacheVal;
}
// कोणतीही तारीख किंवा UTC Timestamp अचूक IST तारखेत (YYYY-MM-DD) रूपांतरित करा
function toIstDateIso(val) {
    if (!val)
        return "";
    try {
        if (typeof val === "object" && val !== null) {
            const rec = val;
            if (typeof rec.toDate === "function")
                return getIstParts(rec.toDate()).isoDate;
            if (typeof rec.seconds === "number")
                return getIstParts(new Date(rec.seconds * 1000)).isoDate;
        }
        if (typeof val === "number" && val > 100000000000) {
            return getIstParts(new Date(val)).isoDate;
        }
        const s = String(val).trim();
        if (!s)
            return "";
        const strict = parseStrictDate(s);
        if (strict.valid)
            return strict.iso;
        if (s.includes("T") || s.endsWith("Z")) {
            const d = new Date(s);
            if (!Number.isNaN(d.getTime()))
                return getIstParts(d).isoDate;
        }
    }
    catch { /* ignore */ }
    return "";
}
// दिलेल्या तारखेत दिवस मागे किंवा पुढे करा
function shiftIsoDate(iso, deltaDays) {
    const p = parseStrictDate(iso);
    if (!p.valid)
        return getIstTodayIso(0);
    const d = new Date(p.utcMs + deltaDays * 86400000);
    const y = d.getUTCFullYear();
    const m = String(d.getUTCMonth() + 1).padStart(2, "0");
    const day = String(d.getUTCDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
}
function formatIstTimeShort(val) {
    if (!val)
        return "";
    try {
        const isObj = typeof val === "object" && val !== null;
        const s = isObj ? "" : String(val).trim();
        if (!isObj && typeof val !== "number" && !s.includes("T") && !s.endsWith("Z"))
            return "";
        const rec = val;
        const d = isObj && typeof rec.toDate === "function"
            ? rec.toDate()
            : (isObj && typeof rec.seconds === "number" ? new Date(rec.seconds * 1000) : new Date(val));
        if (Number.isNaN(d.getTime()))
            return "";
        return d.toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit", hour12: true });
    }
    catch {
        return "";
    }
}
function pickFirstDefined(...vals) {
    for (const v of vals) {
        if (v !== undefined && v !== null && String(v).trim() !== "")
            return v;
    }
    return 0;
}
// निवडलेल्या तारखेच्या सर्व नोंदी गोळा करा (Read-Only, Reversal वगळून)
function collectDaySummary(st, requestedIso) {
    const chk = parseStrictDate(requestedIso);
    const targetIso = chk.valid ? chk.iso : getIstTodayIso(0);
    const items = [];
    let inCashP = 0n;
    let outCashP = 0n;
    let interestInP = 0n;
    let prinRedInP = 0n;
    let udRetInP = 0n;
    let otherInP = 0n;
    let newAccOutP = 0n;
    let extraPrinOutP = 0n;
    let udGivenOutP = 0n;
    let nonCashP = 0n;
    try {
        const borrowers = (st.borrowers || []).filter((b) => b && !b.isDeleted);
        const bulkBuckets = new Map();
        borrowers.forEach((b) => {
            const slot = String(b.createdAt || "").slice(0, 15);
            if (slot)
                bulkBuckets.set(slot, (bulkBuckets.get(slot) || 0) + 1);
        });
        borrowers.forEach((b) => {
            const bName = b.name || "ग्राहक";
            const bId = b.id || "";
            // १. नवीन खाते (उधारीमधून वर्ग केलेले खाते रोख खर्च म्हणून दुहेरी मोजू नका)
            const loanIso = toIstDateIso(b.loanDate);
            const createdIso = toIstDateIso(b.createdAt);
            const slot = String(b.createdAt || "").slice(0, 15);
            const isBulk = Boolean(slot && (bulkBuckets.get(slot) || 0) >= 6);
            const isNewOnDate = loanIso
                ? (loanIso === targetIso && (!isBulk || Boolean(b.isManualNew) || loanIso !== createdIso))
                : (createdIso === targetIso && !isBulk);
            if (isNewOnDate) {
                const initP = toPaise(pickFirstDefined(b.v17OpeningPrincipal, b.originalPrincipal, b.principal));
                if (initP > 0n) {
                    if (b.convertedFromUdhaariId) {
                        nonCashP += initP;
                        items.push({
                            dir: "noncash",
                            tag: "उधारी वर्ग (रोख नाही)",
                            borrowerId: bId,
                            name: bName,
                            amount: paiseToRupees(initP),
                            time: createdIso === targetIso ? formatIstTimeShort(b.createdAt) : "",
                            sortKey: String(createdIso === targetIso ? (b.createdAt || b.loanDate || "") : (b.loanDate || "")),
                            note: `उधारीमधून व्याज खात्यात वर्ग • दर: ${b.rate || 0}%`
                        });
                    }
                    else {
                        outCashP += initP;
                        newAccOutP += initP;
                        items.push({
                            dir: "out",
                            tag: "नवीन खाते",
                            borrowerId: bId,
                            name: bName,
                            amount: paiseToRupees(initP),
                            time: createdIso === targetIso ? formatIstTimeShort(b.createdAt) : "",
                            sortKey: String(createdIso === targetIso ? (b.createdAt || b.loanDate || "") : (b.loanDate || "")),
                            note: `दर: ${b.rate || 0}%${b.guarantor ? ` • ${b.guarantor}` : ""}`
                        });
                    }
                }
            }
            // २. व्याज जमा (रद्द Reset नोंदी वगळून) + पावती दुरुस्ती
            (Array.isArray(b.paymentHistory) ? b.paymentHistory : []).forEach((p) => {
                if (!p || p.isReversed || p.type === "PAYMENT_REVERSAL" || toIstDateIso(p.date) !== targetIso)
                    return;
                const amtP = toPaise(p.amount || 0);
                if (amtP <= 0n)
                    return;
                const isWalletApply = String(p.mode || "").toLowerCase() === "advance wallet";
                if (isWalletApply) {
                    nonCashP += amtP;
                    items.push({
                        dir: "noncash",
                        tag: "वॉलेट लागू (रोख नाही)",
                        borrowerId: bId,
                        name: bName,
                        amount: paiseToRupees(amtP),
                        time: formatIstTimeShort(p.date),
                        sortKey: String(p.date || ""),
                        note: p.note || `${p.ym || ""} वॉलेटमधून व्याज जमा`
                    });
                }
                else {
                    inCashP += amtP;
                    interestInP += amtP;
                    items.push({
                        dir: "in",
                        tag: "व्याज जमा",
                        borrowerId: bId,
                        name: bName,
                        amount: paiseToRupees(amtP),
                        time: formatIstTimeShort(p.date),
                        sortKey: String(p.date || ""),
                        note: `${p.mode ? `[${p.mode}] ` : ""}${p.note || ""}`.trim()
                    });
                }
            });
            (Array.isArray(b.receiptCorrections) ? b.receiptCorrections : []).forEach((c) => {
                if (!c || c.isReversed || toIstDateIso(c.correctedAt || c.date) !== targetIso)
                    return;
                const dNum = Number(c.delta || 0);
                if (!Number.isFinite(dNum) || dNum === 0)
                    return;
                const absP = toPaise(Math.abs(dNum));
                if (absP <= 0n)
                    return;
                if (dNum > 0) {
                    inCashP += absP;
                    interestInP += absP;
                    items.push({
                        dir: "in",
                        tag: "पावती दुरुस्ती (+)",
                        borrowerId: bId,
                        name: bName,
                        amount: paiseToRupees(absP),
                        time: formatIstTimeShort(c.correctedAt || c.date),
                        sortKey: String(c.correctedAt || c.date || ""),
                        note: c.reason || "पावती वाढ दुरुस्ती"
                    });
                }
                else {
                    inCashP = inCashP >= absP ? inCashP - absP : 0n;
                    interestInP = interestInP >= absP ? interestInP - absP : 0n;
                    items.push({
                        dir: "out",
                        tag: "पावती दुरुस्ती (-)",
                        borrowerId: bId,
                        name: bName,
                        amount: paiseToRupees(absP),
                        time: formatIstTimeShort(c.correctedAt || c.date),
                        sortKey: String(c.correctedAt || c.date || ""),
                        note: c.reason || "पावती कपात दुरुस्ती"
                    });
                }
            });
            // ३. अतिरिक्त मुद्दल / चक्रवाढ / मुद्दल परत (principalHistory सह सिंक)
            const seenPrinKeys = new Set();
            (Array.isArray(b.extraPrincipals) ? b.extraPrincipals : []).forEach((ev) => {
                if (!ev)
                    return;
                const evIso = toIstDateIso(ev.date);
                const amtP = toPaise(ev.amount || 0);
                if (amtP <= 0n)
                    return;
                seenPrinKeys.add(`ADD|${evIso}|${amtP}`);
                if (evIso !== targetIso)
                    return;
                const isComp = Boolean(ev.isCompound || String(ev.note || "").includes("चक्रवाढ"));
                if (isComp) {
                    nonCashP += amtP;
                    items.push({
                        dir: "noncash",
                        tag: "चक्रवाढ (रोख नाही)",
                        borrowerId: bId,
                        name: bName,
                        amount: paiseToRupees(amtP),
                        time: formatIstTimeShort(ev.date),
                        sortKey: String(ev.date || ""),
                        note: ev.note || "थकीत व्याज मुद्दलात जोडले"
                    });
                }
                else {
                    outCashP += amtP;
                    extraPrinOutP += amtP;
                    items.push({
                        dir: "out",
                        tag: "अतिरिक्त मुद्दल",
                        borrowerId: bId,
                        name: bName,
                        amount: paiseToRupees(amtP),
                        time: formatIstTimeShort(ev.date),
                        sortKey: String(ev.date || ""),
                        note: ev.note || "अतिरिक्त मुद्दल दिले"
                    });
                }
            });
            // ४. मुद्दल परत
            (Array.isArray(b.principalReductions) ? b.principalReductions : []).forEach((ev) => {
                if (!ev)
                    return;
                const evIso = toIstDateIso(ev.date);
                const amtP = toPaise(ev.amount || 0);
                if (amtP <= 0n)
                    return;
                seenPrinKeys.add(`SUB|${evIso}|${amtP}`);
                if (evIso !== targetIso)
                    return;
                inCashP += amtP;
                prinRedInP += amtP;
                items.push({
                    dir: "in",
                    tag: "मुद्दल परत",
                    borrowerId: bId,
                    name: bName,
                    amount: paiseToRupees(amtP),
                    time: formatIstTimeShort(ev.date),
                    sortKey: String(ev.date || ""),
                    note: ev.note || "मुद्दल परत जमा"
                });
            });
            (Array.isArray(b.principalHistory) ? b.principalHistory : []).forEach((ev) => {
                if (!ev)
                    return;
                const rawAmt = Number(ev.delta ?? ev.amount ?? 0);
                if (!Number.isFinite(rawAmt) || rawAmt === 0)
                    return;
                const evIso = toIstDateIso(ev.date);
                const absP = toPaise(Math.abs(rawAmt));
                if (absP <= 0n)
                    return;
                const isRed = ev.type === "SUB" || ev.type === "RED" || ev.type === "REDUCTION" || rawAmt < 0;
                const sig = `${isRed ? "SUB" : "ADD"}|${evIso}|${absP}`;
                if (seenPrinKeys.has(sig) || evIso !== targetIso)
                    return;
                seenPrinKeys.add(sig);
                if (isRed) {
                    inCashP += absP;
                    prinRedInP += absP;
                    items.push({
                        dir: "in",
                        tag: "मुद्दल परत",
                        borrowerId: bId,
                        name: bName,
                        amount: paiseToRupees(absP),
                        time: formatIstTimeShort(ev.date),
                        sortKey: String(ev.date || ""),
                        note: ev.note || "मुद्दल परत जमा"
                    });
                }
                else {
                    outCashP += absP;
                    extraPrinOutP += absP;
                    items.push({
                        dir: "out",
                        tag: "अतिरिक्त मुद्दल",
                        borrowerId: bId,
                        name: bName,
                        amount: paiseToRupees(absP),
                        time: formatIstTimeShort(ev.date),
                        sortKey: String(ev.date || ""),
                        note: ev.note || "अतिरिक्त मुद्दल दिले"
                    });
                }
            });
            // ५. खाते बंद सेटलमेंट
            if (b.accountStatus === "closed" && b.settlement) {
                const settle = b.settlement;
                const setIso = toIstDateIso(settle.closedAt || settle.date);
                const amtP = toPaise(settle.amount || 0);
                if (setIso === targetIso && amtP > 0n) {
                    inCashP += amtP;
                    otherInP += amtP;
                    items.push({
                        dir: "in",
                        tag: "खाते बंद सेटलमेंट",
                        borrowerId: bId,
                        name: bName,
                        amount: paiseToRupees(amtP),
                        time: formatIstTimeShort(settle.closedAt),
                        sortKey: String(settle.closedAt || settle.date || ""),
                        note: settle.note || "खाते बंद रक्कम जमा"
                    });
                }
            }
            // ६. थेट अ‍ॅडव्हान्स वॉलेट जमा
            const wTxs = Array.isArray(b.v16AdvanceWallet?.transactions) ? b.v16AdvanceWallet.transactions : [];
            wTxs.forEach((tx) => {
                if (!tx || tx.type !== "credit")
                    return;
                if (String(tx.note || "").includes("मधून एक्स्ट्रा अ‍ॅडव्हान्स वॉलेटमध्ये जमा"))
                    return;
                if (toIstDateIso(tx.ts || tx.date) !== targetIso)
                    return;
                const amtP = toPaise(tx.amount || 0);
                if (amtP <= 0n)
                    return;
                inCashP += amtP;
                otherInP += amtP;
                items.push({
                    dir: "in",
                    tag: "अ‍ॅडव्हान्स वॉलेट जमा",
                    borrowerId: bId,
                    name: bName,
                    amount: paiseToRupees(amtP),
                    time: formatIstTimeShort(tx.ts),
                    sortKey: String(tx.ts || tx.date || ""),
                    note: tx.note || "वॉलेट जमा"
                });
            });
        });
        // ७. स्वतंत्र उधारी नोंदी (सुरुवातीची रक्कम, Top-up वाढ व पावती दुरुस्तीसह)
        (st.udhaari || []).forEach((u) => {
            if (!u || u.isDeleted)
                return;
            const uName = u.name || "व्यक्ती";
            const adds = Array.isArray(u.additions) ? u.additions : [];
            const addSumP = adds.reduce((s, a) => s + toPaise(a?.amount || 0), 0n);
            if (toIstDateIso(u.givenDate) === targetIso) {
                const totalP = toPaise(u.amount || 0);
                const origP = u.originalAmount !== undefined && u.originalAmount !== null && String(u.originalAmount).trim() !== ""
                    ? toPaise(u.originalAmount)
                    : (totalP >= addSumP ? totalP - addSumP : totalP);
                if (origP > 0n) {
                    outCashP += origP;
                    udGivenOutP += origP;
                    items.push({
                        dir: "out",
                        tag: "उधारी दिली",
                        borrowerId: "",
                        name: uName,
                        amount: paiseToRupees(origP),
                        time: formatIstTimeShort(u.createdAt),
                        sortKey: String(u.createdAt || u.givenDate || ""),
                        note: u.promiseDate ? `वायदा: ${fmtDateShort(u.promiseDate)}` : String(u.note || "")
                    });
                }
            }
            adds.forEach((a) => {
                if (!a || toIstDateIso(a.date || a.ts) !== targetIso)
                    return;
                const aP = toPaise(a.amount || 0);
                if (aP <= 0n)
                    return;
                outCashP += aP;
                udGivenOutP += aP;
                items.push({
                    dir: "out",
                    tag: "उधारी वाढ (Top-Up)",
                    borrowerId: "",
                    name: uName,
                    amount: paiseToRupees(aP),
                    time: formatIstTimeShort(a.ts || a.date),
                    sortKey: String(a.ts || a.date || ""),
                    note: a.note || "दुसऱ्यांदा उधारी दिले"
                });
            });
            const pays = Array.isArray(u.payments) ? u.payments : [];
            if (pays.length) {
                pays.forEach((p) => {
                    if (!p || toIstDateIso(p.date || p.ts) !== targetIso)
                        return;
                    const rawNum = Number(p.amount || 0);
                    if (!Number.isFinite(rawNum) || rawNum === 0)
                        return;
                    if (rawNum < 0) {
                        const absP = toPaise(-rawNum);
                        inCashP = inCashP >= absP ? inCashP - absP : 0n;
                        udRetInP = udRetInP >= absP ? udRetInP - absP : 0n;
                        items.push({
                            dir: "out",
                            tag: "उधारी पावती दुरुस्ती (-)",
                            borrowerId: "",
                            name: uName,
                            amount: paiseToRupees(absP),
                            time: formatIstTimeShort(p.ts || p.date),
                            sortKey: String(p.ts || p.date || ""),
                            note: p.note || "पावती दुरुस्ती कपात"
                        });
                        return;
                    }
                    const pP = toPaise(rawNum);
                    if (pP <= 0n)
                        return;
                    inCashP += pP;
                    udRetInP += pP;
                    items.push({
                        dir: "in",
                        tag: "उधारी परत",
                        borrowerId: "",
                        name: uName,
                        amount: paiseToRupees(pP),
                        time: formatIstTimeShort(p.ts || p.date),
                        sortKey: String(p.ts || p.date || ""),
                        note: p.note || "उधारी परत जमा"
                    });
                });
            }
            else if (toIstDateIso(u.returnedDate) === targetIso) {
                const pP = toPaise(u.paidAmount || 0);
                if (pP > 0n) {
                    inCashP += pP;
                    udRetInP += pP;
                    items.push({
                        dir: "in",
                        tag: "उधारी परत",
                        borrowerId: "",
                        name: uName,
                        amount: paiseToRupees(pP),
                        time: formatIstTimeShort(u.updatedAt),
                        sortKey: String(u.updatedAt || u.returnedDate || ""),
                        note: String(u.note || "उधारी परत जमा")
                    });
                }
            }
        });
        items.sort((a, b) => String(b.sortKey).localeCompare(String(a.sortKey)));
    }
    catch (err) {
        console.warn("Day Summary Error:", err);
    }
    return {
        targetIso,
        items,
        totals: {
            inCash: paiseToRupees(inCashP),
            outCash: paiseToRupees(outCashP),
            interestIn: paiseToRupees(interestInP),
            prinRedIn: paiseToRupees(prinRedInP),
            udRetIn: paiseToRupees(udRetInP),
            otherIn: paiseToRupees(otherInP),
            newAccOut: paiseToRupees(newAccOutP),
            extraPrinOut: paiseToRupees(extraPrinOutP),
            udGivenOut: paiseToRupees(udGivenOutP),
            nonCash: paiseToRupees(nonCashP)
        }
    };
}
// दिवसाचा सारांश मोडल
export function openTodaySummaryModal(actions = {}, initialDateIso = "") {
    const initChk = parseStrictDate(initialDateIso);
    daySummaryDateIso = initChk.valid ? initChk.iso : getIstTodayIso(0);
    dayModalTab = "all";
    daySearch = "";
    const renderInner = () => {
        const st = getState();
        const hide = st.ui.hideAmounts;
        const todayIso = getIstTodayIso(0);
        const data = collectDaySummary(st, daySummaryDateIso);
        const t = data.totals;
        const isToday = data.targetIso === todayIso;
        const q = daySearch.trim().toLowerCase();
        const inList = data.items.filter((x) => x.dir === "in");
        const outList = data.items.filter((x) => x.dir === "out");
        const base = dayModalTab === "in" ? inList : dayModalTab === "out" ? outList : data.items;
        const filtered = base.filter((x) => !q || `${x.name} ${x.tag} ${x.note}`.toLowerCase().includes(q));
        const rowsHtml = filtered.length
            ? filtered.map((x) => {
                const isOut = x.dir === "out";
                const isNonCash = x.dir === "noncash";
                const borderCol = isNonCash ? "var(--warn)" : isOut ? "var(--gold)" : "var(--accent-2)";
                const amtCol = isNonCash ? "var(--warn)" : isOut ? "var(--gold)" : "var(--accent-2)";
                const flowPrefix = isNonCash ? "" : isOut ? "दिले " : "आले ";
                return `
            <div class="meta-box" style="margin-bottom:6px; border-left:3px solid ${borderCol};">
              <div class="row-between">
                <div style="min-width:0;">
                  <div style="font-weight:800; font-size:0.84rem;">${esc(x.name)}</div>
                  <div class="muted" style="font-size:0.7rem; margin-top:2px;">
                    ${esc(x.tag)}${x.time ? ` • ${esc(x.time)}` : ""}
                  </div>
                  ${x.note ? `<div class="muted" style="font-size:0.68rem; margin-top:2px;">${esc(x.note)}</div>` : ""}
                </div>
                <strong style="color:${amtCol}; font-size:0.9rem; white-space:nowrap;">${flowPrefix}${formatRupeesInr(x.amount, hide)}</strong>
              </div>
              ${x.borrowerId ? `
                <div class="row" style="margin-top:6px;">
                  <button type="button" class="warn xs" data-ts-jump="${esc(x.borrowerId)}">कार्ड पहा</button>
                </div>
              ` : ""}
            </div>
          `;
            }).join("")
            : `<div class="muted" style="text-align:center; padding:18px;">${esc(fmtDateShort(data.targetIso))} रोजी या विभागात कोणतीही नोंद नाही.</div>`;
        const html = `
      <div class="modal-head">
        <div>
          <h3>${svgIcon("calendar", 16)} दिवसाचा सारांश (${esc(fmtDateShort(data.targetIso))})${isToday ? ` <span class="badge paid">आज</span>` : ""}</h3>
          <div class="muted" style="font-size:0.7rem;">एकूण नोंदी: <strong>${data.items.length}</strong></div>
        </div>
        <div class="row" style="gap:5px;">
          <button type="button" class="primary xs btn-ic-row" id="tsPdfBtn">${svgIcon("printer", 12)} PDF</button>
          <button type="button" class="xs" id="tsCloseBtn">बंद</button>
        </div>
      </div>

      <div class="meta-box" style="margin-bottom:8px; padding:7px 8px;">
        <div class="row" style="gap:6px; align-items:center;">
          <button type="button" class="xs" id="tsPrevDayBtn" title="आधीचा दिवस">◀</button>
          <input type="date" id="tsDateInp" value="${esc(data.targetIso)}" max="${esc(todayIso)}" style="flex:1; min-width:0; padding:6px 8px; border-radius:8px; border:1px solid rgba(148,163,184,0.35); background:rgba(15,23,42,0.25); color:inherit; color-scheme:dark; font-weight:700; font-size:0.82rem;" />
          <button type="button" class="xs" id="tsNextDayBtn" title="पुढचा दिवस" ${data.targetIso >= todayIso ? "disabled style='opacity:0.45;'" : ""}>▶</button>
          ${!isToday ? `<button type="button" class="primary xs" id="tsTodayBtn">आज</button>` : ""}
        </div>
      </div>

      <div class="grid-2" style="margin-bottom:8px;">
        <div class="meta-box">
          <div class="muted" style="font-size:0.68rem;">आलेले रोख पैसे</div>
          <div class="ok" style="font-size:1rem; font-weight:900;">${formatRupeesInr(t.inCash, hide)}</div>
          <div class="muted" style="font-size:0.64rem;">व्याज: ${formatRupeesInr(t.interestIn, hide)} • मुद्दल: ${formatRupeesInr(t.prinRedIn, hide)} • उधारी: ${formatRupeesInr(t.udRetIn, hide)}</div>
        </div>
        <div class="meta-box">
          <div class="muted" style="font-size:0.68rem;">दिलेले रोख पैसे</div>
          <div class="gold-text" style="font-size:1rem; font-weight:900;">${formatRupeesInr(t.outCash, hide)}</div>
          <div class="muted" style="font-size:0.64rem;">नवीन: ${formatRupeesInr(t.newAccOut, hide)} • अति.: ${formatRupeesInr(t.extraPrinOut, hide)} • उधारी: ${formatRupeesInr(t.udGivenOut, hide)}</div>
        </div>
      </div>

      ${t.nonCash > 0 ? `<div class="meta-box" style="margin-bottom:8px; font-size:0.72rem;">चक्रवाढ / वॉलेट लागू (रोख नाही): <strong class="warn-text">${formatRupeesInr(t.nonCash, hide)}</strong></div>` : ""}

      <div class="tab-row-3">
        <button type="button" class="seg-btn ${dayModalTab === "all" ? "is-active" : ""}" data-tstab="all">सर्व (${data.items.length})</button>
        <button type="button" class="seg-btn ${dayModalTab === "in" ? "is-active" : ""}" data-tstab="in">आलेले (${inList.length})</button>
        <button type="button" class="seg-btn ${dayModalTab === "out" ? "is-active" : ""}" data-tstab="out">दिलेले (${outList.length})</button>
      </div>

      <input type="text" id="tsSearchInp" class="search-input" value="${esc(daySearch)}" placeholder="नाव किंवा प्रकार शोधा..." />
      <div style="max-height:42vh; overflow-y:auto;">${rowsHtml}</div>
    `;
        openModal("todaySummaryModal", html, {
            onAfterRender: (card) => {
                if (!card)
                    return;
                card.querySelector("#tsCloseBtn")?.addEventListener("click", () => closeModal("todaySummaryModal"));
                card.querySelector("#tsPrevDayBtn")?.addEventListener("click", () => { daySummaryDateIso = shiftIsoDate(data.targetIso, -1); renderInner(); });
                card.querySelector("#tsNextDayBtn")?.addEventListener("click", () => {
                    const nextIso = shiftIsoDate(data.targetIso, 1);
                    if (nextIso <= todayIso) {
                        daySummaryDateIso = nextIso;
                        renderInner();
                    }
                });
                card.querySelector("#tsTodayBtn")?.addEventListener("click", () => { daySummaryDateIso = todayIso; renderInner(); });
                card.querySelector("#tsDateInp")?.addEventListener("change", (ev) => {
                    const picked = parseStrictDate(ev.target.value);
                    if (picked.valid) {
                        daySummaryDateIso = picked.iso > todayIso ? todayIso : picked.iso;
                        renderInner();
                    }
                });
                card.querySelectorAll("[data-tstab]").forEach((btn) => {
                    btn.addEventListener("click", () => {
                        dayModalTab = btn.getAttribute("data-tstab");
                        renderInner();
                    });
                });
                const inp = card.querySelector("#tsSearchInp");
                inp?.addEventListener("input", () => {
                    daySearch = inp.value;
                    const pos = inp.selectionStart || daySearch.length;
                    renderInner();
                    const next = document.getElementById("tsSearchInp");
                    if (next) {
                        next.focus();
                        next.setSelectionRange(pos, pos);
                    }
                });
                card.querySelectorAll("[data-ts-jump]").forEach((btn) => {
                    btn.addEventListener("click", () => {
                        const id = btn.getAttribute("data-ts-jump") || undefined;
                        closeModal("todaySummaryModal");
                        actions.onJumpBorrower?.(id);
                    });
                });
                card.querySelector("#tsPdfBtn")?.addEventListener("click", () => {
                    const biz = String(st.profile?.bizName || "व्याज हिशोब वही");
                    const tblRows = data.items.map((x, i) => {
                        const pdfFlow = x.dir === "out" ? "दिले " : x.dir === "in" ? "आले " : "";
                        return `<tr><td>${i + 1}</td><td>${esc(x.name)}</td><td>${esc(x.tag)}${x.time ? ` (${esc(x.time)})` : ""}</td><td>${esc(x.note || "-")}</td><td class="pw-num">${pdfFlow}${formatRupeesInr(x.amount)}</td></tr>`;
                    }).join("") || `<tr><td colspan="5" style="text-align:center;">या तारखेला कोणतीही नोंद नाही</td></tr>`;
                    printPureWhiteA4(`
            <div class="pw-head">
              <div><h2 class="pw-title">${esc(biz)} — दिवसाचा सारांश (${esc(fmtDateShort(data.targetIso))})</h2></div>
              <div class="pw-sub">रोख आले: ${formatRupeesInr(t.inCash)} | रोख दिले: ${formatRupeesInr(t.outCash)}</div>
            </div>
            <table class="pw-tbl">
              <thead><tr><th>क्र.</th><th>नाव</th><th>प्रकार</th><th>तपशील</th><th class="pw-num">रक्कम</th></tr></thead>
              <tbody>${tblRows}</tbody>
            </table>
          `);
                });
            }
        });
    };
    renderInner();
}
// आज, उद्या आणि थकीत वायदे काढा
function collectPromiseBuckets(report) {
    const todayStr = getIstTodayIso(0);
    const tmrStr = getIstTodayIso(1);
    const out = {
        today: [], tomorrow: [], overdue: []
    };
    (report.rows || []).forEach(({ b, ledger }) => {
        if (ledger.isClosed || ledger.totalPayable <= 0)
            return;
        const doneDates = new Set();
        const pendingMap = new Map();
        if (Array.isArray(b.promiseList)) {
            b.promiseList.forEach((p) => {
                if (!p || !p.date)
                    return;
                const chk = parseStrictDate(p.date);
                if (!chk.valid)
                    return;
                if (p.status === "done")
                    doneDates.add(chk.iso);
                else if (!pendingMap.has(chk.iso))
                    pendingMap.set(chk.iso, { iso: chk.iso, field: "promiseDate1" });
            });
        }
        [
            { field: "promiseDate1", val: b.promiseDate1 },
            { field: "promiseDate2", val: b.promiseDate2 },
            { field: "promiseDate3", val: b.promiseDate3 }
        ].forEach((x) => {
            const chk = parseStrictDate(x.val);
            if (chk.valid && !doneDates.has(chk.iso) && !pendingMap.has(chk.iso)) {
                pendingMap.set(chk.iso, { iso: chk.iso, field: x.field });
            }
        });
        const valid = Array.from(pendingMap.values());
        if (!valid.length)
            return;
        const hitToday = valid.find((x) => x.iso === todayStr);
        const hitTmr = valid.find((x) => x.iso === tmrStr);
        const hitFuture = valid.filter((x) => x.iso > tmrStr).sort((a, c) => a.iso.localeCompare(c.iso));
        const hitPast = valid.filter((x) => x.iso < todayStr).sort((a, c) => c.iso.localeCompare(a.iso));
        if (hitToday)
            out.today.push({ b, ledger, date: hitToday.iso, field: hitToday.field });
        else if (hitTmr)
            out.tomorrow.push({ b, ledger, date: hitTmr.iso, field: hitTmr.field });
        else if (hitFuture.length)
            return;
        else if (hitPast.length)
            out.overdue.push({ b, ledger, date: hitPast[0].iso, field: hitPast[0].field });
    });
    out.today.sort((a, c) => c.ledger.totalPayable - a.ledger.totalPayable);
    out.tomorrow.sort((a, c) => c.ledger.totalPayable - a.ledger.totalPayable);
    out.overdue.sort((a, c) => a.date.localeCompare(c.date));
    return out;
}
// बाकी व्याज विभागणी तपशील मोडल
export function openPendingSplitModal(initialTab = "current", actions = {}) {
    pendingModalTab = initialTab;
    const renderInner = () => {
        const { ui, profile } = getState();
        const report = getUnifiedMonthReport();
        const s = report.summary;
        const isPast = pendingModalTab === "past";
        const curList = report.rows
            .filter(({ ledger }) => !ledger.isClosed && ledger.remainingThisMonth > 0)
            .sort((a, c) => c.ledger.remainingThisMonth - a.ledger.remainingThisMonth);
        const pastList = report.rows
            .filter(({ ledger }) => !ledger.isClosed && ledger.pastDue > 0)
            .sort((a, c) => c.ledger.pastDue - a.ledger.pastDue);
        const base = isPast ? pastList : curList;
        const q = pendingSearch.trim().toLowerCase();
        const filtered = base.filter(({ b }) => !q || `${b.name || ""} ${b.mobile || ""} ${b.guarantor || ""}`.toLowerCase().includes(q));
        const cardsHtml = filtered.length
            ? filtered.map(({ b, ledger }) => {
                const amt = isPast ? ledger.pastDue : ledger.remainingThisMonth;
                const mob = cleanMobile(b.mobile);
                const sub = isPast
                    ? esc(ledger.pastBreakdownText)
                    : `मासिक: ${formatRupeesInr(ledger.monthlyInterest, ui.hideAmounts)} • जमा: ${formatRupeesInr(ledger.collectedInMonth, ui.hideAmounts)}`;
                return `
            <div class="meta-box" style="margin-bottom:7px; border-left:3px solid ${isPast ? "var(--warn)" : "var(--danger)"};">
              <div class="row-between">
                <div style="min-width:0;">
                  <div style="font-weight:800; font-size:0.85rem;">${esc(b.name || "ग्राहक")}</div>
                  <div class="muted" style="font-size:0.7rem; margin-top:2px;">${sub}</div>
                </div>
                <div style="text-align:right; white-space:nowrap;">
                  <strong style="color:${isPast ? "var(--warn)" : "var(--danger)"}; font-size:0.92rem;">${formatRupeesInr(amt, ui.hideAmounts)}</strong>
                  <div class="muted" style="font-size:0.65rem;">एकूण: ${formatRupeesInr(ledger.totalPayable, ui.hideAmounts)}</div>
                </div>
              </div>
              <div class="row" style="margin-top:7px; gap:5px;">
                ${mob.length >= 10 ? `<button type="button" class="success xs btn-ic-row" data-ps-call="${esc(mob)}">${svgIcon("phone", 11)} Call</button>` : ""}
                ${mob.length >= 10 ? `<button type="button" class="teal xs" data-ps-wa="${esc(b.id)}">WA</button>` : ""}
                <button type="button" class="warn xs" data-ps-jump="${esc(b.id)}">जमा / कार्ड</button>
              </div>
            </div>
          `;
            }).join("")
            : `<div class="muted" style="text-align:center; padding:18px;">या विभागात सध्या कोणतीही बाकी नाही.</div>`;
        const html = `
      <div class="modal-head">
        <div>
          <h3>${svgIcon("barChart", 16)} बाकी व्याज विभागणी (${esc(fmtYmMr(report.ym))})</h3>
          <div class="muted">एकूण थकबाकी: <strong class="err">${formatRupeesInr(s.totalPending, ui.hideAmounts)}</strong></div>
        </div>
        <div class="row" style="gap:5px; flex-shrink:0;"><button type="button" class="primary sm" id="psPrintPdfBtn">🖨️ PDF / प्रिंट</button><button type="button" class="sm" id="psCloseBtn">बंद</button></div>
      </div>
      <div class="tab-row-2">
        <button type="button" class="seg-btn ${!isPast ? "is-active" : ""}" data-pstab="current">चालू महिना (${s.curPendingCount}) • ${formatRupeesInr(s.currentPending, ui.hideAmounts)}</button>
        <button type="button" class="seg-btn ${isPast ? "is-active" : ""}" data-pstab="past">मागील महिने (${s.pastPendingCount}) • ${formatRupeesInr(s.pastPending, ui.hideAmounts)}</button>
      </div>
      <input type="text" id="psSearchInp" class="search-input" value="${esc(pendingSearch)}" placeholder="नाव किंवा मोबाईल शोधा..." />
      <div style="max-height:56vh; overflow-y:auto;">${cardsHtml}</div>
    `;
        openModal("pendingSplitModal", html, {
            onAfterRender: (card) => {
                if (!card)
                    return;
                card.querySelector("#psCloseBtn")?.addEventListener("click", () => closeModal("pendingSplitModal"));
                card.querySelector("#psPrintPdfBtn")?.addEventListener("click", () => {
                    // VYAJ_PENDING_PDF_PRINT
                    if (!filtered.length) {
                        showToast("प्रिंट करण्यासाठी कोणतीही बाकी नोंद नाही.", "err");
                        return;
                    }
                    const biz = String(profile?.bizName || "व्याज हिशोब वही");
                    const todayStr = fmtDateShort(getIstTodayIso(0));
                    const titleStr = isPast
                        ? `मागील महिने थकबाकी अहवाल (महिनावार यादी) — ${fmtYmMr(report.ym)}`
                        : `चालू महिना बाकी व्याज अहवाल — ${fmtYmMr(report.ym)}`;
                    const grandPaise = filtered.reduce((acc, x) => acc + toPaise(isPast ? x.ledger.pastDue : x.ledger.remainingThisMonth), 0n);
                    const rowsHtml = filtered.map(({ b, ledger }, idx) => {
                        const amtPaise = toPaise(isPast ? ledger.pastDue : ledger.remainingThisMonth);
                        const mob = cleanMobile(b.mobile);
                        let detailHtml = "";
                        let monthsCnt = "-";
                        if (isPast) {
                            const pms = Array.isArray(ledger.pastPendingMonths) ? ledger.pastPendingMonths : [];
                            monthsCnt = pms.length ? `${pms.length} म.` : "-";
                            detailHtml = pms.length
                                ? pms.map((pm) => `<div>• ${esc(fmtYmMr(pm.ym))}: <strong>${esc(formatPaiseInr(pm.remainingPaise))}${pm.hasManual ? " (मॅन्युअल)" : ""}</strong></div>`).join("")
                                : esc(ledger.pastBreakdownText || "-");
                        }
                        else {
                            detailHtml = `मासिक व्याज: ${esc(formatRupeesInr(ledger.monthlyInterest, false))} • जमा: ${esc(formatRupeesInr(ledger.collectedInMonth, false))}`;
                        }
                        return `<tr>
              <td style="padding:6px; border:1px solid #cbd5e1; text-align:center; vertical-align:top;">${idx + 1}</td>
              <td style="padding:6px; border:1px solid #cbd5e1; vertical-align:top;"><strong>${esc(b.name || "ग्राहक")}</strong>${mob ? `<div style="font-size:11px; color:#475569;">${esc(mob)}</div>` : ""}</td>
              <td style="padding:6px; border:1px solid #cbd5e1; vertical-align:top; line-height:1.45;">${detailHtml}</td>
              ${isPast ? `<td style="padding:6px; border:1px solid #cbd5e1; text-align:center; vertical-align:top;">${esc(monthsCnt)}</td>` : ""}
              <td style="padding:6px; border:1px solid #cbd5e1; text-align:right; vertical-align:top; font-weight:800; white-space:nowrap;">${esc(formatPaiseInr(amtPaise))}</td>
            </tr>`;
                    }).join("");
                    printPureWhiteA4(`
            <div style="font-family:sans-serif; padding:14px; color:#0f172a;">
              <h2 style="margin:0 0 4px; font-size:18px;">${esc(biz)}</h2>
              <div style="font-size:14px; font-weight:700; margin-bottom:4px;">${esc(titleStr)}</div>
              <div style="font-size:12px; color:#475569; margin-bottom:10px;">प्रिंट दिनांक: ${esc(todayStr)} • एकूण थकीत खाती: <strong>${filtered.length}</strong> • एकूण बाकी: <strong>${esc(formatPaiseInr(grandPaise))}</strong></div>
              <table style="width:100%; border-collapse:collapse; font-size:12px;">
                <thead>
                  <tr style="background:#f1f5f9;">
                    <th style="padding:6px; border:1px solid #cbd5e1; width:34px;">क्र.</th>
                    <th style="padding:6px; border:1px solid #cbd5e1; text-align:left;">ग्राहक नाव / मोबाईल</th>
                    <th style="padding:6px; border:1px solid #cbd5e1; text-align:left;">${isPast ? "कोणत्या महिन्यांची किती बाकी" : "तपशील"}</th>
                    ${isPast ? '<th style="padding:6px; border:1px solid #cbd5e1; width:56px;">महिने</th>' : ""}
                    <th style="padding:6px; border:1px solid #cbd5e1; text-align:right; width:96px;">एकूण बाकी</th>
                  </tr>
                </thead>
                <tbody>${rowsHtml}</tbody>
                <tfoot>
                  <tr style="background:#f8fafc; font-weight:900;">
                    <td colspan="${isPast ? 4 : 3}" style="padding:7px; border:1px solid #cbd5e1; text-align:right;">एकूण Grand Total (${filtered.length} खाती)</td>
                    <td style="padding:7px; border:1px solid #cbd5e1; text-align:right; white-space:nowrap;">${esc(formatPaiseInr(grandPaise))}</td>
                  </tr>
                </tfoot>
              </table>
            </div>
          `);
                });
                card.querySelectorAll("[data-pstab]").forEach((btn) => {
                    btn.addEventListener("click", () => {
                        pendingModalTab = btn.getAttribute("data-pstab");
                        renderInner();
                    });
                });
                const inp = card.querySelector("#psSearchInp");
                inp?.addEventListener("input", () => {
                    pendingSearch = inp.value;
                    const pos = inp.selectionStart || pendingSearch.length;
                    renderInner();
                    const next = document.getElementById("psSearchInp");
                    if (next) {
                        next.focus();
                        next.setSelectionRange(pos, pos);
                    }
                });
                card.querySelectorAll("[data-ps-call]").forEach((btn) => btn.addEventListener("click", () => triggerCall(btn.getAttribute("data-ps-call"))));
                card.querySelectorAll("[data-ps-wa]").forEach((btn) => {
                    btn.addEventListener("click", () => {
                        const found = filtered.find((x) => x.b.id === btn.getAttribute("data-ps-wa"));
                        if (!found)
                            return;
                        const biz = String(profile?.bizName || "व्याज हिशोब वही");
                        openWhatsApp(found.b.mobile, `नमस्कार *${found.b.name}*,\nआपले ${fmtYmMr(report.ym)} चे एकूण बाकी व्याज *₹${found.ledger.totalPayable.toLocaleString("en-IN")}* आहे.\nकृपया वेळेवर जमा करावे. धन्यवाद!\n— *${biz}*`);
                    });
                });
                card.querySelectorAll("[data-ps-jump]").forEach((btn) => {
                    btn.addEventListener("click", () => {
                        const id = btn.getAttribute("data-ps-jump") || undefined;
                        closeModal("pendingSplitModal");
                        actions.onJumpBorrower?.(id);
                    });
                });
            }
        });
    };
    renderInner();
}
// =========================================================================
// मुख्य Compact Enterprise 360 डॅशबोर्ड रेंडर (Zero-Load Memoized + Lucide SVG Icons)
// =========================================================================
export function clearDashboardView() {
    derivedCacheReportRef = null;
    derivedCacheVal = null;
    lastDashSig = "";
    promiseExpanded = false;
    pendingSearch = daySearch = "";
    document.getElementById("dashboardRoot")?.replaceChildren();
}
export function renderDashboard(containerEl, actions = {}, forceRender = false) {
    if (!containerEl)
        return;
    const st = getState();
    const report = getUnifiedMonthReport();
    const s = report.summary;
    const hide = st.ui.hideAmounts;
    const mode = getOperatingMode();
    const bkMeta = getLastBackupMeta();
    const layout = getDashboardLayout();
    const todayIso = getIstTodayIso(0);
    const hasPortfolioData = Boolean((st.borrowers?.length || 0) + (st.udhaari?.length || 0) + (st.cashbook?.length || 0));
    const weeklyBk = getWeeklyBackupReminderState(st.user?.uid, todayIso);
    const weeklyDue = hasPortfolioData && weeklyBk.due;
    const reportChanged = derivedCacheReportRef !== report;
    const { promises, health, dueUdhaari, dueUdSum, highRiskCount } = getMemoizedDashboardMetrics(st, report, bkMeta, todayIso);
    const activeUdCount = report.udhaari.rows.filter(u => !u.isFull).length;
    const pendingInterest = toPaise(s.currentPending) + toPaise(s.pastPending);
    const layoutSig = layout.map((x) => `${x.id}:${x.visible ? 1 : 0}`).join(",");
    const sig = [
        report.ym, mode, hide, st.ui.pendingOfflineCount,
        s.activeCount, s.zeroInterestCount || 0, s.totalPrincipal, s.expectedInterest, s.collectedInterest,
        s.currentPending, s.pastPending, s.totalPending, s.collectionPct,
        promises.today.length, promises.tomorrow.length, promises.overdue.length,
        promiseExpanded, promiseTab, activeUdCount, todayIso, st.user?.uid,
        dueUdhaari.length, dueUdSum, highRiskCount, health.score, layoutSig, bkMeta?.ts || 0, bkMeta?.reason || "",
        weeklyDue ? 1 : 0, weeklyBk.daysSince ?? -1, weeklyBk.lastExport?.date || ""
    ].join("|");
    if (!reportChanged && !forceRender && sig === lastDashSig && containerEl.children.length > 0)
        return;
    lastDashSig = sig;
    const curPendPct = pendingInterest > 0n
        ? Number(divRoundHalfUp(toPaise(s.currentPending) * 100n, pendingInterest)) : 0;
    const pastPendPct = pendingInterest > 0n ? 100 - curPendPct : 0;
    let curColP = 0n, pastColP = 0n, walletColP = 0n, lateFeeColP = 0n, closedColP = 0n;
    for (const { b, ledger } of report.rows) {
        if (ledger.collectedInMonthPaise <= 0n)
            continue;
        if (ledger.isClosed) {
            closedColP += ledger.collectedInMonthPaise;
            continue;
        }
        let rowPastP = toPaise((b.customCashPaid || {})[report.ym] || 0) + toPaise((b.manualDueCollected || {})[report.ym] || 0);
        let rowWalletP = 0n, rowLateP = 0n;
        for (const x of (ledger.extraOutList || [])) {
            const aP = toPaise(x?.amount || 0);
            if (aP <= 0n)
                continue;
            if (x.kind === "past")
                rowPastP += aP;
            else if (x.kind === "wallet")
                rowWalletP += aP;
            else if (x.kind === "late_fee")
                rowLateP += aP;
        }
        const rowOtherP = rowPastP + rowWalletP + rowLateP;
        const rowCurP = ledger.collectedInMonthPaise > rowOtherP ? ledger.collectedInMonthPaise - rowOtherP : 0n;
        curColP += rowCurP;
        pastColP += rowPastP;
        walletColP += rowWalletP;
        lateFeeColP += rowLateP;
    }
    const colParts = [];
    if (curColP > 0n)
        colParts.push(`चालू ${formatPaiseInr(curColP, false, hide)}`);
    if (pastColP > 0n)
        colParts.push(`मागील ${formatPaiseInr(pastColP, false, hide)}`);
    if (walletColP > 0n)
        colParts.push(`वॉलेट ${formatPaiseInr(walletColP, false, hide)}`);
    if (lateFeeColP > 0n)
        colParts.push(`दंड ${formatPaiseInr(lateFeeColP, false, hide)}`);
    if (closedColP > 0n)
        colParts.push(`बंद खाते ${formatPaiseInr(closedColP, false, hide)}`);
    const collectedBreakdownHtml = (pastColP > 0n || walletColP > 0n || lateFeeColP > 0n || closedColP > 0n)
        ? `<span class="split-sub" style="font-size:0.60rem; line-height:1.25;">${colParts.join(" • ")}</span>`
        : "";
    const todayCnt = promises.today.length;
    const tmrCnt = promises.tomorrow.length;
    const ovCnt = promises.overdue.length;
    if (promiseTab === "today" && todayCnt === 0) {
        if (ovCnt > 0)
            promiseTab = "overdue";
        else if (tmrCnt > 0)
            promiseTab = "tomorrow";
    }
    let promTitle = "आज कोणताही बाकी वायदा नाही";
    let promSub = tmrCnt || ovCnt ? `उद्या: ${tmrCnt} • थकीत वायदे: ${ovCnt}` : "सर्व वायदे वेळेवर आहेत";
    let promCls = "calm";
    let promIcon = svgIcon("checkCircle", 14, "ok");
    if (todayCnt > 0) {
        const tSum = promises.today.reduce((acc, x) => acc + x.ledger.totalPayablePaise, 0n);
        promTitle = `आजचे ${todayCnt} वायदे • ${formatPaiseInr(tSum, false, hide)}`;
        promSub = `उद्या: ${tmrCnt} • थकीत: ${ovCnt} • पाहण्यासाठी टॅप करा`;
        promCls = "";
        promIcon = svgIcon("bell", 14, "err");
    }
    else if (ovCnt > 0) {
        const oSum = promises.overdue.reduce((acc, x) => acc + x.ledger.totalPayablePaise, 0n);
        promTitle = `${ovCnt} थकीत वायदे • ${formatPaiseInr(oSum, false, hide)}`;
        promSub = `आज: 0 • उद्या: ${tmrCnt} • पाहण्यासाठी टॅप करा`;
        promCls = "";
        promIcon = svgIcon("alertTriangle", 14, "warn-text");
    }
    const activePromItems = promises[promiseTab] || [];
    const promCardsHtml = promiseExpanded && activePromItems.length
        ? activePromItems.map(({ b, ledger, date, field }) => {
            const mob = cleanMobile(b.mobile);
            return `
          <div class="meta-box" style="margin-bottom:6px;">
            <div class="row-between">
              <div style="min-width:0;">
                <div style="font-weight:800; font-size:0.83rem;">${esc(b.name || "ग्राहक")}</div>
                <div class="muted" style="font-size:0.69rem;">${esc(fmtDateShort(date))}${mob ? ` • ${esc(mob)}` : ""}</div>
              </div>
              <strong class="gold-text">${formatRupeesInr(ledger.totalPayable, hide)}</strong>
            </div>
            <div class="row" style="margin-top:6px; gap:5px;">
              ${mob.length >= 10 ? `<button type="button" class="success xs btn-ic-row" data-dp-call="${esc(mob)}">${svgIcon("phone", 11)} Call</button>` : ""}
              ${mob.length >= 10 ? `<button type="button" class="teal xs" data-dp-wa="${esc(b.id)}">WA</button>` : ""}
              <button type="button" class="warn xs" data-dp-jump="${esc(b.id)}">जमा</button>
              <button type="button" class="danger xs" data-dp-snooze="${esc(b.id)}" data-field="${esc(field)}">+३ दिन</button>
            </div>
          </div>
        `;
        }).join("")
        : `<div class="muted" style="text-align:center; padding:10px;">या विभागात बाकी वायदा नाही.</div>`;
    const bkTag = bkMeta?.reason === "daily_auto" ? " (ऑटो)" : "";
    const bkLabel = bkMeta?.ts
        ? `बॅकअप${bkTag}: ${new Date(bkMeta.ts).toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short" })} ${new Date(bkMeta.ts).toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit" })}`
        : "बॅकअप: अजून घेतलेला नाही";
    const zeroHint = (s.zeroInterestCount || 0) > 0
        ? ` (${s.zeroInterestCount} खाती ₹0 व्याज)`
        : "";
    const sectionHtmlMap = {
        modeStrip: `
      <div class="mode-strip">
        <div class="mode-pills">
          <button type="button" class="mode-pill ${mode === "simple" ? "is-active" : ""}" data-setmode="simple">Simple</button>
          <button type="button" class="mode-pill ${mode === "pro" ? "is-active" : ""}" data-setmode="pro">Pro</button>
          <button type="button" class="mode-pill ent360 btn-ic-row ${mode === "enterprise360" ? "is-active" : ""}" data-setmode="enterprise360">${svgIcon("crown", 11)} Enterprise 360</button>
        </div>
        <div class="row" style="gap:4px; align-items:center; flex-shrink:0;">
          ${st.ui.pendingOfflineCount > 0 ? `<span class="badge partial">Sync: ${st.ui.pendingOfflineCount}</span>` : ""}
          <button type="button" class="xs btn-ic-row" id="dashCustomizeBtn" title="कस्टम डॅशबोर्ड लेआउट" aria-label="कस्टम डॅशबोर्ड">${svgIcon("sliders", 13)}</button>
        </div>
      </div>
    `,
        alerts: `
      ${isFeatureEnabled("udhaari") && dueUdhaari.length > 0 ? `
        <div class="alert-bar purple" id="dashUdAlertBtn">
          <div class="alert-bar-head">
            <div style="min-width:0;">
              <div style="font-size:0.76rem; font-weight:800; color:var(--purple); display:flex; align-items:center; gap:5px;">
                ${svgIcon("handshake", 14)} उधारी वायदा अलर्ट (${dueUdhaari.length} जण)
              </div>
              <div class="muted" style="font-size:0.68rem;">येणे बाकी: <strong>${formatPaiseInr(dueUdSum, false, hide)}</strong> • ${esc(dueUdhaari.slice(0, 2).map((x) => x.name).join(", "))}</div>
            </div>
            <span class="badge purple">पहा</span>
          </div>
        </div>
      ` : ""}

      <section class="alert-bar ${promCls}">
        <div class="alert-bar-head" id="dashPromiseToggle">
          <div style="min-width:0;">
            <div style="font-size:0.77rem; font-weight:800; display:flex; align-items:center; gap:5px;">
              ${promIcon} <span>${esc(promTitle)}</span>
            </div>
            <div class="muted" style="font-size:0.67rem;">${esc(promSub)}</div>
          </div>
          <span class="badge">${promiseExpanded ? "बंद" : "पहा"}</span>
        </div>
        ${promiseExpanded ? `
          <div class="alert-bar-drawer">
            <div class="tab-row-3">
              <button type="button" class="seg-btn ${promiseTab === "today" ? "is-active" : ""}" data-dptab="today">आज (${todayCnt})</button>
              <button type="button" class="seg-btn ${promiseTab === "tomorrow" ? "is-active" : ""}" data-dptab="tomorrow">उद्या (${tmrCnt})</button>
              <button type="button" class="seg-btn ${promiseTab === "overdue" ? "is-active" : ""}" data-dptab="overdue">थकीत (${ovCnt})</button>
            </div>
            <div style="max-height:290px; overflow-y:auto;">${promCardsHtml}</div>
          </div>
        ` : ""}
      </section>
    `,
        monthHero: `
      <section class="month-hero-card">
        <div class="month-hero-sub">चालू खातेवही महिना</div>
        <div class="month-hero-title" id="dashMonthPickerBtn" title="महिना बदलण्यासाठी टॅप करा">
          <span>${esc(fmtYmMr(report.ym))}</span>
          <span style="color:var(--accent); display:inline-flex;">${svgIcon("chevronDown", 16)}</span>
        </div>
        <!-- 5 Compact Action Buttons (मोठ्या वेगळ्या बटनाऐवजी एकाच स्वच्छ ओळीत) -->
        <div class="hero-action-grid">
          <button type="button" class="primary" id="dashPdfBtn">${svgIcon("printer", 14)}<span>PDF</span></button>
          <button type="button" class="success" id="dashExcelBtn">${svgIcon("spreadsheet", 14)}<span>Excel</span></button>
          <button type="button" style="background:#1d4ed8; color:#fff; border-color:rgba(125,211,252,0.45);" id="dashMonthActBtn">${svgIcon("list", 14)}<span>नोंदी</span></button>
          <button type="button" class="teal" id="dashPreviewBtn">${svgIcon("calculator", 14)}<span>अंदाज</span></button>
          <button type="button" class="purple" id="dashTodaySummaryBtn">${svgIcon("calendar", 14)}<span>दिवस</span></button>
          <button type="button" style="background:#b45309; color:#fff; border-color:rgba(251,191,36,0.45);" id="dashCasesBtn">${svgIcon("shield", 14)}<span>केसेस</span></button>
        </div>
        <div class="hero-prog-wrap">
          <div class="hero-prog-head">
            <span>महिन्याची वसुली प्रगती</span>
            <span class="ok">${s.collectionPct}% (${formatRupeesInr(s.collectedInterest, hide)} / ${formatRupeesInr(s.expectedInterest, hide)})</span>
          </div>
          <div class="hero-prog-track"><div class="hero-prog-fill" style="width:${s.collectionPct}%;"></div></div>
        </div>
      </section>
    `,
        healthCard: `
      <section class="card-box row-between" id="dashHealthTile" role="button" tabindex="0" style="padding:8px 10px; cursor:pointer; border-left:3px solid ${health.color};">
        <div style="min-width:0; flex:1; padding-right:8px;">
          <div style="font-size:0.74rem; font-weight:800; display:flex; align-items:center; gap:5px;">
            <span style="color:${health.color}; display:inline-flex;">${svgIcon("activity", 14)}</span>
            <span>Business Health Score</span>
            <span style="color:${health.color};">• ${health.score}/100 (${esc(health.grade)})</span>
          </div>
          <div style="font-size:0.7rem; font-weight:700; color:${health.color}; margin-top:1px;">${esc(health.label)}</div>
          <div class="muted" style="font-size:0.64rem; margin-top:2px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${esc(health.tips[0] || "तपशील पाहण्यासाठी टॅप करा")}</div>
        </div>
        <div style="flex-shrink:0;">${buildRingSvg(health.score, health.color)}</div>
      </section>
    `,
        backupBar: `
      <section class="card-box" style="padding:7px 10px;">
        <div class="row-between">
          <div style="min-width:0;">
            <div style="font-size:0.74rem; font-weight:800; display:flex; align-items:center; gap:5px;">
              ${svgIcon("cloud", 14, "ok")} <span>${esc(bkLabel)}</span>
            </div>
            <div class="muted" style="font-size:0.65rem;">${s.activeCount} सक्रिय खाती • ${activeUdCount} बाकी उधारी</div>
          </div>
          <div class="row" style="gap:5px; flex-shrink:0;">
            <button type="button" class="primary xs btn-ic-row" id="dashQuickBackupBtn">${svgIcon("zap", 11)} बॅकअप</button>
            <button type="button" class="xs btn-ic-row" id="dashSnapshotsBtn">${svgIcon("vault", 11)} Vault</button>
          </div>
        </div>
        ${weeklyDue ? `
          <div class="meta-box row-between" id="dashWeeklyBackupStrip" style="margin-top:7px; padding:6px 8px; gap:6px; border-left:3px solid var(--warn);">
            <div style="min-width:0;">
              <div style="font-size:0.71rem; font-weight:800; color:var(--warn); display:flex; align-items:center; gap:4px;">
                ${svgIcon("shieldCheck", 12)} <span>${weeklyBk.reason === "never" ? "फोनमध्ये Encrypted बॅकअप बाकी आहे" : `फोन बॅकअप ${weeklyBk.daysSince} दिवसांपूर्वीचा आहे`}</span>
              </div>
              <div class="muted" style="font-size:0.63rem;">Downloads किंवा Drive / WhatsApp मध्ये प्रत जतन करा</div>
            </div>
            <div class="row" style="gap:4px; flex-shrink:0;">
              <button type="button" class="success xs" id="dashWeeklyEncBtn">⬇️ डाउनलोड</button>
              <button type="button" class="primary xs" id="dashWeeklyShareBtn">📤</button>
              <button type="button" class="xs" id="dashWeeklyDismissBtn" title="आज नको">✕</button>
            </div>
          </div>
        ` : ""}
      </section>
    `,
        kpiPair: `
      <section class="grid-2" style="margin-bottom:8px;">
        <div class="stat-tile" id="dashAccountsTile">
          <div class="stat-tile-lbl"><span>एकूण सक्रिय खाती</span><span class="purple-text">पहा ${svgIcon("chevronRight", 11)}</span></div>
          <div class="stat-tile-val purple-text">${s.activeCount}</div>
        </div>
        <div class="stat-tile gold" id="dashPrincipalTile">
          <div class="stat-tile-lbl"><span>एकूण मुद्दल</span><span class="gold-text">पहा ${svgIcon("chevronRight", 11)}</span></div>
          <div class="stat-tile-val gold-text">${formatRupeesInr(s.totalPrincipal, hide)}</div>
        </div>
      </section>
    `,
        interestRing: `
      <section class="split-bar">
        <div class="split-head">
          <span>मासिक व्याज व जमा (${esc(fmtYmMr(report.ym))})</span>
          <span>टॅप करून पहा ${svgIcon("chevronRight", 11)}</span>
        </div>
        <div class="split-grid">
          <div class="split-tile cyan" id="dashExpectedTile">
            <div class="split-info">
              <span class="split-lbl" style="color:var(--accent);">मासिक व्याज</span>
              <span class="split-amt" style="color:var(--accent);">${formatRupeesInr(s.expectedInterest, hide)}</span>
              <span class="split-sub">${s.activeCount} खाती${esc(zeroHint)}</span>
            </div>
            ${buildRingSvg(s.expectedInterest > 0 ? 100 : 0, "#7dd3fc")}
          </div>
          <div class="split-tile green" id="dashCollectedTile">
            <div class="split-info">
              <span class="split-lbl ok">जमा व्याज</span>
              <span class="split-amt ok">${formatRupeesInr(s.collectedInterest, hide)}</span>
              <span class="split-sub">${s.paidCount} खाती जमा</span>
              ${collectedBreakdownHtml}
            </div>
            ${buildRingSvg(s.collectionPct, "#4ade80")}
          </div>
        </div>
      </section>
    `,
        pendingRing: `
      <section class="split-bar">
        <div class="split-head">
          <span>बाकी व्याज विभागणी <span class="badge pending">एकूण <span id="pendingInterestTotal">${formatPaiseInr(pendingInterest, false, hide)}</span></span></span>
          <span>यादी पहा ${svgIcon("chevronRight", 11)}</span>
        </div>
        ${s.lateFeeTotal > 0 ? `<div class="muted" id="pendingFeeSummary">विलंब शुल्क ${formatRupeesInr(s.lateFeeTotal, hide)} · एकूण देय ${formatRupeesInr(s.totalPending, hide)}</div>` : ""}
        <div class="split-grid">
          <div class="split-tile red" id="dashCurPendTile">
            <div class="split-info">
              <span class="split-lbl err">चालू महिना बाकी</span>
              <span class="split-amt err">${formatRupeesInr(s.currentPending, hide)}</span>
              <span class="split-sub">${s.curPendingCount} खाती बाकी</span>
            </div>
            ${buildRingSvg(curPendPct, "#f07178")}
          </div>
          <div class="split-tile orange" id="dashPastPendTile">
            <div class="split-info">
              <span class="split-lbl warn-text">मागील महिने बाकी</span>
              <span class="split-amt warn-text">${formatRupeesInr(s.pastPending, hide)}</span>
              <span class="split-sub">${s.pastPendingCount} खाती थकीत</span>
            </div>
            ${buildRingSvg(pastPendPct, "#e5a952")}
          </div>
        </div>
      </section>
    `,
        toolsStrip: `
      <section class="pro-strip-grid ${isFeatureEnabled("systemGuardian") ? "" : "cols-3"}">
        <button type="button" class="purple" id="dashOpenUdhaariBtn">${svgIcon("handshake", 13)}<span>उधारी (${activeUdCount})</span></button>
        <button type="button" class="primary" id="dashOpenCashbookBtn">${svgIcon("book", 13)}<span>कॅशबुक</span></button>
        <button type="button" class="teal" id="dashOpenEmiBtn">${svgIcon("calculator", 13)}<span>EMI</span></button>
        ${isFeatureEnabled("systemGuardian") ? `<button type="button" class="warn" id="dashOpenGuardianBtn">${svgIcon("shield", 13)}<span>Guardian</span></button>` : ""}
      </section>

      <section class="grid-4" style="margin-bottom:8px;">
        <button type="button" class="primary xs btn-ic-row" id="dashOpenAnalyticsBtn" style="padding:7px 2px;">${svgIcon("barChart", 12)} Analytics</button>
        <button type="button" class="${highRiskCount > 0 ? "danger" : "success"} xs btn-ic-row" id="dashOpenRiskBtn" style="padding:7px 2px;">${svgIcon("target", 12)} Risk (${highRiskCount})</button>
        <button type="button" class="teal xs btn-ic-row" id="dashOpenAuditBtn" style="padding:7px 2px;">${svgIcon("shieldCheck", 12)} Audit</button>
        <button type="button" class="warn xs btn-ic-row" id="dashOpenGlobalSearchBtn" style="padding:7px 2px;">${svgIcon("search", 12)} शोध</button>
      </section>
    `
    };
    containerEl.innerHTML = layout
        .filter((sec) => sec.visible && sectionHtmlMap[sec.id])
        .map((sec) => sectionHtmlMap[sec.id])
        .join("");
    // इव्हेंट बाइंडिंग्स
    containerEl.querySelectorAll("[data-setmode]").forEach((btn) => {
        btn.addEventListener("click", () => {
            const m = btn.getAttribute("data-setmode");
            setOperatingMode(m);
            const lbl = m === "enterprise360" ? "Enterprise 360" : m.toUpperCase();
            showToast(`${lbl} Mode सक्रिय झाले!`, "ok");
            renderDashboard(containerEl, actions, true);
        });
    });
    containerEl.querySelector("#dashCustomizeBtn")?.addEventListener("click", () => actions.onOpenCustomDash?.());
    const healthEl = containerEl.querySelector("#dashHealthTile");
    healthEl?.addEventListener("click", () => actions.onOpenHealth?.());
    healthEl?.addEventListener("keydown", (ev) => {
        const ke = ev;
        if (ke.key === "Enter" || ke.key === " ") {
            ke.preventDefault();
            actions.onOpenHealth?.();
        }
    });
    containerEl.querySelector("#dashUdAlertBtn")?.addEventListener("click", () => actions.onOpenUdhaari?.("due"));
    containerEl.querySelector("#dashPromiseToggle")?.addEventListener("click", () => {
        promiseExpanded = !promiseExpanded;
        renderDashboard(containerEl, actions, true);
    });
    containerEl.querySelectorAll("[data-dptab]").forEach((btn) => {
        btn.addEventListener("click", () => {
            promiseTab = btn.getAttribute("data-dptab");
            renderDashboard(containerEl, actions, true);
        });
    });
    containerEl.querySelectorAll("[data-dp-call]").forEach((btn) => btn.addEventListener("click", () => triggerCall(btn.getAttribute("data-dp-call"))));
    containerEl.querySelectorAll("[data-dp-wa]").forEach((btn) => {
        btn.addEventListener("click", () => {
            const hit = activePromItems.find((x) => x.b.id === btn.getAttribute("data-dp-wa"));
            if (!hit)
                return;
            const biz = String(st.profile?.bizName || "व्याज हिशोब वही");
            openWhatsApp(hit.b.mobile, `नमस्कार *${hit.b.name}*,\nआपला वायदा दिनांक *${fmtDateShort(hit.date)}* असून एकूण बाकी *₹${hit.ledger.totalPayable.toLocaleString("en-IN")}* आहे.\nकृपया वेळेवर जमा करावे. धन्यवाद!\n— *${biz}*`);
        });
    });
    containerEl.querySelectorAll("[data-dp-jump]").forEach((btn) => {
        btn.addEventListener("click", () => {
            promiseExpanded = false;
            actions.onJumpBorrower?.(btn.getAttribute("data-dp-jump") || undefined);
        });
    });
    containerEl.querySelectorAll("[data-dp-snooze]").forEach((el) => {
        const btn = el;
        btn.addEventListener("click", async () => {
            if (btn.disabled)
                return;
            const bId = btn.getAttribute("data-dp-snooze");
            const hit = activePromItems.find((x) => x.b.id === bId);
            const curSt = getState();
            if (!hit || !curSt.user)
                return;
            const liveB = (curSt.borrowers || []).find((x) => x && x.id === bId) || hit.b;
            const nextIso = getIstTodayIso(3);
            btn.disabled = true;
            try {
                const curList = (Array.isArray(liveB.promiseList) ? liveB.promiseList : []).map((p) => {
                    if (!p)
                        return p;
                    return p.date === hit.date ? { ...p, status: "done", note: `${p.note ? p.note + " • " : ""}पुढे ढकलले` } : p;
                });
                const existingDates = new Set(curList.map((p) => p?.date));
                [liveB.promiseDate1, liveB.promiseDate2, liveB.promiseDate3].forEach((d, idx) => {
                    const sVal = String(d || "").trim();
                    if (/^\d{4}-\d{2}-\d{2}$/.test(sVal) && !existingDates.has(sVal)) {
                        existingDates.add(sVal);
                        curList.push({
                            id: `leg_${idx + 1}_${sVal}`,
                            date: sVal,
                            amount: 0,
                            note: sVal === hit.date ? "पुढे ढकलले" : "",
                            status: sVal === hit.date ? "done" : "pending"
                        });
                    }
                });
                if (!existingDates.has(nextIso)) {
                    curList.push({ id: `pr_${Date.now()}`, date: nextIso, amount: hit.ledger.totalPayable, note: "+३ दिन पुढे ढकलले", status: "pending" });
                }
                await saveUnifiedPromises(curSt.user.uid, liveB, curList, { userEmail: curSt.user.email });
                showToast(`नवीन वायदा ३ दिवसांनी (${fmtDateShort(nextIso)}) सेव्ह झाला!`, "ok");
            }
            catch (err) {
                btn.disabled = false;
                showToast("वायदा बदल एरर: " + (err?.message || "अज्ञात एरर"), "err");
            }
        });
    });
    containerEl.querySelector("#dashMonthPickerBtn")?.addEventListener("click", async () => {
        if (typeof actions.onOpenMonthsPicker === "function") {
            actions.onOpenMonthsPicker();
            return;
        }
        const nextM = await openPromptDialog({
            title: "महिना निवडा",
            label: "YYYY-MM स्वरूपात महिना (उदा. 2026-12)",
            defaultValue: report.ym,
            confirmText: "दाखवा"
        });
        const mStr = nextM?.value?.trim() || "";
        if (/^\d{4}-\d{2}$/.test(mStr))
            setState({ activeYm: mStr });
        else if (nextM)
            showToast("⚠️ YYYY-MM स्वरूपात योग्य महिना टाका.", "err");
    });
    containerEl.querySelector("#dashPdfBtn")?.addEventListener("click", () => actions.onOpenPdf?.());
    containerEl.querySelector("#dashCasesBtn")?.addEventListener("click", async () => {
        const owner = getState().user;
        try {
            const cases = await import("./cases.js");
            if (getState().user === owner)
                await cases.openCourtCasesModal();
        }
        catch (err) {
            showToast(err instanceof Error ? err.message : "केस उघडता आली नाही.", "err");
        }
    });
    containerEl.querySelector("#dashExcelBtn")?.addEventListener("click", () => actions.onExportExcel?.());
    containerEl.querySelector("#dashMonthActBtn")?.addEventListener("click", () => actions.onOpenMonthActivity?.());
    containerEl.querySelector("#dashPreviewBtn")?.addEventListener("click", () => actions.onOpenInterestPreview?.());
    containerEl.querySelector("#dashTodaySummaryBtn")?.addEventListener("click", () => openTodaySummaryModal(actions));
    containerEl.querySelector("#dashQuickBackupBtn")?.addEventListener("click", () => actions.onTriggerBackup?.());
    containerEl.querySelector("#dashSnapshotsBtn")?.addEventListener("click", () => actions.onOpenBackupSnapshots?.());
    containerEl.querySelector("#dashWeeklyEncBtn")?.addEventListener("click", () => actions.onOpenWeeklyBackup?.({ share: false }));
    containerEl.querySelector("#dashWeeklyShareBtn")?.addEventListener("click", () => actions.onOpenWeeklyBackup?.({ share: true }));
    containerEl.querySelector("#dashWeeklyDismissBtn")?.addEventListener("click", () => {
        dismissWeeklyBackupReminder(getState().user?.uid, todayIso);
        renderDashboard(containerEl, actions, true);
    });
    containerEl.querySelector("#dashAccountsTile")?.addEventListener("click", () => actions.onOpenDrill?.("accounts"));
    containerEl.querySelector("#dashPrincipalTile")?.addEventListener("click", () => actions.onOpenDrill?.("principal"));
    containerEl.querySelector("#dashExpectedTile")?.addEventListener("click", () => actions.onOpenDrill?.("interest"));
    containerEl.querySelector("#dashCollectedTile")?.addEventListener("click", () => actions.onOpenDrill?.("collected"));
    containerEl.querySelector("#dashCurPendTile")?.addEventListener("click", () => openPendingSplitModal("current", actions));
    containerEl.querySelector("#dashPastPendTile")?.addEventListener("click", () => openPendingSplitModal("past", actions));
    containerEl.querySelector("#dashOpenUdhaariBtn")?.addEventListener("click", () => actions.onOpenUdhaari?.("pending"));
    containerEl.querySelector("#dashOpenCashbookBtn")?.addEventListener("click", () => actions.onOpenCashbook?.());
    containerEl.querySelector("#dashOpenEmiBtn")?.addEventListener("click", () => actions.onOpenEmi?.());
    containerEl.querySelector("#dashOpenGuardianBtn")?.addEventListener("click", () => actions.onOpenGuardian?.());
    containerEl.querySelector("#dashOpenAnalyticsBtn")?.addEventListener("click", () => actions.onOpenAnalytics?.("yearly"));
    containerEl.querySelector("#dashOpenRiskBtn")?.addEventListener("click", () => actions.onOpenAnalytics?.("risk"));
    containerEl.querySelector("#dashOpenAuditBtn")?.addEventListener("click", () => actions.onOpenAudit?.());
    containerEl.querySelector("#dashOpenGlobalSearchBtn")?.addEventListener("click", () => actions.onOpenUniversalSearch?.());
}
