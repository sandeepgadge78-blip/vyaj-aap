// VYAJ MITRA AI X - Phase 1A: Single Canonical Immutable Action Plan, Integrity Digest & Durable Operation Journal
// Covers Master PDF: 002 (P0), 009 (P0), N06 (P0), N20 (P0), F19 foundation | Zero Direct Firestore Writes

import { hasInterestWaiver, projectInterestWaiver, computeBorrowerLedger, fmtYmMr, formatPaiseInr } from "../../core/ledger-v16.js";
import { isReceiptAdjustment, planReceiptAdjustment } from "./financial-control-engine.js";
import type { Borrower, IsoDate, Ym } from "../../types/domain.js";
import {
  formatPaiseExactString,
  isValidYm,
  MAX_SAFE_PAISE_BOUNDARY,
  paiseToSafeLegacyRupees,
  parseStrictIsoDate
} from "./money-and-dates.js";

export type CanonicalActionKind =
  | "collect_payment"
  | "decrease_payment"
  | "increase_payment"
  | "interest_waiver"
  | "payment_transfer"
  | "payment_reversal"
  | "add_extra_principal"
  | "reduce_principal"
  | "full_settlement"
  | "save_promise"
  | "cashbook_entry";

export const VALID_CANONICAL_ACTION_KINDS: ReadonlySet<string> = new Set<CanonicalActionKind>([
  "collect_payment",
  "decrease_payment",
  "increase_payment",
  "interest_waiver",
  "payment_transfer",
  "payment_reversal",
  "add_extra_principal",
  "reduce_principal",
  "full_settlement",
  "save_promise",
  "cashbook_entry"
]);

export interface CanonicalLedgerSnapshot {
  principalPaise: bigint;
  monthlyInterestPaise: bigint;
  paidThisMonthPaise: bigint;
  remainingThisMonthPaise: bigint;
  pastDuePaise: bigint;
  totalPayablePaise: bigint;
}

export interface CanonicalActionPlan {
  readonly schemaVersion: 2;
  readonly planId: string;
  readonly idempotencyKey: string;
  readonly ownerId: string;
  readonly sessionGeneration: number;
  readonly cancellationTokenId: string;
  readonly actionKind: CanonicalActionKind;
  readonly borrowerId: string;
  readonly borrowerName: string;
  readonly expectedDocVersion: number;
  readonly ledgerMonth: Ym;
  readonly ledgerMonthMr: string;
  readonly paymentDate: IsoDate;
  readonly asOfDate: IsoDate;
  readonly amountPaise: bigint | null;
  readonly amountRupeesString: string | null;
  readonly safeLegacyRupees: number | null;
  readonly paymentMode: string;
  readonly modeExplicitlyConfirmed: boolean;
  readonly note: string;
  readonly promiseDate: IsoDate | null;
  readonly targetTxId: string | null;
  readonly toLedgerMonth: Ym | null;
  readonly openAccountFirst: boolean;
  readonly beforeSnapshot: CanonicalLedgerSnapshot;
  readonly projectedAfterSnapshot: CanonicalLedgerSnapshot;
  readonly createdAtMs: number;
  readonly expiresAtMs: number;
  readonly planDigest: string;
  readonly summaryMr: string;
}

export interface CreateCanonicalPlanInput {
  ownerId: string;
  sessionGeneration: number;
  borrower: Borrower;
  actionKind: CanonicalActionKind;
  ledgerMonth: Ym;
  paymentDate: IsoDate;
  asOfDate?: IsoDate;
  amountPaise?: bigint | null;
  paymentMode?: string;
  modeExplicitlyConfirmed?: boolean;
  note?: string;
  promiseDate?: IsoDate | null;
  targetTxId?: string | null;
  toLedgerMonth?: Ym | null;
  openAccountFirst?: boolean;
  hideAmounts?: boolean;
  nowMs?: number;
  ttlMs?: number;
}

export interface CreateCanonicalPlanResult {
  ok: boolean;
  plan: CanonicalActionPlan | null;
  errorMr?: string;
}

let seqCounter = 0;

function makeId(prefix: string, nowMs: number): string {
  seqCounter += 1;
  const rand = Math.floor(Math.random() * 0xffffff).toString(16).padStart(6, "0");
  return `${prefix}_${nowMs.toString(36)}_${seqCounter}_${rand}`;
}

