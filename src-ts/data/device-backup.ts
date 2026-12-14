// मोबाइलवरील स्वतंत्र Encrypted Backup — मूळ Ledger/Cloud Backup मध्ये बदल नाही.
type ImageV4 = Awaited<ReturnType<typeof import("./account-image.js").readAccountImage>> & { partial?: boolean };
type Folder = FileSystemDirectoryHandle & { queryPermission(options:{mode:"readwrite"}):Promise<PermissionState> };
type Picker = (options:{mode:"readwrite"})=>Promise<Folder>;
const picker = () => (globalThis as typeof globalThis & {showDirectoryPicker?:Picker}).showDirectoryPicker;
type Copy = {hash:string; path:string[]; capturedAt:string};
type Last = Copy & {slot:string; checkedAt:number};
type Config = {folder:Folder; key:CryptoKey; iv:Uint8Array<ArrayBuffer>; wrapped:ArrayBuffer;
  copies:Record<string,Copy>; last:Last|null; error:string};
interface Session {
  uid:string;
  enabled:()=>boolean;
  canRun:()=>boolean;
  pending:(uid:string, options:{strict:true})=>Promise<unknown[]>;
  readImage:(uid:string)=>Promise<ImageV4>;
  validate:(data:unknown)=>{valid:boolean};
  hash:(text:string)=>Promise<string>;
  serialize:(data:unknown)=>string;
  encrypt:(data:unknown,password:string)=>Promise<{jsonString:string}>;
  decrypt:(text:string,password:string)=>Promise<ImageV4>;
  notify?:()=>void;
  onError?:()=>void;
}
type Result = {status:"saved"|"unchanged"|"disabled"|"inactive"|"not_due"; path?:string[]};
const message = (err:unknown) => err instanceof Error ? err.message : String(err);
const named = (err:unknown, name:string) => typeof err === "object" && err !== null && "name" in err && err.name === name;

const DB_NAME = "vyaj_device_backup_v1";
const STORE = "settings";
const TICK_MS = 30 * 60 * 1000;
const MAX_FOLDER_ENTRIES = 4096;
let session: Session|null = null;
let timer: ReturnType<typeof setTimeout>|null = null;
let runningSession: Session|null = null;
let lastWarning = '';

export function deviceBackupSupported() {
  return typeof picker() === "function" &&
    Boolean(globalThis.indexedDB && globalThis.crypto?.subtle && globalThis.navigator?.locks);
}

export function latestPhoneBackupSlot(now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit"
  }).formatToParts(now);
  const part = (type: string) => Number(parts.find(p => p.type === type)!.value);
  const year = part("year"), month = part("month"), day = part("day");
  const fmt = (y:number,m:number,d:number) => [String(y).padStart(4,"0"),String(m).padStart(2,"0"),String(d).padStart(2,"0")].join("-");
  const last = new Date(Date.UTC(year,month,0)).getUTCDate();
  const date = fmt(year,month,day);
  if (day === last) return { date, slot: date };
  if (day >= 15) return { date, slot: fmt(year,month,15) };
  const prev = new Date(Date.UTC(year,month-1,0));
  return { date, slot: fmt(prev.getUTCFullYear(),prev.getUTCMonth()+1,prev.getUTCDate()) };
}

// महिनाअखेर शेवटच्या दिवशी पुन्हा तपासा; बंद App साठी पुढच्या दिवशी वास्तविक capture.
export function isPhoneBackupDue(last:Last|null,now=new Date(),force=false) {
  if (force) return true;
  const {date,slot} = latestPhoneBackupSlot(now);
  if (last?.slot !== slot) return true;
  const checked = new Date(last.checkedAt || 0);
  if (!Number.isFinite(checked.getTime())) return true;
  const checkedDate = latestPhoneBackupSlot(checked).date;
  const monthEndSlot = !slot.endsWith("-15");
  if (!monthEndSlot) return false;
  if (date === slot) return now.getTime() - checked.getTime() >= TICK_MS;
  return checkedDate === slot && date > slot;
}

