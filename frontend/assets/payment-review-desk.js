// Keep the submitted payment, the original page and the human decision accessible on every workpaper tab.
const PaymentReviewDesk = (() => {
  let sourceKey, outcomeKey, request, selectPage;

  function clear() {
    request?.abort();request=null;selectPage=null;sourceKey=null;outcomeKey=null;
    $('#payment-review-desk').classList.remove('combined');
    for (const id of ['payment-original','payment-information','payment-outcome']) {
      const panel=$('#'+id);panel.hidden=true;panel.replaceChildren();
      delete panel.dataset.reviewPage;delete panel.dataset.reviewFact;
    }
  }

  function originals(detail,bundle,scope) {
    const panel=$('#payment-original'), graph=bundle?.report.graph;
    const desk=state.tab==='report' && !!bundle;
    const key=JSON.stringify([detail.id,bundle?.sha256,scope?.key,desk,canReviewCurrentPaper(),bundle?null:detail.documents.map(d=>[d.id,d.pages,d.sha256])]);
    if (key===sourceKey) return;
    sourceKey=key;request?.abort();selectPage=null;delete panel.dataset.reviewPage;delete panel.dataset.reviewFact;
    const info=$('#payment-information');info.hidden=!desk;info.replaceChildren();
    const fields=desk?PaymentDocuments.panel(bundle,detail,scope,(doc,page,fact)=>{
      selectPage?.(doc+'/p'+page,fact,true);
      viewport.focus({preventScroll:true});viewport.scrollIntoView({block:'nearest'});
    },{workbench:true}):null;
    if (fields) info.append(fields.root);
    const docs=(graph?.documents || detail.documents).filter(d=>!scope || scope.pages.has(d.id));
    const options=new Map(), files=new Map();
    const nav=el('nav','','payment-file-list');nav.setAttribute('aria-label','付款附件列表');
    for (const doc of docs) {
      const pages=OriginalReader.pageNumbers(doc,graph).filter(page=>!scope || scope.pages.get(doc.id).has(page));
      const first=pages.length?doc.id+'/p'+pages[0]:'';
      const button=AttachmentPreview.fileButton(doc,pages,graph,()=>{
        if (button.getAttribute('aria-pressed')!=='true') selectPage(first,null,true);
      });
      button.dataset.paymentFile=doc.id;
      if (first) button.dataset.firstPage=first;
      button.setAttribute('aria-pressed','false');button.setAttribute('aria-controls','payment-original-preview');
      nav.append(button);files.set(doc.id,{button,pages});
      for (const page of pages) options.set(doc.id+'/p'+page,{doc,page});
    }
    const heading=box('review-pane-heading',el('h2',scope?'本行附件':'付款附件'),el('small',docs.length+' 份'));
    const picker=el('select');picker.id='payment-original-page';picker.setAttribute('aria-label','原件页码');
    const zoom=action('',()=>{
      const {doc,page}=options.get(picker.value);
      openPage(doc.id,page,panel.dataset.reviewFact);
    },'original-zoom-label');
    zoom.append(glyph('arrows-angle-expand'),el('span','放大原页'));zoom.title='放大原页';
    const name=el('h3','原页预览');
    const toolbar=box('payment-preview-tools',name,picker,zoom);
    const viewport=box('payment-original-scroll');viewport.tabIndex=0;
    viewport.setAttribute('role','region');viewport.setAttribute('aria-label','付款原页，可滚动阅读');
    const frame=box('payment-original-frame',viewport),message=el('p','','original-status');message.setAttribute('role','status');
    const preview=box('payment-file-preview',toolbar,frame,message);preview.id='payment-original-preview';
    panel.replaceChildren(box('payment-file-rail',heading,nav),preview);
    picker.hidden=true;zoom.hidden=true;
    if (!options.size) {
      message.textContent=scope?'本行尚无可定位的附件。':docs.length?(graph?'此版未留存页图。':'等待附件分页。'):'尚无附件。';
      if (scope) message.append(PaymentRows.wholeButton());
      frame.hidden=true;return;
    }
    let selectedFile;
    selectPage=(ref,fact=null,pin=false)=>{
      if (!options.has(ref) || fact && (ref!==fact.doc+'/p'+fact.page || scope && !scope.refs.has(fact.id))) return;
      const {doc,page}=options.get(ref);
      const file=files.get(doc.id);
      if (selectedFile!==file) {
        selectedFile?.button.setAttribute('aria-pressed','false');
        file.button.setAttribute('aria-pressed','true');selectedFile=file;
        const listRect=nav.getBoundingClientRect(),fileRect=file.button.getBoundingClientRect();
        if (fileRect.top<listRect.top) nav.scrollTop+=fileRect.top-listRect.top;
        else if (fileRect.bottom>listRect.bottom) nav.scrollTop+=fileRect.bottom-listRect.bottom;
        picker.replaceChildren(...file.pages.map(n=>new Option('第 '+n+' 页',doc.id+'/p'+n)));
        picker.disabled=file.pages.length===1;name.textContent=doc.name;name.title=doc.name;
      }
      picker.value=ref;picker.hidden=false;zoom.hidden=false;frame.hidden=false;
      if (fact) panel.dataset.reviewFact=fact.id;
      else delete panel.dataset.reviewFact;
      fields?.follow(doc.id,page,!!fact,fact);
      panel.dataset.reviewPage=ref;zoom.setAttribute('aria-label','放大原页 · '+doc.name+' 第 '+page+' 页');
      const image=el('img');image.alt=doc.name+' · 第 '+page+' 页';
      const plane=box('attachment-plane',image), overlay=document.createElementNS('http://www.w3.org/2000/svg','svg');
      overlay.setAttribute('viewBox','0 0 1000 1000');overlay.setAttribute('preserveAspectRatio','none');overlay.setAttribute('aria-hidden','true');
      const line=fact && !MandateOriginals.images.has(doc.ext) && fact.source_line;
      markPageRects(overlay,line?.rects || []);plane.append(overlay);
      viewport.replaceChildren(plane);viewport.scrollTop=0;
      message.hidden=!fact;message.textContent=fact?[fact.label || fact.field,line?.number?'原文第 '+line.number+' 行':'第 '+page+' 页',statusName(fact.status)].join(' · '):'';
      request?.abort();
      const controller=new AbortController();request=controller;
      loadReviewImage(image,workpaperSource(doc.id,'pages/'+page),controller.signal).then(()=>{
        if (controller.signal.aborted) return;
        const mark=overlay.querySelector('rect');
        if (mark) viewport.scrollTop+=mark.getBoundingClientRect().top-viewport.getBoundingClientRect().top-viewport.clientHeight*.35;
      }).catch(error=>{
        if (controller.signal.aborted) return;
        message.hidden=false;message.textContent=error.message;
        message.append(action('重试',()=>selectPage(ref,fact),'text-button'));
      });
      if (pin && bundle) {
        PaymentRows.pinTab(state.tab,fact?.id || ref);
        if (state.tab==='evidence') renderCase(true);
        dispatchEvent(new Event('payment-original-change'));
      }
    };
    picker.addEventListener('change',()=>selectPage(picker.value,null,true));
    const params=Team.route().params, requested=params.get('preview');
    const preferred=requested || scope?.preferred || '', pageRef=preferred.split('/').slice(0,2).join('/');
    const fact=graph && graphIndex(graph).facts.get(preferred);
    if (requested && (params.getAll('preview').length!==1 || params.getAll('rev').length!==1 || params.getAll('payrow').length>1 ||
        !options.has(pageRef) || params.get('rev')!==String(bundle?.rev) || (params.get('payrow') || '')!==(scope?.key || '') ||
        requested!==pageRef && (!fact || scope && !scope.refs.has(requested)))) {
      frame.hidden=true;message.textContent='此位置未列入当前版本或付款行。请选择左侧文件。';
      return;
    }
    selectPage(options.has(pageRef)?pageRef:options.keys().next().value,requested?fact:null);
  }

  function outcome(detail,bundle) {
    const panel=$('#payment-outcome'), rev=bundle?.rev ?? detail.rev;
    const signed=detail.decisions.find(d=>d.rev===rev), pin=detail.referrals?.find(r=>r.rev===rev);
    const key=JSON.stringify([detail.id,rev,!!bundle,detail.rev,detail.status,signed,pin,detail.can_review,Team.session.user?.id]);
    if (key===outcomeKey) return;
    outcomeKey=key;
    const final={approve:'已通过',return:'已驳回',escalate:'待第二人复核'}[signed?.decision];
    const waiting=rev && rev!==detail.rev?'本版未签收':['queued','running','failed'].includes(detail.status)?'待完成审核':'待人工复核';
    const stateLabel=el('strong',final || waiting,'payment-final-status');
    stateLabel.dataset.decision=signed?.decision || 'pending';
    panel.replaceChildren(box('review-pane-heading',el('h2','人工签收'),el('small',rev?'整笔 · R'+rev:'整笔付款')),stateLabel);
    if (signed) {
      panel.append(box('payment-signature',el('strong',signed.reviewer),el('time',time(signed.time)),el('p',signed.note)));
      if (pin?.resolved_rev) {
        panel.append(Team.paperLink('查看最终签收 R'+pin.resolved_rev,detail.id,'source-jump',new URLSearchParams({rev:pin.resolved_rev})));
      } else if (bundle && PeerReview.canResolve(detail,pin,signed)) {
        panel.append(action('填写复核意见',()=>PeerReview.open(detail,bundle,pin,signed),'primary'));
      } else if (pin && !pin.resolved_rev && signed.decision==='escalate') {
        panel.append(el('small','等待另一位审核人员签收。','small'));
      }
    } else if (bundle && canReviewCurrentPaper()) panel.append(action('退回补件',()=>{
      openReview(null);$('#review-decision input[value=return]').click();$('#review-note').focus();
    },'outline payment-return'),action('审核本笔付款',()=>openReview(null),'primary'));
  }

  function render(detail,bundle) {
    if (!(bundle?bundle.report.graph.payment_request:detail.payment_request)) {
      if (sourceKey || outcomeKey) clear();
      return;
    }
    $('#payment-review-desk').classList.add('combined');
    $('#payment-original').hidden=false;$('#payment-outcome').hidden=false;
    originals(detail,bundle,PaymentRows.scope());outcome(detail,bundle);
  }
  addEventListener('attachment-preview-change',()=>{
    const ref=$('#attachment-preview')?.dataset.preview?.split('/').slice(0,2).join('/');
    if (ref && $('#payment-original-page')?.value!==ref) selectPage?.(ref);
  });
  return {render,clear};
})();
