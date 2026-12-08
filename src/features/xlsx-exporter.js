// Vyaj Hishob Vahi - Zero-Dependency Multi-Sheet .xlsx Workbook Exporter (src-ts/features/xlsx-exporter.ts)
// Layer: features (pure OOXML + Store PKZIP builder, 100% offline, formula-injection safe)
import { getState, getUnifiedMonthReport } from "../core/store.js";
import { fmtYmMr, paiseToRupees } from "../core/ledger-v16.js";
import { cleanMobile, showToast } from "../ui/dom-utils.js";
function sanitizeCell(val) {
    if (typeof val === "number" && Number.isFinite(val))
        return { type: "n", value: val };
    let s = String(val ?? "");
    if (/^[\t\r ]*[=+\-@]/.test(s))
        s = "'" + s;
    return { type: "s", value: s };
}
function xmlEsc(str) {
    return String(str ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&apos;");
}
function colRef(idx) {
    let n = idx + 1;
    let out = "";
    while (n > 0) {
        const rem = (n - 1) % 26;
        out = String.fromCharCode(65 + rem) + out;
        n = Math.floor((n - 1) / 26);
    }
    return out;
}
function buildSheetXml(rows) {
    const rowXml = rows.map((row, rIdx) => {
        const rNum = rIdx + 1;
        const cells = row.map((raw, cIdx) => {
            const ref = `${colRef(cIdx)}${rNum}`;
            const cell = sanitizeCell(raw);
            if (cell.type === "n") {
                return `<c r="${ref}"><v>${cell.value}</v></c>`;
            }
            return `<c r="${ref}" t="inlineStr"><is><t>${xmlEsc(cell.value)}</t></is></c>`;
        }).join("");
        return `<row r="${rNum}">${cells}</row>`;
    }).join("");
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
        + `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">`
        + `<sheetData>${rowXml}</sheetData>`
        + `</worksheet>`;
}
const CRC_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let i = 0; i < 256; i += 1) {
        let c = i;
        for (let k = 0; k < 8; k += 1) {
            c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
        }
        t[i] = c >>> 0;
    }
    return t;
})();
function crc32(bytes) {
    let c = 0xffffffff;
    for (let i = 0; i < bytes.length; i += 1) {
        c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    }
    return (c ^ 0xffffffff) >>> 0;
}
function buildZipBytes(entries) {
    const enc = new TextEncoder();
    const localParts = [];
    const centralParts = [];
    let offset = 0;
    for (const { name, content } of entries) {
        const nameBytes = enc.encode(name);
        const dataBytes = typeof content === "string" ? enc.encode(content) : content;
        const crc = crc32(dataBytes);
        const size = dataBytes.length;
        const local = new Uint8Array(30 + nameBytes.length);
        const lv = new DataView(local.buffer);
        lv.setUint32(0, 0x04034b50, true);
        lv.setUint16(4, 20, true);
        lv.setUint16(6, 0, true);
        lv.setUint16(8, 0, true);
        lv.setUint16(10, 0, true);
        lv.setUint16(12, 0, true);
        lv.setUint32(14, crc, true);
        lv.setUint32(18, size, true);
        lv.setUint32(22, size, true);
        lv.setUint16(26, nameBytes.length, true);
        lv.setUint16(28, 0, true);
        local.set(nameBytes, 30);
        const central = new Uint8Array(46 + nameBytes.length);
        const cv = new DataView(central.buffer);
        cv.setUint32(0, 0x02014b50, true);
        cv.setUint16(4, 20, true);
        cv.setUint16(6, 20, true);
        cv.setUint16(8, 0, true);
        cv.setUint16(10, 0, true);
        cv.setUint16(12, 0, true);
        cv.setUint16(14, 0, true);
        cv.setUint32(16, crc, true);
        cv.setUint32(20, size, true);
        cv.setUint32(24, size, true);
        cv.setUint16(28, nameBytes.length, true);
        cv.setUint16(30, 0, true);
        cv.setUint16(32, 0, true);
        cv.setUint16(34, 0, true);
        cv.setUint16(36, 0, true);
        cv.setUint32(38, 0, true);
        cv.setUint32(42, offset, true);
        central.set(nameBytes, 46);
        localParts.push(local, dataBytes);
        centralParts.push(central);
        offset += local.length + dataBytes.length;
    }
    const centralSize = centralParts.reduce((s, a) => s + a.length, 0);
    const eocd = new Uint8Array(22);
    const ev = new DataView(eocd.buffer);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(4, 0, true);
    ev.setUint16(6, 0, true);
    ev.setUint16(8, entries.length, true);
    ev.setUint16(10, entries.length, true);
    ev.setUint32(12, centralSize, true);
    ev.setUint32(16, offset, true);
    ev.setUint16(20, 0, true);
    const totalLen = offset + centralSize + eocd.length;
    const out = new Uint8Array(totalLen);
    let pos = 0;
    for (const part of [...localParts, ...centralParts, eocd]) {
        out.set(part, pos);
        pos += part.length;
    }
    return out;
}
export function buildMultiSheetXlsxBytes(sheets) {
    const safeSheets = sheets.map((s, idx) => ({
        name: String(s.name || `Sheet${idx + 1}`).replace(/[\\/*?:[\]]/g, "_").slice(0, 31),
        rows: Array.isArray(s.rows) ? s.rows : []
    }));
    const entries = [
        {
            name: "[Content_Types].xml",
            content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
                + `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">`
                + `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>`
                + `<Default Extension="xml" ContentType="application/xml"/>`
                + `<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>`
                + safeSheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join("")
                + `</Types>`
        },
        {
            name: "_rels/.rels",
            content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
                + `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`
                + `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>`
                + `</Relationships>`
        },
        {
            name: "xl/workbook.xml",
            content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
                + `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">`
                + `<sheets>`
                + safeSheets.map((s, i) => `<sheet name="${xmlEsc(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("")
                + `</sheets></workbook>`
        },
        {
            name: "xl/_rels/workbook.xml.rels",
            content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
                + `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`
                + safeSheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join("")
                + `</Relationships>`
        }
    ];
    safeSheets.forEach((s, i) => {
        entries.push({
            name: `xl/worksheets/sheet${i + 1}.xml`,
            content: buildSheetXml(s.rows)
        });
    });
    return buildZipBytes(entries);
}
export function exportEnterpriseWorkbookXlsx(forceYm) {
    const st = getState();
    const report = getUnifiedMonthReport(forceYm);
    const ym = report.ym;
    const vyajRows = [
        ["क्र.", "ग्राहक नाव", "मोबाईल", "मुद्दल (₹)", "दर (%)", "मासिक व्याज (₹)", "जमा (₹)", "मागील बाकी (₹)", "एकूण बाकी (₹)", "वॉलेट (₹)", "स्थिती"]
    ];
    (report.rows || []).forEach(({ b, ledger }, idx) => {
        vyajRows.push([
            idx + 1,
            b.name || "",
            cleanMobile(b.mobile),
            ledger.principal,
            Number(b.rate || 0),
            ledger.monthlyInterest,
            ledger.collectedInMonth,
            ledger.pastDue,
            ledger.totalPayable,
            ledger.walletBalance,
            ledger.statusLabel || ""
        ]);
    });
    const udhaariRows = [
        ["क्र.", "व्यक्ती नाव", "मोबाईल", "दिलेली तारीख", "वायदा", "एकूण उधारी (₹)", "परत जमा (₹)", "येणे बाकी (₹)", "स्थिती"]
    ];
    (report.udhaari?.rows || []).forEach((u, idx) => {
        udhaariRows.push([
            idx + 1,
            u.name || "",
            cleanMobile(u.mobile),
            u.givenDate || "",
            u.promiseDate || "",
            paiseToRupees(u.amtP),
            paiseToRupees(u.paidP),
            paiseToRupees(u.remP),
            u.isConverted ? "वर्ग" : (u.isFull ? "जमा" : "बाकी")
        ]);
    });
    const cashbookRows = [
        ["क्र.", "तारीख", "प्रकार", "माध्यम", "रक्कम (₹)", "तपशील"]
    ];
    (st.cashbook || [])
        .filter((e) => e && (e.ym === ym || String(e.date || "").slice(0, 7) === ym))
        .forEach((e, idx) => {
        cashbookRows.push([
            idx + 1,
            e.date || "",
            e.type === "out" ? "खर्च (Out)" : "जमा (In)",
            e.mode || "Cash",
            Number(e.amount || 0),
            e.note || ""
        ]);
    });
    const summaryRows = [
        ["घटक", "तपशील / रक्कम"],
        ["महिना", fmtYmMr(ym)],
        ["सक्रिय खाती", report.summary.activeCount],
        ["एकूण मुद्दल (₹)", report.summary.totalPrincipal],
        ["मासिक अपेक्षित व्याज (₹)", report.summary.expectedInterest],
        ["या महिन्यात जमा व्याज (₹)", report.summary.collectedInterest],
        ["एकूण थकबाकी (₹)", report.summary.totalPending],
        ["स्वतंत्र उधारी बाकी (₹)", report.udhaari.totalRemaining]
    ];
    const bytes = buildMultiSheetXlsxBytes([
        { name: "Summary", rows: summaryRows },
        { name: "Vyaj_Accounts", rows: vyajRows },
        { name: "Udhaari", rows: udhaariRows },
        { name: "Cashbook", rows: cashbookRows }
    ]);
    const blob = new Blob([bytes], {
        type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `vyaj-enterprise-${ym}.xlsx`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1200);
    showToast(`📊 ${fmtYmMr(ym)} ची मल्टी-शीट Excel (.xlsx) फाईल डाउनलोड झाली!`, "ok");
}
