"""Exercise the production write path using only three loopback Firebase emulators."""
import functools
import json
import os
from pathlib import Path
import threading
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from playwright.sync_api import sync_playwright

repo = Path(__file__).resolve().parents[1]
sdk = Path(os.environ["VYAJ_TEST_SDK"]).resolve()
class Harness(SimpleHTTPRequestHandler):
    def do_GET(self):
        if self.path == "/harness":
            self.send_response(200)
            self.send_header("Content-Type", "text/html")
            self.end_headers()
            self.wfile.write(b'<script src="/sdk/app"></script><script src="/sdk/auth"></script><script src="/sdk/firestore"></script>')
        else:
            super().do_GET()

server = ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Harness, directory=str(repo)))
threading.Thread(target=server.serve_forever, daemon=True).start()
origin = f"http://127.0.0.1:{server.server_port}"
with sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path=os.environ.get("VYAJ_CHROME"), args=["--no-sandbox"])
    ctx = browser.new_context(viewport={"width":390,"height":844},is_mobile=True,has_touch=True)
    def route(r):
        url = r.request.url
        if url.startswith(origin + "/sdk/"):
            name = url.rsplit("/", 1)[1]
            return r.fulfill(body=(sdk / f"firebase-{name}-compat.js").read_text(), content_type="application/javascript")
        if any(url.startswith(host + "/") for host in (origin, "http://127.0.0.1:9099", "http://127.0.0.1:8788", "http://127.0.0.1:5001")):
            return r.continue_()
        return r.abort()
    ctx.route("**/*", route)
    page = ctx.new_page()
    page.on("requestfailed",lambda req: print("network",req.method,req.url.split("?")[0],req.failure,flush=True))
    page.on("console",lambda msg: print(msg.text,flush=True) if msg.type=="error" else None)
    page.goto(origin + "/harness")
    page.evaluate("""async () => {
      firebase.initializeApp({projectId:'demo-vyaj-security',apiKey:'demo',appId:'demo'});
      firebase.auth().useEmulator('http://127.0.0.1:9099',{disableWarnings:true});
      firebase.firestore().useEmulator('127.0.0.1',8788);
      const email = crypto.randomUUID()+"@example.test", secret = crypto.randomUUID();
      const user = (await firebase.auth().createUserWithEmailAndPassword(email,secret)).user;
      const path = name => import('./src/data/'+name+'.js');
      const [br,ud,q,v,m,r,c,store,finance,fb] = await Promise.all([
        ...['borrowers-repo','udhaari-repo','offline-queue','backup-vault','month-control','receipt-book','cashbook-repo'].map(path),
        import('./src/core/store.js'),import('./src/core/ledger-v16.js'),import('./src/core/firebase.js')]);
      const ym=finance.getIstCurrentYm(), uid=user.uid, paths=fb.getUserPaths(uid);
      store.setState({user:{uid},activeYm:ym});
      Object.assign(window,{br,ud,q,v,m,r,c,uid,ym,paths,today:finance.getIstTodayIso(),passed:[]});
      window.check=(name,result)=>{if(!result)throw Error(name);passed.push(name)};
      window.reject=async(name,fn)=>{try{await fn()}catch(e){check(name,true);return}throw Error(name)};
    }""")
    page.evaluate("""async () => {
      const originalFetch=window.fetch;
      let dropped=0;
      try {
        window.fetch=async (...params)=>{
          const response=await originalFetch(...params);
          if(String(params[0]).endsWith('/ledgerOperation') && response.ok){
            await response.text();
            dropped++;
            throw Error('simulated missing acknowledgement');
          }
          return response;
        };
        const queued=await br.addBorrower(uid,{name:'Retry fixture',principal:1200,rate:2,startYm:ym});
        check('lost response queued once',dropped===2 && queued.status==='queued_offline');
        check('committed ID matches queue',(await paths.borrowerDoc(queued.txId).get()).exists);
      } finally {
        window.fetch=originalFetch;
      }
      check('creation retry reconciled',(await q.syncPendingQueue(uid)).synced===1);
      check('single borrower after missing response',(await paths.borrowers.get()).size===1);
      window.bid=await br.addBorrower(uid,{name:'Emulator borrower',principal:10000,rate:2,startYm:ym});
      window.borrower=async()=>({...(await paths.borrowerDoc(bid).get()).data(),id:bid});
      const b=await borrower();check('borrower created',b.principal===10000);
      const principalId=await br.addBorrower(uid,{name:'Dated principal',principal:50000,rate:10,startYm:'2026-01'});
      const getPrincipal=async()=>({...(await paths.borrowerDoc(principalId).get()).data(),id:principalId});
      await br.updateBorrower(uid,await getPrincipal(),{principal:45000});
      const f=await import('./src/core/ledger-v16.js'), edited=await getPrincipal();
      check('effective ₹4500',f.computeBorrowerLedger(edited,ym).monthlyInterest===4500);
      check('historical ₹5000',f.computeBorrowerLedger(edited,f.prevYm(ym)).monthlyInterest===5000);
      check('opening principal retained',edited.v17OpeningPrincipal===50000 && edited.originalPrincipal===50000);
      const waived=await r.waiveInterestAtRevision(uid,principalId,ym,'50001',edited.docVersion,'waiver-test','demo waiver');
      const net=await getPrincipal();
      check('noncash waiver saved',waived.amountPaise==='50001' && net.principal===45000 &&
        f.computeBorrowerLedger(net,ym).remainingThisMonthPaise===399999n &&
        f.computeBorrowerLedger(net,ym).collectedInMonthPaise===0n);
      await reject('waiver retry',()=>r.waiveInterestAtRevision(uid,principalId,ym,'50001',edited.docVersion,'waiver-test','demo waiver'));
      await reject('waiver overage',()=>r.waiveInterestAtRevision(uid,principalId,ym,'400000',net.docVersion,'waiver-large','demo waiver'));

      await br.collectMonthlyPayment(uid,b,{amount:40,ym,mode:'Cash',txId:'repeat'});
      check('payment posted',(await borrower()).partialPayments[ym]===40);
      check('same payment replay',(await br.collectMonthlyPayment(uid,b,{amount:40,ym,mode:'Cash',txId:'repeat'})).status==='duplicate');
      await reject('conflicting replay',()=>br.collectMonthlyPayment(uid,b,{amount:41,ym,mode:'Cash',txId:'repeat'}));
      const correctionBorrower=await borrower();
      const interestReceipt=r.listReceipts({borrowers:[correctionBorrower]}).find(x=>x.id==='repeat');
      check('original receipt available',!!interestReceipt);
      await reject('missing revision',()=>r.correctReceiptAtRevision(uid,interestReceipt,30,'missing revision'));
      await reject('stale revision',()=>r.correctReceiptAtRevision(uid,{...interestReceipt,expectedDocVersion:correctionBorrower.docVersion-1},30,'stale revision'));
      check('stale correction leaves principal and history untouched',(await borrower()).docVersion===correctionBorrower.docVersion);
      const correction=await r.correctReceiptAtRevision(uid,{...interestReceipt,expectedDocVersion:correctionBorrower.docVersion},30,'correction');
      const corrected=await borrower();
      check('signed correction exact',correction.delta===-10 && correction.newAmount===30 && corrected.principal===correctionBorrower.principal);
      await reject('correction stale retry',()=>r.correctReceiptAtRevision(uid,{...interestReceipt,expectedDocVersion:correctionBorrower.docVersion},30,'retry'));
      window.id=await ud.addUdhaari(uid,{name:'Emulator credit',amount:100,givenDate:today});
      const pay=(amt,txId)=>ud.collectUdhaariReturn(uid,{id},amt,ym,{txId});
      await Promise.all([pay(10,'first'),pay(15,'second')]);
      check('concurrent repayments',(await paths.udhaariDoc(id).get()).data().paidAmount===25);
      await reject('account-wide payment ID',()=>pay(5,'repeat'));
      const row=(await paths.udhaariDoc(id).get()).data();
      const receipt=r.listReceipts({borrowers:[],udhaari:[{...row,id}]}).find(x=>x.id==='first');
      await r.correctReceipt(uid,receipt,12,'emulator correction');
      check('corrected balance',(await paths.udhaariDoc(id).get()).data().paidAmount===27);
      await c.addCashbookEntry(uid,{date:today,type:'in',amount:12,note:'emulator'});
      check('cashbook',(await paths.cashbook.get()).data().entries.length===1);
      await paths.borrowerDocs(bid).doc('attachment').set({data:'x'.repeat(150000)});
    }""")
    ctx.set_offline(True)
    page.evaluate("""async () => {
      const submit=()=>ud.collectUdhaariReturn(uid,{id},3,ym,{txId:'offline'});
      check('offline enqueue',(await submit()).status==='queued_offline');
      await submit();
      check('offline idempotency',(await q.getPendingTxList(uid,{strict:true})).length===1);
    }""")
    ctx.set_offline(False)
    page.evaluate("""async () => {
      check('reconnect',(await q.syncPendingQueue(uid)).synced===1);
      check('reconnected balance',(await paths.udhaariDoc(id).get()).data().paidAmount===30);
      await paths.appSettings.set({autoCashbookLink:true});
      await ud.topUpUdhaari(uid,{id},20,{date:today,mode:'Cash',txId:'topup',postCashbook:true});
      await ud.collectUdhaariReturn(uid,{id},5,ym,{txId:'linked'});
      const books=(await paths.cashbook.get()).data().entries;
      check('atomic linked outflow and inflow',books.length===3 && books[0].amount===5 && books[1].amount===20 && books[1].type==='out');
      await ud.collectUdhaariReturn(uid,{id},5,ym,{txId:'linked'});
      check('cashbook replay',(await paths.cashbook.get()).data().entries.length===3);
      await ud.updateUdhaari(uid,{id},{note:'verified'});
      const converted=await ud.convertUdhaariToBorrower(uid,{id},{rate:10,loanDate:today});
      check('conversion retained',!!(await paths.udhaariDoc(id).get()).data().convertedToBorrowerId);
      const backup=await v.performLiveBackup(uid);check('sealed multi-chunk backup',backup.cloudOk && backup.chunkCount>=2);
      const image=await v.loadLatestCloudBackup(uid);check('verified attachment',image.documents[0].doc.data.length===150000);
      // Real IndexedDB, Web Locks and origin-private file handles, without Android picker permissions.
      const device = await import('./src/data/device-backup.js');
      const account = await import('./src/data/account-image.js');
      const originalPicker = window.showDirectoryPicker;
      const key = "synthetic-device-passphrase";
      let deviceRaw;
      try {
        window.showDirectoryPicker = () => navigator.storage.getDirectory();
        device.startDeviceBackupScheduler({
          uid, canRun:()=>true, enabled:()=>true, pending:q.getPendingTxList,
          readImage:account.readAccountImage, serialize:account.stableJson,
          validate:v.verifyBackupPayload, hash:v.computeSha256Hex,
          encrypt:v.encryptBackupPayload, decrypt:v.decryptBackupPayload
        });
        const saved = await device.configureDeviceBackup(uid,key);
        check("verified device file",saved.status==="saved");
        let folder=await navigator.storage.getDirectory();
        for(const part of saved.path.slice(0,-1)) folder=await folder.getDirectoryHandle(part);
        const handle=await folder.getFileHandle(saved.path.at(-1));
        deviceRaw=await (await handle.getFile()).text();
        await reject("device wrong password",()=>v.decryptBackupPayload(deviceRaw,"incorrect-device-passphrase"));
        const recovered=await v.decryptBackupPayload(deviceRaw,key);
        check("complete device v4 image",recovered.ownerUid===uid && recovered.format===4 &&
          recovered.documents[0].doc.data.length===150000 &&
          account.stableJson(recovered)===account.stableJson(await account.readAccountImage(uid)));
        check("verified dedup",(await device.runDeviceBackup(uid,{force:true})).status==="unchanged");
        await device.disableDeviceBackup(uid);
        check("disable retains encrypted file",await (await handle.getFile()).text()===deviceRaw);
      } finally {
        device.stopDeviceBackupScheduler();
        window.showDirectoryPicker=originalPicker;
      }
      const recovery={ownerUid:uid,borrowers:[{id:bid,name:'Recovered',principal:10000,rate:2}]};
      const encrypted=(await v.encryptBackupPayload(recovery,"synthetic-passphrase")).jsonString;
      const restore=(file,key,confirm)=>v.restoreFromEncryptedText(uid,file,key,"",confirm);
      await reject("financial backup wrong key",()=>restore(encrypted,"unrelated-passphrase",()=>true));
      await reject("financial backup damaged file",()=>restore(encrypted.slice(0,-4),"synthetic-passphrase",()=>true));
      await reject("financial restore cancelled",()=>restore(encrypted,"synthetic-passphrase",()=>false));
      check("restore cancellation retains ledger",(await borrower()).name==="Emulator borrower");
      await restore(encrypted,"synthetic-passphrase",()=>true);
      const repeated=await v.restoreFromPayload(uid,recovery,"",()=>true);
      check("repeat restore preserves account",(await borrower()).name==="Recovered" && repeated.restoredBorrowers===0);
      check('restored name',(await borrower()).name==='Recovered');
      check('recovery retained',(await v.loadRecovery(uid)).borrowers.find(x=>x.id===bid).name==='Emulator borrower');
      let previewed=false;
      await reject("device restore cancelled",()=>restore(deviceRaw,key,(labels,payload)=>{
        previewed=labels.length>0 && payload.ownerUid===uid;
        return false;
      }));
      check("device preview leaves ledger unchanged",previewed && (await borrower()).name==="Recovered");
      const statement=await m.closeMonth(uid,ym);check('month closed',statement.closed);
      await reject('closed posting',async()=>br.collectMonthlyPayment(uid,await borrower(),{amount:1,ym,txId:'blocked'}));
      const logs=await paths.auditLogs.get();
      check('trusted transactional audit',logs.docs.some(d=>d.data().by===uid && d.data().recordedAt?.toMillis()>0));
    }""")
    print(json.dumps(page.evaluate("passed")), flush=True)
    browser.close()
server.shutdown()
