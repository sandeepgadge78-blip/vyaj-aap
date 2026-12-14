// व्याज Infinity X - Adaptive Feature Manager, Operating Modes & Remote Kill Switch (src-ts/core/feature-flags.ts)

import type { OperatingModeId } from "../types/domain.js";
import { recordHealAction } from "./resilience.js";

const BASE_STORAGE_KEY = "vyaj_infinity_modes_v1";
const REMOTE_KILL_STORAGE_KEY = "vyaj_remote_kill_switches_v1";

// हे ४ सुरक्षा व विश्वासार्हतेचे नियम कोणत्याही मोडमध्ये कधीही बंद होत नाहीत
export const ALWAYS_ON_GUARDS = Object.freeze({
  securityPinAndAuth: true,
  financialValidation: true,
  duplicateProtection: true,
  backupAndAudit: true
});

export interface OperatingModePreset {
  id: OperatingModeId;
  labelMr: string;
  descMr: string;
  features: Record<string, boolean>;
}

export const OPERATING_MODES: Readonly<Record<OperatingModeId, OperatingModePreset>> = Object.freeze({
  simple: {
    id: "simple",
    labelMr: "Simple",
    descMr: "दैनंदिन स्वच्छ हिशोब (डॅशबोर्ड, ग्राहक, व्याज वसुली, PDF)",
    features: {
      udhaari: true,
      monthActivity: true,
      interestPreview: true,
      emiCalculator: true,
      cashbook: false,
      deviceAutoBackup: true,
      bankingV16Controls: false,
      analyticsCharts: false,
      financialAudit: true,
      systemGuardian: false,
      systemInfo: true,
      timeMachine: false,
      versionCompare: false,
      simulationMode: false,
      voiceAndOcr: false
    }
  },
  pro: {
    id: "pro",
    labelMr: "Pro",
    descMr: "व्यवसाय व्यवस्थापन (कॅशबुक, बँकिंग कंट्रोल्स, Analytics, डॉक्युमेंट्स)",
    features: {
      udhaari: true,
      monthActivity: true,
      interestPreview: true,
      emiCalculator: true,
      cashbook: true,
      deviceAutoBackup: true,
      bankingV16Controls: true,
      analyticsCharts: true,
      financialAudit: true,
      systemGuardian: true,
      systemInfo: true,
      timeMachine: false,
      versionCompare: true,
      simulationMode: false,
      voiceAndOcr: true
    }
  },
  enterprise360: {
    id: "enterprise360",
    labelMr: "Enterprise 360",
    descMr: "संपूर्ण बिझनेस कंट्रोल (सर्व Features, Financial Intelligence, Audit, OCR/Voice, Time Machine व System Monitor)",
    features: {
      udhaari: true,
      monthActivity: true,
      interestPreview: true,
      emiCalculator: true,
      cashbook: true,
      deviceAutoBackup: true,
      bankingV16Controls: true,
      analyticsCharts: true,
      financialAudit: true,
      systemGuardian: true,
      systemInfo: true,
      timeMachine: true,
      versionCompare: true,
      simulationMode: true,
      voiceAndOcr: true
    }
  }
});

interface SavedFeatureConfig {
  mode: OperatingModeId;
  overrides: Record<string, boolean>;
}

export interface RemoteKillSwitchPayload {
  killedFeatures?: Record<string, boolean>;
  canaryRollouts?: Record<string, number>; // 0..100 % rollout
  minSupportedVersion?: string;
  updatedAt?: string;
}

function normalizeModeId(id: string | undefined): OperatingModeId {
  if (id === "ultra") return "enterprise360"; // जुना Ultra मोड आपोआप Enterprise 360 वर सुरक्षित अपग्रेड करा
  if (id === "simple" || id === "pro" || id === "enterprise360") return id;
  return "enterprise360";
}

let activeUid = "";
let currentConfig: SavedFeatureConfig = loadSavedConfig("");
let remoteKillSwitches: Record<string, boolean> = loadRemoteKillSwitches();
let canaryBuckets: Record<string, number> = {};
const listeners = new Set<(snap: ReturnType<typeof getFeatureState>) => void>();

function storageKeyFor(uid = activeUid): string {
  return uid ? `${BASE_STORAGE_KEY}:${uid}` : BASE_STORAGE_KEY;
}

function getLs(): Storage | null {
  try {
    return typeof globalThis.localStorage !== "undefined" ? globalThis.localStorage : null;
  } catch {
    return null;
  }
}

function loadSavedConfig(uid = activeUid): SavedFeatureConfig {
  try {
    const ls = getLs();
    if (!ls) return { mode: "enterprise360", overrides: {} };
    const rawStr = ls.getItem(storageKeyFor(uid)) || (uid ? null : ls.getItem(BASE_STORAGE_KEY));
    const raw = JSON.parse(rawStr || "null");
    if (raw && raw.mode) {
      return {
        mode: normalizeModeId(raw.mode),
        overrides: raw.overrides && typeof raw.overrides === "object" ? raw.overrides : {}
      };
    }
  } catch {}
  return { mode: "enterprise360", overrides: {} };
}

function loadRemoteKillSwitches(): Record<string, boolean> {
  try {
    const ls = getLs();
    const raw = JSON.parse(ls?.getItem(REMOTE_KILL_STORAGE_KEY) || "null");
    if (raw && typeof raw.killedFeatures === "object" && raw.killedFeatures !== null) {
      return { ...raw.killedFeatures };
    }
  } catch {}
  return {};
}

