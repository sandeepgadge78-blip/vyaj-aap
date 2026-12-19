import assert from "node:assert/strict";
import { test } from "node:test";

// Deterministic Firestore double. Writes commit together under a transaction lock.
const docs = new Map(), listeners = new Map(), cache = new Map();
let serial = Promise.resolve(), denyPath = "";
class Ref {
  constructor(path) { this.path = path; this.id = path.split("/").at(-1); }
  collection(k) { return new Ref(this.path + "/" + k); }
  doc(k = crypto.randomUUID()) { return new Ref(this.path + "/" + k); }
  async add(value) { const ref = this.doc(); await ref.set(value); return ref; }
  async set(value, options) {
    if (this.path === denyPath) throw new Error("write interrupted");
    docs.set(this.path, structuredClone(options?.merge ? { ...docs.get(this.path), ...value } : value));
    listeners.get(this.path)?.(await this.get());
  }
  async get() {
    const value = structuredClone(docs.get(this.path));
    if (this.path.split("/").length % 2 === 0)
      return { id: this.id, exists: value !== undefined, data: () => value, metadata: {} };
    const children = [...docs.keys()].filter(k => k.startsWith(this.path + "/") && !k.slice(this.path.length + 1).includes("/"));
    return { docs: await Promise.all(children.map(k => new Ref(k).get())) };
  }
  onSnapshot(options, next) { const f = next || options; listeners.set(this.path, f); this.get().then(f); return () => listeners.delete(this.path); }
}
const db = {
  collection: k => new Ref(k),
  runTransaction(fn) {
    const run = serial.then(async () => {
      const writes = [];
      const t = { get: ref => ref.get(), set: (...args) => writes.push(args),
        update: (ref, p) => writes.push([ref, p, { merge: true }]) };
      const result = await fn(t);
      if (writes.some(([r]) => r.path === denyPath)) throw new Error("write interrupted");
      for (const [ref, value, opt] of writes) await ref.set(value, opt);
      return result;
    });
    serial = run.catch(() => {});
    return run;
  }
};
const user = { uid: "A" };
const firestore = Object.assign(() => db, { Timestamp: class {}, FieldValue: { serverTimestamp: () => new Date() } });
globalThis.window = { addEventListener() {}, firebase: { apps: [1], app: () => ({}), auth: () => ({ currentUser: user }), firestore } };
// This suite uses an empty device queue. The Chromium suite exercises real IndexedDB.
function request(result) {
  const req = { result };
  queueMicrotask(() => req.onsuccess?.());
  return req;
}
window.indexedDB = globalThis.indexedDB = {
  open: () => request({ transaction: () => ({ objectStore: () => ({ getAll: () => request([]) }) }) })
};
globalThis.localStorage = { getItem: k => cache.get(k) ?? null, setItem: (k,v) => cache.set(k,v) };
Object.defineProperty(navigator, "onLine", { configurable: true, value: true });
const { setState, getUnifiedMonthReport, getState } = await import("../src/core/store.js");
const { runAllFinancialSelfTests } = await import("../src/guardian/self-tests.js");
const { collectUdhaariReturn } = await import("../src/data/udhaari-repo.js");
const { accountDefaults, addCashbookEntry, pullUserMetaAndCashbook } = await import("../src/data/cashbook-repo.js");
const vault = await import("../src/data/backup-vault.js");
const { getUserPaths } = await import("../src/core/firebase.js");
const paths = getUserPaths("A");
const approve = async () => true;
const borrower = { id: "b", name: "नमुना", principal: 10000, rate: 2, startYm: "2026-06" };

test("existing financial checks", () => assert.equal(runAllFinancialSelfTests().passed, 17));

test("a future loan and repayment stay out of the previous month", () => {
  setState({ borrowers: [borrower], udhaari: [{ givenYm: "2026-05", amount: 100, paidAmount: 80, payments: [{ ym:"2026-06",amount:80 }] }] });
  const r = getUnifiedMonthReport("2026-05");
  assert.equal(r.summary.totalPrincipal, 0);
  assert.equal(r.summary.expectedInterest, 0);
  assert.equal(r.udhaari.totalReturned, 0);
});

