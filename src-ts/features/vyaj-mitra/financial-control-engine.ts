// VYAJ MITRA AI X - Phase 3A: Complete Financial Control, Safe Corrections, What-If Simulator & Annual Closing
// Covers: C01-C26, F06, F11, F12, F14, S16, X05, X07 | Pure BigInt Paise | Never silently overwrites sealed history

import {
  computeBorrowerLedger,
  fmtYmMr,
  formatPaiseInr,
  hasInterestWaiver, getIstCurrentYm,
  getIstTodayIso,
  toPaise
} from "../../core/ledger-v16.js";
import type { Borrower, IsoDate, Ym } from "../../types/domain.js";
import { getCapabilityByCode, type CapabilitySpec } from "./capability-registry.js";
import {
  decimalStringToPaise,
  extractIsolatedAmounts,
  formatPaiseExactString,
  isValidYm,
  parseStrictIsoDate
} from "./money-and-dates.js";

export type AdjustmentKind =
  | "decrease_payment"
  | "increase_payment"
  | "decrease_interest"
  | "increase_interest"
  | "interest_waiver"
  | "closed_month_compensating";

export interface FinancialCorrectionPreview {
  ok: boolean;
  capabilityCode: string;
  capability: CapabilitySpec | null;
  borrowerId: string;
  borrowerName: string;
  originalTxId: string | null;
  affectedMonths: Ym[];
  oldValuePaise: bigint;
  newValuePaise: bigint;
  deltaPaise: bigint;
  principalPaise: bigint;
  beforeMonthRemainingPaise: bigint;
  afterMonthRemainingPaise: bigint;
  beforeTotalOutstandingPaise: bigint;
  afterTotalOutstandingPaise: bigint;
  isCashReceipt: boolean;
  preservesSealedHistory: boolean;
  reason: string;
  summaryMr: string;
  errorMr?: string;
}

export interface MultiAdjustmentResult {
  ok: boolean;
  borrowerId: string;
  borrowerName: string;
  steps: FinancialCorrectionPreview[];
  beforeTotalOutstandingPaise: bigint;
  afterTotalOutstandingPaise: bigint;
  monthAfterMap: Record<Ym, bigint>;
  summaryMr: string;
  errorMr?: string;
}

export interface CrossMonthTransferPreview {
  ok: boolean;
  capabilityCode: "C08";
  borrowerId: string;
  borrowerName: string;
  fromYm: Ym;
  toYm: Ym;
  amountPaise: bigint;
  fromMonthAfterRemainingPaise: bigint;
  toMonthAfterRemainingPaise: bigint;
  netTotalOutstandingChangePaise: bigint;
  summaryMr: string;
  errorMr?: string;
}

export interface ReversalPreview {
  ok: boolean;
  capabilityCode: "C11";
  borrowerId: string;
  borrowerName: string;
  targetTxId: string;
  targetYm: Ym;
  originalDate: IsoDate;
  reversedAmountPaise: bigint;
  preservesOriginalEntry: true;
  reason: string;
  summaryMr: string;
  errorMr?: string;
}

export interface DateModeCorrectionPreview {
  ok: boolean;
  capabilityCode: "C12" | "C13";
  borrowerId: string;
  borrowerName: string;
  targetTxId: string;
  oldPaymentDate: IsoDate;
  newPaymentDate: IsoDate;
  postingDate: IsoDate;
  oldLedgerMonth: Ym;
  newLedgerMonth: Ym;
  oldMode: string;
  newMode: string;
  reason: string;
  summaryMr: string;
  errorMr?: string;
}

export interface PrincipalOrRatePreview {
  ok: boolean;
  capabilityCode: "C14" | "C15" | "C16" | "C17";
  borrowerId: string;
  borrowerName: string;
  effectiveDate: IsoDate;
  oldPrincipalPaise: bigint;
  newPrincipalPaise: bigint;
  oldRatePercent: number;
  newRatePercent: number;
  oldMonthlyInterestPaise: bigint;
  newMonthlyInterestPaise: bigint;
  retroactiveRecalcBlocked: true;
  summaryMr: string;
  errorMr?: string;
}

export interface CashbookVoicePreview {
  ok: boolean;
  capabilityCode: "C20";
  entryType: "in" | "out";
  amountPaise: bigint | null;
  entryDate: IsoDate;
  category: string;
  note: string;
  requiresConfirmation: true;
  summaryMr: string;
  errorMr?: string;
}

export interface WhatIfScenarioInput {
  borrower: Borrower;
  activeYm: Ym;
  extraPaymentPaise?: bigint;
  principalRepaymentPaise?: bigint;
  proposedRatePercent?: number;
  horizonMonths?: number;
}

export interface WhatIfScenarioResult {
  borrowerId: string;
  borrowerName: string;
  assumptionsMr: string[];
  baselinePrincipalPaise: bigint;
  simulatedPrincipalPaise: bigint;
  baselineMonthlyInterestPaise: bigint;
  simulatedMonthlyInterestPaise: bigint;
  monthlyInterestSavedPaise: bigint;
  horizonInterestSavedPaise: bigint;
  baselineTotalPayablePaise: bigint;
  simulatedTotalPayablePaise: bigint;
  summaryMr: string;
}

export interface AnnualStatementResult {
  fiscalLabel: string;
  startYm: Ym;
  endYm: Ym;
  borrowerId: string;
  borrowerName: string;
  openingPrincipalPaise: bigint;
  closingPrincipalPaise: bigint;
  totalInterestCollectedPaise: bigint;
  totalOutstandingPaise: bigint;
  transactionsCount: number;
  csvContent: string;
  jsonContent: string;
  summaryMr: string;
}

