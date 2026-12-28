import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const ROOT = process.cwd();
const loanPapersSrc = fs.readFileSync(path.join(ROOT, "src-ts/features/loan-papers.ts"), "utf8");
const domUtilsSrc = fs.readFileSync(path.join(ROOT, "src-ts/ui/dom-utils.ts"), "utf8");
const noticesSrc = fs.readFileSync(path.join(ROOT, "src-ts/features/notices.ts"), "utf8");
const driveVaultSrc = fs.readFileSync(path.join(ROOT, "src-ts/data/google-drive-vault.ts"), "utf8");
const cloudCenterSrc = fs.readFileSync(path.join(ROOT, "src-ts/features/cloud-platform-center.ts"), "utf8");

test("loan-papers: registers all 14 statutory & legal deed types including Guarantor Notice & NOC", () => {
  const expectedKeys = [
    "form", "note", "form11", "form12", "form14", "form15",
    "guarantee", "info", "consent", "guarantorNotice", "terms",
    "receipt", "balance", "noc"
  ];
  for (const key of expectedKeys) {
    assert.match(loanPapersSrc, new RegExp(`\\b${key}\\s*:`), `Missing loan paper type: ${key}`);
  }
});

test("loan-papers & notices: no raw blocking window.confirm() calls remain", () => {
  assert.doesNotMatch(loanPapersSrc, /\b(?:window\.)?confirm\s*\(/);
  assert.doesNotMatch(noticesSrc, /\b(?:window\.)?confirm\s*\(/);
  assert.match(loanPapersSrc, /openConfirmDialog\(/);
  assert.match(noticesSrc, /openConfirmDialog\(/);
});

test("dom-utils: printPureWhiteA4 enforces re-entrancy guard and afterprint cleanup", () => {
  assert.match(domUtilsSrc, /let _printInFlight = false;/);
  assert.match(domUtilsSrc, /addEventListener\("afterprint", cleanup, \{ once: true \}\)/);
  assert.match(domUtilsSrc, /if \(area\) area\.innerHTML = "";/);
});

test("google-drive: retryWithBackoff uses >= 3 attempts and Drive Restore is wired in UI", () => {
  assert.match(driveVaultSrc, /maxAttempts:\s*3/);
  assert.doesNotMatch(driveVaultSrc, /const LEGACY_BACKUP_FOLDER_NAME/);
  assert.match(cloudCenterSrc, /downloadAndDecryptDriveBackup/);
  assert.match(cloudCenterSrc, /data-gd-restore=/);
});
