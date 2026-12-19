// व्याज Infinity X - न्यायालयीन केसेस (Court Cases) Repository & Multi-Format Smart Parser (src-ts/data/cases-repo.ts)

import type { Borrower } from "../types/domain.js";
import { db } from "../core/firebase.js";
import { getIstTodayIso, toPaise } from "../core/ledger-v16.js";

export type CaseTypeCode = "ni138" | "summary37" | "civil" | "execution" | "notice";

export const CASE_TYPE_LABELS: Record<CaseTypeCode, string> = {
  ni138: "चेक बाऊन्स (NI Act 138)",
  summary37: "Summary Suit (Order 37)",
  civil: "दिवाणी वसुली दावा (Civil Suit)",
  execution: "दरखास्त (Execution)",
  notice: "कायदेशीर नोटीस / लोक अदालत"
};

export const CASE_STAGES: string[] = [
  "नोटीस पाठवली",
  "केस दाखल",
  "समन्स / वॉरंट",
  "हजेरी (Appearance)",
  "जबाब / Plea",
  "पुरावा (Evidence)",
  "उलटतपासणी (Cross)",
  "युक्तिवाद (Arguments)",
  "निकाल / हुकूमनामा",
  "दरखास्त (Execution)",
  "निकाली / तडजोड"
];

export interface CaseHearing {
  date: string;
  stage: string;
  orderNote: string;
  nextDate?: string;
}

export interface CaseLedgerEntry {
  date: string;
  kind: "expense" | "recovery";
  amount: number;
  note: string;
}

export interface CourtCase {
  id: string;
  borrowerId?: string;
  borrowerName: string;
  mobile?: string;
  caseType: CaseTypeCode;
  cnr?: string;
  caseNo?: string;
  courtName?: string;
  judgeName?: string;
  filingDate?: string;
  stage: string;
  status: "active" | "closed";
  nextHearingDate?: string;
  advocateName?: string;
  advocateMobile?: string;
  oppositeAdvocate?: string;
  claimAmount: number;
  expensesTotal: number;
  recoveredTotal: number;
  chequeBounceDate?: string;
  noticeDate?: string;
  notes?: string;
  hearings: CaseHearing[];
  ledgerEntries: CaseLedgerEntry[];
  priority?: CasePriority;
  tasks?: CaseTask[];
  noticeRpadNo?: string;
  order37Stage?: string;
  decreePrincipal?: number;
  courtInterestPct?: number;
  courtInterestStartDate?: string;
  courtDepositedTotal?: number;
  courtWithdrawnTotal?: number;
  advocateFeeAgreed?: number;
  advocateFeePaid?: number;
  settlementAmount?: number;
  settlementMode?: string;
  courtFeePaid?: number;
  courtFeeRefundStatus?: string;
  decreeDate?: string;
  summonsStatus?: string;
  garnisheeEmployer?: string;
  garnisheeNetSalary?: number;
  courtDocs?: CourtCaseDoc[];
  sourceFileName?: string;
  createdAt: string;
  updatedAt: string;
}

export interface ParsedCaseDraft {
  borrowerId?: string;
  borrowerName: string;
  mobile?: string;
  caseType: CaseTypeCode;
  cnr?: string;
  caseNo?: string;
  courtName?: string;
  judgeName?: string;
  filingDate?: string;
  stage?: string;
  nextHearingDate?: string;
  advocateName?: string;
  advocateMobile?: string;
  oppositeAdvocate?: string;
  claimAmount?: number;
  expensesTotal?: number;
  recoveredTotal?: number;
  chequeBounceDate?: string;
  noticeDate?: string;
  notes?: string;
  orderNote?: string;
  status?: "active" | "closed";
  lastHearingDate?: string;
  sourceFileName?: string;
}

export interface CaseUpsertPlan {
  action: "create" | "update";
  matchReason: string;
  existingCase?: CourtCase;
  mergedCase: CourtCase;
  changes: string[];
}

function cacheKey(uid: string): string {
  return `vyaj_court_cases_v1_${uid}`;
}

function readCachedCases(uid: string): CourtCase[] {
  try {
    const raw = localStorage.getItem(cacheKey(uid));
    if (!raw) return [];
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

function writeCachedCases(uid: string, list: CourtCase[]): void {
  try {
    localStorage.setItem(cacheKey(uid), JSON.stringify(list));
  } catch {
    // ignore storage quota
  }
}

function normalizeCaseRecord(raw: Record<string, any>, id: string): CourtCase {
  const stage = String(raw.stage || "केस दाखल");
  const status: "active" | "closed" =
    raw.status === "closed" || stage.startsWith("निकाली") ? "closed" : "active";
  return {
    id: String(raw.id || id),
    borrowerId: raw.borrowerId ? String(raw.borrowerId) : "",
    borrowerName: String(raw.borrowerName || "ग्राहक").trim(),
    mobile: String(raw.mobile || "").trim(),
    caseType: (CASE_TYPE_LABELS[raw.caseType as CaseTypeCode] ? raw.caseType : "ni138") as CaseTypeCode,
    cnr: String(raw.cnr || "").trim().toUpperCase(),
    caseNo: String(raw.caseNo || "").trim(),
    courtName: String(raw.courtName || "").trim(),
    judgeName: String(raw.judgeName || "").trim(),
    filingDate: String(raw.filingDate || "").trim(),
    stage,
    status,
    nextHearingDate: String(raw.nextHearingDate || "").trim(),
    advocateName: String(raw.advocateName || "").trim(),
    advocateMobile: String(raw.advocateMobile || "").trim(),
    oppositeAdvocate: String(raw.oppositeAdvocate || "").trim(),
    claimAmount: Math.max(0, Number(raw.claimAmount || 0) || 0),
    expensesTotal: Math.max(0, Number(raw.expensesTotal || 0) || 0),
    recoveredTotal: Math.max(0, Number(raw.recoveredTotal || 0) || 0),
    chequeBounceDate: String(raw.chequeBounceDate || "").trim(),
    noticeDate: String(raw.noticeDate || "").trim(),
    notes: String(raw.notes || "").trim(),
    hearings: Array.isArray(raw.hearings) ? raw.hearings : [],
    ledgerEntries: Array.isArray(raw.ledgerEntries) ? raw.ledgerEntries : [],
    sourceFileName: String(raw.sourceFileName || "").trim(),
    createdAt: String(raw.createdAt || new Date().toISOString()),
    updatedAt: String(raw.updatedAt || new Date().toISOString())
  };
}

export async function listCourtCases(uid: string): Promise<CourtCase[]> {
  if (!uid) return [];
  try {
    const snap = await db.collection("users").doc(uid).collection("courtCases").get();
    const list = snap.docs.map((d: any) => normalizeCaseRecord(d.data() || {}, d.id));
    list.sort((a: CourtCase, b: CourtCase) => {
      if (a.status !== b.status) return a.status === "active" ? -1 : 1;
      const ad = a.nextHearingDate || "9999-12-31";
      const bd = b.nextHearingDate || "9999-12-31";
      return ad.localeCompare(bd);
    });
    writeCachedCases(uid, list);
    return list;
  } catch {
    return readCachedCases(uid);
  }
}

export async function saveCourtCase(uid: string, item: CourtCase): Promise<CourtCase> {
  if (!uid) throw new Error("लॉगिन आवश्यक आहे.");
  const col = db.collection("users").doc(uid).collection("courtCases");
  const nowIso = new Date().toISOString();
  const id = item.id || col.doc().id;
  const clean = normalizeCaseRecord({ ...item, id, createdAt: item.createdAt || nowIso, updatedAt: nowIso }, id);
  await col.doc(id).set(clean, { merge: true });
  const cached = readCachedCases(uid).filter((x) => x.id !== id);
  cached.unshift(clean);
  writeCachedCases(uid, cached);
  return clean;
}

export async function deleteCourtCase(uid: string, caseId: string): Promise<void> {
  if (!uid || !caseId) return;
  await db.collection("users").doc(uid).collection("courtCases").doc(caseId).delete();
  writeCachedCases(uid, readCachedCases(uid).filter((x) => x.id !== caseId));
}

function addDaysIso(iso: string, days: number): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || "").trim());
  if (!m) return "";
  const dt = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + days));
  return dt.toISOString().slice(0, 10);
}

