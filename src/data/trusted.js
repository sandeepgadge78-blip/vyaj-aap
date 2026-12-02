import {auth,firebaseApp} from "../core/firebase.js";
import {getState} from "../core/store.js";

const paymentOptions = {collectMonthlyPayment:1, payPastDueAmount:1, collectUdhaariReturn:3,topUpUdhaari:2};
const accountCommands = new Set(("updateBorrower syncInterestToCurrentRate softDeleteBorrower restoreBorrower permanentDeleteBorrower closeAccount reopenAccount collectMonthlyPayment resetMonthPayment payPastDueAmount saveManualPastDue deleteManualPastDue addExtraPrincipal reducePrincipal saveHistoricalTerms toggleOptInCompound runOptInCompound creditAdvanceWallet applyAdvanceWalletToMonth collectUdhaariReturn deleteUdhaari topUpUdhaari updateUdhaari convertUdhaariToBorrower").split(" "));

export function protectedOperation(name, local) {
  return async function(uid,...args) {
    const index = paymentOptions[name];
    if (index !== undefined) args[index] = {...args[index],txId:args[index]?.txId || crypto.randomUUID()};
    const project = firebaseApp.options?.projectId;
    const user = auth.currentUser;
    // In-process domain tests use a database double. Emulator integration tests use ID tokens.
    if (globalThis.__vyajServer || !project || (project.startsWith("demo-") && user && !user.getIdToken))
      return local(uid,...args);
    if (!user || user.uid !== uid) throw new Error("खाते बदलले आहे.");
    if (!navigator.onLine) {
      if (["collectMonthlyPayment","collectUdhaariReturn","addBorrower","addUdhaari","topUpUdhaari"].includes(name)) return local(uid,...args);
      throw Object.assign(new Error("इंटरनेट कनेक्शन आवश्यक आहे."),{code:"unavailable"});
    }
    if (name === "closeMonth") {
      const {getPendingTxList} = await import("./offline-queue.js");
      if ((await getPendingTxList(uid,{strict:true})).length) throw new Error("आधी ऑफलाइन नोंदी Sync करा.");
    }
    const remoteArgs = [...args];
    if (accountCommands.has(name)) {
      const {id,docVersion,updatedAt} = args[0] || {};
      remoteArgs[0] = {id,docVersion,updatedAt};
    }
    const endpoint = project.startsWith("demo-") && ["localhost","127.0.0.1"].includes(location.hostname)
      ? "http://127.0.0.1:5001/" + project + "/us-central1/ledgerOperation"
      : "https://us-central1-" + project + ".cloudfunctions.net/ledgerOperation";
    const token = await user.getIdToken();
    const body = JSON.stringify({data:{name,args:remoteArgs,requestId:crypto.randomUUID(),ym:getState().activeYm}},
      (_,v)=>typeof v === "bigint"?v.toString():v);
    const post = () => fetch(endpoint,{method:"POST",headers:{"Content-Type":"application/json",Authorization:"Bearer "+token},body});
    let response;
    try { response = await post(); }
    catch {
      try { response = await post(); }
      catch {
        if (name === "writeCashbook") throw Object.assign(new Error("कॅशबुक Sync प्रलंबित."),{code:"unavailable"});
        if (["collectMonthlyPayment","collectUdhaariReturn"].includes(name) && !args[index]?._fromOfflineQueue) {
          const {enqueueOfflineTx} = await import("./offline-queue.js");
          const options = args[index], txId = options.txId;
          const loan = name === "collectMonthlyPayment";
          const payload = loan ? {...options,borrowerId:args[0].id} :
            {...options,udhaariId:args[0].id,payAmount:args[1],activeYm:args[2]};
          payload.recordedAt ||= new Date().toISOString();
          await enqueueOfflineTx({uid,txId,action:loan?"COLLECT_PAYMENT":"UDHAARI_RETURN",payload});
          return {status:"queued_offline",txId};
        }
        throw new Error("सर्व्हरची पुष्टी मिळाली नाही. पुन्हा नोंद करण्यापूर्वी वही तपासा.");
      }
    }
    const reply = await response.json();
    if (!response.ok || reply.error) throw new Error(reply.error?.message || "व्यवहार पूर्ण झाला नाही.");
    return reply.result;
  };
}
