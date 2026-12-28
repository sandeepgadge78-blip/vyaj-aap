// =========================================================================
// vyaj-aap — Lender License Stamp / Seal Manager & Vector Stamp Studio (r97)
//   - Upload real rubber stamp photo -> Auto white-background removal (transparent PNG)
//   - 1-Click Auto Round & Rectangular Maharashtra Money-Lender SVG Rubber Stamp
//   - Persistent per-UID storage (works across all 13 Loan Papers & 11 Legal Notices)
// =========================================================================

export type StampMode = "image" | "auto-round" | "auto-rect";
export type StampInk = "blue" | "purple" | "black";
export type StampSize = "sm" | "md" | "lg";

export interface SavedLenderStamp {
  mode: StampMode;
  dataUrl?: string;
  ink?: StampInk;
  size?: StampSize;
  enabled?: boolean;
  updatedAt?: number;
}

const STAMP_KEY_PREFIX = "vyaj_lender_stamp:";
const VALID_IMG_RE = /^data:image\/(?:png|jpeg|webp);base64,[a-zA-Z0-9+/=]+$/;

const INK_COLORS: Readonly<Record<StampInk, string>> = {
  blue: "#1d4ed8",
  purple: "#5b21b6",
  black: "#111827"
};

function escXml(s: string): string {
  return String(s || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function getSavedLenderStamp(uid: string): SavedLenderStamp | null {
  if (!uid) return null;
  try {
    const raw = localStorage.getItem(STAMP_KEY_PREFIX + uid);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as SavedLenderStamp;
    if (!parsed || typeof parsed !== "object") return null;
    if (parsed.mode !== "image" && parsed.mode !== "auto-round" && parsed.mode !== "auto-rect") return null;
    if (parsed.mode === "image" && (!parsed.dataUrl || !VALID_IMG_RE.test(parsed.dataUrl))) return null;
    return {
      mode: parsed.mode,
      dataUrl: parsed.mode === "image" ? parsed.dataUrl : undefined,
      ink: parsed.ink === "purple" || parsed.ink === "black" ? parsed.ink : "blue",
      size: parsed.size === "sm" || parsed.size === "lg" ? parsed.size : "md",
      enabled: parsed.enabled !== false,
      updatedAt: Number(parsed.updatedAt) || 0
    };
  } catch {
    return null;
  }
}

export function saveLenderStamp(uid: string, stamp: SavedLenderStamp): boolean {
  if (!uid) return false;
  if (stamp.mode === "image" && (!stamp.dataUrl || !VALID_IMG_RE.test(stamp.dataUrl))) return false;
  const clean: SavedLenderStamp = {
    mode: stamp.mode,
    dataUrl: stamp.mode === "image" ? stamp.dataUrl : undefined,
    ink: stamp.ink === "purple" || stamp.ink === "black" ? stamp.ink : "blue",
    size: stamp.size === "sm" || stamp.size === "lg" ? stamp.size : "md",
    enabled: stamp.enabled !== false,
    updatedAt: Date.now()
  };
  try {
    localStorage.setItem(STAMP_KEY_PREFIX + uid, JSON.stringify(clean));
    return true;
  } catch {
    return false;
  }
}

export function clearLenderStamp(uid: string): void {
  if (!uid) return;
  try {
    localStorage.removeItem(STAMP_KEY_PREFIX + uid);
  } catch { /* ignore */ }
}

export async function processStampImageFile(file: File, maxDim = 360): Promise<string> {
  if (!/^image\/(png|jpeg|webp)$/.test(file.type) || file.size > 10_000_000) {
    throw new Error("कृपया PNG, JPG किंवा WebP फोटो निवडा.");
  }
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("शिक्का इमेज वाचता आली नाही."));
      el.src = url;
    });

    const scale = Math.min(1, maxDim / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
    const w = Math.max(1, Math.round((img.naturalWidth || 1) * scale));
    const h = Math.max(1, Math.round((img.naturalHeight || 1) * scale));

    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas unavailable");
    ctx.drawImage(img, 0, 0, w, h);

    const imgData = ctx.getImageData(0, 0, w, h);
    const d = imgData.data;
    for (let i = 0; i < d.length; i += 4) {
      const r = d[i], g = d[i + 1], b = d[i + 2], a = d[i + 3];
      if (a === 0) continue;
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      const sat = Math.max(r, g, b) - Math.min(r, g, b);
      if (lum > 218 && sat < 28) {
        d[i + 3] = 0;
      } else if (lum > 185 && sat < 36) {
        const factor = (218 - lum) / 33;
        d[i + 3] = Math.max(0, Math.min(255, Math.round(a * factor)));
      }
    }
    ctx.putImageData(imgData, 0, 0);

    const out = canvas.toDataURL("image/png");
    if (!VALID_IMG_RE.test(out) || out.length > 260_000) {
      throw new Error("शिक्का फाईल खूप मोठी आहे. कृपया क्रॉप केलेला छोटा फोटो निवडा.");
    }
    return out;
  } finally {
    URL.revokeObjectURL(url);
  }
}