export function diffDaysFromToday(iso: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || "").trim());
  if (!m) return null;
  const today = getIstTodayIso(0);
  const t = /^(\d{4})-(\d{2})-(\d{2})$/.exec(today);
  if (!t) return null;
  const targetMs = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const todayMs = Date.UTC(Number(t[1]), Number(t[2]) - 1, Number(t[3]));
  return Math.round((targetMs - todayMs) / 86400000);
}

export function computeNi138Deadlines(bounceDateIso?: string, noticeDateIso?: string): {
  noticeDeadline: string;
  noticeDaysLeft: number | null;
  waitEndDate: string;
  filingDeadline: string;
  filingDaysLeft: number | null;
} {
  const noticeDeadline = bounceDateIso ? addDaysIso(bounceDateIso, 30) : "";
  const waitEndDate = noticeDateIso ? addDaysIso(noticeDateIso, 15) : "";
  const filingDeadline = noticeDateIso ? addDaysIso(noticeDateIso, 45) : "";
  return {
    noticeDeadline,
    noticeDaysLeft: noticeDeadline ? diffDaysFromToday(noticeDeadline) : null,
    waitEndDate,
    filingDeadline,
    filingDaysLeft: filingDeadline ? diffDaysFromToday(filingDeadline) : null
  };
}

const MONTH_MAP: Record<string, string> = {
  jan: "01", january: "01", feb: "02", february: "02", mar: "03", march: "03",
  apr: "04", april: "04", may: "05", jun: "06", june: "06", jul: "07", july: "07",
  aug: "08", august: "08", sep: "09", sept: "09", september: "09",
  oct: "10", october: "10", nov: "11", november: "11", dec: "12", december: "12"
};

export function parseFlexibleDateIso(raw: string): string {
  const s = String(raw || "").trim();
  if (!s) return "";
  let m = /\b(\d{4})[-/](\d{1,2})[-/](\d{1,2})\b/.exec(s);
  if (m) return `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}`;
  m = /\b(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})\b/.exec(s);
  if (m) return `${m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}`;
  m = /\b(\d{1,2})(?:st|nd|rd|th)?\s+([A-Za-z]{3,9})[.,]?\s+(\d{4})\b/i.exec(s);
  if (m) {
    const mm = MONTH_MAP[m[2].toLowerCase()];
    if (mm) return `${m[3]}-${mm}-${m[1].padStart(2, "0")}`;
  }
  return "";
}

function normStr(s: string): string {
  return String(s || "").toLowerCase().replace(/[^a-z0-9\u0900-\u097f]+/g, " ").trim();
}

function parseAmountNum(raw: unknown): number {
  if (typeof raw === "number" && Number.isFinite(raw)) return Math.max(0, raw);
  const cleaned = String(raw || "").replace(/[₹,\s]/g, "").replace(/^(?:rs\.?|inr)/i, "");
  const n = Number(cleaned);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function detectCaseType(text: string): CaseTypeCode {
  const t = text.toLowerCase();
  if (/138|negotiable|cheque\s*bounce|चेक\s*बाऊन्स|n\.?i\.?\s*act/i.test(t)) return "ni138";
  if (/order\s*37|summary\s*suit|सारांश\s*दावा/i.test(t)) return "summary37";
  if (/execution|darkhast|दरखास्त|exe\.?\s*no/i.test(t)) return "execution";
  if (/legal\s*notice|lok\s*adalat|कायदेशीर\s*नोटीस|लोक\s*अदालत/i.test(t)) return "notice";
  return "civil";
}

function detectStage(text: string): string {
  const t = text.toLowerCase();
  if (/disposed|settled|compromise|withdrawn|निकाली|तडजोड/i.test(t)) return "निकाली / तडजोड";
  if (/execution|darkhast|दरखास्त/i.test(t)) return "दरखास्त (Execution)";
  if (/judgment|order\s*pronounced|decree|निकाल|हुकूमनामा/i.test(t)) return "निकाल / हुकूमनामा";
  if (/argument|final\s*hearing|युक्तिवाद/i.test(t)) return "युक्तिवाद (Arguments)";
  if (/cross[-\s]?exam|उलटतपासणी/i.test(t)) return "उलटतपासणी (Cross)";
  if (/evidence|affidavit|पुरावा/i.test(t)) return "पुरावा (Evidence)";
  if (/plea|written\s*statement|जबाब/i.test(t)) return "जबाब / Plea";
  if (/appearance|हजेरी/i.test(t)) return "हजेरी (Appearance)";
  if (/summons|warrant|bailable|nbw|समन्स|वॉरंट/i.test(t)) return "समन्स / वॉरंट";
  if (/notice|नोटीस/i.test(t)) return "नोटीस पाठवली";
  return "केस दाखल";
}

async function decompressBytes(bytes: Uint8Array): Promise<Uint8Array | null> {
  if (typeof DecompressionStream === "undefined") return null;
  for (const algo of ["deflate", "deflate-raw"] as const) {
    try {
      const ds = new DecompressionStream(algo);
      const writer = ds.writable.getWriter();
      const input = algo === "deflate-raw" && bytes.length > 2 ? bytes.slice(2) : bytes;
      writer.write(input as any);
      writer.close();
      const out = await new Response(ds.readable).arrayBuffer();
      if (out.byteLength > 0) return new Uint8Array(out);
    } catch {
      // try next algorithm
    }
  }
  return null;
}

function extractPdfOperatorsText(streamText: string): string {
  const chunks: string[] = [];
  const tjMatches = streamText.match(/\((?:\\.|[^\\()])*\)\s*Tj/g) || [];
  for (const m of tjMatches) {
    const inner = m.slice(1, m.lastIndexOf(")")).replace(/\\([()\\])/g, "$1").replace(/\\n/g, " ");
    if (inner.trim()) chunks.push(inner);
  }
  const arrMatches = streamText.match(/\[(?:[^\]]*)\]\s*TJ/g) || [];
  for (const m of arrMatches) {
    const parts = m.match(/\((?:\\.|[^\\()])*\)/g) || [];
    const line = parts.map((p) => p.slice(1, -1).replace(/\\([()\\])/g, "$1")).join("");
    if (line.trim()) chunks.push(line);
  }
  return chunks.join(" ");
}

