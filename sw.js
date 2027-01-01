// Pin the module graph to one verified release until all previous clients have closed.
const CACHE_NAME = "vyaj-infinity-cache-v3-5-4-r118-audit-hardened";
// r118.2 native-android-voice-bridge
const SDK_ASSETS = ["app", "auth", "firestore", "messaging", "app-check"].map(
  (name) => "https://www.gstatic.com/firebasejs/11.10.0/firebase-" + name + "-compat.js"
);
const CORE_ASSETS = [
  ...SDK_ASSETS,
  "./",
  "./index.html",
  "./privacy.html",
  "./manifest.json",
  "./icon.png",
  "./icon-192.png",
  "./icon-512.png",
  "./icon-512-maskable.png",
  "./css/design-system.css",
  "./css/print-a4.css",
  "./src/main.js",
  "./src/features/notices.js",
  "./src/features/notice-law.js",
  "./src/core/firebase.js",
  "./src/core/feature-flags.js",
  "./src/core/ledger-v16.js",
  "./src/core/passbook-engine.js",
  "./src/core/store.js",
  "./src/core/customer-risk.js",
  "./src/core/background.js",
  "./src/core/background.worker.js",
  "./src/core/financial-validator.js",
  "./src/core/resilience.js",
  "./src/core/wasm-engine.js",
  "./src/core/ledger.worker.js",
  "./src/core/wasm/vyaj_engine.wasm",
  "./src/data/offline-queue.js",
  "./src/data/trusted.js",
  "./src/data/borrowers-repo.js",
  "./src/data/udhaari-repo.js",
  "./src/data/cashbook-repo.js",
  "./src/data/backup-vault.js",
  "./src/data/export-folder.js",
  "./src/data/google-drive-vault.js",
  "./src/data/account-image.js",
  "./src/data/month-control.js",
  "./src/data/receipt-book.js",
  "./src/features/ledger-controls.js",
  "./src/data/migration-engine.js",
  "./src/guardian/self-healer.js",
  "./src/guardian/error-detector.js",
  "./src/guardian/financial-audit.js",
  "./src/guardian/time-machine.js",
  "./src/guardian/version-compare.js",
  "./src/guardian/self-tests.js",
  "./src/guardian/error-monitor.js",
  "./src/ui/dom-utils.js",
  "./src/ui/icons.js",
  "./src/ui/qr-offline.js",
  "./src/ui/lender-stamp.js",
  "./src/ui/virtual-list.js",
  "./src/ui/marathi-assist.js",
  "./src/features/dashboard.js",
  "./src/features/borrowers.js",
  "./src/features/borrowers-modals.js",
  "./src/features/vachan-print.js",
  "./src/features/loan-papers.js",
  "./src/features/udhaari.js",
  "./src/features/month-activity.js",
  "./src/features/pdf-reports.js",
  "./src/features/tools-suite.js",
  "./src/features/analytics-pro.js",
  "./src/features/smart-suite.js",
  "./src/features/ocr-scanner.js",
  "./src/case-files/reader.mjs",
  "./src/features/security-pin.js",
  "./src/features/biz-card-studio.js",
  "./src/features/reminders-fcm.js",
  "./src/features/foreclosure.js",
  "./src/features/recovery-queue.js",
  "./src/features/statement-parser.js",
  "./css/themes-enterprise.css",
  "./src/core/event-chain.js",
  "./src/core/capital-math.js",
  "./src/core/rbac-engine.js",
  "./src/core/loan-products.js",
  "./src/core/kyc-engine.js",
  "./src/core/accounting-engine.js",
  "./src/core/i18n.js",
  "./src/data/capital-repo.js",
  "./src/data/cashbook-sharded.js",
  "./src/data/owner-lease.js",
  "./src/data/gdrive-backup.js",
  "./src/data/cloud-config-repo.js",
  "./src/data/team-workflow-repo.js",
  "./src/data/enterprise-products-repo.js",
  "./src/features/capital-center.js",
  "./src/features/demo-sandbox.js",
  "./src/features/smart-notes.js",
  "./src/features/bulk-interest.js",
  "./src/features/xlsx-exporter.js",
  "./src/features/team-security-center.js",
  "./src/features/loan-products-center.js",
  "./src/features/kyc-crm-center.js",
  "./src/features/payments-comms-center.js",
  "./src/features/accounting-npa-center.js",
  "./src/features/cloud-platform-center.js"
];

