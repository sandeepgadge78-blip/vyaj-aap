// Vyaj Hishob Vahi v4.0 - Team Roles, Branches, Maker-Checker, Field Agent GPS/EOD & Session Security Center (src-ts/features/team-security-center.ts)
// Layer: features (no direct Firestore imports — routed through src/data/)
import { getState } from "../core/store.js";
import { ROLE_DEFINITIONS } from "../core/rbac-engine.js";
import { formatRupeesInr, getIstTodayIso, toPaise, paiseToRupees } from "../core/ledger-v16.js";
import { fetchTeamAndBranches, upsertTeamMember, upsertBranch, fetchApprovalQueue, submitMakerRequest, reviewMakerRequest, fetchAgentCollections, recordAgentFieldReceipt, settleAgentEodCash } from "../data/team-workflow-repo.js";
import { registerActiveSession, listActiveSessions, revokeDeviceSession, getDeviceInstanceId } from "../data/owner-lease.js";
import { fetchCloudConfig } from "../data/cloud-config-repo.js";
import { esc, fmtDateShort, openModal, closeModal, openConfirmDialog, showToast, printPureWhiteA4 } from "../ui/dom-utils.js";
import { svgIcon } from "../ui/icons.js";
export async function openTeamSecurityCenterModal(initialTab = "team") {
    const st = getState();
    const uid = st.user?.uid;
    if (!uid)
        return;
    let activeTab = initialTab;
    let members = [];
    let branches = [];
    let approvals = [];
    let agentRows = [];
    let sessions = [];
    let cloudCfg = null;
    let lastGps = null;
    const refreshData = async () => {
        try {
            const [tb, aq, ag, sess, cfg] = await Promise.all([
                fetchTeamAndBranches(uid),
                fetchApprovalQueue(uid),
                fetchAgentCollections(uid, getIstTodayIso()),
                listActiveSessions(uid),
                fetchCloudConfig(uid)
            ]);
            members = tb.members;
            branches = tb.branches;
            approvals = aq;
            agentRows = ag;
            sessions = sess;
            cloudCfg = cfg;
        }
        catch (err) {
            showToast("डेटा लोड चेतावणी: " + (err?.message || ""), "err");
        }
    };
    const renderInner = () => {
        const curSt = getState();
        const hide = Boolean(curSt.ui?.hideAmounts);
        const pendingCount = approvals.filter((a) => a.status === "pending_approval").length;
        const unsettledAgentRows = agentRows.filter((r) => !r.eodSettled);
        const unsettledCashSum = paiseToRupees(unsettledAgentRows.reduce((s, r) => s + toPaise(r.amount || 0), 0n));
        const curDeviceId = getDeviceInstanceId();
        let bodyHtml = "";
        if (activeTab === "team") {
            const roleOpts = Object.values(ROLE_DEFINITIONS)
                .map((r) => `<option value="${esc(r.id)}">${esc(r.labelMr)}</option>`)
                .join("");
            const branchOpts = [`<option value="HQ">HQ (मुख्य शाखा)</option>`]
                .concat(branches.map((br) => `<option value="${esc(br.id)}">${esc(br.name)}</option>`))
                .join("");
            const listHtml = members.length
                ? members.map((m) => {
                    const roleMeta = ROLE_DEFINITIONS[String(m.role || "")];
                    return `
              <div class="meta-box row-between" style="margin-bottom:5px;">
                <div>
                  <strong>${esc(m.name)}</strong> <span class="badge">${esc(roleMeta?.labelMr || m.role)}</span>
                  <div class="muted">${esc(m.email)} • शाखा: ${esc(m.branchId || "HQ")}${m.mobile ? ` • ${esc(m.mobile)}` : ""}</div>
                </div>
                <span class="badge paid">${m.active ? "सक्रिय" : "बंद"}</span>
              </div>
            `;
                }).join("")
                : `<div class="muted" style="padding:10px;text-align:center;">अजून कोणताही टीम सदस्य जोडलेला नाही. Owner, Manager, Accountant, Agent किंवा Viewer जोडा.</div>`;
            bodyHtml = `
        <form id="tsAddMemberForm" class="card-box">
          <div class="b-block-title">नवीन टीम सदस्य / रोल जोडा (RBAC)</div>
          <div class="grid-2" style="margin-bottom:6px;">
            <div class="field"><label>सदस्याचे नाव *</label><input id="tmName" type="text" required placeholder="उदा. संतोष शिंदे" /></div>
            <div class="field"><label>ईमेल *</label><input id="tmEmail" type="email" required placeholder="agent@example.com" /></div>
            <div class="field"><label>रोल (Role)</label><select id="tmRole">${roleOpts}</select></div>
            <div class="field"><label>शाखा (Branch)</label><select id="tmBranch">${branchOpts}</select></div>
            <div class="field"><label>मोबाईल</label><input id="tmMob" type="tel" placeholder="10 अंकी नंबर" /></div>
            <div class="field"><label>Firebase Auth UID (पर्यायी)</label><input id="tmUid" type="text" placeholder="नसल्यास रिकामे ठेवा" /></div>
          </div>
          <button type="submit" class="success" style="width:100%;">✅ सदस्य व रोल सेव्ह करा</button>
        </form>
        <div class="b-block-title">सक्रिय टीम सदस्य (${members.length})</div>
        ${listHtml}
      `;
        }
        else if (activeTab === "branches") {
            const brHtml = branches.length
                ? branches.map((br) => `
            <div class="meta-box row-between" style="margin-bottom:5px;">
              <div>
                <strong>${esc(br.name)}</strong> <span class="badge">${esc(br.id)}</span>
                <div class="muted">${esc(br.city || "-")} • मॅनेजर: ${esc(br.managerName || "-")}</div>
              </div>
              <span class="badge paid">सक्रिय</span>
            </div>
          `).join("")
                : `<div class="muted" style="padding:10px;text-align:center;">सध्या फक्त मुख्य शाखा (HQ) आहे. खालील फॉर्ममधून नवीन शाखा जोडा.</div>`;
            bodyHtml = `
        <form id="tsAddBranchForm" class="card-box">
          <div class="b-block-title">नवीन शाखा / Organization युनिट तयार करा</div>
          <div class="grid-2" style="margin-bottom:6px;">
            <div class="field"><label>शाखेचे नाव *</label><input id="brName" type="text" required placeholder="उदा. पुणे पश्चिम शाखा" /></div>
            <div class="field"><label>शहर / परिसर</label><input id="brCity" type="text" placeholder="उदा. पुणे" /></div>
            <div class="field"><label>शाखा कोड (ID)</label><input id="brId" type="text" placeholder="उदा. BR_PUNE" /></div>
            <div class="field"><label>शाखा मॅनेजर</label><input id="brMgr" type="text" placeholder="मॅनेजर नाव" /></div>
          </div>
          <button type="submit" class="success" style="width:100%;">✅ शाखा सेव्ह करा</button>
        </form>
        <div class="b-block-title">शाखांची यादी (${branches.length})</div>
        ${brHtml}
      `;
        }
        else if (activeTab === "maker") {
            const aqHtml = approvals.length
                ? approvals.map((a) => `
            <div class="meta-box" style="margin-bottom:6px;">
              <div class="row-between">
                <strong>${esc(a.targetName || a.actionType)} • ${formatRupeesInr(a.amount, hide)}</strong>
                <span class="badge ${a.status === "approved" ? "paid" : a.status === "rejected" ? "pending" : "partial"}">${esc(a.status)}</span>
              </div>
              <div class="muted">एजंट: ${esc(a.makerName)} (${esc(a.branchId)}) • ${esc(fmtDateShort(a.createdAt))}${a.gps ? ` • GPS: ${a.gps.lat.toFixed(4)}, ${a.gps.lng.toFixed(4)}` : ""}</div>
              ${a.status === "pending_approval" ? `
                <div class="row" style="margin-top:6px;">
                  <button type="button" class="xs success" data-mc-ok="${esc(a.id)}">✓ मंजूर करा (Approve)</button>
                  <button type="button" class="xs danger" data-mc-no="${esc(a.id)}">✕ नाकारा (Reject)</button>
                </div>
              ` : `<div class="muted" style="margin-top:3px;">निर्णय: ${esc(a.reviewNote || a.status)}</div>`}
            </div>
          `).join("")
                : `<div class="muted" style="padding:10px;text-align:center;">मंजुरीसाठी कोणतीही प्रलंबित नोंद नाही.</div>`;
            bodyHtml = `
        <form id="tsMakerForm" class="card-box">
          <div class="b-block-title">Maker-Checker मंजुरीसाठी नोंद सबमिट करा</div>
          <div class="grid-2" style="margin-bottom:6px;">
            <div class="field"><label>प्रकार</label>
              <select id="mcType">
                <option value="FIELD_COLLECTION">फिल्ड वसुली (Field Collection)</option>
                <option value="LOAN_APPLICATION">नवीन कर्ज मंजुरी</option>
                <option value="UDHAARI_RETURN">उधारी परतफेड</option>
                <option value="EXPENSE_CLAIM">खर्च मंजुरी</option>
              </select>
            </div>
            <div class="field"><label>रक्कम (₹) *</label><input id="mcAmt" type="number" min="1" step="0.01" required /></div>
            <div class="field"><label>ग्राहक / खाते नाव *</label><input id="mcTarget" type="text" required placeholder="ग्राहकाचे नाव" /></div>
            <div class="field"><label>एजंट नाव</label><input id="mcMaker" type="text" value="${esc(curSt.profile?.ownerName || "Field Agent")}" /></div>
          </div>
          <button type="submit" class="warn" style="width:100%;">⏳ मॅनेजर मंजुरी रांगेत पाठवा</button>
        </form>
        <div class="b-block-title">मंजुरी रांग (प्रलंबित: ${pendingCount} / एकूण: ${approvals.length})</div>
        ${aqHtml}
      `;
        }
        else if (activeTab === "agent") {
            const agList = agentRows.length
                ? agentRows.map((r) => `
            <div class="meta-box row-between" style="margin-bottom:5px;">
              <div>
                <strong>${esc(r.borrowerName)} • ${formatRupeesInr(r.amount, hide)}</strong>
                <div class="muted">${esc(r.agentName)} • ${esc(r.mode)}${r.gps ? ` • 📍 ${r.gps.lat.toFixed(4)},${r.gps.lng.toFixed(4)}` : ""}</div>
              </div>
              <div class="row" style="gap:4px;">
                <span class="badge ${r.eodSettled ? "paid" : "partial"}">${r.eodSettled ? "जमा पूर्ण" : "एजंटकडे रोख"}</span>
                <button type="button" class="xs primary" data-fld-print="${esc(r.id)}">${svgIcon("printer", 11)}</button>
              </div>
            </div>
          `).join("")
                : `<div class="muted" style="padding:10px;text-align:center;">आजची कोणतीही फिल्ड एजंट पावती नाही.</div>`;
            bodyHtml = `
        <div class="meta-box row-between" style="margin-bottom:8px;">
          <div>
            <div class="muted">आजचा प्रलंबित एजंट रोख हिशोब (${unsettledAgentRows.length} पावत्या)</div>
            <strong class="gold-text">${formatRupeesInr(unsettledCashSum, hide)}</strong>
          </div>
          ${unsettledAgentRows.length ? `<button type="button" id="tsEodSettleBtn" class="sm success">✅ दिवसाअखेर रोख जमा करा (EOD)</button>` : ""}
        </div>
        <form id="tsAgentForm" class="card-box">
          <div class="b-block-title">फिल्ड एजंट पावती + GPS लोकेशन नोंद</div>
          <div class="grid-2" style="margin-bottom:6px;">
            <div class="field"><label>ग्राहकाचे नाव *</label><input id="agBor" type="text" required /></div>
            <div class="field"><label>वसुली रक्कम (₹) *</label><input id="agAmt" type="number" min="1" step="0.01" required /></div>
            <div class="field"><label>एजंट नाव</label><input id="agName" type="text" value="${esc(curSt.profile?.ownerName || "Field Agent")}" /></div>
            <div class="field"><label>माध्यम</label><select id="agMode"><option value="Cash">Cash</option><option value="UPI">UPI</option></select></div>
          </div>
          <div class="row-between" style="margin-bottom:6px;">
            <span class="muted" id="agGpsStatus">${lastGps ? `📍 GPS कॅप्चर: ${lastGps.lat.toFixed(5)}, ${lastGps.lng.toFixed(5)}` : "📍 GPS लोकेशन अद्याप घेतलेले नाही"}</span>
            <button type="button" id="agGpsBtn" class="xs teal">📍 GPS घ्या</button>
          </div>
          <button type="submit" class="success" style="width:100%;">🧾 फिल्ड पावती तयार करा</button>
        </form>
        <div class="b-block-title">आजच्या फिल्ड पावत्या (${agentRows.length})</div>
        ${agList}
      `;
        }
        else {
            const sessHtml = sessions.length
                ? sessions.map((s) => `
            <div class="meta-box row-between" style="margin-bottom:5px;">
              <div>
                <strong>${s.deviceId === curDeviceId ? "📱 हेच डिव्हाइस (Current)" : "💻 इतर डिव्हाइस"}</strong>
                <span class="badge ${s.revoked ? "pending" : "paid"}">${s.revoked ? "Revoked" : "Active"}</span>
                <div class="muted">${esc(s.platform || "Web")} • शेवटचे सक्रिय: ${esc(fmtDateShort(s.lastSeenAt))}</div>
              </div>
              ${!s.revoked && s.deviceId !== curDeviceId ? `<button type="button" class="xs danger" data-rev-sess="${esc(s.deviceId)}">बंद करा</button>` : ""}
            </div>
          `).join("")
                : `<div class="muted">कोणतेही नोंदवलेले सेशन नाही.</div>`;
            bodyHtml = `
        <div class="card-box">
          <div class="b-block-title">लॉगिन सुरक्षा, MFA/OTP व Firebase App Check</div>
          <div class="meta-box" style="margin-bottom:6px;">
            <div><strong>Firebase Auth MFA / Phone OTP:</strong> Google Cloud Identity Platform सुरू केल्यावर Multi-Factor SMS OTP सक्रिय होते.</div>
            <div style="margin-top:4px;"><strong>Firebase App Check:</strong> ${cloudCfg?.firebaseAppCheckSiteKey ? "✅ Site Key कॉन्फिगर आहे" : "⚠️ अद्याप Site Key सेट नाही (Cloud Setup मध्ये जोडा)"}</div>
          </div>
          <button type="button" id="tsRegCurrDevBtn" class="sm teal" style="width:100%;">🔄 सध्याचे डिव्हाइस सेशन नोंदवा / अपडेट करा</button>
        </div>
        <div class="b-block-title">सक्रिय डिव्हाइस व सेशन्स (${sessions.length})</div>
        ${sessHtml}
      `;
        }
        openModal("teamSecurityModal", `
      <div class="modal-head">
        <h3>${svgIcon("users", 16)} टीम, रोल्स, ब्रांच व सुरक्षा केंद्र</h3>
        <button type="button" id="tsCloseBtn" class="sm">✕ बंद</button>
      </div>
      <div class="pill-strip">
        <button type="button" class="pill-btn ${activeTab === "team" ? "active" : ""}" data-tstab="team">टीम (${members.length})</button>
        <button type="button" class="pill-btn ${activeTab === "branches" ? "active" : ""}" data-tstab="branches">शाखा (${branches.length})</button>
        <button type="button" class="pill-btn ${activeTab === "maker" ? "active" : ""}" data-tstab="maker">मंजुरी (${pendingCount})</button>
        <button type="button" class="pill-btn ${activeTab === "agent" ? "active" : ""}" data-tstab="agent">एजंट GPS</button>
        <button type="button" class="pill-btn ${activeTab === "security" ? "active" : ""}" data-tstab="security">डिव्हाइस सुरक्षा</button>
      </div>
      <div style="max-height:62vh;overflow-y:auto;">${bodyHtml}</div>
    `, {
            maxWidth: "580px",
            onAfterRender: (card) => {
                if (!card)
                    return;
                const valOf = (sel) => card.querySelector(sel)?.value || "";
                card.querySelector("#tsCloseBtn")?.addEventListener("click", () => closeModal("teamSecurityModal"));
                card.querySelectorAll("[data-tstab]").forEach((btn) => {
                    btn.addEventListener("click", () => {
                        activeTab = btn.getAttribute("data-tstab") || "team";
                        renderInner();
                    });
                });
                card.querySelector("#tsAddMemberForm")?.addEventListener("submit", async (ev) => {
                    ev.preventDefault();
                    try {
                        await upsertTeamMember(uid, {
                            name: valOf("#tmName"),
                            email: valOf("#tmEmail"),
                            role: valOf("#tmRole"),
                            branchId: valOf("#tmBranch"),
                            mobile: valOf("#tmMob"),
                            memberUid: valOf("#tmUid")
                        }, curSt.user?.email || "");
                        showToast("✅ टीम सदस्य व रोल सेव्ह झाला!", "ok");
                        await refreshData();
                        renderInner();
                    }
                    catch (err) {
                        showToast("❌ " + (err?.message || "एरर"), "err");
                    }
                });
                card.querySelector("#tsAddBranchForm")?.addEventListener("submit", async (ev) => {
                    ev.preventDefault();
                    try {
                        await upsertBranch(uid, {
                            id: valOf("#brId"),
                            name: valOf("#brName"),
                            city: valOf("#brCity"),
                            managerName: valOf("#brMgr")
                        }, curSt.user?.email || "");
                        showToast("✅ नवीन शाखा सेव्ह झाली!", "ok");
                        await refreshData();
                        renderInner();
                    }
                    catch (err) {
                        showToast("❌ " + (err?.message || "एरर"), "err");
                    }
                });
                card.querySelector("#tsMakerForm")?.addEventListener("submit", async (ev) => {
                    ev.preventDefault();
                    try {
                        await submitMakerRequest(uid, {
                            actionType: valOf("#mcType"),
                            amount: Number(valOf("#mcAmt") || 0),
                            targetName: valOf("#mcTarget"),
                            makerName: valOf("#mcMaker"),
                            makerRole: "agent",
                            gps: lastGps
                        }, curSt.user?.email || "");
                        showToast("⏳ मंजुरीसाठी नोंद सबमिट झाली!", "ok");
                        await refreshData();
                        renderInner();
                    }
                    catch (err) {
                        showToast("❌ " + (err?.message || "एरर"), "err");
                    }
                });
                card.querySelectorAll("[data-mc-ok],[data-mc-no]").forEach((btn) => {
                    btn.addEventListener("click", async () => {
                        const isOk = btn.hasAttribute("data-mc-ok");
                        const id = btn.getAttribute(isOk ? "data-mc-ok" : "data-mc-no") || "";
                        const selfMember = members.find((m) => m.memberUid === uid || (curSt.user?.email && m.email === curSt.user.email.toLowerCase()));
                        const resolvedRole = selfMember?.role ? String(selfMember.role) : "owner";
                        try {
                            await reviewMakerRequest(uid, id, {
                                decision: isOk ? "approved" : "rejected",
                                checkerRole: resolvedRole,
                                note: isOk ? "मॅनेजर/मालक मंजूर" : "नाकारले"
                            }, curSt.user?.email || "");
                            showToast(isOk ? "✅ नोंद मंजूर झाली!" : "नोंद नाकारली.", "ok");
                            await refreshData();
                            renderInner();
                        }
                        catch (err) {
                            showToast("❌ " + (err?.message || "एरर"), "err");
                        }
                    });
                });
                card.querySelector("#agGpsBtn")?.addEventListener("click", () => {
                    if (!navigator.geolocation) {
                        showToast("या ब्राउझरमध्ये GPS उपलब्ध नाही.", "err");
                        return;
                    }
                    navigator.geolocation.getCurrentPosition((pos) => {
                        lastGps = { lat: pos.coords.latitude, lng: pos.coords.longitude, accuracy: pos.coords.accuracy };
                        showToast("📍 GPS लोकेशन कॅप्चर झाले!", "ok");
                        renderInner();
                    }, (err) => showToast("GPS त्रुटी: " + err.message, "err"), { enableHighAccuracy: true, timeout: 8000 });
                });
                card.querySelector("#tsAgentForm")?.addEventListener("submit", async (ev) => {
                    ev.preventDefault();
                    try {
                        await recordAgentFieldReceipt(uid, {
                            borrowerName: valOf("#agBor"),
                            amount: Number(valOf("#agAmt") || 0),
                            agentName: valOf("#agName"),
                            mode: valOf("#agMode"),
                            gps: lastGps
                        }, curSt.user?.email || "");
                        showToast("🧾 फिल्ड पावती सेव्ह झाली!", "ok");
                        await refreshData();
                        renderInner();
                    }
                    catch (err) {
                        showToast("❌ " + (err?.message || "एरर"), "err");
                    }
                });
                card.querySelector("#tsEodSettleBtn")?.addEventListener("click", async () => {
                    const ok = await openConfirmDialog({
                        title: "दिवसाअखेर रोख हिशोब जमा?",
                        message: `${unsettledAgentRows.length} पावत्यांची एकूण रक्कम ₹${unsettledCashSum.toLocaleString("en-IN")} ऑफिसमध्ये जमा म्हणून नोंदवायची का?`,
                        confirmText: "हो, EOD पूर्ण करा"
                    });
                    if (!ok)
                        return;
                    try {
                        const cnt = await settleAgentEodCash(uid, unsettledAgentRows.map((x) => x.id), curSt.user?.email || "");
                        showToast(`✅ ${cnt} पावत्यांचा EOD रोख हिशोब पूर्ण झाला!`, "ok");
                        await refreshData();
                        renderInner();
                    }
                    catch (err) {
                        showToast("❌ " + (err?.message || "एरर"), "err");
                    }
                });
                card.querySelectorAll("[data-fld-print]").forEach((btn) => {
                    btn.addEventListener("click", () => {
                        const r = agentRows.find((x) => x.id === btn.getAttribute("data-fld-print"));
                        if (!r)
                            return;
                        printPureWhiteA4(`
              <div class="pw-head"><div><div class="pw-title">फिल्ड वसुली पावती (Agent Receipt)</div><div class="pw-sub">पावती क्र.: ${esc(r.id)} • दिनांक: ${esc(fmtDateShort(r.date))}</div></div></div>
              <div class="pw-kpi"><span>ग्राहक: ${esc(r.borrowerName)}</span><span>रक्कम: ₹${Number(r.amount).toLocaleString("en-IN")} (${esc(r.mode)})</span><span>एजंट: ${esc(r.agentName)}</span></div>
              ${r.gps ? `<div class="pw-sub">GPS Coordinates: ${r.gps.lat.toFixed(6)}, ${r.gps.lng.toFixed(6)}</div>` : ""}
            `);
                    });
                });
                card.querySelector("#tsRegCurrDevBtn")?.addEventListener("click", async () => {
                    try {
                        await registerActiveSession(uid, curSt.user?.email || "");
                        showToast("✅ सध्याचे डिव्हाइस सेशन अपडेट झाले!", "ok");
                        await refreshData();
                        renderInner();
                    }
                    catch (err) {
                        showToast("❌ " + (err?.message || "एरर"), "err");
                    }
                });
                card.querySelectorAll("[data-rev-sess]").forEach((btn) => {
                    btn.addEventListener("click", async () => {
                        const devId = btn.getAttribute("data-rev-sess") || "";
                        try {
                            await revokeDeviceSession(uid, devId, curSt.user?.email || "");
                            showToast("डिव्हाइस सेशन बंद केले.", "ok");
                            await refreshData();
                            renderInner();
                        }
                        catch (err) {
                            showToast("❌ " + (err?.message || "एरर"), "err");
                        }
                    });
                });
            }
        });
    };
    renderInner();
    await refreshData();
    renderInner();
}
