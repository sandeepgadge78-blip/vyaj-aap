import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";

// Minimal browser globals for headless Node testing
if (!globalThis.localStorage) {
  const map = new Map();
  globalThis.localStorage = {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
    key: (i) => Array.from(map.keys())[i] ?? null,
    get length() { return map.size; }
  };
}
if (!globalThis.window) {
  globalThis.window = { addEventListener() {}, removeEventListener() {}, location: { hostname: "localhost", origin: "https://localhost" } };
}
if (!globalThis.document) {
  globalThis.document = { body: { classList: { contains: () => false } } };
}

const ledgerMod = await import("../src/core/ledger-v16.js");
const wasmMod = await import("../src/core/wasm-engine.js");
const resMod = await import("../src/core/resilience.js");
const flagsMod = await import("../src/core/feature-flags.js");
const healerMod = await import("../src/guardian/self-healer.js");
const virtMod = await import("../src/ui/virtual-list.js");
const driveMod = await import("../src/data/google-drive-vault.js");
const qrMod = await import("../src/ui/qr-offline.js");

test("Rust WASM financial engine loads and matches TS BigInt ledger bit-for-bit across diverse borrowers", async () => {
  const ready = await wasmMod.initWasmEngine();
  assert.equal(ready, true, "vyaj_engine.wasm should load cleanly");

  const borrowers = [
    {
      id: "b1",
      name: "राजेश पाटील",
      principal: 50000,
      originalPrincipal: 50000,
      rate: 2,
      ratePeriod: "monthly",
      interestType: "reducing",
      startYm: "2026-01",
      loanDate: "2026-01-01",
      interestDay: 5,
      lateFeePerDay: 50,
      accountStatus: "active",
      paidMonths: { "2026-01": true },
      partialPayments: { "2026-03": 400 }
    },
    {
      id: "b2",
      name: "अजय देशमुख",
      principal: 100000,
      originalPrincipal: 100000,
      rate: 12,
      ratePeriod: "yearly",
      interestType: "flat",
      startYm: "2026-01",
      loanDate: "2026-01-01",
      accountStatus: "active",
      v16Terms: [
        { effectiveYm: "2026-01", principal: 100000, flatPrincipal: 100000, rate: 12, ratePeriod: "yearly", interestType: "flat" },
        { effectiveYm: "2026-03", principal: 120000, flatPrincipal: 100000, rate: 12, ratePeriod: "yearly", interestType: "flat" }
      ],
      v16InterestLocks: { "2026-02": { interestPaise: "95000", interest: 950 } },
      customPastDues: { "2025-12": 500 },
      customCashPaid: { "2026-03": 200 },
      extraOut: { "2026-03": [{ kind: "interest", amount: 150 }] }
    },
    {
      id: "b3",
      name: "बंद खाते",
      principal: 0,
      originalPrincipal: 25000,
      rate: 3,
      ratePeriod: "monthly",
      accountStatus: "closed",
      settlement: { date: "2026-03-10" },
      paidMonths: { "2026-03": true }
    },
    {
      id: "b4",
      name: "Fixed + Compound",
      principal: 60000,
      originalPrincipal: 50000,
      fixedMonthlyInterest: 1500,
      startYm: "2026-01",
      v18Compound: { enabled: true, lastCompoundedYm: "2026-02", history: [{ ym: "2026-02", addedInterest: 500 }] },
      paidMonths: { "2026-03": { fromCompound: true } }
    }
  ];

  const targetYm = "2026-03";
  const asOfIso = "2026-03-15";
  const wasmOut = await wasmMod.computeBorrowerLedgersBatchFast(borrowers, targetYm, { asOfIso });
  assert.equal(wasmOut.engine, "rust-wasm");
  assert.equal(wasmOut.rows.length, borrowers.length);

  for (let i = 0; i < borrowers.length; i++) {
    const tsRow = ledgerMod.computeBorrowerLedger(borrowers[i], targetYm, { asOfIso });
    const rsRow = wasmOut.rows[i];
    assert.equal(rsRow.status, tsRow.status, `status mismatch on ${borrowers[i].id}`);
    assert.equal(rsRow.isLocked, tsRow.isLocked, `isLocked mismatch on ${borrowers[i].id}`);
    assert.equal(rsRow.lateDays, tsRow.lateDays, `lateDays mismatch on ${borrowers[i].id}`);
    assert.equal(rsRow.effectivePrincipalPaise, tsRow.effectivePrincipalPaise, `effectivePrincipalPaise mismatch on ${borrowers[i].id}`);
    assert.equal(rsRow.monthlyInterestPaise, tsRow.monthlyInterestPaise, `monthlyInterestPaise mismatch on ${borrowers[i].id}`);
    assert.equal(rsRow.paidThisMonthPaise, tsRow.paidThisMonthPaise, `paidThisMonthPaise mismatch on ${borrowers[i].id}`);
    assert.equal(rsRow.collectedInMonthPaise, tsRow.collectedInMonthPaise, `collectedInMonthPaise mismatch on ${borrowers[i].id}`);
    assert.equal(rsRow.remainingThisMonthPaise, tsRow.remainingThisMonthPaise, `remainingThisMonthPaise mismatch on ${borrowers[i].id}`);
    assert.equal(rsRow.pastDuePaise, tsRow.pastDuePaise, `pastDuePaise mismatch on ${borrowers[i].id}`);
    assert.equal(rsRow.lateFeePaise, tsRow.lateFeePaise, `lateFeePaise mismatch on ${borrowers[i].id}`);
    assert.equal(rsRow.totalPayablePaise, tsRow.totalPayablePaise, `totalPayablePaise mismatch on ${borrowers[i].id}`);
  }
});

