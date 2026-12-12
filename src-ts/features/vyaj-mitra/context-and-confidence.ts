// VYAJ MITRA AI X - Phase 2: Evidence-Based Confidence Scoring (004) & Owner-Bound Expiring Context (005)
// Replaces hardcoded confidence scores with transparent entity/intent evidence & prevents cross-owner/stale context leakage

import type { Ym } from "../../types/domain.js";
import type { RoutedIntent } from "./intent-router.js";

export type ConfidenceBand = "high" | "medium" | "low" | "blocked";

export interface ConfidenceEvidence {
  intentScore: number;
  borrowerScore: number;
  amountScore: number;
  temporalScore: number;
  modeScore: number;
  penalties: string[];
}

export interface ConfidenceAssessment {
  score: number;
  band: ConfidenceBand;
  requiresClarification: boolean;
  clarificationReasonsMr: string[];
  evidence: ConfidenceEvidence;
}

const BORROWER_REQUIRED_INTENTS = new Set<string>([
  "OPEN_ACCOUNT",
  "OPEN_AND_COLLECT_PAYMENT",
  "COLLECT_PAYMENT",
  "CHECK_PENDING_MONTHS",
  "CHECK_SPECIFIC_MONTH",
  "ADD_UDHARI_OR_LOAN",
  "REDUCE_PRINCIPAL",
  "DECREASE_PAYMENT",
  "INCREASE_PAYMENT",
  "REVERSE_PAYMENT",
  "PREVIEW_INTEREST_WAIVER",
  "FULL_SETTLEMENT",
  "CALL_BORROWER",
  "WHATSAPP_REMINDER",
  "SMS_REMINDER",
  "PROMISE_NOTE"
]);

const AMOUNT_REQUIRED_INTENTS = new Set<string>([
  "OPEN_AND_COLLECT_PAYMENT",
  "COLLECT_PAYMENT",
  "ADD_UDHARI_OR_LOAN",
  "REDUCE_PRINCIPAL",
  "DECREASE_PAYMENT",
  "INCREASE_PAYMENT",
  "PREVIEW_INTEREST_WAIVER"
]);

