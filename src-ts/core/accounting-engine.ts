// Vyaj Hishob Vahi v4.0 - Double-Entry General Ledger, P&L, Balance Sheet, Tally XML, NPA/DPD & ITR Engine (src-ts/core/accounting-engine.ts)
// Layer: core (100% BigInt Paise — zero floating-point drift)

import type { Borrower } from "../types/domain.js";
import {
  toPaise,
  paiseToRupees,
  divRoundHalfUp,
  parseStrictDate,
  diffDaysStrict,
  getIstTodayIso,
  extractYm
} from "./ledger-v16.js";

export interface ChartAccountDef {
  code: string;
  name: string;
  type: "asset" | "liability" | "equity" | "income" | "expense";
}

export const CHART_OF_ACCOUNTS: readonly ChartAccountDef[] = Object.freeze([
  { code: "1001", name: "Cash in Hand", type: "asset" },
  { code: "1002", name: "Bank Account (Primary)", type: "asset" },
  { code: "1003", name: "Bank Account (UPI / Secondary)", type: "asset" },
  { code: "1100", name: "Loans Receivable (Principal)", type: "asset" },
  { code: "1110", name: "Udhaari Receivable", type: "asset" },
  { code: "1120", name: "Interest Receivable", type: "asset" },
  { code: "2001", name: "Customer Advance Wallet Liability", type: "liability" },
  { code: "2100", name: "NPA Provision Reserve", type: "liability" },
  { code: "3001", name: "Owner Capital Equity", type: "equity" },
  { code: "4001", name: "Interest Income", type: "income" },
  { code: "4002", name: "Processing Fee & Charges Income", type: "income" },
  { code: "4003", name: "Late Fee Income", type: "income" },
  { code: "5001", name: "Office & Rent Expense", type: "expense" },
  { code: "5002", name: "Staff & Agent Commission Expense", type: "expense" },
  { code: "5003", name: "Bank Charges & Misc Expense", type: "expense" }
]);

const ACCOUNT_BY_CODE = new Map<string, ChartAccountDef>(CHART_OF_ACCOUNTS.map((a) => [a.code, a]));

export interface JournalLineInput {
  accountCode: string;
  debit?: number | string;
  credit?: number | string;
}

export interface JournalLine {
  accountCode: string;
  accountName: string;
  debit: number;
  credit: number;
}

export interface JournalEntry {
  id: string;
  date: string;
  ym: string;
  narration: string;
  lines: JournalLine[];
  totalAmount: number;
  createdAt: string;
}

export function buildJournalEntry({
  id,
  date = getIstTodayIso(),
  narration,
  lines = []
}: {
  id?: string;
  date?: string;
  narration: string;
  lines?: JournalLineInput[];
}): JournalEntry {
  const chk = parseStrictDate(date);
  if (!chk.valid) throw new Error(chk.error || "जर्नल तारीख अवैध आहे.");
  const cleanNarration = String(narration || "").trim();
  if (!cleanNarration) throw new Error("जर्नल तपशील (Narration) आवश्यक आहे.");
  if (!Array.isArray(lines) || lines.length < 2) {
    throw new Error("Double-Entry साठी किमान २ ओळी (Debit व Credit) आवश्यक आहेत.");
  }

  let debitSumP = 0n;
  let creditSumP = 0n;
  const normalizedLines: JournalLine[] = lines.map((ln) => {
    const code = String(ln?.accountCode || "");
    const accDef = ACCOUNT_BY_CODE.get(code);
    if (!accDef) {
      throw new Error(`अवैध खाते कोड: ${code}`);
    }
    const drP = toPaise(ln.debit || 0);
    const crP = toPaise(ln.credit || 0);
    if (drP < 0n || crP < 0n || (drP === 0n && crP === 0n) || (drP > 0n && crP > 0n)) {
      throw new Error("प्रत्येक ओळीत फक्त एकच वैध Debit किंवा Credit रक्कम असावी.");
    }
    debitSumP += drP;
    creditSumP += crP;
    return {
      accountCode: code,
      accountName: accDef.name,
      debit: paiseToRupees(drP),
      credit: paiseToRupees(crP)
    };
  });

  if (debitSumP <= 0n || debitSumP !== creditSumP) {
    throw new Error("Double-Entry नियम भंग: एकूण Debit आणि Credit समान असणे आवश्यक आहे.");
  }

  return {
    id: String(id || `jv_${Date.now()}`),
    date: chk.iso,
    ym: chk.iso.slice(0, 7),
    narration: cleanNarration,
    lines: normalizedLines,
    totalAmount: paiseToRupees(debitSumP),
    createdAt: new Date().toISOString()
  };
}