test("Rust WASM SHA-256 matches Node crypto digest", async () => {
  const sample = "व्याज Infinity X • Enterprise 360 • ₹50,000";
  const wasmHex = await wasmMod.sha256HexFast(sample);
  const nodeHex = crypto.createHash("sha256").update(sample, "utf8").digest("hex");
  assert.equal(wasmHex, nodeHex);
});

test("Self-Healing Circuit Breaker trips on failure, uses fallback, and recovers on HALF_OPEN", async () => {
  const cbName = "test_cb_service";
  resMod.getCircuitBreaker(cbName, { failureThreshold: 2, cooldownMs: 1000 }).reset();

  const f1 = await resMod.withCircuitBreaker(cbName, async () => { throw new Error("timeout"); }, {
    failureThreshold: 2,
    cooldownMs: 1000,
    fallback: () => "cached-1"
  });
  assert.equal(f1, "cached-1");
  assert.equal(resMod.getCircuitBreaker(cbName).getState(), "CLOSED");

  const f2 = await resMod.withCircuitBreaker(cbName, async () => { throw new Error("timeout"); }, {
    failureThreshold: 2,
    cooldownMs: 1000,
    fallback: () => "cached-2"
  });
  assert.equal(f2, "cached-2");
  assert.equal(resMod.getCircuitBreaker(cbName).getState(), "OPEN");

  // While OPEN, main fn is skipped immediately and fallback is served
  let executed = false;
  const f3 = await resMod.withCircuitBreaker(cbName, async () => { executed = true; return "live"; }, {
    fallback: () => "cached-open"
  });
  assert.equal(executed, false);
  assert.equal(f3, "cached-open");
});

test("Self-Healing Error Boundary isolates failed UI section without crashing", async () => {
  const container = { innerHTML: "", querySelector: () => null };
  const res = await healerMod.runWithErrorBoundary(
    "borrowers_section",
    () => { throw new Error("Crash for 9876543210 ₹10,000"); },
    { container, fallbackValue: "safe-default" }
  );
  assert.equal(res.ok, false);
  assert.equal(res.recovered, true);
  assert.equal(res.value, "safe-default");
  assert.ok(container.innerHTML.includes("पुन्हा प्रयत्न करा"));
  // PII scrubbed from diagnostic text
  assert.equal(container.innerHTML.includes("9876543210"), false);
  assert.ok(container.innerHTML.includes("[MOBILE]"));
});