export async function extractTextFromPdfBuffer(buf: ArrayBuffer): Promise<{ text: string; isScannedPdf: boolean }> {
  const bytes = new Uint8Array(buf);
  const latin1 = new TextDecoder("latin1").decode(bytes);
  const parts: string[] = [];
  let pos = 0;
  let streamsChecked = 0;
  while (pos < latin1.length && streamsChecked < 80) {
    const sIdx = latin1.indexOf("stream", pos);
    if (sIdx < 0) break;
    let start = sIdx + 6;
    if (latin1[start] === "\r" && latin1[start + 1] === "\n") start += 2;
    else if (latin1[start] === "\n" || latin1[start] === "\r") start += 1;
    const eIdx = latin1.indexOf("endstream", start);
    if (eIdx < 0) break;
    streamsChecked++;
    const headerSlice = latin1.slice(Math.max(0, sIdx - 220), sIdx);
    const rawSlice = bytes.slice(start, eIdx);
    let decodedText = "";
    if (/FlateDecode/i.test(headerSlice)) {
      const dec = await decompressBytes(rawSlice);
      if (dec) decodedText = new TextDecoder("utf-8", { fatal: false }).decode(dec);
    } else if (!/DCTDecode|JPXDecode|Image/i.test(headerSlice)) {
      decodedText = new TextDecoder("utf-8", { fatal: false }).decode(rawSlice);
    }
    if (decodedText) {
      const opText = extractPdfOperatorsText(decodedText);
      if (opText.trim()) parts.push(opText);
    }
    pos = eIdx + 9;
  }
  const combined = parts.join("\n").replace(/\s+/g, " ").trim();
  if (combined.length >= 20) return { text: combined, isScannedPdf: false };
  const fallback = (latin1.match(/[A-Za-z0-9₹.,:/@#\-\s]{12,}/g) || [])
    .filter((x) => !/^(?:endobj|endstream|xref|trailer|FlateDecode|FontDescriptor)/i.test(x.trim()))
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
  return { text: fallback.length >= 40 ? fallback : "", isScannedPdf: fallback.length < 40 };
}

function parseCsvRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQ = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQ) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') inQ = false;
      else cell += ch;
    } else if (ch === '"') {
      inQ = true;
    } else if (ch === ",") {
      row.push(cell.trim()); cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cell.trim());
      if (row.some((c) => c.length > 0)) rows.push(row);
      row = []; cell = "";
    } else {
      cell += ch;
    }
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell.trim());
    if (row.some((c) => c.length > 0)) rows.push(row);
  }
  return rows;
}

function linkBorrowerIfFound(draft: ParsedCaseDraft, borrowers: Borrower[]): ParsedCaseDraft {
  if (!borrowers.length) return draft;
  const dName = normStr(draft.borrowerName);
  const dMob = String(draft.mobile || "").replace(/\D/g, "").slice(-10);
  const matched = borrowers.find((b) => {
    const bMob = String(b.mobile || "").replace(/\D/g, "").slice(-10);
    if (dMob.length === 10 && bMob === dMob) return true;
    const bName = normStr(b.name || "");
    return Boolean(dName && bName && (bName === dName || bName.includes(dName) || dName.includes(bName)));
  });
  if (matched) {
    draft.borrowerId = matched.id || "";
    if (!draft.borrowerName || draft.borrowerName === "अज्ञात ग्राहक") draft.borrowerName = String(matched.name || "");
    if (!draft.mobile && matched.mobile) draft.mobile = String(matched.mobile);
    if (!draft.claimAmount && matched.principal) draft.claimAmount = Number(matched.principal) || 0;
  }
  return draft;
}

