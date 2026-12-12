// VYAJ MITRA AI X - Phase 1A: Exact BigInt Paise Parser, Strict Gregorian/IST Calendar & Span-Isolated Amount Extractor
// Covers Master PDF: 001 (P0), N08 (P0), N09 (P1), N10 (P0) | Zero float rounding | 100% Offline

import type { IsoDate, Ym } from "../../types/domain.js";

export const MAX_SAFE_PAISE_BOUNDARY = 99_999_999_999_999n; // ~Rs 1,000 Crore (strictly safe across legacy JS boundaries)

const DEV_DIGITS: Record<string, string> = {
  "०": "0",
  "१": "1",
  "२": "2",
  "३": "3",
  "४": "4",
  "५": "5",
  "६": "6",
  "७": "7",
  "८": "8",
  "९": "9"
};

export interface ExactPaiseResult {
  ok: boolean;
  paise: bigint | null;
  rupeesString: string | null;
  safeLegacyRupees: number | null;
  errorMr?: string;
}

export interface AmountCandidate {
  paise: bigint;
  rupeesString: string;
  safeLegacyRupees: number;
  matchedText: string;
  source: "phrase" | "word_unit" | "num_unit" | "currency" | "plain";
}

export interface IsolatedAmountResult {
  ok: boolean;
  amount: AmountCandidate | null;
  candidates: AmountCandidate[];
  isAmbiguous: boolean;
  negativeRejected: boolean;
  errorMr?: string;
}

export interface StrictTemporalResult {
  ok: boolean;
  targetYm: Ym | null;
  targetYear: number | null;
  paymentDate: IsoDate;
  promiseDate: IsoDate | null;
  relativeLabel: string | null;
  needsDateClarification: boolean;
  clarificationQuestionMr?: string;
  clarificationOptions?: Array<{ labelMr: string; isoDate: IsoDate }>;
  dateErrors: string[];
}

export function asciiDigits(input: string): string {
  return String(input || "").replace(/[०-९]/g, (ch) => DEV_DIGITS[ch] ?? ch);
}

export function formatPaiseExactString(paise: bigint): string {
  const neg = paise < 0n;
  const abs = neg ? -paise : paise;
  const whole = abs / 100n;
  const frac = abs % 100n;
  const base = frac === 0n ? whole.toString() : `${whole.toString()}.${frac.toString().padStart(2, "0")}`;
  return neg ? `-${base}` : base;
}

export function paiseToSafeLegacyRupees(paise: bigint): number | null {
  if (paise < -MAX_SAFE_PAISE_BOUNDARY || paise > MAX_SAFE_PAISE_BOUNDARY) {
    return null;
  }
  const num = Number(paise) / 100;
  return Number.isFinite(num) ? num : null;
}

// 001 (P0): Pure decimal-string to BigInt paise — zero float arithmetic
export function decimalStringToPaise(raw: string): ExactPaiseResult {
  const clean = asciiDigits(raw).replace(/,/g, "").trim();
  if (!clean) {
    return { ok: false, paise: null, rupeesString: null, safeLegacyRupees: null, errorMr: "रक्कम रिकामी आहे." };
  }
  if (clean.startsWith("-")) {
    return { ok: false, paise: null, rupeesString: null, safeLegacyRupees: null, errorMr: "नकारात्मक रक्कम स्वीकारली जात नाही." };
  }
  if (!/^\d+(?:\.\d+)?$/.test(clean)) {
    return { ok: false, paise: null, rupeesString: null, safeLegacyRupees: null, errorMr: `अवैध रक्कम फॉरमॅट: ${clean}` };
  }

  const [wholeRaw, fracRaw = ""] = clean.split(".");
  if (fracRaw.length > 2) {
    return {
      ok: false,
      paise: null,
      rupeesString: null,
      safeLegacyRupees: null,
      errorMr: "रकमेत जास्तीत जास्त २ दशांश (पैसे) पर्यंतच अचूकता अनुमत आहे."
    };
  }

  const fracPadded = fracRaw.padEnd(2, "0");
  const paise = BigInt(wholeRaw) * 100n + BigInt(fracPadded);
  if (paise <= 0n) {
    return { ok: false, paise: null, rupeesString: null, safeLegacyRupees: null, errorMr: "रक्कम शून्यापेक्षा जास्त असावी." };
  }
  if (paise > MAX_SAFE_PAISE_BOUNDARY) {
    return { ok: false, paise: null, rupeesString: null, safeLegacyRupees: null, errorMr: "रक्कम कमाल सुरक्षित मर्यादेपेक्षा जास्त आहे." };
  }

  const safeLegacyRupees = paiseToSafeLegacyRupees(paise);
  if (safeLegacyRupees === null) {
    return { ok: false, paise: null, rupeesString: null, safeLegacyRupees: null, errorMr: "रक्कम सुरक्षित सीमा ओलांडते." };
  }

  return {
    ok: true,
    paise,
    rupeesString: formatPaiseExactString(paise),
    safeLegacyRupees
  };
}