// तारीख/वेळ बदलली म्हणून डेटा बदलल्याचे समजू नये. व्यवहारांच्या याद्यांचा क्रम कायम.
export function canonicalPhoneImage(image:ImageV4, serialize:Session["serialize"]) {
  const byId = (a:{id:string},b:{id:string}) => String(a.id) < String(b.id) ? -1 : String(a.id) > String(b.id) ? 1 : 0;
  const out = { ...image };
  for (const k of ["borrowers","udhaari","statements","cashbookChunks","loanProducts","kycProfiles","guarantors","teamMembers","branches","approvalQueue","agentCollections","accountingLedger"] as const) {
    if (!Array.isArray(out[k])) throw new Error("बॅकअप डेटा अपूर्ण आहे: " + k);
    out[k] = [...out[k]].sort(byId);
  }
  if (!Array.isArray(out.documents)) throw new Error("कागदपत्रांचा डेटा अपूर्ण आहे.");
  out.documents = [...out.documents].sort((a,b) => byId(
    {id: JSON.stringify([a.borrowerId,(a.doc as {id:string}).id])}, {id: JSON.stringify([b.borrowerId,(b.doc as {id:string}).id])}
  ));
  return serialize(out);
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve,reject) => {
    const req = indexedDB.open(DB_NAME,1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error("मोबाइल बॅकअप सेटिंग्ज व्यस्त आहेत."));
  });
}
async function storage<T>(uid:string, mode:IDBTransactionMode, action:(s:IDBObjectStore,k:string)=>IDBRequest<T>):Promise<T> {
  const db = await openDb();
  try {
    return await new Promise((resolve,reject) => {
      const tx = db.transaction(STORE,mode);
      const req = action(tx.objectStore(STORE),uid);
      tx.oncomplete = () => resolve(req.result);
      tx.onerror = () => reject(tx.error || req.error);
      tx.onabort = () => reject(tx.error || new Error("स्थानिक सेटिंग्ज सेव्ह झाल्या नाहीत."));
    });
  } finally { db.close(); }
}
const getConfig = (uid:string) => storage<Config|undefined>(uid,"readonly",(s,k) => s.get(k));
const putConfig = (uid:string,c:Config) => storage(uid,"readwrite",(s,k) => s.put(c,k));
const removeConfig = (uid:string) => storage(uid,"readwrite",(s,k) => s.delete(k));
const lock = <T>(uid:string,fn:()=>Promise<T>) => navigator.locks.request("vyaj-phone-backup:"+uid,fn);
function check(s:Session|null, {allowPaused=false}={}): asserts s is Session {
  if (!s || session !== s || !s.canRun()) throw new Error("खाते लॉक किंवा बदलले आहे.");
  if (!allowPaused && s.enabled?.() === false) throw new Error("मोबाइल Auto Backup थांबवला आहे.");
}
const enc = new TextEncoder();
async function wrapPassword(uid:string, password:string) {
  const key = await crypto.subtle.generateKey({name:"AES-GCM",length:256},false,["encrypt","decrypt"]);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const wrapped = await crypto.subtle.encrypt({name:"AES-GCM",iv,additionalData:enc.encode(uid)},key,enc.encode(password));
  return {key,iv,wrapped};
}
async function unwrapPassword(uid:string,c:Config) {
  const raw = await crypto.subtle.decrypt({name:"AES-GCM",iv:c.iv,additionalData:enc.encode(uid)},c.key,c.wrapped);
  return new TextDecoder().decode(raw);
}

export async function getDeviceBackupStatus(uid:string) {
  if (!deviceBackupSupported() || !session || session.uid !== uid || !session.canRun()) return {supported:false,enabled:false} as const;
  const owner = session;
  const c = await getConfig(uid);
  check(owner,{allowPaused:true});
  return {supported:true as const,enabled:Boolean(c),paused:session?.enabled?.() === false,folder:c?.folder?.name,last:c?.last || null,error:c?.error || ""};
}

