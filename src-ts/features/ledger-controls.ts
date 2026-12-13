// व्याज Infinity X - रोजचा ताळमेळ, महिना बंद व बॅकअप सराव पुनर्प्राप्ती (src-ts/features/ledger-controls.ts)

import { getState, buildMonthReport } from "../core/store.js";
import { getIstTodayIso, formatRupeesInr, toPaise } from "../core/ledger-v16.js";
import { closeMonth, readMonthlyArchive } from "../data/month-control.js";
import { correctReceipt, reconcileDay } from "../data/receipt-book.js";
import { addCashbookEntry } from "../data/cashbook-repo.js";
import { checkImageDigest, countCashbookEntries, openSnapshot, getLocalSnapshots, loadLatestCloudBackup, decryptBackupPayload, verifyBackupPayload } from "../data/backup-vault.js";
import { readAccountImage, localAccountImage, unpack } from "../data/account-image.js";
import { esc, openModal, closeModal, openConfirmDialog, openPromptDialog, showToast, printPureWhiteA4 } from "../ui/dom-utils.js";

const money = (n: number): string => formatRupeesInr(n);
const button = (id: string, text: string): string => `<button type="button" class="sm" id="${id}">${text}</button>`;
const header = (title: string, id: string): string => `<div class="modal-head"><h3>${title}</h3>${button(id, "बंद")}</div>`;
const rows = (values: Array<Array<unknown>>): string =>
  values.map((v) => "<tr>" + v.map((cell) => "<td>" + esc(String(cell ?? "")) + "</td>").join("") + "</tr>").join("");

function table(columns: string[], values: Array<Array<unknown>>): string {
  return `<div style="overflow:auto"><table><thead><tr>${columns.map((c) => "<th>" + esc(c) + "</th>").join("")}</tr></thead><tbody>${rows(values)}</tbody></table></div>`;
}

function receiptHtml(r: Record<string, any>): string {
  return `<h3>जमा पावती</h3><p>${esc(r.name)} · ${esc(r.date)} · ${esc(r.mode)}</p>
    <p>पावती क्रमांक <strong>${esc(r.id || "जुन्या नोंदीत उपलब्ध नाही")}</strong></p>
    <p>मूळ रक्कम ${money(r.amount)} · दुरुस्तीनंतर ${money(r.currentAmount ?? r.amount)}</p>
    ${r.balanceAfter !== undefined ? `<p>व्यवहारानंतरची बाकी ${money(r.balanceAfter)}</p>` : ""}
    ${r.reason ? `<p>${esc(r.reason)} · मूळ पावती ${esc(r.originalId || r.id)}</p>` : ""}
    ${r.corrections?.length ? table(["दुरुस्ती क्रमांक", "तारीख", "मूळ → सुधारित", "कारण", "नवीन बाकी"], r.corrections.map((c: any) => [c.id, String(c.date || "").slice(0, 10), money(c.previousAmount) + " → " + money(c.newAmount), c.reason, money(c.balanceAfter)])) : ""}`;
}

const toSignedPaise = (n: unknown): bigint => {
  const v = Number(n || 0);
  return Number.isFinite(v) && v < 0 ? -toPaise(-v) : toPaise(n as number | string);
};

