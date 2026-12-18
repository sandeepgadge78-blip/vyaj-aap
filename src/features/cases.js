// व्याज Infinity X - न्यायालयीन केसेस (Court Cases) Hub, Smart Upload & Full PDF Print (src-ts/features/cases.ts)
import { getState } from "../core/store.js";
import { formatPaiseInr, getIstTodayIso, toPaise } from "../core/ledger-v16.js";
import { CASE_TYPE_LABELS, CASE_STAGES, listCourtCases, saveCourtCase, deleteCourtCase, diffDaysFromToday, computeNi138Deadlines, parseUploadedCaseFile, parseRawCaseText, buildCaseUpsertPlan, computeCasesPortfolioTotals } from "../data/cases-repo.js";
import { esc, fmtDateShort, cleanMobile, showToast, triggerCall, openWhatsApp, openModal, closeModal, openConfirmDialog, printPureWhiteA4 } from "../ui/dom-utils.js";
let casesCache = [];
let casesSearch = "";
let casesFilter = "all";
function formatHearingBadge(iso) {
    if (!iso)
        return `<span class="muted">📅 तारीख नाही</span>`;
    const d = diffDaysFromToday(iso);
    if (d === 0)
        return `<span class="err" style="font-weight:900;">🔴 आज तारीख! (${esc(fmtDateShort(iso))})</span>`;
    if (d === 1)
        return `<span class="warn-text" style="font-weight:900;">🟠 उद्या (${esc(fmtDateShort(iso))})</span>`;
    if (d !== null && d < 0)
        return `<span class="err" style="font-weight:800;">⚠️ उलटली (${esc(fmtDateShort(iso))})</span>`;
    if (d !== null && d <= 7)
        return `<span class="warn-text" style="font-weight:800;">🔔 ${d} दिवसांत (${esc(fmtDateShort(iso))})</span>`;
    return `<span style="color:var(--accent); font-weight:700;">📅 ${esc(fmtDateShort(iso))}</span>`;
}
function getFilteredCases() {
    const q = casesSearch.trim().toLowerCase();
    return casesCache.filter((c) => {
        if (casesFilter === "active" && c.status !== "active")
            return false;
        if (casesFilter === "closed" && c.status !== "closed")
            return false;
        if (casesFilter === "ni138" && c.caseType !== "ni138")
            return false;
        if (casesFilter === "upcoming7") {
            if (c.status !== "active")
                return false;
            const d = diffDaysFromToday(c.nextHearingDate || "");
            if (d === null || d < 0 || d > 7)
                return false;
        }
        if (!q)
            return true;
        return `${c.borrowerName} ${c.mobile || ""} ${c.cnr || ""} ${c.caseNo || ""} ${c.courtName || ""} ${c.advocateName || ""} ${c.stage}`.toLowerCase().includes(q);
    });
}
function printAllCasesListPdf(list) {
    if (!list.length) {
        showToast("प्रिंट करण्यासाठी कोणतीही केस नोंद नाही.", "err");
        return;
    }
    const biz = String(getState().profile?.bizName || "व्याज हिशोब वही");
    const todayStr = fmtDateShort(getIstTodayIso(0));
    const totals = computeCasesPortfolioTotals(list);
    const rowsHtml = list.map((c, idx) => `
    <tr>
      <td style="padding:6px; border:1px solid #cbd5e1; text-align:center;">${idx + 1}</td>
      <td style="padding:6px; border:1px solid #cbd5e1;"><strong>${esc(c.borrowerName)}</strong>${c.mobile ? `<div style="font-size:10px; color:#475569;">${esc(c.mobile)}</div>` : ""}</td>
      <td style="padding:6px; border:1px solid #cbd5e1;"><div>${esc(CASE_TYPE_LABELS[c.caseType] || c.caseType)}</div>${c.cnr ? `<div style="font-size:10px; font-weight:700;">CNR: ${esc(c.cnr)}</div>` : ""}${c.caseNo ? `<div style="font-size:10px; color:#475569;">क्र.: ${esc(c.caseNo)}</div>` : ""}</td>
      <td style="padding:6px; border:1px solid #cbd5e1;"><div>${esc(c.courtName || "-")}</div>${c.advocateName ? `<div style="font-size:10px; color:#475569;">वकील: ${esc(c.advocateName)}</div>` : ""}</td>
      <td style="padding:6px; border:1px solid #cbd5e1;">${esc(c.stage)}</td>
      <td style="padding:6px; border:1px solid #cbd5e1; white-space:nowrap;">${c.nextHearingDate ? esc(fmtDateShort(c.nextHearingDate)) : "-"}</td>
      <td style="padding:6px; border:1px solid #cbd5e1; text-align:right; white-space:nowrap;"><strong>${esc(formatPaiseInr(toPaise(c.claimAmount)))}</strong><div style="font-size:10px; color:#475569;">खर्च: ${esc(formatPaiseInr(toPaise(c.expensesTotal)))} • जमा: ${esc(formatPaiseInr(toPaise(c.recoveredTotal)))}</div></td>
    </tr>
  `).join("");
    printPureWhiteA4(`
    <style>@page { size: A4 landscape; margin: 10mm; }</style>
    <div style="font-family:sans-serif; padding:10px; color:#0f172a;">
      <h2 style="margin:0 0 3px; font-size:18px;">${esc(biz)} — संपूर्ण न्यायालयीन केसेस यादी (Court Cases Register)</h2>
      <div style="font-size:12px; color:#475569; margin-bottom:10px;">प्रिंट दिनांक: ${esc(todayStr)} • एकूण केसेस: <strong>${totals.totalCount}</strong> (सक्रिय: ${totals.activeCount}) • एकूण दावा: <strong>${esc(formatPaiseInr(totals.claimPaise))}</strong> • एकूण खर्च: <strong>${esc(formatPaiseInr(totals.expensesPaise))}</strong> • वसुली: <strong>${esc(formatPaiseInr(totals.recoveredPaise))}</strong> • निव्वळ बाकी: <strong>${esc(formatPaiseInr(totals.netPendingPaise))}</strong></div>
      <table style="width:100%; border-collapse:collapse; font-size:11px;">
        <thead>
          <tr style="background:#f1f5f9;">
            <th style="padding:6px; border:1px solid #cbd5e1; width:28px;">क्र.</th>
            <th style="padding:6px; border:1px solid #cbd5e1; text-align:left;">ग्राहक / प्रतिवादी</th>
            <th style="padding:6px; border:1px solid #cbd5e1; text-align:left;">केस प्रकार / CNR / क्र.</th>
            <th style="padding:6px; border:1px solid #cbd5e1; text-align:left;">कोर्ट व वकील</th>
            <th style="padding:6px; border:1px solid #cbd5e1; text-align:left;">सध्याचा स्टेज</th>
            <th style="padding:6px; border:1px solid #cbd5e1; text-align:left;">पुढची तारीख</th>
            <th style="padding:6px; border:1px solid #cbd5e1; text-align:right;">दावा / खर्च / वसुली</th>
          </tr>
        </thead>
        <tbody>${rowsHtml}</tbody>
        <tfoot>
          <tr style="background:#f8fafc; font-weight:900;">
            <td colspan="6" style="padding:7px; border:1px solid #cbd5e1; text-align:right;">एकूण Grand Total (${list.length} केसेस) — निव्वळ बाकी: ${esc(formatPaiseInr(totals.netPendingPaise))}</td>
            <td style="padding:7px; border:1px solid #cbd5e1; text-align:right; white-space:nowrap;">${esc(formatPaiseInr(totals.claimPaise))}</td>
          </tr>
        </tfoot>
      </table>
    </div>
  `);
}
function printSingleCasePdf(c) {
    const hearingsHtml = (c.hearings || []).length
        ? c.hearings.map((h, i) => `<tr><td style="padding:5px; border:1px solid #cbd5e1; text-align:center;">${i + 1}</td><td style="padding:5px; border:1px solid #cbd5e1;">${esc(fmtDateShort(h.date))}</td><td style="padding:5px; border:1px solid #cbd5e1;">${esc(h.stage)}</td><td style="padding:5px; border:1px solid #cbd5e1;">${esc(h.orderNote || "-")}</td><td style="padding:5px; border:1px solid #cbd5e1;">${h.nextDate ? esc(fmtDateShort(h.nextDate)) : "-"}</td></tr>`).join("")
        : `<tr><td colspan="5" style="padding:8px; border:1px solid #cbd5e1; text-align:center; color:#64748b;">अजून सुनावणी नोंद नाही.</td></tr>`;
    const ni = c.caseType === "ni138" ? computeNi138Deadlines(c.chequeBounceDate, c.noticeDate) : null;
    printPureWhiteA4(`
    <style>@page { size: A4 portrait; margin: 12mm; }</style>
    <div style="font-family:sans-serif; padding:10px; color:#0f172a;">
      <h2 style="margin:0 0 6px; border-bottom:2px solid #0f172a; padding-bottom:6px;">⚖️ केस फाईल अहवाल — ${esc(c.borrowerName)}</h2>
      <table style="width:100%; border-collapse:collapse; font-size:12px; margin-bottom:12px;">
        <tr><td style="padding:6px; border:1px solid #cbd5e1; width:35%;"><strong>केस प्रकार</strong></td><td style="padding:6px; border:1px solid #cbd5e1;">${esc(CASE_TYPE_LABELS[c.caseType])}</td></tr>
        <tr><td style="padding:6px; border:1px solid #cbd5e1;"><strong>CNR / केस क्रमांक</strong></td><td style="padding:6px; border:1px solid #cbd5e1;">${esc(c.cnr || "-")} / ${esc(c.caseNo || "-")}</td></tr>
        <tr><td style="padding:6px; border:1px solid #cbd5e1;"><strong>कोर्ट / न्यायाधीश</strong></td><td style="padding:6px; border:1px solid #cbd5e1;">${esc(c.courtName || "-")} ${c.judgeName ? `(${esc(c.judgeName)})` : ""}</td></tr>
        <tr><td style="padding:6px; border:1px solid #cbd5e1;"><strong>वकील (आपले / समोरचे)</strong></td><td style="padding:6px; border:1px solid #cbd5e1;">${esc(c.advocateName || "-")} ${c.advocateMobile ? `(${esc(c.advocateMobile)})` : ""} / ${esc(c.oppositeAdvocate || "-")}</td></tr>
        <tr><td style="padding:6px; border:1px solid #cbd5e1;"><strong>सध्याचा स्टेज / पुढची तारीख</strong></td><td style="padding:6px; border:1px solid #cbd5e1;">${esc(c.stage)} • ${c.nextHearingDate ? esc(fmtDateShort(c.nextHearingDate)) : "-"}</td></tr>
        <tr><td style="padding:6px; border:1px solid #cbd5e1;"><strong>दावा / खर्च / वसुली</strong></td><td style="padding:6px; border:1px solid #cbd5e1;">दावा: <strong>${esc(formatPaiseInr(toPaise(c.claimAmount)))}</strong> • खर्च: ${esc(formatPaiseInr(toPaise(c.expensesTotal)))} • वसुली: ${esc(formatPaiseInr(toPaise(c.recoveredTotal)))}</td></tr>
        ${ni && (ni.noticeDeadline || ni.filingDeadline) ? `<tr><td style="padding:6px; border:1px solid #cbd5e1;"><strong>NI 138 मुदत तारखा</strong></td><td style="padding:6px; border:1px solid #cbd5e1;">नोटीस शेवट: ${ni.noticeDeadline ? esc(fmtDateShort(ni.noticeDeadline)) : "-"} • केस दाखल शेवट: ${ni.filingDeadline ? esc(fmtDateShort(ni.filingDeadline)) : "-"}</td></tr>` : ""}
      </table>
      ${c.notes ? `<div style="margin-bottom:12px; padding:8px; border:1px solid #cbd5e1; font-size:12px;"><strong>टीप:</strong> ${esc(c.notes)}</div>` : ""}
      <h3 style="margin:0 0 6px; font-size:14px;">📅 सुनावणी इतिहास (Hearing Timeline)</h3>
      <table style="width:100%; border-collapse:collapse; font-size:11px;">
        <thead><tr style="background:#f1f5f9;"><th style="padding:5px; border:1px solid #cbd5e1;">क्र.</th><th style="padding:5px; border:1px solid #cbd5e1;">दिनांक</th><th style="padding:5px; border:1px solid #cbd5e1;">स्टेज</th><th style="padding:5px; border:1px solid #cbd5e1;">कोर्ट ऑर्डर / टीप</th><th style="padding:5px; border:1px solid #cbd5e1;">पुढची तारीख</th></tr></thead>
        <tbody>${hearingsHtml}</tbody>
      </table>
    </div>
  `);
}
function openCaseFormModal(existing) {
    const st = getState();
    const uid = st.user?.uid || "";
    const borrowers = (st.borrowers || []).filter((b) => b && !b.isDeleted);
    const c = existing || { caseType: "ni138", stage: "केस दाखल", status: "active", filingDate: getIstTodayIso(0), claimAmount: 0, expensesTotal: 0, recoveredTotal: 0 };
    openModal("caseFormModal", `
    <div class="modal-head">
      <h3>${existing ? "✏️ केस तपशील एडिट करा" : "⚖️ नवीन कोर्ट केस जोडा"}</h3>
      <button type="button" class="sm" id="cfCloseBtn">✕ बंद</button>
    </div>
    <div style="max-height:70vh; overflow-y:auto; padding-right:2px;">
      <label class="field-lbl">ग्राहक यादीतून निवडा (ऑटो-फिलसाठी)</label>
      <select id="cfBorrowerSel" style="width:100%; margin-bottom:7px;">
        <option value="">-- बाहेरील व्यक्ती / स्वतः नाव लिहा --</option>
        ${borrowers.map((b) => `<option value="${esc(b.id)}" ${c.borrowerId === b.id ? "selected" : ""}>${esc(b.name || "")} (${esc(b.mobile || "-")}) • ₹${Number(b.principal || 0).toLocaleString("en-IN")}</option>`).join("")}
      </select>
      <div class="grid-2" style="gap:6px; margin-bottom:6px;">
        <div><label class="field-lbl">प्रतिवादी / ग्राहकाचे नाव *</label><input id="cfName" type="text" value="${esc(c.borrowerName || "")}" placeholder="पूर्ण नाव" style="width:100%;" /></div>
        <div><label class="field-lbl">मोबाईल क्र.</label><input id="cfMobile" type="tel" value="${esc(c.mobile || "")}" placeholder="10 अंकी नंबर" style="width:100%;" /></div>
      </div>
      <div class="grid-2" style="gap:6px; margin-bottom:6px;">
        <div>
          <label class="field-lbl">केस प्रकार</label>
          <select id="cfType" style="width:100%;">
            ${Object.entries(CASE_TYPE_LABELS).map(([k, v]) => `<option value="${k}" ${c.caseType === k ? "selected" : ""}>${esc(v)}</option>`).join("")}
          </select>
        </div>
        <div>
          <label class="field-lbl">सध्याचा स्टेज</label>
          <select id="cfStage" style="width:100%;">
            ${CASE_STAGES.map((stg) => `<option value="${esc(stg)}" ${c.stage === stg ? "selected" : ""}>${esc(stg)}</option>`).join("")}
          </select>
        </div>
      </div>
      <div class="grid-2" style="gap:6px; margin-bottom:6px;">
        <div><label class="field-lbl">१६-अंकी CNR नंबर</label><input id="cfCnr" type="text" value="${esc(c.cnr || "")}" placeholder="उदा. MHPU010012342026" style="width:100%; text-transform:uppercase;" /></div>
        <div><label class="field-lbl">केस नंबर</label><input id="cfCaseNo" type="text" value="${esc(c.caseNo || "")}" placeholder="उदा. SCC/452/2026" style="width:100%;" /></div>
      </div>
      <div class="grid-2" style="gap:6px; margin-bottom:6px;">
        <div><label class="field-lbl">कोर्टाचे नाव व शहर</label><input id="cfCourt" type="text" value="${esc(c.courtName || "")}" placeholder="उदा. JMFC कुर्ला, मुंबई" style="width:100%;" /></div>
        <div><label class="field-lbl">न्यायाधीश / रूम क्र.</label><input id="cfJudge" type="text" value="${esc(c.judgeName || "")}" placeholder="कोर्ट रूम / न्यायाधीश" style="width:100%;" /></div>
      </div>
      <div class="grid-2" style="gap:6px; margin-bottom:6px;">
        <div><label class="field-lbl">दाखल दिनांक</label><input id="cfFiling" type="date" value="${esc(c.filingDate || "")}" style="width:100%;" /></div>
        <div><label class="field-lbl">पुढची सुनावणी तारीख</label><input id="cfNextDate" type="date" value="${esc(c.nextHearingDate || "")}" style="width:100%;" /></div>
      </div>
      <div class="grid-3" style="display:grid; grid-template-columns:repeat(3,1fr); gap:6px; margin-bottom:6px;">
        <div><label class="field-lbl">दावा रक्कम (₹)</label><input id="cfClaim" type="number" value="${Number(c.claimAmount || 0)}" style="width:100%;" /></div>
        <div><label class="field-lbl">कोर्ट/वकील खर्च</label><input id="cfExp" type="number" value="${Number(c.expensesTotal || 0)}" style="width:100%;" /></div>
        <div><label class="field-lbl">वसुली जमा (₹)</label><input id="cfRec" type="number" value="${Number(c.recoveredTotal || 0)}" style="width:100%;" /></div>
      </div>
      <div class="grid-2" style="gap:6px; margin-bottom:6px;">
        <div><label class="field-lbl">आपले वकील नाव</label><input id="cfAdv" type="text" value="${esc(c.advocateName || "")}" placeholder="वकिलांचे नाव" style="width:100%;" /></div>
        <div><label class="field-lbl">वकील मोबाईल</label><input id="cfAdvMob" type="tel" value="${esc(c.advocateMobile || "")}" placeholder="10 अंकी नंबर" style="width:100%;" /></div>
      </div>
      <div class="grid-2" style="gap:6px; margin-bottom:6px;">
        <div><label class="field-lbl">चेक बाऊन्स दिनांक (138 साठी)</label><input id="cfBounce" type="date" value="${esc(c.chequeBounceDate || "")}" style="width:100%;" /></div>
        <div><label class="field-lbl">कायदेशीर नोटीस दिनांक</label><input id="cfNotice" type="date" value="${esc(c.noticeDate || "")}" style="width:100%;" /></div>
      </div>
      <label class="field-lbl">समोरचे वकील / महत्त्वाची टीप</label>
      <textarea id="cfNotes" rows="2" style="width:100%; margin-bottom:8px;" placeholder="केसचा तपशील, चेक नंबर, ऑर्डर टीप...">${esc(c.notes || "")}</textarea>
    </div>
    <button type="button" class="success" style="width:100%;" id="cfSaveBtn">💾 केस सुरक्षित सेव्ह करा</button>
  `, {
        onAfterRender: (card) => {
            if (!card)
                return;
            card.querySelector("#cfCloseBtn")?.addEventListener("click", () => { closeModal("caseFormModal"); openCourtCasesModal(); });
            const bSel = card.querySelector("#cfBorrowerSel");
            bSel?.addEventListener("change", () => {
                const b = borrowers.find((x) => x.id === bSel.value);
                if (!b)
                    return;
                const setV = (id, v) => { const el = card.querySelector(id); if (el)
                    el.value = v; };
                setV("#cfName", String(b.name || ""));
                setV("#cfMobile", String(b.mobile || ""));
                if (b.principal)
                    setV("#cfClaim", String(b.principal));
            });
            card.querySelector("#cfSaveBtn")?.addEventListener("click", async () => {
                const val = (id) => String(card.querySelector(id)?.value || "").trim();
                const name = val("#cfName");
                if (!name) {
                    showToast("कृपया प्रतिवादी / ग्राहकाचे नाव टाका.", "err");
                    return;
                }
                try {
                    const stage = val("#cfStage") || "केस दाखल";
                    await saveCourtCase(uid, {
                        id: existing?.id || "",
                        borrowerId: val("#cfBorrowerSel"),
                        borrowerName: name,
                        mobile: val("#cfMobile"),
                        caseType: val("#cfType") || "ni138",
                        cnr: val("#cfCnr").toUpperCase(),
                        caseNo: val("#cfCaseNo"),
                        courtName: val("#cfCourt"),
                        judgeName: val("#cfJudge"),
                        filingDate: val("#cfFiling"),
                        stage,
                        status: stage === "निकाली / तडजोड" ? "closed" : "active",
                        nextHearingDate: val("#cfNextDate"),
                        advocateName: val("#cfAdv"),
                        advocateMobile: val("#cfAdvMob"),
                        oppositeAdvocate: existing?.oppositeAdvocate || "",
                        claimAmount: Number(val("#cfClaim") || 0) || 0,
                        expensesTotal: Number(val("#cfExp") || 0) || 0,
                        recoveredTotal: Number(val("#cfRec") || 0) || 0,
                        chequeBounceDate: val("#cfBounce"),
                        noticeDate: val("#cfNotice"),
                        notes: val("#cfNotes"),
                        hearings: existing?.hearings || [],
                        ledgerEntries: existing?.ledgerEntries || [],
                        createdAt: existing?.createdAt || new Date().toISOString(),
                        updatedAt: new Date().toISOString()
                    });
                    showToast("✅ कोर्ट केस सुरक्षित सेव्ह झाली!", "ok");
                    closeModal("caseFormModal");
                    await openCourtCasesModal();
                }
                catch (err) {
                    showToast("❌ " + (err?.message || "सेव्ह एरर"), "err");
                }
            });
        }
    });
}
function openAddHearingModal(c) {
    const uid = getState().user?.uid || "";
    openModal("caseHearingModal", `
    <div class="modal-head">
      <h3>📅 सुनावणी / तारीख नोंद — ${esc(c.borrowerName)}</h3>
      <button type="button" class="sm" id="chCloseBtn">✕ बंद</button>
    </div>
    <div class="grid-2" style="gap:6px; margin-bottom:6px;">
      <div><label class="field-lbl">सुनावणी दिनांक</label><input id="chDate" type="date" value="${esc(c.nextHearingDate || getIstTodayIso(0))}" style="width:100%;" /></div>
      <div><label class="field-lbl">पुढची तारीख (Next Date)</label><input id="chNext" type="date" value="" style="width:100%;" /></div>
    </div>
    <label class="field-lbl">नवीन स्टेज</label>
    <select id="chStage" style="width:100%; margin-bottom:6px;">
      ${CASE_STAGES.map((stg) => `<option value="${esc(stg)}" ${c.stage === stg ? "selected" : ""}>${esc(stg)}</option>`).join("")}
    </select>
    <label class="field-lbl">कोर्टात काय झाले / ऑर्डर नोट</label>
    <textarea id="chNote" rows="2" style="width:100%; margin-bottom:8px;" placeholder="उदा. समन्स बजावले, पुढील तारखेस पुरावा सादर..."></textarea>
    <button type="button" class="success" style="width:100%;" id="chSaveBtn">✅ सुनावणी व पुढची तारीख सेव्ह करा</button>
  `, {
        onAfterRender: (card) => {
            if (!card)
                return;
            card.querySelector("#chCloseBtn")?.addEventListener("click", () => { closeModal("caseHearingModal"); openCourtCasesModal(); });
            card.querySelector("#chSaveBtn")?.addEventListener("click", async () => {
                const val = (id) => String(card.querySelector(id)?.value || "").trim();
                const stage = val("#chStage") || c.stage;
                const nextDate = val("#chNext");
                const updated = {
                    ...c,
                    stage,
                    status: stage === "निकाली / तडजोड" ? "closed" : "active",
                    nextHearingDate: nextDate || c.nextHearingDate,
                    hearings: [{ date: val("#chDate") || getIstTodayIso(0), stage, orderNote: val("#chNote"), nextDate }, ...(c.hearings || [])]
                };
                try {
                    await saveCourtCase(uid, updated);
                    showToast("✅ सुनावणी नोंद सेव्ह झाली!", "ok");
                    closeModal("caseHearingModal");
                    await openCourtCasesModal();
                }
                catch (err) {
                    showToast("❌ " + (err?.message || "एरर"), "err");
                }
            });
        }
    });
}
function openCaseMoneyModal(c) {
    const uid = getState().user?.uid || "";
    openModal("caseMoneyModal", `
    <div class="modal-head">
      <h3>💰 खर्च / वसुली नोंद — ${esc(c.borrowerName)}</h3>
      <button type="button" class="sm" id="cmCloseBtn">✕ बंद</button>
    </div>
    <div class="grid-2" style="gap:6px; margin-bottom:6px;">
      <div>
        <label class="field-lbl">प्रकार</label>
        <select id="cmKind" style="width:100%;">
          <option value="expense">💸 वकील / कोर्ट खर्च</option>
          <option value="recovery">✅ कोर्टातून / तडजोड वसुली</option>
        </select>
      </div>
      <div><label class="field-lbl">रक्कम (₹)</label><input id="cmAmt" type="number" placeholder="उदा. 5000" style="width:100%;" /></div>
    </div>
    <label class="field-lbl">तपशील</label>
    <input id="cmNote" type="text" placeholder="उदा. वकील फी हप्ता / लोक अदालत तडजोड" style="width:100%; margin-bottom:8px;" />
    <button type="button" class="success" style="width:100%;" id="cmSaveBtn">💾 नोंद सेव्ह करा</button>
  `, {
        onAfterRender: (card) => {
            if (!card)
                return;
            card.querySelector("#cmCloseBtn")?.addEventListener("click", () => { closeModal("caseMoneyModal"); openCourtCasesModal(); });
            card.querySelector("#cmSaveBtn")?.addEventListener("click", async () => {
                const kind = String(card.querySelector("#cmKind")?.value || "expense");
                const amt = Number(card.querySelector("#cmAmt")?.value || 0);
                const note = String(card.querySelector("#cmNote")?.value || "").trim();
                if (!Number.isFinite(amt) || amt <= 0) {
                    showToast("योग्य रक्कम टाका.", "err");
                    return;
                }
                const updated = {
                    ...c,
                    expensesTotal: kind === "expense" ? (c.expensesTotal || 0) + amt : (c.expensesTotal || 0),
                    recoveredTotal: kind === "recovery" ? (c.recoveredTotal || 0) + amt : (c.recoveredTotal || 0),
                    ledgerEntries: [{ date: getIstTodayIso(0), kind, amount: amt, note }, ...(c.ledgerEntries || [])]
                };
                try {
                    await saveCourtCase(uid, updated);
                    showToast("✅ रक्कम अद्ययावत झाली!", "ok");
                    closeModal("caseMoneyModal");
                    await openCourtCasesModal();
                }
                catch (err) {
                    showToast("❌ " + (err?.message || "एरर"), "err");
                }
            });
        }
    });
}
function openSmartCaseUploadModal() {
    const st = getState();
    const uid = st.user?.uid || "";
    const borrowers = (st.borrowers || []).filter((b) => b && !b.isDeleted);
    let plans = [];
    openModal("smartCaseUploadModal", `
    <div class="modal-head">
      <div>
        <h3>📥 सुपर अ‍ॅडव्हान्स स्मार्ट केस अपलोड</h3>
        <div class="muted" style="font-size:0.7rem;">PDF, TXT, CSV, JSON, HTML किंवा कोणतीही फाईल अपलोड करा — नवीन असेल तर नवीन केस बनेल, जुनी असेल तर आपोआप अ‍ॅडजस्ट/मर्ज होईल!</div>
      </div>
      <button type="button" class="sm" id="scuCloseBtn">✕ बंद</button>
    </div>
    <div class="meta-box" style="margin-bottom:8px; padding:10px; text-align:center;">
      <input type="file" id="scuFileInp" accept=".pdf,.txt,.csv,.json,.html,.htm,.md,.rtf,*/*" style="display:none;" />
      <button type="button" class="primary" style="width:100%;" id="scuPickBtn">📂 फाईल निवडा (PDF / TXT / CSV / JSON / कोणतीही)</button>
      <div class="muted" style="font-size:0.66rem; margin-top:6px;">किंवा खाली eCourts / कोर्ट ऑर्डरचा मजकूर थेट पेस्ट करा:</div>
      <textarea id="scuTextInp" rows="3" style="width:100%; margin-top:5px; font-size:0.74rem;" placeholder="CNR, केस क्र., कोर्ट नाव, प्रतिवादी नाव, पुढची तारीख इ. मजकूर पेस्ट करा..."></textarea>
      <button type="button" class="teal sm" style="width:100%; margin-top:5px;" id="scuParseTextBtn">🔍 मजकूर स्कॅन व मॅच करा</button>
    </div>
    <div id="scuPreviewHost" style="max-height:36vh; overflow-y:auto; margin-bottom:8px;"></div>
    <button type="button" class="success" style="width:100%; display:none;" id="scuCommitBtn">✅ सर्व केसेस सुरक्षित सेव्ह / अपडेट करा</button>
  `, {
        onAfterRender: (card) => {
            if (!card)
                return;
            const previewHost = card.querySelector("#scuPreviewHost");
            const commitBtn = card.querySelector("#scuCommitBtn");
            const fileInp = card.querySelector("#scuFileInp");
            const renderPlans = (warning) => {
                if (!previewHost || !commitBtn)
                    return;
                if (warning) {
                    previewHost.innerHTML = `<div class="meta-box err" style="padding:8px; font-size:0.74rem;">⚠️ ${esc(warning)}</div>`;
                    commitBtn.style.display = "none";
                    return;
                }
                if (!plans.length) {
                    previewHost.innerHTML = `<div class="muted" style="text-align:center; padding:10px;">कोणताही वैध केस डेटा सापडला नाही.</div>`;
                    commitBtn.style.display = "none";
                    return;
                }
                previewHost.innerHTML = plans.map((p, idx) => `
          <div class="meta-box" style="margin-bottom:6px; padding:8px; border-left:3px solid ${p.action === "create" ? "var(--ok)" : "var(--warn)"};">
            <div class="row-between" style="gap:6px;">
              <strong style="font-size:0.78rem;">${idx + 1}. ${esc(p.mergedCase.borrowerName)}</strong>
              <span class="badge ${p.action === "create" ? "paid" : "partial"}">${p.action === "create" ? "🆕 नवीन केस" : "🔄 जुनी अपडेट"}</span>
            </div>
            <div class="muted" style="font-size:0.68rem; margin-top:2px;">${esc(p.matchReason)} • ${esc(CASE_TYPE_LABELS[p.mergedCase.caseType])} ${p.mergedCase.cnr ? `• CNR: ${esc(p.mergedCase.cnr)}` : ""}</div>
            <div style="font-size:0.68rem; margin-top:3px; color:var(--accent);">${p.changes.map((ch) => esc(ch)).join(" • ")}</div>
          </div>
        `).join("");
                commitBtn.style.display = "block";
                commitBtn.textContent = `✅ ${plans.length} केस${plans.length > 1 ? "ेस" : ""} सेव्ह / अपडेट करा`;
            };
            card.querySelector("#scuCloseBtn")?.addEventListener("click", () => { closeModal("smartCaseUploadModal"); openCourtCasesModal(); });
            card.querySelector("#scuPickBtn")?.addEventListener("click", () => fileInp?.click());
            fileInp?.addEventListener("change", async () => {
                const file = fileInp.files?.[0];
                if (!file)
                    return;
                if (previewHost)
                    previewHost.innerHTML = `<div class="muted" style="text-align:center; padding:10px;">⏳ फाईल स्कॅन होत आहे...</div>`;
                try {
                    const { drafts, warning } = await parseUploadedCaseFile(file, borrowers);
                    plans = drafts.map((d) => buildCaseUpsertPlan(casesCache, d));
                    renderPlans(warning);
                }
                catch (err) {
                    renderPlans(err?.message || "फाईल वाचताना एरर आला.");
                }
            });
            card.querySelector("#scuParseTextBtn")?.addEventListener("click", () => {
                const txt = String(card.querySelector("#scuTextInp")?.value || "").trim();
                if (!txt) {
                    showToast("कृपया आधी मजकूर पेस्ट करा.", "err");
                    return;
                }
                const drafts = parseRawCaseText(txt, "pasted_text.txt", borrowers);
                plans = drafts.map((d) => buildCaseUpsertPlan(casesCache, d));
                renderPlans();
            });
            commitBtn?.addEventListener("click", async () => {
                if (!plans.length)
                    return;
                commitBtn.disabled = true;
                commitBtn.textContent = "⏳ सेव्ह होत आहे...";
                try {
                    let createdCnt = 0;
                    let updatedCnt = 0;
                    let doneCnt = 0;
                    for (let i = 0; i < plans.length; i += 5) {
                        const batch = plans.slice(i, i + 5);
                        await Promise.all(batch.map(async (p) => {
                            await saveCourtCase(uid, p.mergedCase);
                            if (p.action === "create")
                                createdCnt++;
                            else
                                updatedCnt++;
                            doneCnt++;
                        }));
                        commitBtn.textContent = `⏳ सेव्ह होत आहे (${doneCnt}/${plans.length})...`;
                    }
                    showToast(`✅ पूर्ण! नवीन: ${createdCnt} • अपडेट: ${updatedCnt}`, "ok");
                    closeModal("smartCaseUploadModal");
                    await openCourtCasesModal();
                }
                catch (err) {
                    showToast("❌ " + (err?.message || "सेव्ह एरर"), "err");
                    commitBtn.disabled = false;
                }
            });
        }
    });
}
export async function openCourtCasesModal() {
    const st = getState();
    const uid = st.user?.uid || "";
    if (!uid) {
        showToast("कृपया आधी लॉगिन करा.", "err");
        return;
    }
    casesCache = await listCourtCases(uid);
    const renderInner = () => {
        const filtered = getFilteredCases();
        const totals = computeCasesPortfolioTotals(casesCache);
        const upcoming = casesCache
            .filter((c) => {
            if (c.status !== "active")
                return false;
            const d = diffDaysFromToday(c.nextHearingDate || "");
            return d !== null && d <= 7;
        })
            .slice(0, 3);
        const cardsHtml = filtered.length
            ? filtered.map((c) => {
                const mob = cleanMobile(c.mobile);
                const advMob = cleanMobile(c.advocateMobile);
                const ni = c.caseType === "ni138" && (c.chequeBounceDate || c.noticeDate)
                    ? computeNi138Deadlines(c.chequeBounceDate, c.noticeDate)
                    : null;
                const netP = toPaise(c.claimAmount) + toPaise(c.expensesTotal) - toPaise(c.recoveredTotal);
                return `
            <div class="meta-box" style="margin-bottom:7px; padding:8px 9px; border-left:3px solid ${c.status === "closed" ? "#64748b" : "var(--warn)"};">
              <div class="row-between" style="gap:6px; align-items:flex-start;">
                <div style="min-width:0; flex:1;">
                  <div style="font-weight:900; font-size:0.84rem;">⚖️ ${esc(c.borrowerName)} <span class="badge ${c.status === "closed" ? "" : "partial"}">${esc(c.stage)}</span></div>
                  <div class="muted" style="font-size:0.68rem; margin-top:2px;">${esc(CASE_TYPE_LABELS[c.caseType])} ${c.caseNo ? `• ${esc(c.caseNo)}` : ""} ${c.courtName ? `• ${esc(c.courtName)}` : ""}</div>
                  ${c.cnr ? `<div style="font-size:0.68rem; margin-top:2px;">CNR: <strong>${esc(c.cnr)}</strong> <a href="https://services.ecourts.gov.in/ecourtindia_v6/" target="_blank" rel="noopener" style="color:var(--accent); margin-left:4px;">🌐 eCourts</a> <a href="sms:9766899899?body=ECOURTS%20${encodeURIComponent(c.cnr)}" style="color:var(--ok); margin-left:4px;">💬 SMS</a></div>` : ""}
                </div>
                <div style="text-align:right; font-size:0.72rem; white-space:nowrap;">
                  <div>${formatHearingBadge(c.nextHearingDate)}</div>
                  <strong class="gold-text" style="font-size:0.82rem;">${esc(formatPaiseInr(toPaise(c.claimAmount)))}</strong>
                </div>
              </div>
              <div class="muted" style="font-size:0.67rem; margin-top:4px;">
                खर्च: <strong>${esc(formatPaiseInr(toPaise(c.expensesTotal)))}</strong> • वसुली: <strong class="ok">${esc(formatPaiseInr(toPaise(c.recoveredTotal)))}</strong> • निव्वळ बाकी: <strong class="err">${esc(formatPaiseInr(netP > 0n ? netP : 0n))}</strong>
              </div>
              ${ni ? `<div style="font-size:0.66rem; margin-top:3px; color:var(--warn);">⏱️ NI 138 मुदत: ${ni.noticeDeadline ? `नोटीस शेवट ${esc(fmtDateShort(ni.noticeDeadline))}` : ""}${ni.filingDeadline ? ` • केस दाखल शेवट ${esc(fmtDateShort(ni.filingDeadline))}` : ""}</div>` : ""}
              ${c.advocateName ? `<div class="muted" style="font-size:0.66rem; margin-top:2px;">👨‍⚖️ वकील: ${esc(c.advocateName)} ${advMob ? `(${esc(advMob)})` : ""}</div>` : ""}
              <div class="row" style="gap:4px; margin-top:6px; flex-wrap:wrap;">
                <button type="button" class="primary xs" data-c-hear="${esc(c.id)}">📅 तारीख</button>
                <button type="button" class="teal xs" data-c-money="${esc(c.id)}">💰 खर्च/वसुली</button>
                <button type="button" class="warn xs" data-c-edit="${esc(c.id)}">✏️ एडिट</button>
                <button type="button" class="success xs" data-c-pdf="${esc(c.id)}">🖨️ PDF</button>
                ${advMob.length >= 10 ? `<button type="button" class="teal xs" data-c-wa="${esc(c.id)}">WA वकील</button>` : (mob.length >= 10 ? `<button type="button" class="success xs" data-c-call="${esc(mob)}">📞</button>` : "")}
                <button type="button" class="danger xs" data-c-del="${esc(c.id)}">🗑️</button>
              </div>
            </div>
          `;
            }).join("")
            : `<div class="muted" style="text-align:center; padding:18px;">अजून कोणतीही कोर्ट केस जोडलेली नाही. वरच्या <strong>➕ नवीन केस</strong> किंवा <strong>📥 स्मार्ट अपलोड</strong> बटणावरून सुरू करा.</div>`;
        openModal("courtCasesModal", `
      <div class="modal-head">
        <div>
          <h3>⚖️ न्यायालयीन केसेस (Court Cases)</h3>
          <div class="muted" style="font-size:0.7rem;">सक्रिय: <strong>${totals.activeCount}</strong> • आगामी ७ दिवस: <strong class="warn-text">${totals.upcoming7Count}</strong> • निव्वळ बाकी: <strong class="err">${esc(formatPaiseInr(totals.netPendingPaise))}</strong></div>
        </div>
        <button type="button" class="sm" id="ccCloseBtn">✕ बंद</button>
      </div>
      <div class="row" style="gap:5px; margin-bottom:7px; flex-wrap:wrap;">
        <button type="button" class="success sm" style="flex:1;" id="ccAddBtn">➕ नवीन केस</button>
        <button type="button" class="primary sm" style="flex:1;" id="ccUploadBtn">📥 स्मार्ट अपलोड</button>
        <button type="button" class="warn sm" style="flex:1;" id="ccPrintAllBtn">🖨️ संपूर्ण यादी PDF</button>
      </div>
      <div class="grid-3" style="display:grid; grid-template-columns:repeat(3,1fr); gap:5px; margin-bottom:7px; text-align:center;">
        <div class="meta-box" style="padding:5px;"><div class="muted" style="font-size:0.62rem;">एकूण दावा</div><strong class="gold-text" style="font-size:0.78rem;">${esc(formatPaiseInr(totals.claimPaise))}</strong></div>
        <div class="meta-box" style="padding:5px;"><div class="muted" style="font-size:0.62rem;">वकील/कोर्ट खर्च</div><strong class="warn-text" style="font-size:0.78rem;">${esc(formatPaiseInr(totals.expensesPaise))}</strong></div>
        <div class="meta-box" style="padding:5px;"><div class="muted" style="font-size:0.62rem;">एकूण वसुली</div><strong class="ok" style="font-size:0.78rem;">${esc(formatPaiseInr(totals.recoveredPaise))}</strong></div>
      </div>
      ${upcoming.length ? `<div class="meta-box" style="margin-bottom:7px; padding:6px 8px; border-left:3px solid var(--danger); font-size:0.7rem;">🔔 <strong>जवळच्या तारखा:</strong> ${upcoming.map((u) => `${esc(u.borrowerName)} (${esc(fmtDateShort(u.nextHearingDate || ""))})`).join(" • ")}</div>` : ""}
      <input type="text" id="ccSearchInp" class="search-input" value="${esc(casesSearch)}" placeholder="नाव, CNR, केस क्र., कोर्ट किंवा वकील शोधा..." />
      <div class="pill-strip" style="margin-bottom:7px;">
        <button type="button" class="pill-btn ${casesFilter === "all" ? "active" : ""}" data-cf="all">सर्व (${casesCache.length})</button>
        <button type="button" class="pill-btn ${casesFilter === "active" ? "active" : ""}" data-cf="active">सक्रिय (${totals.activeCount})</button>
        <button type="button" class="pill-btn ${casesFilter === "upcoming7" ? "active" : ""}" data-cf="upcoming7">७ दिवस (${totals.upcoming7Count})</button>
        <button type="button" class="pill-btn ${casesFilter === "ni138" ? "active" : ""}" data-cf="ni138">138 चेक</button>
        <button type="button" class="pill-btn ${casesFilter === "closed" ? "active" : ""}" data-cf="closed">निकाली</button>
      </div>
      <div style="max-height:46vh; overflow-y:auto;">${cardsHtml}</div>
    `, {
            onAfterRender: (card) => {
                if (!card)
                    return;
                card.querySelector("#ccCloseBtn")?.addEventListener("click", () => closeModal("courtCasesModal"));
                card.querySelector("#ccAddBtn")?.addEventListener("click", () => openCaseFormModal());
                card.querySelector("#ccUploadBtn")?.addEventListener("click", () => openSmartCaseUploadModal());
                card.querySelector("#ccPrintAllBtn")?.addEventListener("click", () => printAllCasesListPdf(filtered));
                const sInp = card.querySelector("#ccSearchInp");
                sInp?.addEventListener("input", () => {
                    casesSearch = sInp.value;
                    const pos = sInp.selectionStart || casesSearch.length;
                    renderInner();
                    const next = document.getElementById("ccSearchInp");
                    if (next) {
                        next.focus();
                        next.setSelectionRange(pos, pos);
                    }
                });
                card.querySelectorAll("[data-cf]").forEach((btn) => {
                    btn.addEventListener("click", () => {
                        casesFilter = (btn.getAttribute("data-cf") || "all");
                        renderInner();
                    });
                });
                const byId = (id) => casesCache.find((x) => x.id === id);
                card.querySelectorAll("[data-c-hear]").forEach((btn) => btn.addEventListener("click", () => { const c = byId(btn.getAttribute("data-c-hear")); if (c)
                    openAddHearingModal(c); }));
                card.querySelectorAll("[data-c-money]").forEach((btn) => btn.addEventListener("click", () => { const c = byId(btn.getAttribute("data-c-money")); if (c)
                    openCaseMoneyModal(c); }));
                card.querySelectorAll("[data-c-edit]").forEach((btn) => btn.addEventListener("click", () => { const c = byId(btn.getAttribute("data-c-edit")); if (c)
                    openCaseFormModal(c); }));
                card.querySelectorAll("[data-c-pdf]").forEach((btn) => btn.addEventListener("click", () => { const c = byId(btn.getAttribute("data-c-pdf")); if (c)
                    printSingleCasePdf(c); }));
                card.querySelectorAll("[data-c-call]").forEach((btn) => btn.addEventListener("click", () => triggerCall(btn.getAttribute("data-c-call"))));
                card.querySelectorAll("[data-c-wa]").forEach((btn) => btn.addEventListener("click", () => {
                    const c = byId(btn.getAttribute("data-c-wa"));
                    if (!c)
                        return;
                    openWhatsApp(c.advocateMobile, `नमस्कार Adv. ${c.advocateName || ""},\nकेस अपडेट: *${c.borrowerName}*\nCNR: ${c.cnr || "-"} | केस क्र.: ${c.caseNo || "-"}\nस्टेज: ${c.stage} | पुढची तारीख: ${c.nextHearingDate ? fmtDateShort(c.nextHearingDate) : "-"}`);
                }));
                card.querySelectorAll("[data-c-del]").forEach((btn) => btn.addEventListener("click", async () => {
                    const c = byId(btn.getAttribute("data-c-del"));
                    if (!c)
                        return;
                    if (!await openConfirmDialog({ title: "केस डिलीट करा", message: `'${c.borrowerName}' ची केस कायमची डिलीट करायची का?`, confirmText: "डिलीट करा", danger: true }))
                        return;
                    await deleteCourtCase(uid, c.id);
                    showToast("🗑️ केस डिलीट झाली.", "ok");
                    casesCache = await listCourtCases(uid);
                    renderInner();
                }));
            }
        });
    };
    renderInner();
}