// प्रथम वापरकर्त्याची स्पष्ट परवानगी; Password साध्या मजकुरात साठवत नाही.
export async function configureDeviceBackup(uid:string,password:string) {
  const s = session;
  check(s);
  if (s.uid !== uid || !deviceBackupSupported()) throw new Error("या Browser मध्ये Folder Auto Backup उपलब्ध नाही.");
  if (typeof password !== "string" || password.trim().length < 12) throw new Error("किमान १२ अक्षरांची स्वतंत्र Backup Passkey द्या.");
  const folder = await picker()!.call(globalThis,{mode:"readwrite"});
  check(s);
  if (await folder.queryPermission({mode:"readwrite"}) !== "granted") throw new Error("Folder परवानगी आवश्यक आहे.");
  const wrapped = await wrapPassword(uid,password);
  try {
    return await lock(uid,async () => {
    check(s);
    const old = await getConfig(uid);
    let last = null, copies = {};
    try {
      if (old && await folder.isSameEntry(old.folder) && await unwrapPassword(uid,old) === password) {
        last = old.last;
        copies = old.copies || {};
      }
    } catch { /* नव्या Folder/Passkey साठी स्वतंत्र प्रत तयार होईल. */ }
    check(s);
    return capture(s,{folder,...wrapped,last,copies,error:""},true);
    });
  }
  finally { wakeDeviceBackup(); }
}
export async function disableDeviceBackup(uid:string) {
  const s = session;
  check(s,{allowPaused:true});
  if (s.uid !== uid) throw new Error("खाते बदलले आहे.");
  await lock(uid,async () => { check(s,{allowPaused:true}); await removeConfig(uid); });
  if (session === s && timer !== null) { clearTimeout(timer); timer = null; }
  // पूर्वीच्या फाईल्स हटवू नका.
}

async function fileFrom(folder:FileSystemDirectoryHandle,path:string[]) {
  let dir = folder;
  for (const name of path.slice(0,-1)) dir = await dir.getDirectoryHandle(name);
  return dir.getFileHandle(path.at(-1)!);
}
// Filename मध्ये आर्थिक डेटाचा hash उघडा ठेवू नये; account + passkey वर आधारित HMAC वापरा.
async function contentTag(uid:string,password:string,hash:string) {
  const base = await crypto.subtle.importKey("raw",enc.encode(password),"PBKDF2",false,["deriveKey"]);
  const key = await crypto.subtle.deriveKey({
    name:"PBKDF2",salt:enc.encode("vyaj-phone-file-tag-v1:"+uid),iterations:150000,hash:"SHA-256"
  },base,{name:"HMAC",hash:"SHA-256",length:256},false,["sign"]);
  const bytes = new Uint8Array(await crypto.subtle.sign("HMAC",key,enc.encode(hash)));
  return Array.from(bytes,b=>b.toString(16).padStart(2,"0")).join("");
}