// 004 (P1): Evidence-based confidence derived from verified entity & validation signals
export function evaluateIntentConfidence(routed: RoutedIntent, rawInput: string): ConfidenceAssessment {
  const penalties: string[] = [];
  const clarificationReasonsMr: string[] = [];

  if (!routed.ok || routed.intent === "UNKNOWN") {
    if (routed.blockedReason) clarificationReasonsMr.push(routed.blockedReason);
    else clarificationReasonsMr.push("कृपया आदेश अधिक स्पष्ट सांगा.");
    return {
      score: 0,
      band: "blocked",
      requiresClarification: true,
      clarificationReasonsMr,
      evidence: {
        intentScore: 0,
        borrowerScore: 0,
        amountScore: 0,
        temporalScore: 0,
        modeScore: 0,
        penalties: ["intent_blocked_or_unknown"]
      }
    };
  }

  const intentScore = routed.validationErrors.length === 0 ? 0.35 : 0.15;
  if (routed.validationErrors.length > 0) {
    penalties.push("validation_errors");
    clarificationReasonsMr.push(...routed.validationErrors);
  }

  let borrowerScore = 0.25;
  const needsBorrower = BORROWER_REQUIRED_INTENTS.has(routed.intent);
  if (needsBorrower) {
    if (routed.needsDisambiguation) {
      borrowerScore = 0.08;
      penalties.push("ambiguous_borrower");
      clarificationReasonsMr.push("एकापेक्षा जास्त ग्राहक जुळले आहेत; कृपया नेमके खाते निवडा.");
    } else if (!routed.borrowerId) {
      borrowerScore = 0;
      penalties.push("missing_borrower");
      clarificationReasonsMr.push("ग्राहकाचे नाव स्पष्ट नाही.");
    } else if (routed.usedContextBorrower) {
      borrowerScore = 0.19;
      penalties.push("pronoun_context_borrower");
    } else {
      borrowerScore = 0.25;
    }
  }

  let amountScore = 0.2;
  const needsAmount = AMOUNT_REQUIRED_INTENTS.has(routed.intent);
  if (needsAmount) {
    if (routed.amountPaise !== null && routed.amountPaise > 0n) {
      amountScore = 0.2;
    } else {
      amountScore = 0;
      penalties.push("missing_amount");
      clarificationReasonsMr.push("रक्कम स्पष्ट सांगा.");
    }
  }

  let temporalScore = 0.12;
  if (routed.needsDateClarification) {
    temporalScore = 0.03;
    penalties.push("ambiguous_date");
    if (routed.clarificationQuestionMr) {
      clarificationReasonsMr.push(routed.clarificationQuestionMr);
    }
  } else if (!routed.paymentDate) {
    temporalScore = 0.04;
    penalties.push("missing_date");
  }

  let modeScore = 0.08;
  const isPaymentCollect =
    routed.intent === "COLLECT_PAYMENT" || routed.intent === "OPEN_AND_COLLECT_PAYMENT";
  if (isPaymentCollect && !routed.modeExplicitlySpecified) {
    modeScore = 0.04;
    penalties.push("implicit_payment_mode");
  }

  const trimmedLen = String(rawInput || "").trim().length;
  const lengthPenalty = trimmedLen < 3 ? 0.15 : 0;
  if (lengthPenalty > 0) penalties.push("very_short_input");

  const rawScore = Math.max(
    0,
    Math.min(1, Number((intentScore + borrowerScore + amountScore + temporalScore + modeScore - lengthPenalty).toFixed(3)))
  );

  const highThreshold = routed.requiresConfirmation ? 0.8 : 0.65;
  const mediumThreshold = routed.requiresConfirmation ? 0.55 : 0.45;

  let band: ConfidenceBand;
  if (routed.validationErrors.length > 0) {
    band = "blocked";
  } else if (rawScore >= highThreshold && !routed.needsDisambiguation && !routed.needsDateClarification) {
    band = "high";
  } else if (rawScore >= mediumThreshold) {
    band = "medium";
  } else {
    band = "low";
  }

  const requiresClarification =
    band === "blocked" ||
    band === "low" ||
    routed.needsDisambiguation ||
    Boolean(routed.needsDateClarification) ||
    (routed.requiresConfirmation && routed.usedContextBorrower);

  if (routed.requiresConfirmation && routed.usedContextBorrower && routed.borrowerName) {
    clarificationReasonsMr.push(`मागील संदर्भावरून '${routed.borrowerName}' हे खाते निवडले आहे — कृपया नावाची खात्री करा.`);
  }

  return {
    score: rawScore,
    band,
    requiresClarification,
    clarificationReasonsMr,
    evidence: {
      intentScore,
      borrowerScore,
      amountScore,
      temporalScore,
      modeScore,
      penalties
    }
  };
}

// 005 (P1): Owner-bound multi-turn context with TTL expiry, session binding & explicit borrower confirmation
export interface ConversationContextSnapshot {
  ownerId: string;
  sessionGeneration: number;
  activeBorrowerId?: string;
  activeBorrowerName?: string;
  activeYm?: Ym;
  lastIntent?: string;
  confirmedBorrowerId?: string;
  turnCount: number;
  updatedAtMs: number;
  expiresAtMs: number;
}

export interface ResolvedTurnContext {
  activeBorrowerId?: string;
  activeBorrowerName?: string;
  activeYm?: Ym;
  lastIntent?: string;
  requiresExplicitBorrowerConfirm: boolean;
  expired: boolean;
}

const DEFAULT_CONTEXT_TTL_MS = 5 * 60 * 1000;

