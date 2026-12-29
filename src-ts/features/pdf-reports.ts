// व्याज Infinity X - Master Pure White A4 Portrait PDF Pro Studio व Excel CSV Exporter (src-ts/features/pdf-reports.ts)

import { getState } from "../core/store.js";
import {
  fmtYmMr, fmtYmShortMr, formatPaiseInr, formatRupeesInr, getIstTodayIso, toPaise
} from "../core/ledger-v16.js";
import {
  esc, cleanMobile, fmtDateShort, openModal, closeModal, printPureWhiteA4, showToast
} from "../ui/dom-utils.js";
import {
  getSavedLenderStamp, getSavedLenderSignature, renderLenderSealAndSignMarkup
} from "../ui/lender-stamp.js";
import { analyzeMonthlyActivity, type EnrichedActivityRow } from "./month-activity.js";
import { buildSmartExportFileName, saveFileToSelectedFolder } from "../data/export-folder.js";

export interface MasterPdfOptions {
  statusFilter?: "all" | "pending" | "partial" | "paid" | "overdue2";
  jobFilter?: "all" | "govt" | "private";
  sortBy?: "app_order" | "name" | "pending_desc" | "principal_desc" | "interest_desc";
  maskMobile?: boolean;
  includeUdhaari?: boolean;
  includeClosed?: boolean;
  includeStamp?: boolean;
  includeModeBreakdown?: boolean;
}

const DEFAULT_PDF_OPTS: Required<MasterPdfOptions> = {
  statusFilter: "all",
  jobFilter: "all",
  sortBy: "app_order",
  maskMobile: false,
  includeUdhaari: true,
  includeClosed: true,
  includeStamp: true,
  includeModeBreakdown: true
};

export function maskMobileNumber(raw: unknown): string {
  const clean = cleanMobile(String(raw || ""));
  if (!clean) return "";
  if (clean.length <= 4) return clean;
  return `${clean.slice(0, 2)}••••${clean.slice(-4)}`;
}

export function isHighRiskOverdue(row: EnrichedActivityRow): boolean {
  const l = row.ledger;
  if (l.isClosed || l.totalPayablePaise <= 0n) return false;
  if (l.pastDuePaise <= 0n) return false;
  if (l.monthlyInterestPaise > 0n && l.totalPayablePaise >= l.monthlyInterestPaise * 2n) return true;
  return l.pastDuePaise >= l.monthlyInterestPaise && l.pastDuePaise > 0n;
}

export function filterAndSortPdfRows(
  rows: EnrichedActivityRow[],
  opts: MasterPdfOptions = {}
): EnrichedActivityRow[] {
  const o = { ...DEFAULT_PDF_OPTS, ...opts };
  const active = rows.filter(({ b, ledger }) => {
    if (ledger.isClosed) return false;
    if (ledger.principalPaise <= 0n && ledger.totalPayablePaise <= 0n) return false;

    if (o.jobFilter === "govt" && String(b.jobType || "").toLowerCase() !== "govt") return false;
    if (o.jobFilter === "private" && String(b.jobType || "").toLowerCase() === "govt") return false;

    if (o.statusFilter === "paid" && ledger.status !== "paid") return false;
    if (o.statusFilter === "partial" && ledger.status !== "partial") return false;
    if (o.statusFilter === "pending" && ledger.totalPayablePaise <= 0n) return false;
    if (o.statusFilter === "overdue2" && !isHighRiskOverdue({ b, ledger, isNew: false, extraInfo: { extraPaise: 0n, note: "-" } })) return false;
    return true;
  });

  const sorted = [...active];
  if (o.sortBy === "app_order") {
    return sorted;
  } else if (o.sortBy === "pending_desc") {
    sorted.sort((a, c) => (c.ledger.totalPayablePaise > a.ledger.totalPayablePaise ? 1 : c.ledger.totalPayablePaise < a.ledger.totalPayablePaise ? -1 : 0));
  } else if (o.sortBy === "principal_desc") {
    sorted.sort((a, c) => (c.ledger.principalPaise > a.ledger.principalPaise ? 1 : c.ledger.principalPaise < a.ledger.principalPaise ? -1 : 0));
  } else if (o.sortBy === "interest_desc") {
    sorted.sort((a, c) => (c.ledger.monthlyInterestPaise > a.ledger.monthlyInterestPaise ? 1 : c.ledger.monthlyInterestPaise < a.ledger.monthlyInterestPaise ? -1 : 0));
  } else {
    sorted.sort((a, c) => String(a.b.name || "").localeCompare(String(c.b.name || ""), "mr"));
  }
  return sorted;
}