export function openDailyLedger(date: string = getIstTodayIso()): void {
  const st = getState();
  const uid = st.user?.uid;
  if (!uid) return;
  const day = reconcileDay(st, date);
  const receiptRows = day.receipts.map((r: any, i: number) => {
    const linked = day.entries.filter((e: any) => e.receiptKey === r.key);
    const exact = linked.length === 1 && linked[0].mode === r.mode &&
      toPaise(linked[0].amount) * (linked[0].type === "out" ? -1n : 1n) === toSignedPaise(r.amount);
    return `<div class="meta-box"><strong>${esc(r.name)} · ${money(r.amount)}</strong> · ${esc(r.mode)}
      <div>${linked.length ? (exact ? "कॅशबुक जुळले" : "रक्कम / माध्यम तपासा") : "पावतीशी जोडलेली कॅशबुक नोंद नाही"}</div>
      <button class="sm" data-receipt="${i}">पावती</button>
      ${!linked.length ? `<button class="sm" data-book="${i}">कॅशबुकमध्ये नोंद करा</button>` : ""}
      ${r.canCorrect ? `<button class="sm" data-correct="${i}">रक्कम दुरुस्त करा</button>` : ""}</div>`;
  }).join("");
  const independent = day.entries.filter((e: any) => !day.receipts.some((r: any) => r.key === e.receiptKey));
  openModal("dailyLedger", header("रोजचा ताळमेळ व पावत्या", "dayClose") +
    `<label>व्यवहाराची तारीख <input type="date" id="ledgerDay" value="${esc(date)}"></label>` +
    table(["माध्यम", "वसुली", "कॅशबुक जमा¹", "फरक"], day.totals.map((t: any) => [t.mode, money(t.collected), money(t.booked), money(t.difference)])) +
    "<small>¹ पावतीशी जोडलेले परतावे वजा केले आहेत. स्वतंत्र खर्च खाली दिसतात.</small><h4>पावत्या</h4>" +
    (receiptRows || "<p>या दिवशी वसुली नाही.</p>") + "<h4>स्वतंत्र कॅशबुक नोंदी</h4>" +
    table(["तपशील", "माध्यम", "प्रकार", "रक्कम"], independent.map((e: any) => [e.note, e.mode, e.type === "in" ? "जमा" : "खर्च", money(e.amount)])), {
    onAfterRender(card) {
      if (!card) return;
      const dayClose = card.querySelector("#dayClose") as HTMLElement | null;
      if (dayClose) dayClose.onclick = () => closeModal("dailyLedger");
      const ledgerDay = card.querySelector("#ledgerDay") as HTMLInputElement | null;
      if (ledgerDay) ledgerDay.onchange = (e) => {
        const val = (e.target as HTMLInputElement).value;
        if (val) openDailyLedger(val);
      };
      card.querySelectorAll("[data-receipt]").forEach((el) => {
        const b = el as HTMLButtonElement;
        b.onclick = () => {
          const html = receiptHtml(day.receipts[Number(b.dataset.receipt)]);
          openModal("ledgerReceipt", header("पावतीचे तपशील", "rcClose") + html + button("rcPrint", "प्रिंट / PDF"), {
            onAfterRender(c) {
              if (!c) return;
              const rcClose = c.querySelector("#rcClose") as HTMLElement | null;
              const rcPrint = c.querySelector("#rcPrint") as HTMLElement | null;
              if (rcClose) rcClose.onclick = () => closeModal("ledgerReceipt");
              if (rcPrint) rcPrint.onclick = () => printPureWhiteA4(html);
            }
          });
        };
      });
      card.querySelectorAll("[data-book]").forEach((el) => {
        const b = el as HTMLButtonElement;
        b.onclick = async () => {
          const r = day.receipts[Number(b.dataset.book)];
          if (!await openConfirmDialog({ title: "कॅशबुक नोंद", message: "या पावतीसाठी कॅशबुकमध्ये नवीन नोंद करायची?", confirmText: "हो, नोंद करा" })) return;
          b.disabled = true;
          try {
            const result = await addCashbookEntry(uid, {
              date, mode: r.mode, note: r.name + " • " + (r.id || r.key),
              type: r.amount < 0 ? "out" : "in", amount: Math.abs(r.amount), receiptKey: r.key
            });
            showToast(result.status === "queued_offline" ? "ऑफलाइन रांगेत सेव्ह झाली." : "कॅशबुकमध्ये सेव्ह झाली.", "ok");
            openDailyLedger(date);
          } catch (e: any) {
            b.disabled = false;
            showToast(e?.message || "एरर आला", "err");
          }
        };
      });
      card.querySelectorAll("[data-correct]").forEach((el) => {
        const b = el as HTMLButtonElement;
        b.onclick = async () => {
          const r = day.receipts[Number(b.dataset.correct)];
          const revPr = await openPromptDialog({ title: "रक्कम दुरुस्ती", label: "योग्य एकूण जमा रक्कम (₹)", defaultValue: String(r.currentAmount), inputType: "number", min: "0", step: "0.01", confirmText: "पुढे चला" });
          if (!revPr) return;
          const reasonPr = await openPromptDialog({ title: "दुरुस्तीचे कारण", label: "दुरुस्तीचे कारण (फरक चालू महिन्यात नोंदवला जाईल)", placeholder: "उदा. टायपिंग चूक दुरुस्ती", confirmText: "दुरुस्त करा" });
          if (!reasonPr?.value?.trim()) return;
          b.disabled = true;
          try {
            const c = await correctReceipt(uid, r, revPr.value, reasonPr.value);
            showToast("दुरुस्ती " + c.id + " · नवीन बाकी " + money(c.balanceAfter), "ok");
            openDailyLedger(date);
          } catch (e: any) {
            b.disabled = false;
            showToast(e?.message || "एरर आला", "err");
          }
        };
      });
    }
  });
}

