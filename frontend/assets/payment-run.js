// Follow one requested payment edition until the worker publishes its immutable report.
const PaymentRun=(()=>{
  const stages=['prepare','extract','graph','controls','expert'];
  const shortNames=['分页','解析','建图','规则','专家'];
  const active=detail=>!!detail?.payment_request && ['queued','running','failed'].includes(detail.status);

  function parameters(target,row,fee,event) {
    const params=new URLSearchParams({run:target});
    if(row) params.set('payrow',row);
    if(fee) params.set('run_fee',fee);
    if(event) params.set('run_event',event);
    return params;
  }
  function read(detail,params) {
    if(!['run','run_fee','run_event'].some(key=>params.has(key))) return null;
    const target=Number(params.get('run')),row=params.get('payrow'),feeKey=params.get('run_fee');
    const request=detail.payment_request,lineNumber=params.get('expense_line');
    const line=lineNumber && request?.expense_lines?.[Number(lineNumber)-1];
    const recipient=row && request?.recipients[Number(row)-1];
    const feeNumber=feeKey && Number(feeKey.split('/').at(-1));
    const fee=feeNumber && recipient?.expenses?.[feeNumber-1];
    const sequence=params.get('run_event');
    const event=sequence && detail.events.find(item=>String(item.seq)===sequence && item.run?.target===target);
    if(!request || detail.can_review===false || !/^[1-9]\d{0,8}$/.test(params.get('run')) ||
       target>detail.rev && !(active(detail) && target===detail.rev+1) ||
       [...params.keys()].some(k=>!['run','payrow','run_fee','run_event','expense_line'].includes(k) || params.getAll(k).length!==1) ||
       params.has('expense_line') && (!line || !/^(?:[1-9]\d?|100)$/.test(lineNumber) || row || params.has('run_event')) ||
       params.has('run_event') && !event ||
       params.has('payrow') && (!/^(?:[1-9]\d?|100)$/.test(row) || !recipient) ||
       params.has('run_fee') && (!fee || feeKey!=='payment/expense/'+row+'/'+feeNumber)) {
      throw Object.assign(new Error('无法定位这次付款质检及所选费用。'),{status:404});
    }
    return {target,row,feeKey,fee,recipient,event,lineNumber,line};
  }
  function issued(rev,row,fee) {
    const params=new URLSearchParams({rev});
    if(row) params.set('payrow',row);
    if(fee) {params.set('quality_tab','rules');params.set('quality_fee',fee);}
    return params;
  }
  function promote(detail,run) {
    const params=issued(run.target,run.row,run.feeKey);
    if(run.lineNumber) {params.set('expense_line',run.lineNumber);params.set('quality_tab','rules');}
    history.replaceState(history.state,'',Team.hash('case/'+detail.id+'?'+params));
    return params;
  }
  function follow(detail,row,fee) {
    if(!active(detail) || detail.can_review===false) return;
    const params=parameters(detail.rev+1,row,fee);
    state.pinned=0;state.tab='report';
    history.replaceState(history.state,'',Team.hash('case/'+detail.id+'?'+params));
    return refresh();
  }
  function failure(detail) {return detail.events?.findLast(e=>e.stage==='failed')?.seq;}
  function stageLabel(event) {
    if(event.stage==='failed') return statusName(event.run.stage)+'中断';
    return event.stage==='ready'?'底稿已出具':statusName(event.stage);
  }
  function mark(panel,detail,target,row,fee,event) {
    Object.assign(panel.dataset,{caseId:detail.id,target,event:event?String(event.seq):'',payrow:row || '',fee:fee || ''});
  }
  function pagePoint(detail) {
    const route=Team.route();
    if(!detail?.payment_request || route.page!=='case/'+detail.id || !route.params.has('run_event')) return null;
    const event=read(detail,route.params).event,snapshot=event.run;
    return snapshot.page && snapshot.document_sha256 && snapshot.page_sha256?
      {doc:snapshot.doc,page:snapshot.page,seq:event.seq,ref:snapshot.doc+'/p'+snapshot.page}:null;
  }
  function observation(detail,run) {
    const {event,target,row,feeKey,recipient,fee}=run,snapshot=event.run;
    const panel=el('section','','run-observation');panel.setAttribute('aria-label','走查时的质检执行记录');
    mark(panel,detail,target,row,feeKey,event);
    const when=el('time',time(event.time));when.dateTime=event.time;when.title=event.time;
    panel.append(box('run-header',el('span','R'+target,'run-edition'),el('strong',stageLabel(event)),when),
      el('small','整笔执行记录 #'+event.seq+' · '+snapshot.percent+'%'),el('p',event.message));
    const doc=detail.documents.find(d=>d.id===snapshot.doc);
    if(doc) {
      const label=[doc.name,snapshot.page?'第 '+snapshot.page+' 页':'',PageProgress.operations[snapshot.operation]].filter(Boolean).join(' · ');
      if(snapshot.page && snapshot.document_sha256 && snapshot.page_sha256) {
        const source=link(label,Team.cases()+'/'+detail.id+'/documents/'+doc.id+'/pages/'+snapshot.page+'?run_event='+event.seq,'source-jump');
        source.target='_blank';source.rel='noopener';panel.append(source);
      } else panel.append(el('small',label));
    }
    if(recipient) panel.append(el('small','所选'+(fee?'费用':'收款行')+' · '+[recipient.name,fee?.description].filter(Boolean).join(' · ')));
    panel.append(Team.paperLink(target<=detail.rev?'查看 R'+target+' 质检结果':'回到实时进度',detail.id,'source-jump',parameters(target,row,feeKey)));
    return panel;
  }
  function executionHistory(detail,target,row,fee) {
    const events=detail.events.filter(e=>e.run?.target===target).reverse();
    if(!events.length) return null;
    const interruptions=events.filter(e=>e.stage==='failed').length;
    const panel=lazyFold('本版执行记录 · '+events.length+' 条'+(interruptions?' · 中断 '+interruptions+' 次':''),()=>{
      const list=el('ol'),more=action('更早记录',append,'text-button');
      let offset=0;
      function append() {
        for(const event of events.slice(offset,offset+6)) {
          const item=el('li'),label=stageLabel(event)+' · '+event.run.percent+'%';
          item.append(Team.paperLink(label,detail.id,'source-jump',parameters(target,row,fee,event.seq)),el('time',time(event.time)));
          item.lastChild.dateTime=event.time;list.append(item);
        }
        offset+=6;more.hidden=offset>=events.length;
      }
      append();return [list,more];
    });
    panel.className='run-history';return panel;
  }
  function feedback(owner,element) {
    const host=$('#chat-inspection'),detail=state.detail;
    if(!host || host.hidden || !detail?.can_review) return null;
    const explicit=element?.closest('.run-observation,.payment-run');
    let panel=explicit;
    if(!panel && !element && owner?.id==='page-dialog') {
      const point=pagePoint(detail),page=owner.querySelector('[data-doc][data-page]');
      if(point && page?.dataset.doc===point.doc && Number(page.dataset.page)===point.page) panel=host.querySelector('.run-observation');
    }
    if(!panel && owner?.id==='checkpoint-dialog') panel=host.querySelector('.payment-run');
    if(!panel && !element && (owner?.id==='payment-chat-drawer' || !owner) && Team.route().params.has('run'))
      panel=host.querySelector('.run-observation,.payment-run');
    if(!panel || !host.contains(panel) || panel.dataset.caseId!==detail.id || !panel.dataset.event) return null;
    const {target,event,payrow,fee}=panel.dataset;
    const run=read(detail,parameters(target,payrow,fee,event));
    const label=['R'+target,stageLabel(run.event),run.fee?.description || run.recipient?.name,
      run.event.run.page?'第 '+run.event.run.page+' 页':''].filter(Boolean).join(' · ');
    return {screen:'case',case_id:detail.id,run:target,run_event:event,...(payrow?{payrow}:{}),...(fee?{run_fee:fee}:{}),
      target:[...label].slice(0,96).join('')};
  }
  async function retry(detail,button) {
    if(button.disabled || state.detail?.id!==detail.id || state.detail.status!=='failed') return;
    const event=failure(detail);
    button.disabled=true;
    try {
      await post(Team.cases()+'/'+detail.id+'/retry',event?{rev:detail.rev,failure:event}:{});
    } catch(error) {alertText(error);}
    finally {
      if(state.detail?.id===detail.id) await refresh();
      if(button.isConnected) button.disabled=false;
    }
  }

  function card(ctx) {
    const panel=el('section','','payment-run chat-progress');panel.setAttribute('aria-label','整笔付款质检进度');
    const title=el('h3'),percent=el('strong','','run-percent'),meter=el('progress');meter.max=100;
    title.setAttribute('aria-live','polite');
    const edition=el('span','','run-edition'),caption=el('p','','run-caption');
    const steps=el('ol','','run-stages');steps.setAttribute('aria-label','整笔付款执行阶段');
    stages.forEach((key,i)=>{const step=el('li',shortNames[i]);step.title=statusName(key);steps.append(step);});
    const scope=box('run-scope'),position=el('p','','run-position'),saved=el('small','','run-saved'),problem=el('p','','run-error');
    const files=action('逐页记录',()=>PageProgress.open(),'text-button');files.setAttribute('aria-haspopup','dialog');files.setAttribute('aria-controls','checkpoint-dialog');
    const again=action('从检查点重试',()=>retry(ctx.runDetail,again),'text-button');
    const alternate=box('run-alternate'),record=box('run-record-link');
    panel.append(box('run-header',edition,title,percent),caption,meter,steps,position,saved,problem,scope,box('run-actions',files,again,record,alternate));
    let lastLink,lastRecord;
    return {panel,update(detail,run) {
      ctx.runDetail=detail;
      const target=detail.rev+1,failed=detail.status==='failed',queued=detail.status==='queued';
      const progress=detail.page_progress,activity=progress?.activity;
      const original=activity && detail.documents.find(d=>d.id===activity.doc);
      const stage=stages.indexOf(detail.stage);
      const selection=run?.feeKey || (run?.lineNumber?'line/'+run.lineNumber:run?.row || '');
      Object.assign(panel.dataset,{target:String(target),status:detail.status,stage:detail.stage});
      edition.textContent='R'+target;
      const heading=failed?'质检中断':queued?'等待质检':statusName(detail.stage);
      if(title.textContent!==heading) title.textContent=heading;
      caption.textContent=ctx.bundle?'当前显示已出具的 R'+ctx.rev+' · R'+target+' 尚未出具':'整笔付款 · 本版结论待出具';
      percent.textContent=detail.progress+'%';meter.value=detail.progress;meter.setAttribute('aria-label',detail.rev?'重算进度':'质检进度');
      [...steps.children].forEach((node,i)=>{
        node.dataset.state=i<stage?'done':i===stage?(failed?'failed':'active'):'pending';
        if(i===stage) node.setAttribute('aria-current','step');else node.removeAttribute('aria-current');
      });
      const where=original?[original.name,activity.page?'第 '+activity.page+' 页':'',PageProgress.operations[activity.operation]].filter(Boolean).join(' · '):'';
      position.textContent=detail.waiting_for_database?'等待数据库写入':where || (!queued && !failed?detail.message:'');
      position.hidden=!position.textContent;
      const counts=progress?.counts;
      const parts=counts && counts.prepared?['已留存 '+counts.prepared+' 页原图',counts.read+' 页解析',counts.checked+' 页复检']:[];
      if(progress?.expert?.target_rev===target) parts.push('本版专家响应已保存');
      saved.textContent=parts.join(' · ');saved.hidden=!saved.textContent;
      problem.textContent=failed?detail.error || detail.message:'';problem.hidden=!problem.textContent;
      files.hidden=!progress;again.hidden=!failed || detail.can_review===false;
      if(!ctx.bundle && !scope.firstChild) scope.append(PaymentInspection.scopePicker(null,run?.row,run?.feeKey,key=>{
        if(key.startsWith('line/')) {PaymentRows.selectLine(Number(key.slice(5)));return;}
        const row=key.startsWith('payment/expense/')?key.split('/')[2]:key;
        follow(ctx.runDetail,row,key.includes('/')?key:null);
      },detail.payment_request));
      const select=scope.querySelector('select');if(select) select.value=selection;
      scope.hidden=!!ctx.bundle;
      const row=ctx.bundle?ctx.queue.source?.row || PaymentRows.scope()?.key:run?.row;
      const fee=ctx.bundle?PaymentInspection.expense(ctx.bundle,ctx.queue.source?.expense || ctx.queue.expense,row)?.fee.key:run?.feeKey;
      const current=detail.events.findLast(e=>e.run?.target===target);
      mark(panel,detail,target,row,fee,current);
      const location=current && parameters(target,row,fee,current.seq);
      if(location?.toString()!==lastRecord) {
        lastRecord=location?.toString();record.replaceChildren();
        if(location) record.append(Team.paperLink('此步记录',detail.id,'source-jump',location));
      }
      const other=ctx.bundle?parameters(target,row,fee):detail.rev?issued(detail.rev,row,fee):null;
      const link=other?.toString();
      if(link!==lastLink) {
        alternate.replaceChildren();lastLink=link;
        if(other) alternate.append(Team.paperLink(ctx.bundle?'跟进 R'+target:'查看已出具 R'+detail.rev,detail.id,'source-jump',other));
      }
      return panel;
    }};
  }
  return {active,parameters,read,issued,promote,follow,retry,card,observation,executionHistory,feedback,pagePoint};
})();
