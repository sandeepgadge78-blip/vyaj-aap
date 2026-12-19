// व्याज Infinity X - Advanced Business Analytics, Repayment-History-Only Risk Radar, Financial Audit Link व Universal Search Engine (src-ts/features/analytics-pro.ts)
import { getState, getUnifiedMonthReport } from "../core/store.js";
import { toPaise, formatRupeesInr, formatPaiseInr, compareYm, extractYm, fmtYmMr, prevYm, nextYm, getIstTodayIso, getIstCurrentYm, getIstParts } from "../core/ledger-v16.js";
import { computeBorrowerLedgersBatchInWorker, computeBorrowerLedgersBatchSyncIfReady } from "../core/wasm-engine.js";
import { openFinancialAuditModal } from "../guardian/financial-audit.js";
import { esc, fmtDateShort, openModal, closeModal } from "../ui/dom-utils.js";
import { svgIcon } from "../ui/icons.js";
// =========================================================================
// १. प्रत्यक्ष परतफेडीच्या इतिहासावर आधारित Customer Risk इंजिन
// (सरकारी / खासगी नोकरीचा कोणताही वापर नाही — फक्त वास्तविक पेमेंट वर्तन)
// =========================================================================
function evaluateRepaymentHistory(b, targetYm) {
    const startYm = String(b?.startYm || "").trim().slice(0, 7);
    const curYm = String(targetYm || getIstCurrentYm()).trim().slice(0, 7);
    const paidMonths = b?.paidMonths || {};
    const partialPayments = b?.partialPayments || {};
    // गेल्या जास्तीत जास्त २४ पूर्ण झालेल्या महिन्यांतील वेळेवर परतफेडीचा इतिहास काढा
    let elapsedMonths = 0;
    let fullyPaidPast = 0;
    let partialPast = 0;
    if (/^\d{4}-\d{2}$/.test(startYm) && compareYm(startYm, curYm) < 0) {
        let cursor = startYm;
        let guard = 0;
        const monthsList = [];
        while (compareYm(cursor, curYm) < 0 && guard < 120) {
            monthsList.push(cursor);
            cursor = nextYm(cursor);
            guard += 1;
        }
        const recentMonths = monthsList.slice(-24);
        elapsedMonths = recentMonths.length;
        recentMonths.forEach((m) => {
            if (paidMonths[m])
                fullyPaidPast += 1;
            else if (toPaise(partialPayments[m] || 0) > 0n)
                partialPast += 1;
        });
    }
    // Passbook मधील रद्द न झालेल्या प्रत्यक्ष जमा नोंदी मोजा
    const validPayCount = (Array.isArray(b?.paymentHistory) ? b.paymentHistory : [])
        .filter((p) => p && !p.isReversed && p.type !== "PAYMENT_REVERSAL" && toPaise(p.amount || 0) > 0n)
        .length;
    const repaymentRatePct = elapsedMonths > 0
        ? Math.round(((fullyPaidPast + partialPast * 0.5) / elapsedMonths) * 100)
        : 100;
    return { elapsedMonths, fullyPaidPast, partialPast, validPayCount, repaymentRatePct };
}
export function computeCustomerRisk(b, ledger, todayIso = getIstTodayIso()) {
    if (!b || ledger?.isClosed || b.accountStatus === "closed") {
        return {
            level: "closed",
            icon: "●",
            label: "बंद खाते",
            color: "var(--muted)",
            score: 0,
            reasons: ["खाते बंद आहे"],
            historyStats: null
        };
    }
    let score = 0;
    const reasons = [];
    const mIntP = toPaise(ledger?.monthlyInterest || 0);
    const pastDueP = toPaise(ledger?.pastDue || 0);
    const remCurP = toPaise(ledger?.remainingThisMonth || 0);
    const totPayP = toPaise(ledger?.totalPayable || 0);
    const pastPendingMonthsCount = (ledger?.pastPendingMonths || []).filter((x) => x.remaining > 0).length;
    const hist = evaluateRepaymentHistory(b, ledger?.ym || getIstCurrentYm());
    // १. मागील थकीत महिने व थकबाकीचे प्रमाण (सर्वाधिक महत्त्व)
    if (pastDueP > 0n) {
        if (pastPendingMonthsCount >= 3 || (mIntP > 0n && pastDueP >= mIntP * 3n)) {
            score += 58;
            reasons.push(`${Math.max(3, pastPendingMonthsCount)} महिन्यांची मोठी थकबाकी (${formatPaiseInr(pastDueP)})`);
        }
        else if (pastPendingMonthsCount >= 2 || (mIntP > 0n && pastDueP >= mIntP * 2n)) {
            score += 46;
            reasons.push(`२ महिन्यांची थकबाकी (${formatPaiseInr(pastDueP)})`);
        }
        else if (mIntP > 0n && pastDueP >= mIntP) {
            score += 32;
            reasons.push(`१ महिन्याची मागील थकबाकी (${formatPaiseInr(pastDueP)})`);
        }
        else {
            score += 18;
            reasons.push(`मागील अर्धवट बाकी (${formatPaiseInr(pastDueP)})`);
        }
    }
    // २. प्रत्यक्ष परतफेडीच्या इतिहासाचा दर (नोकरीऐवजी खऱ्या पेमेंट ट्रॅक रेकॉर्डवर आधारित)
    if (hist.elapsedMonths >= 2) {
        if (hist.repaymentRatePct < 45) {
            score += 22;
            reasons.push(`परतफेड इतिहास कमकुवत (${hist.fullyPaidPast}/${hist.elapsedMonths} महिने पूर्ण)`);
        }
        else if (hist.repaymentRatePct < 75) {
            score += 10;
            reasons.push(`अनियमित परतफेड (${hist.repaymentRatePct}%)`);
        }
        else if (hist.repaymentRatePct >= 90 && hist.fullyPaidPast >= 3 && pastDueP === 0n) {
            score = Math.max(0, score - 8);
        }
    }
    // ३. तुटलेले / निघून गेलेले वायदे (पुढचा नवीन वायदा असल्यास दुहेरी दंड टाळा)
    const pendingDates = new Set();
    const doneDates = new Set();
    if (Array.isArray(b.promiseList)) {
        b.promiseList.forEach((p) => {
            if (!p || !p.date)
                return;
            const s = String(p.date).slice(0, 10);
            if (!/^\d{4}-\d{2}-\d{2}$/.test(s))
                return;
            if (p.status === "done")
                doneDates.add(s);
            else
                pendingDates.add(s);
        });
    }
    [b.promiseDate1, b.promiseDate2, b.promiseDate3].forEach((d) => {
        const s = String(d || "").slice(0, 10);
        if (/^\d{4}-\d{2}-\d{2}$/.test(s) && !doneDates.has(s))
            pendingDates.add(s);
    });
    let expiredPromises = 0;
    let hasUpcomingPromise = false;
    pendingDates.forEach((d) => {
        if (d < todayIso)
            expiredPromises += 1;
        else
            hasUpcomingPromise = true;
    });
    if (totPayP > 0n && expiredPromises > 0) {
        const weight = hasUpcomingPromise ? 0.5 : 1;
        if (expiredPromises >= 2) {
            score += Math.round(24 * weight);
            reasons.push(`${expiredPromises} वायदे वेळेवर पूर्ण झाले नाहीत`);
        }
        else {
            score += Math.round(14 * weight);
            reasons.push("१ वायदा तारीख निघून गेली");
        }
    }
    // ४. चालू महिन्याच्या देय तारखेपेक्षा विलंब
    const todayDay = getIstParts().day;
    const dueDay = Number(b.interestDay || 0);
    if (ledger?.status !== "paid" && remCurP > 0n) {
        if (dueDay > 0 && todayDay > dueDay) {
            score += 14;
            reasons.push(`देय तारीख (${dueDay}) उलटली`);
        }
        else if (ledger?.status === "partial") {
            score += 6;
            reasons.push("चालू महिना अर्धवट जमा");
        }
    }
    score = Math.max(0, Math.min(100, score));
    if (totPayP === 0n && pastDueP === 0n) {
        const goodTxt = hist.fullyPaidPast >= 2
            ? `उत्कृष्ट परतफेड इतिहास (${hist.fullyPaidPast} महिने पूर्ण जमा)`
            : "सर्व व्याज वेळेवर पूर्ण जमा";
        return {
            level: "low",
            icon: "●",
            label: "वेळेवर / सुरक्षित",
            color: "var(--accent-2)",
            score: 0,
            reasons: [goodTxt],
            historyStats: hist
        };
    }
    if (score >= 50) {
        return {
            level: "high",
            icon: "●",
            label: "जास्त जोखीम",
            color: "var(--danger)",
            score,
            reasons: reasons.length ? reasons : ["मोठी थकबाकी प्रलंबित"],
            historyStats: hist
        };
    }
    if (score >= 20) {
        return {
            level: "medium",
            icon: "●",
            label: "मध्यम जोखीम",
            color: "var(--warn)",
            score,
            reasons: reasons.length ? reasons : ["परतफेडीवर लक्ष देणे आवश्यक"],
            historyStats: hist
        };
    }
    return {
        level: "low",
        icon: "●",
        label: "वेळेवर / सुरक्षित",
        color: "var(--accent-2)",
        score,
        reasons: reasons.length ? reasons : (hist.fullyPaidPast > 0 ? [`नियमित परतफेड (${hist.repaymentRatePct}%)`] : ["नियमित खाते"]),
        historyStats: hist
    };
}
// =========================================================================
// २. १२ महिन्यांचा वार्षिक नफा, Cash Flow व पुढील वसुली अंदाज गणना
// =========================================================================
function buildYearlyAnalyticsSnapshot(history, yearly) {
    const st = getState();
    const endYm = st.activeYm || getIstCurrentYm();
    const months = [];
    let cursor = endYm;
    for (let i = 0; i < 12; i++) {
        months.push(cursor);
        cursor = prevYm(cursor);
    }
    months.reverse();
    const curRep = getUnifiedMonthReport(endYm);
    let yearlyExpectedP = 0n;
    let yearlyCollectedP = 0n;
    let yearlyCbInP = 0n;
    let yearlyCbOutP = 0n;
    const activeBorrowersAll = Array.isArray(st.borrowers) ? st.borrowers : [];
    const monthlySeries = (yearly ? months : []).map((ym) => {
        let expP = 0n;
        let colP = 0n;
        if (ym === endYm) {
            curRep.rows.forEach(({ ledger }) => {
                if (!ledger.isClosed)
                    expP += toPaise(ledger.monthlyInterest || 0);
                colP += toPaise(ledger.collectedInMonth || 0);
            });
        }
        else {
            const validBorrowers = activeBorrowersAll.filter((b) => {
                if (!b || b.isDeleted)
                    return false;
                const sYm = extractYm(b.startYm || b.loanDate);
                return !sYm || sYm <= ym;
            });
            const prepared = history.get(ym);
            const wasmBatch = prepared && prepared.length === validBorrowers.length ? { rows: prepared } : validBorrowers.length >= 25 ? computeBorrowerLedgersBatchSyncIfReady(validBorrowers, ym) : null;
            if (wasmBatch) {
                wasmBatch.rows.forEach((row) => {
                    if (row.status !== "closed")
                        expP += row.monthlyInterestPaise;
                    colP += row.collectedInMonthPaise;
                });
            }
            else {
                const rep = getUnifiedMonthReport(ym);
                rep.rows.forEach(({ ledger }) => {
                    if (!ledger.isClosed)
                        expP += toPaise(ledger.monthlyInterest || 0);
                    colP += toPaise(ledger.collectedInMonth || 0);
                });
            }
        }
        let cbInP = 0n;
        let cbOutP = 0n;
        (st.cashbook || []).forEach((e) => {
            const eYm = e?.ym || String(e?.date || "").slice(0, 7);
            if (eYm !== ym)
                return;
            if (e.type === "in")
                cbInP += toPaise(e.amount || 0);
            else
                cbOutP += toPaise(e.amount || 0);
        });
        yearlyExpectedP += expP;
        yearlyCollectedP += colP;
        yearlyCbInP += cbInP;
        yearlyCbOutP += cbOutP;
        const pct = expP > 0n ? Math.min(100, Math.round(Number((colP * 100n) / expP))) : (colP > 0n ? 100 : 0);
        return {
            ym,
            label: fmtYmMr(ym),
            expectedP: expP,
            collectedP: colP,
            cbInP,
            cbOutP,
            pct
        };
    });
    const todayIso = getIstTodayIso();
    let totalPrincipalP = 0n;
    let totalPayableP = 0n;
    let totalPastDueP = 0n;
    let nextMonthBaseIntP = 0n;
    let activeCount = 0;
    let closedCount = 0;
    const riskRows = [];
    curRep.rows.forEach(({ b, ledger }) => {
        if (ledger.isClosed) {
            closedCount += 1;
            return;
        }
        activeCount += 1;
        totalPrincipalP += toPaise(ledger.principal || 0);
        totalPayableP += toPaise(ledger.totalPayable || 0);
        totalPastDueP += toPaise(ledger.pastDue || 0);
        nextMonthBaseIntP += toPaise(ledger.monthlyInterest || 0);
        const risk = computeCustomerRisk(b, ledger, todayIso);
        riskRows.push({ b, ledger, risk });
    });
    const recent3 = monthlySeries.slice(-3);
    let r3ExpP = 0n;
    let r3ColP = 0n;
    recent3.forEach((m) => {
        r3ExpP += m.expectedP;
        r3ColP += m.collectedP;
    });
    const avgEfficiencyPct = r3ExpP > 0n
        ? Math.min(100, Math.max(10, Math.round(Number((r3ColP * 100n) / r3ExpP))))
        : 100;
    const estNextMonthP = (nextMonthBaseIntP * BigInt(avgEfficiencyPct)) / 100n;
    riskRows.sort((a, c) => c.risk.score - a.risk.score || c.ledger.totalPayable - a.ledger.totalPayable);
    const highRiskCount = riskRows.filter((r) => r.risk.level === "high").length;
    const medRiskCount = riskRows.filter((r) => r.risk.level === "medium").length;
    const lowRiskCount = riskRows.filter((r) => r.risk.level === "low").length;
    return {
        endYm,
        nextYmLabel: fmtYmMr(nextYm(endYm)),
        activeCount,
        closedCount,
        totalPrincipalP,
        totalPayableP,
        totalPastDueP,
        yearlyExpectedP,
        yearlyCollectedP,
        yearlyCbInP,
        yearlyCbOutP,
        yearlyCbNetP: yearlyCbInP - yearlyCbOutP,
        nextMonthBaseIntP,
        estNextMonthP,
        avgEfficiencyPct,
        udhaariRemaining: curRep.udhaari?.totalRemaining || 0,
        monthlySeries,
        riskRows,
        highRiskCount,
        medRiskCount,
        lowRiskCount
    };
}
// =========================================================================
// ३. Universal Search इंजिन (ग्राहक + उधारी + कॅशबुक + Audit Log एकत्र शोध)
// =========================================================================
function runUniversalSearch(query) {
    const q = String(query || "").trim().toLowerCase();
    if (!q)
        return { hasQuery: false, borrowers: [], udhaari: [], cashbook: [], auditLogs: [] };
    const st = getState();
    const report = getUnifiedMonthReport();
    const ledgerMap = new Map();
    report.rows.forEach(({ b, ledger }) => ledgerMap.set(b.id, ledger));
    const borrowers = (st.borrowers || [])
        .filter((b) => {
        if (!b)
            return false;
        const hay = `${b.name || ""} ${b.mobile || ""} ${b.loanLabel || ""} ${b.guarantor || ""} ${b.extraGuarantors || ""} ${b.companyDept || ""} ${b.note || ""} ${b.principal || ""}`.toLowerCase();
        return hay.includes(q);
    })
        .slice(0, 20)
        .map((b) => ({ b, ledger: ledgerMap.get(b.id) || null }));
    const udhaari = (st.udhaari || [])
        .filter((u) => {
        if (!u || u.isDeleted)
            return false;
        const hay = `${u.name || ""} ${u.mobile || ""} ${u.note || ""} ${u.amount || ""}`.toLowerCase();
        return hay.includes(q);
    })
        .slice(0, 15);
    const cashbook = (st.cashbook || [])
        .filter((c) => {
        if (!c)
            return false;
        const hay = `${c.note || ""} ${c.mode || ""} ${c.date || ""} ${c.amount || ""}`.toLowerCase();
        return hay.includes(q);
    })
        .slice(0, 15);
    const auditLogs = (st.auditLogs || [])
        .filter((l) => {
        if (!l)
            return false;
        const hay = `${l.action || ""} ${l.details || ""} ${l.by || ""} ${l.ts || ""}`.toLowerCase();
        return hay.includes(q);
    })
        .slice(0, 15);
    return { hasQuery: true, borrowers, udhaari, cashbook, auditLogs };
}
function renderUniversalSearchResultsHtml(query, hideAmounts) {
    const res = runUniversalSearch(query);
    if (!res.hasQuery) {
        return `<div class="meta-box muted" style="text-align:center; padding:18px;">ग्राहकाचे नाव, मोबाईल, जामीनदार, उधारी, कॅशबुक खर्च किंवा Audit Log शोधण्यासाठी वर टाइप करा.</div>`;
    }
    const totalHits = res.borrowers.length + res.udhaari.length + res.cashbook.length + res.auditLogs.length;
    if (!totalHits) {
        return `<div class="meta-box muted" style="text-align:center; padding:18px;">"${esc(query)}" साठी संपूर्ण अ‍ॅपमध्ये कोणतीही नोंद सापडली नाही.</div>`;
    }
    const sections = [];
    if (res.borrowers.length) {
        sections.push(`
      <div class="muted" style="font-size:0.7rem; font-weight:800; margin:6px 0 4px;">${svgIcon("users", 12)} ग्राहक खाती (${res.borrowers.length})</div>
      ${res.borrowers.map(({ b, ledger }) => `
        <div class="meta-box row-between" style="margin-bottom:5px; gap:6px;">
          <div style="min-width:0;">
            <strong style="font-size:0.82rem;">${esc(b.name)}</strong>
            ${b.isDeleted ? `<span class="badge pending">Recycle Bin</span>` : (b.accountStatus === "closed" ? `<span class="badge">बंद</span>` : "")}
            <div class="muted" style="font-size:0.69rem;">
              मुद्दल: <strong class="gold-text">${formatRupeesInr(b.principal || 0, hideAmounts)}</strong>
              ${ledger ? ` • बाकी: <strong class="${ledger.totalPayable > 0 ? "err" : "ok"}">${formatRupeesInr(ledger.totalPayable, hideAmounts)}</strong>` : ""}
              ${b.mobile ? ` • ${esc(b.mobile)}` : ""}
            </div>
          </div>
          ${!b.isDeleted ? `<button type="button" class="primary xs" data-us-jump="${esc(b.id)}">पहा</button>` : `<button type="button" class="warn xs" data-us-recycle="1">Bin</button>`}
        </div>
      `).join("")}
    `);
    }
    if (res.udhaari.length) {
        sections.push(`
      <div class="muted" style="font-size:0.7rem; font-weight:800; margin:8px 0 4px;">${svgIcon("handshake", 12)} स्वतंत्र उधारी (${res.udhaari.length})</div>
      ${res.udhaari.map((u) => {
            const isConv = Boolean(u.convertedToBorrowerId || u.status === "converted");
            const rem = isConv ? 0 : Math.max(0, Number(u.amount || 0) - Number(u.paidAmount || 0));
            return `
          <div class="meta-box row-between" style="margin-bottom:5px;">
            <div>
              <strong style="font-size:0.8rem;">${esc(u.name || "व्यक्ती")}</strong>
              <div class="muted" style="font-size:0.69rem;">एकूण: ${formatRupeesInr(u.amount || 0, hideAmounts)} • ${isConv ? `<span class="ok">व्याज खात्यात वर्ग</span>` : `बाकी: <strong class="${rem > 0 ? "err" : "ok"}">${formatRupeesInr(rem, hideAmounts)}</strong>`}</div>
            </div>
            <button type="button" class="purple xs" data-us-udhaari="1">उघडा</button>
          </div>
        `;
        }).join("")}
    `);
    }
    if (res.cashbook.length) {
        sections.push(`
      <div class="muted" style="font-size:0.7rem; font-weight:800; margin:8px 0 4px;">${svgIcon("book", 12)} कॅशबुक नोंदी (${res.cashbook.length})</div>
      ${res.cashbook.map((c) => `
        <div class="meta-box row-between" style="margin-bottom:5px;">
          <div>
            <strong style="font-size:0.78rem;">${esc(c.note || "")}</strong>
            <div class="muted" style="font-size:0.68rem;">${esc(fmtDateShort(c.date))} • ${esc(c.mode || "Cash")}</div>
          </div>
          <div class="row" style="gap:5px;">
            <strong class="${c.type === "in" ? "ok" : "err"}">${c.type === "in" ? "+" : "-"}${formatRupeesInr(c.amount || 0, hideAmounts)}</strong>
            <button type="button" class="xs" data-us-cb="1">पहा</button>
          </div>
        </div>
      `).join("")}
    `);
    }
    if (res.auditLogs.length) {
        sections.push(`
      <div class="muted" style="font-size:0.7rem; font-weight:800; margin:8px 0 4px;">${svgIcon("list", 12)} Audit Log नोंदी (${res.auditLogs.length})</div>
      ${res.auditLogs.map((l) => `
        <div class="meta-box" style="margin-bottom:5px; font-size:0.73rem;">
          <div class="row-between">
            <strong>${esc(l.action)}</strong>
            <span class="muted" style="font-size:0.65rem;">${esc(fmtDateShort(l.ts))}</span>
          </div>
          <div class="muted" style="font-size:0.7rem;">${esc(l.details)}</div>
        </div>
      `).join("")}
    `);
    }
    return sections.join("");
}
// =========================================================================
// ४. मुख्य Analytics Pro, Repayment Risk Radar व Universal Search Modal
// =========================================================================
let analyticsTab = "yearly";
let riskFilter = "all";
let lastSearchText = "";
export function openAnalyticsProModal(callbacks = {}, initialTab = "yearly") {
    analyticsTab = initialTab;
    const history = new Map();
    let source;
    let asOf = "";
    let generation = 0;
    const cancel = () => { generation++; };
    const renderInner = (fallback = false) => {
        const st = getState();
        const hide = Boolean(st.ui?.hideAmounts);
        const today = getIstTodayIso();
        if (source?.borrowers !== st.borrowers || source?.activeYm !== st.activeYm || asOf !== today) {
            history.clear();
            source = st;
            asOf = today;
        }
        if (analyticsTab === "yearly" && st.borrowers.length >= 100 && !history.size && !fallback && typeof Worker !== "undefined") {
            const ticket = ++generation;
            openModal("analyticsProModal", '<p>वार्षिक अहवाल तयार होत आहे…</p>', { onClose: cancel });
            void (async () => {
                let ym = st.activeYm || getIstCurrentYm();
                for (let n = 0; n < 11; n++) {
                    ym = prevYm(ym);
                    const rows = st.borrowers.filter(b => !b.isDeleted && (extractYm(b.startYm || b.loanDate) || ym) <= ym);
                    const batch = await computeBorrowerLedgersBatchInWorker(rows, ym, { asOfIso: today });
                    if (ticket !== generation || st.user !== getState().user)
                        return;
                    if (st.borrowers !== getState().borrowers || st.activeYm !== getState().activeYm || today !== getIstTodayIso()) {
                        history.clear();
                        renderInner(true);
                        return;
                    }
                    history.set(ym, batch.rows);
                }
                renderInner(true);
            })().catch(() => {
                if (ticket === generation && st.user === getState().user) {
                    history.clear();
                    renderInner(true);
                }
            });
            return;
        }
        const snap = buildYearlyAnalyticsSnapshot(history, analyticsTab === "yearly");
        let bodyHtml = "";
        if (analyticsTab === "yearly") {
            let maxValP = 1n;
            snap.monthlySeries.forEach((m) => {
                if (m.expectedP > maxValP)
                    maxValP = m.expectedP;
                if (m.collectedP > maxValP)
                    maxValP = m.collectedP;
            });
            const barsHtml = snap.monthlySeries.slice().reverse().map((m) => {
                const expW = maxValP > 0n ? Math.max(2, Math.round(Number((m.expectedP * 100n) / maxValP))) : 0;
                const colW = maxValP > 0n ? Math.round(Number((m.collectedP * 100n) / maxValP)) : 0;
                const pctCol = m.pct >= 80 ? "var(--accent-2)" : m.pct >= 50 ? "var(--warn)" : "var(--danger)";
                return `
          <div style="padding:6px 0; border-bottom:1px dashed var(--border);">
            <div class="row-between" style="font-size:0.74rem; margin-bottom:4px;">
              <strong>${esc(m.label)}</strong>
              <span>
                <strong class="ok">${formatPaiseInr(m.collectedP, false, hide)}</strong>
                <span class="muted"> / ${formatPaiseInr(m.expectedP, false, hide)}</span>
                <span style="color:${pctCol}; font-weight:800; margin-left:4px;">(${m.pct}%)</span>
              </span>
            </div>
            <div style="position:relative; height:9px; border-radius:99px; background:rgba(255,255,255,0.08); overflow:hidden;">
              <div style="position:absolute; inset:0 auto 0 0; width:${expW}%; background:rgba(125,211,252,0.22); border-radius:99px;"></div>
              <div style="position:absolute; inset:0 auto 0 0; width:${colW}%; background:linear-gradient(90deg, #10b981, #38bdf8); border-radius:99px;"></div>
            </div>
          </div>
        `;
            }).join("");
            const yearlyPct = snap.yearlyExpectedP > 0n
                ? Math.min(100, Math.round(Number((snap.yearlyCollectedP * 100n) / snap.yearlyExpectedP)))
                : 0;
            bodyHtml = `
        <div class="grid-2" style="gap:7px; margin-bottom:8px;">
          <div class="meta-box">
            <div class="muted" style="font-size:0.68rem;">एकूण सक्रिय गुंतवणूक</div>
            <strong class="gold-text" style="font-size:1rem;">${formatPaiseInr(snap.totalPrincipalP, false, hide)}</strong>
            <div class="muted" style="font-size:0.66rem;">सक्रिय: ${snap.activeCount} • बंद: ${snap.closedCount}</div>
          </div>
          <div class="meta-box">
            <div class="muted" style="font-size:0.68rem;">१२ महिन्यांत जमा व्याज</div>
            <strong class="ok" style="font-size:1rem;">${formatPaiseInr(snap.yearlyCollectedP, false, hide)}</strong>
            <div class="muted" style="font-size:0.66rem;">वसुली दर: <strong>${yearlyPct}%</strong></div>
          </div>
          <div class="meta-box">
            <div class="muted" style="font-size:0.68rem;">एकूण थकबाकी (चालू + मागील)</div>
            <strong class="err" style="font-size:1rem;">${formatPaiseInr(snap.totalPayableP, false, hide)}</strong>
            <div class="muted" style="font-size:0.66rem;">स्वतंत्र उधारी बाकी: ${formatRupeesInr(snap.udhaariRemaining, hide)}</div>
          </div>
          <div class="meta-box" style="border-left:3px solid var(--accent);">
            <div class="muted" style="font-size:0.68rem;">पुढील महिना अंदाज (${esc(snap.nextYmLabel)})</div>
            <strong style="color:var(--accent); font-size:1rem;">${formatPaiseInr(snap.estNextMonthP, false, hide)}</strong>
            <div class="muted" style="font-size:0.66rem;">कमाल: ${formatPaiseInr(snap.nextMonthBaseIntP, false, hide)} (${snap.avgEfficiencyPct}% गती)</div>
          </div>
        </div>

        <button type="button" class="primary sm btn-ic-row" style="width:100%; margin-bottom:8px;" id="anOpenAuditBtn">
          ${svgIcon("shieldCheck", 14)} स्वतंत्र आर्थिक पडताळणी व खाती ताळमेळ (Audit)
        </button>

        <div class="meta-box" style="margin-bottom:8px;">
          <div class="row-between" style="font-size:0.75rem;">
            <strong>वार्षिक कॅशबुक Cash Flow (१२ महिने)</strong>
            <strong class="${snap.yearlyCbNetP >= 0n ? "ok" : "err"}">${snap.yearlyCbNetP >= 0n ? "+" : ""}${formatPaiseInr(snap.yearlyCbNetP, false, hide)}</strong>
          </div>
          <div class="muted" style="font-size:0.69rem; margin-top:3px;">
            जमा (In): <span class="ok">${formatPaiseInr(snap.yearlyCbInP, false, hide)}</span> •
            खर्च (Out): <span class="err">${formatPaiseInr(snap.yearlyCbOutP, false, hide)}</span>
          </div>
        </div>

        <div class="meta-box">
          <div class="row-between" style="margin-bottom:4px;">
            <strong style="font-size:0.78rem;">महिनानिहाय व्याज वसुली चार्ट (शेवटचे १२ महिने)</strong>
            <span class="muted" style="font-size:0.66rem;">${esc(fmtYmMr(snap.endYm))} पर्यंत</span>
          </div>
          <div style="max-height:32vh; overflow-y:auto;">${barsHtml}</div>
        </div>
      `;
        }
        else if (analyticsTab === "risk") {
            const filtered = riskFilter === "all"
                ? snap.riskRows
                : snap.riskRows.filter((r) => r.risk.level === riskFilter);
            const listHtml = filtered.length
                ? filtered.map(({ b, ledger, risk }) => `
            <div class="meta-box" style="margin-bottom:6px; border-left:3px solid ${risk.color};">
              <div class="row-between" style="gap:6px;">
                <div style="min-width:0;">
                  <strong style="font-size:0.84rem;"><span style="color:${risk.color};">●</span> ${esc(b.name)}</strong>
                  <span class="badge" style="margin-left:4px; border-color:${risk.color}; color:${risk.color};">${esc(risk.label)} (${risk.score})</span>
                </div>
                <button type="button" class="primary xs" data-an-jump="${esc(b.id)}">पहा</button>
              </div>
              <div class="muted" style="font-size:0.7rem; margin-top:3px;">
                मुद्दल: <strong class="gold-text">${formatRupeesInr(ledger.principal, hide)}</strong> •
                एकूण बाकी: <strong class="${ledger.totalPayable > 0 ? "err" : "ok"}">${formatRupeesInr(ledger.totalPayable, hide)}</strong>
                ${risk.historyStats?.elapsedMonths ? ` • परतफेड दर: <strong>${risk.historyStats.repaymentRatePct}%</strong>` : ""}
              </div>
              <div style="font-size:0.7rem; margin-top:2px; color:${risk.color};">
                ${esc(risk.reasons.join(" • "))}
              </div>
            </div>
          `).join("")
                : `<div class="meta-box muted" style="text-align:center; padding:18px;">या गटामध्ये एकही ग्राहक खाते नाही.</div>`;
            bodyHtml = `
        <div class="muted" style="font-size:0.69rem; margin-bottom:7px;">
          ही जोखीम केवळ प्रत्यक्ष परतफेडीचा इतिहास, थकीत महिने आणि वायद्यांवर आधारित आहे.
        </div>
        <div class="grid-3" style="gap:6px; margin-bottom:8px;">
          <button type="button" class="meta-box" data-rf="high" style="text-align:center; cursor:pointer; border-color:${riskFilter === "high" ? "var(--danger)" : "var(--border)"};">
            <div style="font-size:0.68rem;" class="err">● जास्त जोखीम</div>
            <strong class="err" style="font-size:1.05rem;">${snap.highRiskCount}</strong>
          </button>
          <button type="button" class="meta-box" data-rf="medium" style="text-align:center; cursor:pointer; border-color:${riskFilter === "medium" ? "var(--warn)" : "var(--border)"};">
            <div style="font-size:0.68rem;" class="warn-text">● मध्यम जोखीम</div>
            <strong class="warn-text" style="font-size:1.05rem;">${snap.medRiskCount}</strong>
          </button>
          <button type="button" class="meta-box" data-rf="low" style="text-align:center; cursor:pointer; border-color:${riskFilter === "low" ? "var(--accent-2)" : "var(--border)"};">
            <div style="font-size:0.68rem;" class="ok">● सुरक्षित</div>
            <strong class="ok" style="font-size:1.05rem;">${snap.lowRiskCount}</strong>
          </button>
        </div>
        ${riskFilter !== "all" ? `<button type="button" class="xs" style="width:100%; margin-bottom:7px;" data-rf="all">सर्व सक्रिय खाती दाखवा (${snap.riskRows.length})</button>` : ""}
        <div style="max-height:44vh; overflow-y:auto;">${listHtml}</div>
      `;
        }
        else {
            bodyHtml = `
        <div class="row" style="gap:6px; margin-bottom:8px;">
          <input type="text" id="usSearchInput" value="${esc(lastSearchText)}" placeholder="नाव, मोबाईल, जामीनदार, उधारी, कॅशबुक शोधा..." style="flex:1;" />
          <button type="button" class="xs" id="usClearBtn">साफ</button>
        </div>
        <div id="usResultsBox" style="max-height:52vh; overflow-y:auto;">
          ${renderUniversalSearchResultsHtml(lastSearchText, hide)}
        </div>
      `;
        }
        openModal("analyticsProModal", `
      <div class="modal-head">
        <div>
          <h3>${svgIcon("barChart", 16)} Business Analytics व स्मार्ट शोध</h3>
          <div class="muted" style="font-size:0.7rem;">वार्षिक नफा, Cash Flow, परतफेड जोखीम व Universal Search</div>
        </div>
        <button type="button" class="sm" id="anCloseBtn">बंद</button>
      </div>

      <div class="grid-3" style="gap:5px; margin-bottom:10px;">
        <button type="button" class="seg-btn btn-ic-row ${analyticsTab === "yearly" ? "is-active" : ""}" data-antab="yearly">${svgIcon("barChart", 13)} वार्षिक नफा</button>
        <button type="button" class="seg-btn btn-ic-row ${analyticsTab === "risk" ? "is-active" : ""}" data-antab="risk">${svgIcon("target", 13)} Risk (${snap.highRiskCount})</button>
        <button type="button" class="seg-btn btn-ic-row ${analyticsTab === "search" ? "is-active" : ""}" data-antab="search">${svgIcon("search", 13)} शोध</button>
      </div>

      <div>${bodyHtml}</div>
    `, {
            maxWidth: "600px",
            onAfterRender: (card) => {
                if (!card)
                    return;
                card.querySelector("#anCloseBtn")?.addEventListener("click", () => closeModal("analyticsProModal"));
                card.querySelector("#anOpenAuditBtn")?.addEventListener("click", () => {
                    closeModal("analyticsProModal");
                    openFinancialAuditModal(callbacks);
                });
                card.querySelectorAll("[data-antab]").forEach((btn) => {
                    btn.addEventListener("click", () => {
                        analyticsTab = btn.getAttribute("data-antab");
                        renderInner();
                    });
                });
                card.querySelectorAll("[data-rf]").forEach((btn) => {
                    btn.addEventListener("click", () => {
                        riskFilter = btn.getAttribute("data-rf");
                        renderInner();
                    });
                });
                card.querySelectorAll("[data-an-jump]").forEach((btn) => {
                    btn.addEventListener("click", () => {
                        closeModal("analyticsProModal");
                        callbacks.onJumpBorrower?.(btn.getAttribute("data-an-jump") || undefined);
                    });
                });
                const usInp = card.querySelector("#usSearchInput");
                const usBox = card.querySelector("#usResultsBox");
                if (usInp && usBox) {
                    usInp.focus();
                    const len = usInp.value.length;
                    try {
                        usInp.setSelectionRange(len, len);
                    }
                    catch { /* ignore */ }
                    usInp.addEventListener("input", () => {
                        lastSearchText = usInp.value;
                        usBox.innerHTML = renderUniversalSearchResultsHtml(lastSearchText, hide);
                    });
                    card.querySelector("#usClearBtn")?.addEventListener("click", () => {
                        lastSearchText = "";
                        usInp.value = "";
                        usBox.innerHTML = renderUniversalSearchResultsHtml("", hide);
                        usInp.focus();
                    });
                    usBox.addEventListener("click", (ev) => {
                        const target = ev.target;
                        const jumpBtn = target?.closest("[data-us-jump]");
                        if (jumpBtn) {
                            closeModal("analyticsProModal");
                            callbacks.onJumpBorrower?.(jumpBtn.getAttribute("data-us-jump") || undefined);
                            return;
                        }
                        if (target?.closest("[data-us-udhaari]")) {
                            closeModal("analyticsProModal");
                            callbacks.onOpenUdhaari?.();
                            return;
                        }
                        if (target?.closest("[data-us-cb]")) {
                            closeModal("analyticsProModal");
                            callbacks.onOpenCashbook?.();
                            return;
                        }
                        if (target?.closest("[data-us-recycle]")) {
                            closeModal("analyticsProModal");
                            callbacks.onOpenRecycle?.();
                        }
                    });
                }
            }
        });
    };
    renderInner();
}
export function openUniversalSearchModal(callbacks = {}) {
    openAnalyticsProModal(callbacks, "search");
}
