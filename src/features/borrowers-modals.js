// व्याज Infinity X - ग्राहक Passbook, Digital Receipt, Vachan Chitthi, Docs व Drill-List Modals (src-ts/features/borrowers-modals.ts)
import { getState, getUnifiedMonthReport } from "../core/store.js";
import { formatRupeesInr, formatPaiseInr, fmtYmMr, fmtYmShortMr, getIstTodayIso, getIstCurrentYm, getIstParts, toPaise, computeBorrowerLedger, getOpeningPrincipalPaise } from "../core/ledger-v16.js";
import { listBorrowerDocuments, addBorrowerDocument, deleteBorrowerDocument } from "../data/borrowers-repo.js";
import { buildSafeUpiUri, generateQrSvgDataUrl } from "../ui/qr-offline.js";
import { esc, isSafeImageDataUrl, cleanMobile, fmtDateShort, showToast, openWhatsApp, openModal, closeModal, openConfirmDialog, printPureWhiteA4 } from "../ui/dom-utils.js";
// कोणतीही तारीख किंवा UTC Timestamp अचूक IST तारखेत (YYYY-MM-DD) रूपांतरित करा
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
    catch { /* ignore */ }
    return "";
}
// Passbook साठी सर्व नोंदी, Auto-Fix सुरुवातीचे मुद्दल आणि BigInt बेरीज तयार करा (Read-Only + Reversal सपोर्ट)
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
    (Array.isArray(b.principalHistory) ? b.principalHistory : []).forEach((x) => {
        if (!x)
            return;
        const rawP = toPaise(x.delta ?? x.amount ?? 0);
        if (rawP === 0n)
            return;
        const dIso = pbToIstIso(x.date) || "";
        const absP = rawP < 0n ? -rawP : rawP;
        const isRed = x.type === "SUB" || x.type === "RED" || x.type === "REDUCTION" || rawP < 0n;
        const sig = `${isRed ? "SUB" : "ADD"}|${dIso}|${absP}`;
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
    (Array.isArray(b.receiptCorrections) ? b.receiptCorrections : []).forEach((x) => {
        if (!x || x.isReversed)
            return;
        const deltaNum = Number(x.delta || 0);
        if (!Number.isFinite(deltaNum) || deltaNum === 0)
            return;
        const deltaP = deltaNum < 0 ? -toPaise(-deltaNum) : toPaise(deltaNum);
        interestCashP += deltaP;
        if (interestCashP < 0n)
            interestCashP = 0n;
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
export function openPassbookModal(b) {
    let pbTab = "all";
    const renderInner = () => {
        try {
            const st = getState();
            const liveB = (st.borrowers || []).find((x) => x && x.id === b.id) || b;
            const activeYm = st.activeYm || getIstCurrentYm();
            const hide = st.ui.hideAmounts;
            const fmtP = (p) => (hide ? "₹••••" : formatPaiseInr(p));
            const data = buildPassbookData(liveB, activeYm);
            const t = data.totals;
            const l = data.ledger;
            const prinEvents = data.events.filter((ev) => ev.category === "principal");
            const intEvents = data.events.filter((ev) => ev.category === "interest");
            const visible = pbTab === "principal" ? prinEvents : pbTab === "interest" ? intEvents : data.events;
            const rowsHtml = visible.length
                ? visible.map((ev) => {
                    let pCell = `<span class="muted">-</span>`;
                    if (ev.pDeltaP > 0n) {
                        const cls = ev.isNonCash ? "warn-text" : "gold-text";
                        pCell = `<strong class="${cls}">+${fmtP(ev.pDeltaP)}</strong>`;
                    }
                    else if (ev.pDeltaP < 0n) {
                        pCell = `<strong class="ok">-${fmtP(-ev.pDeltaP)}</strong>`;
                    }
                    const iCell = ev.iColP > 0n
                        ? `<strong class="${ev.isNonCash ? "purple-text" : "ok"}">+${fmtP(ev.iColP)}</strong>`
                        : ev.iColP < 0n
                            ? `<strong class="err">-${fmtP(-ev.iColP)}</strong>`
                            : `<span class="muted">-</span>`;
                    return `
              <tr style="${ev.isNonCash ? "background:rgba(229,169,82,0.06);" : ""}">
                <td style="white-space:nowrap;">${esc(fmtDateShort(ev.date))}</td>
                <td>
                  <strong>${esc(ev.title)}</strong>
                  <div style="font-size:0.67rem; color:${ev.isNonCash ? "var(--warn)" : "var(--accent)"};">${esc(ev.tag)}</div>
                  ${ev.subNote ? `<div class="muted" style="font-size:0.65rem;">${esc(ev.subNote)}</div>` : ""}
                </td>
                <td style="white-space:nowrap;">${pCell}</td>
                <td style="white-space:nowrap;"><strong>${fmtP(ev.balAfterP || 0n)}</strong></td>
                <td style="white-space:nowrap;">${iCell}</td>
              </tr>
            `;
                }).join("")
                : `<tr><td colspan="5" class="muted" style="text-align:center; padding:16px;">या विभागात कोणतीही नोंद नाही.</td></tr>`;
            const settleObj = liveB.settlement;
            const settleHtml = l.isClosed
                ? `
          <div class="meta-box" style="margin-bottom:8px; border-left:3px solid var(--accent-2);">
            <div class="row-between">
              <div>
                <div style="font-weight:800; font-size:0.78rem;">🔒 खाते बंद (Final Settlement)</div>
                <div class="muted" style="font-size:0.68rem;">दिनांक: ${esc(fmtDateShort(settleObj?.date))}${settleObj?.note ? ` • ${esc(settleObj.note)}` : ""}</div>
              </div>
              <strong class="ok" style="font-size:0.95rem;">${formatRupeesInr(settleObj?.amount || 0, hide)}</strong>
            </div>
          </div>
        `
                : `
          <div class="meta-box" style="margin-bottom:8px; border-left:3px solid var(--accent);">
            <div class="row-between">
              <div style="min-width:0;">
                <div style="font-weight:800; font-size:0.78rem;">🧾 आज खाते बंद रक्कम (Full Settlement)</div>
                <div class="muted" style="font-size:0.66rem;">
                  मुद्दल ${fmtP(t.finalPrincipalP)} + बाकी व्याज ${fmtP(t.pendingIntP)}${t.walletBalP > 0n ? ` − वॉलेट ${fmtP(t.walletBalP)}` : ""}
                </div>
              </div>
              <strong style="color:var(--accent); font-size:0.98rem; white-space:nowrap;">${fmtP(t.netSettleP)}</strong>
            </div>
          </div>
        `;
            const html = `
        <div class="modal-head">
          <div>
            <h3>📖 Passbook — ${esc(liveB.name)}</h3>
            <div class="muted" style="font-size:0.69rem;">
              दर: ${Number(l.effectiveRate ?? liveB.rate ?? 0)}% • सुरू: ${esc(fmtYmMr(liveB.startYm || activeYm))}${data.autoFixed ? ` • <span class="ok">Auto-Fixed</span>` : ""}
            </div>
          </div>
          <div class="row" style="gap:5px;">
            <button type="button" class="primary xs" id="pbPdfBtn">🖨️ PDF</button>
            <button type="button" class="teal xs" id="pbWaBtn">💬 WA</button>
            <button type="button" class="xs" id="pbCloseBtn">✕</button>
          </div>
        </div>

        ${settleHtml}

        <div class="grid-2" style="margin-bottom:8px; gap:6px;">
          <div class="meta-box" style="padding:7px 9px; border-left:3px solid var(--gold);">
            <div class="muted" style="font-size:0.67rem;">🏦 शिल्लक मुद्दल</div>
            <div class="gold-text" style="font-size:0.98rem; font-weight:900;">${fmtP(t.finalPrincipalP)}</div>
            <div class="muted" style="font-size:0.62rem;">
              मूळ ${fmtP(t.openingP)} + अति. ${fmtP(t.extraCashP)} − परत ${fmtP(t.totalRedP)}${t.compoundP > 0n ? ` • चक्रवाढ ${fmtP(t.compoundP)}` : ""}
            </div>
          </div>
          <div class="meta-box" style="padding:7px 9px; border-left:3px solid var(--accent-2);">
            <div class="muted" style="font-size:0.67rem;">💰 एकूण जमा व्याज</div>
            <div class="ok" style="font-size:0.98rem; font-weight:900;">${fmtP(t.totalInterestP)}</div>
            <div class="muted" style="font-size:0.62rem;">
              बाकी व्याज: <strong class="${t.pendingIntP > 0n ? "err" : "ok"}">${fmtP(t.pendingIntP)}</strong>${t.interestWalletP > 0n ? ` • वॉलेट: ${fmtP(t.interestWalletP)}` : ""}
            </div>
          </div>
        </div>

        <div class="tab-row-3">
          <button type="button" class="seg-btn ${pbTab === "all" ? "is-active" : ""}" data-pbtab="all">📋 सर्व (${data.events.length})</button>
          <button type="button" class="seg-btn ${pbTab === "principal" ? "is-active" : ""}" data-pbtab="principal">🏦 फक्त मुद्दल (${prinEvents.length})</button>
          <button type="button" class="seg-btn ${pbTab === "interest" ? "is-active" : ""}" data-pbtab="interest">💰 फक्त व्याज (${intEvents.length})</button>
        </div>

        <div style="overflow-x:auto; max-height:46vh; overflow-y:auto;">
          <table class="data-tbl">
            <thead>
              <tr>
                <th>तारीख</th>
                <th>तपशील</th>
                <th>मुद्दल (+/-)</th>
                <th>मुद्दल शिल्लक</th>
                <th>व्याज जमा</th>
              </tr>
            </thead>
            <tbody>${rowsHtml}</tbody>
            <tfoot>
              <tr style="border-top:2px solid rgba(148,163,184,0.35); background:rgba(15,23,42,0.35);">
                <td colspan="2"><strong>एकूण अंतिम हिशोब</strong></td>
                <td style="white-space:nowrap;"><span class="muted" style="font-size:0.68rem;">अति.+${fmtP(t.extraCashP + t.compoundP)} / -${fmtP(t.totalRedP)}</span></td>
                <td style="white-space:nowrap;"><strong class="gold-text">${fmtP(t.finalPrincipalP)}</strong></td>
                <td style="white-space:nowrap;"><strong class="ok">${fmtP(t.totalInterestP)}</strong></td>
              </tr>
            </tfoot>
          </table>
        </div>
      `;
            openModal("passbookModal", html, {
                maxWidth: "780px",
                onAfterRender: (card) => {
                    if (!card)
                        return;
                    card.querySelector("#pbCloseBtn")?.addEventListener("click", () => closeModal("passbookModal"));
                    card.querySelectorAll("[data-pbtab]").forEach((btn) => {
                        btn.addEventListener("click", () => {
                            pbTab = btn.getAttribute("data-pbtab");
                            renderInner();
                        });
                    });
                    card.querySelector("#pbPdfBtn")?.addEventListener("click", () => {
                        const biz = String(st.profile?.bizName || "व्याज हिशोब वही");
                        const pdfRows = data.events.map((ev, i) => {
                            const pTxt = ev.pDeltaP > 0n ? `+${formatPaiseInr(ev.pDeltaP)}` : ev.pDeltaP < 0n ? `-${formatPaiseInr(-ev.pDeltaP)}` : "-";
                            const iTxt = ev.iColP > 0n ? `+${formatPaiseInr(ev.iColP)}` : ev.iColP < 0n ? `-${formatPaiseInr(-ev.iColP)}` : "-";
                            return `
                <tr>
                  <td>${i + 1}</td>
                  <td>${esc(fmtDateShort(ev.date))}</td>
                  <td><strong>${esc(ev.title)}</strong><br/><span style="font-size:11px; color:#555;">${esc(ev.tag)}${ev.subNote ? ` • ${esc(ev.subNote)}` : ""}</span></td>
                  <td class="pw-num">${pTxt}</td>
                  <td class="pw-num"><strong>${formatPaiseInr(ev.balAfterP || 0n)}</strong></td>
                  <td class="pw-num">${iTxt}</td>
                </tr>
              `;
                        }).join("") || `<tr><td colspan="6" style="text-align:center;">नोंद नाही</td></tr>`;
                        printPureWhiteA4(`
              <div class="pw-head">
                <div>
                  <h2 class="pw-title">${esc(biz)} — ग्राहक Passbook</h2>
                  <div class="pw-sub">ग्राहक: <strong>${esc(b.name)}</strong>${cleanMobile(b.mobile) ? ` • 📱 ${esc(cleanMobile(b.mobile))}` : ""} • दर: ${Number(b.rate || 0)}%</div>
                </div>
                <div class="pw-sub">दिनांक: ${esc(fmtDateShort(getIstTodayIso()))}</div>
              </div>
              <table class="pw-tbl" style="margin-bottom:10px;">
                <tbody>
                  <tr>
                    <td><strong>सुरुवात मुद्दल:</strong> ${formatPaiseInr(t.openingP)}</td>
                    <td><strong>शिल्लक मुद्दल:</strong> ${formatPaiseInr(t.finalPrincipalP)}</td>
                    <td><strong>एकूण जमा व्याज:</strong> ${formatPaiseInr(t.totalInterestP)}</td>
                  </tr>
                  <tr>
                    <td><strong>अतिरिक्त / परत:</strong> +${formatPaiseInr(t.extraCashP + t.compoundP)} / -${formatPaiseInr(t.totalRedP)}</td>
                    <td><strong>सध्या बाकी व्याज:</strong> ${formatPaiseInr(t.pendingIntP)}</td>
                    <td><strong>खाते बंद रक्कम:</strong> <strong>${l.isClosed ? "खाते बंद" : formatPaiseInr(t.netSettleP)}</strong></td>
                  </tr>
                </tbody>
              </table>
              <table class="pw-tbl">
                <thead>
                  <tr><th>क्र.</th><th>तारीख</th><th>तपशील</th><th class="pw-num">मुद्दल (+/-)</th><th class="pw-num">मुद्दल शिल्लक</th><th class="pw-num">व्याज जमा</th></tr>
                </thead>
                <tbody>${pdfRows}</tbody>
                <tfoot>
                  <tr>
                    <td colspan="4"><strong>एकूण अंतिम हिशोब</strong></td>
                    <td class="pw-num"><strong>${formatPaiseInr(t.finalPrincipalP)}</strong></td>
                    <td class="pw-num"><strong>${formatPaiseInr(t.totalInterestP)}</strong></td>
                  </tr>
                </tfoot>
              </table>
            `);
                    });
                    card.querySelector("#pbWaBtn")?.addEventListener("click", () => {
                        const biz = String(st.profile?.bizName || "व्याज हिशोब वही");
                        const msg = [
                            `📖 *Passbook स्टेटमेंट — ${biz}*`,
                            `• ग्राहक: *${b.name}*`,
                            `• दिनांक: ${fmtDateShort(getIstTodayIso())}`,
                            `----------------------`,
                            `🏦 सुरुवात मुद्दल: ${formatPaiseInr(t.openingP)}`,
                            t.extraCashP > 0n ? `➕ अतिरिक्त मुद्दल: ${formatPaiseInr(t.extraCashP)}` : "",
                            t.compoundP > 0n ? `🔁 चक्रवाढ मुद्दल: ${formatPaiseInr(t.compoundP)}` : "",
                            t.totalRedP > 0n ? `➖ परत मुद्दल: ${formatPaiseInr(t.totalRedP)}` : "",
                            `✅ *सध्याचे शिल्लक मुद्दल: ${formatPaiseInr(t.finalPrincipalP)}*`,
                            `----------------------`,
                            `💰 आतापर्यंत एकूण जमा व्याज: *${formatPaiseInr(t.totalInterestP)}*`,
                            `⚠️ सध्या बाकी व्याज: *${formatPaiseInr(t.pendingIntP)}*`,
                            t.walletBalP > 0n ? `👛 अ‍ॅडव्हान्स वॉलेट: ${formatPaiseInr(t.walletBalP)}` : "",
                            !l.isClosed ? `🧾 *आज खाते बंद रक्कम: ${formatPaiseInr(t.netSettleP)}*` : `🔒 स्थिती: खाते बंद`
                        ].filter(Boolean).join("\n");
                        openWhatsApp(b.mobile, msg);
                    });
                }
            });
        }
        catch (err) {
            showToast("❌ Passbook एरर: " + (err?.message || "अज्ञात एरर"), "err");
        }
    };
    renderInner();
}
// १००% ऑफलाइन Vector UPI QR डिजिटल पावती (बाहेरील सर्व्हरशिवाय • प्रिंटमध्येही स्पष्ट QR)
export function openDigitalReceiptModal(b, ledger, activeYm) {
    const { profile } = getState();
    const biz = String(profile?.bizName || "व्याज हिशोब वही");
    const upi = String(profile?.upiId || "").trim();
    const qrAmt = ledger.totalPayable > 0 ? ledger.totalPayable : ledger.monthlyInterest;
    const upiUri = upi
        ? buildSafeUpiUri({ upiId: upi, payeeName: biz, amount: qrAmt, note: `Vyaj ${b.name || ""}` })
        : "";
    const qrDataUrl = upiUri ? generateQrSvgDataUrl(upiUri) : "";
    const paperHtml = `
    <div class="pw-head">
      <div><h2 class="pw-title">${esc(biz)} — डिजिटल पावती</h2><div class="pw-sub">${esc([profile?.ownerName, profile?.mobile].filter(Boolean).join(" • "))}</div></div>
      <div class="pw-sub">दिनांक: ${esc(fmtDateShort(getIstTodayIso()))}</div>
    </div>
    <table class="pw-tbl">
      <tbody>
        <tr><td><strong>ग्राहक</strong></td><td>${esc(b.name)} (${esc(cleanMobile(b.mobile) || "-")})</td></tr>
        <tr><td><strong>महिना</strong></td><td>${esc(fmtYmMr(activeYm))}</td></tr>
        <tr><td><strong>चालू मुद्दल</strong></td><td class="pw-num">₹${ledger.principal.toLocaleString("en-IN")}</td></tr>
        <tr><td><strong>मासिक व्याज</strong></td><td class="pw-num">₹${ledger.monthlyInterest.toLocaleString("en-IN")}</td></tr>
        <tr><td><strong>या महिन्यात जमा</strong></td><td class="pw-num">₹${ledger.collectedInMonth.toLocaleString("en-IN")}</td></tr>
        <tr><td><strong>एकूण बाकी</strong></td><td class="pw-num"><strong>₹${ledger.totalPayable.toLocaleString("en-IN")}</strong></td></tr>
      </tbody>
    </table>
    ${qrDataUrl ? `
      <div style="text-align:center; margin-top:14px;">
        <img src="${qrDataUrl}" alt="UPI QR" style="width:155px; height:155px; border:1px solid #cbd5e1; padding:4px; background:#fff;" />
        <div style="font-size:12px; margin-top:4px;"><strong>UPI Scan & Pay (₹${qrAmt.toLocaleString("en-IN")})</strong> • ${esc(upi)}</div>
      </div>
    ` : ""}
  `;
    openModal("receiptModal", `
    <div class="modal-head">
      <h3>🧾 डिजिटल पावती व ऑफलाइन UPI QR</h3>
      <button type="button" class="sm" id="rcCloseBtn">✕ बंद</button>
    </div>
    <div class="meta-box" style="margin-bottom:10px;">
      <div class="row-between"><strong>${esc(b.name)}</strong><span class="badge">${esc(fmtYmMr(activeYm))}</span></div>
      <div class="row-between" style="margin-top:6px;"><span class="muted">चालू मुद्दल</span><strong>₹${ledger.principal.toLocaleString("en-IN")}</strong></div>
      <div class="row-between"><span class="muted">मासिक व्याज</span><strong>₹${ledger.monthlyInterest.toLocaleString("en-IN")}</strong></div>
      <div class="row-between"><span class="muted">जमा व्याज</span><strong class="ok">₹${ledger.collectedInMonth.toLocaleString("en-IN")}</strong></div>
      <div class="row-between"><span class="muted">एकूण बाकी</span><strong class="err">₹${ledger.totalPayable.toLocaleString("en-IN")}</strong></div>
      ${qrDataUrl ? `
        <div style="text-align:center; margin-top:10px;">
          <img src="${qrDataUrl}" alt="Offline UPI QR" style="width:185px; height:185px; border-radius:10px; background:#fff; padding:4px; image-rendering:pixelated;" />
          <div class="muted" style="margin-top:5px; font-size:0.74rem;">UPI: <strong>${esc(upi)}</strong> • ₹${qrAmt.toLocaleString("en-IN")}</div>
          <div class="ok" style="font-size:0.66rem; margin-top:2px;">🛡️ १००% ऑफलाइन सुरक्षित QR (PhonePe / GPay / Paytm)</div>
        </div>
      ` : `<div class="muted" style="text-align:center; margin-top:8px;">QR साठी बिझनेस प्रोफाईलमध्ये UPI ID सेव्ह करा.</div>`}
    </div>
    <div class="row" style="gap:6px;">
      <button type="button" class="primary sm" style="flex:1;" id="rcPrintBtn">🖨️ प्रिंट / PDF</button>
      <button type="button" class="success sm" style="flex:1;" id="rcWaBtn">💬 WhatsApp</button>
    </div>
  `, {
        maxWidth: "460px",
        onAfterRender: (card) => {
            if (!card)
                return;
            card.querySelector("#rcCloseBtn")?.addEventListener("click", () => closeModal("receiptModal"));
            card.querySelector("#rcPrintBtn")?.addEventListener("click", () => printPureWhiteA4(paperHtml));
            card.querySelector("#rcWaBtn")?.addEventListener("click", () => {
                openWhatsApp(b.mobile, `*${biz}* — डिजिटल पावती\nग्राहक: *${b.name}*\nमहिना: ${fmtYmMr(activeYm)}\nमुद्दल: ₹${ledger.principal.toLocaleString("en-IN")}\nजमा व्याज: ₹${ledger.collectedInMonth.toLocaleString("en-IN")}\nएकूण बाकी: *₹${ledger.totalPayable.toLocaleString("en-IN")}*${upi ? `\nUPI ID: ${upi}` : ""}`);
            });
        }
    });
}
export function openVachanChitthiModal(b, ledger) {
    const { profile } = getState();
    const biz = String(profile?.bizName || "व्याज हिशोब वही");
    const bodyHtml = `
    <div style="border:1.5px solid #222; padding:14px; line-height:1.8;">
      <h2 style="text-align:center; margin:0;">${esc(biz)}</h2>
      <h3 style="text-align:center; margin:4px 0 10px;">वचनचिट्ठी (Promissory Note)</h3>
      <div style="text-align:right;"><strong>दिनांक:</strong> ${esc(fmtDateShort(getIstTodayIso()))}</div>
      <p>मी <strong>${esc(b.name)}</strong> (मोबाईल: ${esc(cleanMobile(b.mobile) || "-")}, जामीनदार: <strong>${esc(b.guarantor || "-")}</strong>), रक्कम <strong>₹${ledger.principal.toLocaleString("en-IN")}</strong> मुद्दल म्हणून घेतली असून दरमहा <strong>${esc(b.interestDay || 10)} तारखेला ₹${ledger.monthlyInterest.toLocaleString("en-IN")}</strong> व्याज वेळेवर परत करण्याची हमी देतो/देते.</p>
      <div style="display:flex; justify-content:space-between; margin-top:42px;"><div>__________________<br/>ग्राहकाची सही</div><div>__________________<br/>जामीनदाराची सही</div></div>
    </div>
  `;
    printPureWhiteA4(bodyHtml);
}
export function openDocsModal(b) {
    const st = getState();
    if (!st.user)
        return;
    const uid = st.user.uid;
    const renderDocs = async (card) => {
        const grid = card.querySelector("#docsGridBox");
        if (!grid)
            return;
        grid.innerHTML = `<div class="muted">लोड होत आहे...</div>`;
        try {
            const docs = await listBorrowerDocuments(uid, b.id || "");
            if (!docs.length) {
                grid.innerHTML = `<div class="muted">अजून कोणतेही डॉक्युमेंट नाही.</div>`;
                return;
            }
            grid.innerHTML = docs.map((doc) => {
                const rawSrc = doc.dataUrl || doc.payload || "";
                const imgHtml = isSafeImageDataUrl(rawSrc)
                    ? `<img src="${esc(rawSrc)}" alt="${esc(doc.docName || "Doc")}" style="max-width:100%; max-height:150px; border-radius:8px;" />`
                    : `<div class="muted" style="padding:20px; border:1px dashed var(--border); border-radius:8px;">📄 दस्तऐवज नोंद</div>`;
                return `<div class="meta-box" style="text-align:center;">${imgHtml}<div style="margin-top:5px; font-weight:700;">${esc(doc.docName || "डॉक्युमेंट")}</div><button type="button" class="danger xs" style="margin-top:5px;" data-del-doc="${esc(doc.id)}" data-del-name="${esc(doc.docName || "")}">🗑️ डिलीट</button></div>`;
            }).join("");
            grid.querySelectorAll("[data-del-doc]").forEach((el) => {
                const btn = el;
                btn.addEventListener("click", async () => {
                    if (!await openConfirmDialog({ title: "डॉक्युमेंट डिलीट करा", message: "हे डॉक्युमेंट कायमचे डिलीट करायचे का?", confirmText: "डिलीट करा", danger: true }))
                        return;
                    btn.disabled = true;
                    try {
                        const curSt = getState();
                        await deleteBorrowerDocument(uid, b, btn.getAttribute("data-del-doc") || "", btn.getAttribute("data-del-name") || "", curSt.user?.email || "");
                        renderDocs(card);
                    }
                    catch (err) {
                        btn.disabled = false;
                        showToast("❌ " + (err?.message || "डिलीट एरर"), "err");
                    }
                });
            });
        }
        catch (err) {
            grid.innerHTML = `<div class="err">${esc(err?.message || "एरर")}</div>`;
        }
    };
    openModal("docsModal", `
    <div class="modal-head">
      <h3>📁 डॉक्युमेंट्स — ${esc(b.name)}</h3>
      <button type="button" class="sm" id="dmCloseBtn">✕ बंद</button>
    </div>
    <div class="row" style="margin-bottom:10px;">
      <input type="text" id="dmName" placeholder="डॉक्युमेंटचे नाव" style="flex:1; min-width:140px;" />
      <input type="file" id="dmFile" accept="image/jpeg,image/png,image/webp" />
      <button type="button" class="success sm" id="dmUpBtn">⬆️ Upload</button>
    </div>
    <div id="docsGridBox" class="grid-2"></div>
  `, {
        onAfterRender: (card) => {
            if (!card)
                return;
            card.querySelector("#dmCloseBtn")?.addEventListener("click", () => closeModal("docsModal"));
            card.querySelector("#dmUpBtn")?.addEventListener("click", async (ev) => {
                const upBtn = ev.currentTarget;
                const nameEl = card.querySelector("#dmName");
                const fileEl = card.querySelector("#dmFile");
                const name = nameEl?.value.trim() || "";
                const file = fileEl?.files?.[0];
                if (!name || !file) {
                    showToast("नाव व फोटो निवडा.", "err");
                    return;
                }
                if (file.size > 5 * 1024 * 1024) {
                    showToast("फोटो 5MB पेक्षा लहान असावा.", "err");
                    return;
                }
                upBtn.disabled = true;
                const reader = new FileReader();
                reader.onerror = () => { upBtn.disabled = false; showToast("❌ फाईल वाचता आली नाही.", "err"); };
                reader.onload = (e) => {
                    const img = new Image();
                    img.onerror = () => { upBtn.disabled = false; showToast("❌ अवैध फोटो फॉरमॅट.", "err"); };
                    img.onload = async () => {
                        try {
                            const scale = Math.min(1, 800 / img.width);
                            const c = document.createElement("canvas");
                            c.width = Math.round(img.width * scale);
                            c.height = Math.round(img.height * scale);
                            const ctx = c.getContext("2d");
                            if (!ctx)
                                throw new Error("Canvas context उपलब्ध नाही");
                            ctx.drawImage(img, 0, 0, c.width, c.height);
                            const curSt = getState();
                            await addBorrowerDocument(uid, b, {
                                docName: name,
                                dataUrl: c.toDataURL("image/jpeg", 0.65),
                                userEmail: curSt.user?.email || ""
                            });
                            if (nameEl)
                                nameEl.value = "";
                            if (fileEl)
                                fileEl.value = "";
                            showToast("✅ डॉक्युमेंट अपलोड झाले!", "ok");
                            renderDocs(card);
                        }
                        catch (err) {
                            showToast("❌ " + (err?.message || "अपलोड एरर"), "err");
                        }
                        finally {
                            upBtn.disabled = false;
                        }
                    };
                    img.src = String(e.target?.result || "");
                };
                reader.readAsDataURL(file);
            });
            renderDocs(card);
        }
    });
}
// डॅशबोर्ड KPI कार्ड्सवरील क्लिकसाठी तपशील यादी (सक्रिय खाती / मुद्दल / व्याज / जमा)
export function openDrillListModal(drillType, onJumpBorrower) {
    const { ui } = getState();
    const report = getUnifiedMonthReport();
    const active = report.rows.filter(({ ledger }) => !ledger.isClosed);
    let title = "एकूण मुद्दल यादी";
    let list = active.map(({ b, ledger }) => ({ b, val: ledger.principal, sub: `दर: ${b.rate || 0}% • व्याज: ${formatRupeesInr(ledger.monthlyInterest, ui.hideAmounts)}` }));
    if (drillType === "accounts") {
        title = `एकूण सक्रिय खाती (${fmtYmMr(report.ym)})`;
        list = active.map(({ b, ledger }) => ({
            b,
            val: ledger.principal,
            sub: `व्याज: ${formatRupeesInr(ledger.monthlyInterest, ui.hideAmounts)} • स्थिती: ${ledger.statusLabel}${ledger.totalPayable > 0 ? ` • बाकी: ${formatRupeesInr(ledger.totalPayable, ui.hideAmounts)}` : ""}`
        }));
    }
    else if (drillType === "interest") {
        title = `मासिक व्याज यादी (${fmtYmMr(report.ym)})`;
        list = active.map(({ b, ledger }) => ({ b, val: ledger.monthlyInterest, sub: `मुद्दल: ${formatRupeesInr(ledger.principal, ui.hideAmounts)} • स्थिती: ${ledger.statusLabel}` }));
    }
    else if (drillType === "collected") {
        title = `जमा व्याज यादी (${fmtYmMr(report.ym)})`;
        list = active.filter(({ ledger }) => ledger.collectedInMonth > 0).map(({ b, ledger }) => ({ b, val: ledger.collectedInMonth, sub: `मासिक: ${formatRupeesInr(ledger.monthlyInterest, ui.hideAmounts)} • बाकी: ${formatRupeesInr(ledger.totalPayable, ui.hideAmounts)}` }));
    }
    list.sort((a, c) => c.val - a.val);
    const totalSum = list.reduce((s, x) => s + x.val, 0);
    openModal("drillListModal", `
    <div class="modal-head">
      <div><h3>📊 ${esc(title)}</h3><div class="muted">${list.length} खाती • एकूण: <strong>${formatRupeesInr(totalSum, ui.hideAmounts)}</strong></div></div>
      <button type="button" class="sm" id="dlCloseBtn">✕ बंद</button>
    </div>
    <div style="max-height:62vh; overflow-y:auto;">
      ${list.map((x, i) => `
        <div class="meta-box row-between" style="margin-bottom:6px; cursor:pointer;" data-dl-jump="${esc(x.b.id)}">
          <div><strong>${i + 1}. ${esc(x.b.name)}</strong><div class="muted" style="font-size:0.71rem;">${esc(x.sub)}</div></div>
          <strong class="gold-text">${formatRupeesInr(x.val, ui.hideAmounts)}</strong>
        </div>
      `).join("") || `<div class="muted" style="text-align:center; padding:16px;">नोंद नाही.</div>`}
    </div>
  `, {
        onAfterRender: (card) => {
            if (!card)
                return;
            card.querySelector("#dlCloseBtn")?.addEventListener("click", () => closeModal("drillListModal"));
            card.querySelectorAll("[data-dl-jump]").forEach((el) => {
                el.addEventListener("click", () => {
                    closeModal("drillListModal");
                    onJumpBorrower?.(el.getAttribute("data-dl-jump") || undefined);
                });
            });
        }
    });
}
