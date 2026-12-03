// व्याज Infinity X - 4-Tab Fintech ग्राहक कार्ड, Smart Diff + Typing Protection, BigInt पेमेंट, V16 बँकिंग कंट्रोल्स, Customer Risk बॅज, 1-Click Rate Sync, Offline UPI QR, Passbook व स्मार्ट वायदा Modal (src/features/borrowers.js)

import { getState, updateFilters, getUnifiedMonthReport } from "../core/store.js";
import { isFeatureEnabled } from "../core/feature-flags.js";
import {
  formatRupeesInr, formatPaiseInr, fmtYmMr, fmtYmShortMr, getIstTodayIso, getIstCurrentYm,
  getIstParts, parseStrictDate, nextYm, prevYm, MONTHS_MR, evaluateCompound, toPaise, paiseToRupees,
  computeBorrowerLedger, calcInterestPaise, daysInMonth
} from "../core/ledger-v16.js";
import {
  addBorrower, updateBorrower, syncInterestToCurrentRate, softDeleteBorrower, closeAccount, reopenAccount,
  collectMonthlyPayment, resetMonthPayment, payPastDueAmount, saveManualPastDue, deleteManualPastDue,
  addExtraPrincipal, reducePrincipal, saveHistoricalTerms, toggleOptInCompound, runOptInCompound,
  creditAdvanceWallet, applyAdvanceWalletToMonth, saveUnifiedPromises,
  listBorrowerDocuments, addBorrowerDocument, deleteBorrowerDocument
} from "../data/borrowers-repo.js";
import { maybeAutoPostCashbook } from "../data/cashbook-repo.js";
import { computeCustomerRisk } from "./analytics-pro.js";
import { openForeclosureModal } from "./foreclosure.js";
import { buildSafeUpiUri, generateQrSvgDataUrl } from "../ui/qr-offline.js";
import {
  esc, isSafeImageDataUrl, cleanMobile, fmtDateShort, matchesSmartSearch, showToast,
  triggerCall, openWhatsApp, openModal, closeModal, openConfirmDialog, openPromptDialog, printPureWhiteA4
} from "../ui/dom-utils.js";

let openCardId = null;
const activeTabByCard = new Map(); // borrowerId -> ledger | loan | contact | tools
const busyPayIds = new Set();      // Double-Tap Payment Guard
const busyActionKeys = new Set();  // Double-Tap Action Guard

// Smart Diff व Typing Protection स्टेट (बॅकग्राउंड Sync मुळे टाइपिंग पुसले जाऊ नये म्हणून)
let lastBorrowersSig = "";
let lastBorrowersScopeSig = "";
let pendingDeferredRender = false;
let deferredFlushTimer = null;

function isUserEditingInList(listEl) {
  const active = document.activeElement;
  if (!active || !listEl || !listEl.contains(active)) return false;
  const tag = String(active.tagName || "").toUpperCase();
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
}

function jobLabelMr(jobType) {
  if (jobType === "govt") return "सरकारी";
  if (jobType === "private") return "खाजगी";
  if (jobType === "business") return "व्यवसाय";
  return "";
}

// सध्याच्या मुद्दल व % दराप्रमाणे चालू महिन्याचे अपेक्षित व्याज (BigInt पैसे) काढा
function calcExpectedRateInterestPaise(b, ledger, activeYm) {
  const [yStr, mStr] = String(activeYm || getIstCurrentYm()).split("-");
  const mDays = daysInMonth(parseInt(yStr, 10) || getIstParts().year, parseInt(mStr, 10) || getIstParts().month);
  const baseP = ledger.interestType === "flat" ? ledger.openingPrincipalPaise : ledger.principalPaise;
  return calcInterestPaise({
    principalPaise: baseP,
    rate: Number(ledger.effectiveRate ?? b.rate ?? 0),
    ratePeriod: ledger.ratePeriod || b.ratePeriod || "monthly",
    days: mDays,
    months: 1
  });
}

// दिलेल्या तारखेत दिवस मागे किंवा पुढे करा (Timezone शिवाय अचूक गणना)
function pmShiftIsoDate(iso, deltaDays) {
  const p = parseStrictDate(iso);
  if (!p.valid) return getIstTodayIso(0);
  const d = new Date(p.utcMs + deltaDays * 86400000);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function getUnifiedPromises(b) {
  const list = Array.isArray(b.promiseList)
    ? b.promiseList
        .filter((p) => p && /^\d{4}-\d{2}-\d{2}$/.test(String(p.date || "")))
        .map((p, i) => ({
          id: p.id || `pr_${i}_${p.date}`,
          date: String(p.date),
          amount: Number(p.amount || 0),
          note: String(p.note || "").trim(),
          status: p.status === "done" ? "done" : "pending"
        }))
    : [];
  const existing = new Set(list.map((p) => p.date));
  [b.promiseDate1, b.promiseDate2, b.promiseDate3].forEach((d, idx) => {
    const s = String(d || "").trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(s) && !existing.has(s)) {
      existing.add(s);
      list.push({ id: `leg_${idx + 1}_${s}`, date: s, amount: 0, note: "", status: "pending" });
    }
  });

  // स्मार्ट क्रमवारी: आधी येणाऱ्या तारखा (जवळची आधी), मग 'मुदत संपली' (नवीन आधी), शेवटी 'पूर्ण'
  const todayIso = getIstTodayIso(0);
  const upcoming = list.filter((p) => p.status !== "done" && p.date >= todayIso).sort((a, c) => a.date.localeCompare(c.date));
  const expired = list.filter((p) => p.status !== "done" && p.date < todayIso).sort((a, c) => c.date.localeCompare(a.date));
  const done = list.filter((p) => p.status === "done").sort((a, c) => c.date.localeCompare(a.date));
  return [...upcoming, ...expired, ...done];
}

// कार्डवर दाखवण्यासाठी योग्य वायदा निवडा (पुढची तारीख असल्यास तिला प्राधान्य, नसल्यासच थकीत)
function pickCardPromise(promises) {
  const todayIso = getIstTodayIso(0);
  const tmrIso = getIstTodayIso(1);
  const pending = (promises || []).filter((p) => p.status !== "done");
  if (!pending.length) return null;

  const upcoming = pending.filter((p) => p.date >= todayIso).sort((a, c) => a.date.localeCompare(c.date));
  if (upcoming.length) {
    const hit = upcoming[0];
    return {
      ...hit,
      isToday: hit.date === todayIso,
      isTomorrow: hit.date === tmrIso,
      isOverdue: false
    };
  }

  const expired = pending.filter((p) => p.date < todayIso).sort((a, c) => c.date.localeCompare(a.date));
  return {
    ...expired[0],
    isToday: false,
    isTomorrow: false,
    isOverdue: true
  };
}

// प्रत्येक वायदा नोंदीसाठी स्पष्ट स्थिती बॅज (आज / उद्या / पुढचा वायदा / मुदत संपली / पूर्ण)
function getPromiseBadgeMeta(p) {
  const todayIso = getIstTodayIso(0);
  const tmrIso = getIstTodayIso(1);
  if (p.status === "done") return { text: "✓ पूर्ण", cls: "paid" };
  if (p.date === todayIso) return { text: "🔴 आज", cls: "pending" };
  if (p.date === tmrIso) return { text: "🟠 उद्या", cls: "partial" };
  if (p.date > tmrIso) return { text: "📅 पुढचा वायदा", cls: "" };
  return { text: "⚠️ मुदत संपली", cls: "pending" };
}

// =========================================================================
// १. ग्राहक यादी + सर्च + फिल्टर पिल्स रेंडर (Smart Diff + Typing Protection)
// =========================================================================
export function renderBorrowersSection(containerEl, forceRender = false) {
  if (!containerEl) return;
  const st = getState();
  const report = getUnifiedMonthReport();
  const hide = st.ui.hideAmounts;
  const f = st.filters;

  // सर्च बार व फिल्टर शेल एकदाच तयार करा (टाइप करताना फोकस तुटू नये म्हणून)
  if (!containerEl.querySelector("#bFilterShell")) {
    containerEl.innerHTML = `
      <div id="bFilterShell">
        <input type="text" id="vyajSearchInput" class="search-input" placeholder="🔍 नाव (मराठी/इंग्रजी), मोबाईल किंवा जामीनदार शोधा..." value="${esc(f.search)}" />
        <div class="pill-strip" id="vyajFilterPills">
          <button type="button" class="pill-btn" data-f-status="all">सर्व खाती</button>
          <button type="button" class="pill-btn" data-f-job="govt">Govt</button>
          <button type="button" class="pill-btn" data-f-job="private">Pvt</button>
          <button type="button" class="pill-btn" data-f-status="paid">पूर्ण जमा</button>
          <button type="button" class="pill-btn" data-f-status="partial">अर्धवट</button>
          <button type="button" class="pill-btn" data-f-status="pending">बाकी</button>
          <button type="button" class="pill-btn" data-f-acc="closed">Closed</button>
        </div>
      </div>
      <div id="vyajBorrowersList"></div>
    `;

    containerEl.querySelector("#vyajSearchInput")?.addEventListener("input", (ev) => {
      openCardId = null;
      updateFilters({ search: ev.target.value });
    });

    containerEl.querySelector("#vyajFilterPills")?.addEventListener("click", (ev) => {
      const btn = ev.target.closest("button");
      if (!btn) return;
      openCardId = null;
      const curF = getState().filters;
      if (btn.hasAttribute("data-f-status")) {
        updateFilters({ status: btn.getAttribute("data-f-status"), account: "active" });
      } else if (btn.hasAttribute("data-f-job")) {
        const j = btn.getAttribute("data-f-job");
        updateFilters({ job: curF.job === j ? "all" : j });
      } else if (btn.hasAttribute("data-f-acc")) {
        updateFilters({ account: curF.account === "closed" ? "active" : "closed", status: "all" });
      }
    });

    // युजरने टाइपिंग पूर्ण करून रकान्याबाहेर टॅप करताच प्रलंबित अपडेट शांतपणे लागू करा
    const createdListEl = containerEl.querySelector("#vyajBorrowersList");
    createdListEl?.addEventListener("focusout", () => {
      if (!pendingDeferredRender) return;
      if (deferredFlushTimer) clearTimeout(deferredFlushTimer);
      deferredFlushTimer = setTimeout(() => {
        if (!pendingDeferredRender) return;
        const liveList = containerEl.querySelector("#vyajBorrowersList");
        if (liveList && !isUserEditingInList(liveList)) {
          pendingDeferredRender = false;
          renderBorrowersSection(containerEl, true);
        }
      }, 320);
    });
  }

  // जर फिल्टर प्रोग्रॅमद्वारे बदलला (उदा. Jump to Card), तर सर्च इनपुटची किंमत सिंक ठेवा
  const searchInp = containerEl.querySelector("#vyajSearchInput");
  if (searchInp && document.activeElement !== searchInp && searchInp.value !== f.search) {
    searchInp.value = f.search;
  }

  // सक्रिय फिल्टर पिल्स हायलाईट करा
  containerEl.querySelectorAll("[data-f-status]").forEach((b) => {
    b.classList.toggle("active", f.account === "active" && f.status === b.getAttribute("data-f-status"));
  });
  containerEl.querySelectorAll("[data-f-job]").forEach((b) => {
    b.classList.toggle("active", f.job === b.getAttribute("data-f-job"));
  });
  containerEl.querySelectorAll("[data-f-acc]").forEach((b) => {
    b.classList.toggle("active", f.account === b.getAttribute("data-f-acc"));
  });

  const filtered = report.rows.filter(({ b, ledger }) => {
    if (f.account === "active" && ledger.isClosed) return false;
    if (f.account === "closed" && !ledger.isClosed) return false;
    if (f.job !== "all" && b.jobType !== f.job) return false;
    if (f.status !== "all" && ledger.status !== f.status) return false;
    return matchesSmartSearch(b, f.search);
  });

  const listEl = containerEl.querySelector("#vyajBorrowersList");
  if (!listEl) return;

  const todayIso = getIstTodayIso(0);
  const v16Enabled = isFeatureEnabled("bankingV16Controls") ? 1 : 0;
  const openTab = openCardId ? (activeTabByCard.get(openCardId) || "ledger") : "";

  const scopeSig = [
    report.ym, hide ? 1 : 0, v16Enabled, todayIso,
    f.search, f.status, f.job, f.account,
    openCardId || "", openTab
  ].join("|");

  const rowsSig = filtered.map(({ b, ledger }) => [
    b.id,
    b.docVersion || 0,
    b.updatedAt || "",
    b.name || "",
    b.mobile || "",
    b.guarantor || "",
    b.jobType || "",
    b.companyDept || "",
    b.rate || 0,
    b.interestDay || 0,
    b.note || "",
    b.accountStatus || "",
    b.v18Compound?.enabled ? 1 : 0,
    ledger.principal,
    ledger.monthlyInterest,
    ledger.paidThisMonth,
    ledger.remainingThisMonth,
    ledger.pastDue,
    ledger.lateFee,
    ledger.walletBalance,
    ledger.status,
    ledger.isLocked ? 1 : 0,
    ledger.isFixedInterest ? 1 : 0,
    ledger.fixedInterest || 0,
    ledger.effectivePrincipal || 0,
    ledger.interestType,
    ledger.ratePeriod,
    (ledger.extraOutList || []).length,
    (b.promiseList || []).length,
    b.promiseDate1 || "",
    b.promiseDate2 || "",
    b.promiseDate3 || ""
  ].join("~")).join(";");

  const fullSig = `${scopeSig}##${rowsSig}`;

  if (!forceRender && fullSig === lastBorrowersSig && listEl.children.length > 0) {
    return;
  }

  if (!forceRender && scopeSig === lastBorrowersScopeSig && isUserEditingInList(listEl)) {
    pendingDeferredRender = true;
    return;
  }

  lastBorrowersScopeSig = scopeSig;
  lastBorrowersSig = fullSig;
  pendingDeferredRender = false;
  if (deferredFlushTimer) {
    clearTimeout(deferredFlushTimer);
    deferredFlushTimer = null;
  }

  if (!filtered.length) {
    listEl.innerHTML = `<div class="card-box muted" style="text-align:center; padding:22px;">कोणतेही ग्राहक खाते आढळले नाही.</div>`;
    return;
  }

  listEl.innerHTML = filtered.map(({ b, ledger }, idx) => buildBorrowerCardHtml(b, ledger, idx, report.ym, hide, todayIso)).join("");
  bindListEvents(listEl, filtered, report.ym);
}

