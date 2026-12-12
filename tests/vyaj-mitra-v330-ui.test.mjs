import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync, readdirSync } from "node:fs";
const read = (p) => readFileSync(p, "utf8");

test("retire old source and generated JS, CSS, SW and distribution references", () => {
  for (const root of ["src-ts", "src", ...(existsSync("dist") ? ["dist/src"] : [])]) {
    assert.equal(existsSync(root + "/features/vyaj-mitra"), false);
    for (const f of readdirSync(root, { recursive: true }).filter((f) => /\.[jt]s$/.test(f)))
      assert.doesNotMatch(
        read(root + "/" + f),
        /vyaj-mitra\/|mountVyajMitraUi|requestGeminiHelp|headerVyajMitraBtn/,
      );
  }
  for (const prefix of ["", ...(existsSync("dist") ? ["dist/"] : [])]) {
    const worker = read(prefix + "sw.js"),
      html = read(prefix + "index.html");
    assert.equal(existsSync(prefix + "css/vyaj-mitra.css"), false);
    assert.doesNotMatch(worker + html, /vyaj-mitra|SKIP_WAITING|skipWaiting/);
    assert.equal(html.match(/id="assistantOpen"/g)?.length, 1);
    assert.match(html, /css\/ai-next.css/);
    assert.match(worker, /css\/ai-next.css/);
    assert.match(worker, /isValidResponseForPath/);
    assert.doesNotMatch(worker, /new Request\(request, \{ cache: "no-cache" \}\)/);
    for (const f of readdirSync("src/features/ai-next"))
      assert.ok(worker.includes("./src/features/ai-next/" + f));
  }
  assert.equal(JSON.parse(read("package.json")).version, "3.5.2");
});
test("single lazy mount behind auth, kill switch and external CSS, no active HTML or global actions", () => {
  const ui = read("src-ts/features/ai-next/entry.ts"),
    main = read("src-ts/main.ts");
  assert.doesNotMatch(ui, /innerHTML|<style|eval\(|document\.write|window\.open/);
  for (const term of [
    "unmountAssistant",
    "isUnlockedInSession",
    "isPinEnabled",
    "showPinOverlay",
    "sessionGeneration",
    "visibilitychange",
    "provider.clear",
    "AbortController",
    "textContent",
    "getRemoteKillSwitchStatus",
  ])
    assert.ok(ui.includes(term), term);
  assert.ok(main.includes("safeBootRecoveryBanner"));
  assert.ok(
    main.indexOf("void startAssistant(authUser.uid") > main.indexOf("const startAuthenticatedSession"),
  );
});

test("31 owner-scoped tools map to concrete routes and all 113 baseline IDs are accounted for", async () => {
  const { tools, lookup } = await import("../src/features/ai-next/tools.js");
  const rows = new Map(
    read("docs/ai-next-coverage.md")
      .split("\n")
      .filter((line) => /^\| [A-Z0-9]{3} \|/.test(line))
      .map((line) => [line.split("|")[1].trim(), line]),
  );
  assert.equal(rows.size, 113);
  for (const [prefix, count] of [
    ["0", 9],
    ["N", 20],
    ["F", 28],
    ["C", 26],
    ["S", 18],
    ["X", 12],
  ]) {
    for (let i = 1; i <= count; i++) assert.ok(rows.has(prefix + String(i).padStart(2, "0")));
  }
  assert.equal(new Set(tools.map((t) => t.name)).size, 31);
  assert.equal(new Set(tools.map((t) => t.id)).size, 31);
  for (const t of tools) {
    assert.ok(rows.get(t.id).includes(t.name));
    assert.equal(lookup(t.name, "", ""), undefined);
    assert.equal(lookup(t.name, "a", "b"), undefined);
    assert.equal(lookup(t.name, "a", "a"), t);
    assert.equal(t.tap, true);
    assert.equal(t.execution, "manual");
    assert.ok(read("src-ts/main.ts").includes('"' + t.screen + '"'));
  }
  assert.equal(lookup("db.raw_delete_all", "a", "a"), undefined);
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
    keys: async () => ["vyaj-infinity-cache-v3-4-0", "vyaj-infinity-cache-v3-5-2", "other-app"],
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
        "content-type": missing && req.url.endsWith("intent.js") ? "text/html" : "application/javascript",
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
  assert.deepEqual(deleted, ["vyaj-infinity-cache-v3-4-0"]);
  offline = true;
  for (const path of [
    "index.html",
    "src/features/ai-next/intent.js",
    "src/features/ai-next/entry.js",
    "src/data/ai-journal.js",
  ]) {
    const result = await new Promise((resolve) =>
      events.fetch({ request: { method: "GET", url: scope + path }, respondWith: resolve }),
    );
    assert.equal(result.status, 200);
  }
});