export interface AppNavigationResolution {
  ok: boolean;
  capabilityCode: "C26";
  screenId: string | null;
  labelMr: string;
  isRestricted: boolean;
  messageMr: string;
}

function failCorrection(code: string, borrower: Borrower, errorMr: string): FinancialCorrectionPreview {
  return {
    ok: false,
    capabilityCode: code,
    capability: getCapabilityByCode(code),
    borrowerId: String(borrower?.id || ""),
    borrowerName: String(borrower?.name || "ग्राहक"),
    originalTxId: null,
    affectedMonths: [],
    oldValuePaise: 0n,
    newValuePaise: 0n,
    deltaPaise: 0n,
    principalPaise: 0n,
    beforeMonthRemainingPaise: 0n,
    afterMonthRemainingPaise: 0n,
    beforeTotalOutstandingPaise: 0n,
    afterTotalOutstandingPaise: 0n,
    isCashReceipt: false,
    preservesSealedHistory: true,
    reason: "",
    summaryMr: errorMr,
    errorMr
  };
}

function codeForAdjustment(kind: AdjustmentKind): string {
  switch (kind) {
    case "decrease_payment": return "C02";
    case "increase_payment": return "C03";
    case "decrease_interest": return "C05";
    case "increase_interest": return "C06";
    case "interest_waiver": return "C07";
    case "closed_month_compensating": return "C18";
  }
}

// Neutralizes spreadsheet formula injection (=, +, -, @, tab, cr) in CSV exports (S16)
export function neutralizeCsvCell(raw: unknown): string {
  const s = String(raw ?? "");
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return `"${safe.replace(/"/g, '""')}"`;
}

// C02, C03, C04, C05, C06, C07, C18: Preview single authorized financial adjustment
export function buildPaymentAdjustmentPreview(args: {
  borrower: Borrower;
  kind: AdjustmentKind;
  targetYm: Ym;
  activeYm?: Ym;
  amountPaise: bigint;
  reason: string;
  originalTxId?: string | null;
  isTargetMonthClosed?: boolean;
  hideAmounts?: boolean;
}): FinancialCorrectionPreview {
  const code = codeForAdjustment(args.kind);
  const b = args.borrower;
  const activeYm = args.activeYm || getIstCurrentYm();
  const reason = String(args.reason || "").trim();

  if (!b || b.isDeleted) return failCorrection(code, b, "ग्राहक खाते उपलब्ध नाही.");
  if (!isValidYm(args.targetYm)) return failCorrection(code, b, `अवैध महिना: ${args.targetYm}`);
  if (args.amountPaise <= 0n) return failCorrection(code, b, "सुधारणा रक्कम शून्यापेक्षा जास्त असावी.");
  if (!reason) return failCorrection(code, b, "आर्थिक सुधारणेसाठी स्पष्ट कारण (reason) आवश्यक आहे.");

  const targetLedger = computeBorrowerLedger(b, args.targetYm);
  const activeLedger = activeYm === args.targetYm ? targetLedger : computeBorrowerLedger(b, activeYm);

  // C18: Closed period cannot be edited directly; must use authorized compensating entry
  if ((args.isTargetMonthClosed || (targetLedger.isLocked && !hasInterestWaiver(b, args.targetYm))) && args.kind !== "closed_month_compensating") {
    return failCorrection(
      code,
      b,
      `${fmtYmMr(args.targetYm)} हा महिना बंद (Closed/Locked) आहे. मूळ नोंद न बदलता अधिकृत समायोजन नोंद (C18) आवश्यक आहे.`
    );
  }

  const beforeRem = targetLedger.remainingThisMonthPaise;
  const beforeTotal = activeLedger.totalPayablePaise;
  let oldVal = targetLedger.paidThisMonthPaise;
  let newVal = oldVal;
  let afterRem = beforeRem;
  let delta = 0n;
  let isCashReceipt = false;

  if (args.kind === "decrease_payment") {
    if (args.amountPaise > targetLedger.paidThisMonthPaise) {
      return failCorrection(code, b, "कमी करायची रक्कम नोंदवलेल्या जमा रकमेपेक्षा जास्त आहे.");
    }
    oldVal = targetLedger.paidThisMonthPaise;
    newVal = oldVal - args.amountPaise;
    delta = -args.amountPaise;
    afterRem = beforeRem + args.amountPaise;
  } else if (args.kind === "increase_payment") {
    oldVal = targetLedger.paidThisMonthPaise;
    newVal = oldVal + args.amountPaise;
    delta = args.amountPaise;
    afterRem = beforeRem >= args.amountPaise ? beforeRem - args.amountPaise : 0n;
    isCashReceipt = true;
  } else if (args.kind === "interest_waiver" || args.kind === "decrease_interest") {
    if (args.amountPaise > beforeRem) {
      return failCorrection(code, b, "माफी/कपात रक्कम या महिन्याच्या बाकी व्याजापेक्षा जास्त आहे.");
    }
    oldVal = beforeRem;
    newVal = beforeRem - args.amountPaise;
    delta = -args.amountPaise;
    afterRem = newVal;
    isCashReceipt = false; // C07: Waiver is strictly distinct from cash collection
  } else if (args.kind === "increase_interest") {
    oldVal = beforeRem;
    newVal = beforeRem + args.amountPaise;
    delta = args.amountPaise;
    afterRem = newVal;
  } else if (args.kind === "closed_month_compensating") {
    oldVal = beforeRem;
    newVal = beforeRem >= args.amountPaise ? beforeRem - args.amountPaise : 0n;
    delta = -(beforeRem - newVal);
    afterRem = newVal;
  }

  const remDiff = afterRem - beforeRem;
  const afterTotal = beforeTotal + remDiff >= 0n ? beforeTotal + remDiff : 0n;
  const hide = Boolean(args.hideAmounts);
  const fmt = (p: bigint): string => formatPaiseInr(p, false, hide);
  const waiverTag = args.kind === "interest_waiver" ? " [व्याज माफी — रोख वसुली नव्हे]" : "";
  const compTag = args.kind === "closed_month_compensating" ? " [बंद महिना समायोजन — मूळ इतिहास अबाधित]" : "";

  const summaryMr =
    `${String(b.name || "ग्राहक")} — ${fmtYmMr(args.targetYm)} सुधारणा (${code})${waiverTag}${compTag}: ` +
    `जुन्या मूल्यावरून ${fmt(oldVal)} → नवीन ${fmt(newVal)} | ` +
    `महिन्याची बाकी: ${fmt(beforeRem)} → ${fmt(afterRem)} | ` +
    `एकूण बाकी: ${fmt(beforeTotal)} → ${fmt(afterTotal)} | कारण: ${reason}`;

  return {
    ok: true,
    capabilityCode: code,
    capability: getCapabilityByCode(code),
    borrowerId: String(b.id || ""),
    borrowerName: String(b.name || "ग्राहक"),
    originalTxId: args.originalTxId ?? null,
    affectedMonths: [args.targetYm],
    oldValuePaise: oldVal,
    newValuePaise: newVal,
    deltaPaise: delta,
    principalPaise: activeLedger.principalPaise,
    beforeMonthRemainingPaise: beforeRem,
    afterMonthRemainingPaise: afterRem,
    beforeTotalOutstandingPaise: beforeTotal,
    afterTotalOutstandingPaise: afterTotal,
    isCashReceipt,
    preservesSealedHistory: true,
    reason,
    summaryMr
  };
}