test("Self-Healing LocalStorage Auto-Repair fixes corrupt caches while preserving protected vaults", () => {
  localStorage.setItem("vyaj_aap_error_logs_v1", "{CORRUPT_JSON");
  localStorage.setItem("hishob_emergency_vault", "{\"keep\":true}");
  localStorage.setItem("vyaj_aap_auto_snapshot_backups_v2", "[{\"safe\":1}]");

  const report = healerMod.verifyAndRepairLocalStorage();
  assert.ok(report.repairedKeys.includes("vyaj_aap_error_logs_v1"));
  assert.equal(localStorage.getItem("vyaj_aap_error_logs_v1"), null);
  assert.equal(localStorage.getItem("hishob_emergency_vault"), "{\"keep\":true}");
  assert.equal(localStorage.getItem("vyaj_aap_auto_snapshot_backups_v2"), "[{\"safe\":1}]");
});

test("Remote Kill Switch disables non-security feature while ALWAYS_ON_GUARDS remain locked ON", () => {
  flagsMod.reloadFeatureFlagsForUser("user_test_1");
  assert.equal(flagsMod.isFeatureEnabled("voiceAndOcr"), true);

  flagsMod.applyRemoteKillSwitches({
    killedFeatures: {
      voiceAndOcr: true,
      securityPinAndAuth: false, // Attempt to disable security guard must be ignored
      financialValidation: true
    }
  });

  assert.equal(flagsMod.isFeatureEnabled("voiceAndOcr"), false);
  assert.equal(flagsMod.isFeatureEnabled("securityPinAndAuth"), true);
  assert.equal(flagsMod.isFeatureEnabled("financialValidation"), true);

  // Clean up kill switches
  flagsMod.applyRemoteKillSwitches({ killedFeatures: {} });
  assert.equal(flagsMod.isFeatureEnabled("voiceAndOcr"), true);
});

test("60 FPS Virtual List computes tight viewport window with overscan", () => {
  const win = virtMod.computeVirtualWindow({
    totalCount: 1000,
    scrollTop: 148 * 50,
    viewportHeight: 740,
    estimatedItemHeight: 148,
    overscan: 3
  });
  assert.equal(win.startIndex, 47);
  assert.equal(win.endIndex, 58);
  assert.equal(win.topSpacerPx, 47 * 148);
  assert.equal(win.bottomSpacerPx, (1000 - 58) * 148);
});

test("Google Drive Zero-Knowledge Vault seals and unseals with AES-256-GCM + Rust SHA-256", async () => {
  const sample = { borrowers: [{ id: "b1", principal: 50000 }], version: 1 };
  const { sha256, envelopeJson } = await driveMod.sealZeroKnowledgeBackup(sample, "StrongPass#2026");
  assert.equal(sha256.length, 64);
  assert.equal(envelopeJson.includes("50000"), false, "Ciphertext must not leak plaintext principal");

  const restored = await driveMod.unsealZeroKnowledgeBackup(envelopeJson, "StrongPass#2026");
  assert.deepEqual(restored, sample);

  await assert.rejects(
    () => driveMod.unsealZeroKnowledgeBackup(envelopeJson, "WrongPass123"),
    /./
  );
});

test("TypeScript Offline UPI QR generator creates valid vector SVG data URL", () => {
  const uri = qrMod.buildSafeUpiUri({ upiId: "vyaj@okaxis", payeeName: "Vyaj Hishob", amount: 1500 });
  assert.ok(uri.startsWith("upi://pay?"));
  assert.ok(uri.includes("am=1500"));
  const svgUrl = qrMod.generateQrSvgDataUrl(uri);
  assert.ok(svgUrl.startsWith("data:image/svg+xml;charset=utf-8,"));
});

