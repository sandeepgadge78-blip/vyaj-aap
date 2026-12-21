// Statutory Books (Cases Only + Manual): Cash Book (Form 8), Ledger Book (Form 9), Balance Book (Form 13), Form No. 10 (Rule 18)
import { getState } from "../core/store.js";
import type { CourtCase } from "../data/cases-repo.js";
import { esc, openModal, closeModal, showToast, printPureWhiteA4 } from "../ui/dom-utils.js";

type BookTab = "cash" | "ledger" | "balance" | "form10";
type ColorMode = "color" | "bw";

export interface BookCustomerRow {
  id: string; source: "case" | "manual";
  name: string; address: string; mobile: string; loanDate: string;
  amount: number; ratePa: number; repayDate: string; repayPrincipal: number; repayInterest: number;
  cashBookPageOut: string; cashBookPageIn: string; ledgerFolio: string; formNo: string;
  businessType: "Non-Agriculture" | "Agriculture"; loanType: "Un-Secured" | "Secured";
  maturityDate: string; securityDetails: string; promissoryNoteNo: string;
  documentsParticulars: string; billOfExchangeNo: string; specialCondition: string; otherInfo: string;
}

interface Cfg { lenderName: string; lenderAddress: string; licenseNo: string; openingBalance: number; startPageNo: number; }

const K_CFG = "vyaj_books_cfg_v1", K_OVR = "vyaj_books_ovr_v1", K_MAN = "vyaj_books_man_v1";
const BOOKS_CSS = `@media print{#statutoryBooksWorkspace,#courtCasesWorkspace{display:none!important;visibility:hidden!important}}#statutoryBooksWorkspace{position:fixed!important;inset:0!important;z-index:66!important;background:#0a0c10!important;color:#f1f5f9!important;display:flex!important;flex-direction:column!important;overflow:hidden!important;font-family:sans-serif!important}#statutoryBooksWorkspace .bh{display:flex;align-items:center;justify-content:space-between;gap:6px;padding:8px 11px;background:#0d111a;border-bottom:1px solid rgba(255,255,255,.09)}#statutoryBooksWorkspace .bt{display:grid;grid-template-columns:repeat(4,1fr);gap:4px;padding:6px 9px;background:#0b0f17;border-bottom:1px solid rgba(255,255,255,.07)}#statutoryBooksWorkspace .btt{padding:6px 3px;border-radius:9px;border:1px solid rgba(255,255,255,.1);background:rgba(255,255,255,.04);color:#94a3b8;font-size:.66rem;font-weight:800;min-height:32px!important;margin:0!important}#statutoryBooksWorkspace .btt.a{background:rgba(96,165,250,.2);color:#93c5fd;border-color:rgba(96,165,250,.45)}#statutoryBooksWorkspace .bb{flex:1;overflow-y:auto;padding:9px 10px 26px;max-width:760px;width:100%;margin:0 auto;box-sizing:border-box}#statutoryBooksWorkspace .bc{background:#161b26;border:1px solid rgba(255,255,255,.09);border-radius:12px;padding:8px 9px;margin-bottom:7px}#statutoryBooksWorkspace .br{display:flex;align-items:center;gap:7px;padding:7px 8px;border-radius:10px;background:#121722;border:1px solid rgba(255,255,255,.08);margin-bottom:5px;contain:layout style paint}#statutoryBooksWorkspace .br.s{border-color:rgba(52,211,153,.45);background:rgba(16,185,129,.09)}#statutoryBooksWorkspace .bk{width:18px!important;height:18px!important;min-height:18px!important;accent-color:#10b981;margin:0!important;flex:0 0 18px!important}#statutoryBooksWorkspace .bn{padding:4px 9px!important;min-height:27px!important;margin:0!important;border-radius:999px!important;font-size:.67rem!important;font-weight:700!important;width:auto!important;flex:0 0 auto!important}`;

let tab: BookTab = "balance", mode: ColorMode = "color", qStr = "", dFrom = "", dTo = "", initSel = false;
let selIds = new Set<string>(), casesRef: CourtCase[] = [], rowsCache: BookCustomerRow[] | null = null;
let searchTimer: number | null = null;

const jGet = <T>(k: string, fb: T): T => { try { const r = localStorage.getItem(k); return r ? JSON.parse(r) as T : fb; } catch { return fb; } };
const jSet = (k: string, v: unknown) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} };
const dmy = (s: string) => { const m = String(s || "").match(/^(\d{4})-(\d{2})-(\d{2})/); return m ? `${m[3]}/${m[2]}/${m[1]}` : s || ""; };
const inr = (n: number) => Math.round(Number(n) || 0).toLocaleString("en-IN");
const rsP = (n: number): [string, string] => { const p = Math.round(Math.max(0, Number(n) || 0) * 100); return [Math.floor(p / 100).toLocaleString("en-IN"), String(p % 100).padStart(2, "0")]; };
const ratePa = (r?: number, p?: string) => { const x = Number(r || 0); return !x ? 12 : (p === "monthly" || p === "month" || (x <= 5 && p !== "yearly")) ? +(x * 12).toFixed(2) : x; };

