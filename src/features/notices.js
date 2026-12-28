import { getState, subscribeStore, isDemoSandboxActive } from "../core/store.js";
import { getIstTodayIso, computeBorrowerLedger, toPaise, formatPaiseInr as money } from "../core/ledger-v16.js";
import { noticeKey, requireAccount } from "../data/account-image.js";
import { encryptBackupPayload, decryptBackupPayload, loadLatestCloudBackup } from "../data/backup-vault.js";
import { closeModal, openConfirmDialog, openModal, showToast, esc, printPureWhiteA4 } from "../ui/dom-utils.js";
import { getSavedLenderStamp, getSavedLenderSignature, renderLenderSealAndSignMarkup } from "../ui/lender-stamp.js";
import { isPinEnabled, isUnlockedInSession } from "./security-pin.js";
import { createPrintDraft } from "./vachan-print.js";
import { advocateKeys, claim, copyTypes, dates, documentHtml, keys, labels, plusDays, problem, specific, titles, warnings } from "./notice-law.js";
const statuses = ["मसुदा", "पाठवली", "प्राप्त", "परत आली", "उत्तर आले", "भरणा पूर्ण", "दावा विचाराधीन"];
const tracking = ["tracking", "sent", "delivered", "received", "remark"];
const id = "noticeModal";
const button = (action, label, primary = false) => `<button type="button" data-do="${esc(action)}" class="${primary ? "primary" : ""}">${esc(label)}</button>`;
const row = (content) => '<div class="noticeRow">' + content + "</div>";
const info = (message) => '<div class="noticeInfo">' + esc(message) + "</div>";
const block = (title, html) => "<fieldset><legend>" + esc(title) + '</legend><div class="noticeGrid">' + html + "</div></fieldset>";
const options = (items, current) => Object.entries(items).map(([k, v]) => `<option value="${esc(k)}" ${current === k ? "selected" : ""}>${esc(v)}</option>`).join("");
const amount = (p) => money(p).replace(/[₹,]/g, "");
const limit = 1800000;
function deadline(d) {
    if (!d.delivered || (d.kind === "cheque" && d.variant === "A"))
        return "";
    return plusDays(d.delivered, d.kind === "cheque" ? 15 : Number(d.days || 15));
}
function trackingProblem(d) {
    if (d.received && (!/^\d{1,14}(?:\.\d\d?)?$/.test(d.received) || (claim(d) > 0n && toPaise(d.received) > claim(d))))
        return "नोटिशीनंतरचा भरणा तपासा.";
    if (d.status === "5" && claim(d) > 0n && claim(d) !== toPaise(d.received || "0"))
        return "पूर्ण भरण्यासाठी जमा रक्कम तपासा.";
    if (d.status !== "0" && (!d.sent || (d.date && d.sent < d.date) || d.sent > getIstTodayIso()))
        return "पाठविल्याचा दिनांक तपासा.";
    if ((d.status === "2" && !d.delivered) || (d.delivered && (!d.sent || d.delivered < d.sent || d.delivered > getIstTodayIso())))
        return "प्राप्ती दिनांक तपासा.";
    if (d.status === "0" && (d.sent || d.delivered || toPaise(d.received || "0")))
        return "पाठविल्यानंतर स्थिती बदला.";
    return "";
}
function receipt(d) {
    const date = deadline(d);
    return date && d.status !== "5" ? (date < getIstTodayIso() ? "मुदत संपली " : date <= getIstTodayIso(3) ? "मुदत जवळ " : "मुदत ") + date : "";
}
function readFile(file) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = reject;
        reader.readAsDataURL(file);
    });
}
const safeImage = (s) => /^data:image\/(png|jpeg|webp);base64,[a-zA-Z0-9+/=]+$/.test(s);
function paper(d) {
    const uid = getState().user?.uid || "guest";
    const savedStamp = getSavedLenderStamp(uid);
    const savedSig = getSavedLenderSignature(uid);
    const stampHtml = renderLenderSealAndSignMarkup(savedStamp, savedSig, {
        bizName: d.sender || d.signer || "",
        licenceNo: d.license || "",
        area: d.place || "",
    });
    const html = documentHtml(stampHtml ? { ...d, __lenderStampHtml: stampHtml } : d);
    return safeImage(d.logo) ? html.replace("<header", '<img class="ntLogo" alt="" src="' + esc(d.logo) + '"><header') : html;
}
export function openNotices(borrowerId = "", kind = "", variant = "B") {
    const owner = getState().user;
    if (!owner)
        return;
    let closed = false, busy = false, unlocked = false, raw = "", secret = "", history = [], d = {}, baseline = {}, editing = false;
    const incSet = new Set();
    const uid = owner.uid, key = noticeKey(uid), demo = isDemoSandboxActive();
    const active = () => !closed && getState().user === owner && demo === isDemoSandboxActive() && !getState().ui.hideAmounts && !document.getElementById("vyajPinOverlay") && (!isPinEnabled() || isUnlockedInSession());
    if (!active()) {
        showToast("प्रथम लॉक / गोपनीयता मोड बंद करा.", "info");
        return;
    }
    const unsubscribe = subscribeStore(() => { if (!active() && !closed)
        closeModal(id); });
    const guard = new MutationObserver(() => { if (!active() && !closed)
        closeModal(id); });
    guard.observe(document.body, { childList: true });
    const modal = openModal(id, "", {
        maxWidth: "940px",
        onClose: () => {
            card.inert = false;
            card.onclick = card.oninput = card.onchange = null;
            closed = true;
            secret = "";
            raw = "";
            history = [];
            d = {};
            baseline = {};
            unsubscribe();
            guard.disconnect();
            document.querySelector("#printArea .noticePaper")?.remove();
            document.querySelector("#noticeModal .modal-card")?.replaceChildren();
        }
    });
    const card = modal.querySelector(".modal-card");
    card.inert = false;
    const q = (s) => card.querySelector(s);
    const value = (k) => q("#" + k)?.value || "";
    const syncIncKeys = () => { d.incKeys = [...incSet].join(","); };
    const initIncFromData = () => {
        incSet.clear();
        if (typeof d.incKeys === "string") {
            for (const k of d.incKeys.split(",").map((x) => x.trim()).filter(Boolean))
                incSet.add(k);
        }
        else {
            for (const k of [...keys(d), ...advocateKeys]) {
                const v = (d[k] || "").trim();
                if (v && v !== "0")
                    incSet.add(k);
            }
        }
        syncIncKeys();
    };
    function view(title, html) {
        card.innerHTML = '<div class="modal-head"><h3>' + esc(title) + "</h3>" + button("close", "बंद") + '</div><div class="modal-body">' + html + "</div>";
        card.scrollTop = 0;
        modal.scrollTop = 0;
    }
    function lockFields() {
        if (unlocked || demo)
            return "";
        const create = !localStorage.getItem(key);
        return block(create ? "प्रथम वापर • नवीन गुप्तकळ सुरक्षित ठेवा" : "इतिहास उघडण्यासाठी", '<label>नोटीस गुप्तकळ (जतन करण्यासाठी किमान १० अक्षरे)<input type="password" autocomplete="off" id="pass"></label>' + (create ? '<label>गुप्तकळ पुन्हा लिहा<input type="password" autocomplete="off" id="repeat"></label>' : ""));
    }
    function home() {
        editing = false;
        const open = history.filter((x) => !["0", "5"].includes(x.status));
        const amounts = new Map();
        for (const x of open) {
            const group = JSON.stringify([x.bid || x.borrower, x.reference, x.loan]);
            const net = claim(x) - toPaise(x.received || "0");
            if (net > (amounts.get(group) || 0n))
                amounts.set(group, net);
        }
        const count = (s) => history.filter((x) => x.status === s).length;
        view("⚖️ नोटीस केंद्र Pro", block("नवीन नोटीस (११ कायदेशीर प्रकार)", Object.entries(titles).map(([k, t], i) => button("new:" + k, (i + 1) + ". " + t, i === 0)).join("")) +
            info("प्रत्येक प्रकारात स्मरणपत्र व सविस्तर कायदेशीर मागणी उपलब्ध. एकही रकाना सक्तीचा नाही — प्रत्येक ओळीपुढील चौकट (☑) टिक करून भरलेला मजकूर किंवा हाताने लिहिण्यासाठी मोठी रिकामी जागा घ्या.") +
            (demo
                ? info("डेमोमध्ये फक्त पूर्वदृश्य उपलब्ध.")
                : !unlocked
                    ? lockFields() + row(button("unlock", "सुरक्षित इतिहास / बॅकअप उघडा"))
                    : info(`एकूण ${history.length} • मसुदे ${count("0")} • प्रलंबित ${open.length} • प्राप्त ${count("2")} • मुदत संपली ${open.filter((x) => deadline(x) && deadline(x) < getIstTodayIso()).length} • भरणा पूर्ण ${count("5")} • दावा विचाराधीन ${count("6")} • अंदाजे बाकी ${money([...amounts.values()].reduce((a, b) => a + b, 0n))} (एकाच खाते संदर्भातील सर्वाधिक बाकी एकदा धरली आहे. हा लेजर नाही.)`) +
                        history.map((x, i) => row(button("edit:" + i, [x.number, x.borrower, titles[x.kind], statuses[Number(x.status)], receipt(x)].filter(Boolean).join(" • ")) + button("copy:" + i, "नवीन प्रत"))).join("") +
                        row(button("export", "नोटीस बॅकअप डाउनलोड") + button("restore", "बॅकअप आयात")) +
                        info("इतिहास या उपकरणावर कूटबद्ध आहे. नवीनतम अ‍ॅप बॅकअप किंवा फाईलमधून इतर उपकरणावर आयात करा.")));
    }
    function start(k, bid = "", v = "B") {
        const st = getState(), pr = st.profile, today = getIstTodayIso();
        const b = st.borrowers.find((x) => bid && x.id === bid);
        if (bid && !b)
            throw Error();
        let advDef = {};
        try {
            advDef = JSON.parse(localStorage.getItem("vyaj_advocate_prefs_v1") || "{}");
        }
        catch {
            advDef = {};
        }
        const payAuto = [pr.bankName ? "बँक: " + pr.bankName : "", pr.bankAccount ? "A/C: " + pr.bankAccount : "", pr.bankIfsc ? "IFSC: " + pr.bankIfsc : "", pr.upiId ? "UPI: " + pr.upiId : ""].filter(Boolean).join(" • ");
        const savedLogo = localStorage.getItem("hishob_biz_logo:" + uid) || "";
        d = {
            kind: k, variant: v, advocateMode: advDef.advName ? "1" : "0", lang: "mr", showBlanks: "0",
            showBorder: "1", showQr: "1", showSeal: "1", showRpadBox: "1", showReservation: "1", copy: copyTypes[0],
            id: crypto.randomUUID(), number: "N-" + today + "-" + crypto.randomUUID().slice(0, 6).toUpperCase(), date: today,
            mode: "नोंदणीकृत टपाल (RPAD) / स्पीड पोस्ट", sender: pr.bizName || pr.ownerName || "", address: pr.address || "",
            license: pr.licenseNo || "", signer: pr.ownerName || "", contact: pr.mobile || "", payment: payAuto,
            logo: safeImage(savedLogo) ? savedLogo : "", days: v === "A" ? "7" : "15", principal: "0", paidP: "0", interest: "0", paidI: "0", received: "0", status: "0", bid, ...advDef
        };
        if (b) {
            const draft = createPrintDraft(b, today), l = computeBorrowerLedger(b, today.slice(0, 7), { asOfIso: today });
            Object.assign(d, {
                borrower: b.name || "", residence: String(b.address || ""), surety: draft.guarantorName, loan: draft.loanDate,
                original: draft.originalPrincipal, rate: draft.annualRate, revision: String(b.docVersion ?? ""), reference: "",
                suggestion: "लेजरमधील मुद्दल " + money(l.principalPaise) + " • मागील महिन्यांची बाकी " + money(l.pastDuePaise) + " • " + l.pastPendingMonths.map((x) => x.ym).join(", ") + " • मुदत आलेली रक्कम आणि साधे व्याज तपासून भरा."
            });
            if (!["cheque", "settlement"].includes(k))
                d.interest = amount(l.pastDuePaise);
        }
        delete d.incKeys;
        initIncFromData();
        baseline = { ...d };
        editor();
    }
    function input(k, withCheck = true) {
        const v = d[k] || "", multi = ["extra", "remark", "enclosures", "terms", "coverage"].includes(k);
        const ctrl = multi
            ? `<textarea rows="2" maxlength="800" data-field="${k}" placeholder="हाताने लिहायचे असल्यास कोरे ठेवा">${esc(v)}</textarea>`
            : `<input data-field="${k}" type="${dates.has(k) ? "date" : "text"}" ${labels[k].includes("₹") || k === "rate" || k === "days" ? 'inputmode="decimal"' : ""} maxlength="220" value="${esc(v)}" placeholder="हाताने लिहायचे असल्यास कोरे ठेवा">`;
        if (!withCheck)
            return "<label>" + esc(labels[k]) + ctrl + "</label>";
        const checked = incSet.has(k);
        const hasVal = Boolean(v.trim() && v.trim() !== "0");
        return `<div class="ntFieldBox${checked ? " is-inc" : ""}"><div class="ntFieldHead"><label class="ntFieldChk"><input type="checkbox" data-inc-key="${k}" ${checked ? "checked" : ""}> <span>${esc(labels[k])}</span></label><span class="ntIncBadge">${checked ? (hasVal ? "PDF ✓" : "हाताने लिहा ✍️") : "वगळले"}</span></div>${ctrl}</div>`;
    }
    function editor() {
        editing = true;
        syncIncKeys();
        const account = getState().borrowers.find((b) => d.bid && b.id === d.bid);
        const choices = [...new Set([account?.guarantor || "", ...String(account?.extraGuarantors || "").split(/[,;\n]/)].map((x) => x.trim()).filter(Boolean))];
        const chooser = d.kind === "guarantee" && choices.length ? '<label>नोंदीतील जामीनदार निवडा<select id="suretyChoice"><option value="">स्वतः भरा</option>' + choices.map((x) => "<option>" + esc(x) + "</option>").join("") + "</select></label>" : "";
        const special = specific[d.kind].split(" ").filter(Boolean), fixed = history.some((x) => x.id === d.id && x.status !== "0");
        const all = keys(d).filter((k) => !special.includes(k));
        const borrowers = getState().borrowers.filter((b) => b.id);
        const search = borrowers.map((b) => `<option value="${esc(b.id)}">${esc(b.name)} • ${esc(b.mobile)} • ${esc(b.id)}</option>`).join("");
        const toggleChip = (k, lbl) => `<label class="ntToggleChip"><input type="checkbox" data-meta-chk="${k}" ${d[k] !== "0" ? "checked" : ""}> ${esc(lbl)}</label>`;
        view(titles[d.kind], row(button("home", "सर्व नोटिसा") + button("reset", "बदल रद्द करा") + button("preview", "👁️ पूर्वदृश्य")) +
            info("प्रत्येक ओळीपुढे चौकट (☑) आहे — टिक करून रकाना कोरा ठेवल्यास PDF मध्ये हाताने पेनाने लिहिण्यासाठी मोठी रिकामी जागा येईल, आणि अनटिक केल्यास ती ओळ वगळली जाईल.") +
            "<fieldset " + (fixed ? "disabled" : "") + '><legend>प्रकार, अ‍ॅडव्होकेट मोड व कायदेशीर PDF सेटिंग्ज (एकही रकाना सक्तीचा नाही)</legend><div class="noticeGrid">' +
            '<label>स्वरूप<select id="variant">' + options({ A: "A • स्मरणपत्र", B: "B • कायदेशीर मागणी" }, d.variant) + "</select></label>" +
            '<label>नोटीस मोड<select id="advocateMode">' + options({ "0": "स्वतः (धनको लेटरहेड)", "1": "⚖️ अ‍ॅडव्होकेट लीगल नोटीस" }, d.advocateMode || "0") + "</select></label>" +
            '<label>भाषा<select id="lang">' + options({ mr: "मराठी", en: "English (Advocate)" }, d.lang || "mr") + "</select></label>" +
            '<label>प्रत प्रकार<select id="copy">' + copyTypes.map((c) => `<option ${d.copy === c ? "selected" : ""}>${esc(c)}</option>`).join("") + "</select></label>" +
            '<label>नाव / मोबाइल शोधा<input id="find"></label>' +
            '<label>खाते निवडा<select id="account"><option value="">स्वतः भरा</option>' + search + "</select></label>" +
            "</div>" +
            row(toggleChip("showBorder", "🖼️ कायदेशीर बॉर्डर फ्रेम") +
                toggleChip("showQr", "📱 Ref ID + QR") +
                toggleChip("showSeal", "🔏 शिक्का बॉक्स") +
                toggleChip("showRpadBox", "✉️ RPAD पावती बॉक्स") +
                toggleChip("showReservation", "⚖️ हक्क राखीव टीप")) +
            row(button("incAll", "☑️ सर्व रकाने PDF मध्ये घ्या (हाताने भरण्यासाठी)") + button("incFilled", "📝 फक्त भरलेलेच रकाने घ्या")) +
            (d.suggestion ? info(d.suggestion) : "") +
            (d.advocateMode === "1" ? block("⚖️ अ‍ॅडव्होकेट लेटरहेड तपशील (आपोआप सेव्ह राहतात)", advocateKeys.map((k) => input(k, true)).join("")) : "") +
            (d.kind === "cheque" ? info("कलम १३८ साठी बँकेची माहिती मिळाल्यापासून ३० दिवस व प्राप्तीनंतर १५ दिवस मुदत लागू असते (बाकी सर्व रकाने ऐच्छिक आहेत).") : "") +
            block("पाठवणारे व कर्जदार", all.slice(0, 14).map((k) => input(k, true)).join("")) +
            (special.length ? block("विशेष तपशील (सर्व ऐच्छिक)", chooser + special.map((k) => input(k, true)).join("")) : "") +
            block("हिशेब व मागणी", all.slice(14).map((k) => input(k, true)).join("") + '<label>व्यवसाय चिन्ह (PNG / JPG / WebP, 100 KB)<input type="file" accept="image/png,image/jpeg,image/webp" id="logo"></label>') +
            "</fieldset>" +
            block("पाठवणी व पाठपुरावा", '<label>स्थिती<select id="status">' + options(Object.fromEntries(statuses.map((s, i) => [i, s])), d.status) + "</select></label>" + tracking.map((k) => input(k, false)).join("") +
                '<label>पुरावे (PDF / फोटो, एकूण 1 MB)<input type="file" id="evidence" accept="application/pdf,image/png,image/jpeg,image/webp" multiple></label>') +
            row(Object.keys(d).filter((k) => k.startsWith("file:")).map((k) => button(k, k.slice(5))).join("")) +
            '<div id="feedback" class="noticeInfo" role="status"></div>' +
            '<label><input type="checkbox" id="checked" checked> व्यवहार, हमी, परवाना, देयता, पुरावे, मुदत व लागू कायदेशीर अटी पडताळल्या आहेत.</label>' +
            lockFields() +
            row((demo ? "" : button("save", "💾 इतिहासात जतन करा", true)) + button("print", "🖨️ Print / Save PDF", true) + button("share", "📤 Share / WhatsApp")) +
            '<div id="preview"></div>');
        q("#account").value = d.bid || "";
        refresh();
    }
    function refresh() {
        syncIncKeys();
        const bad = problem(d) || trackingProblem(d);
        const warns = warnings(d);
        const totalTxt = claim(d) > 0n ? money(claim(d)) : "हाताने लिहा ✍️";
        q("#feedback").textContent = (bad || "✅ प्रिंट / PDF साठी तयार") + " • मागणी " + totalTxt + (warns.length ? " • ⚠️ " + warns.join(" | ") : "") + (!bad && receipt(d) ? " • " + receipt(d) : "") + (d.logo ? " • चिन्ह जोडले" : "");
        q("#preview").innerHTML = paper(d);
    }
    async function decode(data, pass) {
        if (data.length > limit)
            throw Error();
        const result = await decryptBackupPayload(data, pass);
        if (result.owner !== uid || !Array.isArray(result.notices) || !result.notices.every((x) => typeof x.id === "string" && Object.hasOwn(titles, x.kind) && Object.values(x).every((s) => typeof s === "string")))
            throw Error();
        return result.notices;
    }
    async function unlock() {
        if (demo)
            throw Error();
        requireAccount(uid);
        const data = localStorage.getItem(key) || "", pass = value("pass");
        if (pass.trim().length < 10 || (!data && value("repeat") !== pass))
            throw Error();
        const records = data ? await decode(data, pass) : [];
        if (!active() || data !== (localStorage.getItem(key) || ""))
            throw Error();
        raw = data;
        history = records;
        secret = pass;
        unlocked = true;
        const alerts = records.filter((x) => x.status !== "5" && deadline(x) && deadline(x) <= getIstTodayIso(3));
        if (alerts.length)
            showToast("मुदत जवळ किंवा संपलेली • " + alerts.length + " नोटिसा तपासा.", "info", 6000);
    }
    async function persist(next) {
        const encrypted = (await encryptBackupPayload({ owner: uid, notices: next }, secret)).jsonString;
        if (encrypted.length > limit) {
            showToast("साठवण मर्यादा ओलांडली. पुराव्यांचा आकार कमी करा.", "err");
            return;
        }
        await navigator.locks.request(key, () => {
            requireAccount(uid);
            if (!active() || raw !== (localStorage.getItem(key) || ""))
                throw Error();
            localStorage.setItem(key, encrypted);
            raw = encrypted;
            history = next;
        });
        if (active()) {
            showToast("सुरक्षित नोंद जतन झाली.", "ok");
            home();
        }
    }
    async function save() {
        if (!unlocked)
            await unlock();
        if (!active())
            return;
        if (!d.number.trim())
            return showToast("नोटीस क्रमांक भरा.", "err");
        syncIncKeys();
        const rest = history.filter((x) => x.id !== d.id);
        if (rest.some((x) => x.number.trim() === d.number.trim())) {
            showToast("नोटीस क्रमांक आधीच वापरला आहे.", "err");
            return;
        }
        if (rest.some((x) => x.kind === d.kind && x.borrower === d.borrower && x.reference === d.reference && x.status !== "5") && !(await openConfirmDialog({ title: "स्वतंत्र प्रत खात्री", message: "याच व्यवहाराची नोटीस आहे. स्वतंत्र प्रत जतन करायची?" })))
            return;
        await persist([{ ...d }, ...rest]);
    }
    async function restore() {
        const file = q("#import").files?.[0];
        if (file && file.size > 30000000)
            throw Error();
        let data = file ? await file.text() : "";
        if (!active())
            return;
        if (!file)
            data = (await loadLatestCloudBackup(uid))?.noticeVault || "";
        else if (q("#full").checked)
            data = (await decryptBackupPayload(data, value("outer")))?.noticeVault || "";
        if (!active() || !data)
            throw Error();
        const imported = await decode(data, secret);
        if (!active())
            return;
        const add = imported.filter((x) => !history.some((y) => y.number === x.number || y.id === x.id));
        if (!add.length) {
            showToast("नवीन नोंदी नाहीत. जुन्या नोंदी बदलल्या नाहीत.", "info");
            return;
        }
        if (await openConfirmDialog({ title: "नोंदी आयात करा", message: add.length + " नवीन नोंदी जोडायच्या? विद्यमान नोंदी बदलणार नाहीत." }))
            await persist([...history, ...add]);
    }
    async function action(a) {
        const [cmd, arg] = a.split(":");
        if (cmd === "close")
            return closeModal(id);
        if (cmd === "home") {
            if (!editing || await openConfirmDialog({ title: "बदल सोडायचे?", message: "जतन न केलेले बदल सोडायचे?" }))
                home();
            return;
        }
        if (cmd === "new")
            return start(arg);
        if (cmd === "unlock") {
            await unlock();
            if (active())
                home();
            return;
        }
        if (cmd === "edit" || cmd === "copy") {
            d = { showBorder: "1", showQr: "1", showSeal: "1", showRpadBox: "1", showReservation: "1", copy: copyTypes[0], ...history[Number(arg)] };
            if (cmd === "copy") {
                for (const k of [...tracking, ...Object.keys(d).filter((k) => k.startsWith("file:"))])
                    delete d[k];
                Object.assign(d, { id: crypto.randomUUID(), number: "N-" + crypto.randomUUID().slice(0, 8), status: "0", date: getIstTodayIso(), received: "0" });
            }
            initIncFromData();
            baseline = { ...d };
            return editor();
        }
        if (cmd === "restore")
            return view("नोंदी आयात करा", info("नोटीस बॅकअप निवडा किंवा फाईल न निवडता नवीनतम क्लाउड बॅकअप वापरा. मूळ नोटीस गुप्तकळ समान असावी.") + '<input id="import" type="file" accept=".json"><label><input type="checkbox" id="full"> संपूर्ण अ‍ॅपची कूटबद्ध फाईल</label><input type="password" id="outer" placeholder="अ‍ॅप बॅकअप गुप्तकळ">' + row(button("import", "पडताळा व जोडा") + button("home", "मागे")));
        if (cmd === "import")
            return restore();
        if (cmd === "file" || cmd === "export") {
            const link = document.createElement("a");
            if (cmd === "file") {
                if (!safeImage(d[a]) && !/^data:application\/pdf;base64,[a-zA-Z0-9+/=]+$/.test(d[a]))
                    throw Error();
                link.href = d[a];
                link.download = a.slice(5);
            }
            else {
                if (!raw)
                    throw Error();
                link.href = URL.createObjectURL(new Blob([raw], { type: "application/json" }));
                link.download = "notices-" + getIstTodayIso() + ".json";
                setTimeout(() => URL.revokeObjectURL(link.href), 30000);
            }
            link.click();
            return;
        }
        if (cmd === "reset") {
            d = { ...baseline };
            initIncFromData();
            return editor();
        }
        if (cmd === "incAll") {
            for (const k of [...keys(d), ...(d.advocateMode === "1" ? advocateKeys : [])])
                incSet.add(k);
            return editor();
        }
        if (cmd === "incFilled") {
            incSet.clear();
            for (const k of [...keys(d), ...(d.advocateMode === "1" ? advocateKeys : [])]) {
                const v = (d[k] || "").trim();
                if (v && v !== "0")
                    incSet.add(k);
            }
            return editor();
        }
        if (cmd === "preview")
            return q("#preview").scrollIntoView();
        const saved = history.some((x) => x.id === d.id && x.status !== "0");
        const draft = cmd === "save" && d.status === "0";
        if (saved && d.status === "0")
            return showToast("पाठवलेली नोंद मसुदा करता येत नाही.", "err");
        if (!draft) {
            const error = problem(d, saved ? d.date : getIstTodayIso()) || trackingProblem(d);
            if (error)
                return showToast(error, "err");
            if (d.kind === "cheque" && d.variant === "B" && d.sent && d.informed && d.sent > plusDays(d.informed, 30))
                return showToast("पाठवणीची मुदत तपासा.", "err");
            if (!q("#checked").checked)
                return showToast("पडताळणीची खूण करा.", "err");
            if (!saved && d.bid && !getState().borrowers.some((b) => b.id === d.bid && String(b.docVersion ?? "") === d.revision))
                return showToast("खाते बदलले. पुन्हा निवडा.", "err");
        }
        else if (trackingProblem(d))
            return showToast("मसुद्यात पाठवणी किंवा भरणा नोंदवू नका.", "err");
        if (cmd === "save")
            return save();
        if (!saved && d.status !== "0" && toPaise(d.received || "0") > 0n)
            return showToast("प्रथम पाठवलेली नोंद जतन करा.", "err");
        if (saved && !(await openConfirmDialog({ title: "प्रत तयार करा", message: "आधी पाठवलेल्या नोटिशीची प्रत तयार करायची?" })))
            return;
        if (demo)
            return showToast("डेमोमध्ये फक्त पूर्वदृश्य उपलब्ध.", "info");
        if (cmd === "print") {
            window.addEventListener("afterprint", () => document.querySelector("#printArea .noticePaper")?.remove(), { once: true });
            return printPureWhiteA4(paper(d), true);
        }
        if (cmd === "share") {
            if (navigator.share)
                await navigator.share({ title: titles[d.kind], text: q("#preview").innerText });
            else {
                await navigator.clipboard.writeText(q("#preview").innerText);
                showToast("मजकूर कॉपी केला. WhatsApp मध्ये पेस्ट करा.", "info");
            }
        }
    }
    async function run(fn) {
        if (busy || !active())
            return;
        busy = true;
        card.inert = true;
        try {
            await fn();
        }
        catch {
            if (active())
                showToast("कृती पूर्ण झाली नाही. गुप्तकळ, फाईल, खाते व नवीनतम इतिहास तपासा.", "err");
        }
        finally {
            busy = false;
            if (active())
                card.inert = false;
        }
    }
    card.onclick = (e) => {
        const a = e.target.closest("[data-do]")?.dataset.do;
        if (a)
            void run(() => action(a));
    };
    card.oninput = (e) => {
        if (!active() || busy)
            return;
        const el = e.target, k = el.dataset.field;
        if (el.id === "find") {
            for (const option of q("#account").options)
                option.hidden = !!option.value && !option.text.toLowerCase().includes(el.value.toLowerCase());
        }
        if (k) {
            if (labels[k].includes("₹") || k === "days" || k === "rate") {
                const v = el.value.replace(/[०-९]/g, (c) => String("०१२३४५६७८९".indexOf(c)));
                if (!/^\d{0,14}(?:\.\d{0,4})?$/.test(v)) {
                    el.value = d[k] || "";
                    showToast("फक्त अंक व दशांश वापरा.", "err");
                    return;
                }
                d[k] = v;
            }
            else
                d[k] = el.value;
            const hasVal = Boolean((d[k] || "").trim() && (d[k] || "").trim() !== "0");
            if (hasVal && !incSet.has(k)) {
                incSet.add(k);
                const box = el.closest(".ntFieldBox");
                const cb = box?.querySelector(`[data-inc-key="${k}"]`);
                if (cb)
                    cb.checked = true;
                box?.classList.add("is-inc");
            }
            const badge = el.closest(".ntFieldBox")?.querySelector(".ntIncBadge");
            if (badge)
                badge.textContent = incSet.has(k) ? (hasVal ? "PDF ✓" : "हाताने लिहा ✍️") : "वगळले";
            if (advocateKeys.includes(k)) {
                const advObj = {};
                for (const ak of advocateKeys)
                    if (d[ak])
                        advObj[ak] = d[ak];
                try {
                    localStorage.setItem("vyaj_advocate_prefs_v1", JSON.stringify(advObj));
                }
                catch { }
            }
            refresh();
        }
    };
    card.onchange = (e) => {
        const el = e.target;
        if (!active() || busy)
            return;
        if (el.dataset.incKey) {
            const k = el.dataset.incKey;
            if (el.checked)
                incSet.add(k);
            else
                incSet.delete(k);
            const box = el.closest(".ntFieldBox");
            box?.classList.toggle("is-inc", el.checked);
            const v = (d[k] || "").trim();
            const hasVal = Boolean(v && v !== "0");
            const badge = box?.querySelector(".ntIncBadge");
            if (badge)
                badge.textContent = el.checked ? (hasVal ? "PDF ✓" : "हाताने लिहा ✍️") : "वगळले";
            refresh();
            return;
        }
        if (el.dataset.metaChk) {
            d[el.dataset.metaChk] = el.checked ? "1" : "0";
            refresh();
            return;
        }
        if (el.id === "suretyChoice") {
            d.surety = el.value;
            d.suretyAddress = "";
            d.proof = "";
            d.coverage = "";
            d.cap = "";
            d.guaranteeDate = "";
            if (d.surety)
                incSet.add("surety");
            editor();
            return;
        }
        if (el.id === "account") {
            const nextBid = el.value;
            void openConfirmDialog({ title: "खाते बदलायचे?", message: "निवडलेल्या खात्याने फॉर्म पुन्हा भरायचा? जतन न केलेले बदल जातील." }).then((ok) => {
                if (!active())
                    return;
                if (ok)
                    start(d.kind, nextBid, d.variant);
                else
                    el.value = d.bid;
            });
        }
        if (el.id === "variant" || el.id === "status" || el.id === "lang" || el.id === "copy") {
            d[el.id] = el.value;
            refresh();
        }
        if (el.id === "advocateMode") {
            d.advocateMode = el.value;
            editor();
            return;
        }
        if (el.id === "logo" || el.id === "evidence")
            void run(async () => {
                const files = Array.from(el.files || []), next = { ...d };
                for (const f of files) {
                    if (f.size > (el.id === "logo" ? 100000 : 1000000))
                        throw Error();
                    const data = await readFile(f);
                    if (!safeImage(data) && !(el.id === "evidence" && data.startsWith("data:application/pdf;base64,")))
                        throw Error();
                    const name = el.id === "logo" ? "logo" : "file:" + f.name;
                    if (next[name] && name !== "logo")
                        throw Error();
                    next[name] = data;
                }
                if (Object.keys(next).filter((k) => k.startsWith("file:")).reduce((n, k) => n + next[k].length, 0) > 1333500)
                    throw Error();
                if (active()) {
                    d = next;
                    editor();
                }
            });
    };
    if (kind)
        start(kind, borrowerId, variant);
    else
        home();
}
