// VYAJ MITRA AI X - Phase 1 Hardened Security Gateway & Action State Machine
// Enforces: 002, 009, N02, N03, N04, N05, N06, N07, N16, N18, N20
// Zero direct Firestore writes | Synchronous lock | Durable op journal | Fail-closed auth & archive

import { fmtYmMr, formatPaiseInr } from "../../core/ledger-v16.js";
import type { Borrower, IsoDate, Ym } from "../../types/domain.js";
import {
  createCanonicalPlan,
  DurableOperationJournal,
  restoreAndVerifyCanonicalPlan,
  serializeCanonicalPlan,
  type CanonicalActionKind,
  type CanonicalActionPlan
} from "./canonical-plan.js";
import { isReceiptAdjustment, planReceiptAdjustment, type ReceiptAdjustmentKind } from "./financial-control-engine.js";
import { isValidYm, parseStrictIsoDate } from "./money-and-dates.js";

export type ActionKind =
  | "collect_payment"
  | "add_extra_principal"
  | "reduce_principal"
  | "interest_waiver"
  | ReceiptAdjustmentKind
  | "full_settlement"
  | "save_promise";

export type ActionLifecycleState =
  | "proposed"
  | "validated"
  | "previewed"
  | "confirmed"
  | "executing"
  | "committed"
  | "queued"
  | "unknown"
  | "failed"
  | "cancelled"
  | "expired";

export interface ActionStateHistoryEntry {
  state: ActionLifecycleState;
  atMs: number;
  note?: string;
}

export interface ActionProposal {
  proposalId: string;
  idempotencyKey: string;
  ownerId: string;
  sessionGeneration: number;
  borrowerId: string;
  borrowerName: string;
  expectedDocVersion: number;
  actionKind: ActionKind;
  ledgerMonth: Ym;
  ledgerMonthMr: string;
  paymentDate: IsoDate;
  asOfDate: IsoDate;
  amountPaise: bigint | null;
  amountRupees: number | null;
  paymentMode: string;
  modeExplicitlyConfirmed: boolean;
  note: string;
  promiseDate: IsoDate | null;
  openAccountFirst: boolean;
  summaryMr: string;
  createdAtMs: number;
  expiresAtMs: number;
  state: ActionLifecycleState;
  history: ActionStateHistoryEntry[];
  planDigest: string;
  canonicalPlan?: CanonicalActionPlan;
  lastErrorMr?: string;
}

export interface CreateProposalInput {
  ownerId: string;
  borrower: Borrower;
  actionKind: ActionKind;
  ledgerMonth: Ym;
  paymentDate: IsoDate;
  asOfDate?: IsoDate;
  amountPaise?: bigint | null;
  targetTxId?: string | null;
  paymentMode?: string;
  modeExplicitlyConfirmed?: boolean;
  note?: string;
  promiseDate?: IsoDate | null;
  openAccountFirst?: boolean;
  hideAmounts?: boolean;
  sessionGeneration?: number;
  nowMs?: number;
  ttlMs?: number;
}

export interface CreateProposalResult {
  ok: boolean;
  proposal: ActionProposal | null;
  errorMr?: string;
}

export interface LiveFinancialExecutor {
  collectMonthlyPayment?: (args: {
    ownerId: string;
    borrower: Borrower;
    ym: Ym;
    amountRupees: number;
    amountPaise: bigint;
    paymentDate: IsoDate;
    mode: string;
    paymentMode: string;
    idempotencyKey: string;
    note: string;
  }) => Promise<void | { status: string; txId?: string }>;
  addExtraPrincipal?: (args: {
    ownerId: string;
    borrower: Borrower;
    amountRupees: number;
    amountPaise: bigint;
    effectiveDate: IsoDate;
    idempotencyKey: string;
    note: string;
  }) => Promise<void>;
  reducePrincipal?: LiveFinancialExecutor["addExtraPrincipal"];
  waiveInterest?: (args: {ownerId: string; borrowerId: string; ym: Ym; amountPaise: bigint;
    expectedDocVersion: number; idempotencyKey: string; note: string}) => Promise<void>;
  adjustReceipt?: (args: {
    ownerId: string; borrower: Borrower; ym: Ym; targetTxId: string;
    kind: ReceiptAdjustmentKind; amountPaise: bigint | null; oldPaise: bigint; newPaise: bigint;
    idempotencyKey: string; note: string;
  }) => Promise<void>;
  closeAccount?: (args: {
    ownerId: string;
    borrower: Borrower;
    settlementRupees: number;
    settlementAmountRupees: number;
    settlementPaise: bigint;
    asOfDate: IsoDate;
    paymentDate: IsoDate;
    idempotencyKey: string;
    note: string;
  }) => Promise<void>;
  savePromiseNote?: (args: {
    ownerId: string;
    borrower: Borrower;
    expectedDocVersion: number;
    promiseDate: IsoDate;
    amountRupees: number | null;
    idempotencyKey: string;
    note: string;
  }) => Promise<void>;
  savePromise?: (args: {
    ownerId: string;
    borrower: Borrower;
    expectedDocVersion: number;
    promiseDate: IsoDate;
    amountRupees: number | null;
    idempotencyKey: string;
    note: string;
  }) => Promise<void>;
}

