import test from 'node:test';
import assert from 'node:assert/strict';
import {analyse,documentGroups,matchCases,reviewedCase,refillFromExistingFile,readIndex,storeFile,restoreFile,hash} from '../src/features/case-intake.js';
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

test('multi-page Index, Vakalatnama, Power of Attorney and Affidavit stay grouped cleanly',()=>{
  const pages=[
    'INDEX PARTICULARS PAGE NO.\n1. Plaint 1-6',
    '(C)\n8. Memorandum of address 13\n9. List of document 14\n10. Exhibit-A-colly. Copy power of attorney 15-24\n12. Exhibit C. Colly copy of Demand notice & Two copy of postal Receipt 31-33',
    '(D)\nParticulars of claim 34\n14. Affidavit in support plaint. 35-37\n15. Court fee Challan 38\n16. Docket last page 39\nMr. Balbheem Patil\nAdvocate for plaintiff',
    'VAKALATNAMA\nIn the City Civil Court',
    'Signed & accepted',
    'Advocate for plaintiff\nDated 02/11/2026',
    'POWER OF ATTORNEY\nAnnexure-II',
    '-2-\n1. To act on my behalf in all matters',
    '-3-\nfor me and/or for and on my behalf warrants, Vakalatnamas as plaint, written statements\n3. To appear, on my behalf\nNotary',
    '-4-\nIN WITNESS WHEREOF I have signed',
    'AFFIDAVIT IN SUPPORT OF PLAINT',
    '2. I say that the defendant borrowed Rs. 1,97,000/-',
    'Solemnly affirmed at Mumbai'
  ];
  const r=analyse(pages);
  const g=documentGroups(r);
  assert.deepEqual(g.map(x=>[x.tag,x.start,x.end]),[['Index',1,3],['Vakalatnama',4,6],['Power of attorney',7,10],['Affidavit',11,13]]);
  assert.equal(r.fields.advocateName,'Balbheem Patil');
});
test('overwrite mode replaces wrong case details and fills hearings + court fee ledger without duplicates',()=>{
  const wrong={id:'c3',borrowerName:'Wrong Name',courtName:'Wrong Court',claimAmount:999,advocateName:'Old Adv',courtFeePaid:100,status:'active',hearings:[],ledgerEntries:[],expensesTotal:0};
  const fields={borrowerName:'Radhabai Premnath',courtName:'City Civil & Sessions Court, Mumbai',claimAmount:'197000',advocateName:'Balbheem Patil',challan:'8450',challanGrn:'MH001234567890',filingDate:'2026-11-02',loanDate:'2026-05-26',noticeDate:'2026-08-15'};
  const rec={sha256:'sha_ow',fileName:'suit.pdf',pageSubDocIds:['p1'],fields,source:{},tags:['Plaint'],uploadedAt:'2026-12-20'};
  const updated=reviewedCase(wrong,fields,rec,true,[],true);
  assert.equal(updated.borrowerName,'Radhabai Premnath');
  assert.equal(updated.courtName,'City Civil & Sessions Court, Mumbai');
  assert.equal(updated.claimAmount,197000);
  assert.equal(updated.advocateName,'Balbheem Patil');
  assert.equal(updated.courtFeePaid,8450);
  assert.equal(updated.expensesTotal,8450);
  assert.equal(updated.ledgerEntries.length,1);
  assert.equal(updated.hearings.length,3);
  const rescan=refillFromExistingFile(updated,fields,rec,true,[],true);
  assert.equal(rescan.ledgerEntries.length,1);
  assert.equal(rescan.hearings.length,3);
});
test('r42 precision: skips plaintiff role line, fixes Rs.I OCR typo, splits POA/Affidavit cleanly before Challan', () => {
  const realBundle = [
    'IN THE MUMBAY CITY CIVIL COURT\nFOR GREATER MUMBAI MAZGAON\nSUMMARY SUIT NO. OF 2026\n+ Mrs. Radhabai Sandeep Gadge\nThrough her constituted attorney\nMr. Sandeep Saybu Gadge\nVersus\nplaintiff\nMr. Premnath Ananda Jadhav Defendant\nGIST OF PRAYER\nDecree the defendant to pay the sum of to Rs.I,97,000/- with interest at rate of 18% per annum.',
    'IN THE MUMBAY CITY CIVIL COURT\nI  N   D   E   X\nSr.NO. PARTICULARS PAGE NO.\n1. Gist\n2. Index\n3. Filing Form\n4. Scrutiny Form\n5. Rozanam\n6. Plaint\n7. Vakalatanama',
    'IN THE MUMBAY CITY CIVIL COURT\nSUMMARY SUIT NO. OF 2026\nMrs. Radhabai Sandeep Gadge of Mumbai an adult Indian Inhabitant Plaintiff\nVersus\nMr. Premnath Ananda Jadhav Defendant',
    '5. The said notice of demand has been duly served and annexed a/w. two postal receipt hereto as Exhi-C.',
    '9. Plaintiff values the claim at Rs.I,97,000/- and has paid Rs.8,460/- court fee accordingly on promissory note dated 26/05/2026.',
    'LIST OF ORIGINAL DOCUMENTS RHLIED BY THE PLAINTIFF\n1. The power of attorney of the C.A.\n2. Promissory Note for Rs.I,97,000/-',
    'TO ALL TO WHOM THESE PRESENTS SHALL COME, I, SMT. RADHABAI SANDEEP GADGE (License No. Mumbai 2/Ward-L/2026/0066)',
    '-5- IN WITNESS WHEREOF I SMT. RADHABAI SANDEEP GADGE have put my hand and seal. EXECUTANT.',
    'Affidavit in support of plaint on dishonored promissory note for Rs.I,97,000/- dated 26th May, 2026.',
    'I do hereby state on solemn affirmation that whatever stated in the foregoing paragraphs of affidavit are true and correct as per my knowledge.',
    'CHALLAN MTR Form Number-6 GRN MH013012016202627M Date 29/10/2026-22:33:17 Court Fees Stamps 8460.00 Total 8,460.00 Payment Details STATE BANK OF INDIA Bank CIN CPAHLIUEK3',
    'IN THE MUMBAY CITY CIVIL COURT\nSUMM SUIT NO. OF 2026\nMrs. Radhabai Gadge Plaintiff\nVersus\nMr. Premnath Jadhav Defendant\nPLAINT'
  ];
  const r = analyse(realBundle);
  assert.equal(r.fields.borrowerName, 'Premnath Ananda Jadhav');
  assert.equal(r.fields.claimAmount, '197000');
  assert.equal(r.fields.challan, '8460');
  assert.equal(r.fields.challanGrn, 'MH013012016202627M');
  assert.equal(r.fields.challanCin, 'CPAHLIUEK3');
  assert.equal(r.fields.challanBank, 'STATE BANK OF INDIA');
  assert.equal(r.fields.licenseNo, 'MUMBAI 2/WARD-L/2026/0066');
  assert.equal(r.tags[1], 'Index');
  assert.equal(r.tags[3], 'Plaint');
  assert.equal(r.tags[5], 'List of documents');
  assert.equal(r.tags[6], 'Power of attorney');
  assert.equal(r.tags[7], 'Power of attorney');
  assert.equal(r.tags[8], 'Affidavit');
  assert.equal(r.tags[9], 'Affidavit');
  assert.equal(r.tags[10], 'Court fee challan');
  assert.equal(r.tags[11], 'Plaint cover');
});