// A receipt adjustment is a correction of one original receipt, not a new loan,
// not a waiver, and not a direct rewrite of historical monthly totals.
export type ReceiptAdjustmentKind = "decrease_payment" | "increase_payment" | "payment_reversal";
export function isReceiptAdjustment(kind: string): kind is ReceiptAdjustmentKind {
  return kind === "decrease_payment" || kind === "increase_payment" || kind === "payment_reversal";
}

export function planReceiptAdjustment(borrower: Borrower, ym: Ym, kind: ReceiptAdjustmentKind,
  amountPaise: bigint | null, targetTxId?: string | null) {
  const fail = (errorMr: string) => ({ ok: false as const, errorMr });
  if (!isValidYm(ym) || borrower.isDeleted || borrower.accountStatus === "closed") return fail("खाते किंवा महिना उपलब्ध नाही.");
  const rows = Array.isArray(borrower.paymentHistory) ? borrower.paymentHistory : [];
  // Never infer a transaction from total paid, never select across multiple receipts.
  const matches = rows.filter(p => p && p.ym === ym && !p.isReversed &&
    p.type !== "PAYMENT_REVERSAL" && toPaise(p.amount) > 0n &&
    (!targetTxId || (p.txId || p.id) === targetTxId));
  if (matches.length !== 1) return fail("या महिन्यात एकच सुरक्षित मूळ पावती निश्चित झाली नाही. पावती पुस्तकातून नेमकी पावती निवडा.");
  const original = matches[0];
  if ((original.type !== "PARTIAL_INTEREST" && original.type !== "FULL_INTEREST") ||
      !["Cash", "UPI", "Bank"].includes(String(original.mode)) || !(original.txId || original.id)) {
    return fail("ही पावती सामान्य व्याज जमा नाही. पावती पुस्तकातून तपासा.");
  }
  const id = String(original.txId || original.id);
  // Duplicate identifiers or existing complex corrections need the manual receipt workflow.
  if (rows.filter(p => p && (p.txId || p.id) === id).length !== 1) return fail("डुप्लिकेट पावती ओळख; पावती पुस्तक तपासा.");
  const changes = Array.isArray(borrower.receiptCorrections) ? borrower.receiptCorrections : [];
  if (changes.some(c => c?.originalId === id)) return fail("या पावतीची आधी दुरुस्ती झाली आहे. पावती पुस्तकातून पुढील दुरुस्ती करा.");
  const paid = toPaise(original.amount);
  const rawOriginal = original as typeof original & { originalAmount?: unknown; adjustmentOf?: unknown };
  if (rawOriginal.adjustmentOf || (rawOriginal.originalAmount !== undefined && toPaise(rawOriginal.originalAmount) !== paid)) return fail("मूळ पावतीचे वाटप वेगळे आहे. पावती पुस्तक तपासा.");
  if (paid <= 0n) return fail("मूळ पावतीची रक्कम वैध नाही.");
  if (kind !== "payment_reversal" && (amountPaise === null || amountPaise <= 0n)) return fail("दुरुस्तीची रक्कम स्पष्ट करा.");
  const delta = kind === "payment_reversal" ? -paid :
    kind === "decrease_payment" ? -amountPaise! : amountPaise!;
  const next = paid + delta;
  if (next < 0n) return fail("कपात मूळ पावतीपेक्षा जास्त आहे.");
  const ledger = computeBorrowerLedger(borrower, ym);
  // Additional money must not spill into other months/wallet without an explicit plan.
  if (delta > 0n && (ledger.pastDuePaise > 0n || delta > ledger.remainingThisMonthPaise)) {
    return fail("वाढीव रकमेमुळे इतर बाकी किंवा वॉलेट बदलू शकतात. पावती पुस्तकातून वाटप तपासा.");
  }
  return { ok: true as const, targetTxId: id, oldPaise: paid, newPaise: next, deltaPaise: delta,
    mode: String(original.mode), ym };
}

