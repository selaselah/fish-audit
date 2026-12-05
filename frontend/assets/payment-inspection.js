// Navigation for one issued payment. A fee only owns the checks assigned in the archived hierarchy.
const PaymentInspection = (() => {
  const sections={attention:'注意事项',rules:'全部规则',guidance:'审核提示'};
  function activeTab() {
    const tab=$('#quality-panel')?.getAttribute('aria-labelledby')?.replace('quality-tab-','');
    return Object.hasOwn(sections,tab)?tab:'rules';
  }
  function actor() {
    return [Team.cases(),Team.session?.user?.id || '',Team.current?.role || Team.session?.local_review_role || 'auditor'].join('/');
  }
  const tasks={F17:'逐笔核对具名清单',F16:'核对费用行收款分配',F01:'核对付款主体及总额',F02:'核对收款人',F05:'核对收款账户',F08:'核对票面费用项目',F09:'核对费用金额',F10:'核对费用服务期间',F11:'核对计划付款日',F12:'核对费用类别',F13:'核对合同交付范围',F14:'核对本项费用的验收单',
    H01:'核对合同签署和生效条件',H02:'核对验收及履约记录',H03:'核对付款约定',H04:'核对本期付款条件',
    H05:'核对实付时点',H06:'核对回单金额'};
  function expense(bundle,key,row) {
    if(!key) return null;
    for(const group of bundle?.expense_review?.groups || []) {
      if(row && group.row!==row) continue;
      const fee=group.lines.find(line=>line.key===key);
      if(fee) return {group,fee};
    }
    return null;
  }
  function findingExpense(bundle,finding) {
    if(!PaymentExpenses.isExpenseRule(finding.rule)) return null;
    const keys=[...new Set(finding.evidence.filter(ref=>ref.startsWith('payment/expense/')))];
    const owner=keys.length===1?expense(bundle,keys[0]):null;
    return owner?.fee.checks.includes(finding.id)?owner:null;
  }
  function expenseSource(owner,className) {
    const {group,fee}=owner;
    const button=action('返回本费用 · '+fee.description,()=>PaymentChat.openExpense(fee.key),className);
    button.dataset.paymentSource=fee.key;button.title='查看'+group.name+'的'+fee.description;
    return button;
  }
  function dateRow(bundle,f) {
    if(f?.rule==='F10') {
      const owner=findingExpense(bundle,f);
      return owner && owner.fee.key===f.service_period?.expense ? owner.group.row : null;
    }
    if(f?.rule!=='F11') return null;
    const row=bundle.payment_rows?.find(r=>r.checks.includes(f.id) && f.planned_date?.recipient==='payment/recipient/'+r.key);
    return row && f.evidence.includes(f.planned_date.recipient)?row.key:null;
  }
  function periodLineFromRoute(bundle,params) {
    const keys=['rev','payrow','period_finding','walktab','walkdoc','walkpage','walkline'];
    if(!bundle || params.size!==keys.length || keys.some(key=>params.getAll(key).length!==1) ||
       params.get('rev')!==String(bundle.rev) || params.get('walktab')!=='report') return null;
    const finding=bundle.report.findings.find(f=>f.id===params.get('period_finding')), row=params.get('payrow');
    if(!finding || dateRow(bundle,finding)!==row || !finding.evidence.includes('payment/recipient/'+row)) return null;
    const period=finding.rule==='F11'?finding.planned_date:finding.service_period;
    const key=params.get('walkdoc'), page=Number(params.get('walkpage')), line=Number(params.get('walkline'));
    if(!Number.isSafeInteger(page) || page<1 || String(page)!==params.get('walkpage') ||
       !Number.isSafeInteger(line) || line<1 || String(line)!==params.get('walkline')) return null;
    const graph=bundle.report.graph, index=graphIndex(graph), doc=index.documents.get(key), pageRef=key+'/p'+page;
    const payee=bundle.payment_rows?.find(r=>r.key===row);
    if(!doc || page>doc.pages || MandateOriginals.images.has(doc.ext) || index.nodes.get(pageRef)?.layer!=='text' || !payee) return null;
    const rowFields=(payee.facts || []).map(ref=>index.facts.get(ref)).filter(f=>f?.doc===key && f.page===page);
    const fields=rowFields.filter(f=>finding.evidence.includes(f.id));
    const refs=new Set(fields.map(f=>f.id));
    if(finding.evidence.includes(pageRef) && (rowFields.length || payee.cited_pages?.includes(pageRef))) refs.add(pageRef);
    if(!refs.size) return null;
    const ledger=finding.rule==='F11'?graph.payment_planned_date_sources:graph.payment_service_period_sources;
    if(finding.rule==='F11' && !ledger) return null;
    const archived=ledger?.pages?.find(p=>p.doc===key && p.page===page && p.native);
    const quotes=new Set();
    for(const hold of period.holds || []) {
      if(hold.refs?.length && !hold.refs.some(ref=>refs.has(ref))) continue;
      for(const note of hold.lines || []) {
        if(note.doc===key && note.page===page && note.line===line && typeof note.quote==='string' && note.quote.trim() &&
           (!ledger || archived?.lines?.some(l=>l.line===line && l.quote===note.quote))) quotes.add(note.quote);
      }
    }
    if(quotes.size!==1) return null;
    const [quote]=quotes, fact=fields.find(f=>f.source_line?.number===line && f.source_line.text===quote);
    return {finding,doc,page,line,quote,fact};
  }
  function openPeriodLine(source) {
    PaymentReviewDesk.followInspection(source.fact,source);
    OriginalReader.open(source.doc,source.page,{lineHint:source.line,highlight:source.fact?.id,periodLine:source});
  }
  function plannedDate(ctx,f,originals) {
    const row=dateRow(ctx.bundle,f), p=f.planned_date;
    if(!row || ctx.row && ctx.row.key!==row) return null;
    const section=el('section','','planned-date-comparison');
    section.dataset.plannedDate=row;
    section.setAttribute('aria-label','付款日期对照');
    const labels={signed:'合同签订',effect:'合同生效',voucher:'凭证确认',acceptance:'验收合格'};
    const names={calendar:'自然日',working:'工作日'};
    const heading=el('h4','付款日期对照');
    const name=ctx.bundle.report.graph.payment_request.recipients[Number(row)-1]?.name;
    if(name) heading.append(el('small',name));
    const bounds=el('dl','','planned-date-bounds');
    function bound(label,value) {
      const dd=el('dd');
      if(value) { const t=el('time',value);t.dateTime=value;dd.append(t); }
      else dd.append(el('span','待核','period-missing'));
      bounds.append(box('',el('dt',label),dd));
    }
    bound('申请计划付款日',p.planned_on);
    bound(p.nominal_on?'自然日推算末日':'合同最迟付款日',p.due_on || p.nominal_on);
    section.append(heading,bounds);
    const n=p.delta_days ?? p.nominal_delta_days;
    if(Number.isSafeInteger(n)) {
      const early=p.base && p.planned_on<p.base.date, sameBase=p.base && p.planned_on===p.base.date;
      const text=sameBase?'起算事件与计划同日':early?'计划早于起算日':n>0?'计划晚 '+n+' 个自然日':n<0?'计划提前 '+(-n)+' 个自然日':'同日到期';
      const delta=el('span',text,'planned-date-delta');delta.dataset.status=f.status;section.append(delta);
    }
    const term=p.term;
    if(term) {
      const fixed=term.trigger==='fixed';
      const unit=names[term.basis], text=fixed?'合同列明截止日':(labels[term.trigger] || '起算日期')+
        (p.base?' '+p.base.date:'待核')+(unit?' ＋ '+term.count+' 个'+unit:'');
      const proof=box('planned-date-proof',el('strong',text));
      proof.append(...originals([term.ref,...(p.base?[p.base.ref]:[])]));
      section.append(proof);
    }
    if(p.days?.length) {
      const fold=el('details','','planned-date-calendar');
      fold.append(el('summary','工作日计数明细'));
      fold.addEventListener('toggle',()=>{
        if(!fold.open || fold.children.length>1) return;
        const list=el('ol');
        for(const d of p.days) {
          const item=el('li'), time=el('time',d.date);time.dateTime=d.date;
          item.append(time,el('span',d.kind),el('span',d.counted?'第 '+d.total+' 天':'跳过'));
          list.append(item);
        }
        const archived=ctx.bundle.report.policy?.sources?.[term.calendar];
        if(archived) {
          const notice=link(archived.title,archived.url,'text-button');notice.target='_blank';notice.rel='noopener noreferrer';
          fold.append(box('planned-calendar-notice',notice,el('small',archived.edition)));
        }
        fold.append(list);
      });
      section.append(fold);
    }
    if(p.holds?.length) {
      const list=el('ul','','expense-period-holds');list.setAttribute('aria-label','待核事项');
      for(const h of p.holds) {
        const item=el('li',h.reason);item.append(...originals(h.refs,h.lines));list.append(item);
      }
      section.append(list);
    }
    return section;
  }
  function servicePeriod(ctx,finding,owner,originals) {
    const period=finding.service_period;
    if(finding.rule!=='F10' || !owner || period?.expense!==owner.fee.key ||
       !finding.evidence.includes('payment/recipient/'+owner.group.row) || ctx.row && ctx.row.key!==owner.group.row) return null;
    const panel=el('section','','expense-period-comparison');
    panel.dataset.servicePeriod=period.expense;panel.setAttribute('aria-label','服务期间对照');
    const heading=el('h4','服务期间对照');
    const contract=ctx.index.documents.get(period.contract)?.name || ctx.index.nodes.get(period.contract)?.label;
    const fee=ctx.queue.expense===owner.fee.key?'':'收款行 '+owner.group.row+' · 费用 '+owner.fee.number+' '+owner.fee.description;
    const caption=[fee,contract].filter(Boolean).join(' / ');
    if(caption) heading.append(el('small',caption));
    const table=el('table'), head=table.createTHead().insertRow(), body=table.createTBody();
    table.setAttribute('aria-label','申报与合同期间');
    for(const label of ['期间','起日','止日']) {
      const th=el('th',label);th.scope='col';head.append(th);
    }
    function dates(label,range,missing) {
      const row=body.insertRow(), th=el('th',label);th.scope='row';row.append(th);
      const bounds=[[range.start,period.start,range.days_before,'申报起日早'],[range.end,period.end,range.days_after,'申报止日晚']];
      for(const [value,submitted,days,difference] of bounds) {
        const cell=row.insertCell();
        if(value) {
          const date=el('time',value);date.dateTime=value;cell.append(date);
          if(range.kind && submitted && Number.isSafeInteger(days) && days>0)
            cell.append(el('small',difference+' '+days+' 天','expense-period-delta'));
        }
        else cell.append(el('span',missing,'period-missing'));
      }
      const links=originals(range.refs || []);
      if(links.length) {
        const cell=body.insertRow().insertCell();cell.colSpan=3;cell.append(...links);
      }
    }
    dates('本项申报',period,'未填');
    const labels={service:'合同服务期',validity:'合同有效期'};
    for(const range of period.ranges || []) if(Object.hasOwn(labels,range.kind)) dates(labels[range.kind],range,'待核');
    if(!period.ranges?.length) dates('合同期间',{},'待核');
    panel.append(heading,table);
    if(period.holds?.length) {
      const list=el('ul','','expense-period-holds');list.setAttribute('aria-label','待核事项');
      for(const hold of period.holds) {
        const item=el('li',hold.reason);item.append(...originals(hold.refs || [],hold.lines));list.append(item);
      }
      panel.append(list);
    }
    return panel;
  }
  function scopePicker(bundle,row,key,choose,request=bundle?.report.graph.payment_request) {
    const select=el('select');select.setAttribute('aria-label','质检范围');
    select.add(new Option('整笔付款',''));
    const groups=bundle?bundle.expense_review?.groups || []:PaymentExpenses.groups(request,null);
    const all=request?.recipients.every(r=>r.expenses?.length)?PaymentBatchDesk.lines(request,bundle):[];
    if(all.length && (bundle || request.expense_lines)) {
      for(const line of all) {
        const group=el('optgroup');group.label='费用 '+line.number+' · '+line.description;
        group.append(new Option(group.label,'line/'+line.number));
        for(const member of line.allocations) group.append(new Option('付给 '+member.name+' · ¥'+member.amount,member.key));
        select.add(group);
      }
      if(row && !key && !PaymentRows.line()) select.add(new Option('提单收款行 '+row,row));
      select.value=key || (PaymentRows.line()?'line/'+PaymentRows.line().number:row || '');
      select.onchange=()=>choose(select.value);
      return box('quality-scope',el('small','质检范围'),select);
    }
    const rows=bundle?bundle.payment_rows || []:groups.map(g=>({key:g.row}));
    for(const link of rows) {
      const group=groups.find(g=>g.row===link.key),recipient=request.recipients[Number(link.key)-1];
      const options=el('optgroup');options.label='收款行 '+link.key+' · '+(group?.name || recipient?.name || '收款人');
      options.append(new Option(options.label,link.key));
      for(const fee of group?.lines || []) options.append(new Option('收款行 '+link.key+' / 费用 '+fee.number+' · '+fee.description,fee.key));
      select.add(options);
    }
    select.value=key || row || '';
    select.onchange=()=>choose(select.value);
    return box('quality-scope',el('small','质检范围'),select);
  }
  function groups(items) {
    const grouped=new Map();
    for(const finding of priorityFindings(items)) {
      if(!finding.basis?.trim()) continue;
      const key=JSON.stringify([finding.rule,finding.version,finding.basis]);
      if(!grouped.has(key)) grouped.set(key,[]);
      grouped.get(key).push(finding);
    }
    return [...grouped.values()];
  }
  function guidance(items,open,originals) {
    const panel=box('quality-guidance');
    if(!items.length) {
      panel.append(el('p','本范围没有需要按规则追加核对的事项。','inspection-empty'));
      return panel;
    }
    for(const checks of items) {
      const f=checks[0],card=el('details','','quality-guide'),head=el('summary');
      card.dataset.guideIds=checks.map(check=>check.id).join(' ');
      head.append(el('strong',tasks[f.rule] || f.title),el('small',f.rule+(checks.length>1?' · '+checks.length+' 项':'')),glyph('chevron-down'));
      card.append(head);
      card.ontoggle=()=>{
        if(!card.open || card.children.length>1) return;
        const body=box('quality-guide-body',el('small','执行依据'+(f.version?' · '+f.version:'')),el('p',f.basis));
        for(const check of checks) {
          const button=action('核对 '+check.id+' · '+findingTitle(check),()=>open(check),'text-button');
          button.dataset.guideFinding=check.id;body.append(...originals(check),button);
        }
        card.append(body);
      };
      panel.append(card);
    }
    return panel;
  }
  function navigation(selected,counts,change) {
    const nav=box('quality-tabs');nav.setAttribute('role','tablist');nav.setAttribute('aria-label','付款质检栏目');
    for(const [key,label] of Object.entries(sections)) {
      const active=key===selected;
      const btn=action('',()=>{if(!active) change(key);});
      btn.dataset.qualityTab=key;btn.id='quality-tab-'+key;
      btn.setAttribute('role','tab');btn.setAttribute('aria-controls','quality-panel');btn.setAttribute('aria-selected',String(active));
      btn.tabIndex=active?0:-1;btn.append(el('span',label),el('strong',String(counts[key])));
      if(key==='rules') btn.dataset.queue='all';
      nav.append(btn);
    }
    nav.onkeydown=event=>{
      const keys=Object.keys(sections),at=keys.indexOf(event.target.dataset.qualityTab);
      if(at<0 || !['ArrowLeft','ArrowRight','Home','End'].includes(event.key)) return;
      event.preventDefault();
      const next=event.key==='Home'?0:event.key==='End'?keys.length-1:(at+(event.key==='ArrowLeft'?-1:1)+keys.length)%keys.length;
      if(keys[next]!==selected) change(keys[next]);
    };
    return nav;
  }
  function pin(ctx,tab,fee) {
    const row=expense(ctx.bundle,fee)?.group.row || PaymentRows.scope()?.key,params=new URLSearchParams({rev:ctx.rev,quality_tab:tab});
    if(row) params.set('payrow',row);
    else if(PaymentRows.line()) params.set('expense_line',PaymentRows.line().number);
    if(fee) params.set('quality_fee',fee);
    history.replaceState(history.state,'',Team.hash('case/'+ctx.id+'?'+params));
    ctx.qualityLocation=Team.route().params.toString();
    PaymentRows.render(state.detail,ctx.bundle);
    PaymentReviewDesk.render(state.detail,ctx.bundle);
    PaymentChatScope.sync(ctx);
  }
  function restore(ctx,params,row) {
    const token=params.toString();
    if(ctx.qualityLocation===token) return;
    const previous=ctx.qualityLocation;ctx.qualityLocation=token;
    if(params.has('recheck_finding') || params.has('recheck_basis')) {
      const target=PaymentSupplementReview.locationTarget(ctx,params);
      const index=target?priorityFindings(ctx.bundle.report.findings).findIndex(f=>f.id===target.finding.id):-1;
      Object.assign(ctx.queue,{invalid:target?false:'recheck',section:'rules',expense:target?.expense || null,whole:false,source:null,
        filter:'all',status:'',limit:Math.max(12,index+1),open:new Set(target?[target.finding.id]:[])});
      ctx.inspectionKey=null;return;
    }
    if(params.has('run_event')) {
      const run=PaymentRun.read(state.detail,params);
      params=PaymentRun.issued(run.target,run.row,run.feeKey);
      params.set('quality_tab','rules');
    }
    if(!params.has('quality_fee') && !params.has('quality_tab')) {
      const prior=new URLSearchParams(previous);
      if((prior.has('quality_tab') || prior.has('run_event')) && !['walkraw','fact','preview','review_ref','period_finding'].some(k=>params.has(k)))
        Object.assign(ctx.queue,{section:null,expense:null,invalid:false,filter:'',status:'',limit:12});
      return;
    }
    const fee=params.get('quality_fee'),tab=params.get('quality_tab');
    const valid=params.get('rev')===String(ctx.rev) && Object.hasOwn(sections,tab) &&
      (params.has('transcript_doc')?PaymentTranscript.validLink(ctx.bundle,params):
        [...params.keys()].every(k=>(['rev','payrow','quality_tab','quality_fee','expense_line'].includes(k) ||
          ['walktab','preview'].includes(k) && params.has('preview') && params.get('walktab')==='report') && params.getAll(k).length===1)) &&
      (!params.has('expense_line') || !params.has('payrow') && !fee && String(PaymentRows.line()?.number)===params.get('expense_line')) &&
      (!params.has('payrow') || row===params.get('payrow')) && (!params.has('quality_fee') || !!row && !!expense(ctx.bundle,fee,row));
    Object.assign(ctx.queue,{invalid:!valid,section:valid?tab:'attention',expense:valid?fee:null,whole:false,source:null,filter:'',status:'',limit:12});
    ctx.inspectionKey=null;
  }
  return {actor,activeTab,expense,findingExpense,expenseSource,dateRow,plannedDate,servicePeriod,periodLineFromRoute,openPeriodLine,scopePicker,groups,guidance,navigation,pin,restore};
})();