test('universal parser handles eCourts Judgment, Execution/Garnishee (Order XXI Rule 46/48), Bank Passbook & Postal Tracking', () => {
  const jPages = [
    'Judgment ..1.. Sum Civil Suit No.278/2025\nMHCC010035692025\nPresented on : 03/03/2025\nRegistered on : 09/06/2025\nDecided on : 24/09/2026\nExhibit : 15\nIN THE BOMBAY CITY CIVIL COURT, GREATER MUMBAI AT MAZGAON\nSUMMARY CIVIL SUIT NO. 278 OF 2025\nRadhabai Sandip Gadge Plaintiff\nVersus\nAmit Bhagirath Shelke Defendant\nLd. Adv. Balbheem Patil for plaintiff\nCORAM : HHJ P. B. LOKHANDE (C.R.No.82)',
    'Judgment ..2.. Sum Civil Suit No.278/2025\nDefendant on 12.04.2024 executed demand promissory note. On 08.11.2024 plaintiff issued notice. Writ of summons was served upon the Defendant on 28.07.2025.',
    'Judgment ..3.. Sum Civil Suit No.278/2025\nORDER\nDefendant shall pay the amount of Rs.2,99,331/- with interest at the rate of 18% p.a. from 09.06.2025 on outstanding principal balance amount of Rs.2,80,000/-.'
  ];
  const jRes = analyse(jPages);
  assert.equal(jRes.tags.every(x => x === 'Judgment'), true);
  assert.equal(jRes.fields.cnr, 'MHCC010035692025');
  assert.equal(jRes.fields.borrowerName, 'Amit Bhagirath Shelke');
  assert.equal(jRes.fields.advocateName, 'Balbheem Patil');
  assert.equal(jRes.fields.loanDate, '2024-04-12');
  assert.equal(jRes.fields.noticeDate, '2024-11-08');
  assert.equal(jRes.fields.service, '2025-07-28');
  assert.equal(jRes.fields.award, '299331');
  assert.equal(jRes.fields.decreePrincipal, '280000');
  assert.equal(jRes.fields.courtInterestPct, '18');
  const applied = reviewedCase(
    { id: 'c_j1', borrowerName: 'Amit Bhagirath Shelke', status: 'active' },
    jRes.fields,
    { name: 'j.pdf', sha256: 'sha_j1', pages: 3, tags: jRes.tags, pageSubDocIds: [] },
    true,
    [],
    true
  );
  assert.equal(applied.claimAmount, 299331);
  assert.equal(applied.decreeDate, '2026-09-24');
  assert.equal(applied.courtInterestPct, 18);

  const ePages = [
    'IN THE BOMBAY CITY CIVIL COURT AT BOMBAY\nEXECUTION APPLICATION NO. 209 OF 2021\nIN\nSUMMARY SUIT NO. 1258 OF 2019\nMrs. Radhabai Sandeep Gadge J |\nVersus\nMr. Sudhakar Sitaram Kasare\nHaving his office address at Mantralaya Square Meal and Canteen, Employee Name : (CABSSKM6602)\nATTACHMENT OF DEBT NOT SECURED BY THE NEGOTIABLE INSTRUMENTS UNDER ORDER XXI RULE 46 OF THE CODE OF CIVIL PROCEDURE 1908\nAmount of decree inclusive of Cost Rs.2,11,624.79.\nFurther simple int. at the rate of 12% per annum upon the sum of Rs.2,07,100/- from the date of filing of the suit i.e. 28/11/2019.\nexecution of the decree dated 03rd March, 2021',
    'NOW THIS IS TO COMMAND YOU to prohibit defendant from recovering debt.',
    'IN THE BOMBAY CITY CIVIL COURT AT BOMBAY\nEXECUTION APPLICATION NO. 209 OF 2021\nIN\nSUMMARY SUIT NO. 1258 OF 2019\nORDER TO ATTACH SALARY OF THE DEFENDANT UNDER ORDER XXI RULE 48 OF CODE OF CIVIL PROCEDURE 1908',
    'withhold the said sum in monthly installments of 1/3rd his salary and remit to THE SHERIFF OF MUMBAI'
  ];
  const eRes = analyse(ePages);
  assert.deepEqual(eRes.tags, ['Attachment', 'Attachment', 'Garnishee order', 'Garnishee order']);
  assert.equal(eRes.fields.plaintiff, 'Radhabai Sandeep Gadge');
  assert.equal(eRes.fields.borrowerName, 'Sudhakar Sitaram Kasare');
  assert.equal(eRes.fields.defendantEmpId, 'CABSSKM6602');
  assert.equal(eRes.fields.award, '211624.79');
  assert.equal(eRes.fields.decreePrincipal, '207100');
  assert.equal(eRes.fields.courtInterestPct, '12');
  assert.equal(eRes.fields.courtInterestStartDate, '2019-11-28');
  assert.equal(eRes.fields.decreeDate, '2021-03-03');

  const bPages = [
    'IMPORTANT 1. Constituents are requested to note that all moneys remitted to the Bank should either be sent by Registered Post or handed over to the Cash Department.',
    'SB CLOSING BALANCE CKYC NO: 20098652947693 S.B. A/C No 117310110031599 Withdrawals Deposits Balances',
    'Bassein Road S.O RM014796037IN P.Mode: Cash www.indiapost.gov.in Base Amt: 32.00',
    'Department of Posts Government of India Ministry of Communications Booked Dispatched Delivered Destination Generated through India post website',
    '08/08/2025 Article Booked Bassein Road S.O Item Bagged Item Dispatched Item Delivered'
  ];
  const bRes = analyse(bPages);
  assert.deepEqual(bRes.tags, ['Bank statement', 'Bank statement', 'Postal receipt', 'Postal tracking', 'Postal tracking']);
  assert.equal(bRes.fields.trackingNo, 'RM014796037IN');
});
