import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { gzipSync } from "node:zlib";

const ROOT = process.cwd();

function walkTs(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walkTs(p));
    else if (e.isFile() && e.name.endsWith(".ts")) out.push(p);
  }
  return out;
}

test("Audit Hardening: no window.open(_blank) without noopener,noreferrer", () => {
  for (const f of walkTs(path.join(ROOT, "src-ts"))) {
    const src = fs.readFileSync(f, "utf8");
    for (const m of src.matchAll(/window\.open\([^\n;]+\)/g)) {
      if (/["']_blank["']/.test(m[0])) {
        assert.match(m[0], /noopener/, `Missing noopener in ${path.relative(ROOT, f)}: ${m[0]}`);
      }
    }
  }
});

test("Audit Hardening: package.json test suite includes loan-papers & notices & audit-hardening", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
  const testScript = String(pkg?.scripts?.test || "");
  assert.match(testScript, /tests\/loan-papers\.test\.mjs/);
  assert.match(testScript, /tests\/notices\.test\.mjs/);
  assert.match(testScript, /tests\/audit-hardening\.test\.mjs/);
});

test("Audit Hardening: main.js gzipped network size stays fast (<= 26 KB)", () => {
  const mainPath = path.join(ROOT, "dist/src/main.js");
  if (!fs.existsSync(mainPath)) return;
  const raw = fs.readFileSync(mainPath);
  const gz = gzipSync(raw, { level: 9 });
  assert.ok(raw.length <= 90 * 1024, `main.js raw ${raw.length}B > 90KB`);
  assert.ok(gz.length <= 26 * 1024, `main.js gzip ${gz.length}B > 26KB`);
});

