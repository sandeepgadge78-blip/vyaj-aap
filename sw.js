// व्याज Infinity X - Modular Service Worker (v2.2 • Fresh Network-First + Reliable One-Click Update + Offline First)
const CACHE_NAME = "vyaj-infinity-cache-v2-2";
const CORE_ASSETS = [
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
  "./src/data/borrowers-repo.js",
  "./src/data/udhaari-repo.js",
  "./src/data/cashbook-repo.js",
  "./src/data/backup-vault.js",
  "./src/data/migration-engine.js",
  "./src/guardian/error-detector.js",
  "./src/guardian/time-machine.js",
  "./src/guardian/version-compare.js",
  "./src/guardian/self-tests.js",
  "./src/guardian/error-monitor.js",
  "./src/ui/dom-utils.js",
  "./src/features/dashboard.js",
  "./src/features/borrowers.js",
  "./src/features/udhaari.js",
  "./src/features/month-activity.js",
  "./src/features/pdf-reports.js",
  "./src/features/tools-suite.js",
  "./src/features/analytics-pro.js",
  "./src/features/security-pin.js",
  "./src/features/reminders-fcm.js"
];

// प्रत्येक फाईल GitHub HTTP कॅश बायपास करून ताजी कॅश करा
self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) =>
      Promise.allSettled(
        CORE_ASSETS.map((url) =>
          cache.add(new Request(url, { cache: "reload" })).catch(() => {})
        )
      )
    )
  );
});

// जुन्या व्हर्जनचा कॅश आपोआप साफ करा
self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.map((k) => (k !== CACHE_NAME ? caches.delete(k) : null))))
      .then(() => self.clients.claim())
  );
});

// १-क्लिक अपडेट बटनासाठी त्वरित activate करा
self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "SKIP_WAITING") {
    self.skipWaiting();
  }
});

// ऑनलाइन असताना नेहमी ताजा कोड आणणे (no-cache) व ऑफलाइन असताना स्थानिक कॅशमधून चालवणे
self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") return;
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;

  const isCodeFile = /\.(js|html|css|json)$/i.test(url.pathname) || url.pathname.endsWith("/");
  const netReq = isCodeFile ? new Request(event.request, { cache: "no-cache" }) : event.request;

  event.respondWith(
    fetch(netReq)
      .then((netRes) => {
        if (netRes && netRes.status === 200) {
          const clone = netRes.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(event.request, clone));
        }
        return netRes;
      })
      .catch(() =>
        caches.match(event.request).then((cached) => cached || caches.match(event.request, { ignoreSearch: true }))
      )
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
