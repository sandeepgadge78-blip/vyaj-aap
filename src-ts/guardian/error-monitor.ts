// व्याज Infinity X - Error Monitoring व Crash Recovery Engine (src-ts/guardian/error-monitor.ts)

import { getIstParts } from "../core/ledger-v16.js";
import { recordHealAction, recordOperationOutcome, scrubPii } from "../core/resilience.js";
import { esc } from "../ui/dom-utils.js";

const ERROR_LOG_KEY = "vyaj_aap_error_logs_v1";
const MAX_ERROR_LOGS = 40;

let monitorInitialized = false;
let burstCount = 0;
let burstWindowStart = 0;

export interface AppErrorLogEntry {
  id: string;
  ts: number;
  istTime: string;
  source: string;
  message: string;
  file: string;
  line: number;
  stack: string;
  online: boolean;
  count?: number;
}

function getIstTimestampLabel(): string {
  try {
    const now = new Date();
    const p = getIstParts(now);
    const timeStr = now.toLocaleTimeString("en-IN", {
      timeZone: "Asia/Kolkata",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: true
    });
    return `${p.isoDate} ${timeStr}`;
  } catch {
    return new Date().toISOString();
  }
}

function normalizeError(err: unknown): { message: string; stack: string } {
  if (!err) return { message: "अज्ञात तांत्रिक एरर", stack: "" };
  if (typeof err === "string") return { message: scrubPii(err).slice(0, 320), stack: "" };
  const e = err as { message?: unknown; reason?: unknown; code?: unknown; stack?: unknown };
  const msg = scrubPii(String(e.message || e.reason || e.code || err)).slice(0, 320);
  const stack = e.stack ? scrubPii(String(e.stack).split("\n").slice(0, 4).join(" | ")).slice(0, 420) : "";
  return { message: msg, stack };
}

export function getErrorLogs(): AppErrorLogEntry[] {
  try {
    const raw = JSON.parse(localStorage.getItem(ERROR_LOG_KEY) || "[]");
    return Array.isArray(raw) ? raw : [];
  } catch {
    try {
      localStorage.removeItem(ERROR_LOG_KEY);
      recordHealAction({
        layer: "storage",
        action: "Repaired Error Log Cache",
        outcome: "recovered",
        detail: "Cleared corrupted error log JSON automatically"
      });
    } catch {}
    return [];
  }
}

export function clearErrorLogs(): void {
  try {
    localStorage.removeItem(ERROR_LOG_KEY);
  } catch {}
}

