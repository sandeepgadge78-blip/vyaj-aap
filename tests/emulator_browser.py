import json, os, threading, uuid
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler
from functools import partial
from pathlib import Path
from playwright.sync_api import sync_playwright
repo=Path(__file__).resolve().parents[1]
sdk=Path(os.environ['VYAJ_TEST_SDK'])
class Quiet(SimpleHTTPRequestHandler):
    def log_message(self,*args): pass
srv=ThreadingHTTPServer(('127.0.0.1',0),partial(Quiet,directory=str(repo)))
threading.Thread(target=srv.serve_forever,daemon=True).start()
uid="demo-"+uuid.uuid4().hex
origin=f"http://127.0.0.1:{srv.server_port}"
with sync_playwright() as p:
    browser=p.chromium.launch(executable_path=os.environ.get('VYAJ_CHROME'),args=['--no-sandbox'])
    ctx=browser.new_context(service_workers="block",bypass_csp=True)
    def intercept(route):
        url=route.request.url
        if url.startswith(origin+"/") or url.startswith("http://127.0.0.1:8787/"): return route.continue_()
        file=url.split("/")[-1]; hdr={"Access-Control-Allow-Origin":"*"}
        if file in ["firebase-app-compat.js","firebase-firestore-compat.js"]:
            body=(sdk/file).read_text()
            if file=="firebase-firestore-compat.js":
                body+="\nfirebase.initializeApp({projectId:'demo-vyaj',apiKey:'demo',appId:'demo'});firebase.firestore().useEmulator('127.0.0.1',8787);"
            return route.fulfill(body=body,content_type="application/javascript",headers=hdr)
        if file=="firebase-auth-compat.js": return route.fulfill(body='firebase.auth=()=>({currentUser:{uid:'+json.dumps(uid)+'},onAuthStateChanged:f=>f(null)});',content_type="application/javascript",headers=hdr)
        if file=="firebase-messaging-compat.js": return route.fulfill(body='',content_type="application/javascript",headers=hdr)
        route.abort()
    ctx.route("**/*",intercept)
    page=ctx.new_page()
    errors=[]
    page.on("pageerror",lambda e:errors.append(str(e)))
    page.goto(origin+"/index.html")
    result=page.evaluate("""async uid=>{
      const stat=await import('./src/core/store.js'),{getUserPaths}=await import('./src/core/firebase.js'),
        br=await import('./src/data/borrowers-repo.js'),ud=await import('./src/data/udhaari-repo.js'),
        q=await import('./src/data/offline-queue.js'),v=await import('./src/data/backup-vault.js'),
        ctl=await import('./src/data/month-control.js'),r=await import('./src/data/receipt-book.js'),
        ui=await import('./src/features/ledger-controls.js'),{getIstCurrentYm,getIstTodayIso}=await import('./src/core/ledger-v16.js');
      const ym=getIstCurrentYm(),date=getIstTodayIso(),paths=getUserPaths(uid),check=(x,m)=>{if(!x)throw Error(m)};
      const b={id:'b',name:'नमुना',startYm:ym,originalPrincipal:10000,principal:10000,rate:2,docVersion:1};
      stat.setState({user:{uid},borrowers:[b]});
      await paths.borrowerDoc(b.id).set(b);
      await paths.borrowerDocs(b.id).doc('document').set({docName:'sample',payload:'x'.repeat(170000)});
      await br.collectMonthlyPayment(uid,b,{ym,amount:50,txId:'monthly',mode:'UPI'});
      const snap=async()=>({...((await paths.borrowerDoc('b').get()).data()),id:'b'});
      let live=await snap();
      check(live.partialPayments[ym]===50,'monthly collection');
      let [receipt]=r.listReceipts({borrowers:[live],udhaari:[]});
      let c=await r.correctReceipt(uid,receipt,60,'difference');
      check(c.balanceAfter===140,'balance after increased loan receipt: '+c.balanceAfter);
      live=await snap(); receipt=r.listReceipts({borrowers:[live],udhaari:[]}).find(x=>x.id==='monthly');
      c=await r.correctReceipt(uid,receipt,45,'refund');
      check(c.balanceAfter===155,'balance after reduced loan receipt');
      const u={id:'u',name:'sample',amount:100,givenYm:ym,paidAmount:0,payments:[]};
      await paths.udhaariDoc('u').set(u);
      await Promise.all([ud.collectUdhaariReturn(uid,u,30,ym,{txId:'p1'}),ud.collectUdhaariReturn(uid,u,40,ym,{txId:'p2'})]);
      check((await paths.udhaariDoc('u').get()).data().paidAmount===70,'concurrent returns');
      await q.enqueueOfflineTx({uid,action:'UDHAARI_RETURN',txId:'off1',payload:{udhaariId:'missing',payAmount:10,activeYm:ym}});
      check((await q.syncPendingQueue(uid)).failed===1,'missing row must stay queued');
      check((await q.getPendingTxList(uid)).length===1,'queue empty');
      await paths.udhaariDoc('missing').set({...u,id:'missing'});
      check((await q.syncPendingQueue(uid)).synced===1,'offline retry');
      const backup=await v.performLiveBackup(uid);check(backup.cloudOk && backup.chunkCount>=2,'verified chunks '+JSON.stringify(backup));
      const image=await v.loadLatestCloudBackup(uid);check(image.documents.length===1,'attachments');
      const trial=ui.inspectTrial(image,ym);check(trial.accounts.length===1,'trial count');
      const u2Id=await ud.addUdhaari(uid,{name:'उधारी चाचणी',amount:100,givenDate:date,mode:'UPI'});
      await ud.topUpUdhaari(uid,{id:u2Id,name:'उधारी चाचणी'},50,{date,mode:'Cash',txId:'br_top_1'});
      await ud.updateUdhaari(uid,{id:u2Id},{note:'एडिट'});
      const u2Live=(await paths.udhaariDoc(u2Id).get()).data();
      check(u2Live.amount===150 && u2Live.additions.length===1 && u2Live.note==='एडिट','udhaari topup & edit');
      const conv=await ud.convertUdhaariToBorrower(uid,{id:u2Id,name:'उधारी चाचणी'},{rate:2,loanDate:date});
      check(conv.status==='committed' && conv.principal===150,'udhaari convert');
      const close=await ctl.closeMonth(uid,ym);check(close.closed,'close');
      try{await ud.collectUdhaariReturn(uid,u,1,ym,{txId:'blocked'});throw Error('lock missing');}catch(e){check(e.message.includes('बंद'),'lock');}
      const res=await v.restoreFromPayload(uid,{borrowers:[{id:'test2',name:'test',rate:2,principal:1}]},"",()=>true);
      check(res.restoredBorrowers===1,'restore into emulator');
      stat.setState({user:{uid},borrowers:[await snap()],udhaari:[{...(await paths.udhaariDoc('u').get()).data(),id:'u'},{...(await paths.udhaariDoc(u2Id).get()).data(),id:u2Id}]});
      return {uid,ym,date,checks:'passed'};
    }""",uid)
    print(result,flush=True)
    for action,target in [('dailyLedger','#dailyLedger'),('statement','#monthStatement'),('trial','#restoreTrial')]:
        page.evaluate("document.querySelector('#menuOpenBtn').click()")
        page.locator(f'[data-dr="{action}"]').dispatch_event('click')
        assert page.locator(target).is_visible()
        if action=='dailyLedger':
            page.locator('[data-receipt]').first.dispatch_event('click')
            assert page.locator('#ledgerReceipt').is_visible()
        if action=='statement': page.locator('#msPrint').wait_for()
        if action=='trial':
            page.locator('#trialSource').select_option('cloud')
            page.locator('#trialRun').dispatch_event('click')
            page.get_by_text('सराव वहीतील ग्राहक').wait_for()
        page.evaluate("async()=>{(await import('./src/ui/dom-utils.js')).closeAllModals()}")
    page.evaluate("async()=>{(await import('./src/features/udhaari.js')).openUdhaariModal('pending')}")
    assert page.locator('#udhaariModal').is_visible()
    page.locator('#udToggleFormBtn').click()
    page.locator('#udInName').fill('sample')
    page.locator('[data-ud-dup-topup="u"]').wait_for()
    page.locator('[data-ud-passbook="u"]').click()
    assert page.locator('#udhaariPassbookModal').is_visible()
    page.locator('#udPbTopUpBtn').click()
    assert page.locator('#udhaariTopUpModal').is_visible()
    page.evaluate("async()=>{(await import('./src/ui/dom-utils.js')).closeAllModals()}")
    print("Menu, receipt, archived statement, restore trial and udhaari modals passed",flush=True)
    routes = {"new":"addBorrowerModal","preview":"interestPreviewModal","emi":"emiModal","cashbook":"cashbookModal",
              "health":"businessHealthModal","notifs":"smartNotifModal","customdash":"customDashboardModal",
              "analytics":"analyticsProModal","risk":"analyticsProModal","recovery":"recoveryQueueModal",
              "smsparse":"statementParserModal","guardian":"systemGuardianModal","backup":"backupVaultModal",
              "settings":"settingsModal","recycle":"recycleAuditModal","reminders":"remindersModal"}
    for width in [390,1280]:
        page.set_viewport_size({"width":width,"height":844})
        for action,target in routes.items():
            page.evaluate("document.querySelector('#menuOpenBtn').click()")
            page.locator(f'[data-dr="{action}"]').dispatch_event('click')
            page.locator('#'+target).wait_for(state="visible",timeout=6000)
            page.evaluate("async()=>{(await import('./src/ui/dom-utils.js')).closeAllModals()}")
        print(f"{len(routes)} drawer destinations opened at {width}px",flush=True)
    assert not errors, errors
    browser.close()
srv.shutdown()