export function parseRawCaseText(rawText: string, fileName: string, borrowers: Borrower[]): ParsedCaseDraft[] {
  const clean = String(rawText || "")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, "\n")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .trim();
  if (!clean) return [];

  if (/^["\[{]/.test(clean)) {
    try {
      let parsed: any = JSON.parse(clean);
      for (let depth = 0; depth < 3 && typeof parsed === "string"; depth++) {
        const inner = parsed.trim();
        if (/^["\[{]/.test(inner)) parsed = JSON.parse(inner);
        else break;
      }
      const rawArr = Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.cases) ? parsed.cases : [parsed]);
      const objs = rawArr
        .map((item: any) => {
          if (typeof item === "string") {
            try { return JSON.parse(item); } catch { return null; }
          }
          return item;
        })
        .filter((x: any) => x && typeof x === "object");

      if (objs.length > 0) {
        return objs.map((x: any) => {
          const isEcourts = Boolean(x.cino || x.resparty_name || x.petparty_name || x.date_next_list);
          const rawRes = String(x.resparty_name || x.borrowerName || x.respondent || x.accused || x.partyName || x.name || "अज्ञात ग्राहक").trim();
          const rawType = String(x.type_name || x.caseType || "");
          const regNoStr = x.reg_no && x.reg_year ? `${rawType ? rawType + " " : ""}${x.reg_no}/${x.reg_year}` : "";
          const decisionDate = parseFlexibleDateIso(String(x.date_of_decision || ""));
          const dispName = String(x.disp_name || "").trim();
          const isDisposed = Boolean(decisionDate || dispName || x.status === "closed");
          const purpose = String(x.purpose_name || x.stage || x.caseStage || "").trim();
          const stage = isDisposed
            ? (dispName ? `निकाली (${dispName})` : "निकाली / तडजोड")
            : (purpose || detectStage(JSON.stringify(x)));

          const noteParts: string[] = [];
          if (x.petparty_name) noteParts.push(`वादी: ${String(x.petparty_name).trim()}`);
          const marathiRes = String(x.lresparty_name || "").trim();
          if (marathiRes.length >= 4) noteParts.push(`मराठी नाव: ${marathiRes}`);
          if (decisionDate) noteParts.push(`निर्णय दिनांक: ${decisionDate}`);
          if (x.note && String(x.note).trim()) noteParts.push(String(x.note).trim());
          if (!isEcourts && x.notes) noteParts.push(String(x.notes).trim());

          return linkBorrowerIfFound({
            borrowerName: rawRes,
            mobile: String(x.mobile || x.phone || "").trim(),
            caseType: (CASE_TYPE_LABELS[x.caseType as CaseTypeCode] ? x.caseType : detectCaseType(rawType || JSON.stringify(x))) as CaseTypeCode,
            cnr: String(x.cino || x.cnr || x.cnrNumber || x.CNR || "").trim().toUpperCase(),
            caseNo: (regNoStr || String(x.case_no || x.caseNo || x.caseNumber || x.registrationNo || "")).trim(),
            courtName: String(x.establishment_name || x.courtName || x.court || x.district_name || "").trim(),
            judgeName: String(x.court_no_desg_name || x.judgeName || x.judge || "").trim(),
            filingDate: parseFlexibleDateIso(String(x.filingDate || "")) || (x.fil_year && Number(x.fil_year) > 1990 ? `${x.fil_year}-01-01` : (x.reg_year && Number(x.reg_year) > 1990 ? `${x.reg_year}-01-01` : "")),
            stage,
            status: isDisposed ? "closed" : "active",
            nextHearingDate: parseFlexibleDateIso(String(x.date_next_list || x.nextHearingDate || x.nextDate || "")),
            lastHearingDate: parseFlexibleDateIso(String(x.date_last_list || "")),
            advocateName: String(x.advocateName || x.advocate || "").trim(),
            advocateMobile: String(x.advocateMobile || "").trim(),
            oppositeAdvocate: String(x.oppositeAdvocate || "").trim(),
            claimAmount: parseAmountNum(x.claimAmount || x.amount || 0),
            expensesTotal: parseAmountNum(x.expensesTotal || x.expenses || 0),
            recoveredTotal: parseAmountNum(x.recoveredTotal || x.recovered || 0),
            chequeBounceDate: parseFlexibleDateIso(String(x.chequeBounceDate || "")),
            noticeDate: parseFlexibleDateIso(String(x.noticeDate || "")),
            notes: noteParts.join(" • "),
            orderNote: isDisposed ? `निर्णय: ${dispName || "निकाली"}` : (purpose ? `eCourts: ${purpose}` : `eCourts सिंक: ${fileName}`),
            sourceFileName: fileName
          }, borrowers);
        });
      }
    } catch {
      // fall through to CSV / free text
    }
  }

  const firstLine = clean.split(/\r?\n/)[0] || "";
  if (fileName.toLowerCase().endsWith(".csv") || (firstLine.split(",").length >= 4 && clean.includes("\n"))) {
    const rows = parseCsvRows(clean);
    if (rows.length >= 2) {
      const hdr = rows[0].map((h) => h.toLowerCase());
      const col = (...keys: string[]) => hdr.findIndex((h) => keys.some((k) => h.includes(k)));
      const iName = col("name", "borrower", "respondent", "accused", "party", "ग्राहक");
      const iCnr = col("cnr");
      const iNo = col("case no", "case_no", "caseno", "reg");
      const iCourt = col("court", "कोर्ट");
      const iJudge = col("judge", "bench", "न्यायाधीश");
      const iStage = col("stage", "status", "purpose", "स्टेज");
      const iNext = col("next", "hearing", "tarikh", "पुढची");
      const iFile = col("filing", "filed", "दाखल");
      const iClaim = col("claim", "amount", "दावा", "रक्कम");
      const iExp = col("expense", "fee", "खर्च");
      const iRec = col("recover", "paid", "वसुली");
      const iAdv = col("advocate", "lawyer", "वकील");
      const iMob = col("mobile", "phone", "मोबाईल");
      const iNote = col("note", "order", "remark", "टीप");
      if (iName >= 0 || iCnr >= 0 || iNo >= 0) {
        return rows.slice(1).map((r) => {
          const joined = r.join(" ");
          return linkBorrowerIfFound({
            borrowerName: (iName >= 0 ? r[iName] : "") || "अज्ञात ग्राहक",
            mobile: iMob >= 0 ? r[iMob] : "",
            caseType: detectCaseType(joined),
            cnr: (iCnr >= 0 ? r[iCnr] : "").toUpperCase(),
            caseNo: iNo >= 0 ? r[iNo] : "",
            courtName: iCourt >= 0 ? r[iCourt] : "",
            judgeName: iJudge >= 0 ? r[iJudge] : "",
            filingDate: iFile >= 0 ? parseFlexibleDateIso(r[iFile]) : "",
            stage: (iStage >= 0 && r[iStage]) ? r[iStage] : detectStage(joined),
            nextHearingDate: iNext >= 0 ? parseFlexibleDateIso(r[iNext]) : "",
            advocateName: iAdv >= 0 ? r[iAdv] : "",
            claimAmount: iClaim >= 0 ? parseAmountNum(r[iClaim]) : 0,
            expensesTotal: iExp >= 0 ? parseAmountNum(r[iExp]) : 0,
            recoveredTotal: iRec >= 0 ? parseAmountNum(r[iRec]) : 0,
            notes: iNote >= 0 ? r[iNote] : "",
            sourceFileName: fileName
          }, borrowers);
        }).filter((d) => d.borrowerName !== "अज्ञात ग्राहक" || d.cnr || d.caseNo);
      }
    }
  }

  const cnrMatch = /\b([A-Z]{4}\d{12})\b/i.exec(clean);
  const caseNoMatch = /(?:SCC|RCC|RCS|Spl\.?\s*C\.?\s*S\.?|Summary\s*Suit|Cri\.?\s*M\.?\s*A\.?|Reg\.?\s*C\.?\s*S\.?|Exe\.?|Darkhast|Case\s*No\.?)[:\s#-]*([A-Z0-9\/\-]{2,26})/i.exec(clean);
  const nextDateMatch = /(?:Next\s*Hearing\s*Date|Next\s*Date|Next\s*Purpose\s*Date|पुढची\s*तारीख|सुनावणी\s*दिनांक)[:\s-]*([^\n,;]{6,26})/i.exec(clean);
  const filingDateMatch = /(?:Filing\s*Date|Date\s*of\s*Filing|Registration\s*Date|दाखल\s*दिनांक)[:\s-]*([^\n,;]{6,26})/i.exec(clean);
  const bounceDateMatch = /(?:Bounce\s*Date|Cheque\s*Return\s*Date|Dishonour\s*Date|चेक\s*बाऊन्स\s*दिनांक)[:\s-]*([^\n,;]{6,26})/i.exec(clean);
  const noticeDateMatch = /(?:Notice\s*Date|Legal\s*Notice\s*Date|नोटीस\s*दिनांक)[:\s-]*([^\n,;]{6,26})/i.exec(clean);
  const courtMatch = /(?:Court\s*Name|Court\s*Number\s*and\s*Judge|In\s*the\s*Court\s*of|कोर्टाचे\s*नाव|न्यायालय)[:\s-]*([^\n]{3,90})/i.exec(clean);
  const judgeMatch = /(?:Judge|Bench|Coram|Hon'?ble|न्यायाधीश)[:\s-]*([^\n]{3,70})/i.exec(clean);
  const stageMatch = /(?:Case\s*Stage|Purpose|Stage|स्टेज)[:\s-]*([^\n]{3,60})/i.exec(clean);
  const advMatch = /(?:Advocate|Counsel|वकील)[:\s-]*([^\n,;]{3,55})/i.exec(clean);
  const amtMatch = /(?:Claim\s*Amount|Cheque\s*Amount|Suit\s*Amount|Amount|दावा\s*रक्कम|रक्कम)[:\s-]*(?:₹|Rs\.?|INR)?\s*([0-9,]+(?:\.\d{1,2})?)/i.exec(clean)
    || /(?:₹|Rs\.?|INR)\s*([0-9,]{3,14}(?:\.\d{1,2})?)/i.exec(clean);
  const mobMatch = /\b([6-9]\d{9})\b/.exec(clean);

  let partyName = "";
  const partyPatterns = [
    /(?:Respondent|Accused|Defendant|Opposite\s*Party|प्रतिवादी|आरोपी|ग्राहक)\s*(?:and\s*Advocate)?[:\s-]*\n?\s*(?:1\)?\s*)?([^\n]{3,65})/i,
    /(?:Versus|V\/s\.?|Vs\.?)\s*\n?\s*(?:1\)?\s*)?([^\n]{3,65})/i
  ];
  for (const re of partyPatterns) {
    const pm = re.exec(clean);
    if (pm?.[1]) {
      const cand = pm[1].replace(/Advocate.*$/i, "").replace(/[.,;:\-]+$/, "").trim();
      if (cand.length >= 3) { partyName = cand; break; }
    }
  }
  if (!partyName) {
    const low = normStr(clean);
    const hit = borrowers.find((b) => {
      const bn = normStr(b.name || "");
      return bn.length >= 4 && low.includes(bn);
    });
    if (hit) partyName = String(hit.name || "");
  }
  if (!partyName) {
    partyName = fileName.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").trim() || "अज्ञात ग्राहक";
  }

  return [linkBorrowerIfFound({
    borrowerName: partyName.slice(0, 120),
    mobile: mobMatch?.[1] || "",
    caseType: detectCaseType(clean),
    cnr: cnrMatch?.[1]?.toUpperCase() || "",
    caseNo: caseNoMatch ? caseNoMatch[0].replace(/\s+/g, " ").trim().slice(0, 40) : "",
    courtName: courtMatch?.[1]?.trim().slice(0, 90) || "",
    judgeName: judgeMatch?.[1]?.trim().slice(0, 70) || "",
    filingDate: filingDateMatch ? parseFlexibleDateIso(filingDateMatch[1]) : "",
    stage: stageMatch?.[1] ? detectStage(stageMatch[1]) : detectStage(clean),
    nextHearingDate: nextDateMatch ? parseFlexibleDateIso(nextDateMatch[1]) : "",
    advocateName: advMatch?.[1]?.trim().slice(0, 55) || "",
    claimAmount: amtMatch ? parseAmountNum(amtMatch[1]) : 0,
    chequeBounceDate: bounceDateMatch ? parseFlexibleDateIso(bounceDateMatch[1]) : "",
    noticeDate: noticeDateMatch ? parseFlexibleDateIso(noticeDateMatch[1]) : "",
    orderNote: `फाईल अपलोड: ${fileName}`,
    notes: clean.slice(0, 260),
    sourceFileName: fileName
  }, borrowers)];
}

