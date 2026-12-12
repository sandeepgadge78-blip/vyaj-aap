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
      const user = (await firebase.auth().signInAnonymously()).user;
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
        const confirm=()=>ops.confirmInterest(plan,plan.planDigest,session,()=>true,async()=>true);
        await reject("PIN rejected",()=>ops.confirmInterest(plan,plan.planDigest,session,()=>true,async()=>false));
        const first=confirm();
        await reject("concurrent tap",confirm);
        check("V3 trusted receipt",await first===plan.planId);
        const send=async plan=>{
          const token=await firebase.auth().currentUser.getIdToken();
          const res=await fetch("http://127.0.0.1:5001/demo-vyaj-security/us-central1/ledgerOperation",{
            method:"POST",headers:{"Content-Type":"application/json",Authorization:"Bearer "+token},
            body:JSON.stringify({data:{name:"confirmInterestV3",args:[plan,plan.planDigest],ym,requestId:plan.planId}})
          });
          if(!res.ok)throw Error("Declined");
          return (await res.json()).result;
        };
        check("same-id server replay",(await send(plan)).txId===plan.planId);
        const reordered=Object.fromEntries(Object.entries(plan).reverse());
        check("canonical replay",(await send(reordered)).txId===plan.planId);
        const late={...stale,expiresAtMs:Date.now()-1};
        await reject("expired approval",()=>send(late));
        await reject("different digest",()=>send({...plan,amountPaise:"205"}));
        await reject("cross owner",()=>send({...stale,ownerId:"another"}));
        await reject("stale ledger revision",()=>send(stale));
        check("one payment effect",(await load()).partialPayments[ym]===1.05 && (await load()).paymentHistory.length===1);
        check("authoritative digest",(await ops.reconcile(uid,()=>true)).verified===1);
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
      const backup=await v.performLiveBackup(uid);check('sealed multi-chunk backup',backup.cloudOk && backup.chunkCount>=2);
      const image=await v.loadLatestCloudBackup(uid);check('verified attachment',image.documents[0].doc.data.length===150000);
      await v.restoreFromPayload(uid,{ownerUid:uid,borrowers:[{id:bid,name:'Recovered',principal:10000,rate:2}]},"",()=>true);
      check('restored name',(await borrower()).name==='Recovered');
      check('recovery retained',(await v.loadRecovery(uid)).borrowers.find(x=>x.id===bid).name==='Emulator borrower');
      const statement=await m.closeMonth(uid,ym);check('month closed',statement.closed);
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
      const token=await firebase.auth().currentUser.getIdToken();
      const send=async p=>{
        const res=await fetch("http://127.0.0.1:5001/demo-vyaj-security/us-central1/ledgerOperation",{
          method:"POST",headers:{"Content-Type":"application/json",Authorization:"Bearer "+token},
          body:JSON.stringify({data:{name:"confirmInterestV3",args:[p,p.planDigest],ym:p.ledgerMonth,requestId:p.planId}})
        });
        if(!res.ok)throw Error("Declined");
        return (await res.json()).result;
      };
      const fresh=async b=>ai.preview(b,{ownerId:uid,sessionGeneration:session,ledgerRevision:await vault.liveRevision(uid),
        ledgerMonth:ym,amountPaise:"105",paymentMode:"Cash"});
      const closed=await fresh(await getPrincipalForTest());
      await reject("AI archives are immutable",()=>send(closed));
      async function getPrincipalForTest(){return {...(await paths.borrowerDoc(testPrincipalId).get()).data(),id:testPrincipalId};}
      const op={...closed,status:"unknown"};
      const results=await Promise.allSettled([journal.reserve(op),journal.reserve(op)]);
      check("IndexedDB single reservation",results.filter(x=>x.status==="fulfilled").length===1);
      check("unresolved status survives reopen",(await journal.journal(uid)).rows.some(r=>r.idempotencyKey===op.planId&&r.status==="unknown"));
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
      store.setState({user:{uid:"other"}});
      check("owner switch clears private UI",!document.querySelector("dialog.ax[open]")&&!document.querySelector("#aiAnswers").textContent);
      ui.unmountAssistant();
      check("unmount",!document.querySelector("dialog.ax"));
    }""")
    print(json.dumps(page.evaluate("passed")), flush=True)
    browser.close()
server.shutdown()