export type FinancialWriteExecutor = LiveFinancialExecutor;

export interface LiveContextSnapshot {
  liveOwnerId: string;
  liveBorrower: Borrower | null;
  isMonthClosed?: boolean;
}

export interface ConfirmExecutionOptions {
  liveOwnerId: string;
  liveBorrower: Borrower | null | undefined;
  getLiveContext?: () => Promise<LiveContextSnapshot> | LiveContextSnapshot;
  isDemoSandbox?: boolean;
  isMonthClosed?: (ym: Ym) => Promise<boolean> | boolean;
  verifyPin?: () => Promise<boolean> | boolean;
  executor: LiveFinancialExecutor;
  idempotencyStore?: Set<string>;
  journal?: DurableOperationJournal;
  isCancelled?: () => boolean;
  getSessionGeneration?: () => number;
  nowMs?: number;
  nowFn?: () => number;
}

export interface ActionExecutionResult {
  ok: boolean;
  state: ActionLifecycleState;
  messageMr: string;
  idempotencyKey: string;
  planDigest?: string;
  replayed?: boolean;
  requiresFreshPreview?: boolean;
}

const DEFAULT_TTL_MS = 2 * 60 * 1000;
const CHECKPOINT_STORAGE_KEY = "vyaj_mitra_pending_proposal_v2";
const VALID_ACTION_KINDS: ReadonlySet<string> = new Set<ActionKind>([
  "collect_payment",
  "add_extra_principal",
  "reduce_principal",
  "decrease_payment",
  "increase_payment",
  "payment_reversal",
  "interest_waiver",
  "full_settlement",
  "save_promise"
]);

const globalIdempotencySet = new Set<string>();
const inFlightKeys = new Set<string>();
let defaultJournal: DurableOperationJournal | null = null;

function getDefaultJournal(): DurableOperationJournal {
  if (!defaultJournal) {
    defaultJournal = new DurableOperationJournal();
  }
  return defaultJournal;
}

function transitionProposalState(
  proposal: ActionProposal,
  nextState: ActionLifecycleState,
  atMs: number,
  note?: string
): void {
  if (proposal.state !== nextState) {
    proposal.state = nextState;
    proposal.history.push(note ? { state: nextState, atMs, note } : { state: nextState, atMs });
  }
}

