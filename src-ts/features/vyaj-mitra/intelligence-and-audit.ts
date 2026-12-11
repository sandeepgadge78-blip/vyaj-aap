// VYAJ MITRA AI X - Phase 3B: Business Intelligence, Auditor, Explainability, Reconciliation, Recovery Priority & Offline Receipt/UPI QR
// Covers: F02, F03, F04, F10, F13, F15, F25, F26, S15, X04, X06 | 100% Deterministic BigInt | Zero Auto-Contact

import {
  computeBorrowerLedger,
  fmtYmMr,
  formatPaiseInr,
  getIstCurrentYm,
  getIstTodayIso
} from "../../core/ledger-v16.js";
import type { Borrower, IsoDate, Ym } from "../../types/domain.js";
import { generateQrSvgDataUrl } from "../../ui/qr-offline.js";
import { decimalStringToPaise, formatPaiseExactString, parseStrictIsoDate } from "./money-and-dates.js";

export interface ExplainableAnswer {
  metricLabelMr: string;
  valuePaise: bigint;
  valueText: string;
  sourceModule: string;
  asOfDate: IsoDate;
  asOfYm: Ym;
  formulaMr: string;
  freshnessLabelMr: string;
  drillDownBorrowerId?: string;
}

export interface BusinessIntelligenceSnapshot {
  asOfYm: Ym;
  asOfDate: IsoDate;
  activeAccounts: number;
  totalPrincipalPaise: bigint;
  monthlyInterestExpectedPaise: bigint;
  monthlyCollectedPaise: bigint;
  totalOutstandingPaise: bigint;
  collectionRatePercent: number;
  labeledRuleForecastNextMonthPaise: bigint;
  forecastDisclaimerMr: string;
  summaryMr: string;
}

export interface RecoveryPriorityItem {
  borrowerId: string;
  borrowerName: string;
  mobile: string;
  overdueMonths: number;
  outstandingPaise: bigint;
  hasTodayPromise: boolean;
  priorityScore: number;
  respectfulReminderMr: string;
  requiresExplicitUserTap: true;
}

export interface BankStatementEntry {
  refId: string;
  date: IsoDate;
  amountPaise: bigint;
  narration: string;
}

export interface ReconciliationMatch {
  refId: string;
  matchedBorrowerId: string | null;
  matchedBorrowerName: string | null;
  matchedTxId: string | null;
  confidence: number;
  status: "matched" | "needs_manual_review" | "unmatched";
  reasonMr: string;
}

export interface DataQualityIssue {
  borrowerId: string;
  borrowerName: string;
  code: "missing_mobile" | "invalid_date" | "zero_or_negative_principal" | "duplicate_tx_id";
  severity: "warning" | "high";
  messageMr: string;
  proposedRepairMr: string;
}

export interface BusinessAlertItem {
  code: "high_overdue" | "concentration_risk" | "low_collection_rate";
  severity: "warning" | "high";
  messageMr: string;
  calculationMr: string;
}

export interface OfflineReceiptWithQr {
  ok: boolean;
  borrowerId: string;
  borrowerName: string;
  receiptTextMr: string;
  upiUri: string | null;
  qrSvgDataUrl: string | null;
  requiresUserTap: true;
}

// F10: Explainable financial answer with source, as-of date, formula & freshness
export function explainBorrowerOutstanding(
  borrower: Borrower,
  activeYm: Ym = getIstCurrentYm(),
  asOfDate: IsoDate = getIstTodayIso(),
  isSynced = true,
  hideAmounts = false
): ExplainableAnswer {
  const l = computeBorrowerLedger(borrower, activeYm);
  const fmt = (p: bigint): string => formatPaiseInr(p, false, hideAmounts);
  return {
    metricLabelMr: `${String(borrower.name || "ग्राहक")} — एकूण देय व्याज`,
    valuePaise: l.totalPayablePaise,
    valueText: fmt(l.totalPayablePaise),
    sourceModule: "core/ledger-v16.ts (BigInt Authoritative Engine)",
    asOfDate,
    asOfYm: activeYm,
    formulaMr: `मागील थकबाकी (${fmt(l.pastDuePaise)}) + चालू महिना बाकी (${fmt(l.remainingThisMonthPaise)}) = ${fmt(l.totalPayablePaise)}`,
    freshnessLabelMr: isSynced ? "ताज्या स्थानिक व सर्व्हर नोंदींवर आधारित" : "स्थानिक ऑफलाइन नोंदींवर आधारित (सिंक प्रलंबित)",
    drillDownBorrowerId: String(borrower.id || "")
  };
}

