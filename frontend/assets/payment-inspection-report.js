// The dialog, standalone report and Markdown all represent the same immutable workpaper revision.
const PaymentInspectionReport=(()=>{
  let active=null;
  async function content(url,ctx,signal) {
    const response=await fetch(url,{signal,cache:'no-store'});
    if(!response.ok) throw Error((await response.json()).error || '报告暂时无法读取。');
    if(response.headers.get('X-Workpaper-SHA256')!==ctx.bundle.sha256 || response.headers.get('X-Workpaper-Revision')!==String(ctx.rev))
      throw Error('报告未对应到所选底稿版本。');
    const bytes=await response.arrayBuffer();
    const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),b=>b.toString(16).padStart(2,'0')).join('');
    if(response.headers.get('X-Content-SHA256')!==hash) throw Error('收到的报告与服务端摘要不符。');
    return new TextDecoder('utf-8',{fatal:true}).decode(bytes);
  }
  function close() {if(active?.open) active.close();}
  function open(ctx,sectionId=null,errorMessage='') {
    if(!ctx.bundle?.report.graph.payment_request || active?.open) return;
    const base=Team.cases()+'/'+ctx.id+'/reports/'+ctx.rev+'/inspection-report?basis='+ctx.bundle.sha256;
    const plain=base+'&format=md',controller=new AbortController(),dialog=el('dialog','','quality-report-dialog');
    dialog.id='quality-report-dialog';dialog.setAttribute('aria-labelledby','quality-report-title');
    const heading=el('h2','付款审核报告 · R'+ctx.rev);heading.id='quality-report-title';
    const status=el('p','正在核对报告…','quality-report-status');status.setAttribute('role','status');
    const reader=box('quality-report-reader');reader.tabIndex=0;reader.setAttribute('aria-label','本版付款审核报告');
    const download=link('下载 MD',plain,'button');download.download='fish-audit-'+ctx.id.slice(0,10)+'-R'+ctx.rev+'.md';
    const separate=link('新标签页',base,'button');separate.target='_blank';separate.rel='noopener';
    const copy=action('复制全文',async ()=>{
      copy.disabled=true;
      try {
        const text=await content(plain,ctx,controller.signal);
        if(dialog.open) {await navigator.clipboard.writeText(text);status.textContent='已复制本版 Markdown 报告。';}
      } catch(error) {if(dialog.open) status.textContent=error.message || '复制失败，可下载 Markdown 文件。';}
      finally {copy.disabled=false;}
    });
    copy.disabled=true;
    const exit=action('关闭',close);exit.setAttribute('aria-label','关闭付款审核报告');
    dialog.append(box('quality-report-head',heading,box('quality-report-actions',copy,download,separate,exit)),status,reader);
    async function load() {
      status.textContent='正在核对报告…';
      try {
        const html=await content(base,ctx,controller.signal);
        if(!dialog.open) return;
        const doc=new DOMParser().parseFromString(html,'text/html'),article=doc.querySelector('article[data-payment-report]');
        if(article?.dataset.paymentReport!==ctx.bundle.sha256 || article.dataset.version!==String(ctx.rev)) throw Error('无法核对报告正文和版次。');
        const paper=document.importNode(article,true);
        for(const a of paper.querySelectorAll('a')) {
          const href=a.getAttribute('href');
          if(href.startsWith('#')) {
            a.onclick=event=>{
              event.preventDefault();
              const section=paper.querySelector(href);
              section?.scrollIntoView({block:'start',behavior:'instant'});
              if(section) {section.tabIndex=-1;section.focus({preventScroll:true});}
            };
          } else if(a.dataset.reportFinding) {
            a.addEventListener('click',event=>{
              if(event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || event.button!==0) return;
              const finding=ctx.findings.get(a.dataset.reportFinding);
              if(finding && dialog.open) {event.preventDefault();close();PaymentChat.openInspection(finding,a.dataset.reportExpense);}
            });
          } else {
            a.target='_blank';a.rel='noopener';
          }
        }
        reader.replaceChildren(paper);status.textContent='';copy.disabled=false;
        if(sectionId) {
          const section=paper.querySelector('#'+CSS.escape(sectionId));
          if(section) {section.tabIndex=-1;section.scrollIntoView({block:'start'});section.focus({preventScroll:true});}
        }
      } catch(error) {
        if(dialog.open) {status.replaceChildren(el('span',error.message || '暂时无法读取本版报告。'),action('重试',load,'text-button'));}
      }
    }
    dialog.addEventListener('close',()=>{controller.abort();dialog.remove();if(active===dialog) active=null;},{once:true});
    document.body.append(dialog);active=dialog;dialog.showModal();
    if(errorMessage) {
      for(const control of [copy,download,separate,reader]) control.remove();
      status.textContent=errorMessage;
    } else load();
  }
  function follow(ctx) {
    const p=Team.route().params;
    if(!p.has('quality_report') && !p.has('report_section')) {ctx.reportLocation=null;return;}
    if(ctx.reportLocation===p.toString()) return;
    ctx.reportLocation=p.toString();
    if(p.get('rev')===String(ctx.rev) && p.get('quality_report')===ctx.bundle.sha256 &&
       [...p.keys()].every(k=>['rev','quality_report','report_section'].includes(k) && p.getAll(k).length===1) &&
       (!p.has('report_section') || ['report-outcome','report-fees','report-rules','report-originals'].includes(p.get('report_section'))))
      open(ctx,p.get('report_section'));
    else open(ctx,null,'这个链接的底稿摘要或报告章节与当前版本不一致。请核对原链接。');
  }
  return {open,close,follow};
})();
