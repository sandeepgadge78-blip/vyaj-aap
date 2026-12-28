import { getState, getUnifiedMonthReport } from "../core/store.js";
import { formatRupeesInr, fmtYmMr, toPaise, getIstTodayIso } from "../core/ledger-v16.js";
import { collectMonthlyPayment } from "../data/borrowers-repo.js";
import { maybeAutoPostCashbook } from "../data/cashbook-repo.js";
import { esc, cleanMobile, matchesSmartSearch, openModal, closeModal, openConfirmDialog, showToast } from "../ui/dom-utils.js";
import { svgIcon } from "../ui/icons.js";
const DEVANAGARI_DIGITS = { "०": "0", "१": "1", "२": "2", "३": "3", "४": "4", "५": "5", "६": "6", "७": "7", "८": "8", "९": "9" };
export function parseBankSmsText(rawText, activeRows = []) {
    const text = String(rawText || "").replace(/[०-९]/g, (c) => DEVANAGARI_DIGITS[c] || c).trim();
    if (!text)
        return [];
    const blocks = text.split(/\n{2,}|(?=^(?:credited|received|rs\.?|inr|₹|you have received))/im)
        .map((x) => x.trim())
        .filter((x) => x.length >= 6);
    const lines = blocks.length > 1 ? blocks : [text];
    return lines.filter(line => !/(?:\b(?:debit(?:ed)?|withdrawn|sent|spent|paid to|reversed|failed|declined|pending)\b|नावे टाकले|वजा झाले|पाठवले|डेबिट)/i.test(line)).map((line, idx) => {
        const lower = line.toLowerCase();
        let mode = "UPI";
        if (/(neft|rtgs|imps|a\/c|acct|account|bank|cheque|बँक)/i.test(lower) && !/upi/i.test(lower))
            mode = "Bank";
        else if (/(cash|रोख|नगद)/i.test(lower))
            mode = "Cash";
        let amount = 0;
        const amtMatch = line.match(/(?:rs\.?|inr|₹)\s*([\d,]+(?:\.\d{1,2})?)/i) ||
            line.match(/(?:credited|received|paid|by|जमा)\s*(?:with|of|rs\.?|inr|₹)?\s*([\d,]+(?:\.\d{1,2})?)/i) ||
            line.match(/\b(\d{1,3}(?:,\d{2,3})+(?:\.\d{1,2})?|\d{2,7}(?:\.\d{1,2})?)\b/);
        if (amtMatch) {
            const n = Number(String(amtMatch[1]).replace(/,/g, ""));
            if (Number.isFinite(n) && n > 0 && n <= 50000000)
                amount = n;
        }
        const utrMatch = line.match(/(?:utr|ref(?:\s*no)?|upi\s*ref|txn)[\s:#-]*([a-z0-9]{6,22})/i) || line.match(/\b(\d{12})\b/);
        const utr = utrMatch ? utrMatch[1] : "";
        const mobMatch = line.match(/(?:\+91[\s-]?)?([6-9]\d{9})\b/);
        const mobile = mobMatch ? cleanMobile(mobMatch[1]) : "";
        let matched = null;
        let bestScore = 0;
        const words = line
            .replace(/[^a-zA-Z\u0900-\u097F\s]/g, " ")
            .split(/\s+/)
            .map((w) => w.trim())
            .filter((w) => w.length >= 3 && !/^(received|credited|from|via|upi|bank|inr|rs|ref|utr|paid|account|acct|imps|neft|rtgs|the|and|for|you|have)$/i.test(w));
        (activeRows || []).forEach(({ b, ledger }) => {
            let sc = 0;
            if (mobile.length === 10 && cleanMobile(b.mobile) === mobile)
                sc += 200;
            const nameParts = String(b.name || "").trim().toLowerCase().split(/\s+/).filter((p) => p.length >= 3);
            nameParts.forEach((np) => {
                if (lower.includes(np))
                    sc += 60;
            });
            if (sc === 0) {
                words.forEach((w) => {
                    if (matchesSmartSearch(b, w))
                        sc += 20;
                });
            }
            if (amount > 0 && (toPaise(amount) === ledger.remainingThisMonthPaise || toPaise(amount) === ledger.monthlyInterestPaise || toPaise(amount) === ledger.totalPayablePaise)) {
                sc += 15;
            }
            if (sc === bestScore && sc >= 30)
                matched = null;
            if (sc > bestScore && sc >= 30) {
                bestScore = sc;
                matched = { b, ledger };
            }
        });
        return {
            spId: `sp_${idx}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            idx,
            raw: line,
            amount,
            mode,
            utr,
            mobile,
            borrowerId: matched?.b?.id || "",
            score: bestScore
        };
    });
}
export function openStatementParserModal(actions = {}) {
    let rawInput = "";
    let parsedItems = [];
    const renderInner = () => {
        const st = getState();
        const report = getUnifiedMonthReport();
        const activeRows = (report.rows || []).filter(({ ledger }) => !ledger.isClosed);
        const hide = Boolean(st.ui?.hideAmounts);
        const optionsFor = (selId) => [
            `<option value="">-- ग्राहक निवडा --</option>`,
            ...activeRows.map(({ b, ledger }) => `<option value="${esc(b.id)}" ${b.id === selId ? "selected" : ""}>${esc(b.name)} (बाकी: ${formatRupeesInr(ledger.totalPayable, hide)})</option>`)
        ].join("");
        const resultsHtml = parsedItems.length
            ? parsedItems.map((it) => `
          <div class="meta-box" style="margin-bottom:7px; border-left:3px solid ${it.borrowerId && it.amount > 0 ? "var(--accent-2)" : "var(--warn)"};">
            <div class="muted" style="font-size:0.68rem; margin-bottom:5px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">📩 ${esc(it.raw)}</div>
            <div class="field" style="margin-bottom:6px;">
              <label>ग्राहक खाते *</label>
              <select data-sp-br="${esc(it.spId)}">${optionsFor(it.borrowerId)}</select>
            </div>
            <div class="grid-2" style="gap:6px; margin-bottom:6px;">
              <div class="field"><label>रक्कम (₹)</label><input type="number" min="0.01" step="0.01" data-sp-amt="${esc(it.spId)}" value="${esc(it.amount || "")}" /></div>
              <div class="field">
                <label>माध्यम</label>
                <select data-sp-mode="${esc(it.spId)}">
                  <option value="UPI" ${it.mode === "UPI" ? "selected" : ""}>UPI</option>
                  <option value="Bank" ${it.mode === "Bank" ? "selected" : ""}>Bank</option>
                  <option value="Cash" ${it.mode === "Cash" ? "selected" : ""}>Cash</option>
                </select>
              </div>
            </div>
            <button type="button" class="success xs" style="width:100%;" data-sp-save="${esc(it.spId)}">✅ तपासून खात्यात जमा करा</button>
          </div>
        `).join("")
            : `<div class="muted" style="text-align:center; padding:12px;">PhonePe, GPay किंवा बँक जमा SMS वर पेस्ट करून "ओळखा" दाबा.</div>`;
        openModal("statementParserModal", `
      <div class="modal-head">
        <div>
          <h3>${svgIcon("zap", 16)} UPI / बँक SMS स्मार्ट वसुली</h3>
          <div class="muted" style="font-size:0.7rem;">SMS मधून रक्कम व ग्राहक आपोआप ओळखा (${esc(fmtYmMr(report.ym))})</div>
        </div>
        <button type="button" class="sm" id="spCloseBtn">✕ बंद</button>
      </div>

      <div class="meta-box" style="margin-bottom:9px;">
        <div class="field" style="margin-bottom:7px;">
          <label>पेमेंट SMS / स्टेटमेंट ओळी पेस्ट करा</label>
          <textarea id="spRawTxt" rows="3" placeholder="उदा. Received Rs.2000 from Ramesh Patil via UPI Ref 432112345678">${esc(rawInput)}</textarea>
        </div>
        <button type="button" class="primary sm" style="width:100%;" id="spParseBtn">🔍 नोंदी ओळखा (Parse)</button>
      </div>

      <div style="max-height:46vh; overflow-y:auto;">${resultsHtml}</div>
    `, {
            maxWidth: "520px",
            onAfterRender: (card) => {
                if (!card)
                    return;
                card.querySelector("#spCloseBtn")?.addEventListener("click", () => closeModal("statementParserModal"));
                card.querySelector("#spParseBtn")?.addEventListener("click", () => {
                    rawInput = card.querySelector("#spRawTxt")?.value || "";
                    parsedItems = parseBankSmsText(rawInput, activeRows);
                    if (!parsedItems.length)
                        showToast("कृपया वैध SMS मजकूर टाका.", "err");
                    renderInner();
                });
                card.querySelectorAll("[data-sp-br]").forEach((el) => {
                    const sel = el;
                    sel.addEventListener("change", () => {
                        const spId = sel.getAttribute("data-sp-br");
                        const item = parsedItems.find((x) => x.spId === spId);
                        if (item)
                            item.borrowerId = sel.value;
                    });
                });
                card.querySelectorAll("[data-sp-amt]").forEach((el) => {
                    const inp = el;
                    inp.addEventListener("input", () => {
                        const spId = inp.getAttribute("data-sp-amt");
                        const item = parsedItems.find((x) => x.spId === spId);
                        if (item)
                            item.amount = Number(inp.value || 0);
                    });
                });
                card.querySelectorAll("[data-sp-mode]").forEach((el) => {
                    const sel = el;
                    sel.addEventListener("change", () => {
                        const spId = sel.getAttribute("data-sp-mode");
                        const item = parsedItems.find((x) => x.spId === spId);
                        if (item)
                            item.mode = sel.value;
                    });
                });
                card.querySelectorAll("[data-sp-save]").forEach((el) => {
                    const btn = el;
                    btn.addEventListener("click", async () => {
                        if (btn.disabled)
                            return;
                        const spId = btn.getAttribute("data-sp-save");
                        const item = parsedItems.find((x) => x.spId === spId);
                        const curSt = getState();
                        const uid = curSt.user?.uid;
                        if (!item || !uid)
                            return;
                        const found = activeRows.find(({ b }) => b.id === item.borrowerId);
                        if (!found) {
                            showToast("कृपया ग्राहक निवडा.", "err");
                            return;
                        }
                        if (!Number.isFinite(item.amount) || item.amount <= 0) {
                            showToast("वैध रक्कम टाका.", "err");
                            return;
                        }
                        const txId = item.utr ? "sms_" + item.utr.toUpperCase() : undefined;
                        if (txId && curSt.borrowers.some(b => b.paymentIds?.[txId] || b.paymentHistory?.some(p => p.txId === txId || p.id === txId))) {
                            showToast("हा UTR आधीच नोंदवला आहे.", "err");
                            return;
                        }
                        const confirmed = { amount: item.amount, mode: item.mode, id: item.borrowerId };
                        const ok = await openConfirmDialog({
                            title: "SMS वसुली जमा खात्री करा",
                            message: `'${found.b.name}' यांच्या खात्यात ${fmtYmMr(report.ym)} साठी ₹${item.amount.toLocaleString("en-IN")} (${item.mode}) जमा करायचे का?`,
                            confirmText: "हो, जमा करा"
                        });
                        if (!ok || btn.disabled || !btn.isConnected || confirmed.amount !== item.amount || confirmed.mode !== item.mode || confirmed.id !== item.borrowerId)
                            return;
                        const latest = getState();
                        if (latest.user !== st.user || latest.activeYm !== report.ym || latest.borrowers !== st.borrowers) {
                            showToast("खाते किंवा महिना बदलला. पुन्हा तपासा.", "err");
                            return;
                        }
                        btn.disabled = true;
                        btn.textContent = "सेव्ह होत आहे...";
                        try {
                            const autoCashbook = Boolean(curSt.settings?.autoCashbookLink);
                            const res = await collectMonthlyPayment(uid, found.b, {
                                txId, ym: report.ym,
                                amount: item.amount,
                                mode: item.mode,
                                autoCashbook,
                                userEmail: curSt.user?.email || ""
                            });
                            if (res?.status === "duplicate") {
                                showToast("⚠️ हे पेमेंट आधीच नोंदवले गेले आहे.", "info");
                                btn.disabled = false;
                                btn.textContent = "✅ तपासून खात्यात जमा करा";
                                return;
                            }
                            if (res.status === "committed") {
                                await maybeAutoPostCashbook({
                                    uid,
                                    txId: res.txId,
                                    kind: "borrower",
                                    accountId: found.b.id || "",
                                    name: found.b.name || "ग्राहक",
                                    amount: item.amount,
                                    mode: item.mode,
                                    date: res.date || getIstTodayIso(),
                                    label: `${fmtYmMr(report.ym)} व्याज जमा`
                                }).catch(() => { });
                            }
                            showToast(res.status === "queued_offline" ? "📴 ऑफलाइन रांगेत सेव्ह!" : `✅ ${found.b.name}: ₹${item.amount.toLocaleString("en-IN")} जमा!`, "ok");
                            const rmIdx = parsedItems.findIndex((x) => x.spId === spId);
                            if (rmIdx !== -1)
                                parsedItems.splice(rmIdx, 1);
                            if (!parsedItems.length) {
                                closeModal("statementParserModal");
                                actions.onJumpBorrower?.(found.b.id);
                            }
                            else {
                                renderInner();
                            }
                        }
                        catch (err) {
                            btn.disabled = false;
                            btn.textContent = "✅ तपासून खात्यात जमा करा";
                            showToast("❌ " + (err?.message || "एरर आला"), "err");
                        }
                    });
                });
            }
        });
    };
    renderInner();
}
