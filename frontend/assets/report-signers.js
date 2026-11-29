const ReportSignerReview = (() => {
  const duties={receipt:'报告收件',acceptance:'终验签认'};
  const edgeTypes={receipt:'compares_report_receiver',acceptance:'compares_report_acceptor'};
  const finalScopes=['全部交付终验','全部交付最终验收','全部标的最终验收','最终验收','终验'];
  const split=quote=>quote.normalize('NFKC').split(':').map(part=>part.trim());
  function bind(report,finding,ref) {
    const record=ref?.receipt_record, pairs=record?.signers;
    if (!pairs || !['H02','H05'].includes(finding.rule)) return [];
    if (!['same_file','by_number'].includes(record.state) ||
        !/^[a-f0-9]{64}$/u.test(report.policy.code_sha256?.['inspection_receipt_signers.py'] || '') ||
        Object.keys(pairs).some(key=>!Object.hasOwn(duties,key))) return null;
    const graph=report.graph,index=graphIndex(graph);
    const edge=(from,to,type,proof)=>graph.edges.some(e=>e.from===from && e.to===to && e.type===type &&
      e.evidence.length===proof.length && e.evidence.every((id,i)=>id===proof[i]));
    const cited=id=>finding.evidence.includes(id) && edge(id,'finding/'+finding.id,'supports_result',[id]);
    function original(id,doc) {
      const fact=index.facts.get(id), file=index.documents.get(doc), line=fact?.source_line, pid=doc+'/p1';
      if (fact?.doc!==doc || fact.page!==1 || !cited(id) || !['anchored','confirmed'].includes(fact.status) ||
          !line?.number || !line.rects?.length || fact.quote!==line.text || !file?.sha256 || fact.source_sha256!==file.sha256 ||
          !fact.page_sha256 || index.nodes.get(pid)?.sha256!==fact.page_sha256 || !edge(pid,id,'records',[id])) return null;
      return {fact:id,doc,page:1,line:line.number,quote:line.text,field:fact.field};
    }
    const contract=record.agreement.split('/')[0], form=ref.signed_contract.fact.split('/')[0], rows=[];
    for (const [role,label] of Object.entries(duties)) {
      const claim=pairs[role];
      if (!claim || finding.rule==='H02' && role!=='acceptance') continue;
      const clause=original(claim.clause_ref,contract);
      if (!clause || !claim.actual || !claim.expected || !finding.scope.includes(form) ||
          !graph.documents_by_kind.contract?.includes(contract) || !graph.documents_by_kind.acceptance?.includes(form)) return null;
      const refs=[ref.id,record.agreement,...record.parties,claim.clause_ref,claim.signed_ref];
      let actual;
      if (role==='receipt') {
        const item=record.fields.signer, [heading,expected]=split(clause.quote);
        const pid=record.doc+'/p1', id='inspection-report-line/'+pid+'/l'+item.line;
        const node=index.nodes.get(id);
        if (!['采购方','买方'].some(p=>['签收人','收件人'].some(d=>heading===p+ref.kind+d)) || expected!==claim.expected ||
            claim.signed_ref!==id || claim.actual!==item.value || node?.type!=='inspection_receipt_line' ||
            node.label!==item.quote || !cited(id) || !edge(pid,id,'contains_inspection_receipt_line',[pid])) return null;
        actual={ref:id,doc:record.doc,page:1,rawLine:item.line,quote:item.quote,rects:item.rects,label:'收件人',
          option:'收件人 · 第 '+item.line+' 行',quality:'inspection_report_source'};
      } else {
        actual=original(claim.signed_ref,form);
        const scope=original(claim.scope_ref,form);
        if (!actual || actual.field!=='acceptance_signer' || scope?.field!=='acceptance_scope' || !finalScopes.includes(split(scope.quote)[1]) ||
            clause.field!=='acceptance_signing_clause' || !AcceptanceRoster.matchesClause(clause.quote,'single',[claim.expected]) ||
            split(actual.quote)[1]?.match(/^(.+?)\s*\(\s*已签[字名]\s*\)$/u)?.[1].trim()!==claim.actual) return null;
        refs.push(claim.scope_ref);
      }
      const differs=claim.actual!==claim.expected;
      const mandate=role==='receipt' && claim.mandate && ReportReceiptMandate.bind(report,finding,ref,claim,original,cited,edge);
      const terminalLimit=role==='acceptance' && claim.mandate_limit && ReportReceiptMandate.finalLimit(report,finding,ref,claim,original,cited,edge);
      if (claim.mandate_limit && !terminalLimit || claim.mandate && !mandate || claim.state!==(differs?'different':'same') ||
          differs && !mandate?.inside && !['risk','issue'].includes(finding.status) ||
          !edge(claim.clause_ref,claim.signed_ref,edgeTypes[role],refs)) return null;
      rows.push({role,label,clause,actual,claim,differs,mandate,terminalLimit});
    }
    return rows;
  }
  function panel(rows,sourceButton) {
    if (!rows?.length) return null;
    const different=rows.filter(r=>r.differs);
    const table=el('table'), head=table.createTHead().insertRow();
    table.setAttribute('aria-label','合同指定与单据所列姓名');
    for (const text of ['事项','合同指定','单据记载']) {
      const th=el('th',text);th.scope='col';head.append(th);
    }
    const body=table.createTBody();
    for (const r of rows) {
      const tr=body.insertRow(), th=el('th',r.label);
      th.scope='row';tr.dataset.signerRole=r.role;
      if (r.differs) th.append(el('small','姓名不同'));
      tr.append(th);
      for (const [source,name] of [[r.clause,r.claim.expected],[r.actual,r.claim.actual]]) tr.insertCell().append(sourceButton(source,name));
    }
    const title=different.length?different.map(r=>r.label).join('、')+'栏姓名不同':
      rows.length===1?rows[0].label+'栏姓名与合同相符':'两项姓名均与合同相符';
    const details=fold(title,table);details.className='report-signer-comparison';details.open=Boolean(different.length);
    const grant=rows.find(r=>r.mandate)?.mandate;
    const final=rows.find(r=>r.terminalLimit)?.terminalLimit;
    if (grant) details.append(ReportReceiptMandate.panel(grant,sourceButton));
    else if (final) details.append(ReportReceiptMandate.terminalPanel(final,sourceButton));
    return details;
  }
  return {bind,panel};
})();
