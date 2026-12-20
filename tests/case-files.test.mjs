import test from 'node:test';
import assert from 'node:assert/strict';
import {analyse,pdfCorrections,documentGroups,matchCases,reviewedCase,refillFromExistingFile,readIndex,storeFile,restoreFile,hash} from '../src/features/case-intake.js';
const cnr='ABCD000000012025', row={cnr,status:'closed',borrowerName:'Example',claimAmount:500};
test('CNR matches closed matter',()=>assert.equal(matchCases([row],analyse([cnr])).exact,true));
test('name match is a candidate only',()=>assert.ok(!matchCases([row],analyse(['Versus\nExample'])).exact));
test('multiple CNRs stop filing',()=>assert.ok(matchCases([],analyse([cnr,'ABCD000000022025'])).blocked));
test('multiple matching records stop filing',()=>assert.ok(matchCases([row,row],analyse([cnr])).blocked));
test('conflicting CNR blocked',()=>assert.throws(()=>reviewedCase(row,{cnr:'ABCD000000022025'},{},true)));
test('existing claim preserved',()=>assert.equal(reviewedCase(row,{claimAmount:'900'},{},true).claimAmount,500));
test('repeat PDF blocked',()=>assert.throws(()=>reviewedCase({...row,caseFiles:[{sha256:'a'}]},{},{sha256:'a'},true)));
test('no field fill without consent',()=>assert.equal(reviewedCase(row,{filingDate:'2025-01-01'},{},false).filingDate,undefined));
test('scan awaits review',()=>assert.deepEqual(analyse(['']).tags,['Review']));
test('show cause notice fields',()=>{const r=analyse(['Show cause notice No. 12/2025 Reply by 02/02/2026']);assert.equal(r.tags[0],'Show cause');assert.equal(r.fields.replyBy,'2026-02-02');assert.equal(r.fields.processNo,'12/2025')});
test('service report fields',()=>{const r=analyse(['Bailiff report No. 32 Service status: Not served Date of service: 31/02/2025']);assert.equal(r.tags[0],'Bailiff report');assert.equal(r.fields.serviceResult,'Not served');assert.equal(r.fields.service,undefined)});
test('no claimed rate becomes court rate',()=>assert.equal(analyse(['Gist of prayer rate of 24%']).fields.courtInterestPct,undefined));
test('summons and hearing',()=>{const r=analyse(['Summons to appear Returnable on 21/11/2026']);assert.equal(r.tags[0],'Summons');assert.equal(r.fields.returnDate,'2026-11-21')});
test('index rejects wrong file, gaps and unknown types',()=>{const o={version:1,sha256:'a',groups:[{from:1,to:2,slot:'Plaint'}]};assert.throws(()=>readIndex(o,'b',2));assert.throws(()=>readIndex(o,'a',3));assert.deepEqual(readIndex(o,'a',2),['Plaint','Plaint']);o.groups[0].slot='invalid';assert.throws(()=>readIndex(o,'a',2))});
test('binary roundtrip and corruption detection',async()=>{const file=new Blob([new Uint8Array(450001)]),map=new Map(),ids=[];await storeFile(file,(id,url)=>map.set(id,url),ids);const rec={pageSubDocIds:ids,sha256:await hash(await file.arrayBuffer())};assert.equal((await restoreFile(rec,id=>map.get(id))).size,file.size);map.set(ids[1],'data:application/octet-stream;base64,Ag==');await assert.rejects(restoreFile(rec,id=>map.get(id)))});
test('failed write aborts',async()=>await assert.rejects(storeFile(new Blob(['data']),()=>false,[])));
test('different layouts and Marathi digits preserve court facts',()=>{
 const d=analyse(['समन्स\nप्रतिवादी: उदाहरण नाव\nप्रकरण क्र. ४५/२०२५\nपुढील तारीख: ३/४/२०२६\nMHCC-01-002222-2025']);
 assert.equal(d.fields.borrowerName,'उदाहरण नाव');assert.equal(d.fields.hearing,'2026-04-03');
 assert.equal(d.fields.caseNo,'45/2025');assert.equal(d.fields.cnr,'MHCC010022222025');
});
test('a procedural status is not a respondent',()=>assert.equal(analyse(['Versus\nExample Person\nDefendant - Ex-parte.']).fields.borrowerName,'Example Person'));
test('two service attempts keep independent evidence',()=>{
 const r=analyse(['Bailiff report No. 12 Service status: Refused','Bailiff report No. 13 Service status: Served']);
 assert.equal(r.events.length,2);assert.equal(r.events[1].facts.serviceResult,'Served');assert.ok(r.conflicts.includes('serviceResult'));
});
test('conflicting claims do not fill a balance',()=>assert.equal(analyse(['Claim amount: 250','Claim amount: 500']).fields.claimAmount,undefined));
test('invalid edited dates are rejected',()=>assert.throws(()=>reviewedCase(row,{filingDate:'2025-02-29'},{},true)));
test('execution and decree are distinct',()=>assert.deepEqual(analyse(['Execution application no. 41/2025','Final decree','Warrant of attachment']).tags,['Execution','Decree','Warrant']));
test('printed index fills ranges without replacing another document',()=>{
 const r=analyse(['INDEX PARTICULARS PAGE NO.\n1. Ledger 2-3\n2. Plaint 4-5','', '', 'Summons to appear','']);
 assert.deepEqual(r.tags,['Index','Ledger','Ledger','Summons','Review']);
});
test('continuations stop at the next independent heading',()=>{
 const r=analyse(['Power of attorney','I act on my behalf','Summons to appear','my client','Legal notice','Receipt of this notice','Verification']);
 assert.deepEqual(r.tags,['Power of attorney','Power of attorney','Summons','Review','Demand notice','Demand notice','Verification']);
});
test('same name needs disambiguation unless the suit number agrees',()=>{
 const a={...row,caseNo:'10/2025'},b={...row,caseNo:'20/2025'};
 assert.equal(matchCases([a,b],analyse(['Defendant: Example'])).suggested,undefined);
 assert.equal(matchCases([a,b],analyse(['Defendant: Example\nCase No. 20/2025'])).suggested,b);
 assert.equal(matchCases([a],analyse(['Defendant: Example\nCase No. 20/2025'])).suggested,undefined);
});
test('preserve uncertain pages and fill only empty fields',()=>{
 const r=analyse(['IN THE CITY CIVIL COURT\nCase No. 12/2025\nClaim amount: 950','']);
 const saved=reviewedCase(row,r.fields,{tags:r.tags,sha256:'x'},true);
 assert.equal(saved.courtName,'CITY CIVIL COURT');assert.equal(saved.caseNo,'12/2025');
 assert.equal(saved.claimAmount,500);assert.equal(saved.caseFiles[0].tags[1],'Review');
});
test('scan suggestions fill unknown categories only and never supply case facts',()=>{
 const card={ink:.08,height:.2,width:.42,vertical:.3,dark:.02};
 const pages=['Salary slip','', 'Demand notice','Judgment'];
 const raw=analyse(pages);
 const scanned=analyse(pages,[,card,,{...card,pay:true}]);
 assert.deepEqual(scanned.tags,['Salary slip','ID proof','Demand notice','Judgment']);
 assert.deepEqual(scanned.inferred,[2]);
 assert.deepEqual(scanned.fields,raw.fields);
 assert.equal(analyse([''],[card]).tags[0],'Review');
});
test('returned mail needs a receipt, envelope shape and tracking evidence',()=>{
 const pages=['Postal receipt','','Track consignment · Item returned'];
 const layouts=[,{height:.96,width:.62,ink:.56}];
 assert.equal(analyse(pages,layouts).tags[1],'Returned envelope');
 assert.equal(analyse(pages.slice(0,2),layouts).tags[1],'Review');
 assert.equal(analyse([...pages.slice(0,2),'Track consignment: Delivered'],layouts).tags[1],'Review');
});
test('only infer account sheets with matching index sequence and boundaries',()=>{
 const pages=['INDEX PARTICULARS PAGE NO. License copy, cash book and ledger','Form 10','Licence','','','Permanent account number card'];
 const layouts=[,,{licence:true},{ink:.75,dark:.08},{ink:.15}];
 assert.deepEqual(analyse(pages,layouts).tags.slice(2),['Licence','Cash book','Ledger','ID proof']);
 assert.deepEqual(analyse(pages.slice(0,-1),layouts).tags.slice(3),['Review','Review']);
});
test('old packet groups remain addressable without duplicating the original',()=>{
  const file={tags:['Prayer','Plaint','Plaint','Form 10','Judgment','Judgment','Review'],inferred:[4]};
  const groups=documentGroups(file);
  assert.deepEqual(groups.map(g=>[g.start,g.end]),[[1,1],[2,3],[4,4],[5,6],[7,7]]);
  assert.equal(groups[2].slot,'form10');
  assert.equal(groups[2].suggested,true);
  assert.equal(groups[3].role,'Court');
  assert.equal(groups[4].role,'Review');
  const edited=documentGroups({...file,edits:{2:{title:'First claim',role:'Other'}}});
  assert.equal(edited[1].title,'First claim');
  assert.equal(edited[1].end,3);
  assert.equal(edited[1].role,'Other');
  assert.equal(groups[1].title,'Plaint');
});
test('separate parties, custom headings and repeated process notices in a single packet',()=>{
  const packet=analyse(['Plaint','Written Statement','Affidavit of Defendant','Employment Certificate','Summons No. 15','Summons No. 16','IN THE CIVIL COURT\nJUDGMENT\nOrder date: 1/4/2026']);
  const docs=documentGroups(packet);
  assert.deepEqual(docs.map(d=>d.role),['Plaintiff','Defendant','Defendant','Review','Court','Court','Court']);
  assert.equal(docs[3].title,'Employment Certificate');
  assert.equal(docs[6].tag,'Judgment');
  assert.equal(packet.events.at(-1).facts['order date'],'1/4/2026');
});
test('only attribute a named identity document when it matches a unique party',()=>{
  const packet=analyse(['Plaint\nPlaintiff: First Party\nDefendant: Second Party','Aadhaar\nFirst Party','Aadhaar\nSecond Party','Aadhaar\nFirst Party and Second Party']);
  assert.deepEqual(packet.roles,['Plaintiff','Plaintiff','Defendant','Review']);
  assert.equal(reviewedCase(row,packet.fields,{sha256:'new'},true).legalMeta.plaintiffName,'First Party');
  assert.equal(reviewedCase({...row,legalMeta:{plaintiffName:'Saved Party'}},packet.fields,{sha256:'new'},true).legalMeta.plaintiffName,'Saved Party');
});
test('photo restoration uses validated image media and the same checksum guard',async()=>{
  const img=new Blob([new Uint8Array([255,216,255,217])]);
  const map=new Map(),ids=[];
  await storeFile(img,(id,part)=>map.set(id,part),ids);
  const record={sha256:await hash(await img.arrayBuffer()),mime:'image/jpeg',pageSubDocIds:ids};
  assert.equal((await restoreFile(record,id=>map.get(id))).type,'image/jpeg');
  assert.equal((await restoreFile({...record,mime:'text/html'},id=>map.get(id))).type,'application/pdf');
});

