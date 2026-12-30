import { getState, getUnifiedMonthReport } from "../core/store.js";
import { toPaise, paiseToRupees, formatRupeesInr, fmtYmMr, compareYm, extractYm, getIstCurrentYm, getOpeningPrincipalPaise, getAdvanceWalletBalancePaise } from "../core/ledger-v16.js";
import { esc, openModal, closeModal } from "../ui/dom-utils.js";
import { svgIcon } from "../ui/icons.js";
export function runFinancialReconciliationAudit(targetYm) {
    const st = getState();
    const ym = targetYm || st.activeYm || getIstCurrentYm();
    const report = getUnifiedMonthReport(ym);
    const activeRows = (report.rows || []).filter(({ ledger }) => !ledger.isClosed);
    const zeroInterestAccounts = [];
    const principalDiscrepancies = [];
    const collectionDiscrepancies = [];
    const walletDiscrepancies = [];
    let sumPrincipalP = 0n;
    let sumExpectedIntP = 0n;
    let sumCollectedP = 0n;
    let sumCurPendingP = 0n;
    let sumPastPendingP = 0n;
    let sumLateFeeP = 0n;
    let sumTotalPayableP = 0n;
    let sumWalletP = 0n;
    let fullPaidCount = 0;
    let partialCount = 0;
    let unpaidCount = 0;
    activeRows.forEach(({ b, ledger }) => {
        sumPrincipalP += ledger.principalPaise;
        sumExpectedIntP += ledger.monthlyInterestPaise;
        sumCollectedP += ledger.collectedInMonthPaise;
        sumCurPendingP += ledger.remainingThisMonthPaise;
        sumPastPendingP += ledger.pastDuePaise;
        sumLateFeeP += ledger.lateFeePaise;
        sumTotalPayableP += ledger.totalPayablePaise;
        sumWalletP += ledger.walletBalancePaise;
        if (ledger.monthlyInterestPaise === 0n) {
            let reason = "चालू महिन्याचे देय व्याज ₹0 निघाले";
            if (b.startYm && compareYm(b.startYm, ym) > 0) {
                reason = `हिशोब सुरू महिना (${fmtYmMr(b.startYm)}) चालू महिन्यापेक्षा पुढील आहे`;
            }
            else if (ledger.principalPaise <= 0n) {
                reason = "सध्याचे मुद्दल ₹0 आहे";
            }
            else if (Number(b.rate || 0) <= 0 && !ledger.isFixedInterest) {
                reason = "व्याज दर 0% सेव्ह आहे";
            }
            else if (ledger.isLocked) {
                reason = "या महिन्याचे व्याज ₹0 वर लॉक आहे";
            }
            zeroInterestAccounts.push({
                id: b.id,
                name: b.name || "ग्राहक",
                principal: ledger.principal,
                rate: Number(b.rate || 0),
                reason
            });
        }
        else if (ledger.status === "paid") {
            fullPaidCount += 1;
        }
        else if (ledger.status === "partial") {
            partialCount += 1;
        }
        else {
            unpaidCount += 1;
        }
        const openingP = getOpeningPrincipalPaise(b);
        const seenPrinKeys = new Set();
        let extraP = 0n;
        (Array.isArray(b.extraPrincipals) ? b.extraPrincipals : []).forEach((ev) => {
            if (!ev)
                return;
            const amtP = toPaise(ev.amount || 0);
            if (amtP <= 0n)
                return;
            const evYm = extractYm(ev.ym || ev.date);
            seenPrinKeys.add(`ADD|${String(ev.date || "").slice(0, 10)}|${amtP}`);
            if (!evYm || compareYm(evYm, ym) <= 0)
                extraP += amtP;
        });
        let reducedP = 0n;
        (Array.isArray(b.principalReductions) ? b.principalReductions : []).forEach((ev) => {
            if (!ev)
                return;
            const amtP = toPaise(ev.amount || 0);
            if (amtP <= 0n)
                return;
            const evYm = extractYm(ev.ym || ev.date);
            seenPrinKeys.add(`SUB|${String(ev.date || "").slice(0, 10)}|${amtP}`);
            if (!evYm || compareYm(evYm, ym) <= 0)
                reducedP += amtP;
        });
        (Array.isArray(b.principalHistory) ? b.principalHistory : []).forEach((ev) => {
            if (!ev)
                return;
            const rawNum = Number(ev.delta ?? ev.amount ?? 0);
            if (!Number.isFinite(rawNum) || rawNum === 0)
                return;
            const absP = toPaise(Math.abs(rawNum));
            const isRed = ev.type === "SUB" || ev.type === "RED" || ev.type === "REDUCTION" || rawNum < 0;
            const sig = `${isRed ? "SUB" : "ADD"}|${String(ev.date || "").slice(0, 10)}|${absP}`;
            if (seenPrinKeys.has(sig))
                return;
            seenPrinKeys.add(sig);
            const evYm = extractYm(ev.ym || ev.date);
            if (!evYm || compareYm(evYm, ym) <= 0) {
                if (isRed)
                    reducedP += absP;
                else
                    extraP += absP;
            }
        });
        const adjList = Array.isArray(b.principalAdjustments) ? b.principalAdjustments : [];
        const adjP = adjList
            .filter((a) => a && (!a.ym || String(a.ym).slice(0, 7) <= ym))
            .reduce((sum, a) => sum + toPaise(a.amount || 0), 0n);
        const expectedPrincipalP = openingP + extraP - reducedP + adjP;
        if (expectedPrincipalP !== ledger.principalPaise) {
            principalDiscrepancies.push({
                id: b.id,
                name: b.name || "ग्राहक",
                expected: paiseToRupees(expectedPrincipalP),
                actual: ledger.principal,
                diff: paiseToRupees(ledger.principalPaise - expectedPrincipalP),
                note: "प्रोफाईल एडिटमधून मुद्दल थेट बदललेले असू शकते"
            });
        }
        let historyMonthP = 0n;
        (Array.isArray(b.paymentHistory) ? b.paymentHistory : []).forEach((p) => {
            if (!p || p.isReversed || p.type === "PAYMENT_REVERSAL")
                return;
            if (String(p.mode || "").trim().toLowerCase() === "advance wallet")
                return;
            if (String(p.ym || "").slice(0, 7) === ym) {
                const walletP = /^\d+$/.test(String(p.walletAddedPaise || "")) ? BigInt(String(p.walletAddedPaise)) : 0n;
                const feeP = /^\d+$/.test(String(p.lateFeePaidPaise || "")) ? BigInt(String(p.lateFeePaidPaise)) : 0n;
                const netP = toPaise(p.amount || 0) - walletP - feeP;
                if (netP > 0n)
                    historyMonthP += netP;
            }
        });
        const corrections = Array.isArray(b.receiptCorrections) ? b.receiptCorrections : [];
        corrections.forEach((c) => {
            if (!c || c.isReversed)
                return;
            if (String(c.ym || "").slice(0, 7) === ym) {
                const dNum = Number(c.delta || 0);
                if (Number.isFinite(dNum)) {
                    historyMonthP += dNum < 0 ? -toPaise(-dNum) : toPaise(dNum);
                }
            }
        });
        if (historyMonthP < 0n)
            historyMonthP = 0n;
        if (historyMonthP !== ledger.collectedInMonthPaise) {
            const diffP = ledger.collectedInMonthPaise - historyMonthP;
            if (diffP > 1n || diffP < -1n) {
                collectionDiscrepancies.push({
                    id: b.id,
                    name: b.name || "ग्राहक",
                    ledgerCollected: ledger.collectedInMonth,
                    historyCollected: paiseToRupees(historyMonthP),
                    diff: paiseToRupees(diffP)
                });
            }
        }
        const w = b.v16AdvanceWallet;
        if (w && typeof w === "object") {
            const wP = getAdvanceWalletBalancePaise(b);
            const wRupeesP = toPaise(w.balance || 0);
            if (wP < 0n || wP !== wRupeesP) {
                walletDiscrepancies.push({
                    id: b.id,
                    name: b.name || "ग्राहक",
                    balancePaiseRupees: paiseToRupees(wP),
                    balanceField: Number(w.balance || 0)
                });
            }
        }
    });
    const countEquationOk = (fullPaidCount + partialCount + unpaidCount + zeroInterestAccounts.length) === activeRows.length;
    const pendingCountMatchOk = (partialCount + unpaidCount) === report.summary.curPendingCount;
    const pendingSumEquationOk = (sumCurPendingP + sumPastPendingP + sumLateFeeP) === sumTotalPayableP;
    const storeMatchOk = (sumPrincipalP === toPaise(report.summary.totalPrincipal) &&
        sumExpectedIntP === toPaise(report.summary.expectedInterest) &&
        sumCollectedP === toPaise(report.summary.collectedInterest) &&
        sumTotalPayableP === toPaise(report.summary.totalPending));
    const totalAlerts = zeroInterestAccounts.length +
        principalDiscrepancies.length +
        collectionDiscrepancies.length +
        walletDiscrepancies.length +
        (countEquationOk && pendingCountMatchOk && pendingSumEquationOk && storeMatchOk ? 0 : 1);
    return {
        ym,
        activeCount: activeRows.length,
        fullPaidCount,
        partialCount,
        unpaidCount,
        zeroInterestAccounts,
        curPendingCount: report.summary.curPendingCount,
        totals: {
            principal: paiseToRupees(sumPrincipalP),
            expectedInterest: paiseToRupees(sumExpectedIntP),
            collected: paiseToRupees(sumCollectedP),
            curPending: paiseToRupees(sumCurPendingP),
            pastPending: paiseToRupees(sumPastPendingP),
            lateFee: paiseToRupees(sumLateFeeP),
            totalPayable: paiseToRupees(sumTotalPayableP),
            wallet: paiseToRupees(sumWalletP)
        },
        equations: {
            countEquationOk,
            pendingCountMatchOk,
            pendingSumEquationOk,
            storeMatchOk
        },
        principalDiscrepancies,
        collectionDiscrepancies,
        walletDiscrepancies,
        totalAlerts,
        allClean: totalAlerts === 0
    };
}
export function openFinancialAuditModal(callbacks = {}) {
    const st = getState();
    const hide = Boolean(st.ui?.hideAmounts);
    const audit = runFinancialReconciliationAudit(st.activeYm);
    const eq = audit.equations;
    const t = audit.totals;
    const zeroRowsHtml = audit.zeroInterestAccounts.length
        ? audit.zeroInterestAccounts.map((acc) => `
        <div class="meta-box row-between" style="margin-bottom:5px; border-left:3px solid var(--warn); gap:6px;">
          <div style="min-width:0;">
            <strong style="font-size:0.82rem;">${esc(acc.name)}</strong>
            <div class="muted" style="font-size:0.69rem;">मुद्दल: ${formatRupeesInr(acc.principal, hide)} • दर: ${acc.rate}%</div>
            <div class="warn-text" style="font-size:0.7rem; font-weight:700; margin-top:2px;">कारण: ${esc(acc.reason)}</div>
          </div>
          <button type="button" class="warn xs" data-fa-jump="${esc(acc.id)}">पहा</button>
        </div>
      `).join("")
        : `<div class="ok" style="font-size:0.74rem; font-weight:700;">सर्व ${audit.activeCount} सक्रिय खात्यांचे मासिक व्याज ₹0 पेक्षा जास्त आहे.</div>`;
    const prinRowsHtml = audit.principalDiscrepancies.length
        ? audit.principalDiscrepancies.map((item) => `
        <div class="meta-box row-between" style="margin-bottom:5px; border-left:3px solid var(--accent); gap:6px;">
          <div style="min-width:0;">
            <strong style="font-size:0.8rem;">${esc(item.name)}</strong>
            <div class="muted" style="font-size:0.68rem;">
              इतिहासानुसार: ${formatRupeesInr(item.expected, hide)} • सध्याचे मुद्दल: <strong>${formatRupeesInr(item.actual, hide)}</strong>
            </div>
            <div class="muted" style="font-size:0.66rem;">${esc(item.note)}</div>
          </div>
          <button type="button" class="primary xs" data-fa-jump="${esc(item.id)}">पहा</button>
        </div>
      `).join("")
        : `<div class="ok" style="font-size:0.74rem; font-weight:700;">सर्व खात्यांचे मुद्दल (मूळ + अतिरिक्त − परत) १००% जुळले आहे.</div>`;
    const colRowsHtml = audit.collectionDiscrepancies.length
        ? audit.collectionDiscrepancies.map((item) => `
        <div class="meta-box row-between" style="margin-bottom:5px; border-left:3px solid var(--danger); gap:6px;">
          <div style="min-width:0;">
            <strong style="font-size:0.8rem;">${esc(item.name)}</strong>
            <div class="muted" style="font-size:0.68rem;">
              लेजर जमा: ${formatRupeesInr(item.ledgerCollected, hide)} • Passbook नोंदी: ${formatRupeesInr(item.historyCollected, hide)}
            </div>
          </div>
          <button type="button" class="danger xs" data-fa-jump="${esc(item.id)}">तपासा</button>
        </div>
      `).join("")
        : `<div class="ok" style="font-size:0.74rem; font-weight:700;">मासिक जमा रक्कम आणि Passbook इतिहास १००% जुळले आहेत.</div>`;
    const walletRowsHtml = audit.walletDiscrepancies.length
        ? audit.walletDiscrepancies.map((item) => `
        <div class="meta-box row-between" style="margin-bottom:5px; border-left:3px solid var(--warn); gap:6px;">
          <div style="min-width:0;">
            <strong style="font-size:0.8rem;">${esc(item.name)}</strong>
            <div class="muted" style="font-size:0.68rem;">
              Paise शिल्लक: ${formatRupeesInr(item.balancePaiseRupees, hide)} • Balance फील्ड: ${formatRupeesInr(item.balanceField, hide)}
            </div>
          </div>
          <button type="button" class="warn xs" data-fa-jump="${esc(item.id)}">तपासा</button>
        </div>
      `).join("")
        : `<div class="ok" style="font-size:0.74rem; font-weight:700;">सर्व अ‍ॅडव्हान्स वॉलेट शिल्लक अचूक जुळलेल्या आहेत.</div>`;
    const html = `
    <div class="modal-head">
      <div>
        <h3>${svgIcon("shieldCheck", 17)} आर्थिक पडताळणी व ताळमेळ (${esc(fmtYmMr(audit.ym))})</h3>
        <div class="muted" style="font-size:0.7rem;">व्याज, मुद्दल, जमा, थकबाकी व खात्यांच्या संख्येची स्वतंत्र तपासणी</div>
      </div>
      <button type="button" class="sm" id="faCloseBtn">बंद</button>
    </div>

    <div class="meta-box" style="margin-bottom:9px; border-left:3px solid ${audit.zeroInterestAccounts.length ? "var(--warn)" : "var(--accent-2)"};">
      <div class="row-between" style="margin-bottom:6px;">
        <strong style="font-size:0.79rem;">१. सक्रिय खात्यांचा अचूक हिशोब (${audit.activeCount} खाती)</strong>
        <span class="badge ${eq.countEquationOk && eq.pendingCountMatchOk ? "paid" : "pending"}">${eq.countEquationOk && eq.pendingCountMatchOk ? "ताळमेळ अचूक" : "तपासा"}</span>
      </div>
      <div class="grid-4" style="text-align:center; margin-bottom:7px;">
        <div class="meta-box" style="padding:5px 3px;">
          <div class="muted" style="font-size:0.62rem;">पूर्ण जमा</div>
          <strong class="ok">${audit.fullPaidCount}</strong>
        </div>
        <div class="meta-box" style="padding:5px 3px;">
          <div class="muted" style="font-size:0.62rem;">अर्धवट</div>
          <strong class="warn-text">${audit.partialCount}</strong>
        </div>
        <div class="meta-box" style="padding:5px 3px;">
          <div class="muted" style="font-size:0.62rem;">पूर्ण बाकी</div>
          <strong class="err">${audit.unpaidCount}</strong>
        </div>
        <div class="meta-box" style="padding:5px 3px;">
          <div class="muted" style="font-size:0.62rem;">₹0 व्याज</div>
          <strong style="color:var(--accent);">${audit.zeroInterestAccounts.length}</strong>
        </div>
      </div>
      <div class="muted" style="font-size:0.7rem; margin-bottom:6px;">
        चालू महिना बाकी खाती = अर्धवट (${audit.partialCount}) + पूर्ण बाकी (${audit.unpaidCount}) = <strong>${audit.curPendingCount}</strong>
        ${audit.zeroInterestAccounts.length > 0 ? ` • उर्वरित <strong>${audit.zeroInterestAccounts.length}</strong> खात्याचे या महिन्याचे व्याज ₹0 आहे:` : ""}
      </div>
      ${zeroRowsHtml}
    </div>

    <div class="meta-box" style="margin-bottom:9px; border-left:3px solid ${eq.pendingSumEquationOk && eq.storeMatchOk ? "var(--accent-2)" : "var(--danger)"};">
      <div class="row-between" style="margin-bottom:6px;">
        <strong style="font-size:0.79rem;">२. एकूण रकमांची स्वतंत्र पडताळणी</strong>
        <span class="badge ${eq.pendingSumEquationOk && eq.storeMatchOk ? "paid" : "pending"}">${eq.pendingSumEquationOk && eq.storeMatchOk ? "१००% अचूक" : "फरक आढळला"}</span>
      </div>
      <div class="grid-2" style="gap:5px; font-size:0.74rem;">
        <div class="row-between"><span>एकूण मुद्दल:</span><strong class="gold-text">${formatRupeesInr(t.principal, hide)}</strong></div>
        <div class="row-between"><span>मासिक व्याज:</span><strong style="color:var(--accent);">${formatRupeesInr(t.expectedInterest, hide)}</strong></div>
        <div class="row-between"><span>या महिन्यात जमा:</span><strong class="ok">${formatRupeesInr(t.collected, hide)}</strong></div>
        <div class="row-between"><span>चालू महिना बाकी:</span><strong class="err">${formatRupeesInr(t.curPending, hide)}</strong></div>
        <div class="row-between"><span>मागील महिने बाकी:</span><strong class="warn-text">${formatRupeesInr(t.pastPending, hide)}</strong></div>
        <div class="row-between"><span>एकूण देय (दंडासह):</span><strong class="err">${formatRupeesInr(t.totalPayable, hide)}</strong></div>
        ${t.lateFee > 0 ? `<div class="row-between"><span>विलंब दंड (Late Fee):</span><strong class="err">${formatRupeesInr(t.lateFee, hide)}</strong></div>` : ""}
      </div>
      ${t.wallet > 0 ? `<div class="muted" style="font-size:0.69rem; margin-top:5px;">अ‍ॅडव्हान्स वॉलेट एकूण शिल्लक: <strong class="purple-text">${formatRupeesInr(t.wallet, hide)}</strong></div>` : ""}
    </div>

    <div class="meta-box" style="margin-bottom:9px;">
      <div class="row-between" style="margin-bottom:6px;">
        <strong style="font-size:0.79rem;">३. मुद्दल ताळमेळ तपासणी (${audit.principalDiscrepancies.length})</strong>
      </div>
      <div style="max-height:20vh; overflow-y:auto;">${prinRowsHtml}</div>
    </div>

    <div class="meta-box" style="margin-bottom:9px;">
      <div class="row-between" style="margin-bottom:6px;">
        <strong style="font-size:0.79rem;">४. जमा व Passbook तपासणी (${audit.collectionDiscrepancies.length})</strong>
      </div>
      <div style="max-height:20vh; overflow-y:auto;">${colRowsHtml}</div>
    </div>

    <div class="meta-box">
      <div class="row-between" style="margin-bottom:6px;">
        <strong style="font-size:0.79rem;">५. अ‍ॅडव्हान्स वॉलेट ताळमेळ (${audit.walletDiscrepancies.length})</strong>
      </div>
      <div style="max-height:16vh; overflow-y:auto;">${walletRowsHtml}</div>
    </div>
  `;
    openModal("financialAuditModal", html, {
        maxWidth: "560px",
        onAfterRender: (card) => {
            card?.querySelector("#faCloseBtn")?.addEventListener("click", () => closeModal("financialAuditModal"));
            card?.querySelectorAll("[data-fa-jump]").forEach((btn) => {
                btn.addEventListener("click", () => {
                    const bId = btn.getAttribute("data-fa-jump") || "";
                    closeModal("financialAuditModal");
                    callbacks.onJumpBorrower?.(bId);
                });
            });
        }
    });
}
