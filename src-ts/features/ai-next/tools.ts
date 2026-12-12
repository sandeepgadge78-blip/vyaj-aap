// Closed catalogue. Manual targets only open an existing screen on a user gesture.
const catalogue = [
  ["C01", "payment.create", "नवीन व्याज जमा नोंद", "qpay"],
  ["C02", "payment.decrease", "जास्त नोंदवलेली जमा रक्कम कमी करा", "dailyLedger"],
  ["C03", "payment.increase", "कमी नोंदवलेली जमा रक्कम वाढवा", "dailyLedger"],
  ["C04", "payment.historical", "मागील महिने/वर्षांची जमा सुधारणा", "qpay"],
  ["C05", "interest.decrease", "बाकी व्याज समायोजन (कमी करा)", "preview"],
  ["C06", "interest.increase", "बाकी व्याज समायोजन (वाढवा)", "preview"],
  ["C07", "interest.waiver", "व्याज माफी (रोख जमा पासून वेगळी)", "account"],
  ["C08", "payment.transfer", "एका महिन्यातून दुसऱ्या महिन्यात जमा हस्तांतरण", "dailyLedger"],
  ["C09", "payment.advance", "अॅडव्हान्स जमा व पुढील महिना समायोजन", "account"],
  ["C10", "payment.multi_month", "अनेक महिन्यांची एकत्रित जमा विभागणी", "qpay"],
  ["C11", "payment.reverse", "मूळ व्यवहार ID वरून जमा रिव्हर्सल", "dailyLedger"],
  ["C12", "payment.date_correct", "प्रत्यक्ष तारीख व हिशोब महिना सुधारणा", "dailyLedger"],
  ["C13", "payment.mode_correct", "पैसे माध्यम सुधारणा (Cash / UPI / Bank)", "dailyLedger"],
  ["C14", "principal.decrease", "मुद्दल परतफेड नोंद", "account"],
  ["C15", "principal.increase", "वाढीव मुद्दल / उधारी नोंद", "account"],
  ["C16", "loan.rate_change", "प्रभावी तारखेपासून व्याजदर बदल", "account"],
  ["C17", "loan.settlement", "अर्धवट किंवा पूर्ण खाते सेटलमेंट", "account"],
  ["C18", "period.closed_compensate", "बंद महिन्यासाठी अधिकृत समायोजन नोंद", "dailyLedger"],
  ["C19", "account.manage", "ग्राहक व कर्ज खाते तयार/दुरुस्त करा", "account"],
  ["C20", "cashbook.daily_entry", "दिवस-नोंदी व कॅशबुक व्यवहार", "cashbook"],
  ["C21", "account.guarantor_promise", "जामीनदार व वचन तारीख व्यवस्थापन", "account"],
  ["C22", "period.month_close", "महिना/वार्षिक क्लोजिंग व पुनरुद्घाटन प्रिव्ह्यू", "statement"],
  ["C23", "reports.comms", "PDF/Excel अहवाल, पावती व कॉल/WhatsApp/SMS प्रिव्ह्यू", "analytics"],
  ["C24", "system.backup_sync", "बॅकअप आरोग्य, सिंक व सुरक्षित रिस्टोअर तपासणी", "backup"],
  ["C25", "dashboard.audit", "व्यवसाय डॅशबोर्ड, बाकी हिशोब व ऑडिट तपासणी", "audit"],
  ["C26", "app.navigate", "अ‍ॅपमधील कोणतीही स्क्रीन किंवा खाते उघडा", "usearch"],
  ["X03", "batch.collect", "एकाच वेळी अनेक ग्राहकांची बॅच वसुली", "qpay"],
  ["X04", "receipt.upi_qr", "ऑफलाइन मराठी पावती कार्ड व UPI QR", "account"],
  ["X05", "action.undo_reverse", "१-टॅप सुरक्षित रिव्हर्सल प्रिव्ह्यू", "dailyLedger"],
  ["X06", "recovery.priority_list", "सकाळची स्मार्ट प्राधान्य वसुली यादी", "recovery"],
  ["X07", "cashbook.voice_entry", "व्हॉइस कॅशबुक व दैनंदिन खर्च नोंद", "cashbook"],
] as const;
export type Screen = (typeof catalogue)[number][3] | "ocr" | "udhaari" | "guardian" | "new";
export const tools = Object.freeze(
  catalogue.map(([id, name, label, screen]) =>
    Object.freeze({
      id,
      name,
      label,
      screen,
      role: "owner",
      tap: true,
      execution: "manual",
    }),
  ),
);
export function lookup(name: string, uid: string, owner: string) {
  if (!uid || uid !== owner) return;
  return tools.find((tool) => tool.name === name);
}
