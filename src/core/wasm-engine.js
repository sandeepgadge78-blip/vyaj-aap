import { calcInterestPaise, compareYm, computeBorrowerLedger, computeMonthCollectionBreakdown, monthExtraInterest, netCashInterest, computeMonthInterestDetails, extractYm, getAdvanceWalletBalancePaise, getIstCurrentYm, getIstTodayIso, getOpeningPrincipalPaise, paiseToRupees, parseStrictDate, rateToScaled, toPaise } from "./ledger-v16.js";
import { getCircuitBreaker, recordHealAction, recordOperationOutcome, withCircuitBreaker } from "./resilience.js";
let cachedExports = null;
let initPromise = null;
function ratePeriodCode(p) {
    const s = String(p || "monthly").toLowerCase();
    if (s === "daily")
        return 1;
    if (s === "yearly")
        return 2;
    return 0;
}
function interestTypeCode(t) {
    return String(t || "reducing").toLowerCase() === "flat" ? 1 : 0;
}
function packYm(ym) {
    const clean = String(ym || "").trim().slice(0, 7);
    const m = clean.match(/^(\d{4})-(\d{2})$/);
    if (!m)
        return 0;
    return Number(m[1]) * 12 + (Number(m[2]) - 1);
}
function packYmd(iso) {
    const chk = parseStrictDate(iso);
    if (!chk.valid)
        return 0;
    return chk.year * 10000 + chk.month * 100 + chk.day;
}
async function loadWasmBytes() {
    const isNode = typeof process !== "undefined" && Boolean(process.versions?.node);
    const wasmUrl = !isNode && typeof location !== "undefined" && location.protocol.startsWith("http") ? new URL("/src/core/wasm/vyaj_engine.wasm", location.origin) : new URL("./wasm/vyaj_engine.wasm", import.meta.url);
    if (wasmUrl.protocol === "file:" && typeof process !== "undefined" && process.versions?.node) {
        const fs = await import("node:fs/promises");
        const buf = await fs.readFile(wasmUrl);
        return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
    }
    const res = await fetch(wasmUrl);
    if (!res.ok)
        throw new Error(`Failed to fetch WASM (${res.status})`);
    return await res.arrayBuffer();
}
export async function initWasmEngine(opts = {}) {
    const cb = getCircuitBreaker("rust_wasm_engine", { failureThreshold: 2, cooldownMs: 60_000 });
    if (cachedExports)
        return true;
    if (!opts._breakerChecked && !cb.canExecute())
        return false;
    if (initPromise)
        return Boolean(await initPromise);
    initPromise = (async () => {
        try {
            const bytes = await loadWasmBytes();
            const { instance } = await WebAssembly.instantiate(bytes, {});
            const ex = instance.exports;
            if (typeof ex.wasm_abi_version !== "function" || ex.wasm_abi_version() !== 1) {
                throw new Error("Unsupported vyaj_engine WASM ABI version");
            }
            cachedExports = ex;
            cb.recordSuccess();
            return ex;
        }
        catch (err) {
            cb.recordFailure(err);
            recordHealAction({
                layer: "engine",
                action: "Rust WASM Load Fallback",
                outcome: "fallback",
                detail: err instanceof Error ? err.message : String(err)
            });
            return null;
        }
        finally {
            initPromise = null;
        }
    })();
    return Boolean(await initPromise);
}
export function isWasmEngineReady() {
    return cachedExports !== null;
}
export function getWasmEngineStatus() {
    return {
        ready: cachedExports !== null,
        circuitState: getCircuitBreaker("rust_wasm_engine").getState()
    };
}
export async function sha256HexFast(text) {
    const bytes = new TextEncoder().encode(text);
    if (cachedExports || (await initWasmEngine())) {
        const ex = cachedExports;
        const ptr = ex.alloc(bytes.length || 1);
        try {
            if (bytes.length > 0) {
                new Uint8Array(ex.memory.buffer, ptr, bytes.length).set(bytes);
            }
            const outLen = ex.wasm_sha256_hex(ptr, bytes.length);
            const outPtr = ex.wasm_last_ptr();
            const slice = new Uint8Array(ex.memory.buffer, outPtr, outLen);
            return new TextDecoder().decode(slice);
        }
        finally {
            ex.dealloc(ptr, bytes.length || 1);
        }
    }
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    return Array.from(new Uint8Array(digest))
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("");
}
export function calcInterestFastPaise(params) {
    const ex = cachedExports;
    if (ex) {
        try {
            const p = toPaise(params.principalPaise);
            const r = rateToScaled(params.rate);
            if (p >= -9000000000000000000n && p <= 9000000000000000000n && r <= 9000000000000000000n) {
                return ex.wasm_calc_interest(p, r, ratePeriodCode(params.ratePeriod), Math.max(0, Math.round(Number(params.days || 0))), params.months === undefined || params.months === null || params.months === ""
                    ? 1
                    : Math.max(0, Math.round(Number(params.months || 0))));
            }
        }
        catch {
        }
    }
    return calcInterestPaise(params);
}
export function encodeBorrowersBatchBinary(borrowers, targetYm, asOfIso = "") {
    const cleanYm = String(targetYm || getIstCurrentYm()).trim().slice(0, 7);
    const targetYmPacked = packYm(cleanYm);
    const refAsOf = asOfIso ? packYmd(asOfIso) : packYmd(getIstTodayIso());
    let totalBytes = 4;
    const prepared = new Array(borrowers.length);
    for (let i = 0; i < borrowers.length; i++) {
        const b = borrowers[i] || {};
        const closedYmStr = extractYm(b?.settlement?.date || b?.settlement?.closedAt);
        const closedYmPacked = closedYmStr ? packYm(closedYmStr) : 0;
        const isClosedFlag = b.accountStatus === "closed" ? 1 : 0;
        const defaults = (b.v16TermDefaults || b);
        const openingP = getOpeningPrincipalPaise(b);
        const baseFixedP = defaults?.fixedMonthlyInterest !== undefined && defaults.fixedMonthlyInterest !== null && String(defaults.fixedMonthlyInterest) !== ""
            ? toPaise(defaults.fixedMonthlyInterest)
            : toPaise(defaults?.fixedInterest || 0);
        const baseRatePeriod = ratePeriodCode(defaults?.ratePeriod);
        const baseInterestType = interestTypeCode(defaults?.interestType);
        const baseP = toPaise(defaults?.principal || 0);
        const baseFlatP = openingP;
        const baseRateS = rateToScaled(defaults?.rate || 0);
        const lateFeeP = toPaise(b.lateFeePerDay ?? b.lateFee ?? 0);
        const walletP = getAdvanceWalletBalancePaise(b);
        const startYmStr = extractYm(b.startYm || b.loanDate) || cleanYm;
        const startYmPacked = packYm(startYmStr);
        const dueDay = Math.max(0, Math.min(31, parseInt(String(b.interestDay || 0), 10) || 0));
        const rawTerms = Array.isArray(b.v16Terms) ? b.v16Terms : [];
        const terms = [];
        for (const t of rawTerms) {
            if (!t || !t.effectiveYm)
                continue;
            const ymP = packYm(t.effectiveYm);
            if (!ymP)
                continue;
            terms.push({
                ymPacked: ymP,
                principal: t.principal !== undefined ? toPaise(t.principal) : baseP,
                flatPrincipal: t.flatPrincipal == null ? openingP : toPaise(t.flatPrincipal),
                rateScaled: t.rate !== undefined ? rateToScaled(t.rate) : baseRateS,
                ratePeriod: ratePeriodCode(t.ratePeriod ?? defaults?.ratePeriod),
                interestType: interestTypeCode(t.interestType ?? defaults?.interestType),
                fixedInterest: t.fixedInterest !== undefined ? toPaise(t.fixedInterest) : baseFixedP
            });
        }
        const locks = [];
        if (b.v16InterestLocks && typeof b.v16InterestLocks === "object") {
            for (const [k, v] of Object.entries(b.v16InterestLocks)) {
                if (v === undefined || v === null)
                    continue;
                const ymP = packYm(k);
                if (!ymP)
                    continue;
                const lockedP = typeof v === "object"
                    ? v.interestPaise !== undefined
                        ? BigInt(String(v.interestPaise))
                        : toPaise(v.interest || 0)
                    : toPaise(v);
                locks.push({ ymPacked: ymP, interestPaise: lockedP });
            }
        }
        const paidMonths = b.paidMonths || {};
        const partialPayments = b.partialPayments || {};
        const rawCurPaidEntry = paidMonths[cleanYm];
        let paidCurFlag = rawCurPaidEntry ? 1 : 0;
        let partialCurP = toPaise(partialPayments[cleanYm] || 0);
        if (rawCurPaidEntry && typeof rawCurPaidEntry === "object" && rawCurPaidEntry.amount !== undefined && rawCurPaidEntry.amount !== null) {
            const recordedCurP = toPaise(rawCurPaidEntry.amount);
            if (recordedCurP > 0n) {
                const curExpectedIntP = computeMonthInterestDetails(b, cleanYm).interestPaise;
                if (recordedCurP < curExpectedIntP) {
                    paidCurFlag = 0;
                    partialCurP = recordedCurP;
                }
            }
        }
        const extraInMap = b.extraIn || {};
        const extraOutMap = b.extraOut || {};
        const extraOutList = Array.isArray(extraOutMap[cleanYm]) ? extraOutMap[cleanYm] : [];
        const extraInList = Array.isArray(extraInMap[cleanYm]) ? extraInMap[cleanYm] : [];
        const extraOutNonCustomP = monthExtraInterest(extraOutList);
        const pastPaidP = toPaise((b.customCashPaid || {})[cleanYm] || 0) +
            toPaise((b.manualDueCollected || {})[cleanYm] || 0);
        let directCurP = 0n;
        const isSpecialPaid = Boolean(paidMonths[cleanYm] &&
            typeof paidMonths[cleanYm] === "object" &&
            (paidMonths[cleanYm].fromCompound ||
                (paidMonths[cleanYm].fromExtra &&
                    paidMonths[cleanYm].fromExtra !== cleanYm)));
        if (extraInList.length > 0 || isSpecialPaid) {
            directCurP = computeMonthCollectionBreakdown(b, cleanYm, computeMonthInterestDetails(b, cleanYm).interestPaise).directCurPaidPaise;
        }
        else {
            directCurP = 0n;
        }
        let remainingCashPool = 0n;
        Object.entries(b.customCashPaid || {}).forEach(([k, v]) => {
            if (compareYm(k, cleanYm) <= 0)
                remainingCashPool += toPaise(v || 0);
        });
        (Array.isArray(b?.v18Compound?.history) ? b.v18Compound.history : []).forEach((h) => {
            const hYm = extractYm(h?.ym || h?.date);
            if (hYm && compareYm(hYm, cleanYm) <= 0 && toPaise(h?.addedInterest || 0) > 0n) {
                remainingCashPool += toPaise(h.addedInterest);
            }
        });
        let customPastDuesAfterPool = 0n;
        const cpd = b.customPastDues || {};
        Object.keys(cpd)
            .filter((k) => /^\d{4}-\d{2}$/.test(k) && compareYm(k, cleanYm) <= 0 && toPaise(cpd[k] || 0) > 0n)
            .sort(compareYm)
            .forEach((mKey) => {
            const origP = toPaise(cpd[mKey] || 0);
            const cutP = origP < remainingCashPool ? origP : remainingCashPool;
            remainingCashPool -= cutP;
            customPastDuesAfterPool += origP - cutP;
        });
        const histMap = new Map();
        for (const [k, v] of Object.entries(paidMonths)) {
            if (!v)
                continue;
            const ymP = packYm(k);
            if (ymP && ymP < targetYmPacked) {
                if (typeof v === "object" && v.amount !== undefined && v.amount !== null) {
                    const recP = toPaise(v.amount);
                    if (recP > 0n) {
                        const histExpP = computeMonthInterestDetails(b, k).interestPaise;
                        if (recP < histExpP) {
                            histMap.set(ymP, { paidFull: 0, partialPaise: recP });
                            continue;
                        }
                    }
                }
                histMap.set(ymP, { paidFull: 1, partialPaise: 0n });
            }
        }
        for (const [k, v] of Object.entries(partialPayments)) {
            const pVal = toPaise(v || 0);
            if (pVal <= 0n)
                continue;
            const ymP = packYm(k);
            if (ymP && ymP < targetYmPacked && !histMap.has(ymP)) {
                histMap.set(ymP, { paidFull: 0, partialPaise: pVal });
            }
        }
        const hist = Array.from(histMap.entries()).map(([ymPacked, val]) => ({ ymPacked, ...val }));
        totalBytes += 131 + terms.length * 38 + locks.length * 12 + hist.length * 13;
        prepared[i] = {
            flags: isClosedFlag,
            baseRatePeriod,
            baseInterestType,
            startYmPacked,
            closedYmPacked,
            dueDay,
            openingP,
            baseP,
            baseFlatP,
            baseRateS,
            baseFixedP,
            lateFeeP,
            walletP,
            paidCurFlag,
            partialCurP,
            directCurP,
            pastPaidP,
            extraOutNonCustomP,
            remainingCashPoolP: remainingCashPool,
            customPastDuesAfterPoolP: customPastDuesAfterPool,
            terms,
            locks,
            hist
        };
    }
    const out = new Uint8Array(totalBytes);
    const view = new DataView(out.buffer);
    let pos = 0;
    const wU8 = (v) => { view.setUint8(pos, v); pos += 1; };
    const wU16 = (v) => { view.setUint16(pos, v, true); pos += 2; };
    const wU32 = (v) => { view.setUint32(pos, v >>> 0, true); pos += 4; };
    const wI64 = (v) => { view.setBigInt64(pos, v, true); pos += 8; };
    wU32(prepared.length);
    for (const r of prepared) {
        wU8(r.flags);
        wU8(r.baseRatePeriod);
        wU8(r.baseInterestType);
        wU32(r.startYmPacked);
        wU32(r.closedYmPacked);
        wU32(targetYmPacked);
        wU32(refAsOf);
        wU8(r.dueDay);
        wI64(r.openingP);
        wI64(r.baseP);
        wI64(r.baseFlatP);
        wI64(r.baseRateS);
        wI64(r.baseFixedP);
        wI64(r.lateFeeP);
        wI64(r.walletP);
        wU8(r.paidCurFlag);
        wI64(r.partialCurP);
        wI64(r.directCurP === -1n ? 0n : r.directCurP);
        wI64(r.pastPaidP);
        wI64(r.extraOutNonCustomP);
        wI64(r.remainingCashPoolP);
        wI64(r.customPastDuesAfterPoolP);
        wU16(r.terms.length);
        for (const t of r.terms) {
            wU32(t.ymPacked);
            wI64(t.principal);
            wI64(t.flatPrincipal);
            wI64(t.rateScaled);
            wU8(t.ratePeriod);
            wU8(t.interestType);
            wI64(t.fixedInterest);
        }
        wU16(r.locks.length);
        for (const l of r.locks) {
            wU32(l.ymPacked);
            wI64(l.interestPaise);
        }
        wU16(r.hist.length);
        for (const h of r.hist) {
            wU32(h.ymPacked);
            wU8(h.paidFull);
            wI64(h.partialPaise);
        }
    }
    return out.subarray(0, pos);
}
const STATUS_MAP = {
    0: "pending",
    1: "paid",
    2: "partial",
    3: "closed"
};
function runWasmBatchWithExports(ex, borrowers, ym, asOfIso) {
    const payload = encodeBorrowersBatchBinary(borrowers, ym, asOfIso);
    const ptr = ex.alloc(payload.length || 1);
    try {
        if (payload.length > 0) {
            new Uint8Array(ex.memory.buffer, ptr, payload.length).set(payload);
        }
        const outLen = ex.wasm_compute_ledger_batch(ptr, payload.length);
        if (outLen !== borrowers.length * 72) {
            throw new Error(`WASM batch size mismatch: expected ${borrowers.length * 72}, got ${outLen}`);
        }
        const outPtr = ex.wasm_last_ptr();
        const view = new DataView(ex.memory.buffer, outPtr, outLen);
        const rows = new Array(borrowers.length);
        for (let i = 0; i < borrowers.length; i++) {
            const base = i * 72;
            const b = borrowers[i] || {};
            const status = STATUS_MAP[view.getUint8(base)] ?? "pending";
            const isLocked = view.getUint8(base + 1) === 1;
            const lateDays = view.getUint16(base + 2, true);
            const effectivePrincipalPaise = view.getBigInt64(base + 8, true);
            const monthlyInterestPaise = view.getBigInt64(base + 16, true);
            const paidThisMonthPaise = view.getBigInt64(base + 24, true);
            let collectedInMonthPaise = view.getBigInt64(base + 32, true);
            const remainingThisMonthPaise = view.getBigInt64(base + 40, true);
            const pastDuePaise = view.getBigInt64(base + 48, true);
            const lateFeePaise = view.getBigInt64(base + 56, true);
            const totalPayablePaise = view.getBigInt64(base + 64, true);
            const hasExtraIn = Array.isArray((b.extraIn || {})[ym]) && (b.extraIn || {})[ym].length > 0;
            const paidEntry = (b.paidMonths || {})[ym];
            const isSpecialPaid = Boolean(paidEntry && typeof paidEntry === "object" && (paidEntry.fromCompound || (paidEntry.fromExtra && paidEntry.fromExtra !== ym)));
            const settledYm = extractYm(b?.settlement?.date || b?.settlement?.closedAt);
            if (!hasExtraIn && !isSpecialPaid && (!b.accountStatus || b.accountStatus !== "closed" || (settledYm && settledYm >= ym))) {
                collectedInMonthPaise += paidThisMonthPaise;
            }
            if (b.accountStatus !== "closed" || (settledYm && settledYm >= ym)) {
                collectedInMonthPaise = netCashInterest(b, ym, collectedInMonthPaise);
            }
            rows[i] = {
                status,
                isLocked,
                lateDays,
                effectivePrincipalPaise,
                monthlyInterestPaise,
                paidThisMonthPaise,
                collectedInMonthPaise,
                remainingThisMonthPaise,
                pastDuePaise,
                lateFeePaise,
                totalPayablePaise
            };
        }
        return rows;
    }
    finally {
        ex.dealloc(ptr, payload.length || 1);
    }
}
export function computeBorrowerLedgersBatchSyncIfReady(borrowers, targetYm, options = {}) {
    const cb = getCircuitBreaker("rust_wasm_engine");
    if (!cachedExports || !cb.canExecute())
        return null;
    const ym = String(targetYm || getIstCurrentYm()).trim().slice(0, 7);
    const asOfIso = options.asOfIso || "";
    try {
        const rows = runWasmBatchWithExports(cachedExports, borrowers, ym, asOfIso);
        cb.recordSuccess();
        recordOperationOutcome(true);
        return { engine: "rust-wasm", rows };
    }
    catch (err) {
        cb.recordFailure(err);
        recordOperationOutcome(false);
        recordHealAction({
            layer: "engine",
            action: "WASM Sync Batch Auto-Fallback to TS",
            outcome: "fallback",
            detail: err instanceof Error ? err.message : String(err)
        });
        return null;
    }
}
export async function computeBorrowerLedgersBatchFast(borrowers, targetYm, options = {}) {
    const ym = String(targetYm || getIstCurrentYm()).trim().slice(0, 7);
    const asOfIso = options.asOfIso || "";
    const cb = getCircuitBreaker("rust_wasm_engine");
    const breakerAllowed = !options.forceTsFallback && cb.canExecute();
    const ready = breakerAllowed && (Boolean(cachedExports) || (await initWasmEngine({ _breakerChecked: true })));
    if (ready) {
        const ex = cachedExports;
        try {
            const rows = runWasmBatchWithExports(ex, borrowers, ym, asOfIso);
            cb.recordSuccess();
            recordOperationOutcome(true);
            return { engine: "rust-wasm", rows };
        }
        catch (err) {
            cb.recordFailure(err);
            recordOperationOutcome(false);
            recordHealAction({
                layer: "engine",
                action: "WASM Batch Auto-Fallback to TS",
                outcome: "fallback",
                detail: err instanceof Error ? err.message : String(err)
            });
        }
    }
    const rows = borrowers.map((b) => {
        const l = computeBorrowerLedger(b, ym, { asOfIso });
        return {
            status: l.status,
            isLocked: l.isLocked,
            lateDays: l.lateDays,
            effectivePrincipalPaise: l.effectivePrincipalPaise,
            monthlyInterestPaise: l.monthlyInterestPaise,
            paidThisMonthPaise: l.paidThisMonthPaise,
            collectedInMonthPaise: l.collectedInMonthPaise,
            remainingThisMonthPaise: l.remainingThisMonthPaise,
            pastDuePaise: l.pastDuePaise,
            lateFeePaise: l.lateFeePaise,
            totalPayablePaise: l.totalPayablePaise
        };
    });
    return { engine: "ts-bigint", rows };
}
let ledgerWorker = null;
let workerEngineKind = "idle";
let workerSeq = 0;
function getOrCreateWorker() {
    if (ledgerWorker)
        return ledgerWorker;
    if (typeof Worker === "undefined")
        return null;
    try {
        const workerUrl = typeof location !== "undefined" && location.protocol.startsWith("http") ? new URL("/src/core/ledger.worker.js", location.origin) : new URL("./ledger.worker.js", import.meta.url);
        const w = new Worker(workerUrl, { type: "module" });
        w.addEventListener("error", () => {
            try {
                w.terminate();
            }
            catch { }
            ledgerWorker = null;
            workerEngineKind = "idle";
        });
        ledgerWorker = w;
        return w;
    }
    catch {
        return null;
    }
}
function callLedgerWorker(payload, timeoutMs = 5000, transfer) {
    return new Promise((resolve, reject) => {
        const w = getOrCreateWorker();
        if (!w) {
            reject(new Error("Web Worker unavailable"));
            return;
        }
        const reqId = `lw_${Date.now()}_${++workerSeq}`;
        let settled = false;
        const cleanup = () => {
            clearTimeout(timer);
            w.removeEventListener("message", onMsg);
            w.removeEventListener("error", onErr);
        };
        const onMsg = (ev) => {
            if (!ev.data || ev.data.reqId !== reqId || settled)
                return;
            settled = true;
            cleanup();
            if (ev.data.ok)
                resolve(ev.data);
            else
                reject(new Error(ev.data.error || "Worker task failed"));
        };
        const onErr = () => {
            if (settled)
                return;
            settled = true;
            cleanup();
            try {
                w.terminate();
            }
            catch { }
            if (ledgerWorker === w) {
                ledgerWorker = null;
                workerEngineKind = "idle";
            }
            reject(new Error("Worker crashed"));
        };
        const timer = setTimeout(() => {
            if (settled)
                return;
            settled = true;
            cleanup();
            try {
                w.terminate();
            }
            catch { }
            if (ledgerWorker === w) {
                ledgerWorker = null;
                workerEngineKind = "idle";
            }
            reject(new Error("Worker timeout"));
        }, timeoutMs);
        w.addEventListener("message", onMsg);
        w.addEventListener("error", onErr);
        try {
            if (transfer && transfer.length)
                w.postMessage({ ...payload, reqId }, transfer);
            else
                w.postMessage({ ...payload, reqId });
        }
        catch (postErr) {
            if (!settled) {
                settled = true;
                cleanup();
                reject(postErr instanceof Error ? postErr : new Error("Worker postMessage failed"));
            }
        }
    });
}
export async function warmupLedgerWorker() {
    if (typeof Worker === "undefined")
        return "idle";
    return withCircuitBreaker("ledger_worker", async () => {
        const res = await callLedgerWorker({ type: "PING" }, 4000);
        workerEngineKind = res.engine || "ts-bigint";
        return workerEngineKind;
    }, { failureThreshold: 2, cooldownMs: 60_000, layer: "engine", fallback: () => "idle" });
}
export function getLedgerWorkerStatus() {
    return {
        supported: typeof Worker !== "undefined",
        active: ledgerWorker !== null,
        engine: workerEngineKind,
        circuitState: getCircuitBreaker("ledger_worker").getState()
    };
}
export async function computeBorrowerLedgersBatchInWorker(borrowers, targetYm, options = {}) {
    const ym = String(targetYm || getIstCurrentYm()).trim().slice(0, 7);
    const asOfIso = options.asOfIso || "";
    if (typeof Worker === "undefined") {
        const local = await computeBorrowerLedgersBatchFast(borrowers, ym, options);
        return { ...local, via: "main" };
    }
    return withCircuitBreaker("ledger_worker", async () => {
        const res = await callLedgerWorker({
            type: "COMPUTE_BATCH",
            borrowers: slimBorrowersForWorker(borrowers),
            ym,
            asOfIso
        });
        workerEngineKind = res.engine || "ts-bigint";
        const rows = (res.rows || []).map((r) => ({
            status: r.status,
            isLocked: r.isLocked,
            lateDays: r.lateDays,
            effectivePrincipalPaise: BigInt(r.effectivePrincipalPaise),
            monthlyInterestPaise: BigInt(r.monthlyInterestPaise),
            paidThisMonthPaise: BigInt(r.paidThisMonthPaise),
            collectedInMonthPaise: BigInt(r.collectedInMonthPaise),
            remainingThisMonthPaise: BigInt(r.remainingThisMonthPaise),
            pastDuePaise: BigInt(r.pastDuePaise),
            lateFeePaise: BigInt(r.lateFeePaise),
            totalPayablePaise: BigInt(r.totalPayablePaise)
        }));
        return { engine: workerEngineKind === "rust-wasm" ? "rust-wasm" : "ts-bigint", via: "worker", rows };
    }, {
        failureThreshold: 2,
        cooldownMs: 60_000,
        layer: "engine",
        fallback: async () => {
            const local = await computeBorrowerLedgersBatchFast(borrowers, ym, options);
            return { ...local, via: "main" };
        }
    });
}
export { paiseToRupees };
function slimBorrowersForWorker(borrowers) {
    return borrowers.map((b) => {
        const slim = { ...b };
        delete slim.versionHistory;
        delete slim.photoUrl;
        delete slim.photoData;
        delete slim.aadhaarImg;
        delete slim.panImg;
        delete slim.kycDocs;
        delete slim.signatureImg;
        delete slim.witnessPhoto;
        return slim;
    });
}
export async function fullLedgersInWorker(borrowers, ym, asOfIso) {
    if (typeof Worker === "undefined") {
        return borrowers.map((b) => computeBorrowerLedger(b, ym, { asOfIso }));
    }
    return withCircuitBreaker("ledger_worker", async () => {
        const { ledgers } = await callLedgerWorker({ type: "FULL_LEDGERS", borrowers: slimBorrowersForWorker(borrowers), ym, asOfIso }, 8000);
        if (!Array.isArray(ledgers) || ledgers.length !== borrowers.length) {
            throw new Error("Incomplete ledger batch");
        }
        return ledgers;
    }, {
        failureThreshold: 2,
        cooldownMs: 60_000,
        layer: "engine",
        fallback: () => borrowers.map((b) => computeBorrowerLedger(b, ym, { asOfIso }))
    });
}
function aggregatePortfolioRows(rows) {
    let totalPrincipalPaise = 0n;
    let totalMonthlyInterestPaise = 0n;
    let totalCollectedPaise = 0n;
    let totalRemainingPaise = 0n;
    let totalPastDuePaise = 0n;
    let totalLateFeePaise = 0n;
    let totalPayablePaise = 0n;
    const counts = { paid: 0, partial: 0, unpaid: 0, overdue: 0, closed: 0 };
    for (const r of rows) {
        if (r.status === "closed") {
            counts.closed += 1;
            totalCollectedPaise += r.collectedInMonthPaise;
            continue;
        }
        totalPrincipalPaise += r.effectivePrincipalPaise;
        totalMonthlyInterestPaise += r.monthlyInterestPaise;
        totalCollectedPaise += r.collectedInMonthPaise;
        totalRemainingPaise += r.remainingThisMonthPaise;
        totalPastDuePaise += r.pastDuePaise;
        totalLateFeePaise += r.lateFeePaise;
        totalPayablePaise += r.totalPayablePaise;
        if (r.status === "paid")
            counts.paid += 1;
        else if (r.status === "partial")
            counts.partial += 1;
        else
            counts.unpaid += 1;
        if (r.lateDays > 0 || r.pastDuePaise > 0n)
            counts.overdue += 1;
    }
    return {
        totalPrincipalPaise,
        totalMonthlyInterestPaise,
        totalCollectedPaise,
        totalRemainingPaise,
        totalPastDuePaise,
        totalLateFeePaise,
        totalPayablePaise,
        counts
    };
}
export async function computeMonthlyPortfolioReportInWorker(borrowers, targetYm, options = {}) {
    const ym = String(targetYm || getIstCurrentYm()).trim().slice(0, 7);
    const asOfIso = options.asOfIso || "";
    if (typeof Worker === "undefined") {
        const local = await computeBorrowerLedgersBatchFast(borrowers, ym, options);
        return { engine: local.engine, via: "main", ...aggregatePortfolioRows(local.rows) };
    }
    return withCircuitBreaker("ledger_worker", async () => {
        const res = await callLedgerWorker({ type: "PORTFOLIO_REPORT", borrowers: slimBorrowersForWorker(borrowers), ym, asOfIso }, 8000);
        if (!res.summary)
            throw new Error("Empty worker portfolio report");
        workerEngineKind = res.engine || "ts-bigint";
        return {
            engine: workerEngineKind === "rust-wasm" ? "rust-wasm" : "ts-bigint",
            via: "worker",
            totalPrincipalPaise: BigInt(res.summary.totalPrincipalPaise),
            totalMonthlyInterestPaise: BigInt(res.summary.totalMonthlyInterestPaise),
            totalCollectedPaise: BigInt(res.summary.totalCollectedPaise),
            totalRemainingPaise: BigInt(res.summary.totalRemainingPaise),
            totalPastDuePaise: BigInt(res.summary.totalPastDuePaise),
            totalLateFeePaise: BigInt(res.summary.totalLateFeePaise),
            totalPayablePaise: BigInt(res.summary.totalPayablePaise),
            counts: res.summary.counts
        };
    }, {
        failureThreshold: 2,
        cooldownMs: 60_000,
        layer: "engine",
        fallback: async () => {
            const local = await computeBorrowerLedgersBatchFast(borrowers, ym, options);
            return { engine: local.engine, via: "main", ...aggregatePortfolioRows(local.rows) };
        }
    });
}
