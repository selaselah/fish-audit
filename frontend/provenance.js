const graphIndexes = new WeakMap();

function issuedPageDocument(graph, page) {
  const isSha256 = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
  if (typeof page.doc !== 'string' || !Number.isSafeInteger(page.page) || page.page < 1 || !isSha256(page.page_sha256)) return;
  if (!Array.isArray(graph?.documents) || !Array.isArray(graph.nodes) || !Array.isArray(graph.edges)) return;
  const manifests = graph.documents.filter(doc => doc?.id === page.doc);
  const documents = graph.nodes.filter(node => node?.id === page.doc);
  if (manifests.length !== 1 || documents.length !== 1) return;
  const [manifest] = manifests, [documentNode] = documents;
  if (documentNode.type !== 'document' || !isSha256(manifest.sha256) || documentNode.sha256 !== manifest.sha256 ||
      (Number.isInteger(manifest.pages) && page.page > manifest.pages)) return;

  const ref = page.doc + '/p' + page.page;
  const pages = graph.nodes.filter(node => node?.id === ref);
  if (pages.length !== 1 || pages[0].type !== 'page' || pages[0].sha256 !== page.page_sha256) return;
  const parents = graph.edges.filter(edge => edge?.type === 'contains' && edge.to === ref);
  if (parents.length !== 1) return;
  const [parent] = parents;
  if (parent.from === page.doc && Array.isArray(parent.evidence) && parent.evidence.length === 1 && parent.evidence[0] === ref)
    return manifest;
}

function graphIndex(graph) {
  let index = graphIndexes.get(graph);
  if (!index) {
    const prior = new Map((graph.prior_invoices || []).map(row=>[row.id,row]));
    for (const row of graph.prior_invoices || []) {
      for (const code of row.code_evidence || []) {
        prior.set(code.id,{...code,label:'发票代码',case_id:row.case_id,rev:row.rev,title:row.title,decision:row.decision});
      }
    }
    const history = graph.payment_history;
    for (const match of [...(history?.matches || []),...(history?.installments?.matches || [])]) {
      for (const fact of match.evidence) {
        prior.set(fact.id,{...fact,case_id:match.case_id,rev:match.rev,title:match.title,decision:match.decision});
      }
    }
    const supports=new Map();
    for (const edge of graph.edges || []) {
      if (edge.type!=='supports_result') continue;
      if (!supports.has(edge.to)) supports.set(edge.to,new Set());
      supports.get(edge.to).add(edge.from);
    }
    index = {
      facts:new Map(graph.facts.map(f=>[f.id,f])),
      documents:new Map(graph.documents.map(d=>[d.id,d])),
      prior,supports,
      nodes:new Map(graph.nodes.map(n=>[n.id,n])),
    };
    graphIndexes.set(graph,index);
  }
  return index;
}

function lazyFold(title, build) {
  const details = fold(title);
  const expand = () => {
    if (!details.open) return;
    details.removeEventListener('toggle',expand);
    details.append(...build());
  };
  details.addEventListener('toggle',expand);
  return details;
}

function performanceJump(item,label) {
  const button = action('', () => PaymentChat.openInspection(item), 'performance-jump');
  button.dataset.jumpFinding = item.id;
  button.setAttribute('aria-label',label+' · '+statusName(item.status)+'，查看依据');
  button.append(el('span',label),tag(item.status));
  return button;
}

function performanceOverview(findings, graph, pairedOriginals=false) {
  const overview = el('section','','performance-overview');
  const phases = findings.filter(f=>f.rule==='H04' && f.stage);
  const plan = findings.find(f=>f.rule==='H03');
  overview.setAttribute('aria-label','履约结论与期次');
  overview.append(PerformanceIndex.overview(findings,graph,state.bundle.rev));
  const effect=findings.find(f=>f.rule==='H01');
  const signatures=WordSigning.panel(effect,graph,findings,state.bundle?.report.calls.pages) ||
    PdfSignatures.panel(effect,graph,findings,state.bundle?.report.calls.pages,state.bundle?.report.policy);
  const folios=ContractFolios.panel(plan,graph,state.bundle?.report.calls.pages,state.bundle?.report.findings.find(f=>f.rule==='E01'));
  const parties=SigningParties.panel(effect,graph,phases);
  const acceptance=findings.find(f=>f.rule==='H02');
  const commentSource=acceptance && AcceptanceComments.current(state.bundle.report);
  const contractSource=plan && AcceptanceComments.current(state.bundle.report,'contract');
  const contractNotes=contractSource && AcceptanceComments.panel(state.bundle.report,'contract');
  const comments=commentSource && AcceptanceComments.panel(state.bundle.report);
  const supplier=acceptance && SupplierPages.panel(state.bundle.report);
  const inspection=InspectionCoverage.panel(acceptance,graph,findings);
  const dates=ContractCalendar.panel(effect,graph,findings,state.bundle?.report.calls.pages);
  const dateQuestion=effect?.effect_review?.calendar?.some(day=>!['exact','spacing'].includes(day.state));
  const bankReferences=PaymentAcceptance.panel(state.bundle?.report);
  const signerTiming=SignerEvidence.panel(state.bundle?.report);
  const paymentProof=PaymentProof.panel(state.bundle?.report);
  const supplement=AddendumSigning.panel(state.bundle.report);
  const sections=[
    {key:'addendum-signing',label:'补充协议',icon:'file-earmark-text',content:supplement},
    {key:'payment-proof',label:'扣款凭证',icon:'receipt',content:paymentProof,priority:Boolean(paymentProof)},
    {key:'signer-timing',label:'签认时序',icon:'clock-history',content:signerTiming,priority:signerTiming?.dataset.state==='before' || signerTiming?.dataset.state==='same_day'},
    {key:'payment-acceptance',label:'回单所据',icon:'receipt',content:bankReferences,priority:bankReferences?.dataset.referenceState==='other_batch'},
    {key:'contract-comments',label:'期款批注',icon:'journal-text',content:contractNotes,priority:contractNotes && contractNotes.dataset.state!=='ok'},
    {key:'acceptance-comments',label:'验收批注',icon:'journal-text',content:comments,priority:comments && comments.dataset.state!=='ok'},
    {key:'suppliers',label:'供货主体',icon:'layers',content:supplier,priority:supplier && supplier.dataset.state!=='ok'},
    {key:'signatures',label:supplement?'主合同签署':'签署凭证',icon:'journal-text',content:signatures,priority:!dateQuestion && Boolean(signatures)},
    {key:'contract-dates',label:'合同日期',icon:'clock-history',content:dates,priority:dateQuestion},
    {key:'contract-pages',label:'分期条款',icon:'layers',content:folios,priority:plan?.status!=='ok'},
    {key:'parties',label:'签章主体',icon:'shield-check',content:parties,priority:effect?.status==='risk'},
    {key:'reinspection',label:'整改复验',icon:'clipboard-check',content:acceptance?.reinspection && ReinspectionTrail.panel(acceptance,graph),priority:acceptance?.status!=='ok'},
    {key:'inspection',label:'验收范围',icon:'card-checklist',content:inspection,priority:acceptance?.status!=='ok'},
  ];
  let expandedMandate=false;
  for (const entry of effect?.delegations || []) {
    const calendar=MandateCalendar.panel(effect,entry,graph,!expandedMandate);
    if (calendar) {
      sections.push({key:'mandate-'+entry.side,label:(entry.side==='buyer'?'甲方':'乙方')+'授权',icon:'file-earmark-text',content:calendar,priority:calendar.open});
      expandedMandate ||= calendar.open;
    }
  }
  const reader=workpaperEvidence(sections,graph);
  overview.append(reader);
  const list = el('ol','','phase-summary');
  list.setAttribute('role','presentation');
  const choices = box('phase-choices');
  choices.setAttribute('role','tablist'); choices.setAttribute('aria-label','查看合同各期款项');
  const payments = findings.filter(f=>f.rule==='H05');
  const batches = findings.find(f => f.batch_acceptance)?.batch_acceptance;
  const index = graphIndex(graph);
  const signing=findings.find(f=>f.rule==='H01' && f.delegations?.some(d=>d.status!=='ok'));
  const authorityPairs=signing ? EvidenceCompare.presets(signing,
    traceReferences(graph,signing).map(id=>index.facts.get(id)).filter(Boolean),graph).filter(p=>p.authority && p.status) : [];
  const pairs=acceptance && (acceptance.reinspection || batches?.records.some(r=>r.standard)) ? EvidenceCompare.presets(acceptance,
    traceReferences(graph,acceptance).map(id=>index.facts.get(id)).filter(Boolean),graph,state.bundle.report) : [];
  const paymentLabel = f => {
    const document = f.evidence.map(ref=>index.facts.get(ref)).find(fact=>fact?.field==='bank_receipt');
    return document?.name || f.id;
  };
  for (const phase of phases) {
    const stage = phase.stage;
    const row = el('li');
    row.dataset.phaseFinding = phase.id;
    const heading = stage.name+(stage.share ? ' · '+stage.share+'%' : '');
    const edition=phase.payment_change;
    const revised=edition?.applies==='amended' && PhaseEvidence.amendmentFact(graph,phase,edition.revised_ref);
    const fact = revised || index.facts.get(stage.clause_ref);
    const originalNumber=ContractFolios.numeralLink(phase,graph);
    const source = originalNumber || (fact ? action(heading,()=>openPage(fact.doc,fact.page,fact.id),'phase-source') : el('strong',heading));
    if (fact && !originalNumber) source.setAttribute('aria-label',heading+(revised?'，查看变更后付款条款':'，查看合同原文'));
    const results = box('phase-results',performanceJump(phase,edition?.applies==='amended'?'现行付款条件':'付款条件'));
    const sameStage = f=>PhaseEvidence.sameStage(stage,f.stage);
    const matched = payments.filter(sameStage);
    if (matched.length) {
      for (const item of matched) results.append(item.execution_basis ? PaymentProof.jump(item) :
        performanceJump(item,matched.length===1?'实付时点':paymentLabel(item)));
    } else {
      results.append(el('span','未关联回单','phase-unlinked'));
    }
    const sum=findings.find(f=>f.stage_payments && sameStage(f));
    if (sum) results.append(performanceJump(sum,'本期回单合计'));
    const cited=matched.filter(f=>f.payment_acceptance);
    if (bankReferences && cited.length) results.append(PaymentAcceptance.jump(cited.find(f=>f.payment_acceptance.state==='other_batch') || cited[0]));
    row.append(box('phase-contract',source,el('q',revised?revised.quote:stage.clause)),results);
    const noteLink=AcceptanceComments.phaseLink(phase,commentSource);
    if (noteLink) row.append(noteLink);
    const contractLink=AcceptanceComments.phaseLink(phase,contractSource);
    if (contractLink) row.append(contractLink);
    if (plan?.contract_folios?.standalone) {
      const independent=ContractFolios.independentLink(phase,graph);
      if (independent) row.append(independent);
    }
    const prior=PriorInstallment.panel(phase,matched,graph);
    if (prior) row.append(prior);
    const evidence=PhaseEvidence.panel(phase,matched.filter(f=>!f.execution_basis),findings,graph);
    if (evidence) row.append(evidence);
    const authority=authorityPairs.find(p=>(!p.stageRef || p.stageRef===stage.clause_ref)
      && [p.left.id,p.right.id].every(ref=>phase.evidence.includes(ref)));
    if (authority) {
      const jump=action('对照签约授权',()=>showFindingPath(signing,true,authority.key),'compare-jump');
      jump.dataset.authorityPair=authority.key; row.append(jump);
    }
    const pair=pairs.find(p=>p.phase===phase.id && p.key==='batch-'+stage.batch_index);
    if (pair) {
      const label=pair.version!=='pending'?'对照本批标准与实测':pair.right.field==='accepted_on'?'对照同日原件':'对照候选标准';
      row.append(action(label,()=>showFindingPath(acceptance,true,pair.key),'compare-jump'));
    }
    if (acceptance?.reinspection) {
      const candidates=pairs.filter(p=>p.key.startsWith('retest-') && [p.left.id,p.right.id].every(ref=>phase.evidence.includes(ref)));
      const selected=candidates.find(p=>p.key==='retest-'+acceptance.reinspection.focus) || candidates[0];
      const register=ReinspectionTrail.phaseLink(acceptance,phase,graph) || ReinspectionTiming.phaseLink(acceptance,phase,graph);
      if (register) row.append(register);
      else if (selected) row.append(action('对照整改与复验',()=>showFindingPath(acceptance,true,selected.key),'compare-jump'));
    }
    const remarks = phaseRemarks(phase, batches, graph);
    if (remarks) row.append(remarks);
    row.id = 'phase-record-'+phase.id;
    row.setAttribute('role','tabpanel');
    const choice = el('button','','phase-choice');
    choice.type = 'button';
    choice.id = 'phase-choice-'+phase.id;
    choice.dataset.phaseChoice = phase.id;
    const state=PhaseEvidence.combined([phase,...matched,...(sum?[sum]:[])]);
    choice.dataset.state = state;
    choice.setAttribute('role','tab'); choice.setAttribute('aria-controls',row.id);
    choice.append(el('span',stage.name),el('strong',stage.share ? stage.share+'%' : '比例待核'),tag(state),
      el('span','。付款条件'+statusName(phase.status)+(matched.length?'，付款凭证'+statusName(PhaseEvidence.combined(matched)):''),'visually-hidden'));
    const noted=contractSource?.stages?.find(s=>s.ref===stage.clause_ref);
    if (noted) {
      if (!edition && !originalNumber) row.dataset.sharedContractSource='true';
      choice.dataset.noted=String(noted.notes.length>0);
      if (noted.notes.length) {
        const marker=el('span',String(noted.notes.length),'contract-note-count');
        marker.prepend(glyph('journal-text')); marker.append(el('span',' 条合同批注','visually-hidden'));
        choice.append(marker);
      }
    }
    row.setAttribute('aria-labelledby',choice.id);
    choices.append(choice);
    list.append(row);
  }
  if (phases.length) {
    const buttons = [...choices.children];
    function select(position) {
      index.activePhase=phases[position].id;
      buttons.forEach((button,i)=>{
        button.setAttribute('aria-selected',String(i===position));
        button.tabIndex = i===position ? 0 : -1;
        list.children[i].hidden = i!==position;
      });
      bankReferences?.dispatchEvent(new CustomEvent('inspect-payment-stage',{detail:phases[position].stage}));
      paymentProof?.dispatchEvent(new CustomEvent('inspect-payment-stage',{detail:phases[position].stage}));
      signerTiming?.dispatchEvent(new CustomEvent('inspect-payment-stage',{detail:phases[position].stage}));
      contractNotes?.dispatchEvent(new CustomEvent('contract-stage-change',{detail:phases[position].stage.clause_ref}));
      list.children[position].querySelector('.proof-opinion:not([hidden])')?.dispatchEvent(new Event('show-opinion'));
      list.children[position].querySelector('.warranty-timeline:not([hidden])')?.dispatchEvent(new Event('show-warranty'));
      list.children[position].querySelector('.ticket-review:not([hidden])')?.dispatchEvent(new Event('show-tickets'));
    }
    function selectClause(ref) {
      const i=phases.findIndex(f=>f.stage.clause_ref===ref);
      if (i>=0) select(i);
    }
    if (contractSource?.stages) contractNotes.addEventListener('select-contract-phase',event=>selectClause(event.detail));
    bankReferences?.addEventListener('select-contract-phase',event=>selectClause(event.detail));
    paymentProof?.addEventListener('select-contract-phase',event=>selectClause(event.detail));
    signerTiming?.addEventListener('select-contract-phase',event=>selectClause(event.detail));
    inspection?.addEventListener('select-contract-phase',event=>selectClause(event.detail));
    inspection?.addEventListener('reveal-evidence',()=>{
      const linked=[...inspection.querySelectorAll('.inspection-phase')];
      if (!linked.length || linked.some(p=>p.dataset.phaseId===index.activePhase)) return;
      const preferred=linked.find(p=>p.dataset.hasReceipt) || linked[0];
      const i=phases.findIndex(f=>f.id===preferred.dataset.phaseId);
      if (i>=0) select(i);
    });
    buttons.forEach((button,i)=>{
      button.addEventListener('click',()=>select(i));
      button.addEventListener('keydown',event=>{
        const to = {ArrowRight:(i+1)%buttons.length,ArrowLeft:(i+buttons.length-1)%buttons.length,Home:0,End:buttons.length-1}[event.key];
        if (to===undefined) return;
        event.preventDefault(); select(to); buttons[to].focus();
      });
    });
    const priority=PhaseEvidence.combined(buttons.map(b=>({status:b.dataset.state})));
    const remembered=phases.findIndex(p=>p.id===index.activePhase);
    const activeNotes=[contractSource,commentSource].find(m=>m && m.status!=='ok' && m.id===index.readerSection);
    const noteButton=i=>activeNotes && list.children[i].querySelector('.word-phase-link[aria-controls="'+activeNotes.id+'"]');
    let initial=buttons.findIndex((b,i)=>b.dataset.state===priority && noteButton(i));
    if (initial<0 && activeNotes?.role==='contract') initial=buttons.findIndex((b,i)=>noteButton(i));
    if (initial<0) initial=buttons.findIndex(b=>b.dataset.state===priority);
    if (remembered<0 && index.readerSection==='signer-timing' && signerTiming) {
      const linked=phases.findIndex(f=>f.stage.clause_ref===signerTiming.dataset.clause);
      if (linked>=0) initial=linked;
    }
    if (remembered<0 && index.readerSection==='payment-proof' && paymentProof?.dataset.clause) {
      const linked=phases.findIndex(f=>f.stage.clause_ref===paymentProof.dataset.clause);
      if (linked>=0) initial=linked;
    }
    select(remembered>=0?remembered:Math.max(0,initial));
    const shares = phases.map(f=>Number(f.stage.share));
    if (!contractSource?.stages && plan?.status==='ok' && shares.every(n=>Number.isFinite(n) && n>0) && Math.abs(shares.reduce((a,b)=>a+b,0)-100)<.000001) {
      const bar=box('share-strip');
      bar.setAttribute('aria-hidden','true');
      for (const [i,share] of shares.entries()) {
        const segment=el('span'); segment.dataset.state=buttons[i].dataset.state;
        segment.style.flexGrow=String(share);
        bar.append(segment);
      }
      overview.append(bar);
    }
    if (contractSource?.stages) {
      const indexHead=box('contract-index-head',el('strong','合同期款'),el('span','正文比例'));
      const indexPanel=box('paper-contract-index',indexHead,choices);
      overview.insertBefore(indexPanel,reader);
      overview.append(list);
    } else overview.append(choices,list);
  }
  for (const item of payments.filter(f=>!f.stage)) overview.append(performanceJump(item,'回单期次待核 · '+paymentLabel(item)));
  for (const item of findings.filter(f=>f.stage_payments && !f.stage)) overview.append(performanceJump(item,'分笔款项归属待核'));
  if (payments.length>1 && !graph.stage_payment_sources) overview.append(el('p','此版记录了每张回单的实付时点，尚无本期累计金额的核查结果。','small'));
  if (pairedOriginals && overview.childElementCount>1) {
    const detailRows=Array.from(overview.children).slice(1);
    const details=fold(phases.length?'原件与逐期付款明细':'更多原件核对',...detailRows);
    details.className='paper-procedure-details';
    const view=Team.route().params.get('view');
    details.open=index.proceduresOpen===true || Boolean(view && !['contract-checks','acceptance-checks','payment-checks'].includes(view));
    details.addEventListener('toggle',()=>{index.proceduresOpen=details.open;});
    overview.append(details);
  }
  return overview;
}

