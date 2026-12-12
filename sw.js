// व्याज Infinity X - Anti-Loop Network-First Service Worker (v6.4 • Enterprise 360 v4.0 + TypeScript + Rust WASM + Web Worker + Self-Healing)
const CACHE_NAME = "vyaj-infinity-cache-v6-9";
const SDK_ASSETS = ["app", "auth", "firestore", "messaging", "app-check"].map(
  (name) => "https://www.gstatic.com/firebasejs/13.4.0/firebase-" + name + "-compat.js"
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
  "./src/core/firebase.js",
  "./src/core/feature-flags.js",
  "./src/core/ledger-v16.js",
  "./src/core/store.js",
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
  "./src/ui/virtual-list.js",
  "./src/features/dashboard.js",
  "./src/features/borrowers.js",
  "./src/features/borrowers-modals.js",
  "./src/features/udhaari.js",
  "./src/features/month-activity.js",
  "./src/features/pdf-reports.js",
  "./src/features/tools-suite.js",
  "./src/features/analytics-pro.js",
  "./src/features/smart-suite.js",
  "./src/features/ocr-scanner.js",
  "./src/features/security-pin.js",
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
  "./src/features/cloud-platform-center.js",
  "./src/features/vyaj-mitra/marathi-nlp.js",
  "./src/features/vyaj-mitra/intent-router.js",
  "./src/features/vyaj-mitra/read-adapters.js",
  "./src/features/vyaj-mitra/action-gateway.js",
  "./src/features/vyaj-mitra/ui-controller.js",
  "./src/features/vyaj-mitra/money-and-dates.js",
  "./src/features/vyaj-mitra/canonical-plan.js",
  "./css/vyaj-mitra.css",
  "./src/features/vyaj-mitra/capability-registry.js",
  "./src/features/vyaj-mitra/context-and-confidence.js",
  "./src/features/vyaj-mitra/task-dag-planner.js",
  "./src/features/vyaj-mitra/guided-builder.js",
  "./src/features/vyaj-mitra/financial-control-engine.js",
  "./src/features/vyaj-mitra/intelligence-and-audit.js",
  "./src/features/vyaj-mitra/perf-and-search.js",
  "./src/features/vyaj-mitra/governance-and-runtimes.js",
  "./src/features/vyaj-mitra/gemini-assistant.js",
  "./src/features/vyaj-mitra/drawer-extensions.js",
  "./src/features/vyaj-mitra/chat-history-store.js"
];

async function precacheResilient() {
  const cache = await caches.open(CACHE_NAME);
  await Promise.allSettled(
    CORE_ASSETS.map(async (url) => {
      try {
        const res = await fetch(new Request(url, { cache: "no-cache" }));
        if (res && (res.ok || res.type === "opaque")) {
          await cache.put(url, res);
        }
      } catch (_) {
        // Ignore single transient asset failure so install never gets stuck in a retry loop
      }
    })
  );
}

self.addEventListener("install", (event) => {
  event.waitUntil(precacheResilient().then(() => self.skipWaiting()));
});

// Wipe ALL older caches (including legacy vyaj-hishob-cache-* & older vyaj-infinity-cache-*)
self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.map((k) => (k !== CACHE_NAME ? caches.delete(k) : null))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("message", (event) => {
  if (!event.data) return;
  if (event.data.type === "SKIP_WAITING") {
    self.skipWaiting();
  } else if (event.data.type === "CLEAR_ALL_CACHES") {
    event.waitUntil(
      caches.keys().then((keys) => Promise.all(keys.map((k) => caches.delete(k))))
    );
  }
});

function isValidResponseForPath(pathname, res) {
  if (!res || res.status !== 200) return false;
  const ct = (res.headers.get("content-type") || "").toLowerCase();
  if (pathname.endsWith(".js") && ct.includes("text/html")) return false;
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
    || await caches.match(request, { ignoreSearch: true });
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
      const fb = await cache.match(fallbackUrl) || await caches.match(fallbackUrl);
      if (fb) return fb;
    }
    return netRes;
  } catch (_) {
    if (cached) return cached;
    if (fallbackUrl) {
      const fb = await cache.match(fallbackUrl) || await caches.match(fallbackUrl);
      if (fb) return fb;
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
        const net = await fetch(event.request);
        if (net && net.ok) cache.put(event.request, net.clone()).catch(() => {});
        return net;
      })
    );
    return;
  }

  if (url.origin !== self.location.origin) return;

  const isHtmlNav = event.request.mode === "navigate"
    || url.pathname.endsWith("/")
    || url.pathname.endsWith(".html");

  if (isHtmlNav) {
    event.respondWith(networkFirst(event.request, "./index.html"));
    return;
  }

  // Always prefer fresh JS / CSS / JSON / WASM so updates appear immediately without stale old features
  const isCodeAsset = url.pathname.endsWith(".js")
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
