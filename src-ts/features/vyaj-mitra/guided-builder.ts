// VYAJ MITRA AI X - Phase 2: Guided Command Builder (F16)
// Discoverable Marathi/Roman actions, dynamic borrower/date/amount/mode chips & editable command preview

import {
  computeBorrowerLedger,
  fmtYmMr,
  formatPaiseInr,
  getIstCurrentYm,
  getIstTodayIso
} from "../../core/ledger-v16.js";
import type { Borrower, IsoDate, Ym } from "../../types/domain.js";
import { getCapabilityByToolId } from "./capability-registry.js";

export interface GuidedActionTemplate {
  readonly id: string;
  readonly toolId: string;
  readonly groupMr: string;
  readonly labelMr: string;
  readonly exampleMr: string;
  readonly exampleRoman: string;
  readonly needsBorrower: boolean;
  readonly needsAmount: boolean;
  readonly needsMode: boolean;
}

export interface GuidedChip {
  id: string;
  labelMr: string;
  value: string;
  hintMr?: string;
}

export interface GuidedBuilderSuggestionPack {
  templates: readonly GuidedActionTemplate[];
  borrowerChips: GuidedChip[];
  amountChips: GuidedChip[];
  dateChips: GuidedChip[];
  modeChips: GuidedChip[];
}

export interface GuidedCommandDraft {
  templateId: string;
  borrowerName?: string;
  ledgerMonth?: Ym;
  amountRupees?: string;
  paymentDate?: IsoDate;
  paymentMode?: "Cash" | "UPI" | "Bank";
  note?: string;
}

export interface GuidedCommandResult {
  ok: boolean;
  commandTextMr: string;
  previewSummaryMr: string;
  missingFieldsMr: string[];
}

export const GUIDED_ACTION_TEMPLATES: readonly GuidedActionTemplate[] = Object.freeze([
  {
    id: "collect_interest",
    toolId: "payment.create",
    groupMr: "वसुली / जमा",
    labelMr: "💰 व्याज जमा करा",
    exampleMr: "रमेश पाटीलचे या महिन्याचे ५०० यूपीआय जमा कर",
    exampleRoman: "ramesh patil che ya month 500 upi jama kar",
    needsBorrower: true,
    needsAmount: true,
    needsMode: true
  },
  {
    id: "check_pending",
    toolId: "dashboard.audit",
    groupMr: "खाते व बाकी तपासणी",
    labelMr: "📋 बाकी महिने पहा",
    exampleMr: "रमेश पाटीलचे किती महिने बाकी आहेत?",
    exampleRoman: "ramesh patil che kiti mahine baki ahet",
    needsBorrower: true,
    needsAmount: false,
    needsMode: false
  },
  {
    id: "whatsapp_reminder",
    toolId: "reports.comms",
    groupMr: "संपर्क व रिमाइंडर",
    labelMr: "💬 WhatsApp रिमाइंडर",
    exampleMr: "रमेश पाटीलला व्हॉट्सअॅप पाठव",
    exampleRoman: "ramesh patil la whatsapp pathav",
    needsBorrower: true,
    needsAmount: false,
    needsMode: false
  },
  {
    id: "daily_briefing",
    toolId: "dashboard.audit",
    groupMr: "अहवाल व तपासणी",
    labelMr: "📊 आजचा व्यवसाय आढावा",
    exampleMr: "आजची स्थिती सांग",
    exampleRoman: "aajchi sthiti sang",
    needsBorrower: false,
    needsAmount: false,
    needsMode: false
  },
  {
    id: "overdue_list",
    toolId: "dashboard.audit",
    groupMr: "अहवाल व तपासणी",
    labelMr: "⚠️ थकबाकीदार यादी",
    exampleMr: "३ महिन्यांपेक्षा जास्त बाकी यादी दाखव",
    exampleRoman: "3 mahinyapeksha jast baki yadi dakhav",
    needsBorrower: false,
    needsAmount: false,
    needsMode: false
  },
  {
    id: "add_principal",
    toolId: "principal.increase",
    groupMr: "सुधारणा व सेटलमेंट",
    labelMr: "➕ वाढीव उधारी / मुद्दल",
    exampleMr: "रमेश पाटीलला ५००० वाढीव उधारी द्या",
    exampleRoman: "ramesh patil la 5000 udhari de",
    needsBorrower: true,
    needsAmount: true,
    needsMode: false
  },
  {
    id: "save_promise",
    toolId: "account.guarantor_promise",
    groupMr: "संपर्क व रिमाइंडर",
    labelMr: "📅 वचन तारीख नोंदवा",
    exampleMr: "रमेश उद्या पैसे देणार आहे वचन नोंदव",
    exampleRoman: "ramesh udya paise denar aahe vachan nondav",
    needsBorrower: true,
    needsAmount: false,
    needsMode: false
  },
  {
    id: "duplicate_audit",
    toolId: "dashboard.audit",
    groupMr: "अहवाल व तपासणी",
    labelMr: "🔍 डुप्लिकेट तपासणी",
    exampleMr: "डुप्लिकेट तपास कर",
    exampleRoman: "duplicate tapas kar",
    needsBorrower: false,
    needsAmount: false,
    needsMode: false
  }
]);

