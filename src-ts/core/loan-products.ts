// Vyaj Hishob Vahi v4.0 - Enterprise Loan Products Engine (src-ts/core/loan-products.ts)
// Layer: core (imports ledger-v16.js only — 100% BigInt Paise accurate)

import type { Borrower } from "../types/domain.js";
import {
  toPaise,
  paiseToRupees,
  divRoundHalfUp,
  parseStrictDate,
  getIstTodayIso
} from "./ledger-v16.js";

export interface BigIntEmiRow {
  month: number;
  emiPaise: bigint;
  principalPaise: bigint;
  interestPaise: bigint;
  balancePaise: bigint;
}

export type BigIntEmiResult =
  | { valid: false; error: string }
  | {
      valid: true;
      emiPaise: bigint;
      totalInterestPaise: bigint;
      totalPayablePaise: bigint;
      schedule: BigIntEmiRow[];
    };

export function calculateEmiBigInt({
  principal,
  monthlyRate,
  months,
  type = "reducing"
}: {
  principal: number | string;
  monthlyRate: number | string;
  months: number | string;
  type?: string;
}): BigIntEmiResult {
  const principalP = toPaise(principal || 0);
  const n = Number(months || 0);
  const rPct = Number(monthlyRate || 0);
  if (principalP <= 0n || !Number.isInteger(n) || n < 1 || n > 360 || !Number.isFinite(rPct) || rPct < 0) {
    return { valid: false, error: "वैध मुद्दल, मासिक व्याजदर आणि महिने (1–360) टाका." };
  }

  const schedule: BigIntEmiRow[] = [];
  let totalInterestP = 0n;
  let emiP = 0n;

  if (type === "flat" || rPct === 0) {
    const rateBps = BigInt(Math.round(rPct * 100));
    const monthlyIntP = divRoundHalfUp(principalP * rateBps, 10000n);
    totalInterestP = monthlyIntP * BigInt(n);
    const totalPayableP = principalP + totalInterestP;
    const basePrinP = principalP / BigInt(n);
    let balanceP = principalP;
    emiP = divRoundHalfUp(totalPayableP, BigInt(n));

    for (let m = 1; m <= n; m += 1) {
      const pPart = m === n ? balanceP : basePrinP;
      const iPart = monthlyIntP;
      balanceP -= pPart;
      schedule.push({
        month: m,
        emiPaise: pPart + iPart,
        principalPaise: pPart,
        interestPaise: iPart,
        balancePaise: balanceP
      });
    }
    return {
      valid: true,
      emiPaise: emiP,
      totalInterestPaise: totalInterestP,
      totalPayablePaise: principalP + totalInterestP,
      schedule
    };
  }

  const r = rPct / 100;
  const pow = Math.pow(1 + r, n);
  const rawEmiRupees = (paiseToRupees(principalP) * r * pow) / (pow - 1);
  emiP = toPaise(rawEmiRupees);
  const rateScaled = BigInt(Math.round(rPct * 10000));

  let balanceP = principalP;
  for (let m = 1; m <= n; m += 1) {
    const iPart = divRoundHalfUp(balanceP * rateScaled, 1000000n);
    let pPart = m === n ? balanceP : (emiP > iPart ? emiP - iPart : 0n);
    if (pPart > balanceP) pPart = balanceP;
    balanceP -= pPart;
    totalInterestP += iPart;
    schedule.push({
      month: m,
      emiPaise: pPart + iPart,
      principalPaise: pPart,
      interestPaise: iPart,
      balancePaise: balanceP
    });
  }

  return {
    valid: true,
    emiPaise: emiP,
    totalInterestPaise: totalInterestP,
    totalPayablePaise: principalP + totalInterestP,
    schedule
  };
}

export const GOLD_PURITY_FACTORS: Readonly<Record<string, bigint>> = Object.freeze({
  "24K": 1000n,
  "22K": 916n,
  "20K": 833n,
  "18K": 750n
});

export const ORIGINATION_STAGES = Object.freeze([
  "applied",
  "under_review",
  "approved",
  "disbursed",
  "rejected",
  "closed"
] as const);

function addDaysIso(startIso: string, daysToAdd: number): string {
  const chk = parseStrictDate(startIso);
  const base = chk.valid ? chk.iso : getIstTodayIso();
  const [y, m, d] = base.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + Number(daysToAdd || 0)));
  return dt.toISOString().slice(0, 10);
}

function addMonthsIso(startIso: string, monthsToAdd: number): string {
  const chk = parseStrictDate(startIso);
  const base = chk.valid ? chk.iso : getIstTodayIso();
  const [y, m, d] = base.split("-").map(Number);
  const totalM = (m - 1) + Number(monthsToAdd || 0);
  const ny = y + Math.floor(totalM / 12);
  const nm = (totalM % 12) + 1;
  const maxDay = new Date(Date.UTC(ny, nm, 0)).getUTCDate();
  const nd = Math.min(d, maxDay);
  return `${ny}-${String(nm).padStart(2, "0")}-${String(nd).padStart(2, "0")}`;
}

