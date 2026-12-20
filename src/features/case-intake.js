import { toPaise, paiseToRupees } from "../core/ledger-v16.js";
export const roles = ["Plaintiff", "Defendant", "Court", "Other", "Review"];
const standard = {
    "Plaint": "plaint", "Prayer": "plaint", "Verification": "auto_plaint_body", "Promissory note": "promissory_note",
    "Form 10": "form10", "Court fee challan": "court_fee_challan", "Demand notice": "demand_notice",
    "Bailiff report": "summons", "Show cause": "show_cause", "Written statement": "ws", "Execution": "darkhast",
    "Order": "roznama_order", "Roznama": "roznama_order", "Salary slip": "auto_salary_slip", "ID proof": "auto_id_cards",
    "Index": "auto_index", "Filing form": "auto_filing_form", "Scrutiny": "auto_scrutiny", "Vakalatnama": "auto_vakalatnama",
    "Address memo": "auto_memo_addr", "List of documents": "auto_doc_list", "Power of attorney": "auto_poa",
    "Licence": "auto_license", "Cash book": "auto_handwritten_ledger", "Ledger": "auto_handwritten_ledger",
    "Postal tracking": "auto_postal_track", "Claim statement": "auto_particulars", "Affidavit": "auto_affidavit",
    "Plaint cover": "auto_docket", "Cheque": "cheque_copy", "Cheque return memo": "cheque_return_memo",
    "Garnishee order": "garnishee", "Section 138 complaint": "complaint_138"
};
function paperRole(tag, text = "", fields = {}) {
    if (["Judgment", "Order", "Decree", "Summons", "Show cause", "Warrant", "Attachment", "Bailiff report", "Roznama", "Scrutiny", "Garnishee order"].includes(tag))
        return "Court";
    const header = text.slice(0, 900);
    const plaintiff = /\b(?:on behalf of|filed by|for the|affidavit of) (?:the )?(?:plaintiff|petitioner|applicant)\b|(?<!प्रति)वादीतर्फे/i.test(header);
    const defendant = /\b(?:on behalf of|filed by|for the|affidavit of) (?:the )?(?:defendant|respondent)\b|प्रतिवादीतर्फे/i.test(header);
    if (plaintiff && defendant)
        return "Review";
    if (plaintiff || defendant)
        return plaintiff ? "Plaintiff" : "Defendant";
    if (["Plaint", "Prayer", "Plaint cover", "Claim statement"].includes(tag))
        return "Plaintiff";
    if (tag === "Written statement")
        return "Defendant";
    if (["Salary slip", "ID proof", "Licence", "Bank statement", "Vakalatnama", "Address memo", "Power of attorney", "Verification", "List of documents"].includes(tag)) {
        const body = nameKey(text);
        const hit = (s) => !!s && s.trim().split(/\s+/).length >= 2 && body.includes(nameKey(s));
        if (hit(fields.plaintiff) !== hit(fields.borrowerName))
            return hit(fields.plaintiff) ? "Plaintiff" : "Defendant";
    }
    return "Review";
}
function describePages(tags, pages, fields) {
    const titles = {}, starts = [];
    const pageRoles = tags.map((tag, i) => {
        const head = pages[i].split("\n").map(x => x.trim()).find(x => x.length >= 4 && x.length <= 75) || "";
        if (tag === "Review" && /^(?:[\p{L}\p{M} -]{2,50} (?:certificate|application|report|receipt|agreement|statement|पत्र|प्रमाणपत्र)|(?:certificate|application) (?:of|for) [\p{L}\p{M} -]{3,45})$/iu.test(head))
            titles[i + 1] = head;
        if (i && tag === tags[i - 1] && (titles[i + 1] || /^(?:summons|show cause notice|notice|receipt|warrant|order|bailiff report) (?:no\.?|number)\s*[:#-]?\s*[A-Z0-9]/i.test(head)))
            starts.push(i + 1);
        return paperRole(tag, pages[i], fields);
    });
    // A signature on the final affidavit page can identify a preceding continuation.
    for (let i = tags.length - 1; i > 0; i--) {
        if (tags[i] === "Affidavit" && tags[i - 1] === tags[i] && pageRoles[i - 1] === "Review" &&
            !/^affidavit/i.test(pages[i].trim()) && !starts.includes(i + 1))
            pageRoles[i - 1] = pageRoles[i];
    }
    return { roles: pageRoles, titles, starts };
}
// Derive groups at read time, including PDFs saved before the document tab existed.
export function documentGroups(file) {
    const groups = [];
    const breaks = new Set(file.starts), guesses = new Set(file.inferred);
    for (const [i, tag] of file.tags.entries()) {
        const n = i + 1, last = groups.at(-1);
        const role = file.roles?.[i] || paperRole(tag);
        if (last && last.tag === tag && !breaks.has(n) && !file.edits?.[n] && (!file.titles?.[n]) &&
            (role === "Review" || role === file.roles?.[last.start - 1] || (!file.roles && role === paperRole(tag))) && tag !== "ID proof" && tag !== "Review") {
            last.end = n;
            last.suggested ||= guesses.has(n);
            continue;
        }
        const edit = file.edits?.[n];
        const title = edit?.title || file.titles?.[n] || (tag === "Review" ? "Other document · " + n : tag);
        groups.push({ start: n, end: n, tag, slot: standard[tag] || tag.toLowerCase().replace(/ /g, "_"), title, role: edit?.role || role, suggested: guesses.has(n) || !!file.titles?.[n] });
    }
    return groups;
}
const headings = [
    ['Cheque return memo', /^(?:cheque return memo|return memo|चेक परतावा)/i],
    ['Cheque', /^(?:cheque (?:copy|no\.)|धनादेश प्रत)/i],
    ['Section 138 complaint', /^complaint (?:under|u\/?s).{0,16}138/i],
    ['Garnishee order', /^(?:garnishee order|salary attachment order|पगार जप्ती आदेश)/i],
    ['Bank statement', /^(?:bank statement|statement of account|बँक स्टेटमेंट)/i],
    ['Evidence affidavit', /^affidavit (?:in lieu of|of evidence)|^पुराव्याचे प्रतिज्ञापत्र/i],
    ['Cross examination', /^cross[- ]examination|^उलटतपासणी/i],
    ['Written statement', /^written statement|^leave to defend|^लेखी जबाब/i],
    ['Decree', /^(?:preliminary |final )?decree(?:\s|$)|हुकूमनामा/i],
    ['Show cause', /कारणे\s*दाखवा|show[- ]cause\s+notice/i],
    ['Bailiff report', /बेलि?फ\s*(?:रिपोर्ट|अहवाल)|बजावणी अहवाल|^return of service/i],
    ['Summons', /^(?:summons|समन्स)(?:\s|$)/i],
    ['Judgment', /^(?:निकालपत्र|न्यायनिर्णय)|\bjudg[e]?ment\s+delivered/i],
    ['Order', /^order sheet|^आदेश/i],
    ['Execution', /^execution (?:petition|proceedings)|^अंमलबजावणी/i],
    ['Warrant', /^(?:arrest |attachment |possession )?warrant|^वॉरंट/i],
    ['Attachment', /^(?:order of attachment|attachment order|जप्ती आदेश)/i],
    ['Settlement', /^(?:consent terms|settlement agreement|तडजोड)/i],
    ['Reply', /^(?:reply to|affidavit in reply|जबाब)/i],
    ['Payment receipt', /^(?:receipt of payment|payment receipt|पावती)/i],
    ['Plaint', /^(?:plaint|दावापत्र|फिर्याद)(?:\s|$)|\bplaint under order/i],
    ['Verification', /^verification\b/i],
    ['Form 10', /^form\s*(?:no\.?)?\s*10\b|^नमुना\s*(?:क्र\.?)?\s*10/i],
    ['Licence', /^(?:money lending licen[cs]e|सावकारी अनुज्ञप्ती)/i],
    ['Salary slip', /^(?:pay\s*slip|salary slip)|gross pay.{0,100}net pay/i],
    ['Cash book', /^cash\s*book/i], ['Ledger', /^ledger\b|^खाते उतारा/i],
    ['Promissory note', /^(?:demand )?promissory note|^वचनचिठ्ठी/i],
    ['ID proof', /\b(?:aadhaar|unique identification authority|permanent account number card|year of birth\s*[:\-]?\s*\d{4}.{0,20}(?:male|female))\b|आधार कार्ड/i],
    ['Returned envelope', /returned to sender|return to sender|unclaimed.{0,35}post|परत पाठव/i],
    ['Demand notice', /^(?:demand notice|notice (?:of demand|under section 138))\b/i],
    ['Notice', /^(?:notice(?! to show cause)|नोटीस)(?:\s|$)/i],
    ['Exhibit', /^exhibit\s*[: -]?\w+\s+(?:copy|proof)/i],
    ['Index', /\bINDEX\b.*(?:PARTICULARS|PAGE NO)/i],
    ['Court fee challan', /CHALLAN.*(?:MTR|GRN)|GRN.*Court Fees Stamps/i],
    ['Bailiff report', /bailiff.{0,20}report|process server.{0,10}report|बेलीफ अहवाल/i],
    ['Show cause', /show\s*cause\s*(?:notice|order)|notice to show cause|कारणे दाखवा/i],
    ['Summons', /^(?:.{0,160} )?summons (?:for|to)|^समन्स/i],
    ['Execution', /execution application|darkhast|दरखास्त/i],
    ['Decree', /^(?:.{0,180} )?(?:final |preliminary )?decree (?:in|no|form)|^डिक्री/i],
    ['Judgment', /^judg[e]?ment\b|^न्यायनिर्णय|date of pronouncement of judgment/i],
    ['Order', /^(?:interim |final )?order\b|^आदेश/i],
    ['Prayer', /gist of prayer/i], ['Vakalatnama', /vakalat[an]*ama/i],
    ['Scrutiny', /scrutiny s|registration of plaints/i], ['Filing form', /case type.*name \(full/i],
    ['List of documents', /documents relied|list of documents/i],
    ['Address memo', /memorandum of address|advocates registered address/i],
    ['Affidavit', /affidavit (?:through|in support|of)|शपथपत्र/i],
    ['Claim statement', /particulars of claim|exhibit.{0,10}D\b.*int\. waived/i],
    ['Postal tracking', /track consignment|consignment status/i],
    ['Postal receipt', /postal receipt|speed post receipt/i],
    ['Promissory note', /on demand i\/we|promissory note.{0,28}promise to pay|वचनचिठ्ठी/i],
    ['Power of attorney', /power of at\w{1,3}rn\w{1,3}/i],
    ['Demand notice', /legal notice|notice of demand|by registered post|post with a\/d/i],
    ['Roznama', /roznama|rozanama|रोजनामा/i], ['Written statement', /^written statement/i],
    ['Notes', /^notes of arguments|^written arguments/i],
    ['Plaint', /summary (?:civil )?suit no.*of mumbai an adult/i]
];
export const slots = [...new Set([...headings.map(([s]) => s), 'Form 10', 'Licence', 'Ledger', 'Cash book', 'ID proof', 'Salary slip', 'Returned envelope', 'Plaint cover', 'Verification', 'Exhibit', 'Notice', 'Reply', 'Attachment', 'Warrant', 'Settlement', 'Payment receipt', 'Review'])];
export const cnrKey = (x) => String(x || '').replace(/[\s-]/g, '').toUpperCase();
const nameKey = (x) => String(x || '').normalize('NFKC').toLowerCase().replace(/^(mr|mrs|ms|shri|smt)\.?\s+/, '').replace(/[^\p{L}\p{M}\p{N}]/gu, '');
function iso(raw) {
    if (!raw)
        return '';
    const [d, m, y] = raw.split(/[./-]/).map(x => x.padStart(2, '0')), s = [y, m, d].join('-'), dt = new Date(s);
    return Number.isFinite(+dt) && dt.toISOString().slice(0, 10) === s ? s : '';
}
// A scan hint can only fill an unknown category. Keep it separate from extracted facts.
function suggestScans(tags, flat, layouts) {
    const inferred = [];
    const suggest = (i, label) => {
        if (tags[i] === "Review" && layouts[i]) {
            tags[i] = label;
            inferred.push(i + 1);
        }
    };
    const index = flat.filter((_, i) => tags[i] === "Index").join(" ");
    const accounts = /licen[cs]e.{0,45}cash\s*book.{0,30}ledger/i.test(index);
    for (const [i, shape] of layouts.entries()) {
        if (!shape || tags[i] !== "Review")
            continue;
        if (shape.pay)
            suggest(i, "Salary slip");
        else if (shape.licence)
            suggest(i, "Licence");
        else if (shape.identity)
            suggest(i, "ID proof");
        else if (accounts && tags[i + 1] === "Promissory note" && shape.dark > .45 && shape.width > .8)
            suggest(i, "Licence");
        else if (tags[i - 1] === "Power of attorney" && tags[i + 2] === "Promissory note" && accounts && shape.ink > .06 && shape.ink < .3 && shape.width < .7)
            suggest(i, "ID proof");
        else if (tags[i - 1] === "Form 10" && accounts && shape.vertical > .65 && shape.width > .45)
            suggest(i, "Licence");
        else if (tags[i - 1] === "ID proof" && shape.vertical < .5 && shape.ink > .015 && shape.ink < .16 && shape.height < .35 && shape.width < .6)
            suggest(i, "ID proof");
        else if (tags[i - 1] === "Salary slip" && tags[i + 1] === "Demand notice" && shape.ink > .04 && shape.ink < .2 && shape.height < .32 && shape.width < .65)
            suggest(i, "ID proof");
    }
    for (const [i, t] of tags.entries()) {
        // Require the indexed sequence, a ruled spread and independent boundaries.
        if (t === "Licence" && accounts && tags[i - 1] === "Form 10" && tags[i + 3] === "ID proof" &&
            tags[i + 1] === "Review" && tags[i + 2] === "Review" && layouts[i + 1]?.ink > .55 && layouts[i + 1]?.dark < .2 &&
            layouts[i + 2]?.ink > .03 && layouts[i + 2]?.ink < .35) {
            suggest(i + 1, "Cash book");
            suggest(i + 2, "Ledger");
        }
        if (t === "Postal receipt") {
            const end = tags.indexOf("Postal tracking", i + 1);
            if (end > i + 1 && end - i <= 5 && /returned|refused|unclaimed|addressee left/i.test(flat.slice(end, end + 3).join(" "))) {
                for (let j = i + 1; j < end; j++) {
                    const s = layouts[j];
                    if (s && s.height > .8 && s.width > .4 && s.width < .9 && s.ink > .35 && s.ink < .82)
                        suggest(j, "Returned envelope");
                }
            }
        }
    }
    return inferred.sort((a, b) => a - b);
}
export function analyse(input, layouts = []) {
    const pages = input.map(p => p.normalize("NFC").replace(/[०-९]/g, d => String(d.charCodeAt(0) - 2406)).replace(/[\u200B-\u200D]/g, ""));
    if (!pages.length)
        throw Error('No pages');
    const first = pages[0], flat = pages.map(p => p.replace(/\s+/g, ' ').trim());
    const ids = flat.map(p => Array.from(p.toUpperCase().matchAll(/\b([A-Z]{4}[\s-]?\d{2}[\s-]?\d{6}[\s-]?\d{4})\b/g), m => cnrKey(m[1])));
    const cnrs = [...new Set(ids.flat())];
    const tags = flat.map(s => headings.find(([, re]) => re.test(s.slice(0, 780)))?.[0] || 'Review');
    for (const [i, page] of pages.entries()) {
        if (tags[i] !== "Review")
            continue;
        const heading = page.split(/\r?\n/, 16).map(x => x.trim().replace(/\s+/g, " ")).find(x => /^(?:judg(?:e)?ment|final decree|decree|summons|plaint|written statement|show cause notice|order|आदेश|न्यायनिर्णय|हुकूमनामा|समन्स|कारणे दाखवा नोटीस)$/i.test(x));
        if (heading)
            tags[i] = headings.find(([, re]) => re.test(heading))?.[0] || "Review";
    }
    // Use printed ranges only when bounded and consistent with independent headings.
    for (const [index, text] of pages.entries()) {
        if (tags[index] !== "Index")
            continue;
        for (const line of text.split(/\r?\n/)) {
            const row = line.match(/^\s*(?:\d+[.)]?\s+)?(.{2,80}?)\s+(\d{1,3})\s*[-–—]\s*(\d{1,3})\s*$/);
            if (!row)
                continue;
            const slot = slots.find(x => x.toLowerCase() === row[1].trim().toLowerCase());
            const from = Number(row[2]), to = Number(row[3]);
            if (!slot || from <= index + 1 || to < from || to > pages.length)
                continue;
            if (tags.slice(from - 1, to).every(t => t === "Review" || t === slot))
                tags.fill(slot, from - 1, to);
        }
    }
    const bundle = tags[0] === "Prayer" && tags[1] === "Index";
    if (bundle) {
        const filing = tags.indexOf("Filing form");
        if (filing > 1 && filing <= 6) {
            for (let i = 2; i < filing; i++)
                if (/(?:^|\s)\d+\s*[.)]\s*\w/.test(flat[i].slice(0, 70)) && !/^(?:Judgment|Order|Decree|Execution|Show cause|Summons)$/.test(tags[i]))
                    tags[i] = "Index";
        }
    }
    for (const [i, text] of flat.entries()) {
        const prev = tags[i - 1];
        if (bundle && i === tags.length - 1 && /suit no\./i.test(text) && /plain\s*t\b.{0,35}dated/i.test(text))
            tags[i] = "Plaint cover";
        if (tags[i] !== "Review")
            continue;
        if (/^verification/i.test(text))
            tags[i] = "Verification";
        else if (/\bform\s*no\.?\s*10\b/i.test(text) && prev === "Promissory note")
            tags[i] = "Form 10";
        else if (prev === "Scrutiny" && /whether .{0,130}(?:leave|suit|plaint|averment)/i.test(text))
            tags[i] = prev;
        else if (prev === "Power of attorney" && /my attorney|my said attorney|on my behalf|in witness whereof|said attorney|virtue of power/i.test(text))
            tags[i] = prev;
        else if (prev === "Demand notice" && /my client|receipt of this notice|on behalf of my/i.test(text))
            tags[i] = prev;
        else if (/ack fee|postal tariff|india post.{0,80}counter/i.test(text))
            tags[i] = "Postal receipt";
    }
    if (bundle) {
        const scrutiny = tags.lastIndexOf("Scrutiny"), plaint = tags.indexOf("Plaint");
        const indexText = flat.filter((_, i) => tags[i] === "Index").join(" ");
        if (scrutiny >= 0 && plaint > scrutiny + 1 && plaint - scrutiny <= 10 && /scrutiny.{0,60}roz(?:ana?m|nama).{0,35}plaint/i.test(indexText)
            && tags.slice(scrutiny + 1, plaint).every((t, j) => t === "Review" && flat[scrutiny + j + 1].length < 25)) {
            tags.fill("Roznama", scrutiny + 1, plaint);
        }
        for (const [a, b] of [['Plaint', 'Vakalatnama'], ['Vakalatnama', 'Address memo'], ['Affidavit', 'Court fee challan']]) {
            const start = tags.indexOf(a), end = tags.indexOf(b, start + 1);
            if (start < 0 || end < 0 || end - start > 20)
                continue;
            for (let i = start + 1; i < end; i++) {
                if (tags[i] === "Verification")
                    break;
                const mention = a === "Plaint" && ["Power of attorney", "Promissory note", "Postal receipt"].includes(tags[i]) && /\b(?:plaintiff|defendant)\b/i.test(flat[i]) && !/^(?:power of attorney|promissory note|postal receipt)\s*(?:\n|$)/i.test(pages[i]);
                if ((tags[i] !== "Review" && !mention) || flat[i].length < 80)
                    break;
                tags[i] = a;
            }
        }
    }
    const inferred = suggestScans(tags, flat, layouts);
    const fields = {}, source = {}, conflicts = new Set();
    function add(k, v, i = 0) {
        if (!v?.trim() || conflicts.has(k))
            return;
        if (fields[k] && fields[k] !== v.trim()) {
            conflicts.add(k);
            delete fields[k];
            delete source[k];
            return;
        }
        if (!fields[k]) {
            fields[k] = v.trim();
            source[k] = i + 1;
        }
    }
    if (cnrs.length === 1)
        add('cnr', cnrs[0], ids.findIndex(a => a.includes(cnrs[0])));
    add('borrowerName', first.match(/(?:^|\n)\s*(?:Versus|V\/s\.?|Vs\.?)\s*\n\s*(?:Mr[s]?\.?\s+)?([^\n\]]{3,100})/i)?.[1]?.replace(/\s+Defendant.*$/i, ''));
    add('plaintiff', first.match(/(?:^|\n)\s*(?:Mrs?\.?\s+|SUMMARY CIVIL SUIT NO\..{1,50}\n)([^\n\]]{3,95})/i)?.[1]);
    add('courtName', first.match(/(?:^|\n)\s*IN THE ([^\n]{3,95}\bCOURT\b[^\n]{0,55}(?:\n(?:FOR GREATER |AT |(?<=AT\n))[^\n]{2,48})?)/i)?.[1]?.replace(/\s+/g, ' '));
    const suit = flat[0].match(/(?:summary|sum) (?:civil )?suit no\.?\s*(\d+)\s*(?:of|\/)\s*(\d{4})/i);
    if (suit)
        add('caseNo', suit[1] + '/' + suit[2]);
    for (const [k, label] of Object.entries({ filingDate: 'Presented on', registered: 'Registered on', decided: 'Decided on', hearing: 'Next hearing date', service: 'Date of service', issued: 'Date of issue', returnDate: 'Returnable on' })) {
        add(k, iso(flat[0].match(new RegExp(label + '\\s*:?\\s*(\\d{2}[./-]\\d{2}[./-]\\d{4})', 'i'))?.[1]));
    }
    const events = [];
    for (const [pageIndex, text] of flat.entries()) {
        const facts = {};
        for (const [key, pattern] of [
            ['processNo', /(?:summons|process|notice|warrant)\s*(?:no\.?|number)\s*[:#-]?\s*([A-Z0-9/-]{2,32})/i],
            ['serviceResult', /service status\s*:\s*(not served|served|refused|unserved|pending|returned)\b/i],
            ['reportNo', /(?:bailiff|service) report no\.?\s*[:#-]?\s*([A-Z0-9/-]{2,32})/i],
            ['exhibit', /exhibit\s*:\s*([A-Z0-9/-]{1,12})/i],
            ['replyBy', /(?:reply by|show cause on|appear on)\s*:?\s*(\d\d[./-]\d\d[./-]\d{4})/i]
        ]) {
            const found = text.match(pattern)?.[1];
            const val = key === 'replyBy' ? iso(found) : found;
            if (val) {
                facts[key] = val;
                add(key, val, pageIndex);
            }
        }
        for (const [key, label] of Object.entries({ issued: "Date of issue", service: "Date of service", returnDate: "Returnable on", hearing: "Next hearing date" })) {
            const date = iso(text.match(new RegExp(label + "\\s*:?\\s*(\\d\\d?[./-]\\d\\d?[./-]\\d{4})", "i"))?.[1]);
            if (date) {
                facts[key] = date;
                add(key, date, pageIndex);
            }
        }
        // Keep document-specific metadata at its source. No accounting entries are created.
        for (const line of pages[pageIndex].split(/\r?\n/)) {
            const pair = line.match(/^\s*(document title|certificate no\.?|registration no\.?|filing no\.?|order date|date of judgment|date of decision|order no\.?|decree no\.?|execution no\.?|bailiff name|process server|receipt no\.?|exhibit no\.?|cheque no\.?|return reason|licen[cs]e no\.?|employer|salary month|advocate for defendant|advocate for respondent|आदेश दिनांक|दस्तऐवज क्रमांक|बेलीफचे नाव|पावती क्रमांक)\s*[:：]\s*(.{1,120})$/i);
            if (pair)
                facts[pair[1].toLowerCase()] = pair[2].trim();
        }
        if (Object.keys(facts).length)
            events.push({ page: pageIndex + 1, kind: tags[pageIndex], facts });
    }
    for (const [i, page] of pages.entries()) {
        for (const line of page.split(/\r?\n/)) {
            for (const [k, re] of [
                ['borrowerName', /^(?:defendant|respondent|accused|प्रतिवादी|आरोपी)\s*[:\-]\s*(.{2,110})$/i],
                ['plaintiff', /^(?:plaintiff|petitioner|वादी|अर्जदार)\s*[:\-]\s*(.{2,110})$/i],
                ['caseNo', /^(?:case|civil suit|regular civil suit|summary civil suit|execution application|दावा|प्रकरण)\s*(?:no\.?|number|क्र\.?)\s*[:\-]?\s*(\d+\s*\/\s*\d{4})$/i],
                ['courtName', /^(?:court name|न्यायालय)\s*[:\-]\s*(.{3,140})$/i],
                ['judgeName', /^(?:judge|coram|न्यायाधीश)\s*[:\-]\s*(.{3,80})$/i],
                ['advocateName', /^(?:advocate for plaintiff|advocate name)\s*[:\-]\s*(.{3,80})$/i],
                ['filingDate', /^(?:filing date|date of filing|दाखल दिनांक)\s*[:\-]\s*(\d\d?[./-]\d\d?[./-]\d{4})$/i],
                ['hearing', /^(?:next hearing date|पुढील तारीख)\s*[:\-]\s*(\d\d?[./-]\d\d?[./-]\d{4})$/i],
                ['noticeDate', /^(?:notice date|नोटीस दिनांक)\s*[:\-]\s*(\d\d?[./-]\d\d?[./-]\d{4})$/i],
                ['decreeDate', /^date of decree\s*[:\-]\s*(\d\d?[./-]\d\d?[./-]\d{4})$/i],
                ['claimAmount', /^(?:suit amount|claim amount|दावा रक्कम)\s*[:\-]\s*(?:₹|Rs\.?|INR)?\s*([\d,]+(?:\.\d{1,2})?)$/i],
                ['award', /^(?:decretal amount|amount awarded)\s*[:\-]\s*(?:₹|Rs\.?|INR)?\s*([\d,]+(?:\.\d{1,2})?)$/i],
                ['trackingNo', /^(?:consignment no\.?|tracking id)\s*[:\-]\s*([A-Z]{2}\d{9}IN)$/i],
                ['challanGrn', /^GRN\s*[:\-]\s*([A-Z0-9]{10,25})$/i]
            ]) {
                const value = line.trim().match(re)?.[1];
                if (k === "borrowerName" && value && /^(ex[- ]?parte|absent|present|advocate|in person)\b/i.test(value))
                    continue;
                if (value)
                    add(k, k.endsWith("Date") || k === "hearing" ? iso(value) : ["claimAmount", "award"].includes(k) ? value.replace(/,/g, "") : value, i);
            }
        }
    }
    const amount = (s) => s?.replace(/,/g, '');
    if (tags[0] === 'Prayer') {
        add('claimAmount', amount(flat[0].match(/sum of (?:to )?Rs\.?\s*([\d,]+(?:\.\d{1,2})?)/i)?.[1]));
        add('claimedPrincipal', amount(flat[0].match(/principal sum of Rs\.?\s*([\d,]+(?:\.\d{1,2})?)/i)?.[1]));
        add('claimedRate', flat[0].match(/rate of ([\d.]+)%/i)?.[1]);
    }
    for (const [i, s] of flat.entries()) {
        if (tags[i] === 'Court fee challan')
            add('challan', amount(s.match(/Total Payment Details\s*\/?([\d,]+\.\d{2})/i)?.[1]), i);
        if (['Judgment', 'Order', 'Decree'].includes(tags[0]) && /\bORDER\b/.test(s) && /shall pay/i.test(s)) {
            const order = s.slice(s.lastIndexOf('ORDER'));
            add('award', amount(order.match(/shall pay the amount of Rs\.?\s*([\d,]+(?:\.\d{1,2})?)/i)?.[1]), i);
            add('decreePrincipal', amount(order.match(/principal (?:balance )?amount of Rs\.?\s*([\d,]+(?:\.\d{1,2})?)/i)?.[1]), i);
            const rate = order.match(/interest at the rate of (\d+(?:\.\d+)?)%\s*p\.a\. from (\d\d[./-]\d\d[./-]\d{4})/i);
            add('courtInterestPct', rate?.[1], i);
            add('courtInterestStartDate', iso(rate?.[2]), i);
        }
    }
    return { ...describePages(tags, pages, fields), fields, source, tags, inferred, cnrs, events, conflicts: [...conflicts] };
}
export function matchCases(cases, { fields, cnrs }) {
    if (cnrs.length > 1)
        return { blocked: true, candidates: [] };
    const exact = fields.cnr ? cases.filter(c => cnrKey(c.cnr) === fields.cnr) : [];
    if (exact.length)
        return { blocked: exact.length > 1, candidates: exact, exact: exact.length === 1 };
    const candidates = cases.filter(c => compatible(c, fields) && nameKey(fields.borrowerName) && nameKey(c.borrowerName) === nameKey(fields.borrowerName));
    const same = candidates.filter(c => fields.caseNo && c.caseNo?.replace(/\s/g, "") === fields.caseNo.replace(/\s/g, ""));
    const [one] = candidates;
    const suggested = same.length === 1 ? same[0] : candidates.length === 1 && (!fields.caseNo || !one.caseNo) && one.caseType !== "execution" ? one : undefined;
    return { candidates, suggested };
}
export function compatible(c, f) { return !c.cnr || !f.cnr || cnrKey(c.cnr) === cnrKey(f.cnr); }
export const hash = async (data) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', data)), x => x.toString(16).padStart(2, '0')).join('');
export async function storeFile(file, write, staged) {
    const chunk = 450000;
    for (let offset = 0; offset < file.size; offset += chunk) {
        const id = crypto.randomUUID(), bytes = new Uint8Array(await file.slice(offset, offset + chunk).arrayBuffer());
        let s = '';
        for (let i = 0; i < bytes.length; i += 8192)
            s += String.fromCharCode(...bytes.subarray(i, i + 8192));
        staged.push(id);
        if (!await write(id, 'data:application/octet-stream;base64,' + btoa(s)))
            throw Error('Upload failed');
    }
}
export async function restoreFile(record, read) {
    const chunks = [];
    for (let i = 0; i < record.pageSubDocIds.length; i += 4) {
        const parts = await Promise.all(record.pageSubDocIds.slice(i, i + 4).map(id => read(id)));
        for (const url of parts) {
            if (!url.startsWith('data:application/octet-stream;base64,'))
                throw Error('Invalid chunk');
            chunks.push(Uint8Array.from(atob(url.split(',')[1]), ch => ch.charCodeAt(0)));
        }
    }
    const mime = record.mime;
    const blob = new Blob(chunks, { type: mime === "image/png" || mime === "image/jpeg" || mime === "image/webp" ? mime : "application/pdf" });
    if (await hash(await blob.arrayBuffer()) !== record.sha256)
        throw Error('PDF checksum mismatch');
    return blob;
}
export function reviewedCase(c, fields, record, apply) {
    if (!compatible(c, fields))
        throw Error('CNR conflict');
    if (fields.cnr && !/^[A-Z0-9]{16}$/.test(fields.cnr))
        throw Error("Invalid CNR");
    for (const [k, v] of Object.entries(fields)) {
        if ((k.endsWith("Date") || ["registered", "decided", "issued", "service", "hearing", "replyBy"].includes(k)) &&
            (!/^\d{4}-\d\d-\d\d$/.test(v) || iso(v.split("-").reverse().join("/")) !== v))
            throw Error("Check date " + k);
        if (["claimAmount", "claimedPrincipal", "award", "decreePrincipal", "challan", "courtInterestPct", "claimedRate"].includes(k) && !/^\d{1,12}(?:\.\d{1,2})?$/.test(v))
            throw Error("Review " + k);
    }
    if (c.caseFiles?.some(x => x.sha256 === record.sha256))
        throw Error('Already filed');
    const next = { ...c, caseFiles: [...(c.caseFiles || []), record] };
    if (!apply)
        return next;
    for (const key of ['cnr', 'caseNo', 'filingDate', 'claimAmount', 'decreePrincipal', 'courtInterestPct', 'courtInterestStartDate', 'courtName', 'judgeName', 'advocateName', 'decreeDate', 'noticeDate', 'challanGrn']) {
        if (!fields[key] || next[key])
            continue;
        let value = fields[key];
        if (['claimAmount', 'decreePrincipal', 'courtInterestPct'].includes(key)) {
            if (!/^\d{1,12}(?:\.\d{1,2})?$/.test(value))
                throw Error('Review ' + key);
            value = paiseToRupees(toPaise(value));
            if (key === 'courtInterestPct' && value > 100)
                throw Error('Review interest');
        }
        Object.assign(next, { [key]: value });
    }
    if (fields.plaintiff && !c.legalMeta?.plaintiffName)
        next.legalMeta = { ...next.legalMeta, plaintiffName: fields.plaintiff };
    if (fields.hearing && c.status === "active" && !c.nextHearingDate)
        next.nextHearingDate = fields.hearing;
    return next;
}
export function readIndex(doc, sha256, count) {
    if (doc?.version !== 1 || doc.sha256 !== sha256 || !Array.isArray(doc.groups) || doc.groups.length > count)
        throw Error('Index does not match this PDF');
    const tags = [];
    for (const { from, to, slot } of doc.groups) {
        if (from !== tags.length + 1 || !Number.isInteger(to) || to < from || to > count || !slots.includes(slot))
            throw Error('Invalid page index');
        while (tags.length < to)
            tags.push(slot);
    }
    if (tags.length !== count)
        throw Error('Incomplete index');
    return tags;
}