// F02: Business Intelligence with clearly labeled rule-based forecast
export function computeBusinessIntelligence(
  borrowers: Borrower[],
  activeYm: Ym = getIstCurrentYm(),
  asOfDate: IsoDate = getIstTodayIso(),
  hideAmounts = false
): BusinessIntelligenceSnapshot {
  let activeAccounts = 0;
  let totalPrincipalPaise = 0n;
  let monthlyInterestExpectedPaise = 0n;
  let monthlyCollectedPaise = 0n;
  let totalOutstandingPaise = 0n;

  for (const b of borrowers || []) {
    if (b.isDeleted || b.accountStatus === "closed") continue;
    activeAccounts += 1;
    const l = computeBorrowerLedger(b, activeYm);
    totalPrincipalPaise += l.principalPaise;
    monthlyInterestExpectedPaise += l.monthlyInterestPaise;
    monthlyCollectedPaise += l.paidThisMonthPaise;
    totalOutstandingPaise += l.totalPayablePaise;
  }

  const collectionRatePercent =
    monthlyInterestExpectedPaise > 0n
      ? Number((monthlyCollectedPaise * 10000n) / monthlyInterestExpectedPaise) / 100
      : 100;

  // Transparent rule-based forecast (expected active monthly interest * observed collection ratio, clamped 50-100%)
  const ratioBp = BigInt(Math.max(5000, Math.min(10000, Math.round(collectionRatePercent * 100))));
  const labeledRuleForecastNextMonthPaise = (monthlyInterestExpectedPaise * ratioBp) / 10000n;
  const fmt = (p: bigint): string => formatPaiseInr(p, false, hideAmounts);

  return {
    asOfYm: activeYm,
    asOfDate,
    activeAccounts,
    totalPrincipalPaise,
    monthlyInterestExpectedPaise,
    monthlyCollectedPaise,
    totalOutstandingPaise,
    collectionRatePercent,
    labeledRuleForecastNextMonthPaise,
    forecastDisclaimerMr: "हा नियम-आधारित अंदाज (Rule-Based Forecast) आहे — खात्रीशीर वसुली नाही.",
    summaryMr:
      `BI आढावा (${fmtYmMr(activeYm)}): सक्रिय खाती ${activeAccounts}, मुद्दल ${fmt(totalPrincipalPaise)}, ` +
      `अपेक्षित मासिक व्याज ${fmt(monthlyInterestExpectedPaise)}, जमा ${fmt(monthlyCollectedPaise)} (${collectionRatePercent.toFixed(1)}%), ` +
      `एकूण बाकी ${fmt(totalOutstandingPaise)}. पुढील महिना अंदाज: ${fmt(labeledRuleForecastNextMonthPaise)}.`
  };
}

// F04 + S15 + X06: Smart Morning Vasuli Priority Score (Zero-ML Deterministic, Respectful Reminders Only)
export function buildMorningRecoveryPriorityList(
  borrowers: Borrower[],
  activeYm: Ym = getIstCurrentYm(),
  todayIso: IsoDate = getIstTodayIso(),
  bizName = "व्याज हिशोब वही",
  hideAmounts = false
): RecoveryPriorityItem[] {
  const items: RecoveryPriorityItem[] = [];

  for (const b of borrowers || []) {
    if (b.isDeleted || b.accountStatus === "closed") continue;
    const l = computeBorrowerLedger(b, activeYm);
    if (l.totalPayablePaise <= 0n) continue;

    const overdueMonths = (l.pastPendingMonths || []).filter((m) => m.remainingPaise > 0n).length +
      (l.remainingThisMonthPaise > 0n ? 1 : 0);

    const hasTodayPromise =
      [b.promiseDate1, b.promiseDate2, b.promiseDate3].some((d) => String(d || "").slice(0, 10) === todayIso) ||
      Boolean((b.promiseList || []).find((p) => String(p.date || "").slice(0, 10) === todayIso && p.status !== "done"));

    const amountUnits = Number(l.totalPayablePaise / 100000n); // per Rs 1,000
    const priorityScore = overdueMonths * 25 + (hasTodayPromise ? 40 : 0) + Math.min(35, amountUnits);
    const bName = String(b.name || "ग्राहक");
    const amtText = formatPaiseInr(l.totalPayablePaise, false, hideAmounts);

    // S15: Strictly respectful, non-threatening Marathi template
    const respectfulReminderMr =
      `नमस्कार ${bName}, ${bizName} कडून नम्र आठवण: ${fmtYmMr(activeYm)} पर्यंत आपले एकूण ${amtText} व्याज बाकी आहे. ` +
      `कृपया आपल्या सोयीनुसार जमा करावे. काही अडचण असल्यास कृपया संपर्क साधा. धन्यवाद.`;

    items.push({
      borrowerId: String(b.id || ""),
      borrowerName: bName,
      mobile: String(b.mobile || "").replace(/\D/g, "").slice(-10),
      overdueMonths,
      outstandingPaise: l.totalPayablePaise,
      hasTodayPromise,
      priorityScore,
      respectfulReminderMr,
      requiresExplicitUserTap: true
    });
  }

  return items.sort((a, b) => b.priorityScore - a.priorityScore).slice(0, 10);
}

