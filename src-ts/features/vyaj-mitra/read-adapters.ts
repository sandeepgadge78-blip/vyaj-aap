import { buildPaymentAdjustmentPreview } from "./financial-control-engine.js";
// VYAJ MITRA AI - Phase 3+5C: Verified Read-Only Ledger Engine Adapters, Smart Post-Payment Breakdown & Safe Previews
// Uses ONLY existing BigInt ledger-v16 engine | Zero direct Firestore or storage writes

import {
  hasInterestWaiver, computeBorrowerLedger,
  fmtYmMr,
  formatPaiseInr,
  getIstCurrentYm,
  getIstTodayIso
} from "../../core/ledger-v16.js";
import type { AppState, Borrower, IsoDate, LedgerResult, Ym } from "../../types/domain.js";
import type { RoutedIntent } from "./intent-router.js";
import { decimalStringToPaise } from "./money-and-dates.js";

export interface PendingMonthItem {
  ym: Ym;
  year: number;
  labelMr: string;
  remainingPaise: bigint;
  remainingText: string;
  isCurrentMonth: boolean;
  isPartial: boolean;
  isManual: boolean;
}

export interface PendingMonthsReport {
  borrowerId: string;
  borrowerName: string;
  asOfYm: Ym;
  totalPendingMonths: number;
  yearsCovered: number[];
  months: PendingMonthItem[];
  totalPendingPaise: bigint;
  totalPendingText: string;
  summaryMr: string;
}

export interface SpecificMonthReport {
  borrowerId: string;
  borrowerName: string;
  ym: Ym;
  labelMr: string;
  statusLabel: string;
  isClosed: boolean;
  isLocked: boolean;
  principalPaise: bigint;
  monthlyInterestPaise: bigint;
  paidThisMonthPaise: bigint;
  remainingThisMonthPaise: bigint;
  pastDuePaise: bigint;
  totalPayablePaise: bigint;
  paymentsCount: number;
  summaryMr: string;
}

export interface AutoSplitAllocation {
  ym: Ym;
  labelMr: string;
  duePaise: bigint;
  appliedPaise: bigint;
  remainingAfterPaise: bigint;
}

export interface AutoSplitPreview {
  borrowerId: string;
  borrowerName: string;
  inputAmountPaise: bigint;
  allocations: AutoSplitAllocation[];
  excessPaise: bigint;
  summaryMr: string;
}

export interface PostPaymentBreakdown {
  borrowerId: string;
  borrowerName: string;
  targetYm: Ym;
  targetYmLabelMr: string;
  activeYm: Ym;
  inputAmountPaise: bigint;
  targetMonthlyInterestPaise: bigint;
  targetPaidBeforePaise: bigint;
  targetPaidAfterPaise: bigint;
  targetRemainingAfterPaise: bigint;
  excessPaise: bigint;
  otherPendingMonths: PendingMonthItem[];
  otherPendingTotalPaise: bigint;
  otherPendingYears: number[];
  grandTotalPendingPaise: bigint;
  grandTotalPendingMonths: number;
  principalPaise: bigint;
  alreadyAppliedInLedger: boolean;
  previewSummaryMr: string;
  committedSummaryMr: string;
}

export interface CommittedPaymentReport {
  breakdown: PostPaymentBreakdown;
  replyMr: string;
  actions: AssistantActionLink[];
}

export interface CommunicationPreview {
  ok: boolean;
  kind: "call" | "whatsapp" | "sms";
  borrowerId: string;
  borrowerName: string;
  mobile: string;
  uri: string;
  previewTitleMr: string;
  messageTextMr: string;
  requiresUserTap: true;
  errorMr?: string;
}

export interface ActionPreviewCard {
  kind: "collect_payment" | "add_udhari_or_loan" | "full_settlement" | "promise_note";
  borrowerId: string;
  borrowerName: string;
  docVersion: number;
  openAccountFirst: boolean;
  ledgerMonth: Ym;
  ledgerMonthMr: string;
  paymentDate: IsoDate;
  amountPaise: bigint | null;
  amountText: string;
  currentPayablePaise: bigint;
  projectedPayablePaise: bigint | null;
  postPaymentBreakdown?: PostPaymentBreakdown;
  isMonthLocked: boolean;
  isAccountClosed: boolean;
  warningsMr: string[];
  summaryMr: string;
  requiresConfirmation: true;
}

export interface AssistantActionLink {
  type: "open_account" | "call" | "whatsapp" | "sms" | "select_borrower" | "confirm_action";
  labelMr: string;
  borrowerId?: string;
  uri?: string;
}

export interface AssistantResponse {
  ok: boolean;
  intent: RoutedIntent["intent"];
  replyMr: string;
  asOfDate: IsoDate;
  asOfYm: Ym;
  pendingOfflineCount: number;
  isOnline: boolean;
  activeBorrowerId: string | null;
  activeBorrowerName: string | null;
  shouldOpenAccountId: string | null;
  needsDisambiguation: boolean;
  communicationPreview?: CommunicationPreview;
  actionPreview?: ActionPreviewCard;
  pendingMonthsReport?: PendingMonthsReport;
  specificMonthReport?: SpecificMonthReport;
  actions: AssistantActionLink[];
}

function yearOfYm(ym: string): number {
  const m = String(ym || "").match(/^(\d{4})-/);
  return m ? Number(m[1]) : 0;
}

export function normalizeIndianMobile(raw: unknown): string {
  const digits = String(raw || "").replace(/\D/g, "");
  if (digits.length === 10) return digits;
  if (digits.length === 12 && digits.startsWith("91")) return digits.slice(2);
  if (digits.length === 11 && digits.startsWith("0")) return digits.slice(1);
  return digits.length >= 10 ? digits.slice(-10) : "";
}

function safeFmt(paise: bigint, hideAmounts: boolean): string {
  return formatPaiseInr(paise, false, hideAmounts);
}

