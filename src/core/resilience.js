// व्याज Infinity X - Core Self-Healing Resilience Primitives (Circuit Breaker, Exponential Backoff, PII Scrubber & SLO Tracker)
// Pure TypeScript module inside src/core so data, guardian, and features layers can all use it cleanly.
const HEAL_ACTIONS_KEY = "vyaj_self_heal_actions_v1";
const MAX_HEAL_ACTIONS = 50;
export class CircuitBreaker {
    name;
    state = "CLOSED";
    failures = 0;
    successes = 0;
    openedAt = 0;
    nextTryAt = 0;
    lastError = "";
    halfOpenProbes = 0;
    failureThreshold;
    cooldownMs;
    halfOpenMaxAttempts;
    constructor(name, options = {}) {
        this.name = name;
        this.failureThreshold = Math.max(1, options.failureThreshold ?? 3);
        this.cooldownMs = Math.max(1000, options.cooldownMs ?? 30_000);
        this.halfOpenMaxAttempts = Math.max(1, options.halfOpenMaxAttempts ?? 1);
    }
    getState() {
        if (this.state === "OPEN" && Date.now() >= this.nextTryAt) {
            this.state = "HALF_OPEN";
            this.halfOpenProbes = 0;
        }
        return this.state;
    }
    snapshot() {
        return {
            name: this.name,
            state: this.getState(),
            failures: this.failures,
            successes: this.successes,
            lastError: this.lastError,
            openedAt: this.openedAt,
            nextTryAt: this.nextTryAt
        };
    }
    reset() {
        this.state = "CLOSED";
        this.failures = 0;
        this.openedAt = 0;
        this.nextTryAt = 0;
        this.lastError = "";
        this.halfOpenProbes = 0;
    }
    canExecute() {
        const cur = this.getState();
        if (cur === "CLOSED")
            return true;
        if (cur === "HALF_OPEN") {
            if (this.halfOpenProbes < this.halfOpenMaxAttempts) {
                this.halfOpenProbes += 1;
                return true;
            }
            return false;
        }
        return false;
    }
    recordSuccess() {
        this.successes += 1;
        this.failures = 0;
        this.lastError = "";
        this.state = "CLOSED";
        this.halfOpenProbes = 0;
    }
    recordFailure(err) {
        this.failures += 1;
        this.lastError = scrubPii(err instanceof Error ? err.message : String(err || "Unknown failure")).slice(0, 180);
        if (this.state === "HALF_OPEN" || this.failures >= this.failureThreshold) {
            this.state = "OPEN";
            this.openedAt = Date.now();
            this.nextTryAt = this.openedAt + this.cooldownMs;
        }
    }
}
const circuitRegistry = new Map();
export function getCircuitBreaker(name, options) {
    let cb = circuitRegistry.get(name);
    if (!cb) {
        cb = new CircuitBreaker(name, options);
        circuitRegistry.set(name, cb);
    }
    return cb;
}
export function getAllCircuitSnapshots() {
    return Array.from(circuitRegistry.values()).map((c) => c.snapshot());
}
/**
 * Runs `fn` guarded by a named CircuitBreaker; if circuit is OPEN or `fn` fails and `fallback` is supplied,
 * seamlessly returns fallback and logs a Self-Healing action.
 */
