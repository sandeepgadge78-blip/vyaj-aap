"use strict";
const {AsyncLocalStorage} = require("node:async_hooks");
const {isDeepStrictEqual: equal} = require("node:util");
const {createHash} = require("node:crypto");
const {getFirestore,FieldValue,Timestamp} = require("firebase-admin/firestore");
const {HttpsError} = require("firebase-functions/v2/https");
const approval = require("./ai-approval");
const context = new AsyncLocalStorage();
const transforms = new WeakMap();
const mark = (sentinel, value) => { transforms.set(sentinel,value); return sentinel; };
const fields = {arrayUnion:(...items) => mark(FieldValue.arrayUnion(...items),{items}),
  delete:() => mark(FieldValue.delete(),{remove:true}), serverTimestamp:FieldValue.serverTimestamp};
class Replay extends Error { constructor(result) { super("Already committed"); this.result = result; } }
const month = /^\d{4}-(0[1-9]|1[0-2])$/;
const editFields = new Set(("name mobile principal originalPrincipal rate fixedMonthlyInterest interestType ratePeriod loanDate startYm interestDay guarantor jobType companyDept retirementDate lateFeePerDay note").split(" "));

function fail(message) { throw new HttpsError("failed-precondition",message); }
function segment(s) {
  if (typeof s !== "string" || !s || s.includes("/") || s === "." || s === ".." ||
      /^__.*__$/.test(s) || Buffer.byteLength(s) > 1500) fail("Invalid document ID");
  return s;
}

function projected(before, write) {
  if (write.kind === "delete") return null;
  const out = {...before};
  for (const [key,value] of Object.entries(write.data)) {
    const path = write.kind === "update" ? key.split(".") : [key];
    if (path.some(k => ["__proto__","constructor","prototype"].includes(k))) fail("Invalid field name");
    let obj = out;
    for (const part of path.slice(0,-1)) obj = obj[part] = {...obj[part]};
    const k = path.at(-1), transform = transforms.get(value);
    if (transform?.remove) delete obj[k];
    else if (transform?.items) {
      const list = [...(obj[k] || [])];
      for (const item of transform.items) if (!list.some(x => equal(x,item))) list.push(item);
      obj[k] = list;
    } else obj[k] = value;
  }
  return out;
}

function datesInMonth(rows, ym) {
  return (rows || []).filter(r => [r?.ym,r?.effectiveYm,r?.date,r?.ts].some(s=>typeof s === "string" && s.slice(0,7) === ym));
}
function validateClosed(kind, before, after, ym, modules) {
  const project = row => {
    if (!row) return null;
    if (kind === "cashbook") return datesInMonth(row.entries,ym);
    if (kind === "udhaari") {
      if ((row.givenYm || row.givenDate || "").slice(0,7) > ym) return null;
      const report = modules.store.buildMonthReport({borrowers:[],udhaari:[row]},ym).udhaari;
      return [report.totalGiven,report.totalReturned,report.totalRemaining,datesInMonth(row.payments,ym),
        datesInMonth(row.receiptCorrections,ym)];
    }
    if (row.isDeleted || row.startYm > ym) return null;
    const l = modules.finance.computeBorrowerLedger(row,ym);
    const maps = ["paidMonths","partialPayments","customCashPaid","customPastDues","manualDueCollected","extraIn","extraOut"];
    const histories = ["paymentHistory","receiptCorrections","extraPrincipals","principalReductions","principalAdjustments"];
    return [l.principalPaise,l.effectiveRate,l.monthlyInterestPaise,l.totalPayablePaise,l.collectedInMonthPaise,
      ...maps.map(k=>row[k]?.[ym]), ...histories.map(k=>datesInMonth(row[k],ym)),
      datesInMonth(row.v16AdvanceWallet?.transactions,ym)];
  };
  if (!equal(project(before),project(after))) fail(ym + " बंद आहे. दुरुस्ती खुल्या महिन्यात नोंदवा.");
}

