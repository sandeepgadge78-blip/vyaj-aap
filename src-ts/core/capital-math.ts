// Vyaj Hishob Vahi - Pure BigInt Paise Capital Management Engine (src-ts/core/capital-math.ts)
// Layer: core (imports ledger-v16.js only)

import { toPaise, paiseToRupees, divRoundHalfUp, parseStrictDate } from "./ledger-v16.js";

export type CapitalEntryType = "add" | "withdraw" | "profit_draw" | "capital_withdraw";

export interface CapitalEntryRecord {
  id?: string;
  type: CapitalEntryType;
  amountPaise?: bigint;
  amount: number;
  date: string;
  ym: string;
  source: string;
  note: string;
  isDeleted?: boolean;
  createdAt?: string;
}

export function validateCapitalEntryInput({
  type,
  amount,
  date,
  note,
  source = "Cash"
}: {
  type?: string;
  amount: number | string;
  date: string;
  note: string;
  source?: string;
}) {
  const cleanType: CapitalEntryType = type === "profit_draw"
    ? "profit_draw"
    : type === "capital_withdraw"
      ? "capital_withdraw"
      : type === "withdraw"
        ? "withdraw"
        : "add";
  const amtNum = Number(amount);
  if (!Number.isFinite(amtNum) || toPaise(amtNum) <= 0n) {
    throw new Error("कृपया शून्यापेक्षा जास्त वैध भांडवल रक्कम (₹) टाका.");
  }
  const parsedDate = parseStrictDate(date);
  if (!parsedDate.valid) {
    throw new Error(parsedDate.error || "भांडवल तारीख अवैध आहे.");
  }
  const cleanNote = String(note || "").trim();
  if (!cleanNote) {
    throw new Error("कृपया भांडवल नोंदीचा तपशील लिहा.");
  }
  const cleanSource = ["Cash", "Bank", "UPI"].includes(String(source)) ? String(source) : "Cash";
  return {
    type: cleanType,
    amountPaise: toPaise(amtNum),
    amount: paiseToRupees(toPaise(amtNum)),
    date: parsedDate.iso,
    ym: parsedDate.iso.slice(0, 7),
    source: cleanSource,
    note: cleanNote
  };
}

export function computeCapitalPosition({
  capitalEntries = [],
  deployedPrincipal = 0,
  udhaariRemaining = 0,
  collectedInterest = 0
}: {
  capitalEntries?: Array<Partial<CapitalEntryRecord>>;
  deployedPrincipal?: number | string;
  udhaariRemaining?: number | string;
  collectedInterest?: number | string;
} = {}) {
  let addedPaise = 0n;
  let withdrawnPaise = 0n;
  let cashAddedPaise = 0n;
  let bankAddedPaise = 0n;

  const list = Array.isArray(capitalEntries) ? capitalEntries : [];
  for (const row of list) {
    if (!row || row.isDeleted) continue;
    const p = toPaise(row.amount || 0);
    if (p <= 0n) continue;
    const isBank = row.source === "Bank" || row.source === "UPI";
    const isProfitDraw = row.type === "profit_draw" || row.type === "withdraw" || row.type === "capital_withdraw";
    if (isProfitDraw) {
      withdrawnPaise += p;
      if (isBank) bankAddedPaise -= p;
      else cashAddedPaise -= p;
    } else {
      addedPaise += p;
      if (isBank) bankAddedPaise += p;
      else cashAddedPaise += p;
    }
  }

  const netOwnerCapitalPaise = addedPaise - withdrawnPaise;
  const deployedPrincipalPaise = toPaise(deployedPrincipal || 0);
  const udhaariRemainingPaise = toPaise(udhaariRemaining || 0);
  const totalMarketDeployedPaise = deployedPrincipalPaise + udhaariRemainingPaise;
  const collectedInterestPaise = toPaise(collectedInterest || 0);

  const availableLiquidPaise = netOwnerCapitalPaise - totalMarketDeployedPaise;
  const isOverDeployed = availableLiquidPaise < 0n;

  const utilizationPct = netOwnerCapitalPaise > 0n
    ? Number(divRoundHalfUp(totalMarketDeployedPaise * 100n, netOwnerCapitalPaise))
    : (totalMarketDeployedPaise > 0n ? 100 : 0);

  const monthlyYieldBps = deployedPrincipalPaise > 0n
    ? Number(divRoundHalfUp(collectedInterestPaise * 10000n, deployedPrincipalPaise))
    : 0;

  return {
    addedPaise,
    withdrawnPaise,
    netOwnerCapitalPaise,
    deployedPrincipalPaise,
    udhaariRemainingPaise,
    totalMarketDeployedPaise,
    availableLiquidPaise,
    isOverDeployed,
    utilizationPct,
    monthlyYieldPct: monthlyYieldBps / 100,
    added: paiseToRupees(addedPaise),
    withdrawn: paiseToRupees(withdrawnPaise),
    netOwnerCapital: paiseToRupees(netOwnerCapitalPaise),
    deployedPrincipal: paiseToRupees(deployedPrincipalPaise),
    udhaariRemaining: paiseToRupees(udhaariRemainingPaise),
    totalMarketDeployed: paiseToRupees(totalMarketDeployedPaise),
    availableLiquid: paiseToRupees(availableLiquidPaise),
    cashCapitalNet: paiseToRupees(cashAddedPaise),
    bankCapitalNet: paiseToRupees(bankAddedPaise)
  };
}