function persistConfig(): void {
  try {
    getLs()?.setItem(storageKeyFor(activeUid), JSON.stringify(currentConfig));
  } catch {}
}

function stableUserBucket(uid: string, featureKey: string): number {
  const seed = `${uid || "anon"}:${featureKey}`;
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) % 100;
}

/**
 * Applies remote kill switches and canary percentages (e.g. from Firebase Remote Config / server flags).
 * Security guards (`ALWAYS_ON_GUARDS`) can NEVER be remotely disabled.
 */
export function applyRemoteKillSwitches(payload: RemoteKillSwitchPayload): void {
  const nextKilled: Record<string, boolean> = {};
  if (payload?.killedFeatures && typeof payload.killedFeatures === "object") {
    for (const [k, v] of Object.entries(payload.killedFeatures)) {
      if (Object.prototype.hasOwnProperty.call(ALWAYS_ON_GUARDS, k)) continue;
      if (v === true) nextKilled[k] = true;
    }
  }
  remoteKillSwitches = nextKilled;
  canaryBuckets =
    payload?.canaryRollouts && typeof payload.canaryRollouts === "object"
      ? { ...payload.canaryRollouts }
      : {};

  try {
    getLs()?.setItem(
      REMOTE_KILL_STORAGE_KEY,
      JSON.stringify({ killedFeatures: remoteKillSwitches, updatedAt: payload?.updatedAt || new Date().toISOString() })
    );
  } catch {}

  const killedNames = Object.keys(remoteKillSwitches);
  if (killedNames.length > 0) {
    recordHealAction({
      layer: "feature",
      action: "Remote Kill Switch Applied",
      outcome: "fallback",
      detail: `Disabled features: ${killedNames.join(", ")}`
    });
  }
  notify();
}

export function getRemoteKillSwitchStatus(): { killed: string[]; canaryRollouts: Record<string, number> } {
  return {
    killed: Object.keys(remoteKillSwitches).filter((k) => remoteKillSwitches[k]),
    canaryRollouts: { ...canaryBuckets }
  };
}

export function reloadFeatureFlagsForUser(uid = "") {
  activeUid = String(uid || "").trim();
  currentConfig = loadSavedConfig(activeUid);
  remoteKillSwitches = loadRemoteKillSwitches();
  notify();
  return getFeatureState();
}

function notify(): void {
  const snap = getFeatureState();
  listeners.forEach((fn) => {
    try {
      fn(snap);
    } catch (err) {
      console.warn("FeatureFlag Listener Error:", err);
    }
  });
}

export function getOperatingMode(): OperatingModeId {
  return currentConfig.mode;
}

export function setOperatingMode(modeId: string): boolean {
  const cleanId = normalizeModeId(modeId);
  if (!OPERATING_MODES[cleanId]) return false;
  currentConfig = { mode: cleanId, overrides: {} };
  persistConfig();
  notify();
  return true;
}

export function setFeatureOverride(featureKey: string, enabled: boolean): boolean {
  if (Object.prototype.hasOwnProperty.call(ALWAYS_ON_GUARDS, featureKey)) {
    return false; // सुरक्षा व बॅकअप नियम कधीही बंद करता येणार नाहीत
  }
  currentConfig.overrides = { ...currentConfig.overrides, [featureKey]: Boolean(enabled) };
  persistConfig();
  notify();
  return true;
}

export function isFeatureEnabled(featureKey: string): boolean {
  if (Object.prototype.hasOwnProperty.call(ALWAYS_ON_GUARDS, featureKey)) return true;
  if (remoteKillSwitches[featureKey] === true) return false;
  if (Object.prototype.hasOwnProperty.call(canaryBuckets, featureKey)) {
    const pct = Number(canaryBuckets[featureKey]);
    if (Number.isFinite(pct) && pct < 100) {
      if (pct <= 0 || stableUserBucket(activeUid, featureKey) >= pct) return false;
    }
  }
  if (Object.prototype.hasOwnProperty.call(currentConfig.overrides, featureKey)) {
    return Boolean(currentConfig.overrides[featureKey]);
  }
  const preset = OPERATING_MODES[currentConfig.mode] || OPERATING_MODES.enterprise360;
  return Boolean(preset.features[featureKey]);
}

export function getFeatureState() {
  const preset = OPERATING_MODES[currentConfig.mode] || OPERATING_MODES.enterprise360;
  const merged: Record<string, boolean> = {};
  const keys = new Set([
    ...Object.keys(preset.features),
    ...Object.keys(currentConfig.overrides),
    ...Object.keys(remoteKillSwitches)
  ]);
  keys.forEach((k) => {
    merged[k] = isFeatureEnabled(k);
  });
  return {
    mode: currentConfig.mode,
    modeMeta: preset,
    guards: ALWAYS_ON_GUARDS,
    features: merged,
    remoteKilled: Object.keys(remoteKillSwitches).filter((k) => remoteKillSwitches[k])
  };
}

export function subscribeFeatureFlags(fn: (snap: ReturnType<typeof getFeatureState>) => void): () => void {
  if (typeof fn === "function") listeners.add(fn);
  return () => listeners.delete(fn);
}
