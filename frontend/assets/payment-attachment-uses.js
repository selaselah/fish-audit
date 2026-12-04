// Declared document uses follow the employee's application, independently of the issued findings.
const PaymentAttachmentUses=(()=>{
  const kinds={contract:'合同',invoice:'发票',acceptance:'验收资料',roster:'具名清单',voucher:'汇总凭证',
    authorization:'收款授权',combined:'组合资料',other:'其他凭证'};
  function material(request,doc) {
    return request?.attachment_uses?.find(u=>u.doc===doc.id && u.sha256===doc.sha256);
  }
  function targets(use,lines) {
    return use.targets.map(t=>{
      const line=lines[t.expense-1];
      return {line,part:t.allocation?line.allocations[t.allocation-1]:null};
    });
  }
  function applies(use,lines,scope) {
    if(!use) return false;
    if(!scope) return true;
    return targets(use,lines).some(({line,part})=>{
      if(scope.expenseLine && line.number!==scope.expenseLine) return false;
      const allocations=part?[part]:line.allocations;
      return allocations.some(a=>(!scope.member || a.key===scope.member) && (!scope.key || a.row===scope.key));
    });
  }
  function label({line,part}) {
    const parent='费用 '+line.number+' · '+line.description;
    return part?parent+' / '+part.name+' · ¥'+PaymentApplication.display(PaymentApplication.cents(part.amount)):parent;
  }
  function description(use,lines,review) {
    const locations=targets(use,lines).map(label);
    const section=el('details','','attachment-declaration');
    const summary=el('summary','申报用途 · '+kinds[use.kind]);
    summary.append(el('small',locations.length===1?locations[0]:locations.length?locations.length+' 处费用或分配':'整张付款单'));
    section.append(summary);
    if(locations.length>1) {
      const list=el('ul');for(const text of locations) list.append(el('li',text));section.append(list);
    }
    section.append(el('small','提单人指定 · 适用于整份附件。'+(review?'质检依据见「本页引用」。':'')));
    return section;
  }
  function positionLabel(position,findings,scope) {
    const f=findings.get(position.finding);
    const owner=position.owner;
    let origin='整单引用';
    if(owner.kind==='allocation') {
      origin=scope?.expenseLine?owner.payee:'费用 '+owner.number+' · '+owner.payee;
      if(scope?.member) origin='本笔分配';
    } else if(owner.kind==='shared') {
      origin='收款共用';
    }
    if(f.rule==='F17' && !position.line && f.status==='missing') origin='具名行待定位';
    return origin+' · '+f.rule+' '+statusName(f.status)+' · '+
      (PaymentDeliveryScope.cellLocation(position) || '第 '+position.page+' 页'+(position.line?' '+position.line+' 行':''));
  }
  function fileRow(bundle,doc,use,positions,findings,scope) {
    let picker;
    const button=action(doc.name,()=>PaymentReviewDesk.openDeclared(bundle,doc,positions[Number(picker?.value || 0)]),'text-button');
    button.dataset.declaredDoc=doc.id;
    const row=box('declared-review-file',el('small',kinds[use.kind]),button);
    if(positions.length>1) {
      picker=el('select');picker.setAttribute('aria-label',doc.name+'的质检引页');
      for(const [i,p] of positions.entries()) picker.add(new Option(positionLabel(p,findings,scope),String(i)));
      picker.onchange=()=>PaymentReviewDesk.openDeclared(bundle,doc,positions[Number(picker.value)]);
      row.append(picker);
    } else {
      const label=positions.length?positionLabel(positions[0],findings,scope):'仅申报用途 · 查看原件';
      row.append(el('small',label,'declared-position'));
    }
    return row;
  }
  function reviewFiles(bundle,selectedLine,member,rowScope,signal) {
    const request=bundle.report.graph.payment_request;
    if(!request.attachment_uses?.length) return null;
    const lines=PaymentBatchDesk.lines(request,bundle);
    const selected=member?lines.find(line=>line.allocations.some(a=>a.key===member)):selectedLine;
    if(member && !selected) return null;
    const scope=selected?{expenseLine:selected.number,member}:rowScope;
    const entries=bundle.report.graph.documents.map(doc=>({doc,use:material(request,doc)})).filter(({use})=>applies(use,lines,scope));
    if(!entries.length) return null;
    const details=el('details','','declared-review-files');
    const body=el('div'),findings=new Map(bundle.report.findings.map(f=>[f.id,f]));
    details.append(el('summary','提单人指定的附件 · '+entries.length+' 份'));
    details.append(body);
    const line=scope?.expenseLine || null,expense=scope?.member || null,row=line?null:scope?.key || null;
    const query=new URLSearchParams({basis:bundle.sha256});
    if(line) query.set('expense_line',line);
    if(expense) query.set('expense',expense);
    if(row) query.set('payrow',row);
    const url=Team.cases()+'/'+bundle.report.case_id+'/reports/'+bundle.rev+'/declared-citations?'+query;
    let busy=false,loaded=false;
    async function lookup() {
      if(!details.open || busy || loaded) return;
      busy=true;
      const info=el('small','正在核对附件引页…');info.setAttribute('role','status');body.replaceChildren(info);
      try {
        const data=await api(url,{signal});
        if(!details.isConnected || signal.aborted || state.bundle?.sha256!==bundle.sha256) return;
        if(data.rev!==bundle.rev || data.basis!==bundle.sha256 || data.source_rev!==(bundle.review_log?.rev ?? bundle.rev) ||
           data.source_basis!==(bundle.report.peer_review?.source_hash ?? bundle.sha256) || data.expense_line!==line ||
           data.expense!==expense || data.payrow!==row || data.files.length!==entries.length) throw Error('附件引用与当前所选范围不符。');
        const index=graphIndex(bundle.report.graph);
        const rows=entries.map(({doc,use})=>{
          const file=data.files.find(f=>f.doc===doc.id);
          if(file?.sha256!==doc.sha256 || file.positions.some(p=>!findings.has(p.finding) ||
              p.page_sha256!==index.nodes.get(doc.id+'/p'+p.page)?.sha256)) throw Error('附件引用与本版原页不一致。');
          return fileRow(bundle,doc,use,file.positions,findings,scope);
        });
        body.replaceChildren(...rows);loaded=true;
      } catch(error) {
        if(!details.isConnected || signal.aborted) return;
        info.textContent=error.message;body.append(action('重新核对',lookup,'text-button'));
      } finally {busy=false;}
    }
    details.addEventListener('toggle',lookup);
    return details;
  }
  return {kinds,material,applies,description,reviewFiles};
})();