function stagePaymentsPanel(finding,graph,findings) {
  const check=finding.stage_payments;
  const {facts,documents,nodes}=graphIndex(graph);
  const panel=el('section','','stage-payments');
  panel.dataset.stageBalance=check.state;
  panel.setAttribute('aria-label','分笔付款与本期约定');
  panel.append(el('h4','分笔付款与本期约定'));
  const money=v=>v==null?'待核':v.replace(/\B(?=(\d{3})+\.)/g,',')+' 元';
  const values=el('dl','','stage-balances');
  const negative=check.difference?.startsWith('-');
  const diffLabel=negative?'距本期约定':check.state==='over'?'超出本期约定':'与约定差额';
  for (const [label,value] of [['按原条款计算',check.expected],['已见回单合计',check.seen],[diffLabel,check.difference?.replace(/^-/,'')]]) {
    values.append(box('warranty-date',el('dt',label),el('dd',money(value))));
  }
  panel.append(values);
  const operand=(ref,withinReceipt=false)=>{
    const f=facts.get(ref);
    const button=withinReceipt && f.source_line ? action('核对第 '+f.source_line.number+' 行',()=>openPage(f.doc,f.page,ref),'ref'):citation(ref);
    if (withinReceipt) button.setAttribute('aria-label',f.name+'，第 '+f.page+' 页，'+f.label);
    const row=box('batch-source',el('q',f.source_line?.text || f.quote),button);
    row.dataset.stageOperand=ref;
    return row;
  };
  const basis=[check.base.total,check.base.currency,check.base.unit].filter(Boolean);
  if (basis.length) panel.append(lazyFold('核对合同总额、币种与单位',()=>{
    const rows=basis.map(v=>operand(v.ref));
    if (check.expected!=null && finding.stage) rows.unshift(el('p',check.base.total.value+' × '+finding.stage.share+'% = '+money(check.expected)));
    return rows;
  }));
  const phase=findings.find(f=>f.rule==='H04' && f.stage && f.stage.clause_ref===finding.stage?.clause_ref && f.stage.name===finding.stage?.name);
  if (phase) panel.append(performanceJump(phase,'核对本期履约条件'));
  if (phase && phase.status!=='ok') {
    const references=new Set(phase.evidence);
    const subjects=[
      ['H01','合同签署与生效',['effect_clause','buyer_signature','seller_signature','approval_result']],
      ['H02','交付与验收',['acceptance','acceptance_signer','measured_result','reinspection','defect_closure']]
    ];
    for (const [rule,label,fields] of subjects) {
      const issue=findings.find(f=>f.rule===rule && f.status!=='ok' &&
        f.evidence.some(ref=>references.has(ref) && fields.includes(facts.get(ref)?.field)));
      if (issue) panel.append(box('stage-prerequisite',performanceJump(issue,label),el('p',issue.detail)));
    }
  }
  for (const r of check.records) {
    const label=nodes.get(r.unit)?.label || documents.get(r.unit)?.name || r.unit;
    const section=el('section','','stage-transfer');
    section.dataset.transferUnit=r.unit;
    section.append(box('flow',el('strong',label),el('span',r.date || '日期待核','small')));
    if (r.duplicate_of) section.append(el('p','流水与《'+(nodes.get(r.duplicate_of)?.label || r.duplicate_of)+'》重复，'+
      (check.seen==null?'计入口径待核。':'累计时只计一笔。'),'signer-pending'));
    for (const key of ['transfer_amount','transfer_ref']) {
      if (r.inputs[key]) section.append(operand(r.inputs[key].ref,true));
      else section.append(el('p',key==='transfer_ref'?'流水号待核':'金额原行待核','signer-pending'));
    }
    const rest=['payer','payee','contract_id','payment_designation','paid_on','transfer_status','currency','unit','payee_account']
      .map(k=>r.inputs[k]).filter(Boolean);
    if (rest.length) section.append(lazyFold('核对户名、用途和回单原行',()=>rest.map(v=>operand(v.ref,true))));
    const timing=check.timing.find(t=>t.unit===r.unit);
    const payment=timing?.receipt_ref && findings.find(f=>f.rule==='H05' && f.evidence.includes(timing.receipt_ref));
    if (payment) section.append(payment.execution_basis?PaymentProof.jump(payment):performanceJump(payment,'核对这笔实付时点'));
    panel.append(section);
  }
  const ledger=graph.stage_payment_sources;
  const originalRows=[...ledger.notes];
  for (const p of ledger.pages) {
    for (const r of p.uncovered) {
      if (!originalRows.some(s=>s.doc===p.doc && s.page===p.page && s.line===r.line))
        originalRows.push({...r,doc:p.doc,page:p.page,facts:[]});
    }
    if (!p.text_only || p.partial) panel.append(box('flow',el('span','需核对整页及批注'),citation(p.doc+'/p'+p.page)));
  }
  if (originalRows.length) {
    const notes=fold('核对影响累计口径的原行',...originalRows.map(r=>reservationSource(r,graph)));
    notes.open=true;
    panel.append(notes);
  }
  return panel;
}

function performanceComparison(finding, graph) {
  if (finding.execution_basis) return null;
  const comparisons = {
    H01: ['对照生效条件与签署依据',['effect_clause','signed_on','effect_on','valid_until','buyer_signature','seller_signature','contract_state','approval_authority','approval_result','approved_on','approval_signer']],
    H02: ['对照验收范围、标准与结果',['accepted_on','acceptance_scope','quantity_agreed','quantity_accepted','acceptance_criteria','inspection_basis','measured_result','acceptance_result','acceptance_exception','acceptance_signer']],
    H05: finding.stage ?
      ['对照付款和履约日期',['payment_designation','paid_on','effect_on','approved_on','accepted_on','warranty_release']] :
      ['对照合同与待核回单',['contract_id','payer','payee','payment_designation','paid_on','transfer_amount','transfer_status','transfer_ref']],
  };
  const spec = comparisons[finding.rule];
  if (!spec) return null;
  const [title,fields] = spec;
  const index = graphIndex(graph);
  const citations = finding.evidence.map(ref=>index.facts.get(ref)).filter(f=>f && fields.includes(f.field));
  citations.sort((a,b)=>fields.indexOf(a.field)-fields.indexOf(b.field));
  if (!citations.length) return null;
  const details = lazyFold(title,()=>citations.map(fact=>{
    const row = box('performance-source',el('blockquote',fact.quote),box('flow',tag(fact.status),citation(fact.id)));
    row.dataset.sourceFact = fact.id;
    return row;
  }));
  details.classList.add('performance-comparison');
  details.open = ['risk','issue'].includes(finding.status) || (finding.rule==='H05' && !finding.stage);
  return details;
}

function dateEvidencePanel(finding, graph) {
  const fields = new Set(['signed_on','effect_on','valid_until','approved_on','accepted_on','paid_on','warranty_release','buyer_sealed_on','seller_sealed_on']);
  const index = graphIndex(graph);
  const refs = new Set(finding.date_checks.flatMap(check=>check.evidence));
  const panel = box('contract-date-evidence',el('h4','核对日期原文'));
  for (const check of finding.date_checks) {
    if (!finding.detail.includes(check.detail)) panel.append(box('flow',tag(check.status),el('p',check.detail)));
  }
  for (const ref of refs) {
    const fact = index.facts.get(ref);
    if (!fields.has(fact?.field)) continue;
    const row = box('change-source',el('q',fact.source_line?.text || fact.quote),citation(ref));
    row.dataset.dateFact = ref;
    panel.append(row);
  }
  return panel.children.length>1 ? panel : null;
}

