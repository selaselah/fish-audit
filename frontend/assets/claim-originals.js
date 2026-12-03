// Render verified physical pages in order and release all blob URLs when the reader is replaced.
const ClaimOriginals = (() => {
  function fullscreen(host,root,label) {
    const dialog=el('dialog','','claim-reader-dialog');dialog.setAttribute('aria-label',label);
    let active=true;
    const button=action('全屏',()=>{
      if(dialog.open) {dialog.close();return;}
      document.body.append(dialog);dialog.append(root);dialog.showModal();button.textContent='收起';
    });
    dialog.addEventListener('close',()=>{
      if(active && host.isConnected) {host.append(root);button.textContent='全屏';button.focus();}
      dialog.remove();
    });
    return {button,close(){active=false;if(dialog.open) dialog.close();dialog.remove();}};
  }
  function open(host,doc,url,initial={},onCite=null,embedded=false) {
    const title=el('strong',doc.name),status=el('span','','claim-reader-position');
    const frame=el('div','','claim-reader-frame'),pages=el('div','','claim-reader-pages'),end=el('div','','claim-page-end');
    const message=el('p','','claim-reader-message');message.setAttribute('role','status');
    const toolbar=box('claim-reader-toolbar'),root=box('claim-reader visual-reader');root.dataset.source=doc.ref;
    frame.tabIndex=0;frame.setAttribute('aria-label',doc.name+' 连续阅读');frame.append(pages,end);
    const pinned=initial.page==null?1:Number(initial.page);
    let zoom=100,angle=0,count=0,position=pinned,first=pinned,next=pinned,closed=false,request;
    const visible=new Map(),loaded=new Map(),regions=new Map(),urls=[];
    const onVisible=new IntersectionObserver(entries=>{
      for(const entry of entries) {
        if(entry.isIntersecting && pages.contains(entry.target)) visible.set(entry.target,entry.intersectionRect.height);
        else visible.delete(entry.target);
      }
      if(visible.size) position=Number([...visible].sort((a,b)=>b[1]-a[1])[0][0].dataset.page);
      update();
    },{root:frame,threshold:[0,.1,.25,.5,.75,1]});
    const nextPage=new IntersectionObserver(entries=>{if(entries.some(e=>e.isIntersecting)) load();},{root:frame,rootMargin:'180px'});
    const previous=action('‹',()=>jump(position-1),'plain'),forward=action('›',()=>jump(position+1),'plain');
    previous.setAttribute('aria-label','上一页');forward.setAttribute('aria-label','下一页');
    const minus=action('−',()=>scale(-25)),percent=el('span','100%'),plus=action('+',()=>scale(25));
    minus.setAttribute('aria-label','缩小原件');plus.setAttribute('aria-label','放大原件');
    function update() {
      const active=loaded.get(position);
      status.textContent=active?position+' / '+count+' 页':'';
      previous.hidden=forward.hidden=count<=1;previous.disabled=position<=1;forward.disabled=position>=count;
      if(active) {
        root.dataset.page=String(position);root.dataset.pageSha256=active.sha;
      } else {delete root.dataset.page;delete root.dataset.pageSha256;}
      const box=active && regions.get(position);
      if(box) root.dataset.region=box.join(',');else delete root.dataset.region;
      percent.textContent=zoom+'%';minus.disabled=zoom<=50;plus.disabled=zoom>=200;
    }
    function scale(step) {zoom=Math.max(50,Math.min(200,zoom+step));pages.style.width=zoom+'%';update();}
    function orient(surface) {
      const img=surface.firstChild,ratio=img.naturalWidth/img.naturalHeight,sideways=angle%180!==0;
      surface.style.aspectRatio=String(sideways?1/ratio:ratio);
      img.style.width=(sideways?ratio*100:100)+'%';img.style.transform='translate(-50%,-50%) rotate('+angle+'deg)';
    }
    const turn=action('旋转',()=>{angle=(angle+90)%360;for(const p of loaded.values()){orient(p.surface);p.selection.draw();}});
    turn.setAttribute('aria-label','顺时针旋转原件');
    const expand=embedded?null:fullscreen(host,root,'凭证原件大图');
    const downloadable=['.tif','.tiff','.heic','.heif'].includes(doc.ext);
    const full=link(downloadable?'下载原件':'打开原件',url+(downloadable?'':'?view=1'));
    if(downloadable) full.download=doc.name;else {full.target='_blank';full.rel='noopener';}
    toolbar.append(previous,status,forward,minus,percent,plus,turn,...(expand?[expand.button]:[]),full);
    const retry=action('重试',()=>load(),'plain');retry.hidden=true;
    root.append(box('claim-reader-head',title,toolbar),frame,message,retry);host.replaceChildren(root);
    function reset() {
      request?.abort();request=null;nextPage.unobserve(end);onVisible.disconnect();visible.clear();loaded.clear();pages.replaceChildren();
      for(const object of urls.splice(0)) URL.revokeObjectURL(object);
    }
    function jump(n) {
      if(n<1 || n>count) return;
      position=n;
      if(loaded.has(n)) {
        const figure=loaded.get(n).figure;
        frame.scrollTop+=figure.getBoundingClientRect().top-frame.getBoundingClientRect().top;
      } else {reset();first=next=n;frame.scrollTop=0;load();}
      update();
    }
    function address(page,basis,region,crop=false) {
      const p=new URLSearchParams();
      if(basis) p.set('basis',basis);
      if(region) p.set('region',region);
      if(initial.receipt && page===pinned) {p.set('receipt',initial.receipt);p.set('row',initial.row);}
      if(crop) p.set('crop','1');
      return url+'/pages/'+page+(p.size?'?'+p:'');
    }
    async function load() {
      if(request || closed || count && next>count) return;
      const controller=new AbortController();request=controller;
      const page=next,basis=page===pinned && initial.page_sha256;
      retry.hidden=true;nextPage.unobserve(end);message.textContent='正在读取原页…';
      try {
        if(!Number.isSafeInteger(page) || page<1 || (initial.region || initial.page_sha256) && !initial.page ||
           initial.region && !initial.page_sha256 || initial.receipt && (!initial.page_sha256 || String(initial.receipt)!==String(initial.version))) throw Error('请选择有效的凭证版次、原页和页图摘要。');
        const response=await fetch(address(page,basis,page===pinned?initial.region:null),{signal:controller.signal,cache:'no-store'});
        if(!response.ok) throw Error((await response.json()).error || '原件暂时无法读取。');
        const length=Number(response.headers.get('X-Document-Pages')),sha=response.headers.get('X-Page-SHA256');
        if(response.headers.get('X-Original-SHA256')!==doc.sha256 || !sha || basis && basis!==sha) throw Error('预览所据原件或页图的摘要不符。');
        if(!Number.isSafeInteger(length) || length<page || count && length!==count) throw Error('无法确认原件页数。');
        const data=await response.arrayBuffer();
        const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',data)),v=>v.toString(16).padStart(2,'0')).join('');
        if(sha!==hash) throw Error('收到的页图与凭证摘要不符。');
        if(closed || controller!==request) return;
        const local=URL.createObjectURL(new Blob([data],{type:'image/jpeg'}));urls.push(local);
        const img=el('img');img.alt=doc.name+' · 第 '+page+' 页';img.src=local;img.draggable=false;
        await img.decode();if(closed || controller!==request) return;
        if(page===pinned && initial.region && !regions.has(page)) regions.set(page,ClaimPageRegion.parse(initial.region));
        const surface=box('claim-page-paper',img);orient(surface);
        const figure=el('figure'),caption=el('figcaption');caption.append(el('span','第 '+page+' 页'));
        if(initial.receipt && page===pinned) caption.append(el('small',initial.region?'财务框选':'财务引用'));
        figure.dataset.page=String(page);figure.append(surface,caption);
        const cite=onCite?region=>{
          position=page;update();
          onCite({document:doc.ref,page,page_sha256:sha,...(region?{region}:{})},doc.name+' · 第 '+page+' 页'+(region?' · 框选票据':''));
        }:null;
        const selection=ClaimPageRegion.attach(surface,caption,{page,initial:regions.get(page),rotation:()=>angle,cite,
          download:box=>address(page,sha,box,true),
          onChange(region){regions.set(page,region);position=page;update();}});
        loaded.set(page,{figure,surface,selection,sha});pages.append(figure);count=length;next=page+1;
        if(page===first) position=page;
        message.textContent='';onVisible.observe(figure);update();
        if(next<=count) nextPage.observe(end);
      } catch(error) {
        if(!closed && request===controller) {message.textContent=error.message || '原件暂时无法预览。';retry.hidden=false;}
      } finally {if(request===controller) request=null;}
    }
    update();load();
    return ()=>{closed=true;reset();nextPage.disconnect();expand?.close();};
  }
  return {open,fullscreen};
})();