export async function withCircuitBreaker(name, fn, options = {}) {
    const cb = getCircuitBreaker(name, options);
    if (!cb.canExecute()) {
        const err = new Error(`CIRCUIT_OPEN:${name}`);
        recordHealAction({
            layer: options.layer ?? "network",
            action: `Circuit Open (${name})`,
            outcome: options.fallback ? "fallback" : "escalated",
            detail: `Skipped failing dependency until cooldown expires`
        });
        if (options.fallback)
            return await options.fallback(err);
        throw err;
    }
    try {
        const out = await fn();
        if (cb.getState() !== "CLOSED") {
            recordHealAction({
                layer: options.layer ?? "network",
                action: `Circuit Recovered (${name})`,
                outcome: "recovered",
                detail: "Half-open probe succeeded; circuit restored to CLOSED"
            });
        }
        cb.recordSuccess();
        return out;
    }
    catch (err) {
        cb.recordFailure(err);
        if (options.fallback) {
            recordHealAction({
                layer: options.layer ?? "network",
                action: `Auto-Fallback (${name})`,
                outcome: "fallback",
                detail: scrubPii(err instanceof Error ? err.message : String(err)).slice(0, 140)
            });
            return await options.fallback(err);
        }
        throw err;
    }
}
export async function retryWithBackoff(fn, options = {}) {
    const maxAttempts = Math.max(1, options.maxAttempts ?? 3);
    const baseDelayMs = Math.max(20, options.baseDelayMs ?? 150);
    const maxDelayMs = Math.max(baseDelayMs, options.maxDelayMs ?? 4000);
    let lastErr;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        try {
            return await fn(attempt);
        }
        catch (err) {
            lastErr = err;
            const allow = options.shouldRetry ? options.shouldRetry(err, attempt) : true;
            if (!allow || attempt >= maxAttempts)
                break;
            const exp = Math.min(maxDelayMs, baseDelayMs * 2 ** (attempt - 1));
            const jitter = Math.floor(Math.random() * Math.min(120, exp * 0.25));
            await new Promise((resolve) => setTimeout(resolve, exp + jitter));
        }
    }
    throw lastErr;
}
/**
 * Scrubs Indian phone numbers, emails, rupee amounts, and sensitive tokens before error telemetry storage.
 */
export function scrubPii(input) {
    return String(input || "")
        .replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, "[EMAIL]")
        .replace(/(?:\+91[\s-]?)?\b[6-9]\d{9}\b/g, "[MOBILE]")
        .replace(/₹\s?[\d,]+(?:\.\d{1,2})?/g, "₹[AMT]")
        .replace(/\b(?:ya29\.[A-Za-z0-9_-]+|AIza[0-9A-Za-z_-]{20,})\b/g, "[TOKEN]");
}
function getStorageSafe() {
    try {
        return typeof globalThis.localStorage !== "undefined" ? globalThis.localStorage : null;
    }
    catch {
        return null;
    }
}
export function getHealActions() {
    const ls = getStorageSafe();
    if (!ls)
        return [];
    try {
        const parsed = JSON.parse(ls.getItem(HEAL_ACTIONS_KEY) || "[]");
        return Array.isArray(parsed) ? parsed : [];
    }
    catch {
        return [];
    }
}
export function clearHealActions() {
    try {
        getStorageSafe()?.removeItem(HEAL_ACTIONS_KEY);
    }
    catch { }
}
export function recordHealAction(entry) {
    const now = Date.now();
    const istTime = (() => {
        try {
            return new Date(now).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", hour12: true });
        }
        catch {
            return new Date(now).toISOString();
        }
    })();
    const rec = {
        id: `heal_${now}_${Math.random().toString(36).slice(2, 6)}`,
        ts: now,
        istTime,
        layer: entry.layer,
        action: String(entry.action || "Recovery").slice(0, 80),
        outcome: entry.outcome,
        detail: scrubPii(entry.detail || "").slice(0, 220)
    };
    const ls = getStorageSafe();
    if (ls) {
        try {
            const prev = getHealActions();
            const next = [rec, ...prev].slice(0, MAX_HEAL_ACTIONS);
            ls.setItem(HEAL_ACTIONS_KEY, JSON.stringify(next));
        }
        catch { }
    }
    return rec;
}
// Rolling 5-minute SLO tracker (error rate & automated recovery health)
const sloWindow = [];
const SLO_WINDOW_MS = 300_000;
export function recordOperationOutcome(ok) {
    const now = Date.now();
    sloWindow.push({ ts: now, ok });
    const cutoff = now - SLO_WINDOW_MS;
    while (sloWindow.length && sloWindow[0].ts < cutoff) {
        sloWindow.shift();
    }
}
export function getSloHealth() {
    const cutoff = Date.now() - SLO_WINDOW_MS;
    while (sloWindow.length && sloWindow[0].ts < cutoff) {
        sloWindow.shift();
    }
    const totalOps = sloWindow.length;
    const failedOps = sloWindow.filter((x) => !x.ok).length;
    const errorRatePct = totalOps > 0 ? Number(((failedOps / totalOps) * 100).toFixed(2)) : 0;
    return {
        totalOps,
        failedOps,
        errorRatePct,
        healthy: errorRatePct <= 1,
        recommendRollbackOrKillSwitch: totalOps >= 20 && errorRatePct > 1
    };
}