function getCfg(): Cfg {
  const st = getState() as any, sv = jGet<Partial<Cfg>>(K_CFG, {}), lm = casesRef.find((c) => c.legalMeta?.licenseNo || c.legalMeta?.plaintiffName)?.legalMeta;
  return {
    lenderName: sv.lenderName ?? (lm?.plaintiffName || st?.profile?.name || ""),
    lenderAddress: sv.lenderAddress ?? (st?.profile?.address || ""),
    licenseNo: sv.licenseNo ?? (lm?.licenseNo || ""),
    openingBalance: Number(sv.openingBalance || 0),
    startPageNo: Math.max(1, Number(sv.startPageNo || 1)),
  };
}

function getAllRows(force = false): BookCustomerRow[] {
  if (rowsCache && !force) return rowsCache;
  const st = getState() as any;
  const brMap = new Map<string, any>();
  if (Array.isArray(st?.borrowers)) for (const b of st.borrowers) if (b?.id && !b.isDeleted) brMap.set(String(b.id), b);
  const ovr = jGet<Record<string, Partial<BookCustomerRow>>>(K_OVR, {}), mans = jGet<BookCustomerRow[]>(K_MAN, []), cfg = getCfg();
  const rows: BookCustomerRow[] = [];
  let seq = 1;
  // ONLY Court Cases (enriched with linked borrower info if linked) + Manual Books entries
  for (const c of casesRef) {
    const b = c.borrowerId ? brMap.get(String(c.borrowerId)) : null;
    const lm = c.legalMeta;
    const reds: any[] = Array.isArray(b?.principalReductions) ? b.principalReductions : [];
    const rP = Number(c.recoveredTotal || 0) || reds.reduce((s, r) => s + Number(r?.amount || 0), 0);
    const rI = (Array.isArray(b?.paymentHistory) ? b.paymentHistory : []).reduce((s: number, p: any) => s + Number(p?.interestPaid || p?.amount || 0), 0);
    const f = String(seq), pg = String(cfg.startPageNo + Math.floor((seq - 1) / 8)); seq++;
    const id = `c_${c.id}`;
    rows.push({
      id, source: "case",
      name: c.borrowerName || String(b?.name || ""),
      address: String(lm?.defendantResidenceAddr || lm?.defendantOfficeAddr || b?.note || ""),
      mobile: c.mobile || String(b?.mobile || ""),
      loanDate: String(c.loanDate || b?.loanDate || c.filingDate || ""),
      amount: Number(c.decreePrincipal || c.claimAmount || b?.originalPrincipal || b?.principal || 0),
      ratePa: Number(c.courtInterestPct || lm?.claimedInterestPct || (b ? ratePa(b.rate, b.ratePeriod) : 12)),
      repayDate: (reds.length ? String(reds[reds.length - 1]?.date || "") : "") || (c.recoveredTotal ? String(c.updatedAt || "").slice(0, 10) : ""),
      repayPrincipal: rP, repayInterest: rI,
      cashBookPageOut: pg, cashBookPageIn: rP > 0 ? String(Number(pg) + 1) : "", ledgerFolio: f, formNo: f,
      businessType: "Non-Agriculture", loanType: "Un-Secured", maturityDate: "", securityDetails: "Nil (Un-Secured)",
      promissoryNoteNo: `PN/${f}`, documentsParticulars: "Demand Promissory Note & Form No. 10", billOfExchangeNo: "-",
      specialCondition: "Repayable on demand", otherInfo: c.caseNo ? `Case: ${c.caseNo}` : "",
      ...(ovr[id] || {}),
    });
  }
  for (const m of mans) rows.push({ ...m, ...(ovr[m.id] || {}) });
  rows.sort((a, b) => (a.loanDate || "9999-99-99").localeCompare(b.loanDate || "9999-99-99") || a.name.localeCompare(b.name));
  if (!initSel && rows.length) { rows.forEach((r) => selIds.add(r.id)); initSel = true; }
  rowsCache = rows;
  return rows;
}

function dailyBalance(sel: BookCustomerRow[], ob: number) {
  const m = new Map<string, { d: string; rep: number; adv: number; pI: Set<string>; pO: Set<string> }>();
  const get = (d: string) => { const k = d || "0000-00-00"; if (!m.has(k)) m.set(k, { d, rep: 0, adv: 0, pI: new Set(), pO: new Set() }); return m.get(k)!; };
  for (const r of sel) {
    if (r.amount > 0) { const e = get(r.loanDate); e.adv += Number(r.amount) || 0; if (r.cashBookPageOut) e.pO.add(r.cashBookPageOut); }
    if (r.repayPrincipal > 0) { const e = get(r.repayDate || r.loanDate); e.rep += Number(r.repayPrincipal) || 0; if (r.cashBookPageIn) e.pI.add(r.cashBookPageIn); }
  }
  let runP = Math.round(Math.max(0, Number(ob) || 0) * 100);
  return [...m.values()].sort((a, b) => (a.d || "").localeCompare(b.d || "")).map((x) => {
    const rp = Math.round(Math.max(0, x.rep) * 100), ap = Math.round(Math.max(0, x.adv) * 100);
    runP = Math.max(0, runP - rp + ap);
    return { date: x.d, repay: rp / 100, pageIn: [...x.pI].join(",") || "—", adv: ap / 100, pageOut: [...x.pO].join(",") || "—", bal: runP / 100 };
  });
}

