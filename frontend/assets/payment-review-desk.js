// Keep the submitted payment, the original page and the human decision accessible on every workpaper tab.
const PaymentReviewDesk = (() => {
  let sourceKey, outcomeKey, request, selectPage;

  function clear() {
    request?.abort();request=null;selectPage=null;sourceKey=null;outcomeKey=null;
    $('#payment-review-desk').classList.remove('combined');
    for (const id of ['payment-original','payment-outcome']) {
      const panel=$('#'+id);panel.hidden=true;panel.replaceChildren();
      delete panel.dataset.reviewPage;
    }
  }

  function originals(detail,bundle,scope) {
    const panel=$('#payment-original'), graph=bundle?.report.graph;
    const key=JSON.stringify([detail.id,bundle?.rev,scope?.key,bundle?null:detail.documents.map(d=>[d.id,d.pages,d.sha256])]);
    if (key===sourceKey) return;
    sourceKey=key;request?.abort();selectPage=null;delete panel.dataset.reviewPage;
    const docs=(graph?.documents || detail.documents).filter(d=>!scope || scope.pages.has(d.id));
    const options=new Map();
    for (const doc of docs) {
      for (const page of OriginalReader.pageNumbers(doc,graph)) {
        if (!scope || scope.pages.get(doc.id).has(page)) options.set(doc.id+'/p'+page,{doc,page});
      }
    }
    const heading=box('review-pane-heading',el('h2',scope?'本行附件':'付款附件'),el('small',docs.length+' 份'));
    panel.replaceChildren(heading);
    if (!options.size) {
      panel.append(el('p',scope?'本行尚无可定位的附件。':docs.length?docs.map(d=>d.name).join('、')+' · 等待分页':'尚无附件。','small'));
      if (scope) panel.append(PaymentRows.wholeButton());
      return;
    }
    const picker=el('select');picker.id='payment-original-page';picker.setAttribute('aria-label','选择付款附件及页码');
    for (const [ref,{doc,page}] of options) picker.add(new Option(doc.name+' · 第 '+page+' 页',ref));
    const zoom=action('放大原页',()=>{
      const {doc,page}=options.get(picker.value);
      openPage(doc.id,page);
    },'original-zoom-label');zoom.prepend(glyph('arrows-angle-expand'));
    const viewport=box('payment-original-scroll');viewport.tabIndex=0;
    viewport.setAttribute('role','region');viewport.setAttribute('aria-label','付款原页，可滚动阅读');
    const message=el('p','','small');message.setAttribute('role','status');
    panel.append(picker,box('payment-original-frame',viewport,zoom),message);
    selectPage=ref=>{
      if (!options.has(ref)) return;
      picker.value=ref;zoom.hidden=false;
      const {doc,page}=options.get(ref);
      panel.dataset.reviewPage=ref;zoom.setAttribute('aria-label','放大原页 · '+doc.name+' 第 '+page+' 页');
      const image=el('img');image.alt=doc.name+' · 第 '+page+' 页';
      viewport.replaceChildren(image);viewport.scrollTop=0;message.hidden=true;
      request?.abort();
      const controller=new AbortController();request=controller;
      loadReviewImage(image,workpaperSource(doc.id,'pages/'+page),controller.signal).catch(error=>{
        if (controller.signal.aborted) return;
        message.hidden=false;message.textContent=error.message;
        message.append(action('重试',()=>selectPage(ref),'text-button'));
      });
    };
    picker.addEventListener('change',()=>{
      selectPage(picker.value);
      if (bundle) {
        PaymentRows.pinTab(state.tab,picker.value);
        if (state.tab==='evidence') renderCase(true);
        dispatchEvent(new Event('payment-original-change'));
      }
    });
    const params=Team.route().params, requested=params.get('preview');
    const preferred=requested || scope?.preferred || '', pageRef=preferred.split('/').slice(0,2).join('/');
    if (requested && (!options.has(pageRef) || params.get('rev')!==String(bundle?.rev) || (params.get('payrow') || '')!==(scope?.key || '') ||
        requested!==pageRef && !(scope?scope.refs.has(requested):graph?.facts.some(f=>f.id===requested)))) {
      const empty=new Option('选择原件页','');empty.disabled=true;picker.add(empty,0);picker.value='';
      zoom.hidden=true;message.textContent='此位置未列入当前版本或付款行。';
      return;
    }
    selectPage(options.has(pageRef)?pageRef:options.keys().next().value);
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
    panel.replaceChildren(box('review-pane-heading',el('h2','审核结论'),el('small',rev?'整笔 · R'+rev:'整笔付款')),stateLabel);
    if (bundle) {
      const {result}=bundle.report;
      const ai=box('payment-ai-result',el('small','AI 建议'),tag(result.verdict));
      appendHumanReview(ai,result,'small');panel.append(ai);
      const counts=result.counts;
      const totals=[['issue','问题'],['risk','风险'],['missing','待补证']].filter(([key])=>counts[key]>0);
      if (totals.length) panel.append(el('small',totals.map(([key,label])=>counts[key]+' 项'+label).join(' · '),'outcome-counts'));
      const finding=priorityFindings(bundle.report.findings)[0];
      if (finding) {
        const params=new URLSearchParams({rev:String(rev),finding:finding.id});
        const link=Team.paperLink(finding.title,detail.id,'outcome-finding',params);
        link.prepend(glyph('exclamation-diamond'));link.append(glyph('chevron-down'));panel.append(link);
      }
    }
    if (signed) {
      panel.append(box('payment-signature',el('strong',signed.reviewer),el('time',time(signed.time)),el('p',signed.note)));
      if (pin?.resolved_rev) {
        panel.append(Team.paperLink('查看最终签收 R'+pin.resolved_rev,detail.id,'source-jump',new URLSearchParams({rev:pin.resolved_rev})));
      } else if (bundle && PeerReview.canResolve(detail,pin,signed)) {
        panel.append(action('填写复核意见',()=>PeerReview.open(detail,bundle,pin,signed),'primary'));
      } else if (pin && !pin.resolved_rev && signed.decision==='escalate') {
        panel.append(el('small','等待另一位审核人员签收。','small'));
      }
    } else if (bundle && canReviewCurrentPaper()) panel.append(action('审核本笔付款',()=>openReview(null),'primary'));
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
