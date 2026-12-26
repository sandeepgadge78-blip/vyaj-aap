import { formatPaiseInr as money, toPaise, parseStrictDate, getIstTodayIso } from "../core/ledger-v16.js";
import { esc } from "../ui/dom-utils.js";
import { amountWords } from "./vachan-print.js";
export const titles = {
    guarantee: "जामीनदारास कायदेशीर मागणी नोटीस", demand: "कर्जदारास थकबाकीची मागणी",
    interest: "थकीत व्याजाची मागणी", final: "दिवाणी दाव्यापूर्वी अंतिम सूचना",
    note: "वचनचिठ्ठीनुसार रकमेची मागणी", settlement: "तडजोडीचा हप्ता थकल्याबाबत मागणी",
    cheque: "धनादेश अनादराची सूचना"
};
export const specific = {
    guarantee: "surety suretyAddress guaranteeDate proof coverage cap",
    demand: "", interest: "", final: "priorDate prior service", note: "noteDate notePlace face terms",
    settlement: "settled terms installment", cheque: "drawer drawerAddress chequeNo chequeDate bank presented returned reason informed face"
};
export const labels = {
    number: "नोटीस क्रमांक", date: "नोटीस दिनांक", place: "ठिकाण", mode: "पाठवण्याची पद्धत", sender: "धनको / धनादेशाचा प्राप्तकर्ता", address: "पाठवणाऱ्याचा पत्ता", license: "सावकारी परवाना क्र. (लागू असल्यास)", contact: "संपर्क", signer: "स्वाक्षरीकर्त्याचे नाव व पद", borrower: "मूळ कर्जदार", residence: "कर्जदाराचा पत्ता", reference: "खाते / करार क्र. व व्यवहाराचा तपशील", loan: "कर्ज दिनांक", original: "मूळ कर्ज ₹", due: "देय दिनांक", rate: "वार्षिक साधा व्याजदर %", start: "व्याज कालावधीपासून", end: "व्याज कालावधीपर्यंत", principal: "देय झालेले मुद्दल ₹ (जमा वजा करण्यापूर्वी)", interest: "देय साधे व्याज ₹ (जमा वजा करण्यापूर्वी)", paidP: "त्यापैकी मुद्दलात जमा ₹", paidI: "त्यापैकी व्याजात जमा ₹", days: "प्राप्तीपासून मुदत (दिवस)", payment: "भरण्याची पद्धत व ठिकाण", extra: "अतिरिक्त मजकूर", enclosures: "सोबतच्या कागदपत्रांची यादी",
    surety: "जामीनदाराचे पूर्ण नाव", suretyAddress: "जामीनदाराचा पत्ता", guaranteeDate: "हमी दिनांक", proof: "हमी करार / तोंडी हमीचा पुरावा", coverage: "हमीची व्याप्ती व लागू अटी", cap: "हमीअंतर्गत सध्या वसूलपात्र मर्यादा ₹",
    priorDate: "पूर्वीच्या नोटिशीचा दिनांक", prior: "पूर्वीची नोटीस क्र.", service: "बजावणी व प्रतिसादाचा तपशील",
    noteDate: "वचनचिठ्ठी दिनांक", notePlace: "लिहून दिल्याचे ठिकाण", face: "दस्तऐवजावरील रक्कम ₹", terms: "देयतेच्या अटी", settled: "तडजोड दिनांक", installment: "थकीत हप्ता क्रमांक / तपशील",
    drawer: "धनादेश लिहून देणारा", drawerAddress: "धनादेशकर्त्याचा पत्ता", chequeNo: "धनादेश क्रमांक", chequeDate: "धनादेश दिनांक", bank: "बँक व शाखा", presented: "सादरीकरण दिनांक", returned: "परतावा मेमो दिनांक", reason: "मेमोवरील कारण जसेच्या तसे", informed: "बँकेकडून माहिती मिळाल्याचा दिनांक",
    tracking: "टपाल पावती / ट्रॅकिंग क्रमांक", sent: "पाठविल्याचा दिनांक", delivered: "प्रत्यक्ष प्राप्ती दिनांक", received: "नोटिशीनंतर या मागणीपोटी जमा ₹", remark: "प्रतिसाद / भरणा पावती / पुढील कार्यवाही"
};
export const dates = new Set("date loan due start end priorDate guaranteeDate noteDate settled chequeDate presented returned informed sent delivered".split(" "));
export function keys(d) {
    return ("number date place mode sender address license contact signer borrower residence reference loan original due " +
        specific[d.kind] + " " + (d.kind === "cheque" ? "" : "rate start end interest paidI " + (d.kind === "interest" ? "" : "principal paidP ") + "days ") +
        "payment extra enclosures").split(/ +/);
}
export function plusDays(date, days) {
    const t = new Date(date + "T00:00:00Z");
    t.setUTCDate(t.getUTCDate() + days);
    return t.toISOString().slice(0, 10);
}
const dateText = (v) => (v || "").split("-").reverse().join("/");
const valid = (s) => /^\d{4}-\d\d-\d\d$/.test(s) && parseStrictDate(s).valid;
const decimal = (s) => /^\d{1,14}(?:\.\d{1,2})?$/.test(s);
export function claim(d) {
    if (d.kind === "cheque")
        return toPaise(d.face);
    const total = (d.kind === "interest" ? 0n : toPaise(d.principal) - toPaise(d.paidP)) + toPaise(d.interest) - toPaise(d.paidI);
    return d.kind === "guarantee" && toPaise(d.cap) < total ? toPaise(d.cap) : total;
}
export function problem(d, today = getIstTodayIso()) {
    if (!Object.hasOwn(titles, d.kind))
        return "प्रकार निवडा";
    const cheque = d.kind === "cheque", interest = toPaise(d.interest) > 0n;
    const optional = new Set(["license", "contact", "extra", "enclosures", ...(!interest ? ["start", "end", "rate"] : [])]);
    for (const k of keys(d)) {
        const v = d[k]?.trim();
        if (!v && optional.has(k))
            continue;
        if (!v || (dates.has(k) && !valid(v)) || (labels[k].includes("₹") && !decimal(v)))
            return "तपासा — " + labels[k];
    }
    if (d.loan > d.due || d.due > d.date || d.date > today || toPaise(d.original) <= 0n)
        return "कर्ज, देयता व नोटीस दिनांक आणि मूळ रक्कम तपासा.";
    if (cheque) {
        const limit = new Date(d.chequeDate + "T00:00:00Z");
        limit.setUTCMonth(limit.getUTCMonth() + 3);
        if (limit.getUTCDate() !== Number(d.chequeDate.slice(-2)))
            limit.setUTCDate(1);
        if (d.chequeDate > d.presented || d.presented >= limit.toISOString().slice(0, 10) || d.presented > d.returned || d.returned > d.informed || d.informed > d.date || d.due > d.presented)
            return "धनादेशाची वैधता, देयता व बँकेचे दिनांक तपासा.";
        if (d.variant === "B" && (d.date !== today || today > plusDays(d.informed, 30)))
            return "कलम १३८ साठी आजचा दिनांक व बँकेच्या माहितीपासून ३० दिवसांची मुदत तपासा. वकिलांचा सल्ला घ्या.";
    }
    else {
        if (!/^[1-9]\d{0,2}$/.test(d.days))
            return "प्राप्तीपासून दिवस तपासा.";
        if (interest && (d.start < d.loan || d.start > d.end || d.end > d.date || !/^\d{1,3}(?:\.\d{1,4})?$/.test(d.rate) || !/[1-9]/.test(d.rate)))
            return "व्याजाचा कालावधी व वार्षिक दर तपासा.";
        if (toPaise(d.paidI) > toPaise(d.interest) || (d.kind !== "interest" && (toPaise(d.paidP) > toPaise(d.principal) || toPaise(d.principal) > toPaise(d.original))) || toPaise(d.interest) > toPaise(d.original))
            return "जमा व देय रकमा तपासा. चक्रवाढ व्याज समाविष्ट करू नका.";
        if (d.kind === "guarantee" && d.guaranteeDate > d.date || d.kind === "final" && (d.priorDate >= d.date || d.priorDate < d.due) || d.kind === "settlement" && (d.settled > d.due || d.settled < d.loan) || d.kind === "note" && (d.noteDate > d.due || toPaise(d.face) < toPaise(d.principal) || toPaise(d.face) <= 0n))
            return "संदर्भ दस्तऐवजाची तारीख व रक्कम तपासा.";
    }
    return claim(d) > 0n ? "" : "मागणीची रक्कम शून्यापेक्षा जास्त असावी.";
}
export function documentHtml(d) {
    const legal = d.variant === "B", cheque = d.kind === "cheque", surety = d.kind === "guarantee";
    const val = (k) => esc(d[k] ? dates.has(k) ? dateText(d[k]) : d[k] : "______");
    const amt = (k) => money(toPaise(d[k]));
    const demand = claim(d), sum = money(demand);
    const p = (s) => '<p>' + s + '</p>';
    const title = (s) => '<h3>' + s + '</h3>';
    const rules = {
        guarantee: `दिनांक ${val("guaranteeDate")} रोजी आपण दिलेल्या हमीचा आधार — ${val("proof")}. हमीच्या अटी — ${val("coverage")}. भारतीय करार अधिनियम, १८७२ चे कलम १२६ हमी करारास लागू होते. कलम १२८ नुसार करारात अन्यथा तरतूद नसल्यास जामीनदाराचे दायित्व मूळ कर्जदाराच्या दायित्वाइतके असते. सदर हमीचा अवलंब करून आपल्या सध्याच्या दायित्वाच्या ${amt("cap")} या मर्यादेत मागणी करण्यात येत आहे.`,
        demand: "भारतीय करार अधिनियम, १८७२ च्या कलम ३७ अन्वये, कायद्याने करारपूर्तीतून सूट मिळालेली नसल्यास, करारकर्त्यांनी आपापल्या वचनांची पूर्तता करणे किंवा तशी तयारी दर्शविणे आवश्यक आहे. ठरलेल्या मुदतीत संपूर्ण भरणा झालेला नसल्यामुळे खालील रक्कम देय आहे.",
        interest: "भारतीय करार अधिनियम, १८७२ च्या कलम ३७ अन्वये करारातील व्याज भरण्याच्या अटीच्या पूर्ततेसाठी ही मागणी आहे. प्रस्तुत मागणी केवळ देय व थकीत साध्या व्याजापुरती मर्यादित असून यात मुद्दलाची मागणी केलेली नाही.",
        final: `पूर्वसूचना क्र. ${val("prior")} दिनांक ${val("priorDate")} हिच्या बजावणीचा व प्रतिसादाचा तपशील — ${val("service")}. खात्यातील जमा विचारात घेऊनही खालील रक्कम बाकी आहे. भारतीय करार अधिनियम, १८७२ चे कलम ३७ अन्वये करारपूर्तीसाठी दाव्यापूर्वी ही अंतिम संधी देण्यात येत आहे.`,
        note: `आपण दिनांक ${val("noteDate")} रोजी ${val("notePlace")} येथे ${amt("face")} रकमेची वचनचिठ्ठी लिहून दिली. देयतेच्या अटी — ${val("terms")}. परक्राम्य संलेख अधिनियम, १८८१ च्या कलम ४ मधील वचनचिठ्ठीच्या स्वरूपास व कलम ३२ मधील कर्त्याच्या दायित्वास अनुसरून, दस्तऐवजाच्या अटींप्रमाणे देय शिल्लक रकमेची मागणी आहे.`,
        settlement: `दिनांक ${val("settled")} च्या तडजोडीनुसार अटी — ${val("terms")}. थकीत हप्ता — ${val("installment")}. भारतीय करार अधिनियम, १८७२ ची कलमे ३७, ६२ व ६३ यांतील लागू तरतुदींनुसार मान्य फेरबदल व सवलती विचारात घेऊन फक्त तडजोडीनुसार देय रक्कम मागण्यात येते. मूळ कर्जाची दुबार मागणी केलेली नाही.`,
        cheque: `वरील कायदेशीररीत्या वसूलपात्र देयतेच्या पूर्ततेसाठी आपण दिलेला धनादेश क्र. ${val("chequeNo")}, दिनांक ${val("chequeDate")}, बँक व शाखा ${val("bank")}, रक्कम ${amt("face")}, दिनांक ${val("presented")} रोजी सादर करण्यात आला. बँकेने दिनांक ${val("returned")} च्या परतावा ज्ञापनात “${val("reason")}” या कारणाने धनादेश न वटविता परत केला. त्याची माहिती धनकोस दिनांक ${val("informed")} रोजी मिळाली.`
    };
    const name = cheque ? "drawer" : surety ? "surety" : "borrower";
    const heading = surety && !legal ? "जामीनदारास थकबाकी भरण्याबाबत स्मरणपत्र" : cheque && legal ? "कलम १३८ अन्वये धनादेश रकमेची वैधानिक मागणी" : titles[d.kind];
    const header = '<header>' + val("sender") + '<small>' + val("address") + ' ' + (d.contact ? val("contact") : "") + (d.license ? " • परवाना क्र. " + val("license") : "") + '</small></header>';
    const meta = `नोटीस क्र. ${val("number")}　 दिनांक ${val("date")}　 स्थळ ${val("place")}　 ${val("mode")}`;
    const first = header + p(meta) + '<h2>' + esc(heading) + '</h2>' + p(legal ? "खाजगी व गोपनीय • कायदेशीर मागणी नोटीस" : "खाजगी स्मरणपत्र" + (cheque ? " • ही कलम १३८ अंतर्गत वैधानिक नोटीस नाही." : "")) +
        p(`प्रति, <b>${val(name)}</b><br>${val(cheque ? "drawerAddress" : surety ? "suretyAddress" : "residence")}`) +
        p("महोदय / महोदया,") + (legal ? p("नोटीस देणाऱ्यांचे कायद्यान्वये व करारान्वये प्राप्त सर्व हक्क व उपाय अबाधित राखून आपणास पुढीलप्रमाणे कळविण्यात येते.") : "") +
        title("१. मूळ व्यवहार व देयता") + p(`कर्जदार ${val("borrower")}, रा. ${val("residence")} यांना दिनांक ${val("loan")} रोजी ${amt("original")} कर्जाऊ दिले. व्यवहाराचा संदर्भ — ${val("reference")}. देय दिनांक ${val("due")}. सदर देयतेची पूर्ण पूर्तता झालेली नाही.`) +
        title(cheque ? "२. धनादेश व बँकेचे परतावा ज्ञापन" : surety ? "२. हमीची व्याप्ती व जामीनदाराचे दायित्व" : "२. करारातील दायित्व व कसूर") + p(rules[d.kind]) + (legal ? title("३. कसूर व मागणीचे कारण") + p(cheque ? "धनादेश न वटल्याने त्याद्वारे अपेक्षित भरणा प्राप्त झालेला नाही. या नोटिशीद्वारे धनादेशकर्त्याकडे दर्शनी रकमेची स्वतंत्र मागणी करण्यात येत आहे." : "वर नमूद देय दिनांक उलटूनही संपूर्ण परतफेड न झाल्यामुळे, प्रत्यक्ष प्राप्त रकमा वजा करून दिनांक " + val("date") + " अखेर शिल्लक असलेल्या देय रकमेचा तपशील पुढील पृष्ठावर दिला आहे.") : "");
    const details = cheque ? p("ही मागणी केवळ वरील धनादेशाच्या दर्शनी रकमेची आहे. त्यामध्ये स्वतंत्र व्याज किंवा खर्च जोडलेला नाही.") :
        (d.kind === "interest" ? "" : p(`मुदत उलटलेले मुद्दल ${amt("principal")} • जमा ${amt("paidP")} • शिल्लक ${money(toPaise(d.principal) - toPaise(d.paidP))}`)) +
            (toPaise(d.interest) > 0n ? p(`दिनांक ${val("start")} ते ${val("end")} • वार्षिक साधा दर ${val("rate")}% • व्याज ${amt("interest")} • जमा ${amt("paidI")} • शिल्लक ${money(toPaise(d.interest) - toPaise(d.paidI))}`) : "") +
            (surety ? p("हमीची मर्यादा लागू करण्यापूर्वी एकूण निव्वळ थकबाकी " + money(toPaise(d.principal) - toPaise(d.paidP) + toPaise(d.interest) - toPaise(d.paidI))) : "") +
            p("महाराष्ट्र सावकारी (नियमन) अधिनियम, २०१४ लागू असल्यास व्याजाची मागणी कलम ३१ मधील मर्यादांच्या अधीन आहे. चक्रवाढ व्याज व अद्याप देय न झालेले मुद्दल वगळले आहे.");
    const action = cheque ? (legal ? "परक्राम्य संलेख अधिनियम, १८८१ च्या कलम १३८ च्या परंतुकातील खंड (ब) व (क) अन्वये ही लेखी मागणी आहे. ही नोटीस प्राप्त झाल्यापासून १५ दिवसांच्या आत धनादेशाची संपूर्ण रक्कम " + sum + " नोटीस देणाऱ्यास अदा करावी." : "कृपया धनादेशाची रक्कम तातडीने अदा करावी. या स्मरणपत्राने वैधानिक कालमर्यादेत बदल होत नाही.") :
        `ही नोटीस प्राप्त झाल्यापासून ${val("days")} दिवसांच्या आत ${surety ? "मूळ कर्जदाराकडून भरणा करून घ्यावा. त्याने पूर्णतः अथवा अंशतः कसूर केल्यास, त्याने भरलेली रक्कम समायोजित करून हमीच्या मर्यादेतील उर्वरित रक्कम आपण स्वतः त्याच मुदतीत" : "वरील देय रक्कम आपण"} अदा करावी. एकाच रकमेची दुबार वसुली केली जाणार नाही.`;
    const recourse = cheque ? "उक्त मुदतीत धनादेशाची रक्कम अदा न झाल्यास व वैधानिक अटी पूर्ण झाल्यास परक्राम्य संलेख अधिनियम, १८८१ च्या कलम १३८ व १४२ नुसार सक्षम न्यायालयात तक्रार दाखल करण्याचा हक्क राखून ठेवला आहे." :
        "मुदतीत पूर्तता न झाल्यास लागू पूर्वअटींच्या अधीन राहून " + (surety ? "मूळ कर्जदार व आपल्याविरुद्ध" : "आपल्याविरुद्ध") + " सक्षम न्यायालयात दिवाणी वसुलीचा दावा दाखल करण्यात येऊ शकतो. दिवाणी प्रक्रिया संहिता, १९०८ च्या कलम ३४ अन्वये अनुज्ञेय व्याज व कलम ३५ आणि लागू नियमांनुसार न्यायालयीन शुल्क, वकील फी व इतर वाजवी दावाखर्च मागण्यात येईल. हुकूमनाम्यानुसार आपल्याविरुद्ध मंजूर झालेली रक्कम, व्याज व खर्च आदेशाप्रमाणे अदा करावे लागतील.";
    const second = title((legal ? "४" : "३") + ". मागणीचा तपशील • " + val("date")) + details + p("<strong>" + sum + " • " + esc(amountWords(demand > 0n ? demand : 0n)) + "</strong>") + title((legal ? "५" : "४") + ". भरण्याची मागणी") + p(action) + p("भरणा — " + val("payment")) +
        (legal ? title("६. कायदेशीर कार्यवाही व हक्कांचे आरक्षण") + p(recourse) : "") +
        (legal ? title("७. लेखी उत्तर व हिशेबाची पडताळणी") : "") + p("भरणा केलेला असल्यास पावती पाठवावी. हिशेब किंवा दायित्वाबाबत हरकत असल्यास पुराव्यासह लेखी उत्तर वरील पत्त्यावर द्यावे.") +
        (d.extra ? p(val("extra")) : "") + (d.enclosures ? p("सोबत — " + val("enclosures")) : "") + p("स्वाक्षरी ____________________　 " + val("signer"));
    return '<article class="noticePaper ' + (legal ? 'formal' : 'short') + '"><section>' + first + (legal ? '</section><section>' + p(meta) : "") + second + '</section></article>';
}