function printBook(t: BookTab, sel: BookCustomerRow[]): void {
  if (!sel.length) { showToast("कृपया किमान १ केस निवडा.", "err"); return; }
  const cfg = getCfg(), col = mode === "color", ex = "-webkit-print-color-adjust:exact;print-color-adjust:exact;";
  if (t === "balance") {
    const ds = dailyBalance(sel, cfg.openingBalance), [obR, obP] = rsP(cfg.openingBalance), lc = col ? "#b4534a" : "#000", ic = col ? "#1e3a8a" : "#000";
    const body = `${cfg.openingBalance > 0 ? `<tr><td>Opening B/F</td><td colspan="2" class="c">मागील शिल्लक</td><td class="c">—</td><td class="c">—</td><td></td><td class="c">—</td><td class="n b">${obR}</td><td class="c b">${obP}</td></tr>` : ""}${ds.map((d) => { const [rR, rP] = rsP(d.repay), [aR, aP] = rsP(d.adv), [bR, bP] = rsP(d.bal); return `<tr><td>${esc(dmy(d.date) || "-")}</td><td class="n">${d.repay > 0 ? rR : "—"}</td><td class="c">${d.repay > 0 ? rP : ""}</td><td class="c">${d.repay > 0 ? esc(d.pageIn) : "—"}</td><td class="n">${d.adv > 0 ? aR : "—"}</td><td class="c">${d.adv > 0 ? aP : ""}</td><td class="c">${d.adv > 0 ? esc(d.pageOut) : "—"}</td><td class="n b">${bR}</td><td class="c b">${bP}</td></tr>`; }).join("")}${"<tr><td>&nbsp;</td><td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td></tr>".repeat(Math.max(4, 18 - ds.length))}`;
    printPureWhiteA4(`<style>@page{size:A4 portrait;margin:10mm}.p{background:${col ? "#fbf6ea" : "#fff"};color:#111;font-family:Georgia,serif;padding:8px;${ex}}.h{display:flex;justify-content:space-between;align-items:baseline;border-bottom:2px double ${lc};padding-bottom:5px;margin-bottom:6px}.h h1{margin:0;font-size:19px}table{width:100%;border-collapse:collapse;font-size:11px}th,td{border:1px solid ${lc};padding:4px}th{background:${col ? "#f4ead5" : "#f2f2f2"};font-size:10px;text-align:center}td{color:${ic}}.n{text-align:right;font-variant-numeric:tabular-nums}.c{text-align:center}.b{font-weight:700}</style><div class="p"><div class="h"><span><b>Form No. 13</b></span><h1>BALANCE BOOK</h1><span><b>Rule 19</b></span></div><div style="font-size:11px;display:flex;justify-content:space-between;margin-bottom:5px"><span>Money-lender: <b>${esc(cfg.lenderName || "-")}</b></span><span>Licence No.: <b>${esc(cfg.licenseNo || "-")}</b></span></div><table><thead><tr><th rowspan="2">तारीख<br/>Date</th><th colspan="2">जमा रक्कम<br/>Repayment of Loans</th><th rowspan="2">मेलपान<br/>Page No. of Cash Books</th><th colspan="2">उधार रक्कम<br/>Amount of Loan Advance</th><th rowspan="2">मेलपान<br/>Page No. of Cash Books</th><th colspan="2">बाकी निकाली रक्कम<br/>Total Amount Remained Invested</th></tr><tr><th>Rs.</th><th>P.</th><th>Rs.</th><th>P.</th><th>Rs.</th><th>P.</th></tr></thead><tbody>${body}</tbody></table></div>`);
    return;
  }
  if (t === "form10") {
    const bg = col ? "#d78fa4" : "#fff", bc = col ? "#7a3b4e" : "#111";
    const st = (ok: boolean, s: string) => ok ? `<b>${s}</b>` : `<span style="text-decoration:line-through;opacity:.6">${s}</span>`;
    const pgs = sel.map((r) => { const [aR, aP] = rsP(r.amount); return `<div class="f"><div class="sub">Statement showing the details of conditions of the loan</div><div class="tr"><span>No. <b>${esc(r.formNo || "-")}</b></span><h1>Form No. 10</h1><span>(Rule 18)</span></div><div class="ln">Name of Money-lender <span class="fl">${esc(cfg.lenderName)}</span></div><div class="ln">Address <span class="fl">${esc(cfg.lenderAddress)}</span></div><div style="display:flex;gap:12px"><div class="ln" style="flex:1.1">Licence No. <span class="fl">${esc(cfg.licenseNo)}</span></div><div class="ln" style="flex:.9">Date : <span class="fl">${esc(dmy(r.loanDate))}</span></div></div><div class="ln">Name of the debtor <span class="fl">${esc(r.name)}</span></div><div class="ln">Address <span class="fl">${esc(r.address)}</span></div><div class="rw">Business of Borrower : ${st(r.businessType === "Agriculture", "Agriculture")} / ${st(r.businessType === "Non-Agriculture", "Non-Agriculture")}</div><div class="rw">Type of Loan : ${st(r.loanType === "Secured", "Secured")} / ${st(r.loanType === "Un-Secured", "Un-Secured")}</div><div class="ln">The Number of The Ledger Account or Ledger Folio <span class="fl">${esc(r.ledgerFolio)}</span></div><div class="it"><span>1. Amount of loan</span><b>Rs. ${aR}.${aP}/-</b></div><div class="it"><span>2. Date of loan</span><b>${esc(dmy(r.loanDate) || "-")}</b></div><div class="it"><span>3. Date of maturity of loan if any</span><b>${esc(dmy(r.maturityDate) || "On Demand")}</b></div><div class="it"><span>4. Rate of interest per annum</span><b>${r.ratePa}% per annum</b></div><div class="it"><span>5. Nature and particulars of security <small>(weight, estimated value etc.)</small></span><b>${esc(r.securityDetails || "Nil")} | Promissory Note No.: ${esc(r.promissoryNoteNo || "-")}</b></div><div class="it"><span>6. Particular of documents if any</span><b>${esc(r.documentsParticulars || "-")} | Bill of Exchange No.: ${esc(r.billOfExchangeNo || "-")}</b></div><div class="it"><span>7. Any special condition on which the loan has been made</span><b>${esc(r.specialCondition || "-")}</b></div><div class="it"><span>8. Other connected information</span><b>${esc(r.otherInfo || "-")}</b></div><div style="text-align:right;margin-top:32px;font-weight:700">Signature of the Money-lender</div><div class="ln" style="margin-top:14px">I have received the copy of Form on date <span class="fl">${esc(dmy(r.loanDate))}</span></div><div style="margin-top:24px;font-weight:700">Signature of Debtor</div><div class="nb"><b>N. B. :-</b> If debtors address is changed please intimate us. otherwise the letter will be sent to the old address.</div></div>`; }).join("");
    printPureWhiteA4(`<style>@page{size:A4 portrait;margin:10mm}.f{background:${bg};color:#161616;font-family:Georgia,serif;padding:20px 24px;border:1.5px solid ${bc};page-break-after:always;min-height:262mm;box-sizing:border-box;font-size:13px;${ex}}.f:last-child{page-break-after:auto}.sub{text-align:center;text-decoration:underline;margin-bottom:6px}.tr{display:flex;justify-content:space-between;align-items:baseline;margin-bottom:12px}.tr h1{margin:0;font-size:25px}.ln{display:flex;gap:8px;margin:8px 0;align-items:baseline}.fl{flex:1;border-bottom:1px solid #222;padding:0 5px 1px;font-weight:700;min-height:16px}.rw{margin:8px 0}.it{display:flex;justify-content:space-between;gap:10px;margin:9px 0;border-bottom:1px dotted rgba(0,0,0,.3);padding-bottom:3px}.nb{margin-top:22px;padding-top:7px;border-top:1.5px solid #161616;font-size:12px}</style>${pgs}`);
    return;
  }
  if (t === "cash") {
    const es: Array<{ d: string; n: string; p: string; f: string; pg: string; cr: number; dr: number }> = [];
    for (const r of sel) {
      if (r.amount > 0) es.push({ d: r.loanDate, n: r.name, p: `Loan Advance (${r.promissoryNoteNo || "PN"})`, f: r.ledgerFolio, pg: r.cashBookPageOut || "1", cr: 0, dr: r.amount });
      if (r.repayPrincipal > 0 || r.repayInterest > 0) es.push({ d: r.repayDate || r.loanDate, n: r.name, p: `Repayment (Prin: ₹${inr(r.repayPrincipal)}${r.repayInterest ? `, Int: ₹${inr(r.repayInterest)}` : ""})`, f: r.ledgerFolio, pg: r.cashBookPageIn || "1", cr: r.repayPrincipal + r.repayInterest, dr: 0 });
    }
    es.sort((a, b) => (a.d || "").localeCompare(b.d || ""));
    const tC = es.reduce((s, e) => s + e.cr, 0), tD = es.reduce((s, e) => s + e.dr, 0), bd = col ? "#2563eb" : "#000";
    printPureWhiteA4(`<style>@page{size:A4 portrait;margin:10mm}body{font-family:sans-serif;${ex}}table{width:100%;border-collapse:collapse;font-size:11px}th,td{border:1px solid ${bd};padding:5px}th{background:${col ? "#dbeafe" : "#eee"}}.n{text-align:right}</style><h2 style="text-align:center;margin:0 0 4px">CASH BOOK (रोख वही — Form No. 8 / Rule 17)</h2><div style="text-align:center;font-size:11px;margin-bottom:8px">${esc(cfg.lenderName || "-")} • Licence: ${esc(cfg.licenseNo || "-")} • निवडलेले: ${sel.length}</div><table><thead><tr><th>तारीख</th><th>पान</th><th>ग्राहक व तपशील</th><th>खाते क्र.</th><th>जमा (₹)</th><th>उधार (₹)</th></tr></thead><tbody>${es.map((e) => `<tr><td>${esc(dmy(e.d) || "-")}</td><td style="text-align:center">${esc(e.pg)}</td><td><b>${esc(e.n)}</b><br/><small>${esc(e.p)}</small></td><td style="text-align:center">${esc(e.f)}</td><td class="n">${e.cr ? inr(e.cr) + ".00" : "—"}</td><td class="n">${e.dr ? inr(e.dr) + ".00" : "—"}</td></tr>`).join("")}<tr style="font-weight:700;background:${col ? "#eff6ff" : "#eee"}"><td colspan="4" style="text-align:right">एकूण बेरीज</td><td class="n">₹${inr(tC)}.00</td><td class="n">₹${inr(tD)}.00</td></tr></tbody></table>`);
    return;
  }
  const bd = col ? "#0f766e" : "#000";
  printPureWhiteA4(`<style>@page{size:A4 portrait;margin:10mm}body{font-family:sans-serif;${ex}}.c{border:1.5px solid ${bd};padding:10px;margin-bottom:12px;page-break-inside:avoid}table{width:100%;border-collapse:collapse;font-size:11px;margin-top:5px}th,td{border:1px solid ${bd};padding:4px 5px}th{background:${col ? "#ccfbf1" : "#eee"}}.n{text-align:right}</style><h2 style="text-align:center;margin:0 0 8px">LEDGER BOOK (खातेवही — Form No. 9 / Rule 17)</h2>${sel.map((r) => `<div class="c"><div style="display:flex;justify-content:space-between;border-bottom:1px solid ${bd};padding-bottom:4px;font-size:12px"><b>Folio: ${esc(r.ledgerFolio)} • ${esc(r.name)}</b><span>तारीख: ${esc(dmy(r.loanDate) || "-")} • ${r.ratePa}% p.a.</span></div><div style="font-size:11px;margin-top:3px">पत्ता: ${esc(r.address || "-")} • PN: ${esc(r.promissoryNoteNo || "-")} • ${esc(r.loanType)}</div><table><thead><tr><th>तारीख</th><th>तपशील</th><th>मेलपान</th><th>उधार (₹)</th><th>जमा (₹)</th><th>शिल्लक (₹)</th></tr></thead><tbody><tr><td>${esc(dmy(r.loanDate) || "-")}</td><td>Loan Advanced</td><td style="text-align:center">${esc(r.cashBookPageOut || "1")}</td><td class="n">${inr(r.amount)}.00</td><td class="n">—</td><td class="n"><b>${inr(r.amount)}.00</b></td></tr>${(r.repayPrincipal > 0 || r.repayInterest > 0) ? `<tr><td>${esc(dmy(r.repayDate || r.loanDate) || "-")}</td><td>Repayment</td><td style="text-align:center">${esc(r.cashBookPageIn || "1")}</td><td class="n">—</td><td class="n">${inr(r.repayPrincipal)}.00</td><td class="n"><b>${inr(Math.max(0, r.amount - r.repayPrincipal))}.00</b></td></tr>` : ""}</tbody></table></div>`).join("")}`);
}

