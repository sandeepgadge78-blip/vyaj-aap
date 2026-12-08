// Vyaj Hishob Vahi v4.0 - Multi-Language i18n Engine (मराठी / English / हिन्दी) (src-ts/core/i18n.ts)
// Layer: core (zero app imports)

const LANG_KEY = "vyaj_aap_lang_v1";

export type SupportedLangCode = "mr" | "en" | "hi";

export const SUPPORTED_LANGUAGES: Readonly<Record<SupportedLangCode, { code: SupportedLangCode; label: string }>> = Object.freeze({
  mr: { code: "mr", label: "मराठी" },
  en: { code: "en", label: "English" },
  hi: { code: "hi", label: "हिन्दी" }
});

const DICT: Record<SupportedLangCode, Record<string, string>> = {
  mr: {
    appTitle: "व्याज हिशोब वही",
    capitalCenter: "भांडवल व्यवस्थापन (Capital)",
    teamSecurity: "टीम, रोल्स, ब्रांच व सुरक्षा",
    loanProducts: "EMI, सोने गहाण, पिग्मी व गट कर्ज",
    kycCrm: "KYC, जामीनदार व ग्राहक पोर्टल",
    paymentsComms: "पेमेंट गेटवे, बँक इम्पोर्ट, WA/SMS व नोटीस",
    accountingNpa: "डबल-एंट्री अकाउंटिंग, P&L, Tally, NPA व ITR",
    cloudPlatform: "Firebase, Google Drive, Cloud व भाषा",
    bulkInterest: "मासिक व्याज आकारणी (Bulk)",
    smartNotes: "स्मार्ट नोंदी व करार",
    xlsxExport: "मल्टी-शीट Excel (.xlsx)",
    themeSwitch: "थीम बदला (4 Enterprise Themes)",
    demoSandbox: "Demo Sandbox Mode",
    close: "बंद",
    save: "सेव्ह करा"
  },
  en: {
    appTitle: "Vyaj Hishob Vahi",
    capitalCenter: "Capital Management Center",
    teamSecurity: "Team, Roles, Branches & Security",
    loanProducts: "EMI, Gold Collateral, Pigmy & Group Loans",
    kycCrm: "KYC, Guarantors & Borrower Portal",
    paymentsComms: "Payment Links, Bank Import, WA/SMS & Notices",
    accountingNpa: "Double-Entry GL, P&L, Tally, NPA & ITR",
    cloudPlatform: "Firebase, Google Drive, Cloud & Language",
    bulkInterest: "Monthly Bulk Interest Inspection",
    smartNotes: "Smart Notes & Agreements",
    xlsxExport: "Multi-Sheet Excel (.xlsx)",
    themeSwitch: "Switch Theme (4 Enterprise Themes)",
    demoSandbox: "Demo Sandbox Mode",
    close: "Close",
    save: "Save"
  },
  hi: {
    appTitle: "ब्याज हिसाब बही",
    capitalCenter: "पूंजी प्रबंधन केंद्र (Capital)",
    teamSecurity: "टीम, रोल्स, ब्रांच और सुरक्षा",
    loanProducts: "EMI, गोल्ड लोन, पिग्मी और ग्रुप लोन",
    kycCrm: "KYC, गारंटर और ग्राहक पोर्टल",
    paymentsComms: "पेमेंट लिंक, बैंक इम्पोर्ट, WA/SMS और नोटिस",
    accountingNpa: "डबल-एंट्री अकाउंटिंग, P&L, Tally, NPA व ITR",
    cloudPlatform: "Firebase, Google Drive, Cloud और भाषा",
    bulkInterest: "मासिक ब्याज जांच (Bulk)",
    smartNotes: "स्मार्ट नोट्स और अनुबंध",
    xlsxExport: "मल्टी-शीट Excel (.xlsx)",
    themeSwitch: "थीम बदलें (4 Enterprise Themes)",
    demoSandbox: "Demo Sandbox Mode",
    close: "बंद करें",
    save: "सेव करें"
  }
};

export function getLanguage(): SupportedLangCode {
  try {
    const saved = localStorage.getItem(LANG_KEY) as SupportedLangCode | null;
    if (saved && SUPPORTED_LANGUAGES[saved]) return saved;
  } catch {}
  return "mr";
}

export function setLanguage(langCode: string): SupportedLangCode {
  const clean: SupportedLangCode = langCode === "en" || langCode === "hi" ? langCode : "mr";
  try {
    localStorage.setItem(LANG_KEY, clean);
  } catch {}
  if (typeof document !== "undefined" && document.documentElement) {
    document.documentElement.lang = clean;
  }
  return clean;
}

export function t(key: string, lang: SupportedLangCode = getLanguage()): string {
  const table = DICT[lang] || DICT.mr;
  return table[key] || DICT.mr[key] || key;
}