// Deterministic 128-bit digest (dual FNV-1a 64-bit) — works synchronously in Browser & Node with zero external deps
export function computeCanonicalDigest(payload: string): string {
  let h1 = 0xcbf29ce484222325n;
  let h2 = 0x84222325cbf29ce4n;
  const prime = 0x100000001b3n;
  const mask64 = 0xffffffffffffffffn;
  for (let i = 0; i < payload.length; i += 1) {
    const code = BigInt(payload.charCodeAt(i));
    h1 ^= code;
    h1 = (h1 * prime) & mask64;
    h2 ^= code + BigInt((i + 1) * 31);
    h2 = (h2 * prime) & mask64;
  }
  return `${h1.toString(16).padStart(16, "0")}${h2.toString(16).padStart(16, "0")}`;
}

function buildDigestPayload(fields: {
  schemaVersion: 2;
  planId: string;
  idempotencyKey: string;
  ownerId: string;
  sessionGeneration: number;
  cancellationTokenId: string;
  actionKind: CanonicalActionKind;
  borrowerId: string;
  expectedDocVersion: number;
  ledgerMonth: Ym;
  paymentDate: IsoDate;
  asOfDate: IsoDate;
  amountPaise: bigint | null;
  paymentMode: string;
  promiseDate: IsoDate | null;
  targetTxId: string | null;
  toLedgerMonth: Ym | null;
  createdAtMs: number;
  expiresAtMs: number;
}): string {
  return JSON.stringify([
    fields.schemaVersion,
    fields.planId,
    fields.idempotencyKey,
    fields.ownerId,
    fields.sessionGeneration,
    fields.cancellationTokenId,
    fields.actionKind,
    fields.borrowerId,
    fields.expectedDocVersion,
    fields.ledgerMonth,
    fields.paymentDate,
    fields.asOfDate,
    fields.amountPaise !== null ? fields.amountPaise.toString() : null,
    fields.paymentMode,
    fields.promiseDate,
    fields.targetTxId,
    fields.toLedgerMonth,
    fields.createdAtMs,
    fields.expiresAtMs
  ]);
}