export function getBorrowerPendingMonthsReport(
  borrower: Borrower,
  activeYm: Ym = getIstCurrentYm(),
  hideAmounts = false
): PendingMonthsReport {
  const ledger: LedgerResult = computeBorrowerLedger(borrower, activeYm);
  const items: PendingMonthItem[] = [];

  for (const pm of ledger.pastPendingMonths || []) {
    if (pm.remainingPaise <= 0n) continue;
    items.push({
      ym: pm.ym,
      year: yearOfYm(pm.ym),
      labelMr: fmtYmMr(pm.ym),
      remainingPaise: pm.remainingPaise,
      remainingText: safeFmt(pm.remainingPaise, hideAmounts),
      isCurrentMonth: false,
      isPartial: false,
      isManual: Boolean(pm.isManual)
    });
  }

  if (!ledger.isClosed && ledger.remainingThisMonthPaise > 0n) {
    items.push({
      ym: activeYm,
      year: yearOfYm(activeYm),
      labelMr: fmtYmMr(activeYm),
      remainingPaise: ledger.remainingThisMonthPaise,
      remainingText: safeFmt(ledger.remainingThisMonthPaise, hideAmounts),
      isCurrentMonth: true,
      isPartial: ledger.paidThisMonthPaise > 0n,
      isManual: false
    });
  }

  items.sort((a, b) => a.ym.localeCompare(b.ym));

  const yearsSet = new Set<number>();
  let totalPendingPaise = 0n;
  for (const it of items) {
    if (it.year > 0) yearsSet.add(it.year);
    totalPendingPaise += it.remainingPaise;
  }
  const yearsCovered = Array.from(yearsSet).sort((a, b) => a - b);
  const bName = String(borrower.name || "अनामिक ग्राहक");
  const totalPendingText = safeFmt(totalPendingPaise, hideAmounts);

  let summaryMr: string;
  if (items.length === 0) {
    summaryMr = `${bName} यांचे ${fmtYmMr(activeYm)} पर्यंत कोणतेही व्याज बाकी नाही. खाते पूर्णपणे अद्ययावत आहे.`;
  } else {
    const breakdown = items
      .map((it) => {
        const tag = it.isPartial ? " (अर्धवट जमा)" : it.isCurrentMonth ? " (चालू महिना)" : "";
        return `${it.labelMr}: ${it.remainingText}${tag}`;
      })
      .join(", ");
    const yearStr = yearsCovered.length ? ` (वर्षे: ${yearsCovered.join(", ")})` : "";
    summaryMr = `${bName} यांचे एकूण ${items.length} महिने बाकी आहेत${yearStr} — ${breakdown}. एकूण बाकी व्याज: ${totalPendingText}.`;
  }

  return {
    borrowerId: String(borrower.id || ""),
    borrowerName: bName,
    asOfYm: activeYm,
    totalPendingMonths: items.length,
    yearsCovered,
    months: items,
    totalPendingPaise,
    totalPendingText,
    summaryMr
  };
}

export function buildPostPaymentBreakdown(
  borrower: Borrower,
  targetYm: Ym,
  activeYm: Ym,
  amountPaise: bigint,
  paymentDate: IsoDate = getIstTodayIso(),
  hideAmounts = false,
  idempotencyKey?: string
): PostPaymentBreakdown {
  const bId = String(borrower.id || "");
  const bName = String(borrower.name || "ग्राहक");
  const targetYmLabelMr = fmtYmMr(targetYm);
  const effectiveActiveYm = activeYm >= targetYm ? activeYm : targetYm;

  const alreadyAppliedInLedger = Boolean(
    idempotencyKey &&
      (borrower.paymentIds?.[idempotencyKey] ||
        (Array.isArray(borrower.processedTxIds) && borrower.processedTxIds.includes(idempotencyKey)) ||
        (Array.isArray(borrower.paymentHistory) &&
          borrower.paymentHistory.some(
            (p) => !p.isReversed && (p.txId === idempotencyKey || p.id === idempotencyKey)
          )))
  );

  const targetLedger = computeBorrowerLedger(borrower, targetYm);
  const activeLedger =
    effectiveActiveYm === targetYm ? targetLedger : computeBorrowerLedger(borrower, effectiveActiveYm);
  const pendingNow = getBorrowerPendingMonthsReport(borrower, effectiveActiveYm, hideAmounts);

  let targetPaidBeforePaise: bigint;
  let targetPaidAfterPaise: bigint;
  let targetRemainingAfterPaise: bigint;
  let excessPaise = 0n;

  if (alreadyAppliedInLedger) {
    targetPaidAfterPaise = targetLedger.paidThisMonthPaise;
    targetPaidBeforePaise =
      targetPaidAfterPaise >= amountPaise ? targetPaidAfterPaise - amountPaise : 0n;
    targetRemainingAfterPaise = targetLedger.remainingThisMonthPaise;
  } else {
    targetPaidBeforePaise = targetLedger.paidThisMonthPaise;
    const dueBefore = targetLedger.remainingThisMonthPaise;
    const appliedToTarget = amountPaise >= dueBefore ? dueBefore : amountPaise;
    excessPaise = amountPaise > dueBefore ? amountPaise - dueBefore : 0n;
    targetPaidAfterPaise = targetPaidBeforePaise + appliedToTarget;
    targetRemainingAfterPaise = dueBefore - appliedToTarget;
  }

  const otherPendingMonths = pendingNow.months.filter((m) => m.ym !== targetYm && m.remainingPaise > 0n);
  const otherYearsSet = new Set<number>();
  let otherPendingTotalPaise = 0n;
  for (const m of otherPendingMonths) {
    if (m.year > 0) otherYearsSet.add(m.year);
    otherPendingTotalPaise += m.remainingPaise;
  }
  const otherPendingYears = Array.from(otherYearsSet).sort((a, b) => a - b);

  const grandTotalPendingPaise = targetRemainingAfterPaise + otherPendingTotalPaise;
  const grandTotalPendingMonths =
    otherPendingMonths.length + (targetRemainingAfterPaise > 0n ? 1 : 0);

  const period = targetYm === effectiveActiveYm ? "या महिन्याचे" : "निवडलेल्या महिन्याचे";
  const thisMonthLine =
    targetRemainingAfterPaise > 0n
      ? `• ${period} (${targetYmLabelMr}) व्याज: ${safeFmt(targetLedger.monthlyInterestPaise, hideAmounts)} | ` +
        `जमा: ${safeFmt(targetPaidAfterPaise, hideAmounts)} | अजून बाकी: ${safeFmt(targetRemainingAfterPaise, hideAmounts)}`
      : `• ${period} (${targetYmLabelMr}) व्याज: ${safeFmt(targetLedger.monthlyInterestPaise, hideAmounts)} | पूर्ण जमा झाले ✅`;

  const excessLine =
    excessPaise > 0n
      ? `\n• अतिरिक्त रक्कम: ${safeFmt(excessPaise, hideAmounts)} (मागील थकबाकी / अॅडव्हान्स वॉलेटमध्ये समायोजित)`
      : "";

  const otherLabel = targetYm < effectiveActiveYm ? "इतर" : "मागील इतर";
  const otherMonthsLine =
    otherPendingMonths.length === 0
      ? "• मागील इतर बाकी महिने: काहीही बाकी नाही ✅"
      : `• ${otherLabel} बाकी (${otherPendingMonths.length} महिने${otherPendingYears.length ? ` — वर्षे: ${otherPendingYears.join(", ")}` : ""}): ` +
        otherPendingMonths.map((m) => `${m.labelMr} (${m.remainingText})`).join(", ") +
        ` | ${otherLabel} एकूण: ${safeFmt(otherPendingTotalPaise, hideAmounts)}`;

  const grandLine =
    `• एकूण उरलेले देय व्याज: ${safeFmt(grandTotalPendingPaise, hideAmounts)} (${grandTotalPendingMonths} महिने) | ` +
    `चालू मुद्दल: ${safeFmt(activeLedger.principalPaise, hideAmounts)}`;

  const previewSummaryMr =
    `🧾 जमा प्रिव्ह्यू — ${bName}\n` +
    `• जमा रक्कम: ${safeFmt(amountPaise, hideAmounts)} | हिशोबाचा महिना: ${targetYmLabelMr} | तारीख: ${paymentDate}\n` +
    `${thisMonthLine}${excessLine}\n` +
    `${otherMonthsLine}\n` +
    `${grandLine}`;

  const committedSummaryMr =
    `✅ यशस्वी! ${bName} यांचे ${safeFmt(amountPaise, hideAmounts)} जमा झाले (${targetYmLabelMr} | तारीख: ${paymentDate})\n` +
    `${thisMonthLine}${excessLine}\n` +
    `${otherMonthsLine}\n` +
    `${grandLine}`;

  return {
    borrowerId: bId,
    borrowerName: bName,
    targetYm,
    targetYmLabelMr,
    activeYm: effectiveActiveYm,
    inputAmountPaise: amountPaise,
    targetMonthlyInterestPaise: targetLedger.monthlyInterestPaise,
    targetPaidBeforePaise,
    targetPaidAfterPaise,
    targetRemainingAfterPaise,
    excessPaise,
    otherPendingMonths,
    otherPendingTotalPaise,
    otherPendingYears,
    grandTotalPendingPaise,
    grandTotalPendingMonths,
    principalPaise: activeLedger.principalPaise,
    alreadyAppliedInLedger,
    previewSummaryMr,
    committedSummaryMr
  };
}

