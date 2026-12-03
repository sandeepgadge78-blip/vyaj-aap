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
