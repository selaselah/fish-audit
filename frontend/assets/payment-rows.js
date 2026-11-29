// The selection is a view of one issued payment, kept in the link with its revision.
const PaymentRows = (() => {
  let current;
  const amount=value=>'¥'+PaymentApplication.display(PaymentApplication.cents(value));
  const names={F02:'收款依据',F03:'本期应付',F04:'付款前提',F05:'共用账号',H05:'付款条件'};
  const states={ok:'相符',missing:'待补证',issue:'有问题',risk:'有风险'};
  const partyFields={buyer:'合同买方',seller:'合同卖方',contract_id:'合同编号'};

  function accountDigits(value) {
    if (!/^[0-9０-９]+(?:[ 　－-]+[0-9０-９]+)*$/u.test(value)) return '';
    const digits=value.normalize('NFKC').replace(/[ -]/g,'');
    return /^[0-9]{6,34}$/.test(digits)?digits:'';
  }

  const accountSuffix=value=>accountDigits(value).slice(-4);

  function openSource(line,account=false) {
    reveal(line?String(line):'');
    const source=document.getElementById(line?'payment-recipient-'+line:'payment-sheet');
    if (!source || source.hidden) return;
    const field=account && source.querySelector('.payment-row-account');
    if (field) field.open=true;
    const target=field?field.querySelector('summary'):source;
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
    if (cells.length>4) {frame.tabIndex=0;frame.setAttribute('role','region');frame.setAttribute('aria-label','收款明细，可滚动');}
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
    const nav=$('#payment-row-nav'), desk=$('#payment-review-desk');
    nav.hidden=true;nav.replaceChildren();
    desk.removeAttribute('role');desk.removeAttribute('aria-labelledby');
    const panel=$('#payment-sheet');
    panel.hidden=true;panel.replaceChildren();delete panel.dataset.payrow;delete panel.dataset.revision;delete panel.dataset.caseId;
  }

  function rowTabs(rows,overview,change) {
    const nav=$('#payment-row-nav'), desk=$('#payment-review-desk');
    const strip=box('payment-row-tabs');
    strip.setAttribute('role','tablist');strip.setAttribute('aria-label','付款行');
    const buttons=new Map();
    let active;
    function add(key,label,description) {
      const button=action('',()=>change(key),'payment-row-tab');
      button.id='payment-row-tab-'+buttons.size;button.dataset.rowKey=key;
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
    const back=scrollButton(-1,'向左滚动付款行标签'), forward=scrollButton(1,'向右滚动付款行标签');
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
    const requested=bundle ? Team.route().params.get('payrow') || '' : current?.caseId===detail.id ? current.localKey || '' : '';
    if (current?.caseId===detail.id && current.bundle===bundle) {
      current.show(requested);return;
    }
    const request=bundle?bundle.report.graph.payment_request:detail.payment_request;
    const index=bundle && graphIndex(bundle.report.graph);
    const issued=new Map((bundle?.payment_rows || []).map(row=>[row.key,row]));
    const findings=new Map((bundle?.report.findings || []).map(f=>[f.id,f]));
    const rows=request?request.recipients.map((entry,i)=>{
      const key=String(i+1);
      return {key,entry,name:entry.name,amount:amount(entry.amount),location:issued.get(key)};
    }):[...issued.values()].map(location=>{
      const fields=Object.fromEntries(Object.entries(location.fields).map(([key,id])=>[key,index.facts.get(id)]));
      const title=index.facts.get(location.title);
      const unit=fields.unit?.value, printed=fields.transfer_amount?.value;
      return {key:location.key,name:fields.payee?.value || '收款人待核',amount:printed?(printed+(unit && !printed.endsWith(unit)?' '+unit:'')):'金额待核',
        fields,title,location};
    });
    if (!rows.length && !requested) {clear();return;}
    panel.hidden=false;panel.dataset.caseId=detail.id;panel.dataset.revision=String(bundle?.rev || '');
    panel.setAttribute('aria-label',request?'本次付款':'历史付款凭证');
    const heading=request
      ?box('payment-sheet-head',box('',el('small','付款主体'),el('h2',request.payer)),box('payment-total',el('small','申请总额 · 人民币 '+request.currency),el('strong',amount(request.total))))
      :box('payment-sheet-head',el('h2','付款凭证'),el('small','R'+bundle.rev+' · 回单原文'));
    current?.tabs.disconnect();
    const message=el('p','','small payment-row-message');message.setAttribute('role','status');
    const tabs=rowTabs(rows,request?'整笔付款':'全部凭证',key=>{
      if (key!==panel.dataset.payrow || !message.hidden) change(key);
    });
    const list=el('ol','','payment-payees');list.id='payment-row-content';list.setAttribute('aria-label',request?'收款明细':'凭证中的付款行');
    panel.replaceChildren(heading,message,list);

    function linkTo(label,row,params) {
      const query=new URLSearchParams({rev:String(bundle.rev),payrow:row.key,...params});
      return Team.paperLink(label,detail.id,'source-jump',query);
    }

    function rowItem(row,expanded) {
      const item=el('li');item.tabIndex=-1;
      item.id=request?'payment-recipient-'+row.key:'payment-receipt-'+row.key.replaceAll('/','-');
      item.dataset.caseField=(request?'收款人':'凭证收款人')+' · '+row.name;
      const name=el('strong');
      if (expanded) name.textContent=row.name;
      else {
        const choose=action(row.name,()=>{change(row.key);tabs.focus();},'row-name-button');
        choose.setAttribute('aria-label','查看付款行，'+row.name);name.append(choose);
      }
      const text=box('payee-name',el('small','收款人'),name), side=box('payee-amount',el('small',request?'本行申请金额':'回单金额'),el('strong',row.amount));
      if (request && !expanded) {
        item.append(text,side);
        return item;
      }
      if (row.entry) {
        if (row.entry.reference) text.append(el('small','填报合同号 · '+row.entry.reference));
        if (row.entry.account) {
          const suffix=accountSuffix(row.entry.account);
          const caption=suffix?'填报收款账号 · 尾号 '+suffix:'填报收款账号';
          const account=fold(caption,el('span',row.entry.account,'mono'));
          account.className='payment-row-account';text.append(account);
        }
        else text.append(el('small','收款账号未填报'));
        if (expanded && row.location?.sources.length) {
          const links=box('row-source-links');
          for (const id of row.location.sources) {
            const fact=index.facts.get(id);
            if (fact) links.append(linkTo(partyFields[fact.field] || fact.label,row,{fact:id}));
          }
          if (links.childElementCount) text.append(links);
        }
      } else {
        const {title,fields}=row;
        const doc=index.documents.get(title.doc);
        const basics=el('dl','','receipt-basics');
        for (const [key,label] of [['payer','付款人'],['paid_on','付款日期'],['payment_designation','款项用途']]) {
          const f=fields[key];
          if (!f && key!=='payer') continue;
          const value=el('dd');
          if (f) value.append(linkTo(f.value,row,{fact:f.id}));
          else value.textContent='待核';
          basics.append(box('',el('dt',label),value));
        }
        text.append(basics);
        text.append(linkTo(doc.name+' · 第 '+title.page+' 页',row,{fact:title.id}));
        if (expanded && fields.payee) name.replaceChildren(linkTo(row.name,row,{fact:fields.payee.id}));
        if (fields.transfer_amount) side.querySelector('strong').replaceChildren(linkTo(row.amount,row,{fact:fields.transfer_amount.id}));
        const currency=el('small','币种待核');
        if (fields.currency) currency.replaceChildren('币种 · ',linkTo(fields.currency.value,row,{fact:fields.currency.id}));
        side.append(currency);
      }
      for (const id of row.location?.checks || []) {
        const finding=findings.get(id);
        if (!finding) continue;
        const jump=linkTo((names[finding.rule] || finding.title)+' · '+(states[finding.status] || statusName(finding.status)),row,{finding:id});
        jump.setAttribute('aria-label',row.name+'，'+jump.textContent);side.append(jump);
      }
      item.append(text,side);return item;
    }

    let last;
    function show(key) {
      const row=rows.find(row=>row.key===key), params=Team.route().params;
      const fact=params.get('fact'), finding=params.get('finding');
      const source=row?.location;
      const outside=source && (fact && !source.facts.includes(fact) ||
        finding && !source.checks.includes(finding) && !source.terms?.includes(finding));
      const notice=outside?'所打开的引文或检查未归属此行，当前显示整版底稿。':
        key && !row?'本版没有所选付款行，已显示全部记录。':'';
      if (key===last && message.textContent===notice) return;
      last=key;
      const selected=outside?null:row;
      current.scope=null;
      if (selected?.location) {
        const location=selected.location, refs=new Set(location.facts), pages=new Map();
        for (const id of refs) {
          const fact=index.facts.get(id);
          if (!fact) continue;
          if (!pages.has(fact.doc)) pages.set(fact.doc,new Set());
          pages.get(fact.doc).add(fact.page);
        }
        current.scope={key,refs,pages,terms:new Set(location.terms),checks:new Set([...location.checks,...(location.terms || [])]),
          preferred:location.title || location.sources?.[0],whole:request?'整笔付款':'整版底稿'};
      }
      panel.dataset.payrow=selected?.key || '';
      tabs.select(panel.dataset.payrow);
      message.textContent=notice;
      message.hidden=!message.textContent;
      list.replaceChildren(...(selected?[selected]:rows).map(row=>rowItem(row,!!selected)));
      list.classList.toggle('long-row-list',!selected && rows.length>4);
      if (!selected && rows.length>4) list.tabIndex=0;else list.removeAttribute('tabindex');
    }
    function change(key) {
      if (state.tab!=='evidence') state.tab='report';
      pin(detail.id,bundle?.rev,key,state.tab);
      if (!bundle) current.localKey=key;
      show(key);
      renderCase();
      dispatchEvent(new Event('payment-row-change'));
    }
    current={caseId:detail.id,bundle,show,change,tabs};
    show(requested);
  }
  function reveal(key) {
    if (current && $('#payment-sheet').dataset.payrow!==key) current.change(key);
  }
  function wholeButton() {
    return action('查看'+current.scope.whole,()=>{
      reveal('');current.tabs.focus();
    },'text-button');
  }
  function scope() {return current?.bundle===state.bundle ? current?.scope : null;}
  function pinTab(tab,preview) {
    if (!state.bundle) return;
    const sheet=$('#payment-original');
    const lastPage=sheet.dataset.reviewPage, key=scope()?.key;
    const field=tab==='evidence'?AttachmentPreview.remembered(state.bundle.report.graph,key):null;
    const saved=field && (!lastPage || field.split('/').slice(0,2).join('/')===lastPage)?field:lastPage;
    pin(state.detail.id,state.bundle.rev,key,tab,preview || saved);
  }
  return {render,clear,reveal,scope,wholeButton,pinTab,accountTable,contractAccount,openSource};
})();