function additions(before, after, kind, operation) {
  const field = kind === "borrowers" ? "paymentHistory" : "payments";
  const old = before?.[field] || [], next = after?.[field] || [];
  if (equal(old,next)) return [];
  const original = new Map(), added = [];
  for (const row of old) {
    const id = row?.txId || row?.id;
    if (id && original.has(id)) fail("Existing duplicate payment ID needs reconciliation");
    if (id) original.set(id,row);
  }
  const seen = new Set();
  for (const row of next) {
    const id = row?.txId || row?.id;
    if (!id) {
      if (!old.some(x=>equal(x,row))) fail("Missing payment ID");
      continue;
    }
    if (typeof id !== "string" || seen.has(id) || (row.id && row.txId && row.id !== row.txId))
      fail("Conflicting payment identity");
    seen.add(id);
    const prior = original.get(id);
    if (!prior) added.push(id);
    else if (!equal(prior,row) && operation !== "resetMonthPayment") fail("Original payment must be retained");
  }
  if (old.some(row => (row?.txId || row?.id) ? !seen.has(row.txId || row.id) : !next.some(x=>equal(x,row))))
    fail("Existing payment history would be lost");
  return added;
}

// Generate a cash movement from the committed domain record. The owner setting and
// cashbook are read in the same transaction as the payment, including offline replay.
async function linkedCash(native, root, name, args, kind, id, before, after, modules, addedIds = []) {
  const rowsToPost = [];
  let opt, type = "in";
  if (["collectMonthlyPayment", "payPastDueAmount"].includes(name) && kind === "borrowers") {
    const hist = Array.isArray(after.paymentHistory) ? after.paymentHistory : [];
    const targetIds = new Set(addedIds.length ? addedIds : []);
    const matched = targetIds.size
      ? hist.filter((r) => targetIds.has(r?.txId || r?.id))
      : (hist.length ? [hist.at(-1)] : []);
    rowsToPost.push(...matched);
    opt = name === "collectMonthlyPayment"
      ? (args[1]?.postCashbook ?? args[1]?.autoCashbook)
      : (args[2]?.postCashbook ?? args[2]?.autoCashbook);
  } else if (name === "collectUdhaariReturn" && kind === "udhaari") {
    const pays = Array.isArray(after.payments) ? after.payments : [];
    const targetIds = new Set(addedIds.length ? addedIds : []);
    const matched = targetIds.size
      ? pays.filter((r) => targetIds.has(r?.txId || r?.id))
      : (pays.length ? [pays.at(-1)] : []);
    rowsToPost.push(...matched);
    opt = args[3]?.postCashbook ?? args[3]?.autoCashbook;
  } else if (name === "topUpUdhaari" && kind === "udhaari") {
    const prevAdds = Array.isArray(before?.additions) ? before.additions : [];
    const prevAddIds = new Set(prevAdds.map((a) => a?.id).filter(Boolean));
    const afterAdds = Array.isArray(after.additions) ? after.additions : [];
    const newAdds = afterAdds.filter((a) => a?.id && !prevAddIds.has(a.id));
    if (newAdds.length) rowsToPost.push(...newAdds);
    else if (afterAdds.length) rowsToPost.push(afterAdds.at(-1));
    opt = args[2]?.postCashbook ?? args[2]?.autoCashbook;
    type = "out";
  } else if (name === "addUdhaari" && kind === "udhaari") {
    rowsToPost.push({ id: "add_" + id, amount: after.amount, date: after.givenDate, mode: after.givenMode });
    opt = args[0]?.postCashbook ?? args[0]?.autoCashbook;
    type = "out";
  } else if (name === "closeAccount" && kind === "borrowers") {
    const options = args[4] || {};
    if (!options.postCashbook && !options.autoCashbook) return [];
    opt = true;
    rowsToPost.push({
      id: options.txId || ("close_" + context.getStore().requestId),
      amount: after.settlement?.amount,
      date: options.date || after.settlement?.date,
      mode: options.mode || "Cash"
    });
  } else return [];

  const validRows = rowsToPost.filter((r) => r && r.mode !== "Advance Wallet" && modules.finance.toPaise(r.amount) > 0n);
  if (!validRows.length) return [];
  if (!(opt ?? (await native.get(root.collection("meta").doc("appSettings"))).get("autoCashbookLink"))) return [];

  const ref = root.collection("meta").doc("cashbook");
  const prior = (await native.get(ref)).data() || {};
  let entries = Array.isArray(prior.entries) ? [...prior.entries] : [];
  const shardWrites = new Map();
  const receiptPrefix = kind === "borrowers" ? "borrower" : (type === "out" ? "udhaari_out" : "udhaari");
  let legacyChanged = false;

  for (const row of validRows) {
    const rawDate = row.date?.toDate ? row.date.toDate().toISOString() : String(row.date || "");
    const day = rawDate.includes("T") ? modules.finance.getIstParts(new Date(rawDate)).isoDate : rawDate;
    if (!modules.finance.parseStrictDate(day).valid) fail("Invalid cash movement date");
    const rowId = String(row.txId || row.id || "");
    if (!rowId) continue;
    const receiptKey = [receiptPrefix, id, rowId].join("/");
    if (entries.some((e) => e.receiptKey === receiptKey)) continue;
    const ym = day.slice(0, 7);
    const entry = {
      id: createHash("sha256").update(receiptKey).digest("hex"),
      receiptKey,
      date: day,
      ym,
      amount: row.amount,
      type,
      mode: row.mode || "Cash",
      note: after.name || name,
      createdAt: Date.now()
    };
    entries = [entry, ...entries];
    legacyChanged = true;

    const shardRef = root.collection("cashbookChunks").doc(ym);
    if (!shardWrites.has(ym)) {
      const shardPrior = (await native.get(shardRef)).data() || {};
      shardWrites.set(ym, Array.isArray(shardPrior.entries) ? [...shardPrior.entries] : []);
    }
    const shardList = shardWrites.get(ym);
    if (!shardList.some((e) => e.receiptKey === receiptKey)) {
      shardWrites.set(ym, [entry, ...shardList]);
    }
  }

  const outWrites = [];
  if (legacyChanged) {
    outWrites.push({ kind: "set", ref, data: { entries, updatedAt: Date.now() }, options: { merge: true } });
    for (const [ym, shardList] of shardWrites.entries()) {
      outWrites.push({
        kind: "set",
        ref: root.collection("cashbookChunks").doc(ym),
        data: { ym, entries: shardList, updatedAt: Date.now() },
        options: { merge: true }
      });
    }
  }
  return outWrites;
}

