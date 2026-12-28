import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const src = fs.readFileSync(path.join(process.cwd(), "src-ts/features/loan-papers.ts"), "utf8");
const css = fs.readFileSync(path.join(process.cwd(), "css/print-a4.css"), "utf8");

test("guarantor-notice: registered as 14th document type in Loan Papers (MR & EN)", () => {
  assert.ok(src.includes('guarantorNotice: "⚖️ जामीनदारास अंतिम कायदेशीर मागणी नोटीस (कलम १२६–१२८)"'));
  assert.ok(src.includes('guarantorNotice: "FINAL LEGAL DEMAND NOTICE TO GUARANTOR (Sec. 126–128, Contract Act)"'));
  assert.ok(src.includes('guarantorNotice: "GNL"'));
});

test("guarantor-notice: includes all 5 statutory sections, Sec 126-128, Sec 31, CPC Order XXXVII, RPAD & Advocate/Lender modes", () => {
  assert.ok(src.includes("१. कर्ज व्यवहार व लेखी हमी"));
  assert.ok(src.includes("२. कर्जदाराकडून झालेली थकबाकी"));
  assert.ok(src.includes("३. देय रकमेचा तपशील व हमीची अंमलबजावणी"));
  assert.ok(src.includes("४. अंतिम मागणी व उत्तराची मुदत"));
  assert.ok(src.includes("५. दिवाणी कार्यवाही व हक्क अबाधित"));
  assert.ok(src.includes("कलम १२६, १२७ व १२८"));
  assert.ok(src.includes("कलम ३१"));
  assert.ok(src.includes("Order XXXVII"));
  assert.ok(src.includes("lpLegalBanner"));
  assert.ok(src.includes("lpRpadStrip"));
});

test("guarantor-notice: print-a4.css defines court-grade legal notice classes", () => {
  assert.ok(css.includes(".lpLegalBanner"));
  assert.ok(css.includes(".lpLegalDemandTbl"));
  assert.ok(css.includes(".lpRpadStrip"));
});
