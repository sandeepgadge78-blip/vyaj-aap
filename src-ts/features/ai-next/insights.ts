import type { Borrower } from "../../types/domain.js";
import {
  computeBorrowerLedger,
  parseStrictDate,
  divRoundHalfUp,
  formatPaiseInr,
  toPaise,
} from "../../core/ledger-v16.js";
import { generateQrSvgDataUrl } from "../../ui/qr-offline.js";
import { rupees } from "../../data/ai-plan.js";

export function explainBorrowerOutstanding(b: Borrower, ym: string, asOfIso: string) {
  const l = computeBorrowerLedger(b, ym, { asOfIso });
  return {
    valuePaise: l.totalPayablePaise,
    formulaMr: "मागील व्याज + चालू बाकी + शुल्क = " + formatPaiseInr(l.totalPayablePaise),
  };
}

export function computeBusinessIntelligence(accounts: Borrower[], ym: string, asOfIso: string) {
  let totalPrincipalPaise = 0n,
    expected = 0n,
    paid = 0n;
  for (const b of accounts) {
    if (b.isDeleted || b.accountStatus === "closed" || (b.startYm || "") > ym) continue;
    const l = computeBorrowerLedger(b, ym, { asOfIso });
    totalPrincipalPaise += l.principalPaise;
    expected += l.monthlyInterestPaise;
    paid += l.paidThisMonthPaise;
  }
  return {
    totalPrincipalPaise,
    collectionRatePercent: expected ? Number(divRoundHalfUp(100n * paid, expected)) : 0,
    forecastDisclaimerMr: "अंदाज हमी देत नाही.",
  };
}
export function buildMorningRecoveryPriorityList(
  accounts: Borrower[],
  ym: string,
  asOfIso: string,
  business = "",
) {
  return accounts
    .filter((b) => !b.isDeleted && b.accountStatus !== "closed" && (b.startYm || "") <= ym)
    .map((b) => {
      const ledger = computeBorrowerLedger(b, ym, { asOfIso });
      const hasTodayPromise =
        b.promiseList?.some((p) => p.date === asOfIso && p.status === "pending") ?? false;
      return {
        borrowerId: b.id,
        name: b.name,
        hasTodayPromise,
        requiresExplicitUserTap: true,
        due: ledger.totalPayablePaise,
        respectfulReminderMr: business + " · नम्र आठवण. कृपया तुमचा हिशोब तपासा.",
      };
    })
    .filter((x) => x.due > 0n)
    .sort((a, b) =>
      a.hasTodayPromise !== b.hasTodayPromise
        ? a.hasTodayPromise
          ? -1
          : 1
        : a.due === b.due
          ? 0
          : a.due > b.due
            ? -1
            : 1,
    );
}
export function reconcileBankEntries(
  entries: Array<{ date: string; amountPaise: bigint; narration: string; refId: string }>,
  accounts: Borrower[],
) {
  const payments = accounts
    .filter((b) => !b.isDeleted)
    .flatMap((b) => (b.paymentHistory || []).map((p) => ({ p, name: b.name })));
  return entries.map((e) => {
    const hits = payments.filter(
      ({ p, name }) =>
        !!name &&
        e.narration.includes(name) &&
        !p.isReversed &&
        ["Bank", "UPI"].includes(p.mode || "") &&
        p.date?.slice(0, 10) === e.date &&
        toPaise(p.amount) === e.amountPaise,
    );
    const p = hits.length === 1 ? hits[0].p : undefined;
    return {
      refId: e.refId,
      status: p ? "matched" : hits.length ? "ambiguous" : "unmatched",
      matchedTxId: p?.txId || p?.id,
      requiresReview: true,
    };
  });
}
export function runDataQualityAndIntegrityAudit(accounts: Borrower[]) {
  const issues = [];
  for (const b of accounts) {
    if (b.isDeleted) continue;
    if (!/^[6-9]\d{9}$/.test(b.mobile || "")) issues.push({ id: b.id, code: "missing_mobile" });
    if (!parseStrictDate(b.loanDate).valid) issues.push({ id: b.id, code: "invalid_date" });
  }
  return issues;
}
export function evaluateBusinessAlerts(accounts: Borrower[], ym: string) {
  return accounts
    .filter((b) => !b.isDeleted && computeBorrowerLedger(b, ym).pastDuePaise > 0n)
    .map((b) => ({ id: b.id, code: "past_due" }));
}
export function buildOfflineReceiptWithUpiQr(o: {
  borrower: Borrower;
  remainingBalancePaise: bigint;
  paidAmountPaise: bigint;
  ledgerMonth: string;
  paymentDate: string;
  bizName: string;
  merchantUpiId: string;
}) {
  if (
    !o.borrower.id ||
    o.borrower.isDeleted ||
    !parseStrictDate(o.paymentDate).valid ||
    o.paidAmountPaise <= 0n ||
    !/^[a-zA-Z0-9._-]+@[a-zA-Z0-9.-]+$/.test(o.merchantUpiId) ||
    o.remainingBalancePaise <= 0n
  )
    return { ok: false };
  const params = new URLSearchParams({
    pa: o.merchantUpiId,
    pn: o.bizName,
    am: rupees(String(o.remainingBalancePaise)),
    cu: "INR",
  });
  const upiUri = "upi://pay?" + params;
  return { ok: true, upiUri, qrSvgDataUrl: generateQrSvgDataUrl(upiUri), draftOnly: true };
}
