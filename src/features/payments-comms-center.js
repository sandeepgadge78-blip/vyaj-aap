// Vyaj Hishob Vahi v4.0 - Payment Links/UPI AutoPay, Bank Statement CSV Importer, Webhooks, WhatsApp Cloud API, DLT SMS & Legal E-Sign (src-ts/features/payments-comms-center.ts)
// Layer: features (no direct Firestore imports)
import { getState, getUnifiedMonthReport } from "../core/store.js";
import { sha256Hex } from "../core/event-chain.js";
import { formatRupeesInr, getIstTodayIso } from "../core/ledger-v16.js";
import { collectMonthlyPayment } from "../data/borrowers-repo.js";
import { fetchCloudConfig, fetchWebhookEvents, callEnterpriseFunctionEndpoint } from "../data/cloud-config-repo.js";
import { esc, cleanMobile, openModal, closeModal, openWhatsApp, printPureWhiteA4, showToast } from "../ui/dom-utils.js";
import { buildSafeUpiUri, generateQrSvgDataUrl } from "../ui/qr-offline.js";
import { svgIcon } from "../ui/icons.js";
function parseBankStatementRows(csvText, activeRows) {
    const lines = String(csvText || "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const parsed = [];
    for (let i = 0; i < lines.length; i += 1) {
        const line = lines[i];
        if (i === 0 && /date|narration|credit|amount/i.test(line))
            continue;
        const cols = line.split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/).map((c) => c.replace(/^"|"$/g, "").trim());
        if (cols.length < 2)
            continue;
        const joined = cols.join(" ");
        const dateMatch = joined.match(/(\d{4}-\d{2}-\d{2}|\d{2}[-/]\d{2}[-/]\d{4})/);
        const nums = cols
            .map((c) => Number(c.replace(/[^0-9.]/g, "")))
            .filter((n) => Number.isFinite(n) && n >= 10 && n <= 100000000);
        const amount = nums.length ? nums[nums.length - 1] : 0;
        if (!(amount > 0))
            continue;
        const lower = joined.toLowerCase();
        const match = (activeRows || []).find(({ b, ledger }) => {
            const nameHit = Boolean(b.name) && lower.includes(String(b.name).toLowerCase().split(" ")[0]);
            const amtHit = Math.abs(Number(ledger.monthlyInterest || 0) - amount) <= 1
                || Math.abs(Number(ledger.totalPayable || 0) - amount) <= 1;
            return nameHit || amtHit;
        });
        parsed.push({
            rowNo: i + 1,
            date: dateMatch ? dateMatch[1] : getIstTodayIso(),
            narration: joined.slice(0, 90),
            amount,
            matchedBorrower: match ? match.b : null
        });
    }
    return parsed;
}
export async function openPaymentsCommsCenterModal(initialTab = "paylinks") {
    const st = getState();
    const uid = st.user?.uid;
    if (!uid)
        return;
    let activeTab = initialTab;
    let cfg = null;
    let webhooks = [];
    let parsedCsvRows = [];
    const refresh = async () => {
        try {
            [cfg, webhooks] = await Promise.all([fetchCloudConfig(uid), fetchWebhookEvents(uid)]);
        }
        catch { }
    };
    const renderInner = () => {
        const curSt = getState();
        const report = getUnifiedMonthReport();
        const hide = Boolean(curSt.ui?.hideAmounts);
        const pendingRows = (report.rows || []).filter(({ ledger }) => !ledger.isClosed && ledger.totalPayable > 0);
        const allActive = (report.rows || []).filter(({ ledger }) => !ledger.isClosed);
        const bOpts = allActive.map(({ b, ledger }) => `<option value="${esc(b.id)}">${esc(b.name)} (बाकी: ₹${ledger.totalPayable})</option>`).join("");
        let bodyHtml = "";
        if (activeTab === "paylinks") {
            const upiVpa = curSt.profile?.upiId || "";
            bodyHtml = `
        <div class="card-box">
          <div class="b-block-title">UPI Payment Link, Collect Request व UPI AutoPay / e-NACH</div>
          <div class="meta-box" style="margin-bottom:6px;">
            <div><strong>Gateway:</strong> ${esc(cfg?.paymentGateway || "upi_direct")} • <strong>UPI ID:</strong> ${esc(upiVpa || "प्रोफाईलमध्ये सेट करा")}</div>
            <div><strong>UPI AutoPay / e-NACH:</strong> ${cfg?.upiAutoPayEnabled ? "✅ सक्षम (Cloud Function तयार)" : "⚙️ Cloud Setup मध्ये Gateway Key जोडून सुरू करा"}</div>
          </div>
          <div class="grid-2" style="margin-bottom:6px;">
            <div class="field"><label>ग्राहक निवडा</label><select id="pcBorSel">${bOpts || `<option value="">ग्राहक नाही</option>`}</select></div>
            <div class="field"><label>रक्कम (₹)</label><input id="pcAmt" type="number" min="1" placeholder="आपोआप बाकी रक्कम" /></div>
          </div>
          <div class="grid-2">
            <button type="button" id="pcGenUpiBtn" class="success">📲 UPI Payment Link + QR पाठवा</button>
            <button type="button" id="pcGenNachBtn" class="primary">🔁 AutoPay / e-NACH विनंती</button>
          </div>
          <div id="pcQrOut" style="margin-top:8px;"></div>
        </div>
      `;
        }
        else if (activeTab === "bankcsv") {
            const rowsHtml = parsedCsvRows.length
                ? parsedCsvRows.map((r, idx) => `
            <div class="meta-box row-between" style="margin-bottom:5px;">
              <div>
                <strong>₹${r.amount.toLocaleString("en-IN")}</strong> • ${esc(r.date)}
                <div class="muted">${esc(r.narration)}</div>
                <div style="font-size:0.72rem;color:var(--accent-2);">${r.matchedBorrower ? `✅ संभाव्य जुळणी: ${esc(r.matchedBorrower.name)}` : "⚠️ मॅन्युअल निवड आवश्यक"}</div>
              </div>
              ${r.matchedBorrower ? `<button type="button" class="xs success" data-csv-post="${idx}">✓ जमा करा</button>` : ""}
            </div>
          `).join("")
                : `<div class="muted" style="text-align:center;padding:10px;">बँक स्टेटमेंट CSV फाईल अपलोड करा किंवा मजकूर पेस्ट करा.</div>`;
            bodyHtml = `
        <div class="card-box">
          <div class="b-block-title">बँक स्टेटमेंट (CSV / PDF मजकूर) इम्पोर्ट व ऑटो ताळमेळ</div>
          <div class="field" style="margin-bottom:6px;"><label>CSV फाईल निवडा</label><input id="pcCsvFile" type="file" accept=".csv,.txt" /></div>
          <div class="field" style="margin-bottom:6px;"><label>किंवा स्टेटमेंट ओळी पेस्ट करा (Date, Narration, Amount)</label><textarea id="pcCsvText" rows="3" placeholder="2026-12-05, UPI/Rajesh Patil/Ref123, 2000"></textarea></div>
          <button type="button" id="pcParseCsvBtn" class="primary" style="width:100%;">🔍 स्टेटमेंट तपासा व ग्राहक जुळवा</button>
        </div>
        <div class="b-block-title">ओळखलेल्या जमा नोंदी (${parsedCsvRows.length})</div>
        ${rowsHtml}
      `;
        }
        else if (activeTab === "webhooks") {
            const whList = webhooks.length
                ? webhooks.map((w) => `
            <div class="meta-box" style="margin-bottom:5px;">
              <div class="row-between"><strong>${esc(w.provider || "Webhook")} • ${formatRupeesInr(w.amount || 0, hide)}</strong><span class="badge paid">${esc(w.status || "received")}</span></div>
              <div class="muted">Ref: ${esc(w.referenceId || w.id)} • ${esc(w.receivedAt || "")}</div>
            </div>
          `).join("")
                : `<div class="muted" style="text-align:center;padding:10px;">अजून कोणतेही स्वयंचलित Webhook पेमेंट आलेले नाही.</div>`;
            bodyHtml = `
        <div class="card-box">
          <div class="b-block-title">स्वयंचलित Payment Webhook Endpoint (Google Cloud Functions)</div>
          <div class="meta-box" style="word-break:break-all;margin-bottom:6px;">
            <div class="muted">Razorpay / Cashfree मध्ये खालील Webhook URL पेस्ट करा:</div>
            <strong>${esc(cfg?.paymentWebhookUrl || "https://us-central1-hishob-4b548.cloudfunctions.net/paymentWebhook")}</strong>
          </div>
          <div class="muted">HMAC-SHA256 स्वाक्षरी पडताळणीनंतर पेमेंट थेट <code>webhookEvents</code> मध्ये नोंदवले जाते.</div>
        </div>
        <div class="b-block-title">आलेले Webhook इव्हेंट्स (${webhooks.length})</div>
        ${whList}
      `;
        }
        else if (activeTab === "comms") {
            bodyHtml = `
        <div class="card-box">
          <div class="b-block-title">WhatsApp Business Cloud API व भारतीय DLT SMS Gateway</div>
          <div class="meta-box" style="margin-bottom:8px;">
            <div><strong>WhatsApp Cloud Phone ID:</strong> ${esc(cfg?.whatsappCloudPhoneId || "सेट नाही (Cloud Setup मध्ये भरा)")}</div>
            <div><strong>Template:</strong> ${esc(cfg?.whatsappDefaultTemplate || "vyaj_due_reminder_mr")}</div>
            <div><strong>Indian DLT PE ID / Sender:</strong> ${esc(cfg?.smsDltPeId || "-")} / ${esc(cfg?.smsDltSenderId || "-")}</div>
          </div>
          <div class="muted" style="margin-bottom:8px;">थकीत ग्राहक: <strong>${pendingRows.length}</strong>. Cloud Functions द्वारे टेम्प्लेट संदेश सुरक्षितपणे पाठवता येतात (API टोकन सर्व्हर Secret Manager मध्ये राहते).</div>
          <div class="grid-2">
            <button type="button" id="pcTestWaApiBtn" class="success">💬 WhatsApp API टेस्ट पाठवा</button>
            <button type="button" id="pcTestSmsBtn" class="primary">📩 DLT SMS टेस्ट पाठवा</button>
          </div>
        </div>
      `;
        }
        else {
            bodyHtml = `
        <div class="card-box">
          <div class="b-block-title">E-Sign कर्ज करार (SHA-256 संमती हॅश) व कायदेशीर नोटीस Templates</div>
          <div class="grid-2" style="margin-bottom:6px;">
            <div class="field"><label>ग्राहक निवडा</label><select id="pcLegBor">${bOpts || `<option value="">ग्राहक नाही</option>`}</select></div>
            <div class="field"><label>दस्तऐवज प्रकार</label>
              <select id="pcLegType">
                <option value="agreement">E-Sign कर्ज करारनामा (Loan Agreement)</option>
                <option value="notice_friendly">नोटीस १: सौम्य थकबाकी स्मरणपत्र</option>
                <option value="notice_demand">नोटीस २: औपचारिक वसुली मागणी नोटीस (१५ दिवस)</option>
                <option value="notice_legal">नोटीस ३: अंतिम कायदेशीर पूर्व-सूचना</option>
              </select>
            </div>
          </div>
          <button type="button" id="pcGenLegalBtn" class="warn" style="width:100%;">📄 A4 प्रिंट / E-Sign दस्तऐवज तयार करा</button>
        </div>
      `;
        }
        openModal("paymentsCommsModal", `
      <div class="modal-head">
        <h3>${svgIcon("whatsapp", 16)} पेमेंट गेटवे, बँक ताळमेळ, WA/SMS व कायदेशीर नोटीस</h3>
        <button type="button" id="pcCloseBtn" class="sm">✕ बंद</button>
      </div>
      <div class="pill-strip">
        <button type="button" class="pill-btn ${activeTab === "paylinks" ? "active" : ""}" data-pctab="paylinks">UPI/AutoPay</button>
        <button type="button" class="pill-btn ${activeTab === "bankcsv" ? "active" : ""}" data-pctab="bankcsv">बँक CSV</button>
        <button type="button" class="pill-btn ${activeTab === "webhooks" ? "active" : ""}" data-pctab="webhooks">Webhooks</button>
        <button type="button" class="pill-btn ${activeTab === "comms" ? "active" : ""}" data-pctab="comms">WA/DLT SMS</button>
        <button type="button" class="pill-btn ${activeTab === "legal" ? "active" : ""}" data-pctab="legal">E-Sign/नोटीस</button>
      </div>
      <div style="max-height:62vh;overflow-y:auto;">${bodyHtml}</div>
    `, {
            maxWidth: "590px",
            onAfterRender: (card) => {
                if (!card)
                    return;
                card.querySelector("#pcCloseBtn")?.addEventListener("click", () => closeModal("paymentsCommsModal"));
                card.querySelectorAll("[data-pctab]").forEach((btn) => {
                    btn.addEventListener("click", () => {
                        activeTab = btn.getAttribute("data-pctab") || "paylinks";
                        renderInner();
                    });
                });
                card.querySelector("#pcGenUpiBtn")?.addEventListener("click", () => {
                    const hit = allActive.find(({ b }) => b.id === card.querySelector("#pcBorSel")?.value);
                    if (!hit)
                        return;
                    const vpa = curSt.profile?.upiId || "";
                    if (!vpa) {
                        showToast("प्रोफाईलमध्ये तुमचा UPI ID सेव्ह करा.", "err");
                        return;
                    }
                    const amt = Number(card.querySelector("#pcAmt")?.value || hit.ledger.totalPayable || hit.ledger.monthlyInterest || 0);
                    const upiUri = buildSafeUpiUri({
                        upiId: vpa,
                        payeeName: curSt.profile?.bizName || "Vyaj",
                        amount: amt,
                        note: `Vyaj ${hit.b.name || ""}`
                    });
                    if (!upiUri) {
                        showToast("वैध UPI ID आणि रक्कम तपासा.", "err");
                        return;
                    }
                    const qr = generateQrSvgDataUrl(upiUri);
                    const box = card.querySelector("#pcQrOut");
                    if (box) {
                        box.innerHTML = `<div class="meta-box" style="text-align:center;">${qr ? `<img src="${qr}" width="150" height="150" alt="UPI QR" />` : ""}<div class="muted" style="word-break:break-all;margin-top:4px;">${esc(upiUri)}</div></div>`;
                    }
                    openWhatsApp(hit.b.mobile, `नमस्कार ${hit.b.name},\nकृपया ₹${amt.toLocaleString("en-IN")} खालील UPI लिंकवर जमा करा:\n${upiUri}`);
                });
                card.querySelector("#pcGenNachBtn")?.addEventListener("click", () => {
                    const hit = allActive.find(({ b }) => b.id === card.querySelector("#pcBorSel")?.value);
                    if (!hit)
                        return;
                    const msg = `नमस्कार ${hit.b.name},\nदरमहा ₹${hit.ledger.monthlyInterest.toLocaleString("en-IN")} स्वयंचलित UPI AutoPay / e-NACH नोंदणीसाठी संमती द्या.`;
                    openWhatsApp(hit.b.mobile, msg);
                    showToast("🔁 AutoPay संमती संदेश उघडला!", "ok");
                });
                card.querySelector("#pcCsvFile")?.addEventListener("change", (ev) => {
                    const file = ev.target?.files?.[0];
                    if (!file)
                        return;
                    const reader = new FileReader();
                    reader.onload = () => {
                        const ta = card.querySelector("#pcCsvText");
                        if (ta)
                            ta.value = String(reader.result || "");
                    };
                    reader.readAsText(file);
                });
                card.querySelector("#pcParseCsvBtn")?.addEventListener("click", () => {
                    const txt = card.querySelector("#pcCsvText")?.value || "";
                    parsedCsvRows = parseBankStatementRows(txt, allActive);
                    showToast(`🔍 ${parsedCsvRows.length} जमा नोंदी ओळखल्या!`, parsedCsvRows.length ? "ok" : "err");
                    renderInner();
                });
                card.querySelectorAll("[data-csv-post]").forEach((btn) => {
                    btn.addEventListener("click", async () => {
                        const r = parsedCsvRows[Number(btn.getAttribute("data-csv-post"))];
                        if (!r?.matchedBorrower)
                            return;
                        try {
                            await collectMonthlyPayment(uid, r.matchedBorrower, {
                                ym: report.ym,
                                amount: r.amount,
                                mode: "Bank",
                                recordedAt: /^\d{4}-\d{2}-\d{2}$/.test(r.date) ? `${r.date}T12:00:00.000Z` : undefined,
                                userEmail: curSt.user?.email || ""
                            });
                            showToast(`✅ ${r.matchedBorrower.name}: ₹${r.amount} बँक ताळमेळ जमा!`, "ok");
                        }
                        catch (err) {
                            showToast("❌ " + (err?.message || "एरर"), "err");
                        }
                    });
                });
                card.querySelector("#pcTestWaApiBtn")?.addEventListener("click", async (ev) => {
                    const btn = ev.currentTarget;
                    if (!cfg?.gcpFunctionsBaseUrl || !cfg?.whatsappCloudPhoneId) {
                        showToast("आधी Cloud Setup मध्ये WhatsApp Cloud Phone ID व Cloud Functions URL सेट करा.", "err");
                        return;
                    }
                    const hit = allActive[0];
                    const mobile = cleanMobile(curSt.profile?.selfWaNumber || hit?.b?.mobile || "");
                    if (mobile.length < 10) {
                        showToast("चाचणीसाठी प्रोफाईलमध्ये स्वतःचा १०-अंकी WhatsApp नंबर सेव्ह करा.", "err");
                        return;
                    }
                    if (btn)
                        btn.disabled = true;
                    try {
                        const res = await callEnterpriseFunctionEndpoint(cfg.gcpFunctionsBaseUrl, "sendWhatsAppTemplate", {
                            toMobile: mobile,
                            templateName: cfg.whatsappDefaultTemplate || "vyaj_due_reminder_mr",
                            params: [curSt.profile?.bizName || "Vyaj", "100"]
                        });
                        showToast(res.ok ? "✅ WhatsApp Cloud API चाचणी मेसेज पाठवला!" : `⚠️ ${res.message}`, res.ok ? "ok" : "err", 4200);
                    }
                    finally {
                        if (btn)
                            btn.disabled = false;
                    }
                });
                card.querySelector("#pcTestSmsBtn")?.addEventListener("click", async (ev) => {
                    const btn = ev.currentTarget;
                    if (!cfg?.gcpFunctionsBaseUrl || !cfg?.smsDltPeId || !cfg?.smsDltTemplateId) {
                        showToast("आधी Cloud Setup मध्ये Functions URL, DLT PE ID व Template ID सेव्ह करा.", "err");
                        return;
                    }
                    const hit = allActive[0];
                    const mobile = cleanMobile(curSt.profile?.mobile || curSt.profile?.selfWaNumber || hit?.b?.mobile || "");
                    if (mobile.length < 10) {
                        showToast("चाचणीसाठी प्रोफाईलमध्ये वैध १०-अंकी मोबाईल नंबर सेव्ह करा.", "err");
                        return;
                    }
                    if (btn)
                        btn.disabled = true;
                    try {
                        const res = await callEnterpriseFunctionEndpoint(cfg.gcpFunctionsBaseUrl, "sendDltSms", {
                            toMobile: mobile,
                            peId: cfg.smsDltPeId,
                            senderId: cfg.smsDltSenderId || "VYAJHB",
                            templateId: cfg.smsDltTemplateId,
                            text: "Vyaj Hishob Vahi DLT Test"
                        });
                        showToast(res.ok ? "✅ DLT SMS चाचणी संदेश पाठवला!" : `⚠️ ${res.message}`, res.ok ? "ok" : "err", 4200);
                    }
                    finally {
                        if (btn)
                            btn.disabled = false;
                    }
                });
                card.querySelector("#pcGenLegalBtn")?.addEventListener("click", async () => {
                    const hit = allActive.find(({ b }) => b.id === card.querySelector("#pcLegBor")?.value);
                    if (!hit)
                        return;
                    const docType = (card.querySelector("#pcLegType")?.value || "agreement");
                    const biz = curSt.profile?.bizName || "व्याज हिशोब वही";
                    const owner = curSt.profile?.ownerName || "अधिकृत मालक";
                    const today = getIstTodayIso();
                    const consentHash = await sha256Hex(`${biz}|${hit.b.id}|${hit.ledger.principal}|${hit.ledger.totalPayable}|${today}|${docType}`);
                    const titles = {
                        agreement: "ई-स्वाक्षरी कर्ज करारनामा (Digital Loan Agreement)",
                        notice_friendly: "थकबाकी सौम्य स्मरणपत्र नोटीस",
                        notice_demand: "औपचारिक वसुली मागणी नोटीस (१५ दिवसांची मुदत)",
                        notice_legal: "अंतिम कायदेशीर पूर्व-सूचना (Final Legal Pre-Notice)"
                    };
                    const bodyMap = {
                        agreement: `आम्ही खालील सही करणारे कर्जदार <b>${esc(hit.b.name)}</b> यांनी <b>${esc(biz)}</b> यांच्याकडून मुद्दल रक्कम <b>₹${hit.ledger.principal.toLocaleString("en-IN")}</b> व्याजदर <b>${esc(hit.b.rate || 0)}%</b> प्रमाणे स्वीकारली आहे व दरमहा नियमित परतफेड करण्याचे मान्य केले आहे.`,
                        notice_friendly: `प्रिय <b>${esc(hit.b.name)}</b>, आपल्या खात्यावर सध्या एकूण <b>₹${hit.ledger.totalPayable.toLocaleString("en-IN")}</b> थकीत आहे. कृपया ७ दिवसांत रक्कम जमा करून सहकार्य करावे.`,
                        notice_demand: `आपणास औपचारिकरित्या कळविण्यात येते की, आपल्या खात्यावरील थकीत रक्कम <b>₹${hit.ledger.totalPayable.toLocaleString("en-IN")}</b> (मुद्दल ₹${hit.ledger.principal.toLocaleString("en-IN")}) ही नोटीस मिळाल्यापासून १५ दिवसांच्या आत जमा करावी.`,
                        notice_legal: `वारंवार स्मरण करूनही आपली थकीत रक्कम <b>₹${hit.ledger.totalPayable.toLocaleString("en-IN")}</b> जमा न झाल्याने, ७ दिवसांत पूर्ण सेटलमेंट न झाल्यास कायदेशीर वसुली कार्यवाही सुरू केली जाईल.`
                    };
                    printPureWhiteA4(`
            <div class="pw-head"><div><div class="pw-title">${esc(titles[docType])}</div><div class="pw-sub">${esc(biz)} • दिनांक: ${esc(today)}</div></div></div>
            <p style="font-size:12px;line-height:1.7;">${bodyMap[docType]}</p>
            <div class="pw-kpi"><span>कर्जदार: ${esc(hit.b.name)}</span><span>मुद्दल: ₹${hit.ledger.principal.toLocaleString("en-IN")}</span><span>थकीत: ₹${hit.ledger.totalPayable.toLocaleString("en-IN")}</span></div>
            <div class="pw-sub" style="margin-top:12px;word-break:break-all;"><strong>Digital E-Sign Integrity SHA-256 Hash:</strong> ${esc(consentHash)}</div>
            <div style="display:flex;justify-content:space-between;margin-top:40px;font-size:11px;">
              <div>_________________________<br/>कर्जदार स्वाक्षरी (${esc(hit.b.name)})</div>
              <div>_________________________<br/>अधिकृत स्वाक्षरी (${esc(owner)})</div>
            </div>
          `);
                });
            }
        });
    };
    renderInner();
    await refresh();
    renderInner();
}