test('multi-page bundle fills courtFeePaid, GRN, loanDate, noticeRpadNo, legalMeta and borrowerId',()=>{
  const pages=[
    'INDEX PARTICULARS PAGE NO.\n1. Plaint 2-2',
    'MHCC010012342026\nSUMMARY SUIT NO. 142 OF 2026\nPlaintiff\nVersus\nRamesh Patil\nDefendant\nGrand total Rs. 2,50,000/-\nPromissory note dated 10th Jan 2024\nDemand notice dated 05/02/2026\nOffice address at BMC Dadar Office Mumbai 400014.',
    'CHALLAN MTR Form GRN: MH001234567890\nCourt Fees Stamps Rs. 8,450\nBank CIN 1234567890123456',
    'Vakalatnama\nI do hereby appoint Adv. Suresh Kulkarni\nAdvocate Mobile No. 9820112233\nConsignment tracking RM123456789IN'
  ];
  const r=analyse(pages);
  assert.equal(r.fields.borrowerName,'Ramesh Patil');
  assert.equal(r.fields.courtName,'City Civil & Sessions Court, Mumbai');
  assert.equal(r.fields.claimAmount,'250000');
  assert.equal(r.fields.challan,'8450');
  assert.equal(r.fields.challanGrn,'MH001234567890');
  assert.equal(r.fields.loanDate,'2024-01-10');
  assert.equal(r.fields.noticeDate,'2026-02-05');
  assert.equal(r.fields.trackingNo,'RM123456789IN');
  assert.equal(r.fields.advocateName,'Suresh Kulkarni');
  assert.equal(r.fields.advocateMobile,'9820112233');
  const saved=reviewedCase({id:'c1',borrowerName:'Ramesh Patil',status:'active'},r.fields,{sha256:'h1',tags:r.tags,pageTexts:r.pageTexts},true,[{id:'b99',name:'Ramesh Patil',mobile:'9999888877'}]);
  assert.equal(saved.courtFeePaid,8450);
  assert.equal(saved.challanGrn,'MH001234567890');
  assert.equal(saved.loanDate,'2024-01-10');
  assert.equal(saved.noticeRpadNo,'RM123456789IN');
  assert.equal(saved.advocateMobile,'9820112233');
  assert.equal(saved.borrowerId,'b99');
  assert.equal(saved.legalMeta.challanCin,'1234567890123456');
});
test('refillFromExistingFile updates tags and fills only empty fields without duplicating file',()=>{
  const existing={id:'c2',borrowerName:'Demo',claimAmount:50000,status:'active',caseFiles:[{sha256:'same',fileName:'a.pdf',pageSubDocIds:['p1'],fields:{},source:{},tags:['Review'],uploadedAt:'2026-01-01'}]};
  const updated=refillFromExistingFile(existing,{claimAmount:'99999',challan:'3200',challanGrn:'MH9999888877'},{sha256:'same',fileName:'a.pdf',pageSubDocIds:[],fields:{challan:'3200'},source:{challan:1},tags:['Court fee challan'],pageTexts:['Challan Rs 3200'],uploadedAt:'2026-12-20'},true);
  assert.equal(updated.caseFiles.length,1);
  assert.deepEqual(updated.caseFiles[0].pageSubDocIds,['p1']);
  assert.deepEqual(updated.caseFiles[0].tags,['Court fee challan']);
  assert.equal(updated.claimAmount,50000);
  assert.equal(updated.courtFeePaid,3200);
  assert.equal(updated.challanGrn,'MH9999888877');
});