function buildBorrowerCardHtml(b, ledger, idx, activeYm, hide, todayIso = getIstTodayIso(0)) {
  const isOpen = openCardId === b.id;
  const mob = cleanMobile(b.mobile);
  const statusCls = ledger.isClosed ? "status-closed" : ledger.status === "paid" ? "status-paid" : ledger.status === "partial" ? "status-partial" : "";
  const badgeCls = ledger.isClosed ? "" : ledger.status === "paid" ? "paid" : ledger.status === "partial" ? "partial" : "pending";
  const jobTxt = [jobLabelMr(b.jobType), b.companyDept].filter(Boolean).join(" • ");
  const promises = getUnifiedPromises(b);
  const cardProm = pickCardPromise(promises);
  const pastMonthsCount = ledger.pastPendingMonths.filter((x) => x.remaining > 0).length;

  const risk = ledger.isClosed ? null : computeCustomerRisk(b, ledger, todayIso);
  const riskBadgeCls = risk?.level === "high" ? "pending" : risk?.level === "medium" ? "partial" : "paid";
  const riskShortLabel = risk?.level === "high" ? "जास्त जोखीम" : risk?.level === "medium" ? "मध्यम जोखीम" : "सुरक्षित";
  const riskChipHtml = risk
    ? `<span class="badge ${riskBadgeCls}" title="${esc(risk.reasons.join(" • "))}">${risk.icon} ${esc(riskShortLabel)}</span>`
    : "";

  const hasPrincipalMismatch = !ledger.isClosed && !ledger.isFixedInterest && ledger.interestType !== "flat" && ledger.effectivePrincipalPaise !== ledger.principalPaise;
  const overrideChipHtml = !ledger.isClosed
    ? (ledger.isFixedInterest
      ? `<span class="badge partial">📌 निश्चित व्याज</span>`
      : (ledger.isLocked
        ? `<span class="badge partial">🔒 व्याज लॉक</span>`
        : (hasPrincipalMismatch ? `<span class="badge partial">⚠️ मुद्दल नियम फरक</span>` : "")))
    : "";

  let cardPromHtml = `<span class="muted" style="font-size:0.71rem;">📅 नाही</span>`;
  if (cardProm) {
    if (cardProm.isOverdue) {
      cardPromHtml = `<span class="err" style="font-size:0.71rem; font-weight:800;">⚠️ ${esc(fmtDateShort(cardProm.date))}</span>`;
    } else if (cardProm.isToday) {
      cardPromHtml = `<span class="warn-text" style="font-size:0.71rem; font-weight:800;">🔔 आज (${esc(fmtDateShort(cardProm.date))})</span>`;
    } else {
      cardPromHtml = `<span style="font-size:0.71rem; color:var(--accent); font-weight:700;">📅 ${esc(fmtDateShort(cardProm.date))}</span>`;
    }
  }

  const frontHtml = `
    <div class="b-card-front" data-toggle-card="${esc(b.id)}">
      <div class="b-card-top">
        <div class="b-card-name">
          <span class="b-num">#${idx + 1}</span>
          <span>${esc(b.name || "नाव नाही")}</span>
          <span class="badge ${badgeCls}">${esc(ledger.statusLabel)}</span>
        </div>
        <div class="row" style="gap:5px; flex-shrink:0;">
          ${mob.length >= 10
            ? `<button type="button" class="success xs" data-act="call" data-mob="${esc(mob)}">📞 Call</button>`
            : `<button type="button" class="xs" data-act="edit-mob" data-id="${esc(b.id)}">📞 +नंबर</button>`}
          <span class="muted" style="font-size:0.8rem;">${isOpen ? "▴" : "▾"}</span>
        </div>
      </div>

      <div class="b-chips">
        ${riskChipHtml}
        ${overrideChipHtml}
        ${jobTxt ? `<span class="badge">💼 ${esc(jobTxt)}</span>` : ""}
        <span class="badge" data-act="edit-guar" data-id="${esc(b.id)}" style="cursor:pointer;">🤝 ${esc(b.guarantor || "+ जामीनदार")}</span>
        ${ledger.walletBalance > 0 ? `<span class="badge purple">💼 वॉलेट ${formatRupeesInr(ledger.walletBalance, hide)}</span>` : ""}
        ${b.v18Compound?.enabled ? `<span class="badge partial">🔁 चक्रवाढ ON</span>` : ""}
      </div>

      <div class="b-kpi-3">
        <div>
          <div class="b-kpi-lbl">एकूण मुद्दल</div>
          <div class="b-kpi-val gold-text">${formatRupeesInr(ledger.principal, hide)}</div>
        </div>
        <div>
          <div class="b-kpi-lbl">दर (${ledger.ratePeriod === "daily" ? "दैनिक" : ledger.ratePeriod === "yearly" ? "वार्षिक" : "मासिक"})</div>
          <div class="b-kpi-val">${Number(b.rate || 0)}%</div>
        </div>
        <div>
          <div class="b-kpi-lbl">महिन्याचे व्याज</div>
          <div class="b-kpi-val" style="color:var(--accent);">${formatRupeesInr(ledger.monthlyInterest, hide)}</div>
        </div>
      </div>

      <div class="b-card-foot">
        <div>
          ${ledger.isClosed
            ? `<span class="muted">✓ खाते बंद (${formatRupeesInr(b.settlement?.amount || 0, hide)})</span>`
            : ledger.pastDue > 0
              ? `<span class="err" style="font-weight:800;">⚠️ मागील बाकी: ${formatRupeesInr(ledger.pastDue, hide)}${pastMonthsCount ? ` (${pastMonthsCount} म.)` : ""}</span>`
              : `<span class="ok" style="font-weight:800;">✅ मागील बाकी: ₹0</span>`}
        </div>
        <div class="row" style="gap:6px;">
          ${cardPromHtml}
          ${!ledger.isClosed && ledger.remainingThisMonth > 0
            ? `<button type="button" class="success xs" data-act="quick-focus-pay" data-id="${esc(b.id)}">⚡ जमा</button>`
            : ""}
        </div>
      </div>
    </div>
  `;

  if (!isOpen) return `<article class="b-card ${statusCls}" data-card-id="${esc(b.id)}">${frontHtml}</article>`;

  const tab = activeTabByCard.get(b.id) || "ledger";
  const bodyHtml = buildExpandedTabsHtml(b, ledger, activeYm, tab, promises, hide, risk);
  return `<article class="b-card ${statusCls}" data-card-id="${esc(b.id)}">${frontHtml}${bodyHtml}</article>`;
}

function buildExpandedTabsHtml(b, ledger, activeYm, tab, promises, hide, risk = null) {
  if (ledger.isClosed) {
    return `
      <div class="b-tabs-wrap" style="padding:10px;">
        <div class="row-between">
          <div>
            <strong>✅ खाते बंद (Final Settlement)</strong>
            <div class="muted">रक्कम: ${formatRupeesInr(b.settlement?.amount || 0, hide)} • दिनांक: ${esc(fmtDateShort(b.settlement?.date))}</div>
          </div>
          <div class="row" style="gap:5px;">
            <button type="button" class="primary sm" data-act="passbook" data-id="${esc(b.id)}">📖 Passbook</button>
            <button type="button" class="success sm" data-act="reopen" data-id="${esc(b.id)}">🔓 Re-open</button>
          </div>
        </div>
      </div>
    `;
  }

  const showBankingV16 = isFeatureEnabled("bankingV16Controls");
  const suggestedPay = ledger.remainingThisMonth > 0 ? ledger.remainingThisMonth : ledger.monthlyInterest;
  const compEval = evaluateCompound(b, activeYm, ledger.pastDuePaise);

  const expectedRateIntP = calcExpectedRateInterestPaise(b, ledger, activeYm);
  const hasPrincipalMismatch = !ledger.isFixedInterest && ledger.interestType !== "flat" && ledger.effectivePrincipalPaise !== ledger.principalPaise;
  const showRateSyncBox = ledger.isFixedInterest || ((ledger.isLocked || hasPrincipalMismatch) && expectedRateIntP !== ledger.monthlyInterestPaise);

  let rateSyncAlertHtml = "";
  if (showRateSyncBox) {
    const expStr = formatPaiseInr(expectedRateIntP, false, hide);
    const reasonTitle = ledger.isFixedInterest
      ? `📌 या खात्यावर निश्चित व्याज (${formatRupeesInr(ledger.fixedInterest, hide)}) चालू आहे`
      : (ledger.isLocked
        ? `🔒 या महिन्याचे व्याज (${formatRupeesInr(ledger.monthlyInterest, hide)}) जुन्या लॉकवर आहे`
        : `⚠️ जुन्या नियमामुळे ${formatRupeesInr(ledger.effectivePrincipal, hide)} वर व्याज मोजले जात आहे`);
    const reasonSub = `सध्याच्या मुद्दल (${formatRupeesInr(ledger.principal, hide)}) × ${Number(b.rate || 0)}% प्रमाणे व्याज ${expStr} होते.`;

    rateSyncAlertHtml = `
      <div class="meta-box" style="margin-bottom:7px; padding:7px 9px; border-left:3px solid var(--warn);">
        <div style="font-size:0.74rem; font-weight:800; color:var(--warn);">${esc(reasonTitle)}</div>
        <div class="muted" style="font-size:0.69rem; margin-top:2px;">${esc(reasonSub)}</div>
        <button type="button" class="warn xs" style="margin-top:6px; width:100%;" data-act="sync-rate-int" data-id="${esc(b.id)}">
          ⚡ % दराने व्याज लागू करा (${esc(expStr)})
        </button>
      </div>
    `;
  }

  let paneHtml = "";

  if (tab === "ledger") {
    const riskAlertHtml = risk && (risk.level === "high" || risk.level === "medium")
      ? `
        <div class="meta-box" style="margin-bottom:7px; padding:6px 8px; border-left:3px solid ${risk.color};">
          <div style="font-size:0.74rem; font-weight:800; color:${risk.color};">${risk.icon} ${esc(risk.label)} (स्कोर: ${risk.score})</div>
          <div class="muted" style="font-size:0.69rem; margin-top:2px;">${esc(risk.reasons.join(" • "))}</div>
        </div>
      `
      : "";

    const extraOutLines = (ledger.extraOutList || []).map((tr) => {
      if (tr.kind === "past") return `➕ एक्स्ट्रा ${formatRupeesInr(tr.amount, hide)} → ${esc(fmtYmMr(tr.toYm))} बाकीतून वजा`;
      if (tr.kind === "past_custom") return `➕ एक्स्ट्रा ${formatRupeesInr(tr.amount, hide)} → मागील मॅन्युअल बाकीतून वजा`;
      if (tr.kind === "wallet") return `💼 एक्स्ट्रा ${formatRupeesInr(tr.amount, hide)} → स्वतंत्र अ‍ॅडव्हान्स वॉलेटमध्ये जमा`;
      return `➕ एक्स्ट्रा ${formatRupeesInr(tr.amount, hide)} → ${esc(fmtYmMr(tr.toYm))} अ‍ॅडव्हान्स`;
    });

    const pastRowsHtml = ledger.pastPendingMonths.length
      ? ledger.pastPendingMonths.map((pm) => `<div class="muted" style="font-size:0.74rem;">• <strong>${esc(fmtYmMr(pm.ym))}:</strong> <span class="err">${formatRupeesInr(pm.remaining, hide)}</span>${pm.isManual ? " (मॅन्युअल)" : ""}</div>`).join("")
      : `<div class="ok" style="font-size:0.76rem; font-weight:700;">✅ मागील कोणतीही बाकी नाही.</div>`;

    paneHtml = `
      ${rateSyncAlertHtml}
      ${riskAlertHtml}
      <div class="b-block">
        <div class="b-block-title">
          <span>चालू महिना वसुली (${esc(fmtYmMr(activeYm))})</span>
          <span class="${ledger.status === "paid" ? "ok" : ledger.status === "partial" ? "warn-text" : "err"}">${esc(ledger.statusLabel)}</span>
        </div>
        <div class="muted" style="margin-bottom:7px; font-size:0.75rem;">
          जमा: <strong class="ok">${formatRupeesInr(ledger.paidThisMonth, hide)}</strong> • चालू बाकी: <strong class="err">${formatRupeesInr(ledger.remainingThisMonth, hide)}</strong>
          ${ledger.lateDays > 0 ? ` • <span class="err">⏰ ${ledger.lateDays}d दंड: ${formatRupeesInr(ledger.lateFee, hide)}</span>` : ""}
        </div>
        <div class="row" style="gap:6px;">
          <input type="number" id="payInp_${esc(b.id)}" value="${suggestedPay}" min="1" step="0.01" style="flex:1; min-width:95px;" />
          <select id="payMode_${esc(b.id)}" style="width:92px;">
            <option value="Cash">Cash</option>
            <option value="UPI">UPI</option>
            <option value="Bank">Bank</option>
          </select>
          <button type="button" class="success sm" data-act="collect-pay" data-id="${esc(b.id)}">जमा करा</button>
          ${(ledger.paidThisMonth > 0 || ledger.extraOutList.length > 0)
            ? `<button type="button" class="danger sm" data-act="reset-pay" data-id="${esc(b.id)}" title="Reset, Passbook Reversal व Wallet Sync">↺</button>`
            : ""}
        </div>
        ${extraOutLines.length ? `<div class="meta-box" style="margin-top:7px; font-size:0.74rem; border-color:rgba(125,211,252,0.4);">${extraOutLines.join("<br/>")}</div>` : ""}
      </div>

      <div class="b-block">
        <div class="b-block-title">
          <span>मागील बाकी महिने (${formatRupeesInr(ledger.pastDue, hide)})</span>
          <button type="button" class="primary xs" data-act="add-manual-due" data-id="${esc(b.id)}">+/✏️ बाकी लिहा</button>
        </div>
        ${pastRowsHtml}
        ${ledger.pastDue > 0 ? `
          <div class="row" style="margin-top:7px; gap:6px;">
            <button type="button" class="success xs" data-act="pay-past" data-id="${esc(b.id)}">💰 बाकी कपात</button>
          </div>
        ` : ""}
      </div>
    `;
  } else if (tab === "loan") {
    const openingStr = formatPaiseInr(ledger.openingPrincipalPaise, false, hide);
    const nextYmVal = nextYm(activeYm);

    paneHtml = `
      ${rateSyncAlertHtml}
      <div class="b-block">
        <div class="b-block-title">
          <span>मुद्दल व इतिहास (मूळ: ${esc(openingStr)})</span>
          <span class="muted" style="font-size:0.68rem;">सुरू: ${esc(fmtYmMr(b.startYm || activeYm))}</span>
        </div>
        <div class="row" style="gap:6px; margin-bottom:6px;">
          <button type="button" class="success sm" style="flex:1;" data-act="add-prin" data-id="${esc(b.id)}">+ अतिरिक्त मुद्दल</button>
          <button type="button" class="primary sm" style="flex:1;" data-act="red-prin" data-id="${esc(b.id)}">▼ मुद्दल कपात</button>
        </div>
        <div class="muted" style="font-size:0.72rem;">
          व्याज पद्धत: <strong>${ledger.interestType === "flat" ? "Flat (मूळ मुद्दलावर)" : "Reducing Balance"}</strong> • दरमहा तारीख: <strong>${esc(b.interestDay || "-")}</strong>
          ${ledger.isFixedInterest ? ` • <strong class="warn-text">निश्चित व्याज: ${formatRupeesInr(ledger.fixedInterest, hide)}</strong>` : ""}
        </div>
      </div>

      ${showBankingV16 ? `
        <div class="b-block">
          <div class="b-block-title">
            <span>💼 स्वतंत्र अ‍ॅडव्हान्स वॉलेट (V16)</span>
            <strong class="purple-text">${formatRupeesInr(ledger.walletBalance, hide)}</strong>
          </div>
          <div class="row" style="gap:6px;">
            <button type="button" class="primary xs" data-act="wallet-add" data-id="${esc(b.id)}">+ वॉलेट जमा</button>
            <button type="button" class="success xs" data-act="wallet-apply" data-id="${esc(b.id)}" ${ledger.walletBalance > 0 ? "" : "disabled style='opacity:0.45;'"}>⚡ व्याजात लागू करा (Apply)</button>
          </div>
        </div>

        <div class="b-block">
          <div class="b-block-title">
            <span>🔁 ऑप्ट-इन चक्रवाढ (v18Compound)</span>
            <span class="badge ${b.v18Compound?.enabled ? "partial" : ""}">${b.v18Compound?.enabled ? "ON" : "OFF"}</span>
          </div>
          <div class="row" style="gap:6px;">
            <button type="button" class="${b.v18Compound?.enabled ? "warn" : "primary"} xs" data-act="comp-toggle" data-id="${esc(b.id)}">${b.v18Compound?.enabled ? "⏸️ बंद करा" : "✅ चालू करा"}</button>
            ${b.v18Compound?.enabled && compEval.eligible
              ? `<button type="button" class="danger xs" data-act="comp-run" data-id="${esc(b.id)}">🔁 थकीत ${formatRupeesInr(compEval.addedInterestRupees, hide)} मुद्दलात जोडा</button>`
              : ""}
          </div>
          <div class="muted" style="font-size:0.68rem; margin-top:4px;">चक्रवाढ महिन्यातून फक्त एकदाच चालते आणि रोख जमा म्हणून मोजले जात नाही.</div>
        </div>

        <div class="b-block">
          <div class="b-block-title">
            <span>🔒 ऐतिहासिक दर व मुद्दल लॉक (v16Terms)</span>
            ${ledger.isLocked ? `<span class="badge paid">🔒 लॉक</span>` : ""}
          </div>
          <div class="grid-2" style="gap:6px;">
            <div class="field">
              <label>दर कालावधी</label>
              <select id="lkPer_${esc(b.id)}">
                <option value="monthly" ${ledger.ratePeriod === "monthly" ? "selected" : ""}>मासिक (Monthly)</option>
                <option value="daily" ${ledger.ratePeriod === "daily" ? "selected" : ""}>दैनिक (Daily)</option>
                <option value="yearly" ${ledger.ratePeriod === "yearly" ? "selected" : ""}>वार्षिक (Actual/365)</option>
              </select>
            </div>
            <div class="field">
              <label>व्याज पद्धत</label>
              <select id="lkTyp_${esc(b.id)}">
                <option value="reducing" ${ledger.interestType === "reducing" ? "selected" : ""}>Reducing</option>
                <option value="flat" ${ledger.interestType === "flat" ? "selected" : ""}>Flat</option>
              </select>
            </div>
            <div class="field"><label>नवीन दर (%)</label><input type="number" step="0.01" id="lkRate_${esc(b.id)}" value="${esc(b.rate || 0)}" /></div>
            <div class="field"><label>नवीन मुद्दल (₹)</label><input type="number" step="1" id="lkPrin_${esc(b.id)}" value="${esc(ledger.principal || 0)}" /></div>
            <div class="field"><label>निश्चित व्याज (0 = % दर)</label><input type="number" step="1" min="0" id="lkFix_${esc(b.id)}" value="${esc(ledger.fixedInterest || 0)}" /></div>
            <div class="field"><label>लागू महिना (जुने बदलणार नाहीत)</label><input type="month" id="lkYm_${esc(b.id)}" value="${esc(nextYmVal)}" /></div>
          </div>
          <button type="button" class="success sm" style="width:100%; margin-top:7px;" data-act="save-lock" data-id="${esc(b.id)}">🔒 ऐतिहासिक लॉकसह सेव्ह करा</button>
        </div>
      ` : `<div class="muted" style="font-size:0.73rem; text-align:center;">बँकिंग V16 कंट्रोल्स (वॉलेट, चक्रवाढ, ऐतिहासिक लॉक) साठी वरून <strong>Pro</strong> किंवा <strong>Ultra Mode</strong> निवडा.</div>`}
    `;
  } else if (tab === "contact") {
    const mob = cleanMobile(b.mobile);
    const todayIso = getIstTodayIso(0);
    const upcomingCnt = promises.filter((p) => p.status !== "done" && p.date >= todayIso).length;

    const promListHtml = promises.length
      ? promises.map((p) => {
          const bm = getPromiseBadgeMeta(p);
          const isExpired = p.status !== "done" && p.date < todayIso;
          return `
            <div class="row-between meta-box" style="margin-bottom:5px; padding:6px 8px; ${p.status === "done" ? "opacity:0.55;" : isExpired ? "border-left:3px solid var(--danger); opacity:0.85;" : "border-left:3px solid var(--accent);"}">
              <div style="min-width:0;">
                <div class="row" style="gap:5px; flex-wrap:wrap; align-items:center;">
                  <strong style="font-size:0.78rem;">📅 ${esc(fmtDateShort(p.date))}</strong>
                  <span class="badge ${bm.cls}" style="font-size:0.64rem;">${esc(bm.text)}</span>
                  ${p.amount > 0 ? `<span class="badge" style="font-size:0.64rem;">${formatRupeesInr(p.amount, hide)}</span>` : ""}
                </div>
                ${p.note ? `<div class="muted" style="font-size:0.69rem; margin-top:2px;">${esc(p.note)}</div>` : ""}
              </div>
              <div class="row" style="gap:4px; flex-shrink:0;">
                <button type="button" class="primary xs" data-act="prom-edit" data-id="${esc(b.id)}" data-pid="${esc(p.id)}" title="तारीख बदला">✏️</button>
                <button type="button" class="${p.status === "done" ? "primary" : "success"} xs" data-act="prom-toggle" data-id="${esc(b.id)}" data-pid="${esc(p.id)}" title="${p.status === "done" ? "पुन्हा सुरू" : "पूर्ण"}">${p.status === "done" ? "↺" : "✓"}</button>
                <button type="button" class="danger xs" data-act="prom-del" data-id="${esc(b.id)}" data-pid="${esc(p.id)}" title="डिलीट">🗑️</button>
              </div>
            </div>
          `;
        }).join("")
      : `<div class="muted" style="font-size:0.74rem;">वायदा नोंदवलेला नाही.</div>`;

    paneHtml = `
      <div class="b-block">
        <div class="b-block-title">
          <span>मोबाईल व WhatsApp</span>
          <span>${esc(mob || "नंबर नाही")}</span>
        </div>
        <div class="row" style="gap:6px;">
          <button type="button" class="xs" data-act="edit-mob" data-id="${esc(b.id)}">✏️ नंबर</button>
          ${mob.length >= 10 ? `<button type="button" class="success xs" data-act="call" data-mob="${esc(mob)}">📞 Call</button>` : ""}
          <button type="button" class="teal xs" data-act="wa-receipt" data-id="${esc(b.id)}">💬 WA पावती</button>
          <button type="button" class="warn xs" data-act="wa-remind" data-id="${esc(b.id)}">🔔 WA रिमाइंडर</button>
        </div>
      </div>

      <div class="b-block">
        <div class="b-block-title">
          <span>वायदे (${upcomingCnt} पुढील • ${promises.length} एकूण)</span>
          <button type="button" class="primary xs" data-act="prom-add" data-id="${esc(b.id)}">+ नवीन वायदा</button>
        </div>
        ${promListHtml}
      </div>

      <div class="b-block">
        <div class="b-block-title">
          <span>📝 खात्याची टीप (Note)</span>
          <button type="button" class="success xs" data-act="save-note" data-id="${esc(b.id)}">💾 सेव्ह</button>
        </div>
        <textarea id="noteInp_${esc(b.id)}" rows="2" style="width:100%;" placeholder="महत्त्वाची टीप लिहा...">${esc(b.note || "")}</textarea>
      </div>
    `;
  } else {
    paneHtml = `
      <div class="b-block">
        <div class="b-block-title"><span>खाते साधने व दस्तऐवज</span></div>
        <div class="grid-2" style="gap:6px;">
          <button type="button" class="primary sm" data-act="full-edit" data-id="${esc(b.id)}">✏️ प्रोफाईल एडिट</button>
          <button type="button" class="primary sm" data-act="passbook" data-id="${esc(b.id)}">📖 Passbook</button>
          <button type="button" class="success sm" data-act="receipt" data-id="${esc(b.id)}">🧾 QR पावती</button>
          <button type="button" class="warn sm" data-act="vachan" data-id="${esc(b.id)}">📄 वचनचिट्ठी</button>
          <button type="button" class="purple sm" data-act="docs" data-id="${esc(b.id)}">📁 डॉक्युमेंट्स</button>
          <button type="button" class="teal sm" data-act="foreclose" data-id="${esc(b.id)}">🧮 आजचा बंद हिशोब</button>
          <button type="button" class="danger sm" data-act="close-acc" data-id="${esc(b.id)}">✅ खाते बंद</button>
          <button type="button" class="danger sm" data-act="soft-del" data-id="${esc(b.id)}">🗑️ Recycle Bin</button>
        </div>
      </div>
    `;
  }

  return `
    <div class="b-tabs-wrap">
      <div class="b-tab-nav">
        <button type="button" class="b-tab-btn ${tab === "ledger" ? "is-active" : ""}" data-card-tab="ledger" data-id="${esc(b.id)}"><span>💰</span><span>हिशोब</span></button>
        <button type="button" class="b-tab-btn ${tab === "loan" ? "is-active" : ""}" data-card-tab="loan" data-id="${esc(b.id)}"><span>🏦</span><span>मुद्दल/दर</span></button>
        <button type="button" class="b-tab-btn ${tab === "contact" ? "is-active" : ""}" data-card-tab="contact" data-id="${esc(b.id)}"><span>📅</span><span>वायदे/संपर्क</span></button>
        <button type="button" class="b-tab-btn ${tab === "tools" ? "is-active" : ""}" data-card-tab="tools" data-id="${esc(b.id)}"><span>🧰</span><span>साधने</span></button>
      </div>
      <div class="b-tab-body">${paneHtml}</div>
    </div>
  `;
}

