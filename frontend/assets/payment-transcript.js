// Read only the page in the selected edition, including the archived first reading and subsequent human changes.
const PaymentTranscript=(()=>{
  const views=new WeakMap();
  const controlPanes=new WeakMap();
  let lastPane;
  function remember(event) {
    if(event.target.closest?.('#page-tools,#walk-launch,#walk-dialog,#walk-rail')) return;
    const target=event.target.closest?.('.transcript-pane,.transcript-switch');
    lastPane=target && (views.has(target)?target:controlPanes.get(target));
  }
  document.addEventListener('pointerdown',remember,true);
  document.addEventListener('focusin',remember,true);
  const checks={clear:'视觉复检清楚',conflict:'视觉复检有冲突',unreadable:'视觉复检无法辨读'};
  const uncertain=row=>row.support==='conflict' || row.support==='unreadable';
  const digits=row=>/account|invoice_id|invoice_code|ref/.test(row.field) && /^\d{6,}$/.test(row.value)?row.value.length+' 位':'';
  const perGroup=60;
  function keyFor(fact,line) {
    if(line) return 'l'+line;
    if(!fact) return '';
    const id=fact.id.split('/').at(-1);
    return fact.amendment?'c'+id:id.startsWith('f')?id:'';
  }
  function create(bundle,{onMode,onOriginal,onPage}) {
    const {case_id:id,graph}=bundle.report,root=Team.cases()+'/'+id+'/reports/'+bundle.rev+'/documents/';
    const controls=box('transcript-switch'),pane=box('transcript-pane');
    controls.setAttribute('role','group');controls.setAttribute('aria-label','原件阅读方式');
    pane.hidden=true;pane.tabIndex=0;pane.setAttribute('role','region');pane.setAttribute('aria-label','付款附件文字稿');
    let doc,number,allowed=[],page,at='',group=0,controller,textMode=false,disposed=false,invalid=false,flaggedOnly=false;
    const photo=action('原图',()=>mode(false)),text=action('文字稿',()=>mode(true));
    controls.append(photo,text);
    photo.setAttribute('aria-pressed','true');text.setAttribute('aria-pressed','false');
    function url(params) {return root+doc.id+'/transcript?'+new URLSearchParams({basis:bundle.sha256,...params});}
    function pin() {return {transcript_doc:doc.id,transcript_page:String(number),transcript_basis:bundle.sha256,
      ...(at && !invalid?{transcript_at:at}:{}),...PaymentChat.readingScope(bundle)};}
    function exists(token) {
      if(!token) return true;
      if(/^l[1-9]\d*$/.test(token)) return Number(token.slice(1))<=page.lines.length;
      const changed=token.startsWith('c');
      return page[changed?'changes':'readings'].some(r=>r.id.split('/').at(-1)===(changed?token.slice(1):token));
    }
    let permalink;
    function anchor(token,scroll=false) {
      at=token || '';
      if(!page || !textMode) return;
      invalid=!exists(at);
      if(!invalid) pane.querySelector('.transcript-warning')?.remove();
      if(flaggedOnly && at.startsWith('f') && page.readings.some(row=>row.id.endsWith('/'+at) && !uncertain(row))) {
        flaggedOnly=false;render();return;
      }
      if(at.startsWith('l') && !invalid) {
        const next=Math.floor((Number(at.slice(1))-1)/perGroup);
        if(next!==group) {group=next;render();return;}
      }
      if(permalink) permalink.href=Team.paperLink('',id,'',new URLSearchParams({rev:bundle.rev,...pin()})).href;
      let selected;
      for(const row of pane.querySelectorAll('[data-transcript-at]')) {
        if(!invalid && row.dataset.transcriptAt===at) {row.setAttribute('aria-current','location');selected=row;}
        else row.removeAttribute('aria-current');
      }
      if(selected && scroll) {
        const folded=selected.closest('details');if(folded) folded.open=true;
        const outer=pane.getBoundingClientRect(),inner=selected.getBoundingClientRect();
        if(inner.top<outer.top || inner.bottom>outer.bottom) pane.scrollTop+=inner.top-outer.top-15;
      }
    }
    function original(row,rects,changed=false) {
      const fact=row.id && graphIndex(graph).facts.get(row.id);
      const same=fact && (!fact.source_line || rects?.length) && (changed || !fact.amendment && fact.value===row.value && fact.quote===row.quote);
      mode(false);onOriginal({fact:same?fact.id:null,rects:rects || [],line:row.source_line || row.line});
    }
    function entry(token,className,...children) {
      const row=box(className,...children);row.dataset.transcriptAt=token;
      row.addEventListener('click',event=>{if(!event.target.closest('button,a,summary')) anchor(token);});
      row.addEventListener('focusin',()=>anchor(token));
      return row;
    }
    function nativeLines() {
      const section=box('transcript-native',el('h4','原件文字层'));
      const start=group*perGroup;
      for(let i=start;i<Math.min(start+perGroup,page.lines.length);i++) {
        const n=i+1,rects=page.locations[n];
        const label=action(String(n),()=>original({line:n},rects),'transcript-line-no');
        label.setAttribute('aria-label','第 '+n+' 行 · '+(rects?.length?'定位原图':'查看整页'));label.title=label.getAttribute('aria-label');
        section.append(entry('l'+n,'transcript-line',label,el('span',page.lines[i])));
      }
      if(page.lines.length>perGroup) {
        const move=(step)=>{group+=step;at='';render();pane.scrollTop=0;};
        const back=action('上组',()=>move(-1)),next=action('下组',()=>move(1));
        back.disabled=group===0;next.disabled=start+perGroup>=page.lines.length;
        section.append(box('transcript-navigation',back,el('small',(start+1)+'–'+Math.min(start+perGroup,page.lines.length)+' / '+page.lines.length+' 行'),next));
      }
      return section;
    }
    function reading(row,changed) {
      const token=(changed?'c':'')+row.id.split('/').at(-1),line=changed?row.source_line:row.line,rects=page.locations[line];
      const open=action(rects?.length?'定位第 '+line+' 行':'查看整页',()=>original(row,rects,changed),'text-button');
      const title=box('transcript-field',el('span',row.label),el('strong',row.value));
      if(digits(row)) title.append(el('small',digits(row)));
      const actions=box('transcript-ref',open);
      if(changed) {
        const fact=graph.facts.find(f=>f.id===row.id);
        if(fact) actions.append(PaymentFieldHistory.button(bundle,[fact],'更正记录'));
      }
      const item=entry(token,'transcript-reading',title,el('blockquote',row.quote));
      if(changed) {
        const first=page.readings.find(r=>r.id===row.id);
        if(first) {
          const before=action('',()=>anchor(first.id.split('/').at(-1),true),'transcript-before');
          before.append(el('small','对照模型初读'),el('code',first.value));
          if(digits(first)) before.append(el('small',digits(first)));
          before.append(glyph('chevron-down'));item.insertBefore(before,item.querySelector('blockquote'));
        }
        item.append(el('small',[row.reviewer,(row.kind==='legacy'?'历史登记 R':'核图 R')+row.review_rev,
          row.issued_rev?'记入 R'+row.issued_rev:'未留存核图凭证'].join(' · ')),el('p',row.note));
      } else {
        const detail=el('small',checks[row.support] || '未留存独立复检');detail.dataset.support=row.support || 'unknown';
        if(page.lines.length) detail.append(' · '+(line?'匹配原件第 '+line+' 行':'引文未唯一匹配原件整行'));
        item.append(detail);
        if(page.changes.some(change=>change.id===row.id)) actions.append(action('查看人工更正',()=>anchor('c'+token,true),'text-button'));
      }
      item.append(actions);return item;
    }
    async function copy(button,notice) {
      const signal=controller.signal;
      async function read() {
        const response=await fetch(url({page:number,format:'markdown'}),{cache:'no-store',signal});
        if(!response.ok) throw new Error('本页文字稿读取失败。');
        const value=await response.text();if(signal.aborted || !textMode || !button.isConnected) throw new DOMException('已切换原页','AbortError');
        return value;
      }
      try {
        if(navigator.clipboard?.write && typeof ClipboardItem==='function') {
          const content=read().then(value=>new Blob([value],{type:'text/plain'}));
          await navigator.clipboard.write([new ClipboardItem({'text/plain':content})]);
        } else await navigator.clipboard.writeText(await read());
        if(!signal.aborted && button.isConnected) notice.textContent='已复制本页 Markdown';
      } catch(error) {
        if(!signal.aborted && error.name!=='AbortError') notice.textContent=error.name==='Error'?error.message:'浏览器未允许复制，可下载文字稿。';
      }
    }
    function render() {
      if(!page || !textMode) return;
      const openReadings=pane.querySelector('.transcript-readings')?.open;
      const head=box('transcript-head',el('strong','第 '+number+' 页'),el('small','R'+bundle.rev));
      if(onPage && allowed.length>1) {
        const picker=el('select');picker.setAttribute('aria-label','切换文字稿页码');
        for(const n of allowed) picker.add(new Option('第 '+n+' 页',n));picker.value=number;
        picker.onchange=()=>onPage(doc.id,Number(picker.value));head.replaceChildren(picker,head.lastChild);
      }
      const notice=el('output','','transcript-notice');
      permalink=Team.paperLink('新窗口阅读',id,'',new URLSearchParams({rev:bundle.rev,...pin()}));
      permalink.target='_blank';permalink.rel='noopener';
      const download=link('下载整份 Markdown',url({download:1}));download.download='';
      const copyButton=action('复制本页 Markdown',()=>copy(copyButton,notice));
      const menu=fold('导出与链接',copyButton,download,permalink);menu.className='transcript-export';head.append(menu);
      pane.replaceChildren(head,notice);
      if(invalid) pane.append(el('p','该位置未列入本页留存记录。','transcript-warning'));
      if(page.lines.length) pane.append(nativeLines());
      else {
        const description={image_overlay:'此页含扫描影像',image:'此页为图片',image_only:'此页为图片'};
        pane.append(el('p',(description[page.layer] || '此页无可核验文字层')+'，可逐项对照下方摘录与原图。','transcript-scan'));
      }
      if(page.changes.length) pane.append(box('transcript-changes',el('h4','人工更正与补录'),...page.changes.map(row=>reading(row,true))));
      const flagged=page.readings.filter(uncertain);
      const model=fold('模型初读 · '+page.readings.length+' 项'+(flagged.length?' · '+flagged.length+' 项待核':''));
      model.className='transcript-readings';model.open=(openReadings ?? !page.lines.length) || at.startsWith('f') || flaggedOnly;
      if(flagged.length) {
        const filter=action(flaggedOnly?'显示全部摘录':'只看待核摘录',()=>{flaggedOnly=!flaggedOnly;at='';render();
          pane.querySelector('.transcript-filter').focus({preventScroll:true});},'transcript-filter');
        filter.setAttribute('aria-pressed',String(flaggedOnly));model.append(filter);
      }
      model.append(...(flaggedOnly?flagged:page.readings).map(row=>reading(row,false)));
      if(!page.readings.length) model.append(el('p','此版没有可关联的字段摘录。'));
      pane.append(model);
      const evidence=fold('核对来源',el('small','原件 SHA-256'),el('code',doc.sha256),el('small','页图 SHA-256'),el('code',page.page_sha256));
      evidence.className='transcript-proof';
      if(page.response_id) evidence.append(el('small','初读调用'),el('code',page.response_id));
      if(page.check_response_id) evidence.append(el('small','复检调用'),el('code',page.check_response_id));
      pane.append(evidence);anchor(at,true);
    }
    async function load() {
      controller?.abort();controller=new AbortController();
      const signal=controller.signal,ref=doc.id+'/p'+number,expected=graphIndex(graph).nodes.get(ref);
      page=null;pane.setAttribute('aria-busy','true');pane.replaceChildren(el('p','正在核对原件与归档页…','transcript-scan'));
      try {
        const data=await api(url({page:number}),{signal});if(signal.aborted) return;
        const p=data.pages?.[0];
        if(data.basis!==bundle.sha256 || data.rev!==bundle.rev || data.case_id!==id || data.doc!==doc.id || data.source_sha256!==doc.sha256 ||
          data.pages.length!==1 || !expected || p?.ref!==ref || p.page_sha256!==expected.sha256 || p.text_sha256!==(expected.text_sha256 ?? null))
          throw new Error('文字稿与当前底稿原页不符。');
        page=p;group=0;invalid=!exists(at);render();
      } catch(e) {
        if(signal.aborted) return;
        const message=el('p',e.message);message.setAttribute('role','alert');pane.replaceChildren(message,action('重新读取',load));
      } finally {if(!signal.aborted) pane.removeAttribute('aria-busy');}
    }
    function mode(next) {
      if(disposed || !doc || next===textMode) return;
      textMode=next;photo.setAttribute('aria-pressed',String(!next));text.setAttribute('aria-pressed',String(next));
      pane.hidden=!next;onMode(next);
      if(next) {if(page) render();else load();}
      else if(!page) controller?.abort();
    }
    function setPage(file,n,token='',pages=[]) {
      if(doc?.id===file.id && number===n) {if(token!==at) anchor(token,true);return;}
      controller?.abort();doc=file;number=n;allowed=pages;page=null;group=0;invalid=false;flaggedOnly=false;at=token;pane.scrollTop=0;
      if(textMode) load();
    }
    controlPanes.set(controls,pane);
    views.set(pane,()=>textMode && page && !invalid && !disposed?{screen:'case',case_id:id,rev:bundle.rev,...pin(),
      target:('附件文字稿 · '+doc.name+' 第 '+number+' 页').slice(0,96)}:null);
    return {controls,pane,mode,setPage,anchor,isText:()=>textMode,position:()=>at,dispose(){
      disposed=true;controller?.abort();views.delete(pane);controlPanes.delete(controls);if(lastPane===pane) lastPane=null;
    }};
  }
  function feedback(owner,element) {
    const pane=element?.closest('.transcript-pane') || (!element && owner?.id==='page-dialog' && owner.querySelector('.transcript-pane:not([hidden])'))
      || (!owner && !element && lastPane?.isConnected && lastPane.getClientRects().length && lastPane);
    return pane && views.get(pane)?.();
  }
  function validLink(bundle,params) {
    const doc=bundle?.report.graph.documents.find(d=>d.id===params.get('transcript_doc')),number=params.get('transcript_page');
    const row=params.get('payrow'),tab=params.get('quality_tab'),fee=params.get('quality_fee'),at=params.get('transcript_at');
    const recipients=bundle?.report.graph.payment_request?.recipients;
    return !!(doc && recipients && params.get('rev')===String(bundle.rev) && params.get('transcript_basis')===bundle.sha256 &&
      /^[1-9]\d{0,7}$/.test(number) && OriginalReader.pageNumbers(doc,bundle.report.graph).includes(Number(number)) &&
      (at===null || /^(?:[lf][1-9]\d{0,7}|c(?:[ft][1-9]\d{0,7}|h[a-f0-9]{12}))$/.test(at)) &&
      (row===null || /^(?:[1-9]\d?|100)$/.test(row) && recipients[Number(row)-1]) &&
      (tab===null || ['attention','rules','guidance'].includes(tab)) && (fee===null || row && tab && PaymentInspection.expense(bundle,fee,row)) &&
      [...params.keys()].every(k=>['rev','transcript_doc','transcript_page','transcript_basis','transcript_at','payrow','quality_tab','quality_fee'].includes(k) && params.getAll(k).length===1));
  }
  function follow(bundle,params) {
    if(!validLink(bundle,params)) return false;
    const doc=bundle.report.graph.documents.find(d=>d.id===params.get('transcript_doc')),n=Number(params.get('transcript_page'));
    OriginalReader.open(doc,n,{transcript:true,transcriptAt:params.get('transcript_at')});return true;
  }
  return {create,keyFor,feedback,follow,validLink};
})();