export function computeFinancialStatements({
  journalEntries = [],
  reportSummary = {},
  udhaariSummary = {},
  capitalPosition = {}
}: {
  journalEntries?: JournalEntry[];
  reportSummary?: Record<string, any>;
  udhaariSummary?: Record<string, any>;
  capitalPosition?: Record<string, any>;
} = {}) {
  const debitByCode = new Map<string, bigint>();
  const creditByCode = new Map<string, bigint>();
  for (const acc of CHART_OF_ACCOUNTS) {
    debitByCode.set(acc.code, 0n);
    creditByCode.set(acc.code, 0n);
  }

  for (const jv of journalEntries || []) {
    if (!jv || !Array.isArray(jv.lines)) continue;
    for (const ln of jv.lines) {
      const c = String(ln.accountCode || "");
      if (!ACCOUNT_BY_CODE.has(c)) continue;
      debitByCode.set(c, (debitByCode.get(c) || 0n) + toPaise(ln.debit || 0));
      creditByCode.set(c, (creditByCode.get(c) || 0n) + toPaise(ln.credit || 0));
    }
  }

  const loansP = toPaise(reportSummary.totalPrincipal || 0);
  const udhaariP = toPaise(udhaariSummary.totalRemaining || 0);
  const intRecvP = toPaise(reportSummary.totalPending || 0);
  const walletLiabP = toPaise(reportSummary.advanceWalletTotal || 0);
  const ownerCapP = toPaise(capitalPosition.netOwnerCapital || 0);
  const intIncomeP = toPaise(reportSummary.collectedInterest || 0) + (creditByCode.get("4001") || 0n) - (debitByCode.get("4001") || 0n);
  const feeIncomeP = (creditByCode.get("4002") || 0n) + (creditByCode.get("4003") || 0n);
  const expenseCodes = ["5001", "5002", "5003"];
  let totalExpensesP = 0n;
  for (const ec of expenseCodes) {
    totalExpensesP += (debitByCode.get(ec) || 0n) - (creditByCode.get(ec) || 0n);
  }
  if (totalExpensesP < 0n) totalExpensesP = 0n;

  const totalIncomeP = (intIncomeP > 0n ? intIncomeP : 0n) + (feeIncomeP > 0n ? feeIncomeP : 0n);
  const netProfitP = totalIncomeP - totalExpensesP;

  const trialRows: Array<{ code: string; name: string; type: ChartAccountDef["type"]; debit: number; credit: number }> = [];
  let tbDebitTotalP = 0n;
  let tbCreditTotalP = 0n;
  for (const acc of CHART_OF_ACCOUNTS) {
    const dr = debitByCode.get(acc.code) || 0n;
    const cr = creditByCode.get(acc.code) || 0n;
    if (dr === 0n && cr === 0n) continue;
    const netDr = dr > cr ? dr - cr : 0n;
    const netCr = cr > dr ? cr - dr : 0n;
    tbDebitTotalP += netDr;
    tbCreditTotalP += netCr;
    trialRows.push({
      code: acc.code,
      name: acc.name,
      type: acc.type,
      debit: paiseToRupees(netDr),
      credit: paiseToRupees(netCr)
    });
  }

  const cashJournalNetP = (debitByCode.get("1001") || 0n) - (creditByCode.get("1001") || 0n);
  const bankJournalNetP = ((debitByCode.get("1002") || 0n) - (creditByCode.get("1002") || 0n))
    + ((debitByCode.get("1003") || 0n) - (creditByCode.get("1003") || 0n));
  const availLiq = toPaise(capitalPosition.availableLiquid || 0);
  const cashAndBankP = cashJournalNetP + bankJournalNetP + availLiq;

  const totalAssetsP = loansP + udhaariP + intRecvP + cashAndBankP;
  const totalLiabilitiesP = walletLiabP;
  const recordedEquityPlusProfitP = ownerCapP + netProfitP;
  const derivedEquityP = totalAssetsP - totalLiabilitiesP;
  const equityVariancePaise = derivedEquityP - recordedEquityPlusProfitP;

  return {
    trialBalance: {
      rows: trialRows,
      totalDebit: paiseToRupees(tbDebitTotalP),
      totalCredit: paiseToRupees(tbCreditTotalP),
      isBalanced: tbDebitTotalP === tbCreditTotalP
    },
    profitAndLoss: {
      interestIncome: paiseToRupees(intIncomeP > 0n ? intIncomeP : 0n),
      feeIncome: paiseToRupees(feeIncomeP > 0n ? feeIncomeP : 0n),
      totalIncome: paiseToRupees(totalIncomeP),
      totalExpenses: paiseToRupees(totalExpensesP),
      netProfit: paiseToRupees(netProfitP)
    },
    balanceSheet: {
      assets: {
        cashAndBank: paiseToRupees(cashAndBankP > 0n ? cashAndBankP : 0n),
        loansReceivable: paiseToRupees(loansP),
        udhaariReceivable: paiseToRupees(udhaariP),
        interestReceivable: paiseToRupees(intRecvP),
        totalAssets: paiseToRupees(totalAssetsP)
      },
      liabilitiesAndEquity: {
        advanceWallets: paiseToRupees(walletLiabP),
        recordedOwnerCapital: paiseToRupees(ownerCapP),
        retainedAndDerivedEquity: paiseToRupees(derivedEquityP),
        equityVariance: paiseToRupees(equityVariancePaise),
        totalLiabilitiesAndEquity: paiseToRupees(totalLiabilitiesP + derivedEquityP)
      },
      isBalanced: totalAssetsP === (totalLiabilitiesP + derivedEquityP),
      isEquityReconciled: equityVariancePaise === 0n
    }
  };
}

