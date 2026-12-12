import test from "node:test";
import assert from "node:assert/strict";
import { routeMarathiCommand } from "../src/features/ai-next/intent.js";
const BORROWERS = [
  {
    id: "b1",
    name: "Ramesh Patil",
    mobile: "9820111222",
    principal: 50000,
    rate: 3,
    ratePeriod: "monthly",
    interestType: "reducing",
    startYm: "2025-10",
    loanDate: "2025-10-01",
    accountStatus: "active",
    docVersion: 5,
    paidMonths: { "2025-10": true },
  },
];

const REF = new Date("2026-01-15T06:00:00Z");

test("003 (P0): Rejects negative, hypothetical, and quoted financial write commands", () => {
  const negMr = routeMarathiCommand("रमेशचे ५०० जमा करू नको", BORROWERS, {}, REF);
  assert.equal(negMr.ok, false);
  assert.equal(negMr.requiresConfirmation, false);

  const negRom = routeMarathiCommand("ramesh che 500 jama karu nako", BORROWERS, {}, REF);
  assert.equal(negRom.ok, false);

  const negEng = routeMarathiCommand("don't collect 500 from ramesh", BORROWERS, {}, REF);
  assert.equal(negEng.ok, false);

  const hypo = routeMarathiCommand("जर रमेशचे ५०० जमा केले तर किती बाकी राहील?", BORROWERS, {}, REF);
  assert.equal(hypo.ok, false);

  const quoted = routeMarathiCommand('रमेश म्हणाला "५०० जमा कर"', BORROWERS, {}, REF);
  assert.equal(quoted.ok, false);
});

test("N12 (P1): Detects explicit UPI/Bank/Cash payment modes vs implicit default", () => {
  const upi = routeMarathiCommand("रमेशचे ५०० यूपीआय जमा कर", BORROWERS, {}, REF);
  assert.equal(upi.paymentMode, "UPI");
  assert.equal(upi.modeExplicitlySpecified, true);

  const bank = routeMarathiCommand("ramesh 500 bank transfer jama kar", BORROWERS, {}, REF);
  assert.equal(bank.paymentMode, "Bank");
  assert.equal(bank.modeExplicitlySpecified, true);

  const implicit = routeMarathiCommand("रमेशचे ५०० जमा कर", BORROWERS, {}, REF);
  assert.equal(implicit.paymentMode, undefined); // v3 requires an explicit choice
  assert.equal(implicit.modeExplicitlySpecified, false);
});

test("never confuse principal receipt, reversal, waiver or contradiction with a new loan", () => {
  const one = [{ ...BORROWERS[0], name: "Ram" }];
  const route = (text) => routeMarathiCommand(text, one, {}, REF);
  const received = route("ram che 5000 muddl jama kr");
  assert.equal(received.intent, "PRINCIPAL_RECEIPT");
  assert.equal(received.amountPaise, 500000n);
  assert.equal(received.isCollect, false);
  for (const [raw, expect] of [
    ["ram che muddal 500 kami kar", "REDUCE_PRINCIPAL"],
    ["ram add principal 500", "ADD_PRINCIPAL"],
    ["ram reduce principal 500", "REDUCE_PRINCIPAL"],
    ["ram cancel payment", "REVERSE_PAYMENT"],
    ["ram undo last", "REVERSE_PAYMENT"],
    ["ram ya month vyaj 500 maf kar", "WAIVER"],
    ["ram che jama 500 kami kar", "DECREASE_PAYMENT"],
    ["ram vyaj kami kra 1200", "CLARIFY"],
  ]) {
    const r = route(raw);
    assert.equal(r.intent, expect, raw);
    assert.equal(r.isCollect, false, raw);
  }
  for (const raw of [
    "ram jama 5000 nahi, 500",
    "ram 500 700 jama",
    "ram jama -500",
    "ram jama +1",
    "ram jama 0",
    "ram 1e3 jama",
    "ram 1.0001 jama",
    "ram 500 jama nako",
    "ram 500 jama udya",
    "ram 500 jama cash upi",
    "ram 9820111222 jama",
    "ram 1.5 lakh 200 jama",
    "ram 500 jama ka?",
  ])
    assert.equal(route(raw).ok, false, raw);
  assert.equal(route("ram did hajar jama").amountPaise, 150000n);
  assert.equal(
    routeMarathiCommand("ram 500 jama", [...one, { ...one[0], id: "other" }], {}, REF).borrowerId,
    null,
  );
  const deposit = routeMarathiCommand(
    "prashant deposit 2000 bank",
    [{ ...one[0], name: "Prashant" }],
    {},
    REF,
  );
  assert.equal(deposit.category, undefined);
  assert.equal(deposit.paymentMode, "Bank");
  assert.equal(deposit.amountPaise, 200000n);
});
