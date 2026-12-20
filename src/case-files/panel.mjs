import {analyse,pdfCorrections,documentGroups,canonicalSuit,matchCases,compatible,hashFile,restoreFile,reviewedCase,refillFromExistingFile,slots,readIndex} from '../features/case-intake.js';
import {stage,pending,resume,recover,cancel,offlineCases,rememberCases} from './inbox.mjs';
import {installPack,createOcr} from './pack.mjs';
const FIELD_LABELS={
  award:"कोर्ट मंजूर रक्कम (₹)",courtInterestStartDate:"कोर्ट व्याज सुरू",
  borrowerName:"प्रतिवादी नाव (Defendant)",cnr:"CNR क्र.",caseNo:"केस क्र.",courtName:"कोर्टाचे नाव",
  claimAmount:"दावा रक्कम (₹)",challan:"कोर्ट फी चलन (₹)",challanGrn:"GRN क्र.",loanDate:"कर्ज दिनांक",
  noticeDate:"नोटीस दिनांक",filingDate:"दाखल दिनांक",hearing:"पुढील सुनावणी",decreeDate:"हुकूमनामा दिनांक",
  chequeBounceDate:"चेक बाऊन्स दिनांक",advocateName:"वकील नाव",advocateMobile:"वकील मोबाईल",
  oppositeAdvocate:"विरुद्ध वकील",judgeName:"न्यायाधीश",trackingNo:"पोस्ट RPAD क्र.",
  plaintiff:"वादी नाव (Plaintiff)",constitutedAttorney:"मुखत्यार (CA/POA)",
  defendantResidenceAddr:"प्रतिवादी घरचा पत्ता",defendantOfficeAddr:"प्रतिवादी ऑफिस पत्ता",
  defendantEmpId:"प्रतिवादी Emp ID",garnisheeEmployer:"नोकरीचे ठिकाण (Garnishee)",
  garnisheeNetSalary:"निव्वळ पगार (₹)",claimedRate:"मागणी व्याज (%)",courtInterestPct:"कोर्ट मंजूर व्याज (%)",
  decreePrincipal:"हुकूमनामा मुद्दल (₹)",serviceResult:"समन्स स्थिती",licenseNo:"परवाना क्र."
};
function el(tag,text='',parent){
  const node=document.createElement(tag);
  node.textContent=text;
  parent?.append(node);
  return node;
}
function option(sel,label,value){sel.add(new Option(label,value))}
function button(parent,title,fn){
  const b=el('button',title,parent);b.type='button';
  b.onclick=async()=>{if(b.disabled)return;b.disabled=true;try{await fn()}catch(e){alert(e.message)}finally{b.disabled=false}};
  return b;
}
function pageList(tags){
  const groups=[];
  for(const [i,t] of tags.entries()){
    if(groups.at(-1)?.tag===t)groups.at(-1).end=i+1;
    else groups.push({tag:t,start:i+1,end:i+1});
  }
  return groups;
}
export async function openFiles(api){
  const {check,borrowers}=api;
  let selected=api.selected;
  if(!navigator.onLine && !api.cases.length)api.cases=await offlineCases(api);
  const cases=[...api.cases], queue=[];
  let savedId="", previewUrl="";
  const release=()=>{if(previewUrl)URL.revokeObjectURL(previewUrl);previewUrl=""};
  check();
  const root=el('dialog','',document.body);
  root.style.cssText='box-sizing:border-box;overflow-wrap:anywhere;width:min(94vw,650px);max-height:88vh;overflow:auto;padding:18px;border:1px solid #8293a2;border-radius:14px;color:CanvasText;background:Canvas';
  root.classList.add("case-file-review");
  el("style",`
    dialog.case-file-review :is(input,select,button){box-sizing:border-box;max-width:100%;min-width:0}
    dialog.case-file-review label{display:block;margin:10px 0}
    dialog.case-file-review label input:not([type=checkbox]){display:block;width:100%}
    dialog.case-file-review [data-pending]{margin:6px 0;font-weight:600}
    dialog.case-file-review [data-page]{border-bottom:1px solid #8996a655;display:grid;grid-template-columns:2em 1fr;align-items:center}
    dialog.case-file-review [data-page] small{grid-column:1/-1}
    dialog.case-file-review [data-page] select{width:100%}
    dialog.case-file-review button:disabled{opacity:.6}
  `,root);
  let busy=false, saving=false;
  const controller=new AbortController();
  const guard=setInterval(()=>{try{check()}catch{root.close()}},500);
  root.addEventListener('close',()=>{controller.abort();clearInterval(guard)});

  root.oncancel=e=>{if(saving)e.preventDefault()};
  root.onclose=()=>{
    release();root.remove();
    if(!navigator.onLine){
      window.addEventListener("online",async()=>{
        try{
          check();
          if(!(await pending(api)).length)return;
          await resume(api,()=>{},updated);
          if(savedId){check();await api.refresh(savedId)}
        }catch{/* Locked or conflicted. The encrypted inbox stays available. */}
      },{once:true});
    }
    if(savedId){try{check();void api.refresh(savedId).catch(e=>alert(e.message))}catch{/* session ended */}}
  };
  button(root,'Close',()=>{if(!saving)root.close()});
  el('h3',selected?.borrowerName||'📥 Smart PDF Auto-Import',root);
  el('p','PDF, JPG, PNG किंवा WebP निवडा. सर्व तपशील व कागदपत्रे आपोआप भरली जातील.',root);
  for(const r of selected?.caseFiles||[]){
    const details=el('details','',root);
    el('summary',r.fileName+' · '+r.tags.length+' pages',details);
    if(r.reviewPages?.length)el("p","OCR तपासा · पान "+r.reviewPages.join(", "),details);
    if(r.inferred?.length)el("p","Layout suggestions · p. "+r.inferred.join(", "),details);
    for(const [k,v] of Object.entries(r.fields))el('div',(FIELD_LABELS[k]||k)+' · '+v+' (प. '+(r.source[k]||'manual')+')',details);
    for(const event of r.events||[])el("p",event.kind+" · प. "+event.page+" · "+Object.values(event.facts).join(" · "),details);
    button(details,"पुन्हा स्कॅन व दुरुस्ती",async()=>{
      if(busy)return;
      busy=input.disabled=true;
      try{
        const pdf=await restoreFile(r,id=>{check();return api.read(selected.id,id)});
        check();
        if(root.open)await processFile(new File([pdf],r.fileName,{type:pdf.type}),selected);
      }finally{busy=input.disabled=false}
    });
    for(const g of documentGroups(r))button(details,g.title+' · '+g.start+'–'+g.end,
      ()=>showGroup({...api,selected,record:r,group:g}));
  }
  const input=el('input','',root);input.type='file';input.multiple=true;input.accept='.pdf,.jpg,.jpeg,.png,.webp';
  const status=el('p','',root),result=el('section','',root);

  const savedRows=el("section","",root);
  const progress=(label,n,total)=>{status.textContent=label+" "+n+" / "+total};
  function updated(saved){
    savedId=saved.id;
    const idx=cases.findIndex(row=>row.id===saved.id);
    if(idx<0)cases.push(saved);else cases[idx]=saved;
    if(selected?.id===saved.id)selected=saved;
    void rememberCases(api,cases).catch(()=>{});
  }
  async function paintQueue(){
    const rows=await pending(api);
    check();
    savedRows.replaceChildren();
    if(rows.length)el("strong","Device वर सुरक्षित · Sync बाकी "+rows.length,savedRows);
    for(const row of rows){
      el("p",row.name+" · "+row.done+"/"+row.total,savedRows);
      button(savedRows,"मूळ फाईल डाउनलोड",async()=>{
        const file=await recover(api,row.id);check();
        const a=el("a");a.download=file.name;a.href=URL.createObjectURL(file);a.click();
        setTimeout(()=>URL.revokeObjectURL(a.href),15000);
      });
      button(savedRows,"Queue मधून काढा",async()=>{
        if(busy||!confirm("या डिव्हाइसवरील प्रलंबित प्रत काढायची? आधी मूळ फाईल डाउनलोड करा."))return;
        await cancel(api,row.id);await paintQueue();
      });
    }
    return rows.length;
  }
  async function sync(){
    if(busy||!root.open||!navigator.onLine)return;
    input.disabled=busy=true;
    try{
      if(await paintQueue()){
        await resume(api,progress,updated);
        status.textContent="Sync पूर्ण";
      }
    }catch(e){status.textContent=e.message}
    finally{input.disabled=busy=false;await paintQueue().catch(()=>{})}
  }
  button(root,"Sync / Resume",sync);
  button(root,"Offline PDF + मराठी OCR तयार करा",async()=>{
    if(busy)return;
    input.disabled=busy=true;
    try{
      await installPack((n,t)=>progress("Offline",n,t));check();
      await rememberCases(api,cases);
      status.textContent="Offline PDF + OCR तयार";
    }finally{input.disabled=busy=false}
  });
  window.addEventListener("online",sync,{signal:controller.signal});
  const batch=el("p","",root);
  const skip=button(root,"पुढील फाईल",async()=>{if(!busy&&queue.length)await processFile(queue.shift())});
  skip.hidden=true;
  async function processFile(file,refillTarget=null){
    release();result.replaceChildren();
    batch.textContent=file.name+" · उर्वरित "+queue.length;
    skip.hidden=!queue.length;
    input.disabled=busy=true;
    try{
      check();
      const header=new Uint8Array(await file.slice(0,8).arrayBuffer());
      const webp=await file.slice(0,4).text()==="RIFF"&&await file.slice(8,12).text()==="WEBP";
      const kind=webp?"image/webp":header[0]===255&&header[1]===216&&header[2]===255?"image/jpeg":
        header.join(",")==="137,80,78,71,13,10,26,10"?"image/png":(await file.slice(0,5).text()==="%PDF-"?"application/pdf":"");
      if(!kind||file.size>(kind==="application/pdf"?128:32)*1024*1024)throw Error("PDF up to 128 MB or JPG/PNG/WebP up to 32 MB");
      status.textContent="फाईल तपासत आहे…";
      const sha256=await hashFile(file,()=>{check();controller.signal.throwIfAborted()});
      const existing=refillTarget?null:cases.find(c=>c.caseFiles?.some(r=>r.sha256===sha256));
      if(existing&&selected&&existing.id!==selected.id)throw Error("PDF आधीच दुसऱ्या केसमध्ये आहे");
      if(existing){
        status.textContent="आधीच अपलोड आहे · "+[existing.borrowerName,existing.caseNo,existing.cnr].filter(Boolean).join(" · ");
        button(result,"📂 सेव्ह केलेली कागदपत्रे उघडा",async()=>{check();root.close();await api.refresh(existing.id,true)});
        button(result,"🔄 पुन्हा स्कॅन व दुरुस्ती",async()=>{await processFile(file,existing)});
        return;
      }
      const {readPages}=await import('./reader.mjs');
      let missed=false;
      const reviewPages=new Set();
      const layouts=[];
      let pages;
      if(kind!=="application/pdf"){
        status.textContent="OCR · 1 / 1";
        const image=await createImageBitmap(file);
        let worker;
        try{
          check();controller.signal.throwIfAborted();
          const scale=Math.min(1,2100/Math.max(image.width,image.height));
          const canvas=document.createElement("canvas");
          canvas.width=Math.ceil(image.width*scale);canvas.height=Math.ceil(image.height*scale);
          canvas.getContext("2d").drawImage(image,0,0,canvas.width,canvas.height);
          const {startOcr,bestScan}=await import("./reader.mjs");
          worker=await startOcr(createOcr,controller.signal);
          controller.signal.throwIfAborted();
          const data=await bestScan(worker,canvas,controller.signal);
          layouts[0]={confidence:data.confidence,weakNumber:data.weakNumber};
          pages=[data.confidence>=65?(data.text||"").slice(0,80000):""];
          missed=!pages[0];
          canvas.width=1;canvas.height=1;
        }catch{pages=[""];missed=true}finally{image.close();await worker?.terminate().catch(()=>{})}
      }else pages=await readPages(file,(n,total,phase="PDF")=>{check();status.textContent=phase+" · "+n+" / "+total},async()=>{check();return createOcr()},controller.signal,n=>{missed=true;reviewPages.add(n)},layouts);
      if(missed&&pages.length===1)reviewPages.add(1);
      layouts.forEach((l,i)=>{if(l?.weakNumber)reviewPages.add(i+1)});
      if(!root.open)return;
      check();
      const data=analyse(pages,layouts),match=matchCases(cases,data);
      if(match.blocked)throw Error('Multiple CNRs or duplicate case records. Review separately.');
      const locked=refillTarget||selected;
      if(locked&&(!compatible(locked,data.fields)||(match.exact&&match.candidates[0].id!==locked.id)))throw Error('CNR belongs to another case');
      const suggestion=locked||(match.exact?match.candidates[0]:data.tags.includes("Execution")?null:match.suggested);
      status.textContent=refillTarget?'पुन्हा स्कॅन पूर्ण · तपशील तपासा':match.exact?'CNR जुळला':selected?'निवडलेली केस':suggestion?'जुळणारी केस सुचवली · तपासून सेव्ह करा':'तपशील तयार आहेत · सेव्ह करा';
      if(data.inferred.length)el("p","लेआउट अंदाज · प. "+data.inferred.join(", "),result);
      if(reviewPages.size)el("p","OCR तपासा · पान "+[...reviewPages].sort((a,b)=>a-b).join(", "),result);
      if(missed)el("p","काही पानांचे OCR अपूर्ण आहे. सेव्ह करण्यापूर्वी तपासा.",result);
      if(!pages.some(t=>/[\p{L}]{2}/u.test(t)))el("p","मजकूर सापडला नाही. मूळ फाईल सेव्ह होईल.",result);
      const target=el('select','',result);
      option(target,'केस निवडा','');
      for(const c of locked?[locked]:match.exact?match.candidates:[...new Set([...match.candidates,...cases])]){
        if(compatible(c,data.fields))option(target,[c.borrowerName,c.caseNo,c.cnr,c.status].filter(Boolean).join(' · '),c.id);
      }
      if(!locked&&!match.exact)option(target,'✨ नवीन केस तयार करा (New Case)','+');
      if(suggestion)target.value=suggestion.id;
      else if(!locked&&!match.exact&&!match.candidates.length&&data.fields.borrowerName)target.value='+';
      const type=el('select','',result);
      for(const t of ['summary37','civil','execution','ni138','notice'])option(type,t,t);
      const joinedFirst=pages.slice(0,5).join("\n");
      if(data.tags.includes("Execution"))type.value="execution";
      else if(/section\s*138\b|n\.?i\.?\s*act/i.test(joinedFirst))type.value="ni138";
      else if(/sum(?:mary)?\s*(?:civil\s*)?suit|order\s*(?:xxxvii|37)/i.test(joinedFirst))type.value="summary37";
      else type.value="civil";
      const parent=el("select","",result);
      option(parent,"मूळ केस (दरखास्त असल्यास)…","");
      for(const c of cases)if(c.caseType!=="execution"&&c.id!==locked?.id)option(parent,[c.borrowerName,c.caseNo,c.cnr].filter(Boolean).join(" · "),c.id);
      const changes=el("p","",result);
      function showTarget(){
        type.hidden=target.value!=="+";
        const c=cases.find(x=>x.id===target.value);
        parent.hidden=(c?.caseType||type.value)!=="execution";
        parent.value=c?.parentCaseId||"";
        const differences=Object.entries(data.fields).filter(([key,v])=>c?.[key]!=null&&c[key]!==""&&String(c[key])!==String(v));
        changes.textContent=differences.map(([k,v])=>(FIELD_LABELS[k]||k)+" · जुने "+c[k]+" / PDF "+v).join(" | ");
      }
      type.onchange=target.onchange=showTarget;showTarget();
      el('h4','ऑटो-फिल तपशील (Auto-filled details)',result);
      if(data.conflicts.length)el("p","विसंगत मूल्ये वगळली · "+data.conflicts.join(", "),result);
      const extra=el("details","",result);
      el("summary","न मिळालेले तपशील भरा",extra);
      const editors=new Map();
      const sourceBox=el("details","",result);
      el("summary","PDF मधील मूळ मजकूर शोधा",sourceBox);
      const search=el("input","",sourceBox);search.type="search";search.placeholder="नाव, दिनांक, रक्कम…";
      const hits=el("div","",sourceBox);
      function showSource(n,value){
        sourceBox.open=true;hits.replaceChildren();
        const a=el("a","पान "+n+" उघडा",hits);a.href=previewUrl+"#page="+n;a.target="_blank";a.rel="noopener";
        const t=pages[n-1]||"",at=t.toLowerCase().indexOf(value.toLowerCase());
        const excerpt=el("p","",hits);
        excerpt.append(t.slice(Math.max(0,at-150),Math.max(0,at)));
        if(at>=0)el("mark",t.slice(at,at+value.length),excerpt);
        excerpt.append(t.slice(at<0?0:at+value.length,Math.max(0,at)+300));
        sourceBox.scrollIntoView({block:"nearest"});
      }
      search.oninput=()=>{
        hits.replaceChildren();const q=search.value.trim().toLowerCase();if(!q)return;
        pages.forEach((p,i)=>{if(p.toLowerCase().includes(q))button(hits,"पान "+(i+1),()=>showSource(i+1,q))});
      };
      for(const k of new Set(["borrowerName","cnr","caseNo","courtName","claimAmount","challan","challanGrn","loanDate","noticeDate","filingDate","hearing","advocateName","advocateMobile","trackingNo",...Object.keys(FIELD_LABELS),...Object.keys(data.fields)])){
        const host=["borrowerName","cnr","caseNo","courtName","claimAmount"].includes(k)||data.fields[k]?result:extra;
        const cell=el("label",(FIELD_LABELS[k]||k)+(data.source[k]?" · प. "+data.source[k]:" · manual"),host);
        if(data.source[k]){
          const n=data.source[k],confidence=layouts[n-1]?.confidence;
          button(host,"मूळ पान "+n+(confidence!=null?" · OCR "+Math.round(confidence)+"%":""),()=>showSource(n,data.fields[k]));
        }
        const field=el("input","",cell);field.value=data.fields[k]||"";field.maxLength=150;
        field.readOnly=k==="cnr"&&Boolean(field.value);editors.set(k,field);
      }
      for(const event of data.events)el("p",event.kind+" · प. "+event.page+" · "+Object.entries(event.facts).map(([k,v])=>k+" "+v).join(" · "),result);
      const tags=[...data.tags];
      const categoryNames=new Set(cases.flatMap(c=>(c.caseFiles||[]).flatMap(r=>Object.values(r.categories||{}))));
      const categories={};
      for(const [i,txt] of pages.entries()){
        if(data.tags[i]!=="Review")continue;
        const heading=txt.trim().split("\n")[0].replace(/\s+/g," ").trim().toLowerCase();
        const reuse=[...categoryNames].find(x=>x && x.toLowerCase()===heading);
        if(reuse)categories[i+1]=reuse;
      }
      const options=el("datalist","",result);options.id="caseDocTypes";
      for(const name of categoryNames)el("option",name,options).value=name;
      const preview=el('a','मूळ फाईल पहा (Review)',result);
      preview.href=previewUrl=URL.createObjectURL(file.slice(0,file.size,kind));preview.target='_blank';preview.rel='noopener noreferrer';

      const summary=el("p","",result);
      summary.dataset.pending="";summary.setAttribute("role","status");
      const advanced=el("details","",result);
      el("summary","कागदपत्रे विभाग · बदल करायचे असल्यास",advanced);
      advanced.addEventListener("toggle",function buildEditor(){
        if(!advanced.open)return;
        advanced.removeEventListener("toggle",buildEditor);
        const controls=[];
        const all=el('select','',advanced);option(all,'Assign page range…','');
        const start=el("input","",advanced),end=el("input","",advanced);
        for(const x of [start,end]){x.type="number";x.min="1";x.max=String(pages.length);x.value="1";x.style.width="5em"}
        start.setAttribute("aria-label","From page");end.setAttribute("aria-label","To page");
        for(const slot of slots)option(all,slot,slot);
        button(advanced,"Apply range",()=>{
          if(!all.value||!start.checkValidity()||!end.checkValidity()||!start.value||!end.value||+end.value<+start.value)throw Error("Check page range");
          tags.fill(all.value,+start.value-1,+end.value);
          for(const x of controls.slice(+start.value-1,+end.value))x.value=all.value;
          updateReview();
        });
        const list=el('div','',advanced);list.style.cssText='max-height:32vh;overflow:auto';
        for(const [i,tag] of data.tags.entries()){
          const row=el('div','',list);row.style.padding='5px';row.dataset.page=String(i+1);
          el('b',(i+1)+'  ',row);
          const s=el('select','',row);controls.push(s);
          for(const slot of slots)option(s,slot,slot);
          s.value=tag;
          s.setAttribute("aria-label","Page "+(i+1));
          s.addEventListener("change",()=>{tags[i]=s.value;updateReview()});
          const category=el("input","",row);category.setAttribute("list",options.id);
          category.placeholder="स्वतःचा कागदपत्र प्रकार";category.maxLength=80;
          category.value=categories[i+1]||data.titles[i+1]||"";
          category.oninput=()=>{categories[i+1]=category.value.trim()};
          el('small',' '+(pages[i].slice(0,90)||'Scan • review manually'),row);
        }
        const indexLabel=el('label','Optional saved page index (.json) ',advanced);
        const indexInput=el('input','',indexLabel);
        indexInput.type='file';indexInput.accept='.json';
        indexInput.onchange=async()=>{
          const f=indexInput.files[0];if(!f||busy)return;
          save.disabled=input.disabled=true;
          try{
            if(f.size>65536)throw Error('Index is too large');
            const loaded=readIndex(JSON.parse(await f.text()),sha256,controls.length);
            tags.splice(0,tags.length,...loaded);
            controls.forEach((s,i)=>s.value=tags[i]);
            status.textContent='Index verified against PDF · '+tags.length+' pages';
          }catch(e){status.textContent=e.message}
          finally{save.disabled=input.disabled=false;updateReview()}
        };
        button(advanced,'Export page index',()=>{
          const groups=pageList(tags).map(({tag,start,end})=>({from:start,to:end,slot:tag}));
          const a=el('a');a.download='case-index.json';a.href=URL.createObjectURL(new Blob([JSON.stringify({version:1,sha256,groups})],{type:'application/json'}));
          a.click();setTimeout(()=>URL.revokeObjectURL(a.href),10000);
        });
      });
      function updateReview(){
        const pending=tags.filter(t=>t==="Review").length;
        summary.textContent=(tags.length-pending)+" / "+tags.length+" पाने ओळखली"+(pending?" · "+pending+" अस्पष्ट पाने मूळ फाईलसह जतन":"");
      }
      const label=el("label","",result);
      const apply=el("input","",label);apply.type="checkbox";apply.checked=true;
      label.append(" रिकामे केस तपशील ऑटो-फिल करा");
      el("p","जुनी माहिती बदलण्याआधी फरक तपासा. मूळ PDF जतन होईल.",result);
      const save=button(result,refillTarget?'✅ तपशील अपडेट करा':'✅ सेव्ह व फाईल करा',async()=>{
        check();
        if(busy)return;
        if(!target.value)throw Error('कृपया केस निवडा');
        const fields=Object.fromEntries([...editors].map(([k,inp])=>[k,inp.value.trim()]).filter(([,v])=>v));
        if(fields.cnr){
          fields.cnr=fields.cnr.replace(/[\s-]/g,"").toUpperCase();
          if(!/^[A-Z0-9]{16}$/.test(fields.cnr))throw Error("Check CNR");
          if(cases.some(x=>x.id!==target.value&&x.cnr?.replace(/[\s-]/g,"").toUpperCase()===fields.cnr))throw Error("CNR belongs to another case");
        }
        if(target.value==="+"&&!fields.borrowerName)throw Error("प्रतिवादीचे नाव टाका");
        const c=refillTarget||(target.value==='+'?api.create(fields.borrowerName,type.value,fields.cnr,sha256):cases.find(x=>x.id===target.value));
        if(!c||(!apply.checked&&!c.cnr&&fields.cnr))throw Error('Confirm CNR before creating a case');
        if(c.caseNo && fields.caseNo && canonicalSuit(c.caseNo)!==canonicalSuit(fields.caseNo) &&
          !confirm("भिन्न केस क्रमांक "+c.caseNo+" / "+fields.caseNo+". मूळ कागदपत्र तपासले आहे का?"))return;
        if(c.borrowerName&&fields.borrowerName&&fields.borrowerName.toLowerCase()!==c.borrowerName.toLowerCase()&&!confirm("वेगळी नावे: "+c.borrowerName+" / "+fields.borrowerName+". खात्री आहे का?"))return;
        if(!refillTarget&&target.value==="+"&&match.candidates.length&&!confirm("समान नावाची केस आधीच आहे. वेगळी नवीन केस बनवायची का?"))return;
        if(apply.checked && reviewPages.size && !confirm("OCR अस्पष्ट आहे. नाव, केस क्रमांक व आर्थिक तपशील मूळ फाईलवरून तपासले का?"))return;
        if(apply.checked && ["award","decreePrincipal","courtInterestPct","courtInterestStartDate","claimAmount","challan","hearing","garnisheeNetSalary"].some(k=>fields[k]) &&
          !confirm("रक्कम, व्याज आणि तारखा मूळ कागदपत्राशी तपासल्या आहेत का?"))return;
        const previous=c.caseFiles?.find(f=>f.sha256===sha256);
        const corrections=apply.checked?pdfCorrections(c,fields,previous):{};
        const diff=Object.entries(corrections).map(([k,v])=>k+" · "+v.from+" → "+v.to);
        const replace=target.value!=="+"&&diff.length&&confirm("PDF नुसार बदल स्वीकारायचे? Cancel केल्यास फक्त रिकामे तपशील भरतील.\n"+diff.join("\n"));
        const staged=[],record={sha256,mime:kind,roles:data.roles.map((role,i)=>tags[i]===data.tags[i]?role:"Review"),
          categories,reviewPages:[...reviewPages],manualPages:tags.flatMap((t,i)=>t===data.tags[i]?[]:[i+1]),
          manualFields:[...editors.keys()].filter(k=>fields[k]!==data.fields[k]),
          starts:data.starts,titles:Object.fromEntries(Object.entries(data.titles).filter(([n])=>tags[n-1]==="Review")),
          fileName:file.name.slice(0,180),tags:[...tags],inferred:data.inferred.filter(n=>tags[n-1]===data.tags[n-1]),
          fields,events:data.events.map(e=>({...e,kind:tags[e.page-1]})),originalFields:data.fields,source:data.source,
          pageTexts:data.pageTexts,verified:false,pageSubDocIds:staged,uploadedAt:new Date().toISOString()};
        const next=refillTarget
          ?refillFromExistingFile(c,fields,record,apply.checked,borrowers)
          :reviewedCase(c,fields,record,apply.checked,borrowers);
        if(replace){
          for(const [k,v] of Object.entries(corrections)){
            if(k.startsWith("legalMeta."))next.legalMeta={...next.legalMeta,[k.slice(10)]:v.to};
            else next[k]=v.to;
          }
          const saved=next.caseFiles.find(f=>f.sha256===sha256);
          saved.corrections=[...(previous?.corrections||[]),{at:record.uploadedAt,changes:corrections}];
        }
        if(target.value==="+" && apply.checked && fields.claimAmount)next.claimAmount=api.amount(fields.claimAmount);
        if(!parent.hidden&&parent.value&&next.caseType==="execution")next.parentCaseId=parent.value;
        if(new TextEncoder().encode(JSON.stringify(next)).length+Math.ceil(file.size/450000)*40>949000)
          throw Error("Case metadata limit · upload cancelled before transfer");
        saving=true;
        input.disabled=busy=true;save.disabled=true;
        try{
          if(refillTarget){
            if(!navigator.onLine)throw Error("Rescan needs connection");
            updated(await api.save(next));
          }else{
            const id=await stage(api,next,file,progress);
            try{
              if(navigator.onLine)await resume(api,progress,updated,id);
              else status.textContent="Device वर सुरक्षित · Sync बाकी";
            }catch(e){status.textContent="Sync बाकी · "+e.message}
            const left=await paintQueue();
            if(left && !queue.length){result.replaceChildren();return}
          }
        }finally{input.disabled=busy=saving=false}
        if(!root.open)return;
        if(queue.length){await processFile(queue.shift());return}
        root.close();
      });
      updateReview();
    }catch(e){status.textContent=e.message}finally{input.disabled=busy=false}
  }

  input.onchange=async()=>{
    if(busy)return;
    queue.splice(0,queue.length,...(api.initial?[api.initial]:Array.from(input.files)));
    api.initial=null;input.value="";
    const file=queue.shift();if(!file)return;
    await processFile(file,null);
  };
  root.showModal();
  if(!navigator.onLine)status.textContent="Offline · तपासून सेव्ह केलेल्या फाईल्स Sync साठी ठेवण्यात येतील";
  if(api.initial)void input.onchange();
  else if(navigator.onLine)void sync();
  else void paintQueue().catch(e=>{status.textContent=e.message});
}

