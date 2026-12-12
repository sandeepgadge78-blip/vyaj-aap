import test from "node:test";
import assert from "node:assert/strict";
import { preview, verifyPlan, digest, rupees } from "../src/data/ai-plan.js";
import { legacyHistory, legacyOperations } from "../src/data/ai-journal.js";
import { LanguageHelp } from "../src/features/ai-next/provider.js";

const now = Date.parse("2026-01-15T09:00Z");
const b = { id: "a", name: "Example", principal: 50000, rate: 2, startYm: "2026-01", docVersion: 7 };
const d = {
  ownerId: "owner",
  sessionGeneration: crypto.randomUUID(),
  ledgerRevision: "v7",
  ledgerMonth: "2026-01",
  amountPaise: "101",
  paymentMode: "Bank",
};
const plan = await preview(b, d, now);
const verify = (
  p,
  record = b,
  uid = d.ownerId,
  session = d.sessionGeneration,
  revision = d.ledgerRevision,
  at = now,
) => verifyPlan(p, record, uid, session, revision, at);

test("bounded decimal paise reject zero, sign, fraction, unsafe, exponential and implicit Number", () => {
  for (const v of [
    0,
    1,
    NaN,
    Infinity,
    0.1,
    1n,
    "",
    null,
    "00",
    "01",
    "0",
    "-1",
    "+1",
    "1e2",
    "1.001",
    "999999999999999999",
  ])
    assert.throws(() => rupees(v));
  assert.deepEqual(["1", "10", "99999999"].map(rupees), ["0.01", "0.10", "999999.99"]);
});
test("SHA-256 canonical ordering, immutable allocation, exact before and after", async () => {
  assert.equal(await digest({ b: 7, a: "1" }), await digest({ a: "1", b: 7 }));
  assert.match(plan.planDigest, /^[a-f0-9]{64}$/);
  assert.throws(() => {
    plan.allocation.interest = "1";
  });
  assert.throws(() => {
    plan.touchedYms.push("2025-01");
  });
  assert.equal(plan.projectedAfterSnapshot.principal, plan.beforeSnapshot.principal);
  assert.equal(plan.projectedAfterSnapshot.due, "99899");
  assert.equal(plan.projectedAfterSnapshot.paid, "101");
  assert.deepEqual(await verify(JSON.parse(JSON.stringify(plan))), plan);
});
for (const [key, value] of Object.entries({
  actionKind: "principal.increase",
  actorId: "other",
  ownerId: "other",
  paymentMode: "Cash",
  amountPaise: "102",
  paymentDate: "2025-02-29",
  borrowerId: "someone",
  planDigest: "forged",
  targetTxId: "old",
  idempotencyKey: crypto.randomUUID(),
  touchedYms: [],
  expiresAtMs: now + 240000,
  projectedAfterSnapshot: { due: "0" },
  allocation: { interest: "0", principal: "101" },
  schemaVersion: 2,
  extraTool: "delete",
})) {
  test("refuse modified " + key, async () => assert.rejects(verify({ ...plan, [key]: value })));
}
test("2 minute TTL, clock rollback, missing owner/session/revision, changed balance, closed/deleted borrower", async () => {
  for (const args of [
    [b, ""],
    [b, "other"],
    [b, d.ownerId, ""],
    [b, d.ownerId, crypto.randomUUID()],
    [b, d.ownerId, d.sessionGeneration, "v8"],
    [b, d.ownerId, d.sessionGeneration, d.ledgerRevision, now + 120000],
    [b, d.ownerId, d.sessionGeneration, d.ledgerRevision, now - 1],
    ...[
      { principal: 1234 },
      { docVersion: 8 },
      { accountStatus: "closed" },
      { isDeleted: true },
      { name: "different" },
    ].map((x) => [{ ...b, ...x }]),
  ])
    await assert.rejects(verify(plan, ...args));
});
test("reject overpayment, unsafe mode, pre-loan or historical month before preview", async () => {
  for (const patch of [
    { amountPaise: "100001" },
    { paymentMode: "Advance Wallet" },
    { ledgerMonth: "2025-11" },
    { paymentMode: "" },
    { ledgerRevision: "" },
  ])
    await assert.rejects(preview(b, { ...d, ...patch }, now));
  assert.equal((await preview(b, { ...d, amountPaise: "100000" }, now)).projectedAfterSnapshot.due, "0");
});
test("legacy migration keeps 300 unresolved IDs across reopens, quarantines corruption, never replays", () => {
  const rows = Array.from({ length: 300 }, (_, i) => ({
    ownerId: "a",
    borrowerId: "b",
    idempotencyKey: "op" + i,
    planDigest: plan.planDigest,
    status: i % 2 ? "queued" : "unknown",
  }));
  const storage = {
    getItem: () =>
      JSON.stringify([
        ...rows,
        { ...rows[0], ownerId: "wrong" },
        null,
        rows[0],
        { ...rows[1], status: "broken" },
      ]),
  };
  const a = legacyOperations("a", storage);
  assert.equal(a.quarantine, 3);
  assert.deepEqual(
    a.rows.map((r) => r.idempotencyKey),
    rows.map((r) => r.idempotencyKey),
  );
  assert.deepEqual(legacyOperations("a", storage), a);
  for (const st of [
    { getItem: () => "{bad" },
    {
      getItem() {
        throw Error("quota");
      },
    },
  ])
    assert.equal(legacyOperations("a", st).quarantine, 1);
});
test("history import reads only exact UID and plain message fields", () => {
  const storage = {
    getItem: (key) => {
      assert.equal(key, "vyaj_mitra_chat_sessions_v1:a");
      return JSON.stringify([
        { id: "c", messages: [{ role: "user", text: "<script>", ts: 5, tool: "payment", pin: "secret" }] },
      ]);
    },
  };
  assert.deepEqual(legacyHistory("a", storage), [
    { id: "c", messages: [{ role: "user", text: "<script>", ts: 5 }] },
  ]);
  for (const id of ["", "local", " a "]) assert.throws(() => legacyHistory(id, storage));
  assert.throws(() =>
    legacyHistory("a", {
      getItem: () => JSON.stringify([{ id: "c", messages: [{ role: "system", text: "x", ts: 1 }] }]),
    }),
  );
});
const response = (text) => ({
  ok: true,
  json: async () => ({ candidates: [{ content: { parts: [{ text }] } }] }),
});
const live = () => true;
test("cloud off, explicit consent, no user payload, no query-string credential, schema-only response", async () => {
  const help = new LanguageHelp();
  const blocked = () => assert.fail("no network");
  await assert.rejects(help.ask("interest", true, live, blocked), /Consent/);
  help.save("synthetic-key");
  await assert.rejects(help.ask("interest", false, live, blocked), /Consent/);
  for (const str of ["__proto__", "9820111222 customer 900", "ABCDE1234F", "payment.create"])
    await assert.rejects(help.ask(str, true, live, blocked), /Consent/);
  const msg = await help.ask("interest", true, live, async (url, req) => {
    assert.ok(!url.includes("synthetic-key") && !req.body.includes("synthetic-key"));
    assert.equal(req.headers["x-goog-api-key"], "synthetic-key");
    assert.equal(JSON.parse(req.body).tools, undefined);
    assert.ok(req.signal instanceof AbortSignal);
    return response('{"explanation":"example"}');
  });
  assert.equal(msg, "example");
  help.clear();
  await assert.rejects(help.ask("interest", true, live, blocked), /Consent/);
});
for (const status of [401, 403, 429, 500, 503])
  test("provider " + status + " has no automatic retry", async () => {
    const help = new LanguageHelp();
    help.save("synthetic-key");
    let n = 0;
    await assert.rejects(
      help.ask("interest", true, live, async () => {
        n++;
        return { ok: false, status };
      }),
      status === 429 ? /Quota/ : status < 500 ? /Key/ : /Provider/,
    );
    assert.equal(n, 1);
  });
