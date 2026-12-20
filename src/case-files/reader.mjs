// PDF bytes never leave the browser. Only static, versioned resources are fetched.
const base='https://cdn.jsdelivr.net/npm/pdfjs-dist@5.6.205/build/';
const mainHash='sha384-sfVIUNurWp6s9lXJDrPCvC2JDtjF871M0ER6b5/miQp0vmd0DMcYNG9T/P3JWHSk';
const workerHash='sha384-r+v7valyP+Zngo8+Z4PXjhQQPVmnAGB76tYU0BRrtcyH5ueek2POzl/YQtvRmVBB';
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
  return {ink,dark:dark/(108*148),height:rows.filter(x=>x>=16).length/148,
    width:columns.filter(x=>x>=22).length/108,vertical:Math.max(...columns)/148};
}
export async function readPages(file,progress=()=>{},recognize,signal,onMiss,layouts,preview){
  if(!file.size||file.size>32*1024*1024)throw Error('Choose a PDF up to 32 MB');
  const [lib,response]=await Promise.all([load(),fetch(base+'pdf.worker.min.mjs',{integrity:workerHash,credentials:'omit',signal:AbortSignal.timeout(30000)})]);
  if(!response.ok)throw Error('PDF worker unavailable');
  const url=URL.createObjectURL(new Blob([await response.arrayBuffer()],{type:'text/javascript'}));
  let port,worker,task,ocr,offline=false;
  try{
    signal?.throwIfAborted();
    port=new Worker(url,{type:'module'});
    worker=lib.PDFWorker.create({port});
    task=lib.getDocument({worker,data:new Uint8Array(await file.arrayBuffer()),isEvalSupported:false,useWasm:false,enableXfa:false,stopAtErrors:true,maxImageSize:16000000});
    const pdf=await bounded(task.promise,30000),pages=[];
    if(pdf.numPages>220)throw Error('Split files larger than 220 pages');
    if(preview)return await preview(pdf);
    for(let n=1;n<=pdf.numPages;n++){
      signal?.throwIfAborted(); progress(n,pdf.numPages);
      const page=await bounded(pdf.getPage(n),15000);
      try{
        const content=await bounded(page.getTextContent(),15000);
        let s='',last;
        for(const item of content.items){
          if(!item.str)continue;
          const [,,,,x,y]=item.transform;
          if(last)s+=Math.abs(last.y-y)>Math.max(4,item.height*.48)?'\n':x-last.end>item.height*.18?' ':'';
          s+=item.str;last={y,end:x+item.width};
          if(s.length>80000)throw Error('Large text layer. Split the document.');
        }
        const words=s.match(/[\p{L}\p{M}]{3,}/gu)||[];
        const noisy=words.length<5||words.join('').length<s.length*.24||
          (s.length>100&&words.join('').length<s.length*.5&&!/\b[A-Za-z]{5,}\b(?=.*\b(?:the|of|for|and|on|to|in)\b)|[\u0900-\u097f]{4}/i.test(s));
        if(recognize && noisy && (!offline||layouts)){
          progress(n,pdf.numPages,'OCR');
          const canvas=document.createElement('canvas'),view=page.getViewport({scale:1});
          const viewport=page.getViewport({scale:Math.min(2.5,(pdf.numPages>20?1250:1850)/Math.max(view.width,view.height))});
          canvas.width=Math.ceil(viewport.width);canvas.height=Math.ceil(viewport.height);
          try{
            await bounded(page.render({canvas,viewport}).promise,30000);
            const shape=scanLayout(canvas);
            if(layouts)layouts[n-1]=shape;
            if(!offline){
              const sideways=shape.vertical>.78&&shape.height<.35&&shape.ink<.25;
              ocr??=await bounded(recognize(),60000);
              if(sideways){
                const rotated=page.getViewport({scale:viewport.scale,rotation:(view.rotation+90)%360});
                canvas.width=Math.ceil(rotated.width);canvas.height=Math.ceil(rotated.height);
                await bounded(page.render({canvas,viewport:rotated}).promise,30000);
              }
              const {data}=await bounded(ocr.recognize(canvas),45000);
              if(/salary month|pay commission|basic pay|gross pay|net salary|वेतन पत्रक/i.test(data.text))shape.pay=true;
              if(/सावकारी|अनुज्ञप्ती|money lending licen[cs]e/i.test(data.text))shape.licence=true;
              if(/आधार|aadhaar|year of birth|identification authority|ओळखपत्र/i.test(data.text))shape.identity=true;
              if(data.text.trim()&&data.confidence>=50){
                // Retain existing identifiers and facts when OCR supplements a thin text layer.
                s=s.trim()?s+"\n"+data.text:data.text;
              }
              else onMiss?.();
            }
          }catch(error){
            signal?.throwIfAborted();
            if(!onMiss)throw error;
            offline=true;onMiss();
          }finally{canvas.width=canvas.height=0}
        }
        pages.push(s.replace(/[ \t]+/g,' ').trim());
      }finally{page.cleanup()}
    }
    return pages;
  }finally{
    await ocr?.terminate().catch(()=>{});
    if(task)await bounded(task.destroy(),3000).catch(()=>{});
    worker?.destroy();port?.terminate();URL.revokeObjectURL(url);
  }
}
