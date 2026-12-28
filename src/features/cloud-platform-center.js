import { getState, getUnifiedMonthReport } from "../core/store.js";
import { getLanguage, setLanguage, SUPPORTED_LANGUAGES } from "../core/i18n.js";
import { fetchCloudConfig, saveCloudConfig, probeGoogleCloudHealth, readCachedCloudConfig } from "../data/cloud-config-repo.js";
import { requestGoogleDriveAccessToken, getCachedDriveToken, uploadEncryptedBackupToDrive, uploadBinaryReportToDrive, listDriveBackups, downloadAndDecryptDriveBackup } from "../data/gdrive-backup.js";
import { buildMultiSheetXlsxBytes } from "./xlsx-exporter.js";
import { esc, openConfirmDialog, openModal, openPromptDialog, closeModal, showToast } from "../ui/dom-utils.js";
import { svgIcon } from "../ui/icons.js";
export async function openCloudPlatformCenterModal(initialTab = "cloud") {
    const st = getState();
    const uid = st.user?.uid;
    if (!uid)
        return;
    let activeTab = initialTab;
    let cfg = readCachedCloudConfig(uid);
    let cloudProbe = null;
    let driveFiles = [];
    const refresh = async () => {
        try {
            cfg = await fetchCloudConfig(uid);
        }
        catch { }
    };
    const renderInner = () => {
        const curSt = getState();
        const curLang = getLanguage();
        const driveConnected = Boolean(getCachedDriveToken());
        let bodyHtml = "";
        if (activeTab === "cloud") {
            bodyHtml = `
        <div class="meta-box" style="margin-bottom:8px;">
          <div><strong>1. Firebase (Auth + Firestore):</strong> ✅ जोडलेले आहे (Project: <code>${esc(cfg.firebaseProjectId)}</code>)</div>
          <div><strong>2. Google Drive API (OAuth 2.0):</strong> ${cfg.googleDriveClientId ? "✅ Client ID सेट आहे" : "⚙️ खाली Google OAuth Client ID पेस्ट करा"}</div>
          <div><strong>3. Google Cloud Functions / App Check:</strong> ${cloudProbe ? (cloudProbe.ok ? `✅ ${esc(cloudProbe.message)}` : `⚠️ ${esc(cloudProbe.message)}`) : "🔍 खाली 'कनेक्शन तपासा' क्लिक करा"}</div>
        </div>
        <form id="cpCloudForm" class="card-box">
          <div class="b-block-title">Google Drive, Google Cloud, Payment & Comms कॉन्फिगरेशन</div>
          <div class="field" style="margin-bottom:6px;">
            <label>Google Drive OAuth 2.0 Web Client ID (Google Cloud Console मधून)</label>
            <input id="cpDriveCid" type="text" value="${esc(cfg.googleDriveClientId || "")}" placeholder="xxxxx.apps.googleusercontent.com" />
          </div>
          <div class="grid-2" style="margin-bottom:6px;">
            <div class="field"><label>Google Cloud Region</label><input id="cpRegion" type="text" value="${esc(cfg.gcpRegion || "us-central1")}" /></div>
            <div class="field"><label>Cloud Functions Base URL</label><input id="cpFnUrl" type="url" value="${esc(cfg.gcpFunctionsBaseUrl || "")}" /></div>
            <div class="field"><label>Firebase App Check Site Key</label><input id="cpAppCheck" type="text" value="${esc(cfg.firebaseAppCheckSiteKey || "")}" placeholder="reCAPTCHA v3 site key" /></div>
            <div class="field"><label>Payment Gateway</label>
              <select id="cpPg">
                <option value="upi_direct" ${cfg.paymentGateway === "upi_direct" ? "selected" : ""}>UPI Direct</option>
                <option value="razorpay" ${cfg.paymentGateway === "razorpay" ? "selected" : ""}>Razorpay (Links + AutoPay)</option>
                <option value="cashfree" ${cfg.paymentGateway === "cashfree" ? "selected" : ""}>Cashfree</option>
              </select>
            </div>
            <div class="field"><label>WhatsApp Cloud Phone ID</label><input id="cpWaId" type="text" value="${esc(cfg.whatsappCloudPhoneId || "")}" /></div>
            <div class="field"><label>Indian DLT PE ID</label><input id="cpDltPe" type="text" value="${esc(cfg.smsDltPeId || "")}" /></div>
            <div class="field"><label>DLT Sender ID</label><input id="cpDltSnd" type="text" value="${esc(cfg.smsDltSenderId || "")}" placeholder="VYAJHI" /></div>
            <div class="field"><label>DLT Template ID</label><input id="cpDltTpl" type="text" value="${esc(cfg.smsDltTemplateId || "")}" /></div>
          </div>
          <div class="grid-2">
            <button type="submit" class="success">✅ सेटअप सेव्ह करा</button>
            <button type="button" id="cpProbeBtn" class="primary">🔍 Google Cloud कनेक्शन तपासा</button>
          </div>
        </form>
      `;
        }
        else if (activeTab === "drive") {
            const fList = driveFiles.length
                ? driveFiles.map((f) => {
                    const fname = String(f.name || "");
                    const isEncryptedBkp = /\.(vyajbkp\.json|vyajenc)$/i.test(fname);
                    return `<div class="meta-box row-between" style="margin-bottom:4px;gap:6px;">
              <div style="min-width:0;flex:1;"><div>📄 ${esc(fname)}</div><div class="muted" style="font-size:0.7rem;">${esc(String(f.createdTime || "").slice(0, 10))}</div></div>
              ${isEncryptedBkp ? `<button type="button" class="xs primary" data-gd-restore="${esc(f.id)}" data-gd-name="${esc(fname)}">♻️ रिस्टोअर</button>` : ""}
            </div>`;
                }).join("")
                : `<div class="muted" style="text-align:center;padding:8px;">Google Drive कनेक्ट केल्यावर बॅकअप फाईल्स येथे दिसतील.</div>`;
            bodyHtml = `
        <div class="card-box">
          <div class="b-block-title">Google Drive थेट कनेक्शन (3-Tier Encrypted Backup + Monthly Excel)</div>
          <div class="meta-box" style="margin-bottom:8px;">स्थिती: <strong>${driveConnected ? "✅ Google Drive कनेक्टेड आहे" : "🔌 कनेक्ट केलेले नाही"}</strong></div>
          <div class="field" style="margin-bottom:6px;"><label>बॅकअप एन्क्रिप्शन पासवर्ड (किमान ६ अक्षरे)</label><input id="gdPass" type="password" placeholder="AES-256-GCM पासवर्ड" /></div>
          <div class="grid-2" style="margin-bottom:6px;">
            <button type="button" id="gdConnectBtn" class="primary">🔑 Google Drive कनेक्ट करा</button>
            <button type="button" id="gdBackupBtn" class="success">☁️ Encrypted बॅकअप अपलोड</button>
          </div>
          <button type="button" id="gdExcelBtn" class="warn" style="width:100%;">📊 चालू महिन्याची Excel (.xlsx) थेट Drive वर सेव्ह करा</button>
        </div>
        <div class="b-block-title">Google Drive फोल्डरमधील बॅकअप्स (${driveFiles.length})</div>
        ${fList}
      `;
        }
        else if (activeTab === "platform") {
            const langBtns = Object.values(SUPPORTED_LANGUAGES).map((l) => `
        <button type="button" class="pill-btn ${curLang === l.code ? "active" : ""}" data-set-lang="${esc(l.code)}">${esc(l.label)}</button>
      `).join("");
            bodyHtml = `
        <div class="card-box">
          <div class="b-block-title">भाषा निवडा (Marathi / English / Hindi)</div>
          <div class="pill-strip">${langBtns}</div>
          <div class="muted">टीप: सध्या संपूर्ण अ‍ॅप मुख्यतः मराठी भाषेत आहे; ही निवड प्राधान्य म्हणून सेव्ह केली जाते.</div>
        </div>
        <div class="card-box">
          <div class="b-block-title">Play Store (Android TWA) व iOS App सज्जता</div>
          <div class="meta-box">
            <div>✅ <strong>Android Play Store (TWA):</strong> <code>.well-known/assetlinks.json</code> व PWA Manifest Shortcuts तयार आहेत. PWABuilder मधून AAB/APK पॅकेज करून Play Console SHA-256 जोडा.</div>
            <div style="margin-top:5px;">✅ <strong>iOS (iPhone / iPad):</strong> Apple Web App Meta Tags व Standalone Display जोडले आहे (Safari → Share → Add to Home Screen).</div>
          </div>
        </div>
      `;
        }
        else {
            const plans = [
                { id: "free", name: "Free Starter", price: "₹0/महिना", desc: "१ शाखा • १ युजर • बेसिक लेजर" },
                { id: "pro", name: "Business Pro", price: "₹499/महिना", desc: "१ शाखा • ५ टीम सदस्य • Google Drive + Tally" },
                { id: "enterprise_360", name: "Enterprise 360", price: "₹1,499/महिना", desc: "१० शाखा • २५ टीम • सर्व कर्ज उत्पादने + NPA" },
                { id: "multi_branch", name: "Multi-Branch NBFC", price: "₹3,999/महिना", desc: "अमर्याद शाखा • Custom Domain • WhatsApp/DLT API" }
            ];
            bodyHtml = `
        <div class="b-block-title">SaaS Subscription Billing व Tenant Admin Console</div>
        <div class="meta-box" style="margin-bottom:8px;">सध्याचा प्लॅन: <strong class="gold-text">${esc(cfg.saasPlan || "enterprise_360")}</strong> • कमाल शाखा: ${cfg.maxBranches || 10} • कमाल टीम: ${cfg.maxTeamMembers || 25}</div>
        ${plans.map((p) => `
          <div class="meta-box row-between" style="margin-bottom:5px;">
            <div><strong>${esc(p.name)} (${esc(p.price)})</strong><div class="muted">${esc(p.desc)}</div></div>
            <button type="button" class="xs ${cfg.saasPlan === p.id ? "success" : "primary"}" data-plan-set="${esc(p.id)}">${cfg.saasPlan === p.id ? "सक्रिय" : "निवडा"}</button>
          </div>
        `).join("")}
      `;
        }
        openModal("cloudPlatformModal", `
      <div class="modal-head">
        <h3>${svgIcon("cloud", 16)} Cloud Setup (Firebase • Drive • GCP), भाषा व SaaS</h3>
        <button type="button" id="cpCloseBtn" class="sm">✕ बंद</button>
      </div>
      <div class="pill-strip">
        <button type="button" class="pill-btn ${activeTab === "cloud" ? "active" : ""}" data-cptab="cloud">Cloud Setup</button>
        <button type="button" class="pill-btn ${activeTab === "drive" ? "active" : ""}" data-cptab="drive">Google Drive</button>
        <button type="button" class="pill-btn ${activeTab === "platform" ? "active" : ""}" data-cptab="platform">भाषा/Apps</button>
        <button type="button" class="pill-btn ${activeTab === "saas" ? "active" : ""}" data-cptab="saas">SaaS Admin</button>
      </div>
      <div style="max-height:62vh;overflow-y:auto;">${bodyHtml}</div>
    `, {
            maxWidth: "590px",
            onAfterRender: (card) => {
                if (!card)
                    return;
                card.querySelector("#cpCloseBtn")?.addEventListener("click", () => closeModal("cloudPlatformModal"));
                card.querySelectorAll("[data-cptab]").forEach((btn) => {
                    btn.addEventListener("click", () => {
                        activeTab = btn.getAttribute("data-cptab") || "cloud";
                        renderInner();
                    });
                });
                card.querySelector("#cpCloudForm")?.addEventListener("submit", async (ev) => {
                    ev.preventDefault();
                    try {
                        const fnBase = String(card.querySelector("#cpFnUrl")?.value || "").replace(/\/+$/, "");
                        cfg = await saveCloudConfig(uid, {
                            googleDriveClientId: String(card.querySelector("#cpDriveCid")?.value || "").trim(),
                            gcpRegion: String(card.querySelector("#cpRegion")?.value || "us-central1").trim(),
                            gcpFunctionsBaseUrl: fnBase,
                            paymentWebhookUrl: fnBase ? `${fnBase}/paymentWebhook` : cfg.paymentWebhookUrl,
                            firebaseAppCheckSiteKey: String(card.querySelector("#cpAppCheck")?.value || "").trim(),
                            paymentGateway: card.querySelector("#cpPg")?.value || "upi_direct",
                            whatsappCloudPhoneId: String(card.querySelector("#cpWaId")?.value || "").trim(),
                            smsDltPeId: String(card.querySelector("#cpDltPe")?.value || "").trim(),
                            smsDltSenderId: String(card.querySelector("#cpDltSnd")?.value || "").trim(),
                            smsDltTemplateId: String(card.querySelector("#cpDltTpl")?.value || "").trim()
                        }, curSt.user?.email || "");
                        showToast("✅ Firebase / Drive / Google Cloud सेटअप सेव्ह झाला!", "ok");
                        renderInner();
                    }
                    catch (err) {
                        showToast("❌ " + (err?.message || "एरर"), "err");
                    }
                });
                card.querySelector("#cpProbeBtn")?.addEventListener("click", async () => {
                    const url = card.querySelector("#cpFnUrl")?.value || cfg.gcpFunctionsBaseUrl;
                    cloudProbe = await probeGoogleCloudHealth(url);
                    showToast(cloudProbe.message, cloudProbe.ok ? "ok" : "err");
                    renderInner();
                });
                card.querySelector("#gdConnectBtn")?.addEventListener("click", async () => {
                    try {
                        const token = await requestGoogleDriveAccessToken(cfg.googleDriveClientId);
                        driveFiles = await listDriveBackups(token);
                        showToast("✅ Google Drive यशस्वीरित्या कनेक्ट झाले!", "ok");
                        renderInner();
                    }
                    catch (err) {
                        showToast("❌ " + (err?.message || "एरर"), "err");
                    }
                });
                card.querySelector("#gdBackupBtn")?.addEventListener("click", async () => {
                    try {
                        const pass = card.querySelector("#gdPass")?.value || "";
                        const token = getCachedDriveToken() || await requestGoogleDriveAccessToken(cfg.googleDriveClientId);
                        const uploaded = await uploadEncryptedBackupToDrive({ uid, accessToken: token, passphrase: pass, tier: "daily" });
                        driveFiles = await listDriveBackups(token);
                        showToast(`☁️ Drive बॅकअप पूर्ण: ${uploaded.name}`, "ok");
                        renderInner();
                    }
                    catch (err) {
                        showToast("❌ " + (err?.message || "एरर"), "err");
                    }
                });
                card.querySelector("#gdExcelBtn")?.addEventListener("click", async () => {
                    try {
                        const token = getCachedDriveToken() || await requestGoogleDriveAccessToken(cfg.googleDriveClientId);
                        const report = getUnifiedMonthReport();
                        const rows = [["ग्राहक", "मुद्दल", "मासिक व्याज", "जमा", "बाकी"]];
                        (report.rows || []).forEach(({ b, ledger }) => {
                            rows.push([b.name || "", ledger.principal, ledger.monthlyInterest, ledger.collectedInMonth, ledger.totalPayable]);
                        });
                        const bytes = buildMultiSheetXlsxBytes([{ name: "Monthly_Report", rows }]);
                        const res = await uploadBinaryReportToDrive({
                            accessToken: token,
                            fileName: `vyaj-report-${report.ym}.xlsx`,
                            mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                            bytes
                        });
                        driveFiles = await listDriveBackups(token);
                        showToast(`📊 Excel Drive वर सेव्ह झाली: ${res.name}`, "ok");
                        renderInner();
                    }
                    catch (err) {
                        showToast("❌ " + (err?.message || "एरर"), "err");
                    }
                });
                card.querySelectorAll("[data-gd-restore]").forEach((btn) => {
                    btn.addEventListener("click", async () => {
                        const fileId = btn.getAttribute("data-gd-restore") || "";
                        const fileName = btn.getAttribute("data-gd-name") || "Drive Backup";
                        if (!fileId)
                            return;
                        try {
                            const passInput = card.querySelector("#gdPass")?.value?.trim() || "";
                            let pass = passInput;
                            if (!pass) {
                                const pr = await openPromptDialog({
                                    title: "Google Drive बॅकअप पासकी",
                                    message: `"${fileName}" डिक्रिप्ट करण्यासाठी पासवर्ड टाका:`,
                                    placeholder: "AES-256-GCM पासकी"
                                });
                                if (!pr)
                                    return;
                                pass = String(pr.value || "").trim();
                            }
                            if (!pass)
                                return;
                            const token = getCachedDriveToken() || await requestGoogleDriveAccessToken(cfg.googleDriveClientId);
                            showToast("☁️ Drive बॅकअप डाउनलोड व डिक्रिप्ट होत आहे...", "info");
                            const payload = await downloadAndDecryptDriveBackup({ fileId, accessToken: token, passphrase: pass });
                            const ok = await openConfirmDialog({
                                title: "Google Drive रिस्टोअर खात्री",
                                message: `"${fileName}" मधून खातेवही रिस्टोअर करायची का? सध्याचा क्लाउड डेटा या बॅकअपप्रमाणे अपडेट होईल.`,
                                confirmText: "होय, रिस्टोअर करा",
                                cancelText: "रद्द करा",
                                danger: true
                            });
                            if (!ok)
                                return;
                            const { restoreFromPayload } = await import("../data/backup-vault.js");
                            await restoreFromPayload(uid, payload, curSt.user?.email || "", async () => true);
                            showToast("✅ Google Drive मधून डेटा यशस्वीरित्या रिस्टोअर झाला!", "ok");
                        }
                        catch (err) {
                            showToast("❌ Drive रिस्टोअर अयशस्वी: " + (err?.message || "पासकी किंवा कनेक्शन तपासा"), "err");
                        }
                    });
                });
                card.querySelectorAll("[data-set-lang]").forEach((btn) => {
                    btn.addEventListener("click", () => {
                        const code = (btn.getAttribute("data-set-lang") || "mr");
                        setLanguage(code);
                        showToast(`🌐 भाषा बदलली: ${SUPPORTED_LANGUAGES[code]?.label || code}`, "ok");
                        renderInner();
                    });
                });
                card.querySelectorAll("[data-plan-set]").forEach((btn) => {
                    btn.addEventListener("click", async () => {
                        const planId = btn.getAttribute("data-plan-set") || "enterprise_360";
                        const planLimits = {
                            free: { maxBranches: 1, maxTeamMembers: 1 },
                            pro: { maxBranches: 1, maxTeamMembers: 5 },
                            enterprise_360: { maxBranches: 10, maxTeamMembers: 25 },
                            multi_branch: { maxBranches: 100, maxTeamMembers: 250 }
                        };
                        const limits = planLimits[planId] || { maxBranches: 10, maxTeamMembers: 25 };
                        try {
                            cfg = await saveCloudConfig(uid, { saasPlan: planId, ...limits }, curSt.user?.email || "");
                            showToast(`✅ SaaS प्लॅन अपडेट: ${planId}`, "ok");
                            renderInner();
                        }
                        catch (err) {
                            showToast("❌ " + (err?.message || "एरर"), "err");
                        }
                    });
                });
            }
        });
    };
    renderInner();
    await refresh();
    renderInner();
}
