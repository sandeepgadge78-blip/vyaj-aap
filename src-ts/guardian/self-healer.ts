// व्याज Infinity X - True Self-Healing Runtime Engine (src-ts/guardian/self-healer.ts)
// वैशिष्ट्ये: Feature Error Boundaries, Local Cache Auto-Repair, PII-Scrubbed Telemetry,
// SLO Health Monitor, Circuit Breaker Visibility व Safe Auto-Remediation Pass.

import {
  getAllCircuitSnapshots,
  getHealActions,
  getSloHealth,
  recordHealAction,
  recordOperationOutcome,
  retryWithBackoff,
  scrubPii,
  withCircuitBreaker
} from "../core/resilience.js";
import { getRemoteKillSwitchStatus, isFeatureEnabled } from "../core/feature-flags.js";
import { getLedgerWorkerStatus, getWasmEngineStatus } from "../core/wasm-engine.js";
import { esc } from "../ui/dom-utils.js";

// हे सुरक्षित डेटा कीज कधीही Auto-Repair मध्ये पुसले जात नाहीत
const PROTECTED_STORAGE_PREFIXES = [
  "hishob_emergency_vault",
  "vyaj_aap_auto_snapshot_backups",
  "vyaj_recent_tx_ids",
  "vyaj_offline_device_salt",
  "vyaj_aap_pin_",
  "vyaj_aap_bio_",
  "vyaj_legacy_pin_owner",
  "vyaj_theme_ent",
  "vyaj_failed_audit_count_v1",
  "vyaj_gdrive_meta_"
];

// हे तात्पुरते/कॅश कीज खराब (corrupt JSON) झाल्यास सुरक्षितपणे दुरुस्त/रीसेट करता येतात
const REPAIRABLE_JSON_KEYS = [
  "vyaj_aap_error_logs_v1",
  "vyaj_self_heal_actions_v1",
  "vyaj_infinity_version_baseline_v1",
  "vyaj_infinity_modes_v1",
  "vyaj_remote_kill_switches_v1"
];

export interface ErrorBoundaryResult<T> {
  ok: boolean;
  value?: T;
  recovered: boolean;
  errorMessage?: string;
}

/**
 * Isolates a UI section or feature action inside an Error Boundary.
 * If rendering or execution fails, the rest of the app continues running and a clean Marathi recovery UI is rendered.
 */
export async function runWithErrorBoundary<T>(
  sectionId: string,
  fn: () => Promise<T> | T,
  options: {
    container?: HTMLElement | null;
    onRetry?: () => void;
    fallbackValue?: T;
    autoRetryOnce?: boolean;
  } = {}
): Promise<ErrorBoundaryResult<T>> {
  const execute = async (): Promise<T> => {
    const out = await fn();
    recordOperationOutcome(true);
    return out;
  };

  try {
    const val = await execute();
    return { ok: true, value: val, recovered: false };
  } catch (firstErr) {
    if (options.autoRetryOnce) {
      try {
        const retried = await execute();
        recordHealAction({
          layer: "ui",
          action: `Error Boundary Auto-Retry (${sectionId})`,
          outcome: "recovered",
          detail: "Transient section render error resolved on immediate retry"
        });
        return { ok: true, value: retried, recovered: true };
      } catch {
        // Proceed to isolated fallback UI
      }
    }

    recordOperationOutcome(false);
    const cleanMsg = scrubPii(firstErr instanceof Error ? firstErr.message : String(firstErr || "Render Error"));
    recordHealAction({
      layer: "ui",
      action: `Section Isolated (${sectionId})`,
      outcome: "fallback",
      detail: cleanMsg
    });

    if (options.container) {
      const retryId = `ebRetry_${sectionId.replace(/[^a-zA-Z0-9_-]/g, "")}`;
      options.container.innerHTML = `
        <div class="meta-box" style="border-left:3px solid var(--warn); padding:10px 12px; margin:6px 0;">
          <div class="row-between" style="gap:8px; margin-bottom:4px;">
            <strong style="font-size:0.82rem;">⚠️ हा विभाग तात्पुरता रीसेट केला आहे</strong>
            <button type="button" class="xs primary" id="${esc(retryId)}">पुन्हा प्रयत्न करा</button>
          </div>
          <div class="muted" style="font-size:0.7rem;">इतर सर्व अ‍ॅप आणि तुमचा डेटा १००% सुरक्षित व सुरू आहे. (${esc(cleanMsg.slice(0, 90))})</div>
        </div>
      `;
      if (options.onRetry) {
        options.container.querySelector(`#${retryId}`)?.addEventListener("click", () => {
          try {
            options.onRetry?.();
          } catch {}
        });
      }
    }

    return { ok: false, value: options.fallbackValue, recovered: true, errorMessage: cleanMsg };
  }
}

function isProtectedKey(key: string): boolean {
  return PROTECTED_STORAGE_PREFIXES.some((prefix) => key.startsWith(prefix));
}

export interface LocalRepairReport {
  checkedKeys: number;
  repairedKeys: string[];
  protectedUntouched: number;
}

/**
 * Scans repairable localStorage caches for corrupted JSON and safely resets ONLY damaged entries
 * while strictly leaving all financial vaults, snapshots, and offline tx IDs untouched.
 */
