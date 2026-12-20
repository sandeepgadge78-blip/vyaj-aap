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
    keys: async () => ['vyaj-infinity-cache-v3-5-2', 'vyaj-infinity-cache-v3-5-3-r5', 'vyaj-infinity-cache-v3-5-3-r6', 'vyaj-infinity-cache-v3-5-3-r7', 'vyaj-infinity-cache-v3-5-3-r8', 'vyaj-infinity-cache-v3-5-3-r9', 'vyaj-infinity-cache-v3-5-3-r10', 'vyaj-infinity-cache-v3-5-3-r11', 'vyaj-infinity-cache-v3-5-3-r12', 'vyaj-infinity-cache-v3-5-3-r13', 'vyaj-infinity-cache-v3-5-3-r14', 'vyaj-infinity-cache-v3-5-3-r15', 'vyaj-infinity-cache-v3-5-3-r16', 'vyaj-infinity-cache-v3-5-3-r17', 'vyaj-infinity-cache-v3-5-3-r18', 'vyaj-infinity-cache-v3-5-3-r19', 'vyaj-infinity-cache-v3-5-3-r20', 'vyaj-infinity-cache-v3-5-3-r21', 'vyaj-infinity-cache-v3-5-3-r22', 'vyaj-infinity-cache-v3-5-3-r23', 'vyaj-infinity-cache-v3-5-3-r24', 'vyaj-infinity-cache-v3-5-3-r25', 'vyaj-infinity-cache-v3-5-3-r26', 'vyaj-infinity-cache-v3-5-3-r27', 'vyaj-infinity-cache-v3-5-3-r28', 'vyaj-infinity-cache-v3-5-3-r29', 'vyaj-infinity-cache-v3-5-3-r30', 'vyaj-infinity-cache-v3-5-3-r31', 'vyaj-infinity-cache-v3-5-3-r32', 'vyaj-infinity-cache-v3-5-3-r33', 'vyaj-infinity-cache-v3-5-3-r34', 'vyaj-infinity-cache-v3-5-3-r35', 'vyaj-infinity-cache-v3-5-3-r36-case-files', 'vyaj-infinity-cache-v3-5-3-r37-case-review', 'vyaj-infinity-cache-v3-5-3-r38-case-documents', 'vyaj-infinity-cache-v3-5-3-r39-smart-pdf-v2', 'vyaj-infinity-cache-v3-5-3-r40-case-review', 'vyaj-infinity-cache-v3-5-3-r41-case-offline', 'vyaj-infinity-cache-v3-5-3-r42-case-pages', 'other-app'],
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
  assert.deepEqual(deleted, ['vyaj-infinity-cache-v3-5-2', 'vyaj-infinity-cache-v3-5-3-r5', 'vyaj-infinity-cache-v3-5-3-r6', 'vyaj-infinity-cache-v3-5-3-r7', 'vyaj-infinity-cache-v3-5-3-r8', 'vyaj-infinity-cache-v3-5-3-r9', 'vyaj-infinity-cache-v3-5-3-r10', 'vyaj-infinity-cache-v3-5-3-r11', 'vyaj-infinity-cache-v3-5-3-r12', 'vyaj-infinity-cache-v3-5-3-r13', 'vyaj-infinity-cache-v3-5-3-r14', 'vyaj-infinity-cache-v3-5-3-r15', 'vyaj-infinity-cache-v3-5-3-r16', 'vyaj-infinity-cache-v3-5-3-r17', 'vyaj-infinity-cache-v3-5-3-r18', 'vyaj-infinity-cache-v3-5-3-r19', 'vyaj-infinity-cache-v3-5-3-r20', 'vyaj-infinity-cache-v3-5-3-r21', 'vyaj-infinity-cache-v3-5-3-r22', 'vyaj-infinity-cache-v3-5-3-r23', 'vyaj-infinity-cache-v3-5-3-r24', 'vyaj-infinity-cache-v3-5-3-r25', 'vyaj-infinity-cache-v3-5-3-r26', 'vyaj-infinity-cache-v3-5-3-r27', 'vyaj-infinity-cache-v3-5-3-r28', 'vyaj-infinity-cache-v3-5-3-r29', 'vyaj-infinity-cache-v3-5-3-r30', 'vyaj-infinity-cache-v3-5-3-r31', 'vyaj-infinity-cache-v3-5-3-r32', 'vyaj-infinity-cache-v3-5-3-r33', 'vyaj-infinity-cache-v3-5-3-r34', 'vyaj-infinity-cache-v3-5-3-r35', 'vyaj-infinity-cache-v3-5-3-r36-case-files', 'vyaj-infinity-cache-v3-5-3-r37-case-review', 'vyaj-infinity-cache-v3-5-3-r38-case-documents', 'vyaj-infinity-cache-v3-5-3-r39-smart-pdf-v2', 'vyaj-infinity-cache-v3-5-3-r40-case-review', 'vyaj-infinity-cache-v3-5-3-r41-case-offline']);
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

test('case balances use award, stop date and identical interest rounding',async()=>{
 const r=await import('../src/data/cases-repo.js');
 const args=[280000,18,'2025-06-09','2025-06-12'];
 assert.deepEqual(r.computeCourtInterestPaise(...args),r.computeCaseInterestTillDatePaise(...args));
 const balance=r.caseBalance({courtAward:299331,decreePrincipal:280000,courtInterestPct:18,courtInterestStartDate:args[2],courtInterestStopDate:args[3]},'2025-07-20');
 assert.equal(balance.interestPaise,41425n);
 assert.equal(balance.pendingPaise,29974525n);
 assert.equal(r.caseBalance({courtAward:0,claimAmount:9999}).pendingPaise,0n);
});
test('linked execution does not repeat claim and excess is isolated',async()=>{
 const {computeCasesPortfolioTotals}=await import('../src/data/cases-repo.js');
 const totals=computeCasesPortfolioTotals([{id:'E',parentCaseId:'A',claimAmount:10000,recoveredTotal:12000},{id:'A',claimAmount:10000},{id:'B',claimAmount:5000}]);
 assert.deepEqual([totals.claimPaise,totals.excessPaise,totals.netPendingPaise],[1500000n,200000n,500000n]);
});

test('integer money and rate fast paths match decimal strings and preserve paise',async()=>{
  const {toPaise,rateToScaled}=await import('../src/core/ledger-v16.js');
  for(const x of [0,-1,1,2.555,3000,-500000,Number.MAX_SAFE_INTEGER,Number.MIN_SAFE_INTEGER]){
    assert.equal(toPaise(x),toPaise(String(x)));
    assert.equal(rateToScaled(x),rateToScaled(String(x)));
  }
  assert.equal(toPaise(333n),333n);
  assert.equal(rateToScaled(500n),500n);
});
