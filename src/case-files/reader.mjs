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
function bounded(promise,ms){
  let timer;
  return Promise.race([promise,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Document processing timed out')),ms)})]).finally(()=>clearTimeout(timer));
}
export async function readPages(file,progress=()=>{},recognize,signal){
  if(!file.size||file.size>32*1024*1024)throw Error('Choose a PDF up to 32 MB');
  const [lib,response]=await Promise.all([load(),fetch(base+'pdf.worker.min.mjs',{integrity:workerHash,credentials:'omit',signal:AbortSignal.timeout(30000)})]);
  if(!response.ok)throw Error('PDF worker unavailable');
  const url=URL.createObjectURL(new Blob([await response.arrayBuffer()],{type:'text/javascript'}));
  let port,worker,task,ocr;
  try{
    signal?.throwIfAborted();
    port=new Worker(url,{type:'module'});
    worker=lib.PDFWorker.create({port});
    task=lib.getDocument({worker,data:new Uint8Array(await file.arrayBuffer()),isEvalSupported:false,useWasm:false,enableXfa:false,stopAtErrors:true,maxImageSize:16000000});
    const pdf=await bounded(task.promise,30000),pages=[];
    if(pdf.numPages>220)throw Error('Split files larger than 220 pages');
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
        if(recognize && (words.length<12||words.join('').length<s.length*.28)){
          progress(n,pdf.numPages,'OCR');
          const canvas=document.createElement('canvas'),view=page.getViewport({scale:1});
          const viewport=page.getViewport({scale:Math.min(2.5,1850/Math.max(view.width,view.height))});
          canvas.width=Math.ceil(viewport.width);canvas.height=Math.ceil(viewport.height);
          try{
            await bounded(page.render({canvas,viewport}).promise,30000);
            ocr??=await bounded(recognize(),60000);
            const {data}=await bounded(ocr.recognize(canvas),45000);
            if(data.text.trim()&&data.confidence>=50)s=data.text;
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
