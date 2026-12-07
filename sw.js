// व्याज Infinity X - Fast Stale-While-Revalidate Service Worker (v5.3 • Enterprise 360 + Canonical Cache Keys + Weekly Backup Reminder)
const CACHE_NAME = "vyaj-infinity-cache-v6-1";
const SDK_ASSETS = ["app", "auth", "firestore", "messaging"].map(name =>
  "https://www.gstatic.com/firebasejs/13.4.0/firebase-" + name + "-compat.js");
const CORE_ASSETS = [
  ...SDK_ASSETS,
  "./",
  "./index.html",
  "./manifest.json",
  "./icon.png",
  "./css/design-system.css",
  "./css/print-a4.css",
  "./src/main.js",
  "./src/core/firebase.js",
  "./src/core/feature-flags.js",
  "./src/core/ledger-v16.js",
  "./src/core/store.js",
  "./src/core/financial-validator.js",
  "./src/data/offline-queue.js",
  "./src/data/trusted.js",
  "./src/data/borrowers-repo.js",
  "./src/data/udhaari-repo.js",
  "./src/data/cashbook-repo.js",
  "./src/data/backup-vault.js",
  "./src/data/account-image.js",
  "./src/data/month-control.js",
  "./src/data/receipt-book.js",
  "./src/features/ledger-controls.js",
  "./src/data/migration-engine.js",
  "./src/guardian/error-detector.js",
  "./src/guardian/financial-audit.js",
  "./src/guardian/time-machine.js",
  "./src/guardian/version-compare.js",
  "./src/guardian/self-tests.js",
  "./src/guardian/error-monitor.js",
  "./src/ui/dom-utils.js",
  "./src/ui/icons.js",
  "./src/ui/qr-offline.js",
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
  "./src/features/cloud-platform-center.js"
];

// नवीन फाईल्स ताज्या कॅश करून लगेच आपोआप सक्रिय (Auto-Activate) करा
self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(CORE_ASSETS.map(url => new Request(url, { cache: "reload" }))))
      .then(() => self.skipWaiting())
  );
});

// जुन्या व्हर्जनचा कॅश आपोआप साफ करून तात्काळ नियंत्रण घ्या
self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.map((k) => (k.startsWith("vyaj-infinity-cache-") && k !== CACHE_NAME ? caches.delete(k) : null))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "SKIP_WAITING") {
    self.skipWaiting();
  }
});

// जलद लोडिंगसाठी Stale-While-Revalidate (० लोडिंग प्रतीक्षा + बॅकग्राउंड अपडेट)
self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") return;
  const url = new URL(event.request.url);
  if (SDK_ASSETS.includes(url.href)) {
    event.respondWith(caches.open(CACHE_NAME).then(async cache =>
      (await cache.match(event.request)) || fetch(event.request)));
    return;
  }
  if (url.origin !== self.location.origin) return;

  const isHtmlNav = event.request.mode === "navigate" || url.pathname.endsWith("/") || url.pathname.endsWith(".html");

  if (isHtmlNav) {
    event.respondWith(
      fetch(new Request(event.request, { cache: "no-cache" }))
        .then((netRes) => {
          if (netRes && netRes.status === 200) {
            const clone = netRes.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(event.request, clone));
          }
          return netRes;
        })
        .catch(() => caches.match(event.request).then((c) => c || caches.match("./index.html")))
    );
    return;
  }

  event.respondWith(
    caches.match(event.request, { ignoreSearch: true }).then((cached) => {
      const canonicalUrl = new URL(url.href);
      canonicalUrl.search = "";
      const canonicalReq = new Request(canonicalUrl.href);
      const networkFetch = fetch(new Request(event.request, { cache: "no-cache" }))
        .then((netRes) => {
          if (netRes && netRes.status === 200) {
            const clone = netRes.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(canonicalReq, clone));
          }
          return netRes;
        })
        .catch(() => null);

      if (cached) {
        event.waitUntil(networkFetch);
        return cached;
      }
      return networkFetch.then((netRes) => netRes || caches.match(event.request, { ignoreSearch: true }));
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
