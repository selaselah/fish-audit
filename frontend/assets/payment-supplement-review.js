// The issued supplement names the previous requirements and their actual current findings.
const PaymentSupplementReview=(()=>{
  const outcomes={attention:'仍有异常',unmapped:'待人工对应',unchecked:'本版未出检查',ok:'相符'};
  const money=amount=>'¥'+PaymentApplication.display(PaymentApplication.cents(amount));
  const requirementSelector='[data-return-comparison],[data-expense-followup],.recheck-jump';
  let readingRequirement=null;

  function records(prior) {
    const follow=prior?.return_items_followup || prior?.peer_return_followup,direct=prior?.expense_followup;
    return follow?.items || (direct?[{...direct,returned:direct.target,expense:direct.current?.expense}]:[]);
  }

  function originalItem(prior,id,origin) {
    if(!prior?.report_hash || !prior.signoff_hash) return null;
    const items=records(prior).filter(c=>c.returned.finding===id && c.returned.expense===origin);
    return items.length===1?items[0]:null;
  }

  function isLocation(params) {
    return ['recheck_basis','recheck_finding','recheck_return','recheck_origin','recheck_source'].some(k=>params.has(k));
  }

  function rememberRequirement(event) {
    const element=event.target;
    if(!element.closest || element.closest('[data-walkthrough-ui]')) return;
    const item=element.closest('#chat-inspection') && element.closest(requirementSelector);
    readingRequirement=element.closest('[data-return-original-rev]') || (item?(element.closest('[data-recheck-source]') || item):null);
  }

  function matchesCheck(item,finding) {
    return item.state==='matched' && finding && finding.rule===item.returned.rule && finding.status===item.status && finding.evidence.includes(item.expense);
  }

  function sourceAt(bundle,item,token) {
    const match=/^(previous|current)\.([1-9][0-9]{0,4})$/.exec(token);
    if(!match) return null;
    if(match[1]==='previous') return item.returned.sources?.[Number(match[2])-1];
    const finding=bundle.report.findings.find(f=>f.id===item.finding);
    return matchesCheck(item,finding)?item.sources?.[Number(match[2])-1]:null;
  }

  function feedback(bundle,owner,element) {
    if(!bundle || owner && owner.id!=='payment-chat-drawer') return null;
    const selected=element || readingRequirement,node=selected?.closest(requirementSelector);
    const archived=selected?.closest('[data-return-original-rev]');
    if(archived?.isConnected && archived.getClientRects().length) {
      const params=Team.route().params;
      const citation=params.has('recheck_return') && params.has('recheck_source') && locationTarget({bundle},params)?.citation;
      if(citation?.previous) {
        const link=new URLSearchParams(params);link.delete('rev');
        return {...Object.fromEntries(link),target:'退回时 R'+citation.rev+' · '+citation.source.name+' · '+sourcePosition(citation.source)};
      }
    }
    const section=node?.closest('#chat-inspection');
    if(!node?.isConnected || !node.getClientRects().length || section?.querySelector('.quality-recheck')?.dataset.recheckBasis!==bundle.sha256) return null;
    const prior=bundle.report.supplement,card=node.matches('[data-return-comparison]');
    if(card && (!node.closest('.peer-return-comparison')?.open || !element && !node.open)) return null;
    const id=card?node.dataset.returnComparison:prior?.expense_followup?.target.finding;
    const origin=card?node.closest('[data-return-member]')?.dataset.returnMember:prior?.expense_followup?.target.expense;
    const item=originalItem(prior,id,origin);
    if(!item) return null;
    const old=item.returned,key=['matched','unchecked'].includes(item.state)?item.expense:null;
    const row=key && PaymentInspection.expense(bundle,key)?.group.row;
    const context={quality_tab:'rules',recheck_basis:bundle.sha256,recheck_return:id,recheck_origin:origin,...(row?{payrow:row,quality_fee:key}:{}),
      target:'原退回 R'+prior.rev+' · '+old.description+' · '+money(old.amount)+' · '+old.payee+' · '+id};
    const token=selected.closest('[data-recheck-source]')?.dataset.recheckSource;
    if(token) {
      const source=sourceAt(bundle,item,token);
      if(!source) return null;
      context.recheck_source=token;
      const previous=token.startsWith('previous.');
      const edition=previous?(prior.return_items_followup || prior.peer_return_followup)?.source_rev || prior.rev:bundle.rev;
      const where=sourcePosition(source);
      context.target=old.description+' · '+money(old.amount)+' · '+(previous?'退回时':'本次')+' R'+edition+' · '+source.name+' · '+where;
    }
    return context;
  }

  function revealRequirement(bundle,params) {
    const section=$('#chat-inspection'),origin=CSS.escape(params.get('recheck_origin')),id=CSS.escape(params.get('recheck_return'));
    const item=section.querySelector('[data-return-member="'+origin+'"] [data-return-comparison="'+id+'"]');
    let panel=item;
    if(item) {
      item.closest('.peer-return-comparison').open=true;item.open=true;
    } else {
      const old=bundle?.report.supplement?.expense_followup?.target;
      if(!old || old.finding!==params.get('recheck_return') || old.expense!==params.get('recheck_origin')) return null;
      panel=section.querySelector('[data-expense-followup]');
      if(!panel) return null;
      panel.tabIndex=-1;
    }
    for(const sources of panel.querySelectorAll('.return-version > details')) sources.open=true;
    if(!params.has('recheck_source')) return item?item.querySelector(':scope > summary'):panel;
    const link=panel.querySelector('a[data-recheck-source="'+CSS.escape(params.get('recheck_source'))+'"]');
    if(link) link.dataset.locatedRecheckSource='';
    return link;
  }

  function inScope(key,{expense,line,row}) {
    if(expense) return key===expense;
    if(line) return line.allocations.some(a=>a.key===key);
    return !row || key?.split('/')[2]===row;
  }

  function project(ctx,checks,scope) {
    const prior=ctx.bundle.report.supplement;
    if(!prior) return null;
    const items=records(prior);
    const changes=[],counts={attention:0,unmapped:0,unchecked:0,ok:0},covered=new Map(),oldNumbers=new Set(),rules=new Set();
    for(const original of items) {
      const key=original.expense,issued=ctx.findings.get(original.finding);
      const matched=matchesCheck(original,issued);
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
    if(!changes.length) return {prior,changes,hasItems:items.length>0};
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
    return {prior,changes,counts,others,direct:!!prior.expense_followup,hasItems:items.length>0};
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
    const original=params.has('recheck_return') || params.has('recheck_origin');
    const keys=['rev','quality_tab','recheck_basis',...(original?['recheck_return','recheck_origin']:['recheck_finding']),...(key?['payrow','quality_fee']:[])];
    if(original && params.has('recheck_source')) keys.push('recheck_source');
    if(params.size!==keys.length || keys.some(k=>params.getAll(k).length!==1) || params.get('quality_tab')!=='rules' ||
       params.get('rev')!==String(ctx.bundle.rev) || params.get('recheck_basis')!==ctx.bundle.sha256 || key && row!==key.split('/')[2]) return null;
    if(original) {
      const prior=ctx.bundle.report.supplement,item=originalItem(prior,params.get('recheck_return'),params.get('recheck_origin'));
      if(!item || key && (!['matched','unchecked'].includes(item.state) || key!==item.expense || !PaymentInspection.expense(ctx.bundle,key,row))) return null;
      if(!params.has('recheck_source')) return {expense:key};
      const token=params.get('recheck_source'),source=sourceAt(ctx.bundle,item,token);
      if(!source) return null;
      const previous=token.startsWith('previous.'),follow=prior.return_items_followup || prior.peer_return_followup;
      return {expense:key,citation:{source,previous,original:item.returned,
        caseId:previous?prior.parent:ctx.bundle.report.case_id,rev:previous?(follow?.source_rev || prior.rev):ctx.bundle.rev}};
    }
    const data=project(ctx,ctx.bundle.report.findings,{});
    const target=data?.others?.find(r=>r.finding.id===params.get('recheck_finding'));
    if(!target || key && (!target.keys.includes(key) || !PaymentInspection.expense(ctx.bundle,key,row)?.fee.checks.includes(target.finding.id))) return null;
    return {finding:target.finding,expense:key};
  }

  function sourcePosition(source) {
    return PaymentDeliveryScope.cellLocation(source) || '第 '+source.page+' 页'+(source.line?'第 '+source.line+' 行':'');
  }

  function archivedOriginal(bundle,citation,params,signal) {
    const {source,original,caseId,rev}=citation;
    const panel=el('section','','previous-original');panel.dataset.returnOriginalRev=rev;
    const back=new URLSearchParams(params);back.delete('recheck_source');
    const heading=box('review-pane-heading',el('h2','退回时原件 · R'+rev),
      Team.paperLink('返回本次附件',bundle.report.case_id,'text-button',back));
    const where=sourcePosition(source),image=el('img');image.alt=source.name+' · '+where;
    const plane=box('attachment-plane',image),scroll=box('previous-original-page',plane);
    scroll.tabIndex=0;scroll.setAttribute('role','region');scroll.setAttribute('aria-label',image.alt);
    const overlay=document.createElementNS('http://www.w3.org/2000/svg','svg');
    overlay.setAttribute('viewBox','0 0 1000 1000');overlay.setAttribute('preserveAspectRatio','none');overlay.setAttribute('aria-hidden','true');
    markPageRects(overlay,source.rects || []);plane.append(overlay);plane.hidden=true;
    const sourceInfo=box('previous-original-info',el('strong',source.name),el('small',where),
      el('p',[original.description,original.payee,money(original.amount)].filter(Boolean).join(' · ')));
    if(source.quote) sourceInfo.append(el('blockquote',source.quote));
    const status=el('p','','original-status');status.setAttribute('role','status');
    scroll.prepend(status);panel.append(heading,box('previous-original-body',scroll,sourceInfo));
    const url=Team.cases()+'/'+caseId+'/documents/'+source.doc+'/pages/'+source.page+'?rev='+rev;
    async function read() {
      status.hidden=false;status.textContent='正在核对退回时原页…';
      try {
        if(!/^[a-f0-9]{64}$/.test(source.page_sha256)) throw Error('该引用缺少归档页图摘要。');
        await loadReviewImage(image,url,signal,source.page_sha256);
        if(signal.aborted) return;
        panel.dataset.pageHash=source.page_sha256;plane.hidden=false;status.hidden=true;
        const mark=overlay.querySelector('rect');
        if(mark) scroll.scrollTop+=mark.getBoundingClientRect().top-scroll.getBoundingClientRect().top-scroll.clientHeight*.35;
      } catch(error) {
        if(!signal.aborted) status.replaceChildren(el('span',error.message),action('重试',read,'text-button'));
      }
    }
    read();return panel;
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
    card.dataset.recheckBasis=ctx.bundle.sha256;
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
  return {archivedOriginal,feedback,inScope,isLocation,locationTarget,rememberRequirement,render,revealRequirement,sourcePosition};
})();
