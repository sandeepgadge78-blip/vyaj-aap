import test from "node:test";
import assert from "node:assert/strict";
import {titles,documentHtml,problem,claim,plusDays} from "../src/features/notice-law.js";
const day="2026-12-27";
const sample={
  number:"N123",date:day,place:"मुंबई",mode:"टपाल",sender:"धनको",address:"मुंबई",signer:"मालक",borrower:"<img onerror=alert(1)>",residence:"कुर्ला",reference:"L1",loan:"2026-01-01",original:"25000",due:"2026-10-01",rate:"12",start:"2026-09-01",end:"2026-09-30",principal:"20000",interest:"125.45",paidI:"25.10",paidP:"10.09",days:"15",payment:"बँक",
  surety:"जामीनदार",suretyAddress:"दादर",guaranteeDate:"2026-01-01",proof:"G1",coverage:"मर्यादित",cap:"5000.20",priorDate:"2026-11-01",prior:"P",service:"नोंद",noteDate:"2026-01-01",notePlace:"मुंबई",face:"25000",terms:"तीन हप्ते",settled:"2026-09-01",installment:"२",drawer:"धनादेशकर्ता",drawerAddress:"दादर",chequeNo:"001234",bank:"बँक",chequeDate:"2026-11-01",presented:"2026-11-26",returned:"2026-11-27",reason:"Funds insufficient",informed:"2026-11-27"
};
for(const kind of Object.keys(titles))for(const variant of ["A","B"])test("notice "+kind+" "+variant,()=>{
  const d={...sample,kind,variant};
  assert.equal(problem(d,day),"");
  const html=documentHtml(d);
  assert.ok(!html.includes("<img onerror"));
  assert.equal(html.match(/<section>/g).length,variant==="A"?1:2);
  assert.equal(claim(d),({guarantee:500020n,cheque:2500000n,interest:10035n})[kind]??2009026n);
  assert.ok(problem({...d,borrower:" "},day));
});
test("strict demand and statutory limits",()=>{
  const ch={...sample,kind:"cheque",variant:"B"};
  for(const patch of [{informed:"2026-11-26",returned:"2026-11-26"},{chequeDate:"2026-08-26"},{face:"0"},{face:"1.234"},{date:"2026-12-26"},{presented:"2026-11-31"}])assert.ok(problem({...ch,...patch},day));
  assert.equal(plusDays("2026-12-25",15),"2027-01-09");
  for(const patch of [{cap:"0"},{proof:""},{paidP:"20001"},{paidI:"200"},{days:"0"},{due:"2027-01-01"}])assert.ok(problem({...ch,kind:"guarantee",...patch},day));
});