function receiptPacketPanel(packets, graph) {
  const {documents}=graphIndex(graph);
  const panel=el('section','','receipt-packets');
  panel.setAttribute('aria-label','验收合订件的单据归属');
  panel.append(el('h4','验收合订件'));
  for (const packet of packets) {
    const split=packet.status==='split';
    const file=el('section','','packet-file');
    file.dataset.packetStatus=packet.status;
    file.append(box('flow',el('strong',documents.get(packet.doc).name),
      el('span',split?packet.pages.length+' 张可独立核对的验收单':'单据归属待人工核对',split?'small':'signer-pending')));
    const problems=new Map();
    for (const page of packet.pages.filter(p=>p.reasons.length)) {
      const reason=page.reasons.find(r=>/重复|续页|字符|遮盖|影像/.test(r)) || page.reasons[0];
      if (!problems.has(reason)) problems.set(reason,box('flow packet-problem',el('span',reason)));
      const field=/续页/.test(reason)?'continuation':/遮盖/.test(reason)?'partial_number':/编号/.test(reason)?'acceptance_number':null;
      const evidence=page.rows.find(r=>r.field===field);
      const button=action('核对第 '+page.page+' 页',()=>openPage(page.doc,page.page,evidence?.facts[0],evidence?.facts.length?null:evidence?.line),'ref');
      button.dataset.packetIssue=page.doc+'/p'+page.page;
      problems.get(reason).append(button);
    }
    file.append(...problems.values());
    for (const page of packet.pages) {
      const pageRef=page.doc+'/p'+page.page;
      const row=el('section','','packet-page');
      row.dataset.packetPage=pageRef;
      const scope=page.rows.find(r=>r.field==='acceptance_scope');
      const original=action('第 '+page.page+' 页',()=>openPage(page.doc,page.page,scope?.facts[0],scope?.facts.length?null:scope?.line),'ref');
      original.setAttribute('aria-label',documents.get(page.doc).name+' · 第 '+page.page+' 页，查看验收原页');
      const title=scope?.quote.replace(/^[^：:]+[：:]\s*/u,'') || '验收范围待核';
      row.append(box('flow packet-page-heading',el('strong',title),original));
      for (const proof of page.rows.filter(r=>['acceptance_number','continuation','partial_number'].includes(r.field))) {
        row.append(reservationSource(proof,graph,true));
      }
      if (page.reasons.length) row.append(el('p',page.reasons.join('。')+'。','signer-pending'));
      const context=page.rows.filter(r=>['acceptance','contract_id','accepted_on'].includes(r.field));
      if (context.length) row.append(lazyFold('核对页首、合同号与验收日期',()=>context.map(r=>reservationSource(r,graph,true))));
      file.append(row);
    }
    panel.append(file);
  }
  return panel;
}

function phaseRemarks(finding, batches, graph) {
  if (!batches || !finding.stage) return null;
  const stage = finding.stage;
  const records = batches.records.filter(r => stage.batch_index ? r.index===stage.batch_index : /验收|质保|保修/u.test(stage.clause));
  const notes = [...(batches.payment_holds || []), ...records.flatMap(r => r.inspection_notes || [])]
    .filter(note => finding.evidence.includes(note.doc+'/p'+note.page));
  if (!notes.length) return null;
  const hasCash = notes.some(r => r.kind!=='limited_inspection');
  const hasInspection = notes.some(r => r.kind==='limited_inspection');
  const label = hasCash && hasInspection ? '付款意见与验收备注' : hasCash ? '付款意见' : '验收备注';
  const group = fold(label+' · '+notes.length+' 条原文',...notes.map(note => reservationSource(note,graph)));
  group.classList.add('phase-remarks');
  return group;
}

function batchSignatureEvidence(report,finding) {
  const graph=report.graph, format='contract-delivery-batches-v8';
  if (report.policy.delivery_batches!==format || graph.delivery_batch_sources?.format!==format) return null;
  const acceptance=report.findings.find(f=>f.rule==='H02' && f.batch_acceptance), entry=acceptance?.batch_acceptance;
  const final=entry?.separate_final, other=final?.signatures_on_batches;
  if (final?.records?.length!==1 || !Array.isArray(other) || !other.length || !Array.isArray(entry.records)) return null;
  const receipt=entry.records.find(r=>r.unit===final.records[0]), signing=receipt?.signing;
  if (receipt?.role!=='final' || !signing?.missing_names?.length || !Array.isArray(signing.signed)) return null;
  const payment=finding.final_signature_condition, clause=final.signing_requirement?.clause_ref;
  const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
  if (finding!==acceptance && (!payment || payment.receipt!==receipt.unit || payment.clause_ref!==clause ||
      !same(payment.missing_names,signing.missing_names) || !same(payment.batch_signatures,other.map(o=>o.signature_ref)))) return null;
  const expert=report.calls?.expert?.input?.procedures || [];
  if (!expert.some(p=>p.rule==='H02' && same(p.batch_acceptance,entry)) ||
      payment && !expert.some(p=>p.rule===finding.rule && p.stage?.clause_ref===finding.stage?.clause_ref &&
          same(p.final_signature_condition,payment) && same(p.evidence,finding.evidence))) return null;
  const {facts,documents,nodes}=graphIndex(graph), refs=new Set(traceReferences(graph,finding));
  const sources=[['合同终验名单',clause],['终验单引用的批次',receipt.refs_ref],
    ...signing.signed.map(s=>['终验签认 · '+s.name,s.fact])];
  for (const o of other) {
    const batch=entry.records.find(r=>r.unit===o.unit && r.index===o.batch_index);
    const signed=batch?.signing?.signed?.find(s=>s.fact===o.signature_ref && s.name===o.name && s.native && s.confirmed);
    const witnesses=[clause,receipt.scope_ref,receipt.refs_ref,o.clause_ref,o.scope_ref,o.number_ref,o.signature_ref];
    const linked=graph.edges.some(e=>e.type==='final_name_on_batch_record' && e.from===clause && e.to===o.signature_ref &&
      e.batch===o.batch_index && same(e.evidence,witnesses));
    if (!signed || !linked || !signing.missing_names.includes(o.name) || !witnesses.every(ref=>refs.has(ref)) ||
        !receipt.receipt_numbers?.includes(batch.number) || batch.scope_ref!==o.scope_ref || batch.number_ref!==o.number_ref) return null;
    sources.push(['第 '+o.batch_index+' 批签认 · '+o.name,o.signature_ref]);
  }
  if (payment) sources.push(['合同质保起算条款',payment.term_ref]);
  const panel=fold('终验缺签 · '+signing.missing_names.join('、'));
  panel.className='batch-roster-proof'; panel.dataset.rosterFinding=finding.id;
  const list=box('batch-roster-links');
  for (const [label,ref] of sources) {
    const fact=facts.get(ref), line=fact?.source_line, doc=documents.get(fact?.doc);
    if (!line?.number || !line.rects?.length || !refs.has(ref) || !doc || fact.source_sha256!==doc.sha256 ||
        fact.page_sha256!==nodes.get(fact.doc+'/p'+fact.page)?.sha256) return null;
    const link=action('',()=>openPage(fact.doc,fact.page,ref),'batch-roster-link');
    link.append(el('span',label),el('small','第 '+line.number+' 行'),
      el('span',doc.name+'，第 '+fact.page+' 页','visually-hidden'));
    link.dataset.batchRosterSource=ref;
    link.setAttribute('aria-haspopup','dialog'); link.setAttribute('aria-controls','page-dialog');
    link.title=[doc.name,'第 '+fact.page+' 页','第 '+line.number+' 行'].join(' · ');
    list.append(link);
  }
  panel.append(list);
  return panel;
}

function deliveryBatchPanel(finding, graph, phases, pages) {
  const entry=finding.batch_acceptance;
  const {facts,documents}=graphIndex(graph);
  const ledger=graph.delivery_batch_sources;
  const panel=el('section','','delivery-batches');
  const records=new Map(entry.records.map(r=>[r.unit,r]));
  const matched=new Set(entry.batches.flatMap(b=>b.records));
  const complete=entry.batches.filter(b=>b.status==='ok').length;
  const sourceRow = ref => {
    const fact=facts.get(ref);
    const row=box('batch-source',el('q',fact.source_line?.text || fact.quote),citation(ref));
    row.dataset.batchFact=ref;
    return row;
  };
  panel.setAttribute('aria-label','分批交付与验收');
  panel.append(box('batch-heading',el('h4','分批交付与验收'),el('span',complete+' / '+entry.batches.length+' 批有合格依据','small')));
  const rule=facts.get(entry.rule_ref);
  if (rule) panel.append(sourceRow(rule.id));
  if (!entry.separate_final) {
    if (entry.completion_on) panel.append(el('p','按合同达到终验条件 · '+entry.completion_on,'batch-final'));
    else if (!entry.deemed_final) panel.append(el('p',rule && /另行(组织最终验收|终验)/.test(rule.quote)?'合同约定另行终验，待核终验原件。':'各批验收与最终验收的关系待核。','batch-final'));
  }
  function receipt(r,day=r.date) {
    const group=box('batch-receipt');
    const scope=facts.get(r.scope_ref);
    const head=box('flow',el('strong',r.number || '验收单号待核'),el('span',day || '日期待核','small'));
    if (scope) head.append(citation(r.scope_ref));
    group.append(head);
    const summary=[r.count!=null?'实收 '+r.count+r.unit_name:'实收数量待核',...r.serials].join(' · ');
    group.append(el('p',summary));
    return group;
  }
  const proofFields=new Set(['acceptance_number','accepted_on','delivered_serials','quantity_accepted','inspection_basis','measured_result',
                             'acceptance_result','acceptance_exception','acceptance_signer','acceptance_criteria']);
  function signingPanel(group,key,scope,label) {
    const requirement=group.signing_requirement;
    const title=scope+(requirement.required.length>1?'共同签认':'指定签认人');
    const outcomes=group.records.map(unit=>records.get(unit)).filter(r=>r.signing);
    const status=outcomes.find(r=>r.signing.status!=='ok')?.signing.status || (outcomes.length?'ok':'missing');
    const signing=box('batch-signing',box('flow',el('strong',title),tag(status)),sourceRow(requirement.clause_ref));
    signing.dataset.batchSigning=String(key);
    signing.id='batch-signing-'+key;
    signing.tabIndex=-1;
    signing.setAttribute('role','group');
    signing.setAttribute('aria-label',label);
    signing.dataset.status=status;
    if (!outcomes.length && key==='final') signing.append(el('p','待取得终验原件，核对'+requirement.required.join('、')+'的签字。','signer-pending'));
    for (const r of outcomes) {
      const check=r.signing;
      const result=box('batch-signed-record');
      result.dataset.signingRecord=r.unit;
      if (outcomes.length>1) result.append(el('strong',r.number || '验收单号待核'));
      for (const signature of check.signed) {
        const row=reservationSource(signature.native && !signature.fact?{...signature,facts:[]}:signature,graph);
        row.append(el('span',signature.confirmed?'已核图':'签字待核图','small'));
        result.append(row);
      }
      const explain=check.status!=='ok' && (key!=='final' || group.detail!==check.detail);
      if (explain) result.append(el('p',check.detail,'signer-pending'));
      const missing=check.missing_names.filter(n=>!explain || !check.detail.includes(n));
      const extra=check.other_names.filter(n=>!explain || !check.detail.includes(n));
      if (missing.length) result.append(el('p','缺少已核签字 · '+missing.join('、'),'small'));
      if (extra.length) result.append(el('p','另有签字 · '+extra.join('、'),'small'));
      signing.append(result);
    }
    return signing;
  }
  const final=entry.separate_final;
  const finalDocuments=new Map();
  if (final) {
    const section=el('section','','batch-record separate-final');
    section.id='batch-final-acceptance';
    section.tabIndex=-1;
    section.setAttribute('aria-label','另行终验');
    section.dataset.status=final.status;
    const heading=box('flow',el('h5','另行终验'),tag(final.status));
    if (entry.completion_on) heading.append(el('strong','终验合格日 '+entry.completion_on,'final-date'));
    section.append(heading,el('p',final.detail,'batch-detail'));
    for (const unit of final.records) {
      matched.add(unit);
      const r=records.get(unit);
      const group=receipt(r);
      finalDocuments.set(unit,group);
      if (r.refs_ref) group.append(sourceRow(r.refs_ref));
      const proof=r.evidence.filter(ref=>proofFields.has(facts.get(ref)?.field));
      if (proof.length) group.append(lazyFold('核对终验单日期、设备、实测与签字',()=>proof.map(sourceRow)));
      section.append(group);
    }
    if (final.signing_requirement) section.append(signingPanel(final,'final','终验','合同约定的终验签认'));
    const roster=batchSignatureEvidence(state.bundle.report,finding);
    if (roster) section.append(roster);
    const issued=final.basis.filter(b=>b.number_ref);
    if (issued.length) {
      const list=el('ul','','final-originals');
      for (const b of issued) {
        const line=el('li');
        line.append(el('span','第'+b.index+'批','small'),sourceRow(b.number_ref));
        list.append(line);
      }
      section.append(el('strong','各批验收单原件'),list);
    }
    panel.append(section);
  }
  for (const b of entry.batches) {
    const section=el('section','','batch-record');
    section.dataset.deliveryIndex=String(b.index);
    const title=box('flow',el('h5',b.label),tag(b.status));
    const due=phases.filter(f=>f.stage?.batch_index===b.index).map(f=>f.stage.name+' '+f.stage.share+'%');
    const versioned=finding.quality_change && !finding.quality_change.quantity || b.records.some(unit=>records.get(unit)?.standard);
    const raw=versioned && BatchStandard.receipt(finding,b,graph,pages);
    if (due.length) title.append(el('span',due.join('、'),'batch-payment'));
    section.append(title,sourceRow(b.clause_ref));
    for (const unit of b.records) {
      const record=records.get(unit);
      if (record && (!versioned || raw)) section.append(receipt(record,raw?PhaseEvidence.dateOn(raw.date):record.date));
    }
    if (b.signing_requirement) section.append(signingPanel(b,b.index,'本批',b.label+'验收签认'));
    if (!b.records.some(unit=>records.get(unit)?.signing?.detail===b.detail)) section.append(el('p',b.detail,'batch-detail'));
    const refs=b.evidence.filter(ref=>{
      const f=facts.get(ref);
      return proofFields.has(f?.field) && (!versioned || raw?.fields?.has(ref) &&
        !['acceptance_criteria','inspection_basis','measured_result','accepted_on'].includes(f.field));
    });
    if (refs.length || versioned) section.append(lazyFold('核对标准、实测与签认原文',()=>{
      if (!versioned) return refs.map(sourceRow);
      const bound=phases.filter(f=>f.stage?.batch_index===b.index);
      const standard=bound.length===1 && BatchPhase.resolve(bound[0],finding,graph,pages)?.standard;
      const standards=standard?.chosen?[standard.chosen]:[standard?.original,standard?.revised];
      const sources=[...standards,raw?.basis,raw?.reading,raw?.date].filter(Boolean);
      return [...sources.map(f=>sourceRow(f.id)),...refs.map(sourceRow)];
    }));
    panel.append(section);
  }
  for (const r of entry.records.filter(r=>!matched.has(r.unit))) {
    panel.append(box('batch-record',el('h5','归属待核的验收单'),receipt(r),el('p',r.detail)));
  }
  const observed=new Set();
  for (const p of ledger.pages) {
    const container=finalDocuments.get(p.unit) || panel;
    if (!p.text_only) {
      const link=action((documents.get(p.doc)?.name || '原件')+' · 第 '+p.page+' 页',()=>openPage(p.doc,p.page),'ref');
      link.dataset.batchPage=p.doc+'/p'+p.page;
      container.append(box('batch-source',el('strong','核对整页影像及附注'),link));
    }
    for (const l of p.uncovered) {
      const row=box('batch-source',el('q',l.quote),action('核对原件第 '+l.line+' 行',()=>openPage(p.doc,p.page,null,l.line),'ref'));
      row.dataset.batchLine=p.doc+'/p'+p.page+'/l'+l.line;
      container.append(row);
      observed.add(p.doc+'/p'+p.page+'@'+l.quote);
    }
  }
  for (const item of ledger.visual_notes) {
    const row=sourceRow(item.fact);
    row.append(tag(facts.get(item.fact).status));
    (finalDocuments.get(item.unit) || panel).append(row);
    observed.add(item.fact);
  }
  for (const item of entry.riders) {
    if (facts.has(item.ref) && !observed.has(item.ref)) {
      (finalDocuments.get(item.unit) || panel).append(sourceRow(item.ref));
      observed.add(item.ref);
    }
  }
  if (!rule || !entry.batches.length) {
    for (const s of ledger.signals) {
      if (observed.has(s.doc+'/p'+s.page+'@'+s.quote)) continue;
      const fact=s.facts.find(ref=>facts.get(ref)?.quote===s.quote);
      if (fact) panel.append(sourceRow(fact));
      else panel.append(box('batch-source',el('q',s.quote),
        action('核对合同第 '+s.page+' 页',()=>openPage(s.doc,s.page,null,s.line),'ref')));
    }
  }
  return panel;
}