export function createCanonicalPlan(input: CreateCanonicalPlanInput): CreateCanonicalPlanResult {
  const nowMs = input.nowMs ?? Date.now();
  const ttlMs = Math.max(15_000, Math.min(300_000, input.ttlMs ?? 120_000));
  const ownerId = String(input.ownerId || "").trim();
  const borrower = input.borrower;
  const borrowerId = String(borrower?.id || "").trim();
  const borrowerName = String(borrower?.name || "ग्राहक").trim();

  if (!ownerId) {
    return { ok: false, plan: null, errorMr: "आर्थिक कृतीसाठी वैध लॉगिन (ownerId) आवश्यक आहे." };
  }
  if (!VALID_CANONICAL_ACTION_KINDS.has(input.actionKind)) {
    return { ok: false, plan: null, errorMr: "अज्ञात किंवा अमान्य कृती प्रकार." };
  }
  if (!borrower || !borrowerId || borrower.isDeleted) {
    return { ok: false, plan: null, errorMr: "निवडलेले ग्राहक खाते उपलब्ध नाही किंवा हटवलेले आहे." };
  }
  if (!isValidYm(input.ledgerMonth)) {
    return { ok: false, plan: null, errorMr: `अवैध हिशोब महिना: ${input.ledgerMonth}` };
  }

  const payDateCheck = parseStrictIsoDate(input.paymentDate);
  if (!payDateCheck.ok || !payDateCheck.iso) {
    return { ok: false, plan: null, errorMr: payDateCheck.errorMr };
  }
  const asOfRaw = input.asOfDate || payDateCheck.iso;
  const asOfCheck = parseStrictIsoDate(asOfRaw);
  if (!asOfCheck.ok || !asOfCheck.iso) {
    return { ok: false, plan: null, errorMr: asOfCheck.errorMr };
  }

  let promiseDate: IsoDate | null = null;
  if (input.actionKind === "save_promise") {
    const pCheck = parseStrictIsoDate(input.promiseDate || "");
    if (!pCheck.ok || !pCheck.iso) {
      return { ok: false, plan: null, errorMr: pCheck.errorMr || "वचन तारीख अवैध आहे." };
    }
    promiseDate = pCheck.iso;
  }

  if (input.toLedgerMonth && !isValidYm(input.toLedgerMonth)) {
    return { ok: false, plan: null, errorMr: `लक्ष्य महिना अवैध आहे: ${input.toLedgerMonth}` };
  }

  const requiresAmount = input.actionKind !== "save_promise" && input.actionKind !== "payment_reversal";
  const amountPaise = input.amountPaise ?? null;
  if (requiresAmount && (amountPaise === null || amountPaise <= 0n || amountPaise > MAX_SAFE_PAISE_BOUNDARY)) {
    return { ok: false, plan: null, errorMr: "रक्कम शून्यापेक्षा जास्त आणि सुरक्षित मर्यादेत असावी." };
  }

  const amountRupeesString = amountPaise !== null ? formatPaiseExactString(amountPaise) : null;
  const safeLegacyRupees = amountPaise !== null ? paiseToSafeLegacyRupees(amountPaise) : null;
  if (amountPaise !== null && safeLegacyRupees === null) {
    return { ok: false, plan: null, errorMr: "रक्कम सुरक्षित सीमा ओलांडते." };
  }

  const ledger = computeBorrowerLedger(borrower, input.ledgerMonth);
  if (input.actionKind !== "save_promise") {
    if (ledger.isClosed) {
      return { ok: false, plan: null, errorMr: `${borrowerName} यांचे खाते आधीच बंद (Closed) आहे.` };
    }
    if (ledger.isLocked && !hasInterestWaiver(borrower, input.ledgerMonth) && input.actionKind === "collect_payment") {
      return { ok: false, plan: null, errorMr: `${fmtYmMr(input.ledgerMonth)} हा महिना लॉक आहे.` };
    }
  }

  if (input.actionKind === "reduce_principal" && amountPaise !== null && amountPaise > ledger.principalPaise) {
    return { ok: false, plan: null, errorMr: "कपात मुद्दलापेक्षा जास्त असू शकत नाही." };
  }
  const receiptPlan = isReceiptAdjustment(input.actionKind) && input.targetTxId
    ? planReceiptAdjustment(borrower, input.ledgerMonth, input.actionKind, amountPaise, input.targetTxId) : null;
  if (receiptPlan && !receiptPlan.ok) return { ok: false, plan: null, errorMr: receiptPlan.errorMr };
  if (input.actionKind === "interest_waiver") {
    try {
      projectInterestWaiver(borrower, input.ledgerMonth, amountPaise ?? 0n, "preview", input.note || "", payDateCheck.iso);
    } catch (e) {
      return { ok: false, plan: null, errorMr: (e as Error).message };
    }
  }
  const beforeSnapshot: CanonicalLedgerSnapshot = {
    principalPaise: ledger.principalPaise,
    monthlyInterestPaise: ledger.monthlyInterestPaise,
    paidThisMonthPaise: ledger.paidThisMonthPaise,
    remainingThisMonthPaise: ledger.remainingThisMonthPaise,
    pastDuePaise: ledger.pastDuePaise,
    totalPayablePaise: ledger.totalPayablePaise
  };

  // Compute canonical projected after-state from the same BigInt snapshot (N20)
  let afterPrincipal = beforeSnapshot.principalPaise;
  let afterPaid = beforeSnapshot.paidThisMonthPaise;
  let afterRemThis = beforeSnapshot.remainingThisMonthPaise;
  let afterPastDue = beforeSnapshot.pastDuePaise;

  if (amountPaise !== null) {
    if (receiptPlan?.ok && receiptPlan.deltaPaise < 0n) {
      // Existing receipt-book posts a compensating past due, leaving original payment history intact.
      afterPastDue -= receiptPlan.deltaPaise;
    } else if (input.actionKind === "interest_waiver") {
      afterRemThis = amountPaise >= afterRemThis ? 0n : afterRemThis - amountPaise;
    } else if (input.actionKind === "collect_payment" || input.actionKind === "increase_payment") {
      const applied = amountPaise >= afterRemThis ? afterRemThis : amountPaise;
      afterPaid += applied;
      afterRemThis -= applied;
    } else if (input.actionKind === "decrease_payment") {
      const reduced = amountPaise >= afterPaid ? afterPaid : amountPaise;
      afterPaid -= reduced;
      afterRemThis += reduced;
    } else if (input.actionKind === "add_extra_principal") {
      afterPrincipal += amountPaise;
    } else if (input.actionKind === "reduce_principal") {
      afterPrincipal = afterPrincipal >= amountPaise ? afterPrincipal - amountPaise : 0n;
    } else if (input.actionKind === "full_settlement") {
      afterPrincipal = 0n;
      afterRemThis = 0n;
      afterPastDue = 0n;
    }
  }

  const projectedAfterSnapshot: CanonicalLedgerSnapshot = {
    principalPaise: afterPrincipal,
    monthlyInterestPaise: beforeSnapshot.monthlyInterestPaise - (input.actionKind === "interest_waiver" ? amountPaise! : 0n),
    paidThisMonthPaise: afterPaid,
    remainingThisMonthPaise: afterRemThis,
    pastDuePaise: afterPastDue,
    totalPayablePaise: afterRemThis + afterPastDue + (input.actionKind === "interest_waiver" ? ledger.lateFeePaise : 0n)
  };

  const planId = makeId("vmp2", nowMs);
  const idempotencyKey = makeId(`vmop_${input.actionKind}_${borrowerId}_${input.ledgerMonth}`, nowMs);
  const cancellationTokenId = makeId("vmc", nowMs);
  const paymentMode = String(input.paymentMode || "Cash").trim() || "Cash";
  const expiresAtMs = nowMs + ttlMs;
  const expectedDocVersion = Number(borrower.docVersion || 0);
  const targetTxId = input.targetTxId ? String(input.targetTxId).trim() : null;
  const toLedgerMonth = input.toLedgerMonth ?? null;

  const planDigest = computeCanonicalDigest(
    buildDigestPayload({
      schemaVersion: 2,
      planId,
      idempotencyKey,
      ownerId,
      sessionGeneration: input.sessionGeneration,
      cancellationTokenId,
      actionKind: input.actionKind,
      borrowerId,
      expectedDocVersion,
      ledgerMonth: input.ledgerMonth,
      paymentDate: payDateCheck.iso,
      asOfDate: asOfCheck.iso,
      amountPaise,
      paymentMode,
      promiseDate,
      targetTxId,
      toLedgerMonth,
      createdAtMs: nowMs,
      expiresAtMs
    })
  );

  const hide = Boolean(input.hideAmounts);
  const amtFmt = amountPaise !== null ? formatPaiseInr(amountPaise, false, hide) : "";
  const ledgerMonthMr = fmtYmMr(input.ledgerMonth);
  const summaryMr = input.actionKind === "interest_waiver"
    ? `${borrowerName} | ${ledgerMonthMr} | व्याज माफी ${amtFmt} | बाकी व्याज ${formatPaiseInr(beforeSnapshot.remainingThisMonthPaise, false, hide)} → ${formatPaiseInr(afterRemThis, false, hide)} | रोख जमा व मुद्दल बदलणार नाही. या महिन्याचे निव्वळ व्याज निश्चित होईल.`
    : receiptPlan?.ok
    ? `${borrowerName} | ${ledgerMonthMr} | मूळ पावती ${receiptPlan.targetTxId} | ${formatPaiseInr(receiptPlan.oldPaise, false, hide)} → ${formatPaiseInr(receiptPlan.newPaise, false, hide)} | मुद्दल अपरिवर्तित. मूळ पावती न बदलता दुरुस्तीची स्वतंत्र नोंद होईल.`
    : `प्रिव्ह्यू [${input.actionKind}] — ${borrowerName} | महिना: ${ledgerMonthMr} | तारीख: ${payDateCheck.iso}` +
    (amtFmt ? ` | रक्कम: ${amtFmt} (${paymentMode})` : "") +
    ` | बाकी: ${formatPaiseInr(beforeSnapshot.totalPayablePaise, false, hide)} → ${formatPaiseInr(projectedAfterSnapshot.totalPayablePaise, false, hide)}`;

  const plan: CanonicalActionPlan = Object.freeze({
    schemaVersion: 2,
    planId,
    idempotencyKey,
    ownerId,
    sessionGeneration: input.sessionGeneration,
    cancellationTokenId,
    actionKind: input.actionKind,
    borrowerId,
    borrowerName,
    expectedDocVersion,
    ledgerMonth: input.ledgerMonth,
    ledgerMonthMr,
    paymentDate: payDateCheck.iso,
    asOfDate: asOfCheck.iso,
    amountPaise,
    amountRupeesString,
    safeLegacyRupees,
    paymentMode,
    modeExplicitlyConfirmed: Boolean(input.modeExplicitlyConfirmed),
    note: String(input.note || "").trim(),
    promiseDate,
    targetTxId,
    toLedgerMonth,
    openAccountFirst: Boolean(input.openAccountFirst),
    beforeSnapshot: Object.freeze(beforeSnapshot),
    projectedAfterSnapshot: Object.freeze(projectedAfterSnapshot),
    createdAtMs: nowMs,
    expiresAtMs,
    planDigest,
    summaryMr
  });

  return { ok: true, plan };
}

