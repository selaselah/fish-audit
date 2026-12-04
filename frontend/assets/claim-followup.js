// The two sides of a reimbursement return use the same saved expense and attachment locations.
const ClaimFollowup=(()=>{
  function locationFor(event) {
    const query=new URLSearchParams({v:event.version});
    if(event.line_no) query.set('row',event.line_no);
    const source=event.source;
    if(source) {
      query.set('source',source.document);
      for(const key of ['part','body_line','sheet','cell','page','page_sha256','region']) if(source[key]) query.set(key,source[key]);
      if(source.visual) query.set('receipt',event.version);
      if(source.members?.length) query.set('member_sha',source.members.at(-1).sha256);
    }
    return query;
  }
  function progress(data,href) {
    const history=data.history.filter(e=>e.version===data.view_version);
    const submit=history.find(e=>e.action==='submit' || e.action==='resubmit');
    const review=history.find(e=>e.action==='return' || e.action==='approve'),paid=history.find(e=>e.action==='pay');
    const panel=el('section','','claim-progress');panel.setAttribute('aria-label','本次报销进度');
    const steps=el('ol');
    function step(title,event,state) {
      const li=el('li');li.dataset.state=state;
      li.append(el('strong',title));
      if(event) {
        const when=el('time',time(event.at));when.dateTime=event.at;
        li.append(box('claim-step-by',el('span',event.person),when));
      }
      steps.append(li);return li;
    }
    step(submit?.action==='resubmit'?'员工已补交':'员工已提交',submit,'done');
    step(review?.action==='return'?'财务已退回':review?'财务已通过':'待财务审核',review,review?.action==='return'?'returned':review?'done':'current');
    if(review?.action==='return') {
      const next=data.history.find(e=>e.version===data.view_version+1 && e.action==='resubmit');
      const last=step(next?'员工已重新提交':'待员工补件',next,next?'done':'current');
      if(next) last.append(link('查看第 '+next.version+' 次提交',href(new URLSearchParams({v:next.version}))));
    } else step(paid?'财务已登记报销':review?'待付款登记':'付款登记',paid,paid?'done':review?'current':'later');
    panel.append(steps);
    if(paid?.note) panel.append(box('claim-payment-record',el('strong','付款登记说明'),el('span',paid.note)));
    return panel;
  }
  function returnLink(event,href,sourceLabel) {
    const text=event.source?sourceLabel(event.source):event.line_no?'原费用 '+event.line_no:'整份报销单';
    const a=link(text,href(locationFor(event)),'claim-return-ref');
    a.target='_blank';a.rel='noopener';a.dataset.returnVersion=String(event.version);
    return a;
  }
  function comparison(data,href,choose,money,sourceLabel,originalUrl) {
    const info=data.followup;if(!info) return null;
    const request=data.history.find(e=>e.version===info.previous_version && e.action==='return');
    const reply=data.history.find(e=>e.version===info.version && e.action==='resubmit');
    const panel=el('details','','panel claim-comparison');panel.dataset.scope=info.scope;
    panel.open=data.view_stage==='submitted';
    const title=el('summary');title.append(el('strong','补件对照'),el('span','第 '+info.previous_version+' 次 → 第 '+info.version+' 次'));
    panel.append(title);
    const prior=box('claim-follow-request',el('small',request.person+' · 财务退回'),el('p',request.note),returnLink(request,href,sourceLabel));
    const answer=box('claim-follow-answer',el('small',reply.person+' · 员工补交'));
    if(reply.note) answer.append(el('p',reply.note));
    panel.append(prior,answer);
    if(info.previous) {
      const was=info.previous,now=info.current;
      const line=el('p','','claim-follow-scope');
      if(now) {
        line.append(el('span','原费用 '+was.number+' → '),action('本次费用 '+now.number+' · '+now.description,()=>choose(now.number-1,true),'plain'));
        for(const key of info.changed_fields) {
          const label={description:'项目',spent_on:'发生日期',amount:'金额'}[key],format=key==='amount'?money:String;
          line.append(el('small',label+' '+format(was[key])+' → '+format(now[key])));
        }
      } else line.textContent='原费用 '+was.number+' · '+was.description+' · '+(info.scope==='removed'?'本次已移除':'本次未留存费用行对应关系');
      answer.append(line);
    } else answer.append(el('small','整份报销单'));
    const docs=new Map(data.documents.map(d=>[d.ref,d]));
    const names={uploaded:'本次新传',linked:'本次关联旧件',same_bytes:'与既有文件同内容',retained:'沿用',unlinked:'上版关联'};
    function file(item) {
      const doc=docs.get(item.ref),row=item.rows[0];
      const query=new URLSearchParams({v:item.version,row,source:item.ref});
      const open=item.version===info.version && doc.preview?action(doc.name,()=>choose(row-1,true,item.ref),'plain'):
        link(doc.name,doc.preview?href(query):originalUrl(doc.ref),'plain');
      if(open.tagName==='A') {open.target='_blank';open.rel='noopener';}
      const li=el('li');li.dataset.fileChange=item.kind;li.append(el('small',names[item.kind]),open);
      if(info.scope==='whole') li.append(el('small','费用 '+item.rows.join('、')));
      return li;
    }
    const changed=info.files.filter(f=>!['retained','unlinked'].includes(f.kind));
    if(changed.length) {const list=el('ul');list.append(...changed.map(file));answer.append(list);}
    const rest=info.files.filter(f=>['retained','unlinked'].includes(f.kind));
    if(rest.length) {
      const list=el('ul');list.append(...rest.map(file));
      answer.append(fold('沿用与上版凭证 · '+rest.length,list));
    }
    panel.append(fold('提交内容摘要',el('small','第 '+info.previous_version+' 次提交'),el('code',info.previous_sha256,'claim-digest'),
      el('small','第 '+info.version+' 次提交'),el('code',info.sha256,'claim-digest')));
    return panel;
  }
  return {locationFor,progress,comparison,returnLink};
})();
