// Vyaj Hishob Vahi - Isolated Demo Sandbox Mode (Zero Production DB Writes) (src-ts/features/demo-sandbox.ts)
// Layer: features
import { getState, setState, isDemoSandboxActive as isStoreSandboxActive, setDemoSandboxActive } from "../core/store.js";
import { getIstCurrentYm, getIstTodayIso, prevYm } from "../core/ledger-v16.js";
import { startBorrowersSync, stopBorrowersSync } from "../data/borrowers-repo.js";
import { startUdhaariSync, stopUdhaariSync } from "../data/udhaari-repo.js";
import { pullUserMetaAndCashbook, stopCashbookSync } from "../data/cashbook-repo.js";
import { showToast } from "../ui/dom-utils.js";
let liveSnapshot = null;
export function isDemoSandboxActive() {
    return isStoreSandboxActive();
}
function buildDemoDataset() {
    const ym = getIstCurrentYm();
    const prev1 = prevYm(ym);
    const today = getIstTodayIso();
    return {
        borrowers: [
            {
                id: "demo_b1",
                name: "राजेश पाटील (Demo)",
                mobile: "9876543210",
                principal: 50000,
                originalPrincipal: 50000,
                v17OpeningPrincipal: 50000,
                rate: 2,
                ratePeriod: "monthly",
                interestType: "reducing",
                startYm: prev1,
                loanDate: `${prev1}-05`,
                accountStatus: "active",
                jobType: "business",
                guarantor: "सुरेश काळे",
                note: "डेमो नमुना खाते • वेळेवर हप्ता",
                paidMonths: { [prev1]: { amount: 1000, date: `${prev1}-06`, mode: "UPI" } },
                partialPayments: {},
                paymentHistory: [{ id: "demo_tx_1", txId: "demo_tx_1", ym: prev1, amount: 1000, mode: "UPI", date: `${prev1}-06` }],
                promiseList: [{ id: "dp1", date: today, amount: 1000, note: "आजचा डेमो वायदा", status: "pending" }]
            },
            {
                id: "demo_b2",
                name: "अजय देशमुख (Demo)",
                mobile: "9822011223",
                principal: 100000,
                originalPrincipal: 100000,
                v17OpeningPrincipal: 100000,
                rate: 3,
                ratePeriod: "monthly",
                interestType: "reducing",
                startYm: prev1,
                loanDate: `${prev1}-10`,
                accountStatus: "active",
                jobType: "private",
                note: "अर्धवट जमा डेमो खाते",
                paidMonths: {},
                partialPayments: { [ym]: 1500 },
                paymentHistory: [{ id: "demo_tx_2", txId: "demo_tx_2", ym, amount: 1500, mode: "Cash", date: today }]
            }
        ],
        udhaari: [
            {
                id: "demo_u1",
                name: "निखिल सावंत (Demo उधारी)",
                mobile: "9811122334",
                amount: 5000,
                originalAmount: 5000,
                paidAmount: 1500,
                status: "partial",
                givenDate: `${prev1}-15`,
                givenYm: prev1,
                promiseDate: today,
                note: "डेमो उधारी नोंद",
                payments: [{ id: "demo_up1", amount: 1500, ym, date: today, mode: "Cash" }]
            }
        ],
        cashbook: [
            { id: "demo_cb1", date: today, ym, type: "in", amount: 1500, mode: "Cash", note: "अजय देशमुख • डेमो जमा", createdAt: Date.now() }
        ]
    };
}
function renderSandboxBanner() {
    const existing = document.getElementById("vyajDemoSandboxBanner");
    if (!isStoreSandboxActive()) {
        existing?.remove();
        return;
    }
    if (existing)
        return;
    const bar = document.createElement("div");
    bar.id = "vyajDemoSandboxBanner";
    bar.style.cssText = "position:sticky;top:48px;z-index:44;background:#7c2d12;color:#ffedd5;padding:7px 10px;font-size:0.75rem;font-weight:800;display:flex;align-items:center;justify-content:space-between;gap:8px;border-bottom:1px solid #fb923c;";
    bar.innerHTML = `
    <span>🧪 Demo Sandbox Mode चालू आहे (तुमचा खरा डेटा १००% सुरक्षित आहे)</span>
    <button type="button" id="exitDemoSandboxBtn" class="xs danger">बाहेर पडा</button>
  `;
    document.body.prepend(bar);
    bar.querySelector("#exitDemoSandboxBtn")?.addEventListener("click", () => exitDemoSandbox());
}
export function enterDemoSandbox() {
    if (isStoreSandboxActive())
        return true;
    const st = getState();
    liveSnapshot = {
        uid: st.user?.uid || "",
        borrowers: st.borrowers,
        udhaari: st.udhaari,
        cashbook: st.cashbook,
        activeYm: st.activeYm
    };
    stopBorrowersSync();
    stopUdhaariSync();
    stopCashbookSync();
    setDemoSandboxActive(true);
    const demo = buildDemoDataset();
    setState({
        borrowers: demo.borrowers,
        udhaari: demo.udhaari,
        cashbook: demo.cashbook,
        activeYm: getIstCurrentYm()
    });
    renderSandboxBanner();
    showToast("🧪 Demo Sandbox Mode सुरू झाले! खऱ्या डेटाबेसवर कोणताही परिणाम होणार नाही.", "ok", 3200);
    return true;
}
export function exitDemoSandbox(opts = {}) {
    if (!isStoreSandboxActive()) {
        liveSnapshot = null;
        document.getElementById("vyajDemoSandboxBanner")?.remove();
        return false;
    }
    setDemoSandboxActive(false);
    const currentUid = getState().user?.uid || "";
    if (liveSnapshot && liveSnapshot.uid === currentUid) {
        setState({
            borrowers: liveSnapshot.borrowers,
            udhaari: liveSnapshot.udhaari,
            cashbook: liveSnapshot.cashbook,
            activeYm: liveSnapshot.activeYm
        });
    }
    liveSnapshot = null;
    renderSandboxBanner();
    if (currentUid) {
        startBorrowersSync(currentUid);
        startUdhaariSync(currentUid);
        void pullUserMetaAndCashbook(currentUid);
    }
    if (!opts.silent) {
        showToast("✅ तुमचे मूळ खाते पुन्हा लोड झाले.", "ok");
    }
    return true;
}
