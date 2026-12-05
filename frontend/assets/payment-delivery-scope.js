// Show the printed invoice item and the clauses attributed to this expense in the issued workpaper.
const PaymentDeliveryScope=(()=>{
  const states={included:'已列入',excluded:'明确排除',conflict:'条款冲突',unclear:'范围待核',unlisted:'未列明',unresolved:'待补证'};
  const keys=['rev','payrow','expense','expense_rule','walktab','walkdoc','walkpage','walkline','walkraw'];
  function cellLocation(source) {
    const sheet=source.worksheet;
    return sheet?[sheet.name,[sheet.payee,sheet.amount,sheet.project].filter(Boolean).join(' / ')].join(' · '):'';
  }
  function openOriginal(bundle,source,target,before,previous,link) {
    history.replaceState(history.state,'',target);
    state.openedCitation=target;
    OriginalReader.open(source.doc,source.page,{lineHint:source.rawLine,rawRef:source.ref,printedSource:source});
    $('#page-dialog').addEventListener('close',()=>{
      if(location.hash!==target || state.detail?.id!==bundle.report.case_id || state.bundle?.rev!==bundle.rev ||
         state.bundle.sha256!==bundle.sha256) return;
      history.replaceState(history.state,'',before);state.openedCitation=previous;
      if(link?.isConnected) link.focus({preventScroll:true});
    },{once:true});
  }
  function sourceLink(ctx,owner,finding,s,fromReceipt=false) {
    const params=new URLSearchParams({rev:ctx.bundle.rev,payrow:owner.group.row,expense:owner.fee.key,expense_rule:finding.id,
      walktab:'report',walkdoc:s.doc,walkpage:s.page,walkline:s.line,walkraw:s.ref});
    const link=Team.paperLink(cellLocation(s) || '第 '+s.page+' 页 · '+s.line+' 行',ctx.id,'text-button',params,fromReceipt?target=>{
      const route=Team.route(),match=locate(state.bundle,params),activeRow=PaymentRows.scope()?.key;
      if(!match || state.detail?.id!==ctx.id || state.bundle.sha256!==ctx.bundle.sha256 ||
        route.page!=='case/'+ctx.id || route.id!==(Team.current?.id || null) || activeRow && activeRow!==owner.group.row) return false;
      openOriginal(ctx.bundle,match.source,target,location.href,state.openedCitation,link);
      return true;
    }:undefined);
    link.dataset.scopeSource=s.ref;link.setAttribute('aria-haspopup','dialog');
    link.setAttribute('aria-label',s.name+' · '+s.label+' · '+(cellLocation(s) || '第 '+s.page+' 页第 '+s.line+' 行'));
    return link;
  }
  function sourceFile(ctx,s) {
    const source=ctx.bundle.report.graph.documents.find(d=>d.id===s.doc)?.mail_source;
    return source?box('payment-mail-proof',el('small',s.name),PaymentMail.button(ctx.id,ctx.bundle.rev,source)):el('small',s.name);
  }
  function evidence(ctx,owner,finding,s,fromReceipt=false) {
    return box('delivery-scope-source',box('delivery-scope-location',el('span',s.label),sourceLink(ctx,owner,finding,s,fromReceipt)),
      el('blockquote',s.quote),sourceFile(ctx,s));
  }
  function receiptTable(ctx,owner,finding,s) {
    const record=el('dl','','receipt-table-values');
    record.append(el('dt','表内结论'),el('dd',s.table.result));
    if(s.table.seller) record.append(el('dt','表内供应方'),el('dd',s.table.seller));
    if(s.table.contract_id) record.append(el('dt','行内合同号'),el('dd',s.table.contract_id));
    if(s.table.quantity) record.append(el('dt','表内数量'),el('dd',s.table.quantity));
    if(s.table.note!==undefined) record.append(el('dt','本行备注'),el('dd',s.table.note));
    const source=box('delivery-scope-source',record,box('delivery-scope-location',sourceFile(ctx,s),sourceLink(ctx,owner,finding,s)));
    source.dataset.receiptRow=s.ref;
    return source;
  }
  function receiptIdentity(ctx,owner,finding,s,question) {
    const contract=question.field==='contract_id',key=contract?'合同号':'供应方';
    const values=el('dl','','receipt-table-values');
    values.append(el('dt',contract?'表内供应方':'表内合同号'),el('dd',contract?s.table.seller:s.table.contract_id),
      el('dt','表内'+key),el('dd',question.printed),el('dt',contract?'申请合同号':'申报收款人'),el('dd',question.declared));
    const pane=box('delivery-scope-source',el('strong',key+'待核'),values,box('delivery-scope-location',sourceFile(ctx,s),sourceLink(ctx,owner,finding,s)));
    pane.dataset.receiptIdentity=s.ref;
    return pane;
  }
  function contractForReceipt(ctx,owner,meta) {
    if(!meta.contract) return null;
    const check=owner.fee.checks.map(id=>ctx.findings.get(id)).find(f=>f?.rule==='F13' &&
      f.delivery_scope?.expense===owner.fee.key && f.delivery_scope.contract===meta.contract);
    if(!check) return null;
    const clauses=(ctx.bundle.delivery_sources?.[check.id] || []).filter(s=>s.section==='clause' &&
      s.expense===owner.fee.key && s.payrow===owner.group.row);
    if(!clauses.length) return null;
    const fold=lazyFold('合同交付范围 · '+(states[check.delivery_scope.state] || '待核对'),
      ()=>clauses.map(s=>evidence(ctx,owner,check,s,true)));
    fold.dataset.receiptContract=check.id;
    return fold;
  }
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
    const original=s=>evidence(ctx,owner,finding,s);
    for(const s of sources.filter(s=>s.section==='invoice')) pane.append(original(s));
    const clauses=sources.filter(s=>s.section==='clause');
    for(const s of clauses.slice(0,2)) pane.append(original(s));
    function extra(label,items) {
      if(!items.length) return;
      const details=el('details');details.append(el('summary',label+' · '+items.length+' 行'),...items.map(original));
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
          draftSupplement(note.join(' '),finding,null,ctx.answerBundle);
        }
      },'text-button'));
    }
    return [pane];
  }
  function receipt(ctx,finding) {
    const owner=PaymentInspection.findingExpense(ctx.bundle,finding),meta=finding.fee_acceptance;
    if(!owner || meta?.expense!==owner.fee.key) return [];
    const sources=ctx.bundle.acceptance_sources?.[finding.id] || [];
    const states={accepted:'终验已核实',failed:'记载不合格',partial:'验收有限定',pending:'待补验收记录',table_unclear:'表格待核图',opinion:'整单意见待核',confirmation:'签认待复核',delivery:'已记载交付',
      conflict:'记录待对照',absent:'待补验收单',ambiguous:'同名费用待区分',identity:'合同归属待核',unclear:'验收待核'};
    const pane=el('section','','delivery-scope-card');pane.dataset.receiptFinding=finding.id;
    pane.setAttribute('aria-label','本项费用的验收原件');
    const status=el('span',states[meta.state] || '待核对','delivery-scope-state');status.dataset.status=finding.status;
    pane.append(box('delivery-scope-head',el('strong',owner.fee.description),status));
    const main=sources.filter(s=>!['binding','number'].includes(s.section));
    const rows=main.filter(s=>s.table);
    const shown=rows.length?main.filter(s=>['identity_row','subject','result','note','stage','table_opinion'].includes(s.section)):main.slice(0,7);
    for(const s of shown) {
      if(s.identity_question) pane.append(receiptIdentity(ctx,owner,finding,s,s.identity_question));
      else pane.append(s.table?receiptTable(ctx,owner,finding,s):evidence(ctx,owner,finding,s));
    }
    const contract=contractForReceipt(ctx,owner,meta);
    if(contract) pane.append(contract);
    if(rows.length) {
      const header=main.filter(s=>['table_header','table_issue'].includes(s.section));
      pane.append(lazyFold('表头与行原文',()=>[...header,...rows].map(s=>evidence(ctx,owner,finding,s))));
    }
    const more=main.filter(s=>!shown.includes(s) && !['table_header','table_issue'].includes(s.section));
    if(more.length) pane.append(lazyFold(rows.length?'验收日期与签认':'更多验收原行 · '+more.length,()=>more.map(s=>evidence(ctx,owner,finding,s))));
    const ids=sources.filter(s=>['binding','number'].includes(s.section));
    if(ids.length) pane.append(lazyFold('核对验收单号和双方 · '+meta.receipts.length+' 份',()=>ids.map(s=>evidence(ctx,owner,finding,s))));
    if(meta.contract && ctx.bundle.report.graph.payment_fee_acceptance?.pages.length) {
      const reader=action('核对验收表或扫描件',()=>PaymentReceiptMarks.open(ctx.bundle,finding),'text-button');
      reader.dataset.receiptReader='';pane.append(reader);
    }
    if(finding.status!=='ok' && canReviewCurrentPaper()) {
      const requestMaterial=action('请员工补充本项验收材料',()=>{
        if(state.bundle!==ctx.bundle || !canReviewCurrentPaper()) return;
        const quoted=main.filter(s=>['identity_row','subject','result','note','stage'].includes(s.section)).slice(0,3);
        const locations=quoted.map(s=>'《'+s.name+'》第 '+s.page+' 页第 '+s.line+' 行'+(s.quote.length<=100?'「'+s.quote+'」':''));
        const request={failed:'请补交本项目整改和复验结果。',partial:'请补交剩余项目的交付、整改及最终验收记录。',
          pending:'请补交本项目的验收或复验记录，并说明本行整改事项的处理结果。',opinion:'请说明整体验收意见对本项交付的影响，并提供确认记录。',
          table_unclear:'请提供能同时看清表头和本项目各栏的验收原件。',confirmation:'请补交注明实际验收日期和签认人的正式验收单。',delivery:'请补充本项服务的验收标准、验收结论和签认原件。',conflict:'请说明适用的验收版本，并补交对应原件。'};
        draftSupplement([owner.group.name+'「'+owner.fee.description+'」。',...locations,meta.identity_questions?.length?finding.detail:request[meta.state] ||
          '请补交注明本项费用、合同号、验收结论、日期和签认人的验收单。'].join(' '),finding,null,ctx.answerBundle);
      },'text-button');
      requestMaterial.dataset.returnExpense=meta.expense;pane.append(requestMaterial);
    }
    return [pane];
  }
  function roster(ctx,finding) {
    const owner=PaymentInspection.findingExpense(ctx.bundle,finding);
    if(!owner || finding.roster?.expense!==owner.fee.key) return [];
    const pane=el('section','','delivery-scope-card');
    pane.dataset.paymentRoster=finding.id;
    const rows=ctx.bundle.roster_sources?.[finding.id] || [];
    if(rows.length) {
      for(const s of rows) pane.append(evidence(ctx,owner,finding,s));
    } else {
      const pages=finding.evidence.filter(ref=>/^d[0-9]+\/p[0-9]+$/u.test(ref));
      for(const ref of pages) {
        const [id,p]=ref.split('/p'),doc=ctx.index.documents.get(id);
        if(doc) pane.append(action(doc.name+' · 第 '+p+' 页',()=>PaymentReviewDesk.openDeclared(ctx.bundle,doc,{page:Number(p)}),'text-button'));
      }
    }
    if(finding.status!=='ok' && canReviewCurrentPaper()) {
      const button=action('按此分配退回补件',()=>draftSupplement(finding.detail+' 请核实申报或补交具名清单。',finding,null,ctx.answerBundle),'text-button');
      button.dataset.returnAllocation=owner.fee.key;pane.append(button);
    }
    return [pane];
  }
  function locate(bundle,params) {
    if(!bundle || params.size!==keys.length || keys.some(k=>params.getAll(k).length!==1) ||
       params.get('rev')!==String(bundle.rev) || params.get('walktab')!=='report') return null;
    const finding=bundle.report.findings.find(f=>f.id===params.get('expense_rule') && ['F13','F14','F17'].includes(f.rule));
    const owner=finding && PaymentInspection.findingExpense(bundle,finding);
    if(!owner || owner.fee.key!==params.get('expense') || owner.group.row!==params.get('payrow')) return null;
    const [prefix,quality,index]={
      F13:['delivery-scope','delivery_scope_line',bundle.delivery_sources],
      F14:['fee-acceptance','fee_acceptance_line',bundle.acceptance_sources],
      F17:['payment-roster','roster_line',bundle.roster_sources]
    }[finding.rule];
    const s=index?.[finding.id]?.find(s=>s.ref===params.get('walkraw') && s.expense===owner.fee.key &&
      s.payrow===owner.group.row && s.doc===params.get('walkdoc') && String(s.page)===params.get('walkpage') && String(s.line)===params.get('walkline'));
    if(!s || !s.rects?.length || s.ref!==prefix+'/'+s.doc+'/p'+s.page+'/l'+s.line) return null;
    const graph=bundle.report.graph,doc=graph.documents.find(d=>d.id===s.doc && d.sha256===s.source_sha256);
    const ref=s.doc+'/p'+s.page,node=graph.nodes.find(n=>n.id===ref && n.type==='page' && n.layer==='text');
    if(!doc || !node || node.sha256!==s.page_sha256 || node.text_sha256!==s.text_sha256 || !finding.evidence.includes(ref)) return null;
    return {finding,source:{...s,doc,rawLine:s.line,quality,expense_rule:finding.id,option:s.label+' · '+(cellLocation(s) || '第 '+s.line+' 行')}};
  }
  function follow(bundle,params) {
    if(state.openedCitation===location.hash) return;
    const target=location.hash,match=locate(bundle,params);
    if(match && PaymentChat.openInspection(match.finding,match.source.expense,'rules')) {
      openOriginal(bundle,match.source,target,location.href,location.hash);
    } else {
      if($('#page-dialog').open) $('#page-dialog').close();
      PaymentChat.closeInspectionDrawer();
      const message=$('#payment-sheet .payment-row-message');
      if(message) {message.textContent='这版费用检查未引用所选的原件位置。';message.hidden=false;}
    }
  }
  return {comparison,receipt,roster,locate,follow,cellLocation};
})();
