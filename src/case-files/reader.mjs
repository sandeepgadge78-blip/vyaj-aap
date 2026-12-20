// PDF bytes never leave the browser. Only static, versioned resources are fetched.
export const base='https://cdn.jsdelivr.net/npm/pdfjs-dist@5.6.205/build/';
export const mainHash='sha384-sfVIUNurWp6s9lXJDrPCvC2JDtjF871M0ER6b5/miQp0vmd0DMcYNG9T/P3JWHSk';
export const workerHash='sha384-r+v7valyP+Zngo8+Z4PXjhQQPVmnAGB76tYU0BRrtcyH5ueek2POzl/YQtvRmVBB';
let loading;
async function load(){
  if(!loading)loading=new Promise((resolve,reject)=>{
    const script=document.createElement('script');
    const fail=()=>{script.remove();clearTimeout(timer);loading=null;reject(Error('PDF reader unavailable. Check connection.'))};
    const timer=setTimeout(fail,30000);
    script.type='module';script.crossOrigin='anonymous';script.integrity=mainHash;
    script.src=base+'pdf.min.mjs';
    script.onload=()=>{
      if(globalThis.pdfjsLib?.version!=='5.6.205')return fail();
      clearTimeout(timer);resolve(globalThis.pdfjsLib);
    };
    script.onerror=fail;document.head.append(script);
  });
  return loading;
}
export function bounded(promise,ms){
  let timer;
  return Promise.race([promise,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Document processing timed out')),ms)})]).finally(()=>clearTimeout(timer));
}
// Only coarse page geometry leaves this step. Never derive case values from shapes.
export async function startOcr(create,signal){
  let expired=false;
  try{
    signal?.throwIfAborted();
    return await bounded(Promise.resolve().then(create).then(async worker=>{
      if(expired||signal?.aborted){
        await worker.terminate().catch(()=>{});
        throw Error("OCR cancelled");
      }
      return worker;
    }),60000);
  }catch(e){expired=true;throw e}
}
export async function recognizePage(worker,canvas,signal){
  signal?.throwIfAborted();
  let cancel;
  const abort=new Promise((_,reject)=>{cancel=()=>reject(Error("OCR cancelled"))});
  signal?.addEventListener("abort",cancel,{once:true});
  try{return await bounded(Promise.race([worker.recognize(canvas),abort]),45000)}
  finally{signal?.removeEventListener("abort",cancel)}
}
function scanLayout(canvas){
  const thumb=document.createElement("canvas");
  thumb.width=120;thumb.height=160;
  const ctx=thumb.getContext("2d");
  ctx.imageSmoothingQuality="high";
  ctx.drawImage(canvas,0,0,120,160);
  const pixels=ctx.getImageData(6,6,108,148).data;
  const columns=new Uint16Array(108),rows=new Uint16Array(148);
  let count=0,dark=0;
  for(let i=0;i<pixels.length;i+=4){
    const l=(pixels[i]+pixels[i+1]+pixels[i+2])/3;
    if(l<160)dark++;
    if(l>=215)continue;
    count++;columns[(i/4)%108]++;rows[Math.floor(i/432)]++;
  }
  const ink=count/(108*148);
  thumb.width=1;thumb.height=1;ctx.clearRect(0,0,1,1);
  return {ink,dark:dark/(108*148),height:rows.filter(x=>x>=16).length/148,
    width:columns.filter(x=>x>=22).length/108,vertical:Math.max(...columns)/148};
}
// Grayscale + contrast stretch + 10px white margin for faint court scans & green ledger paper.
function preprocessForOcr(src){
  const pad=10,w=src.width,h=src.height;
  const out=document.createElement("canvas");
  out.width=w+pad*2;out.height=h+pad*2;
  const ctx=out.getContext("2d");
  ctx.fillStyle="#ffffff";ctx.fillRect(0,0,out.width,out.height);
  ctx.drawImage(src,pad,pad);
  try{
    const img=ctx.getImageData(pad,pad,w,h),d=img.data;
    for(let i=0;i<d.length;i+=4){
      const g=0.299*d[i]+0.587*d[i+1]+0.114*d[i+2];
      const v=g>215?255:Math.max(0,Math.min(255,(g-128)*1.38+128));
      d[i]=d[i+1]=d[i+2]=v;
    }
    ctx.putImageData(img,pad,pad);
  }catch{ /* ignore tainted canvas */ }
  return out;
}
function releaseCanvas(c){
  if(!c)return;
  const ctx=c.getContext?.("2d");
  c.width=1;c.height=1;ctx?.clearRect(0,0,1,1);
}
// Keep the best readable pass. A weak digit is never trusted solely because
// the surrounding legal boilerplate has high recognition confidence.
export function rateScan(data){
  const score=Number(data?.confidence);
  const text=String(data?.text||"").trim();
  const weakNumber=data?.words?.some(w=>/[\d०-९]/.test(w.text)&&!(w.confidence>=75))||false;
  return {text,confidence:Number.isFinite(score)?score:0,weakNumber};
}
export async function bestScan(worker,canvas,signal,retry=()=>{}){
  const clean=preprocessForOcr(canvas);
  try{
    const run=async src=>rateScan((await recognizePage(worker,src,signal)).data);
    let best=await run(clean);
    if(!best.text||best.confidence<80||best.weakNumber){
      retry();
      const plain=await run(canvas);
      const numbers=t=>t.match(/[\d०-९]+/g)?.join(",")||"";
      const conflict=plain.confidence>=65&&best.confidence>=65&&numbers(plain.text)!==numbers(best.text);
      if(plain.text && (!best.text||plain.confidence>best.confidence))best=plain;
      if(conflict)best.weakNumber=true;
    }
    if(best.confidence<50 && scanLayout(canvas).ink>.015){
      const ctx=clean.getContext("2d");
      ctx.translate(clean.width,clean.height);ctx.rotate(Math.PI);
      ctx.drawImage(canvas,10,10);
      const rotated=await run(clean);
      if(rotated.text && rotated.confidence>best.confidence)best=rotated;
    }
    return best;
  }finally{releaseCanvas(clean)}
}
function isNoisyOrLegacyFont(s){
  const words=s.match(/[\p{L}\p{M}]{3,}/gu)||[];
  if(words.length<5||words.join('').length<s.length*0.24)return true;
  if(s.length>100&&words.join('').length<s.length*0.5&&!/\b[A-Za-z]{5,}\b(?=.*\b(?:the|of|for|and|on|to|in)\b)|[\u0900-\u097f]{4}/i.test(s))return true;
  // Detect pre-Unicode Devanagari fonts (Kruti Dev / Shivaji / Shree-Dev) that extract as ASCII symbol gibberish.
  const weird=(s.match(/[~`^|\\{}[\]<>@#$%*_+=;]/g)||[]).length;
  if(s.length>80&&weird/s.length>0.07&&!/[\u0900-\u097f]{4}/.test(s)&&!/\b(?:plaintiff|defendant|court|suit|order|notice|challan|affidavit)\b/i.test(s))return true;
  return false;
}
export async function readPages(file,progress=()=>{},recognize,signal,onMiss,layouts,preview){
  if(!file.size||file.size>128*1024*1024)throw Error('Choose a PDF up to 128 MB');
  signal?.throwIfAborted();
  const [lib,response]=await Promise.all([load(),fetch(base+'pdf.worker.min.mjs',{integrity:workerHash,credentials:'omit',signal:signal?AbortSignal.any([signal,AbortSignal.timeout(30000)]):AbortSignal.timeout(30000)})]);
  if(!response.ok)throw Error('PDF worker unavailable');
  const url=URL.createObjectURL(new Blob([await response.arrayBuffer()],{type:'text/javascript'}));
  let port,worker,task,ocr,offline=false,range;
  try{
    signal?.throwIfAborted();
    port=new Worker(url,{type:'module'});
    worker=lib.PDFWorker.create({port});
    // stopAtErrors:false allows recovery on minor xref/font quirks common in Indian court & scanner PDFs.
    const chunk=512*1024;
    let stopped=false;
    range=new lib.PDFDataRangeTransport(file.size,new Uint8Array(await file.slice(0,chunk).arrayBuffer()));
    range.abort=()=>{stopped=true};
    range.requestDataRange=(begin,end)=>{
      file.slice(begin,end).arrayBuffer().then(part=>{
        if(!stopped&&!signal?.aborted)range.onDataRange(begin,new Uint8Array(part));
      }).catch(()=>{void task?.destroy().catch(()=>{})});
    };
    task=lib.getDocument({worker,range,rangeChunkSize:chunk,disableStream:true,disableAutoFetch:true,isEvalSupported:false,useWasm:false,enableXfa:false,stopAtErrors:false,maxImageSize:16000000});
    const pdf=await bounded(task.promise,30000);
    if(pdf.numPages>1000)throw Error('Split files larger than 1000 pages');
    if(preview)return await preview(pdf);
    const pages=new Array(pdf.numPages).fill("");
    const ocrQueue=[];
    // Phase 1: Ultra-fast digital text pass across all pages first.
    for(let n=1;n<=pdf.numPages;n++){
      signal?.throwIfAborted(); progress(n,pdf.numPages,'PDF');
      const page=await bounded(pdf.getPage(n),15000);
      try{
        const content=await bounded(page.getTextContent({normalizeWhitespace:true}),15000);
        let s='',last;
        for(const item of content.items){
          if(!item.str)continue;
          const [,,,,x,y]=item.transform;
          if(last)s+=Math.abs(last.y-y)>Math.max(4,item.height*.48)?'\n':x-last.end>item.height*.18?' ':'';
          s+=item.str;last={y,end:x+item.width};
          if(s.length>80000)throw Error('Large text layer. Split the document.');
        }
        pages[n-1]=s.replace(/[ \t]+/g,' ').trim();
        if(recognize && isNoisyOrLegacyFont(pages[n-1]))ocrQueue.push(n);
      }finally{page.cleanup()}
    }
    // Phase 2: Targeted OCR only on scanned/noisy/legacy-font pages with preprocessing & per-page resilience.
    if(ocrQueue.length && recognize){
      let done=0;
      for(const n of ocrQueue){
        signal?.throwIfAborted();
        done++;
        progress(done,ocrQueue.length,'OCR');
        const page=await bounded(pdf.getPage(n),15000);
        const canvas=document.createElement('canvas');
        try{
          const view=page.getViewport({scale:1});
          const targetPx=pdf.numPages>25?1450:1900;
          const viewport=page.getViewport({scale:Math.min(2.5,targetPx/Math.max(view.width,view.height))});
          canvas.width=Math.ceil(viewport.width);canvas.height=Math.ceil(viewport.height);
          await bounded(page.render({canvas,viewport}).promise,30000);
          const shape=scanLayout(canvas);
          if(layouts)layouts[n-1]=shape;
          if(shape.ink<.001 && !pages[n-1]){onMiss?.(n);continue}
          if(offline)onMiss?.(n);
          if(!offline){
            if(!ocr){
              try{ocr=await startOcr(recognize,signal)}
              catch(initErr){signal?.throwIfAborted();if(!onMiss)throw initErr;offline=true;onMiss(n);continue}
            }
            const sideways=shape.vertical>.78&&shape.height<.35&&shape.ink<.25;
            if(sideways){
              const rotated=page.getViewport({scale:viewport.scale,rotation:(view.rotation+90)%360});
              canvas.width=Math.ceil(rotated.width);canvas.height=Math.ceil(rotated.height);
              await bounded(page.render({canvas,viewport:rotated}).promise,30000);
            }
            try{
              const data=await bestScan(ocr,canvas,signal,()=>progress(done,ocrQueue.length,"OCR retry"));
              shape.weakNumber=data.weakNumber;
              shape.confidence=data.confidence;
              if(!(data.confidence>=65)){onMiss?.(n);continue}
              const txt=data.text.slice(0,80000);
              if(/salary month|pay commission|basic pay|gross pay|net salary|वेतन पत्रक/i.test(txt))shape.pay=true;
              if(/सावकारी|अनुज्ञप्ती|money lending licen[cs]e/i.test(txt))shape.licence=true;
              if(/आधार|aadhaar|year of birth|identification authority|ओळखपत्र/i.test(txt))shape.identity=true;
              if(txt){
                const existing=pages[n-1];
                pages[n-1]=existing && existing!==txt ? existing+"\n"+txt : txt;
              }else onMiss?.(n);
            }catch{
              await ocr?.terminate().catch(()=>{});ocr=null;
              signal?.throwIfAborted();
              onMiss?.(n);
            }
          }
        }catch{
          signal?.throwIfAborted();
          if(!onMiss)throw Error("Page rendering failed");
          onMiss(n);
        }finally{
          releaseCanvas(canvas);page.cleanup();
        }
      }
    }
    return pages;
  }finally{
    await ocr?.terminate().catch(()=>{});
    range?.abort();
    if(task)await bounded(task.destroy(),3000).catch(()=>{});
    worker?.destroy();port?.terminate();URL.revokeObjectURL(url);
  }
}