// IndexedDB सेटिंग्ज नष्ट झाल्या तरी आपल्या स्वतंत्र folder मधील प्रत शोधून पडताळा.
async function findMatchingCopy(folder:FileSystemDirectoryHandle,account:string,tag:string,hash:string,verify:(raw:string)=>Promise<void>,assertActive:()=>void) {
  const prefix = ["Vyaj_Hishob_Backup","account-"+account];
  let root = folder;
  try {
    for (const p of prefix) root = await root.getDirectoryHandle(p);
  } catch (err) { if (named(err,"NotFoundError")) return null; throw err; }
  let seen = 0;
  function bound() {
    assertActive();
    if (++seen > MAX_FOLDER_ENTRIES) throw new Error("मोबाइल Backup Folder मध्ये खूप नोंदी आहेत; स्वतंत्र Folder निवडा.");
  }
  for await (const [year,yDir] of root.entries()) {
    bound();
    if (yDir.kind !== "directory" || !/^\d{4}$/.test(year)) continue;
    for await (const [month,mDir] of yDir.entries()) {
      bound();
      if (mDir.kind !== "directory" || !/^(0[1-9]|1[0-2])$/.test(month)) continue;
      for await (const [name,file] of mDir.entries()) {
        bound();
        if (file.kind !== "file") continue;
        const match = /^(\d{4}-\d{2}-\d{2})_(\d{13})_([0-9a-f]{64})_([0-9a-f-]{36})\.enc\.json$/.exec(name);
        if (!match || match[3] !== tag) continue;
        try {
          await verify(await (await file.getFile()).text());
          assertActive();
          return {hash,path:[...prefix,year,month,name],capturedAt:new Date(Number(match[2])).toISOString()};
        } catch (err) { assertActive(); if (named(err,"NotAllowedError")) throw err; }
      }
    }
  }
  return null;
}
export async function writeVerifiedPhoneFile(folder:FileSystemDirectoryHandle,path:string[],raw:string,verify:(raw:string)=>Promise<void>,assertActive:()=>void) {
  let dir = folder;
  for (const name of path.slice(0,-1)) {
    assertActive();
    dir = await dir.getDirectoryHandle(name,{create:true});
  }
  assertActive();
  const name = path.at(-1)!;
  try {
    await dir.getFileHandle(name);
    throw new Error("अशी बॅकअप फाईल आधीच आहे; ओव्हरराइट केले नाही.");
  } catch (err) { if (!named(err,"NotFoundError")) throw err; }
  assertActive();
  const handle = await dir.getFileHandle(name,{create:true});
  assertActive();
  const writable = await handle.createWritable();
  try {
    assertActive();
    await writable.write(raw);
    assertActive();
    await writable.close();
  } catch (err) {
    try { await writable.abort(); } catch { /* जुनी प्रत सुरक्षित आहे. */ }
    throw err;
  }
  const saved = await (await handle.getFile()).text();
  if (saved !== raw) throw new Error("फाईल पुन्हा वाचताना डेटा जुळला नाही.");
  await verify(saved);
  assertActive();
}

export async function runDeviceBackup(uid:string,{force=false}={}):Promise<Result> {
  const s = session;
  if (!deviceBackupSupported() || !s || s.uid !== uid || !s.canRun() || s.enabled?.() === false) return {status:"inactive"};
  return lock<Result>(uid,async () => {
    check(s);
    const c = await getConfig(uid);
    check(s);
    if (!c) return {status:"disabled"};
    const now = new Date();

    if (!isPhoneBackupDue(c.last,now,force)) return {status:"not_due"};
    return capture(s,c,false);
  });
}

