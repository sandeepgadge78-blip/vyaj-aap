// VYAJ MITRA AI - Phase 5: Full Marathi Offline-First UI, Voice (mr-IN), Safe Action Execution & Kill Switch
// Zero innerHTML XSS | Lazy-mounted after auth | 100% Independent AI Kill Switch
import { getRemoteKillSwitchStatus } from "../../core/feature-flags.js";
import { computeBorrowerLedger, computeProRataForeclosurePaise, fmtYmMr, formatPaiseInr, getIstCurrentYm, getIstTodayIso } from "../../core/ledger-v16.js";
import { getState, isDemoSandboxActive } from "../../core/store.js";
import { addExtraPrincipal, closeAccount, collectMonthlyPayment, saveUnifiedPromises } from "../../data/borrowers-repo.js";
import { readMonthlyArchive } from "../../data/month-control.js";
import { jumpToBorrowerCard } from "../borrowers.js";
import { isPinEnabled, showPinOverlay } from "../security-pin.js";
import { buildBiSummaryReply, prefillBatchVasuliInput, showCommittedReceiptQrCard, showMorningPriorityPanel, toggleGuidedBuilderPanel, tryBuildCashbookReply } from "./drawer-extensions.js";
import { deleteChatSession, formatChatTimestampMr, getChatSessionById, listChatSessions, loadLatestChatSession, saveChatSession } from "./chat-history-store.js";
import { planTaskDag } from "./task-dag-planner.js";
import { cancelActionProposal, confirmAndExecuteAction, createActionProposal } from "./action-gateway.js";
import { routeMarathiCommand } from "./intent-router.js";
import { buildCommittedPaymentSummary, executeReadOnlyCommand } from "./read-adapters.js";
const KILL_SWITCH_KEY = "vyaj_mitra_ai_disabled_v1";
const TTS_PREF_KEY = "vyaj_mitra_tts_enabled_v2";
const LAUNCHER_ID = "vyajMitraFab";
const HEADER_BTN_ID = "headerVyajMitraBtn";
const HISTORY_HOST_ID = "vmChatHistoryHost";
const MAX_CHAT_ENTRIES = 60;
let sessionGeneration = 1;
let activeSessionId = null;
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
        syncHeaderAiButton(true);
    }
    else {
        mountVyajMitraUi();
    }
}
function stopSpeaking() {
    try {
        if (typeof window !== "undefined" && "speechSynthesis" in window) {
            window.speechSynthesis.cancel();
        }
    }
    catch {
        // ignore TTS cancel errors
    }
}
function speakMarathi(text) {
    if (!readBoolPref(TTS_PREF_KEY, false))
        return;
    try {
        if (typeof window === "undefined" || !("speechSynthesis" in window))
            return;
        window.speechSynthesis.cancel();
        const utter = new SpeechSynthesisUtterance(text.slice(0, 220));
        utter.lang = "mr-IN";
        utter.rate = 1.0;
        window.speechSynthesis.speak(utter);
    }
    catch {
        // ignore TTS errors
    }
}
function getChatOwnerUid() {
    return String(getState().user?.uid || "local");
}
function persistCurrentChat() {
    const serialized = chatEntries.map((e, idx) => ({
        id: e.id || `m_${idx}`,
        role: e.role,
        text: e.text,
        ts: Date.now()
    }));
    const saved = saveChatSession(getChatOwnerUid(), activeSessionId, serialized);
    if (saved) {
        activeSessionId = saved.id;
    }
}
function hydrateLatestChatIfEmpty() {
    if (chatEntries.length > 0)
        return;
    const latest = loadLatestChatSession(getChatOwnerUid());
    if (!latest || latest.messages.length === 0)
        return;
    activeSessionId = latest.id;
    chatEntries = latest.messages.map((m) => ({
        id: m.id,
        role: m.role,
        text: m.text
    }));
}
function closeHistoryPanel() {
    const host = document.getElementById(HISTORY_HOST_ID);
    if (!host)
        return;
    host.classList.add("hidden");
    host.textContent = "";
}
function startNewChatSession() {
    persistCurrentChat();
    stopSpeaking();
    activeSessionId = null;
    chatEntries = [];
    convContext = {};
    closeHistoryPanel();
    addAssistantMessage("🆕 नवीन चॅट सुरू झाले. सांगा, काय काम करू?", {}, true);
}
function loadSavedChatById(sessionId) {
    persistCurrentChat();
    stopSpeaking();
    const found = getChatSessionById(getChatOwnerUid(), sessionId);
    if (!found)
        return;
    activeSessionId = found.id;
    convContext = {};
    chatEntries = found.messages.map((m) => ({
        id: m.id,
        role: m.role,
        text: m.text
    }));
    closeHistoryPanel();
    renderMessages();
}
function toggleChatHistoryPanel() {
    const msgList = document.getElementById("vmMessagesList");
    const parent = msgList?.parentElement;
    if (!msgList || !parent)
        return;
    let host = document.getElementById(HISTORY_HOST_ID);
    if (!host) {
        host = document.createElement("div");
        host.id = HISTORY_HOST_ID;
        host.className = "vm-history-box hidden";
        parent.insertBefore(host, msgList);
    }
    if (!host.classList.contains("hidden")) {
        closeHistoryPanel();
        return;
    }
    persistCurrentChat();
    let query = "";
    const renderHistory = () => {
        if (!host)
            return;
        host.textContent = "";
        const head = document.createElement("div");
        head.className = "vm-ext-head";
        const title = document.createElement("strong");
        title.textContent = "💬 माझे सर्व चॅट्स (All)";
        const closeBtn = document.createElement("button");
        closeBtn.type = "button";
        closeBtn.className = "vm-ext-close";
        closeBtn.textContent = "✕";
        closeBtn.addEventListener("click", closeHistoryPanel);
        head.appendChild(title);
        head.appendChild(closeBtn);
        host.appendChild(head);
        const newBtn = document.createElement("button");
        newBtn.type = "button";
        newBtn.className = "vm-history-new-btn";
        newBtn.textContent = "＋ नवीन चॅट (New chat)";
        newBtn.addEventListener("click", startNewChatSession);
        host.appendChild(newBtn);
        const searchEl = document.createElement("input");
        searchEl.type = "text";
        searchEl.className = "vm-history-search";
        searchEl.placeholder = "चॅट शोधा...";
        searchEl.value = query;
        searchEl.addEventListener("input", () => {
            query = searchEl.value.trim().toLowerCase();
            renderListOnly();
        });
        host.appendChild(searchEl);
        const listEl = document.createElement("div");
        listEl.className = "vm-history-list";
        host.appendChild(listEl);
        const renderListOnly = () => {
            listEl.textContent = "";
            const uid = getChatOwnerUid();
            const sessions = listChatSessions(uid).filter((s) => !query || s.title.toLowerCase().includes(query));
            if (sessions.length === 0) {
                const empty = document.createElement("div");
                empty.className = "vm-ext-note";
                empty.textContent = "अजून कोणतेही सेव्ह केलेले चॅट नाही.";
                listEl.appendChild(empty);
                return;
            }
            for (const sess of sessions) {
                const row = document.createElement("div");
                row.className = `vm-history-item${sess.id === activeSessionId ? " active" : ""}`;
                const openBtn = document.createElement("button");
                openBtn.type = "button";
                openBtn.className = "vm-history-open";
                const tEl = document.createElement("div");
                tEl.className = "vm-history-title";
                tEl.textContent = sess.title;
                const mEl = document.createElement("div");
                mEl.className = "vm-history-meta";
                mEl.textContent = `${formatChatTimestampMr(sess.updatedAt)} • ${sess.messages.length} मेसेज`;
                openBtn.appendChild(tEl);
                openBtn.appendChild(mEl);
                openBtn.addEventListener("click", () => loadSavedChatById(sess.id));
                const delBtn = document.createElement("button");
                delBtn.type = "button";
                delBtn.className = "vm-history-del";
                delBtn.textContent = "🗑️";
                delBtn.title = "चॅट हटवा";
                delBtn.addEventListener("click", (ev) => {
                    ev.stopPropagation();
                    deleteChatSession(uid, sess.id);
                    if (activeSessionId === sess.id) {
                        activeSessionId = null;
                    }
                    renderListOnly();
                });
                row.appendChild(openBtn);
                row.appendChild(delBtn);
                listEl.appendChild(row);
            }
        };
        renderListOnly();
    };
    host.classList.remove("hidden");
    renderHistory();
}
function buildConciseProposalReply(proposal, hideAmounts) {
    const amt = proposal.amountPaise !== null ? formatPaiseInr(proposal.amountPaise, false, hideAmounts) : "";
    if (proposal.actionKind === "collect_payment") {
        return `🧾 ${proposal.borrowerName} — ${amt} जमा (${proposal.ledgerMonthMr})\nमाध्यम निवडा आणि '✅ हो, जतन करा' वर क्लिक करा.`;
    }
    if (proposal.actionKind === "add_extra_principal") {
        return `💰 ${proposal.borrowerName} — ${amt} वाढीव उधारी (${proposal.paymentDate})\nखात्री करून '✅ हो, जतन करा' वर क्लिक करा.`;
    }
    if (proposal.actionKind === "full_settlement") {
        return `🏁 ${proposal.borrowerName} — ${amt} पूर्ण सेटलमेंट (${proposal.paymentDate})\nखात्री करून '✅ हो, जतन करा' वर क्लिक करा.`;
    }
    return `📌 ${proposal.borrowerName} — वचन नोंद (${proposal.promiseDate || proposal.paymentDate})\nखात्री करून '✅ हो, जतन करा' वर क्लिक करा.`;
}
function requestPinConfirmation(titleMr) {
    if (!isPinEnabled())
        return requestExplicitOwnerAuthChallenge(titleMr);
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
// N01 (P0): Fail-closed fresh critical-action authentication when PIN lock is disabled (never silent true)
function requestExplicitOwnerAuthChallenge(reasonMr) {
    return new Promise((resolve) => {
        if (typeof document === "undefined") {
            resolve(false);
            return;
        }
        const code = String(1000 + Math.floor(Math.random() * 9000));
        const backdrop = document.createElement("div");
        backdrop.className = "modal-backdrop";
        backdrop.style.zIndex = "1400";
        const card = document.createElement("div");
        card.className = "vm-panel";
        card.style.maxWidth = "400px";
        card.style.padding = "16px";
        card.style.gap = "10px";
        const heading = document.createElement("div");
        heading.className = "vm-title";
        heading.textContent = "🔒 सुरक्षा पडताळणी आवश्यक (PIN बंद आहे)";
        const desc = document.createElement("div");
        desc.style.fontSize = "13px";
        desc.textContent = `${reasonMr}\nखात्री करण्यासाठी खालील ४ अंकी सुरक्षा कोड टाईप करा: ${code}`;
        const inp = document.createElement("input");
        inp.type = "text";
        inp.inputMode = "numeric";
        inp.className = "vm-input";
        inp.placeholder = `कोड ${code} टाईप करा`;
        inp.autocomplete = "off";
        const errDiv = document.createElement("div");
        errDiv.style.color = "#f87171";
        errDiv.style.fontSize = "12px";
        const row = document.createElement("div");
        row.className = "vm-actions";
        const cleanup = (ok) => {
            backdrop.remove();
            resolve(ok);
        };
        const okBtn = document.createElement("button");
        okBtn.type = "button";
        okBtn.className = "vm-act-btn";
        okBtn.textContent = "✅ पडताळणी करा";
        okBtn.addEventListener("click", () => {
            if (inp.value.trim() === code) {
                cleanup(true);
            }
            else {
                errDiv.textContent = "चुकीचा कोड! कृपया अचूक ४ अंकी कोड टाईप करा.";
            }
        });
        const cancelBtn = document.createElement("button");
        cancelBtn.type = "button";
        cancelBtn.className = "vm-act-btn danger";
        cancelBtn.textContent = "❌ रद्द करा";
        cancelBtn.addEventListener("click", () => cleanup(false));
        backdrop.addEventListener("click", (ev) => {
            if (ev.target === backdrop)
                cleanup(false);
        });
        row.appendChild(okBtn);
        row.appendChild(cancelBtn);
        card.appendChild(heading);
        card.appendChild(desc);
        card.appendChild(inp);
        card.appendChild(errDiv);
        card.appendChild(row);
        backdrop.appendChild(card);
        document.body.appendChild(backdrop);
        inp.focus();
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
        sessionGeneration,
        paymentMode: routed.paymentMode || "Cash",
        modeExplicitlyConfirmed: Boolean(routed.modeExplicitlySpecified),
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
    // Styles are served via CSP-safe external stylesheet ./css/vyaj-mitra.css (S05)
}
function jumpAndMinimize(borrowerId) {
    closeDrawer();
    jumpToBorrowerCard(document.getElementById("borrowersRoot"), borrowerId);
}
function addAssistantMessage(text, extras = {}, silent = false) {
    msgCounter += 1;
    chatEntries.push({
        id: `vm_m_${msgCounter}`,
        role: "assistant",
        text,
        ...extras
    });
    if (chatEntries.length > MAX_CHAT_ENTRIES) {
        chatEntries = chatEntries.slice(-MAX_CHAT_ENTRIES);
    }
    persistCurrentChat();
    renderMessages();
    if (!silent) {
        speakMarathi(text);
    }
}
function handleUserCommand(rawText, forcedBorrowerId) {
    const clean = rawText.trim();
    if (!clean)
        return;
    stopSpeaking();
    closeHistoryPanel();
    msgCounter += 1;
    chatEntries.push({ id: `vm_u_${msgCounter}`, role: "user", text: clean });
    persistCurrentChat();
    const state = getState();
    const borrowers = state.borrowers || [];
    // X03: Multi-customer Batch Vasuli DAG -> creates separate verified proposal card per borrower
    if (!forcedBorrowerId) {
        const dagPlan = planTaskDag(clean, borrowers, { ...convContext, activeYm: state.activeYm });
        if (dagPlan.isBatchVasuli && dagPlan.nodes.length >= 2) {
            addAssistantMessage(`📦 ${dagPlan.summaryMr}\nप्रत्येक ग्राहकाची रक्कम व माध्यम तपासून स्वतंत्रपणे '✅ हो, जतन करा' वर क्लिक करा.`);
            for (const node of dagPlan.nodes) {
                if (node.routed.ok && node.routed.validationErrors.length === 0 && node.routed.borrowerId) {
                    const built = tryBuildProposalForIntent(node.routed);
                    if (built.proposal) {
                        addAssistantMessage(`${node.index + 1}) ${built.proposal.summaryMr}`, { proposal: built.proposal });
                    }
                    else {
                        addAssistantMessage(`${node.index + 1}) ${built.extraReply || node.errorMr || "प्रिव्ह्यू तयार झाला नाही."}`);
                    }
                }
                else {
                    addAssistantMessage(`${node.index + 1}) ${node.errorMr || node.routed.blockedReason || "या ग्राहकाची ओळख स्पष्ट करा."}`);
                }
            }
            return;
        }
        const cashbookMsg = tryBuildCashbookReply(clean, state);
        if (cashbookMsg) {
            addAssistantMessage(cashbookMsg);
            return;
        }
    }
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
    if (routed.ok && routed.validationErrors.length === 0 && routed.requiresConfirmation && !routed.needsDisambiguation && routed.borrowerId) {
        const built = tryBuildProposalForIntent(routed);
        proposal = built.proposal;
        if (built.extraReply && !proposal) {
            replyText = built.extraReply;
        }
        else if (proposal) {
            replyText = buildConciseProposalReply(proposal, Boolean(state.ui?.hideAmounts));
        }
    }
    if (response.shouldOpenAccountId && !proposal && !response.needsDisambiguation) {
        jumpToBorrowerCard(document.getElementById("borrowersRoot"), response.shouldOpenAccountId);
        if (routed.intent === "OPEN_ACCOUNT") {
            replyText = `📂 ${routed.borrowerName || "ग्राहक"} यांचे खाते उघडले आहे.`;
        }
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
        liveBorrower: liveBorrower ?? null,
        getLiveContext: async () => {
            const latestState = getState();
            const latestUid = state.user?.uid || "";
            const latestBorrower = (latestState.borrowers || []).find((b) => !b.isDeleted && String(b.id || "") === proposal.borrowerId) ?? null;
            let latestClosed = false;
            if (proposal.actionKind !== "save_promise") {
                // N02 (P0): Fail CLOSED if archive status cannot be read
                const arch = await readMonthlyArchive(latestUid, proposal.ledgerMonth);
                latestClosed = Boolean(arch);
            }
            return {
                liveOwnerId: latestUid,
                liveBorrower: latestBorrower,
                isMonthClosed: latestClosed
            };
        },
        getSessionGeneration: () => sessionGeneration,
        isDemoSandbox: isDemoSandboxActive(),
        isMonthClosed: async (ym) => {
            // N02 (P0): Never catch and return false — let archive errors fail closed in gateway
            const arch = await readMonthlyArchive(uid, ym);
            return Boolean(arch);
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
            const paidStr = formatPaiseInr(proposal.amountPaise, false, Boolean(freshState.ui?.hideAmounts));
            addAssistantMessage(`✅ ${proposal.borrowerName} — ${paidStr} (${proposal.ledgerMonthMr}, ${proposal.paymentMode}) जतन झाले.`, { quickActions: committedReport.actions });
            showCommittedReceiptQrCard({
                borrower: freshBorrower,
                ledgerMonth: proposal.ledgerMonth,
                paymentDate: proposal.paymentDate,
                paidAmountPaise: proposal.amountPaise,
                idempotencyKey: result.idempotencyKey,
                state: freshState
            });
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
    // N15 (P1): Bound chat history so DOM stays fast on mobile devices
    if (chatEntries.length > MAX_CHAT_ENTRIES) {
        chatEntries = chatEntries.slice(chatEntries.length - MAX_CHAT_ENTRIES);
    }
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
                    `हिशोब महिना: ${prop.ledgerMonthMr} | तारीख: ${prop.paymentDate}` +
                    (prop.amountPaise !== null ? ` | रक्कम: ${formatPaiseInr(prop.amountPaise, false, Boolean(getState().ui?.hideAmounts))}` : "") +
                    ` | माध्यम: ${prop.paymentMode}${prop.modeExplicitlyConfirmed ? "" : " (कृपया खात्री करा)"}`;
            bubble.appendChild(box);
            if (prop.state === "previewed" && prop.actionKind === "collect_payment") {
                const modeRow = document.createElement("div");
                modeRow.className = "vm-mode-row";
                const modes = [
                    { key: "Cash", label: "💵 रोख (Cash)" },
                    { key: "UPI", label: "📱 UPI" },
                    { key: "Bank", label: "🏦 बँक (Bank)" }
                ];
                for (const mItem of modes) {
                    const mBtn = document.createElement("button");
                    mBtn.type = "button";
                    mBtn.className = `vm-mode-btn${prop.paymentMode === mItem.key ? " active" : ""}`;
                    mBtn.textContent = mItem.label;
                    mBtn.addEventListener("click", () => {
                        const liveB = (getState().borrowers || []).find((b) => !b.isDeleted && String(b.id || "") === prop.borrowerId);
                        if (!liveB)
                            return;
                        const rebuilt = createActionProposal({
                            ownerId: prop.ownerId,
                            sessionGeneration,
                            borrower: liveB,
                            actionKind: prop.actionKind,
                            ledgerMonth: prop.ledgerMonth,
                            paymentDate: prop.paymentDate,
                            asOfDate: prop.asOfDate,
                            amountPaise: prop.amountPaise,
                            paymentMode: mItem.key,
                            modeExplicitlyConfirmed: true,
                            note: prop.note,
                            openAccountFirst: prop.openAccountFirst,
                            hideAmounts: Boolean(getState().ui?.hideAmounts)
                        });
                        if (rebuilt.ok && rebuilt.proposal) {
                            entry.proposal = rebuilt.proposal;
                            renderMessages();
                        }
                    });
                    modeRow.appendChild(mBtn);
                }
                bubble.appendChild(modeRow);
            }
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
    hydrateLatestChatIfEmpty();
    if (chatEntries.length === 0) {
        const ownerName = String(getState().profile?.ownerName || "").trim();
        const greet = ownerName ? `नमस्कार ${ownerName}!` : "नमस्कार!";
        addAssistantMessage(`${greet} सांगा, आज कोणते काम करू?`, {}, true);
    }
    else {
        renderMessages();
    }
}
function closeDrawer() {
    stopSpeaking();
    closeHistoryPanel();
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
    const historyBtn = document.createElement("button");
    historyBtn.type = "button";
    historyBtn.className = "vm-head-btn";
    historyBtn.textContent = "☰ चॅट्स";
    historyBtn.title = "माझे सर्व सेव्ह केलेले चॅट्स पहा";
    historyBtn.addEventListener("click", toggleChatHistoryPanel);
    const newChatBtn = document.createElement("button");
    newChatBtn.type = "button";
    newChatBtn.className = "vm-head-btn";
    newChatBtn.textContent = "+ नवीन";
    newChatBtn.title = "नवीन चॅट सुरू करा";
    newChatBtn.addEventListener("click", startNewChatSession);
    const ttsBtn = document.createElement("button");
    ttsBtn.type = "button";
    ttsBtn.className = "vm-head-btn";
    const updateTtsLabel = () => {
        const on = readBoolPref(TTS_PREF_KEY, false);
        ttsBtn.textContent = on ? "🔊 आवाज" : "🔇 शांत";
        ttsBtn.title = on ? "आवाज बंद करण्यासाठी क्लिक करा" : "आवाज सुरू करण्यासाठी क्लिक करा";
    };
    updateTtsLabel();
    ttsBtn.addEventListener("click", () => {
        const next = !readBoolPref(TTS_PREF_KEY, false);
        writeBoolPref(TTS_PREF_KEY, next);
        if (!next)
            stopSpeaking();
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
    headBtns.appendChild(historyBtn);
    headBtns.appendChild(newChatBtn);
    headBtns.appendChild(ttsBtn);
    headBtns.appendChild(killBtn);
    headBtns.appendChild(closeBtn);
    header.appendChild(titleWrap);
    header.appendChild(headBtns);
    const chipsBar = document.createElement("div");
    chipsBar.className = "vm-chips";
    const addActionChip = (label, onClick) => {
        const chip = document.createElement("button");
        chip.type = "button";
        chip.className = "vm-chip";
        chip.textContent = label;
        chip.addEventListener("click", onClick);
        chipsBar.appendChild(chip);
    };
    addActionChip("🌅 वसुली प्राधान्य", () => {
        showMorningPriorityPanel(getState(), (bid) => jumpAndMinimize(bid));
    });
    addActionChip("✨ स्मार्ट बिल्डर", () => {
        toggleGuidedBuilderPanel(getState(), (cmd) => handleUserCommand(cmd));
    });
    addActionChip("📦 बॅच वसुली", () => {
        prefillBatchVasuliInput(getState());
    });
    addActionChip("📈 BI आढावा", () => {
        addAssistantMessage(buildBiSummaryReply(getState()));
    });
    const quickChips = [
        ["📊 आजची स्थिती", "आजची स्थिती सांग"],
        ["⏳ ३+ महिने बाकी", "ज्यांचे 3 महिन्यांपेक्षा जास्त व्याज बाकी आहे त्यांची यादी दाखव"],
        ["🔍 डुप्लिकेट तपास", "डुप्लिकेट नोंद तपासा"],
        ["💾 बॅकअप व सिंक", "बॅकअप आणि सिंक स्थिती सांग"]
    ];
    for (const [label, cmd] of quickChips) {
        addActionChip(label, () => handleUserCommand(cmd));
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
function onVisibilityChange() {
    if (typeof document !== "undefined" && document.hidden) {
        stopSpeaking();
        // F18 + N18: Stop active mic & invalidate pending auth race when app goes to background
        if (activeRecognition) {
            try {
                activeRecognition.stop();
            }
            catch { /* ignore */ }
            activeRecognition = null;
            isListening = false;
        }
    }
}
function handleHeaderAiClick() {
    const remoteKilled = getRemoteKillSwitchStatus().killed.includes("vyajMitraAi");
    if (remoteKilled) {
        syncHeaderAiButton(true);
        return;
    }
    if (isVyajMitraDisabled()) {
        setVyajMitraDisabled(false);
    }
    else if (!isMounted) {
        mountVyajMitraUi();
    }
    openDrawer();
}
function syncHeaderAiButton(attached) {
    if (typeof document === "undefined")
        return;
    const headerBtn = document.getElementById(HEADER_BTN_ID);
    if (!headerBtn)
        return;
    headerBtn.removeEventListener("click", openDrawer);
    headerBtn.removeEventListener("click", handleHeaderAiClick);
    if (!attached) {
        headerBtn.classList.remove("vm-header-off");
        return;
    }
    const disabled = isVyajMitraDisabled();
    headerBtn.classList.remove("hidden");
    headerBtn.textContent = disabled ? "🤖 AI (बंद)" : "🤖 AI";
    headerBtn.classList.toggle("vm-header-off", disabled);
    headerBtn.title = disabled
        ? "व्याज मित्र AI बंद आहे — पुन्हा सुरू करण्यासाठी टॅप करा"
        : "व्याज मित्र AI सहाय्यक उघडा";
    headerBtn.setAttribute("aria-label", disabled ? "व्याज मित्र AI पुन्हा सुरू करा" : "व्याज मित्र AI उघडा");
    headerBtn.addEventListener("click", handleHeaderAiClick);
}
export function mountVyajMitraUi() {
    if (typeof document === "undefined")
        return;
    // X01: Always wire permanent header AI button so users can open OR re-enable AI in 1 tap
    syncHeaderAiButton(true);
    if (isMounted)
        return;
    if (isVyajMitraDisabled())
        return;
    sessionGeneration += 1;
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
    document.addEventListener("visibilitychange", onVisibilityChange);
    isMounted = true;
}
export function unmountVyajMitraUi() {
    if (typeof document === "undefined")
        return;
    sessionGeneration += 1;
    closeDrawer();
    syncHeaderAiButton(false);
    document.getElementById(LAUNCHER_ID)?.remove();
    document.getElementById(DRAWER_ID)?.remove();
    window.removeEventListener("keydown", onKeyDown);
    document.removeEventListener("visibilitychange", onVisibilityChange);
    stopSpeaking();
    convContext = {};
    chatEntries = [];
    activeSessionId = null;
    isMounted = false;
}