interface SerializedSnapshot {
  principalPaise: string;
  monthlyInterestPaise: string;
  paidThisMonthPaise: string;
  remainingThisMonthPaise: string;
  pastDuePaise: string;
  totalPayablePaise: string;
}

interface SerializedCanonicalPlan {
  schemaVersion: 2;
  planId: string;
  idempotencyKey: string;
  ownerId: string;
  sessionGeneration: number;
  cancellationTokenId: string;
  actionKind: CanonicalActionKind;
  borrowerId: string;
  borrowerName: string;
  expectedDocVersion: number;
  ledgerMonth: Ym;
  ledgerMonthMr: string;
  paymentDate: IsoDate;
  asOfDate: IsoDate;
  amountPaise: string | null;
  amountRupeesString: string | null;
  safeLegacyRupees: number | null;
  paymentMode: string;
  modeExplicitlyConfirmed: boolean;
  note: string;
  promiseDate: IsoDate | null;
  targetTxId: string | null;
  toLedgerMonth: Ym | null;
  openAccountFirst: boolean;
  beforeSnapshot: SerializedSnapshot;
  projectedAfterSnapshot: SerializedSnapshot;
  createdAtMs: number;
  expiresAtMs: number;
  planDigest: string;
  summaryMr: string;
}

function serializeSnap(s: CanonicalLedgerSnapshot): SerializedSnapshot {
  return {
    principalPaise: s.principalPaise.toString(),
    monthlyInterestPaise: s.monthlyInterestPaise.toString(),
    paidThisMonthPaise: s.paidThisMonthPaise.toString(),
    remainingThisMonthPaise: s.remainingThisMonthPaise.toString(),
    pastDuePaise: s.pastDuePaise.toString(),
    totalPayablePaise: s.totalPayablePaise.toString()
  };
}

