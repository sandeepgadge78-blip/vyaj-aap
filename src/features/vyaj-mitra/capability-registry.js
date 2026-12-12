// VYAJ MITRA AI X - Phase 2: Typed Allowlisted AI Capability Registry (F20 + C01-C26 + X03-X07)
// Enforces explicit allowlist, risk levels, schema fields, offline policy & demo/flag gates
export const CAPABILITY_REGISTRY = Object.freeze([
    // Payment Control (C01-C13)
    {
        code: "C01",
        toolId: "payment.create",
        titleMr: "नवीन व्याज जमा नोंद",
        category: "payment",
        riskLevel: "financial_write",
        offlinePolicy: "offline_queued",
        requiresConfirmation: true,
        requiresFreshAuth: true,
        requiresUserTap: false,
        requiredArgs: ["borrowerId", "ledgerMonth", "amountPaise", "paymentDate", "paymentMode"],
        featureFlag: "vyaj_mitra_core",
        screenTarget: "borrowers",
        auditRequired: true
    },
    {
        code: "C02",
        toolId: "payment.decrease",
        titleMr: "जास्त नोंदवलेली जमा रक्कम कमी करा",
        category: "payment",
        riskLevel: "financial_write",
        offlinePolicy: "online_required",
        requiresConfirmation: true,
        requiresFreshAuth: true,
        requiresUserTap: false,
        requiredArgs: ["borrowerId", "ledgerMonth", "amountPaise", "reason"],
        featureFlag: "vyaj_mitra_corrections",
        screenTarget: "borrowers",
        auditRequired: true
    },
    {
        code: "C03",
        toolId: "payment.increase",
        titleMr: "कमी नोंदवलेली जमा रक्कम वाढवा",
        category: "payment",
        riskLevel: "financial_write",
        offlinePolicy: "online_required",
        requiresConfirmation: true,
        requiresFreshAuth: true,
        requiresUserTap: false,
        requiredArgs: ["borrowerId", "ledgerMonth", "amountPaise", "reason"],
        featureFlag: "vyaj_mitra_corrections",
        screenTarget: "borrowers",
        auditRequired: true
    },
    {
        code: "C04",
        toolId: "payment.historical",
        titleMr: "मागील महिने/वर्षांची जमा सुधारणा",
        category: "payment",
        riskLevel: "financial_write",
        offlinePolicy: "offline_queued",
        requiresConfirmation: true,
        requiresFreshAuth: true,
        requiresUserTap: false,
        requiredArgs: ["borrowerId", "ledgerMonth", "amountPaise", "paymentDate"],
        featureFlag: "vyaj_mitra_corrections",
        screenTarget: "borrowers",
        auditRequired: true
    },
    {
        code: "C05",
        toolId: "interest.decrease",
        titleMr: "बाकी व्याज समायोजन (कमी करा)",
        category: "payment",
        riskLevel: "financial_write",
        offlinePolicy: "offline_queued",
        requiresConfirmation: true,
        requiresFreshAuth: true,
        requiresUserTap: false,
        requiredArgs: ["borrowerId", "ledgerMonth", "amountPaise", "reason"],
        featureFlag: "vyaj_mitra_corrections",
        screenTarget: "borrowers",
        auditRequired: true
    },
    {
        code: "C06",
        toolId: "interest.increase",
        titleMr: "बाकी व्याज समायोजन (वाढवा)",
        category: "payment",
        riskLevel: "financial_write",
        offlinePolicy: "offline_queued",
        requiresConfirmation: true,
        requiresFreshAuth: true,
        requiresUserTap: false,
        requiredArgs: ["borrowerId", "ledgerMonth", "amountPaise", "reason"],
        featureFlag: "vyaj_mitra_corrections",
        screenTarget: "borrowers",
        auditRequired: true
    },
    {
        code: "C07",
        toolId: "interest.waiver",
        titleMr: "व्याज माफी (रोख जमा पासून वेगळी)",
        category: "payment",
        riskLevel: "financial_write",
        offlinePolicy: "online_required",
        requiresConfirmation: true,
        requiresFreshAuth: true,
        requiresUserTap: false,
        requiredArgs: ["borrowerId", "ledgerMonth", "amountPaise", "reason"],
        featureFlag: "vyaj_mitra_corrections",
        screenTarget: "borrowers",
        auditRequired: true
    },
    {
        code: "C08",
        toolId: "payment.transfer",
        titleMr: "एका महिन्यातून दुसऱ्या महिन्यात जमा हस्तांतरण",
        category: "payment",
        riskLevel: "financial_write",
        offlinePolicy: "offline_queued",
        requiresConfirmation: true,
        requiresFreshAuth: true,
        requiresUserTap: false,
        requiredArgs: ["borrowerId", "fromLedgerMonth", "toLedgerMonth", "amountPaise"],
        featureFlag: "vyaj_mitra_corrections",
        screenTarget: "borrowers",
        auditRequired: true
    },
    {
        code: "C09",
        toolId: "payment.advance",
        titleMr: "अॅडव्हान्स जमा व पुढील महिना समायोजन",
        category: "payment",
        riskLevel: "financial_write",
        offlinePolicy: "offline_queued",
        requiresConfirmation: true,
        requiresFreshAuth: true,
        requiresUserTap: false,
        requiredArgs: ["borrowerId", "amountPaise", "paymentDate"],
        featureFlag: "vyaj_mitra_core",
        screenTarget: "borrowers",
        auditRequired: true
    },
    {
        code: "C10",
        toolId: "payment.multi_month",
        titleMr: "अनेक महिन्यांची एकत्रित जमा विभागणी",
        category: "payment",
        riskLevel: "financial_write",
        offlinePolicy: "offline_queued",
        requiresConfirmation: true,
        requiresFreshAuth: true,
        requiresUserTap: false,
        requiredArgs: ["borrowerId", "amountPaise", "paymentDate"],
        featureFlag: "vyaj_mitra_core",
        screenTarget: "borrowers",
        auditRequired: true
    },
    {
        code: "C11",
        toolId: "payment.reverse",
        titleMr: "मूळ व्यवहार ID वरून जमा रिव्हर्सल",
        category: "payment",
        riskLevel: "financial_write",
        offlinePolicy: "online_required",
        requiresConfirmation: true,
        requiresFreshAuth: true,
        requiresUserTap: false,
        requiredArgs: ["borrowerId", "targetTxId", "reason"],
        featureFlag: "vyaj_mitra_corrections",
        screenTarget: "borrowers",
        auditRequired: true
    },
    {
        code: "C12",
        toolId: "payment.date_correct",
        titleMr: "प्रत्यक्ष तारीख व हिशोब महिना सुधारणा",
        category: "payment",
        riskLevel: "financial_write",
        offlinePolicy: "offline_queued",
        requiresConfirmation: true,
        requiresFreshAuth: true,
        requiresUserTap: false,
        requiredArgs: ["borrowerId", "targetTxId", "paymentDate", "ledgerMonth"],
        featureFlag: "vyaj_mitra_corrections",
        screenTarget: "borrowers",
        auditRequired: true
    },
    {
        code: "C13",
        toolId: "payment.mode_correct",
        titleMr: "पैसे माध्यम सुधारणा (Cash / UPI / Bank)",
        category: "payment",
        riskLevel: "financial_write",
        offlinePolicy: "offline_queued",
        requiresConfirmation: true,
        requiresFreshAuth: true,
        requiresUserTap: false,
        requiredArgs: ["borrowerId", "targetTxId", "paymentMode"],
        featureFlag: "vyaj_mitra_corrections",
        screenTarget: "borrowers",
        auditRequired: true
    },
    // Principal, Rate, Settlement & Closed Period (C14-C18)
    {
        code: "C14",
        toolId: "principal.decrease",
        titleMr: "मुद्दल परतफेड नोंद",
        category: "principal_loan",
        riskLevel: "financial_write",
        offlinePolicy: "offline_queued",
        requiresConfirmation: true,
        requiresFreshAuth: true,
        requiresUserTap: false,
        requiredArgs: ["borrowerId", "amountPaise", "effectiveDate"],
        featureFlag: "vyaj_mitra_core",
        screenTarget: "borrowers",
        auditRequired: true
    },
    {
        code: "C15",
        toolId: "principal.increase",
        titleMr: "वाढीव मुद्दल / उधारी नोंद",
        category: "principal_loan",
        riskLevel: "financial_write",
        offlinePolicy: "offline_queued",
        requiresConfirmation: true,
        requiresFreshAuth: true,
        requiresUserTap: false,
        requiredArgs: ["borrowerId", "amountPaise", "effectiveDate"],
        featureFlag: "vyaj_mitra_core",
        screenTarget: "borrowers",
        auditRequired: true
    },
    {
        code: "C16",
        toolId: "loan.rate_change",
        titleMr: "प्रभावी तारखेपासून व्याजदर बदल",
        category: "principal_loan",
        riskLevel: "financial_write",
        offlinePolicy: "offline_queued",
        requiresConfirmation: true,
        requiresFreshAuth: true,
        requiresUserTap: false,
        requiredArgs: ["borrowerId", "newRate", "effectiveDate"],
        featureFlag: "vyaj_mitra_corrections",
        screenTarget: "borrowers",
        auditRequired: true
    },
    {
        code: "C17",
        toolId: "loan.settlement",
        titleMr: "अर्धवट किंवा पूर्ण खाते सेटलमेंट",
        category: "principal_loan",
        riskLevel: "critical_admin",
        offlinePolicy: "offline_queued",
        requiresConfirmation: true,
        requiresFreshAuth: true,
        requiresUserTap: false,
        requiredArgs: ["borrowerId", "amountPaise", "asOfDate"],
        featureFlag: "vyaj_mitra_core",
        screenTarget: "borrowers",
        auditRequired: true
    },
    {
        code: "C18",
        toolId: "period.closed_compensate",
        titleMr: "बंद महिन्यासाठी अधिकृत समायोजन नोंद",
        category: "principal_loan",
        riskLevel: "critical_admin",
        offlinePolicy: "online_required",
        requiresConfirmation: true,
        requiresFreshAuth: true,
        requiresUserTap: false,
        requiredArgs: ["borrowerId", "ledgerMonth", "amountPaise", "reason"],
        featureFlag: "vyaj_mitra_corrections",
        screenTarget: "month_activity",
        auditRequired: true
    },
    // Accounts, Daily Entries, Promises & Month Close (C19-C22)
    {
        code: "C19",
        toolId: "account.manage",
        titleMr: "ग्राहक व कर्ज खाते तयार/दुरुस्त करा",
        category: "account_ops",
        riskLevel: "financial_write",
        offlinePolicy: "offline_queued",
        requiresConfirmation: true,
        requiresFreshAuth: true,
        requiresUserTap: false,
        requiredArgs: ["borrowerName"],
        featureFlag: "vyaj_mitra_core",
        screenTarget: "borrowers",
        auditRequired: true
    },
    {
        code: "C20",
        toolId: "cashbook.daily_entry",
        titleMr: "दिवस-नोंदी व कॅशबुक व्यवहार",
        category: "account_ops",
        riskLevel: "financial_write",
        offlinePolicy: "offline_queued",
        requiresConfirmation: true,
        requiresFreshAuth: true,
        requiresUserTap: false,
        requiredArgs: ["entryType", "amountPaise", "entryDate", "note"],
        featureFlag: "vyaj_mitra_core",
        screenTarget: "cashbook",
        auditRequired: true
    },
    {
        code: "C21",
        toolId: "account.guarantor_promise",
        titleMr: "जामीनदार व वचन तारीख व्यवस्थापन",
        category: "account_ops",
        riskLevel: "low_write",
        offlinePolicy: "offline_queued",
        requiresConfirmation: true,
        requiresFreshAuth: true,
        requiresUserTap: false,
        requiredArgs: ["borrowerId", "promiseDate"],
        featureFlag: "vyaj_mitra_core",
        screenTarget: "borrowers",
        auditRequired: true
    },
    {
        code: "C22",
        toolId: "period.month_close",
        titleMr: "महिना/वार्षिक क्लोजिंग व पुनरुद्घाटन प्रिव्ह्यू",
        category: "account_ops",
        riskLevel: "critical_admin",
        offlinePolicy: "online_required",
        requiresConfirmation: true,
        requiresFreshAuth: true,
        requiresUserTap: false,
        requiredArgs: ["ledgerMonth"],
        featureFlag: "vyaj_mitra_admin",
        screenTarget: "month_activity",
        auditRequired: true
    },
    // Reports, Comms, Backup, Dashboard & Navigation (C23-C26)
    {
        code: "C23",
        toolId: "reports.comms",
        titleMr: "PDF/Excel अहवाल, पावती व कॉल/WhatsApp/SMS प्रिव्ह्यू",
        category: "reports_comms",
        riskLevel: "read",
        offlinePolicy: "offline_full",
        requiresConfirmation: false,
        requiresFreshAuth: false,
        requiresUserTap: true,
        requiredArgs: [],
        featureFlag: "vyaj_mitra_core",
        screenTarget: "reports",
        auditRequired: false
    },
    {
        code: "C24",
        toolId: "system.backup_sync",
        titleMr: "बॅकअप आरोग्य, सिंक व सुरक्षित रिस्टोअर तपासणी",
        category: "system_nav",
        riskLevel: "read",
        offlinePolicy: "offline_full",
        requiresConfirmation: false,
        requiresFreshAuth: false,
        requiresUserTap: false,
        requiredArgs: [],
        featureFlag: "vyaj_mitra_core",
        screenTarget: "backup",
        auditRequired: false
    },
    {
        code: "C25",
        toolId: "dashboard.audit",
        titleMr: "व्यवसाय डॅशबोर्ड, बाकी हिशोब व ऑडिट तपासणी",
        category: "system_nav",
        riskLevel: "read",
        offlinePolicy: "offline_full",
        requiresConfirmation: false,
        requiresFreshAuth: false,
        requiresUserTap: false,
        requiredArgs: [],
        featureFlag: "vyaj_mitra_core",
        screenTarget: "dashboard",
        auditRequired: false
    },
    {
        code: "C26",
        toolId: "app.navigate",
        titleMr: "अ‍ॅपमधील कोणतीही स्क्रीन किंवा खाते उघडा",
        category: "system_nav",
        riskLevel: "read",
        offlinePolicy: "offline_full",
        requiresConfirmation: false,
        requiresFreshAuth: false,
        requiresUserTap: false,
        requiredArgs: [],
        featureFlag: "vyaj_mitra_core",
        screenTarget: "home",
        auditRequired: false
    },
    // Ultra-Advanced Offline Addons (X03-X07)
    {
        code: "X03",
        toolId: "batch.collect",
        titleMr: "एकाच वेळी अनेक ग्राहकांची बॅच वसुली",
        category: "ultra_addon",
        riskLevel: "financial_write",
        offlinePolicy: "offline_queued",
        requiresConfirmation: true,
        requiresFreshAuth: true,
        requiresUserTap: false,
        requiredArgs: ["items"],
        featureFlag: "vyaj_mitra_batch",
        screenTarget: "borrowers",
        auditRequired: true
    },
    {
        code: "X04",
        toolId: "receipt.upi_qr",
        titleMr: "ऑफलाइन मराठी पावती कार्ड व UPI QR",
        category: "ultra_addon",
        riskLevel: "read",
        offlinePolicy: "offline_full",
        requiresConfirmation: false,
        requiresFreshAuth: false,
        requiresUserTap: true,
        requiredArgs: ["borrowerId"],
        featureFlag: "vyaj_mitra_core",
        screenTarget: "borrowers",
        auditRequired: false
    },
    {
        code: "X05",
        toolId: "action.undo_reverse",
        titleMr: "१-टॅप सुरक्षित रिव्हर्सल प्रिव्ह्यू",
        category: "ultra_addon",
        riskLevel: "financial_write",
        offlinePolicy: "offline_queued",
        requiresConfirmation: true,
        requiresFreshAuth: true,
        requiresUserTap: false,
        requiredArgs: ["borrowerId", "targetTxId"],
        featureFlag: "vyaj_mitra_corrections",
        screenTarget: "borrowers",
        auditRequired: true
    },
    {
        code: "X06",
        toolId: "recovery.priority_list",
        titleMr: "सकाळची स्मार्ट प्राधान्य वसुली यादी",
        category: "ultra_addon",
        riskLevel: "read",
        offlinePolicy: "offline_full",
        requiresConfirmation: false,
        requiresFreshAuth: false,
        requiresUserTap: false,
        requiredArgs: [],
        featureFlag: "vyaj_mitra_core",
        screenTarget: "dashboard",
        auditRequired: false
    },
    {
        code: "X07",
        toolId: "cashbook.voice_entry",
        titleMr: "व्हॉइस कॅशबुक व दैनंदिन खर्च नोंद",
        category: "ultra_addon",
        riskLevel: "financial_write",
        offlinePolicy: "offline_queued",
        requiresConfirmation: true,
        requiresFreshAuth: true,
        requiresUserTap: false,
        requiredArgs: ["amountPaise", "note"],
        featureFlag: "vyaj_mitra_core",
        screenTarget: "cashbook",
        auditRequired: true
    }
]);
const BY_TOOL_ID = new Map(CAPABILITY_REGISTRY.map((c) => [c.toolId, c]));
const BY_CODE = new Map(CAPABILITY_REGISTRY.map((c) => [c.code, c]));
export function getCapabilityByToolId(toolId) {
    return BY_TOOL_ID.get(String(toolId || "").trim()) ?? null;
}
export function getCapabilityByCode(code) {
    return BY_CODE.get(String(code || "").trim().toUpperCase()) ?? null;
}
export function listCapabilities(filter) {
    return CAPABILITY_REGISTRY.filter((cap) => {
        if (filter?.riskLevel && cap.riskLevel !== filter.riskLevel)
            return false;
        if (filter?.category && cap.category !== filter.category)
            return false;
        return true;
    });
}
export function validateToolInvocation(toolId, args, options = {}) {
    const cap = getCapabilityByToolId(toolId);
    if (!cap) {
        return {
            ok: false,
            capability: null,
            errorsMr: [`अज्ञात किंवा अनधिकृत टूल नाकारले गेले: ${toolId || "(रिकामे)"}`]
        };
    }
    const errorsMr = [];
    if (options.disabledFlags && options.disabledFlags.has(cap.featureFlag)) {
        errorsMr.push(`'${cap.titleMr}' ही सुविधा सध्या सेटिंग्ज/Kill-Switch मधून बंद आहे.`);
    }
    if (options.isDemoSandbox && cap.riskLevel !== "read") {
        errorsMr.push(`डेमो मोडमध्ये '${cap.titleMr}' सारखे आर्थिक बदल अनुमत नाहीत.`);
    }
    if (options.isOnline === false && cap.offlinePolicy === "online_required") {
        errorsMr.push(`'${cap.titleMr}' साठी ऑनलाइन कनेक्शन आवश्यक आहे.`);
    }
    for (const field of cap.requiredArgs) {
        const val = args[field];
        const isEmpty = val === undefined ||
            val === null ||
            (typeof val === "string" && val.trim().length === 0) ||
            (Array.isArray(val) && val.length === 0);
        if (isEmpty) {
            errorsMr.push(`आवश्यक माहिती गहाळ आहे: ${field}`);
        }
    }
    return {
        ok: errorsMr.length === 0,
        capability: cap,
        errorsMr
    };
}
export function getCoverageMatrixSummary() {
    let coreControlCount = 0;
    let ultraAddonCount = 0;
    let readOnlyCount = 0;
    let writeCount = 0;
    for (const cap of CAPABILITY_REGISTRY) {
        if (cap.code.startsWith("C"))
            coreControlCount += 1;
        else
            ultraAddonCount += 1;
        if (cap.riskLevel === "read")
            readOnlyCount += 1;
        else
            writeCount += 1;
    }
    return {
        totalCapabilities: CAPABILITY_REGISTRY.length,
        coreControlCount,
        ultraAddonCount,
        readOnlyCount,
        writeCount,
        codes: CAPABILITY_REGISTRY.map((c) => c.code)
    };
}