// Combined multi-month adjustment preview (reproduces Master PDF Page 12 synthetic scenario cleanly)
export function previewCombinedAdjustments(
  borrower: Borrower,
  activeYm: Ym,
  operations: Array<{ kind: AdjustmentKind; targetYm: Ym; amountPaise: bigint; reason: string }>,
  hideAmounts = false
): MultiAdjustmentResult {
  const bId = String(borrower.id || "");
  const bName = String(borrower.name || "ग्राहक");
  const baseActive = computeBorrowerLedger(borrower, activeYm);
  const beforeTotal = baseActive.totalPayablePaise;

  const steps: FinancialCorrectionPreview[] = [];
  const monthAfterMap: Record<Ym, bigint> = {};
  let netDeltaOutstanding = 0n;

  for (const op of operations) {
    const step = buildPaymentAdjustmentPreview({
      borrower,
      kind: op.kind,
      targetYm: op.targetYm,
      activeYm,
      amountPaise: op.amountPaise,
      reason: op.reason,
      hideAmounts
    });
    if (!step.ok) {
      return {
        ok: false,
        borrowerId: bId,
        borrowerName: bName,
        steps,
        beforeTotalOutstandingPaise: beforeTotal,
        afterTotalOutstandingPaise: beforeTotal,
        monthAfterMap,
        summaryMr: step.errorMr || "संयुक्त सुधारणा अवैध आहे.",
        errorMr: step.errorMr
      };
    }
    steps.push(step);
    monthAfterMap[op.targetYm] = step.afterMonthRemainingPaise;
    netDeltaOutstanding += step.afterMonthRemainingPaise - step.beforeMonthRemainingPaise;
  }

  const afterTotal = beforeTotal + netDeltaOutstanding >= 0n ? beforeTotal + netDeltaOutstanding : 0n;
  const fmt = (p: bigint): string => formatPaiseInr(p, false, hideAmounts);
  const summaryMr =
    `${bName} संयुक्त सुधारणा (${steps.length} कृती): एकूण बाकी ${fmt(beforeTotal)} → ${fmt(afterTotal)}.`;

  return {
    ok: true,
    borrowerId: bId,
    borrowerName: bName,
    steps,
    beforeTotalOutstandingPaise: beforeTotal,
    afterTotalOutstandingPaise: afterTotal,
    monthAfterMap,
    summaryMr
  };
}

// C08: Atomic cross-month payment transfer preview (zero double counting)
export function buildCrossMonthTransferPreview(args: {
  borrower: Borrower;
  fromYm: Ym;
  toYm: Ym;
  amountPaise: bigint;
  hideAmounts?: boolean;
}): CrossMonthTransferPreview {
  const b = args.borrower;
  const bId = String(b?.id || "");
  const bName = String(b?.name || "ग्राहक");
  const fail = (errorMr: string): CrossMonthTransferPreview => ({
    ok: false,
    capabilityCode: "C08",
    borrowerId: bId,
    borrowerName: bName,
    fromYm: args.fromYm,
    toYm: args.toYm,
    amountPaise: args.amountPaise,
    fromMonthAfterRemainingPaise: 0n,
    toMonthAfterRemainingPaise: 0n,
    netTotalOutstandingChangePaise: 0n,
    summaryMr: errorMr,
    errorMr
  });

  if (!isValidYm(args.fromYm) || !isValidYm(args.toYm) || args.fromYm === args.toYm) {
    return fail("हस्तांतरणासाठी दोन वेगळे वैध महिने आवश्यक आहेत.");
  }
  if (args.amountPaise <= 0n) return fail("हस्तांतरण रक्कम शून्यापेक्षा जास्त असावी.");

  const fromL = computeBorrowerLedger(b, args.fromYm);
  const toL = computeBorrowerLedger(b, args.toYm);
  if (fromL.isLocked || toL.isLocked) {
    return fail("बंद/लॉक महिन्यात थेट हस्तांतरण करता येत नाही.");
  }
  if (args.amountPaise > fromL.paidThisMonthPaise) {
    return fail(`${fmtYmMr(args.fromYm)} मध्ये इतकी जमा रक्कम उपलब्ध नाही.`);
  }
  if (args.amountPaise > toL.remainingThisMonthPaise) {
    return fail(`${fmtYmMr(args.toYm)} चे बाकी व्याज हस्तांतरण रकमेपेक्षा कमी आहे.`);
  }

  const fromAfter = fromL.remainingThisMonthPaise + args.amountPaise;
  const toAfter = toL.remainingThisMonthPaise - args.amountPaise;
  const fmt = (p: bigint): string => formatPaiseInr(p, false, Boolean(args.hideAmounts));

  return {
    ok: true,
    capabilityCode: "C08",
    borrowerId: bId,
    borrowerName: bName,
    fromYm: args.fromYm,
    toYm: args.toYm,
    amountPaise: args.amountPaise,
    fromMonthAfterRemainingPaise: fromAfter,
    toMonthAfterRemainingPaise: toAfter,
    netTotalOutstandingChangePaise: 0n,
    summaryMr:
      `${bName} हस्तांतरण प्रिव्ह्यू: ${fmtYmMr(args.fromYm)} मधून ${fmt(args.amountPaise)} → ${fmtYmMr(args.toYm)} मध्ये ` +
      `(${fmtYmMr(args.fromYm)} बाकी ${fmt(fromAfter)}, ${fmtYmMr(args.toYm)} बाकी ${fmt(toAfter)}, एकूण बाकी अपरिवर्तित).`
  };
}