function parseSnap(raw: unknown): CanonicalLedgerSnapshot | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  try {
    return Object.freeze({
      principalPaise: BigInt(String(r.principalPaise)),
      monthlyInterestPaise: BigInt(String(r.monthlyInterestPaise)),
      paidThisMonthPaise: BigInt(String(r.paidThisMonthPaise)),
      remainingThisMonthPaise: BigInt(String(r.remainingThisMonthPaise)),
      pastDuePaise: BigInt(String(r.pastDuePaise)),
      totalPayablePaise: BigInt(String(r.totalPayablePaise))
    });
  } catch {
    return null;
  }
}

export function serializeCanonicalPlan(plan: CanonicalActionPlan): string {
  const payload: SerializedCanonicalPlan = {
    schemaVersion: 2,
    planId: plan.planId,
    idempotencyKey: plan.idempotencyKey,
    ownerId: plan.ownerId,
    sessionGeneration: plan.sessionGeneration,
    cancellationTokenId: plan.cancellationTokenId,
    actionKind: plan.actionKind,
    borrowerId: plan.borrowerId,
    borrowerName: plan.borrowerName,
    expectedDocVersion: plan.expectedDocVersion,
    ledgerMonth: plan.ledgerMonth,
    ledgerMonthMr: plan.ledgerMonthMr,
    paymentDate: plan.paymentDate,
    asOfDate: plan.asOfDate,
    amountPaise: plan.amountPaise !== null ? plan.amountPaise.toString() : null,
    amountRupeesString: plan.amountRupeesString,
    safeLegacyRupees: plan.safeLegacyRupees,
    paymentMode: plan.paymentMode,
    modeExplicitlyConfirmed: plan.modeExplicitlyConfirmed,
    note: plan.note,
    promiseDate: plan.promiseDate,
    targetTxId: plan.targetTxId,
    toLedgerMonth: plan.toLedgerMonth,
    openAccountFirst: plan.openAccountFirst,
    beforeSnapshot: serializeSnap(plan.beforeSnapshot),
    projectedAfterSnapshot: serializeSnap(plan.projectedAfterSnapshot),
    createdAtMs: plan.createdAtMs,
    expiresAtMs: plan.expiresAtMs,
    planDigest: plan.planDigest,
    summaryMr: plan.summaryMr
  };
  return JSON.stringify(payload);
}

