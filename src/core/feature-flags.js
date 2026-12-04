// व्याज Infinity X - Adaptive Feature Manager व Operating Modes (Simple / Pro / Enterprise 360) (src/core/feature-flags.js)

const BASE_STORAGE_KEY = "vyaj_infinity_modes_v1";

// हे ४ सुरक्षा व विश्वासार्हतेचे नियम कोणत्याही मोडमध्ये कधीही बंद होत नाहीत
export const ALWAYS_ON_GUARDS = Object.freeze({
  securityPinAndAuth: true,
  financialValidation: true,
  duplicateProtection: true,
  backupAndAudit: true
});

export const OPERATING_MODES = Object.freeze({
  simple: {
    id: "simple",
    labelMr: "Simple",
    descMr: "दैनंदिन स्वच्छ हिशोब (डॅशबोर्ड, ग्राहक, व्याज वसुली, PDF)",
    features: {
      udhaari: true,
      deviceAutoBackup: true,
      monthActivity: true,
      interestPreview: true,
      emiCalculator: true,
      cashbook: false,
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
      deviceAutoBackup: true,
      monthActivity: true,
      interestPreview: true,
      emiCalculator: true,
      cashbook: true,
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
      deviceAutoBackup: true,
      monthActivity: true,
      interestPreview: true,
      emiCalculator: true,
      cashbook: true,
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

function normalizeModeId(id) {
  if (id === "ultra") return "enterprise360"; // जुना Ultra मोड आपोआप Enterprise 360 वर सुरक्षित अपग्रेड करा
  return OPERATING_MODES[id] ? id : "enterprise360";
}

let activeUid = "";
let currentConfig = loadSavedConfig("");
const listeners = new Set();

function storageKeyFor(uid = activeUid) {
  return uid ? `${BASE_STORAGE_KEY}:${uid}` : BASE_STORAGE_KEY;
}

function loadSavedConfig(uid = activeUid) {
  try {
    const rawStr = localStorage.getItem(storageKeyFor(uid)) || (uid ? null : localStorage.getItem(BASE_STORAGE_KEY));
    const raw = JSON.parse(rawStr || "null");
    if (raw && raw.mode) {
      return {
        mode: normalizeModeId(raw.mode),
        overrides: raw.overrides && typeof raw.overrides === "object" ? raw.overrides : {}
      };
    }
  } catch (_) {}
  return { mode: "enterprise360", overrides: {} };
}

function persistConfig() {
  try {
    localStorage.setItem(storageKeyFor(activeUid), JSON.stringify(currentConfig));
  } catch (_) {}
}

export function reloadFeatureFlagsForUser(uid = "") {
  activeUid = String(uid || "").trim();
  currentConfig = loadSavedConfig(activeUid);
  notify();
  return getFeatureState();
}

function notify() {
  const snap = getFeatureState();
  listeners.forEach((fn) => {
    try { fn(snap); } catch (err) { console.warn("FeatureFlag Listener Error:", err); }
  });
}

export function getOperatingMode() {
  return currentConfig.mode;
}

export function setOperatingMode(modeId) {
  const cleanId = normalizeModeId(modeId);
  if (!OPERATING_MODES[cleanId]) return false;
  currentConfig = { mode: cleanId, overrides: {} };
  persistConfig();
  notify();
  return true;
}

export function setFeatureOverride(featureKey, enabled) {
  if (Object.prototype.hasOwnProperty.call(ALWAYS_ON_GUARDS, featureKey)) {
    return false; // सुरक्षा व बॅकअप नियम कधीही बंद करता येणार नाहीत
  }
  currentConfig.overrides = { ...currentConfig.overrides, [featureKey]: Boolean(enabled) };
  persistConfig();
  notify();
  return true;
}

export function isFeatureEnabled(featureKey) {
  if (Object.prototype.hasOwnProperty.call(ALWAYS_ON_GUARDS, featureKey)) return true;
  if (Object.prototype.hasOwnProperty.call(currentConfig.overrides, featureKey)) {
    return Boolean(currentConfig.overrides[featureKey]);
  }
  const preset = OPERATING_MODES[currentConfig.mode] || OPERATING_MODES.enterprise360;
  return Boolean(preset.features[featureKey]);
}

export function getFeatureState() {
  const preset = OPERATING_MODES[currentConfig.mode] || OPERATING_MODES.enterprise360;
  return {
    mode: currentConfig.mode,
    modeMeta: preset,
    guards: ALWAYS_ON_GUARDS,
    features: { ...preset.features, ...currentConfig.overrides }
  };
}

export function subscribeFeatureFlags(fn) {
  if (typeof fn === "function") listeners.add(fn);
  return () => listeners.delete(fn);
}