let _svgSeq = 0;

const STAMP_SIZE_PX = {
  sm: { round: 64, rectW: 116, rectH: 42, imgW: 96, imgH: 40 },
  md: { round: 88, rectW: 154, rectH: 56, imgW: 136, imgH: 56 },
  lg: { round: 114, rectW: 196, rectH: 70, imgW: 180, imgH: 76 }
} as const;

const SIGN_SIZE_PX = {
  sm: { w: 96, h: 30 },
  md: { w: 138, h: 44 },
  lg: { w: 186, h: 60 }
} as const;

export function renderAutoLenderStampSvg(opts: {
  bizName: string;
  licenceNo: string;
  area: string;
  shape: "auto-round" | "auto-rect";
  ink?: StampInk;
  size?: StampSize;
}): string {
  const color = INK_COLORS[opts.ink || "blue"] || INK_COLORS.blue;
  const sz: StampSize = opts.size === "sm" || opts.size === "lg" ? opts.size : "md";
  const dim = STAMP_SIZE_PX[sz];
  const rawBiz = (opts.bizName || "परवानाधारक सावकार").trim();
  const rawLic = (opts.licenceNo || "परवाना क्र.").trim();
  const rawArea = (opts.area || "महाराष्ट्र").trim();
  const biz = escXml(rawBiz.slice(0, 32));
  const lic = escXml(rawLic.slice(0, 28));
  const area = escXml(rawArea.slice(0, 20));

  if (opts.shape === "auto-rect") {
    const bizFs = rawBiz.length > 24 ? 11 : 13;
    const licFs = (rawLic.length + rawArea.length) > 28 ? 8.6 : 9.8;
    return `<svg class="lpStampSvg lpStampSvgRect" viewBox="0 0 220 78" width="${dim.rectW}" height="${dim.rectH}" style="width:${dim.rectW}px;height:${dim.rectH}px" role="img" aria-label="सावकारी परवाना शिक्का">` +
      `<rect x="2" y="2" width="216" height="74" rx="5" fill="none" stroke="${color}" stroke-width="2.6"/>` +
      `<rect x="6" y="6" width="208" height="66" rx="3" fill="none" stroke="${color}" stroke-width="1"/>` +
      `<text x="110" y="21" text-anchor="middle" fill="${color}" font-size="9.2" font-weight="800" font-family="serif">परवानाधारक सावकार • LICENSED MONEY-LENDER</text>` +
      `<text x="110" y="39" text-anchor="middle" fill="${color}" font-size="${bizFs}" font-weight="900" font-family="serif">${biz}</text>` +
      `<line x1="16" y1="46" x2="204" y2="46" stroke="${color}" stroke-width="0.9" stroke-dasharray="3,2"/>` +
      `<text x="110" y="61" text-anchor="middle" fill="${color}" font-size="${licFs}" font-weight="800" font-family="serif">परवाना क्र.: ${lic}${area ? ` • ${area}` : ""}</text>` +
      `</svg>`;
  }

  const uid = (++_svgSeq).toString(36);
  const topId = `lpArcTop_${uid}`;
  const botId = `lpArcBot_${uid}`;
  const topFs = rawBiz.length > 22 ? 8.6 : rawBiz.length > 16 ? 9.6 : 10.6;
  const licFs = rawLic.length > 18 ? 7.2 : rawLic.length > 12 ? 8.2 : 9.2;

  return `<svg class="lpStampSvg lpStampSvgRound" viewBox="0 0 160 160" width="${dim.round}" height="${dim.round}" style="width:${dim.round}px;height:${dim.round}px" role="img" aria-label="सावकारी परवाना गोल शिक्का">` +
    `<defs>` +
      `<path id="${topId}" d="M 22,80 A 58,58 0 1,1 138,80"/>` +
      `<path id="${botId}" d="M 18,84 A 62,62 0 0,0 142,84"/>` +
    `</defs>` +
    `<circle cx="80" cy="80" r="75" fill="none" stroke="${color}" stroke-width="3.2"/>` +
    `<circle cx="80" cy="80" r="69" fill="none" stroke="${color}" stroke-width="1.2"/>` +
    `<circle cx="80" cy="80" r="46" fill="none" stroke="${color}" stroke-width="1.3"/>` +
    `<circle cx="80" cy="80" r="42" fill="none" stroke="${color}" stroke-width="0.7" stroke-dasharray="2.5,2"/>` +
    `<text fill="${color}" font-size="${topFs}" font-weight="900" font-family="serif" letter-spacing="0.5">` +
      `<textPath href="#${topId}" startOffset="50%" text-anchor="middle">★ ${biz} ★</textPath>` +
    `</text>` +
    `<text fill="${color}" font-size="8.4" font-weight="800" font-family="serif" letter-spacing="0.4">` +
      `<textPath href="#${botId}" startOffset="50%" text-anchor="middle">परवानाधारक सावकार • LICENSED</textPath>` +
    `</text>` +
    `<text x="80" y="62" text-anchor="middle" fill="${color}" font-size="7.8" font-weight="800" font-family="serif">परवाना क्र.</text>` +
    `<line x1="46" y1="68" x2="114" y2="68" stroke="${color}" stroke-width="0.9"/>` +
    `<text x="80" y="83" text-anchor="middle" fill="${color}" font-size="${licFs}" font-weight="900" font-family="serif">${lic}</text>` +
    `<line x1="46" y1="90" x2="114" y2="90" stroke="${color}" stroke-width="0.9"/>` +
    `<text x="80" y="104" text-anchor="middle" fill="${color}" font-size="8.4" font-weight="800" font-family="serif">${area}</text>` +
    `</svg>`;
}

