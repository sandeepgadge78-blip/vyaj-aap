// Vyaj Hishob Vahi v4.0 - KYC Verification, Standalone Guarantors & Read-Only Borrower Portal Center (src-ts/features/kyc-crm-center.ts)
// Layer: features (privacy-strict masked Gov ID — never persists full 12-digit IDs)
import { getState, getUnifiedMonthReport } from "../core/store.js";
import { buildGuarantorExposureMap, buildBorrowerPortalSummary } from "../core/kyc-engine.js";
import { formatRupeesInr } from "../core/ledger-v16.js";
import { fetchKycAndGuarantors, saveKycProfile, saveGuarantorProfile } from "../data/enterprise-products-repo.js";
import { esc, isSafeImageDataUrl, compressImageFileToDataUrl, openModal, closeModal, openWhatsApp, printPureWhiteA4, showToast } from "../ui/dom-utils.js";
import { generateQrSvgDataUrl } from "../ui/qr-offline.js";
import { svgIcon } from "../ui/icons.js";
export async function openKycCrmCenterModal(initialTab = "kyc") {
    const st = getState();
    const uid = st.user?.uid;
    if (!uid)
        return;
    let activeTab = initialTab;
    let kycProfiles = [];
    let guarantors = [];
    let kycPhotoDataUrl = "";
    const refresh = async () => {
        try {
            const res = await fetchKycAndGuarantors(uid);
            kycProfiles = res.kycProfiles;
            guarantors = res.guarantors;
        }
        catch (err) {
            showToast("KYC डेटा लोड चेतावणी: " + (err?.message || ""), "err");
        }
    };
    const renderInner = () => {
        const curSt = getState();
        const report = getUnifiedMonthReport();
        const hide = Boolean(curSt.ui?.hideAmounts);
        const activeBorrowers = (report.rows || []).filter(({ ledger }) => !ledger.isClosed);
        let bodyHtml = "";
        if (activeTab === "kyc") {
            const kycList = kycProfiles.length
                ? kycProfiles.map((k) => `
            <div class="meta-box row-between" style="margin-bottom:5px;">
              <div style="display:flex; align-items:center; gap:8px;">
                ${isSafeImageDataUrl(k.photoDataUrl) ? `<img src="${k.photoDataUrl}" alt="${esc(k.customerName)}" style="width:40px; height:40px; object-fit:cover; border-radius:8px; border:1px solid var(--border);" />` : ""}
                <div>
                  <strong>${esc(k.customerName)}</strong>
                  <span class="badge ${k.verificationStatus === "verified" ? "paid" : "partial"}">${esc(k.verificationStatus)} (${k.kycScore || 0}%)</span>
                  <div class="muted">PAN: ${esc(k.pan || "-")} • Masked ID: ${esc(k.maskedGovId || "-")} • ${esc(k.mobile || "-")}</div>
                  ${k.address ? `<div class="muted">${esc(k.address)}</div>` : ""}
                </div>
              </div>
              ${k.verificationStatus !== "verified" ? `<button type="button" class="xs success" data-kyc-verify="${esc(k.id)}">✓ Verify</button>` : ""}
            </div>
          `).join("")
                : `<div class="muted" style="text-align:center;padding:10px;">अजून कोणतेही KYC प्रोफाईल जतन केलेले नाही.</div>`;
            bodyHtml = `
        <form id="kcKycForm" class="card-box">
          <div class="b-block-title">ग्राहक KYC नोंदणी व पडताळणी (सुरक्षित Masked ID)</div>
          <div class="grid-2" style="margin-bottom:6px;">
            <div class="field"><label>ग्राहक नाव *</label><input id="kyName" type="text" required /></div>
            <div class="field"><label>मोबाईल</label><input id="kyMob" type="tel" /></div>
            <div class="field"><label>PAN क्रमांक</label><input id="kyPan" type="text" maxlength="10" placeholder="ABCDE1234F" /></div>
            <div class="field"><label>ओळखपत्र शेवटचे ४ अंक (Masked)</label><input id="kyMask4" type="text" maxlength="4" placeholder="फक्त शेवटचे 4 अंक" /></div>
          </div>
          <div class="field" style="margin-bottom:6px;"><label>पूर्ण पत्ता</label><input id="kyAddr" type="text" placeholder="घर क्र., गाव/शहर, पिनकोड" /></div>
          <div class="field" style="margin-bottom:6px;">
            <label>ग्राहक फोटो (पर्यायी — 600px WebP Auto-Compress)</label>
            <input id="kyPhotoInp" type="file" accept="image/*" style="font-size:0.74rem;" />
            <div id="kyPhotoStatus" class="muted" style="font-size:0.68rem;">${kycPhotoDataUrl ? "✅ फोटो कॉम्प्रेस करून तयार आहे." : ""}</div>
          </div>
          <button type="submit" class="success" style="width:100%;">✅ KYC प्रोफाईल सेव्ह करा</button>
        </form>
        <div class="b-block-title">जतन केलेले KYC प्रोफाईल्स (${kycProfiles.length})</div>
        ${kycList}
      `;
        }
        else if (activeTab === "guarantors") {
            const exposures = buildGuarantorExposureMap(guarantors, curSt.borrowers || []);
            const gList = exposures.length
                ? exposures.map((g) => `
            <div class="meta-box" style="margin-bottom:5px;">
              <div class="row-between">
                <strong>${esc(g.name)} <span class="badge">${g.linkedBorrowers.length} कर्जे</span></strong>
                <strong class="gold-text">${formatRupeesInr(g.totalGuaranteedPrincipal, hide)}</strong>
              </div>
              <div class="muted">${esc(g.mobile || "-")} • ${esc(g.occupation || "-")} • ${esc(g.address || "-")}</div>
            </div>
          `).join("")
                : `<div class="muted" style="text-align:center;padding:10px;">अजून कोणतेही स्वतंत्र जामीनदार प्रोफाईल नाही.</div>`;
            bodyHtml = `
        <form id="kcGuarForm" class="card-box">
          <div class="b-block-title">नवीन स्वतंत्र जामीनदार (Guarantor) प्रोफाईल</div>
          <div class="grid-2" style="margin-bottom:6px;">
            <div class="field"><label>जामीनदार नाव *</label><input id="grName" type="text" required /></div>
            <div class="field"><label>मोबाईल</label><input id="grMob" type="tel" /></div>
            <div class="field"><label>व्यवसाय / नोकरी</label><input id="grOcc" type="text" /></div>
            <div class="field"><label>पत्ता</label><input id="grAddr" type="text" /></div>
          </div>
          <button type="submit" class="success" style="width:100%;">✅ जामीनदार प्रोफाईल जतन करा</button>
        </form>
        <div class="b-block-title">स्वतंत्र जामीनदार व एकूण जबाबदारी (${exposures.length})</div>
        ${gList}
      `;
        }
        else {
            const bOpts = activeBorrowers.map(({ b }) => `<option value="${esc(b.id)}">${esc(b.name)}</option>`).join("");
            bodyHtml = `
        <div class="card-box">
          <div class="b-block-title">ग्राहक Read-Only Passbook Portal (Self-Service View)</div>
          <div class="field" style="margin-bottom:8px;">
            <label>ग्राहक निवडा</label>
            <select id="bpSelect">${bOpts || `<option value="">सक्रिय ग्राहक नाही</option>`}</select>
          </div>
          <div class="grid-2">
            <button type="button" id="bpPrintBtn" class="primary">🖨️ Passbook Portal प्रिंट / PDF</button>
            <button type="button" id="bpWaBtn" class="success">📲 WhatsApp पोर्टल स्टेटमेंट</button>
          </div>
        </div>
      `;
        }
        openModal("kycCrmModal", `
      <div class="modal-head">
        <h3>${svgIcon("shieldCheck", 16)} KYC, जामीनदार व ग्राहक पोर्टल (CRM)</h3>
        <button type="button" id="kcCloseBtn" class="sm">✕ बंद</button>
      </div>
      <div class="pill-strip">
        <button type="button" class="pill-btn ${activeTab === "kyc" ? "active" : ""}" data-kctab="kyc">KYC (${kycProfiles.length})</button>
        <button type="button" class="pill-btn ${activeTab === "guarantors" ? "active" : ""}" data-kctab="guarantors">जामीनदार (${guarantors.length})</button>
        <button type="button" class="pill-btn ${activeTab === "portal" ? "active" : ""}" data-kctab="portal">ग्राहक पोर्टल</button>
      </div>
      <div style="max-height:60vh;overflow-y:auto;">${bodyHtml}</div>
    `, {
            maxWidth: "560px",
            onAfterRender: (card) => {
                if (!card)
                    return;
                card.querySelector("#kcCloseBtn")?.addEventListener("click", () => closeModal("kycCrmModal"));
                card.querySelectorAll("[data-kctab]").forEach((btn) => {
                    btn.addEventListener("click", () => {
                        activeTab = btn.getAttribute("data-kctab") || "kyc";
                        renderInner();
                    });
                });
                card.querySelector("#kyPhotoInp")?.addEventListener("change", async (ev) => {
                    const file = ev.target.files?.[0];
                    const statEl = card.querySelector("#kyPhotoStatus");
                    if (!file) {
                        kycPhotoDataUrl = "";
                        if (statEl)
                            statEl.textContent = "";
                        return;
                    }
                    try {
                        if (statEl)
                            statEl.textContent = "⏳ फोटो कॉम्प्रेस होत आहे...";
                        kycPhotoDataUrl = await compressImageFileToDataUrl(file, { maxDim: 600, quality: 0.7, maxChars: 240000 });
                        if (statEl)
                            statEl.textContent = `✅ फोटो तयार आहे (${Math.round(kycPhotoDataUrl.length / 1024)} KB WebP).`;
                    }
                    catch (err) {
                        kycPhotoDataUrl = "";
                        if (statEl)
                            statEl.textContent = "❌ " + (err?.message || "फोटो कॉम्प्रेस एरर");
                    }
                });
                card.querySelector("#kcKycForm")?.addEventListener("submit", async (ev) => {
                    ev.preventDefault();
                    try {
                        await saveKycProfile(uid, {
                            customerName: card.querySelector("#kyName")?.value,
                            mobile: card.querySelector("#kyMob")?.value,
                            pan: card.querySelector("#kyPan")?.value,
                            maskedGovId: card.querySelector("#kyMask4")?.value,
                            address: card.querySelector("#kyAddr")?.value,
                            photoDataUrl: kycPhotoDataUrl
                        }, curSt.user?.email || "");
                        kycPhotoDataUrl = "";
                        showToast("✅ सुरक्षित KYC प्रोफाईल जतन झाले!", "ok");
                        await refresh();
                        renderInner();
                    }
                    catch (err) {
                        showToast("❌ " + (err?.message || "एरर"), "err");
                    }
                });
                card.querySelectorAll("[data-kyc-verify]").forEach((btn) => {
                    btn.addEventListener("click", async () => {
                        const hit = kycProfiles.find((x) => x.id === btn.getAttribute("data-kyc-verify"));
                        if (!hit)
                            return;
                        try {
                            const last4 = String(hit.maskedGovId || "").replace(/\D/g, "").slice(-4);
                            await saveKycProfile(uid, {
                                ...hit,
                                maskedGovId: last4,
                                verified: true,
                                verifiedBy: curSt.user?.email || uid
                            }, curSt.user?.email || "");
                            showToast("✅ KYC पडताळणी पूर्ण!", "ok");
                            await refresh();
                            renderInner();
                        }
                        catch (err) {
                            showToast("❌ " + (err?.message || "एरर"), "err");
                        }
                    });
                });
                card.querySelector("#kcGuarForm")?.addEventListener("submit", async (ev) => {
                    ev.preventDefault();
                    try {
                        await saveGuarantorProfile(uid, {
                            name: card.querySelector("#grName")?.value || "",
                            mobile: card.querySelector("#grMob")?.value,
                            occupation: card.querySelector("#grOcc")?.value,
                            address: card.querySelector("#grAddr")?.value
                        }, curSt.user?.email || "");
                        showToast("✅ जामीनदार प्रोफाईल सेव्ह झाले!", "ok");
                        await refresh();
                        renderInner();
                    }
                    catch (err) {
                        showToast("❌ " + (err?.message || "एरर"), "err");
                    }
                });
                const getSelectedPortal = () => {
                    const selId = card.querySelector("#bpSelect")?.value;
                    const hit = activeBorrowers.find(({ b }) => b.id === selId);
                    if (!hit)
                        return null;
                    return { hit, summary: buildBorrowerPortalSummary(hit.b, hit.ledger, curSt.profile?.bizName || "व्याज हिशोब वही") };
                };
                card.querySelector("#bpPrintBtn")?.addEventListener("click", () => {
                    const out = getSelectedPortal();
                    if (!out)
                        return;
                    const s = out.summary;
                    const qrUrl = generateQrSvgDataUrl(`VYAJ-PORTAL|${s.accountRef}|BAL:${s.totalPayable}|${s.generatedAt.slice(0, 10)}`);
                    const rows = s.recentPayments.map((p, i) => `<tr><td>${i + 1}</td><td>${esc(p.date)}</td><td>${esc(p.mode)}</td><td class="pw-num">₹${p.amount.toLocaleString("en-IN")}</td></tr>`).join("");
                    printPureWhiteA4(`
            <div class="pw-head">
              <div><div class="pw-title">${esc(s.businessName)} — ग्राहक पासबुक पोर्टल</div><div class="pw-sub">खाते: ${esc(s.customerName)} (${esc(s.accountRef)}) • ${esc(s.statusLabel)}</div></div>
              ${qrUrl ? `<img src="${qrUrl}" width="72" height="72" alt="Verify QR" />` : ""}
            </div>
            <div class="pw-kpi"><span>मुद्दल: ₹${s.principal.toLocaleString("en-IN")}</span><span>मासिक व्याज: ₹${s.monthlyInterest.toLocaleString("en-IN")}</span><span>एकूण देय बाकी: ₹${s.totalPayable.toLocaleString("en-IN")}</span></div>
            <table class="pw-tbl"><thead><tr><th>क्र.</th><th>दिनांक</th><th>माध्यम</th><th class="pw-num">जमा रक्कम</th></tr></thead><tbody>${rows || `<tr><td colspan="4">अजून नोंदी नाहीत.</td></tr>`}</tbody></table>
          `);
                });
                card.querySelector("#bpWaBtn")?.addEventListener("click", () => {
                    const out = getSelectedPortal();
                    if (!out)
                        return;
                    const s = out.summary;
                    const msg = [
                        `📘 *${s.businessName} — डिजिटल पासबुक*`,
                        `• ग्राहक: *${s.customerName}* (${s.accountRef})`,
                        `• मुद्दल: ₹${s.principal.toLocaleString("en-IN")}`,
                        `• मासिक व्याज: ₹${s.monthlyInterest.toLocaleString("en-IN")}`,
                        `• एकूण देय बाकी: *₹${s.totalPayable.toLocaleString("en-IN")}*`,
                        `• स्थिती: ${s.statusLabel}`
                    ].join("\n");
                    openWhatsApp(out.hit.b.mobile, msg);
                });
            }
        });
    };
    renderInner();
    await refresh();
    renderInner();
}