function boardPageReferences(graph, doc, page, facts) {
  const notes = graph?.contract_effect_sources?.conditions.filter(row =>
    row.kind === 'approval_note' && row.doc === doc && row.page === page) || [];
  if (!notes.length) return [];
  const references = new Map();
  for (const fact of facts.filter(f => f.field === 'approval_result')) {
    references.set(fact.id, {ref:fact.id, label:'决定栏', option:fact.quote, quote:fact.quote});
  }
  let imageIndex = 0;
  const images = notes.filter(note => !note.line).length;
  for (const note of notes) {
    const fact = facts.find(f => note.facts.includes(f.id) && f.quote === note.quote);
    if (!fact && !note.line) continue;
    const ref = fact?.id || 'line/' + note.line;
    let label = '影像引文';
    if (note.line) label = '第 ' + note.line + ' 行';
    else if (images > 1) {
      imageIndex++;
      label += ' ' + imageIndex;
    }
    const printedLabel = note.quote.match(/^([^:：\r\n]{1,16})[:：]/u)?.[1] || '待核原文';
    references.set(ref, {ref, label, option:printedLabel+' · '+label, quote:note.quote, rawLine:fact ? null : note.line});
  }
  return [...references.values()];
}

function repairPageReferences(graph, doc, page, facts) {
  const rows = graph?.repair_completion_sources?.lines.filter(r=>r.doc===doc && r.page===page) || [];
  const labels = {state:'完成状态',qualification:'整改附注',unreviewed:'待核原行',date:'完成日期',action:'实际措施'};
  const refs = new Map();
  for (const kind of Object.keys(labels)) {
    for (const row of rows.filter(r=>r.kind===kind)) {
      const candidates = facts.filter(f=>row.facts.includes(f.id));
      const fact = candidates.find(f=>f.quote===row.quote);
      if (!fact && !row.line) continue;
      const label = labels[kind];
      const ref = fact?.id || 'repair-line/'+row.line;
      const source = candidates.find(f=>f.source_line?.number===row.line && f.source_line.text===row.quote);
      refs.set(ref,{ref,label,quote:row.quote,option:label+' · '+(row.line?'第 '+row.line+' 行':'影像引文'),
        rawLine:fact?null:row.line,quality:'repair_completion_reference',rects:source?.source_line.rects || []});
    }
  }
  return [...refs.values()];
}

function contractSigningSources(report, finding) {
  const ledger=report?.graph.contract_effect_sources, signed=report?.findings.find(f=>f.rule==='H01');
  if (!['contract-effect-sources-v8','contract-effect-sources-v9'].includes(ledger?.format) || report.policy.contract_effect!==ledger.format ||
      !signed?.effect_review || signed.status==='ok') return [];
  const {nodes,documents}=graphIndex(report.graph);
  const accepted=[];
  for (const row of signed.effect_review.conditions.filter(r=>r.kind==='signing_form')) {
    const page=row.doc+'/p'+row.page, ref='contract-signing-form/'+page+'/l'+row.line;
    const doc=documents.get(row.doc), source=nodes.get(ref), pg=nodes.get(page);
    const call=report.calls.pages.find(c=>c.doc===row.doc && c.page===row.page);
    const rects=call?.contract_signing_form_rects?.[row.line];
    const scope=JSON.stringify(row.applies_to);
    const shared=ledger.format==='contract-effect-sources-v9' && scope==='["contract","acceptance"]';
    if ((scope!==undefined && !shared) || (finding?.rule==='H02' && (!shared || finding.status==='ok' ||
        !finding.acceptance_signing_requirements?.includes(ref)))) continue;
    if (!doc || !['joint','review'].includes(row.form) || row.id!==ref || !Number.isInteger(row.line) || row.line<1 ||
        !signed.scope.includes(row.unit) || !report.graph.documents_by_kind.contract?.includes(row.unit) ||
        !signed.evidence.includes(ref) || !signed.evidence.includes(page) || finding && !finding.evidence.includes(ref) ||
        source?.type!=='contract_signing_requirement' || source.label!==row.quote || source.doc!==row.doc ||
        source.page!==row.page || source.line!==row.line || JSON.stringify(source.applies_to)!==scope || pg?.type!=='page' || pg.layer!=='text' ||
        call?.page_sha256!==pg.sha256 || !rects?.length ||
        !ledger.conditions.some(r=>r.id===ref && r.unit===row.unit && r.form===row.form && r.quote===row.quote && JSON.stringify(r.applies_to)===scope) ||
        !report.graph.edges.some(e=>e.type==='contract_signing_requirement_source' && e.from===page && e.to===ref &&
          e.evidence.length===row.facts.length+1 && e.evidence[0]===page && row.facts.every((f,i)=>e.evidence[i+1]===f))) continue;
    const label=shared?'合同与验收文件签署要求':row.form==='joint'?'合同签字及盖章要求':'合同签署要求';
    accepted.push({ref,label,doc,page:row.page,rawLine:row.line,rects,quote:row.quote,
      quality:'contract_form_source',option:label+' · 第 '+row.line+' 行'});
  }
  return accepted;
}

function measurementNumberSources(report, finding=report?.findings.find(f=>f.rule==='H02')) {
  const ledger=report?.graph.measurement_number_sources, format='printed-measurement-spacing-v1';
  if (!finding?.measurement_numbers || finding.status==='ok' || ledger?.format!==format || report.policy.measurement_numbers!==format ||
      !/^[a-f0-9]{64}$/u.test(report.policy.code_sha256?.['measurement_spacing.py'])) return [];
  const {nodes,documents,facts}=graphIndex(report.graph), cited=[];
  const names={acceptance_criteria:'合同限值待核',inspection_basis:'检验依据待核',measured_result:'实测读数待核'};
  const hasBreak=text=>typeof text==='string' && /(?:[0-9]\s+[0-9.]|[.\-]\s+[0-9])/u.test(text.normalize('NFKC'));
  for (const r of ledger.rows) {
    const page=r.doc+'/p'+r.page, node=nodes.get(r.id), pg=nodes.get(page), doc=documents.get(r.doc);
    const call=report.calls.pages.find(p=>p.doc===r.doc && p.page===r.page);
    if (!names[r.field] || !doc || !Array.isArray(r.facts) || !finding.measurement_numbers.includes(r.id) || !finding.scope.includes(r.unit) ||
        ![r.id,page,...r.facts].every(ref=>finding.evidence.includes(ref)) || !['original','transcription'].includes(r.origin) ||
        node?.type!=='measurement_number_review' || node.label!==r.quote || node.doc!==r.doc || node.page!==r.page ||
        node.line!==r.line || node.field!==r.field || node.origin!==r.origin || pg?.type!=='page' || call?.page_sha256!==pg.sha256 ||
        !report.graph.edges.some(e=>e.type==='measurement_number_source' && e.from===page && e.to===r.id &&
          e.evidence[0]===page && e.evidence.length===r.facts.length+1 && r.facts.every((ref,i)=>e.evidence[i+1]===ref)) ||
        !report.graph.edges.some(e=>e.type==='supports_result' && e.from===r.id && e.to==='finding/'+finding.id)) continue;
    const readings=r.facts.map(ref=>facts.get(ref));
    if (readings.some(f=>!f || f.field!==r.field || f.doc!==r.doc || f.page!==r.page || (f.unit || f.doc)!==r.unit)) continue;
    const transcriptionGap=r.origin==='transcription' && r.readings?.some(t=>readings.some(f=>
      t.id===f.id && t.value===f.value && t.quote===f.quote && (hasBreak(t.value) || hasBreak(t.quote))));
    if (!(r.origin==='original' && hasBreak(r.quote)) && !transcriptionGap) continue;
    const fact=readings.length===1?readings[0]:null;
    const rects=call.measurement_number_rects?.[r.line];
    if (r.line===null ? r.origin!=='transcription' || !fact || r.id!=='measurement-number/'+fact.id || fact.quote!==r.quote :
        !Number.isInteger(r.line) || r.line<1 || r.id!=='measurement-number/'+page+'/l'+r.line || pg.layer!=='text' || !Array.isArray(rects) ||
        !rects.every(b=>Array.isArray(b) && b.length===4 && b.every(n=>Number.isFinite(n) && n>=0 && n<=1) && b[0]<b[2] && b[1]<b[3])) continue;
    const label=names[r.field];
    const copy=fact && {label:fact.amendment || /\/h[a-f0-9]+$/u.test(fact.id)?'人工抄录':'模型摘录',value:fact.value};
    cited.push({ref:r.id,label,doc,page:r.page,rawLine:r.line,rects:rects || [],quote:r.quote,fact:fact?.id,copy,
      quality:'measurement_number_source',option:label+(r.line?' · 第 '+r.line+' 行':' · 页图')});
  }
  return cited;
}

function appendEquipmentCodes(parent,text,marks=[]) {
  let end=0;
  for (const match of text.matchAll(/([A-Za-z0-9._*＊?-]+)([、，。；：！？）】,;:!?]*)/gu)) {
    const [,code,punctuation]=match;
    const token=el('span','','register-code');
    token.append(marks.includes(code)?el('mark',code):code,punctuation);
    parent.append(text.slice(end,match.index),token);
    end=match.index+match[0].length;
  }
  parent.append(text.slice(end));
}

function workpaperLineButton(source,finding,pin=true) {
  const {doc,page,rawLine,ref,label}=source;
  const number=source.quality==='measurement_number_source', register=source.quality==='delivery_register_source';
  const place=doc.name+' · 第 '+page+' 页'+(rawLine?' · 第 '+rawLine+' 行':'');
  const open=()=>OriginalReader.open(doc,page,source.rects.length?{rawRef:ref,lineHint:rawLine}:{highlight:source.fact});
  if (!finding) return action(label+' · 第 '+page+' 页'+(rawLine?'第 '+rawLine+' 行':''),open,'ref');
  const button=action('',open,'signing-form-source'), field=doc.id+'-p'+page+'-l'+rawLine;
  if (pin && rawLine && source.rects.length) {
    const family=register?'serial':number?'number':'form';
    button.id=family+'-'+finding.id+'-'+field;
    button.dataset[family+'Finding']=finding.id;
  }
  Object.assign(button.dataset,{caseId:state.bundle.report.case_id,rev:String(state.bundle.rev)});
  button.dataset.originalLabel=label+' · '+place;
  button.setAttribute('aria-haspopup','dialog'); button.setAttribute('aria-controls','page-dialog');
  const quote=el('strong');
  if (register) appendEquipmentCodes(quote,source.quote,source.marks);
  else quote.textContent=source.quote;
  button.append(el('small',number || source.substitution?label+' · '+place:place),quote,glyph('arrows-angle-expand'));
  if (number && source.copy) button.append(el('small',source.copy.label+' · '+source.copy.value,'number-copy'));
  return button;
}

