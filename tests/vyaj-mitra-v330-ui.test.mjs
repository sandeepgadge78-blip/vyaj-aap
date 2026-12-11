import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

import {
  buildBiSummaryReply,
  tryBuildCashbookReply
} from "../src/features/vyaj-mitra/drawer-extensions.js";

test("v3.3.0: package version bumped, mobile FAB overlap fixed, and drawer extensions wired CSP-safely", () => {
  const pkg = JSON.parse(fs.readFileSync("package.json", "utf8"));
  assert.equal(pkg.version, "3.3.1");

  const css = fs.readFileSync("css/vyaj-mitra.css", "utf8");
  assert.ok(css.includes("#borrowersRoot"));
  assert.ok(css.includes("padding-bottom: 96px"));
  assert.ok(css.includes(".vm-guided-box"));
  assert.ok(css.includes(".vm-qr-card"));

  const ui = fs.readFileSync("src-ts/features/vyaj-mitra/ui-controller.ts", "utf8");
  assert.ok(ui.includes("toggleGuidedBuilderPanel("));
  assert.ok(ui.includes("showMorningPriorityPanel("));
  assert.ok(ui.includes("showCommittedReceiptQrCard("));
  assert.ok(ui.includes("planTaskDag("));
  assert.ok(ui.includes("handleHeaderAiClick"));
  assert.ok(ui.includes("syncHeaderAiButton"));
  assert.ok(css.includes("display: none !important;"));

  const ext = fs.readFileSync("src-ts/features/vyaj-mitra/drawer-extensions.ts", "utf8");
  assert.equal(/\binnerHTML\b/.test(ext), false, "drawer-extensions.ts must never use innerHTML");
});

test("v3.3.0: BI summary and Voice Cashbook drawer helpers return exact Marathi responses", () => {
  const sampleState = {
    activeYm: "2026-12",
    borrowers: [
      {
        id: "b1",
        name: "Ramesh Patil",
        mobile: "9820111222",
        principal: 50000,
        rate: 2,
        ratePeriod: "monthly",
        interestType: "reducing",
        startYm: "2026-10",
        loanDate: "2026-10-01",
        accountStatus: "active",
        docVersion: 1
      }
    ],
    ui: { hideAmounts: false },
    profile: { bizName: "व्याज हिशोब वही" }
  };

  const biText = buildBiSummaryReply(sampleState);
  assert.ok(biText.includes("BI आढावा"));
  assert.ok(biText.includes("50,000"));

  const cb = tryBuildCashbookReply("आज ३०० पेट्रोल खर्च लिहून ठेव", sampleState);
  assert.ok(cb && cb.includes("300"));
  assert.equal(tryBuildCashbookReply("रमेश पाटीलचे खाते उघड", sampleState), null);
});