export function computeMonthlyModeBreakdown(rows: EnrichedActivityRow[], ym: string): {
  cashPaise: bigint;
  upiPaise: bigint;
  bankPaise: bigint;
  otherPaise: bigint;
  totalPaise: bigint;
} {
  let cashPaise = 0n;
  let upiPaise = 0n;
  let bankPaise = 0n;
  let otherPaise = 0n;

  for (const { b } of rows) {
    const hist = Array.isArray(b.paymentHistory) ? b.paymentHistory : [];
    for (const h of hist as Array<Record<string, any>>) {
      if (!h || h.isReversed || h.type === "PAYMENT_REVERSAL" || h.type === "WAIVER") continue;
      const hYm = String(h.ym || String(h.date || "").slice(0, 7));
      if (hYm !== ym) continue;
      const amtP = toPaise(h.amount || 0);
      if (amtP <= 0n) continue;
      const mode = String(h.mode || "Cash").toLowerCase();
      if (mode.includes("upi") || mode.includes("gpay") || mode.includes("phonepe") || mode.includes("paytm")) {
        upiPaise += amtP;
      } else if (mode.includes("bank") || mode.includes("neft") || mode.includes("imps") || mode.includes("rtgs") || mode.includes("cheque") || mode.includes("बँक")) {
        bankPaise += amtP;
      } else if (mode.includes("cash") || mode.includes("रोख") || mode === "") {
        cashPaise += amtP;
      } else {
        otherPaise += amtP;
      }
    }
  }
  return {
    cashPaise,
    upiPaise,
    bankPaise,
    otherPaise,
    totalPaise: cashPaise + upiPaise + bankPaise + otherPaise
  };
}

function getFilterBadgeLabel(o: Required<MasterPdfOptions>): string {
  const parts: string[] = [];
  const statusMap: Record<Required<MasterPdfOptions>["statusFilter"], string> = {
    all: "सर्व सक्रिय खाती",
    pending: "फक्त बाकी खाती",
    partial: "फक्त अर्धवट जमा",
    paid: "फक्त पूर्ण जमा",
    overdue2: "२+ महिने अति-थकबाकी"
  };
  parts.push(statusMap[o.statusFilter]);
  if (o.jobFilter === "govt") parts.push("Govt");
  else if (o.jobFilter === "private") parts.push("Private");
  if (o.maskMobile) parts.push("मोबाईल गोपनीय");
  return parts.join(" • ");
}

