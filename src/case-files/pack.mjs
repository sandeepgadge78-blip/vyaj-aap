import {base,mainHash,workerHash} from './reader.mjs';
import {sha256} from './sha256.mjs';
const cdn="https://cdn.jsdelivr.net/npm/";
// Probe i8x16.splat + i8x16.popcnt. Download only the supported build.
const simd=WebAssembly.validate(new Uint8Array([0,97,115,109,1,0,0,0,1,5,1,96,0,1,123,3,2,1,0,10,10,1,8,0,65,0,253,15,253,98,11]));
const assets=[
  ["tesseract.js@5.1.1/dist/tesseract.min.js","a8e29918d098b2b06e1012bdaeffb4aec0445c5d5654709023e0bd1f442a80e8"],
  ["tesseract.js@5.1.1/dist/worker.min.js","aca1229639fc9907d86f96e825955a2b7c5716d17f3bc3acd71f9c7ab66181fc"],
  simd?["tesseract.js-core@5.1.1/tesseract-core-simd-lstm.wasm.js","ce20eda9533cbed1e6c2b4276fbae1e0adc61b6754b5513084be601787b457cf"]:
  ["tesseract.js-core@5.1.1/tesseract-core-lstm.wasm.js","8f04aa0cc81e7bde33f80e92fa01a7a665f0b4884d098acf5de9c7104a11dfaa"],
  ["@tesseract.js-data/mar@1.0.0/4.0.0_best_int/mar.traineddata.gz","e4c20d649ab646e1d46da35f45d357eea25b7f28af4b0a7af3e205abaf6be788"],
  ["@tesseract.js-data/eng@1.0.0/4.0.0_best_int/eng.traineddata.gz","45b4cb346724ac1774f1c36f42f182b887bcdb28ebe63e6fff90ac41f3fcff91"]
].map(([path,hash])=>[cdn+path,hash]);
assets.push([base+"pdf.min.mjs",mainHash],[base+"pdf.worker.min.mjs",workerHash]);
async function verified(cache,[url,expected]){
  const hit=await cache.match(url);
  const response=hit||await fetch(url,{credentials:"omit",signal:AbortSignal.timeout(60000)});
  if(!response.ok)throw Error("Offline component unavailable");
  const bytes=await response.clone().arrayBuffer();
  const digest=expected.startsWith("sha384-")?
    "sha384-"+btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.digest("SHA-384",bytes)))):sha256(bytes);
  if(digest!==expected){
    if(hit)await cache.delete(url);
    throw Error("Offline component integrity check failed");
  }
  if(!hit)await cache.put(url,response);
  return new Uint8Array(bytes);
}
export async function installPack(progress){
  const cache=await caches.open("vyaj-case-pack-v1");
  for(const [i,entry] of assets.entries()){
    progress(i+1,assets.length);
    await verified(cache,entry);
  }
  if(!navigator.serviceWorker?.controller)throw Error("Offline pack saved. Reopen the installed app while online.");
}
export async function createOcr(){
  const cache=await caches.open("vyaj-case-pack-v1");
  const [worker,core,mar,eng]=await Promise.all(assets.slice(1,5).map(x=>verified(cache,x)));
  if(!globalThis.Tesseract){
    await verified(cache,assets[0]);
    await new Promise((resolve,reject)=>{
      const script=document.createElement("script");
      script.crossOrigin="anonymous";
      script.integrity="sha384-GJqSu7vueQ9qN0E9yLPb3Wtpd7OrgK8KmYzC8T1IysG1bcvxvIO4qtYR/D3A991F";
      script.onload=resolve;
      script.onerror=()=>reject(Error("OCR unavailable"));
      script.src=assets[0][0];
      document.head.append(script);
    });
  }
  // v5 expects bytes for loadLanguage and language codes for initialize.
  const bridge='self.addEventListener("message",({data})=>{if(data.action==="initialize")data.payload.langs="mar+eng"});';
  const url=URL.createObjectURL(new Blob([core,"\n",bridge,"\n",worker],{type:"application/javascript"}));
  try{
    return await globalThis.Tesseract.createWorker([{code:"mar",data:mar},{code:"eng",data:eng}],1,
      {workerPath:url,workerBlobURL:false,cacheMethod:"none"});
  }finally{URL.revokeObjectURL(url)}
}
