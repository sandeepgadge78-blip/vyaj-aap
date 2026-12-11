// VYAJ MITRA AI - Pure Offline Typo-Tolerant Marathi, Roman Marathi & English NLP
// Zero external dependencies | BigInt Paise accurate | Fuzzy spelling tolerant | 100% Offline
const DEVANAGARI_DIGITS = {
    "०": "0",
    "१": "1",
    "२": "2",
    "३": "3",
    "४": "4",
    "५": "5",
    "६": "6",
    "७": "7",
    "८": "8",
    "९": "9"
};
export function toAsciiDigits(input) {
    return String(input || "").replace(/[०-९]/g, (ch) => DEVANAGARI_DIGITS[ch] ?? ch);
}
export function normalizeQueryText(input) {
    return toAsciiDigits(input)
        .replace(/[\u200B-\u200D\uFEFF]/g, "")
        .replace(/\s+/g, " ")
        .trim();
}
const CONJUNCT_MAP = [
    ["क्ष", "ksh"],
    ["ज्ञ", "dny"],
    ["त्र", "tr"],
    ["श्र", "shr"]
];
const VOWEL_MAP = {
    "अ": "a",
    "आ": "aa",
    "इ": "i",
    "ई": "ee",
    "उ": "u",
    "ऊ": "oo",
    "ऋ": "ru",
    "ए": "e",
    "ऐ": "ai",
    "ओ": "o",
    "औ": "au",
    "ऑ": "o",
    "ॲ": "a"
};
const MATRA_MAP = {
    "ा": "a",
    "ि": "i",
    "ी": "ee",
    "ु": "u",
    "ू": "oo",
    "ृ": "ru",
    "े": "e",
    "ै": "ai",
    "ो": "o",
    "ौ": "au",
    "ॉ": "o",
    "ॅ": "a"
};
const CONSONANT_MAP = {
    "क": "k",
    "ख": "kh",
    "ग": "g",
    "घ": "gh",
    "ङ": "ng",
    "च": "ch",
    "छ": "chh",
    "ज": "j",
    "झ": "jh",
    "ञ": "ny",
    "ट": "t",
    "ठ": "th",
    "ड": "d",
    "ढ": "dh",
    "ण": "n",
    "त": "t",
    "थ": "th",
    "द": "d",
    "ध": "dh",
    "न": "n",
    "प": "p",
    "फ": "ph",
    "ब": "b",
    "भ": "bh",
    "म": "m",
    "य": "y",
    "र": "r",
    "ल": "l",
    "ळ": "l",
    "व": "v",
    "श": "sh",
    "ष": "sh",
    "स": "s",
    "ह": "h"
};
export function transliterateDevanagariToRoman(input) {
    let text = toAsciiDigits(input);
    for (const [src, dst] of CONJUNCT_MAP) {
        text = text.split(src).join(dst);
    }
    let out = "";
    for (let i = 0; i < text.length; i += 1) {
        const ch = text[i];
        if (VOWEL_MAP[ch]) {
            out += VOWEL_MAP[ch];
            continue;
        }
        if (CONSONANT_MAP[ch]) {
            out += CONSONANT_MAP[ch];
            const next = text[i + 1];
            if (next === "्") {
                i += 1;
            }
            else if (next && MATRA_MAP[next]) {
                out += MATRA_MAP[next];
                i += 1;
            }
            else if (next && next !== " " && !/[,.;:!?-]/.test(next)) {
                out += "a";
            }
            continue;
        }
        if (ch === "ं" || ch === "ँ") {
            out += "n";
            continue;
        }
        if (ch === "ः") {
            out += "h";
            continue;
        }
        if (ch === "़" || ch === "्") {
            continue;
        }
        out += ch;
    }
    return out.toLowerCase();
}
export function phoneticKey(input) {
    const roman = transliterateDevanagariToRoman(input)
        .toLowerCase()
        .replace(/[^a-z0-9\s]/g, " ")
        .replace(/\s+/g, " ")
        .trim();
    if (!roman)
        return "";
    return roman
        .split(" ")
        .map((tok) => {
        let s = tok;
        s = s.replace(/wh/g, "v");
        s = s.replace(/ph/g, "f");
        s = s.replace(/w/g, "v");
        s = s.replace(/z/g, "j");
        s = s.replace(/q/g, "k");
        s = s.replace(/c(?=[eiy])/g, "s");
        s = s.replace(/c/g, "k");
        s = s.replace(/sh/g, "s");
        s = s.replace(/bh/g, "b");
        s = s.replace(/dh/g, "d");
        s = s.replace(/gh/g, "g");
        s = s.replace(/kh/g, "k");
        s = s.replace(/th/g, "t");
        s = s.replace(/aa|ee|oo|ai|au/g, "a");
        s = s.replace(/(.)\1+/g, "$1");
        if (s.length > 2) {
            s = s[0] + s.slice(1).replace(/[aeiou]/g, "");
        }
        return s;
    })
        .filter(Boolean)
        .join(" ");
}
export function levenshteinDistance(a, b) {
    const m = a.length;
    const n = b.length;
    if (m === 0)
        return n;
    if (n === 0)
        return m;
    const prev = new Array(n + 1);
    const curr = new Array(n + 1);
    for (let j = 0; j <= n; j += 1)
        prev[j] = j;
    for (let i = 1; i <= m; i += 1) {
        curr[0] = i;
        for (let j = 1; j <= n; j += 1) {
            const cost = a[i - 1] === b[j - 1] ? 0 : 1;
            curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
        }
        for (let j = 0; j <= n; j += 1)
            prev[j] = curr[j];
    }
    return prev[n];
}
export function getRomanTokens(rawInput) {
    const roman = transliterateDevanagariToRoman(normalizeQueryText(rawInput))
        .replace(/[^a-z0-9\s]/g, " ")
        .replace(/\s+/g, " ")
        .trim();
    return roman ? roman.split(" ").filter(Boolean) : [];
}
export function isFuzzyTokenMatch(rawToken, target) {
    const a = rawToken.toLowerCase().trim();
    const b = target.toLowerCase().trim();
    if (!a || !b)
        return false;
    if (a === b)
        return true;
    if (b.length <= 3 || a.length < 3)
        return false;
    const dist = levenshteinDistance(a, b);
    if (b.length <= 5) {
        return dist <= 1 && (a[0] === b[0] || phoneticKey(a)[0] === phoneticKey(b)[0]);
    }
    const pkA = phoneticKey(a);
    const pkB = phoneticKey(b);
    if (b.length <= 7) {
        if (pkA && pkB && pkA === pkB && pkA.length >= 3 && dist <= 3)
            return true;
        return dist <= 2 && (a[0] === b[0] || (pkA[0] !== undefined && pkA[0] === pkB[0]));
    }
    if (pkA && pkB && pkA === pkB && dist <= 3)
        return true;
    return dist <= 2 && (a[0] === b[0] || (pkA[0] !== undefined && pkA[0] === pkB[0]));
}
export function hasAnyFuzzyKeyword(tokens, keywords) {
    for (const tok of tokens) {
        if (/^\d+$/.test(tok))
            continue;
        for (const kw of keywords) {
            if (isFuzzyTokenMatch(tok, kw))
                return true;
        }
    }
    return false;
}
const MARATHI_PHRASE_AMOUNTS = [
    [/(?:दीड|dedh|did|deed)\s*(?:लाख|lakh|lkh)/i, 150000],
    [/(?:सव्वा|savva|sava|sawa)\s*(?:लाख|lakh|lkh)/i, 125000],
    [/(?:अडीच|adich|adaich|adhich)\s*(?:लाख|lakh|lkh)/i, 250000],
    [/(?:अर्धा|ardha|aadha|adha)\s*(?:लाख|lakh|lkh)/i, 50000],
    [/(?:एक|ek)\s*(?:लाख|lakh|lkh)/i, 100000],
    [/(?:दोन|don)\s*(?:लाख|lakh|lkh)/i, 200000],
    [/(?:पाच|pach|paach)\s*(?:लाख|lakh|lkh)/i, 500000],
    [/(?:दीड|dedh|did|deed)\s*(?:हजार|hajar|hazaar|hjar|hzr)/i, 1500],
    [/(?:सव्वा|savva|sava|sawa)\s*(?:हजार|hajar|hazaar|hjar|hzr)/i, 1250],
    [/(?:अडीच|adich|adaich|adhich)\s*(?:हजार|hajar|hazaar|hjar|hzr)/i, 2500],
    [/(?:पावणे\s*दोन|pavne\s*don)\s*(?:हजार|hajar|hazaar|hjar|hzr)/i, 1750],
    [/(?:साडे\s*तीन|sade\s*teen)\s*(?:हजार|hajar|hazaar|hjar|hzr)/i, 3500],
    [/(?:अर्धा|ardha)\s*(?:हजार|hajar|hazaar|hjar|hzr)/i, 500],
    [/(?:पाचशे|पाच\s*शे|pachshe|paachshe|pachsh|pach\s*she)/i, 500],
    [/(?:दोनशे|दोन\s*शे|donshe|donsh)/i, 200],
    [/(?:तीनशे|तीन\s*शे|teenshe|tinsh)/i, 300],
    [/(?:चारशे|चार\s*शे|charshe|charsh)/i, 400],
    [/(?:सहाशे|सहा\s*शे|sahashe)/i, 600],
    [/(?:सातशे|सात\s*शे|satshe)/i, 700],
    [/(?:आठशे|आठ\s*शे|athshe)/i, 800],
    [/(?:नऊशे|नऊ\s*शे|naushe)/i, 900],
    [/(?:शंभर|एकशे|shambhar|shmbhar|ekshe)/i, 100]
];
const WORD_NUMBERS = {
    "एक": 1,
    "दोन": 2,
    "तीन": 3,
    "चार": 4,
    "पाच": 5,
    "सहा": 6,
    "सात": 7,
    "आठ": 8,
    "नऊ": 9,
    "दहा": 10,
    "अकरा": 11,
    "बारा": 12,
    "पंधरा": 15,
    "वीस": 20,
    "पंचवीस": 25,
    "तीस": 30,
    "चाळीस": 40,
    "पन्नास": 50,
    "साठ": 60,
    "सत्तर": 70,
    "ऐंशी": 80,
    "नव्वद": 90,
    "ek": 1,
    "one": 1,
    "don": 2,
    "two": 2,
    "teen": 3,
    "tin": 3,
    "three": 3,
    "char": 4,
    "four": 4,
    "pach": 5,
    "paach": 5,
    "five": 5,
    "saha": 6,
    "six": 6,
    "sat": 7,
    "saat": 7,
    "seven": 7,
    "ath": 8,
    "aath": 8,
    "eight": 8,
    "nau": 9,
    "nine": 9,
    "daha": 10,
    "ten": 10,
    "pandhra": 15,
    "vis": 20,
    "vees": 20,
    "panchvis": 25,
    "tis": 30,
    "tees": 30,
    "chalis": 40,
    "pannas": 50
};
function makeAmount(rupees, matchedText) {
    if (!Number.isFinite(rupees) || rupees <= 0)
        return null;
    const roundedPaise = BigInt(Math.round(rupees * 100));
    if (roundedPaise <= 0n)
        return null;
    return {
        rupees: Number(roundedPaise) / 100,
        paise: roundedPaise,
        matchedText
    };
}
export function parseMarathiAmount(rawInput) {
    const text = normalizeQueryText(rawInput);
    if (!text)
        return null;
    for (const [pattern, val] of MARATHI_PHRASE_AMOUNTS) {
        const m = text.match(pattern);
        if (m)
            return makeAmount(val, m[0]);
    }
    // Word multiplier: e.g. "वीस हजार", "pach hjar", "five thousand", "दहा लाख"
    const wordMultMatch = text.match(/([a-z\u0900-\u097F]+)\s*(हजार|hajar|hazaar|hjar|hzr|thousand|लाख|lakh|lkh|शे|she|hundred)/i);
    if (wordMultMatch) {
        const wKey = wordMultMatch[1].toLowerCase();
        const unitRaw = wordMultMatch[2].toLowerCase();
        const base = WORD_NUMBERS[wKey];
        if (base) {
            const mult = unitRaw === "लाख" || unitRaw === "lakh" || unitRaw === "lkh"
                ? 100000
                : unitRaw === "शे" || unitRaw === "she" || unitRaw === "hundred"
                    ? 100
                    : 1000;
            return makeAmount(base * mult, wordMultMatch[0]);
        }
    }
    // Numeric with unit suffix: "20 हजार", "5 hjar", "1.5 लाख", "5k"
    const numUnitMatch = text.match(/(?:₹|rs\.?|रुपये|rupye|rupees?)?\s*(\d+(?:,\d+)*(?:\.\d+)?)\s*(k|हजार|hajar|hazaar|hjar|hzr|thousand|लाख|lakh|lkh)\b/i);
    if (numUnitMatch) {
        const num = Number(numUnitMatch[1].replace(/,/g, ""));
        const unit = numUnitMatch[2].toLowerCase();
        const mult = unit === "लाख" || unit === "lakh" || unit === "lkh" ? 100000 : 1000;
        return makeAmount(num * mult, numUnitMatch[0].trim());
    }
    // Strip 4-digit calendar years (1990-2099), month counts ("3 महिने", "3 mhne"), and 10-digit mobiles
    const stripped = text
        .replace(/\b(?:19\d{2}|20\d{2})\b/g, (yr, offset, full) => {
        const before = full.slice(Math.max(0, offset - 6), offset);
        if (/(?:₹|rs\.?|रु\.?)\s*$/i.test(before))
            return yr;
        return " ";
    })
        .replace(/\b\d+\s*(?:महिने|महिन्यांपेक्षा|महिन्यांचे|mahine|mahne|mhine|mnhine|mhne|mnths?|months?|monts?)\b/gi, " ")
        .replace(/\b\d{10}\b/g, " ");
    const currencyMatch = stripped.match(/(?:₹|rs\.?|रु\.?)\s*(\d+(?:,\d+)*(?:\.\d+)?)/i);
    if (currencyMatch) {
        const num = Number(currencyMatch[1].replace(/,/g, ""));
        return makeAmount(num, currencyMatch[0].trim());
    }
    const suffixCurrencyMatch = stripped.match(/\b(\d+(?:,\d+)*(?:\.\d+)?)\s*(?:rs\.?|रुपये|rupye|rupees?|rup)\b/i);
    if (suffixCurrencyMatch) {
        const num = Number(suffixCurrencyMatch[1].replace(/,/g, ""));
        return makeAmount(num, suffixCurrencyMatch[0].trim());
    }
    const plainNumMatch = stripped.match(/\b(\d+(?:,\d+)*(?:\.\d+)?)\b/);
    if (plainNumMatch) {
        const num = Number(plainNumMatch[1].replace(/,/g, ""));
        return makeAmount(num, plainNumMatch[0]);
    }
    return null;
}
const MONTH_PATTERNS = [
    [1, /(?:जानेवारी|january|\bjan\b|janewari|januari|janwari)/i],
    [2, /(?:फेब्रुवारी|february|\bfeb\b|februwari|februari)/i],
    [3, /(?:मार्च|march|\bmar\b|mrch)/i],
    [4, /(?:एप्रिल|april|\bapr\b|epril|aprl)/i],
    [5, /(?:मे(?:\s|$|च|चे|चा|ची)|\bmay\b)/i],
    [6, /(?:जून|june|\bjun\b)/i],
    [7, /(?:जुलै|july|\bjul\b|julai)/i],
    [8, /(?:ऑगस्ट|अगस्ट|august|\baug\b|ogast|agast|agust)/i],
    [9, /(?:सप्टेंबर|september|\bsept?\b|saptember|septembar|septmber)/i],
    [10, /(?:ऑक्टोबर|अक्टोबर|october|\boct\b|oktober|oktobar|octobar)/i],
    [11, /(?:नोव्हेंबर|नोव्हेम्बर|november|\bnov\b|novhember|novembar|novmber|novmbr)/i],
    [12, /(?:डिसेंबर|december|\bdec\b|disember|disembar|desember|decembar|decmber)/i]
];
const FUZZY_MONTH_NAMES = [
    [1, ["january", "janewari", "januari"]],
    [2, ["february", "februwari", "februari"]],
    [3, ["march"]],
    [4, ["april", "epril"]],
    [8, ["august", "ogast"]],
    [9, ["september", "saptember"]],
    [10, ["october", "oktober"]],
    [11, ["november", "novhember"]],
    [12, ["december", "disember"]]
];
function detectFuzzyMonth(text) {
    for (const [mNum, regex] of MONTH_PATTERNS) {
        if (regex.test(text))
            return mNum;
    }
    const tokens = getRomanTokens(text);
    for (const tok of tokens) {
        if (tok.length < 4)
            continue;
        for (const [mNum, names] of FUZZY_MONTH_NAMES) {
            if (names.some((n) => isFuzzyTokenMatch(tok, n))) {
                return mNum;
            }
        }
    }
    return null;
}
function pad2(n) {
    return n < 10 ? `0${n}` : String(n);
}
function formatIsoDate(d) {
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}
function shiftMonths(year, month1Based, delta) {
    const total = year * 12 + (month1Based - 1) + delta;
    const nextYear = Math.floor(total / 12);
    const nextMonth = ((total % 12) + 12) % 12 + 1;
    return { year: nextYear, month: nextMonth };
}
export function parseMarathiMonthAndDate(rawInput, refDate = new Date()) {
    const text = normalizeQueryText(rawInput);
    const payDate = new Date(refDate.getFullYear(), refDate.getMonth(), refDate.getDate());
    let relativeLabel = null;
    if (/(?:परवा|parva|parwa)/i.test(text)) {
        payDate.setDate(payDate.getDate() - 2);
        relativeLabel = "परवा";
    }
    else if (/(?:काल|\bkal\b|yesterday|ystrday|yestarday)/i.test(text)) {
        payDate.setDate(payDate.getDate() - 1);
        relativeLabel = "काल";
    }
    else if (/(?:आज|\baaj\b|\btoday\b|\btday\b)/i.test(text)) {
        relativeLabel = "आज";
    }
    const paymentDate = formatIsoDate(payDate);
    // Explicit YYYY-MM
    const ymDirect = text.match(/\b(20\d{2})-(0[1-9]|1[0-2])\b/);
    if (ymDirect) {
        const yr = Number(ymDirect[1]);
        return {
            targetYm: `${ymDirect[1]}-${ymDirect[2]}`,
            targetYear: yr,
            paymentDate,
            relativeLabel
        };
    }
    let explicitYear = null;
    const yearMatch = text.match(/\b(20\d{2})\b/);
    if (yearMatch) {
        explicitYear = Number(yearMatch[1]);
    }
    else if (/(?:गेल्या\s*वर्षी|मागच्या\s*वर्षी|last\s*year|prev(?:ious)?\s*year|magchya\s*varsh|gelya\s*varsh)/i.test(text)) {
        explicitYear = refDate.getFullYear() - 1;
    }
    const detectedMonth = detectFuzzyMonth(text);
    if (detectedMonth !== null) {
        let yr = explicitYear ?? refDate.getFullYear();
        if (explicitYear === null && detectedMonth > refDate.getMonth() + 1) {
            yr -= 1;
        }
        return {
            targetYm: `${yr}-${pad2(detectedMonth)}`,
            targetYear: yr,
            paymentDate,
            relativeLabel
        };
    }
    if (/(?:मागचा\s*महिना|मागच्या\s*महिन्या|गेला\s*महिना|गेल्या\s*महिन्या|magch[ya]*\s*m[ah]*h*in|last\s*m[on]*th|prev(?:ious)?\s*m[on]*th)/i.test(text)) {
        const prev = shiftMonths(refDate.getFullYear(), refDate.getMonth() + 1, -1);
        return {
            targetYm: `${prev.year}-${pad2(prev.month)}`,
            targetYear: prev.year,
            paymentDate,
            relativeLabel: relativeLabel ?? "मागचा महिना"
        };
    }
    if (/(?:हा\s*महिना|या\s*महिन्या|चालू\s*महिना|hya\s*m(?:onths?|o?th[ae]?|[ah]*h*in[ae]?|nths?)|ya\s*m(?:onths?|o?th[ae]?|[ah]*h*in[ae]?|nths?)|chalu\s*m[ah]*h*in|this\s*m[on]*th|current\s*m[on]*th)/i.test(text)) {
        const yr = refDate.getFullYear();
        return {
            targetYm: `${yr}-${pad2(refDate.getMonth() + 1)}`,
            targetYear: yr,
            paymentDate,
            relativeLabel: relativeLabel ?? "चालू महिना"
        };
    }
    return {
        targetYm: null,
        targetYear: explicitYear,
        paymentDate,
        relativeLabel
    };
}
const STOP_WORDS = new Set([
    "खाते", "अकाउंट", "अकाऊंट", "उघड", "उघडा", "उघडून", "दाखव", "दाखवा", "सांग", "सांगा",
    "आणि", "मग", "त्यात", "त्यातले", "त्याचे", "त्याचा", "त्याची", "त्याला", "तिचे", "तिला",
    "महिना", "महिने", "महिन्याचे", "महिन्याचा", "महिन्याची", "मागील", "किती", "बाकी", "आहे", "आहेत",
    "कोणत्या", "वर्षातले", "वर्षाचे", "पैसे", "रुपये", "जमा", "कर", "करा", "दे", "द्या",
    "उधारी", "कर्ज", "व्याज", "थकबाकी", "कॉल", "फोन", "लाव", "लावा", "व्हॉट्सअॅप", "रिमाइंडर",
    "पाठव", "पाठवा", "पावती", "बंद", "आज", "काल", "परवा", "आले", "ते", "तपशील", "चेक",
    "account", "acount", "akount", "khate", "khat", "open", "opan", "ughad", "kar", "kara", "kr",
    "krun", "ani", "and", "madhe", "mdi", "mde", "mdhe", "month", "months", "mnth", "mnths", "mhne",
    "mnhine", "mahine", "mahina", "che", "cha", "chi", "chya", "ch", "ya", "hya", "moth", "motha", "ajun", "aajun", "urlele", "sarv", "sarva", "mag", "magche", "vayaj", "customer", "cotsome", "costomer", "grahak", "la", "ne", "jama", "jma", "paise",
    "pise", "rupye", "rupees", "rs", "baki", "bki", "kiti", "kt", "sanga", "sang", "sng", "dakhav",
    "dkhav", "dakhva", "show", "tell", "give", "call", "cal", "col", "phone", "fone", "lav", "ring",
    "whatsapp", "watsap", "whatsap", "wa", "sms", "msg", "message", "meseg", "reminder", "rimaindr",
    "pathav", "pathv", "send", "udhari", "udari", "loan", "vyaj", "byaj", "interest", "intrest",
    "details", "detels", "check", "chek", "band", "bnd", "close", "settlement", "setlment", "setlmnt",
    "today", "tday", "aaj", "aajchi", "aajcha", "kal", "magil", "kontya", "konty", "year", "years",
    "vrsh", "varsh", "vrshatle", "mdle", "pending", "panding", "overdue", "balance", "balnce",
    "amount", "amnt", "payment", "pyment", "collect", "add", "status", "stiti", "sthiti", "statis",
    "dashboard", "dashbord", "briefing", "summary", "vasuli", "vasli", "hishob", "hisob", "list",
    "yadi", "konache", "konach", "jast", "more", "than", "duplicate", "dupliket", "audit", "backup",
    "bekap", "sync", "synk", "offline", "promise", "prmise", "vachan", "vchan", "note", "history",
    "ahe", "aahe", "aahet", "ahet", "ho", "na", "plz", "pls", "please", "bro", "sir", "mala", "maza",
    "mazha", "how", "many", "much", "which", "who", "whose", "all", "for", "from", "of", "the",
    "to", "in", "is", "are", "was", "has", "have", "him", "her", "his", "their", "them", "this",
    "that", "tya", "tyach", "tyache", "tyacha", "tyachi", "tyala", "tyla", "fhktha", "phakt",
    "चे", "चा", "ची", "च्या", "ला", "ने", "मध्ये", "मधे", "वर", "कडून", "कडे", "पासून", "पर्यंत",
    "मला", "माझे", "कृपया", "जरा", "लगेच", "थेट", "पूर्ण", "एकूण", "अजून", "असतील", "होते", "झाले",
    "केले", "करायचे", "करून", "घे", "घ्या", "बघ", "बघा", "पहा", "सांगितले", "येईल", "मिळून", "यात",
    "याचा", "याची", "याचे", "याला", "आपण", "आपल्या", "हवे", "असेल", "मग", "तर", "पण"
]);
const FUZZY_COMMAND_NOISE = [
    "account", "open", "jama", "baki", "mahine", "months", "pending", "overdue", "balance",
    "payment", "collect", "interest", "details", "status", "sthiti", "vasuli", "hishob",
    "whatsapp", "reminder", "message", "pathav", "dakhav", "sanga", "udhari", "settlement",
    "duplicate", "backup", "promise", "vachan", "dashboard", "summary", "konache", "varshatle"
];
function stripMarathiSuffix(token) {
    const clean = token.trim();
    if (clean.length <= 2)
        return clean;
    const devStripped = clean.replace(/(?:कडून|कडे|च्या|चे|चा|ची|ला|ने|त)$/u, "");
    if (devStripped.length >= 2 && devStripped !== clean) {
        return devStripped;
    }
    const romStripped = clean.replace(/(?:kadun|kade|chya|che|cha|chi|la)$/i, "");
    if (romStripped.length >= 3 && romStripped !== clean) {
        return romStripped;
    }
    return clean;
}
export function extractCandidateNameTokens(rawInput) {
    const normalized = normalizeQueryText(rawInput)
        .replace(/[^\w\s\u0900-\u097F]/g, " ")
        .replace(/\b\d+\b/g, " ");
    const rawTokens = normalized.split(/\s+/).filter(Boolean);
    const out = [];
    for (const tok of rawTokens) {
        const low = tok.toLowerCase();
        if (STOP_WORDS.has(low))
            continue;
        const stripped = stripMarathiSuffix(tok);
        const lowStripped = stripped.toLowerCase();
        if (!lowStripped || STOP_WORDS.has(lowStripped))
            continue;
        if (MONTH_PATTERNS.some(([, rx]) => rx.test(lowStripped)))
            continue;
        if (FUZZY_MONTH_NAMES.some(([, names]) => names.some((n) => isFuzzyTokenMatch(lowStripped, n))))
            continue;
        if (WORD_NUMBERS[lowStripped])
            continue;
        if (/(?:हजार|लाख|शे|hajar|hjar|lakh|lkh|she|पाचशे|दीड|सव्वा|अडीच|thousand|hundred)/i.test(lowStripped))
            continue;
        if (FUZZY_COMMAND_NOISE.some((kw) => isFuzzyTokenMatch(lowStripped, kw)))
            continue;
        out.push(stripped);
    }
    return out;
}
export function matchBorrowersCrossScript(rawQuery, borrowers) {
    const activeBorrowers = borrowers.filter((b) => !b.isDeleted && (b.name || b.mobile));
    if (!activeBorrowers.length)
        return [];
    const cleanDigits = toAsciiDigits(rawQuery).replace(/\D/g, "");
    const queryTokens = extractCandidateNameTokens(rawQuery);
    const queryRoman = transliterateDevanagariToRoman(queryTokens.join(" ")).trim();
    const queryPhonetic = phoneticKey(queryTokens.join(" "));
    const queryPhoneticTokens = queryPhonetic.split(" ").filter(Boolean);
    if (!queryRoman && cleanDigits.length < 4)
        return [];
    const results = [];
    for (const b of activeBorrowers) {
        const bName = String(b.name || "").trim();
        const bMobile = String(b.mobile || "").replace(/\D/g, "");
        const bRoman = transliterateDevanagariToRoman(bName).replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ").trim();
        const bPhonetic = phoneticKey(bName);
        const bPhoneticTokens = bPhonetic.split(" ").filter(Boolean);
        let bestScore = 0;
        let matchType = "fuzzy";
        if (cleanDigits.length >= 6 && bMobile && bMobile.includes(cleanDigits)) {
            bestScore = 100;
            matchType = "exact";
        }
        else if (queryRoman && bRoman === queryRoman) {
            bestScore = 100;
            matchType = "exact";
        }
        else if (queryPhonetic && bPhonetic === queryPhonetic) {
            bestScore = 96;
            matchType = "phonetic";
        }
        else if (queryRoman && bRoman.startsWith(queryRoman)) {
            bestScore = 90;
            matchType = "prefix";
        }
        else if (queryPhoneticTokens.length > 0 && bPhoneticTokens.length > 0) {
            let matchedBorrowerTokens = 0;
            let fuzzySum = 0;
            for (const bt of bPhoneticTokens) {
                let tokenBest = 0;
                for (const qt of queryPhoneticTokens) {
                    if (qt.length < 2 || bt.length < 2)
                        continue;
                    if (bt === qt) {
                        tokenBest = Math.max(tokenBest, 94);
                    }
                    else if (bt.startsWith(qt) || qt.startsWith(bt)) {
                        if (Math.min(bt.length, qt.length) >= 3) {
                            tokenBest = Math.max(tokenBest, 84);
                        }
                    }
                    else {
                        const dist = levenshteinDistance(qt, bt);
                        const maxLen = Math.max(qt.length, bt.length);
                        if (maxLen >= 3 && dist <= 1) {
                            tokenBest = Math.max(tokenBest, 78);
                        }
                        else if (maxLen >= 5 && dist <= 2) {
                            tokenBest = Math.max(tokenBest, 68);
                        }
                    }
                }
                if (tokenBest > 0) {
                    matchedBorrowerTokens += 1;
                    fuzzySum += tokenBest;
                }
            }
            if (matchedBorrowerTokens > 0) {
                const coverage = matchedBorrowerTokens / bPhoneticTokens.length;
                const avgMatched = fuzzySum / matchedBorrowerTokens;
                if (coverage === 1) {
                    bestScore = Math.min(98, Math.round(avgMatched + 4));
                }
                else {
                    bestScore = Math.round(avgMatched * (0.55 + 0.35 * coverage));
                }
                matchType = bestScore >= 85 ? "phonetic" : "fuzzy";
            }
        }
        if (bestScore >= 65) {
            results.push({ borrower: b, score: bestScore, matchType });
        }
    }
    return results.sort((a, b) => b.score - a.score);
}
export function extractMinOverdueMonths(rawInput) {
    const text = normalizeQueryText(rawInput);
    const numMatch = text.match(/\b(\d+)\s*(?:महिने|महिन्यांपेक्षा|महिन्यांचे|mahine|mahne|mhine|mnhine|mhne|mnths?|months?|monts?)/i);
    if (numMatch) {
        const v = Number(numMatch[1]);
        return Number.isFinite(v) && v > 0 ? v : null;
    }
    const wordMatch = text.match(/([a-z\u0900-\u097F]+)\s*(?:महिने|महिन्यांपेक्षा|महिन्यांचे|mahine|mahne|mhine|mnhine|mhne|mnths?|months?|monts?)/i);
    if (wordMatch) {
        const val = WORD_NUMBERS[wordMatch[1].toLowerCase()];
        if (val)
            return val;
    }
    return null;
}