async function checkedTransaction(fn) {
  const {uid,name,modules,requestId,fingerprint} = context.getStore(), db = getFirestore(), root = db.collection("users").doc(uid);
  return db.runTransaction(async native => {
    const command = root.collection("commandReceipts").doc(requestId);
    const previous = (await native.get(command)).data();
    if (previous) {
      if (previous.fingerprint !== fingerprint) fail("Command ID is bound to another request");
      throw new Replay(previous.result);
    }
    const {aiPlan, proof} = context.getStore();
    const grant = aiPlan ? await approval.verify(native, root, aiPlan, proof) : null;
    const writes = [], originals = new Map();
    const get = async ref => {
      const snap = await native.get(ref);
      originals.set(ref.path,snap.data());
      return snap;
    };
    const tx = {get,update:(ref,data)=>writes.push({kind:"update",ref,data}),
      set:(ref,data,options)=>writes.push({kind:"set",ref,data,options}),
      delete:ref=>writes.push({kind:"delete",ref})};
    const result = await fn(tx);
    if (aiPlan) {
      const receipt = writes.find(w => w.ref.path === root.path + "/borrowers/" + aiPlan.borrowerId + "/payments/" + requestId);
      const account = writes.find(w => w.ref.path === root.path + "/borrowers/" + aiPlan.borrowerId);
      if (!receipt || !account || !equal(account.data.touchedYms, aiPlan.touchedYms) ||
          result?.status !== "committed" || result.transfers?.length || receipt.data.txId !== requestId ||
          receipt.data.mode !== aiPlan.paymentMode || receipt.data.ym !== aiPlan.ledgerMonth ||
          receipt.data.createdAt !== new Date(aiPlan.createdAtMs).toISOString() ||
          String(modules.finance.toPaise(receipt.data.amount)) !== aiPlan.amountPaise)
        fail("Receipt or allocation mismatch");
      const applied = projected(originals.get(account.ref.path),account);
      const ledger = modules.finance.computeBorrowerLedger(applied,aiPlan.ledgerMonth,{asOfIso:aiPlan.asOfDate});
      const expected = aiPlan.projectedAfterSnapshot;
      if (applied.docVersion !== aiPlan.expectedDocVersion + 1 || !applied.paymentIds?.[requestId] ||
          String(ledger.principalPaise) !== expected.principal || String(ledger.monthlyInterestPaise) !== expected.interest ||
          String(ledger.paidThisMonthPaise) !== expected.paid || String(ledger.totalPayablePaise) !== expected.due)
        fail("Ledger result differs from the approved preview");
      receipt.data.planDigest = aiPlan.planDigest;
      receipt.data.aiSchema = 3;
    }
    if (!writes.length) return result;
    const archives = await native.get(root.collection("monthlyArchives").where("closed","==",true));
    const reservations = new Map();
    const pendingCashWrites = [];
    for (const w of writes) {
      if (!w.ref.path.startsWith(root.path + "/")) fail("Invalid account");
      const key = w.ref.path.slice(root.path.length + 1), [col,id] = key.split("/");
      if (key.split("/").length !== 2) continue; // Only the named recycle operation deletes attachments.
      if (!originals.has(w.ref.path)) await get(w.ref);
      const before = originals.get(w.ref.path) || null;
      if (col === "monthlyArchives" && before?.closed) fail("Statement is closed");
      const kind = (col === "meta" && id === "cashbook") || col === "cashbookChunks" ? "cashbook" : col;
      if (!["borrowers","udhaari","cashbook"].includes(kind)) continue;
      const after = projected(before,w);
      if (kind === "borrowers" && before && after) {
        for (const [period,lock] of Object.entries(before.v16InterestLocks || {})) {
          if (lock?.waivers?.length && name !== "waiveInterestAtRevision" && !equal(lock,after.v16InterestLocks?.[period]))
            fail("Preserve recorded interest waiver");
        }
      }
      if (name === "restoreFinancialRow" && after && before) {
        for (const field of ["versionHistory","followUps","receiptCorrections","extraPrincipals","principalReductions"]) {
          if (Array.isArray(before[field]) && !before[field].every(prior => after[field]?.some(row=>equal(row,prior))))
            fail("Restore would remove existing " + field);
        }
      }
      for (const snap of archives.docs) {
        if (!after && (snap.get("records") || []).some(r => r.id === id)) fail("Archived borrower must be retained");
        validateClosed(kind,before,after,snap.id,modules);
      }
      if (kind === "cashbook") continue;
      if (!after) {
        if (kind !== "borrowers" || name !== "permanentDeleteBorrower" || !before?.isDeleted) fail("Deletion denied");
        continue;
      }
      if (kind === "udhaari") {
        const total = modules.finance.toPaise(after.amount);
        const paid = modules.finance.toPaise(after.paidAmount ?? (after.status === "paid" ? after.amount : 0));
        if (paid < 0n || total < paid) fail("Invalid outstanding balance");
        if (before) {
          const priorPaid=modules.finance.toPaise(before.paidAmount ?? (before.status==="paid" ? before.amount : 0));
          const sum = rows=>(rows || []).reduce((n,r)=>n+modules.finance.toPaise(r?.amount),0n);
          if (paid-priorPaid !== sum(after.payments)-sum(before.payments)) fail("Repayment history and balance disagree");
        }
      }
      const addedIds = additions(before,after,kind,name);
      const cwList = await linkedCash(native,root,name,context.getStore().args,kind,id,before,after,modules,addedIds);
      if (cwList.length) pendingCashWrites.push(...cwList);
      for (const paymentId of addedIds) {
        const hash = createHash("sha256").update(paymentId).digest("hex");
        const ref = root.collection("transactionIds").doc(hash);
        if (reservations.has(hash) || (await native.get(ref)).exists) fail("Payment ID already used");
        reservations.set(hash,{ref,record:{paymentId,account:key,recordedAt:FieldValue.serverTimestamp()}});
      }
    }
    if (pendingCashWrites.length) writes.push(...pendingCashWrites);
    const revision = root.collection("meta").doc("ledgerRevision");
    if (!writes.some(w=>w.ref.path === revision.path))
      writes.push({kind:"set",ref:revision,data:{version:require("node:crypto").randomUUID()}});
    const managed = root.collection("meta").doc("managedLedger");
    if (!(await native.get(managed)).exists) native.create(managed,{since:FieldValue.serverTimestamp()});
    if (aiPlan && (Date.now() >= aiPlan.expiresAtMs || Date.now() - proof.authTime > 120000))
      fail("Approval expired");
    if (grant) native.delete(grant);
    for (const {ref,record} of reservations.values()) native.create(ref,record);
    for (const w of writes) {
      if (w.kind === "delete") native.delete(w.ref);
      else if (w.kind === "update") native.update(w.ref,w.data);
      else if (w.options) native.set(w.ref,w.data,w.options);
      else native.set(w.ref,w.data);
    }
    const created = ["addBorrower","addUdhaari"].includes(name) ? writes.find(w=>["borrowers","udhaari"].includes(w.ref.parent.id)) : null;
    const response = created ? created.ref.id : result ?? (name === "writeCashbook" ? {status:"committed"} : null);
    native.create(command,{fingerprint,result:JSON.parse(JSON.stringify(response,(_,v)=>typeof v === "bigint"?v.toString():v)),
      recordedAt:FieldValue.serverTimestamp()});
    native.create(root.collection("auditLogs").doc(),{action:name,by:uid,...(aiPlan ? {source:"ai-v3",planDigest:aiPlan.planDigest,txId:requestId} : {}),details:writes.filter(w=>w.ref.parent.id !== "meta").map(w=>w.ref.id).join(", "),ts:new Date().toISOString(),
      recordedAt:FieldValue.serverTimestamp()});
    return result;
  });
}

