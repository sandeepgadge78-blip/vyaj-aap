// Vyaj Hishob Vahi - Monthly Bulk Interest & 0% Waiver Inspection Center (src-ts/features/bulk-interest.ts)
// Layer: features (read-first verification + safe 1-click jump / rate sync)
import { getState, getUnifiedMonthReport } from "../core/store.js";
import { fmtYmMr, formatRupeesInr } from "../core/ledger-v16.js";
import { syncInterestToCurrentRate } from "../data/borrowers-repo.js";
import { esc, openModal, closeModal, openConfirmDialog, showToast } from "../ui/dom-utils.js";
import { svgIcon } from "../ui/icons.js";
export function openBulkInterestModal(callbacks = {}) {
    const renderInner = () => {
        const st = getState();
        const report = getUnifiedMonthReport();
        const hide = Boolean(st.ui?.hideAmounts);
        const active = (report.rows || []).filter(({ ledger }) => !ledger.isClosed);
        const standardRows = active.filter(({ ledger }) => ledger.monthlyInterestPaise > 0n && !ledger.isFixedInterest);
        const fixedRows = active.filter(({ ledger }) => ledger.isFixedInterest);
        const zeroRows = active.filter(({ ledger }) => ledger.monthlyInterestPaise === 0n);
        const listHtml = active.map(({ b, ledger }) => `
      <div class="meta-box row-between" style="margin-bottom:5px;">
        <div>
          <div style="font-weight:800;">
            ${esc(b.name || "ग्राहक")}
            ${ledger.isFixedInterest ? `<span class="badge gold">निश्चित</span>` : ""}
            ${ledger.monthlyInterestPaise === 0n ? `<span class="badge partial">0% / ₹0</span>` : ""}
          </div>
          <div class="muted">
            मुद्दल: ${formatRupeesInr(ledger.principal, hide)} • दर: ${esc(b.rate || 0)}% (${esc(ledger.ratePeriod || "monthly")})
          </div>
        </div>
        <div class="row" style="gap:5px;">
          <strong>${formatRupeesInr(ledger.monthlyInterest, hide)}</strong>
          ${ledger.isFixedInterest ? `<button type="button" class="xs warn" data-bi-sync="${esc(b.id)}">दर सिंक</button>` : ""}
          <button type="button" class="xs primary" data-bi-jump="${esc(b.id)}">पहा</button>
        </div>
      </div>
    `).join("");
        openModal("bulkInterestModal", `
      <div class="modal-head">
        <h3>${svgIcon("calculator", 16)} मासिक व्याज आकारणी व तपासणी (${esc(fmtYmMr(report.ym))})</h3>
        <button type="button" id="biCloseBtn" class="sm">✕ बंद</button>
      </div>
      <div class="grid-3" style="margin-bottom:8px;">
        <div class="meta-box"><div class="muted">दरानुसार खाती</div><strong>${standardRows.length}</strong></div>
        <div class="meta-box"><div class="muted">निश्चित व्याज</div><strong>${fixedRows.length}</strong></div>
        <div class="meta-box"><div class="muted">₹0 / सूट खाती</div><strong>${zeroRows.length}</strong></div>
      </div>
      <div class="meta-box row-between" style="margin-bottom:8px;">
        <span>एकूण मासिक अपेक्षित व्याज (${active.length} सक्रिय खाती)</span>
        <strong class="gold-text">${formatRupeesInr(report.summary.expectedInterest, hide)}</strong>
      </div>
      <div style="max-height:52vh;overflow-y:auto;">${listHtml || `<div class="muted">सक्रिय खाती नाहीत.</div>`}</div>
    `, {
            maxWidth: "540px",
            onAfterRender: (card) => {
                if (!card)
                    return;
                card.querySelector("#biCloseBtn")?.addEventListener("click", () => closeModal("bulkInterestModal"));
                card.querySelectorAll("[data-bi-jump]").forEach((btn) => {
                    btn.addEventListener("click", () => {
                        const id = btn.getAttribute("data-bi-jump") || undefined;
                        closeModal("bulkInterestModal");
                        callbacks.onJumpBorrower?.(id);
                    });
                });
                card.querySelectorAll("[data-bi-sync]").forEach((btn) => {
                    btn.addEventListener("click", async () => {
                        const id = btn.getAttribute("data-bi-sync");
                        const hit = active.find(({ b }) => b.id === id)?.b;
                        const uid = st.user?.uid;
                        if (!hit || !uid)
                            return;
                        const ok = await openConfirmDialog({
                            title: "निश्चित व्याज काढून % दर लागू करा?",
                            message: `'${hit.name}' यांचे निश्चित व्याज काढून चालू मुद्दल व ${hit.rate}% दराने व्याज सिंक करायचे का?`,
                            confirmText: "हो, सिंक करा"
                        });
                        if (!ok)
                            return;
                        try {
                            await syncInterestToCurrentRate(uid, hit, report.ym, st.user?.email || "");
                            showToast("✅ व्याज दर अचूक सिंक झाला!", "ok");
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
}
