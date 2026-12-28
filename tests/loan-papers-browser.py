"""Only loopback Firestore and synthetic data. Start with firebase emulators:exec --only firestore."""
import json
import os
import re
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from threading import Thread
from pathlib import Path
from urllib.request import Request, urlopen
from playwright.sync_api import sync_playwright

root = Path(__file__).resolve().parents[1]
class Quiet(SimpleHTTPRequestHandler):
    def log_message(self, *_args):
        pass

server = ThreadingHTTPServer(("127.0.0.1", 0), partial(Quiet, directory=str(root)))
Thread(target=server.serve_forever, daemon=True).start()
origin = f"http://127.0.0.1:{server.server_port}"
api = "http://127.0.0.1:8788/v1/projects/demo-vyaj-security/databases/(default)/documents/users/paper-test/borrowers/"
with sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path=os.environ.get("VYAJ_CHROME"), args=["--no-sandbox"])
    page = browser.new_page(viewport={"width":390,"height":844},is_mobile=True,has_touch=True)
    page.set_default_timeout(30000)
    page.route("**/*", lambda r: r.continue_() if r.request.url.startswith((origin+"/","http://127.0.0.1:8788/")) else r.abort())
    page.route(origin+"/fixture",lambda r:r.fulfill(content_type="text/html",body="""<!doctype html><meta name="viewport" content="width=device-width"><meta charset="utf-8"><link rel="stylesheet" href="/css/print-a4.css"><script src="/node_modules/firebase/firebase-app-compat.js"></script><script src="/node_modules/firebase/firebase-firestore-compat.js"></script><body></body>"""))
    page.on("pageerror",lambda e:print(e))
    page.goto(origin+"/fixture")
    bid = page.evaluate("crypto.randomUUID()")
    payload = {"fields":{"name":{"stringValue":"Test"},"originalPrincipal":{"integerValue":"50000"},"principal":{"integerValue":"45000"},"docVersion":{"integerValue":"1"},"rate":{"integerValue":"1"},"loanDate":{"stringValue":"2026-01-10"},"startYm":{"stringValue":"2026-01"}}}
    req = Request(api+bid, data=json.dumps(payload).encode(), method="PATCH",headers={"Authorization":"Bearer owner","Content-Type":"application/json"})
    urlopen(req,timeout=60).close()
    page.evaluate("""async bid=>{
      firebase.initializeApp({projectId:'demo-vyaj-security',apiKey:'demo',appId:'demo'});
      const user={uid:"paper-test"};
      firebase.auth=()=>({currentUser:user});
      const db=firebase.firestore();
      db.useEmulator('127.0.0.1',8788,{mockUserToken:{sub:user.uid}});
      const ref=db.doc('users/paper-test/borrowers/'+bid);
      window.read=async()=>JSON.stringify((await ref.get({source:"server"})).data());
      window.before=await read();
      const b={...JSON.parse(before),id:bid,address:"Mumbai",guarantor:"Ajay",extraGuarantors:"Jay"};
      window.store=await import('/src/core/store.js');
      store.setState({user,borrowers:[b],profile:{bizName:"Business",licenseNo:"L1",address:"Mumbai"}});
      window.initial=JSON.stringify(b);
      window.print=()=>window.printed=true;
      (await import('/src/features/loan-papers.js')).openLoanPapers(b);
    }""",bid)
    def act(k):
        page.locator(f'[data-paper="{k}"]').click()
    def fill(k,v):
        page.locator(f'[data-key="{k}"]').fill(v)
    act("all")
    act("person:1")
    assert page.locator('[data-key=surety]').input_value()=="Jay"
    assert page.locator('[data-key=amount]').input_value().startswith("50000")
    assert page.locator('[data-key=balance]').input_value().startswith("45000")
    for k,v in dict(amount="४००००.०१",place="Mumbai",age="30",work="Business",years="31",job="Service",phone="9876543210",residence="Kurla",cap="30000",until="2030-01-01",income="10000",relation="Friend",terms="Test",recipient="Test",received="Form 10",other="<img src=x>").items():
        fill(k,v)
    for k in ["mode","type","business"]:
        page.locator(f'[data-key="{k}"]').select_option(index=1 if k!="type" else 2)
    act("preview")
    assert page.locator(".lpPreview article").count()==13,page.locator(".lpStatus").inner_text()
    assert page.locator(".lpPreview img").count()==0
    assert not page.locator('.lpPreview [data-sheet-type="noc"]').count()
    page.evaluate("Object.defineProperty(navigator,'share',{value:async ({text})=>window.shared=text})")
    fill("place","KurlaNew")
    act("share")
    page.wait_for_function("window.shared?.includes('KurlaNew')")
    act("print")
    pdf=page.pdf(prefer_css_page_size=True)
    assert len(re.findall(rb"/Type\s*/Page\b",pdf))>=13
    act("save")
    page.locator('[data-paper="edit:0"]').wait_for()
    act("save")
    page.wait_for_function("!document.querySelector('.modal-card').inert")
    assert page.locator('[data-paper^="edit:"]').count()==1
    page.locator('input[type=file]').set_input_files({"name":"test.pdf","mimeType":"application/pdf","buffer":pdf})
    assert 250000 < len(pdf) <= 500000
    act("signed")
    page.locator('[data-paper="file:0"]').wait_for()
    with page.expect_download() as download:
        act("file:0")
    assert download.value.path().read_bytes()==pdf
    act("reset")
    assert page.locator('[data-key=amount]').input_value().startswith("50000")
    act("history")
    act("edit:0")
    assert page.locator('[data-key=amount]').input_value()=="40000.01"
    fill("amount","-1")
    act("preview")
    assert not page.locator(".lpPreview article").count()
    assert page.evaluate("""async()=>await read()===before && JSON.stringify(store.getState().borrowers[0])===initial""")
    assert page.evaluate("""async()=> (await (await import('/src/data/account-image.js')).readAccountImage('paper-test')).documents.filter(x=>x.borrowerId===store.getState().borrowers[0].id).length===2""")
    page.evaluate("store.setState({user:null})")
    assert page.locator(".lpGrid").count()==0
    print("PASS: 13 non-NOC documents, exact amounts, escaping, multi-surety, draft, dedupe, signed history, reset, validation, ledger isolation, backup, logout")
    browser.close()
server.shutdown()