// =========================================================================
// २. कार्डवरील सर्व इव्हेंट्सचे सुरक्षित नियंत्रण (Event Delegation)
// =========================================================================
function bindListEvents(listEl, rows, activeYm) {
  const findRow = (id) => rows.find((r) => r.b.id === id);

  listEl.onclick = async (ev) => {
    const tabBtn = ev.target.closest("[data-card-tab]");
    if (tabBtn) {
      ev.stopPropagation();
      activeTabByCard.set(tabBtn.getAttribute("data-id"), tabBtn.getAttribute("data-card-tab"));
      renderBorrowersSection(listEl.parentElement, true);
      return;
    }

    const actBtn = ev.target.closest("[data-act]");
    if (actBtn) {
      ev.stopPropagation();
      const act = actBtn.getAttribute("data-act");
      const id = actBtn.getAttribute("data-id");
      const st = getState();
      const uid = st.user?.uid;
      const email = st.user?.email || "";

      if (act === "call") { triggerCall(actBtn.getAttribute("data-mob")); return; }
      const item = findRow(id);
      if (!item || !uid) return;
      const { b, ledger } = item;
      const getLiveB = () => (getState().borrowers || []).find((x) => x && x.id === b.id) || b;
      const runLocked = async (fn) => {
        const lockKey = `${act}:${id}`;
        if (busyActionKeys.has(lockKey)) return;
        busyActionKeys.add(lockKey);
        actBtn.disabled = true;
        try {
          return await fn();
        } finally {
          actBtn.disabled = false;
          busyActionKeys.delete(lockKey);
        }
      };

      try {
        if (act === "sync-rate-int") {
          await runLocked(async () => {
            const effRate = Number(ledger.effectiveRate ?? b.rate ?? 0);
            const expIntP = calcExpectedRateInterestPaise(b, ledger, activeYm);
            const ok = await openConfirmDialog({
              title: "व्याज दर सिंक करा",
              message: `${fmtYmMr(activeYm)} पासून निश्चित व्याज / जुना लॉक साफ करून सध्याच्या मुद्दल (₹${ledger.principal.toLocaleString("en-IN")}) व ${effRate}% दराने व्याज (${formatPaiseInr(expIntP)}) लागू करायचे का?\n(मागील महिन्यांचा हिशोब बदलणार नाही.)`,
              confirmText: "हो, लागू करा"
            });
            if (!ok) return;
            await syncInterestToCurrentRate(uid, getLiveB(), activeYm, email);
            showToast(`✅ व्याज आता % दराने (${formatPaiseInr(expIntP)}) अचूक लागू झाले!`, "ok");
          });
          return;
        }
        if (act === "quick-focus-pay") {
          openCardId = b.id;
          activeTabByCard.set(b.id, "ledger");
          renderBorrowersSection(listEl.parentElement, true);
          setTimeout(() => document.getElementById(`payInp_${b.id}`)?.focus(), 60);
          return;
        }
        if (act === "collect-pay") {
          if (busyPayIds.has(b.id)) return;
          busyPayIds.add(b.id);
          actBtn.disabled = true;
          try {
            const amt = Number(document.getElementById(`payInp_${b.id}`)?.value || 0);
            const mode = document.getElementById(`payMode_${b.id}`)?.value || "Cash";
            const liveB = getLiveB();
            const res = await collectMonthlyPayment(uid, liveB, { ym: activeYm, amount: amt, mode, userEmail: email });
            if (res.status === "queued_offline") showToast("📴 ऑफलाइन: Encrypted रांगेत सुरक्षित जतन झाले!", "ok");
            else if (res.status === "duplicate") showToast("⚠️ दुहेरी पेमेंट रोखले गेले.", "err");
            else {
              await maybeAutoPostCashbook({ uid, txId: res.txId, kind: "borrower", accountId: liveB.id, name: liveB.name, amount: amt, mode, date: getIstTodayIso(), label: `${fmtYmMr(activeYm)} व्याज जमा` });
              showToast(`✅ ₹${amt.toLocaleString("en-IN")} यशस्वीरित्या जमा झाले!`, "ok");
            }
          } finally {
            actBtn.disabled = false;
            setTimeout(() => busyPayIds.delete(b.id), 1200);
          }
          return;
        }
        if (act === "reset-pay") {
          await runLocked(async () => {
            const ok = await openConfirmDialog({
              title: "जमा नोंद Reset करा",
              message: `${fmtYmMr(activeYm)} ची जमा नोंद Reset, Passbook Reversal व Wallet Sync करायची का?`,
              confirmText: "पुढे जा",
              danger: true
            });
            if (!ok) return;
            const resPr = await openPromptDialog({
              title: "जमा रद्द कारण",
              label: "रद्द करण्याचे कारण *",
              placeholder: "उदा. चुकीची रक्कम / डबल नोंद",
              confirmText: "Reset करा"
            });
            if (!resPr?.value?.trim()) return;
            const info = await resetMonthPayment(uid, getLiveB(), activeYm, email, resPr.value.trim());
            showToast(
              info?.walletAdjusted
                ? "↺ जमा नोंद Reset झाली (Passbook व वॉलेट दोन्ही अपडेट झाले)."
                : "↺ जमा नोंद Reset व Passbook Reversal पूर्ण झाले.",
              "ok"
            );
          });
          return;
        }
        if (act === "add-manual-due") {
          openManualPastDueModal(b, ledger, activeYm);
          return;
        }
        if (act === "pay-past") {
          if (busyPayIds.has(b.id)) return;
          const curMode = document.getElementById(`payMode_${b.id}`)?.value || "Cash";
          const halfPast = Math.max(1, Math.round(ledger.pastDue / 2));
          const resPr = await openPromptDialog({
            title: `मागील बाकी कपात — ${b.name}`,
            message: `सध्याची मागील बाकी: ₹${ledger.pastDue.toLocaleString("en-IN")}`,
            label: "जमा रक्कम (₹) *",
            defaultValue: String(ledger.pastDue),
            inputType: "number",
            inputMode: "decimal",
            min: "1",
            step: "0.01",
            presets: [
              { label: `पूर्ण (₹${ledger.pastDue})`, value: String(ledger.pastDue) },
              ...(ledger.pastDue > 2 ? [{ label: `निम्मी (₹${halfPast})`, value: String(halfPast) }] : [])
            ],
            selectLabel: "पेमेंट माध्यम",
            selectOptions: [
              { value: "Cash", label: "Cash", selected: curMode === "Cash" },
              { value: "UPI", label: "UPI", selected: curMode === "UPI" },
              { value: "Bank", label: "Bank", selected: curMode === "Bank" }
            ],
            confirmText: "जमा करा"
          });
          const amt = Number(resPr?.value || 0);
          if (!resPr || amt <= 0) return;
          busyPayIds.add(b.id);
          actBtn.disabled = true;
          try {
            const mode = resPr.selected || curMode;
            const res = await payPastDueAmount(uid, b, { ym: activeYm, amount: amt, mode, userEmail: email });
            if (res.status === "duplicate") showToast("⚠️ दुहेरी पेमेंट रोखले गेले.", "err");
            else {
              await maybeAutoPostCashbook({ uid, txId: res.txId, kind: "borrower", accountId: b.id, name: b.name, amount: res.amtRupees, mode, date: getIstTodayIso(), label: `${fmtYmMr(activeYm)} मागील बाकी जमा` });
              showToast(`✅ मागील बाकीतून ₹${res.amtRupees.toLocaleString("en-IN")} सुरक्षित वजा झाले.`, "ok");
            }
          } finally {
            actBtn.disabled = false;
            setTimeout(() => busyPayIds.delete(b.id), 1200);
          }
          return;
        }
        if (act === "add-prin") {
          await runLocked(async () => {
            const resPr = await openPromptDialog({
              title: `अतिरिक्त मुद्दल — ${b.name}`,
              message: `सध्याचे मुद्दल: ₹${ledger.principal.toLocaleString("en-IN")}`,
              label: "वाढवायची मुद्दल रक्कम (₹) *",
              inputType: "number",
              inputMode: "decimal",
              min: "1",
              step: "0.01",
              presets: [
                { label: "+₹5,000", value: "5000" },
                { label: "+₹10,000", value: "10000" },
                { label: "+₹25,000", value: "25000" }
              ],
              checkboxLabel: ledger.isFixedInterest
                ? `निश्चित व्याज (₹${ledger.fixedInterest}) बंद करून ${Number(b.rate || 0)}% दराने व्याज मोजा`
                : "",
              confirmText: "मुद्दल वाढवा"
            });
            const amt = Number(resPr?.value || 0);
            if (!resPr || amt <= 0) return;
            await addExtraPrincipal(uid, getLiveB(), amt, "अतिरिक्त मुद्दल", email, { clearFixedInterest: Boolean(resPr.checked) });
            showToast(`✅ अतिरिक्त मुद्दल +₹${amt.toLocaleString("en-IN")} जोडले!`, "ok");
          });
          return;
        }
        if (act === "red-prin") {
          await runLocked(async () => {
            const resPr = await openPromptDialog({
              title: `मुद्दल परत / कपात — ${b.name}`,
              message: `सध्याचे मुद्दल: ₹${ledger.principal.toLocaleString("en-IN")}`,
              label: "परत आलेली रक्कम (₹) *",
              inputType: "number",
              inputMode: "decimal",
              min: "1",
              step: "0.01",
              presets: [
                ...(ledger.principal > 0 ? [{ label: `पूर्ण (₹${ledger.principal})`, value: String(ledger.principal) }] : []),
                ...(ledger.principal >= 10000 ? [{ label: "₹5,000", value: "5000" }, { label: "₹10,000", value: "10000" }] : [])
              ],
              checkboxLabel: ledger.isFixedInterest
                ? `निश्चित व्याज (₹${ledger.fixedInterest}) बंद करून ${Number(b.rate || 0)}% दराने व्याज मोजा`
                : "",
              confirmText: "मुद्दल कमी करा"
            });
            const amt = Number(resPr?.value || 0);
            if (!resPr || amt <= 0) return;
            await reducePrincipal(uid, getLiveB(), amt, "मुद्दल कपात", email, { clearFixedInterest: Boolean(resPr.checked) });
            showToast(`✅ मुद्दल -₹${amt.toLocaleString("en-IN")} कमी झाले!`, "ok");
          });
          return;
        }
        if (act === "wallet-add") {
          await runLocked(async () => {
            const resPr = await openPromptDialog({
              title: `अ‍ॅडव्हान्स वॉलेट जमा — ${b.name}`,
              message: `सध्याची वॉलेट शिल्लक: ₹${ledger.walletBalance.toLocaleString("en-IN")}`,
              label: "जमा रक्कम (₹) *",
              inputType: "number",
              inputMode: "decimal",
              min: "1",
              step: "0.01",
              confirmText: "वॉलेटमध्ये जमा करा"
            });
            const amt = Number(resPr?.value || 0);
            if (!resPr || amt <= 0) return;
            await creditAdvanceWallet(uid, getLiveB(), amt, activeYm, "अ‍ॅडव्हान्स वॉलेट जमा", email);
            showToast(`💼 ₹${amt.toLocaleString("en-IN")} वॉलेटमध्ये सुरक्षित जमा!`, "ok");
          });
          return;
        }
        if (act === "wallet-apply") {
          if (busyPayIds.has(b.id)) return;
          const sug = ledger.totalPayable > 0 ? Math.min(ledger.walletBalance, ledger.totalPayable) : ledger.walletBalance;
          const resPr = await openPromptDialog({
            title: `वॉलेट लागू करा — ${b.name}`,
            message: `वॉलेट शिल्लक: ₹${ledger.walletBalance.toLocaleString("en-IN")} • एकूण बाकी: ₹${ledger.totalPayable.toLocaleString("en-IN")}`,
            label: "व्याजात लागू करायची रक्कम (₹) *",
            defaultValue: String(sug),
            inputType: "number",
            inputMode: "decimal",
            min: "1",
            step: "0.01",
            presets: [{ label: `सुचवलेले (₹${sug})`, value: String(sug) }],
            confirmText: "व्याजात लागू करा"
          });
          const amt = Number(resPr?.value || 0);
          if (!resPr || amt <= 0) return;
          busyPayIds.add(b.id);
          actBtn.disabled = true;
          try {
            const res = await applyAdvanceWalletToMonth(uid, b, amt, activeYm, email);
            if (res?.status === "duplicate") showToast("⚠️ दुहेरी वॉलेट व्यवहार रोखला गेला.", "err");
            else showToast(`⚡ वॉलेटमधून ₹${amt.toLocaleString("en-IN")} एकाच सुरक्षित व्यवहारात लागू केले!`, "ok");
          } finally {
            actBtn.disabled = false;
            setTimeout(() => busyPayIds.delete(b.id), 1200);
          }
          return;
        }
        if (act === "comp-toggle") {
          await runLocked(async () => {
            await toggleOptInCompound(uid, getLiveB(), email);
            showToast("🔁 चक्रवाढ सेटिंग अपडेट झाले!", "ok");
          });
          return;
        }
        if (act === "comp-run") {
          await runLocked(async () => {
            const ok = await openConfirmDialog({
              title: "थकीत व्याज चक्रवाढ",
              message: `थकीत व्याज ₹${ledger.pastDue.toLocaleString("en-IN")} मुद्दलात जोडायचे का?\n(रोख जमा म्हणून मोजले जाणार नाही.)`,
              confirmText: "हो, मुद्दलात जोडा",
              danger: true
            });
            if (!ok) return;
            const res = await runOptInCompound(uid, getLiveB(), activeYm, email);
            showToast(`✅ चक्रवाढ पूर्ण! नवीन मुद्दल ₹${res.newPrincipalRupees}`, "ok");
          });
          return;
        }
        if (act === "save-lock") {
          await runLocked(async () => {
            const terms = {
              ratePeriod: document.getElementById(`lkPer_${b.id}`)?.value || "monthly",
              interestType: document.getElementById(`lkTyp_${b.id}`)?.value || "reducing",
              rate: Number(document.getElementById(`lkRate_${b.id}`)?.value || 0),
              principal: Number(document.getElementById(`lkPrin_${b.id}`)?.value || 0),
              fixedInterest: Math.max(0, Number(document.getElementById(`lkFix_${b.id}`)?.value || 0)),
              effectiveYm: document.getElementById(`lkYm_${b.id}`)?.value || nextYm(activeYm)
            };
            await saveHistoricalTerms(uid, getLiveB(), terms, activeYm, email);
            showToast(`🔒 ऐतिहासिक लॉक सेव्ह! नवीन दर ${fmtYmMr(terms.effectiveYm)} पासून लागू.`, "ok");
          });
          return;
        }
        if (act === "edit-mob") {
          await runLocked(async () => {
            const resPr = await openPromptDialog({
              title: `मोबाईल नंबर — ${b.name}`,
              label: "१० अंकी मोबाईल नंबर",
              defaultValue: b.mobile || "",
              inputType: "tel",
              inputMode: "tel",
              required: false,
              confirmText: "सेव्ह करा"
            });
            if (!resPr) return;
            await updateBorrower(uid, getLiveB(), { mobile: cleanMobile(resPr.value) }, { saveVersion: false, userEmail: email });
            showToast("✅ मोबाईल नंबर सेव्ह झाला.", "ok");
          });
          return;
        }
        if (act === "edit-guar") {
          await runLocked(async () => {
            const resPr = await openPromptDialog({
              title: `जामीनदार — ${b.name}`,
              label: "जामीनदाराचे नाव",
              defaultValue: b.guarantor || "",
              required: false,
              confirmText: "सेव्ह करा"
            });
            if (!resPr) return;
            await updateBorrower(uid, getLiveB(), { guarantor: resPr.value.trim() }, { saveVersion: false, userEmail: email });
            showToast("✅ जामीनदार अपडेट झाला.", "ok");
          });
          return;
        }
        if (act === "save-note") {
          await runLocked(async () => {
            const txt = document.getElementById(`noteInp_${b.id}`)?.value || "";
            await updateBorrower(uid, getLiveB(), { note: txt.trim() }, { saveVersion: false, userEmail: email });
            showToast("💾 टीप सेव्ह झाली!", "ok");
          });
          return;
        }
        if (act === "prom-add") {
          openPromiseModal(b, ledger, null);
          return;
        }
        if (act === "prom-edit") {
          const pid = actBtn.getAttribute("data-pid");
          openPromiseModal(b, ledger, pid);
          return;
        }
        if (act === "prom-toggle") {
          await runLocked(async () => {
            const pid = actBtn.getAttribute("data-pid");
            const liveB = getLiveB();
            const next = getUnifiedPromises(liveB).map((p) => (p.id === pid ? { ...p, status: p.status === "done" ? "pending" : "done" } : p));
            await saveUnifiedPromises(uid, liveB, next, { userEmail: email });
          });
          return;
        }
        if (act === "prom-del") {
          await runLocked(async () => {
            const pid = actBtn.getAttribute("data-pid");
            const liveB = getLiveB();
            await saveUnifiedPromises(uid, liveB, getUnifiedPromises(liveB).filter((p) => p.id !== pid), { userEmail: email });
          });
          return;
        }
        if (act === "wa-receipt") {
          const biz = st.profile?.bizName || "व्याज हिशोब वही";
          openWhatsApp(b.mobile, `🧾 *व्याज पावती — ${biz}*\n• ग्राहक: *${b.name}*\n• महिना: *${fmtYmMr(activeYm)}*\n• जमा: *₹${ledger.collectedInMonth.toLocaleString("en-IN")}*\n• एकूण बाकी: *₹${ledger.totalPayable.toLocaleString("en-IN")}*\n• दिनांक: ${fmtDateShort(getIstTodayIso())}`);
          return;
        }
        if (act === "wa-remind") {
          const biz = st.profile?.bizName || "व्याज हिशोब वही";
          openWhatsApp(b.mobile, `नमस्कार *${b.name}*,\nआपली ${fmtYmMr(activeYm)} पर्यंतची एकूण व्याज/बाकी रक्कम *₹${ledger.totalPayable.toLocaleString("en-IN")}* देय आहे.\nकृपया वेळेवर जमा करावी. धन्यवाद!\n— *${biz}*`);
          return;
        }
        if (act === "full-edit") { openEditBorrowerModal(b); return; }
        if (act === "passbook") { openPassbookModal(b); return; }
        if (act === "receipt") { openDigitalReceiptModal(b, ledger, activeYm); return; }
        if (act === "vachan") { openVachanChitthiModal(b, ledger); return; }
        if (act === "docs") { openDocsModal(b); return; }
        if (act === "foreclose") { openForeclosureModal(b); return; }
        if (act === "close-acc") {
          openForeclosureModal(b);
          return;
        }
        if (act === "reopen") {
          await runLocked(async () => {
            const ok = await openConfirmDialog({
              title: "खाते पुन्हा सुरू करा",
              message: `'${b.name}' चे बंद खाते पुन्हा Active करायचे का?`,
              confirmText: "हो, Active करा"
            });
            if (!ok) return;
            await reopenAccount(uid, getLiveB(), email);
            showToast("🔓 खाते पुन्हा सुरू झाले.", "ok");
          });
          return;
        }
        if (act === "soft-del") {
          await runLocked(async () => {
            const ok = await openConfirmDialog({
              title: "Recycle Bin मध्ये पाठवा",
              message: `'${b.name}' यांना Recycle Bin मध्ये पाठवायचे का? (तुम्ही नंतर Restore करू शकता.)`,
              confirmText: "हो, पाठवा",
              danger: true
            });
            if (!ok) return;
            await softDeleteBorrower(uid, getLiveB(), email);
            openCardId = null;
            showToast("🗑️ खाते Recycle Bin मध्ये गेले.", "ok");
          });
          return;
        }
      } catch (err) {
        showToast("❌ " + (err?.message || "एरर आला"), "err");
      }
      return;
    }

    const front = ev.target.closest("[data-toggle-card]");
    if (front) {
      const id = front.getAttribute("data-toggle-card");
      openCardId = openCardId === id ? null : id;
      renderBorrowersSection(listEl.parentElement, true);
    }
  };
}

