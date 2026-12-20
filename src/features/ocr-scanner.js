// व्याज Infinity X - On-Demand OCR पावती स्कॅनर (Zero Boot Load + Canvas Pre-Processing + Strict 2-Step Confirmation Guard) (src-ts/features/ocr-scanner.ts)
import { getState, getUnifiedMonthReport } from "../core/store.js";
import { formatRupeesInr, fmtYmMr, toPaise, paiseToRupees, getIstTodayIso } from "../core/ledger-v16.js";
import { collectMonthlyPayment } from "../data/borrowers-repo.js";
import { maybeAutoPostCashbook } from "../data/cashbook-repo.js";
import { esc, cleanMobile, matchesSmartSearch, showToast, openModal, closeModal } from "../ui/dom-utils.js";
import { svgIcon } from "../ui/icons.js";
const TESSERACT_CDN_URL = "https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js";
const TESSERACT_SRI = "sha384-GJqSu7vueQ9qN0E9yLPb3Wtpd7OrgK8KmYzC8T1IysG1bcvxvIO4qtYR/D3A991F";
let tesseractLoadPromise = null;
// =========================================================================
// १. On-Demand Tesseract.js लोडर (फक्त स्कॅन बटण दाबल्यावरच लोड होईल — अ‍ॅपवर ०% लोड)
// =========================================================================
export function loadTesseractOnDemand() {
    if (window.Tesseract && typeof window.Tesseract.recognize === "function") {
        return Promise.resolve(window.Tesseract);
    }
    if (tesseractLoadPromise)
        return tesseractLoadPromise;
    tesseractLoadPromise = new Promise((resolve, reject) => {
        if (!navigator.onLine) {
            tesseractLoadPromise = null;
            reject(new Error("OCR इंजिन पहिल्यांदा लोड करण्यासाठी इंटरनेट आवश्यक आहे."));
            return;
        }
        const sc = document.createElement("script");
        sc.src = TESSERACT_CDN_URL;
        sc.integrity = TESSERACT_SRI;
        sc.async = true;
        sc.crossOrigin = "anonymous";
        const loadTimer = setTimeout(() => {
            tesseractLoadPromise = null;
            sc.remove();
            reject(new Error("OCR लायब्ररी लोड होण्यास खूप वेळ लागला. कृपया इंटरनेट तपासा."));
        }, 15000);
        sc.onload = () => {
            clearTimeout(loadTimer);
            if (window.Tesseract && typeof window.Tesseract.recognize === "function") {
                resolve(window.Tesseract);
            }
            else {
                tesseractLoadPromise = null;
                reject(new Error("OCR इंजिन सुरू होऊ शकले नाही."));
            }
        };
        sc.onerror = () => {
            clearTimeout(loadTimer);
            tesseractLoadPromise = null;
            sc.remove();
            reject(new Error("OCR लायब्ररी लोड करताना नेटवर्क अडचण आली."));
        };
        document.head.appendChild(sc);
    });
    return tesseractLoadPromise;
}
// फोटोचा आकार व कॉन्ट्रास्ट अनुकूल करा (मोबाईलवर वेगवान आणि कमी RAM मध्ये OCR साठी)
function preprocessReceiptImage(file) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onerror = () => reject(new Error("फोटो वाचता आला नाही."));
        reader.onload = (ev) => {
            const img = new Image();
            img.onerror = () => reject(new Error("अवैध फोटो फॉरमॅट."));
            img.onload = () => {
                const maxW = 1400;
                const scale = img.width > maxW ? maxW / img.width : 1;
                const w = Math.max(1, Math.round(img.width * scale));
                const h = Math.max(1, Math.round(img.height * scale));
                const canvas = document.createElement("canvas");
                canvas.width = w;
                canvas.height = h;
                const ctx = canvas.getContext("2d");
                if (!ctx) {
                    reject(new Error("कॅनव्हास सुरू होऊ शकला नाही."));
                    return;
                }
                ctx.drawImage(img, 0, 0, w, h);
                // हलका Grayscale + Contrast बूस्ट (छापील व डिजिटल पावतीवर अचूक वाचनासाठी)
                try {
                    const imgData = ctx.getImageData(0, 0, w, h);
                    const d = imgData.data;
                    for (let i = 0; i < d.length; i += 4) {
                        const gray = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
                        const boosted = Math.max(0, Math.min(255, (gray - 128) * 1.25 + 128));
                        d[i] = d[i + 1] = d[i + 2] = boosted;
                    }
                    ctx.putImageData(imgData, 0, 0);
                }
                catch { /* ignore CORS/tainted canvas */ }
                resolve({
                    previewUrl: canvas.toDataURL("image/jpeg", 0.72),
                    ocrDataUrl: canvas.toDataURL("image/jpeg", 0.85)
                });
            };
            img.src = String(ev.target?.result || "");
        };
        reader.readAsDataURL(file);
    });
}
// =========================================================================
// २. पावतीच्या मजकुरातून रक्कम, मोबाईल, तारीख, UTR व ग्राहक ओळखणे
// =========================================================================
const DEVANAGARI_MAP = { "०": "0", "१": "1", "२": "2", "३": "3", "४": "4", "५": "5", "६": "6", "७": "7", "८": "8", "९": "9" };
export function parseReceiptOcrText(rawText, activeRows = []) {
    const text = String(rawText || "").replace(/[०-९]/g, (c) => DEVANAGARI_MAP[c] || c);
    const lower = text.toLowerCase();
    // १. पेमेंट माध्यम ओळखा
    let mode = "UPI";
    if (/(neft|rtgs|imps|bank|cheque|chq|account|ifsc|बँक)/i.test(lower))
        mode = "Bank";
    else if (/(cash|रोख|नगद)/i.test(lower))
        mode = "Cash";
    else if (/(upi|phonepe|gpay|google pay|paytm|bhim|utr|@ok|@ybl|@ibl|@axl)/i.test(lower))
        mode = "UPI";
    // २. UTR / Transaction Reference नंबर शोधा
    let utr = "";
    const utrMatch = text.match(/(?:utr|ref(?:\s*no)?|txn(?:\s*id)?|transaction\s*id)[\s:#-]*([A-Z0-9]{8,22})/i)
        || text.match(/\b(\d{12})\b/);
    if (utrMatch)
        utr = utrMatch[1];
    // ३. १०-अंकी भारतीय मोबाईल नंबर शोधा (UTR पेक्षा वेगळा + सर्व नंबर्स मधून ग्राहक जुळवा)
    let mobile = "";
    const rawMobMatches = text.match(/(?:\+91[\s-]?)?([6-9]\d{9})\b/g) || [];
    const mobCandidates = Array.from(new Set(rawMobMatches.map((m) => cleanMobile(m)).filter((m) => m.length === 10)));
    if (mobCandidates.length) {
        const knownMob = mobCandidates.find((m) => (activeRows || []).some(({ b }) => cleanMobile(b.mobile) === m));
        mobile = knownMob || mobCandidates[0];
    }
    // ४. रक्कम ओळखा (₹ / Rs / INR / Paid / Amount ला प्राधान्य + सर्व पर्यायी रकमा)
    let amount = 0;
    const currencyPatterns = [
        /(?:₹|rs\.?|inr|amount|paid|total|received|जमा|रक्कम)[\s:=-]*([\d,]+(?:\.\d{1,2})?)/gi,
        /([\d,]+(?:\.\d{1,2})?)\s*(?:₹|rs\.?|inr|\/-)/gi
    ];
    const scoredCandidates = new Map();
    const bumpCandidate = (val, weight) => {
        if (!Number.isFinite(val) || val < 10 || val > 50000000)
            return;
        scoredCandidates.set(val, (scoredCandidates.get(val) || 0) + weight);
    };
    currencyPatterns.forEach((re) => {
        let m;
        while ((m = re.exec(text)) !== null) {
            const val = Number(String(m[1]).replace(/,/g, ""));
            const lineStart = text.lastIndexOf("\n", m.index) + 1;
            const rawLineEnd = text.indexOf("\n", m.index);
            const lineEnd = rawLineEnd === -1 ? text.length : rawLineEnd;
            const ctxSlice = text
                .slice(Math.max(lineStart, m.index - 28), Math.min(lineEnd, m.index + m[0].length + 12))
                .toLowerCase();
            const negCtx = /(balance|avail|closing|charge|fee|gst|tax)/i.test(ctxSlice);
            const posCtx = /(paid|received|credited|sent|total|amount|जमा|रक्कम)/i.test(ctxSlice);
            const weight = (posCtx ? 6 : 3) - (negCtx ? 5 : 0);
            bumpCandidate(val, weight);
        }
    });
    if (scoredCandidates.size === 0) {
        // Currency चिन्ह नसल्यास तारखेचे वर्ष व मोबाईल/UTR सोडून योग्य संख्या घ्या
        const plainNums = (text.match(/\b\d{1,3}(?:,\d{2,3})+(?:\.\d{1,2})?\b|\b\d{3,7}(?:\.\d{1,2})?\b/g) || [])
            .map((s) => Number(s.replace(/,/g, "")))
            .filter((n) => Number.isFinite(n) && n >= 50 && n <= 10000000 && !(n >= 2020 && n <= 2035));
        plainNums.forEach((n) => bumpCandidate(n, 2));
    }
    const amountCandidates = Array.from(scoredCandidates.entries())
        .sort((a, b) => b[1] - a[1])
        .map(([val]) => val)
        .slice(0, 6);
    if (amountCandidates.length) {
        amount = amountCandidates[0];
    }
    // ५. तारीख शोधा
    let detectedDate = "";
    const dMatch = text.match(/\b(\d{1,2}[/-]\d{1,2}[/-]\d{2,4})\b/) || text.match(/\b(\d{4}[/-]\d{1,2}[/-]\d{1,2})\b/);
    if (dMatch)
        detectedDate = dMatch[1];
    // ६. ग्राहक जुळवा (आधी अचूक मोबाईल नंबरने, मग नावातील शब्दांनी)
    let matched = null;
    if (mobile.length === 10) {
        matched = (activeRows || []).find(({ b }) => cleanMobile(b.mobile) === mobile) || null;
    }
    if (!matched) {
        const tokens = text
            .replace(/[^a-zA-Z\u0900-\u097F\s]/g, " ")
            .split(/\s+/)
            .map((w) => w.trim())
            .filter((w) => w.length >= 3);
        let bestScore = 0;
        (activeRows || []).forEach(({ b, ledger }) => {
            const nameParts = String(b.name || "").trim().toLowerCase().split(/\s+/).filter((p) => p.length >= 3);
            let sc = 0;
            nameParts.forEach((np) => {
                if (lower.includes(np))
                    sc += 50;
            });
            if (sc === 0) {
                tokens.forEach((tok) => {
                    if (matchesSmartSearch(b, tok))
                        sc += 15;
                });
            }
            if (sc > bestScore && sc >= 45) {
                bestScore = sc;
                matched = { b, ledger };
            }
        });
    }
    return { amount, amountCandidates, mobile, mode, utr, detectedDate, matched, rawText: text.trim() };
}
// =========================================================================
// ३. मुख्य OCR पावती स्कॅनर Modal (Strict 2-Step Confirmation Guard)
// =========================================================================
export function openOcrScannerModal(actions = {}) {
    let step = "scan";
    let ocrLang = "eng";
    let previewUrl = "";
    let ocrDataUrl = "";
    let scanning = false;
    let modalClosed = false;
    const stopScanner = () => {
        modalClosed = true;
        previewUrl = "";
        ocrDataUrl = "";
        rawOcrText = "";
    };
    let scanRunId = 0;
    let progressPct = 0;
    let statusMsg = "UPI स्क्रीनशॉट किंवा छापील पावतीचा फोटो निवडा (हस्तलिखित कागदावर अचूकता कमी असू शकते).";
    let rawOcrText = "";
    let selectedBorrowerId = "";
    let selectedAmt = "";
    let amountCandidates = [];
    let selectedMode = "UPI";
    let detectedMeta = "";
    const renderInner = () => {
        if (modalClosed)
            return;
        const st = getState();
        const report = getUnifiedMonthReport();
        const activeRows = (report.rows || []).filter(({ ledger }) => !ledger.isClosed);
        const hide = Boolean(st.ui?.hideAmounts);
        const chosen = activeRows.find(({ b }) => b.id === selectedBorrowerId) || null;
        // पायरी २: अंतिम Confirmation कार्ड (तुमच्या स्पष्ट परवानगीशिवाय सेव्ह होणार नाही)
        if (step === "confirm" && chosen) {
            const amtNum = Number(selectedAmt || 0);
            const amtP = toPaise(amtNum);
            const curRemP = toPaise(chosen.ledger.totalPayable || 0);
            const afterRemP = curRemP > amtP ? curRemP - amtP : 0n;
            openModal("ocrScannerModal", `
        <div class="modal-head">
          <div>
            <h3>${svgIcon("shieldCheck", 16)} अंतिम पडताळणी (OCR जमा)</h3>
            <div class="muted" style="font-size:0.7rem;">सेव्ह करण्यापूर्वी सर्व तपशील काळजीपूर्वक तपासा</div>
          </div>
          <button type="button" class="sm" id="ocrCloseBtn">बंद</button>
        </div>

        <div class="meta-box" style="margin-bottom:10px; border-left:3px solid var(--warn);">
          <div style="font-size:0.75rem; font-weight:800; color:var(--warn); margin-bottom:6px;">
            तुमच्या कन्फर्मेशननंतरच हा व्यवहार खात्यात सेव्ह होईल:
          </div>
          <div class="row-between" style="padding:4px 0; border-bottom:1px dashed var(--border);">
            <span class="muted">ग्राहक खाते</span>
            <strong>${esc(chosen.b.name)}</strong>
          </div>
          <div class="row-between" style="padding:4px 0; border-bottom:1px dashed var(--border);">
            <span class="muted">महिना</span>
            <strong>${esc(fmtYmMr(report.ym))}</strong>
          </div>
          <div class="row-between" style="padding:4px 0; border-bottom:1px dashed var(--border);">
            <span class="muted">सध्याची एकूण बाकी</span>
            <strong class="err">${formatRupeesInr(chosen.ledger.totalPayable, hide)}</strong>
          </div>
          <div class="row-between" style="padding:4px 0; border-bottom:1px dashed var(--border);">
            <span class="muted">जमा होणारी रक्कम</span>
            <strong class="ok" style="font-size:1.05rem;">${formatRupeesInr(amtNum, hide)} (${esc(selectedMode)})</strong>
          </div>
          <div class="row-between" style="padding:4px 0;">
            <span class="muted">जमा केल्यानंतर उरणारी बाकी</span>
            <strong>${formatRupeesInr(paiseToRupees(afterRemP), hide)}</strong>
          </div>
          ${detectedMeta ? `<div class="muted" style="font-size:0.68rem; margin-top:5px;">पावती तपशील: ${esc(detectedMeta)}</div>` : ""}
        </div>

        <div class="row" style="gap:7px;">
          <button type="button" class="sm" style="flex:1;" id="ocrBackEditBtn">मागे जाऊन बदला</button>
          <button type="button" class="success sm" style="flex:1.4;" id="ocrFinalSaveBtn">हो, खात्री आहे — सेव्ह करा</button>
        </div>
      `, {
                maxWidth: "480px",
                onAfterRender: (card) => {
                    if (!card)
                        return;
                    card.querySelector("#ocrCloseBtn")?.addEventListener("click", () => closeModal("ocrScannerModal"));
                    card.querySelector("#ocrBackEditBtn")?.addEventListener("click", () => { step = "scan"; renderInner(); });
                    card.querySelector("#ocrFinalSaveBtn")?.addEventListener("click", async (ev) => {
                        const curSt = getState();
                        const uid = curSt.user?.uid;
                        if (!uid)
                            return;
                        const btn = ev.currentTarget;
                        btn.disabled = true;
                        btn.textContent = "सेव्ह होत आहे...";
                        try {
                            const autoCashbook = Boolean(curSt.settings?.autoCashbookLink);
                            const res = await collectMonthlyPayment(uid, chosen.b, {
                                ym: report.ym,
                                amount: amtNum,
                                mode: selectedMode,
                                autoCashbook,
                                userEmail: curSt.user?.email || ""
                            });
                            if (res?.status === "committed") {
                                await maybeAutoPostCashbook({
                                    uid,
                                    txId: res.txId,
                                    kind: "borrower",
                                    accountId: chosen.b.id || "",
                                    name: chosen.b.name || "ग्राहक",
                                    amount: amtNum,
                                    mode: selectedMode,
                                    date: res.date || getIstTodayIso(),
                                    label: "OCR पावती वसुली"
                                }).catch(() => { });
                            }
                            closeModal("ocrScannerModal");
                            if (res.status === "queued_offline")
                                showToast("ऑफलाइन: Encrypted रांगेत सेव्ह झाले!", "ok");
                            else if (res.status === "duplicate")
                                showToast("दुहेरी पेमेंट रोखले गेले.", "err");
                            else
                                showToast(`${chosen.b.name}: ₹${amtNum.toLocaleString("en-IN")} (${selectedMode}) सेव्ह झाले!`, "ok");
                            actions.onJumpBorrower?.(chosen.b.id);
                        }
                        catch (err) {
                            btn.disabled = false;
                            btn.textContent = "हो, खात्री आहे — सेव्ह करा";
                            showToast(err?.message || "सेव्ह एरर", "err");
                        }
                    });
                }
            });
            return;
        }
        // पायरी १: फोटो निवड + ऑन-डिमांड OCR स्कॅन + एडिटेबल प्रीव्ह्यू
        const optionsHtml = [
            `<option value="">-- ग्राहक निवडा (${activeRows.length}) --</option>`,
            ...activeRows.map(({ b, ledger }) => `<option value="${esc(b.id)}" ${b.id === selectedBorrowerId ? "selected" : ""}>${esc(b.name)} (बाकी: ${formatRupeesInr(ledger.totalPayable, hide)})</option>`)
        ].join("");
        openModal("ocrScannerModal", `
      <div class="modal-head">
        <div>
          <h3>${svgIcon("scan", 16)} पावती OCR स्कॅनर (${esc(fmtYmMr(report.ym))})</h3>
          <div class="muted" style="font-size:0.7rem;">On-Demand स्कॅन — तुमच्या Confirmation शिवाय सेव्ह होणार नाही</div>
        </div>
        <button type="button" class="sm" id="ocrCloseBtn">बंद</button>
      </div>

      <div class="meta-box" style="margin-bottom:9px;">
        <div class="grid-2" style="gap:6px; margin-bottom:7px;">
          <div class="field">
            <label>पावतीची भाषा</label>
            <select id="ocrLangSel" ${scanning ? "disabled" : ""}>
              <option value="eng" ${ocrLang === "eng" ? "selected" : ""}>इंग्रजी / UPI स्क्रीनशॉट (जलद)</option>
              <option value="eng+mar" ${ocrLang === "eng+mar" ? "selected" : ""}>मराठी + इंग्रजी पावती</option>
            </select>
          </div>
          <div class="field">
            <label>फोटो / स्क्रीनशॉट निवडा</label>
            <input type="file" id="ocrFileInp" accept="image/*" ${scanning ? "disabled" : ""} style="font-size:0.72rem; padding:5px;" />
          </div>
        </div>

        ${previewUrl ? `
          <div style="text-align:center; margin-bottom:7px;">
            <img src="${previewUrl}" alt="Receipt Preview" style="max-width:100%; max-height:150px; border-radius:9px; border:1px solid var(--border);" />
          </div>
        ` : ""}

        <button type="button" class="primary sm btn-ic-row" id="ocrRunBtn" ${!ocrDataUrl || scanning ? `disabled style="width:100%; opacity:0.5;"` : `style="width:100%;"`}>
          ${svgIcon("scan", 14)} ${scanning ? `स्कॅन सुरू आहे... (${progressPct}%)` : "फोटोमधून माहिती वाचा (Start OCR)"}
        </button>

        ${scanning ? `
          <div style="height:6px; background:rgba(148,163,184,0.2); border-radius:99px; overflow:hidden; margin-top:7px;">
            <div style="width:${progressPct}%; height:100%; background:var(--accent); transition:width 0.2s;"></div>
          </div>
        ` : ""}

        <div class="muted" style="font-size:0.7rem; margin-top:6px;">${esc(statusMsg)}</div>
      </div>

      ${rawOcrText ? `
        <details style="margin-bottom:8px;">
          <summary style="cursor:pointer; font-size:0.72rem; color:var(--accent); font-weight:700;">वाचलेला मूळ मजकूर पहा</summary>
          <pre class="meta-box" style="white-space:pre-wrap; font-size:0.68rem; max-height:110px; overflow-y:auto; margin:5px 0 0;">${esc(rawOcrText)}</pre>
        </details>
      ` : ""}

      <div class="meta-box" style="margin-bottom:9px;">
        <div style="font-size:0.74rem; font-weight:800; margin-bottom:6px;">ओळखलेला तपशील (गरज असल्यास दुरुस्त करा)</div>
        <div class="field" style="margin-bottom:7px;">
          <label>ग्राहक खाते *</label>
          <select id="ocrBorrowerSel">${optionsHtml}</select>
        </div>
        ${chosen ? `
          <div class="muted" style="font-size:0.69rem; margin-bottom:7px;">
            मासिक व्याज: <strong>${formatRupeesInr(chosen.ledger.monthlyInterest, hide)}</strong> • एकूण बाकी: <strong class="err">${formatRupeesInr(chosen.ledger.totalPayable, hide)}</strong>
          </div>
        ` : ""}
        <div class="grid-2" style="gap:7px;">
          <div class="field">
            <label>रक्कम (₹) *</label>
            <input type="number" id="ocrAmtInp" min="1" step="0.01" value="${esc(selectedAmt)}" placeholder="उदा. 1000" />
          </div>
          <div class="field">
            <label>पेमेंट माध्यम</label>
            <select id="ocrModeSel">
              <option value="UPI" ${selectedMode === "UPI" ? "selected" : ""}>UPI</option>
              <option value="Cash" ${selectedMode === "Cash" ? "selected" : ""}>Cash</option>
              <option value="Bank" ${selectedMode === "Bank" ? "selected" : ""}>Bank</option>
            </select>
          </div>
        </div>
        ${amountCandidates.length > 1 ? `
          <div style="display:flex; flex-wrap:wrap; gap:5px; margin-top:7px;">
            <span class="muted" style="font-size:0.68rem; align-self:center;">इतर रकमा:</span>
            ${amountCandidates.map((val) => `<button type="button" class="xs ${String(val) === String(selectedAmt) ? "primary" : ""}" data-ocr-amt="${esc(val)}">₹${val.toLocaleString("en-IN")}</button>`).join("")}
          </div>
        ` : ""}
      </div>

      <button type="button" class="warn sm btn-ic-row" style="width:100%;" id="ocrNextConfirmBtn">
        ${svgIcon("shieldCheck", 14)} पुढे जा (अंतिम पडताळणी)
      </button>
    `, {
            maxWidth: "500px",
            onClose: stopScanner,
            onAfterRender: (card) => {
                if (!card)
                    return;
                card.querySelector("#ocrCloseBtn")?.addEventListener("click", () => closeModal("ocrScannerModal"));
                card.querySelector("#ocrLangSel")?.addEventListener("change", (ev) => {
                    ocrLang = ev.target.value || "eng";
                });
                card.querySelector("#ocrFileInp")?.addEventListener("change", async (ev) => {
                    const file = ev.target.files?.[0];
                    if (!file)
                        return;
                    if (file.size > 10 * 1024 * 1024) {
                        showToast("कृपया 10MB पेक्षा लहान फोटो निवडा.", "err");
                        return;
                    }
                    scanRunId++;
                    selectedAmt = "";
                    amountCandidates = [];
                    selectedBorrowerId = "";
                    rawOcrText = "";
                    detectedMeta = "";
                    try {
                        statusMsg = "फोटो तयार होत आहे...";
                        renderInner();
                        const selection = scanRunId;
                        const prep = await preprocessReceiptImage(file);
                        if (modalClosed || selection !== scanRunId)
                            return;
                        previewUrl = prep.previewUrl;
                        ocrDataUrl = prep.ocrDataUrl;
                        statusMsg = "फोटो तयार आहे — आता 'फोटोमधून माहिती वाचा' बटण दाबा.";
                        renderInner();
                    }
                    catch (err) {
                        if (!modalClosed) {
                            statusMsg = err?.message || "फोटो लोड एरर.";
                            renderInner();
                        }
                    }
                });
                card.querySelector("#ocrRunBtn")?.addEventListener("click", async () => {
                    if (!ocrDataUrl || scanning)
                        return;
                    const myRunId = ++scanRunId;
                    scanning = true;
                    progressPct = 8;
                    statusMsg = "OCR इंजिन ऑन-डिमांड लोड होत आहे...";
                    renderInner();
                    try {
                        const Tesseract = await loadTesseractOnDemand();
                        if (modalClosed || myRunId !== scanRunId)
                            return;
                        const res = await Tesseract.recognize(ocrDataUrl, ocrLang, {
                            logger: (m) => {
                                if (modalClosed || myRunId !== scanRunId)
                                    return;
                                if (m && typeof m.progress === "number") {
                                    const p = Math.max(10, Math.min(99, Math.round(m.progress * 100)));
                                    if (p - progressPct >= 10 || p === 99) {
                                        progressPct = p;
                                        const btn = document.getElementById("ocrRunBtn");
                                        if (btn)
                                            btn.textContent = `स्कॅन सुरू आहे... (${progressPct}%)`;
                                    }
                                }
                            }
                        });
                        if (modalClosed || myRunId !== scanRunId)
                            return;
                        const parsed = parseReceiptOcrText(res?.data?.text || "", activeRows);
                        rawOcrText = parsed.rawText;
                        selectedMode = parsed.mode;
                        amountCandidates = parsed.amountCandidates || [];
                        if (parsed.matched) {
                            selectedBorrowerId = parsed.matched.b.id || "";
                            const due = parsed.matched.ledger.remainingThisMonth > 0
                                ? parsed.matched.ledger.remainingThisMonth
                                : parsed.matched.ledger.monthlyInterest;
                            const bestDueMatch = amountCandidates.find((a) => due > 0 && Math.abs(a - due) <= Math.max(50, due * 0.25));
                            selectedAmt = String(bestDueMatch || parsed.amount || due || "");
                        }
                        else if (parsed.amount > 0) {
                            selectedAmt = String(parsed.amount);
                        }
                        const metaParts = [];
                        if (parsed.utr)
                            metaParts.push(`UTR: ${parsed.utr}`);
                        if (parsed.detectedDate)
                            metaParts.push(`तारीख: ${parsed.detectedDate}`);
                        if (parsed.mobile)
                            metaParts.push(`मोबाईल: ${parsed.mobile}`);
                        detectedMeta = metaParts.join(" • ");
                        statusMsg = parsed.matched
                            ? `स्कॅन पूर्ण! ग्राहक ओळखला: ${parsed.matched.b.name}${parsed.amount ? ` • ₹${parsed.amount}` : ""}`
                            : (parsed.amount
                                ? `रक्कम ₹${parsed.amount} वाचली — कृपया खालील यादीतून ग्राहक निवडा.`
                                : "माहिती स्पष्ट वाचता आली नाही — कृपया खालील रकाने तपासून स्वतः भरा.");
                    }
                    catch (err) {
                        statusMsg = err?.message || "OCR स्कॅन अयशस्वी. कृपया इंटरनेट तपासा किंवा माहिती स्वतः भरा.";
                    }
                    finally {
                        scanning = false;
                        progressPct = 0;
                        if (!modalClosed)
                            renderInner();
                    }
                });
                card.querySelectorAll("[data-ocr-amt]").forEach((btn) => {
                    btn.addEventListener("click", () => {
                        selectedAmt = btn.getAttribute("data-ocr-amt") || "";
                        const inp = card.querySelector("#ocrAmtInp");
                        if (inp)
                            inp.value = selectedAmt;
                        renderInner();
                    });
                });
                card.querySelector("#ocrBorrowerSel")?.addEventListener("change", (ev) => {
                    selectedBorrowerId = ev.target.value;
                    const hit = activeRows.find(({ b }) => b.id === selectedBorrowerId);
                    if (hit && !selectedAmt) {
                        selectedAmt = String(hit.ledger.remainingThisMonth > 0 ? hit.ledger.remainingThisMonth : hit.ledger.monthlyInterest);
                    }
                    renderInner();
                });
                card.querySelector("#ocrAmtInp")?.addEventListener("input", (ev) => { selectedAmt = ev.target.value; });
                card.querySelector("#ocrModeSel")?.addEventListener("change", (ev) => { selectedMode = ev.target.value; });
                card.querySelector("#ocrNextConfirmBtn")?.addEventListener("click", () => {
                    const bId = card.querySelector("#ocrBorrowerSel")?.value || selectedBorrowerId;
                    const amt = Number(card.querySelector("#ocrAmtInp")?.value || 0);
                    selectedBorrowerId = bId;
                    selectedAmt = String(amt || "");
                    selectedMode = card.querySelector("#ocrModeSel")?.value || selectedMode;
                    if (!bId) {
                        showToast("कृपया ग्राहक खाते निवडा.", "err");
                        return;
                    }
                    if (!Number.isFinite(amt) || amt <= 0) {
                        showToast("कृपया वैध रक्कम (₹) टाका.", "err");
                        return;
                    }
                    step = "confirm";
                    renderInner();
                });
            }
        });
    };
    renderInner();
}