function openEditor(row: BookCustomerRow | null, onDone: () => void): void {
  const isNew = !row;
  const r: BookCustomerRow = row || {
    id: `m_${crypto.randomUUID().slice(0, 8)}`, source: "manual", name: "", address: "", mobile: "",
    loanDate: new Date().toISOString().slice(0, 10), amount: 0, ratePa: 12, repayDate: "", repayPrincipal: 0, repayInterest: 0,
    cashBookPageOut: "1", cashBookPageIn: "", ledgerFolio: "", formNo: "", businessType: "Non-Agriculture", loanType: "Un-Secured",
    maturityDate: "", securityDetails: "Nil (Un-Secured)", promissoryNoteNo: "", documentsParticulars: "Demand Promissory Note",
    billOfExchangeNo: "-", specialCondition: "Repayable on demand", otherInfo: "",
  };
  const inp = (id: string, lbl: string, val: string | number, type = "text") => `<div class="field-group"><label>${lbl}</label><input type="${type}" id="${id}" value="${esc(String(val ?? ""))}" /></div>`;
  openModal("bookRowEditModal", `<div class="row-between" style="margin-bottom:7px"><strong>${isNew ? "➕ नवीन मॅन्युअल नोंद" : `✏️ ${esc(r.name)}`}</strong><button type="button" class="xs" id="brX">✕</button></div><div class="grid-2">${inp("brName", "ग्राहकाचे नाव", r.name)}${inp("brLD", "कर्ज / PN तारीख", r.loanDate, "date")}</div>${inp("brAddr", "पत्ता (Address)", r.address)}<div class="grid-2">${inp("brAmt", "उधार रक्कम (₹)", r.amount, "number")}${inp("brRt", "व्याज (% p.a.)", r.ratePa, "number")}</div><div class="grid-2">${inp("brRP", "जमा मुद्दल (₹)", r.repayPrincipal, "number")}${inp("brRD", "जमा तारीख", r.repayDate, "date")}</div><div class="grid-2">${inp("brPO", "मेलपान उधार", r.cashBookPageOut)}${inp("brPI", "मेलपान जमा", r.cashBookPageIn)}</div><div class="grid-2">${inp("brFo", "खाते क्र. (Folio)", r.ledgerFolio)}${inp("brFn", "Form No. 10 क्र.", r.formNo)}</div><div class="grid-2"><div class="field-group"><label>व्यवसाय</label><select id="brBz"><option value="Non-Agriculture" ${r.businessType === "Non-Agriculture" ? "selected" : ""}>Non-Agriculture</option><option value="Agriculture" ${r.businessType === "Agriculture" ? "selected" : ""}>Agriculture</option></select></div><div class="field-group"><label>कर्ज प्रकार</label><select id="brLt"><option value="Un-Secured" ${r.loanType === "Un-Secured" ? "selected" : ""}>Un-Secured</option><option value="Secured" ${r.loanType === "Secured" ? "selected" : ""}>Secured</option></select></div></div><div class="grid-2">${inp("brPn", "Promissory Note No.", r.promissoryNoteNo)}${inp("brMt", "Maturity Date", r.maturityDate, "date")}</div>${inp("brSc", "Security Details", r.securityDetails)}<div class="grid-2">${inp("brDc", "Documents", r.documentsParticulars)}${inp("brBe", "Bill of Exchange No.", r.billOfExchangeNo)}</div>${inp("brCn", "Special Condition", r.specialCondition)}<div class="row" style="gap:8px;margin-top:8px"><button type="button" class="success" style="flex:1" id="brSv">💾 सेव्ह करा</button><button type="button" id="brNo">रद्द करा</button></div>`, {
    onAfterRender: (card) => {
      if (!card) return;
      const g = (id: string) => ((card.querySelector(`#${id}`) as HTMLInputElement | HTMLSelectElement)?.value || "").trim();
      card.querySelector("#brX")?.addEventListener("click", () => closeModal("bookRowEditModal"));
      card.querySelector("#brNo")?.addEventListener("click", () => closeModal("bookRowEditModal"));
      card.querySelector("#brSv")?.addEventListener("click", () => {
        if (!g("brName")) { showToast("ग्राहकाचे नाव आवश्यक आहे.", "err"); return; }
        const u: BookCustomerRow = { ...r, name: g("brName"), address: g("brAddr"), loanDate: g("brLD"), amount: Number(g("brAmt")) || 0, ratePa: Number(g("brRt")) || 12, repayPrincipal: Number(g("brRP")) || 0, repayDate: g("brRD"), cashBookPageOut: g("brPO"), cashBookPageIn: g("brPI"), ledgerFolio: g("brFo"), formNo: g("brFn"), businessType: g("brBz") === "Agriculture" ? "Agriculture" : "Non-Agriculture", loanType: g("brLt") === "Secured" ? "Secured" : "Un-Secured", promissoryNoteNo: g("brPn"), maturityDate: g("brMt"), securityDetails: g("brSc"), documentsParticulars: g("brDc"), billOfExchangeNo: g("brBe"), specialCondition: g("brCn") };
        if (isNew) { const ms = jGet<BookCustomerRow[]>(K_MAN, []); ms.push(u); jSet(K_MAN, ms); selIds.add(u.id); }
        else { const ov = jGet<Record<string, Partial<BookCustomerRow>>>(K_OVR, {}); ov[u.id] = u; jSet(K_OVR, ov); }
        rowsCache = null; closeModal("bookRowEditModal"); showToast("वहीची नोंद सेव्ह झाली", "ok"); onDone();
      });
    },
  });
}

