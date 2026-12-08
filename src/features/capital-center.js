// Vyaj Hishob Vahi - Capital Management Center UI Modal (src-ts/features/capital-center.ts)
// Layer: features (no direct Firestore imports — routed via src/data/capital-repo.js)
import { getState, getUnifiedMonthReport } from "../core/store.js";
import { computeCapitalPosition } from "../core/capital-math.js";
import { formatRupeesInr, getIstTodayIso } from "../core/ledger-v16.js";
import { fetchCapitalEntries, addCapitalEntry, deleteCapitalEntry, readCachedCapitalEntries } from "../data/capital-repo.js";
import { esc, fmtDateShort, openModal, closeModal, openConfirmDialog, showToast } from "../ui/dom-utils.js";
import { svgIcon } from "../ui/icons.js";
export async function openCapitalCenterModal() {
    const st = getState();
    const uid = st.user?.uid;
    if (!uid)
        return;
    let entries = readCachedCapitalEntries(uid);
    const renderInner = () => {
        const curSt = getState();
        const report = getUnifiedMonthReport();
        const hide = Boolean(curSt.ui?.hideAmounts);
        const pos = computeCapitalPosition({
            capitalEntries: entries,
            deployedPrincipal: report.summary.totalPrincipal,
            udhaariRemaining: report.udhaari.totalRemaining,
            collectedInterest: report.summary.collectedInterest
        });
        const rowsHtml = entries.length
            ? entries.map((e) => `
          <div class="meta-box row-between" style="margin-bottom:6px;">
            <div>
              <div style="font-weight:800;">
                ${e.type === "withdraw" ? "➖ भांडवल कपात" : "➕ भांडवल गुंतवणूक"} • ${esc(e.source || "Cash")}
              </div>
              <div class="muted">${esc(fmtDateShort(e.date))} • ${esc(e.note || "")}</div>
            </div>
            <div class="row" style="gap:6px;">
              <strong class="${e.type === "withdraw" ? "err" : "ok"}">
                ${e.type === "withdraw" ? "-" : "+"}${formatRupeesInr(e.amount, hide)}
              </strong>
              <button type="button" class="xs danger" data-cap-del="${esc(e.id)}">${svgIcon("trash", 11)}</button>
            </div>
          </div>
        `).join("")
            : `<div class="muted" style="text-align:center;padding:12px;">अजून कोणतीही भांडवल नोंद नाही. खालील फॉर्ममधून व्यवसायाचे भांडवल जोडा.</div>`;
        const html = `
      <div class="modal-head">
        <h3>${svgIcon("wallet", 16)} भांडवल व्यवस्थापन केंद्र (Capital Center)</h3>
        <button type="button" id="capCloseBtn" class="sm">✕ बंद</button>
      </div>

      <div class="grid-2" style="margin-bottom:8px;">
        <div class="meta-box">
          <div class="muted">एकूण निव्वळ मालक भांडवल</div>
          <div style="font-size:1.05rem;font-weight:900;color:var(--gold);">${formatRupeesInr(pos.netOwnerCapital, hide)}</div>
        </div>
        <div class="meta-box">
          <div class="muted">बाजारात गुंतवलेले (मुद्दल + उधारी)</div>
          <div style="font-size:1.05rem;font-weight:900;color:var(--accent);">${formatRupeesInr(pos.totalMarketDeployed, hide)}</div>
        </div>
        <div class="meta-box">
          <div class="muted">उपलब्ध रिकामा शिल्लक निधी</div>
          <div style="font-size:1.05rem;font-weight:900;" class="${pos.isOverDeployed ? "err" : "ok"}">${formatRupeesInr(pos.availableLiquid, hide)}</div>
        </div>
        <div class="meta-box">
          <div class="muted">भांडवल वापर व मासिक परतावा</div>
          <div style="font-size:0.92rem;font-weight:900;">${pos.utilizationPct}% वापर • ${pos.monthlyYieldPct.toFixed(2)}% परतावा</div>
        </div>
      </div>

      <form id="capAddForm" class="card-box" style="margin-bottom:8px;">
        <div class="b-block-title">नवीन भांडवल वाढ / कपात नोंदवा</div>
        <div class="grid-2" style="margin-bottom:6px;">
          <div class="field">
            <label>प्रकार</label>
            <select id="capType">
              <option value="add">➕ भांडवल वाढवा (Capital In)</option>
              <option value="withdraw">➖ भांडवल काढा (Withdraw)</option>
            </select>
          </div>
          <div class="field">
            <label>माध्यम</label>
            <select id="capSource">
              <option value="Cash">Cash (रोख)</option>
              <option value="Bank">Bank</option>
              <option value="UPI">UPI</option>
            </select>
          </div>
          <div class="field">
            <label>रक्कम (₹)</label>
            <input id="capAmt" type="number" min="1" step="0.01" placeholder="उदा. 100000" required />
          </div>
          <div class="field">
            <label>तारीख</label>
            <input id="capDate" type="date" value="${esc(getIstTodayIso())}" required />
          </div>
        </div>
        <div class="field" style="margin-bottom:8px;">
          <label>तपशील / कारण</label>
          <input id="capNote" type="text" placeholder="उदा. व्यवसायासाठी सुरुवातीचे भांडवल" required />
        </div>
        <button type="submit" id="capSaveBtn" class="success" style="width:100%;">✅ भांडवल नोंद सेव्ह करा</button>
      </form>

      <div class="b-block-title">भांडवल इतिहास (${entries.length})</div>
      <div style="max-height:240px;overflow-y:auto;">${rowsHtml}</div>
    `;
        openModal("capitalCenterModal", html, {
            maxWidth: "540px",
            onAfterRender: (card) => {
                if (!card)
                    return;
                card.querySelector("#capCloseBtn")?.addEventListener("click", () => closeModal("capitalCenterModal"));
                card.querySelector("#capAddForm")?.addEventListener("submit", async (ev) => {
                    ev.preventDefault();
                    const btn = card.querySelector("#capSaveBtn");
                    if (btn)
                        btn.disabled = true;
                    try {
                        const res = await addCapitalEntry(uid, {
                            type: card.querySelector("#capType")?.value,
                            source: card.querySelector("#capSource")?.value,
                            amount: card.querySelector("#capAmt")?.value || 0,
                            date: card.querySelector("#capDate")?.value || getIstTodayIso(),
                            note: card.querySelector("#capNote")?.value || ""
                        }, curSt.user?.email || "");
                        entries = res.entries;
                        showToast("✅ भांडवल नोंद सुरक्षित सेव्ह झाली!", "ok");
                        renderInner();
                    }
                    catch (err) {
                        if (btn)
                            btn.disabled = false;
                        showToast("❌ " + (err?.message || "एरर आला"), "err");
                    }
                });
                card.querySelectorAll("[data-cap-del]").forEach((btn) => {
                    btn.addEventListener("click", async () => {
                        const id = btn.getAttribute("data-cap-del") || "";
                        const ok = await openConfirmDialog({
                            title: "भांडवल नोंद काढायची का?",
                            message: "ही भांडवल नोंद काढून टाकली जाईल व ऑडिट लॉगमध्ये नोंदवली जाईल.",
                            confirmText: "हो, काढा",
                            danger: true
                        });
                        if (!ok)
                            return;
                        try {
                            entries = await deleteCapitalEntry(uid, id, curSt.user?.email || "");
                            showToast("भांडवल नोंद काढली.", "ok");
                            renderInner();
                        }
                        catch (err) {
                            showToast("❌ " + (err?.message || "एरर आला"), "err");
                        }
                    });
                });
            }
        });
    };
    renderInner();
    entries = await fetchCapitalEntries(uid);
    renderInner();
}