export function buildCommittedPaymentSummary(
  borrower: Borrower,
  targetYm: Ym,
  activeYm: Ym,
  amountPaise: bigint,
  paymentDate: IsoDate,
  hideAmounts = false,
  bizName = "व्याज हिशोब वही",
  idempotencyKey?: string
): CommittedPaymentReport {
  const breakdown = buildPostPaymentBreakdown(
    borrower,
    targetYm,
    activeYm,
    amountPaise,
    paymentDate,
    hideAmounts,
    idempotencyKey
  );

  const bId = breakdown.borrowerId;
  const bName = breakdown.borrowerName;
  const mobile = normalizeIndianMobile(borrower.mobile);
  const actions: AssistantActionLink[] = [
    { type: "open_account", labelMr: `${bName} खाते पहा`, borrowerId: bId }
  ];

  if (mobile) {
    const otherListText = breakdown.otherPendingMonths.length
      ? ` इतर महिन्यांची बाकी: ${breakdown.otherPendingMonths.map((m) => `${m.labelMr} (${m.remainingText})`).join(", ")}.`
      : "";
    const thisRemText =
      breakdown.targetRemainingAfterPaise > 0n
        ? `${breakdown.targetYmLabelMr} चे अजून ${safeFmt(breakdown.targetRemainingAfterPaise, hideAmounts)} बाकी आहेत.`
        : `${breakdown.targetYmLabelMr} चे व्याज पूर्ण जमा झाले आहे.`;
    const receiptMsg =
      `नमस्कार ${bName}, ${bizName} कडून पावती: (${paymentDate}) ${breakdown.targetYmLabelMr} साठी ${safeFmt(amountPaise, hideAmounts)} जमा झाले. ` +
      `${thisRemText}${otherListText} एकूण उरलेले व्याज: ${safeFmt(breakdown.grandTotalPendingPaise, hideAmounts)}. धन्यवाद.`;

    const encoded = encodeURIComponent(receiptMsg);
    actions.unshift(
      {
        type: "whatsapp",
        labelMr: "💬 पावती WhatsApp वर पाठवा",
        borrowerId: bId,
        uri: `https://wa.me/91${mobile}?text=${encoded}`
      },
      {
        type: "sms",
        labelMr: "✉️ SMS पावती",
        borrowerId: bId,
        uri: `sms:+91${mobile}?body=${encoded}`
      },
      {
        type: "call",
        labelMr: "📞 कॉल करा",
        borrowerId: bId,
        uri: `tel:+91${mobile}`
      }
    );
  }

  return {
    breakdown,
    replyMr: breakdown.committedSummaryMr,
    actions
  };
}