test("two returns add up, retry is idempotent and overpayment fails", async () => {
  const u = { id: "u", amount: 100, givenYm: "2026-05", payments: [] };
  const ref = paths.udhaariDoc("u");
  await ref.set(u);
  const pay = (n,id) => collectUdhaariReturn("A", u, n, "2026-06", {txId:id});
  await Promise.all([pay(30,"one"),pay(40,"two")]);
  assert.equal((await pay(30,"one")).status,"duplicate");
  await assert.rejects(pay(50,"three"));
  const live = (await ref.get()).data();
  assert.equal(live.paidAmount,70);
  assert.equal(live.payments.length,2);
  await assert.rejects(collectUdhaariReturn("A",{id:"missing"},1,"2026-06",{_fromOfflineQueue:true}));
});

test("cashbook concurrency and account switch", async () => {
  setState({user, ...accountDefaults("A")});
  await pullUserMetaAndCashbook("A");
  const entry = { date:"2026-06-01", amount:123, type:"in", note:"test" };
  await Promise.all([addCashbookEntry("A",entry),addCashbookEntry("A",entry)]);
  assert.equal((await paths.cashbook.get()).data().entries.length,2);
  setState({ user:{uid:"B"}, ...accountDefaults("B") });
  await pullUserMetaAndCashbook("B");
  assert.deepEqual(getState().cashbook,[]);
  setState({user,...accountDefaults("A")});
});

test("storage quota and unavailable network cannot report a verified backup",async()=>{
  const save=localStorage.setItem;
  Object.defineProperty(navigator,"onLine",{value:false});
  localStorage.setItem=()=>{throw new Error("quota")};
  try { assert.equal((await vault.performLiveBackup("A")).ok,false); }
  finally { localStorage.setItem=save;Object.defineProperty(navigator,"onLine",{value:true}); }
});

test("backup retains attachments and versions, requires confirmation, and retries recover",async()=>{
  const ref=paths.borrowerDoc("b");
  await ref.set({...borrower, versionHistory:[{rate:1}]});
  await paths.borrowerDocs("b").doc("scan").set({docName:"scan",dataUrl:"sample"});
  assert.equal((await vault.performLiveBackup("A")).cloudOk,true);
  const copy=await vault.loadLatestCloudBackup("A");
  assert.equal(copy.documents[0].doc.docName,"scan");
  assert.deepEqual(copy.borrowers[0].versionHistory,[{rate:1}]);
  const input={borrowers:[{...borrower,name:"changed"},{...borrower,id:"b2"}]};
  await assert.rejects(vault.restoreFromPayload("A",input));
  assert.equal((await ref.get()).data().name,borrower.name);
  denyPath=paths.borrowerDoc("b2").path;
  await assert.rejects(vault.restoreFromPayload("A",input,"",approve));
  denyPath="";
  assert.equal((await vault.loadRecovery("A")).borrowers[0].name,borrower.name);
  await vault.restoreFromPayload("A",input,"",approve);
  assert.equal((await ref.get()).data().name,"changed");
  assert.deepEqual((await ref.get()).data().versionHistory,[{rate:1}]);
  assert.equal((await paths.borrowerDoc("b2").get()).exists,true);
});

const { listReceipts, reconcileDay, correctReceipt } = await import("../src/data/receipt-book.js");
const { closeMonth } = await import("../src/data/month-control.js");
const { inspectTrial } = await import("../src/features/ledger-controls.js");
const { getIstCurrentYm, getIstTodayIso } = await import("../src/core/ledger-v16.js");

test("daily reconciliation separates payment methods, unrelated expenses and wallet applications",()=>{
  const date="2026-06-01", data={borrowers:[{id:"b",paymentHistory:[
    {id:"pay",amount:50,mode:"UPI",date},{id:"wallet",amount:100,mode:"Advance Wallet",date}]}],
    udhaari:[],cashbook:[{id:"c",date,amount:40,mode:"UPI",type:"in"},{id:"e",date,amount:15,mode:"Cash",type:"out"}]};
  const day=reconcileDay(data,date);
  assert.equal(day.receipts.length,1);
  assert.equal(day.totals.find(t=>t.mode==="UPI").difference,10);
  assert.equal(day.totals.find(t=>t.mode==="Cash").booked,0);
});

