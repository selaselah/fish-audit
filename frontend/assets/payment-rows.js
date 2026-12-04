// The selection is a view of one issued payment, kept in the link with its revision.
const PaymentRows = (() => {
  let current;
  const amount=value=>'¥'+PaymentApplication.display(PaymentApplication.cents(value));
  const names={F02:'收款依据',F03:'本期应付',F04:'付款前提',F05:'共用账号',F06:'费用期间',H05:'付款条件'};
  const states={ok:'相符',missing:'待补证',issue:'有问题',risk:'有风险'};
  const partyFields={buyer:'合同买方',seller:'合同卖方',contract_id:'合同编号'};

  function accountDigits(value) {
    if (!/^[0-9０-９]+(?:[ 　－-]+[0-9０-９]+)*$/u.test(value)) return '';
    const digits=value.normalize('NFKC').replace(/[ -]/g,'');
    return /^[0-9]{6,34}$/.test(digits)?digits:'';
  }

  const accountSuffix=value=>accountDigits(value).slice(-4);

  function openSource(line,account=false) {
    PaymentChat.closeInspectionDrawer();
    if (line) {if(current?.line) current.change(String(line));else reveal(String(line));}
    const source=document.getElementById(line?'payment-recipient-'+line:'payment-request-summary');
    if (!source || source.hidden) return;
    const field=account && source.querySelector('.payment-row-account');
    if (field && field.getAttribute('aria-pressed')!=='true') field.click();
    const target=field || source;
    target.focus({preventScroll:true});target.scrollIntoView({block:'center'});
  }

  function accountTable(item,graph) {
    const rows=graph.payment_request?.recipients;
    if (!rows) return null;
    const table=el('table'), head=table.createTHead().insertRow(), body=table.createTBody();
    table.setAttribute('aria-label','共同填报此账号的收款行');
    for (const title of ['提单行','收款人','填报账号']) {const th=el('th',title);th.scope='col';head.append(th);}
    const cells=[];
    for (const ref of item.evidence) {
      const match=/^payment\/recipient\/([1-9]\d*)$/.exec(ref);
      const n=match && Number(match[1]), row=n && rows[n-1];
      if (!row?.account) return null;
      const tr=body.insertRow(), jump=action('第 '+n+' 行',()=>openSource(n,true),'text-button');
      jump.setAttribute('aria-label','查看提单第 '+n+' 行的填报账号');
      tr.insertCell().append(jump);tr.insertCell().textContent=row.name;
      const cell=tr.insertCell(), masked='尾号 '+accountSuffix(row.account);
      cell.textContent=masked;cells.push({cell,masked,raw:row.account});
    }
    const frame=box('shared-account-list',table);
    frame.tabIndex=0;frame.setAttribute('role','region');frame.setAttribute('aria-label','收款明细，可滚动');
    const panel=box('shared-accounts',box('shared-account-heading',el('strong','原始提单'),accountToggle(cells)),frame);
    panel.dataset.accountFinding=item.id;
    return panel;
  }

  function accountToggle(cells) {
    const toggle=action('显示完整账号',()=>{
      const show=toggle.getAttribute('aria-pressed')!=='true';
      toggle.setAttribute('aria-pressed',String(show));
      for (const {cell,masked,raw} of cells) cell.textContent=show?raw:masked;
    },'shared-account-toggle');
    toggle.setAttribute('aria-pressed','false');
    return toggle;
  }

  function contractAccount(item,graph) {
    if (item.rule!=='F02' || !item.version || item.version<'2026.11.29.18') return null;
    const index=graphIndex(graph), refs=new Set(item.evidence);
    const recipients=item.evidence.map(ref=>index.nodes.get(ref)).filter(n=>n?.type==='payment_recipient');
    const line=recipients[0]?.line, row=graph.payment_request?.recipients[line-1];
    if (!row || recipients.length!==1) return null;
    const fold=lazyFold('核对提单与合同账号',()=>{
      const table=el('table'), head=table.createTHead().insertRow(), body=table.createTBody(), cells=[];
      table.setAttribute('aria-label','提单与合同账号原文');
      for (const title of ['记录来源','账号原文']) {const th=el('th',title);th.scope='col';head.append(th);}
      function add(source,raw,digits,status) {
        const tr=body.insertRow(), label=tr.insertCell(), cell=tr.insertCell();
        label.append(source);
        if (status) label.append(tag(status));
        const masked=digits?'尾号 '+digits.slice(-4):raw?'字符待核':'未提供';
        cell.textContent=masked;cells.push({cell,masked,raw:raw || '未提供'});
      }
      const declared=accountDigits(row.account);
      add(action('提单第 '+line+' 行',()=>openSource(line,true),'text-button'),row.account,declared);
      const printed=new Set();
      function digitsIn(raw) {
        return accountDigits(raw.trim().replace(/^(?:合同约定收款账号|约定收款账号|合同收款账号)\s*[:：]\s*/u,'').replace(/[。;；]+$/u,'').trim());
      }
      for (const ref of refs) {
        const f=index.facts.get(ref);
        if (f?.field!=='contract_account' || !item.scope.includes(f.unit || f.doc)) continue;
        const text=f.source_line?.text || f.quote, digits=digitsIn(text);
        const where=f.source_line?' · 第 '+f.source_line.number+' 行':' · 核图引文';
        const source=Team.paperLink(f.name+' · 第 '+f.page+' 页'+where,state.detail.id,'source-jump',
          new URLSearchParams({rev:String(state.bundle.rev),payrow:String(line),fact:f.id}));
        add(source,text,digits,f.status);printed.add(digits);
        if (digits!==accountDigits(f.value) || !digits && text!==f.value) {
          add(el('small',f.amendment?'人工补正值':'模型抄录值'),f.value,accountDigits(f.value));
        }
      }
      for (const gap of graph.gaps) {
        if (!refs.has(gap.id) || gap.field!=='contract_account' || !gap.quote ||
            !item.scope.some(unit=>unit===gap.doc || unit==='unit/'+gap.doc+'/p'+gap.page)) continue;
        const name=index.documents.get(gap.doc).name;
        add(action(name+' · 第 '+gap.page+' 页第 '+gap.line+' 行',()=>openPage(gap.doc,gap.page,null,gap.line),'text-button'),gap.quote,digitsIn(gap.quote),'missing');
      }
      if (cells.length===1) add(el('span','合同收款账号'),'','');
      const panel=box('shared-accounts contract-account-proof',box('shared-account-heading',el('strong','原始记录'),accountToggle(cells)),
        box('shared-account-list',table));
      if (item.status==='risk' && declared && printed.size===1) {
        const [number]=printed;
        if (number && number!==declared) {
          let pos=0;while (declared[pos]===number[pos]) pos++;
          panel.append(el('p','从左起第 '+(pos+1)+' 位开始不同。','small'));
        }
      }
      return [panel];
    });
    fold.dataset.contractAccount=item.id;
    return fold;
  }

  function pin(caseId,rev,key,tab,preview) {
    const params=new URLSearchParams();
    if (rev) {
      params.set('rev',rev);
      if (key) params.set('payrow',key);
      const ref=preview || (tab==='evidence' && AttachmentPreview.remembered(state.bundle.report.graph,key));
      if (tab!=='report' || ref) params.set('walktab',tab);
      if (ref) params.set('preview',ref);
    }
    history.replaceState(history.state,'',Team.hash('case/'+caseId+(params.size?'?'+params:'')));
    state.openedCitation=location.hash;
  }

  function clear() {
    current?.tabs.disconnect();
    current=null;
    const dialog=$('#payment-row-dialog');
    if (dialog.open) dialog.close();
    $('#payment-row-proof').replaceChildren();
    const nav=$('#payment-row-nav'), desk=$('#payment-review-desk');
    nav.hidden=true;nav.replaceChildren();
    requestSummary(null);
    desk.removeAttribute('role');desk.removeAttribute('aria-labelledby');
    const panel=$('#payment-sheet');
    panel.hidden=true;panel.replaceChildren();delete panel.dataset.payrow;delete panel.dataset.revision;delete panel.dataset.caseId;
  }

  function requestSummary(request) {
    $('#payment-request-summary').hidden=!request;
    $('#payment-request-payer').textContent=request?.payer || '';
    $('#payment-request-type').textContent=request?PaymentBatchForm.kind(request.recipients):'';
    const names=new Set(request?.recipients.map(row=>row.name));
    $('#payment-payee-field').hidden=names.size!==1;
    $('#payment-request-payee').textContent=names.size===1?[...names][0]:'';
    $('#payment-request-total').textContent=request?amount(request.total):'';
    $('#payment-request-currency').textContent=request?.currency || '';
  }

  function rowTabs(rows,overview,change,kind='付款行') {
    const nav=$('#payment-row-nav'), desk=$('#payment-review-desk');
    const strip=box('payment-row-tabs');
    strip.setAttribute('role','tablist');strip.setAttribute('aria-label',kind);
    const buttons=new Map();
    let active;
    function add(key,label,description) {
      const button=action('',()=>change(key),'payment-row-tab');
      button.id='payment-row-tab-'+buttons.size;button.dataset.rowKey=key;
      if(key.startsWith('line/')) button.dataset.expenseTab=key.slice(5);
      button.setAttribute('role','tab');button.setAttribute('aria-controls',desk.id);
      button.setAttribute('aria-selected','false');button.tabIndex=-1;
      button.title=description;
      if (key) button.append(el('span',String(buttons.size),'row-tab-number'));
      button.append(el('span',label,'row-tab-name'));
      if (!key) button.append(el('span',rows.length+' 行','row-tab-count'));
      buttons.set(key,button);strip.append(button);
    }
    add('',overview,overview+'，共 '+rows.length+' 行');
    rows.forEach((row,index)=>add(row.key,row.name,'第 '+(index+1)+' 行，'+row.name+'，'+row.amount));

    function scrollButton(direction,label) {
      const button=action('',()=>strip.scrollBy({left:direction*strip.clientWidth*.8}),'row-tabs-scroll');
      button.setAttribute('aria-label',label);button.title=label;button.append(glyph('chevron-down'));
      return button;
    }
    const back=scrollButton(-1,'向左滚动'+kind+'标签'), forward=scrollButton(1,'向右滚动'+kind+'标签');
    const arrows=box('row-tabs-arrows',back,forward);
    arrows.hidden=true;nav.hidden=false;nav.replaceChildren(strip,arrows);
    desk.setAttribute('role','tabpanel');
    function scrollState() {
      back.disabled=strip.scrollLeft<=1;
      forward.disabled=strip.scrollLeft+strip.clientWidth>=strip.scrollWidth-1;
    }
    function keepVisible() {
      if (!active) return;
      const view=strip.getBoundingClientRect(), tab=active.getBoundingClientRect();
      if (tab.left<view.left) strip.scrollLeft+=tab.left-view.left;
      else if (tab.right>view.right) strip.scrollLeft+=tab.right-view.right;
    }
    const observer=new ResizeObserver(()=>{
      arrows.hidden=strip.scrollWidth<=nav.clientWidth+1;
      keepVisible();scrollState();
    });
    observer.observe(nav);
    strip.addEventListener('scroll',scrollState,{passive:true});
    strip.addEventListener('keydown',event=>{
      if (event.altKey || event.ctrlKey || event.metaKey) return;
      const index=[...strip.children].indexOf(event.target), total=buttons.size;
      const next={ArrowLeft:(index-1+total)%total,ArrowRight:(index+1)%total,Home:0,End:total-1}[event.key];
      if (next===undefined || index<0) return;
      event.preventDefault();
      const button=strip.children[next];button.focus({preventScroll:true});button.click();
    });
    return {
      select(key) {
        if (active) {active.setAttribute('aria-selected','false');active.tabIndex=-1;}
        active=buttons.get(key);active.setAttribute('aria-selected','true');active.tabIndex=0;
        desk.setAttribute('aria-labelledby',active.id);keepVisible();scrollState();
      },
      focus() {active?.focus();},
      disconnect() {observer.disconnect();}
    };
  }

  function render(detail,bundle) {
    const panel=$('#payment-sheet');
    const params=Team.route().params;
    let requested=params.get('payrow') || '';
    if(!bundle && !params.has('run')) {
      const temporary=current?.caseId===detail.id && !(detail.can_review && PaymentRun.active(detail));
      requested=temporary?current.localKey || '':'';
    }
    if (current?.caseId===detail.id && current.bundle===bundle && current.canReview===detail.can_review) {
      current.show(requested);return;
    }
    const request=bundle?bundle.report.graph.payment_request:detail.payment_request;
    const index=bundle && graphIndex(bundle.report.graph);
    const issued=new Map((bundle?.payment_rows || []).map(row=>[row.key,row]));
    const findings=new Map((bundle?.report.findings || []).map(f=>[f.id,f]));
    const rows=request?request.recipients.map((entry,i)=>{
      const key=String(i+1);
      return {key,number:i+1,entry,name:entry.name,amount:amount(entry.amount),location:issued.get(key)};
    }):[...issued.values()].map((location,i)=>{
      const fields=Object.fromEntries(Object.entries(location.fields).map(([key,id])=>[key,index.facts.get(id)]));
      const title=index.facts.get(location.title);
      const unit=fields.unit?.value, printed=fields.transfer_amount?.value;
      return {key:location.key,number:i+1,name:fields.payee?.value || '收款人待核',amount:printed?(printed+(unit && !printed.endsWith(unit)?' '+unit:'')):'金额待核',
        fields,title,location};
    });
    if (!rows.length && !requested) {clear();return;}
    panel.hidden=false;panel.dataset.caseId=detail.id;panel.dataset.revision=String(bundle?.rev || '');
    panel.setAttribute('aria-label',request?'收款明细':'历史付款凭证');
    requestSummary(request);
    current?.tabs.disconnect();
    const message=el('p','','small payment-row-message');message.setAttribute('role','status');
    const allLines=(bundle || request?.expense_lines) && request?.recipients.every(r=>r.expenses?.length)?PaymentBatchDesk.lines(request,bundle):[];
    panel.setAttribute('aria-label',allLines.length?'费用与收款分配':request?'收款明细':'历史付款凭证');
    const choices=allLines.length?allLines.map(l=>({key:'line/'+l.number,name:l.description,amount:amount(l.amount)})):rows;
    const tabs=rowTabs(choices,request?'整笔付款':'全部凭证',key=>{
      if(allLines.length) {selectLine(key?Number(key.slice(5)):0);return;}
      if (key!==panel.dataset.payrow || !message.hidden) change(key);
    },allLines.length?'费用行':'付款行');
    const columns=request?['收款人','本行金额','收款账号','合同编号','明细']:['收款人','回单金额','币种','付款人','付款日期','款项用途','原页','明细'];
    const {frame,body}=PaymentApplication.table(request?'收款明细':'凭证中的付款行',columns);
    frame.classList.add('payment-payees');body.id='payment-row-content';
    const expenses=request?box('payment-expense-area'):null;
    panel.replaceChildren(message,frame);
    if (expenses) panel.append(expenses);
    if (!request) panel.prepend(box('payment-sheet-head',el('h2','付款凭证'),el('small','R'+bundle.rev+' · 回单原文')));

    function linkTo(label,row,params) {
      const query=new URLSearchParams({rev:String(bundle.rev),payrow:row.key,...params});
      return Team.paperLink(label,detail.id,'source-jump',query);
    }

    function accountButton(row) {
      const raw=row.entry.account, suffix=accountSuffix(raw);
      const masked=suffix?'尾号 '+suffix:'查看原值';
      const button=action(masked,()=>{
        const show=button.getAttribute('aria-pressed')!=='true';
        button.setAttribute('aria-pressed',String(show));button.textContent=show?raw:masked;
      },'payment-row-account row-cell-button');
      button.setAttribute('aria-pressed','false');button.title='显示或收起第 '+row.number+' 行填报的完整账号';
      return button;
    }
    function openDetails(row) {
      const dialog=$('#payment-row-dialog'), proof=$('#payment-row-proof');
      Object.assign(dialog.dataset,{caseId:detail.id,revision:String(bundle?.rev || ''),payrow:row.key});
      $('#payment-row-dialog-title').textContent='第 '+row.number+' 行 · '+row.name;
      const meta=el('dl','','row-proof-values');
      function add(label,value) {const dd=el('dd');dd.append(value);meta.append(box('',el('dt',label),dd));}
      add(request?'本行金额':'回单金额',row.amount);
      if (row.entry) {
        add('填报收款账号',row.entry.account?accountButton(row):'未填报');
        add('填报合同号',row.entry.reference || '未填报');
      }
      proof.replaceChildren(meta);
      const sources=row.title?[row.title,...Object.values(row.fields)]: (row.location?.sources || []).map(id=>index.facts.get(id));
      if (sources.length) {
        const items=box('row-proof-links');
        for (const fact of new Set(sources.filter(Boolean))) {
          items.append(linkTo((partyFields[fact.field] || fact.label)+' · '+fact.value,row,{fact:fact.id}));
        }
        proof.append(el('h3','原件引文'),items);
      }
      const checks=(row.location?.checks || []).map(id=>findings.get(id)).filter(Boolean);
      if (bundle?.report.graph.payment_contract_scope==='payment-recipient-contract/2') {
        const pending=new Map(), gaps=bundle.report.graph.gaps || [];
        for (const f of checks) {
          if (f.status!=='missing' || !['F02','F03'].includes(f.rule)) continue;
          for (const ref of f.evidence) {
            const fact=index.facts.get(ref);
            if (fact && Object.hasOwn(partyFields,fact.field) && !f.scope.includes(fact.unit || fact.doc)) {
              const printed=fact.source_line?.text || fact.quote;
              pending.set(ref,linkTo(printed+' · 第 '+fact.page+' 页',row,{fact:ref}));
            } else if (!fact && index.nodes.get(ref)?.type==='page') {
              for (const gap of gaps.filter(g=>g.id===ref && g.quote && g.line && Object.hasOwn(partyFields,g.field))) {
                if (f.scope.includes(gap.doc) || f.scope.includes('unit/'+ref)) continue;
                pending.set(ref+'/l'+gap.line,action(gap.quote+' · 第 '+gap.page+' 页',()=>{
                  dialog.close();openPage(gap.doc,gap.page,null,gap.line);
                },'text-button'));
              }
            }
          }
        }
        if (pending.size) {
          const items=box('row-proof-links row-identity-review');
          items.append(...pending.values());
          proof.append(el('h3','归属待核的引文'),items);
        }
      }
      if (checks.length) {
        const items=box('row-proof-links');
        for (const f of checks) items.append(linkTo((names[f.rule] || f.title)+' · '+(states[f.status] || statusName(f.status)),row,{finding:f.id}));
        proof.append(el('h3','本行检查'),items);
      }
      if (!bundle) proof.append(el('p','审核完成后可查看本行引文和检查。','small'));
      dialog.showModal();
    }
    function rowItem(row,selected) {
      const item=el('tr');item.tabIndex=-1;
      item.id=request?'payment-recipient-'+row.key:'payment-receipt-'+row.key.replaceAll('/','-');
      item.dataset.caseField=(request?'收款人':'凭证收款人')+' · '+row.name;
      const who=el('th','','payee-name');who.scope='row';
      const name=el('strong');
      if (!selected) name.append(action(row.name,()=>{change(row.key);tabs.focus();},'row-cell-button'));
      else if (row.fields?.payee) name.append(linkTo(row.name,row,{fact:row.fields.payee.id}));
      else name.textContent=row.name;
      name.title=row.name;who.append(el('span',String(row.number),'payee-number'),name);item.append(who);
      const value=el('strong',row.amount), money=item.insertCell();
      money.className='payee-amount';money.append(value);
      if (row.fields?.transfer_amount) value.replaceChildren(linkTo(row.amount,row,{fact:row.fields.transfer_amount.id}));
      if (row.entry) {
        item.insertCell().append(row.entry.account?accountButton(row):'未填报');
        const ref=el('span',row.entry.reference || '未填报','row-cell-value');
        ref.title=ref.textContent;item.insertCell().append(ref);
      } else {
        for (const field of ['currency','payer','paid_on','payment_designation']) {
          const f=row.fields[field], cell=item.insertCell();
          if (f) {const a=linkTo(f.value,row,{fact:f.id});a.title=f.value;cell.append(a);}
          else cell.textContent=field==='currency'?'币种待核':'待核';
        }
        const doc=index.documents.get(row.title.doc);
        const original=linkTo(doc.name+' · 第 '+row.title.page+' 页',row,{fact:row.title.id});
        original.title=original.textContent;item.insertCell().append(original);
      }
      const button=action('查看',()=>openDetails(row),'row-cell-button row-evidence-button');
      button.setAttribute('aria-label','查看第 '+row.number+' 行明细与依据');button.setAttribute('aria-haspopup','dialog');
      item.insertCell().append(button);return item;
    }

    let last;
    function show(key) {
      const row=rows.find(row=>row.key===key), params=Team.route().params;
      const fact=params.get('fact'), finding=params.get('finding');
      const source=row?.location;
      const member=params.get('quality_fee') || params.get('expense') || params.get('run_fee');
      const selectedLine=PaymentBatchDesk.selected(allLines,params);
      const outside=source && (fact && !source.facts.includes(fact) ||
        finding && !source.checks.includes(finding) && !source.terms?.includes(finding));
      const notice=outside?'所打开的引文或检查未归属此行，当前显示整版底稿。':
        key && !row?'本版没有所选付款行，已显示全部记录。':
        params.has('expense_line') && !selectedLine?'此版没有对应的费用行。':'';
      const fingerprint=JSON.stringify([key,selectedLine?.number,member]);
      if (fingerprint===last && message.textContent===notice) return;
      last=fingerprint;
      current.line=outside?null:selectedLine;
      current.lineScope=PaymentBatchDesk.evidenceScope(bundle,current.line,member);
      const selected=outside?null:row;
      current.scope=null;
      if (selected?.location) {
        const location=selected.location, refs=new Set(location.facts), pages=new Map();
        function addPage(doc,number) {
          if (!pages.has(doc)) pages.set(doc,new Set());
          pages.get(doc).add(number);
        }
        for (const id of refs) {
          const fact=index.facts.get(id);
          if (fact) addPage(fact.doc,fact.page);
        }
        for (const page of location.cited_pages || []) {
          if (index.nodes.get(page)?.type!=='page') continue;
          const [doc,number]=page.split('/p');
          addPage(doc,Number(number));
        }
        current.scope={key,refs,pages,terms:new Set(location.terms),checks:new Set([...location.checks,...(location.terms || [])]),
          preferred:location.title || location.sources?.[0] || location.facts[0],whole:request?'整笔付款':'整版底稿'};
      }
      panel.dataset.payrow=selected?.key || '';
      tabs.select(allLines.length?(current.line?'line/'+current.line.number:''):panel.dataset.payrow);
      panel.dataset.expenseLine=current.line?String(current.line.number):'';
      message.textContent=notice;
      message.hidden=!message.textContent;
      const feeSheet=allLines.length && (current.line || !selected);
      frame.hidden=!!feeSheet;
      body.replaceChildren(...(feeSheet?[]:selected?[selected]:rows).map(row=>rowItem(row,!!selected)));
      if(expenses) expenses.replaceChildren(feeSheet?PaymentBatchDesk.sheet(request,bundle,allLines,current.line,detail,selectLine):
        PaymentExpenses.sheet(request,bundle,selected?.key));
      frame.scrollTop=0;frame.scrollLeft=0;
    }
    function change(key) {
      if (!['evidence','reviewlog'].includes(state.tab)) state.tab='report';
      if(!bundle && detail.can_review && PaymentRun.active(detail)) {
        history.replaceState(history.state,'',Team.hash('case/'+detail.id+'?'+PaymentRun.parameters(detail.rev+1,key)));
      } else pin(detail.id,bundle?.rev,key,state.tab);
      if (!bundle) current.localKey=key;
      show(key);
      renderCase();
      dispatchEvent(new Event('payment-row-change'));
    }
    current={caseId:detail.id,canReview:detail.can_review,bundle,show,change,tabs,lines:allLines};
    show(requested);
  }
  function selectLine(number,quality=false) {
    if (!current || number && !current.lines.some(line=>line.number===number)) return;
    const detail=state.detail,rev=current.bundle?.rev;
    const params=new URLSearchParams();
    if(rev) params.set('rev',rev);
    else if(detail.can_review && PaymentRun.active(detail)) params.set('run',detail.rev+1);
    if(number) params.set('expense_line',number);
    if(quality && rev) params.set('quality_tab','rules');
    current.localKey='';
    state.tab='report';
    history.replaceState(history.state,'',Team.hash('case/'+detail.id+(params.size?'?'+params:'')));
    state.openedCitation=location.hash;
    current.show('');
    renderCase();
    dispatchEvent(new Event('payment-row-change'));
  }
  function line() {return current && current.caseId===state.detail?.id?current.line:null;}
  function openAllocation(key) {
    const fee=current?.lines.find(item=>item.allocations.some(a=>a.key===key));
    if(!fee) return;
    PaymentChat.closeInspectionDrawer();
    if(current.line?.number!==fee.number) selectLine(fee.number);
    const row=$('#payment-sheet').querySelector('tr[data-split-key="'+CSS.escape(key)+'"]');
    if(row) {row.tabIndex=-1;row.focus({preventScroll:true});row.scrollIntoView({block:'center'});}
  }
  function documentScope() {return current?.lineScope || scope();}
  function reveal(key) {
    if (current && ($('#payment-sheet').dataset.payrow!==key || !key && current.line)) current.change(key);
  }
  function wholeButton() {
    return action('查看'+(documentScope()?.whole || '整笔付款'),()=>{
      reveal('');current.tabs.focus();
    },'text-button');
  }
  function scope() {return current?.bundle===state.bundle ? current?.scope : null;}
  function pinTab(tab,preview) {
    if (!state.bundle) return;
    const sheet=$('#payment-original');
    const lastPage=sheet.dataset.reviewPage, key=scope()?.key;
    const field=tab==='evidence'?AttachmentPreview.remembered(state.bundle.report.graph,key):null;
    const saved=tab==='evidence'?(field && (!lastPage || field.split('/').slice(0,2).join('/')===lastPage)?field:lastPage):
      tab==='report'?(sheet.dataset.reviewFact || lastPage):null;
    const selected=line(), ref=preview || saved;
    if(selected && tab==='report') {
      const params=new URLSearchParams({rev:state.bundle.rev});
      const member=current.lineScope?.member;
      if(member && key) {params.set('payrow',key);params.set('quality_fee',member);params.set('quality_tab','rules');}
      else params.set('expense_line',selected.number);
      if(ref) {params.set('walktab','report');params.set('preview',ref);}
      history.replaceState(history.state,'',Team.hash('case/'+state.detail.id+'?'+params));state.openedCitation=location.hash;
    } else pin(state.detail.id,state.bundle.rev,key,tab,ref);
  }
  return {render,clear,reveal,scope,line,selectLine,openAllocation,documentScope,wholeButton,pinTab,accountTable,contractAccount,openSource};
})();
