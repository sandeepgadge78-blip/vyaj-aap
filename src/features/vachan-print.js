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
        date, place: "", principal: decimal(ledger.principalPaise), interest: decimal(ledger.monthlyInterestPaise),
        day: String(b.interestDay || 10), stamp: false, receipt: false, table: ledger.pastPendingMonths.length > 0,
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
function witness(n) {
    return `<div><b>साक्षीदार ${digits(n)} (Witness ${n}):</b><br>नाव: ________________________<br>पत्ता: ________________________<br>मोबाईल: __________ सही: _______</div>`;
}
function paper(b, biz, d, t = totals(d)) {
    if (!t)
        return "";
    const borrower = esc(b.name), lender = esc(biz);
    const principal = figure(t.principal), pending = figure(t.pending), total = figure(t.total);
    const wordsTotal = amountWords(t.total);
    return `<article class="vc-paper${d.stamp ? " vc-stamp" : ""}" lang="mr">
    <div class="vc-frame">
      <div class="vc-title"><strong>मागणीनुसार देय वचनचिठ्ठी</strong><br>DEMAND PROMISSORY NOTE</div>
      <div class="vc-law">(भारतीय परक्राम्य लिखत अधिनियम, १८८१ च्या कलम ४ अन्वये / Under Section 4, Negotiable Instruments Act, 1881)</div>
      <div><b>धनको / कर्ज देणारे:</b> ${lender}</div>
      <div><b>पत्ता / कार्यालय:</b> __________________ | <b>मोबाईल:</b> ____________</div>
      <div class="vc-people">${party(b.name || "", cleanMobile(b.mobile), false)}${party(b.guarantor || "", "", true)}</div>
      ${d.table && d.rows.length ? `<table>
        <thead><tr><th colspan="4">मागील बाकी व एकूण देय तपशील (Month-wise Pending Dues)</th></tr>
        <tr><th>अ.क्र. (S.No.)</th><th>महिना (Month)</th><th>थकीत रक्कम (Pending)</th><th>स्थिती (Status)</th></tr></thead>
        <tbody>${d.rows.map((r, i) => `<tr><td>${digits(String(i + 1))}</td><td>${monthLabel(r.label)}</td><td>${figure(toPaise(r.amount))}</td><td>बाकी (Pending)</td></tr>`).join("")}</tbody>
      </table>` : ""}
      <div class="vc-totals"><b>मुद्दल (Principal): ${principal}　+　एकूण मागील बाकी (Pending): ${pending}　=　एकूण देय (Total Payable): ${total}</b>
        <br>(अक्षरी: ${wordsTotal} / ${englishAmount(t.total)})</div>
      <div class="vc-terms">
        <b>कायदेशीर मजकूर (Repayment Undertaking):</b><br>
        मी, ${borrower} (कर्जदार), याद्वारे ${lender} (कर्ज देणारे) किंवा त्यांच्या आदेशानुसार कोणासही विनाअटी वचन देतो की, मी घेतलेली मूळ मुद्दल रक्कम ${principal} (अक्षरी ${amountWords(t.principal)}) आणि मागील थकीत ${pending} मिळून एकूण देय रक्कम ${total} (अक्षरी ${wordsTotal}) आणि त्यावर ठरलेले नियमित मासिक व्याज ${figure(toPaise(d.interest))} दरमहा ${digits(d.day)} तारखेला किंवा मागणीनुसार (On Demand) कायदेशीररीत्या विनाअटी तात्काळ परत करेन.
        <div><b>1. रक्कम पावती (Money Receipt):</b> ${d.receipt ? `मला सदर रक्कम ${principal} रोख / बँक ट्रान्सफर स्वरूपात पूर्णपणे प्राप्त झाली आहे, याची मी याद्वारे पावती देत आहे.` : "__________________________________________________"}</div>
        <div><b>2. सुरक्षा धनादेश (Security Cheque):</b> धनादेश क्र. ____________ बँक: ______________</div>
        <div><b>3. न्यायालयीन अधिकार क्षेत्र:</b> सदर व्यवहाराबाबत कायदेशीर वाद निर्माण झाल्यास तो स्थानिक दिवाणी न्यायालय ____________ यांच्या अधिकार क्षेत्रात चालवला जाईल.</div>
      </div>
      <div class="vc-execution">
        <div class="vc-sign">
          <div><b>महसूल तिकीट (REVENUE STAMP)</b><div><b>कर्जदाराची सही व अंगठा</b><br>(Borrower's Sign &amp; Thumb)</div></div>
          <div><div><b>जामीनदाराची स्वाक्षरी व अंगठा</b><br>(Guarantor's Sign &amp; Thumb)</div><div class="vc-line">डाव्या/उजव्या हाताचा अंगठा (Thumb)</div></div>
          <div><div><b>कर्ज देणाऱ्याची स्वाक्षरी</b><br>(Lender's Sign)</div><div class="vc-line">(${lender})</div></div>
        </div>
        <div class="vc-witness">${witness("1")}${witness("2")}<div class="vc-notary"></div></div>
      </div>
    </div>
    <div class="vc-footer">दिनांक: ${esc(d.date.split("-").reverse().join("/"))}　|　ठिकाण: ${esc(d.place.trim() || "____________")}　|　Demand Promissory Note (Negotiable Instruments Act, 1881)</div>
  </article>`;
}
const modalId = "vachanPrintModal";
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
    openModal(modalId, `<div class="modal-head"><h3>वचनचिट्ठी · Print Preview & Edit</h3><button type="button" class="sm" data-close>बंद</button></div>
    <div class="meta-box gold-text">हे बदल फक्त PDF प्रिंटसाठी आहेत — मुख्य मुद्दल बदलणार नाही.</div>
    <div class="vc-editor">
      <label><input type="checkbox" name="stamp"> e-Stamp Paper Mode · वर ३२% जागा रिकामी</label>
      <div class="vc-fields">
        <label>मुद्दल ₹<input name="principal" inputmode="decimal" value="${esc(printDraft.principal)}"></label>
        <label>मासिक व्याज ₹<input name="interest" inputmode="decimal" value="${esc(printDraft.interest)}"></label>
        <label>दिनांक<input name="date" type="date" value="${esc(printDraft.date)}"></label>
        <label>दर महिन्याची देय तारीख<input name="day" inputmode="numeric" value="${esc(printDraft.day)}"></label>
        <label>ठिकाण<input name="place" maxlength="80" placeholder="_______________"></label>
      </div>
      <strong>मागील बाकी · ${esc(fmtYmMr(printDraft.date.slice(0, 7)))} पूर्वीची</strong>
      <div data-rows>${printDraft.rows.map(rowHtml).join("")}</div>
      <button type="button" data-add class="sm">+ महिना Add करा</button>
      <label><input type="checkbox" name="table" ${printDraft.table ? "checked" : ""}> मागील बाकी तक्ता दाखवा</label>
      <div class="muted">तक्ता लपवला तरी बाकी एकूण रकमेत धरली जाईल. चालू महिन्याचे व्याज व विलंब शुल्क स्वतंत्र आहेत.</div>
      <label><input type="checkbox" name="receipt"> पूर्ण मुद्दल मिळाल्याची खात्री आहे — पावतीचा मजकूर छापा</label>
      <div data-summary aria-live="polite"></div>
      <div data-preview></div>
      <div class="row-between"><button type="button" data-reset>मूळ माहिती पुन्हा भरा</button><button type="button" class="primary" data-print>Print / PDF</button></div>
    </div>`, {
        maxWidth: "760px",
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
            function refresh() {
                const t = totals(printDraft);
                print.disabled = !t;
                summary.textContent = t ? "एकूण देय " + money(t.total) + " · " + amountWords(t.total)
                    : "रक्कम (दोन दशांशांपर्यंत), तारीख (१–३१) आणि प्रत्येक नोंदीचा वेगळा तपशील तपासा. शून्य बाकीची ओळ काढा.";
                preview.innerHTML = paper(borrower, biz, printDraft, t);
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
                if (key === "receipt" || key === "stamp" || key === "table")
                    printDraft[key] = input.checked;
                else if (key === "date" || key === "place" || key === "principal" || key === "interest" || key === "day")
                    printDraft[key] = input.value;
                else {
                    const row = input.parentElement;
                    printDraft.rows[Array.from(rows.children).indexOf(row)][input === row.firstElementChild ? "label" : "amount"] = input.value;
                }
                refresh();
            });
            print.addEventListener("click", () => {
                const live = current();
                if (!live || live.docVersion !== version || live !== borrower) {
                    showToast("खाते बदलले आहे. मूळ माहिती पुन्हा भरा.", "err");
                    return;
                }
                const html = paper(live, biz, printDraft);
                if (!html)
                    return;
                window.addEventListener("afterprint", () => document.querySelector("#printArea > .vc-paper")?.remove(), { once: true });
                printPureWhiteA4(html);
            });
            refresh();
        }
    });
}
