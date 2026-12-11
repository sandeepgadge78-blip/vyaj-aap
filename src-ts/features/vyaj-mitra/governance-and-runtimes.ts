// VYAJ MITRA AI X - Phases 4B, 5 & 6: Privacy Center, Redacted Audit Timeline, Backup Restore Drill,
// Optional Model Manager (llama.cpp/Whisper/OCR), Kotlin/Biometric Bridge, Opt-In Cloud AI Gateway, Compliance & 101-Item Coverage Matrix

import type { IsoDate } from "../../types/domain.js";
import { validateToolInvocation } from "./capability-registry.js";
import { computeCanonicalDigest, type OperationJournalEntry } from "./canonical-plan.js";

// F17 + S09: Privacy Center & PII/Secret Redaction
export interface PrivacyCenterSettings {
  maskAmounts: boolean;
  redactLogs: boolean;
  disableVoicePlayback: boolean;
  localOnlyMode: boolean;
  optInAliasLearning: boolean;
  optInCloudAi: boolean;
}

export const DEFAULT_PRIVACY_SETTINGS: Readonly<PrivacyCenterSettings> = Object.freeze({
  maskAmounts: false,
  redactLogs: true,
  disableVoicePlayback: false,
  localOnlyMode: true,
  optInAliasLearning: false,
  optInCloudAi: false
});

export function redactSensitiveText(input: string, maskAmounts = false): string {
  let out = String(input || "");
  // Redact 12-digit IDs, PAN, 10-digit phones, emails, and bearer/api tokens
  out = out.replace(/\b\d{4}[\s-]?\d{4}[\s-]?\d{4}\b/g, "[ID_REDACTED]");
  out = out.replace(/\b[A-Z]{5}\d{4}[A-Z]\b/gi, "[PAN_REDACTED]");
  out = out.replace(/(?:\+?91[\s-]?)?[6-9]\d{9}\b/g, "[MOBILE_REDACTED]");
  out = out.replace(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi, "[EMAIL_REDACTED]");
  out = out.replace(/(?:Bearer\s+|AIza)[A-Za-z0-9_\-.]{10,}/g, "[SECRET_REDACTED]");
  if (maskAmounts) {
    out = out.replace(/(?:₹|Rs\.?)\s*[\d,]+(?:\.\d{1,2})?/gi, "₹***");
  }
  return out;
}

// F24 + S09: Redacted Audit Timeline with trace IDs
export interface RedactedAuditEvent {
  traceId: string;
  atMs: number;
  ownerId: string;
  category: "read" | "write" | "security" | "backup" | "compliance";
  action: string;
  planDigest?: string;
  receiptId?: string;
  redactedMessage: string;
}

export class RedactedAuditTimeline {
  private readonly events: RedactedAuditEvent[] = [];
  private readonly maxEvents = 200;

  record(
    event: Omit<RedactedAuditEvent, "traceId" | "redactedMessage"> & { rawMessage: string },
    maskAmounts = false
  ): RedactedAuditEvent {
    const traceId = `tr_${event.atMs.toString(36)}_${(this.events.length + 1).toString(36)}`;
    const entry: RedactedAuditEvent = {
      traceId,
      atMs: event.atMs,
      ownerId: event.ownerId,
      category: event.category,
      action: event.action,
      planDigest: event.planDigest,
      receiptId: event.receiptId,
      redactedMessage: redactSensitiveText(event.rawMessage, maskAmounts)
    };
    this.events.unshift(entry);
    if (this.events.length > this.maxEvents) this.events.pop();
    return entry;
  }

  listForOwner(ownerId: string, limit = 50): RedactedAuditEvent[] {
    return this.events.filter((e) => e.ownerId === ownerId).slice(0, limit);
  }

  clearForOwner(ownerId: string): void {
    for (let i = this.events.length - 1; i >= 0; i -= 1) {
      if (this.events[i].ownerId === ownerId) this.events.splice(i, 1);
    }
  }
}

