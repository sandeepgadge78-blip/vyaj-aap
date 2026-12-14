import assert from "node:assert/strict";
import {test} from "node:test";
import {toPaise,rateToScaled,calcInterestPaise,calculateEmiBigInt} from "../src/core/ledger-v16.js";

test("one decimal rounding step for money and rates",()=>{
  for (const [input,want] of [["4.999e-3",0n],["5e-3",1n],["-5e-3",-1n],[1e21,10n**23n],["-1.995",-200n],
    ["₹ 1,234.565",123457n],["1e-1000",0n]]) assert.equal(toPaise(input),want);
  assert.equal(rateToScaled("-5.0e-5"),-1n);
  assert.equal(rateToScaled("4.99999e-5"),0n);
});

test("zero accrual periods and Actual/365",()=>{
  const principalPaise=100000n;
  assert.equal(calcInterestPaise({principalPaise,rate:2,months:0}),0n);
  assert.equal(calcInterestPaise({principalPaise,rate:2,months:1}),2000n);
  assert.equal(calcInterestPaise({principalPaise,rate:12,ratePeriod:"yearly",days:365}),12000n);
  assert.equal(calcInterestPaise({principalPaise,rate:12,ratePeriod:"yearly",days:0}),0n);
});

test("every EMI conserves principal and interest down to one paisa",()=>{
  for(const principal of ["0.01","1","17.23","99999.99"])
    for(const monthlyRate of ["0","0.0001","1.25","5"])
      for(const months of [1,2,12,120,360])
        for(const type of ["flat","reducing"]) {
          const r=calculateEmiBigInt({principal,monthlyRate,months,type});
          assert.ok(r.valid);
          let balance=toPaise(principal),cash=0n,interest=0n;
          for(const row of r.schedule) {
            assert.ok(row.interestPaise>=0n && row.principalPaise>=0n);
            assert.equal(row.emiPaise,row.principalPaise+row.interestPaise);
            balance-=row.principalPaise;
            assert.equal(row.balancePaise,balance);
            assert.ok(balance>=0n);
            cash+=row.emiPaise;
            interest+=row.interestPaise;
          }
          assert.equal(balance,0n);
          assert.equal(interest,r.totalInterestPaise);
          assert.equal(cash,r.totalPayablePaise);
          assert.equal(r.lastEmiPaise,r.schedule.at(-1).emiPaise);
        }
});

test("unsupported tenors are rejected before exponentiation",()=>{
  for(const months of [0,-1,Infinity,1.5,361])
    assert.equal(calculateEmiBigInt({principal:5,monthlyRate:2,months}).valid,false);
});

test("Vachan print draft isolates arrears, exact paise, reset and Marathi wording", async () => {
  const { createPrintDraft, totals, amountWords, englishAmount } = await import("../src/features/vachan-print.js");
  const b = { principal: 65000, startYm: "2026-10", rate: 10, partialPayments: { "2026-11": 0.01 } };
  const original = structuredClone(b);
  const load = () => createPrintDraft(b, "2027-01-14");
  const d = load();
  assert.deepEqual(d.rows.map(r => r.amount), ["6500", "6499.99", "6500"]);
  assert.equal(totals(d).total, 8449999n);
  d.table = false;
  d.principal = "65000.01";
  assert.equal(totals(d).total, 8450000n);
  assert.equal(amountWords(8450000n), "चौऱ्याऐंशी हजार पाचशे रुपये फक्त");
  assert.equal(englishAmount(8450000n), "Rupees Eighty-Four Thousand Five Hundred Only");
  assert.equal(englishAmount(123456789n), "Rupees Twelve Lakh Thirty-Four Thousand Five Hundred Sixty-Seven and Eighty-Nine Paise Only");
  assert.equal(d.receipt, false);
  assert.equal(amountWords(101n), "एक रुपया आणि एक पैसा फक्त");
  d.rows.pop();
  d.rows.push({ label: "विशेष", amount: "0.01" });
  assert.equal(totals(d).total, 7800001n);
  d.rows.push({ ...d.rows[0] });
  assert.equal(totals(d), null);
  d.rows.pop();
  for (const invalid of ["-1", "0.001", "1e3", ""]) {
    d.principal = invalid;
    assert.equal(totals(d), null);
  }
  assert.deepEqual(b, original);
  assert.equal(totals(load()).total, 8449999n);
});
test("Vachan 2-page court-ready HTML renders NI Act, Money-Lending Act, clean Revenue Stamp boxes and escapes XSS", async () => {
  const { createPrintDraft, renderVachanHtml } = await import("../src/features/vachan-print.js");
  const b = { name: "Harshad <script>alert(1)</script>", mobile: "9920151794", principal: 65000, startYm: "2026-10", rate: 10 };
  const d = createPrintDraft(b, "2027-01-14");
  d.chequeNo = "123456";
  d.chequeBank = "SBI <img src=x>";
  d.utrRef = "UTR&999";
  d.licenceNo = "ML/2026/01";

  const htmlBoth = renderVachanHtml(b, "Shiv Narayan", d);
  assert.match(htmlBoth, /vc-sheet-1/);
  assert.match(htmlBoth, /vc-sheet-2/);
  assert.match(htmlBoth, /Page 1 of 2/);
  assert.match(htmlBoth, /Page 2 of 2/);
  assert.match(htmlBoth, /कलम २०/);
  assert.match(htmlBoth, /कलम १३८/);
  assert.match(htmlBoth, /महाराष्ट्र सावकारी \(नियमन\) अधिनियम, २०१४/);
  assert.match(htmlBoth, /Order XXXVII/);
  assert.doesNotMatch(htmlBoth, /<script>|<img /i);
  assert.equal((htmlBoth.match(/<div class="vc-rev-lbl">Revenue Stamp<\/div><div class="vc-rev-box"><\/div>/g) || []).length, 2);

  d.page2Stamp = false;
  const htmlOneStamp = renderVachanHtml(b, "Shiv Narayan", d);
  assert.equal((htmlOneStamp.match(/<div class="vc-rev-lbl">Revenue Stamp<\/div><div class="vc-rev-box"><\/div>/g) || []).length, 1);
});

test("TallyPrime XML handles missing credit safely without NaN and escapes apostrophes", async () => {
  const { buildTallyPrimeXml } = await import("../src/core/accounting-engine.js");
  const xml = buildTallyPrimeXml([{
    date: "2026-12-14",
    narration: "O'Brien & Sons",
    lines: [
      { accountName: "O'Brien & Co", debit: 1500.5 },
      { accountName: "Cash", debit: 0, credit: 1500.5 },
      { accountName: "ZeroLine", debit: 0 }
    ]
  }], "Vyaj's Ledger");
  assert.doesNotMatch(xml, /NaN/);
  assert.match(xml, /<AMOUNT>-1500\.50<\/AMOUNT>/);
  assert.match(xml, /<AMOUNT>1500\.50<\/AMOUNT>/);
  assert.match(xml, /<AMOUNT>0\.00<\/AMOUNT>/);
  assert.match(xml, /O&apos;Brien &amp; Co/);
  assert.match(xml, /Vyaj&apos;s Ledger/);
});
