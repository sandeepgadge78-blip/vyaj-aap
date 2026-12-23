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
    keys: async () => ['vyaj-infinity-cache-v3-5-2', 'vyaj-infinity-cache-v3-5-3-r5', 'vyaj-infinity-cache-v3-5-3-r6', 'vyaj-infinity-cache-v3-5-3-r7', 'vyaj-infinity-cache-v3-5-3-r8', 'vyaj-infinity-cache-v3-5-3-r9', 'vyaj-infinity-cache-v3-5-3-r10', 'vyaj-infinity-cache-v3-5-3-r11', 'vyaj-infinity-cache-v3-5-3-r12', 'vyaj-infinity-cache-v3-5-3-r13', 'vyaj-infinity-cache-v3-5-3-r14', 'vyaj-infinity-cache-v3-5-3-r15', 'vyaj-infinity-cache-v3-5-3-r16', 'vyaj-infinity-cache-v3-5-3-r17', 'vyaj-infinity-cache-v3-5-3-r18', 'vyaj-infinity-cache-v3-5-3-r19', 'vyaj-infinity-cache-v3-5-3-r20', 'vyaj-infinity-cache-v3-5-3-r21', 'vyaj-infinity-cache-v3-5-3-r22', 'vyaj-infinity-cache-v3-5-3-r23', 'vyaj-infinity-cache-v3-5-3-r24', 'vyaj-infinity-cache-v3-5-3-r25', 'vyaj-infinity-cache-v3-5-3-r26', 'vyaj-infinity-cache-v3-5-3-r27', 'vyaj-infinity-cache-v3-5-3-r28', 'vyaj-infinity-cache-v3-5-3-r29', 'vyaj-infinity-cache-v3-5-3-r30', 'vyaj-infinity-cache-v3-5-3-r31', 'vyaj-infinity-cache-v3-5-3-r32', 'vyaj-infinity-cache-v3-5-3-r33', 'vyaj-infinity-cache-v3-5-3-r34', 'vyaj-infinity-cache-v3-5-3-r35', 'vyaj-infinity-cache-v3-5-3-r36-case-files', 'vyaj-infinity-cache-v3-5-3-r37-case-review', 'vyaj-infinity-cache-v3-5-3-r38-case-documents', 'vyaj-infinity-cache-v3-5-3-r39-smart-pdf-v2', 'vyaj-infinity-cache-v3-5-3-r40-smart-pdf-grouping', 'vyaj-infinity-cache-v3-5-3-r54-books-pro-max', 'vyaj-infinity-cache-v3-5-3-r55-super-ultra-engine', 'vyaj-infinity-cache-v3-5-3-r56-super-ultra-v4', 'vyaj-infinity-cache-v3-5-3-r57-statutory-books-v2', 'vyaj-infinity-cache-v3-5-3-r58-udhari-smart-import', 'vyaj-infinity-cache-v3-5-3-r64-safe-merge-pro', 'vyaj-infinity-cache-v3-5-3-r65-phase1-ultra-smooth', 'vyaj-infinity-cache-v3-5-3-r66-phase2-speed-boost', 'vyaj-infinity-cache-v3-5-3-r67-phase3-lifetime-telemetry', 'vyaj-infinity-cache-v3-5-3-r68-phase4-ist-bigint-bugs', 'vyaj-infinity-cache-v3-5-3-r69-phase5-security-zero-leak', 'vyaj-infinity-cache-v3-5-3-r70-cases-ledger-perf', 'vyaj-infinity-cache-v3-5-3-r71-performance', 'other-app'],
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
  assert.deepEqual(deleted, ['vyaj-infinity-cache-v3-5-2', 'vyaj-infinity-cache-v3-5-3-r5', 'vyaj-infinity-cache-v3-5-3-r6', 'vyaj-infinity-cache-v3-5-3-r7', 'vyaj-infinity-cache-v3-5-3-r8', 'vyaj-infinity-cache-v3-5-3-r9', 'vyaj-infinity-cache-v3-5-3-r10', 'vyaj-infinity-cache-v3-5-3-r11', 'vyaj-infinity-cache-v3-5-3-r12', 'vyaj-infinity-cache-v3-5-3-r13', 'vyaj-infinity-cache-v3-5-3-r14', 'vyaj-infinity-cache-v3-5-3-r15', 'vyaj-infinity-cache-v3-5-3-r16', 'vyaj-infinity-cache-v3-5-3-r17', 'vyaj-infinity-cache-v3-5-3-r18', 'vyaj-infinity-cache-v3-5-3-r19', 'vyaj-infinity-cache-v3-5-3-r20', 'vyaj-infinity-cache-v3-5-3-r21', 'vyaj-infinity-cache-v3-5-3-r22', 'vyaj-infinity-cache-v3-5-3-r23', 'vyaj-infinity-cache-v3-5-3-r24', 'vyaj-infinity-cache-v3-5-3-r25', 'vyaj-infinity-cache-v3-5-3-r26', 'vyaj-infinity-cache-v3-5-3-r27', 'vyaj-infinity-cache-v3-5-3-r28', 'vyaj-infinity-cache-v3-5-3-r29', 'vyaj-infinity-cache-v3-5-3-r30', 'vyaj-infinity-cache-v3-5-3-r31', 'vyaj-infinity-cache-v3-5-3-r32', 'vyaj-infinity-cache-v3-5-3-r33', 'vyaj-infinity-cache-v3-5-3-r34', 'vyaj-infinity-cache-v3-5-3-r35', 'vyaj-infinity-cache-v3-5-3-r36-case-files', 'vyaj-infinity-cache-v3-5-3-r37-case-review', 'vyaj-infinity-cache-v3-5-3-r38-case-documents', 'vyaj-infinity-cache-v3-5-3-r39-smart-pdf-v2', 'vyaj-infinity-cache-v3-5-3-r40-smart-pdf-grouping', 'vyaj-infinity-cache-v3-5-3-r54-books-pro-max', 'vyaj-infinity-cache-v3-5-3-r55-super-ultra-engine', 'vyaj-infinity-cache-v3-5-3-r56-super-ultra-v4', 'vyaj-infinity-cache-v3-5-3-r57-statutory-books-v2', 'vyaj-infinity-cache-v3-5-3-r58-udhari-smart-import', 'vyaj-infinity-cache-v3-5-3-r64-safe-merge-pro', 'vyaj-infinity-cache-v3-5-3-r65-phase1-ultra-smooth', 'vyaj-infinity-cache-v3-5-3-r66-phase2-speed-boost', 'vyaj-infinity-cache-v3-5-3-r67-phase3-lifetime-telemetry', 'vyaj-infinity-cache-v3-5-3-r68-phase4-ist-bigint-bugs', 'vyaj-infinity-cache-v3-5-3-r69-phase5-security-zero-leak', 'vyaj-infinity-cache-v3-5-3-r70-cases-ledger-perf']);
  offline = true;
  for (const path of [
    "index.html",
    "src/core/ledger-v16.js",
    "src/main.js",
    "src/data/borrowers-repo.js",
    "src/features/case-intake.js",
    "src/case-files/panel.mjs",
    "src/case-files/reader.mjs",
  ]) {
    const result = await new Promise((resolve) =>
      events.fetch({ request: { method: "GET", url: scope + path }, respondWith: resolve }),
    );
    assert.equal(result.status, 200);
  }
});