// डॅशबोर्डवरून थेट विशिष्ट ग्राहकाच्या कार्डवर उडी मारण्यासाठी
export function jumpToBorrowerCard(containerEl, borrowerId) {
  const st = getState();
  const target = (st.borrowers || []).find((x) => x && x.id === borrowerId);
  const accMode = target && (target.accountStatus === "closed" || target.isClosed) ? "closed" : "active";
  openCardId = borrowerId;
  activeTabByCard.set(borrowerId, "ledger");
  updateFilters({ search: "", status: "all", job: "all", account: accMode });
  renderBorrowersSection(containerEl, true);
  setTimeout(() => {
    const card = containerEl?.querySelector(`[data-card-id="${borrowerId}"]`);
    if (card) card.scrollIntoView({ behavior: "smooth", block: "center" });
  }, 90);
}

// =========================================================================
// ३. स्मार्ट वायदा Modal (कॅलेंडर Date Picker + झटपट बटणे + इतिहास Edit/Delete)
// =========================================================================
function openPromiseModal(b, ledger, initialEditId = null) {
  let localList = getUnifiedPromises(b);
  let editingId = null;
  let selDate = getIstTodayIso(0);
  let selAmt = ledger.totalPayable > 0 ? String(ledger.totalPayable) : "";
  let selNote = "";

  if (initialEditId) {
    const found = localList.find((x) => x.id === initialEditId);
    if (found) {
      editingId = found.id;
      selDate = found.date;
      selAmt = found.amount > 0 ? String(found.amount) : "";
      selNote = found.note || "";
    }
  }

  const sortLocal = (arr) => {
    const todayIso = getIstTodayIso(0);
    const up = arr.filter((p) => p.status !== "done" && p.date >= todayIso).sort((a, c) => a.date.localeCompare(c.date));
    const exp = arr.filter((p) => p.status !== "done" && p.date < todayIso).sort((a, c) => c.date.localeCompare(a.date));
    const dn = arr.filter((p) => p.status === "done").sort((a, c) => c.date.localeCompare(a.date));
    return [...up, ...exp, ...dn];
  };

  const renderInner = () => {
    const st = getState();
    const hide = st.ui.hideAmounts;
    const todayIso = getIstTodayIso(0);
    const tmrIso = getIstTodayIso(1);
    const plus3Iso = getIstTodayIso(3);
    const plus7Iso = getIstTodayIso(7);
    const ordered = sortLocal(localList);
    const activeCardProm = pickCardPromise(ordered);

    const listHtml = ordered.length
      ? ordered.map((p) => {
          const bm = getPromiseBadgeMeta(p);
          const isExpired = p.status !== "done" && p.date < todayIso;
          const isEditing = editingId === p.id;
          return `
            <div class="meta-box row-between" style="margin-bottom:6px; padding:7px 9px; ${isEditing ? "border:1.5px solid var(--accent);" : p.status === "done" ? "opacity:0.55;" : isExpired ? "border-left:3px solid var(--danger); opacity:0.85;" : "border-left:3px solid var(--accent);"}">
              <div style="min-width:0;">
                <div class="row" style="gap:5px; flex-wrap:wrap; align-items:center;">
                  <strong style="font-size:0.83rem;">📅 ${esc(fmtDateShort(p.date))}</strong>
                  <span class="badge ${bm.cls}" style="font-size:0.65rem;">${esc(bm.text)}</span>
                  ${p.amount > 0 ? `<span class="badge" style="font-size:0.65rem;">${formatRupeesInr(p.amount, hide)}</span>` : ""}
                </div>
                ${p.note ? `<div class="muted" style="font-size:0.69rem; margin-top:2px;">${esc(p.note)}</div>` : ""}
              </div>
              <div class="row" style="gap:4px; flex-shrink:0;">
                <button type="button" class="primary xs" data-pm-edit="${esc(p.id)}" title="बदला">✏️</button>
                <button type="button" class="${p.status === "done" ? "primary" : "success"} xs" data-pm-toggle="${esc(p.id)}" title="${p.status === "done" ? "पुन्हा सुरू" : "पूर्ण"}">${p.status === "done" ? "↺" : "✓"}</button>
                <button type="button" class="danger xs" data-pm-del="${esc(p.id)}" title="डिलीट">🗑️</button>
              </div>
            </div>
          `;
        }).join("")
      : `<div class="muted" style="text-align:center; padding:14px;">अजून कोणताही वायदा नोंदवलेला नाही.</div>`;

    const html = `
      <div class="modal-head">
        <div>
          <h3>📅 वायदा व्यवस्थापन — ${esc(b.name)}</h3>
          <div class="muted" style="font-size:0.7rem;">
            कार्डवर दिसणारी तारीख: <strong>${activeCardProm ? esc(fmtDateShort(activeCardProm.date)) : "नाही"}</strong>${activeCardProm?.isOverdue ? ` <span class="err">(मुदत संपली)</span>` : ""}
          </div>
        </div>
        <button type="button" class="sm" id="pmCloseBtn">✕ बंद</button>
      </div>

      <div class="meta-box" style="margin-bottom:9px;">
        <div class="row-between" style="margin-bottom:6px;">
          <strong style="font-size:0.78rem;">${editingId ? "✏️ वायदा तारीख एडिट करा" : "➕ नवीन वायदा जोडा"}</strong>
          ${editingId ? `<button type="button" class="xs" id="pmCancelEditBtn">रद्द करा</button>` : ""}
        </div>

        <div class="row" style="gap:6px; align-items:center; margin-bottom:7px;">
          <button type="button" class="xs" id="pmPrevDayBtn" title="आधीचा दिवस">◀</button>
          <input type="date" id="pmDateInp" value="${esc(selDate)}" style="flex:1; min-width:0; padding:6px 8px; border-radius:8px; border:1px solid rgba(148,163,184,0.35); background:rgba(15,23,42,0.25); color:inherit; color-scheme:dark; font-weight:700; font-size:0.84rem;" />
          <button type="button" class="xs" id="pmNextDayBtn" title="पुढचा दिवस">▶</button>
        </div>

        <div class="row" style="gap:5px; margin-bottom:8px; flex-wrap:wrap;">
          <button type="button" class="${selDate === todayIso ? "primary" : ""} xs" data-pm-quick="${esc(todayIso)}">आज</button>
          <button type="button" class="${selDate === tmrIso ? "primary" : ""} xs" data-pm-quick="${esc(tmrIso)}">उद्या</button>
          <button type="button" class="${selDate === plus3Iso ? "primary" : ""} xs" data-pm-quick="${esc(plus3Iso)}">+३ दिन</button>
          <button type="button" class="${selDate === plus7Iso ? "primary" : ""} xs" data-pm-quick="${esc(plus7Iso)}">+७ दिन</button>
        </div>

        <div class="grid-2" style="gap:7px; margin-bottom:8px;">
          <div class="field">
            <label>वायदा रक्कम (₹)</label>
            <input type="number" id="pmAmtInp" min="0" step="1" value="${esc(selAmt)}" placeholder="पर्यायी" />
          </div>
          <div class="field">
            <label>टीप (Note)</label>
            <input type="text" id="pmNoteInp" value="${esc(selNote)}" placeholder="उदा. पगार झाल्यावर देणार" />
          </div>
        </div>

        <button type="button" class="success sm" style="width:100%;" id="pmSaveBtn">
          ${editingId ? `💾 ${esc(fmtDateShort(selDate))} अपडेट करा` : `💾 ${esc(fmtDateShort(selDate))} वायदा सेव्ह करा`}
        </button>
      </div>

      <div style="font-size:0.75rem; font-weight:800; margin-bottom:6px;">📋 सर्व वायदे व इतिहास (${ordered.length})</div>
      <div style="max-height:34vh; overflow-y:auto;">${listHtml}</div>
    `;

    openModal("promiseModal", html, {
      maxWidth: "520px",
      onAfterRender: (card) => {
        const syncInputs = () => {
          selAmt = card.querySelector("#pmAmtInp")?.value ?? selAmt;
          selNote = card.querySelector("#pmNoteInp")?.value ?? selNote;
        };

        card.querySelector("#pmCloseBtn")?.addEventListener("click", () => closeModal("promiseModal"));

        card.querySelector("#pmCancelEditBtn")?.addEventListener("click", () => {
          editingId = null;
          selDate = getIstTodayIso(0);
          selAmt = ledger.totalPayable > 0 ? String(ledger.totalPayable) : "";
          selNote = "";
          renderInner();
        });

        card.querySelector("#pmPrevDayBtn")?.addEventListener("click", () => {
          syncInputs();
          selDate = pmShiftIsoDate(selDate, -1);
          renderInner();
        });

        card.querySelector("#pmNextDayBtn")?.addEventListener("click", () => {
          syncInputs();
          selDate = pmShiftIsoDate(selDate, 1);
          renderInner();
        });

        card.querySelector("#pmDateInp")?.addEventListener("change", (ev) => {
          syncInputs();
          const p = parseStrictDate(ev.target.value);
          if (p.valid) {
            selDate = p.iso;
            renderInner();
          }
        });

        card.querySelectorAll("[data-pm-quick]").forEach((btn) => {
          btn.addEventListener("click", () => {
            syncInputs();
            const qd = btn.getAttribute("data-pm-quick");
            if (qd) {
              selDate = qd;
              renderInner();
            }
          });
        });

        card.querySelector("#pmSaveBtn")?.addEventListener("click", async (ev) => {
          const saveBtn = ev.currentTarget;
          if (saveBtn?.disabled) return;
          const curSt = getState();
          const uid = curSt.user?.uid;
          if (!uid) return;
          const liveB = (curSt.borrowers || []).find((x) => x && x.id === b.id) || b;
          syncInputs();
          const picked = parseStrictDate(card.querySelector("#pmDateInp")?.value || selDate);
          if (!picked.valid) {
            showToast("कृपया वैध वायदा तारीख निवडा.", "err");
            return;
          }
          const amtNum = Math.max(0, Number(selAmt || 0));
          const noteTxt = String(selNote || "").trim();

          let nextList;
          if (editingId) {
            nextList = localList.map((p) =>
              p.id === editingId ? { ...p, date: picked.iso, amount: amtNum, note: noteTxt } : p
            );
          } else {
            nextList = [
              ...localList,
              { id: `pr_${Date.now()}`, date: picked.iso, amount: amtNum, note: noteTxt, status: "pending" }
            ];
          }

          if (saveBtn) saveBtn.disabled = true;
          try {
            await saveUnifiedPromises(uid, liveB, nextList, { userEmail: curSt.user.email });
            localList = nextList;
            const wasEdit = Boolean(editingId);
            editingId = null;
            selDate = getIstTodayIso(0);
            selAmt = ledger.totalPayable > 0 ? String(ledger.totalPayable) : "";
            selNote = "";
            showToast(wasEdit ? `✅ वायदा ${fmtDateShort(picked.iso)} अपडेट झाला!` : `✅ नवीन वायदा ${fmtDateShort(picked.iso)} सेव्ह झाला!`, "ok");
            renderInner();
          } catch (err) {
            showToast("❌ वायदा सेव्ह एरर: " + (err?.message || "अज्ञात एरर"), "err");
          } finally {
            if (saveBtn) saveBtn.disabled = false;
          }
        });

        card.querySelectorAll("[data-pm-edit]").forEach((btn) => {
          btn.addEventListener("click", () => {
            const pid = btn.getAttribute("data-pm-edit");
            const hit = localList.find((x) => x.id === pid);
            if (!hit) return;
            editingId = hit.id;
            selDate = hit.date;
            selAmt = hit.amount > 0 ? String(hit.amount) : "";
            selNote = hit.note || "";
            renderInner();
          });
        });

        card.querySelectorAll("[data-pm-toggle]").forEach((btn) => {
          btn.addEventListener("click", async () => {
            if (btn.disabled) return;
            const curSt = getState();
            const uid = curSt.user?.uid;
            const pid = btn.getAttribute("data-pm-toggle");
            if (!uid || !pid) return;
            const liveB = (curSt.borrowers || []).find((x) => x && x.id === b.id) || b;
            const nextList = localList.map((p) => (p.id === pid ? { ...p, status: p.status === "done" ? "pending" : "done" } : p));
            btn.disabled = true;
            try {
              await saveUnifiedPromises(uid, liveB, nextList, { userEmail: curSt.user.email });
              localList = nextList;
              renderInner();
            } catch (err) {
              showToast("❌ एरर: " + (err?.message || "अज्ञात एरर"), "err");
            } finally {
              btn.disabled = false;
            }
          });
        });

        card.querySelectorAll("[data-pm-del]").forEach((btn) => {
          btn.addEventListener("click", async () => {
            if (btn.disabled) return;
            const curSt = getState();
            const uid = curSt.user?.uid;
            const pid = btn.getAttribute("data-pm-del");
            if (!uid || !pid) return;
            if (!await openConfirmDialog({ title: "वायदा काढा", message: "हा वायदा काढून टाकायचा का?", confirmText: "हो, काढा", danger: true })) return;
            const liveB = (getState().borrowers || []).find((x) => x && x.id === b.id) || b;
            const nextList = localList.filter((p) => p.id !== pid);
            btn.disabled = true;
            try {
              await saveUnifiedPromises(uid, liveB, nextList, { userEmail: curSt.user.email });
              localList = nextList;
              if (editingId === pid) editingId = null;
              showToast("🗑️ वायदा काढला.", "ok");
              renderInner();
            } catch (err) {
              showToast("❌ एरर: " + (err?.message || "अज्ञात एरर"), "err");
            } finally {
              btn.disabled = false;
            }
          });
        });
      }
    });
  };

  renderInner();
}

