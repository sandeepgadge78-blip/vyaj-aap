import { test, before, after, beforeEach } from 'node:test';
import { readFileSync } from 'node:fs';
import { initializeTestEnvironment, assertSucceeds, assertFails } from '@firebase/rules-unit-testing';
import { doc, getDoc, setDoc, updateDoc, deleteDoc, serverTimestamp, writeBatch, arrayUnion } from 'firebase/firestore';

const projectId = 'demo-vyaj-security';
if (!['127.0.0.1:8788','localhost:8788'].includes(process.env.FIRESTORE_EMULATOR_HOST))
  throw new Error('Refusing to run without local Firestore emulator');
let env, own, other, guest;
const root = 'users/owner/';
const b = root+'borrowers/b', u = root+'udhaari/u', a = root+'auditLogs/a';
const m = root+'monthlyArchives/2026-01', c = root+'cloudBackups/copy_test';
const latest = root+'proBackups/latest';
const prefix = 'copy_12345678-1234-4234-8234-123456789abc_';
const manifest = {isChunked:true,chunkPrefix:prefix,chunkCount:1,sha256:'a'.repeat(64)};
before(async()=>{
  env = await initializeTestEnvironment({projectId,firestore:{host:'127.0.0.1',port:8788,rules:readFileSync(new URL('../firestore.rules',import.meta.url),'utf8')}});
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

// Extended regression & adversarial security checks (preserving all 31 original tests above)
denied('closed month paidMonths tampering even with touchedYms',()=>updateDoc(doc(own,b),{'paidMonths.2026-01':{amount:100},touchedYms:['2026-01']}));
denied('closed month ledger tampering with spoofed touchedYms',()=>updateDoc(doc(own,b),{'partialPayments.2026-01':999,touchedYms:['2026-02']}));
denied('closed month v16InterestLocks tampering',()=>updateDoc(doc(own,b),{'v16InterestLocks.2026-01':{interest:50},touchedYms:['2026-01']}));
denied('invalid calendar audit timestamp (Feb 30)',()=>setDoc(doc(own,root+'auditLogs/badcal1'),{action:'TEST',ts:'2026-02-30'}));
denied('invalid non-leap audit timestamp (2025-02-29)',()=>setDoc(doc(own,root+'auditLogs/badcal2'),{action:'TEST',ts:'2025-02-29'}));
allowed('valid leap audit timestamp (2024-02-29)',()=>setDoc(doc(own,root+'auditLogs/goodcal'),{action:'TEST',ts:'2024-02-29'}));
denied('spoofed server audit timestamp',()=>setDoc(doc(own,root+'auditLogs/spoof'),{action:'TEST',ts:'2026-12-02',recordedAt:new Date('2020-01-01T00:00:00.000Z')}));
denied('backup manifest pointing to missing multi-chunk',()=>setDoc(doc(own,latest),{...manifest,chunkCount:2}));
denied('backup manifest invalid sha256 digest format',()=>setDoc(doc(own,latest),{...manifest,sha256:'not-hex'}));

test('valid 2-chunk manifest succeeds when all chunks match',async()=>{
  const p2='copy_aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa_';
  await setDoc(doc(own,root+'cloudBackups/'+p2+'0'),{index:0,total:2,data:'part0'});
  await setDoc(doc(own,root+'cloudBackups/'+p2+'1'),{index:1,total:2,data:'part1'});
  await assertSucceeds(setDoc(doc(own,latest),{isChunked:true,chunkPrefix:p2,chunkCount:2,sha256:'b'.repeat(64)}));
});

test('atomic borrower payment batch succeeds once and blocks sequential replay',async()=>{
  const batch1=writeBatch(own);
  batch1.update(doc(own,b),{
    'partialPayments.2026-02':100,
    paymentHistory:arrayUnion({id:'tx_1',txId:'tx_1',ym:'2026-02',amount:100}),
    'paymentIds.tx_1':true,
    touchedYms:['2026-02']
  });
  batch1.set(doc(own,b+'/payments/tx_1'),{id:'tx_1',ym:'2026-02',amount:100});
  await assertSucceeds(batch1.commit());

  const batchReplay=writeBatch(own);
  batchReplay.update(doc(own,b),{
    'partialPayments.2026-02':200,
    paymentHistory:arrayUnion({id:'tx_1',txId:'tx_1',ym:'2026-02',amount:100}),
    'paymentIds.tx_1':true,
    touchedYms:['2026-02']
  });
  await assertFails(batchReplay.commit());
});

test('multi-month extra-payment allocation across 4 open months stays under Rules limits and allows legacy paymentHistory backfill',async()=>{
  await env.withSecurityRulesDisabled(async ctx=>{
    await setDoc(doc(ctx.firestore(),root+'borrowers/b_legacy'),{
      name:'legacy',principal:5000,rate:2,paymentHistory:[{id:'old_1',amount:100,ym:'2026-02'}]
    });
  });
  const batch4=writeBatch(own);
  batch4.update(doc(own,b),{
    'paidMonths.2026-02':{amount:200},
    'paidMonths.2026-03':{amount:200},
    'paidMonths.2026-04':{amount:200},
    'partialPayments.2026-05':100,
    'extraOut.2026-05':[{toYm:'2026-02',amount:200}],
    'extraIn.2026-02':[{fromYm:'2026-05',amount:200}],
    'customCashPaid.2026-06':50,
    paymentHistory:arrayUnion({id:'tx_multi',txId:'tx_multi',ym:'2026-06',amount:750}),
    'paymentIds.tx_multi':true,
    touchedYms:['2026-02','2026-03','2026-04','2026-05','2026-06']
  });
  batch4.set(doc(own,b+'/payments/tx_multi'),{id:'tx_multi',ym:'2026-06',amount:750});
  await assertSucceeds(batch4.commit());

  const batchLeg=writeBatch(own);
  batchLeg.update(doc(own,root+'borrowers/b_legacy'),{
    'paidMonths.2026-03':{amount:100},
    paymentHistory:arrayUnion({id:'leg_new',txId:'leg_new',ym:'2026-03',amount:100}),
    'paymentIds.leg_new':true,
    touchedYms:['2026-03']
  });
  batchLeg.set(doc(own,root+'borrowers/b_legacy/payments/leg_new'),{id:'leg_new',ym:'2026-03',amount:100});
  await assertSucceeds(batchLeg.commit());
});

test('udhaari atomic repayment allows unique ID and denies duplicate ID or closed-month soft-delete',async()=>{
  await setDoc(doc(own,root+'udhaari/u_open'),{amount:500,paidAmount:0,givenYm:'2026-02',payments:[]});
  await assertSucceeds(updateDoc(doc(own,root+'udhaari/u_open'),{
    paidAmount:100,
    'paymentIds.u_p1':true,
    payments:[{id:'u_p1',amount:100,ym:'2026-02'}]
  }));
  await assertFails(updateDoc(doc(own,root+'udhaari/u_open'),{
    paidAmount:200,
    'paymentIds.u_p1':true,
    payments:[{id:'u_p1',amount:100,ym:'2026-02'},{id:'u_p1',amount:100,ym:'2026-02'}]
  }));
  await setDoc(doc(own,root+'udhaari/u_closed_seed'),{amount:500,paidAmount:0,payments:[]});
  await env.withSecurityRulesDisabled(async ctx=>{
    await setDoc(doc(ctx.firestore(),root+'udhaari/u_closed'),{amount:500,paidAmount:0,givenYm:'2026-01',payments:[]});
  });
  await assertFails(updateDoc(doc(own,root+'udhaari/u_closed'),{isDeleted:true}));
});

test('udhaari repeat top-up, metadata edit and closed-month loan conversion work under live Firestore Rules',async()=>{
  // Top-up on previously closed/paid udhaari resets returnedYm='' and keeps balance valid
  await env.withSecurityRulesDisabled(async ctx=>{
    const db = ctx.firestore();
    await setDoc(doc(db,root+'udhaari/u_closed_paid'),{
      name:'जुना उधारदार',
      amount:500,
      originalAmount:500,
      paidAmount:500,
      givenYm:'2026-01',
      status:'paid',
      returnedYm:'2026-01',
      additions:[],
      additionIds:{},
      payments:[{id:'old_p1',amount:500,ym:'2026-01'}],
      paymentIds:{old_p1:true},
      isDeleted:false
    });
    await setDoc(doc(db,root+'udhaari/u_closed_conv'),{
      name:'उधारी वर्ग ग्राहक',
      amount:600,
      paidAmount:200,
      givenYm:'2026-01',
      payments:[],
      isDeleted:false
    });
  });

  await assertSucceeds(updateDoc(doc(own,root+'udhaari/u_closed_paid'),{
    amount:1500,
    status:'partial',
    returnedDate:'',
    returnedYm:'',
    additions:[{id:'top_1',amount:1000,date:'2026-02-05',ym:'2026-02',mode:'Cash'}],
    'additionIds.top_1':true,
    touchedYms:['2026-02']
  }));

  // Reject invalid total below paidAmount
  await assertFails(updateDoc(doc(own,root+'udhaari/u_closed_paid'),{
    amount:400
  }));

  // Metadata edit allowed cleanly
  await assertSucceeds(updateDoc(doc(own,root+'udhaari/u_closed_paid'),{
    name:'जुना उधारदार पाटील',
    note:'सुधारित',
    promiseDate:'2026-03-01'
  }));

  // Atomic conversion from closed-month Udhaari into open-month Borrower passes live Rules
  const convBatch=writeBatch(own);
  convBatch.set(doc(own,root+'borrowers/b_from_ud_1'),{
    name:'उधारी वर्ग ग्राहक',
    principal:400,
    originalPrincipal:400,
    rate:2,
    startYm:'2026-02',
    paymentHistory:[],
    convertedFromUdhaariId:'u_closed_conv'
  });
  convBatch.update(doc(own,root+'udhaari/u_closed_conv'),{
    status:'converted',
    convertedToBorrowerId:'b_from_ud_1',
    convertedYm:'2026-02',
    convertedAt:'2026-02-10',
    convertedAmount:400,
    touchedYms:['2026-02']
  });
  await assertSucceeds(convBatch.commit());

  // Conversion into closed month 2026-01 must fail
  const closedConv=writeBatch(own);
  closedConv.set(doc(own,root+'borrowers/b_from_ud_bad'),{
    name:'उधारी वर्ग ग्राहक',
    principal:400,
    rate:2,
    startYm:'2026-01',
    paymentHistory:[]
  });
  await assertFails(closedConv.commit());
});

// Phase 5 extended rule verification: multi-tx same month, migration backfill guard,
// ledger/basic tampering, reversal protections, /payments cleanup, udhaari givenYm, archives & cashbook
test('2nd legitimate payment in the same month succeeds atomically while raw ledger tampering without tx log fails',async()=>{
  const batch1=writeBatch(own);
  batch1.update(doc(own,b),{
    'partialPayments.2026-02':100,
    paymentHistory:arrayUnion({id:'tx_m1',txId:'tx_m1',ym:'2026-02',amount:100}),
    'paymentIds.tx_m1':true,
    touchedYms:['2026-02']
  });
  batch1.set(doc(own,b+'/payments/tx_m1'),{id:'tx_m1',ym:'2026-02',amount:100});
  await assertSucceeds(batch1.commit());

  const batch2=writeBatch(own);
  batch2.update(doc(own,b),{
    'partialPayments.2026-02':150,
    paymentHistory:arrayUnion({id:'tx_m2',txId:'tx_m2',ym:'2026-02',amount:150}),
    'paymentIds.tx_m2':true,
    touchedYms:['2026-02']
  });
  batch2.set(doc(own,b+'/payments/tx_m2'),{id:'tx_m2',ym:'2026-02',amount:150});
  await assertSucceeds(batch2.commit());

  // Direct ledger map update without recording paymentHistory/receiptCorrections/v18Compound/processedTxIds must fail
  await assertFails(updateDoc(doc(own,b),{
    'partialPayments.2026-02':999,
    touchedYms:['2026-02']
  }));
});

test('borrowerMigrationUpdate allows missing backfill only and denies overwriting existing ledger maps',async()=>{
  await assertSucceeds(updateDoc(doc(own,b),{
    schemaVersion:2,
    paidMonths:{},
    customPastDues:{},
    migratedAt:'2026-02-01T00:00:00.000Z'
  }));
  await assertFails(updateDoc(doc(own,b),{
    schemaVersion:2,
    partialPayments:{},
    migratedAt:'2026-02-01T00:00:00.000Z'
  }));
});

test('borrowerBasicUpdate denies invalid accountStatus, negative wallet, and closed startYm shifts',async()=>{
  await assertFails(updateDoc(doc(own,b),{accountStatus:'hacked'}));
  await assertFails(updateDoc(doc(own,b),{v16AdvanceWallet:{balance:-10,balancePaise:'-1000'}}));
  await assertFails(updateDoc(doc(own,b),{startYm:'2026-01',touchedYms:['2026-01']}));
});

test('PAYMENT_REVERSAL allows valid open-month reversal but denies erasing history or mutating closed-month history',async()=>{
  const bRev=root+'borrowers/b_rev';
  await env.withSecurityRulesDisabled(async ctx=>{
    await setDoc(doc(ctx.firestore(),bRev),{
      name:'रिव्हर्सल टेस्ट',
      principal:10000,
      rate:2,
      startYm:'2026-01',
      paidMonths:{'2026-01':{amount:200},'2026-02':{amount:200}},
      paymentHistory:[
        {id:'p_jan',txId:'p_jan',ym:'2026-01',amount:200},
        {id:'p_feb',txId:'p_feb',ym:'2026-02',amount:200}
      ],
      paymentIds:{p_jan:true,p_feb:true},
      processedTxIds:['p_jan','p_feb']
    });
  });

  // Erasing paymentHistory length must fail
  await assertFails(updateDoc(doc(own,bRev),{
    paymentHistory:[{id:'p_jan',txId:'p_jan',ym:'2026-01',amount:200}],
    touchedYms:['2026-02']
  }));

  // Mutating closed month 2026-01 reversal must fail
  await assertFails(updateDoc(doc(own,bRev),{
    'paidMonths.2026-01':null,
    paymentHistory:[
      {id:'p_jan',txId:'p_jan',ym:'2026-01',amount:0,isReversed:true},
      {id:'p_feb',txId:'p_feb',ym:'2026-02',amount:200},
      {id:'rev_jan',ym:'2026-01',type:'PAYMENT_REVERSAL',mode:'Reversal',amount:0,reversedAmount:200}
    ],
    'paymentIds.rev_jan':true,
    processedTxIds:['p_jan','p_feb','rev_jan'],
    touchedYms:['2026-01']
  }));

  // Valid reversal of open month 2026-02 succeeds with atomic /payments subdoc
  const revBatch=writeBatch(own);
  revBatch.update(doc(own,bRev),{
    'paidMonths.2026-02':{amount:0},
    paymentHistory:[
      {id:'p_jan',txId:'p_jan',ym:'2026-01',amount:200},
      {id:'p_feb',txId:'p_feb',ym:'2026-02',amount:0,isReversed:true},
      {id:'rev_feb',ym:'2026-02',type:'PAYMENT_REVERSAL',mode:'Reversal',amount:0,reversedAmount:200}
    ],
    'paymentIds.rev_feb':true,
    processedTxIds:['p_jan','p_feb','rev_feb'],
    touchedYms:['2026-02']
  });
  revBatch.set(doc(own,bRev+'/payments/rev_feb'),{id:'rev_feb',ym:'2026-02',amount:0,type:'PAYMENT_REVERSAL'});
  await assertSucceeds(revBatch.commit());
});

test('/payments subdoc deletion is denied while borrower is active and allowed after soft delete',async()=>{
  const batch1=writeBatch(own);
  batch1.update(doc(own,b),{
    'partialPayments.2026-02':100,
    paymentHistory:arrayUnion({id:'tx_del',txId:'tx_del',ym:'2026-02',amount:100}),
    'paymentIds.tx_del':true,
    touchedYms:['2026-02']
  });
  batch1.set(doc(own,b+'/payments/tx_del'),{id:'tx_del',ym:'2026-02',amount:100});
  await assertSucceeds(batch1.commit());

  await assertFails(deleteDoc(doc(own,b+'/payments/tx_del')));
  await assertSucceeds(updateDoc(doc(own,b),{isDeleted:true}));
  await assertSucceeds(deleteDoc(doc(own,b+'/payments/tx_del')));
});

test('udhaari denies shifting givenYm into closed month or editing closed-month givenYm',async()=>{
  const uOpen=root+'udhaari/u_open';
  const uClosed=root+'udhaari/u_closed';
  await env.withSecurityRulesDisabled(async ctx=>{
    await setDoc(doc(ctx.firestore(),uClosed),{amount:500,paidAmount:0,givenYm:'2026-01'});
  });
  await assertSucceeds(setDoc(doc(own,uOpen),{amount:500,paidAmount:0,givenYm:'2026-02',touchedYms:['2026-02']}));
  await assertFails(updateDoc(doc(own,uOpen),{givenYm:'2026-01',touchedYms:['2026-01']}));
  await assertFails(updateDoc(doc(own,uClosed),{givenYm:'2026-02',touchedYms:['2026-01','2026-02']}));
});

test('monthlyArchives and meta/cashbook enforce strict formats and non-negative bounds',async()=>{
  await assertFails(setDoc(doc(own,root+'monthlyArchives/2026-13'),{closed:true,ym:'2026-13',archivedAt:'2026-02-28'}));
  await assertFails(setDoc(doc(own,root+'monthlyArchives/2026-02'),{closed:false}));
  await assertFails(setDoc(doc(own,root+'monthlyArchives/2026-02'),{closed:true}));
  await assertSucceeds(setDoc(doc(own,root+'monthlyArchives/2026-02'),{closed:true,ym:'2026-02',archivedAt:'2026-02-28T10:00:00.000Z'}));

  await assertSucceeds(setDoc(doc(own,root+'meta/cashbook'),{
    entries:[{id:'cb1',date:'2026-02-01',type:'in',amount:100}]
  }));
  await assertFails(setDoc(doc(own,root+'meta/cashbook'),{
    entries:[{id:'cb_neg',date:'2026-02-01',type:'in',amount:-10}]
  }));
  await assertFails(setDoc(doc(own,root+'meta/cashbook'),{
    entries:[{id:'cb_bad',date:'2026-02-01',type:'hack',amount:100}]
  }));
});

test('production cutover locks legacy balances, creation and physical deletion',async()=>{
  await env.withSecurityRulesDisabled(async ctx=>setDoc(doc(ctx.firestore(),'integrity/strictLedger'),{enabled:true}));
  await assertFails(updateDoc(doc(own,u),{paidAmount:500}));
  await assertFails(setDoc(doc(own,root+'borrowers/new'),{name:'sample',principal:1}));
  await assertFails(updateDoc(doc(own,b),{isDeleted:true}));
  await assertFails(deleteDoc(doc(own,'integrity/strictLedger')));
});
denied('owner cannot create a server backup seal',()=>setDoc(doc(own,root+'backupSeals/'+prefix),{manifest}));
denied('changed digest requires a trusted seal',()=>updateDoc(doc(own,latest),{sha256:'b'.repeat(64)}));
denied('client timestamp cannot replace server time',()=>setDoc(doc(own,root+'auditLogs/new'),{action:'TEST',ts:'2026-12-02',recordedAt:'2026-12-02'}));
denied('owner cannot issue a transaction reservation',()=>setDoc(doc(own,root+'transactionIds/id'),{paymentId:'id'}));
denied('arbitrary legacy collection write',()=>setDoc(doc(own,root+'unknown/id'),{amount:2}));

test('two distinct receipts in the same open month may carry identical touchedYms',async()=>{
  for (const [id,amount] of [['first',100],['second',175]]) {
    const tx=writeBatch(own);
    tx.update(doc(own,b),{'partialPayments.2026-02':amount,paymentHistory:arrayUnion({id,ym:'2026-02',amount:id==='first'?100:75}),
      ['paymentIds.'+id]:true,touchedYms:['2026-02']});
    tx.set(doc(own,b+'/payments/'+id),{id,ym:'2026-02',amount:id==='first'?100:75});
    await assertSucceeds(tx.commit());
  }
});
denied('historical term array cannot change on declaration of an unrelated open month',()=>
  updateDoc(doc(own,b),{v16Terms:[{effectiveYm:'2026-01',principal:500,rate:8}],touchedYms:['2026-02']}));

test('legacy transactional principal edit preserves originalPrincipal and requires ledgerRevision bump',async()=>{
  await assertFails(updateDoc(doc(own,b),{principal:4500,touchedYms:['2026-02']}));
  const badOrig=writeBatch(own);
  badOrig.update(doc(own,b),{principal:4500,originalPrincipal:4500,touchedYms:['2026-02']});
  badOrig.set(doc(own,root+'meta/ledgerRevision'),{version:'rev_bad_1'});
  await assertFails(badOrig.commit());

  const okEdit=writeBatch(own);
  okEdit.update(doc(own,b),{
    principal:4500,
    v17OpeningPrincipal:10000,
    v16Terms:[{effectiveYm:'2026-01',principal:10000,rate:2},{effectiveYm:'2026-02',principal:4500,rate:2}],
    principalAdjustments:[{id:'adj_1',ym:'2026-02',date:'2026-02-01',before:10000,after:4500,amount:-5500}],
    touchedYms:['2026-02']
  });
  okEdit.set(doc(own,root+'meta/ledgerRevision'),{version:'rev_ok_1'});
  await assertSucceeds(okEdit.commit());
});

test('monotonic versionHistory is allowed in metadata updates while truncation or history rewrite is denied',async()=>{
  await assertSucceeds(updateDoc(doc(own,b),{
    note:'first note',
    versionHistory:[{at:'2026-02-01T10:00:00.000Z',field:'note'}]
  }));
  await assertSucceeds(updateDoc(doc(own,b),{
    note:'second note',
    versionHistory:[
      {at:'2026-02-01T10:00:00.000Z',field:'note'},
      {at:'2026-02-02T10:00:00.000Z',field:'note'}
    ]
  }));
  await assertFails(updateDoc(doc(own,b),{
    note:'wiped',
    versionHistory:[]
  }));
  await assertFails(updateDoc(doc(own,b),{
    note:'rewritten',
    versionHistory:[
      {at:'2026-02-01T10:00:00.000Z',field:'forged'},
      {at:'2026-02-02T10:00:00.000Z',field:'note'},
      {at:'2026-02-03T10:00:00.000Z',field:'note'}
    ]
  }));
});

test('Spark pre-restore snapshot and recovery progress succeed under legacy(uid) and require seal after strictLedger cutover',async()=>{
  const recPrefix='copy_aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee_';
  const recManifest={isChunked:true,chunkPrefix:recPrefix,chunkCount:1,sha256:'c'.repeat(64)};
  const recId='pre_restore_11111111-2222-4333-8444-555555555555';
  await assertSucceeds(setDoc(doc(own,root+'cloudBackups/'+recPrefix+'0'),{index:0,total:1,data:'snap'}));
  await assertSucceeds(setDoc(doc(own,root+'cloudBackups/'+recId),recManifest));
  await assertSucceeds(setDoc(doc(own,root+'cloudBackups/last_pre_restore'),{...recManifest,recoveryId:recId,completed:false}));
  await assertSucceeds(updateDoc(doc(own,root+'cloudBackups/last_pre_restore'),{...recManifest,recoveryId:recId,completed:true}));

  await env.withSecurityRulesDisabled(async ctx=>setDoc(doc(ctx.firestore(),'integrity/strictLedger'),{enabled:true}));
  const recPrefix2='copy_ffffffff-bbbb-4ccc-8ddd-eeeeeeeeeeee_';
  await assertSucceeds(setDoc(doc(own,root+'cloudBackups/'+recPrefix2+'0'),{index:0,total:1,data:'snap2'}));
  await assertFails(setDoc(doc(own,root+'cloudBackups/pre_restore_66666666-2222-4333-8444-555555555555'),{
    isChunked:true,chunkPrefix:recPrefix2,chunkCount:1,sha256:'d'.repeat(64)
  }));
});

test('legacy paid udhaari without paidAmount allows signed receipt correction and rejects mismatch',async()=>{
  const legacyU=root+'udhaari/legacy_paid';
  await env.withSecurityRulesDisabled(async ctx=>setDoc(doc(ctx.firestore(),legacyU),{amount:1000,status:'paid',payments:[]}));
  await assertSucceeds(updateDoc(doc(own,legacyU),{
    paidAmount:800,
    payments:[{id:'corr_legacy_1',ym:'2026-02',amount:-200}],
    'paymentIds.corr_legacy_1':true
  }));
  await assertFails(updateDoc(doc(own,legacyU),{
    paidAmount:950,
    payments:[
      {id:'corr_legacy_1',ym:'2026-02',amount:-200},
      {id:'corr_legacy_bad',ym:'2026-02',amount:-100}
    ],
    'paymentIds.corr_legacy_bad':true
  }));
});

test('Enterprise v4 rules enforce meta protection, deviceLease reads, anti-spoofing, Maker-Checker & closed-month locks', async () => {
  const mgrDb = env.authenticatedContext('mgr1', { email: 'mgr1@example.com' }).firestore();
  const agentDb = env.authenticatedContext('agent1', { email: 'agent1@example.com' }).firestore();

  await env.withSecurityRulesDisabled(async (ctx) => {
    const adb = ctx.firestore();
    await setDoc(doc(adb, root + 'meta/saasPlan'), { saasPlan: 'pro', status: 'active' });
    await setDoc(doc(adb, root + 'meta/deviceLease'), { deviceId: 'dev_1', expiresAt: Date.now() + 60000, heartbeatAt: Date.now() });
    await setDoc(doc(adb, root + 'teamMembers/mgr1'), { id: 'mgr1', memberUid: 'mgr1', name: 'Mgr', email: 'mgr1@example.com', role: 'manager', active: true });
    await setDoc(doc(adb, root + 'teamMembers/agent1'), { id: 'agent1', memberUid: 'agent1', name: 'Agent', email: 'agent1@example.com', role: 'agent', active: true });
  });

  // Protected server meta docs cannot be modified or deleted by client
  await assertFails(deleteDoc(doc(own, root + 'meta/saasPlan')));
  await assertFails(setDoc(doc(own, root + 'meta/saasPlan'), { saasPlan: 'enterprise_360' }));
  await assertFails(setDoc(doc(own, 'users/owner'), { uid: 'owner', saasPlan: 'multi_branch' }, { merge: true }));
  await assertFails(setDoc(doc(own, root + 'meta/cloudIntegrations'), { saasPlan: 'enterprise_360', firebaseProjectId: 'hishob-4b548' }));
  await assertSucceeds(setDoc(doc(own, root + 'meta/cloudIntegrations'), { saasPlan: 'pro', firebaseProjectId: 'hishob-4b548' }));

  // deviceLease reads cleanly and validates schema on write
  await assertSucceeds(getDoc(doc(own, root + 'meta/deviceLease')));
  await assertFails(setDoc(doc(own, root + 'meta/deviceLease'), { deviceId: '', expiresAt: -1 }));

  // Maker-Checker: agent creates, non-maker manager approves; self-approval by manager denied
  await assertSucceeds(setDoc(doc(agentDb, root + 'approvalQueue/mc_1'), {
    id: 'mc_1', makerUid: 'agent1', actionType: 'FIELD_COLLECTION', amount: 500, status: 'pending_approval', reviewedBy: '', reviewedAt: ''
  }));
  await assertFails(updateDoc(doc(agentDb, root + 'approvalQueue/mc_1'), { status: 'approved', reviewedBy: 'agent1' }));
  await assertSucceeds(updateDoc(doc(mgrDb, root + 'approvalQueue/mc_1'), { status: 'approved', reviewedBy: 'mgr1', reviewedAt: '2026-04-01T10:00:00Z' }));

  await assertSucceeds(setDoc(doc(mgrDb, root + 'approvalQueue/mc_mgr'), {
    id: 'mc_mgr', makerUid: 'mgr1', actionType: 'EXPENSE_CLAIM', amount: 300, status: 'pending_approval', reviewedBy: '', reviewedAt: ''
  }));
  await assertFails(updateDoc(doc(mgrDb, root + 'approvalQueue/mc_mgr'), { status: 'approved', reviewedBy: 'mgr1' }));

  // Agent field receipt & irreversible EOD settle
  await assertSucceeds(setDoc(doc(agentDb, root + 'agentCollections/fld_1'), {
    id: 'fld_1', agentUid: 'agent1', amount: 250, status: 'collected', eodSettled: false, settledAt: ''
  }));
  await assertSucceeds(updateDoc(doc(mgrDb, root + 'agentCollections/fld_1'), { eodSettled: true, status: 'settled', settledBy: 'mgr1', settledAt: '2026-04-01T18:00:00Z' }));
  await assertFails(updateDoc(doc(mgrDb, root + 'agentCollections/fld_1'), { eodSettled: false, status: 'collected' }));

  // KYC blocks raw 12-digit IDs and oversized photos
  await assertFails(setDoc(doc(own, root + 'kycProfiles/k1'), { customerName: 'Test', maskedGovId: '123456789012' }));
  await assertFails(setDoc(doc(own, root + 'kycProfiles/k1'), { customerName: 'Test', photoDataUrl: 'data:image/webp;base64,' + 'A'.repeat(270000) }));
  await assertSucceeds(setDoc(doc(own, root + 'kycProfiles/k1'), { customerName: 'Test', maskedGovId: 'XXXX-XXXX-9012' }));

  // Closed month (2026-01 seeded as closed) rejects cashbookChunks & accountingLedger writes, open month succeeds
  await assertFails(setDoc(doc(own, root + 'cashbookChunks/2026-01'), { ym: '2026-01', entries: [] }));
  await assertSucceeds(setDoc(doc(own, root + 'cashbookChunks/2026-02'), { ym: '2026-02', entries: [] }));
  await assertFails(setDoc(doc(own, root + 'accountingLedger/2026-01'), { ym: '2026-01', journals: [] }));
  await assertSucceeds(setDoc(doc(own, root + 'accountingLedger/2026-02'), { ym: '2026-02', journals: [] }));

  // Active team member can append auditLogs with own actorUid
  await assertSucceeds(setDoc(doc(agentDb, root + 'auditLogs/aud_agent'), { action: 'FIELD_RECEIPT', ts: '2026-04-01', actorUid: 'agent1' }));
});

test('AI authorizations are opaque even to owner devices', async () => {
  const grant = root + 'aiApprovals/dev_test';
  await env.withSecurityRulesDisabled(async ctx => setDoc(doc(ctx.firestore(), grant), {digest:'synthetic'}));
  for (const client of [own, other, guest]) {
    await assertFails(getDoc(doc(client, grant)));
    await assertFails(setDoc(doc(client, grant), {digest:'changed'}));
    await assertFails(deleteDoc(doc(client, grant)));
    await assertFails(setDoc(doc(client, grant + '_new'), {digest:'new'}));
  }
});

test('managed ledgers allow promises but reject direct payments and version changes with ledger edits', async () => {
  await env.withSecurityRulesDisabled(async ctx => setDoc(doc(ctx.firestore(),root+'meta/managedLedger'), {since:serverTimestamp()}));
  await assertSucceeds(updateDoc(doc(own,b), {promiseList:[],docVersion:1}));
  await assertFails(updateDoc(doc(own,b), {promiseList:[],docVersion:2,principal:1}));
  await assertFails(updateDoc(doc(own,b), {partialPayments:{'2026-02':1},docVersion:2,touchedYms:['2026-02']}));
  await assertFails(setDoc(doc(own,b+'/payments/forged'), {txId:'forged',amount:1,ym:'2026-02',aiSchema:3}));
});