test("receipt correction preserves original, reason, signed change, remaining balance and rejects stale edits",async()=>{
  const ref=paths.udhaariDoc("receipt");
  const data={id:"receipt",name:"नमुना",givenYm:"2026-06",amount:100,paidAmount:60,
    payments:[{id:"r",date:getIstTodayIso(),ym:getIstCurrentYm(),amount:60,mode:"Bank"}]};
  await ref.set(data);
  const [r]=listReceipts({borrowers:[],udhaari:[data]});
  await assert.rejects(correctReceipt("A",r,45,""));
  const c=await correctReceipt("A",r,45,"नोंदीतील चूक");
  assert.equal(c.delta,-15);
  assert.equal(c.balanceAfter,55);
  const live=(await ref.get()).data();
  assert.equal(live.payments[0].amount,60);
  assert.equal(live.receiptCorrections[0].reason,"नोंदीतील चूक");
  assert.equal(live.paidAmount,45);
  await assert.rejects(correctReceipt("A",r,35,"जुनी प्रत"));
  const day=reconcileDay({borrowers:[],udhaari:[live],cashbook:[]},getIstTodayIso());
  assert.equal(day.totals.find(t=>t.mode==="Bank").collected,45);
});

test("closed statement is stable, stops posting and can be read again",async()=>{
  const saved=await closeMonth("A","2026-06");
  assert.equal(saved.closed,true);
  await assert.rejects(collectUdhaariReturn("A",{id:"u"},1,"2026-06",{txId:"closed"}),/बंद/);
  await assert.rejects(addCashbookEntry("A",{date:"2026-06-01",type:"in",amount:10,note:"late"}),/बंद/);
  assert.deepEqual(await closeMonth("A","2026-06"),saved);
});

test("trial reconstructs an encrypted ledger without writes to Firestore, storage or live store",async()=>{
  const payload={borrowers:[borrower],udhaari:[],cashbook:[],documents:[]};
  const before=structuredClone([...docs]), localBefore=[...cache], state=getState();
  const encrypted=await vault.encryptBackupPayload(payload,"demo-pass");
  const parsed=await vault.decryptBackupPayload(encrypted.jsonString,"demo-pass");
  const trial=inspectTrial(parsed,"2026-06");
  assert.equal(trial.accounts.length,1);
  assert.equal(trial.stats[0],1);
  assert.deepEqual([...docs],before);
  assert.deepEqual([...cache],localBefore);
  assert.equal(getState(),state);
});
test("foreclosure late fee uses selected date and gold limits compare exact amounts", async () => {
  const {computeProRataForeclosurePaise} = await import("../src/core/ledger-v16.js");
  const {evaluateGoldCollateral} = await import("../src/core/loan-products.js");
  const b = {principal:10000, rate:2, interestDay:5, lateFeePerDay:10, startYm:"2026-12", loanDate:"2026-12-01"};
  assert.equal(computeProRataForeclosurePaise(b,"2026-12-06").lateFeePaise,1000n);
  assert.equal(computeProRataForeclosurePaise(b,"2026-12-10").lateFeePaise,5000n);
  const gold = {grossWeightGrams:10, purity:"24K", ratePerGram24K:10000, loanPrincipal:75000};
  assert.throws(()=>evaluateGoldCollateral({...gold,stoneWeightGrams:10}));
  assert.equal(evaluateGoldCollateral(gold).isLtvBreached,false);
  assert.equal(evaluateGoldCollateral({...gold,loanPrincipal:75000.01}).isLtvBreached,true);
});