// Keep only the current page in memory. Reuse one PDF worker until the dialog closes.
export async function showGroup(api){
  const {selected:c,record,group:g,check}=api;
  check();
  const dialog=el("dialog","",document.body);
  dialog.style.cssText="width:min(96vw,780px);max-height:90vh;box-sizing:border-box;overflow:auto;padding:12px;color:CanvasText;background:Canvas;border-radius:12px";
  const controller=new AbortController();
  let url;
  const guard=setInterval(()=>{try{check()}catch{dialog.close()}},500);
  dialog.onclose=()=>{controller.abort();clearInterval(guard);if(url)URL.revokeObjectURL(url);dialog.remove()};
  button(dialog,"Close",()=>dialog.close());
  el("strong",g.title+" · "+g.role,dialog);
  const status=el("p","Verifying original…",dialog);
  dialog.showModal();
  try{
    const pdf=await restoreFile(record,id=>{check();controller.signal.throwIfAborted();return api.read(c.id,id)});
    check();if(!dialog.open)return;
    url=URL.createObjectURL(pdf);
    const link=el("a","Download original · "+record.fileName,dialog);
    link.href=url;link.download=record.fileName;
    if(pdf.type!=="application/pdf"){
      const image=el("img","",dialog);image.style.width="100%";image.src=url;status.textContent="Verified original";return;
    }
    const {readPages}=await import("./reader.mjs");
    await readPages(pdf,undefined,undefined,controller.signal,undefined,undefined,async doc=>{
      check();controller.signal.throwIfAborted();
      let at=api.page>=g.start&&api.page<=g.end?api.page:g.start;
      const prev=el("button","← Previous",dialog),next=el("button","Next →",dialog);
      prev.onclick=()=>draw(at-1).catch(e=>{status.textContent=e.message});
      next.onclick=()=>draw(at+1).catch(e=>{status.textContent=e.message});
      const jump=el("select","",dialog);
      for(let i=1;i<=record.tags.length;i++)option(jump,(i>=g.start&&i<=g.end?"✓ ":"")+"पान "+i,i);
      jump.onchange=()=>draw(Number(jump.value)).catch(e=>{status.textContent=e.message});
      const canvas=el("canvas","",dialog);canvas.style.cssText="width:100%;display:block;margin:8px auto";
      async function draw(n){
        if(n<1||n>record.tags.length||jump.disabled)return;
        check();controller.signal.throwIfAborted();
        jump.disabled=prev.disabled=next.disabled=true;
        const page=await doc.getPage(n);
        try{
          const view=page.getViewport({scale:1});
          const viewport=page.getViewport({scale:Math.min(2.5,1900/Math.max(view.width,view.height))});
          canvas.width=Math.ceil(viewport.width);canvas.height=Math.ceil(viewport.height);
          await page.render({canvas,viewport}).promise;
          check();at=n;status.textContent="Page "+n+" · "+g.start+"–"+g.end+" · SHA-256 OK";
        }finally{page.cleanup();jump.disabled=false;jump.value=String(at);prev.disabled=at<=1;next.disabled=at>=record.tags.length}
      }
      const query=el("input","",dialog);query.placeholder="संपूर्ण विभागात शोधा";query.type="search";
      const matches=el("div","",dialog);
      button(dialog,"शोधा",async()=>{
        const q=query.value.trim().toLowerCase();matches.replaceChildren();if(!q)return;
        for(let n=g.start;n<=g.end;n++){
          check();controller.signal.throwIfAborted();
          const pg=await doc.getPage(n);
          try{
            const content=await pg.getTextContent();
            const text=content.items.map(x=>x.str||"").join(" ")+" "+(record.pageTexts?.[n-1]||"");
            if(text.toLowerCase().includes(q))button(matches,"पान "+n,()=>draw(n));
          }finally{pg.cleanup()}
        }
        if(!matches.childElementCount)matches.textContent="मजकूर सापडला नाही";
      });
      await draw(at);
      if(dialog.open)await new Promise(resolve=>dialog.addEventListener("close",resolve,{once:true}));
    });
  }catch(e){if(dialog.open)status.textContent="Preview unavailable · "+e.message}
}