let loaded;
async function loadModules() {
  const auth = {get currentUser(){return context.getStore()?.user;}};
  const firestore = Object.assign(()=>({collection:k=>getFirestore().collection(k),runTransaction:checkedTransaction}),
    {FieldValue:fields,Timestamp});
  globalThis.__vyajServer = {sdk:{apps:[1],app:()=>({}),auth:()=>auth,firestore},state:()=>context.getStore()};
  const [borrowers,udhaari,receipts,cash,months,finance,store,vault,migration] = await Promise.all([
    import("../src/data/borrowers-repo.js"),import("../src/data/udhaari-repo.js"),import("../src/data/receipt-book.js"),
    import("../src/data/cashbook-repo.js"),import("../src/data/month-control.js"),import("../src/core/ledger-v16.js"),
    import("../src/core/store.js"),import("../src/data/backup-vault.js"),import("../src/data/migration-engine.js")
  ]);
  return {borrowers,udhaari,receipts,cash,months,finance,store,vault,migration,plan:await import("../src/data/ai-plan.js")};
}

const names = {
  borrowers:"addBorrower updateBorrower syncInterestToCurrentRate softDeleteBorrower restoreBorrower permanentDeleteBorrower closeAccount reopenAccount collectMonthlyPayment resetMonthPayment payPastDueAmount saveManualPastDue deleteManualPastDue addExtraPrincipal reducePrincipal saveHistoricalTerms toggleOptInCompound runOptInCompound creditAdvanceWallet applyAdvanceWalletToMonth",
  udhaari:"addUdhaari collectUdhaariReturn deleteUdhaari topUpUdhaari updateUdhaari convertUdhaariToBorrower", receipts:"correctReceipt correctReceiptAtRevision waiveInterestAtRevision", cash:"writeCashbook",
  months:"closeMonth", vault:"restoreFinancialRow saveMonthlyArchive", migration:"migrateBorrower"
};
const commands = new Map(Object.entries(names).flatMap(([group,methods])=>methods.split(" ").map(name=>[name,group])));

