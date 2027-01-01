import { auth, initOfflinePersistence } from "./core/firebase.js";
import { getState, setState, updateUi, updateFilters, subscribeStore, resetStoreForUser, prepareMonthLedgers, getUnifiedMonthReport, financialFeedsConfirmed, isDemoSandboxActive } from "./core/store.js";
import { subscribeFeatureFlags, isFeatureEnabled, reloadFeatureFlagsForUser, getOperatingMode, setOperatingMode } from "./core/feature-flags.js";
import { fmtYmMr, formatRupeesInr, prevYm, getIstCurrentYm, getIstTodayIso } from "./core/ledger-v16.js";
import { startBorrowersSync, stopBorrowersSync, collectMonthlyPayment } from "./data/borrowers-repo.js";
import { startUdhaariSync, stopUdhaariSync } from "./data/udhaari-repo.js";
import { stopCashbookSync, accountDefaults, pullUserMetaAndCashbook, maybeAutoPostCashbook } from "./data/cashbook-repo.js";
import { initOfflineQueueWatcher, refreshPendingCount, syncPendingQueue } from "./data/offline-queue.js";
import { registerActiveSession, watchDeviceSessionRevocation, stopLeaseHeartbeat } from "./data/owner-lease.js";
import { initErrorMonitor, captureAppError, showCrashRecoveryBanner, recordTiming } from "./guardian/error-monitor.js";
import { runWithErrorBoundary, runSystemSelfHealPass } from "./guardian/self-healer.js";
import { initWasmEngine, isWasmEngineReady, warmupLedgerWorker } from "./core/wasm-engine.js";
const openFinancialAuditModal = (...a) => runLazy("audit", "आर्थिक पडताळणी", () => import("./guardian/financial-audit.js"), m => m.openFinancialAuditModal(...a));
import { esc, showToast, openModal, closeModal, closeAllModals, hasOpenModal, closeTopModal } from "./ui/dom-utils.js";
import { svgIcon } from "./ui/icons.js";
import { clearDashboardView, renderDashboard } from "./features/dashboard.js";
import { clearBorrowerView, renderBorrowersSection, jumpToBorrowerCard, closeExpandedBorrowerCard, openAddBorrowerModal, openDrillListModal } from "./features/borrowers.js";
const loadedLazyModules = new Set();
function runLazy(key, label, loader, run) {
    const started = performance.now();
    const owner = getState().user;
    let t = null;
    if (!loadedLazyModules.has(key))
        t = setTimeout(() => showToast(`⚡ ${label} उघडत आहे...`, "info", 1200), 90);
    void loader().then((m) => {
        loadedLazyModules.add(key);
        if (t)
            clearTimeout(t);
        if (getState().user !== owner)
            return;
        return run(m);
    }).then(() => recordTiming(label, started)).catch((err) => {
        if (t)
            clearTimeout(t);
        captureAppError("LAZY_MODULE", err);
        showToast(`${label} लोड करताना अडचण आली — पुन्हा प्रयत्न करा.`, "err");
    });
}
const openUdhaariModal = (...a) => runLazy("udhaari", "उधारी", () => import("./features/udhaari.js"), m => m.openUdhaariModal(...a));
const openMonthActivityModal = (...a) => runLazy("monthActivity", "महिना नोंदी", () => import("./features/month-activity.js"), m => m.openMonthActivityModal(...a));
const generateMasterMonthlyPdf = (...a) => runLazy("pdfReports", "PDF अहवाल", () => import("./features/pdf-reports.js"), m => m.generateMasterMonthlyPdf(...a));
const exportMonthlyExcelCsv = (...a) => runLazy("pdfReports", "Excel / CSV", () => import("./features/pdf-reports.js"), m => m.exportMonthlyExcelCsv(...a));
const openInterestPreviewModal = (...a) => runLazy("tools", "व्याज अंदाज", () => import("./features/tools-suite.js"), m => m.openInterestPreviewModal(...a));
const openEmiModal = (...a) => runLazy("tools", "EMI कॅल्क्युलेटर", () => import("./features/tools-suite.js"), m => m.openEmiModal(...a));
const openCashbookModal = (...a) => runLazy("tools", "कॅशबुक", () => import("./features/tools-suite.js"), m => m.openCashbookModal(...a));
const openProInsightsHubModal = () => runLazy("tools", "वसुली कॅलेंडर", () => import("./features/tools-suite.js"), m => m.openProInsightsHubModal());
const openDailyClosingSummaryModal = () => runLazy("tools", "दिवसअखेर सारांश", () => import("./features/tools-suite.js"), m => m.openDailyClosingSummaryModal());
const openOfflineQueueModal = () => runLazy("tools", "Offline Queue", () => import("./features/tools-suite.js"), m => m.openOfflineQueueModal());
const openSystemGuardianModal = (onJump, ...a) => runLazy("tools", "System Guardian", () => import("./features/tools-suite.js"), m => m.openSystemGuardianModal(onJump, ...a));
const openAnalyticsProModal = (...a) => runLazy("analytics", "Analytics", () => import("./features/analytics-pro.js"), m => m.openAnalyticsProModal(...a));
const openUniversalSearchModal = (...a) => runLazy("analytics", "ग्लोबल शोध", () => import("./features/analytics-pro.js"), m => m.openUniversalSearchModal(...a));
import { openCustomDashboardModal, openBusinessHealthModal, buildSmartNotifications, openSmartNotificationCenterModal, openMarathiVoiceModal } from "./features/smart-suite.js";
const openOcrScannerModal = (...a) => runLazy("ocr", "OCR स्कॅनर", () => import("./features/ocr-scanner.js"), m => m.openOcrScannerModal(...a));
import { isPinEnabled, isUnlockedInSession, showPinOverlay, dismissPinOverlay, initSecurityWatcher, resetAutoLockTimer, secureSignOut, openProfileModal, openSettingsModal, openBackupVaultModal, openWeeklyEncryptedBackupPrompt, openRecycleAndAuditModal } from "./features/security-pin.js";
const openRemindersModal = (...a) => runLazy("reminders", "रिमाइंडर", () => import("./features/reminders-fcm.js"), m => m.openRemindersModal(...a));
let _stopAutoPushRef = null;
const initAutoPushScheduler = (getUid) => {
    void import("./features/reminders-fcm.js").then((m) => {
        _stopAutoPushRef = m.stopAutoPushScheduler;
        m.initAutoPushScheduler(getUid);
    }).catch(() => { });
};
const stopAutoPushScheduler = () => { _stopAutoPushRef?.(); };
let _idlePrefetchDone = false;
function scheduleIdleChunkPrefetch() {
    if (_idlePrefetchDone || typeof window === "undefined")
        return;
    _idlePrefetchDone = true;
    const conn = navigator?.connection;
    if (conn?.saveData || conn?.effectiveType === "slow-2g" || conn?.effectiveType === "2g")
        return;
    const run = () => {
        const chunks = [
            () => import("./features/borrowers-modals.js"),
            () => import("./features/udhaari.js"),
            () => import("./features/tools-suite.js"),
            () => import("./features/pdf-reports.js")
        ];
        chunks.forEach((load, i) => { setTimeout(() => { void load().catch(() => { }); }, i * 250); });
    };
    if (typeof window.requestIdleCallback === "function") {
        window.requestIdleCallback(run, { timeout: 4000 });
    }
    else {
        setTimeout(run, 3200);
    }
}
const openRecoveryQueueModal = (...a) => runLazy("recovery", "वसुली रांग", () => import("./features/recovery-queue.js"), m => m.openRecoveryQueueModal(...a));
const openStatementParserModal = (...a) => runLazy("smsparse", "SMS पार्सर", () => import("./features/statement-parser.js"), m => m.openStatementParserModal(...a));
const openDailyLedger = (...a) => runLazy("ledgerControls", "रोजचा ताळमेळ", () => import("./features/ledger-controls.js"), m => m.openDailyLedger(...a));
const openMonthStatement = (...a) => runLazy("ledgerControls", "महिना स्टेटमेंट", () => import("./features/ledger-controls.js"), m => m.openMonthStatement(...a));
const openRestoreTrial = (...a) => runLazy("ledgerControls", "सराव पुनर्प्राप्ती", () => import("./features/ledger-controls.js"), m => m.openRestoreTrial(...a));
let wasLoggedOut = false;
let quickCollectMode = "Cash";
let quickCollectSearch = "";
let maintenanceTimer = null;
let stopSessionRevocationWatch = null;
if (typeof window !== "undefined") {
    window.__vyajSafeReloadOnce = function () {
        try {
            const k = "vyaj_safe_reload_ts_v6_3";
            const last = Number(sessionStorage.getItem(k) || 0);
            if (Date.now() - last < 60000)
                return false;
            sessionStorage.setItem(k, String(Date.now()));
        }
        catch { }
        window.location.reload();
        return true;
    };
}
let maintenanceDoneUid = "";
let maintenanceInProgress = false;
let maintenanceNext = 0;
let lastNotifBorrowersRef = null;
let lastNotifUdhaariRef = null;
let lastNotifKey = "";
let cachedBellBadgeCount = 0;
initErrorMonitor();
const VYAJ_ENTERPRISE_THEMES = ["midnight", "royal-gold", "pro-light", "emerald"];
const VYAJ_THEME_LABELS = {
    midnight: "Midnight Enterprise",
    "royal-gold": "Royal Black & Gold",
    "pro-light": "Professional Light",
    emerald: "Emerald Business"
};
function applyEnterpriseTheme(themeId) {
    const clean = VYAJ_ENTERPRISE_THEMES.includes(themeId) ? themeId : "midnight";
    document.body.classList.remove("light-mode", "theme-midnight", "theme-royal-gold", "theme-pro-light", "theme-emerald");
    document.body.classList.add("theme-" + clean);
    if (clean === "pro-light")
        document.body.classList.add("light-mode");
    try {
        localStorage.setItem("vyaj_theme_ent", clean);
        localStorage.setItem("vyaj_theme", clean === "pro-light" ? "light" : "dark");
    }
    catch { }
    return clean;
}
function cycleEnterpriseTheme() {
    let cur = "midnight";
    try {
        cur = localStorage.getItem("vyaj_theme_ent") || (localStorage.getItem("vyaj_theme") === "light" ? "pro-light" : "midnight");
    }
    catch { }
    const idx = VYAJ_ENTERPRISE_THEMES.indexOf(cur);
    const next = VYAJ_ENTERPRISE_THEMES[(idx + 1) % VYAJ_ENTERPRISE_THEMES.length];
    applyEnterpriseTheme(next);
    showToast("Theme: " + VYAJ_THEME_LABELS[next], "ok", 1800);
}
function applySavedTheme() {
    let savedEnt = null;
    let theme = "dark";
    try {
        savedEnt = localStorage.getItem("vyaj_theme_ent");
        theme = localStorage.getItem("vyaj_theme") || "dark";
    }
    catch { }
    if (savedEnt && VYAJ_ENTERPRISE_THEMES.includes(savedEnt)) {
        applyEnterpriseTheme(savedEnt);
        return;
    }
    applyEnterpriseTheme(theme === "light" ? "pro-light" : "midnight");
}
function hideSplashScreen() {
    document.getElementById("safeBootRecoveryBanner")?.remove();
    const sp = document.getElementById("splashScreen");
    if (sp)
        sp.classList.add("splash-hide");
}
function scheduleBackgroundMaintenance() {
    const st = getState();
    if (isDemoSandboxActive())
        return;
    if (!navigator.onLine || (isPinEnabled() && !isUnlockedInSession()) || !st.user || maintenanceDoneUid === st.user.uid)
        return;
    if (maintenanceInProgress || !financialFeedsConfirmed())
        return;
    if (!st.borrowers.length && !st.udhaari.length && !st.cashbook.length)
        return;
    if (maintenanceTimer)
        return;
    const owner = st.user.uid;
    maintenanceTimer = setTimeout(() => {
        maintenanceTimer = null;
        const runIdleMaint = async () => {
            if (typeof document !== "undefined" && document.hidden)
                return;
            if (maintenanceInProgress)
                return;
            maintenanceInProgress = true;
            try {
                const cur = getState();
                if (!navigator.onLine || (isPinEnabled() && !isUnlockedInSession()) || !cur.user || cur.user.uid !== owner || !financialFeedsConfirmed() || isDemoSandboxActive())
                    return;
                maintenanceDoneUid = cur.user.uid;
                maintenanceNext = Date.now() + 5 * 60000;
                if (cur.borrowers.length) {
                    const { runAutoMigrationIfNeeded } = await import("./data/migration-engine.js");
                    const mig = await runAutoMigrationIfNeeded(cur.user.uid, cur.borrowers, cur.user.email);
                    if (mig.ran && mig.migratedCount > 0) {
                        showToast(`${mig.migratedCount} खाती नवीन सुरक्षित स्वरूपात अपग्रेड झाली.`, "ok", 2800);
                    }
                }
                if (getState().user?.uid !== owner || isDemoSandboxActive())
                    return;
                const { maybeRunDailyAutoBackup } = await import("./data/backup-vault.js");
                let image;
                const bk = await maybeRunDailyAutoBackup(cur.user.uid, value => { image = value; });
                if (getState().user !== cur.user || isDemoSandboxActive() || (isPinEnabled() && !isUnlockedInSession()))
                    return;
                if (bk.ran && bk.ok) {
                    showToast(bk.message || "ऑटो बॅकअप पूर्ण!", "ok", 2600);
                    renderAll(false);
                }
                const { weeklyDriveBackup } = await import("./data/gdrive-backup.js");
                await weeklyDriveBackup(owner, undefined, image).then(status => {
                    if (status === "connect" && getState().user?.uid === owner)
                        showToast("साप्ताहिक बॅकअपसाठी Direct Drive पुन्हा जोडा.", "info");
                }).catch(() => showToast("Drive प्रत तपासा. Backup Vault उघडा.", "err"));
            }
            catch (err) {
                captureAppError("BG_MAINTENANCE", err);
            }
            finally {
                maintenanceInProgress = false;
            }
        };
        if (window.requestIdleCallback)
            window.requestIdleCallback(() => { void runIdleMaint(); }, { timeout: 8000 });
        else
            void runIdleMaint();
    }, 12000);
}
async function runFeatureGuarded(sectionId, fn) {
    const res = await runWithErrorBoundary(`feature_${sectionId}`, () => fn(), { autoRetryOnce: false });
    if (!res.ok) {
        showToast(`⚠️ "${sectionId}" उघडताना तांत्रिक अडचण आली. अ‍ॅप सुरक्षित सुरू आहे.`, "err", 3200);
    }
}
const analyticsCallbacks = {
    onJumpBorrower: (bId) => jumpToBorrowerCard(document.getElementById("borrowersRoot"), bId),
    onOpenUdhaari: () => openUdhaariModal("pending"),
    onOpenCashbook: () => openCashbookModal(),
    onOpenRecycle: () => openRecycleAndAuditModal("recycle")
};
const appActions = {
    onOpenMonthsPicker: () => openMonthsPickerModal(),
    onOpenHealth: () => openBusinessHealthModal(appActions),
    onOpenCustomDash: () => openCustomDashboardModal(() => renderAll(true)),
    onOpenVoice: () => openMarathiVoiceModal(appActions),
    onOpenOcr: () => openOcrScannerModal(appActions),
    onOpenAudit: () => openFinancialAuditModal(analyticsCallbacks),
    onOpenSystemInfo: () => openSystemGuardianModal((bId) => jumpToBorrowerCard(document.getElementById("borrowersRoot"), bId), "sysinfo"),
    onOpenPushReminders: () => openRemindersModal(),
    onOpenRecoveryQueue: () => openRecoveryQueueModal(appActions),
    onOpenStatementParser: () => openStatementParserModal(appActions),
    onOpenRecycle: () => openRecycleAndAuditModal("recycle"),
    onOpenNotices: () => runLazy("notices", "नोटीस", () => import("./features/notices.js"), m => m.openNotices()),
    onOpenPdf: () => generateMasterMonthlyPdf(),
    onExportExcel: () => exportMonthlyExcelCsv(),
    onOpenMonthActivity: () => openMonthActivityModal(),
    onOpenInterestPreview: () => openInterestPreviewModal(),
    onOpenUdhaari: (tab = "pending") => openUdhaariModal(tab),
    onOpenCashbook: () => openCashbookModal(),
    onOpenEmi: () => openEmiModal(),
    onOpenAnalytics: (tab = "yearly") => openAnalyticsProModal(analyticsCallbacks, tab),
    onOpenUniversalSearch: () => openUniversalSearchModal(analyticsCallbacks),
    onOpenGuardian: () => openSystemGuardianModal((bId) => jumpToBorrowerCard(document.getElementById("borrowersRoot"), bId)),
    onOpenDrill: (type) => openDrillListModal(type, (bId) => jumpToBorrowerCard(document.getElementById("borrowersRoot"), bId)),
    onJumpBorrower: (bId) => jumpToBorrowerCard(document.getElementById("borrowersRoot"), bId),
    onOpenBackupSnapshots: () => openBackupVaultModal(() => { lastNotifKey = ""; renderAll(true); }),
    onOpenWeeklyBackup: (opts = {}) => openWeeklyEncryptedBackupPrompt({ ...opts, onComplete: () => { lastNotifKey = ""; renderAll(true); } }),
    onTriggerBackup: async () => {
        const st = getState();
        if (!st.user)
            return;
        showToast("बॅकअप घेत आहे...", "info", 1500);
        const started = performance.now();
        const { performLiveBackup } = await import("./data/backup-vault.js");
        const res = await performLiveBackup(st.user.uid, { reason: "manual", userEmail: st.user.email });
        recordTiming("Backup", started);
        if (getState().user !== st.user)
            return;
        showToast(res.message, res.ok ? "ok" : "err");
        lastNotifKey = "";
        updateHeaderStatus();
        renderDashboard(document.getElementById("dashboardRoot"), appActions, true);
    }
};
function updateHeaderStatus(includeBell = true) {
    const st = getState();
    const brandEl = document.getElementById("brandTitleText");
    const netEl = document.getElementById("netBadge");
    const syncEl = document.getElementById("syncBadge");
    const privEl = document.getElementById("headerPrivacyBtn");
    const dueBadge = document.getElementById("bellCountPill");
    if (brandEl)
        brandEl.textContent = String(st.profile?.bizName || "व्याज हिशोब वही").trim();
    if (netEl) {
        netEl.textContent = st.ui.isOnline ? "● Online" : "● Offline";
        netEl.className = `badge ${st.ui.isOnline ? "paid" : "pending"}`;
    }
    if (syncEl)
        syncEl.textContent = st.ui.syncError || (st.ui.pendingOfflineCount ? "Sync pending (" + st.ui.pendingOfflineCount + ")" : st.ui.syncStatus === "Synced" && !financialFeedsConfirmed() ? "Syncing..." : st.ui.syncStatus || "Syncing...");
    if (privEl) {
        const hide = Boolean(st.ui.hideAmounts);
        const nextState = hide ? "1" : "0";
        if (privEl.getAttribute("data-hide-state") !== nextState) {
            privEl.setAttribute("data-hide-state", nextState);
            privEl.innerHTML = hide ? svgIcon("eyeOff", 16) : svgIcon("eye", 16);
            privEl.title = hide ? "रकमा दाखवा (Privacy ON)" : "रकमा लपवा (Privacy Mode)";
            privEl.classList.toggle("is-active", hide);
        }
    }
    const modeBtn = document.getElementById("headerModeBtn");
    const modeTxt = document.getElementById("headerModeText");
    if (modeBtn && modeTxt) {
        const curMode = getOperatingMode();
        modeTxt.textContent = curMode === "enterprise360" ? "360" : curMode === "pro" ? "Pro" : "Simple";
        modeBtn.classList.toggle("ent360", curMode === "enterprise360");
        modeBtn.classList.toggle("pro-mode", curMode === "pro");
    }
    const voiceBtn = document.getElementById("headerVoiceBtn");
    if (voiceBtn)
        voiceBtn.classList.toggle("hidden", !isFeatureEnabled("voiceAndOcr"));
    if (includeBell && dueBadge) {
        const curNotifKey = `${st.activeYm}|${getIstTodayIso()}|${st.ui.pendingOfflineCount}|${st.ui.isOnline ? 1 : 0}`;
        if (lastNotifBorrowersRef !== st.borrowers || lastNotifUdhaariRef !== st.udhaari || lastNotifKey !== curNotifKey) {
            const report = getUnifiedMonthReport();
            cachedBellBadgeCount = buildSmartNotifications(st, report).totalBadge;
            lastNotifBorrowersRef = st.borrowers;
            lastNotifUdhaariRef = st.udhaari;
            lastNotifKey = curNotifKey;
        }
        dueBadge.textContent = String(cachedBellBadgeCount);
        dueBadge.className = `badge ${cachedBellBadgeCount > 0 ? "pending" : "paid"}`;
    }
}
const DRAWER_RECENT_KEY = "vyaj_drawer_recent_v1";
let drawerSearchQuery = "";
let drawerActiveIndex = 0;
function getDrawerRecentIds() {
    try {
        const uid = getState().user?.uid || "local";
        const raw = JSON.parse(localStorage.getItem(`${DRAWER_RECENT_KEY}:${uid}`) || "[]");
        return Array.isArray(raw) ? raw.filter((x) => typeof x === "string").slice(0, 5) : [];
    }
    catch {
        return [];
    }
}
function recordDrawerRecent(id) {
    if (!id || id === "logout" || id === "sandbox")
        return;
    try {
        const uid = getState().user?.uid || "local";
        const next = [id, ...getDrawerRecentIds().filter((x) => x !== id)].slice(0, 5);
        localStorage.setItem(`${DRAWER_RECENT_KEY}:${uid}`, JSON.stringify(next));
    }
    catch { }
}
function normalizeDrawerQuery(str) {
    return String(str || "")
        .toLowerCase()
        .replace(/dny/g, "gy")
        .replace(/aa/g, "a")
        .replace(/ee/g, "i")
        .replace(/oo/g, "u")
        .replace(/[\-_/,()]+/g, " ")
        .replace(/\s+/g, " ")
        .trim();
}
function buildDrawerFeatureItems(delCnt) {
    const allowUdhaari = isFeatureEnabled("udhaari");
    const allowVoiceOcr = isFeatureEnabled("voiceAndOcr");
    const allowAnalytics = isFeatureEnabled("analyticsCharts");
    const allowPreview = isFeatureEnabled("interestPreview");
    const allowMonthAct = isFeatureEnabled("monthActivity");
    const allowCashbook = isFeatureEnabled("cashbook");
    const allowEmi = isFeatureEnabled("emiCalculator");
    const allowAudit = isFeatureEnabled("financialAudit");
    const allowGuardian = isFeatureEnabled("systemGuardian");
    const allowSysInfo = isFeatureEnabled("systemInfo");
    const allowBanking = isFeatureEnabled("bankingV16Controls");
    const items = [
        { id: "profile", category: "system", label: "व्यवसाय प्रोफाईल व UPI", subtitle: "दुकान नाव, मालक नाव, WhatsApp व UPI ID", icon: "users", keywords: "profile business dukan malak owner upi whatsapp name", searchableOnly: true },
        { id: "new", category: "primary", label: "नवीन ग्राहक", subtitle: "नवीन व्याज खाते उघडा", icon: "plus", btnClass: "primary", keywords: "new borrower customer add grahak navin khate karj loan create" },
        { id: "qpay", category: "primary", label: "फास्ट वसुली", subtitle: "१-क्लिक झटपट व्याज जमा", icon: "zap", btnClass: "success", keywords: "fast vasuli quick collect pay jama payment recovery cash upi bank" }
    ];
    if (allowVoiceOcr) {
        items.push({ id: "voice", category: "primary", label: "Voice जमा", subtitle: "मराठी बोलून पेमेंट नोंद", icon: "mic", btnClass: "teal", keywords: "voice mic bolun marathi speech audio jama entry" }, { id: "ocr", category: "primary", label: "OCR स्कॅनर", subtitle: "पावती किंवा स्क्रीनशॉट स्कॅन करा", icon: "scan", btnClass: "primary", keywords: "ocr scan scanner photo receipt screenshot upi image camera" });
    }
    if (allowUdhaari) {
        items.push({ id: "udhaari", category: "primary", label: "उधारी", subtitle: "स्वतंत्र उधारी देणे-घेणे वही", icon: "handshake", btnClass: "purple", keywords: "udhaari udhari dene ghene baki personal hand loan credit" });
    }
    items.push({ id: "usearch", category: "primary", label: "ग्लोबल शोध", subtitle: "सर्व ग्राहक, मोबाईल व नोंदी शोधा", icon: "search", btnClass: "warn", keywords: "global universal search shodha find customer mobile name number" });
    items.push({ id: "health", category: "reports", label: "Business Health Score (0–100)", subtitle: "व्यवसाय आरोग्य व वसुली स्कोर", icon: "activity", btnClass: "success", keywords: "health score business vyavsay arogya performance rating 100" });
    if (allowAudit) {
        items.push({ id: "audit", category: "reports", label: "स्वतंत्र आर्थिक पडताळणी (Audit)", subtitle: "हिशोब चूक व ताळमेळ तपासणी", icon: "shieldCheck", btnClass: "teal", keywords: "audit padtalni verify check error reconciliation arthik hisob" });
    }
    if (allowAnalytics) {
        items.push({ id: "analytics", category: "reports", label: "वार्षिक Analytics व नफा चार्ट", subtitle: "महिनावार उत्पन्न व नफा आलेख", icon: "barChart", keywords: "analytics chart graph yearly varshik nafa profit report income" });
    }
    items.push({ id: "notifs", category: "reports", label: "Smart Notification Center", subtitle: "आजचे वायदे व महत्त्वाचे अलर्ट", icon: "bell", keywords: "notification alert bell vayde due reminder suchna center" }, { id: "customdash", category: "reports", label: "कस्टम डॅशबोर्ड लेआउट", subtitle: "डॅशबोर्ड कार्ड्स निवडा व क्रम बदला", icon: "sliders", keywords: "custom dashboard layout cards widget arrange hide show" });
    if (allowAnalytics) {
        items.push({ id: "risk", category: "reports", label: "Customer Risk Radar (परतफेड इतिहास)", subtitle: "थकीत व जोखमीचे ग्राहक ओळखा", icon: "target", keywords: "risk radar defaulter overdue customer history paratfed thakit" });
    }
    if (allowPreview) {
        items.push({ id: "preview", category: "reports", label: "व्याज अंदाज कॅल्क्युलेटर", subtitle: "तारीख व दरानुसार व्याज मोजा", icon: "calculator", keywords: "interest preview calculator vyaj andaj byaj rate estimate calc" });
    }
    if (allowMonthAct) {
        items.push({ id: "mact", category: "reports", label: "महिना नोंदी (नवीन / मुद्दल / व्याज)", subtitle: "महिन्यातील सर्व व्यवहार यादी", icon: "list", keywords: "month activity mahina nondi muddal vyaj transactions log list" });
    }
    items.push({ id: "pdf", category: "reports", label: "Master A4 Portrait PDF", subtitle: "प्रिंटसाठी संपूर्ण महिन्याचा A4 अहवाल", icon: "printer", keywords: "pdf print a4 master report statement download export" }, { id: "excel", category: "reports", label: "महिन्याची Excel / CSV", subtitle: "महिन्याचा डेटा CSV फाईलमध्ये", icon: "spreadsheet", keywords: "excel csv export sheet download mahina report" }, { id: "xlsx", category: "reports", label: "मल्टी-शीट Excel (.xlsx)", subtitle: "सर्व खात्यांची पूर्ण .xlsx वर्कबुक", icon: "spreadsheet", keywords: "xlsx multi sheet excel workbook export full backup" }, { id: "capital", category: "reports", label: "भांडवल व्यवस्थापन (Capital)", subtitle: "गुंतवणूक, काढलेली रक्कम व नफा", icon: "wallet", keywords: "capital bhandval equity investment draw profit wallet money" }, { id: "teamSecurity", category: "reports", label: "टीम, रोल्स, ब्रांच व एजंट GPS", subtitle: "स्टाफ हक्क, शाखा व फील्ड वसुली", icon: "users", keywords: "team staff role rbac branch agent gps approval maker checker eod" }, { id: "loanProducts", category: "reports", label: "EMI, सोने गहाण, पिग्मी व गट कर्ज", subtitle: "EMI, Gold LTV, Pigmy व Group लोन", icon: "crown", keywords: "loan product emi gold sone gahan collateral ltv pigmy daily weekly group gat karj" }, { id: "kycCrm", category: "reports", label: "KYC, जामीनदार व ग्राहक पोर्टल", subtitle: "PAN, KYC कागदपत्रे व जामीनदार", icon: "shieldCheck", keywords: "kyc crm pan id guarantor jamindar customer portal document" }, { id: "paymentsComms", category: "reports", label: "UPI/AutoPay, बँक CSV, WA/SMS व नोटीस", subtitle: "UPI QR लिंक, ऑटो-पे व कायदेशीर नोटीस", icon: "whatsapp", keywords: "upi qr autopay payment link webhook bank csv whatsapp sms notice legal" }, { id: "accountingNpa", category: "reports", label: "डबल-एंट्री GL, P&L, Tally, NPA व ITR", subtitle: "खातेवही, नफा-तोटा, Tally XML व आयकर", icon: "barChart", keywords: "accounting gl double entry pnl balance sheet tally xml npa dpd itr tax ca" }, { id: "cloudPlatform", category: "reports", label: "Firebase, Google Drive, Cloud व भाषा", subtitle: "क्लाउड सेटअप, Drive व अ‍ॅप भाषा", icon: "cloud", keywords: "cloud firebase google drive gcp language bhasha i18n marathi english hindi saas" }, { id: "bulkint", category: "reports", label: "मासिक व्याज आकारणी (Bulk)", subtitle: "अनेक खात्यांवर एकत्र व्याज प्रक्रिया", icon: "calculator", keywords: "bulk interest masik vyaj akarni batch compound process" }, { id: "smartnotes", category: "reports", label: "स्मार्ट नोंदी व करार", subtitle: "करार मसुदे, नोट्स व महत्त्वाच्या नोंदी", icon: "list", keywords: "smart notes agreement karar draft template memo" }, { id: "themeCycle", category: "reports", label: "थीम बदला (4 Enterprise Themes)", subtitle: "Midnight, Royal Gold, Light, Emerald", icon: "sliders", keywords: "theme dark light mode color midnight royal gold emerald appearance" }, { id: "sandbox", category: "reports", label: isDemoSandboxActive() ? "Demo Sandbox मधून बाहेर पडा" : "Demo Sandbox Mode", subtitle: "नमुना डेटावर सुरक्षित चाचणी मोड", icon: "zap", keywords: "demo sandbox test mode sample practice try", excludeRecent: true });
    if (allowCashbook) {
        items.push({ id: "cashbook", category: "reports", label: "रोजचा कॅशबुक", subtitle: "दैनिक आवक-जावक रोख नोंदवही", icon: "book", keywords: "cashbook rokad rokh daily cash in out expense income book" });
    }
    if (allowEmi) {
        items.push({ id: "emi", category: "reports", label: "EMI कॅल्क्युलेटर", subtitle: "मासिक हप्ता व व्याज तक्ता मोजा", icon: "calculator", keywords: "emi calculator hapta installment schedule reducing flat" });
    }
    items.push({ id: "reminders", category: "reports", label: "10/4/6 Push व WhatsApp रिमाइंडर", subtitle: "सकाळ १०, दुपार ४, संध्याकाळ ६ अलर्ट", icon: "bell", keywords: "reminder push fcm 10 4 6 whatsapp alert notification schedule" }, { id: "dailySummary", category: "reports", label: "आजचा WhatsApp दिवसअखेर सारांश", subtitle: "आजची रोख/UPI वसुली व वायदे १-क्लिक शेअर", icon: "whatsapp", btnClass: "success", keywords: "daily closing summary whatsapp report today collection cash upi" }, { id: "proInsights", category: "reports", label: "वसुली कॅलेंडर, जामीनदार व WA बॅच", subtitle: "१-३१ तारीख कॅलेंडर • जामीनदार जोखीम • स्मार्ट WA", icon: "calendar", btnClass: "primary", keywords: "calendar guarantor jamindar risk due date whatsapp batch 3 months overdue" }, { id: "recovery", category: "reports", label: "आजची WhatsApp वसुली रांग", subtitle: "थकीत ग्राहकांना झटपट WhatsApp मेसेज", icon: "whatsapp", keywords: "recovery queue whatsapp vasuli rang pending message follow up" });
    if (allowVoiceOcr) {
        items.push({ id: "smsparse", category: "reports", label: "बँक SMS / UPI ऑटो-पार्सर", subtitle: "बँक मेसेज पेस्ट करून जमा नोंदवा", icon: "scan", keywords: "bank sms parser upi utr message paste auto statement" });
    }
    if (allowGuardian) {
        items.push({ id: "guardian", category: "system", label: "System Guardian व Crash Monitor", subtitle: "स्वयं-दुरुस्ती, एरर लॉग व हेल्थ चेक", icon: "shield", btnClass: "warn", keywords: "system guardian crash monitor self heal error diagnostics repair" });
    }
    if (allowSysInfo) {
        items.push({ id: "sysinfo", category: "system", label: "System Information (तांत्रिक माहिती)", subtitle: "आवृत्ती, WASM, कॅश व डिव्हाइस माहिती", icon: "info", keywords: "system info technical version wasm cache storage status" });
    }
    if (allowBanking) {
        items.push({ id: "dailyLedger", category: "system", label: "रोजचा ताळमेळ व पावत्या", subtitle: "दिवसअखेर रोकड ताळमेळ व पावती दुरुस्ती", icon: "book", keywords: "daily ledger reconciliation talmel pavti receipt correction" }, { id: "statement", category: "system", label: "महिना बंद व स्टेटमेंट", subtitle: "महिना लॉक करा व बंद स्टेटमेंट पहा", icon: "calendar", keywords: "month close lock statement archive mahina band" });
    }
    items.push({ id: "trial", category: "system", label: "बॅकअपची सराव पुनर्प्राप्ती", subtitle: "मुख्य डेटा न बदलता बॅकअप चाचणी", icon: "shieldCheck", keywords: "restore trial test backup dry run verify recovery" }, { id: "offlineQueue", category: "system", label: "Offline Sync Queue व Retry", subtitle: "प्रलंबित ऑफलाइन नोंदी पहा व Sync करा", icon: "cloud", keywords: "offline queue sync pending retry failed tx" }, { id: "backup", category: "system", label: "Backup & Recovery Center (Vault)", subtitle: "क्लाउड, Drive व एन्क्रिप्टेड बॅकअप", icon: "cloud", keywords: "backup bakap restore recovery vault drive snapshot export import" }, { id: "settings", category: "system", label: "सेटिंग्ज, PIN / फिंगरप्रिंट व मोड", subtitle: "अ‍ॅप लॉक, ऑटो-लॉक, व्याज दर व फीचर्स", icon: "settings", keywords: "settings pin lock password fingerprint biometric security mode config" }, { id: "recycle", category: "system", label: `Recycle Bin (${delCnt}) व Audit Log`, subtitle: "डिलीट खाती परत आणा व बदल इतिहास पहा", icon: "trash", keywords: "recycle bin trash delete restore deleted audit log history" }, { id: "logout", category: "system", label: "सुरक्षित लॉगआउट (Sign Out)", subtitle: "सध्याच्या खात्यातून सुरक्षित बाहेर पडा", icon: "logout", btnClass: "danger", keywords: "logout sign out exit baher lock account", excludeRecent: true });
    return items;
}
function executeDrawerFeature(k) {
    recordDrawerRecent(k);
    closeSideDrawer();
    void runFeatureGuarded(k, () => {
        if (k === "profile")
            openProfileModal();
        else if (k === "new")
            openAddBorrowerModal();
        else if (k === "qpay")
            openQuickCollectModal();
        else if (k === "voice")
            appActions.onOpenVoice();
        else if (k === "ocr")
            appActions.onOpenOcr();
        else if (k === "udhaari")
            openUdhaariModal("pending");
        else if (k === "preview")
            openInterestPreviewModal();
        else if (k === "analytics")
            appActions.onOpenAnalytics("yearly");
        else if (k === "risk")
            appActions.onOpenAnalytics("risk");
        else if (k === "health")
            appActions.onOpenHealth();
        else if (k === "audit")
            appActions.onOpenAudit();
        else if (k === "notifs")
            openSmartNotificationCenterModal(appActions);
        else if (k === "customdash")
            appActions.onOpenCustomDash();
        else if (k === "usearch")
            appActions.onOpenUniversalSearch();
        else if (k === "mact")
            openMonthActivityModal();
        else if (k === "pdf")
            generateMasterMonthlyPdf();
        else if (k === "excel")
            exportMonthlyExcelCsv();
        else if (k === "xlsx")
            return import("./features/xlsx-exporter.js").then((m) => m.exportEnterpriseWorkbookXlsx());
        else if (k === "capital")
            return import("./features/capital-center.js").then((m) => m.openCapitalCenterModal());
        else if (k === "teamSecurity")
            return import("./features/team-security-center.js").then((m) => m.openTeamSecurityCenterModal("team"));
        else if (k === "loanProducts")
            return import("./features/loan-products-center.js").then((m) => m.openLoanProductsCenterModal("emi"));
        else if (k === "kycCrm")
            return import("./features/kyc-crm-center.js").then((m) => m.openKycCrmCenterModal("kyc"));
        else if (k === "paymentsComms")
            return import("./features/payments-comms-center.js").then((m) => m.openPaymentsCommsCenterModal("paylinks"));
        else if (k === "accountingNpa")
            return import("./features/accounting-npa-center.js").then((m) => m.openAccountingNpaCenterModal("gl"));
        else if (k === "cloudPlatform")
            return import("./features/cloud-platform-center.js").then((m) => m.openCloudPlatformCenterModal("cloud"));
        else if (k === "bulkint")
            return import("./features/bulk-interest.js").then((m) => m.openBulkInterestModal(appActions));
        else if (k === "smartnotes")
            return import("./features/smart-notes.js").then((m) => m.openSmartNotesModal(appActions));
        else if (k === "themeCycle")
            cycleEnterpriseTheme();
        else if (k === "sandbox")
            return import("./features/demo-sandbox.js").then((m) => (m.isDemoSandboxActive() ? m.exitDemoSandbox() : m.enterDemoSandbox()));
        else if (k === "cashbook")
            openCashbookModal();
        else if (k === "emi")
            openEmiModal();
        else if (k === "reminders")
            openRemindersModal();
        else if (k === "dailySummary")
            openDailyClosingSummaryModal();
        else if (k === "offlineQueue")
            openOfflineQueueModal();
        else if (k === "proInsights")
            openProInsightsHubModal();
        else if (k === "recovery")
            openRecoveryQueueModal(appActions);
        else if (k === "smsparse")
            openStatementParserModal(appActions);
        else if (k === "guardian")
            appActions.onOpenGuardian();
        else if (k === "sysinfo")
            appActions.onOpenSystemInfo();
        else if (k === "dailyLedger")
            openDailyLedger();
        else if (k === "statement")
            openMonthStatement();
        else if (k === "trial")
            openRestoreTrial();
        else if (k === "backup")
            openBackupVaultModal(() => { lastNotifKey = ""; renderAll(true); });
        else if (k === "settings")
            openSettingsModal();
        else if (k === "recycle")
            openRecycleAndAuditModal("recycle");
        else if (k === "logout")
            secureSignOut();
    });
}
function launchGlobalSearchWithQuery(query) {
    const clean = query.trim();
    closeSideDrawer();
    appActions.onOpenUniversalSearch();
    if (!clean)
        return;
    setTimeout(() => {
        const openBackdrop = document.querySelector(".modal-backdrop:not(.hidden)");
        const inp = openBackdrop?.querySelector('input[type="text"], input[type="search"], input:not([type])');
        if (inp) {
            inp.value = clean;
            inp.dispatchEvent(new Event("input", { bubbles: true }));
            inp.focus();
        }
    }, 60);
}
function scoreDrawerItem(item, tokens, recentSet) {
    if (!tokens.length)
        return 0;
    const labelRaw = item.label.toLowerCase();
    const labelNorm = normalizeDrawerQuery(item.label);
    const subNorm = normalizeDrawerQuery(item.subtitle);
    const kwNorm = normalizeDrawerQuery(item.keywords);
    const idNorm = item.id.toLowerCase();
    const full = `${labelRaw} ${labelNorm} ${subNorm} ${kwNorm} ${idNorm}`;
    const words = full.split(/\s+/).filter(Boolean);
    let score = 0;
    for (const tok of tokens) {
        if (!full.includes(tok))
            return 0;
        if (idNorm === tok || labelNorm.startsWith(tok) || labelRaw.startsWith(tok))
            score += 100;
        else if (words.some((w) => w.startsWith(tok)))
            score += 70;
        else if (labelRaw.includes(tok) || labelNorm.includes(tok))
            score += 55;
        else if (kwNorm.includes(tok))
            score += 45;
        else
            score += 30;
    }
    if (recentSet.has(item.id))
        score += 8;
    return score;
}
function highlightDrawerText(text, rawQuery) {
    const rawTokens = rawQuery.trim().split(/\s+/).filter((t) => t.length >= 2);
    if (!rawTokens.length)
        return esc(text);
    const lower = text.toLowerCase();
    let bestIdx = -1;
    let bestLen = 0;
    for (const tok of rawTokens) {
        const idx = lower.indexOf(tok.toLowerCase());
        if (idx !== -1 && (bestIdx === -1 || idx < bestIdx)) {
            bestIdx = idx;
            bestLen = tok.length;
        }
    }
    if (bestIdx === -1)
        return esc(text);
    return `${esc(text.slice(0, bestIdx))}<mark class="dr-hl">${esc(text.slice(bestIdx, bestIdx + bestLen))}</mark>${esc(text.slice(bestIdx + bestLen))}`;
}
function openSideDrawer(opts = {}) {
    const st = getState();
    const drawer = document.getElementById("sideDrawer");
    const backdrop = document.getElementById("drawerBackdrop");
    if (!drawer || !backdrop)
        return;
    const biz = String(st.profile?.bizName || "व्याज हिशोब वही").trim();
    const email = st.user?.email || "";
    const delCnt = (st.borrowers || []).filter((b) => b && b.isDeleted).length;
    const allItems = buildDrawerFeatureItems(delCnt);
    const recentIds = getDrawerRecentIds();
    const recentSet = new Set(recentIds);
    drawerSearchQuery = "";
    drawerActiveIndex = 0;
    drawer.innerHTML = `
    <div class="dr-sticky-head">
      <div class="dr-search-wrap">
        <span class="dr-search-ic" aria-hidden="true">${svgIcon("search", 15)}</span>
        <input type="search" id="drSearchInp" class="dr-search-inp" placeholder="फीचर शोधा... (PDF, वसुली, उधारी, PIN)" autocomplete="off" spellcheck="false" aria-label="मेनू फीचर शोधा" />
        <button type="button" id="drSearchClear" class="dr-search-clear hidden" aria-label="शोध साफ करा">✕</button>
      </div>
    </div>
    <div id="drBody"></div>
  `;
    const bodyEl = drawer.querySelector("#drBody");
    const searchInp = drawer.querySelector("#drSearchInp");
    const clearBtn = drawer.querySelector("#drSearchClear");
    let currentMatches = [];
    const renderDrawerBody = () => {
        if (!bodyEl)
            return;
        const rawQ = drawerSearchQuery.trim();
        const normTokens = normalizeDrawerQuery(rawQ).split(/\s+/).filter(Boolean);
        clearBtn?.classList.toggle("hidden", !rawQ);
        if (normTokens.length > 0) {
            const scored = allItems
                .map((item) => ({ item, score: scoreDrawerItem(item, normTokens, recentSet) }))
                .filter((x) => x.score > 0)
                .sort((a, b) => b.score - a.score);
            currentMatches = scored.map((x) => x.item);
            if (drawerActiveIndex >= currentMatches.length)
                drawerActiveIndex = 0;
            const catLabel = {
                primary: "मुख्य",
                reports: "अहवाल व साधने",
                system: "सुरक्षा व सिस्टम"
            };
            const resultsHtml = currentMatches.length
                ? `
          <div class="row-between" style="margin:2px 2px 6px;">
            <span class="muted" style="font-size:0.68rem; font-weight:800;">सापडलेले फीचर्स (${currentMatches.length})</span>
            <span class="muted" style="font-size:0.64rem;">Enter = लगेच उघडा</span>
          </div>
          <div class="dr-results-list">
            ${currentMatches.map((item, idx) => `
              <button type="button" class="dr-res-btn ${idx === drawerActiveIndex ? "is-focused" : ""}" data-dr="${esc(item.id)}" data-dr-idx="${idx}">
                <span class="dr-res-ic">${svgIcon(item.icon, 15)}</span>
                <span class="dr-res-text">
                  <span class="dr-res-title">${highlightDrawerText(item.label, rawQ)}</span>
                  <span class="dr-res-sub">${highlightDrawerText(item.subtitle, rawQ)}</span>
                </span>
                <span class="dr-res-cat">${esc(catLabel[item.category])}</span>
              </button>
            `).join("")}
          </div>
        `
                : `
          <div class="meta-box" style="text-align:center; padding:14px 10px; margin-bottom:8px;">
            <div style="font-weight:800; font-size:0.84rem; margin-bottom:4px;">"${esc(rawQ)}" नावाचे फीचर सापडले नाही</div>
            <div class="muted" style="font-size:0.7rem;">तुम्ही एखाद्या ग्राहकाचे किंवा उधारीचे नाव शोधत आहात का?</div>
          </div>
        `;
            bodyEl.innerHTML = `
        ${resultsHtml}
        <button type="button" class="warn sm btn-ic-left dr-fallback-btn" id="drGlobalFallbackBtn" style="width:100%; margin-top:8px;">
          ${svgIcon("search", 14)} ग्राहक / उधारी मध्ये "${esc(rawQ)}" शोधा
        </button>
      `;
            bodyEl.querySelector("#drGlobalFallbackBtn")?.addEventListener("click", () => launchGlobalSearchWithQuery(rawQ));
            return;
        }
        currentMatches = [];
        const recentItems = recentIds
            .map((id) => allItems.find((it) => it.id === id && !it.excludeRecent && !it.searchableOnly))
            .filter((it) => Boolean(it))
            .slice(0, 4);
        const DAILY_REPORT_IDS = new Set(["proInsights", "dailySummary", "cashbook", "mact", "recovery", "pdf", "excel", "xlsx", "preview", "emi", "notifs", "audit", "health"]);
        const DIAG_SYSTEM_IDS = new Set(["guardian", "sysinfo", "trial"]);
        const primaryItems = allItems.filter((it) => it.category === "primary" && !it.searchableOnly);
        const dailyReportItems = allItems.filter((it) => it.category === "reports" && !it.searchableOnly && DAILY_REPORT_IDS.has(it.id));
        const advReportItems = allItems.filter((it) => it.category === "reports" && !it.searchableOnly && !DAILY_REPORT_IDS.has(it.id));
        const coreSystemItems = allItems.filter((it) => it.category === "system" && !it.searchableOnly && !DIAG_SYSTEM_IDS.has(it.id));
        const diagSystemItems = allItems.filter((it) => it.category === "system" && !it.searchableOnly && DIAG_SYSTEM_IDS.has(it.id));
        const recentHtml = recentItems.length
            ? `
        <div class="muted" style="font-size:0.68rem; font-weight:800; margin:2px 2px 5px;">नुकतेच वापरलेले</div>
        <div class="dr-recent-chips">
          ${recentItems.map((it) => `<button type="button" class="dr-chip" data-dr="${esc(it.id)}">${svgIcon(it.icon, 12)} <span>${esc(it.label.split("(")[0].trim())}</span></button>`).join("")}
        </div>
      `
            : "";
        bodyEl.innerHTML = `
      ${recentHtml}
      <div class="meta-box row-between" style="margin-bottom:10px; cursor:pointer; gap:6px;" id="drProfTrigger" role="button" tabindex="0">
        <div style="min-width:0; flex:1;">
          <div style="font-weight:900; font-size:0.95rem; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${esc(biz)}</div>
          <div class="muted" style="font-size:0.7rem; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${esc(st.profile?.ownerName || email || "प्रोफाईल सेट करा")}</div>
        </div>
        <button type="button" class="sm success" id="drBizCardBtn" style="padding:5px 8px; flex:0 0 auto;">📲 कार्ड</button>
        <span class="badge">प्रोफाईल ${svgIcon("chevronRight", 11)}</span>
      </div>

      <div class="muted" style="font-size:0.68rem; font-weight:800; margin:8px 2px 5px;">मुख्य साधने</div>
      <div class="grid-2" style="gap:6px; margin-bottom:10px;">
        ${primaryItems.map((it) => `<button type="button" class="${it.btnClass ? esc(it.btnClass) + " " : ""}sm btn-ic-row" data-dr="${esc(it.id)}">${svgIcon(it.icon, 14)} ${esc(it.label)}</button>`).join("")}
      </div>

      <div class="muted" style="font-size:0.68rem; font-weight:800; margin:8px 2px 5px;">दैनंदिन अहवाल व साधने</div>
      <div style="display:flex; flex-direction:column; gap:5px; margin-bottom:8px;">
        ${dailyReportItems.map((it) => `<button type="button" class="${it.btnClass ? esc(it.btnClass) + " " : ""}sm btn-ic-left" data-dr="${esc(it.id)}">${svgIcon(it.icon, 14)} ${esc(it.label)}</button>`).join("")}
      </div>

      ${advReportItems.length ? `
      <details style="margin:6px 0 10px; border:1px solid var(--border); border-radius:10px; padding:6px 7px; background:var(--meta-bg);">
        <summary style="cursor:pointer; font-size:0.74rem; font-weight:800; color:var(--accent); list-style:none; display:flex; align-items:center; justify-content:space-between;">
          <span>प्रगत Enterprise साधने (${advReportItems.length})</span>
          <span class="muted" style="font-size:0.66rem;">उघडा ▾</span>
        </summary>
        <div style="display:flex; flex-direction:column; gap:5px; margin-top:7px;">
          ${advReportItems.map((it) => `<button type="button" class="${it.btnClass ? esc(it.btnClass) + " " : ""}sm btn-ic-left" data-dr="${esc(it.id)}">${svgIcon(it.icon, 14)} ${esc(it.label)}</button>`).join("")}
        </div>
      </details>` : ""}

      <div class="muted" style="font-size:0.68rem; font-weight:800; margin:8px 2px 5px;">सुरक्षा व बॅकअप</div>
      <div style="display:flex; flex-direction:column; gap:5px;">
        ${coreSystemItems.map((it) => `<button type="button" class="${it.btnClass ? esc(it.btnClass) + " " : ""}sm btn-ic-left"${it.id === "logout" ? ' style="margin-top:4px;"' : ""} data-dr="${esc(it.id)}">${svgIcon(it.icon, 14)} ${esc(it.label)}</button>`).join("")}
      </div>

      ${diagSystemItems.length ? `
      <details style="margin:8px 0 4px; border:1px solid var(--border); border-radius:10px; padding:6px 7px; background:var(--meta-bg);">
        <summary style="cursor:pointer; font-size:0.72rem; font-weight:800; color:var(--muted); list-style:none; display:flex; align-items:center; justify-content:space-between;">
          <span>तांत्रिक व चाचणी साधने (${diagSystemItems.length})</span>
          <span style="font-size:0.66rem;">उघडा ▾</span>
        </summary>
        <div style="display:flex; flex-direction:column; gap:5px; margin-top:7px;">
          ${diagSystemItems.map((it) => `<button type="button" class="${it.btnClass ? esc(it.btnClass) + " " : ""}sm btn-ic-left" data-dr="${esc(it.id)}">${svgIcon(it.icon, 14)} ${esc(it.label)}</button>`).join("")}
        </div>
      </details>` : ""}
    `;
        bodyEl.querySelector("#drBizCardBtn")?.addEventListener("click", (ev) => {
            ev.stopPropagation();
            closeSideDrawer();
            void import("./features/biz-card-studio.js").then((m) => m.openBizCardStudioModal());
        });
        const profTriggerEl = bodyEl.querySelector("#drProfTrigger");
        profTriggerEl?.addEventListener("click", () => { closeSideDrawer(); openProfileModal(); });
        profTriggerEl?.addEventListener("keydown", (ev) => {
            const ke = ev;
            if (ke.key === "Enter" || ke.key === " ") {
                ke.preventDefault();
                closeSideDrawer();
                openProfileModal();
            }
        });
    };
    bodyEl?.addEventListener("click", (ev) => {
        const target = ev.target?.closest("[data-dr]");
        if (!target)
            return;
        const k = target.getAttribute("data-dr");
        if (k)
            executeDrawerFeature(k);
    });
    searchInp?.addEventListener("input", () => {
        drawerSearchQuery = searchInp.value;
        drawerActiveIndex = 0;
        renderDrawerBody();
    });
    searchInp?.addEventListener("keydown", (ev) => {
        if (ev.key === "Escape") {
            ev.preventDefault();
            if (drawerSearchQuery) {
                drawerSearchQuery = "";
                drawerActiveIndex = 0;
                searchInp.value = "";
                renderDrawerBody();
            }
            else {
                closeSideDrawer();
            }
            return;
        }
        if (ev.key === "ArrowDown" && currentMatches.length > 0) {
            ev.preventDefault();
            drawerActiveIndex = (drawerActiveIndex + 1) % currentMatches.length;
            renderDrawerBody();
            bodyEl?.querySelector(`[data-dr-idx="${drawerActiveIndex}"]`)?.scrollIntoView({ block: "nearest" });
            return;
        }
        if (ev.key === "ArrowUp" && currentMatches.length > 0) {
            ev.preventDefault();
            drawerActiveIndex = (drawerActiveIndex - 1 + currentMatches.length) % currentMatches.length;
            renderDrawerBody();
            bodyEl?.querySelector(`[data-dr-idx="${drawerActiveIndex}"]`)?.scrollIntoView({ block: "nearest" });
            return;
        }
        if (ev.key === "Enter") {
            ev.preventDefault();
            if (currentMatches.length > 0) {
                executeDrawerFeature(currentMatches[drawerActiveIndex]?.id || currentMatches[0].id);
            }
            else if (drawerSearchQuery.trim()) {
                launchGlobalSearchWithQuery(drawerSearchQuery);
            }
        }
    });
    clearBtn?.addEventListener("click", () => {
        drawerSearchQuery = "";
        drawerActiveIndex = 0;
        if (searchInp) {
            searchInp.value = "";
            searchInp.focus();
        }
        renderDrawerBody();
    });
    renderDrawerBody();
    if (drawerCloseTimer) {
        clearTimeout(drawerCloseTimer);
        drawerCloseTimer = null;
    }
    backdrop.classList.remove("hidden");
    drawer.classList.remove("hidden");
    document.body.style.overflow = "hidden";
    requestAnimationFrame(() => {
        drawer.classList.add("open");
        if (opts.focusSearch)
            searchInp?.focus();
    });
}
let drawerCloseTimer = null;
function closeSideDrawer() {
    const drawer = document.getElementById("sideDrawer");
    const backdrop = document.getElementById("drawerBackdrop");
    if (backdrop)
        backdrop.classList.add("hidden");
    if (!hasOpenModal())
        document.body.style.overflow = "";
    if (drawer) {
        drawer.classList.remove("open");
        if (drawerCloseTimer)
            clearTimeout(drawerCloseTimer);
        drawerCloseTimer = setTimeout(() => {
            drawerCloseTimer = null;
            if (!drawer.classList.contains("open"))
                drawer.classList.add("hidden");
        }, 220);
    }
}
function openMonthsPickerModal() {
    const curActive = getState().activeYm;
    let cursor = getIstCurrentYm();
    const months = [];
    for (let i = 0; i < 12; i++) {
        months.push(cursor);
        cursor = prevYm(cursor);
    }
    openModal("monthsPickerModal", `
    <div class="modal-head">
      <h3>${svgIcon("calendar", 16)} महिना निवडा</h3>
      <button type="button" class="sm" id="mpCloseBtn">बंद</button>
    </div>
    <div class="grid-2" style="gap:6px; margin-bottom:10px;">
      ${months.map((m) => `<button type="button" class="seg-btn ${m === curActive ? "is-active" : ""}" data-pick-ym="${m}">${esc(fmtYmMr(m))}</button>`).join("")}
    </div>
    <div class="row" style="gap:6px;">
      <input type="month" id="mpCustomInp" value="${esc(curActive)}" style="flex:1;" />
      <button type="button" class="primary sm" id="mpApplyCustom">निवडा</button>
    </div>
  `, {
        maxWidth: "440px",
        onAfterRender: (card) => {
            if (!card)
                return;
            card.querySelector("#mpCloseBtn")?.addEventListener("click", () => closeModal("monthsPickerModal"));
            card.querySelectorAll("[data-pick-ym]").forEach((btn) => {
                btn.addEventListener("click", () => {
                    setState({ activeYm: btn.getAttribute("data-pick-ym") || curActive });
                    closeModal("monthsPickerModal");
                });
            });
            card.querySelector("#mpApplyCustom")?.addEventListener("click", () => {
                const val = card.querySelector("#mpCustomInp")?.value;
                if (val) {
                    setState({ activeYm: val });
                    closeModal("monthsPickerModal");
                }
            });
        }
    });
}
function openQuickCollectModal() {
    const draftAmounts = new Map();
    const renderInner = () => {
        const st = getState();
        const report = getUnifiedMonthReport();
        const q = quickCollectSearch.trim().toLowerCase();
        const pending = report.rows
            .filter(({ b, ledger }) => !ledger.isClosed && ledger.totalPayable > 0 && (!q || `${b.name || ""} ${b.mobile || ""}`.toLowerCase().includes(q)))
            .sort((a, c) => c.ledger.totalPayable - a.ledger.totalPayable);
        const listHtml = pending.length
            ? pending.map(({ b, ledger }) => {
                const bId = b.id || "";
                const sug = ledger.remainingThisMonth > 0 ? ledger.remainingThisMonth : ledger.totalPayable;
                const val = draftAmounts.has(bId) ? draftAmounts.get(bId) : st.ui.hideAmounts ? "" : String(sug);
                return `
            <div class="meta-box row-between" style="margin-bottom:6px; gap:6px;">
              <div style="min-width:0; flex:1;">
                <strong style="font-size:0.84rem;">${esc(b.name)}</strong>
                <div class="muted" style="font-size:0.69rem;">एकूण बाकी: <strong class="err">${formatRupeesInr(ledger.totalPayable, st.ui.hideAmounts)}</strong></div>
              </div>
              <div class="row" style="gap:5px; flex-shrink:0;">
                <input type="number" step="0.01" min="0.01" class="qc-amt" data-qc-inp="${esc(bId)}" value="${esc(val)}" style="width:86px; padding:5px 7px;" />
                <button type="button" class="success xs" data-qc-pay="${esc(bId)}">जमा</button>
              </div>
            </div>
          `;
            }).join("")
            : `<div class="meta-box ok" style="text-align:center; padding:18px;">या महिन्याचे सर्व बाकी व्याज पूर्ण जमा झाले आहे!</div>`;
        openModal("quickCollectModal", `
      <div class="modal-head">
        <div><h3>${svgIcon("zap", 16)} फास्ट १-क्लिक वसुली (${esc(fmtYmMr(report.ym))})</h3><div class="muted" style="font-size:0.7rem;">ऑफलाइन रांग व दुहेरी पेमेंट संरक्षणासह</div></div>
        <button type="button" class="sm" id="qcCloseBtn">बंद</button>
      </div>
      <div class="row" style="gap:6px; margin-bottom:8px;">
        <input type="text" id="qcSearch" value="${esc(quickCollectSearch)}" placeholder="नाव शोधा..." style="flex:1;" />
        <select id="qcModeSel" style="width:94px;">
          <option value="Cash" ${quickCollectMode === "Cash" ? "selected" : ""}>Cash</option>
          <option value="UPI" ${quickCollectMode === "UPI" ? "selected" : ""}>UPI</option>
          <option value="Bank" ${quickCollectMode === "Bank" ? "selected" : ""}>Bank</option>
        </select>
      </div>
      <div style="max-height:58vh; overflow-y:auto;">${listHtml}</div>
    `, {
            onAfterRender: (card) => {
                if (!card)
                    return;
                card.querySelector("#qcCloseBtn")?.addEventListener("click", () => closeModal("quickCollectModal"));
                card.querySelector("#qcModeSel")?.addEventListener("change", (ev) => {
                    quickCollectMode = ev.target.value;
                });
                const sInp = card.querySelector("#qcSearch");
                sInp?.addEventListener("input", () => {
                    quickCollectSearch = sInp.value;
                    const pos = sInp.selectionStart || quickCollectSearch.length;
                    renderInner();
                    const next = document.getElementById("qcSearch");
                    if (next) {
                        next.focus();
                        next.setSelectionRange(pos, pos);
                    }
                });
                card.querySelectorAll(".qc-amt").forEach((el) => {
                    const inp = el;
                    inp.addEventListener("input", () => {
                        const bId = inp.getAttribute("data-qc-inp");
                        if (bId)
                            draftAmounts.set(bId, inp.value);
                    });
                });
                card.querySelectorAll("[data-qc-pay]").forEach((el) => {
                    const btn = el;
                    btn.addEventListener("click", async () => {
                        const bId = btn.getAttribute("data-qc-pay") || "";
                        const found = pending.find((x) => x.b.id === bId);
                        const curSt = getState();
                        if (!found || !curSt.user)
                            return;
                        const safeSelector = `[data-qc-inp="${typeof CSS !== "undefined" && typeof CSS.escape === "function" ? CSS.escape(bId) : bId.replace(/["\\]/g, "\\$&")}"]`;
                        const raw = card.querySelector(safeSelector)?.value || "";
                        if (!/^\d{1,12}(?:\.\d{1,2})?$/.test(raw)) {
                            showToast("योग्य रक्कम टाका (कमाल २ दशांश).", "err");
                            return;
                        }
                        const amt = Number(raw);
                        if (!(amt > 0))
                            return;
                        btn.disabled = true;
                        btn.textContent = "...";
                        try {
                            const autoCashbook = Boolean(curSt.settings?.autoCashbookLink);
                            const res = await collectMonthlyPayment(curSt.user.uid, found.b, {
                                ym: report.ym,
                                amount: amt,
                                mode: quickCollectMode,
                                autoCashbook,
                                userEmail: curSt.user.email
                            });
                            if (res?.status === "duplicate") {
                                showToast("हे पेमेंट आधीच नोंदवले गेले आहे.", "info");
                                btn.disabled = false;
                                btn.textContent = "जमा";
                                return;
                            }
                            if (res?.status === "committed") {
                                await maybeAutoPostCashbook({
                                    uid: curSt.user.uid,
                                    txId: res.txId,
                                    kind: "borrower",
                                    accountId: found.b.id || "",
                                    name: found.b.name || "ग्राहक",
                                    amount: amt,
                                    mode: quickCollectMode,
                                    date: res.date || getIstTodayIso(),
                                    label: "फास्ट वसुली"
                                }).catch(() => { });
                            }
                            draftAmounts.delete(bId);
                            showToast(res.status === "queued_offline" ? "ऑफलाइन रांगेत सेव्ह!" : curSt.ui.hideAmounts ? "पेमेंट जमा!" : `${found.b.name}: ₹${amt} जमा!`, "ok");
                            setTimeout(() => {
                                const modalEl = document.getElementById("quickCollectModal");
                                if (modalEl && !modalEl.classList.contains("hidden"))
                                    renderInner();
                            }, 220);
                        }
                        catch (err) {
                            btn.disabled = false;
                            btn.textContent = "जमा";
                            showToast(err?.message || "एरर आला", "err");
                        }
                    });
                });
            }
        });
    };
    renderInner();
}
function renderAll(forceDash = false, filtersOnly = false) {
    const st = getState();
    if (!st.user)
        return;
    try {
        if (!filtersOnly) {
            updateHeaderStatus();
            const dashEl = document.getElementById("dashboardRoot");
            void runWithErrorBoundary("dashboard", () => renderDashboard(dashEl, appActions, forceDash), {
                container: dashEl,
                autoRetryOnce: true,
                onRetry: () => renderAll(true)
            });
        }
        const borEl = document.getElementById("borrowersRoot");
        void runWithErrorBoundary("borrowers", () => renderBorrowersSection(borEl, forceDash), {
            container: borEl,
            autoRetryOnce: true,
            onRetry: () => renderAll(true)
        });
    }
    catch (err) {
        captureAppError("RENDER_CYCLE", err);
        showCrashRecoveryBanner("स्क्रीन रेंडर करताना तांत्रिक त्रुटी आली. कृपया Reload करा.");
    }
}
function bindAuthAndShellEvents() {
    const handleEmailLogin = async (ev) => {
        ev?.preventDefault();
        const msg = document.getElementById("authMsg");
        const email = (document.getElementById("loginEmail")?.value || "").trim();
        const pass = document.getElementById("loginPassword")?.value || "";
        if (msg)
            msg.textContent = "लॉगिन होत आहे...";
        try {
            await auth.signInWithEmailAndPassword(email, pass);
            if (msg)
                msg.textContent = "";
        }
        catch (e) {
            if (msg)
                msg.textContent = e?.message || "लॉगिन अयशस्वी";
        }
    };
    document.getElementById("emailLoginForm")?.addEventListener("submit", handleEmailLogin);
    document.getElementById("emailLoginBtn")?.addEventListener("click", (ev) => {
        const btn = ev.currentTarget;
        if (!btn?.form)
            handleEmailLogin(ev);
    });
    document.getElementById("googleLoginBtn")?.addEventListener("click", async () => {
        const msg = document.getElementById("authMsg");
        if (msg)
            msg.textContent = "Google Sign-In...";
        try {
            await auth.signInWithPopup(new window.firebase.auth.GoogleAuthProvider());
            if (msg)
                msg.textContent = "";
        }
        catch (e) {
            if (msg)
                msg.textContent = e?.message || "Google Sign-In अयशस्वी";
        }
    });
    document.getElementById("forgotPassBtn")?.addEventListener("click", async () => {
        const msg = document.getElementById("authMsg");
        const email = (document.getElementById("loginEmail")?.value || "").trim();
        if (!email) {
            if (msg)
                msg.textContent = "आधी वर तुमचा Gmail पत्ता टाका.";
            return;
        }
        try {
            await auth.sendPasswordResetEmail(email);
            if (msg)
                msg.textContent = `${email} वर Password Reset लिंक पाठवली आहे.`;
        }
        catch (e) {
            if (msg)
                msg.textContent = e?.message || "एरर आला";
        }
    });
    document.getElementById("menuOpenBtn")?.addEventListener("click", () => openSideDrawer());
    window.addEventListener("keydown", (ev) => {
        if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === "k") {
            if (!getState().user)
                return;
            const pinEl = document.getElementById("vyajPinOverlay");
            if (pinEl && !pinEl.classList.contains("hidden"))
                return;
            ev.preventDefault();
            openSideDrawer({ focusSearch: true });
        }
    });
    document.getElementById("drawerBackdrop")?.addEventListener("click", closeSideDrawer);
    document.getElementById("headerModeBtn")?.addEventListener("click", () => {
        const cur = getOperatingMode();
        const next = cur === "enterprise360" ? "simple" : cur === "simple" ? "pro" : "enterprise360";
        setOperatingMode(next);
        updateHeaderStatus(false);
        const dashEl = document.getElementById("dashboardRoot");
        if (dashEl)
            renderDashboard(dashEl, appActions, true);
        const lbl = next === "enterprise360" ? "Enterprise 360" : next === "pro" ? "Pro" : "Simple";
        showToast(`${lbl} मोड चालू झाला`, "ok", 1600);
    });
    document.getElementById("headerPrivacyBtn")?.addEventListener("click", () => {
        const nextHide = !getState().ui.hideAmounts;
        updateUi({ hideAmounts: nextHide });
        showToast(nextHide ? "Privacy Mode चालू — सर्व रकमा लपवल्या!" : "सर्व रकमा पुन्हा दाखवल्या.", "ok", 1800);
    });
    document.getElementById("headerVoiceBtn")?.addEventListener("click", () => {
        closeSideDrawer();
        openMarathiVoiceModal(appActions);
    });
    document.getElementById("headerBellBtn")?.addEventListener("click", () => {
        closeSideDrawer();
        openSmartNotificationCenterModal(appActions);
    });
    const syncBadgeEl = document.getElementById("syncBadge");
    if (syncBadgeEl) {
        syncBadgeEl.style.cursor = "pointer";
        syncBadgeEl.title = "Offline Sync Queue पहा";
        syncBadgeEl.addEventListener("click", () => { closeSideDrawer(); openOfflineQueueModal(); });
    }
    document.getElementById("fabNewBorrower")?.addEventListener("click", openAddBorrowerModal);
    const setBottomNavActive = (activeId) => {
        for (const id of ["navHomeBtn", "navMonthsBtn", "navCashbookBtn", "navPayBtn"]) {
            document.getElementById(id)?.classList.toggle("is-active", id === activeId);
        }
    };
    document.getElementById("navHomeBtn")?.addEventListener("click", () => {
        closeSideDrawer();
        closeAllModals();
        setBottomNavActive("navHomeBtn");
        window.scrollTo({ top: 0, behavior: "smooth" });
    });
    document.getElementById("navMonthsBtn")?.addEventListener("click", () => {
        closeSideDrawer();
        setBottomNavActive("navMonthsBtn");
        openMonthsPickerModal();
    });
    document.getElementById("navCashbookBtn")?.addEventListener("click", () => {
        closeSideDrawer();
        setBottomNavActive("navCashbookBtn");
        if (isFeatureEnabled("cashbook"))
            openCashbookModal();
        else
            openMonthActivityModal();
    });
    document.getElementById("navPayBtn")?.addEventListener("click", () => {
        closeSideDrawer();
        setBottomNavActive("navPayBtn");
        openQuickCollectModal();
    });
}
function registerServiceWorkerSilent() {
    if (!("serviceWorker" in navigator))
        return;
    const showSwUpdateBanner = (waiting) => {
        if (document.getElementById("vyajSwUpdateBar"))
            return;
        const bar = document.createElement("div");
        bar.id = "vyajSwUpdateBar";
        bar.style.cssText = "position:fixed;left:50%;bottom:74px;transform:translateX(-50%);z-index:125;display:flex;align-items:center;gap:10px;padding:8px 12px;border-radius:12px;background:#0f291c;color:#f8fafc;border:1px solid rgba(74,222,128,.5);box-shadow:0 10px 26px rgba(0,0,0,.6);font-size:.78rem;font-weight:700;max-width:92vw;";
        const txt = document.createElement("span");
        txt.textContent = "🔄 नवीन अपडेट उपलब्ध आहे";
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "success xs";
        btn.textContent = "अपडेट करा";
        btn.addEventListener("click", () => {
            btn.disabled = true;
            btn.textContent = "लोड होत आहे...";
            waiting.postMessage({ type: "SKIP_WAITING" });
        });
        bar.append(txt, btn);
        document.body.appendChild(bar);
    };
    let refreshing = false;
    navigator.serviceWorker.addEventListener("controllerchange", () => {
        if (refreshing)
            return;
        refreshing = true;
        window.location.reload();
    });
    const initSw = async () => {
        try {
            const reg = await navigator.serviceWorker.register("./sw.js", { updateViaCache: "none" });
            if (reg.waiting && navigator.serviceWorker.controller)
                showSwUpdateBanner(reg.waiting);
            reg.addEventListener("updatefound", () => {
                const nw = reg.installing;
                if (!nw)
                    return;
                nw.addEventListener("statechange", () => {
                    if (nw.state === "installed" && navigator.serviceWorker.controller && reg.waiting) {
                        showSwUpdateBanner(reg.waiting);
                    }
                });
            });
            reg.update().catch(() => { });
        }
        catch (err) {
            captureAppError("SW_REGISTER", err);
        }
    };
    if (document.readyState === "complete")
        initSw();
    else
        window.addEventListener("load", initSw);
}
async function ensurePersistentStorage() {
    try {
        if (typeof navigator === "undefined" || !navigator.storage?.persist)
            return;
        const already = navigator.storage.persisted ? await navigator.storage.persisted() : false;
        if (!already)
            await navigator.storage.persist();
    }
    catch { }
}
function bootstrap() {
    runSystemSelfHealPass();
    void ensurePersistentStorage();
    const warm = () => {
        void initWasmEngine();
        void warmupLedgerWorker();
    };
    if (window.requestIdleCallback)
        window.requestIdleCallback(warm, { timeout: 1600 });
    else
        setTimeout(warm, 100);
    let prefetchedHotModules = false;
    const scheduleHotPrefetch = () => {
        if (prefetchedHotModules || !navigator.onLine)
            return;
        const conn = navigator.connection;
        if (conn?.saveData)
            return;
        prefetchedHotModules = true;
        const run = () => {
            if (document.hidden || !getState().user)
                return;
            void import("./features/udhaari.js").catch(() => { });
        };
        setTimeout(() => {
            if (window.requestIdleCallback)
                window.requestIdleCallback(run, { timeout: 3000 });
            else
                run();
        }, 3200);
    };
    const resumeBackups = () => {
        if (document.hidden || Date.now() < maintenanceNext || maintenanceInProgress)
            return;
        maintenanceDoneUid = "";
        scheduleBackgroundMaintenance();
    };
    document.addEventListener("visibilitychange", resumeBackups);
    setInterval(() => {
        resumeBackups();
        if (typeof document !== "undefined" && document.hidden)
            return;
        try {
            runSystemSelfHealPass();
            if (!isWasmEngineReady())
                void initWasmEngine();
        }
        catch { }
    }, 300_000);
    applySavedTheme();
    bindAuthAndShellEvents();
    initSecurityWatcher();
    initOfflineQueueWatcher(() => isPinEnabled() && !isUnlockedInSession() ? null : getState().user?.uid);
    window.addEventListener("online", () => {
        maintenanceDoneUid = "";
        scheduleBackgroundMaintenance();
    });
    registerServiceWorkerSilent();
    let rendering = false;
    let pendingFiltersOnly = true;
    let revision = 0;
    const flush = async () => {
        const ticket = revision;
        if (!pendingFiltersOnly) {
            const started = performance.now();
            await prepareMonthLedgers();
            recordTiming("Ledger preparation", started);
        }
        if (ticket !== revision) {
            requestAnimationFrame(flush);
            return;
        }
        const filtersOnly = pendingFiltersOnly;
        pendingFiltersOnly = true;
        rendering = false;
        const started = performance.now();
        renderAll(false, filtersOnly);
        recordTiming(filtersOnly ? "Borrower filter" : "Dashboard + list", started);
        if (!filtersOnly) {
            scheduleBackgroundMaintenance();
            scheduleHotPrefetch();
        }
    };
    subscribeStore((_state, filtersOnly, meta) => {
        if (meta?.skipMainRender)
            return;
        if (meta?.uiOnly) {
            updateHeaderStatus(!rendering);
            return;
        }
        if (!filtersOnly) {
            pendingFiltersOnly = false;
            revision++;
        }
        if (!rendering) {
            rendering = true;
            requestAnimationFrame(flush);
        }
    });
    subscribeFeatureFlags(() => renderAll(true));
    const authScreen = document.getElementById("authScreen");
    const appShell = document.getElementById("appShell");
    const startAuthenticatedSession = async (authUser) => {
        if (auth.currentUser?.uid !== authUser.uid)
            return;
        stopSessionRevocationWatch?.();
        stopSessionRevocationWatch = null;
        const handleRevoked = async (msg) => {
            stopSessionRevocationWatch?.();
            stopSessionRevocationWatch = null;
            stopLeaseHeartbeat();
            stopAutoPushScheduler();
            showToast(msg, "err", 4500);
            try {
                await auth.signOut();
            }
            catch { }
        };
        try {
            const sess = await registerActiveSession(authUser.uid, authUser.email || "");
            if (sess?.revoked === true) {
                await handleRevoked("हे डिव्हाइस सेशन बंद (Revoked) केले गेले आहे — कृपया पुन्हा लॉगिन करा.");
                return;
            }
            stopSessionRevocationWatch = watchDeviceSessionRevocation(authUser.uid, () => {
                void handleRevoked("हे डिव्हाइस दुसऱ्या डिव्हाइसवरून Revoke केले गेले आहे — सुरक्षित लॉगआउट होत आहे.");
            });
        }
        catch {
            stopSessionRevocationWatch = watchDeviceSessionRevocation(authUser.uid, () => {
                void handleRevoked("हे डिव्हाइस दुसऱ्या डिव्हाइसवरून Revoke केले गेले आहे — सुरक्षित लॉगआउट होत आहे.");
            });
        }
        if (auth.currentUser?.uid !== authUser.uid)
            return;
        updateUi({ syncStatus: navigator.onLine ? "Syncing..." : "Offline Mode" });
        authScreen?.classList.add("hidden");
        appShell?.classList.remove("hidden");
        hideSplashScreen();
        resetAutoLockTimer();
        startBorrowersSync(authUser.uid);
        startUdhaariSync(authUser.uid);
        pullUserMetaAndCashbook(authUser.uid);
        await refreshPendingCount(authUser.uid);
        if (navigator.onLine)
            syncPendingQueue(authUser.uid);
        initAutoPushScheduler(() => getState().user?.uid);
        scheduleIdleChunkPrefetch();
    };
    auth.onAuthStateChanged(async (user) => {
        if (isDemoSandboxActive()) {
            const m = await import("./features/demo-sandbox.js");
            m.exitDemoSandbox({ silent: true });
        }
        if (!user || getState().user?.uid !== user.uid) {
            void import("./data/gdrive-backup.js").then(m => m.clearCachedDriveToken()).catch(() => { });
            clearDashboardView();
            clearBorrowerView();
        }
        if (!user) {
            wasLoggedOut = true;
            maintenanceDoneUid = "";
            stopSessionRevocationWatch?.();
            stopSessionRevocationWatch = null;
            stopLeaseHeartbeat();
            if (maintenanceTimer) {
                clearTimeout(maintenanceTimer);
                maintenanceTimer = null;
            }
            stopAutoPushScheduler();
            void import("./data/migration-engine.js").then(m => m.resetMigrationSession()).catch(() => { });
            stopCashbookSync();
            stopBorrowersSync();
            stopUdhaariSync();
            lastNotifBorrowersRef = null;
            lastNotifUdhaariRef = null;
            lastNotifKey = "";
            cachedBellBadgeCount = 0;
            closeAllModals();
            dismissPinOverlay();
            reloadFeatureFlagsForUser("");
            resetStoreForUser(null);
            updateUi({ syncStatus: "Locked", pendingOfflineCount: 0, syncError: "" });
            authScreen?.classList.remove("hidden");
            appShell?.classList.add("hidden");
            hideSplashScreen();
            return;
        }
        stopAutoPushScheduler();
        stopCashbookSync();
        stopBorrowersSync();
        stopUdhaariSync();
        maintenanceDoneUid = "";
        if (maintenanceTimer) {
            clearTimeout(maintenanceTimer);
            maintenanceTimer = null;
        }
        lastNotifBorrowersRef = null;
        lastNotifUdhaariRef = null;
        lastNotifKey = "";
        cachedBellBadgeCount = 0;
        closeAllModals();
        reloadFeatureFlagsForUser(user.uid);
        resetStoreForUser({ uid: user.uid, email: user.email || "" });
        setState({ ...accountDefaults(user.uid), user: { uid: user.uid, email: user.email || "" } });
        await initOfflinePersistence();
        if (auth.currentUser?.uid !== user.uid)
            return;
        if (wasLoggedOut) {
            wasLoggedOut = false;
        }
        if (isPinEnabled() && !isUnlockedInSession()) {
            authScreen?.classList.add("hidden");
            appShell?.classList.add("hidden");
            hideSplashScreen();
            showPinOverlay({
                mode: "unlock",
                onVerified: () => {
                    void startAuthenticatedSession(user);
                }
            });
            return;
        }
        await startAuthenticatedSession(user);
    });
    setTimeout(() => {
        hideSplashScreen();
        const authEl = document.getElementById("authScreen");
        const shellEl = document.getElementById("appShell");
        const authHidden = !authEl || authEl.classList.contains("hidden");
        const shellHidden = !shellEl || shellEl.classList.contains("hidden");
        if (authHidden && shellHidden && !document.getElementById("vyajPinOverlay") && !document.getElementById("safeBootRecoveryBanner")) {
            const banner = document.createElement("div");
            banner.id = "safeBootRecoveryBanner";
            const card = document.createElement("div");
            card.className = "vm-safe-card";
            const h = document.createElement("div");
            h.className = "vm-title";
            h.textContent = "🔄 नवीन अपडेट सुरक्षित लोड करा";
            const p = document.createElement("div");
            p.textContent = "अ‍ॅपची जुनी कॅश फाईल अपडेट होताना थांबली आहे. तुमचा ऑफलाइन डेटा १००% सुरक्षित आहे — खालील बटणावर टॅप करून स्वच्छ रीलोड करा.";
            const btn = document.createElement("button");
            btn.type = "button";
            btn.className = "vm-act-btn";
            btn.textContent = "सुरक्षित रीफ्रेश करा (Safe Reload)";
            btn.addEventListener("click", () => {
                const clearCaches = "caches" in window
                    ? caches.keys().then((ks) => Promise.all(ks.filter(k => /^vyaj-(infinity|hishob)-cache-v/.test(k)).map((k) => caches.delete(k))))
                    : Promise.resolve();
                void clearCaches.finally(() => window.location.reload());
            });
            card.appendChild(h);
            card.appendChild(p);
            card.appendChild(btn);
            banner.appendChild(card);
            document.body.appendChild(banner);
        }
    }, 2200);
}
bootstrap();
void import("./ui/marathi-assist.js").then((m) => m.initMarathiAssist()).catch(() => { });
let vyajLastBackTs = 0;
function ensureVyajHomeGuard() {
    if (!history.state?.vyajHomeGuard) {
        try {
            history.pushState({ vyajHomeGuard: true }, "");
        }
        catch { }
    }
}
document.addEventListener("pointerdown", () => {
    vyajLastBackTs = 0;
    ensureVyajHomeGuard();
}, true);
ensureVyajHomeGuard();
function handleAppBack() {
    const pinOverlay = document.getElementById("vyajPinOverlay");
    if (pinOverlay && !pinOverlay.classList.contains("hidden")) {
        const nowPin = Date.now();
        if (nowPin - vyajLastBackTs < 2000) {
            vyajLastBackTs = 0;
            return "EXIT";
        }
        vyajLastBackTs = nowPin;
        showToast("अ‍ॅप बंद करण्यासाठी पुन्हा Back दाबा.", "info", 1800);
        return "HANDLED";
    }
    if (hasOpenModal()) {
        vyajLastBackTs = 0;
        closeTopModal();
        return "HANDLED";
    }
    const strayModals = Array.from(document.querySelectorAll(".modal-backdrop:not(.hidden)"));
    if (strayModals.length > 0) {
        vyajLastBackTs = 0;
        strayModals.forEach((m) => m.classList.add("hidden"));
        document.body.style.overflow = "";
        return "HANDLED";
    }
    const drawer = document.getElementById("sideDrawer");
    if (drawer && drawer.classList.contains("open")) {
        vyajLastBackTs = 0;
        closeSideDrawer();
        return "HANDLED";
    }
    const mrBar = document.querySelector(".mrAssistBar");
    if (mrBar) {
        vyajLastBackTs = 0;
        mrBar.remove();
        return "HANDLED";
    }
    if (closeExpandedBorrowerCard(document.getElementById("borrowersRoot"))) {
        vyajLastBackTs = 0;
        return "HANDLED";
    }
    const f = getState().filters;
    if (f && (String(f.search || "").trim() !== "" || f.status !== "all" || f.job !== "all" || f.account !== "active")) {
        vyajLastBackTs = 0;
        updateFilters({ search: "", status: "all", job: "all", account: "active" });
        const searchEl = document.getElementById("borrowerSearchInp");
        if (searchEl)
            searchEl.value = "";
        showToast("सर्व सक्रिय खाती दाखवली.", "info", 1200);
        return "HANDLED";
    }
    if (window.scrollY > 360) {
        vyajLastBackTs = 0;
        window.scrollTo({ top: 0, behavior: "smooth" });
        return "HANDLED";
    }
    const now = Date.now();
    if (now - vyajLastBackTs < 2000) {
        vyajLastBackTs = 0;
        return "EXIT";
    }
    vyajLastBackTs = now;
    showToast("अ‍ॅप बंद करण्यासाठी पुन्हा Back दाबा.", "info", 1800);
    return "HANDLED";
}
window.__vyajHandleBack = handleAppBack;
window.addEventListener("popstate", () => {
    const outcome = handleAppBack();
    if (outcome === "EXIT") {
        try {
            history.back();
        }
        catch { }
        return;
    }
    try {
        history.pushState({ vyajHomeGuard: true }, "");
    }
    catch { }
});
