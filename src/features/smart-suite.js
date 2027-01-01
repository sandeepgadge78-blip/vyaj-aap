import { getState, getUnifiedMonthReport } from "../core/store.js";
import { formatRupeesInr, fmtYmMr, getIstTodayIso, getIstCurrentYm, getIstParts, parseStrictDate, toPaise, paiseToRupees } from "../core/ledger-v16.js";
import { getLastBackupMeta, getWeeklyBackupReminderState } from "../data/backup-vault.js";
import { collectMonthlyPayment } from "../data/borrowers-repo.js";
import { maybeAutoPostCashbook } from "../data/cashbook-repo.js";
import { computeCustomerRisk } from "../core/customer-risk.js";
import { esc, cleanMobile, fmtDateShort, matchesSmartSearch, showToast, triggerCall, openWhatsApp, openModal, closeModal, buildRingSvg } from "../ui/dom-utils.js";
import { svgIcon } from "../ui/icons.js";
const CUSTOM_DASH_KEY = "vyaj_custom_dash_layout_v2";
function getDashStorageKey() {
    const uid = getState().user?.uid;
    return uid ? `${CUSTOM_DASH_KEY}:${uid}` : CUSTOM_DASH_KEY;
}
export const DEFAULT_DASH_SECTIONS = [
    { id: "modeStrip", label: "Simple / Pro / Enterprise 360 मोड पट्टी", visible: true },
    { id: "alerts", label: "उधारी व व्याज वायदा अलर्ट पट्टी", visible: true },
    { id: "monthHero", label: "महिना Hero कार्ड (PDF / Excel / नोंदी / दिवस)", visible: true },
    { id: "kpiPair", label: "मुख्य KPI (सक्रिय खाती व एकूण मुद्दल)", visible: true },
    { id: "interestRing", label: "मासिक व्याज व जमा (Dual-Ring)", visible: true },
    { id: "pendingRing", label: "बाकी व्याज विभागणी (Dual-Ring)", visible: true },
    { id: "healthCard", label: "Business Health Score (0-100)", visible: true },
    { id: "backupBar", label: "Live Backup व Vault पट्टी", visible: true },
    { id: "toolsStrip", label: "Tools, Analytics, Risk, Audit व शोध पट्टी", visible: true }
];
export function getDashboardLayout() {
    try {
        const raw = localStorage.getItem(getDashStorageKey()) ?? localStorage.getItem(CUSTOM_DASH_KEY) ?? "null";
        const saved = JSON.parse(raw);
        if (!Array.isArray(saved) || !saved.length) {
            return DEFAULT_DASH_SECTIONS.map((s) => ({ ...s }));
        }
        const defaultMap = new Map(DEFAULT_DASH_SECTIONS.map((s) => [s.id, s]));
        const out = [];
        const seen = new Set();
        saved.forEach((item) => {
            if (item && defaultMap.has(item.id) && !seen.has(item.id)) {
                seen.add(item.id);
                out.push({
                    ...defaultMap.get(item.id),
                    visible: item.visible !== false
                });
            }
        });
        DEFAULT_DASH_SECTIONS.forEach((def) => {
            if (!seen.has(def.id))
                out.push({ ...def });
        });
        return out;
    }
    catch {
        return DEFAULT_DASH_SECTIONS.map((s) => ({ ...s }));
    }
}
export function saveDashboardLayout(layout) {
    const clean = (Array.isArray(layout) ? layout : DEFAULT_DASH_SECTIONS).map((x) => ({
        id: x.id,
        visible: x.visible !== false
    }));
    try {
        localStorage.setItem(getDashStorageKey(), JSON.stringify(clean));
    }
    catch { }
}
export function openCustomDashboardModal(onLayoutChanged) {
    let draft = getDashboardLayout();
    const renderInner = () => {
        const rowsHtml = draft.map((sec, idx) => `
      <div class="meta-box row-between" style="margin-bottom:6px; padding:7px 9px; gap:6px; opacity:${sec.visible ? "1" : "0.55"};">
        <label class="row" style="gap:8px; flex:1; min-width:0; cursor:pointer;">
          <input type="checkbox" data-cd-vis="${idx}" ${sec.visible ? "checked" : ""} />
          <span style="font-size:0.78rem; font-weight:700;">${esc(sec.label)}</span>
        </label>
        <div class="row" style="gap:4px; flex-shrink:0;">
          <button type="button" class="xs" data-cd-up="${idx}" ${idx === 0 ? "disabled style='opacity:0.35;'" : ""} title="वर न्या">▲</button>
          <button type="button" class="xs" data-cd-dn="${idx}" ${idx === draft.length - 1 ? "disabled style='opacity:0.35;'" : ""} title="खाली न्या">▼</button>
        </div>
      </div>
    `).join("");
        openModal("customDashboardModal", `
      <div class="modal-head">
        <div>
          <h3>${svgIcon("sliders", 16)} कस्टम डॅशबोर्ड लेआउट</h3>
          <div class="muted" style="font-size:0.7rem;">आवडीनुसार कार्ड्स लपवा किंवा वर-खाली हलवा</div>
        </div>
        <button type="button" class="sm" id="cdCloseBtn">बंद</button>
      </div>
      <div style="max-height:54vh; overflow-y:auto; margin-bottom:10px;">${rowsHtml}</div>
      <div class="row" style="gap:6px;">
        <button type="button" class="warn sm" style="flex:1;" id="cdResetBtn">डीफॉल्ट करा</button>
        <button type="button" class="success sm" style="flex:1;" id="cdSaveBtn">बदल लागू करा</button>
      </div>
    `, {
            maxWidth: "480px",
            onAfterRender: (card) => {
                if (!card)
                    return;
                card.querySelector("#cdCloseBtn")?.addEventListener("click", () => closeModal("customDashboardModal"));
                card.querySelectorAll("[data-cd-vis]").forEach((el) => {
                    const chk = el;
                    chk.addEventListener("change", () => {
                        const i = Number(chk.getAttribute("data-cd-vis"));
                        if (draft[i])
                            draft[i].visible = chk.checked;
                        renderInner();
                    });
                });
                card.querySelectorAll("[data-cd-up]").forEach((btn) => {
                    btn.addEventListener("click", () => {
                        const i = Number(btn.getAttribute("data-cd-up"));
                        if (i > 0) {
                            [draft[i - 1], draft[i]] = [draft[i], draft[i - 1]];
                            renderInner();
                        }
                    });
                });
                card.querySelectorAll("[data-cd-dn]").forEach((btn) => {
                    btn.addEventListener("click", () => {
                        const i = Number(btn.getAttribute("data-cd-dn"));
                        if (i < draft.length - 1) {
                            [draft[i + 1], draft[i]] = [draft[i], draft[i + 1]];
                            renderInner();
                        }
                    });
                });
                card.querySelector("#cdResetBtn")?.addEventListener("click", () => {
                    draft = DEFAULT_DASH_SECTIONS.map((s) => ({ ...s }));
                    saveDashboardLayout(draft);
                    onLayoutChanged?.();
                    showToast("डॅशबोर्ड डीफॉल्ट लेआउटवर आला.", "ok");
                    renderInner();
                });
                card.querySelector("#cdSaveBtn")?.addEventListener("click", () => {
                    if (!draft.some((x) => x.visible)) {
                        showToast("किमान एक तरी डॅशबोर्ड कार्ड चालू ठेवा.", "err");
                        return;
                    }
                    saveDashboardLayout(draft);
                    closeModal("customDashboardModal");
                    onLayoutChanged?.();
                    showToast("कस्टम डॅशबोर्ड सेव्ह झाले!", "ok");
                });
            }
        });
    };
    renderInner();
}
function countOverduePromisesForHealth(rows, todayIso) {
    let overdue = 0;
    (rows || []).forEach(({ b, ledger }) => {
        if (ledger.isClosed || ledger.totalPayable <= 0)
            return;
        const dates = [];
        if (Array.isArray(b.promiseList)) {
            b.promiseList.forEach((p) => {
                if (p && p.status !== "done") {
                    const pd = parseStrictDate(p.date);
                    if (pd.valid)
                        dates.push(pd.iso);
                }
            });
        }
        [b.promiseDate1, b.promiseDate2, b.promiseDate3].forEach((d) => {
            const pd = parseStrictDate(d);
            if (pd.valid)
                dates.push(pd.iso);
        });
        if (!dates.length)
            return;
        const hasUpcoming = dates.some((d) => d >= todayIso);
        const hasPast = dates.some((d) => d < todayIso);
        if (!hasUpcoming && hasPast)
            overdue += 1;
    });
    return overdue;
}
export function computeBusinessHealthScore(st = getState(), report = getUnifiedMonthReport()) {
    const s = report.summary;
    const activeCount = s.activeCount || 0;
    const todayIso = getIstTodayIso(0);
    const ist = getIstParts();
    const bkMeta = getLastBackupMeta();
    if (activeCount === 0) {
        return {
            score: 100,
            grade: "नवीन",
            label: "सक्रिय खाती नाहीत",
            color: "#7dd3fc",
            icon: "●",
            highRiskCount: 0,
            medRiskCount: 0,
            overduePromises: 0,
            pillars: [],
            tips: ["नवीन ग्राहक खाती जोडल्यावर तुमच्या व्यवसायाचा 0–100 Health Score येथे दिसेल."]
        };
    }
    let collectionScore = 0;
    let collectionNote = `${s.collectionPct}% वसुली पूर्ण`;
    const isCurrentMonth = report.ym === getIstCurrentYm();
    if (isCurrentMonth && ist.day <= 5) {
        collectionScore = Math.min(30, Math.max(20, Math.round(20 + (s.collectionPct / 100) * 10)));
        collectionNote = `महिन्याची सुरुवात (${s.collectionPct}% जमा)`;
    }
    else if (isCurrentMonth) {
        const targetPct = Math.min(100, Math.max(25, Math.round((ist.day / 25) * 100)));
        const paceRatio = Math.min(1, s.collectionPct / targetPct);
        collectionScore = Math.round(paceRatio * 30);
        collectionNote = `${s.collectionPct}% जमा (लक्ष्य ~${targetPct}%)`;
    }
    else {
        collectionScore = Math.round((s.collectionPct / 100) * 30);
    }
    const pastRatio = s.expectedInterest > 0 ? (s.pastPending / s.expectedInterest) : 0;
    const pastDueScore = pastRatio === 0
        ? 25
        : Math.max(0, Math.round(25 - Math.min(25, pastRatio * 12.5)));
    let highRiskCount = 0;
    let medRiskCount = 0;
    (report.rows || []).forEach(({ b, ledger }) => {
        if (ledger.isClosed)
            return;
        const r = computeCustomerRisk(b, ledger, todayIso);
        if (r.level === "high")
            highRiskCount += 1;
        else if (r.level === "medium")
            medRiskCount += 1;
    });
    const weightedRisk = (highRiskCount + medRiskCount * 0.4) / activeCount;
    const riskScore = Math.max(0, Math.round(20 * (1 - Math.min(1, weightedRisk * 1.5))));
    const overduePromises = countOverduePromisesForHealth(report.rows, todayIso);
    const promiseScore = overduePromises === 0
        ? 15
        : Math.max(0, 15 - Math.min(15, Math.round((overduePromises / activeCount) * 45)));
    const bkAgeMs = bkMeta?.ts ? (Date.now() - bkMeta.ts) : Infinity;
    let safetyScore = 0;
    if (bkAgeMs <= 86400000)
        safetyScore += 6;
    else if (bkAgeMs <= 7 * 86400000)
        safetyScore += 3;
    if ((st.ui?.pendingOfflineCount || 0) === 0)
        safetyScore += 4;
    const totalScore = Math.max(0, Math.min(100, collectionScore + pastDueScore + riskScore + promiseScore + safetyScore));
    let grade = "A+";
    let label = "उत्कृष्ट स्थिती";
    let color = "#4ade80";
    const icon = "●";
    if (totalScore < 50) {
        grade = "C";
        label = "सुधारणा आवश्यक";
        color = "#f07178";
    }
    else if (totalScore < 70) {
        grade = "B";
        label = "लक्ष द्या";
        color = "#e5a952";
    }
    else if (totalScore < 85) {
        grade = "A";
        label = "मजबूत स्थिती";
        color = "#7dd3fc";
    }
    const pillars = [
        { name: "वसुली गती", pts: collectionScore, max: 30, note: collectionNote },
        { name: "मागील थकबाकी नियंत्रण", pts: pastDueScore, max: 25, note: s.pastPending > 0 ? `${s.pastPendingCount} खात्यांकडे थकबाकी` : "शून्य मागील थकबाकी" },
        { name: "परतफेड जोखीम संतुलन", pts: riskScore, max: 20, note: `जास्त जोखीम: ${highRiskCount} • मध्यम: ${medRiskCount}` },
        { name: "वायदा शिस्त", pts: promiseScore, max: 15, note: overduePromises > 0 ? `${overduePromises} थकीत वायदे` : "सर्व वायदे वेळेवर" },
        { name: "बॅकअप व सिंक सुरक्षा", pts: safetyScore, max: 10, note: bkAgeMs <= 86400000 ? "बॅकअप ताजा आहे" : "आजचा बॅकअप घ्या" }
    ];
    const tips = [];
    if (highRiskCount > 0)
        tips.push(`${highRiskCount} 'जास्त जोखीम' खात्यांशी प्राधान्याने संपर्क साधा.`);
    if (overduePromises > 0)
        tips.push(`${overduePromises} थकीत वायदे फॉलो-अप करा किंवा नवीन तारीख नोंदवा.`);
    if (s.pastPending > 0)
        tips.push(`मागील थकबाकी (${s.pastPendingCount} खाती) कमी केल्यास स्कोर झपाट्याने वाढेल.`);
    if (bkAgeMs > 86400000)
        tips.push("डेटा सुरक्षिततेसाठी आजचा Cloud + Local बॅकअप घ्या.");
    if ((st.ui?.pendingOfflineCount || 0) > 0)
        tips.push(`${st.ui.pendingOfflineCount} ऑफलाइन व्यवहार सिंक होणे बाकी आहेत.`);
    if (!tips.length)
        tips.push("तुमचा व्यवसाय अतिशय शिस्तबद्ध व सुरक्षित स्थितीत आहे!");
    return {
        score: totalScore,
        grade,
        label,
        color,
        icon,
        highRiskCount,
        medRiskCount,
        overduePromises,
        pillars,
        tips
    };
}
export function openBusinessHealthModal(actions = {}) {
    const st = getState();
    const report = getUnifiedMonthReport();
    const hide = st.ui.hideAmounts;
    const h = computeBusinessHealthScore(st, report);
    const pillarsHtml = h.pillars.map((p) => {
        const pct = Math.round((p.pts / p.max) * 100);
        const barCol = pct >= 80 ? "#4ade80" : pct >= 55 ? "#7dd3fc" : pct >= 35 ? "#e5a952" : "#f07178";
        return `
      <div class="meta-box" style="margin-bottom:6px; padding:8px 10px;">
        <div class="row-between" style="margin-bottom:4px;">
          <strong style="font-size:0.79rem;">${esc(p.name)}</strong>
          <strong style="font-size:0.8rem; color:${barCol};">${p.pts} / ${p.max}</strong>
        </div>
        <div style="height:6px; background:rgba(148,163,184,0.2); border-radius:99px; overflow:hidden; margin-bottom:4px;">
          <div style="width:${pct}%; height:100%; background:${barCol}; border-radius:99px;"></div>
        </div>
        <div class="muted" style="font-size:0.68rem;">${esc(p.note)}</div>
      </div>
    `;
    }).join("");
    const tipsHtml = h.tips.map((t) => `<div style="font-size:0.75rem; margin-bottom:4px;">• ${esc(t)}</div>`).join("");
    openModal("businessHealthModal", `
    <div class="modal-head">
      <div>
        <h3>${svgIcon("activity", 16)} Business Health Score (${esc(fmtYmMr(report.ym))})</h3>
        <div class="muted" style="font-size:0.7rem;">तुमच्या व्यवसायाचे ५-स्तरीय आर्थिक आरोग्य विश्लेषण</div>
      </div>
      <button type="button" class="sm" id="bhCloseBtn">बंद</button>
    </div>

    <div class="meta-box row-between" style="margin-bottom:10px; padding:12px; border-left:4px solid ${h.color};">
      <div>
        <div style="font-size:0.74rem;" class="muted">एकूण आरोग्य श्रेणी</div>
        <div style="font-size:1.25rem; font-weight:900; color:${h.color};">${h.score}/100 (${esc(h.grade)})</div>
        <div style="font-size:0.78rem; font-weight:700; margin-top:2px;">${esc(h.label)}</div>
        <div class="muted" style="font-size:0.68rem; margin-top:3px;">
          मुद्दल: ${formatRupeesInr(report.summary.totalPrincipal, hide)} • बाकी: ${formatRupeesInr(report.summary.totalPending, hide)}
        </div>
      </div>
      <div style="flex-shrink:0;">${buildRingSvg(h.score, h.color)}</div>
    </div>

    <div style="font-size:0.76rem; font-weight:800; margin-bottom:6px;">घटकनिहाय गुण (१०० पैकी)</div>
    ${pillarsHtml}

    <div class="meta-box" style="margin-top:8px; margin-bottom:10px; border-left:3px solid var(--accent);">
      <div style="font-size:0.76rem; font-weight:800; margin-bottom:5px;">सुधारण्यासाठी नेमक्या सूचना</div>
      ${tipsHtml}
    </div>

    <div class="row" style="gap:6px;">
      <button type="button" class="danger sm btn-ic-row" style="flex:1;" id="bhRiskBtn">${svgIcon("target", 13)} Risk (${h.highRiskCount})</button>
      <button type="button" class="teal sm btn-ic-row" style="flex:1;" id="bhAuditBtn">${svgIcon("shieldCheck", 13)} Audit</button>
      <button type="button" class="primary sm btn-ic-row" style="flex:1;" id="bhAnalyticsBtn">${svgIcon("barChart", 13)} Analytics</button>
    </div>
  `, {
        maxWidth: "520px",
        onAfterRender: (card) => {
            if (!card)
                return;
            card.querySelector("#bhCloseBtn")?.addEventListener("click", () => closeModal("businessHealthModal"));
            card.querySelector("#bhRiskBtn")?.addEventListener("click", () => {
                closeModal("businessHealthModal");
                actions.onOpenAnalytics?.("risk");
            });
            card.querySelector("#bhAuditBtn")?.addEventListener("click", () => {
                closeModal("businessHealthModal");
                actions.onOpenAudit?.();
            });
            card.querySelector("#bhAnalyticsBtn")?.addEventListener("click", () => {
                closeModal("businessHealthModal");
                actions.onOpenAnalytics?.("yearly");
            });
        }
    });
}
export function buildSmartNotifications(st = getState(), report = getUnifiedMonthReport()) {
    const todayIso = getIstTodayIso(0);
    const urgent = [];
    const risk = [];
    const system = [];
    (report.rows || []).forEach(({ b, ledger }) => {
        if (ledger.isClosed)
            return;
        const mob = cleanMobile(b.mobile);
        if (ledger.totalPayable > 0) {
            const pendingDates = [];
            if (Array.isArray(b.promiseList)) {
                b.promiseList.forEach((p) => {
                    if (p && p.status !== "done") {
                        const pd = parseStrictDate(p.date);
                        if (pd.valid)
                            pendingDates.push(pd.iso);
                    }
                });
            }
            [b.promiseDate1, b.promiseDate2, b.promiseDate3].forEach((d) => {
                const pd = parseStrictDate(d);
                if (pd.valid && !pendingDates.includes(pd.iso)) {
                    pendingDates.push(pd.iso);
                }
            });
            const isToday = pendingDates.includes(todayIso);
            const hasFuture = pendingDates.some((d) => d > todayIso);
            const pastDates = pendingDates.filter((d) => d < todayIso).sort((a, c) => c.localeCompare(a));
            if (isToday) {
                urgent.push({
                    kind: "borrower",
                    priority: 1,
                    id: b.id,
                    name: b.name || "ग्राहक",
                    mobile: mob,
                    amount: ledger.totalPayable,
                    badge: "आजचा वायदा",
                    sub: `दिनांक: ${fmtDateShort(todayIso)} • एकूण बाकी`
                });
            }
            else if (!hasFuture && pastDates.length) {
                urgent.push({
                    kind: "borrower",
                    priority: 2,
                    id: b.id,
                    name: b.name || "ग्राहक",
                    mobile: mob,
                    amount: ledger.totalPayable,
                    badge: "थकीत वायदा",
                    sub: `मुदत संपली: ${fmtDateShort(pastDates[0])}`
                });
            }
        }
        const r = computeCustomerRisk(b, ledger, todayIso);
        const pastMCount = (ledger.pastPendingMonths || []).filter((x) => x.remaining > 0).length;
        if (r.level === "high" || pastMCount >= 2) {
            risk.push({
                id: b.id,
                name: b.name || "ग्राहक",
                mobile: mob,
                amount: ledger.totalPayable,
                score: r.score,
                level: r.level,
                badge: `${r.label} (${r.score})`,
                sub: r.reasons.join(" • ") || `${pastMCount} महिने बाकी`
            });
        }
    });
    (report.udhaari?.rows || []).forEach((u) => {
        if (u.isFull || u.isConverted || !u.promiseDate || u.promiseDate > todayIso)
            return;
        urgent.push({
            kind: "udhaari",
            priority: u.promiseDate === todayIso ? 1 : 2,
            id: u.id,
            name: u.name || "व्यक्ती",
            mobile: cleanMobile(u.mobile),
            amount: Number(u.remP || 0n) / 100,
            badge: u.promiseDate === todayIso ? "आज उधारी वायदा" : "थकीत उधारी वायदा",
            sub: `वायदा तारीख: ${fmtDateShort(u.promiseDate)}`
        });
    });
    urgent.sort((a, c) => (a.priority - c.priority) || (c.amount - a.amount));
    risk.sort((a, c) => (c.score - a.score) || (c.amount - a.amount));
    const pendingOff = Number(st.ui?.pendingOfflineCount || 0);
    if (pendingOff > 0) {
        system.push({
            id: "sys_off_queue",
            level: "warn",
            title: `${pendingOff} ऑफलाइन व्यवहार सिंक बाकी`,
            sub: "इंटरनेट येताच आपोआप Firebase वर सिंक होतील.",
            act: "guardian",
            actLabel: "Guardian"
        });
    }
    if (!st.ui?.isOnline) {
        system.push({
            id: "sys_offline",
            level: "warn",
            title: "अ‍ॅप सध्या Offline Mode मध्ये आहे",
            sub: "तुम्ही व्यवहार व QR पावती ऑफलाइन वापरू शकता.",
            act: "",
            actLabel: ""
        });
    }
    const bkMeta = getLastBackupMeta();
    const bkAgeHours = bkMeta?.ts ? Math.round((Date.now() - bkMeta.ts) / 3600000) : 999;
    if (!bkMeta?.ts || bkAgeHours >= 24) {
        system.push({
            id: "sys_backup",
            level: "warn",
            title: bkMeta?.ts ? `शेवटचा बॅकअप ${bkAgeHours} तासांपूर्वीचा आहे` : "अजून बॅकअप घेतलेला नाही",
            sub: "डेटा सुरक्षिततेसाठी Cloud + Local बॅकअप घ्या.",
            act: "backup",
            actLabel: "बॅकअप घ्या"
        });
    }
    else {
        system.push({
            id: "sys_backup_ok",
            level: "ok",
            title: "आजचा डेटा बॅकअप सुरक्षित आहे",
            sub: `शेवटचा बॅकअप: ${new Date(bkMeta.ts).toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit" })}`,
            act: "vault",
            actLabel: "Vault"
        });
    }
    const hasData = Boolean((st.borrowers?.length || 0) + (st.udhaari?.length || 0) + (st.cashbook?.length || 0));
    const weeklyBk = getWeeklyBackupReminderState(st.user?.uid, todayIso);
    if (hasData && weeklyBk.due) {
        system.push({
            id: "sys_weekly_enc",
            level: "warn",
            title: weeklyBk.reason === "never" ? "मोबाईलवर Encrypted बॅकअप डाउनलोड बाकी" : `मोबाईल Encrypted बॅकअप ${weeklyBk.daysSince} दिवसांपूर्वी`,
            sub: "Downloads किंवा Google Drive / WhatsApp वर सुरक्षित प्रत सेव्ह करा.",
            act: "weekly_backup",
            actLabel: "⬇️ डाउनलोड"
        });
    }
    const delCnt = (st.borrowers || []).filter((b) => b && b.isDeleted).length;
    if (delCnt > 0) {
        system.push({
            id: "sys_recycle",
            level: "info",
            title: `Recycle Bin मध्ये ${delCnt} खाती आहेत`,
            sub: "हवे असल्यास Restore करा किंवा कायमचे साफ करा.",
            act: "recycle",
            actLabel: "Recycle Bin"
        });
    }
    const sysWarnCount = system.filter((x) => x.level === "warn").length;
    return {
        urgent,
        risk,
        system,
        totalBadge: urgent.length + sysWarnCount
    };
}
export function openSmartNotificationCenterModal(actions = {}, initialTab = "urgent") {
    let tab = initialTab;
    let autoSwitched = false;
    const renderInner = () => {
        const st = getState();
        const report = getUnifiedMonthReport();
        const hide = st.ui.hideAmounts;
        const biz = String(st.profile?.bizName || "व्याज हिशोब वही");
        const data = buildSmartNotifications(st, report);
        if (!autoSwitched) {
            autoSwitched = true;
            if (tab === "urgent" && !data.urgent.length && data.risk.length)
                tab = "risk";
        }
        let bodyHtml = "";
        if (tab === "urgent") {
            bodyHtml = data.urgent.length
                ? data.urgent.map((item) => `
            <div class="meta-box" style="margin-bottom:7px; border-left:3px solid ${item.kind === "udhaari" ? "var(--purple)" : "var(--danger)"};">
              <div class="row-between">
                <div style="min-width:0;">
                  <div style="font-weight:800; font-size:0.84rem;">${esc(item.name)}</div>
                  <div class="row" style="gap:5px; margin-top:2px; flex-wrap:wrap;">
                    <span class="badge ${item.kind === "udhaari" ? "purple" : "pending"}" style="font-size:0.64rem;">${esc(item.badge)}</span>
                    <span class="muted" style="font-size:0.69rem;">${esc(item.sub)}</span>
                  </div>
                </div>
                <strong class="err" style="white-space:nowrap;">${formatRupeesInr(item.amount, hide)}</strong>
              </div>
              <div class="row" style="gap:5px; margin-top:7px;">
                ${item.mobile.length >= 10 ? `<button type="button" class="success xs btn-ic-row" data-sn-call="${esc(item.mobile)}">${svgIcon("phone", 11)} Call</button>` : ""}
                ${item.mobile.length >= 10 ? `<button type="button" class="teal xs" data-sn-wa="${esc(item.mobile)}" data-sn-name="${esc(item.name)}" data-sn-amt="${item.amount}">WA</button>` : ""}
                ${item.kind === "borrower"
                    ? `<button type="button" class="warn xs" data-sn-jump="${esc(item.id)}">कार्ड पहा</button>`
                    : `<button type="button" class="purple xs" data-sn-udhaari="1">उधारी पहा</button>`}
              </div>
            </div>
          `).join("")
                : `<div class="meta-box ok" style="text-align:center; padding:18px;">आज कोणतेही तातडीचे प्रलंबित अलर्ट नाहीत!</div>`;
        }
        else if (tab === "risk") {
            bodyHtml = data.risk.length
                ? data.risk.map((item) => `
            <div class="meta-box" style="margin-bottom:7px; border-left:3px solid ${item.level === "high" ? "var(--danger)" : "var(--warn)"};">
              <div class="row-between">
                <div style="min-width:0;">
                  <div style="font-weight:800; font-size:0.84rem;">${esc(item.name)}</div>
                  <div class="badge ${item.level === "high" ? "pending" : "partial"}" style="font-size:0.64rem; margin-top:2px;">${esc(item.badge)}</div>
                  <div class="muted" style="font-size:0.69rem; margin-top:3px;">${esc(item.sub)}</div>
                </div>
                <strong class="err" style="white-space:nowrap;">${formatRupeesInr(item.amount, hide)}</strong>
              </div>
              <div class="row" style="gap:5px; margin-top:7px;">
                ${item.mobile.length >= 10 ? `<button type="button" class="success xs btn-ic-row" data-sn-call="${esc(item.mobile)}">${svgIcon("phone", 11)} Call</button>` : ""}
                <button type="button" class="warn xs" data-sn-jump="${esc(item.id)}">खाते उघडा</button>
              </div>
            </div>
          `).join("")
                : `<div class="meta-box ok" style="text-align:center; padding:18px;">कोणतेही High-Risk खाते आढळले नाही.</div>`;
        }
        else {
            bodyHtml = data.system.map((item) => `
        <div class="meta-box row-between" style="margin-bottom:7px; gap:6px; border-left:3px solid ${item.level === "warn" ? "var(--warn)" : item.level === "ok" ? "var(--accent-2)" : "var(--accent)"};">
          <div style="min-width:0;">
            <div style="font-weight:800; font-size:0.82rem;">${esc(item.title)}</div>
            <div class="muted" style="font-size:0.69rem; margin-top:2px;">${esc(item.sub)}</div>
          </div>
          ${item.act ? `<button type="button" class="primary xs" style="flex-shrink:0;" data-sn-sys="${esc(item.act)}">${esc(item.actLabel)}</button>` : ""}
        </div>
      `).join("");
        }
        openModal("smartNotifModal", `
      <div class="modal-head">
        <div>
          <h3>${svgIcon("bell", 16)} Smart Notification Center</h3>
          <div class="muted" style="font-size:0.7rem;">तातडीचे, जोखीम व सिस्टीम सूचनांचे स्मार्ट वर्गीकरण</div>
        </div>
        <button type="button" class="sm" id="snCloseBtn">बंद</button>
      </div>

      <div class="tab-row-3">
        <button type="button" class="seg-btn ${tab === "urgent" ? "is-active" : ""}" data-sntab="urgent">तातडीचे (${data.urgent.length})</button>
        <button type="button" class="seg-btn ${tab === "risk" ? "is-active" : ""}" data-sntab="risk">जोखीम (${data.risk.length})</button>
        <button type="button" class="seg-btn ${tab === "system" ? "is-active" : ""}" data-sntab="system">सिस्टीम (${data.system.length})</button>
      </div>

      <div style="max-height:50vh; overflow-y:auto; margin-bottom:10px;">${bodyHtml}</div>

      <button type="button" class="primary sm btn-ic-row" style="width:100%;" id="snOpenPushBtn">
        ${svgIcon("bell", 13)} 10/4/6 Push व WhatsApp रिमाइंडर सेटिंग्ज उघडा
      </button>
    `, {
            maxWidth: "540px",
            onAfterRender: (card) => {
                if (!card)
                    return;
                card.querySelector("#snCloseBtn")?.addEventListener("click", () => closeModal("smartNotifModal"));
                card.querySelectorAll("[data-sntab]").forEach((btn) => {
                    btn.addEventListener("click", () => {
                        tab = btn.getAttribute("data-sntab");
                        renderInner();
                    });
                });
                card.querySelector("#snOpenPushBtn")?.addEventListener("click", () => {
                    closeModal("smartNotifModal");
                    actions.onOpenPushReminders?.();
                });
                card.querySelectorAll("[data-sn-call]").forEach((btn) => {
                    btn.addEventListener("click", () => triggerCall(btn.getAttribute("data-sn-call")));
                });
                card.querySelectorAll("[data-sn-wa]").forEach((btn) => {
                    btn.addEventListener("click", () => {
                        const mob = btn.getAttribute("data-sn-wa");
                        const name = btn.getAttribute("data-sn-name") || "ग्राहक";
                        const amt = Number(btn.getAttribute("data-sn-amt") || 0);
                        openWhatsApp(mob, `नमस्कार *${name}*,\nआपली *₹${amt.toLocaleString("en-IN")}* रक्कम देय आहे. कृपया वेळेवर जमा करावी.\n— *${biz}*`);
                    });
                });
                card.querySelectorAll("[data-sn-jump]").forEach((btn) => {
                    btn.addEventListener("click", () => {
                        closeModal("smartNotifModal");
                        actions.onJumpBorrower?.(btn.getAttribute("data-sn-jump") || undefined);
                    });
                });
                card.querySelectorAll("[data-sn-udhaari]").forEach((btn) => {
                    btn.addEventListener("click", () => {
                        closeModal("smartNotifModal");
                        actions.onOpenUdhaari?.("due");
                    });
                });
                card.querySelectorAll("[data-sn-sys]").forEach((btn) => {
                    btn.addEventListener("click", async () => {
                        const act = btn.getAttribute("data-sn-sys");
                        closeModal("smartNotifModal");
                        if (act === "backup")
                            await actions.onTriggerBackup?.();
                        else if (act === "weekly_backup")
                            actions.onOpenWeeklyBackup?.({ share: false });
                        else if (act === "vault")
                            actions.onOpenBackupSnapshots?.();
                        else if (act === "guardian")
                            actions.onOpenGuardian?.();
                        else if (act === "recycle")
                            actions.onOpenRecycle?.();
                    });
                });
            }
        });
    };
    renderInner();
}
const DEVANAGARI_DIGITS = { "०": "0", "१": "1", "२": "2", "३": "3", "४": "4", "५": "5", "६": "6", "७": "7", "८": "8", "९": "9" };
const MARATHI_NUM_PHRASES = [
    ["साडे तीन हजार", "3500"], ["साडेतीन हजार", "3500"], ["साडे दोन हजार", "2500"],
    ["अडीच हजार", "2500"], ["दीड हजार", "1500"], ["सव्वा हजार", "1250"],
    ["पन्नास हजार", "50000"], ["पंचवीस हजार", "25000"], ["वीस हजार", "20000"],
    ["पंधरा हजार", "15000"], ["दहा हजार", "10000"], ["नऊ हजार", "9000"],
    ["आठ हजार", "8000"], ["सात हजार", "7000"], ["सहा हजार", "6000"],
    ["पाच हजार", "5000"], ["चार हजार", "4000"], ["तीन हजार", "3000"],
    ["दोन हजार", "2000"], ["एक हजार", "1000"],
    ["नऊशे", "900"], ["आठशे", "800"], ["सातशे", "700"], ["सहाशे", "600"],
    ["पाचशे", "500"], ["चारशे", "400"], ["तीनशे", "300"], ["दोनशे", "200"], ["शंभर", "100"]
];
const VOICE_FILLER_WORDS = new Set([
    "रुपये", "रुपया", "रु", "rs", "inr", "जमा", "भरले", "दिले", "आले", "मिळाले", "व्याज", "बाकी",
    "पेमेंट", "करा", "कर", "कॅश", "रोख", "नगद", "cash", "upi", "bank", "बँक", "बैंक", "ऑनलाइन", "online",
    "फोनपे", "phonepe", "gpay", "गुगल", "google", "paytm", "पेटीएम", "यूपीआय", "युपिआय", "चेक", "cheque",
    "हजार", "शंभर", "कडून", "चे", "चा", "ची", "ला", "ने", "यांनी", "यांचे", "खात्यात", "महिना", "आज", "paid", "pay"
]);
function normalizeVoiceText(raw) {
    let s = String(raw || "").replace(/[०-९]/g, (ch) => DEVANAGARI_DIGITS[ch] || ch);
    MARATHI_NUM_PHRASES.forEach(([phrase, num]) => {
        s = s.split(phrase).join(` ${num} `);
    });
    s = s.replace(/(\d+(?:\.\d+)?)\s*हजार/g, (_, n) => String(Math.round(Number(n) * 1000)));
    s = s.replace(/(\d+(?:\.\d+)?)\s*शंभर/g, (_, n) => String(Math.round(Number(n) * 100)));
    return s;
}
export function parseMarathiVoiceCommand(rawText, activeRows = []) {
    const normalized = normalizeVoiceText(rawText);
    const lower = normalized.toLowerCase();
    let mode = "Cash";
    if (/(upi|यूपीआय|युपिआय|फोनपे|phonepe|gpay|गुगल|paytm|पेटीएम|ऑनलाइन|online)/i.test(lower)) {
        mode = "UPI";
    }
    else if (/(bank|बँक|बैंक|चेक|cheque|neft|rtgs|खात्यात)/i.test(lower)) {
        mode = "Bank";
    }
    let amount = 0;
    const numMatches = normalized.match(/\d[\d,]*(?:\.\d{1,2})?/g) || [];
    for (const m of numMatches) {
        const val = Number(m.replace(/,/g, ""));
        if (Number.isFinite(val) && val > 0 && val < 100000000) {
            amount = val;
            break;
        }
    }
    const nameTokens = normalized
        .replace(/\d[\d,]*(?:\.\d{1,2})?/g, " ")
        .split(/[\s,।.!?:/\\-]+/)
        .map((t) => t.trim())
        .filter((t) => t.length >= 2 && !VOICE_FILLER_WORDS.has(t.toLowerCase()));
    const queryStr = nameTokens.join(" ").trim();
    let matchedBorrower = null;
    let bestScore = 0;
    if (queryStr) {
        (activeRows || []).forEach(({ b, ledger }) => {
            let sc = 0;
            if (matchesSmartSearch(b, queryStr))
                sc += 100;
            nameTokens.forEach((tok) => {
                if (matchesSmartSearch(b, tok))
                    sc += 30;
            });
            if (sc === bestScore && sc > 0)
                matchedBorrower = null;
            if (sc > bestScore) {
                bestScore = sc;
                matchedBorrower = { b, ledger };
            }
        });
    }
    return {
        queryStr,
        amount,
        mode,
        matched: matchedBorrower,
        confidence: !matchedBorrower ? "none" : bestScore >= 100 ? "high" : bestScore > 0 ? "medium" : "none"
    };
}
function getNativeAndroidVoice() {
    const b = window.VyajAndroidVoice;
    return b && typeof b.start === "function" ? b : null;
}
export function isVoiceSupported() {
    return Boolean(getNativeAndroidVoice() || window.SpeechRecognition || window.webkitSpeechRecognition);
}
export function openMarathiVoiceModal(actions = {}) {
    const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
    let recognition = null;
    let listening = false;
    let step = "input";
    let spokenText = "";
    let selectedBorrowerId = "";
    let selectedAmt = "";
    let selectedMode = "Cash";
    let matchStatusTxt = "माईक बटण दाबून मराठीत बोला (उदा. 'प्रशांत १००० रुपये UPI जमा')";
    const stopMic = () => {
        listening = false;
        if (recognition) {
            try {
                recognition.onresult = recognition.onerror = recognition.onend = null;
                recognition.stop();
            }
            catch { }
            recognition = null;
        }
    };
    const applyParsedText = (txt, activeRows) => {
        spokenText = txt;
        selectedBorrowerId = "";
        selectedAmt = "";
        const parsed = parseMarathiVoiceCommand(txt, activeRows);
        selectedMode = parsed.mode;
        if (parsed.matched) {
            selectedBorrowerId = parsed.matched.b.id || "";
            const sug = parsed.matched.ledger.remainingThisMonth > 0
                ? parsed.matched.ledger.remainingThisMonth
                : parsed.matched.ledger.monthlyInterest;
            selectedAmt = parsed.amount > 0 ? String(parsed.amount) : String(sug || "");
            matchStatusTxt = `ग्राहक ओळखला: ${parsed.matched.b.name} (${parsed.mode})`;
        }
        else {
            if (parsed.amount > 0)
                selectedAmt = String(parsed.amount);
            matchStatusTxt = parsed.queryStr
                ? `'${parsed.queryStr}' नावाचा अचूक ग्राहक सापडला नाही — खाली यादीतून निवडा.`
                : "कृपया ग्राहकाचे नाव आणि रक्कम बोला किंवा खाली निवडा.";
        }
    };
    const renderInner = () => {
        const st = getState();
        const report = getUnifiedMonthReport();
        const activeRows = (report.rows || []).filter(({ ledger }) => !ledger.isClosed);
        const hide = st.ui.hideAmounts;
        const chosen = activeRows.find(({ b }) => b.id === selectedBorrowerId) || null;
        if (step === "confirm" && chosen) {
            const amtNum = Number(selectedAmt || 0);
            const amtP = toPaise(amtNum);
            const curRemP = toPaise(chosen.ledger.totalPayable || 0);
            const afterRemP = curRemP > amtP ? curRemP - amtP : 0n;
            openModal("marathiVoiceModal", `
        <div class="modal-head">
          <div>
            <h3>${svgIcon("shieldCheck", 16)} अंतिम पडताळणी (Voice जमा)</h3>
            <div class="muted" style="font-size:0.7rem;">सेव्ह करण्यापूर्वी सर्व तपशील काळजीपूर्वक तपासा</div>
          </div>
          <button type="button" class="sm" id="vmCloseBtn">बंद</button>
        </div>

        <div class="meta-box" style="margin-bottom:10px; border-left:3px solid var(--warn);">
          <div style="font-size:0.75rem; font-weight:800; color:var(--warn); margin-bottom:6px;">
            तुमच्या कन्फर्मेशननंतरच हा व्यवहार खात्यात सेव्ह होईल:
          </div>
          <div class="row-between" style="padding:4px 0; border-bottom:1px dashed var(--border);">
            <span class="muted">ग्राहक खाते</span>
            <strong>${esc(chosen.b.name)}</strong>
          </div>
          <div class="row-between" style="padding:4px 0; border-bottom:1px dashed var(--border);">
            <span class="muted">महिना</span>
            <strong>${esc(fmtYmMr(report.ym))}</strong>
          </div>
          <div class="row-between" style="padding:4px 0; border-bottom:1px dashed var(--border);">
            <span class="muted">सध्याची एकूण बाकी</span>
            <strong class="err">${formatRupeesInr(chosen.ledger.totalPayable, hide)}</strong>
          </div>
          <div class="row-between" style="padding:4px 0; border-bottom:1px dashed var(--border);">
            <span class="muted">जमा होणारी रक्कम</span>
            <strong class="ok" style="font-size:1.05rem;">${formatRupeesInr(amtNum, hide)} (${esc(selectedMode)})</strong>
          </div>
          <div class="row-between" style="padding:4px 0;">
            <span class="muted">जमा केल्यानंतर उरणारी बाकी</span>
            <strong>${formatRupeesInr(paiseToRupees(afterRemP), hide)}</strong>
          </div>
        </div>

        <div class="row" style="gap:7px;">
          <button type="button" class="sm" style="flex:1;" id="vmBackEditBtn">मागे जाऊन बदला</button>
          <button type="button" class="success sm" style="flex:1.4;" id="vmFinalSaveBtn">हो, खात्री आहे — सेव्ह करा</button>
        </div>
      `, {
                maxWidth: "480px",
                onClose: stopMic,
                onAfterRender: (card) => {
                    if (!card)
                        return;
                    card.querySelector("#vmCloseBtn")?.addEventListener("click", () => { stopMic(); closeModal("marathiVoiceModal"); });
                    card.querySelector("#vmBackEditBtn")?.addEventListener("click", () => { step = "input"; renderInner(); });
                    card.querySelector("#vmFinalSaveBtn")?.addEventListener("click", async (ev) => {
                        const curSt = getState();
                        const uid = curSt.user?.uid;
                        if (!uid || curSt.user !== st.user || curSt.activeYm !== report.ym || curSt.borrowers !== st.borrowers) {
                            showToast("खाते किंवा महिना बदलला. पुन्हा तपासा.", "err");
                            return;
                        }
                        const btn = ev.currentTarget;
                        if (btn.disabled)
                            return;
                        btn.disabled = true;
                        btn.textContent = "सेव्ह होत आहे...";
                        try {
                            stopMic();
                            const autoCashbook = Boolean(curSt.settings?.autoCashbookLink);
                            const res = await collectMonthlyPayment(uid, chosen.b, {
                                ym: report.ym,
                                amount: amtNum,
                                mode: selectedMode,
                                autoCashbook,
                                userEmail: curSt.user?.email || ""
                            });
                            if (res?.status === "committed") {
                                await maybeAutoPostCashbook({
                                    uid,
                                    txId: res.txId,
                                    kind: "borrower",
                                    accountId: chosen.b.id || "",
                                    name: chosen.b.name || "ग्राहक",
                                    amount: amtNum,
                                    mode: selectedMode,
                                    date: res.date || getIstTodayIso(),
                                    label: "Voice वसुली"
                                }).catch(() => { });
                            }
                            closeModal("marathiVoiceModal");
                            if (res.status === "queued_offline")
                                showToast("ऑफलाइन: Encrypted रांगेत सेव्ह झाले!", "ok");
                            else if (res.status === "duplicate")
                                showToast("दुहेरी पेमेंट रोखले गेले.", "err");
                            else
                                showToast(`${chosen.b.name}: ₹${amtNum.toLocaleString("en-IN")} (${selectedMode}) जमा!`, "ok");
                            actions.onJumpBorrower?.(chosen.b.id);
                        }
                        catch (err) {
                            btn.disabled = false;
                            btn.textContent = "हो, खात्री आहे — सेव्ह करा";
                            showToast(err?.message || "एरर आला", "err");
                        }
                    });
                }
            });
            return;
        }
        const optionsHtml = [
            `<option value="">-- ग्राहक निवडा (${activeRows.length}) --</option>`,
            ...activeRows.map(({ b, ledger }) => `<option value="${esc(b.id)}" ${b.id === selectedBorrowerId ? "selected" : ""}>${esc(b.name)} (बाकी: ${formatRupeesInr(ledger.totalPayable, hide)})</option>`)
        ].join("");
        openModal("marathiVoiceModal", `
      <div class="modal-head">
        <div>
          <h3>${svgIcon("mic", 16)} मराठी Voice Entry (${esc(fmtYmMr(report.ym))})</h3>
          <div class="muted" style="font-size:0.7rem;">बोलून पेमेंट भरा — तुमच्या Confirmation शिवाय सेव्ह होणार नाही</div>
        </div>
        <button type="button" class="sm" id="vmCloseBtn">बंद</button>
      </div>

      <div class="meta-box" style="text-align:center; margin-bottom:9px; border-left:3px solid ${listening ? "var(--danger)" : "var(--accent)"};">
        <button type="button" id="vmMicBtn" class="${listening ? "danger" : "primary"} btn-ic-row" style="width:100%; padding:10px; font-size:0.9rem; font-weight:800;">
          ${svgIcon("mic", 16)}
          <span>${listening ? "ऐकत आहे... थांबवण्यासाठी टॅप करा" : ((getNativeAndroidVoice() || SpeechRec) ? "मराठीत बोला (Tap to Speak)" : "खाली मजकूर लिहा")}</span>
        </button>
        <div class="muted" style="font-size:0.7rem; margin-top:6px;">${esc(matchStatusTxt)}</div>
      </div>

      <div class="field" style="margin-bottom:8px;">
        <label>ऐकलेला / टाइप केलेला मराठी मजकूर</label>
        <div class="row" style="gap:6px;">
          <input type="text" id="vmTranscriptInp" value="${esc(spokenText)}" placeholder="उदा. प्रशांत १००० रुपये UPI जमा" style="flex:1;" />
          <button type="button" class="primary xs" id="vmParseBtn">ओळखा</button>
        </div>
      </div>

      <div class="meta-box" style="margin-bottom:9px;">
        <div style="font-size:0.74rem; font-weight:800; margin-bottom:6px;">प्रीव्ह्यू (गरज असल्यास दुरुस्त करा)</div>
        <div class="field" style="margin-bottom:7px;">
          <label>ग्राहक खाते *</label>
          <select id="vmBorrowerSel">${optionsHtml}</select>
        </div>
        ${chosen ? `
          <div class="muted" style="font-size:0.69rem; margin-bottom:7px;">
            मासिक व्याज: <strong>${formatRupeesInr(chosen.ledger.monthlyInterest, hide)}</strong> • चालू बाकी: <strong class="err">${formatRupeesInr(chosen.ledger.remainingThisMonth, hide)}</strong> • एकूण बाकी: <strong class="err">${formatRupeesInr(chosen.ledger.totalPayable, hide)}</strong>
          </div>
        ` : ""}
        <div class="grid-2" style="gap:7px;">
          <div class="field">
            <label>रक्कम (₹) *</label>
            <input type="number" id="vmAmtInp" min="1" step="0.01" value="${esc(selectedAmt)}" placeholder="उदा. 1000" />
          </div>
          <div class="field">
            <label>पेमेंट माध्यम</label>
            <select id="vmModeSel">
              <option value="Cash" ${selectedMode === "Cash" ? "selected" : ""}>Cash</option>
              <option value="UPI" ${selectedMode === "UPI" ? "selected" : ""}>UPI</option>
              <option value="Bank" ${selectedMode === "Bank" ? "selected" : ""}>Bank</option>
            </select>
          </div>
        </div>
      </div>

      <div class="row" style="gap:6px;">
        ${typeof actions.onOpenOcr === "function"
            ? `<button type="button" class="teal sm btn-ic-row" id="vmSwitchOcrBtn">${svgIcon("scan", 14)} पावती OCR</button>`
            : ""}
        <button type="button" class="warn sm btn-ic-row" style="flex:1;" id="vmNextConfirmBtn">
          ${svgIcon("shieldCheck", 14)} पुढे जा (अंतिम पडताळणी)
        </button>
      </div>
    `, {
            maxWidth: "480px",
            onClose: stopMic,
            onAfterRender: (card) => {
                if (!card)
                    return;
                card.querySelector("#vmCloseBtn")?.addEventListener("click", () => {
                    stopMic();
                    closeModal("marathiVoiceModal");
                });
                card.querySelector("#vmSwitchOcrBtn")?.addEventListener("click", () => {
                    stopMic();
                    closeModal("marathiVoiceModal");
                    actions.onOpenOcr?.();
                });
                card.querySelector("#vmMicBtn")?.addEventListener("click", () => {
                    const nativeVoice = getNativeAndroidVoice();
                    if (nativeVoice && typeof nativeVoice.start === "function") {
                        const w = window;
                        listening = true;
                        matchStatusTxt = "🔴 Android माईक सुरू होत आहे... मराठीत स्पष्ट बोला";
                        renderInner();
                        w.__vyajNativeVoiceResult = (spoken) => {
                            listening = false;
                            const clean = String(spoken || "").trim();
                            if (clean)
                                applyParsedText(clean, activeRows);
                            else
                                matchStatusTxt = "आवाज ऐकू आला नाही — पुन्हा प्रयत्न करा.";
                            renderInner();
                        };
                        w.__vyajNativeVoiceError = (msg) => {
                            listening = false;
                            matchStatusTxt = String(msg || "Android माईक सुरू करण्यात अडचण आली.");
                            showToast(matchStatusTxt, "err");
                            renderInner();
                        };
                        try {
                            nativeVoice.start("mr-IN");
                        }
                        catch (err) {
                            listening = false;
                            matchStatusTxt = "Android Voice एरर: " + (err?.message || "");
                            showToast(matchStatusTxt, "err");
                            renderInner();
                        }
                        return;
                    }
                    if (!SpeechRec) {
                        const inp = card.querySelector("#vmTranscriptInp");
                        inp?.focus();
                        matchStatusTxt = "या ब्राउझरमध्ये थेट Web Speech माईक उपलब्ध नाही — Google Chrome वापरा किंवा कीबोर्डवरील 🎤 माईकने खाली बोला.";
                        showToast("कीबोर्डवरील 🎤 माईक वापरा किंवा Google Chrome मध्ये उघडा.", "err");
                        const statusEl = card.querySelector("#vmMicBtn")?.parentElement?.querySelector(".muted");
                        if (statusEl)
                            statusEl.textContent = matchStatusTxt;
                        return;
                    }
                    if (listening) {
                        stopMic();
                        renderInner();
                        return;
                    }
                    try {
                        const activeMic = new SpeechRec();
                        recognition = activeMic;
                        activeMic.lang = "mr-IN";
                        activeMic.continuous = false;
                        activeMic.interimResults = true;
                        activeMic.maxAlternatives = 1;
                        let finalTranscript = "";
                        let latestTranscript = "";
                        activeMic.onstart = () => {
                            if (recognition !== activeMic)
                                return;
                            listening = true;
                            matchStatusTxt = "🔴 ऐकत आहे... स्पष्ट बोला (उदा. 'प्रशांत १००० रुपये UPI जमा')";
                            const btnEl = card.querySelector("#vmMicBtn");
                            if (btnEl) {
                                btnEl.classList.remove("primary");
                                btnEl.classList.add("danger");
                                const span = btnEl.querySelector("span");
                                if (span)
                                    span.textContent = "ऐकत आहे... थांबवण्यासाठी टॅप करा";
                            }
                            const statusEl = btnEl?.parentElement?.querySelector(".muted");
                            if (statusEl)
                                statusEl.textContent = matchStatusTxt;
                        };
                        activeMic.onresult = (ev) => {
                            if (recognition !== activeMic)
                                return;
                            let interim = "";
                            for (let i = ev.resultIndex || 0; i < (ev.results?.length || 0); i++) {
                                const res = ev.results[i];
                                const txt = String(res?.[0]?.transcript || "").trim();
                                if (!txt)
                                    continue;
                                if (res.isFinal)
                                    finalTranscript = (finalTranscript + " " + txt).trim();
                                else
                                    interim = (interim + " " + txt).trim();
                            }
                            latestTranscript = (finalTranscript || interim).trim();
                            const inp = card.querySelector("#vmTranscriptInp");
                            if (inp && latestTranscript)
                                inp.value = latestTranscript;
                            if (finalTranscript) {
                                listening = false;
                                recognition = null;
                                try {
                                    activeMic.stop();
                                }
                                catch { }
                                applyParsedText(finalTranscript, activeRows);
                                renderInner();
                            }
                        };
                        activeMic.onerror = (ev) => {
                            if (recognition !== activeMic)
                                return;
                            listening = false;
                            recognition = null;
                            const code = String(ev?.error || "");
                            if (code === "not-allowed" || code === "service-not-allowed") {
                                matchStatusTxt = "माईक परवानगी बंद आहे (" + code + "). ब्राउझर/अ‍ॅप सेटिंग्जमध्ये Microphone Allow करा किंवा कीबोर्डचा 🎤 माईक वापरा.";
                            }
                            else if (code === "audio-capture") {
                                matchStatusTxt = "माईक उपलब्ध नाही (audio-capture). दुसऱ्या अ‍ॅपने माईक वापरला नाही ना हे तपासा.";
                            }
                            else if (code === "network") {
                                matchStatusTxt = "व्हॉइस ओळखण्यासाठी इंटरनेट कनेक्शन आवश्यक आहे (network).";
                            }
                            else if (code === "no-speech") {
                                matchStatusTxt = "आवाज ऐकू आला नाही — माईक दाबून लगेच स्पष्ट बोला.";
                            }
                            else {
                                matchStatusTxt = "माईक एरर (" + (code || "unknown") + ") — पुन्हा प्रयत्न करा किंवा खाली कीबोर्डच्या 🎤 माईकने बोला.";
                            }
                            showToast(matchStatusTxt, "err");
                            renderInner();
                        };
                        activeMic.onend = () => {
                            if (recognition !== activeMic)
                                return;
                            listening = false;
                            recognition = null;
                            if (latestTranscript && !finalTranscript) {
                                applyParsedText(latestTranscript, activeRows);
                            }
                            renderInner();
                        };
                        listening = true;
                        activeMic.start();
                    }
                    catch (err) {
                        stopMic();
                        matchStatusTxt = "Voice सुरू करण्यात अडचण: " + (err?.message || "");
                        showToast(matchStatusTxt, "err");
                        renderInner();
                    }
                });
                card.querySelector("#vmParseBtn")?.addEventListener("click", () => {
                    const txt = card.querySelector("#vmTranscriptInp")?.value || "";
                    applyParsedText(txt, activeRows);
                    renderInner();
                });
                card.querySelector("#vmBorrowerSel")?.addEventListener("change", (ev) => {
                    selectedBorrowerId = ev.target.value;
                    const hit = activeRows.find(({ b }) => b.id === selectedBorrowerId);
                    if (hit && !selectedAmt) {
                        selectedAmt = String(hit.ledger.remainingThisMonth > 0 ? hit.ledger.remainingThisMonth : hit.ledger.monthlyInterest);
                    }
                    renderInner();
                });
                card.querySelector("#vmAmtInp")?.addEventListener("input", (ev) => { selectedAmt = ev.target.value; });
                card.querySelector("#vmModeSel")?.addEventListener("change", (ev) => { selectedMode = ev.target.value; });
                card.querySelector("#vmNextConfirmBtn")?.addEventListener("click", () => {
                    const bId = card.querySelector("#vmBorrowerSel")?.value || selectedBorrowerId;
                    const amt = Number(card.querySelector("#vmAmtInp")?.value || 0);
                    selectedBorrowerId = bId;
                    selectedAmt = String(amt || "");
                    selectedMode = card.querySelector("#vmModeSel")?.value || selectedMode;
                    if (!bId) {
                        showToast("कृपया ग्राहक खाते निवडा.", "err");
                        return;
                    }
                    if (!Number.isFinite(amt) || amt <= 0) {
                        showToast("कृपया वैध रक्कम (₹) टाका.", "err");
                        return;
                    }
                    stopMic();
                    step = "confirm";
                    renderInner();
                });
            }
        });
    };
    renderInner();
}
