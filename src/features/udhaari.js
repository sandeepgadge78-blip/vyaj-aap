// व्याज Infinity X - १००% स्वतंत्र उधारी मॅनेजर (Repeat Top-Up + Edit + पासबुक + UPI QR + व्याज खाते रूपांतरण + Auto Cashbook + Pure White A4 PDF) (src-ts/features/udhaari.ts)
import { getState, getUnifiedMonthReport } from "../core/store.js";
import { formatPaiseInr, formatRupeesInr, fmtYmMr, getIstTodayIso, paiseToRupees, toPaise } from "../core/ledger-v16.js";
import { addUdhaari, topUpUdhaari, updateUdhaari, collectUdhaariReturn, convertUdhaariToBorrower, deleteUdhaari } from "../data/udhaari-repo.js";
import { maybeAutoPostCashbook } from "../data/cashbook-repo.js";
import { buildSafeUpiUri, generateQrSvgDataUrl } from "../ui/qr-offline.js";
import { esc, cleanMobile, fmtDateShort, triggerCall, openWhatsApp, openModal, closeModal, printPureWhiteA4, showToast, openConfirmDialog, openPromptDialog } from "../ui/dom-utils.js";
let activeTab = "pending";
let showAddForm = false;
let searchQuery = "";
function findMatchingUdhaari(nameInput, mobInput) {
    const st = getState();
    const rows = (st.udhaari || []).filter((u) => u && !u.isDeleted && !u.convertedToBorrowerId && u.status !== "converted");
    const cleanMob = cleanMobile(mobInput);
    const cleanName = String(nameInput || "").trim().toLowerCase();
    if (cleanMob.length >= 10) {
        const byMob = rows.find((u) => cleanMobile(u.mobile) === cleanMob);
        if (byMob)
            return byMob;
    }
    if (cleanName.length >= 3) {
        const byExact = rows.find((u) => String(u.name || "").trim().toLowerCase() === cleanName);
        if (byExact)
            return byExact;
        const byPartial = rows.find((u) => {
            const uName = String(u.name || "").trim().toLowerCase();
            return uName.length >= 3 && (uName.includes(cleanName) || cleanName.includes(uName));
        });
        if (byPartial)
            return byPartial;
    }
    return null;
}
export function buildUdhaariPassbookEntries(u) {
    const additions = Array.isArray(u?.additions) ? u.additions : [];
    const payments = Array.isArray(u?.payments) ? u.payments : [];
    const totalP = toPaise(u?.amount || 0);
    const additionsSumP = additions.reduce((sum, a) => sum + toPaise(a?.amount || 0), 0n);
    const origP = u?.originalAmount != null
        ? toPaise(u.originalAmount)
        : (totalP > additionsSumP ? totalP - additionsSumP : totalP);
    const raw = [
        {
            kind: "given",
            order: 0,
            seq: 0,
            date: u?.givenDate || "",
            ym: u?.givenYm || "",
            ts: u?.createdAt || "",
            label: "मूळ उधारी दिली",
            mode: u?.givenMode || "Cash",
            note: u?.note || "",
            debitP: origP,
            creditP: 0n
        },
        ...additions.map((a, idx) => ({
            kind: "topup",
            order: 1,
            seq: idx + 1,
            date: a?.date || "",
            ym: a?.ym || "",
            ts: a?.ts || "",
            label: "वाढीव उधारी दिली",
            mode: a?.mode || "Cash",
            note: a?.note || "",
            debitP: toPaise(a?.amount || 0),
            creditP: 0n
        })),
        ...payments.map((p, idx) => {
            const rawNum = Number(p?.amount || 0);
            const isNeg = Number.isFinite(rawNum) && rawNum < 0;
            const absP = isNeg ? toPaise(-rawNum) : toPaise(rawNum);
            return {
                kind: isNeg ? "payment_correction" : "payment",
                order: 2,
                seq: idx + 1,
                date: p?.date || "",
                ym: p?.ym || "",
                ts: p?.ts || "",
                label: isNeg ? (p?.adjustmentOf ? "पावती दुरुस्ती (-)" : "परतफेड दुरुस्ती (-)") : "परतफेड जमा",
                mode: p?.mode || "Cash",
                note: p?.note || "",
                debitP: isNeg ? absP : 0n,
                creditP: isNeg ? 0n : absP
            };
        })
    ];
    raw.sort((a, b) => {
        const dateCmp = String(a.date || "9999-99-99").localeCompare(String(b.date || "9999-99-99"));
        if (dateCmp !== 0)
            return dateCmp;
        if (a.kind === "given" && b.kind !== "given")
            return -1;
        if (b.kind === "given" && a.kind !== "given")
            return 1;
        const tsCmp = String(a.ts || "").localeCompare(String(b.ts || ""));
        if (tsCmp !== 0)
            return tsCmp;
        return (a.order - b.order) || (a.seq - b.seq);
    });
    let runningP = 0n;
    return raw.map((ev) => {
        runningP = runningP + ev.debitP - ev.creditP;
        return { ...ev, balanceAfterP: runningP };
    });
}
function resolveLiveUdhaariRow(u) {
    const fromState = (getState().udhaari || []).find((x) => x && x.id === u?.id) || u || {};
    const amtP = toPaise(fromState?.amount || 0);
    const paidP = toPaise(fromState?.paidAmount || 0);
    const remP = amtP > paidP ? amtP - paidP : 0n;
    const isConverted = Boolean(fromState?.convertedToBorrowerId || fromState?.status === "converted");
    return {
        ...fromState,
        amtP,
        paidP,
        remP: isConverted ? 0n : remP,
        isFull: !isConverted && remP === 0n && amtP > 0n,
        isConverted
    };
}
export function openUdhaariTopUpModal(u, { defaultAmount = "", defaultDate = getIstTodayIso(0), defaultMode = "Cash", defaultProm = undefined, defaultNote = "", onDone } = {}) {
    const liveU = resolveLiveUdhaariRow(u);
    if (liveU.isConverted) {
        showToast("ही उधारी आधीच व्याज खात्यात वर्ग केली आहे.", "err");
        return;
    }
    const st = getState();
    const autoCbDefault = Boolean(st.settings?.autoCashbookLink);
    const promVal = defaultProm !== undefined ? defaultProm : (liveU.promiseDate || "");
    const html = `
    <div class="modal-head">
      <div>
        <h3 style="color:var(--purple);">➕ आणखी उधारी द्या</h3>
        <div class="muted" style="font-size:0.72rem;">${esc(liveU.name)}${cleanMobile(liveU.mobile) ? ` • ${esc(cleanMobile(liveU.mobile))}` : ""}</div>
      </div>
      <button type="button" class="xs" id="udTopCloseBtn">✕</button>
    </div>

    <div class="grid-3" style="margin-bottom:9px;">
      <div class="meta-box" style="text-align:center;"><div class="muted" style="font-size:0.66rem;">सध्याची एकूण</div><strong>${formatPaiseInr(liveU.amtP)}</strong></div>
      <div class="meta-box" style="text-align:center;"><div class="muted" style="font-size:0.66rem;">आतापर्यंत जमा</div><strong class="ok">${formatPaiseInr(liveU.paidP)}</strong></div>
      <div class="meta-box" style="text-align:center;"><div class="muted" style="font-size:0.66rem;">सध्याची बाकी</div><strong class="purple-text">${formatPaiseInr(liveU.remP)}</strong></div>
    </div>

    <div class="grid-2" style="gap:7px;">
      <div class="field"><label>वाढीव रक्कम (₹) *</label><input type="number" id="udTopAmt" min="0.01" step="0.01" value="${esc(defaultAmount)}" placeholder="उदा. 2000" /></div>
      <div class="field"><label>दिल्याची तारीख *</label><input type="date" id="udTopDate" value="${esc(defaultDate || getIstTodayIso(0))}" /></div>
      <div class="field">
        <label>माध्यम</label>
        <select id="udTopMode">
          <option value="Cash" ${defaultMode === "Cash" ? "selected" : ""}>Cash</option>
          <option value="UPI" ${defaultMode === "UPI" ? "selected" : ""}>UPI</option>
          <option value="Bank" ${defaultMode === "Bank" ? "selected" : ""}>Bank</option>
        </select>
      </div>
      <div class="field"><label>नवीन वायदा तारीख</label><input type="date" id="udTopProm" value="${esc(promVal)}" /></div>
    </div>
    <div class="field" style="margin-top:6px;"><label>टीप</label><input type="text" id="udTopNote" value="${esc(defaultNote)}" placeholder="दुसऱ्यांदा दिले / कारण" /></div>

    <div id="udTopPreview" class="meta-box" style="margin-top:8px; font-size:0.76rem; border-style:dashed; border-color:var(--purple);">
      वाढीव रक्कम टाकल्यावर नवीन एकूण व बाकी येथे दिसेल.
    </div>

    <label class="row" style="gap:8px; margin-top:8px; font-size:0.78rem; cursor:pointer;">
      <input type="checkbox" id="udTopAutoCb" ${autoCbDefault ? "checked" : ""} />
      <span>कॅशबुकमध्ये खर्च (Out) नोंद आपोआप करा</span>
    </label>

    <div class="row" style="gap:8px; margin-top:11px;">
      <button type="button" class="sm" style="flex:1;" id="udTopCancelBtn">रद्द करा</button>
      <button type="button" class="success sm" style="flex:1.4;" id="udTopSaveBtn">➕ वाढीव उधारी सेव्ह करा</button>
    </div>
  `;
    openModal("udhaariTopUpModal", html, {
        maxWidth: "520px",
        onAfterRender: (card) => {
            if (!card)
                return;
            card.querySelector("#udTopCloseBtn")?.addEventListener("click", () => closeModal("udhaariTopUpModal"));
            card.querySelector("#udTopCancelBtn")?.addEventListener("click", () => closeModal("udhaariTopUpModal"));
            const amtInp = card.querySelector("#udTopAmt");
            const previewEl = card.querySelector("#udTopPreview");
            const refreshPreview = () => {
                if (!previewEl)
                    return;
                const addP = toPaise(amtInp?.value || 0);
                if (addP <= 0n) {
                    previewEl.textContent = "वाढीव रक्कम टाकल्यावर नवीन एकूण व बाकी येथे दिसेल.";
                    return;
                }
                const nextTotalP = liveU.amtP + addP;
                const nextRemP = nextTotalP > liveU.paidP ? nextTotalP - liveU.paidP : 0n;
                previewEl.innerHTML = `नवीन एकूण उधारी: <strong>${formatPaiseInr(nextTotalP)}</strong> • नवीन येणे बाकी: <strong style="color:var(--purple);">${formatPaiseInr(nextRemP)}</strong>`;
            };
            amtInp?.addEventListener("input", refreshPreview);
            refreshPreview();
            setTimeout(() => amtInp?.focus(), 40);
            card.querySelector("#udTopSaveBtn")?.addEventListener("click", async (ev) => {
                const curSt = getState();
                if (!curSt.user)
                    return;
                const btn = ev.currentTarget;
                const addAmt = Number(card.querySelector("#udTopAmt")?.value || 0);
                const addDate = card.querySelector("#udTopDate")?.value || "";
                const mode = card.querySelector("#udTopMode")?.value || "Cash";
                const promiseDate = card.querySelector("#udTopProm")?.value || "";
                const note = card.querySelector("#udTopNote")?.value || "";
                const postCb = Boolean(card.querySelector("#udTopAutoCb")?.checked);
                btn.disabled = true;
                try {
                    const res = await topUpUdhaari(curSt.user.uid, liveU, addAmt, {
                        date: addDate,
                        mode,
                        note,
                        promiseDate,
                        autoCashbook: postCb,
                        userEmail: curSt.user.email
                    });
                    if (res?.status === "committed" && postCb) {
                        await maybeAutoPostCashbook({
                            uid: curSt.user.uid,
                            txId: res.txId,
                            kind: "udhaari_out",
                            type: "out",
                            accountId: liveU.id,
                            name: liveU.name,
                            amount: addAmt,
                            mode,
                            date: addDate,
                            force: true,
                            label: "उधारी वाढवली"
                        }).catch(() => { });
                    }
                    closeModal("udhaariTopUpModal");
                    showToast(res?.status === "queued_offline"
                        ? "📴 ऑफलाइन: वाढीव उधारी रांगेत जतन!"
                        : res?.status === "duplicate"
                            ? "ℹ️ ही नोंद आधीच जमा आहे."
                            : `✅ ₹${addAmt} वाढीव उधारी जोडली!`, "ok");
                    if (typeof onDone === "function")
                        setTimeout(onDone, 180);
                }
                catch (err) {
                    btn.disabled = false;
                    showToast("❌ " + (err?.message || "एरर आला"), "err");
                }
            });
        }
    });
}
export function openUdhaariEditModal(u, { onDone } = {}) {
    const liveU = resolveLiveUdhaariRow(u);
    const html = `
    <div class="modal-head">
      <div>
        <h3>✏️ उधारी माहिती बदला</h3>
        <div class="muted" style="font-size:0.71rem;">येथे नाव, मोबाईल, तारीख, वायदा व टीप बदलता येते</div>
      </div>
      <button type="button" class="xs" id="udEditCloseBtn">✕</button>
    </div>

    <div class="meta-box" style="margin-bottom:9px; font-size:0.75rem;">
      💡 रक्कम वाढवण्यासाठी <strong>➕ आणखी द्या</strong> आणि परतफेड नोंदवण्यासाठी <strong>💰 जमा करा</strong> वापरा.
    </div>

    <div class="grid-2" style="gap:7px;">
      <div class="field"><label>व्यक्तीचे नाव *</label><input type="text" id="udEditName" value="${esc(liveU.name || "")}" /></div>
      <div class="field"><label>मोबाईल</label><input type="tel" id="udEditMob" value="${esc(cleanMobile(liveU.mobile || ""))}" /></div>
      <div class="field"><label>मूळ दिल्याची तारीख *</label><input type="date" id="udEditGivenDate" value="${esc(liveU.givenDate || "")}" /></div>
      <div class="field"><label>वायदा तारीख</label><input type="date" id="udEditProm" value="${esc(liveU.promiseDate || "")}" /></div>
    </div>
    <div class="field" style="margin-top:6px;"><label>टीप</label><input type="text" id="udEditNote" value="${esc(liveU.note || "")}" /></div>

    <div class="row" style="gap:8px; margin-top:11px;">
      <button type="button" class="sm" style="flex:1;" id="udEditCancelBtn">रद्द करा</button>
      <button type="button" class="success sm" style="flex:1.3;" id="udEditSaveBtn">💾 बदल सेव्ह करा</button>
    </div>
  `;
    openModal("udhaariEditModal", html, {
        maxWidth: "500px",
        onAfterRender: (card) => {
            if (!card)
                return;
            card.querySelector("#udEditCloseBtn")?.addEventListener("click", () => closeModal("udhaariEditModal"));
            card.querySelector("#udEditCancelBtn")?.addEventListener("click", () => closeModal("udhaariEditModal"));
            card.querySelector("#udEditSaveBtn")?.addEventListener("click", async (ev) => {
                const curSt = getState();
                if (!curSt.user)
                    return;
                const btn = ev.currentTarget;
                btn.disabled = true;
                try {
                    await updateUdhaari(curSt.user.uid, liveU, {
                        name: card.querySelector("#udEditName")?.value || "",
                        mobile: card.querySelector("#udEditMob")?.value || "",
                        givenDate: card.querySelector("#udEditGivenDate")?.value || "",
                        promiseDate: card.querySelector("#udEditProm")?.value || "",
                        note: card.querySelector("#udEditNote")?.value || ""
                    }, curSt.user.email);
                    closeModal("udhaariEditModal");
                    showToast("✅ उधारी माहिती अपडेट झाली!", "ok");
                    if (typeof onDone === "function")
                        setTimeout(onDone, 180);
                }
                catch (err) {
                    btn.disabled = false;
                    showToast("❌ " + (err?.message || "एरर आला"), "err");
                }
            });
        }
    });
}
export function openUdhaariConvertModal(u, { reportYm, onDone } = {}) {
    const liveU = resolveLiveUdhaariRow(u);
    if (liveU.isConverted) {
        showToast("ही उधारी आधीच व्याज खात्यात वर्ग केली आहे.", "err");
        return;
    }
    if (liveU.remP <= 0n) {
        showToast("उधारीची बाकी शून्य आहे. व्याज खात्यात वर्ग करता येणार नाही.", "err");
        return;
    }
    const todayIso = getIstTodayIso(0);
    const html = `
    <div class="modal-head">
      <div>
        <h3 style="color:var(--purple);">🔁 व्याज खात्यात वर्ग करा</h3>
        <div class="muted" style="font-size:0.71rem;">${esc(liveU.name)} • बाकी मुद्दल: ${formatPaiseInr(liveU.remP)}</div>
      </div>
      <button type="button" class="xs" id="udConvCloseBtn">✕</button>
    </div>

    <div class="meta-box" style="margin-bottom:9px; font-size:0.76rem; border-left:3px solid var(--purple); line-height:1.45;">
      बाकी <strong>${formatPaiseInr(liveU.remP)}</strong> रकमेचे नवीन सक्रिय <strong>व्याज खाते</strong> तयार होईल आणि ही उधारी नोंद दुहेरी मोजणीशिवाय <strong>'व्याज खात्यात वर्ग'</strong> म्हणून बंद होईल.
    </div>

    <div class="grid-2" style="gap:7px;">
      <div class="field"><label>व्याज दर (%) *</label><input type="number" id="udConvRate" step="0.1" min="0" max="200" value="2" /></div>
      <div class="field">
        <label>व्याज कालावधी</label>
        <select id="udConvPeriod">
          <option value="monthly" selected>दरमहा (%)</option>
          <option value="daily">रोजचा (%)</option>
          <option value="yearly">वार्षिक (%)</option>
        </select>
      </div>
      <div class="field">
        <label>व्याज पद्धत</label>
        <select id="udConvType">
          <option value="reducing" selected>रनिंग / रिड्यूसिंग</option>
          <option value="flat">फिक्स / फ्लॅट</option>
        </select>
      </div>
      <div class="field"><label>सुरू करण्याची तारीख *</label><input type="date" id="udConvDate" value="${esc(todayIso)}" /></div>
      <div class="field"><label>फिक्स मासिक व्याज (ऐच्छिक ₹)</label><input type="number" id="udConvFixedInt" min="0" value="0" /></div>
      <div class="field"><label>जामीनदार (ऐच्छिक)</label><input type="text" id="udConvGuarantor" placeholder="जामीनदाराचे नाव" /></div>
    </div>
    <div class="field" style="margin-top:6px;"><label>टीप</label><input type="text" id="udConvNote" value="${esc(liveU.note ? `उधारीतून वर्ग - ${liveU.note}` : "उधारीतून व्याज खात्यात वर्ग")}" /></div>

    <div class="row" style="gap:8px; margin-top:11px;">
      <button type="button" class="sm" style="flex:1;" id="udConvCancelBtn">रद्द करा</button>
      <button type="button" class="primary sm" style="flex:1.4;" id="udConvSubmitBtn">🔁 व्याज खाते तयार करा</button>
    </div>
  `;
    openModal("udhaariConvertModal", html, {
        maxWidth: "520px",
        onAfterRender: (card) => {
            if (!card)
                return;
            card.querySelector("#udConvCloseBtn")?.addEventListener("click", () => closeModal("udhaariConvertModal"));
            card.querySelector("#udConvCancelBtn")?.addEventListener("click", () => closeModal("udhaariConvertModal"));
            card.querySelector("#udConvSubmitBtn")?.addEventListener("click", async (ev) => {
                const curSt = getState();
                if (!curSt.user)
                    return;
                const btn = ev.currentTarget;
                const ok = await openConfirmDialog({
                    title: "व्याज खात्यात वर्ग करायचे का?",
                    message: `'${liveU.name}' यांची उधारी बाकी ${formatPaiseInr(liveU.remP)} आता व्याज खात्यात वर्ग होईल. पुढे जायचे का?`,
                    confirmText: "हो, वर्ग करा"
                });
                if (!ok)
                    return;
                btn.disabled = true;
                try {
                    await convertUdhaariToBorrower(curSt.user.uid, liveU, {
                        rate: card.querySelector("#udConvRate")?.value || 2,
                        ratePeriod: card.querySelector("#udConvPeriod")?.value || "monthly",
                        interestType: card.querySelector("#udConvType")?.value || "reducing",
                        loanDate: card.querySelector("#udConvDate")?.value || todayIso,
                        fixedMonthlyInterest: card.querySelector("#udConvFixedInt")?.value || 0,
                        guarantor: card.querySelector("#udConvGuarantor")?.value || "",
                        note: card.querySelector("#udConvNote")?.value || "",
                        sourceYm: reportYm
                    }, curSt.user.email);
                    closeModal("udhaariConvertModal");
                    closeModal("udhaariPassbookModal");
                    showToast("✅ उधारी यशस्वीरित्या व्याज खात्यात वर्ग झाली!", "ok");
                    if (typeof onDone === "function")
                        setTimeout(onDone, 220);
                }
                catch (err) {
                    btn.disabled = false;
                    showToast("❌ " + (err?.message || "एरर आला"), "err");
                }
            });
        }
    });
}
export function openUdhaariPassbookModal(u, { reportYm, onDone } = {}) {
    let pbDirty = false;
    const finishPassbook = () => {
        closeModal("udhaariPassbookModal");
    };
    const renderPassbook = () => {
        const curSt = getState();
        const liveU = resolveLiveUdhaariRow(u);
        const entries = buildUdhaariPassbookEntries(liveU);
        const biz = String(curSt.profile?.bizName || "व्याज हिशोब वही");
        const upiId = String(curSt.profile?.upiId || "").trim();
        const mob = cleanMobile(liveU.mobile);
        const hide = Boolean(curSt.ui?.hideAmounts);
        const upiUri = (upiId && !liveU.isFull && !liveU.isConverted && liveU.remP > 0n)
            ? buildSafeUpiUri({
                upiId,
                payeeName: biz,
                amount: paiseToRupees(liveU.remP),
                note: `Udhaari ${String(liveU.name || "").trim().slice(0, 20)}`
            })
            : "";
        const qrSrc = upiUri ? generateQrSvgDataUrl(upiUri) : "";
        const rowsHtml = entries.map((ev) => `
      <tr>
        <td>${esc(fmtDateShort(ev.date))}</td>
        <td>
          <strong>${esc(ev.label)}</strong>
          <div class="muted" style="font-size:0.68rem;">${esc(ev.mode)}${ev.note ? ` • ${esc(ev.note)}` : ""}</div>
        </td>
        <td style="text-align:right; color:var(--danger);">${ev.debitP > 0n ? (hide ? "₹••" : `+${formatPaiseInr(ev.debitP)}`) : "-"}</td>
        <td style="text-align:right; color:var(--accent-2);">${ev.creditP > 0n ? (hide ? "₹••" : `-${formatPaiseInr(ev.creditP)}`) : "-"}</td>
        <td style="text-align:right;"><strong>${hide ? "₹••" : formatPaiseInr(ev.balanceAfterP)}</strong></td>
      </tr>
    `).join("") || `<tr><td colspan="5" style="text-align:center;">नोंद नाही</td></tr>`;
        const convRowHtml = liveU.isConverted ? `
      <tr style="background:rgba(139,92,246,0.08);">
        <td>${esc(fmtDateShort(liveU.convertedAt || ""))}</td>
        <td colspan="3"><strong>🔁 व्याज खात्यात वर्ग (Principal: ${esc(formatRupeesInr(liveU.convertedAmount || 0, hide))})</strong></td>
        <td style="text-align:right;"><strong>₹0</strong></td>
      </tr>
    ` : "";
        const html = `
      <div class="modal-head">
        <div>
          <h3 style="color:var(--purple);">📜 उधारी पासबुक — ${esc(liveU.name)}</h3>
          <div class="muted" style="font-size:0.71rem;">${mob ? `📞 ${esc(mob)} • ` : ""}मूळ तारीख: ${esc(fmtDateShort(liveU.givenDate))}${liveU.promiseDate ? ` • वायदा: ${esc(fmtDateShort(liveU.promiseDate))}` : ""}</div>
        </div>
        <button type="button" class="xs" id="udPbCloseBtn">✕</button>
      </div>

      <div class="grid-3" style="margin-bottom:9px;">
        <div class="meta-box" style="text-align:center;"><div class="muted" style="font-size:0.66rem;">एकूण दिले</div><strong class="gold-text">${hide ? "₹••••" : formatPaiseInr(liveU.amtP)}</strong></div>
        <div class="meta-box" style="text-align:center;"><div class="muted" style="font-size:0.66rem;">एकूण जमा</div><strong class="ok">${hide ? "₹••••" : formatPaiseInr(liveU.paidP)}</strong></div>
        <div class="meta-box" style="text-align:center;"><div class="muted" style="font-size:0.66rem;">${liveU.isConverted ? "वर्ग स्थिती" : "सध्याची बाकी"}</div><strong class="purple-text">${liveU.isConverted ? "व्याज खात्यात" : (hide ? "₹••••" : formatPaiseInr(liveU.remP))}</strong></div>
      </div>

      <div class="row" style="gap:6px; margin-bottom:9px; flex-wrap:wrap;">
        ${!liveU.isConverted ? `<button type="button" class="primary xs" id="udPbTopUpBtn">➕ आणखी द्या</button>` : ""}
        ${!liveU.isFull && !liveU.isConverted && liveU.remP > 0n ? `<button type="button" class="xs" id="udPbConvertBtn">🔁 व्याज खात्यात बदला</button>` : ""}
        <button type="button" class="xs" id="udPbEditBtn">✏️ बदला</button>
        <button type="button" class="teal xs" id="udPbWaBtn">💬 WA पासबुक</button>
        <button type="button" class="primary xs" id="udPbPrintBtn">🖨️ PDF पासबुक</button>
      </div>

      <div class="meta-box" style="max-height:36vh; overflow:auto; padding:0;">
        <table class="data-tbl" style="width:100%; font-size:0.77rem;">
          <thead><tr><th>तारीख</th><th>तपशील</th><th style="text-align:right;">दिले</th><th style="text-align:right;">जमा</th><th style="text-align:right;">बाकी</th></tr></thead>
          <tbody>${rowsHtml}${convRowHtml}</tbody>
        </table>
      </div>

      ${qrSrc ? `
        <div class="meta-box row" style="margin-top:9px; gap:10px; align-items:center;">
          <img src="${qrSrc}" alt="UPI QR" style="width:82px; height:82px; border-radius:8px; background:#fff; padding:3px;" />
          <div style="font-size:0.75rem; line-height:1.45;">
            <div><strong>📲 त्वरित UPI परतफेड QR</strong></div>
            <div>बाकी रक्कम: <strong class="purple-text">${formatPaiseInr(liveU.remP)}</strong></div>
            <div class="muted">UPI: ${esc(upiId)}</div>
          </div>
        </div>
      ` : (!liveU.isFull && !liveU.isConverted && liveU.remP > 0n ? `
        <div class="muted" style="font-size:0.71rem; margin-top:8px;">💡 सेटिंग्जमध्ये तुमचा UPI ID सेव्ह केल्यास येथे थेट Scan & Pay QR कोड दिसेल.</div>
      ` : "")}
    `;
        openModal("udhaariPassbookModal", html, {
            maxWidth: "620px",
            onClose: () => {
                if (pbDirty && typeof onDone === "function")
                    setTimeout(onDone, 60);
            },
            onAfterRender: (card) => {
                if (!card)
                    return;
                card.querySelector("#udPbCloseBtn")?.addEventListener("click", finishPassbook);
                card.querySelector("#udPbTopUpBtn")?.addEventListener("click", () => {
                    openUdhaariTopUpModal(liveU, {
                        onDone: () => {
                            pbDirty = true;
                            renderPassbook();
                        }
                    });
                });
                card.querySelector("#udPbEditBtn")?.addEventListener("click", () => {
                    openUdhaariEditModal(liveU, {
                        onDone: () => {
                            pbDirty = true;
                            renderPassbook();
                        }
                    });
                });
                card.querySelector("#udPbConvertBtn")?.addEventListener("click", () => {
                    openUdhaariConvertModal(liveU, { reportYm, onDone });
                });
                card.querySelector("#udPbWaBtn")?.addEventListener("click", () => {
                    const lines = entries.map((ev) => {
                        const amtTxt = ev.debitP > 0n ? `+${formatPaiseInr(ev.debitP)}` : `-${formatPaiseInr(ev.creditP)}`;
                        return `• ${fmtDateShort(ev.date)}: ${ev.label} ${amtTxt} (बाकी ${formatPaiseInr(ev.balanceAfterP)})`;
                    });
                    const statusLine = liveU.isConverted
                        ? `स्थिती: व्याज खात्यात वर्ग (₹${liveU.convertedAmount || 0})`
                        : `सध्याची येणे बाकी: *${formatPaiseInr(liveU.remP)}*`;
                    const msg = `नमस्कार *${liveU.name}*,\n*${biz}* — उधारी पासबुक:\n\n${lines.join("\n")}\n\n${statusLine}${upiId && !liveU.isFull && !liveU.isConverted ? `\nUPI ID: ${upiId}` : ""}\nधन्यवाद!`;
                    openWhatsApp(liveU.mobile, msg);
                });
                card.querySelector("#udPbPrintBtn")?.addEventListener("click", () => {
                    const printRows = entries.map((ev) => `
            <tr>
              <td>${esc(fmtDateShort(ev.date))}</td>
              <td>${esc(ev.label)} (${esc(ev.mode)})${ev.note ? ` — ${esc(ev.note)}` : ""}</td>
              <td class="pw-num">${ev.debitP > 0n ? formatPaiseInr(ev.debitP) : "-"}</td>
              <td class="pw-num">${ev.creditP > 0n ? formatPaiseInr(ev.creditP) : "-"}</td>
              <td class="pw-num"><strong>${formatPaiseInr(ev.balanceAfterP)}</strong></td>
            </tr>
          `).join("");
                    printPureWhiteA4(`
            <div class="pw-head">
              <div><h2 class="pw-title">${esc(biz)} — उधारी पासबुक (${esc(liveU.name)})</h2></div>
              <div class="pw-sub">मोबाईल: ${esc(mob || "-")} • प्रिंट: ${esc(fmtDateShort(getIstTodayIso(0)))}</div>
            </div>
            <div class="pw-kpi">
              <span>एकूण दिले: ${formatPaiseInr(liveU.amtP)}</span>
              <span>एकूण जमा: ${formatPaiseInr(liveU.paidP)}</span>
              <span>बाकी: ${liveU.isConverted ? "व्याज खात्यात वर्ग" : formatPaiseInr(liveU.remP)}</span>
            </div>
            <table class="pw-tbl">
              <thead><tr><th>तारीख</th><th>तपशील</th><th class="pw-num">दिले (+)</th><th class="pw-num">जमा (-)</th><th class="pw-num">बाकी</th></tr></thead>
              <tbody>${printRows}</tbody>
            </table>
            ${qrSrc ? `<div style="margin-top:12px; display:flex; align-items:center; gap:12px;"><img src="${qrSrc}" style="width:92px; height:92px;" alt="UPI QR" /><div><strong>UPI पेमेंट QR</strong><div>UPI: ${esc(upiId)}</div><div>बाकी रक्कम: ${formatPaiseInr(liveU.remP)}</div></div></div>` : ""}
          `);
                });
            }
        });
    };
    renderPassbook();
}
export function openUdhaariModal(initialTab = "pending") {
    activeTab = initialTab;
    showAddForm = false;
    searchQuery = "";
    const refreshIfOpen = () => {
        const el = document.getElementById("udhaariModal");
        if (el && !el.classList.contains("hidden"))
            renderInner();
    };
    const renderInner = () => {
        const st = getState();
        const report = getUnifiedMonthReport();
        const ud = report.udhaari;
        const hide = st.ui.hideAmounts;
        const todayIso = getIstTodayIso(0);
        const autoCbDefault = Boolean(st.settings?.autoCashbookLink);
        const pendingItems = ud.rows
            .filter((u) => !u.isFull && !u.isConverted)
            .sort((a, b) => String(a.promiseDate || "9999").localeCompare(String(b.promiseDate || "9999")));
        const dueItems = pendingItems.filter((u) => u.promiseDate && u.promiseDate <= todayIso);
        const paidItems = ud.rows.filter((u) => u.isFull || u.isConverted);
        const base = activeTab === "pending" ? pendingItems : activeTab === "due" ? dueItems : paidItems;
        const q = searchQuery.trim().toLowerCase();
        const list = base.filter((u) => !q || `${u.name || ""} ${u.mobile || ""} ${u.note || ""}`.toLowerCase().includes(q));
        const cardsHtml = list.length
            ? list.map((u) => {
                const mob = cleanMobile(u.mobile);
                const isDue = !u.isFull && !u.isConverted && u.promiseDate && u.promiseDate <= todayIso;
                const borderCol = u.isConverted ? "var(--accent-2)" : u.isFull ? "var(--accent-2)" : isDue ? "var(--danger)" : "var(--purple)";
                const addCount = Array.isArray(u.additions) ? u.additions.length : 0;
                const lastAdd = addCount ? u.additions[addCount - 1] : null;
                const timeline = u.isConverted
                    ? `🔁 व्याज खात्यात वर्ग: ${esc(fmtDateShort(u.convertedAt || ""))} (${esc(fmtYmMr(u.convertedYm || report.ym))})`
                    : u.isFull
                        ? `✅ घेतले: ${esc(fmtYmMr(u.givenYm))} → परत: ${esc(fmtYmMr(u.retYm || report.ym))}`
                        : `📅 दिले: ${esc(fmtDateShort(u.givenDate))}${u.promiseDate ? ` • ⏰ वायदा: ${esc(fmtDateShort(u.promiseDate))}` : ""}${lastAdd?.date ? ` • ➕ शेवटची वाढ: ${esc(fmtDateShort(lastAdd.date))}` : ""}`;
                return `
            <div class="meta-box" style="margin-bottom:7px; border-left:3px solid ${borderCol};">
              <div class="row-between">
                <div style="min-width:0;">
                  <div style="font-weight:800; font-size:0.87rem;">
                    ${esc(u.name)}
                    ${u.givenYm < report.ym && !u.isFull && !u.isConverted ? `<span class="badge partial">मागील महिना</span>` : ""}
                    ${addCount > 0 ? `<span class="badge partial">वाढीव (${addCount})</span>` : ""}
                    ${u.isConverted ? `<span class="badge paid">🔁 व्याज खात्यात वर्ग</span>` : ""}
                  </div>
                  <div class="muted" style="font-size:0.71rem; margin-top:2px;">${timeline}</div>${u.uncertain ? "<small>जुन्या परतफेडीची तारीख उपलब्ध नाही. या महिन्याची शिल्लक अंदाजित आहे.</small>" : ""}
                  ${(u.paidP > 0n || addCount > 0) && !u.isFull && !u.isConverted ? `<div class="ok" style="font-size:0.71rem;">एकूण: ${formatPaiseInr(u.amtP)} • जमा: ${formatPaiseInr(u.paidP)}</div>` : ""}
                  ${u.note ? `<div class="muted" style="font-size:0.71rem;">📝 ${esc(u.note)}</div>` : ""}
                </div>
                <div style="text-align:right; white-space:nowrap;">
                  <strong style="color:${u.isConverted || u.isFull ? "var(--accent-2)" : "var(--purple)"}; font-size:0.94rem;">${hide ? "₹••••" : formatPaiseInr(u.isConverted ? toPaise(u.convertedAmount || 0) : (u.isFull ? u.amtP : u.remP))}</strong>
                  <div class="muted" style="font-size:0.64rem;">${u.isConverted ? "व्याज खात्यात" : (u.isFull ? "परत मिळाले" : "येणे बाकी")}</div>
                </div>
              </div>
              <div class="row" style="margin-top:7px; gap:5px; flex-wrap:wrap;">
                ${!u.isFull && !u.isConverted ? `<select aria-label="परतफेड माध्यम" data-ud-mode><option>Cash</option><option>UPI</option><option>Bank</option></select>` : ""}
                ${!u.isFull && !u.isConverted ? `<button type="button" class="success xs" data-ud-pay="${esc(u.id)}">💰 जमा करा</button>` : ""}
                ${!u.isConverted ? `<button type="button" class="primary xs" data-ud-topup="${esc(u.id)}">➕ आणखी द्या</button>` : ""}
                <button type="button" class="xs" data-ud-passbook="${esc(u.id)}">📜 पासबुक</button>
                <button type="button" class="xs" data-ud-edit="${esc(u.id)}">✏️ बदला</button>
                ${mob.length >= 10 ? `<button type="button" class="teal xs" data-ud-call="${esc(mob)}">📞 Call</button>` : ""}
                ${mob.length >= 10 ? `<button type="button" class="primary xs" data-ud-wa="${esc(u.id)}">💬 WA</button>` : ""}
                ${!u.isConverted ? `<button type="button" class="danger xs" data-ud-del="${esc(u.id)}">🗑️</button>` : ""}
              </div>
            </div>
          `;
            }).join("")
            : `<div class="muted" style="text-align:center; padding:18px;">या विभागात कोणतीही उधारी नोंद नाही.</div>`;
        const html = `
      <div class="modal-head">
        <div>
          <h3 style="color:var(--purple);">🤝 उधारी हिशोब (${esc(fmtYmMr(report.ym))})</h3>
          <div class="muted" style="font-size:0.7rem;">व्याजाच्या हिशोबापेक्षा १००% स्वतंत्र</div>
        </div>
        <div class="row" style="gap:5px;">
          <button type="button" class="success xs" id="udToggleFormBtn">${showAddForm ? "✕ बंद" : "+ नवीन"}</button>
          <button type="button" class="primary xs" id="udPrintBtn">🖨️ PDF</button>
          <button type="button" class="xs" id="udCloseBtn">✕</button>
        </div>
      </div>

      <div class="grid-3" style="margin-bottom:9px;">
        <div class="meta-box" style="text-align:center;"><div class="muted" style="font-size:0.66rem;">एकूण उधारी</div><strong class="gold-text">${formatRupeesInr(ud.totalGiven, hide)}</strong></div>
        <div class="meta-box" style="text-align:center;"><div class="muted" style="font-size:0.66rem;">परत मिळाली</div><strong class="ok">${formatRupeesInr(ud.totalReturned, hide)}</strong></div>
        <div class="meta-box" style="text-align:center;"><div class="muted" style="font-size:0.66rem;">येणे बाकी</div><strong class="purple-text">${formatRupeesInr(ud.totalRemaining, hide)}</strong></div>
      </div>

      ${showAddForm ? `
        <div class="meta-box" style="margin-bottom:9px; border-style:dashed; border-color:var(--purple);">
          <div class="grid-2" style="gap:6px;">
            <div class="field"><label>व्यक्तीचे नाव *</label><input type="text" id="udInName" placeholder="पूर्ण नाव" /></div>
            <div class="field"><label>मोबाईल</label><input type="tel" id="udInMob" placeholder="10 अंकी नंबर" /></div>
            <div class="field"><label>रक्कम (₹) *</label><input type="number" id="udInAmt" min="0.01" step="0.01" placeholder="5000" /></div>
            <div class="field"><label>दिल्याची तारीख</label><input type="date" id="udInDate" value="${todayIso}" /></div>
            <div class="field"><label>वायदा तारीख</label><input type="date" id="udInProm" /></div>
            <div class="field">
              <label>माध्यम</label>
              <select id="udInMode"><option value="Cash">Cash</option><option value="UPI">UPI</option><option value="Bank">Bank</option></select>
            </div>
          </div>
          <div class="field" style="margin-top:6px;"><label>टीप</label><input type="text" id="udInNote" placeholder="कारण" /></div>
          <div id="udDupMatchBox" class="hidden" style="margin-top:7px;"></div>
          <label class="row" style="gap:8px; margin-top:7px; font-size:0.76rem; cursor:pointer;">
            <input type="checkbox" id="udInAutoCb" ${autoCbDefault ? "checked" : ""} />
            <span>कॅशबुकमध्ये खर्च (Out) नोंद आपोआप करा</span>
          </label>
          <button type="button" class="success sm" style="width:100%; margin-top:8px;" id="udSaveBtn">💾 उधारी सेव्ह करा</button>
        </div>
      ` : ""}

      <div class="tab-row-3">
        <button type="button" class="seg-btn ${activeTab === "pending" ? "is-active" : ""}" data-udtab="pending">⏳ बाकी (${pendingItems.length})</button>
        <button type="button" class="seg-btn ${activeTab === "due" ? "is-active" : ""}" data-udtab="due">🔔 वायदे (${dueItems.length})</button>
        <button type="button" class="seg-btn ${activeTab === "paid" ? "is-active" : ""}" data-udtab="paid">✅ जमा/वर्ग (${paidItems.length})</button>
      </div>

      <input type="text" id="udSearchInp" class="search-input" value="${esc(searchQuery)}" placeholder="🔍 उधारी यादीत नाव शोधा..." />
      <div style="max-height:48vh; overflow-y:auto;">${cardsHtml}</div>
    `;
        openModal("udhaariModal", html, {
            onAfterRender: (card) => {
                if (!card)
                    return;
                card.querySelector("#udCloseBtn")?.addEventListener("click", () => closeModal("udhaariModal"));
                card.querySelector("#udToggleFormBtn")?.addEventListener("click", () => { showAddForm = !showAddForm; renderInner(); });
                card.querySelectorAll("[data-udtab]").forEach((btn) => {
                    btn.addEventListener("click", () => {
                        activeTab = btn.getAttribute("data-udtab");
                        renderInner();
                    });
                });
                const sInp = card.querySelector("#udSearchInp");
                sInp?.addEventListener("input", () => {
                    searchQuery = sInp.value;
                    const pos = sInp.selectionStart || searchQuery.length;
                    renderInner();
                    const next = document.getElementById("udSearchInp");
                    if (next) {
                        next.focus();
                        next.setSelectionRange(pos, pos);
                    }
                });
                const nameInp = card.querySelector("#udInName");
                const mobInp = card.querySelector("#udInMob");
                const dupBox = card.querySelector("#udDupMatchBox");
                const refreshDupHint = () => {
                    if (!dupBox)
                        return;
                    const matched = findMatchingUdhaari(nameInp?.value, mobInp?.value);
                    if (!matched) {
                        dupBox.className = "hidden";
                        dupBox.innerHTML = "";
                        return;
                    }
                    const mRemP = toPaise(matched.amount || 0) - toPaise(matched.paidAmount || 0);
                    dupBox.className = "meta-box";
                    dupBox.style.cssText = "margin-top:7px; border-left:3px solid var(--purple); font-size:0.75rem;";
                    dupBox.innerHTML = `
            <div class="row-between" style="gap:8px; align-items:center;">
              <div>
                💡 <strong>${esc(matched.name)}</strong>${cleanMobile(matched.mobile) ? ` (${esc(cleanMobile(matched.mobile))})` : ""} यांचे उधारी खाते आधीपासून आहे (बाकी: <strong>${formatPaiseInr(mRemP > 0n ? mRemP : 0n)}</strong>).
              </div>
              <button type="button" class="primary xs" data-ud-dup-topup="${esc(matched.id)}">➕ यातच जोडा</button>
            </div>
          `;
                    dupBox.querySelector("[data-ud-dup-topup]")?.addEventListener("click", () => {
                        openUdhaariTopUpModal(matched, {
                            defaultAmount: card.querySelector("#udInAmt")?.value || "",
                            defaultDate: card.querySelector("#udInDate")?.value || todayIso,
                            defaultMode: card.querySelector("#udInMode")?.value || "Cash",
                            defaultProm: card.querySelector("#udInProm")?.value || undefined,
                            defaultNote: card.querySelector("#udInNote")?.value || "",
                            onDone: () => {
                                showAddForm = false;
                                renderInner();
                            }
                        });
                    });
                };
                nameInp?.addEventListener("input", refreshDupHint);
                mobInp?.addEventListener("input", refreshDupHint);
                card.querySelector("#udSaveBtn")?.addEventListener("click", async (ev) => {
                    const curSt = getState();
                    if (!curSt.user)
                        return;
                    const btn = ev.currentTarget;
                    const amt = Number(card.querySelector("#udInAmt")?.value || 0);
                    const givenDate = card.querySelector("#udInDate")?.value || "";
                    const mode = card.querySelector("#udInMode")?.value || "Cash";
                    const nameVal = card.querySelector("#udInName")?.value || "";
                    const postCb = Boolean(card.querySelector("#udInAutoCb")?.checked);
                    btn.disabled = true;
                    try {
                        const res = await addUdhaari(curSt.user.uid, {
                            name: nameVal,
                            mobile: card.querySelector("#udInMob")?.value || "",
                            amount: amt,
                            givenDate,
                            promiseDate: card.querySelector("#udInProm")?.value || "",
                            note: card.querySelector("#udInNote")?.value || "",
                            mode,
                            autoCashbook: postCb
                        }, curSt.user.email);
                        if (typeof res === "string" && postCb) {
                            await maybeAutoPostCashbook({
                                uid: curSt.user.uid,
                                txId: `add_${res}`,
                                kind: "udhaari_out",
                                type: "out",
                                accountId: res,
                                name: nameVal,
                                amount: amt,
                                mode,
                                date: givenDate || todayIso,
                                force: true,
                                label: "उधारी दिली"
                            }).catch(() => { });
                        }
                        showAddForm = false;
                        showToast(typeof res === "object" && res?.status === "queued_offline" ? "📴 ऑफलाइन: उधारी नोंद रांगेत जतन!" : "✅ उधारी नोंद सेव्ह झाली!", "ok");
                        setTimeout(refreshIfOpen, 220);
                    }
                    catch (err) {
                        btn.disabled = false;
                        showToast("❌ " + (err?.message || "एरर आला"), "err");
                    }
                });
                card.querySelectorAll("[data-ud-topup]").forEach((b) => {
                    b.addEventListener("click", () => {
                        const u = resolveLiveUdhaariRow({ id: b.getAttribute("data-ud-topup") });
                        if (!u?.id)
                            return;
                        openUdhaariTopUpModal(u, { onDone: refreshIfOpen });
                    });
                });
                card.querySelectorAll("[data-ud-edit]").forEach((b) => {
                    b.addEventListener("click", () => {
                        const u = resolveLiveUdhaariRow({ id: b.getAttribute("data-ud-edit") });
                        if (!u?.id)
                            return;
                        openUdhaariEditModal(u, { onDone: refreshIfOpen });
                    });
                });
                card.querySelectorAll("[data-ud-passbook]").forEach((b) => {
                    b.addEventListener("click", () => {
                        const u = resolveLiveUdhaariRow({ id: b.getAttribute("data-ud-passbook") });
                        if (!u?.id)
                            return;
                        openUdhaariPassbookModal(u, { reportYm: report.ym, onDone: refreshIfOpen });
                    });
                });
                card.querySelectorAll("[data-ud-call]").forEach((b) => b.addEventListener("click", () => triggerCall(b.getAttribute("data-ud-call"))));
                card.querySelectorAll("[data-ud-wa]").forEach((b) => {
                    b.addEventListener("click", () => {
                        const u = resolveLiveUdhaariRow({ id: b.getAttribute("data-ud-wa") });
                        if (!u?.id)
                            return;
                        const biz = String(st.profile?.bizName || "व्याज हिशोब वही");
                        const msg = u.isConverted
                            ? `नमस्कार *${u.name}*,\nतुमची उधारी *${formatRupeesInr(u.convertedAmount || 0)}* व्याज खात्यात वर्ग करण्यात आली आहे.\n— *${biz}*`
                            : u.isFull
                                ? `नमस्कार *${u.name}*,\nतुमची उधारी *${formatPaiseInr(u.amtP)}* पूर्ण परत मिळाली आहे. धन्यवाद!\n— *${biz}*`
                                : `नमस्कार *${u.name}*,\nआपणास *${fmtDateShort(u.givenDate)}* रोजी दिलेली उधारी *${formatPaiseInr(u.remP)}* येणे बाकी आहे.${u.promiseDate ? `\nवायदा: *${fmtDateShort(u.promiseDate)}*` : ""}\nकृपया वेळेवर परत करावी. धन्यवाद!\n— *${biz}*`;
                        openWhatsApp(u.mobile, msg);
                    });
                });
                card.querySelectorAll("[data-ud-pay]").forEach((el) => {
                    const b = el;
                    b.addEventListener("click", async () => {
                        const u = resolveLiveUdhaariRow({ id: b.getAttribute("data-ud-pay") });
                        const curSt = getState();
                        if (!u?.id || !curSt.user)
                            return;
                        const remRup = paiseToRupees(u.remP);
                        const rawAmt = await openPromptDialog({
                            title: "उधारी परतफेड नोंद",
                            message: `'${u.name}' यांच्या बाकी उधारी (₹${remRup.toLocaleString("en-IN")}) मधून किती रुपये परत मिळाले?`,
                            defaultValue: String(remRup),
                            inputType: "number",
                            inputMode: "decimal",
                            min: "0.01",
                            step: "0.01",
                            confirmText: "जमा करा"
                        });
                        if (!rawAmt)
                            return;
                        const amt = Number(rawAmt.value || 0);
                        if (!Number.isFinite(amt) || amt <= 0) {
                            showToast("⚠️ कृपया योग्य रक्कम टाका.", "err");
                            return;
                        }
                        const mode = b.parentElement?.querySelector("[data-ud-mode]")?.value || "Cash";
                        const autoCashbook = Boolean(curSt.settings?.autoCashbookLink);
                        b.disabled = true;
                        try {
                            const res = await collectUdhaariReturn(curSt.user.uid, u, amt, report.ym, {
                                mode,
                                autoCashbook,
                                userEmail: curSt.user.email
                            });
                            if (res?.status === "duplicate") {
                                showToast("⚠️ ही परतफेड आधीच नोंदवली आहे.", "info");
                                b.disabled = false;
                                return;
                            }
                            if (res?.status === "committed") {
                                const cRes = res;
                                await maybeAutoPostCashbook({
                                    uid: curSt.user.uid,
                                    txId: cRes.txId,
                                    kind: "udhaari",
                                    accountId: u.id,
                                    name: cRes.name || u.name,
                                    amount: amt,
                                    mode,
                                    date: cRes.date || getIstTodayIso(),
                                    label: "उधारी परतफेड"
                                }).catch(() => { });
                            }
                            showToast(res.status === "queued_offline" ? "📴 ऑफलाइन रांगेत जतन!" : `✅ ₹${amt} उधारी परतफेड जमा!`, "ok");
                            setTimeout(refreshIfOpen, 220);
                        }
                        catch (err) {
                            b.disabled = false;
                            showToast("❌ " + (err?.message || "एरर आला"), "err");
                        }
                    });
                });
                card.querySelectorAll("[data-ud-del]").forEach((el) => {
                    const b = el;
                    b.addEventListener("click", async () => {
                        if (b.disabled)
                            return;
                        const u = resolveLiveUdhaariRow({ id: b.getAttribute("data-ud-del") });
                        const curSt = getState();
                        if (!u?.id || !curSt.user)
                            return;
                        const ok = await openConfirmDialog({
                            title: "उधारी डिलीट करा",
                            message: `'${u.name}' यांची उधारी कायमची डिलीट करायची का?`,
                            confirmText: "हो, डिलीट करा",
                            danger: true
                        });
                        if (!ok)
                            return;
                        b.disabled = true;
                        try {
                            await deleteUdhaari(curSt.user.uid, u, curSt.user.email);
                            showToast("🗑️ उधारी डिलीट झाली.", "ok");
                            setTimeout(refreshIfOpen, 220);
                        }
                        catch (err) {
                            b.disabled = false;
                            showToast("❌ " + (err?.message || "एरर आला"), "err");
                        }
                    });
                });
                card.querySelector("#udPrintBtn")?.addEventListener("click", () => {
                    const biz = String(st.profile?.bizName || "व्याज हिशोब वही");
                    const rowsHtml = list.map((u, i) => `
            <tr>
              <td style="text-align:center;">${i + 1}</td>
              <td><strong>${esc(u.name)}</strong>${cleanMobile(u.mobile) ? `<span class="pw-mob">${esc(cleanMobile(u.mobile))}</span>` : ""}</td>
              <td>${esc(fmtDateShort(u.givenDate))}</td>
              <td>${esc(fmtDateShort(u.promiseDate))}</td>
              <td class="pw-num">${formatPaiseInr(u.amtP)}</td>
              <td class="pw-num">${formatPaiseInr(u.paidP)}</td>
              <td class="pw-num"><strong>${formatPaiseInr(u.remP)}</strong></td>
              <td>${u.isConverted ? `व्याज खात्यात वर्ग (${esc(fmtYmMr(u.convertedYm || report.ym))})` : (u.isFull ? `जमा (${esc(fmtYmMr(u.retYm || report.ym))})` : "बाकी")}</td>
            </tr>
          `).join("") || `<tr><td colspan="8" style="text-align:center;">नोंद नाही</td></tr>`;
                    printPureWhiteA4(`
            <div class="pw-head">
              <div><h2 class="pw-title">${esc(biz)} — स्वतंत्र उधारी अहवाल (${esc(fmtYmMr(report.ym))})</h2></div>
              <div class="pw-sub">दिनांक: ${esc(fmtDateShort(todayIso))} • नोंदी: ${list.length}</div>
            </div>
            <div class="pw-kpi">
              <span>एकूण उधारी: ${formatRupeesInr(ud.totalGiven)}</span>
              <span>परत मिळाली: ${formatRupeesInr(ud.totalReturned)}</span>
              <span>येणे बाकी: ${formatRupeesInr(ud.totalRemaining)}</span>
            </div>
            <table class="pw-tbl">
              <thead><tr><th>क्र.</th><th>व्यक्ती</th><th>दिलेली तारीख</th><th>वायदा</th><th class="pw-num">एकूण</th><th class="pw-num">परत</th><th class="pw-num">बाकी</th><th>स्थिती</th></tr></thead>
              <tbody>${rowsHtml}</tbody>
            </table>
          `);
                });
            }
        });
    };
    renderInner();
}