export function renderAndPrintMasterMonthlyPdf(forceYm?: string, opts: MasterPdfOptions = {}): void {
  const o: Required<MasterPdfOptions> = { ...DEFAULT_PDF_OPTS, ...opts };
  const { profile, user } = getState();
  const data = analyzeMonthlyActivity(forceYm);
  const { report, ym, enrichedRows, newAccounts, totals } = data;
  const s = report.summary;
  const ud = report.udhaari;

  const bizName = String(profile?.bizName || "व्याज हिशोब वही").trim();
  const ownerLine = [profile?.ownerName, profile?.mobile].filter(Boolean).join(" • ");
  const licenceNo = String((profile as any)?.licenceNo || (profile as any)?.licenseNo || "").trim();
  const area = String((profile as any)?.address || (profile as any)?.area || "").trim();
  const todayStr = fmtDateShort(getIstTodayIso());

  const activePdfRows = filterAndSortPdfRows(enrichedRows, o);
  const modeStats = computeMonthlyModeBreakdown(enrichedRows, ym);

  const allActive = enrichedRows.filter(({ ledger }) => !ledger.isClosed && !(ledger.principalPaise <= 0n && ledger.totalPayablePaise <= 0n));
  let paidCount = 0;
  let partialCount = 0;
  let pendingCount = 0;
  let highRiskCount = 0;
  let highRiskPaise = 0n;
  for (const r of allActive) {
    if (r.ledger.status === "paid") paidCount++;
    else if (r.ledger.status === "partial") partialCount++;
    else pendingCount++;
    if (isHighRiskOverdue(r)) {
      highRiskCount++;
      highRiskPaise += r.ledger.totalPayablePaise;
    }
  }
  const collectionPct = s.expectedInterest > 0
    ? Math.min(999, Math.round((s.collectedInterest / s.expectedInterest) * 1000) / 10)
    : 0;

  let sumPrinP = 0n;
  let sumAddP = 0n;
  let sumRedP = 0n;
  let sumIntP = 0n;
  let sumColP = 0n;
  let sumPendP = 0n;

  const mainRowsHtml = activePdfRows.length
    ? activePdfRows.map((row, i) => {
        const { b, ledger, isNew, extraInfo } = row;
        const pe = ledger.principalEvents;
        sumPrinP += ledger.principalPaise;
        sumAddP += toPaise(pe.added || 0);
        sumRedP += toPaise(pe.reduced || 0);
        sumIntP += ledger.monthlyInterestPaise;
        sumColP += ledger.collectedInMonthPaise;
        sumPendP += ledger.totalPayablePaise;

        const epParts: string[] = [];
        if (pe.added > 0) epParts.push(`+${formatRupeesInr(pe.added)}`);
        if (pe.reduced > 0) epParts.push(`-${formatRupeesInr(pe.reduced)}`);
        if (pe.compounded > 0) epParts.push(`चक्रवाढ +${formatRupeesInr(pe.compounded)}`);
        const extraPrinTxt = epParts.length ? epParts.join(" / ") : "-";

        const highRisk = isHighRiskOverdue(row);
        const remarks = [`<strong>${esc(ledger.statusLabel)}</strong>`];
        if (highRisk) remarks.push(`<span class="pw-tag">⚠️ अति-थकबाकी</span>`);
        if (extraInfo.extraPaise > 0n && extraInfo.note !== "-") {
          remarks.push(`<span style="font-size:7.4px;">${esc(extraInfo.note)}</span>`);
        }
        if (ledger.walletBalance > 0) {
          remarks.push(`<span style="font-size:7.4px;">वॉलेट: ${formatRupeesInr(ledger.walletBalance)}</span>`);
        }

        const periodTag = ledger.ratePeriod !== "monthly"
          ? `<span class="pw-tag">${ledger.ratePeriod === "daily" ? "दैनिक" : "वार्षिक"}</span>`
          : "";
        const mob = o.maskMobile ? maskMobileNumber(b.mobile) : cleanMobile(b.mobile);

        return `
          <tr>
            <td style="text-align:center;">${i + 1}</td>
            <td>
              <strong>${esc(b.name || "ग्राहक")}</strong>${isNew ? `<span class="pw-tag">नवीन</span>` : ""}${periodTag}
              ${mob ? `<span class="pw-mob">${esc(mob)}</span>` : ""}
            </td>
            <td class="pw-num">${formatRupeesInr(ledger.principal)}</td>
            <td class="pw-num" style="font-size:7.6px;">${esc(extraPrinTxt)}</td>
            <td class="pw-num">${formatRupeesInr(ledger.monthlyInterest)}</td>
            <td class="pw-num">${formatRupeesInr(ledger.collectedInMonth)}</td>
            <td style="font-size:7.6px;">${esc(ledger.pastBreakdownText)}</td>
            <td class="pw-num"><strong>${formatRupeesInr(ledger.totalPayable)}</strong></td>
            <td style="font-size:7.8px;">${remarks.join("<br/>")}</td>
          </tr>
        `;
      }).join("")
    : `<tr><td colspan="9" style="text-align:center; padding:8px;">निवडलेल्या फिल्टरमध्ये कोणतीही खाती नाहीत.</td></tr>`;

  const closedInMonth = enrichedRows.filter(({ b, ledger }) => {
    if (!ledger.isClosed) return false;
    const sDate = String((b as any).settlement?.date || (b as any).closedDate || "");
    return sDate.startsWith(ym);
  });
  let totalSettledP = 0n;
  const closedRowsHtml = closedInMonth.map(({ b, ledger }, i) => {
    const settle = (b as any).settlement || {};
    const sAmtP = toPaise(settle.amount || 0);
    totalSettledP += sAmtP;
    const mob = o.maskMobile ? maskMobileNumber(b.mobile) : cleanMobile(b.mobile);
    return `
      <tr>
        <td style="text-align:center;">${i + 1}</td>
        <td><strong>${esc(b.name || "ग्राहक")}</strong>${mob ? `<span class="pw-mob">${esc(mob)}</span>` : ""}</td>
        <td>${esc(fmtDateShort(settle.date || (b as any).closedDate || ym))}</td>
        <td class="pw-num">${formatRupeesInr(b.originalPrincipal || ledger.principal || 0)}</td>
        <td class="pw-num"><strong>${formatPaiseInr(sAmtP)}</strong></td>
        <td style="font-size:7.8px;">${esc(settle.note || "खाते पूर्ण बंद (Settled)")}</td>
      </tr>
    `;
  }).join("");

  const closedSectionHtml = o.includeClosed && closedInMonth.length
    ? `
      <div class="pw-sec-title">या महिन्यात बंद / सेटल झालेली खाती (${closedInMonth.length})</div>
      <table class="pw-tbl">
        <thead>
          <tr>
            <th style="width:20px; text-align:center;">क्र.</th>
            <th>ग्राहक (मोबाईल)</th>
            <th>बंद तारीख</th>
            <th class="pw-num">मूळ मुद्दल</th>
            <th class="pw-num">सेटलमेंट रक्कम</th>
            <th>शेरा</th>
          </tr>
        </thead>
        <tbody>${closedRowsHtml}</tbody>
        <tfoot>
          <tr>
            <td colspan="4">एकूण सेटलमेंट रक्कम (${closedInMonth.length} खाती)</td>
            <td class="pw-num">${formatPaiseInr(totalSettledP)}</td>
            <td></td>
          </tr>
        </tfoot>
      </table>
    `
    : "";

  const udRowsHtml = ud.rows.length
    ? ud.rows.map((u: any, i: number) => {
        const mob = o.maskMobile ? maskMobileNumber(u.mobile) : cleanMobile(u.mobile);
        const stText = u.isConverted
          ? `व्याज खात्यात वर्ग (${fmtYmShortMr(u.convertedYm || ym)})`
          : u.isFull
            ? `जमा (${fmtYmShortMr(u.givenYm)} → ${fmtYmShortMr(u.retYm || ym)})`
            : (u.givenYm < ym ? `बाकी (मागील: ${fmtYmShortMr(u.givenYm)})` : "बाकी");
        return `
          <tr>
            <td style="text-align:center;">${i + 1}</td>
            <td><strong>${esc(u.name || "")}</strong>${mob ? `<span class="pw-mob">${esc(mob)}</span>` : ""}${u.note ? `<span class="pw-mob">${esc(u.note)}</span>` : ""}</td>
            <td>${esc(fmtDateShort(u.givenDate))}</td>
            <td>${esc(fmtDateShort(u.promiseDate))}</td>
            <td class="pw-num">${formatPaiseInr(u.amtP)}</td>
            <td class="pw-num">${formatPaiseInr(u.paidP)}</td>
            <td class="pw-num"><strong>${formatPaiseInr(u.remP)}</strong></td>
            <td style="font-size:7.8px;">${esc(stText)}</td>
          </tr>
        `;
      }).join("")
    : `<tr><td colspan="8" style="text-align:center; padding:6px;">या महिन्यात कोणतीही उधारी नोंद नाही.</td></tr>`;

  const udSectionHtml = o.includeUdhaari
    ? `
      <div class="pw-sec-title">स्वतंत्र उधारी अहवाल (${esc(fmtYmMr(ym))}) — व्याजाच्या हिशोबापेक्षा १००% वेगळे</div>
      <table class="pw-tbl">
        <thead>
          <tr>
            <th style="width:20px; text-align:center;">क्र.</th>
            <th>व्यक्ती (मोबाईल)</th>
            <th>दिलेली तारीख</th>
            <th>वायदा</th>
            <th class="pw-num">एकूण उधारी</th>
            <th class="pw-num">परत मिळाली</th>
            <th class="pw-num">येणे बाकी</th>
            <th>स्थिती</th>
          </tr>
        </thead>
        <tbody>${udRowsHtml}</tbody>
        <tfoot>
          <tr>
            <td colspan="4">एकूण उधारी बेरीज (${ud.rows.length} नोंदी)</td>
            <td class="pw-num">${formatRupeesInr(ud.totalGiven)}</td>
            <td class="pw-num">${formatRupeesInr(ud.totalReturned)}</td>
            <td class="pw-num">${formatRupeesInr(ud.totalRemaining)}</td>
            <td></td>
          </tr>
        </tfoot>
      </table>
    `
    : "";

  const modeHtml = o.includeModeBreakdown && modeStats.totalPaise > 0n
    ? `
      <div class="pw-kpi" style="margin-top:4px;">
        <span><strong>वसुली प्रकार:</strong> रोख (Cash): ${formatPaiseInr(modeStats.cashPaise)}</span>
        <span>UPI: ${formatPaiseInr(modeStats.upiPaise)}</span>
        <span>बँक (Bank): ${formatPaiseInr(modeStats.bankPaise)}</span>
        ${modeStats.otherPaise > 0n ? `<span>इतर: ${formatPaiseInr(modeStats.otherPaise)}</span>` : ""}
        <span>एकूण रोख आवक: ${formatRupeesInr(totals.totalInCash)}</span>
        <span>एकूण रोख जावक: ${formatRupeesInr(totals.totalOutCash)}</span>
      </div>
    `
    : "";

  let stampSignHtml = "";
  if (o.includeStamp && user?.uid) {
    const stamp = getSavedLenderStamp(user.uid);
    const sig = getSavedLenderSignature(user.uid);
    stampSignHtml = renderLenderSealAndSignMarkup(stamp, sig, { bizName, licenceNo, area });
  }
  const footerHtml = `
    <div style="display:flex; justify-content:space-between; align-items:flex-end; margin-top:14px; padding-top:8px; border-top:1px solid #000; page-break-inside:avoid; break-inside:avoid;">
      <div style="font-size:8px; line-height:1.45;">
        <div><strong>अहवाल पडताळणी (Audit Footer):</strong> ${esc(bizName)}${licenceNo ? ` • परवाना क्र.: ${esc(licenceNo)}` : ""}</div>
        <div>फिल्टर: ${esc(getFilterBadgeLabel(o))} • छापलेली तारीख (IST): ${esc(todayStr)}</div>
        <div>सक्रिय खाती स्थिती: पूर्ण जमा ${paidCount} • अर्धवट ${partialCount} • बाकी ${pendingCount}</div>
      </div>
      <div style="text-align:right; min-width:130px;">
        ${stampSignHtml ? `<div style="margin-bottom:4px; display:flex; justify-content:flex-end;">${stampSignHtml}</div>` : ""}
        <div style="border-top:1px solid #000; padding-top:2px; font-size:8.5px; font-weight:700;">अधिकृत स्वाक्षरी व शिक्का</div>
      </div>
    </div>
  `;

  printPureWhiteA4(`
    <div class="pw-head">
      <div>
        <h2 class="pw-title">${esc(bizName)} — मासिक व्याज अहवाल (${esc(fmtYmMr(ym))})</h2>
        ${ownerLine ? `<div class="pw-sub">${esc(ownerLine)}${licenceNo ? ` • परवाना: ${esc(licenceNo)}` : ""}</div>` : ""}
      </div>
      <div class="pw-sub" style="text-align:right;">
        <div>दिनांक (IST): ${esc(todayStr)} • दर्शवलेली खाती: ${activePdfRows.length}/${allActive.length}</div>
        <div>${esc(getFilterBadgeLabel(o))}</div>
      </div>
    </div>

    <div class="pw-kpi">
      <span>एकूण मुद्दल: ${formatRupeesInr(s.totalPrincipal)}</span>
      <span>वसुली दर: <strong>${collectionPct}%</strong> (${paidCount} पूर्ण / ${partialCount} अर्धवट / ${pendingCount} बाकी)</span>
      <span>नवीन खाती: ${newAccounts.length}</span>
      <span>अति. मुद्दल (रोख): +${formatRupeesInr(s.extraPrincipalAdded)}${s.extraPrincipalReduced > 0 ? ` | परत: -${formatRupeesInr(s.extraPrincipalReduced)}` : ""}</span>
      ${s.compoundedPrincipal > 0 ? `<span>चक्रवाढ मुद्दल (रोख नाही): +${formatRupeesInr(s.compoundedPrincipal)}</span>` : ""}
      <span>अपेक्षित व्याज: ${formatRupeesInr(s.expectedInterest)}</span>
      <span>रोख जमा: ${formatRupeesInr(s.collectedInterest)}</span>
      <span>एकूण थकबाकी: ${formatRupeesInr(s.totalPending)}</span>
      ${highRiskCount > 0 ? `<span>⚠️ २+ म. अति-थकबाकी: ${highRiskCount} खाती (${formatPaiseInr(highRiskPaise)})</span>` : ""}
      ${s.advanceWalletTotal > 0 ? `<span>अ‍ॅडव्हान्स वॉलेट: ${formatRupeesInr(s.advanceWalletTotal)}</span>` : ""}
    </div>
    ${modeHtml}

    <table class="pw-tbl">
      <thead>
        <tr>
          <th style="width:20px; text-align:center;">क्र.</th>
          <th>ग्राहक (मोबाईल)</th>
          <th class="pw-num">मुद्दल</th>
          <th class="pw-num">अति. मुद्दल</th>
          <th class="pw-num">व्याज</th>
          <th class="pw-num">जमा</th>
          <th>मागील बाकी (३ म. + जुनी)</th>
          <th class="pw-num">एकूण बाकी</th>
          <th>स्थिती / शेरा / वॉलेट</th>
        </tr>
      </thead>
      <tbody>${mainRowsHtml}</tbody>
      <tfoot>
        <tr>
          <td colspan="2">एकूण बेरीज (${activePdfRows.length} व्याज खाती)</td>
          <td class="pw-num">${formatPaiseInr(sumPrinP)}</td>
          <td class="pw-num">+${formatPaiseInr(sumAddP)}${sumRedP > 0n ? ` / -${formatPaiseInr(sumRedP)}` : ""}</td>
          <td class="pw-num">${formatPaiseInr(sumIntP)}</td>
          <td class="pw-num">${formatPaiseInr(sumColP)}</td>
          <td></td>
          <td class="pw-num">${formatPaiseInr(sumPendP)}</td>
          <td></td>
        </tr>
      </tfoot>
    </table>

    ${closedSectionHtml}
    ${udSectionHtml}
    ${footerHtml}
  `, false, buildSmartExportFileName("MasterPDF", ym));
}