test('Marathi headings and no false opposing party',()=>{
 const {fields}=analyse(['वादी राम पाटील\nविरुद्ध\nप्रतिवादी श्याम कदम\nपुढील सुनावणी दिनांक २१/१२/२०२६']);
 assert.equal(fields.plaintiff,'राम पाटील');
 assert.equal(fields.borrowerName,'श्याम कदम');
 assert.equal(fields.hearing,'2026-12-21');
 assert.equal(analyse(['Versus\nMr. Ajay Patil\nDefendant']).fields.plaintiff,undefined);
 assert.throws(()=>reviewedCase(row,{plaintiff:'Example'},{sha256:'1'},true));
});
test('canonical summary suit across cover sheets, name alone never preselects',()=>{
 const page='Summary Suit No. 24 of 2026\nVersus\nExample';
 assert.equal(analyse(['Index',page]).fields.caseNo,'24/2026');
 assert.equal(matchCases([row],analyse(['Defendant: Example'])).suggested,undefined);
 const existing={...row,caseNo:'Summary Suit No. 24 of 2026'};
 assert.equal(matchCases([existing],analyse([page])).suggested,existing);
});
test('award is independent, explicit zeros survive and tracking is not an office',()=>{
 const a=reviewedCase({...row,claimAmount:0,courtInterestPct:0,courtFeePaid:0},{claimAmount:'1000',award:'902.55',courtInterestPct:'12',challan:'99',trackingNo:'AA123456789IN'},{sha256:'x'},true);
 assert.deepEqual([a.claimAmount,a.courtInterestPct,a.courtFeePaid,a.courtAward],[0,0,0,902.55]);
 assert.equal(a.legalMeta?.noticeRpadOffice,undefined);
 assert.equal(a.noticeRpadNo,'AA123456789IN');
});
test('verified rescan retains original name, roles, manual fields and verification',()=>{
 const prev={sha256:'a',fileName:'old.pdf',tags:['Order'],roles:['Court'],fields:{award:'150'},source:{award:1},verified:true,pageSubDocIds:['p']};
 const saved=refillFromExistingFile({...row,caseFiles:[prev]},{award:'999'},{...prev,tags:['Review'],roles:['Review'],fields:{award:'999'},fileName:'renamed.pdf',verified:false},true);
 const f=saved.caseFiles[0];
 assert.deepEqual([f.fileName,f.tags[0],f.roles[0],f.fields.award,f.verified,saved.courtAward],['old.pdf','Order','Court','150',true,undefined]);
});
test('additional legal categories and reusable custom titles',()=>{
 const data=analyse(['Employer Salary Confirmation Letter','Property attachment order','Court deposit receipt','Advocate fee bill','Withdrawal order']);
 assert.deepEqual(data.tags,['Employer letter','Property attachment','Court deposit receipt','Advocate bill','Withdrawal order']);
 assert.equal(documentGroups({...data,categories:{1:'Custom proof'}})[0].title,'Custom proof');
});
test('parallel chunks keep byte order and wait for outstanding writes on failure',async()=>{
 const data=new Uint8Array(1500000);data[450000]=99;data[900000]=72;
 const file=new Blob([data]),ids=[],map=new Map();
 let active=0,peak=0;
 await storeFile(file,async(id,url)=>{active++;peak=Math.max(active,peak);await new Promise(r=>setTimeout(r,active===1?25:1));active--;map.set(id,url);return true},ids);
 assert.ok(peak>1&&peak<=3);
 const restored=await restoreFile({pageSubDocIds:ids,sha256:await hash(await file.arrayBuffer())},id=>map.get(id));
 assert.equal(restored.size,file.size);
 let settled=0;
 await assert.rejects(storeFile(file,async()=>{await new Promise(r=>setTimeout(r,5));return ++settled!==1},[]));
 assert.equal(settled,3);
});
test('OCR cancellation interrupts an in-flight operation',async()=>{
 const {recognizePage}=await import('../src/case-files/reader.mjs');
 const ctrl=new AbortController();
 const job=recognizePage({recognize:()=>new Promise(()=>{})},{},ctrl.signal);
 ctrl.abort();await assert.rejects(job,/cancelled/);
});

