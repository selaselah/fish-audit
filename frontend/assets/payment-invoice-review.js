// A reviewer may compare a still-unresolved model reading with the issued native invoice.
const PaymentInvoiceReview=(()=>{
  const contexts=new WeakMap(),tabNames=['attention','rules','guidance'];
  const linkKeys=['invoice_finding','invoice_fee','invoice_basis','invoice_tab'];
  function actor() {
    return [Team.cases(),Team.session?.user?.id || '',Team.current?.role || Team.session?.local_review_role || 'auditor'].join('/');
  }
  function current(result) {
    return state.detail?.id===result.case_id && state.bundle?.rev===result.rev && state.bundle.sha256===result.basis;
  }
  function reading(label,value) {
    const row=el('div'),cell=el('dd');
    cell.append(el('span',value),el('small',String([...value].length)+' 位'));row.append(el('dt',label),cell);
    return row;
  }
  function compare(result) {
    const group=el('dl','','invoice-number-values');
    group.append(reading('提单填报',result.declared),reading('模型读数',result.candidate.value),reading('原票印字',result.source.value));
    return group;
  }
  function editorValues(result) {
    const group=el('dl','','invoice-number-values');
    group.append(reading('模型读数',result.candidate.value),reading('更正票号',result.source.value));
    return group;
  }
  async function originalStrip(result,image) {
    const s=result.source,canvas=await EvidenceCompare.lineExcerpt({source_line:{rects:s.rects}},null,image);
    const pane=image.closest('#amend-original');
    if(!canvas || !pane || !current(result) || !pane.closest('dialog[open]')) return;
    canvas.setAttribute('role','img');canvas.setAttribute('aria-label','原票第 '+s.page+' 页第 '+s.line+' 行，'+s.quote);
    const toggle=action('查看整页',()=>{
      const full=pane.dataset.invoiceView==='line';
      pane.dataset.invoiceView=full?'page':'line';toggle.setAttribute('aria-expanded',String(full));
      toggle.textContent=full?'返回票号原行':'查看整页';
    },'text-button');
    toggle.setAttribute('aria-controls','amend-image');toggle.setAttribute('aria-expanded','false');
    pane.dataset.invoiceView='line';
    pane.prepend(box('invoice-number-strip',box('panel-head',el('strong','原票影像 · 第 '+s.line+' 行'),toggle),canvas));
    pane.scrollTop=0;
  }
  function binding(result) {
    if(!current(result) || result.kind!=='located') return null;
    const graph=state.bundle.report.graph, s=result.source;
    const doc=graph.documents.find(d=>d.id===s.doc && d.sha256===s.source_sha256);
    const fact=graph.facts.find(f=>f.id===result.candidate.id && f.field==='invoice_id' && f.value===result.candidate.value &&
      f.doc===s.doc && f.page===s.page && f.page_sha256===s.page_sha256 && f.source_sha256===s.source_sha256);
    const finding=state.bundle.report.findings.find(f=>f.id===result.finding);
    const owner=finding && PaymentInspection.findingExpense(state.bundle,finding);
    if(!doc || !fact || owner?.fee.key!==result.expense) return null;
    return {doc,fact};
  }
  function activeTab() {
    const tab=$('#quality-panel')?.getAttribute('aria-labelledby')?.replace('quality-tab-','');
    return tabNames.includes(tab)?tab:'rules';
  }
  function linkData(result,tab=activeTab()) {
    return {invoice_finding:result.finding,invoice_fee:result.expense,invoice_basis:result.basis,invoice_tab:tab};
  }
  function register(node,result) {
    if(result) contexts.set(node,result);else contexts.delete(node);
  }
  function walkthrough(owner,element) {
    const target=element || owner, dialog=target?.closest('dialog');
    const node=dialog?.id==='amend-dialog'?dialog:dialog?.id==='page-dialog'?dialog.querySelector('.located[data-source-ref^="invoice-number/"]'):
      target?.closest('.invoice-number-review');
    const result=node && contexts.get(node);
    if(!result || !current(result)) return null;
    return {screen:'case',case_id:result.case_id,rev:result.rev,...linkData(result),
      target:'票号原行 · 第 '+result.source.page+' 页第 '+result.source.line+' 行'};
  }
  function openOriginal(result) {
    const bound=binding(result);if(!bound) return false;
    const s=result.source,ref='invoice-number/'+s.doc+'/p'+s.page+'/l'+s.line,label='原票号码';
    const printedSource={doc:bound.doc,page:s.page,rawLine:s.line,ref,quote:s.quote,rects:s.rects,label,invoiceReview:result,
      option:label+' · 第 '+s.line+' 行',quality:'invoice_number_line'};
    OriginalReader.open(bound.doc,s.page,{rawRef:ref,lineHint:s.line,printedSource});
    return true;
  }
  function fetchReading(id,rev,params) {
    return api(Team.cases()+'/'+id+'/reports/'+rev+'/invoice-number-review?'+new URLSearchParams(params));
  }
  function hasRoute(params) {return linkKeys.some(key=>params.has(key));}
  async function follow(bundle,params) {
    const hash=location.hash;
    if(state.openedCitation===hash) return;
    state.openedCitation=hash;
    try {
      const keys=['rev',...linkKeys],tab=params.get('invoice_tab');
      if(!bundle || params.get('rev')!==String(bundle.rev) || params.size!==keys.length || !keys.every(k=>params.getAll(k).length===1) ||
         !tabNames.includes(tab)) throw new Error('无法定位这版费用检查的票号原行。');
      const result=await fetchReading(bundle.report.case_id,bundle.rev,{basis:params.get('invoice_basis'),expense:params.get('invoice_fee'),finding:params.get('invoice_finding')});
      if(location.hash!==hash || state.bundle!==bundle) return;
      const f=bundle.report.findings.find(f=>f.id===result.finding);
      if(result.kind!=='located' || !binding(result) || !PaymentChat.openInspection(f,result.expense,tab)) throw new Error(result.reason || '该版未能定位票号原行。');
      openOriginal(result);
    } catch(error) {
      if(location.hash===hash && state.bundle===bundle) {
        const message=$('#payment-sheet .payment-row-message');
        if(message) {message.textContent=error.message;message.hidden=false;}
      }
    }
  }
  function disclosure(ctx,f,owner) {
    if(!owner || !['F08','F12'].includes(f.rule)) return [];
    const corrected=f.evidence.map(ref=>ctx.index.facts.get(ref)).filter(f=>f?.field==='invoice_id' && f.amendment);
    if(corrected.length) return [PaymentFieldHistory.button(ctx.bundle,corrected,'查看票号更正记录',owner.fee.key)];
    if(f.status!=='missing' ||
       !owner.fee.checks.some(id=>ctx.findings.get(id)?.rule==='F08' && ctx.findings.get(id).status==='missing')) return [];
    const fee=owner.fee.key, identity=actor(), params={basis:ctx.bundle.sha256,expense:fee,finding:f.id};
    const details=el('details','','invoice-number-review'),head=el('summary'),content=box('invoice-number-body');
    head.append(glyph('search'),el('span','核对发票号码'),glyph('chevron-down'));
    details.append(head,content);
    let loaded=false,busy=false;
    async function load() {
      if(loaded || busy || !details.open) return;
      busy=true;content.setAttribute('aria-busy','true');
      const waiting=el('p','正在核对原件…','small');waiting.setAttribute('role','status');content.replaceChildren(waiting);
      try {
        const result=await fetchReading(ctx.id,ctx.bundle.rev,params);
        if(!details.isConnected || identity!==actor() || !current(result) || result.expense!==fee || result.finding!==f.id || result.basis!==params.basis) return;
        if(result.kind==='manual') {
          content.replaceChildren(el('p',result.reason),Team.paperLink('查看提交附件',ctx.id,'text-button',new URLSearchParams({rev:ctx.bundle.rev,walktab:'evidence'})));
        } else {
          const bound=binding(result);if(!bound) throw new Error('请刷新当前底稿后重新核对原票。');
          const s=result.source;register(details,result);
          const original=Team.paperLink('查看原票第 '+s.line+' 行',ctx.id,'text-button',
            new URLSearchParams({rev:result.rev,...linkData(result)}),()=>openOriginal(result));
          original.setAttribute('aria-haspopup','dialog');
          const actions=box('invoice-number-actions',original);
          if(canReviewCurrentPaper()) {
            const edit=action('核图更正',()=>{
              if(binding(result) && canReviewCurrentPaper()) openAmend(s.doc,s.page,bound.fact,{invoiceReview:result});
            },'plain');edit.setAttribute('aria-haspopup','dialog');actions.append(edit);
          }
          content.replaceChildren(compare(result),el('small',s.name+' · 第 '+s.page+' 页','small'),actions);
        }
        loaded=true;
      } catch(error) {
        if(details.isConnected) content.replaceChildren(el('p',error.message),action('重新核对',load,'text-button'));
      } finally {busy=false;content.removeAttribute('aria-busy');}
    }
    details.addEventListener('toggle',load);
    return [details];
  }
  function intent(result) {
    return {caseId:result.case_id,rev:result.rev,basis:result.basis,fee:result.expense,rule:result.finding.split('-')[0],
      target:result.candidate.id,actor:actor(),tab:activeTab()};
  }
  function remember(pending) {
    const params=new URLSearchParams({rev:pending.rev,payrow:pending.fee.split('/')[2],quality_fee:pending.fee,quality_tab:pending.tab});
    const hash=Team.hash('case/'+pending.caseId+'?'+params);
    state.pinned=0;
    history.replaceState({...history.state,invoiceCorrection:{...pending,hash}},'',hash);
  }
  function pendingFor(detail) {
    const p=history.state?.invoiceCorrection;
    return p && p.actor===actor() && p.caseId===detail.id && p.hash===location.hash?p:null;
  }
  function resume(detail,bundle) {
    const p=pendingFor(detail);
    if(!p || !bundle || bundle.rev===p.rev) return;
    const next={...history.state};delete next.invoiceCorrection;
    history.replaceState(next,'',location.href);
    const fact=bundle.report.graph.facts.find(f=>f.id===p.target);
    const receipt=fact?.amendment?.source_check;
    const owner=PaymentInspection.expense(bundle,p.fee);
    const checks=owner && bundle.report.findings.filter(f=>f.rule===p.rule && owner.fee.checks.includes(f.id) && f.evidence.includes(p.fee));
    if(bundle.rev===p.rev+1 && fact?.field==='invoice_id' && receipt?.operation==='correct' && receipt.case_id===p.caseId &&
       receipt.rev===p.rev && receipt.report_hash===p.basis && checks?.length===1) {
      PaymentChat.openInspection(checks[0],p.fee,p.tab);
    } else chooseRevision(bundle.rev);
  }
  return {disclosure,binding,editorValues,originalStrip,intent,remember,pendingFor,resume,hasRoute,follow,register,walkthrough};
})();
