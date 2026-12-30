import { formatPaiseInr, fmtYmShortMr, getIstParts, toPaise, computeBorrowerLedger, getOpeningPrincipalPaise } from "./ledger-v16.js";
function pbToIstIso(val) {
    if (!val)
        return "";
    try {
        if (typeof val === "object" && val !== null) {
            const rec = val;
            if (typeof rec.toDate === "function")
                return getIstParts(rec.toDate()).isoDate;
            if (typeof rec.seconds === "number")
                return getIstParts(new Date(rec.seconds * 1000)).isoDate;
        }
        if (typeof val === "number" && val > 100000000000)
            return getIstParts(new Date(val)).isoDate;
        const s = String(val).trim();
        if (!s)
            return "";
        if (/^\d{4}-\d{2}-\d{2}$/.test(s))
            return s;
        if (s.includes("T") || s.endsWith("Z")) {
            const d = new Date(s);
            if (!Number.isNaN(d.getTime()))
                return getIstParts(d).isoDate;
        }
        const m = s.match(/^(\d{4}-\d{2}-\d{2})/);
        if (m)
            return m[1];
    }
    catch { }
    return "";
}
export function buildPassbookData(b, activeYm) {
    const ledger = computeBorrowerLedger(b, activeYm);
    const events = [];
    let extraCashP = 0n;
    let compoundP = 0n;
    let totalRedP = 0n;
    let interestCashP = 0n;
    let interestWalletP = 0n;
    const seenPrinKeys = new Set();
    (Array.isArray(b.extraPrincipals) ? b.extraPrincipals : []).forEach((x) => {
        if (!x)
            return;
        const amtP = toPaise(x.amount || 0);
        if (amtP <= 0n)
            return;
        const isComp = Boolean(x.isCompound || String(x.note || "").includes("चक्रवाढ"));
        if (isComp)
            compoundP += amtP;
        else
            extraCashP += amtP;
        const dIso = pbToIstIso(x.date) || "";
        seenPrinKeys.add(`ADD|${dIso}|${amtP}`);
        events.push({
            category: "principal",
            orderRank: 1,
            date: dIso,
            sortTs: String(x.date || ""),
            title: isComp ? "चक्रवाढ मुद्दल" : "अतिरिक्त मुद्दल",
            tag: isComp ? "🔁 चक्रवाढ (रोख नाही)" : "➕ मुद्दल वाढ",
            subNote: x.note || "",
            isNonCash: isComp,
            pDeltaP: amtP,
            iColP: 0n
        });
    });
    (Array.isArray(b.principalReductions) ? b.principalReductions : []).forEach((x) => {
        if (!x)
            return;
        const amtP = toPaise(x.amount || 0);
        if (amtP <= 0n)
            return;
        totalRedP += amtP;
        const dIso = pbToIstIso(x.date) || "";
        seenPrinKeys.add(`SUB|${dIso}|${amtP}`);
        events.push({
            category: "principal",
            orderRank: 1,
            date: dIso,
            sortTs: String(x.date || ""),
            title: "मुद्दल परत",
            tag: "➖ मुद्दल कपात",
            subNote: x.note || "",
            isNonCash: false,
            pDeltaP: -amtP,
            iColP: 0n
        });
    });
    (Array.isArray(b.principalHistory) ? b.principalHistory : []).forEach((x, idx) => {
        if (!x)
            return;
        const rawP = toPaise(x.delta ?? x.amount ?? 0);
        if (rawP === 0n)
            return;
        const dIso = pbToIstIso(x.date) || "";
        const absP = rawP < 0n ? -rawP : rawP;
        const isRed = x.type === "SUB" || x.type === "RED" || x.type === "REDUCTION" || rawP < 0n;
        const baseSig = `${isRed ? "SUB" : "ADD"}|${dIso}|${absP}`;
        const entryId = String(x.id || "").trim();
        const sig = entryId ? `${baseSig}|${entryId}` : `${baseSig}#${idx}`;
        if (seenPrinKeys.has(baseSig) && !entryId) {
            seenPrinKeys.delete(baseSig);
            return;
        }
        if (seenPrinKeys.has(sig))
            return;
        seenPrinKeys.add(sig);
        if (isRed)
            totalRedP += absP;
        else
            extraCashP += absP;
        events.push({
            category: "principal",
            orderRank: 1,
            date: dIso,
            sortTs: String(x.date || ""),
            title: isRed ? "मुद्दल परत" : "अतिरिक्त मुद्दल",
            tag: isRed ? "➖ मुद्दल कपात" : "➕ मुद्दल वाढ",
            subNote: x.note || "",
            isNonCash: false,
            pDeltaP: isRed ? -absP : absP,
            iColP: 0n
        });
    });
    (Array.isArray(b.paymentHistory) ? b.paymentHistory : []).forEach((x) => {
        if (!x || x.isReversed)
            return;
        if (x.type === "PAYMENT_REVERSAL") {
            const revP = toPaise(x.reversedAmount || 0);
            const ymLbl = x.ym ? fmtYmShortMr(x.ym) : "";
            events.push({
                category: "interest",
                orderRank: 1,
                date: pbToIstIso(x.date) || "",
                sortTs: String(x.date || ""),
                title: "पेमेंट Reset (रद्द)",
                tag: `↺ रद्द: ${revP > 0n ? formatPaiseInr(revP) : "₹0"}${ymLbl ? ` • ${ymLbl}` : ""}`,
                subNote: x.note || "",
                isNonCash: true,
                pDeltaP: 0n,
                iColP: 0n
            });
            return;
        }
        const amtP = toPaise(x.amount || 0);
        if (amtP <= 0n)
            return;
        const modeStr = String(x.mode || "Cash").trim();
        const isWallet = modeStr.toLowerCase() === "advance wallet";
        if (isWallet)
            interestWalletP += amtP;
        else
            interestCashP += amtP;
        const ymLbl = x.ym ? fmtYmShortMr(x.ym) : "";
        const tagTxt = isWallet
            ? `👛 वॉलेट लागू (रोख नाही)${ymLbl ? ` • ${ymLbl}` : ""}`
            : `💰 ${modeStr}${ymLbl ? ` • ${ymLbl}` : ""}`;
        events.push({
            category: "interest",
            orderRank: 1,
            date: pbToIstIso(x.date) || "",
            sortTs: String(x.date || ""),
            title: x.type === "PAST_DUE_PAID" ? "मागील बाकी जमा" : "व्याज जमा",
            tag: tagTxt,
            subNote: x.note || "",
            isNonCash: isWallet,
            pDeltaP: 0n,
            iColP: amtP
        });
    });
    let corrNetP = 0n;
    (Array.isArray(b.receiptCorrections) ? b.receiptCorrections : []).forEach((x) => {
        if (!x || x.isReversed)
            return;
        const deltaNum = Number(x.delta || 0);
        if (!Number.isFinite(deltaNum) || deltaNum === 0)
            return;
        const deltaP = deltaNum < 0 ? -toPaise(-deltaNum) : toPaise(deltaNum);
        corrNetP += deltaP;
        const ymLbl = x.ym ? fmtYmShortMr(x.ym) : "";
        events.push({
            category: "interest",
            orderRank: 1,
            date: pbToIstIso(x.correctedAt || x.date) || "",
            sortTs: String(x.correctedAt || x.date || ""),
            title: "पावती दुरुस्ती",
            tag: `📝 ${deltaP >= 0n ? "+" : "-"}${formatPaiseInr(deltaP >= 0n ? deltaP : -deltaP)}${ymLbl ? ` • ${ymLbl}` : ""}`,
            subNote: x.reason || x.note || "",
            isNonCash: false,
            pDeltaP: 0n,
            iColP: deltaP
        });
    });
    interestCashP += corrNetP;
    if (interestCashP < 0n)
        interestCashP = 0n;
    const openingP = getOpeningPrincipalPaise(b);
    const autoFixed = false;
    (Array.isArray(b.principalAdjustments) ? b.principalAdjustments : []).forEach((adj) => {
        if (!adj)
            return;
        const adjDt = pbToIstIso(adj.date) || (adj.ym ? `${String(adj.ym).slice(0, 7)}-01` : "");
        events.push({
            category: "principal",
            orderRank: 2,
            date: adjDt,
            sortTs: String(adj.date || adjDt),
            title: "मुद्दल दुरुस्ती",
            tag: "खाते बदल",
            subNote: "",
            isNonCash: true,
            pDeltaP: toPaise(adj.amount || 0),
            iColP: 0n
        });
    });
    if (openingP > 0n || b.loanDate || b.createdAt) {
        events.push({
            category: "principal",
            orderRank: 0,
            date: pbToIstIso(b.loanDate || b.createdAt) || "",
            sortTs: String(b.loanDate || b.createdAt || ""),
            title: "कर्ज सुरुवात",
            tag: `🏦 दर: ${Number(b.rate || 0)}% (${ledger.interestType === "flat" ? "Flat" : "Reducing"})`,
            subNote: b.guarantor ? `जामीनदार: ${b.guarantor}` : "",
            isNonCash: false,
            pDeltaP: openingP,
            iColP: 0n
        });
    }
    if (ledger.isClosed && b.settlement) {
        const s = b.settlement;
        const sAmtP = toPaise(s.amount || 0);
        events.push({
            category: "principal",
            orderRank: 2,
            date: pbToIstIso(s.closedAt || s.date) || "",
            sortTs: String(s.closedAt || s.date || ""),
            title: "खाते बंद सेटलमेंट",
            tag: `🔒 एकूण जमा: ${formatPaiseInr(sAmtP)}`,
            subNote: String(s.note || "खाते पूर्ण बंद"),
            isNonCash: false,
            pDeltaP: 0n,
            iColP: 0n
        });
    }
    events.sort((a, c) => {
        if (a.orderRank === 0 && c.orderRank !== 0)
            return -1;
        if (c.orderRank === 0 && a.orderRank !== 0)
            return 1;
        const dCmp = String(a.date || "").localeCompare(String(c.date || ""));
        if (dCmp !== 0)
            return dCmp;
        if (a.orderRank !== c.orderRank)
            return a.orderRank - c.orderRank;
        return String(a.sortTs || "").localeCompare(String(c.sortTs || ""));
    });
    let balP = 0n;
    events.forEach((ev) => {
        balP += ev.pDeltaP;
        if (balP < 0n)
            balP = 0n;
        ev.balAfterP = balP;
    });
    const finalPrincipalP = ledger.isClosed ? 0n : balP;
    const totalInterestP = interestCashP + interestWalletP;
    const pendingIntP = ledger.isClosed ? 0n : ledger.totalPayablePaise;
    const walletBalP = ledger.walletBalancePaise;
    const grossSettleP = finalPrincipalP + pendingIntP;
    const netSettleP = grossSettleP > walletBalP ? grossSettleP - walletBalP : 0n;
    return {
        ledger,
        events,
        autoFixed,
        totals: {
            openingP,
            extraCashP,
            compoundP,
            totalRedP,
            finalPrincipalP,
            interestCashP,
            interestWalletP,
            totalInterestP,
            pendingIntP,
            walletBalP,
            netSettleP
        }
    };
}