function contractEffectPanel(finding,graph) {
  const {conditions,mixed_pages,approval_pages=[]}=finding.effect_review;
  const decisionCard=finding.effect_review.board_decision && BoardDecision.panel(finding,state.bundle.report);
  if (!conditions.length && !mixed_pages.length && !approval_pages.length && !decisionCard) return null;
  const {facts,documents}=graphIndex(graph);
  const seals=finding.effect_review.seals;
  const panel=box('effect-review',el('h4',approval_pages.length?'董事会决议与合同生效':seals?'双方盖章与合同生效日':'需核对的生效条件'));
  panel.dataset.status=finding.status;
  if (approval_pages.length) { panel.id='board-approval-evidence'; panel.tabIndex=-1; }
  if (seals) {
    const dates=el('dl','','warranty-dates');
    for (const [label,value] of [['甲方盖章日',seals.dates.buyer_sealed_on],['乙方盖章日',seals.dates.seller_sealed_on],['合同所列生效日',seals.declared_on]])
      dates.append(box('warranty-date',el('dt',label),el('dd',value || '待核')));
    panel.append(dates);
  }
  if (decisionCard) panel.append(decisionCard);
  const displayed=decisionCard?.dataset?.boardFiling;
  const cited=new Set(conditions.flatMap(s=>s.facts));
  if (displayed && finding.effect_review.board_decision.fields.effect_clause) cited.add(finding.effect_review.board_decision.fields.effect_clause);
  const openedPage=decisionCard?.querySelector('[data-board-page]')?.dataset.boardPage;
  for (const page of approval_pages) {
    if (openedPage===page.doc+'/p'+page.page) continue;
    const decision=finding.evidence.map(ref=>facts.get(ref)).find(f=>f?.doc===page.doc && f.page===page.page && f.field==='approval_result');
    const title=(documents.get(page.doc)?.name || '审批记录')+' · 第 '+page.page+' 页';
    const button=action(title,()=>openPage(page.doc,page.page,decision?.id),'ref');
    button.dataset.approvalPage=page.doc+'/p'+page.page;
    const row=box('batch-source');
    if (decision) {
      row.append(el('q',decision.quote));
      if (!['anchored','confirmed'].includes(decision.status)) row.append(tag(decision.status));
    }
    row.append(button); panel.append(row);
  }
  for (const ref of finding.evidence) {
    const fact=facts.get(ref);
    if ((fact?.field==='effect_clause' || seals && fact?.field==='effect_on') && !cited.has(ref))
      panel.append(box('batch-source',el('q',fact.source_line?.text || fact.quote),citation(ref)));
  }
  const signingSources=contractSigningSources(state.bundle.report,finding);
  for (const item of conditions) {
    const signing=signingSources.find(s=>s.ref===item.id);
    if (signing) { panel.append(workpaperLineButton(signing,finding)); continue; }
    const fact=item.facts.map(id=>facts.get(id)).find(f=>f?.quote===item.quote);
    const button=action((documents.get(item.doc)?.name || '合同')+' · 第 '+item.page+' 页',
      ()=>openPage(item.doc,item.page,fact?.id,fact?null:item.line),'ref');
    const row=box('batch-source',el('q',item.quote),button);
    row.append(el('small',item.line?'原页文字层第 '+item.line+' 行':'影像读图引文','small'));
    if (!item.line && fact) row.append(tag(fact.status));
    row.dataset.effectSource=fact?.id || item.doc+'/p'+item.page+'/l'+item.line;
    panel.append(row);
  }
  for (const page of mixed_pages) {
    const original=action((documents.get(page.doc)?.name || '合同')+' · 第 '+page.page+' 页',()=>openPage(page.doc,page.page),'ref');
    original.dataset.effectPage=page.doc+'/p'+page.page;
    panel.append(box('batch-source',el('strong','通读整页影像及批注'),original));
  }
  return panel;
}

function reservationSource(line,graph,withinPage=false) {
  const {facts,documents}=graphIndex(graph);
  const fact=line.facts.map(id=>facts.get(id)).find(f=>f?.quote===line.quote);
  const location='第 '+line.page+' 页'+(line.line?' · 第 '+line.line+' 行':' · 影像引文');
  const full=(documents.get(line.doc)?.name || '原件')+' · '+location;
  const button=action(withinPage && line.line?'核对第 '+line.line+' 行':full,
    ()=>openPage(line.doc,line.page,fact?.id,fact?null:line.line),'ref');
  if (withinPage) button.setAttribute('aria-label',full);
  const row=box('batch-source reservation-note',el('q',line.quote),button);
  row.dataset.reservationSource=fact?.id || line.doc+'/p'+line.page+'/l'+line.line;
  if (!line.line && fact) row.append(tag(fact.status));
  return row;
}

function supplierPanel(check,graph) {
  const {documents}=graphIndex(graph);
  const panel=fold('核对合同与验收供应方');
  panel.classList.add('supplier-review');
  panel.open=check.status!=='ok';
  for (const unit of new Set(check.pages.map(p=>p.unit))) {
    const pages=check.pages.filter(p=>p.unit===unit);
    const first=pages[0];
    const section=box('line',el('strong',(documents.get(first.doc)?.name || '原件')+' · '+(check.names[unit] || '供应方待核')));
    section.dataset.supplierUnit=unit;
    for (const line of check.lines.filter(s=>s.unit===unit)) section.append(reservationSource(line,graph));
    for (const page of pages.filter(p=>!check.names[unit] || !p.native || !p.text_only)) {
      const button=action('查看第 '+page.page+' 页',()=>openPage(page.doc,page.page),'ref');
      button.dataset.supplierPage=page.doc+'/p'+page.page;
      section.append(button);
    }
    panel.append(section);
  }
  return panel;
}

function exchangeSerialLists(check, graph) {
  const pages=graph.equipment_model_sources.exchange.pages;
  const grid=box('exchange-lists');
  for (const [key,role,field,receiptLabel,formLabel] of [
    ['returned','original','exchange_old_serials','初验实收','交接退回'],
    ['received','final','exchange_new_serials','复验实收','交接换入']]) {
    const decision=check.exchange.checks.find(c=>c.key===key);
    const unit=check.records.find(r=>r.inspection_role===role)?.unit;
    const section=box('exchange-list',box('panel-head',el('h4',decision.label),tag(decision.status)));
    section.dataset.exchangeList=key;
    section.id='exchange-check-'+key;
    section.tabIndex=-1;
    const inventory=pages.filter(p=>p.unit===unit).flatMap(p=>p.rows).filter(r=>r.kind==='delivered_serials');
    const handover=pages.filter(p=>p.form).flatMap(p=>p.rows).filter(r=>r.kind===field);
    const groups=[[receiptLabel,inventory],[formLabel,handover]];
    for (const [label,rows] of key==='returned'?groups:groups.reverse()) {
      section.append(el('small',label,'small'));
      for (const row of rows) section.append(reservationSource(row,graph));
      if (!rows.length) section.append(el('p','缺可定位的清单原行','muted'));
    }
    section.append(el('p',decision.detail));
    grid.append(section);
  }
  return grid;
}

function equipmentExchangePanel(check, graph) {
  const audit=check.exchange;
  const ledger=graph.equipment_model_sources.exchange;
  const panel=box('equipment-exchange',box('panel-head',el('h4','换货交接凭证'),tag(audit.status)));
  panel.id='equipment-exchange';
  panel.tabIndex=-1;
  panel.dataset.exchangeStatus=audit.status;
  const pending=audit.checks.filter(row=>row.status!=='ok');
  if (pending.length) panel.append(box('chips exchange-pending',el('strong','待核 '+pending.length+' 项'),
    ...pending.map(row=>evidenceJump(row.label,'exchange-check-'+row.key))));
  panel.append(exchangeSerialLists(check,graph));
  const groups={scope:['title','qualification'],identity:['contract_id','buyer','seller','subject'],
    references:['original_acceptance','acceptance_number','exchange_number'],models:['exchange_old_model','exchange_new_model'],
    delivery:['exchange_status'],date:['exchange_on'],signatures:['buyer_signature','seller_signature']};
  for (const row of audit.checks.filter(c=>c.key!=='returned' && c.key!=='received')) {
    const section=lazyFold(row.label,()=>{
      const nodes=[el('p',row.detail)];
      const fields=groups[row.key] || [];
      const raw=ledger.pages.flatMap(p=>p.rows).filter(r=>fields.includes(r.kind));
      nodes.push(...raw.map(r=>reservationSource(r,graph)));
      if (row.key==='reinspection' && check.sequence)
        nodes.push(evidenceJump('查看整改和最终复验','equipment-reinspection-trail'));
      else {
        const located=new Set(raw.flatMap(r=>[...r.facts,r.doc+'/p'+r.page]));
        const remaining=row.evidence.filter(ref=>!located.has(ref));
        if (remaining.length) nodes.push(box('chips',...remaining.map(citation)));
      }
      return nodes;
    });
    section.querySelector('summary').append(tag(row.status));
    section.dataset.exchangeCheck=row.key;
    section.id='exchange-check-'+row.key;
    section.tabIndex=-1;
    panel.append(section);
  }
  return panel;
}

function paymentExchangeEvidence(item, report) {
  if (!item.stage || !['H04','H05'].includes(item.rule)) return null;
  const ledger=report.graph.equipment_model_sources?.exchange;
  const audit=report.findings.find(f=>f.equipment_models?.exchange)?.equipment_models.exchange;
  if (!audit || !ledger) return null;
  const scopeIssue=audit.checks.find(row=>row.key==='scope' && row.status!=='ok');
  const needsInspection=Boolean(item.stage.batch_index || /验收|质保|保修/.test(item.stage.clause));
  if (!needsInspection && !scopeIssue) return null;
  const cited=ledger.pages.some(page=>{
    if (!item.scope.includes(page.unit) || !(page.form || needsInspection && page.rows.some(r=>r.kind==='exchange_number'))) return false;
    const ref=page.doc+'/p'+page.page;
    return item.evidence.some(id=>id===ref || id.startsWith(ref+'/'));
  });
  if (!cited) return null;
  const outstanding=needsInspection?audit.checks.filter(row=>row.status!=='ok'):[scopeIssue];
  const panel=box('exchange-payment-proof');
  if (!outstanding.length) {
    panel.append(evidenceJump('查看本期所据的换货交接','equipment-exchange'));
  } else {
    for (const row of outstanding.slice(0,2)) {
      panel.append(box('exchange-payment-check',evidenceJump('核对'+row.label,'exchange-check-'+row.key),el('p',row.detail)));
    }
    if (outstanding.length>2) panel.append(evidenceJump('查看全部换货交接依据','equipment-exchange'));
  }
  return panel;
}

function equipmentModelsPanel(check,graph) {
  const {documents,facts}=graphIndex(graph);
  const {pages,lines}=graph.equipment_model_sources;
  const panel=fold('核对合同约定与实收型号');
  panel.classList.add('equipment-models');
  panel.id='equipment-models';
  panel.tabIndex=-1;
  panel.dataset.modelStatus=check.status;
  panel.open=check.status!=='ok';
  if (check.sequence) {
    const recorded=check.sequence.record_chain_state==='closed';
    const trace=box('equipment-sequence',el('strong','整改与复验'),
      el('p',recorded?'原单、整改和复验记录对应同一缺陷，复验单记载已关闭。':'原单、整改记录及最终复验仍待对应。'),
      evidenceJump('查看原验收、整改及复验依据','equipment-reinspection-trail'));
    if (check.sequence.outcome==='replacement_unverified' && !check.exchange) trace.append(el('p','需核对退换货凭据、设备编号和实际交接记录。'));
    trace.dataset.modelSequence=check.sequence.outcome;
    panel.append(trace);
  }
  const grid=box('equipment-originals');
  if (check.exchange) panel.append(equipmentExchangePanel(check,graph));
  const roles={contract:'合同约定',acceptance:'验收实收',reinspection:'复验实收',contract_addendum:'补充协议',equipment_exchange:'换货交接原件'};
  const firstUnits=pages.filter(p=>p.role==='contract').map(p=>p.unit);
  for (const role of ['original','final']) firstUnits.push(...check.records.filter(r=>r.inspection_role===role).map(r=>r.unit));
  const units=[...new Set([...firstUnits,...pages.map(p=>p.unit)])];
  for (const unit of units) {
    const originals=pages.filter(p=>p.unit===unit);
    const first=originals[0];
    const record=check.records.find(r=>r.unit===unit);
    const model=first.role==='contract'?check.ordered:record?.received;
    const section=box('equipment-original');
    section.id='equipment-model-'+unit;
    section.tabIndex=-1;
    const name=documents.get(first.doc)?.name || unit;
    const roleLabel={original:'初验实收',final:'复验实收'}[record?.inspection_role] || roles[first.role] || '其他资料';
    section.append(el('h4',roleLabel),el('span',name,'small'));
    if (model || record || first.role==='contract') section.append(el('strong',model?.value || '型号待核','model-code'));
    if (record) section.append(tag(record.status));
    for (const hold of (graph.equipment_model_sources.review_holds || []).filter(h=>h.unit===unit)) {
      const fact=facts.get(hold.facts[0]);
      const review=box('batch-source',tag('disputed'),el('strong',fact.attestation.reviewer || '人工核图'));
      if (fact.attestation.note) review.append(el('p',fact.attestation.note));
      review.append(action('查看提出异议的型号引文',()=>openPage(hold.doc,hold.page,fact.id),'ref'));
      review.dataset.modelReview=fact.id;
      section.append(review);
    }
    const cited=lines.filter(s=>s.unit===unit);
    for (const line of cited) section.append(reservationSource(line,graph,true));
    for (const p of originals.filter(p=>!model || !p.native || !p.text_only || p.incomplete)) {
      const button=action('查看第 '+p.page+' 页原件',()=>openPage(p.doc,p.page),'ref');
      button.dataset.modelPage=p.doc+'/p'+p.page;
      section.append(button);
    }
    if (record) {
      if (record.status!=='ok') section.append(el('p',record.detail));
      const identity=record.identity;
      const refs=[...identity.contract,...identity.receipt].filter(ref=>facts.has(ref));
      if (refs.length) section.append(lazyFold(identity.matches?'核对合同号、双方和标的':'核对验收单归属',()=>refs.map(ref=>{
        const f=facts.get(ref);
        const row=box('batch-source',el('q',f.source_line?.text || f.quote),citation(ref));
        row.dataset.modelIdentity=ref;
        return row;
      })));
    }
    grid.append(section);
  }
  panel.append(grid);
  return panel;
}

