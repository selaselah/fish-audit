// Keep a finance reviewer's visual observation separate from the issued acceptance finding.
const PaymentReceiptMarks=(()=>{
  const names={item:'项目与数量',result:'验收结果',date:'验收日期',signer:'签认位置',reservation:'保留事项'};
  let active;
  const dialog=()=>document.getElementById('receipt-mark-dialog');
  function link(entry,id,rev,basis) {
    const m=entry.visual, p=new URLSearchParams({rev,payrow:m.expense.split('/')[2],receipt_fee:m.expense,
      receipt_finding:m.finding,receipt_mark:entry.seq,receipt_basis:basis});
    const a=Team.paperLink(m.name+' · 第 '+m.page+' 页 · '+names[m.purpose],id,'source-jump',p);
    a.dataset.receiptMark=String(entry.seq);return a;
  }
  function cropPreview(media) {
    const figure=el('figure','','receipt-mark-fragment'),caption=el('figcaption','所选原图');
    const viewport=box('receipt-crop-viewport',media);
    const zoom=action('放大 2×',()=>{
      const enlarged=viewport.toggleAttribute('data-magnified');
      zoom.textContent=enlarged?'还原':'放大 2×';
      zoom.setAttribute('aria-pressed',String(enlarged));
      viewport.tabIndex=enlarged?0:-1;
      viewport.scrollLeft=enlarged?(viewport.scrollWidth-viewport.clientWidth)/2:0;
      viewport.scrollTop=0;
    },'text-button');
    zoom.dataset.cropZoom='';zoom.setAttribute('aria-label','放大选区至两倍');zoom.setAttribute('aria-pressed','false');
    viewport.setAttribute('role','region');viewport.setAttribute('aria-label','所选原图，放大后可滚动查看');
    caption.append(zoom);figure.append(caption,viewport);return figure;
  }
  function readings(entry,bundle) {
    const m=entry.visual,printed=m.printed;
    const finding=bundle.report.findings.find(f=>f.id===m.finding);
    const owner=PaymentInspection.findingExpense(bundle,finding);
    const section=el('section','','receipt-mark-readings'),values=el('dl');
    section.dataset.receiptFields=String(entry.seq);
    const row=(label,value)=>values.append(box('',el('dt',label),el('dd',value)));
    row('对应费用',owner.fee.description);
    if(printed?.project) {
      row('验收项目',printed.project);row('数量',printed.quantity);row('验收结果',printed.result);
    } else if(printed) row(names[m.purpose],printed.quote);
    else row('核对位置',names[m.purpose]);
    row('核图人',entry.reviewer);
    const inspect=action('查看本项质检',()=>PaymentChat.openInspection(finding,m.expense,'rules'),'text-button');
    section.append(el('strong',printed?'验收原件印字':'财务圈选原图'),values,inspect);
    return section;
  }
  function comparison(entry,id,rev,basis,label) {
    const m=entry.visual,group=el('div','','return-version'),where=link(entry,id,rev,basis);
    const image=el('img','','receipt-mark-cut');image.loading='lazy';image.alt=names[m.purpose]+' · '+m.name+'第 '+m.page+' 页财务选区';
    image.src=Team.cases()+'/'+id+'/reports/'+rev+'/receipt-marks/'+entry.seq+'?'+new URLSearchParams({basis,finding:m.finding,expense:m.expense,crop:1});
    group.append(el('strong',[label,entry.reviewer,names[m.purpose]].filter(Boolean).join(' · '),'small'),el('blockquote',entry.note),cropPreview(image),where);
    return group;
  }
  function reset() {
    if(active?.src) URL.revokeObjectURL(active.src);
    active?.abort.abort();active=null;
  }
  function feedback() {
    const a=active;
    if(!a || !dialog().open) return null;
    const base={screen:'case',case_id:a.bundle.report.case_id,rev:a.bundle.rev,payrow:a.expense.split('/')[2]};
    return a.entry?{...base,receipt_mark:String(a.entry.seq),receipt_finding:a.finding.id,receipt_fee:a.expense,receipt_basis:a.bundle.sha256}:
      {...base,quality_tab:'rules',quality_fee:a.expense};
  }
  function displayError(a,e,retry) {
    if(active!==a || e.name==='AbortError') return;
    a.message.textContent=e.message || '无法核对这张验收原页。';
    if(retry) a.message.append(' ',action('重新读取',retry,'text-button'));
  }
  async function open(bundle,finding,seq=null,context={}) {
    if(!bundle || !finding?.fee_acceptance) return;
    reset();const panel=dialog(),body=document.getElementById('receipt-mark-body');
    const a={bundle,finding,expense:finding.fee_acceptance.expense,abort:new AbortController(),key:crypto.randomUUID(),serial:0};active=a;
    const owner=PaymentInspection.findingExpense(bundle,finding);
    const message=el('p','','receipt-mark-message');message.setAttribute('role','status');a.message=message;
    const work=el('div','','receipt-mark-work'),meta=el('div','','receipt-mark-form');
    const close=()=>panel.close();
    work.append(el('p','正在读取验收原页…','small'));body.replaceChildren(box('receipt-mark-owner',el('strong',owner.fee.description),el('small',owner.group.name)),work,message);
    function parentPoint(point,label) {
      const parent=bundle.report.supplement;
      const prompt=el('details','','receipt-parent-point');prompt.dataset.returnPoint=String(point.seq);
      prompt.append(el('summary',label+' · '+names[point.visual.purpose]),el('blockquote',point.note));
      const original=link(point,parent.parent,parent.rev,parent.expense_followup.target.basis);
      delete original.dataset.receiptMark;original.dataset.returnPointOriginal=String(point.seq);
      original.textContent='查看退回时的原图';original.target='_blank';original.rel='noopener';prompt.append(original);
      work.before(prompt);
    }
    if(context.point) parentPoint(context.point,'正在复查');
    if(!panel.open) panel.showModal();
    const args=new URLSearchParams({basis:bundle.sha256,finding:finding.id,expense:a.expense});
    const path=Team.cases()+'/'+bundle.report.case_id+'/reports/'+bundle.rev+'/receipt-marks';
    try {
      const response=await api(path+(seq?'/'+seq:'')+'?'+args,{signal:a.abort.signal});
      if(active!==a) return;
      if(response.basis!==bundle.sha256 || response.expense!==a.expense || response.finding!==finding.id) throw Error('验收记录与当前费用版本不符。');
      a.entry=response.entry;
      const stored=a.entry?.visual, pages=stored?[{...stored,anchors:[]}]:response.pages;
      if(!context.point && stored?.return_entry) {
        const prior=PaymentReturnPoints.points(bundle.report.supplement?.expense_followup?.target).find(p=>p.seq===stored.return_entry);
        if(prior) parentPoint(prior,'对应的退回要求');
      }
      if(!pages.length) {work.replaceChildren(el('p','本费用尚无可核对的验收原页，请补充验收材料。'));return;}
      const reader=el('section','','visual-reader receipt-mark-reader'),controls=el('div','','receipt-mark-toolbar');
      const pageInput=el('select');pageInput.setAttribute('aria-label','验收文件和页码');
      for(const [i,p] of pages.entries()) pageInput.add(new Option(p.name+' · 第 '+p.page+' 页',String(i)));
      const wanted=pages.findIndex(p=>p.doc===context.doc && (!context.page || p.page===context.page));
      if(wanted>=0) pageInput.value=String(wanted);
      if(context.point && context.doc && wanted<0) {
        const named=bundle.report.graph.documents.find(d=>d.id===context.doc);
        const prompt=body.querySelector('.receipt-parent-point');
        prompt.append(el('p','员工所附《'+(named?.name || '资料')+'》可在「员工补件」查阅。此处请选择用于复查的验收页。','small'));prompt.open=true;
      }
      pageInput.disabled=!!stored || pages.length===1;
      const zoom=el('select');zoom.setAttribute('aria-label','验收页缩放');for(const v of [100,150,200]) zoom.add(new Option(v+'%',String(v)));
      controls.append(pageInput,zoom);
      const frame=el('div','','receipt-mark-frame'),sheet=el('figure');frame.append(sheet);reader.append(controls,frame);
      zoom.onchange=()=>{sheet.style.width=zoom.value+'%';};
      const identity=el('small','','receipt-mark-identity'),shortcuts=el('div','','receipt-mark-anchors'),purpose=el('select'),note=el('textarea');
      const fragment=el('div');fragment.hidden=true;
      purpose.id='receipt-mark-purpose';for(const [k,n] of Object.entries(names)) purpose.add(new Option(n,k));
      if(context.point) purpose.value=context.point.visual.purpose;
      note.id='receipt-mark-note';note.rows=3;note.maxLength=2000;note.placeholder='写下这条费用与所选位置的关系，或需要员工补充的材料。';
      const field=(text,control)=>{const l=el('label',text);l.htmlFor=control.id;return box('receipt-mark-field',l,control);};
      const reviewer=el('input');reviewer.id='receipt-mark-reviewer';reviewer.maxLength=80;reviewer.value=Team.session?.user?.name || Team.localNames[Team.session?.local_review_role || 'auditor'];
      const canWrite=PaymentReviewLog.writable(bundle), buttons=el('div','','receipt-mark-actions');
      const save=action('保存核图备注',()=>record(false),'button');save.dataset.markSave='';
      const back=action(stored?'据此拟退回':'保存并拟退回',()=>record(true),'button primary');back.dataset.markReturn='';
      function enabled() {
        const ready=!!a.region && !!a.loaded && !!note.value.trim() && !!reviewer.value.trim() && !a.saving;
        save.disabled=!ready;back.disabled=!(stored?!!a.loaded:ready);
      }
      function changed() {a.key=crypto.randomUUID();enabled();}
      async function record(returned) {
        if(active!==a || a.saving || bundle!==state.bundle || !PaymentReviewLog.writable(bundle)) return;
        if(stored) {close();draftSupplement(a.entry.note,finding,a.entry);return;}
        if(!a.loaded || !a.region || !note.value.trim() || !reviewer.value.trim()) return;
        a.saving=true;work.inert=true;enabled();message.textContent='正在核对选区像素并保存…';
        try {
          const visual={expense:a.expense,doc:a.page.doc,page:a.page.page,purpose:purpose.value,region:a.region,page_sha256:a.page.page_sha256};
          if(context.point) visual.return_entry=context.point.seq;
          const response=await post(Team.cases()+'/'+bundle.report.case_id+'/reports/'+bundle.rev+'/review-log',{
            key:a.key,sha256:bundle.sha256,action:'note',expected:0,finding:finding.id,note:note.value.trim(),reviewer:reviewer.value.trim(),visual});
          if(active!==a || state.bundle!==bundle) return;
          let entry=response.entries.find(x=>x.seq===response.receipt_entry);
          if(!entry && response.receipt_entry) {
            const saved=await api(path+'/'+response.receipt_entry+'?'+args,{signal:a.abort.signal});
            if(active!==a || state.bundle!==bundle) return;
            entry=saved.entry;
          }
          if(!entry?.visual) throw Error('未取到刚保存的验收选区，请核对处理记录。');
          bundle.review_log=response;
          if(bundle.receipt_followup_marks && bundle.report.supplement?.expense_followup?.finding===finding.id) {
            bundle.receipt_followup_marks=[entry,...bundle.receipt_followup_marks.filter(e=>e.seq!==entry.seq)].slice(0,3);
            if(entry.visual.return_entry) (bundle.receipt_point_marks ||= {})[entry.visual.return_entry]=entry;
          }
          renderCase(true);
          if(returned) {close();draftSupplement(entry.note,finding,entry);}
          else await open(bundle,finding,entry.seq);
        } catch(error) {displayError(a,error);} finally {a.saving=false;work.inert=false;enabled();}
      }
      if(stored) {
        meta.append(fragment,el('strong','已保存的财务核图备注'),el('p',a.entry.note),el('small',a.entry.reviewer+' · '+names[stored.purpose]));
        if(stored.printed) meta.append(el('blockquote',stored.printed.quote));
        const location=link(a.entry,bundle.report.case_id,bundle.rev,bundle.sha256);location.textContent='打开此选区的底稿链接';
        location.target='_blank';location.rel='noopener';meta.append(location);
        const proof=el('details','','review-source-hashes');proof.append(el('summary','核验选区像素'),el('code',stored.region_rgb_sha256));meta.append(proof);
        if(canWrite) {
          const another=action('标记下一处',()=>open(bundle,finding,null,{doc:stored.doc,page:stored.page}),'button');
          another.dataset.markNext='';buttons.append(another);
          if(finding.status!=='ok') buttons.append(back);
        }
      } else if(canWrite) {
        meta.append(identity,shortcuts,fragment,field('核对位置',purpose),field('财务备注',note));
        if(!Team.current) meta.append(field('核图人',reviewer));
        buttons.append(save);if(finding.status!=='ok') buttons.append(back);
        note.oninput=reviewer.oninput=purpose.onchange=changed;
      } else {meta.append(identity,shortcuts,fragment);}
      meta.append(buttons);work.replaceChildren(reader,meta);
      async function drawPage() {
        const page=pages[Number(pageInput.value)], serial=++a.serial;
        a.loaded=false;a.region=null;a.page=page;changed();shortcuts.replaceChildren();sheet.replaceChildren();fragment.hidden=true;message.textContent='正在核对页图…';
        identity.textContent=page.identity==='identified'?'合同与双方可在此单定位':'请核对原页记载的合同、采购方和服务方';
        const address=Team.cases()+'/'+bundle.report.case_id+'/documents/'+page.doc+'/pages/'+page.page+'?rev='+bundle.rev;
        const response=await fetch(address,{signal:a.abort.signal,cache:'no-store'});
        if(!response.ok) throw Error('无法读取本版验收页。');
        const bits=await response.arrayBuffer(), digest=await crypto.subtle.digest('SHA-256',bits);
        const hash=[...new Uint8Array(digest)].map(v=>v.toString(16).padStart(2,'0')).join('');
        if(hash!==page.page_sha256) throw Error('收到的验收页图与底稿摘要不符。');
        if(active!==a || serial!==a.serial) return;
        if(a.src) URL.revokeObjectURL(a.src);
        a.src=URL.createObjectURL(new Blob([bits],{type:'image/jpeg'}));
        const img=el('img');img.alt=page.name+' · 第 '+page.page+' 页';img.draggable=false;img.src=a.src;await img.decode();
        if(active!==a || serial!==a.serial) return;
        const surface=box('claim-page-paper receipt-mark-paper',img),caption=el('figcaption');
        function showCrop(region) {
          fragment.hidden=!region;if(!region) return;
          const [x,y,r,b]=region, w=img.naturalWidth,h=img.naturalHeight;
          const left=Math.floor(x*w/10000),top=Math.floor(y*h/10000),width=Math.ceil(r*w/10000)-left,height=Math.ceil(b*h/10000)-top;
          const canvas=el('canvas');canvas.width=width;canvas.height=height;
          canvas.getContext('2d').drawImage(img,left,top,width,height,0,0,width,height);
          canvas.setAttribute('aria-label',page.name+'第 '+page.page+' 页的原图选区');canvas.setAttribute('role','img');
          fragment.replaceChildren(cropPreview(canvas));
        }
        const picker=ClaimPageRegion.attach(surface,caption,{page:page.page,initial:stored?.region,rotation:()=>0,subject:'验收单',
          selectionOnly:true,cite:!stored && canWrite?()=>{}:null,onChange:region=>{a.region=region;showCrop(region);changed();},
          download:stored?()=>path+'/'+seq+'?'+args+'&download=1':null});
        sheet.replaceChildren(surface,caption);a.loaded=true;a.region=stored?.region || null;showCrop(a.region);enabled();message.textContent='';
        if(stored) PaymentReviewDesk.previewReceipt(bundle,a.entry);
        if(!stored && page.anchors.length) {
          const label=el('label','定位原件印字'),select=el('select');select.id='receipt-printed-location';label.htmlFor=select.id;
          select.add(new Option('选择验收表行或签认栏…',''));
          for(const [i,p] of page.anchors.entries()) select.add(new Option(p.project?[p.project,p.quantity,p.result].join(' · '):p.quote,String(i)));
          select.onchange=()=>{if(select.value!==''){const p=page.anchors[Number(select.value)];purpose.value=p.purpose;picker.choose(p.region);}};
          shortcuts.append(label,select);
        }
      }
      function loadPage() {
        const serial=a.serial+1;
        return drawPage().catch(e=>{if(serial===a.serial) displayError(a,e,loadPage);});
      }
      pageInput.onchange=loadPage;await loadPage();
    } catch(e) {
      if(active===a) work.replaceChildren();
      displayError(a,e,()=>open(bundle,finding,seq,context));
    }
  }
  async function follow(bundle,p) {
    const f=bundle?.report.findings.find(x=>x.id===p.get('receipt_finding'));
    if(!f || f.fee_acceptance?.expense!==p.get('receipt_fee') || p.get('receipt_basis')!==bundle.sha256 ||
       p.get('rev')!==String(bundle.rev) || p.get('payrow')!==f.fee_acceptance.expense.split('/')[2]) return;
    PaymentChat.openInspection(f,f.fee_acceptance.expense,'rules');await open(bundle,f,p.get('receipt_mark'));
  }
  dialog().addEventListener('close',()=>{if(!dialog().open) reset();});
  return {open,link,follow,feedback,names,comparison,cropPreview,readings};
})();
