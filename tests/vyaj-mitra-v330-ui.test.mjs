import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

import {
  buildBiSummaryReply,
  tryBuildCashbookReply
} from "../src/features/vyaj-mitra/drawer-extensions.js";

test("v3.3.0: package version bumped, mobile FAB overlap fixed, and drawer extensions wired CSP-safely", () => {
  const pkg = JSON.parse(fs.readFileSync("package.json", "utf8"));
  assert.equal(pkg.version, "3.4.0");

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
import {
  deleteChatSession,
  listChatSessions,
  loadLatestChatSession,
  saveChatSession
} from "../src/features/vyaj-mitra/chat-history-store.js";

test("v3.4.0: Gemini-style persistent chat history saves, reloads, switches, and deletes per UID without innerHTML", () => {
  const mem = new Map();
  const mockStorage = {
    getItem: (k) => (mem.has(k) ? mem.get(k) : null),
    setItem: (k, v) => { mem.set(k, v); }
  };

  const s1 = saveChatSession("uid_1", null, [
    { id: "u1", role: "user", text: "हर्षद पटेलचे ५०० जमा करा", ts: 1000 },
    { id: "a1", role: "assistant", text: "🧾 हर्षद पटेल — ₹500 जमा", ts: 1001 }
  ], mockStorage);
  assert.ok(s1 && s1.id);
  assert.ok(s1.title.includes("हर्षद पटेल"));

  const s2 = saveChatSession("uid_1", null, [
    { id: "u2", role: "user", text: "आजची स्थिती सांग", ts: 2000 }
  ], mockStorage);
  assert.ok(s2 && s2.id !== s1.id);

  const list = listChatSessions("uid_1", mockStorage);
  assert.equal(list.length, 2);
  assert.equal(loadLatestChatSession("uid_1", mockStorage)?.id, s2.id);

  const afterDel = deleteChatSession("uid_1", s2.id, mockStorage);
  assert.equal(afterDel.length, 1);
  assert.equal(afterDel[0].id, s1.id);

  const storeSrc = fs.readFileSync("src-ts/features/vyaj-mitra/chat-history-store.ts", "utf8");
  assert.equal(/\binnerHTML\b/.test(storeSrc), false, "chat-history-store.ts must never use innerHTML");

  const uiSrc = fs.readFileSync("src-ts/features/vyaj-mitra/ui-controller.ts", "utf8");
  assert.ok(uiSrc.includes("vyaj_mitra_tts_enabled_v2"));
  assert.ok(uiSrc.includes("function stopSpeaking("));
  assert.ok(uiSrc.includes("function buildConciseProposalReply("));
  assert.ok(uiSrc.includes("function toggleChatHistoryPanel("));
  assert.ok(uiSrc.includes("function startNewChatSession("));
});