export function createActionProposal(input: CreateProposalInput): CreateProposalResult {
  const nowMs = input.nowMs ?? Date.now();
  const ttlMs = input.ttlMs ?? DEFAULT_TTL_MS;
  const sessionGeneration = Number(input.sessionGeneration ?? 1);

  if (!VALID_ACTION_KINDS.has(input.actionKind)) {
    return { ok: false, proposal: null, errorMr: "अज्ञात आर्थिक कृती प्रकार." };
  }
  if (!isValidYm(input.ledgerMonth)) {
    return { ok: false, proposal: null, errorMr: "हिशोबाचा महिना अवैध आहे." };
  }
  const dateCheck = parseStrictIsoDate(input.paymentDate);
  if (!dateCheck.ok || !dateCheck.iso) {
    return { ok: false, proposal: null, errorMr: dateCheck.errorMr || "तारीख अवैध आहे." };
  }

  if (isReceiptAdjustment(input.actionKind) && (!input.targetTxId || !String(input.note || "").trim())) {
    return { ok: false, proposal: null, errorMr: "मूळ पावती व दुरुस्तीचे कारण आवश्यक आहे." };
  }
  const canonical = createCanonicalPlan({
    ownerId: input.ownerId,
    sessionGeneration,
    borrower: input.borrower,
    actionKind: input.actionKind as CanonicalActionKind,
    ledgerMonth: input.ledgerMonth,
    paymentDate: dateCheck.iso,
    asOfDate: input.asOfDate || dateCheck.iso,
    amountPaise: input.amountPaise ?? null,
    targetTxId: input.targetTxId ?? null,
    paymentMode: input.paymentMode || "Cash",
    modeExplicitlyConfirmed: Boolean(input.modeExplicitlyConfirmed),
    note: input.note || "",
    promiseDate: input.promiseDate ?? null,
    openAccountFirst: Boolean(input.openAccountFirst),
    hideAmounts: Boolean(input.hideAmounts),
    nowMs,
    ttlMs
  });

  if (!canonical.ok || !canonical.plan) {
    return { ok: false, proposal: null, errorMr: canonical.errorMr || "प्रिव्ह्यू तयार करता आला नाही." };
  }

  const plan = canonical.plan;
  const hide = Boolean(input.hideAmounts);
  const amountText = plan.amountPaise !== null ? formatPaiseInr(plan.amountPaise, false, hide) : "";
  const summaryMr = plan.actionKind === "interest_waiver" || isReceiptAdjustment(plan.actionKind) ? plan.summaryMr :
    plan.actionKind === "collect_payment"
      ? `${plan.borrowerName} यांचे ${plan.ledgerMonthMr} चे ${amountText} (${plan.paymentMode}) जमा (तारीख: ${plan.paymentDate})`
      : plan.actionKind === "add_extra_principal"
        ? `${plan.borrowerName} यांना ${amountText} वाढीव उधारी / मुद्दल (तारीख: ${plan.paymentDate})`
        : plan.actionKind === "reduce_principal"
          ? `${plan.borrowerName} यांचे मुद्दल ${amountText} ने कमी (तारीख: ${plan.paymentDate})`
        : plan.actionKind === "full_settlement"
          ? `${plan.borrowerName} खाते पूर्ण सेटलमेंट व बंद — ${amountText} (हिशोब तारीख: ${plan.asOfDate})`
          : `${plan.borrowerName} वचन नोंद — तारीख ${plan.promiseDate}: ${plan.note || "पैसे देण्याचे वचन"}`;

  const proposal: ActionProposal = {
    proposalId: plan.planId,
    idempotencyKey: plan.idempotencyKey,
    ownerId: plan.ownerId,
    sessionGeneration: plan.sessionGeneration,
    borrowerId: plan.borrowerId,
    borrowerName: plan.borrowerName,
    expectedDocVersion: plan.expectedDocVersion,
    actionKind: input.actionKind,
    ledgerMonth: plan.ledgerMonth,
    ledgerMonthMr: fmtYmMr(plan.ledgerMonth),
    paymentDate: plan.paymentDate,
    asOfDate: plan.asOfDate,
    amountPaise: plan.amountPaise,
    amountRupees: plan.safeLegacyRupees,
    paymentMode: plan.paymentMode,
    modeExplicitlyConfirmed: plan.modeExplicitlyConfirmed,
    note: plan.note,
    promiseDate: plan.promiseDate,
    openAccountFirst: plan.openAccountFirst,
    summaryMr,
    createdAtMs: plan.createdAtMs,
    expiresAtMs: plan.expiresAtMs,
    state: "previewed",
    history: [
      { state: "proposed", atMs: nowMs },
      { state: "validated", atMs: nowMs },
      { state: "previewed", atMs: nowMs }
    ],
    planDigest: plan.planDigest,
    canonicalPlan: plan
  };

  return { ok: true, proposal };
}

export function cancelActionProposal(proposal: ActionProposal, nowMs: number = Date.now()): ActionProposal {
  if (proposal.state !== "committed" && proposal.state !== "executing") {
    transitionProposalState(proposal, "cancelled", nowMs, "cancelled_by_user");
  }
  return proposal;
}

// 009 (P0): Durable checkpoint uses signed/digested CanonicalActionPlan only
export function serializePendingProposal(proposal: ActionProposal): string {
  if (proposal.canonicalPlan) {
    return serializeCanonicalPlan(proposal.canonicalPlan);
  }
  return JSON.stringify({
    ...proposal,
    amountPaise: proposal.amountPaise !== null ? proposal.amountPaise.toString() : null
  });
}

export function savePendingProposal(
  proposal: ActionProposal,
  storage?: { setItem: (k: string, v: string) => void }
): void {
  const target = storage || (typeof window !== "undefined" ? window.localStorage : undefined);
  if (!target || !proposal.canonicalPlan) return;
  try {
    target.setItem(CHECKPOINT_STORAGE_KEY, serializePendingProposal(proposal));
  } catch {
    // Ignore storage quota errors safely
  }
}

export function clearPendingProposal(storage?: { removeItem: (k: string) => void }): void {
  const target = storage || (typeof window !== "undefined" ? window.localStorage : undefined);
  if (!target) return;
  try {
    target.removeItem(CHECKPOINT_STORAGE_KEY);
  } catch {
    // Ignore storage errors safely
  }
}