test("cases audit phase 1-6 safety: no false merge, no dummy filing/hearing, BigInt interest & Q&A proof", async () => {
  globalThis.__vyajServer = { sdk: { apps: [{}], initializeApp: () => {}, app: () => ({}), auth: () => ({}), firestore: Object.assign(() => ({}), { Timestamp: {}, FieldValue: {} }) } };
  const repo = await import("../src/data/cases-repo.js");
  assert.equal(repo.isCompleteCaseNo("SUMMARY SUIT NO. OF 2026"), false);
  assert.equal(repo.isCompleteCaseNo("SUMMARY SUIT NO. 142 OF 2026"), true);
  assert.equal(repo.sanitizeJudgeName("IN THE MUMBAI CITY CIVIL COURT MAZGAON"), "");
  assert.equal(repo.sanitizeJudgeName("Hon. Shri A. B. Joshi"), "Hon. Shri A. B. Joshi");

  const existing = [{
    id: "case-1", borrowerId: "", borrowerName: "Other Person", mobile: "", caseType: "summary37",
    cnr: "", caseNo: "SUMMARY SUIT NO. OF 2026", courtName: "", judgeName: "", filingDate: "",
    stage: "केस दाखल", status: "active", nextHearingDate: "", advocateName: "", advocateMobile: "",
    oppositeAdvocate: "", claimAmount: 100000, expensesTotal: 0, recoveredTotal: 0,
    chequeBounceDate: "", noticeDate: "", notes: "", hearings: [], ledgerEntries: [],
    createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z"
  }];
  const plan = repo.buildCaseUpsertPlan(existing, {
    borrowerName: "Dipesh Premnath Gamre", caseNo: "SUMMARY SUIT NO. OF 2026",
    courtName: "Mumbai City Civil Court", judgeName: "MUMBAI CITY CIVIL COURT",
    claimAmount: 290000, caseType: "summary37", filingDate: "", nextHearingDate: ""
  });
  assert.equal(plan.action, "create");
  assert.equal(plan.mergedCase.caseNo, "");
  assert.equal(plan.mergedCase.filingDate, "");
  assert.equal(plan.mergedCase.judgeName, "");
  assert.equal(plan.mergedCase.hearings.length, 0);

  const calc = repo.computeCaseInterestTillDatePaise(290000, 18, "2026-01-01", "2027-01-01", false);
  assert.equal(calc.days, 365);
  assert.equal(calc.interestPaise, 5220000n);
  const qa = repo.answerCasePdfQuestion(plan.mergedCase, "Pudhil hearing?");
  assert.ok(qa.answer.includes("माहिती उपलब्ध नाही"));
});