// =========================================================================
// ४. मागील बाकी महिने Modal (Atomic + Conflict Guard + Audit Log सहित)
// =========================================================================
function openManualPastDueModal(b, ledger, activeYm) {
  const defaultYm = prevYm(activeYm || getIstCurrentYm());
  const [defYStr, defMStr] = defaultYm.split("-");
  let selYear = parseInt(defYStr, 10) || getIstParts().year;
  let selMonth = defMStr || "01";

  const localDues = { ...(b.customPastDues || {}) };
  const getLiveBorrower = () => (getState().borrowers || []).find((x) => x && x.id === b.id) || b;

  const renderInner = () => {
    const st = getState();
    const hide = st.ui.hideAmounts;
    const curYear = getIstParts().year;

    const validEntries = Object.entries(localDues)
      .filter(([k, v]) => /^\d{4}-\d{2}$/.test(k) && toPaise(v || 0) > 0n)
      .sort(([a], [c]) => a.localeCompare(c));

    const existingYears = validEntries.map(([k]) => parseInt(k.slice(0, 4), 10)).filter(Boolean);
    const minY = Math.min(2020, selYear, ...existingYears);
    const maxY = Math.max(curYear + 1, selYear, ...existingYears);

    const yearOptionsHtml = [];
    for (let y = maxY; y >= minY; y--) {
      yearOptionsHtml.push(`<option value="${y}" ${y === selYear ? "selected" : ""}>${y}</option>`);
    }

    const monthOptionsHtml = MONTHS_MR.map((mName, idx) => {
      const mVal = String(idx + 1).padStart(2, "0");
      const mKey = `${selYear}-${mVal}`;
      const hasVal = toPaise(localDues[mKey] || 0) > 0n;
      return `<option value="${mVal}" ${mVal === selMonth ? "selected" : ""}>${mName} (${mVal})${hasVal ? " ✓" : ""}</option>`;
    }).join("");

    const selYm = `${selYear}-${selMonth}`;
    const existingAmtP = toPaise(localDues[selYm] || 0);
    const inputVal = existingAmtP > 0n ? paiseToRupees(existingAmtP) : (ledger.monthlyInterest || "");

    const totalManualP = validEntries.reduce((acc, [, v]) => acc + toPaise(v || 0), 0n);

    const listHtml = validEntries.length
      ? validEntries.map(([ymKey, amt]) => `
          <div class="meta-box row-between" style="margin-bottom:6px; padding:7px 9px; border-left:3px solid var(--warn);">
            <div>
              <strong style="font-size:0.84rem;">📅 ${esc(fmtYmMr(ymKey))}</strong>
              <div class="muted" style="font-size:0.68rem;">मॅन्युअल बाकी नोंद (${esc(ymKey)})</div>
            </div>
            <div class="row" style="gap:5px; align-items:center;">
              <strong class="err" style="font-size:0.88rem; margin-right:3px;">${formatRupeesInr(amt, hide)}</strong>
              <button type="button" class="primary xs" data-mpd-edit="${esc(ymKey)}" title="बदला">✏️</button>
              <button type="button" class="danger xs" data-mpd-del="${esc(ymKey)}" title="काढा">🗑️</button>
            </div>
          </div>
        `).join("")
      : `<div class="muted" style="text-align:center; padding:14px;">अजून कोणतीही मॅन्युअल मागील बाकी नोंदवलेली नाही.</div>`;

    const html = `
      <div class="modal-head">
        <div>
          <h3>📅 मागील बाकी महिने — ${esc(b.name)}</h3>
          <div class="muted" style="font-size:0.7rem;">एकूण मॅन्युअल बाकी: <strong class="err">${hide ? "₹••••" : formatPaiseInr(totalManualP)}</strong> (${validEntries.length} महिने)</div>
        </div>
        <button type="button" class="sm" id="mpdCloseBtn">✕ बंद</button>
      </div>

      <div class="meta-box" style="margin-bottom:9px;">
        <div class="grid-2" style="gap:8px; margin-bottom:8px;">
          <div class="field">
            <label>वर्ष (Year)</label>
            <select id="mpdYearSel">${yearOptionsHtml.join("")}</select>
          </div>
          <div class="field">
            <label>महिना (Month)</label>
            <select id="mpdMonthSel">${monthOptionsHtml}</select>
          </div>
        </div>

        <div class="field" style="margin-bottom:8px;">
          <label>${esc(fmtYmMr(selYm))} — मागील बाकी व्याज (₹)</label>
          <input type="number" id="mpdAmtInp" min="1" step="0.01" value="${esc(inputVal)}" placeholder="उदा. ${esc(ledger.monthlyInterest || 1000)}" />
          <div class="muted" style="font-size:0.67rem; margin-top:3px;">
            ${existingAmtP > 0n
              ? `सध्या नोंदवलेली रक्कम: <strong class="err">${formatPaiseInr(existingAmtP)}</strong> (नवीन रक्कम टाकून अपडेट करा)`
              : `मासिक व्याज: ${formatRupeesInr(ledger.monthlyInterest, hide)} • हवी ती बाकी रक्कम टाका`}
          </div>
        </div>

        <button type="button" class="success sm" style="width:100%;" id="mpdSaveBtn">
          ${existingAmtP > 0n ? `💾 ${esc(fmtYmMr(selYm))} बाकी अपडेट करा` : `➕ ${esc(fmtYmMr(selYm))} बाकी सेव्ह करा`}
        </button>
      </div>

      <div style="font-size:0.75rem; font-weight:800; margin-bottom:6px;">📋 नोंदवलेला मागील बाकी तपशील</div>
      <div style="max-height:36vh; overflow-y:auto;">${listHtml}</div>
    `;

    openModal("manualPastDueModal", html, {
      maxWidth: "520px",
      onAfterRender: (card) => {
        card.querySelector("#mpdCloseBtn")?.addEventListener("click", () => closeModal("manualPastDueModal"));

        card.querySelector("#mpdYearSel")?.addEventListener("change", (ev) => {
          selYear = parseInt(ev.target.value, 10) || curYear;
          renderInner();
        });

        card.querySelector("#mpdMonthSel")?.addEventListener("change", (ev) => {
          selMonth = ev.target.value || "01";
          renderInner();
        });

        card.querySelector("#mpdSaveBtn")?.addEventListener("click", async (ev) => {
          const saveBtn = ev.currentTarget;
          if (saveBtn?.disabled) return;
          const curSt = getState();
          const uid = curSt.user?.uid;
          if (!uid) return;
          const amtNum = Number(card.querySelector("#mpdAmtInp")?.value || 0);
          if (saveBtn) saveBtn.disabled = true;
          try {
            const savedAmt = await saveManualPastDue(uid, getLiveBorrower(), selYm, amtNum, curSt.user.email);
            localDues[selYm] = savedAmt;
            showToast(`✅ ${fmtYmMr(selYm)} ची बाकी ₹${savedAmt.toLocaleString("en-IN")} सुरक्षित सेव्ह झाली!`, "ok");
            renderInner();
          } catch (err) {
            showToast("❌ " + (err?.message || "सेव्ह एरर"), "err");
          } finally {
            if (saveBtn) saveBtn.disabled = false;
          }
        });

        card.querySelectorAll("[data-mpd-edit]").forEach((btn) => {
          btn.addEventListener("click", () => {
            const ymKey = btn.getAttribute("data-mpd-edit");
            if (!ymKey) return;
            const [yS, mS] = ymKey.split("-");
            selYear = parseInt(yS, 10) || curYear;
            selMonth = mS || "01";
            renderInner();
            setTimeout(() => document.getElementById("mpdAmtInp")?.focus(), 40);
          });
        });

        card.querySelectorAll("[data-mpd-del]").forEach((btn) => {
          btn.addEventListener("click", async () => {
            if (btn.disabled) return;
            const ymKey = btn.getAttribute("data-mpd-del");
            const curSt = getState();
            const uid = curSt.user?.uid;
            if (!ymKey || !uid) return;
            if (!await openConfirmDialog({ title: "बाकी नोंद काढा", message: `${fmtYmMr(ymKey)} ची मॅन्युअल बाकी नोंद काढून टाकायची का?`, confirmText: "हो, काढा", danger: true })) return;
            btn.disabled = true;
            try {
              await deleteManualPastDue(uid, getLiveBorrower(), ymKey, curSt.user.email);
              delete localDues[ymKey];
              showToast(`🗑️ ${fmtYmMr(ymKey)} ची बाकी नोंद काढली.`, "ok");
              renderInner();
            } catch (err) {
              showToast("❌ " + (err?.message || "डिलीट एरर"), "err");
            } finally {
              btn.disabled = false;
            }
          });
        });
      }
    });
  };

  renderInner();
}