export function generateMasterMonthlyPdf(forceYm?: string, directOpts?: MasterPdfOptions): void {
  if (directOpts) {
    renderAndPrintMasterMonthlyPdf(forceYm, directOpts);
    return;
  }

  const data = analyzeMonthlyActivity(forceYm);
  const { report, ym, enrichedRows } = data;
  const s = report.summary;
  const allActive = enrichedRows.filter(({ ledger }) => !ledger.isClosed && !(ledger.principalPaise <= 0n && ledger.totalPayablePaise <= 0n));
  const highRiskCount = allActive.filter(isHighRiskOverdue).length;
  const closedCount = enrichedRows.filter(({ b, ledger }) => ledger.isClosed && String((b as any).settlement?.date || (b as any).closedDate || "").startsWith(ym)).length;
  const collectionPct = s.expectedInterest > 0 ? Math.min(999, Math.round((s.collectedInterest / s.expectedInterest) * 1000) / 10) : 0;

  const id = "masterPdfProModal";
  const bodyHtml = `
    <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:10px;">
      <div>
        <h3 style="margin:0;">🖨️ मासिक व्याज मास्टर PDF Pro</h3>
        <div class="muted" style="font-size:0.78rem;">${esc(fmtYmMr(ym))} • वसुली ${collectionPct}% • सक्रिय ${allActive.length} खाती${highRiskCount ? ` • ⚠️ अति-थकबाकी ${highRiskCount}` : ""}</div>
      </div>
      <button type="button" id="mpdfCloseBtn" class="sm">✕</button>
    </div>

    <div style="display:grid; grid-template-columns:1fr 1fr; gap:8px; margin-bottom:10px;">
      <label style="font-size:0.78rem;">
        <span class="muted">खाती फिल्टर</span>
        <select id="mpdfStatusFilter" style="width:100%; margin-top:3px;">
          <option value="all">सर्व सक्रिय खाती (${allActive.length})</option>
          <option value="pending">फक्त बाकी असलेली खाती</option>
          <option value="overdue2">⚠️ २+ महिने अति-थकबाकी (${highRiskCount})</option>
          <option value="partial">फक्त अर्धवट जमा</option>
          <option value="paid">फक्त पूर्ण जमा</option>
        </select>
      </label>
      <label style="font-size:0.78rem;">
        <span class="muted">ग्राहक प्रकार</span>
        <select id="mpdfJobFilter" style="width:100%; margin-top:3px;">
          <option value="all">सर्व (Govt + Private)</option>
          <option value="govt">फक्त Govt</option>
          <option value="private">फक्त Private</option>
        </select>
      </label>
    </div>

    <label style="display:block; font-size:0.78rem; margin-bottom:10px;">
      <span class="muted">क्रमवारी (Sort Order)</span>
      <select id="mpdfSortBy" style="width:100%; margin-top:3px;">
        <option value="app_order">अ‍ॅपमधील क्रमानुसार (जसे अ‍ॅपमध्ये आहे तसे)</option>
        <option value="name">नावानुसार (अ ते ज्ञ)</option>
        <option value="pending_desc">सर्वाधिक थकबाकी आधी</option>
        <option value="principal_desc">सर्वाधिक मुद्दल आधी</option>
        <option value="interest_desc">सर्वाधिक मासिक व्याज आधी</option>
      </select>
    </label>

    <div style="display:grid; gap:7px; padding:10px; border:1px solid var(--border); border-radius:10px; margin-bottom:12px; font-size:0.82rem;">
      <label style="display:flex; align-items:center; gap:8px; cursor:pointer;">
        <input type="checkbox" id="mpdfModeBreakdown" checked style="width:auto;" />
        <span>Cash / UPI / Bank वसुली व रोख ताळमेळ जोडा</span>
      </label>
      <label style="display:flex; align-items:center; gap:8px; cursor:pointer;">
        <input type="checkbox" id="mpdfIncludeUdhaari" checked style="width:auto;" />
        <span>स्वतंत्र उधारी अहवाल जोडा (${report.udhaari.rows.length} नोंदी)</span>
      </label>
      <label style="display:flex; align-items:center; gap:8px; cursor:pointer;">
        <input type="checkbox" id="mpdfIncludeClosed" checked style="width:auto;" />
        <span>या महिन्यात बंद झालेली खाती जोडा (${closedCount})</span>
      </label>
      <label style="display:flex; align-items:center; gap:8px; cursor:pointer;">
        <input type="checkbox" id="mpdfIncludeStamp" checked style="width:auto;" />
        <span>व्यवसाय स्टॅम्प, डिजिटल सही व ऑडिट फूटर जोडा</span>
      </label>
      <label style="display:flex; align-items:center; gap:8px; cursor:pointer;">
        <input type="checkbox" id="mpdfMaskMobile" style="width:auto;" />
        <span>गोपनीयता मोड: मोबाईल नंबर लपवा (98••••3210)</span>
      </label>
    </div>

    <div id="mpdfPreviewSummary" class="muted" style="font-size:0.78rem; margin-bottom:10px;"></div>

    <div style="display:flex; gap:8px; flex-wrap:wrap;">
      <button type="button" id="mpdfPrintNowBtn" class="primary" style="flex:1;">🖨️ मास्टर PDF काढा</button>
      <button type="button" id="mpdfExportCsvBtn" class="success" style="flex:1;">📊 Excel / CSV काढा</button>
    </div>
  `;

  openModal(id, bodyHtml);
  const el = document.getElementById(id);
  if (!el) return;

  const readOpts = (): Required<MasterPdfOptions> => ({
    statusFilter: ((el.querySelector("#mpdfStatusFilter") as HTMLSelectElement)?.value || "all") as Required<MasterPdfOptions>["statusFilter"],
    jobFilter: ((el.querySelector("#mpdfJobFilter") as HTMLSelectElement)?.value || "all") as Required<MasterPdfOptions>["jobFilter"],
    sortBy: ((el.querySelector("#mpdfSortBy") as HTMLSelectElement)?.value || "app_order") as Required<MasterPdfOptions>["sortBy"],
    includeModeBreakdown: Boolean((el.querySelector("#mpdfModeBreakdown") as HTMLInputElement)?.checked),
    includeUdhaari: Boolean((el.querySelector("#mpdfIncludeUdhaari") as HTMLInputElement)?.checked),
    includeClosed: Boolean((el.querySelector("#mpdfIncludeClosed") as HTMLInputElement)?.checked),
    includeStamp: Boolean((el.querySelector("#mpdfIncludeStamp") as HTMLInputElement)?.checked),
    maskMobile: Boolean((el.querySelector("#mpdfMaskMobile") as HTMLInputElement)?.checked)
  });

  const updatePreview = () => {
    const opts = readOpts();
    const matched = filterAndSortPdfRows(enrichedRows, opts);
    const pendP = matched.reduce((acc, r) => acc + r.ledger.totalPayablePaise, 0n);
    const box = el.querySelector("#mpdfPreviewSummary");
    if (box) {
      box.textContent = `निवडलेली खाती: ${matched.length} • निवडलेली एकूण बाकी: ${formatPaiseInr(pendP)}`;
    }
  };
  updatePreview();

  el.querySelectorAll("select, input").forEach((ctrl) => ctrl.addEventListener("change", updatePreview));
  el.querySelector("#mpdfCloseBtn")?.addEventListener("click", () => closeModal(id));
  el.querySelector("#mpdfPrintNowBtn")?.addEventListener("click", () => {
    const opts = readOpts();
    closeModal(id);
    renderAndPrintMasterMonthlyPdf(forceYm, opts);
  });
  el.querySelector("#mpdfExportCsvBtn")?.addEventListener("click", () => {
    const opts = readOpts();
    closeModal(id);
    exportMonthlyExcelCsv(forceYm, opts);
  });
}

