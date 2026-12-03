// Navigation for one issued payment. A fee only owns the checks assigned in the archived hierarchy.
const PaymentInspection = (() => {
  const sections={attention:'注意事项',rules:'全部规则',guidance:'审核提示'};
  const tasks={F01:'核对付款主体及总额',F02:'核对收款人',F05:'核对收款账户',F08:'核对票面费用项目',F09:'核对费用金额',
    H01:'核对合同签署和生效条件',H02:'核对验收及履约记录',H03:'核对付款约定',H04:'核对本期付款条件',
    H05:'核对实付时点',H06:'核对回单金额'};
  function expense(bundle,key,row) {
    if(!key) return null;
    for(const group of bundle.expense_review?.groups || []) {
      if(row && group.row!==row) continue;
      const fee=group.lines.find(line=>line.key===key);
      if(fee) return {group,fee};
    }
    return null;
  }
  function scopePicker(bundle,row,key,choose) {
    const select=el('select');select.setAttribute('aria-label','质检范围');
    select.add(new Option('整笔付款',''));
    const groups=bundle.expense_review?.groups || [];
    for(const link of bundle.payment_rows || []) {
      const group=groups.find(g=>g.row===link.key),recipient=bundle.report.graph.payment_request.recipients[Number(link.key)-1];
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
    const row=PaymentRows.scope()?.key,params=new URLSearchParams({rev:ctx.rev,quality_tab:tab});
    if(row) params.set('payrow',row);
    if(fee) params.set('quality_fee',fee);
    history.replaceState(history.state,'',Team.hash('case/'+ctx.id+'?'+params));
    ctx.qualityLocation=Team.route().params.toString();
  }
  function restore(ctx,params,row) {
    const token=params.toString();
    if(ctx.qualityLocation===token) return;
    const previous=ctx.qualityLocation;ctx.qualityLocation=token;
    if(!params.has('quality_fee') && !params.has('quality_tab')) {
      if(previous && new URLSearchParams(previous).has('quality_tab') && !['walkraw','fact','preview','review_ref'].some(k=>params.has(k)))
        Object.assign(ctx.queue,{section:null,expense:null,invalid:false,filter:'',status:'',limit:12});
      return;
    }
    const fee=params.get('quality_fee'),tab=params.get('quality_tab');
    const valid=params.get('rev')===String(ctx.rev) && Object.hasOwn(sections,tab) &&
      [...params.keys()].every(k=>['rev','payrow','quality_tab','quality_fee'].includes(k) && params.getAll(k).length===1) &&
      (!params.has('payrow') || row===params.get('payrow')) && (!params.has('quality_fee') || !!row && !!expense(ctx.bundle,fee,row));
    Object.assign(ctx.queue,{invalid:!valid,section:valid?tab:'attention',expense:valid?fee:null,whole:false,source:null,filter:'',status:'',limit:12});
    ctx.inspectionKey=null;
  }
  return {expense,scopePicker,groups,guidance,navigation,pin,restore};
})();