test("Audit Hardening: boot theme & security storage helpers guard localStorage", () => {
  const mainTs = fs.readFileSync(path.join(ROOT, "src-ts/main.ts"), "utf8");
  const pinTs = fs.readFileSync(path.join(ROOT, "src-ts/features/security-pin.ts"), "utf8");
  assert.match(mainTs, /function applySavedTheme[\s\S]{0,220}try\s*\{/);
  assert.match(pinTs, /function getSecStorage[\s\S]{0,80}try\s*\{/);
  assert.match(pinTs, /function setSecStorage[\s\S]{0,80}try\s*\{/);
  assert.match(pinTs, /function removeSecStorage[\s\S]{0,80}try\s*\{/);
});

test("Stage 1 (AUD-010): extractYm handles Date objects across IST midnight", async () => {
  const { extractYm } = await import("../src/core/ledger-v16.js");
  assert.equal(extractYm(new Date("2026-03-31T18:29:59Z")), "2026-03");
  assert.equal(extractYm(new Date("2026-03-31T18:30:00Z")), "2026-04");
  assert.equal(extractYm(new Date("invalid")), "");
});

test("Stage 2 (AUD-013,027): Balance Sheet unclamped cash & NPA dueDay 31", async () => {
  const { computeFinancialStatements, computeNpaAndDpdReport } = await import("../src/core/accounting-engine.js");
  const st = computeFinancialStatements({
    reportSummary: { totalPrincipal: 100000, totalPending: 0, collectedInterest: 0, advanceWalletTotal: 0 },
    udhaariSummary: { totalRemaining: 0 },
    capitalPosition: { netOwnerCapital: 50000, availableLiquid: -50000 },
    journals: []
  });
  const assetSum = st.balanceSheet.assets.cashAndBank
    + st.balanceSheet.assets.loansReceivable
    + st.balanceSheet.assets.udhaariReceivable
    + st.balanceSheet.assets.interestReceivable;
  assert.equal(assetSum, st.balanceSheet.assets.totalAssets);
  assert.equal(st.balanceSheet.assets.totalAssets, 50000);

  const npa = computeNpaAndDpdReport(
    [{
      b: { id: "b1", name: "Test", interestDay: 31 },
      ledger: { isClosed: false, principalPaise: 1000000n, totalPayablePaise: 20000n, remainingThisMonthPaise: 0n, pastPendingMonths: ["2026-01"] }
    }],
    "2026-02-01"
  );
  assert.equal(npa.buckets.dpd_1_30.count, 1);
  assert.equal(npa.buckets.dpd_1_30.items[0]?.dpd, 1);
});

test("Stage 2 (AUD-028,029): Passbook preserves same-day ADDs & clamps once", async () => {
  const { buildPassbookData } = await import("../src/core/passbook-engine.js");
  const pb = buildPassbookData({
    id: "pb1",
    name: "Test",
    principal: 20000,
    originalPrincipal: 10000,
    startYm: "2026-01",
    loanDate: "2026-01-01",
    principalHistory: [
      { date: "2026-01-10", amount: 5000, type: "ADD" },
      { date: "2026-01-10", amount: 5000, type: "ADD" }
    ],
    paymentHistory: [{ date: "2026-01-15", ym: "2026-01", amount: 500, mode: "Cash" }],
    receiptCorrections: [
      { date: "2026-01-16", ym: "2026-01", delta: -800 },
      { date: "2026-01-17", ym: "2026-01", delta: 400 }
    ]
  });
  assert.equal(pb.totals.finalPrincipalP, 2000000n);
  assert.equal(pb.totals.interestCashP, 10000n);
});

test("Stage 2 (AUD-030): Customer Risk uses todayIso day instead of wall clock", async () => {
  const { computeCustomerRisk } = await import("../src/core/customer-risk.js");
  const r = computeCustomerRisk(
    { id: "r1", name: "Test", principal: 10000, rate: 2, interestType: "monthly", startYm: "2026-03", interestDay: 20 },
    { status: "pending", totalPayable: 200, remainingThisMonth: 200, pastPendingMonths: [] },
    "2026-03-05"
  );
  assert.equal(r.reasons.some((x) => x.includes("उलटली")), false);
});

test("Stage 3 (AUD-002,003,019): rules & team-workflow-repo enforce UID-only RBAC and tightened backups", async () => {
  const rules = fs.readFileSync("firestore.rules", "utf8");
  assert.ok(!rules.includes("d.get('role', '') in ['owner',"), "validTeamMember must not allow owner role");
  assert.ok(rules.includes("request.resource.data.get('memberUid', '') == id"), "teamMembers must enforce memberUid == id");
  assert.ok(rules.includes("id.matches('copy_[a-zA-Z0-9_-]{1,64}')"), "cloudBackups copy_ fallback must be tightened");
  assert.ok(rules.includes("request.resource.data.entries[0] == resource.data.entries[0]"), "cashbookChunks must guard append-only boundary");
});

test("Stage 4 (Offline, Resilience, PIN & SW): append-only cashbook, KYC PII scrubbing & pinned SW cache", async () => {
  const { scrubPii } = await import("../src/core/resilience.js");
  assert.equal(scrubPii("PAN ABCDE1234F Aadhaar 1234 5678 9012"), "PAN [PAN] Aadhaar [AADHAAR]");
  const cbs = fs.readFileSync("src-ts/data/cashbook-sharded.ts", "utf8");
  assert.ok(cbs.includes("entries: [...rows, entry]"), "cashbook-sharded must append entries");
  const sw = fs.readFileSync("sw.js", "utf8");
  assert.ok(!sw.includes("|| (await caches.match(core"), "sw.js must not serve stale cross-cache CORE_ASSETS");
  const oq = fs.readFileSync("src-ts/data/offline-queue.ts", "utf8");
  assert.ok(oq.includes("tx.onerror = () => reject(tx.error)"), "rememberFailure must handle tx.onerror");
});

test("Stage 5 (Web Worker Reports & Perf): portfolio report aggregates exact BigInt totals & slims payloads", async () => {
  const { computeMonthlyPortfolioReportInWorker } = await import("../src/core/wasm-engine.js");
  const sample = [
    { id: "b1", name: "Ramesh", principal: 50000, rate: 2, ratePeriod: "monthly", startYm: "2026-01", interestDay: 10, paidMonths: { "2026-03": { amount: 1000 } } },
    { id: "b2", name: "Suresh", principal: 25000, rate: 2, ratePeriod: "monthly", startYm: "2026-01", interestDay: 10, paidMonths: {} }
  ];
  const rep = await computeMonthlyPortfolioReportInWorker(sample, "2026-03", { asOfIso: "2026-03-15" });
  assert.equal(rep.totalPrincipalPaise, 7500000n);
  assert.equal(rep.totalMonthlyInterestPaise, 150000n);
  assert.equal(rep.counts.paid, 1);
  assert.equal(rep.counts.unpaid, 1);
  const wasmSrc = fs.readFileSync("src-ts/core/wasm-engine.ts", "utf8");
  assert.ok(wasmSrc.includes("slimBorrowersForWorker(borrowers)"), "fullLedgersInWorker must slim borrower media payloads");
});

test("Stage 6 (Backup Completeness & Restore Lock): restore lock, last_pre_restore seal & meta completeness", async () => {
  const vaultSrc = fs.readFileSync("src-ts/data/backup-vault.ts", "utf8");
  assert.ok(vaultSrc.includes("activeRestoreByUid"), "backup-vault must guard concurrent restores");
  assert.ok(vaultSrc.includes('vyaj_restore_'), "backup-vault must use Web Locks for cross-tab restore lock");
  assert.ok(vaultSrc.includes('tx.set(paths.cloudBackups.doc("last_pre_restore"), { completed: true }'), "restore must atomically seal last_pre_restore");
  const imgSrc = fs.readFileSync("src-ts/data/account-image.ts", "utf8");
  assert.ok(imgSrc.includes('readSafeDoc("closedMonths")'), "account-image must include closedMonths");
  assert.ok(imgSrc.includes('readSafeDoc("receiptCounters")'), "account-image must include receiptCounters");
});

test("Stage 7 (Marathi Font, 44px Touch, IME & Android Kotlin): IME guard, Devanagari font, 44px touch & Kotlin hardening", async () => {
  const ma = fs.readFileSync("src-ts/ui/marathi-assist.ts", "utf8");
  assert.ok(ma.includes("compositionstart") && ma.includes("isComposing"), "marathi-assist must guard IME composition");
  const css = fs.readFileSync("css/design-system.css", "utf8");
  assert.ok(css.includes("Noto Sans Devanagari") && css.includes("min-height: 44px !important"), "design-system.css must include Devanagari font & 44px touch targets");
  const cap = JSON.parse(fs.readFileSync("capacitor.config.json", "utf8"));
  assert.equal(cap.android.captureInput, false, "capacitor android.captureInput must be false for Indic IMEs");
  const kt = fs.readFileSync("docs/android-kotlin-hardening/MainActivity.kt", "utf8");
  assert.ok(kt.includes("FLAG_SECURE") && kt.includes("OnBackPressedCallback"), "MainActivity.kt must enforce FLAG_SECURE and back navigation");
});

test("Stage 8 (Cloud Functions, Webhooks, Reminders & Retention): integrity parity, 256KB webhook cap, IST reminders & clock skew", async () => {
  const integ = fs.readFileSync("functions/integrity.js", "utf8");
  assert.ok(integ.includes('"closedMonths" in image') && integ.includes('"receiptCounters" in image'), "integrity.js must verify closedMonths & receiptCounters");
  const wh = fs.readFileSync("functions/enterprise-webhooks.js", "utf8");
  assert.ok(wh.includes("262144") && wh.includes("413"), "enterprise-webhooks.js must reject >256KB payloads");
  const rem = fs.readFileSync("scripts/send-reminders.js", "utf8");
  assert.ok(rem.includes("{ asOfIso: todayStr }"), "send-reminders.js must pass IST asOfIso");
  const { reviewBackups } = await import("../scripts/backup-retention.mjs");
  const now = Date.now();
  const sha = "a".repeat(64);
  const id = "copy_12345678-1234-1234-1234-1234567890ab_";
  const out = reviewBackups({ chunkPrefix: id, sha256: sha, chunkCount: 1 }, [], [{ id, manifest: { chunkPrefix: id, sha256: sha, chunkCount: 1 }, createdAtMs: now + 60000, recovery: false }], now);
  assert.equal(out.sealed, 1);
});

test("Stage 9 (CI/CD & Android APK Pipeline): no stale release workflows, APK FLAG_SECURE & actions v5", async () => {
  const wfDir = ".github/workflows";
  const files = fs.readdirSync(wfDir);
  assert.equal(files.filter((f) => f.startsWith("release-")).length, 0, "stale one-off release-*.yml workflows must be removed");
  const apkWf = fs.readFileSync(wfDir + "/build-android-apk.yml", "utf8");
  assert.ok(apkWf.includes("FLAG_SECURE") && apkWf.includes("OnBackPressedCallback") && apkWf.includes("timeout-minutes: 25"), "build-android-apk.yml must inject FLAG_SECURE, back guard & timeout");
  const remWf = fs.readFileSync(wfDir + "/promise-reminders.yml", "utf8");
  assert.ok(remWf.includes("actions/checkout@v5") && remWf.includes("actions/setup-node@v5"), "promise-reminders.yml must use actions v5");
  const chkWf = fs.readFileSync(wfDir + "/checks.yml", "utf8");
  assert.ok(chkWf.includes("cancel-in-progress: true"), "checks.yml must configure concurrency");
});

test("Stage 10 (Final Release, Security Headers & SW Cache): HSTS, Permissions-Policy, r118 cache & v3.5.4", async () => {
  const fb = fs.readFileSync("firebase.json", "utf8");
  assert.ok(fb.includes("Strict-Transport-Security") && fb.includes("Permissions-Policy"), "firebase.json must include HSTS & Permissions-Policy");
  assert.ok(fb.includes("camera=(self)") && fb.includes("microphone=(self)"), "Permissions-Policy must preserve OCR camera & Marathi voice mic");
  const sw = fs.readFileSync("sw.js", "utf8");
  assert.ok(sw.includes("vyaj-infinity-cache-v3-5-4-r118-audit-hardened"), "sw.js must bump CACHE_NAME for r118 release");
  const pkg = JSON.parse(fs.readFileSync("package.json", "utf8"));
  assert.equal(pkg.version, "3.5.4");
});

test("Mic Fix: synchronous SpeechRecognition start, marathi-assist focusout guard & Android RECORD_AUDIO", async () => {
  const ss = fs.readFileSync("src-ts/features/smart-suite.ts", "utf8");
  assert.ok(ss.includes("activeMic.interimResults = true") && ss.includes("activeMic.start();"), "smart-suite must start SpeechRecognition synchronously with interimResults");
  const ma = fs.readFileSync("src-ts/ui/marathi-assist.ts", "utf8");
  assert.ok(ma.includes("if (activeRec) return;") && ma.includes('micBtn.addEventListener("click"'), "marathi-assist must use click gesture and not kill activeRec on focusout");
  const apkWf = fs.readFileSync(".github/workflows/build-android-apk.yml", "utf8");
  assert.ok(apkWf.includes("android.permission.RECORD_AUDIO"), "APK workflow must declare RECORD_AUDIO permission");
});
