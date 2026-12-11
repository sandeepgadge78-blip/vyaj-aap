import test from "node:test";
import assert from "node:assert/strict";

import { routeMarathiCommand } from "../src/features/vyaj-mitra/intent-router.js";
import { executeReadOnlyCommand } from "../src/features/vyaj-mitra/read-adapters.js";

const BORROWERS = [
  {
    id: "b1",
    name: "Ramesh Patil",
    mobile: "9820111222",
    principal: 50000,
    rate: 3,
    ratePeriod: "monthly",
    interestType: "reducing",
    startYm: "2025-10",
    loanDate: "2025-10-01",
    accountStatus: "active",
    docVersion: 5,
    paidMonths: { "2025-10": true }
  },
  {
    id: "b2",
    name: "प्रशांत भोसले",
    mobile: "9819555666",
    principal: 100000,
    rate: 2,
    ratePeriod: "monthly",
    interestType: "reducing",
    startYm: "2025-09",
    loanDate: "2025-09-01",
    accountStatus: "active",
    docVersion: 2,
    paidMonths: { "2025-09": true, "2025-10": true, "2025-11": true, "2025-12": true, "2026-01": true }
  }
];

const STATE = {
  borrowers: BORROWERS,
  activeYm: "2026-01",
  profile: { bizName: "व्याज हिशोब वही" },
  ui: { hideAmounts: false, isOnline: true, syncStatus: "Synced", pendingOfflineCount: 0 }
};

const REF_DATE = new Date(2026, 0, 15);

test("Heavy Roman Marathi spelling mistakes: open account + Nov 2025 Rs 500 jama", () => {
  const routed = routeMarathiCommand(
    "rmesh ptil cha acount opan kr ani novmber 2025 che 500 jma kr",
    BORROWERS,
    {},
    REF_DATE
  );
  assert.equal(routed.ok, true);
  assert.equal(routed.intent, "OPEN_AND_COLLECT_PAYMENT");
  assert.equal(routed.borrowerId, "b1");
  assert.equal(routed.targetYm, "2025-11");
  assert.equal(routed.amountPaise, 50000n);
  assert.equal(routed.requiresConfirmation, true);
});

test("Heavy Roman Marathi spelling mistakes: check pending months & year", () => {
  const routed = routeMarathiCommand(
    "rmesh ptil che kiti mhne bki ahe konty vrshatle",
    BORROWERS,
    {},
    REF_DATE
  );
  assert.equal(routed.intent, "CHECK_PENDING_MONTHS");
  assert.equal(routed.borrowerId, "b1");
  const res = executeReadOnlyCommand(routed, STATE, "2026-01-15");
  assert.equal(res.pendingMonthsReport?.totalPendingMonths, 3);
});

test("English with spelling mistakes: show pending months & balance", () => {
  const routed = routeMarathiCommand(
    "show ramesh patil panding mnths and balnce",
    BORROWERS,
    {},
    REF_DATE
  );
  assert.equal(routed.intent, "CHECK_PENDING_MONTHS");
  assert.equal(routed.borrowerId, "b1");
});

test("Typo call, WhatsApp reminder, and offline SMS commands", () => {
  const callR = routeMarathiCommand("prshant bhosle la col kr", BORROWERS, {}, REF_DATE);
  assert.equal(callR.intent, "CALL_BORROWER");
  assert.equal(callR.borrowerId, "b2");

  const waR = routeMarathiCommand("rmesh ptil la watsap rimaindr pathv", BORROWERS, {}, REF_DATE);
  assert.equal(waR.intent, "WHATSAPP_REMINDER");
  assert.equal(waR.borrowerId, "b1");

  const smsR = routeMarathiCommand("prshant la meseg pathv", BORROWERS, {}, REF_DATE);
  assert.equal(smsR.intent, "SMS_REMINDER");
  assert.equal(smsR.borrowerId, "b2");
});

test("Typo daily briefing, overdue list, duplicate audit, and backup status", () => {
  const brief = routeMarathiCommand("aajchi vasli stiti sng", BORROWERS, {}, REF_DATE);
  assert.equal(brief.intent, "DAILY_BRIEFING");

  const engBrief = routeMarathiCommand("todays dashbord statis", BORROWERS, {}, REF_DATE);
  assert.equal(engBrief.intent, "DAILY_BRIEFING");

  const overdue = routeMarathiCommand("3 mhne jast bki konache ahe list dkhav", BORROWERS, {}, REF_DATE);
  assert.equal(overdue.intent, "OVERDUE_LIST");
  assert.equal(overdue.minOverdueMonths, 3);

  const dup = routeMarathiCommand("dupliket entri chek kr", BORROWERS, {}, REF_DATE);
  assert.equal(dup.intent, "AUDIT_CHECK");

  const bkp = routeMarathiCommand("bekap ani synk stetus dkhav", BORROWERS, {}, REF_DATE);
  assert.equal(bkp.intent, "BACKUP_STATUS");
});

test("Typo udhari, settlement, specific month (disembar), and follow-up pronoun", () => {
  const udhari = routeMarathiCommand("rmesh ptil la 2 hjar udari de", BORROWERS, {}, REF_DATE);
  assert.equal(udhari.intent, "ADD_UDHARI_OR_LOAN");
  assert.equal(udhari.borrowerId, "b1");
  assert.equal(udhari.amountPaise, 200000n);

  const settle = routeMarathiCommand("rmesh ptil cha khate bnd kr setlmnt", BORROWERS, {}, REF_DATE);
  assert.equal(settle.intent, "FULL_SETTLEMENT");
  assert.equal(settle.borrowerId, "b1");

  const decSpec = routeMarathiCommand("rmesh ptil che disembar 2025 detels chek", BORROWERS, {}, REF_DATE);
  assert.equal(decSpec.intent, "CHECK_SPECIFIC_MONTH");
  assert.equal(decSpec.targetYm, "2025-12");

  const followUp = routeMarathiCommand(
    "call him",
    BORROWERS,
    { activeBorrowerId: "b1", activeBorrowerName: "Ramesh Patil" },
    REF_DATE
  );
  assert.equal(followUp.intent, "CALL_BORROWER");
  assert.equal(followUp.borrowerId, "b1");
  assert.equal(followUp.usedContextBorrower, true);
});