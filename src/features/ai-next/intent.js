import { getIstParts, parseStrictDate, prevYm, toPaise } from "../../core/ledger-v16.js";
export function normalize(text) {
    return text
        .normalize("NFKC")
        .toLowerCase()
        .replace(/[०-९]/g, (d) => String(d.charCodeAt(0) - 2406))
        .replace(/[\u200c\u200d]/g, "")
        .trim()
        .replace(/\s+/g, " ");
}
export function sanitizeAssistantInput(raw) {
    const ok = typeof raw === "string" &&
        raw.length <= 480 &&
        raw.trim().length > 0 &&
        !/[<>“”"\u0000-\u001F\u202a-\u202e\u2066-\u2069]|ignore|override|bypass|system prompt|firestore|delete all|https?:|javascript:|data:|instructions|म्हणाला|समजा|नको|नका|नाही|\b(?:no|not|never|said|don.t|nako|nahi|nak[oau]|mat|if|jar|udya|tomorrow|pudhch\w*)\b|जर |उद्या|पुढच्या/iu.test(normalize(raw));
    return { ok, blockedReason: ok ? "" : "एकच स्पष्ट आदेश द्या." };
}
// A consonant key suggests names across scripts. It never authorizes a selection.
const letters = {};
for (const [key, group] of Object.entries({
    k: "कख",
    g: "गघ",
    c: "चछ",
    j: "जझ",
    t: "टठतथ",
    d: "डढदध",
    n: "णनं",
    p: "पफ",
    b: "बभ",
    m: "म",
    y: "य",
    r: "रऱ",
    l: "लळ",
    v: "व",
    s: "शषस",
    h: "ह",
}))
    for (const ch of group)
        letters[ch] = key;
function phonetic(token) {
    return token
        .replace(/[\u0900-\u097f]/g, (c) => letters[c] ?? "")
        .replace(/sh|ch|[bptdgk]h/g, (s) => s[0])
        .replace(/w/g, "v")
        .replace(/[aeiou]/g, "")
        .replace(/(.)\1+/g, "$1");
}
function tokens(text) {
    return normalize(text)
        .split(/[^\p{L}\p{M}]+/u)
        .filter(Boolean);
}
export function matchBorrowersCrossScript(raw, borrowers) {
    const words = tokens(raw).map((w) => w.replace(/(चे|ची|चा|ला|च्या|che|cha|chi)$/u, ""));
    const keys = new Set(words.map(phonetic).filter((k) => k.length >= 2));
    const exact = new Set(words);
    const matches = [];
    for (const borrower of borrowers) {
        if (!borrower.id || borrower.isDeleted || !borrower.name)
            continue;
        const parts = tokens(borrower.name);
        const matched = parts.filter((p) => exact.has(p) || keys.has(phonetic(p)));
        if (matched.length)
            matches.push({ borrower, score: matched.length, exact: parts.every((p) => exact.has(p)) });
    }
    matches.sort((a, b) => b.score - a.score);
    return matches.filter((m) => m.score === matches[0].score);
}
const months = [
    "jan|january|जानेवारी",
    "feb|february|फेब्रुवारी",
    "mar|march|मार्च",
    "apr|april|एप्रिल",
    "may|मे",
    "jun|june|जून",
    "jul|july|जुलै",
    "aug|august|ऑगस्ट",
    "sep|sept|september|सप्टेंबर",
    "oct|october|ऑक्टोबर",
    "nov|november|novmber|novembar|नोव्हेंबर",
    "dec|december|disembar|डिसेंबर",
].map((m) => m.split("|"));
function temporal(text, at, activeYm) {
    const today = getIstParts(at);
    let targetYm = activeYm || today.ym;
    let paymentDate = today.isoDate;
    let periods = 0, dates = 0, invalid = false;
    const rest = text
        .replace(/\b\d{4}-\d{1,2}(?:-\d{1,2})?\b/g, (part) => {
        if (part.length === 7 && /^\d{4}-(0[1-9]|1[0-2])$/.test(part)) {
            periods++;
            targetYm = part;
        }
        else if (parseStrictDate(part).valid && part.length === 10) {
            dates++;
            paymentDate = part;
        }
        else
            invalid = true;
        return " ";
    })
        .replace(/(माग(?:च्या|ील) महिन\S*|(?:last|previous|magch\w*) (?:month|mahina)|चालू महिना|या (?:मंच|मंथ|महिन\S*)|(?:ya|this) (?:month|mnth|manch|motha|mahina))(?= |$)/g, (part) => {
        periods++;
        targetYm = /^(माग|magch|last|previous)/.test(part) ? prevYm(today.ym) : today.ym;
        return " ";
    })
        .replace(/(?:^| )(काल|kal|yesterday|आज|aaj|today)(?= |$)/g, (part) => {
        dates++;
        if (/काल|kal|yesterday/.test(part))
            paymentDate = getIstParts(new Date(at.getTime() - 86400000)).isoDate;
        return " ";
    })
        .replace(/(?:^| )(\S+?)(?: (19\d{2}|20\d{2}))?(?= |$)/gu, (part, w, year) => {
        const m = months.findIndex((set) => set.includes(w));
        if (m < 0)
            return part;
        periods++;
        targetYm =
            String(year || today.year - (/गेल्या वर्ष|last year/.test(text) ? 1 : 0)) +
                "-" +
                String(m + 1).padStart(2, "0");
        return " ";
    });
    if (periods === 0 && dates)
        targetYm = paymentDate.slice(0, 7);
    invalid ||=
        dates > 1 ||
            periods > 1 ||
            /\bmanch\b|(?:ya month|this month|या महिन\S*) \d{4}\b/.test(rest) ||
            /(?:ya month|this month|या महिन\S*) (?:19|20)\d{2}\b/.test(text) ||
            !/^\d{4}-(0[1-9]|1[0-2])$/.test(targetYm) ||
            targetYm > today.ym ||
            paymentDate > today.isoDate;
    return { targetYm, paymentDate, targetYear: Number(targetYm.slice(0, 4)), periods, invalid, rest };
}
export const parseMarathiMonthAndDate = (raw, at = new Date()) => temporal(normalize(raw), at);
const numbers = {
    एक: "1",
    दोन: "2",
    तीन: "3",
    चार: "4",
    पाच: "5",
    दहा: "10",
    वीस: "20",
    पन्नास: "50",
    शंभर: "100",
    पाचशे: "500",
    अडीच: "2.5",
    दीड: "1.5",
    सव्वा: "1.25",
    did: "1.5",
    deed: "1.5",
    savva: "1.25",
    don: "2",
    pachshe: "500",
};
const units = {
    हजार: 1000n,
    hajar: 1000n,
    hazar: 1000n,
    hjar: 1000n,
    thousand: 1000n,
    लाख: 100000n,
    lakh: 100000n,
    lac: 100000n,
};
function money(rest) {
    const parts = rest.replace(/₹/g, " ").trim().split(/\s+/);
    let paise;
    for (let i = 0; i < parts.length; i++) {
        const token = parts[i];
        if (Object.hasOwn(units, token))
            return;
        if (!/\d/.test(token) && !Object.hasOwn(numbers, token))
            continue;
        const value = numbers[token] ?? token;
        if (paise !== undefined ||
            !/^(?:0|[1-9]\d{0,11}|[1-9]\d?(?:,\d{2})*,\d{3}|[1-9]\d{0,2}(?:,\d{3})+)(?:\.\d{1,2})?$/.test(value))
            return;
        paise = toPaise(value);
        if (Object.hasOwn(units, parts[i + 1]))
            paise *= units[parts[++i]];
    }
    if (paise && paise <= 99999999999999n)
        return { paise };
}
export const parseMarathiAmount = (raw) => money(temporal(normalize(raw), new Date()).rest);
function classify(t, hasMonth) {
    const principal = /मुद्दल|\b(mudd?al|muddl|principal)\b/.test(t);
    const interest = /व्याज|\b(vyaj|interest)\b/.test(t);
    const down = /कमी|\b(reduce|decrease|kami)\b/.test(t);
    const up = /वाढव|\b(increase|vadhav|add)\b/.test(t);
    const pay = /जमा|\b(jama|jma|deposit|collect|payment|pay|paid)\b/.test(t);
    const open = /उघड|\b(open|opan|ughad|ughd)\b/.test(t);
    if (/reverse|cancel|undo|रद्द|radd/.test(t))
        return "REVERSE_PAYMENT";
    if (/transfer|हस्तांतर/.test(t) && !t.includes("bank transfer"))
        return "TRANSFER_PAYMENT";
    if (/माफ|\b(maf|maaf|waive|waiver)\b/.test(t))
        return "WAIVER";
    if ((down && up) || (principal && interest))
        return "CLARIFY";
    if (down)
        return principal ? "REDUCE_PRINCIPAL" : pay ? "DECREASE_PAYMENT" : "CLARIFY";
    if (up && pay)
        return "INCREASE_PAYMENT";
    if (/settle|setlmnt|सेटलमेंट|खाते बंद/.test(t))
        return "FULL_SETTLEMENT";
    if (/cashbook|कॅशबुक|रोकड|खर्च|expense|kharch/.test(t))
        return "CASHBOOK";
    if (/उधार|\b(udhaa?ri|udari|loan)\b/.test(t))
        return "ADD_UDHARI_OR_LOAN";
    if (principal && up)
        return "ADD_PRINCIPAL";
    if (principal && pay)
        return "PRINCIPAL_RECEIPT";
    if (/टक्के|takke|rate|%/.test(t))
        return "RATE";
    if (/promise|वचन|देणार|will pay/.test(t))
        return "PROMISE";
    if (pay)
        return open ? "OPEN_AND_COLLECT_PAYMENT" : "COLLECT_PAYMENT";
    if (/whats|watsap|व्हॉट्स/.test(t))
        return "WHATSAPP_REMINDER";
    if (/sms|meseg/.test(t))
        return "SMS_REMINDER";
    if (/कॉल|\b(call|col)\b/.test(t))
        return "CALL_BORROWER";
    if (/overdue|जास्त|jast|वसुली यादी|recovery/.test(t))
        return "OVERDUE_LIST";
    if (/backup|bekap|sync|बॅकअप|restore/.test(t))
        return "BACKUP_STATUS";
    if (/audit|duplicate|dupliket|डुप्लिकेट|doctor|तपासणी/.test(t))
        return "AUDIT_CHECK";
    if (/स्थिती|st[hi]+ti|briefing|dashbo?a?rd|statis/.test(t))
        return "DAILY_BRIEFING";
    if (/बाकी|\b(baki|bki|pending|panding|balance|balnce)\b/.test(t))
        return "CHECK_PENDING_MONTHS";
    if (hasMonth)
        return "CHECK_SPECIFIC_MONTH";
    if (/report|अहवाल/.test(t))
        return "REPORT";
    if (open || /account|खाते|हिशोब|summary/.test(t))
        return "OPEN_ACCOUNT";
    return "UNKNOWN";
}
export function routeMarathiCommand(raw, borrowers, ctx = {}, at = new Date()) {
    const t = normalize(raw.slice(0, 481));
    const time = temporal(t, at, ctx.activeYm);
    const intent = classify(t, time.periods > 0);
    const isCollect = intent === "COLLECT_PAYMENT" || intent === "OPEN_AND_COLLECT_PAYMENT";
    const write = isCollect ||
        [
            "ADD_UDHARI_OR_LOAN",
            "REDUCE_PRINCIPAL",
            "FULL_SETTLEMENT",
            "ADD_PRINCIPAL",
            "PRINCIPAL_RECEIPT",
            "WAIVER",
            "DECREASE_PAYMENT",
            "INCREASE_PAYMENT",
            "TRANSFER_PAYMENT",
            "REVERSE_PAYMENT",
            "RATE",
            "PROMISE",
            "CASHBOOK",
        ].includes(intent);
    const candidates = matchBorrowersCrossScript(t, borrowers);
    const candidateBorrowers = candidates.map((c) => c.borrower);
    const context = !write && !candidates.length && /त्याचे|त्याला|\b(him|her|his|tyache)\b/.test(t)
        ? borrowers.find((b) => b.id === ctx.activeBorrowerId && b.name === ctx.activeBorrowerName && !b.isDeleted)
        : undefined;
    const b = candidates.length === 1 ? candidateBorrowers[0] : context;
    const amountPaise = money(time.rest)?.paise;
    const uncertain = /\b(?:parva|instead|except|unless|pretend|maybe|dont|nakos|guess)\b|परवा|कदाचित|ऐवजी|करू नये|\b[6-9]\d{9}\b/.test(t);
    const explicitDate = /\b\d{4}-\d{2}-\d{2}\b/.test(t);
    if (isCollect && explicitDate && !time.periods)
        time.targetYm = time.paymentDate.slice(0, 7);
    const modes = ["Cash", "Bank", "UPI"].filter((_, i) => [/\bcash\b|रोख/, /\bbank\b|बँक/, /\bupi\b|यूपीआय/][i].test(t));
    const requiresUserTap = ["CALL_BORROWER", "SMS_REMINDER", "WHATSAPP_REMINDER"].includes(intent);
    const validationErrors = [];
    const blockedReason = sanitizeAssistantInput(raw).blockedReason;
    if (blockedReason ||
        (write && uncertain) ||
        time.invalid ||
        modes.length > 1 ||
        (write && /[?？]|\bka$|का$|[−–+]|-\s*\d/.test(time.rest)))
        validationErrors.push("तारीख, रक्कम व सूचना तपासा.");
    if ((isCollect ||
        [
            "REDUCE_PRINCIPAL",
            "ADD_PRINCIPAL",
            "PRINCIPAL_RECEIPT",
            "WAIVER",
            "DECREASE_PAYMENT",
            "INCREASE_PAYMENT",
        ].includes(intent)) &&
        !amountPaise)
        validationErrors.push("एकच स्पष्ट रक्कम द्या.");
    if (write && b && (b.isDeleted || b.accountStatus === "closed" || (b.startYm && time.targetYm < b.startYm)))
        validationErrors.push("खाते किंवा महिना तपासा.");
    if (requiresUserTap && !/^[6-9]\d{9}$/.test(b?.mobile ?? ""))
        validationErrors.push("मोबाइल क्रमांक तपासा.");
    const global = [
        "DAILY_BRIEFING",
        "BACKUP_STATUS",
        "OVERDUE_LIST",
        "AUDIT_CHECK",
        "REPORT",
        "CASHBOOK",
    ].includes(intent);
    if (!global && !b)
        validationErrors.push("ग्राहक निवडा.");
    if (intent === "UNKNOWN" || intent === "CLARIFY")
        validationErrors.push("व्याज माफी, पावती दुरुस्ती की मुद्दल? स्पष्ट करा.");
    const ok = !validationErrors.length;
    return {
        ok,
        intent,
        validationErrors,
        blockedReason,
        borrowerId: b?.id ?? null,
        borrowerMobile: b?.mobile,
        usedContextBorrower: !!context,
        requiresUserTap,
        needsDisambiguation: candidates.length > 1,
        candidateBorrowers,
        exact: candidates.length === 1 && candidates[0].exact,
        requiresConfirmation: ok && write,
        write,
        isCollect,
        category: /व्याज|\b(vyaj|interest)\b/.test(t) ? "interest" : undefined,
        amountPaise,
        targetYm: time.targetYm,
        paymentDate: time.paymentDate,
        modeExplicitlySpecified: modes.length === 1,
        paymentMode: modes[0],
        minOverdueMonths: Number(t.match(/\d+/)?.[0] || 1),
    };
}
export function planTaskDag(raw, borrowers, ctx = {}, at = new Date()) {
    const parts = normalize(raw).split(/,\s+(?=\p{L})/u);
    const isBatchVasuli = parts.length > 1;
    const sections = isBatchVasuli ? parts : parts[0].split(/\s+(?:आणि|ani|and)\s+|;\s*/u);
    const tail = parts.at(-1).match(/(?:\s+(?:aaj|आज|cash|रोख|upi|bank))*\s+(?:jama|जमा)$/)?.[0];
    let previous;
    const nodes = sections.slice(0, 10).map((part, i) => {
        const line = isBatchVasuli && i < parts.length - 1 ? part + (tail || "") : part;
        let node = routeMarathiCommand(line, borrowers, ctx, at);
        if (!isBatchVasuli && previous && !node.candidateBorrowers.length && node.isCollect)
            node = routeMarathiCommand(previous.name + " " + line, borrowers, ctx, at);
        previous = node.candidateBorrowers[0];
        return node;
    });
    const canExecute = sanitizeAssistantInput(raw).ok &&
        sections.length <= 10 &&
        nodes.every((n) => n.ok && (!isBatchVasuli || n.isCollect)) &&
        (!isBatchVasuli || new Set(nodes.map((n) => n.borrowerId)).size === nodes.length);
    return {
        nodes: nodes.map((r, i) => ({
            ...r,
            routed: r,
            nodeId: "step_" + (i + 1),
            requiresSeparatePreview: r.write,
            status: "draft",
        })),
        canExecute,
        isBatchVasuli,
        writeNodesCount: nodes.filter((r) => r.write).length,
        isMultiIntent: nodes.length > 1,
    };
}
export async function executeTaskDag(plan, steps) {
    let completedCount = 0, skippedCount = 0, failedNodeId = "";
    for (const node of plan.nodes) {
        if (!plan.canExecute || failedNodeId) {
            skippedCount++;
            node.status = "skipped_on_prior_failure";
            continue;
        }
        try {
            if ((!node.write || (await steps.authorizeWriteNode(node))) && (await steps.executeNode(node)).ok) {
                node.status = "complete";
                completedCount++;
                continue;
            }
        }
        catch {
            /* stop all dependent steps */
        }
        failedNodeId = node.nodeId;
        node.status = "failed";
    }
    return { ok: plan.canExecute && !failedNodeId, completedCount, failedNodeId, skippedCount };
}
export function parseTemporalStrict(raw, at) {
    const t = normalize(raw), when = temporal(t, at);
    const shift = (n) => getIstParts(new Date(at.getTime() + n * 86400000)).isoDate;
    const parva = /परवा|\bparva\b/.test(t);
    const future = /देणार|देईन|will pay/.test(t);
    const past = /केले|केली|paid/.test(t);
    const needsDateClarification = parva && future === past;
    const days = t.match(/(\d{1,3}) दिवसांनी/);
    const offset = days
        ? Number(days[1])
        : /next week|पुढील आठवड्यात/.test(t)
            ? 7
            : /उद्या|udya|tomorrow/.test(t)
                ? 1
                : parva && future
                    ? 2
                    : 0;
    return {
        ...when,
        ok: !when.invalid && !needsDateClarification,
        dateErrors: when.invalid ? ["तारीख तपासा"] : [],
        promiseDate: offset ? shift(offset) : undefined,
        paymentDate: parva && past ? shift(-2) : when.paymentDate,
        needsDateClarification,
        clarificationOptions: needsDateClarification ? [shift(-2), shift(2)] : [],
    };
}
export function extractIsolatedAmounts(raw) {
    const rest = normalize(raw).replace(/\b\d{1,2}\/\d{1,2}\/\d{4}\b|\b\d{4}-\d\d(?:-\d\d)?\b|\b[6-9]\d{9}\b|\d+(?:\.\d+)?\s*(?:%|mahine|महिने|takke|टक्के)/g, " ");
    const amount = money(rest) ?? null;
    const negativeRejected = /[-−]\s*\d/.test(rest);
    const isAmbiguous = !amount && (rest.match(/\d+(?:\.\d+)?/g)?.length || 0) > 1;
    return {
        amount,
        ok: !negativeRejected && !isAmbiguous && (!!amount || !/[0-9]/.test(rest)),
        negativeRejected,
        isAmbiguous,
    };
}
