// The issued supplement names the previous requirements and their actual current findings.
const PaymentSupplementReview=(()=>{
  const outcomes={attention:'仍有异常',unmapped:'待人工对应',unchecked:'本版未出检查',ok:'相符'};
  const money=amount=>'¥'+PaymentApplication.display(PaymentApplication.cents(amount));

  function inScope(key,{expense,line,row}) {
    if(expense) return key===expense;
    if(line) return line.allocations.some(a=>a.key===key);
    return !row || key?.split('/')[2]===row;
  }

  function project(ctx,checks,scope) {
    const prior=ctx.bundle.report.supplement;
    if(!prior) return null;
    const follow=prior.return_items_followup || prior.peer_return_followup,direct=prior.expense_followup;
    const records=follow?.items || (direct?[{...direct,returned:direct.target,expense:direct.current?.expense}]:[]);
    const changes=[],counts={attention:0,unmapped:0,unchecked:0,ok:0},covered=new Map(),oldNumbers=new Set(),rules=new Set();
    for(const original of records) {
      const key=original.expense,issued=ctx.findings.get(original.finding);
      const matched=original.state==='matched' && issued && issued.rule===original.returned.rule &&
        issued.status===original.status && issued.evidence.includes(key);
      if(matched) {
        if(!covered.has(issued.id)) covered.set(issued.id,new Set());
        covered.get(issued.id).add(key);
      }
      if(!inScope(key,scope)) continue;
      const change=original.state==='matched' && !matched?{...original,state:'unchecked'}:original;
      const outcome=matched?(issued.status==='ok'?'ok':'attention'):change.state==='unchecked'?'unchecked':'unmapped';
      counts[outcome]++;changes.push(change);rules.add(original.returned.rule);
      for(const s of original.returned.sources || []) {
        if(s.section==='invoice_number' && s.source_sha256 && s.page_sha256 && s.quote)
          oldNumbers.add(JSON.stringify([s.source_sha256,s.page_sha256,s.quote]));
      }
    }
    if(!changes.length) return {prior,changes,hasItems:records.length>0};
    const others=[];
    for(const f of priorityFindings(checks)) {
      const included=covered.get(f.id);
      const keys=[...new Set(f.evidence.filter(k=>k.startsWith('payment/expense/') && inScope(k,scope)))];
      const remaining=keys.filter(k=>!included?.has(k));
      if(included && !remaining.length) continue;
      const originalNumber=f.invoice_lookup?.number?.facts?.some(ref=>{
        const fact=ctx.index.facts.get(ref);
        return fact?.field==='invoice_id' && oldNumbers.has(JSON.stringify([fact.source_sha256,fact.page_sha256,fact.quote]));
      });
      others.push({finding:f,keys:remaining,shared:!!included,order:originalNumber?0:rules.has(f.rule)?1:2});
    }
    others.sort((a,b)=>a.order-b.order);
    return {prior,changes,counts,others,direct:!!direct,hasItems:records.length>0};
  }

  function summary(data) {
    const label=box('recheck-counts');
    for(const [key,name] of Object.entries(outcomes)) {
      if(!data.counts[key]) continue;
      const chip=el('span',name+' '+data.counts[key],'recheck-count');chip.dataset.recheckCount=key;label.append(chip);
    }
    const byExpense=new Map(data.changes.map(c=>[c.returned.expense,c.returned]));
    const lead=(data.changes.find(c=>c.state!=='matched' || c.status!=='ok') || data.changes[0]).returned;
    const subject=el('span',lead.description+' · '+money(lead.amount),'recheck-subject');
    const byline=el('small',lead.payee+(byExpense.size>1?' · 共 '+byExpense.size+' 笔分配':''),'recheck-byline');
    return [box('recheck-summary-head',el('strong','原退回 '+data.changes.length+' 项'),label),subject,byline];
  }

  function locationTarget(ctx,params) {
    const key=params.get('quality_fee'),row=params.get('payrow');
    const keys=['rev','quality_tab','recheck_basis','recheck_finding',...(key?['payrow','quality_fee']:[])];
    if(params.size!==keys.length || keys.some(k=>params.getAll(k).length!==1) || params.get('quality_tab')!=='rules' ||
       params.get('rev')!==String(ctx.bundle.rev) || params.get('recheck_basis')!==ctx.bundle.sha256) return null;
    const data=project(ctx,ctx.bundle.report.findings,{});
    const target=data?.others?.find(r=>r.finding.id===params.get('recheck_finding'));
    if(!target || key && (!target.keys.includes(key) || !PaymentInspection.expense(ctx.bundle,key,row)?.fee.checks.includes(target.finding.id))) return null;
    return {finding:target.finding,expense:key};
  }

  function otherChecks(ctx,rows,scope) {
    const section=el('section','','recheck-others');
    const label=(scope.expense?'本分配':scope.line?'本费用':scope.row?'本收款行':'整单')+'其余异常';
    section.dataset.otherChecks=String(rows.length);
    const title=el('strong',label);
    const heading=box('recheck-others-head',title);section.append(heading);
    if(!rows.length) {heading.append(el('span','0 项','small'));return section;}
    function entry(row) {
      const f=row.finding,key=row.keys.length===1?row.keys[0]:null;
      const owner=key && PaymentInspection.expense(ctx.bundle,key);
      const params=new URLSearchParams({rev:ctx.bundle.rev,quality_tab:'rules',recheck_basis:ctx.bundle.sha256,recheck_finding:f.id});
      if(owner?.fee.checks.includes(f.id)) {params.set('payrow',owner.group.row);params.set('quality_fee',key);}
      const control=Team.paperLink('',ctx.id,'recheck-finding',params);
      control.dataset.otherFinding=f.id;
      if(key) control.dataset.otherExpense=key;
      const subject=owner?owner.fee.description+' · '+money(owner.fee.amount):f.title;
      const note=[f.rule,owner?.group.name,row.keys.length>1?row.keys.length+' 笔分配':'',
        row.shared?'同项其他分配':'',ctx.bundle.review_log?.states[f.id]?.action==='review'?'已人工复核':''].filter(Boolean).join(' · ');
      control.append(box('recheck-finding-name',el('strong',subject),el('small',note)),tag(f.status),glyph('chevron-right'));
      control.title=f.title;return control;
    }
    section.append(entry(rows[0]));
    if(rows.length===1) {heading.append(el('span','1 项','small'));return section;}
    const more=box('recheck-more');more.hidden=true;more.id='recheck-other-findings';
    const toggle=action('',()=>{
      if(!more.childElementCount) more.append(...rows.slice(1).map(entry));
      more.hidden=!more.hidden;toggle.setAttribute('aria-expanded',String(!more.hidden));
    },'text-button');
    toggle.append(document.createTextNode(rows.length+' 项'),glyph('chevron-down'));
    toggle.setAttribute('aria-label',label+'，共 '+rows.length+' 项');toggle.setAttribute('aria-expanded','false');
    toggle.setAttribute('aria-controls',more.id);heading.append(toggle);section.append(more);
    return section;
  }

  function render(ctx,checks,scope) {
    const data=project(ctx,checks,scope);
    if(!data) return null;
    const {prior,changes}=data;
    if(!changes.length && (data.hasItems || scope.expense || scope.line || scope.row || prior.mail_followup)) return null;
    const edition=ctx.bundle.rev;
    const card=el('section','','quality-recheck');card.setAttribute('aria-label','补件复核');
    card.dataset.recheckScope=scope.expense || scope.line?.key || scope.row || 'whole';
    const header=box('recheck-heading',el('h3','补件复核'));
    if(prior.report_hash && prior.signoff_hash) {
      const pins=new URLSearchParams({basis:prior.report_hash,signoff:prior.signoff_hash});
      const previous=link('原单 R'+prior.rev,Team.cases()+'/'+prior.parent+'/reports/'+prior.rev+'/signed-decision?'+pins,'source-jump');
      previous.setAttribute('aria-label','查看原单 R'+prior.rev+' 的退回签收');header.append(previous);
    }
    card.append(header);
    if(!changes.length) {
      const note=el('details','','recheck-note');note.append(el('summary','整单退回留言'),el('p',prior.reason));card.append(note);
      return card;
    }
    if(data.direct) {
      const jump=action('',()=>{
        const panel=$('#chat-inspection [data-expense-followup]');
        if(panel) {panel.tabIndex=-1;panel.focus({preventScroll:true});panel.scrollIntoView({block:'nearest'});}
      },'recheck-summary recheck-jump');jump.append(...summary(data));card.append(jump);
    } else {
      const detail=returnItemsFollowup(ctx.bundle.report,edition,changes);
      const head=detail.querySelector('summary');head.className='recheck-summary';head.replaceChildren(...summary(data));
      card.append(detail);
    }
    card.append(otherChecks(ctx,data.others,scope));
    return card;
  }
  return {inScope,locationTarget,render};
})();