export function getBorrowerSpecificMonthDetails(
  borrower: Borrower,
  targetYm: Ym,
  hideAmounts = false
): SpecificMonthReport {
  const ledger: LedgerResult = computeBorrowerLedger(borrower, targetYm);
  const bName = String(borrower.name || "अनामिक ग्राहक");
  const labelMr = fmtYmMr(targetYm);
  const paymentsInMonth = (borrower.paymentHistory || []).filter(
    (p) => !p.isReversed && String(p.ym || "") === targetYm
  );

  const lockNote = hasInterestWaiver(borrower, targetYm) ? " (माफीनंतरचे व्याज)" : ledger.isLocked ? " (महिना लॉक/बंद आहे)" : "";
  const summaryMr =
    `${bName} — ${labelMr} तपशील${lockNote}: ` +
    `मुद्दल ${safeFmt(ledger.principalPaise, hideAmounts)}, ` +
    `मासिक व्याज ${safeFmt(ledger.monthlyInterestPaise, hideAmounts)}, ` +
    `जमा झालेले ${safeFmt(ledger.paidThisMonthPaise, hideAmounts)}, ` +
    `या महिन्याचे बाकी ${safeFmt(ledger.remainingThisMonthPaise, hideAmounts)}, ` +
    `मागील थकबाकी ${safeFmt(ledger.pastDuePaise, hideAmounts)}, ` +
    `एकूण देय ${safeFmt(ledger.totalPayablePaise, hideAmounts)} (स्थिती: ${ledger.statusLabel}).`;

  return {
    borrowerId: String(borrower.id || ""),
    borrowerName: bName,
    ym: targetYm,
    labelMr,
    statusLabel: ledger.statusLabel,
    isClosed: ledger.isClosed,
    isLocked: ledger.isLocked,
    principalPaise: ledger.principalPaise,
    monthlyInterestPaise: ledger.monthlyInterestPaise,
    paidThisMonthPaise: ledger.paidThisMonthPaise,
    remainingThisMonthPaise: ledger.remainingThisMonthPaise,
    pastDuePaise: ledger.pastDuePaise,
    totalPayablePaise: ledger.totalPayablePaise,
    paymentsCount: paymentsInMonth.length,
    summaryMr
  };
}

export function buildAutoSplitPreview(
  borrower: Borrower,
  amountPaise: bigint,
  activeYm: Ym = getIstCurrentYm(),
  hideAmounts = false
): AutoSplitPreview {
  const report = getBorrowerPendingMonthsReport(borrower, activeYm, hideAmounts);
  let remaining = amountPaise > 0n ? amountPaise : 0n;
  const allocations: AutoSplitAllocation[] = [];

  for (const m of report.months) {
    if (remaining <= 0n) break;
    const applied = remaining >= m.remainingPaise ? m.remainingPaise : remaining;
    allocations.push({
      ym: m.ym,
      labelMr: m.labelMr,
      duePaise: m.remainingPaise,
      appliedPaise: applied,
      remainingAfterPaise: m.remainingPaise - applied
    });
    remaining -= applied;
  }

  const bName = String(borrower.name || "ग्राहक");
  const lines = allocations.map(
    (a) => `${a.labelMr}: ${safeFmt(a.appliedPaise, hideAmounts)} जमा (शिल्लक ${safeFmt(a.remainingAfterPaise, hideAmounts)})`
  );
  const excessText = remaining > 0n ? ` | अतिरिक्त रक्कम (अॅडव्हान्स/मुद्दल): ${safeFmt(remaining, hideAmounts)}` : "";
  const summaryMr =
    `${bName} यांच्या ${safeFmt(amountPaise, hideAmounts)} रकमेची जुन्या महिन्यापासून विभागणी प्रिव्ह्यू: ` +
    (lines.length ? lines.join(", ") : "बाकी महिने नाहीत") +
    excessText +
    ".";

  return {
    borrowerId: String(borrower.id || ""),
    borrowerName: bName,
    inputAmountPaise: amountPaise,
    allocations,
    excessPaise: remaining,
    summaryMr
  };
}

export function buildSafeCommunicationPreview(
  kind: "call" | "whatsapp" | "sms",
  borrower: Borrower,
  activeYm: Ym = getIstCurrentYm(),
  hideAmounts = false,
  bizName = "व्याज हिशोब वही"
): CommunicationPreview {
  const bId = String(borrower.id || "");
  const bName = String(borrower.name || "ग्राहक");
  const mobile = normalizeIndianMobile(borrower.mobile);

  if (!mobile) {
    return {
      ok: false,
      kind,
      borrowerId: bId,
      borrowerName: bName,
      mobile: "",
      uri: "",
      previewTitleMr: `${bName} — मोबाईल नंबर उपलब्ध नाही`,
      messageTextMr: "",
      requiresUserTap: true,
      errorMr: `${bName} यांच्या खात्यात वैध १० अंकी मोबाईल नंबर नोंदवलेला नाही.`
    };
  }

  if (kind === "call") {
    return {
      ok: true,
      kind: "call",
      borrowerId: bId,
      borrowerName: bName,
      mobile,
      uri: `tel:+91${mobile}`,
      previewTitleMr: `${bName} यांना कॉल करा (+91 ${mobile})`,
      messageTextMr: `कॉल लावण्यासाठी खालील 'कॉल करा' बटणावर टॅप करा: ${bName} (+91 ${mobile})`,
      requiresUserTap: true
    };
  }

  const pending = getBorrowerPendingMonthsReport(borrower, activeYm, hideAmounts);
  const monthList = pending.months.map((m) => `${m.labelMr} (${m.remainingText})`).join(", ");
  const messageTextMr =
    pending.totalPendingMonths > 0
      ? `नमस्कार ${bName}, ${bizName} कडून आठवण: आपले एकूण ${pending.totalPendingMonths} महिन्यांचे व्याज बाकी आहे (${monthList}). एकूण बाकी रक्कम: ${pending.totalPendingText}. कृपया लवकरात लवकर जमा करावे. धन्यवाद.`
      : `नमस्कार ${bName}, ${bizName} कडून माहिती: ${fmtYmMr(activeYm)} पर्यंत आपला व्याज हिशोब अद्ययावत आहे. धन्यवाद.`;

  const encoded = encodeURIComponent(messageTextMr);
  const uri = kind === "whatsapp" ? `https://wa.me/91${mobile}?text=${encoded}` : `sms:+91${mobile}?body=${encoded}`;
  const previewTitleMr =
    kind === "whatsapp"
      ? `${bName} — मराठी व्हॉट्सअॅप रिमाइंडर प्रिव्ह्यू`
      : `${bName} — ऑफलाइन SMS रिमाइंडर प्रिव्ह्यू`;

  return {
    ok: true,
    kind,
    borrowerId: bId,
    borrowerName: bName,
    mobile,
    uri,
    previewTitleMr,
    messageTextMr,
    requiresUserTap: true
  };
}

