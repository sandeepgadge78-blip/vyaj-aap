import { getState } from "../core/store.js";
import { MONTHS_MR, computeBorrowerLedger, fmtYmMr, formatPaiseInr as money, getIstTodayIso, parseStrictDate, toPaise } from "../core/ledger-v16.js";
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
export function createPrintDraft(b, date = getIstTodayIso()) {
    const ledger = computeBorrowerLedger(b, date.slice(0, 7), { asOfIso: date });
    const decimal = (p) => money(p).replace(/[₹,]/g, "");
    return {
        date,
        place: "",
        principal: decimal(ledger.principalPaise),
        interest: decimal(ledger.monthlyInterestPaise),
        day: String(b.interestDay || 10),
        stamp: false,
        page2Stamp: true,
        licensedMode: true,
        receipt: false,
        table: ledger.pastPendingMonths.length > 0,
        payMode: "रोख / बँक ट्रान्सफर / UPI",
        utrRef: "",
        chequeNo: "",
        chequeBank: "",
        chequeDate: "",
        licenceNo: "",
        licenceValid: "",
        courtPlace: "",
        lenderAddress: "",
        lenderMobile: "",
        rows: ledger.pastPendingMonths.map(m => ({ label: fmtYmMr(m.ym), amount: decimal(m.remainingPaise) }))
    };
}
export function totals(d) {
    const valid = (s) => /^\d{1,14}(?:\.\d{1,2})?$/.test(s);
    if (!valid(d.principal) || !valid(d.interest) || !/^(?:[1-9]|[12]\d|3[01])$/.test(d.day)
        || !parseStrictDate(d.date).valid)
        return null;
    const seen = new Set();
    let pending = 0n;
    for (const row of d.rows) {
        const label = row.label.trim().replace(/\s+/g, " ").toLowerCase();
        if (!label || seen.has(label) || !valid(row.amount) || !toPaise(row.amount))
            return null;
        seen.add(label);
        pending += toPaise(row.amount);
    }
    const principal = toPaise(d.principal);
    const total = principal + pending;
    return total > 0n ? { principal, pending, total } : null;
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
function party(name, mobile, guarantor) {
    const who = guarantor ? "जामीनदार" : "कर्जदार";
    return `<div class="vc-party">
    <div class="vc-photo"><div>${who}ाचा<br>फोटो<br>Photo</div>अंगठ्याचा ठसा<br>Thumb Impression</div>
    <b>${guarantor ? "जामीनदार (GUARANTOR)" : "कर्जदार / ऋणको (BORROWER)"}</b>
    <div><b>नाव:</b> ${esc(name || "श्री. ___________________")}</div>
    <div><b>वडिलांचे नाव:</b> श्री. ________________</div>
    <div><b>पत्ता:</b> __________________________</div>
    <div><b>मोबाईल क्र.:</b> ${mobile ? esc(digits(mobile)) + " (" + esc(mobile) + ")" : "________________"}</div>
    <div><b>आधार क्र.:</b> __________ | <b>${guarantor ? "नाते" : "पॅन क्र."}:</b> _________</div>
    <div><b>वय:</b> ____ वर्षे | <b>व्यवसाय:</b> ________________</div>
  </div>`;
}
function signRow(lender, showRevStamp) {
    return `<div class="vc-sign">
    <div>
      ${showRevStamp ? `<div class="vc-rev-lbl">Revenue Stamp</div><div class="vc-rev-box"></div>` : `<div></div>`}
      <div><b>कर्जदाराची सही व अंगठा</b><br>(Borrower's Sign &amp; Thumb)</div>
    </div>
    <div>
      <div><b>जामीनदाराची स्वाक्षरी व अंगठा</b><br>(Guarantor's Sign &amp; Thumb)</div>
      <div class="vc-line">डाव्या/उजव्या हाताचा अंगठा (Thumb)</div>
    </div>
    <div>
      <div><b>कर्ज देणाऱ्याची स्वाक्षरी</b><br>(Lender's Sign)</div>
      <div class="vc-line">(${lender})</div>
    </div>
  </div>`;
}
function witness(n) {
    return `<div><b>साक्षीदार ${digits(n)} (Witness ${n}):</b><br>नाव: ________________________<br>पत्ता: ________________________<br>मोबाईल: __________ सही: _______</div>`;
}
export function renderVachanHtml(b, biz, d, t = totals(d)) {
    if (!t)
        return "";
    const borrower = esc(b.name), lender = esc(biz);
    const principal = figure(t.principal), pending = figure(t.pending), total = figure(t.total);
    const interest = figure(toPaise(d.interest));
    const wordsTotal = amountWords(t.total), wordsPrincipal = amountWords(t.principal);
    const dateDisplay = fmtDate(d.date);
    const placeDisplay = blank(d.place, "____________");
    const courtDisplay = blank(d.courtPlace || d.place, "____________");
    const lenderAddr = blank(d.lenderAddress, "__________________");
    const lenderMob = blank(d.lenderMobile, "____________");
    const payMode = blank(d.payMode, "रोख / बँक ट्रान्सफर / UPI");
    const utrText = d.utrRef.trim() ? ` (संदर्भ / UTR क्र.: ${esc(d.utrRef.trim())})` : " (संदर्भ / UTR क्र.: ________________)";
    const chequeNo = blank(d.chequeNo, "______________");
    const chequeBank = blank(d.chequeBank, "____________________");
    const chequeDate = d.chequeDate ? fmtDate(d.chequeDate) : "____________";
    const licNo = d.licensedMode ? blank(d.licenceNo, "__________________") : "लागू नाही / खाजगी व्यवहार";
    const licValid = d.licensedMode ? blank(d.licenceValid, "____________") : "—";
    const page1 = `<section class="vc-sheet vc-sheet-1">
    <div class="vc-frame">
      <div class="vc-title"><strong>मागणीनुसार देय वचनचिठ्ठी व सुरक्षा धनादेश करार</strong><br>DEMAND PROMISSORY NOTE &amp; SECURITY CHEQUE UNDERTAKING</div>
      <div class="vc-law">(भारतीय परक्राम्य लिखत अधिनियम, १८८१ — कलम ४, २०, ११८, १३८, १३९, १४२, १४३-अ, १४७ व भारतीय करार अधिनियम, १८७२ — कलम १२६, १२८ अन्वये)</div>
      <div class="vc-meta-line">
        <span><b>धनको / कर्ज देणारे:</b> ${lender}</span>
        <span><b>दिनांक:</b> ${dateDisplay} | <b>ठिकाण:</b> ${placeDisplay}</span>
      </div>
      <div class="vc-meta-line"><span><b>पत्ता / कार्यालय:</b> ${lenderAddr} | <b>मोबाईल:</b> ${lenderMob}</span></div>
      <div class="vc-people">${party(b.name || "", cleanMobile(b.mobile), false)}${party(b.guarantor || "", "", true)}</div>
      ${d.table && d.rows.length ? `<table class="vc-tbl">
        <thead><tr><th colspan="4">मागील बाकी व एकूण देय तपशील (Month-wise Pending Dues)</th></tr>
        <tr><th>अ.क्र. (S.No.)</th><th>महिना (Month)</th><th>थकीत रक्कम (Pending)</th><th>स्थिती (Status)</th></tr></thead>
        <tbody>${d.rows.map((r, i) => `<tr><td>${digits(String(i + 1))}</td><td>${monthLabel(r.label)}</td><td>${figure(toPaise(r.amount))}</td><td>बाकी (Pending)</td></tr>`).join("")}</tbody>
      </table>` : ""}
      <div class="vc-totals"><b>मुद्दल (Principal): ${principal} + एकूण मागील बाकी (Pending): ${pending} = एकूण देय (Total Payable): ${total}</b>
        <br>(अक्षरी: ${wordsTotal} / ${englishAmount(t.total)})</div>
      <div class="vc-terms">
        <div><b>१. कायदेशीर वचननामा (Unconditional Promise — Sec. 4 &amp; 118 NI Act &amp; Sec. 126, 128 Contract Act):</b> मी, ${borrower} (कर्जदार), याद्वारे ${lender} (कर्ज देणारे) किंवा त्यांच्या आदेशानुसार कोणासही विनाअटी वचन देतो की, मी घेतलेली मूळ मुद्दल रक्कम ${principal} (अक्षरी ${wordsPrincipal}) व मागील थकीत ${pending} मिळून एकूण देय रक्कम ${total} (अक्षरी ${wordsTotal}) आणि त्यावर ठरलेले नियमित मासिक व्याज ${interest} दरमहा ${digits(d.day)} तारखेला किंवा मागणीनुसार (On Demand) कायदेशीररीत्या तात्काळ परत करेन. जामीनदाराची जबाबदारी कर्जदारासोबत संयुक्त व स्वतंत्र (Joint &amp; Several) राहील.</div>
        <div><b>२. रक्कम पावती व पेमेंट पुरावा (Money Receipt &amp; Payment Proof):</b> ${d.receipt ? `मला सदर मुद्दल रक्कम ${principal} (${payMode})${utrText} स्वरूपात पूर्णपणे प्राप्त झाली आहे, याची मी याद्वारे कायदेशीर पावती देत आहे.` : `रक्कम प्राप्त प्रकार: ${payMode}${utrText} · रक्कम प्राप्त स्वाक्षरी: ____________`}</div>
        <div class="vc-sec-hd">३. सुरक्षा धनादेश व चेक बाऊन्स कायदेशीर तरतुदी (Security Cheque — Sec. 20, 138, 139, 142, 143A &amp; 147, NI Act, 1881)</div>
        <table class="vc-tbl vc-cheque-tbl">
          <thead><tr><th>धनादेश क्र. (Cheque No.)</th><th>बँकेचे नाव व शाखा (Bank &amp; Branch)</th><th>दिनांक (Date)</th><th>उद्देश (Purpose)</th></tr></thead>
          <tbody><tr><td>${chequeNo}</td><td>${chequeBank}</td><td>${chequeDate}</td><td>कायदेशीर थकीत कर्जाच्या परतफेडीसाठी</td></tr></tbody>
        </table>
        <ul class="vc-rules">
          <li><b>कलम २० (Inchoate Instrument):</b> थकबाकी राहिल्यास सदर सुरक्षा धनादेशावर कायदेशीररीत्या देय असलेली मुद्दल व थकीत व्याज रक्कम भरून बँकेत सादर करण्याचा पूर्ण अधिकार कर्ज देणाऱ्यास राहील.</li>
          <li><b>कलम १३८ व १३९ (Cheque Bounce &amp; Presumption):</b> धनादेश अपुऱ्या निधीमुळे किंवा खाते बंद/स्टॉप पेमेंटमुळे अनादरित झाल्यास, ३० दिवसांत लेखी डिमांड नोटीस दिल्यानंतर १५ दिवसांत परतफेड न केल्यास तो फौजदारी गुन्हा ठरेल (२ वर्षांपर्यंत कारावास किंवा धनादेश रकमेच्या दुप्पट दंड किंवा दोन्ही). कलम १३९ अन्वये धनादेश कायदेशीर कर्जाच्या परतफेडीसाठीच दिला असल्याचे कायदेशीर गृहीतक लागू राहील.</li>
          <li><b>कलम १४२, १४३-अ व १४७:</b> तक्रार अधिकार क्षेत्रातील प्रथम वर्ग न्यायदंडाधिकारी (${courtDisplay}) यांच्या न्यायालयात चालवली जाईल; न्यायालय २०% पर्यंत अंतरिम नुकसानभरपाई (Interim Compensation) मंजूर करू शकेल व संपूर्ण रक्कम फेडल्यास गुन्हा तडजोडयोग्य राहील.</li>
        </ul>
      </div>
      <div class="vc-execution">${signRow(lender, true)}</div>
    </div>
    <div class="vc-footer">पान १ पैकी २ (Page 1 of 2) | Demand Promissory Note &amp; NI Act, 1881 | लघू स्वाक्षरी (Initials): कर्जदार ________ जामीनदार ________</div>
  </section>`;
    const page2 = `<section class="vc-sheet vc-sheet-2">
    <div class="vc-frame">
      <div class="vc-title"><strong>महाराष्ट्र सावकारी (नियमन) अधिनियम, २०१४ — वैधानिक अटी व घोषणापत्र</strong><br>STATUTORY TERMS, MONEY-LENDING RULES &amp; DECLARATION</div>
      <div class="vc-law">(महाराष्ट्र सावकारी (नियमन) अधिनियम, २०१४ — कलम ४, १३, २३, २४, २५, २९, ३१, ३२, ३८, ४२, ४५; दिवाणी प्रक्रिया संहिता (CPC) Order XXXVII; व भारतीय मर्यादा अधिनियम, १९६३ — कलम १८, १९ अन्वये)</div>
      <table class="vc-tbl vc-stat-tbl">
        <tbody>
          <tr><th>धनको (Lender)</th><td>${lender}</td><th>सावकारी परवाना क्र. (Licence No.)</th><td>${licNo}</td></tr>
          <tr><th>कर्जदार (Borrower)</th><td>${borrower}</td><th>परवाना वैधता (Validity)</th><td>${licValid}</td></tr>
          <tr><th>मूळ मुद्दल / मागील बाकी</th><td>${principal} / ${pending}</td><th>एकूण देय रक्कम (Total Payable)</th><td><b>${total}</b></td></tr>
          <tr><th>मासिक व्याज / देय तारीख</th><td>${interest} / दरमहा ${digits(d.day)} तारीख</td><th>दिनांक / अधिकार क्षेत्र</th><td>${dateDisplay} / ${courtDisplay}</td></tr>
        </tbody>
      </table>
      <div class="vc-terms vc-p2-terms">
        <div class="vc-sec-hd">कायदेशीर अटी, वैधानिक नियम व दोन्ही पक्षांची जबाबदारी (Statutory Covenants):</div>
        <ol class="vc-rules vc-ol">
          <li><b>वैध सावकारी व्यवहार व लेखी करार (Sec. 4 &amp; 13, Maharashtra Money-Lending Act, 2014):</b> सदर कर्ज व्यवहार महाराष्ट्र सावकारी (नियमन) अधिनियम, २०१४ च्या तरतुदींनुसार वैध, पारदर्शक व कायदेशीर असून, दोन्ही पक्षांच्या पूर्ण संमतीने हा दोन-पानी लेखी करारपत्र व वचनचिठ्ठी तयार करण्यात आली आहे.</li>
          <li><b>नोंदवही, प्रत्येक परतफेडीची पावती व वार्षिक हिशोब (Sec. 23, 24 &amp; 25):</b> कर्जदाराने भरलेल्या प्रत्येक रकमेची रीतसर लेखी पावती दिली जाईल. व्यवहाराच्या स्पष्ट नोंदी ठेवून दरवर्षी कर्जदारास थकीत मुद्दल व व्याजाचा वार्षिक हिशोब (Statement of Account) उपलब्ध करून दिला जाईल.</li>
          <li><b>शासकीय व्याज मर्यादा व दामदुप्पट नियम (Sec. 29 &amp; 31):</b> सदर कर्जावर महाराष्ट्र शासनाने अधिसूचित केलेल्या कमाल मर्यादेच्या अधीन राहून केवळ साधे व्याज (Simple Interest) आकारले जाईल. कोणतेही बेकायदेशीर चक्रवाढ व्याज आकारले जाणार नाही तसेच कायद्यातील दामदुप्पट नियमानुसार (Rule of Damdupat) थकीत व्याजाची एकूण रक्कम मूळ मुद्दलापेक्षा अधिक राहणार नाही.</li>
          <li><b>संपूर्ण परतफेडीनंतर दस्तऐवज परत करणे (Sec. 24 &amp; 32):</b> कर्जदाराने संपूर्ण मुद्दल व कायदेशीर देय व्याज पूर्णपणे परतफेड केल्यानंतर सदर वचनचिठ्ठी व सुरक्षा धनादेश तात्काळ रद्द (Cancelled) करून कर्जदारास परत केले जातील व कर्जमुक्त पावती दिली जाईल.</li>
          <li><b>छळवणूक प्रतिबंध व शांततापूर्ण कायदेशीर वसुली (Sec. 38, 42 &amp; 45):</b> कर्जवसुली केवळ कायदेशीर व शांततापूर्ण मार्गानेच केली जाईल. कर्जदार किंवा त्यांच्या कुटुंबीयांना कोणतीही धमकी, बळजबरी, मानहानी किंवा बेकायदेशीर छळवणूक केली जाणार नाही.</li>
          <li><b>संक्षिप्त दिवाणी दावा व ३ वर्षांची कालमर्यादा (CPC Order XXXVII &amp; Limitation Act, 1963 — Sec. 18 &amp; 19):</b> देय रकमेची परतफेड न झाल्यास धनकोस स्थानिक दिवाणी न्यायालय (${courtDisplay}) येथे Order XXXVII अंतर्गत संक्षिप्त दिवाणी दावा (Summary Suit) दाखल करण्याचा अधिकार राहील. कर्जदाराने केलेली कोणतीही लेखी कबुली (Acknowledgement) किंवा अंशतः परतफेड (Part Payment) भारतीय मर्यादा अधिनियम, १९६३ च्या कलम १८ व १९ नुसार ३ वर्षांची कायदेशीर मुदत नव्याने लागू करेल.</li>
          <li><b>मराठीत वाचून दाखवून समजून घेतल्याचे घोषणापत्र (Vernacular Read-Over &amp; Free Consent):</b> सदर पान १ व पान २ वरील संपूर्ण मजकूर, रक्कम, व्याजदर, सुरक्षा धनादेश व कायदेशीर तरतुदी आम्ही कर्जदार व जामीनदार यांनी स्वतः मराठी भाषेत वाचून व पूर्णपणे समजावून घेऊन, कोणत्याही दबावाशिवाय पूर्ण शुद्धीत व स्वेच्छेने खाली स्वाक्षरी व अंगठ्याचा ठसा केला आहे.</li>
        </ol>
      </div>
      <div class="vc-execution">
        ${signRow(lender, d.page2Stamp)}
        <div class="vc-witness">${witness("1")}${witness("2")}<div class="vc-notary"><span>NOTARY PUBLIC / ADVOCATE</span></div></div>
      </div>
    </div>
    <div class="vc-footer">पान २ पैकी २ (Page 2 of 2) | दिनांक: ${dateDisplay} | ठिकाण: ${placeDisplay} | Maharashtra Money-Lending (Regulation) Act, 2014</div>
  </section>`;
    return `<article class="vc-paper${d.stamp ? " vc-stamp" : ""}" lang="mr">${page1}${page2}</article>`;
}
const modalId = "vachanPrintModal";
const boolKeys = new Set(["receipt", "stamp", "table", "page2Stamp", "licensedMode"]);
const textKeys = new Set(["date", "place", "principal", "interest", "day", "payMode", "utrRef", "chequeNo", "chequeBank", "chequeDate", "licenceNo", "licenceValid", "courtPlace", "lenderAddress", "lenderMobile"]);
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
    const biz = getState().profile?.bizName || "व्याज हिशोब वही";
    const printDraft = createPrintDraft(borrower);
    const version = borrower.docVersion;
    const rowHtml = (r) => `<div class="vc-row">
    <input aria-label="महिना किंवा तपशील" maxlength="60" placeholder="महिना / तपशील" value="${esc(r.label)}">
    <input aria-label="बाकी रुपये" inputmode="decimal" placeholder="₹" value="${esc(r.amount)}">
    <button type="button" class="danger sm" aria-label="ओळ काढा" data-remove>×</button></div>`;
    openModal(modalId, `<div class="modal-head"><h3>वचनचिट्ठी (२-पानी कोर्ट-रेडी) · Print Preview &amp; Edit</h3><button type="button" class="sm" data-close>बंद</button></div>
    <div class="meta-box gold-text">हे बदल फक्त PDF प्रिंटसाठी आहेत — मुख्य मुद्दल किंवा खाते बदलणार नाही.</div>
    <div class="vc-editor">
      <div class="vc-toggles">
        <label><input type="checkbox" name="stamp"> e-Stamp Paper Mode · पान १ वर स्टॅम्प पेपरसाठी रिकामी जागा</label>
        <label><input type="checkbox" name="page2Stamp" checked> पान २ वर Revenue Stamp बॉक्स दाखवा</label>
        <label><input type="checkbox" name="licensedMode" checked> महाराष्ट्र सावकारी अधिनियम, २०१४ परवाना तपशील (पान २)</label>
      </div>
      <div class="vc-fields">
        <label>मुद्दल ₹<input name="principal" inputmode="decimal" value="${esc(printDraft.principal)}"></label>
        <label>मासिक व्याज ₹<input name="interest" inputmode="decimal" value="${esc(printDraft.interest)}"></label>
        <label>दिनांक<input name="date" type="date" value="${esc(printDraft.date)}"></label>
        <label>दर महिन्याची देय तारीख<input name="day" inputmode="numeric" value="${esc(printDraft.day)}"></label>
        <label>ठिकाण<input name="place" maxlength="80" placeholder="उदा. मुंबई"></label>
        <label>न्यायालयीन अधिकार क्षेत्र<input name="courtPlace" maxlength="80" placeholder="उदा. मुंबई / वसई"></label>
      </div>
      <details class="vc-more">
        <summary>अतिरिक्त कायदेशीर तपशील (सुरक्षा धनादेश, UTR, परवाना व धनको पत्ता)</summary>
        <div class="vc-fields">
          <label>धनको पत्ता / कार्यालय<input name="lenderAddress" maxlength="120" placeholder="पत्ता / कार्यालय"></label>
          <label>धनको मोबाईल<input name="lenderMobile" maxlength="20" placeholder="मोबाईल क्र."></label>
          <label>रक्कम देण्याचा प्रकार<input name="payMode" maxlength="60" value="${esc(printDraft.payMode)}"></label>
          <label>UTR / पेमेंट संदर्भ क्र.<input name="utrRef" maxlength="60" placeholder="ऐच्छिक (UPI/IMPS/NEFT)"></label>
          <label>सुरक्षा धनादेश क्र.<input name="chequeNo" maxlength="40" placeholder="Cheque No."></label>
          <label>बँकेचे नाव व शाखा<input name="chequeBank" maxlength="80" placeholder="Bank &amp; Branch"></label>
          <label>धनादेश दिनांक<input name="chequeDate" type="date" value=""></label>
          <label>सावकारी परवाना क्र.<input name="licenceNo" maxlength="60" placeholder="Licence No."></label>
          <label>परवाना वैधता<input name="licenceValid" maxlength="40" placeholder="उदा. ३१/०३/२०२७"></label>
        </div>
      </details>
      <strong data-arrears-heading>मागील बाकी · ${esc(fmtYmMr(printDraft.date.slice(0, 7)))} पूर्वीची</strong>
      <div data-rows>${printDraft.rows.map(rowHtml).join("")}</div>
      <button type="button" data-add class="sm">+ महिना Add करा</button>
      <label><input type="checkbox" name="table" ${printDraft.table ? "checked" : ""}> मागील बाकी तक्ता दाखवा</label>
      <div class="muted">तक्ता लपवला तरी बाकी एकूण रकमेत धरली जाईल. चालू महिन्याचे व्याज व विलंब शुल्क स्वतंत्र आहेत.</div>
      <label><input type="checkbox" name="receipt"> पूर्ण मुद्दल मिळाल्याची खात्री आहे — पावतीचा मजकूर छापा</label>
      <div data-summary aria-live="polite"></div>
      <div data-preview></div>
      <div class="row-between"><button type="button" data-reset>मूळ माहिती पुन्हा भरा</button><button type="button" class="primary" data-print>Print / PDF (२ पाने)</button></div>
    </div>`, {
        maxWidth: "780px",
        onClose() {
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
            const arrearsHeading = editor.querySelector("[data-arrears-heading]");
            function refresh() {
                if (arrearsHeading && /^\d{4}-\d{2}/.test(printDraft.date)) {
                    arrearsHeading.textContent = `मागील बाकी · ${fmtYmMr(printDraft.date.slice(0, 7))} पूर्वीची`;
                }
                const t = totals(printDraft);
                print.disabled = !t;
                summary.textContent = t ? "एकूण देय " + money(t.total) + " · " + amountWords(t.total)
                    : "रक्कम (दोन दशांशांपर्यंत), तारीख (१–३१) आणि प्रत्येक नोंदीचा वेगळा तपशील तपासा. शून्य बाकीची ओळ काढा.";
                preview.innerHTML = renderVachanHtml(borrower, biz, printDraft, t);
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
                refresh();
            });
            rows.addEventListener("click", e => {
                const btn = e.target.closest("[data-remove]");
                if (!btn)
                    return;
                const row = btn.parentElement;
                printDraft.rows.splice(Array.from(rows.children).indexOf(row), 1);
                row.remove();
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
                    if (idx >= 0 && printDraft.rows[idx]) {
                        printDraft.rows[idx][input === row.firstElementChild ? "label" : "amount"] = input.value;
                    }
                }
                refresh();
            });
            print.addEventListener("click", () => {
                const live = current();
                if (!live || live.docVersion !== version || live !== borrower) {
                    showToast("खाते बदलले आहे. मूळ माहिती पुन्हा भरा.", "err");
                    return;
                }
                const html = renderVachanHtml(live, biz, printDraft);
                if (!html)
                    return;
                window.addEventListener("afterprint", () => document.querySelector("#printArea > .vc-paper")?.remove(), { once: true });
                printPureWhiteA4(html);
            });
            refresh();
        }
    });
}