export function buildGuidedSuggestions(
  borrowers: Borrower[],
  activeYm: Ym = getIstCurrentYm(),
  selectedBorrowerId?: string,
  hideAmounts = false
): GuidedBuilderSuggestionPack {
  const activeBorrowers = (borrowers || []).filter((b) => !b.isDeleted && b.accountStatus !== "closed");
  const scored = activeBorrowers
    .map((b) => {
      const l = computeBorrowerLedger(b, activeYm);
      return { borrower: b, duePaise: l.totalPayablePaise, monthlyPaise: l.monthlyInterestPaise };
    })
    .sort((a, b) => (a.duePaise < b.duePaise ? 1 : a.duePaise > b.duePaise ? -1 : 0));

  const borrowerChips: GuidedChip[] = scored.slice(0, 8).map((item) => ({
    id: String(item.borrower.id || ""),
    labelMr: String(item.borrower.name || "ग्राहक"),
    value: String(item.borrower.name || ""),
    hintMr: formatPaiseInr(item.duePaise, false, hideAmounts)
  }));

  const selected = selectedBorrowerId
    ? scored.find((s) => String(s.borrower.id || "") === selectedBorrowerId)
    : scored[0];

  const amountChips: GuidedChip[] = [];
  if (selected && selected.monthlyPaise > 0n) {
    const monthlyRs = (selected.monthlyPaise / 100n).toString();
    amountChips.push({
      id: "amt_monthly",
      labelMr: `मासिक व्याज (${formatPaiseInr(selected.monthlyPaise, false, hideAmounts)})`,
      value: monthlyRs
    });
  }
  if (selected && selected.duePaise > 0n && selected.duePaise !== selected.monthlyPaise) {
    const dueRs = (selected.duePaise / 100n).toString();
    amountChips.push({
      id: "amt_total",
      labelMr: `एकूण बाकी (${formatPaiseInr(selected.duePaise, false, hideAmounts)})`,
      value: dueRs
    });
  }
  for (const preset of ["500", "1000", "2000", "5000"]) {
    amountChips.push({ id: `amt_${preset}`, labelMr: `₹${preset}`, value: preset });
  }

  const today = getIstTodayIso();
  const dateChips: GuidedChip[] = [
    { id: "date_today", labelMr: `आज (${today})`, value: today },
    { id: "date_this_ym", labelMr: `या महिन्याचा (${fmtYmMr(activeYm)})`, value: activeYm }
  ];

  const modeChips: GuidedChip[] = [
    { id: "mode_cash", labelMr: "💵 रोख (Cash)", value: "Cash" },
    { id: "mode_upi", labelMr: "📱 UPI", value: "UPI" },
    { id: "mode_bank", labelMr: "🏦 बँक (Bank)", value: "Bank" }
  ];

  return {
    templates: GUIDED_ACTION_TEMPLATES,
    borrowerChips,
    amountChips,
    dateChips,
    modeChips
  };
}

export function assembleGuidedCommand(draft: GuidedCommandDraft): GuidedCommandResult {
  const tpl = GUIDED_ACTION_TEMPLATES.find((t) => t.id === draft.templateId);
  if (!tpl) {
    return {
      ok: false,
      commandTextMr: "",
      previewSummaryMr: "अज्ञात कमांड टेम्पलेट.",
      missingFieldsMr: ["templateId"]
    };
  }

  const missing: string[] = [];
  const bName = String(draft.borrowerName || "").trim();
  const amt = String(draft.amountRupees || "").trim();
  const mode = draft.paymentMode || "Cash";

  if (tpl.needsBorrower && !bName) missing.push("ग्राहकाचे नाव");
  if (tpl.needsAmount && !amt) missing.push("रक्कम");

  if (missing.length > 0) {
    return {
      ok: false,
      commandTextMr: "",
      previewSummaryMr: `कृपया खालील माहिती निवडा: ${missing.join(", ")}`,
      missingFieldsMr: missing
    };
  }

  const ymText = draft.ledgerMonth ? fmtYmMr(draft.ledgerMonth) : "या महिन्याचे";
  let commandTextMr = tpl.exampleMr;
  if (tpl.id === "collect_interest") {
    commandTextMr = `${bName} चे ${ymText} ₹${amt} ${mode} जमा कर`;
  } else if (tpl.id === "check_pending") {
    commandTextMr = `${bName} चे किती महिने बाकी आहेत?`;
  } else if (tpl.id === "whatsapp_reminder") {
    commandTextMr = `${bName} ला व्हॉट्सअॅप पाठव`;
  } else if (tpl.id === "add_principal") {
    commandTextMr = `${bName} ला ₹${amt} वाढीव उधारी द्या`;
  } else if (tpl.id === "save_promise") {
    commandTextMr = `${bName} ${draft.paymentDate || "उद्या"} पैसे देणार आहे वचन नोंदव`;
  }

  const cap = getCapabilityByToolId(tpl.toolId);
  const previewSummaryMr = `${cap?.titleMr || tpl.labelMr}: ${commandTextMr}`;

  return {
    ok: true,
    commandTextMr,
    previewSummaryMr,
    missingFieldsMr: []
  };
}