// 009 (P0): Strict restored-proposal validation — verifies schema, enum, owner, dates, amount consistency, digest & expiry
export function restoreAndVerifyCanonicalPlan(
  rawJson: string,
  expectedOwnerId: string,
  nowMs: number = Date.now()
): { ok: boolean; plan: CanonicalActionPlan | null; errorMr?: string } {
  try {
    const parsed = JSON.parse(rawJson) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object" || parsed.schemaVersion !== 2) {
      return { ok: false, plan: null, errorMr: "प्रिव्ह्यू स्कीमा अवैध आहे." };
    }
    if (typeof parsed.ownerId !== "string" || !parsed.ownerId || parsed.ownerId !== expectedOwnerId) {
      return { ok: false, plan: null, errorMr: "प्रिव्ह्यू खाते मालकाशी जुळत नाही." };
    }
    if (typeof parsed.actionKind !== "string" || !VALID_CANONICAL_ACTION_KINDS.has(parsed.actionKind)) {
      return { ok: false, plan: null, errorMr: "अवैध कृती प्रकार." };
    }
    if (typeof parsed.planId !== "string" || typeof parsed.idempotencyKey !== "string" || typeof parsed.borrowerId !== "string") {
      return { ok: false, plan: null, errorMr: "आवश्यक ओळख फील्ड गहाळ आहेत." };
    }
    if (typeof parsed.ledgerMonth !== "string" || !isValidYm(parsed.ledgerMonth)) {
      return { ok: false, plan: null, errorMr: "अवैध महिना." };
    }
    const payCheck = parseStrictIsoDate(String(parsed.paymentDate || ""));
    const asOfCheck = parseStrictIsoDate(String(parsed.asOfDate || ""));
    if (!payCheck.ok || !payCheck.iso || !asOfCheck.ok || !asOfCheck.iso) {
      return { ok: false, plan: null, errorMr: "प्रिव्ह्यूमधील तारीख अवैध आहे." };
    }
    const createdAtMs = Number(parsed.createdAtMs);
    const expiresAtMs = Number(parsed.expiresAtMs);
    if (!Number.isFinite(createdAtMs) || !Number.isFinite(expiresAtMs) || expiresAtMs <= createdAtMs) {
      return { ok: false, plan: null, errorMr: "प्रिव्ह्यू वेळ मर्यादा अवैध आहे." };
    }
    if (nowMs > expiresAtMs) {
      return { ok: false, plan: null, errorMr: "पुनर्संचयित प्रिव्ह्यू कालबाह्य (expired) झाला आहे." };
    }

    let amountPaise: bigint | null = null;
    if (parsed.amountPaise !== null && parsed.amountPaise !== undefined) {
      if (typeof parsed.amountPaise !== "string" || !/^\d+$/.test(parsed.amountPaise)) {
        return { ok: false, plan: null, errorMr: "प्रिव्ह्यू रक्कम अवैध आहे." };
      }
      amountPaise = BigInt(parsed.amountPaise);
      if (amountPaise <= 0n || amountPaise > MAX_SAFE_PAISE_BOUNDARY) {
        return { ok: false, plan: null, errorMr: "प्रिव्ह्यू रक्कम सुरक्षित मर्यादेबाहेर आहे." };
      }
      const expectedStr = formatPaiseExactString(amountPaise);
      if (parsed.amountRupeesString !== expectedStr) {
        return { ok: false, plan: null, errorMr: "रक्कम विसंगती आढळली (amount tampering detected)." };
      }
    }

    const beforeSnapshot = parseSnap(parsed.beforeSnapshot);
    const projectedAfterSnapshot = parseSnap(parsed.projectedAfterSnapshot);
    if (!beforeSnapshot || !projectedAfterSnapshot) {
      return { ok: false, plan: null, errorMr: "खाते स्नॅपशॉट अवैध आहे." };
    }

    const promiseDate = typeof parsed.promiseDate === "string" ? parsed.promiseDate : null;
    if (promiseDate && !parseStrictIsoDate(promiseDate).ok) {
      return { ok: false, plan: null, errorMr: "वचन तारीख अवैध आहे." };
    }
    const toLedgerMonth = typeof parsed.toLedgerMonth === "string" ? parsed.toLedgerMonth : null;
    if (toLedgerMonth && !isValidYm(toLedgerMonth)) {
      return { ok: false, plan: null, errorMr: "लक्ष्य महिना अवैध आहे." };
    }

    const expectedDigest = computeCanonicalDigest(
      buildDigestPayload({
        schemaVersion: 2,
        planId: parsed.planId,
        idempotencyKey: parsed.idempotencyKey,
        ownerId: parsed.ownerId,
        sessionGeneration: Number(parsed.sessionGeneration || 0),
        cancellationTokenId: String(parsed.cancellationTokenId || ""),
        actionKind: parsed.actionKind as CanonicalActionKind,
        borrowerId: parsed.borrowerId,
        expectedDocVersion: Number(parsed.expectedDocVersion || 0),
        ledgerMonth: parsed.ledgerMonth,
        paymentDate: payCheck.iso,
        asOfDate: asOfCheck.iso,
        amountPaise,
        paymentMode: String(parsed.paymentMode || "Cash"),
        promiseDate,
        targetTxId: typeof parsed.targetTxId === "string" ? parsed.targetTxId : null,
        toLedgerMonth,
        createdAtMs,
        expiresAtMs
      })
    );

    if (parsed.planDigest !== expectedDigest) {
      return { ok: false, plan: null, errorMr: "प्रिव्ह्यू अखंडता तपासणी अयशस्वी (tampered proposal rejected)." };
    }

    const restored: CanonicalActionPlan = Object.freeze({
      schemaVersion: 2,
      planId: parsed.planId,
      idempotencyKey: parsed.idempotencyKey,
      ownerId: parsed.ownerId,
      sessionGeneration: Number(parsed.sessionGeneration || 0),
      cancellationTokenId: String(parsed.cancellationTokenId || ""),
      actionKind: parsed.actionKind as CanonicalActionKind,
      borrowerId: parsed.borrowerId,
      borrowerName: String(parsed.borrowerName || "ग्राहक"),
      expectedDocVersion: Number(parsed.expectedDocVersion || 0),
      ledgerMonth: parsed.ledgerMonth,
      ledgerMonthMr: String(parsed.ledgerMonthMr || fmtYmMr(parsed.ledgerMonth)),
      paymentDate: payCheck.iso,
      asOfDate: asOfCheck.iso,
      amountPaise,
      amountRupeesString: amountPaise !== null ? formatPaiseExactString(amountPaise) : null,
      safeLegacyRupees: amountPaise !== null ? paiseToSafeLegacyRupees(amountPaise) : null,
      paymentMode: String(parsed.paymentMode || "Cash"),
      modeExplicitlyConfirmed: Boolean(parsed.modeExplicitlyConfirmed),
      note: String(parsed.note || ""),
      promiseDate,
      targetTxId: typeof parsed.targetTxId === "string" ? parsed.targetTxId : null,
      toLedgerMonth,
      openAccountFirst: Boolean(parsed.openAccountFirst),
      beforeSnapshot,
      projectedAfterSnapshot,
      createdAtMs,
      expiresAtMs,
      planDigest: expectedDigest,
      summaryMr: String(parsed.summaryMr || "")
    });

    return { ok: true, plan: restored };
  } catch {
    return { ok: false, plan: null, errorMr: "प्रिव्ह्यू डेटा खराब झाला आहे." };
  }
}

