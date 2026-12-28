import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const memStore = new Map();
globalThis.localStorage = {
  getItem: (k) => (memStore.has(k) ? memStore.get(k) : null),
  setItem: (k, v) => { memStore.set(k, String(v)); },
  removeItem: (k) => { memStore.delete(k); },
  clear: () => { memStore.clear(); },
};

import { getSavedLenderStamp, saveLenderStamp, clearLenderStamp, renderAutoLenderStampSvg, renderLenderStampMarkup, getSavedLenderSignature, saveLenderSignature, clearLenderSignature, renderLenderSealAndSignMarkup } from "../src/ui/lender-stamp.js";
import { documentHtml } from "../src/features/notice-law.js";

test("lender-stamp: save, load, clear and reject unsafe image URLs", () => {
  memStore.clear();
  assert.equal(getSavedLenderStamp("u1"), null);
  const okPng = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
  saveLenderStamp("u1", { mode: "image", dataUrl: okPng, ink: "blue", size: "md", enabled: true });
  assert.equal(getSavedLenderStamp("u1")?.dataUrl, okPng);
  saveLenderStamp("u2", { mode: "image", dataUrl: "javascript:alert(1)", ink: "blue", size: "md", enabled: true });
  assert.equal(getSavedLenderStamp("u2"), null);
  clearLenderStamp("u1");
  assert.equal(getSavedLenderStamp("u1"), null);
});

test("lender-stamp: auto round & rect SVG stamps render business, license, area and ink", () => {
  const r = renderAutoLenderStampSvg({ shape: "auto-round", bizName: "Shiv Narayan Finance", licenceNo: "REB-1482", area: "MUMBAI", ink: "blue" });
  assert.ok(r.includes("<svg") && r.includes("Shiv Narayan Finance") && r.includes("REB-1482") && r.includes("#1d4ed8"));
  const q = renderAutoLenderStampSvg({ shape: "auto-rect", bizName: "Shiv Narayan Finance", licenceNo: "REB-1482", area: "MUMBAI", ink: "purple" });
  assert.ok(q.includes("<svg") && q.includes("REB-1482") && q.includes("#5b21b6"));
});

test("lender-stamp: notice-law places stamp directly above lender signature line", () => {
  const stampHtml = renderLenderStampMarkup({ mode: "auto-round", ink: "blue", size: "md", enabled: true }, { bizName: "Shiv Narayan Finance", licenceNo: "REB-1482", area: "MUMBAI" });
  const html = documentHtml({ kind: "demand", variant: "B", lang: "mr", sender: "Shiv Narayan Finance", borrower: "हर्षद पटेल", showSeal: "1", __lenderStampHtml: stampHtml });
  assert.ok(html.includes(stampHtml + '<div class="ntSignLine"></div>'));
  assert.ok(!html.includes("ntSealBox"));
});

test("lender-stamp: loan-papers wires stamp directly above lpSignLine with single file input", () => {
  const src = fs.readFileSync(path.join(process.cwd(), "src-ts/features/loan-papers.ts"), "utf8");
  assert.ok(src.includes('${stampAbove}<div class="lpSignLine"></div>'));
  assert.equal((src.match(/type="file"/g) || []).length, 1);
});

test("lender-sign: save, load, clear, reject unsafe URLs, and render layered Stamp+Signature stack", () => {
  memStore.clear();
  assert.equal(getSavedLenderSignature("u1"), null);
  const okPng = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
  assert.equal(saveLenderSignature("u1", { dataUrl: okPng, size: "lg", enabled: true }), true);
  assert.equal(saveLenderSignature("u2", { dataUrl: "javascript:alert(1)", size: "md", enabled: true }), false);
  const combined = renderLenderSealAndSignMarkup(
    { mode: "auto-round", ink: "blue", size: "md", enabled: true },
    getSavedLenderSignature("u1"),
    { bizName: "Shiv Narayan Finance", licenceNo: "REB-1482", area: "MUMBAI" }
  );
  assert.ok(combined.includes("lpSealSignStack") && combined.includes("lpSavedStamp") && combined.includes("lpSavedSign"));
  clearLenderSignature("u1");
  assert.equal(getSavedLenderSignature("u1"), null);
});

test("r100: round stamp uses curved SVG textPath and distinct inline dimensions for sm/md/lg", () => {
  const sm = renderAutoLenderStampSvg({ shape: "auto-round", bizName: "Shiv Narayan Finance", licenceNo: "REB-1482", area: "MUMBAI", ink: "blue", size: "sm" });
  const lg = renderAutoLenderStampSvg({ shape: "auto-round", bizName: "Shiv Narayan Finance", licenceNo: "REB-1482", area: "MUMBAI", ink: "blue", size: "lg" });
  assert.ok(sm.includes("<textPath") && sm.includes("width:64px;height:64px") && lg.includes("width:114px;height:114px"));
});

test("r100: printPureWhiteA4 does not mutate body.light-mode", () => {
  const duSrc = fs.readFileSync(path.join(process.cwd(), "src-ts/ui/dom-utils.ts"), "utf8");
  const fnBody = duSrc.slice(duSrc.indexOf("export function printPureWhiteA4"), duSrc.indexOf("export function printPureWhiteA4") + 1200);
  assert.ok(!fnBody.includes('classList.add("light-mode")') && !fnBody.includes('colorScheme = "light"'));
});
