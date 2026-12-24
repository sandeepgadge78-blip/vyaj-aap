import { getState, getUnifiedMonthReport } from "../core/store.js";
import { isFeatureEnabled, getOperatingMode } from "../core/feature-flags.js";
import { toPaise, divRoundHalfUp, calcInterestPaise, formatPaiseInr, formatRupeesInr, getIstTodayIso, getIstParts, getIstCurrentYm, daysInMonth, diffDaysStrict, calculateEmiBigInt, fmtYmMr } from "../core/ledger-v16.js";
import { addCashbookEntry, deleteCashbookEntry } from "../data/cashbook-repo.js";
import { getPendingTxList, syncPendingQueue, discardPendingTx } from "../data/offline-queue.js";
import { CURRENT_SCHEMA_VERSION } from "../data/migration-engine.js";
import { getLastBackupMeta, getLocalSnapshots } from "../data/backup-vault.js";
import { runFinancialErrorScan } from "../guardian/error-detector.js";
import { runFinancialReconciliationAudit, openFinancialAuditModal } from "../guardian/financial-audit.js";
import { inspectPortfolioAtDate } from "../guardian/time-machine.js";
import { captureVersionBaseline, compareWithBaseline } from "../guardian/version-compare.js";
import { runAllFinancialSelfTests } from "../guardian/self-tests.js";
import { getErrorLogs, clearErrorLogs, buildErrorReportText, triggerSafeRecovery, featureTimings, getPerfTelemetrySnapshot } from "../guardian/error-monitor.js";
import { runSystemSelfHealPass, buildSanitizedDiagnosticReport } from "../guardian/self-healer.js";
import { initWasmEngine } from "../core/wasm-engine.js";
import { esc, fmtDateShort, openModal, closeModal, openConfirmDialog, openWhatsApp, showToast, cleanMobile } from "../ui/dom-utils.js";
import { svgIcon } from "../ui/icons.js";
let previewMode = "dates";
let lastQuoteMsg = "";
export function openInterestPreviewModal() {
    const renderInner = () => {
        const todayIso = getIstTodayIso();
        const parts = getIstParts();
        const ny = parts.month === 12 ? parts.year + 1 : parts.year;
        const nm = parts.month === 12 ? 1 : parts.month + 1;
        const nd = Math.min(parts.day, daysInMonth(ny, nm));
        const nextMonthIso = `${ny}-${String(nm).padStart(2, "0")}-${String(nd).padStart(2, "0")}`;
        const html = `
      <div class="modal-head">
        <div>
          <h3>${svgIcon("calculator", 16)} व्याज अंदाज कॅल्क्युलेटर</h3>
          <div class="muted" style="font-size:0.7rem;">खात्यात नोंद न करता अचूक कोटेशन (लीप वर्ष अचूक)</div>
        </div>
        <button type="button" class="sm" id="ipCloseBtn">बंद</button>
      </div>

      <div class="tab-row-2">
        <button type="button" class="seg-btn btn-ic-row ${previewMode === "dates" ? "is-active" : ""}" data-ipm="dates">${svgIcon("calendar", 13)} तारखांनुसार</button>
        <button type="button" class="seg-btn btn-ic-row ${previewMode === "duration" ? "is-active" : ""}" data-ipm="duration">${svgIcon("activity", 13)} महिने / दिवस</button>
      </div>

      <div class="grid-2 stack-sm" style="margin-bottom:9px;">
        <div class="field"><label>मुद्दल रक्कम (₹) *</label><input type="number" id="ipPrin" value="50000" min="1" step="0.01" /></div>
        <div class="field"><label>व्याज दर (%) *</label><input type="number" id="ipRate" value="2" min="0" step="0.01" /></div>
        <div class="field">
          <label>दर कालावधी</label>
          <select id="ipPeriod">
            <option value="monthly" ${previewMode === "duration" ? "selected" : ""}>मासिक (Monthly %)</option>
            <option value="daily">दैनिक (Daily %)</option>
            <option value="yearly" ${previewMode === "dates" ? "selected" : ""}>वार्षिक (Actual/365)</option>
          </select>
        </div>
        <div class="field">
          <label>हिशोब पद्धत</label>
          <select id="ipMethod">
            <option value="simple">सरळ व्याज</option>
            <option value="compound_monthly">मासिक चक्रवाढ अंदाज</option>
          </select>
        </div>
        ${previewMode === "dates" ? `
          <div class="field"><label>सुरू तारीख (YYYY-MM-DD / DD/MM/YYYY)</label><input type="text" id="ipStart" value="${todayIso}" /></div>
          <div class="field"><label>शेवट तारीख</label><input type="text" id="ipEnd" value="${nextMonthIso}" /></div>
        ` : `
          <div class="field"><label>कालावधी संख्या</label><input type="number" id="ipCount" value="1" min="1" /></div>
          <div class="field"><label>एकक</label><select id="ipUnit"><option value="months">महिने</option><option value="days">दिवस</option></select></div>
        `}
      </div>

      <div class="row" style="gap:6px; margin-bottom:9px;">
        <button type="button" class="primary sm btn-ic-row" style="flex:1;" id="ipCalcBtn">${svgIcon("zap", 13)} अचूक व्याज काढा</button>
        <button type="button" class="success sm hidden" id="ipWaBtn">WA कोटेशन</button>
      </div>
      <div id="ipOutBox"></div>
    `;
        openModal("interestPreviewModal", html, {
            maxWidth: "560px",
            onAfterRender: (card) => {
                if (!card)
                    return;
                card.querySelector("#ipCloseBtn")?.addEventListener("click", () => closeModal("interestPreviewModal"));
                card.querySelectorAll("[data-ipm]").forEach((btn) => {
                    btn.addEventListener("click", () => {
                        previewMode = btn.getAttribute("data-ipm");
                        renderInner();
                    });
                });
                const runCalc = () => {
                    const out = card.querySelector("#ipOutBox");
                    if (!out)
                        return;
                    const waBtn = card.querySelector("#ipWaBtn");
                    const pPaise = toPaise(card.querySelector("#ipPrin")?.value || 0);
                    const rate = Number(card.querySelector("#ipRate")?.value || 0);
                    const period = card.querySelector("#ipPeriod")?.value || "monthly";
                    const method = card.querySelector("#ipMethod")?.value || "simple";
                    if (pPaise <= 0n || !Number.isFinite(rate) || rate < 0) {
                        out.innerHTML = `<div class="meta-box err" style="border-color:var(--danger);">कृपया वैध मुद्दल व व्याज दर टाका.</div>`;
                        waBtn?.classList.add("hidden");
                        return;
                    }
                    let days = 0;
                    let months = 1;
                    let desc = "";
                    let unit = "months";
                    if (previewMode === "dates") {
                        const diff = diffDaysStrict(card.querySelector("#ipStart")?.value || "", card.querySelector("#ipEnd")?.value || "");
                        if (!diff.valid) {
                            out.innerHTML = `<div class="meta-box err" style="border-color:var(--danger);">${esc(diff.error)}</div>`;
                            waBtn?.classList.add("hidden");
                            return;
                        }
                        days = diff.days;
                        months = Math.floor(days / 30);
                        desc = `${diff.start.iso} ते ${diff.end.iso} (${days} दिवस${diff.start.isLeap || diff.end.isLeap ? " • लीप वर्ष" : ""})`;
                    }
                    else {
                        const cnt = Math.max(1, Math.round(Number(card.querySelector("#ipCount")?.value || 1)));
                        unit = card.querySelector("#ipUnit")?.value || "months";
                        if (unit === "days") {
                            days = cnt;
                            months = Math.floor(cnt / 30);
                            desc = `${days} दिवस`;
                        }
                        else {
                            months = cnt;
                            days = cnt * 30;
                            desc = `${months} महिने`;
                        }
                    }
                    let intPaise = 0n;
                    let note = "";
                    const useDayCount = previewMode === "dates" || unit === "days";
                    if (method === "compound_monthly" && period === "monthly") {
                        const mCnt = useDayCount ? Math.floor(days / 30) : months;
                        const remDays = useDayCount ? (days % 30) : 0;
                        let cur = pPaise;
                        for (let i = 0; i < mCnt; i++)
                            cur += calcInterestPaise({ principalPaise: cur, rate, ratePeriod: "monthly", months: 1 });
                        if (remDays > 0) {
                            const remMonthInt = calcInterestPaise({ principalPaise: cur, rate, ratePeriod: "monthly", months: 1 });
                            cur += divRoundHalfUp(remMonthInt * BigInt(remDays), 30n);
                        }
                        intPaise = cur - pPaise;
                        note = `मासिक चक्रवाढ (${mCnt} महिने${remDays > 0 ? ` + ${remDays} दिवस` : ""})`;
                    }
                    else if (period === "monthly") {
                        if (useDayCount) {
                            const oneM = calcInterestPaise({ principalPaise: pPaise, rate, ratePeriod: "monthly", months: 1 });
                            intPaise = divRoundHalfUp(oneM * BigInt(days), 30n);
                            note = `मासिक ${rate}% प्रमाणशीर (${days} दिवस)`;
                        }
                        else {
                            intPaise = calcInterestPaise({ principalPaise: pPaise, rate, ratePeriod: "monthly", months });
                            note = `मासिक ${rate}% × ${months} महिने`;
                        }
                    }
                    else if (period === "daily") {
                        intPaise = calcInterestPaise({ principalPaise: pPaise, rate, ratePeriod: "daily", days });
                        note = `दैनिक ${rate}% × ${days} दिवस`;
                    }
                    else {
                        intPaise = calcInterestPaise({ principalPaise: pPaise, rate, ratePeriod: "yearly", days });
                        note = `वार्षिक ${rate}% (Actual/365) × ${days} दिवस`;
                    }
                    const totalP = pPaise + intPaise;
                    const perDayP = days > 0 ? divRoundHalfUp(intPaise, BigInt(days)) : 0n;
                    out.innerHTML = `
            <div class="meta-box" style="border-color:rgba(125,211,252,0.45);">
              <div class="row-between" style="padding:3px 0;"><span class="muted">कालावधी</span><strong>${esc(desc)}</strong></div>
              <div class="row-between" style="padding:3px 0;"><span class="muted">सूत्र</span><span style="font-size:0.74rem;">${esc(note)}</span></div>
              <div class="row-between" style="padding:3px 0;"><span class="muted">मुद्दल</span><strong class="gold-text">${formatPaiseInr(pPaise, true)}</strong></div>
              <div class="row-between" style="padding:3px 0;"><span class="muted">अचूक व्याज</span><strong style="color:var(--accent); font-size:1rem;">${formatPaiseInr(intPaise, true)}</strong></div>
              ${days > 0 ? `<div class="row-between" style="padding:3px 0;"><span class="muted">दररोज सरासरी</span><span>${formatPaiseInr(perDayP, true)} / दिवस</span></div>` : ""}
              <div class="row-between" style="padding-top:6px; margin-top:4px; border-top:1px dashed var(--border);">
                <strong>एकूण परतफेड</strong><strong class="ok" style="font-size:1.06rem;">${formatPaiseInr(totalP, true)}</strong>
              </div>
            </div>
          `;
                    const biz = String(getState().profile?.bizName || "व्याज हिशोब वही");
                    lastQuoteMsg = `*व्याज अंदाज कोटेशन — ${biz}*\nमुद्दल: ${formatPaiseInr(pPaise, true)}\nदर: ${rate}% (${period})\nकालावधी: ${desc}\nव्याज: *${formatPaiseInr(intPaise, true)}*\nएकूण परतफेड: *${formatPaiseInr(totalP, true)}*`;
                    waBtn?.classList.remove("hidden");
                };
                card.querySelector("#ipCalcBtn")?.addEventListener("click", runCalc);
                card.querySelector("#ipWaBtn")?.addEventListener("click", () => { if (lastQuoteMsg)
                    openWhatsApp("", lastQuoteMsg); });
                runCalc();
            }
        });
    };
    renderInner();
}
export function openEmiModal() {
    const html = `
    <div class="modal-head">
      <div><h3>${svgIcon("calculator", 16)} EMI कॅल्क्युलेटर</h3><div class="muted" style="font-size:0.7rem;">१ पैसा अचूकता • शेवटच्या हप्त्यापर्यंत अचूक वेळापत्रक</div></div>
      <button type="button" class="sm" id="emiCloseBtn">बंद</button>
    </div>
    <div class="grid-2" style="margin-bottom:9px;">
      <div class="field"><label>मुद्दल (₹)</label><input type="number" id="emiP" value="100000" min="1" /></div>
      <div class="field"><label>मासिक व्याज दर (%)</label><input type="number" id="emiR" value="2" step="0.05" min="0" /></div>
      <div class="field"><label>महिने</label><input type="number" id="emiM" value="12" min="1" max="360" /></div>
      <div class="field"><label>पद्धत</label><select id="emiT"><option value="reducing">Reducing Balance</option><option value="flat">Flat Interest</option></select></div>
    </div>
    <button type="button" class="primary sm btn-ic-row" style="width:100%; margin-bottom:10px;" id="emiCalcBtn">${svgIcon("zap", 13)} EMI मोजा</button>
    <div id="emiOutBox"></div>
  `;
    openModal("emiModal", html, {
        maxWidth: "580px",
        onAfterRender: (card) => {
            if (!card)
                return;
            card.querySelector("#emiCloseBtn")?.addEventListener("click", () => closeModal("emiModal"));
            const runEmi = () => {
                const res = calculateEmiBigInt({
                    principal: card.querySelector("#emiP")?.value || 0,
                    monthlyRate: Number(card.querySelector("#emiR")?.value || 0),
                    months: Number(card.querySelector("#emiM")?.value || 0),
                    type: (card.querySelector("#emiT")?.value || "reducing")
                });
                const box = card.querySelector("#emiOutBox");
                if (!box)
                    return;
                if (!res.valid) {
                    box.innerHTML = `<div class="meta-box err">${esc(res.error)}</div>`;
                    return;
                }
                const rows = res.schedule.slice(0, 36).map((r) => `
          <tr>
            <td>${r.month}</td>
            <td>${formatPaiseInr(r.emiPaise, true)}</td>
            <td>${formatPaiseInr(r.principalPaise, true)}</td>
            <td>${formatPaiseInr(r.interestPaise, true)}</td>
            <td>${formatPaiseInr(r.balancePaise, true)}</td>
          </tr>
        `).join("");
                box.innerHTML = `
          <div class="meta-box">
            <div class="grid-2" style="gap:6px; font-size:0.82rem;">
              <div>मासिक हप्ता: <strong class="ok">${formatPaiseInr(res.emiPaise, true)}</strong></div>
              <div>शेवटचा हप्ता: <strong>${formatPaiseInr(res.lastEmiPaise, true)}</strong></div>
              <div>एकूण व्याज: <strong class="gold-text">${formatPaiseInr(res.totalInterestPaise, true)}</strong></div>
              <div>एकूण परतफेड: <strong style="color:var(--accent);">${formatPaiseInr(res.totalPayablePaise, true)}</strong></div>
            </div>
            ${rows ? `
              <details style="margin-top:8px;">
                <summary style="cursor:pointer; font-size:0.75rem; color:var(--accent); font-weight:800;">हप्ता वेळापत्रक पहा (पहिले ${Math.min(36, res.schedule.length)} महिने)</summary>
                <div style="max-height:220px; overflow-y:auto;">
                  <table class="data-tbl"><thead><tr><th>म.</th><th>हप्ता</th><th>मुद्दल</th><th>व्याज</th><th>शिल्लक</th></tr></thead><tbody>${rows}</tbody></table>
                </div>
              </details>
            ` : ""}
          </div>
        `;
            };
            card.querySelector("#emiCalcBtn")?.addEventListener("click", runEmi);
            runEmi();
        }
    });
}
let cbMonth = getIstCurrentYm();
export function openCashbookModal() {
    const renderInner = () => {
        const st = getState();
        const hide = Boolean(st.ui?.hideAmounts);
        const entries = (st.cashbook || [])
            .filter((e) => (e.ym || String(e.date || "").slice(0, 7)) === cbMonth)
            .sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")) || Number(b.createdAt || 0) - Number(a.createdAt || 0));
        let inP = 0n;
        let outP = 0n;
        entries.forEach((e) => {
            if (e.type === "in")
                inP += toPaise(e.amount || 0);
            else
                outP += toPaise(e.amount || 0);
        });
        const netP = inP - outP;
        const listHtml = entries.length
            ? entries.map((e) => `
          <div class="meta-box row-between" style="margin-bottom:6px; border-left:3px solid ${e.type === "in" ? "var(--accent-2)" : "var(--danger)"};">
            <div>
              <strong>${esc(e.note)}</strong>
              <div class="muted" style="font-size:0.7rem;">${esc(fmtDateShort(e.date))} • ${esc(e.mode || "Cash")}</div>
            </div>
            <div class="row" style="gap:6px;">
              <strong class="${e.type === "in" ? "ok" : "err"}">${e.type === "in" ? "+" : "-"}${formatRupeesInr(e.amount, hide)}</strong>
              <button type="button" class="danger xs" data-cb-del="${esc(e.id)}" aria-label="डिलीट">${svgIcon("trash", 12)}</button>
            </div>
          </div>
        `).join("")
            : `<div class="muted" style="text-align:center; padding:16px;">${esc(fmtYmMr(cbMonth))} मध्ये कोणतीही कॅशबुक नोंद नाही.</div>`;
        openModal("cashbookModal", `
      <div class="modal-head">
        <h3>${svgIcon("book", 16)} रोजचा कॅशबुक</h3>
        <div class="row" style="gap:5px;">
          <button type="button" class="success xs btn-ic-row" id="cbCsvBtn">${svgIcon("spreadsheet", 12)} CSV</button>
          <button type="button" class="xs" id="cbCloseBtn">बंद</button>
        </div>
      </div>

      <div class="row-between" style="margin-bottom:8px;">
        <span class="muted">महिना निवडा:</span>
        <input type="month" id="cbMonthInp" value="${esc(cbMonth)}" />
      </div>

      <div class="grid-3" style="margin-bottom:9px;">
        <div class="meta-box" style="text-align:center;"><div class="muted" style="font-size:0.66rem;">एकूण जमा (In)</div><strong class="ok">${formatPaiseInr(inP, false, hide)}</strong></div>
        <div class="meta-box" style="text-align:center;"><div class="muted" style="font-size:0.66rem;">एकूण खर्च (Out)</div><strong class="err">${formatPaiseInr(outP, false, hide)}</strong></div>
        <div class="meta-box" style="text-align:center;"><div class="muted" style="font-size:0.66rem;">निव्वळ शिल्लक</div><strong style="color:var(--accent);">${formatPaiseInr(netP, false, hide)}</strong></div>
      </div>

      <div class="meta-box" style="margin-bottom:9px;">
        <div class="grid-2" style="gap:6px;">
          <div class="field"><label>तारीख</label><input type="date" id="cbDate" value="${getIstTodayIso()}" /></div>
          <div class="field"><label>प्रकार</label><select id="cbType"><option value="in">जमा (In)</option><option value="out">खर्च (Out)</option></select></div>
          <div class="field"><label>रक्कम (₹) *</label><input type="number" id="cbAmt" min="1" placeholder="रक्कम" /></div>
          <div class="field"><label>माध्यम</label><select id="cbMode"><option value="Cash">Cash</option><option value="UPI">UPI</option><option value="Bank">Bank</option></select></div>
        </div>
        <div class="field" style="margin-top:6px;"><label>तपशील / कारण *</label><input type="text" id="cbNote" placeholder="उदा. ऑफिस खर्च / रोख जमा" /></div>
        <button type="button" class="success sm" style="width:100%; margin-top:7px;" id="cbAddBtn">नोंद सेव्ह करा</button>
      </div>

      <div style="max-height:36vh; overflow-y:auto;">${listHtml}</div>
    `, {
            onAfterRender: (card) => {
                if (!card)
                    return;
                card.querySelector("#cbCloseBtn")?.addEventListener("click", () => closeModal("cashbookModal"));
                card.querySelector("#cbMonthInp")?.addEventListener("change", (ev) => {
                    cbMonth = ev.target.value || getIstCurrentYm();
                    renderInner();
                });
                card.querySelector("#cbAddBtn")?.addEventListener("click", async (ev) => {
                    const btn = ev.currentTarget;
                    if (btn?.disabled)
                        return;
                    const cur = getState();
                    if (!cur.user?.uid)
                        return;
                    if (btn)
                        btn.disabled = true;
                    try {
                        const result = await addCashbookEntry(cur.user.uid, {
                            date: card.querySelector("#cbDate")?.value || "",
                            type: card.querySelector("#cbType")?.value || "in",
                            amount: Number(card.querySelector("#cbAmt")?.value || 0),
                            mode: card.querySelector("#cbMode")?.value || "Cash",
                            note: card.querySelector("#cbNote")?.value || ""
                        });
                        showToast(result.status === "queued_offline" ? "ऑफलाइन रांगेत सेव्ह झाली." : "कॅशबुक नोंद सेव्ह झाली!", "ok");
                        renderInner();
                    }
                    catch (err) {
                        showToast(err?.message || "एरर आला", "err");
                    }
                    finally {
                        if (btn)
                            btn.disabled = false;
                    }
                });
                card.querySelectorAll("[data-cb-del]").forEach((el) => {
                    const btn = el;
                    btn.addEventListener("click", async () => {
                        if (btn.disabled)
                            return;
                        const uid = getState().user?.uid;
                        if (!uid)
                            return;
                        if (!await openConfirmDialog({ title: "कॅशबुक नोंद डिलीट करा", message: "ही नोंद डिलीट करायची का?", confirmText: "हो, डिलीट करा", danger: true }))
                            return;
                        btn.disabled = true;
                        try {
                            const r = await deleteCashbookEntry(uid, btn.getAttribute("data-cb-del") || "");
                            if (r.status === "queued_offline")
                                showToast("बदल ऑफलाइन रांगेत सेव्ह झाला.", "ok");
                        }
                        catch (err) {
                            btn.disabled = false;
                            showToast(err?.message || "एरर आला", "err");
                            return;
                        }
                        renderInner();
                    });
                });
                card.querySelector("#cbCsvBtn")?.addEventListener("click", () => {
                    if (!entries.length) {
                        showToast("या महिन्यात नोंद नाही.", "err");
                        return;
                    }
                    const rows = [["तारीख", "प्रकार", "माध्यम", "तपशील", "जमा", "खर्च"]];
                    entries.forEach((e) => rows.push([e.date, e.type === "in" ? "जमा" : "खर्च", e.mode, e.note, e.type === "in" ? e.amount : 0, e.type === "out" ? e.amount : 0]));
                    const safeCell = (c) => {
                        let s = String(c ?? "");
                        if (/^[\t\r ]*[=+\-@]/.test(s))
                            s = "'" + s;
                        return `"${s.replace(/"/g, '""')}"`;
                    };
                    const csv = "\uFEFF" + rows.map((r) => r.map(safeCell).join(",")).join("\n");
                    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8;" }));
                    const a = document.createElement("a");
                    a.href = url;
                    a.download = `vyaj-cashbook-${cbMonth}.csv`;
                    a.click();
                    setTimeout(() => URL.revokeObjectURL(url), 1000);
                });
            }
        });
    };
    renderInner();
}
async function copyTextSafe(text) {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
        try {
            await navigator.clipboard.writeText(text);
            return true;
        }
        catch { }
    }
    try {
        const ta = document.createElement("textarea");
        ta.value = text;
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        document.execCommand("copy");
        ta.remove();
        return true;
    }
    catch {
        return false;
    }
}
let guardianTab = "errors";
let tmSelectedDate = getIstTodayIso(-30);
let guardianRenderSeq = 0;
export function openSystemGuardianModal(onJumpBorrower, initialTab = null) {
    if (initialTab)
        guardianTab = initialTab;
    const renderInner = async () => {
        const seq = ++guardianRenderSeq;
        const st = getState();
        const uid = st.user?.uid;
        const crashLogs = getErrorLogs();
        let bodyHtml = "";
        if (guardianTab === "errors") {
            const scan = runFinancialErrorScan();
            const audit = runFinancialReconciliationAudit(st.activeYm);
            const scoreCol = scan.score >= 85 ? "var(--accent-2)" : scan.score >= 60 ? "var(--warn)" : "var(--danger)";
            const listHtml = scan.issues.length
                ? scan.issues.map((it) => {
                    const bCol = it.severity === "critical" ? "var(--danger)" : it.severity === "warning" ? "var(--warn)" : "var(--accent)";
                    return `
              <div class="meta-box" style="margin-bottom:6px; border-left:3px solid ${bCol};">
                <div class="row-between">
                  <strong style="font-size:0.82rem;">${esc(it.title)}</strong>
                  ${it.borrowerId ? `<button type="button" class="primary xs" data-gd-jump="${esc(it.borrowerId)}">पहा</button>` : ""}
                </div>
                <div class="muted" style="font-size:0.71rem; margin-top:2px;">${esc(it.detail)}</div>
              </div>
            `;
                }).join("")
                : `<div class="meta-box ok" style="text-align:center; padding:16px;">एकही आर्थिक त्रुटी किंवा Ledger Mismatch आढळला नाही.</div>`;
            bodyHtml = `
        <div class="meta-box row-between" style="margin-bottom:8px;">
          <div>
            <div class="muted" style="font-size:0.7rem;">System Integrity Score (${esc(fmtYmMr(scan.ym))})</div>
            <div style="font-size:1.3rem; font-weight:900; color:${scoreCol};">${scan.score} / 100</div>
          </div>
          <div style="text-align:right; font-size:0.71rem;">
            <div class="err">Critical: ${scan.criticalCount}</div>
            <div class="warn-text">Warning: ${scan.warningCount}</div>
            <div class="muted">₹0 व्याज खाती: ${audit.zeroInterestAccounts.length}</div>
          </div>
        </div>
        <button type="button" class="primary sm btn-ic-row" style="width:100%; margin-bottom:8px;" id="gdOpenAuditBtn">
          ${svgIcon("shieldCheck", 14)} स्वतंत्र आर्थिक पडताळणी व खाती ताळमेळ (${audit.activeCount} खाती)
        </button>
        <div style="max-height:42vh; overflow-y:auto;">${listHtml}</div>
      `;
        }
        else if (guardianTab === "timemachine") {
            const enabled = isFeatureEnabled("timeMachine");
            if (!enabled) {
                bodyHtml = `<div class="meta-box" style="text-align:center; padding:18px;"><strong>Financial Time Machine</strong> वापरण्यासाठी डॅशबोर्डवर वरून <strong>Enterprise 360</strong> मोड निवडा.</div>`;
            }
            else {
                const snap = inspectPortfolioAtDate(tmSelectedDate);
                bodyHtml = `
          <div class="row-between meta-box" style="margin-bottom:9px;">
            <span class="muted">कोणत्या जुन्या तारखेचा हिशोब पाहायचा?</span>
            <input type="date" id="tmDateInp" value="${esc(tmSelectedDate)}" />
          </div>
          ${!snap.valid ? `<div class="meta-box err">${esc(snap.error)}</div>` : `
            <div class="grid-2" style="margin-bottom:8px;">
              <div class="meta-box"><div class="muted" style="font-size:0.68rem;">त्या दिवशी सक्रिय खाती</div><strong class="purple-text">${snap.activeCount}</strong> (बंद: ${snap.closedCount})</div>
              <div class="meta-box"><div class="muted" style="font-size:0.68rem;">त्या दिवशी एकूण मुद्दल</div><strong class="gold-text">${formatRupeesInr(snap.totalPrincipal)}</strong></div>
              <div class="meta-box"><div class="muted" style="font-size:0.68rem;">त्या दिवसापर्यंत जमा व्याज</div><strong class="ok">${formatRupeesInr(snap.totalInterestCollectedTillDate)}</strong></div>
              <div class="meta-box"><div class="muted" style="font-size:0.68rem;">त्या दिवशी स्वतंत्र उधारी बाकी</div><strong class="purple-text">${formatRupeesInr(snap.udhaari.totalRemaining)}</strong></div>
            </div>
            <div style="max-height:36vh; overflow-y:auto;">
              ${(snap.accounts || []).map((a) => `
                <div class="meta-box row-between" style="margin-bottom:5px; font-size:0.76rem;">
                  <div><strong>${esc(a.name)}</strong>${a.wasClosed ? ` <span class="badge">बंद</span>` : ""}</div>
                  <div style="text-align:right;">मुद्दल: <strong class="gold-text">${formatRupeesInr(a.principal)}</strong> • जमा: <span class="ok">${formatRupeesInr(a.interestPaidTillDate)}</span></div>
                </div>
              `).join("") || `<div class="muted" style="text-align:center;">त्या तारखेला कोणतेही खाते नव्हते.</div>`}
            </div>
          `}
        `;
            }
        }
        else if (guardianTab === "compare") {
            const cmp = compareWithBaseline();
            bodyHtml = `
        <div class="row" style="margin-bottom:9px;">
          <button type="button" class="primary sm" style="flex:1;" id="vcCaptureBtn">आत्ताचा Baseline जतन करा</button>
        </div>
        ${!cmp.hasBaseline ? `<div class="meta-box muted" style="text-align:center; padding:16px;">${esc(cmp.message)}</div>` : `
          <div class="meta-box" style="margin-bottom:8px; border-color:${cmp.allMatched ? "var(--accent-2)" : "var(--warn)"};">
            <strong>${cmp.allMatched ? "सर्व आकडे १००% जुळले!" : "खालील आकड्यांत फरक आढळला:"}</strong>
            <div class="muted" style="font-size:0.69rem;">Baseline: ${esc(fmtDateShort(cmp.baselineSavedAt))} (${esc(fmtYmMr(cmp.ym))})</div>
          </div>
          <table class="data-tbl">
            <thead><tr><th>तपशील</th><th>आधी</th><th>आता</th><th>फरक</th></tr></thead>
            <tbody>
              ${(cmp.metrics || []).map((m) => `
                <tr>
                  <td>${esc(m.labelMr)}</td>
                  <td>${m.isMoney ? formatRupeesInr(m.before) : m.before}</td>
                  <td>${m.isMoney ? formatRupeesInr(m.after) : m.after}</td>
                  <td class="${m.matched ? "ok" : "err"}">${m.matched ? "0" : (m.delta > 0 ? "+" : "") + (m.isMoney ? formatRupeesInr(m.delta) : m.delta)}</td>
                </tr>
              `).join("")}
            </tbody>
          </table>
          ${(cmp.changedAccounts || []).length ? `
            <div style="margin-top:8px; max-height:24vh; overflow-y:auto;">
              ${(cmp.changedAccounts || []).map((c) => `<div class="meta-box" style="margin-bottom:5px; font-size:0.74rem;"><strong>${esc(c.name)}</strong>: ${esc(c.change)}</div>`).join("")}
            </div>
          ` : ""}
        `}
      `;
        }
        else if (guardianTab === "crashlogs") {
            const logItemsHtml = crashLogs.length
                ? crashLogs.map((l) => `
            <div class="meta-box" style="margin-bottom:6px; border-left:3px solid var(--danger);">
              <div class="row-between" style="gap:6px;">
                <strong style="font-size:0.76rem;">[${esc(l.source)}]${(l.count ?? 0) > 1 ? ` ×${l.count}` : ""}</strong>
                <span class="muted" style="font-size:0.66rem;">${esc(l.istTime)}</span>
              </div>
              <div style="font-size:0.74rem; margin-top:3px; word-break:break-word;">${esc(l.message)}</div>
              ${l.file ? `<div class="muted" style="font-size:0.66rem; margin-top:2px;">${esc(l.file)}${l.line ? ` : ओळ ${l.line}` : ""}</div>` : ""}
            </div>
          `).join("")
                : `<div class="meta-box ok" style="text-align:center; padding:18px;">आतापर्यंत एकही Runtime Error किंवा Crash नोंदवलेला नाही.</div>`;
            bodyHtml = `
        <div class="meta-box" style="margin-bottom:8px;">
          <div class="row-between" style="margin-bottom:7px;">
            <div>
              <strong>Runtime Error & Crash Monitor</strong>
              <div class="muted" style="font-size:0.69rem;">नोंदवलेले एरर्स: <strong>${crashLogs.length}</strong></div>
            </div>
            <span class="badge ${crashLogs.length ? "pending" : "paid"}">${crashLogs.length ? `${crashLogs.length} LOGS` : "CLEAN"}</span>
          </div>
          <div class="row" style="gap:5px; flex-wrap:wrap;">
            <button type="button" class="primary xs" style="flex:1;" id="gdCopyErrBtn">लॉग कॉपी</button>
            <button type="button" class="teal xs" style="flex:1;" id="gdCopyDiagBtn">📋 PII-Free Diag</button>
            <button type="button" class="success xs" style="flex:1;" id="gdAutoHealBtn">🛡️ Auto-Repair</button>
            <button type="button" class="danger xs" id="gdClearErrBtn" ${crashLogs.length ? "" : "disabled style='opacity:0.45;'"}>साफ करा</button>
            <button type="button" class="warn xs" style="flex:1;" id="gdSafeRecBtn">Safe Recovery</button>
          </div>
        </div>
        <div style="max-height:42vh; overflow-y:auto;">${logItemsHtml}</div>
      `;
        }
        else if (guardianTab === "sysinfo") {
            const perf = getPerfTelemetrySnapshot();
            const renderMs = performance.getEntriesByName("vyaj-list-render", "measure").at(-1)?.duration;
            const pendingTx = uid ? await getPendingTxList(uid) : [];
            const bkMeta = getLastBackupMeta();
            const localSnaps = getLocalSnapshots();
            let cacheList = [];
            let swState = "असमर्थित";
            let storageTxt = "माहिती उपलब्ध नाही";
            try {
                if ("caches" in window)
                    cacheList = await caches.keys();
            }
            catch { }
            try {
                if ("serviceWorker" in navigator) {
                    const reg = await navigator.serviceWorker.getRegistration();
                    swState = reg?.active ? "सक्रिय (Offline Ready)" : "नोंदणी प्रतीक्षेत";
                }
            }
            catch { }
            try {
                if (navigator.storage && typeof navigator.storage.estimate === "function") {
                    const est = await navigator.storage.estimate();
                    const usedMb = ((est.usage || 0) / (1024 * 1024)).toFixed(2);
                    const quotaMb = ((est.quota || 0) / (1024 * 1024)).toFixed(0);
                    storageTxt = `${usedMb} MB वापरलेले (एकूण क्षमता ~${quotaMb} MB)`;
                }
            }
            catch { }
            await initWasmEngine().catch(() => false);
            const healSnap = runSystemSelfHealPass();
            const modeName = getOperatingMode() === "enterprise360" ? "Enterprise 360" : getOperatingMode().toUpperCase();
            const activeBorrowers = (st.borrowers || []).filter((b) => b && !b.isDeleted).length;
            bodyHtml = `
        <div class="meta-box" style="margin-bottom:8px; border-left:3px solid var(--gold);">
          <div class="row-between" style="margin-bottom:5px;">
            <strong>Vyaj Infinity X — System Information</strong>
            <span class="badge gold">${esc(modeName)}</span>
          </div>
          <table class="data-tbl">
            <tbody>
              <tr><td><strong>आवृत्ती (Version)</strong></td><td>Enterprise 360 (TypeScript + Rust WASM)</td></tr>
              <tr><td><strong>गणित इंजिन</strong></td><td>${healSnap.wasmEngine.ready ? "⚡ Rust WASM i128 (Active)" : "BigInt TS Fallback"} • Circuit: ${esc(healSnap.wasmEngine.circuitState)}</td></tr>
              <tr><td>५० ms पेक्षा मोठी कामे</td><td>${perf.longTaskCount} · कमाल ${perf.maxTaskMs} ms</td></tr>
              <tr><td>वैशिष्ट्य · वापर</td><td>शेवटचा / कमाल वेळ</td></tr>
              ${featureTimings().map(t => `<tr><td>${esc(t.label)} × ${t.count}</td><td>${t.last} / ${t.max} ms</td></tr>`).join("")}
              <tr><td><strong>खाते यादी · शेवटचा render</strong></td><td>${renderMs === undefined ? "—" : renderMs.toFixed(1) + " ms"}</td></tr>
              <tr><td><strong>Web Worker</strong></td><td>${healSnap.workerEngine.active ? `🟢 Active (${esc(healSnap.workerEngine.engine)})` : healSnap.workerEngine.supported ? "🟡 Idle" : "TS Fallback"} • Circuit: ${esc(healSnap.workerEngine.circuitState)}</td></tr>
              <tr><td><strong>Self-Healing SLO (5m)</strong></td><td>${healSnap.slo.errorRatePct}% त्रुटी दर (${healSnap.slo.failedOps}/${healSnap.slo.totalOps}) • ${healSnap.slo.healthy ? "✅ Healthy" : "⚠️ Alert"}</td></tr>
              <tr><td><strong>वेळ मानक</strong></td><td>IST (Asia/Kolkata) • Strict Calendar Validator</td></tr>
              <tr><td><strong>डेटाबेस Schema</strong></td><td>v${CURRENT_SCHEMA_VERSION} (Atomic Transactions + Conflict Guard)</td></tr>
              <tr><td><strong>सुरक्षा स्तर</strong></td><td>SHA-256 PIN + WebAuthn Biometric + AES-256-GCM Vault</td></tr>
              <tr><td><strong>UPI QR इंजिन</strong></td><td>ISO-18004 100% Offline Vector SVG (Zero External API)</td></tr>
              <tr><td><strong>Service Worker</strong></td><td>${esc(swState)} (${cacheList.length} Cache)</td></tr>
              <tr><td><strong>स्टोरेज वापर</strong></td><td>${esc(storageTxt)}</td></tr>
              <tr><td><strong>सक्रिय डेटा नोंदी</strong></td><td>${activeBorrowers} खाती • ${(st.udhaari || []).length} उधारी • ${(st.cashbook || []).length} कॅशबुक</td></tr>
              <tr><td><strong>Offline Queue / Errors</strong></td><td>${pendingTx.length} प्रलंबित • ${crashLogs.length} Crash Logs • ${localSnaps.length} Snapshots</td></tr>
              <tr><td><strong>Self-Heal नोंदी</strong></td><td>${healSnap.recentHealActions.length} स्वयंचलित दुरुस्त्या • Repaired Keys: ${healSnap.localRepair.repairedKeys.length}</td></tr>
              <tr><td><strong>शेवटचा बॅकअप</strong></td><td>${bkMeta?.ts ? esc(new Date(bkMeta.ts).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })) : "अजून घेतलेला नाही"}</td></tr>
            </tbody>
          </table>
        </div>
        <div class="row" style="gap:6px;">
          <button type="button" class="primary sm" style="flex:1;" id="gdSysAuditBtn">आर्थिक पडताळणी</button>
          <button type="button" class="teal sm" style="flex:1;" id="gdAutoHealBtn">🛡️ Auto-Repair</button>
          <button type="button" class="warn sm" style="flex:1;" id="gdSafeRecBtn">Safe Recovery</button>
        </div>
      `;
        }
        else {
            const tests = runAllFinancialSelfTests();
            const pendingTx = uid ? await getPendingTxList(uid) : [];
            bodyHtml = `
        <div class="meta-box row-between" style="margin-bottom:8px; border-color:${tests.allPassed ? "var(--accent-2)" : "var(--danger)"};">
          <div>
            <strong>BigInt बँकिंग चाचण्या: ${tests.passed} / ${tests.total} पास</strong>
            <div class="muted" style="font-size:0.7rem;">IST दिनांक: ${esc(tests.istDate)} (${esc(tests.istYm)})</div>
          </div>
          <span class="badge ${tests.allPassed ? "paid" : "pending"}">${tests.allPassed ? "ALL PASS" : "CHECK"}</span>
        </div>
        <div style="max-height:24vh; overflow-y:auto; margin-bottom:9px;">
          ${tests.results.map((r) => `<div style="font-size:0.74rem; padding:3px 0; border-bottom:1px dashed var(--border);"><strong class="${r.ok ? "ok" : "err"}">${r.ok ? "PASS" : "FAIL"}</strong> — ${esc(r.name)}</div>`).join("")}
        </div>
        <div class="meta-box">
          <div class="row-between">
            <strong>Offline Encrypted Queue (${pendingTx.length} प्रलंबित)</strong>
            <button type="button" class="success xs" id="gdSyncQueueBtn" ${pendingTx.length ? "" : "disabled style='opacity:0.5;'"}>आत्ता Sync करा</button>
          </div>
          <div style="font-size:0.7rem; margin-top:6px;">
            ${pendingTx.length ? pendingTx.map((t) => `
              <div class="row-between" style="padding:4px 0; border-bottom:1px dashed var(--border); gap:6px;">
                <span class="muted" style="min-width:0; word-break:break-word;">• ${esc(t.action)} (${esc(t.txId)}) ${esc(t.lastError || "")}</span>
                <button type="button" class="danger xs" data-gd-discard="${esc(t.txId)}">काढा</button>
              </div>
            `).join("") : `<span class="muted">कोणताही ऑफलाइन व्यवहार प्रलंबित नाही.</span>`}
          </div>
        </div>
      `;
        }
        if (seq !== guardianRenderSeq)
            return;
        openModal("systemGuardianModal", `
      <div class="modal-head">
        <div><h3>${svgIcon("shield", 16)} System Guardian & Information</h3><div class="muted" style="font-size:0.7rem;">त्रुटी शोध, पडताळणी, Time Machine, चाचण्या व System Info</div></div>
        <button type="button" class="sm" id="gdCloseBtn">बंद</button>
      </div>
      <div class="grid-3" style="gap:5px; margin-bottom:9px;">
        <button type="button" class="seg-btn ${guardianTab === "errors" ? "is-active" : ""}" data-gdtab="errors">त्रुटी व Audit</button>
        <button type="button" class="seg-btn ${guardianTab === "timemachine" ? "is-active" : ""}" data-gdtab="timemachine">Time Machine</button>
        <button type="button" class="seg-btn ${guardianTab === "compare" ? "is-active" : ""}" data-gdtab="compare">तुलना</button>
        <button type="button" class="seg-btn ${guardianTab === "tests" ? "is-active" : ""}" data-gdtab="tests">Tests & Queue</button>
        <button type="button" class="seg-btn ${guardianTab === "crashlogs" ? "is-active" : ""}" data-gdtab="crashlogs">Crash (${crashLogs.length})</button>
        <button type="button" class="seg-btn ${guardianTab === "sysinfo" ? "is-active" : ""}" data-gdtab="sysinfo">System Info</button>
      </div>
      <div>${bodyHtml}</div>
    `, {
            onAfterRender: (card) => {
                if (!card)
                    return;
                card.querySelector("#gdCloseBtn")?.addEventListener("click", () => closeModal("systemGuardianModal"));
                card.querySelectorAll("[data-gdtab]").forEach((btn) => {
                    btn.addEventListener("click", () => {
                        guardianTab = btn.getAttribute("data-gdtab");
                        renderInner();
                    });
                });
                card.querySelector("#gdOpenAuditBtn")?.addEventListener("click", () => {
                    closeModal("systemGuardianModal");
                    openFinancialAuditModal({ onJumpBorrower });
                });
                card.querySelector("#gdSysAuditBtn")?.addEventListener("click", () => {
                    closeModal("systemGuardianModal");
                    openFinancialAuditModal({ onJumpBorrower });
                });
                card.querySelectorAll("[data-gd-jump]").forEach((btn) => {
                    btn.addEventListener("click", () => {
                        closeModal("systemGuardianModal");
                        onJumpBorrower?.(btn.getAttribute("data-gd-jump") || undefined);
                    });
                });
                card.querySelector("#tmDateInp")?.addEventListener("change", (ev) => {
                    const val = ev.target.value;
                    if (val) {
                        tmSelectedDate = val;
                        renderInner();
                    }
                });
                card.querySelector("#vcCaptureBtn")?.addEventListener("click", () => {
                    captureVersionBaseline("मॅन्युअल Snapshot");
                    showToast("Baseline Snapshot सेव्ह झाला!", "ok");
                    renderInner();
                });
                card.querySelector("#gdSyncQueueBtn")?.addEventListener("click", async (ev) => {
                    const btn = ev.currentTarget;
                    if (!uid || btn.disabled)
                        return;
                    btn.disabled = true;
                    try {
                        const res = await syncPendingQueue(uid);
                        showToast(`Sync पूर्ण: ${res.synced} यशस्वी, ${res.failed} अयशस्वी`, res.failed ? "err" : "ok");
                        renderInner();
                    }
                    catch (err) {
                        btn.disabled = false;
                        showToast(err?.message || "Sync एरर", "err");
                    }
                });
                card.querySelectorAll("[data-gd-discard]").forEach((el) => {
                    const btn = el;
                    btn.addEventListener("click", async () => {
                        const txId = btn.getAttribute("data-gd-discard");
                        if (!uid || !txId || btn.disabled)
                            return;
                        if (!await openConfirmDialog({
                            title: "प्रलंबित ऑफलाइन नोंद काढा",
                            message: `ही अडकलेली ऑफलाइन नोंद (${txId}) या डिव्हाइसवरून कायमची काढायची का?`,
                            confirmText: "हो, काढा",
                            danger: true
                        }))
                            return;
                        btn.disabled = true;
                        try {
                            await discardPendingTx(txId, uid);
                            showToast("ऑफलाइन नोंद काढली.", "ok");
                            renderInner();
                        }
                        catch (err) {
                            btn.disabled = false;
                            showToast(err?.message || "एरर", "err");
                        }
                    });
                });
                card.querySelector("#gdCopyErrBtn")?.addEventListener("click", async () => {
                    const ok = await copyTextSafe(buildErrorReportText());
                    showToast(ok ? "Error Report कॉपी झाला!" : "कॉपी करता आले नाही.", ok ? "ok" : "err");
                });
                card.querySelector("#gdCopyDiagBtn")?.addEventListener("click", async () => {
                    const ok = await copyTextSafe(buildSanitizedDiagnosticReport(buildErrorReportText()));
                    showToast(ok ? "PII-Free Self-Healing Diagnostic कॉपी झाले!" : "कॉपी करता आले नाही.", ok ? "ok" : "err");
                });
                card.querySelector("#gdAutoHealBtn")?.addEventListener("click", () => {
                    const snap = runSystemSelfHealPass();
                    showToast(`🛡️ Self-Heal पूर्ण: ${snap.localRepair.repairedKeys.length} दुरुस्त, SLO ${snap.slo.errorRatePct}% (${snap.wasmEngine.ready ? "Rust WASM" : "TS"})`, "ok", 3000);
                    renderInner();
                });
                card.querySelector("#gdClearErrBtn")?.addEventListener("click", async () => {
                    if (!await openConfirmDialog({ title: "Error Logs साफ करा", message: "सर्व नोंदवलेले Error Logs साफ करायचे का?", confirmText: "हो, साफ करा", danger: true }))
                        return;
                    clearErrorLogs();
                    showToast("Error Logs साफ झाले.", "ok");
                    renderInner();
                });
                card.querySelector("#gdSafeRecBtn")?.addEventListener("click", async () => {
                    if (!await openConfirmDialog({ title: "Safe Recovery", message: "Safe Recovery (तात्पुरता Cache Clean + Reload) चालवायचे का? तुमचा सर्व Firebase डेटा सुरक्षित राहील.", confirmText: "हो, चालवा" }))
                        return;
                    try {
                        if (typeof indexedDB !== "undefined") {
                            indexedDB.deleteDatabase("firestore/[DEFAULT]/hishob-4b548/main");
                        }
                    }
                    catch { }
                    await triggerSafeRecovery({ clearCache: true });
                });
            }
        });
    };
    renderInner();
}
export function openDailyClosingSummaryModal() {
    const st = getState();
    const todayIso = getIstTodayIso();
    const biz = String(st.profile?.bizName || "व्याज हिशोब वही").trim();
    const hide = Boolean(st.ui?.hideAmounts);
    let cashCollected = 0;
    let upiCollected = 0;
    let payCount = 0;
    let duePromises = 0;
    const activeBorrowers = (st.borrowers || []).filter((b) => b && !b.isDeleted);
    for (const b of activeBorrowers) {
        for (const p of (b.paymentHistory || [])) {
            if (!p || p.isReversed || p.isReversal)
                continue;
            const d = String(p.date || "").slice(0, 10);
            if (d !== todayIso)
                continue;
            const amt = Number(p.amount || 0);
            if (!Number.isFinite(amt) || amt <= 0)
                continue;
            payCount++;
            const mode = String(p.mode || p.paymentMode || "cash").toLowerCase();
            if (mode.includes("upi") || mode.includes("bank") || mode.includes("online") || mode.includes("gpay") || mode.includes("phonepe")) {
                upiCollected += amt;
            }
            else {
                cashCollected += amt;
            }
        }
        if (String(b.promiseDate || "").slice(0, 10) === todayIso)
            duePromises++;
    }
    let cbIn = 0;
    let cbOut = 0;
    for (const c of (st.cashbook || [])) {
        if (!c || String(c.date || "").slice(0, 10) !== todayIso)
            continue;
        const amt = Number(c.amount || 0);
        if (!Number.isFinite(amt) || amt <= 0)
            continue;
        if (c.type === "in")
            cbIn += amt;
        else if (c.type === "out")
            cbOut += amt;
    }
    const totalCollected = cashCollected + upiCollected;
    const msgLines = [
        "📊 *" + biz + " — दिवसअखेर सारांश*",
        "📅 तारीख: " + fmtDateShort(todayIso),
        "━━━━━━━━━━━━━━",
        "💰 आजची व्याज वसुली: *" + formatRupeesInr(totalCollected) + "* (" + payCount + " पावत्या)",
        "   • रोख (Cash): " + formatRupeesInr(cashCollected),
        "   • UPI / Bank: " + formatRupeesInr(upiCollected),
        "📒 कॅशबुक आवक: " + formatRupeesInr(cbIn) + " | जावक: " + formatRupeesInr(cbOut),
        "⏰ आजचे वायदे: " + duePromises + " ग्राहक",
        "👥 एकूण सक्रिय खाती: " + activeBorrowers.length
    ];
    const waText = msgLines.join("\n");
    const selfWa = String(st.profile?.selfWaNumber || "").trim();
    openModal("dailySummaryModal", `
    <div class="modal-head">
      <h3>${svgIcon("whatsapp", 16)} आजचा दिवसअखेर सारांश (WhatsApp)</h3>
      <button type="button" id="dsCloseBtn" class="sm">✕ बंद</button>
    </div>
    <div class="grid-2" style="margin-bottom:8px;">
      <div class="meta-box"><div class="muted">आजची एकूण वसुली (${payCount})</div><div style="font-size:1.05rem;font-weight:900;" class="ok">${formatRupeesInr(totalCollected, hide)}</div></div>
      <div class="meta-box"><div class="muted">रोख / UPI</div><div style="font-size:.82rem;font-weight:800;">रोख: ${formatRupeesInr(cashCollected, hide)}<br/>UPI: ${formatRupeesInr(upiCollected, hide)}</div></div>
      <div class="meta-box"><div class="muted">कॅशबुक आवक / जावक</div><div style="font-size:.82rem;font-weight:800;">+${formatRupeesInr(cbIn, hide)} / -${formatRupeesInr(cbOut, hide)}</div></div>
      <div class="meta-box"><div class="muted">आजचे वायदे / खाती</div><div style="font-size:.9rem;font-weight:900;">${duePromises} वायदे • ${activeBorrowers.length} खाती</div></div>
    </div>
    <pre class="meta-box" style="white-space:pre-wrap;font-family:inherit;font-size:.78rem;margin:0 0 10px;">${esc(waText)}</pre>
    <div class="row">
      <button type="button" id="dsSendWaBtn" class="success" style="flex:1;">${svgIcon("whatsapp", 14)} WhatsApp वर पाठवा</button>
      <button type="button" id="dsCopyBtn" class="primary">कॉपी करा</button>
    </div>
  `, {
        maxWidth: "520px",
        onAfterRender: (card) => {
            if (!card)
                return;
            card.querySelector("#dsCloseBtn")?.addEventListener("click", () => closeModal("dailySummaryModal"));
            card.querySelector("#dsSendWaBtn")?.addEventListener("click", () => {
                openWhatsApp(selfWa, waText);
            });
            card.querySelector("#dsCopyBtn")?.addEventListener("click", async () => {
                try {
                    await navigator.clipboard.writeText(waText);
                    showToast("सारांश कॉपी झाला!", "ok", 1800);
                }
                catch {
                    showToast("कॉपी करता आले नाही.", "err", 1800);
                }
            });
        }
    });
}
export function openOfflineQueueModal() {
    const uid = getState().user?.uid;
    if (!uid) {
        showToast("आधी लॉगिन करा.", "err");
        return;
    }
    const renderInner = async () => {
        const items = await getPendingTxList(uid).catch(() => []);
        const listHtml = items.length
            ? items.map((it) => `
          <div class="meta-box row-between" style="margin-bottom:6px;">
            <div style="min-width:0;">
              <div style="font-weight:800;font-size:.82rem;">${esc(it.action || "Pending Tx")}</div>
              <div class="muted" style="font-size:.7rem;">ID: ${esc(String(it.txId || "").slice(0, 14))} • ${esc(it.createdAt ? new Date(it.createdAt).toLocaleString("en-IN") : "")}</div>
              ${it.lastError ? `<div class="err" style="font-size:.69rem;">${esc(it.lastError)}</div>` : ""}
            </div>
            <button type="button" class="danger xs" data-oq-discard="${esc(it.txId)}">काढा</button>
          </div>
        `).join("")
            : `<div class="meta-box" style="text-align:center;padding:16px;"><div class="ok" style="font-weight:800;">✅ कोणतीही ऑफलाइन नोंद प्रलंबित नाही!</div><div class="muted" style="margin-top:4px;">सर्व नोंदी क्लाउडवर सुरक्षित Sync झाल्या आहेत.</div></div>`;
        openModal("offlineQueueModal", `
      <div class="modal-head">
        <h3>${svgIcon("cloud", 16)} Offline Sync Queue (${items.length})</h3>
        <button type="button" id="oqCloseBtn" class="sm">✕ बंद</button>
      </div>
      <div class="row-between" style="margin-bottom:8px;">
        <span class="badge ${navigator.onLine ? "paid" : "pending"}">${navigator.onLine ? "● Online" : "● Offline"}</span>
        <button type="button" id="oqSyncBtn" class="success sm" ${!items.length || !navigator.onLine ? "disabled" : ""}>आत्ता Sync करा (Retry)</button>
      </div>
      ${listHtml}
    `, {
            maxWidth: "520px",
            onAfterRender: (card) => {
                if (!card)
                    return;
                card.querySelector("#oqCloseBtn")?.addEventListener("click", () => closeModal("offlineQueueModal"));
                card.querySelector("#oqSyncBtn")?.addEventListener("click", async () => {
                    showToast("ऑफलाइन नोंदी Sync होत आहेत...", "info", 1500);
                    const res = await syncPendingQueue(uid);
                    showToast(`Sync पूर्ण: ${res.synced} यशस्वी, ${res.failed} प्रलंबित.`, res.failed ? "err" : "ok", 2600);
                    void renderInner();
                });
                card.querySelectorAll("[data-oq-discard]").forEach((btn) => {
                    btn.addEventListener("click", async () => {
                        const txId = btn.getAttribute("data-oq-discard") || "";
                        if (!txId)
                            return;
                        const ok = await openConfirmDialog({
                            title: "ऑफलाइन नोंद काढायची का?",
                            message: "ही प्रलंबित नोंद कायमची रद्द होईल. खात्री आहे का?",
                            confirmText: "हो, काढा",
                            danger: true
                        });
                        if (!ok)
                            return;
                        await discardPendingTx(txId, uid);
                        showToast("नोंद रांगेतून काढली.", "ok", 1800);
                        void renderInner();
                    });
                });
            }
        });
    };
    void renderInner();
}
export function openProInsightsHubModal() {
    let activeTab = "calendar";
    let waFilter = "today";
    const sentIds = new Set();
    const render = () => {
        const st = getState();
        const report = getUnifiedMonthReport();
        const hide = Boolean(st.ui?.hideAmounts);
        const todayDay = getIstParts().day;
        const biz = String(st.profile?.bizName || "व्याज हिशोब वही").trim();
        const upi = String(st.profile?.upiId || "").trim();
        const activeRows = (report.rows || []).filter(({ ledger }) => !ledger.isClosed && !(ledger.principalPaise <= 0n && ledger.totalPayablePaise <= 0n));
        let bodyHtml = "";
        if (activeTab === "calendar") {
            const byDay = new Map();
            const noDay = [];
            for (const row of activeRows) {
                const d = Number(row.b.interestDay || 0);
                if (d >= 1 && d <= 31) {
                    const arr = byDay.get(d) || [];
                    arr.push(row);
                    byDay.set(d, arr);
                }
                else {
                    noDay.push(row);
                }
            }
            const sortedDays = [...byDay.keys()].sort((a, b) => (a === todayDay ? -1 : b === todayDay ? 1 : a - b));
            const dayCards = sortedDays.map((day) => {
                const list = byDay.get(day) || [];
                const expected = list.reduce((sum, r) => sum + Number(r.ledger.monthlyInterest || 0), 0);
                const pendingRows = list.filter((r) => r.ledger.totalPayable > 0);
                const pendingSum = pendingRows.reduce((sum, r) => sum + Number(r.ledger.totalPayable || 0), 0);
                const isToday = day === todayDay;
                const rowsList = list.map((r) => {
                    const bId = String(r.b.id || "");
                    const mob = cleanMobile(r.b.mobile);
                    const paid = r.ledger.totalPayable <= 0;
                    return `<div class="row" style="justify-content:space-between; padding:5px 0; border-top:1px dashed var(--border); font-size:0.78rem;">
            <div><strong>${esc(r.b.name || "ग्राहक")}</strong> <span class="muted">(${paid ? "✅ जमा" : "बाकी " + formatRupeesInr(r.ledger.totalPayable, hide)})</span></div>
            ${!paid && mob.length >= 10 ? `<button type="button" class="success xs" data-hub-wa="${esc(bId)}">💬 WA</button>` : ""}
          </div>`;
                }).join("");
                return `
          <details ${isToday ? "open" : ""} style="border:1px solid ${isToday ? "var(--accent)" : "var(--border)"}; border-radius:10px; padding:8px 10px; margin-bottom:8px; background:var(--card);">
            <summary style="cursor:pointer; display:flex; justify-content:space-between; align-items:center; font-weight:700; font-size:0.84rem;">
              <span>${isToday ? "🔴 आजची तारीख" : "📅 तारीख"} ${day} (${list.length} ग्राहक)</span>
              <span>अपेक्षित: ${formatRupeesInr(expected, hide)} • बाकी: <strong style="color:${pendingSum > 0 ? "var(--err)" : "var(--ok)"};">${formatRupeesInr(pendingSum, hide)}</strong></span>
            </summary>
            <div style="margin-top:6px;">${rowsList}</div>
          </details>
        `;
            }).join("");
            bodyHtml = `
        <div class="muted" style="font-size:0.76rem; margin-bottom:8px;">${esc(fmtYmMr(report.ym))} — १ ते ३१ व्याज तारखेनुसार अपेक्षित व बाकी वसुली (${activeRows.length} सक्रिय खाती${noDay.length ? ` • ${noDay.length} तारखेशिवाय` : ""})</div>
        ${dayCards || '<div class="muted" style="text-align:center; padding:18px;">कोणत्याही सक्रिय खात्यावर व्याज तारीख नोंदवलेली नाही.</div>'}
      `;
        }
        else if (activeTab === "guarantor") {
            const gMap = new Map();
            for (const row of activeRows) {
                const raw = String(row.b.guarantor || "").trim();
                if (!raw)
                    continue;
                const key = raw.toLowerCase().replace(/\s+/g, " ");
                const cur = gMap.get(key) || { label: raw, rows: [], principal: 0, pending: 0, overdueCount: 0 };
                cur.rows.push(row);
                cur.principal += Number(row.ledger.principal || 0);
                cur.pending += Number(row.ledger.totalPayable || 0);
                if (row.ledger.pastDue > 0)
                    cur.overdueCount++;
                gMap.set(key, cur);
            }
            const list = [...gMap.values()].sort((a, b) => b.principal - a.principal);
            const cards = list.map((g) => {
                const highRisk = g.rows.length >= 2 || g.overdueCount > 0;
                const members = g.rows.map((r) => `<div style="font-size:0.76rem; padding:3px 0; border-top:1px dashed var(--border); display:flex; justify-content:space-between;"><span>${esc(r.b.name || "ग्राहक")} (मुद्दल ${formatRupeesInr(r.ledger.principal, hide)})</span><span class="${r.ledger.totalPayable > 0 ? "err" : "ok-text"}">${r.ledger.totalPayable > 0 ? "बाकी " + formatRupeesInr(r.ledger.totalPayable, hide) : "✅ जमा"}</span></div>`).join("");
                return `
          <div style="border:1px solid ${highRisk ? "var(--warn)" : "var(--border)"}; border-radius:10px; padding:10px; margin-bottom:8px; background:var(--card);">
            <div class="row" style="justify-content:space-between; align-items:center; margin-bottom:4px;">
              <strong>🤝 ${esc(g.label)}</strong>
              <span class="badge ${highRisk ? "pending" : "paid"}">${g.rows.length} खाती ${g.overdueCount ? `• ${g.overdueCount} थकीत` : ""}</span>
            </div>
            <div class="muted" style="font-size:0.78rem; margin-bottom:6px;">एकूण जबाबदारी (मुद्दल): <strong>${formatRupeesInr(g.principal, hide)}</strong> • थकीत व्याज: <strong>${formatRupeesInr(g.pending, hide)}</strong></div>
            ${members}
          </div>
        `;
            }).join("");
            bodyHtml = `
        <div class="muted" style="font-size:0.76rem; margin-bottom:8px;">एकाच जामीनदारावर असलेली एकूण मुद्दल व थकीत जोखीम (${list.length} जामीनदार)</div>
        ${cards || '<div class="muted" style="text-align:center; padding:18px;">कोणत्याही सक्रिय खात्यात जामीनदार नोंदवलेला नाही.</div>'}
      `;
        }
        else {
            const waList = activeRows.filter(({ b, ledger }) => {
                if (ledger.totalPayable <= 0 || cleanMobile(b.mobile).length < 10)
                    return false;
                if (waFilter === "today")
                    return Number(b.interestDay || 0) === todayDay;
                if (waFilter === "overdue3")
                    return ledger.pastPendingMonths.filter((x) => x.remaining > 0).length >= 3;
                return true;
            });
            const itemsHtml = waList.map(({ b, ledger }) => {
                const bId = String(b.id || "");
                const pastCnt = ledger.pastPendingMonths.filter((x) => x.remaining > 0).length;
                const sent = sentIds.has(bId);
                return `
          <div class="row" style="justify-content:space-between; align-items:center; padding:8px; border:1px solid var(--border); border-radius:9px; margin-bottom:6px; background:var(--card);">
            <div>
              <div style="font-weight:700; font-size:0.84rem;">${esc(b.name || "ग्राहक")} ${sent ? '<span class="badge paid">✓ पाठवले</span>' : ""}</div>
              <div class="muted" style="font-size:0.74rem;">बाकी: <strong>${formatRupeesInr(ledger.totalPayable, hide)}</strong> • तारीख: ${b.interestDay || "-"}${pastCnt ? ` • ${pastCnt} महिने थकीत` : ""}</div>
            </div>
            <button type="button" class="success sm" data-hub-wa="${esc(bId)}">💬 पाठवा</button>
          </div>
        `;
            }).join("");
            bodyHtml = `
        <div class="row" style="gap:6px; flex-wrap:wrap; margin-bottom:10px;">
          <button type="button" class="sm ${waFilter === "today" ? "primary" : ""}" data-wa-f="today">🔔 आजची तारीख (${todayDay})</button>
          <button type="button" class="sm ${waFilter === "overdue3" ? "primary" : ""}" data-wa-f="overdue3">🔴 ३+ महिने थकीत</button>
          <button type="button" class="sm ${waFilter === "allPending" ? "primary" : ""}" data-wa-f="allPending">📋 सर्व थकीत</button>
        </div>
        <div class="muted" style="font-size:0.75rem; margin-bottom:8px;">निवडक यादी: <strong>${waList.length}</strong> ग्राहक (मोबाईल नंबर असलेले)</div>
        ${itemsHtml || '<div class="muted" style="text-align:center; padding:18px;">या फिल्टरमध्ये सध्या कोणीही थकीत ग्राहक नाही.</div>'}
      `;
        }
        const html = `
      <div class="modal-head">
        <h3>📅 वसुली कॅलेंडर, जामीनदार व WA बॅच</h3>
        <button type="button" class="sm" id="proHubCloseBtn">✕ बंद</button>
      </div>
      <div class="row" style="gap:6px; flex-wrap:wrap; margin-bottom:10px;">
        <button type="button" class="sm ${activeTab === "calendar" ? "primary" : ""}" data-hub-tab="calendar">📅 वसुली कॅलेंडर</button>
        <button type="button" class="sm ${activeTab === "guarantor" ? "primary" : ""}" data-hub-tab="guarantor">🤝 जामीनदार जोखीम</button>
        <button type="button" class="sm ${activeTab === "waBatch" ? "primary" : ""}" data-hub-tab="waBatch">💬 स्मार्ट WA बॅच</button>
      </div>
      <div style="max-height:66vh; overflow:auto;">${bodyHtml}</div>
    `;
        openModal("proInsightsHubModal", html, {
            onAfterRender: (card) => {
                if (!card)
                    return;
                card.querySelector("#proHubCloseBtn")?.addEventListener("click", () => closeModal("proInsightsHubModal"));
                card.querySelectorAll("[data-hub-tab]").forEach((btn) => {
                    btn.addEventListener("click", () => {
                        activeTab = btn.getAttribute("data-hub-tab") || "calendar";
                        render();
                    });
                });
                card.querySelectorAll("[data-wa-f]").forEach((btn) => {
                    btn.addEventListener("click", () => {
                        waFilter = btn.getAttribute("data-wa-f") || "today";
                        render();
                    });
                });
                card.querySelectorAll("[data-hub-wa]").forEach((btn) => {
                    btn.addEventListener("click", () => {
                        const id = btn.getAttribute("data-hub-wa") || "";
                        const row = activeRows.find((r) => String(r.b.id || "") === id);
                        if (!row)
                            return;
                        const msg = [
                            `नमस्कार *${row.b.name}*,\nआपले ${fmtYmMr(report.ym)} पर्यंतचे एकूण व्याज/बाकी रक्कम *₹${row.ledger.totalPayable.toLocaleString("en-IN")}* देय आहे.`,
                            upi ? `UPI ID: ${upi}` : "",
                            `कृपया वेळेवर जमा करावे. धन्यवाद!\n— *${biz}*`
                        ].filter(Boolean).join("\n");
                        openWhatsApp(row.b.mobile || "", msg);
                        sentIds.add(id);
                        render();
                    });
                });
            }
        });
    };
    render();
}
