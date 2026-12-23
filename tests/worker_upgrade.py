"""Run after npm run build. Only the local release and local Firebase SDK are served."""
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import os
from pathlib import Path
import threading
from playwright.sync_api import sync_playwright


class Release(SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_GET(self):
        if self.path == '/synthetic':
            self.send_response(200)
            self.send_header('Content-Type', 'text/html')
            self.end_headers()
            self.wfile.write(b'<html><body>Upgrade test</body></html>')
        elif self.path == '/previous.js':
            self.send_response(200)
            self.send_header('Content-Type', 'application/javascript')
            self.end_headers()
            self.wfile.write(b'self.addEventListener("activate", e => e.waitUntil(self.clients.claim()));')
        else:
            super().do_GET()


server = ThreadingHTTPServer(('127.0.0.1', 0), partial(Release, directory='dist'))
threading.Thread(target=server.serve_forever, daemon=True).start()
origin = f'http://127.0.0.1:{server.server_port}'
with sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path=os.environ.get('VYAJ_CHROME'), args=['--no-sandbox'])
    ctx = browser.new_context()

    def local_assets(route):
        url = route.request.url
        if url.startswith(origin + '/'):
            return route.continue_()
        if url.startswith('https://www.gstatic.com/firebasejs/11.10.0/'):
            asset = Path('node_modules/firebase') / url.split('/')[-1]
            return route.fulfill(body=asset.read_text(), headers={'Access-Control-Allow-Origin': '*'},
                                 content_type='application/javascript')
        return route.abort()

    ctx.route('**/*', local_assets)
    check_queue = """async write => {
      const db = await new Promise((resolve, reject) => {
        const req = indexedDB.open('synthetic-ledger-queue', 1);
        req.onupgradeneeded = () => req.result.createObjectStore('pending');
        req.onerror = () => reject(req.error);
        req.onsuccess = () => resolve(req.result);
      });
      try {
        return await new Promise((resolve, reject) => {
          const tx = db.transaction('pending', write ? 'readwrite' : 'readonly');
          const store = tx.objectStore('pending');
          if (write) store.put('900719925474099307', 'pending-payment');
          const read = store.get('pending-payment');
          tx.oncomplete = () => resolve(read.result);
          tx.onabort = () => reject(tx.error);
        });
      } finally { db.close(); }
    }"""
    old = ctx.new_page()
    old.goto(origin + '/synthetic')
    old.evaluate("""async()=>{
      await caches.open('other-app');
      await (await caches.open('vyaj-infinity-cache-v3-5-2')).put('./src/features/ai-next/entry.js',new Response('old'));
      localStorage.setItem("synthetic-retained", "intact");
      await navigator.serviceWorker.register('./previous.js');
    }""")
    assert old.evaluate(check_queue, True) == "900719925474099307"
    old.wait_for_function('!!navigator.serviceWorker.controller')
    other = ctx.new_page()
    other.goto(origin + '/synthetic')
    old.evaluate("async()=>{await navigator.serviceWorker.register('./sw.js')}")
    old.evaluate("""async()=>{
      const registration=await navigator.serviceWorker.getRegistration();
      const worker=registration.installing || registration.waiting;
      if (!worker) throw Error("Missing update");
      if (worker.state !== "installed") await new Promise((resolve,reject)=>{
        worker.addEventListener("statechange",()=>{
          if(worker.state==="installed") resolve();
          if(worker.state==="redundant") reject(Error("Incomplete worker install"));
        });
      });
      if (!registration.waiting?.scriptURL.endsWith("/sw.js")) throw Error("Worker activated early");
    }""")
    old.close()
    assert other.evaluate("navigator.serviceWorker.controller.scriptURL.endsWith('previous.js')")
    assert other.evaluate("caches.has('vyaj-infinity-cache-v3-5-2')")
    other.close()
    page = ctx.new_page()
    page.goto(origin + '/synthetic')
    page.wait_for_function("navigator.serviceWorker.controller?.scriptURL.endsWith('/sw.js')")
    assert not page.evaluate("caches.has('vyaj-infinity-cache-v3-5-2')")
    assert page.evaluate("caches.has('other-app')")
    assert page.evaluate("async()=>!(await caches.match('./src/features/ai-next/entry.js'))")
    assert page.evaluate("localStorage.getItem('synthetic-retained')") == 'intact'
    ctx.set_offline(True)
    assert page.evaluate(check_queue, False) == "900719925474099307"
    result = page.evaluate("""async()=>{
      const paths=['./index.html','./css/design-system.css','./src/main.js',
        './src/data/borrowers-repo.js','./src/data/receipt-book.js','./src/core/wasm/vyaj_engine.wasm'];
      for (const path of paths) {
        const res=await fetch(path);
        if(!res.ok||!(await res.arrayBuffer()).byteLength)throw Error(path);
      }
      const {toPaise}=await import('./src/core/ledger-v16.js');
      return String(toPaise("9007199254740993.07"));
    }""")
    assert result == '900719925474099307', result
    print('Worker waited for two clients, preserved local data and served the offline release.')
    browser.close()
server.shutdown()
