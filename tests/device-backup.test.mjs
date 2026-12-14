import assert from "node:assert/strict";
import { test } from "node:test";
import { latestPhoneBackupSlot, isPhoneBackupDue, canonicalPhoneImage, writeVerifiedPhoneFile,
  startDeviceBackupScheduler, stopDeviceBackupScheduler, configureDeviceBackup,
  runDeviceBackup, disableDeviceBackup, getDeviceBackupStatus, wakeDeviceBackup } from "../src/data/device-backup.js";

test("IST 15th boundary and missed slot",()=>{
  assert.deepEqual(latestPhoneBackupSlot(new Date("2026-12-14T18:29:59Z")),{date:"2026-12-14",slot:"2026-11-30"});
  assert.deepEqual(latestPhoneBackupSlot(new Date("2026-12-14T18:30:00Z")),{date:"2026-12-15",slot:"2026-12-15"});
  assert.equal(latestPhoneBackupSlot(new Date("2026-12-20T00:00:00Z")).slot,"2026-12-15");
});
test("February, leap day and year rollover",()=>{
  assert.equal(latestPhoneBackupSlot(new Date("2028-02-29T00:00:00Z")).slot,"2028-02-29");
  assert.equal(latestPhoneBackupSlot(new Date("2027-02-28T00:00:00Z")).slot,"2027-02-28");
  assert.equal(latestPhoneBackupSlot(new Date("2027-01-01T00:00:00Z")).slot,"2026-12-31");
});
test("month-end follow-up is bounded, next-day catch-up does not claim historical capture",()=>{
  const last={slot:"2026-12-31",checkedAt:Date.parse("2026-12-31T10:00:00Z")};
  assert.equal(isPhoneBackupDue(last,new Date("2026-12-31T10:29:59Z")),false);
  assert.equal(isPhoneBackupDue(last,new Date("2026-12-31T10:30:00Z")),true);
  assert.equal(isPhoneBackupDue(last,new Date("2026-12-31T18:30:00Z")),true);
  const checkedLater={...last,checkedAt:Date.parse("2026-12-31T19:00:00Z")};
  assert.equal(isPhoneBackupDue(checkedLater,new Date("2027-01-02T00:00:00Z")),false);
  assert.equal(isPhoneBackupDue({slot:"2027-01-15",checkedAt:Date.parse("2027-01-15T00:00:00Z")},new Date("2027-01-16T00:00:00Z")),false);
});
const image = () => ({ownerUid:"owner",format:4,cashbookChunks:[],loanProducts:[],kycProfiles:[],guarantors:[],teamMembers:[],branches:[],approvalQueue:[],agentCollections:[],accountingLedger:[],borrowers:[{id:"b",principal:50000},{id:"a",principal:10}],udhaari:[],statements:[],documents:[],cashbook:[]});
const stable = value => JSON.stringify(value,(_,v)=>v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])) : v);
test("dedup canonicalizes collection order, preserves real changes",()=>{
  const a=image(), b=image();
  b.borrowers.reverse();
  assert.equal(canonicalPhoneImage(a,stable),canonicalPhoneImage(b,stable));
  b.borrowers[0].principal=11;
  assert.notEqual(canonicalPhoneImage(a,stable),canonicalPhoneImage(b,stable));
  assert.throws(()=>canonicalPhoneImage({...a,documents:null},stable));
});

