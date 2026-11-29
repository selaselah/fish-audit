const AttachmentPreview = (() => {
  const choices=new WeakMap();
  function create(nav,graph,docs,scope) {
    const root=el('section','','attachment-workspace');
    root.setAttribute('aria-label','附件与原页预览');
    const right=el('section','','attachment-preview'), title=el('h3');
    right.setAttribute('aria-label','原页预览');
    const docById=new Map(docs.map(d=>[d.id,d]));
    const numbers=new Map(docs.map(d=>[d.id,OriginalReader.pageNumbers(d,graph).filter(n=>!scope || scope.pages.get(d.id)?.has(n))]));
    const factById=new Map(graph.facts.map(f=>[f.id,f]));
    const invoices=new Set(graph.documents_by_kind.invoice || []);
    const select=el('select');select.setAttribute('aria-label','预览页码');select.id='attachment-page';
    const full=action('放大核验',()=>openPage(current.id,page,fact?.id),'button');full.id='attachment-full';
    const bar=box('attachment-toolbar',title,select,full);
    const frame=box('attachment-frame'), scroller=box('attachment-scroll'), caption=el('p','','attachment-caption');
    scroller.tabIndex=0;scroller.setAttribute('role','region');scroller.setAttribute('aria-label','原件页图，可滚动');
    caption.setAttribute('role','status');
    const keys=el('details','','attachment-keys');keys.id='attachment-keys';
    const toggle=el('summary'); toggle.append(glyph('layers'),el('span','关键信息'),glyph('chevron-down'));
    const search=el('input');search.type='search';search.placeholder='搜索字段或识别值';search.setAttribute('aria-label',search.placeholder);
    const options=box('attachment-options');
    keys.append(toggle,box('attachment-key-body',search,options));frame.append(scroller,keys);
    right.append(bar,frame,caption);root.append(nav,right);
    let current,page,fact,loading;
    const label=f=>invoices.has(f.unit || f.doc) && f.field==='buyer'?'发票抬头':f.label;
    const choicesByDoc=new Map();
    for (const f of graph.facts) {
      if (!docById.has(f.doc) || !numbers.get(f.doc).includes(f.page)) continue;
      if (scope && !scope.refs.has(f.id)) continue;
      if (!choicesByDoc.has(f.doc)) choicesByDoc.set(f.doc,[]);
      choicesByDoc.get(f.doc).push(f);
    }
    function list() {
      const query=search.value.trim().toLocaleLowerCase();
      options.replaceChildren();
      for (const [id,facts] of choicesByDoc) {
        const visible=facts.filter(f=>[label(f),f.label,f.value,docById.get(id).name].some(s=>s?.toLocaleLowerCase().includes(query)));
        if (!visible.length) continue;
        options.append(el('h4',docById.get(id).name));
        for (const f of visible) {
          const b=action('',()=>{keys.open=false;toggle.focus({preventScroll:true});show(docById.get(f.doc),f.page,f);},'attachment-fact');
          b.id='attachment-fact-'+f.id.replaceAll('/','-');b.dataset.attachmentFact=f.id;
          b.append(box('',el('strong',label(f)),el('small',f.value)),el('small','第 '+f.page+' 页'));options.append(b);
        }
      }
      if (!options.childElementCount) options.append(el('p',query?'没有匹配字段':'本版尚无提取字段','small'));
    }
    keys.addEventListener('toggle',()=>{if(keys.open) list();});search.addEventListener('input',list);
    keys.addEventListener('keydown',e=>{if (e.key==='Escape') {e.preventDefault();keys.open=false;toggle.focus();}});
    select.addEventListener('change',()=>show(current,Number(select.value)));
    function show(doc,n,f) {
      current=doc;page=n;fact=f;
      savedViews.set(viewKey,{id:doc.id,page:n,fact:f?.id});
      for(const b of nav.querySelectorAll('[data-attachment]')) b.setAttribute('aria-pressed',String(b.dataset.attachment===doc.id));
      title.textContent=doc.name;select.replaceChildren(...numbers.get(doc.id).map(p=>new Option('第 '+p+' 页',String(p))));
      select.value=String(n);select.disabled=numbers.get(doc.id).length<2;full.disabled=!n;
      loading?.abort();scroller.replaceChildren();scroller.scrollTop=0;
      if (!n) {caption.textContent='此版未留存页图';return;}
      const controller=new AbortController();loading=controller;
      const plane=box('attachment-plane'),img=el('img');
      img.alt=doc.name+' · 第 '+n+' 页';
      const overlay=document.createElementNS('http://www.w3.org/2000/svg','svg');
      overlay.setAttribute('viewBox','0 0 1000 1000');overlay.setAttribute('preserveAspectRatio','none');overlay.setAttribute('aria-hidden','true');
      const line=!MandateOriginals.images.has(doc.ext) && f?.source_line;
      markPageRects(overlay,line?.rects || []);
      plane.append(img,overlay);scroller.append(plane);
      caption.textContent='正在读取原页…';
      loadReviewImage(img,workpaperSource(doc.id,'pages/'+n),controller.signal).then(()=>{
        if (controller.signal.aborted) return;
        const first=overlay.querySelector('rect');
        if (first) scroller.scrollTop=Math.max(0,first.getBoundingClientRect().top-scroller.getBoundingClientRect().top-scroller.clientHeight*.36);
        caption.textContent=f?label(f)+' · '+f.value+' · '+statusName(f.status)+(line?.number?' · 原文第 '+line.number+' 行':' · 第 '+n+' 页'):doc.name+' · 第 '+n+' 页';
      }).catch(error=>{if (!controller.signal.aborted) caption.textContent=error.message;});
    }
    if (!choices.has(graph)) choices.set(graph,new Map());
    const savedViews=choices.get(graph), viewKey=scope?.key || '';
    const saved=savedViews.get(viewKey), preferred=factById.get(scope?.preferred);
    if (saved && numbers.get(saved.id)?.includes(saved.page)) {
      show(docById.get(saved.id),saved.page,factById.get(saved.fact));
    } else if (preferred && numbers.get(preferred.doc)?.includes(preferred.page)) {
      show(docById.get(preferred.doc),preferred.page,preferred);
    } else {
      const doc=docs.find(d=>numbers.get(d.id).length) || docs[0];
      if (doc) show(doc,numbers.get(doc.id)[0]);
    }
    return {root,show};
  }
  return {create};
})();