export function renderLenderStampMarkup(
  stamp: SavedLenderStamp | null,
  info: { bizName: string; licenceNo: string; area: string }
): string {
  if (!stamp || stamp.enabled === false) return "";
  const sz: StampSize = stamp.size === "sm" || stamp.size === "lg" ? stamp.size : "md";
  const dim = STAMP_SIZE_PX[sz];
  if (stamp.mode === "image" && stamp.dataUrl && VALID_IMG_RE.test(stamp.dataUrl)) {
    return `<div class="lpSavedStamp lpStamp-${sz}"><img class="lpStampImg" src="${stamp.dataUrl}" style="max-width:${dim.imgW}px;max-height:${dim.imgH}px" alt="सावकारी परवाना शिक्का"></div>`;
  }
  if (stamp.mode === "auto-round" || stamp.mode === "auto-rect") {
    return `<div class="lpSavedStamp lpStamp-${sz}">${renderAutoLenderStampSvg({
      bizName: info.bizName,
      licenceNo: info.licenceNo,
      area: info.area,
      shape: stamp.mode,
      ink: stamp.ink,
      size: sz
    })}</div>`;
  }
  return "";
}

// =========================================================================
// Digital Lender Signature Manager + Touch/Mouse Signature Pad (r99)
// =========================================================================

export interface SavedLenderSignature {
  dataUrl: string;
  size?: StampSize;
  enabled?: boolean;
  updatedAt?: number;
}

const SIGN_KEY_PREFIX = "vyaj_lender_sign:";

export function getSavedLenderSignature(uid: string): SavedLenderSignature | null {
  if (!uid) return null;
  try {
    const raw = localStorage.getItem(SIGN_KEY_PREFIX + uid);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as SavedLenderSignature;
    if (!parsed || typeof parsed !== "object") return null;
    if (!parsed.dataUrl || !VALID_IMG_RE.test(parsed.dataUrl)) return null;
    return {
      dataUrl: parsed.dataUrl,
      size: parsed.size === "sm" || parsed.size === "lg" ? parsed.size : "md",
      enabled: parsed.enabled !== false,
      updatedAt: Number(parsed.updatedAt) || 0
    };
  } catch {
    return null;
  }
}

export function saveLenderSignature(uid: string, sig: SavedLenderSignature): boolean {
  if (!uid || !sig.dataUrl || !VALID_IMG_RE.test(sig.dataUrl)) return false;
  const clean: SavedLenderSignature = {
    dataUrl: sig.dataUrl,
    size: sig.size === "sm" || sig.size === "lg" ? sig.size : "md",
    enabled: sig.enabled !== false,
    updatedAt: Date.now()
  };
  try {
    localStorage.setItem(SIGN_KEY_PREFIX + uid, JSON.stringify(clean));
    return true;
  } catch {
    return false;
  }
}

