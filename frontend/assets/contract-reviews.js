// Contract registration and human sign-off are independent of payment workpapers.
const ContractReviews = (() => {
  const endpoint=()=>Desk.tenantPath('contract-reviews');
  const statusText={approve:'已通过',return:'已退回'};
  let current, createKey, stopPreview;
  function badge(decision) {
    const result=el('span',statusText[decision] || '待人工审核','tag');
    result.dataset.state=({approve:'approved',return:'returned'})[decision] || 'pending_review';
    return result;
  }
  function clear() {
    stopPreview?.();stopPreview=null;
    current=null;
    for (const id of ['contract-body','contract-list','contract-pages-nav']) $('#'+id).replaceChildren();
    $('#contract-create-form').reset();
    $('#contract-chosen-files')?.replaceChildren();
    $('#contract-create-error').textContent='';
  }
  function renderChosenFiles() {
    const list=$('#contract-chosen-files'), input=$('#contract-create-form')?.elements.files;
    if (!list || !input) return;
    list.replaceChildren(...[...input.files].map(f=>box('claim-file-chip',el('span',f.name))));
  }
  function openIntake() {
    const form=$('#contract-create-form');
    form.reset();
    $('#contract-chosen-files')?.replaceChildren();
    createKey=crypto.randomUUID();
    const name=form.elements.submitter_name;
    name.value=Team.current?Team.session.user.name:Team.localNames.legal;
    name.readOnly=Boolean(Team.current);
    $('#contract-create-error').textContent='';
    $('#contract-upload-dialog').showModal();
    form.elements.title.focus();
  }
  function linkToDesk(query,status,page=1) {
    const params=new URLSearchParams();
    if (query) params.set('q',query);
    if (status!=='all') params.set('status',status);
    if (page>1) params.set('page',page);
    return Team.hash('contracts'+(params.size?'?'+params:''));
  }
  async function list(params,epoch) {
    const query=params.get('q') || '', status=params.get('status') || 'all';
    const filters=new URLSearchParams({q:query,status,page:params.get('page') || '1'});
    const data=await api(endpoint()+'?'+filters);
    if (state.epoch!==epoch) return;
    const ws=$('#contract-workspace');
    if (ws) ws.textContent=Team.current?.name || '本机工作区';
    $('#contract-query').value=query;$('#contract-status-filter').value=status;
    const target=$('#contract-list'),pager=$('#contract-pages-nav');
    target.replaceChildren();pager.replaceChildren();
    if (!data.contracts.length) {
      target.append(box('contract-empty',glyph('journal-text'),el('h2',query || status!=='all'?'没有匹配的合同':'暂无合同'),
        ...(query || status!=='all'?[el('p','可更换查询条件。','muted')]:[])));
      return;
    }
    const ul=el('ul','','contract-register');
    for (const item of data.contracts) {
      const anchor=link(item.title,Team.hash('contract/'+item.id),'contract-link');
      const row=el('li');
      row.append(box('contract-id',anchor,el('small',[item.reference,item.counterparty].filter(Boolean).join(' · '),'muted')),
        box('contract-byline',el('span',item.submitter),el('small',time(item.created),'muted')),badge(item.decision));
      ul.append(row);
    }
    target.append(ul);
    pager.append(el('span','共 '+data.total+' 份','small'));
    if (data.pages>1) {
      if (data.page>1) pager.append(link('上一页',linkToDesk(query,status,data.page-1),'button'));
      pager.append(el('span',data.page+' / '+data.pages,'small'));
      if (data.page<data.pages) pager.append(link('下一页',linkToDesk(query,status,data.page+1),'button'));
    }
  }
  function attachment(doc,base) {
    const anchor=link(doc.preview?'打开原件':'下载原件',base+'/documents/'+doc.id+(doc.preview?'?view=1':''),'button');
    if (doc.preview) {anchor.target='_blank';anchor.rel='noopener';}
    anchor.setAttribute('aria-label',anchor.textContent+' '+doc.name);
    return anchor;
  }
  function preview(data,base) {
    const root=el('details','','contract-preview'),summary=el('summary','页内预览');
    const select=el('select');select.setAttribute('aria-label','选择预览原件');
    for (const doc of data.documents) select.add(new Option(doc.name,doc.id));
    select.hidden=data.documents.length<2;
    const image=el('img'), frame=box('contract-page-frame',image), counter=el('span','','small');
    frame.tabIndex=0;frame.setAttribute('role','region');frame.setAttribute('aria-label','合同原页预览，可滚动');
    const prev=action('上一页',()=>load(number-1)),next=action('下一页',()=>load(number+1));
    const pager=box('contract-page-nav',prev,counter,next), message=el('p','','small');
    message.setAttribute('role','status');
    const retry=action('重试预览',()=>load(number),'text-button');retry.hidden=true;
    root.append(summary,select,pager,frame,message,retry);
    let number=1,count=0,controller,blobUrl;
    function release() {
      controller?.abort();
      image.removeAttribute('src');
      if (blobUrl) URL.revokeObjectURL(blobUrl);
      blobUrl=null;
    }
    async function load(page) {
      release();number=page;frame.hidden=true;retry.hidden=true;
      const doc=data.documents[select.selectedIndex], source=base+'/documents/'+doc.id;
      pager.hidden=true;message.textContent='';
      if (!root.open) return;
      if (!doc.preview) {message.textContent='请下载原件查阅。';return;}
      controller=new AbortController();
      const {signal}=controller;
      message.textContent='正在载入原件…';
      try {
        const pdf=doc.ext==='.pdf';
        const response=await fetch(source+(pdf?'/pages/'+page:'?view=1'),{signal,cache:'no-store'});
        if (!response.ok) throw new Error((await response.json()).error || '原件载入失败。');
        if (pdf && response.headers.get('X-Original-SHA256')!==doc.sha256) throw new Error('预览所据原件摘要不符。');
        const blob=await response.blob();
        if (signal.aborted) return;
        count=pdf?Number(response.headers.get('X-Document-Pages')):1;
        blobUrl=URL.createObjectURL(blob);image.alt=doc.name+' · 第 '+page+' 页';image.src=blobUrl;
        await image.decode();
        if (signal.aborted) return;
        frame.hidden=false;frame.scrollTop=0;message.textContent='';
        counter.textContent=page+' / '+count+' 页';prev.disabled=page<=1;next.disabled=page>=count;pager.hidden=count<=1;
      } catch (error) {
        if (signal.aborted) return;
        message.textContent=error.message;retry.hidden=false;
      }
    }
    select.addEventListener('change',()=>load(1));
    root.addEventListener('toggle',()=>{if (root.isConnected) load(number);});
    root.open=matchMedia('(min-width:721px)').matches;
    stopPreview=release;
    return {root,choose(id){if (id && select.value!==id) {select.value=id;load(1);}}};
  }
  function signoff(data,base,reader) {
    const panel=el('section','','panel contract-signoff');
    panel.append(el('h2','合同处理记录'));
    if (data.registration_policy) panel.append(box('contract-policy-entry',el('strong','登记时默认通过'),el('p','公司合同登记策略 · '+time(data.created),'muted')));
    if (data.decision && !data.automatic) {
      const source=data.documents.find(doc=>doc.id===data.basis?.document);
      const record=box('contract-signed',badge(data.decision),el('p',data.note),el('small',data.reviewer+' · '+time(data.signed_at),'muted'));
      if (source) record.append(box('contract-basis',el('strong','所据原件'),el('span',source.name+(data.basis.location?' · '+data.basis.location:'')),attachment(source,base)));
      panel.append(record);return panel;
    }
    if (!data.can_review) {if (!data.decision) panel.append(el('p','等待法务查阅原件。','muted'));return panel;}
    const form=el('form');form.id='contract-decision-form';
    function field(labelText,input) {
      const label=el('label',labelText);label.append(input);return label;
    }
    const decision=el('select');decision.name='decision';decision.required=true;
    decision.add(new Option('选择审核结论',''));decision.add(new Option('通过合同审核','approve'));decision.add(new Option('退回修改','return'));
    const file=el('select');file.name='document';file.required=true;
    if (data.documents.length>1) file.add(new Option('选择所据原件',''));
    for (const doc of data.documents) file.add(new Option(doc.name,doc.id));
    file.addEventListener('change',()=>reader.choose(file.value));
    const locator=el('input');locator.name='location';locator.maxLength=180;locator.placeholder='例如 第 3 页第 5 条';
    const person=el('input');person.name='reviewer';person.maxLength=50;person.required=true;
    person.value=Team.current?Team.session.user.name:Team.localNames.legal;person.readOnly=Boolean(Team.current);
    const note=el('textarea');note.name='note';note.required=true;note.maxLength=2000;note.rows=3;
    const submit=el('button','签收合同','primary');submit.type='submit';submit.id='contract-sign';
    const error=el('p','','contract-error');error.setAttribute('role','alert');
    form.append(box('contract-fields',field('审核结论',decision),field('审核人',person)),
      field('所据原件',file),field('条款位置',locator),field('审核意见',note),error,submit);
    form.addEventListener('submit',async event=>{
      event.preventDefault();
      const source=data.documents.find(doc=>doc.id===file.value);
      if (!source || current!==data) return;
      submit.disabled=true;error.textContent='';
      try {
        await post(base+'/decision',{decision:decision.value,reviewer:person.value,document:source.id,sha256:source.sha256,
          location:locator.value.trim(),note:note.value.trim()});
        if (current===data) await refresh();
      } catch (problem) {
        error.textContent=problem.message;
        if (problem.status===409 && current===data) await refresh();
      } finally {submit.disabled=false;}
    });
    panel.append(data.automatic?fold('补充法务签收意见',form):form);return panel;
  }
  async function detail(id,epoch) {
    const base=endpoint()+'/'+id;
    const data=await api(base);
    if (state.epoch!==epoch) return;
    $('#contract-back').href=Team.hash('contracts');
    if (current?.id===data.id && current.signed_at===data.signed_at && current.can_review===data.can_review) return;
    stopPreview?.();
    current=data;
    const heading=box('heading',box('',el('p','合同审核','eyebrow'),el('h1',data.title)),badge(data.decision));
    const meta=el('dl','','contract-meta');
    for (const [name,value] of [['合同编号',data.reference],['相对方',data.counterparty],['登记人',data.submitter],['登记时间',time(data.created)]]) {
      if (value) meta.append(box('',el('dt',name),el('dd',value)));
    }
    const docs=el('section','','panel contract-originals');
    docs.append(el('h2','合同原件'));
    for (const doc of data.documents) {
      const name=box('contract-id',el('strong',doc.name),el('small',doc.ext.slice(1).toUpperCase()+' · '+fileSize(doc.size),'muted'));
      const checksum=fold('原件摘要',el('code',doc.sha256));
      docs.append(box('contract-file',name,attachment(doc,base),checksum));
    }
    const reader=preview(data,base);
    docs.append(reader.root);
    $('#contract-body').replaceChildren(heading,meta,box('contract-columns',docs,signoff(data,base,reader)));
  }
  function bind() {
    $('#contract-new').addEventListener('click',openIntake);
    const search=$('#contract-search');
    search.addEventListener('submit',event=>{
      event.preventDefault();location.hash=linkToDesk($('#contract-query').value.trim(),$('#contract-status-filter').value);
    });
    $('#contract-status-filter').addEventListener('change',()=>search.requestSubmit());
    const form=$('#contract-create-form'),error=$('#contract-create-error');
    const zone=$('#contract-upload-zone'), fileInput=form.elements.files;
    fileInput.addEventListener('change',renderChosenFiles);
    if (zone) {
      zone.addEventListener('dragover',event=>{event.preventDefault();zone.classList.add('drag-over');});
      zone.addEventListener('dragleave',()=>zone.classList.remove('drag-over'));
      zone.addEventListener('drop',event=>{
        event.preventDefault();zone.classList.remove('drag-over');
        if (!event.dataTransfer?.files?.length) return;
        const dt=new DataTransfer();
        for (const f of fileInput.files) dt.items.add(f);
        for (const f of event.dataTransfer.files) dt.items.add(f);
        fileInput.files=dt.files;
        renderChosenFiles();
        createKey=crypto.randomUUID();
      });
    }
    form.addEventListener('input',()=>{createKey=crypto.randomUUID();});
    form.addEventListener('submit',async event=>{
      event.preventDefault();
      const button=form.querySelector('[type=submit]'), files=[...form.elements.files.files];
      if (files.length>12 || files.some(f=>f.size>16*1024**2) || files.reduce((sum,f)=>sum+f.size,0)>48*1024**2) {
        error.textContent='最多 12 份，单份 16 MiB，合计 48 MiB。';return;
      }
      const origin=Team.hash('contracts'),payload=new FormData(form);
      button.disabled=true;error.textContent='';
      try {
        const data=await api(endpoint(),{method:'POST',body:payload,headers:{'Idempotency-Key':createKey}});
        if (Team.hash('contracts')===origin && Team.route().page==='contracts' && $('#contract-upload-dialog').open) {
          $('#contract-upload-dialog').close();location.hash=Team.hash('contract/'+data.id);
        }
      } catch (problem) {error.textContent=problem.message;}
      finally {button.disabled=false;}
    });
  }
  return {bind,clear,openIntake,list,detail};
})();