// =========================================================================
// ५. नवीन ग्राहक / Edit / Passbook / Offline UPI QR Receipt / Docs / Drill Modals
// =========================================================================
export function openAddBorrowerModal() {
  const st = getState();
  const defRate = st.settings?.defaultRate ?? 2;
  const html = `
    <div class="modal-head">
      <h3>➕ नवीन ग्राहक / कर्ज नोंद</h3>
      <button type="button" class="sm" id="abCloseBtn">✕ बंद</button>
    </div>
    <div class="grid-3">
      <div class="field"><label>ग्राहकाचे नाव *</label><input type="text" id="abName" placeholder="पूर्ण नाव" /></div>
      <div class="field"><label>मोबाईल नंबर</label><input type="tel" id="abMob" placeholder="10 अंकी नंबर" /></div>
      <div class="field"><label>एकूण मुद्दल (₹) *</label><input type="number" id="abPrin" min="1" placeholder="उदा. 50000" /></div>
      <div class="field"><label>व्याज दर (%)</label><input type="number" id="abRate" step="0.01" value="${esc(defRate)}" /></div>
      <div class="field"><label>दर कालावधी</label><select id="abPer"><option value="monthly">मासिक</option><option value="daily">दैनिक</option><option value="yearly">वार्षिक (365)</option></select></div>
      <div class="field"><label>व्याज पद्धत</label><select id="abType"><option value="reducing">Reducing</option><option value="flat">Flat</option></select></div>
      <div class="field"><label>मुद्दल तारीख</label><input type="date" id="abDate" value="${getIstTodayIso()}" /></div>
      <div class="field"><label>हिशोब सुरू महिना</label><input type="month" id="abYm" value="${getIstCurrentYm()}" /></div>
      <div class="field"><label>व्याज तारीख (1-31)</label><input type="number" id="abDay" min="1" max="31" placeholder="उदा. 5" /></div>
      <div class="field"><label>सुरुवातीची मागील बाकी (₹)</label><input type="number" id="abDue" min="0" placeholder="0" /></div>
      <div class="field"><label>जामीनदार</label><input type="text" id="abGuar" placeholder="जामीनदार नाव" /></div>
      <div class="field"><label>नोकरी प्रकार</label><select id="abJob"><option value="">निवडा</option><option value="govt">सरकारी</option><option value="private">खाजगी</option><option value="business">व्यवसाय</option></select></div>
      <div class="field"><label>कंपनी / विभाग</label><input type="text" id="abDept" placeholder="उदा. BMC / Police" /></div>
      <div class="field"><label>वायदा तारीख १</label><input type="date" id="abP1" /></div>
      <div class="field"><label>विलंब दंड (₹/दिन)</label><input type="number" id="abLate" value="0" min="0" /></div>
    </div>
    <div class="field" style="margin-top:8px;"><label>टीप (Note)</label><textarea id="abNote" rows="2"></textarea></div>
    <button type="button" id="abSaveBtn" class="success" style="width:100%; margin-top:10px;">💾 ग्राहक खाते जोडा</button>
  `;

  openModal("addBorrowerModal", html, {
    onAfterRender: (card) => {
      card.querySelector("#abCloseBtn")?.addEventListener("click", () => closeModal("addBorrowerModal"));
      card.querySelector("#abSaveBtn")?.addEventListener("click", async (ev) => {
        const saveBtn = ev.currentTarget;
        if (saveBtn?.disabled) return;
        const curSt = getState();
        if (!curSt.user) return;
        if (saveBtn) saveBtn.disabled = true;
        try {
          const addRes = await addBorrower(curSt.user.uid, {
            name: card.querySelector("#abName").value,
            mobile: card.querySelector("#abMob").value,
            principal: card.querySelector("#abPrin").value,
            rate: card.querySelector("#abRate").value,
            ratePeriod: card.querySelector("#abPer").value,
            interestType: card.querySelector("#abType").value,
            loanDate: card.querySelector("#abDate").value,
            startYm: card.querySelector("#abYm").value,
            interestDay: card.querySelector("#abDay").value,
            customDue: card.querySelector("#abDue").value,
            guarantor: card.querySelector("#abGuar").value,
            jobType: card.querySelector("#abJob").value,
            companyDept: card.querySelector("#abDept").value,
            promiseDate1: card.querySelector("#abP1").value,
            lateFeePerDay: card.querySelector("#abLate").value,
            note: card.querySelector("#abNote").value
          }, curSt.user.email);
          closeModal("addBorrowerModal");
          showToast(addRes?.status === "queued_offline" ? "📴 ऑफलाइन: नवीन खाते रांगेत सुरक्षित जतन!" : "✅ नवीन ग्राहक खाते जोडले गेले!", "ok");
        } catch (err) {
          showToast("❌ " + err.message, "err");
        } finally {
          if (saveBtn) saveBtn.disabled = false;
        }
      });
    }
  });
}

export function openEditBorrowerModal(b) {
  const curFixedInt = b.fixedMonthlyInterest !== undefined && b.fixedMonthlyInterest !== null && b.fixedMonthlyInterest !== ""
    ? b.fixedMonthlyInterest
    : (b.fixedInterest || 0);
  const openingBaseline = b.v17OpeningPrincipal !== undefined && b.v17OpeningPrincipal !== null && b.v17OpeningPrincipal !== ""
    ? b.v17OpeningPrincipal
    : (b.originalPrincipal ?? b.principal ?? 0);

  const html = `
    <div class="modal-head">
      <h3>✏️ माहिती Edit — ${esc(b.name)}</h3>
      <button type="button" class="sm" id="ebCloseBtn">✕ बंद</button>
    </div>
    <div class="grid-3">
      <div class="field"><label>नाव *</label><input type="text" id="ebName" value="${esc(b.name || "")}" /></div>
      <div class="field"><label>मोबाईल</label><input type="tel" id="ebMob" value="${esc(b.mobile || "")}" /></div>
      <div class="field"><label>सध्याचे मुद्दल (₹)</label><input type="number" min="0" step="0.01" id="ebPrin" value="${esc(b.principal || 0)}" /></div>
      <div class="field"><label>मूळ मुद्दल (₹)</label><input type="number" min="0" step="0.01" id="ebOrig" value="${esc(openingBaseline)}" /></div>
      <div class="field"><label>व्याज दर (%)</label><input type="number" min="0" step="0.01" id="ebRate" value="${esc(b.rate || 0)}" /></div>
      <div class="field"><label>दर कालावधी</label><select id="ebPer"><option value="monthly" ${(b.ratePeriod || "monthly") === "monthly" ? "selected" : ""}>मासिक</option><option value="daily" ${b.ratePeriod === "daily" ? "selected" : ""}>दैनिक</option><option value="yearly" ${b.ratePeriod === "yearly" ? "selected" : ""}>वार्षिक (365)</option></select></div>
      <div class="field"><label>व्याज पद्धत</label><select id="ebType"><option value="reducing" ${(b.interestType || "reducing") === "reducing" ? "selected" : ""}>Reducing</option><option value="flat" ${b.interestType === "flat" ? "selected" : ""}>Flat</option></select></div>
      <div class="field"><label>निश्चित व्याज (₹ • 0 = % दर)</label><input type="number" min="0" id="ebFix" value="${esc(curFixedInt)}" /></div>
      <div class="field"><label>मुद्दल तारीख</label><input type="date" id="ebDate" value="${esc(b.loanDate || "")}" /></div>
      <div class="field"><label>सुरू महिना</label><input type="month" id="ebYm" value="${esc(b.startYm || "")}" /></div>
      <div class="field"><label>व्याज तारीख (1-31)</label><input type="number" id="ebDay" min="1" max="31" value="${esc(b.interestDay || "")}" /></div>
      <div class="field"><label>जामीनदार</label><input type="text" id="ebGuar" value="${esc(b.guarantor || "")}" /></div>
      <div class="field"><label>नोकरी</label><select id="ebJob"><option value="">निवडा</option><option value="govt" ${b.jobType === "govt" ? "selected" : ""}>सरकारी</option><option value="private" ${b.jobType === "private" ? "selected" : ""}>खाजगी</option><option value="business" ${b.jobType === "business" ? "selected" : ""}>व्यवसाय</option></select></div>
      <div class="field"><label>कंपनी / विभाग</label><input type="text" id="ebDept" value="${esc(b.companyDept || "")}" /></div>
      <div class="field"><label>रिटायरमेंट तारीख</label><input type="date" id="ebRet" value="${esc(b.retirementDate || "")}" /></div>
      <div class="field"><label>विलंब दंड (₹/दिन)</label><input type="number" min="0" id="ebLate" value="${esc(b.lateFeePerDay || 0)}" /></div>
    </div>
    <div class="field" style="margin-top:8px;"><label>टीप</label><textarea id="ebNote" rows="2">${esc(b.note || "")}</textarea></div>
    <button type="button" id="ebSaveBtn" class="success" style="width:100%; margin-top:10px;">💾 बदल सेव्ह करा</button>
  `;

  openModal("editBorrowerModal", html, {
    onAfterRender: (card) => {
      card.querySelector("#ebCloseBtn")?.addEventListener("click", () => closeModal("editBorrowerModal"));
      card.querySelector("#ebSaveBtn")?.addEventListener("click", async (ev) => {
        const saveBtn = ev.currentTarget;
        if (saveBtn?.disabled) return;
        const curSt = getState();
        if (!curSt.user) return;
        const liveB = (curSt.borrowers || []).find((x) => x && x.id === b.id) || b;

        const rawPrin = card.querySelector("#ebPrin").value.trim();
        const rawOrig = card.querySelector("#ebOrig").value.trim();
        const nextPrin = rawPrin === "" ? NaN : Number(rawPrin);
        const nextOrig = rawOrig === "" ? Number(openingBaseline || 0) : Number(rawOrig);
        if (!Number.isFinite(nextPrin) || nextPrin < 0) {
          showToast("सध्याचे मुद्दल वैध (>= 0) असणे आवश्यक आहे.", "err");
          return;
        }
        if (!Number.isFinite(nextOrig) || nextOrig < 0) {
          showToast("मूळ मुद्दल वैध (>= 0) असणे आवश्यक आहे.", "err");
          return;
        }

        const patch = {
          name: card.querySelector("#ebName").value.trim(),
          mobile: cleanMobile(card.querySelector("#ebMob").value),
          principal: nextPrin,
          originalPrincipal: nextOrig,
          rate: Number(card.querySelector("#ebRate").value || 0),
          ratePeriod: card.querySelector("#ebPer").value || "monthly",
          interestType: card.querySelector("#ebType").value || "reducing",
          fixedMonthlyInterest: Math.max(0, Number(card.querySelector("#ebFix").value || 0)),
          loanDate: card.querySelector("#ebDate").value || "",
          startYm: card.querySelector("#ebYm").value || liveB.startYm,
          interestDay: Number(card.querySelector("#ebDay").value || 0),
          guarantor: card.querySelector("#ebGuar").value.trim(),
          jobType: card.querySelector("#ebJob").value || "",
          companyDept: card.querySelector("#ebDept").value.trim(),
          retirementDate: card.querySelector("#ebRet").value || "",
          lateFeePerDay: Math.max(0, Number(card.querySelector("#ebLate").value || 0)),
          note: card.querySelector("#ebNote").value.trim()
        };
        if (nextOrig !== Number(openingBaseline || 0)) {
          patch.v17OpeningPrincipal = nextOrig;
        }

        if (saveBtn) saveBtn.disabled = true;
        try {
          await updateBorrower(curSt.user.uid, liveB, patch, { saveVersion: true, userEmail: curSt.user.email });
          closeModal("editBorrowerModal");
          showToast("✅ माहिती सेव्ह झाली!", "ok");
        } catch (err) {
          showToast("❌ " + err.message, "err");
        } finally {
          if (saveBtn) saveBtn.disabled = false;
        }
      });
    }
  });
}

// कोणतीही तारीख किंवा UTC Timestamp अचूक IST तारखेत (YYYY-MM-DD) रूपांतरित करा
function pbToIstIso(val) {
  if (!val) return "";
  try {
    if (typeof val === "object") {
      if (typeof val.toDate === "function") return getIstParts(val.toDate()).isoDate;
      if (typeof val.seconds === "number") return getIstParts(new Date(val.seconds * 1000)).isoDate;
    }
    if (typeof val === "number" && val > 100000000000) return getIstParts(new Date(val)).isoDate;
    const s = String(val).trim();
    if (!s) return "";
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
    if (s.includes("T") || s.endsWith("Z")) {
      const d = new Date(s);
      if (!Number.isNaN(d.getTime())) return getIstParts(d).isoDate;
    }
    const m = s.match(/^(\d{4}-\d{2}-\d{2})/);
    if (m) return m[1];
  } catch (_) {}
  return "";
}

// Passbook साठी सर्व नोंदी, Auto-Fix सुरुवातीचे मुद्दल आणि BigInt बेरीज तयार करा (Read-Only + Reversal सपोर्ट)
function buildPassbookData(b, activeYm) {
  const ledger = computeBorrowerLedger(b, activeYm);
  const events = [];

  let extraCashP = 0n;
  let compoundP = 0n;
  let totalRedP = 0n;
  let interestCashP = 0n;
  let interestWalletP = 0n;

  const seenPrinKeys = new Set();
  (Array.isArray(b.extraPrincipals) ? b.extraPrincipals : []).forEach((x) => {
    if (!x) return;
    const amtP = toPaise(x.amount || 0);
    if (amtP <= 0n) return;
    const isComp = Boolean(x.isCompound || String(x.note || "").includes("चक्रवाढ"));
    if (isComp) compoundP += amtP;
    else extraCashP += amtP;
    const dIso = pbToIstIso(x.date) || "";
    seenPrinKeys.add(`ADD|${dIso}|${amtP}`);

    events.push({
      category: "principal",
      orderRank: 1,
      date: dIso,
      sortTs: String(x.date || ""),
      title: isComp ? "चक्रवाढ मुद्दल" : "अतिरिक्त मुद्दल",
      tag: isComp ? "🔁 चक्रवाढ (रोख नाही)" : "➕ मुद्दल वाढ",
      subNote: x.note || "",
      isNonCash: isComp,
      pDeltaP: amtP,
      iColP: 0n
    });
  });

  (Array.isArray(b.principalReductions) ? b.principalReductions : []).forEach((x) => {
    if (!x) return;
    const amtP = toPaise(x.amount || 0);
    if (amtP <= 0n) return;
    totalRedP += amtP;
    const dIso = pbToIstIso(x.date) || "";
    seenPrinKeys.add(`SUB|${dIso}|${amtP}`);

    events.push({
      category: "principal",
      orderRank: 1,
      date: dIso,
      sortTs: String(x.date || ""),
      title: "मुद्दल परत",
      tag: "➖ मुद्दल कपात",
      subNote: x.note || "",
      isNonCash: false,
      pDeltaP: -amtP,
      iColP: 0n
    });
  });

  (Array.isArray(b.principalHistory) ? b.principalHistory : []).forEach((x) => {
    if (!x) return;
    const rawP = toPaise(x.delta ?? x.amount ?? 0);
    if (rawP === 0n) return;
    const dIso = pbToIstIso(x.date) || "";
    const absP = rawP < 0n ? -rawP : rawP;
    const isRed = x.type === "SUB" || x.type === "RED" || x.type === "REDUCTION" || rawP < 0n;
    const sig = `${isRed ? "SUB" : "ADD"}|${dIso}|${absP}`;
    if (seenPrinKeys.has(sig)) return;
    seenPrinKeys.add(sig);
    if (isRed) totalRedP += absP;
    else extraCashP += absP;

    events.push({
      category: "principal",
      orderRank: 1,
      date: dIso,
      sortTs: String(x.date || ""),
      title: isRed ? "मुद्दल परत" : "अतिरिक्त मुद्दल",
      tag: isRed ? "➖ मुद्दल कपात" : "➕ मुद्दल वाढ",
      subNote: x.note || "",
      isNonCash: false,
      pDeltaP: isRed ? -absP : absP,
      iColP: 0n
    });
  });

  (Array.isArray(b.paymentHistory) ? b.paymentHistory : []).forEach((x) => {
    if (!x || x.isReversed) return;

    if (x.type === "PAYMENT_REVERSAL") {
      const revP = toPaise(x.reversedAmount || 0);
      const ymLbl = x.ym ? fmtYmShortMr(x.ym) : "";
      events.push({
        category: "interest",
        orderRank: 1,
        date: pbToIstIso(x.date) || "",
        sortTs: String(x.date || ""),
        title: "पेमेंट Reset (रद्द)",
        tag: `↺ रद्द: ${revP > 0n ? formatPaiseInr(revP) : "₹0"}${ymLbl ? ` • ${ymLbl}` : ""}`,
        subNote: x.note || "",
        isNonCash: true,
        pDeltaP: 0n,
        iColP: 0n
      });
      return;
    }

    const amtP = toPaise(x.amount || 0);
    if (amtP <= 0n) return;
    const modeStr = String(x.mode || "Cash").trim();
    const isWallet = modeStr.toLowerCase() === "advance wallet";
    if (isWallet) interestWalletP += amtP;
    else interestCashP += amtP;

    const ymLbl = x.ym ? fmtYmShortMr(x.ym) : "";
    const tagTxt = isWallet
      ? `👛 वॉलेट लागू (रोख नाही)${ymLbl ? ` • ${ymLbl}` : ""}`
      : `💰 ${modeStr}${ymLbl ? ` • ${ymLbl}` : ""}`;

    events.push({
      category: "interest",
      orderRank: 1,
      date: pbToIstIso(x.date) || "",
      sortTs: String(x.date || ""),
      title: x.type === "PAST_DUE_PAID" ? "मागील बाकी जमा" : "व्याज जमा",
      tag: tagTxt,
      subNote: x.note || "",
      isNonCash: isWallet,
      pDeltaP: 0n,
      iColP: amtP
    });
  });

  (Array.isArray(b.receiptCorrections) ? b.receiptCorrections : []).forEach((x) => {
    if (!x || x.isReversed) return;
    const deltaNum = Number(x.delta || 0);
    if (!Number.isFinite(deltaNum) || deltaNum === 0) return;
    const deltaP = deltaNum < 0 ? -toPaise(-deltaNum) : toPaise(deltaNum);
    interestCashP += deltaP;
    if (interestCashP < 0n) interestCashP = 0n;
    const ymLbl = x.ym ? fmtYmShortMr(x.ym) : "";
    events.push({
      category: "interest",
      orderRank: 1,
      date: pbToIstIso(x.correctedAt || x.date) || "",
      sortTs: String(x.correctedAt || x.date || ""),
      title: "पावती दुरुस्ती",
      tag: `📝 ${deltaP >= 0n ? "+" : "-"}${formatPaiseInr(deltaP >= 0n ? deltaP : -deltaP)}${ymLbl ? ` • ${ymLbl}` : ""}`,
      subNote: x.reason || x.note || "",
      isNonCash: false,
      pDeltaP: 0n,
      iColP: deltaP
    });
  });

  const curPrinP = toPaise(b.principal || 0);
  const totalExtraP = extraCashP + compoundP;
  const v17P = (b.v17OpeningPrincipal !== undefined && b.v17OpeningPrincipal !== null && b.v17OpeningPrincipal !== "")
    ? toPaise(b.v17OpeningPrincipal)
    : null;
  const origP = (b.originalPrincipal !== undefined && b.originalPrincipal !== null && b.originalPrincipal !== "")
    ? toPaise(b.originalPrincipal)
    : null;

  let openingP = curPrinP;
  let autoFixed = false;

  if (v17P !== null && v17P >= 0n && (v17P + totalExtraP - totalRedP === curPrinP)) {
    openingP = v17P;
    if (origP !== null && origP !== v17P) autoFixed = true;
  } else if (origP !== null && origP >= 0n && (origP + totalExtraP - totalRedP === curPrinP)) {
    openingP = origP;
  } else if (!ledger.isClosed && (curPrinP - totalExtraP + totalRedP > 0n)) {
    openingP = curPrinP - totalExtraP + totalRedP;
    if (origP !== null && openingP !== origP) autoFixed = true;
  } else {
    openingP = v17P ?? origP ?? curPrinP;
  }

  if (openingP > 0n || b.loanDate || b.createdAt) {
    events.push({
      category: "principal",
      orderRank: 0,
      date: pbToIstIso(b.loanDate || b.createdAt) || "",
      sortTs: String(b.loanDate || b.createdAt || ""),
      title: "कर्ज सुरुवात",
      tag: `🏦 दर: ${Number(b.rate || 0)}% (${ledger.interestType === "flat" ? "Flat" : "Reducing"})`,
      subNote: b.guarantor ? `जामीनदार: ${b.guarantor}` : "",
      isNonCash: false,
      pDeltaP: openingP,
      iColP: 0n
    });
  }

  if (ledger.isClosed && b.settlement) {
    const sAmtP = toPaise(b.settlement.amount || 0);
    events.push({
      category: "principal",
      orderRank: 2,
      date: pbToIstIso(b.settlement.closedAt || b.settlement.date) || "",
      sortTs: String(b.settlement.closedAt || b.settlement.date || ""),
      title: "खाते बंद सेटलमेंट",
      tag: `🔒 एकूण जमा: ${formatPaiseInr(sAmtP)}`,
      subNote: b.settlement.note || "खाते पूर्ण बंद",
      isNonCash: false,
      pDeltaP: 0n,
      iColP: 0n
    });
  }

  events.sort((a, c) => {
    if (a.orderRank === 0 && c.orderRank !== 0) return -1;
    if (c.orderRank === 0 && a.orderRank !== 0) return 1;
    const dCmp = String(a.date || "").localeCompare(String(c.date || ""));
    if (dCmp !== 0) return dCmp;
    if (a.orderRank !== c.orderRank) return a.orderRank - c.orderRank;
    return String(a.sortTs || "").localeCompare(String(c.sortTs || ""));
  });

  let balP = 0n;
  events.forEach((ev) => {
    balP += ev.pDeltaP;
    if (balP < 0n) balP = 0n;
    ev.balAfterP = balP;
  });

  const finalPrincipalP = ledger.isClosed ? 0n : balP;
  const totalInterestP = interestCashP + interestWalletP;

  const pendingIntP = ledger.isClosed ? 0n : ledger.totalPayablePaise;
  const walletBalP = ledger.walletBalancePaise;
  const grossSettleP = finalPrincipalP + pendingIntP;
  const netSettleP = grossSettleP > walletBalP ? grossSettleP - walletBalP : 0n;

  return {
    ledger,
    events,
    autoFixed,
    totals: {
      openingP,
      extraCashP,
      compoundP,
      totalRedP,
      finalPrincipalP,
      interestCashP,
      interestWalletP,
      totalInterestP,
      pendingIntP,
      walletBalP,
      netSettleP
    }
  };
}

