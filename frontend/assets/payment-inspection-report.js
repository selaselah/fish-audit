// Both report editions use a fixed workpaper. A signed edition also requires the exact finance sign-off.
const PaymentInspectionReport=(()=>{
  let active=null;
  const sections=['report-outcome','report-fees','report-rules','report-originals'];
  async function content(url,ctx,pin,signal) {
    const response=await fetch(url,{signal,cache:'no-store'});
    if(!response.ok) throw Error((await response.json()).error || '报告暂时无法读取。');
    if(response.headers.get('X-Workpaper-SHA256')!==ctx.bundle.sha256 || response.headers.get('X-Workpaper-Revision')!==String(ctx.rev) ||
       response.headers.get('X-Signoff-SHA256')!==pin) throw Error('报告未对应到所选底稿与签收版本。');
    const bytes=await response.arrayBuffer();
    const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),b=>b.toString(16).padStart(2,'0')).join('');
    if(response.headers.get('X-Content-SHA256')!==hash) throw Error('收到的报告与服务端摘要不符。');
    return new TextDecoder('utf-8',{fatal:true}).decode(bytes);
  }
  function close() {if(active?.open) active.close();}
  function open(ctx,sectionId=null,errorMessage='',options={}) {
    if(!ctx.bundle?.report.graph.payment_request || active?.open) return;
    const signed=ctx.bundle.payment_signoff?.sha256 || null;
    let pin=options.signed===false?null:signed,check=options.check || null,controller;
    const base=Team.cases()+'/'+ctx.id+'/reports/'+ctx.rev+'/inspection-report';
    const dialog=el('dialog','','quality-report-dialog');dialog.id='quality-report-dialog';dialog.setAttribute('aria-labelledby','quality-report-title');
    const heading=el('h2');heading.id='quality-report-title';
    const status=el('p','正在核对报告…','quality-report-status');status.setAttribute('role','status');
    const reader=box('quality-report-reader');reader.tabIndex=0;reader.setAttribute('aria-label','本版付款审核报告');
    const download=link('下载 MD','#','button'),separate=link('新标签页','#','button');separate.target='_blank';separate.rel='noopener';
    function url(format) {
      const args=new URLSearchParams({basis:ctx.bundle.sha256});
      if(pin) {args.set('signoff',pin);if(check) args.set('check',check);}
      if(format) args.set('format',format);
      return base+'?'+args;
    }
    function links() {
      download.href=url('md');download.download='fish-audit-'+ctx.id.slice(0,10)+'-R'+ctx.rev+(pin?'-signed':'')+'.md';
      separate.href=url()+(check?'#check-'+check:sectionId?'#'+sectionId:'');
    }
    const copy=action('复制全文',async ()=>{
      const signal=controller.signal,where=url('md'),seal=pin;copy.disabled=true;
      try {
        if(navigator.clipboard?.write && typeof ClipboardItem==='function') {
          const result=content(where,ctx,seal,signal).then(text=>new Blob([text],{type:'text/plain'}));
          await navigator.clipboard.write([new ClipboardItem({'text/plain':result})]);
        } else await navigator.clipboard.writeText(await content(where,ctx,seal,signal));
        if(!signal.aborted) status.textContent='已复制本版 Markdown 报告。';
      } catch(error) {if(!signal.aborted) status.textContent=error.message || '复制失败，可下载 Markdown 文件。';}
      finally {if(!signal.aborted) copy.disabled=false;}
    });
    const exit=action('关闭',close);exit.setAttribute('aria-label','关闭付款审核报告');
    const modes=box('quality-report-modes');modes.setAttribute('role','group');modes.setAttribute('aria-label','报告版本');
    const choose=next=>{if(pin===next) return;pin=next;sectionId='report-outcome';check=null;load();};
    const issuedButton=action('出具底稿',()=>choose(null)),signedButton=action('财务签收',()=>choose(signed));
    modes.append(issuedButton,signedButton);modes.hidden=!signed;
    dialog.append(box('quality-report-head',heading,box('quality-report-actions',copy,download,separate,exit)),modes,status,reader);
    async function load() {
      controller?.abort();controller=new AbortController();const signal=controller.signal;
      heading.textContent=(pin?'付款签收报告':'付款审核报告')+' · R'+ctx.rev;
      signedButton.setAttribute('aria-pressed',String(!!pin));issuedButton.setAttribute('aria-pressed',String(!pin));links();
      reader.replaceChildren();reader.setAttribute('aria-busy','true');copy.disabled=true;status.textContent='正在核对报告…';
      try {
        const html=await content(url(),ctx,pin,signal);if(signal.aborted) return;
        const doc=new DOMParser().parseFromString(html,'text/html'),article=doc.querySelector('article[data-payment-report]');
        if(article?.dataset.paymentReport!==ctx.bundle.sha256 || article.dataset.version!==String(ctx.rev) ||
          (article.dataset.reportSignoff || null)!==pin) throw Error('无法核对报告正文、签收凭据和版次。');
        const paper=document.importNode(article,true);
        for(const a of paper.querySelectorAll('a')) {
          const href=a.getAttribute('href');
          if(href.startsWith('#')) {
            a.onclick=event=>{
              event.preventDefault();const section=paper.querySelector(href);if(!section) return;
              sectionId=section.id;check=null;links();section.tabIndex=-1;section.scrollIntoView({block:'start'});section.focus({preventScroll:true});
            };
          } else if(a.dataset.signedJump) {
            a.addEventListener('click',event=>{
              if(event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || event.button!==0) return;
              const target=paper.querySelector('#check-'+CSS.escape(a.dataset.signedJump));if(!target) return;
              event.preventDefault();check=a.dataset.signedJump;sectionId='report-rules';links();target.open=true;
              target.tabIndex=-1;target.scrollIntoView({block:'start'});target.focus({preventScroll:true});
            });
          } else if(a.dataset.reportFinding) {
            a.addEventListener('click',event=>{
              if(event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || event.button!==0) return;
              const f=ctx.bundle.report.findings.find(item=>item.id===a.dataset.reportFinding);
              if(f && dialog.open) {event.preventDefault();close();PaymentChat.openInspection(f,a.dataset.reportExpense);}
            });
          } else if(!a.hasAttribute('download')) {a.target='_blank';a.rel='noopener';}
        }
        reader.replaceChildren(paper);reader.scrollTop=0;status.textContent='';copy.disabled=false;
        if(pin) {
          for(const fold of paper.querySelectorAll('.report-rule')) fold.addEventListener('toggle',()=>{
            if(signal.aborted || !fold.open && check!==fold.dataset.rule) return;
            check=fold.open?fold.dataset.rule:null;sectionId='report-rules';links();
          });
        }
        const target=check?paper.querySelector('#check-'+CSS.escape(check)):sectionId?paper.querySelector('#'+CSS.escape(sectionId)):null;
        if(target) {if(target.matches('details')) target.open=true;target.tabIndex=-1;target.scrollIntoView({block:'start'});target.focus({preventScroll:true});}
      } catch(error) {
        if(!signal.aborted) status.replaceChildren(el('span',error.message || '暂时无法读取报告。'),action('重试',load,'text-button'));
      } finally {if(!signal.aborted) reader.removeAttribute('aria-busy');}
    }
    dialog.addEventListener('close',()=>{controller?.abort();dialog.remove();if(active===dialog) active=null;},{once:true});
    document.body.append(dialog);active=dialog;dialog.showModal();
    if(errorMessage) {
      heading.textContent='付款审核报告';for(const control of [copy,download,separate,reader,modes]) control.remove();
      status.textContent=errorMessage;
    } else load();
  }
  function openSigned(bundle,check=null) {
    if(!bundle.payment_signoff || state.bundle?.sha256!==bundle.sha256) return;
    open({bundle,rev:bundle.rev,id:bundle.report.case_id},check?'report-rules':null,'',{check});
  }
  function ruleTrace(bundle,f) {
    if(!bundle.report.graph.payment_request) return null;
    const rules=bundle.review_log?.finance_rule_citations || bundle.finance_rule_citations;
    const rule=rules?.[f.id],signed=bundle.payment_signoff;
    const trace=box('payment-rule-trace');trace.dataset.ruleTrace=f.id;
    if(/^[A-Z]\d{2}$/.test(f.rule)) {
      trace.append(el('small','系统检查 '+f.rule+(f.version?' · '+f.version:'')));
      if(f.fee_category?.revision) trace.append(el('span','执行企业归类表 V'+f.fee_category.revision));
    }
    if(rule) trace.append(PaymentReviewLog.citedRule(bundle,f,rule));
    if(signed) {
      const button=action('本项签收依据',()=>openSigned(bundle,f.id),'text-button');
      button.dataset.signedCheck=f.id;button.setAttribute('aria-haspopup','dialog');trace.append(button);
    }
    return trace.childElementCount?trace:null;
  }
  function follow(ctx) {
    const p=Team.route().params,fields=['quality_report','report_section','report_signoff','report_check'];
    if(!fields.some(k=>p.has(k))) {ctx.reportLocation=null;return;}
    if(ctx.reportLocation===p.toString()) return;ctx.reportLocation=p.toString();
    const check=p.get('report_check'),pin=p.get('report_signoff'),section=p.get('report_section');
    if(p.get('rev')===String(ctx.rev) && p.get('quality_report')===ctx.bundle.sha256 &&
       [...p.keys()].every(k=>(k==='rev' || fields.includes(k)) && p.getAll(k).length===1) && (section===null || sections.includes(section)) &&
       (pin===null || !!pin && pin===ctx.bundle.payment_signoff?.sha256) &&
       (check===null || pin && (!section || section==='report-rules') && ctx.bundle.report.findings.some(f=>f.id===check)))
      open(ctx,section,'',{signed:pin!==null,check});
    else open(ctx,null,'这个链接的底稿、签收凭据或检查与所选版本不一致。请核对原链接。');
  }
  return {open,openSigned,ruleTrace,close,follow};
})();
