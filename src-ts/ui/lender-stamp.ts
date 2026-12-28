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

export function renderAutoLenderStampSvg(opts: {
  bizName: string;
  licenceNo: string;
  area: string;
  shape: "auto-round" | "auto-rect";
  ink?: StampInk;
}): string {
  const color = INK_COLORS[opts.ink || "blue"] || INK_COLORS.blue;
  const biz = escXml((opts.bizName || "परवानाधारक सावकार").trim().slice(0, 34));
  const lic = escXml((opts.licenceNo || "परवाना क्र.").trim().slice(0, 26));
  const area = escXml((opts.area || "महाराष्ट्र").trim().slice(0, 22));

  if (opts.shape === "auto-rect") {
    return `<svg class="lpStampSvg lpStampSvgRect" viewBox="0 0 220 78" width="150" height="53" role="img" aria-label="सावकारी परवाना शिक्का">` +
      `<rect x="2" y="2" width="216" height="74" rx="5" fill="none" stroke="${color}" stroke-width="2.6"/>` +
      `<rect x="6" y="6" width="208" height="66" rx="3" fill="none" stroke="${color}" stroke-width="1"/>` +
      `<text x="110" y="21" text-anchor="middle" fill="${color}" font-size="9.5" font-weight="800" font-family="serif">परवानाधारक सावकार • LICENSED MONEY-LENDER</text>` +
      `<text x="110" y="39" text-anchor="middle" fill="${color}" font-size="13" font-weight="900" font-family="serif">${biz}</text>` +
      `<line x1="16" y1="46" x2="204" y2="46" stroke="${color}" stroke-width="0.9" stroke-dasharray="3,2"/>` +
      `<text x="110" y="60" text-anchor="middle" fill="${color}" font-size="10" font-weight="800" font-family="serif">परवाना क्र.: ${lic}${area ? ` • ${area}` : ""}</text>` +
      `</svg>`;
  }

  return `<svg class="lpStampSvg lpStampSvgRound" viewBox="0 0 132 132" width="84" height="84" role="img" aria-label="सावकारी परवाना गोल शिक्का">` +
    `<circle cx="66" cy="66" r="62" fill="none" stroke="${color}" stroke-width="3"/>` +
    `<circle cx="66" cy="66" r="56" fill="none" stroke="${color}" stroke-width="1.2"/>` +
    `<circle cx="66" cy="66" r="39" fill="none" stroke="${color}" stroke-width="1" stroke-dasharray="2.5,2"/>` +
    `<text x="66" y="22" text-anchor="middle" fill="${color}" font-size="8.2" font-weight="800" font-family="serif">★ परवानाधारक सावकार ★</text>` +
    `<text x="66" y="56" text-anchor="middle" fill="${color}" font-size="9.8" font-weight="900" font-family="serif">${biz.slice(0, 20)}</text>` +
    `<line x1="30" y1="63" x2="102" y2="63" stroke="${color}" stroke-width="0.9"/>` +
    `<text x="66" y="75" text-anchor="middle" fill="${color}" font-size="8.6" font-weight="800" font-family="serif">${lic}</text>` +
    `<text x="66" y="88" text-anchor="middle" fill="${color}" font-size="8" font-weight="700" font-family="serif">${area}</text>` +
    `<text x="66" y="114" text-anchor="middle" fill="${color}" font-size="7.5" font-weight="800" font-family="serif">LICENSED MONEY-LENDER</text>` +
    `</svg>`;
}

export function renderLenderStampMarkup(
  stamp: SavedLenderStamp | null,
  info: { bizName: string; licenceNo: string; area: string }
): string {
  if (!stamp || stamp.enabled === false) return "";
  const sz = stamp.size === "sm" || stamp.size === "lg" ? stamp.size : "md";
  if (stamp.mode === "image" && stamp.dataUrl && VALID_IMG_RE.test(stamp.dataUrl)) {
    return `<div class="lpSavedStamp lpStamp-${sz}"><img class="lpStampImg" src="${stamp.dataUrl}" alt="सावकारी परवाना शिक्का"></div>`;
  }
  if (stamp.mode === "auto-round" || stamp.mode === "auto-rect") {
    return `<div class="lpSavedStamp lpStamp-${sz}">${renderAutoLenderStampSvg({
      bizName: info.bizName,
      licenceNo: info.licenceNo,
      area: info.area,
      shape: stamp.mode,
      ink: stamp.ink
    })}</div>`;
  }
  return "";
}
