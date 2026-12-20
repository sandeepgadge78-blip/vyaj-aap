// Only a fully staged, explicitly reviewed import can reach Firestore.
import {sha256} from './sha256.mjs';
const utf8=new TextEncoder(),chunkSize=450000;
let opening;
function database(){
  return opening??=new Promise((resolve,reject)=>{
    const request=indexedDB.open("vyaj-case-inbox",1);
    request.onupgradeneeded=()=>request.result.createObjectStore("sealed");
    request.onsuccess=()=>resolve(request.result);
    request.onerror=()=>reject(request.error);
  }).catch(e=>{opening=null;throw e});
}
async function transaction(write,fn){
  const db=await database();
  return new Promise((resolve,reject)=>{
    const tx=db.transaction("sealed",write?"readwrite":"readonly");
    const req=fn(tx.objectStore("sealed"));
    tx.oncomplete=()=>resolve(req?.result);
    tx.onabort=()=>reject(tx.error||Error("Local storage failed"));
  });
}
async function vault(api){
  api.check();
  const key=await api.key();
  if(!key||key.extractable)throw Error("Secure device storage unavailable");
  const id=(...parts)=>[api.uid,...parts];
  const params=(path,iv)=>({name:"AES-GCM",iv,additionalData:utf8.encode(JSON.stringify(["cases-v1",...path]))});
  return {
    async put(path,bytes){
      const iv=crypto.getRandomValues(new Uint8Array(12));
      const cipher=await crypto.subtle.encrypt(params(path,iv),key,bytes);
      api.check();
      await transaction(true,s=>s.put({iv,cipher},path));
    },
    async get(path){
      const row=await transaction(false,s=>s.get(path));
      if(!row)return null;
      const plain=await crypto.subtle.decrypt(params(path,row.iv),key,row.cipher);
      api.check();
      return new Uint8Array(plain);
    },
    async json(path){
      const data=await this.get(path);
      return data&&JSON.parse(new TextDecoder().decode(data));
    },
    id,
    async clear(job){
      api.check();
      await transaction(true,s=>s.delete(IDBKeyRange.bound(id(job),id(job,[]))));
    }
  };
}
async function exclusive(api,fn){
  if(!navigator.locks)throw Error("Update browser for safe offline uploads");
  return navigator.locks.request("case-inbox:"+api.uid,async()=>{api.check();return fn(await vault(api))});
}
export async function rememberCases(api,rows){
  const v=await vault(api);
  await v.put(v.id("snapshot"),utf8.encode(JSON.stringify(rows)));
}
export async function offlineCases(api){
  const v=await vault(api);
  return (await v.json(v.id("snapshot")))||[];
}
// Must run while the owner's exclusive lock is held. A crash before
// committing the job leaves only unreferenced encrypted slices, never a job.
async function sweepIncomplete(v){
  const paths=await transaction(false,s=>s.getAllKeys(IDBKeyRange.bound(v.id(),v.id([]))));
  const valid=new Set(paths.filter(k=>k[2]==="job").map(k=>k[1]));
  const incomplete=new Set(paths.filter(k=>typeof k[2]==="number"&&!valid.has(k[1])).map(k=>k[1]));
  for(const id of incomplete)await v.clear(id);
}
async function jobs(v){
  const ids=await transaction(false,s=>s.getAllKeys(IDBKeyRange.bound(v.id(),v.id([]))));
  const list=[];
  for(const path of ids.filter(k=>k[2]==="job")){
    const entry=await v.json(path);
    if(entry)list.push(entry);
  }
  return list.sort((a,b)=>a.created-b.created);
}
export async function pending(api){
  return (await jobs(await vault(api))).map(({id,next,done})=>{
    const file=next.caseFiles.at(-1);
    return {id,name:file.fileName,done,total:file.pageSubDocIds.length};
  });
}
function encode(bytes){
  let s="";
  for(let i=0;i<bytes.length;i+=8192)s+=String.fromCharCode(...bytes.subarray(i,i+8192));
  return "data:application/octet-stream;base64,"+btoa(s);
}
const saveJob=(v,job)=>v.put(v.id(job.id,"job"),utf8.encode(JSON.stringify(job)));
export async function stage(api,next,file,progress){
  return exclusive(api,async v=>{
    await sweepIncomplete(v);
    const record=next.caseFiles.at(-1);
    const job={id:crypto.randomUUID(),next,reviewedIds:api.cases.filter(c=>c.borrowerName.trim().toLowerCase()===next.borrowerName.trim().toLowerCase()).map(c=>c.id),done:0,created:Date.now()};
    const existing=await jobs(v);
    if(existing.some(j=>j.next.caseFiles.at(-1).sha256===record.sha256))throw Error("PDF already queued");
    if(existing.some(j=>j.next.id===next.id))throw Error("Sync the pending change for this case first");
    const digest=sha256.create();
    const total=Math.ceil(file.size/chunkSize);
    record.pageSubDocIds=Array.from({length:total},()=>crypto.randomUUID());
    try{
      for(let i=0;i<total;i++){
        api.check();
        const data=await file.slice(i*chunkSize,(i+1)*chunkSize).arrayBuffer();
        digest.update(data);
        await v.put(v.id(job.id,i),data);
        progress("Device",i+1,total);
      }
      if(!total||digest.hex()!==record.sha256)throw Error("Source changed");
      await saveJob(v,job);
      return job.id;
    }catch(e){
      await v.clear(job.id).catch(()=>{});
      throw e;
    }
  });
}
const online=api=>{
  api.check();
  if(!navigator.onLine)throw Error("Offline · device वर सुरक्षित आहे");
};
// A Firestore write may remain pending until reconnection. Keep the
// encrypted job and its stable IDs, so a retry can only repeat the same bytes.
async function attempt(api,operation){
  online(api);
  let timer,stop;
  const interrupted=new Promise((_,reject)=>{
    stop=()=>reject(Error("Sync paused · Resume"));
    window.addEventListener("offline",stop,{once:true});
    timer=setTimeout(stop,60000);
  });
  try{return await Promise.race([operation(),interrupted])}
  finally{clearTimeout(timer);window.removeEventListener("offline",stop)}
}
async function transfer(api,v,job,progress){
  online(api);
  const {next,id}=job,record=next.caseFiles.at(-1);
  const live=await attempt(api,()=>api.list());
  online(api);
  const existing=live.find(c=>c.id===next.id);
  const same=existing?.caseFiles?.find(f=>f.sha256===record.sha256);
  if(same && JSON.stringify(same.pageSubDocIds)===JSON.stringify(record.pageSubDocIds))return existing;
  const cnr=x=>x?.replace(/[\s-]/g,"").toUpperCase();
  if(live.some(c=>c.caseFiles?.some(f=>f.sha256===record.sha256)||
    (c.id!==next.id && next.cnr && cnr(c.cnr)===cnr(next.cnr))))throw Error("Duplicate PDF or CNR · review");
  if(Boolean(existing)!==Boolean(next.caseRevision||next.legacyBase) || existing?.caseRevision!==next.caseRevision ||
    existing?.caseAuditId!==next.caseAuditId || existing?.legacyBase!==next.legacyBase || existing?.duplicateOf)
    throw Error("Case changed · review again");
  if(!existing && !next.cnr && live.some(c=>c.borrowerName.trim().toLowerCase()===next.borrowerName.trim().toLowerCase() &&
    !job.reviewedIds.includes(c.id)))throw Error("New name match · review again");
  const digest=sha256.create(),parts=record.pageSubDocIds;
  for(let i=0;i<parts.length;i+=3){
    online(api);
    const group=parts.slice(i,i+3);
    const bytes=await Promise.all(group.map((_,j)=>v.get(v.id(id,i+j))));
    for(const data of bytes){if(!data)throw Error("Missing local page");digest.update(data)}
    const results=await Promise.allSettled(group.map(async(part,j)=>{
      const url=encode(bytes[j]);
      if(i+j<job.done){
        if(await attempt(api,()=>api.read(next.id,part))!==url)throw Error("Incomplete server copy");
        return;
      }
      for(let n=0;n<3;n++){
        online(api);
        if(await attempt(api,()=>api.write(next.id,part,url)))return;
        if(n<2)await new Promise(r=>setTimeout(r,500*(n+1)));
      }
      throw Error("Upload interrupted");
    }));
    for(const result of results)if(result.status==="rejected")throw result.reason;
    job.done=Math.max(job.done,i+group.length);
    await saveJob(v,job);
    progress("Upload",job.done,parts.length);
  }
  if(digest.hex()!==record.sha256)throw Error("PDF checksum mismatch");
  online(api);
  return api.save(next);
}
export async function resume(api,progress,onSaved,only){
  return exclusive(api,async v=>{
    await sweepIncomplete(v);
    const failures=[];
    for(const job of await jobs(v)){
      if(only && only!==job.id)continue;
      try{
        const saved=await transfer(api,v,job,progress);
        api.check();
        await v.clear(job.id);
        onSaved(saved);
      }catch(e){failures.push(e.message)}
    }
    if(failures.length)throw Error(failures.join(" · "));
  });
}
export async function recover(api,id){
  const v=await vault(api),job=await v.json(v.id(id,"job"));
  if(!job)throw Error("Already synced");
  const record=job.next.caseFiles.at(-1),chunks=[],digest=sha256.create();
  for(let i=0;i<record.pageSubDocIds.length;i++){
    const bytes=await v.get(v.id(id,i));
    if(!bytes)throw Error("Incomplete original");
    digest.update(bytes);chunks.push(new Blob([bytes]));
  }
  if(digest.hex()!==record.sha256)throw Error("Checksum mismatch");
  return new File(chunks,record.fileName,{type:record.mime});
}
export async function cancel(api,id){
  await exclusive(api,async v=>{
    const job=await v.json(v.id(id,"job"));
    if(!job)return;
    online(api);
    const parts=job.next.caseFiles.at(-1).pageSubDocIds;
    for(let i=0;i<parts.length;i+=6){
      online(api);
      await api.discard(job.next.id,parts.slice(i,i+6));
    }
    await v.clear(id);
  });
}