export async function parseUploadedCaseFile(file: File, borrowers: Borrower[]): Promise<{ drafts: ParsedCaseDraft[]; warning?: string }> {
  const name = file.name || "case_file";
  const isPdf = file.type === "application/pdf" || name.toLowerCase().endsWith(".pdf");
  if (isPdf) {
    const buf = await file.arrayBuffer();
    const { text, isScannedPdf } = await extractTextFromPdfBuffer(buf);
    if (!text || isScannedPdf) {
      return {
        drafts: [],
        warning: "ही PDF स्कॅन केलेली इमेज PDF आहे (यात मजकूर लेयर नाही). कृपया eCourts मधील मजकूर खालील बॉक्समध्ये पेस्ट करा किंवा .txt/.csv/.json फाईल अपलोड करा."
      };
    }
    return { drafts: parseRawCaseText(text, name, borrowers) };
  }
  const text = await file.text();
  return { drafts: parseRawCaseText(text, name, borrowers) };
}

export function buildCaseUpsertPlan(existingCases: CourtCase[], draft: ParsedCaseDraft): CaseUpsertPlan {
  const dCnr = String(draft.cnr || "").trim().toUpperCase();
  const dNo = normStr(draft.caseNo || "");
  const dName = normStr(draft.borrowerName || "");

  let match: CourtCase | undefined;
  let matchReason = "";

  if (dCnr) {
    match = existingCases.find((c) => c.cnr && c.cnr.toUpperCase() === dCnr);
    if (match) matchReason = `CNR जुळला (${dCnr})`;
  }
  if (!match && dNo) {
    match = existingCases.find((c) => c.caseNo && normStr(c.caseNo) === dNo);
    if (match) matchReason = `केस क्र. जुळला (${draft.caseNo})`;
  }
  if (!match && draft.borrowerId) {
    match = existingCases.find((c) => c.borrowerId && c.borrowerId === draft.borrowerId);
    if (match) matchReason = `ग्राहक खाते जुळले (${match.borrowerName})`;
  }
  if (!match && dName && dName !== normStr("अज्ञात ग्राहक")) {
    match = existingCases.find((c) => normStr(c.borrowerName) === dName);
    if (match) matchReason = `नाव जुळले (${match.borrowerName})`;
  }

  const nowIso = new Date().toISOString();
  const todayIso = getIstTodayIso(0);

  if (!match) {
    const hearings: CaseHearing[] = [];
    if (draft.nextHearingDate || draft.orderNote) {
      hearings.push({
        date: draft.lastHearingDate || todayIso,
        stage: draft.stage || "केस दाखल",
        orderNote: draft.orderNote || `स्मार्ट अपलोड (${draft.sourceFileName || "मजकूर"})`,
        nextDate: draft.nextHearingDate || ""
      });
    }
    const created = normalizeCaseRecord({
      id: "",
      borrowerId: draft.borrowerId || "",
      borrowerName: draft.borrowerName || "अज्ञात ग्राहक",
      mobile: draft.mobile || "",
      caseType: draft.caseType || "ni138",
      cnr: dCnr,
      caseNo: draft.caseNo || "",
      courtName: draft.courtName || "",
      judgeName: draft.judgeName || "",
      filingDate: draft.filingDate || todayIso,
      stage: draft.stage || "केस दाखल",
      status: (draft.status === "closed" || String(draft.stage || "").startsWith("निकाली")) ? "closed" : "active",
      nextHearingDate: draft.nextHearingDate || "",
      advocateName: draft.advocateName || "",
      advocateMobile: draft.advocateMobile || "",
      oppositeAdvocate: draft.oppositeAdvocate || "",
      claimAmount: draft.claimAmount || 0,
      expensesTotal: draft.expensesTotal || 0,
      recoveredTotal: draft.recoveredTotal || 0,
      chequeBounceDate: draft.chequeBounceDate || "",
      noticeDate: draft.noticeDate || "",
      notes: draft.notes || "",
      hearings,
      ledgerEntries: [],
      sourceFileName: draft.sourceFileName || "",
      createdAt: nowIso,
      updatedAt: nowIso
    }, "");
    return { action: "create", matchReason: "नवीन केस तयार होईल", mergedCase: created, changes: ["नवीन केस फाईल तयार"] };
  }

  const changes: string[] = [];
  const merged: CourtCase = {
    ...match,
    hearings: [...(match.hearings || [])],
    ledgerEntries: [...(match.ledgerEntries || [])],
    updatedAt: nowIso
  };

  const applyStr = (key: keyof CourtCase, val: string | undefined, label: string) => {
    const cleanVal = String(val || "").trim();
    if (cleanVal && cleanVal !== String(merged[key] || "").trim()) {
      (merged as any)[key] = cleanVal;
      changes.push(`${label}: ${cleanVal}`);
    }
  };

  applyStr("cnr", dCnr, "CNR");
  applyStr("caseNo", draft.caseNo, "केस क्र.");
  applyStr("courtName", draft.courtName, "कोर्ट");
  applyStr("judgeName", draft.judgeName, "न्यायाधीश");
  applyStr("filingDate", draft.filingDate, "दाखल दिनांक");
  applyStr("advocateName", draft.advocateName, "वकील");
  applyStr("advocateMobile", draft.advocateMobile, "वकील मोबाईल");
  applyStr("mobile", draft.mobile, "मोबाईल");
  applyStr("chequeBounceDate", draft.chequeBounceDate, "बाऊन्स दिनांक");
  applyStr("noticeDate", draft.noticeDate, "नोटीस दिनांक");
  if (draft.borrowerId && !merged.borrowerId) merged.borrowerId = draft.borrowerId;
  if (draft.claimAmount && draft.claimAmount > 0 && draft.claimAmount !== merged.claimAmount) {
    merged.claimAmount = draft.claimAmount;
    changes.push(`दावा रक्कम: ₹${draft.claimAmount.toLocaleString("en-IN")}`);
  }

  const nextChanged = Boolean(draft.nextHearingDate && draft.nextHearingDate !== merged.nextHearingDate);
  const stageChanged = Boolean(draft.stage && draft.stage !== merged.stage);
  if (nextChanged || stageChanged) {
    if (merged.nextHearingDate) {
      merged.hearings.unshift({
        date: merged.nextHearingDate,
        stage: merged.stage,
        orderNote: draft.orderNote || `स्मार्ट अपलोड अपडेट (${draft.sourceFileName || "फाईल"})`,
        nextDate: draft.nextHearingDate || ""
      });
    }
    if (draft.stage) {
      merged.stage = draft.stage;
      if (draft.status === "closed" || draft.stage.startsWith("निकाली")) merged.status = "closed";
      changes.push(`स्टेज: ${draft.stage}`);
    }
    if (draft.nextHearingDate) {
      merged.nextHearingDate = draft.nextHearingDate;
      changes.push(`पुढची तारीख: ${draft.nextHearingDate}`);
    }
  }
  if (!changes.length) changes.push("फाईलमधील माहिती आधीच अद्ययावत आहे (तारीख सिंक)");
  return { action: "update", matchReason, existingCase: match, mergedCase: merged, changes };
}

