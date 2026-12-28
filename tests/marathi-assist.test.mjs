import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  hasLatinWords,
  hasDevanagari,
  preprocessMarathiAbbreviations,
  offlineMarathiFallback,
  shouldOfferMarathiAssist,
  fetchGoogleTransliterate
} from "../src/ui/marathi-assist.js";

test("Marathi Assist: detects English vs Devanagari cleanly", () => {
  assert.equal(hasLatinWords("Harshad Patel"), true);
  assert.equal(hasLatinWords("हर्षद पटेल"), false);
  assert.equal(hasLatinWords("400070"), false);
  assert.equal(hasDevanagari("हर्षद पटेल"), true);
  assert.equal(hasDevanagari("Harshad Patel"), false);
});

test("Marathi Assist: preprocesses Maharashtra address abbreviations accurately", () => {
  const out = preprocessMarathiAbbreviations("OFFICE NO.3, NOBLE CO.OP.HOU.SOCIETY, KURLA WEST");
  assert.match(out, /ऑफिस क्र\./);
  assert.match(out, /को-ऑप\. हाऊसिंग सोसायटी/);
  assert.match(out, /NOBLE/);
  assert.match(out, /KURLA WEST/);
});

test("Marathi Assist: offline fallback converts Maharashtra places & finance words", () => {
  const out = offlineMarathiFallback("Shiv Narayan Finance, Kurla West, Mumbai 400070");
  assert.match(out, /शिव/);
  assert.match(out, /नारायण/);
  assert.match(out, /फायनान्स/);
  assert.match(out, /कुर्ला/);
  assert.match(out, /पश्चिम/);
  assert.match(out, /मुंबई/);
  assert.match(out, /400070/);
});

test("Marathi Assist: skips technical fields (UPI/IFSC/PIN/number/date) and allows names/addresses", () => {
  const mk = (tag, props = {}) => ({
    tagName: tag,
    type: props.type || "text",
    id: props.id || "",
    name: props.name || "",
    disabled: Boolean(props.disabled),
    readOnly: Boolean(props.readOnly),
    getAttribute: (k) => (k === "placeholder" ? (props.placeholder || "") : (props[k] || null))
  });
  assert.equal(shouldOfferMarathiAssist(mk("INPUT", { id: "lpBorrowerName" })), true);
  assert.equal(shouldOfferMarathiAssist(mk("TEXTAREA", { id: "lpAddress" })), true);
  assert.equal(shouldOfferMarathiAssist(mk("INPUT", { id: "prUpi", placeholder: "name@okaxis" })), false);
  assert.equal(shouldOfferMarathiAssist(mk("INPUT", { id: "prIfsc" })), false);
  assert.equal(shouldOfferMarathiAssist(mk("INPUT", { id: "prMob", type: "tel" })), false);
  assert.equal(shouldOfferMarathiAssist(mk("INPUT", { id: "amt", type: "number" })), false);
  assert.equal(shouldOfferMarathiAssist(mk("INPUT", { id: "loanDate", type: "date" })), false);
  assert.equal(shouldOfferMarathiAssist(mk("INPUT", { id: "searchBox", placeholder: "search" })), false);
});

test("Marathi Assist: preserves commas and numbers across multi-segment Google transliteration", async () => {
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const q = new URL(String(url)).searchParams.get("text") || "";
    const map = { "Kurla West": ["कुर्ला वेस्ट", "कुरला वेस्ट"], "Mumbai": ["मुंबई"] };
    return { ok: true, json: async () => ["SUCCESS", [[q, map[q] || [q], []]]] };
  };
  try {
    const res = await fetchGoogleTransliterate("Kurla West, Mumbai 400070");
    assert.equal(res.source, "google");
    assert.equal(res.primary, "कुर्ला वेस्ट, मुंबई 400070");
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("Marathi Assist: index.html CSP allows Google Input Tools & MyMemory endpoints", () => {
  const html = fs.readFileSync(path.join(process.cwd(), "index.html"), "utf8");
  assert.match(html, /https:\/\/inputtools\.google\.com/);
  assert.match(html, /https:\/\/api\.mymemory\.translated\.net/);
});