export function buildEmiLoanAccount({
  id,
  customerId,
  customerName,
  mobile = "",
  branchId = "HQ",
  principal,
  monthlyRate,
  months,
  emiType = "reducing",
  processingFeePct = 0,
  flatCharges = 0,
  startDate = getIstTodayIso()
}: {
  id?: string;
  customerId?: string;
  customerName: string;
  mobile?: string;
  branchId?: string;
  principal: number | string;
  monthlyRate: number | string;
  months: number | string;
  emiType?: string;
  processingFeePct?: number | string;
  flatCharges?: number | string;
  startDate?: string;
}) {
  const name = String(customerName || "").trim();
  if (!name) throw new Error("ग्राहकाचे नाव आवश्यक आहे.");
  const emi = calculateEmiBigInt({ principal, monthlyRate, months, type: emiType });
  if (!emi.valid) throw new Error(emi.error || "अवैध EMI कर्ज तपशील.");

  const principalP = toPaise(principal);
  const feePctBps = BigInt(Math.round(Math.max(0, Number(processingFeePct || 0)) * 100));
  const processingFeeP = divRoundHalfUp(principalP * feePctBps, 10000n);
  const flatChargesP = toPaise(Math.max(0, Number(flatCharges || 0)));
  const totalChargesP = processingFeeP + flatChargesP;
  const netDisbursedP = principalP > totalChargesP ? principalP - totalChargesP : 0n;

  const schedule = emi.schedule.map((row) => ({
    installmentNo: row.month,
    dueDate: addMonthsIso(startDate, row.month),
    emi: paiseToRupees(row.emiPaise),
    principalPart: paiseToRupees(row.principalPaise),
    interestPart: paiseToRupees(row.interestPaise),
    closingBalance: paiseToRupees(row.balancePaise),
    paidAmount: 0,
    paidDate: "",
    status: "pending"
  }));

  const parsedStart = parseStrictDate(startDate);
  return {
    id: String(id || `emi_${Date.now()}`),
    productType: "emi",
    customerId: String(customerId || `cust_${Date.now()}`),
    customerName: name,
    mobile: String(mobile || "").trim(),
    branchId: String(branchId || "HQ"),
    stage: "disbursed",
    principal: paiseToRupees(principalP),
    monthlyRate: Number(monthlyRate),
    months: Number(months),
    emiType: emiType === "flat" ? "flat" : "reducing",
    emiAmount: paiseToRupees(emi.emiPaise),
    totalInterest: paiseToRupees(emi.totalInterestPaise),
    totalPayable: paiseToRupees(emi.totalPayablePaise),
    processingFee: paiseToRupees(processingFeeP),
    flatCharges: paiseToRupees(flatChargesP),
    netDisbursed: paiseToRupees(netDisbursedP),
    startDate: parsedStart.valid ? parsedStart.iso : getIstTodayIso(),
    schedule,
    createdAt: new Date().toISOString()
  };
}

export function evaluateGoldCollateral({
  grossWeightGrams,
  stoneWeightGrams = 0,
  purity = "22K",
  ratePerGram24K,
  loanPrincipal,
  maxLtvPct = 75
}: {
  grossWeightGrams: number | string;
  stoneWeightGrams?: number | string;
  purity?: string;
  ratePerGram24K: number | string;
  loanPrincipal: number | string;
  maxLtvPct?: number | string;
}) {
  const grossMg = BigInt(Math.round(Math.max(0, Number(grossWeightGrams || 0)) * 1000));
  const stoneMg = BigInt(Math.round(Math.max(0, Number(stoneWeightGrams || 0)) * 1000));
  if (grossMg <= 0n) throw new Error("सोन्याचे वजन शून्यापेक्षा जास्त असावे.");
  const netMg = grossMg > stoneMg ? grossMg - stoneMg : 0n;
  const purityFactor = GOLD_PURITY_FACTORS[String(purity)] || GOLD_PURITY_FACTORS["22K"];
  const rate24P = toPaise(ratePerGram24K || 0);
  if (rate24P <= 0n) throw new Error("२४K प्रति ग्रॅम दर आवश्यक आहे.");

  const valuationPaise = divRoundHalfUp(netMg * purityFactor * rate24P, 1000000n);
  const loanP = toPaise(loanPrincipal || 0);
  const ltvBps = valuationPaise > 0n ? Number(divRoundHalfUp(loanP * 10000n, valuationPaise)) : 0;
  const ltvPct = ltvBps / 100;
  const maxEligibleLoanP = divRoundHalfUp(valuationPaise * BigInt(Math.round(Number(maxLtvPct || 75))), 100n);

  return {
    netWeightGrams: Number(netMg) / 1000,
    purity: String(purity),
    valuationPaise,
    valuation: paiseToRupees(valuationPaise),
    maxEligibleLoanPaise: maxEligibleLoanP,
    maxEligibleLoan: paiseToRupees(maxEligibleLoanP),
    ltvPct,
    isLtvBreached: ltvPct > Number(maxLtvPct || 75),
    auctionRisk: ltvPct >= 90 ? "HIGH_AUCTION_ALERT" : (ltvPct >= 80 ? "MARGIN_CALL" : "SAFE")
  };
}

