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
  function open(host,doc,url,embedded=false) {
    const controller=new AbortController(), urls=[];
    const title=el('strong',doc.name),status=el('span','','claim-reader-position');
    const frame=el('div','','claim-reader-frame'),pages=el('div','','claim-reader-pages'),end=el('div','','claim-page-end');
    const message=el('p','','claim-reader-message');message.setAttribute('role','status');
    const toolbar=box('claim-reader-toolbar'), root=box('claim-reader');
    frame.tabIndex=0;frame.setAttribute('aria-label',doc.name+' 连续阅读');frame.append(pages,end);
    let zoom=100,angle=0,loaded=0,count=1,loading=false,closed=false,position=1;
    const pageSizes=new Map();
    const onVisible=new IntersectionObserver(entries=>{
      for(const entry of entries) {
        if(entry.isIntersecting) pageSizes.set(entry.target,entry.intersectionRect.height);
        else pageSizes.delete(entry.target);
      }
      if(pageSizes.size) position=Number([...pageSizes].sort((a,b)=>b[1]-a[1])[0][0].dataset.page);
      update();
    },{root:frame,threshold:[0,.1,.25,.5,.75,1]});
    const nextPage=new IntersectionObserver(entries=>{if(entries.some(e=>e.isIntersecting)) load();},{root:frame,rootMargin:'180px'});
    const minus=action('−',()=>scale(-25)),percent=el('span','100%'),plus=action('+',()=>scale(25));
    minus.setAttribute('aria-label','缩小原件');plus.setAttribute('aria-label','放大原件');
    function update() {
      status.textContent=loaded?position+' / '+count+' 页':'';
      percent.textContent=zoom+'%';minus.disabled=zoom<=50;plus.disabled=zoom>=200;
    }
    function scale(step) {zoom=Math.max(50,Math.min(200,zoom+step));pages.style.width=zoom+'%';update();}
    function orient(paper) {
      const img=paper.firstChild,ratio=img.naturalWidth/img.naturalHeight,sideways=angle%180!==0;
      paper.style.aspectRatio=String(sideways?1/ratio:ratio);
      img.style.width=(sideways?ratio*100:100)+'%';
      img.style.transform='translate(-50%,-50%) rotate('+angle+'deg)';
    }
    const turn=action('旋转',()=>{angle=(angle+90)%360;for(const paper of pages.querySelectorAll('.claim-page-paper')) orient(paper);});
    turn.setAttribute('aria-label','顺时针旋转原件');
    const expand=embedded?null:fullscreen(host,root,'凭证原件大图');
    const full=link('打开原件',url+'?view=1');full.target='_blank';full.rel='noopener';
    toolbar.append(status,minus,percent,plus,turn,...(expand?[expand.button]:[]),full);
    const retry=action('重试',()=>load(),'plain');retry.hidden=true;
    root.append(box('claim-reader-head',title,toolbar),frame,message,retry);host.replaceChildren(root);
    async function load() {
      if(loading || closed || loaded>=count) return;
      loading=true;retry.hidden=true;nextPage.unobserve(end);
      const page=loaded+1,pdf=doc.ext==='.pdf';message.textContent='正在读取原件…';
      try {
        const response=await fetch(url+(pdf?'/pages/'+page:'?view=1'),{signal:controller.signal,cache:'no-store'});
        if(!response.ok) throw new Error((await response.json()).error || '原件暂时无法读取。');
        if(response.headers.get('X-Original-SHA256')!==doc.sha256) throw new Error('预览所据的原件摘要不符。');
        const length=pdf?Number(response.headers.get('X-Document-Pages')):1;
        if(!Number.isSafeInteger(length) || length<page) throw new Error('无法读取原件页数。');
        const blob=await response.blob();
        if(closed) return;
        const local=URL.createObjectURL(blob);urls.push(local);
        const img=el('img');img.alt=doc.name+' · 第 '+page+' 页';img.src=local;
        await img.decode();if(closed) return;
        const surface=box('claim-page-paper',img);orient(surface);
        const paper=el('figure');paper.dataset.page=String(page);paper.append(surface,el('figcaption','第 '+page+' 页'));
        pages.append(paper);loaded=page;count=length;message.textContent='';onVisible.observe(paper);update();
        if(loaded<count) nextPage.observe(end);
      } catch(e) {
        if(!closed) {message.textContent=e.message || '原件暂时无法预览。';retry.hidden=false;}
      } finally {loading=false;}
    }
    load();
    return ()=>{
      closed=true;controller.abort();nextPage.disconnect();onVisible.disconnect();
      expand?.close();
      for(const item of urls) URL.revokeObjectURL(item);
    };
  }
  return {open,fullscreen};
})();
