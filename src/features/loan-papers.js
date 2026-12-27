import { getState, isDemoSandboxActive, subscribeStore } from "../core/store.js";
import { computeBorrowerLedger, formatPaiseInr, getIstTodayIso, parseStrictDate, toPaise } from "../core/ledger-v16.js";
import { listBorrowerDocuments, saveLoanPaper } from "../data/borrowers-repo.js";
import { compressImageFileToDataUrl, closeModal, esc, openModal, printPureWhiteA4, showToast } from "../ui/dom-utils.js";
import { isPinEnabled, isUnlockedInSession } from "./security-pin.js";
import { amountWords, createPrintDraft } from "./vachan-print.js";
import { plusDays } from "./notice-law.js";
const titles = {
    note: "मागणी वचनचिठ्ठी", form: "नमुना क्रमांक १०", guarantee: "जामीनदार हमीपत्र",
    info: "जामीनदार माहिती अर्ज", consent: "जामीनदार संमतीपत्र", terms: "कर्ज अटी मान्यतापत्र",
    receipt: "कागदपत्रे प्राप्ती पोचपावती", balance: "विद्यमान कर्जाचे हिशोबपत्र"
};
const labels = {
    borrower: "कर्जदाराचे नाव", address: "कर्जदाराचा पत्ता", age: "वय", work: "व्यवसाय",
    lender: "सावकाराचे नाव", office: "सावकाराचा पत्ता", licence: "परवाना क्रमांक", folio: "खाते / खातेवही पृष्ठ क्र.",
    amount: "या व्यवहाराची मूळ रक्कम ₹", loan: "कर्ज दिनांक", date: "दस्तऐवज दिनांक", place: "ठिकाण",
    rate: "वार्षिक व्याजदर %", due: "परतफेड दिनांक", mode: "वितरण पद्धत", ref: "व्यवहार संदर्भ",
    business: "व्यवसायाचा प्रकार", type: "कर्जाचा प्रकार", security: "तारणाचा तपशील, वजन व अंदाजित मूल्य",
    papers: "कागदपत्रांचा तपशील", terms: "विशेष अटी", other: "इतर संबंधित माहिती", copy: "प्रत",
    surety: "जामीनदाराचे नाव", residence: "जामीनदाराचा पत्ता", phone: "मोबाईल", years: "जामीनदाराचे वय",
    job: "नोकरी / व्यवसाय", company: "कंपनी व कार्यालयाचा पत्ता", income: "मासिक उत्पन्न ₹", relation: "कर्जदाराशी नाते",
    cap: "हमीची एकूण कमाल मर्यादा ₹", until: "हमीची मुदत", witness: "साक्षीदार १", second: "साक्षीदार २",
    recipient: "प्रत स्वीकारणाऱ्याचे नाव", received: "प्राप्त कागदपत्रे", balance: "बाकी मुद्दल ₹", interest: "मागील थकीत व्याज ₹",
    stop: "व्याज बंद दिनांक", delivered: "प्रत दिल्याचा दिनांक", ack: "पोच क्रमांक / पुरावा"
};
const common = "borrower address lender office licence folio amount loan rate date place";
const groups = {
    note: "age work mode ref witness second", form: "business type due security papers terms other copy",
    guarantee: "surety residence phone cap until due witness second", info: "surety residence phone years job company income relation",
    consent: "surety residence cap until", terms: "due mode ref security terms", receipt: "recipient received", balance: "balance interest stop"
};
const optional = new Set("due other witness second delivered ack stop security terms papers company ref".split(" "));
const dates = "loan date until stop due delivered".split(" ");
const choices = {
    business: ["शेती", "बिगरशेती"], type: ["तारणासह", "विनातारण"], mode: ["रोख", "बँक", "UPI", "धनादेश"],
    copy: ["कर्जदार", "जामीनदार", "कार्यालय", "सहायक निबंधक"]
};
const keysFor = (types) => [...new Set([common, ...types.map(t => groups[t]), "delivered ack"].join(" ").split(" "))];
const validDate = (v) => /^\d{4}-\d\d-\d\d$/.test(v) && parseStrictDate(v).valid;
const price = (v) => /^\d{1,14}(\.\d{1,2})?$/.test(v);
const money = (v) => formatPaiseInr(toPaise(v));
const digits = (s) => s.replace(/[०-९]/g, c => String("०१२३४५६७८९".indexOf(c)));
export function paperProblem(d, types) {
    if (!types.length || types.some(t => !Object.hasOwn(titles, t)))
        return "कागदपत्र निवडा.";
    for (const k of keysFor(types)) {
        const v = d[k];
        if (!v && !optional.has(k))
            return labels[k] + " भरा.";
        if (!v)
            continue;
        if (choices[k] && !choices[k].includes(v) || dates.includes(k) && !validDate(v) ||
            ["amount", "cap", "income", "balance", "interest"].includes(k) && (!price(v) || ["amount", "cap"].includes(k) && !toPaise(v)) ||
            k === "rate" && !/^\d{1,3}(\.\d{1,4})?$/.test(v) || ["age", "years"].includes(k) && !/^(1[89]|[2-9]\d|1[01]\d|120)$/.test(v)
            || k === "phone" && !/^[6-9]\d{9}$/.test(v))
            return labels[k] + " तपासा.";
    }
    const today = getIstTodayIso();
    if (d.loan > d.date || d.date > today || d.delivered && (d.delivered < d.loan || d.delivered > today)
        || types.includes("balance") && d.stop && (d.stop < d.loan || d.stop > d.date)
        || types.some(t => ["form", "terms", "guarantee"].includes(t)) && d.due && d.due < d.loan
        || types.some(t => ["guarantee", "consent"].includes(t)) && d.until < d.date)
        return "दिनांकांचा क्रम तपासा.";
    if (types.includes("form") && d.type === "तारणासह" && !d.security)
        return "तारणाचा तपशील भरा.";
    if (types.includes("form") && d.type === "विनातारण" && d.security)
        return "कर्जाचा प्रकार आणि तारण तपासा.";
    if (types.some(t => ["note", "terms"].includes(t)) && d.mode !== "रोख" && !d.ref)
        return "व्यवहार संदर्भ भरा.";
    if (types.includes("terms") && !d.terms)
        return "मान्य केलेल्या अटी भरा.";
    return "";
}
export function paperHtml(d, types) {
    const error = paperProblem(d, types);
    if (error)
        throw Error(error);
    const val = (k) => esc(d[k] || "—");
    const amt = money(d.amount), words = amountWords(toPaise(d.amount));
    const rows = (keys) => keys.split(" ").map(k => '<div class="lpLine"><b>' + esc(labels[k]) + '</b> ' + val(k) + '</div>').join("");
    const loan = 'दिनांक ' + val("loan") + ' रोजीचे कर्ज ' + amt + ' (' + words + '), वार्षिक व्याजदर ' + val("rate") + '%.';
    const parties = rows("borrower address lender office licence folio");
    return types.map((t, i) => {
        let body = "", sign = "कर्जदार";
        if (t === "form") {
            body = '<center>नियम १८ पहा • कर्जाच्या अटींचा तपशील दर्शविणारे विवरणपत्र<br>' + val("copy") + ' प्रत</center>' +
                rows("borrower address business type folio") + '<div class="lpLine"><b>१. कर्जाची रक्कम</b> ' + amt + ' (' + words + ')</div>' +
                rows("loan due rate security papers terms other lender office licence");
            sign = "सावकार";
        }
        else {
            body = parties + '<p>' + loan + '</p>';
            if (t === "note") {
                body += rows("age work mode ref") + '<p>मी, ' + val("borrower") + ', वरील रक्कम मिळाल्याचे मान्य करतो / करते. मागणी होताच मी ' + val("lender") + ' यांना किंवा त्यांच्या आदेशानुसार ' + amt + ' (' + words + ') व कर्ज दिनांकापासून द.सा.द.शे. ' + val("rate") + ' दराने लागू सरळ व्याज देण्याचे बिनशर्त वचन देतो / देते.</p><p>लागू मुद्रांकासाठी जागा</p>';
                sign = "कर्जदाराची सही / अंगठा";
            }
            if (t === "guarantee" || t === "consent") {
                body += rows("surety residence cap until") + (t === "guarantee" ? rows("phone due") : "") +
                    '<p>मी, ' + val("surety") + ', वरील कर्जाच्या अटी वाचल्या व समजून घेतल्या आहेत. मी कोणत्याही दबावाशिवाय या विशिष्ट व्यवहारासाठी जामीन देण्यास संमती देतो / देते.</p>';
                if (t === "guarantee")
                    body += '<p>कर्जदाराने देय रक्कम न भरल्यास मी या कर्जाचे बाकी मुद्दल व कायदेशीर व्याज मिळून एकूण ' + money(d.cap) + ' च्या मर्यादेत, वरील हमी मुदतीनुसार, सावकारास देण्याची हमी देतो / देते. ही हमी इतर किंवा भावी कर्जांसाठी नाही. नोटिशीसाठी माझा वरील पत्ता वापरावा.</p>';
                sign = t === "guarantee" ? "जामीनदार | कर्जदार | सावकार" : "जामीनदार";
            }
            if (t === "info") {
                body += rows(groups.info) + "<p>वरील माहिती माझ्या माहितीनुसार खरी आहे.</p>";
                sign = "जामीनदार";
            }
            if (t === "terms")
                body += rows(groups.terms) + "<p>वरील अटी समजून घेऊन त्या मला मान्य आहेत.</p>";
            if (t === "receipt") {
                body += rows(groups.receipt) + "<p>वर नमूद केलेल्या कागदपत्रांच्या प्रती मला मिळाल्या. ही रकमेची पावती नाही.</p>";
                sign = "प्रत स्वीकारणारी व्यक्ती";
            }
            if (t === "balance") {
                body += rows(groups.balance) + "<p>थकीत व्याज मुद्दलात समाविष्ट केलेले नाही. हे विवरण नवीन कर्ज किंवा वचनचिठ्ठी नाही.</p>";
                sign = "सावकार";
            }
        }
        return '<article class="lpSheet"><h2>' + esc(titles[t]) + '</h2><div>' + val("place") + ' • दिनांक ' + val("date") + '</div>' + body +
            '<footer>सही — ' + sign + ((t === "note" || t === "guarantee") ? rows("witness second") : "") + '</footer><small>दस्तऐवज ' + (i + 1) + ' / ' + types.length + '</small></article>';
    }).join("");
}
const modalId = "loanPapers";
const documentChoices = ["वचनचिठ्ठी", "हमीपत्र", "संमतीपत्र", "ओळख पुरावा", "पत्ता पुरावा", "उत्पन्न पुरावा", "नमुना १०"];
const btn = (cmd, name) => '<button type="button" data-paper="' + esc(cmd) + '">' + esc(name) + '</button>';
function field(k, d) {
    const attr = ' data-key="' + k + '"', v = esc(d[k] || "");
    return '<label>' + esc(labels[k]) + (optional.has(k) ? "" : " *") + (choices[k] ?
        '<select' + attr + '><option value="">निवडा</option>' + choices[k].map(x => '<option ' + (d[k] === x ? "selected" : "") + '>' + esc(x) + '</option>').join("") + '</select>' :
        '<input' + attr + ' type="' + (dates.includes(k) ? "date" : "text") + '" maxlength="320" value="' + v + '">') + '</label>';
}
async function attachment(f) {
    if (f.type === "application/pdf" && f.size <= 250000 && await f.slice(0, 5).text() === "%PDF-") {
        return new Promise((resolve, reject) => {
            const r = new FileReader();
            r.onload = () => resolve(String(r.result));
            r.onerror = reject;
            r.readAsDataURL(f);
        });
    }
    if (!/^image\/(png|jpeg|webp)$/.test(f.type) || f.size > 10000000)
        throw Error();
    return compressImageFileToDataUrl(f, { maxDim: 1600, quality: 0.8, maxChars: 345000 });
}
export function openLoanPapers(record) {
    const st = getState(), owner = st.user, b = st.borrowers.find(x => x.id === record.id && !x.isDeleted);
    if (!owner || !b?.id)
        return;
    const uid = owner.uid, bid = b.id, demo = isDemoSandboxActive(), today = getIstTodayIso();
    const snapshot = (x) => JSON.stringify(x, (_, v) => typeof v === "bigint" ? String(v) : v);
    const version = snapshot(b);
    let closed = false, busy = false;
    const active = () => !closed && getState().user === owner && !getState().ui.hideAmounts && !document.getElementById("vyajPinOverlay")
        && (!isPinEnabled() || isUnlockedInSession()) && demo === isDemoSandboxActive()
        && version === snapshot(getState().borrowers.find(x => x.id === bid));
    if (!active())
        return showToast("खाते व लॉक तपासा.", "err");
    const p = createPrintDraft(b, today), pr = st.profile;
    const ledger = computeBorrowerLedger(b, today.slice(0, 7), { asOfIso: today });
    const base = { borrower: b.name || "", address: String(b.address || ""), lender: pr.bizName || pr.ownerName || "", office: pr.address || "",
        licence: pr.licenseNo || "", folio: String(b.ledgerNo || bid), loan: p.loanDate, amount: p.originalPrincipal || (b.v17OpeningPrincipal != null ? moneyFromPaise(toPaise(b.v17OpeningPrincipal)) : ""), date: today,
        rate: p.annualRate, surety: p.guarantorName, balance: p.principal, interest: moneyFromPaise(ledger.pastDuePaise), copy: "कर्जदार" };
    const loans = [{ loan: base.loan, amount: base.amount }, ...(b.extraPrincipals || []).filter(e => !e.isCompound && e.amount && toPaise(e.amount) > 0n)
            .map(e => ({ loan: String(e.date || "").slice(0, 10), amount: moneyFromPaise(toPaise(e.amount)) }))];
    const people = [...new Set([base.surety, ...String(b.extraGuarantors || "").split(/[,;\n]/)].map(s => s.trim()).filter(Boolean))];
    let transaction = 0, d = { ...base }, types = ["form"], history = [];
    const guard = () => { if (!closed && !active())
        closeModal(modalId); };
    const modal = openModal(modalId, "", { maxWidth: "880px", onClose: () => {
            closed = true;
            observer.disconnect();
            unsubscribe();
            card.onclick = card.oninput = card.onchange = null;
            card.replaceChildren();
            history = [];
            d = {};
            card.inert = false;
            document.querySelectorAll("#printArea .lpSheet").forEach(el => el.remove());
        } });
    const card = modal.querySelector(".modal-card");
    const unsubscribe = subscribeStore(guard), observer = new MutationObserver(guard);
    observer.observe(document.body, { childList: true });
    const q = (s) => card.querySelector(s);
    function summary() {
        const warnings = [];
        if (validDate(d.loan) && types.includes("form") && !d.delivered) {
            const end = plusDays(d.loan, 30);
            warnings.push("३० दिवसांची मुदत " + end + (end < today ? " • पोच तपासा" : ""));
        }
        if (d.amount !== loans[transaction].amount || d.loan !== loans[transaction].loan || d.rate !== base.rate || d.balance !== base.balance || d.interest !== base.interest)
            warnings.push("मूळ नोंदीपेक्षा फरक आहे. व्यवहाराचा पुरावा तपासा.");
        if (types.includes("guarantee") && d.loan !== d.date)
            warnings.push("जुन्या कर्जाच्या हमीसाठी प्रतिफळ व अटी वकिलाकडून तपासा.");
        if (types.includes("note") && d.loan !== d.date)
            warnings.push("मागणी वचनचिठ्ठीवर संपूर्ण मूळ रक्कम देय दाखवली जाते. अंशतः फेड झाली असल्यास फक्त हिशोबपत्र निवडा.");
        q(".lpStatus").textContent = warnings.join(" • ");
        q(".lpPreview").replaceChildren();
        q(".lpActions").hidden = true;
    }
    function draw() {
        card.innerHTML = '<div class="lpBar"><strong>कर्ज कागदपत्रे • ' + esc(b.name) + '</strong>' + btn("close", "बंद करा") + '</div>' +
            '<p>बदल फक्त कागदपत्रांसाठी आहेत. मुख्य हिशोब बदलणार नाही. प्रत्येक व्यवहार व जामीनदारासाठी स्वतंत्र प्रत करा.</p>' +
            '<div class="lpGrid">' + Object.entries(titles).map(([k, v]) => '<label><input type="checkbox" data-type="' + k + '" ' + (types.includes(k) ? "checked" : "") + '> ' + esc(v) + '</label>').join("") + '</div>' +
            '<div class="lpBar">' + btn("all", "सर्व निवडा") + btn("reset", "मूळ माहिती पुन्हा भरा") + '</div>' +
            '<div class="lpBar">' + loans.map((l, i) => btn("loan:" + i, (transaction === i ? "✓ " : "") + (i ? "अतिरिक्त " + i : "मूळ कर्ज") + " • " + l.loan + " ₹" + l.amount)).join("") + '</div>' +
            (keysFor(types).includes("surety") ? '<div class="lpBar">' + people.map((name, i) => btn("person:" + i, name)).join("") + btn("person:-1", "नवीन जामीनदार") + '</div>' : "") +
            '<div class="lpGrid">' + keysFor(types).map(k => field(k, d)).join("") + '</div>' +
            (types.includes("form") ? '<div class="lpBar">कागदपत्रे जोडा ' + documentChoices.map((v, i) => btn("attach:" + i, "+ " + v)).join("") + '</div>' : "") +
            '<p>वार्षिक दर, तारण, पोच व लागू मुद्रांक तपासा. हिशोबपत्र संपूर्ण खात्याचे आहे. जुना करार बदलण्यापूर्वी कायदेशीर सल्ला घ्या.</p>' +
            '<p class="lpStatus" role="status"></p><div class="lpBar">' + btn("preview", "तपासा व पूर्वावलोकन") +
            (demo ? "" : btn("save", "मसुदा जतन करा") + btn("history", "इतिहास व स्थिती")) + '</div>' +
            '<div class="lpHistory"></div><div class="lpPreview"></div><div class="lpActions" hidden><div class="lpBar">' + btn("print", "Print / Save as PDF") + btn("share", "मजकूर शेअर करा") + '</div>' +
            (demo ? "" : '<label>स्वाक्षरी केलेली प्रत • PDF ≤ 250 KB किंवा फोटो<input type="file" accept="application/pdf,image/png,image/jpeg,image/webp"></label>' + btn("signed", "स्वाक्षरीची नवीन प्रत जतन करा")) + '</div>';
        summary();
    }
    function readHistory(i) {
        const item = history[i], parsed = JSON.parse(item.payload);
        if (!Array.isArray(parsed.types) || !parsed.types.every((t) => typeof t === "string" && Object.hasOwn(titles, t)))
            throw Error();
        const fields = {};
        for (const k of Object.keys(labels))
            if (typeof parsed.fields[k] === "string")
                fields[k] = parsed.fields[k].slice(0, 320);
        return { fields, index: Number.isInteger(parsed.transaction) && loans[parsed.transaction] ? parsed.transaction : 0, selected: parsed.types };
    }
    async function load() {
        const docs = await listBorrowerDocuments(uid, bid);
        if (!active())
            return;
        history = docs.filter(x => /^paper1_[a-f0-9]{64}$/.test(x.id)).sort((a, b) => String(b.uploadedAt).localeCompare(String(a.uploadedAt)));
        const latest = new Map();
        for (const [i, item] of history.entries()) {
            const { fields: f, index, selected } = readHistory(i);
            if (index !== transaction || f.loan !== d.loan || f.amount !== d.amount)
                continue;
            for (const k of selected) {
                if (groups[k].includes("surety") && f.surety !== d.surety || k === "form" && f.copy !== d.copy)
                    continue;
                if (!latest.has(k))
                    latest.set(k, f.delivered ? "प्रत दिली " + f.delivered : item.dataUrl ? "स्वाक्षरीची प्रत" : "मसुदा");
            }
        }
        const status = types.map(k => esc(titles[k]) + " • " + esc(latest.get(k) || "प्रलंबित")).join("<br>");
        q(".lpHistory").innerHTML = '<p>' + status + '</p>' + history.map((x, i) => {
            const { fields: f, selected } = readHistory(i);
            return '<div class="lpBar">' + btn("edit:" + i, [String(x.uploadedAt).slice(0, 10), selected.map(k => titles[k]).join(", "), f.loan, f.surety, f.copy, f.delivered ? "प्रत दिली " + f.delivered : "", x.dataUrl ? "स्वाक्षरीची प्रत" : "मसुदा"].filter(Boolean).join(" • ")) + (x.dataUrl ? btn("file:" + i, "डाउनलोड") : "") + '</div>';
        }).join("");
    }
    card.oninput = (ev) => {
        const input = ev.target, k = input.dataset.key;
        if (!k)
            return;
        q(".lpHistory").replaceChildren();
        d[k] = ["amount", "balance", "interest", "cap", "rate", "phone", "income", "age", "years"].includes(k) ? digits(input.value.trim()) : input.value.trim();
        summary();
    };
    card.onchange = (ev) => {
        const input = ev.target;
        if (input.dataset.type) {
            types = Array.from(card.querySelectorAll("[data-type]:checked"), el => el.dataset.type);
            draw();
        }
    };
    card.onclick = async (ev) => {
        const action = ev.target.closest("button")?.dataset.paper;
        if (!action || busy || !active())
            return;
        const [cmd, arg] = action.split(":"), i = Number(arg);
        if (cmd === "close")
            return closeModal(modalId);
        busy = true;
        try {
            if (cmd === "reset") {
                transaction = 0;
                d = { ...base };
                return draw();
            }
            if (cmd === "all") {
                types = Object.keys(titles);
                return draw();
            }
            if (cmd === "loan") {
                transaction = i;
                d = { ...base, ...loans[i] };
                return draw();
            }
            if (cmd === "attach") {
                const list = new Set((d.papers || "").split(", ").filter(Boolean));
                list.add(documentChoices[i]);
                const value = [...list].join(", ");
                if (value.length <= 320) {
                    d.papers = value;
                    draw();
                }
                return;
            }
            if (cmd === "person") {
                for (const k of (groups.info + " cap until delivered ack").split(" "))
                    d[k] = "";
                d.surety = people[i] || "";
                return draw();
            }
            if (cmd === "history")
                return await load();
            if (cmd === "edit") {
                const { fields, selected, index } = readHistory(i);
                transaction = index;
                d = fields;
                types = selected;
                draw();
                q(".lpStatus").textContent += " • जुनी प्रत. रक्कम व तारखा पुन्हा तपासा.";
                return;
            }
            if (cmd === "file") {
                const url = String(history[i].dataUrl);
                const match = /^data:(?:application|image)\/(pdf|jpeg|png|webp);base64,[a-zA-Z0-9+/=]+$/.exec(url);
                if (!match)
                    throw Error();
                const a = document.createElement("a");
                a.href = url;
                a.download = history[i].id + "." + match[1];
                a.click();
                return;
            }
            const error = paperProblem(d, types);
            if (!types.length || error && cmd !== "save") {
                q(".lpStatus").textContent = error;
                return;
            }
            if (cmd === "preview") {
                q(".lpPreview").innerHTML = paperHtml(d, types);
                q(".lpActions").hidden = false;
                q(".lpPreview").scrollIntoView();
                return;
            }
            if (cmd === "print")
                return printPureWhiteA4(paperHtml(d, types), true);
            if (cmd === "share") {
                const text = q(".lpPreview").innerText;
                if (navigator.share)
                    await navigator.share({ text });
                else {
                    await navigator.clipboard.writeText(text);
                    showToast("मजकूर कॉपी केला.", "ok");
                }
                return;
            }
            if (!demo && (cmd === "signed" || cmd === "save")) {
                const file = card.querySelector('input[type=file]')?.files?.[0];
                if (cmd === "signed" && !file) {
                    showToast("स्वाक्षरी केलेली फाईल निवडा.", "err");
                    return;
                }
                card.inert = true;
                const fields = Object.fromEntries(keysFor(types).map(k => [k, d[k] || ""]));
                const payload = JSON.stringify({ types, fields, transaction });
                const url = cmd === "signed" ? await attachment(file) : "";
                if (!active())
                    return;
                const saved = await saveLoanPaper(uid, b, payload, url, active);
                if (!active())
                    return;
                showToast(saved ? "नवीन प्रत जतन केली." : "ही प्रत आधीच जतन केली आहे.", "ok");
                await load();
            }
        }
        catch (e) {
            if (active() && e.name !== "AbortError")
                showToast("कृती पूर्ण झाली नाही. फाईल, खाते व इंटरनेट तपासा.", "err");
        }
        finally {
            busy = false;
            if (!closed)
                card.inert = false;
        }
    };
    draw();
}
function moneyFromPaise(p) { return formatPaiseInr(p).replace(/[₹,]/g, "").trim(); }
