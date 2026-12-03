// Render verified physical pages in order and release all blob URLs when the reader is replaced.
const ClaimOriginals = (() => {
  function pageLabel(page,office) {
    if(office?.kind==='slides') return '第 '+page+' 张幻灯片';
    return (office?.kind==='word'?'Word 排版 · ':'')+'第 '+page+' 页';
  }
  function officeNote(office) {
    if(office?.kind==='slides') return {shown:'',hidden:'隐藏幻灯片',unknown:'旧版文件 · 放映状态待核'}[office.visibility];
    return {comments:'原件含批注',changes:'原件含修订',both:'原件含批注和修订',unknown:'旧版文件 · 修订状态待核'}[office?.reviews] || '';
  }
  async function sha256(data) {
    return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',data)),v=>v.toString(16).padStart(2,'0')).join('');
  }
  function linePicker(figure,office,url,sourceHash,pageHash,onRead,choose,openSignedQuote) {
    if(!office.line_count) return;
    const panel=el('details','','claim-office-lines'),summary=el('summary','定位本页原文');
    const list=el('ul'),info=el('small','','muted');
    info.setAttribute('role','status');panel.append(summary,info,list);figure.append(panel);
    let busy=false;
    async function read() {
      if(busy || list.childElementCount) return;
      busy=true;info.textContent='正在核对排版文字…';
      try {
        const response=await fetch(url,{cache:'no-store'});
        const result=await response.json();
        if(!response.ok) throw Error(result.error || '原文暂时无法核对。');
        if(result.original_sha256!==sourceHash || result.page_sha256!==pageHash || result.office?.text_map_sha256!==office.text_map_sha256 ||
           !Array.isArray(result.lines) || result.lines.length!==office.line_count) throw Error('文字定位与当前凭证不符。');
        const lines=result.lines.map(({region,text})=>({region:ClaimPageRegion.parse(region),text}));
        if(await sha256(new TextEncoder().encode(JSON.stringify(lines)))!==office.text_map_sha256) throw Error('原文与排版记录的摘要不符。');
        if(!panel.isConnected) return;
        onRead(lines);info.textContent='';
        for(const line of lines) {
          const item=el('li');
          if(choose) item.append(action(line.text,()=>{panel.open=false;choose(line.region);},'plain'));
          else item.append(el('span',line.text));
          list.append(item);
        }
      } catch(error) {info.textContent=error.message;} finally {busy=false;}
    }
    panel.addEventListener('toggle',()=>{if(panel.open) read();});
    if(openSignedQuote) read();
  }
  function fullscreen(host,root,label,onMove=()=>{}) {
    const dialog=el('dialog','','claim-reader-dialog');dialog.setAttribute('aria-label',label);
    let active=true;
    const button=action('全屏',()=>{
      if(dialog.open) {dialog.close();restore();return;}
      document.body.append(dialog);dialog.append(root);dialog.showModal();button.textContent='收起';onMove();
    });
    function restore() {
      if(dialog.open) return;
      if(active && host.isConnected && dialog.contains(root)) {
        host.append(root);button.textContent='全屏';button.focus({preventScroll:true});onMove();
      }
      dialog.remove();
    }
    dialog.addEventListener('close',restore);
    return {button,close(){active=false;if(dialog.open) dialog.close();dialog.remove();}};
  }
  function open(host,doc,url,initial={},onCite=null,embedded=false) {
    const title=el('strong',doc.name),status=el('span','','claim-reader-position');
    const currentNote=el('strong','','claim-office-note');currentNote.hidden=true;currentNote.setAttribute('role','status');
    const frame=el('div','','claim-reader-frame'),pages=el('div','','claim-reader-pages'),end=el('div','','claim-page-end');
    const excerpt=el('blockquote','','claim-office-excerpt'),quote=el('span');
    excerpt.append(el('small','财务引用的原文'),quote);excerpt.hidden=true;
    const message=el('p','','claim-reader-message');message.setAttribute('role','status');
    const toolbar=box('claim-reader-toolbar'),root=box('claim-reader visual-reader');root.dataset.source=doc.ref;
    frame.tabIndex=0;frame.setAttribute('aria-label',doc.name+' 连续阅读');frame.append(pages,end);
    const pinned=initial.page==null?1:Number(initial.page);
    const officeFile=['.doc','.docx','.ppt','.pptx'].includes(doc.ext);
    let zoom=100,angle=0,count=0,position=pinned,first=pinned,next=pinned,closed=false,request,signedQuote='';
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
      status.textContent=active?position+' / '+count+(active.office?.kind==='slides'?' 张':' 页'):'';
      currentNote.textContent=officeNote(active?.office);currentNote.hidden=!currentNote.textContent;
      excerpt.hidden=!(signedQuote && position===pinned && active);quote.textContent=signedQuote;
      previous.hidden=forward.hidden=count<=1;previous.disabled=position<=1;forward.disabled=position>=count;
      if(active) {
        root.dataset.page=String(position);root.dataset.pageSha256=active.sha;
      } else {delete root.dataset.page;delete root.dataset.pageSha256;}
      if(active?.office) root.dataset.officeKind=active.office.kind;else delete root.dataset.officeKind;
      if(active?.office?.visibility) root.dataset.slideVisibility=active.office.visibility;else delete root.dataset.slideVisibility;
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
    const expand=embedded?null:fullscreen(host,root,'凭证原件大图',()=>{if(loaded.has(position)) jump(position);});
    const downloadable=officeFile || ['.tif','.tiff','.heic','.heif'].includes(doc.ext);
    const full=link(downloadable?'下载原件':'打开原件',url+(downloadable?'':'?view=1'));
    if(downloadable) full.download=doc.name+(doc.named===false?doc.ext:'');else {full.target='_blank';full.rel='noopener';}
    toolbar.append(previous,status,forward,minus,percent,plus,turn,...(expand?[expand.button]:[]),full);
    const retry=action('重试',()=>load(),'plain');retry.hidden=true;
    root.append(box('claim-reader-head',box('claim-reader-toolbar',title,currentNote),toolbar),excerpt,frame,message,retry);host.replaceChildren(root);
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
      retry.hidden=true;nextPage.unobserve(end);
      message.textContent=officeFile && !basis?'正在本机生成 Office 排版预览…':'正在读取原页…';
      try {
        if(!Number.isSafeInteger(page) || page<1 || (initial.region || initial.page_sha256) && !initial.page ||
           initial.region && !initial.page_sha256 || initial.receipt && (!initial.page_sha256 || String(initial.receipt)!==String(initial.version))) throw Error('请选择有效的凭证版次、原页和页图摘要。');
        const response=await fetch(address(page,basis,page===pinned?initial.region:null),{signal:controller.signal,cache:'no-store'});
        if(!response.ok) throw Error((await response.json()).error || '原件暂时无法读取。');
        const length=Number(response.headers.get('X-Document-Pages')),sha=response.headers.get('X-Page-SHA256');
        if(response.headers.get('X-Original-SHA256')!==doc.sha256 || !sha || basis && basis!==sha) throw Error('预览所据原件或页图的摘要不符。');
        if(!Number.isSafeInteger(length) || length<page || count && length!==count) throw Error('无法确认原件页数。');
        const office=JSON.parse(response.headers.get('X-Office-Page') || 'null');
        if(officeFile && !['word','slides'].includes(office?.kind)) throw Error('无法验证 Office 排版信息。');
        const data=await response.arrayBuffer();
        if(sha!==await sha256(data)) throw Error('收到的页图与凭证摘要不符。');
        if(closed || controller!==request) return;
        const local=URL.createObjectURL(new Blob([data],{type:'image/jpeg'}));urls.push(local);
        const pageName=pageLabel(page,office),note=officeNote(office);
        const img=el('img');img.alt=[doc.name,pageName,note].filter(Boolean).join(' · ');img.src=local;img.draggable=false;
        await img.decode();if(closed || controller!==request) return;
        if(page===pinned && initial.region && !regions.has(page)) regions.set(page,ClaimPageRegion.parse(initial.region));
        const surface=box('claim-page-paper',img);orient(surface);
        const figure=el('figure'),caption=el('figcaption');caption.append(el('span',pageName));
        if(note) caption.append(el('strong',note,'claim-office-note'));
        if(office?.visibility) figure.dataset.slideVisibility=office.visibility;
        if(initial.receipt && page===pinned) caption.append(el('small',initial.region?'财务框选':'财务引用'));
        figure.dataset.page=String(page);figure.append(surface,caption);
        let lines=[];
        const cite=onCite?region=>{
          position=page;update();
          const text=region && lines.find(line=>String(line.region)===String(region))?.text;
          const selected=region?(text?'“'+text+'”':office?'框选原文':'框选票据'):'';
          onCite({document:doc.ref,page,page_sha256:sha,...(region?{region}:{})},[doc.name,pageName,note,selected].filter(Boolean).join(' · '));
        }:null;
        const selection=ClaimPageRegion.attach(surface,caption,{page,initial:regions.get(page),rotation:()=>angle,cite,office:!!office,
          download:box=>address(page,sha,box,true),
          onChange(region){regions.set(page,region);position=page;update();}});
        loaded.set(page,{figure,surface,selection,sha,office});pages.append(figure);count=length;next=page+1;
        const signedRegion=initial.receipt && page===pinned && initial.region;
        if(office) linePicker(figure,office,address(page,sha,page===pinned?initial.region:null)+'&text=1',doc.sha256,sha,
          result=>{
            lines=result;
            if(signedRegion) {
              const exact=lines.filter(line=>String(line.region)===String(signedRegion));
              signedQuote=exact.length===1?exact[0].text:'';update();
            }
          },cite?selection.choose:null,!!signedRegion);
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
  return {open,fullscreen,pageLabel,officeNote};
})();
