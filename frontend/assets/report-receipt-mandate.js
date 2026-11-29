const ReportReceiptMandate = (() => {
  const labels={
    contract_id:['合同编号','合同号'],grant_number:['委托书编号','授权委托书编号'],grant_principal:['委托单位','授权单位','委托人'],
    grant_agent:['受托人','受托人姓名','代理人姓名'],grant_task:['代理事项','委托事项','授权事项'],
    grant_scope:['授权权限','代理权限','授权范围'],grant_conditions:['附加限制','授权限制','授权条件','授权金额上限'],
    granted_on:['授权出具日期','委托书出具日期'],grant_from:['授权起始日','授权起始日期','授权开始日期'],
    grant_until:['授权截止日','授权截止日期','授权终止日期'],grant_state:['授权状态','委托状态'],grant_signature:['委托单位签章','委托人签章','授权单位签章']
  };
  const scopes={'仅限签收该报告':'receipt','仅限递送该报告':'dispatch'};
  function readSources(report,finding,doc,basis,fields,original,cited,edge) {
    const index=graphIndex(report.graph), page=doc+'/p1', file=index.documents.get(doc), paper=index.nodes.get(page);
    const grants=report.graph.documents_by_kind.power_of_attorney;
    if (!/^[a-f0-9]{64}$/u.test(report.policy.code_sha256?.['inspection_receipt_mandates.py'] || '') ||
        !finding.scope.includes(doc) || grants?.length!==1 || grants[0]!==doc ||
        file?.ext!=='.pdf' || file.pages!==1 || paper?.layer!=='text' || paper.clause_text_only!==true ||
        !cited(doc) || !cited(page) || !edge(doc,page,'contains',[page]) || !basis || Object.keys(basis).length!==fields.length) return null;
    const sources={}, values={};
    for (const key of fields) {
      const id=basis[key], item=original(id,doc), read=MandateCalendar.printed(index.facts.get(id));
      if (!item || item.field!==key || !read || !labels[key].includes(read.label)) return null;
      sources[key]=item; values[key]=item.quote.slice(item.quote.search(/[：:]/u)+1).trim();
    }
    return {sources,values};
  }
  function bind(report,finding,ref,claim,original,cited,edge) {
    const m=claim.mandate, record=ref.receipt_record, doc=m.doc, page=doc+'/p1';
    if (finding.rule!=='H05' || claim.state!=='different' || record.state!=='same_file') return null;
    const source=readSources(report,finding,doc,m.basis,Object.keys(labels),original,cited,edge);
    if (!source) return null;
    const {sources,values}=source;
    const received=WarrantyDates.printedDay(record.fields.received.value);
    const [issued,start,end]=['granted_on','grant_from','grant_until'].map(key=>WarrantyDates.printedDay(values[key]));
    const principal=values.grant_principal;
    if (!received || !issued || !start || !end || start>end || issued>end || values.contract_id!==ref.signed_contract.value ||
        principal!==record.fields.recipient.value || ![principal+'（已盖章）',principal+'(已盖章)'].includes(values.grant_signature) ||
        values.grant_task!=='办理'+ref.kind+ref.number+'交接' || values.grant_conditions!=='不含终验签认和付款审批' ||
        !['有效','已撤销','已撤回','已作废'].includes(values.grant_state) || m.recorded_state!==values.grant_state ||
        values.grant_agent!==m.agent || values.grant_number!==m.number ||
        !Object.hasOwn(scopes,values.grant_scope) || scopes[values.grant_scope]!==m.scope ||
        (m.agent===claim.actual)!==m.same_agent || m.received_on!==received ||
        m.issued_on!==issued || m.starts_on!==start || m.ends_on!==end) return null;
    let timing='inside';
    if (received<issued) timing='issued_later';
    else if (received<start) timing='before';
    else if (received>end) timing='expired';
    else if ([issued,start,end].includes(received)) timing='same_day';
    const days=(Date.parse(received)-Date.parse(end))/86400000;
    const receiptDate='inspection-report-line/'+record.doc+'/p1/l'+record.fields.received.line;
    const proof=[ref.id,record.agreement,...record.parties,claim.clause_ref,claim.signed_ref,receiptDate,doc,page,
      ...Object.keys(labels).map(key=>m.basis[key])];
    if (m.timing!==timing || m.days_from_end!==days || !cited(receiptDate) ||
        !edge(m.basis.grant_scope,claim.signed_ref,'compares_report_receipt_mandate',proof)) return null;
    return {m,sources,values,inside:m.same_agent && m.scope==='receipt' && timing==='inside' && m.recorded_state==='有效'};
  }
  function finalLimit(report,finding,ref,claim,original,cited,edge) {
    const record=ref.receipt_record, receipt=record.signers.receipt, m=receipt?.mandate, limit=claim.mandate_limit;
    if (record.state!=='same_file' || !m?.same_agent || m.doc!==limit.doc || m.number!==limit.number ||
        receipt.actual!==claim.actual || m.agent!==claim.actual || claim.state!=='different' || claim.expected===claim.actual ||
        limit.quote!=='不含终验签认和付款审批') return null;
    const fields=['contract_id','grant_number','grant_principal','grant_agent','grant_task','grant_conditions'];
    const source=readSources(report,finding,limit.doc,limit.basis,fields,original,cited,edge);
    if (!source || fields.some(k=>limit.basis[k]!==m.basis?.[k])) return null;
    const v=source.values, proof=[ref.id,record.agreement,...record.parties,claim.clause_ref,claim.signed_ref,claim.scope_ref,
      limit.doc,limit.doc+'/p1',...fields.map(k=>limit.basis[k])];
    if (v.contract_id!==ref.signed_contract.value || v.grant_number!==limit.number || v.grant_agent!==claim.actual ||
        v.grant_principal!==record.fields.recipient.value || v.grant_task!=='办理'+ref.kind+ref.number+'交接' ||
        v.grant_conditions!==limit.quote || !edge(limit.basis.grant_conditions,claim.signed_ref,'limits_report_receiver_acceptance',proof)) return null;
    return {limit,...source};
  }
  function panel({m,sources,values,inside},sourceButton) {
    const block=el('section','','report-mandate-card report-receipt-mandate'), heading=el('header');
    const flags=[];
    if (!m.same_agent) flags.push('受托人姓名不同');
    if (m.recorded_state!=='有效') flags.push('载明'+m.recorded_state+' · 生效时点待核');
    if (m.scope==='dispatch') flags.push('仅限递送');
    const timing={issued_later:'签收早于出具',before:'签收早于起始日',expired:'签收晚于截止 '+m.days_from_end+' 天',same_day:'日内顺序待核'};
    if (timing[m.timing]) flags.push(timing[m.timing]);
    const status=el('span',flags.join(' · ') || '签收日在期限内');
    if (!inside) status.className='mandate-difference';
    heading.append(el('strong','代收委托书'),status); block.append(heading);
    function button(key,label,value=values[key]) {
      const b=sourceButton(sources[key],label+' · '+value);
      b.dataset.mandateField=key;
      return b;
    }
    const controls=el('div','','receipt-mandate-fields');
    controls.append(button('grant_agent','受托人'),button('grant_scope','权限'),
      button('grant_from','起始',m.starts_on),button('grant_until','截止',m.ends_on));
    block.append(controls,button('grant_conditions','限制'));
    const rest=el('div','','receipt-mandate-fields');
    for (const key of ['granted_on','grant_principal','grant_task','grant_number','contract_id','grant_state','grant_signature'])
      rest.append(button(key,labels[key][0]));
    block.append(fold('委托书原行 · '+m.number,rest));
    return block;
  }
  function terminalPanel({limit,sources,values},sourceButton) {
    const block=el('section','','report-mandate-card report-final-mandate-limit'), heading=el('header');
    heading.append(el('strong','终验签认的委托限制'),el('span',limit.number));block.append(heading);
    for (const [field,label] of [['grant_conditions','附加限制'],['grant_agent','受托人']]) {
      const b=sourceButton(sources[field],label+' · '+values[field]);b.dataset.finalMandateField=field;block.append(b);
    }
    return block;
  }
  return {bind,panel,finalLimit,terminalPanel};
})();