export function computeCasesPortfolioTotals(cases: CourtCase[]): {
  totalCount: number;
  activeCount: number;
  upcoming7Count: number;
  claimPaise: bigint;
  expensesPaise: bigint;
  recoveredPaise: bigint;
  netPendingPaise: bigint;
} {
  let activeCount = 0;
  let upcoming7Count = 0;
  let claimPaise = 0n;
  let expensesPaise = 0n;
  let recoveredPaise = 0n;
  for (const c of cases) {
    if (c.status === "active") {
      activeCount++;
      const d = diffDaysFromToday(c.nextHearingDate || "");
      if (d !== null && d >= 0 && d <= 7) upcoming7Count++;
    }
    claimPaise += toPaise(c.claimAmount || 0);
    expensesPaise += toPaise(c.expensesTotal || 0);
    recoveredPaise += toPaise(c.recoveredTotal || 0);
  }
  const gross = claimPaise + expensesPaise;
  const netPendingPaise = gross > recoveredPaise ? gross - recoveredPaise : 0n;
  return { totalCount: cases.length, activeCount, upcoming7Count, claimPaise, expensesPaise, recoveredPaise, netPendingPaise };
}

// VYAJ_LIVE_ECOURTS_SYNC_V1: Cloudflare Worker Live eCourts Auto-Sync
export type EcourtsLiveProvider = "ecourtsindia" | "kleopatra" | "custom";

export interface EcourtsLiveConfig {
  provider: EcourtsLiveProvider;
  proxyUrl: string;
  proxyAuthToken?: string;
  apiKey?: string;
}

const ECOURTS_LIVE_CFG_KEY = "vyaj_aap_ecourts_live_cfg_v1";

export function loadEcourtsLiveConfig(): EcourtsLiveConfig {
  try {
    const raw = localStorage.getItem(ECOURTS_LIVE_CFG_KEY);
    if (raw) {
      const p = JSON.parse(raw) as Partial<EcourtsLiveConfig>;
      const provider: EcourtsLiveProvider = p.provider === "kleopatra" || p.provider === "custom" ? p.provider : "ecourtsindia";
      return {
        provider,
        proxyUrl: typeof p.proxyUrl === "string" ? p.proxyUrl.trim().replace(/\/+$/, "") : "",
        proxyAuthToken: typeof p.proxyAuthToken === "string" ? p.proxyAuthToken.trim() : "",
        apiKey: typeof p.apiKey === "string" ? p.apiKey.trim() : ""
      };
    }
  } catch { /* ignore */ }
  return { provider: "ecourtsindia", proxyUrl: "", proxyAuthToken: "", apiKey: "" };
}

export function saveEcourtsLiveConfig(cfg: EcourtsLiveConfig): void {
  localStorage.setItem(ECOURTS_LIVE_CFG_KEY, JSON.stringify({
    provider: cfg.provider,
    proxyUrl: cfg.proxyUrl.trim().replace(/\/+$/, ""),
    proxyAuthToken: (cfg.proxyAuthToken || "").trim(),
    apiKey: (cfg.apiKey || "").trim()
  }));
}

function buildEcourtsHeaders(cfg: EcourtsLiveConfig): Record<string, string> {
  const h: Record<string, string> = { "Content-Type": "application/json", Accept: "application/json" };
  if (cfg.proxyAuthToken?.trim()) h["X-Proxy-Token"] = cfg.proxyAuthToken.trim();
  if (cfg.apiKey?.trim()) h["X-Ecourts-Api-Key"] = cfg.apiKey.trim();
  return h;
}

export async function testEcourtsLiveProxy(cfg: EcourtsLiveConfig): Promise<{ ok: boolean; message: string }> {
  const base = cfg.proxyUrl.trim().replace(/\/+$/, "");
  if (!/^https?:\/\/.+/i.test(base)) return { ok: false, message: "कृपया https:// ने सुरू होणारी वैध Proxy URL टाका." };
  try {
    const res = await fetch(`${base}/health`, { method: "GET", headers: buildEcourtsHeaders(cfg) });
    if (!res.ok) return { ok: false, message: `Proxy HTTP ${res.status}` };
    const body = await res.json().catch(() => ({})) as Record<string, unknown>;
    return { ok: true, message: body.hasServerApiKey === true ? "कनेक्ट झाले (Server API Key सक्रिय)" : "कनेक्ट झाले (Client API Key मोड)" };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? `नेटवर्क/CORS त्रुटी: ${e.message}` : "कनेक्शन अयशस्वी" };
  }
}

function pickLiveStr(obj: Record<string, unknown> | null, keys: string[]): string {
  if (!obj) return "";
  for (const k of keys) {
    const v = obj[k];
    if (typeof v === "string" && v.trim()) return v.trim();
  }
  return "";
}

