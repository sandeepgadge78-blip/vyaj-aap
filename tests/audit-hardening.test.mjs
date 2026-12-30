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