test('PDF.js party heading without table borders',()=>{
 const out=analyse(['Judgment\nSUMMARY CIVIL SUIT NO.278 OF 2025\nExample Party\nAge: 30 years\nVersus\nOther Person\nAge: 31 years']);
 assert.equal(out.fields.plaintiff,'Example Party');
 assert.equal(out.fields.borrowerName,'Other Person');
});

test('streaming file hash is compatible with existing manifests and checks session per slice',async()=>{
 const {hashFile}=await import('../src/features/case-intake.js');
 const input=new Uint8Array(2200123);
 input[524288]=123;input[2200122]=13;
 const blob=new Blob([input]);
 blob.arrayBuffer=()=>{throw Error('Unexpected whole-file read')};
 let checks=0;
 assert.equal(await hashFile(blob,()=>checks++),await hash(input.buffer));
 assert.ok(checks>=5);
 await assert.rejects(hashFile(blob,()=>{throw Error('Session ended')}),/Session ended/);
});
test('low confidence digits are flagged even on high-confidence pages',async()=>{
 const {rateScan}=await import('../src/case-files/reader.mjs');
 assert.equal(rateScan({text:'दावा रक्कम २५००',confidence:95,words:[{text:'२५००',confidence:41}]}).weakNumber,true);
 assert.equal(rateScan({text:'Order 47',confidence:98,words:[{text:'47',confidence:98}]}).weakNumber,false);
 assert.equal(rateScan({confidence:NaN,text:'123'}).confidence,0);
});
test('index mentions stay in the index and an appointment spans three pages',()=>{
 const packet=analyse(['Gist of Prayer','INDEX\nParticulars Page No\n1. Vakalatnama 3–5','VAKALATNAMA','Continued\nParty names','Plaintiff above named do hereby appoint counsel','Summons No. 59']);
 assert.deepEqual(documentGroups(packet).map(g=>[g.tag,g.start,g.end]),[['Prayer',1,1],['Index',2,2],['Vakalatnama',3,5],['Summons',6,6]]);
 assert.equal(documentGroups(packet)[2].role,'Plaintiff');
 const override=documentGroups({...packet,edits:{3:{end:4,title:'Signed',role:'Other'}}});
 assert.deepEqual(override.map(g=>g.end),[1,2,4,5,6]);
});
test('page counters, date and money references survive without scheduling or posting transactions',()=>{
 const r=analyse(['Affidavit of Plaintiff\nPage 1 of 3','Page 2 of 3\nOn 02/03/2026 and 07/04/2026 Rs.1,200 was requested','Page 3 of 3\nAmount claimed ₹2,50,100.75','Notice']);
 assert.equal(documentGroups(r)[0].end,3);
 assert.equal(r.events[0].facts.dates,'2026-03-02, 2026-04-07');
 assert.equal(r.fields.claimAmount,'250100.75');
 assert.equal(r.fields.hearing,undefined);
 assert.equal(r.fields.award,undefined);
});
test('reviewed corrections handle zero, nested metadata and aliases but preserve protected fields',()=>{
 const c={...row,claimAmount:0,courtAward:1,legalMeta:{plaintiffName:'Old'},nextHearingDate:'2026-02-02'};
 const f={claimAmount:'102.25',award:'210',plaintiff:'New',hearing:'2026-04-03'};
 assert.deepEqual(pdfCorrections(c,f,{manualFields:['award']}),{claimAmount:{from:0,to:102.25},'legalMeta.plaintiffName':{from:'Old',to:'New'}});
 assert.deepEqual(pdfCorrections(c,f,{verified:true,fields:f}),{});
 assert.equal(c.claimAmount,0);
 assert.throws(()=>pdfCorrections(c,{...f,cnr:'ZZZZ000000012025'}),/CNR/);
});