// C11 + F14 + X05: Safe 1-Tap Undo / Payment Reversal Preview by original txId (or latest non-reversed tx)
export function buildPaymentReversalPreview(args: {
  borrower: Borrower;
  targetTxId?: string;
  reason: string;
  hideAmounts?: boolean;
}): ReversalPreview {
  const b = args.borrower;
  const bId = String(b?.id || "");
  const bName = String(b?.name || "ग्राहक");
  const activeHistory = (b.paymentHistory || []).filter((p) => !p.isReversed);
  const target = args.targetTxId
    ? activeHistory.find((p) => String(p.txId || p.id || "") === args.targetTxId)
    : activeHistory[activeHistory.length - 1];

  if (!target) {
    return {
      ok: false,
      capabilityCode: "C11",
      borrowerId: bId,
      borrowerName: bName,
      targetTxId: args.targetTxId || "",
      targetYm: getIstCurrentYm(),
      originalDate: getIstTodayIso(),
      reversedAmountPaise: 0n,
      preservesOriginalEntry: true,
      reason: args.reason,
      summaryMr: "रिव्हर्स करण्यासाठी वैध सक्रिय व्यवहार सापडला नाही.",
      errorMr: "रिव्हर्स करण्यासाठी वैध सक्रिय व्यवहार सापडला नाही."
    };
  }

  const exactAmt = decimalStringToPaise(String(target.amount ?? "0"));
  const amtPaise = exactAmt.ok && exactAmt.paise ? exactAmt.paise : 0n;
  const txId = String(target.txId || target.id || "");
  const ym = String(target.ym || getIstCurrentYm());
  const date = String(target.date || getIstTodayIso()).slice(0, 10);
  const reason = String(args.reason || "वापरकर्ता रिव्हर्सल विनंती").trim();
  const fmt = (p: bigint): string => formatPaiseInr(p, false, Boolean(args.hideAmounts));

  return {
    ok: amtPaise > 0n,
    capabilityCode: "C11",
    borrowerId: bId,
    borrowerName: bName,
    targetTxId: txId,
    targetYm: ym,
    originalDate: date,
    reversedAmountPaise: amtPaise,
    preservesOriginalEntry: true,
    reason,
    summaryMr:
      `रिव्हर्सल प्रिव्ह्यू (${bName}): व्यवहार [${txId}] (${fmtYmMr(ym)}, ${date}, ${fmt(amtPaise)}) रिव्हर्स होईल — मूळ इतिहास कायम राहील. कारण: ${reason}.`
  };
}

// C12 + C13: Payment Date or Payment Mode Correction Preview with audit trail
export function buildDateOrModeCorrectionPreview(args: {
  borrower: Borrower;
  targetTxId: string;
  newPaymentDate?: IsoDate;
  newLedgerMonth?: Ym;
  newMode?: "Cash" | "UPI" | "Bank";
  postingDate?: IsoDate;
  reason: string;
}): DateModeCorrectionPreview {
  const b = args.borrower;
  const bId = String(b?.id || "");
  const bName = String(b?.name || "ग्राहक");
  const postingDate = args.postingDate || getIstTodayIso();
  const tx = (b.paymentHistory || []).find(
    (p) => !p.isReversed && String(p.txId || p.id || "") === args.targetTxId
  );

  const code: "C12" | "C13" = args.newMode && !args.newPaymentDate && !args.newLedgerMonth ? "C13" : "C12";
  if (!tx) {
    return {
      ok: false,
      capabilityCode: code,
      borrowerId: bId,
      borrowerName: bName,
      targetTxId: args.targetTxId,
      oldPaymentDate: postingDate,
      newPaymentDate: postingDate,
      postingDate,
      oldLedgerMonth: getIstCurrentYm(),
      newLedgerMonth: getIstCurrentYm(),
      oldMode: "Cash",
      newMode: "Cash",
      reason: args.reason,
      summaryMr: `व्यवहार ID [${args.targetTxId}] सापडला नाही.`,
      errorMr: `व्यवहार ID [${args.targetTxId}] सापडला नाही.`
    };
  }

  const oldDate = String(tx.date || postingDate).slice(0, 10);
  const newDate = args.newPaymentDate || oldDate;
  const oldYm = String(tx.ym || getIstCurrentYm());
  const newYm = args.newLedgerMonth || oldYm;
  const oldMode = String(tx.mode || "Cash");
  const newMode = args.newMode || oldMode;

  if (!parseStrictIsoDate(newDate).ok || !isValidYm(newYm)) {
    return {
      ok: false,
      capabilityCode: code,
      borrowerId: bId,
      borrowerName: bName,
      targetTxId: args.targetTxId,
      oldPaymentDate: oldDate,
      newPaymentDate: newDate,
      postingDate,
      oldLedgerMonth: oldYm,
      newLedgerMonth: newYm,
      oldMode,
      newMode,
      reason: args.reason,
      summaryMr: "नवीन तारीख किंवा हिशोब महिना अवैध आहे.",
      errorMr: "नवीन तारीख किंवा हिशोब महिना अवैध आहे."
    };
  }

  return {
    ok: true,
    capabilityCode: code,
    borrowerId: bId,
    borrowerName: bName,
    targetTxId: args.targetTxId,
    oldPaymentDate: oldDate,
    newPaymentDate: newDate,
    postingDate,
    oldLedgerMonth: oldYm,
    newLedgerMonth: newYm,
    oldMode,
    newMode,
    reason: args.reason,
    summaryMr:
      `${bName} [${args.targetTxId}] सुधारणा (${code}): तारीख ${oldDate} → ${newDate} (पोस्टिंग: ${postingDate}), ` +
      `महिना ${fmtYmMr(oldYm)} → ${fmtYmMr(newYm)}, माध्यम ${oldMode} → ${newMode}. कारण: ${args.reason}`
  };
}

