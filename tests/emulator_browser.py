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
        if url.startswith(origin+"/") or url.startswith("http://127.0.0.1:8788/"): return route.continue_()
        file=url.split("/")[-1]; hdr={"Access-Control-Allow-Origin":"*"}
        if file in ["firebase-app-compat.js","firebase-firestore-compat.js"]:
            body=(sdk/file).read_text()
            if file=="firebase-firestore-compat.js":
                body+="\nfirebase.initializeApp({projectId:'demo-vyaj',apiKey:'demo',appId:'demo'});firebase.firestore().useEmulator('127.0.0.1',8788);"
            return route.fulfill(body=body,content_type="application/javascript",headers=hdr)
        if file=="firebase-auth-compat.js": return route.fulfill(body='firebase.auth=()=>({currentUser:{uid:'+json.dumps(uid)+'},onAuthStateChanged:f=>f(null)});',content_type="application/javascript",headers=hdr)
        if file=="firebase-messaging-compat.js": return route.fulfill(body='',content_type="application/javascript",headers=hdr)
        route.abort()
    ctx.route("**/*",intercept)
    # Isolate worker/cache checks from the live store subscription and network.
    probe=ctx.new_page()
    probe.route(origin+"/worker-probe",lambda r:r.fulfill(content_type="text/html",body="<title>Probe</title>"))
    probe.goto(origin+"/worker-probe")
    stats=probe.evaluate("""async () => {
      const batches=[];
      let responses=0;
      window.Worker=class extends Worker {
        constructor(...args){
          super(...args);
          this.addEventListener('message',()=>responses++);
        }
        postMessage(msg,...args){
          if(msg.type==='FULL_LEDGERS') batches.push(msg.borrowers.length);
          super.postMessage(msg,...args);
        }
      };
      const store=await import('./src/core/store.js');
      const background=await import('./src/core/background.js');
      const ym='2026-06';
      const borrowers=Array.from({length:129},(_,i)=>({id:'sample_'+i,name:'Test',principal:10000+i,
        rate:2,startYm:'2025-03',partialPayments:{'2025-05':12.34}}));
      store.resetStoreForUser({uid:'first'});
      store.setState({activeYm:ym,borrowers});
      const encode=v=>JSON.stringify(v,(_,x)=>typeof x==='bigint'?x.toString()+'n':x);
      const check=async()=>{
        await store.prepareMonthLedgers();
        const actual=store.getUnifiedMonthReport();
        if(encode(actual)!==encode(store.buildMonthReport(store.getState(),ym))) throw Error('Ledger drift');
        return actual;
      };
      const first=await check();
      const next=structuredClone(borrowers);
      next[5].partialPayments[ym]=99.99;
      store.setState({borrowers:next});
      const second=await check();
      if(first.rows[4].ledger!==second.rows[4].ledger || first.rows[5].ledger===second.rows[5].ledger)
        throw Error('Wrong incremental invalidation');
      if(batches.join()!=='64,64,1,1' || responses!==4) throw Error('Worker batches '+batches+' replies '+responses);
      store.setState({activeYm:'2026-07'});
      const old=store.prepareMonthLedgers();
      store.resetStoreForUser({uid:'second'});
      await old;
      if(store.getUnifiedMonthReport().rows.length) throw Error('Stale owner');
      const payload={z:borrowers,a:'रक्कम',nested:{b:1,a:2}};
      const count=responses;
      if(await background.serializeBackup(payload)!==background.stableJson(payload)) throw Error('Backup order');
      if(await background.serializeBackup(payload,false)!==JSON.stringify(payload)) throw Error('Backup bytes');
      const src=document.createElement('canvas');
      src.width=2;src.height=1;
      const context=src.getContext('2d');
      context.fillStyle='#505050';context.fillRect(0,0,1,1);
      const reader=await import('./src/case-files/reader.mjs');
      const out=await reader.preprocessForOcr(src);
      const data=out.getContext('2d').getImageData(10,10,2,1).data;
      if(data[0]!==62 || data[4]!==255 || responses-count!==3) throw Error('OCR or backup worker fallback');
      return {batches, responses};
    }""")
    print("Worker parity, incremental edit, owner switch, backup and OCR passed",stats,flush=True)
    probe.close()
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
      const local=v.getLocalSnapshots(uid)[0];
      check(local?.sealedLocal && !local.borrowers && !local.documents,'local backup encrypted');
      check((await v.openSnapshot(uid,local)).documents.length===1,'snapshot decrypt');
      const image=await v.loadLatestCloudBackup(uid);check(image.documents.length===1,'attachments');
      const trial=ui.inspectTrial(image,ym);check(trial.accounts.length===1,'trial count');
      const u2Id=await ud.addUdhaari(uid,{name:'उधारी चाचणी',amount:100,givenDate:date,mode:'UPI'});
      await ud.topUpUdhaari(uid,{id:u2Id,name:'उधारी चाचणी'},50,{date,mode:'Cash',txId:'br_top_1'});
      await ud.updateUdhaari(uid,{id:u2Id},{note:'एडिट'});
      const u2Live=(await paths.udhaariDoc(u2Id).get()).data();
      check(u2Live.amount===150 && u2Live.additions.length===1 && u2Live.note==='एडिट','udhaari topup & edit');
      const conv=await ud.convertUdhaariToBorrower(uid,{id:u2Id,name:'उधारी चाचणी'},{rate:2,loanDate:date});
      check(conv.status==='committed' && conv.principal===150,'udhaari convert');
      const bFc={id:'b_fc',name:'फोरक्लोजर नमुना',startYm:ym,originalPrincipal:10000,principal:10000,rate:2,docVersion:1,v16AdvanceWallet:{balance:100,balancePaise:'10000',transactions:[]}};
      await paths.borrowerDoc('b_fc').set(bFc);
      stat.setState({user:{uid},activeYm:ym,borrowers:[await snap(),bFc]});
      return {uid,ym,date,u2Id,checks:'phase1_passed'};
    }""",uid)
    print(result,flush=True)
    ym_cur=result['ym']
    target_fc_date=f"{ym_cur}-02" if result['date'].endswith("-01") else f"{ym_cur}-01"

    # Test openConfirmDialog inner-card click vs backdrop click resolution
    page.evaluate("()=>{window.__dlgRes=null;import('./src/ui/dom-utils.js').then(m=>m.openConfirmDialog({title:'Backdrop Test',message:'Inner vs Outer'}).then(v=>{window.__dlgRes=v;}));}")
    page.locator('#vyajConfirmDialog .modal-card h3').wait_for()
    page.locator('#vyajConfirmDialog .modal-card h3').click()
    assert page.locator('#vyajConfirmDialog').is_visible()
    assert page.evaluate("window.__dlgRes") is None
    page.locator('#vyajConfirmDialog').click(position={'x':2,'y':2})
    page.locator('#vyajConfirmDialog').wait_for(state='hidden')
    assert page.evaluate("window.__dlgRes") is False

    # Quick Collect preserves draft amount across search filter re-renders (while month is open)
    page.evaluate("document.querySelector('#menuOpenBtn').click()")
    page.locator('[data-dr="qpay"]').dispatch_event('click')
    assert page.locator('#quickCollectModal').is_visible()
    page.locator('[data-qc-inp="b_fc"]').fill('345')
    page.locator('#qcSearch').fill('zzzzz')
    assert page.locator('[data-qc-inp="b_fc"]').count()==0
    page.locator('#qcSearch').fill('')
    assert page.locator('[data-qc-inp="b_fc"]').input_value()=='345'
    page.locator('#qcCloseBtn').click()
    page.locator('#quickCollectModal').wait_for(state='hidden')

    # Foreclosure preserves draft note on date change and closes account + clears wallet (while month is open)
    page.evaluate("async()=>{const {getState}=await import('./src/core/store.js'),{openForeclosureModal}=await import('./src/features/foreclosure.js');openForeclosureModal(getState().borrowers.find(x=>x.id==='b_fc'));}")
    assert page.locator('#foreclosureModal').is_visible()
    page.locator('#fcNoteInp').fill('कस्टम सेटलमेंट')
    page.locator('#fcDateInp').fill(target_fc_date)
    assert page.locator('#fcNoteInp').input_value()=='कस्टम सेटलमेंट'
    page.locator('#fcConfirmCloseBtn').click()
    page.locator('#vyajConfirmDialog').wait_for()
    page.locator('#vcdOkBtn').click()
    page.get_by_text('खाते सुरक्षित बंद झाले').wait_for()
    page.locator('#foreclosureModal').wait_for(state='hidden')
    fc_check=page.evaluate("""async()=>{
      const {getState}=await import('./src/core/store.js'),{getUserPaths}=await import('./src/core/firebase.js');
      const d=(await getUserPaths(getState().user.uid).borrowerDoc('b_fc').get()).data();
      return {status:d.accountStatus,date:d.settlement?.date,walletPaise:d.v16AdvanceWallet?.balancePaise};
    }""")
    assert fc_check['status']=='closed' and fc_check['date']==target_fc_date and fc_check['walletPaise']=='0', fc_check

    # Phase 2: Close month, verify closed-month locks (Udhaari return + Foreclosure), and restore into emulator
    phase2=page.evaluate("""async info=>{
      const stat=await import('./src/core/store.js'),{getUserPaths}=await import('./src/core/firebase.js'),
        br=await import('./src/data/borrowers-repo.js'),ud=await import('./src/data/udhaari-repo.js'),
        v=await import('./src/data/backup-vault.js'),ctl=await import('./src/data/month-control.js');
      const {uid,ym,date,u2Id}=info,paths=getUserPaths(uid),check=(x,m)=>{if(!x)throw Error(m)};
      const snap=async()=>({...((await paths.borrowerDoc('b').get()).data()),id:'b'});
      const close=await ctl.closeMonth(uid,ym);check(close.closed,'close');
      const u={id:'u',name:'sample'};
      try{await ud.collectUdhaariReturn(uid,u,1,ym,{txId:'blocked'});throw Error('lock missing');}catch(e){check(e.message.includes('बंद'),'udhaari lock');}
      try{await br.closeAccount(uid,await snap(),10000,'closed lock','',{date});throw Error('close lock missing');}catch(e){check(e.message.includes('बंद'),'closeAccount lock');}
      const res=await v.restoreFromPayload(uid,{borrowers:[{id:'test2',name:'test',rate:2,principal:1}]},"",()=>true);
      check(res.restoredBorrowers===1,'restore into emulator');
      stat.setState({user:{uid},borrowers:[await snap()],udhaari:[{...(await paths.udhaariDoc('u').get()).data(),id:'u'},{...(await paths.udhaariDoc(u2Id).get()).data(),id:u2Id}]});
      return {checks:'phase2_passed'};
    }""",result)
    print(phase2,flush=True)
    for action,target in [('dailyLedger','#dailyLedger'),('statement','#monthStatement'),('trial','#restoreTrial')]:
        page.evaluate("document.querySelector('#menuOpenBtn').click()")
        page.locator(f'[data-dr="{action}"]').dispatch_event('click')
        page.locator(target).wait_for(state='visible', timeout=5000)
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

    # System Guardian tab switching without runtime errors
    page.evaluate("async()=>{const {openSystemGuardianModal}=await import('./src/features/tools-suite.js');openSystemGuardianModal(null,'errors');}")
    assert page.locator('#systemGuardianModal').is_visible()
    for tab,marker in [('timemachine','#tmDateInp'),('compare','#vcCaptureBtn'),('tests','#gdSyncQueueBtn'),('crashlogs','#gdCopyErrBtn'),('sysinfo','#gdSysAuditBtn')]:
        page.locator(f'[data-gdtab="{tab}"]').click()
        page.locator(marker).wait_for()
    page.locator('#gdCloseBtn').click()
    page.locator('#systemGuardianModal').wait_for(state='hidden')

    print("Menu, receipt, archived statement, restore trial, udhaari, confirm backdrop, quick collect, foreclosure and guardian modals passed",flush=True)
    routes = {"new":"addBorrowerModal","preview":"interestPreviewModal","emi":"emiModal","cashbook":"cashbookModal",
              "health":"businessHealthModal","notifs":"smartNotifModal","customdash":"customDashboardModal",
              "analytics":"analyticsProModal","risk":"analyticsProModal","recovery":"recoveryQueueModal",
              "smsparse":"statementParserModal","guardian":"systemGuardianModal","backup":"backupVaultModal",
              "settings":"settingsModal","recycle":"recycleAuditModal","reminders":"remindersModal"}
    for width in [390,1280]:
        page.set_viewport_size({"width":width,"height":844})
        assert page.locator("#assistantOpen, #headerVyajMitraBtn, dialog.ax").count() == 0
        for control in ("headerPrivacyBtn", "headerVoiceBtn", "headerBellBtn"):
            assert page.locator("#"+control).count() == 1
        for action,target in routes.items():
            page.evaluate("document.querySelector('#menuOpenBtn').click()")
            page.locator(f'[data-dr="{action}"]').dispatch_event('click')
            page.locator('#'+target).wait_for(state="visible",timeout=6000)
            page.evaluate("async()=>{(await import('./src/ui/dom-utils.js')).closeAllModals()}")
        print(f"{len(routes)} drawer destinations opened at {width}px",flush=True)

    # Weekly mobile encrypted backup reminder banner, prompt modal & snooze flow
    assert page.locator('#dashWeeklyBackupStrip').is_visible() or page.locator('#dashWeeklyBackupStrip').count()==1
    page.locator('#dashWeeklyEncBtn').dispatch_event('click')
    assert page.locator('#weeklyBackupPromptModal').is_visible()
    page.locator('#wkBvCloseBtn').dispatch_event('click')
    page.locator('#weeklyBackupPromptModal').wait_for(state='hidden')
    page.locator('#dashWeeklyDismissBtn').dispatch_event('click')
    assert page.locator('#dashWeeklyBackupStrip').count()==0
    wk_res=page.evaluate("""async()=>{
      const bv=await import('./src/data/backup-vault.js');
      await bv.exportEncryptedBackupFile('pass123456');
      return bv.getWeeklyBackupReminderState();
    }""")
    assert wk_res['due'] is False and wk_res['daysSince']==0, wk_res
    print("Weekly mobile backup reminder, prompt modal, snooze & encrypted export tracking passed",flush=True)

    # 200-borrower UI DOM render & phonetic search benchmark at 390px and 1280px
    for width in [390,1280]:
        page.set_viewport_size({"width":width,"height":844})
        bench=page.evaluate("""async()=>{
          const stat=await import('./src/core/store.js');
          const {renderBorrowersSection}=await import('./src/features/borrowers.js');
          const {getIstCurrentYm}=await import('./src/core/ledger-v16.js');
          const ym=getIstCurrentYm();
          const list=Array.from({length:200},(_,i)=>({
            id:'perf_'+i,
            name:i%2===0?'राजेश पाटील '+i:'अजय देशमुख '+i,
            mobile:'98765'+String(10000+i),
            principal:50000+(i%10)*1000,
            originalPrincipal:50000,
            rate:2+(i%3),
            startYm:ym,
            loanDate:ym+'-01',
            accountStatus:'active',
            partialPayments:{},
            paymentHistory:[]
          }));
          stat.setState({borrowers:list,filters:{search:'',status:'all',job:'all',account:'active'},activeYm:ym});
          const root=document.getElementById('borrowersRoot');
          const t0=performance.now();
          renderBorrowersSection(root,true);
          const renderMs=Math.round((performance.now()-t0)*100)/100;
          const totalCards=root.querySelectorAll('#vyajBorrowersList > *').length;
          const inp=root.querySelector('#vyajSearchInput');
          const t1=performance.now();
          inp.value='patil';
          inp.dispatchEvent(new Event('input',{bubbles:true}));
          while (root.querySelectorAll('#vyajBorrowersList > *').length !== 100 && (performance.now() - t1) < 1500) {
            await new Promise(r => setTimeout(r, 16));
          }
          const searchMs=Math.round((performance.now()-t1)*100)/100;
          const filteredCards=root.querySelectorAll('#vyajBorrowersList > *').length;
          const mounted = [...root.querySelectorAll('#vyajBorrowersList article[data-card-id]')];
          const matching = mounted.every(card => Number(card.dataset.cardId.split('_')[1]) % 2 === 0);
          return {renderMs,searchMs,totalCards,filteredCards,mounted:mounted.length,matching};
        }""")
        print(f"200-borrower UI benchmark @{width}px:",bench,flush=True)
        assert bench['renderMs']<2500 and bench['searchMs']<1000,bench
        assert bench['totalCards']>=200 and bench['filteredCards']==100,bench
        assert 0 < bench['mounted'] < 35 and bench['matching'],bench
    # Compare exact interest, fees and privacy against a deterministic historical ledger.
    page.evaluate("""async()=>{
      const store=await import('./src/core/store.js');
      const {toPaise,formatPaiseInr,formatRupeesInr}=await import('./src/core/ledger-v16.js');
      const row={id:'fee',name:'Test',rate:2,principal:10000,originalPrincipal:10000,
        startYm:'2024-01',interestDay:1,lateFeePerDay:1};
      const flush=()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
      store.setState({activeYm:'2024-02',borrowers:[row]});
      store.updateUi({hideAmounts:false});
      await flush();
      const {summary:s}=store.getUnifiedMonthReport();
      if (!document.querySelector('.month-hero-sub') || document.querySelector('.overview-heading') ||
          !document.querySelector('#dashExcelBtn.success') || !document.querySelector('#dashTodaySummaryBtn.purple'))
        throw Error('Original dashboard controls missing');
      const total=document.querySelector('#pendingInterestTotal');
      const fee=document.querySelector('#pendingFeeSummary');
      if (!s.lateFeeTotal || !fee || !fee.textContent.includes(formatRupeesInr(s.totalPending))
        || total.textContent!==formatPaiseInr(toPaise(s.currentPending)+toPaise(s.pastPending)))
        throw Error('Incorrect interest or fee summary');
      const parts=[...document.querySelectorAll('#dashCurPendTile .ring-txt,#dashPastPendTile .ring-txt')];
      if(parts.reduce((n,x)=>n+parseInt(x.textContent),0)!==100) throw Error('Incorrect pending split');
      store.updateUi({hideAmounts:true});
      await flush();
      if (/₹[0-9]/.test(Array.from(document.querySelectorAll('.month-hero-card,#pendingInterestTotal,#pendingFeeSummary')).map(x=>x.textContent).join(' '))) throw Error('Privacy leak');
      store.updateUi({hideAmounts:false});
      await flush();
    }""")
    page.evaluate("""async uid=>{
      const q=await import('./src/data/offline-queue.js'),ui=await import('./src/ui/dom-utils.js');
      const calls=[];
      q.registerOfflineHandler('ORDER_TEST',async p=>{
        calls.push(p.txId);
        if(p.txId==='first')throw Error('permission-denied');
        return {status:'committed'};
      });
      for(const txId of ['first','second'])await q.enqueueOfflineTx({uid,txId,action:'ORDER_TEST',payload:{borrowerId:'a'}});
      await q.syncPendingQueue(uid);
      await q.syncPendingQueue(uid);
      if(calls.join(',')!=='first')throw Error('queue order '+calls);
      const depth=history.length;
      for(let i=0;i<3;i++){ui.openModal('testBack','test');ui.closeModal('testBack')}
      if(history.length!==depth)throw Error('history growth');
    }""",uid)
    # Pre-upgrade manifests must be visible alongside legacy slots without another upload.
    page.set_viewport_size({"width":390,"height":844})
    page.evaluate("""async uid=>{
      const store=await import('./src/core/store.js');
      const repo=await import('./src/data/cases-repo.js');
      const cases=await import('./src/features/cases.js');
      store.setState({user:{uid}});
      document.getElementById('appShell').classList.remove('hidden');
      const uploadedAt=new Date().toISOString();
      await repo.saveCourtCase(uid,{id:'old-packet',borrowerName:'Synthetic Party',caseType:'civil',
        caseFiles:[{sha256:'a'.repeat(64),fileName:'Archive.pdf',pageSubDocIds:['example'],uploadedAt,
          fields:{},source:{},tags:['Plaint','Plaint','Form 10','Judgment']}],
        courtDocs:[{slot:'custom',fileName:'Legacy.jpg',label:'Existing photo',mimeType:'image/jpeg',uploadedAt}]});
      await cases.openCourtCasesModal();
    }""",uid)
    page.locator('[data-c-toggle="old-packet"]').click()
    page.locator('[data-ic-tab="docs"]').click()
    assert page.locator('[data-import-open]').count()==3
    assert page.locator('[data-cdoc-list] [data-cdoc-item]').count()==4
    page.locator('[data-cdoc-search]').fill('judgment')
    assert page.locator('[data-cdoc-item]:visible').count()==1
    page.locator('[data-import-edit]:visible').click()
    page.locator('#importTitle').fill('Signed decision')
    page.locator('#importSave').click()
    page.get_by_text('Signed decision',exact=True).wait_for()
    persisted=page.evaluate("""async uid=>{
      const repo=await import('./src/data/cases-repo.js');
      const c=(await repo.listCourtCases(uid)).find(x=>x.id==='old-packet');
      return [c.caseFiles[0].edits['4'].title,c.caseFiles[0].pageSubDocIds,c.courtDocs.length];
    }""",uid)
    assert persisted==['Signed decision',['example'],1],persisted
    assert not errors, errors
    browser.close()
srv.shutdown()
