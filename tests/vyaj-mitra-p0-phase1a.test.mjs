import test from "node:test";
import assert from "node:assert/strict";

import {
  parseMarathiAmount,
  parseTemporalStrict,
  extractIsolatedAmounts,
} from "../src/features/ai-next/intent.js";
import { parseStrictDate } from "../src/core/ledger-v16.js";
const decimalStringToPaise = (value) => {
  const result = parseMarathiAmount(value);
  return { ok: !!result, ...result };
};
const multiplyDecimalStringToPaise = (value, scale) => ({ paise: decimalStringToPaise(value).paise * scale });
const parseStrictIsoDate = (value) => ({ ok: parseStrictDate(value).valid });
const isValidGregorianDate = (y, m, d) => parseStrictDate([y, m, d].join("-")).valid;
test("001 (P0): Exact decimal-string to BigInt paise avoids float drift & enforces safe boundaries", () => {
  assert.equal(decimalStringToPaise("19.99").paise, 1999n);
  assert.equal(decimalStringToPaise("५००.५०").paise, 50050n);
  assert.equal(decimalStringToPaise("1,25,000.05").paise, 12500005n);
  assert.equal(decimalStringToPaise("10.125").ok, false); // >2 decimals rejected
  assert.equal(decimalStringToPaise("-500").ok, false);
  assert.equal(decimalStringToPaise("999999999999999").ok, false); // exceeds boundary
  assert.equal(multiplyDecimalStringToPaise("1.5", 100000n).paise, 15000000n);
});

test("N08 (P0): Strict Gregorian calendar rejects impossible dates like Feb 31 & non-leap Feb 29", () => {
  assert.equal(isValidGregorianDate(2024, 2, 29), true);
  assert.equal(isValidGregorianDate(2025, 2, 29), false);
  assert.equal(isValidGregorianDate(2026, 2, 31), false);
  assert.equal(parseStrictIsoDate("2026-02-31").ok, false);
  assert.equal(parseStrictIsoDate("2026-04-31").ok, false);
  assert.equal(parseStrictIsoDate("2026-01-15").ok, true);

  const bad = parseTemporalStrict("रमेशचे 2026-02-31 रोजी ५०० जमा कर", new Date("2026-01-15T06:00:00Z"));
  assert.equal(bad.ok, false);
  assert.ok(bad.dateErrors.length > 0);
});

test("N09 (P1): Future promise dates & ambiguous Marathi 'parva' clarification", () => {
  const ref = new Date("2026-01-15T06:00:00Z"); // 2026-01-15 IST
  const tmrw = parseTemporalStrict("रमेश उद्या पैसे देणार आहे", ref);
  assert.equal(tmrw.promiseDate, "2026-01-16");

  const nextWeek = parseTemporalStrict("ramesh will pay next week", ref);
  assert.equal(nextWeek.promiseDate, "2026-01-22");

  const in5 = parseTemporalStrict("5 दिवसांनी पैसे देतो", ref);
  assert.equal(in5.promiseDate, "2026-01-20");

  const futureParva = parseTemporalStrict("रमेश परवा पैसे देणार आहे", ref);
  assert.equal(futureParva.needsDateClarification, false);
  assert.equal(futureParva.promiseDate, "2026-01-17");

  const pastParva = parseTemporalStrict("रमेशने परवा ५०० जमा केले", ref);
  assert.equal(pastParva.needsDateClarification, false);
  assert.equal(pastParva.paymentDate, "2026-01-13");

  const ambigParva = parseTemporalStrict("रमेश परवा ५००", ref);
  assert.equal(ambigParva.needsDateClarification, true);
  assert.equal(ambigParva.clarificationOptions?.length, 2);
});

test("N10 (P0): Span-isolated amount extraction ignores phones, dates, rates, years & rejects multiple ambiguous amounts", () => {
  const withNoise = extractIsolatedAmounts("9820111222 Ramesh 3% rate 15/01/2026 3 mahine 500 jama");
  assert.equal(withNoise.ok, true);
  assert.equal(withNoise.amount?.paise, 50000n);

  const onlyPhoneAndRate = extractIsolatedAmounts("call 9820111222 at 3% for 2025-11");
  assert.equal(onlyPhoneAndRate.ok, true);
  assert.equal(onlyPhoneAndRate.amount, null);

  const ambiguous = extractIsolatedAmounts("रमेशचे ५०० की ७०० जमा कर");
  assert.equal(ambiguous.ok, false);
  assert.equal(ambiguous.isAmbiguous, true);

  const neg = extractIsolatedAmounts("रमेशचे -500 जमा कर");
  assert.equal(neg.ok, false);
  assert.equal(neg.negativeRejected, true);
});
