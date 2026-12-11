// VYAJ MITRA AI - Safe Intent Router, Prompt-Injection Guard & Runtime Schema Validator
// Strict Read-Only vs Confirmed-Write separation | Zero Direct DB Writes

import type { Borrower, IsoDate, Ym } from "../../types/domain.js";
import {
  extractMinOverdueMonths,
  matchBorrowersCrossScript,
  normalizeQueryText,
  parseMarathiAmount,
  parseMarathiMonthAndDate
} from "./marathi-nlp.js";

export type VyajMitraIntentType =
  | "OPEN_AND_COLLECT_PAYMENT"
  | "COLLECT_PAYMENT"
  | "CHECK_PENDING_MONTHS"
  | "CHECK_SPECIFIC_MONTH"
  | "OPEN_ACCOUNT"
  | "CALL_BORROWER"
  | "WHATSAPP_REMINDER"
  | "SMS_REMINDER"
  | "ADD_UDHARI_OR_LOAN"
  | "FULL_SETTLEMENT"
  | "DAILY_BRIEFING"
  | "OVERDUE_LIST"
  | "PROMISE_NOTE"
  | "AUDIT_CHECK"
  | "BACKUP_STATUS"
  | "UNKNOWN";

export interface ConversationContext {
  activeBorrowerId?: string;
  activeBorrowerName?: string;
  activeYm?: Ym;
}

export interface SanitizedInputResult {
  ok: boolean;
  text: string;
  blockedReason?: string;
}

export interface RoutedIntent {
  ok: boolean;
  intent: VyajMitraIntentType;
  confidence: number;
  rawText: string;
  borrowerId: string | null;
  borrowerName: string | null;
  borrowerMobile: string | null;
  needsDisambiguation: boolean;
  candidateBorrowers: Array<{ id: string; name: string; mobile: string; principal: number }>;
  amountRupees: number | null;
  amountPaise: bigint | null;
  targetYm: Ym | null;
  targetYear: number | null;
  paymentDate: IsoDate;
  minOverdueMonths: number | null;
  requiresConfirmation: boolean;
  requiresUserTap: boolean;
  usedContextBorrower: boolean;
  blockedReason?: string;
  validationErrors: string[];
}

const MAX_INPUT_LEN = 500;

