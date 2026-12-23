import { fullLedgersInWorker } from "./wasm-engine.js";
import { computeBorrowerLedger, divRoundHalfUp, getIstCurrentYm, getIstTodayIso, toPaise, paiseToRupees, extractYm } from "./ledger-v16.js";
function getInitialFilters() {
    return {
        search: "",
        account: "active",
        job: "all",
        status: "all"
    };
}
const initialState = {
    user: null,
    activeYm: getIstCurrentYm(),
    borrowers: [],
    udhaari: [],
    cashbook: [],
    auditLogs: [],
    profile: {},
    settings: { autoLockMs: 300000, defaultRate: 2 },
    filters: getInitialFilters(),
    ui: {
        hideAmounts: false,
        theme: globalThis.localStorage?.getItem("vyaj_theme") || "dark",
        isOnline: typeof navigator === "undefined" || navigator.onLine !== false,
        syncStatus: "Locked",
        pendingOfflineCount: 0
    }
};
let state = initialState;
const listeners = new Set();
let demoSandboxActive = false;
export function isDemoSandboxActive() {
    return demoSandboxActive;
}
export function setDemoSandboxActive(active) {
    if (demoSandboxActive !== Boolean(active))
        clearFinancialCache();
    confirmedFeeds.clear();
    demoSandboxActive = Boolean(active);
}
export function assertNotDemoSandbox(actionLabel = "डेटा सेव्ह") {
    if (demoSandboxActive) {
        throw new Error(`Demo Sandbox Mode मध्ये ${actionLabel} करता येत नाही. आधी 'बाहेर पडा' दाबा.`);
    }
}
const reportCacheByYm = new Map();
const maxMonths = 3;
let ledgerCache = new Map();
let cacheDate = "";
function clearFinancialCache() {
    reportCacheByYm.clear();
    ledgerCache.clear();
}
function rememberMonth(cache, ym, value) {
    cache.set(ym, value);
    if (cache.size > maxMonths)
        cache.delete(cache.keys().next().value);
}
const NON_LEDGER_SNAPSHOT_KEYS = new Set(["versionHistory", "photoUrl", "photoData", "aadhaarImg", "panImg", "kycDocs"]);
function snapshotKey(b) {
    try {
        return JSON.stringify(b, function (key, value) {
            if (NON_LEDGER_SNAPSHOT_KEYS.has(key))
                return undefined;
            if (this[key] !== value || value === undefined || typeof value === "function" || typeof value === "symbol" ||
                (typeof value === "number" && !Number.isFinite(value)) ||
                (value && typeof value === "object" && !Array.isArray(value) && Object.getPrototypeOf(value) !== Object.prototype)) {
                throw new TypeError("Non-JSON borrower");
            }
            return value;
        });
    }
    catch {
        return null;
    }
}
export function getState() {
    const g = globalThis;
    return g.__vyajServer?.state?.() || state;
}
export function setState(patch) {
    const prev = state;
    const next = typeof patch === "function" ? patch(prev) : { ...prev, ...patch };
    state = next;
    if (prev.user?.uid !== next.user?.uid || (prev.borrowers !== next.borrowers && !next.borrowers.length))
        clearFinancialCache();
    if (prev.borrowers !== next.borrowers || prev.udhaari !== next.udhaari ||
        (typeof patch !== "function" && ("borrowers" in patch || "udhaari" in patch))) {
        reportCacheByYm.clear();
    }
    const patchKeys = typeof patch === "object" && patch !== null ? Object.keys(patch) : null;
    const skipMainRender = Boolean(patchKeys && patchKeys.length === 1 && patchKeys[0] === "auditLogs");
    notifyListeners(false, skipMainRender ? { skipMainRender: true } : undefined);
}
function notifyListeners(filtersOnly, meta) {
    listeners.forEach((fn) => {
        try {
            fn(state, filtersOnly, meta);
        }
        catch (err) {
            console.warn("Store Listener Error:", err);
        }
    });
}
export function updateFilters(filterPatch) {
    state = { ...state, filters: { ...state.filters, ...filterPatch } };
    notifyListeners(true);
}
export function updateUi(uiPatch) {
    const prev = state;
    const nextUi = { ...prev.ui, ...uiPatch };
    const needsVisualRerender = ("hideAmounts" in uiPatch && uiPatch.hideAmounts !== prev.ui.hideAmounts)
        || ("theme" in uiPatch && uiPatch.theme !== prev.ui.theme);
    state = { ...prev, ui: nextUi };
    notifyListeners(false, needsVisualRerender ? undefined : { uiOnly: true });
}
export function subscribeStore(fn) {
    if (typeof fn === "function")
        listeners.add(fn);
    return () => listeners.delete(fn);
}
const confirmedFeeds = new Set();
export function noteServerSnapshot(uid, feed, meta) {
    if (state.user?.uid !== uid || isDemoSandboxActive())
        return;
    if (meta && !meta.fromCache && !meta.hasPendingWrites)
        confirmedFeeds.add(feed);
    else
        confirmedFeeds.delete(feed);
}
export function financialFeedsConfirmed() {
    return confirmedFeeds.size === 4;
}
export function resetStoreForUser(user = null) {
    confirmedFeeds.clear();
    clearFinancialCache();
    setState({
        user,
        activeYm: getIstCurrentYm(),
        borrowers: [],
        udhaari: [],
        cashbook: [],
        auditLogs: [],
        profile: {},
        settings: { autoLockMs: 300000, defaultRate: 2 },
        filters: getInitialFilters(),
        ui: {
            ...state.ui,
            hideAmounts: false,
            syncStatus: user ? "Syncing..." : "Locked",
            pendingOfflineCount: 0,
            syncError: ""
        }
    });
}
function refreshCacheDate() {
    const today = getIstTodayIso();
    if (cacheDate !== today) {
        cacheDate = today;
        clearFinancialCache();
    }
    return today;
}
export async function prepareMonthLedgers() {
    const { borrowers, user, activeYm: ym } = state;
    if (!user || !ym || borrowers.length < 64 || typeof Worker === "undefined")
        return;
    const today = refreshCacheDate();
    if (reportCacheByYm.has(ym))
        return;
    const current = () => state.user === user && state.borrowers === borrowers &&
        state.activeYm === ym && today === getIstTodayIso() && !reportCacheByYm.has(ym);
    try {
        for (let start = 0; start < borrowers.length; start += 64) {
            if (!current())
                return;
            const pending = [];
            for (const row of borrowers.slice(start, start + 64)) {
                if (!row?.id || row.isDeleted || (extractYm(row.startYm || row.loanDate) || ym) > ym)
                    continue;
                const snapshot = snapshotKey(row);
                if (snapshot === null)
                    continue;
                const old = ledgerCache.get(row.id);
                if (old?.snapshot === snapshot && old.months.has(ym))
                    continue;
                pending.push({ id: row.id, snapshot });
            }
            if (!pending.length)
                continue;
            const results = await fullLedgersInWorker(pending.map(x => JSON.parse(x.snapshot)), ym, today);
            if (!current())
                return;
            pending.forEach(({ id, snapshot }, i) => {
                const old = ledgerCache.get(id);
                const months = old?.snapshot === snapshot ? old.months : new Map();
                rememberMonth(months, ym, results[i]);
                ledgerCache.set(id, { snapshot, months });
            });
        }
    }
    catch { }
}
export function getUnifiedMonthReport(forceYm) {
    const ym = forceYm || state.activeYm || getIstCurrentYm();
    refreshCacheDate();
    const cached = reportCacheByYm.get(ym);
    if (cached)
        return cached;
    const nextCache = new Map();
    const report = assembleMonthReport(state, ym, (b) => {
        const snapshot = b.id ? snapshotKey(b) : null;
        if (!b.id || snapshot === null)
            return computeBorrowerLedger(b, ym);
        const prior = ledgerCache.get(b.id);
        const entry = prior?.snapshot === snapshot ? prior : { snapshot, months: new Map() };
        nextCache.set(b.id, entry);
        const existing = entry.months.get(ym);
        if (existing)
            return existing;
        const ledger = computeBorrowerLedger(b, ym);
        rememberMonth(entry.months, ym, ledger);
        return ledger;
    });
    ledgerCache = nextCache;
    rememberMonth(reportCacheByYm, ym, report);
    return report;
}
export function buildMonthReport(data, ym) {
    return assembleMonthReport(data, ym, b => computeBorrowerLedger(b, ym));
}
function assembleMonthReport(data, ym, ledgerFor) {
    const borrowersList = Array.isArray(data?.borrowers) ? data.borrowers : [];
    const udhaariList = Array.isArray(data?.udhaari) ? data.udhaari : [];
    const validBorrowers = borrowersList.filter((b) => {
        if (!b || b.isDeleted)
            return false;
        const sYm = extractYm(b.startYm || b.loanDate);
        return !sYm || sYm <= ym;
    });
    const rows = [];
    let totalPrincipalP = 0n, expectedIntP = 0n, collectedIntP = 0n;
    let curPendingP = 0n, pastPendingP = 0n, lateFeeTotalP = 0n, totalPendingP = 0n;
    let extraAddedP = 0n, extraReducedP = 0n, compoundedP = 0n, walletTotalP = 0n;
    let activeCount = 0, paidCount = 0, fullPaidCount = 0, partialCount = 0;
    let unpaidCount = 0, zeroInterestCount = 0, curPendingCount = 0, pastPendingCount = 0;
    validBorrowers.forEach((b) => {
        const ledger = ledgerFor(b);
        rows.push({ b, ledger });
        if (!ledger.isClosed) {
            activeCount += 1;
            totalPrincipalP += ledger.principalPaise;
            expectedIntP += ledger.monthlyInterestPaise;
            collectedIntP += ledger.collectedInMonthPaise;
            lateFeeTotalP += ledger.lateFeePaise;
            walletTotalP += ledger.walletBalancePaise;
            if (ledger.monthlyInterestPaise === 0n) {
                zeroInterestCount += 1;
            }
            else if (ledger.status === "paid") {
                fullPaidCount += 1;
            }
            else if (ledger.status === "partial") {
                partialCount += 1;
            }
            else {
                unpaidCount += 1;
            }
            if (ledger.status === "paid" || ledger.collectedInMonthPaise > 0n)
                paidCount += 1;
            if (ledger.remainingThisMonthPaise > 0n) {
                curPendingP += ledger.remainingThisMonthPaise;
                curPendingCount += 1;
            }
            if (ledger.pastDuePaise > 0n) {
                pastPendingP += ledger.pastDuePaise;
                pastPendingCount += 1;
            }
            totalPendingP += ledger.totalPayablePaise;
        }
        else if (ledger.collectedInMonthPaise > 0n) {
            collectedIntP += ledger.collectedInMonthPaise;
        }
        extraAddedP += ledger.principalEvents.addedPaise;
        extraReducedP += ledger.principalEvents.reducedPaise;
        compoundedP += ledger.principalEvents.compoundedPaise;
    });
    const udRows = [];
    let udGivenP = 0n, udPaidP = 0n, udRemP = 0n;
    const curIstYm = getIstCurrentYm();
    udhaariList.forEach((u) => {
        if (!u || u.isDeleted)
            return;
        const gYm = extractYm(u.givenYm || u.givenDate || u.createdAt) || "";
        if (gYm && gYm > ym)
            return;
        const totalAmtP = toPaise(u.amount || 0);
        const additions = Array.isArray(u.additions) ? u.additions : [];
        let amtP = totalAmtP;
        if (additions.length) {
            let totalAddP = 0n;
            let addAsOfP = 0n;
            for (const a of additions) {
                if (!a)
                    continue;
                const aP = toPaise(a.amount || 0);
                if (aP <= 0n)
                    continue;
                totalAddP += aP;
                const aYm = extractYm(a.ym || a.date || a.ts) || gYm;
                if (aYm <= ym)
                    addAsOfP += aP;
            }
            const hasOrig = u.originalAmount !== undefined && u.originalAmount !== null && String(u.originalAmount) !== "";
            const baseAmtP = hasOrig ? toPaise(u.originalAmount) : (totalAmtP > totalAddP ? totalAmtP - totalAddP : 0n);
            amtP = baseAmtP + addAsOfP;
        }
        const recorded = toPaise(u.paidAmount ?? (u.status === "paid" ? u.amount : 0));
        const retYm = extractYm(u.returnedYm || u.returnedDate);
        const convYm = extractYm(u.convertedYm || u.convertedAt);
        const isConverted = Boolean(u.convertedToBorrowerId && (!convYm || convYm <= ym));
        let dated = 0n, asOf = 0n;
        for (const p of Array.isArray(u.payments) ? u.payments : []) {
            const month = extractYm(p?.ym || p?.date || p?.ts);
            if (!month)
                continue;
            const amount = toPaise(p.amount);
            dated += amount;
            if (month <= ym)
                asOf += amount;
        }
        const undated = recorded > dated ? recorded - dated : 0n;
        const uncertain = undated > 0n && !retYm && ym < curIstYm;
        if ((retYm && retYm <= ym) || (!retYm && !uncertain))
            asOf += undated;
        const paidP = asOf > amtP ? amtP : (asOf > 0n ? asOf : 0n);
        const remP = isConverted ? 0n : (amtP > paidP ? amtP - paidP : 0n);
        const isFull = !isConverted && remP === 0n;
        if (isFull && retYm && retYm < ym)
            return;
        if (isConverted && convYm && convYm < ym)
            return;
        udGivenP += amtP;
        udPaidP += paidP;
        udRemP += remP;
        udRows.push({ ...u, givenYm: gYm, retYm, convYm, isConverted, amtP, paidP, remP, isFull, uncertain });
    });
    const collectionPct = expectedIntP > 0n
        ? Math.min(100, Number(divRoundHalfUp(collectedIntP * 100n, expectedIntP)))
        : 0;
    return {
        ym,
        rows,
        summary: {
            activeCount,
            paidCount,
            fullPaidCount,
            partialCount,
            unpaidCount,
            zeroInterestCount,
            curPendingCount,
            pastPendingCount,
            collectionPct,
            totalPrincipal: paiseToRupees(totalPrincipalP),
            expectedInterest: paiseToRupees(expectedIntP),
            collectedInterest: paiseToRupees(collectedIntP),
            currentPending: paiseToRupees(curPendingP),
            pastPending: paiseToRupees(pastPendingP),
            lateFeeTotal: paiseToRupees(lateFeeTotalP),
            totalPending: paiseToRupees(totalPendingP),
            extraPrincipalAdded: paiseToRupees(extraAddedP),
            extraPrincipalReduced: paiseToRupees(extraReducedP),
            compoundedPrincipal: paiseToRupees(compoundedP),
            advanceWalletTotal: paiseToRupees(walletTotalP)
        },
        udhaari: {
            rows: udRows,
            totalGiven: paiseToRupees(udGivenP),
            totalReturned: paiseToRupees(udPaidP),
            totalRemaining: paiseToRupees(udRemP)
        }
    };
}
