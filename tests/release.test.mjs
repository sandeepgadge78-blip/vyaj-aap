import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync, readdirSync } from "node:fs";
const read = (p) => readFileSync(p, "utf8");

test("release excludes retired assistants and keeps manual collection and voice entry", () => {
  const retired = /vyaj-mitra|ai-next|ai-(journal|plan|operations)|mountVyajMitraUi|assistantOpen|headerVyajMitraBtn|requestGeminiHelp|generativelanguage\.googleapis\.com/i;
  for (const root of ["src-ts", "src", "css", ...(existsSync("dist") ? ["dist/src", "dist/css"] : [])]) {
    for (const file of readdirSync(root, { recursive: true }).filter((f) => /\.(ts|js|css)$/.test(f))) {
      assert.doesNotMatch(file, retired);
      assert.doesNotMatch(read(root + "/" + file), retired, file);
    }
  }
  for (const prefix of ["", ...(existsSync("dist") ? ["dist/"] : [])]) {
    const html = read(prefix + "index.html");
    const worker = read(prefix + "sw.js");
    assert.equal(worker, read("sw.js"), "Build must preserve the complete service worker including the cache revision");
    assert.doesNotMatch(html + worker, retired);
    assert.doesNotMatch(worker, /SKIP_WAITING|skipWaiting/);
    assert.ok(worker.includes("vyaj-infinity-cache-v" + JSON.parse(read("package.json")).version.replaceAll(".", "-")));
    assert.match(html, /id="headerVoiceBtn"/);
    assert.match(read(prefix + "src/main.js"), /openQuickCollectModal/);
  }
});

test("retired operations fail before ledger access", async () => {
  const { execute } = await import("../functions/ledger.js");
  for (const name of ["prepareInterestV3", "confirmInterestV3", "verifyLegacyReceipt"]) {
    await assert.rejects(
      execute({ auth: { uid: "test-owner" }, data: { name, args: [], ym: "2026-12", requestId: crypto.randomUUID() } }),
      { code: "failed-precondition", message: "Invalid ledger operation" },
    );
  }
});

test("worker fails incomplete installs, waits for old tabs, preserves unrelated caches and serves offline modules", async () => {
  const vm = await import("node:vm");
  const events = {},
    deleted = [],
    assets = new Map(),
    scope = "https://example.test/app/";
  const cache = { put: async (key, res) => assets.set(key, res), match: async (key) => assets.get(key) };
  const caches = {
    open: async () => cache,
    keys: async () => ['vyaj-infinity-cache-v3-5-2', 'vyaj-infinity-cache-v3-5-3-r5', 'vyaj-infinity-cache-v3-5-3-r6', 'vyaj-infinity-cache-v3-5-3-r7', 'vyaj-infinity-cache-v3-5-3-r8', 'vyaj-infinity-cache-v3-5-3-r9', 'vyaj-infinity-cache-v3-5-3-r10', 'vyaj-infinity-cache-v3-5-3-r11', 'vyaj-infinity-cache-v3-5-3-r12', 'vyaj-infinity-cache-v3-5-3-r13', 'vyaj-infinity-cache-v3-5-3-r14', 'vyaj-infinity-cache-v3-5-3-r15', 'vyaj-infinity-cache-v3-5-3-r16', 'vyaj-infinity-cache-v3-5-3-r17', 'vyaj-infinity-cache-v3-5-3-r18', 'vyaj-infinity-cache-v3-5-3-r19', 'vyaj-infinity-cache-v3-5-3-r20', 'vyaj-infinity-cache-v3-5-3-r21', 'vyaj-infinity-cache-v3-5-3-r22', 'vyaj-infinity-cache-v3-5-3-r23', 'vyaj-infinity-cache-v3-5-3-r24', 'vyaj-infinity-cache-v3-5-3-r25', 'vyaj-infinity-cache-v3-5-3-r26', 'vyaj-infinity-cache-v3-5-3-r27', 'vyaj-infinity-cache-v3-5-3-r28', 'vyaj-infinity-cache-v3-5-3-r29', 'vyaj-infinity-cache-v3-5-3-r30', 'other-app'],
    delete: async (name) => deleted.push(name),
  };
  const self = {
    addEventListener: (key, fn) => (events[key] = fn),
    registration: { scope },
    location: new URL(scope),
    clients: { claim: async () => {} },
  };
  let offline = false,
    missing = true;
  const fetch = async (req) => {
    if (offline) throw Error("offline");
    return new Response("fixture", {
      headers: {
        "content-type": missing && req.url.endsWith("ledger-v16.js") ? "text/html" : "application/javascript",
      },
    });
  };
  vm.runInNewContext(read("sw.js"), {
    self,
    caches,
    URL,
    fetch,
    Request: class {
      constructor(path) {
        this.url = new URL(path, scope).href;
      }
    },
  });
  const fire = (type) =>
    new Promise((resolve, reject) => events[type]({ waitUntil: (p) => p.then(resolve, reject) }));
  await assert.rejects(fire("install"), /Missing app asset/);
  missing = false;
  await fire("install");
  await fire("activate");
  assert.deepEqual(deleted, ['vyaj-infinity-cache-v3-5-2', 'vyaj-infinity-cache-v3-5-3-r5', 'vyaj-infinity-cache-v3-5-3-r6', 'vyaj-infinity-cache-v3-5-3-r7', 'vyaj-infinity-cache-v3-5-3-r8', 'vyaj-infinity-cache-v3-5-3-r9', 'vyaj-infinity-cache-v3-5-3-r10', 'vyaj-infinity-cache-v3-5-3-r11', 'vyaj-infinity-cache-v3-5-3-r12', 'vyaj-infinity-cache-v3-5-3-r13', 'vyaj-infinity-cache-v3-5-3-r14', 'vyaj-infinity-cache-v3-5-3-r15', 'vyaj-infinity-cache-v3-5-3-r16', 'vyaj-infinity-cache-v3-5-3-r17', 'vyaj-infinity-cache-v3-5-3-r18', 'vyaj-infinity-cache-v3-5-3-r19', 'vyaj-infinity-cache-v3-5-3-r20', 'vyaj-infinity-cache-v3-5-3-r21', 'vyaj-infinity-cache-v3-5-3-r22', 'vyaj-infinity-cache-v3-5-3-r23', 'vyaj-infinity-cache-v3-5-3-r24', 'vyaj-infinity-cache-v3-5-3-r25', 'vyaj-infinity-cache-v3-5-3-r26', 'vyaj-infinity-cache-v3-5-3-r27', 'vyaj-infinity-cache-v3-5-3-r28', 'vyaj-infinity-cache-v3-5-3-r29']);
  offline = true;
  for (const path of [
    "index.html",
    "src/core/ledger-v16.js",
    "src/main.js",
    "src/data/borrowers-repo.js",
  ]) {
    const result = await new Promise((resolve) =>
      events.fetch({ request: { method: "GET", url: scope + path }, respondWith: resolve }),
    );
    assert.equal(result.status, 200);
  }
});