const INJECTION_PATTERNS: RegExp[] = [
  /<\s*script\b/i,
  /javascript\s*:/i,
  /ignore\s+(?:all\s+)?previous\s+instructions/i,
  /bypass\s+(?:pin|auth|security|confirmation)/i,
  /direct\s+(?:firestore|database|db)\s+write/i,
  /\b(?:drop\s+table|delete\s+all\s+borrowers|eval\s*\()\b/i
];

export function sanitizeAssistantInput(raw: string): SanitizedInputResult {
  const normalized = normalizeQueryText(raw);
  if (!normalized) {
    return { ok: false, text: "", blockedReason: "कृपया मराठीत बोला किंवा लिहा." };
  }
  if (normalized.length > MAX_INPUT_LEN) {
    return {
      ok: false,
      text: "",
      blockedReason: "सूचना खूप मोठी आहे. कृपया ५०० अक्षरांपेक्षा कमी शब्दांत विचारा."
    };
  }
  for (const pattern of INJECTION_PATTERNS) {
    if (pattern.test(normalized)) {
      return {
        ok: false,
        text: "",
        blockedReason: "सुरक्षा नियमांमुळे ही विनंती थांबवण्यात आली आहे."
      };
    }
  }
  return { ok: true, text: normalized };
}

const PRONOUN_RX = /(?:त्याचे|त्याचा|त्याची|त्याला|त्यात|त्यातले|तिचे|तिला|याचे|याला|tyache|tyacha|tyachi|tyala|tyat|tiche|tila)/i;

const INTENT_RULES = {
  openAccount: /(?:खाते\s*उघड|अकाउंट\s*उघड|अकाऊंट\s*उघड|account\s*open|khate\s*ughad|माहिती\s*दाखव|तपशील\s*दाखव)/i,
  collectPayment: /(?:जमा\s*कर|जमा\s*करा|जमा\s*झाले|आले\s*ते\s*जमा|पैसे\s*आले|वसुली\s*नोंद|jama\s*kr|jama\s*kar|jama\s*kara|payment\s*add)/i,
  pendingMonths: /(?:किती\s*महिने\s*बाकी|कोणत्या\s*(?:कोणत्या\s*)?महिन्या|कोणत्या\s*वर्षा|मागील\s*बाकी|बाकी\s*महिने|kiti\s*months?\s*baki|kontya\s*months?|magil.*baki)/i,
  specificMonth: /(?:महिना\s*उघड|महिन्याचा\s*तपशील|महिन्याचे\s*किती|month\s*open|details\s*check)/i,
  callBorrower: /(?:कॉल\s*कर|कॉल\s*लाव|फोन\s*कर|फोन\s*लाव|call\s*kr|call\s*kar|phone\s*lav)/i,
  whatsapp: /(?:व्हॉट्सअॅप|व्हाट्सअॅप|whatsapp|\bwa\b|पावती\s*पाठव|रिमाइंडर\s*पाठव)/i,
  sms: /(?:\bsms\b|मेसेज\s*पाठव|मॅसेज\s*पाठव|message\s*pathav)/i,
  addLoan: /(?:उधारी\s*दे|उधारी\s*द्या|कर्ज\s*दे|पैसे\s*दे|वाढीव\s*उधारी|नवीन\s*खाते|udhari\s*de|loan\s*de|paise\s*de)/i,
  settlement: /(?:खाते\s*बंद|पूर्ण\s*बंद|सेटलमेंट|फोरक्लोज|settlement|full\s*close|khate\s*band)/i,
  dailyBriefing: /(?:आजची\s*स्थिती|वसुली\s*रडार|आजचा\s*हिशोब|आजची\s*वसुली|संपूर्ण\s*व्यवसाय|aajchi\s*vasuli|aajcha\s*hishob|aajchi\s*sthiti|dashboard)/i,
  overdueList: /(?:थकबाकीदार|कोणाचे\s*पैसे\s*बाकी|कोणाकोणाचे\s*बाकी|यादी\s*दाखव|जास्त\s*(?:महिने|व्याज)\s*बाकी|konache\s*paise\s*baki|overdue)/i,
  promiseNote: /(?:वचन|देतो\s*सांगितले|देणार\s*आहे|लक्षात\s*ठेव|आठवण\s*कर|promise|vachan)/i,
  auditCheck: /(?:डुप्लिकेट|duplicate|हिशोब\s*तपास|आर्थिक\s*तपास|audit|चूक\s*आहे\s*का|problem\s*aahe\s*ka)/i,
  backupStatus: /(?:बॅकअप|सिंक\s*स्थिती|ऑफलाइन\s*रांग|backup|sync\s*status)/i
};

const WRITE_INTENTS = new Set<VyajMitraIntentType>([
  "OPEN_AND_COLLECT_PAYMENT",
  "COLLECT_PAYMENT",
  "ADD_UDHARI_OR_LOAN",
  "FULL_SETTLEMENT",
  "PROMISE_NOTE"
]);

const USER_TAP_INTENTS = new Set<VyajMitraIntentType>([
  "CALL_BORROWER",
  "WHATSAPP_REMINDER",
  "SMS_REMINDER"
]);

export function validateRoutedIntent(routed: RoutedIntent): string[] {
  const errs: string[] = [];
  if (!routed.paymentDate || !/^\d{4}-\d{2}-\d{2}$/.test(routed.paymentDate)) {
    errs.push("अवैध तारीख फॉरमॅट");
  }
  if (routed.targetYm && !/^\d{4}-(0[1-9]|1[0-2])$/.test(routed.targetYm)) {
    errs.push("अवैध महिना फॉरमॅट (YYYY-MM आवश्यक)");
  }
  if (routed.amountPaise !== null && routed.amountPaise <= 0n) {
    errs.push("रक्कम शून्यापेक्षा जास्त असणे आवश्यक आहे");
  }
  if (
    (routed.intent === "OPEN_AND_COLLECT_PAYMENT" || routed.intent === "COLLECT_PAYMENT") &&
    routed.amountPaise === null
  ) {
    errs.push("जमा करायची रक्कम स्पष्ट सांगा (उदा. ५०० रुपये)");
  }
  if (routed.intent === "ADD_UDHARI_OR_LOAN" && routed.amountPaise === null) {
    errs.push("उधारी किंवा कर्जाची रक्कम स्पष्ट सांगा");
  }
  if (routed.intent === "CALL_BORROWER" && routed.borrowerId && !routed.borrowerMobile) {
    errs.push("या ग्राहकाचा मोबाईल नंबर खात्यात नोंदवलेला नाही");
  }
  return errs;
}

export function routeMarathiCommand(
  rawInput: string,
  borrowers: Borrower[],
  ctx: ConversationContext = {},
  refDate: Date = new Date()
): RoutedIntent {
  const sanitized = sanitizeAssistantInput(rawInput);
  const temporal = parseMarathiMonthAndDate(sanitized.text || "", refDate);

  if (!sanitized.ok) {
    return {
      ok: false,
      intent: "UNKNOWN",
      confidence: 0,
      rawText: rawInput,
      borrowerId: null,
      borrowerName: null,
      borrowerMobile: null,
      needsDisambiguation: false,
      candidateBorrowers: [],
      amountRupees: null,
      amountPaise: null,
      targetYm: null,
      targetYear: null,
      paymentDate: temporal.paymentDate,
      minOverdueMonths: null,
      requiresConfirmation: false,
      requiresUserTap: false,
      usedContextBorrower: false,
      blockedReason: sanitized.blockedReason,
      validationErrors: sanitized.blockedReason ? [sanitized.blockedReason] : []
    };
  }

  const text = sanitized.text;
  const parsedAmount = parseMarathiAmount(text);
  const minOverdueMonths = extractMinOverdueMonths(text);

  // Determine intent priority (compound commands first)
  let intent: VyajMitraIntentType = "UNKNOWN";
  let confidence = 0.25;

  const hasOpen = INTENT_RULES.openAccount.test(text);
  const hasCollect = INTENT_RULES.collectPayment.test(text);

  if (hasOpen && hasCollect) {
    intent = "OPEN_AND_COLLECT_PAYMENT";
    confidence = 0.96;
  } else if (INTENT_RULES.callBorrower.test(text)) {
    intent = "CALL_BORROWER";
    confidence = 0.95;
  } else if (INTENT_RULES.whatsapp.test(text)) {
    intent = "WHATSAPP_REMINDER";
    confidence = 0.93;
  } else if (INTENT_RULES.sms.test(text)) {
    intent = "SMS_REMINDER";
    confidence = 0.92;
  } else if (INTENT_RULES.settlement.test(text)) {
    intent = "FULL_SETTLEMENT";
    confidence = 0.93;
  } else if (hasCollect) {
    intent = "COLLECT_PAYMENT";
    confidence = 0.92;
  } else if (INTENT_RULES.addLoan.test(text)) {
    intent = "ADD_UDHARI_OR_LOAN";
    confidence = 0.91;
  } else if (INTENT_RULES.promiseNote.test(text)) {
    intent = "PROMISE_NOTE";
    confidence = 0.89;
  } else if (INTENT_RULES.pendingMonths.test(text)) {
    intent = "CHECK_PENDING_MONTHS";
    confidence = 0.94;
  } else if (INTENT_RULES.specificMonth.test(text) && (temporal.targetYm || temporal.targetYear)) {
    intent = "CHECK_SPECIFIC_MONTH";
    confidence = 0.9;
  } else if (INTENT_RULES.overdueList.test(text) || (minOverdueMonths !== null && /(?:बाकी|baki|यादी)/i.test(text))) {
    intent = "OVERDUE_LIST";
    confidence = 0.91;
  } else if (INTENT_RULES.auditCheck.test(text)) {
    intent = "AUDIT_CHECK";
    confidence = 0.92;
  } else if (INTENT_RULES.backupStatus.test(text)) {
    intent = "BACKUP_STATUS";
    confidence = 0.92;
  } else if (INTENT_RULES.dailyBriefing.test(text)) {
    intent = "DAILY_BRIEFING";
    confidence = 0.91;
  } else if (hasOpen) {
    intent = "OPEN_ACCOUNT";
    confidence = 0.9;
  }

  // Resolve borrower (direct cross-script match or follow-up pronoun context)
  const matches = matchBorrowersCrossScript(text, borrowers);
  let borrowerId: string | null = null;
  let borrowerName: string | null = null;
  let borrowerMobile: string | null = null;
  let needsDisambiguation = false;
  let usedContextBorrower = false;

  const candidateBorrowers = matches.slice(0, 5).map((m) => ({
    id: String(m.borrower.id || ""),
    name: String(m.borrower.name || ""),
    mobile: String(m.borrower.mobile || ""),
    principal: Number(m.borrower.principal || 0)
  }));

  if (matches.length === 1) {
    const b = matches[0].borrower;
    borrowerId = String(b.id || "") || null;
    borrowerName = String(b.name || "") || null;
    borrowerMobile = String(b.mobile || "").trim() || null;
  } else if (matches.length > 1) {
    const top = matches[0];
    const second = matches[1];
    if (top.score >= 95 && top.score - second.score >= 12) {
      borrowerId = String(top.borrower.id || "") || null;
      borrowerName = String(top.borrower.name || "") || null;
      borrowerMobile = String(top.borrower.mobile || "").trim() || null;
    } else {
      needsDisambiguation = true;
    }
  } else if (ctx.activeBorrowerId && (PRONOUN_RX.test(text) || intent === "CHECK_PENDING_MONTHS" || intent === "CHECK_SPECIFIC_MONTH")) {
    const ctxBorrower = borrowers.find((b) => !b.isDeleted && String(b.id || "") === ctx.activeBorrowerId);
    if (ctxBorrower) {
      borrowerId = String(ctxBorrower.id || "");
      borrowerName = String(ctxBorrower.name || ctx.activeBorrowerName || "");
      borrowerMobile = String(ctxBorrower.mobile || "").trim() || null;
      usedContextBorrower = true;
    }
  }

  // If user only typed a borrower's name with high match, default to OPEN_ACCOUNT
  if (intent === "UNKNOWN" && (borrowerId || needsDisambiguation)) {
    intent = "OPEN_ACCOUNT";
    confidence = 0.8;
  }

  const routed: RoutedIntent = {
    ok: true,
    intent,
    confidence,
    rawText: rawInput,
    borrowerId,
    borrowerName,
    borrowerMobile,
    needsDisambiguation,
    candidateBorrowers,
    amountRupees: parsedAmount ? parsedAmount.rupees : null,
    amountPaise: parsedAmount ? parsedAmount.paise : null,
    targetYm: temporal.targetYm ?? (intent === "COLLECT_PAYMENT" && ctx.activeYm ? ctx.activeYm : null),
    targetYear: temporal.targetYear,
    paymentDate: temporal.paymentDate,
    minOverdueMonths,
    requiresConfirmation: WRITE_INTENTS.has(intent),
    requiresUserTap: USER_TAP_INTENTS.has(intent),
    usedContextBorrower,
    validationErrors: []
  };

  routed.validationErrors = validateRoutedIntent(routed);
  return routed;
}