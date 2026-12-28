import { getState, isDemoSandboxActive, subscribeStore } from "../core/store.js";
import { computeProRataForeclosurePaise, computeBorrowerLedger, formatPaiseInr, getIstTodayIso, parseStrictDate, toPaise } from "../core/ledger-v16.js";
import { listBorrowerDocuments, saveLoanPaper } from "../data/borrowers-repo.js";
import { compressImageFileToDataUrl, closeModal, esc, openConfirmDialog, openModal, printPureWhiteA4, showToast } from "../ui/dom-utils.js";
import { buildQrMatrix } from "../ui/qr-offline.js";
import { getSavedLenderStamp, saveLenderStamp, clearLenderStamp, processStampImageFile, getSavedLenderSignature, saveLenderSignature, clearLenderSignature, processSignatureImageFile, renderLenderSealAndSignMarkup, openSignaturePadModal } from "../ui/lender-stamp.js";
import { isPinEnabled, isUnlockedInSession } from "./security-pin.js";
import { amountWords, createPrintDraft } from "./vachan-print.js";
import { plusDays } from "./notice-law.js";
export const titles = {
    form: "नमुना क्र. १० • कर्जाचे विवरणपत्र (कलम २४)",
    note: "मागणी वचनचिठ्ठी (Promissory Note)",
    form11: "नमुना क्र. ११ • परतफेड पावती (कलम २४(४))",
    form12: "नमुना क्र. १२ • तारण / गहाण पावती (कलम २४(५))",
    form14: "नमुना क्र. १४ • वार्षिक हिशोबपत्र (कलम २५(१))",
    form15: "नमुना क्र. १५ • कर्जदार पासबुक (नियम २२)",
    guarantee: "जामीनदार हमीपत्र (कलम १२६/१२८)",
    info: "जामीनदार माहिती व KYC अर्ज",
    consent: "जामीनदार संमतीपत्र",
    guarantorNotice: "⚖️ जामीनदारास अंतिम कायदेशीर मागणी नोटीस (कलम १२६–१२८)",
    terms: "कर्ज अटी व व्याजदर मान्यतापत्र",
    receipt: "कागदपत्रे प्राप्ती पोचपावती",
    balance: "विद्यमान कर्जाचे हिशोबपत्र",
    noc: "कर्ज पूर्णफेड व ना-हरकत प्रमाणपत्र (NOC)"
};
const titlesEn = {
    form: "FORM NO. 10 • STATEMENT OF LOAN TERMS (Sec. 24(2)(a), Rule 18)",
    note: "DEMAND PROMISSORY NOTE (Sec. 4, N.I. Act, 1881)",
    form11: "FORM NO. 11 • STATUTORY REPAYMENT RECEIPT (Sec. 24(4), Rule 18)",
    form12: "FORM NO. 12 • PLEDGE / SECURITY RECEIPT (Sec. 24(5), Rule 18)",
    form14: "FORM NO. 14 • ANNUAL STATEMENT OF ACCOUNTS (Sec. 25(1), Rule 20)",
    form15: "FORM NO. 15 • DEBTOR'S STATUTORY PASSBOOK (Sec. 24 & 25, Rule 22)",
    guarantee: "DEED OF GUARANTEE / SURETY (Sec. 126 & 128, Contract Act)",
    info: "GUARANTOR INFORMATION & KYC FORM",
    consent: "GUARANTOR CONSENT LETTER",
    guarantorNotice: "FINAL LEGAL DEMAND NOTICE TO GUARANTOR (Sec. 126–128, Contract Act)",
    terms: "LOAN TERMS & INTEREST ACCEPTANCE",
    receipt: "DOCUMENT COPY ACKNOWLEDGEMENT RECEIPT",
    balance: "EXISTING LOAN BALANCE STATEMENT",
    noc: "FULL SATISFACTION & NO OBJECTION CERTIFICATE (NOC)"
};
const docCodes = {
    form: "F10", note: "DPN", form11: "F11", form12: "F12", form14: "F14", form15: "F15",
    guarantee: "GUA", info: "KYC", consent: "CON", guarantorNotice: "GNL", terms: "TRM", receipt: "RCP", balance: "BAL", noc: "NOC"
};
const labels = {
    borrower: "कर्जदाराचे नाव",
    address: "कर्जदाराचा पत्ता",
    age: "वय",
    work: "व्यवसाय / नोकरी",
    lender: "सावकाराचे / व्यवसायाचे नाव",
    office: "सावकाराचा पत्ता",
    licence: "सावकारी परवाना क्रमांक",
    licenceArea: "परवाना कार्यक्षेत्र (तालुका/जिल्हा)",
    jurisdiction: "न्यायक्षेत्र (Court Jurisdiction)",
    folio: "खाते / खातेवही पृष्ठ क्र.",
    amount: "मूळ कर्ज रक्कम ₹",
    loan: "कर्ज दिनांक",
    date: "दस्तऐवज दिनांक",
    place: "ठिकाण",
    rate: "वार्षिक व्याजदर %",
    due: "परतफेड दिनांक",
    mode: "वितरण / भरणा पद्धत",
    ref: "व्यवहार / UTR / चेक संदर्भ",
    business: "कर्जाचा उद्देश (शेती/बिगरशेती)",
    type: "कर्जाचा प्रकार (तारणासह/विनातारण)",
    security: "तारणाचा तपशील, वजन व अंदाजित मूल्य",
    pledgeWeight: "तारण वस्तूचे निव्वळ वजन (ग्रॅम / परिमाण)",
    pledgeValue: "तारणाचे अंदाजित बाजारमूल्य ₹",
    papers: "कागदपत्रांचा तपशील",
    terms: "विशेष अटी",
    other: "इतर संबंधित माहिती",
    copy: "प्रत (कोणासाठी)",
    surety: "जामीनदाराचे नाव",
    residence: "जामीनदाराचा पत्ता",
    phone: "मोबाईल क्रमांक",
    years: "जामीनदाराचे वय",
    job: "नोकरी / व्यवसाय",
    company: "कंपनी व कार्यालयाचा पत्ता",
    income: "मासिक उत्पन्न ₹",
    relation: "कर्जदाराशी नाते",
    cap: "हमीची एकूण कमाल मर्यादा ₹",
    until: "हमीची मुदत",
    witness: "साक्षीदार १ (नाव व पत्ता)",
    second: "साक्षीदार २ (नाव व पत्ता)",
    recipient: "प्रत स्वीकारणाऱ्याचे नाव",
    received: "प्राप्त कागदपत्रे",
    balance: "बाकी मुद्दल ₹",
    interest: "मागील थकीत व्याज ₹",
    stop: "व्याज बंद दिनांक",
    receiptNo: "पावती क्रमांक",
    paidPrincipal: "जमा मुद्दल ₹",
    paidInterest: "जमा व्याज ₹",
    finYear: "आर्थिक वर्ष (उदा. 2025-26)",
    openPrincipal: "वर्षाच्या आरंभीचे मुद्दल ₹",
    openInterest: "वर्षाच्या आरंभीचे व्याज ₹",
    yearAdvances: "वर्षातील नवीन कर्ज ₹",
    yearRepaidP: "वर्षातील जमा मुद्दल ₹",
    yearRepaidI: "वर्षातील जमा व्याज ₹",
    closureDate: "कर्ज पूर्णफेड दिनांक",
    returnedDocs: "परत केलेली कागदपत्रे / तारण वस्तू",
    delivered: "प्रत दिल्याचा दिनांक",
    ack: "पोच क्रमांक / पुरावा",
    noticeNo: "नोटीस क्र.",
    contact: "सावकाराचा संपर्क / मोबाईल",
    dispatchMode: "पाठविण्याची पद्धत (स्पीड पोस्ट / RPAD)",
    guaranteeDate: "हमीपत्राचा दिनांक",
    guaranteeClause: "संबंधित अट / परिच्छेद क्र.",
    monthlyDueDay: "दर महिन्याची व्याज देय तारीख",
    overdueFrom: "थकीत व्याजाचा कालावधी (पासून)",
    overdueTo: "थकीत व्याजाचा कालावधी (पर्यंत)",
    lastPayDate: "शेवटचा भरणा दिनांक (असल्यास)",
    lastPayAmt: "शेवटचा भरणा रक्कम ₹",
    followupDates: "पाठपुरावा केलेल्या तारखा",
    noticeDays: "उत्तराची / भरण्याची मुदत (दिवस)",
    bankHolder: "खातेदाराचे नाव (बँक)",
    bankBranch: "बँक व शाखा",
    bankAcc: "बँक खाते क्र.",
    bankIfsc: "आयएफएससी (IFSC)",
    enclosures: "सोबत जोडलेल्या प्रती",
    rpadNo: "स्पीड पोस्ट / RPAD ट्रॅकिंग क्र.",
    advName: "अ‍ॅडव्होकेट नाव (वकिलामार्फत नोटीससाठी)",
    advBar: "बार कौन्सिल क्र. (वकिलामार्फत असल्यास)"
};
const common = "borrower address lender office licence licenceArea jurisdiction folio amount loan rate date place copy";
const groups = {
    form: "business type due security papers terms other",
    note: "age work mode ref witness second",
    form11: "receiptNo paidPrincipal paidInterest balance interest mode ref",
    form12: "type security pledgeWeight pledgeValue due terms witness second",
    form14: "finYear openPrincipal openInterest yearAdvances yearRepaidP yearRepaidI balance interest",
    form15: "type balance interest finYear",
    guarantee: "surety residence phone cap until due witness second",
    info: "surety residence phone years job company income relation",
    consent: "surety residence cap until",
    guarantorNotice: "noticeNo contact dispatchMode surety residence phone guaranteeDate guaranteeClause cap monthlyDueDay due overdueFrom overdueTo lastPayDate lastPayAmt followupDates balance interest noticeDays bankHolder bankBranch bankAcc bankIfsc enclosures rpadNo advName advBar",
    terms: "due mode ref security terms",
    receipt: "recipient received",
    balance: "balance interest stop",
    noc: "closureDate mode ref returnedDocs witness second"
};
const metaKeys = ["lang", "showBlanks", "stampMode", "showQr", "showThumb", "showSeal", "showPhoto", "showReadOver", "showBorder", "incKeys"];
const dates = new Set("loan date until stop due delivered closureDate guaranteeDate overdueFrom overdueTo lastPayDate".split(" "));
const tallKeys = new Set("address office residence security papers terms other company received returnedDocs witness second followupDates enclosures".split(" "));
const moneyKeys = new Set("amount cap income balance interest paidPrincipal paidInterest pledgeValue openPrincipal openInterest yearAdvances yearRepaidP yearRepaidI lastPayAmt".split(" "));
const choices = {
    business: ["शेती", "बिगरशेती"],
    type: ["तारणासह", "विनातारण"],
    mode: ["रोख", "बँक", "UPI", "धनादेश"],
    dispatchMode: ["पोहोच पुराव्यासह स्पीड पोस्टद्वारे", "रजिस्टर्ड पोस्ट (RPAD) द्वारे", "स्पीड पोस्ट + WhatsApp / ईमेल द्वारे", "हातोहात पोचपावतीसह"],
    copy: ["मूळ प्रत (ORIGINAL)", "कर्जदार प्रत", "जामीनदार प्रत", "कार्यालय प्रत", "सहायक निबंधक प्रत", "कर्जदार", "जामीनदार", "कार्यालय", "सहायक निबंधक"]
};
const keysFor = (types) => [...new Set([common, ...types.map((t) => groups[t] || ""), "delivered ack"].join(" ").trim().split(/\s+/).filter(Boolean))];
const validDate = (v) => /^\d{4}-\d\d-\d\d$/.test(v) && parseStrictDate(v).valid;
const price = (v) => /^\d{1,14}(\.\d{1,2})?$/.test(v);
const money = (v) => (v && price(v) ? formatPaiseInr(toPaise(v)) : "");
const digits = (s) => s.replace(/[०-९]/g, (c) => String("०१२३४५६७८९".indexOf(c)));
const fmtDate = (isoStr) => {
    if (!isoStr || !/^\d{4}-\d{2}-\d{2}$/.test(isoStr))
        return isoStr || "";
    const [y, m, day] = isoStr.split("-");
    return `${day}/${m}/${y}`;
};
function renderQrSvg(payload) {
    try {
        const clean = payload.slice(0, 170);
        const { size, grid } = buildQrMatrix(clean);
        const pad = 2;
        const total = size + pad * 2;
        const rects = [];
        for (let y = 0; y < size; y++) {
            for (let x = 0; x < size; x++) {
                if (grid[y][x])
                    rects.push(`<rect x="${x + pad}" y="${y + pad}" width="1" height="1"/>`);
            }
        }
        return `<svg class="lpQrSvg" viewBox="0 0 ${total} ${total}" aria-label="Verification QR"><rect width="${total}" height="${total}" fill="#ffffff"/><g fill="#000000">${rects.join("")}</g></svg>`;
    }
    catch {
        return "";
    }
}
export function paperProblem(d, types) {
    if (!types.length || types.some((t) => !Object.hasOwn(titles, t)))
        return "किमान एक कागदपत्र निवडा.";
    for (const k of keysFor(types)) {
        const v = (d[k] || "").trim();
        if (!v)
            continue;
        if ((choices[k] && !choices[k].includes(v)) ||
            (dates.has(k) && !validDate(v)) ||
            (moneyKeys.has(k) && !price(v)) ||
            (k === "rate" && !/^\d{1,3}(\.\d{1,4})?$/.test(v)) ||
            (["age", "years"].includes(k) && !/^(1[89]|[2-9]\d|1[01]\d|120)$/.test(v)) ||
            (k === "phone" && !/^[6-9]\d{9}$/.test(v))) {
            return (labels[k] || k) + " योग्य स्वरूपात तपासा.";
        }
    }
    const today = getIstTodayIso();
    if (d.loan && d.date && d.loan > d.date)
        return "दस्तऐवज दिनांक कर्ज दिनांकापूर्वी नसावा.";
    if (d.date && d.date > today)
        return "दस्तऐवज दिनांक आजच्या तारखेनंतर नसावा.";
    if (d.delivered && ((d.loan && d.delivered < d.loan) || d.delivered > today))
        return "प्रत दिल्याचा दिनांक तपासा.";
    if (types.includes("balance") && d.stop && ((d.loan && d.stop < d.loan) || (d.date && d.stop > d.date)))
        return "व्याज बंद दिनांक तपासा.";
    if (types.some((t) => ["form", "terms", "guarantee", "form12"].includes(t)) && d.due && d.loan && d.due < d.loan)
        return "परतफेड दिनांक कर्ज दिनांकापूर्वी नसावा.";
    if (types.some((t) => ["guarantee", "consent"].includes(t)) && d.until && d.date && d.until < d.date)
        return "हमीची मुदत दस्तऐवज दिनांकापूर्वी नसावी.";
    return "";
}
export function paperWarnings(d, types, today = getIstTodayIso()) {
    const w = [];
    if (d.loan && validDate(d.loan) && types.includes("form") && !d.delivered) {
        const end = plusDays(d.loan, 30);
        w.push(`कलम २४(२) अन्वये नमुना १० देण्याची ३० दिवसांची मुदत: ${fmtDate(end)}${end < today ? " (मुदत संपली — पोच तपासा)" : ""}`);
    }
    const r = Number(d.rate || 0);
    if (r > 0) {
        if (d.type === "तारणासह" && r > 15)
            w.push("कलम ३१ (महाराष्ट्र सावकारी कायदा): तारणासह कर्जासाठी कमाल मर्यादा साधारण १५% द.सा.द.शे. आहे.");
        else if (d.type === "विनातारण" && r > 18)
            w.push("कलम ३१ (महाराष्ट्र सावकारी कायदा): विनातारण कर्जासाठी कमाल मर्यादा साधारण १८% द.सा.द.शे. आहे.");
        else if (!d.type && r > 18)
            w.push("कलम ३१ सावकारी मर्यादा: व्याजदर १८% द.सा.द.शे. पेक्षा जास्त आहे — लागू शासन निर्णय तपासा.");
    }
    if (d.balance && d.interest && price(d.balance) && price(d.interest) && toPaise(d.interest) > toPaise(d.balance) && toPaise(d.balance) > 0n) {
        w.push("दामदुपट नियम (कलम ३१): थकीत व्याज बाकी मुद्दलापेक्षा जास्त आहे — कोर्टात मुद्दलाइतकेच व्याज मर्यादित राहू शकते.");
    }
    if (types.includes("form") && d.type === "तारणासह" && !d.security)
        w.push("तारणासह कर्जासाठी तारणाचा तपशील भरणे उपयुक्त राहील.");
    if (types.includes("guarantee") && d.loan && d.date && d.loan !== d.date)
        w.push("जुन्या कर्जाच्या हमीसाठी प्रतिफळ व अटी वकिलाकडून तपासा.");
    if (types.includes("note") && d.loan && d.date && d.loan !== d.date)
        w.push("कलम ४२ सूचना: वचनचिठ्ठीवर कधीही कोरी सही घेऊ नये; संपूर्ण तपशील भरूनच स्वाक्षरी घ्यावी.");
    if (types.includes("guarantorNotice") && !d.surety?.trim())
        w.push("जामीनदार अंतिम नोटीससाठी जामीनदाराचे नाव भरा (किंवा हाताने लिहिण्यासाठी कोरे ठेवा).");
    return w;
}
export function paperHtml(d, types, passbookRowsHtml = "", stamp = null, sig = null) {
    const error = paperProblem(d, types);
    if (error)
        throw Error(error);
    const en = d.lang === "en";
    const blanks = d.showBlanks === "1";
    const stampMode = d.stampMode === "1";
    const showQr = d.showQr !== "0";
    const showThumb = d.showThumb !== "0";
    const showSeal = d.showSeal !== "0";
    const showPhoto = d.showPhoto === "1";
    const showReadOver = d.showReadOver !== "0";
    const showBorder = d.showBorder !== "0";
    const hasExplicitInc = typeof d.incKeys === "string";
    const incSet = new Set(hasExplicitInc ? d.incKeys.split(",").map((s) => s.trim()).filter(Boolean) : []);
    const raw = (k) => (d[k] || "").trim();
    const has = (k) => Boolean(raw(k));
    const includeKey = (k) => (hasExplicitInc ? incSet.has(k) : (blanks || has(k)));
    const penBlank = (k) => tallKeys.has(k) ? `<span class="lpWriteLines"><span class="lpWriteLine">&nbsp;</span><span class="lpWriteLine">&nbsp;</span></span>` : `<span class="lpWriteSpace">&nbsp;</span>`;
    const inlineBlank = `<span class="lpInlineBlank">&nbsp;</span>`;
    const val = (k) => {
        const v = raw(k);
        if (!v)
            return penBlank(k);
        if (dates.has(k))
            return esc(fmtDate(v));
        if (moneyKeys.has(k) && price(v))
            return esc(money(v));
        if (k === "rate")
            return esc(v + "% " + (en ? "p.a." : "द.सा.द.शे."));
        return esc(v);
    };
    const inlineVal = (k) => {
        const v = raw(k);
        if (!v)
            return inlineBlank;
        if (dates.has(k))
            return esc(fmtDate(v));
        if (moneyKeys.has(k) && price(v))
            return esc(money(v));
        if (k === "rate")
            return esc(v + "% " + (en ? "p.a." : "द.सा.द.शे."));
        return esc(v);
    };
    const amtPaise = has("amount") && price(raw("amount")) ? toPaise(raw("amount")) : 0n;
    const amtText = amtPaise > 0n ? `${money(raw("amount"))} (${esc(amountWords(amtPaise))})` : penBlank("amount");
    const amtInline = amtPaise > 0n ? `${money(raw("amount"))} (${esc(amountWords(amtPaise))})` : inlineBlank;
    const row = (lbl, valueHtml, isBlank = false, tall = false) => `<tr class="${isBlank ? (tall ? "lpBlankTallRow" : "lpBlankRow") : ""}"><th>${esc(lbl)}</th><td>${valueHtml}</td></tr>`;
    const tableFromKeys = (keyList) => {
        const trs = keyList
            .split(/\s+/)
            .filter(Boolean)
            .filter((k) => includeKey(k))
            .map((k) => row(labels[k] || k, val(k), !has(k), tallKeys.has(k)));
        return trs.length ? `<table class="lpTbl"><tbody>${trs.join("")}</tbody></table>` : "";
    };
    const actBanner = en
        ? `<div class="lpActHead">THE MAHARASHTRA MONEY-LENDING (REGULATION) ACT, 2014 &amp; RULES, 2014</div>`
        : `<div class="lpActHead">महाराष्ट्र सावकारी (नियमन) अधिनियम, २०१४ व नियम, २०१४ अंतर्गत कायदेशीर दस्तऐवज</div>`;
    const lenderMeta = [
        has("lender") ? `<b>${esc(raw("lender"))}</b>` : "",
        has("office") ? esc(raw("office")) : "",
        has("licence") ? `${en ? "Licence No." : "परवाना क्र."}: ${esc(raw("licence"))}` : "",
        has("licenceArea") ? `${en ? "Area" : "कार्यक्षेत्र"}: ${esc(raw("licenceArea"))}` : ""
    ].filter(Boolean).join(" • ");
    const partyRows = [];
    if (includeKey("borrower") || includeKey("address")) {
        const bHtml = `${has("borrower") ? `<b>${esc(raw("borrower"))}</b>` : penBlank("borrower")}${includeKey("address") ? (has("address") ? `<br>${esc(raw("address"))}` : `<br>${penBlank("address")}`) : ""}`;
        partyRows.push(row(en ? "Borrower Name & Address" : "कर्जदाराचे नाव व पत्ता", bHtml, !has("borrower") && !has("address"), true));
    }
    if (includeKey("lender") || includeKey("office") || includeKey("licence")) {
        const lHtml = `${has("lender") ? `<b>${esc(raw("lender"))}</b>` : penBlank("lender")}${includeKey("office") ? (has("office") ? `<br>${esc(raw("office"))}` : `<br>${penBlank("office")}`) : ""}${includeKey("licence") ? `<br><small>${en ? "Licence No." : "परवाना क्र."}: ${has("licence") ? esc(raw("licence")) : inlineBlank}${has("licenceArea") ? ` (${esc(raw("licenceArea"))})` : ""}</small>` : ""}`;
        partyRows.push(row(en ? "Licensed Money-Lender" : "परवानाधारक सावकार / धनको", lHtml, !has("lender") && !has("office"), true));
    }
    const partyBox = partyRows.length ? `<table class="lpTbl lpCompact"><tbody>${partyRows.join("")}</tbody></table>` : "";
    const loanSummaryLine = (includeKey("amount") || includeKey("loan") || includeKey("rate"))
        ? `<p class="lpLead">${en
            ? `Loan Reference: Principal Amount <b>${amtInline}</b>${includeKey("loan") ? `, Loan Date <b>${inlineVal("loan")}</b>` : ""}${includeKey("rate") ? `, Simple Interest Rate <b>${inlineVal("rate")}</b>` : ""}.`
            : `कर्ज तपशील: मूळ कर्ज रक्कम <b>${amtInline}</b>${includeKey("loan") ? `, कर्ज दिनांक <b>${inlineVal("loan")}</b>` : ""}${includeKey("rate") ? `, सरळ व्याजदर <b>${inlineVal("rate")}</b>` : ""}.`}</p>`
        : "";
    const dateCode = (raw("date") || getIstTodayIso()).replace(/-/g, "").slice(2);
    const folioCode = (raw("folio") || "000").replace(/[^a-zA-Z0-9]/g, "").slice(0, 6).toUpperCase() || "000";
    const jurisTxt = raw("jurisdiction") || raw("licenceArea") || raw("place") || (en ? "the competent local Court" : "संबंधित सक्षम");
    return types.map((t, i) => {
        const title = en ? (titlesEn[t] || titles[t]) : titles[t];
        const docId = `LP-${dateCode}-${folioCode}-${docCodes[t] || "DOC"}`;
        const copyTxt = raw("copy") || (en ? "ORIGINAL COPY" : "मूळ प्रत (ORIGINAL)");
        const qrPayload = `ID:${docId}|L:${raw("lender").slice(0, 28)}|LIC:${raw("licence").slice(0, 20)}|B:${raw("borrower").slice(0, 28)}|AMT:${raw("amount") || "0"}|DT:${raw("loan") || raw("date")}`;
        const qrHtml = showQr ? `<div class="lpQrBox">${renderQrSvg(qrPayload)}<span>${esc(docId)}</span></div>` : "";
        const photoHtml = showPhoto ? `<div class="lpPhotoBox">${en ? "Affix<br>Passport<br>Photo" : "पासपोर्ट<br>फोटो<br>चिकटवा"}</div>` : "";
        const metaLine = [
            `${en ? "Doc ID" : "दस्तऐवज क्र."}: <b>${esc(docId)}</b>`,
            includeKey("folio") ? `${en ? "Folio" : "खाते क्र."}: <b>${inlineVal("folio")}</b>` : "",
            includeKey("place") ? `${en ? "Place" : "ठिकाण"}: ${inlineVal("place")}` : "",
            includeKey("date") ? `${en ? "Date" : "दिनांक"}: <b>${inlineVal("date")}</b>` : ""
        ].filter(Boolean).join("  |  ");
        let body = "";
        let signRoles = [
            { label: en ? "Borrower Signature" : "कर्जदाराची स्वाक्षरी", name: raw("borrower"), thumb: true }
        ];
        if (t === "form") {
            const fRows = [];
            let fNo = 1;
            const numLbl = (enTxt, mrTxt) => {
                const n = fNo++;
                const prefix = en ? `${n}. ` : String(n).replace(/\d/g, (c) => "०१२३४५६७८९"[Number(c)]) + ". ";
                return prefix + (en ? enTxt : mrTxt);
            };
            if (includeKey("borrower") || includeKey("address"))
                fRows.push(row(numLbl("Borrower Name & Address", "कर्जदाराचे नाव व पत्ता"), `<b>${val("borrower")}</b>${includeKey("address") ? `<br>${val("address")}` : ""}`, !has("borrower") && !has("address"), true));
            if (includeKey("amount"))
                fRows.push(row(numLbl("Loan Amount (Figures & Words)", "कर्जाची रक्कम (अंकी व अक्षरी)"), `<b>${amtText}</b>`, !has("amount")));
            if (includeKey("loan"))
                fRows.push(row(numLbl("Date of Loan", "कर्ज दिल्याचा दिनांक"), val("loan"), !has("loan")));
            if (includeKey("due"))
                fRows.push(row(numLbl("Due Date of Repayment", "परतफेडीचा दिनांक"), val("due"), !has("due")));
            if (includeKey("rate"))
                fRows.push(row(numLbl("Rate of Simple Interest", "साध्या व्याजाचा वार्षिक दर"), val("rate"), !has("rate")));
            if (includeKey("business") || includeKey("type")) {
                const bt = [has("business") ? esc(raw("business")) : "", has("type") ? esc(raw("type")) : ""].filter(Boolean).join(" • ");
                fRows.push(row(numLbl("Purpose & Security Type", "व्यवसायाचा प्रकार व कर्जाचा प्रकार"), bt || penBlank("type"), !bt));
            }
            if (includeKey("security"))
                fRows.push(row(numLbl("Particulars of Security / Pledge", "तारणाचा तपशील, वजन व अंदाजित मूल्य"), val("security"), !has("security"), true));
            if (includeKey("papers"))
                fRows.push(row(numLbl("Documents Executed", "करून घेतलेल्या कागदपत्रांचा तपशील"), val("papers"), !has("papers"), true));
            if (includeKey("terms"))
                fRows.push(row(numLbl("Special Terms (if any)", "विशेष अटी"), val("terms"), !has("terms"), true));
            if (includeKey("other"))
                fRows.push(row(numLbl("Other Particulars", "इतर संबंधित माहिती"), val("other"), !has("other"), true));
            if (includeKey("lender") || includeKey("office") || includeKey("licence")) {
                fRows.push(row(numLbl("Money-Lender Details & Licence", "सावकाराचे नाव, पत्ता व परवाना क्र."), `${val("lender")}${has("office") ? `, ${esc(raw("office"))}` : ""}${has("licence") ? ` (परवाना क्र.: ${esc(raw("licence"))})` : ""}`, !has("lender"), true));
            }
            body = `<div class="lpSubBanner">${en ? "See Section 24(2)(a) & Rule 18 — Statement Showing Particulars of Loan Terms" : "कलम २४(२)(अ) व नियम १८ पहा — कर्जाच्या अटींचा तपशील दर्शविणारे वैधानिक विवरणपत्र"}</div>` +
                (fRows.length ? `<table class="lpTbl"><tbody>${fRows.join("")}</tbody></table>` : "") +
                `<p class="lpNote">${en
                    ? "Statutory Note (Sec. 24 & 31): Simple interest only (no compound interest), subject to statutory limits under Section 31. One copy delivered to debtor within 30 days of loan advance."
                    : "वैधानिक टीप (कलम २४ व ३१): केवळ साधे व्याज आकारले जाईल (चक्रवाढ व्याज नाही), जे कलम ३१ च्या मर्यादेत राहील. या विवरणपत्राची एक प्रत कर्ज दिल्यापासून ३० दिवसांच्या आत कर्जदारास देणे बंधनकारक आहे."}</p>`;
            signRoles = [
                { label: en ? "Borrower Acknowledgement" : "कर्जदाराची पोच स्वाक्षरी", name: raw("borrower"), thumb: true },
                { label: en ? "Licensed Money-Lender" : "परवानाधारक सावकाराची स्वाक्षरी", name: raw("lender"), seal: true }
            ];
        }
        else if (t === "note") {
            body = partyBox +
                tableFromKeys("age work loan rate mode ref") +
                `<div class="lpPromiseBox">
          <div class="lpStampBox">${en ? "Affix Revenue<br>Stamp Here<br>(Sign Across)" : "लागू महसूल तिकीट<br>येथे चिकटवा<br>(त्यावर सही करा)"}</div>
          <p>${en
                    ? `ON DEMAND, I, <b>${inlineVal("borrower")}</b>, for value received, unconditionally promise to pay to <b>${inlineVal("lender")}</b> or order the sum of <b>${amtInline}</b> together with simple interest thereon${includeKey("rate") ? ` at the rate of <b>${inlineVal("rate")}</b>` : ""}${includeKey("loan") ? ` from ${inlineVal("loan")}` : ""} until full repayment, subject to applicable statutory limits.`
                    : `मागणी होताच मी, <b>${inlineVal("borrower")}</b>, प्राप्त मूल्याच्या बदल्यात <b>${inlineVal("lender")}</b> यांना किंवा त्यांच्या आदेशानुसार <b>${amtInline}</b> ही निश्चित रक्कम${includeKey("loan") ? ` कर्ज दिनांक ${inlineVal("loan")} पासून` : ""}${includeKey("rate") ? ` द.सा.द.शे. <b>${inlineVal("rate")}</b>` : ""} लागू सरळ व्याजासह बिनशर्त अदा करण्याचे वचन देतो / देते.`}</p>
        </div>` +
                `<p class="lpNote">${en
                    ? "Declaration (Sec. 42, Maharashtra Money-Lending Act, 2014): All material particulars including amount, date and interest rate have been duly filled in and read over before signing."
                    : "घोषणापत्र (कलम ४२, महाराष्ट्र सावकारी अधिनियम, २०१४): या वचनचिठ्ठीतील रक्कम, दिनांक व व्याजदर इत्यादी सर्व मजकूर पूर्ण भरून वाचून समजून घेतल्यानंतरच स्वाक्षरी केली आहे."}</p>`;
            signRoles = [
                { label: en ? "Borrower Signature" : "कर्जदाराची स्वाक्षरी", name: raw("borrower"), thumb: true },
                { label: en ? "Money-Lender Verification" : "सावकाराची स्वाक्षरी", name: raw("lender"), seal: true }
            ];
        }
        else if (t === "form11") {
            const pPaid = has("paidPrincipal") && price(raw("paidPrincipal")) ? toPaise(raw("paidPrincipal")) : 0n;
            const iPaid = has("paidInterest") && price(raw("paidInterest")) ? toPaise(raw("paidInterest")) : 0n;
            const totalPaid = pPaid + iPaid;
            const totalPaidTxt = totalPaid > 0n ? `${formatPaiseInr(totalPaid)} (${esc(amountWords(totalPaid))})` : penBlank("amount");
            body = `<div class="lpSubBanner">${en ? "See Section 24(4) & Rule 18 — Statutory Receipt for Repayment of Loan / Interest" : "कलम २४(४) व नियम १८ पहा — कर्ज / व्याज परतफेडीची वैधानिक पावती"}</div>` +
                partyBox +
                `<table class="lpTbl"><tbody>
          ${includeKey("receiptNo") ? row(en ? "Receipt No." : "पावती क्रमांक", val("receiptNo"), !has("receiptNo")) : ""}
          ${(includeKey("loan") || includeKey("amount")) ? row(en ? "Original Loan Date & Amount" : "मूळ कर्ज दिनांक व रक्कम", `${inlineVal("loan")} • ${amtInline}`, !has("loan") && !has("amount")) : ""}
          ${includeKey("paidPrincipal") ? row(en ? "Amount Received Towards Principal" : "मुद्दलापोटी जमा रक्कम", val("paidPrincipal"), !has("paidPrincipal")) : ""}
          ${includeKey("paidInterest") ? row(en ? "Amount Received Towards Simple Interest" : "साध्या व्याजापोटी जमा रक्कम", val("paidInterest"), !has("paidInterest")) : ""}
          <tr class="lpTotalRow"><th>${en ? "TOTAL AMOUNT RECEIVED" : "एकूण जमा रक्कम (अंकी व अक्षरी)"}</th><td><b>${totalPaidTxt}</b></td></tr>
          ${(includeKey("mode") || includeKey("ref")) ? row(en ? "Mode & Reference" : "भरणा पद्धत व संदर्भ", [has("mode") ? esc(raw("mode")) : "", has("ref") ? esc(raw("ref")) : ""].filter(Boolean).join(" • ") || penBlank("ref"), !has("mode") && !has("ref")) : ""}
          ${includeKey("balance") ? row(en ? "Remaining Principal Balance" : "शिल्लक बाकी मुद्दल", val("balance"), !has("balance")) : ""}
          ${includeKey("interest") ? row(en ? "Remaining Arrears Interest" : "शिल्लक थकीत व्याज", val("interest"), !has("interest")) : ""}
        </tbody></table>` +
                `<p class="lpNote">${en
                    ? "Issued forthwith under Section 24(4) of the Maharashtra Money-Lending (Regulation) Act, 2014."
                    : "महाराष्ट्र सावकारी (नियमन) अधिनियम, २०१४ च्या कलम २४(४) अन्वये ही वैधानिक भरणा पावती तात्काळ देण्यात येत आहे."}</p>`;
            signRoles = [
                { label: en ? "Payer / Borrower Signature" : "भरणा करणाऱ्याची सही", name: raw("borrower"), thumb: true },
                { label: en ? "Money-Lender Signature" : "सावकाराची स्वाक्षरी", name: raw("lender"), seal: true }
            ];
        }
        else if (t === "form12") {
            body = `<div class="lpSubBanner">${en ? "See Section 24(5) & Rule 18 — Statutory Receipt for Pledged Article / Security" : "कलम २४(५) व नियम १८ पहा — तारण / गहाण वस्तूची वैधानिक पावती"}</div>` +
                partyBox +
                loanSummaryLine +
                tableFromKeys("type security pledgeWeight pledgeValue due terms") +
                `<p class="lpNote">${en
                    ? "Under Section 24(5) of the Act, the pledged security described above is held strictly as security for the said loan and shall be restored intact upon full repayment of principal and lawful simple interest."
                    : "महाराष्ट्र सावकारी अधिनियम, २०१४ च्या कलम २४(५) अन्वये वरील तारण वस्तू केवळ सदर कर्जाच्या सुरक्षेसाठी ठेवली असून, संपूर्ण मुद्दल व कायदेशीर व्याज भरल्यानंतर ती सुस्थितीत परत केली जाईल."}</p>` +
                `<div class="lpReleaseBox"><b>${en ? "Endorsement on Redemption / Release:" : "तारण सोडवणूक पोच (कर्ज पूर्णफेड झाल्यावर भरावयाचे):"}</b><br>${en ? "Received back the above pledged article(s) in intact condition on Date: ____________  Borrower Sign: ______________" : "वरील तारण वस्तू पूर्णपणे सुस्थितीत परत मिळाल्या. दिनांक: ______________  कर्जदाराची सही: ________________"}</div>`;
            signRoles = [
                { label: en ? "Borrower / Pledger" : "तारण देणारा (कर्जदार) सही", name: raw("borrower"), thumb: true },
                { label: en ? "Money-Lender / Pawnbroker" : "सावकाराची स्वाक्षरी", name: raw("lender"), seal: true }
            ];
        }
        else if (t === "form14") {
            body = `<div class="lpSubBanner">${en ? "See Section 25(1) & Rule 20 — Annual Statement of Accounts (Deliverable within 45 days of year-end)" : "कलम २५(१) व नियम २० पहा — वार्षिक हिशोब विवरणपत्र (आर्थिक वर्ष संपल्यापासून ४५ दिवसांत देय)"}</div>` +
                partyBox +
                `<table class="lpTbl"><tbody>
          ${includeKey("finYear") ? row(en ? "Accounting / Financial Year" : "आर्थिक वर्ष", val("finYear"), !has("finYear")) : ""}
          ${(includeKey("loan") || includeKey("amount")) ? row(en ? "Original Loan Date & Amount" : "मूळ कर्ज दिनांक व रक्कम", `${inlineVal("loan")} • ${amtInline}`, !has("loan") && !has("amount")) : ""}
          ${includeKey("rate") ? row(en ? "Agreed Rate of Simple Interest" : "लागू सरळ व्याजदर", val("rate"), !has("rate")) : ""}
          ${includeKey("openPrincipal") ? row(en ? "Opening Principal Balance" : "वर्षाच्या आरंभीचे बाकी मुद्दल", val("openPrincipal"), !has("openPrincipal")) : ""}
          ${includeKey("openInterest") ? row(en ? "Opening Interest Arrears" : "वर्षाच्या आरंभीचे थकीत व्याज", val("openInterest"), !has("openInterest")) : ""}
          ${includeKey("yearAdvances") ? row(en ? "Fresh Loans / Advances During Year" : "वर्षात दिलेले नवीन कर्ज", val("yearAdvances"), !has("yearAdvances")) : ""}
          ${includeKey("yearRepaidP") ? row(en ? "Total Principal Repaid During Year" : "वर्षात जमा झालेले मुद्दल", val("yearRepaidP"), !has("yearRepaidP")) : ""}
          ${includeKey("yearRepaidI") ? row(en ? "Total Interest Repaid During Year" : "वर्षात जमा झालेले व्याज", val("yearRepaidI"), !has("yearRepaidI")) : ""}
          ${includeKey("balance") ? `<tr class="lpTotalRow"><th>${en ? "Closing Principal Balance" : "वर्षअखेर बाकी मुद्दल"}</th><td><b>${val("balance")}</b></td></tr>` : ""}
          ${includeKey("interest") ? `<tr class="lpTotalRow"><th>${en ? "Closing Simple Interest Arrears" : "वर्षअखेर थकीत साधे व्याज"}</th><td><b>${val("interest")}</b></td></tr>` : ""}
        </tbody></table>` +
                `<p class="lpNote">${en
                    ? "Issued under Section 25(1) of the Maharashtra Money-Lending (Regulation) Act, 2014. Simple interest only; no interest is capitalized into principal."
                    : "महाराष्ट्र सावकारी (नियमन) अधिनियम, २०१४ च्या कलम २५(१) अन्वये वार्षिक हिशोब विवरणपत्र. थकीत व्याज मुद्दलात समाविष्ट केलेले नाही."}</p>`;
            signRoles = [
                { label: en ? "Borrower Acknowledgement" : "कर्जदाराची पोच स्वाक्षरी", name: raw("borrower"), thumb: true },
                { label: en ? "Money-Lender Signature" : "सावकाराची स्वाक्षरी", name: raw("lender"), seal: true }
            ];
        }
        else if (t === "form15") {
            body = `<div class="lpSubBanner">${en ? "See Sections 24 & 25, Rule 22 — Statutory Debtor's Passbook" : "कलम २४ व २५, नियम २२ पहा — कर्जदाराचे वैधानिक पासबुक"}</div>` +
                partyBox +
                loanSummaryLine +
                tableFromKeys("type finYear balance interest") +
                (passbookRowsHtml
                    ? `<h3 class="lpSecTitle">${en ? "Transaction Ledger Entries" : "व्यवहार व परतफेड नोंद तक्ता"}</h3>${passbookRowsHtml}`
                    : `<table class="lpTbl"><thead><tr><th>${en ? "Date" : "दिनांक"}</th><th>${en ? "Particulars" : "तपशील"}</th><th>${en ? "Principal (₹)" : "मुद्दल (₹)"}</th><th>${en ? "Interest (₹)" : "व्याज (₹)"}</th><th>${en ? "Sign" : "सही"}</th></tr></thead><tbody><tr class="lpBlankRow"><td>&nbsp;</td><td>&nbsp;</td><td>&nbsp;</td><td>&nbsp;</td><td>&nbsp;</td></tr><tr class="lpBlankRow"><td>&nbsp;</td><td>&nbsp;</td><td>&nbsp;</td><td>&nbsp;</td><td>&nbsp;</td></tr><tr class="lpBlankRow"><td>&nbsp;</td><td>&nbsp;</td><td>&nbsp;</td><td>&nbsp;</td><td>&nbsp;</td></tr></tbody></table>`);
            signRoles = [
                { label: en ? "Borrower Signature" : "कर्जदाराची सही", name: raw("borrower"), thumb: true },
                { label: en ? "Money-Lender Signature" : "सावकाराची स्वाक्षरी", name: raw("lender"), seal: true }
            ];
        }
        else if (t === "guarantee" || t === "consent") {
            const capText = has("cap") && price(raw("cap")) ? `${money(raw("cap"))} (${esc(amountWords(toPaise(raw("cap"))))})` : inlineBlank;
            body = partyBox +
                loanSummaryLine +
                tableFromKeys(t === "guarantee" ? "surety residence phone cap until due" : "surety residence cap until") +
                `<p class="lpPara">${en
                    ? `I, <b>${inlineVal("surety")}</b>, have read and understood the terms of the above loan transaction. I hereby voluntarily give my free consent to act as Guarantor / Surety for this specific loan.`
                    : `मी, <b>${inlineVal("surety")}</b>, वरील कर्जाच्या सर्व अटी वाचल्या व समजून घेतल्या आहेत. मी कोणत्याही दबावाशिवाय या विशिष्ट व्यवहारासाठी जामीनदार राहण्यास स्वेच्छेने संमती देतो / देते.`}</p>` +
                (t === "guarantee"
                    ? `<p class="lpPara">${en
                        ? `Under Sections 126 and 128 of the Indian Contract Act, 1872, in the event of default by the Borrower, I guarantee repayment of the unpaid principal and lawful simple interest up to a maximum cap of <b>${capText}</b>${includeKey("until") ? ` valid until ${inlineVal("until")}` : ""}. This guarantee is strictly restricted to this transaction and does not extend to future or unrelated loans.`
                        : `भारतीय करार अधिनियम, १८७२ च्या कलम १२६ व १२८ अन्वये, कर्जदाराने देय रक्कम न भरल्यास मी या कर्जाचे बाकी मुद्दल व कायदेशीर साधे व्याज मिळून एकूण कमाल <b>${capText}</b> मर्यादेत अदा करण्याची हमी देतो / देते. ही हमी केवळ या विशिष्ट व्यवहारापुरती मर्यादित असून इतर किंवा भावी कर्जांसाठी लागू नाही.`}</p>`
                    : "");
            signRoles = t === "guarantee"
                ? [
                    { label: en ? "Guarantor / Surety" : "जामीनदाराची सही", name: raw("surety"), thumb: true },
                    { label: en ? "Borrower" : "कर्जदाराची सही", name: raw("borrower"), thumb: true },
                    { label: en ? "Money-Lender" : "सावकाराची सही", name: raw("lender"), seal: true }
                ]
                : [
                    { label: en ? "Guarantor / Surety" : "जामीनदाराची स्वाक्षरी", name: raw("surety"), thumb: true },
                    { label: en ? "Money-Lender" : "सावकाराची स्वाक्षरी", name: raw("lender"), seal: true }
                ];
        }
        else if (t === "info") {
            body = partyBox +
                loanSummaryLine +
                tableFromKeys(groups.info) +
                `<p class="lpPara">${en ? "I hereby declare that the information furnished above is true and correct to the best of my knowledge." : "वरील सर्व माहिती माझ्या माहिती व विश्वासानुसार खरी व बरोबर आहे."}</p>`;
            signRoles = [
                { label: en ? "Guarantor Signature" : "जामीनदाराची स्वाक्षरी", name: raw("surety"), thumb: true },
                { label: en ? "Verified By (Lender)" : "पडताळणी (सावकार)", name: raw("lender"), seal: true }
            ];
        }
        else if (t === "terms") {
            body = partyBox +
                loanSummaryLine +
                tableFromKeys(groups.terms) +
                `<p class="lpPara">${en ? "I have read, understood, and voluntarily accepted the loan terms, simple interest rate, and repayment schedule stated above." : "वरील कर्जाच्या सर्व अटी, सरळ व्याजदर व परतफेडीची पद्धत मी वाचून समजून घेतली असून ती मला पूर्णपणे मान्य आहे."}</p>`;
            signRoles = [
                { label: en ? "Borrower Signature" : "कर्जदाराची स्वाक्षरी", name: raw("borrower"), thumb: true },
                { label: en ? "Money-Lender Signature" : "सावकाराची स्वाक्षरी", name: raw("lender"), seal: true }
            ];
        }
        else if (t === "receipt") {
            body = partyBox +
                loanSummaryLine +
                tableFromKeys(groups.receipt) +
                `<p class="lpPara">${en ? "I acknowledge receipt of true copies of the above-mentioned loan documents. Note: This is a document receipt and not a cash/money payment receipt." : "वर नमूद केलेल्या कागदपत्रांच्या प्रती मला सुस्थितीत मिळाल्या आहेत. टीप: ही कागदपत्रांची पोचपावती असून रकमेची पावती नाही."}</p>`;
            signRoles = [
                { label: en ? "Recipient Signature" : "प्रत स्वीकारणाऱ्याची स्वाक्षरी", name: raw("recipient") || raw("borrower"), thumb: true },
                { label: en ? "Issued By (Lender)" : "प्रत देणारा (सावकार)", name: raw("lender"), seal: true }
            ];
        }
        else if (t === "balance") {
            body = partyBox +
                loanSummaryLine +
                tableFromKeys(groups.balance) +
                `<p class="lpNote">${en ? "Note: Accrued simple interest is kept separate and is not capitalized into principal. This statement is an account summary and not a fresh loan or promissory note." : "टीप: थकीत साधे व्याज मुद्दलात समाविष्ट केलेले नाही. हे विद्यमान खात्याचे हिशोब विवरणपत्र असून नवीन कर्ज किंवा वचनचिठ्ठी नाही."}</p>`;
            signRoles = [
                { label: en ? "Borrower Verification" : "कर्जदाराची सही", name: raw("borrower"), thumb: true },
                { label: en ? "Money-Lender Signature" : "सावकाराची स्वाक्षरी", name: raw("lender"), seal: true }
            ];
        }
        else if (t === "noc") {
            body = `<div class="lpSubBanner">${en ? "FULL LOAN SATISFACTION, DISCHARGE & NO OBJECTION CERTIFICATE" : "संपूर्ण कर्ज पूर्णफेड, मुक्तता व ना-हरकत प्रमाणपत्र (NOC)"}</div>` +
                partyBox +
                loanSummaryLine +
                tableFromKeys("closureDate mode ref returnedDocs") +
                `<p class="lpPara">${en
                    ? `This is to certify that <b>${inlineVal("borrower")}</b> has fully repaid the principal and accrued simple interest against the above loan${includeKey("closureDate") ? ` on <b>${inlineVal("closureDate")}</b>` : ""}. No amount remains due or payable in respect of this account. All original promissory notes / securities / pledged articles${includeKey("returnedDocs") ? ` (${inlineVal("returnedDocs")})` : ""} have been duly cancelled and returned.`
                    : `याद्वारे प्रमाणित करण्यात येते की, कर्जदार <b>${inlineVal("borrower")}</b> यांनी वरील कर्जाची संपूर्ण मुद्दल व देय साधे व्याज${includeKey("closureDate") ? ` दिनांक <b>${inlineVal("closureDate")}</b> रोजी` : ""} पूर्णपणे अदा केले आहे. सदर खात्यापोटी कोणतीही रक्कम बाकी नाही. संबंधित मूळ वचनचिठ्ठी / कागदपत्रे / तारण वस्तू${includeKey("returnedDocs") ? ` (${inlineVal("returnedDocs")})` : ""} रद्द करून परत करण्यात आल्या आहेत.`}</p>`;
            signRoles = [
                { label: en ? "Borrower (Docs Received)" : "कर्जदार (कागदपत्रे परत मिळाली)", name: raw("borrower"), thumb: true },
                { label: en ? "Licensed Money-Lender" : "परवानाधारक सावकाराची स्वाक्षरी", name: raw("lender"), seal: true }
            ];
        }
        else if (t === "guarantorNotice") {
            const adv = Boolean(raw("advName"));
            const nDays = raw("noticeDays") || "15";
            const balPaise = price(raw("balance")) ? toPaise(raw("balance")) : 0n;
            const intPaise = price(raw("interest")) ? toPaise(raw("interest")) : 0n;
            const totPaise = balPaise + intPaise;
            const hasTotals = price(raw("balance")) || price(raw("interest"));
            const totStr = hasTotals ? formatPaiseInr(totPaise) : "";
            const totWords = hasTotals ? amountWords(totPaise) : "";
            const dispatchTxt = raw("dispatchMode") || (en ? "BY SPEED POST WITH A.D. / RPAD" : "पोहोच पुराव्यासह स्पीड पोस्टद्वारे");
            const noticeNoTxt = raw("noticeNo") || docId;
            const nRow = (lbl, k, suffix = "") => {
                if (!includeKey(k))
                    return "";
                return `<tr><th>${esc(lbl)}</th><td>${val(k)}${has(k) ? suffix : ""}</td></tr>`;
            };
            const ovPeriod = (includeKey("overdueFrom") || includeKey("overdueTo"))
                ? `<tr><th>${en ? "Overdue Interest Period" : "थकीत व्याजाचा कालावधी"}</th><td>${has("overdueFrom") ? esc(fmtDate(raw("overdueFrom"))) : "____ / ____ / ______"} ${en ? "to" : "ते"} ${has("overdueTo") ? esc(fmtDate(raw("overdueTo"))) : "____ / ____ / ______"}</td></tr>`
                : "";
            const lastPayRow = (includeKey("lastPayDate") || includeKey("lastPayAmt"))
                ? `<tr><th>${en ? "Last Payment (if any)" : "शेवटचा भरणा, असल्यास"}</th><td>${en ? "Date:" : "दिनांक:"} ${has("lastPayDate") ? esc(fmtDate(raw("lastPayDate"))) : "____ / ____ / ______"} &nbsp;|&nbsp; ${en ? "Amount:" : "रक्कम:"} ${has("lastPayAmt") ? esc(money(raw("lastPayAmt"))) : "₹ ______________"}</td></tr>`
                : "";
            const bankRows = [
                nRow(en ? "Account Holder Name" : "खातेदाराचे नाव", "bankHolder"),
                nRow(en ? "Bank & Branch" : "बँक व शाखा", "bankBranch"),
                nRow(en ? "Account No." : "खाते क्र.", "bankAcc"),
                nRow(en ? "IFSC Code" : "आयएफएससी (IFSC)", "bankIfsc")
            ].filter(Boolean).join("");
            const encTxt = has("enclosures")
                ? esc(raw("enclosures"))
                : (en ? "Copy of Written Deed of Guarantee, Loan Account Ledger Extract & Month-wise Simple Interest Statement." : "लेखी हमीपत्र, कर्ज खाते उतारा व महिनानिहाय व्याजाचा हिशोब.");
            body =
                `<div class="lpLegalBanner">${en ? "STATUTORY LEGAL DEMAND NOTICE • WITHOUT PREJUDICE • ALL LEGAL RIGHTS RESERVED" : "कायदेशीर मागणी नोटीस • WITHOUT PREJUDICE • सर्व कायदेशीर हक्क अबाधित"}</div>` +
                    `<div class="lpLegalDispatch"><span>📮 ${esc(dispatchTxt)}</span><span><b>${en ? "Notice No.:" : "नोटीस क्र.:"}</b> ${esc(noticeNoTxt)}${includeKey("contact") && has("contact") ? ` &nbsp;|&nbsp; <b>${en ? "Contact:" : "संपर्क:"}</b> ${esc(raw("contact"))}` : ""}</span></div>` +
                    `<div class="lpLegalTo">` +
                    `<div><b>${en ? "To, Shri / Smt.:" : "प्रति, श्री. / सौ.:"}</b> ${inlineVal("surety")}</div>` +
                    (includeKey("residence") ? `<div><b>${en ? "Address:" : "पत्ता:"}</b> ${inlineVal("residence")}</div>` : "") +
                    (includeKey("phone") ? `<div><b>${en ? "Mobile:" : "मोबाईल क्र.:"}</b> ${inlineVal("phone")}</div>` : "") +
                    `</div>` +
                    `<div class="lpLegalSubj"><b>${en ? "Subject:" : "विषय –"}</b> ${en ? "Final Legal Demand for Repayment of Due Principal & Overdue Simple Interest under Written Deed of Guarantee (Sections 126, 127 & 128, Indian Contract Act, 1872)" : "लेखी हमीपत्रानुसार देय मुद्दल व थकीत व्याजाच्या परतफेडीची अंतिम कायदेशीर मागणी"}</div>` +
                    `<p class="lpPara">${en ? "Sir / Madam," : "महोदय / महोदया,"}</p>` +
                    `<div class="lpLegalSec">${en ? "1. Loan Transaction & Written Guarantee" : "१. कर्ज व्यवहार व लेखी हमी"}</div>` +
                    `<p class="lpPara">${adv
                        ? (en
                            ? `Under instructions from and on behalf of my client <b>${inlineVal("lender")}</b> (Licensed Money-Lender${has("licence") ? `, Licence No. ${esc(raw("licence"))}` : ""}), I hereby serve upon you this Final Legal Demand Notice. My client advanced a loan to the Borrower named below relying upon your written Guarantee. At the time of disbursement, you executed the Deed of Guarantee as Guarantor / Surety and accepted personal liability to repay principal and lawful simple interest upon default by the Borrower.`
                            : `माझे अशील <b>${inlineVal("lender")}</b> (परवानाधारक सावकार${has("licence") ? `, परवाना क्र. ${esc(raw("licence"))}` : ""}) यांच्या स्पष्ट सूचना व अधिकारावरून आपणास ही अंतिम कायदेशीर मागणी नोटीस देण्यात येत आहे. माझ्या अशिलांनी खाली नमूद केलेल्या कर्जदारास आपल्या लेखी हमीच्या आधारे कर्ज दिले. कर्ज देतानाच आपण जामीनदार म्हणून हमीपत्रावर स्वाक्षरी केली असून, कर्जदाराने देय रक्कम वेळेत न भरल्यास हमीपत्रातील अटींनुसार मुद्दल व व्याज भरण्याची वैयक्तिक जबाबदारी आपण स्वीकारली आहे.`)
                        : (en
                            ? `I advanced a loan to the Borrower named below relying upon your written Guarantee. At the time of advancing the loan, you signed the Deed of Guarantee as Guarantor / Surety and accepted personal liability to repay the due principal and lawful simple interest in terms of the Guarantee upon the Borrower's failure to pay on time.`
                            : `मी खाली नमूद केलेल्या कर्जदारास आपल्या लेखी हमीच्या आधारे कर्ज दिले. कर्ज देतानाच आपण जामीनदार म्हणून हमीपत्रावर स्वाक्षरी केली. कर्जदाराने देय रक्कम वेळेत न भरल्यास हमीपत्रातील अटींनुसार मुद्दल व व्याज भरण्याची वैयक्तिक जबाबदारी आपण स्वीकारली आहे.`)}</p>` +
                    `<table class="lpTbl">${[
                        nRow(en ? "Borrower Full Name" : "कर्जदाराचे पूर्ण नाव", "borrower"),
                        nRow(en ? "Borrower Address" : "कर्जदाराचा पत्ता", "address"),
                        nRow(en ? "Loan Account / Folio No." : "कर्ज खाते क्र.", "folio"),
                        nRow(en ? "Date of Loan" : "कर्ज दिल्याचा दिनांक", "loan"),
                        nRow(en ? "Original Principal ₹" : "मूळ कर्ज ₹", "amount"),
                        nRow(en ? "Annual Simple Interest Rate" : "वार्षिक साधा व्याजदर", "rate"),
                        nRow(en ? "Date of Guarantee Deed" : "हमीपत्राचा दिनांक", "guaranteeDate"),
                        nRow(en ? "Relevant Clause / Para No." : "संबंधित अट / परिच्छेद क्र.", "guaranteeClause"),
                        nRow(en ? "Scope & Maximum Cap of Guarantee" : "हमीची व्याप्ती व कमाल मर्यादा, असल्यास", "cap"),
                        nRow(en ? "Monthly Interest Due Date" : "दर महिन्याची व्याज देय तारीख", "monthlyDueDay"),
                        nRow(en ? "Principal Repayment Due Date" : "मुद्दलाची देय तारीख", "due")
                    ].filter(Boolean).join("")}</table>` +
                    `<div class="lpLegalSec">${en ? "2. Default Committed by the Borrower" : "२. कर्जदाराकडून झालेली थकबाकी"}</div>` +
                    `<p class="lpPara">${en
                        ? "The Borrower has failed to pay interest on the agreed due dates. Despite repeated follow-ups and reminders, the due interest for the period stated below has not been received. Consequently, relying upon your written Guarantee, this formal legal demand is hereby made upon you."
                        : "कर्जदाराने ठरलेल्या तारखांना व्याज भरलेले नाही. वारंवार पाठपुरावा करूनही खाली नमूद केलेल्या कालावधीचे देय व्याज प्राप्त झालेले नाही. त्यामुळे आपल्या लेखी हमीचा आधार घेऊन ही कायदेशीर मागणी करीत आहे."}</p>` +
                    ((ovPeriod || lastPayRow || includeKey("followupDates"))
                        ? `<table class="lpTbl">${ovPeriod}${lastPayRow}${nRow(en ? "Follow-up / Reminder Dates" : "पाठपुरावा केलेल्या तारखा", "followupDates")}</table>`
                        : "") +
                    `<div class="lpLegalSec">${en ? "3. Statement of Due Amount & Enforcement of Guarantee" : "३. देय रकमेचा तपशील व हमीची अंमलबजावणी"}</div>` +
                    `<p class="lpPara">${en
                        ? "Under Sections 126, 127 and 128 of the Indian Contract Act, 1872, unless otherwise provided in the contract of guarantee, the liability of the surety is co-extensive with that of the principal debtor. Having regard to the terms and limit of your Guarantee and after deducting all amounts received, the following legally due amount is demanded from you:"
                        : "भारतीय करार अधिनियम, १८७२ च्या कलम १२६, १२७ व १२८ नुसार, हमी करारात वेगळी तरतूद नसल्यास जामीनदाराचे दायित्व मूळ कर्जदाराच्या दायित्वाइतके (co-extensive) असते. आपल्या हमीपत्रातील अटी व मर्यादा विचारात घेऊन, सर्व प्राप्त रकमा वजा केल्यानंतर आपल्याकडून पुढील रकमेची मागणी करीत आहे:"}</p>` +
                    `<table class="lpTbl lpLegalDemandTbl">` +
                    `<tr><th>${en ? "Calculation Date" : "हिशोबाचा दिनांक"}</th><td>${has("date") ? esc(fmtDate(raw("date"))) : "____ / ____ / ______"}</td></tr>` +
                    `<tr><th>${en ? "A. Due & Overdue Principal under Guarantee" : "अ. हमीअंतर्गत सध्या देय व थकीत मुद्दल"}</th><td><b>${has("balance") ? esc(money(raw("balance"))) : "₹ __________________"}</b></td></tr>` +
                    `<tr><th>${en ? "B. Lawfully Due Overdue Simple Interest" : "ब. हमीअंतर्गत कायदेशीररीत्या देय थकीत साधे व्याज"}</th><td><b>${has("interest") ? esc(money(raw("interest"))) : "₹ __________________"}</b></td></tr>` +
                    `<tr class="lpLegalTotalRow"><th>${en ? "Total Legal Demand from You (A + B)" : "आपल्याकडून एकूण कायदेशीर मागणी (अ + ब)"}</th><td><b>${totStr ? esc(totStr) : "₹ __________________"}</b></td></tr>` +
                    `<tr><th>${en ? "Amount in Words" : "अक्षरी रुपये"}</th><td>${totWords ? `<b>${esc(totWords)}</b>` : inlineBlank}</td></tr>` +
                    `</table>` +
                    `<p class="lpNote">${en
                        ? "Statutory Note: Interest is claimed strictly within the statutory limits of Section 31 of the Maharashtra Money-Lending (Regulation) Act, 2014 (simple interest only, no compound interest). Principal not yet due is not included in this demand."
                        : "वैधानिक नोंद: महाराष्ट्र सावकारी (नियमन) अधिनियम, २०१४ च्या कलम ३१ मधील मर्यादांच्या अधीन राहून केवळ साध्या व्याजाची मागणी केली आहे. अद्याप देय न झालेले मुद्दल या मागणीत समाविष्ट केलेले नाही."}</p>` +
                    `<div class="lpLegalSec">${en ? "4. Final Demand & Time Limit for Payment / Reply" : "४. अंतिम मागणी व उत्तराची मुदत"}</div>` +
                    `<p class="lpPara">${en
                        ? `You are hereby called upon to deposit the above total demanded amount within <b>${esc(nDays)} days</b> from receipt of this Notice into the bank account stated below, furnish transaction proof, and obtain a formal payment receipt.`
                        : `ही नोटीस प्राप्त झाल्यापासून <b>${esc(nDays)} दिवसांच्या आत</b> वरील एकूण मागणीची रक्कम खालील खात्यात जमा करून व्यवहाराचा पुरावा पाठवावा व भरण्याची रीतसर पावती घ्यावी.`}</p>` +
                    (bankRows ? `<table class="lpTbl">${bankRows}</table>` : "") +
                    `<p class="lpPara">${en
                        ? "If you have any objection regarding the account calculation or scope of guarantee, send a written reply with supporting documents within the same period to the address above. If any payment has already been made, furnish its date, amount, and receipt so it can be verified and adjusted."
                        : "हिशोबाबाबत किंवा हमीच्या व्याप्तीबाबत आक्षेप असल्यास त्याच मुदतीत पुराव्यांसह लेखी उत्तर वरील पत्त्यावर पाठवावे. यापूर्वी भरणा केला असल्यास त्याची तारीख, रक्कम व पावती कळवावी; पडताळणीनंतर संबंधित रकमेचे समायोजन केले जाईल."}</p>` +
                    `<div class="lpLegalSec">${en ? "5. Civil Legal Action & Reservation of Rights" : "५. दिवाणी कार्यवाही व हक्क अबाधित"}</div>` +
                    `<p class="lpPara">${en
                        ? `Failing payment within the stipulated period, after considering any reply and documents received, ${adv ? "my client reserves the right" : "I reserve the right"} to institute appropriate civil recovery proceedings (including a Summary Suit under Order XXXVII of the Code of Civil Procedure, 1908, where applicable) before the competent Civil Court at <b>${esc(jurisTxt)}</b> to enforce your written Guarantee and recover the dues, together with pendente lite & future lawful interest and costs of litigation.`
                        : `वरील मुदतीत देय रकमेचा भरणा न झाल्यास, प्राप्त उत्तर व पुरावे विचारात घेऊन, आपल्या लेखी हमीच्या अंमलबजावणीसाठी आणि थकबाकीच्या वसुलीसाठी <b>${esc(jurisTxt)}</b> येथील सक्षम दिवाणी न्यायालयात (दिवाणी प्रक्रिया संहिता, १९०८ अंतर्गत) आपल्याविरुद्ध दिवाणी दावा दाखल करण्याचा हक्क राखून ठेवला आहे. दाव्यात कायद्यानुसार अनुज्ञेय व्याज व न्यायालयीन खर्चाचीही मागणी केली जाईल, ज्याचा निर्णय न्यायालयाच्या अधीन राहील.`}</p>` +
                    `<p class="lpPara"><b>${en ? "This Final Legal Notice is issued without prejudice to all other legal rights and remedies." : "माझे अन्य सर्व कायदेशीर हक्क व उपाय अबाधित ठेवून ही अंतिम कायदेशीर नोटीस देत आहे."}</b></p>` +
                    `<div class="lpRpadStrip"><div><b>${en ? "Enclosures:" : "सोबत जोडलेल्या प्रती:"}</b> ${encTxt}</div><div><b>${en ? "RPAD / Speed Post Tracking No.:" : "स्पीड पोस्ट / RPAD क्र.:"}</b> ${has("rpadNo") ? esc(raw("rpadNo")) : "____________________"}</div></div>`;
            signRoles = adv
                ? [
                    { label: en ? "Instructed & Approved by Client" : "अशील मान्यता स्वाक्षरी", name: raw("lender"), seal: true },
                    { label: en ? "Advocate Signature" : "अ‍ॅडव्होकेट स्वाक्षरी", name: [raw("advName"), raw("advBar")].filter(Boolean).join(" • ") }
                ]
                : [
                    { label: en ? "Licensed Money-Lender Signature" : "परवानाधारक सावकाराची स्वाक्षरी", name: raw("lender"), seal: true }
                ];
        }
        const readOverHtml = (showReadOver && t !== "guarantorNotice")
            ? `<div class="lpReadOver"><b>${en ? "Read-Over & Jurisdiction:" : "वाचून दाखविल्याचे प्रमाणपत्र व न्यायक्षेत्र:"}</b> ${en
                ? `The above contents were read over and explained in a language understood by the executant(s) and signed voluntarily. Subject to exclusive jurisdiction of competent Courts at <b>${esc(jurisTxt)}</b>.`
                : `वरील संपूर्ण मजकूर व रक्कम मला माझ्या समजणाऱ्या भाषेत वाचून दाखवून समजावून सांगण्यात आली असून ती मला पूर्णपणे मान्य आहे. या व्यवहारासंबंधी कोणताही वाद उद्भवल्यास केवळ <b>${esc(jurisTxt)}</b> येथील सक्षम न्यायालयाचे न्यायक्षेत्र लागू राहील.`}</div>`
            : "";
        const signCellsHtml = signRoles.map((r) => {
            const thumbBox = (showThumb && r.thumb) ? `<div class="lpThumbBox">${en ? "LTI /<br>Thumb" : "डावा<br>अंगठा"}</div>` : "";
            const stampAbove = (showSeal && r.seal)
                ? renderLenderSealAndSignMarkup(stamp, sig, { bizName: raw("lender"), licenceNo: raw("licence"), area: raw("licenceArea") || raw("place") })
                : "";
            const sealBox = (showSeal && r.seal && !stampAbove) ? `<div class="lpSealBox">${en ? "Office<br>Seal" : "सावकार<br>शिक्का"}</div>` : "";
            return `<div class="lpSignCell"><div class="lpSignRow">${thumbBox}<div class="lpSignCol">${stampAbove}<div class="lpSignLine"></div><b>${esc(r.label)}</b>${r.name ? `<span class="lpSignName">(${esc(r.name)})</span>` : ""}</div>${sealBox}</div></div>`;
        }).join("");
        const showW1 = includeKey("witness");
        const showW2 = includeKey("second");
        const witnessHtml = (showW1 || showW2)
            ? `<div class="lpWitnessGrid${showW1 && showW2 ? "" : " lpWitSingle"}">${showW1 ? `<div><b>${en ? "Witness 1:" : "साक्षीदार १:"}</b> ${has("witness") ? esc(raw("witness")) : '<span class="lpInlineBlank">&nbsp;</span>'}<div class="lpSignLine lpWitLine"></div><small>${en ? "Signature & Date" : "स्वाक्षरी व दिनांक"}</small></div>` : ""}${showW2 ? `<div><b>${en ? "Witness 2:" : "साक्षीदार २:"}</b> ${has("second") ? esc(raw("second")) : '<span class="lpInlineBlank">&nbsp;</span>'}<div class="lpSignLine lpWitLine"></div><small>${en ? "Signature & Date" : "स्वाक्षरी व दिनांक"}</small></div>` : ""}</div>`
            : "";
        const bottomStrip = `<div class="lpBottomStrip"><span>${esc(docId)}</span><span>${en ? "Borrower Initials: ________  |  Lender: ________" : "कर्जदार लघुस्वाक्षरी: ________  |  सावकार: ________"}</span><span>${en ? "Document" : "दस्तऐवज"} ${i + 1} / ${types.length}</span></div>`;
        const headBlock = `<div class="lpTopWrap"><div class="lpTopMain">${actBanner}<div class="lpBadgeRow"><span class="lpCopyBadge">${esc(copyTxt)}</span></div><h2>${esc(title)}</h2>${lenderMeta ? `<div class="lpLenderMeta">${lenderMeta}</div>` : ""}</div>${(qrHtml || photoHtml) ? `<div class="lpTopSide">${qrHtml}${photoHtml}</div>` : ""}</div><div class="lpMetaBar">${metaLine}</div>`;
        const stampBanner = stampMode ? `<div class="lpStampGuide">${en ? "Reserved 58mm Top Space for Maharashtra E-Stamp / Non-Judicial Stamp Paper" : "महाराष्ट्र ई-स्टॅम्प / ₹१००–₹५०० स्टॅम्प पेपरसाठी वरची 58mm जागा राखीव"}</div>` : "";
        return `<article class="lpSheet${stampMode ? " lpStampPaper" : ""}${showBorder ? " lpFramed" : ""}" data-sheet-type="${esc(t)}">${stampBanner}<div class="lpBody">${headBlock}${body}</div><footer class="lpFoot">${readOverHtml}<div class="lpSignGrid">${signCellsHtml}</div>${witnessHtml}${bottomStrip}</footer></article>`;
    }).join("");
}
const modalId = "loanPapers";
const documentChoices = ["वचनचिठ्ठी", "नमुना १०", "नमुना ११ (पावती)", "नमुना १२ (तारण)", "हमीपत्र", "संमतीपत्र", "ओळख पुरावा", "पत्ता पुरावा", "उत्पन्न पुरावा"];
const btn = (cmd, name, cls = "") => `<button type="button" class="${cls}" data-paper="${esc(cmd)}">${esc(name)}</button>`;
function field(k, d, incSet) {
    const attr = ` data-key="${k}"`, v = esc(d[k] || ""), checked = incSet.has(k);
    const ctrl = choices[k]
        ? `<select${attr}><option value="">निवडा (किंवा कोरे ठेवा)</option>${choices[k].map((x) => `<option ${d[k] === x ? "selected" : ""}>${esc(x)}</option>`).join("")}</select>`
        : `<input${attr} type="${dates.has(k) ? "date" : "text"}" ${moneyKeys.has(k) || k === "rate" || k === "phone" ? 'inputmode="decimal"' : ""} maxlength="320" value="${v}" placeholder="हाताने लिहायचे असल्यास कोरे ठेवा">`;
    return `<div class="lpFieldBox${checked ? " is-inc" : ""}"><div class="lpFieldHead"><label class="lpFieldChk"><input type="checkbox" data-inc-key="${k}" ${checked ? "checked" : ""}> <span>${esc(labels[k] || k)}</span></label><span class="lpIncBadge">${checked ? (v ? "PDF ✓" : "हाताने लिहा ✍️") : "वगळले"}</span></div>${ctrl}</div>`;
}
async function attachment(f) {
    if (f.type === "application/pdf" && f.size <= 500000 && await f.slice(0, 5).text() === "%PDF-") {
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
function buildPassbookTable(b, en) {
    const rows = [];
    if (b.loanDate || b.originalPrincipal) {
        rows.push({
            date: fmtDate(String(b.loanDate || "")),
            desc: en ? "Original Loan Disbursed" : "मूळ कर्ज वितरण",
            p: b.originalPrincipal ? formatPaiseInr(toPaise(b.originalPrincipal)) : "—",
            i: "—"
        });
    }
    for (const e of b.extraPrincipals || []) {
        if (!e.isCompound && e.amount && toPaise(e.amount) > 0n) {
            rows.push({
                date: fmtDate(String(e.date || "").slice(0, 10)),
                desc: en ? "Additional Principal" : "अतिरिक्त मुद्दल वितरण",
                p: formatPaiseInr(toPaise(e.amount)),
                i: "—"
            });
        }
    }
    const pays = b.payments;
    if (Array.isArray(pays)) {
        for (const pay of pays.slice(-24)) {
            const rec = pay;
            const amt = rec.amount ? formatPaiseInr(toPaise(String(rec.amount))) : "—";
            rows.push({
                date: fmtDate(String(rec.date || "").slice(0, 10)),
                desc: String(rec.note || rec.type || (en ? "Repayment" : "जमा / परतफेड")),
                p: String(rec.type || "").toLowerCase().includes("prin") ? amt : "—",
                i: !String(rec.type || "").toLowerCase().includes("prin") ? amt : "—"
            });
        }
    }
    if (!rows.length)
        return "";
    return `<table class="lpTbl lpCompact"><thead><tr><th>${en ? "Date" : "दिनांक"}</th><th>${en ? "Particulars" : "तपशील"}</th><th style="text-align:right">${en ? "Principal" : "मुद्दल"}</th><th style="text-align:right">${en ? "Interest" : "व्याज"}</th></tr></thead><tbody>${rows.map((r) => `<tr><td>${esc(r.date || "—")}</td><td>${esc(r.desc)}</td><td style="text-align:right">${esc(r.p)}</td><td style="text-align:right">${esc(r.i)}</td></tr>`).join("")}</tbody></table>`;
}
export function openLoanPapers(record) {
    const st = getState(), owner = st.user, b = st.borrowers.find((x) => x.id === record.id && !x.isDeleted);
    if (!owner || !b?.id)
        return;
    const uid = owner.uid, bid = b.id, demo = isDemoSandboxActive(), today = getIstTodayIso();
    const snapshot = (x) => JSON.stringify(x, (_, v) => (typeof v === "bigint" ? String(v) : v));
    const version = snapshot(b);
    let closed = false, busy = false;
    const active = () => !closed && getState().user === owner && !getState().ui.hideAmounts && !document.getElementById("vyajPinOverlay")
        && (!isPinEnabled() || isUnlockedInSession()) && demo === isDemoSandboxActive()
        && version === snapshot(getState().borrowers.find((x) => x.id === bid));
    if (!active())
        return showToast("खाते व लॉक तपासा.", "err");
    const p = createPrintDraft(b, today), pr = st.profile;
    const ledger = computeBorrowerLedger(b, today.slice(0, 7), { asOfIso: today });
    const fyYear = Number(today.slice(5, 7)) >= 4 ? `${today.slice(0, 4)}-${String(Number(today.slice(0, 4)) + 1).slice(2)}` : `${Number(today.slice(0, 4)) - 1}-${today.slice(2, 4)}`;
    const base = {
        closureDate: b.settlement?.date || "",
        lang: "mr",
        showBlanks: "0",
        stampMode: "0",
        showQr: "1",
        showThumb: "1",
        showSeal: "1",
        showPhoto: "0",
        showReadOver: "1",
        showBorder: "1",
        borrower: b.name || "",
        address: String(b.address || ""),
        lender: pr.bizName || pr.ownerName || "",
        office: pr.address || "",
        licence: pr.licenseNo || "",
        jurisdiction: "",
        folio: String(b.ledgerNo || bid),
        loan: p.loanDate,
        amount: p.originalPrincipal || (b.v17OpeningPrincipal != null ? moneyFromPaise(toPaise(b.v17OpeningPrincipal)) : ""),
        date: today,
        rate: p.annualRate,
        surety: p.guarantorName,
        balance: p.principal,
        interest: moneyFromPaise(ledger.pastDuePaise),
        openPrincipal: p.principal,
        openInterest: moneyFromPaise(ledger.pastDuePaise),
        finYear: fyYear,
        receiptNo: "R-" + today.replace(/-/g, "").slice(2) + "-" + String(b.ledgerNo || "01").slice(0, 4),
        copy: "मूळ प्रत (ORIGINAL)",
        noticeNo: "GN-" + today.replace(/-/g, "").slice(2) + "-" + String(b.ledgerNo || "01").slice(0, 4),
        contact: String(pr.phone || pr.selfWaNumber || ""),
        dispatchMode: "पोहोच पुराव्यासह स्पीड पोस्टद्वारे",
        guaranteeDate: p.loanDate,
        monthlyDueDay: p.loanDate && p.loanDate.length >= 10 ? ("दरमहा " + p.loanDate.slice(8, 10) + " तारीख") : "",
        overdueTo: today,
        noticeDays: "15",
        bankHolder: String(pr.bizName || pr.ownerName || ""),
        bankBranch: String(pr.bankName || ""),
        bankAcc: String(pr.bankAcc || ""),
        bankIfsc: String(pr.bankIfsc || ""),
        enclosures: "लेखी हमीपत्र, कर्ज खाते उतारा व महिनानिहाय व्याजाचा हिशोब."
    };
    const loans = [{ loan: base.loan, amount: base.amount }, ...(b.extraPrincipals || []).filter((e) => !e.isCompound && e.amount && toPaise(e.amount) > 0n)
            .map((e) => ({ loan: String(e.date || "").slice(0, 10), amount: moneyFromPaise(toPaise(e.amount)) }))];
    const people = [...new Set([base.surety, ...String(b.extraGuarantors || "").split(/[,;\n]/)].map((s) => s.trim()).filter(Boolean))];
    let transaction = 0, d = { ...base }, types = ["form"], history = [];
    const incSet = new Set(Object.keys(labels).filter((k) => Boolean((base[k] || "").trim())));
    const syncIncKeys = () => { d.incKeys = [...incSet].join(","); };
    syncIncKeys();
    const guard = () => { if (!closed && !active())
        closeModal(modalId); };
    const modal = openModal(modalId, "", {
        maxWidth: "940px",
        onClose: () => {
            closed = true;
            observer.disconnect();
            unsubscribe();
            card.onclick = card.oninput = card.onchange = null;
            card.replaceChildren();
            history = [];
            d = {};
            card.inert = false;
            document.querySelectorAll("#printArea .lpSheet").forEach((el) => el.remove());
        }
    });
    const card = modal.querySelector(".modal-card");
    const unsubscribe = subscribeStore(guard), observer = new MutationObserver(guard);
    observer.observe(document.body, { childList: true });
    const q = (s) => card.querySelector(s);
    function renderHtml(targetTypes) {
        syncIncKeys();
        return paperHtml(d, targetTypes, targetTypes.includes("form15") ? buildPassbookTable(b, d.lang === "en") : "", getSavedLenderStamp(uid), getSavedLenderSignature(uid));
    }
    function summary() {
        const err = paperProblem(d, types);
        const warns = paperWarnings(d, types, today);
        if (d.amount !== loans[transaction].amount || d.loan !== loans[transaction].loan || d.rate !== base.rate || d.balance !== base.balance || d.interest !== base.interest) {
            warns.push("मूळ लेजरपेक्षा तपशीलात बदल आहे (मूळ हिशोब बदलणार नाही).");
        }
        q(".lpStatus").textContent = err ? "❌ " + err : (warns.length ? "⚠️ " + warns.join(" • ") : "✅ प्रत्येक रकान्यापुढील चौकट (☑) टिक करून PDF मध्ये मोठी हाताने लिहिण्याची जागा किंवा भरलेला मजकूर घ्या.");
    }
    function draw() {
        syncIncKeys();
        const chk = (k, lbl) => `<label class="lpToggleChip"><input type="checkbox" data-meta-chk="${k}" ${d[k] !== "0" && d[k] ? "checked" : ""}> ${esc(lbl)}</label>`;
        const activeKeys = keysFor(types);
        card.innerHTML = `<div class="lpBar"><strong>⚖️ कर्ज कागदपत्रे Pro (महाराष्ट्र सावकारी कायदा २०१४) • ${esc(b.name)}</strong>${btn("close", "बंद करा", "sm")}</div>` +
            `<p style="margin:4px 0 8px;font-size:.82rem;">प्रत्येक ओळीपुढे <b>चौकट (☑)</b> दिली आहे — टिक करून रकाना कोरा ठेवल्यास PDF मध्ये <b>हाताने पेनाने लिहिण्यासाठी मोठी रिकामी जागा</b> येईल, आणि अनटिक केल्यास ती ओळ PDF मधून वगळली जाईल.</p>` +
            `<div class="lpBar">` +
            `<label style="font-size:.82rem;">भाषा: <select data-meta="lang"><option value="mr" ${d.lang !== "en" ? "selected" : ""}>मराठी (Statutory)</option><option value="en" ${d.lang === "en" ? "selected" : ""}>English (Maharashtra Act)</option></select></label>` +
            `</div>` +
            `<div class="lpBar lpToggleRow">` +
            chk("showBorder", "🖼️ कायदेशीर बॉर्डर फ्रेम") +
            chk("stampMode", "📜 ई-स्टॅम्प पेपर (वरती 58mm)") +
            chk("showQr", "📱 Doc ID + QR") +
            chk("showThumb", "👍 अंगठा बॉक्स") +
            chk("showSeal", "🔏 सावकार शिक्का") +
            chk("showPhoto", "🪪 फोटो बॉक्स") +
            chk("showReadOver", "⚖️ वाचून दाखवल्याचे घोषणापत्र") +
            `</div>` +
            `<div class="lpGrid">${Object.entries(titles).map(([k, v]) => `<label class="lpChkCard"><input type="checkbox" data-type="${k}" ${types.includes(k) ? "checked" : ""}> <span>${esc(v)}</span></label>`).join("")}</div>` +
            `<div class="lpBar">${btn("all", "सर्व १४ निवडा", "sm")}${btn("clear", "निवड साफ करा", "sm")}${btn("reset", "मूळ माहिती पुन्हा भरा", "sm")}</div>` +
            `<div class="lpBar">${loans.map((l, i) => btn("loan:" + i, (transaction === i ? "✓ " : "") + (i ? "अतिरिक्त " + i : "मूळ कर्ज") + " • " + l.loan + " ₹" + l.amount, "sm")).join("")}</div>` +
            (activeKeys.includes("surety") ? `<div class="lpBar">${people.map((name, i) => btn("person:" + i, name, "sm")).join("")}${btn("person:-1", "+ नवीन जामीनदार", "sm")}</div>` : "") +
            `<div class="lpBar"><span style="font-size:.8rem;font-weight:700;">PDF मध्ये कोणते रकाने घ्यायचे:</span>${btn("incAll", "☑️ सर्व रकाने PDF मध्ये घ्या (हाताने भरण्यासाठी)", "xs")}${btn("incFilled", "📝 फक्त भरलेलेच रकाने घ्या", "xs")}</div>` +
            `<div class="lpGrid">${activeKeys.map((k) => field(k, d, incSet)).join("")}</div>` +
            (types.includes("form") ? `<div class="lpBar"><span style="font-size:.8rem;font-weight:700;">कागदपत्रे जोडा:</span> ${documentChoices.map((v, i) => btn("attach:" + i, "+ " + v, "xs")).join("")}</div>` : "") +
            `<p class="lpStatus" role="status"></p>` +
            `<div class="lpBar">` +
            btn("print", `🖨️ Print / Save PDF (${types.length})`, "primary") +
            btn("preview", "👁️ पूर्वावलोकन", "teal") +
            btn("share", "📤 मजकूर शेअर", "sm") +
            (demo ? "" : btn("save", "💾 मसुदा जतन", "sm") + btn("history", "🕘 इतिहास व स्थिती", "sm")) +
            `</div>` +
            (types.length > 1 ? `<div class="lpBar"><span style="font-size:.78rem;font-weight:700;">स्वतंत्र PDF:</span> ${types.map((t) => btn("printOne:" + t, "📄 " + titles[t].split("•")[0].trim(), "xs")).join("")}</div>` : "") +
            `<div class="lpHistory"></div><div class="lpPreview"></div>` +
            `<div class="lpActions">${(() => {
                const curStamp = getSavedLenderStamp(uid);
                const curSig = getSavedLenderSignature(uid);
                const stPrev = (curStamp || curSig)
                    ? renderLenderSealAndSignMarkup(curStamp, curSig, { bizName: d.lender || "", licenceNo: d.licence || "", area: d.licenceArea || d.place || "" })
                    : "";
                const stampUi = `<div class="lpStampBox">` +
                    `<div class="lpStampHead"><b>🔏 सावकारी परवाना शिक्का व डिजिटल सही (सावकाराच्या सहीवर आपोआप येईल)</b><span class="lpStampState">${curStamp && curSig ? "✅ शिक्का + सही" : curStamp ? "✅ शिक्का जतन" : curSig ? "✅ सही जतन" : "जतन नाही"}</span></div>` +
                    (stPrev ? `<div class="lpStampThumb">${stPrev}</div>` : "") +
                    `<div class="lpBar">` +
                    btn("stampUpload", "📤 शिक्का फोटो जतन करा (ऑटो-क्लीन)", "sm") +
                    btn("stampRound", "🔏 गोल डिजिटल शिक्का", "xs") +
                    btn("stampRect", "🟦 आयताकृती शिक्का", "xs") +
                    (curStamp ? btn("stampClear", "🗑️ शिक्का काढा", "xs") : "") +
                    `</div>` +
                    (curStamp ? `<div class="lpBar">` +
                        (curStamp.mode !== "image" ? `<span style="font-size:.74rem;">शिक्का शाई:</span>${btn("stampInk:blue", "निळी", curStamp.ink === "blue" || !curStamp.ink ? "xs is-act" : "xs")}${btn("stampInk:purple", "जांभळी", curStamp.ink === "purple" ? "xs is-act" : "xs")}${btn("stampInk:black", "काळी", curStamp.ink === "black" ? "xs is-act" : "xs")}` : "") +
                        `<span style="font-size:.74rem;">शिक्का साइज:</span>${btn("stampSize:sm", "लहान", curStamp.size === "sm" ? "xs is-act" : "xs")}${btn("stampSize:md", "मध्यम", !curStamp.size || curStamp.size === "md" ? "xs is-act" : "xs")}${btn("stampSize:lg", "मोठा", curStamp.size === "lg" ? "xs is-act" : "xs")}` +
                        `</div>` : "") +
                    `<div class="lpBar" style="margin-top:6px;padding-top:6px;border-top:1px dashed rgba(148,163,184,.35);">` +
                    btn("signPad", "✍️ बोटाने सही करा (Signature Pad)", "sm") +
                    btn("signUpload", "📤 सही फोटो जतन करा (ऑटो-क्लीन)", "xs") +
                    (curSig ? btn("signClear", "🗑️ सही काढा", "xs") : "") +
                    `</div>` +
                    (curSig ? `<div class="lpBar"><span style="font-size:.74rem;">सही साइज:</span>${btn("signSize:sm", "लहान", curSig.size === "sm" ? "xs is-act" : "xs")}${btn("signSize:md", "मध्यम", !curSig.size || curSig.size === "md" ? "xs is-act" : "xs")}${btn("signSize:lg", "मोठी", curSig.size === "lg" ? "xs is-act" : "xs")}</div>` : "") +
                    `</div>`;
                const signedUi = demo ? "" : `<div class="lpBar"><label style="font-size:.82rem;">स्वाक्षरी केलेली प्रत • PDF ≤ 500 KB किंवा फोटो<input type="file" accept="application/pdf,image/png,image/jpeg,image/webp"></label>${btn("signed", "📎 स्वाक्षरीची प्रत जतन करा", "sm")}</div>`;
                return stampUi + signedUi;
            })()}</div>`;
        summary();
    }
    function readHistory(i) {
        const item = history[i], parsed = JSON.parse(String(item.payload || "{}"));
        if (!Array.isArray(parsed.types) || !parsed.types.every((t) => typeof t === "string" && Object.hasOwn(titles, t)))
            throw Error();
        const fields = {};
        for (const k of [...Object.keys(labels), ...metaKeys]) {
            if (typeof parsed.fields?.[k] === "string")
                fields[k] = parsed.fields[k].slice(0, 600);
        }
        return { fields, index: Number.isInteger(parsed.transaction) && loans[parsed.transaction] ? parsed.transaction : 0, selected: parsed.types };
    }
    async function load() {
        const docs = await listBorrowerDocuments(uid, bid);
        if (!active())
            return;
        history = docs.filter((x) => /^paper1_[a-f0-9]{64}$/.test(x.id)).sort((a, x) => String(x.uploadedAt).localeCompare(String(a.uploadedAt)));
        const latest = new Map();
        for (const [i, item] of history.entries()) {
            const { fields: f, index, selected } = readHistory(i);
            if (index !== transaction || f.loan !== d.loan || f.amount !== d.amount)
                continue;
            for (const k of selected) {
                if ((groups[k]?.includes("surety") && f.surety !== d.surety) || (k === "form" && f.copy !== d.copy))
                    continue;
                if (!latest.has(k))
                    latest.set(k, f.delivered ? "प्रत दिली " + f.delivered : item.dataUrl ? "स्वाक्षरीची प्रत" : "मसुदा");
            }
        }
        const status = types.map((k) => `${esc(titles[k])} • ${esc(latest.get(k) || "प्रलंबित")}`).join("<br>");
        q(".lpHistory").innerHTML = `<p>${status}</p>` + history.map((x, i) => {
            const { fields: f, selected } = readHistory(i);
            return `<div class="lpBar">${btn("edit:" + i, [String(x.uploadedAt).slice(0, 10), selected.map((k) => titles[k]).join(", "), f.loan, f.surety, f.copy, f.delivered ? "प्रत दिली " + f.delivered : "", x.dataUrl ? "स्वाक्षरीची प्रत" : "मसुदा"].filter(Boolean).join(" • "), "sm")}${x.dataUrl ? btn("file:" + i, "डाउनलोड", "xs") : ""}</div>`;
        }).join("");
    }
    card.oninput = (ev) => {
        const input = ev.target, k = input.dataset.key;
        if (!k)
            return;
        q(".lpHistory").replaceChildren();
        const nextVal = (moneyKeys.has(k) || ["rate", "phone", "age", "years"].includes(k)) ? digits(input.value.trim()) : input.value.trim();
        d[k] = nextVal;
        if (nextVal && !incSet.has(k)) {
            incSet.add(k);
            const box = input.closest(".lpFieldBox");
            const cb = box?.querySelector(`[data-inc-key="${k}"]`);
            if (cb)
                cb.checked = true;
            box?.classList.add("is-inc");
        }
        const badge = input.closest(".lpFieldBox")?.querySelector(".lpIncBadge");
        if (badge)
            badge.textContent = incSet.has(k) ? (nextVal ? "PDF ✓" : "हाताने लिहा ✍️") : "वगळले";
        syncIncKeys();
        summary();
    };
    card.onchange = (ev) => {
        const input = ev.target;
        if (input.dataset.incKey) {
            const k = input.dataset.incKey;
            if (input.checked)
                incSet.add(k);
            else
                incSet.delete(k);
            syncIncKeys();
            const box = input.closest(".lpFieldBox");
            box?.classList.toggle("is-inc", input.checked);
            const badge = box?.querySelector(".lpIncBadge");
            if (badge)
                badge.textContent = input.checked ? ((d[k] || "").trim() ? "PDF ✓" : "हाताने लिहा ✍️") : "वगळले";
            if (q(".lpPreview").childElementCount) {
                try {
                    q(".lpPreview").innerHTML = renderHtml(types);
                }
                catch { }
            }
            return;
        }
        if (input.dataset.meta) {
            d[input.dataset.meta] = input.value;
            summary();
            if (q(".lpPreview").childElementCount) {
                try {
                    q(".lpPreview").innerHTML = renderHtml(types);
                }
                catch { }
            }
            return;
        }
        if (input.dataset.metaChk) {
            d[input.dataset.metaChk] = input.checked ? "1" : "0";
            summary();
            if (q(".lpPreview").childElementCount) {
                try {
                    q(".lpPreview").innerHTML = renderHtml(types);
                }
                catch { }
            }
            return;
        }
        if (input.dataset.type) {
            types = Array.from(card.querySelectorAll("[data-type]:checked"), (el) => el.dataset.type);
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
                incSet.clear();
                for (const k of Object.keys(labels))
                    if ((d[k] || "").trim())
                        incSet.add(k);
                return draw();
            }
            if (cmd === "all") {
                types = Object.keys(titles).filter(t => t !== "noc" && !(ledger.isClosed && t === "guarantorNotice"));
                return draw();
            }
            if (cmd === "clear") {
                types = [];
                return draw();
            }
            if (cmd === "incAll") {
                for (const k of keysFor(types))
                    incSet.add(k);
                return draw();
            }
            if (cmd === "incFilled") {
                incSet.clear();
                for (const k of keysFor(types))
                    if ((d[k] || "").trim())
                        incSet.add(k);
                return draw();
            }
            if (cmd === "loan") {
                transaction = i;
                d = { ...base, ...loans[i] };
                if (d.loan)
                    incSet.add("loan");
                if (d.amount)
                    incSet.add("amount");
                return draw();
            }
            if (cmd === "attach") {
                const list = new Set((d.papers || "").split(", ").filter(Boolean));
                list.add(documentChoices[i]);
                const value = [...list].join(", ");
                if (value.length <= 320) {
                    d.papers = value;
                    incSet.add("papers");
                    draw();
                }
                return;
            }
            if (cmd === "person") {
                for (const k of (groups.info + " cap until delivered ack").split(" "))
                    d[k] = "";
                d.surety = people[i] || "";
                if (d.surety)
                    incSet.add("surety");
                return draw();
            }
            if (cmd === "stampUpload") {
                const picker = document.createElement("input");
                picker.type = "file";
                picker.accept = "image/png,image/jpeg,image/webp";
                picker.onchange = async () => {
                    const f = picker.files?.[0];
                    if (!f || !active())
                        return;
                    try {
                        const cleanUrl = await processStampImageFile(f);
                        const cur = getSavedLenderStamp(uid);
                        if (!saveLenderStamp(uid, { mode: "image", dataUrl: cleanUrl, size: cur?.size || "md", enabled: true })) {
                            throw new Error("स्टोरेज मर्यादा पूर्ण झाली.");
                        }
                        showToast("✅ सावकारी परवाना शिक्का जतन झाला! सहीच्या वर आपोआप येईल.", "ok");
                        draw();
                    }
                    catch (err) {
                        showToast("❌ " + (err?.message || "शिक्का जतन करता आला नाही."), "err");
                    }
                };
                picker.click();
                return;
            }
            if (cmd === "stampRound" || cmd === "stampRect") {
                const cur = getSavedLenderStamp(uid);
                saveLenderStamp(uid, { mode: cmd === "stampRound" ? "auto-round" : "auto-rect", ink: cur?.ink || "blue", size: cur?.size || "md", enabled: true });
                showToast("✅ डिजिटल सावकारी परवाना शिक्का जतन झाला!", "ok");
                return draw();
            }
            if (cmd === "stampInk" && (arg === "blue" || arg === "purple" || arg === "black")) {
                const cur = getSavedLenderStamp(uid);
                if (cur) {
                    saveLenderStamp(uid, { ...cur, ink: arg });
                    draw();
                }
                return;
            }
            if (cmd === "stampSize" && (arg === "sm" || arg === "md" || arg === "lg")) {
                const cur = getSavedLenderStamp(uid);
                if (cur) {
                    saveLenderStamp(uid, { ...cur, size: arg });
                    draw();
                }
                return;
            }
            if (cmd === "stampClear") {
                clearLenderStamp(uid);
                showToast("🗑️ सावकारी शिक्का काढला.", "ok");
                return draw();
            }
            if (cmd === "signPad") {
                openSignaturePadModal((dataUrl) => {
                    if (!active())
                        return;
                    const cur = getSavedLenderSignature(uid);
                    if (!saveLenderSignature(uid, { dataUrl, size: cur?.size || "md", enabled: true })) {
                        return showToast("❌ स्टोरेज मर्यादा पूर्ण झाली.", "err");
                    }
                    showToast("✅ सावकाराची डिजिटल सही जतन झाली! PDF वर आपोआप येईल.", "ok");
                    draw();
                });
                return;
            }
            if (cmd === "signUpload") {
                const picker = document.createElement("input");
                picker.type = "file";
                picker.accept = "image/png,image/jpeg,image/webp";
                picker.onchange = async () => {
                    const f = picker.files?.[0];
                    if (!f || !active())
                        return;
                    try {
                        const cleanUrl = await processSignatureImageFile(f);
                        const cur = getSavedLenderSignature(uid);
                        if (!saveLenderSignature(uid, { dataUrl: cleanUrl, size: cur?.size || "md", enabled: true })) {
                            throw new Error("स्टोरेज मर्यादा पूर्ण झाली.");
                        }
                        showToast("✅ सावकाराची सही फोटो ऑटो-क्लीन करून जतन झाली!", "ok");
                        draw();
                    }
                    catch (err) {
                        showToast("❌ " + (err?.message || "सही जतन करता आली नाही."), "err");
                    }
                };
                picker.click();
                return;
            }
            if (cmd === "signSize" && (arg === "sm" || arg === "md" || arg === "lg")) {
                const cur = getSavedLenderSignature(uid);
                if (cur) {
                    saveLenderSignature(uid, { ...cur, size: arg });
                    draw();
                }
                return;
            }
            if (cmd === "signClear") {
                clearLenderSignature(uid);
                showToast("🗑️ सावकाराची डिजिटल सही काढली.", "ok");
                return draw();
            }
            if (cmd === "history")
                return await load();
            if (cmd === "edit") {
                const { fields, selected, index } = readHistory(i);
                transaction = index;
                d = { lang: "mr", showBlanks: "0", stampMode: "0", showQr: "1", showThumb: "1", showSeal: "1", showPhoto: "0", showReadOver: "1", showBorder: "1", ...fields };
                incSet.clear();
                if (typeof fields.incKeys === "string") {
                    for (const k of fields.incKeys.split(",").filter(Boolean))
                        incSet.add(k);
                }
                else {
                    for (const k of Object.keys(labels))
                        if ((d[k] || "").trim())
                            incSet.add(k);
                }
                types = selected;
                draw();
                q(".lpStatus").textContent += " • जुनी प्रत लोड केली आहे.";
                return;
            }
            if (cmd === "file") {
                const url = String(history[i].dataUrl);
                const match = /^data:(?:application|image)\/(pdf|jpeg|png|webp);base64,[a-zA-Z0-9+/=]+$/.exec(url);
                if (!match)
                    throw Error();
                const a = document.createElement("a");
                a.href = url;
                a.download = String(history[i].id) + "." + match[1];
                a.click();
                return;
            }
            const requested = cmd === "printOne" ? [arg] : types;
            if (["printOne", "print", "preview", "share", "signed", "save"].includes(cmd) && requested.includes("noc")) {
                const date = b.settlement?.date || "";
                const settlement = b.settlement;
                const due = validDate(date) ? computeProRataForeclosurePaise({ ...b, accountStatus: "active", settlement: undefined }, date) : null;
                if (!ledger.isClosed || !due || date > today || requested.length !== 1 ||
                    toPaise(settlement?.amount) < due.netSettlementPaise || d.closureDate !== date ||
                    d.borrower !== base.borrower || d.amount !== base.amount || d.loan !== base.loan) {
                    q(".lpStatus").textContent = "❌ NOC स्वतंत्र निवडा. मूळ खाते, पूर्णफेड आणि बंद दिनांक पडताळा.";
                    return;
                }
                if (!(await openConfirmDialog({ title: "पूर्णफेड खात्री (NOC)", message: "पूर्णफेडीची नोंद आणि शून्य बाकी तपासली आहे का?", confirmText: "होय, पुढे जा", cancelText: "रद्द करा" })))
                    return;
                if (!active())
                    return;
            }
            if (cmd === "printOne" && arg && Object.hasOwn(titles, arg)) {
                const errOne = paperProblem(d, [arg]);
                if (errOne) {
                    q(".lpStatus").textContent = "❌ " + errOne;
                    return;
                }
                return printPureWhiteA4(renderHtml([arg]), true);
            }
            const error = paperProblem(d, types);
            if (!types.length || (error && cmd !== "save")) {
                q(".lpStatus").textContent = "❌ " + (error || "किमान एक कागदपत्र निवडा.");
                return;
            }
            if (cmd === "preview") {
                q(".lpPreview").innerHTML = renderHtml(types);
                q(".lpPreview").scrollIntoView();
                return;
            }
            if (cmd === "print")
                return printPureWhiteA4(renderHtml(types), true);
            if (cmd === "share") {
                q(".lpPreview").innerHTML = renderHtml(types);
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
                const file = card.querySelector("input[type=file]")?.files?.[0];
                if (cmd === "signed" && !file) {
                    showToast("स्वाक्षरी केलेली फाईल निवडा.", "err");
                    return;
                }
                card.inert = true;
                syncIncKeys();
                const fields = Object.fromEntries([...keysFor(types), ...metaKeys].map((k) => [k, d[k] || ""]));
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
