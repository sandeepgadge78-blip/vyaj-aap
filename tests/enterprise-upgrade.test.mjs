import assert from "node:assert/strict";
import { test } from "node:test";
import { appendChainedEvent, verifyHashChain } from "../src/core/event-chain.js";
import { computeCapitalPosition, validateCapitalEntryInput } from "../src/core/capital-math.js";
import { hasPermission, buildMakerCheckerRequest, transitionMakerChecker } from "../src/core/rbac-engine.js";
import { buildEmiLoanAccount, evaluateGoldCollateral, buildMicroLoanSchedule, groupLoansByCustomer } from "../src/core/loan-products.js";
import { validateKycProfileInput, sanitizeMaskedGovId } from "../src/core/kyc-engine.js";
import {
  buildJournalEntry,
  computeFinancialStatements,
  buildTallyPrimeXml,
  computeNpaAndDpdReport,
  computeItrFinancialYearReport
} from "../src/core/accounting-engine.js";
import { t } from "../src/core/i18n.js";

if (!globalThis.window) {
  globalThis.window = {
    addEventListener() {},
    removeEventListener() {},
    location: { hostname: "localhost", origin: "http://localhost" }
  };
}
if (!globalThis.localStorage) {
  const mem = new Map();
  globalThis.localStorage = {
    getItem: (k) => (mem.has(k) ? mem.get(k) : null),
    setItem: (k, v) => mem.set(k, String(v)),
    removeItem: (k) => mem.delete(k)
  };
}

const { buildMultiSheetXlsxBytes } = await import("../src/features/xlsx-exporter.js");

test("1. SHA-256 hash chain detects tampering accurately", async () => {
  let chain = [];
  ({ chain } = await appendChainedEvent(chain, { action: "CAPITAL_ADDED", uid: "u1", payload: { amount: 100000 }, ts: "2026-12-01T10:00:00Z" }));
  ({ chain } = await appendChainedEvent(chain, { action: "PAYMENT", uid: "u1", payload: { amountPaise: 250000n }, ts: "2026-12-02T10:00:00Z" }));
  assert.equal((await verifyHashChain(chain)).valid, true);
  const bad = structuredClone(chain);
  bad[0].payload.amount = 999999;
  assert.equal((await verifyHashChain(bad)).valid, false);
});

test("2. Capital Management BigInt Paise math is exact", () => {
  const validIn = validateCapitalEntryInput({ type: "add", amount: "250000.50", date: "2026-12-01", source: "Bank", note: "Seed" });
  assert.equal(validIn.amountPaise, 25000050n);
  const pos = computeCapitalPosition({
    capitalEntries: [{ type: "add", amount: 500000, source: "Bank" }, { type: "withdraw", amount: 50000, source: "Cash" }],
    deployedPrincipal: 300000,
    udhaariRemaining: 50000,
    collectedInterest: 9000
  });
  assert.equal(pos.netOwnerCapital, 450000);
  assert.equal(pos.availableLiquid, 100000);
  assert.equal(pos.monthlyYieldPct, 3);
});

test("3. RBAC roles and Maker-Checker enforce dual-control approval", () => {
  assert.equal(hasPermission("owner", "anything"), true);
  assert.equal(hasPermission("agent", "maker_checker.approve"), false);
  assert.equal(hasPermission("manager", "maker_checker.approve"), true);

  const req = buildMakerCheckerRequest({ makerUid: "ag_1", makerName: "Ramesh", actionType: "FIELD_COLLECTION", amount: 2500, targetName: "Patil" });
  assert.equal(req.status, "pending_approval");
  assert.throws(() => transitionMakerChecker(req, { decision: "approved", checkerUid: "ag_1", checkerRole: "agent" }));
  const approved = transitionMakerChecker(req, { decision: "approved", checkerUid: "mgr_1", checkerRole: "manager", note: "Verified" });
  assert.equal(approved.status, "approved");
});