// Pure BigInt decimal-string multiplication (e.g. "1.5" * 100000n -> 15000000n paise)
export function multiplyDecimalStringToPaise(numStr: string, multiplierRupees: bigint): ExactPaiseResult {
  const clean = asciiDigits(numStr).replace(/,/g, "").trim();
  if (!/^\d+(?:\.\d+)?$/.test(clean)) {
    return { ok: false, paise: null, rupeesString: null, safeLegacyRupees: null, errorMr: `अवैध संख्या: ${clean}` };
  }
  const [wholeRaw, fracRaw = ""] = clean.split(".");
  const scale = 10n ** BigInt(fracRaw.length);
  const scaledInt = BigInt(wholeRaw) * scale + BigInt(fracRaw || "0");
  const numerator = scaledInt * multiplierRupees * 100n;
  if (numerator % scale !== 0n) {
    return {
      ok: false,
      paise: null,
      rupeesString: null,
      safeLegacyRupees: null,
      errorMr: "रक्कम पूर्ण पैशांमध्ये अचूक बसत नाही."
    };
  }
  const paise = numerator / scale;
  if (paise <= 0n || paise > MAX_SAFE_PAISE_BOUNDARY) {
    return { ok: false, paise: null, rupeesString: null, safeLegacyRupees: null, errorMr: "रक्कम वैध मर्यादेत नाही." };
  }
  const safeLegacyRupees = paiseToSafeLegacyRupees(paise);
  if (safeLegacyRupees === null) {
    return { ok: false, paise: null, rupeesString: null, safeLegacyRupees: null, errorMr: "रक्कम सुरक्षित सीमा ओलांडते." };
  }
  return {
    ok: true,
    paise,
    rupeesString: formatPaiseExactString(paise),
    safeLegacyRupees
  };
}