function openPassbookModal(b) {
  let pbTab = "all"; // all | principal | interest

  const renderInner = () => {
    try {
      const st = getState();
      const liveB = (st.borrowers || []).find((x) => x && x.id === b.id) || b;
      const activeYm = st.activeYm || getIstCurrentYm();
      const hide = st.ui.hideAmounts;
      const fmtP = (p) => (hide ? "₹••••" : formatPaiseInr(p));

      const data = buildPassbookData(liveB, activeYm);
      const t = data.totals;
      const l = data.ledger;

      const prinEvents = data.events.filter((ev) => ev.category === "principal");
      const intEvents = data.events.filter((ev) => ev.category === "interest");
      const visible = pbTab === "principal" ? prinEvents : pbTab === "interest" ? intEvents : data.events;

      const rowsHtml = visible.length
        ? visible.map((ev) => {
            let pCell = `<span class="muted">-</span>`;
            if (ev.pDeltaP > 0n) {
              const cls = ev.isNonCash ? "warn-text" : "gold-text";
              pCell = `<strong class="${cls}">+${fmtP(ev.pDeltaP)}</strong>`;
            } else if (ev.pDeltaP < 0n) {
              pCell = `<strong class="ok">-${fmtP(-ev.pDeltaP)}</strong>`;
            }

            const iCell = ev.iColP > 0n
              ? `<strong class="${ev.isNonCash ? "purple-text" : "ok"}">+${fmtP(ev.iColP)}</strong>`
              : ev.iColP < 0n
                ? `<strong class="err">-${fmtP(-ev.iColP)}</strong>`
                : `<span class="muted">-</span>`;

            return `
              <tr style="${ev.isNonCash ? "background:rgba(229,169,82,0.06);" : ""}">
                <td style="white-space:nowrap;">${esc(fmtDateShort(ev.date))}</td>
                <td>
                  <strong>${esc(ev.title)}</strong>
                  <div style="font-size:0.67rem; color:${ev.isNonCash ? "var(--warn)" : "var(--accent)"};">${esc(ev.tag)}</div>
                  ${ev.subNote ? `<div class="muted" style="font-size:0.65rem;">${esc(ev.subNote)}</div>` : ""}
                </td>
                <td style="white-space:nowrap;">${pCell}</td>
                <td style="white-space:nowrap;"><strong>${fmtP(ev.balAfterP)}</strong></td>
                <td style="white-space:nowrap;">${iCell}</td>
              </tr>
            `;
          }).join("")
        : `<tr><td colspan="5" class="muted" style="text-align:center; padding:16px;">या विभागात कोणतीही नोंद नाही.</td></tr>`;

      const settleHtml = l.isClosed
        ? `
          <div class="meta-box" style="margin-bottom:8px; border-left:3px solid var(--accent-2);">
            <div class="row-between">
              <div>
                <div style="font-weight:800; font-size:0.78rem;">🔒 खाते बंद (Final Settlement)</div>
                <div class="muted" style="font-size:0.68rem;">दिनांक: ${esc(fmtDateShort(liveB.settlement?.date))}${liveB.settlement?.note ? ` • ${esc(liveB.settlement.note)}` : ""}</div>
              </div>
              <strong class="ok" style="font-size:0.95rem;">${formatRupeesInr(liveB.settlement?.amount || 0, hide)}</strong>
            </div>
          </div>
        `
        : `
          <div class="meta-box" style="margin-bottom:8px; border-left:3px solid var(--accent);">
            <div class="row-between">
              <div style="min-width:0;">
                <div style="font-weight:800; font-size:0.78rem;">🧾 आज खाते बंद रक्कम (Full Settlement)</div>
                <div class="muted" style="font-size:0.66rem;">
                  मुद्दल ${fmtP(t.finalPrincipalP)} + बाकी व्याज ${fmtP(t.pendingIntP)}${t.walletBalP > 0n ? ` − वॉलेट ${fmtP(t.walletBalP)}` : ""}
                </div>
              </div>
              <strong style="color:var(--accent); font-size:0.98rem; white-space:nowrap;">${fmtP(t.netSettleP)}</strong>
            </div>
          </div>
        `;

      const html = `
        <div class="modal-head">
          <div>
            <h3>📖 Passbook — ${esc(liveB.name)}</h3>
            <div class="muted" style="font-size:0.69rem;">
              दर: ${Number(l.effectiveRate ?? liveB.rate ?? 0)}% • सुरू: ${esc(fmtYmMr(liveB.startYm || activeYm))}${data.autoFixed ? ` • <span class="ok">Auto-Fixed</span>` : ""}
            </div>
          </div>
          <div class="row" style="gap:5px;">
            <button type="button" class="primary xs" id="pbPdfBtn">🖨️ PDF</button>
            <button type="button" class="teal xs" id="pbWaBtn">💬 WA</button>
            <button type="button" class="xs" id="pbCloseBtn">✕</button>
          </div>
        </div>

        ${settleHtml}

        <div class="grid-2" style="margin-bottom:8px; gap:6px;">
          <div class="meta-box" style="padding:7px 9px; border-left:3px solid var(--gold);">
            <div class="muted" style="font-size:0.67rem;">🏦 शिल्लक मुद्दल</div>
            <div class="gold-text" style="font-size:0.98rem; font-weight:900;">${fmtP(t.finalPrincipalP)}</div>
            <div class="muted" style="font-size:0.62rem;">
              मूळ ${fmtP(t.openingP)} + अति. ${fmtP(t.extraCashP)} − परत ${fmtP(t.totalRedP)}${t.compoundP > 0n ? ` • चक्रवाढ ${fmtP(t.compoundP)}` : ""}
            </div>
          </div>
          <div class="meta-box" style="padding:7px 9px; border-left:3px solid var(--accent-2);">
            <div class="muted" style="font-size:0.67rem;">💰 एकूण जमा व्याज</div>
            <div class="ok" style="font-size:0.98rem; font-weight:900;">${fmtP(t.totalInterestP)}</div>
            <div class="muted" style="font-size:0.62rem;">
              बाकी व्याज: <strong class="${t.pendingIntP > 0n ? "err" : "ok"}">${fmtP(t.pendingIntP)}</strong>${t.interestWalletP > 0n ? ` • वॉलेट: ${fmtP(t.interestWalletP)}` : ""}
            </div>
          </div>
        </div>

        <div class="tab-row-3">
          <button type="button" class="seg-btn ${pbTab === "all" ? "is-active" : ""}" data-pbtab="all">📋 सर्व (${data.events.length})</button>
          <button type="button" class="seg-btn ${pbTab === "principal" ? "is-active" : ""}" data-pbtab="principal">🏦 फक्त मुद्दल (${prinEvents.length})</button>
          <button type="button" class="seg-btn ${pbTab === "interest" ? "is-active" : ""}" data-pbtab="interest">💰 फक्त व्याज (${intEvents.length})</button>
        </div>

        <div style="overflow-x:auto; max-height:46vh; overflow-y:auto;">
          <table class="data-tbl">
            <thead>
              <tr>
                <th>तारीख</th>
                <th>तपशील</th>
                <th>मुद्दल (+/-)</th>
                <th>मुद्दल शिल्लक</th>
                <th>व्याज जमा</th>
              </tr>
            </thead>
            <tbody>${rowsHtml}</tbody>
            <tfoot>
              <tr style="border-top:2px solid rgba(148,163,184,0.35); background:rgba(15,23,42,0.35);">
                <td colspan="2"><strong>एकूण अंतिम हिशोब</strong></td>
                <td style="white-space:nowrap;"><span class="muted" style="font-size:0.68rem;">अति.+${fmtP(t.extraCashP + t.compoundP)} / -${fmtP(t.totalRedP)}</span></td>
                <td style="white-space:nowrap;"><strong class="gold-text">${fmtP(t.finalPrincipalP)}</strong></td>
                <td style="white-space:nowrap;"><strong class="ok">${fmtP(t.totalInterestP)}</strong></td>
              </tr>
            </tfoot>
          </table>
        </div>
      `;

      openModal("passbookModal", html, {
        maxWidth: "780px",
        onAfterRender: (card) => {
          card.querySelector("#pbCloseBtn")?.addEventListener("click", () => closeModal("passbookModal"));

          card.querySelectorAll("[data-pbtab]").forEach((btn) => {
            btn.addEventListener("click", () => {
              pbTab = btn.getAttribute("data-pbtab");
              renderInner();
            });
          });

          card.querySelector("#pbPdfBtn")?.addEventListener("click", () => {
            const biz = st.profile?.bizName || "व्याज हिशोब वही";
            const pdfRows = data.events.map((ev, i) => {
              const pTxt = ev.pDeltaP > 0n ? `+${formatPaiseInr(ev.pDeltaP)}` : ev.pDeltaP < 0n ? `-${formatPaiseInr(-ev.pDeltaP)}` : "-";
              const iTxt = ev.iColP > 0n ? `+${formatPaiseInr(ev.iColP)}` : ev.iColP < 0n ? `-${formatPaiseInr(-ev.iColP)}` : "-";
              return `
                <tr>
                  <td>${i + 1}</td>
                  <td>${esc(fmtDateShort(ev.date))}</td>
                  <td><strong>${esc(ev.title)}</strong><br/><span style="font-size:11px; color:#555;">${esc(ev.tag)}${ev.subNote ? ` • ${esc(ev.subNote)}` : ""}</span></td>
                  <td class="pw-num">${pTxt}</td>
                  <td class="pw-num"><strong>${formatPaiseInr(ev.balAfterP)}</strong></td>
                  <td class="pw-num">${iTxt}</td>
                </tr>
              `;
            }).join("") || `<tr><td colspan="6" style="text-align:center;">नोंद नाही</td></tr>`;

            printPureWhiteA4(`
              <div class="pw-head">
                <div>
                  <h2 class="pw-title">${esc(biz)} — ग्राहक Passbook</h2>
                  <div class="pw-sub">ग्राहक: <strong>${esc(b.name)}</strong>${cleanMobile(b.mobile) ? ` • 📱 ${esc(cleanMobile(b.mobile))}` : ""} • दर: ${Number(b.rate || 0)}%</div>
                </div>
                <div class="pw-sub">दिनांक: ${esc(fmtDateShort(getIstTodayIso()))}</div>
              </div>
              <table class="pw-tbl" style="margin-bottom:10px;">
                <tbody>
                  <tr>
                    <td><strong>सुरुवात मुद्दल:</strong> ${formatPaiseInr(t.openingP)}</td>
                    <td><strong>शिल्लक मुद्दल:</strong> ${formatPaiseInr(t.finalPrincipalP)}</td>
                    <td><strong>एकूण जमा व्याज:</strong> ${formatPaiseInr(t.totalInterestP)}</td>
                  </tr>
                  <tr>
                    <td><strong>अतिरिक्त / परत:</strong> +${formatPaiseInr(t.extraCashP + t.compoundP)} / -${formatPaiseInr(t.totalRedP)}</td>
                    <td><strong>सध्या बाकी व्याज:</strong> ${formatPaiseInr(t.pendingIntP)}</td>
                    <td><strong>खाते बंद रक्कम:</strong> <strong>${l.isClosed ? "खाते बंद" : formatPaiseInr(t.netSettleP)}</strong></td>
                  </tr>
                </tbody>
              </table>
              <table class="pw-tbl">
                <thead>
                  <tr><th>क्र.</th><th>तारीख</th><th>तपशील</th><th class="pw-num">मुद्दल (+/-)</th><th class="pw-num">मुद्दल शिल्लक</th><th class="pw-num">व्याज जमा</th></tr>
                </thead>
                <tbody>${pdfRows}</tbody>
                <tfoot>
                  <tr>
                    <td colspan="4"><strong>एकूण अंतिम हिशोब</strong></td>
                    <td class="pw-num"><strong>${formatPaiseInr(t.finalPrincipalP)}</strong></td>
                    <td class="pw-num"><strong>${formatPaiseInr(t.totalInterestP)}</strong></td>
                  </tr>
                </tfoot>
              </table>
            `);
          });

          card.querySelector("#pbWaBtn")?.addEventListener("click", () => {
            const biz = st.profile?.bizName || "व्याज हिशोब वही";
            const msg = [
              `📖 *Passbook स्टेटमेंट — ${biz}*`,
              `• ग्राहक: *${b.name}*`,
              `• दिनांक: ${fmtDateShort(getIstTodayIso())}`,
              `----------------------`,
              `🏦 सुरुवात मुद्दल: ${formatPaiseInr(t.openingP)}`,
              t.extraCashP > 0n ? `➕ अतिरिक्त मुद्दल: ${formatPaiseInr(t.extraCashP)}` : "",
              t.compoundP > 0n ? `🔁 चक्रवाढ मुद्दल: ${formatPaiseInr(t.compoundP)}` : "",
              t.totalRedP > 0n ? `➖ परत मुद्दल: ${formatPaiseInr(t.totalRedP)}` : "",
              `✅ *सध्याचे शिल्लक मुद्दल: ${formatPaiseInr(t.finalPrincipalP)}*`,
              `----------------------`,
              `💰 आतापर्यंत एकूण जमा व्याज: *${formatPaiseInr(t.totalInterestP)}*`,
              `⚠️ सध्या बाकी व्याज: *${formatPaiseInr(t.pendingIntP)}*`,
              t.walletBalP > 0n ? `👛 अ‍ॅडव्हान्स वॉलेट: ${formatPaiseInr(t.walletBalP)}` : "",
              !l.isClosed ? `🧾 *आज खाते बंद रक्कम: ${formatPaiseInr(t.netSettleP)}*` : `🔒 स्थिती: खाते बंद`
            ].filter(Boolean).join("\n");
            openWhatsApp(b.mobile, msg);
          });
        }
      });
    } catch (err) {
      showToast("❌ Passbook एरर: " + (err?.message || "अज्ञात एरर"), "err");
    }
  };

  renderInner();
}