test("discard late and malicious provider responses on cancel or lock", async () => {
  const help = new LanguageHelp();
  help.save("synthetic-key");
  for (const out of ["bad", "{}", "null", '{"explanation":"x","tool":"pay"}', '{"explanation":"<script>"}'])
    await assert.rejects(help.ask("correction", true, live, async () => response(out)));
  await assert.rejects(
    help.ask("interest", true, live, async (_, req) => {
      help.cancel();
      assert.equal(req.signal.aborted, true);
      return response('{"explanation":"late"}');
    }),
    /Cancelled/,
  );
  let locked = false;
  await assert.rejects(
    help.ask(
      "interest",
      true,
      () => !locked,
      async () => {
        locked = true;
        return response('{"explanation":"late"}');
      },
    ),
    /Cancelled/,
  );
});

test("provider timeout aborts the call and the local quota blocks the eleventh request", async (t) => {
  const blocked = () => assert.fail("no network");
  const help = new LanguageHelp();
  help.save("synthetic-key");
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const stalled = help.ask("interest", true, live, async (_, req) => {
    await new Promise((resolve) => req.signal.addEventListener("abort", resolve, { once: true }));
    return response('{"explanation":"late"}');
  });
  t.mock.timers.tick(15001);
  await assert.rejects(stalled, /Cancelled/);
  for (let i = 1; i < 10; i++) {
    await help.ask("interest", true, live, async () => response('{"explanation":"sample"}'));
  }
  await assert.rejects(help.ask("interest", true, live, blocked), /Quota/);
  await assert.rejects(help.ask("unknown", true, live, blocked), /Consent/);
});