function xmlSafe(s: unknown): string {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

export function buildTallyPrimeXml(journalEntries: JournalEntry[] = [], companyName = "Vyaj Hishob Vahi"): string {
  const vouchersXml = (journalEntries || []).map((jv) => {
    const tallyDate = String(jv.date || getIstTodayIso()).replace(/-/g, "");
    const linesXml = (jv.lines || []).map((ln) => {
      const debitP = toPaise(ln.debit || 0);
      const creditP = toPaise(ln.credit || 0);
      const isDebit = debitP > 0n;
      const absP = isDebit ? debitP : (creditP > 0n ? creditP : 0n);
      const whole = absP / 100n;
      const frac = String(absP % 100n).padStart(2, "0");
      const amtStr = isDebit ? `-${whole}.${frac}` : `${whole}.${frac}`;
      return `          <ALLLEDGERENTRIES.LIST>
            <LEDGERNAME>${xmlSafe(ln.accountName)}</LEDGERNAME>
            <ISDEEMEDPOSITIVE>${isDebit ? "Yes" : "No"}</ISDEEMEDPOSITIVE>
            <AMOUNT>${amtStr}</AMOUNT>
          </ALLLEDGERENTRIES.LIST>`;
    }).join("\n");

    return `        <TALLYMESSAGE xmlns:UDF="TallyUDF">
          <VOUCHER VCHTYPE="Journal" ACTION="Create">
            <DATE>${xmlSafe(tallyDate)}</DATE>
            <NARRATION>${xmlSafe(jv.narration || "")}</NARRATION>
            <VOUCHERTYPENAME>Journal</VOUCHERTYPENAME>
${linesXml}
          </VOUCHER>
        </TALLYMESSAGE>`;
  }).join("\n");

  return `<?xml version="1.0" encoding="UTF-8"?>
<ENVELOPE>
  <HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER>
  <BODY>
    <IMPORTDATA>
      <REQUESTDESC>
        <REPORTNAME>Vouchers</REPORTNAME>
        <STATICVARIABLES><SVCURRENTCOMPANY>${xmlSafe(companyName)}</SVCURRENTCOMPANY></STATICVARIABLES>
      </REQUESTDESC>
      <REQUESTDATA>
${vouchersXml}
      </REQUESTDATA>
    </IMPORTDATA>
  </BODY>
</ENVELOPE>`;
}

interface NpaItem {
  id?: string;
  name: string;
  dpd: number;
  principal: number;
  overdue: number;
}

interface NpaBucketInternal {
  label: string;
  count: number;
  principalPaise: bigint;
  overduePaise: bigint;
  items: NpaItem[];
}

export function computeNpaAndDpdReport(reportRows: Array<{ b?: Borrower; ledger?: any }> = [], todayIso = getIstTodayIso()) {
  const buckets: Record<"current" | "dpd_1_30" | "dpd_31_60" | "dpd_61_90" | "dpd_90_plus", NpaBucketInternal> = {
    current: { label: "0 दिवस (नियमित)", count: 0, principalPaise: 0n, overduePaise: 0n, items: [] },
    dpd_1_30: { label: "1–30 दिवस (SMA-0)", count: 0, principalPaise: 0n, overduePaise: 0n, items: [] },
    dpd_31_60: { label: "31–60 दिवस (SMA-1)", count: 0, principalPaise: 0n, overduePaise: 0n, items: [] },
    dpd_61_90: { label: "61–90 दिवस (SMA-2)", count: 0, principalPaise: 0n, overduePaise: 0n, items: [] },
    dpd_90_plus: { label: "90+ दिवस (NPA)", count: 0, principalPaise: 0n, overduePaise: 0n, items: [] }
  };

  let totalPortfolioPrincipalP = 0n;
  for (const row of reportRows || []) {
    const { b, ledger } = row || {};
    if (!b || !ledger || ledger.isClosed) continue;
    const prinP = BigInt(ledger.principalPaise ?? toPaise(ledger.principal || 0));
    const totPayP = BigInt(ledger.totalPayablePaise ?? toPaise(ledger.totalPayable || 0));
    const remCurP = BigInt(ledger.remainingThisMonthPaise ?? toPaise(ledger.remainingThisMonth || 0));
    totalPortfolioPrincipalP += prinP;

    let dpd = 0;
    if (totPayP > 0n) {
      const oldestPendingYm = Array.isArray(ledger.pastPendingMonths) && ledger.pastPendingMonths.length
        ? (typeof ledger.pastPendingMonths[0] === "string" ? ledger.pastPendingMonths[0] : ledger.pastPendingMonths[0]?.ym)
        : null;
      if (oldestPendingYm && /^\d{4}-\d{2}$/.test(oldestPendingYm)) {
        const dueDay = Math.min(28, Math.max(1, Number(b.interestDay || 1)));
        const oldestDueIso = `${oldestPendingYm}-${String(dueDay).padStart(2, "0")}`;
        const diff = diffDaysStrict(oldestDueIso, todayIso);
        dpd = diff.valid ? Math.max(1, diff.days) : 31;
      } else if (remCurP > 0n) {
        const curYm = todayIso.slice(0, 7);
        const [yNum, mNum] = curYm.split("-").map(Number);
        const maxDay = Number.isInteger(yNum) && Number.isInteger(mNum) ? new Date(Date.UTC(yNum, mNum, 0)).getUTCDate() : 30;
        const dueDay = Math.min(maxDay, Math.max(1, Number(b.interestDay || 1)));
        const curDueIso = `${curYm}-${String(dueDay).padStart(2, "0")}`;
        const diff = diffDaysStrict(curDueIso, todayIso);
        dpd = diff.valid && diff.days > 0 ? diff.days : 0;
      }
    }

    const targetKey: keyof typeof buckets = dpd === 0
      ? "current"
      : (dpd <= 30 ? "dpd_1_30" : (dpd <= 60 ? "dpd_31_60" : (dpd <= 90 ? "dpd_61_90" : "dpd_90_plus")));

    const bkt = buckets[targetKey];
    bkt.count += 1;
    bkt.principalPaise += prinP;
    bkt.overduePaise += totPayP;
    bkt.items.push({
      id: b.id,
      name: b.name || "ग्राहक",
      dpd,
      principal: ledger.principal ?? paiseToRupees(prinP),
      overdue: ledger.totalPayable ?? paiseToRupees(totPayP)
    });
  }

  const par30PrincipalP = buckets.dpd_31_60.principalPaise + buckets.dpd_61_90.principalPaise + buckets.dpd_90_plus.principalPaise;
  const par90PrincipalP = buckets.dpd_90_plus.principalPaise;
  const par30Pct = totalPortfolioPrincipalP > 0n
    ? Number(divRoundHalfUp(par30PrincipalP * 10000n, totalPortfolioPrincipalP)) / 100
    : 0;
  const par90Pct = totalPortfolioPrincipalP > 0n
    ? Number(divRoundHalfUp(par90PrincipalP * 10000n, totalPortfolioPrincipalP)) / 100
    : 0;

  return {
    asOfDate: todayIso,
    totalPortfolioPrincipal: paiseToRupees(totalPortfolioPrincipalP),
    par30Pct,
    par90Pct,
    npaCount: buckets.dpd_90_plus.count,
    npaPrincipal: paiseToRupees(par90PrincipalP),
    buckets: Object.fromEntries(
      Object.entries(buckets).map(([k, v]) => [
        k,
        {
          label: v.label,
          count: v.count,
          principal: paiseToRupees(v.principalPaise),
          overdue: paiseToRupees(v.overduePaise),
          items: v.items.sort((a, c) => c.dpd - a.dpd)
        }
      ])
    )
  };
}

export function computeItrFinancialYearReport(borrowers: Borrower[] = [], journalEntries: JournalEntry[] = [], startYear = 2026) {
  const fyStart = `${startYear}-04-01`;
  const fyEnd = `${startYear + 1}-03-31`;
  let grossInterestP = 0n;
  const monthlyBreakdown = new Map<string, bigint>();
  const customerTotals: Array<{ id?: string; name: string; interestReceived: number }> = [];

  for (const b of borrowers || []) {
    if (!b || b.isDeleted) continue;
    let custP = 0n;
    for (const p of Array.isArray(b.paymentHistory) ? b.paymentHistory : []) {
      if (!p || p.isReversed || p.type === "PAYMENT_REVERSAL" || p.type === "EXTRA_ADJUSTED" || p.type === "ADVANCE_CREDIT") continue;
      if (String(p.mode || "").toLowerCase() === "advance wallet") continue;
      const parsedDt = parseStrictDate(String(p.date || "").slice(0, 10));
      const dt = parsedDt.valid ? parsedDt.iso : String(p.date || "").slice(0, 10);
      if (dt >= fyStart && dt <= fyEnd) {
        const rawAmtP = toPaise(p.amount || 0);
        const walCredP = toPaise((p as Record<string, any>).walletAddedPaise ? Number((p as Record<string, any>).walletAddedPaise) / 100 : ((p as Record<string, any>).walletAdded || 0));
        const amtP = rawAmtP > walCredP ? rawAmtP - walCredP : 0n;
        if (amtP > 0n) {
          custP += amtP;
          const m = extractYm(dt) || dt.slice(0, 7);
          monthlyBreakdown.set(m, (monthlyBreakdown.get(m) || 0n) + amtP);
        }
      }
    }
    if (custP > 0n) {
      grossInterestP += custP;
      customerTotals.push({ id: b.id, name: b.name || "ग्राहक", interestReceived: paiseToRupees(custP) });
    }
  }

  let expensesP = 0n;
  for (const jv of journalEntries || []) {
    if (!jv || jv.date < fyStart || jv.date > fyEnd) continue;
    for (const ln of jv.lines || []) {
      if (String(ln.accountCode || "").startsWith("5")) {
        expensesP += toPaise(ln.debit || 0) - toPaise(ln.credit || 0);
      }
    }
  }
  if (expensesP < 0n) expensesP = 0n;

  const netIncomeP = grossInterestP - expensesP;
  return {
    financialYear: `FY ${startYear}-${String(startYear + 1).slice(-2)}`,
    fromDate: fyStart,
    toDate: fyEnd,
    grossInterestIncome: paiseToRupees(grossInterestP),
    deductibleExpenses: paiseToRupees(expensesP),
    netTaxableBusinessIncome: paiseToRupees(netIncomeP),
    monthlyRows: Array.from(monthlyBreakdown.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([ym, p]) => ({ ym, amount: paiseToRupees(p) })),
    customerTotals: customerTotals.sort((a, c) => c.interestReceived - a.interestReceived)
  };
}
