// Shared client/server contract. Only a single-month interest receipt can cross this boundary.
import type { Borrower } from "../types/domain.js";
import { computeBorrowerLedger, getIstParts, paiseToRupees, toPaise } from "../core/ledger-v16.js";

export function canonical(value: unknown): string {
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  if (value && typeof value === "object") {
    const row = value as Record<string, unknown>;
    return (
      "{" +
      Object.keys(row)
        .sort()
        .map((k) => JSON.stringify(k) + ":" + canonical(row[k]))
        .join(",") +
      "}"
    );
  }
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean" ||
    Number.isSafeInteger(value)
  )
    return JSON.stringify(value);
  throw new Error("Unsupported plan field");
}

export async function digest(value: unknown) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonical(value)));
  return Array.from(new Uint8Array(bytes), (v) => v.toString(16).padStart(2, "0")).join("");
}

export function rupees(paise: string) {
  if (typeof paise !== "string" || !/^[1-9]\d{0,13}$/.test(paise)) throw new Error("Invalid amount");
  const value = BigInt(paise);
  if (toPaise(paiseToRupees(value)) !== value) throw new Error("Inexact amount");
  return String(value / 100n) + "." + String(value % 100n).padStart(2, "0");
}

type Draft = {
  ownerId: string;
  sessionGeneration: string;
  ledgerRevision: string;
  ledgerMonth: string;
  amountPaise: string;
  paymentMode: "Cash" | "UPI" | "Bank";
};
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
export async function preview(
  b: Borrower,
  draft: Draft,
  createdAtMs = Date.now(),
  planId: string = crypto.randomUUID(),
) {
  const { ownerId, sessionGeneration, ledgerRevision, ledgerMonth, amountPaise, paymentMode } = draft;
  const day = getIstParts(new Date(createdAtMs));
  const amt = toPaise(rupees(amountPaise));
  if (
    !ownerId ||
    typeof ownerId !== "string" ||
    !ledgerRevision ||
    typeof ledgerRevision !== "string" ||
    typeof sessionGeneration !== "string" ||
    !uuid.test(sessionGeneration) ||
    !uuid.test(planId) ||
    !Number.isSafeInteger(createdAtMs) ||
    !b.id ||
    !b.name ||
    b.isDeleted ||
    b.accountStatus === "closed" ||
    !Number.isSafeInteger(b.docVersion) ||
    (b.docVersion ?? -1) < 0 ||
    ledgerMonth !== day.ym ||
    !b.startYm ||
    b.startYm > ledgerMonth ||
    !["Cash", "UPI", "Bank"].includes(paymentMode)
  )
    throw new Error("Invalid account, session or period");
  const asOfDate = day.isoDate;
  const before = computeBorrowerLedger(b, ledgerMonth, { asOfIso: asOfDate });
  if (before.isClosed || amt > before.remainingThisMonthPaise) throw new Error("Check outstanding interest");
  const paid = before.paidThisMonthPaise + amt;
  const after = computeBorrowerLedger(
    {
      ...b,
      partialPayments: {
        ...b.partialPayments,
        [ledgerMonth]: paiseToRupees(paid),
      },
    },
    ledgerMonth,
    { asOfIso: asOfDate },
  );
  if (after.paidThisMonthPaise !== paid || before.principalPaise !== after.principalPaise)
    throw new Error("Unsupported allocation");
  const snapshot = (s: typeof before) =>
    Object.freeze({
      principal: String(s.principalPaise),
      interest: String(s.monthlyInterestPaise),
      paid: String(s.paidThisMonthPaise),
      due: String(s.totalPayablePaise),
    });
  const fields = {
    schemaVersion: 3,
    policyVersion: 1,
    actionKind: "payment.create",
    ownerId,
    actorId: ownerId,
    sessionGeneration,
    ledgerRevision,
    planId,
    idempotencyKey: planId,
    borrowerId: b.id,
    accountName: b.name,
    expectedDocVersion: b.docVersion!,
    ledgerMonth,
    touchedYms: Object.freeze([ledgerMonth]),
    asOfDate,
    paymentDate: asOfDate,
    paymentMode,
    amountPaise,
    targetTxId: null,
    cashInPaise: amountPaise,
    allocation: Object.freeze({ interest: amountPaise, principal: "0" }),
    beforeSnapshot: snapshot(before),
    projectedAfterSnapshot: snapshot(after),
    createdAtMs,
    expiresAtMs: createdAtMs + 120000,
  };
  return Object.freeze({ ...fields, planDigest: await digest(fields) });
}
export type Plan = Awaited<ReturnType<typeof preview>>;

// Reconstruct from live data. A hash alone does not authenticate the caller or authorize edits.
export async function verifyPlan(
  p: Plan,
  b: Borrower,
  uid: string,
  session: string,
  revision: string,
  now = Date.now(),
) {
  if (
    uid !== p.ownerId ||
    session !== p.sessionGeneration ||
    p.ledgerRevision !== revision ||
    p.createdAtMs > now ||
    p.expiresAtMs <= now ||
    p.paymentDate !== getIstParts(new Date(now)).isoDate
  )
    throw new Error("Expired or stale approval");
  const expected = await preview(b, p, p.createdAtMs, p.planId);
  if (canonical(p) !== canonical(expected)) throw new Error("Plan mismatch");
  return expected;
}