// या चाचण्यांत browser folder / IndexedDB mocks आहेत; खरा Android Folder स्वतंत्रपणे तपासावा.
function missing() { return Object.assign(new Error("not found"),{name:"NotFoundError"}); }
function folderMock() {
  const files=new Map(), dirs=new Map();
  const dir={name:"test",kind:"directory",permission:"granted",files,dirs,
    async *entries(){ for(const [k,d] of dirs)yield [k,d];for(const k of files.keys())yield [k,await this.getFileHandle(k)]; },
    async queryPermission(){return this.permission},
    async isSameEntry(other){return other===this},
    async getDirectoryHandle(name,{create=false}={}) {
      if (!dirs.has(name)) {if (!create) throw missing();dirs.set(name,folderMock());}
      return dirs.get(name);
    },
    async getFileHandle(name,{create=false}={}) {
      if (!files.has(name)) {if (!create) throw missing();files.set(name,{text:""});}
      const file=files.get(name);
      return {kind:"file",async createWritable(){let staged="";return {
        async write(raw){staged=raw},async close(){file.text=staged},async abort(){}
      }},async getFile(){return {async text(){return file.text}}}};
    }
  };
  return dir;
}
function countFiles(dir){return dir.files.size+[...dir.dirs.values()].reduce((s,d)=>s+countFiles(d),0)}
test("write and verify; existing file is never overwritten",async()=>{
  const dir=folderMock();
  await writeVerifiedPhoneFile(dir,["2026","file"],"encrypted",async s=>assert.equal(s,"encrypted"),()=>{});
  await assert.rejects(writeVerifiedPhoneFile(dir,["2026","file"],"replacement",async()=>{},()=>{}),/ओव्हरराइट/);
  assert.equal(await (await (await dir.getDirectoryHandle("2026")).getFileHandle("file")).getFile().then(f=>f.text()),"encrypted");
});
test("verification error and account guard do not report success",async()=>{
  const dir=folderMock();
  await assert.rejects(writeVerifiedPhoneFile(dir,["file"],"bad",async()=>{throw Error("corrupt")},()=>{}),/corrupt/);
  await assert.rejects(writeVerifiedPhoneFile(dir,["blocked"],"bad",async()=>{},()=>{throw Error("locked")}),/locked/);
  assert.equal(dir.files.has("blocked"),false);
});

function idbMock() {
  const data=new Map();
  const db={objectStoreNames:{contains:()=>true},close(){},
    transaction(){const tx={objectStore(){return {
      get(k){return req(()=>data.get(k))},
      put(v,k){return req(()=>{data.set(k,v);return k})},
      delete(k){return req(()=>data.delete(k))}
    }}};
    function req(fn){const r={};queueMicrotask(()=>{try{r.result=fn();tx.oncomplete?.()}catch(e){tx.error=e;tx.onerror?.()}});return r}
    return tx}
  };
  return {open(){const r={result:db};queueMicrotask(()=>r.onsuccess?.());return r}};
}
test("controller saves, skips same data, reuses historical content, blocks pending data and retains files on disable",async()=>{
  const dir=folderMock();
  const old=new Map();
  for(const name of ["navigator","indexedDB","window","document","showDirectoryPicker"]) old.set(name,Object.getOwnPropertyDescriptor(globalThis,name));
  const define=(name,value)=>Object.defineProperty(globalThis,name,{configurable:true,writable:true,value});
  let data=image(), pending=[], active=true, enabled=true;
  define("navigator",{onLine:true,locks:{request:async(_name,fn)=>fn()}});
  define("indexedDB",idbMock());
  define("window",{addEventListener(){},removeEventListener(){}});
  define("document",{visibilityState:"visible",addEventListener(){},removeEventListener(){}});
  define("showDirectoryPicker",async()=>dir);
  const hash=async raw=>Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(raw)))).map(x=>x.toString(16).padStart(2,"0")).join("");
  try {
    startDeviceBackupScheduler({uid:"owner",canRun:()=>active,enabled:()=>enabled,readImage:async()=>structuredClone(data),pending:async()=>pending,
      serialize:stable,hash,validate:()=>({valid:true}),
      // इथे फक्त adapter contract mock; प्रत्यक्ष AES-GCM existing suite मध्ये स्वतंत्र आहे.
      encrypt:async obj=>({jsonString:JSON.stringify(obj)}),decrypt:async raw=>JSON.parse(raw)});
    assert.equal((await configureDeviceBackup("owner","strong-recovery-passphrase")).status,"saved");
    assert.equal(countFiles(dir),1);
    assert.equal((await runDeviceBackup("owner",{force:true})).status,"unchanged");
    assert.equal(countFiles(dir),1);
    data.partial=true;
    await assert.rejects(runDeviceBackup("owner",{force:true}),/पूर्ण सुरक्षित/);
    delete data.partial;
    data.format=3;
    await assert.rejects(runDeviceBackup("owner",{force:true}),/पूर्ण सुरक्षित/);
    data.format=4;
    data.ownerUid="another";
    await assert.rejects(runDeviceBackup("owner",{force:true}),/पूर्ण सुरक्षित/);
    data.ownerUid="owner";
    assert.equal(countFiles(dir),1);
    const replacement=folderMock();
    define("showDirectoryPicker",async()=>replacement);
    pending=[{id:"offline"}];
    await assert.rejects(configureDeviceBackup("owner","different-strong-passphrase"),/ऑफलाइन/);
    pending=[];
    assert.equal((await runDeviceBackup("owner",{force:true})).status,"unchanged");
    assert.equal(countFiles(replacement),0);
    define("showDirectoryPicker",async()=>dir);
    data.borrowers[0].principal=45000;
    assert.equal((await runDeviceBackup("owner",{force:true})).status,"saved");
    assert.equal(countFiles(dir),2);
    data=image();
    assert.equal((await runDeviceBackup("owner",{force:true})).status,"unchanged");
    assert.equal(countFiles(dir),2);
    pending=[{id:"offline"}];
    await assert.rejects(runDeviceBackup("owner",{force:true}),/ऑफलाइन/);
    pending=[];
    dir.permission="denied";
    await assert.rejects(runDeviceBackup("owner",{force:true}),/परवानगी/);
    dir.permission="granted";
    active=false;
    assert.equal((await runDeviceBackup("owner",{force:true})).status,"inactive");
    active=true;
    assert.equal((await getDeviceBackupStatus("owner")).enabled,true);
    enabled=false;
    assert.equal((await getDeviceBackupStatus("owner")).paused,true);
    assert.equal((await runDeviceBackup("owner",{force:true})).status,"inactive");
    await disableDeviceBackup("owner");
    assert.equal((await getDeviceBackupStatus("owner")).enabled,false);
    assert.equal(countFiles(dir),2);
    enabled=true;
    // स्थानिक index/सेटिंग्ज काढल्यानंतर त्याच folder मधील verified file परत शोधली पाहिजे.
    assert.equal((await configureDeviceBackup("owner","strong-recovery-passphrase")).status,"unchanged");
    assert.equal(countFiles(dir),2);
    wakeDeviceBackup();
    wakeDeviceBackup();
  } finally {
    stopDeviceBackupScheduler();
    for(const [name,desc] of old) {if(desc)Object.defineProperty(globalThis,name,desc);else delete globalThis[name]}
  }
});