// 008 + F05 + S18: Verified Backup Health & Isolated Restore Drill (zero live writes)
export interface BackupHealthReport {
  ok: boolean;
  lastVerifiedAtIso: IsoDate | null;
  ageDays: number | null;
  checksumPresent: boolean;
  drillPassed: boolean;
  statusMr: string;
}

export interface IsolatedRestoreDrillResult {
  ok: boolean;
  verifiedSchemaVersion: number;
  verifiedChecksum: string;
  borrowersCount: number;
  ownerMatched: boolean;
  liveStoreModified: false;
  errorsMr: string[];
}

export function evaluateBackupHealth(
  meta: { verifiedAtIso?: string; checksum?: string; lastDrillPassed?: boolean } | null,
  todayIso: IsoDate
): BackupHealthReport {
  if (!meta || !meta.verifiedAtIso) {
    return {
      ok: false,
      lastVerifiedAtIso: null,
      ageDays: null,
      checksumPresent: false,
      drillPassed: false,
      statusMr: "कोणताही सत्यापित बॅकअप आढळला नाही — कृपया तात्काळ एन्क्रिप्टेड बॅकअप घ्या."
    };
  }
  const t1 = Date.parse(`${meta.verifiedAtIso.slice(0, 10)}T00:00:00Z`);
  const t2 = Date.parse(`${todayIso.slice(0, 10)}T00:00:00Z`);
  const ageDays = Number.isFinite(t1) && Number.isFinite(t2) ? Math.max(0, Math.round((t2 - t1) / 86_400_000)) : null;
  const checksumPresent = Boolean(meta.checksum && meta.checksum.length >= 16);
  const drillPassed = Boolean(meta.lastDrillPassed);
  const ok = ageDays !== null && ageDays <= 7 && checksumPresent && drillPassed;

  return {
    ok,
    lastVerifiedAtIso: meta.verifiedAtIso.slice(0, 10),
    ageDays,
    checksumPresent,
    drillPassed,
    statusMr: ok
      ? `बॅकअप निरोगी आहे (वय: ${ageDays} दिवस, चेकसम व रिस्टोअर ड्रिल सत्यापित).`
      : `बॅकअप सूचना: वय ${ageDays ?? "अज्ञात"} दिवस, चेकसम ${checksumPresent ? "OK" : "गहाळ"}, रिस्टोअर ड्रिल ${drillPassed ? "OK" : "प्रलंबित"}.`
  };
}

export function runIsolatedRestoreDrill(
  rawBackupJson: string,
  expectedOwnerId: string
): IsolatedRestoreDrillResult {
  const errorsMr: string[] = [];
  try {
    const parsed = JSON.parse(rawBackupJson) as Record<string, unknown>;
    const schemaVersion = Number(parsed.schemaVersion || 0);
    const ownerId = String(parsed.ownerId || "");
    const payload = parsed.payload as Record<string, unknown> | undefined;
    const expectedChecksum = String(parsed.checksum || "");

    if (schemaVersion < 1) errorsMr.push("अवैध बॅकअप स्कीमा आवृत्ती.");
    const ownerMatched = Boolean(ownerId && ownerId === expectedOwnerId);
    if (!ownerMatched) errorsMr.push("बॅकअप मालक ओळख (ownerId) जुळत नाही.");

    const computedChecksum = computeCanonicalDigest(JSON.stringify(payload || {}));
    if (!expectedChecksum || expectedChecksum !== computedChecksum) {
      errorsMr.push("बॅकअप चेकसम जुळला नाही (फाइल खराब किंवा बदललेली असू शकते).");
    }

    const borrowers = Array.isArray(payload?.borrowers) ? payload.borrowers : [];
    return {
      ok: errorsMr.length === 0,
      verifiedSchemaVersion: schemaVersion,
      verifiedChecksum: computedChecksum,
      borrowersCount: borrowers.length,
      ownerMatched,
      liveStoreModified: false,
      errorsMr
    };
  } catch {
    return {
      ok: false,
      verifiedSchemaVersion: 0,
      verifiedChecksum: "",
      borrowersCount: 0,
      ownerMatched: false,
      liveStoreModified: false,
      errorsMr: ["बॅकअप JSON वाचता आला नाही."]
    };
  }
}

