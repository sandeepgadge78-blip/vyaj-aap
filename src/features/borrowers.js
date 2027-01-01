import { getState, updateFilters, getUnifiedMonthReport } from "../core/store.js";
import { isFeatureEnabled } from "../core/feature-flags.js";
import { formatRupeesInr, formatPaiseInr, fmtYmMr, getIstTodayIso, getIstCurrentYm, getIstParts, parseStrictDate, nextYm, prevYm, MONTHS_MR, evaluateCompound, toPaise, paiseToRupees, calcInterestPaise, daysInMonth } from "../core/ledger-v16.js";
import { addBorrower, updateBorrower, syncInterestToCurrentRate, softDeleteBorrower, closeAccount, reopenAccount, collectMonthlyPayment, resetMonthPayment, payPastDueAmount, saveManualPastDue, deleteManualPastDue, addExtraPrincipal, reducePrincipal, saveHistoricalTerms, toggleOptInCompound, runOptInCompound, creditAdvanceWallet, applyAdvanceWalletToMonth, saveUnifiedPromises } from "../data/borrowers-repo.js";
import { maybeAutoPostCashbook } from "../data/cashbook-repo.js";
import { computeCustomerRisk } from "../core/customer-risk.js";
import { computeVirtualWindow } from "../ui/virtual-list.js";
import { buildPassbookData } from "../core/passbook-engine.js";
let _bmModPromise = null;
const loadBorrowersModals = () => (_bmModPromise ??= import("./borrowers-modals.js"));
const openPassbookModal = (...a) => { void loadBorrowersModals().then((m) => m.openPassbookModal(...a)); };
const openDigitalReceiptModal = (...a) => { void loadBorrowersModals().then((m) => m.openDigitalReceiptModal(...a)); };
const openVachanChitthiModal = (...a) => { void loadBorrowersModals().then((m) => m.openVachanChitthiModal(...a)); };
const openDocsModal = (...a) => { void loadBorrowersModals().then((m) => m.openDocsModal(...a)); };
const openDrillListModal = (...a) => { void loadBorrowersModals().then((m) => m.openDrillListModal(...a)); };
const renderBorrowerDocsTab = (...a) => { void loadBorrowersModals().then((m) => m.renderBorrowerDocsTab(...a)); };
import { esc, cleanMobile, fmtDateShort, prepareSmartSearch, showToast, triggerCall, openWhatsApp, openModal, closeModal, openConfirmDialog, openPromptDialog, printPureWhiteA4 } from "../ui/dom-utils.js";
let openCardId = null;
const activeTabByCard = new Map();
const busyPayIds = new Set();
const busyActionKeys = new Set();
let lastReport = null;
let lastBorrowersScopeSig = "";
let pendingDeferredRender = false;
let deferredFlushTimer = null;
function isUserEditingInList(listEl) {
    const active = document.activeElement;
    if (!active || !listEl || !listEl.contains(active))
        return false;
    const tag = String(active.tagName || "").toUpperCase();
    return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
}
function jobLabelMr(jobType) {
    if (jobType === "govt")
        return "सरकारी";
    if (jobType === "private")
        return "खाजगी";
    if (jobType === "business")
        return "व्यवसाय";
    return "";
}
function calcExpectedRateInterestPaise(b, ledger, activeYm) {
    const [yStr, mStr] = String(activeYm || getIstCurrentYm()).split("-");
    const mDays = daysInMonth(parseInt(yStr, 10) || getIstParts().year, parseInt(mStr, 10) || getIstParts().month);
    const baseP = ledger.effectivePrincipalPaise;
    return calcInterestPaise({
        principalPaise: baseP,
        rate: ledger.effectiveRate,
        ratePeriod: ledger.ratePeriod || String(b.ratePeriod || "monthly"),
        days: mDays,
        months: 1
    });
}
function pmShiftIsoDate(iso, deltaDays) {
    const p = parseStrictDate(iso);
    if (!p.valid)
        return getIstTodayIso(0);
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
    const todayIso = getIstTodayIso(0);
    const upcoming = list.filter((p) => p.status !== "done" && p.date >= todayIso).sort((a, c) => a.date.localeCompare(c.date));
    const expired = list.filter((p) => p.status !== "done" && p.date < todayIso).sort((a, c) => c.date.localeCompare(a.date));
    const done = list.filter((p) => p.status === "done").sort((a, c) => c.date.localeCompare(a.date));
    return [...upcoming, ...expired, ...done];
}
function pickCardPromise(promises) {
    const todayIso = getIstTodayIso(0);
    const tmrIso = getIstTodayIso(1);
    const pending = (promises || []).filter((p) => p.status !== "done");
    if (!pending.length)
        return null;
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
function getPromiseBadgeMeta(p) {
    const todayIso = getIstTodayIso(0);
    const tmrIso = getIstTodayIso(1);
    if (p.status === "done")
        return { text: "✓ पूर्ण", cls: "paid" };
    if (p.date === todayIso)
        return { text: "🔴 आज", cls: "pending" };
    if (p.date === tmrIso)
        return { text: "🟠 उद्या", cls: "partial" };
    if (p.date > tmrIso)
        return { text: "📅 पुढचा वायदा", cls: "" };
    return { text: "⚠️ मुदत संपली", cls: "pending" };
}
export function renderBorrowersSection(containerEl, forceRender = false) {
    if (!containerEl)
        return;
    const st = getState();
    const report = getUnifiedMonthReport();
    const hide = st.ui.hideAmounts;
    const f = st.filters;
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
        let searchComposing = false;
        const searchInpEl = containerEl.querySelector("#vyajSearchInput");
        searchInpEl?.addEventListener("compositionstart", () => {
            if (searchDebounceTimer)
                clearTimeout(searchDebounceTimer);
            searchComposing = true;
        });
        searchInpEl?.addEventListener("compositionend", () => {
            searchComposing = false;
            openCardId = null;
            updateFilters({ search: searchInpEl.value });
        });
        let searchDebounceTimer = null;
        searchInpEl?.addEventListener("input", (ev) => {
            if (searchComposing || ev.isComposing)
                return;
            const val = ev.target.value;
            openCardId = null;
            if (searchDebounceTimer)
                clearTimeout(searchDebounceTimer);
            searchDebounceTimer = setTimeout(() => {
                searchDebounceTimer = null;
                if (searchInpEl.isConnected && !searchComposing)
                    updateFilters({ search: val });
            }, 120);
        });
        containerEl.querySelector("#vyajFilterPills")?.addEventListener("click", (ev) => {
            const btn = ev.target?.closest("button");
            if (!btn)
                return;
            openCardId = null;
            const curF = getState().filters;
            if (btn.hasAttribute("data-f-status")) {
                updateFilters({ status: btn.getAttribute("data-f-status") || "all", account: "active" });
            }
            else if (btn.hasAttribute("data-f-job")) {
                const j = btn.getAttribute("data-f-job") || "all";
                updateFilters({ job: curF.job === j ? "all" : j });
            }
            else if (btn.hasAttribute("data-f-acc")) {
                updateFilters({ account: curF.account === "closed" ? "active" : "closed", status: "all" });
            }
        });
        const createdListEl = containerEl.querySelector("#vyajBorrowersList");
        createdListEl?.addEventListener("focusout", () => {
            if (!pendingDeferredRender)
                return;
            if (deferredFlushTimer)
                clearTimeout(deferredFlushTimer);
            deferredFlushTimer = setTimeout(() => {
                if (!pendingDeferredRender)
                    return;
                const liveList = containerEl.querySelector("#vyajBorrowersList");
                if (liveList && !isUserEditingInList(liveList)) {
                    pendingDeferredRender = false;
                    renderBorrowersSection(containerEl, true);
                }
            }, 320);
        });
    }
    const searchInp = containerEl.querySelector("#vyajSearchInput");
    if (searchInp && document.activeElement !== searchInp && searchInp.value !== f.search) {
        searchInp.value = f.search;
    }
    containerEl.querySelectorAll("[data-f-status]").forEach((b) => {
        b.classList.toggle("active", f.account === "active" && f.status === b.getAttribute("data-f-status"));
    });
    containerEl.querySelectorAll("[data-f-job]").forEach((b) => {
        b.classList.toggle("active", f.job === b.getAttribute("data-f-job"));
    });
    containerEl.querySelectorAll("[data-f-acc]").forEach((b) => {
        b.classList.toggle("active", f.account === b.getAttribute("data-f-acc"));
    });
    const listEl = containerEl.querySelector("#vyajBorrowersList");
    if (!listEl)
        return;
    const todayIso = getIstTodayIso(0);
    const v16Enabled = isFeatureEnabled("bankingV16Controls") ? 1 : 0;
    const openTab = openCardId ? (activeTabByCard.get(openCardId) || "ledger") : "";
    const scopeSig = JSON.stringify([st.user?.uid, report.ym, hide, v16Enabled, todayIso,
        f.search, f.status, f.job, f.account, openCardId, openTab]);
    if (!forceRender && report === lastReport && scopeSig === lastBorrowersScopeSig && listEl.children.length)
        return;
    if (!forceRender && scopeSig === lastBorrowersScopeSig && isUserEditingInList(listEl)) {
        pendingDeferredRender = true;
        return;
    }
    const started = performance.now();
    const matches = prepareSmartSearch(f.search);
    const filtered = report.rows.filter(({ b, ledger }) => {
        const isSettledZero = ledger.isClosed || (ledger.principalPaise <= 0n && ledger.totalPayablePaise <= 0n);
        if (f.account === "active" && isSettledZero)
            return false;
        if (f.account === "closed" && !isSettledZero)
            return false;
        if (f.job !== "all" && b.jobType !== f.job)
            return false;
        if (f.status !== "all" && ledger.status !== f.status)
            return false;
        return matches(b);
    });
    pendingDeferredRender = false;
    if (deferredFlushTimer) {
        clearTimeout(deferredFlushTimer);
        deferredFlushTimer = null;
    }
    if (!filtered.length) {
        sizeObserver?.disconnect();
        sizeObserver = null;
        cardObserver?.disconnect();
        cardObserver = null;
        lastBorrowersScopeSig = scopeSig;
        lastReport = report;
        listEl.innerHTML = `<div class="card-box muted" style="text-align:center; padding:22px;">कोणतेही ग्राहक खाते आढळले नाही.</div>`;
        return;
    }
    const context = JSON.stringify([report.ym, hide, v16Enabled, todayIso, st.user?.uid]);
    renderVirtualizedList(listEl, filtered.length, filtered.findIndex(row => row.b.id === openCardId), (index) => {
        const { b, ledger } = filtered[index];
        return buildBorrowerCardHtml(b, ledger, index, report.ym, hide, todayIso);
    }, (index) => {
        const { b, ledger } = filtered[index];
        return `${context}|${index}|${b.id}|${ledgerIdentity(ledger)}|${b.id === openCardId ? openTab : ""}`;
    }, forceRender);
    bindListEvents(listEl, filtered, report.ym);
    lastBorrowersScopeSig = scopeSig;
    lastReport = report;
    if (typeof performance.measure === "function" && typeof performance.clearMeasures === "function") {
        performance.clearMeasures("vyaj-list-render");
        performance.measure("vyaj-list-render", { start: started });
    }
}
const ledgerIds = new WeakMap();
let nextLedgerId = 0;
function ledgerIdentity(ledger) {
    if (!ledgerIds.has(ledger))
        ledgerIds.set(ledger, ++nextLedgerId);
    return ledgerIds.get(ledger);
}
export function clearBorrowerView() {
    cardObserver?.disconnect();
    sizeObserver?.disconnect();
    cardObserver = sizeObserver = null;
    lastReport = null;
    openCardId = null;
    activeTabByCard.clear();
    pendingDeferredRender = false;
    if (deferredFlushTimer)
        clearTimeout(deferredFlushTimer);
    document.getElementById("borrowersRoot")?.replaceChildren();
}
let cardObserver = null;
let sizeObserver = null;
let measuredWidth = 0;
let measuredHeight = 0;
const cardKeys = new WeakMap();
function renderVirtualizedList(list, count, openIndex, build, key, force) {
    sizeObserver?.disconnect();
    sizeObserver = null;
    cardObserver?.disconnect();
    cardObserver = null;
    const batch = count > 400 ? 8 : 1;
    const size = Math.ceil(count / batch);
    const previous = Array.from(list.children);
    const estimate = (list.clientWidth === measuredWidth && measuredHeight) || 194;
    const viewport = window.innerHeight || 800;
    const top = list.getBoundingClientRect().top;
    const pinned = Math.floor(openIndex / batch);
    const canObserve = typeof IntersectionObserver !== "undefined" && count > Math.ceil(viewport / estimate) + 4;
    function mount(slot, group, refreshOpen = false) {
        const start = group * batch;
        const end = Math.min(count, start + batch);
        slot.style.height = "";
        for (let i = start; i < end; i++) {
            const old = slot.children[i - start];
            const signature = key(i);
            if (old && cardKeys.get(old) === signature && !(refreshOpen && i === openIndex))
                continue;
            if (old)
                old.outerHTML = build(i);
            else
                slot.insertAdjacentHTML("beforeend", build(i));
            cardKeys.set(slot.children[i - start], signature);
        }
    }
    if (canObserve) {
        cardObserver = new IntersectionObserver((entries, observer) => {
            if (observer !== cardObserver || !list.isConnected)
                return;
            const toMount = [];
            const toUnmount = [];
            for (const entry of entries) {
                const slot = entry.target;
                const group = Number(slot.dataset.group);
                if (entry.isIntersecting)
                    toMount.push({ slot, group });
                else if (group !== pinned && slot.childElementCount && !slot.contains(document.activeElement)) {
                    const height = entry.boundingClientRect?.height || slot.offsetHeight;
                    if (height > 0)
                        toUnmount.push({ slot, height });
                }
            }
            for (const item of toUnmount) {
                item.slot.style.height = item.height + "px";
                item.slot.replaceChildren();
            }
            for (const item of toMount)
                mount(item.slot, item.group);
        }, { rootMargin: "600px 0px" });
    }
    const win = computeVirtualWindow({
        totalCount: size,
        scrollTop: Math.max(0, -top),
        viewportHeight: viewport + 600,
        estimatedItemHeight: batch * estimate,
        overscan: Math.max(1, Math.ceil(3 / batch))
    });
    const first = win.startIndex;
    const last = Math.max(1, win.endIndex);
    for (let group = 0; group < size; group++) {
        const length = Math.min(batch, count - group * batch);
        let slot = previous[group];
        if (slot?.dataset.length !== String(length)) {
            const fresh = document.createElement("div");
            fresh.dataset.group = String(group);
            fresh.dataset.length = String(length);
            fresh.style.display = "flow-root";
            fresh.style.height = length * estimate + "px";
            if (slot)
                slot.replaceWith(fresh);
            else
                list.append(fresh);
            slot = fresh;
        }
        if (!canObserve || group === pinned || slot.childElementCount || (group >= first && group < last))
            mount(slot, group, force);
        cardObserver?.observe(slot);
    }
    for (const stale of previous.slice(size))
        stale.remove();
    if (canObserve && typeof ResizeObserver !== "undefined") {
        sizeObserver = new ResizeObserver(([entry], observer) => {
            if (observer !== sizeObserver || !list.isConnected || !entry)
                return;
            const width = list.clientWidth;
            if (!width || (width === measuredWidth && measuredHeight))
                return;
            const heights = Array.from(list.querySelectorAll(".b-card"))
                .filter(card => card.querySelector('[data-toggle-card][aria-expanded="false"]'))
                .map(card => card.getBoundingClientRect().height + (parseFloat(getComputedStyle(card).marginBottom) || 0))
                .filter(height => height > 0).sort((a, b) => a - b);
            if (!heights.length)
                return;
            requestAnimationFrame(() => {
                if (observer !== sizeObserver || !list.isConnected || list.clientWidth !== width)
                    return;
                measuredWidth = width;
                measuredHeight = heights[Math.floor(heights.length / 2)];
                for (const slot of list.querySelectorAll(":scope > [data-length]:empty")) {
                    slot.style.height = Number(slot.dataset.length) * measuredHeight + "px";
                }
            });
        });
        sizeObserver.observe(list);
    }
}
function buildBorrowerCardHtml(b, ledger, idx, activeYm, hide, todayIso = getIstTodayIso(0)) {
    const bId = b.id || "";
    const isOpen = openCardId === bId;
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
    if (ledger.isClosed) {
        cardPromHtml = `<span class="muted" style="font-size:0.71rem;">🔒 खाते बंद</span>`;
    }
    else if (ledger.status === "paid" || ledger.totalPayablePaise <= 0n) {
        cardPromHtml = `<span class="ok-text" style="font-size:0.71rem; font-weight:700;">✅ व्याज जमा</span>`;
    }
    else if (cardProm) {
        if (cardProm.isOverdue) {
            cardPromHtml = `<span class="err" style="font-size:0.71rem; font-weight:800;">⚠️ ${esc(fmtDateShort(cardProm.date))}</span>`;
        }
        else if (cardProm.isToday) {
            cardPromHtml = `<span class="warn-text" style="font-size:0.71rem; font-weight:800;">🔔 आज (${esc(fmtDateShort(cardProm.date))})</span>`;
        }
        else {
            cardPromHtml = `<span style="font-size:0.71rem; color:var(--accent); font-weight:700;">📅 ${esc(fmtDateShort(cardProm.date))}</span>`;
        }
    }
    const frontHtml = `
    <div class="b-card-front" data-toggle-card="${esc(bId)}" role="button" tabindex="0" aria-expanded="${isOpen ? "true" : "false"}">
      <div class="b-card-top">
        <div class="b-card-name">
          <span class="b-num">#${idx + 1}</span>
          <span>${esc(b.name || "नाव नाही")}</span>
          <span class="badge ${badgeCls}">${esc(ledger.statusLabel)}</span>
        </div>
        <div class="row" style="gap:5px; flex-shrink:0;">
          ${mob.length >= 10
        ? `<button type="button" class="success xs" data-act="call" data-mob="${esc(mob)}">📞 Call</button>`
        : `<button type="button" class="xs" data-act="edit-mob" data-id="${esc(bId)}">📞 +नंबर</button>`}
          <span class="muted" style="font-size:0.8rem;">${isOpen ? "▴" : "▾"}</span>
        </div>
      </div>

      <div class="b-chips">
        ${riskChipHtml}
        ${overrideChipHtml}
        ${jobTxt ? `<span class="badge">💼 ${esc(jobTxt)}</span>` : ""}
        <span class="badge" data-act="edit-guar" data-id="${esc(bId)}" role="button" tabindex="0" style="cursor:pointer;">🤝 ${esc(b.guarantor || "+ जामीनदार")}</span>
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
        ? `<span class="muted">✓ खाते बंद (${formatRupeesInr(Number(b.settlement?.amount || 0), hide)})</span>`
        : ledger.pastDue > 0
            ? `<span class="err" style="font-weight:800;">⚠️ मागील बाकी: ${formatRupeesInr(ledger.pastDue, hide)}${pastMonthsCount ? ` (${pastMonthsCount} म.)` : ""}</span>`
            : `<span class="ok" style="font-weight:800;">✅ मागील बाकी: ${formatRupeesInr(0, hide)}</span>`}
        </div>
        <div class="row" style="gap:6px;">
          ${cardPromHtml}
          ${!ledger.isClosed && ledger.remainingThisMonth > 0
        ? `<button type="button" class="success xs" data-act="quick-focus-pay" data-id="${esc(bId)}">⚡ जमा</button>`
        : ""}
        </div>
      </div>
    </div>
  `;
    if (!isOpen)
        return `<article class="b-card ${statusCls}" data-card-id="${esc(bId)}">${frontHtml}</article>`;
    const tab = activeTabByCard.get(bId) || "ledger";
    const bodyHtml = buildExpandedTabsHtml(b, ledger, activeYm, tab, promises, hide, risk);
    return `<article class="b-card ${statusCls}" data-card-id="${esc(bId)}">${frontHtml}${bodyHtml}</article>`;
}
function buildExpandedTabsHtml(b, ledger, activeYm, tab, promises, hide, risk = null) {
    const bId = b.id || "";
    if (ledger.isClosed) {
        const settle = b.settlement;
        return `
      <div class="b-tabs-wrap" style="padding:10px;">
        <div class="row-between">
          <div>
            <strong>✅ खाते बंद (Final Settlement)</strong>
            <div class="muted">रक्कम: ${formatRupeesInr(Number(settle?.amount || 0), hide)} • दिनांक: ${esc(fmtDateShort(settle?.date))}</div>
          </div>
          <div class="row" style="gap:5px;">
            <button type="button" class="primary sm" data-act="passbook" data-id="${esc(bId)}">📖 Passbook</button>
            <button type="button" class="success sm" data-act="reopen" data-id="${esc(bId)}">🔓 Re-open</button>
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
        <button type="button" class="warn xs" style="margin-top:6px; width:100%;" data-act="sync-rate-int" data-id="${esc(bId)}">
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
            if (tr.kind === "past")
                return `➕ एक्स्ट्रा ${formatRupeesInr(tr.amount, hide)} → ${esc(fmtYmMr(tr.toYm))} बाकीतून वजा`;
            if (tr.kind === "past_custom")
                return `➕ एक्स्ट्रा ${formatRupeesInr(tr.amount, hide)} → मागील मॅन्युअल बाकीतून वजा`;
            if (tr.kind === "wallet")
                return `💼 एक्स्ट्रा ${formatRupeesInr(tr.amount, hide)} → स्वतंत्र अ‍ॅडव्हान्स वॉलेटमध्ये जमा`;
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
          <input type="number" id="payInp_${esc(bId)}" value="${suggestedPay}" min="1" step="0.01" style="flex:1; min-width:95px;" />
          <select id="payMode_${esc(bId)}" style="width:92px;">
            <option value="Cash">Cash</option>
            <option value="UPI">UPI</option>
            <option value="Bank">Bank</option>
          </select>
          <button type="button" class="success sm" data-act="collect-pay" data-id="${esc(bId)}">जमा करा</button>
          ${(ledger.paidThisMonth > 0 || ledger.extraOutList.length > 0)
            ? `<button type="button" class="danger sm" data-act="reset-pay" data-id="${esc(bId)}" title="Reset, Passbook Reversal व Wallet Sync">↺</button>`
            : ""}
        </div>
        ${extraOutLines.length ? `<div class="meta-box" style="margin-top:7px; font-size:0.74rem; border-color:rgba(125,211,252,0.4);">${extraOutLines.join("<br/>")}</div>` : ""}
      </div>

      <div class="b-block">
        <div class="b-block-title">
          <span>मागील बाकी महिने (${formatRupeesInr(ledger.pastDue, hide)})</span>
          <button type="button" class="primary xs" data-act="add-manual-due" data-id="${esc(bId)}">+/✏️ बाकी लिहा</button>
        </div>
        ${pastRowsHtml}
        ${ledger.pastDue > 0 ? `
          <div class="row" style="margin-top:7px; gap:6px;">
            <button type="button" class="success xs" data-act="pay-past" data-id="${esc(bId)}">💰 बाकी कपात</button>
          </div>
        ` : ""}
      </div>
    `;
    }
    else if (tab === "loan") {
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
          <button type="button" class="success sm" style="flex:1;" data-act="add-prin" data-id="${esc(bId)}">+ अतिरिक्त मुद्दल</button>
          <button type="button" class="primary sm" style="flex:1;" data-act="red-prin" data-id="${esc(bId)}">▼ मुद्दल कपात</button>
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
            <button type="button" class="primary xs" data-act="wallet-add" data-id="${esc(bId)}">+ वॉलेट जमा</button>
            <button type="button" class="success xs" data-act="wallet-apply" data-id="${esc(bId)}" ${ledger.walletBalance > 0 ? "" : "disabled style='opacity:0.45;'"}>⚡ व्याजात लागू करा (Apply)</button>
          </div>
        </div>

        <div class="b-block">
          <div class="b-block-title">
            <span>🔁 ऑप्ट-इन चक्रवाढ (v18Compound)</span>
            <span class="badge ${b.v18Compound?.enabled ? "partial" : ""}">${b.v18Compound?.enabled ? "ON" : "OFF"}</span>
          </div>
          <div class="row" style="gap:6px;">
            <button type="button" class="${b.v18Compound?.enabled ? "warn" : "primary"} xs" data-act="comp-toggle" data-id="${esc(bId)}">${b.v18Compound?.enabled ? "⏸️ बंद करा" : "✅ चालू करा"}</button>
            ${b.v18Compound?.enabled && compEval.eligible
            ? `<button type="button" class="danger xs" data-act="comp-run" data-id="${esc(bId)}">🔁 थकीत ${formatRupeesInr(compEval.addedInterestRupees, hide)} मुद्दलात जोडा</button>`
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
              <select id="lkPer_${esc(bId)}">
                <option value="monthly" ${ledger.ratePeriod === "monthly" ? "selected" : ""}>मासिक (Monthly)</option>
                <option value="daily" ${ledger.ratePeriod === "daily" ? "selected" : ""}>दैनिक (Daily)</option>
                <option value="yearly" ${ledger.ratePeriod === "yearly" ? "selected" : ""}>वार्षिक (Actual/365)</option>
              </select>
            </div>
            <div class="field">
              <label>व्याज पद्धत</label>
              <select id="lkTyp_${esc(bId)}">
                <option value="reducing" ${ledger.interestType === "reducing" ? "selected" : ""}>Reducing</option>
                <option value="flat" ${ledger.interestType === "flat" ? "selected" : ""}>Flat</option>
              </select>
            </div>
            <div class="field"><label>नवीन दर (%)</label><input type="number" step="0.01" id="lkRate_${esc(bId)}" value="${esc(b.rate || 0)}" /></div>
            <div class="field"><label>नवीन मुद्दल (₹)</label><input type="number" step="1" id="lkPrin_${esc(bId)}" value="${esc(ledger.principal || 0)}" /></div>
            <div class="field"><label>निश्चित व्याज (0 = % दर)</label><input type="number" step="1" min="0" id="lkFix_${esc(bId)}" value="${esc(ledger.fixedInterest || 0)}" /></div>
            <div class="field"><label>लागू महिना (जुने बदलणार नाहीत)</label><input type="month" id="lkYm_${esc(bId)}" value="${esc(nextYmVal)}" /></div>
          </div>
          <button type="button" class="success sm" style="width:100%; margin-top:7px;" data-act="save-lock" data-id="${esc(bId)}">🔒 ऐतिहासिक लॉकसह सेव्ह करा</button>
        </div>
      ` : `<div class="muted" style="font-size:0.73rem; text-align:center;">बँकिंग V16 कंट्रोल्स (वॉलेट, चक्रवाढ, ऐतिहासिक लॉक) साठी वरून <strong>Pro</strong> किंवा <strong>Ultra Mode</strong> निवडा.</div>`}
    `;
    }
    else if (tab === "contact") {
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
                <button type="button" class="primary xs" data-act="prom-edit" data-id="${esc(bId)}" data-pid="${esc(p.id)}" title="तारीख बदला">✏️</button>
                <button type="button" class="${p.status === "done" ? "primary" : "success"} xs" data-act="prom-toggle" data-id="${esc(bId)}" data-pid="${esc(p.id)}" title="${p.status === "done" ? "पुन्हा सुरू" : "पूर्ण"}">${p.status === "done" ? "↺" : "✓"}</button>
                <button type="button" class="danger xs" data-act="prom-del" data-id="${esc(bId)}" data-pid="${esc(p.id)}" title="डिलीट">🗑️</button>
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
          <button type="button" class="xs" data-act="edit-mob" data-id="${esc(bId)}">✏️ नंबर</button>
          ${mob.length >= 10 ? `<button type="button" class="success xs" data-act="call" data-mob="${esc(mob)}">📞 Call</button>` : ""}
          <button type="button" class="teal xs" data-act="wa-receipt" data-id="${esc(bId)}">💬 WA पावती</button>
          <button type="button" class="warn xs" data-act="wa-remind" data-id="${esc(bId)}">🔔 WA रिमाइंडर</button>
        </div>
      </div>

      <div class="b-block">
        <div class="b-block-title">
          <span>वायदे (${upcomingCnt} पुढील • ${promises.length} एकूण)</span>
          <button type="button" class="primary xs" data-act="prom-add" data-id="${esc(bId)}">+ नवीन वायदा</button>
        </div>
        ${promListHtml}
      </div>

      <div class="b-block">
        <div class="b-block-title">
          <span>📝 खात्याची टीप (Note)</span>
          <button type="button" class="success xs" data-act="save-note" data-id="${esc(bId)}">💾 सेव्ह</button>
        </div>
        <textarea id="noteInp_${esc(bId)}" rows="2" style="width:100%;" placeholder="महत्त्वाची टीप लिहा...">${esc(b.note || "")}</textarea>
      </div>
    `;
    }
    else if (tab === "docs") {
        paneHtml = `<button type="button" class="primary sm" data-act="papers" data-id="${esc(bId)}">📄 कर्ज कागदपत्रे</button><div id="bDocsHost_${esc(bId)}" data-docs-host="${esc(bId)}"><div class="muted" style="padding:12px; text-align:center;">⏳ कागदपत्रे लोड होत आहेत...</div></div>`;
    }
    else {
        paneHtml = `
      <div class="b-block">
        <div class="b-block-title"><span>खाते साधने व दस्तऐवज</span></div>
        <div class="grid-2" style="gap:6px;">
          <button type="button" class="primary sm" data-act="full-edit" data-id="${esc(bId)}">✏️ प्रोफाईल एडिट</button>
          <button type="button" class="primary sm" data-act="passbook" data-id="${esc(bId)}">📖 Passbook</button>
          <button type="button" class="success sm" data-act="receipt" data-id="${esc(bId)}">🧾 QR पावती</button>
          <button type="button" class="warn sm" data-act="vachan" data-id="${esc(bId)}">📄 वचनचिट्ठी</button>
          <button type="button" class="primary sm" data-act="papers" data-id="${esc(bId)}">📄 कर्ज कागदपत्रे</button>
          <button type="button" class="teal sm" data-act="foreclose" data-id="${esc(bId)}">🧮 आजचा बंद हिशोब</button>
          <button type="button" class="success sm" data-act="no-dues-pdf" data-id="${esc(bId)}">📄 No-Dues पावती</button>
          <button type="button" class="danger sm" data-act="close-acc" data-id="${esc(bId)}">✅ खाते बंद</button>
          <button type="button" class="danger sm" data-act="soft-del" data-id="${esc(bId)}">🗑️ Recycle Bin</button>
        </div>
      </div>
    `;
    }
    return `
    <div class="b-tabs-wrap">
      <div class="b-tab-nav">
        <button type="button" class="b-tab-btn ${tab === "ledger" ? "is-active" : ""}" data-card-tab="ledger" data-id="${esc(bId)}"><span>💰</span><span>हिशोब</span></button>
        <button type="button" class="b-tab-btn ${tab === "loan" ? "is-active" : ""}" data-card-tab="loan" data-id="${esc(bId)}"><span>🏦</span><span>मुद्दल/दर</span></button>
        <button type="button" class="b-tab-btn ${tab === "contact" ? "is-active" : ""}" data-card-tab="contact" data-id="${esc(bId)}"><span>📅</span><span>वायदे/संपर्क</span></button>
        <button type="button" class="b-tab-btn ${tab === "tools" ? "is-active" : ""}" data-card-tab="tools" data-id="${esc(bId)}"><span>🧰</span><span>साधने</span></button>
        <button type="button" class="b-tab-btn ${tab === "docs" ? "is-active" : ""}" data-card-tab="docs" data-id="${esc(bId)}"><span>📄</span><span>कागदपत्रे</span></button>
      </div>
      <div class="b-tab-body">${paneHtml}</div>
    </div>
  `;
}
function bindListEvents(listEl, rows, activeYm) {
    const rowById = new Map(rows.map((r) => [r.b.id, r]));
    const findRow = (id) => (id ? rowById.get(id) : undefined);
    listEl.onclick = async (ev) => {
        const target = ev.target;
        if (!target)
            return;
        const tabBtn = target.closest("[data-card-tab]");
        if (tabBtn) {
            ev.stopPropagation();
            const bId = tabBtn.getAttribute("data-id") || "";
            activeTabByCard.set(bId, tabBtn.getAttribute("data-card-tab") || "ledger");
            renderBorrowersSection(listEl.parentElement, true);
            if (tabBtn.getAttribute("data-card-tab") === "docs") {
                const row = findRow(bId);
                const host = listEl.querySelector(`[data-docs-host="${CSS.escape(bId)}"]`);
                if (row && host)
                    renderBorrowerDocsTab(host, row.b);
            }
            return;
        }
        const actBtn = target.closest("[data-act]");
        if (actBtn) {
            ev.stopPropagation();
            const act = actBtn.getAttribute("data-act");
            const id = actBtn.getAttribute("data-id");
            const st = getState();
            const uid = st.user?.uid;
            const email = st.user?.email || "";
            if (act === "call") {
                triggerCall(actBtn.getAttribute("data-mob"));
                return;
            }
            const item = findRow(id);
            if (!item || !uid)
                return;
            const { b, ledger } = item;
            const bId = b.id || "";
            const getLiveB = () => (getState().borrowers || []).find((x) => x && x.id === bId) || b;
            const runLocked = async (fn) => {
                const lockKey = `${act}:${id}`;
                if (busyActionKeys.has(lockKey))
                    return;
                busyActionKeys.add(lockKey);
                actBtn.disabled = true;
                try {
                    return await fn();
                }
                finally {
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
                        if (!ok)
                            return;
                        await syncInterestToCurrentRate(uid, getLiveB(), activeYm, email);
                        showToast(`✅ व्याज आता % दराने (${formatPaiseInr(expIntP)}) अचूक लागू झाले!`, "ok");
                    });
                    return;
                }
                if (act === "quick-focus-pay") {
                    openCardId = bId;
                    activeTabByCard.set(bId, "ledger");
                    renderBorrowersSection(listEl.parentElement, true);
                    setTimeout(() => document.getElementById(`payInp_${bId}`)?.focus(), 60);
                    return;
                }
                if (act === "collect-pay") {
                    if (busyPayIds.has(bId))
                        return;
                    busyPayIds.add(bId);
                    actBtn.disabled = true;
                    try {
                        const amt = Number(document.getElementById(`payInp_${bId}`)?.value || 0);
                        const mode = document.getElementById(`payMode_${bId}`)?.value || "Cash";
                        const liveB = getLiveB();
                        const res = await collectMonthlyPayment(uid, liveB, { ym: activeYm, amount: amt, mode, userEmail: email });
                        if (res.status === "queued_offline")
                            showToast("📴 ऑफलाइन: Encrypted रांगेत सुरक्षित जतन झाले!", "ok");
                        else if (res.status === "duplicate")
                            showToast("⚠️ दुहेरी पेमेंट रोखले गेले.", "err");
                        else {
                            await maybeAutoPostCashbook({ uid, txId: res.txId, kind: "borrower", accountId: liveB.id || "", name: liveB.name || "ग्राहक", amount: amt, mode, date: getIstTodayIso(), label: `${fmtYmMr(activeYm)} व्याज जमा` });
                            if (amt >= ledger.totalPayable) {
                                try {
                                    const todayIso = getIstTodayIso();
                                    const curProms = getUnifiedPromises(liveB);
                                    let changed = false;
                                    const nextProms = curProms.map((p) => {
                                        if (p.status !== "done" && (p.date <= todayIso || p.date.startsWith(activeYm))) {
                                            changed = true;
                                            return { ...p, status: "done" };
                                        }
                                        return p;
                                    });
                                    if (changed)
                                        await saveUnifiedPromises(uid, getLiveB(), nextProms, { userEmail: email });
                                }
                                catch { }
                            }
                            showToast(`✅ ₹${amt.toLocaleString("en-IN")} यशस्वीरित्या जमा झाले!`, "ok");
                        }
                    }
                    finally {
                        actBtn.disabled = false;
                        setTimeout(() => busyPayIds.delete(bId), 1200);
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
                        if (!ok)
                            return;
                        const resPr = await openPromptDialog({
                            title: "जमा रद्द कारण",
                            label: "रद्द करण्याचे कारण *",
                            placeholder: "उदा. चुकीची रक्कम / डबल नोंद",
                            confirmText: "Reset करा"
                        });
                        if (!resPr?.value?.trim())
                            return;
                        const info = await resetMonthPayment(uid, getLiveB(), activeYm, email, resPr.value.trim());
                        showToast(info?.walletAdjusted
                            ? "↺ जमा नोंद Reset झाली (Passbook व वॉलेट दोन्ही अपडेट झाले)."
                            : "↺ जमा नोंद Reset व Passbook Reversal पूर्ण झाले.", "ok");
                    });
                    return;
                }
                if (act === "add-manual-due") {
                    openManualPastDueModal(b, ledger, activeYm);
                    return;
                }
                if (act === "pay-past") {
                    if (busyPayIds.has(bId))
                        return;
                    const curMode = document.getElementById(`payMode_${bId}`)?.value || "Cash";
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
                    if (!resPr || amt <= 0)
                        return;
                    busyPayIds.add(bId);
                    actBtn.disabled = true;
                    try {
                        const mode = resPr.selected || curMode;
                        const res = await payPastDueAmount(uid, b, { ym: activeYm, amount: amt, mode, userEmail: email });
                        if (res.status === "duplicate")
                            showToast("⚠️ दुहेरी पेमेंट रोखले गेले.", "err");
                        else {
                            await maybeAutoPostCashbook({ uid, txId: res.txId, kind: "borrower", accountId: bId, name: b.name || "ग्राहक", amount: res.amtRupees, mode, date: getIstTodayIso(), label: `${fmtYmMr(activeYm)} मागील बाकी जमा` });
                            showToast(`✅ मागील बाकीतून ₹${res.amtRupees.toLocaleString("en-IN")} सुरक्षित वजा झाले.`, "ok");
                        }
                    }
                    finally {
                        actBtn.disabled = false;
                        setTimeout(() => busyPayIds.delete(bId), 1200);
                    }
                    return;
                }
                if (act === "add-prin") {
                    await runLocked(async () => {
                        const curYm = getIstCurrentYm();
                        const defaultEffYm = ledger.paidThisMonthPaise > 0n ? nextYm(activeYm) : (activeYm < curYm ? curYm : activeYm);
                        const monthChoices = Array.from(new Set([activeYm, curYm, nextYm(activeYm), nextYm(curYm)]))
                            .filter((m) => !b.startYm || m >= b.startYm)
                            .sort()
                            .map((m) => ({
                            value: m,
                            label: m === activeYm
                                ? `याच महिन्यात व्याज लावा — ${fmtYmMr(m)}`
                                : m === nextYm(activeYm)
                                    ? `पुढच्या महिन्यापासून व्याज लावा — ${fmtYmMr(m)}`
                                    : `${fmtYmMr(m)} (${m}) पासून`,
                            selected: m === defaultEffYm
                        }));
                        const resPr = await openPromptDialog({
                            title: `अतिरिक्त मुद्दल — ${b.name}`,
                            message: `सध्याचे मुद्दल: ₹${ledger.principal.toLocaleString("en-IN")} • दर: ${Number(b.rate || 0)}% (${ledger.paidThisMonthPaise > 0n ? "चालू महिन्याचे व्याज जमा असल्याने पुढचा महिना निवडला आहे" : "याच किंवा पुढच्या महिन्यापासून व्याज निवडा"})`,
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
                            selectLabel: "नवीन मुद्दल कोणत्या महिन्यापासून लागू करायचे? *",
                            selectOptions: monthChoices,
                            checkboxLabel: ledger.isFixedInterest
                                ? `निश्चित व्याज (₹${ledger.fixedInterest}) बंद करून ${Number(b.rate || 0)}% दराने व्याज मोजा`
                                : "",
                            confirmText: "मुद्दल वाढवा"
                        });
                        const amt = Number(resPr?.value || 0);
                        if (!resPr || amt <= 0)
                            return;
                        const effYm = resPr.selected || defaultEffYm;
                        const oldPrin = ledger.principal;
                        await addExtraPrincipal(uid, getLiveB(), amt, "अतिरिक्त मुद्दल", email, { clearFixedInterest: Boolean(resPr.checked), effectiveYm: effYm });
                        const newPrin = oldPrin + amt;
                        showToast(`✅ अतिरिक्त मुद्दल +₹${amt.toLocaleString("en-IN")} (${fmtYmMr(effYm)} पासून) जोडले!`, "ok");
                        if (cleanMobile(b.mobile).length >= 10) {
                            const sendWa = await openConfirmDialog({
                                title: "WhatsApp पावती पाठवायची का?",
                                message: `जुने मुद्दल ₹${oldPrin.toLocaleString("en-IN")} + नवीन ₹${amt.toLocaleString("en-IN")} = एकूण ₹${newPrin.toLocaleString("en-IN")} (व्याज ${fmtYmMr(effYm)} पासून).`,
                                confirmText: "💬 WhatsApp पाठवा",
                                cancelText: "नंतर"
                            });
                            if (sendWa) {
                                const biz = String(getState().profile?.bizName || "व्याज हिशोब वही");
                                openWhatsApp(b.mobile, `नमस्कार *${b.name}*,\nअतिरिक्त मुद्दल नोंद कन्फर्मेशन:\n• जुने मुद्दल: ₹${oldPrin.toLocaleString("en-IN")}\n• अतिरिक्त मुद्दल: +₹${amt.toLocaleString("en-IN")}\n• एकूण नवीन मुद्दल: *₹${newPrin.toLocaleString("en-IN")}*\n• नवीन व्याज लागू: *${fmtYmMr(effYm)} पासून*\n— *${biz}*`);
                            }
                        }
                    });
                    return;
                }
                if (act === "red-prin") {
                    await runLocked(async () => {
                        const curYm = getIstCurrentYm();
                        const defaultEffYm = ledger.paidThisMonthPaise > 0n ? nextYm(activeYm) : (activeYm < curYm ? curYm : activeYm);
                        const monthChoices = Array.from(new Set([activeYm, curYm, nextYm(activeYm), nextYm(curYm)]))
                            .filter((m) => !b.startYm || m >= b.startYm)
                            .sort()
                            .map((m) => ({
                            value: m,
                            label: m === activeYm
                                ? `याच महिन्यापासून कमी करा — ${fmtYmMr(m)}`
                                : m === nextYm(activeYm)
                                    ? `पुढच्या महिन्यापासून कमी करा — ${fmtYmMr(m)}`
                                    : `${fmtYmMr(m)} (${m}) पासून`,
                            selected: m === defaultEffYm
                        }));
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
                            selectLabel: "मुद्दल कपात कोणत्या महिन्यापासून लागू करायची? *",
                            selectOptions: monthChoices,
                            checkboxLabel: ledger.isFixedInterest
                                ? `निश्चित व्याज (₹${ledger.fixedInterest}) बंद करून ${Number(b.rate || 0)}% दराने व्याज मोजा`
                                : "",
                            confirmText: "मुद्दल कमी करा"
                        });
                        const amt = Number(resPr?.value || 0);
                        if (!resPr || amt <= 0)
                            return;
                        const effYm = resPr.selected || defaultEffYm;
                        const oldPrin = ledger.principal;
                        await reducePrincipal(uid, getLiveB(), amt, "मुद्दल कपात", email, { clearFixedInterest: Boolean(resPr.checked), effectiveYm: effYm });
                        const newPrin = Math.max(0, oldPrin - amt);
                        if (newPrin <= 0 && ledger.totalPayable <= 0) {
                            try {
                                await closeAccount(uid, getLiveB(), 0, "पूर्ण मुद्दल परत झाल्याने खाते आपोआप बंद", email);
                            }
                            catch { }
                            showToast(`✅ पूर्ण मुद्दल जमा! ${b.name} चे खाते बंद (Closed) झाले.`, "ok");
                            const wantPdf = await openConfirmDialog({
                                title: "खाते पूर्ण जमा (No-Dues) पावती",
                                message: "मुद्दल ₹0 व बाकी ₹0 झाल्यामुळे हे खाते आता सक्रिय यादी व PDF मधून बाजूला केले आहे. No-Dues प्रमाणपत्र प्रिंट करायचे का?",
                                confirmText: "📄 No-Dues PDF काढा",
                                cancelText: "बंद करा"
                            });
                            if (wantPdf)
                                printNoDuesCertificate(getLiveB(), ledger);
                        }
                        else {
                            showToast(`✅ मुद्दल -₹${amt.toLocaleString("en-IN")} (${fmtYmMr(effYm)} पासून) कमी झाले!`, "ok");
                            if (cleanMobile(b.mobile).length >= 10) {
                                const sendWa = await openConfirmDialog({
                                    title: "मुद्दल कपात WhatsApp पाठवायचा का?",
                                    message: `जुने मुद्दल ₹${oldPrin.toLocaleString("en-IN")} - परत ₹${amt.toLocaleString("en-IN")} = शिल्लक ₹${newPrin.toLocaleString("en-IN")}.`,
                                    confirmText: "💬 WhatsApp पाठवा",
                                    cancelText: "नंतर"
                                });
                                if (sendWa) {
                                    const biz = String(getState().profile?.bizName || "व्याज हिशोब वही");
                                    openWhatsApp(b.mobile, `नमस्कार *${b.name}*,\nमुद्दल परत नोंद कन्फर्मेशन:\n• जुने मुद्दल: ₹${oldPrin.toLocaleString("en-IN")}\n• परत आलेले मुद्दल: -₹${amt.toLocaleString("en-IN")}\n• शिल्लक मुद्दल: *₹${newPrin.toLocaleString("en-IN")}*\n• लागू महिना: *${fmtYmMr(effYm)}*\n— *${biz}*`);
                                }
                            }
                        }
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
                        if (!resPr || amt <= 0)
                            return;
                        await creditAdvanceWallet(uid, getLiveB(), amt, activeYm, "अ‍ॅडव्हान्स वॉलेट जमा", email);
                        showToast(`💼 ₹${amt.toLocaleString("en-IN")} वॉलेटमध्ये सुरक्षित जमा!`, "ok");
                    });
                    return;
                }
                if (act === "wallet-apply") {
                    if (busyPayIds.has(bId))
                        return;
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
                    if (!resPr || amt <= 0)
                        return;
                    busyPayIds.add(bId);
                    actBtn.disabled = true;
                    try {
                        const res = await applyAdvanceWalletToMonth(uid, b, amt, activeYm, email);
                        if (res?.status === "duplicate")
                            showToast("⚠️ दुहेरी वॉलेट व्यवहार रोखला गेला.", "err");
                        else
                            showToast(`⚡ वॉलेटमधून ₹${amt.toLocaleString("en-IN")} एकाच सुरक्षित व्यवहारात लागू केले!`, "ok");
                    }
                    finally {
                        actBtn.disabled = false;
                        setTimeout(() => busyPayIds.delete(bId), 1200);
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
                        if (!ok)
                            return;
                        const res = await runOptInCompound(uid, getLiveB(), activeYm, email);
                        showToast(`✅ चक्रवाढ पूर्ण! नवीन मुद्दल ₹${res.newPrincipalRupees}`, "ok");
                    });
                    return;
                }
                if (act === "save-lock") {
                    await runLocked(async () => {
                        const terms = {
                            ratePeriod: document.getElementById(`lkPer_${bId}`)?.value || "monthly",
                            interestType: document.getElementById(`lkTyp_${bId}`)?.value || "reducing",
                            rate: Number(document.getElementById(`lkRate_${bId}`)?.value || 0),
                            principal: Number(document.getElementById(`lkPrin_${bId}`)?.value || 0),
                            fixedInterest: Math.max(0, Number(document.getElementById(`lkFix_${bId}`)?.value || 0)),
                            effectiveYm: document.getElementById(`lkYm_${bId}`)?.value || nextYm(activeYm)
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
                        if (!resPr)
                            return;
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
                            defaultValue: String(b.guarantor || ""),
                            required: false,
                            confirmText: "सेव्ह करा"
                        });
                        if (!resPr)
                            return;
                        await updateBorrower(uid, getLiveB(), { guarantor: resPr.value.trim() }, { saveVersion: false, userEmail: email });
                        showToast("✅ जामीनदार अपडेट झाला.", "ok");
                    });
                    return;
                }
                if (act === "save-note") {
                    await runLocked(async () => {
                        const txt = document.getElementById(`noteInp_${bId}`)?.value || "";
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
                    const biz = String(st.profile?.bizName || "व्याज हिशोब वही");
                    openWhatsApp(b.mobile, `🧾 *व्याज पावती — ${biz}*\n• ग्राहक: *${b.name}*\n• महिना: *${fmtYmMr(activeYm)}*\n• जमा: *₹${ledger.collectedInMonth.toLocaleString("en-IN")}*\n• एकूण बाकी: *₹${ledger.totalPayable.toLocaleString("en-IN")}*\n• दिनांक: ${fmtDateShort(getIstTodayIso())}`);
                    return;
                }
                if (act === "wa-remind") {
                    const biz = String(st.profile?.bizName || "व्याज हिशोब वही");
                    openWhatsApp(b.mobile, `नमस्कार *${b.name}*,\nआपली ${fmtYmMr(activeYm)} पर्यंतची एकूण व्याज/बाकी रक्कम *₹${ledger.totalPayable.toLocaleString("en-IN")}* देय आहे.\nकृपया वेळेवर जमा करावी. धन्यवाद!\n— *${biz}*`);
                    return;
                }
                if (act === "full-edit") {
                    openEditBorrowerModal(b);
                    return;
                }
                if (act === "passbook") {
                    openPassbookModal(b);
                    return;
                }
                if (act === "receipt") {
                    openDigitalReceiptModal(b, ledger, activeYm);
                    return;
                }
                if (act === "papers") {
                    void import("./loan-papers.js").then((m) => m.openLoanPapers(b));
                    return;
                }
                if (act === "vachan") {
                    openVachanChitthiModal(b);
                    return;
                }
                if (act === "docs") {
                    openDocsModal(b);
                    return;
                }
                if (act === "foreclose") {
                    void import("./foreclosure.js").then((m) => m.openForeclosureModal(b));
                    return;
                }
                if (act === "no-dues-pdf") {
                    printNoDuesCertificate(getLiveB(), ledger);
                    return;
                }
                if (act === "close-acc") {
                    void import("./foreclosure.js").then((m) => m.openForeclosureModal(b));
                    return;
                }
                if (act === "reopen") {
                    await runLocked(async () => {
                        const ok = await openConfirmDialog({
                            title: "खाते पुन्हा सुरू करा",
                            message: `'${b.name}' चे बंद खाते पुन्हा Active करायचे का?`,
                            confirmText: "हो, Active करा"
                        });
                        if (!ok)
                            return;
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
                        if (!ok)
                            return;
                        await softDeleteBorrower(uid, getLiveB(), email);
                        openCardId = null;
                        showToast("🗑️ खाते Recycle Bin मध्ये गेले.", "ok");
                    });
                    return;
                }
            }
            catch (err) {
                showToast("❌ " + (err?.message || "एरर आला"), "err");
            }
            return;
        }
        const front = target.closest("[data-toggle-card]");
        if (front) {
            const id = front.getAttribute("data-toggle-card");
            if (openCardId && openCardId !== id)
                activeTabByCard.delete(openCardId);
            if (openCardId === id && id)
                activeTabByCard.delete(id);
            openCardId = openCardId === id ? null : id;
            if (openCardId)
                activeTabByCard.set(openCardId, "ledger");
            renderBorrowersSection(listEl.parentElement, true);
        }
    };
    listEl.onkeydown = (ev) => {
        if (ev.key !== "Enter" && ev.key !== " ")
            return;
        const target = ev.target;
        if (!target || /^(INPUT|SELECT|TEXTAREA|BUTTON|A)$/.test(target.tagName))
            return;
        const trigger = target.closest("[data-act],[data-toggle-card]");
        if (trigger) {
            ev.preventDefault();
            trigger.click();
        }
    };
}
export function closeExpandedBorrowerCard(containerEl) {
    if (!openCardId)
        return false;
    activeTabByCard.delete(openCardId);
    openCardId = null;
    const root = containerEl || (typeof document !== "undefined" ? document.getElementById("borrowersRoot") : null);
    if (root)
        renderBorrowersSection(root, true);
    return true;
}
export function jumpToBorrowerCard(containerEl, borrowerId) {
    if (!borrowerId)
        return;
    const st = getState();
    const target = (st.borrowers || []).find((x) => x && x.id === borrowerId);
    const accMode = target && (target.accountStatus === "closed" || target.isClosed) ? "closed" : "active";
    openCardId = borrowerId;
    activeTabByCard.set(borrowerId, "ledger");
    updateFilters({ search: "", status: "all", job: "all", account: accMode });
    renderBorrowersSection(containerEl, true);
    setTimeout(() => {
        const escapedId = typeof CSS !== "undefined" && typeof CSS.escape === "function"
            ? CSS.escape(borrowerId)
            : borrowerId.replace(/["\\]/g, "\\$&");
        const card = containerEl?.querySelector(`[data-card-id="${escapedId}"]`);
        if (card)
            card.scrollIntoView({ behavior: "smooth", block: "center" });
    }, 90);
}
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
                if (!card)
                    return;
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
                    if (saveBtn?.disabled)
                        return;
                    const curSt = getState();
                    const uid = curSt.user?.uid;
                    if (!uid)
                        return;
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
                        nextList = localList.map((p) => p.id === editingId ? { ...p, date: picked.iso, amount: amtNum, note: noteTxt } : p);
                    }
                    else {
                        nextList = [
                            ...localList,
                            { id: `pr_${Date.now()}`, date: picked.iso, amount: amtNum, note: noteTxt, status: "pending" }
                        ];
                    }
                    if (saveBtn)
                        saveBtn.disabled = true;
                    try {
                        await saveUnifiedPromises(uid, liveB, nextList, { userEmail: curSt.user?.email || "" });
                        localList = nextList;
                        const wasEdit = Boolean(editingId);
                        editingId = null;
                        selDate = getIstTodayIso(0);
                        selAmt = ledger.totalPayable > 0 ? String(ledger.totalPayable) : "";
                        selNote = "";
                        showToast(wasEdit ? `✅ वायदा ${fmtDateShort(picked.iso)} अपडेट झाला!` : `✅ नवीन वायदा ${fmtDateShort(picked.iso)} सेव्ह झाला!`, "ok");
                        renderInner();
                    }
                    catch (err) {
                        showToast("❌ वायदा सेव्ह एरर: " + (err?.message || "अज्ञात एरर"), "err");
                    }
                    finally {
                        if (saveBtn)
                            saveBtn.disabled = false;
                    }
                });
                card.querySelectorAll("[data-pm-edit]").forEach((btn) => {
                    btn.addEventListener("click", () => {
                        const pid = btn.getAttribute("data-pm-edit");
                        const hit = localList.find((x) => x.id === pid);
                        if (!hit)
                            return;
                        editingId = hit.id;
                        selDate = hit.date;
                        selAmt = hit.amount > 0 ? String(hit.amount) : "";
                        selNote = hit.note || "";
                        renderInner();
                    });
                });
                card.querySelectorAll("[data-pm-toggle]").forEach((el) => {
                    const btn = el;
                    btn.addEventListener("click", async () => {
                        if (btn.disabled)
                            return;
                        const curSt = getState();
                        const uid = curSt.user?.uid;
                        const pid = btn.getAttribute("data-pm-toggle");
                        if (!uid || !pid)
                            return;
                        const liveB = (curSt.borrowers || []).find((x) => x && x.id === b.id) || b;
                        const nextList = localList.map((p) => (p.id === pid ? { ...p, status: p.status === "done" ? "pending" : "done" } : p));
                        btn.disabled = true;
                        try {
                            await saveUnifiedPromises(uid, liveB, nextList, { userEmail: curSt.user?.email || "" });
                            localList = nextList;
                            renderInner();
                        }
                        catch (err) {
                            showToast("❌ एरर: " + (err?.message || "अज्ञात एरर"), "err");
                        }
                        finally {
                            btn.disabled = false;
                        }
                    });
                });
                card.querySelectorAll("[data-pm-del]").forEach((el) => {
                    const btn = el;
                    btn.addEventListener("click", async () => {
                        if (btn.disabled)
                            return;
                        const curSt = getState();
                        const uid = curSt.user?.uid;
                        const pid = btn.getAttribute("data-pm-del");
                        if (!uid || !pid)
                            return;
                        if (!await openConfirmDialog({ title: "वायदा काढा", message: "हा वायदा काढून टाकायचा का?", confirmText: "हो, काढा", danger: true }))
                            return;
                        const liveB = (getState().borrowers || []).find((x) => x && x.id === b.id) || b;
                        const nextList = localList.filter((p) => p.id !== pid);
                        btn.disabled = true;
                        try {
                            await saveUnifiedPromises(uid, liveB, nextList, { userEmail: curSt.user?.email || "" });
                            localList = nextList;
                            if (editingId === pid)
                                editingId = null;
                            showToast("🗑️ वायदा काढला.", "ok");
                            renderInner();
                        }
                        catch (err) {
                            showToast("❌ एरर: " + (err?.message || "अज्ञात एरर"), "err");
                        }
                        finally {
                            btn.disabled = false;
                        }
                    });
                });
            }
        });
    };
    renderInner();
}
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
                if (!card)
                    return;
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
                    if (saveBtn?.disabled)
                        return;
                    const curSt = getState();
                    const uid = curSt.user?.uid;
                    if (!uid)
                        return;
                    const amtNum = Number(card.querySelector("#mpdAmtInp")?.value || 0);
                    if (saveBtn)
                        saveBtn.disabled = true;
                    try {
                        const savedAmt = await saveManualPastDue(uid, getLiveBorrower(), selYm, amtNum, curSt.user?.email || "");
                        localDues[selYm] = savedAmt;
                        showToast(`✅ ${fmtYmMr(selYm)} ची बाकी ₹${savedAmt.toLocaleString("en-IN")} सुरक्षित सेव्ह झाली!`, "ok");
                        renderInner();
                    }
                    catch (err) {
                        showToast("❌ " + (err?.message || "सेव्ह एरर"), "err");
                    }
                    finally {
                        if (saveBtn)
                            saveBtn.disabled = false;
                    }
                });
                card.querySelectorAll("[data-mpd-edit]").forEach((btn) => {
                    btn.addEventListener("click", () => {
                        const ymKey = btn.getAttribute("data-mpd-edit");
                        if (!ymKey)
                            return;
                        const [yS, mS] = ymKey.split("-");
                        selYear = parseInt(yS, 10) || curYear;
                        selMonth = mS || "01";
                        renderInner();
                        setTimeout(() => document.getElementById("mpdAmtInp")?.focus(), 40);
                    });
                });
                card.querySelectorAll("[data-mpd-del]").forEach((el) => {
                    const btn = el;
                    btn.addEventListener("click", async () => {
                        if (btn.disabled)
                            return;
                        const ymKey = btn.getAttribute("data-mpd-del");
                        const curSt = getState();
                        const uid = curSt.user?.uid;
                        if (!ymKey || !uid)
                            return;
                        if (!await openConfirmDialog({ title: "बाकी नोंद काढा", message: `${fmtYmMr(ymKey)} ची मॅन्युअल बाकी नोंद काढून टाकायची का?`, confirmText: "हो, काढा", danger: true }))
                            return;
                        btn.disabled = true;
                        try {
                            await deleteManualPastDue(uid, getLiveBorrower(), ymKey, curSt.user?.email || "");
                            delete localDues[ymKey];
                            showToast(`🗑️ ${fmtYmMr(ymKey)} ची बाकी नोंद काढली.`, "ok");
                            renderInner();
                        }
                        catch (err) {
                            showToast("❌ " + (err?.message || "डिलीट एरर"), "err");
                        }
                        finally {
                            btn.disabled = false;
                        }
                    });
                });
            }
        });
    };
    renderInner();
}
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
      <div class="field"><label>व्याज कधीपासून लावायचे?</label><select id="abStartMode"><option value="current">याच महिन्यापासून (चालू महिना)</option><option value="next">पुढच्या महिन्यापासून</option></select></div>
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
            if (!card)
                return;
            card.querySelector("#abCloseBtn")?.addEventListener("click", () => closeModal("addBorrowerModal"));
            const syncNewStartYm = () => {
                const dEl = card.querySelector("#abDate");
                const mEl = card.querySelector("#abStartMode");
                const ymEl = card.querySelector("#abYm");
                if (!ymEl)
                    return;
                const baseYm = (dEl?.value && dEl.value.length >= 7) ? dEl.value.slice(0, 7) : getIstCurrentYm();
                ymEl.value = mEl?.value === "next" ? nextYm(baseYm) : baseYm;
            };
            card.querySelector("#abDate")?.addEventListener("change", syncNewStartYm);
            card.querySelector("#abStartMode")?.addEventListener("change", syncNewStartYm);
            card.querySelector("#abSaveBtn")?.addEventListener("click", async (ev) => {
                const saveBtn = ev.currentTarget;
                if (saveBtn?.disabled)
                    return;
                const curSt = getState();
                if (!curSt.user)
                    return;
                if (saveBtn)
                    saveBtn.disabled = true;
                try {
                    const v = (id) => card.querySelector("#" + id)?.value || "";
                    const addRes = await addBorrower(curSt.user.uid, {
                        name: v("abName"),
                        mobile: v("abMob"),
                        principal: v("abPrin"),
                        rate: v("abRate"),
                        ratePeriod: v("abPer"),
                        interestType: v("abType"),
                        loanDate: v("abDate"),
                        startYm: v("abYm"),
                        interestDay: v("abDay"),
                        customDue: v("abDue"),
                        guarantor: v("abGuar"),
                        jobType: v("abJob"),
                        companyDept: v("abDept"),
                        promiseDate1: v("abP1"),
                        lateFeePerDay: v("abLate"),
                        note: v("abNote")
                    }, curSt.user.email);
                    closeModal("addBorrowerModal");
                    const isQueued = typeof addRes === "object" && addRes?.status === "queued_offline";
                    showToast(isQueued ? "📴 ऑफलाइन: नवीन खाते रांगेत सुरक्षित जतन!" : "✅ नवीन ग्राहक खाते जोडले गेले!", "ok");
                }
                catch (err) {
                    showToast("❌ " + (err?.message || "एरर आला"), "err");
                }
                finally {
                    if (saveBtn)
                        saveBtn.disabled = false;
                }
            });
        }
    });
}
export function openEditBorrowerModal(b) {
    const curFixedInt = b.fixedMonthlyInterest !== undefined && b.fixedMonthlyInterest !== null && String(b.fixedMonthlyInterest) !== ""
        ? b.fixedMonthlyInterest
        : (b.fixedInterest || 0);
    const openingBaseline = b.v17OpeningPrincipal !== undefined && b.v17OpeningPrincipal !== null && String(b.v17OpeningPrincipal) !== ""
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
      <div class="field"><label>मूळ मुद्दल (₹)</label><input type="number" readonly min="0" step="0.01" id="ebOrig" value="${esc(openingBaseline)}" /></div>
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
            if (!card)
                return;
            card.querySelector("#ebCloseBtn")?.addEventListener("click", () => closeModal("editBorrowerModal"));
            card.querySelector("#ebSaveBtn")?.addEventListener("click", async (ev) => {
                const saveBtn = ev.currentTarget;
                if (saveBtn?.disabled)
                    return;
                const curSt = getState();
                if (!curSt.user)
                    return;
                const liveB = (curSt.borrowers || []).find((x) => x && x.id === b.id) || b;
                const v = (id) => card.querySelector("#" + id)?.value || "";
                const rawPrin = v("ebPrin").trim();
                const nextPrin = rawPrin === "" ? NaN : Number(rawPrin);
                if (!Number.isFinite(nextPrin) || nextPrin < 0) {
                    showToast("सध्याचे मुद्दल वैध (>= 0) असणे आवश्यक आहे.", "err");
                    return;
                }
                const patch = {
                    name: v("ebName").trim(),
                    mobile: cleanMobile(v("ebMob")),
                    principal: nextPrin,
                    rate: Number(v("ebRate") || 0),
                    ratePeriod: v("ebPer") || "monthly",
                    interestType: v("ebType") || "reducing",
                    fixedMonthlyInterest: Math.max(0, Number(v("ebFix") || 0)),
                    loanDate: v("ebDate") || "",
                    startYm: v("ebYm") || liveB.startYm,
                    interestDay: Number(v("ebDay") || 0),
                    guarantor: v("ebGuar").trim(),
                    jobType: v("ebJob") || "",
                    companyDept: v("ebDept").trim(),
                    retirementDate: v("ebRet") || "",
                    lateFeePerDay: Math.max(0, Number(v("ebLate") || 0)),
                    note: v("ebNote").trim()
                };
                if (saveBtn)
                    saveBtn.disabled = true;
                try {
                    await updateBorrower(curSt.user.uid, liveB, patch, { saveVersion: true, userEmail: curSt.user.email });
                    closeModal("editBorrowerModal");
                    showToast("✅ माहिती सेव्ह झाली!", "ok");
                }
                catch (err) {
                    showToast("❌ " + (err?.message || "एरर आला"), "err");
                }
                finally {
                    if (saveBtn)
                        saveBtn.disabled = false;
                }
            });
        }
    });
}
export { buildPassbookData, openDrillListModal };
function printNoDuesCertificate(b, ledger) {
    const st = getState();
    const biz = String(st.profile?.bizName || "व्याज हिशोब वही").trim();
    const owner = [st.profile?.ownerName, st.profile?.mobile].filter(Boolean).join(" • ");
    const todayStr = fmtDateShort(getIstTodayIso());
    const origPrin = Number(b.originalPrincipal || b.v17OpeningPrincipal || ledger.principal || 0);
    const html = `
    <div style="border:2px solid #0f172a; border-radius:10px; padding:22px; max-width:680px; margin:0 auto;">
      <div style="text-align:center; border-bottom:1.5px solid #0f172a; padding-bottom:12px; margin-bottom:16px;">
        <div style="font-size:18px; font-weight:800;">${esc(biz)}</div>
        ${owner ? `<div style="font-size:11px; color:#334155;">${esc(owner)}</div>` : ""}
        <div style="margin-top:8px; font-size:15px; font-weight:800; color:#047857;">खाते पूर्ण जमा / NO-DUES प्रमाणपत्र</div>
      </div>
      <div style="font-size:12.5px; line-height:1.85; color:#0f172a;">
        <p><strong>दिनांक:</strong> ${esc(todayStr)}</p>
        <p>याद्वारे प्रमाणित करण्यात येते की, श्री./सौ. <strong>${esc(b.name || "ग्राहक")}</strong>${b.mobile ? ` (मोबाईल: ${esc(b.mobile)})` : ""} यांनी घेतलेल्या कर्जाची (मूळ मुद्दल: <strong>₹${origPrin.toLocaleString("en-IN")}</strong>, कर्ज दिनांक: ${esc(fmtDateShort(b.loanDate || b.startYm || ""))}) संपूर्ण मुद्दल व व्याजाची रक्कम पूर्णपणे जमा केली आहे.</p>
        <p>आज रोजी त्यांच्या खात्यावर शिल्लक मुद्दल <strong>₹${Math.max(0, ledger.principal).toLocaleString("en-IN")}</strong> व शिल्लक व्याज/बाकी <strong>₹${Math.max(0, ledger.totalPayable).toLocaleString("en-IN")}</strong> आहे. या खात्यासंदर्भात कोणतीही थकबाकी राहिलेली नाही.</p>
      </div>
      <div style="display:flex; justify-content:space-between; margin-top:40px; font-size:12px; font-weight:700;">
        <div>ग्राहक सही</div>
        <div>अधिकृत सही (${esc(biz)})</div>
      </div>
    </div>
  `;
    printPureWhiteA4(html);
}