export function captureAppError(
  source = "APP",
  err: unknown = null,
  meta: { file?: string; line?: number; stack?: string } = {}
): AppErrorLogEntry | null {
  try {
    const { message, stack } = normalizeError(err);
    const entry: AppErrorLogEntry = {
      id: `err_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      ts: Date.now(),
      istTime: getIstTimestampLabel(),
      source: String(source || "APP").slice(0, 40),
      message,
      file: String(meta.file || "").slice(0, 140),
      line: meta.line ? Number(meta.line) : 0,
      stack: stack || scrubPii(String(meta.stack || "")).slice(0, 420),
      online: typeof navigator !== "undefined" ? navigator.onLine : true
    };

    recordOperationOutcome(false);

    // १० सेकंदांत ३+ गंभीर एरर्स आल्यास आपोआप Crash Recovery पट्टी दाखवा (dedupe करण्यापूर्वी मोजा)
    const now = Date.now();
    if (now - burstWindowStart > 10000) {
      burstWindowStart = now;
      burstCount = 1;
    } else {
      burstCount += 1;
      if (burstCount >= 3) {
        recordHealAction({
          layer: "ui",
          action: "Burst Error Recovery Banner",
          outcome: "fallback",
          detail: `Detected ${burstCount} errors within 10s (${entry.source})`
        });
        showCrashRecoveryBanner("वारंवार तांत्रिक त्रुटी आढळल्या. Safe Recovery वापरून अ‍ॅप पुन्हा सुरू करा.");
      }
    }

    const prev = getErrorLogs();
    if (prev[0] && prev[0].message === entry.message && prev[0].source === entry.source && entry.ts - prev[0].ts < 5000) {
      prev[0].count = (prev[0].count || 1) + 1;
      prev[0].istTime = entry.istTime;
      localStorage.setItem(ERROR_LOG_KEY, JSON.stringify(prev));
      return prev[0];
    }

    const next = [{ ...entry, count: 1 }, ...prev].slice(0, MAX_ERROR_LOGS);
    localStorage.setItem(ERROR_LOG_KEY, JSON.stringify(next));

    return entry;
  } catch {
    return null;
  }
}

export function buildErrorReportText(): string {
  const logs = getErrorLogs();
  if (!logs.length) return "✅ व्याज Infinity X — कोणताही एरर नोंदवलेला नाही.";

  const header = [
    "=== व्याज Infinity X — Error Monitor Report ===",
    `वेळ (IST): ${getIstTimestampLabel()}`,
    `एकूण नोंदी: ${logs.length} | नेटवर्क: ${typeof navigator !== "undefined" && navigator.onLine ? "Online" : "Offline"}`,
    "----------------------------------------------"
  ];

  const lines = logs.slice(0, 20).map((l, idx) => {
    const loc = l.file ? ` (${l.file}${l.line ? `:${l.line}` : ""})` : "";
    const rep = (l.count || 1) > 1 ? ` [x${l.count}]` : "";
    return `${idx + 1}. [${l.istTime}] [${l.source}]${rep} ${l.message}${loc}`;
  });

  return [...header, ...lines].join("\n");
}

export async function triggerSafeRecovery({ clearCache = false }: { clearCache?: boolean } = {}): Promise<void> {
  try {
    if (clearCache && typeof window !== "undefined" && "caches" in window) {
      const keys = await caches.keys();
      await Promise.all(keys.map((k) => caches.delete(k)));
    }
    if (clearCache && typeof navigator !== "undefined" && "serviceWorker" in navigator) {
      const regs = await navigator.serviceWorker.getRegistrations();
      await Promise.all(regs.map((r) => r.update().catch(() => {})));
    }
  } catch {}
  if (typeof window !== "undefined") window.location.reload();
}

export function showCrashRecoveryBanner(msg = "तांत्रिक त्रुटी आढळली. तुमचा डेटा १००% सुरक्षित आहे."): void {
  if (typeof document === "undefined" || !document.body) return;
  if (document.getElementById("vyajCrashRecoveryBar")) return;

  const bar = document.createElement("div");
  bar.id = "vyajCrashRecoveryBar";
  bar.style.cssText = [
    "position:fixed",
    "top:10px",
    "left:10px",
    "right:10px",
    "z-index:9998",
    "background:#2a1215",
    "color:#fee2e2",
    "border:1px solid #f07178",
    "border-radius:12px",
    "padding:10px 12px",
    "box-shadow:0 8px 24px rgba(0,0,0,0.45)",
    "font-size:0.78rem"
  ].join(";");

  bar.innerHTML = `
    <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; margin-bottom:7px;">
      <strong>🚨 Safe Crash Recovery</strong>
      <button type="button" id="crCloseBtn" style="background:transparent; color:#fca5a5; border:none; font-size:0.9rem; cursor:pointer;">✕</button>
    </div>
    <div style="margin-bottom:8px; opacity:0.95;">${esc(msg)}</div>
    <div style="display:flex; gap:6px; flex-wrap:wrap;">
      <button type="button" id="crReloadBtn" style="flex:1; padding:6px 10px; border-radius:8px; background:#16a34a; color:#fff; border:none; font-weight:700; cursor:pointer;">🔄 साधा Reload</button>
      <button type="button" id="crDeepBtn" style="flex:1; padding:6px 10px; border-radius:8px; background:#d97706; color:#fff; border:none; font-weight:700; cursor:pointer;">🛡️ Cache Clean Recovery</button>
    </div>
  `;

  document.body.appendChild(bar);
  bar.querySelector("#crCloseBtn")?.addEventListener("click", () => bar.remove());
  bar.querySelector("#crReloadBtn")?.addEventListener("click", () => void triggerSafeRecovery({ clearCache: false }));
  bar.querySelector("#crDeepBtn")?.addEventListener("click", () => void triggerSafeRecovery({ clearCache: true }));
}

export function initErrorMonitor(): void {
  if (monitorInitialized || typeof window === "undefined") return;
  monitorInitialized = true;

  window.addEventListener("error", (ev) => {
    const fileName = ev.filename ? String(ev.filename).split("/").slice(-2).join("/") : "";
    captureAppError("JS_ERROR", ev.error || ev.message || "Script Error", {
      file: fileName,
      line: ev.lineno || 0
    });
  });

  window.addEventListener("unhandledrejection", (ev) => {
    const reason = ev.reason as { code?: unknown; name?: unknown } | undefined;
    const code = String(reason?.code || reason?.name || "");
    if (code === "AbortError" || code === "NotAllowedError" || code === "auth/popup-closed-by-user") {
      return;
    }
    captureAppError("PROMISE_ERROR", reason || "Unhandled Promise Rejection");
  });

  try {
    if (typeof PerformanceObserver !== "undefined") {
      const po = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          const dur = Math.round(entry.duration || 0);
          if (dur > 50) {
            perfTelemetry.longTaskCount += 1;
            perfTelemetry.totalBlockingMs += dur - 50;
            if (dur > perfTelemetry.maxTaskMs) perfTelemetry.maxTaskMs = dur;
            perfTelemetry.lastTaskAt = new Date().toISOString();
          }
        }
      });
      po.observe({ type: "longtask", buffered: true });
    }
  } catch { /* longtask observer unsupported */ }
}
export interface PerfTelemetrySnapshot {
  longTaskCount: number;
  maxTaskMs: number;
  totalBlockingMs: number;
  lastTaskAt: string;
}
const perfTelemetry: PerfTelemetrySnapshot = { longTaskCount: 0, maxTaskMs: 0, totalBlockingMs: 0, lastTaskAt: "" };

export function getPerfTelemetrySnapshot(): PerfTelemetrySnapshot {
  return { ...perfTelemetry };
}


// Keep a bounded summary in memory. Only fixed feature labels, never account data.
const timings = new Map<string, { count: number; last: number; max: number }>();
export function recordTiming(label: string, started: number): void {
  const last = Math.round(performance.now() - started);
  const prev = timings.get(label);
  if (!prev && timings.size >= 40) timings.delete(timings.keys().next().value!);
  timings.set(label, { count: (prev?.count || 0) + 1, last, max: Math.max(last, prev?.max || 0) });
}
export function featureTimings() {
  return Array.from(timings, ([label, stats]) => ({ label, ...stats })).sort((a, b) => b.max - a.max);
}