export function getOverdueBorrowersList(
  borrowers: Borrower[],
  activeYm: Ym = getIstCurrentYm(),
  minMonths = 1,
  targetYear: number | null = null,
  hideAmounts = false
): Array<{
  borrowerId: string;
  borrowerName: string;
  mobile: string;
  pendingMonthsCount: number;
  totalPendingPaise: bigint;
  totalPendingText: string;
  monthsLabel: string;
}> {
  const out: Array<{
    borrowerId: string;
    borrowerName: string;
    mobile: string;
    pendingMonthsCount: number;
    totalPendingPaise: bigint;
    totalPendingText: string;
    monthsLabel: string;
  }> = [];

  for (const b of borrowers) {
    if (b.isDeleted || b.accountStatus === "closed") continue;
    const rep = getBorrowerPendingMonthsReport(b, activeYm, hideAmounts);
    const filteredMonths = targetYear ? rep.months.filter((m) => m.year === targetYear) : rep.months;
    if (filteredMonths.length >= Math.max(1, minMonths)) {
      let sumPaise = 0n;
      for (const fm of filteredMonths) sumPaise += fm.remainingPaise;
      out.push({
        borrowerId: rep.borrowerId,
        borrowerName: rep.borrowerName,
        mobile: normalizeIndianMobile(b.mobile),
        pendingMonthsCount: filteredMonths.length,
        totalPendingPaise: sumPaise,
        totalPendingText: safeFmt(sumPaise, hideAmounts),
        monthsLabel: filteredMonths.map((m) => m.labelMr).join(", ")
      });
    }
  }

  return out.sort((a, b) => {
    if (b.pendingMonthsCount !== a.pendingMonthsCount) {
      return b.pendingMonthsCount - a.pendingMonthsCount;
    }
    return a.totalPendingPaise < b.totalPendingPaise ? 1 : a.totalPendingPaise > b.totalPendingPaise ? -1 : 0;
  });
}

export function checkDuplicatePaymentsReadOnly(
  borrowers: Borrower[],
  targetYm?: Ym | null
): Array<{ borrowerId: string; borrowerName: string; ym: Ym; date: string; amount: number; count: number }> {
  const duplicates: Array<{ borrowerId: string; borrowerName: string; ym: Ym; date: string; amount: number; count: number }> = [];

  for (const b of borrowers) {
    if (b.isDeleted) continue;
    const counts = new Map<string, { ym: Ym; date: string; amount: number; count: number }>();
    for (const p of b.paymentHistory || []) {
      if (p.isReversed) continue;
      const ym = String(p.ym || "");
      if (targetYm && ym !== targetYm) continue;
      const date = String(p.date || "").slice(0, 10);
      const amount = Number(p.amount || 0);
      if (!ym || !date || amount <= 0) continue;
      const key = `${ym}|${date}|${amount}`;
      const prev = counts.get(key);
      if (prev) {
        prev.count += 1;
      } else {
        counts.set(key, { ym, date, amount, count: 1 });
      }
    }
    for (const item of counts.values()) {
      if (item.count > 1) {
        duplicates.push({
          borrowerId: String(b.id || ""),
          borrowerName: String(b.name || "अनामिक"),
          ...item
        });
      }
    }
  }
  return duplicates;
}

// N13 (P1): Separate verified duplicate transaction IDs from suspected same-date/amount entries; never auto-delete
export function inspectDuplicatePaymentsDetailed(
  borrowers: Borrower[],
  targetYm?: Ym | null
): {
  verifiedDuplicateIds: Array<{ borrowerId: string; borrowerName: string; txId: string; count: number }>;
  suspectedSameAmountDate: Array<{ borrowerId: string; borrowerName: string; ym: Ym; date: string; amount: number; count: number }>;
} {
  const verifiedDuplicateIds: Array<{ borrowerId: string; borrowerName: string; txId: string; count: number }> = [];
  for (const b of borrowers) {
    if (b.isDeleted) continue;
    const idCounts = new Map<string, number>();
    for (const p of b.paymentHistory || []) {
      if (p.isReversed) continue;
      const ym = String(p.ym || "");
      if (targetYm && ym !== targetYm) continue;
      const txId = String(p.txId || p.id || "").trim();
      if (!txId) continue;
      idCounts.set(txId, (idCounts.get(txId) || 0) + 1);
    }
    for (const [txId, count] of idCounts.entries()) {
      if (count > 1) {
        verifiedDuplicateIds.push({
          borrowerId: String(b.id || ""),
          borrowerName: String(b.name || "अनामिक"),
          txId,
          count
        });
      }
    }
  }
  return {
    verifiedDuplicateIds,
    suspectedSameAmountDate: checkDuplicatePaymentsReadOnly(borrowers, targetYm)
  };
}