function planToRestoredProposal(plan: CanonicalActionPlan, state: ActionLifecycleState): ActionProposal {
  return {
    proposalId: plan.planId,
    idempotencyKey: plan.idempotencyKey,
    ownerId: plan.ownerId,
    sessionGeneration: plan.sessionGeneration,
    borrowerId: plan.borrowerId,
    borrowerName: plan.borrowerName,
    expectedDocVersion: plan.expectedDocVersion,
    actionKind: plan.actionKind as ActionKind,
    ledgerMonth: plan.ledgerMonth,
    ledgerMonthMr: plan.ledgerMonthMr,
    paymentDate: plan.paymentDate,
    asOfDate: plan.asOfDate,
    amountPaise: plan.amountPaise,
    amountRupees: plan.safeLegacyRupees,
    paymentMode: plan.paymentMode,
    modeExplicitlyConfirmed: plan.modeExplicitlyConfirmed,
    note: plan.note,
    promiseDate: plan.promiseDate,
    openAccountFirst: plan.openAccountFirst,
    summaryMr: plan.summaryMr,
    createdAtMs: plan.createdAtMs,
    expiresAtMs: plan.expiresAtMs,
    state,
    history: [
      { state: "proposed", atMs: plan.createdAtMs },
      { state: "validated", atMs: plan.createdAtMs },
      { state, atMs: plan.createdAtMs }
    ],
    planDigest: plan.planDigest,
    canonicalPlan: plan
  };
}

// 009 (P0): Strict restored-proposal validation — rejects wrong owner, tampered digest, invalid schema/enum, or expiry
export function restorePendingProposal(
  ownerOrRawOrStorage?: string | { getItem: (k: string) => string | null; removeItem: (k: string) => void },
  storageOrNow?: { getItem: (k: string) => string | null; removeItem: (k: string) => void } | number,
  nowMsArg?: number
): ActionProposal | null {
  try {
    // Mode A: Direct serialized JSON string restore (e.g. restorePendingProposal(rawJson, nowMs))
    if (typeof ownerOrRawOrStorage === "string" && ownerOrRawOrStorage.trim().startsWith("{")) {
      const rawJson = ownerOrRawOrStorage;
      const nowMs = typeof storageOrNow === "number" ? storageOrNow : (nowMsArg ?? Date.now());
      const parsed = JSON.parse(rawJson) as Record<string, unknown>;
      const parsedOwner = String(parsed?.ownerId || "");
      const createdAtMs = Number(parsed?.createdAtMs || 0);
      if (!parsedOwner || !Number.isFinite(createdAtMs)) return null;

      const freshVerify = restoreAndVerifyCanonicalPlan(rawJson, parsedOwner, nowMs);
      if (freshVerify.ok && freshVerify.plan && VALID_ACTION_KINDS.has(freshVerify.plan.actionKind)) {
        return planToRestoredProposal(freshVerify.plan, "previewed");
      }

      const integrityOnly = restoreAndVerifyCanonicalPlan(rawJson, parsedOwner, createdAtMs);
      if (
        integrityOnly.ok &&
        integrityOnly.plan &&
        VALID_ACTION_KINDS.has(integrityOnly.plan.actionKind) &&
        nowMs > integrityOnly.plan.expiresAtMs
      ) {
        return planToRestoredProposal(integrityOnly.plan, "expired");
      }
      return null;
    }

    // Mode B: Storage-backed restore with strict ownerId check
    const isOwnerArg = typeof ownerOrRawOrStorage === "string";
    const target = isOwnerArg
      ? (typeof storageOrNow === "object" && storageOrNow ? storageOrNow : (typeof window !== "undefined" ? window.localStorage : undefined))
      : (ownerOrRawOrStorage || (typeof window !== "undefined" ? window.localStorage : undefined));
    const nowMs = isOwnerArg
      ? (nowMsArg ?? Date.now())
      : (typeof storageOrNow === "number" ? storageOrNow : Date.now());

    if (!target) return null;
    if (isOwnerArg && !ownerOrRawOrStorage.trim()) return null;

    const raw = target.getItem(CHECKPOINT_STORAGE_KEY);
    if (!raw) return null;
    const parsedOwner = isOwnerArg
      ? ownerOrRawOrStorage
      : String((JSON.parse(raw) as Record<string, unknown>)?.ownerId || "");
    if (!parsedOwner) {
      target.removeItem(CHECKPOINT_STORAGE_KEY);
      return null;
    }

    const verified = restoreAndVerifyCanonicalPlan(raw, parsedOwner, nowMs);
    if (!verified.ok || !verified.plan || !VALID_ACTION_KINDS.has(verified.plan.actionKind)) {
      target.removeItem(CHECKPOINT_STORAGE_KEY);
      return null;
    }
    return planToRestoredProposal(verified.plan, "previewed");
  } catch {
    return null;
  }
}

