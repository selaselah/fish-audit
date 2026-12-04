// Show the printed invoice item and the clauses attributed to this expense in the issued workpaper.
const PaymentDeliveryScope=(()=>{
  const states={included:'已列入',excluded:'明确排除',conflict:'条款冲突',unclear:'范围待核',unlisted:'未列明',unresolved:'待补证'};
  const keys=['rev','payrow','expense','expense_rule','walktab','walkdoc','walkpage','walkline','walkraw'];
  function comparison(ctx,finding) {
    const owner=PaymentInspection.findingExpense(ctx.bundle,finding),meta=finding.delivery_scope;
    if(!owner || meta?.expense!==owner.fee.key) return [];
    const sources=ctx.bundle.delivery_sources?.[finding.id] || [];
    const pane=el('section','','delivery-scope-card');
    pane.setAttribute('aria-label','费用与合同交付范围');
    pane.dataset.scopeFinding=finding.id;
    const status=el('span',states[meta.state] || '待核对','delivery-scope-state');
    status.dataset.status=finding.status;
    pane.append(box('delivery-scope-head',el('strong',owner.fee.description),status));
    function evidence(s) {
      const params=new URLSearchParams({rev:ctx.bundle.rev,payrow:owner.group.row,expense:owner.fee.key,expense_rule:finding.id,
        walktab:'report',walkdoc:s.doc,walkpage:s.page,walkline:s.line,walkraw:s.ref});
      const link=Team.paperLink('第 '+s.page+' 页 · '+s.line+' 行',ctx.id,'text-button',params);
      link.dataset.scopeSource=s.ref;link.setAttribute('aria-haspopup','dialog');
      link.setAttribute('aria-label',s.name+' · '+s.label+' · 第 '+s.page+' 页第 '+s.line+' 行');
      return box('delivery-scope-source',box('delivery-scope-location',el('span',s.label),link),
        el('blockquote',s.quote),el('small',s.name));
    }
    for(const s of sources.filter(s=>s.section==='invoice')) pane.append(evidence(s));
    const clauses=sources.filter(s=>s.section==='clause');
    for(const s of clauses.slice(0,2)) pane.append(evidence(s));
    function extra(label,items) {
      if(!items.length) return;
      const details=el('details');details.append(el('summary',label+' · '+items.length+' 行'),...items.map(evidence));
      pane.append(details);
    }
    extra('更多条款',clauses.slice(2));
    extra('核对附件归属',sources.filter(s=>s.section==='binding'));
    if(!meta.invoice) {
      const project=owner.fee.checks.map(id=>ctx.findings.get(id)).find(f=>f?.rule==='F08');
      if(project) pane.append(action('核对本费用的票号与项目',()=>PaymentChat.openInspection(project,owner.fee.key,'rules'),'text-button'));
    }
    if(finding.status!=='ok' && canReviewCurrentPaper()) {
      pane.append(action('拟补件意见',()=>{
        if(state.bundle===ctx.bundle && canReviewCurrentPaper()) {
          const request={excluded:'请补充双方将此项列入交付范围的约定。',conflict:'请说明采用哪个版本，并提供双方确认的交付范围。',
            unlisted:'请补充明确列入此项费用的合同条款或范围附件。',unclear:'请说明交付条件，并提供支持本项付款的约定。'};
          const positions=clauses.slice(0,2).map(s=>'《'+s.name+'》第 '+s.page+' 页第 '+s.line+' 行'+
            (s.quote.length<=120?'「'+s.quote+'」':''));
          const note=[owner.group.name+'「'+owner.fee.description+'」。',...positions,request[meta.state] || finding.detail];
          draftSupplement(note.join(' '));
        }
      },'text-button'));
    }
    return [pane];
  }
  function locate(bundle,params) {
    if(!bundle || params.size!==keys.length || keys.some(k=>params.getAll(k).length!==1) ||
       params.get('rev')!==String(bundle.rev) || params.get('walktab')!=='report') return null;
    const finding=bundle.report.findings.find(f=>f.id===params.get('expense_rule') && f.rule==='F13');
    const owner=finding && PaymentInspection.findingExpense(bundle,finding);
    if(!owner || owner.fee.key!==params.get('expense') || owner.group.row!==params.get('payrow')) return null;
    const s=bundle.delivery_sources?.[finding.id]?.find(s=>s.ref===params.get('walkraw') && s.expense===owner.fee.key &&
      s.payrow===owner.group.row && s.doc===params.get('walkdoc') && String(s.page)===params.get('walkpage') && String(s.line)===params.get('walkline'));
    if(!s || !s.rects?.length || s.ref!=='delivery-scope/'+s.doc+'/p'+s.page+'/l'+s.line) return null;
    const graph=bundle.report.graph,doc=graph.documents.find(d=>d.id===s.doc && d.sha256===s.source_sha256);
    const ref=s.doc+'/p'+s.page,node=graph.nodes.find(n=>n.id===ref && n.type==='page' && n.layer==='text');
    if(!doc || !node || node.sha256!==s.page_sha256 || node.text_sha256!==s.text_sha256 || !finding.evidence.includes(ref)) return null;
    return {finding,source:{...s,doc,rawLine:s.line,quality:'delivery_scope_line',expense_rule:finding.id,option:s.label+' · 第 '+s.line+' 行'}};
  }
  function follow(bundle,params) {
    if(state.openedCitation===location.hash) return;
    const match=locate(bundle,params);
    if(match && PaymentChat.openInspection(match.finding,match.source.expense,'rules')) {
      const s=match.source;
      state.openedCitation=location.hash;
      OriginalReader.open(s.doc,s.page,{lineHint:s.rawLine,rawRef:s.ref,printedSource:s});
    } else {
      if($('#page-dialog').open) $('#page-dialog').close();
      PaymentChat.closeInspectionDrawer();
      const message=$('#payment-sheet .payment-row-message');
      if(message) {message.textContent='这版费用检查未引用所选的原件位置。';message.hidden=false;}
    }
  }
  return {comparison,locate,follow};
})();