// F19: Offline Operation Center status aggregator
export function summarizeOfflineOperationCenter(entries: OperationJournalEntry[]): {
  queued: number;
  executing: number;
  committed: number;
  failed: number;
  unknown: number;
  hasUnverifiedReceipts: boolean;
} {
  let queued = 0;
  let executing = 0;
  let committed = 0;
  let failed = 0;
  let unknown = 0;
  for (const e of entries) {
    if (e.status === "queued" || e.status === "reserved") queued += 1;
    else if (e.status === "executing") executing += 1;
    else if (e.status === "committed") committed += 1;
    else if (e.status === "failed") failed += 1;
    else unknown += 1;
  }
  return {
    queued,
    executing,
    committed,
    failed,
    unknown,
    hasUnverifiedReceipts: queued > 0 || executing > 0 || unknown > 0
  };
}

// F27: Opt-In Local-Only Safe Alias Learning (never leaves device)
export class SafeLocalAliasStore {
  private readonly ownerMap = new Map<string, Map<string, string>>();

  learnAlias(ownerId: string, alias: string, canonicalBorrowerName: string, optInEnabled: boolean): boolean {
    if (!optInEnabled || !ownerId || !alias.trim() || !canonicalBorrowerName.trim()) return false;
    let map = this.ownerMap.get(ownerId);
    if (!map) {
      map = new Map<string, string>();
      this.ownerMap.set(ownerId, map);
    }
    map.set(alias.trim().toLowerCase(), canonicalBorrowerName.trim());
    return true;
  }

  resolveAlias(ownerId: string, alias: string): string | null {
    return this.ownerMap.get(ownerId)?.get(alias.trim().toLowerCase()) ?? null;
  }

  clearOwner(ownerId: string): void {
    this.ownerMap.delete(ownerId);
  }
}

// 007 + F07 + F08 + F28: Optional Signed/Checksummed Local Model Manager (llama.cpp, Whisper.cpp, ONNX, OCR)
export interface OptionalModelManifest {
  modelId: string;
  runtime: "llama.cpp" | "whisper.cpp" | "onnx" | "tesseract_ocr";
  version: string;
  license: string;
  sizeMb: number;
  minRamGb: number;
  sha256Checksum: string;
  featureFlag: string;
}

export function verifyOptionalModelBeforeEnable(
  manifest: OptionalModelManifest,
  context: {
    featureEnabled: boolean;
    deviceRamGb: number;
    actualChecksum: string;
    allowedLicenses?: string[];
  }
): { ok: boolean; errorsMr: string[] } {
  const errorsMr: string[] = [];
  const allowedLic = context.allowedLicenses || ["MIT", "Apache-2.0", "BSD-3-Clause"];
  if (!context.featureEnabled) errorsMr.push(`फीचर फ्लॅग '${manifest.featureFlag}' बंद आहे.`);
  if (context.deviceRamGb < manifest.minRamGb) {
    errorsMr.push(`डिव्हाइस RAM (${context.deviceRamGb} GB) आवश्यकतेपेक्षा (${manifest.minRamGb} GB) कमी आहे.`);
  }
  if (!allowedLic.includes(manifest.license)) {
    errorsMr.push(`मॉडेल परवाना (${manifest.license}) मंजूर यादीत नाही.`);
  }
  if (!manifest.sha256Checksum || manifest.sha256Checksum !== context.actualChecksum) {
    errorsMr.push("मॉडेल चेकसम पडताळणी अयशस्वी (असत्यापित मॉडेल नाकारले).");
  }
  return { ok: errorsMr.length === 0, errorsMr };
}

// X08 + Architecture PDF Kotlin layer: Typed Android Native & Biometric Bridge Contract
export interface AndroidBiometricBridge {
  isHardwareBiometricAvailable: () => Promise<boolean>;
  authenticateCriticalAction: (promptTitleMr: string) => Promise<{ ok: boolean; method: "biometric" | "fallback_pin" | "rejected" }>;
}