function reservationPanel(finding,graph) {
  const {lines,mixed_pages}=finding.acceptance_reservations;
  const {documents}=graphIndex(graph);
  const panel=box('reservation-review',el('h4','验收结论与原页附注'));
  const cited=new Set(finding.evidence);
  for (const fact of graph.facts.filter(f=>cited.has(f.id) && ['acceptance_result','acceptance_scope'].includes(f.field))) {
    const row=box('batch-source',el('q',fact.source_line?.text || fact.quote),citation(fact.id));
    row.dataset.reservationFact=fact.id;
    panel.append(row);
  }
  for (const line of lines) panel.append(reservationSource(line,graph));
  for (const page of mixed_pages) {
    const title=(documents.get(page.doc)?.name || '原件')+' · 第 '+page.page+' 页';
    const button=action(title,()=>openPage(page.doc,page.page),'ref');
    button.dataset.reservationPage=page.doc+'/p'+page.page;
    panel.append(box('batch-source',el('strong','核对整页签收范围及批注'),button));
  }
  return panel;
}

function paymentWindowPanel(finding,graph) {
  const w=finding.payment_window;
  const {facts,documents}=graphIndex(graph);
  const panel=box('payment-window',el('h4','付款时限复算'));
  panel.dataset.windowState=w.outcome || w.state;
  panel.dataset.status=finding.status;
  const dates=el('dl','','warranty-dates');
  function addDate(title,value) {
    dates.append(box('warranty-date',el('dt',title),el('dd',value || '待核',value?'':'muted')));
  }
  addDate('履约起算日',w.trigger_on);
  addDate(w.state==='nominal'?'顺延前日历末日':'按约复算末日',w.calendar_end);
  if (finding.rule==='H05') addDate('回单付款日',w.paid_on);
  panel.append(dates);
  if (w.state==='nominal' && !finding.detail.includes('顺延'))
    panel.append(el('p','实际末日还需核对休假日顺延及合同约定。','small'));
  if (['unresolved','conflict'].includes(w.state) && w.detail && !finding.detail.includes(w.detail))
    panel.append(el('p',w.detail,'small'));
  const located=new Set();
  for (const item of w.lines) {
    const fact=item.facts.map(id=>facts.get(id)).find(f=>f?.quote===item.quote);
    const title=(documents.get(item.doc)?.name || '原件')+' · 第 '+item.page+' 页'+(item.line?' · 第 '+item.line+' 行':'');
    const ref=action(title,()=>openPage(item.doc,item.page,fact?.id,fact?null:item.line),'ref');
    const row=box('batch-source',el('q',item.quote),ref);
    row.dataset.windowSource=fact?.id || item.doc+'/p'+item.page+'/l'+item.line;
    panel.append(row);
    if (fact) located.add(fact.id);
  }
  for (const id of [w.trigger_ref,w.paid_ref]) {
    const fact=facts.get(id);
    if (!fact || located.has(id)) continue;
    const row=box('batch-source',el('q',fact.source_line?.text || fact.quote),citation(id));
    row.dataset.windowSource=id;
    panel.append(row);
  }
  for (const p of w.mixed_pages) {
    const ref=action((documents.get(p.doc)?.name || '原件')+' · 第 '+p.page+' 页',()=>openPage(p.doc,p.page),'ref');
    ref.dataset.windowPage=p.doc+'/p'+p.page;
    panel.append(box('batch-source',el('strong','通读整页影像及附注'),ref));
  }
  if (w.calendar_source) {
    if (w.days.length) {
      const trace=lazyFold('逐日核对工作日（已计 '+w.days.at(-1).total+' 天）',()=>{
        const table=el('table','','workday-table');
        const heads=table.createTHead().insertRow();
        for (const name of ['日期','日历安排','累计工作日']) {
          const th=el('th',name); th.scope='col'; heads.append(th);
        }
        const rows=table.createTBody();
        for (const d of w.days) {
          const row=rows.insertRow();
          row.classList.toggle('workday-counted',d.counted);
          for (const value of [d.date,d.kind,String(d.total)]) row.insertCell().textContent=value;
        }
        return [table];
      });
      trace.classList.add('workday-trace');
      panel.append(trace);
    }
    const source=citation('source/'+w.calendar_source);
    source.dataset.workdaySource=w.calendar_source;
    panel.append(box('batch-source',el('strong','本次采用的日历'),source));
  }
  return panel;
}

function warrantyPanel(finding,graph) {
  const entry=finding.warranty_check;
  const {facts,documents}=graphIndex(graph);
  const panel=box('warranty-review',el('h4','质保金释放依据'));
  const units=new Set(entry.scope);
  const lines=graph.warranty_sources.lines.filter(s=>units.has(s.unit));
  const dates=el('dl','','warranty-dates');
  function addDate(label,value) {
    dates.append(box('warranty-date',el('dt',label),el('dd',value || '待核',value?'':'muted')));
  }
  addDate('合格终验或复验日',entry.accepted_on);
  addDate('合同日历末日',entry.calendar_end);
  const stated=entry.certificate && Object.hasOwn(entry.certificate,'date')?WarrantyDates.issued(finding,graph)?.iso:WarrantyTimeline.statedDate(entry);
  addDate(entry.certificate?'单上所列期满日':'期满确认日',stated);
  const cited=finding.evidence.map(ref=>facts.get(ref)).filter(Boolean);
  const transfers=cited.filter(f=>f.field==='paid_on');
  if (finding.rule==='H05') addDate(finding.warranty_payment?'回单列示付款日':'实际付款日',transfers[0]?.source_line?.text.split(/[:：]/u).slice(1).join('：').trim());
  panel.append(dates);
  if (!entry.period && !lines.some(s=>s.kind==='warranty_period') && entry.confirmed_on)
    panel.append(el('p','本案确认日取自签认记录，未取得可独立复算的期限条款。','small'));
  for (const pair of entry.identity_conflicts) {
    const proof=box('warranty-conflict',el('strong','合同与确认单的'+facts.get(pair.contract_ref).label+'不同'));
    for (const ref of [pair.contract_ref,pair.release_ref])
      proof.append(box('batch-source',el('q',facts.get(ref).source_line.text),citation(ref)));
    panel.append(proof);
  }
  const originals=fold('核对质保条款与履约原文');
  originals.open=finding.rule==='H04' && !entry.at_submission;
  const unitOrder=['contract','acceptance','reinspection','warranty','warranty_ticket','bank_receipt'].flatMap(k=>graph.documents_by_kind[k] || []);
  const rows=[];
  function record(unit,page,line,row) {
    const position=unitOrder.indexOf(unit);
    rows.push({position:position<0?unitOrder.length:position,page,line:line ?? Infinity,row});
  }
  const addFact=fact => {
    const row=box('batch-source',el('q',fact.source_line?.text || fact.quote),citation(fact.id));
    if (fact.field==='acceptance_signer') row.append(tag(fact.status));
    row.dataset.warrantySource=fact.id;
    record(fact.unit || fact.doc,fact.page,fact.source_line?.number,row);
  };
  const listed=new Set(lines.flatMap(s=>s.facts));
  const confirmations=new Set(graph.documents_by_kind.warranty || []);
  for (const fact of cited.filter(f=>['accepted_on','paid_on'].includes(f.field) || f.id===finding.stage.clause_ref ||
      f.field==='acceptance_signer' && confirmations.has(f.unit || f.doc)))
    if (!listed.has(fact.id)) addFact(fact);
  for (const item of lines) {
    const fact=item.facts.map(id=>facts.get(id)).find(f=>f?.quote===item.quote);
    const page=item.doc+'/p'+item.page;
    const title=(documents.get(item.doc)?.name || '原件')+' · 第 '+item.page+' 页'+(item.line?' · 第 '+item.line+' 行':'');
    const ref=action(title,()=>openPage(item.doc,item.page,fact?.id,fact?null:item.line),'ref');
    const row=box('batch-source',el('q',item.quote),ref);
    row.dataset.warrantySource=fact?.id || page+'/l'+item.line;
    if (item.kind==='unresolved' || item.kind==='observation' || item.kind==='ticket_line' && item.field==='qualification') row.append(el('small','需核对原件','small'));
    record(item.unit,item.page,item.line,row);
  }
  for (const page of graph.warranty_sources.pages.filter(p=>units.has(p.unit) && (!p.native || !p.text_only))) {
    const ref=action((documents.get(page.doc)?.name || '原件')+' · 第 '+page.page+' 页',()=>openPage(page.doc,page.page),'ref');
    ref.dataset.warrantyPage=page.doc+'/p'+page.page;
    record(page.unit,page.page,null,box('batch-source',el('strong','通读整页影像及附注'),ref));
  }
  rows.sort((a,b)=>a.position-b.position || a.page-b.page || a.line-b.line);
  originals.append(...rows.map(item=>item.row));
  for (const problem of entry.problems)
    if (!finding.detail.includes(problem.detail)) originals.append(el('p',problem.detail,'small'));
  panel.append(originals);
  return panel;
}