// C14, C15, C16, C17: Principal decrease/increase, effective-dated rate change, or settlement preview
export function buildPrincipalOrRatePreview(args: {
  borrower: Borrower;
  capabilityCode: "C14" | "C15" | "C16" | "C17";
  effectiveDate: IsoDate;
  amountPaise?: bigint;
  newRatePercent?: number;
  activeYm?: Ym;
  hideAmounts?: boolean;
}): PrincipalOrRatePreview {
  const b = args.borrower;
  const activeYm = args.activeYm || getIstCurrentYm();
  const ledger = computeBorrowerLedger(b, activeYm);
  const oldP = ledger.principalPaise;
  const oldRate = Number(b.rate || 0);
  const oldInt = ledger.monthlyInterestPaise;

  const fail = (errorMr: string): PrincipalOrRatePreview => ({
    ok: false,
    capabilityCode: args.capabilityCode,
    borrowerId: String(b.id || ""),
    borrowerName: String(b.name || "ग्राहक"),
    effectiveDate: args.effectiveDate,
    oldPrincipalPaise: oldP,
    newPrincipalPaise: oldP,
    oldRatePercent: oldRate,
    newRatePercent: oldRate,
    oldMonthlyInterestPaise: oldInt,
    newMonthlyInterestPaise: oldInt,
    retroactiveRecalcBlocked: true,
    summaryMr: errorMr,
    errorMr
  });

  if (!parseStrictIsoDate(args.effectiveDate).ok) return fail("प्रभावी तारीख अवैध आहे.");

  let newP = oldP;
  let newRate = oldRate;
  if (args.capabilityCode === "C14") {
    const amt = args.amountPaise ?? 0n;
    if (amt <= 0n || amt > oldP) return fail("मुद्दल परतफेड रक्कम सध्याच्या मुद्दलापेक्षा जास्त किंवा अवैध आहे.");
    newP = oldP - amt;
  } else if (args.capabilityCode === "C15") {
    const amt = args.amountPaise ?? 0n;
    if (amt <= 0n) return fail("वाढीव मुद्दल शून्यापेक्षा जास्त असावी.");
    newP = oldP + amt;
  } else if (args.capabilityCode === "C16") {
    if (args.newRatePercent === undefined || !Number.isFinite(args.newRatePercent) || args.newRatePercent < 0 || args.newRatePercent > 100) {
      return fail("नवीन व्याजदर ०% ते १००% दरम्यान वैध असावा.");
    }
    newRate = args.newRatePercent;
  } else if (args.capabilityCode === "C17") {
    newP = 0n;
  }

  // Exact BigInt monthly interest preview using scaled rate (basis points * 100)
  const scaledRate = BigInt(Math.round(newRate * 100));
  const newInt = (newP * scaledRate + 5000n) / 10000n;
  const fmt = (p: bigint): string => formatPaiseInr(p, false, Boolean(args.hideAmounts));

  return {
    ok: true,
    capabilityCode: args.capabilityCode,
    borrowerId: String(b.id || ""),
    borrowerName: String(b.name || "ग्राहक"),
    effectiveDate: args.effectiveDate,
    oldPrincipalPaise: oldP,
    newPrincipalPaise: newP,
    oldRatePercent: oldRate,
    newRatePercent: newRate,
    oldMonthlyInterestPaise: oldInt,
    newMonthlyInterestPaise: newInt,
    retroactiveRecalcBlocked: true,
    summaryMr:
      `${String(b.name || "ग्राहक")} (${args.capabilityCode}, प्रभावी तारीख ${args.effectiveDate}): ` +
      `मुद्दल ${fmt(oldP)} → ${fmt(newP)} | दर ${oldRate}% → ${newRate}% | ` +
      `अंदाजित मासिक व्याज ${fmt(oldInt)} → ${fmt(newInt)} (मागील बंद महिने बदलणार नाहीत).`
  };
}