test("duplicate review preserves CNR priority, missing numbers and fuzzy matches in order", async () => {
  const { findDuplicateActiveCaseGroups } = await import("../src/data/cases-repo.js");
  const row = { borrowerName: "Mohan Kumar", caseType: "summary37", caseNo: "11/2025" };
  const cases = [
    { ...row, id: "a", cnr: "AB-CD" },
    { ...row, id: "b", cnr: "XY" },
    { ...row, id: "c", borrowerName: "Mohan Kumer" },
    { ...row, id: "d", cnr: "abcd", borrowerName: "Different Name" },
    { ...row, id: "e", caseNo: "12/2025" },
    { ...row, id: "f", duplicateOf: "a" },
  ];
  assert.deepEqual(findDuplicateActiveCaseGroups(cases).map(pair => pair.map(x => x.id)),
    [["a", "c"], ["b", "c"], ["a", "d"]]);
});

test("unsorted terms retain the last matching monthly revision and IST rolls over", async () => {
  const { resolveTermsForMonth, getIstParts } = await import("../src/core/ledger-v16.js");
  const b = { v16Terms: ["2025-02", "2025-03", "2025-02", "2025-01"].map((effectiveYm,i) =>
    ({ effectiveYm, principal: i + 1 })) };
  assert.equal(resolveTermsForMonth(b, "2025-02").principalPaise, 300n);
  assert.equal(getIstParts(new Date("2025-12-31T18:29:59Z")).isoDate, "2025-12-31");
  assert.equal(getIstParts(new Date("2025-12-31T18:30:00Z")).isoDate, "2026-01-01");
});

test("cooperative duplicate review respects cancellation and keeps pair order", async () => {
  const repo = await import("../src/data/cases-repo.js");
  const rows = Array.from({ length: 150 }, (_, i) => ({
    id: String(i), borrowerName: "Sample Person " + i, caseType: "civil", caseNo: (i % 10) + "/2026"
  }));
  assert.equal(await repo.reviewDuplicateGroups(rows, () => false), null);
  assert.deepEqual(await repo.reviewDuplicateGroups(rows, () => true), repo.findDuplicateActiveCaseGroups(rows));
});