export class OwnerScopedConversationContext {
  private readonly ttlMs: number;
  private snapshot: ConversationContextSnapshot | null = null;

  constructor(ttlMs: number = DEFAULT_CONTEXT_TTL_MS) {
    this.ttlMs = Math.max(10_000, ttlMs);
  }

  update(
    ownerId: string,
    sessionGeneration: number,
    patch: {
      activeBorrowerId?: string;
      activeBorrowerName?: string;
      activeYm?: Ym;
      lastIntent?: string;
      explicitlyNamedBorrower?: boolean;
    },
    nowMs: number = Date.now()
  ): ConversationContextSnapshot | null {
    const cleanOwner = String(ownerId || "").trim();
    if (!cleanOwner) return null;

    const sameSession =
      this.snapshot !== null &&
      this.snapshot.ownerId === cleanOwner &&
      this.snapshot.sessionGeneration === sessionGeneration &&
      nowMs <= this.snapshot.expiresAtMs;

    const prev = sameSession ? this.snapshot : null;
    const nextBorrowerId = patch.activeBorrowerId ?? prev?.activeBorrowerId;
    const nextBorrowerName = patch.activeBorrowerName ?? prev?.activeBorrowerName;
    const confirmedBorrowerId =
      patch.explicitlyNamedBorrower && nextBorrowerId
        ? nextBorrowerId
        : prev?.confirmedBorrowerId === nextBorrowerId
          ? prev?.confirmedBorrowerId
          : undefined;

    this.snapshot = {
      ownerId: cleanOwner,
      sessionGeneration,
      activeBorrowerId: nextBorrowerId,
      activeBorrowerName: nextBorrowerName,
      activeYm: patch.activeYm ?? prev?.activeYm,
      lastIntent: patch.lastIntent ?? prev?.lastIntent,
      confirmedBorrowerId,
      turnCount: (prev?.turnCount ?? 0) + 1,
      updatedAtMs: nowMs,
      expiresAtMs: nowMs + this.ttlMs
    };
    return this.snapshot;
  }

  confirmActiveBorrower(ownerId: string, sessionGeneration: number, borrowerId: string, nowMs: number = Date.now()): boolean {
    if (!this.snapshot) return false;
    if (this.snapshot.ownerId !== ownerId || this.snapshot.sessionGeneration !== sessionGeneration) return false;
    if (nowMs > this.snapshot.expiresAtMs) {
      this.snapshot = null;
      return false;
    }
    if (this.snapshot.activeBorrowerId !== borrowerId) return false;
    this.snapshot = {
      ...this.snapshot,
      confirmedBorrowerId: borrowerId,
      updatedAtMs: nowMs,
      expiresAtMs: nowMs + this.ttlMs
    };
    return true;
  }

  getForTurn(ownerId: string, sessionGeneration: number, nowMs: number = Date.now()): ResolvedTurnContext {
    if (!this.snapshot) {
      return { requiresExplicitBorrowerConfirm: false, expired: false };
    }
    if (this.snapshot.ownerId !== ownerId || this.snapshot.sessionGeneration !== sessionGeneration) {
      return { requiresExplicitBorrowerConfirm: false, expired: false };
    }
    if (nowMs > this.snapshot.expiresAtMs) {
      this.snapshot = null;
      return { requiresExplicitBorrowerConfirm: false, expired: true };
    }
    const needsConfirm = Boolean(
      this.snapshot.activeBorrowerId && this.snapshot.confirmedBorrowerId !== this.snapshot.activeBorrowerId
    );
    return {
      activeBorrowerId: this.snapshot.activeBorrowerId,
      activeBorrowerName: this.snapshot.activeBorrowerName,
      activeYm: this.snapshot.activeYm,
      lastIntent: this.snapshot.lastIntent,
      requiresExplicitBorrowerConfirm: needsConfirm,
      expired: false
    };
  }

  clear(): void {
    this.snapshot = null;
  }
}