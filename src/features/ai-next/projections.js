// Read-only simulations. Only a separate approved, live interest plan can be posted.
import { calcInterestPaise, computeBorrowerLedger, parseStrictDate, projectInterestWaiver, toPaise, paiseToRupees, rateToScaled, } from "../../core/ledger-v16.js";
import { parseMarathiAmount, sanitizeAssistantInput } from "./intent.js";
export function planReceiptAdjustment(b, ym, kind, delta, id) {
    const targets = (b.paymentHistory || []).filter((p) => p.ym === ym && (!id || (p.txId || p.id) === id));
    const row = targets[0], txId = row?.txId || row?.id;
    if (targets.length !== 1 ||
        !txId ||
        b.isDeleted ||
        b.accountStatus === "closed" ||
        row.isReversed ||
        row.mode === "Advance Wallet" ||
        b.receiptCorrections?.some((c) => c.originalId === txId) ||
        !["decrease_payment", "increase_payment", "payment_reversal"].includes(kind))
        return { ok: false };
    const original = toPaise(row.amount);
    if (original <= 0n || (kind !== "payment_reversal" && (!delta || delta <= 0n)))
        return { ok: false };
    const deltaPaise = kind === "payment_reversal" ? -original : kind === "decrease_payment" ? -delta : delta;
    const newPaise = original + deltaPaise;
    if (newPaise < 0n)
        return { ok: false };
    return { ok: true, newPaise, deltaPaise, targetTxId: txId };
}
export function previewCombinedAdjustments(b, active, changes) {
    let candidate = b;
    const beforeTotalOutstandingPaise = computeBorrowerLedger(b, active).totalPayablePaise;
    const steps = [], monthAfterMap = {};
    for (const change of changes) {
        const { kind, targetYm: ym, amountPaise: amount, reason } = change;
        if (!reason.trim() ||
            amount <= 0n ||
            ym > active ||
            ym < (b.startYm || "") ||
            !/^20\d\d-(0[1-9]|1[0-2])$/.test(ym) ||
            Object.hasOwn(monthAfterMap, ym))
            return { ok: false };
        if (kind === "interest_waiver") {
            const { lock } = projectInterestWaiver(candidate, ym, amount, crypto.randomUUID(), reason, new Date().toISOString());
            candidate = { ...candidate, v16InterestLocks: { ...candidate.v16InterestLocks, [ym]: lock } };
        }
        else {
            const proposal = planReceiptAdjustment(candidate, ym, kind, amount);
            if (!proposal.ok || proposal.deltaPaise === undefined || candidate.paidMonths?.[ym])
                return { ok: false };
            const paid = toPaise(candidate.partialPayments?.[ym]) + proposal.deltaPaise;
            if (paid < 0n ||
                paid > computeBorrowerLedger(candidate, ym).monthlyInterestPaise ||
                toPaise(paiseToRupees(paid)) !== paid)
                return { ok: false };
            candidate = {
                ...candidate,
                partialPayments: { ...candidate.partialPayments, [ym]: paiseToRupees(paid) },
            };
        }
        monthAfterMap[ym] = computeBorrowerLedger(candidate, ym).remainingThisMonthPaise;
        steps.push({ kind, isCashReceipt: false });
    }
    return {
        ok: !!steps.length,
        steps,
        beforeTotalOutstandingPaise,
        monthAfterMap,
        afterTotalOutstandingPaise: computeBorrowerLedger(candidate, active).totalPayablePaise,
    };
}
export function buildPaymentAdjustmentPreview(opt) {
    if (opt.isTargetMonthClosed)
        return {
            ok: opt.kind === "closed_month_compensating" &&
                opt.activeYm > opt.targetYm &&
                !!opt.reason.trim() &&
                opt.amountPaise > 0n,
            preservesSealedHistory: true,
        };
    return previewCombinedAdjustments(opt.borrower, opt.activeYm, [opt]);
}
export function buildCrossMonthTransferPreview({ borrower: b, fromYm, toYm, amountPaise: a, }) {
    const source = computeBorrowerLedger(b, fromYm), target = computeBorrowerLedger(b, toYm);
    if (a <= 0n ||
        fromYm === toYm ||
        a > source.paidThisMonthPaise ||
        a > target.remainingThisMonthPaise ||
        source.isClosed ||
        target.isClosed)
        return { ok: false };
    return {
        ok: true,
        fromMonthAfterRemainingPaise: source.remainingThisMonthPaise + a,
        toMonthAfterRemainingPaise: target.remainingThisMonthPaise - a,
        netTotalOutstandingChangePaise: 0n,
    };
}
export function buildPaymentReversalPreview({ borrower: b, reason }) {
    const last = b.paymentHistory?.at(-1);
    if (!last?.ym || !reason.trim())
        return { ok: false };
    const p = planReceiptAdjustment(b, last.ym, "payment_reversal", null, last.txId || last.id);
    return { ...p, reversedAmountPaise: toPaise(last.amount), requiresReceiptSelection: true };
}
export function buildDateOrModeCorrectionPreview(o) {
    const rows = o.borrower.paymentHistory?.filter((p) => (p.txId || p.id) === o.targetTxId && !p.isReversed);
    if (!o.targetTxId || !o.reason.trim() || rows?.length !== 1 || !!o.newMode === !!o.newDate)
        return { ok: false };
    if (o.newMode)
        return { ok: ["Cash", "UPI", "Bank"].includes(o.newMode), capabilityCode: "C13", newMode: o.newMode };
    return { ok: parseStrictDate(o.newDate).valid, capabilityCode: "C12", newDate: o.newDate };
}
export function buildPrincipalOrRatePreview(o) {
    if (!parseStrictDate(o.effectiveDate).valid ||
        o.effectiveDate.slice(0, 7) < o.activeYm ||
        o.borrower.isDeleted)
        return { ok: false };
    const l = computeBorrowerLedger(o.borrower, o.activeYm);
    if (l.isClosed || l.isFixedInterest || l.ratePeriod !== "monthly")
        return { ok: false };
    let newPrincipalPaise = l.principalPaise;
    let rate = String(l.effectiveRate);
    if (o.capabilityCode === "C16") {
        rate = String(o.newRatePercent);
        if (!/^\d{1,3}(\.\d{1,4})?$/.test(rate) || rateToScaled(rate) <= 0n)
            return { ok: false };
    }
    else {
        if (!["C14", "C15"].includes(o.capabilityCode) || !o.amountPaise || o.amountPaise <= 0n)
            return { ok: false };
        newPrincipalPaise += o.capabilityCode === "C14" ? -o.amountPaise : o.amountPaise;
    }
    if (newPrincipalPaise < 0n)
        return { ok: false };
    return {
        ok: true,
        retroactiveRecalcBlocked: true,
        newPrincipalPaise,
        newMonthlyInterestPaise: calcInterestPaise({ principalPaise: newPrincipalPaise, rate }),
    };
}
export function runWhatIfSimulator(o) {
    const p = buildPrincipalOrRatePreview({
        ...o,
        effectiveDate: o.activeYm + "-01",
        amountPaise: o.principalRepaymentPaise,
        capabilityCode: "C14",
    });
    if (!p.ok ||
        p.newMonthlyInterestPaise === undefined ||
        !Number.isInteger(o.horizonMonths) ||
        o.horizonMonths < 1 ||
        o.horizonMonths > 360)
        return { ok: false };
    const monthlyInterestSavedPaise = computeBorrowerLedger(o.borrower, o.activeYm).monthlyInterestPaise - p.newMonthlyInterestPaise;
    return {
        ok: true,
        monthlyInterestSavedPaise,
        horizonInterestSavedPaise: monthlyInterestSavedPaise * BigInt(o.horizonMonths),
    };
}
export function buildCashbookVoicePreview(text, day) {
    const out = /खर्च|expense|kharch/i.test(text), incoming = /आवक|income/i.test(text);
    const amountPaise = parseMarathiAmount(text)?.paise;
    return {
        ok: sanitizeAssistantInput(text).ok && parseStrictDate(day).valid && out !== incoming && !!amountPaise,
        amountPaise,
        entryType: out ? "out" : "in",
    };
}
export function neutralizeCsvCell(raw) {
    const v = /^(?:[\t\r\n]|\s*[=+@-])/.test(raw) ? "'" + raw : raw;
    return '"' + v.replaceAll('"', '""') + '"';
}
export function buildAnnualClosingAndStatement(b, year, activeYm) {
    let totalInterestCollectedPaise = 0n;
    const rows = ["Month,Collected (paise),Receipt IDs"];
    for (let i = 1; i <= 12; i++) {
        const ym = year + "-" + String(i).padStart(2, "0");
        if (ym > activeYm || ym < (b.startYm || ""))
            continue;
        const paid = computeBorrowerLedger(b, ym).collectedInMonthPaise;
        totalInterestCollectedPaise += paid;
        rows.push([
            ym,
            String(paid),
            neutralizeCsvCell((b.paymentHistory || [])
                .filter((p) => p.ym === ym)
                .map((p) => p.txId || p.id)
                .join(" ")),
        ].join(","));
    }
    return { totalInterestCollectedPaise, csvContent: rows.join("\r\n") };
}
export function resolveAppNavigationTarget(raw) {
    const isRestricted = /drop|database|delete|override/i.test(raw);
    const screenId = !isRestricted && /कॅशबुक|cashbook/i.test(raw) ? "cashbook" : undefined;
    return { ok: !!screenId, isRestricted, screenId };
}
