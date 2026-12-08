// Vyaj Hishob Vahi - Smart Notes & Agreements Center (src-ts/features/smart-notes.ts)
// Layer: features
import { getState } from "../core/store.js";
import { esc, fmtDateShort, openModal, closeModal } from "../ui/dom-utils.js";
import { svgIcon } from "../ui/icons.js";
export function openSmartNotesModal(callbacks = {}) {
    let query = "";
    const renderInner = () => {
        const st = getState();
        const notes = [];
        (st.borrowers || []).forEach((b) => {
            if (!b || b.isDeleted)
                return;
            const parts = [];
            if (b.note)
                parts.push(b.note);
            if (b.guarantor)
                parts.push(`जामीनदार: ${b.guarantor}`);
            if (b.extraGuarantors)
                parts.push(`इतर जामीनदार: ${b.extraGuarantors}`);
            if (b.settlement?.note)
                parts.push(`सेटलमेंट: ${b.settlement.note}`);
            if (!parts.length)
                return;
            notes.push({
                kind: "borrower",
                id: b.id,
                name: b.name || "ग्राहक",
                date: String(b.updatedAt || b.loanDate || ""),
                status: b.accountStatus === "closed" ? "बंद खाते" : "सक्रिय",
                text: parts.join(" • ")
            });
        });
        (st.udhaari || []).forEach((u) => {
            if (!u || u.isDeleted || !u.note)
                return;
            notes.push({
                kind: "udhaari",
                id: u.id,
                name: `${u.name || "व्यक्ती"} (उधारी)`,
                date: String(u.givenDate || ""),
                status: u.status === "paid" ? "जमा" : "बाकी",
                text: u.note
            });
        });
        const q = query.trim().toLowerCase();
        const filtered = notes.filter((n) => !q || `${n.name} ${n.text} ${n.status}`.toLowerCase().includes(q));
        const listHtml = filtered.length
            ? filtered.map((n) => `
          <div class="meta-box" style="margin-bottom:6px;">
            <div class="row-between">
              <strong>${esc(n.name)} <span class="badge">${esc(n.status)}</span></strong>
              ${n.kind === "borrower" ? `<button type="button" class="xs primary" data-sn-jump="${esc(n.id)}">कार्ड पहा</button>` : ""}
            </div>
            <div style="margin-top:4px;font-size:0.8rem;">${esc(n.text)}</div>
            <div class="muted" style="margin-top:3px;">${esc(fmtDateShort(n.date))}</div>
          </div>
        `).join("")
            : `<div class="muted" style="text-align:center;padding:14px;">कोणतीही नोंद आढळली नाही.</div>`;
        openModal("smartNotesModal", `
      <div class="modal-head">
        <h3>${svgIcon("list", 16)} स्मार्ट नोंदी व करार अटी (${filtered.length})</h3>
        <button type="button" id="snCloseBtn" class="sm">✕ बंद</button>
      </div>
      <input id="snSearchInp" class="search-input" type="search" placeholder="नाव, जामीनदार, करार किंवा टीप शोधा..." value="${esc(query)}" />
      <div style="max-height:58vh;overflow-y:auto;">${listHtml}</div>
    `, {
            maxWidth: "520px",
            onAfterRender: (card) => {
                if (!card)
                    return;
                card.querySelector("#snCloseBtn")?.addEventListener("click", () => closeModal("smartNotesModal"));
                const inp = card.querySelector("#snSearchInp");
                inp?.addEventListener("input", () => {
                    query = inp.value;
                    renderInner();
                    const nextInp = document.getElementById("snSearchInp");
                    if (nextInp) {
                        nextInp.focus();
                        nextInp.setSelectionRange(query.length, query.length);
                    }
                });
                card.querySelectorAll("[data-sn-jump]").forEach((btn) => {
                    btn.addEventListener("click", () => {
                        const id = btn.getAttribute("data-sn-jump") || undefined;
                        closeModal("smartNotesModal");
                        callbacks.onJumpBorrower?.(id);
                    });
                });
            }
        });
    };
    renderInner();
}