// A new folder/key only replaces the last working configuration after verified readback.
async function capture(s:Session,c:Config,setup:boolean):Promise<Result> {
    const uid = s.uid;
    const {slot} = latestPhoneBackupSlot();
    try {
      if (await c.folder.queryPermission({mode:"readwrite"}) !== "granted") {
        throw new Error("Folder ची परवानगी पुन्हा द्या. Backup Vault मधून Folder निवडा.");
      }
      if (!navigator.onLine) throw new Error("पूर्ण Backup साठी इंटरनेट व Sync आवश्यक आहे.");
      if ((await s.pending(uid,{strict:true})).length) throw new Error("ऑफलाइन व्यवहार आधी Sync करा.");
      check(s);
      const image = await s.readImage(uid);
      if (image.ownerUid !== uid || image.partial || image.format !== 4 || !s.validate(image).valid) throw new Error("पूर्ण सुरक्षित प्रत पडताळता आली नाही.");
      if ((await s.pending(uid,{strict:true})).length) throw new Error("नवीन ऑफलाइन व्यवहार आहेत. पुन्हा तपासा.");
      check(s);
      const canonical = canonicalPhoneImage(image,s.serialize);
      const hash = await s.hash(canonical);
      check(s);
      const password = await unwrapPassword(uid,c);
      const verify = async (text:string) => {
        check(s);
        const copy = await s.decrypt(text,password);
        if (copy.ownerUid !== uid || copy.partial || copy.format !== 4 || !s.validate(copy).valid || canonicalPhoneImage(copy,s.serialize) !== canonical) throw new Error("मोबाइल Backup पडताळणी अयशस्वी.");
      };
      const known = c.copies?.[hash] || (c.last?.hash === hash ? c.last : null);
      if (known) {
        let matches = false;
        try {
          const old = await fileFrom(c.folder,known.path);
          await verify(await (await old.getFile()).text());
          matches = true;
        } catch { /* हरवलेली/खराब प्रत नव्याने तयार करा. */ }
        if (matches) {
          check(s);
          await putConfig(uid,{...c,error:"",last:{...known,slot,checkedAt:Date.now()}});
          return {status:"unchanged"};
        }
      }
      const account = (await s.hash(uid)).slice(0,24);
      const tag = await contentTag(uid,password,hash);
      const recovered = await findMatchingCopy(c.folder,account,tag,hash,verify,()=>check(s));
      if (recovered) {
        check(s);
        await putConfig(uid,{...c,error:"",copies:{...c.copies,[hash]:recovered},
          last:{...recovered,slot,checkedAt:Date.now()}});
        return {status:"unchanged"};
      }
      const raw = (await s.encrypt(image,password)).jsonString;
      const capturedAt = new Date();
      const captureDate = latestPhoneBackupSlot(capturedAt).date;
      const path = ["Vyaj_Hishob_Backup","account-"+account,captureDate.slice(0,4),captureDate.slice(5,7),
        captureDate+"_"+capturedAt.getTime()+"_"+tag+"_"+crypto.randomUUID()+".enc.json"];
      // File write आणि IDB commit मधे App बंद पडला तरी पुनर्प्रयत्नात हीच प्रत तपासा.
      const record = {hash,path,capturedAt:capturedAt.toISOString()};
      check(s);
      const reserved = {...c,copies:{...c.copies,[hash]:record}};
      if (!setup) await putConfig(uid,reserved);
      c = reserved;
      await writeVerifiedPhoneFile(c.folder,path,raw,verify,()=>check(s));
      check(s);
      await putConfig(uid,{...c,error:"",last:{...record,slot,checkedAt:Date.now()}});
      return {status:"saved",path};
    } catch (err) {
      if (!setup && session === s && s.canRun()) {
        try { await putConfig(uid,{...c,error:message(err)}); } catch { /* मूळ त्रुटी जतन करा. */ }
      }
      throw err;
    }
}
export function wakeDeviceBackup() {
  if (timer !== null) clearTimeout(timer);
  timer = null;
  const s = session;
  if (!s || !deviceBackupSupported() || document.visibilityState !== "visible" ||
      !s.canRun() || s.enabled?.() === false || runningSession === s) return;
  timer = setTimeout(async () => {
    timer = null;
    if (session !== s || runningSession === s) return;
    runningSession = s;
    let retry = true;
    try {
      const result = await runDeviceBackup(s.uid);
      retry = !["disabled","inactive"].includes(result.status);
      if (session === s) {
        if (["saved","unchanged"].includes(result.status)) lastWarning = "";
        if (result.status === "saved") s.notify?.();
      }
    } catch (err) {
      // सामान्य Backup त्रुटी मुख्य App च्या Crash Recovery मध्ये पाठवू नका.
      if (session === s && lastWarning !== message(err)) {
        lastWarning = message(err);
        try { s.onError?.(); } catch { /* स्वतंत्र Backup त्रुटी */ }
      }
    } finally {
      if (runningSession === s) runningSession = null;
      if (retry && session === s && timer === null && s.canRun() && s.enabled?.() !== false &&
          document.visibilityState === "visible") timer = setTimeout(wakeDeviceBackup,TICK_MS);
    }
  },1000);
}
export function startDeviceBackupScheduler(options:Session) {
  stopDeviceBackupScheduler();
  if (!deviceBackupSupported()) return;
  session = options;
  window.addEventListener("online",wakeDeviceBackup);
  document.addEventListener("visibilitychange",wakeDeviceBackup);
  wakeDeviceBackup();
}
export function stopDeviceBackupScheduler() {
  session = null;
  lastWarning = '';
  if (timer !== null) clearTimeout(timer);
  timer = null;
  if (typeof window !== "undefined") window.removeEventListener("online",wakeDeviceBackup);
  if (typeof document !== "undefined") document.removeEventListener("visibilitychange",wakeDeviceBackup);
}