// १००% ऑफलाइन Vector UPI QR डिजिटल पावती (बाहेरील सर्व्हरशिवाय • प्रिंटमध्येही स्पष्ट QR)
function openDigitalReceiptModal(b, ledger, activeYm) {
  const { profile } = getState();
  const biz = profile?.bizName || "व्याज हिशोब वही";
  const upi = (profile?.upiId || "").trim();
  const qrAmt = ledger.totalPayable > 0 ? ledger.totalPayable : ledger.monthlyInterest;
  const upiUri = upi
    ? buildSafeUpiUri({ upiId: upi, payeeName: biz, amount: qrAmt, note: `Vyaj ${b.name || ""}` })
    : "";
  const qrDataUrl = upiUri ? generateQrSvgDataUrl(upiUri) : "";

  const paperHtml = `
    <div class="pw-head">
      <div><h2 class="pw-title">${esc(biz)} — डिजिटल पावती</h2><div class="pw-sub">${esc([profile?.ownerName, profile?.mobile].filter(Boolean).join(" • "))}</div></div>
      <div class="pw-sub">दिनांक: ${esc(fmtDateShort(getIstTodayIso()))}</div>
    </div>
    <table class="pw-tbl">
      <tbody>
        <tr><td><strong>ग्राहक</strong></td><td>${esc(b.name)} (${esc(cleanMobile(b.mobile) || "-")})</td></tr>
        <tr><td><strong>महिना</strong></td><td>${esc(fmtYmMr(activeYm))}</td></tr>
        <tr><td><strong>चालू मुद्दल</strong></td><td class="pw-num">₹${ledger.principal.toLocaleString("en-IN")}</td></tr>
        <tr><td><strong>मासिक व्याज</strong></td><td class="pw-num">₹${ledger.monthlyInterest.toLocaleString("en-IN")}</td></tr>
        <tr><td><strong>या महिन्यात जमा</strong></td><td class="pw-num">₹${ledger.collectedInMonth.toLocaleString("en-IN")}</td></tr>
        <tr><td><strong>एकूण बाकी</strong></td><td class="pw-num"><strong>₹${ledger.totalPayable.toLocaleString("en-IN")}</strong></td></tr>
      </tbody>
    </table>
    ${qrDataUrl ? `
      <div style="text-align:center; margin-top:14px;">
        <img src="${qrDataUrl}" alt="UPI QR" style="width:155px; height:155px; border:1px solid #cbd5e1; padding:4px; background:#fff;" />
        <div style="font-size:12px; margin-top:4px;"><strong>UPI Scan & Pay (₹${qrAmt.toLocaleString("en-IN")})</strong> • ${esc(upi)}</div>
      </div>
    ` : ""}
  `;

  openModal("receiptModal", `
    <div class="modal-head">
      <h3>🧾 डिजिटल पावती व ऑफलाइन UPI QR</h3>
      <button type="button" class="sm" id="rcCloseBtn">✕ बंद</button>
    </div>
    <div class="meta-box" style="margin-bottom:10px;">
      <div class="row-between"><strong>${esc(b.name)}</strong><span class="badge">${esc(fmtYmMr(activeYm))}</span></div>
      <div class="row-between" style="margin-top:6px;"><span class="muted">चालू मुद्दल</span><strong>₹${ledger.principal.toLocaleString("en-IN")}</strong></div>
      <div class="row-between"><span class="muted">मासिक व्याज</span><strong>₹${ledger.monthlyInterest.toLocaleString("en-IN")}</strong></div>
      <div class="row-between"><span class="muted">जमा व्याज</span><strong class="ok">₹${ledger.collectedInMonth.toLocaleString("en-IN")}</strong></div>
      <div class="row-between"><span class="muted">एकूण बाकी</span><strong class="err">₹${ledger.totalPayable.toLocaleString("en-IN")}</strong></div>
      ${qrDataUrl ? `
        <div style="text-align:center; margin-top:10px;">
          <img src="${qrDataUrl}" alt="Offline UPI QR" style="width:185px; height:185px; border-radius:10px; background:#fff; padding:4px; image-rendering:pixelated;" />
          <div class="muted" style="margin-top:5px; font-size:0.74rem;">UPI: <strong>${esc(upi)}</strong> • ₹${qrAmt.toLocaleString("en-IN")}</div>
          <div class="ok" style="font-size:0.66rem; margin-top:2px;">🛡️ १००% ऑफलाइन सुरक्षित QR (PhonePe / GPay / Paytm)</div>
        </div>
      ` : `<div class="muted" style="text-align:center; margin-top:8px;">QR साठी बिझनेस प्रोफाईलमध्ये UPI ID सेव्ह करा.</div>`}
    </div>
    <div class="row" style="gap:6px;">
      <button type="button" class="primary sm" style="flex:1;" id="rcPrintBtn">🖨️ प्रिंट / PDF</button>
      <button type="button" class="success sm" style="flex:1;" id="rcWaBtn">💬 WhatsApp</button>
    </div>
  `, {
    maxWidth: "460px",
    onAfterRender: (card) => {
      card.querySelector("#rcCloseBtn")?.addEventListener("click", () => closeModal("receiptModal"));
      card.querySelector("#rcPrintBtn")?.addEventListener("click", () => printPureWhiteA4(paperHtml));
      card.querySelector("#rcWaBtn")?.addEventListener("click", () => {
        openWhatsApp(b.mobile, `*${biz}* — डिजिटल पावती\nग्राहक: *${b.name}*\nमहिना: ${fmtYmMr(activeYm)}\nमुद्दल: ₹${ledger.principal.toLocaleString("en-IN")}\nजमा व्याज: ₹${ledger.collectedInMonth.toLocaleString("en-IN")}\nएकूण बाकी: *₹${ledger.totalPayable.toLocaleString("en-IN")}*${upi ? `\nUPI ID: ${upi}` : ""}`);
      });
    }
  });
}

function openVachanChitthiModal(b, ledger) {
  const { profile } = getState();
  const biz = profile?.bizName || "व्याज हिशोब वही";
  const bodyHtml = `
    <div style="border:1.5px solid #222; padding:14px; line-height:1.8;">
      <h2 style="text-align:center; margin:0;">${esc(biz)}</h2>
      <h3 style="text-align:center; margin:4px 0 10px;">वचनचिट्ठी (Promissory Note)</h3>
      <div style="text-align:right;"><strong>दिनांक:</strong> ${esc(fmtDateShort(getIstTodayIso()))}</div>
      <p>मी <strong>${esc(b.name)}</strong> (मोबाईल: ${esc(cleanMobile(b.mobile) || "-")}, जामीनदार: <strong>${esc(b.guarantor || "-")}</strong>), रक्कम <strong>₹${ledger.principal.toLocaleString("en-IN")}</strong> मुद्दल म्हणून घेतली असून दरमहा <strong>${esc(b.interestDay || 10)} तारखेला ₹${ledger.monthlyInterest.toLocaleString("en-IN")}</strong> व्याज वेळेवर परत करण्याची हमी देतो/देते.</p>
      <div style="display:flex; justify-content:space-between; margin-top:42px;"><div>__________________<br/>ग्राहकाची सही</div><div>__________________<br/>जामीनदाराची सही</div></div>
    </div>
  `;
  printPureWhiteA4(bodyHtml);
}

function openDocsModal(b) {
  const st = getState();
  if (!st.user) return;
  const uid = st.user.uid;

  const renderDocs = async (card) => {
    const grid = card.querySelector("#docsGridBox");
    if (!grid) return;
    grid.innerHTML = `<div class="muted">लोड होत आहे...</div>`;
    try {
      const docs = await listBorrowerDocuments(uid, b.id);
      if (!docs.length) { grid.innerHTML = `<div class="muted">अजून कोणतेही डॉक्युमेंट नाही.</div>`; return; }
      grid.innerHTML = docs.map((doc) => {
        const rawSrc = doc.dataUrl || doc.payload || "";
        const imgHtml = isSafeImageDataUrl(rawSrc)
          ? `<img src="${esc(rawSrc)}" alt="${esc(doc.docName || "Doc")}" style="max-width:100%; max-height:150px; border-radius:8px;" />`
          : `<div class="muted" style="padding:20px; border:1px dashed var(--border); border-radius:8px;">📄 दस्तऐवज नोंद</div>`;
        return `<div class="meta-box" style="text-align:center;">${imgHtml}<div style="margin-top:5px; font-weight:700;">${esc(doc.docName || "डॉक्युमेंट")}</div><button type="button" class="danger xs" style="margin-top:5px;" data-del-doc="${esc(doc.id)}" data-del-name="${esc(doc.docName || "")}">🗑️ डिलीट</button></div>`;
      }).join("");
      grid.querySelectorAll("[data-del-doc]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          if (!await openConfirmDialog({ title: "डॉक्युमेंट डिलीट करा", message: "हे डॉक्युमेंट कायमचे डिलीट करायचे का?", confirmText: "डिलीट करा", danger: true })) return;
          btn.disabled = true;
          try {
            const curSt = getState();
            await deleteBorrowerDocument(uid, b, btn.getAttribute("data-del-doc"), btn.getAttribute("data-del-name") || "", curSt.user?.email || "");
            renderDocs(card);
          } catch (err) {
            btn.disabled = false;
            showToast("❌ " + (err?.message || "डिलीट एरर"), "err");
          }
        });
      });
    } catch (err) {
      grid.innerHTML = `<div class="err">${esc(err.message)}</div>`;
    }
  };

  openModal("docsModal", `
    <div class="modal-head">
      <h3>📁 डॉक्युमेंट्स — ${esc(b.name)}</h3>
      <button type="button" class="sm" id="dmCloseBtn">✕ बंद</button>
    </div>
    <div class="row" style="margin-bottom:10px;">
      <input type="text" id="dmName" placeholder="डॉक्युमेंटचे नाव" style="flex:1; min-width:140px;" />
      <input type="file" id="dmFile" accept="image/jpeg,image/png,image/webp" />
      <button type="button" class="success sm" id="dmUpBtn">⬆️ Upload</button>
    </div>
    <div id="docsGridBox" class="grid-2"></div>
  `, {
    onAfterRender: (card) => {
      card.querySelector("#dmCloseBtn")?.addEventListener("click", () => closeModal("docsModal"));
      card.querySelector("#dmUpBtn")?.addEventListener("click", async (ev) => {
        const upBtn = ev.currentTarget;
        const name = card.querySelector("#dmName").value.trim();
        const file = card.querySelector("#dmFile").files?.[0];
        if (!name || !file) { showToast("नाव व फोटो निवडा.", "err"); return; }
        if (file.size > 5 * 1024 * 1024) { showToast("फोटो 5MB पेक्षा लहान असावा.", "err"); return; }
        upBtn.disabled = true;
        const reader = new FileReader();
        reader.onerror = () => { upBtn.disabled = false; showToast("❌ फाईल वाचता आली नाही.", "err"); };
        reader.onload = (e) => {
          const img = new Image();
          img.onerror = () => { upBtn.disabled = false; showToast("❌ अवैध फोटो फॉरमॅट.", "err"); };
          img.onload = async () => {
            try {
              const scale = Math.min(1, 800 / img.width);
              const c = document.createElement("canvas");
              c.width = Math.round(img.width * scale);
              c.height = Math.round(img.height * scale);
              c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
              const curSt = getState();
              await addBorrowerDocument(uid, b, {
                docName: name,
                dataUrl: c.toDataURL("image/jpeg", 0.65),
                userEmail: curSt.user?.email || ""
              });
              card.querySelector("#dmName").value = "";
              card.querySelector("#dmFile").value = "";
              showToast("✅ डॉक्युमेंट अपलोड झाले!", "ok");
              renderDocs(card);
            } catch (err) {
              showToast("❌ " + (err?.message || "अपलोड एरर"), "err");
            } finally {
              upBtn.disabled = false;
            }
          };
          img.src = e.target.result;
        };
        reader.readAsDataURL(file);
      });
      renderDocs(card);
    }
  });
}

// डॅशबोर्ड KPI कार्ड्सवरील क्लिकसाठी तपशील यादी (सक्रिय खाती / मुद्दल / व्याज / जमा)
export function openDrillListModal(drillType, onJumpBorrower) {
  const { ui } = getState();
  const report = getUnifiedMonthReport();
  const active = report.rows.filter(({ ledger }) => !ledger.isClosed);

  let title = "एकूण मुद्दल यादी";
  let list = active.map(({ b, ledger }) => ({ b, val: ledger.principal, sub: `दर: ${b.rate || 0}% • व्याज: ${formatRupeesInr(ledger.monthlyInterest, ui.hideAmounts)}` }));

  if (drillType === "accounts") {
    title = `एकूण सक्रिय खाती (${fmtYmMr(report.ym)})`;
    list = active.map(({ b, ledger }) => ({
      b,
      val: ledger.principal,
      sub: `व्याज: ${formatRupeesInr(ledger.monthlyInterest, ui.hideAmounts)} • स्थिती: ${ledger.statusLabel}${ledger.totalPayable > 0 ? ` • बाकी: ${formatRupeesInr(ledger.totalPayable, ui.hideAmounts)}` : ""}`
    }));
  } else if (drillType === "interest") {
    title = `मासिक व्याज यादी (${fmtYmMr(report.ym)})`;
    list = active.map(({ b, ledger }) => ({ b, val: ledger.monthlyInterest, sub: `मुद्दल: ${formatRupeesInr(ledger.principal, ui.hideAmounts)} • स्थिती: ${ledger.statusLabel}` }));
  } else if (drillType === "collected") {
    title = `जमा व्याज यादी (${fmtYmMr(report.ym)})`;
    list = active.filter(({ ledger }) => ledger.collectedInMonth > 0).map(({ b, ledger }) => ({ b, val: ledger.collectedInMonth, sub: `मासिक: ${formatRupeesInr(ledger.monthlyInterest, ui.hideAmounts)} • बाकी: ${formatRupeesInr(ledger.totalPayable, ui.hideAmounts)}` }));
  }

  list.sort((a, c) => c.val - a.val);
  const totalSum = list.reduce((s, x) => s + x.val, 0);

  openModal("drillListModal", `
    <div class="modal-head">
      <div><h3>📊 ${esc(title)}</h3><div class="muted">${list.length} खाती • एकूण: <strong>${formatRupeesInr(totalSum, ui.hideAmounts)}</strong></div></div>
      <button type="button" class="sm" id="dlCloseBtn">✕ बंद</button>
    </div>
    <div style="max-height:62vh; overflow-y:auto;">
      ${list.map((x, i) => `
        <div class="meta-box row-between" style="margin-bottom:6px; cursor:pointer;" data-dl-jump="${esc(x.b.id)}">
          <div><strong>${i + 1}. ${esc(x.b.name)}</strong><div class="muted" style="font-size:0.71rem;">${esc(x.sub)}</div></div>
          <strong class="gold-text">${formatRupeesInr(x.val, ui.hideAmounts)}</strong>
        </div>
      `).join("") || `<div class="muted" style="text-align:center; padding:16px;">नोंद नाही.</div>`}
    </div>
  `, {
    onAfterRender: (card) => {
      card.querySelector("#dlCloseBtn")?.addEventListener("click", () => closeModal("drillListModal"));
      card.querySelectorAll("[data-dl-jump]").forEach((el) => {
        el.addEventListener("click", () => {
          closeModal("drillListModal");
          onJumpBorrower?.(el.getAttribute("data-dl-jump"));
        });
      });
    }
  });
}
