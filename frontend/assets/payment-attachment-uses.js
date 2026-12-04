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
  function reviewFiles(bundle,scope) {
    const request=bundle.report.graph.payment_request;
    if(!request.attachment_uses?.length) return null;
    const lines=PaymentBatchDesk.lines(request,bundle);
    const entries=bundle.report.graph.documents.map(doc=>({doc,use:material(request,doc)})).filter(({use})=>applies(use,lines,scope));
    if(!entries.length) return null;
    const details=el('details','','declared-review-files');
    details.append(el('summary','提单人指定的附件 · '+entries.length+' 份'));
    for(const {doc,use} of entries) {
      const button=action(doc.name,()=>PaymentReviewDesk.openDeclared(bundle,doc),'text-button');
      button.dataset.declaredDoc=doc.id;details.append(box('declared-review-file',el('small',kinds[use.kind]),button));
    }
    return details;
  }
  return {kinds,material,applies,description,reviewFiles};
})();