// F13: Reconciliation Inbox — matches imported Bank/UPI entries against ledger with confidence & manual review
export function reconcileBankEntries(
  entries: BankStatementEntry[],
  borrowers: Borrower[]
): ReconciliationMatch[] {
  const results: ReconciliationMatch[] = [];

  for (const entry of entries) {
    const narLower = String(entry.narration || "").toLowerCase();
    let bestMatch: ReconciliationMatch | null = null;

    for (const b of borrowers || []) {
      if (b.isDeleted) continue;
      const bName = String(b.name || "");
      const nameParts = bName.toLowerCase().split(/\s+/).filter((p) => p.length >= 3);
      const nameHit = nameParts.some((part) => narLower.includes(part));

      for (const p of b.paymentHistory || []) {
        if (p.isReversed) continue;
        const pAmt = decimalStringToPaise(String(p.amount ?? "0")).paise ?? 0n;
        const pDate = String(p.date || "").slice(0, 10);
        if (pAmt === entry.amountPaise && pDate === entry.date) {
          const conf = nameHit ? 0.96 : 0.72;
          if (!bestMatch || conf > bestMatch.confidence) {
            bestMatch = {
              refId: entry.refId,
              matchedBorrowerId: String(b.id || ""),
              matchedBorrowerName: bName,
              matchedTxId: String(p.txId || p.id || ""),
              confidence: conf,
              status: conf >= 0.9 ? "matched" : "needs_manual_review",
              reasonMr: nameHit
                ? "रक्कम, तारीख व नाव जुळले (सत्यापित जुळणी)."
                : "रक्कम व तारीख जुळली, पण नावाची खात्री स्वतः करा."
            };
          }
        }
      }
    }

    results.push(
      bestMatch || {
        refId: entry.refId,
        matchedBorrowerId: null,
        matchedBorrowerName: null,
        matchedTxId: null,
        confidence: 0,
        status: "unmatched",
        reasonMr: "खातेवहीत जुळणारी नोंद सापडली नाही — मॅन्युअल तपासणी आवश्यक."
      }
    );
  }

  return results;
}

// F25 + F03: Data Quality Assistant & Financial Auditor (proposes repairs only — never silently mutates)
export function runDataQualityAndIntegrityAudit(borrowers: Borrower[]): DataQualityIssue[] {
  const issues: DataQualityIssue[] = [];

  for (const b of borrowers || []) {
    if (b.isDeleted) continue;
    const bId = String(b.id || "");
    const bName = String(b.name || "अनामिक ग्राहक");
    const digits = String(b.mobile || "").replace(/\D/g, "");

    if (digits.length < 10) {
      issues.push({
        borrowerId: bId,
        borrowerName: bName,
        code: "missing_mobile",
        severity: "warning",
        messageMr: `${bName} यांच्या खात्यात वैध १० अंकी मोबाईल नंबर नाही.`,
        proposedRepairMr: "खाते उघडून १० अंकी मोबाईल नंबर जोडा."
      });
    }

    if (b.loanDate && !parseStrictIsoDate(String(b.loanDate).slice(0, 10)).ok) {
      issues.push({
        borrowerId: bId,
        borrowerName: bName,
        code: "invalid_date",
        severity: "high",
        messageMr: `${bName} यांची कर्ज तारीख (${b.loanDate}) अवैध आहे.`,
        proposedRepairMr: "वैध YYYY-MM-DD तारीख प्रविष्ट करून तपासा."
      });
    }

    if (Number(b.principal || 0) <= 0 && b.accountStatus !== "closed") {
      issues.push({
        borrowerId: bId,
        borrowerName: bName,
        code: "zero_or_negative_principal",
        severity: "high",
        messageMr: `${bName} यांचे सक्रिय खाते शून्य किंवा नकारात्मक मुद्दलावर आहे.`,
        proposedRepairMr: "खाते बंद करा किंवा योग्य मुद्दल तपासा."
      });
    }

    const seenTx = new Set<string>();
    for (const p of b.paymentHistory || []) {
      if (p.isReversed) continue;
      const tid = String(p.txId || p.id || "").trim();
      if (tid && seenTx.has(tid)) {
        issues.push({
          borrowerId: bId,
          borrowerName: bName,
          code: "duplicate_tx_id",
          severity: "high",
          messageMr: `${bName} मध्ये डुप्लिकेट व्यवहार ID आढळला: ${tid}.`,
          proposedRepairMr: "खाते इतिहास तपासून अधिकृत रिव्हर्सल करा."
        });
      }
      if (tid) seenTx.add(tid);
    }
  }

  return issues;
}

