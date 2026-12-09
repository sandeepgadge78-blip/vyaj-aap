// Vyaj Hishob Vahi v4.0 - EMI Loan Accounts, Gold Collateral, Pigmy/Group Loans, Multi-Loan & Origination Pipeline (src-ts/features/loan-products-center.ts)
// Layer: features (100% BigInt Paise backed via src/core/loan-products.js)
import { getState } from "../core/store.js";
import { buildEmiLoanAccount, evaluateGoldCollateral, buildMicroLoanSchedule, groupLoansByCustomer } from "../core/loan-products.js";
import { formatRupeesInr, getIstTodayIso } from "../core/ledger-v16.js";
import { fetchLoanProducts, saveLoanProduct, markProductInstallmentPaid, advanceLoanOriginationStage } from "../data/enterprise-products-repo.js";
import { esc, fmtDateShort, openModal, closeModal, showToast } from "../ui/dom-utils.js";
import { svgIcon } from "../ui/icons.js";
export async function openLoanProductsCenterModal(initialTab = "emi") {
    const st = getState();
    const uid = st.user?.uid;
    if (!uid)
        return;
    let activeTab = initialTab;
    let products = [];
    const refresh = async () => {
        try {
            products = await fetchLoanProducts(uid);
        }
        catch (err) {
            showToast("कर्ज उत्पादने लोड त्रुटी: " + (err?.message || ""), "err");
        }
    };
    const renderInner = () => {
        const curSt = getState();
        const hide = Boolean(curSt.ui?.hideAmounts);
        const emiLoans = products.filter((p) => p.productType === "emi");
        const goldLoans = products.filter((p) => p.productType === "gold_loan");
        const microLoans = products.filter((p) => ["daily_pigmy", "weekly_pigmy", "group_loan"].includes(p.productType));
        const pipelineApps = products.filter((p) => ["applied", "under_review", "approved"].includes(p.stage));
        let bodyHtml = "";
        if (activeTab === "emi") {
            const listHtml = emiLoans.length
                ? emiLoans.map((loan) => {
                    const paidCnt = (loan.schedule || []).filter((s) => s.status === "paid").length;
                    const nextInst = (loan.schedule || []).find((s) => s.status !== "paid");
                    return `
              <div class="meta-box" style="margin-bottom:6px;">
                <div class="row-between">
                  <strong>${esc(loan.customerName)} <span class="badge">${esc(loan.emiType)} EMI</span></strong>
                  <strong>${formatRupeesInr(loan.emiAmount, hide)}/महिना</strong>
                </div>
                <div class="muted">मुद्दल: ${formatRupeesInr(loan.principal, hide)} • हप्ते: ${paidCnt}/${loan.months} • शुल्क: ${formatRupeesInr((loan.processingFee || 0) + (loan.flatCharges || 0), hide)}</div>
                ${nextInst ? `
                  <div class="row-between" style="margin-top:5px;">
                    <span class="muted">पुढील हप्ता #${nextInst.installmentNo} (${esc(fmtDateShort(nextInst.dueDate))}): ${formatRupeesInr(nextInst.emi, hide)}</span>
                    <button type="button" class="xs success" data-lp-pay="${esc(loan.id)}" data-lp-no="${nextInst.installmentNo}" data-lp-amt="${nextInst.emi}">✓ हप्ता जमा</button>
                  </div>
                ` : `<div class="ok" style="margin-top:4px;font-size:0.75rem;">✅ सर्व हप्ते पूर्ण!</div>`}
              </div>
            `;
                }).join("")
                : `<div class="muted" style="text-align:center;padding:10px;">अजून कोणतेही खरे EMI खाते तयार केलेले नाही.</div>`;
            bodyHtml = `
        <form id="lpEmiForm" class="card-box">
          <div class="b-block-title">नवीन EMI कर्ज खाते तयार करा (Amortization Schedule सह)</div>
          <div class="grid-2" style="margin-bottom:6px;">
            <div class="field"><label>ग्राहक नाव *</label><input id="leName" type="text" required /></div>
            <div class="field"><label>मोबाईल</label><input id="leMob" type="tel" /></div>
            <div class="field"><label>मुद्दल (₹) *</label><input id="lePrin" type="number" min="100" required /></div>
            <div class="field"><label>मासिक व्याजदर (%) *</label><input id="leRate" type="number" min="0" step="0.01" value="2" required /></div>
            <div class="field"><label>महिने (Tenor) *</label><input id="leMonths" type="number" min="1" max="360" value="12" required /></div>
            <div class="field"><label>पद्धत</label><select id="leType"><option value="reducing">Reducing Balance</option><option value="flat">Flat EMI</option></select></div>
            <div class="field"><label>Processing Fee (%)</label><input id="leFeePct" type="number" min="0" step="0.1" value="1" /></div>
            <div class="field"><label>इतर शुल्क (₹)</label><input id="leCharges" type="number" min="0" value="0" /></div>
          </div>
          <button type="submit" class="success" style="width:100%;">✅ EMI खाते व वेळापत्रक तयार करा</button>
        </form>
        <div class="b-block-title">सक्रिय EMI कर्ज खाती (${emiLoans.length})</div>
        ${listHtml}
      `;
        }
        else if (activeTab === "gold") {
            const listHtml = goldLoans.length
                ? goldLoans.map((g) => `
            <div class="meta-box" style="margin-bottom:6px;">
              <div class="row-between">
                <strong>${esc(g.customerName)} • ${esc(g.collateral?.itemDesc || "सोने दागिना")}</strong>
                <span class="badge ${g.collateral?.isLtvBreached ? "pending" : "paid"}">LTV ${g.collateral?.ltvPct || 0}%</span>
              </div>
              <div class="muted">वजन: ${g.collateral?.netWeightGrams || 0}g (${esc(g.collateral?.purity || "22K")}) • बाजार मूल्य: ${formatRupeesInr(g.collateral?.valuation || 0, hide)} • कर्ज: ${formatRupeesInr(g.principal, hide)}</div>
              <div class="muted">स्थिती: ${esc(g.collateral?.auctionRisk || "SAFE")}</div>
            </div>
          `).join("")
                : `<div class="muted" style="text-align:center;padding:10px;">अजून कोणतीही सोने/गहाण नोंद नाही.</div>`;
            bodyHtml = `
        <form id="lpGoldForm" class="card-box">
          <div class="b-block-title">सोने / वस्तू गहाण कर्ज नोंदणी (Collateral & LTV Check)</div>
          <div class="grid-2" style="margin-bottom:6px;">
            <div class="field"><label>ग्राहक नाव *</label><input id="lgName" type="text" required /></div>
            <div class="field"><label>दागिन्याचे वर्णन *</label><input id="lgDesc" type="text" required placeholder="उदा. सोन्याची चेन + अंगठी" /></div>
            <div class="field"><label>एकूण वजन (ग्रॅम) *</label><input id="lgGross" type="number" min="0.1" step="0.01" required /></div>
            <div class="field"><label>मणी/खडे वजन (ग्रॅम)</label><input id="lgStone" type="number" min="0" step="0.01" value="0" /></div>
            <div class="field"><label>शुद्धता (Purity)</label><select id="lgPurity"><option value="22K">22K (916)</option><option value="24K">24K (999)</option><option value="20K">20K</option><option value="18K">18K</option></select></div>
            <div class="field"><label>24K दर (₹/ग्रॅम) *</label><input id="lgRate24" type="number" min="1000" value="7800" required /></div>
            <div class="field"><label>कर्ज रक्कम (₹) *</label><input id="lgPrin" type="number" min="100" required /></div>
            <div class="field"><label>कमाल LTV (%)</label><input id="lgMaxLtv" type="number" min="10" max="95" value="75" /></div>
          </div>
          <button type="submit" class="warn" style="width:100%;">🏅 गहाण मूल्यमापन व कर्ज सेव्ह करा</button>
        </form>
        <div class="b-block-title">गहाण रजिस्टर (${goldLoans.length})</div>
        ${listHtml}
      `;
        }
        else if (activeTab === "pigmy") {
            const listHtml = microLoans.length
                ? microLoans.map((m) => {
                    const paidCnt = (m.schedule || []).filter((s) => s.status === "paid").length;
                    const nextInst = (m.schedule || []).find((s) => s.status !== "paid");
                    return `
              <div class="meta-box" style="margin-bottom:6px;">
                <div class="row-between">
                  <strong>${esc(m.customerName)} ${m.groupName ? `<span class="badge purple">गट: ${esc(m.groupName)}</span>` : ""}</strong>
                  <span class="badge">${m.frequency === "weekly" ? "साप्ताहिक" : "दैनिक पिग्मी"}</span>
                </div>
                <div class="muted">मुद्दल: ${formatRupeesInr(m.principal, hide)} • एकूण देय: ${formatRupeesInr(m.totalPayable, hide)} • जमा: ${paidCnt}/${m.installments}</div>
                ${nextInst ? `
                  <div class="row-between" style="margin-top:5px;">
                    <span class="muted">हप्ता #${nextInst.installmentNo} (${esc(fmtDateShort(nextInst.dueDate))}): ${formatRupeesInr(nextInst.amount, hide)}</span>
                    <button type="button" class="xs success" data-lp-pay="${esc(m.id)}" data-lp-no="${nextInst.installmentNo}" data-lp-amt="${nextInst.amount}">✓ जमा</button>
                  </div>
                ` : `<div class="ok" style="font-size:0.75rem;">✅ पूर्ण जमा!</div>`}
              </div>
            `;
                }).join("")
                : `<div class="muted" style="text-align:center;padding:10px;">अजून कोणतेही दैनिक पिग्मी किंवा गट कर्ज नाही.</div>`;
            bodyHtml = `
        <form id="lpPigmyForm" class="card-box">
          <div class="b-block-title">दैनिक / साप्ताहिक पिग्मी किंवा गट कर्ज (SHG/JLG)</div>
          <div class="grid-2" style="margin-bottom:6px;">
            <div class="field"><label>ग्राहक / प्रमुख नाव *</label><input id="lmName" type="text" required /></div>
            <div class="field"><label>गटाचे नाव (गट कर्जासाठी पर्यायी)</label><input id="lmGroup" type="text" placeholder="उदा. प्रगती बचत गट" /></div>
            <div class="field"><label>प्रकार</label><select id="lmFreq"><option value="daily">दैनिक (Daily Pigmy)</option><option value="weekly">साप्ताहिक (Weekly)</option></select></div>
            <div class="field"><label>मुद्दल (₹) *</label><input id="lmPrin" type="number" min="100" required /></div>
            <div class="field"><label>एकूण व्याज (%)</label><input id="lmInt" type="number" min="0" step="0.5" value="10" /></div>
            <div class="field"><label>एकूण हप्ते *</label><input id="lmCnt" type="number" min="1" max="365" value="100" required /></div>
          </div>
          <button type="submit" class="success" style="width:100%;">✅ पिग्मी / गट कर्ज सुरू करा</button>
        </form>
        <div class="b-block-title">सक्रिय पिग्मी व गट कर्जे (${microLoans.length})</div>
        ${listHtml}
      `;
        }
        else if (activeTab === "multiloan") {
            const grouped = groupLoansByCustomer(curSt.borrowers || [], products);
            const multi = grouped.filter((g) => g.loanCount >= 1).sort((a, b) => b.loanCount - a.loanCount || b.totalExposure - a.totalExposure);
            bodyHtml = `
        <div class="b-block-title">एका ग्राहकाची सर्व वेगळी कर्जे (Multi-Loan Customer Exposure)</div>
        ${multi.slice(0, 40).map((c) => `
          <div class="meta-box" style="margin-bottom:6px;">
            <div class="row-between">
              <strong>${esc(c.name)} <span class="badge ${c.loanCount > 1 ? "gold" : ""}">${c.loanCount} कर्ज खाती</span></strong>
              <strong>${formatRupeesInr(c.totalExposure, hide)}</strong>
            </div>
            <div class="muted">${c.loans.map((l) => `${esc(l.type)}: ₹${Number(l.principal).toLocaleString("en-IN")} (${esc(l.status)})`).join(" | ")}</div>
          </div>
        `).join("") || `<div class="muted">कोणतेही खाते नाही.</div>`}
      `;
        }
        else {
            const pipeHtml = pipelineApps.length
                ? pipelineApps.map((a) => `
            <div class="meta-box" style="margin-bottom:6px;">
              <div class="row-between">
                <strong>${esc(a.customerName)} • ${formatRupeesInr(a.principal, hide)}</strong>
                <span class="badge partial">${esc(a.stage)}</span>
              </div>
              <div class="muted">प्रकार: ${esc(a.productType)} • शुल्क: ${formatRupeesInr((a.processingFee || 0) + (a.flatCharges || 0), hide)} • वितरण रक्कम: ${formatRupeesInr(a.netDisbursed || a.principal, hide)}</div>
              <div class="row" style="margin-top:6px;">
                ${a.stage === "applied" ? `<button type="button" class="xs primary" data-st-next="${esc(a.id)}" data-st-val="approved">✓ मंजूर करा</button>` : ""}
                ${a.stage === "approved" ? `<button type="button" class="xs success" data-st-next="${esc(a.id)}" data-st-val="disbursed">💸 वितरण करा (Disburse)</button>` : ""}
                <button type="button" class="xs danger" data-st-next="${esc(a.id)}" data-st-val="rejected">✕ नाकारा</button>
              </div>
            </div>
          `).join("")
                : `<div class="muted" style="text-align:center;padding:10px;">कोणताही प्रलंबित कर्ज अर्ज नाही.</div>`;
            bodyHtml = `
        <form id="lpPipeForm" class="card-box">
          <div class="b-block-title">नवीन कर्ज अर्ज नोंदवा (अर्ज → मंजुरी → वितरण)</div>
          <div class="grid-2" style="margin-bottom:6px;">
            <div class="field"><label>अर्जदार नाव *</label><input id="laName" type="text" required /></div>
            <div class="field"><label>मागितलेले कर्ज (₹) *</label><input id="laPrin" type="number" min="100" required /></div>
            <div class="field"><label>Processing Fee (₹)</label><input id="laFee" type="number" min="0" value="500" /></div>
            <div class="field"><label>उत्पादन प्रकार</label><select id="laType"><option value="emi">EMI Loan</option><option value="gold_loan">Gold Loan</option><option value="monthly_interest">Monthly Interest</option></select></div>
          </div>
          <button type="submit" class="primary" style="width:100%;">📝 कर्ज अर्ज सबमिट करा</button>
        </form>
        <div class="b-block-title">प्रलंबित अर्ज पाईपलाईन (${pipelineApps.length})</div>
        ${pipeHtml}
      `;
        }
        openModal("loanProductsModal", `
      <div class="modal-head">
        <h3>${svgIcon("crown", 16)} एंटरप्राइझ कर्ज उत्पादने (Loan Products)</h3>
        <button type="button" id="lpCloseBtn" class="sm">✕ बंद</button>
      </div>
      <div class="pill-strip">
        <button type="button" class="pill-btn ${activeTab === "emi" ? "active" : ""}" data-lptab="emi">EMI (${emiLoans.length})</button>
        <button type="button" class="pill-btn ${activeTab === "gold" ? "active" : ""}" data-lptab="gold">सोने गहाण (${goldLoans.length})</button>
        <button type="button" class="pill-btn ${activeTab === "pigmy" ? "active" : ""}" data-lptab="pigmy">पिग्मी/गट (${microLoans.length})</button>
        <button type="button" class="pill-btn ${activeTab === "multiloan" ? "active" : ""}" data-lptab="multiloan">मल्टी-लोन</button>
        <button type="button" class="pill-btn ${activeTab === "pipeline" ? "active" : ""}" data-lptab="pipeline">अर्ज (${pipelineApps.length})</button>
      </div>
      <div style="max-height:62vh;overflow-y:auto;">${bodyHtml}</div>
    `, {
            maxWidth: "590px",
            onAfterRender: (card) => {
                if (!card)
                    return;
                const valOf = (sel) => card.querySelector(sel)?.value || "";
                card.querySelector("#lpCloseBtn")?.addEventListener("click", () => closeModal("loanProductsModal"));
                card.querySelectorAll("[data-lptab]").forEach((btn) => {
                    btn.addEventListener("click", () => {
                        activeTab = btn.getAttribute("data-lptab") || "emi";
                        renderInner();
                    });
                });
                card.querySelector("#lpEmiForm")?.addEventListener("submit", async (ev) => {
                    ev.preventDefault();
                    try {
                        const acc = buildEmiLoanAccount({
                            customerName: valOf("#leName"),
                            mobile: valOf("#leMob"),
                            principal: Number(valOf("#lePrin")),
                            monthlyRate: Number(valOf("#leRate")),
                            months: Number(valOf("#leMonths")),
                            emiType: valOf("#leType"),
                            processingFeePct: Number(valOf("#leFeePct") || 0),
                            flatCharges: Number(valOf("#leCharges") || 0),
                            startDate: getIstTodayIso()
                        });
                        await saveLoanProduct(uid, acc, curSt.user?.email || "");
                        showToast("✅ EMI कर्ज खाते व वेळापत्रक तयार झाले!", "ok");
                        await refresh();
                        renderInner();
                    }
                    catch (err) {
                        showToast("❌ " + (err?.message || "एरर"), "err");
                    }
                });
                card.querySelector("#lpGoldForm")?.addEventListener("submit", async (ev) => {
                    ev.preventDefault();
                    try {
                        const principal = Number(valOf("#lgPrin"));
                        const evalRes = evaluateGoldCollateral({
                            grossWeightGrams: Number(valOf("#lgGross")),
                            stoneWeightGrams: Number(valOf("#lgStone") || 0),
                            purity: valOf("#lgPurity"),
                            ratePerGram24K: Number(valOf("#lgRate24")),
                            loanPrincipal: principal,
                            maxLtvPct: Number(valOf("#lgMaxLtv") || 75)
                        });
                        const docObj = {
                            productType: "gold_loan",
                            customerName: String(valOf("#lgName")).trim(),
                            principal,
                            stage: "disbursed",
                            startDate: getIstTodayIso(),
                            collateral: {
                                itemDesc: String(valOf("#lgDesc")).trim(),
                                netWeightGrams: evalRes.netWeightGrams,
                                purity: evalRes.purity,
                                valuation: evalRes.valuation,
                                ltvPct: evalRes.ltvPct,
                                isLtvBreached: evalRes.isLtvBreached,
                                auctionRisk: evalRes.auctionRisk
                            },
                            createdAt: new Date().toISOString()
                        };
                        await saveLoanProduct(uid, docObj, curSt.user?.email || "");
                        showToast(`🏅 सोने गहाण नोंद सेव्ह (LTV ${evalRes.ltvPct}%)!`, evalRes.isLtvBreached ? "err" : "ok");
                        await refresh();
                        renderInner();
                    }
                    catch (err) {
                        showToast("❌ " + (err?.message || "एरर"), "err");
                    }
                });
                card.querySelector("#lpPigmyForm")?.addEventListener("submit", async (ev) => {
                    ev.preventDefault();
                    try {
                        const docObj = buildMicroLoanSchedule({
                            customerName: valOf("#lmName"),
                            groupName: valOf("#lmGroup"),
                            frequency: valOf("#lmFreq"),
                            principal: Number(valOf("#lmPrin")),
                            flatInterestPct: Number(valOf("#lmInt") || 0),
                            installments: Number(valOf("#lmCnt")),
                            startDate: getIstTodayIso()
                        });
                        await saveLoanProduct(uid, docObj, curSt.user?.email || "");
                        showToast("✅ पिग्मी / गट कर्ज तयार झाले!", "ok");
                        await refresh();
                        renderInner();
                    }
                    catch (err) {
                        showToast("❌ " + (err?.message || "एरर"), "err");
                    }
                });
                card.querySelector("#lpPipeForm")?.addEventListener("submit", async (ev) => {
                    ev.preventDefault();
                    try {
                        const principal = Number(valOf("#laPrin"));
                        const fee = Number(valOf("#laFee") || 0);
                        await saveLoanProduct(uid, {
                            productType: valOf("#laType"),
                            customerName: String(valOf("#laName")).trim(),
                            principal,
                            processingFee: fee,
                            netDisbursed: Math.max(0, principal - fee),
                            stage: "applied",
                            createdAt: new Date().toISOString()
                        }, curSt.user?.email || "");
                        showToast("📝 कर्ज अर्ज नोंदवला गेला!", "ok");
                        await refresh();
                        renderInner();
                    }
                    catch (err) {
                        showToast("❌ " + (err?.message || "एरर"), "err");
                    }
                });
                card.querySelectorAll("[data-lp-pay]").forEach((btn) => {
                    btn.addEventListener("click", async () => {
                        const el = btn;
                        if (el.disabled)
                            return;
                        el.disabled = true;
                        const txId = el.dataset.txId || (el.dataset.txId = `lp_${crypto.randomUUID()}`);
                        try {
                            const res = await markProductInstallmentPaid(uid, btn.getAttribute("data-lp-pay") || "", Number(btn.getAttribute("data-lp-no")), Number(btn.getAttribute("data-lp-amt")), curSt.user?.email || "", { txId });
                            showToast(res?.duplicate ? "ℹ️ ही हप्ता नोंद आधीच जतन आहे." : "✅ हप्ता जमा नोंदवला गेला!", "ok");
                            await refresh();
                            renderInner();
                        }
                        catch (err) {
                            el.disabled = false;
                            showToast("❌ " + (err?.message || "एरर"), "err");
                        }
                    });
                });
                card.querySelectorAll("[data-st-next]").forEach((btn) => {
                    btn.addEventListener("click", async () => {
                        try {
                            await advanceLoanOriginationStage(uid, btn.getAttribute("data-st-next") || "", btn.getAttribute("data-st-val") || "", "Workflow अपडेट", curSt.user?.email || "");
                            showToast("✅ अर्जाचा टप्पा अपडेट झाला!", "ok");
                            await refresh();
                            renderInner();
                        }
                        catch (err) {
                            showToast("❌ " + (err?.message || "एरर"), "err");
                        }
                    });
                });
            }
        });
    };
    renderInner();
    await refresh();
    renderInner();
}