test("overlapping wake events keep one scheduler and disabled config stops polling",async()=>{
  const names=["navigator","indexedDB","window","document","showDirectoryPicker","setTimeout","clearTimeout"];
  const old=new Map(names.map(name=>[name,Object.getOwnPropertyDescriptor(globalThis,name)]));
  const define=(name,value)=>Object.defineProperty(globalThis,name,{configurable:true,writable:true,value});
  const timers=new Map();
  let counter=0,release;
  define("setTimeout",fn=>{const id=++counter;timers.set(id,fn);return id});
  define("clearTimeout",id=>timers.delete(id));
  define("navigator",{onLine:true,locks:{request:(_name,fn)=>new Promise((resolve,reject)=>{
    release=()=>Promise.resolve().then(fn).then(resolve,reject);
  })}});
  define("indexedDB",idbMock());
  define("window",{addEventListener(){},removeEventListener(){}});
  define("document",{visibilityState:"visible",addEventListener(){},removeEventListener(){}});
  define("showDirectoryPicker",async()=>folderMock());
  try {
    startDeviceBackupScheduler({uid:"timer-owner",canRun:()=>true});
    wakeDeviceBackup();wakeDeviceBackup();
    assert.equal(timers.size,1);
    const [id,fn]=timers.entries().next().value;
    timers.delete(id);
    const running=fn();
    wakeDeviceBackup();wakeDeviceBackup();
    assert.equal(timers.size,0);
    release();
    await running;
    assert.equal(timers.size,0);
  } finally {
    stopDeviceBackupScheduler();
    for(const [name,desc] of old) {if(desc)Object.defineProperty(globalThis,name,desc);else delete globalThis[name]}
  }
});

test("v4 records are order-independent but changes to chunks or KYC alter backup content",()=>{
  const a=image();
  a.cashbookChunks=[{id:"two",entries:[{amount:45000.01}]},{id:"one",entries:[]}];
  const b=structuredClone(a);
  b.cashbookChunks.reverse();
  assert.equal(canonicalPhoneImage(a,stable),canonicalPhoneImage(b,stable));
  b.cashbookChunks[1].entries[0].amount=45000.02;
  assert.notEqual(canonicalPhoneImage(a,stable),canonicalPhoneImage(b,stable));
  b.cashbookChunks=a.cashbookChunks;
  b.kycProfiles.push({id:"demo"});
  assert.notEqual(canonicalPhoneImage(a,stable),canonicalPhoneImage(b,stable));
});