// N08 (P0): Strict Gregorian calendar & explicit IST policy
export function isLeapYearStrict(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

export function daysInMonthStrict(year: number, month: number): number {
  if (month === 2) return isLeapYearStrict(year) ? 29 : 28;
  if (month === 4 || month === 6 || month === 9 || month === 11) return 30;
  if (month >= 1 && month <= 12) return 31;
  return 0;
}

export function isValidGregorianDate(year: number, month: number, day: number): boolean {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return false;
  if (year < 1900 || year > 2199) return false;
  if (month < 1 || month > 12) return false;
  const maxD = daysInMonthStrict(year, month);
  return day >= 1 && day <= maxD;
}

export function isValidYm(ym: string): boolean {
  const m = String(ym || "").match(/^(\d{4})-(0[1-9]|1[0-2])$/);
  if (!m) return false;
  const yr = Number(m[1]);
  return yr >= 1900 && yr <= 2199;
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

export function formatIsoDateStrict(year: number, month: number, day: number): IsoDate {
  return `${year}-${pad2(month)}-${pad2(day)}`;
}

export function parseStrictIsoDate(input: string): { ok: boolean; iso: IsoDate | null; errorMr?: string } {
  const clean = asciiDigits(String(input || "")).trim();
  const m = clean.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) {
    return { ok: false, iso: null, errorMr: `अवैध तारीख फॉरमॅट (${clean}). YYYY-MM-DD आवश्यक आहे.` };
  }
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (!isValidGregorianDate(y, mo, d)) {
    return { ok: false, iso: null, errorMr: `अवैध कॅलेंडर तारीख: ${clean} अस्तित्वात नाही.` };
  }
  return { ok: true, iso: formatIsoDateStrict(y, mo, d) };
}

export function getIstYmd(refDate: Date = new Date()): { year: number; month: number; day: number; iso: IsoDate } {
  const istMs = refDate.getTime() + 330 * 60 * 1000;
  const d = new Date(istMs);
  const year = d.getUTCFullYear();
  const month = d.getUTCMonth() + 1;
  const day = d.getUTCDate();
  return { year, month, day, iso: formatIsoDateStrict(year, month, day) };
}

export function addDaysToIstDate(base: { year: number; month: number; day: number }, deltaDays: number): IsoDate {
  const dt = new Date(Date.UTC(base.year, base.month - 1, base.day + deltaDays));
  return formatIsoDateStrict(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
}

export function shiftYm(year: number, month: number, deltaMonths: number): { year: number; month: number; ym: Ym } {
  const total = year * 12 + (month - 1) + deltaMonths;
  const ny = Math.floor(total / 12);
  const nm = ((total % 12) + 12) % 12 + 1;
  return { year: ny, month: nm, ym: `${ny}-${pad2(nm)}` };
}

const PHRASE_PAISE_RULES: Array<[RegExp, bigint]> = [
  [/(?:दीड|dedh|did|deed)\s*(?:लाख|lakh|lkh)(?=$|[\s,.;:!?()'"/-])/gi, 15_000_000n],
  [/(?:सव्वा|savva|sava|sawa)\s*(?:लाख|lakh|lkh)(?=$|[\s,.;:!?()'"/-])/gi, 12_500_000n],
  [/(?:अडीच|adich|adaich|adhich)\s*(?:लाख|lakh|lkh)(?=$|[\s,.;:!?()'"/-])/gi, 25_000_000n],
  [/(?:अर्धा|ardha|aadha|adha)\s*(?:लाख|lakh|lkh)(?=$|[\s,.;:!?()'"/-])/gi, 5_000_000n],
  [/(?:दीड|dedh|did|deed)\s*(?:हजार|hajar|hazaar|hjar|hzr)(?=$|[\s,.;:!?()'"/-])/gi, 150_000n],
  [/(?:सव्वा|savva|sava|sawa)\s*(?:हजार|hajar|hazaar|hjar|hzr)(?=$|[\s,.;:!?()'"/-])/gi, 125_000n],
  [/(?:अडीच|adich|adaich|adhich)\s*(?:हजार|hajar|hazaar|hjar|hzr)(?=$|[\s,.;:!?()'"/-])/gi, 250_000n],
  [/(?:पावणे\s*दोन|pavne\s*don)\s*(?:हजार|hajar|hazaar|hjar|hzr)(?=$|[\s,.;:!?()'"/-])/gi, 175_000n],
  [/(?:साडे\s*तीन|sade\s*teen)\s*(?:हजार|hajar|hazaar|hjar|hzr)(?=$|[\s,.;:!?()'"/-])/gi, 350_000n],
  [/(?:अर्धा|ardha)\s*(?:हजार|hajar|hazaar|hjar|hzr)(?=$|[\s,.;:!?()'"/-])/gi, 50_000n],
  [/(?:पाचशे|पाच\s*शे|pachshe|paachshe|pachsh|pach\s*she)(?=$|[\s,.;:!?()'"/-])/gi, 50_000n],
  [/(?:दोनशे|दोन\s*शे|donshe|donsh)(?=$|[\s,.;:!?()'"/-])/gi, 20_000n],
  [/(?:तीनशे|तीन\s*शे|teenshe|tinsh)(?=$|[\s,.;:!?()'"/-])/gi, 30_000n],
  [/(?:चारशे|चार\s*शे|charshe|charsh)(?=$|[\s,.;:!?()'"/-])/gi, 40_000n],
  [/(?:सहाशे|सहा\s*शे|sahashe)(?=$|[\s,.;:!?()'"/-])/gi, 60_000n],
  [/(?:सातशे|सात\s*शे|satshe)(?=$|[\s,.;:!?()'"/-])/gi, 70_000n],
  [/(?:आठशे|आठ\s*शे|athshe)(?=$|[\s,.;:!?()'"/-])/gi, 80_000n],
  [/(?:नऊशे|नऊ\s*शे|naushe)(?=$|[\s,.;:!?()'"/-])/gi, 90_000n],
  [/(?:शंभर|एकशे|shambhar|shmbhar|ekshe)(?=$|[\s,.;:!?()'"/-])/gi, 10_000n]
];

const WORD_INT_MAP: Record<string, bigint> = {
  "एक": 1n, "दोन": 2n, "तीन": 3n, "चार": 4n, "पाच": 5n, "सहा": 6n, "सात": 7n, "आठ": 8n, "नऊ": 9n, "दहा": 10n,
  "अकरा": 11n, "बारा": 12n, "पंधरा": 15n, "वीस": 20n, "पंचवीस": 25n, "तीस": 30n, "चाळीस": 40n, "पन्नास": 50n,
  "साठ": 60n, "सत्तर": 70n, "ऐंशी": 80n, "नव्वद": 90n,
  "ek": 1n, "one": 1n, "don": 2n, "two": 2n, "teen": 3n, "tin": 3n, "three": 3n, "char": 4n, "four": 4n,
  "pach": 5n, "paach": 5n, "five": 5n, "saha": 6n, "six": 6n, "sat": 7n, "saat": 7n, "seven": 7n,
  "ath": 8n, "aath": 8n, "eight": 8n, "nau": 9n, "nine": 9n, "daha": 10n, "ten": 10n,
  "pandhra": 15n, "vis": 20n, "vees": 20n, "panchvis": 25n, "tis": 30n, "tees": 30n, "chalis": 40n, "pannas": 50n
};

function maskWithSpaces(text: string, regex: RegExp): string {
  return text.replace(regex, (m) => " ".repeat(m.length));
}

// N10 (P0): Span-isolated amount extraction (ignores phones, dates, years, rates, counts, tx IDs; rejects ambiguous multiple amounts)
export function extractIsolatedAmounts(rawInput: string): IsolatedAmountResult {
  const normalized = asciiDigits(String(rawInput || "")).replace(/\s+/g, " ").trim();
  if (!normalized) {
    return { ok: true, amount: null, candidates: [], isAmbiguous: false, negativeRejected: false };
  }

  // Detect explicit negative currency/number before masking dates
  const negCheck = normalized
    .replace(/\b\d{4}-\d{1,2}-\d{1,2}\b/g, " ")
    .replace(/\b\d{1,2}-\d{1,2}-\d{4}\b/g, " ")
    .replace(/\b\d{4}-\d{2}\b/g, " ");
  if (/(?:^|\s|₹|rs\.?|रु\.?)-\s*\d+(?:,\d+)*(?:\.\d+)?\b/i.test(negCheck)) {
    return {
      ok: false,
      amount: null,
      candidates: [],
      isAmbiguous: false,
      negativeRejected: true,
      errorMr: "नकारात्मक रक्कम स्वीकारली जात नाही. रक्कम कमी करण्यासाठी 'कमी करा' किंवा 'रिव्हर्स करा' असे स्पष्ट सांगा."
    };
  }

  // Mask non-monetary numeric spans so dates/phones/rates/years never leak as amounts
  let work = normalized;
  work = maskWithSpaces(work, /\b\d{4}-\d{1,2}-\d{1,2}\b/g);
  work = maskWithSpaces(work, /\b\d{1,2}[/-]\d{1,2}[/-]\d{2,4}\b/g);
  work = maskWithSpaces(work, /\b(?:19|20)\d{2}-(?:0[1-9]|1[0-2])\b/g);
  work = maskWithSpaces(work, /(?:\+?91[\s-]?)?[6-9]\d{9}\b/g);
  work = maskWithSpaces(work, /\b\d{10,}\b/g);
  work = maskWithSpaces(work, /\b(?:tx|utr|ref|id)[_-]?[a-z0-9]*\d[a-z0-9]*\b/gi);
  work = maskWithSpaces(work, /\b\d+(?:\.\d+)?\s*(?:%|टक्के|टक्का|takke|takka|percent|pct|प्रतिशत)(?=$|[\s,.;:!?()'"/-])/gi);
  work = maskWithSpaces(work, /\b\d+\s*(?:महिने|महिन्यांपेक्षा|महिन्यांचे|mahine|mahne|mhine|mnhine|mhne|mnths?|months?|monts?|दिवस|दिवसांनी|divas|days?|वर्षे|varsh|years?|तारीख|तारखेला|tarikh|tarkhela|तार्क)(?=$|[\s,.;:!?()'"/-])/gi);
  work = maskWithSpaces(work, /\b\d{1,2}\s*(?:जानेवारी|फेब्रुवारी|मार्च|एप्रिल|मे|जून|जुलै|ऑगस्ट|सप्टेंबर|ऑक्टोबर|नोव्हेंबर|डिसेंबर|january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec)(?=$|[\s,.;:!?()'"/-])/gi);
  work = maskWithSpaces(work, /\b(?:जानेवारी|फेब्रुवारी|मार्च|एप्रिल|मे|जून|जुलै|ऑगस्ट|सप्टेंबर|ऑक्टोबर|नोव्हेंबर|डिसेंबर|january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec)\s+\d{1,2}\b/gi);
  work = work.replace(/\b(?:19\d{2}|20\d{2})\b/g, (yr, offset: number, full: string) => {
    const before = full.slice(Math.max(0, offset - 18), offset);
    const after = full.slice(offset + yr.length, offset + yr.length + 18);
    const hasYearMarkerBefore =
      /(?:जानेवारी|फेब्रुवारी|मार्च|एप्रिल|मे|जून|जुलै|ऑगस्ट|सप्टेंबर|ऑक्टोबर|नोव्हेंबर|डिसेंबर|january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec|year|सन|वर्ष)\s*$/i.test(before);
    if (hasYearMarkerBefore) return " ".repeat(yr.length);
    if (yr === "2000") {
      return yr;
    }
    if (
      /(?:₹|rs\.?|रु\.?|deposit|collect|pay|paid|amount|give|udhari|loan|जमा|दे|द्या)\s*$/i.test(before) ||
      /^\s*(?:रुपये|rupye|rupees?|rs\.?|₹|upi|यूपीआय|bank|बँक|cash|रोख|कॅश|jama|jma|जमा|collect|deposit|udhari|उधारी)(?=$|[\s,.;:!?()'"/-])/i.test(after)
    ) {
      return yr;
    }
    return " ".repeat(yr.length);
  });

  const candidates: AmountCandidate[] = [];

  const pushCandidate = (paise: bigint, matchedText: string, source: AmountCandidate["source"]): void => {
    const safeLegacyRupees = paiseToSafeLegacyRupees(paise);
    if (paise <= 0n || safeLegacyRupees === null) return;
    candidates.push({
      paise,
      rupeesString: formatPaiseExactString(paise),
      safeLegacyRupees,
      matchedText: matchedText.trim(),
      source
    });
  };

  // 1. Phrase amounts
  for (const [rx, paiseVal] of PHRASE_PAISE_RULES) {
    work = work.replace(rx, (m) => {
      pushCandidate(paiseVal, m, "phrase");
      return " ".repeat(m.length);
    });
  }

  // 2. Word multiplier ("पाच हजार", "pach hjar", "five thousand", "दोन लाख")
  const wordUnitRx = /([a-z\u0900-\u097F]+)\s*(हजार|hajar|hazaar|hjar|hzr|thousand|लाख|lakh|lkh|शे|she|hundred)(?=$|[\s,.;:!?()'"/-])/gi;
  work = work.replace(wordUnitRx, (full, w1: string, unitRaw: string) => {
    const base = WORD_INT_MAP[w1.toLowerCase()];
    if (!base) return full;
    const u = unitRaw.toLowerCase();
    const mult = u === "लाख" || u === "lakh" || u === "lkh" ? 100000n : u === "शे" || u === "she" || u === "hundred" ? 100n : 1000n;
    pushCandidate(base * mult * 100n, full, "word_unit");
    return " ".repeat(full.length);
  });

  // 3. Numeric with unit ("1.5 लाख", "5k", "20 हजार")
  const numUnitRx = /(?:₹|rs\.?|रु\.?)?\s*(\d+(?:,\d+)*(?:\.\d+)?)\s*(k|हजार|hajar|hazaar|hjar|hzr|thousand|लाख|lakh|lkh)(?=$|[\s,.;:!?()'"/-])/gi;
  work = work.replace(numUnitRx, (full, numRaw: string, unitRaw: string) => {
    const u = unitRaw.toLowerCase();
    const mult = u === "लाख" || u === "lakh" || u === "lkh" ? 100000n : 1000n;
    const exact = multiplyDecimalStringToPaise(numRaw, mult);
    if (exact.ok && exact.paise !== null) {
      pushCandidate(exact.paise, full, "num_unit");
      return " ".repeat(full.length);
    }
    return full;
  });

  // 4. Currency-prefixed or suffixed numbers
  const curPrefixRx = /(?:₹|rs\.?|रु\.?)\s*(\d+(?:,\d+)*(?:\.\d+)?)\b/gi;
  work = work.replace(curPrefixRx, (full, numRaw: string) => {
    const exact = decimalStringToPaise(numRaw);
    if (exact.ok && exact.paise !== null) {
      pushCandidate(exact.paise, full, "currency");
      return " ".repeat(full.length);
    }
    return full;
  });

  const curSuffixRx = /\b(\d+(?:,\d+)*(?:\.\d+)?)\s*(?:rs\.?|रुपये|rupye|rupees?|rup|₹)(?=$|[\s,.;:!?()'"/-])/gi;
  work = work.replace(curSuffixRx, (full, numRaw: string) => {
    const exact = decimalStringToPaise(numRaw);
    if (exact.ok && exact.paise !== null) {
      pushCandidate(exact.paise, full, "currency");
      return " ".repeat(full.length);
    }
    return full;
  });

  // 5. Remaining plain numbers
  const plainRx = /\b(\d+(?:,\d+)*(?:\.\d+)?)\b/g;
  let pm: RegExpExecArray | null;
  while ((pm = plainRx.exec(work)) !== null) {
    const exact = decimalStringToPaise(pm[1]);
    if (exact.ok && exact.paise !== null) {
      pushCandidate(exact.paise, pm[0], "plain");
    }
  }

  if (candidates.length === 0) {
    return { ok: true, amount: null, candidates: [], isAmbiguous: false, negativeRejected: false };
  }

  // If multiple distinct amounts exist, reject ambiguity rather than guessing the first number
  const uniquePaise = new Set(candidates.map((c) => c.paise.toString()));
  if (uniquePaise.size > 1) {
    const listText = candidates.map((c) => `₹${c.rupeesString}`).join(", ");
    return {
      ok: false,
      amount: null,
      candidates,
      isAmbiguous: true,
      negativeRejected: false,
      errorMr: `वाक्यात एकापेक्षा जास्त रकमा आढळल्या (${listText}). कृपया नेमकी एकच रक्कम स्पष्ट सांगा.`
    };
  }

  return {
    ok: true,
    amount: candidates[0],
    candidates,
    isAmbiguous: false,
    negativeRejected: false
  };
}

// N08 + N09: Strict Gregorian date validation + future relative dates + parva clarification
export function parseTemporalStrict(rawInput: string, refDate: Date = new Date()): StrictTemporalResult {
  const text = asciiDigits(String(rawInput || "")).replace(/\s+/g, " ").trim();
  const istNow = getIstYmd(refDate);
  const dateErrors: string[] = [];
  let paymentDate: IsoDate = istNow.iso;
  let promiseDate: IsoDate | null = null;
  let targetYm: Ym | null = null;
  let targetYear: number | null = null;
  let relativeLabel: string | null = null;
  let needsDateClarification = false;
  let clarificationQuestionMr: string | undefined;
  let clarificationOptions: Array<{ labelMr: string; isoDate: IsoDate }> | undefined;

  // 1. Validate explicit ISO dates YYYY-MM-DD
  const isoMatch = text.match(/\b(\d{4})-(\d{1,2})-(\d{1,2})\b/);
  if (isoMatch) {
    const y = Number(isoMatch[1]);
    const mo = Number(isoMatch[2]);
    const d = Number(isoMatch[3]);
    if (!isValidGregorianDate(y, mo, d)) {
      dateErrors.push(`अवैध तारीख: ${isoMatch[0]} कॅलेंडरमध्ये अस्तित्वात नाही.`);
    } else {
      const validIso = formatIsoDateStrict(y, mo, d);
      paymentDate = validIso;
      promiseDate = validIso;
      targetYm = `${y}-${pad2(mo)}`;
      targetYear = y;
    }
  }

  // 2. Validate explicit DD/MM/YYYY or DD-MM-YYYY
  const dmyMatch = text.match(/\b(\d{1,2})[/-](\d{1,2})[/-](\d{4})\b/);
  if (!isoMatch && dmyMatch) {
    const d = Number(dmyMatch[1]);
    const mo = Number(dmyMatch[2]);
    const y = Number(dmyMatch[3]);
    if (!isValidGregorianDate(y, mo, d)) {
      dateErrors.push(`अवैध तारीख: ${dmyMatch[0]} कॅलेंडरमध्ये अस्तित्वात नाही.`);
    } else {
      const validIso = formatIsoDateStrict(y, mo, d);
      paymentDate = validIso;
      promiseDate = validIso;
      targetYm = `${y}-${pad2(mo)}`;
      targetYear = y;
    }
  }

  // 3. Future relative dates (N09)
  const afterDaysMatch = text.match(/\b(\d{1,3})\s*(?:दिवसांनी|दिवसानंतर|divasani|divsanantar|days?\s*(?:later|from\s*now))(?=$|[\s,.;:!?()'"/-])/i);
  const inFutureDaysMatch = text.match(/\b(?:in|after)\s+(\d{1,3})\s*days?\b/i);
  if (afterDaysMatch || inFutureDaysMatch) {
    const nDays = Number((afterDaysMatch || inFutureDaysMatch)![1]);
    if (nDays >= 1 && nDays <= 365) {
      const futureIso = addDaysToIstDate(istNow, nDays);
      promiseDate = futureIso;
      paymentDate = futureIso;
      relativeLabel = `${nDays} दिवसांनी`;
    }
  } else if (/(?:उद्या|\budya\b|\btomorrow\b|\btmrw\b|\btommorow\b)/i.test(text)) {
    const tmrw = addDaysToIstDate(istNow, 1);
    promiseDate = tmrw;
    paymentDate = tmrw;
    relativeLabel = "उद्या";
  } else if (/(?:पुढच्या\s*आठवड्यात|पुढील\s*आठवड्यात|pudhc?hya\s*athavdyat|next\s*week)/i.test(text)) {
    const nextW = addDaysToIstDate(istNow, 7);
    promiseDate = nextW;
    paymentDate = nextW;
    relativeLabel = "पुढच्या आठवड्यात";
  } else if (/(?:पुढच्या\s*महिन्यात|पुढील\s*महिन्यात|pudhc?hya\s*mahinyat|next\s*month)/i.test(text)) {
    const nextM = shiftYm(istNow.year, istNow.month, 1);
    const clampedDay = Math.min(istNow.day, daysInMonthStrict(nextM.year, nextM.month));
    const nextMIso = formatIsoDateStrict(nextM.year, nextM.month, clampedDay);
    promiseDate = nextMIso;
    paymentDate = nextMIso;
    targetYm = nextM.ym;
    targetYear = nextM.year;
    relativeLabel = "पुढच्या महिन्यात";
  } else if (/(?:परवा|\bparva\b|\bparwa\b)/i.test(text)) {
    // In Marathi, "परवा" means BOTH 2 days ago AND 2 days ahead!
    const isClearFuture = /(?:देतो|देणार|वचन|भरणार|येणार|promise|vachan|will\s*pay|next)/i.test(text);
    const isClearPast = /(?:दिले|जमा\s*(?:झाले|केले|केला|केली)|भरले|केले|आले|होते|होता|होती|paid|received|given|collected|deposited)/i.test(text);
    const past2 = addDaysToIstDate(istNow, -2);
    const future2 = addDaysToIstDate(istNow, 2);
    if (isClearFuture && !isClearPast) {
      promiseDate = future2;
      paymentDate = future2;
      relativeLabel = "परवा (पुढील)";
    } else if (isClearPast && !isClearFuture) {
      paymentDate = past2;
      relativeLabel = "परवा (मागील)";
    } else {
      needsDateClarification = true;
      relativeLabel = "परवा";
      clarificationQuestionMr = "'परवा' म्हणजे नेमकी कोणती तारीख अपेक्षित आहे?";
      clarificationOptions = [
        { labelMr: `मागील परवा (${past2})`, isoDate: past2 },
        { labelMr: `पुढील परवा (${future2})`, isoDate: future2 }
      ];
    }
  } else if (/(?:^|\s)(?:काल|kal|yesterday|ystrday|yestarday)(?=$|[\s,.!?])/i.test(text)) {
    const yest = addDaysToIstDate(istNow, -1);
    paymentDate = yest;
    relativeLabel = "काल";
  } else if (/(?:आज|\baaj\b|\btoday\b)/i.test(text)) {
    paymentDate = istNow.iso;
    relativeLabel = "आज";
  }

  return {
    ok: dateErrors.length === 0,
    targetYm,
    targetYear,
    paymentDate,
    promiseDate,
    relativeLabel,
    needsDateClarification,
    clarificationQuestionMr,
    clarificationOptions,
    dateErrors
  };
}