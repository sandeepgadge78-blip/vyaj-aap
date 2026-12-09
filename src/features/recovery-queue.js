// व्याज Infinity X - आजची WhatsApp वसुली रांग (Batch Recovery Queue + Anti-Spam Cooldown) (src-ts/features/recovery-queue.ts)
import { getState, getUnifiedMonthReport } from "../core/store.js";
import { formatRupeesInr, fmtYmMr, getIstTodayIso, parseStrictDate } from "../core/ledger-v16.js";
import { computeCustomerRisk } from "./analytics-pro.js";
import { esc, cleanMobile, fmtDateShort, openWhatsApp, triggerCall, openModal, closeModal, showToast } from "../ui/dom-utils.js";
import { svgIcon } from "../ui/icons.js";
const SENT_LOG_KEY = "vyaj_wa_recovery_sent_v1";
function getSentStoreKey() {
    const uid = getState().user?.uid || "local";
    return `${SENT_LOG_KEY}:${uid}`;
}
function getTodaySentMap() {
    try {
        const raw = JSON.parse(localStorage.getItem(getSentStoreKey()) || "{}");
        const today = getIstTodayIso();
        return raw?.date === today && raw.items ? raw.items : {};
    }
    catch {
        return {};
    }
}
function markSentToday(itemKey) {
    const today = getIstTodayIso();
    const items = getTodaySentMap();
    items[itemKey] = Date.now();
    try {
        localStorage.setItem(getSentStoreKey(), JSON.stringify({ date: today, items }));
    }
    catch { /* ignore quota */ }
}
function clearSentToday() {
    try {
        localStorage.removeItem(getSentStoreKey());
    }
    catch { /* ignore */ }
}
function getBorrowerPriority(b, ledger, todayIso) {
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
    if (dates.includes(todayIso))
        return { rank: 1, tag: "🔴 आजचा वायदा", cls: "pending" };
    if (dates.some((d) => d < todayIso))
        return { rank: 2, tag: "⚠️ थकीत वायदा", cls: "pending" };
    const risk = computeCustomerRisk(b, ledger, todayIso);
    if (risk.level === "high")
        return { rank: 3, tag: "● जास्त जोखीम", cls: "pending" };
    if (ledger.pastDue > 0)
        return { rank: 4, tag: "मागील बाकी", cls: "partial" };
    return { rank: 5, tag: "चालू महिना बाकी", cls: "" };
}
export function openRecoveryQueueModal(callbacks = {}) {
    let tab = "vyaj";
    let hideSent = false;
    const renderInner = () => {
        const st = getState();
        const report = getUnifiedMonthReport();
        const hide = Boolean(st.ui?.hideAmounts);
        const todayIso = getIstTodayIso();
        const sentMap = getTodaySentMap();
        const biz = String(st.profile?.bizName || "व्याज हिशोब वही");
        const upi = String(st.profile?.upiId || "").trim();
        const vyajQueue = (report.rows || [])
            .filter(({ b, ledger }) => !ledger.isClosed && ledger.totalPayable > 0 && cleanMobile(b.mobile).length >= 10)
            .map(({ b, ledger }) => {
            const pri = getBorrowerPriority(b, ledger, todayIso);
            const key = `b_${b.id}`;
            return {
                key,
                id: b.id,
                name: b.name || "ग्राहक",
                mobile: cleanMobile(b.mobile),
                amount: ledger.totalPayable,
                pri,
                sentAt: sentMap[key] || 0,
                sub: `${ledger.pastDue > 0 ? `मागील: ${formatRupeesInr(ledger.pastDue, hide)} • ` : ""}चालू: ${formatRupeesInr(ledger.remainingThisMonth, hide)}`,
                msg: [
                    `नमस्कार *${b.name}*,\nआपले ${fmtYmMr(report.ym)} पर्यंतचे एकूण व्याज/बाकी रक्कम *₹${ledger.totalPayable.toLocaleString("en-IN")}* देय आहे.`,
                    upi ? `UPI ID: ${upi}` : "",
                    `कृपया वेळेवर जमा करावे. धन्यवाद!\n— *${biz}*`
                ].filter(Boolean).join("\n")
            };
        })
            .sort((a, c) => a.pri.rank - c.pri.rank || c.amount - a.amount);
        const udQueue = (report.udhaari?.rows || [])
            .filter((u) => !u.isFull && !u.isConverted && u.remP > 0n && cleanMobile(u.mobile).length >= 10)
            .map((u) => {
            const amt = Number(u.remP) / 100;
            const key = `u_${u.id}`;
            const isDue = Boolean(u.promiseDate && u.promiseDate <= todayIso);
            return {
                key,
                id: u.id,
                name: u.name || "व्यक्ती",
                mobile: cleanMobile(u.mobile),
                amount: amt,
                pri: { rank: isDue ? 1 : 2, tag: isDue ? "🔔 उधारी वायदा" : "येणे बाकी", cls: isDue ? "pending" : "purple" },
                sentAt: sentMap[key] || 0,
                sub: u.promiseDate ? `वायदा: ${fmtDateShort(u.promiseDate)}` : `दिले: ${fmtDateShort(u.givenDate)}`,
                msg: [
                    `नमस्कार *${u.name}*,\nआपणास *${fmtDateShort(u.givenDate)}* रोजी दिलेली उधारी *₹${amt.toLocaleString("en-IN")}* येणे बाकी आहे.`,
                    upi ? `UPI ID: ${upi}` : "",
                    `कृपया वेळेवर परत करावी. धन्यवाद!\n— *${biz}*`
                ].filter(Boolean).join("\n")
            };
        })
            .sort((a, c) => a.pri.rank - c.pri.rank || c.amount - a.amount);
        const activeQueue = tab === "vyaj" ? vyajQueue : udQueue;
        const pendingSend = activeQueue.filter((x) => !x.sentAt);
        const visibleList = hideSent ? pendingSend : activeQueue;
        const sentCount = activeQueue.length - pendingSend.length;
        const listHtml = visibleList.length
            ? visibleList.map((item) => `
          <div class="meta-box" style="margin-bottom:6px; border-left:3px solid ${item.sentAt ? "var(--accent-2)" : "var(--warn)"}; opacity:${item.sentAt ? "0.72" : "1"};">
            <div class="row-between" style="gap:6px;">
              <div style="min-width:0;">
                <div class="row" style="gap:5px; flex-wrap:wrap;">
                  <strong style="font-size:0.84rem;">${esc(item.name)}</strong>
                  <span class="badge ${item.pri.cls}" style="font-size:0.62rem;">${esc(item.pri.tag)}</span>
                  ${item.sentAt ? `<span class="badge paid" style="font-size:0.62rem;">✓ आज पाठवले</span>` : ""}
                </div>
                <div class="muted" style="font-size:0.69rem; margin-top:2px;">${esc(item.sub)}</div>
              </div>
              <strong class="err" style="white-space:nowrap;">${formatRupeesInr(item.amount, hide)}</strong>
            </div>
            <div class="row" style="gap:5px; margin-top:7px;">
              <button type="button" class="teal xs" data-rq-send="${esc(item.key)}">${item.sentAt ? "💬 पुन्हा पाठवा" : "💬 WhatsApp पाठवा"}</button>
              <button type="button" class="success xs btn-ic-row" data-rq-call="${esc(item.mobile)}">${svgIcon("phone", 11)} Call</button>
              ${tab === "vyaj" ? `<button type="button" class="primary xs" data-rq-jump="${esc(item.id)}">कार्ड</button>` : ""}
            </div>
          </div>
        `).join("")
            : `<div class="meta-box ok" style="text-align:center; padding:18px;">${activeQueue.length ? "आजच्या यादीतील सर्वांना रिमाइंडर पाठवले आहेत!" : "१०-अंकी मोबाईल नंबर असलेले कोणतेही बाकी खाते नाही."}</div>`;
        openModal("recoveryQueueModal", `
      <div class="modal-head">
        <div>
          <h3>📲 आजची WhatsApp वसुली रांग</h3>
          <div class="muted" style="font-size:0.7rem;">आज पाठवले: <strong>${sentCount}</strong> / ${activeQueue.length} • दुहेरी मेसेज संरक्षण</div>
        </div>
        <button type="button" class="sm" id="rqCloseBtn">✕ बंद</button>
      </div>

      <div class="tab-row-2">
        <button type="button" class="seg-btn ${tab === "vyaj" ? "is-active" : ""}" data-rqtab="vyaj">💰 व्याज बाकी (${vyajQueue.length})</button>
        <button type="button" class="seg-btn ${tab === "udhaari" ? "is-active" : ""}" data-rqtab="udhaari">🤝 उधारी बाकी (${udQueue.length})</button>
      </div>

      <div class="row" style="gap:6px; margin-bottom:9px;">
        <button type="button" class="success sm" id="rqSendNextBtn" ${pendingSend.length ? `style="flex:1;"` : `disabled style="opacity:0.45; flex:1;"`}>
          ⚡ पुढचा मेसेज पाठवा (${pendingSend.length} शिल्लक)
        </button>
        <button type="button" class="xs" id="rqToggleHideBtn">${hideSent ? "सर्व दाखवा" : "फक्त बाकी"}</button>
        ${sentCount > 0 ? `<button type="button" class="warn xs" id="rqResetSentBtn" title="आजचे टिक रीसेट करा">↺</button>` : ""}
      </div>

      <div style="max-height:52vh; overflow-y:auto;">${listHtml}</div>
    `, {
            maxWidth: "520px",
            onAfterRender: (card) => {
                if (!card)
                    return;
                card.querySelector("#rqCloseBtn")?.addEventListener("click", () => closeModal("recoveryQueueModal"));
                card.querySelectorAll("[data-rqtab]").forEach((btn) => {
                    btn.addEventListener("click", () => {
                        tab = btn.getAttribute("data-rqtab");
                        renderInner();
                    });
                });
                card.querySelector("#rqToggleHideBtn")?.addEventListener("click", () => { hideSent = !hideSent; renderInner(); });
                card.querySelector("#rqResetSentBtn")?.addEventListener("click", () => {
                    clearSentToday();
                    showToast("आजची पाठवलेली यादी रीसेट झाली.", "ok");
                    renderInner();
                });
                let lastSendAt = 0;
                const dispatchQueueWhatsApp = (item) => {
                    const now = Date.now();
                    if (now - lastSendAt < 1200)
                        return;
                    lastSendAt = now;
                    const ok = openWhatsApp(item.mobile, item.msg);
                    if (ok) {
                        markSentToday(item.key);
                        renderInner();
                    }
                    else {
                        showToast("WhatsApp पॉपअप उघडता आले नाही — ब्राउझर परवानगी तपासा.", "err");
                    }
                };
                card.querySelector("#rqSendNextBtn")?.addEventListener("click", () => {
                    const next = pendingSend[0];
                    if (!next)
                        return;
                    dispatchQueueWhatsApp(next);
                });
                card.querySelectorAll("[data-rq-send]").forEach((btn) => {
                    btn.addEventListener("click", () => {
                        const hit = activeQueue.find((x) => x.key === btn.getAttribute("data-rq-send"));
                        if (!hit)
                            return;
                        dispatchQueueWhatsApp(hit);
                    });
                });
                card.querySelectorAll("[data-rq-call]").forEach((btn) => {
                    btn.addEventListener("click", () => triggerCall(btn.getAttribute("data-rq-call")));
                });
                card.querySelectorAll("[data-rq-jump]").forEach((btn) => {
                    btn.addEventListener("click", () => {
                        closeModal("recoveryQueueModal");
                        callbacks.onJumpBorrower?.(btn.getAttribute("data-rq-jump") || undefined);
                    });
                });
            }
        });
    };
    renderInner();
}
