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
      window.fillLogin=()=>{document.querySelector("#aiAnswers input[type=password]").value=secret};
      window.verifyLogin = async grant => {
        await new Promise(done=>setTimeout(done,Math.max(0,grant.reauthAfter-Date.now()+120)));
        await user.reauthenticateWithCredential(firebase.auth.EmailAuthProvider.credential(email,secret));
        await user.getIdToken(true);
      };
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
      window.bid=await br.addBorrower(uid,{name:'Emulator borrower',principal:10000,rate:2,startYm:ym});
      window.borrower=async()=>({...(await paths.borrowerDoc(bid).get()).data(),id:bid});
      const b=await borrower();check('borrower created',b.principal===10000);
      const exercise=async()=>{
        const p=await import("./src/data/ai-plan.js");
        const ops=await import("./src/data/ai-operations.js");
        const ledger=await import("./src/core/store.js");
        const id=await br.addBorrower(uid,{name:"Synthetic interest",principal:10000,rate:2,startYm:ym});
        const load=async()=>({...(await paths.borrowerDoc(id).get()).data(),id});
        const record=await load();
        ledger.setState({borrowers:[record]});
        const session=crypto.randomUUID();
        const draft={ownerId:uid,sessionGeneration:session,ledgerRevision:await ops.liveRevision(uid),ledgerMonth:ym,amountPaise:"105",paymentMode:"UPI"};
        const plan=await p.preview(record,draft);
        const stale=await p.preview(record,draft);
        const devices=await import("./src/data/owner-lease.js");
        const prepare=()=>ops.prepareInterest(plan,()=>true);
        await reject("unregistered device",prepare);
        await devices.registerActiveSession(uid);
        const firstGrant=await prepare();
        const send=async (plan,g=firstGrant)=>{
          const token=await firebase.auth().currentUser.getIdToken();
          const res=await fetch("http://127.0.0.1:5001/demo-vyaj-security/us-central1/ledgerOperation",{
            method:"POST",headers:{"Content-Type":"application/json",Authorization:"Bearer "+token},
            body:JSON.stringify({data:{name:"confirmInterestV3",args:[plan,g.device,plan.planDigest,g.nonce],ym,requestId:plan.planId}})
          });
          const payload=await res.json();
          if(!res.ok)throw Error(payload.error.message);
          return payload.result;
        };
        await reject("fresh login required after preview",()=>send(plan));
        await verifyLogin(firstGrant);
        await devices.registerActiveSession(uid);
        await reject("session changed after preview",()=>send(plan));
        const grant=await prepare();
        await verifyLogin(grant);
        await reject("superseded authorization",()=>send(plan));
        await reject("forged nonce",()=>send(plan,{...grant,nonce:crypto.randomUUID()}));
        await reject("changed account on approved plan",()=>send({...plan,borrowerId:bid},grant));
        await reject("changed payment mode",()=>send({...plan,paymentMode:"Cash"},grant));
        const confirm=(verify=async()=>true)=>ops.confirmInterest(plan,plan.planDigest,session,()=>true,verify,grant);
        await reject("PIN rejected",()=>confirm(async()=>false));
        const first=confirm();
        await reject("concurrent tap",()=>confirm());
        check("V3 trusted receipt",await first===plan.planId);
        check("same-id server replay",(await send(plan,grant)).txId===plan.planId);
        const reordered=Object.fromEntries(Object.entries(plan).reverse());
        check("canonical replay",(await send(reordered,grant)).txId===plan.planId);
        const late={...stale,expiresAtMs:Date.now()-1};
        await reject("expired approval",()=>ops.prepareInterest(late,()=>true));
        await reject("different digest",()=>send({...plan,amountPaise:"205"},grant));
        await reject("cross owner",()=>send({...stale,ownerId:"another"}));
        await reject("stale ledger revision",()=>ops.prepareInterest(stale,()=>true));
        check("one payment effect",(await load()).partialPayments[ym]===1.05 && (await load()).paymentHistory.length===1);
        check("authoritative digest",(await ops.reconcile(uid,()=>true)).verified===1);

        // Two separately registered sessions race against one revision.
        const fresh=async()=>p.preview(await load(),{...draft,ledgerRevision:await ops.liveRevision(uid)});
        const a=await fresh(), b=await fresh();
        const ga=await ops.prepareInterest(a,()=>true);
        const deviceKey="vyaj_device_instance_id_v1";
        localStorage.setItem(deviceKey,"dev_"+crypto.randomUUID());
        await devices.registerActiveSession(uid);
        const gb=await ops.prepareInterest(b,()=>true);
        await verifyLogin(gb);
        const race=await Promise.allSettled([send(a,ga),send(b,gb)]);
        check("two sessions one revision one effect",race.filter(x=>x.status==="fulfilled").length===1 &&
              (await load()).paymentHistory.length===2 && (await load()).partialPayments[ym]===2.10);
        await devices.revokeDeviceSession(uid,gb.device);
        await reject("revoked session",async()=>ops.prepareInterest(await fresh(),()=>true));
        localStorage.setItem(deviceKey,ga.device);

        // Simulate a lost acknowledgement only after a successful callable response.
        const missing=await fresh();
        ledger.setState({borrowers:[await load()]});
        const g=await ops.prepareInterest(missing,()=>true);
        await verifyLogin(g);
        const transport=window.fetch;
        let lost=false;
        window.fetch=async(url,init)=>{
          const response=await transport(url,init);
          if(response.ok && String(url).endsWith("/ledgerOperation") && JSON.parse(init.body).data.name==="confirmInterestV3"){
            lost=true;
            throw new TypeError("lost response");
          }
          return response;
        };
        try{
          await reject("missing acknowledgement",()=>ops.confirmInterest(missing,missing.planDigest,session,()=>true,async()=>true,g));
        } finally { window.fetch=transport; }
        const journal=await import("./src/data/ai-journal.js");
        const state=async()=>(await journal.journal(uid)).rows.find(row=>row.idempotencyKey===missing.planId)?.status;
        check("lost response persisted unknown",lost && await state()==="unknown");
        check("authoritative recovery without replay",(await ops.reconcile(uid,()=>true)).unresolved===0 &&
          await state()==="committed" && (await load()).paymentHistory.length===3);
      };
      await exercise();
      const principalId=await br.addBorrower(uid,{name:'Dated principal',principal:50000,rate:10,startYm:'2026-01'});
      const getPrincipal=async()=>({...(await paths.borrowerDoc(principalId).get()).data(),id:principalId});
      await br.updateBorrower(uid,await getPrincipal(),{principal:45000});
      const f=await import('./src/core/ledger-v16.js'), edited=await getPrincipal();
      check('effective ₹4500',f.computeBorrowerLedger(edited,ym).monthlyInterest===4500);
      check('historical ₹5000',f.computeBorrowerLedger(edited,f.prevYm(ym)).monthlyInterest===5000);
      check('opening principal retained',edited.v17OpeningPrincipal===50000 && edited.originalPrincipal===50000);
      window.testPrincipalId=principalId;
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
      check('AI original receipt available',!!interestReceipt);
      await reject('AI missing revision',()=>r.correctReceiptAtRevision(uid,interestReceipt,30,'missing revision'));
      await reject('AI stale revision',()=>r.correctReceiptAtRevision(uid,{...interestReceipt,expectedDocVersion:correctionBorrower.docVersion-1},30,'stale revision'));
      check('stale AI correction leaves principal and history untouched',(await borrower()).docVersion===correctionBorrower.docVersion);
      const aiCorrection=await r.correctReceiptAtRevision(uid,{...interestReceipt,expectedDocVersion:correctionBorrower.docVersion},30,'AI correction');
      const corrected=await borrower();
      check('AI signed correction exact',aiCorrection.delta===-10 && aiCorrection.newAmount===30 && corrected.principal===correctionBorrower.principal);
      await reject('AI correction stale retry',()=>r.correctReceiptAtRevision(uid,{...interestReceipt,expectedDocVersion:correctionBorrower.docVersion},30,'retry'));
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
      const pin=await import("./src/features/security-pin.js");
      const salt=crypto.getRandomValues(new Uint8Array(16));
      const km=await crypto.subtle.importKey("raw",new TextEncoder().encode(uid+":2471"),"PBKDF2",false,["deriveBits"]);
      const bits=await crypto.subtle.deriveBits({name:"PBKDF2",salt,iterations:200000,hash:"SHA-256"},km,256);
      const hex=b=>Array.from(new Uint8Array(b),v=>v.toString(16).padStart(2,"0")).join("");
      localStorage.setItem("vyaj_aap_pin_enabled_v1:"+uid,"true");
      localStorage.setItem("vyaj_aap_pin_hash_v1:"+uid,"pbkdf2_v2:"+hex(salt)+":"+hex(bits));
      pin.markSessionUnlocked();
      const store=await import("./src/core/store.js"),ui=await import("./src/features/ai-next/entry.js");
      const key=await br.addBorrower(uid,{name:"Patel",principal:50000,rate:3,startYm:ym});
      window.uiRecord=async()=>({...(await paths.borrowerDoc(key).get({source:"server"})).data(),id:key});
      store.setState({borrowers:[await uiRecord()],activeYm:ym});
      const open=document.createElement("button");open.id="assistantOpen";document.body.append(open);
      ui.mountAssistant(uid,()=>{});
      open.click();
    }""")
    def submit_preview():
        page.locator(".ax form input").fill("Patel 500 vyaj jama kar")
        page.locator(".ax form button").click()
        page.locator(".ax-modes button").first.click()
        page.locator("#aiAnswers input[type=password]").wait_for(timeout=12000)
        page.evaluate("fillLogin()")
        page.locator("#aiAnswers button.ax-primary").click()
        page.locator("#vyajPinOverlay").wait_for(timeout=10000)
    submit_preview()
    page.keyboard.type("1111")
    page.wait_for_function("document.querySelector('#vyajPinOverlay')?.textContent.includes('चुकीचा PIN')")
    page.evaluate("""async()=>check("wrong PIN has no effect",!(await uiRecord()).paymentHistory?.length)""")
    page.keyboard.press("Escape")
    page.locator("#assistantOpen").click()
    submit_preview()
    page.keyboard.type("2471")
    page.wait_for_function("document.querySelector('#aiAnswers').textContent.includes('जमा झाली')",timeout=18000)
    page.evaluate("""async()=>{
      const ui=await import("./src/features/ai-next/entry.js");
      ui.unmountAssistant();
      document.querySelector("#assistantOpen").remove();
      const posted=await uiRecord();
      check("UI preview, password and PIN post exact interest",posted.partialPayments[ym]===500 && posted.paymentHistory.length===1);
      const books=(await paths.cashbook.get()).data().entries;
      check("AI linked cashbook",books.length===4 && books[0].amount===500);
      const logs=await paths.auditLogs.get();
      check("AI receipt audit",logs.docs.some(d=>d.data().source==="ai-v3" && d.data().txId===posted.paymentHistory[0].txId));
    }""")
    page.evaluate("""async()=>{
      const opsV2=await import("./src/data/ai-operations.js");
      const account=await br.addBorrower(uid,{name:"V2",principal:10000,rate:2,startYm:ym});
      const txId="vmop_collect_payment_"+account+"_"+ym+"_mzy000_1_abc001";
      const readV2=async()=>({...(await paths.borrowerDoc(account).get()).data(),id:account});
      await br.collectMonthlyPayment(uid,await readV2(),{txId,ym,amount:"10.15",mode:"Cash",recordedAt:today+"T12:00:00.000Z"});
      const oldKey="vyaj_mitra_op_journal_v2";
      const old={actionKind:"collect_payment",ownerId:uid,borrowerId:account,planDigest:"a".repeat(32),
         status:"unknown",idempotencyKey:txId,createdAtMs:Date.now(),updatedAtMs:Date.now()};
      for(const status of ["committed","unknown","queued"]){
        const raw=JSON.stringify([{...old,status}]);
        localStorage.setItem(oldKey,raw);
        const verdict=await opsV2.reconcile(uid,()=>true);
        check("server confirms legacy "+status,verdict.legacyMatched===1 && verdict.unresolved===0 && localStorage.getItem(oldKey)===raw);
      }
      localStorage.setItem(oldKey,JSON.stringify([{...old,receiptId:"different"}]));
      check("conflicting receipt unresolved",(await opsV2.reconcile(uid,()=>true)).unresolved===1);
      localStorage.setItem(oldKey,JSON.stringify([{...old,planDigest:"malformed"}]));
      check("invalid old digest fails closed",(await opsV2.reconcile(uid,()=>true)).unresolved===1);
      check("legacy lookup never replays",(await readV2()).paymentHistory.length===1);
      localStorage.setItem(oldKey,JSON.stringify([old]));
      const backup=await v.performLiveBackup(uid);check('sealed multi-chunk backup',backup.cloudOk && backup.chunkCount>=2);
      const image=await v.loadLatestCloudBackup(uid);check('verified attachment',image.documents[0].doc.data.length===150000);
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
      const plan=await import("./src/data/ai-plan.js"),ops=await import("./src/data/ai-operations.js");
      const beforeClose=await plan.preview(await uiRecord(),{
        ownerId:uid,sessionGeneration:crypto.randomUUID(),ledgerRevision:await ops.liveRevision(uid),
        ledgerMonth:ym,amountPaise:"1",paymentMode:"Bank"
      });
      const grant=await ops.prepareInterest(beforeClose,()=>true);
      await verifyLogin(grant);
      const statement=await m.closeMonth(uid,ym);check('month closed',statement.closed);
      const token=await firebase.auth().currentUser.getIdToken();
      const res=await fetch("http://127.0.0.1:5001/demo-vyaj-security/us-central1/ledgerOperation",{
        method:"POST",headers:{"Content-Type":"application/json",Authorization:"Bearer "+token},
        body:JSON.stringify({data:{name:"confirmInterestV3",args:[beforeClose,grant.device,beforeClose.planDigest,grant.nonce],
          ym,requestId:beforeClose.planId}})
      });
      check("month closed after approval blocks commit",!res.ok &&
        (await res.json()).error.status==="FAILED_PRECONDITION" && (await uiRecord()).paymentHistory.length===1);
      await reject('closed posting',async()=>br.collectMonthlyPayment(uid,await borrower(),{amount:1,ym,txId:'blocked'}));
      const logs=await paths.auditLogs.get();
      check('trusted transactional audit',logs.docs.some(d=>d.data().by===uid && d.data().recordedAt?.toMillis()>0));
    }""")
    page.evaluate("""async () => {
      const ai=await import("./src/data/ai-plan.js");
      const journal=await import("./src/data/ai-journal.js");
      const vault=await import("./src/data/ai-operations.js");
      const live=()=>true;
      const session=crypto.randomUUID();
      const fresh=async b=>ai.preview(b,{ownerId:uid,sessionGeneration:session,ledgerRevision:await vault.liveRevision(uid),
        ledgerMonth:ym,amountPaise:"105",paymentMode:"Cash"});
      const closed=await fresh(await getPrincipalForTest());
      await reject("AI archives are immutable",()=>vault.prepareInterest(closed,live));
      async function getPrincipalForTest(){return {...(await paths.borrowerDoc(testPrincipalId).get()).data(),id:testPrincipalId};}
      const op={...closed,status:"unknown"};
      const results=await Promise.allSettled([journal.reserve(op),journal.reserve(op)]);
      check("IndexedDB single reservation",results.filter(x=>x.status==="fulfilled").length===1);
      check("unresolved status survives reopen",(await journal.journal(uid)).rows.some(r=>r.idempotencyKey===op.planId&&r.status==="unknown"));
      const originalAdd=IDBObjectStore.prototype.add;
      const blocked={...op,idempotencyKey:crypto.randomUUID()};
      try {
        IDBObjectStore.prototype.add=()=>{throw new DOMException("Synthetic quota","QuotaExceededError")};
        await reject("full local storage rejects reservation",()=>journal.reserve(blocked));
      } finally { IDBObjectStore.prototype.add=originalAdd; }
      check("quota preserved pending records",(await journal.journal(uid)).rows.some(r=>r.idempotencyKey===op.planId));
      const key="vyaj_mitra_chat_sessions_v1:"+uid;
      const source=JSON.stringify([{id:"c1",messages:[{role:"user",text:"<img src=x>test",ts:123}]}]);
      localStorage.setItem(key,source);
      await journal.saveHistory(uid,"synthetic-secret",live);
      await journal.saveHistory(uid,"synthetic-secret",live);
      const chat=await journal.readHistory(uid,"synthetic-secret",live);
      check("history idempotent and original intact",chat.length===1&&chat[0].text==="<img src=x>test"&&localStorage.getItem(key)===source);
      await reject("wrong chat passphrase",()=>journal.readHistory(uid,"incorrect-key",live));
      await reject("owner isolation",()=>journal.readHistory(uid+"x","synthetic-secret",live));
    }""")
    page.add_style_tag(url=origin + "/css/ai-next.css")
    page.add_style_tag(content=".hidden{display:none!important} *{box-sizing:border-box}")
    page.evaluate("""async () => {
      const meta=document.createElement("meta");meta.name="viewport";meta.content="width=device-width,initial-scale=1";document.head.appendChild(meta);
      const store=await import("./src/core/store.js"),ui=await import("./src/features/ai-next/entry.js");
      const b={id:"p",name:"Patel",principal:50000,rate:3,startYm:ym,docVersion:1,partialPayments:{[ym]:600},
        paymentHistory:["p1","p2"].map((id,i)=>({id,txId:id,ym,amount:i?400:200,mode:"Cash",date:ym+"-01",type:"PARTIAL_INTEREST"}))};
      store.setState({borrowers:[b],activeYm:ym});
      const open=document.createElement("button");open.id="assistantOpen";document.body.append(open);
      ui.mountAssistant(uid,()=>{});
      ui.mountAssistant(uid,()=>{});
      open.click();
      check("one assistant",document.querySelectorAll("dialog.ax[open]").length===1);
    }""")
    page.set_default_timeout(7000)
    def send_ai(command):
        page.locator(".ax form input").fill(command)
        page.locator(".ax form button").click()
    for width,height in [(360,800),(412,915)]:
        page.set_viewport_size({"width":width,"height":height})
        send_ai("Patel ya month vyaj 500 maf kar")
        assert "व्याज माफी" in page.locator("#aiAnswers").inner_text()
        page.locator("#aiAnswers button.danger").last.click()
        send_ai("Patel ya month jama 100 kami kar")
        page.locator("#aiAnswers button").filter(has_text="p2").last.click()
        assert "₹400 → ₹300" in page.locator("#aiAnswers").inner_text()
        page.locator("#aiAnswers button.danger").last.click()
        send_ai("Patel 500 jama kar या मंच")
        assert page.locator("#aiAnswers .ax-modes").count()==1
        page.locator("#aiAnswers button.danger").last.click()
        send_ai("Patel ya month vyaj 500 maf kar ka?")
        assert page.locator("#aiAnswers button.danger").count()==0
    page.evaluate("check('mobile AI cancellation and exact receipt selection',true)")
    ctx.set_offline(True)
    send_ai("Patel pending months")
    assert "₹900" in page.locator("#aiAnswers").inner_text()
    send_ai("Patel 500 vyaj jama kar")
    page.locator(".ax-modes button").first.click()
    assert "थेट AI जमा बंद" in page.locator("#aiAnswers").inner_text()
    ctx.set_offline(False)
    page.evaluate("""async()=>{
      const store=await import("./src/core/store.js"),ui=await import("./src/features/ai-next/entry.js");
      check("offline cached answer and blocked write",true);
      const flags=await import("./src/core/feature-flags.js");
      const button=document.querySelector("#assistantOpen");
      flags.applyRemoteKillSwitches({killedFeatures:{aiNext:true}});
      check("kill switch closes assistant and retains ledger",button.hidden && !document.querySelector("dialog.ax[open]") &&
        store.getState().borrowers[0].id==="p" && (await uiRecord()).paymentHistory.length===1);
      flags.applyRemoteKillSwitches({killedFeatures:{}});
      button.click();
      check("reenable opens fresh session",!!document.querySelector("dialog.ax[open]"));
      const catalogue=await import("./src/features/ai-next/tools.js");
      const destinations=[];
      ui.mountAssistant(uid,screen=>destinations.push(screen));
      const choose=async (selector,label)=>{
        const target=[...document.querySelectorAll(selector)].find(b=>b.textContent===label);
        if(!target)throw new Error("Missing control "+label);
        target.click();
        await new Promise(resolve=>setTimeout(resolve,0));
      };
      for(const tool of catalogue.tools){
        button.click();
        await choose(".ax nav button","साधने");
        const back=new Promise(resolve=>window.addEventListener("popstate",resolve,{once:true}));
        await choose("#aiAnswers button",tool.label);
        await back;
        if(destinations.at(-1)!==tool.screen || document.querySelector("dialog.ax[open]"))throw Error(tool.name);
      }
      check("all 31 manual tool buttons route exactly once",destinations.length===31);
      button.click();
      const voice="Patel 500 vyaj jama kar";
      let stopped=false;
      window.SpeechRecognition=class {
        processLocally=false;
        start(){if(!this.processLocally)throw Error("network voice"); this.onresult({results:[[{transcript:voice}]]})}
        abort(){stopped=true}
      };
      await choose(".ax nav button","आवाज");
      const input=document.querySelector(".ax form input");
      check("local voice populates editable draft only",input.value===voice&&!document.querySelector(".ax-modes"));
      input.value="Patel 300 vyaj jama kar";
      input.dispatchEvent(new Event("input"));
      check("voice edit stops microphone",stopped && input.value.includes("300"));
      delete window.SpeechRecognition;
      await choose(".ax nav button","Doctor");
      check("doctor shows backup and PIN state",document.querySelector("#aiAnswers").textContent.includes("शेवटचा बॅकअप"));
      store.setState({user:{uid:"other"}});
      check("owner switch clears private UI",!document.querySelector("dialog.ax[open]")&&!document.querySelector("#aiAnswers").textContent);
      ui.unmountAssistant();
      check("unmount",!document.querySelector("dialog.ax"));
    }""")
    # A separate browser profile starts without any IndexedDB or localStorage data.
    archive=page.evaluate("""async()=>{
      const j=await import("./src/data/ai-journal.js");
      const raw=await j.exportAssistant(uid,"synthetic-secret",()=>true);
      check("encrypted file omits chat and identifiers",!raw.includes(uid)&&!raw.includes("<img"));
      return {uid,raw};
    }""")
    fresh=browser.new_context()
    fresh.route("**/*",route)
    recovery=fresh.new_page()
    recovery.goto(origin+"/harness")
    recovery.evaluate("""async ({uid,raw})=>{
      const j=await import("./src/data/ai-journal.js");
      const test=(ok,msg)=>{if(!ok)throw Error(msg)};
      const pass="synthetic-secret";
      const live=()=>true;
      const inspect=(owner=uid,key=pass,file=raw)=>j.inspectAssistant(owner,key,file,live);
      const rejects=async run=>{try{await run()}catch{return}throw Error("unexpected acceptance")};
      await rejects(()=>inspect(uid+"1"));
      await rejects(()=>inspect(uid,"another-secret"));
      const altered=JSON.parse(raw);
      altered.data=(altered.data[0]==="A"?"B":"A")+altered.data.slice(1);
      await rejects(()=>inspect(uid,pass,JSON.stringify(altered)));
      let active=true;
      const expired=await j.inspectAssistant(uid,pass,raw,()=>active);
      active=false;
      await rejects(()=>expired.restore());
      const staged=await inspect();
      test(staged.count===1 && staged.report.length>=1,"manifest counts");
      await rejects(()=>j.readHistory(uid,pass,live));
      test(await staged.restore()===1,"fresh restore");
      test((await j.readHistory(uid,pass,live))[0].text==="<img src=x>test","exact message");
      test((await j.journal(uid)).rows.length===0,"report must never become operations");
      test(await (await inspect()).restore()===0,"repeat import");
      const deletion=await j.reviewRemoval(uid,pass,live);
      await j.saveHistory(uid,pass,live,[{role:"user",text:"after review",ts:200}]);
      await deletion.remove();
      const left=await j.readHistory(uid,pass,live);
      test(left.length===1&&left[0].text==="after review","later chat must survive");
    }""",archive)
    fresh.close()
    page.evaluate("""()=>{
      check("fresh profile restore, owner, passphrase and ciphertext checks",true);
      check("preview cancellation, report isolation and repeated restore",true);
      check("reviewed removal preserves later chats",true);
    }""")
    second=ctx.new_page()
    second.goto(origin+"/harness")
    op=page.evaluate("""()=>({ownerId:uid,borrowerId:bid,idempotencyKey:crypto.randomUUID(),planDigest:"a".repeat(64)})""")
    race="""async op=>{
       const journal=await import("./src/data/ai-journal.js");
       window.attempt=journal.reserve(op).then(()=>true,()=>false);
    }"""
    second.evaluate(race,op)
    page.evaluate(race,op)
    assert sum(tab.evaluate("attempt") for tab in [page,second])==1
    second.reload()
    assert second.evaluate("""async op=>(await (await import("./src/data/ai-journal.js")).journal(op.ownerId)).rows.filter(
      r=>r.idempotencyKey===op.idempotencyKey && r.status==="unknown").length""",op)==1
    page.evaluate("check('two tabs reserve once and retain unknown on reload',true)")
    second.close()
    print(json.dumps(page.evaluate("passed")), flush=True)
    browser.close()
server.shutdown()
