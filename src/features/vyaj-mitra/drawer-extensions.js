// VYAJ MITRA AI X (v3.3.0) - Interactive Mobile Drawer Extensions
// Wires Phase 3-6 verified engines into the live AI drawer:
// - Guided Command Builder (F16)
// - Morning Recovery Priority List with respectful tap-only WhatsApp/Call (X06, F04, S15)
// - Instant Offline Marathi Receipt Card + Local SVG UPI QR after commit (X04)
// - Business Intelligence Snapshot (F02) & Voice Cashbook Preview (X07)
import { computeBorrowerLedger, formatPaiseInr, getIstCurrentYm, getIstTodayIso } from "../../core/ledger-v16.js";
import { buildCashbookVoicePreview } from "./financial-control-engine.js";
import { assembleGuidedCommand, buildGuidedSuggestions } from "./guided-builder.js";
import { buildMorningRecoveryPriorityList, buildOfflineReceiptWithUpiQr, computeBusinessIntelligence } from "./intelligence-and-audit.js";
const GUIDED_HOST_ID = "vmGuidedBuilderHost";
const TOOLS_HOST_ID = "vmToolsPanelHost";
function getOrCreateHost(hostId, className) {
    const existing = document.getElementById(hostId);
    if (existing)
        return existing;
    const msgList = document.getElementById("vmMessagesList");
    const parent = msgList?.parentElement;
    if (!msgList || !parent)
        return null;
    const host = document.createElement("div");
    host.id = hostId;
    host.className = `${className} hidden`;
    parent.insertBefore(host, msgList);
    return host;
}
export function prefillBatchVasuliInput(state) {
    const msgList = document.getElementById("vmMessagesList");
    const input = msgList?.parentElement?.querySelector("input[type='text'], input:not([type])");
    if (!input)
        return false;
    const active = (state.borrowers || []).filter((b) => !b.isDeleted && b.accountStatus !== "closed");
    const first = active[0]?.name ? String(active[0].name).trim().split(/\s+/)[0] : "रमेश";
    const second = active[1]?.name ? String(active[1].name).trim().split(/\s+/)[0] : "विजय";
    input.value = `${first} 500, ${second} 500 आज UPI जमा`;
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
    return true;
}
export function buildBiSummaryReply(state) {
    const activeYm = state.activeYm || getIstCurrentYm();
    const bi = computeBusinessIntelligence(state.borrowers || [], activeYm, getIstTodayIso(), Boolean(state.ui?.hideAmounts));
    return `📈 ${bi.summaryMr}\nℹ️ ${bi.forecastDisclaimerMr}`;
}
export function tryBuildCashbookReply(rawText, state) {
    const isCashbookQuery = /(?:पेट्रोल|petrol|खर्च|kharch|कॅशबुक|cashbook|दिवस\s*नोंद|भाडे|rent\s*paid|पगार\s*दिला)/i.test(rawText);
    if (!isCashbookQuery)
        return null;
    const preview = buildCashbookVoicePreview(rawText, getIstTodayIso(), Boolean(state.ui?.hideAmounts));
    if (!preview.ok)
        return `📒 ${preview.summaryMr}`;
    return `📒 ${preview.summaryMr}\nसुरक्षित नोंदीसाठी मुख्य स्क्रीनवरील 'कॅशबुक' टॅब उघडून ही रक्कम जतन करा.`;
}
// F16: Toggleable Guided Command Builder Panel inside Drawer
export function toggleGuidedBuilderPanel(state, onRunCommand) {
    const host = getOrCreateHost(GUIDED_HOST_ID, "vm-guided-box");
    if (!host)
        return;
    if (!host.classList.contains("hidden")) {
        host.classList.add("hidden");
        host.textContent = "";
        return;
    }
    const activeYm = state.activeYm || getIstCurrentYm();
    const hideAmounts = Boolean(state.ui?.hideAmounts);
    const pack = buildGuidedSuggestions(state.borrowers || [], activeYm, undefined, hideAmounts);
    const draft = {
        templateId: "collect_interest",
        borrowerName: pack.borrowerChips[0]?.value || "",
        ledgerMonth: activeYm,
        amountRupees: pack.amountChips[0]?.value || "500",
        paymentMode: "Cash"
    };
    const renderPanel = () => {
        host.textContent = "";
        const head = document.createElement("div");
        head.className = "vm-ext-head";
        const title = document.createElement("strong");
        title.textContent = "✨ स्मार्ट कमांड बिल्डर (टॅप करून आदेश बनवा)";
        const closeBtn = document.createElement("button");
        closeBtn.type = "button";
        closeBtn.className = "vm-ext-close";
        closeBtn.textContent = "✕";
        closeBtn.addEventListener("click", () => {
            host.classList.add("hidden");
            host.textContent = "";
        });
        head.appendChild(title);
        head.appendChild(closeBtn);
        host.appendChild(head);
        // 1. Action Templates
        const tplRow = document.createElement("div");
        tplRow.className = "vm-guided-row";
        for (const tpl of pack.templates.slice(0, 5)) {
            const btn = document.createElement("button");
            btn.type = "button";
            btn.className = `vm-guided-pill${draft.templateId === tpl.id ? " active" : ""}`;
            btn.textContent = tpl.labelMr;
            btn.addEventListener("click", () => {
                draft.templateId = tpl.id;
                renderPanel();
            });
            tplRow.appendChild(btn);
        }
        host.appendChild(tplRow);
        const activeTpl = pack.templates.find((t) => t.id === draft.templateId);
        // 2. Borrower Chips
        if (activeTpl?.needsBorrower && pack.borrowerChips.length > 0) {
            const bRow = document.createElement("div");
            bRow.className = "vm-guided-row";
            for (const chip of pack.borrowerChips.slice(0, 6)) {
                const btn = document.createElement("button");
                btn.type = "button";
                btn.className = `vm-guided-pill${draft.borrowerName === chip.value ? " active" : ""}`;
                btn.textContent = chip.hintMr ? `${chip.labelMr} (${chip.hintMr})` : chip.labelMr;
                btn.addEventListener("click", () => {
                    draft.borrowerName = chip.value;
                    const refreshed = buildGuidedSuggestions(state.borrowers || [], activeYm, chip.id, hideAmounts);
                    if (refreshed.amountChips[0]?.value) {
                        draft.amountRupees = refreshed.amountChips[0].value;
                    }
                    renderPanel();
                });
                bRow.appendChild(btn);
            }
            host.appendChild(bRow);
        }
        // 3. Amount & Mode Chips
        if (activeTpl?.needsAmount) {
            const aRow = document.createElement("div");
            aRow.className = "vm-guided-row";
            const currentB = (state.borrowers || []).find((b) => String(b.name || "") === draft.borrowerName);
            const amtPack = buildGuidedSuggestions(state.borrowers || [], activeYm, currentB ? String(currentB.id || "") : undefined, hideAmounts);
            for (const chip of amtPack.amountChips.slice(0, 5)) {
                const btn = document.createElement("button");
                btn.type = "button";
                btn.className = `vm-guided-pill${draft.amountRupees === chip.value ? " active" : ""}`;
                btn.textContent = chip.labelMr;
                btn.addEventListener("click", () => {
                    draft.amountRupees = chip.value;
                    renderPanel();
                });
                aRow.appendChild(btn);
            }
            host.appendChild(aRow);
        }
        if (activeTpl?.needsMode) {
            const mRow = document.createElement("div");
            mRow.className = "vm-guided-row";
            for (const chip of pack.modeChips) {
                const btn = document.createElement("button");
                btn.type = "button";
                btn.className = `vm-guided-pill${draft.paymentMode === chip.value ? " active" : ""}`;
                btn.textContent = chip.labelMr;
                btn.addEventListener("click", () => {
                    draft.paymentMode = chip.value;
                    renderPanel();
                });
                mRow.appendChild(btn);
            }
            host.appendChild(mRow);
        }
        // 4. Preview & Send Action
        const assembled = assembleGuidedCommand(draft);
        const foot = document.createElement("div");
        foot.className = "vm-guided-foot";
        const previewText = document.createElement("div");
        previewText.className = "vm-guided-preview";
        previewText.textContent = assembled.ok ? assembled.commandTextMr : assembled.previewSummaryMr;
        foot.appendChild(previewText);
        const runBtn = document.createElement("button");
        runBtn.type = "button";
        runBtn.className = "vm-act-btn primary";
        runBtn.textContent = "▶ आदेश पाठवा";
        runBtn.disabled = !assembled.ok;
        runBtn.addEventListener("click", () => {
            if (!assembled.ok)
                return;
            host.classList.add("hidden");
            host.textContent = "";
            onRunCommand(assembled.commandTextMr);
        });
        foot.appendChild(runBtn);
        host.appendChild(foot);
    };
    host.classList.remove("hidden");
    renderPanel();
}
// X06 + F04 + S15: Morning Recovery Priority List Card (Explicit User Tap Only)
export function showMorningPriorityPanel(state, onOpenBorrower) {
    const host = getOrCreateHost(TOOLS_HOST_ID, "vm-tools-box");
    if (!host)
        return;
    const activeYm = state.activeYm || getIstCurrentYm();
    const todayIso = getIstTodayIso();
    const hideAmounts = Boolean(state.ui?.hideAmounts);
    const bizName = String(state.profile?.bizName || "व्याज हिशोब वही");
    const items = buildMorningRecoveryPriorityList(state.borrowers || [], activeYm, todayIso, bizName, hideAmounts);
    host.textContent = "";
    host.classList.remove("hidden");
    const head = document.createElement("div");
    head.className = "vm-ext-head";
    const title = document.createElement("strong");
    title.textContent = `🌅 आजची वसुली प्राधान्य यादी (टॉप ${items.length})`;
    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "vm-ext-close";
    closeBtn.textContent = "✕";
    closeBtn.addEventListener("click", () => {
        host.classList.add("hidden");
        host.textContent = "";
    });
    head.appendChild(title);
    head.appendChild(closeBtn);
    host.appendChild(head);
    if (items.length === 0) {
        const empty = document.createElement("div");
        empty.className = "vm-ext-note";
        empty.textContent = "🎉 छान! सध्या कोणतीही बाकी वसुली प्रलंबित नाही.";
        host.appendChild(empty);
        return;
    }
    const list = document.createElement("div");
    list.className = "vm-priority-list";
    for (let i = 0; i < items.length; i += 1) {
        const item = items[i];
        const row = document.createElement("div");
        row.className = "vm-priority-item";
        const info = document.createElement("div");
        info.className = "vm-priority-info";
        const nameEl = document.createElement("div");
        nameEl.className = "vm-priority-name";
        nameEl.textContent = `${i + 1}. ${item.borrowerName}${item.hasTodayPromise ? " • ⭐ आजचे वचन" : ""}`;
        const metaEl = document.createElement("div");
        metaEl.className = "vm-priority-meta";
        metaEl.textContent = `बाकी: ${formatPaiseInr(item.outstandingPaise, false, hideAmounts)} • ${item.overdueMonths} महिने`;
        info.appendChild(nameEl);
        info.appendChild(metaEl);
        const actions = document.createElement("div");
        actions.className = "vm-priority-actions";
        const openBtn = document.createElement("button");
        openBtn.type = "button";
        openBtn.className = "vm-mini-btn";
        openBtn.textContent = "📂 खाते";
        openBtn.addEventListener("click", () => onOpenBorrower(item.borrowerId));
        actions.appendChild(openBtn);
        if (item.mobile.length === 10) {
            const waLink = document.createElement("a");
            waLink.className = "vm-mini-btn wa";
            waLink.href = `https://wa.me/91${item.mobile}?text=${encodeURIComponent(item.respectfulReminderMr)}`;
            waLink.target = "_blank";
            waLink.rel = "noopener noreferrer";
            waLink.textContent = "💬 WA";
            actions.appendChild(waLink);
            const callLink = document.createElement("a");
            callLink.className = "vm-mini-btn";
            callLink.href = `tel:+91${item.mobile}`;
            callLink.textContent = "📞 कॉल";
            actions.appendChild(callLink);
        }
        row.appendChild(info);
        row.appendChild(actions);
        list.appendChild(row);
    }
    host.appendChild(list);
}
// X04: Instant Offline Marathi Receipt Card + Local SVG UPI QR right after payment commit
export function showCommittedReceiptQrCard(args) {
    const host = getOrCreateHost(TOOLS_HOST_ID, "vm-tools-box");
    if (!host)
        return;
    const activeYm = args.state.activeYm || getIstCurrentYm();
    const hideAmounts = Boolean(args.state.ui?.hideAmounts);
    const bizName = String(args.state.profile?.bizName || "व्याज हिशोब वही");
    const merchantUpiId = String(args.state.profile?.upiId || args.state.profile?.vpa || args.state.profile?.merchantUpiId || "").trim();
    const ledger = computeBorrowerLedger(args.borrower, activeYm);
    const alreadyReflected = (args.borrower.paymentHistory || []).some((p) => {
        if (p.isReversed)
            return false;
        const rec = p;
        return (String(p.txId || p.id || "") === args.idempotencyKey ||
            String(rec.idempotencyKey || "") === args.idempotencyKey ||
            String(rec.note || "").includes(args.idempotencyKey));
    });
    const remainingPaise = alreadyReflected
        ? ledger.totalPayablePaise
        : ledger.totalPayablePaise > args.paidAmountPaise
            ? ledger.totalPayablePaise - args.paidAmountPaise
            : 0n;
    const receipt = buildOfflineReceiptWithUpiQr({
        borrower: args.borrower,
        paidAmountPaise: args.paidAmountPaise,
        remainingBalancePaise: remainingPaise,
        ledgerMonth: args.ledgerMonth,
        paymentDate: args.paymentDate,
        bizName,
        merchantUpiId,
        hideAmounts
    });
    host.textContent = "";
    host.classList.remove("hidden");
    const card = document.createElement("div");
    card.className = "vm-qr-card";
    const head = document.createElement("div");
    head.className = "vm-ext-head";
    const title = document.createElement("strong");
    title.textContent = "🧾 ऑफलाइन मराठी पावती व UPI QR";
    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "vm-ext-close";
    closeBtn.textContent = "✕";
    closeBtn.addEventListener("click", () => {
        host.classList.add("hidden");
        host.textContent = "";
    });
    head.appendChild(title);
    head.appendChild(closeBtn);
    card.appendChild(head);
    const pre = document.createElement("pre");
    pre.className = "vm-receipt-pre";
    pre.textContent = receipt.receiptTextMr;
    card.appendChild(pre);
    if (receipt.qrSvgDataUrl) {
        const qrWrap = document.createElement("div");
        qrWrap.className = "vm-qr-wrap";
        const img = document.createElement("img");
        img.className = "vm-qr-img";
        img.src = receipt.qrSvgDataUrl;
        img.alt = "उरलेल्या बाकीसाठी ऑफलाइन UPI QR";
        const cap = document.createElement("div");
        cap.className = "vm-ext-note";
        cap.textContent = "उरलेले बाकी व्याज भरण्यासाठी हा ऑफलाइन UPI QR स्कॅन करा.";
        qrWrap.appendChild(img);
        qrWrap.appendChild(cap);
        card.appendChild(qrWrap);
    }
    const btnRow = document.createElement("div");
    btnRow.className = "vm-priority-actions";
    const copyBtn = document.createElement("button");
    copyBtn.type = "button";
    copyBtn.className = "vm-mini-btn";
    copyBtn.textContent = "📋 पावती कॉपी करा";
    copyBtn.addEventListener("click", () => {
        if (navigator.clipboard?.writeText) {
            void navigator.clipboard.writeText(receipt.receiptTextMr).then(() => {
                copyBtn.textContent = "✅ कॉपी झाले";
            });
        }
    });
    btnRow.appendChild(copyBtn);
    const mobile = String(args.borrower.mobile || "").replace(/\D/g, "").slice(-10);
    if (mobile.length === 10) {
        const waLink = document.createElement("a");
        waLink.className = "vm-mini-btn wa";
        waLink.href = `https://wa.me/91${mobile}?text=${encodeURIComponent(receipt.receiptTextMr)}`;
        waLink.target = "_blank";
        waLink.rel = "noopener noreferrer";
        waLink.textContent = "💬 WhatsApp पावती";
        btnRow.appendChild(waLink);
    }
    card.appendChild(btnRow);
    host.appendChild(card);
}
