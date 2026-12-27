import { formatPaiseInr as money, toPaise, parseStrictDate, getIstTodayIso } from "../core/ledger-v16.js";
import { esc } from "../ui/dom-utils.js";
import { amountWords } from "./vachan-print.js";
export const titles = {
    guarantee: "जामीनदारास कायदेशीर मागणी नोटीस",
    demand: "कर्जदारास थकबाकीची मागणी",
    interest: "थकीत व्याजाची मागणी",
    final: "दिवाणी दाव्यापूर्वी अंतिम सूचना",
    note: "वचनचिठ्ठीनुसार रकमेची मागणी",
    settlement: "तडजोडीचा हप्ता थकल्याबाबत मागणी",
    cheque: "धनादेश अनादराची सूचना (कलम १३८)",
    summary37: "समरी सूट पूर्व कायदेशीर नोटीस (CPC आदेश ३७)",
    recall: "संपूर्ण कर्ज परतफेड / लोन रिकॉल नोटीस",
    lokadalat: "लोक अदालत / तडजोड पूर्व सूचना",
    pledge: "तारण मालमत्ता विक्रीपूर्व कायदेशीर सूचना"
};
export const titlesEn = {
    guarantee: "LEGAL DEMAND NOTICE TO GUARANTOR / SURETY",
    demand: "LEGAL DEMAND NOTICE FOR RECOVERY OF DUES",
    interest: "LEGAL NOTICE FOR RECOVERY OF ARREARS OF INTEREST",
    final: "FINAL PRE-SUIT LEGAL DEMAND NOTICE",
    note: "LEGAL DEMAND NOTICE UNDER PROMISSORY NOTE",
    settlement: "LEGAL NOTICE FOR DEFAULT IN SETTLEMENT INSTALLMENT",
    cheque: "STATUTORY LEGAL DEMAND NOTICE U/S 138 OF N.I. ACT, 1881",
    summary37: "PRE-SUIT LEGAL NOTICE FOR SUMMARY SUIT (ORDER XXXVII CPC)",
    recall: "LOAN RECALL & FULL RECOVERY LEGAL NOTICE",
    lokadalat: "PRE-LITIGATION LOK ADALAT / SETTLEMENT NOTICE",
    pledge: "STATUTORY NOTICE U/S 176 CONTRACT ACT BEFORE SALE OF PLEDGED SECURITY"
};
export const specific = {
    guarantee: "surety suretyAddress guaranteeDate proof coverage cap",
    demand: "",
    interest: "",
    final: "priorDate prior service",
    note: "noteDate notePlace face terms",
    settlement: "settled terms installment",
    cheque: "drawer drawerAddress chequeNo chequeDate bank presented returned reason informed face",
    summary37: "noteDate notePlace terms",
    recall: "terms installment",
    lokadalat: "terms",
    pledge: "pledgeItem pledgeValue terms"
};
export const advocateKeys = ["advName", "advQual", "advBar", "advChamber", "advContact", "noticeFee"];
export const labels = {
    number: "नोटीस / संदर्भ क्र.",
    date: "नोटीस दिनांक",
    place: "ठिकाण (ऐच्छिक)",
    mode: "पाठवण्याची पद्धत",
    sender: "धनको / अशील नाव (ऐच्छिक)",
    address: "पाठवणाऱ्याचा पत्ता (ऐच्छिक)",
    license: "सावकारी परवाना क्र. (ऐच्छिक)",
    contact: "संपर्क (ऐच्छिक)",
    signer: "स्वाक्षरीकर्त्याचे नाव व पद (ऐच्छिक)",
    borrower: "मूळ कर्जदार (आवश्यक)",
    residence: "कर्जदाराचा पत्ता (ऐच्छिक)",
    reference: "खाते / करार क्र. व तपशील (ऐच्छिक)",
    loan: "कर्ज दिनांक (ऐच्छिक)",
    original: "मूळ कर्ज ₹ (ऐच्छिक)",
    due: "देय दिनांक (ऐच्छिक)",
    rate: "वार्षिक साधा व्याजदर % (ऐच्छिक)",
    start: "व्याज कालावधीपासून (ऐच्छिक)",
    end: "व्याज कालावधीपर्यंत (ऐच्छिक)",
    principal: "देय मुद्दल ₹",
    interest: "देय साधे व्याज ₹ (ऐच्छिक)",
    paidP: "मुद्दलात जमा ₹ (ऐच्छिक)",
    paidI: "व्याजात जमा ₹ (ऐच्छिक)",
    days: "प्राप्तीपासून मुदत (दिवस)",
    payment: "भरण्याची पद्धत / बँक / UPI (ऐच्छिक)",
    extra: "अतिरिक्त मजकूर (ऐच्छिक)",
    enclosures: "सोबतच्या कागदपत्रांची यादी (ऐच्छिक)",
    surety: "जामीनदाराचे पूर्ण नाव",
    suretyAddress: "जामीनदाराचा पत्ता (ऐच्छिक)",
    guaranteeDate: "हमी दिनांक (ऐच्छिक)",
    proof: "हमी करार / पुरावा (ऐच्छिक)",
    coverage: "हमीची व्याप्ती व अटी (ऐच्छिक)",
    cap: "हमी मर्यादा ₹ (ऐच्छिक)",
    priorDate: "पूर्वीच्या नोटिशीचा दिनांक (ऐच्छिक)",
    prior: "पूर्वीची नोटीस क्र. (ऐच्छिक)",
    service: "बजावणी व प्रतिसाद (ऐच्छिक)",
    noteDate: "वचनचिठ्ठी / करार दिनांक (ऐच्छिक)",
    notePlace: "लिहून दिल्याचे ठिकाण (ऐच्छिक)",
    face: "दस्तऐवज / धनादेश रक्कम ₹",
    terms: "देयतेच्या अटी (ऐच्छिक)",
    settled: "तडजोड दिनांक (ऐच्छिक)",
    installment: "थकीत हप्ता तपशील (ऐच्छिक)",
    drawer: "धनादेश लिहून देणारा",
    drawerAddress: "धनादेशकर्त्याचा पत्ता (ऐच्छिक)",
    chequeNo: "धनादेश क्रमांक (ऐच्छिक)",
    chequeDate: "धनादेश दिनांक (ऐच्छिक)",
    bank: "बँक व शाखा (ऐच्छिक)",
    presented: "सादरीकरण दिनांक (ऐच्छिक)",
    returned: "परतावा मेमो दिनांक (ऐच्छिक)",
    reason: "मेमोवरील कारण (ऐच्छिक)",
    informed: "माहिती मिळाल्याचा दिनांक (ऐच्छिक)",
    pledgeItem: "तारण / गहाण मालमत्तेचा तपशील (ऐच्छिक)",
    pledgeValue: "अंदाजे बाजारमूल्य ₹ (ऐच्छिक)",
    advName: "वकिलाचे पूर्ण नाव (उदा. Adv. ...)",
    advQual: "पदवी (उदा. B.Com., LL.B.)",
    advBar: "Bar Council Reg. No. (उदा. MAH/...)",
    advChamber: "चेंबर / ऑफिस पत्ता",
    advContact: "वकील मोबाईल / ईमेल",
    noticeFee: "नोटीस खर्च / वकील फी ₹ (ऐच्छिक)",
    tracking: "टपाल पावती / ट्रॅकिंग क्रमांक",
    sent: "पाठविल्याचा दिनांक",
    delivered: "प्रत्यक्ष प्राप्ती दिनांक",
    received: "नोटिशीनंतर जमा ₹",
    remark: "प्रतिसाद / भरणा पावती / पुढील कार्यवाही"
};
export const dates = new Set("date loan due start end priorDate guaranteeDate noteDate settled chequeDate presented returned informed sent delivered".split(" "));
export function keys(d) {
    const sp = (specific[d.kind] || "").trim();
    const base = "number date place mode sender address license contact signer borrower residence reference loan original due";
    const tail = d.kind === "cheque"
        ? "payment extra enclosures"
        : "rate start end interest paidI " + (d.kind === "interest" ? "" : "principal paidP ") + "days payment extra enclosures";
    return `${base} ${sp} ${tail}`.trim().split(/\s+/).filter(Boolean);
}
export function plusDays(date, days) {
    const t = new Date(date + "T00:00:00Z");
    t.setUTCDate(t.getUTCDate() + days);
    return t.toISOString().slice(0, 10);
}
const dateText = (v) => (v || "").split("-").reverse().join("/");
const valid = (s) => /^\d{4}-\d\d-\d\d$/.test(s) && parseStrictDate(s).valid;
const decimal = (s) => /^\d{1,14}(?:\.\d{1,2})?$/.test(s);
const nz = (s) => String(s || "").trim();
export function claim(d) {
    if (d.kind === "cheque")
        return toPaise(d.face || "0");
    const pNet = d.kind === "interest" ? 0n : toPaise(d.principal || "0") - toPaise(d.paidP || "0");
    const iNet = toPaise(d.interest || "0") - toPaise(d.paidI || "0");
    const total = pNet + iNet;
    if (d.kind === "guarantee" && nz(d.cap) && toPaise(d.cap) < total)
        return toPaise(d.cap);
    return total;
}
export function problem(d, _today = getIstTodayIso()) {
    if (!Object.hasOwn(titles, d.kind))
        return "प्रकार निवडा";
    const cheque = d.kind === "cheque";
    const surety = d.kind === "guarantee";
    if (!nz(d.borrower) && !(cheque && nz(d.drawer)) && !(surety && nz(d.surety))) {
        return "तपासा — " + labels[cheque ? "drawer" : surety ? "surety" : "borrower"];
    }
    const checkKeys = [...keys(d), ...advocateKeys];
    for (const k of checkKeys) {
        const v = nz(d[k]);
        if (!v)
            continue;
        if (dates.has(k) && !valid(v))
            return "अवैध दिनांक — " + (labels[k] || k);
        if ((labels[k] || "").includes("₹") && !decimal(v))
            return "अवैध रक्कम — " + (labels[k] || k);
    }
    if (nz(d.days) && !/^[1-9]\d{0,2}$/.test(nz(d.days)))
        return "प्राप्तीपासून दिवस तपासा.";
    if (nz(d.rate) && !/^\d{1,3}(?:\.\d{1,4})?$/.test(nz(d.rate)))
        return "व्याजदर तपासा.";
    if (!cheque) {
        const paidI = toPaise(d.paidI || "0");
        const intr = toPaise(d.interest || "0");
        const paidP = toPaise(d.paidP || "0");
        const prin = toPaise(d.principal || "0");
        if (paidI > intr)
            return "व्याजात जमा रक्कम देय व्याजापेक्षा जास्त आहे.";
        if (d.kind !== "interest" && paidP > prin)
            return "मुद्दलात जमा रक्कम देय मुद्दलापेक्षा जास्त आहे.";
        if (surety && nz(d.cap) && toPaise(d.cap) <= 0n)
            return "हमी मर्यादा शून्यापेक्षा जास्त असावी.";
    }
    return claim(d) > 0n ? "" : "मागणीची रक्कम शून्यापेक्षा जास्त असावी.";
}
export function warnings(d, today = getIstTodayIso()) {
    const out = [];
    const cheque = d.kind === "cheque";
    if (nz(d.loan) && nz(d.due) && d.loan > d.due)
        out.push("कर्ज दिनांक देय दिनांकापेक्षा नंतरचा आहे.");
    if (nz(d.date) && d.date > today)
        out.push("नोटीस दिनांक आजच्या तारखेपुढचा आहे.");
    if (cheque) {
        if (!nz(d.chequeNo) || !nz(d.chequeDate) || !nz(d.returned)) {
            out.push("कलम १३८ साठी धनादेश क्र., दिनांक व बँक परतावा मेमो दिनांक भरणे कायदेशीरदृष्ट्या शिफारसीय आहे.");
        }
        if (nz(d.informed) && today > plusDays(d.informed, 30)) {
            out.push("बँकेच्या माहितीपासून ३० दिवसांची कलम १३८ ची वैधानिक मुदत ओलांडली असण्याची शक्यता — वकिलांचा सल्ला घ्या.");
        }
    }
    else {
        const orig = toPaise(d.original || "0");
        const intr = toPaise(d.interest || "0");
        if (orig > 0n && intr > orig) {
            out.push("महाराष्ट्र सावकारी अधिनियम कलम ३१ (दमदुप्पट): व्याज मूळ मुद्दलापेक्षा जास्त दिसत आहे — वकिलांकडून तपासा.");
        }
    }
    if (d.advocateMode === "1" && !nz(d.advName)) {
        out.push("अ‍ॅडव्होकेट मोड चालू आहे — वर वकिलाचे नाव व Bar Reg. No. भरल्यास पूर्ण अ‍ॅडव्होकेट लेटरहेड दिसेल.");
    }
    return out;
}
export function documentHtml(d) {
    const legal = d.variant === "B";
    const adv = d.advocateMode === "1";
    const en = d.lang === "en";
    const blanks = d.showBlanks === "1";
    const cheque = d.kind === "cheque";
    const surety = d.kind === "guarantee";
    const get = (k) => {
        const v = nz(d[k]);
        if (!v)
            return blanks ? "________" : "";
        return esc(dates.has(k) ? dateText(v) : v);
    };
    const amt = (k) => money(toPaise(d[k] || "0"));
    const p = (s) => (s ? `<p>${s}</p>` : "");
    const demand = claim(d);
    const feePaise = adv && nz(d.noticeFee) ? toPaise(d.noticeFee) : 0n;
    const grandTotal = demand + feePaise;
    const sum = money(demand);
    const daysTxt = nz(d.days) || (cheque ? "15" : legal ? "15" : "7");
    const recipName = get(cheque && nz(d.drawer) ? "drawer" : surety && nz(d.surety) ? "surety" : "borrower") || (en ? "Recipient" : "प्राप्तकर्ता");
    const recipAddr = get(cheque && nz(d.drawerAddress) ? "drawerAddress" : surety && nz(d.suretyAddress) ? "suretyAddress" : "residence");
    const clientName = get("sender") || (en ? "My Client" : "धनको / अशील");
    const heading = en
        ? (legal ? (titlesEn[d.kind] || titlesEn.demand) : "PAYMENT REMINDER NOTICE")
        : (surety && !legal ? "जामीनदारास थकबाकी भरण्याबाबत स्मरणपत्र" : cheque && legal ? "कलम १३८ अन्वये धनादेश रकमेची वैधानिक कायदेशीर नोटीस" : (titles[d.kind] || titles.demand));
    const dispatchLine = legal
        ? `<div class="noticeDispatch">${esc(nz(d.mode) || (en ? "BY RPAD / SPEED POST / EMAIL / WHATSAPP" : "नोंदणीकृत टपाल (RPAD) / स्पीड पोस्ट / WhatsApp"))} • ${en ? "WITHOUT PREJUDICE" : "कायदेशीर हक्क अबाधित ठेवून"}</div>`
        : `<div class="noticeDispatch">${en ? "PRIVATE REMINDER" : "खाजगी स्मरणपत्र"}${cheque ? (en ? " • Not a statutory Sec. 138 notice" : " • ही कलम १३८ अंतर्गत वैधानिक नोटीस नाही") : ""}</div>`;
    const header = adv
        ? `<header class="noticeAdvHead">${get("advName") || (en ? "ADVOCATE LEGAL CHAMBERS" : "अ‍ॅडव्होकेट लीगल चेंबर्स")}<small>${[get("advQual"), get("advBar") ? (en ? "Bar Reg. No.: " : "बार नोंदणी क्र.: ") + get("advBar") : ""].filter(Boolean).join(" • ")}</small><small>${[get("advChamber"), get("advContact")].filter(Boolean).join(" • ")}</small></header>`
        : `<header>${clientName}<small>${[get("address"), get("contact"), get("license") ? (en ? "Licence No.: " : "परवाना क्र.: ") + get("license") : ""].filter(Boolean).join(" • ")}</small></header>`;
    const metaParts = [
        get("number") ? `${en ? "Ref. No." : "नोटीस क्र."}: ${get("number")}` : "",
        get("date") ? `${en ? "Date" : "दिनांक"}: ${get("date")}` : "",
        get("place") ? `${en ? "Place" : "स्थळ"}: ${get("place")}` : ""
    ].filter(Boolean).join("  |  ");
    const metaHtml = metaParts ? `<p class="noticeMeta">${metaParts}</p>` : "";
    const toBlock = `<div class="noticeTo"><b>${en ? "TO," : "प्रति,"}</b><br><b>${recipName}</b>${recipAddr ? `<br>${recipAddr}` : ""}</div>`;
    const subjBlock = `<div class="noticeSubj"><b>${en ? "SUBJECT:" : "विषय:"}</b> ${esc(heading)}${get("reference") ? ` (${en ? "Ref" : "संदर्भ"}: ${get("reference")})` : ""}</div>`;
    const salutation = p(en ? "Sir / Madam," : "महोदय / महोदया,") +
        (adv
            ? p(en
                ? `Under instructions from and on behalf of my client <b>${clientName}</b>${get("address") ? `, residing/having office at ${get("address")}` : ""}${get("license") ? ` (Licence No. ${get("license")})` : ""}, I hereby serve upon you this formal Legal Notice as under:`
                : `माझे अशील <b>${clientName}</b>${get("address") ? `, रा./कार्यालय ${get("address")}` : ""}${get("license") ? ` (परवाना क्र. ${get("license")})` : ""} यांच्या स्पष्ट सूचना व अधिकारावरून, त्यांचे सर्व कायदेशीर हक्क अबाधित राखून, आपणास पुढीलप्रमाणे कायदेशीर नोटीस देण्यात येत आहे:`)
            : (legal ? p(en
                ? "Without prejudice to all legal and contractual rights and remedies, you are hereby notified as follows:"
                : "कायद्यान्वये व करारान्वये प्राप्त सर्व हक्क व उपाय अबाधित राखून आपणास पुढीलप्रमाणे कळविण्यात येते:") : ""));
    let paraNo = 1;
    const numP = (txt) => (txt ? p(`<b>${paraNo++}.</b> ${txt}`) : "");
    const loanBits = [];
    if (en) {
        loanBits.push(`That ${get("borrower") ? `Borrower <b>${get("borrower")}</b>` : "you"}${get("residence") ? ` (${get("residence")})` : ""} availed a financial loan/facility from ${adv ? "my client" : "the undersigned"}${get("loan") ? ` on ${get("loan")}` : ""}${nz(d.original) ? ` for a principal sum of <b>${amt("original")}</b>` : ""}.`);
        if (get("reference"))
            loanBits.push(`Account / Agreement Reference: ${get("reference")}.`);
        if (get("due"))
            loanBits.push(`The said amount fell due for repayment on ${get("due")}, which remains unpaid despite repeated requests.`);
    }
    else {
        loanBits.push(`कर्जदार <b>${get("borrower") || recipName}</b>${get("residence") ? `, रा. ${get("residence")}` : ""} यांनी ${adv ? "माझ्या अशिलाकडून" : "धनकोकडून"}${get("loan") ? ` दिनांक ${get("loan")} रोजी` : ""}${nz(d.original) ? ` <b>${amt("original")}</b> रकमेचे कर्ज` : " कर्ज/आर्थिक सुविधा"} घेतले आहे.`);
        if (get("reference"))
            loanBits.push(`खाते / करार संदर्भ: ${get("reference")}.`);
        if (get("due"))
            loanBits.push(`सदर रकमेचा देय दिनांक ${get("due")} उलटूनही संपूर्ण परतफेड झालेली नाही.`);
    }
    const para1 = numP(loanBits.join(" "));
    const statutory = () => {
        if (d.kind === "guarantee") {
            return en
                ? `That you stood as Guarantor / Surety${get("guaranteeDate") ? ` on ${get("guaranteeDate")}` : ""}${get("proof") ? ` vide ${get("proof")}` : ""}.${get("coverage") ? ` Terms: ${get("coverage")}.` : ""} Under Sections 126 and 128 of the Indian Contract Act, 1872, your liability as surety is co-extensive with that of the principal debtor.${nz(d.cap) ? ` This demand is limited to your enforceable guarantee cap of ${amt("cap")}.` : ""}`
                : `आपण सदर कर्जासाठी${get("guaranteeDate") ? ` दिनांक ${get("guaranteeDate")} रोजी` : ""} जामीनदार म्हणून हमी दिली आहे.${get("proof") ? ` हमीचा आधार: ${get("proof")}.` : ""}${get("coverage") ? ` अटी: ${get("coverage")}.` : ""} भारतीय करार अधिनियम, १८७२ च्या कलम १२६ व १२८ अन्वये जामीनदाराचे दायित्व मूळ कर्जदाराइतकेच (Co-extensive) असते.${nz(d.cap) ? ` ही मागणी आपल्या ${amt("cap")} हमी मर्यादेत करण्यात येत आहे.` : ""}`;
        }
        if (d.kind === "cheque") {
            return en
                ? `That in discharge of the legally enforceable debt/liability, you issued Cheque${get("chequeNo") ? ` No. <b>${get("chequeNo")}</b>` : ""}${get("chequeDate") ? ` dated ${get("chequeDate")}` : ""}${get("bank") ? ` drawn on ${get("bank")}` : ""} for <b>${amt("face")}</b>. Upon presentation${get("presented") ? ` on ${get("presented")}` : ""}, the cheque was dishonoured and returned unpaid${get("returned") ? ` vide return memo dated ${get("returned")}` : ""}${get("reason") ? ` with remarks “${get("reason")}”` : ""}${get("informed") ? `, intimated on ${get("informed")}` : ""}.`
                : `वरील कायदेशीररीत्या वसूलपात्र देयतेच्या पूर्ततेसाठी आपण दिलेला धनादेश${get("chequeNo") ? ` क्र. <b>${get("chequeNo")}</b>` : ""}${get("chequeDate") ? `, दिनांक ${get("chequeDate")}` : ""}${get("bank") ? `, बँक व शाखा ${get("bank")}` : ""}, रक्कम <b>${amt("face")}</b> हा सादर केल्यानंतर${get("presented") ? ` (दिनांक ${get("presented")})` : ""} बँकेने${get("returned") ? ` दिनांक ${get("returned")} च्या परतावा ज्ञापनाद्वारे` : ""}${get("reason") ? ` “${get("reason")}” या कारणाने` : ""} न वटविता परत केला.${get("informed") ? ` त्याची माहिती दिनांक ${get("informed")} रोजी मिळाली.` : ""}`;
        }
        if (d.kind === "note") {
            return en
                ? `That you executed a Promissory Note${get("noteDate") ? ` dated ${get("noteDate")}` : ""}${get("notePlace") ? ` at ${get("notePlace")}` : ""}${nz(d.face) ? ` for ${amt("face")}` : ""}.${get("terms") ? ` Terms: ${get("terms")}.` : ""} Under Sections 4 and 32 of the Negotiable Instruments Act, 1881, you are legally bound to honour the amount due thereunder.`
                : `आपण${get("noteDate") ? ` दिनांक ${get("noteDate")} रोजी` : ""}${get("notePlace") ? ` ${get("notePlace")} येथे` : ""}${nz(d.face) ? ` ${amt("face")} रकमेची` : ""} वचनचिठ्ठी लिहून दिली आहे.${get("terms") ? ` देयतेच्या अटी: ${get("terms")}.` : ""} परक्राम्य संलेख अधिनियम, १८८१ च्या कलम ४ व ३२ अन्वये दस्तऐवजाच्या अटींनुसार संपूर्ण रक्कम अदा करणे आपल्यावर बंधनकारक आहे.`;
        }
        if (d.kind === "summary37") {
            return en
                ? `That the debt is a liquidated demand arising out of a written contract / promissory note${get("noteDate") ? ` dated ${get("noteDate")}` : ""}${get("notePlace") ? ` executed at ${get("notePlace")}` : ""}.${get("terms") ? ` Stipulated terms: ${get("terms")}.` : ""} Upon default, ${adv ? "my client" : "the undersigned"} is entitled to institute a Summary Suit under Order XXXVII of the Code of Civil Procedure, 1908.`
                : `सदर रक्कम ही लेखी करार / वचनचिठ्ठीवर${get("noteDate") ? ` (दिनांक ${get("noteDate")})` : ""}${get("notePlace") ? ` (${get("notePlace")})` : ""} आधारित निश्चित (Liquidated) देयता आहे.${get("terms") ? ` अटी: ${get("terms")}.` : ""} भरणा न केल्यास दिवाणी प्रक्रिया संहिता, १९०८ च्या <b>आदेश ३७ (Order XXXVII)</b> अंतर्गत सक्षम न्यायालयात समरी सूट दाखल करण्याचा हक्क प्राप्त होतो.`;
        }
        if (d.kind === "recall") {
            return en
                ? `That due to continuous default in payment of scheduled interest/installments${get("installment") ? ` (${get("installment")})` : ""}, ${adv ? "my client" : "the undersigned"} hereby recalls the entire loan facility with immediate effect.${get("terms") ? ` Terms: ${get("terms")}.` : ""} The entire outstanding principal together with accrued simple interest has become immediately due and payable.`
                : `नियमित व्याज/हप्त्यांमध्ये सलग कसूर केल्यामुळे${get("installment") ? ` (${get("installment")})` : ""} सदर कर्ज सुविधा तात्काळ रद्द (Loan Recall) करण्यात येत आहे.${get("terms") ? ` अटी: ${get("terms")}.` : ""} त्यामुळे संपूर्ण थकीत मुद्दल व देय साधे व्याज एकत्रितपणे तात्काळ परतफेड करणे बंधनकारक आहे.`;
        }
        if (d.kind === "lokadalat") {
            return en
                ? `That with a view to resolving this dispute amicably without protracted litigation, you are offered an opportunity for pre-litigation settlement / Lok Adalat mediation under the Legal Services Authorities Act, 1987.${get("terms") ? ` Proposed settlement note: ${get("terms")}.` : ""}`
                : `दीर्घकालीन न्यायालयीन कार्यवाही व खर्च टाळून परस्पर सहमतीने तोडगा काढण्यासाठी, विधी सेवा प्राधिकरण अधिनियम, १९८७ अंतर्गत <b>लोक अदालत / दाव्यापूर्वी तडजोडीची</b> संधी देण्यात येत आहे.${get("terms") ? ` तडजोड तपशील: ${get("terms")}.` : ""}`;
        }
        if (d.kind === "pledge") {
            return en
                ? `That you pledged security${get("pledgeItem") ? `: <b>${get("pledgeItem")}</b>` : ""}${nz(d.pledgeValue) ? ` (approx. value ${amt("pledgeValue")})` : ""} against the said loan.${get("terms") ? ` Terms: ${get("terms")}.` : ""} Please take statutory notice under Section 176 of the Indian Contract Act, 1872 that failing repayment within the stipulated period, the pledged security shall be sold/realized towards the dues at your sole risk and cost.`
                : `सदर कर्जापोटी आपण तारण ठेवलेली मालमत्ता${get("pledgeItem") ? `: <b>${get("pledgeItem")}</b>` : ""}${nz(d.pledgeValue) ? ` (अंदाजे मूल्य ${amt("pledgeValue")})` : ""} ही देयतेच्या सुरक्षेसाठी आहे.${get("terms") ? ` अटी: ${get("terms")}.` : ""} भारतीय करार अधिनियम, १८७२ च्या <b>कलम १७६</b> अन्वये स्पष्ट कायदेशीर सूचना देण्यात येते की, मुदतीत भरणा न केल्यास सदर तारण मालमत्तेची विक्री करून थकबाकी वसूल केली जाईल.`;
        }
        if (d.kind === "final") {
            return en
                ? `That despite prior notice${get("prior") ? ` No. ${get("prior")}` : ""}${get("priorDate") ? ` dated ${get("priorDate")}` : ""}${get("service") ? ` (${get("service")})` : ""}, the outstanding dues remain unpaid. Under Section 37 of the Indian Contract Act, 1872, this Final Notice is issued before initiating civil recovery proceedings.`
                : `यापूर्वी दिलेल्या सूचनेनंतरही${get("prior") ? ` (क्र. ${get("prior")})` : ""}${get("priorDate") ? ` दिनांक ${get("priorDate")}` : ""}${get("service") ? ` — ${get("service")}` : ""} संपूर्ण थकबाकी भरलेली नाही. भारतीय करार अधिनियम, १८७२ च्या कलम ३७ अन्वये दिवाणी दाव्यापूर्वी ही अंतिम संधी देण्यात येत आहे.`;
        }
        if (d.kind === "settlement") {
            return en
                ? `That under the settlement${get("settled") ? ` dated ${get("settled")}` : ""}${get("terms") ? ` (${get("terms")})` : ""}, you defaulted on installment${get("installment") ? ` ${get("installment")}` : ""}. Under Sections 37, 62 and 63 of the Indian Contract Act, 1872, demand is restricted strictly to the unpaid settlement balance.`
                : `${get("settled") ? `दिनांक ${get("settled")} च्या ` : ""}तडजोडीनुसार${get("terms") ? ` (${get("terms")})` : ""}${get("installment") ? ` थकीत हप्ता ${get("installment")}` : " ठरलेला हप्ता"} न भरल्यामुळे, भारतीय करार अधिनियम, १८७२ च्या कलम ३७, ६२ व ६३ अन्वये फक्त तडजोडीनुसार देय रकमेची मागणी केली जात आहे.`;
        }
        if (d.kind === "interest") {
            return en
                ? "That under Section 37 of the Indian Contract Act, 1872, this demand is strictly confined to arrears of accrued simple interest due under the loan terms, without claiming unmatured principal."
                : "भारतीय करार अधिनियम, १८७२ च्या कलम ३७ अन्वये ही मागणी केवळ देय व थकीत साध्या व्याजापुरती मर्यादित असून यामध्ये मुद्दलाची मागणी केलेली नाही.";
        }
        return en
            ? "That under Section 37 of the Indian Contract Act, 1872, parties to a contract are bound to perform their respective promises. Despite repeated reminders, you have failed and neglected to clear the outstanding dues."
            : "भारतीय करार अधिनियम, १८७२ च्या कलम ३७ अन्वये करारातील वचनांची पूर्तता करणे बंधनकारक आहे. वारंवार मागणी करूनही ठरलेल्या मुदतीत संपूर्ण भरणा झालेला नाही.";
    };
    const para2 = numP(statutory());
    const tableRows = [];
    if (cheque) {
        tableRows.push(`<tr><td>${en ? "Dishonoured Cheque Amount" : "न वटलेल्या धनादेशाची दर्शनी रक्कम"}</td><td style="text-align:right"><b>${sum}</b></td></tr>`);
    }
    else {
        if (d.kind !== "interest" && toPaise(d.principal || "0") > 0n) {
            const netP = toPaise(d.principal || "0") - toPaise(d.paidP || "0");
            tableRows.push(`<tr><td>${en ? "Principal Due" : "देय मुद्दल"}${toPaise(d.paidP || "0") > 0n ? ` (${en ? "Less Paid" : "जमा वजा"} ${amt("paidP")})` : ""}</td><td style="text-align:right">${money(netP)}</td></tr>`);
        }
        if (toPaise(d.interest || "0") > 0n) {
            const netI = toPaise(d.interest || "0") - toPaise(d.paidI || "0");
            const iMeta = [
                get("start") && get("end") ? `${get("start")} – ${get("end")}` : "",
                get("rate") ? `@ ${get("rate")}% p.a.` : "",
                toPaise(d.paidI || "0") > 0n ? `${en ? "Less Paid" : "जमा वजा"} ${amt("paidI")}` : ""
            ].filter(Boolean).join(" • ");
            tableRows.push(`<tr><td>${en ? "Simple Interest Due" : "देय साधे व्याज"}${iMeta ? `<br><small>${iMeta}</small>` : ""}</td><td style="text-align:right">${money(netI)}</td></tr>`);
        }
        if (surety && nz(d.cap)) {
            tableRows.push(`<tr><td>${en ? "Enforceable Guarantee Cap Applied" : "लागू हमी मर्यादा"}</td><td style="text-align:right">${amt("cap")}</td></tr>`);
        }
    }
    if (feePaise > 0n) {
        tableRows.push(`<tr><td>${en ? "Legal Notice Charges" : "कायदेशीर नोटीस खर्च / वकील फी"}</td><td style="text-align:right">${money(feePaise)}</td></tr>`);
    }
    tableRows.push(`<tr class="noticeTotalRow"><td><b>${en ? "TOTAL DEMAND PAYABLE" : "एकूण देय मागणी रक्कम"}</b></td><td style="text-align:right"><b>${money(grandTotal)}</b></td></tr>`);
    const acctTable = `<table class="noticeTbl"><thead><tr><th>${en ? "Particulars" : "तपशील"}</th><th style="text-align:right">${en ? "Amount (₹)" : "रक्कम (₹)"}</th></tr></thead><tbody>${tableRows.join("")}</tbody></table>` +
        `<p class="noticeWords"><strong>${money(grandTotal)} • ${esc(amountWords(grandTotal > 0n ? grandTotal : 0n))}</strong></p>` +
        (!cheque ? p(`<small>${en ? "Note: Subject to Section 31 of the Maharashtra Money-Lending (Regulation) Act, 2014 wherever applicable. Compound interest is excluded." : "टीप: महाराष्ट्र सावकारी (नियमन) अधिनियम, २०१४ लागू असल्यास व्याज मागणी कलम ३१ च्या मर्यादेत आहे. चक्रवाढ व्याज वगळले आहे."}</small>`) : "");
    const demandPara = numP(cheque
        ? (legal
            ? (en
                ? `That under Proviso (b) & (c) to Section 138 of the Negotiable Instruments Act, 1881, you are hereby called upon to pay the dishonoured cheque amount of <b>${sum}</b>${feePaise > 0n ? ` (plus notice charges ${money(feePaise)})` : ""} within <b>15 (Fifteen) days</b> from receipt of this Notice.`
                : `परक्राम्य संलेख अधिनियम, १८८१ च्या कलम १३८ च्या परंतुकातील खंड (ब) व (क) अन्वये ही वैधानिक मागणी आहे. ही नोटीस प्राप्त झाल्यापासून <b>१५ दिवसांच्या आत</b> धनादेशाची संपूर्ण रक्कम <b>${sum}</b> अदा करावी.`)
            : (en ? "Kindly clear the dishonoured cheque amount immediately. This reminder does not extend statutory limitation." : "कृपया धनादेशाची रक्कम तातडीने अदा करावी. या स्मरणपत्राने वैधानिक कालमर्यादेत बदल होत नाही."))
        : (en
            ? `You are therefore hereby called upon to pay the total outstanding sum of <b>${money(grandTotal)}</b> within <b>${daysTxt} days</b> from the receipt of this Notice${get("payment") ? ` via ${get("payment")}` : ""}.`
            : `सबब, ही नोटीस प्राप्त झाल्यापासून <b>${daysTxt} दिवसांच्या आत</b> एकूण देय रक्कम <b>${money(grandTotal)}</b> अदा करावी.${get("payment") ? ` भरण्याची पद्धत: ${get("payment")}.` : ""}`));
    const recoursePara = legal ? numP(cheque
        ? (en
            ? "Take notice that failing payment within 15 days of receipt, my client shall be constrained to initiate criminal prosecution against you under Sections 138 and 142 of the Negotiable Instruments Act, 1881 before the competent Magistrate Court, entirely at your risk, cost and consequences."
            : "उक्त १५ दिवसांत धनादेशाची संपूर्ण रक्कम अदा न झाल्यास, परक्राम्य संलेख अधिनियम, १८८१ च्या कलम १३८ व १४२ अन्वये सक्षम दंडाधिकारी न्यायालयात फौजदारी तक्रार दाखल करण्यात येईल, याचे सर्व खर्च व परिणाम आपल्यावर राहतील.")
        : (en
            ? `Take notice that failing compliance within ${daysTxt} days, ${adv ? "my client" : "the undersigned"} shall initiate appropriate ${d.kind === "summary37" ? "Summary Suit proceedings under Order XXXVII CPC" : "civil recovery proceedings"} before the competent Court along with future interest under Section 34 CPC and costs under Section 35 CPC, entirely at your risk and expense.`
            : `उक्त ${daysTxt} दिवसांत पूर्तता न झाल्यास, सक्षम न्यायालयात ${d.kind === "summary37" ? "दिवाणी प्रक्रिया संहिता आदेश ३७ अन्वये समरी सूट" : "दिवाणी वसुलीचा दावा"} दाखल करण्यात येईल व कलम ३४ अन्वये पुढील व्याज तसेच कलम ३५ अन्वये संपूर्ण कोर्ट फी व वकील खर्च आपल्याकडून वसूल केला जाईल.`)) : "";
    const extraHtml = [
        get("extra") ? numP(get("extra")) : "",
        get("enclosures") ? p(`<b>${en ? "Enclosures:" : "सोबत कागदपत्रे:"}</b> ${get("enclosures")}`) : ""
    ].join("");
    const signBlock = adv
        ? `<div class="noticeFoot"><div><small>${en ? "Copy kept in my office record for future reference & legal action." : "कार्यालयीन नोंद व पुढील कायदेशीर कार्यवाहीसाठी प्रत जतन ठेवली आहे."}</small></div><div style="text-align:right"><b>${en ? "Yours faithfully," : "आपला विश्वासू,"}</b><br><br>______________________<br><b>${get("advName") || (en ? "Advocate" : "अ‍ॅडव्होकेट")}</b>${get("advBar") ? `<br><small>${get("advBar")}</small>` : ""}<br><small>${en ? "Advocate for" : "वकील तर्फे"} ${clientName}</small></div></div>`
        : `<div class="noticeFoot"><div><small>${en ? "Please furnish receipt if already paid." : "भरणा केला असल्यास पावती पाठवावी."}</small></div><div style="text-align:right">______________________<br><b>${get("signer") || clientName}</b></div></div>`;
    const first = header + dispatchLine + metaHtml + toBlock + subjBlock + salutation + para1 + para2;
    const second = `<h3>${en ? "STATEMENT OF ACCOUNT & DEMAND" : "हिशेब तक्ता व एकूण मागणी"}</h3>` + acctTable + demandPara + recoursePara + extraHtml + signBlock;
    return `<article class="noticePaper ${legal ? "formal" : "short"}"><section>${first}${legal ? `</section><section>${metaHtml}` : ""}${second}</section></article>`;
}
