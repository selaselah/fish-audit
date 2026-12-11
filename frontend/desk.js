function contractPreview(report, task) {
  if (task.profile!=='cn-contract-performance/v1' || report.case_id!==task.id || report.policy?.profile!==task.profile) return null;
  const findings=report.findings, graph=report.graph;
  const signing=findings.find(f=>f.rule==='H01'), acceptance=findings.find(f=>f.rule==='H02'), plan=findings.find(f=>f.rule==='H03');
  if (!signing || !acceptance || !plan) return null;
  function jump(f,label,cls='preview-finding',view) {
    const query=new URLSearchParams({rev:String(task.rev),...(view?{view}:{finding:f.id})});
    if (['payment-acceptance','signer-timing','payment-proof'].includes(view)) query.set('receipt',f.id);
    if (view==='payment-checks') query.set('stage',f.id);
    const node=Team.paperLink(label,task.id,cls,query);
    node.dataset.findingId=f.id;
    if (view!=='payment-acceptance') node.append(tag(f.status));
    node.append(glyph('arrows-angle-expand'));return node;
  }
  const panel=el('section','','preview-contract');
  panel.setAttribute('aria-label','合同履约速览');
  const receiptCheck=acceptance.inspection_coverage?jump(acceptance,'验收设备','preview-check','inspection'):jump(acceptance,'交付验收','preview-check');
  panel.append(box('preview-checks',jump(signing,'合同生效','preview-check'),receiptCheck));
  const payment=PerformanceIndex.groups(findings).find(g=>g.id==='payment');
  const summary=PerformanceIndex.count(payment);
  const paymentLink=Team.paperLink(summary,task.id,'scope-preview-link',
    new URLSearchParams({rev:String(task.rev),view:'payment-checks'}));
  paymentLink.setAttribute('aria-label','查看分期与付款检查，'+summary);
  paymentLink.append(glyph('arrows-angle-expand'));
  const header=box('preview-plan-head',box('scope-preview-heading',el('h3','分期与付款'),paymentLink),jump(plan,'条款完整性','preview-plan-jump'));
  panel.append(header);
  const phases=findings.filter(f=>f.rule==='H04' && f.stage), index=graphIndex(graph);
  if (!phases.length || phases.some(f=>!index.facts.has(f.stage.clause_ref) || !traceReferences(graph,f).includes(f.stage.clause_ref))) return panel;
  const stages=phases.map(f=>{
    const refs=traceReferences(graph,f);
    const related=findings.filter(r=>['H05','H06'].includes(r.rule) && PhaseEvidence.sameStage(f.stage,r.stage) && traceReferences(graph,r).includes(f.stage.clause_ref));
    const noted=f.contract_comments?.notes.some(n=>refs.includes(n)) || false;
    return {f,related,noted,status:PhaseEvidence.combined([f,...related])};
  });
  const content=el('div','','preview-phase-detail');
  const pick=stages.length>4?el('select'):box('preview-phase-tabs');
  if (pick.tagName==='SELECT') pick.setAttribute('aria-label','选择付款期次');
  else {pick.setAttribute('role','tablist');pick.setAttribute('aria-label','查看付款期次');content.setAttribute('role','tabpanel');}
  content.id='preview-selected-phase';
  function select(i) {
    const {f,related}=stages[i];
    if (pick.tagName==='SELECT') pick.selectedIndex=i;
    else {
      [...pick.children].forEach((tab,n)=>{tab.tabIndex=n===i?0:-1;tab.setAttribute('aria-selected',String(n===i));});
      content.setAttribute('aria-labelledby',pick.children[i].id);
    }
    const payments=related.filter(r=>r.rule==='H05');
    content.replaceChildren(f.advance_guarantee?jump(f,'预付款保函','preview-finding','payment-checks'):jump(f,'付款条件'));
    for (const r of related) {
      const bank=payments.length>1 && r.rule==='H05' && traceReferences(graph,r).map(ref=>index.facts.get(ref)).find(v=>v?.field==='bank_receipt');
      if (r.execution_basis) content.append(jump(r,'核对扣款凭证','preview-finding','payment-proof'));
      else if (r.advance_guarantee) {
        const label=r.advance_guarantee.period?'付款日与保函期间':'签收与付款日';
        content.append(jump(r,(payments.length>1?AdvanceGuarantee.receiptName(r,report)+' · ':'')+label,'preview-finding','payment-checks'));
      }
      else if (r.signer_timing) content.append(jump(r,bank?.name || '签认与付款日','preview-finding','signer-timing'));
      else content.append(jump(r,r.rule==='H06'?'本期回单合计':bank?.name || '实付时点'));
    }
    const referenced=payments.filter(r=>r.payment_acceptance);
    if (referenced.length) content.append(jump(referenced.find(r=>r.payment_acceptance.state==='other_batch') || referenced[0],
      '核对验收单号','preview-finding','payment-acceptance'));
    if (!payments.length) content.append(el('span','本期未关联回单','preview-no-receipt'));
  }
  stages.forEach(({f},i)=>{
    const {name,share}=f.stage, percent=share?share+'%':'比例待核';
    if (pick.tagName==='SELECT') {pick.append(el('option',name+' · '+percent));return;}
    const tab=action('',()=>select(i),'preview-phase-tab');
    tab.id='preview-phase-'+i;tab.setAttribute('role','tab');tab.setAttribute('aria-controls',content.id);
    tab.append(el('span',name),el('strong',percent));pick.append(tab);
    tab.addEventListener('keydown',event=>{
      const target={ArrowRight:(i+1)%stages.length,ArrowLeft:(i+stages.length-1)%stages.length,Home:0,End:stages.length-1}[event.key];
      if (target!==undefined) {event.preventDefault();select(target);pick.children[target].focus();}
    });
  });
  if (pick.tagName==='SELECT') pick.addEventListener('change',()=>select(pick.selectedIndex));
  const priority=PhaseEvidence.combined(stages), attention=stages.findIndex(s=>s.status===priority && s.noted);
  const receipt=stages.findIndex(s=>s.status===priority && s.related.some(r=>r.rule==='H05'));
  select(attention>=0?attention:receipt>=0?receipt:Math.max(0,stages.findIndex(s=>s.status===priority)));
  panel.append(pick,content); return panel;
}