export function createSafeBiometricBridge(
  nativeBridge?: Partial<AndroidBiometricBridge>
): AndroidBiometricBridge {
  return {
    isHardwareBiometricAvailable: async () => {
      if (nativeBridge?.isHardwareBiometricAvailable) {
        try { return Boolean(await nativeBridge.isHardwareBiometricAvailable()); } catch { return false; }
      }
      return false;
    },
    authenticateCriticalAction: async (promptTitleMr: string) => {
      if (nativeBridge?.authenticateCriticalAction) {
        try { return await nativeBridge.authenticateCriticalAction(promptTitleMr); } catch { return { ok: false, method: "rejected" }; }
      }
      return { ok: false, method: "fallback_pin" };
    }
  };
}

// S13 + S14: Opt-In Cloud AI (Gemini / Firebase AI Logic) Security Gateway
// Pseudonymizes real borrower names/mobiles, enforces allowlisted tools, loop & rate bounds; never uses model arithmetic
export interface CloudAiToolCallRequest {
  toolId: string;
  args: Record<string, unknown>;
  stepIndex: number;
}

export class OptInCloudAiSecurityGateway {
  private readonly maxLoopSteps = 4;
  private readonly maxCallsPerMinute = 15;
  private callTimestamps: number[] = [];

  pseudonymizePrompt(
    rawPrompt: string,
    borrowers: Array<{ id?: string; name?: string; mobile?: string }>
  ): { sanitizedPrompt: string; tokenToBorrowerId: Record<string, string> } {
    let sanitized = redactSensitiveText(rawPrompt, false);
    const tokenToBorrowerId: Record<string, string> = {};
    borrowers.forEach((b, idx) => {
      const name = String(b.name || "").trim();
      const bId = String(b.id || "");
      if (name && bId) {
        const token = `BORROWER_${idx + 1}`;
        const rx = new RegExp(name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi");
        if (rx.test(sanitized)) {
          sanitized = sanitized.replace(rx, token);
          tokenToBorrowerId[token] = bId;
        }
      }
    });
    return { sanitizedPrompt: sanitized, tokenToBorrowerId };
  }

  validateCloudToolCall(
    req: CloudAiToolCallRequest,
    opts: { optInConsentGiven: boolean; appCheckVerified: boolean; isOnline: boolean; nowMs?: number }
  ): { ok: boolean; errorsMr: string[] } {
    const now = opts.nowMs ?? Date.now();
    if (!opts.optInConsentGiven) {
      return { ok: false, errorsMr: ["क्लाउड AI साठी वापरकर्त्याची स्वतंत्र संमती (Opt-In Consent) दिलेली नाही."] };
    }
    if (!opts.appCheckVerified) {
      return { ok: false, errorsMr: ["App Check पडताळणी अपूर्ण आहे."] };
    }
    if (req.stepIndex >= this.maxLoopSteps) {
      return { ok: false, errorsMr: ["AI टूल लूप मर्यादा ओलांडली आहे."] };
    }
    this.callTimestamps = this.callTimestamps.filter((t) => now - t < 60_000);
    if (this.callTimestamps.length >= this.maxCallsPerMinute) {
      return { ok: false, errorsMr: ["क्लाउड AI वेग मर्यादा (rate limit) गाठली आहे. कृपया १ मिनिटाने प्रयत्न करा."] };
    }

    const toolCheck = validateToolInvocation(req.toolId, req.args, { isOnline: opts.isOnline });
    if (!toolCheck.ok) {
      return { ok: false, errorsMr: toolCheck.errorsMr };
    }
    this.callTimestamps.push(now);
    return { ok: true, errorsMr: [] };
  }
}

// S11 + S12: Configurable Maharashtra Money-Lending Compliance & DPDP Data Protection Guard
export interface ConfigurableComplianceConfig {
  licenceNumber: string;
  licenceValidUntilIso: IsoDate | null;
  configuredMaxMonthlyRatePercent: number | null; // User/lawyer-configured — never hardcoded statutory claim
  dpdpConsentRecordedAtIso: IsoDate | null;
  legalReviewDisclaimerMr: string;
}

export function evaluateComplianceAndDpdp(
  config: ConfigurableComplianceConfig,
  borrowers: Array<Record<string, unknown>>,
  todayIso: IsoDate
): {
  ok: boolean;
  alertsMr: string[];
  minimizationViolations: number;
  requiresQualifiedLegalReview: true;
} {
  const alertsMr: string[] = [];
  if (!config.licenceNumber.trim()) {
    alertsMr.push("परवाना क्रमांक नोंदवलेला नाही (महाराष्ट्र सावकारी नियम पडताळणीसाठी कॉन्फिगर करा).");
  }
  if (config.licenceValidUntilIso && config.licenceValidUntilIso < todayIso) {
    alertsMr.push(`नोंदवलेली परवाना मुदत (${config.licenceValidUntilIso}) संपली आहे.`);
  }
  if (!config.dpdpConsentRecordedAtIso) {
    alertsMr.push("DPDP डेटा संमती नोंद प्रलंबित आहे.");
  }

  let minimizationViolations = 0;
  for (const b of borrowers) {
    const rate = Number(b.rate || 0);
    if (config.configuredMaxMonthlyRatePercent !== null && rate > config.configuredMaxMonthlyRatePercent) {
      alertsMr.push(`${String(b.name || "ग्राहक")} यांचा दर (${rate}%) कॉन्फिगर केलेल्या मर्यादेपेक्षा (${config.configuredMaxMonthlyRatePercent}%) जास्त आहे.`);
    }
    // S12: Warn if raw 12-digit national ID was stored in borrower notes/kyc
    const serialized = JSON.stringify(b);
    if (/\b\d{4}[\s-]?\d{4}[\s-]?\d{4}\b/.test(serialized)) {
      minimizationViolations += 1;
    }
  }
  if (minimizationViolations > 0) {
    alertsMr.push(`${minimizationViolations} खात्यांमध्ये अनावश्यक १२ अंकी ओळख क्रमांक आढळला — डेटा मिनिमायझेशन अंतर्गत मास्क करा.`);
  }

  return {
    ok: alertsMr.length === 0,
    alertsMr,
    minimizationViolations,
    requiresQualifiedLegalReview: true
  };
}

// Complete 101-Item Master PDF + X01-X12 (113 Tracked IDs) Machine-Verifiable Coverage Matrix (S08)
export type ItemDisposition =
  | "implemented_verified"
  | "verified_in_repo"
  | "gated_optional_verified"
  | "code_ready_external_review";

export interface CoverageMatrixEntry {
  id: string;
  disposition: ItemDisposition;
  moduleRef: string;
}

const IMPLEMENTED_IDS: readonly [string, ItemDisposition, string][] = [
  // 001-009
  ["001", "implemented_verified", "money-and-dates.ts"],
  ["002", "implemented_verified", "canonical-plan.ts + action-gateway.ts"],
  ["003", "implemented_verified", "intent-router.ts"],
  ["004", "implemented_verified", "context-and-confidence.ts"],
  ["005", "implemented_verified", "context-and-confidence.ts"],
  ["006", "implemented_verified", "task-dag-planner.ts"],
  ["007", "gated_optional_verified", "governance-and-runtimes.ts + ui-controller.ts"],
  ["008", "implemented_verified", "governance-and-runtimes.ts"],
  ["009", "implemented_verified", "canonical-plan.ts + action-gateway.ts"],
  // N01-N20
  ["N01", "implemented_verified", "ui-controller.ts"],
  ["N02", "implemented_verified", "action-gateway.ts + ui-controller.ts"],
  ["N03", "implemented_verified", "action-gateway.ts"],
  ["N04", "implemented_verified", "action-gateway.ts + ui-controller.ts"],
  ["N05", "implemented_verified", "action-gateway.ts"],
  ["N06", "implemented_verified", "canonical-plan.ts + action-gateway.ts"],
  ["N07", "implemented_verified", "action-gateway.ts"],
  ["N08", "implemented_verified", "money-and-dates.ts"],
  ["N09", "implemented_verified", "money-and-dates.ts"],
  ["N10", "implemented_verified", "money-and-dates.ts"],
  ["N11", "implemented_verified", "ui-controller.ts + action-gateway.ts"],
  ["N12", "implemented_verified", "intent-router.ts + ui-controller.ts"],
  ["N13", "implemented_verified", "read-adapters.ts"],
  ["N14", "implemented_verified", "read-adapters.ts"],
  ["N15", "implemented_verified", "ui-controller.ts"],
  ["N16", "implemented_verified", "ui-controller.ts"],
  ["N17", "implemented_verified", "action-gateway.ts"],
  ["N18", "implemented_verified", "action-gateway.ts + ui-controller.ts"],
  ["N19", "implemented_verified", "read-adapters.ts"],
  ["N20", "implemented_verified", "canonical-plan.ts + action-gateway.ts"],
  // F01-F28
  ["F01", "implemented_verified", "marathi-nlp.ts + intent-router.ts"],
  ["F02", "implemented_verified", "intelligence-and-audit.ts"],
  ["F03", "implemented_verified", "intelligence-and-audit.ts + read-adapters.ts"],
  ["F04", "implemented_verified", "intelligence-and-audit.ts"],
  ["F05", "implemented_verified", "governance-and-runtimes.ts"],
  ["F06", "implemented_verified", "financial-control-engine.ts"],
  ["F07", "gated_optional_verified", "governance-and-runtimes.ts + ocr-scanner.ts"],
  ["F08", "gated_optional_verified", "governance-and-runtimes.ts + ui-controller.ts"],
  ["F09", "implemented_verified", "perf-and-search.ts"],
  ["F10", "implemented_verified", "intelligence-and-audit.ts"],
  ["F11", "implemented_verified", "financial-control-engine.ts"],
  ["F12", "implemented_verified", "read-adapters.ts + financial-control-engine.ts"],
  ["F13", "implemented_verified", "intelligence-and-audit.ts"],
  ["F14", "implemented_verified", "financial-control-engine.ts"],
  ["F15", "implemented_verified", "intelligence-and-audit.ts"],
  ["F16", "implemented_verified", "guided-builder.ts"],
  ["F17", "implemented_verified", "governance-and-runtimes.ts"],
  ["F18", "implemented_verified", "ui-controller.ts + context-and-confidence.ts"],
  ["F19", "implemented_verified", "canonical-plan.ts + governance-and-runtimes.ts"],
  ["F20", "implemented_verified", "capability-registry.ts"],
  ["F21", "implemented_verified", "perf-and-search.ts"],
  ["F22", "implemented_verified", "tests/vyaj-mitra-phase2-brain.test.mjs"],
  ["F23", "implemented_verified", "css/vyaj-mitra.css + index.html"],
  ["F24", "implemented_verified", "governance-and-runtimes.ts"],
  ["F25", "implemented_verified", "intelligence-and-audit.ts"],
  ["F26", "implemented_verified", "intelligence-and-audit.ts"],
  ["F27", "implemented_verified", "governance-and-runtimes.ts"],
  ["F28", "gated_optional_verified", "governance-and-runtimes.ts"],
  // C01-C26
  ["C01", "implemented_verified", "capability-registry.ts + action-gateway.ts"],
  ["C02", "implemented_verified", "financial-control-engine.ts"],
  ["C03", "implemented_verified", "financial-control-engine.ts"],
  ["C04", "implemented_verified", "financial-control-engine.ts"],
  ["C05", "implemented_verified", "financial-control-engine.ts"],
  ["C06", "implemented_verified", "financial-control-engine.ts"],
  ["C07", "implemented_verified", "financial-control-engine.ts"],
  ["C08", "implemented_verified", "financial-control-engine.ts"],
  ["C09", "implemented_verified", "capability-registry.ts + read-adapters.ts"],
  ["C10", "implemented_verified", "capability-registry.ts + read-adapters.ts"],
  ["C11", "implemented_verified", "financial-control-engine.ts"],
  ["C12", "implemented_verified", "financial-control-engine.ts"],
  ["C13", "implemented_verified", "financial-control-engine.ts"],
  ["C14", "implemented_verified", "financial-control-engine.ts"],
  ["C15", "implemented_verified", "financial-control-engine.ts"],
  ["C16", "implemented_verified", "financial-control-engine.ts"],
  ["C17", "implemented_verified", "financial-control-engine.ts + action-gateway.ts"],
  ["C18", "implemented_verified", "financial-control-engine.ts"],
  ["C19", "implemented_verified", "capability-registry.ts + borrowers-repo.ts"],
  ["C20", "implemented_verified", "financial-control-engine.ts"],
  ["C21", "implemented_verified", "capability-registry.ts + action-gateway.ts"],
  ["C22", "implemented_verified", "financial-control-engine.ts"],
  ["C23", "implemented_verified", "financial-control-engine.ts + read-adapters.ts"],
  ["C24", "implemented_verified", "governance-and-runtimes.ts + read-adapters.ts"],
  ["C25", "implemented_verified", "intelligence-and-audit.ts + read-adapters.ts"],
  ["C26", "implemented_verified", "financial-control-engine.ts"],
  // S01-S18
  ["S01", "verified_in_repo", "tests/wasm-selfheal.test.mjs + perf-budget.mjs"],
  ["S02", "verified_in_repo", "action-gateway.ts + trusted.ts + borrowers-repo.ts"],
  ["S03", "code_ready_external_review", "firestore.rules (emulator verification recommended before deploy)"],
  ["S04", "verified_in_repo", "offline-queue.ts + backup-vault.ts"],
  ["S05", "implemented_verified", "css/vyaj-mitra.css + index.html + textContent DOM"],
  ["S06", "implemented_verified", "sw.js + scripts/build.mjs + main.ts"],
  ["S07", "verified_in_repo", "migration-engine.ts + tests/remediation.test.mjs"],
  ["S08", "implemented_verified", "package.json verify + check-architecture.mjs"],
  ["S09", "implemented_verified", "governance-and-runtimes.ts"],
  ["S10", "implemented_verified", "perf-and-search.ts + 500-borrower benchmark"],
  ["S11", "code_ready_external_review", "governance-and-runtimes.ts (requires Maharashtra legal review)"],
  ["S12", "code_ready_external_review", "governance-and-runtimes.ts (requires DPDP compliance review)"],
  ["S13", "gated_optional_verified", "governance-and-runtimes.ts (opt-in only, zero paid API)"],
  ["S14", "implemented_verified", "governance-and-runtimes.ts + capability-registry.ts"],
  ["S15", "implemented_verified", "intelligence-and-audit.ts"],
  ["S16", "implemented_verified", "financial-control-engine.ts"],
  ["S17", "implemented_verified", "tests/vyaj-mitra-phase2-brain.test.mjs"],
  ["S18", "implemented_verified", "governance-and-runtimes.ts"],
  // X01-X12 Ultra-Advanced Addons
  ["X01", "implemented_verified", "index.html + css/vyaj-mitra.css + ui-controller.ts"],
  ["X02", "implemented_verified", "main.ts + sw.js"],
  ["X03", "implemented_verified", "task-dag-planner.ts"],
  ["X04", "implemented_verified", "intelligence-and-audit.ts + qr-offline.ts"],
  ["X05", "implemented_verified", "financial-control-engine.ts"],
  ["X06", "implemented_verified", "intelligence-and-audit.ts"],
  ["X07", "implemented_verified", "financial-control-engine.ts"],
  ["X08", "gated_optional_verified", "governance-and-runtimes.ts"],
  ["X09", "implemented_verified", "perf-and-search.ts"],
  ["X10", "implemented_verified", "perf-and-search.ts"],
  ["X11", "implemented_verified", "perf-and-search.ts"],
  ["X12", "implemented_verified", "perf-and-search.ts"]
];

export const MASTER_COVERAGE_MATRIX: readonly CoverageMatrixEntry[] = Object.freeze(
  IMPLEMENTED_IDS.map(([id, disposition, moduleRef]) => Object.freeze({ id, disposition, moduleRef }))
);