// C20 + X07: Voice-to-Cashbook / Divas-Nodi daily expense & income preview
export function buildCashbookVoicePreview(
  rawText: string,
  todayIso: IsoDate = getIstTodayIso(),
  hideAmounts = false
): CashbookVoicePreview {
  const iso = extractIsolatedAmounts(rawText);
  if (!iso.ok || !iso.amount) {
    return {
      ok: false,
      capabilityCode: "C20",
      entryType: "out",
      amountPaise: null,
      entryDate: todayIso,
      category: "इतर",
      note: rawText.trim(),
      requiresConfirmation: true,
      summaryMr: iso.errorMr || "कॅशबुक नोंदीसाठी स्पष्ट रक्कम सांगा (उदा. 'आज ३०० पेट्रोल खर्च लिहून ठेव').",
      errorMr: iso.errorMr || "कॅशबुक रक्कम गहाळ आहे."
    };
  }

  const isIncome = /(?:मिळाले|आवक|जमा|income|received|inflow)/i.test(rawText) &&
    !/(?:खर्च|kharch|expense|petrol|पेट्रोल|भाडे|rent|बिल|bill|पगार|salary|दिला|paid)/i.test(rawText);
  const entryType: "in" | "out" = isIncome ? "in" : "out";
  const category = /(?:पेट्रोल|petrol|diesel|प्रवास|travel)/i.test(rawText)
    ? "प्रवास / पेट्रोल"
    : /(?:भाडे|rent|लाईट|bill|बिल)/i.test(rawText)
      ? "ऑफिस / बिल"
      : /(?:पगार|salary|staff)/i.test(rawText)
        ? "पगार"
        : isIncome
          ? "आवक"
          : "दैनंदिन खर्च";

  const amtFmt = formatPaiseInr(iso.amount.paise, false, hideAmounts);
  return {
    ok: true,
    capabilityCode: "C20",
    entryType,
    amountPaise: iso.amount.paise,
    entryDate: todayIso,
    category,
    note: rawText.trim(),
    requiresConfirmation: true,
    summaryMr:
      `कॅशबुक प्रिव्ह्यू (${entryType === "out" ? "खर्च / Out" : "आवक / In"}): ${amtFmt} | वर्ग: ${category} | तारीख: ${todayIso}.`
  };
}

// F11: Read-only What-If Simulator with explicit assumptions
export function runWhatIfSimulator(input: WhatIfScenarioInput, hideAmounts = false): WhatIfScenarioResult {
  const b = input.borrower;
  const base = computeBorrowerLedger(b, input.activeYm);
  const horizon = Math.max(1, Math.min(36, input.horizonMonths ?? 6));
  const oldRate = Number(b.rate || 0);
  const newRate = input.proposedRatePercent ?? oldRate;

  const principalCut = input.principalRepaymentPaise ?? 0n;
  const simPrincipal = base.principalPaise > principalCut ? base.principalPaise - principalCut : 0n;
  const scaledRate = BigInt(Math.round(newRate * 100));
  const simMonthlyInt = (simPrincipal * scaledRate + 5000n) / 10000n;
  const extraPay = input.extraPaymentPaise ?? 0n;
  const simTotalPayable = base.totalPayablePaise > extraPay ? base.totalPayablePaise - extraPay : 0n;
  const monthlySaved = base.monthlyInterestPaise > simMonthlyInt ? base.monthlyInterestPaise - simMonthlyInt : 0n;
  const horizonSaved = monthlySaved * BigInt(horizon);

  const fmt = (p: bigint): string => formatPaiseInr(p, false, hideAmounts);
  const assumptionsMr = [
    "हे फक्त Read-Only अंदाज सिम्युलेशन आहे; खात्यात कोणताही बदल केलेला नाही.",
    `व्याजदर गृहीतक: ${newRate}% मासिक (सध्याचा दर ${oldRate}%), कालावधी: ${horizon} महिने.`
  ];

  return {
    borrowerId: String(b.id || ""),
    borrowerName: String(b.name || "ग्राहक"),
    assumptionsMr,
    baselinePrincipalPaise: base.principalPaise,
    simulatedPrincipalPaise: simPrincipal,
    baselineMonthlyInterestPaise: base.monthlyInterestPaise,
    simulatedMonthlyInterestPaise: simMonthlyInt,
    monthlyInterestSavedPaise: monthlySaved,
    horizonInterestSavedPaise: horizonSaved,
    baselineTotalPayablePaise: base.totalPayablePaise,
    simulatedTotalPayablePaise: simTotalPayable,
    summaryMr:
      `What-If सिम्युलेशन (${String(b.name || "ग्राहक")}): मुद्दल ${fmt(base.principalPaise)} → ${fmt(simPrincipal)}, ` +
      `मासिक व्याज ${fmt(base.monthlyInterestPaise)} → ${fmt(simMonthlyInt)} ` +
      `(${horizon} महिन्यांत अंदाजित बचत: ${fmt(horizonSaved)}).`
  };
}

