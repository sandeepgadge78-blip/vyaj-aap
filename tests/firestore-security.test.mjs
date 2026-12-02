import { test, before, after, beforeEach } from 'node:test';
import { readFileSync } from 'node:fs';
import { initializeTestEnvironment, assertSucceeds, assertFails } from '@firebase/rules-unit-testing';
import { doc, getDoc, setDoc, updateDoc, deleteDoc, serverTimestamp } from 'firebase/firestore';

const projectId = 'demo-vyaj-security';
if (!['127.0.0.1:8080','localhost:8080'].includes(process.env.FIRESTORE_EMULATOR_HOST))
  throw new Error('Refusing to run without local Firestore emulator');
let env, own, other, guest;
const root = 'users/owner/';
const b = root+'borrowers/b', u = root+'udhaari/u', a = root+'auditLogs/a';
const m = root+'monthlyArchives/2026-01', c = root+'cloudBackups/copy_test';
const latest = root+'proBackups/latest';
const prefix = 'copy_12345678-1234-4234-8234-123456789abc_';
const manifest = {isChunked:true,chunkPrefix:prefix,chunkCount:1,sha256:'a'.repeat(64)};
before(async()=>{
  env = await initializeTestEnvironment({projectId,firestore:{host:'127.0.0.1',port:8080,rules:readFileSync(new URL('../firestore.rules',import.meta.url),'utf8')}});
  own=env.authenticatedContext('owner').firestore();
  other=env.authenticatedContext('other').firestore();
  guest=env.unauthenticatedContext().firestore();
});
after(async()=>{if(env) await env.cleanup();});
beforeEach(async()=>{
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async ctx=>{
    const db=ctx.firestore();
    for(const [p,data] of [[b,{name:'sample',principal:10000,rate:2,partialPayments:{'2026-01':100},paymentHistory:[]}],[u,{amount:1000,paidAmount:200}],[a,{action:'TEST',ts:'2026-01-01'}],[m,{closed:true}],[c,{data:'sample'}],[root+'cloudBackups/'+prefix+'0',{index:0,total:1,data:'sample'}],[latest,manifest]])
      await setDoc(doc(db,p),data);
  });
});
const denied = (name,fn)=>test(name,async()=>{await assertFails(fn());});
const allowed = (name,fn)=>test(name,async()=>{await assertSucceeds(fn());});
denied('guest read',()=>getDoc(doc(guest,b)));
denied('guest write',()=>setDoc(doc(guest,b),{principal:1}));
allowed('owner read',()=>getDoc(doc(own,b)));
denied('cross-account read',()=>getDoc(doc(other,b)));
denied('cross-account write',()=>updateDoc(doc(other,b),{principal:1}));
allowed('valid borrower',()=>setDoc(doc(own,root+'borrowers/new'),{name:'sample',principal:1,rate:2}));
denied('negative borrower create',()=>setDoc(doc(own,root+'borrowers/new'),{name:'sample',principal:-1}));
denied('negative principal',()=>updateDoc(doc(own,b),{principal:-1}));
denied('negative rate',()=>updateDoc(doc(own,b),{rate:-1}));
allowed('valid repayment',()=>updateDoc(doc(own,u),{paidAmount:500}));
denied('overpayment',()=>updateDoc(doc(own,u),{paidAmount:1500}));
denied('negative repayment',()=>updateDoc(doc(own,u),{paidAmount:-1}));
allowed('legacy audit creation',()=>setDoc(doc(own,root+'auditLogs/new'),{action:'TEST',ts:'2026-12-02'}));
allowed('ISO audit creation',()=>setDoc(doc(own,root+'auditLogs/new'),{action:'TEST',ts:'2026-12-02T10:00:00.000Z',recordedAt:serverTimestamp()}));
denied('audit update',()=>updateDoc(doc(own,a),{action:'change'}));
denied('audit delete',()=>deleteDoc(doc(own,a)));
denied('closed archive update',()=>updateDoc(doc(own,m),{closed:false}));
denied('closed archive delete',()=>deleteDoc(doc(own,m)));
denied('backup chunk update',()=>updateDoc(doc(own,c),{data:'change'}));
denied('backup chunk delete',()=>deleteDoc(doc(own,c)));
allowed('backup chunk create',()=>setDoc(doc(own,root+'cloudBackups/copy_new'),{data:'new'}));
denied('direct borrower delete',()=>deleteDoc(doc(own,b)));
test('recycle bin delete',async()=>{await assertSucceeds(updateDoc(doc(own,b),{isDeleted:true}));await assertSucceeds(deleteDoc(doc(own,b)));});
denied('direct udhaari deletion',()=>deleteDoc(doc(own,u)));
allowed('udhaari soft delete',()=>updateDoc(doc(own,u),{isDeleted:true}));
denied('backup manifest count tampering',()=>updateDoc(doc(own,latest),{chunkCount:999}));
allowed('valid backup manifest pointer',()=>setDoc(doc(own,latest),manifest));
denied('backup manifest deletion',()=>deleteDoc(doc(own,latest)));
denied('invalid audit timestamp',()=>setDoc(doc(own,root+'auditLogs/invalid'),{action:'TEST',ts:'invalid-date'}));
// These remain mandatory security gates, expected to expose unresolved architecture gaps.
// Do not skip or invert expectations to obtain a passing CI.
denied('closed month ledger tampering',()=>updateDoc(doc(own,b),{'partialPayments.2026-01':999}));
denied('duplicate payment IDs',()=>updateDoc(doc(own,b),{paymentHistory:[{id:'dup',amount:100,ym:'2026-02'},{id:'dup',amount:100,ym:'2026-02'}]}));