export function clearLenderSignature(uid: string): void {
  if (!uid) return;
  try {
    localStorage.removeItem(SIGN_KEY_PREFIX + uid);
  } catch { /* ignore */ }
}

function trimTransparentCanvas(src: HTMLCanvasElement, pad = 6): HTMLCanvasElement {
  const ctx = src.getContext("2d");
  if (!ctx) return src;
  const { width: w, height: h } = src;
  const data = ctx.getImageData(0, 0, w, h).data;
  let minX = w, minY = h, maxX = -1, maxY = -1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (data[(y * w + x) * 4 + 3] > 18) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < minX || maxY < minY) return src;
  const x0 = Math.max(0, minX - pad);
  const y0 = Math.max(0, minY - pad);
  const cw = Math.min(w - x0, maxX - minX + 1 + pad * 2);
  const ch = Math.min(h - y0, maxY - minY + 1 + pad * 2);
  const out = document.createElement("canvas");
  out.width = Math.max(1, cw);
  out.height = Math.max(1, ch);
  out.getContext("2d")?.drawImage(src, x0, y0, cw, ch, 0, 0, cw, ch);
  return out;
}

export async function processSignatureImageFile(file: File, maxDim = 420): Promise<string> {
  if (!/^image\/(png|jpeg|webp)$/.test(file.type) || file.size > 10_000_000) {
    throw new Error("कृपया PNG, JPG किंवा WebP फोटो निवडा.");
  }
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("सहीचा फोटो वाचता आला नाही."));
      el.src = url;
    });
    const scale = Math.min(1, maxDim / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
    const w = Math.max(1, Math.round((img.naturalWidth || 1) * scale));
    const h = Math.max(1, Math.round((img.naturalHeight || 1) * scale));

    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas unavailable");
    ctx.drawImage(img, 0, 0, w, h);

    const imgData = ctx.getImageData(0, 0, w, h);
    const d = imgData.data;
    for (let i = 0; i < d.length; i += 4) {
      const r = d[i], g = d[i + 1], b = d[i + 2], a = d[i + 3];
      if (a === 0) continue;
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      const sat = Math.max(r, g, b) - Math.min(r, g, b);
      if (lum > 195 && sat < 34) {
        d[i + 3] = 0;
      } else if (lum > 155 && sat < 42) {
        const factor = (195 - lum) / 40;
        d[i + 3] = Math.max(0, Math.min(255, Math.round(a * factor)));
      } else {
        d[i] = Math.round(r * 0.78);
        d[i + 1] = Math.round(g * 0.78);
        d[i + 2] = Math.round(b * 0.85);
      }
    }
    ctx.putImageData(imgData, 0, 0);

    const trimmed = trimTransparentCanvas(canvas, 6);
    const out = trimmed.toDataURL("image/png");
    if (!VALID_IMG_RE.test(out) || out.length > 220_000) {
      throw new Error("सही फाईल खूप मोठी आहे. कृपया क्रॉप केलेला फोटो निवडा.");
    }
    return out;
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function renderLenderSealAndSignMarkup(
  stamp: SavedLenderStamp | null,
  sig: SavedLenderSignature | null,
  info: { bizName: string; licenceNo: string; area: string }
): string {
  const stampHtml = renderLenderStampMarkup(stamp, info);
  const hasSig = Boolean(sig && sig.enabled !== false && sig.dataUrl && VALID_IMG_RE.test(sig.dataUrl));
  if (!stampHtml && !hasSig) return "";
  const sigSz = sig?.size === "sm" || sig?.size === "lg" ? sig.size : "md";
  const sigDim = SIGN_SIZE_PX[sigSz];
  const sigHtml = hasSig
    ? `<div class="lpSavedSign lpSign-${sigSz}"><img class="lpSignImg" src="${sig!.dataUrl}" style="max-width:${sigDim.w}px;max-height:${sigDim.h}px" alt="सावकाराची डिजिटल स्वाक्षरी"></div>`
    : "";
  if (stampHtml && sigHtml) {
    return `<div class="lpSealSignStack">${stampHtml}${sigHtml}</div>`;
  }
  return stampHtml || sigHtml;
}

export function openSignaturePadModal(onSave: (dataUrl: string) => void): void {
  const existing = document.getElementById("lpSignPadOverlay");
  if (existing) existing.remove();

  const overlay = document.createElement("div");
  overlay.id = "lpSignPadOverlay";
  overlay.className = "lpSignPadOverlay";
  overlay.innerHTML =
    `<div class="lpSignPadCard" role="dialog" aria-modal="true" aria-label="सावकाराची डिजिटल सही पॅड">` +
      `<div class="lpSignPadHead"><b>✍️ सावकाराची डिजिटल सही काढा</b><button type="button" data-sp="close" class="xs">✕ बंद</button></div>` +
      `<p class="lpSignPadHint">बोटाने किंवा माऊसने खालील पांढऱ्या चौकोनात स्वाक्षरी करा (PDF वर पारदर्शक शाईत बसेल).</p>` +
      `<div class="lpSignPadWrap"><canvas class="lpSignPadCanvas" width="520" height="190"></canvas><div class="lpSignPadBaseLine">येथे स्वाक्षरी करा</div></div>` +
      `<div class="lpSignPadTools">` +
        `<span>शाई:</span>` +
        `<button type="button" data-sp="ink:#1e3a8a" class="xs is-act">निळी पेन</button>` +
        `<button type="button" data-sp="ink:#111827" class="xs">काळी पेन</button>` +
        `<button type="button" data-sp="ink:#1d4ed8" class="xs">रॉयल ब्लू</button>` +
        `<span>जाडी:</span>` +
        `<button type="button" data-sp="w:2.2" class="xs">बारीक</button>` +
        `<button type="button" data-sp="w:3.2" class="xs is-act">मध्यम</button>` +
        `<button type="button" data-sp="w:4.5" class="xs">जाड</button>` +
      `</div>` +
      `<div class="lpSignPadFoot">` +
        `<button type="button" data-sp="clear" class="sm">🧹 साफ करा</button>` +
        `<button type="button" data-sp="save" class="primary">✅ सही जतन करा</button>` +
      `</div>` +
    `</div>`;

  document.body.appendChild(overlay);
  const canvas = overlay.querySelector<HTMLCanvasElement>(".lpSignPadCanvas")!;
  const ctx = canvas.getContext("2d")!;
  let drawing = false;
  let hasStroke = false;
  let strokeColor = "#1e3a8a";
  let strokeWidth = 3.2;

  const getPt = (ev: PointerEvent) => {
    const r = canvas.getBoundingClientRect();
    return {
      x: ((ev.clientX - r.left) / (r.width || 1)) * canvas.width,
      y: ((ev.clientY - r.top) / (r.height || 1)) * canvas.height
    };
  };

  canvas.addEventListener("pointerdown", (ev) => {
    ev.preventDefault();
    canvas.setPointerCapture(ev.pointerId);
    drawing = true;
    hasStroke = true;
    const pt = getPt(ev);
    ctx.beginPath();
    ctx.moveTo(pt.x, pt.y);
    ctx.strokeStyle = strokeColor;
    ctx.lineWidth = strokeWidth;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
  });

  canvas.addEventListener("pointermove", (ev) => {
    if (!drawing) return;
    ev.preventDefault();
    const pt = getPt(ev);
    ctx.lineTo(pt.x, pt.y);
    ctx.stroke();
  });

  const endDraw = () => { drawing = false; };
  canvas.addEventListener("pointerup", endDraw);
  canvas.addEventListener("pointercancel", endDraw);

  overlay.addEventListener("click", (ev) => {
    const btn = (ev.target as HTMLElement)?.closest<HTMLButtonElement>("button[data-sp]");
    if (!btn) {
      if (ev.target === overlay) overlay.remove();
      return;
    }
    const act = btn.dataset.sp || "";
    if (act === "close") return overlay.remove();
    if (act === "clear") {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      hasStroke = false;
      return;
    }
    if (act.startsWith("ink:")) {
      strokeColor = act.slice(4);
      overlay.querySelectorAll('button[data-sp^="ink:"]').forEach((b) => b.classList.toggle("is-act", b === btn));
      return;
    }
    if (act.startsWith("w:")) {
      strokeWidth = Number(act.slice(2)) || 3.2;
      overlay.querySelectorAll('button[data-sp^="w:"]').forEach((b) => b.classList.toggle("is-act", b === btn));
      return;
    }
    if (act === "save") {
      if (!hasStroke) return;
      const trimmed = trimTransparentCanvas(canvas, 8);
      const dataUrl = trimmed.toDataURL("image/png");
      overlay.remove();
      onSave(dataUrl);
    }
  });
}
