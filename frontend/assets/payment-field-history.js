// Receipts and comparisons are fetched for the exact workpaper the reviewer opened.
const PaymentFieldHistory=(()=>{
  let active=null,followed=null;
  const states={ok:'相符',issue:'问题',risk:'风险',missing:'待补证'};
  function close() {if(active?.open) active.close();}
  function reset() {followed=null;close();}
  function paper(id,rev,text,params={}) {
    const a=Team.paperLink(text,id,'text-button',new URLSearchParams({rev,...params}));
    a.target='_blank';a.rel='noopener';return a;
  }
  function valueCard(id,version,f,label,receipt) {
    const card=box('field-history-value',el('small',label+' · R'+version.rev));
    if(f) {
      const source={model:'模型原识别',added:'人工补录',corrected:'人工更正',issued:'归档读数'}[f.origin];
      const digits=/^\d{6,}$/.test(f.value) && /account|invoice_id|invoice_code|ref/.test(f.field);
      card.append(el('strong',f.value,digits?'field-history-digits':''),el('small',[source,f.label || f.field,digits?f.value.length+' 位':''].filter(Boolean).join(' · ')),el('blockquote',f.quote));
      card.append(paper(id,version.rev,f.line?'原文第 '+f.line+' 行':'打开原页核对引文',{fact:f.id}));
    } else {
      card.append(el('p','此版尚未登记该字段。'),paper(id,version.rev,'查看核图原页',{walktab:'report',preview:receipt.doc+'/p'+receipt.page}));
    }
    return card;
  }
  function checkRow(data,pair) {
    const f=pair.after || pair.before,fee=f.fee,fold=el('details','','field-history-check');
    const summary=el('summary'),name=box('',el('strong',f.title));
    const scope=fee?'收款行 '+fee.row+' · '+fee.recipient+' / 费用 '+fee.number+' · '+fee.name:'';
    name.prepend(el('small',[f.rule,scope].filter(Boolean).join(' · ')));
    const entries=[[pair.before,data.change.before],[pair.after,data.change.after]].filter(([item])=>item);
    summary.append(name);
    for(const [item,ver] of entries) summary.append(el('span','R'+ver.rev+' '+(states[item.status] || item.status),'field-history-state '+item.status));
    fold.append(summary);
    fold.dataset.historyCheck=f.rule;if(fee) fold.dataset.historyExpense=fee.key;
    fold.addEventListener('toggle',()=>{
      if(!fold.open || fold.children.length>1) return;
      const same=entries.length===2 && pair.before.detail===pair.after.detail;
      for(const [item,ver] of entries) {
        const params={walktab:'report',finding:item.id};
        if(item.fee) params.payrow=item.fee.row;
        const detail=box('field-history-check-detail',paper(data.case_id,ver.rev,'R'+ver.rev+' · '+item.id,params),
          el('small',(item.cites?'引用此字段':'本版未引用此字段')+(item.version?' · 规则 '+item.version:'')));
        if(!same) detail.append(el('p',item.detail));
        fold.append(detail);
      }
      if(same) fold.append(box('field-history-check-detail',el('small','两版结论说明'),el('p',f.detail)));
      if(fee && data.scope?.key!==fee.key) {
        const url={field_history:data.reading.id,history_basis:data.edition.sha256,history_scope:fee.key};
        fold.append(paper(data.case_id,data.edition.rev,'仅看这项费用的更正记录',url));
      }
    });
    return fold;
  }
  function checkList(data) {
    const checks=data.change.checks,matched=checks.filter(p=>p.before && p.after),single=checks.filter(p=>!p.before || !p.after);
    const changed=p=>p.before.status!==p.after.status;
    const count=matched.filter(changed).length;
    const heading=el('h3','两版所引检查');
    if(count) heading.append(el('small',count+' 项结论变化'));
    const section=box('field-history-checks',heading);
    for(const pair of matched.sort((a,b)=>Number(changed(b))-Number(changed(a)))) section.append(checkRow(data,pair));
    if(single.length) {
      const rest=el('details','','field-history-unpaired');
      rest.append(el('summary','单版引用 · '+single.length+' 项'));
      rest.addEventListener('toggle',()=>{
        if(rest.open && rest.children.length===1) rest.append(...single.map(p=>checkRow(data,p)));
      });
      section.append(rest);
    }
    if(!checks.length) section.append(el('p','此范围的两版检查均未直接引用该字段。','small'));
    return section;
  }
  function display(data) {
    const {case_id:id,edition,reading,change}=data,parts=[];
    if(data.kind==='verified') {
      const source=change.receipt;
      parts.push(box('field-history-values',valueCard(id,change.before,change.older_reading,'更正前',source),
        valueCard(id,change.after,change.newer_reading,change.operation==='add'?'补录后':'更正后',source)));
      const reason=box('field-history-note',el('strong',change.reviewer),ExecutionTrace.stamp(change.time),el('p',change.note));
      if(change.older_reading?.previous) {
        const earlier=paper(id,change.before.rev,'查看上一次更正',{field_history:reading.id,history_basis:change.before.sha256});
        earlier.dataset.previousCorrection='';reason.append(earlier);
      }
      parts.push(reason,checkList(data));
      const proof=el('details','','field-history-proof');proof.append(el('summary','核图凭证与版本摘要'));
      const dl=el('dl');
      for(const [label,digest] of [['原件',source.original_sha256],['页图',source.page_sha256],['R'+change.before.rev,change.before.sha256],['R'+change.after.rev,change.after.sha256]])
        dl.append(el('dt',label),el('dd',digest));
      proof.append(dl);parts.push(proof);
    } else {
      parts.push(valueCard(id,edition,reading,'归档读数'));
      if(data.kind==='legacy') parts.push(box('field-history-note',el('strong',change.reviewer),el('p',change.note),
        el('small','历史记录缺少可核对的原页凭证。')));
    }
    const signed=data.signoff,decision={approve:'通过',return:'退回',escalate:'转交复核'};
    const receipt=box('field-history-signoff',el('h3','R'+edition.rev+' 人工签收'),
      el('strong',signed?(decision[signed.decision] || signed.decision):'待签收'));
    if(signed) receipt.append(el('span',signed.reviewer),ExecutionTrace.stamp(signed.time),el('p',signed.note));
    parts.push(receipt);return parts;
  }
  function open(bundle,facts,scope=null,invalid=false) {
    if(!bundle || !facts.length && !invalid || active?.open) return;
    const id=bundle.report.case_id,rev=bundle.rev,basis=bundle.sha256;
    const d=el('dialog','','quality-report-dialog field-history-dialog');d.id='field-history-dialog';
    const title=el('h2','字段更正记录 · R'+rev);title.id='field-history-title';
    d.setAttribute('aria-labelledby',title.id);
    const exit=action('关闭',close);exit.setAttribute('aria-label','关闭字段更正记录');
    const select=el('select');select.setAttribute('aria-label','选择更正字段');
    const labels=facts.map(f=>(f.label || f.field)+' · '+f.name+' 第 '+f.page+' 页');
    const counts=new Map();for(const label of labels) counts.set(label,(counts.get(label) || 0)+1);
    for(const [i,f] of facts.entries()) {
      const suffix=counts.get(labels[i])===1?'':f.source_line?.number?' · 原文第 '+f.source_line.number+' 行':' · 记录 '+(i+1);
      select.add(new Option(labels[i]+suffix,f.id));
    }
    const status=el('p','','quality-report-status');status.setAttribute('role','status');
    const content=box('quality-report-reader field-history-body');content.tabIndex=0;content.setAttribute('role','region');content.setAttribute('aria-label','字段旧值、更正与检查');
    const picker=facts.length>1?select:el('span',labels[0] || '');
    const bar=box('field-history-location',picker);
    const scopeLabel=el('span'),scopeButton=action('',()=>{selectedScope=selectedScope?null:scope;load();},'text-button');
    const scopeBar=box('field-history-scope',scopeLabel,scopeButton);scopeBar.hidden=true;
    d.append(box('quality-report-head',title,exit));
    if(!invalid) d.append(bar,scopeBar);
    d.append(status,content);
    let controller,selectedScope=scope;
    async function load() {
      controller?.abort();controller=new AbortController();
      const request=controller,ref=select.value;
      delete d.dataset.historyFact;delete d.dataset.historyScope;
      scopeButton.disabled=true;content.replaceChildren();status.textContent='正在核对底稿与更正记录…';
      try {
        if(invalid) throw Error('字段链接与所选底稿版本或摘要不一致。');
        const query=new URLSearchParams({fact:ref,basis});
        if(selectedScope!==null) query.set('scope',selectedScope);
        const data=await api(Team.cases()+'/'+id+'/reports/'+rev+'/field-history?'+query,{signal:request.signal});
        if(!d.open || request!==controller) return;
        if(data.case_id!==id || data.edition.rev!==rev || data.edition.sha256!==basis || data.reading.id!==ref ||
            (data.scope?.key ?? null)!==selectedScope) throw Error('收到的字段记录与所选底稿或费用范围不一致。');
        content.replaceChildren(...display(data));content.scrollTop=0;status.textContent='';
        Object.assign(d.dataset,{historyFact:ref,historyBasis:basis,historyRev:String(rev)});
        if(data.scope) d.dataset.historyScope=data.scope.key;
        if(scope) {
          scopeLabel.textContent=data.scope?.label || '整笔付款';
          scopeButton.textContent=selectedScope?'查看整笔关联':scope.startsWith('payment/expense/')?'返回本费用':'返回本收款行';
          scopeButton.disabled=false;scopeBar.hidden=false;
        }
      } catch(error) {
        if(d.open && request===controller) {
          scopeBar.hidden=true;status.replaceChildren(el('span',error.message));
          if(!invalid) status.append(action('重试',load,'text-button'));
        }
      }
    }
    select.onchange=load;
    d.addEventListener('close',()=>{controller?.abort();d.remove();if(active===d) active=null;},{once:true});
    document.body.append(d);active=d;d.showModal();load();
  }
  function button(bundle,facts,label,scope=null) {
    const b=action(label,()=>open(bundle,facts,scope),'text-button field-history-open');
    b.dataset.fieldHistory=facts.length===1?facts[0].id:'all';
    b.setAttribute('aria-haspopup','dialog');return b;
  }
  function follow(bundle,again=false) {
    const params=Team.route().params;
    if(!['field_history','history_basis','history_scope'].some(k=>params.has(k))) {followed=null;return;}
    const where=location.hash;
    if(!again && followed===where) return;
    followed=where;
    const ref=params.get('field_history'),f=bundle.report.graph.facts.find(f=>f.id===ref);
    const valid=f && params.get('rev')===String(bundle.rev) && params.get('history_basis')===bundle.sha256 &&
      [...params.keys()].every(k=>['rev','field_history','history_basis','history_scope'].includes(k) && params.getAll(k).length===1);
    open(bundle,valid?[f]:[],params.get('history_scope'),!valid);
  }
  return {button,follow,reset};
})();
