const PaymentEditionReview = (() => {
  const fields={original_ref:'payment_stage',previous_ref:'previous_payment_stage',revised_ref:'revised_payment_stage',
    scope_ref:'change_scope',timing_ref:'change_timing',effect_ref:'change_effect_clause',
    buyer_date_ref:'buyer_sealed_on',seller_date_ref:'seller_sealed_on',paid_ref:'paid_on'};
  const labels={original_ref:'原合同条款',previous_ref:'协议所引原条款',revised_ref:'变更后条款',scope_ref:'变更范围',
    timing_ref:'适用时点',effect_ref:'生效条件',buyer_date_ref:'甲方盖章栏',seller_date_ref:'乙方盖章栏',paid_ref:'本笔付款',received_ref:'买方收票',
    buyer_signature_ref:'甲方签章原文',seller_signature_ref:'乙方签章原文'};
  const parties={buyer:'甲方',seller:'乙方'};
  const editions={original:'原合同',amended:'补充协议',same_day:'同日待核',pending:'生效待核'};
  const originalField={original:'original_ref',amended:'revised_ref',same_day:'timing_ref',pending:'effect_ref'};
  const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
  function bind(report,item) {
    const c=item?.payment_change, g=report?.graph, ledger=g?.quality_addenda?.payments, stage=item?.stage;
    if (!stage || !['H04','H05'].includes(item.rule) || !c?.scope_clear || !Object.hasOwn(editions,c.applies) ||
        g?.quality_addenda?.format!=='contract-addendum-v4' || report.policy?.quality_addenda!==g.quality_addenda.format ||
        !/^[a-f0-9]{64}$/u.test(report.policy.code_sha256?.['payment_amendments.py'] || '') ||
        !Array.isArray(ledger?.lines) || !Array.isArray(c.evidence) || !Array.isArray(c.units) ||
        !g.documents_by_kind?.contract_addendum?.includes(c.unit) || !item.scope?.includes(c.unit) ||
        stage.clause_ref!==c.original_ref) return null;
    const procedures=report.calls?.expert?.input?.procedures?.filter(p=>p.rule===item.rule && p.status===item.status &&
      p.observation===item.detail && same(p.stage,stage) && same(p.evidence,item.evidence) && same(p.payment_change,c) &&
      same(p.invoice_receipt,item.invoice_receipt));
    if (procedures?.length!==1) return null;
    const originals=new Map(PerformanceIndex.originals(item,g).map(s=>[s.fact.id,s])), sources={}, body={};
    const isPayment=item.rule==='H05', read=ref=>{
      const s=originals.get(ref),p=MandateCalendar.printed(s?.fact);
      if (!s?.line || !p || s.fact.quote!==s.fact.source_line.text) return null;
      const calls=report.calls?.pages?.filter(v=>v.doc===s.fact.doc && v.page===s.fact.page);
      return calls?.length===1 && calls[0].response_id && calls[0].check?.response_id &&
        calls[0].page_sha256===s.fact.page_sha256 && issuedPageDocument(g,calls[0])===s.doc?{s,p}:null;
    };
    for (const [key,field] of Object.entries(fields)) {
      const id=c[key];
      if (!id && ['buyer_date_ref','seller_date_ref','paid_ref'].includes(key)) continue;
      const found=read(id);
      if (!found || found.s.fact.field!==field || !c.evidence.includes(id)) return null;
      const {s,p}=found, unit=s.fact.unit || s.fact.doc;
      if (!item.scope.includes(unit) || !c.units.includes(unit)) return null;
      if (key==='paid_ref') {
        if (!isPayment || !g.documents_by_kind.bank_receipt?.includes(unit) ||
            !['付款日期','转账日期','交易日期','支付日期'].includes(p.label)) return null;
      } else {
        if (key==='original_ref' ? !g.documents_by_kind.contract?.includes(unit) || p.label!==stage.name : unit!==c.unit) return null;
        const rows=ledger.lines.filter(r=>r.unit===unit && r.field===field && r.facts?.includes(id));
        const row=rows[0];
        if (rows.length!==1 || row.doc!==s.fact.doc || row.page!==s.fact.page || row.line!==s.line || row.quote!==s.fact.quote ||
            !g.edges.some(e=>e.type==='payment_amendment_basis' && e.from===unit && e.to===row.doc+'/p'+row.page &&
              e.line===row.line && same(e.evidence,[e.to,...row.facts]))) return null;
      }
      sources[key]=s; body[key]=p.value;
    }
    if (body.previous_ref!==stage.name+':'+body.original_ref || !body.revised_ref.startsWith(stage.name+':') ||
        !body.timing_ref.includes(stage.name) || !body.scope_ref.includes(stage.name)) return null;
    const dates={};
    for (const [key,prop] of [['buyer_date_ref','buyer_on'],['seller_date_ref','seller_on'],['paid_ref','paid_on']]) {
      const day=WarrantyDates.printedDay(body[key]);
      if (day!==(c[prop] || null)) return null;
      if (day) dates[key]=day;
    }
    const both=dates.buyer_date_ref && dates.seller_date_ref, last=both && [c.buyer_on,c.seller_on].sort()[1];
    if (c.effective_on && (!last || last!==c.effective_on)) return null;
    const order=c.recorded_order;
    const dated=isPayment && last && c.paid_on && report.policy.version>='2026.11.29.12';
    if (Boolean(order)!==Boolean(dated) || order && (order.latest_on!==last ||
        order.days!==(Date.parse(c.paid_on)-Date.parse(last))/86400000 ||
        !same(order.evidence,[c.buyer_date_ref,c.seller_date_ref,c.paid_ref]))) return null;
    const applies=!c.effective_on?'pending':!isPayment?'amended':!c.paid_on?'pending':
      c.paid_on<c.effective_on?'original':c.paid_on>c.effective_on?'amended':'same_day';
    if (applies!==c.applies) return null;
    const notices=c.seal_notices || [], linked=g.edges.filter(e=>e.type==='compares_amendment_seal_date' && e.evidence.includes(c.effect_ref));
    if (!Array.isArray(notices) || notices.length!==new Set(notices.map(n=>n.side)).size ||
        notices.length && (report.policy.version<'2026.11.29.13' || applies!=='pending') ||
        linked.length!==notices.filter(n=>n.date_ref).length) return null;
    for (const n of notices) {
      if (!Object.hasOwn(parties,n.side)) return null;
      const field=n.side+'_signature', key=field+'_ref', found=read(n.signature_ref);
      const rows=ledger.lines.filter(r=>r.unit===c.unit && r.field===field);
      if (!found || found.s.fact.field!==field || (found.s.fact.unit || found.s.fact.doc)!==c.unit || !c.evidence.includes(n.signature_ref) ||
          rows.length!==1 || !same(rows[0].facts,[n.signature_ref]) || rows[0].line!==found.s.line || rows[0].doc!==found.s.fact.doc ||
          rows[0].page!==found.s.fact.page || rows[0].quote!==found.s.fact.quote || n.notation!==found.p.value ||
          !['待盖章','未盖章','尚未盖章'].includes(n.notation) || n.stated_on!==(dates[n.side+'_date_ref'] || null) ||
          n.date_ref!==(n.stated_on?c[n.side+'_date_ref']:null)) return null;
      if (n.date_ref && !linked.some(e=>e.from===n.signature_ref && e.to===n.date_ref && same(e.evidence,[c.effect_ref,n.signature_ref,n.date_ref]))) return null;
      sources[key]=found.s;body[key]=n.notation;
    }
    const ack=item.invoice_receipt?.receipt;
    if (isPayment && applies==='amended' && ack?.status==='ok' && ack.received_on) {
      const found=read(ack.date_ref);
      if (found && found.s.fact.field==='invoice_received_on' && ['收票日期','发票签收日期'].includes(found.p.label) &&
          WarrantyDates.printedDay(found.p.value)===ack.received_on) {
        sources.received_ref=found.s; body.received_ref=found.p.value; dates.received_ref=ack.received_on;
      }
    }
    return {item,c,sources,body,dates,isPayment,main:originalField[applies]};
  }
  function mark(row,report,proof,rev) {
    Object.assign(row.dataset,{editionFinding:proof.item.id,caseId:report.case_id,rev:String(rev)});
  }
  function panel(report,proof,rev,peers,choose) {
    const {item,c,sources,body,dates,isPayment,main}=proof, section=el('section','','payment-edition-card');
    mark(section,report,proof,rev);
    const name=c.applies==='pending' && c.effective_on?'回单待核':editions[c.applies];
    const heading=el('h4',isPayment?'本笔适用条款':'本期付款条款');
    section.append(box('payment-edition-head',heading,el('strong',name)));
    function source(key,value=dates[key] || body[key],label=labels[key]) {
      const s=sources[key];
      const b=PerformanceIndex.originalButton('edition-'+item.id+'-'+key,s,label,value,'edition-original');
      b.dataset.editionField=key;return b;
    }
    if (peers.length>1) {
      const picker=box('edition-receipts');picker.setAttribute('role','group');picker.setAttribute('aria-label','同一期的实付回单');
      for (const other of peers) {
        const file=other.sources.paid_ref.doc.name, day=other.c.paid_on;
        const b=action('',()=>choose(other.item),'edition-receipt');
        b.append(el('strong',day),el('small',file));b.dataset.editionReceipt=other.item.id;
        b.setAttribute('aria-pressed',String(other.item===item));picker.append(b);
      }
      section.append(picker);
    }
    section.append(source(main,main==='revised_ref'?body[main].slice(item.stage.name.length+1):body[main]));
    const primary=new Set([main]), datesRow=box('edition-dates');
    for (const n of c.seal_notices || []) {
      const party=parties[n.side], sig=n.side+'_signature_ref', day=n.side+'_date_ref';
      const title=el('strong',party+(n.date_ref?'签章与日期待核':'签章待核'));
      const group=box('edition-seal-notice',title), controls=box('edition-dates',source(sig));
      group.dataset.sealSide=n.side;group.id='amendment-seal-'+item.id+'-'+n.side;
      group.tabIndex=-1;group.setAttribute('role','group');group.setAttribute('aria-label',title.textContent);
      if (n.date_ref) {controls.append(source(day,n.stated_on,party+'盖章日期'));primary.add(day);}
      group.append(controls);
      if (canReviewCurrentPaper()) {
        const cite=key=>{const s=sources[key];return '《'+s.doc.name+'》第 '+s.fact.page+' 页第 '+s.line+' 行“'+s.fact.quote+'”';};
        const draft=action('起草补件意见',()=>{
          if (state.bundle?.report!==report || state.bundle.rev!==rev || !canReviewCurrentPaper()) return;
          const refs=n.date_ref?[cite(sig),cite(day)]:[cite(sig)];
          draftSupplement('R'+rev+' '+item.id+' '+item.stage.name+(isPayment?'实付':'付款条件')+'。'+refs.join('，')+
            '。请补充'+party+'签署的协议定稿或与本版对应的签署记录'+(n.date_ref?'，并说明该栏日期的依据':'')+'。');
        },'edition-seal-draft');
        draft.dataset.editionDraft=n.side;
        draft.setAttribute('aria-haspopup','dialog');draft.setAttribute('aria-controls','review-dialog');group.append(draft);
      }
      section.append(group);
    }
    function showDate(key) {
      if (dates[key] && !primary.has(key)) {datesRow.append(source(key));primary.add(key);}
    }
    if (isPayment) showDate('paid_ref');
    const last=c.recorded_order?.latest_on || c.effective_on;
    if (last && c.buyer_on===last) showDate('buyer_date_ref');
    if (last && c.seller_on===last) showDate('seller_date_ref');
    if (dates.received_ref) showDate('received_ref');
    if (datesRow.childElementCount) section.append(datesRow);
    if (c.recorded_order) {
      const days=c.recorded_order.days;
      const text=days===0?'付款与较晚盖章栏同日，时分待核':'付款'+(days<0?'早于':'晚于')+'较晚盖章栏日期 '+Math.abs(days)+' 天';
      section.append(el('p',text,'edition-date-order'));
    }
    const rest=box('edition-more');
    for (const key of Object.keys(fields)) if (sources[key] && !primary.has(key)) rest.append(source(key));
    section.append(fold('对照条款与盖章依据',rest));return section;
  }
  return {bind,panel,mark};
})();
