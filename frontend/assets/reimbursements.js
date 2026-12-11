// Each expense row keeps its own evidence links across submissions and finance decisions.
const Reimbursements = (() => {
  const stages={submitted:'待审核',returned:'待补件',approved:'待付款',paid:'已报销'};
  const actions={submit:'提交报销',resubmit:'补件重提',return:'退回补件',approve:'审核通过',pay:'登记已报销'};
  const accept='.pdf,.doc,.docx,.ppt,.pptx,.png,.jpg,.jpeg,.webp,.heic,.heif,.tif,.tiff,.xlsx,.xlsm,.xls,.eml,.zip';
  function money(value) {
    const [yuan,fen='']=String(value).split('.');
    return '¥'+BigInt(yuan).toLocaleString('zh-CN')+'.'+fen.padEnd(2,'0');
  }
  function route(page) {
    const match=/^(reimbursements|reimbursement-review)(?:\/(new|[a-f0-9]{32})(?:\/(edit))?)?$/.exec(page);
    if (!match) return null;
    return {base:match[1],portal:match[1]==='reimbursements'?'mine':'review',id:match[2],edit:!!match[3]};
  }
  const apiBase=r=>Team.apiPath('/reimbursements/'+r.portal);
  const href=(r,part='')=>Team.hash(r.base+part);
  let releasePreview;
  function closePreview() {releasePreview?.();releasePreview=null;}
  function revisit() {
    const reading=document.querySelector('#reimbursements:not([hidden]) .claim-reading');
    reading?.dispatchEvent(new Event('claim-location'));
  }
  addEventListener('walkthrough-return',revisit);
  function clear() {
    closePreview();
    const host=document.getElementById('reimbursements');
    if (host) {host.replaceChildren();delete host.dataset.version;delete host.dataset.claim;}
  }
  function badge(stage) {
    return el('span',stages[stage],'claim-status claim-'+stage);
  }
  function field(labelText,control) {
    const label=el('label',labelText);label.append(control);return label;
  }
  function input(name,value='',max=120) {
    const control=el('input');control.name=name;control.value=value;control.maxLength=max;control.required=true;return control;
  }
  function sectionTitle(text,extra) {
    const head=box('claim-heading',el('h1',text));if (extra) head.append(extra);return head;
  }
  function withQuery(r,params,changes) {
    const next=new URLSearchParams(params);
    for (const [key,value] of Object.entries(changes)) value?next.set(key,value):next.delete(key);
    return href(r,next.size?'?'+next:'');
  }
  function returnLocation(rev,basis,signature,expense) {
    const params=new URLSearchParams({return_rev:rev,return_basis:basis,return_signoff:signature});
    if(expense) params.set('return_expense',expense);
    return params;
  }
  function returnedPayment(item) {
    const row=el('article','','claim-supplement-row');
    if(item.unavailable) {
      row.append(el('strong',item.title),el('small','签收资料待核实','small'));
      return row;
    }
    const a=Team.paperLink('',item.id,'claim-payment-return',returnLocation(item.rev,item.basis,item.signoff));
    a.dataset.returnedPayment=item.id;
    a.append(box('claim-return-text',el('strong',item.title),el('small',item.note)),el('span','查看要求 ›'));
    row.append(a);
    for(const group of item.allocations) {
      const scope=Team.paperLink('',item.id,'claim-return-allocation',returnLocation(item.rev,item.basis,item.signoff,group.expense));
      scope.dataset.returnAllocation=group.expense;
      scope.append(box('claim-return-text',el('strong',group.description),el('small',group.payee)),
        el('span',money(group.amount),'claim-amount'));
      if(group.requirement_count>1) scope.firstChild.append(el('small',group.requirement_count+' 项要求'));
      row.append(scope);
    }
    const remaining=item.allocation_count-item.allocations.length;
    if(remaining) row.append(Team.paperLink('查看其余 '+remaining+' 笔分配',item.id,'claim-parent-link',returnLocation(item.rev,item.basis,item.signoff)));
    return row;
  }
  function paymentSupplement(item) {
    const row=el('article','','claim-supplement-row');
    const a=Team.paperLink('',item.id,'claim-payment-return');a.dataset.submittedPayment=item.id;
    const status=item.unavailable?el('span','签收资料待核实','tag'):caseStatus(item);
    if(!item.unavailable) status.textContent=item.decision==='return'?'财务再次退回':employeePaymentStatus(item) || statusName(item.status);
    a.append(box('claim-return-text',el('strong',item.title),el('small','最近更新 '+time(item.updated))),status);
    row.append(a);
    if(item.decision==='return') {
      row.append(Team.paperLink('查看本次退回要求 · R'+item.rev,item.id,'claim-parent-link',returnLocation(item.rev,item.basis,item.signoff)));
    } else {
      row.append(Team.paperLink('原单退回要求 · R'+item.parent_rev,item.parent,'claim-parent-link',
        returnLocation(item.parent_rev,item.parent_hash,item.signoff_hash)));
    }
    return row;
  }
  function paymentReturns(r,params,data) {
    const returns=data.payment_returns,supplements=data.payment_supplements;
    const progress=params.has('return_view')?params.get('return_view')==='progress':!returns.total && !!supplements.total;
    const current=progress?supplements:returns,pageKey=progress?'supplement_page':'return_page';
    const section=el('section','','panel claim-payment-returns');
    section.setAttribute('aria-labelledby','payment-returns-heading');
    const heading=el('h2','付款补件');heading.id='payment-returns-heading';
    const head=box('claim-return-heading',heading),views=el('nav','','claim-filters');views.setAttribute('aria-label','付款补件状态');
    for(const [key,label,count] of [['pending','待我补件',returns.total],['progress','补件进度',supplements.total]]) {
      const a=link(label,withQuery(r,params,{return_view:key}));a.append(el('span',String(count)));
      if(key===(progress?'progress':'pending')) a.setAttribute('aria-current','page');
      views.append(a);
    }
    head.append(views);section.append(head);
    if(progress && current.total) {
      const update=action('',async()=>{
        const previous=location.hash;
        update.disabled=true;
        await refresh();
        if(update.isConnected) update.disabled=false;
        if(location.hash===previous) document.getElementById('refresh-supplements')?.focus({preventScroll:true});
      },'claim-refresh');
      update.id='refresh-supplements';update.title='刷新进度';update.setAttribute('aria-label','刷新进度');
      update.append(glyph('arrow-clockwise'),el('span','刷新进度'));head.append(update);
    }
    for(const item of current.items) section.append(progress?paymentSupplement(item):returnedPayment(item));
    if(!current.total) section.append(el('p',progress?'还没有提交过付款补件。':'当前没有待补件的付款单。','small'));
    if(current.pages>1) {
      const pager=el('nav','','pager');pager.setAttribute('aria-label',progress?'付款补件进度翻页':'付款待补件翻页');
      if(current.page>1) pager.append(link('上一页',withQuery(r,params,{[pageKey]:current.page-1})));
      pager.append(el('span',current.page+' / '+current.pages));
      if(current.page<current.pages) pager.append(link('下一页',withQuery(r,params,{[pageKey]:current.page+1})));
      section.append(pager);
    }
    return section;
  }
  async function collection(r,params,epoch) {
    const data=await api(apiBase(r)+'?'+params);
    if (epoch!==state.epoch) return;
    const mine=r.portal==='mine', heading=mine?'我的报销':'报销审核';
    let claimCreate=null;
    if (mine) {
      claimCreate=link('新建报销单',href(r,'/new'),'button primary claim-create-btn');
      claimCreate.id='new-claim';
      claimCreate.prepend(glyph('plus-lg'));
    }
    const head=el('h1',heading,'visually-hidden');
    const page=$('#reimbursements'), status=params.get('stage') || 'all';
    const tabs=el('nav','','claim-filters');tabs.setAttribute('aria-label','按报销状态筛选');
    for (const [value,name] of Object.entries({all:'全部',...stages})) {
      const a=link(name,withQuery(r,params,{stage:value==='all'?'':value,page:''}));
      a.dataset.stage=value;
      const count=value==='all'?Object.values(data.counts).reduce((sum,n)=>sum+n,0):data.counts[value] || 0;
      a.append(el('span',String(count))); if (value===status) a.setAttribute('aria-current','page');tabs.append(a);
    }
    const search=el('form','','claim-search'),q=el('input');q.type='search';q.maxLength=100;q.value=params.get('q') || '';
    q.placeholder=mine?'搜索报销单':'搜索事由、申请人或部门';q.setAttribute('aria-label','搜索报销单');
    const submit=el('button','查询');submit.type='submit';
    search.append(q,submit);search.onsubmit=e=>{e.preventDefault();location.hash=withQuery(r,params,{q:q.value.trim(),page:''});};
    const card=el('div','','panel claim-ledger'),rows=el('div','','claim-records');
    if (!data.claims.length) {
      const empty=box('claim-empty',glyph('journal-text'),el('h2',status==='all' && !q.value?(mine?'还没有报销单':'暂无待办单据'):'没有符合条件的报销单'));
      empty.append(el('p',status!=='all' || q.value?'可切换状态或清除搜索条件。':mine?'提交费用明细和凭证后，可在这里查看财务反馈。':'员工提交报销后，可在这里逐笔审核。','muted'));
      rows.append(empty);
    } else {
      const labels=['报销事由',mine?'提单部门':'申请人','报销金额','状态','最近更新'];
      rows.append(box('claim-row claim-labels',...labels.map(s=>el('span',s))));
      for (const c of data.claims) {
        const a=link('',href(r,'/'+c.id),'claim-row');
        const short=c.id.slice(0,8).toUpperCase();
        const detail=el('small','BX-'+short,'muted');
        if(c.current_return) {
          const feedback=c.current_return;
          detail.className='claim-return-excerpt';
          const scope=feedback.line_no?'费用 '+feedback.line_no+' · '+feedback.expense:'整份报销单';
          detail.textContent=scope+' · '+feedback.note;
          detail.title=detail.textContent;
        }
        a.append(box('claim-name',el('strong',c.title),detail),
          el('span',mine?c.department:c.applicant,'claim-who'),el('strong',money(c.total),'claim-amount'),
          badge(c.stage),el('time',time(c.updated),'claim-updated'));rows.append(a);
      }
    }
    const toolbarRight=claimCreate?box('claim-toolbar-end',search,claimCreate):search;
    card.append(box('claim-toolbar',tabs,toolbarRight),rows);
    const pager=el('nav','','pager');
    if (data.pages>1) {
      if (data.page>1) pager.append(link('上一页',withQuery(r,params,{page:data.page-1}),'button'));
      pager.append(el('span',data.page+' / '+data.pages));
      if (data.page<data.pages) pager.append(link('下一页',withQuery(r,params,{page:data.page+1}),'button'));
    }
    const showPayments=data.payment_returns && (data.payment_returns.total || data.payment_supplements.total || params.has('return_view'));
    page.replaceChildren(head,...(showPayments?[paymentReturns(r,params,data)]:[]),card,pager);
  }
  function editor(r,data,identity,epoch) {
    const host=$('#reimbursements'),back=link('返回'+(data?'报销详情':'我的报销'),href(r,data?'/'+data.id:''),'claim-back');
    const title=input('title',data?.title),dept=input('department',data?.department,'80'),note=el('textarea');
    title.placeholder='例如，杭州项目现场验收差旅';note.maxLength=1500;note.rows=2;note.name='note';
    const form=el('form','','panel claim-form');form.id='claim-form';
    const table=box('claim-edit-lines'),files=el('input'), fileList=box('claim-file-list');
    files.type='file';files.multiple=true;files.accept=accept;files.id='claim-files';
    const oldFiles=data?.documents.map(d=>({key:d.ref,name:d.name})) || [];
    let uploads=[],lines=[],key=crypto.randomUUID();
    const returned=data?.history.find(h=>h.version===data.version && h.action==='return');
    const originalRow=returned?.line_no;
    const returnContext=box('claim-form-return'),restoreRow=action('恢复这条费用',()=>undo?.(),'plain');
    const targetedFiles=el('input');targetedFiles.type='file';targetedFiles.accept=accept;targetedFiles.multiple=true;targetedFiles.hidden=true;
    const attach=action('为这条费用补凭证',()=>targetedFiles.click(),'plain');attach.dataset.attachReturnedExpense='';
    const attachStatus=el('small','','claim-attach-status');attachStatus.setAttribute('role','status');
    const referenceLimit='每条费用最多关联 12 份凭证，可先取消旧件再添加。';
    let undo=null;
    if(returned) {
      const label=originalRow?'费用 '+originalRow+' · '+data.lines[originalRow-1].description:'整份报销单';
      returnContext.append(el('strong','财务退回 · '+label),el('p',returned.note),ClaimFollowup.returnLink(returned,
        params=>href(r,'/'+data.id+'?'+params),sourceLabel));
      if(originalRow) returnContext.append(attach,targetedFiles,restoreRow,attachStatus);
    }
    const dirty=()=>{key=crypto.randomUUID();};
    const total=el('output','','claim-total');total.setAttribute('aria-live','polite');
    const updateTotal=()=>{
      let cents=0n;
      for (const {amount} of lines) if (/^\d{1,13}(?:\.\d{1,2})?$/.test(amount.value)) {
        const [i,f='']=amount.value.split('.'); cents+=BigInt(i)*100n+BigInt(f.padEnd(2,'0'));
      }
      total.textContent='合计 ¥'+(cents/100n).toLocaleString('zh-CN')+'.'+String(cents%100n).padStart(2,'0');
    };
    function sources() {return [...oldFiles,...uploads];}
    function reportAttached() {
      if(!originalRow) return;
      const target=lines.find(line=>line.previous===originalRow);
      const names=uploads.filter(doc=>target?.selected.has(doc.key)).map(doc=>doc.name);
      attachStatus.textContent=names.length?'本行已补传 '+names.join('、'):'';
    }
    function retitle() {
      lines.forEach((line,i)=>{line.index.textContent=String(i+1);line.remove.disabled=lines.length===1;});updateTotal();
      attach.hidden=!lines.some(line=>line.previous===originalRow);restoreRow.hidden=!undo;
      reportAttached();
    }
    function pick(line) {
      const available=sources();
      line.choices.replaceChildren();
      line.selected=new Set([...line.selected].filter(key=>available.some(d=>d.key===key)));
      if (!line.selected.size && available.length===1) line.selected.add(available[0].key);
      const label=()=>{line.summary.textContent=line.selected.size?'已关联 '+line.selected.size+' 份凭证':'选择凭证';};
      label();
      for (const doc of available) {
        const check=el('input');check.type='checkbox';check.checked=line.selected.has(doc.key);
        const name=el('label');name.append(check,el('span',doc.name));
        check.onchange=()=>{
          if(check.checked && line.selected.size>=12) {check.checked=false;error.textContent=referenceLimit;return;}
          if(check.checked) line.selected.add(doc.key);else line.selected.delete(doc.key);
          error.textContent='';label();reportAttached();dirty();
        };
        line.choices.append(name);
      }
      if (!available.length) line.choices.append(el('small','请先添加凭证。','muted'));
    }
    function showFiles() {
      fileList.replaceChildren();
      for (const d of sources()) {
        const chip=box('claim-file-chip',el('span',d.name));
        if (d.file) {
          const remove=action('移除',()=>{uploads=uploads.filter(x=>x!==d);showFiles();dirty();},'plain');remove.setAttribute('aria-label','移除 '+d.name);chip.append(remove);
        }
        fileList.append(chip);
      }
      for (const line of lines) pick(line);
      reportAttached();
    }
    function addLine(item={},previous=null) {
      const description=input('description',item.description),spent=input('spent_on',item.spent_on),amount=input('amount',item.amount);
      spent.type='date';amount.type='text';amount.inputMode='decimal';amount.pattern='[0-9]{1,13}(\\.[0-9]{1,2})?';amount.placeholder='0.00';
      description.placeholder='例如，高铁票';
      const pickBox=el('details','','claim-pick'),summary=el('summary'),choices=box('claim-pick-list');pickBox.append(summary,choices);
      const index=el('span','','claim-index');
      const row=box('claim-edit-row'),remove=action('移除',()=>{
        const at=lines.indexOf(line);lines.splice(at,1);row.remove();
        if(previous && previous===originalRow) undo=()=>{
          const spot=Math.min(at,lines.length);lines.splice(spot,0,line);table.insertBefore(row,table.children[spot] || null);
          undo=null;pick(line);retitle();dirty();description.focus();
        };
        retitle();dirty();
      },'plain');
      const line={index,description,spent,amount,previous,selected:new Set(item.evidence || []),choices,summary,remove};
      lines.push(line);pick(line);amount.addEventListener('input',updateTotal);
      const subject=previous && previous===originalRow?'费用项目 · 待补件':'费用项目';
      if(previous) row.dataset.previousLine=String(previous);
      row.append(index,field(subject,description),field('发生日期',spent),field('金额（元）',amount),box('claim-source-control',el('span','所据凭证','req-label'),pickBox),remove);
      table.append(row);retitle();return description;
    }
    const error=el('p','','claim-error');error.setAttribute('role','alert');
    function addFileList(newFiles,line) {
      if (!newFiles.length) return;
      const proposed=[...uploads.map(d=>d.file),...newFiles];
      const message=line?attachStatus:error;
      if (proposed.length>12 || proposed.some(f=>!f.size || f.size>16*1024**2) || proposed.reduce((sum,f)=>sum+f.size,0)>48*1024**2) {
        message.textContent='每次最多 12 份非空原件，单份 16 MiB，合计 48 MiB。';return;
      }
      if(line && line.selected.size+newFiles.length>12) {message.textContent=referenceLimit;return;}
      const added=newFiles.map(file=>({file,name:file.name,key:crypto.randomUUID()}));
      if(line) added.forEach(doc=>line.selected.add(doc.key));
      error.textContent='';uploads.push(...added);dirty();showFiles();
    }
    function addFiles(input,line) {
      const newFiles=[...input.files];input.value='';
      addFileList(newFiles,line);
    }
    files.onchange=()=>addFiles(files);
    targetedFiles.onchange=()=>{const row=lines.find(l=>l.previous===originalRow);if(row) addFiles(targetedFiles,row);};
    const claimZone=el('label','','upload-zone compact');
    const clip=el('i','','ui-glyph ic-paperclip');clip.setAttribute('aria-hidden','true');
    const prompt=el('span');prompt.append(el('strong','选择凭证文件'),el('span','或拖入这里','upload-drop-hint'));
    claimZone.append(clip,prompt,files);
    claimZone.addEventListener('dragover',event=>{event.preventDefault();claimZone.classList.add('drag-over');});
    claimZone.addEventListener('dragleave',()=>claimZone.classList.remove('drag-over'));
    claimZone.addEventListener('drop',event=>{
      event.preventDefault();claimZone.classList.remove('drag-over');
      addFileList([...(event.dataTransfer?.files || [])]);
    });
    const claimTips=box('info-tip-row');
    if (window.InfoTip) {
      claimTips.append(
        window.InfoTip.create({label:'支持文件',title:'支持的文件类型与扩展名',preset:'reimbursement'}),
        window.InfoTip.create({label:'大小与份数',title:'上传限制',specs:[['单份大小','不超过 16 MiB'],['单次份数','最多 12 份'],['整单合计','不超过 48 MiB'],['单行关联','最多 12 份凭证']]})
      );
    }
    const submit=el('button',data?'提交补件':'提交报销','primary');submit.type='submit';
    const plus=action('添加费用行',()=>{if(lines.length<100) addLine().focus();dirty();},'button');
    form.append(box('claim-form-top',field('报销事由',title),field('提单部门',dept)),box('claim-form-section',
      box('claim-doc-heading',el('h2','费用凭证','req-label'),claimTips),claimZone,fileList),
      box('claim-form-section',box('panel-head',el('h2','费用明细'),plus),table));
    if (data) form.append(field('补充说明',note));
    form.append(error,box('claim-form-foot',total,submit));form.addEventListener('input',dirty);
    showFiles();(data?.lines || [{}]).forEach((item,i)=>addLine(item,data?i+1:null));
    form.onsubmit=async event=>{
      event.preventDefault();error.textContent='';
      if (lines.some(l=>!l.selected.size)) {error.textContent='请选择每条费用所据的凭证。';return;}
      const payload=new FormData();
      for(const name of ['title','department']) payload.set(name,form.elements[name].value);
      const refs=new Map(uploads.map((u,i)=>[u.key,'new/d'+String(i+1).padStart(2,'0')]));
      payload.set('lines',JSON.stringify(lines.map(l=>({description:l.description.value,spent_on:l.spent.value,amount:l.amount.value,
        evidence:[...l.selected].map(k=>refs.get(k) || k)}))));
      for(const u of uploads) payload.append('files',u.file);
      if (data) {payload.set('version',data.version);payload.set('note',note.value);payload.set('previous_lines',JSON.stringify(lines.map(l=>l.previous)));}
      submit.disabled=true;
      try {
        const result=await api(apiBase(r)+(data?'/'+data.id+'/resubmit':''),{method:'POST',body:payload,headers:{'Idempotency-Key':key}});
        if(state.epoch===epoch) location.hash=href(r,'/'+result.id);
      } catch(e) {error.textContent=e.message;} finally {submit.disabled=false;}
    };
    host.replaceChildren(back,sectionTitle(data?'补件重提':'新建报销单'),el('p','申请人 '+identity.name,'claim-applicant'),...(returned?[returnContext]:[]),form);
  }
  function sourceLabel(s) {
    const name=s.members?.at(-1)?.name || s.name;
    if(s.cell) return [name,s.sheet_name+'!'+s.cell].filter(Boolean).join(' · ');
    if(s.body_line) return name+' · 第 '+s.body_line+' 行';
    if(s.page) {
      const office=s.visual?.office;
      const selection=s.visual?.printed_text?'已定位原文':s.region?(office?'框选原文':'框选票据'):'';
      return [name || s.name,ClaimOriginals.pageLabel(s.page,office),ClaimOriginals.officeNote(office),selection].filter(Boolean).join(' · ');
    }
    return name+' · #'+s.part;
  }
  function historyPanel(r,data) {
    const items=el('ol','','claim-history');
    for(const h of [...data.history].reverse()) {
      const li=el('li');
      li.append(box('claim-event-head',el('strong',actions[h.action]),el('time',time(h.at))),
        el('small',h.person+' · '+Team.roles[h.role],'muted'));
      if(h.note) li.append(el('p',h.note));
      if(h.rule) li.append(fold('所据规则 · '+h.rule.name+' · R'+h.rule.revision,el('p',h.rule.basis)));
      if(h.line_no) {
        const query=ClaimFollowup.locationFor(h);
        let label='查看费用 '+h.line_no;
        if(h.source) {
          const s=h.source;
          label+=' · '+sourceLabel(s);
          const proof=[el('strong',s.name),el('small',s.sha256,'claim-digest')];
          for(const member of s.members || []) proof.push(el('strong','#'+member.part+' '+member.name),el('small',member.sha256,'claim-digest'));
          if(s.reading) proof.push(ClaimWorkbook.reading(s.reading));
          if(s.visual) {
            const office=s.visual.office;
            proof.push(el('strong',ClaimOriginals.pageLabel(s.page,office)+' · '+s.visual.width+' × '+s.visual.height+' 像素'),
              el('small','页图 SHA-256'),el('small',s.page_sha256,'claim-digest'));
            if(office && ClaimOriginals.officeNote(office)) proof.push(el('small',ClaimOriginals.officeNote(office)));
            if(s.visual.printed_text) proof.push(el('blockquote',s.visual.printed_text));
            if(s.region) proof.push(el('small',(office?'原文':'票据')+'选区 · 左上至右下像素 '+s.visual.pixel_box.join('，')),
              el('small','选区 RGB 像素 SHA-256'),el('small',s.visual.region_rgb_sha256,'claim-digest'));
          }
          if(s.body) proof.push(el('small',(s.body.html?'HTML 正文转文字':'邮件正文')+' · 第 '+s.body_line+' 行'),el('blockquote',s.body.quote));
          li.append(fold(s.cell?'签收时的单元格':'签收时的附件依据',...proof));
        }
        const saved=link(label,href(r,'/'+data.id+'?'+query));
        saved.addEventListener('click',event=>{
          if(!event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey && saved.href===location.href) {
            event.preventDefault();revisit();
          }
        });
        li.append(saved);
      }
      if (['submit','resubmit'].includes(h.action)) li.append(link('查看第 '+h.version+' 次提交',href(r,'/'+data.id+'?v='+h.version)));
      items.append(li);
    }
    return box('panel claim-history-panel',el('h2','处理记录'),items);
  }
  function detail(r,data,epoch) {
    const mine=r.portal==='mine', current=data.view_version===data.version;
    const result=badge(data.view_stage || data.stage);
    if(!current && data.view_stage==='returned') result.textContent='本次已退回';
    const head=sectionTitle(data.title,result);
    const meta=el('dl','','claim-meta');
    for(const [k,v] of [['报销金额',money(data.total)],['申请人',data.applicant],['提单部门',data.department],['提交时间',time(data.submitted)]])
      meta.append(box('',el('dt',k),el('dd',v)));
    const draft=box('panel claim-reading'),tabs=el('div','','claim-line-tabs');tabs.setAttribute('role','tablist');tabs.setAttribute('aria-label','费用明细');
    const selected=box('claim-line-body');draft.append(el('h2','费用明细'),tabs,selected);
    let cited=null;
    const target=el('select'),citation=box('claim-citation');
    function clearCitation() {cited=null;citation.hidden=true;citation.replaceChildren();}
    clearCitation();
    function choose(index,focus=false,source=null,locator={}) {
      closePreview();
      const row=data.lines[index];
      [...tabs.children].forEach((btn,i)=>{btn.setAttribute('aria-selected',String(i===index));btn.tabIndex=i===index?0:-1;});
      if(focus) tabs.children[index].focus();
      const info=box('claim-line-info',el('strong',row.description),el('time',row.spent_on),el('strong',money(row.amount),'claim-amount'));
      const originals=box('claim-support'),viewer=box('claim-viewer');
      const many=row.evidence.length>3;
      const files=many?box('claim-support-list'):originals;
      if(many) {
        const label='本行凭证 · '+row.evidence.length+' 份';
        files.tabIndex=0;files.setAttribute('role','region');files.setAttribute('aria-label',label);
        originals.append(el('strong',label,'claim-support-label'),files);
      }
      selected.replaceChildren(info,originals,viewer);
      const previewButtons=[];
      for (const ref of row.evidence) {
        const doc=data.documents.find(d=>d.ref===ref);if(!doc) continue;
        const url=apiBase(r)+'/'+data.id+'/documents/'+ref;
        const a=link('下载',url);a.download=doc.name;
        const item=box('claim-original',box('claim-name',el('strong',doc.name),el('small',fileSize(doc.size)+' · 第 '+doc.version+' 次提交','muted')),a);
        if(doc.preview) {
          const preview=action('预览',()=>{
            closePreview();
            previewButtons.forEach(b=>b.setAttribute('aria-pressed',String(b===preview)));
            const cite=data.can_decide && data.stage==='submitted'?(point,label)=>{
              cited=point;target.value=String(index+1);citation.hidden=false;
              citation.replaceChildren(el('strong',label),action('移除引用',()=>clearCitation(),'plain'));
            }:null;
            const location=ref===source?{...locator,row:index+1,version:data.view_version}:{};
            if(doc.package) releasePreview=ClaimPackage.open(viewer,doc,url,location,cite);
            else if(doc.workbook) releasePreview=ClaimWorkbook.open(viewer,doc,url,location,cite);
            else releasePreview=ClaimOriginals.open(viewer,doc,url,location,cite);
          },'plain');
          preview.dataset.ref=ref;preview.setAttribute('aria-pressed','false');previewButtons.push(preview);item.insertBefore(preview,a);
        }
        files.append(item,fold('原件摘要',el('code',doc.sha256)));
      }
      const requested=previewButtons.find(btn=>btn.dataset.ref===source);
      if(requested || (!mine && previewButtons.length)) (requested || previewButtons[0]).click();
      if(requested && many) requestAnimationFrame(()=>{
        if(!files.isConnected) return;
        const item=requested.closest('.claim-original'),bounds=files.getBoundingClientRect();
        files.scrollTop+=item.getBoundingClientRect().top-bounds.top-2;
      });
      if(requested && focus) {
        viewer.tabIndex=-1;viewer.setAttribute('role','region');viewer.setAttribute('aria-label','原件预览');
        viewer.focus({preventScroll:true});viewer.scrollIntoView({block:'start',behavior:'instant'});
      }
    }
    data.lines.forEach((row,i)=>{
      const tab=action('费用 '+(i+1),()=>choose(i));tab.setAttribute('role','tab');
      tab.addEventListener('keydown',e=>{
        const moves={ArrowLeft:(i-1+data.lines.length)%data.lines.length,ArrowRight:(i+1)%data.lines.length,Home:0,End:data.lines.length-1};
        if(Object.hasOwn(moves,e.key)) {e.preventDefault();choose(moves[e.key],true);}
      });tabs.append(tab);
    });
    function selectLocation() {
      const params=Team.route().params,requested=Number(params.get('row'));
      const explicit=Number.isInteger(requested) && requested>=1 && requested<=data.lines.length;
      const returned=data.history.find(e=>e.version===data.view_version && e.action==='return');
      const suggested=returned?.line_no || data.followup?.current?.number || 1;
      const added=!mine && !explicit && !returned && data.followup?.scope==='expense' &&
        data.followup.files.find(f=>f.kind==='uploaded' && data.documents.some(d=>d.ref===f.ref && d.preview));
      const location=!explicit && returned?.source?ClaimFollowup.locationFor(returned):params;
      choose(explicit?requested-1:suggested-1,false,location.get('source') || added?.ref,
        Object.fromEntries(['part','body_line','sheet','cell','member_sha','page','page_sha256','region','receipt'].map(key=>[key,location.get(key)])));
    }
    draft.addEventListener('claim-location',selectLocation);selectLocation();
    const side=box('claim-side'),priority=box('claim-priority');
    const where=params=>href(r,'/'+data.id+'?'+params);
    const comparison=ClaimFollowup.comparison(data,where,choose,money,sourceLabel,ref=>apiBase(r)+'/'+data.id+'/documents/'+ref);
    if(comparison) priority.append(comparison);
    if (!mine && data.checks) {
      const checks=data.checks, panel=box('panel claim-checks',el('h2','凭证比对'));
      panel.append(el('p',checks.line_count+' 条费用 · '+checks.original_count+' 份不同原件','small'));
      const citedFiles=new Set(data.lines.flatMap(line=>line.evidence));
      if(data.documents.some(d=>d.package && citedFiles.has(d.ref))) panel.append(el('small','邮件和压缩包按整份上传文件比对。','muted'));
      if (!checks.matches.length) panel.append(el('p','本单各行及本企业已通过的报销中，未找到相同文件。'));
      for (const match of checks.matches) {
        const item=box('claim-match',el('strong',match.name));
        if (match.lines.length>1) item.append(el('p','本单多条费用引用了内容相同的文件，可核对拆分金额。'));
        else if (match.refs?.length>1) item.append(el('p','这条费用关联了多份内容相同的原件。'));
        if (match.prior_count) item.append(el('p','另有 '+match.prior_count+' 笔已通过的报销使用了相同文件。'));
        const links=box('claim-match-links');
        for (const n of match.lines) links.append(action('费用 '+n,()=>choose(n-1,true,match.refs?.find(ref=>data.lines[n-1].evidence.includes(ref))),'plain'));
        for (const other of match.prior) {
          const params=new URLSearchParams({v:other.version,row:other.line,source:other.document});
          const a=link(other.title,href(r,'/'+other.id+'?'+params));a.target='_blank';a.rel='noopener';links.append(a);
        }
        if (match.prior_count>match.prior.length) links.append(el('small','显示其中 '+match.prior.length+' 笔','muted'));
        item.append(links,fold('文件 SHA-256',el('code',match.sha256)));panel.append(item);
      }
      panel.append(el('small',(data.checks_signed?'签收时留存':'当前按原件 SHA-256 比对')+' · '+time(checks.at),'muted'));
      side.append(panel);
    }
    if(current && mine && data.stage==='returned') {
      const latest=data.history.filter(h=>h.action==='return').at(-1);
      const notice=box('panel claim-return-notice',el('h2','财务退回意见'),el('p',latest?.note || ''));
      if (latest?.line_no) notice.append(action('定位费用 '+latest.line_no+(latest.source?' · '+sourceLabel(latest.source):''),
        ()=>choose(latest.line_no-1,true,latest.source?.document,{...latest.source,receipt:latest.source?.visual?latest.version:null,
          member_sha:latest.source?.members?.at(-1)?.sha256}),'plain'));
      notice.append(link('补件重提',href(r,'/'+data.id+'/edit'),'button primary'));priority.prepend(notice);
    }
    if(data.can_decide && ['submitted','approved'].includes(data.stage)) {
      const form=el('form','','panel claim-decision');form.id='claim-decision';
      const paying=data.stage==='approved';const note=el('textarea');note.name='note';note.rows=3;note.maxLength=1500;
      const error=el('p','','claim-error');error.setAttribute('role','alert');
      const controls=box('claim-actions');
      target.name='line';target.add(new Option('整单',''));target.onchange=clearCitation;
      data.lines.forEach((line,i)=>target.add(new Option('费用 '+(i+1)+' · '+line.description,String(i+1))));
      const rules=data.available_rules || [],rule=el('select');rule.name='rule';rule.add(new Option('选择规则',''));
      for(const entry of rules) rule.add(new Option(entry.name+' · R'+entry.revision,entry.id));
      for(const [key,label] of (paying?[['pay','登记已报销']]:[['return','退回补件'],['approve','审核通过']])) {
        const btn=el('button',label,key==='return'?'':'primary');btn.type='submit';btn.value=key;controls.append(btn);
      }
      let attemptKey=crypto.randomUUID(), lastPayload='';
      form.append(el('h2',paying?'付款登记':'财务审核'),field(paying?'付款凭据号或备注':'审核意见（退回时必填）',note),error,controls);
      if(!paying) {
        if(data.lines.length>1) form.insertBefore(field('退回位置',target),error);
        form.insertBefore(citation,error);
      }
      if(rules.length) {
        const copy=el('p','','small');rule.onchange=()=>{copy.textContent=rules.find(r=>r.id===rule.value)?.basis || '';};
        form.insertBefore(fold('引用企业人工规则',field('适用规则',rule),copy),error);
      }
      form.onsubmit=async event=>{
        event.preventDefault();const action=event.submitter?.value;if(!action) return;
        if(action!=='approve' && !note.value.trim()) {error.textContent=paying?'请填写付款凭据号或备注。':'请填写员工需要补充的内容。';note.focus();return;}
        const payload={action,version:data.version,note:note.value.trim()};
        if(action==='return' && target.value) payload.line=Number(target.value);
        if(action==='return' && cited) payload.source=cited;
        if(!paying && data.checks) payload.check_signature=data.checks.signature;
        const applied=rules.find(r=>r.id===rule.value);
        if(applied) payload.rule={id:applied.id,revision:applied.revision};
        const body=JSON.stringify(payload);
        if(lastPayload!==body) {lastPayload=body;attemptKey=crypto.randomUUID();}
        const buttons=[...controls.children];buttons.forEach(b=>b.disabled=true);
        try {await api(apiBase(r)+'/'+data.id+'/decision',{method:'POST',body,headers:{'Content-Type':'application/json','Idempotency-Key':attemptKey}});
          if(state.epoch===epoch) await refresh();
        }catch(e){error.textContent=e.message;}finally {buttons.forEach(b=>b.disabled=false);}
      };side.append(form);
    }
    side.append(historyPanel(r,data));
    const top=box('claim-topline',link(mine?'返回我的报销':'返回报销审核',href(r),'claim-back'),action('刷新状态',()=>refresh(),'plain'));
    const sub=box('claim-byline',el('span','BX-'+data.id.slice(0,8).toUpperCase()),el('span','第 '+data.view_version+' 次提交'));
    if(!current) sub.append(link('最新提交 · '+stages[data.stage],href(r,'/'+data.id)));
    const host=$('#reimbursements');host.dataset.claim=data.id;host.dataset.version=String(data.view_version);
    const columns=box('claim-columns',...(priority.childElementCount?[priority]:[]),draft,side);
    host.replaceChildren(top,head,sub,meta,ClaimFollowup.progress(data,where),columns);
  }
  async function render(r,params,epoch) {
    if(!r.id) return collection(r,params,epoch);
    if(r.id==='new') {
      if(r.portal!=='mine' || r.edit) {location.replace(href(r));return;}
      const info=await api(apiBase(r));
      if(epoch===state.epoch) editor(r,null,info.actor,epoch);
      return;
    }
    const version=params.get('v');
    const data=await api(apiBase(r)+'/'+r.id+(version?'?v='+encodeURIComponent(version):''));
    if(epoch!==state.epoch) return;
    if(r.edit && r.portal==='mine' && data.stage==='returned' && data.version===data.view_version) editor(r,data,data.actor,epoch);
    else detail(r,data,epoch);
  }
  function hasDraft() {
    return !!document.querySelector('#reimbursements:not([hidden]) #claim-form') ||
      [...document.querySelectorAll('#reimbursements:not([hidden]) #claim-decision textarea,#reimbursements:not([hidden]) #claim-decision select')].some(input=>input.value);
  }
  return {route,render,clear,hasDraft,money,badge};
})();

