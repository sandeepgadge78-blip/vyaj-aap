import { toPaise, paiseToRupees } from "../core/ledger-v16.js";
const headings = [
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
    ['Notice', /^(?:notice|नोटीस)(?:\s|$)/i],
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
export function analyse(input) {
    const pages = input.map(p => p.normalize("NFC").replace(/[०-९]/g, d => String(d.charCodeAt(0) - 2406)).replace(/[\u200B-\u200D]/g, ""));
    if (!pages.length)
        throw Error('No pages');
    const first = pages[0], flat = pages.map(p => p.replace(/\s+/g, ' ').trim());
    const ids = flat.map(p => Array.from(p.toUpperCase().matchAll(/\b([A-Z]{4}[\s-]?\d{2}[\s-]?\d{6}[\s-]?\d{4})\b/g), m => cnrKey(m[1])));
    const cnrs = [...new Set(ids.flat())];
    const tags = flat.map(s => headings.find(([, re]) => re.test(s.slice(0, 780)))?.[0] || 'Review');
    // Only group sections bracketed by two identified headings.
    if (tags[0] === 'Prayer' && tags[1] === 'Index') {
        for (const [a, b] of [['Index', 'Filing form'], ['Plaint', 'Vakalatnama'], ['Vakalatnama', 'Address memo'], ['Affidavit', 'Court fee challan']]) {
            const start = tags.indexOf(a), end = tags.indexOf(b, start + 1);
            if (start < 0 || end < 0 || end - start > 20)
                continue;
            const block = tags.slice(start + 1, end);
            if (block.some(x => ['Judgment', 'Decree', 'Order', 'Summons', 'Show cause', 'Execution'].includes(x)))
                continue;
            for (let i = start + 1; i < end; i++)
                tags[i] = a;
        }
    }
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
    return { fields, source, tags, cnrs, events, conflicts: [...conflicts] };
}
export function matchCases(cases, { fields, cnrs }) {
    if (cnrs.length > 1)
        return { blocked: true, candidates: [] };
    const exact = fields.cnr ? cases.filter(c => cnrKey(c.cnr) === fields.cnr) : [];
    if (exact.length)
        return { blocked: exact.length > 1, candidates: exact, exact: exact.length === 1 };
    return { candidates: cases.filter(c => compatible(c, fields) && fields.borrowerName && nameKey(c.borrowerName) === nameKey(fields.borrowerName)) };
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
    for (const id of record.pageSubDocIds) {
        const url = await read(id);
        if (!url.startsWith('data:application/octet-stream;base64,'))
            throw Error('Invalid chunk');
        chunks.push(Uint8Array.from(atob(url.split(',')[1]), ch => ch.charCodeAt(0)));
    }
    const blob = new Blob(chunks, { type: 'application/pdf' });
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
