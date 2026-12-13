// व्याज Infinity X - अचूक Pro-Rata खाते बंद (Foreclosure / Today's Settlement) कॅल्क्युलेटर (src-ts/features/foreclosure.ts)
import { getState } from "../core/store.js";
import { computeProRataForeclosurePaise, formatPaiseInr, paiseToRupees, getIstTodayIso, parseStrictDate } from "../core/ledger-v16.js";
import { closeAccount } from "../data/borrowers-repo.js";
import { maybeAutoPostCashbook } from "../data/cashbook-repo.js";
import { esc, fmtDateShort, openModal, closeModal, openConfirmDialog, openWhatsApp, showToast } from "../ui/dom-utils.js";
import { svgIcon } from "../ui/icons.js";
export function openForeclosureModal(b) {
    if (!b?.id)
        return;
    let targetDate = getIstTodayIso();
    let useProRata = true;
    let settleTouched = false;
    let draftSettle = "";
    let draftMode = "Cash";
    let noteTouched = false;
    let draftNote = "";
    let draftPostCb = null;
    let closingBusy = false;
    const renderInner = () => {
        const st = getState();
        const liveB = (st.borrowers || []).find((x) => x && x.id === b.id) || b;
        const hide = Boolean(st.ui?.hideAmounts);
        const fmtP = (p) => (hide ? "₹••••" : formatPaiseInr(p));
        const fc = computeProRataForeclosurePaise(liveB, targetDate);
        if (fc.isClosed) {
            openModal("foreclosureModal", `
        <div class="modal-head">
          <h3>🧾 खाते बंद सेटलमेंट — ${esc(liveB.name)}</h3>
          <button type="button" class="sm" id="fcCloseBtn">✕ बंद</button>
        </div>
        <div class="meta-box ok" style="text-align:center; padding:18px;">हे खाते आधीच बंद (Closed) आहे.</div>
      `, {
                maxWidth: "460px",
                onAfterRender: (c) => c?.querySelector("#fcCloseBtn")?.addEventListener("click", () => closeModal("foreclosureModal"))
            });
            return;
        }
        const activeNetP = useProRata ? fc.netSettlementPaise : fc.fullMonthSettlementPaise;
        const activeNetRupees = paiseToRupees(activeNetP);
        const currentIntPendingP = useProRata
            ? fc.currentPendingProRataPaise
            : (fc.currentMonthInterestPaise > fc.alreadyPaidThisMonthPaise
                ? fc.currentMonthInterestPaise - fc.alreadyPaidThisMonthPaise
                : 0n);
        const settleVal = settleTouched ? draftSettle : String(activeNetRupees);
        const noteVal = noteTouched ? draftNote : `संपूर्ण हिशोब पूर्ण (${fmtDateShort(fc.iso)})`;
        const postCbChecked = draftPostCb === null ? Boolean(st.settings?.autoCashbookLink) : draftPostCb;
        const biz = String(st.profile?.bizName || "व्याज हिशोब वही");
        openModal("foreclosureModal", `
      <div class="modal-head">
        <div>
          <h3>${svgIcon("calculator", 16)} अचूक खाते बंद (Foreclosure)</h3>
          <div class="muted" style="font-size:0.7rem;">${esc(liveB.name)} • ${esc(fmtDateShort(fc.iso))} पर्यंतचा हिशोब</div>
        </div>
        <button type="button" class="sm" id="fcCloseBtn">✕ बंद</button>
      </div>

      <div class="meta-box" style="margin-bottom:9px;">
        <div class="grid-2" style="gap:7px; margin-bottom:7px;">
          <div class="field">
            <label>बंद करण्याची तारीख</label>
            <input type="date" id="fcDateInp" value="${esc(fc.iso)}" />
          </div>
          <div class="field">
            <label>व्याज पद्धत</label>
            <select id="fcModeTypeSel">
              <option value="prorata" ${useProRata ? "selected" : ""}>दिवसांनुसार (${fc.daysElapsed}/${fc.totalDaysInMonth} दिवस)</option>
              <option value="full" ${!useProRata ? "selected" : ""}>पूर्ण महिन्याचे व्याज</option>
            </select>
          </div>
        </div>

        <div class="row-between" style="padding:4px 0; border-bottom:1px dashed var(--border);">
          <span class="muted">शिल्लक मुद्दल</span>
          <strong class="gold-text">${fmtP(fc.principalPaise)}</strong>
        </div>
        <div class="row-between" style="padding:4px 0; border-bottom:1px dashed var(--border);">
          <span class="muted">${useProRata ? `चालू महिना व्याज (${fc.daysElapsed} दिवस)` : "चालू पूर्ण महिना व्याज"}</span>
          <strong>${fmtP(currentIntPendingP)}</strong>
        </div>
        ${fc.pastDuePaise > 0n ? `
          <div class="row-between" style="padding:4px 0; border-bottom:1px dashed var(--border);">
            <span class="muted">मागील महिने थकबाकी</span>
            <strong class="err">${fmtP(fc.pastDuePaise)}</strong>
          </div>
        ` : ""}
        ${fc.lateFeePaise > 0n ? `
          <div class="row-between" style="padding:4px 0; border-bottom:1px dashed var(--border);">
            <span class="muted">विलंब दंड</span>
            <strong class="err">${fmtP(fc.lateFeePaise)}</strong>
          </div>
        ` : ""}
        ${fc.walletPaise > 0n ? `
          <div class="row-between" style="padding:4px 0; border-bottom:1px dashed var(--border);">
            <span class="muted">अ‍ॅडव्हान्स वॉलेट वजा</span>
            <strong class="ok">- ${fmtP(fc.walletPaise)}</strong>
          </div>
        ` : ""}
        <div class="row-between" style="padding:6px 0 2px;">
          <strong>अंतिम सेटलमेंट रक्कम</strong>
          <strong style="color:var(--accent); font-size:1.12rem;">${fmtP(activeNetP)}</strong>
        </div>
      </div>

      <div class="meta-box" style="margin-bottom:9px;">
        <div class="grid-2" style="gap:7px;">
          <div class="field">
            <label>मिळालेली सेटलमेंट रक्कम (₹)</label>
            <input type="number" id="fcSettleInp" min="0" step="0.01" value="${esc(settleVal)}" />
          </div>
          <div class="field">
            <label>माध्यम</label>
            <select id="fcPayMode">
              <option value="Cash" ${draftMode === "Cash" ? "selected" : ""}>Cash</option>
              <option value="UPI" ${draftMode === "UPI" ? "selected" : ""}>UPI</option>
              <option value="Bank" ${draftMode === "Bank" ? "selected" : ""}>Bank</option>
            </select>
          </div>
        </div>
        <div class="field" style="margin-top:7px;">
          <label>टीप</label>
          <input type="text" id="fcNoteInp" value="${esc(noteVal)}" />
        </div>
        <label class="row" style="gap:8px; margin-top:8px; font-size:0.75rem; cursor:pointer;">
          <input type="checkbox" id="fcPostCb" ${postCbChecked ? "checked" : ""} />
          <span>📒 ही रक्कम रोजच्या कॅशबुकमध्ये आपोआप जमा करा</span>
        </label>
      </div>

      <div class="row" style="gap:6px;">
        <button type="button" class="teal sm" id="fcWaBtn">💬 WA कोटेशन</button>
        <button type="button" class="danger sm" style="flex:1;" id="fcConfirmCloseBtn">✅ खाते कायमचे बंद करा</button>
      </div>
    `, {
            maxWidth: "480px",
            onAfterRender: (card) => {
                if (!card)
                    return;
                const syncDrafts = () => {
                    const sEl = card.querySelector("#fcSettleInp");
                    const mEl = card.querySelector("#fcPayMode");
                    const nEl = card.querySelector("#fcNoteInp");
                    const cEl = card.querySelector("#fcPostCb");
                    if (sEl && settleTouched)
                        draftSettle = sEl.value;
                    if (mEl)
                        draftMode = mEl.value || "Cash";
                    if (nEl && noteTouched)
                        draftNote = nEl.value;
                    if (cEl)
                        draftPostCb = Boolean(cEl.checked);
                };
                card.querySelector("#fcCloseBtn")?.addEventListener("click", () => closeModal("foreclosureModal"));
                card.querySelector("#fcSettleInp")?.addEventListener("input", (ev) => {
                    settleTouched = true;
                    draftSettle = ev.target.value;
                });
                card.querySelector("#fcPayMode")?.addEventListener("change", (ev) => {
                    draftMode = ev.target.value || "Cash";
                });
                card.querySelector("#fcNoteInp")?.addEventListener("input", (ev) => {
                    noteTouched = true;
                    draftNote = ev.target.value;
                });
                card.querySelector("#fcPostCb")?.addEventListener("change", (ev) => {
                    draftPostCb = Boolean(ev.target.checked);
                });
                card.querySelector("#fcDateInp")?.addEventListener("change", (ev) => {
                    syncDrafts();
                    const p = parseStrictDate(ev.target.value);
                    if (p.valid) {
                        targetDate = p.iso;
                        renderInner();
                    }
                });
                card.querySelector("#fcModeTypeSel")?.addEventListener("change", (ev) => {
                    syncDrafts();
                    useProRata = ev.target.value === "prorata";
                    renderInner();
                });
                card.querySelector("#fcWaBtn")?.addEventListener("click", () => {
                    const msg = [
                        `🧾 *खाते बंद (Full Settlement) कोटेशन — ${biz}*`,
                        `• ग्राहक: *${liveB.name}*`,
                        `• दिनांक: ${fmtDateShort(fc.iso)}`,
                        `• मुद्दल: ${formatPaiseInr(fc.principalPaise)}`,
                        `• व्याज व बाकी: ${formatPaiseInr(fc.pastDuePaise + fc.lateFeePaise + currentIntPendingP)}`,
                        fc.walletPaise > 0n ? `• वॉलेट वजा: -${formatPaiseInr(fc.walletPaise)}` : "",
                        `✅ *एकूण अंतिम रक्कम: ${formatPaiseInr(activeNetP)}*`
                    ].filter(Boolean).join("\n");
                    openWhatsApp(liveB.mobile, msg);
                });
                card.querySelector("#fcConfirmCloseBtn")?.addEventListener("click", async (ev) => {
                    if (closingBusy)
                        return;
                    const curSt = getState();
                    const latestB = (curSt.borrowers || []).find((x) => x && x.id === liveB.id);
                    const uid = curSt.user?.uid;
                    if (!uid)
                        return;
                    if (!latestB || st.user?.uid !== uid || latestB.docVersion !== liveB.docVersion || latestB.updatedAt !== liveB.updatedAt) {
                        showToast("खाते बदलले आहे. नवीन हिशोब पुन्हा तपासा.", "err");
                        closeModal("foreclosureModal");
                        return;
                    }
                    const settleAmt = Number(card.querySelector("#fcSettleInp")?.value || 0);
                    if (!Number.isFinite(settleAmt) || settleAmt < 0) {
                        showToast("कृपया वैध सेटलमेंट रक्कम भरा.", "err");
                        return;
                    }
                    const mode = card.querySelector("#fcPayMode")?.value || "Cash";
                    const note = card.querySelector("#fcNoteInp")?.value || "संपूर्ण हिशोब पूर्ण";
                    const postCb = Boolean(card.querySelector("#fcPostCb")?.checked);
                    closingBusy = true;
                    const btn = ev.currentTarget;
                    btn.disabled = true;
                    try {
                        const ok = await openConfirmDialog({
                            title: "खाते बंद करायचे का?",
                            message: `'${latestB.name}' यांचे खाते ₹${settleAmt.toLocaleString("en-IN")} (${mode}) सेटलमेंटवर बंद करायचे का?`,
                            confirmText: "हो, खाते बंद करा",
                            danger: true
                        });
                        if (!ok) {
                            btn.disabled = false;
                            closingBusy = false;
                            return;
                        }
                        const closeTxId = typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
                            ? `close_${crypto.randomUUID()}`
                            : `close_${latestB.id}_${fc.iso}_${Date.now()}`;
                        await closeAccount(uid, latestB, settleAmt, note, curSt.user?.email || "", {
                            date: fc.iso,
                            clearWallet: true,
                            txId: closeTxId,
                            postCashbook: postCb,
                            mode
                        });
                        if (postCb && settleAmt > 0) {
                            await maybeAutoPostCashbook({
                                uid,
                                txId: closeTxId,
                                kind: "borrower",
                                accountId: latestB.id || "",
                                name: latestB.name || "ग्राहक",
                                amount: settleAmt,
                                mode,
                                date: fc.iso,
                                force: true,
                                label: "खाते बंद सेटलमेंट"
                            }).catch(() => { });
                        }
                        closeModal("foreclosureModal");
                        showToast("✅ खाते सुरक्षित बंद झाले!", "ok");
                    }
                    catch (err) {
                        btn.disabled = false;
                        closingBusy = false;
                        showToast("❌ " + (err?.message || "एरर आला"), "err");
                    }
                });
            }
        });
    };
    renderInner();
}