export async function syncSingleCaseLiveFromEcourts(
  existing: CourtCase,
  cfg: EcourtsLiveConfig
): Promise<{ updated: CourtCase; changed: boolean; summary: string }> {
  const cnr = String(existing.cnr || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (!/^[A-Z]{4}\d{12}$/.test(cnr)) throw new Error("या केससाठी वैध १६-अक्षरी CNR नंबर नाही.");
  const base = cfg.proxyUrl.trim().replace(/\/+$/, "");
  if (!/^https?:\/\/.+/i.test(base)) throw new Error("आधी अपलोड/Sync टॅबमध्ये Proxy URL सेव्ह करा.");

  const res = await fetch(`${base}/api/ecourts/case`, {
    method: "POST",
    headers: buildEcourtsHeaders(cfg),
    body: JSON.stringify({ cnr, provider: cfg.provider, refresh: true })
  });
  if (!res.ok) {
    const txt = await res.text().catch(() => "");
    throw new Error(`eCourts त्रुटी (HTTP ${res.status}): ${txt.slice(0, 120)}`);
  }
  const raw = await res.json() as Record<string, unknown>;
  const data = (raw.data && typeof raw.data === "object" ? raw.data : raw) as Record<string, unknown>;
  const ccd = (data.courtCaseData && typeof data.courtCaseData === "object" ? data.courtCaseData : data) as Record<string, unknown>;
  const statusObj = (ccd.caseStatus && typeof ccd.caseStatus === "object" ? ccd.caseStatus : ccd) as Record<string, unknown>;

  const nextIso = parseFlexibleDateIso(
    pickLiveStr(statusObj, ["nextHearingDate", "next_hearing_date", "date_next_list", "nextDate"]) ||
    pickLiveStr(ccd, ["nextHearingDate", "next_hearing_date", "date_next_list"])
  );
  const decisionIso = parseFlexibleDateIso(
    pickLiveStr(statusObj, ["decisionDate", "date_of_decision", "disposalDate"]) ||
    pickLiveStr(ccd, ["decisionDate", "date_of_decision"])
  );
  const dispNature = pickLiveStr(statusObj, ["natureOfDisposal", "disp_name", "disposalNature"]);
  const rawStage = pickLiveStr(statusObj, ["caseStage", "stageOfCase", "purpose_name", "stage", "status"]);
  const courtName = pickLiveStr(ccd, ["courtName", "establishment_name", "court"]);
  const judgeName = pickLiveStr(statusObj, ["courtNumberAndJudge", "court_no_desg_name", "judgeName", "judge"]);

  const changes: string[] = [];
  const merged: CourtCase = { ...existing, hearings: [...(existing.hearings || [])], updatedAt: new Date().toISOString() };

  if (nextIso && (!merged.nextHearingDate || nextIso > merged.nextHearingDate)) {
    if (merged.nextHearingDate && merged.nextHearingDate !== nextIso) {
      merged.hearings.unshift({
        date: merged.nextHearingDate,
        stage: merged.stage,
        orderNote: "eCourts Live Sync द्वारे नवीन तारीख अपडेट",
        nextDate: nextIso
      });
    }
    merged.nextHearingDate = nextIso;
    changes.push(`पुढची तारीख: ${nextIso}`);
  }
  if (dispNature || /disposed|decided|dismissed|decreed/i.test(rawStage)) {
    merged.status = "closed";
    merged.stage = dispNature ? `निकाली (${dispNature})` : "निकाली (Disposed)";
    if (decisionIso) merged.nextHearingDate = decisionIso;
    changes.push(`स्थिती: ${merged.stage}`);
  } else if (rawStage && rawStage !== merged.stage) {
    merged.stage = rawStage;
    changes.push(`स्टेज: ${rawStage}`);
  }
  if (courtName && !merged.courtName) { merged.courtName = courtName; changes.push("कोर्ट अपडेट"); }
  if (judgeName && judgeName !== merged.judgeName) { merged.judgeName = judgeName; changes.push("न्यायाधीश/रूम अपडेट"); }

  return {
    updated: merged,
    changed: changes.length > 0,
    summary: changes.length ? changes.join(" • ") : "माहिती आधीच अद्ययावत आहे"
  };
}

// VYAJ_CASES_PRO_P3_V1: Pro Litigation Types & BigInt Calculators
export type CasePriority = "urgent" | "high" | "normal";

export interface CaseTask {
  id: string;
  title: string;
  dueDate?: string;
  done: boolean;
  priority: CasePriority;
}

export function computeCourtInterestPaise(
  principalInr: number,
  annualPct: number,
  startIso?: string,
  endIso?: string
): { days: number; interestPaise: bigint; totalPaise: bigint } {
  const pPaise = toPaise(principalInr > 0 ? principalInr : 0);
  if (pPaise <= 0n || !Number.isFinite(annualPct) || annualPct <= 0 || !startIso) {
    return { days: 0, interestPaise: 0n, totalPaise: pPaise };
  }
  const sMs = Date.parse(`${startIso}T00:00:00Z`);
  const eMs = Date.parse(`${endIso || getIstTodayIso(0)}T00:00:00Z`);
  if (!Number.isFinite(sMs) || !Number.isFinite(eMs) || eMs <= sMs) {
    return { days: 0, interestPaise: 0n, totalPaise: pPaise };
  }
  const days = Math.floor((eMs - sMs) / 86400000);
  const bps = BigInt(Math.round(annualPct * 100));
  const interestPaise = (pPaise * bps * BigInt(days)) / 3650000n;
  return { days, interestPaise, totalPaise: pPaise + interestPaise };
}

export function computeMaharashtraSec43RefundPaise(courtFeePaidInr: number, mode?: string): { pct: number; refundPaise: bigint } {
  const feePaise = toPaise(courtFeePaidInr > 0 ? courtFeePaidInr : 0);
  if (feePaise <= 0n || !mode) return { pct: 0, refundPaise: 0n };
  if (/Lok Adalat|Mediation|Sec 21|Sec 89/i.test(mode)) return { pct: 100, refundPaise: feePaise };
  if (/Consent|OTS|Compromise/i.test(mode)) return { pct: 50, refundPaise: feePaise / 2n };
  return { pct: 0, refundPaise: 0n };
}

// VYAJ_SMART_PDF_PRO_B_V1: Smart Legal PDF Extractor (Plaint/Judgment/Decree/Salary Slip + CNR Decoder + Words-to-Rupees + CPC Sec 60)
export type LegalPdfDocKind = "Plaint" | "Judgment" | "Decree" | "SalarySlip" | "eCourts" | "General";

export interface SmartPdfAnalysis {
  docKind: LegalPdfDocKind;
  drafts: ParsedCaseDraft[];
  decodedCourt?: string;
  courtInterestPct?: number;
  decreePrincipal?: number;
  netSalaryInr?: number;
  attachableSalaryPaise?: bigint;
  warning?: string;
}

const CNR_COURT_PREFIX_MAP: Record<string, string> = {
  MHCC: "City Civil & Sessions Court, Mumbai",
  MHMM: "Metropolitan Magistrate Court, Mumbai",
  MHSC: "Small Causes Court, Mumbai",
  MHHC: "Bombay High Court",
  MHTH: "District & Sessions Court, Thane",
  MHPL: "District & Sessions Court, Palghar",
  MHPU: "District & Sessions Court, Pune",
  MHNG: "District & Sessions Court, Nagpur",
  MHNS: "District & Sessions Court, Nashik",
  MHAU: "District & Sessions Court, Aurangabad",
  MHRG: "District & Sessions Court, Raigad",
  MHKO: "District & Sessions Court, Kolhapur"
};

export function decodeIndianCnr(rawCnr: string): string | undefined {
  const clean = String(rawCnr || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (!/^[A-Z]{4}\d{12}$/.test(clean)) return undefined;
  return CNR_COURT_PREFIX_MAP[clean.slice(0, 4)] || `District Court (${clean.slice(0, 4)})`;
}

export function computeCpcSec60AttachablePaise(netSalaryInr: number): bigint {
  const netP = toPaise(netSalaryInr > 0 ? netSalaryInr : 0);
  const exemptP = 100000n; // Rs 1,000 statutory exemption under CPC Sec 60(1)(i)
  if (netP <= exemptP) return 0n;
  return (netP - exemptP) / 3n;
}

function parseIndianWordsToRupees(text: string): number {
  const m = text.match(/(?:rupees|rs\.?)\s+([a-z\s-]+?)(?:\s+only|\.|,|\n|$)/i);
  if (!m || !m[1]) return 0;
  const words = m[1].toLowerCase().replace(/[^a-z\s]/g, " ").split(/\s+/).filter(Boolean);
  const small: Record<string, number> = {
    zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9,
    ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19,
    twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90
  };
  let total = 0;
  let current = 0;
  for (const w of words) {
    if (w === "and") continue;
    if (w in small) current += small[w];
    else if (w === "hundred") current = (current || 1) * 100;
    else if (w === "thousand") { total += (current || 1) * 1000; current = 0; }
    else if (w === "lakh" || w === "lakhs" || w === "lac" || w === "lacs") { total += (current || 1) * 100000; current = 0; }
    else if (w === "crore" || w === "crores") { total += (current || 1) * 10000000; current = 0; }
  }
  return total + current;
}

function identifyLegalPdfKind(text: string, fileName: string): LegalPdfDocKind {
  const low = `${fileName} ${text.slice(0, 6000)}`.toLowerCase();
  if (/mycases|cino|resparty_name/.test(low)) return "eCourts";
  if (/salary\s*slip|pay\s*slip|net\s*pay|basic\s*pay|gross\s*salary|deductions/.test(low)) return "SalarySlip";
  if (/decree\s*in\s*original|decreed\s*with\s*costs|order\s*and\s*decree|drawn\s*up\s*decree/.test(low)) return "Decree";
  if (/judgment|judgement|pronounced\s*in\s*open\s*court|suit\s*is\s*(?:partly\s*)?decreed/.test(low)) return "Judgment";
  if (/plaint|summary\s*suit|order\s*xxxvii|order\s*37|plaintiff\s*prays|versus/.test(low)) return "Plaint";
  return "General";
}

export async function parseAdvancedCourtPdfFile(file: File, borrowers: Borrower[]): Promise<SmartPdfAnalysis> {
  const lower = file.name.toLowerCase();
  let rawText = "";
  let warning: string | undefined;

  if (lower.endsWith(".pdf") || file.type === "application/pdf") {
    const buf = await file.arrayBuffer();
    const res = await extractTextFromPdfBuffer(buf);
    rawText = res.text;
    if (res.isScannedPdf) {
      warning = "ही स्कॅन केलेली इमेज PDF आहे. अचूक निकालासाठी eCourts मजकूर किंवा myCases.txt अपलोड करा.";
    }
  } else {
    rawText = await file.text();
  }

  const docKind = identifyLegalPdfKind(rawText, file.name);
  const baseDrafts = parseRawCaseText(rawText, file.name, borrowers);

  // Extract additional legal intelligence (words amount, court interest rate, CNR court decode, salary slip)
  const cnrMatch = rawText.toUpperCase().match(/\b([A-Z]{4}\d{12})\b/);
  const decodedCourt = cnrMatch ? decodeIndianCnr(cnrMatch[1]) : undefined;
  const wordsAmt = parseIndianWordsToRupees(rawText);
  const rateMatch = rawText.match(/(?:interest\s*(?:@|at\s*(?:the\s*rate\s*of)?)?\s*)(\d{1,2}(?:\.\d{1,2})?)\s*%/i);
  const courtInterestPct = rateMatch ? Number(rateMatch[1]) : undefined;

  let netSalaryInr: number | undefined;
  let attachableSalaryPaise: bigint | undefined;
  if (docKind === "SalarySlip") {
    const netMatch = rawText.match(/(?:net\s*(?:pay|salary|payable)|take\s*home)[^\d]{0,20}(?:rs\.?|₹)?\s*([\d,]+(?:\.\d{1,2})?)/i);
    if (netMatch && netMatch[1]) {
      const n = Number(netMatch[1].replace(/,/g, ""));
      if (Number.isFinite(n) && n > 0) {
        netSalaryInr = n;
        attachableSalaryPaise = computeCpcSec60AttachablePaise(n);
      }
    }
  }

  // Enrich single-PDF drafts with decoded court, words-amount, Summary 37 / Decreed stage
  if (baseDrafts.length === 1 && docKind !== "eCourts") {
    const d = baseDrafts[0];
    if (!d.courtName && decodedCourt) d.courtName = decodedCourt;
    if ((!d.claimAmount || d.claimAmount <= 0) && wordsAmt > 0) d.claimAmount = wordsAmt;
    if (docKind === "Plaint" && /summary\s*suit|order\s*37|order\s*xxxvii/i.test(rawText)) {
      d.caseType = "summary37";
    }
    if (docKind === "Judgment" || docKind === "Decree") {
      d.stage = `निकाली (${docKind.toUpperCase()})`;
      d.status = "closed";
    }
    const vsMatch = rawText.match(/(?:versus|v\/s\.?|vs\.?)\s*\n+\s*(?:mr\.?|mrs\.?|ms\.?|shri\.?)?\s*([A-Z][A-Za-z.\s]{3,45})/i);
    if (vsMatch && vsMatch[1] && (!d.borrowerName || d.borrowerName === file.name.replace(/\.[^.]+$/, ""))) {
      d.borrowerName = vsMatch[1].trim().replace(/\s+/g, " ");
    }
  }

  return {
    docKind,
    drafts: baseDrafts,
    decodedCourt,
    courtInterestPct: courtInterestPct && courtInterestPct > 0 && courtInterestPct <= 36 ? courtInterestPct : undefined,
    decreePrincipal: wordsAmt > 0 ? wordsAmt : baseDrafts[0]?.claimAmount,
    netSalaryInr,
    attachableSalaryPaise,
    warning
  };
}

// VYAJ_CASES_VAULT_C_V1: Court Document Vault Slots & Darkhast / Order 21 Rule 22 Engine
export interface CourtCaseDoc {
  slot: string;
  fileName: string;
  mimeType: string;
  dataUrl: string;
  uploadedAt: string;
}

export const COURT_DOC_SLOTS: Array<{ key: string; label: string }> = [
  { key: "plaint", label: "Plaint (दावा अर्ज)" },
  { key: "summons", label: "Summons / Bailiff Report" },
  { key: "ws", label: "Written Statement / Leave to Defend" },
  { key: "judgment", label: "Judgment (न्यायनिर्णय)" },
  { key: "decree", label: "Decree (हुकूमनामा)" },
  { key: "darkhast", label: "Darkhast (अंमलबजावणी अर्ज)" },
  { key: "show_cause", label: "Show Cause Notice (O21 R22)" },
  { key: "garnishee", label: "Garnishee / Salary Attachment" },
  { key: "settlement", label: "Settlement / Consent Terms / Order" }
];

export function computeDarkhastAlert(decreeDateIso?: string): {
  daysSinceDecree: number;
  daysRemaining12Yr: number;
  requiresOrder21Rule22: boolean;
} | null {
  if (!decreeDateIso) return null;
  const dMs = Date.parse(`${decreeDateIso}T00:00:00Z`);
  const tMs = Date.parse(`${getIstTodayIso(0)}T00:00:00Z`);
  if (!Number.isFinite(dMs) || !Number.isFinite(tMs) || tMs < dMs) return null;
  const daysSinceDecree = Math.floor((tMs - dMs) / 86400000);
  const total12YrDays = 4383;
  return {
    daysSinceDecree,
    daysRemaining12Yr: Math.max(0, total12YrDays - daysSinceDecree),
    requiresOrder21Rule22: daysSinceDecree > 730
  };
}