// C22 + C23 + F06 + S16: Annual Closing Preview, Yearly Borrower Statement & Formula-Safe CSV/JSON Export
export function buildAnnualClosingAndStatement(
  borrower: Borrower,
  financialYearStartYear: number,
  activeYm: Ym = getIstCurrentYm(),
  hideAmounts = false
): AnnualStatementResult {
  const startYm: Ym = `${financialYearStartYear}-04`;
  const endYm: Ym = `${financialYearStartYear + 1}-03`;
  const fiscalLabel = `FY ${financialYearStartYear}-${String((financialYearStartYear + 1) % 100).padStart(2, "0")}`;

  const closingLedger = computeBorrowerLedger(borrower, activeYm);
  const openingPaise = decimalStringToPaise(String(borrower.principal ?? "0")).paise ?? closingLedger.principalPaise;

  const fyTx = (borrower.paymentHistory || []).filter((p) => {
    if (p.isReversed) return false;
    const ym = String(p.ym || "");
    return ym >= startYm && ym <= endYm;
  });

  let collectedPaise = 0n;
  const csvRows: string[] = [
    ["TxID", "LedgerMonth", "PaymentDate", "AmountINR", "Mode", "BorrowerName"].map(neutralizeCsvCell).join(",")
  ];

  for (const p of fyTx) {
    const exact = decimalStringToPaise(String(p.amount ?? "0"));
    const pPaise = exact.ok && exact.paise ? exact.paise : 0n;
    collectedPaise += pPaise;
    csvRows.push(
      [
        String(p.txId || p.id || ""),
        String(p.ym || ""),
        String(p.date || "").slice(0, 10),
        formatPaiseExactString(pPaise),
        String(p.mode || "Cash"),
        String(borrower.name || "")
      ]
        .map(neutralizeCsvCell)
        .join(",")
    );
  }

  const jsonPayload = {
    fiscalLabel,
    startYm,
    endYm,
    borrowerId: String(borrower.id || ""),
    borrowerName: String(borrower.name || ""),
    openingPrincipalINR: formatPaiseExactString(openingPaise),
    closingPrincipalINR: formatPaiseExactString(closingLedger.principalPaise),
    totalInterestCollectedINR: formatPaiseExactString(collectedPaise),
    totalOutstandingINR: formatPaiseExactString(closingLedger.totalPayablePaise),
    transactionsCount: fyTx.length
  };

  const fmt = (p: bigint): string => formatPaiseInr(p, false, hideAmounts);
  return {
    fiscalLabel,
    startYm,
    endYm,
    borrowerId: String(borrower.id || ""),
    borrowerName: String(borrower.name || "ग्राहक"),
    openingPrincipalPaise: openingPaise,
    closingPrincipalPaise: closingLedger.principalPaise,
    totalInterestCollectedPaise: collectedPaise,
    totalOutstandingPaise: closingLedger.totalPayablePaise,
    transactionsCount: fyTx.length,
    csvContent: csvRows.join("\n"),
    jsonContent: JSON.stringify(jsonPayload, null, 2),
    summaryMr:
      `वार्षिक विवरण (${fiscalLabel} — ${String(borrower.name || "ग्राहक")}): ` +
      `एकूण जमा ${fmt(collectedPaise)} (${fyTx.length} व्यवहार), चालू मुद्दल ${fmt(closingLedger.principalPaise)}, ` +
      `उरलेले व्याज ${fmt(closingLedger.totalPayablePaise)}.`
  };
}

// C26: Full App Screen Discovery & Navigation Router (explicitly reports unsupported/restricted screens)
const APP_SCREENS: ReadonlyArray<{ id: string; labelMr: string; pattern: RegExp; restricted?: boolean }> = [
  { id: "dashboard", labelMr: "मुख्य डॅशबोर्ड", pattern: /(?:डॅशबोर्ड|dashboard|home|मुख्य)/i },
  { id: "borrowers", labelMr: "ग्राहक व खातेवही", pattern: /(?:ग्राहक|खातेवही|borrowers?|customers?|khate)/i },
  { id: "udhaari", labelMr: "उधारी खाते", pattern: /(?:उधारी|udha?ri)/i },
  { id: "cashbook", labelMr: "कॅशबुक / दिवस-नोंदी", pattern: /(?:कॅशबुक|रोझनामा|दिवस|नोंदी|cashbook|divas|nodi)/i },
  { id: "reports", labelMr: "PDF व Excel अहवाल", pattern: /(?:अहवाल|रिपोर्ट|pdf|excel|xlsx|reports?)/i },
  { id: "month_activity", labelMr: "महिना क्लोजिंग व इतिहास", pattern: /(?:क्लोजिंग|महिना\s*बंद|month\s*close|archive|history)/i },
  { id: "backup", labelMr: "बॅकअप व रिस्टोअर सेंटर", pattern: /(?:बॅकअप|रिस्टोअर|backup|restore|drive)/i },
  { id: "settings", labelMr: "सेटिंग्ज व सुरक्षा (PIN)", pattern: /(?:सेटिंग|सुरक्षा|pin|settings?|privacy)/i },
  { id: "audit", labelMr: "आर्थिक ऑडिट व टाइम-मशीन", pattern: /(?:ऑडिट|टाइम\s*मशीन|audit|time\s*machine|guardian)/i },
  { id: "raw_db_delete", labelMr: "प्रतिबंधित डेटाबेस डिलीट", pattern: /(?:delete\s*all\s*db|drop\s*database|wipe\s*firestore)/i, restricted: true }
];

export function resolveAppNavigationTarget(query: string): AppNavigationResolution {
  const clean = String(query || "").trim();
  for (const s of APP_SCREENS) {
    if (s.pattern.test(clean)) {
      if (s.restricted) {
        return {
          ok: false,
          capabilityCode: "C26",
          screenId: null,
          labelMr: s.labelMr,
          isRestricted: true,
          messageMr: `ही कृती सुरक्षा धोरणानुसार प्रतिबंधित आहे: ${s.labelMr}.`
        };
      }
      return {
        ok: true,
        capabilityCode: "C26",
        screenId: s.id,
        labelMr: s.labelMr,
        isRestricted: false,
        messageMr: `${s.labelMr} स्क्रीन उघडण्यासाठी तयार आहे.`
      };
    }
  }
  return {
    ok: false,
    capabilityCode: "C26",
    screenId: null,
    labelMr: "असमर्थित स्क्रीन",
    isRestricted: false,
    messageMr: "ही स्क्रीन सध्या अ‍ॅपमध्ये उपलब्ध नाही. समर्थित स्क्रीन: डॅशबोर्ड, ग्राहक, उधारी, कॅशबुक, अहवाल, बॅकअप, सेटिंग्ज."
  };
}