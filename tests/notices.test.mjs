import test from "node:test";
import assert from "node:assert/strict";
import { titles, documentHtml, problem, warnings, claim, plusDays } from "../src/features/notice-law.js";

const day = "2026-12-27";
const sample = {
  number: "N123", date: day, place: "मुंबई", mode: "टपाल", sender: "धनको", address: "मुंबई", signer: "मालक", borrower: "<img onerror=alert(1)>", residence: "कुर्ला", reference: "L1", loan: "2026-01-01", original: "25000", due: "2026-10-01", rate: "12", start: "2026-09-01", end: "2026-09-30", principal: "20000", interest: "125.45", paidI: "25.10", paidP: "10.09", days: "15", payment: "बँक",
  surety: "जामीनदार", suretyAddress: "दादर", guaranteeDate: "2026-01-01", proof: "G1", coverage: "मर्यादित", cap: "5000.20", priorDate: "2026-11-01", prior: "P", service: "नोंद", noteDate: "2026-01-01", notePlace: "मुंबई", face: "25000", terms: "तीन हप्ते", settled: "2026-09-01", installment: "२", drawer: "धनादेशकर्ता", drawerAddress: "दादर", chequeNo: "001234", bank: "बँक", chequeDate: "2026-11-01", presented: "2026-11-26", returned: "2026-11-27", reason: "Funds insufficient", informed: "2026-11-27", pledgeItem: "सोने ५० ग्रॅम", pledgeValue: "350000"
};

for (const kind of Object.keys(titles)) for (const variant of ["A", "B"]) test("notice " + kind + " " + variant, () => {
  const d = { ...sample, kind, variant };
  assert.equal(problem(d, day), "");
  const html = documentHtml(d);
  assert.ok(!html.includes("<img onerror"));
  assert.equal(html.match(/<section>/g).length, 1);
  assert.equal(claim(d), ({ guarantee: 500020n, cheque: 2500000n, interest: 10035n })[kind] ?? 2009026n);
  assert.equal(problem({ kind, variant }, day), "");
});

test("minimal optional-fields notice & advocate EN/MR mode", () => {
  assert.equal(problem({ kind: "demand", variant: "B", borrower: "रमेश पाटील", principal: "10000" }, day), "");
  assert.equal(problem({ kind: "cheque", variant: "B", drawer: "सुरेश काळे", face: "25000" }, day), "");
  assert.equal(problem({ kind: "summary37", variant: "B", borrower: "अजय शर्मा", principal: "50000" }, day), "");
  const advEn = documentHtml({ kind: "summary37", variant: "B", advocateMode: "1", lang: "en", advName: "Adv. R. Deshmukh", advBar: "MAH/1234/2018", noticeFee: "2500", sender: "Gadge Finance", borrower: "Ajay Sharma", principal: "50000" });
  assert.ok(advEn.includes("Order XXXVII"));
  assert.ok(advEn.includes("Adv. R. Deshmukh"));
  assert.ok(advEn.includes("noticeTbl"));
  assert.ok(warnings({ kind: "cheque", variant: "B", drawer: "सुरेश काळे", face: "25000", informed: "2026-11-01" }, day).length > 0);
});

test("invalid amounts, dates and statutory helpers", () => {
  const ch = { ...sample, kind: "cheque", variant: "B" };
  for (const patch of [{ face: "1.234" }, { presented: "2026-11-31" }]) assert.ok(problem({ ...ch, ...patch }, day));
  assert.equal(plusDays("2026-12-25", 15), "2027-01-09");
  for (const patch of [{ cap: "0" }, { paidP: "20001" }, { paidI: "200" }, { days: "0" }]) assert.ok(problem({ ...ch, kind: "guarantee", ...patch }, day));
});

test("r92 per-field incKeys, pen-writable blank spaces, border frame, QR, seal, RPAD box and bottom footer", () => {
  const blankDeed = documentHtml({
    kind: "demand", variant: "B", advocateMode: "1",
    incKeys: "borrower,residence,principal,interest,extra",
    showBorder: "1", showQr: "1", showSeal: "1", showRpadBox: "1", showReservation: "1"
  });
  assert.ok(blankDeed.includes("ntFramed"));
  assert.ok(blankDeed.includes('class="ntInlineBlank"'));
  assert.ok(blankDeed.includes('class="ntWriteLines"'));
  assert.ok(blankDeed.includes('class="ntWriteLine"'));
  assert.ok(blankDeed.includes("ntBlankRow"));
  assert.ok(blankDeed.includes('class="ntQrSvg"'));
  assert.ok(blankDeed.includes('class="ntSealBox"'));
  assert.ok(blankDeed.includes('class="ntRpadBox"'));
  assert.ok(blankDeed.includes('class="ntReserveBox"'));
  assert.ok(blankDeed.includes('class="ntFoot"'));
  assert.ok(blankDeed.includes('class="ntBottomStrip"'));

  const excluded = documentHtml({
    kind: "demand", variant: "B", borrower: "Ramesh", reference: "SECRET-REF-999",
    incKeys: "borrower,principal", showBorder: "0"
  });
  assert.ok(!excluded.includes("SECRET-REF-999"));
  assert.ok(!excluded.includes("ntFramed"));
});