const Desk = {
  page: 1, libraryPage: 1, search: '', status: 'verified', fingerprint: '', debounce: 0,
  previewRequest: null, previewSequence:[], view:'list', verdict:'', lane:'', queryKey:'',
  laneLabels:{reject:'建议不通过',review:'需要人工校验',pass:'建议通过',pending:'尚无建议'},
  order:'updated', direction:'desc', routeKey:null,
  columnOrders:{title:['名称正序','名称倒序'],status:['处理中优先','已通过优先'],verdict:['建议不通过优先','建议通过优先'],time:['从早到晚','从晚到早']},
  tenantPath(resource) { return Team.apiPath('/'+resource); },
  reset() {
    this.page = 1; this.libraryPage = 1; this.search = ''; this.status = 'verified'; this.fingerprint = '';
    this.verdict=''; this.lane=''; this.queryKey=''; this.routeKey=null;this.peekRoute='';
    clearTimeout(this.debounce);
    state.filter = 'all';
    $('#desk-object').value='finance';
    for (const id of ['case-search','library-query','desk-profile']) $('#'+id).value = '';
    $('#desk-sort').value='updated'; $('#library-status').value='verified';
    for (const col of document.querySelectorAll('#task-list-head details[open]')) col.open=false;
    if ($('#case-preview').open) $('#case-preview').close();
    for (const id of ['library-results','library-pager','desk-pager','case-list']) $('#'+id).replaceChildren();
    for (const n of document.querySelectorAll('[data-metric] strong')) n.textContent = '—';
    $('#queue-count').textContent = '';
    $('#queue-title').textContent = '任务台账';
    $('#desk-announcement').textContent='';
  },
  pager(id, data, go, unit) {
    const parent = $('#'+id); parent.replaceChildren();
    if (!data.total) return;
    parent.append(el('span','共 '+data.total+' '+unit,'small'));
    if (data.pages > 1) {
      const prev = action('上一页', ()=>go(data.page-1),'page-button');
      const next = action('下一页', ()=>go(data.page+1),'page-button');
      prev.disabled = data.page === 1; next.disabled = data.page === data.pages;
      parent.append(box('flow',prev,el('span',data.page+' / '+data.pages,'mono'),next));
    }
  },
  filter(status) {
    this.changeQuery({queue:status==='all'?'':status});
  },
  setView(view, verdict) {
    this.view=view;
    try { localStorage.setItem('fish-audit-desk-view',view); } catch {}
    this.changeQuery(verdict===undefined?{}:{verdict});
  },
  renderBoard(data) {
    const list=$('#case-list');
    if (!data.total) {
      list.replaceChildren(el('p',this.emptyMessage(),'empty'));
      return;
    }
    const lanes=Object.keys(this.laneLabels).filter(id=>(!this.verdict || this.verdict===id) && (id!=='pending' || data.lanes[id].total))
      .map(id=>[id,data.lanes[id]]);
    if (!lanes.some(([id])=>id===this.lane)) this.lane=lanes.find(([,lane])=>lane.total)[0];
    const selector=box('lane-selector'), board=box('verdict-board');
    selector.setAttribute('role','group'); selector.setAttribute('aria-label','选择审核建议');
    const selectLane=id=>{
      this.lane=id;
      for (const b of selector.children) b.setAttribute('aria-pressed',String(b.dataset.laneChoice===id));
      for (const col of board.children) col.classList.toggle('selected-lane',col.dataset.lane===id);
    };
    for (const [id,lane] of lanes) {
      const label=this.laneLabels[id];
      const count=lane.total.toLocaleString('zh-CN');
      const choice=action('',()=>selectLane(id),'lane-choice');
      choice.dataset.laneChoice=id; choice.setAttribute('aria-controls','lane-'+id);
      choice.append(el('span',label),el('strong',count)); selector.append(choice);
      const col=el('section','','verdict-lane'); col.id='lane-'+id; col.dataset.lane=id;
      const heading=el('h3',label); heading.id='lane-title-'+id; col.setAttribute('aria-labelledby',heading.id);
      col.append(box('lane-heading',glyph(({reject:'exclamation-diamond',review:'eye',pass:'shield-check',pending:'clock-history'})[id]),heading,el('strong',count)));
      for (const row of lane.cases) {
        const {title,training}=caseName(row,true);
        const meta=el('small',[training?'合成演练':'',row.rev?'R'+row.rev:'',profileName(row.profile)].filter(Boolean).join(' · '),'card-meta');
        const card=el('article','','audit-card');
        const stamp=el('small',[training?'演练':'',row.rev?'R'+row.rev:''].filter(Boolean).join(' · '),'card-edition');
        card.append(meta,title);
        if (row.payer) card.append(el('span',row.payer+' · ¥'+PaymentApplication.display(PaymentApplication.cents(row.payment_total))+' · '+row.recipient_count+' 行收款','payment-card-summary'));
        if (['queued','running'].includes(row.status)) {
          const progress=el('progress'); progress.max=100; progress.value=row.progress;
          progress.setAttribute('aria-label',statusName(row.stage)+' '+row.progress+'%');
          card.append(box('card-progress',el('span',statusName(row.stage)+' · '+row.progress+'%'),progress));
        } else if (row.issues || row.risks || row.missing) {
          const signals=box('card-signals');
          for (const [num,word,kind] of [[row.issues,'问题','issue'],[row.risks,'风险','risk'],[row.missing,'证据不足','missing']]) {
            if (num) signals.append(el('span',num+' '+word,kind));
          }
          card.append(signals);
        }
        const files=el('span',row.files+' 份','card-files'); files.prepend(glyph('paperclip'));
        card.append(box('card-foot',caseStatus(row),stamp,files,peekButton(row,lane.cases))); col.append(card);
      }
      if (!lane.cases.length) col.append(el('p','暂无任务','lane-empty'));
      if (lane.total>lane.cases.length) {
        const more=action('查看全部 '+count+' 项',()=>{ this.setView('list',id); $('#case-search').focus(); },'lane-more');
        more.setAttribute('aria-label',more.textContent+'，'+label); more.dataset.moreLane=id; col.append(more);
      }
      board.append(col);
    }
    selectLane(this.lane);
    list.replaceChildren(selector,board);
  },
  changeQuery(changes,debounce=false) {
    const params=Team.route().params;
    if (!Object.hasOwn(changes,'page')) params.delete('page');
    for (const [key,value] of Object.entries(changes)) {
      if (value) params.set(key,value); else params.delete(key);
    }
    history.replaceState(history.state,'',Team.hash((Team.route().page==='my-payments'?'my-payments':'desk')+(params.size?'?'+params:'')));
    clearTimeout(this.debounce);
    if (debounce) this.debounce=setTimeout(refresh,180); else refresh();
  },
  orderBy(key,dir) {
    const time=$('#desk-sort').value, field=key==='time'?time:key;
    this.changeQuery({sort:field==='updated'?'':field,dir:dir===(key==='time'?'desc':'asc')?'':dir,
      time:key!=='time' && time==='created'?'created':''});
  },
  emptyMessage() {
    if ($('#case-search').value || $('#task-list-head [data-filtered="true"]')) return '当前筛选条件下没有记录。';
    if (Team.paymentEmployee()) return '还没有提交过付款申请，点击上方「新建付款申请」发起。';
    return $('#desk-object').value==='legacy'?'尚无历史资料底稿。':'尚未收到审核任务。';
  },
  syncColumns(route) {
    if (route.toString()===this.routeKey) return;
    this.routeKey=route.toString();
    this.page=/^[1-9]\d{0,6}$/.test(route.get('page'))?Number(route.get('page')):1;
    this.order=['title','status','verdict','created','updated'].includes(route.get('sort'))?route.get('sort'):'updated';
    const timed=['created','updated'].includes(this.order);
    this.direction=['asc','desc'].includes(route.get('dir'))?route.get('dir'):timed?'desc':'asc';
    for (const [id,key,fallback] of [['desk-object','object','finance'],['desk-profile','profile',''],['desk-status','queue','all'],['desk-verdict','verdict','']]) {
      const input=$('#'+id), value=route.get(key);
      input.value=[...input.options].some(o=>o.value===value)?value:fallback;
    }
    for (const [id,key] of [['case-search','q'],['desk-title','title']]) {
      const input=$('#'+id), value=(route.get(key) || '').slice(0,100);
      if (input.value!==value) input.value=value;
    }
    $('#desk-sort').value=timed?this.order:route.get('time')==='created'?'created':'updated';
    this.dateRange={};
    for (const key of ['from','to']) {
      const input=$('#desk-'+key), value=route.get(key) || '';
      input.value=/^\d{4}-\d{2}-\d{2}$/.test(value)?value:'';
      if (input.value) this.dateRange[key]=input.value;
    }
    if (this.dateRange.from>this.dateRange.to) {this.dateRange={};$('#desk-from').value='';$('#desk-to').value='';}
    $('#desk-to').min=$('#desk-from').value;$('#desk-from').max=$('#desk-to').value;
    state.filter=$('#desk-status').value;this.verdict=$('#desk-verdict').value;
    const active={title:$('#desk-title').value || $('#desk-profile').value || $('#desk-object').value!=='finance',
      status:state.filter!=='all',verdict:this.verdict,time:Object.keys(this.dateRange).length};
    for (const col of document.querySelectorAll('[data-column]')) {
      const key=col.dataset.column, sorted=key==='time'?timed:key===this.order;
      col.dataset.filtered=String(!!active[key]);
      col.dataset.order=sorted?this.direction:'';
      const head=col.querySelector('summary');
      if (key==='time') head.querySelector('span').textContent=$('#desk-sort').selectedOptions[0].textContent;
      head.setAttribute('aria-label',[head.querySelector('span').textContent,'排序与筛选',sorted?this.columnOrders[key][Number(this.direction==='desc')]:'',active[key]?'已筛选':''].filter(Boolean).join('，'));
      for (const b of col.querySelectorAll('[data-direction]')) b.setAttribute('aria-pressed',String(sorted && b.dataset.direction===this.direction));
      col.querySelector('.column-clear').hidden=!active[key];
    }
  },
  movePreview(step) {
    const index=this.previewSequence.findIndex(r=>r.id===$('#case-preview').dataset.caseId);
    if (index<0 || !this.previewSequence[index+step]) return;
    const row=this.previewSequence[index+step], params=Team.route().params;
    if (params.has('peek')) {
      this.peekRoute=row.id;params.set('peek',row.id);
      history.replaceState(history.state,'',Team.hash((Team.route().page==='my-payments'?'my-payments':'desk')+'?'+params));
    }
    this.peek(row);
  },
  async peek(row,sequence) {
    const dialog = $('#case-preview');
    const content = $('#preview-body');
    const footer = $('#preview-action');
    this.previewRequest?.abort();
    const request = new AbortController();
    this.previewRequest = request;
    const path = Team.cases()+'/'+row.id;
    const current = () => !request.signal.aborted && dialog.open && path===Team.cases()+'/'+row.id;
    if (sequence) this.previewSequence=sequence.map(r=>({id:r.id,title:r.title}));
    const position=this.previewSequence.findIndex(r=>r.id===row.id);
    const pager=$('#preview-pager'),prev=$('#preview-prev'),next=$('#preview-next');
    pager.hidden=this.previewSequence.length<2 || position<0;
    prev.disabled=position<=0;next.disabled=position<0 || position===this.previewSequence.length-1;
    $('#preview-position').value=(position+1)+' / '+this.previewSequence.length;
    if (document.activeElement===prev && prev.disabled && !next.disabled) next.focus();
    if (document.activeElement===next && next.disabled && !prev.disabled) prev.focus();
    dialog.dataset.caseId = row.id;
    $('#preview-title').textContent = row.title;
    content.replaceChildren(el('p','正在读取任务…','muted'));
    footer.replaceChildren();content.scrollTop=0;
    if (!dialog.open) dialog.showModal();
    try {
      let task = await api(path,{signal:request.signal});
      if (!current()) return;
      $('#preview-title').textContent=task.title;
      const open = Team.paperLink('打开任务',task.id,'button preview-open');
      footer.replaceChildren(open);
      const meta = box('preview-meta',caseStatus(task),el('span',profileName(task.profile)),el('span',time(task.updated)));
      const files = el('ul','','preview-files');
      const pageCounts = new Map();
      for (const doc of task.documents) {
        const pages=el('small');
        pageCounts.set(doc.id,pages);
        const file=el('li');
        file.append(glyph('file-earmark-text'),el('span',doc.name),pages); files.append(file);
      }
      function updatePages() {
        for (const doc of task.documents) {
          const count=doc.pages ? doc.pages+' 页' : '待分页';
          const label=pageCounts.get(doc.id);
          if (label && label.textContent!==count) label.textContent=count;
        }
      }
      updatePages();
      const sources = box('preview-section',el('h3','原始资料 · '+task.documents.length+' 份'),files);
      content.replaceChildren(meta,sources);
      if (task.payment_request) content.insertBefore(PaymentApplication.summary(task.payment_request),sources);
      const processing = () => ['queued','running'].includes(task.status);
      if (processing()) {
        const meter=el('progress'); meter.max=100; meter.setAttribute('aria-label','审核任务进度');
        const heading=el('h3'), message=el('p','','muted');
        const progress=box('preview-section',heading,meter,message);
        content.insertBefore(progress,sources);
        while (processing()) {
          const text=statusName(task.stage)+' · '+task.progress+'%';
          if (heading.textContent!==text) heading.textContent=text;
          if (message.textContent!==task.message) message.textContent=task.message;
          if (!meter.hasAttribute('value') || meter.value!==task.progress) meter.value=task.progress;
          await new Promise(resolve=>setTimeout(resolve,1600));
          if (!current()) return;
          task=await api(path,{signal:request.signal});
          if (!current()) return;
          updatePages();
          if (meta.firstChild.dataset.state!==task.status) meta.firstChild.replaceWith(caseStatus(task));
          const updated=time(task.updated);
          if (meta.lastChild.textContent!==updated) meta.lastChild.textContent=updated;
        }
        progress.remove();
      }
      if (!(task.can_review && task.rev>0)) {
        content.insertBefore(el('p',task.message,'muted'),sources); return;
      }
      const pinned=Team.paperLink('打开 R'+task.rev+' 底稿',task.id,'button preview-open',new URLSearchParams({rev:String(task.rev)}));
      const hadFocus=document.activeElement===open;
      footer.replaceChildren(pinned);
      if (hadFocus) pinned.focus();
      const loading=el('p','正在读取 R'+task.rev+' 审核建议…','muted');
      content.insertBefore(loading,sources);
      const {report} = await api(path+'/reports/'+task.rev,{signal:request.signal});
      if (!current()) return;
      loading.remove();
      const verdict=box('preview-verdict',tag(report.result.verdict));
      appendHumanReview(verdict,report.result,'small');
      const result=box('preview-section',el('h3','审核建议'),verdict);
      const signed=task.decisions.find(d=>d.rev===task.rev);
      if (signed) result.append(el('p','人工决定 · '+statusName(signed.decision),'small'));
      const priorities=priorityFindings(report.findings);
      const contract=contractPreview(report,task);
      let list=result;
      if (contract) {
        result.append(contract);
        if (priorities.length) {
          list=el('details','','preview-other');
          list.append(el('summary','优先核对 · '+Math.min(3,priorities.length)+' 项'));result.append(list);
        }
        const documents=el('details','','preview-other');
        documents.append(el('summary','原始资料 · '+task.documents.length+' 份'),files);
        sources.replaceChildren(documents);
      }
      for (const item of priorities.slice(0,3)) {
        const label=(item.stage?item.stage.name+' · ':'')+(item.execution_basis?'核对扣款凭证':item.title);
        const params=item.execution_basis?{view:'payment-proof',receipt:item.id}:{finding:item.id};
        const target=Team.paperLink(label,task.id,'preview-finding',new URLSearchParams({rev:String(task.rev),...params}));
        target.append(tag(item.status)); list.append(target);
      }
      content.insertBefore(result,sources);
    } catch (error) {
      if (!current()) return;
      const message=el('p',error.message,'note'); message.setAttribute('role','alert');
      content.replaceChildren(message);
      if ([401,403,404].includes(error.status)) footer.replaceChildren();
    }
  },
  async load(epoch) {
    const route=Team.route().params;
    this.syncColumns(route);
    const view=Team.paymentEmployee() ? 'list' : this.view;
    const params = new URLSearchParams({q:$('#case-search').value.trim(),title:$('#desk-title').value.trim(),profile:$('#desk-profile').value,
      sort:this.order,dir:this.direction,time:$('#desk-sort').value,...this.dateRange,page:String(this.page),
      status:state.filter,object:$('#desk-object').value,verdict:this.verdict,view});
    const path=this.tenantPath('inbox')+'?'+params;
    if (path!==this.queryKey) {
      this.queryKey=path; this.fingerprint='';
      this.lane='';
      $('#case-list').replaceChildren(el('p','正在读取任务…','empty'));
      $('#desk-pager').replaceChildren();
    }
    const data = await api(path);
    if (epoch !== state.epoch) return;
    const requested=Team.route().params.get('peek');
    if (requested && /^[a-f0-9]{32}$/.test(requested) && (this.peekRoute!==requested || !$('#case-preview').open)
        && !document.querySelector('dialog[open]:not(#case-preview)')) {
      this.peekRoute=requested;
      const sequence=(data.cases || Object.values(data.lanes).flatMap(lane=>lane.cases)).filter(row=>row.task_kind!=='reimbursement');
      const row=sequence.find(r=>r.id===requested);
      this.peek(row || {id:requested,title:'任务速览'},row?sequence:[]);
    }
    const fingerprint = params + JSON.stringify(data);
    if (this.fingerprint === fingerprint) return;
    this.fingerprint = fingerprint; this.page = data.page || 1; state.cases = data.cases || [];
    for (const button of document.querySelectorAll('[data-metric]')) {
      const key = button.dataset.metric;
      button.querySelector('strong').textContent = data.counts[key].toLocaleString('zh-CN');
      button.setAttribute('aria-pressed', String(state.filter===key));
    }
    const active = document.querySelector('[data-filter="'+state.filter+'"] span');
    $('#queue-title').textContent = state.filter === 'all' ? (view==='board'?'AI 审核建议':'任务台账') : active.textContent;
    $('#queue-count').textContent = data.total.toLocaleString('zh-CN')+' 项';
    $('#desk-display').hidden=Team.paymentEmployee();
    $('#desk-density-label').hidden=view!=='board';
    for (const b of $('#desk-views').children) b.setAttribute('aria-pressed',String(b.dataset.deskView===view));
    const focus=document.activeElement;
    const focused=['previewCase','caseId','laneChoice','moreLane'].find(k=>focus?.dataset[k]);
    $('#task-list-head').dataset.view=view;
    if (view==='board') this.renderBoard(data); else renderList();
    if (focused && !focus.isConnected) {
      const restored=[...$('#case-list').querySelectorAll('a,button')].find(n=>n.dataset[focused]===focus.dataset[focused]);
      (restored || $('#case-search')).focus({preventScroll:true});
    }
    if (view==='list') this.pager('desk-pager',data,page=>this.changeQuery({page:page===1?'':page}),'项任务');
    else $('#desk-pager').replaceChildren();
    const message=$('#queue-title').textContent+'，'+data.total+' 项任务';
    if ($('#desk-announcement').textContent!==message) $('#desk-announcement').textContent=message;
  },
  async library(epoch) {
    const results = $('#library-results');
    if (!this.search) {
      results.replaceChildren(el('p','输入关键词，在当前工作区各任务的最新底稿中查找引文。','empty'));
      $('#library-pager').replaceChildren(); return;
    }
    const params = new URLSearchParams({q:this.search, status:this.status, page:String(this.libraryPage)});
    const data = await api(this.tenantPath('evidence')+'?'+params);
    if (epoch !== state.epoch) return;
    this.libraryPage = data.page;
    const nodes = data.hits.map(hit=>{
      const params = new URLSearchParams({rev:String(hit.rev),fact:hit.fact});
      return box('evidence-hit', box('panel-head',el('strong',hit.label+' · '+hit.value),tag(hit.status)),
        el('blockquote',hit.quote),box('hit-foot',el('small',hit.title+' · R'+hit.rev,'small'),
        Team.paperLink(hit.name+' · 第 '+hit.page+' 页',hit.case_id,'source-jump',params)));
    });
    if (!nodes.length) nodes.push(el('p','当前范围没有匹配引文。可调整关键词或核验状态。','empty'));
    results.replaceChildren(...nodes);
    this.pager('library-pager',data,page=>{this.libraryPage=page; refresh();},'条引文');
  },
  bind() {
    try { if (localStorage.getItem('fish-audit-desk-view')==='board') this.view='board'; } catch {}
    const density=$('#desk-density'), list=$('#case-list');
    try { density.checked=localStorage.getItem('fish-audit-card-details')==='expanded'; } catch {}
    const showDetails=()=>list.dataset.density=density.checked?'expanded':'compact';
    showDetails();
    density.addEventListener('change',()=>{
      showDetails();
      try { localStorage.setItem('fish-audit-card-details',list.dataset.density); } catch {}
    });
    for (const b of $('#desk-views').children) b.addEventListener('click',()=>this.setView(b.dataset.deskView));
    const icons = {all:'inboxes',processing:'clock-history',pending_review:'clipboard-check',
      returned:'exclamation-diamond',approved:'shield-check'};
    for (const button of document.querySelectorAll('[data-metric]')) button.querySelector('span').prepend(glyph(icons[button.dataset.metric]));
    const head=$('#task-list-head'), clear={title:{title:'',object:'',profile:''},status:{queue:''},verdict:{verdict:''},time:{from:'',to:''}};
    function closeColumn(col) {col.open=false;col.querySelector('summary').focus({preventScroll:true});}
    for (const col of head.querySelectorAll('[data-column]')) {
      const key=col.dataset.column, panel=col.querySelector('.column-panel');
      const orders=box('column-orders');orders.setAttribute('role','group');orders.setAttribute('aria-label','排序方向');
      for (const [index,dir] of ['asc','desc'].entries()) {
        const button=action(this.columnOrders[key][index],()=>{this.orderBy(key,dir);closeColumn(col);});
        button.dataset.direction=dir;orders.append(button);
      }
      panel.prepend(orders);
      panel.append(action('清除本列筛选',()=>{this.changeQuery(clear[key]);closeColumn(col);},'column-clear'));
    }
    for (const [id,key,base] of [['desk-object','object','finance'],['desk-profile','profile',''],['desk-status','queue','all'],['desk-verdict','verdict','']]) {
      $('#'+id).addEventListener('change',e=>this.changeQuery({[key]:e.target.value===base?'':e.target.value}));
    }
    $('#desk-sort').addEventListener('change',()=>this.orderBy('time',['created','updated'].includes(this.order)?this.direction:'desc'));
    $('#desk-from').addEventListener('input',()=>{$('#desk-to').min=$('#desk-from').value;});
    $('#desk-to').addEventListener('input',()=>{$('#desk-from').max=$('#desk-to').value;});
    $('#desk-dates').addEventListener('submit',event=>{
      event.preventDefault();this.changeQuery({from:$('#desk-from').value,to:$('#desk-to').value});
      closeColumn(event.target.closest('details'));
    });
    for (const [id,key] of [['case-search','q'],['desk-title','title']])
      $('#'+id).addEventListener('input',e=>this.changeQuery({[key]:e.target.value},true));
    function closeOutside(event) {
      if (event.target.closest('[data-walkthrough-ui]')) return;
      const open=head.querySelector('details[open]');
      if (open && !open.contains(event.target)) open.open=false;
    }
    document.addEventListener('pointerdown',closeOutside);
    document.addEventListener('focusin',closeOutside);
    document.addEventListener('keydown',event=>{
      if ($('#desk').hidden || document.querySelector('dialog[open]') || event.isComposing) return;
      const open=head.querySelector('details[open]');
      if (event.key==='Escape' && open) {event.preventDefault();closeColumn(open);return;}
      if (event.key==='/' && !event.metaKey && !event.ctrlKey && !event.altKey && !event.target.closest('input,select,textarea,[contenteditable=true]')) {
        event.preventDefault(); $('#case-search').focus();
      }
    });
    $('#preview-prev').addEventListener('click',()=>this.movePreview(-1));
    $('#preview-next').addEventListener('click',()=>this.movePreview(1));
    const preview=$('#case-preview');
    const unpinPreview=()=>{
      const {page,params}=Team.route();
      if (!['desk','my-payments'].includes(page) || params.get('peek')!==preview.dataset.caseId) return;
      params.delete('peek');
      history.replaceState(history.state,'',Team.hash((Team.route().page==='my-payments'?'my-payments':'desk')+(params.size?'?'+params:'')));
    };
    preview.addEventListener('cancel',unpinPreview);
    preview.querySelector('[data-close]').addEventListener('click',unpinPreview);
    preview.addEventListener('keydown',event=>{
      if (!event.altKey || event.metaKey || event.ctrlKey || event.shiftKey || event.isComposing || $('#preview-pager').hidden) return;
      if (event.key==='ArrowUp' || event.key==='ArrowDown') {event.preventDefault();this.movePreview(event.key==='ArrowUp'?-1:1);}
    });
    preview.addEventListener('close',()=>{
      if (preview.open) return;
      this.previewRequest?.abort();this.previewSequence=[];
      this.peekRoute='';
      $('#preview-title').textContent=''; $('#preview-body').replaceChildren(); $('#preview-action').replaceChildren();
      if (!$('#desk').hidden && Team.route().page==='desk' && (document.activeElement===document.body || document.activeElement.matches('[data-preview-case]'))) {
        const key=preview.dataset.caseId;
        (document.querySelector('[data-preview-case="'+CSS.escape(key)+'"]') || $('#case-search')).focus();
      }
    });
    for (const button of document.querySelectorAll('[data-metric],[data-filter]')) {
      button.addEventListener('click',()=>this.filter(button.dataset.filter || button.dataset.metric));
    }
    $('#library-form').addEventListener('submit',event=>{
      event.preventDefault(); this.search=$('#library-query').value.trim(); this.status=$('#library-status').value;
      this.libraryPage=1;refresh();
    });
  }
};