export function buildMicroLoanSchedule({
  id,
  customerId,
  customerName,
  groupName = "",
  members = [],
  frequency = "daily",
  principal,
  flatInterestPct = 10,
  installments = 100,
  startDate = getIstTodayIso(),
  branchId = "HQ"
}: {
  id?: string;
  customerId?: string;
  customerName?: string;
  groupName?: string;
  members?: string[];
  frequency?: string;
  principal: number | string;
  flatInterestPct?: number | string;
  installments?: number | string;
  startDate?: string;
  branchId?: string;
}) {
  const count = Number(installments || 0);
  if (!Number.isInteger(count) || count < 1 || count > 365) {
    throw new Error("हप्त्यांची संख्या १ ते ३६५ दरम्यान असावी.");
  }
  const principalP = toPaise(principal || 0);
  if (principalP <= 0n) throw new Error("वैध मुद्दल आवश्यक आहे.");
  const rateBps = BigInt(Math.round(Math.max(0, Number(flatInterestPct || 0)) * 100));
  const totalInterestP = divRoundHalfUp(principalP * rateBps, 10000n);
  const totalPayableP = principalP + totalInterestP;
  const baseInstP = totalPayableP / BigInt(count);
  const remainderP = totalPayableP - baseInstP * BigInt(count);
  const stepDays = frequency === "weekly" ? 7 : 1;

  const schedule: Array<{
    installmentNo: number;
    dueDate: string;
    amount: number;
    paidAmount: number;
    status: string;
    closingBalance: number;
  }> = [];
  let runningBalanceP = totalPayableP;
  for (let i = 1; i <= count; i += 1) {
    const dueP = i === count ? baseInstP + remainderP : baseInstP;
    runningBalanceP -= dueP;
    schedule.push({
      installmentNo: i,
      dueDate: addDaysIso(startDate, i * stepDays),
      amount: paiseToRupees(dueP),
      paidAmount: 0,
      status: "pending",
      closingBalance: paiseToRupees(runningBalanceP)
    });
  }

  const parsedStart = parseStrictDate(startDate);
  return {
    id: String(id || `${frequency}_${Date.now()}`),
    productType: groupName ? "group_loan" : (frequency === "weekly" ? "weekly_pigmy" : "daily_pigmy"),
    customerId: String(customerId || `cust_${Date.now()}`),
    customerName: String(customerName || groupName || "ग्राहक").trim(),
    groupName: String(groupName || "").trim(),
    members: Array.isArray(members) ? members.filter(Boolean) : [],
    branchId: String(branchId || "HQ"),
    stage: "disbursed",
    frequency,
    principal: paiseToRupees(principalP),
    flatInterestPct: Number(flatInterestPct || 0),
    totalInterest: paiseToRupees(totalInterestP),
    totalPayable: paiseToRupees(totalPayableP),
    installmentAmount: paiseToRupees(baseInstP),
    installments: count,
    startDate: parsedStart.valid ? parsedStart.iso : getIstTodayIso(),
    schedule,
    createdAt: new Date().toISOString()
  };
}

export function groupLoansByCustomer(borrowers: Borrower[] = [], loanProducts: Array<Record<string, any>> = []) {
  const map = new Map<string, {
    customerKey: string;
    name: string;
    mobile: string;
    loans: Array<{ id?: string; type: string; principal: number; status: string }>;
    totalExposurePaise: bigint;
  }>();

  const ensure = (key: string, name?: string, mobile?: string) => {
    if (!map.has(key)) {
      map.set(key, {
        customerKey: key,
        name: name || "ग्राहक",
        mobile: mobile || "",
        loans: [],
        totalExposurePaise: 0n
      });
    }
    return map.get(key)!;
  };

  for (const b of borrowers || []) {
    if (!b || b.isDeleted) continue;
    const bAny = b as Record<string, any>;
    const key = String(bAny.customerId || String(b.mobile || "").replace(/\D/g, "").slice(-10) || b.id || "");
    const entry = ensure(key, b.name, b.mobile);
    const prinP = b.accountStatus === "closed" ? 0n : toPaise(b.principal || 0);
    entry.loans.push({ id: b.id, type: "monthly_interest", principal: Number(b.principal || 0), status: b.accountStatus || "active" });
    entry.totalExposurePaise += prinP;
  }

  for (const lp of loanProducts || []) {
    if (!lp || lp.isDeleted) continue;
    const key = String(lp.customerId || String(lp.mobile || "").replace(/\D/g, "").slice(-10) || lp.id || "");
    const entry = ensure(key, lp.customerName, lp.mobile);
    const prinP = lp.stage === "closed" || lp.stage === "rejected" ? 0n : toPaise(lp.principal || 0);
    entry.loans.push({ id: lp.id, type: String(lp.productType || "emi"), principal: Number(lp.principal || 0), status: String(lp.stage || "applied") });
    entry.totalExposurePaise += prinP;
  }

  return Array.from(map.values()).map((c) => ({
    ...c,
    loanCount: c.loans.length,
    totalExposure: paiseToRupees(c.totalExposurePaise)
  }));
}