async function execute(request) {
  if (!request.auth?.uid) throw new HttpsError("unauthenticated","Sign in to use the ledger");
  const uid = segment(request.auth.uid);
  let {name,args,ym,requestId} = request.data || {};
  if (name === "verifyLegacyReceipt") {
    await approval.identify(request,uid);
    if (!Array.isArray(args) || args.length !== 2) fail("Invalid receipt lookup");
    return approval.legacyReceipt(uid,segment(args[0]),segment(args[1]));
  }
  let aiPlan, proof, approvedArgs;
  if (name === "prepareInterestV3" || name === "confirmInterestV3") {
    const preparing = name === "prepareInterestV3";
    const authTime = await approval.identify(request, uid);
    if (!Array.isArray(args) || args.length !== (preparing ? 2 : 4)) fail("Invalid approval");
    aiPlan = args[0];
    const device = args[1];
    if (!aiPlan || aiPlan.ownerId !== uid || typeof device !== "string" || !/^dev_[0-9a-f-]{36}$/.test(device) ||
        requestId !== aiPlan.planId || !/^[0-9a-f-]{36}$/.test(requestId) || !month.test(ym) || ym !== aiPlan.ledgerMonth)
      fail("Invalid proposal");
    segment(aiPlan.borrowerId);
    if (preparing) return approval.prepare(uid, aiPlan, device, authTime);
    if (aiPlan.planDigest !== args[2] || typeof args[3] !== "string" || !/^[0-9a-f-]{36}$/.test(args[3]) ||
        Date.now() - authTime > 120000) fail("Fresh owner approval required");
    proof = {device, authTime, nonce:args[3]};
    approvedArgs = args;
    const {rupees} = await import("../src/data/ai-plan.js");
    name = "collectMonthlyPayment";
    args = [{id:segment(aiPlan.borrowerId),docVersion:aiPlan.expectedDocVersion},
      {ym,txId:requestId,amount:rupees(aiPlan.amountPaise),mode:aiPlan.paymentMode,
        recordedAt:new Date(aiPlan.createdAtMs).toISOString()}];
  }
  const group = commands.get(name);
  if (!group || !Array.isArray(args) || !month.test(ym) || !/^[0-9a-f-]{36}$/.test(requestId)) fail("Invalid ledger operation");
  const modules = await (loaded ||= loadModules());
  const payload = aiPlan ? modules.plan.canonical(["confirmInterestV3",approvedArgs]) : JSON.stringify([name,args,ym]);
  const fingerprint = createHash("sha256").update(payload).digest("hex");
  if (["addBorrower","addUdhaari"].includes(name) && args[0]?._offlineDocId) segment(args[0]._offlineDocId);
  if (name === "updateBorrower" && (!args[1] || !Object.keys(args[1]).every(k => editFields.has(k))))
    fail("Unsupported borrower edit");
  if (name === "writeCashbook" && args[0]?.entry) {
    const e = args[0].entry;
    segment(e.id);
    if (!modules.finance.parseStrictDate(e.date).valid || e.ym !== e.date.slice(0,7) ||
        !["in","out"].includes(e.type) || typeof e.amount !== "number" || !Number.isFinite(e.amount) ||
        modules.finance.toPaise(e.amount) <= 0n) fail("Invalid cashbook entry");
  }
  if (name === "waiveInterestAtRevision") segment(args[0]);
  if (name === "correctReceipt" || name === "correctReceiptAtRevision") segment(args[0]?.accountId);
  if (["borrowers","udhaari"].includes(group) && !["addBorrower","addUdhaari"].includes(name)) {
    const client = args[0], ref = getFirestore().collection("users").doc(uid).collection(group).doc(segment(client?.id));
    const snap = await ref.get();
    if (!snap.exists) fail("Account record is missing");
    args[0] = {...snap.data(),id:snap.id,docVersion:client.docVersion,updatedAt:client.updatedAt};
  }
  if (name === "closeMonth" && !month.test(args[0])) fail("Invalid month");
  return context.run({uid,user:{uid},aiPlan,proof,name,activeYm:ym,modules,requestId,fingerprint,args},async()=>{
    try {
      const result = await modules[group][name](uid,...args);
      return result === undefined ? null : JSON.parse(JSON.stringify(result,(_,v)=>typeof v==="bigint"?v.toString():v));
    } catch (err) {
      if (err instanceof Replay) return err.result;
      if (err instanceof HttpsError) throw err;
      throw new HttpsError("failed-precondition",err.code === "VYAJ_CONFLICT" ? err.message : "Ledger operation declined: " + err.message);
    }
  });
}
module.exports = {execute};
