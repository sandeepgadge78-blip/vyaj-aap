"""Synthetic-only browser integration and A4 PDF checks for Vachan print."""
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
        browser = pw.chromium.launch(args=["--no-sandbox"])
        page = browser.new_page(viewport={"width": 412, "height": 915}, is_mobile=True, has_touch=True)
        page.route(f"{base}/__vachan_fixture", lambda route: route.fulfill(content_type="text/html", body='''<!DOCTYPE html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/css/print-a4.css"></head><body><div id="printArea"></div></body></html>'''))
        page.clock.set_fixed_time(datetime(2026, 12, 14, 10, 0, tzinfo=timezone.utc))
        page.goto(f"{base}/__vachan_fixture")
        page.evaluate("""async () => {
            const {setState, getState} = await import('/src/core/store.js');
            const {openVachanChitthiModal} = await import('/src/features/vachan-print.js');
            const b = {id:'test',name:'नमुना कर्जदार',mobile:'9999999999',originalPrincipal:50000,principal:45000,loanDate:'2026-11-01',startYm:'2026-11',rate:1,docVersion:1};
            setState({user:{uid:'synthetic'},borrowers:[b],profile:{bizName:'नमुना धनको'}});
            window.testState = {getState, setState};
            window.initial = JSON.stringify(b);
            window.printCalls = 0;
            window.print = () => {window.printCalls++;};
            openVachanChitthiModal(b);
        }""")
        def fill(name, value):
            page.locator(f'[name="{name}"]').fill(value)
        fill("principal", "४५,०००.०१")
        fill("annualRate", "12.25")
        fill("originalPrincipal", "50000")
        fill("borrowerAddress", "कुर्ला पूर्व, मुंबई")
        fill("lenderAddress", "कुर्ला पश्चिम, मुंबई")
        fill("place", "मुंबई")
        fill("unpaidFrom", "2026-11")
        page.locator('[data-add]').click()
        page.locator('[data-print]').click()
        assert page.evaluate("window.printCalls") == 1, "blank unused row must not disable print"
        assert "४५,०००.०१" in page.locator("#printArea").text_content()
        assert page.evaluate("JSON.stringify(window.testState.getState().borrowers[0]) === window.initial")
        # A fresh object with identical version and content must not prevent printing.
        page.evaluate("window.testState.setState({borrowers: [JSON.parse(window.initial)]})")
        page.locator('[data-print]').click()
        assert page.evaluate("window.printCalls") == 2
        fill("principal", "-1")
        page.locator('[data-print]').click()
        assert page.evaluate("window.printCalls") == 2
        assert "वैध रक्कम" in page.locator("[data-summary]").inner_text()
        fill("principal", "45000.01")
        page.locator('[data-print]').click()
        assert page.evaluate("window.printCalls") == 3
        normal = str(Path(temp)/"vachan-normal.pdf")
        page.pdf(path=normal, prefer_css_page_size=True)
        normal_text = subprocess.check_output(["pdftotext", normal, "-"], text=True)
        assert "DEMAND PROMISSORY NOTE" in normal_text
        assert "ACKNOWLEDGEMENT OF DEBT AND TERMS" in normal_text
        page.locator('[name="stamp"]').check()
        page.locator('[data-print]').click()
        assert page.evaluate("window.printCalls") == 4
        page.emulate_media(media="print")
        pdf = str(Path(temp)/"vachan-estamp.pdf")
        page.pdf(path=pdf, prefer_css_page_size=True)
        info = subprocess.check_output(["pdfinfo",pdf], text=True)
        pages = int(next(line.split()[1] for line in info.splitlines() if line.startswith("Pages:")))
        print(f"e-Stamp A4 PDF rendered: {pages} pages")
        assert 2 <= pages <= 4
        extracted = subprocess.check_output(["pdftotext", pdf, "-"], text=True)
        assert "DEMAND PROMISSORY NOTE" in extracted and "ACKNOWLEDGEMENT OF DEBT AND TERMS" in extracted
        page.emulate_media(media="screen")
        # Changed live record must block stale financial preview.
        page.evaluate("window.testState.setState({borrowers: [{...JSON.parse(window.initial), docVersion:2}]})")
        page.locator('[data-print]').click()
        assert page.evaluate("window.printCalls") == 4
        # Stress a long annexure without relying on the editor or any real records.
        page.evaluate("""async () => {
          const {createPrintDraft, renderVachanHtml} = await import('/src/features/vachan-print.js');
          const b = JSON.parse(window.initial), d = createPrintDraft(b, '2026-12-14');
          d.rows = Array.from({length: 36}, (_, i) => ({label: 'Arrears row ' + (i+1) + ' END', amount: '100.01'}));
          d.table = true;
          document.getElementById('printArea').innerHTML = renderVachanHtml(b,'Test Owner',d);
        }""")
        assert page.locator("#printArea .vc-annexure tbody tr").count() == 36
        page.emulate_media(media="print")
        assert page.locator("#printArea").is_visible()
        assert not page.locator("#vachanPrintModal").is_visible()
        long = str(Path(temp)/"vachan-long.pdf")
        page.pdf(path=long, prefer_css_page_size=True)
        long_text = subprocess.check_output(["pdftotext", "-layout", long, "-"], text=True)
        assert "Print Preview" not in long_text and "Add करा" not in long_text
        compact = "".join(long_text.split())
        found = re.findall(r"Arrearsrow([0-9]+)END", compact)
        assert found == [str(n) for n in range(1,37)], (found, long_text[-2400:])
        print("All 36 PDF rows present once and in order")
        browser.close()
        print("PASS: valid edits, blank rows, rehydrated snapshot, invalid amount, stale snapshot, isolated ledger and PDF rendering")
finally:
    server.shutdown()