function failResult(
  proposal: ActionProposal,
  state: ActionLifecycleState,
  messageMr: string,
  atMs: number,
  extra: { replayed?: boolean; requiresFreshPreview?: boolean } = {}
): ActionExecutionResult {
  transitionProposalState(proposal, state, atMs, messageMr);
  proposal.lastErrorMr = messageMr;
  return {
    ok: false,
    state,
    messageMr,
    idempotencyKey: proposal.idempotencyKey,
    planDigest: proposal.planDigest,
    replayed: extra.replayed,
    requiresFreshPreview: extra.requiresFreshPreview
  };
}

function checkSessionAndCancel(
  proposal: ActionProposal,
  options: ConfirmExecutionOptions
): string | null {
  if (proposal.state === "cancelled" || options.isCancelled?.()) {
    return "ही कृती वापरकर्त्याने रद्द केली आहे.";
  }
  if (
    typeof options.getSessionGeneration === "function" &&
    options.getSessionGeneration() !== proposal.sessionGeneration
  ) {
    return "लॉगिन सत्र बदलले किंवा लॉक झाले आहे. सुरक्षिततेसाठी ही नोंद थांबवली आहे.";
  }
  return null;
}

function matchesCanonicalPlan(proposal: ActionProposal): boolean {
  const p = proposal.canonicalPlan;
  return Boolean(p && VALID_ACTION_KINDS.has(proposal.actionKind) &&
    proposal.planDigest === p.planDigest && proposal.proposalId === p.planId &&
    proposal.idempotencyKey === p.idempotencyKey && proposal.ownerId === p.ownerId &&
    proposal.sessionGeneration === p.sessionGeneration && proposal.borrowerId === p.borrowerId &&
    proposal.expectedDocVersion === p.expectedDocVersion && proposal.actionKind === p.actionKind &&
    proposal.ledgerMonth === p.ledgerMonth && proposal.paymentDate === p.paymentDate &&
    proposal.asOfDate === p.asOfDate && proposal.amountPaise === p.amountPaise &&
    proposal.amountRupees === p.safeLegacyRupees && proposal.paymentMode === p.paymentMode &&
    proposal.modeExplicitlyConfirmed === p.modeExplicitlyConfirmed && proposal.note === p.note &&
    proposal.promiseDate === p.promiseDate && proposal.expiresAtMs === p.expiresAtMs);
}

