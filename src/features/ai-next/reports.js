import { computeBorrowerLedger, getIstParts, fmtYmMr, formatPaiseInr, getIstTodayIso, toPaise, } from "../../core/ledger-v16.js";
export function getBorrowerPendingMonthsReport(b, ym, hidden = false, asOfIso = getIstTodayIso()) {
    const l = computeBorrowerLedger(b, ym, { asOfIso });
    const months = l.pastPendingMonths.map((m) => ({ ym: m.ym, remainingPaise: m.remainingPaise }));
    if (l.remainingThisMonthPaise > 0n)
        months.push({ ym, remainingPaise: l.remainingThisMonthPaise });
    months.sort((a, b) => a.ym.localeCompare(b.ym));
    const totalPendingPaise = l.pastDuePaise + l.remainingThisMonthPaise;
    const totalPendingText = formatPaiseInr(totalPendingPaise, false, hidden);
    return {
        months,
        totalPendingPaise,
        totalPendingText,
        totalPendingMonths: months.length,
        yearsCovered: [...new Set(months.map((m) => Number(m.ym.slice(0, 4))))],
        summaryMr: months.length +
            " महिने बाकी · " +
            totalPendingText +
            "\n" +
            months.map((m) => fmtYmMr(m.ym) + "  " + formatPaiseInr(m.remainingPaise, false, hidden)).join("\n"),
    };
}
export function getBorrowerSpecificMonthDetails(b, ym, _hidden = false, asOfIso = getIstTodayIso()) {
    return {
        ...computeBorrowerLedger(b, ym, { asOfIso }),
        paymentsCount: b.paymentHistory?.filter((p) => p.ym === ym).length || 0,
    };
}
export function buildAutoSplitPreview(b, amount, ym, hidden = false) {
    if (amount <= 0n)
        throw new Error("Invalid split");
    const allocations = [];
    for (const m of getBorrowerPendingMonthsReport(b, ym, hidden).months) {
        const appliedPaise = amount < m.remainingPaise ? amount : m.remainingPaise;
        allocations.push({ ym: m.ym, appliedPaise });
        amount -= appliedPaise;
        if (!amount)
            break;
    }
    return { allocations, excessPaise: amount };
}
export function buildSafeCommunicationPreview(type, b, ym, hidden = false, business = "") {
    const mobile = b.mobile || "";
    if (!/^[6-9]\d{9}$/.test(mobile) || !["call", "sms", "whatsapp"].includes(type) || hidden)
        return { ok: false, type };
    const report = getBorrowerPendingMonthsReport(b, ym);
    const messageTextMr = business + " · " + report.totalPendingMonths + " महिन्यांचे व्याज बाकी " + report.totalPendingText;
    const msg = encodeURIComponent(messageTextMr);
    const uri = type === "call"
        ? "tel:+91" + mobile
        : type === "sms"
            ? "sms:+91" + mobile + "?body=" + msg
            : "https://wa.me/91" + mobile + "?text=" + msg;
    return { type, ok: true, uri, messageTextMr, requiresUserTap: true };
}
export function getOverdueBorrowersList(bs, ym, min = 1, year, hidden = false) {
    return bs
        .filter((b) => !b.isDeleted && b.accountStatus !== "closed")
        .map((b) => {
        const pendingMonthsCount = getBorrowerPendingMonthsReport(b, ym, hidden).months.filter((m) => !year || m.ym.startsWith(year + "-")).length;
        return { name: b.name, pendingMonthsCount };
    })
        .filter((row) => row.pendingMonthsCount >= min)
        .sort((a, b) => b.pendingMonthsCount - a.pendingMonthsCount);
}
export function getDailyVasuliBriefing(state, day, receipts) {
    const active = state.borrowers.filter((b) => !b.isDeleted && b.accountStatus !== "closed");
    const todayPromises = active.flatMap((b) => b.promiseList?.filter((p) => p.date === day && p.status === "pending") || []);
    let todayCollectedPaise = 0n, totalCollectedPaise = 0n;
    for (const b of state.borrowers) {
        if (b.isDeleted)
            continue;
        totalCollectedPaise += computeBorrowerLedger(b, state.activeYm, { asOfIso: day }).collectedInMonthPaise;
        // The live UI supplies the receipt book, which already applies correction and reversal semantics.
        if (receipts)
            continue;
        for (const p of b.paymentHistory || []) {
            const date = p.date || p.ts;
            if (!date || p.mode === "Advance Wallet" || p.type === "COMPOUND")
                continue;
            const iso = date.length === 10 ? date : getIstParts(new Date(date)).isoDate;
            if (iso === day)
                todayCollectedPaise += toPaise(p.amount);
        }
    }
    for (const receipt of receipts || []) {
        if (receipt.date === day && receipt.mode !== "Advance Wallet")
            todayCollectedPaise += toPaise(receipt.amount);
    }
    const summaryMr = "आजची प्रत्यक्ष वसुली " +
        formatPaiseInr(todayCollectedPaise, false, state.ui.hideAmounts) +
        " · महिना " +
        formatPaiseInr(totalCollectedPaise, false, state.ui.hideAmounts) +
        "\nचालू खाती " +
        active.length +
        " · आजची आश्वासने " +
        todayPromises.length +
        " · ऑफलाइन रांगेत " +
        state.ui.pendingOfflineCount;
    return {
        todayCollectedPaise,
        totalCollectedPaise,
        activeAccounts: active.length,
        todayPromises,
        summaryMr,
    };
}
export function checkDuplicatePaymentsReadOnly(bs, ym) {
    const groups = new Map();
    for (const b of bs)
        for (const p of b.paymentHistory || []) {
            if (p.ym !== ym || b.isDeleted)
                continue;
            const key = JSON.stringify([b.id, p.date, p.mode, String(toPaise(p.amount))]);
            const ids = groups.get(key) || new Set();
            ids.add(p.txId || p.id || "");
            groups.set(key, ids);
        }
    return [...groups.values()]
        .filter((ids) => ids.size > 1)
        .map((ids) => ({ count: ids.size, verified: false }));
}
export function buildPostPaymentBreakdown(b, target, active, amount, day, hidden, id = "") {
    const l = computeBorrowerLedger(b, target, { asOfIso: day });
    const alreadyAppliedInLedger = !!id && b.paymentIds?.[id] === true;
    const targetRemainingAfterPaise = l.remainingThisMonthPaise - (alreadyAppliedInLedger ? 0n : amount);
    if (targetRemainingAfterPaise < 0n)
        throw new Error("Allocation requires review");
    const otherPendingMonths = getBorrowerPendingMonthsReport(b, active, hidden, day).months.filter((m) => m.ym !== target);
    const otherPendingTotalPaise = otherPendingMonths.reduce((n, m) => n + m.remainingPaise, 0n);
    return {
        targetMonthlyInterestPaise: l.monthlyInterestPaise,
        targetRemainingAfterPaise,
        otherPendingMonths,
        otherPendingTotalPaise,
        grandTotalPendingPaise: otherPendingTotalPaise + targetRemainingAfterPaise,
        grandTotalPendingMonths: otherPendingMonths.length + (targetRemainingAfterPaise ? 1 : 0),
        principalPaise: l.principalPaise,
        alreadyAppliedInLedger,
        committedSummaryMr: targetRemainingAfterPaise
            ? "अजून बाकी " + formatPaiseInr(targetRemainingAfterPaise, false, hidden)
            : "पूर्ण जमा झाले",
    };
}
export function buildCommittedPaymentSummary(b, target, active, amount, day, hidden, business, id) {
    return {
        breakdown: buildPostPaymentBreakdown(b, target, active, amount, day, hidden, id),
        actions: ["call", "whatsapp", "sms"].map((t) => buildSafeCommunicationPreview(t, b, active, hidden, business)),
    };
}
export function executeReadOnlyCommand(c, s, day) {
    if (c.ok && c.intent === "AUDIT_CHECK") {
        const details = inspectDuplicatePaymentsDetailed(s.borrowers);
        return {
            ok: true,
            replyMr: "सत्यापित डुप्लिकेट ID " + details.verifiedDuplicateIds.length + " · नोंद आपोआप हटवली जात नाही",
        };
    }
    const b = s.borrowers.find((x) => x.id === c.borrowerId && !x.isDeleted);
    if (!c.ok || !b || s.ui.hideAmounts)
        return { ok: false, replyMr: "खाते आणि रक्कम तपासा." };
    const ym = c.targetYm;
    const pendingMonthsReport = getBorrowerPendingMonthsReport(b, ym, false, day);
    const l = getBorrowerSpecificMonthDetails(b, ym, false, day);
    const communicationPreview = c.requiresUserTap
        ? buildSafeCommunicationPreview(c.intent === "CALL_BORROWER" ? "call" : c.intent === "SMS_REMINDER" ? "sms" : "whatsapp", b, ym)
        : undefined;
    const actionPreview = c.isCollect &&
        c.amountPaise &&
        c.amountPaise <= l.remainingThisMonthPaise &&
        !l.isClosed &&
        (!b.startYm || ym >= b.startYm)
        ? {
            ledgerMonth: ym,
            paymentDate: c.paymentDate,
            amountPaise: c.amountPaise,
            docVersion: b.docVersion,
            requiresConfirmation: true,
            postPaymentBreakdown: buildPostPaymentBreakdown(b, ym, s.activeYm, c.amountPaise, day, false),
        }
        : undefined;
    let replyMr = b.name +
        " · " +
        fmtYmMr(ym) +
        "\nमुद्दल " +
        formatPaiseInr(l.principalPaise) +
        " · व्याज " +
        formatPaiseInr(l.monthlyInterestPaise) +
        " · जमा " +
        formatPaiseInr(l.paidThisMonthPaise) +
        "\nदेय व्याज व शुल्क " +
        formatPaiseInr(l.totalPayablePaise) +
        "\n" +
        pendingMonthsReport.summaryMr;
    if (actionPreview) {
        const bd = actionPreview.postPaymentBreakdown;
        replyMr +=
            "\nव्याजात जमा केल्यास अजून बाकी " +
                formatPaiseInr(bd.targetRemainingAfterPaise) +
                (s.activeYm === ym ? "\nमागील इतर बाकी " : "\n" + fmtYmMr(s.activeYm) + " पर्यंत इतर बाकी ") +
                formatPaiseInr(bd.otherPendingTotalPaise);
    }
    return {
        ok: true,
        activeBorrowerId: b.id,
        activeBorrowerName: b.name,
        pendingMonthsReport,
        replyMr,
        communicationPreview,
        actionPreview,
        shouldOpenAccountId: b.id,
    };
}
export function inspectDuplicatePaymentsDetailed(bs) {
    const ids = new Map(), groups = new Map();
    for (const b of bs)
        for (const p of b.paymentHistory || []) {
            const id = p.txId || p.id;
            if (id)
                ids.set(id, (ids.get(id) || 0) + 1);
            const key = JSON.stringify([b.id, p.date, p.mode, String(toPaise(p.amount))]);
            groups.set(key, (groups.get(key) || 0) + 1);
        }
    return {
        verifiedDuplicateIds: [...ids].filter(([, n]) => n > 1).map(([txId, count]) => ({ txId, count })),
        suspectedSameAmountDate: [...groups.values()].filter((n) => n > 1),
    };
}