test("4. EMI Loan Amortization, Gold Collateral LTV, Pigmy Schedule & Multi-Loan grouping", () => {
  const emi = buildEmiLoanAccount({ customerName: "Suresh", principal: 100000, monthlyRate: 2, months: 12, processingFeePct: 1, flatCharges: 500, startDate: "2026-12-01" });
  assert.equal(emi.schedule.length, 12);
  assert.equal(emi.processingFee, 1000);
  assert.equal(emi.netDisbursed, 98500);
  assert.equal(emi.schedule[11].closingBalance, 0);

  const gold = evaluateGoldCollateral({ grossWeightGrams: 20, stoneWeightGrams: 0, purity: "22K", ratePerGram24K: 8000, loanPrincipal: 100000, maxLtvPct: 75 });
  assert.equal(gold.netWeightGrams, 20);
  assert.equal(gold.isLtvBreached, false);

  const pigmy = buildMicroLoanSchedule({ customerName: "Group A", groupName: "Pragati SHG", frequency: "weekly", principal: 10000, flatInterestPct: 10, installments: 10, startDate: "2026-12-01" });
  assert.equal(pigmy.totalPayable, 11000);
  assert.equal(pigmy.schedule.length, 10);
  assert.equal(pigmy.schedule[9].closingBalance, 0);

  const grouped = groupLoansByCustomer([{ id: "b1", name: "Suresh", mobile: "9876543210", principal: 50000 }], [emi]);
  assert.ok(grouped.length >= 1);
});

test("5. KYC Validator enforces PAN format and rejects raw 12-digit IDs", () => {
  const kyc = validateKycProfileInput({ customerName: "Ajay", mobile: "9876543210", pan: "abcde1234f", maskedGovId: "7890", address: "Kurla Mumbai 400070" });
  assert.equal(kyc.pan, "ABCDE1234F");
  assert.equal(kyc.maskedGovId, "XXXX-XXXX-7890");
  assert.equal(kyc.kycScore, 100);
  assert.throws(() => sanitizeMaskedGovId("0".repeat(12)));
});

test("6. Double-Entry GL, Financial Statements, Tally XML, NPA/DPD & ITR Report", () => {
  const jv = buildJournalEntry({
    date: "2026-12-05",
    narration: "Office Rent",
    lines: [
      { accountCode: "5001", debit: 5000, credit: 0 },
      { accountCode: "1001", debit: 0, credit: 5000 }
    ]
  });
  assert.equal(jv.totalAmount, 5000);
  assert.throws(() => buildJournalEntry({ date: "2026-12-05", narration: "Bad", lines: [{ accountCode: "5001", debit: 100, credit: 0 }, { accountCode: "1001", debit: 0, credit: 90 }] }));

  const stmts = computeFinancialStatements({
    journalEntries: [jv],
    reportSummary: { totalPrincipal: 200000, collectedInterest: 15000, totalPending: 4000, advanceWalletTotal: 1000 },
    udhaariSummary: { totalRemaining: 10000 },
    capitalPosition: { netOwnerCapital: 250000, availableLiquid: 40000 }
  });
  assert.equal(stmts.trialBalance.isBalanced, true);
  assert.equal(stmts.balanceSheet.isBalanced, true);
  assert.equal(stmts.profitAndLoss.netProfit, 10000);

  const xml = buildTallyPrimeXml([jv], "Test Biz");
  assert.ok(xml.includes("<VOUCHER"));
  assert.ok(xml.includes("Office Rent"));

  const npa = computeNpaAndDpdReport([
    { b: { id: "b1", name: "Late", interestDay: 1 }, ledger: { isClosed: false, principalPaise: 10000000n, principal: 100000, totalPayablePaise: 900000n, totalPayable: 9000, remainingThisMonthPaise: 300000n, pastPendingMonths: ["2026-08", "2026-09"] } }
  ], "2026-12-08");
  assert.equal(npa.npaCount, 1);
  assert.equal(npa.par90Pct, 100);

  const itr = computeItrFinancialYearReport([
    { id: "b1", name: "Patil", paymentHistory: [{ date: "2026-06-10", amount: 4000, mode: "UPI" }] }
  ], [jv], 2026);
  assert.equal(itr.financialYear, "FY 2026-27");
  assert.equal(itr.grossInterestIncome, 4000);
});

test("7. Multi-language i18n & Multi-sheet XLSX formula neutralization", () => {
  assert.equal(t("appTitle", "en"), "Vyaj Hishob Vahi");
  assert.equal(t("appTitle", "hi"), "ब्याज हिसाब बही");
  const bytes = buildMultiSheetXlsxBytes([{ name: "Summary", rows: [["Col"], ["=1+1"]] }]);
  assert.equal(bytes[0], 0x50);
  assert.equal(bytes[1], 0x4b);
  assert.ok(new TextDecoder().decode(bytes).includes("&apos;=1+1"));
});
