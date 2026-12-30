import type { Borrower, LedgerResult } from "../types/domain.js";
import { toPaise, formatPaiseInr, compareYm, nextYm, getIstTodayIso, getIstCurrentYm, getIstParts } from "./ledger-v16.js";

export interface RepaymentHistoryStats {
  elapsedMonths: number;
  fullyPaidPast: number;
  partialPast: number;
  validPayCount: number;
  repaymentRatePct: number;
}

export interface CustomerRiskResult {
  level: "closed" | "low" | "medium" | "high";
  icon: string;
  label: string;
  color: string;
  score: number;
  reasons: string[];
  historyStats: RepaymentHistoryStats | null;
}

// =========================================================================
// १. प्रत्यक्ष परतफेडीच्या इतिहासावर आधारित Customer Risk इंजिन
// (सरकारी / खासगी नोकरीचा कोणताही वापर नाही — फक्त वास्तविक पेमेंट वर्तन)
// =========================================================================
function evaluateRepaymentHistory(b: Borrower, targetYm: string): RepaymentHistoryStats {
  const startYm = String(b?.startYm || "").trim().slice(0, 7);
  const curYm = String(targetYm || getIstCurrentYm()).trim().slice(0, 7);
  const paidMonths = b?.paidMonths || {};
  const partialPayments = b?.partialPayments || {};

  // गेल्या जास्तीत जास्त २४ पूर्ण झालेल्या महिन्यांतील वेळेवर परतफेडीचा इतिहास काढा
  let elapsedMonths = 0;
  let fullyPaidPast = 0;
  let partialPast = 0;

  if (/^\d{4}-\d{2}$/.test(startYm) && compareYm(startYm, curYm) < 0) {
    let cursor = startYm;
    let guard = 0;
    const monthsList: string[] = [];
    while (compareYm(cursor, curYm) < 0 && guard < 120) {
      monthsList.push(cursor);
      cursor = nextYm(cursor);
      guard += 1;
    }
    const recentMonths = monthsList.slice(-24);
    elapsedMonths = recentMonths.length;
    recentMonths.forEach((m) => {
      if (paidMonths[m]) fullyPaidPast += 1;
      else if (toPaise(partialPayments[m] || 0) > 0n) partialPast += 1;
    });
  }

  // Passbook मधील रद्द न झालेल्या प्रत्यक्ष जमा नोंदी मोजा
  const validPayCount = (Array.isArray(b?.paymentHistory) ? b.paymentHistory : [])
    .filter((p) => p && !p.isReversed && p.type !== "PAYMENT_REVERSAL" && toPaise(p.amount || 0) > 0n)
    .length;

  const repaymentRatePct = elapsedMonths > 0
    ? Math.round(((fullyPaidPast + partialPast * 0.5) / elapsedMonths) * 100)
    : 100;

  return { elapsedMonths, fullyPaidPast, partialPast, validPayCount, repaymentRatePct };
}