let statementReqSeq = 0;

export function openMonthStatement(ym: string = getState().activeYm): void {
  const uid = getState().user?.uid;
  if (!uid) return;
  const reqSeq = ++statementReqSeq;
  openModal("monthStatement", header("महिना बंद व स्टेटमेंट", "msClose") +
    `<label>महिना <input type="month" id="msYm" value="${esc(ym)}"></label><div id="msResult">स्टेटमेंट शोधत आहे…</div>`, {
    async onAfterRender(card) {
      if (!card) return;
      const msClose = card.querySelector("#msClose") as HTMLElement | null;
      const msYm = card.querySelector("#msYm") as HTMLInputElement | null;
      if (msClose) msClose.onclick = () => closeModal("monthStatement");
      if (msYm) msYm.onchange = (e) => {
        const val = (e.target as HTMLInputElement).value;
        if (val) openMonthStatement(val);
      };
      const out = card.querySelector("#msResult") as HTMLElement | null;
      if (!out) return;
      try {
        const saved = await readMonthlyArchive(uid, ym) as Record<string, any> | null;
        if (reqSeq !== statementReqSeq || (card.querySelector("#msYm") as HTMLInputElement | null)?.value !== ym) return;
        if (saved?.closed) {
          const sum = saved.summary || {};
          const recs = Array.isArray(saved.records) ? saved.records : [];
          const uds = Array.isArray(saved.udhaari) ? saved.udhaari : [];
          const cbs = Array.isArray(saved.cashbook) ? saved.cashbook : [];
          const report = `<h3>${esc(ym)} · बंद स्टेटमेंट</h3><p>बंद केल्याची वेळ ${esc(saved.archivedAt)} · मुद्दल ${money(sum.totalPrincipal || 0)} · एकूण बाकी ${money(sum.totalPending || 0)}</p>` +
            table(["ग्राहक", "मुद्दल", "व्याज", "जमा", "बाकी"], recs.map((r: any) => [r.name, money(r.principal), money(r.monthlyInterest), money(r.collectedInMonth), money(r.totalPayable)])) +
            "<h4>उधारी</h4>" + table(["नाव", "रक्कम", "परत", "बाकी"], uds.map((r: any) => [r.name, money(r.amount), money(r.paid), money(r.remaining)])) +
            "<h4>कॅशबुक</h4>" + table(["तारीख", "तपशील", "प्रकार", "रक्कम"], cbs.map((r: any) => [r.date, r.note, r.type, money(r.amount)]));
          out.innerHTML = report + button("msPrint", "प्रिंट / PDF");
          const msPrint = out.querySelector("#msPrint") as HTMLElement | null;
          if (msPrint) msPrint.onclick = () => printPureWhiteA4(report);
        } else {
          out.innerHTML = "<p>या महिन्याचे स्टेटमेंट जतन होईल. पुढील दुरुस्ती खुल्या महिन्यात स्वतंत्र नोंद म्हणून करा.</p>" + button("msLock", "महिना बंद करा");
          const msLock = out.querySelector("#msLock") as HTMLButtonElement | null;
          if (msLock) msLock.onclick = async (e) => {
            const btn = e.target as HTMLButtonElement;
            if (!await openConfirmDialog({ title: "महिना कायमचा बंद करा", message: ym + " चे स्टेटमेंट तपासून महिना कायमचा बंद करायचा? (बंद केल्यानंतर बदल करता येणार नाही.)", confirmText: "हो, बंद करा", danger: true })) return;
            btn.disabled = true;
            try {
              await closeMonth(uid, ym);
              openMonthStatement(ym);
            } catch (err: any) {
              btn.disabled = false;
              showToast(err?.message || "एरर आला", "err");
            }
          };
        }
      } catch (err: any) {
        if (reqSeq === statementReqSeq) out.textContent = err?.message || "एरर आला";
      }
    }
  });
}