export async function confirmAndExecuteAction(
  proposal: ActionProposal,
  options: ConfirmExecutionOptions
): Promise<ActionExecutionResult> {
  const getNow = (): number => (options.nowFn ? options.nowFn() : options.nowMs ?? Date.now());
  const idemStore = options.idempotencyStore ?? globalIdempotencySet;
  const journal = options.journal ?? getDefaultJournal();
  const key = proposal.idempotencyKey;

  // 1. Synchronous pre-flight checks BEFORE any await
  if (options.isDemoSandbox) {
    return failResult(proposal, "failed", "डेमो मोडमध्ये प्रत्यक्ष आर्थिक बदल करता येत नाहीत.", getNow());
  }

  const cancelPre = checkSessionAndCancel(proposal, options);
  if (cancelPre) {
    return failResult(proposal, "cancelled", cancelPre, getNow());
  }

  if (proposal.state === "committed" || idemStore.has(key)) {
    return failResult(
      proposal,
      "committed",
      "ही नोंद यापूर्वीच सुरक्षितपणे जतन झाली आहे (डुप्लिकेट प्रतिबंध सक्रिय).",
      getNow(),
      { replayed: true }
    );
  }

  if (proposal.state !== "previewed" && proposal.state !== "confirmed") {
    return failResult(
      proposal,
      proposal.state,
      "हा प्रिव्ह्यू आता सक्रिय नाही. कृपया नवीन आदेश द्या.",
      getNow(),
      { requiresFreshPreview: true }
    );
  }

  // N20: Verify canonical plan integrity digest
  if (!matchesCanonicalPlan(proposal)) {
    return failResult(
      proposal,
      "failed",
      "प्रिव्ह्यू अखंडता (digest) जुळत नाही. कृपया नवीन प्रिव्ह्यू तयार करा.",
      getNow(),
      { requiresFreshPreview: true }
    );
  }

  // N05: Initial TTL check
  if (getNow() > proposal.expiresAtMs) {
    return failResult(
      proposal,
      "expired",
      "प्रिव्ह्यूची वेळ (२ मिनिटे) संपली आहे. सुरक्षिततेसाठी कृपया पुन्हा आदेश द्या.",
      getNow(),
      { requiresFreshPreview: true }
    );
  }

  // Cross-owner security boundary (initial)
  if (!options.liveOwnerId || options.liveOwnerId !== proposal.ownerId) {
    return failResult(proposal, "failed", "सुरक्षा त्रुटी: खाते मालक ओळख (ownerId) जुळत नाही.", getNow());
  }

  // N03 + N06 (P0): SYNCHRONOUS lock & durable journal reservation BEFORE ANY AWAIT!
  if (inFlightKeys.has(key)) {
    return failResult(
      proposal,
      "executing",
      "ही नोंद आधीच प्रक्रिया सुरू आहे (डबल-टॅप प्रतिबंध).",
      getNow(),
      { replayed: true }
    );
  }
  if (proposal.canonicalPlan) {
    const reserved = journal.reserveSync(proposal.canonicalPlan, getNow());
    if (!reserved.ok) {
      const alreadyDone = reserved.existing?.status === "committed";
      return failResult(
        proposal,
        alreadyDone ? "committed" : "executing",
        alreadyDone
          ? "ही नोंद यापूर्वीच जतन झाली आहे (Durable Journal डुप्लिकेट प्रतिबंध)."
          : "ही नोंद आधीच प्रक्रियेत आहे.",
        getNow(),
        { replayed: true }
      );
    }
  }
  inFlightKeys.add(key);

  const abortAndRelease = (
    state: ActionLifecycleState,
    msg: string,
    extra: { replayed?: boolean; requiresFreshPreview?: boolean } = {}
  ): ActionExecutionResult => {
    const t = getNow();
    inFlightKeys.delete(key);
    journal.releaseFailedReservation(key, msg, t);
    return failResult(proposal, state, msg, t, extra);
  };

  try {
    // Validate initial borrower snapshot
    const initialBorrower = options.liveBorrower;
    if (!initialBorrower || initialBorrower.isDeleted || String(initialBorrower.id || "") !== proposal.borrowerId) {
      return abortAndRelease("failed", "ग्राहक खाते उपलब्ध नाही किंवा हटवलेले आहे.", { requiresFreshPreview: true });
    }
    if (Number(initialBorrower.docVersion || 0) !== proposal.expectedDocVersion) {
      return abortAndRelease(
        "failed",
        "खात्यात नुकताच दुसरा बदल झाला आहे (version conflict). कृपया ताजी माहिती पाहून पुन्हा प्रयत्न करा.",
        { requiresFreshPreview: true }
      );
    }

    // N02 (P0): Closed-month guard — FAIL CLOSED whenever archive reader throws!
    if (proposal.actionKind !== "save_promise" && typeof options.isMonthClosed === "function") {
      let closedBeforePin = true;
      try {
        closedBeforePin = Boolean(await options.isMonthClosed(proposal.ledgerMonth));
      } catch {
        return abortAndRelease(
          "failed",
          `${proposal.ledgerMonthMr} महिन्याच्या बंद स्थितीची खात्री करता आली नाही (archive error). सुरक्षिततेसाठी नोंद थांबवली आहे.`
        );
      }
      if (closedBeforePin) {
        return abortAndRelease(
          "failed",
          `${proposal.ledgerMonthMr} हा महिना अधिकृतपणे बंद (Archived/Closed) आहे. त्यात बदल करता येणार नाही.`
        );
      }
    }

    // N18: Check cancel/session before PIN prompt
    const cancelBeforePin = checkSessionAndCancel(proposal, options);
    if (cancelBeforePin) {
      return abortAndRelease("cancelled", cancelBeforePin);
    }

    if ((proposal.actionKind === "interest_waiver" || isReceiptAdjustment(proposal.actionKind)) &&
        (!options.verifyPin || !options.isMonthClosed)) return abortAndRelease("failed", "सुरक्षा पडताळणी आवश्यक आहे.");
    // Fresh critical-action authentication (PIN / Biometric / Re-auth)
    transitionProposalState(proposal, "confirmed", getNow());
    if (typeof options.verifyPin === "function") {
      let pinOk = false;
      try {
        pinOk = Boolean(await options.verifyPin());
      } catch {
        pinOk = false;
      }
      if (!pinOk) {
        return abortAndRelease("cancelled", "सुरक्षा पडताळणी (PIN/Auth) रद्द किंवा अयशस्वी झाल्यामुळे नोंद थांबवली.");
      }
    }

    // N18 (P0): Re-check cancellation & session generation AFTER async PIN await
    const cancelAfterPin = checkSessionAndCancel(proposal, options);
    if (cancelAfterPin) {
      return abortAndRelease("cancelled", cancelAfterPin);
    }

    // N05 (P0): Re-check approval TTL IMMEDIATELY BEFORE COMMIT (after PIN wait!)
    if (getNow() > proposal.expiresAtMs) {
      return abortAndRelease(
        "expired",
        "पडताळणीदरम्यान प्रिव्ह्यूची वेळ मर्यादा संपली आहे. कृपया नवीन प्रिव्ह्यू तयार करा.",
        { requiresFreshPreview: true }
      );
    }

    // N04 (P0): Re-read live owner, borrower docVersion & month closure AFTER PIN right before commit!
    let commitBorrower: Borrower | null = options.liveBorrower ?? null;
    if (typeof options.getLiveContext === "function") {
      const freshCtx = await options.getLiveContext();
      if (!freshCtx.liveOwnerId || freshCtx.liveOwnerId !== proposal.ownerId) {
        return abortAndRelease("failed", "पडताळणीनंतर खाते मालक बदलला आहे. नोंद थांबवली.");
      }
      commitBorrower = freshCtx.liveBorrower ?? null;
      if (proposal.actionKind !== "save_promise" && freshCtx.isMonthClosed === true) {
        return abortAndRelease("failed", `${proposal.ledgerMonthMr} हा महिना नुकताच बंद झाला आहे. नोंद थांबवली.`);
      }
    }

    if (!commitBorrower || commitBorrower.isDeleted || String(commitBorrower.id || "") !== proposal.borrowerId) {
      return abortAndRelease("failed", "पडताळणीनंतर ग्राहक खाते उपलब्ध नाही.", { requiresFreshPreview: true });
    }
    if (Number(commitBorrower.docVersion || 0) !== proposal.expectedDocVersion) {
      return abortAndRelease(
        "failed",
        "पडताळणीदरम्यान खात्यात दुसरा बदल झाला आहे (stale revision). कृपया नवीन प्रिव्ह्यू घ्या.",
        { requiresFreshPreview: true }
      );
    }

    // N02 (P0): Second fail-closed month check after PIN when getLiveContext is not supplied
    if (
      proposal.actionKind !== "save_promise" &&
      typeof options.getLiveContext !== "function" &&
      typeof options.isMonthClosed === "function"
    ) {
      try {
        const closedAfterPin = Boolean(await options.isMonthClosed(proposal.ledgerMonth));
        if (closedAfterPin) {
          return abortAndRelease("failed", `${proposal.ledgerMonthMr} हा महिना बंद झाला आहे.`);
        }
      } catch {
        return abortAndRelease("failed", "बंद महिन्याची पडताळणी अयशस्वी (fail-closed). नोंद थांबवली.");
      }
    }

    if (!matchesCanonicalPlan(proposal) || checkSessionAndCancel(proposal, options) || getNow() > proposal.expiresAtMs) {
      return abortAndRelease("cancelled", "प्रिव्ह्यू किंवा सत्र बदलले; कृपया नवीन आदेश द्या.", { requiresFreshPreview: true });
    }
    // Execute through verified repo service with full operation ID propagation (N07)
    transitionProposalState(proposal, "executing", getNow());
    journal.updateStatus(key, "executing", { nowMs: getNow() });

    const opTag = `[op:${key}]`;
    if (proposal.actionKind === "collect_payment") {
      if (!options.executor.collectMonthlyPayment || proposal.amountPaise === null || proposal.amountRupees === null) {
        throw new Error("जमा सेवा उपलब्ध नाही.");
      }
      const receipt = await options.executor.collectMonthlyPayment({
        ownerId: proposal.ownerId,
        borrower: commitBorrower,
        ym: proposal.ledgerMonth,
        amountRupees: proposal.amountRupees,
        amountPaise: proposal.amountPaise,
        paymentDate: proposal.paymentDate,
        mode: proposal.paymentMode,
        paymentMode: proposal.paymentMode,
        idempotencyKey: key,
        note: `${proposal.note || `व्याज मित्र AI (${proposal.paymentMode})`} ${opTag}`.trim()
      });
      if (receipt && receipt.status === "queued_offline") {
        journal.updateStatus(key, "queued", { nowMs: getNow() });
        transitionProposalState(proposal, "queued", getNow());
        inFlightKeys.delete(key);
        return { ok: false, state: "queued", messageMr: "जमा ऑफलाइन रांगेत आहे; सर्व्हरवर जतन झालेली नाही.", idempotencyKey: key };
      }
      if (receipt && receipt.status !== "committed" && receipt.status !== "duplicate") {
        journal.updateStatus(key, "unknown", { nowMs: getNow() });
        transitionProposalState(proposal, "unknown", getNow());
        inFlightKeys.delete(key);
        return { ok: false, state: "unknown", messageMr: "जमा स्थिती निश्चित नाही; पुन्हा नोंद करण्यापूर्वी पावती तपासा.", idempotencyKey: key };
      }
    } else if (proposal.actionKind === "interest_waiver") {
      if (!options.executor.waiveInterest || !proposal.amountPaise) throw new Error("माफी सेवा उपलब्ध नाही.");
      await options.executor.waiveInterest({ ownerId: proposal.ownerId, borrowerId: proposal.borrowerId,
        ym: proposal.ledgerMonth, amountPaise: proposal.amountPaise, expectedDocVersion: proposal.expectedDocVersion,
        idempotencyKey: key, note: proposal.note || "व्याज माफी" });
    } else if (isReceiptAdjustment(proposal.actionKind)) {
      const targetTxId = proposal.canonicalPlan?.targetTxId;
      if (!targetTxId || !options.executor.adjustReceipt) throw new Error("पावती दुरुस्ती सेवा उपलब्ध नाही.");
      const verified = planReceiptAdjustment(commitBorrower, proposal.ledgerMonth, proposal.actionKind, proposal.amountPaise, targetTxId);
      if (!verified.ok) throw new Error(verified.errorMr);
      await options.executor.adjustReceipt({
        ownerId: proposal.ownerId, borrower: commitBorrower, ym: proposal.ledgerMonth,
        targetTxId, kind: proposal.actionKind, amountPaise: proposal.amountPaise,
        oldPaise: verified.oldPaise, newPaise: verified.newPaise, idempotencyKey: key,
        note: `${proposal.note} ${opTag}`
      });
    } else if (proposal.actionKind === "add_extra_principal" || proposal.actionKind === "reduce_principal") {
      const principalExecutor = proposal.actionKind === "reduce_principal" ? options.executor.reducePrincipal : options.executor.addExtraPrincipal;
      if (!principalExecutor || proposal.amountPaise === null || proposal.amountRupees === null) {
        throw new Error("वाढीव उधारी सेवा उपलब्ध नाही.");
      }
      await principalExecutor({
        ownerId: proposal.ownerId,
        borrower: commitBorrower,
        amountRupees: proposal.amountRupees,
        amountPaise: proposal.amountPaise,
        effectiveDate: proposal.paymentDate,
        idempotencyKey: key,
        note: `${proposal.note || "व्याज मित्र AI वाढीव उधारी"} ${opTag}`.trim()
      });
    } else if (proposal.actionKind === "full_settlement") {
      if (!options.executor.closeAccount || proposal.amountPaise === null || proposal.amountRupees === null) {
        throw new Error("सेटलमेंट सेवा उपलब्ध नाही.");
      }
      await options.executor.closeAccount({
        ownerId: proposal.ownerId,
        borrower: commitBorrower,
        settlementRupees: proposal.amountRupees,
        settlementAmountRupees: proposal.amountRupees,
        settlementPaise: proposal.amountPaise,
        asOfDate: proposal.asOfDate,
        paymentDate: proposal.paymentDate,
        idempotencyKey: key,
        note: `${proposal.note || "व्याज मित्र AI पूर्ण सेटलमेंट"} ${opTag}`.trim()
      });
    } else if (proposal.actionKind === "save_promise") {
      const saveFn = options.executor.savePromiseNote || options.executor.savePromise;
      if (!saveFn || !proposal.promiseDate) {
        throw new Error("वचन नोंद सेवा उपलब्ध नाही.");
      }
      await saveFn({
        ownerId: proposal.ownerId,
        borrower: commitBorrower,
        expectedDocVersion: proposal.expectedDocVersion,
        promiseDate: proposal.promiseDate,
        amountRupees: proposal.amountRupees,
        idempotencyKey: key,
        note: `${proposal.note || "वचन तारीख"} ${opTag}`.trim()
      });
    }

    const doneMs = getNow();
    idemStore.add(key);
    transitionProposalState(proposal, "committed", doneMs);
    journal.updateStatus(key, "committed", { receiptId: key, nowMs: doneMs });
    inFlightKeys.delete(key);

    return {
      ok: true,
      state: "committed",
      messageMr: `यशस्वी! ${proposal.summaryMr} सुरक्षितपणे जतन झाले.`,
      idempotencyKey: key,
      planDigest: proposal.planDigest
    };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err || "अज्ञात त्रुटी");
    return abortAndRelease("failed", `नोंद जतन करताना अडचण आली: ${errMsg}`);
  }
}