export function getDailyVasuliBriefing(
  state: Pick<AppState, "borrowers" | "activeYm" | "ui">,
  todayIso: IsoDate = getIstTodayIso()
): {
  activeAccounts: number;
  totalPrincipalPaise: bigint;
  totalMonthlyInterestPaise: bigint;
  todayCollectedPaise: bigint;
  totalCollectedPaise: bigint;
  totalPendingPaise: bigint;
  todayPromises: Array<{ borrowerId: string; borrowerName: string; note: string }>;
  topOverdue: ReturnType<typeof getOverdueBorrowersList>;
  summaryMr: string;
} {
  const ym = state.activeYm || getIstCurrentYm();
  const hide = Boolean(state.ui?.hideAmounts);
  let activeAccounts = 0;
  let totalPrincipalPaise = 0n;
  let totalMonthlyInterestPaise = 0n;
  let todayCollectedPaise = 0n;
  let totalCollectedPaise = 0n;
  let totalPendingPaise = 0n;
  const todayPromises: Array<{ borrowerId: string; borrowerName: string; note: string }> = [];

  for (const b of state.borrowers || []) {
    if (b.isDeleted || b.accountStatus === "closed") continue;
    activeAccounts += 1;
    const l = computeBorrowerLedger(b, ym);
    totalPrincipalPaise += l.principalPaise;
    totalMonthlyInterestPaise += l.monthlyInterestPaise;
    totalCollectedPaise += l.paidThisMonthPaise;
    for (const p of b.paymentHistory || []) {
      if (p.isReversed) continue;
      if (String(p.date || "").slice(0, 10) === todayIso) {
        const exact = decimalStringToPaise(String(p.amount ?? ""));
        if (exact.ok && exact.paise !== null) todayCollectedPaise += exact.paise;
      }
    }
    totalPendingPaise += l.totalPayablePaise;

    const pDates = [b.promiseDate1, b.promiseDate2, b.promiseDate3].filter(Boolean);
    const hasLegacyPromise = pDates.some((d) => String(d).slice(0, 10) === todayIso);
    const listMatch = (b.promiseList || []).find(
      (p) => String(p.date || "").slice(0, 10) === todayIso && p.status !== "done"
    );
    if (hasLegacyPromise || listMatch) {
      todayPromises.push({
        borrowerId: String(b.id || ""),
        borrowerName: String(b.name || "ग्राहक"),
        note: String(listMatch?.note || "आज पैसे देण्याचे वचन")
      });
    }
  }

  const topOverdue = getOverdueBorrowersList(state.borrowers || [], ym, 1, null, hide).slice(0, 5);
  const isOnline = Boolean(state.ui?.isOnline ?? true);
  const syncStatusRaw = String(state.ui?.syncStatus || "").trim();
  const hasRemoteAck = isOnline && /synced|complete|ok|पूर्ण|सिंक/i.test(syncStatusRaw) && !/pending|error|offline|fail|अयशस्वी/i.test(syncStatusRaw);
  const syncNote = state.ui?.pendingOfflineCount
    ? `ऑफलाइन रांगेत ${state.ui.pendingOfflineCount} नोंदी सिंक होणे बाकी आहेत.`
    : !isOnline
      ? "अ‍ॅप ऑफलाइन आहे — सर्व्हर सिंक पुष्टी प्रलंबित आहे."
      : hasRemoteAck
        ? `सर्व्हर सिंक पुष्टीकृत (${syncStatusRaw}).`
        : "स्थानिक रांग रिकामी आहे, पण सर्व्हर सिंक पुष्टी प्रलंबित आहे.";

  const summaryMr =
    `${fmtYmMr(ym)} व्यवसाय आढावा (${todayIso}): ` +
    `सक्रिय खाती ${activeAccounts}, एकूण मुद्दल ${safeFmt(totalPrincipalPaise, hide)}, ` +
    `आजची प्रत्यक्ष वसुली (${todayIso}): ${safeFmt(todayCollectedPaise, hide)}, ` +
    `${fmtYmMr(ym)} महिन्याची एकूण जमा वसुली: ${safeFmt(totalCollectedPaise, hide)}, ` +
    `मासिक व्याज ${safeFmt(totalMonthlyInterestPaise, hide)}, ` +
    `एकूण बाकी ${safeFmt(totalPendingPaise, hide)}. ` +
    `आजच्या वचन तारखा: ${todayPromises.length}. ${syncNote}`;

  return {
    activeAccounts,
    totalPrincipalPaise,
    totalMonthlyInterestPaise,
    todayCollectedPaise,
    totalCollectedPaise,
    totalPendingPaise,
    todayPromises,
    topOverdue,
    summaryMr
  };
}