export function computeCustomerRisk(b: Borrower, ledger: Partial<LedgerResult> & { isClosed?: boolean }, todayIso: string = getIstTodayIso()): CustomerRiskResult {
  if (!b || ledger?.isClosed || b.accountStatus === "closed") {
    return {
      level: "closed",
      icon: "●",
      label: "बंद खाते",
      color: "var(--muted)",
      score: 0,
      reasons: ["खाते बंद आहे"],
      historyStats: null
    };
  }

  let score = 0;
  const reasons: string[] = [];

  const mIntP = toPaise(ledger?.monthlyInterest || 0);
  const pastDueP = toPaise(ledger?.pastDue || 0);
  const remCurP = toPaise(ledger?.remainingThisMonth || 0);
  const totPayP = toPaise(ledger?.totalPayable || 0);
  const pastPendingMonthsCount = (ledger?.pastPendingMonths || []).filter((x) => x.remaining > 0).length;
  const hist = evaluateRepaymentHistory(b, ledger?.ym || getIstCurrentYm());

  // १. मागील थकीत महिने व थकबाकीचे प्रमाण (सर्वाधिक महत्त्व)
  if (pastDueP > 0n) {
    if (pastPendingMonthsCount >= 3 || (mIntP > 0n && pastDueP >= mIntP * 3n)) {
      score += 58;
      reasons.push(`${Math.max(3, pastPendingMonthsCount)} महिन्यांची मोठी थकबाकी (${formatPaiseInr(pastDueP)})`);
    } else if (pastPendingMonthsCount >= 2 || (mIntP > 0n && pastDueP >= mIntP * 2n)) {
      score += 46;
      reasons.push(`२ महिन्यांची थकबाकी (${formatPaiseInr(pastDueP)})`);
    } else if (mIntP > 0n && pastDueP >= mIntP) {
      score += 32;
      reasons.push(`१ महिन्याची मागील थकबाकी (${formatPaiseInr(pastDueP)})`);
    } else {
      score += 18;
      reasons.push(`मागील अर्धवट बाकी (${formatPaiseInr(pastDueP)})`);
    }
  }

  // २. प्रत्यक्ष परतफेडीच्या इतिहासाचा दर (नोकरीऐवजी खऱ्या पेमेंट ट्रॅक रेकॉर्डवर आधारित)
  if (hist.elapsedMonths >= 2) {
    if (hist.repaymentRatePct < 45) {
      score += 22;
      reasons.push(`परतफेड इतिहास कमकुवत (${hist.fullyPaidPast}/${hist.elapsedMonths} महिने पूर्ण)`);
    } else if (hist.repaymentRatePct < 75) {
      score += 10;
      reasons.push(`अनियमित परतफेड (${hist.repaymentRatePct}%)`);
    } else if (hist.repaymentRatePct >= 90 && hist.fullyPaidPast >= 3 && pastDueP === 0n) {
      score = Math.max(0, score - 8);
    }
  }

  // ३. तुटलेले / निघून गेलेले वायदे (पुढचा नवीन वायदा असल्यास दुहेरी दंड टाळा)
  const pendingDates = new Set<string>();
  const doneDates = new Set<string>();

  if (Array.isArray(b.promiseList)) {
    b.promiseList.forEach((p) => {
      if (!p || !p.date) return;
      const s = String(p.date).slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return;
      if (p.status === "done") doneDates.add(s);
      else pendingDates.add(s);
    });
  }
  [b.promiseDate1, b.promiseDate2, b.promiseDate3].forEach((d) => {
    const s = String(d || "").slice(0, 10);
    if (/^\d{4}-\d{2}-\d{2}$/.test(s) && !doneDates.has(s)) pendingDates.add(s);
  });

  let expiredPromises = 0;
  let hasUpcomingPromise = false;
  pendingDates.forEach((d) => {
    if (d < todayIso) expiredPromises += 1;
    else hasUpcomingPromise = true;
  });

  if (totPayP > 0n && expiredPromises > 0) {
    const weight = hasUpcomingPromise ? 0.5 : 1;
    if (expiredPromises >= 2) {
      score += Math.round(24 * weight);
      reasons.push(`${expiredPromises} वायदे वेळेवर पूर्ण झाले नाहीत`);
    } else {
      score += Math.round(14 * weight);
      reasons.push("१ वायदा तारीख निघून गेली");
    }
  }

  // ४. चालू महिन्याच्या देय तारखेपेक्षा विलंब
  const parsedTodayDay = /^\d{4}-\d{2}-(\d{2})/.exec(todayIso);
  const todayDay = parsedTodayDay ? parseInt(parsedTodayDay[1], 10) : getIstParts().day;
  const dueDay = Number(b.interestDay || 0);
  if (ledger?.status !== "paid" && remCurP > 0n) {
    if (dueDay > 0 && todayDay > dueDay) {
      score += 14;
      reasons.push(`देय तारीख (${dueDay}) उलटली`);
    } else if (ledger?.status === "partial") {
      score += 6;
      reasons.push("चालू महिना अर्धवट जमा");
    }
  }

  score = Math.max(0, Math.min(100, score));

  if (totPayP === 0n && pastDueP === 0n) {
    const goodTxt = hist.fullyPaidPast >= 2
      ? `उत्कृष्ट परतफेड इतिहास (${hist.fullyPaidPast} महिने पूर्ण जमा)`
      : "सर्व व्याज वेळेवर पूर्ण जमा";
    return {
      level: "low",
      icon: "●",
      label: "वेळेवर / सुरक्षित",
      color: "var(--accent-2)",
      score: 0,
      reasons: [goodTxt],
      historyStats: hist
    };
  }

  if (score >= 50) {
    return {
      level: "high",
      icon: "●",
      label: "जास्त जोखीम",
      color: "var(--danger)",
      score,
      reasons: reasons.length ? reasons : ["मोठी थकबाकी प्रलंबित"],
      historyStats: hist
    };
  }

  if (score >= 20) {
    return {
      level: "medium",
      icon: "●",
      label: "मध्यम जोखीम",
      color: "var(--warn)",
      score,
      reasons: reasons.length ? reasons : ["परतफेडीवर लक्ष देणे आवश्यक"],
      historyStats: hist
    };
  }

  return {
    level: "low",
    icon: "●",
    label: "वेळेवर / सुरक्षित",
    color: "var(--accent-2)",
    score,
    reasons: reasons.length ? reasons : (hist.fullyPaidPast > 0 ? [`नियमित परतफेड (${hist.repaymentRatePct}%)`] : ["नियमित खाते"]),
    historyStats: hist
  };
}