function csvCell(v: unknown): string {
  let s = String(v ?? "");
  if (/^[\t\r ]*[=+\-@]/.test(s)) s = "'" + s;
  return `"${s.replace(/"/g, '""')}"`;
}

export function exportMonthlyExcelCsv(forceYm?: string, opts?: MasterPdfOptions): void {
  const o: Required<MasterPdfOptions> = { ...DEFAULT_PDF_OPTS, ...(opts || {}) };
  const data = analyzeMonthlyActivity(forceYm);
  const { report, ym, enrichedRows } = data;
  const ud = report.udhaari;
  const rowsToExport = opts ? filterAndSortPdfRows(enrichedRows, o) : enrichedRows;

  const lines = [
    ["क्र.", "ग्राहक नाव", "नवीन", "मोबाईल", "मुद्दल", "दर (%)", "मासिक व्याज", "जमा", "मागील बाकी", "एकूण थकबाकी", "वॉलेट", "स्थिती", "शेरा"].map(csvCell).join(",")
  ];

  rowsToExport.forEach(({ b, ledger, isNew, extraInfo }, i) => {
    const mob = o.maskMobile ? maskMobileNumber(b.mobile) : cleanMobile(b.mobile);
    lines.push([
      i + 1, b.name || "", isNew ? "होय" : "", mob,
      ledger.principal, b.rate || 0, ledger.monthlyInterest, ledger.collectedInMonth,
      ledger.pastDue, ledger.totalPayable, ledger.walletBalance, ledger.statusLabel,
      extraInfo.note === "-" ? "" : extraInfo.note
    ].map(csvCell).join(","));
  });

  if (o.includeUdhaari && ud.rows.length) {
    lines.push("");
    lines.push(["स्वतंत्र उधारी अहवाल", fmtYmMr(ym)].map(csvCell).join(","));
    lines.push(["क्र.", "व्यक्तीचे नाव", "मोबाईल", "दिलेली तारीख", "वायदा", "एकूण उधारी", "परत मिळाली", "येणे बाकी", "स्थिती"].map(csvCell).join(","));
    ud.rows.forEach((u: any, i: number) => {
      const mob = o.maskMobile ? maskMobileNumber(u.mobile) : cleanMobile(u.mobile);
      lines.push([
        i + 1, u.name || "", mob, u.givenDate || "", u.promiseDate || "",
        Number(u.amtP) / 100, Number(u.paidP) / 100, Number(u.remP) / 100, u.isFull ? "जमा" : "बाकी"
      ].map(csvCell).join(","));
    });
  }

  const fileName = buildSmartExportFileName("Excel", ym, "csv");
  const blob = new Blob(["\uFEFF" + lines.join("\r\n")], { type: "text/csv;charset=utf-8;" });
  void saveFileToSelectedFolder(fileName, blob, "text/csv;charset=utf-8;").then((direct) => {
    if (direct.savedToFolder) {
      showToast(`📁 ${direct.folderName}/${fileName} मध्ये थेट सेव्ह झाले! (${rowsToExport.length} खाती)`, "ok", 3200);
      return;
    }
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = fileName;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast(`📊 ${fileName} डाउनलोड झाली! (${rowsToExport.length} खाती)`, "ok");
  });
}
