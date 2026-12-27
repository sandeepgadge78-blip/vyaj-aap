import { getState } from "../core/store.js";
import { esc, openModal, closeModal, showToast } from "../ui/dom-utils.js";
import { buildQrMatrix, buildSafeUpiUri } from "../ui/qr-offline.js";
const PREFS_KEY = "vyaj_biz_card_prefs_v1";
const LOGO_KEY_PREFIX = "hishob_biz_logo:";
const DEFAULT_PREFS = {
    theme: "royal",
    lang: "mr",
    showLicense: true,
    showHours: true,
    showEmail: true,
    showAddress: true,
    showQr: true,
    showBank: true,
    showUpiQr: true
};
const safeImgSrc = (s) => typeof s === "string" && /^data:image\/[a-zA-Z0-9.+-]+;base64,[A-Za-z0-9+/=]+$/.test(s) ? s : "";
export function getLocalBizLogo(uid) {
    if (!uid)
        return "";
    try {
        return safeImgSrc(localStorage.getItem(LOGO_KEY_PREFIX + uid) || "");
    }
    catch {
        return "";
    }
}
export function saveLocalBizLogo(uid, dataUrl) {
    if (!uid)
        return;
    try {
        const clean = safeImgSrc(dataUrl);
        if (clean)
            localStorage.setItem(LOGO_KEY_PREFIX + uid, clean);
        else
            localStorage.removeItem(LOGO_KEY_PREFIX + uid);
    }
    catch { }
}
function loadPrefs() {
    try {
        const raw = localStorage.getItem(PREFS_KEY);
        if (raw)
            return { ...DEFAULT_PREFS, ...JSON.parse(raw) };
    }
    catch { }
    return { ...DEFAULT_PREFS };
}
function savePrefs(p) {
    try {
        localStorage.setItem(PREFS_KEY, JSON.stringify(p));
    }
    catch { }
}
export function buildBizVCard(p, prefs) {
    const name = String(p.ownerName || p.bizName || "Vyaj Hishob Vahi").trim().slice(0, 48);
    const org = String(p.bizName || "").trim().slice(0, 48);
    const mob = String(p.mobile || p.selfWaNumber || "").trim().slice(0, 24);
    const mail = prefs.showEmail ? String(p.email || "").trim().slice(0, 48) : "";
    const addr = prefs.showAddress ? String(p.address || "").trim().slice(0, 64) : "";
    const lic = prefs.showLicense ? String(p.licenseNo || "").trim().slice(0, 32) : "";
    const make = (includeAddr, includeNote) => [
        "BEGIN:VCARD",
        "VERSION:3.0",
        `FN:${name}`,
        org ? `ORG:${org}` : "",
        mob ? `TEL;TYPE=CELL:${mob}` : "",
        mail ? `EMAIL:${mail}` : "",
        includeAddr && addr ? `ADR;TYPE=WORK:;;${addr};;;;` : "",
        includeNote && lic ? `NOTE:Lic ${lic}` : "",
        "END:VCARD"
    ].filter(Boolean).join("\n");
    const enc = new TextEncoder();
    const full = make(true, true);
    if (enc.encode(full).length <= 205)
        return full;
    const mid = make(false, true);
    if (enc.encode(mid).length <= 205)
        return mid;
    return make(false, false);
}
function loadImage(src) {
    if (!src)
        return Promise.resolve(null);
    return new Promise((resolve) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => resolve(null);
        img.src = src;
    });
}
function rrect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
}
function drawRupeeEmblem(ctx, cx, cy, radius, bg, fg) {
    ctx.save();
    ctx.fillStyle = bg;
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = fg;
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.arc(cx, cy, radius - 4, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillStyle = fg;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.font = `800 ${Math.round(radius * 1.08)}px 'Segoe UI', system-ui, sans-serif`;
    ctx.fillText("₹", cx, cy + 2);
    ctx.restore();
}
function drawLogoOrEmblem(ctx, logo, cx, cy, radius, bg, accent) {
    if (logo) {
        ctx.save();
        rrect(ctx, cx - radius, cy - radius, radius * 2, radius * 2, 16);
        ctx.clip();
        ctx.drawImage(logo, cx - radius, cy - radius, radius * 2, radius * 2);
        ctx.restore();
        ctx.save();
        rrect(ctx, cx - radius, cy - radius, radius * 2, radius * 2, 16);
        ctx.strokeStyle = accent;
        ctx.lineWidth = 2.5;
        ctx.stroke();
        ctx.restore();
    }
    else {
        drawRupeeEmblem(ctx, cx, cy, radius, bg, accent);
    }
}
function drawQrOnCanvas(ctx, payload, x, y, boxSize, fg, bg, borderColor) {
    ctx.save();
    rrect(ctx, x, y, boxSize, boxSize, 12);
    ctx.fillStyle = bg;
    ctx.fill();
    if (borderColor) {
        ctx.strokeStyle = borderColor;
        ctx.lineWidth = 2;
        ctx.stroke();
    }
    try {
        const { size, grid } = buildQrMatrix(payload);
        const quiet = 2;
        const cell = (boxSize - 16) / (size + quiet * 2);
        const ox = x + 8 + quiet * cell;
        const oy = y + 8 + quiet * cell;
        ctx.fillStyle = fg;
        for (let r = 0; r < size; r++) {
            for (let c = 0; c < size; c++) {
                if (grid[r][c]) {
                    ctx.fillRect(Math.floor(ox + c * cell), Math.floor(oy + r * cell), Math.ceil(cell), Math.ceil(cell));
                }
            }
        }
    }
    catch (err) {
        console.warn("Card QR warning:", err);
    }
    ctx.restore();
}
const PALETTES = {
    royal: {
        bg1: "#0a1628", bg2: "#112240", title: "#f8fafc", sub: "#f0ce6e", text: "#e2e8f0", muted: "#cbd5e1",
        accent: "#d4af37", pillBg: "rgba(212,175,55,0.16)", pillText: "#f7df94", qrFg: "#0a1628", qrBg: "#f8fafc"
    },
    titanium: {
        bg1: "#0f172a", bg2: "#1e293b", title: "#f8fafc", sub: "#93c5fd", text: "#e2e8f0", muted: "#94a3b8",
        accent: "#60a5fa", pillBg: "rgba(16,185,129,0.15)", pillText: "#34d399", qrFg: "#0f172a", qrBg: "#ffffff"
    },
    ivory: {
        bg1: "#faf6ef", bg2: "#f3ece0", title: "#1f2937", sub: "#6b1d2f", text: "#1f2937", muted: "#4b5563",
        accent: "#6b1d2f", pillBg: "rgba(107,29,47,0.09)", pillText: "#6b1d2f", qrFg: "#1f2937", qrBg: "#ffffff"
    },
    emerald: {
        bg1: "#052e2b", bg2: "#0b443e", title: "#ffffff", sub: "#a7f3d0", text: "#ecfdf5", muted: "#d1fae5",
        accent: "#e5c17b", pillBg: "rgba(229,193,123,0.16)", pillText: "#fde68a", qrFg: "#052e2b", qrBg: "#f8fafc"
    },
    split: {
        bg1: "#0f172a", bg2: "#1e3a5f", title: "#0f172a", sub: "#1d4ed8", text: "#0f172a", muted: "#334155",
        accent: "#1d4ed8", pillBg: "#e2e8f0", pillText: "#0f172a", qrFg: "#0f172a", qrBg: "#ffffff"
    }
};
function drawBackdrop(ctx, theme, W, H) {
    const pal = PALETTES[theme];
    if (theme === "split") {
        ctx.fillStyle = "#f8fafc";
        ctx.fillRect(0, 0, W, H);
        const g = ctx.createLinearGradient(0, 0, 365, H);
        g.addColorStop(0, pal.bg1);
        g.addColorStop(1, pal.bg2);
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, 365, H);
        ctx.fillStyle = "#d4af37";
        ctx.fillRect(365, 0, 6, H);
        return;
    }
    const g = ctx.createLinearGradient(0, 0, W, H);
    g.addColorStop(0, pal.bg1);
    g.addColorStop(1, pal.bg2);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);
    if (theme === "royal") {
        ctx.strokeStyle = "#d4af37";
        ctx.lineWidth = 3;
        rrect(ctx, 22, 22, W - 44, H - 44, 18);
        ctx.stroke();
        ctx.strokeStyle = "rgba(212,175,55,0.35)";
        ctx.lineWidth = 1.5;
        rrect(ctx, 32, 32, W - 64, H - 64, 14);
        ctx.stroke();
    }
    else if (theme === "titanium") {
        const bar = ctx.createLinearGradient(0, 0, 0, H);
        bar.addColorStop(0, "#38bdf8");
        bar.addColorStop(0.5, "#2563eb");
        bar.addColorStop(1, "#f59e0b");
        ctx.fillStyle = bar;
        ctx.fillRect(0, 0, 18, H);
        ctx.fillStyle = "rgba(56,189,248,0.06)";
        ctx.beginPath();
        ctx.arc(930, 90, 210, 0, Math.PI * 2);
        ctx.fill();
    }
    else if (theme === "ivory") {
        ctx.fillStyle = "#6b1d2f";
        ctx.fillRect(0, 0, W, 14);
        ctx.fillRect(0, H - 14, W, 14);
        ctx.strokeStyle = "rgba(107,29,47,0.25)";
        ctx.lineWidth = 2;
        rrect(ctx, 28, 30, W - 56, H - 60, 10);
        ctx.stroke();
    }
    else if (theme === "emerald") {
        ctx.strokeStyle = "#e5c17b";
        ctx.lineWidth = 2.5;
        rrect(ctx, 24, 24, W - 48, H - 48, 16);
        ctx.stroke();
    }
}
export async function renderBizCardToCanvas(canvas, p, uid, prefs, side, customAmt) {
    const ctx = canvas.getContext("2d");
    if (!ctx)
        return;
    const W = 1050, H = 600;
    canvas.width = W;
    canvas.height = H;
    ctx.clearRect(0, 0, W, H);
    const logoImg = await loadImage(getLocalBizLogo(uid));
    const pal = PALETTES[prefs.theme];
    const mr = prefs.lang === "mr";
    drawBackdrop(ctx, prefs.theme, W, H);
    const biz = String(p.bizName || (mr ? "व्याज हिशोब वही" : "Vyaj Hishob Vahi")).trim();
    const tagline = String(p.tagline || (mr ? "विश्वासार्ह आर्थिक व्यवहार व हिशोब सेवा" : "Trusted Finance & Ledger Services")).trim();
    const owner = String(p.ownerName || "").trim();
    const mob = String(p.mobile || p.selfWaNumber || "").trim();
    const mail = String(p.email || "").trim();
    const hours = String(p.officeHours || "").trim();
    const addr = String(p.address || "").trim();
    const lic = String(p.licenseNo || "").trim();
    if (side === "front") {
        const vcard = buildBizVCard(p, prefs);
        const rows = [];
        if (mob)
            rows.push([mr ? "मोबाईल" : "MOB", mob]);
        if (prefs.showHours && hours)
            rows.push([mr ? "वेळ" : "HOURS", hours]);
        if (prefs.showEmail && mail)
            rows.push([mr ? "ईमेल" : "MAIL", mail]);
        if (prefs.showAddress && addr)
            rows.push([mr ? "पत्ता" : "ADDR", addr]);
        if (prefs.theme === "split") {
            const leftW = 365;
            drawLogoOrEmblem(ctx, logoImg, leftW / 2, 114, 52, "rgba(212,175,55,0.16)", "#f0ce6e");
            ctx.textAlign = "center";
            ctx.fillStyle = "#f8fafc";
            ctx.font = "800 22px 'Segoe UI', system-ui, sans-serif";
            ctx.fillText(mr ? "अधिकृत कार्यालय" : "VERIFIED OFFICE", leftW / 2, 200);
            if (prefs.showLicense && lic) {
                ctx.fillStyle = "#93c5fd";
                ctx.font = "600 18px 'Segoe UI', system-ui, sans-serif";
                ctx.fillText(lic, leftW / 2, 232, leftW - 36);
            }
            if (prefs.showQr) {
                drawQrOnCanvas(ctx, vcard, (leftW - 196) / 2, 266, 196, pal.qrFg, pal.qrBg);
                ctx.fillStyle = "#cbd5e1";
                ctx.font = "600 16px 'Segoe UI', system-ui, sans-serif";
                ctx.fillText(mr ? "संपर्क सेव्ह करण्यासाठी स्कॅन करा" : "SCAN TO SAVE CONTACT", leftW / 2, 492);
            }
            const rx = leftW + 42;
            const maxW = W - rx - 36;
            ctx.textAlign = "left";
            ctx.fillStyle = pal.title;
            ctx.font = "800 35px 'Segoe UI', system-ui, sans-serif";
            ctx.fillText(biz, rx, 98, maxW);
            ctx.fillStyle = pal.sub;
            ctx.font = "600 22px 'Segoe UI', system-ui, sans-serif";
            ctx.fillText(tagline, rx, 136, maxW);
            if (owner) {
                ctx.fillStyle = pal.muted;
                ctx.font = "700 22px 'Segoe UI', system-ui, sans-serif";
                ctx.fillText(owner, rx, 182, maxW);
            }
            ctx.strokeStyle = "#cbd5e1";
            ctx.lineWidth = 2;
            ctx.beginPath();
            ctx.moveTo(rx, 212);
            ctx.lineTo(W - 42, 212);
            ctx.stroke();
            rows.forEach(([lbl, val], i) => {
                const y = 276 + i * 48;
                ctx.font = "700 18px 'Segoe UI', system-ui, sans-serif";
                ctx.fillStyle = pal.accent;
                ctx.fillText(lbl, rx, y);
                ctx.font = "500 22px 'Segoe UI', system-ui, sans-serif";
                ctx.fillStyle = pal.text;
                ctx.fillText(val, rx + 96, y, maxW - 96);
            });
            rrect(ctx, rx, 496, 596, 50, 10);
            ctx.fillStyle = pal.pillBg;
            ctx.fill();
            ctx.fillStyle = pal.pillText;
            ctx.font = "700 18px 'Segoe UI', system-ui, sans-serif";
            ctx.fillText(mr ? "डिजिटल बिझनेस व्हिजिटिंग कार्ड" : "Digital Business Visiting Card", rx + 18, 528);
            return;
        }
        const lx = 60;
        const headMaxW = prefs.showQr ? 650 : 810;
        drawLogoOrEmblem(ctx, logoImg, 102, 104, 42, prefs.theme === "ivory" ? "rgba(107,29,47,0.1)" : "rgba(212,175,55,0.14)", prefs.theme === "ivory" ? "#6b1d2f" : pal.accent);
        ctx.textAlign = "left";
        ctx.fillStyle = pal.title;
        ctx.font = prefs.theme === "ivory" ? "800 37px Georgia, serif" : "800 37px 'Segoe UI', system-ui, sans-serif";
        ctx.fillText(biz, 164, 98, headMaxW);
        ctx.fillStyle = pal.sub;
        ctx.font = "600 22px 'Segoe UI', system-ui, sans-serif";
        ctx.fillText(tagline, 164, 134, headMaxW);
        if (prefs.theme === "ivory" || prefs.theme === "titanium") {
            ctx.strokeStyle = prefs.theme === "ivory" ? "#c5a059" : "rgba(148,163,184,0.22)";
            ctx.lineWidth = 1.8;
            ctx.beginPath();
            ctx.moveTo(lx, 168);
            ctx.lineTo(prefs.showQr ? 770 : W - 60, 168);
            ctx.stroke();
        }
        if (owner) {
            ctx.fillStyle = pal.muted;
            ctx.font = "600 23px 'Segoe UI', system-ui, sans-serif";
            ctx.fillText(owner, lx, 210, prefs.showQr ? 710 : 900);
        }
        let nextY = 290;
        if (prefs.showLicense && lic) {
            const licTxt = `${mr ? "परवाना / नोंदणी" : "Reg / License"}: ${lic}`;
            rrect(ctx, lx, 232, Math.min(680, Math.max(340, licTxt.length * 12 + 44)), 42, 21);
            ctx.fillStyle = pal.pillBg;
            ctx.fill();
            ctx.strokeStyle = pal.accent;
            ctx.lineWidth = 1.2;
            ctx.stroke();
            ctx.fillStyle = pal.pillText;
            ctx.font = "700 20px 'Segoe UI', system-ui, sans-serif";
            ctx.fillText(licTxt, lx + 20, 260, 640);
            nextY = 326;
        }
        const rowMaxW = prefs.showQr ? 710 : 920;
        rows.forEach(([lbl, val], i) => {
            const y = nextY + i * 48;
            ctx.font = "700 18px 'Segoe UI', system-ui, sans-serif";
            ctx.fillStyle = pal.accent;
            ctx.fillText(lbl, lx, y);
            ctx.font = "500 22px 'Segoe UI', system-ui, sans-serif";
            ctx.fillStyle = pal.text;
            ctx.fillText(val, lx + 94, y, rowMaxW - 94);
        });
        if (prefs.showQr) {
            drawQrOnCanvas(ctx, vcard, 804, 308, 186, pal.qrFg, pal.qrBg, prefs.theme === "ivory" ? "#c5a059" : undefined);
            ctx.textAlign = "center";
            ctx.fillStyle = pal.sub;
            ctx.font = "700 16px 'Segoe UI', system-ui, sans-serif";
            ctx.fillText(mr ? "संपर्क सेव्ह QR" : "SCAN vCARD QR", 897, 522);
        }
        return;
    }
    const upiId = String(p.upiId || "").trim();
    const upiUri = prefs.showUpiQr && upiId
        ? buildSafeUpiUri({ upiId, payeeName: biz, amount: customAmt > 0 ? customAmt : 0, note: "Vyaj Payment" })
        : "";
    const isSplit = prefs.theme === "split";
    const bx = isSplit ? 408 : 60;
    const maxBW = isSplit ? W - bx - 40 : (upiUri ? 690 : 920);
    const amtFmt = customAmt > 0 ? `₹${customAmt.toLocaleString("en-IN")}` : "";
    if (isSplit) {
        ctx.textAlign = "center";
        ctx.fillStyle = "#f0ce6e";
        ctx.font = "800 24px 'Segoe UI', system-ui, sans-serif";
        ctx.fillText(mr ? "UPI पेमेंट कार्ड" : "UPI PAYMENT CARD", 182, 88);
        ctx.fillStyle = "#cbd5e1";
        ctx.font = "600 18px 'Segoe UI', system-ui, sans-serif";
        ctx.fillText(biz, 182, 122, 320);
        if (upiUri) {
            drawQrOnCanvas(ctx, upiUri, 84, 162, 198, pal.qrFg, pal.qrBg);
            ctx.fillStyle = "#f8fafc";
            ctx.font = "700 18px 'Segoe UI', system-ui, sans-serif";
            ctx.fillText(amtFmt ? `${mr ? "देय रक्कम" : "Pay"}: ${amtFmt}` : (mr ? "UPI पेमेंटसाठी स्कॅन करा" : "SCAN TO PAY (UPI)"), 182, 396);
            ctx.fillStyle = "#93c5fd";
            ctx.font = "600 17px 'Segoe UI', system-ui, sans-serif";
            ctx.fillText(upiId, 182, 428, 320);
        }
        else {
            drawRupeeEmblem(ctx, 182, 276, 54, "rgba(212,175,55,0.16)", "#f0ce6e");
            ctx.fillStyle = "#93c5fd";
            ctx.font = "600 17px 'Segoe UI', system-ui, sans-serif";
            ctx.fillText(mr ? "प्रोफाईलमध्ये UPI ID भरा" : "Add UPI ID in Profile", 182, 366);
        }
    }
    else {
        ctx.textAlign = "left";
        ctx.fillStyle = pal.sub;
        ctx.font = "700 19px 'Segoe UI', system-ui, sans-serif";
        ctx.fillText(mr ? "बँक व UPI पेमेंट कार्ड (मागील बाजू)" : "BANK & UPI PAYMENT CARD (BACK)", bx, 82);
        ctx.fillStyle = pal.title;
        ctx.font = "800 32px 'Segoe UI', system-ui, sans-serif";
        ctx.fillText(biz, bx, 124, maxBW);
        ctx.strokeStyle = pal.accent;
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.moveTo(bx, 148);
        ctx.lineTo(upiUri ? 760 : W - 60, 148);
        ctx.stroke();
        if (upiUri) {
            drawQrOnCanvas(ctx, upiUri, 798, 178, 200, pal.qrFg, pal.qrBg, prefs.theme === "ivory" ? "#c5a059" : undefined);
            ctx.textAlign = "center";
            ctx.fillStyle = pal.sub;
            ctx.font = "800 18px 'Segoe UI', system-ui, sans-serif";
            ctx.fillText(amtFmt ? `${mr ? "देय" : "PAY"}: ${amtFmt}` : (mr ? "UPI पेमेंट QR" : "UPI PAYMENT QR"), 898, 410);
            ctx.fillStyle = pal.muted;
            ctx.font = "600 16px 'Segoe UI', system-ui, sans-serif";
            ctx.fillText(upiId, 898, 440, 210);
        }
    }
    let cy = isSplit ? 96 : 198;
    ctx.textAlign = "left";
    if (amtFmt) {
        rrect(ctx, bx, cy - 26, 360, 44, 22);
        ctx.fillStyle = pal.pillBg;
        ctx.fill();
        ctx.strokeStyle = pal.accent;
        ctx.lineWidth = 1.4;
        ctx.stroke();
        ctx.fillStyle = pal.pillText;
        ctx.font = "800 22px 'Segoe UI', system-ui, sans-serif";
        ctx.fillText(`${mr ? "देय रक्कम" : "Amount Due"}: ${amtFmt}`, bx + 20, cy + 4);
        cy += 52;
    }
    if (prefs.showBank) {
        const bankRows = [];
        if (p.bankName)
            bankRows.push([mr ? "बँक" : "Bank", String(p.bankName)]);
        if (p.bankAccount)
            bankRows.push([mr ? "खाते क्र." : "A/C No.", String(p.bankAccount)]);
        if (p.bankIfsc)
            bankRows.push(["IFSC", String(p.bankIfsc)]);
        if (upiId)
            bankRows.push(["UPI ID", upiId]);
        if (mob)
            bankRows.push([mr ? "संपर्क" : "Contact", mob]);
        if (bankRows.length) {
            ctx.fillStyle = pal.accent;
            ctx.font = "800 20px 'Segoe UI', system-ui, sans-serif";
            ctx.fillText(mr ? "पेमेंट व बँक तपशील" : "PAYMENT & BANK DETAILS", bx, cy);
            cy += 40;
            for (const [k, v] of bankRows) {
                ctx.fillStyle = pal.muted;
                ctx.font = "700 18px 'Segoe UI', system-ui, sans-serif";
                ctx.fillText(k, bx, cy);
                ctx.fillStyle = pal.text;
                ctx.font = "600 21px 'Segoe UI', system-ui, sans-serif";
                ctx.fillText(v, bx + 126, cy, maxBW - 126);
                cy += 42;
            }
        }
        else {
            ctx.fillStyle = pal.muted;
            ctx.font = "600 22px 'Segoe UI', system-ui, sans-serif";
            ctx.fillText(mr ? "प्रोफाईलमध्ये बँक खाते किंवा UPI ID जोडा." : "Add Bank A/C or UPI ID in Profile.", bx, 260, maxBW);
        }
    }
}
function canvasToBlob(canvas) {
    return new Promise((resolve) => canvas.toBlob((b) => resolve(b), "image/png", 1));
}
function downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
}
export function openBizCardStudioModal(overrideProfile) {
    const st = getState();
    const uid = st.user?.uid || "";
    const p = overrideProfile || st.profile || {};
    if (!p.bizName && !p.ownerName && !p.mobile && !p.upiId) {
        showToast("आधी बिझनेस प्रोफाईलमध्ये तुमचे नाव, फर्म किंवा मोबाईल सेव्ह करा.", "err");
        return;
    }
    const prefs = loadPrefs();
    let side = "front";
    let customAmt = 0;
    const themes = [
        ["royal", "1. रॉयल गोल्ड"],
        ["titanium", "2. टायटॅनियम"],
        ["ivory", "3. आयव्हरी"],
        ["emerald", "4. एमराल्ड"],
        ["split", "5. स्प्लिट"]
    ];
    const toggleDefs = [
        ["showLicense", "परवाना"],
        ["showHours", "वेळ"],
        ["showEmail", "ईमेल"],
        ["showAddress", "पत्ता"],
        ["showQr", "vCard QR"],
        ["showBank", "बँक खाते"],
        ["showUpiQr", "UPI QR"]
    ];
    openModal("bizCardStudioModal", `
    <div class="modal-head">
      <h3>🪪 डिजिटल बिझनेस कार्ड स्टुडिओ</h3>
      <button type="button" class="sm" id="bcsCloseBtn">✕ बंद</button>
    </div>
    <div id="bcsThemeBar" style="display:flex; flex-wrap:wrap; gap:5px; margin-bottom:8px;"></div>
    <div style="display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:6px; margin-bottom:8px;">
      <div style="display:flex; gap:4px;">
        <button type="button" class="sm" data-bcs-side="front">🪪 समोर (Front)</button>
        <button type="button" class="sm" data-bcs-side="back">🏦 मागे (UPI कार्ड)</button>
      </div>
      <div style="display:flex; gap:4px;">
        <button type="button" class="sm" data-bcs-lang="mr">मराठी</button>
        <button type="button" class="sm" data-bcs-lang="en">English</button>
      </div>
    </div>
    <div id="bcsAmtRow" class="field hidden" style="margin-bottom:8px;">
      <label for="bcsAmtInp">₹ ठराविक रक्कम टाका (ऐच्छिक — UPI QR साठी)</label>
      <input type="number" id="bcsAmtInp" min="0" step="1" placeholder="रिकामे ठेवल्यास Open Amount UPI QR" />
    </div>
    <div style="background:rgba(2,6,23,.55); border:1px solid var(--border); border-radius:12px; padding:8px; margin-bottom:8px;">
      <canvas id="bcsCanvas" style="width:100%; height:auto; border-radius:9px; display:block;"></canvas>
    </div>
    <div id="bcsToggles" style="display:flex; flex-wrap:wrap; gap:5px; margin-bottom:10px;"></div>
    <div class="grid-2" style="gap:6px; margin-bottom:6px;">
      <button type="button" id="bcsShareOneBtn" class="primary sm" style="font-weight:800;">📲 WhatsApp कार्ड शेअर</button>
      <button type="button" id="bcsShareBothBtn" class="success sm" style="font-weight:700;">🪪 Front + Back शेअर</button>
    </div>
    <div style="display:grid; grid-template-columns:1fr 1fr 1fr; gap:6px;">
      <button type="button" id="bcsDownloadBtn" class="sm">⬇️ HD PNG</button>
      <button type="button" id="bcsVcfBtn" class="sm">👤 .vcf</button>
      <button type="button" id="bcsPlainWaBtn" class="sm">💬 टेक्स्ट</button>
    </div>
  `, {
        maxWidth: "540px",
        onAfterRender: (card) => {
            if (!card)
                return;
            const canvas = card.querySelector("#bcsCanvas");
            const themeBar = card.querySelector("#bcsThemeBar");
            const togglesEl = card.querySelector("#bcsToggles");
            const amtRow = card.querySelector("#bcsAmtRow");
            const amtInp = card.querySelector("#bcsAmtInp");
            const syncAndDraw = async () => {
                savePrefs(prefs);
                amtRow.classList.toggle("hidden", side !== "back");
                themeBar.innerHTML = themes.map(([id, lbl]) => `<button type="button" class="sm" data-bcs-theme="${id}" style="padding:4px 8px; border-radius:99px; font-size:0.74rem; ${prefs.theme === id ? "background:#2563eb; color:#fff; border-color:#60a5fa;" : ""}">${esc(lbl)}</button>`).join("");
                themeBar.querySelectorAll("[data-bcs-theme]").forEach((b) => b.addEventListener("click", () => {
                    prefs.theme = b.getAttribute("data-bcs-theme") || "royal";
                    void syncAndDraw();
                }));
                card.querySelectorAll("[data-bcs-side]").forEach((b) => {
                    const on = b.getAttribute("data-bcs-side") === side;
                    b.style.cssText = on ? "background:#d97706; color:#fff; border-color:#fbbf24; font-weight:700;" : "";
                });
                card.querySelectorAll("[data-bcs-lang]").forEach((b) => {
                    const on = b.getAttribute("data-bcs-lang") === prefs.lang;
                    b.style.cssText = on ? "background:#2563eb; color:#fff; border-color:#60a5fa; font-weight:700;" : "";
                });
                togglesEl.innerHTML = toggleDefs.map(([k, lbl]) => {
                    const on = Boolean(prefs[k]);
                    return `<button type="button" class="sm" data-bcs-tog="${k}" style="padding:3px 7px; font-size:0.72rem; border-radius:8px; ${on ? "background:rgba(16,185,129,.18); border-color:rgba(16,185,129,.5); color:#34d399;" : "opacity:.68;"}">${on ? "✓" : "○"} ${esc(lbl)}</button>`;
                }).join("");
                togglesEl.querySelectorAll("[data-bcs-tog]").forEach((b) => b.addEventListener("click", () => {
                    const k = b.getAttribute("data-bcs-tog");
                    prefs[k] = !prefs[k];
                    void syncAndDraw();
                }));
                await renderBizCardToCanvas(canvas, p, uid, prefs, side, customAmt);
            };
            const makeFile = async (targetSide) => {
                const tmp = document.createElement("canvas");
                await renderBizCardToCanvas(tmp, p, uid, prefs, targetSide, customAmt);
                const blob = await canvasToBlob(tmp);
                if (!blob)
                    return null;
                const base = String(p.bizName || p.ownerName || "vyaj-card").replace(/[^a-zA-Z0-9]+/g, "-").toLowerCase();
                return new File([blob], `${base}-${targetSide}.png`, { type: "image/png" });
            };
            const shareSides = async (sides) => {
                const files = [];
                for (const s of sides) {
                    const f = await makeFile(s);
                    if (f)
                        files.push(f);
                }
                if (!files.length) {
                    showToast("कार्ड तयार करता आले नाही.", "err");
                    return;
                }
                const caption = `${p.bizName || "व्याज हिशोब वही"}${p.mobile ? ` • ${p.mobile}` : ""}${customAmt > 0 && sides.includes("back") ? ` • देय: ₹${customAmt.toLocaleString("en-IN")}` : ""}`;
                try {
                    if (navigator.share && (!navigator.canShare || navigator.canShare({ files }))) {
                        await navigator.share({ files, title: caption, text: caption });
                        showToast("✅ HD बिझनेस कार्ड शेअर केले!", "ok");
                        return;
                    }
                }
                catch (err) {
                    if (err?.name === "AbortError")
                        return;
                }
                files.forEach((f) => downloadBlob(f, f.name));
                showToast("⬇️ HD कार्ड डाउनलोड झाले — WhatsApp वर फोटो म्हणून पाठवा!", "ok");
            };
            card.querySelector("#bcsCloseBtn")?.addEventListener("click", () => closeModal("bizCardStudioModal"));
            card.querySelectorAll("[data-bcs-side]").forEach((b) => b.addEventListener("click", () => {
                side = b.getAttribute("data-bcs-side") || "front";
                void syncAndDraw();
            }));
            card.querySelectorAll("[data-bcs-lang]").forEach((b) => b.addEventListener("click", () => {
                prefs.lang = b.getAttribute("data-bcs-lang") || "mr";
                void syncAndDraw();
            }));
            amtInp?.addEventListener("input", () => {
                const v = Number(amtInp.value || 0);
                customAmt = Number.isFinite(v) && v > 0 ? Math.round(v) : 0;
                void renderBizCardToCanvas(canvas, p, uid, prefs, side, customAmt);
            });
            card.querySelector("#bcsShareOneBtn")?.addEventListener("click", () => { void shareSides([side]); });
            card.querySelector("#bcsShareBothBtn")?.addEventListener("click", () => { void shareSides(["front", "back"]); });
            card.querySelector("#bcsDownloadBtn")?.addEventListener("click", async () => {
                const f = await makeFile(side);
                if (f) {
                    downloadBlob(f, f.name);
                    showToast(`⬇️ ${f.name} डाउनलोड झाले!`, "ok");
                }
            });
            card.querySelector("#bcsVcfBtn")?.addEventListener("click", async () => {
                const vcf = buildBizVCard(p, prefs);
                const blob = new Blob([vcf], { type: "text/vcard;charset=utf-8" });
                const fname = `${String(p.ownerName || p.bizName || "contact").replace(/[^a-zA-Z0-9]+/g, "-").toLowerCase()}.vcf`;
                const file = new File([blob], fname, { type: "text/vcard" });
                try {
                    if (navigator.share && (!navigator.canShare || navigator.canShare({ files: [file] }))) {
                        await navigator.share({ files: [file], title: fname });
                        return;
                    }
                }
                catch (err) {
                    if (err?.name === "AbortError")
                        return;
                }
                downloadBlob(blob, fname);
                showToast("👤 .vcf कॉन्टॅक्ट फाईल डाउनलोड झाली!", "ok");
            });
            card.querySelector("#bcsPlainWaBtn")?.addEventListener("click", () => {
                const lines = [
                    `*${p.bizName || "व्याज हिशोब वही"}*`,
                    p.tagline ? `_${p.tagline}_` : "",
                    p.ownerName ? `👤 ${p.ownerName}` : "",
                    p.licenseNo ? `🪪 परवाना: ${p.licenseNo}` : "",
                    p.mobile ? `📞 मोबाईल: ${p.mobile}` : "",
                    p.upiId ? `💳 UPI: ${p.upiId}` : "",
                    p.address ? `📍 पत्ता: ${p.address}` : ""
                ].filter(Boolean);
                window.open(`https://wa.me/?text=${encodeURIComponent(lines.join("\n"))}`, "_blank", "noopener,noreferrer");
            });
            void syncAndDraw();
        }
    });
}