// 002 + N06 + F19: Durable Operation Journal (survives reloads, blocks double-commit, tracks queued/committed/failed/unknown)
export type JournalStatus = "reserved" | "queued" | "executing" | "committed" | "failed" | "unknown";

export interface OperationJournalEntry {
  idempotencyKey: string;
  ownerId: string;
  actionKind: CanonicalActionKind;
  borrowerId: string;
  planDigest: string;
  status: JournalStatus;
  createdAtMs: number;
  updatedAtMs: number;
  receiptId?: string;
  errorMr?: string;
}

export interface KeyValueStorageLike {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
}

const DEFAULT_JOURNAL_KEY = "vyaj_mitra_op_journal_v2";
const MAX_JOURNAL_ENTRIES = 250;

export class DurableOperationJournal {
  private readonly storageKey: string;
  private readonly storage: KeyValueStorageLike | null;
  private readonly memCache = new Map<string, OperationJournalEntry>();

  constructor(storage?: KeyValueStorageLike | null, storageKey: string = DEFAULT_JOURNAL_KEY) {
    this.storageKey = storageKey;
    if (storage !== undefined) {
      this.storage = storage;
    } else if (typeof window !== "undefined" && window.localStorage) {
      this.storage = window.localStorage;
    } else {
      this.storage = null;
    }
    this.hydrateFromStorage();
  }