export function inspectTrial(payload: Record<string, any>, ym: string): {
  stats: Array<string | number>;
  accounts: Array<[string | undefined, string, string, string]>;
  warnings: string[];
} {
  const check = verifyBackupPayload(payload);
  if (!check.valid) throw new Error(check.errors[0]);
  const report = buildMonthReport({ borrowers: unpack(check.cleanBorrowers) as any, udhaari: unpack(check.cleanUdhaari) as any }, ym);
  return {
    stats: [
      check.cleanBorrowers.length,
      check.cleanUdhaari.length,
      check.cleanCashbook || payload.cashbookChunks ? countCashbookEntries(payload) : "अज्ञात",
      Array.isArray(payload.documents) ? payload.documents.length : "अज्ञात",
      money(report.summary.totalPrincipal),
      money(report.summary.expectedInterest),
      money(report.summary.totalPending),
      money(report.udhaari.totalRemaining)
    ],
    accounts: report.rows.map(({ b, ledger }) => [b.name, money(ledger.principal), money(ledger.monthlyInterest), money(ledger.totalPayable)]),
    warnings: check.warnings
  };
}

export function openRestoreTrial(): void {
  const { user, activeYm } = getState();
  if (!user?.uid) return;
  const snaps = getLocalSnapshots();
  openModal("restoreTrial", header("बॅकअपची सराव पुनर्प्राप्ती", "trialClose") +
    `<p>प्रत तात्पुरत्या वहीत उघडून चालू वहीशी तुलना करा.</p><label>प्रत <select id="trialSource"><option value="file">फाइल</option><option value="cloud">ताजा Cloud बॅकअप</option>${snaps.map((s: any, i: number) => `<option value="${i}">स्थानिक प्रत ${i + 1} · ${esc(new Date(s.ts).toLocaleDateString())}</option>`).join("")}</select></label>
    <div id="trialFileBox"><input type="file" id="trialFile" accept=".json,.txt"><input id="trialPass" type="password" placeholder="Encrypted फाइलची Passkey"></div>
    <label>हिशोबाचा महिना <input type="month" id="trialYm" value="${esc(activeYm)}"></label>` + button("trialRun", "सराव वही उघडा") + '<div id="trialResult" aria-live="polite"></div>', {
    onAfterRender(card) {
      if (!card) return;
      const q = <T extends HTMLElement = HTMLElement>(id: string) => card.querySelector("#" + id) as T | null;
      const closeEl = q("trialClose");
      if (closeEl) closeEl.onclick = () => closeModal("restoreTrial");
      const srcEl = q<HTMLSelectElement>("trialSource");
      if (srcEl) srcEl.onchange = (e) => {
        const fb = q("trialFileBox");
        if (fb) fb.hidden = (e.target as HTMLSelectElement).value !== "file";
      };
      const runEl = q<HTMLButtonElement>("trialRun");
      if (runEl) runEl.onclick = async (e) => {
        const out = q("trialResult");
        const btn = e.target as HTMLButtonElement;
        if (!out) return;
        btn.disabled = true;
        out.textContent = "प्रत वाचत आहे…";
        try {
          const source = srcEl?.value || "file";
          const ym = q<HTMLInputElement>("trialYm")?.value || activeYm;
          let payload: any;
          if (source === "cloud") payload = await loadLatestCloudBackup(user.uid);
          else if (source === "file") {
            const f = q<HTMLInputElement>("trialFile")?.files?.[0];
            if (!f) throw new Error("फाइल निवडा.");
            const raw = await f.text();
            const parsed = JSON.parse(raw);
            payload = parsed.salt ? await decryptBackupPayload(raw, q<HTMLInputElement>("trialPass")?.value || "") : parsed;
          } else payload = await openSnapshot(user.uid, snaps[Number(source)]);
          if (payload.ownerUid && payload.ownerUid !== user.uid) throw new Error("ही प्रत दुसऱ्या खात्याची आहे.");
          await checkImageDigest(payload);
          const copy = inspectTrial(payload, ym);
          const live = navigator.onLine ? await readAccountImage(user.uid) : localAccountImage(user.uid);
          const current = inspectTrial(live, ym);
          const labels = ["ग्राहक", "उधारी नोंदी", "कॅशबुक नोंदी", "जोडलेली कागदपत्रे", "मुद्दल", "महिन्याचे व्याज", "व्याजासह देय बाकी", "उधारी बाकी"];
          out.innerHTML = table(["तपासणी", "सराव वही", "चालू वही"], labels.map((l, i) => [l, copy.stats[i], current.stats[i]])) +
            "<h4>सराव वहीतील ग्राहक</h4>" + table(["नाव", "मुद्दल", "व्याज", "बाकी"], copy.accounts) + copy.warnings.map((w) => "<p>" + esc(w) + "</p>").join("");
        } catch (err: any) {
          out.textContent = err?.message || "एरर आला";
        } finally {
          btn.disabled = false;
        }
      };
    }
  });
}