const appCache = name => /^vyaj-(infinity|hishob)-cache-v/.test(name);
async function cacheOneAsset(cache, path) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const response = await fetch(new Request(path, { cache: "reload" }));
      if (isValidResponseForPath(path, response)) {
        await cache.put(path, response);
        return true;
      }
    } catch (_) {
      /* retry once */
    }
  }
  return false;
}

async function installAssets() {
  const cache = await caches.open(CACHE_NAME);
  const BATCH_SIZE = 6;
  await Promise.allSettled(["./index.html", "./"].map(p => cacheOneAsset(cache, p)));
  const rest = CORE_ASSETS.filter(p => p !== "./index.html" && p !== "./");
  for (let i = 0; i < rest.length; i += BATCH_SIZE) {
    const batch = rest.slice(i, i + BATCH_SIZE);
    await Promise.allSettled(batch.map(path => cacheOneAsset(cache, path)));
  }
}

async function matchOfflineShell(cache) {
  return (await cache.match("./index.html", { ignoreSearch: true }))
    || (await cache.match("./", { ignoreSearch: true }))
    || (await caches.match("./index.html", { ignoreSearch: true }))
    || (await caches.match("./", { ignoreSearch: true }))
    || new Response(
      '<!DOCTYPE html><html lang="mr"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>व्याज हिशोब वही (Offline)</title></head><body style="font-family:sans-serif;background:#090a0d;color:#fff;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;padding:24px;text-align:center;"><div><h2>📶 ऑफलाइन मोड</h2><p>कृपया एकदा इंटरनेट चालू करून अ‍ॅप उघडा, म्हणजे पुढे नेट बंद असतानाही अ‍ॅप पूर्ण ऑफलाइन चालेल.</p><button onclick="location.reload()" style="padding:10px 20px;border-radius:8px;border:0;background:#3b82f6;color:#fff;font-size:16px;">पुन्हा प्रयत्न करा</button></div></body></html>',
      { status: 200, headers: { "Content-Type": "text/html; charset=utf-8" } }
    );
}

self.addEventListener("install", event => event.waitUntil(installAssets()));
self.addEventListener("activate", event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(
    keys.filter(k => appCache(k) && k !== CACHE_NAME).map(k => caches.delete(k))
  )).then(() => self.clients.claim()));
});
self.addEventListener("message", event => {
  if (event.data?.type === "SKIP_WAITING") {
    self.skipWaiting();
    return;
  }
  if (event.data?.type === "CLEAR_ALL_CACHES") {
    event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(appCache).map(k => caches.delete(k)))));
  }
});

function isValidResponseForPath(pathname, res) {
  if (!res || res.status !== 200) return false;
  const ct = (res.headers.get("content-type") || "").toLowerCase();
  if ((pathname.endsWith(".js") || pathname.endsWith(".mjs")) && ct.includes("text/html")) return false;
  if (pathname.endsWith(".css") && ct.includes("text/html")) return false;
  if (pathname.endsWith(".wasm") && ct.includes("text/html")) return false;
  if (pathname.endsWith(".json") && ct.includes("text/html")) return false;
  return true;
}