  private hydrateFromStorage(): void {
    if (!this.storage) return;
    try {
      const raw = this.storage.getItem(this.storageKey);
      if (!raw) return;
      const parsed = JSON.parse(raw) as OperationJournalEntry[];
      if (!Array.isArray(parsed)) return;
      for (const item of parsed) {
        if (item && typeof item.idempotencyKey === "string" && typeof item.ownerId === "string") {
          this.memCache.set(item.idempotencyKey, item);
        }
      }
    } catch {
      // Corrupt journal never crashes app; starts clean in memory
    }
  }

  private persist(): void {
    if (!this.storage) return;
    try {
      const all = Array.from(this.memCache.values())
        .sort((a, b) => b.updatedAtMs - a.updatedAtMs)
        .slice(0, MAX_JOURNAL_ENTRIES);
      this.storage.setItem(this.storageKey, JSON.stringify(all));
    } catch {
      // Ignore quota errors
    }
  }

  // Synchronous reservation BEFORE any await (eliminates N03 race window)
  reserveSync(plan: CanonicalActionPlan, nowMs: number = Date.now()): { ok: boolean; existing?: OperationJournalEntry } {
    const existing = this.memCache.get(plan.idempotencyKey);
    if (existing && (existing.status === "reserved" || existing.status === "executing" || existing.status === "committed" || existing.status === "queued" || existing.status === "unknown")) {
      return { ok: false, existing };
    }
    const entry: OperationJournalEntry = {
      idempotencyKey: plan.idempotencyKey,
      ownerId: plan.ownerId,
      actionKind: plan.actionKind,
      borrowerId: plan.borrowerId,
      planDigest: plan.planDigest,
      status: "reserved",
      createdAtMs: nowMs,
      updatedAtMs: nowMs
    };
    this.memCache.set(plan.idempotencyKey, entry);
    this.persist();
    return { ok: true };
  }

  updateStatus(
    idempotencyKey: string,
    status: JournalStatus,
    extra: { receiptId?: string; errorMr?: string; nowMs?: number } = {}
  ): void {
    const prev = this.memCache.get(idempotencyKey);
    if (!prev) return;
    const next: OperationJournalEntry = {
      ...prev,
      status,
      updatedAtMs: extra.nowMs ?? Date.now(),
      receiptId: extra.receiptId ?? prev.receiptId,
      errorMr: extra.errorMr ?? prev.errorMr
    };
    this.memCache.set(idempotencyKey, next);
    this.persist();
  }

  releaseFailedReservation(idempotencyKey: string, errorMr: string, nowMs: number = Date.now()): void {
    this.updateStatus(idempotencyKey, "failed", { errorMr, nowMs });
  }

  getEntry(idempotencyKey: string): OperationJournalEntry | null {
    return this.memCache.get(idempotencyKey) ?? null;
  }

  listByOwner(ownerId: string): OperationJournalEntry[] {
    return Array.from(this.memCache.values())
      .filter((e) => e.ownerId === ownerId)
      .sort((a, b) => b.updatedAtMs - a.updatedAtMs);
  }
}