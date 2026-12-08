// व्याज Infinity X - Shared UI Utilities, Zero-Observer Modal/Back Stack, Pure White Print व Marathi Phonetic Search (src-ts/ui/dom-utils.ts)
import { getIstParts } from "../core/ledger-v16.js";
const overlayStack = [];
const onCloseCallbacks = new Map();
export function esc(str) {
    const map = {
        "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    };
    return String(str ?? "").replace(/[&<>"']/g, (m) => map[m] ?? m);
}
export function isSafeImageDataUrl(url) {
    const s = String(url || "").trim();
    return /^data:image\/(png|jpe?g|webp|gif);base64,[a-zA-Z0-9+/=\s]+$/i.test(s);
}
export function cleanMobile(raw) {
    const d = String(raw || "").replace(/\D/g, "");
    if (d.length === 12 && d.startsWith("91"))
        return d.slice(2);
    if (d.length === 11 && d.startsWith("0"))
        return d.slice(1);
    return d.length >= 10 ? d.slice(-10) : d;
}
export function fmtDateShort(val) {
    if (!val)
        return "-";
    if (val instanceof Date && !Number.isNaN(val.getTime())) {
        return fmtDateShort(getIstParts(val).isoDate);
    }
    if (typeof val === "object" && typeof val.toDate === "function") {
        return fmtDateShort(getIstParts(val.toDate()).isoDate);
    }
    const s = String(val).trim();
    if (/^\d{4}-\d{2}-\d{2}T/.test(s)) {
        const dt = new Date(s);
        if (!Number.isNaN(dt.getTime()))
            return fmtDateShort(getIstParts(dt).isoDate);
    }
    const iso = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (iso)
        return `${iso[3]}/${iso[2]}/${iso[1]}`;
    return s || "-";
}
function marathiToRomanSkeleton(str) {
    if (!str)
        return "";
    const preConjuncts = String(str)
        .toLowerCase()
        .replace(/क्ष/g, "ksh")
        .replace(/ज्ञ/g, "dny")
        .replace(/त्र/g, "tr")
        .replace(/श्र/g, "shr");
    const map = {
        "अ": "a", "आ": "a", "इ": "i", "ई": "i", "उ": "u", "ऊ": "u", "ए": "e", "ऐ": "ai", "ओ": "o", "औ": "au",
        "क": "k", "ख": "kh", "ग": "g", "घ": "gh", "च": "ch", "छ": "chh", "ज": "j", "झ": "jh", "ट": "t", "ठ": "th",
        "ड": "d", "ढ": "dh", "ण": "n", "त": "t", "थ": "th", "द": "d", "ध": "dh", "न": "n", "प": "p", "फ": "ph",
        "ब": "b", "भ": "bh", "म": "m", "य": "y", "र": "r", "ल": "l", "व": "v", "श": "sh", "ष": "sh", "स": "s",
        "ह": "h", "ळ": "l", "ा": "a", "ि": "i", "ी": "i", "ु": "u", "ू": "u",
        "े": "e", "ै": "ai", "ो": "o", "ौ": "au", "ं": "n", "्": ""
    };
    let out = "";
    for (const ch of preConjuncts)
        out += map[ch] !== undefined ? map[ch] : ch;
    return out.replace(/[aeiou]/g, "");
}
export function matchesSmartSearch(b, query) {
    const q = String(query || "").toLowerCase().trim();
    if (!q)
        return true;
    const rec = b;
    const hay = [rec.name, rec.loanLabel, rec.mobile, rec.companyDept, rec.guarantor, rec.extraGuarantors, rec.note]
        .map((v) => String(v || "").toLowerCase())
        .join(" ");
    if (hay.includes(q))
        return true;
    const qSkel = q.replace(/f/g, "ph").replace(/w/g, "v").replace(/[aeiou\s]/g, "");
    const hSkel = marathiToRomanSkeleton(hay).replace(/\s+/g, "");
    return qSkel.length > 0 && hSkel.includes(qSkel);
}
export function showToast(msg, type = "info", durationMs = 2600) {
    let host = document.getElementById("vyajToastHost");
    if (!host) {
        host = document.createElement("div");
        host.id = "vyajToastHost";
        document.body.appendChild(host);
    }
    const el = document.createElement("div");
    el.className = `vyaj-toast ${type === "err" ? "err" : type === "ok" ? "ok" : ""}`;
    el.textContent = msg;
    host.appendChild(el);
    setTimeout(() => el.remove(), durationMs);
}
export function triggerCall(mobile) {
    const num = cleanMobile(mobile);
    if (num.length < 10) {
        showToast("या खात्याचा वैध १० अंकी मोबाईल नंबर सेव्ह नाही.", "err");
        return;
    }
    const a = document.createElement("a");
    a.href = `tel:${num}`;
    a.style.display = "none";
    document.body.appendChild(a);
    a.click();
    setTimeout(() => a.remove(), 250);
}
export function openWhatsApp(mobile, text) {
    const num = cleanMobile(mobile);
    const target = num.length === 10 ? `91${num}` : num;
    const url = target.length >= 10
        ? `https://wa.me/${target}?text=${encodeURIComponent(text)}`
        : `https://wa.me/?text=${encodeURIComponent(text)}`;
    window.open(url, "_blank", "noopener,noreferrer");
}
export function openModal(modalId, htmlContent, { maxWidth = "660px", onAfterRender, onClose } = {}) {
    const prevClose = onCloseCallbacks.get(modalId);
    if (typeof prevClose === "function") {
        onCloseCallbacks.delete(modalId);
        try {
            prevClose();
        }
        catch { }
    }
    let modal = document.getElementById(modalId);
    if (!modal) {
        modal = document.createElement("div");
        modal.id = modalId;
        modal.className = "modal-backdrop hidden";
        modal.innerHTML = `<div class="modal-card" style="max-width:${maxWidth};"></div>`;
        document.body.appendChild(modal);
        modal.addEventListener("click", (ev) => {
            if (ev.target === modal)
                closeModal(modalId);
        });
    }
    overlayStack.forEach((id) => {
        if (id !== modalId)
            document.getElementById(id)?.classList.add("hidden");
    });
    const card = modal.querySelector(".modal-card");
    if (card && htmlContent !== undefined) {
        card.style.maxWidth = maxWidth;
        card.innerHTML = htmlContent;
    }
    modal.classList.remove("hidden");
    document.body.style.overflow = "hidden";
    const alreadyOpen = overlayStack.includes(modalId);
    const idx = overlayStack.indexOf(modalId);
    if (idx !== -1)
        overlayStack.splice(idx, 1);
    overlayStack.push(modalId);
    if (typeof onClose === "function")
        onCloseCallbacks.set(modalId, onClose);
    else
        onCloseCallbacks.delete(modalId);
    if (!alreadyOpen) {
        try {
            history.pushState({ vyajModal: modalId, ts: Date.now() }, "");
        }
        catch { }
    }
    if (typeof onAfterRender === "function")
        onAfterRender(card, modal);
    return modal;
}
export function openConfirmDialog({ title = "खात्री करा", message = "", confirmText = "हो, पुढे जा", cancelText = "रद्द करा", danger = false } = {}) {
    return new Promise((resolve) => {
        let settled = false;
        const finish = (val) => {
            if (settled)
                return;
            settled = true;
            onCloseCallbacks.delete("vyajConfirmDialog");
            closeModal("vyajConfirmDialog");
            resolve(val);
        };
        openModal("vyajConfirmDialog", `
      <div class="modal-head">
        <h3>${esc(title)}</h3>
        <button type="button" class="sm" id="vcdCloseBtn">✕</button>
      </div>
      <div class="meta-box" style="margin-bottom:11px; white-space:pre-line; line-height:1.5; font-size:0.84rem;">${esc(message)}</div>
      <div class="row" style="gap:8px;">
        <button type="button" class="sm" style="flex:1;" id="vcdCancelBtn">${esc(cancelText)}</button>
        <button type="button" class="${danger ? "danger" : "success"} sm" style="flex:1.2;" id="vcdOkBtn">${esc(confirmText)}</button>
      </div>
    `, {
            maxWidth: "430px",
            onClose: () => finish(false),
            onAfterRender: (card) => {
                card?.querySelector("#vcdCloseBtn")?.addEventListener("click", () => finish(false));
                card?.querySelector("#vcdCancelBtn")?.addEventListener("click", () => finish(false));
                card?.querySelector("#vcdOkBtn")?.addEventListener("click", () => finish(true));
                setTimeout(() => card?.querySelector("#vcdOkBtn")?.focus(), 40);
            }
        });
    });
}
export function openPromptDialog({ title = "माहिती टाका", message = "", label = "", defaultValue = "", placeholder = "", inputType = "text", inputMode = "", min = "", step = "", presets = [], confirmText = "सेव्ह करा", cancelText = "रद्द करा", required = true, checkboxLabel = "", checkboxDefault = false, selectLabel = "", selectOptions = [] } = {}) {
    return new Promise((resolve) => {
        let settled = false;
        const finish = (val) => {
            if (settled)
                return;
            settled = true;
            closeModal("vyajPromptDialog");
            resolve(val);
        };
        const presetHtml = Array.isArray(presets) && presets.length
            ? `<div class="row" style="gap:5px; margin-top:6px;">${presets.map((p) => `<button type="button" class="xs" data-vpd-preset="${esc(p.value)}">${esc(p.label)}</button>`).join("")}</div>`
            : "";
        const selectHtml = Array.isArray(selectOptions) && selectOptions.length
            ? `
        <div class="field" style="margin-top:8px;">
          <label>${esc(selectLabel || "पर्याय")}</label>
          <select id="vpdSel">${selectOptions.map((o) => `<option value="${esc(o.value)}" ${o.selected ? "selected" : ""}>${esc(o.label)}</option>`).join("")}</select>
        </div>
      `
            : "";
        const checkHtml = checkboxLabel
            ? `
        <label class="row" style="gap:8px; margin-top:9px; font-size:0.78rem; cursor:pointer;">
          <input type="checkbox" id="vpdChk" ${checkboxDefault ? "checked" : ""} />
          <span>${esc(checkboxLabel)}</span>
        </label>
      `
            : "";
        openModal("vyajPromptDialog", `
      <div class="modal-head">
        <h3>${esc(title)}</h3>
        <button type="button" class="sm" id="vpdCloseBtn">✕</button>
      </div>
      ${message ? `<div class="muted" style="margin-bottom:8px; white-space:pre-line; font-size:0.78rem;">${esc(message)}</div>` : ""}
      <div class="meta-box" style="margin-bottom:10px;">
        <div class="field">
          ${label ? `<label>${esc(label)}</label>` : ""}
          <input
            type="${esc(inputType)}"
            ${inputMode ? `inputmode="${esc(inputMode)}"` : ""}
            ${min !== "" ? `min="${esc(min)}"` : ""}
            ${step !== "" ? `step="${esc(step)}"` : ""}
            id="vpdInp"
            value="${esc(defaultValue)}"
            placeholder="${esc(placeholder)}"
          />
        </div>
        ${presetHtml}
        ${selectHtml}
        ${checkHtml}
      </div>
      <div class="row" style="gap:8px;">
        <button type="button" class="sm" style="flex:1;" id="vpdCancelBtn">${esc(cancelText)}</button>
        <button type="button" class="success sm" style="flex:1.2;" id="vpdOkBtn">${esc(confirmText)}</button>
      </div>
    `, {
            maxWidth: "440px",
            onClose: () => finish(null),
            onAfterRender: (card) => {
                const inp = card?.querySelector("#vpdInp");
                const submit = () => {
                    const val = String(inp?.value ?? "");
                    if (required && !val.trim()) {
                        showToast("कृपया वैध माहिती भरा.", "err");
                        inp?.focus();
                        return;
                    }
                    const extra = {};
                    if (selectOptions.length)
                        extra.selected = card?.querySelector("#vpdSel")?.value || "";
                    if (checkboxLabel)
                        extra.checked = Boolean(card?.querySelector("#vpdChk")?.checked);
                    onCloseCallbacks.delete("vyajPromptDialog");
                    finish({ value: val, ...extra });
                };
                card?.querySelector("#vpdCloseBtn")?.addEventListener("click", () => finish(null));
                card?.querySelector("#vpdCancelBtn")?.addEventListener("click", () => finish(null));
                card?.querySelector("#vpdOkBtn")?.addEventListener("click", submit);
                card?.querySelectorAll("[data-vpd-preset]").forEach((btn) => {
                    btn.addEventListener("click", () => {
                        if (inp) {
                            inp.value = btn.getAttribute("data-vpd-preset") || "";
                            inp.focus();
                        }
                    });
                });
                inp?.addEventListener("keydown", (ev) => {
                    if (ev.key === "Enter") {
                        ev.preventDefault();
                        submit();
                    }
                });
                setTimeout(() => { inp?.focus(); try {
                    inp?.select();
                }
                catch { } }, 40);
            }
        });
    });
}
export function closeModal(modalId) {
    const el = document.getElementById(modalId);
    if (el)
        el.classList.add("hidden");
    const idx = overlayStack.indexOf(modalId);
    if (idx !== -1)
        overlayStack.splice(idx, 1);
    const cb = onCloseCallbacks.get(modalId);
    if (typeof cb === "function") {
        onCloseCallbacks.delete(modalId);
        try {
            cb();
        }
        catch { }
    }
    const topId = overlayStack[overlayStack.length - 1];
    if (topId) {
        document.getElementById(topId)?.classList.remove("hidden");
    }
    else {
        document.body.style.overflow = "";
    }
}
export function closeAllModals() {
    const toClose = [...overlayStack];
    overlayStack.length = 0;
    toClose.forEach((id) => {
        document.getElementById(id)?.classList.add("hidden");
        const cb = onCloseCallbacks.get(id);
        if (typeof cb === "function") {
            onCloseCallbacks.delete(id);
            try {
                cb();
            }
            catch { }
        }
    });
    for (const [id, cb] of Array.from(onCloseCallbacks.entries())) {
        onCloseCallbacks.delete(id);
        try {
            cb();
        }
        catch { }
    }
    document.querySelectorAll(".modal-backdrop").forEach((m) => m.classList.add("hidden"));
    document.body.style.overflow = "";
}
if (typeof window !== "undefined") {
    window.addEventListener("popstate", () => {
        if (overlayStack.length > 0) {
            const topId = overlayStack[overlayStack.length - 1];
            closeModal(topId);
        }
    });
}
export function printPureWhiteA4(htmlContent) {
    let printArea = document.getElementById("printArea");
    if (!printArea) {
        printArea = document.createElement("div");
        printArea.id = "printArea";
        document.body.appendChild(printArea);
    }
    printArea.innerHTML = htmlContent;
    const wasLight = document.body.classList.contains("light-mode");
    document.documentElement.style.colorScheme = "light";
    if (!wasLight)
        document.body.classList.add("light-mode");
    let restored = false;
    const restoreTheme = () => {
        if (restored)
            return;
        restored = true;
        document.documentElement.style.colorScheme = "";
        if (!wasLight)
            document.body.classList.remove("light-mode");
    };
    window.addEventListener("afterprint", restoreTheme, { once: true });
    setTimeout(() => {
        window.print();
        setTimeout(restoreTheme, 1800);
    }, 60);
}
const RING_CIRC = 113.1;
export function buildRingSvg(pct, colorHex) {
    const clamped = Math.max(0, Math.min(100, Math.round(Number(pct || 0))));
    const offset = (RING_CIRC * (1 - clamped / 100)).toFixed(1);
    return `
    <div class="ring-box">
      <svg viewBox="0 0 44 44" class="ring-svg">
        <circle cx="22" cy="22" r="18" class="ring-track"></circle>
        <circle cx="22" cy="22" r="18" class="ring-fill"
          style="stroke:${colorHex}; stroke-dasharray:${RING_CIRC}; stroke-dashoffset:${offset};"></circle>
      </svg>
      <span class="ring-txt" style="color:${colorHex};">${clamped}%</span>
    </div>
  `;
}
