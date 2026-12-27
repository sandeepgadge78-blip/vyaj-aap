// Automated CI Performance & Bundle Budget Gate (scripts/perf-budget.mjs)
// Fails CI if WASM size, dist bundle size, or financial computation latency regresses beyond budget.

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { gzipSync } from "node:zlib";

const ROOT = process.cwd();
const BUDGETS = {
  maxWasmBytes: 80 * 1024,          // 80 KB max WASM binary
  maxDistTotalBytes: 2200 * 1024,   // 2.5 MB max total PWA dist payload
  maxWasmBatch1000Ms: 150,          // < 150 ms for 1,000 borrowers in Rust WASM
  maxMemoizedReportMs: 5,           // < 5 ms for memoized month report
  maxMainJsBytes: 90 * 1024,        // <= 90 KB minified main.js boot entry
  maxMainJsGzipBytes: 26 * 1024,    // <= 26 KB gzipped main.js network payload
  maxIconsTotalBytes: 180 * 1024,   // <= 180 KB total PWA icons
  maxBootStaticImports: 22,         // <= 22 static imports in main.ts
  maxSingleJsBytes: 240 * 1024      // <= 240 KB max single minified JS
};

function walkSize(dir) {
  let total = 0;
  if (!fs.existsSync(dir)) return 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) total += walkSize(full);
    else if (entry.isFile()) total += fs.statSync(full).size;
  }
  return total;
}

const wasmPath = path.join(ROOT, "src/core/wasm/vyaj_engine.wasm");
if (!fs.existsSync(wasmPath)) {
  console.error(`[PERF_BUDGET_FAIL] Missing WASM binary at ${wasmPath}`);
  process.exit(1);
}
const wasmBytes = fs.statSync(wasmPath).size;

const distDir = path.join(ROOT, "dist");
if (!fs.existsSync(distDir)) {
  console.error("[PERF_BUDGET_FAIL] dist/ directory missing. Run npm run build first.");
  process.exit(1);
}
const distBytes = walkSize(distDir);
const mainJsRaw = fs.readFileSync(path.join(distDir, "src/main.js"));
const mainJsBytes = mainJsRaw.length;
const mainJsGzipBytes = gzipSync(mainJsRaw, { level: 9 }).length;
const iconsBytes = ["icon.png", "icon-192.png", "icon-512.png", "icon-512-maskable.png"].reduce((s, f) => s + fs.statSync(path.join(distDir, f)).size, 0);
const mainSrc = fs.readFileSync(path.join(ROOT, "src-ts/main.ts"), "utf8");
const bootStaticImports = (mainSrc.match(/^import\s+/gm) || []).length;
let maxSingleJsBytes = 0;
(function scanMax(d) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const f = path.join(d, e.name); if (e.isDirectory()) scanMax(f); else if (/\.m?js$/.test(e.name)) maxSingleJsBytes = Math.max(maxSingleJsBytes, fs.statSync(f).size); } })(path.join(distDir, "src"));

const rawBench = execFileSync(process.execPath, [path.join(ROOT, "scripts/benchmark.mjs")], {
  cwd: ROOT,
  encoding: "utf8"
});
const bench = JSON.parse(rawBench);

const failures = [];
if (wasmBytes > BUDGETS.maxWasmBytes) {
  failures.push(`WASM binary ${wasmBytes}B exceeds budget ${BUDGETS.maxWasmBytes}B`);
}
if (distBytes > BUDGETS.maxDistTotalBytes) {
  failures.push(`dist/ total size ${distBytes}B exceeds budget ${BUDGETS.maxDistTotalBytes}B`);
}
if (mainJsBytes > BUDGETS.maxMainJsBytes) {
  failures.push(`dist/src/main.js ${mainJsBytes}B exceeds budget ${BUDGETS.maxMainJsBytes}B`);
}
if (mainJsGzipBytes > BUDGETS.maxMainJsGzipBytes) {
  failures.push(`dist/src/main.js gzip ${mainJsGzipBytes}B exceeds budget ${BUDGETS.maxMainJsGzipBytes}B`);
}
if (iconsBytes > BUDGETS.maxIconsTotalBytes) {
  failures.push(`Icons total ${iconsBytes}B exceeds budget ${BUDGETS.maxIconsTotalBytes}B`);
}
if (bootStaticImports > BUDGETS.maxBootStaticImports) {
  failures.push(`main.ts static imports ${bootStaticImports} exceeds budget ${BUDGETS.maxBootStaticImports}`);
}
if (maxSingleJsBytes > BUDGETS.maxSingleJsBytes) {
  failures.push(`Largest minified JS ${maxSingleJsBytes}B exceeds budget ${BUDGETS.maxSingleJsBytes}B`);
}
if (bench?.counts?.wasmEngine !== "rust-wasm" || bench?.counts?.wasmParityOk !== true) {
  failures.push(`Rust WASM parity check failed (engine=${bench?.counts?.wasmEngine}, parity=${bench?.counts?.wasmParityOk})`);
}
if (Number(bench?.timingsMs?.computeBorrowerLedger_x1000_RustWASM ?? Infinity) > BUDGETS.maxWasmBatch1000Ms) {
  failures.push(`Rust WASM x1000 latency ${bench?.timingsMs?.computeBorrowerLedger_x1000_RustWASM}ms > ${BUDGETS.maxWasmBatch1000Ms}ms`);
}
if (Number(bench?.timingsMs?.getUnifiedMonthReport_memoized ?? Infinity) > BUDGETS.maxMemoizedReportMs) {
  failures.push(`Memoized report ${bench?.timingsMs?.getUnifiedMonthReport_memoized}ms > ${BUDGETS.maxMemoizedReportMs}ms`);
}

const summary = {
  wasmBytes,
  distBytes,
  mainJsBytes,
  mainJsGzipBytes,
  iconsBytes,
  bootStaticImports,
  maxSingleJsBytes,
  wasmBatch1000Ms: bench.timingsMs.computeBorrowerLedger_x1000_RustWASM,
  jsBatch1000Ms: bench.timingsMs.computeBorrowerLedger_x1000_JS,
  wasmSpeedupX: bench.timingsMs.wasmSpeedupX,
  memoizedReportMs: bench.timingsMs.getUnifiedMonthReport_memoized,
  wasmParityOk: bench.counts.wasmParityOk
};

if (failures.length > 0) {
  console.error("Performance Budget FAILED:\n" + failures.map((f) => "  - " + f).join("\n"));
  console.error(JSON.stringify(summary, null, 2));
  process.exit(1);
}

console.log("Performance Budget PASSED:\n" + JSON.stringify(summary, null, 2));