document.addEventListener('DOMContentLoaded',()=>{
  const select=document.getElementById('debug-persona');
  const autoBox=document.getElementById('debug-auto-login');
  if (autoBox) {
    autoBox.addEventListener('change',async()=>{
      const enabled=autoBox.checked;
      Team.saveDebugConfig({autoLogin:enabled});
      Team.setLocalSignedOut(!enabled);
      document.getElementById('page-tools').open=false;
      const home='#'+(Team.portal()?Team.portalConfig[Team.portal()].home:Team.defaultPage(select?.value || 'auditor'));
      const target=enabled?(Team.route().page==='account'?home:location.hash || home):'#account';
      if (location.hash===target) await refresh(); else location.hash=target;
    });
  }
  select.addEventListener('change',async()=>{
    const role=select.value;select.disabled=true;
    try {
      const finance=['admin','auditor'].includes(role);
      if(finance) {
        Team.saveDebugConfig({financeRole:role,autoLogin:true});
        await post('/api/local/review-identity',{role});await Team.load();
      } else {
        Team.saveDebugConfig({autoLogin:true});
      }
      Team.setLocalSignedOut(false);
      const targetPortal=role==='employee'?'employee':role==='legal'?'legal':'finance';
      try { sessionStorage.removeItem('fish-audit-local-signed-out:'+targetPortal); } catch {}
      if (Team.portal() && Team.portal()!==targetPortal) {
        location.assign('/'+targetPortal);
        return;
      }
      const current=Team.route().page;
      const page=finance && /^(desk|case\/|rules|library|reimbursement-review)/.test(current)?current:Team.defaultPage(role);
      const next='#'+page+(page===current && Team.route().params.size?'?'+Team.route().params:'');
      document.getElementById('page-tools').open=false;
      for (const open of document.querySelectorAll('dialog[open]')) open.close();
      if(location.hash===next) await refresh();else location.hash=next;
    } catch(e) {alertText(e);}finally {select.disabled=false;}
  });
});