export function executeReadOnlyCommand(
  routed: RoutedIntent,
  state: Pick<AppState, "borrowers" | "activeYm" | "ui" | "profile">,
  todayIso: IsoDate = getIstTodayIso()
): AssistantResponse {
  const activeYm = state.activeYm || getIstCurrentYm();
  const hide = Boolean(state.ui?.hideAmounts);
  const bizName = String(state.profile?.bizName || "व्याज हिशोब वही");
  const base: Omit<AssistantResponse, "ok" | "replyMr" | "actions"> = {
    intent: routed.intent,
    asOfDate: todayIso,
    asOfYm: activeYm,
    pendingOfflineCount: Number(state.ui?.pendingOfflineCount || 0),
    isOnline: Boolean(state.ui?.isOnline ?? true),
    activeBorrowerId: routed.borrowerId,
    activeBorrowerName: routed.borrowerName,
    shouldOpenAccountId: null,
    needsDisambiguation: routed.needsDisambiguation
  };

  if (!routed.ok) {
    return {
      ...base,
      ok: false,
      replyMr: routed.blockedReason || "ही विनंती पूर्ण करता आली नाही.",
      actions: []
    };
  }

  if (routed.needsDisambiguation && routed.candidateBorrowers.length > 1) {
    const names = routed.candidateBorrowers.map((c) => c.name).join(", ");
    return {
      ...base,
      ok: true,
      replyMr: `या नावाचे एकापेक्षा जास्त ग्राहक सापडले (${names}). कृपया नेमके खाते निवडा:`,
      actions: routed.candidateBorrowers.map((c) => ({
        type: "select_borrower",
        labelMr: `${c.name}${c.mobile ? ` (${c.mobile})` : ""}`,
        borrowerId: c.id
      }))
    };
  }

  if (routed.validationErrors.length > 0 && (routed.requiresConfirmation || routed.intent === "PREVIEW_INTEREST_WAIVER")) {
    return { ...base, ok: false, replyMr: routed.validationErrors.join(" | "), actions: [] };
  }
  const borrower = routed.borrowerId
    ? (state.borrowers || []).find((b) => !b.isDeleted && String(b.id || "") === routed.borrowerId) ?? null
    : null;

  if (routed.intent === "DAILY_BRIEFING") {
    const brief = getDailyVasuliBriefing(state, todayIso);
    return {
      ...base,
      ok: true,
      replyMr: brief.summaryMr,
      actions: brief.topOverdue.slice(0, 3).map((o) => ({
        type: "open_account",
        labelMr: `${o.borrowerName} (${o.pendingMonthsCount} महिने बाकी)`,
        borrowerId: o.borrowerId
      }))
    };
  }

  if (routed.intent === "OVERDUE_LIST") {
    const minM = routed.minOverdueMonths ?? 1;
    const list = getOverdueBorrowersList(state.borrowers || [], activeYm, minM, routed.targetYear, hide);
    if (!list.length) {
      return {
        ...base,
        ok: true,
        replyMr: routed.targetYear
          ? `${routed.targetYear} या वर्षात कोणाचेही व्याज बाकी नाही.`
          : `${minM} किंवा त्यापेक्षा जास्त महिने बाकी असलेला कोणीही ग्राहक नाही.`,
        actions: []
      };
    }
    const topLines = list
      .slice(0, 8)
      .map((item, idx) => `${idx + 1}. ${item.borrowerName} — ${item.pendingMonthsCount} महिने (${item.monthsLabel}) | ${item.totalPendingText}`)
      .join("\n");
    return {
      ...base,
      ok: true,
      replyMr: `एकूण ${list.length} थकबाकीदार सापडले:\n${topLines}`,
      actions: list.slice(0, 4).map((item) => ({
        type: "open_account",
        labelMr: `${item.borrowerName} खाते उघडा`,
        borrowerId: item.borrowerId
      }))
    };
  }

  if (routed.intent === "AUDIT_CHECK") {
    const detail = inspectDuplicatePaymentsDetailed(state.borrowers || [], routed.targetYm);
    const vCount = detail.verifiedDuplicateIds.length;
    const sCount = detail.suspectedSameAmountDate.length;
    let replyMr: string;
    if (vCount === 0 && sCount === 0) {
      replyMr = "आर्थिक तपासणी पूर्ण: कोणतीही सत्यापित किंवा संभाव्य डुप्लिकेट जमा नोंद आढळली नाही.";
    } else {
      const parts: string[] = [];
      if (vCount > 0) {
        parts.push(
          `सत्यापित डुप्लिकेट ID (${vCount}): ` +
          detail.verifiedDuplicateIds.slice(0, 4).map((d) => `${d.borrowerName} [${d.txId} × ${d.count}]`).join("; ")
        );
      }
      if (sCount > 0) {
        parts.push(
          `संभाव्य समान तारीख/रक्कम नोंदी (${sCount} — तपासणी आवश्यक): ` +
          detail.suspectedSameAmountDate.slice(0, 4).map((d) => `${d.borrowerName} (${fmtYmMr(d.ym)}, ${d.date}, ₹${d.amount} × ${d.count})`).join("; ")
        );
      }
      parts.push("कोणतीही नोंद आपोआप हटवली जात नाही; कृपया स्वतः खाते तपासून खात्री करा.");
      replyMr = parts.join("\n");
    }
    const openTargets = detail.suspectedSameAmountDate.slice(0, 3);
    return {
      ...base,
      ok: true,
      replyMr,
      actions: openTargets.map((d) => ({
        type: "open_account",
        labelMr: `${d.borrowerName} तपासा`,
        borrowerId: d.borrowerId
      }))
    };
  }

  if (routed.intent === "BACKUP_STATUS") {
    const onlineTxt = base.isOnline ? "ऑनलाइन" : "ऑफलाइन";
    const rawSync = String(state.ui?.syncStatus || "").trim();
    const verifiedRemote = base.isOnline && base.pendingOfflineCount === 0 && /synced|complete|ok|पूर्ण|सिंक/i.test(rawSync) && !/pending|error|offline|fail/i.test(rawSync);
    const ackLabel = verifiedRemote
      ? `सर्व्हर सिंक पुष्टीकृत (${rawSync})`
      : base.pendingOfflineCount > 0
        ? `प्रलंबित ऑफलाइन रांग (${base.pendingOfflineCount} नोंदी)`
        : "सर्व्हर सिंक पुष्टी प्रलंबित / अपुष्ट (रांग रिकामी आहे पण ताजी पुष्टी नाही)";
    return {
      ...base,
      ok: true,
      replyMr: `सिंक व बॅकअप स्थिती: अ‍ॅप सध्या ${onlineTxt} आहे. ${ackLabel}. प्रलंबित ऑफलाइन नोंदी: ${base.pendingOfflineCount}.`,
      actions: []
    };
  }

  if (!borrower) {
    return {
      ...base,
      ok: false,
      replyMr: "कृपया ग्राहकाचे नाव स्पष्ट सांगा (उदा. 'रमेश पाटीलचे खाते उघड' किंवा 'आजची स्थिती सांग').",
      actions: []
    };
  }

  const bId = String(borrower.id || "");
  const bName = String(borrower.name || "ग्राहक");

  if (routed.intent === "PREVIEW_INTEREST_WAIVER" && routed.targetYm && routed.amountPaise !== null) {
    const preview = buildPaymentAdjustmentPreview({
      borrower, kind: "interest_waiver", targetYm: routed.targetYm, activeYm,
      amountPaise: routed.amountPaise, reason: "व्याज माफीचा काल्पनिक हिशोब", hideAmounts: hide
    });
    return { ...base, ok: preview.ok, replyMr: preview.summaryMr +
      "\nफक्त प्रिव्ह्यू: मंजुरीपूर्वी कोणतीही माफी जतन होत नाही. कोणतीही जमा किंवा मुद्दल बदललेले नाही.", actions: [] };
  }
  if (routed.intent === "CALL_BORROWER" || routed.intent === "WHATSAPP_REMINDER" || routed.intent === "SMS_REMINDER") {
    const kind = routed.intent === "CALL_BORROWER" ? "call" : routed.intent === "WHATSAPP_REMINDER" ? "whatsapp" : "sms";
    const comm = buildSafeCommunicationPreview(kind, borrower, activeYm, hide, bizName);
    if (!comm.ok) {
      return {
        ...base,
        ok: false,
        replyMr: comm.errorMr || "संपर्क माहिती उपलब्ध नाही.",
        communicationPreview: comm,
        actions: [{ type: "open_account", labelMr: `${bName} खाते उघडा`, borrowerId: bId }]
      };
    }
    return {
      ...base,
      ok: true,
      replyMr: `${comm.previewTitleMr}\n${comm.messageTextMr}`,
      communicationPreview: comm,
      actions: [
        {
          type: kind,
          labelMr: kind === "call" ? `📞 ${bName} ला कॉल करा` : kind === "whatsapp" ? "💬 व्हॉट्सअॅप पाठवा" : "✉️ ऑफलाइन SMS पाठवा",
          borrowerId: bId,
          uri: comm.uri
        }
      ]
    };
  }

  if (routed.intent === "CHECK_PENDING_MONTHS") {
    const rep = getBorrowerPendingMonthsReport(borrower, activeYm, hide);
    const commCall = buildSafeCommunicationPreview("call", borrower, activeYm, hide, bizName);
    const commWa = buildSafeCommunicationPreview("whatsapp", borrower, activeYm, hide, bizName);
    const actions: AssistantActionLink[] = [{ type: "open_account", labelMr: `${bName} खाते उघडा`, borrowerId: bId }];
    if (commCall.ok) actions.push({ type: "call", labelMr: "📞 कॉल करा", borrowerId: bId, uri: commCall.uri });
    if (commWa.ok) actions.push({ type: "whatsapp", labelMr: "💬 बाकी रिमाइंडर", borrowerId: bId, uri: commWa.uri });
    return {
      ...base,
      ok: true,
      replyMr: rep.summaryMr,
      pendingMonthsReport: rep,
      actions
    };
  }

  if (routed.intent === "CHECK_SPECIFIC_MONTH") {
    const targetYm = routed.targetYm || activeYm;
    const spec = getBorrowerSpecificMonthDetails(borrower, targetYm, hide);
    return {
      ...base,
      ok: true,
      replyMr: spec.summaryMr,
      specificMonthReport: spec,
      shouldOpenAccountId: bId,
      actions: [{ type: "open_account", labelMr: `${bName} (${spec.labelMr}) उघडा`, borrowerId: bId }]
    };
  }

  if (routed.intent === "OPEN_ACCOUNT") {
    const ledger = computeBorrowerLedger(borrower, activeYm);
    const pending = getBorrowerPendingMonthsReport(borrower, activeYm, hide);
    const guarantorTxt = borrower.guarantor ? ` | जामीनदार: ${borrower.guarantor}` : "";
    const replyMr =
      `${bName} खाते सारांश (${fmtYmMr(activeYm)}): ` +
      `मुद्दल ${safeFmt(ledger.principalPaise, hide)}, ` +
      `मासिक व्याज ${safeFmt(ledger.monthlyInterestPaise, hide)}, ` +
      `एकूण देय ${safeFmt(ledger.totalPayablePaise, hide)}${guarantorTxt}. ` +
      pending.summaryMr;
    return {
      ...base,
      ok: true,
      replyMr,
      pendingMonthsReport: pending,
      shouldOpenAccountId: bId,
      actions: [{ type: "open_account", labelMr: `${bName} खाते उघडा`, borrowerId: bId }]
    };
  }

  if (routed.intent === "OPEN_AND_COLLECT_PAYMENT" || routed.intent === "COLLECT_PAYMENT") {
    if (routed.validationErrors.length > 0 || routed.amountPaise === null) {
      return {
        ...base,
        ok: false,
        replyMr: routed.validationErrors.join(". ") || "जमा रक्कम स्पष्ट सांगा.",
        actions: []
      };
    }
    const ledgerMonth = routed.targetYm || activeYm;
    const ledger = computeBorrowerLedger(borrower, ledgerMonth);
    const warningsMr: string[] = [];
    if (ledger.isLocked && !hasInterestWaiver(borrower, ledgerMonth)) warningsMr.push(`${fmtYmMr(ledgerMonth)} हा महिना बंद/लॉक आहे; त्यात थेट बदल करता येणार नाही.`);
    if (ledger.isClosed) warningsMr.push("हे खाते आधीच बंद (Closed) आहे.");

    const postPaymentBreakdown = buildPostPaymentBreakdown(
      borrower,
      ledgerMonth,
      activeYm,
      routed.amountPaise,
      routed.paymentDate,
      hide
    );

    const preview: ActionPreviewCard = {
      kind: "collect_payment",
      borrowerId: bId,
      borrowerName: bName,
      docVersion: Number(borrower.docVersion || 0),
      openAccountFirst: routed.intent === "OPEN_AND_COLLECT_PAYMENT",
      ledgerMonth,
      ledgerMonthMr: fmtYmMr(ledgerMonth),
      paymentDate: routed.paymentDate,
      amountPaise: routed.amountPaise,
      amountText: safeFmt(routed.amountPaise, hide),
      currentPayablePaise: ledger.totalPayablePaise,
      projectedPayablePaise: postPaymentBreakdown.grandTotalPendingPaise,
      postPaymentBreakdown,
      isMonthLocked: ledger.isLocked && !hasInterestWaiver(borrower, ledgerMonth),
      isAccountClosed: ledger.isClosed,
      warningsMr,
      summaryMr:
        postPaymentBreakdown.previewSummaryMr +
        (warningsMr.length ? `\n⚠️ ${warningsMr.join(" ")}` : "\nखात्री करून '✅ हो, जतन करा' वर क्लिक करा."),
      requiresConfirmation: true
    };

    return {
      ...base,
      ok: true,
      replyMr: preview.summaryMr,
      shouldOpenAccountId: preview.openAccountFirst ? bId : null,
      actionPreview: preview,
      actions: warningsMr.length
        ? [{ type: "open_account", labelMr: `${bName} खाते पहा`, borrowerId: bId }]
        : [{ type: "confirm_action", labelMr: `✅ हो, ${preview.amountText} जमा करा`, borrowerId: bId }]
    };
  }

  return {
    ...base,
    ok: true,
    replyMr: `${bName} साठी प्रिव्ह्यू तयार आहे.`,
    actions: [{ type: "open_account", labelMr: `${bName} खाते उघडा`, borrowerId: bId }]
  };
}