// F26 + F15: Configurable Business Alerts with transparent calculations
export function evaluateBusinessAlerts(
  borrowers: Borrower[],
  activeYm: Ym = getIstCurrentYm(),
  thresholds: {
    overduePaiseThreshold?: bigint;
    maxSingleBorrowerSharePercent?: number;
    minCollectionRatePercent?: number;
  } = {}
): BusinessAlertItem[] {
  const alerts: BusinessAlertItem[] = [];
  const bi = computeBusinessIntelligence(borrowers, activeYm);
  const overdueLimit = thresholds.overduePaiseThreshold ?? 1_000_000n; // Rs 10,000
  const maxShare = thresholds.maxSingleBorrowerSharePercent ?? 40;
  const minRate = thresholds.minCollectionRatePercent ?? 60;

  if (bi.totalOutstandingPaise >= overdueLimit) {
    alerts.push({
      code: "high_overdue",
      severity: "high",
      messageMr: `एकूण बाकी व्याज ${formatPaiseInr(bi.totalOutstandingPaise)} हे मर्यादेपेक्षा (${formatPaiseInr(overdueLimit)}) जास्त आहे.`,
      calculationMr: `Outstanding ${formatPaiseExactString(bi.totalOutstandingPaise)} >= Threshold ${formatPaiseExactString(overdueLimit)}`
    });
  }

  if (bi.totalPrincipalPaise > 0n) {
    for (const b of borrowers || []) {
      if (b.isDeleted || b.accountStatus === "closed") continue;
      const l = computeBorrowerLedger(b, activeYm);
      const share = Number((l.principalPaise * 10000n) / bi.totalPrincipalPaise) / 100;
      if (share >= maxShare) {
        alerts.push({
          code: "concentration_risk",
          severity: "warning",
          messageMr: `${String(b.name || "ग्राहक")} यांच्याकडे एकूण मुद्दलाचा ${share.toFixed(1)}% हिस्सा आहे (मर्यादा ${maxShare}%).`,
          calculationMr: `Borrower Principal / Total Principal = ${share.toFixed(1)}%`
        });
      }
    }
  }

  if (bi.activeAccounts > 0 && bi.collectionRatePercent < minRate) {
    alerts.push({
      code: "low_collection_rate",
      severity: "warning",
      messageMr: `${fmtYmMr(activeYm)} ची वसुली ${bi.collectionRatePercent.toFixed(1)}% आहे (लक्ष्य ${minRate}%).`,
      calculationMr: `Collected / Expected = ${bi.collectionRatePercent.toFixed(1)}%`
    });
  }

  return alerts;
}

// X04: Instant Offline Marathi Receipt Card + Local Offline UPI QR (reuses src-ts/ui/qr-offline.ts)
export function buildOfflineReceiptWithUpiQr(args: {
  borrower: Borrower;
  paidAmountPaise: bigint;
  remainingBalancePaise: bigint;
  ledgerMonth: Ym;
  paymentDate: IsoDate;
  bizName?: string;
  merchantUpiId?: string;
  hideAmounts?: boolean;
}): OfflineReceiptWithQr {
  const bName = String(args.borrower.name || "ग्राहक");
  const biz = String(args.bizName || "व्याज हिशोब वही").trim();
  const fmt = (p: bigint): string => formatPaiseInr(p, false, Boolean(args.hideAmounts));

  const receiptTextMr =
    `🧾 ${biz} — अधिकृत पावती\n` +
    `ग्राहक: ${bName}\n` +
    `महिना: ${fmtYmMr(args.ledgerMonth)} | तारीख: ${args.paymentDate}\n` +
    `जमा रक्कम: ${fmt(args.paidAmountPaise)}\n` +
    `उरलेले बाकी व्याज: ${fmt(args.remainingBalancePaise)}\n` +
    `धन्यवाद!`;

  let upiUri: string | null = null;
  let qrSvgDataUrl: string | null = null;
  const vpa = String(args.merchantUpiId || "").trim();

  if (vpa && vpa.includes("@") && args.remainingBalancePaise > 0n) {
    const amStr = formatPaiseExactString(args.remainingBalancePaise);
    const shortNote = `Vyaj ${args.ledgerMonth}`.slice(0, 32);
    upiUri =
      `upi://pay?pa=${encodeURIComponent(vpa)}` +
      `&pn=${encodeURIComponent(biz.slice(0, 30))}` +
      `&am=${encodeURIComponent(amStr)}` +
      `&cu=INR&tn=${encodeURIComponent(shortNote)}`;
    qrSvgDataUrl = generateQrSvgDataUrl(upiUri);
  }

  return {
    ok: true,
    borrowerId: String(args.borrower.id || ""),
    borrowerName: bName,
    receiptTextMr,
    upiUri,
    qrSvgDataUrl,
    requiresUserTap: true
  };
}