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
