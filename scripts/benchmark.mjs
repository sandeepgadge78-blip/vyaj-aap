import { performance } from "node:perf_hooks";

if (!globalThis.localStorage) {
  const m = new Map();
  globalThis.localStorage = {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: (k) => m.delete(k)
  };
}
if (!globalThis.window) {
  globalThis.window = { addEventListener() {}, removeEventListener() {}, location: { hostname: "localhost" } };
}
if (!globalThis.document) {
  globalThis.document = { body: { classList: { contains: () => false } } };
}

const ledgerMod = await import("../src/core/ledger-v16.js");
const wasmMod = await import("../src/core/wasm-engine.js");
const storeMod = await import("../src/core/store.js");
const domMod = await import("../src/ui/dom-utils.js");
const auditMod = await import("../src/guardian/financial-audit.js");
const tmMod = await import("../src/guardian/time-machine.js");

const MONTHS = ["2025-07", "2025-08", "2025-09", "2025-10", "2025-11", "2025-12", "2026-01", "2026-02", "2026-03", "2026-04", "2026-05", "2026-06"];
const ACTIVE_YM = "2026-06";

function buildSyntheticPortfolio(numBorrowers = 1000, numUdhaari = 500) {
  const borrowers = [];
  for (let i = 0; i < numBorrowers; i++) {
    const partialPayments = {};
    const paymentHistory = [];
    for (let m = 0; m < 10; m++) {
      const ym = MONTHS[m];
      partialPayments[ym] = 500;
      paymentHistory.push({ id: `tx_${i}_${m}`, txId: `tx_${i}_${m}`, ym, amount: 500, mode: "Cash", date: `${ym}-05` });
    }
    borrowers.push({
      id: `b_${i}`,
      name: i % 3 === 0 ? `राजेश पाटील ${i}` : (i % 3 === 1 ? `अजय देशमुख ${i}` : `प्रमोद शिंदे ${i}`),
      mobile: `98765${String(10000 + i)}`,
      principal: 50000 + (i % 20) * 1000,
      originalPrincipal: 50000,
      v17OpeningPrincipal: 50000,
      rate: 2 + (i % 4),
      ratePeriod: "monthly",
      interestType: i % 2 === 0 ? "reducing" : "flat",
      startYm: "2025-07",
      loanDate: "2025-07-01",
      accountStatus: "active",
      partialPayments,
      paymentHistory,
      v16Terms: [
        { effectiveYm: "2025-07", principal: 50000, rate: 2 + (i % 4), ratePeriod: "monthly", interestType: i % 2 === 0 ? "reducing" : "flat" },
        { effectiveYm: "2026-04", principal: 50000 + (i % 20) * 1000, rate: 2 + (i % 4), ratePeriod: "monthly", interestType: i % 2 === 0 ? "reducing" : "flat" }
      ],
      principalAdjustments: i % 20 > 0
        ? [{ id: `adj_${i}`, ym: "2026-04", date: "2026-04-01", before: 50000, after: 50000 + (i % 20) * 1000, amount: (i % 20) * 1000 }]
        : [],
      v16AdvanceWallet: { balance: i % 5 === 0 ? 250 : 0, balancePaise: i % 5 === 0 ? "25000" : "0", transactions: [] }
    });
  }

  const udhaari = [];
  for (let i = 0; i < numUdhaari; i++) {
    udhaari.push({
      id: `u_${i}`,
      name: `उधारी ग्राहक ${i}`,
      amount: 5000 + (i % 10) * 500,
      paidAmount: 1000,
      givenDate: "2026-01-10",
      givenYm: "2026-01",
      payments: [{ id: `up_${i}`, amount: 1000, ym: "2026-02", date: "2026-02-10" }]
    });
  }
  return { borrowers, udhaari };
}

function measure(label, fn) {
  const t0 = performance.now();
  const out = fn();
  const ms = Number((performance.now() - t0).toFixed(2));
  return { label, ms, out };
}

const dataset = buildSyntheticPortfolio(1000, 500);
const heapStart = process.memoryUsage().heapUsed;

const r1 = measure("computeBorrowerLedger_x1000_JS", () => {
  let sum = 0n;
  for (const b of dataset.borrowers) sum += ledgerMod.computeBorrowerLedger(b, ACTIVE_YM).totalPayablePaise;
  return sum;
});

await wasmMod.initWasmEngine();
const tWasm0 = performance.now();
const wasmBatch = await wasmMod.computeBorrowerLedgersBatchFast(dataset.borrowers, ACTIVE_YM);
const wasmMs = Number((performance.now() - tWasm0).toFixed(2));
let wasmSum = 0n;
for (const row of wasmBatch.rows) wasmSum += row.totalPayablePaise;
const wasmParityOk = wasmBatch.engine === "rust-wasm" && wasmSum === r1.out;

const r2 = measure("buildMonthReport_cold", () => storeMod.buildMonthReport(dataset, ACTIVE_YM));
storeMod.setState({ borrowers: dataset.borrowers, udhaari: dataset.udhaari, activeYm: ACTIVE_YM });
const r3 = measure("getUnifiedMonthReport_cold", () => storeMod.getUnifiedMonthReport(ACTIVE_YM));
const r4 = measure("getUnifiedMonthReport_memoized", () => storeMod.getUnifiedMonthReport(ACTIVE_YM));
const r5 = measure("runFinancialReconciliationAudit", () => auditMod.runFinancialReconciliationAudit(ACTIVE_YM));
const r6 = measure("timeMachine_inspectPortfolioAtDate", () => tmMod.inspectPortfolioAtDate("2026-03-15"));
const r7 = measure("matchesSmartSearch_x1000", () => {
  let hits = 0;
  for (const b of dataset.borrowers) if (domMod.matchesSmartSearch(b, "patil")) hits++;
  return hits;
});

const heapEnd = process.memoryUsage().heapUsed;
const report = {
  dataset: { borrowers: dataset.borrowers.length, udhaari: dataset.udhaari.length, monthsHistory: 12 },
  timingsMs: {
    [r1.label]: r1.ms,
    computeBorrowerLedger_x1000_RustWASM: wasmMs,
    wasmSpeedupX: wasmMs > 0 ? Number((r1.ms / wasmMs).toFixed(2)) : 0,
    [r2.label]: r2.ms,
    [r3.label]: r3.ms,
    [r4.label]: r4.ms,
    [r5.label]: r5.ms,
    [r6.label]: r6.ms,
    [r7.label]: r7.ms
  },
  counts: {
    wasmEngine: wasmBatch.engine,
    wasmParityOk,
    auditClean: r5.out.allClean,
    smartSearchHits: r7.out,
    timeMachineActive: r6.out.activeCount
  },
  heapDeltaMb: Number(((heapEnd - heapStart) / (1024 * 1024)).toFixed(2))
};

console.log(JSON.stringify(report, null, 2));
