// VYAJ MITRA AI - Safe Typo-Tolerant Intent Router, Prompt-Injection Guard & Runtime Schema Validator
// Supports Marathi, Roman Marathi, English & messy spelling mistakes | Strict Read-Only vs Confirmed-Write separation

import { getIstParts } from "../../core/ledger-v16.js";
import type { Borrower, IsoDate, Ym } from "../../types/domain.js";
import { extractIsolatedAmounts, parseStrictIsoDate } from "./money-and-dates.js";
import {
  extractMinOverdueMonths,
  getRomanTokens,
  hasAnyFuzzyKeyword,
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
  | "REDUCE_PRINCIPAL"
  | "DECREASE_PAYMENT"
  | "INCREASE_PAYMENT"
  | "REVERSE_PAYMENT"
  | "PREVIEW_INTEREST_WAIVER"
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
  promiseDate?: IsoDate | null;
  paymentMode?: "Cash" | "UPI" | "Bank";
  modeExplicitlySpecified?: boolean;
  needsDateClarification?: boolean;
  clarificationQuestionMr?: string;
  rejectedReason?: string;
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
    return { ok: false, text: "", blockedReason: "कृपया मराठी, Roman Marathi किंवा English मध्ये बोला किंवा लिहा." };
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

const PRONOUN_RX = /(?:त्याचे|त्याचा|त्याची|त्याला|त्यात|त्यातले|तिचे|तिला|याचे|याला|\btyach[aei]?\b|\btyala\b|\btyla\b|\btyat\b|\btich[ei]?\b|\btila\b|\bhis\b|\bher\b|\bhim\b|\btheir\b)/i;

const INTENT_RULES = {
  openAccount: /(?:खाते\s*उघड|अकाउंट\s*उघड|अकाऊंट\s*उघड|account\s*open|khate\s*ughad|माहिती\s*दाखव|तपशील\s*दाखव)/i,
  collectPayment: /(?:जमा\s*कर|जमा\s*करा|जमा\s*झाले|आले\s*ते\s*जमा|पैसे\s*आले|वसुली\s*नोंद|jama\s*kr|jama\s*kar|jama\s*kara|payment\s*add)/i,
  pendingMonths: /(?:बाकी\s*व्याज|व्याज\s*बाकी|baki\s*vyaj|vyaj\s*baki|किती\s*महिने\s*बाकी|कोणत्या\s*(?:कोणत्या\s*)?महिन्या|कोणत्या\s*वर्षा|मागील\s*बाकी|बाकी\s*महिने|kiti\s*months?\s*baki|kontya\s*months?|magil.*baki)/i,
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

const FUZZY_LEXICON = {
  open: ["open", "opan", "ughad", "account", "khate", "profile", "ledger"],
  collect: ["jama", "jma", "collect", "deposit", "received", "pay", "payment"],
  pending: ["baki", "bki", "pending", "due", "dues", "remaining", "balance", "unpaid"],
  monthWord: ["mahine", "mhne", "mnhine", "months", "month", "mnths", "varsh", "varshatle", "years"],
  call: ["call", "col", "cal", "phone", "fone", "dial", "ring"],
  whatsapp: ["whatsapp", "wa", "reminder", "receipt", "pavati"],
  sms: ["sms", "message", "meseg", "mesej", "mesaj", "msg", "text"],
  addLoan: ["udhari", "udari", "loan", "karja", "extra", "principal"],
  giveWord: ["de", "dya", "give", "add", "new", "navin", "vadhiv"],
  settlement: ["settlement", "foreclose", "close", "band", "bnd"],
  daily: ["dashboard", "briefing", "summary", "sthiti", "vasuli", "radar", "report", "status"],
  todayWord: ["aaj", "aajchi", "aajcha", "today", "tday", "business", "vyavsay"],
  overdueGroup: ["overdue", "thakbakidar", "konache", "list", "yadi", "defaulters", "whose", "who"],
  promise: ["promise", "vachan", "vchan", "deto", "denar"],
  audit: ["duplicate", "audit", "reconcile", "mismatch", "problem", "error", "chuka"],
  backup: ["backup", "sync", "synk", "offline", "queue"],
  detailWord: ["details", "check", "history", "dakhav", "show", "tell", "sanga", "sng", "kiti", "hisob"]
};

const WRITE_INTENTS = new Set<VyajMitraIntentType>([
  "OPEN_AND_COLLECT_PAYMENT",
  "COLLECT_PAYMENT",
  "ADD_UDHARI_OR_LOAN",
  "REDUCE_PRINCIPAL",
  "DECREASE_PAYMENT",
  "INCREASE_PAYMENT",
  "REVERSE_PAYMENT",
  "PREVIEW_INTEREST_WAIVER",
  "FULL_SETTLEMENT",
  "PROMISE_NOTE"
]);

const USER_TAP_INTENTS = new Set<VyajMitraIntentType>([
  "CALL_BORROWER",
  "WHATSAPP_REMINDER",
  "SMS_REMINDER"
]);

const NEGATION_WRITE_RX = /(?:नको|नका|नाही|\bnko\b|\bnot\b|करू\s*नको|करू\s*नका|देऊ\s*नको|देऊ\s*नका|जमा\s*नको|बंद\s*नको|\bnako\b|\bnaka\b|\bkaru\s+nako\b|\bkru\s+nko\b|\bmat\s+kar\b|\bdon'?t\b|\bdo\s+not\b|\bnever\b)/i;
const HYPOTHETICAL_WRITE_RX = /(?:^|\s)(?:(?:जर|समजा|उदाहरणार्थ)(?=\s|$)|\b(?:what\s+if|if\s+i|suppose|jar|samja)\b)/i;
const QUOTED_SPEECH_RX = /["“”'][^"“”']*(?:जमा|बंद|उधारी|jama|collect|pay|close)[^"“”']*["“”']/i;
const WRITE_VERB_PRESENT_RX = /(?:जमा|बंद\s*कर|उधारी|सेटलमेंट|jama|collect|deposit|settle|close\s*account)/i;

export function detectPaymentMode(text: string): { mode: "Cash" | "UPI" | "Bank"; explicit: boolean; ambiguous?: boolean } {
  const modes: Array<"UPI" | "Bank" | "Cash"> = [];
  if (/(?:\bupi\b|\bgpay\b|google\s*pay|phone\s*pe|\bpaytm\b|ऑनलाइन|यूपीआय|फोनपे|ऑनलाईन|\bonline\b)/i.test(text)) modes.push("UPI");
  if (/(?:\bbank\b|\bneft\b|\brtgs\b|\bimps\b|\bcheque\b|बँक|चेक)/i.test(text)) modes.push("Bank");
  if (/(?:\bcash\b|रोख|कॅश|नगद|हातात)/i.test(text)) modes.push("Cash");
  if (modes.length === 1) return { mode: modes[0], explicit: true };
  if (modes.length > 1) return { mode: "Cash", explicit: false, ambiguous: true };
  return { mode: "Cash", explicit: false };
}

export function validateRoutedIntent(routed: RoutedIntent): string[] {
  const errs: string[] = [];
  if (!routed.paymentDate || !parseStrictIsoDate(routed.paymentDate).ok) {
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
  if ((routed.intent === "ADD_UDHARI_OR_LOAN" || routed.intent === "REDUCE_PRINCIPAL") && routed.amountPaise === null) {
    errs.push("उधारी किंवा कर्जाची रक्कम स्पष्ट सांगा");
  }
  if (routed.intent === "DECREASE_PAYMENT" || routed.intent === "INCREASE_PAYMENT" || routed.intent === "REVERSE_PAYMENT") {
    if (!routed.targetYm) errs.push("पावती दुरुस्तीसाठी नेमका महिना आवश्यक आहे.");
    if (routed.intent !== "REVERSE_PAYMENT" && routed.amountPaise === null) errs.push("दुरुस्तीची रक्कम स्पष्ट सांगा.");
    if (routed.intent === "REVERSE_PAYMENT" && routed.amountPaise !== null) errs.push("पूर्ण पावती रद्द करायची की रक्कम कमी करायची ते स्पष्ट करा.");
  }
  if (routed.intent === "PREVIEW_INTEREST_WAIVER" && (!routed.targetYm || routed.amountPaise === null)) {
    errs.push("व्याज माफीचा नेमका महिना व रक्कम स्पष्ट करा.");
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
  const romanTokens = getRomanTokens(text);
  const isoAmount = extractIsolatedAmounts(text);
  const parsedAmount = isoAmount.ok && isoAmount.amount
    ? { rupees: isoAmount.amount.safeLegacyRupees, paise: isoAmount.amount.paise, matchedText: isoAmount.amount.matchedText }
    : parseMarathiAmount(text);
  const detectedMode = detectPaymentMode(text);
  const minOverdueMonths = extractMinOverdueMonths(text);

  // Resolve borrower first so group queries vs single-borrower queries disambiguate cleanly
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
  }

  const hasBorrowerInQuery = Boolean(borrowerId || needsDisambiguation);
  const hasPronoun = PRONOUN_RX.test(text);

  // Fuzzy + Regex signal detection (handles Marathi, Roman Marathi, English & spelling mistakes)
  const hasOpen =
    INTENT_RULES.openAccount.test(text) ||
    hasAnyFuzzyKeyword(romanTokens, ["open", "opan", "ughad", "account", "khate"]);

  const hasCollect =
    INTENT_RULES.collectPayment.test(text) ||
    hasAnyFuzzyKeyword(romanTokens, ["jama", "jma", "collect", "deposit", "received"]) ||
    (hasAnyFuzzyKeyword(romanTokens, ["payment", "pay"]) && parsedAmount !== null);

  const hasCall =
    INTENT_RULES.callBorrower.test(text) ||
    hasAnyFuzzyKeyword(romanTokens, FUZZY_LEXICON.call);

  const hasWhatsapp =
    INTENT_RULES.whatsapp.test(text) ||
    hasAnyFuzzyKeyword(romanTokens, FUZZY_LEXICON.whatsapp);

  const hasSms =
    INTENT_RULES.sms.test(text) ||
    hasAnyFuzzyKeyword(romanTokens, FUZZY_LEXICON.sms);

  const hasExplicitBand = romanTokens.some((t) => t === "band" || t === "bnd" || t === "banda" || t === "bandh");
  const hasSettlement =
    INTENT_RULES.settlement.test(text) ||
    hasAnyFuzzyKeyword(romanTokens, ["settlement", "foreclose"]) ||
    ((hasExplicitBand || hasAnyFuzzyKeyword(romanTokens, ["close"])) &&
      !hasCollect &&
      (hasOpen || hasBorrowerInQuery || hasPronoun));

  // Financial direction must be explicit; a noun plus an amount is not an instruction to lend.
  const principalWord = /(?:मुद्दल|मूळ\s*रक्कम|\b(?:principal|mudd?al|mudul)\b)/i.test(text);
  const reduction = /(?:कमी|कपात|घटव|वजा|परतफेड|\b(?:kami|kmi|kapaat|kapat|vaja|reduce|decrease|subtract|repay|repayment|deduct|minus)\b)/i.test(text);
  const increase = /(?:वाढव|वाढीव|\b(?:vadhav|vadhva|increase|extra|additional|navin|new)\b)/i.test(text);
  const correction = /(?:दुरुस्त|बदल|रद्द|माफ|माफी|हटव|चूक|\b(?:correct|correction|edit|change|adjust|reverse|reversal|cancel|undo|waive|waiver|maf|maaf|radd|delete|durusti|badal)\b)/i.test(text);
  const explicitLoan = /(?:उधारी\s*(?:दे|द्या)|कर्ज\s*(?:दे|द्या)|वाढीव\s*उधारी|\b(?:udhari|udari|udhaari|loan|karja)\s+(?:de|dya|give)\b|\b(?:extra|additional|new|navin)\s+(?:loan|udhari|udari)\b)/i.test(text);
  const hasAddLoan = !reduction && !correction && (explicitLoan || (principalWord && increase && !hasCollect));
  const hasPrincipalReduction = principalWord && reduction && !increase && !correction && !hasCollect;
  const receiptWord = /(?:जमा|पावती|\b(?:jama|jma|payment|receipt|pavati)\b)/i.test(text);
  const reverse = /(?:रद्द|\b(?:radd|reverse|reversal|cancel|undo)\b)/i.test(text);
  const waiver = /(?:माफ|माफी|\b(?:maf|maaf|waive|waiver)\b)/i.test(text);
  const explicitCorrectionMonth = /(?:महिन|\b(?:month|moth[a]?|mahina|mahine|mnth)\b|[0-9]{4}-[0-9]{2})/i.test(text) || Boolean(temporal.targetYm);
  const increaseReceipt = /(?:वाढव|\b(?:vadhav|vadhva|increase)\b)/i.test(text);
  const waiverPreview = waiver && /(?:व्याज|\b(?:vyaj|interest|vayaj)\b)/i.test(text) && !receiptWord && !principalWord && explicitCorrectionMonth;
  const receiptAdjustment = receiptWord && !principalWord && !waiver && !explicitLoan &&
    explicitCorrectionMonth && !(reduction && increase) &&
    (reverse ? "REVERSE_PAYMENT" : reduction ? "DECREASE_PAYMENT" : increaseReceipt ? "INCREASE_PAYMENT" : null);


  const hasPromise =
    INTENT_RULES.promiseNote.test(text) ||
    hasAnyFuzzyKeyword(romanTokens, FUZZY_LEXICON.promise);

  const hasAudit =
    INTENT_RULES.auditCheck.test(text) ||
    hasAnyFuzzyKeyword(romanTokens, FUZZY_LEXICON.audit);

  const hasBackup =
    INTENT_RULES.backupStatus.test(text) ||
    hasAnyFuzzyKeyword(romanTokens, FUZZY_LEXICON.backup);

  const hasExplicitGroupOverdue =
    !hasBorrowerInQuery &&
    (minOverdueMonths !== null ||
      INTENT_RULES.overdueList.test(text) ||
      /(?:थकबाकीदार|यादी|ज्यांचे|कोणाचे|कोणाकोणाचे|overdue|defaulters|list|yadi)/i.test(text));

  const hasOverdueGroup =
    hasExplicitGroupOverdue ||
    INTENT_RULES.overdueList.test(text) ||
    hasAnyFuzzyKeyword(romanTokens, FUZZY_LEXICON.overdueGroup) ||
    (minOverdueMonths !== null && !hasBorrowerInQuery && !hasPronoun);

  const hasExplicitPendingMonthPhrase =
    /(?:कोणते|कोणकोणते|किती)\s*(?:महिने|महिना)/u.test(text) ||
    /(?:महिने|महिन्यांचे|महिन्याचं|महिन्याचे|महिन्यांची|महिन्यांचीच|महिना)\s*(?:बाकी|थकीत|शिल्लक|प्रलंबित)/u.test(text);

  const hasPendingSignal =
    hasExplicitPendingMonthPhrase ||
    ((hasBorrowerInQuery || hasPronoun) &&
      /(?:बाकी\s*व्याज|व्याज\s*बाकी|baki\s*vyaj|vyaj\s*baki)/i.test(text)) ||
    INTENT_RULES.pendingMonths.test(text) ||
    (hasAnyFuzzyKeyword(romanTokens, FUZZY_LEXICON.pending) &&
      (hasAnyFuzzyKeyword(romanTokens, FUZZY_LEXICON.monthWord) || hasBorrowerInQuery || hasPronoun));

  const hasSpecificMonthSignal =
    Boolean(temporal.targetYm) &&
    (INTENT_RULES.specificMonth.test(text) ||
      hasAnyFuzzyKeyword(romanTokens, FUZZY_LEXICON.detailWord) ||
      hasOpen ||
      hasBorrowerInQuery);

  const hasDailyBriefing =
    INTENT_RULES.dailyBriefing.test(text) ||
    hasAnyFuzzyKeyword(romanTokens, ["dashboard", "briefing", "summary", "vasuli", "radar"]) ||
    (hasAnyFuzzyKeyword(romanTokens, FUZZY_LEXICON.daily) &&
      (hasAnyFuzzyKeyword(romanTokens, FUZZY_LEXICON.todayWord) || !hasBorrowerInQuery));

  // Intent priority resolution
  let intent: VyajMitraIntentType = "UNKNOWN";
  let confidence = 0.25;

  if (waiverPreview) {
    intent = "PREVIEW_INTEREST_WAIVER";
    confidence = 0.9;
  } else if (receiptAdjustment) {
    intent = receiptAdjustment;
    confidence = 0.9;
  } else if (hasPrincipalReduction) {
    intent = "REDUCE_PRINCIPAL";
    confidence = 0.9;
  } else if (hasOpen && hasCollect) {
    intent = "OPEN_AND_COLLECT_PAYMENT";
    confidence = 0.96;
  } else if (hasCall) {
    intent = "CALL_BORROWER";
    confidence = 0.95;
  } else if (hasSms && !/(?:whatsapp|watsap|whtsap|whatsap|\bwp\b|व्हॉट्स|वॉट्स)/i.test(text)) {
    intent = "SMS_REMINDER";
    confidence = 0.92;
  } else if (hasWhatsapp) {
    intent = "WHATSAPP_REMINDER";
    confidence = 0.93;
  } else if (hasSms) {
    intent = "SMS_REMINDER";
    confidence = 0.92;
  } else if (hasSettlement) {
    intent = "FULL_SETTLEMENT";
    confidence = 0.93;
  } else if (hasCollect) {
    intent = "COLLECT_PAYMENT";
    confidence = 0.92;
  } else if (hasAddLoan) {
    intent = "ADD_UDHARI_OR_LOAN";
    confidence = 0.91;
  } else if (hasPromise) {
    intent = "PROMISE_NOTE";
    confidence = 0.89;
  } else if (hasAudit) {
    intent = "AUDIT_CHECK";
    confidence = 0.92;
  } else if (hasBackup) {
    intent = "BACKUP_STATUS";
    confidence = 0.92;
  } else if (hasExplicitGroupOverdue) {
    intent = "OVERDUE_LIST";
    confidence = 0.92;
  } else if (hasOverdueGroup && !hasBorrowerInQuery && !hasPronoun && !hasExplicitPendingMonthPhrase) {
    intent = "OVERDUE_LIST";
    confidence = 0.91;
  } else if (hasPendingSignal && !temporal.targetYm) {
    intent = "CHECK_PENDING_MONTHS";
    confidence = 0.93;
  } else if (hasSpecificMonthSignal) {
    intent = "CHECK_SPECIFIC_MONTH";
    confidence = 0.9;
  } else if (hasPendingSignal) {
    intent = "CHECK_PENDING_MONTHS";
    confidence = 0.91;
  } else if (hasOverdueGroup) {
    intent = "OVERDUE_LIST";
    confidence = 0.89;
  } else if (hasDailyBriefing) {
    intent = "DAILY_BRIEFING";
    confidence = 0.9;
  } else if (hasOpen) {
    intent = "OPEN_ACCOUNT";
    confidence = 0.9;
  }

  // Context fallback for follow-up commands ("tyla col kr", "his pending months", "call him")
  if (!borrowerId && !needsDisambiguation && ctx.activeBorrowerId) {
    const needsBorrowerContext =
      hasPronoun ||
      intent === "CHECK_PENDING_MONTHS" ||
      intent === "CHECK_SPECIFIC_MONTH" ||
      intent === "CALL_BORROWER" ||
      intent === "WHATSAPP_REMINDER" ||
      intent === "SMS_REMINDER";

    if (needsBorrowerContext) {
      const ctxBorrower = borrowers.find((b) => !b.isDeleted && String(b.id || "") === ctx.activeBorrowerId);
      if (ctxBorrower) {
        borrowerId = String(ctxBorrower.id || "");
        borrowerName = String(ctxBorrower.name || ctx.activeBorrowerName || "");
        borrowerMobile = String(ctxBorrower.mobile || "").trim() || null;
        usedContextBorrower = true;
      }
    }
  }

  // If user only typed a borrower's name with high match, default to OPEN_ACCOUNT
  if (intent === "UNKNOWN" && (borrowerId || needsDisambiguation)) {
    intent = "OPEN_ACCOUNT";
    confidence = 0.8;
  }

  // 003 (P0): Reject negative, hypothetical, or quoted financial write commands
  const isStrictFinancialWrite =
    intent === "OPEN_AND_COLLECT_PAYMENT" ||
    intent === "COLLECT_PAYMENT" ||
    intent === "ADD_UDHARI_OR_LOAN" ||
    intent === "REDUCE_PRINCIPAL" ||
    intent === "DECREASE_PAYMENT" || intent === "INCREASE_PAYMENT" || intent === "REVERSE_PAYMENT" ||
    intent === "PREVIEW_INTEREST_WAIVER" || intent === "FULL_SETTLEMENT";

  const hasWriteFraming = isStrictFinancialWrite || WRITE_VERB_PRESENT_RX.test(rawInput);
  let blockedWriteReason: string | undefined;
  if (hasWriteFraming) {
    if (NEGATION_WRITE_RX.test(rawInput) || NEGATION_WRITE_RX.test(text)) {
      blockedWriteReason = "नकारात्मक सूचना आढळली (उदा. 'नको' / 'don't'). आर्थिक नोंद थांबवली आहे.";
    } else if (isStrictFinancialWrite && /(?:[?？]|(?:^|\s)(?:का|ka|whether|should|did|has|was|झाले|झाली|झाला)\s*\??$)/iu.test(text)) {
      blockedWriteReason = "हा प्रश्न दिसतो. कोणतीही नोंद केली नाही. खाते तपासण्यासाठी ग्राहकाचे नाव व महिना सांगा.";
    } else if (HYPOTHETICAL_WRITE_RX.test(rawInput) || HYPOTHETICAL_WRITE_RX.test(text)) {
      blockedWriteReason = "ही काल्पनिक/उदाहरणार्थ (hypothetical) सूचना आहे. प्रत्यक्ष आर्थिक नोंद केली जाणार नाही.";
    } else if (QUOTED_SPEECH_RX.test(rawInput)) {
      blockedWriteReason = "अवतरण चिन्हांतील (quoted) मजकुरावरून थेट आर्थिक नोंद केली जात नाही. कृपया स्पष्ट आदेश द्या.";
    }
  }

  const setPayment = /(?:जमा\s+(?:रक्कम\s+)?[०-९0-9]|\b(?:jama|jma|payment)\s+(?:amount\s+)?[0-9])/i.test(text) &&
    /(?:कर(?:ा)?$|\b(?:kar|kr|set)\b)/i.test(text);
  if (!blockedWriteReason && !receiptAdjustment && !waiverPreview && (parsedAmount !== null || hasWriteFraming) &&
      (setPayment || correction || (reduction && !hasPrincipalReduction) || (increase && hasCollect) || (principalWord && hasCollect))) {
    blockedWriteReason = "जमा, मुद्दल, व्याज किंवा पावती दुरुस्ती यापैकी नेमकी कृती स्पष्ट करा. चुकीची आर्थिक नोंद टाळण्यासाठी कोणताही बदल केला नाही. पावती दुरुस्तीसाठी मूळ पावती निवडा.";
  }
  if (!blockedWriteReason && principalWord && parsedAmount !== null && !hasPrincipalReduction && !hasAddLoan) {
    blockedWriteReason = "मुद्दल वाढवायचे, कमी करायचे की फक्त तपासायचे? कृपया स्पष्ट करा.";
  }
  // A write may never auto-select one of multiple fuzzy matches.
  if (WRITE_INTENTS.has(intent) && matches.length > 1) {
    needsDisambiguation = true;
    borrowerId = borrowerName = borrowerMobile = null;
  }
  const ist = getIstParts(refDate);
  const resolvedYm = temporal.targetYm;
  const futureMonth = /(?:पुढ(?:च्या|चा|ील)\s*(?:महिन|मंथ|मंच)|\b(?:next|pudh?ch(?:a|ya)|pudhil)\s+(?:month|mahina|mahine|mnth)\b)/i.test(text);
  if (!blockedWriteReason && waiverPreview && (detectedMode.explicit || hasCollect || reverse || increase || explicitLoan ||
      !/(?:माफ\s*कर|\b(?:maaf|maf)\s+(?:kar|kr|kara)\b|\bwaive\b)/i.test(text))) {
    blockedWriteReason = "माफीसाठी स्पष्ट आदेश द्या. उदाहरण: रमेशचे या महिन्याचे ५०० रुपये व्याज माफ कर.";
  }
  if (!blockedWriteReason && isStrictFinancialWrite && detectedMode.ambiguous) {
    blockedWriteReason = "एकच माध्यम निवडा — Cash, UPI किंवा Bank.";
  }
  if (!blockedWriteReason && temporal.needsDateClarification && (WRITE_INTENTS.has(intent) || !temporal.relativeLabel)) {
    blockedWriteReason = temporal.clarificationQuestionMr;
  }
  if (!blockedWriteReason && isStrictFinancialWrite && (temporal.paymentDate > ist.isoDate ||
      futureMonth || (resolvedYm && resolvedYm > ist.ym) ||
      (!resolvedYm && ctx.activeYm && ctx.activeYm > ist.ym && hasCollect))) {
    blockedWriteReason = "भविष्यातील जमा/कर्ज प्रत्यक्ष नोंदवता येत नाही. वचन नोंद वापरा.";
  }
  if (!blockedWriteReason && isStrictFinancialWrite && !resolvedYm &&
      /(?:\b(?:month|mnth|mahina|mahine)\b|महिन)/i.test(text)) {
    blockedWriteReason = "हिशोबाचा महिना स्पष्ट सांगा. उदाहरणार्थ या महिन्यात किंवा नोव्हेंबर २०२५.";
  }
  const routed: RoutedIntent = {
    ok: !blockedWriteReason,
    intent: blockedWriteReason ? "UNKNOWN" : intent,
    confidence: blockedWriteReason ? 0 : confidence,
    rawText: rawInput,
    borrowerId,
    borrowerName,
    borrowerMobile,
    needsDisambiguation,
    candidateBorrowers,
    amountRupees: parsedAmount ? parsedAmount.rupees : null,
    amountPaise: parsedAmount ? parsedAmount.paise : null,
    targetYm: blockedWriteReason ? null : resolvedYm ?? ((intent === "COLLECT_PAYMENT" || intent === "OPEN_AND_COLLECT_PAYMENT") ? ctx.activeYm ?? getIstParts(refDate).ym : null),
    targetYear: temporal.targetYear,
    paymentDate: temporal.paymentDate,
    promiseDate: temporal.promiseDate ?? null,
    paymentMode: detectedMode.mode,
    modeExplicitlySpecified: detectedMode.explicit,
    needsDateClarification: temporal.needsDateClarification,
    clarificationQuestionMr: temporal.clarificationQuestionMr,
    minOverdueMonths,
    requiresConfirmation: blockedWriteReason ? false : WRITE_INTENTS.has(intent),
    requiresUserTap: blockedWriteReason ? false : USER_TAP_INTENTS.has(intent),
    usedContextBorrower,
    blockedReason: blockedWriteReason,
    rejectedReason: blockedWriteReason,
    validationErrors: []
  };

  const errs = validateRoutedIntent(routed);
  if (blockedWriteReason) errs.push(blockedWriteReason);
  if (temporal.dateErrors?.length) errs.push(...temporal.dateErrors);
  if (!isoAmount.ok && isoAmount.errorMr && WRITE_INTENTS.has(intent)) errs.push(isoAmount.errorMr);
  if (temporal.needsDateClarification && WRITE_INTENTS.has(intent) && temporal.clarificationQuestionMr) {
    errs.push(temporal.clarificationQuestionMr);
  }
  routed.validationErrors = errs;
  return routed;
}