function qualityChangePanel(change, graph) {
  const index = graphIndex(graph);
  const facts = change.evidence.map(id=>index.facts.get(id)).filter(Boolean);
  const units = new Set(change.units);
  const quantity = change.quantity;
  const decision = {applied:'按补充协议',original:'按原合同',by_batch:'按各批验收日核对',pending:'适用版本待核'}[change.state];
  const panel = box('quality-change',box('flow',el('h4',quantity?'终验适用交付数量':change.state==='by_batch'?'分批验收标准':'终验适用标准'),el('strong',decision,'quality-decision')));
  panel.dataset.qualityChange = change.state;
  if (change.applied_criterion) panel.append(el('p',change.applied_criterion,'quality-standard'));
  const docUnit = f => f.unit || f.doc;
  const originalPage = (fact,short=false) => {
    const page='第 '+fact.page+' 页';
    const location=fact.name+' · '+page;
    const button=action(short?page+'原文':location,()=>openPage(fact.doc,fact.page,fact.id),'ref');
    button.setAttribute('aria-label',location+' · '+fact.label);
    button.title=location+' · '+fact.label;
    return button;
  };
  const sourceRow = fact => {
    const row = box('change-source',el('q',fact.quote),originalPage(fact));
    row.dataset.changeFact = fact.id;
    return row;
  };
  const comparison = el('dl','','change-comparison');
  if (quantity) {
    const required = quantity.applicable;
    const actual = quantity.accepted;
    panel.dataset.quantityStatus=quantity.difference===null?'missing':quantity.difference===0?'ok':'risk';
    const description = [];
    if (required) description.push('应验 '+required.count+required.unit);
    if (actual) description.push('实收 '+actual.count+actual.unit);
    if (quantity.difference===null) description.push('数量差额待核');
    else if (quantity.difference===0) description.push('数量相符');
    else description.push((quantity.difference<0?'少 ':'多 ')+Math.abs(quantity.difference)+required.unit);
    panel.append(el('p',description.join(' · '),'quantity-result'));
  }
  const pairs = quantity ?
    [['quantity_agreed','原合同约定'],['previous_quantity','协议所引原数量'],['revised_quantity','变更后数量'],['quantity_accepted','终验单实际数量']] :
    [['acceptance_criteria','原合同标准'],['revised_criterion','协议所列新标准'],['inspection_basis','验收报告检验依据'],['measured_result','原页实测结果']];
  for (const [field,title] of pairs) {
    const value = el('dd');
    if (quantity) {
      value.append(...quantity.lines.filter(line=>line.field===field).map(line=>reservationSource(line,graph)));
    } else {
      value.append(...facts.filter(f=>f.field===field).map(sourceRow));
    }
    if (!value.childElementCount) value.append(el('span','待补原文','muted'));
    comparison.append(box('',el('dt',title),value));
  }
  panel.append(comparison);
  if (quantity) {
    for (const row of quantity.lines.filter(s=>s.field==='quantity_note')) panel.append(reservationSource(row,graph));
    for (const page of quantity.pages) {
      const name = index.documents.get(page.doc)?.name || '原件';
      const original=action(name+' · 第 '+page.page+' 页',()=>openPage(page.doc,page.page),'ref');
      original.dataset.quantityPage=page.doc+'/p'+page.page;
      if (!page.native || !page.text_only) {
        panel.append(box('change-source',el('span','核对整页数量及影像附注'),original));
        const readings=graph.facts.filter(f=>f.doc===page.doc && f.page===page.page && !f.source_line);
        if (readings.length && !units.has(page.unit)) {
          const list=lazyFold('本页读图引文（'+readings.length+'）',()=>readings.map(f=>{
            const row=sourceRow(f);
            row.append(tag(f.status));
            return row;
          }));
          list.dataset.quantityImage=page.doc+'/p'+page.page;
          panel.append(list);
        }
      }
      else if (!quantity.lines.some(line=>line.unit===page.unit && line.field!=='quantity_note')) panel.append(box('change-source',el('span','核对原页数量栏'),original));
    }
  }
  const dates = el('dl','','mandate-dates');
  for (const [key,title] of [['buyer_sealed_on','甲方盖章'],['seller_sealed_on','乙方盖章'],['effective_on','按约定生效'],['accepted_on','本次终验']]) {
    if (key==='accepted_on' && change.state==='by_batch') continue;
    const value=el('dd');
    value.append(el('span',change[key] || '待核'));
    const fields=key==='effective_on'?['change_effect_clause']:[key];
    for (const f of facts.filter(f=>fields.includes(f.field))) value.append(originalPage(f,true));
    dates.append(box('',el('dt',title),value));
  }
  const fields = new Set(['addendum_number','base_contract_ref','previous_criterion','change_scope','change_timing',
                          'change_effect_clause','change_state','buyer_signature','seller_signature']);
  const clauses = facts.filter(f=>units.has(docUnit(f)) && fields.has(f.field));
  panel.append(dates);
  if (clauses.length) panel.append(lazyFold('核对协议编号、签章和完整条款',()=>clauses.map(sourceRow)));
  const ledger = graph.quality_addenda;
  for (const page of ledger.pages.filter(p=>units.has(p.unit))) {
    if (!page.text_only) {
      panel.append(box('change-source',el('span','本页含影像或待核版式，请通读原页'),
        action('查看第 '+page.page+' 页',()=>openPage(page.doc,page.page),'ref')));
      const notes = facts.filter(f=>f.doc===page.doc && f.page===page.page && !f.source_line && f.field!=='contract_addendum');
      if (notes.length) {
        const list=lazyFold('查看本页读图引文（'+notes.length+'）',()=>notes.map(f=>{
          const row=sourceRow(f);
          row.append(tag(f.status));
          return row;
        }));
        list.dataset.changeImage=page.doc+'/p'+page.page;
        panel.append(list);
      }
    }
    for (const line of page.uncovered) {
      const row = box('change-source',el('q',line.quote),action('定位第 '+line.line+' 行',()=>openPage(page.doc,page.page,null,line.line),'ref'));
      row.dataset.changeLine = String(line.line);
      panel.append(row);
    }
  }
  const coveredUnits = new Set(ledger.pages.map(p=>p.unit));
  for (const item of [...ledger.limited_numbers,...ledger.signals.filter(s=>!coveredUnits.has(s.unit))]) {
    panel.append(box('change-source',el('q',item.quote),item.fact?citation(item.fact):
      action('查看第 '+item.page+' 页第 '+item.line+' 行',()=>openPage(item.doc,item.page,null,item.line),'ref')));
  }
  return panel;
}

function acceptanceAuthorityPanel(entry, graph) {
  const index = graphIndex(graph);
  const sources = graph.acceptance_authority_sources;
  const panel = box('acceptance-authority', box('flow', el('h4','验收签认权限'), tag(entry.status)));
  panel.dataset.authorityStatus = entry.status;
  const requirement = {single:'指定验收人',joint:'须共同签字',unresolved:'签认约定待核'}[entry.mode];
  const names = el('strong',entry.required.join('、'),'signer-names');
  panel.append(box('flow signer-requirement', el('span',requirement), names));
  if (entry.applies_to) panel.append(el('p',entry.applies_to==='final'?'适用记录 · 终验':'适用记录 · 终验及整改复验','small'));
  function sourceRow(item, remark) {
    const fact = index.facts.get(item.fact || (!item.line && item.facts?.[0]));
    const pinpoint = fact && (!item.line || fact.quote===item.quote) ? fact.id : null;
    const doc = index.documents.get(item.doc);
    const page = (doc?.name || '原件')+' · 第 '+item.page+' 页';
    const link = action(page,()=>openPage(item.doc,item.page,pinpoint,pinpoint?null:item.line),'ref');
    const row = box('signer-source',el('q',item.quote),link);
    if (remark) row.append(el('span',remark,'small'));
    row.dataset.signerSource = pinpoint || item.doc+'/p'+item.page+'/l'+item.line;
    link.setAttribute('aria-label',page+'，查看“'+item.quote+'”');
    return row;
  }
  const contracts = new Set(graph.documents_by_kind.contract || []);
  for (const clause of sources.clauses) {
    const remark = !clause.native?'读图引文待核':contracts.has(clause.unit) && clause.fact?'合同原文':'其他签认线索待核';
    panel.append(sourceRow(clause,remark));
  }
  for (const record of entry.records) {
    const section = el('section','','signature-record');
    section.dataset.signerRecord = record.unit;
    section.append(box('flow',el('strong',record.role==='reinspection'?'整改复验':'原验收'),el('span',record.date || '日期待核','small'),tag(record.status)));
    for (const row of record.signed) section.append(sourceRow(row,row.confirmed?'签字栏已核图':'签字栏待核图'));
    if (record.missing_names.length) section.append(el('p','尚缺已核签认 · '+record.missing_names.join('、'),'signer-pending'));
    if (record.other_names.length) section.append(el('p','约定以外的签字人 · '+record.other_names.join('、'),'signer-pending'));
    if (!record.signed.length) section.append(el('p','待补可核对的签字栏','small'));
    panel.append(section);
  }
  const linesShown = new Set([...sources.clauses,...sources.signatures].map(s=>s.doc+'/p'+s.page+'/l'+s.line));
  for (const page of sources.pages) {
    if (!page.text_only) {
      const name = index.documents.get(page.doc)?.name || '原件';
      const button = action('查看'+name+'第 '+page.page+' 页',()=>openPage(page.doc,page.page),'ref');
      button.dataset.signerPage = page.doc+'/p'+page.page;
      panel.append(box('signer-review-note',el('span','本页含影像或版式待核，请通读签字栏和附注。'),button));
    }
    for (const line of page.uncovered) {
      if (!linesShown.has(page.doc+'/p'+page.page+'/l'+line.line))
        panel.append(sourceRow({...line,doc:page.doc,page:page.page},'待核原文'));
    }
  }
  for (const note of sources.visual_notes) panel.append(sourceRow(note,'读图附注待核'));
  return panel;
}

function mandatePanel(entries, graph) {
  const panel = box('mandate-review', el('h4', '书面签约授权'));
  const index = graphIndex(graph);
  for (const entry of entries) {
    const title = {buyer:'甲方',seller:'乙方',unassigned:'待归属'}[entry.side];
    const pending = {role:'仅列岗位或机构', joint:'受托人数待核', redacted:'姓名隐去', unclear:'姓名待核'}[entry.agent_kind];
    const identity = pending || entry.agent;
    const section = box('mandate-side', box('flow', el('strong', title+(identity?' · '+identity:'')), tag(entry.status)));
    section.dataset.mandateSide = entry.side;
    if (entry.agent_kind) section.dataset.agentKind = entry.agent_kind;
    const facts = entry.evidence.map(ref => index.facts.get(ref)).filter(Boolean);
    const dates = el('dl', '', 'mandate-dates');
    for (const [field,key,label] of [['signed_on','signed_on','合同签约'],['granted_on','issued_on','委托书出具'],
                                     ['grant_from','valid_from','授权起始'],['grant_until','valid_until','授权截止']]) {
      const value = el('dd');
      value.append(el('span',entry[key] || '待核'));
      for (const fact of facts.filter(f => f.field===field)) value.append(citation(fact.id));
      dates.append(box('', el('dt',label), value));
    }
    section.append(dates);
    const fields = new Set([entry.signature_field, 'grant_agent','grant_scope','grant_conditions','grant_signature','grant_state']);
    for (const fact of facts.filter(f => fields.has(f.field))) {
      const line = box('reinspection-line', el('span', fact.quote), citation(fact.id));
      line.dataset.mandateFact = fact.id;
      section.append(line);
    }
    for (const page of (graph.delegation_coverage?.pages || []).filter(p => entry.units.includes(p.unit))) {
      if (!page.native) {
        section.append(el('p', '委托书第 '+page.page+' 页为影像，需通读完整授权范围。', 'small'));
        const notes = graph.facts.filter(f=>f.doc===page.doc && f.page===page.page && f.field==='other');
        if (notes.length) {
          const details = lazyFold('查看同页其他读图引文（'+notes.length+'）',()=>notes.map(f=>{
            const row=box('reinspection-line',el('span',f.quote),tag(f.status),citation(f.id));
            row.dataset.mandateNote=f.id;
            return row;
          }));
          details.dataset.mandateImage=page.doc+'/p'+page.page;
          section.append(details);
        }
      }
      for (const line of page.uncovered) section.append(box('reinspection-line', el('span', line.quote),
        action('核对委托书第 '+line.line+' 行',()=>openPage(page.doc,page.page,null,line.line),'ref')));
    }
    panel.append(section);
  }
  return panel;
}

function accountPreview(fact, page) {
  const figure=el('figure','','account-preview');
  const caption=el('figcaption',fact.name+' · 第 '+fact.page+' 页');
  const surface=box('account-image',el('small','正在读取原页…','muted'));
  figure.append(surface,caption);
  const img=el('img');
  const title=fact.name+' 第 '+fact.page+' 页';
  img.alt=title+'整页图像';
  const rects=page?.layer==='text' ? fact.source_line?.rects || [] : [];
  const valid=rects.length && rects.every(r=>Array.isArray(r) && r.length===4 && r.every(n=>Number.isFinite(n) && n>=0 && n<=1) && r[0]<r[2] && r[1]<r[3]);
  loadReviewImage(img,workpaperSource(fact.doc,'pages/'+fact.page)).then(()=>{
    if (!valid) {
      surface.replaceChildren(img);
      return;
    }
    const width=img.naturalWidth,height=img.naturalHeight;
    const x=Math.max(0,Math.floor(Math.min(...rects.map(r=>r[0]))*width)-10);
    const y=Math.max(0,Math.floor(Math.min(...rects.map(r=>r[1]))*height)-8);
    const right=Math.min(width,Math.ceil(Math.max(...rects.map(r=>r[2]))*width)+10);
    const bottom=Math.min(height,Math.ceil(Math.max(...rects.map(r=>r[3]))*height)+8);
    const crop=el('canvas');
    crop.width=right-x; crop.height=bottom-y;
    const ctx=crop.getContext('2d');
    if (!ctx) { surface.replaceChildren(img); return; }
    ctx.drawImage(img,x,y,crop.width,crop.height,0,0,crop.width,crop.height);
    crop.setAttribute('role','img');
    crop.setAttribute('aria-label',title+'第 '+fact.source_line.number+' 行原图');
    surface.replaceChildren(crop);
    caption.textContent+=' · 原图第 '+fact.source_line.number+' 行';
  }).catch(()=>surface.replaceChildren(el('p','原页读取失败，可打开原页重试。','small')));
  return figure;
}

function accountComparison(item,graph) {
  const index=graphIndex(graph);
  const cited=[...new Set(item.evidence)].map(id=>index.facts.get(id)).filter(Boolean);
  const sides=[
    {kind:'contract',field:'contract_account',label:'合同约定收款账号'},
    {kind:'bank_receipt',field:'payee_account',label:'回单收款账号'}
  ].map(side=>({...side,facts:cited.filter(f=>f.field===side.field && graph.documents_by_kind[side.kind]?.includes(f.unit || f.doc))}));
  if (!sides.some(s=>s.facts.length)) return null;
  const details=lazyFold('逐位核对收款账号',()=>{
    const digits=f=>f.value.normalize('NFKC').replace(/\s/gu,'');
    const pair=sides.map(s=>s.facts.length===1 ? digits(s.facts[0]) : '');
    const completeDigits=/^[0-9]{8,32}$/;
    const gaps=sides.flatMap((s,i)=>{
      if (!s.facts.length) return [s.label+'缺少引文'];
      if (s.facts.length>1) return [s.label+'有 '+s.facts.length+' 条候选引文'];
      if (completeDigits.test(pair[i])) return [];
      return [s.label+(/[*•●…×]|^[0-9Xx]*[Xx]{2,}[0-9Xx]*$/.test(pair[i])?'含遮盖字符':'的字符或位数待核')];
    });
    const comparable=!gaps.length;
    const longer=pair[0].length>=pair[1].length ? pair[0] : pair[1];
    const first=Array.from(longer).findIndex((_,i)=>pair[0][i]!==pair[1][i]);
    const columns=box('account-evidence-grid');
    for (const [i,side] of sides.entries()) {
      const column=box('account-evidence-side',el('h4',side.label));
      if (!side.facts.length) column.append(el('p','本项尚缺该侧账号引文。','muted'));
      for (const f of side.facts) {
        const card=box('account-observation');
        card.dataset.accountFact=f.id;
        const number=digits(f);
        const isDigits=completeDigits.test(number);
        card.append(tag(f.status));
        if (isDigits) {
          const display=el('code','','account-digits');
          display.setAttribute('aria-label','抄录账号 '+number.split('').join(' '));
          for (let j=0;j<number.length;j+=4) {
            const group=el('span');
            for (let k=j;k<Math.min(number.length,j+4);k++) {
              if (comparable && number[k]!==pair[1-i][k]) group.append(el('mark',number[k]));
              else group.append(number[k]);
            }
            display.append(group);
          }
          card.append(display,el('small',number.length+' 位 · '+number.match(/^0*/)[0].length+' 个前导零','small'));
        } else {
          card.append(el('code',f.value,'account-digits'));
        }
        card.append(el('blockquote',f.quote));
        const uncovered=graph.gaps.filter(g=>g.quality==='uncovered' && g.doc===f.doc && g.page===f.page && g.field===f.field && g.quote);
        for (const gap of uncovered) {
          const printed=/^[^:0-9]+:([0-9]{8,32})$/.exec(gap.quote.normalize('NFKC').replace(/\s/gu,''));
          const length=printed?' · '+printed[1].length+' 位数字':'';
          card.append(box('account-native',el('small','待核文字层 · 第 '+gap.line+' 行'+length,'small'),el('blockquote',gap.quote)));
        }
        const preview=()=>accountPreview(f,index.nodes.get(f.doc+'/p'+f.page));
        card.append(side.facts.length===1 ? preview() : lazyFold('预览这处引文的原页',()=>[preview()]),
          action('打开原页核对引文',()=>openPage(f.doc,f.page,f.id),'ref'));
        column.append(card);
      }
      columns.append(column);
    }
    const detail=comparable ? (first<0?'两处抄录逐位相同。':'两处抄录从左数第 '+(first+1)+' 位开始不同。')
      : gaps.join('，')+'，请对照原页核实完整账号。';
    return [el('p',detail,'account-difference'),columns];
  });
  details.classList.add('account-comparison');
  return details;
}

