import { getState } from "../core/store.js";
import { MONTHS_MR, computeBorrowerLedger, fmtYmMr, formatPaiseInr as money, getIstTodayIso, parseStrictDate, rateToScaled, toPaise } from "../core/ledger-v16.js";
import { cleanMobile, closeModal, esc, openModal, printPureWhiteA4, showToast } from "../ui/dom-utils.js";
const small = `शून्य एक दोन तीन चार पाच सहा सात आठ नऊ
दहा अकरा बारा तेरा चौदा पंधरा सोळा सतरा अठरा एकोणीस
वीस एकवीस बावीस तेवीस चोवीस पंचवीस सव्वीस सत्तावीस अठ्ठावीस एकोणतीस
तीस एकतीस बत्तीस तेहतीस चौतीस पस्तीस छत्तीस सदतीस अडतीस एकोणचाळीस
चाळीस एकेचाळीस बेचाळीस त्रेचाळीस चव्वेचाळीस पंचेचाळीस सेहेचाळीस सत्तेचाळीस अठ्ठेचाळीस एकोणपन्नास
पन्नास एकावन्न बावन्न त्रेपन्न चौपन्न पंचावन्न छप्पन्न सत्तावन्न अठ्ठावन्न एकोणसाठ
साठ एकसष्ट बासष्ट त्रेसष्ट चौसष्ट पासष्ट सहासष्ट सदुसष्ट अडुसष्ट एकोणसत्तर
सत्तर एकाहत्तर बहात्तर त्र्याहत्तर चौऱ्याहत्तर पंचाहत्तर शहात्तर सत्याहत्तर अठ्ठ्याहत्तर एकोणऐंशी
ऐंशी एक्याऐंशी ब्याऐंशी त्र्याऐंशी चौऱ्याऐंशी पंच्याऐंशी शहाऐंशी सत्त्याऐंशी अठ्ठ्याऐंशी एकोणनव्वद
नव्वद एक्याण्णव ब्याण्णव त्र्याण्णव चौऱ्याण्णव पंच्याण्णव शहाण्णव सत्त्याण्णव अठ्ठ्याण्णव नव्याण्णव`.split(/\s+/);
function words(n) {
    if (n < 100n)
        return small[Number(n)];
    const scale = n >= 10000000n ? 10000000n : n >= 100000n ? 100000n : n >= 1000n ? 1000n : 100n;
    const unit = scale === 100n ? "शे" : scale === 1000n ? " हजार" : scale === 100000n ? " लाख" : " कोटी";
    return words(n / scale) + unit + (n % scale ? " " + words(n % scale) : "");
}
export function amountWords(p) {
    const rupees = p / 100n, paise = p % 100n;
    const major = rupees === 1n ? "एक रुपया" : words(rupees) + " रुपये";
    const minor = paise === 1n ? "एक पैसा" : words(paise) + " पैसे";
    return major + (paise ? " आणि " + minor : "") + " फक्त";
}
const decimal = (p) => money(p).replace(/[₹,]/g, "");
const asciiDigits = (s) => s.replace(/[०-९]/g, c => String("०१२३४५६७८९".indexOf(c)));
const normalize = (s) => asciiDigits(s).trim();
const amountInput = (s) => {
    const n = normalize(s);
    if (n.replace(/[^0-9]/g, "").length > 16 || n.split(".")[0].replace(/,/g, "").length > 14)
        return false;
    return /^(?:\d{1,14}|\d{1,3}(?:,\d{2})*,\d{3}|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?$/.test(n) || /^\.\d{1,2}$/.test(n);
};
const inputPaise = (s) => toPaise(normalize(s));
const validRate = (s) => /^\d{1,6}(?:\.\d{1,4})?$/.test(normalize(s));
const iso = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s) && parseStrictDate(s).valid;
function scaledRateText(p) {
    return String(p / 10000n) + (p % 10000n ? "." + String(p % 10000n).padStart(4, "0").replace(/0+$/, "") : "");
}
export function createPrintDraft(b, date = getIstTodayIso()) {
    const ledger = computeBorrowerLedger(b, date.slice(0, 7), { asOfIso: date });
    const annual = rateToScaled(ledger.effectiveRate) * (ledger.ratePeriod === "daily" ? 365n : ledger.ratePeriod === "yearly" ? 1n : 12n);
    return {
        date, balanceDate: date,
        loanDate: b.loanDate && iso(b.loanDate) ? b.loanDate : "",
        unpaidFrom: ledger.pastPendingMonths[0] ? ledger.pastPendingMonths[0].ym : "",
        unpaidFromDate: "",
        interestStopDate: "",
        originalPrincipal: b.originalPrincipal != null ? decimal(toPaise(b.originalPrincipal)) : "",
        place: "",
        lenderName: "",
        borrowerAddress: "",
        guarantorName: String(b.guarantor || ""),
        guarantorAddress: "",
        principal: decimal(ledger.principalPaise),
        interest: decimal(ledger.monthlyInterestPaise),
        annualRate: ledger.isFixedInterest ? "" : scaledRateText(annual),
        day: String(b.interestDay || 10),
        stamp: false,
        page2Stamp: true,
        licensedMode: true,
        receipt: false,
        table: ledger.pastPendingMonths.length > 0,
        securityCheque: false,
        payMode: "",
        utrRef: "",
        chequeNo: "",
        chequeBank: "",
        chequeDate: "",
        chequeAmount: "",
        licenceNo: "",
        licenceFrom: "",
        licenceValid: "",
        legalRateCap: "",
        rateReference: "",
        courtPlace: "",
        lenderAddress: "",
        lenderMobile: "",
        changeReason: "",
        confirmed: false,
        rows: ledger.pastPendingMonths.map(m => ({ label: fmtYmMr(m.ym), amount: decimal(m.remainingPaise) }))
    };
}
function activeRows(d) {
    return d.rows.filter(r => r.label.trim() || r.amount.trim()).filter(r => !amountInput(r.amount) || inputPaise(r.amount) !== 0n);
}
export function validateDraft(d) {
    if (!amountInput(d.principal))
        return "बाकी मुद्दलाची वैध रक्कम टाका (कमाल दोन दशांश).";
    if (!amountInput(d.interest))
        return "मासिक व्याजाची वैध रक्कम टाका.";
    if (d.originalPrincipal && !amountInput(d.originalPrincipal))
        return "मूळ कर्जाची वैध रक्कम टाका.";
    if (!/^(?:[1-9]|[12]\d|3[01])$/.test(normalize(d.day)))
        return "देय दिवस १ ते ३१ असावा.";
    if (!iso(d.date) || !iso(d.balanceDate))
        return "दस्तऐवज व हिशोबाच्या वैध तारखा टाका.";
    if (d.loanDate && (!iso(d.loanDate) || d.loanDate > d.balanceDate || d.loanDate > d.date))
        return "मूळ कर्जाची तारीख हिशोब किंवा दस्तऐवजाच्या तारखेनंतर नसावी.";
    if (d.balanceDate > d.date)
        return "हिशोबाची तारीख दस्तऐवजाच्या तारखेनंतर नसावी.";
    if (d.unpaidFrom && (!/^\d{4}-(?:0[1-9]|1[0-2])$/.test(d.unpaidFrom) || d.unpaidFrom > d.balanceDate.slice(0, 7)))
        return "व्याज बाकीचा महिना हिशोबाच्या महिन्यापर्यंतच असावा.";
    if (d.unpaidFromDate && (!iso(d.unpaidFromDate) || d.unpaidFromDate > d.balanceDate || (d.loanDate && d.unpaidFromDate < d.loanDate)))
        return "व्याज न भरल्यापासूनची वैध तारीख तपासा.";
    if (d.interestStopDate && (!iso(d.interestStopDate) || d.interestStopDate > d.balanceDate || (d.loanDate && d.interestStopDate < d.loanDate)))
        return "व्याज आकारणी थांबवण्याची वैध तारीख तपासा.";
    if (d.annualRate && !validRate(d.annualRate))
        return "वार्षिक व्याजदर वैध संख्येत (चार दशांशांपर्यंत) टाका.";
    if (d.licensedMode && d.legalRateCap && !validRate(d.legalRateCap))
        return "शासकीय वार्षिक व्याजमर्यादा वैध संख्येत टाका.";
    if (d.securityCheque && d.chequeAmount && !amountInput(d.chequeAmount))
        return "धनादेशाची रक्कम वैध असावी.";
    if (d.securityCheque && d.chequeDate && !iso(d.chequeDate))
        return "धनादेशाची वैध तारीख टाका.";
    if (d.licensedMode && ((d.licenceFrom && !iso(d.licenceFrom)) || (d.licenceValid && !iso(d.licenceValid))))
        return "परवान्याच्या वैध तारखा टाका.";
    const seen = new Set();
    for (const row of activeRows(d)) {
        const label = normalize(row.label).replace(/\s+/g, " ").toLowerCase();
        if (!label || !amountInput(row.amount))
            return "प्रत्येक बाकी नोंदीचा महिना/तपशील व वैध रक्कम टाका.";
        if (seen.has(label))
            return "त्याच महिन्याची/तपशीलाची दुबार नोंद आहे.";
        seen.add(label);
    }
    return "";
}
export function totals(d) {
    if (validateDraft(d))
        return null;
    const pending = activeRows(d).reduce((sum, row) => sum + inputPaise(row.amount), 0n);
    const principal = inputPaise(d.principal);
    const total = principal + pending;
    return total > 0n ? { principal, pending, total } : null;
}
// Missing legal facts never masquerade as a completed, executed instrument.
export function reviewWarnings(d, hasOverride = false, b) {
    const issues = [];
    if (!d.loanDate || !d.originalPrincipal || inputPaise(d.originalPrincipal) <= 0n)
        issues.push("मूळ कर्जाची तारीख/रक्कम पडताळा");
    if (!d.lenderName.trim() || !d.lenderAddress.trim() || !d.borrowerAddress.trim() || !d.place.trim())
        issues.push("पक्षकारांचे कायदेशीर नाव, पत्ता व ठिकाण पूर्ण करा");
    if (b && !b.name?.trim())
        issues.push("कर्जदाराचे नाव आवश्यक आहे");
    if (d.unpaidFromDate && d.unpaidFrom && d.unpaidFromDate.slice(0, 7) !== d.unpaidFrom)
        issues.push("थकीत व्याजाचा महिना व तारीख जुळत नाहीत");
    if (d.interestStopDate && inputPaise(d.interest) > 0n)
        issues.push("व्याज बंद केल्याची तारीख व मासिक व्याज पडताळा");
    if (d.annualRate && rateToScaled(normalize(d.annualRate)) === 0n && inputPaise(d.interest) > 0n)
        issues.push("शून्य दर व मासिक व्याज जुळत नाहीत");
    if (!d.annualRate)
        issues.push("करारातील वार्षिक व्याजदर पडताळा");
    if (d.balanceDate !== getIstTodayIso())
        issues.push("ऐतिहासिक/इतर दिनांकाचा मासिक हिशोब स्वतंत्रपणे पडताळा");
    if (d.licensedMode) {
        if (b?.v18Compound?.history?.some(h => toPaise(h.addedInterest || 0) > 0n))
            issues.push("मुद्दलात रूपांतरित पूर्वीचे व्याज स्वतंत्रपणे कायदेशीर पडताळा");
        if (!d.licenceNo.trim() || !d.licenceFrom || !d.licenceValid || !d.loanDate || d.licenceFrom > d.loanDate || d.licenceValid < d.loanDate || d.licenceFrom > d.licenceValid)
            issues.push("कर्ज दिलेल्या दिवशीचा वैध सावकारी परवाना तपासा");
        if (!d.legalRateCap || !d.rateReference.trim() || !d.annualRate || rateToScaled(normalize(d.annualRate)) > rateToScaled(normalize(d.legalRateCap)))
            issues.push("लागू शासन अधिसूचना व कमाल व्याजदर तपासा");
    }
    if (d.licensedMode && d.originalPrincipal && amountInput(d.originalPrincipal) && activeRows(d).reduce((sum, r) => sum + inputPaise(r.amount), 0n) > inputPaise(d.originalPrincipal))
        issues.push("थकीत व्याज व दामदुप्पट मर्यादेची पडताळणी करा");
    if (d.securityCheque && (!d.chequeNo.trim() || !d.chequeBank.trim() || !d.chequeDate || !d.chequeAmount || inputPaise(d.chequeAmount) <= 0n))
        issues.push("सुरक्षा धनादेशाचे पूर्ण तपशील भरा");
    if (d.securityCheque && d.chequeAmount && totals(d) && inputPaise(d.chequeAmount) > totals(d).total)
        issues.push("धनादेश रक्कम नमूद एकूण बाकीपेक्षा जास्त आहे");
    if (d.guarantorName.trim() && !d.guarantorAddress.trim())
        issues.push("जामीनदाराचा पत्ता तपासा");
    if (d.receipt && (!d.payMode.trim() || !d.originalPrincipal || !d.loanDate))
        issues.push("मूळ रक्कम प्रत्यक्ष दिल्याचा पुरावा तपासा");
    if (hasOverride && !d.changeReason.trim())
        issues.push("खात्यापेक्षा बदललेल्या रकमांचा तपशील लिहा");
    if (!d.confirmed)
        issues.push("स्वाक्षरीपूर्वी सर्व तपशील व स्टॅम्प शुल्क पडताळा");
    return issues;
}
const enSmall = "Zero One Two Three Four Five Six Seven Eight Nine Ten Eleven Twelve Thirteen Fourteen Fifteen Sixteen Seventeen Eighteen Nineteen".split(" ");
const tens = "Zero Ten Twenty Thirty Forty Fifty Sixty Seventy Eighty Ninety".split(" ");
function english(n) {
    if (n < 20n)
        return enSmall[Number(n)];
    if (n < 100n)
        return tens[Number(n / 10n)] + (n % 10n ? "-" + enSmall[Number(n % 10n)] : "");
    const size = n >= 10000000n ? 10000000n : n >= 100000n ? 100000n : n >= 1000n ? 1000n : 100n;
    const unit = size === 100n ? "Hundred" : size === 1000n ? "Thousand" : size === 100000n ? "Lakh" : "Crore";
    return english(n / size) + " " + unit + (n % size ? " " + english(n % size) : "");
}
export function englishAmount(p) {
    return "Rupees " + english(p / 100n) + (p % 100n ? " and " + english(p % 100n) + " Paise" : "") + " Only";
}
const digits = (s) => s.replace(/[0-9]/g, c => "०१२३४५६७८९"[Number(c)]);
const figure = (p) => digits(money(p)) + (p % 100n ? "" : "/-");
const fmtDate = (iso) => iso ? esc(iso.split("-").reverse().join("/")) : "____________";
const blank = (s, fallback) => s.trim() ? esc(s.trim()) : fallback;
const months = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");
function monthLabel(label) {
    const index = MONTHS_MR.findIndex(m => label === m + " " + label.slice(-4) && /\d{4}$/.test(label));
    return index < 0 ? esc(label) : digits(label) + " (" + months[index] + " " + label.slice(-4) + ")";
}
function party(name, mobile, address, who) {
    return `<div class="vc-party"><b>${who}</b>
    <div class="vc-detail"><span>नाव:</span><span>${esc(name) || "&nbsp;"}</span></div>
    <div class="vc-detail"><span>पूर्ण पत्ता:</span><span>${esc(address) || "&nbsp;"}</span></div>
    <div class="vc-detail"><span>मोबाईल:</span><span>${esc(mobile) || "&nbsp;"}</span></div>
  </div>`;
}
function signRow(lender, guarantor, showRevStamp) {
    return `<div class="vc-sign">
    <div>${showRevStamp ? '<div class="vc-rev-lbl">Revenue Stamp</div><div class="vc-rev-box"></div>' : ""}
      <div class="vc-sign-space"></div><b>कर्जदाराची स्वाक्षरी / अंगठा</b><br>(Borrower)</div>
    ${guarantor ? '<div><div class="vc-sign-space"></div><b>जामीनदाराची स्वाक्षरी / अंगठा</b><br>(Guarantor)</div>' : ""}
    <div><div class="vc-sign-space"></div><b>धनकोची स्वाक्षरी</b><br>${lender}</div>
  </div>`;
}
function witness(n) {
    return `<div class="vc-witness-person"><b>साक्षीदार ${digits(n)} (Witness ${n})</b>
    <div class="vc-detail"><span>नाव:</span><span>&nbsp;</span></div>
    <div class="vc-detail"><span>पत्ता:</span><span>&nbsp;</span></div>
    <div class="vc-detail"><span>मोबाईल:</span><span>&nbsp;</span></div>
    <div class="vc-detail"><span>स्वाक्षरी:</span><span>&nbsp;</span></div></div>`;
}
export function renderVachanHtml(b, biz, d, t = totals(d), hasOverride = false) {
    if (!t)
        return "";
    const borrower = esc(b.name), lender = esc(d.lenderName.trim() || biz) || "________________";
    const guarantor = !!d.guarantorName.trim();
    const principal = figure(t.principal), pending = figure(t.pending), total = figure(t.total);
    const annual = d.annualRate ? esc(digits(normalize(d.annualRate))) + "%" : "________________";
    const dateDisplay = fmtDate(d.date), balanceDate = fmtDate(d.balanceDate);
    const placeDisplay = blank(d.place, "________________");
    const original = d.originalPrincipal ? figure(inputPaise(d.originalPrincipal)) : "________________";
    const rows = activeRows(d);
    const unpaid = d.unpaidFromDate ? fmtDate(d.unpaidFromDate) : d.unpaidFrom ? esc(fmtYmMr(d.unpaidFrom)) : "नमूद नाही";
    const stopped = d.interestStopDate ? fmtDate(d.interestStopDate) : "";
    const warnings = reviewWarnings(d, hasOverride, b);
    const draftHeader = warnings.length ? '<div class="vc-draft">अपूर्ण मसुदा — तपशील पडताळल्याशिवाय स्वाक्षरी करू नये</div>' : "";
    const inline = d.table && rows.length > 0 && rows.length <= 3 && rows.every(r => r.label.length <= 36);
    const detailTable = d.table && rows.length ? `<table class="vc-tbl">
    <thead><tr><th>अ.क्र.</th><th>महिना / तपशील</th><th>थकीत रक्कम</th></tr></thead>
    <tbody>${rows.map((r, i) => `<tr><td>${digits(String(i + 1))}</td><td>${monthLabel(r.label)}</td><td>${figure(inputPaise(r.amount))}</td></tr>`).join("")}</tbody>
    <tfoot><tr><th colspan="2">एकूण थकीत व्याज</th><th>${pending}</th></tr></tfoot></table>` : "";
    const arrears = detailTable && !inline ? `<section class="vc-sheet vc-annexure">
    ${draftHeader}
    <h2 class="vc-title">परिशिष्ट अ — थकीत व्याजाचा तपशील</h2>
    <p>कर्जदार: ${borrower} | हिशोब दिनांक: ${balanceDate}</p>
    ${detailTable}
    <p>वरील तपशीलाची खात्री करून स्वाक्षरी करावी.</p>${signRow(lender, guarantor, false)}
  </section>` : "";
    const page1 = `<section class="vc-sheet vc-sheet-1">
    ${draftHeader}
    <header class="vc-title"><strong>मागणीनुसार देय वचनचिठ्ठी</strong><br><span>DEMAND PROMISSORY NOTE</span></header>
    <p class="vc-law">परक्राम्य लिखत अधिनियम, १८८१ — कलम ४</p>
    <div class="vc-meta-line"><span>दिनांक: <b>${dateDisplay}</b></span><span>ठिकाण: <b>${placeDisplay}</b></span></div>
    ${party(d.lenderName || biz, d.lenderMobile, d.lenderAddress, "धनको / Lender")}
    ${party(b.name || "", cleanMobile(b.mobile), d.borrowerAddress, "कर्जदार / Borrower")}
    <table class="vc-tbl vc-summary-tbl"><tbody>
      <tr><th>मूळ कर्जाची तारीख</th><td>${fmtDate(d.loanDate)}</td><th>मूळ कर्ज</th><td>${original}</td></tr>
      <tr><th>हिशोब दिनांक</th><td>${balanceDate}</td><th>बाकी मुद्दल</th><td>${principal}</td></tr>
      <tr><th>व्याज बाकीपासून</th><td>${unpaid}</td><th>थकीत व्याज</th><td>${pending}</td></tr>
      <tr><th colspan="3">नमूद एकूण बाकी (मुद्दल + थकीत व्याज)</th><td><b>${total}</b></td></tr>
    </tbody></table>
    ${inline ? detailTable : ""}
    <p><b>अक्षरी:</b> ${amountWords(t.total)}<br><span class="vc-en">${englishAmount(t.total)}</span></p>
    <p class="vc-promise">मी, ${borrower}, प्राप्त मूल्याच्या बदल्यात, ${lender} किंवा त्यांच्या आदेशानुसार, मागणी केल्यावर वरील निश्चित रक्कम <b>${total} (${amountWords(t.total)})</b> विनाअट अदा करण्याचे वचन देत आहे.</p>
    <p>ही रक्कम ${balanceDate} च्या नमूद हिशोबानुसार आहे. त्यानंतरची वैध परतफेड व समायोजन विचारात घेतले जातील. सदर वचनचिठ्ठीच्या प्रत्यक्ष निष्पादनाची तारीख वर नमूद केली आहे.</p>
    ${signRow(lender, false, true)}
  </section>`;
    const page2 = `<section class="vc-sheet vc-sheet-2">
    ${draftHeader}
    <header class="vc-title"><strong>कर्जाची कबुली, हिशोब व पूरक अटी</strong><br><span>ACKNOWLEDGEMENT OF DEBT AND TERMS</span></header>
    <div class="vc-meta-line"><span>कर्जदार: <b>${borrower}</b></span><span>दिनांक: <b>${dateDisplay}</b></span></div>
    <p><b>१. हिशोब:</b> बाकी मुद्दल ${principal}; थकीत व्याज ${pending}; एकूण ${total}. चालू महिन्यातील शिल्लक व्याज किंवा विलंब शुल्क स्वतंत्र आहे; या रकमेत आपोआप समाविष्ट केलेले नाही. ${detailTable ? (inline ? "महिनानिहाय तपशील वचनचिठ्ठीत नोंदविला आहे." : "महिनानिहाय तपशील परिशिष्ट अ मध्ये नोंदविला आहे.") : ""}</p>
    <p><b>२. व्याज:</b> करारातील वार्षिक साधा व्याजदर ${annual}; मासिक व्याजाची नमूद रक्कम ${figure(inputPaise(d.interest))}; देय दिवस ${digits(normalize(d.day))}. ${stopped ? "व्याज आकारणी थांबवण्याची नमूद तारीख: " + stopped + ". ही नोंद स्वतःहून खात्यातील व्याज बदलत नाही. " : ""}लागू कायद्यानुसार वैध व्याजच देय राहील; व्याजावर व्याज आकारले जाणार नाही.</p>
    ${d.receipt ? `<p><b>३. मूळ कर्ज प्राप्ती:</b> मूळ कर्ज ${original} दिनांक ${fmtDate(d.loanDate)} रोजी ${blank(d.payMode, "________________")} द्वारे मिळाल्याची खात्री केल्यानंतरच सही करावी. संदर्भ: ${blank(d.utrRef, "________________")}.</p>` : ""}
    ${d.licensedMode ? `<p><b>सावकारी परवाना व कायदेशीर मर्यादा:</b> परवाना क्र. ${blank(d.licenceNo, "________________")}; वैधता ${fmtDate(d.licenceFrom)} ते ${fmtDate(d.licenceValid)}. लागू कमाल वार्षिक दर: ${d.legalRateCap ? esc(normalize(d.legalRateCap)) + "%" : "________"}; अधिसूचना: ${blank(d.rateReference, "________________")}. महाराष्ट्र सावकारी (नियमन) अधिनियम, २०१४ ची कलमे ४, १३, २३–२५, २९ व ३१ लागू असल्यास त्यांचे पालन आवश्यक आहे.</p>` : '<p><b>व्यवहार:</b> खाजगी व्यवहार म्हणून नमूद; सावकारी कायदा लागू असल्यास त्यातील परवाना व इतर अटी टाळता येणार नाहीत.</p>'}
    ${d.securityCheque ? `<p><b>सुरक्षा धनादेश (NI Act, कलम १३८, १३९, १४२):</b> क्र. ${blank(d.chequeNo, "________________")}; बँक/शाखा ${blank(d.chequeBank, "________________")}; दिनांक ${fmtDate(d.chequeDate)}; रक्कम ${d.chequeAmount ? figure(inputPaise(d.chequeAmount)) : "________________"}. धनादेश सादर करताना कायदेशीररीत्या वसूल होणारी प्रत्यक्ष देय रक्कम, वैधानिक मुदत व सर्व अटी विचारात घ्याव्यात; रिकामा धनादेश मनमानी भरता येणार नाही.</p>` : ""}
    ${guarantor ? `<p><b>जामीनदार (भारतीय करार अधिनियम, कलम १२६, १२८):</b> ${esc(d.guarantorName)}; पत्ता ${blank(d.guarantorAddress, "________________")}. स्वतंत्र संमती व स्वाक्षरीने, लागू कायद्यातील मर्यादेत जामीनदारी स्वीकारली जाईल.</p>` : ""}
    <p><b>कायदेशीर वसुली व न्यायालयीन खर्च:</b> वैध कर्जाची परतफेड न झाल्यास, सक्षम न्यायालयात कायदेशीर उपायांचा अवलंब करता येईल. कोर्ट फी, नोटीस, वकील फी, साक्षीदार व अंमलबजावणीचे वाजवी व पुराव्याने सिद्ध खर्च सक्षम न्यायालयाने मंजूर केल्यास किंवा लागू कायद्यानुसार वसूल करता येतील. CPC कलम ३५ व लागू सावकारी कायद्याच्या मर्यादा बंधनकारक राहतील; कोणतीही रक्कम आपोआप मुद्दलात जोडली जाणार नाही.</p>
    <p><b>कालमर्यादा व अधिकारक्षेत्र:</b> पात्र असल्यास CPC Order XXXVII अंतर्गत दावा करता येईल. सक्षम न्यायालयाचा कायदेशीर अधिकार लागू राहील (${blank(d.courtPlace || d.place, "________________")}). मर्यादा अधिनियम, १९६३ कलम १८–१९ अंतर्गत मुदत संपण्यापूर्वीची वैध लेखी कबुली किंवा आवश्यक लेखी पुराव्यासह परतफेड असल्यासच नव्याने कालमर्यादा लागू होऊ शकते.</p>
    <p><b>परतफेड व संमती:</b> प्रत्येक परतफेडीची पावती व लागू वार्षिक हिशोब दिला जाईल. संपूर्ण वैध देय फेडल्यानंतर संबंधित दस्तऐवज रद्द करून परत केले जातील. वसुली शांततापूर्ण व कायदेशीर मार्गाने होईल. खाली सह्या करण्यापूर्वी सर्व मजकूर व रक्कम वाचून समजून घ्यावी.</p>
    ${d.changeReason.trim() ? `<p><b>हिशोब समायोजनाचा नमूद तपशील:</b> ${esc(d.changeReason.trim())}</p>` : ""}
    <div class="vc-execution">${signRow(lender, guarantor, d.page2Stamp)}
      <div class="vc-witness">${witness("1")}${witness("2")}</div>
      <div class="vc-notary">नोटरी / अधिवक्ता (लागू असल्यास)</div>
    </div>
  </section>`;
    return `<article class="vc-paper${d.stamp ? " vc-stamp" : ""}" lang="mr">${page1}${page2}${arrears}</article>`;
}
const modalId = "vachanPrintModal";
const boolKeys = new Set(["receipt", "stamp", "table", "page2Stamp", "licensedMode", "securityCheque", "confirmed"]);
const textKeys = new Set(["date", "balanceDate", "loanDate", "unpaidFrom", "unpaidFromDate", "interestStopDate", "originalPrincipal", "place", "lenderName", "borrowerAddress", "guarantorName", "guarantorAddress", "principal", "interest", "annualRate", "day", "payMode", "utrRef", "chequeNo", "chequeBank", "chequeDate", "chequeAmount", "licenceNo", "licenceFrom", "licenceValid", "legalRateCap", "rateReference", "courtPlace", "lenderAddress", "lenderMobile", "changeReason"]);
export function openVachanChitthiModal(b) {
    const uid = getState().user?.uid;
    const current = () => {
        const state = getState();
        return uid && state.user?.uid === uid && !document.getElementById("vyajPinOverlay")
            ? state.borrowers.find(x => x.id === b.id && !x.isDeleted) : undefined;
    };
    const borrower = current();
    if (!borrower)
        return showToast("खाते पुन्हा उघडा.", "err");
    const biz = getState().profile?.bizName || "";
    const printDraft = createPrintDraft(borrower);
    printDraft.lenderName = biz;
    let baseline = createPrintDraft(borrower);
    const recordKey = (record) => JSON.stringify(record, (_, v) => typeof v === "bigint" ? { __paise: String(v) } : v);
    const snapshot = recordKey(borrower);
    let afterPrintCleanup;
    const financialChanged = () => ["principal", "originalPrincipal", "interest", "annualRate", "loanDate", "unpaidFrom", "unpaidFromDate", "interestStopDate"].some(k => printDraft[k] !== baseline[k]) ||
        JSON.stringify(activeRows(printDraft)) !== JSON.stringify(activeRows(baseline));
    const rowHtml = (r) => `<div class="vc-row">
    <input aria-label="महिना किंवा तपशील" maxlength="60" placeholder="महिना / तपशील" value="${esc(r.label)}">
    <input aria-label="बाकी रुपये" inputmode="decimal" placeholder="₹" maxlength="24" value="${esc(r.amount)}">
    <button type="button" class="danger sm" aria-label="ओळ काढा" data-remove>×</button></div>`;
    const field = (key, label, type = "text", placeholder = "", max = 100) => `<label>${label}<input name="${key}" type="${type}" ${["principal", "originalPrincipal", "interest", "annualRate", "legalRateCap", "chequeAmount"].includes(key) ? 'inputmode="decimal"' : ""} maxlength="${max}" placeholder="${esc(placeholder)}" value="${esc(printDraft[key])}"></label>`;
    openModal(modalId, `<div class="modal-head"><h3>वचनचिट्ठी · Print Preview &amp; Edit</h3><button type="button" class="sm" data-close>बंद</button></div>
    <div class="meta-box gold-text">फक्त दस्तऐवजाचा मसुदा बदलतो; मुख्य खाते किंवा आर्थिक नोंद बदलत नाही. सही करण्यापूर्वी सर्व तपशील आणि कायदेशीर अटी पडताळा.</div>
    <div class="vc-editor">
      <div class="vc-toggles">
        <label><input type="checkbox" name="stamp"> e-Stamp Paper Mode · पहिल्या पानावर ५६ मिमी रिकामी जागा</label>
        <label><input type="checkbox" name="page2Stamp" checked> पूरक करारावर Revenue Stamp ची जागा</label>
        <label><input type="checkbox" name="licensedMode" checked> परवानाधारक सावकारी व्यवहार (लागू असल्यास)</label>
      </div>
      <div class="vc-fields">
        ${field("principal", "बाकी मुद्दल ₹", "text", "", 24)}
        ${field("originalPrincipal", "मूळ कर्ज ₹", "text", "नोंदीत उपलब्ध नसल्यास भरा", 24)}
        ${field("loanDate", "मूळ कर्ज दिल्याची तारीख", "date")}
        ${field("balanceDate", "हिशोब दिनांक (बदलल्यास मूळ नोंदी पुन्हा भरतील)", "date")}
        ${field("date", "दस्तऐवजावर स्वाक्षरीची तारीख", "date")}
        ${field("unpaidFrom", "व्याज न भरल्यापासूनचा महिना", "month")}
        ${field("unpaidFromDate", "व्याज न भरल्यापासूनची अचूक तारीख (माहित असल्यास)", "date")}
        ${field("interestStopDate", "व्याज आकारणी थांबवली असल्यास तारीख (फक्त नोंद)", "date")}
        ${field("annualRate", "वार्षिक साधा व्याजदर %", "text", "उदा. १२", 16)}
        ${field("interest", "नमूद मासिक व्याज ₹", "text", "", 24)}
        ${field("day", "दर महिन्याचा देय दिवस", "text", "१–३१", 2)}
        ${field("place", "ठिकाण", "text", "उदा. मुंबई", 80)}
        ${field("courtPlace", "सक्षम न्यायालयाचे ठिकाण", "text", "उदा. मुंबई", 80)}
      </div>
      <div class="vc-fields">
        ${field("lenderName", "धनकोचे कायदेशीर पूर्ण नाव")}
        ${field("lenderAddress", "धनकोचा संपूर्ण पत्ता", "text", "", 180)}
        ${field("lenderMobile", "धनको मोबाईल", "text", "", 20)}
        ${field("borrowerAddress", "कर्जदाराचा संपूर्ण पत्ता", "text", "", 180)}
        ${field("guarantorName", "जामीनदाराचे नाव (ऐच्छिक)")}
        ${field("guarantorAddress", "जामीनदाराचा पत्ता (असल्यास)", "text", "", 180)}
      </div>
      <details class="vc-more">
        <summary>अतिरिक्त तपशील (धनादेश, व्यवहार पुरावा, सावकारी परवाना)</summary>
        <label><input type="checkbox" name="securityCheque"> दिलेला सुरक्षा धनादेश समाविष्ट करा</label>
        <div class="vc-fields">
          ${field("payMode", "प्रत्यक्ष पैसे दिल्याचा प्रकार", "text", "रोख / बँक / UPI", 60)}
          ${field("utrRef", "UTR / पेमेंट संदर्भ", "text", "", 60)}
          ${field("chequeNo", "धनादेश क्र.", "text", "", 40)}
          ${field("chequeBank", "बँक व शाखा", "text", "", 80)}
          ${field("chequeDate", "धनादेशाची तारीख", "date")}
          ${field("chequeAmount", "धनादेश रक्कम ₹", "text", "", 24)}
          ${field("licenceNo", "सावकारी परवाना क्र.", "text", "", 60)}
          ${field("licenceFrom", "परवाना वैधतेची सुरुवात", "date")}
          ${field("licenceValid", "परवाना वैधतेची अंतिम तारीख", "date")}
          ${field("legalRateCap", "लागू शासकीय कमाल वार्षिक व्याजदर %", "text", "अधिकृत अधिसूचनेनुसार", 16)}
          ${field("rateReference", "शासन अधिसूचना क्रमांक / दिनांक")}
        </div>
      </details>
      <strong data-arrears-heading>मागील बाकी · ${esc(fmtYmMr(printDraft.balanceDate.slice(0, 7)))} पूर्वीची</strong>
      <div data-rows>${printDraft.rows.map(rowHtml).join("")}</div>
      <button type="button" data-add class="sm">+ महिना Add करा</button>
      <label><input type="checkbox" name="table" ${printDraft.table ? "checked" : ""}> महिनानिहाय बाकीचा तपशील दाखवा (मोठी यादी असल्यास परिशिष्ट)</label>
      <div class="muted">तक्ता लपवला तरी बाकी एकूण रकमेत धरली जाते. चालू महिन्याची शिल्लक व विलंब शुल्क आपोआप जोडले जात नाही.</div>
      ${field("changeReason", "खात्यापेक्षा वेगळी रक्कम/माहिती असल्यास कारण", "text", "उदा. परस्पर मान्य समायोजन", 220)}
      <label><input type="checkbox" name="receipt"> प्रत्यक्ष मूळ कर्ज दिल्याची पावती समाविष्ट करा</label>
      <label><input type="checkbox" name="confirmed"> सर्व माहिती व लागू स्टॅम्प शुल्क स्वाक्षरीपूर्वी पडताळले आहे</label>
      <div data-summary aria-live="polite"></div>
      <div data-review aria-live="polite"></div>
      <div data-preview></div>
      <div class="row-between"><button type="button" data-reset>मूळ माहिती पुन्हा भरा</button><button type="button" class="primary" data-print>Print / PDF</button></div>
    </div>`, {
        maxWidth: "820px",
        onClose() {
            if (afterPrintCleanup)
                window.removeEventListener("afterprint", afterPrintCleanup);
            document.querySelector("#vachanPrintModal .modal-card")?.replaceChildren();
            document.querySelector("#printArea > .vc-paper")?.remove();
        },
        onAfterRender(card) {
            if (!card)
                return;
            const editor = card.querySelector(".vc-editor");
            const rows = editor.querySelector("[data-rows]");
            const preview = editor.querySelector("[data-preview]");
            const print = editor.querySelector("[data-print]");
            const summary = editor.querySelector("[data-summary]");
            const review = editor.querySelector("[data-review]");
            const arrearsHeading = editor.querySelector("[data-arrears-heading]");
            function refresh() {
                if (iso(printDraft.balanceDate))
                    arrearsHeading.textContent = `मागील बाकी · ${fmtYmMr(printDraft.balanceDate.slice(0, 7))} पूर्वीची`;
                const t = totals(printDraft);
                summary.textContent = t ? "एकूण देय " + money(t.total) + " · " + amountWords(t.total) : validateDraft(printDraft) || "एकूण देय रक्कम शून्यापेक्षा जास्त असावी.";
                const warnings = t ? reviewWarnings(printDraft, financialChanged(), borrower) : [];
                review.textContent = warnings.length ? "मसुदा: " + warnings.join(" • ") : "";
                preview.innerHTML = renderVachanHtml(borrower, biz, printDraft, t, financialChanged());
            }
            function unsetConfirmed() {
                printDraft.confirmed = false;
                editor.querySelector('[name="confirmed"]').checked = false;
            }
            card.querySelector("[data-close]").addEventListener("click", () => closeModal(modalId));
            editor.querySelector("[data-reset]").addEventListener("click", () => {
                if (!current())
                    return closeModal(modalId);
                openVachanChitthiModal(b);
            });
            editor.querySelector("[data-add]").addEventListener("click", () => {
                const row = { label: "", amount: "" };
                printDraft.rows.push(row);
                rows.insertAdjacentHTML("beforeend", rowHtml(row));
                if (printDraft.rows.length === 1)
                    editor.querySelector("[name=table]").checked = printDraft.table = true;
                rows.lastElementChild?.querySelector("input")?.focus();
                unsetConfirmed();
                refresh();
            });
            rows.addEventListener("click", e => {
                const btn = e.target.closest("[data-remove]");
                if (!btn)
                    return;
                const row = btn.parentElement;
                printDraft.rows.splice(Array.from(rows.children).indexOf(row), 1);
                row.remove();
                unsetConfirmed();
                refresh();
            });
            editor.addEventListener("input", e => {
                const input = e.target;
                const key = input.name;
                if (boolKeys.has(key))
                    printDraft[key] = input.checked;
                else if (textKeys.has(key))
                    printDraft[key] = input.value;
                else {
                    const row = input.parentElement;
                    if (!row)
                        return;
                    const idx = Array.from(rows.children).indexOf(row);
                    if (idx >= 0 && printDraft.rows[idx])
                        printDraft.rows[idx][input === row.firstElementChild ? "label" : "amount"] = input.value;
                }
                if (key === "unpaidFromDate" && iso(input.value)) {
                    printDraft.unpaidFrom = input.value.slice(0, 7);
                    editor.querySelector('[name="unpaidFrom"]').value = printDraft.unpaidFrom;
                }
                if (key !== "confirmed")
                    unsetConfirmed();
                refresh();
            });
            editor.querySelector('[name="balanceDate"]').addEventListener("change", () => {
                if (!iso(printDraft.balanceDate))
                    return;
                // Month snapshots are recalculated, not presented as independently verified historical day balances.
                const next = createPrintDraft(borrower, printDraft.balanceDate);
                baseline = next;
                for (const key of ["principal", "interest", "annualRate", "unpaidFrom", "unpaidFromDate"]) {
                    printDraft[key] = next[key];
                    editor.querySelector(`[name="${key}"]`).value = next[key];
                }
                printDraft.rows = next.rows.map(r => ({ ...r }));
                printDraft.table = next.table;
                editor.querySelector('[name="table"]').checked = next.table;
                rows.innerHTML = printDraft.rows.map(rowHtml).join("");
                unsetConfirmed();
                refresh();
                showToast("हिशोब दिनांकानुसार बाकी पुन्हा भरली. बदललेली रक्कम तपासा.");
            });
            print.addEventListener("click", () => {
                const live = current();
                if (!live || recordKey(live) !== snapshot || (getState().profile?.bizName || "") !== biz) {
                    showToast("खाते बदलले आहे किंवा लॉक आहे. मूळ माहिती पुन्हा भरा.", "err");
                    return;
                }
                const t = totals(printDraft);
                if (!t) {
                    showToast(validateDraft(printDraft) || "एकूण देय रक्कम शून्यापेक्षा जास्त असावी.", "err");
                    summary.scrollIntoView({ block: "center" });
                    return;
                }
                const html = renderVachanHtml(live, biz, printDraft, t, financialChanged());
                // Synchronous print retains the click activation on mobile browsers.
                if (afterPrintCleanup)
                    window.removeEventListener("afterprint", afterPrintCleanup);
                afterPrintCleanup = () => {
                    document.querySelector("#printArea > .vc-paper")?.remove();
                    afterPrintCleanup = undefined;
                };
                window.addEventListener("afterprint", afterPrintCleanup, { once: true });
                printPureWhiteA4(html, true);
            });
            refresh();
        }
    });
}
