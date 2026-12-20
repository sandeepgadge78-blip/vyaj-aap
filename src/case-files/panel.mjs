import {analyse,matchCases,compatible,hash,storeFile,restoreFile,reviewedCase,slots,readIndex} from '../features/case-intake.js';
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
export function openFiles(api){
  const {selected,cases,check}=api;
  check();
  const root=el('dialog','',document.body);
  root.style.cssText='width:min(92vw,650px);max-height:88vh;overflow:auto;padding:18px;border:1px solid #8293a2;border-radius:14px;color:CanvasText;background:Canvas';
  let busy=false, saving=false;
  const controller=new AbortController();
  const guard=setInterval(()=>{try{check()}catch{root.close()}},500);
  root.addEventListener('close',()=>{controller.abort();clearInterval(guard)});

  root.oncancel=e=>{if(saving)e.preventDefault()};
  root.onclose=()=>root.remove();
  button(root,'Close',()=>{if(!saving)root.close()});
  el('h3',selected?.borrowerName||'Court files',root);
  el('p','Select the case and check each page before filing. The original PDF stays intact.',root);
  for(const r of selected?.caseFiles||[]){
    const details=el('details','',root);
    el('summary',r.fileName+' · '+r.tags.length+' pages',details);
    for(const [k,v] of Object.entries(r.fields))el('div',k+' · '+v+' (p. '+(r.source[k]||'manual')+')',details);
    for(const event of r.events||[])el("p",event.kind+" · p. "+event.page+" · "+Object.values(event.facts).join(" · "),details);
    let url;
    root.addEventListener('close',()=>{if(url)URL.revokeObjectURL(url)});
    for(const g of pageList(r.tags)){
      button(details,g.tag+' · '+g.start+'–'+g.end,async()=>{
        check();
        if(!url){
          const pdf=await restoreFile(r,id=>api.read(selected.id,id));
          check();if(!root.open)return;
          url=URL.createObjectURL(pdf);
        }
        const a=el('a','Open PDF · p. '+g.start,details);
        a.rel='noopener noreferrer';a.target='_blank';a.href=url+'#page='+g.start;a.click();
      });
    }
  }
  const ocr=el("select","",root);
  option(ocr,"Text layer only","");
  option(ocr,"OCR unclear pages · English","eng");
  option(ocr,"OCR unclear pages · मराठी + English","mar+eng");
  const input=el('input','',root);input.type='file';input.accept='.pdf';
  const status=el('p','',root),result=el('section','',root);
  input.onchange=async()=>{
    const file=api.initial||input.files[0];api.initial=null;result.replaceChildren();if(!file||busy)return;
    input.disabled=busy=true;
    try{
      check();if(file.size>32*1024*1024||await file.slice(0,5).text()!=='%PDF-')throw Error('Choose a valid PDF up to 32 MB');
      status.textContent='Checking PDF…';
      const sha256=await hash(await file.arrayBuffer());
      if(cases.some(c=>c.caseFiles?.some(r=>r.sha256===sha256)))throw Error('Already filed • same PDF');
      const {readPages}=await import('./reader.mjs');
      const language=ocr.value;
      const pages=await readPages(file,(n,total,phase="PDF")=>{check();status.textContent=phase+" · "+n+" / "+total},language?async()=>{
        const tess=await api.ocr();
        check();return tess.createWorker(language);
      }:undefined,controller.signal);
      if(!root.open)return;
      check();
      const data=analyse(pages),match=matchCases(cases,data);
      if(match.blocked)throw Error('Multiple CNRs or duplicate case records. Review separately.');
      if(selected&&(!compatible(selected,data.fields)||(match.exact&&match.candidates[0].id!==selected.id)))throw Error('CNR belongs to another case');
      status.textContent=match.exact?'CNR matched':'Review the case and document type';
      const target=el('select','',result);
      option(target,'Select case','');
      for(const c of selected?[selected]:match.exact?match.candidates:[...new Set([...match.candidates,...cases])]){
        if(compatible(c,data.fields))option(target,[c.borrowerName,c.caseNo,c.cnr,c.status].filter(Boolean).join(' · '),c.id);
      }
      if(selected||match.exact)target.value=(selected||match.candidates[0]).id;
      if(!selected&&!match.exact)option(target,'Create separate case','+');
      const type=el('select','',result);
      for(const t of ['summary37','civil','execution','ni138','notice'])option(type,t,t);
      const parent=el("select","",result);
      option(parent,"Original case for execution…","");
      for(const c of cases)if(c.caseType!=="execution"&&c.id!==selected?.id)option(parent,[c.borrowerName,c.caseNo,c.cnr].filter(Boolean).join(" · "),c.id);
      const changes=el("p","",result);
      function showTarget(){
        type.hidden=target.value!=="+";
        const c=cases.find(x=>x.id===target.value);
        parent.hidden=(c?.caseType||type.value)!=="execution";
        parent.value=c?.parentCaseId||"";
        const differences=Object.entries(data.fields).filter(([key,v])=>c?.[key]&&String(c[key])!==String(v));
        changes.textContent=differences.map(([k,v])=>k+" · saved "+c[k]+" / PDF "+v).join(" | ");
      }
      type.onchange=target.onchange=showTarget;showTarget();
      el('h4','Extracted details · unconfirmed',result);
      if(data.conflicts.length)el("p","Conflicting values omitted · "+data.conflicts.join(", "),result);
      const editors=new Map();
      for(const k of new Set(["borrowerName","cnr","caseNo",...Object.keys(data.fields)])){
        const cell=el("label",k+(data.source[k]?" · p. "+data.source[k]:" · manual"),result);
        const field=el("input","",cell);field.value=data.fields[k]||"";field.maxLength=150;
        field.readOnly=k==="cnr"&&Boolean(field.value);editors.set(k,field);
      }
      for(const event of data.events)el("p",event.kind+" · p. "+event.page+" · "+Object.entries(event.facts).map(([k,v])=>k+" "+v).join(" · "),result);
      const controls=[];
      const preview=el('a','Open original PDF for review',result);
      preview.href=URL.createObjectURL(file);preview.target='_blank';preview.rel='noopener noreferrer';
      root.addEventListener('close',()=>URL.revokeObjectURL(preview.href));
      el('h4','Page index · change any category',result);
      const all=el('select','',result);option(all,'Assign page range…','');
      const start=el("input","",result),end=el("input","",result);
      for(const x of [start,end]){x.type="number";x.min="1";x.max=String(pages.length);x.value="1";x.style.width="5em"}
      start.setAttribute("aria-label","From page");end.setAttribute("aria-label","To page");
      for(const slot of slots)option(all,slot,slot);
      button(result,"Apply range",()=>{
        checked.checked=false;if(!all.value||!start.checkValidity()||!end.checkValidity()||!start.value||!end.value||+end.value<+start.value)throw Error("Check page range");
        for(const x of controls.slice(+start.value-1,+end.value))x.value=all.value;
      });
      const list=el('div','',result);list.style.cssText='max-height:32vh;overflow:auto';
      for(const [i,tag] of data.tags.entries()){
        const row=el('div','',list);row.style.padding='5px';
        el('b',(i+1)+'  ',row);
        const s=el('select','',row);controls.push(s);
        for(const slot of slots)option(s,slot,slot);
        s.value=tag;
        el('small',' '+(pages[i].slice(0,90)||'Scan • review manually'),row);
      }
      const indexLabel=el('label','Optional saved page index (.json) ',result);
      const indexInput=el('input','',indexLabel);
      indexInput.type='file';indexInput.accept='.json';
      indexInput.onchange=async()=>{
        const f=indexInput.files[0];if(!f||busy)return;
        save.disabled=true;
        try{
          if(f.size>65536)throw Error('Index is too large');
          checked.checked=false;const tags=readIndex(JSON.parse(await f.text()),sha256,controls.length);
          controls.forEach((s,i)=>s.value=tags[i]);
          status.textContent='Index verified against PDF · '+tags.length+' pages';
        }catch(e){status.textContent=e.message}
        finally{save.disabled=false}
      };
      button(result,'Export page index',()=>{
        const groups=pageList(controls.map(s=>s.value)).map(({tag,start,end})=>({from:start,to:end,slot:tag}));
        const a=el('a');a.download='case-index.json';a.href=URL.createObjectURL(new Blob([JSON.stringify({version:1,sha256,groups})],{type:'application/json'}));
        a.click();setTimeout(()=>URL.revokeObjectURL(a.href),10000);
      });
      const verified=el("label","I checked the case, extracted fields and page ranges against the original. ",result);
      const checked=el("input","",verified);checked.type="checkbox";
      result.addEventListener("input",e=>{if(e.target!==checked&&e.target!==apply)checked.checked=false});
      const label=el('label'  ,'Fill empty case number, CNR, filing date, claim and order terms after checking. Existing values stay unchanged. ',result);
      const apply=el('input','',label);apply.type='checkbox';
      const save=button(result,'Confirm and file',async()=>{
        check();
        if(!target.value)throw Error('Select a case');
        if(controls.some(x=>x.value==="Review"))throw Error("Assign all unclassified pages first.");
        if(!checked.checked)throw Error("Confirm the original and page ranges first.");
        const fields=Object.fromEntries([...editors].map(([k,input])=>[k,input.value.trim()]).filter(([,v])=>v));
        if(fields.cnr){
          fields.cnr=fields.cnr.replace(/[\s-]/g,"").toUpperCase();
          if(!/^[A-Z0-9]{16}$/.test(fields.cnr))throw Error("Check CNR");
          if(cases.some(x=>x.id!==target.value&&x.cnr?.replace(/[\s-]/g,"").toUpperCase()===fields.cnr))throw Error("CNR belongs to another case");
        }
        if(target.value==="+"&&!fields.borrowerName)throw Error("Enter defendant or respondent");
        const c=target.value==='+'?api.create(fields.borrowerName,type.value,fields.cnr,sha256):cases.find(x=>x.id===target.value);
        if(!c||(!apply.checked&&!c.cnr&&fields.cnr))throw Error('Confirm CNR before creating a case');
        if(c.borrowerName&&fields.borrowerName&&fields.borrowerName.toLowerCase()!==c.borrowerName.toLowerCase()&&!confirm("Different names: "+c.borrowerName+" / "+fields.borrowerName+". Verify this case?"))return;
        if(!confirm('File under '+c.borrowerName+' · '+(c.cnr||c.caseNo||'CNR pending')+'?'))return;
        const staged=[],record={sha256,fileName:file.name.slice(0,180),tags:controls.map(x=>x.value),fields,events:data.events.map(e=>({...e,kind:controls[e.page-1].value})),originalFields:data.fields,source:data.source,verified:true,pageSubDocIds:staged,uploadedAt:new Date().toISOString()};
        const next=reviewedCase(c,fields,record,apply.checked);
        if(!parent.hidden&&parent.value&&next.caseType==="execution")next.parentCaseId=parent.value;
        saving=true;
        input.disabled=busy=true;save.disabled=true;
        try{
          await storeFile(file,(id,url)=>{check();status.textContent='Uploading part '+staged.length;return api.write(c.id,id,url)},staged);
          check();await api.save(next);
        }catch(e){
          for(let i=0;i<staged.length;i+=6)await api.discard(c.id,staged.slice(i,i+6)).catch(()=>{status.textContent='Check incomplete upload'});
          throw e;
        }finally{input.disabled=busy=saving=false}
        root.close();await api.refresh();
      });
    }catch(e){status.textContent=e.message}finally{input.disabled=busy=false}
  };
  root.showModal();
  if(api.initial)void input.onchange();
}
