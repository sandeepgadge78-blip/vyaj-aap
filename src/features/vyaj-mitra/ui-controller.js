// VYAJ MITRA AI - Phase 5: Full Marathi Offline-First UI, Voice (mr-IN), Safe Action Execution & Kill Switch
// Zero innerHTML XSS | Lazy-mounted after auth | 100% Independent AI Kill Switch
import { getRemoteKillSwitchStatus } from "../../core/feature-flags.js";
import { computeBorrowerLedger, computeProRataForeclosurePaise, fmtYmMr, formatPaiseInr, getIstCurrentYm, getIstTodayIso } from "../../core/ledger-v16.js";
import { getState, isDemoSandboxActive } from "../../core/store.js";
import { addExtraPrincipal, closeAccount, collectMonthlyPayment, saveUnifiedPromises } from "../../data/borrowers-repo.js";
import { readMonthlyArchive } from "../../data/month-control.js";
import { jumpToBorrowerCard } from "../borrowers.js";
import { isPinEnabled, showPinOverlay } from "../security-pin.js";
import { cancelActionProposal, confirmAndExecuteAction, createActionProposal } from "./action-gateway.js";
import { routeMarathiCommand } from "./intent-router.js";
import { buildCommittedPaymentSummary, executeReadOnlyCommand } from "./read-adapters.js";
const KILL_SWITCH_KEY = "vyaj_mitra_ai_disabled_v1";
const TTS_PREF_KEY = "vyaj_mitra_tts_enabled_v1";
const STYLE_ID = "vyajMitraAiStyles";
const LAUNCHER_ID = "vyajMitraFab";
const DRAWER_ID = "vyajMitraDrawer";
let isMounted = false;
let isDrawerOpen = false;
let isListening = false;
let activeRecognition = null;
let convContext = {};
let chatEntries = [];
let msgCounter = 0;
function readBoolPref(key, fallback = false) {
    try {
        const raw = window.localStorage.getItem(key);
        if (raw === null)
            return fallback;
        return raw === "1" || raw === "true";
    }
    catch {
        return fallback;
    }
}
function writeBoolPref(key, val) {
    try {
        window.localStorage.setItem(key, val ? "1" : "0");
    }
    catch {
        // ignore storage errors
    }
}
export function isVyajMitraDisabled() {
    const remoteKilled = getRemoteKillSwitchStatus().killed.includes("vyajMitraAi");
    return remoteKilled || readBoolPref(KILL_SWITCH_KEY, false);
}
export function setVyajMitraDisabled(disabled) {
    writeBoolPref(KILL_SWITCH_KEY, disabled);
    if (disabled) {
        unmountVyajMitraUi();
    }
    else {
        mountVyajMitraUi();
    }
}
function speakMarathi(text) {
    if (!readBoolPref(TTS_PREF_KEY, false))
        return;
    try {
        if (typeof window === "undefined" || !("speechSynthesis" in window))
            return;
        window.speechSynthesis.cancel();
        const utter = new SpeechSynthesisUtterance(text.slice(0, 320));
        utter.lang = "mr-IN";
        utter.rate = 1.0;
        window.speechSynthesis.speak(utter);
    }
    catch {
        // ignore TTS errors
    }
}
function requestPinConfirmation(titleMr) {
    if (!isPinEnabled())
        return Promise.resolve(true);
    return new Promise((resolve) => {
        let settled = false;
        const finish = (ok) => {
            if (settled)
                return;
            settled = true;
            observer.disconnect();
            resolve(ok);
        };
        const observer = new MutationObserver(() => {
            if (!document.getElementById("vyajPinOverlay")) {
                finish(false);
            }
        });
        showPinOverlay({
            mode: "confirm",
            title: titleMr,
            onVerified: () => finish(true)
        });
        if (document.body) {
            observer.observe(document.body, { childList: true, subtree: false });
        }
    });
}
function buildLiveFinancialExecutor(userEmail) {
    return {
        collectMonthlyPayment: async ({ ownerId, borrower, ym, amountRupees, paymentDate, mode, idempotencyKey }) => {
            const recordedIso = /^\d{4}-\d{2}-\d{2}$/.test(paymentDate)
                ? `${paymentDate}T12:00:00.000Z`
                : new Date().toISOString();
            await collectMonthlyPayment(ownerId, borrower, {
                ym,
                amount: amountRupees,
                mode: mode || "Cash",
                txId: idempotencyKey,
                userEmail,
                recordedAt: recordedIso
            });
        },
        addExtraPrincipal: async ({ ownerId, borrower, amountRupees, note }) => {
            await addExtraPrincipal(ownerId, borrower, amountRupees, note || "व्याज मित्र AI वाढीव उधारी", userEmail);
        },
        closeAccount: async ({ ownerId, borrower, settlementAmountRupees, paymentDate, note }) => {
            await closeAccount(ownerId, borrower, settlementAmountRupees, note || "व्याज मित्र AI सेटलमेंट", userEmail, {
                date: paymentDate
            });
        },
        savePromise: async ({ ownerId, borrower, promiseDate, amountRupees, note }) => {
            const existing = Array.isArray(borrower.promiseList) ? [...borrower.promiseList] : [];
            existing.push({
                id: `vm_pr_${Date.now().toString(36)}`,
                date: promiseDate,
                amount: amountRupees ?? 0,
                note: note || "व्याज मित्र AI वचन नोंद",
                status: "pending"
            });
            await saveUnifiedPromises(ownerId, borrower, existing, { userEmail });
        }
    };
}
function tryBuildProposalForIntent(routed) {
    const state = getState();
    const uid = state.user?.uid || "";
    if (!routed.borrowerId)
        return { proposal: null };
    const borrower = (state.borrowers || []).find((b) => !b.isDeleted && String(b.id || "") === routed.borrowerId);
    if (!borrower)
        return { proposal: null };
    const activeYm = state.activeYm || getIstCurrentYm();
    const hide = Boolean(state.ui?.hideAmounts);
    const today = getIstTodayIso();
    let actionKind = null;
    let amountPaise = routed.amountPaise;
    const ledgerMonth = routed.targetYm || activeYm;
    let promiseDate = null;
    let note = "";
    if (routed.intent === "OPEN_AND_COLLECT_PAYMENT" || routed.intent === "COLLECT_PAYMENT") {
        actionKind = "collect_payment";
        note = "व्याज मित्र AI जमा";
    }
    else if (routed.intent === "ADD_UDHARI_OR_LOAN") {
        actionKind = "add_extra_principal";
        note = "व्याज मित्र AI वाढीव उधारी";
    }
    else if (routed.intent === "FULL_SETTLEMENT") {
        actionKind = "full_settlement";
        if (amountPaise === null) {
            const ledger = computeBorrowerLedger(borrower, activeYm);
            const proRata = computeProRataForeclosurePaise(borrower, today);
            const proRataTotal = proRata.fullMonthSettlementPaise;
            amountPaise = proRataTotal > 0n ? proRataTotal : ledger.principalPaise + ledger.totalPayablePaise;
        }
        note = "व्याज मित्र AI पूर्ण सेटलमेंट";
    }
    else if (routed.intent === "PROMISE_NOTE") {
        actionKind = "save_promise";
        promiseDate = routed.paymentDate || today;
        note = routed.rawText.slice(0, 120);
    }
    if (!actionKind)
        return { proposal: null };
    const created = createActionProposal({
        ownerId: uid,
        borrower,
        actionKind,
        ledgerMonth,
        paymentDate: routed.paymentDate || today,
        amountPaise,
        note,
        promiseDate,
        openAccountFirst: routed.intent === "OPEN_AND_COLLECT_PAYMENT",
        hideAmounts: hide
    });
    if (!created.ok || !created.proposal) {
        return { proposal: null, extraReply: created.errorMr };
    }
    return { proposal: created.proposal };
}
function injectStyles() {
    if (document.getElementById(STYLE_ID))
        return;
    const style = document.createElement("style");
    style.id = STYLE_ID;
    style.textContent = `
    #${LAUNCHER_ID} {
      position: fixed;
      right: 16px;
      bottom: 82px;
      z-index: 950;
      display: flex;
      align-items: center;
      gap: 6px;
      padding: 11px 16px;
      border-radius: 999px;
      border: 1px solid rgba(255,255,255,0.25);
      background: linear-gradient(135deg, #0f766e, #0ea5e9);
      color: #ffffff;
      font-weight: 700;
      font-size: 14px;
      box-shadow: 0 8px 22px rgba(15, 118, 110, 0.38);
      cursor: pointer;
    }
    #${LAUNCHER_ID}:active { transform: scale(0.97); }
    #${DRAWER_ID} {
      position: fixed;
      inset: 0;
      z-index: 1200;
      background: rgba(2, 6, 23, 0.62);
      display: flex;
      align-items: flex-end;
      justify-content: center;
      padding: 10px;
    }
    #${DRAWER_ID}.hidden { display: none; }
    .vm-panel {
      width: 100%;
      max-width: 520px;
      max-height: 86vh;
      background: var(--card-bg, #ffffff);
      color: var(--text-main, #0f172a);
      border-radius: 18px;
      display: flex;
      flex-direction: column;
      overflow: hidden;
      box-shadow: 0 18px 48px rgba(0, 0, 0, 0.32);
      border: 1px solid rgba(148, 163, 184, 0.35);
    }
    .vm-header {
      padding: 12px 14px;
      background: linear-gradient(135deg, #0f766e, #0284c7);
      color: #ffffff;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }
    .vm-title-wrap { display: flex; flex-direction: column; gap: 2px; }
    .vm-title { font-size: 16px; font-weight: 800; }
    .vm-sub { font-size: 11px; opacity: 0.92; }
    .vm-head-btns { display: flex; align-items: center; gap: 6px; }
    .vm-head-btn {
      background: rgba(255,255,255,0.18);
      color: #ffffff;
      border: 1px solid rgba(255,255,255,0.28);
      border-radius: 8px;
      padding: 5px 8px;
      font-size: 12px;
      cursor: pointer;
    }
    .vm-chips {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      padding: 8px 12px;
      border-bottom: 1px solid rgba(148, 163, 184, 0.25);
      background: rgba(15, 118, 110, 0.05);
    }
    .vm-chip {
      border: 1px solid rgba(15, 118, 110, 0.35);
      background: transparent;
      color: inherit;
      border-radius: 999px;
      padding: 5px 10px;
      font-size: 12px;
      cursor: pointer;
    }
    .vm-messages {
      flex: 1;
      overflow-y: auto;
      padding: 12px;
      display: flex;
      flex-direction: column;
      gap: 10px;
      min-height: 220px;
    }
    .vm-msg {
      max-width: 92%;
      padding: 10px 12px;
      border-radius: 14px;
      font-size: 13.5px;
      line-height: 1.48;
      white-space: pre-wrap;
      word-break: break-word;
    }
    .vm-msg-user {
      align-self: flex-end;
      background: #0f766e;
      color: #ffffff;
      border-bottom-right-radius: 4px;
    }
    .vm-msg-assistant {
      align-self: flex-start;
      background: rgba(148, 163, 184, 0.14);
      color: inherit;
      border: 1px solid rgba(148, 163, 184, 0.28);
      border-bottom-left-radius: 4px;
    }
    .vm-preview-box {
      margin-top: 8px;
      padding: 9px 10px;
      border-radius: 10px;
      border: 1px solid #0284c7;
      background: rgba(2, 132, 199, 0.08);
      font-size: 12.5px;
    }
    .vm-actions {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      margin-top: 8px;
    }
    .vm-act-btn {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      padding: 6px 10px;
      border-radius: 8px;
      border: 1px solid #0f766e;
      background: #0f766e;
      color: #ffffff;
      font-size: 12px;
      font-weight: 600;
      text-decoration: none;
      cursor: pointer;
    }
    .vm-act-btn.secondary {
      background: transparent;
      color: inherit;
      border-color: rgba(148, 163, 184, 0.6);
    }
    .vm-act-btn.danger {
      background: #b91c1c;
      border-color: #b91c1c;
      color: #ffffff;
    }
    .vm-input-row {
      display: flex;
      align-items: center;
      gap: 6px;
      padding: 10px 12px;
      border-top: 1px solid rgba(148, 163, 184, 0.28);
    }
    .vm-input {
      flex: 1;
      padding: 10px 12px;
      border-radius: 10px;
      border: 1px solid rgba(148, 163, 184, 0.55);
      background: transparent;
      color: inherit;
      font-size: 14px;
    }
    .vm-mic-btn, .vm-send-btn {
      padding: 10px 12px;
      border-radius: 10px;
      border: none;
      font-weight: 700;
      font-size: 14px;
      cursor: pointer;
    }
    .vm-mic-btn { background: #e2e8f0; color: #0f172a; }
    .vm-mic-btn.listening { background: #dc2626; color: #ffffff; }
    .vm-send-btn { background: #0f766e; color: #ffffff; }
    .vm-footer-note {
      font-size: 11px;
      opacity: 0.78;
      padding: 0 12px 8px;
      display: flex;
      justify-content: space-between;
      align-items: center;
    }
  `;
    document.head.appendChild(style);
}
function jumpAndMinimize(borrowerId) {
    closeDrawer();
    jumpToBorrowerCard(document.getElementById("borrowersRoot"), borrowerId);
}
function addAssistantMessage(text, extras = {}) {
    msgCounter += 1;
    chatEntries.push({
        id: `vm_m_${msgCounter}`,
        role: "assistant",
        text,
        ...extras
    });
    if (chatEntries.length > 40) {
        chatEntries = chatEntries.slice(-40);
    }
    renderMessages();
    speakMarathi(text);
}
function handleUserCommand(rawText, forcedBorrowerId) {
    const clean = rawText.trim();
    if (!clean)
        return;
    msgCounter += 1;
    chatEntries.push({ id: `vm_u_${msgCounter}`, role: "user", text: clean });
    const state = getState();
    const borrowers = state.borrowers || [];
    let routed;
    if (forcedBorrowerId) {
        const chosen = borrowers.find((b) => !b.isDeleted && String(b.id || "") === forcedBorrowerId);
        routed = routeMarathiCommand(clean, chosen ? [chosen] : borrowers, {
            ...convContext,
            activeBorrowerId: forcedBorrowerId,
            activeBorrowerName: chosen?.name || convContext.activeBorrowerName,
            activeYm: state.activeYm
        });
        if (chosen && !routed.borrowerId) {
            routed.borrowerId = String(chosen.id || "");
            routed.borrowerName = String(chosen.name || "");
            routed.borrowerMobile = String(chosen.mobile || "").trim() || null;
            routed.needsDisambiguation = false;
        }
    }
    else {
        routed = routeMarathiCommand(clean, borrowers, {
            ...convContext,
            activeYm: state.activeYm
        });
    }
    const response = executeReadOnlyCommand(routed, state, getIstTodayIso());
    if (response.activeBorrowerId) {
        convContext = {
            activeBorrowerId: response.activeBorrowerId,
            activeBorrowerName: response.activeBorrowerName || undefined,
            activeYm: state.activeYm
        };
    }
    let proposal = null;
    let replyText = response.replyMr;
    if (routed.ok && routed.requiresConfirmation && !routed.needsDisambiguation && routed.borrowerId) {
        const built = tryBuildProposalForIntent(routed);
        proposal = built.proposal;
        if (built.extraReply && !proposal) {
            replyText = built.extraReply;
        }
        else if (proposal) {
            replyText = response.actionPreview?.summaryMr || (proposal.summaryMr + "\nखात्री करून '✅ हो, जतन करा' वर क्लिक करा.");
        }
    }
    if (response.shouldOpenAccountId && !proposal && !response.needsDisambiguation) {
        jumpToBorrowerCard(document.getElementById("borrowersRoot"), response.shouldOpenAccountId);
    }
    addAssistantMessage(replyText, {
        response,
        proposal,
        pendingQueryForDisambiguation: response.needsDisambiguation ? clean : undefined
    });
}
async function handleConfirmProposal(entry) {
    const proposal = entry.proposal;
    if (!proposal)
        return;
    const state = getState();
    const uid = state.user?.uid || "";
    const userEmail = state.user?.email || "";
    const liveBorrower = (state.borrowers || []).find((b) => !b.isDeleted && String(b.id || "") === proposal.borrowerId);
    const result = await confirmAndExecuteAction(proposal, {
        liveOwnerId: uid,
        liveBorrower,
        isDemoSandbox: isDemoSandboxActive(),
        isMonthClosed: async (ym) => {
            try {
                const arch = await readMonthlyArchive(uid, ym);
                return Boolean(arch);
            }
            catch {
                return false;
            }
        },
        verifyPin: () => requestPinConfirmation(`व्याज मित्र सुरक्षा पडताळणी — ${proposal.borrowerName}`),
        executor: buildLiveFinancialExecutor(userEmail)
    });
    renderMessages();
    if (result.ok && proposal.actionKind === "collect_payment" && proposal.amountPaise !== null) {
        const freshState = getState();
        const freshBorrower = (freshState.borrowers || []).find((b) => !b.isDeleted && String(b.id || "") === proposal.borrowerId) ||
            liveBorrower;
        if (freshBorrower) {
            const committedReport = buildCommittedPaymentSummary(freshBorrower, proposal.ledgerMonth, freshState.activeYm || getIstCurrentYm(), proposal.amountPaise, proposal.paymentDate, Boolean(freshState.ui?.hideAmounts), String(freshState.profile?.bizName || "व्याज हिशोब वही"), result.idempotencyKey);
            addAssistantMessage(committedReport.replyMr, { quickActions: committedReport.actions });
        }
        else {
            addAssistantMessage(result.messageMr);
        }
    }
    else {
        addAssistantMessage(result.messageMr);
    }
    if (result.ok && proposal.openAccountFirst) {
        jumpToBorrowerCard(document.getElementById("borrowersRoot"), proposal.borrowerId);
    }
}
function renderMessages() {
    const container = document.getElementById("vmMessagesList");
    if (!container)
        return;
    container.textContent = "";
    for (const entry of chatEntries) {
        const bubble = document.createElement("div");
        bubble.className = `vm-msg ${entry.role === "user" ? "vm-msg-user" : "vm-msg-assistant"}`;
        const textNode = document.createElement("div");
        textNode.textContent = entry.text;
        bubble.appendChild(textNode);
        if (entry.proposal) {
            const prop = entry.proposal;
            const box = document.createElement("div");
            box.className = "vm-preview-box";
            box.textContent =
                `स्थिती: ${prop.state === "previewed" ? "कन्फर्मेशन प्रलंबित" : prop.state} | ` +
                    `हिशोब महिना: ${prop.ledgerMonthMr} | प्रत्यक्ष तारीख: ${prop.paymentDate}` +
                    (prop.amountPaise !== null ? ` | रक्कम: ${formatPaiseInr(prop.amountPaise, false, Boolean(getState().ui?.hideAmounts))}` : "");
            bubble.appendChild(box);
            if (prop.state === "previewed") {
                const actRow = document.createElement("div");
                actRow.className = "vm-actions";
                const okBtn = document.createElement("button");
                okBtn.type = "button";
                okBtn.className = "vm-act-btn";
                okBtn.textContent = "✅ हो, जतन करा";
                okBtn.addEventListener("click", () => {
                    okBtn.disabled = true;
                    void handleConfirmProposal(entry);
                });
                const cancelBtn = document.createElement("button");
                cancelBtn.type = "button";
                cancelBtn.className = "vm-act-btn danger";
                cancelBtn.textContent = "❌ रद्द करा";
                cancelBtn.addEventListener("click", () => {
                    cancelActionProposal(prop);
                    renderMessages();
                    addAssistantMessage("नोंद रद्द केली. खात्यात कोणताही बदल केलेला नाही.");
                });
                const viewBtn = document.createElement("button");
                viewBtn.type = "button";
                viewBtn.className = "vm-act-btn secondary";
                viewBtn.textContent = "खाते पहा";
                viewBtn.addEventListener("click", () => jumpAndMinimize(prop.borrowerId));
                actRow.appendChild(okBtn);
                actRow.appendChild(cancelBtn);
                actRow.appendChild(viewBtn);
                bubble.appendChild(actRow);
            }
        }
        else if ((entry.quickActions && entry.quickActions.length > 0) || (entry.response && entry.response.actions.length > 0)) {
            const actRow = document.createElement("div");
            actRow.className = "vm-actions";
            const actionList = entry.quickActions && entry.quickActions.length > 0
                ? entry.quickActions
                : (entry.response?.actions || []);
            for (const act of actionList) {
                if (act.type === "call" || act.type === "whatsapp" || act.type === "sms") {
                    if (!act.uri)
                        continue;
                    const link = document.createElement("a");
                    link.className = "vm-act-btn";
                    link.href = act.uri;
                    if (act.type === "whatsapp") {
                        link.target = "_blank";
                        link.rel = "noopener noreferrer";
                    }
                    link.textContent = act.labelMr;
                    actRow.appendChild(link);
                }
                else if (act.type === "select_borrower" && act.borrowerId) {
                    const btn = document.createElement("button");
                    btn.type = "button";
                    btn.className = "vm-act-btn";
                    btn.textContent = act.labelMr;
                    btn.addEventListener("click", () => {
                        handleUserCommand(entry.pendingQueryForDisambiguation || "खाते उघड", act.borrowerId);
                    });
                    actRow.appendChild(btn);
                }
                else if (act.type === "open_account" && act.borrowerId) {
                    const btn = document.createElement("button");
                    btn.type = "button";
                    btn.className = "vm-act-btn secondary";
                    btn.textContent = act.labelMr;
                    btn.addEventListener("click", () => jumpAndMinimize(act.borrowerId || ""));
                    actRow.appendChild(btn);
                }
            }
            if (actRow.childElementCount > 0) {
                bubble.appendChild(actRow);
            }
        }
        container.appendChild(bubble);
    }
    container.scrollTop = container.scrollHeight;
}
function toggleVoiceInput(micBtn, inputEl) {
    if (isListening && activeRecognition) {
        try {
            activeRecognition.stop();
        }
        catch { /* ignore */ }
        isListening = false;
        micBtn.classList.remove("listening");
        return;
    }
    const w = window;
    const SpeechCtor = w.SpeechRecognition || w.webkitSpeechRecognition;
    if (!SpeechCtor) {
        addAssistantMessage("या ब्राउझरमध्ये थेट व्हॉइस उपलब्ध नाही. कृपया मोबाईल कीबोर्डवरील मराठी माईक वापरा किंवा लिहा.");
        inputEl.focus();
        return;
    }
    try {
        const rec = new SpeechCtor();
        rec.lang = "mr-IN";
        rec.interimResults = false;
        rec.maxAlternatives = 1;
        activeRecognition = rec;
        isListening = true;
        micBtn.classList.add("listening");
        rec.onresult = (ev) => {
            const transcript = ev.results?.[0]?.[0]?.transcript?.trim() || "";
            if (transcript) {
                inputEl.value = transcript;
                handleUserCommand(transcript);
                inputEl.value = "";
            }
        };
        rec.onerror = (ev) => {
            const errCode = ev.error || "";
            if (errCode === "network" || errCode === "service-not-allowed") {
                addAssistantMessage("ऑफलाइन असताना ब्राउझर व्हॉइस चालत नसेल, तर कृपया कीबोर्डवरील मराठी ऑफलाइन माईक वापरा किंवा लिहा.");
                inputEl.focus();
            }
        };
        rec.onend = () => {
            isListening = false;
            activeRecognition = null;
            micBtn.classList.remove("listening");
        };
        rec.start();
    }
    catch {
        isListening = false;
        micBtn.classList.remove("listening");
        inputEl.focus();
    }
}
function openDrawer() {
    const drawer = document.getElementById(DRAWER_ID);
    if (!drawer)
        return;
    drawer.classList.remove("hidden");
    isDrawerOpen = true;
    if (chatEntries.length === 0) {
        const ownerName = String(getState().profile?.ownerName || "").trim();
        const greet = ownerName ? `नमस्कार ${ownerName}!` : "नमस्कार!";
        addAssistantMessage(`${greet} आज आपल्या व्यवसायासाठी मी काय करू?\n` +
            `उदा. "रमेशचे किती महिने बाकी आहेत?", "रमेशचे खाते उघड आणि नोव्हेंबर २०२५ चे ५०० जमा कर", किंवा "रमेशला कॉल कर".`);
    }
    else {
        renderMessages();
    }
}
function closeDrawer() {
    const drawer = document.getElementById(DRAWER_ID);
    if (drawer)
        drawer.classList.add("hidden");
    isDrawerOpen = false;
    if (activeRecognition) {
        try {
            activeRecognition.stop();
        }
        catch { /* ignore */ }
        activeRecognition = null;
        isListening = false;
    }
}
function buildDrawerDom() {
    const backdrop = document.createElement("div");
    backdrop.id = DRAWER_ID;
    backdrop.className = "modal-backdrop hidden";
    backdrop.addEventListener("click", (ev) => {
        if (ev.target === backdrop)
            closeDrawer();
    });
    const panel = document.createElement("div");
    panel.className = "vm-panel";
    const header = document.createElement("div");
    header.className = "vm-header";
    const titleWrap = document.createElement("div");
    titleWrap.className = "vm-title-wrap";
    const title = document.createElement("div");
    title.className = "vm-title";
    title.textContent = "🤖 व्याज मित्र AI";
    const sub = document.createElement("div");
    sub.className = "vm-sub";
    sub.textContent = "संपूर्ण मराठी • ₹० ऑफलाइन सुरक्षित सहाय्यक";
    titleWrap.appendChild(title);
    titleWrap.appendChild(sub);
    const headBtns = document.createElement("div");
    headBtns.className = "vm-head-btns";
    const ttsBtn = document.createElement("button");
    ttsBtn.type = "button";
    ttsBtn.className = "vm-head-btn";
    const updateTtsLabel = () => {
        ttsBtn.textContent = readBoolPref(TTS_PREF_KEY, false) ? "🔊 आवाज सुरू" : "🔇 आवाज बंद";
    };
    updateTtsLabel();
    ttsBtn.addEventListener("click", () => {
        writeBoolPref(TTS_PREF_KEY, !readBoolPref(TTS_PREF_KEY, false));
        updateTtsLabel();
    });
    const killBtn = document.createElement("button");
    killBtn.type = "button";
    killBtn.className = "vm-head-btn";
    killBtn.textContent = "AI बंद";
    killBtn.title = "AI Kill Switch — मुख्य अ‍ॅप AI शिवाय चालू राहील";
    killBtn.addEventListener("click", () => {
        setVyajMitraDisabled(true);
    });
    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "vm-head-btn";
    closeBtn.textContent = "✕";
    closeBtn.addEventListener("click", closeDrawer);
    headBtns.appendChild(ttsBtn);
    headBtns.appendChild(killBtn);
    headBtns.appendChild(closeBtn);
    header.appendChild(titleWrap);
    header.appendChild(headBtns);
    const chipsBar = document.createElement("div");
    chipsBar.className = "vm-chips";
    const quickChips = [
        ["📊 आजची स्थिती", "आजची स्थिती सांग"],
        ["⏳ ३+ महिने बाकी", "ज्यांचे 3 महिन्यांपेक्षा जास्त व्याज बाकी आहे त्यांची यादी दाखव"],
        ["🔍 डुप्लिकेट तपास", "डुप्लिकेट नोंद तपासा"],
        ["💾 बॅकअप व सिंक", "बॅकअप आणि सिंक स्थिती सांग"]
    ];
    for (const [label, cmd] of quickChips) {
        const chip = document.createElement("button");
        chip.type = "button";
        chip.className = "vm-chip";
        chip.textContent = label;
        chip.addEventListener("click", () => handleUserCommand(cmd));
        chipsBar.appendChild(chip);
    }
    const msgList = document.createElement("div");
    msgList.id = "vmMessagesList";
    msgList.className = "vm-messages";
    const inputRow = document.createElement("form");
    inputRow.className = "vm-input-row";
    const inputEl = document.createElement("input");
    inputEl.type = "text";
    inputEl.className = "vm-input";
    inputEl.placeholder = "मराठी, Roman Marathi किंवा English मध्ये लिहा/बोला...";
    inputEl.autocomplete = "off";
    const micBtn = document.createElement("button");
    micBtn.type = "button";
    micBtn.className = "vm-mic-btn";
    micBtn.textContent = "🎤";
    micBtn.title = "मराठीत बोला (mr-IN)";
    micBtn.addEventListener("click", () => toggleVoiceInput(micBtn, inputEl));
    const sendBtn = document.createElement("button");
    sendBtn.type = "submit";
    sendBtn.className = "vm-send-btn";
    sendBtn.textContent = "पाठवा";
    inputRow.addEventListener("submit", (ev) => {
        ev.preventDefault();
        const val = inputEl.value.trim();
        if (!val)
            return;
        inputEl.value = "";
        handleUserCommand(val);
    });
    inputRow.appendChild(inputEl);
    inputRow.appendChild(micBtn);
    inputRow.appendChild(sendBtn);
    const footer = document.createElement("div");
    footer.className = "vm-footer-note";
    const fLeft = document.createElement("span");
    fLeft.textContent = "🔒 कोणताही आर्थिक बदल तुमच्या कन्फर्मेशनशिवाय होत नाही";
    const fRight = document.createElement("span");
    fRight.textContent = `महिना: ${fmtYmMr(getState().activeYm || getIstCurrentYm())}`;
    footer.appendChild(fLeft);
    footer.appendChild(fRight);
    panel.appendChild(header);
    panel.appendChild(chipsBar);
    panel.appendChild(msgList);
    panel.appendChild(inputRow);
    panel.appendChild(footer);
    backdrop.appendChild(panel);
    return backdrop;
}
function onKeyDown(ev) {
    if (ev.key === "Escape" && isDrawerOpen) {
        closeDrawer();
    }
}
export function mountVyajMitraUi() {
    if (typeof document === "undefined" || isMounted)
        return;
    if (isVyajMitraDisabled())
        return;
    injectStyles();
    if (!document.getElementById(LAUNCHER_ID)) {
        const fab = document.createElement("button");
        fab.id = LAUNCHER_ID;
        fab.type = "button";
        fab.textContent = "🤖 व्याज मित्र";
        fab.setAttribute("aria-label", "व्याज मित्र मराठी AI उघडा");
        fab.addEventListener("click", openDrawer);
        document.body.appendChild(fab);
    }
    if (!document.getElementById(DRAWER_ID)) {
        document.body.appendChild(buildDrawerDom());
    }
    window.addEventListener("keydown", onKeyDown);
    isMounted = true;
}
export function unmountVyajMitraUi() {
    if (typeof document === "undefined")
        return;
    closeDrawer();
    document.getElementById(LAUNCHER_ID)?.remove();
    document.getElementById(DRAWER_ID)?.remove();
    window.removeEventListener("keydown", onKeyDown);
    convContext = {};
    chatEntries = [];
    isMounted = false;
}
