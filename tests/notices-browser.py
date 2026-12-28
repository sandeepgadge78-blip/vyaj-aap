"""Synthetic account only. Exercise notice editing, print, vault and lock transitions."""
import re
from datetime import datetime, timezone
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread
import subprocess
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
class Handler(SimpleHTTPRequestHandler):
    def log_message(self, *_args):
        pass

server = ThreadingHTTPServer(("127.0.0.1", 0), partial(Handler, directory=str(ROOT)))
Thread(target=server.serve_forever, daemon=True).start()
base = f"http://127.0.0.1:{server.server_port}"
try:
    with sync_playwright() as pw, TemporaryDirectory() as temp:
        browser=pw.chromium.launch(args=['--no-sandbox'])
        page=browser.new_page(viewport={"width":360,"height":800},is_mobile=True,has_touch=True)
        page.set_default_timeout(3500)
        page.on("pageerror",lambda e:print("ERROR",e))
        page.route(f"{base}/test",lambda route:route.fulfill(content_type='text/html',body='<meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/css/design-system.css"><link rel="stylesheet" href="/css/print-a4.css"><body><main class="container"><div id="dashboardRoot"></div></main><div id="printArea"></div></body>'))
        page.goto(base+'/test')
        page.clock.set_fixed_time(datetime(2026,12,27,10,0,tzinfo=timezone.utc))
        page.evaluate("""async ()=>{
          window.firebase={apps:[{}],app:()=>({}),auth:()=>({currentUser:{uid:"testing"}}),firestore:()=>({})};
          const s=window.store=await import('/src/core/store.js');
          s.setState({user:{uid:"testing"},borrowers:[{id:'abc',name:'Test',principal:10000,rate:2,guarantor:'G',startYm:'2026-08'}]});
          window.api=await import('/src/features/notices.js');const dash=await import('/src/features/dashboard.js');
          for(let i=0;i<2;i++)dash.renderDashboard(document.querySelector('#dashboardRoot'),{onOpenNotices:()=>api.openNotices()},true);
          window.print=()=>window.printed=true;
        }""")
        for width in (320, 360, 412, 768):
            page.set_viewport_size({"width":width,"height":800})
            assert page.locator("#noticeCenterBtn").count()==1
            assert page.eval_on_selector("#dashTodaySummaryBtn + #noticeCenterBtn","e=>e.offsetTop===e.previousElementSibling.offsetTop && e.offsetLeft>e.previousElementSibling.offsetLeft && e.scrollWidth<=e.clientWidth")
        page.set_viewport_size({"width":360,"height":800})
        page.click("#noticeCenterBtn")
        page.click('[data-do="new:guarantee"]')
        page.on("dialog",lambda x:x.accept())
        page.select_option('#account','abc')
        assert page.input_value('[data-field=surety]')=='G'
        data=(ROOT/"tests/notices.test.mjs").read_text().split('const sample =')[1].split(';')[0]
        page.evaluate("""()=>{const day='2026-12-27';window.sample="""+data+""";for(const input of document.querySelectorAll('[data-field]'))if(sample[input.dataset.field]){input.value=sample[input.dataset.field];input.dispatchEvent(new Event('input',{bubbles:true}))}}""")
        print(page.inner_text('#feedback'),page.eval_on_selector('.modal-card','e=>e.scrollWidth-e.clientWidth'))
        page.check('#checked')
        page.click('[data-do=print]')
        assert page.evaluate('!!window.printed')
        assert page.eval_on_selector('.modal-card','e=>e.scrollWidth<=e.clientWidth')
        for kind in ['guarantee','interest','demand','note','settlement','final','cheque']:
            for variant in ['A','B']:
                page.evaluate("""async ([kind,variant])=>{
                    const m=await import('/src/features/notice-law.js');
                    document.querySelector('#printArea').innerHTML=m.documentHtml({...sample,kind,variant});
                }""",[kind,variant])
                file=Path(temp)/(kind+variant+'.pdf')
                page.pdf(path=file,prefer_css_page_size=True)
                count=re.search(r'Pages:\s+(\d+)',subprocess.check_output(['pdfinfo',file],text=True))[1]
                print(kind,variant,count)
                assert count==('2' if variant=='B' and kind=='guarantee' else '1')
                assert "N123" in subprocess.check_output(['pdftotext',file,'-'],text=True)
        page.evaluate("window.dispatchEvent(new Event('afterprint'))")
        for k in ['pass','repeat']:page.fill('#'+k,'example-test-password')
        page.click('[data-do=save]')
        page.wait_for_selector('[data-do="edit:0"]',timeout=12000)
        assert page.evaluate('store.getState().borrowers[0].principal===10000 && !localStorage.getItem("vyaj:notice:v1:testing").includes("जामीनदार")')
        page.click('[data-do=close]')
        page.evaluate("api.openNotices()")
        page.fill('#pass','example-test-password')
        page.click('[data-do=unlock]')
        page.click('[data-do="edit:0"]')
        assert page.input_value('[data-field=surety]')=='जामीनदार'
        page.evaluate("store.setState({user:null})")
        page.wait_for_selector('#noticeModal .noticePaper',state='detached')
        print('OK')
finally:
    server.shutdown()
