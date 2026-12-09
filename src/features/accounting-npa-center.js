// Vyaj Hishob Vahi v4.0 - Double-Entry GL, P&L, Balance Sheet, Trial Balance, Tally XML, NPA/DPD & ITR Center (src-ts/features/accounting-npa-center.ts)
// Layer: features (100% BigInt Paise backed via src/core/accounting-engine.js)
import { getState, getUnifiedMonthReport } from "../core/store.js";
import { computeCapitalPosition } from "../core/capital-math.js";
import { CHART_OF_ACCOUNTS, computeFinancialStatements, buildTallyPrimeXml, computeNpaAndDpdReport, computeItrFinancialYearReport } from "../core/accounting-engine.js";
import { formatRupeesInr, getIstTodayIso } from "../core/ledger-v16.js";
import { fetchCapitalEntries } from "../data/capital-repo.js";
import { fetchAccountingJournals, postJournalEntry } from "../data/enterprise-products-repo.js";
import { esc, openModal, closeModal, printPureWhiteA4, showToast } from "../ui/dom-utils.js";
import { svgIcon } from "../ui/icons.js";
export async function openAccountingNpaCenterModal(initialTab = "gl") {
    const st = getState();
    const uid = st.user?.uid;
    if (!uid)
        return;
    let activeTab = initialTab;
    let journals = [];
    let capitalEntries = [];
    let itrStartYear = Number(getIstTodayIso().slice(0, 4)) - (Number(getIstTodayIso().slice(5, 7)) < 4 ? 1 : 0);
    const refresh = async () => {
        try {
            [journals, capitalEntries] = await Promise.all([
                fetchAccountingJournals(uid, "ALL"),
                fetchCapitalEntries(uid)
            ]);
        }
        catch (err) {
            showToast("अकाउंटिंग लोड चेतावणी: " + (err?.message || ""), "err");
        }
    };
    const renderInner = () => {
        const curSt = getState();
        const report = getUnifiedMonthReport();
        const hide = Boolean(curSt.ui?.hideAmounts);
        const capPos = computeCapitalPosition({
            capitalEntries,
            deployedPrincipal: report.summary.totalPrincipal,
            udhaariRemaining: report.udhaari.totalRemaining,
            collectedInterest: report.summary.collectedInterest
        });
        const stmts = computeFinancialStatements({
            journalEntries: journals,
            reportSummary: report.summary,
            udhaariSummary: report.udhaari,
            capitalPosition: capPos
        });
        const npa = computeNpaAndDpdReport(report.rows || [], getIstTodayIso());
        const itr = computeItrFinancialYearReport(curSt.borrowers || [], journals, itrStartYear);
        const accOpts = CHART_OF_ACCOUNTS
            .map((a) => `<option value="${esc(a.code)}">${esc(a.code)} • ${esc(a.name)}</option>`)
            .join("");
        let bodyHtml = "";
        if (activeTab === "gl") {
            const jvList = journals.length
                ? journals.slice(0, 30).map((jv) => `
            <div class="meta-box" style="margin-bottom:5px;">
              <div class="row-between"><strong>${esc(jv.narration)}</strong><strong>${formatRupeesInr(jv.totalAmount, hide)}</strong></div>
              <div class="muted">${esc(jv.date)} • ${(jv.lines || []).map((l) => `${esc(l.accountName)}: ${Number(l.debit) > 0 ? "Dr ₹" + esc(l.debit) : "Cr ₹" + esc(l.credit)}`).join(" | ")}</div>
            </div>
          `).join("")
                : `<div class="muted" style="text-align:center;padding:10px;">अजून कोणतीही डबल-एंट्री जर्नल नोंद नाही. खर्च, बँक ट्रान्सफर किंवा फी नोंदवा.</div>`;
            bodyHtml = `
        <form id="acJvForm" class="card-box">
          <div class="b-block-title">नवीन Double-Entry Journal नोंद (Debit = Credit)</div>
          <div class="grid-2" style="margin-bottom:6px;">
            <div class="field"><label>Debit खाते (Dr)</label><select id="jvDrAcc">${accOpts}</select></div>
            <div class="field"><label>Credit खाते (Cr)</label><select id="jvCrAcc">${accOpts}</select></div>
            <div class="field"><label>रक्कम (₹) *</label><input id="jvAmt" type="number" min="1" step="0.01" required /></div>
            <div class="field"><label>दिनांक</label><input id="jvDate" type="date" value="${esc(getIstTodayIso())}" required /></div>
          </div>
          <div class="field" style="margin-bottom:6px;"><label>तपशील (Narration) *</label><input id="jvNarr" type="text" required placeholder="उदा. ऑफिस भाडे / एजंट कमिशन / बँक ट्रान्सफर" /></div>
          <button type="submit" class="success" style="width:100%;">✅ Balanced Journal Entry सेव्ह करा</button>
        </form>
        <div class="b-block-title">अलीकडील Journal Vouchers (${journals.length})</div>
        ${jvList}
      `;
        }
        else if (activeTab === "statements") {
            const pnl = stmts.profitAndLoss;
            const bs = stmts.balanceSheet;
            const tb = stmts.trialBalance;
            bodyHtml = `
        <div class="card-box">
          <div class="row-between"><div class="b-block-title">Profit & Loss Statement (नफा-तोटा पत्रक)</div><button type="button" id="acPrintStmtsBtn" class="xs primary">🖨️ A4 प्रिंट</button></div>
          <div class="grid-2">
            <div class="meta-box"><div class="muted">एकूण उत्पन्न (व्याज + फी)</div><strong class="ok">${formatRupeesInr(pnl.totalIncome, hide)}</strong></div>
            <div class="meta-box"><div class="muted">एकूण खर्च</div><strong class="err">${formatRupeesInr(pnl.totalExpenses, hide)}</strong></div>
          </div>
          <div class="meta-box row-between" style="margin-top:6px;"><span>निव्वळ नफा (Net Profit)</span><strong class="gold-text">${formatRupeesInr(pnl.netProfit, hide)}</strong></div>
        </div>

        <div class="card-box">
          <div class="b-block-title">Balance Sheet (ताळेबंद • ${bs.isBalanced ? "✅ Balanced" : "⚠️ Check"})</div>
          <div class="grid-2">
            <div class="meta-box">
              <div class="muted">मालमत्ता (Assets)</div>
              <div>रोख/बँक: ${formatRupeesInr(bs.assets.cashAndBank, hide)}</div>
              <div>कर्ज मुद्दल: ${formatRupeesInr(bs.assets.loansReceivable, hide)}</div>
              <div>उधारी येणे: ${formatRupeesInr(bs.assets.udhaariReceivable, hide)}</div>
              <div>व्याज येणे: ${formatRupeesInr(bs.assets.interestReceivable, hide)}</div>
              <strong>एकूण: ${formatRupeesInr(bs.assets.totalAssets, hide)}</strong>
            </div>
            <div class="meta-box">
              <div class="muted">देणी व भांडवल (Liab + Equity)</div>
              <div>ग्राहक वॉलेट देणे: ${formatRupeesInr(bs.liabilitiesAndEquity.advanceWallets, hide)}</div>
              <div>मालक भांडवल व इक्विटी: ${formatRupeesInr(bs.liabilitiesAndEquity.retainedAndDerivedEquity, hide)}</div>
              <strong>एकूण: ${formatRupeesInr(bs.liabilitiesAndEquity.totalLiabilitiesAndEquity, hide)}</strong>
            </div>
          </div>
        </div>

        <div class="card-box">
          <div class="b-block-title">Trial Balance (${tb.isBalanced ? "✅ Dr = Cr" : "⚠️ Mismatch"} • ${tb.rows.length} खाती)</div>
          <div class="muted">एकूण Debit: ${formatRupeesInr(tb.totalDebit, hide)} | एकूण Credit: ${formatRupeesInr(tb.totalCredit, hide)}</div>
        </div>
      `;
        }
        else if (activeTab === "tally") {
            bodyHtml = `
        <div class="card-box">
          <div class="b-block-title">Tally Prime XML Export (${journals.length} Vouchers)</div>
          <div class="muted" style="margin-bottom:8px;">Tally Prime मधील <b>Import Data → Vouchers</b> मध्ये थेट अपलोड होणारी मानक XML फाईल डाउनलोड करा.</div>
          <button type="button" id="acTallyExportBtn" class="success" style="width:100%;">📥 Tally Prime XML डाउनलोड करा</button>
        </div>
      `;
        }
        else if (activeTab === "npa") {
            const bkts = Object.values(npa.buckets);
            bodyHtml = `
        <div class="grid-3" style="margin-bottom:8px;">
          <div class="meta-box"><div class="muted">PAR-30 (%)</div><strong class="warn">${npa.par30Pct}%</strong></div>
          <div class="meta-box"><div class="muted">PAR-90 / NPA (%)</div><strong class="err">${npa.par90Pct}%</strong></div>
          <div class="meta-box"><div class="muted">NPA खाती (90+)</div><strong class="err">${npa.npaCount}</strong></div>
        </div>
        ${bkts.map((b) => `
          <div class="meta-box row-between" style="margin-bottom:5px;">
            <div><strong>${esc(b.label)}</strong><div class="muted">${b.count} खाती • मुद्दल: ${formatRupeesInr(b.principal, hide)}</div></div>
            <strong>थकीत: ${formatRupeesInr(b.overdue, hide)}</strong>
          </div>
        `).join("")}
      `;
        }
        else {
            bodyHtml = `
        <div class="card-box">
          <div class="row-between" style="margin-bottom:8px;">
            <div class="b-block-title">ITR वार्षिक व्याज उत्पन्न अहवाल (${esc(itr.financialYear)})</div>
            <div class="row" style="gap:4px;">
              <button type="button" id="itrPrevYr" class="xs">◀</button>
              <button type="button" id="itrNextYr" class="xs">▶</button>
              <button type="button" id="itrPrintBtn" class="xs primary">🖨️ प्रिंट</button>
            </div>
          </div>
          <div class="grid-3" style="margin-bottom:8px;">
            <div class="meta-box"><div class="muted">एकूण व्याज उत्पन्न</div><strong class="ok">${formatRupeesInr(itr.grossInterestIncome, hide)}</strong></div>
            <div class="meta-box"><div class="muted">व्यवसाय खर्च</div><strong class="err">${formatRupeesInr(itr.deductibleExpenses, hide)}</strong></div>
            <div class="meta-box"><div class="muted">निव्वळ करपात्र उत्पन्न</div><strong class="gold-text">${formatRupeesInr(itr.netTaxableBusinessIncome, hide)}</strong></div>
          </div>
          <div class="b-block-title">मासिक विभागणी (${esc(itr.fromDate)} ते ${esc(itr.toDate)})</div>
          ${itr.monthlyRows.map((r) => `<div class="meta-box row-between" style="margin-bottom:4px;"><span>${esc(r.ym)}</span><strong>${formatRupeesInr(r.amount, hide)}</strong></div>`).join("") || `<div class="muted">या आर्थिक वर्षात नोंदी नाहीत.</div>`}
        </div>
      `;
        }
        openModal("accountingNpaModal", `
      <div class="modal-head">
        <h3>${svgIcon("barChart", 16)} अकाउंटिंग, P&L, Tally, NPA व ITR केंद्र</h3>
        <button type="button" id="acCloseBtn" class="sm">✕ बंद</button>
      </div>
      <div class="pill-strip">
        <button type="button" class="pill-btn ${activeTab === "gl" ? "active" : ""}" data-actab="gl">Double-Entry GL</button>
        <button type="button" class="pill-btn ${activeTab === "statements" ? "active" : ""}" data-actab="statements">P&L / Balance Sheet</button>
        <button type="button" class="pill-btn ${activeTab === "tally" ? "active" : ""}" data-actab="tally">Tally XML</button>
        <button type="button" class="pill-btn ${activeTab === "npa" ? "active" : ""}" data-actab="npa">NPA / DPD</button>
        <button type="button" class="pill-btn ${activeTab === "itr" ? "active" : ""}" data-actab="itr">ITR रिपोर्ट</button>
      </div>
      <div style="max-height:62vh;overflow-y:auto;">${bodyHtml}</div>
    `, {
            maxWidth: "600px",
            onAfterRender: (card) => {
                if (!card)
                    return;
                card.querySelector("#acCloseBtn")?.addEventListener("click", () => closeModal("accountingNpaModal"));
                card.querySelectorAll("[data-actab]").forEach((btn) => {
                    btn.addEventListener("click", () => {
                        activeTab = btn.getAttribute("data-actab") || "gl";
                        renderInner();
                    });
                });
                const drSel = card.querySelector("#jvDrAcc");
                const crSel = card.querySelector("#jvCrAcc");
                if (drSel && crSel) {
                    drSel.value = "5001";
                    crSel.value = "1001";
                }
                card.querySelector("#acJvForm")?.addEventListener("submit", async (ev) => {
                    ev.preventDefault();
                    try {
                        const amt = Number(card.querySelector("#jvAmt")?.value || 0);
                        const drCode = card.querySelector("#jvDrAcc")?.value || "";
                        const crCode = card.querySelector("#jvCrAcc")?.value || "";
                        if (drCode === crCode)
                            throw new Error("Debit व Credit खाते वेगवेगळे निवडा.");
                        await postJournalEntry(uid, {
                            date: card.querySelector("#jvDate")?.value,
                            narration: card.querySelector("#jvNarr")?.value || "",
                            lines: [
                                { accountCode: drCode, debit: amt, credit: 0 },
                                { accountCode: crCode, debit: 0, credit: amt }
                            ]
                        }, curSt.user?.email || "");
                        showToast("✅ Double-Entry Journal सेव्ह झाली!", "ok");
                        await refresh();
                        renderInner();
                    }
                    catch (err) {
                        showToast("❌ " + (err?.message || "एरर"), "err");
                    }
                });
                card.querySelector("#acTallyExportBtn")?.addEventListener("click", () => {
                    const xml = buildTallyPrimeXml(journals, curSt.profile?.bizName || "Vyaj Hishob Vahi");
                    const blob = new Blob([xml], { type: "application/xml;charset=utf-8" });
                    const url = URL.createObjectURL(blob);
                    const a = document.createElement("a");
                    a.href = url;
                    a.download = `vyaj-tally-vouchers-${getIstTodayIso()}.xml`;
                    a.click();
                    setTimeout(() => URL.revokeObjectURL(url), 1000);
                    showToast("📥 Tally Prime XML डाउनलोड झाली!", "ok");
                });
                card.querySelector("#acPrintStmtsBtn")?.addEventListener("click", () => {
                    const pnl = stmts.profitAndLoss;
                    const bs = stmts.balanceSheet;
                    printPureWhiteA4(`
            <div class="pw-head"><div><div class="pw-title">${esc(curSt.profile?.bizName || "व्याज हिशोब वही")} — Financial Statements</div><div class="pw-sub">दिनांक: ${esc(getIstTodayIso())}</div></div></div>
            <div class="pw-kpi"><span>Total Income: ₹${pnl.totalIncome.toLocaleString("en-IN")}</span><span>Total Expenses: ₹${pnl.totalExpenses.toLocaleString("en-IN")}</span><span>Net Profit: ₹${pnl.netProfit.toLocaleString("en-IN")}</span></div>
            <table class="pw-tbl"><thead><tr><th>Balance Sheet Head</th><th class="pw-num">Amount (₹)</th></tr></thead><tbody>
              <tr><td>Total Assets (Loans + Udhaari + Cash + Receivable)</td><td class="pw-num">₹${bs.assets.totalAssets.toLocaleString("en-IN")}</td></tr>
              <tr><td>Total Liabilities & Owner Equity</td><td class="pw-num">₹${bs.liabilitiesAndEquity.totalLiabilitiesAndEquity.toLocaleString("en-IN")}</td></tr>
            </tbody></table>
          `);
                });
                card.querySelector("#itrPrevYr")?.addEventListener("click", () => { itrStartYear -= 1; renderInner(); });
                card.querySelector("#itrNextYr")?.addEventListener("click", () => { itrStartYear += 1; renderInner(); });
                card.querySelector("#itrPrintBtn")?.addEventListener("click", () => {
                    const rows = itr.monthlyRows.map((r) => `<tr><td>${esc(r.ym)}</td><td class="pw-num">₹${r.amount.toLocaleString("en-IN")}</td></tr>`).join("");
                    printPureWhiteA4(`
            <div class="pw-head"><div><div class="pw-title">ITR Annual Interest Income Report (${esc(itr.financialYear)})</div><div class="pw-sub">${esc(curSt.profile?.bizName || "व्याज हिशोब वही")} • ${esc(itr.fromDate)} to ${esc(itr.toDate)}</div></div></div>
            <div class="pw-kpi"><span>Gross Interest: ₹${itr.grossInterestIncome.toLocaleString("en-IN")}</span><span>Expenses: ₹${itr.deductibleExpenses.toLocaleString("en-IN")}</span><span>Net Taxable Income: ₹${itr.netTaxableBusinessIncome.toLocaleString("en-IN")}</span></div>
            <table class="pw-tbl"><thead><tr><th>Month</th><th class="pw-num">Interest Collected</th></tr></thead><tbody>${rows || `<tr><td colspan="2">No entries</td></tr>`}</tbody></table>
          `);
                });
            }
        });
    };
    renderInner();
    await refresh();
    renderInner();
}
