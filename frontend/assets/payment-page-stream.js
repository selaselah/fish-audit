// Original images share one scroll area. A single document can expose a subset of pages for a payment row.
const PaymentPageStream=(()=>{
  function create(viewport,onRead,observed,citation,onSheet) {
    let controller,observer,active,frame=0,alignedAt=null;
    const sheets=new Map();
    function stop() {
      observer?.disconnect();controller?.abort();cancelAnimationFrame(frame);frame=0;active=null;alignedAt=null;sheets.clear();
      onSheet?.(null);
      viewport.replaceChildren();
    }
    function read() {
      frame=0;
      if (!active || !viewport.clientHeight) return;
      if(alignedAt!==null && Math.abs(viewport.scrollTop-alignedAt)<1) return;
      alignedAt=null;
      const target=viewport.getBoundingClientRect().top+Math.min(80,viewport.clientHeight*.25);
      let picked;
      for (const item of sheets.values()) {
        if (item.plane.getBoundingClientRect().top<=target || !picked) picked=item;
        else break;
      }
      if (viewport.scrollTop>0 && viewport.scrollTop+viewport.clientHeight>=viewport.scrollHeight-2) picked=[...sheets.values()].at(-1);
      if (picked && picked!==active) {markPageRects(active.overlay,[]);active=picked;onRead(picked.ref);}
    }
    function scroll() {if (!frame) frame=requestAnimationFrame(read);}
    viewport.addEventListener('scroll',scroll,{passive:true});
    function mount(doc,pages) {
      stop();const abort=new AbortController();controller=abort;
      function load(item) {
        if (item.job) return item.job;
        const source=item.ref===observed?.ref?base()+'/documents/'+doc.id+'/pages/'+item.page+'?run_event='+observed.seq:
          workpaperSource(doc.id,'pages/'+item.page);
        const expected=citation && item.ref===citation.doc+'/p'+citation.page?citation.page_sha256:undefined;
        item.job=loadReviewImage(item.image,source,abort.signal,expected).then(()=>{
          if (!abort.signal.aborted) item.plane.style.aspectRatio=item.image.naturalWidth+' / '+item.image.naturalHeight;
        }).catch(error=>{
          if (abort.signal.aborted) return;
          item.job=null;
          const retry=action('重试本页',()=>{message.remove();load(item);},'text-button');
          const message=box('stream-error',el('span',error.message),retry);
          message.setAttribute('role','status');item.plane.append(message);
        });
        return item.job;
      }
      observer=new IntersectionObserver(entries=>{
        for (const entry of entries) if (entry.isIntersecting) {
          const item=sheets.get(entry.target.dataset.nativePage);if (item) load(item);
          observer.unobserve(entry.target);
        }
      },{root:viewport,rootMargin:'100% 0px'});
      for (const page of pages) {
        const ref=doc.id+'/p'+page,image=el('img');
        image.alt=doc.name+' · 第 '+page+' 页';
        const plane=box('attachment-plane stream-sheet',image), overlay=document.createElementNS('http://www.w3.org/2000/svg','svg');
        overlay.setAttribute('viewBox','0 0 1000 1000');overlay.setAttribute('preserveAspectRatio','none');overlay.setAttribute('aria-hidden','true');
        plane.dataset.nativePage=ref;plane.setAttribute('aria-label',image.alt);plane.append(overlay);
        const item={ref,plane,image,overlay,page};item.load=()=>load(item);
        sheets.set(ref,item);viewport.append(plane);onSheet?.(item);observer.observe(plane);
      }
      viewport.scrollTop=0;
    }
    function show(ref,rects) {
      const item=sheets.get(ref);if (!item) return;
      if (active && active!==item) markPageRects(active.overlay,[]);
      active=item;markPageRects(item.overlay,rects || []);
      function align() {
        if (active!==item || controller.signal.aborted || !viewport.isConnected) return;
        const mark=item.overlay.querySelector('rect');
        const top=viewport.getBoundingClientRect().top;
        const start=item.plane.getBoundingClientRect().top-top-4;
        const marked=mark?mark.getBoundingClientRect().top-top-viewport.clientHeight*.35:start;
        viewport.scrollTop+=Math.max(start,marked);
        alignedAt=viewport.scrollTop;
      }
      align();
      const first=viewport.scrollTop;
      item.load().then(()=>{if (Math.abs(viewport.scrollTop-first)<3) align();});
    }
    return {mount,show,highlight(rects){if (active) markPageRects(active.overlay,rects);},
      dispose(){stop();viewport.removeEventListener('scroll',scroll);}};
  }
  return {create};
})();