test("Rust WASM sync batch & Web Worker client gracefully accelerate and fallback", async () => {
  await wasmMod.initWasmEngine();
  const sampleBorrowers = [
    { id: "w1", name: "चाचणी", principal: 25000, originalPrincipal: 25000, rate: 2, ratePeriod: "monthly", interestType: "reducing", startYm: "2026-01", loanDate: "2026-01-01", accountStatus: "active" }
  ];
  const syncRes = wasmMod.computeBorrowerLedgersBatchSyncIfReady(sampleBorrowers, "2026-03", { asOfIso: "2026-03-10" });
  assert.ok(syncRes, "Synchronous WASM batch should run once initialized");
  assert.equal(syncRes.engine, "rust-wasm");
  assert.equal(syncRes.rows[0].monthlyInterestPaise, 50000n);

  const workerWarm = await wasmMod.warmupLedgerWorker();
  assert.equal(workerWarm, "idle", "Headless Node environment without Worker returns idle safely");
  const workerRes = await wasmMod.computeBorrowerLedgersBatchInWorker(sampleBorrowers, "2026-03", { asOfIso: "2026-03-10" });
  assert.equal(workerRes.via, "main");
  assert.equal(workerRes.engine, "rust-wasm");
  assert.equal(workerRes.rows[0].monthlyInterestPaise, 50000n);
});

test("index.html CSP explicitly allows wasm-unsafe-eval for browser WebAssembly", async () => {
  const fs = await import("node:fs/promises");
  const html = await fs.readFile(new URL("../index.html", import.meta.url), "utf8");
  const cspMatch = html.match(/http-equiv=["']Content-Security-Policy["'][^>]*content="([^"]+)"/i);
  assert.ok(cspMatch, "CSP meta tag missing");
  assert.ok(cspMatch[1].includes("'wasm-unsafe-eval'"), "CSP script-src must include 'wasm-unsafe-eval'");
});

test("Only isolated search and filter updates bypass the dashboard", async () => {
  const store = await import("../src/core/store.js");
  const original = store.getState();
  const events = [];
  const unsubscribe = store.subscribeStore((state, filtersOnly) => events.push([state.filters.search, filtersOnly]));
  try {
    store.updateFilters({ search: "patil" });
    store.updateFilters({ job: "govt" });
    store.updateUi({ hideAmounts: true });
    store.setState({ borrowers: [], filters: original.filters });
    assert.deepEqual(events, [["patil", true], ["patil", true], ["patil", false], [original.filters.search, false]]);
  } finally {
    unsubscribe();
    store.setState(original);
  }
});

test("Monthly cache reuses unchanged ledgers and matches independent totals after edits and account changes", async () => {
  const store = await import("../src/core/store.js");
  const original = store.getState();
  const ym = "2026-06";
  const borrowers = ["a", "b"].map(id => ({ id, startYm: "2026-05", principal: 10001, rate: 2, partialPayments: {} }));
  const read = (month = ym) => {
    const report = store.getUnifiedMonthReport(month);
    assert.deepEqual(report, store.buildMonthReport(store.getState(), month));
    return report.rows.map(row => row.ledger);
  };
  try {
    store.resetStoreForUser({ uid: "owner1" });
    store.setState({ borrowers });
    const before = read();
    const may = read("2026-05");
    const next = structuredClone(borrowers);
    next[0].partialPayments[ym] = 12.34;
    store.setState({ borrowers: next });
    const after = read();
    assert.notEqual(before[0], after[0]);
    assert.equal(before[1], after[1]);
    assert.equal(read("2026-05")[1], may[1]);
    next[0].partialPayments[ym] = 45.67;
    store.setState({ borrowers: next });
    assert.notEqual(read()[0], after[0]);
    store.setState({ udhaari: [{ id: "u", amount: 100, givenYm: ym }] });
    assert.equal(read()[1], before[1]);
    store.setState({ borrowers: [next[1]] });
    assert.equal(read().length, 1);
    store.setState({ user: { uid: "owner2" } });
    assert.notEqual(read()[0], before[1]);
  } finally {
    store.setState(original);
  }
});

test("Search reuses phonetic matches without retaining stale names or mobile numbers", async () => {
  const { prepareSmartSearch } = await import("../src/ui/dom-utils.js");
  const match = prepareSmartSearch("patil");
  const b = { name: "राजेश पाटील", mobile: "9876543210", guarantor: "सुरेश" };
  assert.equal(match(b), true);
  assert.equal(prepareSmartSearch("सुरेश")(b), true);
  assert.equal(prepareSmartSearch("९८७६")(b), true);
  b.name = "अजय";
  b.mobile = "1234567890";
  assert.equal(match(b), false);
  assert.equal(prepareSmartSearch("9876")(b), false);
  assert.equal(prepareSmartSearch("   ")(b), true);
});