test("missing reads stop backup and closing, shard-only deletion reaches the correct month", async () => {
  const image = await import("../src/data/account-image.js");
  const cash = await import("../src/data/cashbook-repo.js");
  const ym = "2025-11";
  const shard = paths.root.collection("cashbookChunks").doc(ym);
  await shard.set({ym,entries:[{id:"shard1",ym,date:ym+"-01",amount:500}]});
  const original = Ref.prototype.get;
  Ref.prototype.get = async function (...args) {
    if (this.path === shard.path || this.path.endsWith("/kycProfiles")) throw new Error("read failed");
    return original.apply(this,args);
  };
  try {
    await assert.rejects(image.readAccountImage("A"),/read failed/);
    await assert.rejects(closeMonth("A",ym),/read failed/);
    assert.equal((await paths.monthlyArchives.doc(ym).get()).exists,false);
  } finally {
    Ref.prototype.get = original;
  }
  await cash.writeCashbook("A",{removeId:"shard1",removeYm:ym});
  assert.deepEqual((await shard.get()).data().entries,[]);
  await assert.rejects(image.wipeAccountCloudData("A"));
  assert.equal((await shard.get()).exists,true);
});

test("monthly cashbook preserves overflow across retry, backup and deletion", async () => {
  const cash = await import("../src/data/cashbook-repo.js");
  const ym = "2025-09", shard = paths.root.collection("cashbookChunks").doc(ym);
  const original = (await paths.cashbook.get()).data() || {entries:[]};
  const rows = Array.from({length:1500}, (_,i)=>({id:"old"+i}));
  await paths.cashbook.set({entries:rows});
  try {
    const entry={id:"overflow",date:ym+"-01",ym,type:"in",amount:500,receiptKey:"test/entry/1"};
    await cash.writeCashbook("A",{entry});
    await cash.writeCashbook("A",{entry:{...entry,id:"retry"}});
    assert.deepEqual((await paths.cashbook.get()).data().entries,rows);
    assert.deepEqual((await shard.get()).data().entries,[entry]);
    assert.equal(vault.countCashbookEntries({cashbook:rows,cashbookChunks:[{entries:[entry,rows[0]]}]}),1501);
    await cash.writeCashbook("A",{removeId:entry.id,removeYm:ym});
    assert.deepEqual((await shard.get()).data().entries,[]);
  } finally {
    await paths.cashbook.set(original);
  }
});

test("backup inventory keeps latest, recovery, referenced and month-end generations",async()=>{
  const {reviewBackups}=await import("../scripts/backup-retention.mjs");
  const seals=Array.from({length:9},(_,i)=>{
    const id="copy_"+crypto.randomUUID()+"_";
    return {id,manifest:{chunkPrefix:id,sha256:"a".repeat(64),chunkCount:2},recovery:i===5,createdAtMs:Date.UTC(2025,0,20-i)};
  });
  const now=Date.UTC(2026,0,1);
  const result=reviewBackups(seals[6].manifest,[seals[7].manifest],seals,now);
  assert.deepEqual(result,{readOnly:true,sealed:9,keep:6,review:3,reviewChunks:6});
  assert.throws(()=>reviewBackups({},[],seals,now));
  assert.throws(()=>reviewBackups(seals[0].manifest,[{}],seals,now));
});

test("monthly restore preserves newer cash, counts new rows once and stops on conflicts",async()=>{
  const ym="2025-08", ref=paths.root.collection("cashbookChunks").doc(ym);
  const recent={id:"recent",ym,date:ym+"-12",amount:12,type:"in",mode:"Cash"};
  const older={...recent,id:"older",date:ym+"-01",amount:10};
  const backup={cashbookChunks:[{id:ym,ym,entries:[older]}]};
  await ref.set({ym,entries:[recent]});
  assert.equal((await vault.restoreFromPayload("A",backup,"",approve)).restoredCashbook,1);
  assert.deepEqual((await ref.get()).data().entries,[recent,older]);
  assert.equal((await vault.restoreFromPayload("A",backup,"",approve)).restoredCashbook,0);
  await assert.rejects(vault.restoreFromPayload("A",{cashbookChunks:[{id:ym,ym,entries:[{...older,amount:50}]}]},"",approve),/कॅशबुक नोंद बदलली/);
  assert.deepEqual((await ref.get()).data().entries,[recent,older]);
});
