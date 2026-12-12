import { auth } from "../../core/firebase.js";
import { getRemoteKillSwitchStatus, subscribeFeatureFlags } from "../../core/feature-flags.js";
import { getState, isDemoSandboxActive, subscribeStore } from "../../core/store.js";
import { formatPaiseInr, getIstTodayIso, projectInterestWaiver, toPaise } from "../../core/ledger-v16.js";
import { listReceipts } from "../../data/receipt-book.js";
import { getLastBackupMeta, getLastEncryptedExportMeta } from "../../data/backup-vault.js";
import { getPendingTxList } from "../../data/offline-queue.js";
import { journal, readHistory, saveHistory, exportAssistant, inspectAssistant, archiveLimit, reviewRemoval, } from "../../data/ai-journal.js";
import { preview } from "../../data/ai-plan.js";
import { canPost, confirmInterest, prepareInterest, liveRevision, reconcile, } from "../../data/ai-operations.js";
import { isPinEnabled, isUnlockedInSession, showPinOverlay } from "../security-pin.js";
import { planTaskDag, routeMarathiCommand, sanitizeAssistantInput } from "./intent.js";
import { getDailyVasuliBriefing, getOverdueBorrowersList, checkDuplicatePaymentsReadOnly, executeReadOnlyCommand, } from "./reports.js";
import { buildPrincipalOrRatePreview, buildCashbookVoicePreview, planReceiptAdjustment, buildAnnualClosingAndStatement, } from "./projections.js";
import { computeBusinessIntelligence, runDataQualityAndIntegrityAudit, buildMorningRecoveryPriorityList, } from "./insights.js";
import { LanguageHelp } from "./provider.js";
import { lookup, tools } from "./tools.js";
let cleanup;
let back;
export function closeAssistant() {
    return back?.() ?? false;
}
export function unmountAssistant() {
    cleanup?.();
    cleanup = undefined;
    back = undefined;
}
function el(tag, text = "", cls = "") {
    const node = document.createElement(tag);
    node.textContent = text;
    node.className = cls;
    return node;
}
function disabled() {
    try {
        const flags = getRemoteKillSwitchStatus().killed;
        return (flags.some((k) => ["vyajMitraAi", "aiNext", "vyaj_mitra_core"].includes(k)) ||
            ["1", "true"].includes(localStorage.getItem("vyaj_mitra_ai_disabled_v1") || "") ||
            localStorage.getItem("aiNext.disabled") === "1");
    }
    catch {
        return true;
    }
}
export function mountAssistant(uid, navigate) {
    unmountAssistant();
    const trigger = document.getElementById("assistantOpen");
    if (!trigger || !uid || auth.currentUser?.uid !== uid || getState().user?.uid !== uid)
        return;
    const listeners = new AbortController();
    const opt = { signal: listeners.signal };
    const provider = new LanguageHelp();
    let session = "", epoch = 0, mic;
    let turns = [];
    let previous;
    const panel = el("dialog", "", "ax");
    panel.setAttribute("aria-label", "व्याज मित्र AI X");
    const header = el("header"), status = el("small"), feed = el("section"), controls = el("nav");
    const form = el("form"), input = el("input"), lang = el("select");
    feed.id = "aiAnswers";
    feed.setAttribute("aria-live", "polite");
    input.placeholder = "उदा. रमेशचे कोणते महिने बाकी?";
    input.setAttribute("aria-label", "प्रश्न");
    input.maxLength = 480;
    input.autocomplete = "off";
    lang.setAttribute("aria-label", "आवाजाची भाषा");
    lang.add(new Option("मराठी", "mr-IN"));
    lang.add(new Option("English", "en-IN"));
    const allowed = () => !listeners.signal.aborted &&
        auth.currentUser?.uid === uid &&
        getState().user?.uid === uid &&
        !isDemoSandboxActive() &&
        !disabled() &&
        !document.hidden &&
        !getState().ui.hideAmounts &&
        (!isPinEnabled() || isUnlockedInSession());
    const live = () => panel.open && allowed();
    function stop() {
        epoch++;
        mic?.abort();
        mic = undefined;
        provider.cancel();
    }
    function reset() {
        stop();
        provider.clear();
        input.value = "";
        feed.replaceChildren();
        turns = [];
        previous = undefined;
        session = "";
        panel.close();
    }
    function close(pop = true) {
        if (!panel.open) {
            if (session)
                reset();
            return false;
        }
        reset();
        if (pop && history.state?.aiNext)
            history.back();
        return true;
    }
    back = () => close(false);
    function refresh() {
        trigger.hidden = disabled() || isDemoSandboxActive();
        if (!allowed())
            close();
        const ui = getState().ui;
        status.textContent =
            (navigator.onLine ? "स्थानिक प्रत" : "ऑफलाइन") +
                " · " +
                getIstTodayIso() +
                " · प्रलंबित " +
                ui.pendingOfflineCount;
    }
    const say = (text) => {
        feed.append(el("p", text));
        feed.scrollTop = feed.scrollHeight;
    };
    function button(parent, label, run, cls = "") {
        const btn = el("button", label, cls);
        btn.type = "button";
        btn.onclick = () => {
            if (!live())
                return;
            const generation = epoch;
            void Promise.resolve()
                .then(() => {
                if (live() && generation === epoch)
                    return run();
            })
                .catch(() => {
                if (live() && generation === epoch)
                    say("पडताळणी झाली नाही. तपशील तपासा. जमा पुन्हा करण्याआधी मूळ पावती तपासा.");
            });
        };
        parent.append(btn);
        return btn;
    }
    function next(label, screen, id) {
        button(feed, label, () => {
            close();
            if (allowed())
                navigate(screen, id);
        });
    }
    function begin() {
        stop();
        feed.replaceChildren();
        const key = epoch;
        return () => live() && key === epoch;
    }
    function cancel() {
        begin();
        input.value = "";
        previous = undefined;
        say("मसुदा रद्द केला.");
        input.focus();
    }
    const cancelButton = () => button(feed, "रद्द करा", cancel, "danger");
    function record(role, text) {
        turns.push({ role, text, ts: Date.now() });
        turns = turns.slice(-16);
    }
    async function doctor() {
        const current = begin(), s = getState();
        say("App Doctor · संपर्क किंवा तारीख तपासा " +
            runDataQualityAndIntegrityAudit(s.borrowers).length +
            " · " +
            s.ui.syncStatus +
            " · " +
            executeReadOnlyCommand(routeMarathiCommand("audit", s.borrowers), s, getIstTodayIso()).replyMr +
            "\n" +
            getDailyVasuliBriefing(s, getIstTodayIso(), listReceipts({ borrowers: s.borrowers })).summaryMr +
            "\nसंशयित दुहेरी नोंदी " +
            checkDuplicatePaymentsReadOnly(s.borrowers, s.activeYm).length);
        const date = (meta) => meta?.date || "उपलब्ध नाही";
        const backup = getLastBackupMeta(uid), exported = getLastEncryptedExportMeta(uid);
        say("PIN " +
            (isPinEnabled() ? "सुरू" : "बंद") +
            " · शेवटचा बॅकअप " +
            date(backup) +
            "\nकूटबद्ध निर्यात " +
            date(exported));
        next("आर्थिक तपासणी", "audit");
        next("Guardian", "guardian");
        next("बॅकअप", "backup");
        button(feed, "सर्व्हरवरील पावत्या तपासा", async () => {
            if (!navigator.onLine)
                return say("पावत्या तपासण्यासाठी इंटरनेट आवश्यक आहे.");
            const r = await reconcile(uid, current);
            if (current())
                say("पडताळलेल्या " +
                    r.verified +
                    " · जुन्या जुळलेल्या " +
                    r.legacyMatched +
                    " · तपासणे बाकी " +
                    r.unresolved +
                    " · विलग " +
                    r.quarantine);
        });
        const storage = await navigator.storage?.estimate?.().catch(() => undefined);
        if (!current())
            return;
        if (storage?.quota && storage.usage !== undefined)
            say("उपलब्ध जागेचा अंदाज " + Math.floor((storage.quota - storage.usage) / 1048576) + " MB");
        const queue = await getPendingTxList(uid, { strict: true }).catch(() => null);
        if (!current())
            return;
        if (queue?.length)
            say("ऑफलाइन नोंदी " +
                queue.length +
                " · सर्वात जुनी नोंद " +
                Math.max(0, Math.floor((Date.now() - queue[0].createdAt) / 60000)) +
                " मिनिटांपूर्वीची");
        if (!queue)
            say("ऑफलाइन रांग वाचता आली नाही. आधी ती तपासा.");
        const j = await journal(uid);
        if (current())
            say("स्थानिक व्यवहार " +
                j.rows.length +
                " · विलग " +
                j.quarantine +
                "\n" +
                j.rows
                    .filter((r) => r.status !== "committed")
                    .map((r) => r.idempotencyKey + " · " + r.status)
                    .join("\n"));
    }
    function historyPanel() {
        const current = begin();
        say("इतिहास या उपकरणावर कूटबद्ध राहील. प्रत्येक वेळी तोच १२+ अक्षरांचा परवलीचा शब्द वापरा. जुनी प्रत कायम राहील.");
        const pass = el("input");
        pass.type = "password";
        pass.autocomplete = "new-password";
        pass.placeholder = "परवलीचा शब्द";
        pass.setAttribute("aria-label", pass.placeholder);
        feed.append(pass);
        const read = () => {
            const key = pass.value;
            pass.value = "";
            return key;
        };
        button(feed, "इतिहास वाचा", async () => {
            const rows = await readHistory(uid, read(), current);
            if (current())
                for (const m of rows)
                    say((m.role === "user" ? "तुम्ही · " : "मित्र · ") + m.text);
        });
        for (const old of [false, true])
            button(feed, old ? "माझा जुना इतिहास आयात करा" : "हे संभाषण जतन करा", async () => {
                if (!old && !turns.length)
                    return say("संभाषण रिकामे आहे.");
                await saveHistory(uid, read(), current, old ? undefined : turns.slice());
                if (current())
                    say("कूटबद्ध प्रत जतन करून तपासली.");
            });
        say("या फाईलमध्ये जतन केलेल्या गप्पा व व्यवहारांचा तपासणी अहवाल असेल. वह्यांचा बॅकअप स्वतंत्र आहे.");
        button(feed, "कूटबद्ध प्रत डाउनलोड करा", async () => {
            try {
                const raw = await exportAssistant(uid, read(), current);
                if (!current())
                    return;
                const url = URL.createObjectURL(new Blob([raw], { type: "application/json" }));
                const link = el("a");
                link.href = url;
                link.download = "vyaj-chat-" + getIstTodayIso() + ".json";
                link.click();
                setTimeout(() => URL.revokeObjectURL(url), 30000);
                say("डाउनलोड सुरू केले. फाईल सुरक्षित ठेवा.");
            }
            catch {
                if (current())
                    say("प्रत तयार झाली नाही. सर्व गप्पांचा परवलीचा शब्द आणि जागा तपासा.");
            }
        });
        const file = el("input");
        file.type = "file";
        file.accept = ".json,application/json";
        file.setAttribute("aria-label", "गप्पांची कूटबद्ध प्रत निवडा");
        feed.append(file);
        button(feed, "फाईल तपासा", async () => {
            const selected = file.files?.[0];
            if (!selected || selected.size > archiveLimit)
                return say("१६ MB पर्यंतची गप्पांची फाईल निवडा.");
            try {
                const password = read();
                const staged = await inspectAssistant(uid, password, await selected.text(), current);
                if (!current())
                    return;
                feed.replaceChildren();
                say("नवीन प्रती " +
                    staged.count +
                    " · तपासणी अहवाल " +
                    staged.report.length +
                    " · विलग " +
                    staged.quarantine +
                    "\nव्यवहार पुन्हा नोंदवले जाणार नाहीत.");
                if (staged.report.length)
                    say(staged.report
                        .slice(0, 50)
                        .map((r) => r.idempotencyKey + " · " + r.status)
                        .join("\n"));
                if (staged.count)
                    button(feed, "फक्त गप्पा आयात करा", async () => {
                        if (!current())
                            return;
                        const restored = await staged.restore();
                        if (current()) {
                            begin();
                            say("आयात केलेल्या प्रती " + restored);
                        }
                    });
                button(feed, "परत", historyPanel);
            }
            catch {
                if (current())
                    say("फाईल, मालक किंवा परवलीचा शब्द जुळला नाही.");
            }
        });
        button(feed, "जतन केलेल्या गप्पा काढा", async () => {
            const staged = await reviewRemoval(uid, read(), current);
            if (!current())
                return;
            if (!staged.count)
                return say("जतन केलेल्या गप्पा नाहीत.");
            feed.replaceChildren();
            say("या उपकरणातील " +
                staged.count +
                " कूटबद्ध प्रती कायमच्या काढायच्या? मूळ जुना इतिहास व आर्थिक नोंदी तशाच राहतील.");
            button(feed, "हो, या प्रती काढा", async () => {
                await staged.remove();
                if (current()) {
                    begin();
                    say("निवडलेल्या प्रती काढल्या.");
                }
            }, "danger");
            button(feed, "रद्द करा", historyPanel);
        });
        feed.scrollTop = 0;
    }
    function help() {
        const current = begin();
        say("Gemini · ऐच्छिक. फक्त तयार इंग्रजी उदाहरण पाठवले जाईल. चॅट व खाते स्थानिक राहतात. तुमच्या कोट्यातून वापर होऊ शकतो.");
        const key = el("input");
        key.type = "password";
        key.autocomplete = "off";
        key.placeholder = "Gemini API key";
        key.setAttribute("aria-label", key.placeholder);
        const consent = el("input");
        consent.type = "checkbox";
        const label = el("label", "उदाहरण पाठवण्यास संमती ");
        label.append(consent);
        feed.append(key, label);
        button(feed, "की जतन / बदला", () => {
            const v = key.value;
            key.value = "";
            provider.save(v);
            say("की फक्त या सत्रासाठी जतन केली.");
        });
        button(feed, "की काढा", () => {
            provider.clear();
            key.value = "";
            say("की काढली.");
        });
        for (const topic of ["interest", "correction"])
            button(feed, topic === "interest" ? "चाचणी · व्याज आणि मुद्दल" : "माफी आणि दुरुस्ती", async () => {
                try {
                    const text = await provider.ask(topic, consent.checked, current);
                    if (current())
                        say("Gemini · माहितीपुरते\n" + text);
                }
                catch (e) {
                    if (current())
                        say("स्थानिक मदत सुरू आहे. " +
                            (e instanceof Error && ["Offline", "Quota", "Key", "Consent", "Schema"].includes(e.message)
                                ? e.message
                                : "Gemini अनुपलब्ध"));
                }
            });
        button(feed, "थांबवा", () => provider.cancel());
    }
    async function collect(c, current) {
        const b = getState().borrowers.find((row) => row.id === c.borrowerId);
        if (!b || !c.amountPaise)
            return;
        const amountPaise = String(c.amountPaise);
        say("प्राप्त रक्कम " +
            formatPaiseInr(c.amountPaise) +
            " · " +
            c.paymentDate +
            " · " +
            c.targetYm +
            "\nव्याज की मुद्दल? माध्यम निवडा. अजून नोंद झालेली नाही.");
        const modes = el("div", "", "ax-modes");
        feed.append(modes);
        for (const mode of ["Cash", "Bank", "UPI"]) {
            if (c.paymentMode && c.paymentMode !== mode)
                continue;
            button(modes, "व्याज · " + mode, async () => {
                if (!current())
                    return;
                modes.remove();
                if (!canPost() ||
                    !isPinEnabled() ||
                    c.paymentDate !== getIstTodayIso() ||
                    c.targetYm !== getIstTodayIso().slice(0, 7)) {
                    say("थेट AI जमा बंद आहे. नेहमीच्या स्क्रीनवर रक्कम व महिना तपासून नोंद करा.");
                    next("जमा स्क्रीन", "qpay");
                    return;
                }
                const revision = await liveRevision(uid);
                if (!current())
                    return;
                const plan = await preview(b, {
                    ownerId: uid,
                    sessionGeneration: session,
                    ledgerRevision: revision,
                    ledgerMonth: c.targetYm,
                    amountPaise,
                    paymentMode: mode,
                });
                if (!current())
                    return;
                const money = (n) => formatPaiseInr(BigInt(n));
                const before = plan.beforeSnapshot, after = plan.projectedAfterSnapshot;
                say(plan.accountName +
                    " · " +
                    plan.borrowerId +
                    "\n" +
                    plan.paymentDate +
                    " · " +
                    plan.paymentMode +
                    " · व्याज जमा " +
                    money(plan.cashInPaise) +
                    "\nमुद्दल " +
                    money(before.principal) +
                    " → " +
                    money(after.principal) +
                    "\nव्याज " +
                    money(before.interest) +
                    " → " +
                    money(after.interest) +
                    "\nजमा " +
                    money(before.paid) +
                    " → " +
                    money(after.paid) +
                    "\nदेय " +
                    money(before.due) +
                    " → " +
                    money(after.due));
                const owner = auth.currentUser;
                const google = owner.providerData.some((p) => p.providerId === "google.com");
                let grant;
                try {
                    grant = await prepareInterest(plan, current);
                    await new Promise((resolve) => setTimeout(resolve, Math.max(0, grant.reauthAfter - Date.now())));
                }
                catch {
                    if (current()) {
                        say("सर्व्हरवर मंजुरी मिळाली नाही. नोंद केलेली नाही.");
                        next("जमा स्क्रीन", "qpay");
                    }
                    return;
                }
                if (!current() || Date.now() >= plan.expiresAtMs)
                    return;
                say("ही नोंद मंजूर करण्यासाठी दोन मिनिटांत पुन्हा लॉगिन करून PIN तपासा.");
                const password = el("input");
                if (!google) {
                    password.type = "password";
                    password.autocomplete = "current-password";
                    password.placeholder = "खात्याचा पासवर्ड";
                    password.setAttribute("aria-label", password.placeholder);
                    feed.append(password);
                }
                const confirm = button(feed, google ? "Google आणि PIN वापरून मंजूर करा" : "लॉगिन आणि PIN वापरून मंजूर करा", async () => {
                    if (!current() || Date.now() >= plan.expiresAtMs || owner.uid !== uid) {
                        password.value = "";
                        return say("मंजुरीची वेळ संपली. नवीन मसुदा तयार करा.");
                    }
                    confirm.disabled = true;
                    const credential = google
                        ? null
                        : window.firebase.auth.EmailAuthProvider.credential(owner.email, password.value);
                    password.value = "";
                    password.remove();
                    try {
                        if (google)
                            await owner.reauthenticateWithPopup(new window.firebase.auth.GoogleAuthProvider());
                        else
                            await owner.reauthenticateWithCredential(credential);
                    }
                    catch {
                        if (current())
                            say("लॉगिन पडताळणी झाली नाही. नोंद केलेली नाही. नवीन मसुदा तयार करा.");
                        return;
                    }
                    if (!current())
                        return;
                    const id = await confirmInterest(plan, plan.planDigest, session, current, () => new Promise((resolve) => {
                        if (!isPinEnabled() || !current())
                            return resolve(false);
                        panel.close();
                        const timeout = setTimeout(() => resolve(false), 120000);
                        showPinOverlay({
                            mode: "confirm",
                            title: "व्याज जमा तपासा",
                            onVerified: () => {
                                clearTimeout(timeout);
                                if (allowed() && !panel.open && session === plan.sessionGeneration)
                                    panel.showModal();
                                if (current()) {
                                    // Approval is final. Closing the view cannot cancel a request in flight.
                                    feed.replaceChildren();
                                    say("नोंद तपासत आहोत. पुन्हा जमा करू नका. स्क्रीन बंद केल्यास पावती तपासा.");
                                }
                                resolve(current());
                            },
                        });
                    }), grant);
                    if (current()) {
                        begin();
                        say("जमा झाली · पावती " + id);
                    }
                }, "ax-primary");
                feed.scrollTop = feed.scrollHeight;
            });
        }
        next("मुद्दल / खाते", "account", b.id);
        cancelButton();
    }
    async function answer(text, selected) {
        const current = begin();
        const s = getState(), today = getIstTodayIso();
        if (!sanitizeAssistantInput(text).ok)
            return say("एक स्पष्ट प्रश्न किंवा व्यवहार द्या.");
        const prev = previous;
        previous = undefined;
        const valid = prev &&
            Date.now() < prev.expires &&
            s.borrowers.some((b) => b.id === prev.id && b.docVersion === prev.version);
        const ctx = {
            activeYm: s.activeYm,
            activeBorrowerId: valid ? prev.id : undefined,
            activeBorrowerName: valid ? prev.name : undefined,
        };
        const dag = planTaskDag(text, s.borrowers, ctx);
        if (dag.nodes.length > 1 &&
            !(dag.canExecute &&
                dag.nodes.length === 2 &&
                dag.nodes[0].intent === "OPEN_ACCOUNT" &&
                dag.nodes[1].isCollect &&
                dag.nodes[0].borrowerId === dag.nodes[1].borrowerId)) {
            say(dag.canExecute
                ? "प्रत्येक सूचना स्वतंत्रपणे तपासा. पहिल्या नोंदीची पावती तपासल्यावर पुढची सूचना द्या."
                : "एकावेळी एकच स्पष्ट सूचना द्या.");
            if (dag.canExecute)
                for (const n of dag.nodes)
                    say((n.candidateBorrowers[0]?.name || "") +
                        " · " +
                        n.intent +
                        (n.amountPaise ? " · " + formatPaiseInr(n.amountPaise) : ""));
            return;
        }
        const initial = routeMarathiCommand(text, s.borrowers, ctx);
        const choices = initial.candidateBorrowers;
        if (selected && !choices.some((b) => b.id === selected))
            return say("खाते पुन्हा निवडा.");
        if (!selected && (choices.length > 1 || (initial.write && !initial.exact && choices.length))) {
            say("खाते निवडा");
            for (const b of choices.slice(0, 20))
                button(feed, b.name + " · " + b.id, () => answer(text, b.id));
            return;
        }
        const c = selected
            ? routeMarathiCommand(text, choices.filter((b) => b.id === selected), ctx)
            : initial;
        if (!c.ok)
            return say(c.validationErrors.join(" "));
        record("user", text);
        if (c.intent === "AUDIT_CHECK")
            return doctor();
        if (c.intent === "BACKUP_STATUS") {
            say(s.ui.syncStatus);
            return next("बॅकअप व रिस्टोअर", "backup");
        }
        if (c.intent === "REPORT")
            return next("अहवाल", "analytics");
        if (c.intent === "CASHBOOK") {
            const draft = buildCashbookVoicePreview(text, c.paymentDate);
            if (draft.ok && draft.amountPaise)
                say("मसुदा · " +
                    (draft.entryType === "out" ? "खर्च" : "आवक") +
                    " " +
                    formatPaiseInr(draft.amountPaise) +
                    " · " +
                    c.paymentDate);
            return next("कॅशबुक", "cashbook");
        }
        if (c.intent === "DAILY_BRIEFING") {
            const totals = computeBusinessIntelligence(s.borrowers, s.activeYm, today);
            say(getDailyVasuliBriefing(s, today, listReceipts({ borrowers: s.borrowers })).summaryMr +
                "\n" +
                s.activeYm +
                " · मुद्दल " +
                formatPaiseInr(totals.totalPrincipalPaise) +
                " · भरलेले व्याज " +
                totals.collectionRatePercent +
                "%");
            button(feed, "आजचे प्राधान्य", () => {
                for (const row of buildMorningRecoveryPriorityList(s.borrowers, s.activeYm, today).slice(0, 10))
                    next((row.hasTodayPromise ? "वचन · " : "") + row.name + " · " + formatPaiseInr(row.due), "account", row.borrowerId);
            });
            return next("आजचा ताळमेळ", "dailyLedger");
        }
        if (c.intent === "OVERDUE_LIST") {
            const rows = getOverdueBorrowersList(s.borrowers, s.activeYm, c.minOverdueMonths);
            say("बाकी खाती " +
                rows.length +
                "\n" +
                rows
                    .slice(0, 20)
                    .map((r) => r.name + " · " + r.pendingMonthsCount + " महिने")
                    .join("\n"));
            return next("वसुली यादी", "recovery");
        }
        const b = s.borrowers.find((v) => v.id === c.borrowerId && !v.isDeleted);
        if (!b?.id || !b.name)
            return;
        previous = { id: b.id, name: b.name, version: b.docVersion, expires: Date.now() + 60000 };
        const reply = executeReadOnlyCommand(c, s, today);
        say(reply.replyMr);
        record("assistant", reply.replyMr);
        if (c.isCollect)
            return collect(c, current);
        if (c.intent === "WAIVER" && c.amountPaise) {
            const projection = projectInterestWaiver(b, c.targetYm, c.amountPaise, crypto.randomUUID(), "preview", new Date().toISOString());
            say("व्याज माफी · रोख जमा नाही · माफीनंतर देय " + formatPaiseInr(projection.after.totalPayablePaise));
        }
        else if (["DECREASE_PAYMENT", "INCREASE_PAYMENT", "REVERSE_PAYMENT"].includes(c.intent)) {
            say("मूळ पावती निवडा · दुरुस्तीचा मसुदा");
            const rows = listReceipts({ borrowers: [b] }).filter((r) => r.ym === c.targetYm && r.canCorrect);
            for (const r of rows)
                button(feed, r.id + " · " + formatPaiseInr(toPaise(r.currentAmount)), () => {
                    const old = toPaise(r.currentAmount);
                    const adjustment = planReceiptAdjustment(b, c.targetYm, c.intent === "REVERSE_PAYMENT"
                        ? "payment_reversal"
                        : c.intent === "DECREASE_PAYMENT"
                            ? "decrease_payment"
                            : "increase_payment", c.amountPaise ?? null, r.id);
                    const balance = adjustment.newPaise;
                    if (balance === undefined)
                        return say("मूळ रक्कम आणि आधीच्या दुरुस्त्या तपासा.");
                    say(r.id + " · " + formatPaiseInr(old) + " → " + formatPaiseInr(balance));
                    next("पावती पुस्तिका", "dailyLedger");
                });
            if (!rows.length)
                say("पात्र पावती नाही.");
        }
        else if (["PRINCIPAL_RECEIPT", "REDUCE_PRINCIPAL", "ADD_PRINCIPAL"].includes(c.intent)) {
            const increase = c.intent === "ADD_PRINCIPAL";
            const estimate = buildPrincipalOrRatePreview({
                borrower: b,
                capabilityCode: increase ? "C15" : "C14",
                amountPaise: c.amountPaise,
                effectiveDate: c.paymentDate,
                activeYm: s.activeYm,
            });
            say("मसुदा · " +
                (increase ? "मुद्दल वाढ" : "मुद्दल परतफेड") +
                " " +
                formatPaiseInr(c.amountPaise) +
                "\n" +
                (estimate.ok
                    ? "बदलानंतरचे मुद्दल " +
                        formatPaiseInr(estimate.newPrincipalPaise) +
                        " · पूर्ण महिन्याचे अंदाजे व्याज " +
                        formatPaiseInr(estimate.newMonthlyInterestPaise)
                    : "खात्यातील अटी तपासा."));
        }
        else if (c.intent === "ADD_UDHARI_OR_LOAN")
            next("उधारी", "udhaari");
        else if (c.intent === "TRANSFER_PAYMENT")
            next("पावती पुस्तिका", "dailyLedger");
        else if (c.write)
            say("फक्त मसुदा · " +
                c.intent +
                " · " +
                (c.amountPaise ? formatPaiseInr(c.amountPaise) : "") +
                "\nखात्यातून नोंद तपासा.");
        if (reply.communicationPreview?.uri) {
            const link = el("a", c.intent === "CALL_BORROWER" ? "कॉल करा" : "संदेश उघडा");
            link.href = reply.communicationPreview.uri;
            link.rel = "noreferrer";
            if (c.intent !== "CALL_BORROWER")
                say(reply.communicationPreview.messageTextMr || "");
            feed.append(link);
        }
        next("खाते उघडा", "account", b.id);
        if (c.write)
            cancelButton();
        else
            button(feed, "वार्षिक विवरण", () => {
                const annual = buildAnnualClosingAndStatement(b, Number(c.targetYm.slice(0, 4)), c.targetYm);
                say("वर्षाची व्याज वसुली " + formatPaiseInr(annual.totalInterestCollectedPaise));
                const link = el("a", "CSV डाउनलोड");
                link.download = "interest-" + c.targetYm + ".csv";
                link.href = "data:text/csv;charset=utf-8," + encodeURIComponent(annual.csvContent);
                feed.append(link);
            });
    }
    header.append(el("strong", "व्याज मित्र AI X"), lang);
    button(header, "बंद करा", () => close());
    button(controls, "आज", () => answer("आजची स्थिती सांग"));
    button(controls, "बाकी", () => answer("वसुली यादी"));
    button(controls, "Doctor", doctor);
    button(controls, "साधने", () => {
        begin();
        say("नेहमीच्या स्क्रीनवर जा · येथे नोंद होत नाही.");
        next("उधारी", "udhaari");
        next("पावती स्कॅन · OCR", "ocr");
        next("नवीन खाते", "new");
        for (const tool of tools)
            if (lookup(tool.name, auth.currentUser?.uid, uid))
                next(tool.label, tool.screen, previous?.id);
    });
    button(controls, "इतिहास", historyPanel);
    button(controls, "Gemini", help);
    button(controls, "आवाज", () => {
        const current = begin(), Rec = window.SpeechRecognition || window.webkitSpeechRecognition;
        if (!Rec)
            return say("स्थानिक आवाज सुविधा उपलब्ध नाही.");
        const rec = new Rec();
        if (!("processLocally" in rec))
            return say("स्थानिक आवाज सुविधा उपलब्ध नाही. प्रश्न लिहा.");
        rec.processLocally = true;
        rec.lang = lang.value;
        rec.continuous = false;
        rec.onresult = (e) => {
            if (current()) {
                input.value = e.results[0][0].transcript.slice(0, 480);
                input.focus();
            }
        };
        rec.onerror = () => {
            if (current())
                say("आवाज समजला नाही. प्रश्न लिहा.");
        };
        mic = rec;
        rec.start();
        say("बोला. पाठवण्यापूर्वी मजकूर तपासा.");
        cancelButton();
    });
    form.append(input, el("button", "पाठवा", "ax-primary"));
    form.onsubmit = (e) => {
        e.preventDefault();
        if (!live())
            return;
        const text = input.value;
        input.value = "";
        void answer(text).catch(() => {
            if (live())
                say("माहिती तपासा. नोंद केलेली नाही.");
        });
    };
    input.oninput = () => {
        stop();
        feed.replaceChildren();
    };
    panel.append(header, status, controls, feed, form);
    document.body.append(panel);
    panel.oncancel = (e) => {
        e.preventDefault();
        close();
    };
    trigger.addEventListener("click", () => {
        if (!allowed() || panel.open)
            return;
        reset();
        session = crypto.randomUUID();
        refresh();
        panel.showModal();
        try {
            history.pushState({ aiNext: true }, "");
        }
        catch {
            /* Back still closes the native dialog. */
        }
        say("खात्याचा तपशील, थकबाकी किंवा जमा मसुदा तपासा.\nउदा. रमेशचे कोणते महिने बाकी?\n\nस्थानिक लेजर · क्लाउड बंद");
        input.focus();
    }, opt);
    document.addEventListener("visibilitychange", () => {
        if (document.hidden) {
            if (!close())
                reset();
        }
        else
            refresh();
    }, opt);
    window.addEventListener("pagehide", reset, opt);
    window.addEventListener("online", refresh, opt);
    window.addEventListener("offline", refresh, opt);
    window.addEventListener("storage", refresh, opt);
    const observer = new MutationObserver(() => {
        if (!allowed() && session)
            reset();
    });
    observer.observe(document.body, { childList: true });
    const unsub = subscribeStore(refresh), unflag = subscribeFeatureFlags(refresh);
    cleanup = () => {
        listeners.abort();
        observer.disconnect();
        unsub();
        unflag();
        reset();
        panel.remove();
        trigger.hidden = true;
    };
    refresh();
}