test("live approval requires the configured project, verified App Check app and Firebase identity", async () => {
  const { identify } = await import("../functions/ai-approval.js");
  const previous = {
    GCLOUD_PROJECT: process.env.GCLOUD_PROJECT,
    FUNCTIONS_EMULATOR: process.env.FUNCTIONS_EMULATOR,
  };
  const token = { auth_time: Math.floor(Date.now() / 1000), firebase: { sign_in_provider: "password" } };
  const auth = { uid: "owner", token };
  const denied = async (request) =>
    assert.rejects(identify(request, auth.uid), { code: "failed-precondition" });
  try {
    process.env.GCLOUD_PROJECT = "hishob-4b548";
    process.env.FUNCTIONS_EMULATOR = "false";
    await denied({ auth });
    await denied({ auth, app: { appId: "unknown" } });
    await denied({
      auth,
      app: { appId: "1:528801714157:web:c7e43ad3b05203b87be1e4" },
      rawRequest: { get: () => undefined },
    });
    process.env.FUNCTIONS_EMULATOR = "true";
    await denied({ auth });
    process.env.GCLOUD_PROJECT = "demo-vyaj-security";
    await denied({ auth: { ...auth, token: { ...token, firebase: { sign_in_provider: "anonymous" } } } });
    await denied({ auth: { ...auth, token: { ...token, auth_time: token.auth_time + 3600 } } });
    assert.equal(await identify({ auth }, auth.uid), token.auth_time * 1000);
  } finally {
    for (const [key, val] of Object.entries(previous)) {
      if (val === undefined) delete process.env[key];
      else process.env[key] = val;
    }
  }
});

test("V2 metadata survives owner filtering and future journal versions cannot masquerade as V2", () => {
  const row = {
    ownerId: "owner",
    borrowerId: "b",
    actionKind: "collect_payment",
    idempotencyKey: "vmop_collect_payment_b_2026-01_mzy000_1_abc001",
    planDigest: "a".repeat(32),
    status: "unknown",
  };
  const source = JSON.stringify([{ ...row, schemaVersion: 4 }, row]);
  const result = legacyOperations("owner", { getItem: () => source });
  assert.equal(result.quarantine, 1);
  assert.equal(result.rows.length, 1);
  assert.equal(result.rows[0].actionKind, row.actionKind);
  assert.equal(result.rows[0].legacy, true);
});

test("fresh HTTPS browser loads the configured site key and checks identity again before sending", async (t) => {
  const original = new Map();
  const inject = (name, value) => {
    original.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, { configurable: true, value });
  };
  t.after(() => {
    for (const [key, descriptor] of original) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  });
  let configured = "",
    siteKey = "",
    calls = 0,
    live = true,
    switchOwner = false;
  const user = { uid: "owner", getIdToken: async () => "synthetic-id-token" };
  const store = {
    collection: () => store,
    doc: () => store,
    get: async (options) => {
      assert.equal(options.source, "server");
      if (switchOwner) live = false;
      return { data: () => ({ firebaseAppCheckSiteKey: siteKey }) };
    },
  };
  const appCheck = {
    activate: (key) => {
      configured = key;
    },
    getToken: async () => ({ token: "synthetic-attestation" }),
  };
  const app = { options: {} };
  inject("window", {
    firebase: {
      apps: [app],
      app: () => app,
      auth: () => ({ currentUser: user }),
      firestore: () => store,
      appCheck: () => appCheck,
    },
  });
  inject("navigator", { onLine: true });
  inject("location", { protocol: "https:", hostname: "example.test" });
  inject("localStorage", { getItem: () => null, setItem: () => {} });
  inject("fetch", async (url, req) => {
    calls++;
    assert.equal(url, "https://us-central1-hishob-4b548.cloudfunctions.net/ledgerOperation");
    assert.equal(req.headers["X-Firebase-AppCheck"], "synthetic-attestation");
    assert.equal(req.headers.Authorization, "Bearer synthetic-id-token");
    assert.equal(JSON.parse(req.body).data.name, "prepareInterestV3");
    return {
      ok: true,
      json: async () => ({ result: { nonce: crypto.randomUUID(), reauthAfter: Date.now() + 1000 } }),
    };
  });
  const { FIREBASE_CONFIG } = await import("../src/core/firebase.js");
  app.options = FIREBASE_CONFIG;
  const { setState } = await import("../src/core/store.js");
  setState({ user });
  const { prepareInterest } = await import("../src/data/ai-operations.js");
  const draft = { ...plan, expiresAtMs: Date.now() + 120000 };
  const send = () => prepareInterest(draft, () => live);
  await assert.rejects(send(), /App Check unavailable/);
  siteKey = "synthetic-site-key";
  switchOwner = true;
  await assert.rejects(send(), /Not available/);
  assert.equal(calls, 0);
  assert.equal(configured, "");
  live = true;
  switchOwner = false;
  await send();
  assert.equal(configured, siteKey);
  assert.equal(calls, 1);
});
