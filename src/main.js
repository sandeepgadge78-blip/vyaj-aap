// व्याज Infinity X - मुख्य Application Shell व Controller (Enterprise 360 + Strict Security Gate + Feature-Flagged Drawer + Quick Collect Safe Sync) (src-ts/main.ts)
import { auth, initOfflinePersistence } from "./core/firebase.js";
import { getState, setState, updateUi, subscribeStore, resetStoreForUser, getUnifiedMonthReport, isDemoSandboxActive } from "./core/store.js";
import { subscribeFeatureFlags, isFeatureEnabled, reloadFeatureFlagsForUser } from "./core/feature-flags.js";
import { fmtYmMr, formatRupeesInr, prevYm, getIstCurrentYm, getIstTodayIso } from "./core/ledger-v16.js";
import { startBorrowersSync, stopBorrowersSync, collectMonthlyPayment } from "./data/borrowers-repo.js";
import { startUdhaariSync, stopUdhaariSync } from "./data/udhaari-repo.js";
import { stopCashbookSync, accountDefaults, pullUserMetaAndCashbook, maybeAutoPostCashbook } from "./data/cashbook-repo.js";
import { initOfflineQueueWatcher, refreshPendingCount, syncPendingQueue } from "./data/offline-queue.js";
import { performLiveBackup, maybeRunDailyAutoBackup } from "./data/backup-vault.js";
import { registerActiveSession, watchDeviceSessionRevocation, stopLeaseHeartbeat } from "./data/owner-lease.js";
import { runAutoMigrationIfNeeded, resetMigrationSession } from "./data/migration-engine.js";
import { initErrorMonitor, captureAppError, showCrashRecoveryBanner } from "./guardian/error-monitor.js";
import { runWithErrorBoundary, runSystemSelfHealPass } from "./guardian/self-healer.js";
import { initWasmEngine, warmupLedgerWorker } from "./core/wasm-engine.js";
import { openFinancialAuditModal } from "./guardian/financial-audit.js";
import { esc, showToast, openModal, closeModal, closeAllModals } from "./ui/dom-utils.js";
import { svgIcon } from "./ui/icons.js";
import { renderDashboard } from "./features/dashboard.js";
import { renderBorrowersSection, jumpToBorrowerCard, openAddBorrowerModal, openDrillListModal } from "./features/borrowers.js";
import { openUdhaariModal } from "./features/udhaari.js";
import { openMonthActivityModal } from "./features/month-activity.js";
import { generateMasterMonthlyPdf, exportMonthlyExcelCsv } from "./features/pdf-reports.js";
import { openInterestPreviewModal, openEmiModal, openCashbookModal, openSystemGuardianModal } from "./features/tools-suite.js";
import { openAnalyticsProModal, openUniversalSearchModal } from "./features/analytics-pro.js";
import { openCustomDashboardModal, openBusinessHealthModal, buildSmartNotifications, openSmartNotificationCenterModal, openMarathiVoiceModal } from "./features/smart-suite.js";
import { openOcrScannerModal } from "./features/ocr-scanner.js";
import { isPinEnabled, isUnlockedInSession, showPinOverlay, dismissPinOverlay, initSecurityWatcher, resetAutoLockTimer, secureSignOut, openProfileModal, openSettingsModal, openBackupVaultModal, openWeeklyEncryptedBackupPrompt, openRecycleAndAuditModal } from "./features/security-pin.js";
import { initAutoPushScheduler, stopAutoPushScheduler, openRemindersModal } from "./features/reminders-fcm.js";
import { openRecoveryQueueModal } from "./features/recovery-queue.js";
import { openStatementParserModal } from "./features/statement-parser.js";
import { openDailyLedger, openMonthStatement, openRestoreTrial } from "./features/ledger-controls.js";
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
        catch { /* ignore */ }
        window.location.reload();
        return true;
    };
}
let maintenanceDoneUid = "";
// Zero-Load Header Cache (सर्च टाइप करताना बेल अलर्ट पुन्हा मोजू नयेत म्हणून)
let lastNotifBorrowersRef = null;
let lastNotifUdhaariRef = null;
let lastNotifKey = "";
let cachedBellBadgeCount = 0;
// =========================================================================
// १. Global Error Monitor, Crash Guard व Theme Init
// =========================================================================
initErrorMonitor();
/* VYAJ_ENT_THEMES_INIT */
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
    const cur = localStorage.getItem("vyaj_theme_ent") || (localStorage.getItem("vyaj_theme") === "light" ? "pro-light" : "midnight");
    const idx = VYAJ_ENTERPRISE_THEMES.indexOf(cur);
    const next = VYAJ_ENTERPRISE_THEMES[(idx + 1) % VYAJ_ENTERPRISE_THEMES.length];
    applyEnterpriseTheme(next);
    showToast("Theme: " + VYAJ_THEME_LABELS[next], "ok", 1800);
}
function applySavedTheme() {
    const savedEnt = localStorage.getItem("vyaj_theme_ent");
    if (savedEnt && VYAJ_ENTERPRISE_THEMES.includes(savedEnt)) {
        applyEnterpriseTheme(savedEnt);
        return;
    }
    const theme = localStorage.getItem("vyaj_theme") || "dark";
    applyEnterpriseTheme(theme === "light" ? "pro-light" : "midnight");
}
function hideSplashScreen() {
    const sp = document.getElementById("splashScreen");
    if (sp)
        sp.classList.add("splash-hide");
}
// लॉगिननंतर डेटा लोड झाल्यावर एकदाच बॅकग्राउंडमध्ये Auto-Migration व Daily Auto-Backup चालवा
function scheduleBackgroundMaintenance() {
    const st = getState();
    if (isDemoSandboxActive())
        return;
    if (!navigator.onLine || !st.user || maintenanceDoneUid === st.user.uid)
        return;
    if (!st.borrowers.length && !st.udhaari.length && !st.cashbook.length)
        return;
    if (maintenanceTimer)
        return;
    maintenanceTimer = setTimeout(async () => {
        maintenanceTimer = null;
        try {
            const cur = getState();
            if (!navigator.onLine || !cur.user)
                return;
            maintenanceDoneUid = cur.user.uid;
            if (cur.borrowers.length) {
                const mig = await runAutoMigrationIfNeeded(cur.user.uid, cur.borrowers, cur.user.email);
                if (mig.ran && mig.migratedCount > 0) {
                    showToast(`${mig.migratedCount} खाती नवीन सुरक्षित स्वरूपात अपग्रेड झाली.`, "ok", 2800);
                }
            }
            const bk = await maybeRunDailyAutoBackup(cur.user.uid);
            if (bk.ran && bk.ok) {
                showToast(bk.message || "ऑटो बॅकअप पूर्ण!", "ok", 2600);
                renderAll(true);
            }
        }
        catch (err) {
            captureAppError("BG_MAINTENANCE", err);
        }
    }, 2400);
}
// =========================================================================
// २. सर्व डॅशबोर्ड, Smart Suite, OCR व Enterprise 360 अ‍ॅक्शन्सचे केंद्रीय ऑब्जेक्ट
// =========================================================================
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
        const res = await performLiveBackup(st.user.uid, { reason: "manual", userEmail: st.user.email });
        showToast(res.message, res.ok ? "ok" : "err");
        lastNotifKey = "";
        renderAll(true);
    }
};
// =========================================================================
// ३. हेडर (Clean Name + SVG Icons + Zero-Load Bell), साइडबार ड्रॉवर व नेव्हिगेशन
// =========================================================================
function updateHeaderStatus() {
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
        syncEl.textContent = st.ui.syncError || st.ui.syncStatus || "Synced";
    // १-क्लिक Privacy Mode SVG आयकॉन अपडेट करा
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
    const voiceBtn = document.getElementById("headerVoiceBtn");
    if (voiceBtn)
        voiceBtn.classList.toggle("hidden", !isFeatureEnabled("voiceAndOcr"));
    // Zero-Load Smart Bell Counter: फक्त डेटा, तारीख किंवा नेटवर्क बदलल्यासच अलर्ट मोजा
    if (dueBadge) {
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
function openSideDrawer() {
    const st = getState();
    const drawer = document.getElementById("sideDrawer");
    const backdrop = document.getElementById("drawerBackdrop");
    if (!drawer || !backdrop)
        return;
    const biz = String(st.profile?.bizName || "व्याज हिशोब वही").trim();
    const email = st.user?.email || "";
    const delCnt = (st.borrowers || []).filter((b) => b && b.isDeleted).length;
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
    drawer.innerHTML = `
    <div class="meta-box row-between" style="margin-bottom:10px; cursor:pointer;" id="drProfTrigger" role="button" tabindex="0">
      <div style="min-width:0;">
        <div style="font-weight:900; font-size:0.95rem; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${esc(biz)}</div>
        <div class="muted" style="font-size:0.7rem; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${esc(st.profile?.ownerName || email || "प्रोफाईल सेट करा")}</div>
      </div>
      <span class="badge">प्रोफाईल ${svgIcon("chevronRight", 11)}</span>
    </div>

    <div class="muted" style="font-size:0.68rem; font-weight:800; margin:8px 2px 5px;">मुख्य साधने</div>
    <div class="grid-2" style="gap:6px; margin-bottom:10px;">
      <button type="button" class="primary sm btn-ic-row" data-dr="new">${svgIcon("plus", 14)} नवीन ग्राहक</button>
      <button type="button" class="success sm btn-ic-row" data-dr="qpay">${svgIcon("zap", 14)} फास्ट वसुली</button>
      ${allowVoiceOcr ? `<button type="button" class="teal sm btn-ic-row" data-dr="voice">${svgIcon("mic", 14)} Voice जमा</button>` : ""}
      ${allowVoiceOcr ? `<button type="button" class="primary sm btn-ic-row" data-dr="ocr">${svgIcon("scan", 14)} OCR स्कॅनर</button>` : ""}
      ${allowUdhaari ? `<button type="button" class="purple sm btn-ic-row" data-dr="udhaari">${svgIcon("handshake", 14)} उधारी</button>` : ""}
      <button type="button" class="warn sm btn-ic-row" data-dr="usearch">${svgIcon("search", 14)} ग्लोबल शोध</button>
    </div>

    <div class="muted" style="font-size:0.68rem; font-weight:800; margin:8px 2px 5px;">अहवाल व स्मार्ट साधने</div>
    <div style="display:flex; flex-direction:column; gap:5px; margin-bottom:10px;">
      <button type="button" class="success sm btn-ic-left" data-dr="health">${svgIcon("activity", 14)} Business Health Score (0–100)</button>
      ${allowAudit ? `<button type="button" class="teal sm btn-ic-left" data-dr="audit">${svgIcon("shieldCheck", 14)} स्वतंत्र आर्थिक पडताळणी (Audit)</button>` : ""}
      ${allowAnalytics ? `<button type="button" class="sm btn-ic-left" data-dr="analytics">${svgIcon("barChart", 14)} वार्षिक Analytics व नफा चार्ट</button>` : ""}
      <button type="button" class="sm btn-ic-left" data-dr="notifs">${svgIcon("bell", 14)} Smart Notification Center</button>
      <button type="button" class="sm btn-ic-left" data-dr="customdash">${svgIcon("sliders", 14)} कस्टम डॅशबोर्ड लेआउट</button>
      ${allowAnalytics ? `<button type="button" class="sm btn-ic-left" data-dr="risk">${svgIcon("target", 14)} Customer Risk Radar (परतफेड इतिहास)</button>` : ""}
      ${allowPreview ? `<button type="button" class="sm btn-ic-left" data-dr="preview">${svgIcon("calculator", 14)} व्याज अंदाज कॅल्क्युलेटर</button>` : ""}
      ${allowMonthAct ? `<button type="button" class="sm btn-ic-left" data-dr="mact">${svgIcon("list", 14)} महिना नोंदी (नवीन / मुद्दल / व्याज)</button>` : ""}
      <button type="button" class="sm btn-ic-left" data-dr="pdf">${svgIcon("printer", 14)} Master A4 Portrait PDF</button>
      <button type="button" class="sm btn-ic-left" data-dr="excel">${svgIcon("spreadsheet", 14)} महिन्याची Excel / CSV</button>
      <button type="button" class="sm btn-ic-left" data-dr="xlsx">${svgIcon("spreadsheet", 14)} मल्टी-शीट Excel (.xlsx)</button>
      <button type="button" class="sm btn-ic-left" data-dr="capital">${svgIcon("wallet", 14)} भांडवल व्यवस्थापन (Capital)</button>
      <button type="button" class="sm btn-ic-left" data-dr="teamSecurity">${svgIcon("users", 14)} टीम, रोल्स, ब्रांच व एजंट GPS</button>
      <button type="button" class="sm btn-ic-left" data-dr="loanProducts">${svgIcon("crown", 14)} EMI, सोने गहाण, पिग्मी व गट कर्ज</button>
      <button type="button" class="sm btn-ic-left" data-dr="kycCrm">${svgIcon("shieldCheck", 14)} KYC, जामीनदार व ग्राहक पोर्टल</button>
      <button type="button" class="sm btn-ic-left" data-dr="paymentsComms">${svgIcon("whatsapp", 14)} UPI/AutoPay, बँक CSV, WA/SMS व नोटीस</button>
      <button type="button" class="sm btn-ic-left" data-dr="accountingNpa">${svgIcon("barChart", 14)} डबल-एंट्री GL, P&L, Tally, NPA व ITR</button>
      <button type="button" class="sm btn-ic-left" data-dr="cloudPlatform">${svgIcon("cloud", 14)} Firebase, Google Drive, Cloud व भाषा</button>
      <button type="button" class="sm btn-ic-left" data-dr="bulkint">${svgIcon("calculator", 14)} मासिक व्याज आकारणी (Bulk)</button>
      <button type="button" class="sm btn-ic-left" data-dr="smartnotes">${svgIcon("list", 14)} स्मार्ट नोंदी व करार</button>
      <button type="button" class="sm btn-ic-left" data-dr="themeCycle">${svgIcon("sliders", 14)} थीम बदला (4 Enterprise Themes)</button>
      <button type="button" class="sm btn-ic-left" data-dr="sandbox">${svgIcon("zap", 14)} ${isDemoSandboxActive() ? "Demo Sandbox मधून बाहेर पडा" : "Demo Sandbox Mode"}</button>
      ${allowCashbook ? `<button type="button" class="sm btn-ic-left" data-dr="cashbook">${svgIcon("book", 14)} रोजचा कॅशबुक</button>` : ""}
      ${allowEmi ? `<button type="button" class="sm btn-ic-left" data-dr="emi">${svgIcon("calculator", 14)} EMI कॅल्क्युलेटर</button>` : ""}
      <button type="button" class="sm btn-ic-left" data-dr="reminders">${svgIcon("bell", 14)} 10/4/6 Push व WhatsApp रिमाइंडर</button>
      <button type="button" class="sm btn-ic-left" data-dr="recovery">${svgIcon("whatsapp", 14)} आजची WhatsApp वसुली रांग</button>
      ${allowVoiceOcr ? `<button type="button" class="sm btn-ic-left" data-dr="smsparse">${svgIcon("scan", 14)} बँक SMS / UPI ऑटो-पार्सर</button>` : ""}
    </div>

    <div class="muted" style="font-size:0.68rem; font-weight:800; margin:8px 2px 5px;">सुरक्षा, बॅकअप व सिस्टम</div>
    <div style="display:flex; flex-direction:column; gap:5px;">
      ${allowGuardian ? `<button type="button" class="warn sm btn-ic-left" data-dr="guardian">${svgIcon("shield", 14)} System Guardian व Crash Monitor</button>` : ""}
      ${allowSysInfo ? `<button type="button" class="sm btn-ic-left" data-dr="sysinfo">${svgIcon("info", 14)} System Information (तांत्रिक माहिती)</button>` : ""}
      ${allowBanking ? `<button type="button" class="sm" data-dr="dailyLedger">रोजचा ताळमेळ व पावत्या</button>` : ""}
      ${allowBanking ? `<button type="button" class="sm" data-dr="statement">महिना बंद व स्टेटमेंट</button>` : ""}
      <button type="button" class="sm" data-dr="trial">बॅकअपची सराव पुनर्प्राप्ती</button>
      <button type="button" class="sm btn-ic-left" data-dr="backup">${svgIcon("cloud", 14)} Backup & Recovery Center (Vault)</button>
      <button type="button" class="sm btn-ic-left" data-dr="settings">${svgIcon("settings", 14)} सेटिंग्ज, PIN / फिंगरप्रिंट व मोड</button>
      <button type="button" class="sm btn-ic-left" data-dr="recycle">${svgIcon("trash", 14)} Recycle Bin (${delCnt}) व Audit Log</button>
      <button type="button" class="danger sm btn-ic-left" style="margin-top:4px;" data-dr="logout">${svgIcon("logout", 14)} सुरक्षित लॉगआउट (Sign Out)</button>
    </div>
  `;
    const profTriggerEl = drawer.querySelector("#drProfTrigger");
    profTriggerEl?.addEventListener("click", () => { closeSideDrawer(); openProfileModal(); });
    profTriggerEl?.addEventListener("keydown", (ev) => {
        const ke = ev;
        if (ke.key === "Enter" || ke.key === " ") {
            ke.preventDefault();
            closeSideDrawer();
            openProfileModal();
        }
    });
    drawer.querySelectorAll("[data-dr]").forEach((btn) => {
        btn.addEventListener("click", () => {
            const k = btn.getAttribute("data-dr") || "feature";
            closeSideDrawer();
            void runFeatureGuarded(k, () => {
                if (k === "new")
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
        });
    });
    backdrop.classList.remove("hidden");
    drawer.classList.remove("hidden");
    requestAnimationFrame(() => drawer.classList.add("open"));
}
function closeSideDrawer() {
    const drawer = document.getElementById("sideDrawer");
    const backdrop = document.getElementById("drawerBackdrop");
    if (drawer) {
        drawer.classList.remove("open");
        drawer.classList.add("hidden");
    }
    if (backdrop)
        backdrop.classList.add("hidden");
}
// १२ महिन्यांचा झटपट Month Switcher Modal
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
// फास्ट १-क्लिक वसुली Modal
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
                const val = draftAmounts.has(bId) ? draftAmounts.get(bId) : String(sug);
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
                        const amt = Number(card.querySelector(safeSelector)?.value || 0);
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
                            showToast(res.status === "queued_offline" ? "ऑफलाइन रांगेत सेव्ह!" : `${found.b.name}: ₹${amt} जमा!`, "ok");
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
// =========================================================================
// ४. मुख्य रेंडर सायकल (Crash-Safe Boundary सहित)
// =========================================================================
function renderAll(forceDash = false) {
    const st = getState();
    if (!st.user)
        return;
    try {
        updateHeaderStatus();
        const dashEl = document.getElementById("dashboardRoot");
        const borEl = document.getElementById("borrowersRoot");
        void runWithErrorBoundary("dashboard", () => renderDashboard(dashEl, appActions, forceDash), {
            container: dashEl,
            autoRetryOnce: true,
            onRetry: () => renderAll(true)
        });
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
// =========================================================================
// ५. Auth, Login, Silent Auto-Update Service Worker व बूटस्ट्रॅप
// =========================================================================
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
    document.getElementById("menuOpenBtn")?.addEventListener("click", openSideDrawer);
    document.getElementById("drawerBackdrop")?.addEventListener("click", closeSideDrawer);
    // १-क्लिक Header Privacy Mode टॉगल
    document.getElementById("headerPrivacyBtn")?.addEventListener("click", () => {
        const nextHide = !getState().ui.hideAmounts;
        updateUi({ hideAmounts: nextHide });
        showToast(nextHide ? "Privacy Mode चालू — सर्व रकमा लपवल्या!" : "सर्व रकमा पुन्हा दाखवल्या.", "ok", 1800);
    });
    // १-क्लिक Marathi Voice Entry (आतूनच OCR वरही जाता येते)
    document.getElementById("headerVoiceBtn")?.addEventListener("click", () => {
        closeSideDrawer();
        openMarathiVoiceModal(appActions);
    });
    // Smart Notification Center
    document.getElementById("headerBellBtn")?.addEventListener("click", () => {
        closeSideDrawer();
        openSmartNotificationCenterModal(appActions);
    });
    document.getElementById("fabNewBorrower")?.addEventListener("click", openAddBorrowerModal);
    document.getElementById("navHomeBtn")?.addEventListener("click", () => {
        closeSideDrawer();
        closeAllModals();
        window.scrollTo({ top: 0, behavior: "smooth" });
    });
    document.getElementById("navMonthsBtn")?.addEventListener("click", () => { closeSideDrawer(); openMonthsPickerModal(); });
    document.getElementById("navCashbookBtn")?.addEventListener("click", () => {
        closeSideDrawer();
        if (isFeatureEnabled("cashbook"))
            openCashbookModal();
        else
            openMonthActivityModal();
    });
    document.getElementById("navPayBtn")?.addEventListener("click", () => { closeSideDrawer(); openQuickCollectModal(); });
}
// Silent Auto-Update Service Worker
function registerServiceWorkerSilent() {
    if (!("serviceWorker" in navigator))
        return;
    const initSw = async () => {
        try {
            const reg = await navigator.serviceWorker.register("./sw.js", { updateViaCache: "none" });
            if (reg.waiting) {
                try {
                    reg.waiting.postMessage({ type: "SKIP_WAITING" });
                }
                catch { /* ignore */ }
            }
            reg.addEventListener("updatefound", () => {
                const nw = reg.installing;
                nw?.addEventListener("statechange", () => {
                    if (nw.state === "installed" && reg.waiting) {
                        try {
                            reg.waiting.postMessage({ type: "SKIP_WAITING" });
                        }
                        catch { /* ignore */ }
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
    catch { /* ignore */ }
}
function bootstrap() {
    runSystemSelfHealPass();
    void ensurePersistentStorage();
    void initWasmEngine();
    void warmupLedgerWorker();
    setInterval(() => {
        try {
            runSystemSelfHealPass();
            void initWasmEngine();
        }
        catch { }
    }, 300_000);
    applySavedTheme();
    bindAuthAndShellEvents();
    initSecurityWatcher();
    initOfflineQueueWatcher(() => getState().user?.uid);
    window.addEventListener("online", () => {
        maintenanceDoneUid = "";
        scheduleBackgroundMaintenance();
    });
    registerServiceWorkerSilent();
    subscribeStore(() => {
        renderAll(false);
        scheduleBackgroundMaintenance();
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
            catch { /* ignore */ }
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
            // Offline startup remains functional; real-time watch still binds safely when online
            stopSessionRevocationWatch = watchDeviceSessionRevocation(authUser.uid, () => {
                void handleRevoked("हे डिव्हाइस दुसऱ्या डिव्हाइसवरून Revoke केले गेले आहे — सुरक्षित लॉगआउट होत आहे.");
            });
        }
        if (auth.currentUser?.uid !== authUser.uid)
            return;
        updateUi({ syncStatus: navigator.onLine ? "Synced" : "Offline Mode" });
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
    };
    auth.onAuthStateChanged(async (user) => {
        if (isDemoSandboxActive()) {
            const m = await import("./features/demo-sandbox.js");
            m.exitDemoSandbox({ silent: true });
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
            resetMigrationSession();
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
            showPinOverlay({ mode: "unlock", onVerified: () => startAuthenticatedSession(user) });
            return;
        }
        await startAuthenticatedSession(user);
    });
    setTimeout(hideSplashScreen, 2200);
}
bootstrap();
/* VYAJ_DOUBLE_BACK_GUARD */
let vyajLastBackTs = 0;
window.addEventListener("popstate", () => {
    const anyModalOpen = Boolean(document.querySelector(".modal-backdrop:not(.hidden)"));
    if (anyModalOpen)
        return;
    const now = Date.now();
    if (now - vyajLastBackTs < 2000)
        return;
    vyajLastBackTs = now;
    try {
        history.pushState({ vyajHomeGuard: true }, "");
    }
    catch { }
    showToast("अ‍ॅप बंद करण्यासाठी पुन्हा Back दाबा.", "info", 1800);
});