export function verifyAndRepairLocalStorage(): LocalRepairReport {
  const repairedKeys: string[] = [];
  let checkedKeys = 0;
  let protectedUntouched = 0;

  let ls: Storage | null = null;
  try {
    ls = typeof globalThis.localStorage !== "undefined" ? globalThis.localStorage : null;
  } catch {
    ls = null;
  }
  if (!ls) return { checkedKeys: 0, repairedKeys: [], protectedUntouched: 0 };

  const allKeys: string[] = [];
  for (let i = 0; i < ls.length; i++) {
    const k = ls.key(i);
    if (k) allKeys.push(k);
  }

  for (const key of allKeys) {
    if (isProtectedKey(key)) {
      protectedUntouched += 1;
      continue;
    }
    const isRepairable = REPAIRABLE_JSON_KEYS.some((prefix) => key === prefix || key.startsWith(`${prefix}:`));
    if (!isRepairable) continue;
    checkedKeys += 1;

    const raw = ls.getItem(key);
    if (!raw) continue;
    try {
      const parsed = JSON.parse(raw);
      if (parsed === null && raw.trim() !== "null") throw new Error("Invalid null parse");
    } catch {
      ls.removeItem(key);
      repairedKeys.push(key);
    }
  }

  if (repairedKeys.length > 0) {
    recordHealAction({
      layer: "storage",
      action: "Corrupted Local Cache Repaired",
      outcome: "recovered",
      detail: `Reset damaged cache keys: ${repairedKeys.join(", ")}`
    });
  }

  return { checkedKeys, repairedKeys, protectedUntouched };
}

export interface SystemHealthSnapshot {
  checkedAt: string;
  slo: ReturnType<typeof getSloHealth>;
  wasmEngine: ReturnType<typeof getWasmEngineStatus>;
  workerEngine: ReturnType<typeof getLedgerWorkerStatus>;
  circuits: ReturnType<typeof getAllCircuitSnapshots>;
  remoteKillSwitch: ReturnType<typeof getRemoteKillSwitchStatus>;
  localRepair: LocalRepairReport;
  recentHealActions: ReturnType<typeof getHealActions>;
}

/**
 * Executes a non-destructive automatic self-healing pass and returns full observability snapshot.
 */
export function runSystemSelfHealPass(): SystemHealthSnapshot {
  const localRepair = verifyAndRepairLocalStorage();
  const slo = getSloHealth();
  if (slo.recommendRollbackOrKillSwitch) {
    recordHealAction({
      layer: "feature",
      action: "SLO Breach Detected (>1% error rate)",
      outcome: "escalated",
      detail: `5m errorRate=${slo.errorRatePct}% (${slo.failedOps}/${slo.totalOps}) — Safe Mode / Kill Switch advised`
    });
  }

  return {
    checkedAt: new Date().toISOString(),
    slo,
    wasmEngine: getWasmEngineStatus(),
    workerEngine: getLedgerWorkerStatus(),
    circuits: getAllCircuitSnapshots(),
    remoteKillSwitch: getRemoteKillSwitchStatus(),
    localRepair,
    recentHealActions: getHealActions().slice(0, 15)
  };
}

/**
 * Generates a PII-scrubbed diagnostic bundle suitable for automated AI triage PR creation or developer support.
 */
export function buildSanitizedDiagnosticReport(rawErrorText = ""): string {
  const snap = runSystemSelfHealPass();
  const lines = [
    "=== Vyaj Infinity X — Self-Healing Telemetry Report (PII-Scrubbed) ===",
    `Timestamp: ${snap.checkedAt}`,
    `Engine: ${snap.wasmEngine.ready ? "Rust WASM (Active)" : "TS BigInt Fallback"} | WASM Circuit: ${snap.wasmEngine.circuitState}`,
    `Web Worker: ${snap.workerEngine.active ? snap.workerEngine.engine : snap.workerEngine.supported ? "idle" : "unsupported"} | Worker Circuit: ${snap.workerEngine.circuitState}`,
    `5-Min SLO: ${snap.slo.errorRatePct}% error rate (${snap.slo.failedOps}/${snap.slo.totalOps}) | Healthy: ${snap.slo.healthy}`,
    `Remote Killed Features: ${snap.remoteKillSwitch.killed.join(", ") || "none"}`,
    `Local Cache Repaired Keys: ${snap.localRepair.repairedKeys.join(", ") || "none"} (Protected untouched: ${snap.localRepair.protectedUntouched})`,
    `System Guardian Flag: ${isFeatureEnabled("systemGuardian")}`
  ];

  if (snap.circuits.length > 0) {
    lines.push("--- Circuits ---");
    snap.circuits.forEach((c) => {
      lines.push(`• ${c.name}: ${c.state} (failures=${c.failures}, successes=${c.successes})${c.lastError ? ` | last=${c.lastError}` : ""}`);
    });
  }

  if (snap.recentHealActions.length > 0) {
    lines.push("--- Recent Self-Healing Actions ---");
    snap.recentHealActions.slice(0, 10).forEach((a) => {
      lines.push(`• [${a.istTime}] [${a.layer}] ${a.action} -> ${a.outcome}: ${a.detail}`);
    });
  }

  if (rawErrorText) {
    lines.push("--- Scrubbed Error Context ---");
    lines.push(scrubPii(rawErrorText));
  }

  return lines.join("\n");
}

export { withCircuitBreaker, retryWithBackoff, scrubPii, getSloHealth, getHealActions };