function renderBooks(): void {
  if (!document.getElementById("books-pro-css")) { const st = document.createElement("style"); st.id = "books-pro-css"; st.textContent = BOOKS_CSS; document.head.appendChild(st); }
  let sh = document.getElementById("statutoryBooksWorkspace");
  const prevScroll = (sh?.querySelector(".bb") as HTMLElement | null)?.scrollTop || 0;
  if (!sh) { sh = document.createElement("div"); sh.id = "statutoryBooksWorkspace"; document.body.appendChild(sh); }
  const cfg = getCfg(), all = getAllRows(), ql = qStr.trim().toLowerCase();
  const vis = all.filter((r) => (!dFrom || !r.loanDate || r.loanDate >= dFrom) && (!dTo || !r.loanDate || r.loanDate <= dTo) && (!ql || `${r.name} ${r.loanDate} ${r.promissoryNoteNo} ${r.ledgerFolio}`.toLowerCase().includes(ql)));
  const sel = vis.filter((r) => selIds.has(r.id));
  const ds = dailyBalance(sel, cfg.openingBalance), inv = ds.length ? ds[ds.length - 1].bal : cfg.openingBalance;
  const tAdv = sel.reduce((s, r) => s + (Number(r.amount) || 0), 0), tRep = sel.reduce((s, r) => s + (Number(r.repayPrincipal) || 0), 0);
  sh.innerHTML = `<div class="bh"><button type="button" class="bn" id="bkX" style="background:rgba(255,255,255,.08);color:#fff;border:1px solid rgba(255,255,255,.14)">‹ मागे</button><strong style="font-size:.9rem">📚 वैधानिक वह्या (केसेस)</strong><div style="display:flex;gap:4px"><button type="button" class="bn" id="bkC" style="background:${mode === "color" ? "#db2777" : "rgba(255,255,255,.07)"};color:#fff;border:1px solid rgba(255,255,255,.16)">🎨 Color</button><button type="button" class="bn" id="bkB" style="background:${mode === "bw" ? "#f8fafc" : "rgba(255,255,255,.07)"};color:${mode === "bw" ? "#0a0c10" : "#cbd5e1"};border:1px solid rgba(255,255,255,.16)">⬛ B&W</button></div></div>
<div class="bt"><button type="button" class="btt ${tab === "cash" ? "a" : ""}" data-bt="cash">📒 Cash</button><button type="button" class="btt ${tab === "ledger" ? "a" : ""}" data-bt="ledger">📖 Ledger</button><button type="button" class="btt ${tab === "balance" ? "a" : ""}" data-bt="balance">⚖️ Balance</button><button type="button" class="btt ${tab === "form10" ? "a" : ""}" data-bt="form10">📄 Form 10</button></div>
<div class="bb">
<details class="bc"><summary style="cursor:pointer;font-size:.74rem;font-weight:700;color:#93c5fd">⚙️ सावकार प्रोफाइल, परवाना क्र. व मागील शिल्लक (${esc(cfg.licenseNo || "सेट करा")})</summary><div class="grid-2" style="margin-top:6px"><div class="field-group"><label style="font-size:.66rem">Money-lender नाव</label><input id="bkLN" value="${esc(cfg.lenderName)}" /></div><div class="field-group"><label style="font-size:.66rem">परवाना क्र.</label><input id="bkLC" value="${esc(cfg.licenseNo)}" /></div></div><div class="field-group"><label style="font-size:.66rem">पत्ता</label><input id="bkLA" value="${esc(cfg.lenderAddress)}" /></div><div class="grid-2"><div class="field-group"><label style="font-size:.66rem">मागील शिल्लक (₹)</label><input type="number" id="bkOB" value="${cfg.openingBalance}" /></div><div class="field-group"><label style="font-size:.66rem">सुरुवातीचे मेलपान</label><input type="number" id="bkSP" value="${cfg.startPageNo}" /></div></div><button type="button" class="success xs" id="bkSC" style="width:100%">💾 प्रोफाइल सेव्ह करा</button></details>
<div class="bc" style="display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap"><div style="font-size:.72rem">निवडलेले: <b style="color:#34d399">${sel.length}/${vis.length}</b><div style="font-size:.65rem;color:#94a3b8;margin-top:2px">उधार: <b style="color:#fff">₹${inr(tAdv)}</b> • जमा: <b style="color:#34d399">₹${inr(tRep)}</b> • बाकी: <b style="color:#60a5fa">₹${inr(inv)}</b></div></div><div style="display:flex;gap:5px"><button type="button" class="bn" id="bkAdd" style="background:rgba(59,130,246,.18);color:#93c5fd;border:1px solid rgba(96,165,250,.4)">➕ मॅन्युअल</button><button type="button" class="bn" id="bkPr" style="background:linear-gradient(135deg,#10b981,#059669);color:#fff;border:none">🖨️ PDF (${sel.length})</button></div></div>
<div style="display:grid;grid-template-columns:1fr 1fr;gap:5px;margin-bottom:5px"><input type="date" id="bkDF" value="${esc(dFrom)}" style="margin:0;padding:4px 7px;border-radius:9px;background:#141821;border:1px solid rgba(255,255,255,.12);color:#cbd5e1;font-size:.68rem" /><input type="date" id="bkDT" value="${esc(dTo)}" style="margin:0;padding:4px 7px;border-radius:9px;background:#141821;border:1px solid rgba(255,255,255,.12);color:#cbd5e1;font-size:.68rem" /></div>
<div style="display:flex;gap:5px;align-items:center;margin-bottom:7px"><input id="bkQ" value="${esc(qStr)}" placeholder="🔍 केस नाव, तारीख, खाते क्र. शोधा..." style="flex:1;min-width:0;margin:0;padding:6px 10px;border-radius:999px;background:#141821;border:1px solid rgba(255,255,255,.12);color:#fff;font-size:.73rem" /><button type="button" class="bn" id="bkAll" style="background:rgba(255,255,255,.08);color:#e2e8f0;border:1px solid rgba(255,255,255,.12)">सर्व</button><button type="button" class="bn" id="bkNon" style="background:rgba(255,255,255,.06);color:#94a3b8;border:1px solid rgba(255,255,255,.1)">काढा</button></div>
${vis.length ? vis.map((r) => { const s = selIds.has(r.id); return `<div class="br ${s ? "s" : ""}"><input type="checkbox" class="bk" data-bkc="${esc(r.id)}" ${s ? "checked" : ""} /><div style="flex:1;min-width:0"><div style="font-size:.8rem;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${esc(r.name)}</div><div style="font-size:.63rem;color:#94a3b8">📅 ${esc(dmy(r.loanDate) || "-")} • उधार: <b style="color:#fff">₹${inr(r.amount)}</b>${r.repayPrincipal ? ` • जमा: <b style="color:#34d399">₹${inr(r.repayPrincipal)}</b>` : ""} • पान:${esc(r.cashBookPageOut || "1")}</div></div><button type="button" class="bn" data-bkp="${esc(r.id)}" style="background:rgba(16,185,129,.16);color:#34d399;border:1px solid rgba(52,211,153,.4)">📄 PDF</button><button type="button" class="bn" data-bke="${esc(r.id)}" style="background:rgba(255,255,255,.07);color:#cbd5e1;border:1px solid rgba(255,255,255,.12)">✏️</button></div>`; }).join("") : `<div style="text-align:center;color:#94a3b8;padding:20px;font-size:.76rem">कोणतीही केस नोंद नाही. <b>➕ मॅन्युअल</b> ने जोडा.</div>`}
</div>`;
  const bb = sh.querySelector(".bb") as HTMLElement | null;
  if (bb && prevScroll > 0) bb.scrollTop = prevScroll;
  sh.querySelector("#bkX")?.addEventListener("click", () => sh?.remove());
  sh.querySelector("#bkC")?.addEventListener("click", () => { mode = "color"; renderBooks(); });
  sh.querySelector("#bkB")?.addEventListener("click", () => { mode = "bw"; renderBooks(); });
  sh.querySelectorAll("[data-bt]").forEach((b) => b.addEventListener("click", () => { tab = b.getAttribute("data-bt") as BookTab; renderBooks(); }));
  sh.querySelector("#bkSC")?.addEventListener("click", () => {
    const g = (id: string) => ((sh?.querySelector(`#${id}`) as HTMLInputElement)?.value || "").trim();
    jSet(K_CFG, { lenderName: g("bkLN"), lenderAddress: g("bkLA"), licenseNo: g("bkLC").toUpperCase(), openingBalance: Number(g("bkOB")) || 0, startPageNo: Math.max(1, Number(g("bkSP")) || 1) });
    rowsCache = null; showToast("प्रोफाइल सेव्ह झाले", "ok"); renderBooks();
  });
  sh.querySelector("#bkAdd")?.addEventListener("click", () => openEditor(null, renderBooks));
  sh.querySelector("#bkPr")?.addEventListener("click", () => printBook(tab, sel));
  sh.querySelector("#bkAll")?.addEventListener("click", () => { vis.forEach((r) => selIds.add(r.id)); renderBooks(); });
  sh.querySelector("#bkNon")?.addEventListener("click", () => { vis.forEach((r) => selIds.delete(r.id)); renderBooks(); });
  sh.querySelector("#bkDF")?.addEventListener("change", (e) => { dFrom = (e.target as HTMLInputElement).value; renderBooks(); });
  sh.querySelector("#bkDT")?.addEventListener("change", (e) => { dTo = (e.target as HTMLInputElement).value; renderBooks(); });
  const qi = sh.querySelector("#bkQ") as HTMLInputElement | null;
  qi?.addEventListener("input", () => {
    qStr = qi.value;
    if (searchTimer) window.clearTimeout(searchTimer);
    searchTimer = window.setTimeout(() => { renderBooks(); const el = document.querySelector("#bkQ") as HTMLInputElement | null; if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); } }, 120);
  });
  sh.querySelectorAll("[data-bkc]").forEach((c) => c.addEventListener("change", () => { const id = c.getAttribute("data-bkc") || ""; if ((c as HTMLInputElement).checked) selIds.add(id); else selIds.delete(id); renderBooks(); }));
  sh.querySelectorAll("[data-bkp]").forEach((b) => b.addEventListener("click", () => { const f = all.find((x) => x.id === b.getAttribute("data-bkp")); if (f) printBook(tab, [f]); }));
  sh.querySelectorAll("[data-bke]").forEach((b) => b.addEventListener("click", () => { const f = all.find((x) => x.id === b.getAttribute("data-bke")); if (f) openEditor(f, renderBooks); }));
}

export function openStatutoryBooksWorkspace(cases: CourtCase[] = [], initialTab: BookTab = "balance"): void {
  casesRef = cases; rowsCache = null; tab = initialTab; renderBooks();
}