async function networkFirst(request, fallbackUrl = null) {
  const cache = await caches.open(CACHE_NAME);
  const url = new URL(request.url);
  const canonicalUrl = new URL(url.href);
  canonicalUrl.search = "";
  const cacheKey = new Request(canonicalUrl.href);

  const cached = await cache.match(cacheKey, { ignoreSearch: true })
    || null;
  const controller = cached && typeof AbortController !== "undefined" ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), 4500) : null;

  try {
    // Never pass a mode:"navigate" Request into new Request(req, init) — throws TypeError in Chromium mobile!
    const fetchTarget = request.mode === "navigate" ? url.href : canonicalUrl.href;
    const netRes = await fetch(fetchTarget, {
      cache: "no-cache",
      credentials: "same-origin",
      signal: controller ? controller.signal : undefined
    });
    if (isValidResponseForPath(url.pathname, netRes)) {
      cache.put(cacheKey, netRes.clone()).catch(() => {});
      return netRes;
    }
    if (cached) return cached;
    if (fallbackUrl) {
      const fb = await cache.match(fallbackUrl);
      if (fb) return fb;
    }
    return netRes;
  } catch (_) {
    if (cached) return cached;
    const anyHit = await caches.match(cacheKey, { ignoreSearch: true });
    if (anyHit) return anyHit;
    if (fallbackUrl || request.mode === "navigate") {
      return matchOfflineShell(cache);
    }
    throw new Error("Offline and not cached");
  } finally {
    if (timer) clearTimeout(timer);
  }
}

self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") return;
  const url = new URL(event.request.url);

  // Versioned Firebase SDK CDN files: Cache-First
  if (SDK_ASSETS.includes(url.href)) {
    event.respondWith(
      caches.open(CACHE_NAME).then(async (cache) => {
        const hit = await cache.match(event.request);
        if (hit) return hit;
        try {
          const net = await fetch(event.request);
          if (net && net.ok) cache.put(event.request, net.clone()).catch(() => {});
          return net;
        } catch {
          return new Response("", { status: 503, statusText: "Offline" });
        }
      })
    );
    return;
  }

  if (url.origin !== self.location.origin) return;

  // Content-hashed esbuild chunks: instant Cache-First (immutable)
  if (url.pathname.includes("/src/chunks/")) {
    event.respondWith(
      caches.open(CACHE_NAME).then(async (cache) => {
        const hit = await cache.match(event.request);
        if (hit) return hit;
        try {
          const net = await fetch(event.request);
          if (isValidResponseForPath(url.pathname, net)) cache.put(event.request, net.clone()).catch(() => {});
          return net;
        } catch {
          return new Response("", { status: 503, statusText: "Offline" });
        }
      })
    );
    return;
  }

  // Keep the HTML and module graph pinned together while a new worker is waiting.
  const core = CORE_ASSETS.find(path => new URL(path, self.registration.scope).pathname === url.pathname);
  if (core) {
    const isNavCore = event.request.mode === "navigate" || core === "./" || core === "./index.html";
    event.respondWith(caches.open(CACHE_NAME).then(async cache => {
      const hit = await cache.match(core, { ignoreSearch: true });
      if (hit) return hit;
      return networkFirst(event.request, isNavCore ? "./index.html" : null);
    }));
    return;
  }

  const isHtmlNav = event.request.mode === "navigate"
    || url.pathname.endsWith("/")
    || url.pathname.endsWith(".html");

  if (isHtmlNav) {
    event.respondWith(networkFirst(event.request, "./index.html"));
    return;
  }

  // Always prefer fresh JS / CSS / JSON / WASM so updates appear immediately without stale old features
  const isCodeAsset = url.pathname.endsWith(".js") || url.pathname.endsWith(".mjs")
    || url.pathname.endsWith(".css")
    || url.pathname.endsWith(".json")
    || url.pathname.endsWith(".wasm");

  if (isCodeAsset) {
    event.respondWith(networkFirst(event.request));
    return;
  }

  // Static images/icons: Cache-First with background refresh (never return null to respondWith)
  event.respondWith(
    caches.match(event.request, { ignoreSearch: true }).then((cached) => {
      const netFetch = fetch(event.request)
        .then((res) => {
          if (res && res.status === 200) {
            caches.open(CACHE_NAME).then((c) => c.put(event.request, res.clone())).catch(() => {});
          }
          return res;
        })
        .catch(() => cached || new Response("", { status: 504, statusText: "Offline" }));
      if (cached) {
        event.waitUntil(netFetch);
        return cached;
      }
      return netFetch;
    })
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => {
      for (const client of list) {
        if ("focus" in client) return client.focus();
      }
      if (self.clients.openWindow) return self.clients.openWindow("./");
    })
  );
});