const invoiceMatchLabel = {same:'完整标识相同',uncertain:'资料不足，需核对',different:'同号异代码，已排除'};

function signedInvoiceSource(row, comparison=row.comparison, compact=false) {
  const source = row.source;
  const basis = {native_line:'原生文字层匹配',field_check:'审计人员已核对原件与页图',
    historical_record:'历史底稿记载的票号',historical_confirmation:'历史人工确认记录'}[source.basis];
  const origin = Team.paperLink('查看签收版原页',row.case_id,'source-jump',new URLSearchParams({rev:row.rev,fact:row.fact}));
  origin.target='_blank'; origin.rel='noopener';
  const original = link('下载前案原件',Team.cases()+'/'+row.case_id+'/documents/'+row.doc+'/original?rev='+row.rev,'source-jump');
  const pins=new URLSearchParams({basis:row.report_hash,signoff:row.signoff_hash});
  const decision=link('查看签收意见',Team.cases()+'/'+row.case_id+'/reports/'+row.rev+'/signed-decision?'+pins,'source-jump');
  decision.target='_blank';decision.rel='noopener';
  const where = '第 '+row.page+' 页'+(source.line ? ' · 第 '+source.line+' 行' : '');
  const hashes = lazyFold('核对文件摘要',()=>[
    ...(compact?[original]:[]),
    el('p','原件 SHA-256'),el('code',row.source_hash),el('p','页图 SHA-256'),el('code',row.page_hash),
    el('p','文字层 SHA-256'),el('code',source.text_sha256),el('p','签收底稿 SHA-256'),el('code',row.report_hash),
    el('p','人工签收 SHA-256'),el('code',row.signoff_hash)]);
  const title=el('strong',row.title+' · R'+row.rev);
  const heading=compact?box('invoice-history-heading',title,el('span',invoiceMatchLabel[comparison],'chat-severity '+({same:'risk',uncertain:'missing',different:'ok'})[comparison])):title;
  const panel=box('invoice-source',heading,
    el('small','人工决定 · '+statusName(row.decision)+' · '+time(source.signed_at),'small'),
    el('blockquote',row.quote),el('small',basis+' · '+where,'small'),box('chips',origin,decision,...(compact?[]:[original])));
  if (comparison && !compact) panel.append(el('strong',invoiceMatchLabel[comparison]));
  if (row.identity?.kind==='short_unresolved') panel.append(el('p','前案八位号码缺少可唯一核准的同页代码。','muted'));
  for (const code of row.code_evidence || []) {
    const jump=Team.paperLink('查看代码原文',row.case_id,'source-jump',new URLSearchParams({rev:row.rev,fact:code.fact}));
    jump.target='_blank'; jump.rel='noopener';
    const location='第 '+code.page+' 页'+(code.line?' · 第 '+code.line+' 行':'');
    panel.append(box('line',el('blockquote',code.quote),el('small',location+' · '+statusName(code.status),'small'),jump));
  }
  panel.append(hashes);
  return panel;
}

function invoiceApproval(check, digest) {
  const tasks = new Set(check.matches.map(m=>m.case_id));
  const exact = new Set(check.matches.filter(m=>!m.comparison || m.comparison==='same').map(m=>m.case_id));
  const uncertain = new Set(check.matches.filter(m=>m.comparison==='uncertain').map(m=>m.case_id));
  const label = check.outcome==='no_usable_number' ? '本版缺少可查的已核票号' :
    check.outcome==='incomplete_number' ? '有票号仅列部分字符，签收时无法完整查重' :
    check.outcome==='insufficient_identity' ? '八位票号的同页代码待核' :
    check.outcome==='possible_match' ? tasks.size+' 份同号任务需核对代码或单据归属' :
    '已查 '+check.numbers.length+(check.format==='invoice-approval-v1'?' 个票号':' 个票据标识')+' · '+
      (exact.size ? '命中 '+exact.size+' 份已签收任务'+(uncertain.size?'，另有 '+uncertain.size+' 份含待核引文':'') : '未命中已签收任务');
  const panel = fold('签收时的同票检查',el('strong',label),
    el('p','查验范围为本企业当时已签收的任务。所据底稿 R'+check.source_rev+'，签收版 R'+check.signed_rev+'。','muted'));
  panel.classList.add('invoice-approval');
  const index = graphIndex(state.bundle.report.graph);
  for (const number of check.numbers) {
    panel.append(box('line',el('strong',(number.code?number.code+' / ':'')+number.value),box('chips',...number.facts.map(citation))));
  }
  for (const item of check.withheld || []) {
    panel.append(box('line',el('strong',item.value+' · 号码待补全'),citation(item.fact)));
  }
  for (const match of check.matches) {
    const id='prior/'+match.case_id+'/r'+match.rev+'/'+match.fact;
    const row=index.prior.get(id);
    if (row) panel.append(Team.paperLink(row.title+' · R'+match.rev+' · '+statusName(match.decision),match.case_id,'source-jump',
      new URLSearchParams({rev:match.rev,fact:match.fact})));
  }
  panel.append(lazyFold('核对回执摘要',()=>[el('p','回执 SHA-256'),el('code',digest),
    el('p','查验底稿 SHA-256'),el('code',check.source_sha256),el('p','人工签收内容 SHA-256'),el('code',check.decision_sha256)]));
  if (check.screened?.length) panel.append(lazyFold('查看签收时的同号候选（'+check.screened.length+'）',
    ()=>check.screened.map(row=>signedInvoiceSource(row))));
  return panel;
}

function traceReferences(graph, finding) {
  const supports=graphIndex(graph).supports.get('finding/'+finding.id);
  return finding.evidence.filter(ref=>supports?.has(ref));
}

function traceEvidence(finding, index, references) {
  const groups = new Map();
  const archived = new Map();
  const other = [];
  for (const ref of references) {
    const fact = index.facts.get(ref);
    if (fact) {
      if (!groups.has(fact.doc)) groups.set(fact.doc,[]);
      groups.get(fact.doc).push(fact);
    } else if (index.prior.has(ref)) {
      const prior = index.prior.get(ref);
      const group = prior.case_id + '/' + prior.rev;
      if (!archived.has(group)) archived.set(group,[]);
      archived.get(group).push(prior);
    } else if (['page','inspection_use_line','payment_approval_line','payment_clock_line','contract_approver_line','approval_change_line','installment_count_line','party_reading_line'].includes(index.nodes.get(ref)?.type)) {
      other.push(citation(ref,finding));
    }
  }
  const panel = box('trace-part trace-sources',el('h3','取用的原文'));
  for (const [doc,facts] of groups) {
    const source = lazyFold((index.documents.get(doc)?.name || doc)+' · '+facts.length+' 条',()=>facts.map(f=>{
      const button = action(f.label+' · 第 '+f.page+' 页',()=>openPage(f.doc,f.page,f.id),'source-jump');
      return box('trace-quote',box('panel-head',button,tag(f.status)),el('blockquote',f.quote));
    }));
    panel.append(source);
  }
  for (const rows of archived.values()) {
    const first = rows[0];
    panel.append(lazyFold(first.title+' · R'+first.rev+' · '+statusName(first.decision),()=>rows.map(row=>
      row.source?.format==='signed-invoice-v1' ? signedInvoiceSource(row,finding.invoice_lookup?.candidates.find(c=>c.id===row.id)?.comparison) :
        box('trace-quote',citation(row.id),el('blockquote',row.quote)))));
  }
  if (other.length) panel.append(box('chips',...other));
  if (!groups.size && !archived.size && !other.length) {
    panel.append(el('p','本项没有可定位的取值引文。','muted'));
    if (finding.scope.length) panel.append(el('p','检查范围包含 '+finding.scope.map(id=>index.nodes.get(id)?.label || id).join('、')));
  }
  return panel;
}

function provenancePanel(report) {
  const graph = report.graph;
  const index = graphIndex(graph);
  const programs = new Map(graph.edges.filter(e=>e.type==='procedure_result').map(e=>[e.to,e.from]));
  const severity = {issue:0,risk:1,missing:2,ok:3};
  const findings = report.findings.filter(f=>programs.has('finding/'+f.id)).sort((a,b)=>severity[a.status]-severity[b.status]);
  if (!findings.length) return null;
  const select=el('select'); select.id='trace-select';
  const key=report.case_id+'@'+state.bundle.rev;
  for (const f of findings) {
    const option=new Option(statusName(f.status)+' · '+f.rule+' '+f.title,f.id);
    if (f.id===state.traceId && state.traceKey===key) option.selected=true;
    select.add(option);
  }
  const label = el('label','选择审核发现','trace-finding-picker'); label.append(select);
  const trail = box('trace-grid');
  trail.id='trace-details';
  const compare=box('trace-compare-host'); compare.id='trace-compare';
  const modeButtons=box('trace-modes');
  modeButtons.setAttribute('role','group'); modeButtons.setAttribute('aria-label','证据查看方式');
  let preferred, buildComparison;
  function show(mode) {
    const paired = mode==='compare' && Boolean(buildComparison);
    if (paired && !compare.firstElementChild) compare.append(buildComparison());
    trail.hidden=paired; compare.hidden=!paired;
    for (const button of modeButtons.children)
      button.setAttribute('aria-pressed',String(button.dataset.mode===(paired?'compare':'details')));
  }
  for (const [id,title,icon] of [['compare','原件对照','layout-sidebar-inset-reverse'],['details','取证明细','journal-text']]) {
    const button=action(title,()=>{ preferred=id; show(id); });
    button.dataset.mode=id; button.setAttribute('aria-controls',id==='compare'?compare.id:trail.id);
    button.prepend(glyph(icon)); modeButtons.append(button);
  }
  function render() {
    const f = findings.find(item=>item.id===select.value);
    state.traceKey=key; state.traceId=f.id;
    const control=programs.get('finding/'+f.id);
    const rule=index.nodes.get(control);
    const references=traceReferences(graph,f);
    const facts=references.map(ref=>index.facts.get(ref)).filter(Boolean);
    const pairs=EvidenceCompare.presets(f,facts,graph,report);
    buildComparison=facts.length>=2 ? ()=>EvidenceCompare.panel(f,facts,pairs,index) : null;
    modeButtons.hidden=!buildComparison;
    compare.replaceChildren();
    const methods=graph.edges.filter(e=>e.type==='method_reference' && e.to===control).map(e=>index.nodes.get(e.from)).filter(Boolean);
    const program=box('trace-part',el('h3','执行程序'),el('strong',rule.label+' · '+f.title),el('p',rule.basis));
    if (methods.length) program.append(lazyFold('制度出处与适用范围',()=>[
      RuleCatalog.sourceChooser(methods.map(source=>[source.id,source]),state.bundle.report.policy.version)
    ]));
    const result=box('trace-part trace-result',el('h3','本项结论'),tag(f.status),el('p',f.detail));
    if (f.calculations?.length) result.append(lazyFold('复算金额',()=>f.calculations.map(calculationPanel)));
    const shared=f.rule==='F05' && PaymentRows.accountTable(f,graph);
    trail.replaceChildren(program,shared?box('trace-part',shared):traceEvidence(f,index,references),result);
    const declared=PaymentRows.contractAccount(f,graph);
    if (declared) trail.append(declared);
    if (f.rule==='B03') {
      const comparison=accountComparison(f,graph);
      if (comparison) trail.append(comparison);
    }
    if (f.rule==='B08' && graph.payment_history?.installments) {
      const details=installmentDetails(graph.payment_history.installments);
      details.classList.add('trace-installments'); trail.append(details);
    }
    const pairedByDefault=f.rule==='H02' && pairs.length || pairs.some(p=>p.authority && p.status);
    show(preferred || (pairedByDefault?'compare':'details'));
  }
  select.addEventListener('change',render); render();
  return box('panel trace-panel',
    box('trace-heading',el('h2','审核证据路径'),el('span','R'+state.bundle.rev+' 底稿','trace-revision')),
    box('trace-toolbar',label,modeButtons),compare,trail);
}
