// The server selects references. Every amount, conclusion and citation is rendered from the pinned report.
const PaymentChat = (() => {
  const narrow=matchMedia('(max-width:1000px)');
  const labels={issue:'问题',risk:'风险',missing:'待补证',ok:'相符'};
  let current, initialized=false;

  function sourceRow(ctx,params) {
    if (params.payrow || ctx.row) return params.payrow || ctx.row.key;
    const fact=params.fact || (ctx.index.facts.has(params.preview)?params.preview:null);
    const page=params.preview || (params.walkdoc && params.walkdoc+'/p'+params.walkpage);
    const matches=(ctx.bundle.payment_rows || []).filter(row=>
      params.finding && (row.checks.includes(params.finding) || row.terms?.includes(params.finding)) ||
      fact && row.facts.includes(fact) ||
      !fact && page && (row.cited_pages?.includes(page) || row.facts.some(ref=>ref.startsWith(page+'/'))));
    return matches.length===1?matches[0].key:'';
  }
  function paperLink(ctx,text,params,cls='chat-link',openInPlace) {
    const payrow=sourceRow(ctx,params);
    const query=new URLSearchParams({rev:String(ctx.rev),...(payrow?{payrow}:{}),...params});
    const a=Team.paperLink(text,ctx.id,cls,query,openInPlace || (params.fact?target=>{
      const route=Team.route(), fact=ctx.index.facts.get(params.fact);
      if (!fact || current?.key!==ctx.key || route.id!==(Team.current?.id || null) || route.page!=='case/'+ctx.id ||
          state.bundle?.sha256!==ctx.bundle.sha256 || (PaymentRows.scope()?.key || '')!==payrow) return false;
      if ($('#payment-chat-drawer').open) closeDrawer();
      if (location.hash!==target) history.pushState(history.state,'',target);
      state.openedCitation=target;
      openPage(fact.doc,fact.page,fact.id);
      return true;
    }:undefined));
    if (!openInPlace) a.addEventListener('click',e=>{
      if (!e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey && $('#payment-chat-drawer').open) $('#payment-chat-drawer').close();
    });
    return a;
  }
  function findingLink(ctx,f) {
    const a=paperLink(ctx,'',{walktab:'report',finding:f.id},'chat-check');
    a.append(el('span',labels[f.status],'chat-severity '+f.status),el('span',f.title),el('span','›','chat-chevron'));
    return a;
  }
  function submittedSources(ctx,f) {
    const sources=[];
    const owner=PaymentInspection.findingExpense(ctx.bundle,f);
    const batch=ctx.bundle.expense_review?.payment_type==='batch';
    for (const ref of new Set(f.evidence)) {
      if (owner?.fee.key===ref && (!ctx.row || ctx.row.key===owner.group.row)) {
        sources.push(PaymentInspection.expenseSource(owner,'chat-source chat-submitted-source'));continue;
      }
      const node=ctx.index.nodes.get(ref);
      if(node?.type==='payment_expense_line' || node?.type==='payment_allocation') {
        if(f.rule==='I02' && node.type==='payment_allocation') {
          const place=PaymentChatScope.locate(ctx.bundle,ref);
          if(!place?.part) continue;
          const label='费用 '+place.line.number+' · '+place.line.description+' · ¥'+PaymentApplication.display(PaymentApplication.cents(place.part.amount));
          const params={rev:ctx.rev,payrow:place.part.row,quality_fee:ref,quality_tab:'rules'};
          const item=Team.paperLink(label,ctx.id,'chat-source chat-submitted-source',new URLSearchParams(params));
          item.dataset.invoiceAllocation=ref;item.setAttribute('aria-label',label+' · '+place.part.name);
          sources.push(item);continue;
        }
        const button=action(node.label+' · ¥'+node.amount,()=>node.type==='payment_expense_line'?PaymentRows.selectLine(node.line):openExpense(ref),'chat-source chat-submitted-source');
        sources.push(button);continue;
      }
      if (node?.type!=='payment_request' && node?.type!=='payment_recipient') continue;
      const line=node.type==='payment_recipient'?node.line:null;
      if (line && ctx.row && ctx.row.key!==String(line)) continue;
      const account=!!line && f.rule==='F05';
      const period=!line && f.rule==='F06', planned=!line && f.rule==='F11';
      const label=line?(batch?'申报收款人':'提单第 '+line+' 行')+' · '+node.label:period?'提单 · 费用期间':planned?'提单 · 计划付款日':'提单 · 付款主体与总额';
      const b=action(label,()=>{
        if (current?.key!==ctx.key) return;
        if ($('#payment-chat-drawer').open) closeDrawer();
        if (period || planned) PaymentDocuments.openApplicationDate(planned);
        else if(batch && owner?.group.row===String(line)) PaymentRows.openAllocation(owner.fee.key);
        else PaymentRows.openSource(line,account);
      },'chat-source chat-submitted-source');
      b.dataset.paymentSource=ref;
      if (account) b.setAttribute('aria-label',label+'，查看填报账号');
      sources.push(b);
    }
    if (sources.length<=2) return sources;
    const more=el('details','','chat-extra-sources');
    more.append(el('summary','其余 '+(sources.length-2)+' 条提单来源'),...sources.slice(2));
    return [...sources.slice(0,2),more];
  }
  function sourceLine(ctx,fact) {
    if (!fact || MandateOriginals.images.has(ctx.index.documents.get(fact.doc)?.ext)) return null;
    const line=fact.source_line;
    return Number.isSafeInteger(line?.number) && line.number>0 && line.text?line:null;
  }
  function originalPages(ctx,finding) {
    const pages=new Map();
    const dateRow=PaymentInspection.dateRow(ctx.bundle,finding);
    if (dateRow && !ctx.row) ctx=answerContext(ctx,dateRow) || ctx;
    for (const ref of new Set(finding.evidence)) {
      const fact=ctx.index.facts.get(ref);
      const pageRef=fact?fact.doc+'/p'+fact.page:ref;
      if ((!fact || dateRow) && ctx.index.nodes.get(pageRef)?.type!=='page') continue;
      if (ctx.row && (fact?!ctx.rowFacts.has(ref):!ctx.rowPages.has(pageRef))) continue;
      const doc=fact?.doc || pageRef.split('/')[0], number=fact?.page || Number(pageRef.slice(doc.length+2));
      const manifest=ctx.index.documents.get(doc);
      if(ctx.askDocument && doc!==ctx.askDocument) continue;
      if (!Number.isSafeInteger(number) || number<1 || !manifest || number>manifest.pages) continue;
      if (!pages.has(pageRef)) pages.set(pageRef,{ref:pageRef,doc,name:manifest.name,number,sources:[]});
      pages.get(pageRef).sources.push({ref,fact});
    }
    return [...pages.values()];
  }
  function nativePage(ctx,page) {
    return ctx.index.nodes.get(page.ref)?.layer==='text' && !MandateOriginals.images.has(ctx.index.documents.get(page.doc)?.ext);
  }
  function originalLink(ctx,page,{ref,fact},includePage,readerRow,heldLine,periodFinding) {
    const transcriptAt=PaymentTranscript.keyFor(fact);
    if (readerRow && !nativePage(ctx,page)) {ref=page.ref;fact=null;heldLine=null;}
    let params;
    if (heldLine) params={period_finding:periodFinding,walktab:'report',walkdoc:page.doc,walkpage:page.number,walkline:heldLine};
    else if (readerRow || ctx.inspection && ctx.bundle.report.graph.payment_request) params={walktab:'report',preview:fact?ref:page.ref};
    else params=fact?{fact:ref}:{walktab:'evidence',preview:page.ref};
    if (readerRow) params.payrow=readerRow;
    const link=paperLink(ctx,'',params,'chat-source chat-original-link',readerRow?target=>{
      if (current?.key!==ctx.key || state.bundle?.sha256!==ctx.bundle.sha256) return false;
      if (heldLine) {
        const bound=PaymentInspection.periodLineFromRoute(state.bundle,new URLSearchParams({rev:ctx.rev,...params}));
        if (!bound || PaymentRows.scope()?.key!==readerRow) return false;
        if (location.hash!==target) history.pushState(history.state,'',target);
        state.openedCitation=target;PaymentInspection.openPeriodLine(bound);return true;
      }
      PaymentReviewDesk.followInspection(fact,{doc:ctx.index.documents.get(page.doc),page:page.number});
      OriginalReader.open(ctx.index.documents.get(page.doc),page.number,{highlight:fact?.id,transcriptAt});
      return true;
    }:undefined);
    if (readerRow) {link.setAttribute('aria-haspopup','dialog');link.setAttribute('aria-controls','page-dialog');}
    link.dataset.originalRef=ref;
    const label=heldLine?'核对原行':fact?.label || fact?.field || '查看整页', line=heldLine || sourceLine(ctx,fact)?.number;
    const position=line?'第 '+line+' 行':'';
    const locator=[includePage?page.name+' · 第 '+page.number+' 页':'',position].filter(Boolean).join(' · ');
    const status=fact?.status && (fact.status!=='anchored' || !line)?statusName(fact.status):'';
    link.append(el('span',label),el('small',[locator,status].filter(Boolean).join(' · ')));
    if (!includePage) link.append(el('span',page.name+' · 第 '+page.number+' 页','visually-hidden'));
    link.title=ref;
    return link;
  }
  function periodComparison(ctx,f,pages,used=new Set()) {
    const owner=PaymentInspection.findingExpense(ctx.bundle,f), bindings=new Map(), byPage=new Map(pages.map(p=>[p.ref,p]));
    const shown=new Set();
    for (const page of pages) for (const source of page.sources) bindings.set(source.ref,{page,source});
    const row=PaymentInspection.dateRow(ctx.bundle,f);
    if (!row) return null;
    function originals(refs,lines=[]) {
      const cited=[...new Set(refs)].map(ref=>bindings.get(ref)).filter(Boolean);
      for (const {source} of cited) used.add(source.ref);
      const excerpts=new Map();
      for (const note of lines || []) {
        if (!Number.isSafeInteger(note?.page) || !Number.isSafeInteger(note.line) || note.line<1 || typeof note.quote!=='string' || !note.quote.trim()) continue;
        const page=byPage.get(note.doc+'/p'+note.page);
        if (!page || !nativePage(ctx,page) || refs.length && !cited.some(b=>b.page===page)) continue;
        const source=page.sources.find(s=>s.fact?.source_line?.number===note.line && s.fact.source_line.text===note.quote) || {ref:page.ref};
        const location=page.ref+'/l'+note.line, key=JSON.stringify([location,note.quote]);
        if (!excerpts.has(key)) {
          excerpts.set(key,{page,source,note,linked:!shown.has(location)});
          shown.add(location);shown.add(page.ref);shown.add(source.ref);used.add(page.ref);used.add(source.ref);
        }
      }
      const links=[];
      for (const {page,source} of cited) {
        const ref=nativePage(ctx,page)?source.ref:page.ref;
        used.add(ref);
        if (!shown.has(ref)) {links.push(originalLink(ctx,page,source,true,row));shown.add(ref);}
      }
      if (!excerpts.size) return links;
      const fold=lazyFold('查看原文（'+excerpts.size+' 条）',()=>[
        ...[...excerpts.values()].map(({page,source,note,linked})=>box('quality-guide-proof',
          linked?originalLink(ctx,page,source,true,row,note.line,f.id):el('small',page.name+' · 第 '+page.number+' 页 · 第 '+note.line+' 行'),
          el('blockquote',note.quote))),...links
      ]);
      fold.className='expense-hold-originals';
      return [fold];
    }
    return f.rule==='F11'?PaymentInspection.plannedDate(ctx,f,originals):PaymentInspection.servicePeriod(ctx,f,owner,originals);
  }
  function acceptanceSource(ctx,note,marker) {
    const fact=AcceptanceOpinion.observation(note,ctx.bundle.report.graph);
    const params=fact?{fact:fact.id}:{walkdoc:note.doc,walkpage:note.page,...(note.line?{walkline:note.line}:{})};
    const link=paperLink(ctx,'',params,'chat-source chat-original-link');
    link.append(el('span',ctx.index.documents.get(note.doc).name),
      el('small','第 '+note.page+' 页'+(note.line?' · 第 '+note.line+' 行':fact?' · '+statusName(fact.status):' · 核对整页影像')));
    const item=el('li');
    item.dataset[marker]=note.doc+'/p'+note.page+(note.line?'/l'+note.line:'');
    if (note.line || fact) item.append(el('q',note.quote));
    item.append(link);
    return item;
  }
  function citations(ctx,f,place) {
    const sources=[...submittedSources(ctx,f),...PaymentExpenses.ruleSources(ctx,f)];
    if(f.rule==='I02' && f.invoice_lookup?.candidates.length) {
      const candidates=f.invoice_lookup.candidates.flatMap(({id,comparison})=>{
        const row=ctx.index.prior.get(id);
        return row?.source?.format==='signed-invoice-v1' && f.evidence.includes(id)?[{row,comparison}]:[];
      });
      if(candidates.length) {
        const priority={same:0,uncertain:1,different:2};
        candidates.sort((a,b)=>priority[a.comparison]-priority[b.comparison]);
        const editions=new Set(candidates.map(({row})=>row.case_id+'/'+row.rev));
        const history=el('section','','invoice-history-card');
        history.setAttribute('aria-label','关联的前案签收');
        history.append(el('strong','前案签收 · '+editions.size+' 份'));
        const card=({row,comparison})=>signedInvoiceSource(row,comparison,true);
        history.append(card(candidates[0]));
        if(candidates.length>1) history.append(lazyFold('其余 '+(candidates.length-1)+' 处同号引文',()=>candidates.slice(1).map(card)));
        const draft=PaymentChatScope.invoiceReturn(ctx,f,place);
        if(draft) history.append(draft);
        sources.unshift(history);
      }
    }
    let pages=originalPages(ctx,f);
    const readerRow=PaymentInspection.dateRow(ctx.bundle,f);
    if (readerRow) {
      const used=new Set(), period=periodComparison(ctx,f,pages,used);
      if (period) {
        sources.unshift(period);
        pages=pages.map(page=>{
          const remaining=nativePage(ctx,page)?page.sources.filter(s=>!used.has(s.ref)):used.has(page.ref)?[]:[{ref:page.ref}];
          return {...page,sources:remaining};
        }).filter(page=>page.sources.length);
      }
    }
    if (f.rule==='F03') {
      const graph=ctx.bundle.report.graph;
      for (const [label,notes,marker] of [
        ['验收单付款意见',AcceptanceOpinion.rows(graph,f),'opinionOriginal'],
        ['验收范围与保留意见',AcceptanceOpinion.reservations(graph,f),'reservationOriginal'],
      ]) {
        if (notes.length) sources.push(lazyFold(label,()=>{
          const list=el('ul','','chat-original-list');list.append(...notes.map(note=>acceptanceSource(ctx,note,marker)));return [list];
        }));
      }
    }
    const count=pages.reduce((sum,page)=>sum+page.sources.length,0);
    if (count<=2) return [...sources,...pages.flatMap(page=>page.sources.map(s=>originalLink(ctx,page,s,true,readerRow)))];
    const group=lazyFold('原件依据',()=>{
      const list=el('ul','','chat-original-list');
      const show=page=>list.replaceChildren(...page.sources.map(source=>{
        const li=el('li');li.append(originalLink(ctx,page,source,false,readerRow));return li;
      }));
      const label=page=>{
        const duplicate=pages.some(other=>other.doc!==page.doc && other.name===page.name);
        return page.name+(duplicate?' ('+page.doc+')':'')+' · 第 '+page.number+' 页';
      };
      show(pages[0]);
      if (pages.length===1) return [el('small',label(pages[0]),'chat-original-page'),list];
      const select=el('select');select.setAttribute('aria-label','选择引用的原件页');
      for (const page of pages) select.append(new Option(label(page),page.ref));
      function step(offset,name) {
        const button=action(offset<0?'‹':'›',()=>change(select.selectedIndex+offset),'chat-page-step');
        button.setAttribute('aria-label',name);button.title=name;
        return button;
      }
      const previous=step(-1,'上一引用页'), next=step(1,'下一引用页');
      const status=el('span','','visually-hidden');status.setAttribute('role','status');
      function change(index) {
        const active=document.activeElement;
        select.selectedIndex=index;show(pages[index]);status.textContent=label(pages[index]);
        previous.disabled=index===0;next.disabled=index===pages.length-1;
        if ((active===previous || active===next) && active.disabled) select.focus({preventScroll:true});
      }
      previous.disabled=true;
      select.onchange=()=>change(select.selectedIndex);
      return [box('chat-source-pager',select,previous,next,status),list];
    });
    group.className='chat-originals';
    group.querySelector('summary').append(el('small',pages.length+' 页 · '+count+' 项'));
    return [...sources,group];
  }
  function ruleBasis(ctx,f,expanded=false) {
    const {report}=ctx.bundle;
    const fold=lazyFold('执行依据',()=>{
      const version=f.version?'规则版本 '+f.version:'';
      const items=[el('small',[f.id,version].filter(Boolean).join(' · '),'chat-rule-version'),el('p',f.basis)];
      const refs=RuleCatalog.findingSourceIds(report,f);
      if (refs.length) {
        const policyVersion=report.policy?.version;
        items.push(...RuleCatalog.archivedSources(report.policy,refs,policyVersion!==f.version?policyVersion:null));
      } else items.push(el('small','此版未归档制度出处。','chat-rule-version'));
      return items;
    });
    fold.className='chat-rule-basis';
    fold.open=expanded;
    return fold;
  }
  function guideOriginals(ctx,f) {
    if(f.rule==='F10' || f.rule==='F11') {
      const period=periodComparison(ctx,f,originalPages(ctx,f));
      if(period) return [period];
    }
    function remember(event,parameter,ref) {
      if(event.button!==0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || current?.key!==ctx.key) return;
      current.queue.guideOriginal={parameter,ref,finding:f.id,row:PaymentRows.scope()?.key || '',expense:current.queue.expense};
    }
    const fee=PaymentExpenses.ruleSources(ctx,f,true);
    if(fee.length) {
      for(const node of fee) node.addEventListener('click',event=>{
        const a=event.target.closest('[data-expense-source]');
        if(a) remember(event,'walkraw','expense-item/'+a.dataset.expenseSource);
      },true);
      return fee;
    }
    const fields={H01:['effect_clause','buyer_signature','seller_signature'],H02:['acceptance_result','reinspection_result'],
      H03:['payment_term'],H04:['acceptance_result','payment_term'],F05:['bank_account','payee_account']};
    const facts=f.evidence.map(ref=>ctx.index.facts.get(ref)).filter(fact=>fact?.quote && (!ctx.row || ctx.rowFacts.has(fact.id)));
    const preferred=facts.filter(fact=>fields[f.rule]?.includes(fact.field));
    return (preferred.length?preferred:facts.slice(0,1)).map(fact=>{
      const doc=ctx.index.documents.get(fact.doc);
      const position=doc.name+' · '+fact.page+' 页'+(fact.source_line?.number?' '+fact.source_line.number+' 行':'');
      const a=paperLink(ctx,position,{fact:fact.id},'text-button');a.dataset.guideSource=fact.id;
      a.addEventListener('click',event=>remember(event,'fact',fact.id),true);
      return box('quality-guide-proof',el('blockquote',fact.quote),a);
    });
  }
  function returnToGuide() {
    const ctx=current,saved=ctx?.queue.guideOriginal;
    if(!saved || $('#page-dialog').open) return;
    ctx.queue.guideOriginal=null;
    const params=Team.route().params;
    if(state.bundle?.sha256!==ctx.bundle?.sha256 || params.get(saved.parameter)!==saved.ref) return;
    const fact=saved.parameter==='fact'?ctx.index.facts.get(saved.ref):null;
    const invoice=saved.parameter==='walkraw'?PaymentExpenses.fromRoute(ctx.bundle,params):null;
    PaymentRows.reveal(saved.row);
    Object.assign(ctx.queue,{section:'guidance',expense:saved.expense,source:null,whole:false,invalid:false,filter:'',status:'',limit:12});
    PaymentInspection.pin(ctx,'guidance',saved.expense);redrawInspection(ctx);
    PaymentReviewDesk.followInspection(fact,invoice);
    const guide=$('#quality-panel [data-guide-ids~="'+CSS.escape(saved.finding)+'"]');
    if(guide) {guide.open=true;guide.querySelector('summary').focus({preventScroll:true});guide.scrollIntoView({block:'nearest'});}
  }
  function checkDisclosure(ctx,f,rowScope) {
    const fold=el('details','','chat-disclosure'), header=el('summary','','chat-check');
    fold.dataset.chatFinding=f.id;
    const title=ctx.inspection?findingTitle(f):f.title;
    const name=el('span',rowScope?.terms.has(f.id)?'合同依据 · '+title:title);
    if (ctx.inspection) {
      header.id='qc-'+f.id;
      fold.dataset.finding=f.id;
      fold.classList.add('finding','finding-disclosure');
      if (f.rule==='X01') {
        const observation=traceReferences(ctx.bundle.report.graph,f).map(ref=>ctx.index.facts.get(ref)).find(Boolean);
        if (observation) {
          const line=observation.source_line?.number;
          name.textContent=observation.name+' · 第 '+observation.page+' 页'+(line?' · 第 '+line+' 行':'');
          name.title=observation.quote;
        }
      }
      const rows=ctx.owners.get(f.id) || [], owner=PaymentInspection.findingExpense(ctx.bundle,f);
      const where=owner?owner.fee.description+' · '+owner.group.name:
        rows.length===1?'第 '+rows[0]+' 行':rows.length>1?rows.length+' 个付款行':'';
      name.prepend(el('small',[f.rule,where].filter(Boolean).join(' · '),'inspection-rule'));
      if (ctx.bundle.review_log?.states[f.id]?.action==='review') name.append(el('small','已复核','inspection-reviewed'));
    }
    header.append(el('span',labels[f.status],'chat-severity '+f.status),name,el('span','›','chat-chevron'));
    fold.append(header);
    function fill() {
      if (fold.open && !fold.querySelector('.chat-check-body')) {
        if (ctx.inspection) {
          const rows=ctx.owners.get(f.id);
          const proof=ctx.row?ctx:rows?.length===1?answerContext(ctx,rows[0]):ctx;
          const body=box('chat-check-body',findingDetails(f,rowScope,citations(proof,f)));
          const trace=PaymentInspectionReport.ruleTrace(ctx.bundle,f);if(trace) body.prepend(trace);
          fold.append(body);
          return;
        }
        fold.append(box('chat-check-body',el('p',f.detail),...citations(ctx,f),...(f.basis?[ruleBasis(ctx,f)]:[]),
          paperLink(ctx,'查看检查 '+f.id,{walktab:'report',finding:f.id},'chat-source')));
        if (ctx.bundle.review_log && (f.status!=='ok' || PaymentExpenses.isExpenseRule(f.rule))) fold.lastElementChild.append(action('查看人工复核',()=>{
          if (current?.key===ctx.key && state.detail?.id===ctx.id && state.bundle?.sha256===ctx.bundle.sha256) openInspection(f);
        },'text-button'));
      }
    }
    fold.addEventListener('toggle',fill);
    if (ctx.inspection && ctx.queue.open.has(f.id)) {fold.open=true;fill();}
    return fold;
  }
  function inspectionCard(ctx) {
    const bundle=ctx.bundle, view=ctx.queue, source=view.source, log=bundle.review_log;
    const selectedRow=PaymentRows.scope();
    const payment=!!bundle.report.graph.payment_request;
    const line=PaymentRows.line(), implicit=line?.allocations.length===1?line.allocations[0].key:null;
    const fee=PaymentInspection.expense(bundle,source?.expense || view.expense || implicit,selectedRow?.key);
    const lineChecks=line && new Set([...line.checks,...line.shared]);
    const rowScope=!source && !view.whole?selectedRow:null;
    const reviewScope={expense:view.expense,line,row:rowScope?.key};
    const context=source?.row?answerContext(ctx,source.row):rowScope?answerContext(ctx,rowScope.key) || ctx:ctx;
    const explicit=bundle.report.graph.payment_request?.expense_lines;
    const memberChecks=fee && (explicit?[...new Set([...fee.fee.checks,...fee.group.checks])]:fee.fee.checks);
    const items=source?PaymentDocuments.citing(bundle.report,source.ref,fee?new Set(memberChecks):context.findings):view.expense && fee?memberChecks.map(id=>ctx.findings.get(id)).filter(Boolean):
      [...ctx.findings.values()].filter(f=>lineChecks?lineChecks.has(f.id):!rowScope || rowScope.checks.has(f.id));
    const ordered=[...priorityFindings(items),...items.filter(f=>f.status==='ok')];
    const reviewed=f=>log?.states[f.id]?.action==='review';
    const pending=f=>f.status!=='ok' && !reviewed(f);
    const flagged=items.filter(f=>f.status!=='ok');
    const counts={pending:items.filter(pending).length,reviewed:(payment?flagged:items).filter(reviewed).length,all:items.length};
    const scope={...context,inspection:true};
    const guides=payment?PaymentInspection.groups(flagged):[];
    if(payment && !view.section) view.section=source || !flagged.length?'rules':'attention';
    if (!view.filter) view.filter=counts.pending || payment && !flagged.length?'pending':payment?'reviewed':'all';
    const card=el('article','','chat-result-card inspection-card');
    card.setAttribute('aria-label','本版付款质检结果');
    if(payment && view.invalid) {
      card.append(el('p',view.invalid==='recheck'?'该链接与本版补件复核的检查或收款分配不符。':'当前链接无法定位到这版付款的费用或质检栏目。','inspection-empty'),
        action('查看整笔付款',()=>chooseScope(''),'text-button'));
      return card;
    }
    function chooseScope(key) {
      if(key.startsWith('line/')) {PaymentRows.selectLine(Number(key.slice(5)),true);return;}
      if(!key && PaymentRows.line()) {PaymentRows.selectLine(0,true);return;}
      const section=view.section;
      const selected=key && PaymentInspection.expense(bundle,key);
      PaymentRows.reveal(selected?selected.group.row:key);
      Object.assign(view,{section,invalid:false,expense:selected?key:null,source:null,whole:false,filter:'',status:'',limit:12});
      redrawInspection(ctx);PaymentInspection.pin(ctx,view.section,view.expense);
      $('#chat-inspection .quality-scope select')?.focus({preventScroll:true});
    }
    const result=bundle.report.result;
    const titleBar=box('quality-verdict-head',el('small',payment?'整单 AI 建议 · R'+ctx.rev:'本版审核建议'));
    if(payment) {
      const reportButton=action('审核报告',()=>PaymentInspectionReport.open(ctx),'text-button');
      reportButton.dataset.openPaymentReport='';reportButton.setAttribute('aria-haspopup','dialog');titleBar.append(reportButton);
    }
    const verdict=box('inspection-verdict',titleBar,el('strong',statusName(result.verdict)));
    verdict.dataset.verdict=result.verdict;
    appendHumanReview(verdict,result,'small');
    if(payment && bundle.report.supplement) {
      const signed=bundle.payment_signoff?.decision;
      const human=({approve:'财务已签收通过',return:'财务已退回补件',escalate:'已转交第二人复核'})[signed] ||
        (ctx.rev===state.detail.rev && state.detail.status==='ready'?'待财务签收':'');
      if(human) {const line=el('small',human,'recheck-signoff');line.dataset.recheckSignoff=signed || 'pending';verdict.append(line);}
    }
    if(payment) {
      const holds=PaymentSignoffChecks.list(bundle,PaymentSignoffChecks.required(bundle));
      if(holds) verdict.append(holds);
    }
    const history=payment && PaymentRun.executionHistory(state.detail,ctx.rev,source?.row || rowScope?.key,fee?.fee.key);
    if(history) verdict.append(history);
    if(payment && ctx.rev<state.detail.rev && !PaymentRun.active(state.detail)) {
      const latest=Team.paperLink('查看最新底稿 R'+state.detail.rev,ctx.id,'source-jump',
        PaymentRun.issued(state.detail.rev,rowScope?.key,fee?.fee.key));
      latest.dataset.latestPaymentReport=String(state.detail.rev);verdict.append(latest);
    }
    const select=el('select');select.setAttribute('aria-label','按质检结论筛选');
    select.add(new Option('所有结论',''));
    const distribution=box('finding-distribution');
    distribution.setAttribute('aria-hidden','true');
    for (const [key,label] of Object.entries(labels)) {
      const count=items.filter(f=>f.status===key).length;
      select.add(new Option(label+' · '+count,key));
      if (count) {
        const segment=el('span');
        segment.dataset.status=key;
        segment.style.flexGrow=String(count);
        distribution.append(segment);
      }
    }
    select.value=view.status;
    const filters=box('inspection-filters workpaper-tabs');
    WorkpaperTabs.enableKeys(filters);
    filters.setAttribute('role','group');filters.setAttribute('aria-label','人工复核状态');
    const list=box('chat-checks inspection-list');
    const show=()=>{
      const filtered=ordered.filter(f=>{
        if(view.status && f.status!==view.status) return false;
        if(payment && view.section==='rules') return true;
        if(payment && f.status==='ok') return false;
        return view.filter==='pending'?pending(f):view.filter==='reviewed'?reviewed(f):true;
      });
      if(payment && view.section==='attention') {
        const available=flagged.filter(view.filter==='reviewed'?reviewed:pending);
        for(const option of [...select.options].slice(1)) {
          const n=available.filter(f=>f.status===option.value).length;
          option.text=labels[option.value]+' · '+n;option.disabled=!n;
        }
      }
      list.replaceChildren();
      const visible=filtered.slice(0,view.limit);
      const expert=visible.filter(f=>f.rule==='X01');
      const grouped=expert.length>1;
      const group=el('details','','expert-group');
      if (grouped) {
        const summary=el('summary');
        summary.append(glyph('clipboard-check'),el('strong','专家建议追加核对'),
          el('small',expert.length+' 项','expert-count'),glyph('chevron-down'));
        group.append(summary);
        group.open=Boolean(view.expertOpen || expert.some(f=>view.open.has(f.id)));
        group.addEventListener('toggle',()=>{if (group.isConnected) view.expertOpen=group.open;});
      }
      for (const f of visible) {
        const entry=checkDisclosure(scope,f,rowScope);
        entry.addEventListener('toggle',()=>{if (entry.isConnected) {if (entry.open) view.open.add(f.id);else view.open.delete(f.id);}});
        if (grouped && f.rule==='X01') {
          if (group.parentElement!==list) list.append(group);
          group.append(entry);
        } else list.append(entry);
      }
      if (!filtered.length) list.append(el('p',view.filter==='pending' && !view.status && !source?'本范围没有待处理的质检项。':'当前筛选下没有质检项。','inspection-empty'));
      if (filtered.length>view.limit) {
        const more=action('查看更多 · 余 '+(filtered.length-view.limit)+' 项',()=>{
          const at=view.limit;view.limit+=12;show();list.children[at]?.querySelector('summary')?.focus({preventScroll:true});
        },'text-button');list.append(more);
      }
      WorkpaperTabs.selectMode(filters,[...filters.children].find(button=>button.dataset.queue===view.filter));
    };
    for (const [key,label] of Object.entries(payment?{pending:'待处理',reviewed:'已复核'}:{pending:'待处理',reviewed:'已复核',all:'全部'})) {
      if (key==='reviewed' && !log) continue;
      const button=action('',()=>{view.filter=key;view.status='';select.value='';view.limit=12;show();});
      button.dataset.queue=key;button.append(el('span',label),el('strong',String(counts[key])));filters.append(button);
    }
    select.onchange=()=>{view.status=select.value;view.limit=12;show();};
    card.append(verdict);
    if(payment && !source) card.append(PaymentInspection.scopePicker(bundle,rowScope?.key,view.expense,chooseScope));
    if(payment && !source && bundle.report.supplement) {
      const recheck=PaymentSupplementReview.render(ctx,items,reviewScope);
      if(recheck) card.append(recheck);
    }
    if(payment) {
      const member=PaymentRows.documentScope()?.member;
      const owned=explicit && line && !source?new Set(member?fee?.fee.checks:line.checks):null;
      const scoped=owned?items.filter(f=>owned.has(f.id)):items;
      const refs=new Set(scoped.flatMap(f=>f.evidence));
      const edits=bundle.report.graph.facts.filter(f=>f.amendment && (source?f.id===source.ref:fee || line?refs.has(f.id):rowScope?rowScope.refs.has(f.id) || refs.has(f.id):true));
      if(edits.length) {
        const row=source?source.row:rowScope?.key;
        const key=owned?member || line.key:
          fee?.fee.key || (row?'payment/recipient/'+row:null);
        edits.sort((a,b)=>b.amendment.rev-a.amendment.rev);
        card.append(PaymentFieldHistory.button(bundle,edits,'字段更正 · '+edits.length,key));
      }
    }
    const content=box('quality-content');
    if(payment && !source && bundle.report.graph.payment_request.attachment_uses?.length) {
      const declared=PaymentAttachmentUses.reviewFiles(bundle,line,view.expense,rowScope,ctx.controller.signal);
      if(declared) content.append(declared);
    }
    const returned=bundle?.report?.supplement?.expense_followup;
    if(bundle.report.supplement?.mail_followup && !source && !view.expense && !line && !rowScope)
      content.append(PaymentMailLines.followup(bundle.report,bundle.rev));
    if(returned && !source && PaymentSupplementReview.inScope(returned.current?.expense,reviewScope))
      content.append(expenseFollowup(bundle.report,bundle.rev));
    if(payment) {
      const change=section=>{
        Object.assign(view,{section,status:'',filter:'',limit:12});
        redrawInspection(ctx);
        if(!source) PaymentInspection.pin(ctx,section,view.expense);
        $('#quality-tab-'+section)?.focus({preventScroll:true});
      };
      card.append(PaymentInspection.navigation(view.section,{attention:flagged.length,rules:items.length,guidance:guides.length},change));
      content.id='quality-panel';content.setAttribute('role','tabpanel');content.setAttribute('aria-labelledby','quality-tab-'+view.section);
    }
    card.append(content);
    if (!source && (!payment || view.section!=='guidance')) {
      const all=bundle.expense_review?.expense_lines;
      const feeFirst=all?.length && !!bundle.report.graph.payment_request?.expense_lines;
      const tree=feeFirst?PaymentBatchDesk.tree(ctx,line,view.expense?fee:null,selectedRow?.key):
        PaymentExpenses.hierarchy(ctx,fee?.group.row || (view.whole?'':selectedRow?.key),fee?.fee.key);
      if (tree) content.append(tree);
    }
    if (source) {
      const fact=ctx.index.facts.get(source.ref), name=ctx.index.documents.get(fact.doc).name;
      const clear=action(source.expense?'返回本费用':'查看整笔',()=>{
        if(source.expense) {openExpense(source.expense);return;}
        if(payment) PaymentRows.reveal('');
        Object.assign(view,{source:null,expense:null,whole:true,section:'rules',filter:'',status:'',limit:12});
        redrawInspection(ctx);
        $('#chat-inspection [aria-selected=true],#chat-inspection [aria-pressed=true]')?.focus({preventScroll:true});
      },'text-button');
      const origin=paperLink(scope,name+' · 第 '+fact.page+' 页',{walktab:'report',preview:fact.id},'text-button');
      const where=source.row?'第 '+source.row+' 行 · ':'';
      content.append(box('inspection-source',box('',el('strong',where+(fact.label || fact.field)),origin),clear));
    }
    if (!payment && !source && selectedRow) {
      const toggle=action(rowScope?'查看'+selectedRow.whole:'查看本行',()=>{
        Object.assign(view,{whole:!view.whole,filter:'',status:'',limit:12});
        redrawInspection(ctx);
        $('#chat-inspection .inspection-source button').focus({preventScroll:true});
      },'text-button');
      content.append(box('inspection-source',el('strong',rowScope?'第 '+rowScope.key+' 行':selectedRow.whole),toggle));
    }
    if(payment && view.section==='guidance') {
      content.append(PaymentInspection.guidance(guides,f=>openInspection(f,view.expense),f=>guideOriginals(context,f)));return card;
    }
    const kinds=new Set(items.map(f=>f.rule)).size;
    const title=source?'引用此字段的质检':payment && view.section==='rules'?kinds+' 条规则 · '+items.length+' 项检查':'检查明细';
    content.append(distribution);
    content.append(box('inspection-list-head',el('h3',title),select));
    if(!payment || view.section==='attention') content.append(filters);
    content.append(list);
    show();return card;
  }
  function syncInspection(ctx,detail) {
    const host=$('#chat-inspection');
    updateScopeLabel(ctx);
    const route=Team.route().params,run=PaymentRun.read(detail,route),front=[];
    const record=run?.event && route.toString();
    if(ctx.observedLocation!==record) {
      ctx.observedLocation=record;
      ctx.observed=record?PaymentRun.observation(detail,run):null;
    }
    if(ctx.observed) front.push(ctx.observed);
    if(PaymentRun.active(detail)) {
      ctx.liveRun ||= PaymentRun.card(ctx);
      front.push(ctx.liveRun.update(detail,run));
      if(!ctx.bundle) {
        if(host.children.length!==front.length || front.some((node,i)=>host.children[i]!==node)) host.replaceChildren(...front);
        return;
      }
    }
    const owner=PaymentInspection.expense(ctx.bundle,ctx.queue.source?.expense || ctx.queue.expense,PaymentRows.scope()?.key);
    PaymentReviewDesk.setExpense(owner?.fee);
    const fingerprint=ctx.bundle?JSON.stringify([detail.rev,detail.status,record,PaymentRows.scope()?.key,PaymentRows.line()?.number,route.get('quality_fee'),route.get('expense'),route.get('expense_rule'),ctx.bundle.review_log?.states,ctx.bundle.review_log?.counts,ctx.bundle.payment_signoff?.sha256,ctx.bundle.review_log?.finance_rule_citations || ctx.bundle.finance_rule_citations]):
      JSON.stringify([detail.stage,detail.progress,detail.message,detail.error]);
    if (ctx.inspectionKey===fingerprint) return;
    ctx.inspectionKey=fingerprint;
    if (ctx.bundle) {
      const active=document.activeElement, previous=active?.closest('#chat-inspection [data-chat-finding]');
      const position=previous?[...previous.parentElement.children].indexOf(previous):-1;
      const report=inspectionCard(ctx);
      if(host.children.length===front.length+1 && front.every((node,i)=>host.children[i]===node)) host.lastElementChild.replaceWith(report);
      else host.replaceChildren(...front,report);
      if (previous) {
        const rows=[...host.querySelectorAll('[data-chat-finding]')];
        const next=rows.find(node=>node.dataset.chatFinding===previous.dataset.chatFinding) || rows[Math.min(position,rows.length-1)];
        (next?.querySelector('summary') || host.querySelector('[data-queue][aria-pressed=true]'))?.focus({preventScroll:true});
      }
    } else {
      const card=box('chat-progress',el('h3',detail.status==='failed'?'质检中断':statusName(detail.stage || detail.status)));
      const meter=el('progress');meter.max=100;meter.value=detail.progress;meter.setAttribute('aria-label','质检进度');
      card.append(meter,el('p',detail.error || detail.message || '等待生成本次付款的质检结果。'));host.replaceChildren(card);
    }
  }
  function updateScopeLabel(ctx) {
    PaymentChatScope.sync(ctx);
    let label=ctx.wholeLabel;
    if(ctx.bundle?.report.graph.payment_request?.expense_lines) {
      const place=PaymentChatScope.locate(ctx.bundle,PaymentChatScope.selected(ctx));
      $('#chat-question').placeholder=place?.doc?'就这份附件提问…':place?.part?'就这笔分配提问…':place?.line?'就这条费用提问…':'就整笔付款提问…';
      if(ctx.view==='history') label=place?.label || label;
    }
    if(ctx.view==='inspection' && !ctx.bundle && state.detail?.payment_request) {
      const waiting=PaymentRun.read(state.detail,Team.route().params);
      if(waiting?.line) label='费用 '+waiting.lineNumber+' · '+waiting.line.description;
      else if(waiting?.row) label='收款行 '+waiting.row+' · '+waiting.recipient.name+(waiting.fee?' · '+waiting.fee.description:'');
    }
    if(ctx.view==='inspection' && ctx.bundle?.report.graph.payment_request && !ctx.queue.whole) {
      const row=ctx.queue.source?.row || PaymentRows.scope()?.key;
      const owner=PaymentInspection.expense(ctx.bundle,ctx.queue.source?.expense || ctx.queue.expense,row);
      const line=PaymentRows.line();
      if(line && ctx.bundle.report.graph.payment_request.expense_lines) label='费用 '+line.number+' · '+(owner?.group.name || line.description);
      else if(row) label='收款行 '+row+(owner?' · '+owner.fee.description:'');
    }
    $('#chat-scope').textContent=ctx.rev?label+' · R'+ctx.rev:label;
  }
  function showView(ctx,view) {
    const inspect=view==='inspection',scroll=$('.chat-scroll');
    if (ctx.view) ctx.positions[ctx.view]=scroll.scrollTop;
    ctx.view=view;updateScopeLabel(ctx);
    $('#chat-inspection').hidden=!inspect;$('#chat-history').hidden=inspect;
    WorkpaperTabs.selectMode($('.chat-views'),$(inspect?'#chat-inspect-view':'#chat-history-view'));
    scroll.setAttribute('aria-label',inspect?'付款质检结果':'审核对话');
    scroll.scrollTop=ctx.positions[view] || 0;
  }
  function resultCard(ctx) {
    const {report}=ctx.bundle, result=report.result, findings=[...ctx.findings.values()];
    const card=el('article','','chat-result-card');
    const counts=ctx.row?Object.fromEntries(Object.keys(labels).map(s=>[s,findings.filter(f=>f.status===s).length])):result.counts;
    const heading=el('h3',ctx.row?'本行审核发现':'付款审核结果');
    card.setAttribute('aria-label',heading.textContent);
    const issued=el('time',time(ctx.bundle.created));issued.dateTime=ctx.bundle.created;
    card.append(box('chat-card-heading',heading,issued));
    const scopeName=report.graph.payment_request?'整笔':'整版';
    const mark=ctx.row?el('span',scopeName+'建议','chat-verdict-scope'):
      box('chat-whole-label',glyph(result.verdict==='pass'?'shield-check':'clipboard-check'),el('small',report.graph.payment_request?'整单结论':'整版结论'));
    const verdict=box('payment-ai-result',mark,tag(result.verdict));
    appendHumanReview(verdict,result,'small');
    card.append(verdict);
    const tree=report.graph.payment_request?.expense_lines?PaymentBatchDesk.tree(ctx,null,null,ctx.row?.key):PaymentExpenses.hierarchy(ctx,ctx.row?.key);
    if (tree) card.append(tree);
    const metrics=box('chat-metrics'), list=box('chat-checks');
    let filter='', expanded=false;
    function fill() {
      const pending=priorityFindings(findings);
      const matches=filter?findings.filter(f=>f.status===filter):(pending.length?pending:findings);
      list.replaceChildren();
      for (const f of expanded?matches:matches.slice(0,2)) list.append(checkDisclosure(ctx,f));
      if (!findings.length) list.append(el('p',ctx.row?'本版底稿没有单独归属本行的检查。':'本版底稿没有检查记录。','small'));
      if (matches.length>2) {
        const more=action(expanded?'收起检查':'展开其余 '+(matches.length-2)+' 项',()=>{
          expanded=!expanded;fill();list.querySelector('button')?.focus({preventScroll:true});
        },'text-button chat-more');
        more.setAttribute('aria-expanded',String(expanded));list.append(more);
      }
      for (const button of metrics.children) button.setAttribute('aria-pressed',String(button.dataset.status===filter));
    }
    for (const status of ['issue','risk','missing','ok']) {
      const button=action('',()=>{filter=filter===status?'':status;expanded=false;fill();},'chat-metric');
      button.dataset.status=status;button.disabled=!counts[status];
      button.append(el('strong',String(counts[status] || 0)),el('span',labels[status]));metrics.append(button);
    }
    card.append(metrics,list);fill();
    return card;
  }
  function answerCard(ctx,answer,place) {
    if(place) {
      ctx={...ctx,answerBundle:ctx.bundle};
      const scoped=PaymentChatScope.card(ctx,answer,place);
      if(scoped) return scoped;
    }
    if (answer.kind==='summary') return resultCard(ctx);
    const card=box('chat-answer');
    if (answer.kind==='payment') {
      const instruction=ctx.bundle.report.graph.payment_request;
      card.append(el('strong','提单中的收款明细'),el('small','付款主体 · '+instruction.payer));
      for (const key of answer.rows) {
        const row=instruction.recipients[Number(key)-1];if (!row) continue;
        card.append(paperLink(ctx,'第 '+key+' 行 · '+row.name,{payrow:key}),
          el('p','¥'+PaymentApplication.display(PaymentApplication.cents(row.amount))+(row.reference?' · '+row.reference:'')));
      }
    } else if (answer.kind==='findings' || answer.kind==='basis') {
      const sharedRows=new Set();
      for (const id of answer.findings) {
        const f=ctx.findings.get(id);if (!f) continue;
        if(place && f.shared_invoice) {
          const panel=PaymentChatScope.sharedAnswer(ctx,f,place);
          if(panel) {
            const source=panel.dataset.sharedInvoice;
            if(sharedRows.has(source)) continue;
            sharedRows.add(source);
            if(f.basis) panel.append(ruleBasis(ctx,f,answer.kind==='basis'));
            panel.dataset.chatFinding=f.id;card.append(panel);continue;
          }
        }
        const check=box('chat-answer-check',findingLink(ctx,f));
        if(answer.shared?.[id]) check.prepend(el('small',answer.shared[id]));
        if (answer.kind==='findings') check.append(el('p',f.detail),...citations(ctx,f,place));
        if (f.basis) check.append(ruleBasis(ctx,f,answer.kind==='basis'));
        if(place && (answer.kind==='basis' || ['F10','F12'].includes(f.rule))) {
          const draft=f.rule==='I02'?PaymentChatScope.invoiceReturn(ctx,f,place):PaymentChatScope.returnButton(ctx,f);
          if(draft) check.append(draft);
        }
        check.dataset.chatFinding=f.id;card.append(check);
      }
    } else if (answer.kind==='evidence') {
      for (const ref of answer.facts) {
        const f=ctx.index.facts.get(ref);if (!f || ctx.row && !ctx.rowFacts.has(ref) || ctx.askDocument && ctx.askDocument!==f.doc) continue;
        const line=sourceLine(ctx,f), page={name:ctx.index.documents.get(f.doc)?.name || f.name,number:f.page};
        const item=box('chat-answer-check',el('strong',f.label),el('small',statusName(f.status),'chat-proof-state'));
        item.append(el('small',line?'原页文字':'识别引文','chat-quote-kind'),
          el('blockquote',f.field.includes('account')?'账号见原页':line?.text || f.quote),
          originalLink(ctx,page,{ref:f.id,fact:f},true));card.append(item);
      }
    } else if(answer.reason==='bank_execution') {
      card.append(el('strong','实际转账情况待核实'),el('p','当前范围的银行凭证不足以确认所问的转账情况。请核对相应流水和交易状态。'));
    } else card.append(el('p',place?'当前提问范围内缺少回答这个问题的依据。':'这版底稿中没有足以回答这个问题的依据。'));
    return card;
  }
  function ready(ctx) {
    const pending=[...ctx.turns.values()].some(t=>t.status==='pending');
    return !!ctx.bundle && ctx.loaded && !ctx.sending && !pending;
  }
  function controls(ctx) {
    const enabled=ready(ctx);
    $('#chat-question').disabled=!ctx.bundle;
    $('#chat-send').disabled=!enabled || !$('#chat-question').value.trim();
  }
  function turnKey(key,payrow='') {return payrow+'/'+key;}
  function answerContext(ctx,payrow) {
    if (!payrow) return ctx;
    const row=ctx.bundle.payment_rows.find(r=>r.key===payrow);
    if (!row) return null;
    const checks=new Set([...row.checks,...row.terms || []]);
    return {...ctx,row,rowFacts:new Set(row.facts),
      rowPages:new Set([...(row.cited_pages || []),...row.facts.map(ref=>ref.split('/').slice(0,2).join('/'))]),
      findings:new Map([...ctx.findings].filter(([id])=>checks.has(id)))};
  }
  function paint(ctx,scroll=false) {
    const log=$('#chat-turns');log.replaceChildren();
    for (const t of [...ctx.turns.values()].sort((a,b)=>(a.seq ?? Infinity)-(b.seq ?? Infinity))) {
      const group=box('chat-turn',el('p',t.question,'chat-user'));
      group.dataset.key=t.key;
      const place=PaymentChatScope.locate(ctx.bundle,t.scope);
      if(t.scope) group.dataset.askScope=t.scope;
      if (t.status==='done') {
        const source=answerContext(ctx,t.payrow || place?.part?.row);
        const bound=!t.scope || place && t.answer.scope?.key===t.scope;
        const card=source && bound?answerCard(place?.doc?{...source,askDocument:place.doc.id}:source,t.answer,place):el('p','此版无法定位原问答所据的范围。');
        const receipt=el('details','','chat-receipt');
        receipt.append(el('summary','问答回执'),el('small',t.answer.model),el('code',t.answer.response_id));
        if(place) {
          receipt.append(el('small','R'+ctx.rev+' 底稿 SHA-256'),el('code',ctx.bundle.sha256));
          if(t.answer.request_sha256) receipt.append(el('small','模型请求 SHA-256'),el('code',t.answer.request_sha256));
        }
        const rowNumber=t.payrow && ctx.bundle.payment_rows.findIndex(r=>r.key===t.payrow)+1;
        group.append(el('small','审核助手 · R'+ctx.rev+(place?' · '+place.label:rowNumber?' · 第 '+rowNumber+' 行':''),'chat-byline'),card,receipt);
      } else if (t.status==='pending') group.append(el('p','正在查阅底稿…','chat-pending'));
      else {
        const retry=action('重试',()=>send(ctx,t.question,t.key,t.payrow,t.scope || ''),'text-button');
        retry.disabled=!ready(ctx);group.append(box('chat-error',el('p',t.error),retry));
      }
      log.append(group);
    }
    $('#chat-older').hidden=!ctx.older;
    $('#chat-empty').hidden=!ctx.loaded || !!ctx.turns.size;
    controls(ctx);
    if (scroll && ctx.view==='history') {const pane=$('.chat-scroll');pane.scrollTop=pane.scrollHeight;}
  }
  function listUrl(ctx,before,payrow='') {
    const query=new URLSearchParams(payrow?{payrow}:{thread:'payment'});
    if (before) query.set('before',String(before));
    return ctx.url+(query.size?'?'+query:'');
  }
  function notice(text,retry) {
    const node=$('#chat-status');node.textContent=text;node.classList.toggle('visually-hidden',text==='已回答');
    if (retry) node.append(action('重试',retry,'text-button'));
  }
  function poll(ctx) {
    clearTimeout(ctx.timer);
    if (!ctx.sending && [...ctx.turns.values()].some(t=>t.status==='pending')) {
      ctx.timer=setTimeout(()=>historyPage(ctx),2500);
    }
  }
  async function historyPage(ctx,before) {
    const log=$('.chat-scroll'), prior=log.scrollHeight, bottom=log.scrollHeight-log.scrollTop-log.clientHeight<35;
    try {
      const data=await api(listUrl(ctx,before),{signal:ctx.controller.signal});
      if (current!==ctx) return;
      if (data.sha256!==ctx.bundle.sha256) throw Error('对话所据的底稿版本已变化。');
      for (const t of data.turns) ctx.turns.set(turnKey(t.key,t.scope || t.payrow),t);
      if (!ctx.loaded || before) ctx.older=data.older;
      ctx.loaded=true;paint(ctx,bottom && !before && ctx.turns.size>0);
      if (before && ctx.view==='history') log.scrollTop+=log.scrollHeight-prior;
      notice('');poll(ctx);
    } catch (e) {
      if (current===ctx) notice(e.message,()=>historyPage(ctx,before));
    }
  }
  async function send(ctx,text,key=crypto.randomUUID(),payrow='',scope=PaymentChatScope.selected(ctx)) {
    if (current!==ctx || !ready(ctx) || !text.trim()) return;
    const question=text.trim(), id=turnKey(key,scope || payrow), existing=ctx.turns.get(id);
    if (ctx.view!=='history') showView(ctx,'history');
    ctx.sending=true;ctx.turns.set(id,{...existing,key,payrow,scope,question,status:'pending'});
    if (!existing) $('#chat-question').value='';
    notice('');paint(ctx,true);
    try {
      const data=await api(listUrl(ctx,null,payrow),{method:'POST',headers:{'Content-Type':'application/json'},signal:ctx.controller.signal,
        body:JSON.stringify({key,question,...(scope?{scope,basis:ctx.bundle.sha256}:{})})});
      if (ctx!==current) return;
      if (data.sha256!==ctx.bundle.sha256 || data.turn.key!==key || (data.turn.scope || '')!==scope || data.turn.payrow!==payrow)
        throw Error('回答与提问时的底稿或范围不一致。');
      ctx.turns.set(id,data.turn);
      if (data.turn.status==='done') notice('已回答');
    } catch (e) {
      if (ctx!==current) return;
      ctx.turns.set(id,{...existing,key,payrow,scope,question,status:'failed',error:e.message});
    } finally {
      if (ctx===current) {ctx.sending=false;paint(ctx,true);poll(ctx);}
    }
  }
  function closeDrawer() {
    const d=$('#payment-chat-drawer');
    if (d.open) d.close();
    $('#payment-chat').append($('#payment-chat-content'));
    $('#payment-chat-open').setAttribute('aria-expanded','false');
  }
  function openDrawer() {
    const drawer=$('#payment-chat-drawer');
    if (!drawer.open) {drawer.append($('#payment-chat-content'));drawer.show();}
    $('#payment-chat-open').setAttribute('aria-expanded','true');$('#chat-dismiss').focus();
  }
  function redrawInspection(ctx) {
    ctx.inspectionKey=null;syncInspection(ctx,state.detail);showView(ctx,'inspection');
    if (narrow.matches && !$('#payment-chat-drawer').open) openDrawer();
  }
  function inspectField(bundle,ref,row) {
    const ctx=current;
    if (!ctx || state.bundle!==bundle || ctx.bundle?.sha256!==bundle.sha256 || !ctx.index.facts.has(ref)) return;
    const context=row?answerContext(ctx,row):ctx;
    if (!context || row && !context.rowFacts.has(ref)) return;
    const owner=PaymentInspection.expense(bundle,ctx.queue.source?.expense || ctx.queue.expense,row);
    if (!PaymentDocuments.citing(bundle.report,ref,owner?new Set(owner.fee.checks):context.findings).length) return;
    Object.assign(ctx.queue,{source:{ref,row,expense:owner?.fee.key},section:'rules',expense:null,invalid:false,filter:'all',status:'',limit:12});
    redrawInspection(ctx);$('.chat-scroll').scrollTop=0;
    $('#chat-inspection .inspection-source button').focus({preventScroll:true});
  }
  function openExpense(key,pin=true) {
    const ctx=current;
    if (!ctx?.bundle || state.bundle?.sha256!==ctx.bundle.sha256) return;
    const selected=PaymentInspection.expense(ctx.bundle,key);
    if(!selected) return;
    PaymentRows.reveal(selected.group.row);
    Object.assign(ctx.queue,{source:null,expense:key,whole:false,invalid:false,section:null,filter:'',status:'',limit:12});
    redrawInspection(ctx);
    if(pin) PaymentInspection.pin(ctx,ctx.queue.section,key);
    const branch=$('#chat-inspection [data-expense-key="'+CSS.escape(key)+'"]');
    if (branch) {
      branch.open=true;
      branch.firstElementChild.focus({preventScroll:true});branch.scrollIntoView({block:'nearest'});
    }
  }
  async function followExpense(row,key) {
    const detail=state.detail;
    if(state.bundle && !PaymentRun.active(detail)) {
      openExpense(key);
      const owner=current?.bundle===state.bundle && PaymentInspection.expense(state.bundle,key);
      const checks=owner?priorityFindings(owner.fee.checks.map(id=>current.findings.get(id))):[];
      const first=checks[0];
      if(first?.status==='issue') {
        if(['F13','F14','F17'].includes(first.rule)) PaymentSignoffChecks.openFinding(state.bundle,first);
      } else {
        const pending=checks.find(f=>f.fee_acceptance?.identity_questions?.length);
        if(pending) PaymentSignoffChecks.openFinding(state.bundle,pending);
      }
    } else await PaymentRun.follow(detail,row,key);
    if(state.detail?.id!==detail.id || !current) return;
    showView(current,'inspection');
    if(narrow.matches && !$('#payment-chat-drawer').open) openDrawer();
  }
  function openInspection(finding,feeKey=null,preferredTab=null) {
    const ctx=current;
    if (!ctx?.bundle || ctx.bundle.sha256!==state.bundle?.sha256 || !ctx.findings.has(finding.id)) return false;
    const reviewed=ctx.bundle.review_log?.states[finding.id]?.action==='review';
    const queue=ctx.queue;
    const declared=PaymentInspection.findingExpense(ctx.bundle,finding);
    const owner=feeKey?PaymentInspection.expense(ctx.bundle,feeKey):declared || PaymentInspection.expense(ctx.bundle,queue.expense);
    if(feeKey && (!owner?.fee.checks.includes(finding.id) || declared && declared.fee.key!==feeKey)) return false;
    if(owner?.fee.checks.includes(finding.id)) {
      PaymentRows.reveal(owner.group.row);queue.expense=owner.fee.key;
    } else queue.expense=null;
    queue.filter=reviewed?'reviewed':finding.status==='ok'?'all':'pending';
    queue.section=finding.status==='ok' || preferredTab==='rules'?'rules':preferredTab==='guidance'?'guidance':'attention';queue.invalid=false;
    const rowScope=PaymentRows.scope();
    if (rowScope && !rowScope.checks.has(finding.id)) {
      if(ctx.bundle.report.graph.payment_request) {
        PaymentRows.reveal('');
        Object.assign(queue,{whole:false,filter:reviewed?'reviewed':finding.status==='ok'?'all':'pending',section:finding.status==='ok'?'rules':'attention'});
      } else queue.whole=true;
    }
    queue.source=null;queue.status='';queue.open.add(finding.id);
    const items=[...ctx.findings.values()],order=[...priorityFindings(items),...items.filter(f=>f.status==='ok')];
    queue.limit=Math.max(12,order.findIndex(f=>f.id===finding.id)+1);
    redrawInspection(ctx);
    const guide=queue.section==='guidance' && $('#quality-panel [data-guide-ids~="'+CSS.escape(finding.id)+'"]');
    if(guide) guide.open=true;
    const head=guide?guide.firstElementChild:$('#chat-inspection [data-chat-finding="'+CSS.escape(finding.id)+'"] > summary');
    if(!head) return false;
    if(feeKey || Team.route().params.has('quality_tab')) PaymentInspection.pin(ctx,queue.section,queue.expense);
    head.focus({preventScroll:true});head.scrollIntoView({block:'nearest'});
    if(finding.fee_acceptance?.identity_questions?.length) requestAnimationFrame(()=>{
      const values=head.parentElement?.querySelector('[data-receipt-identity]'),scroll=head.closest('.chat-scroll');
      if(!values?.getClientRects().length || !scroll) return;
      const viewport=scroll.getBoundingClientRect();
      const below=values.getBoundingClientRect().bottom-viewport.bottom+8;
      const above=head.getBoundingClientRect().top-viewport.top;
      if(below>0 && above>0) scroll.scrollTop+=Math.min(below,above);
    });
    return true;
  }
  function initialize() {
    if (initialized) return;
    initialized=true;
    for(const type of ['pointerdown','focusin']) document.addEventListener(type,PaymentSupplementReview.rememberRequirement,true);
    addEventListener('audit-account-change',clear);
    $('#page-dialog').addEventListener('close',returnToGuide);
    addEventListener('walkthrough-return',()=>{
      if(!current?.bundle?.report.graph.payment_request) return;
      const params=Team.route().params;
      if(params.has('field_history')) PaymentFieldHistory.follow(current.bundle,true);
      else if(params.has('quality_report')) {current.reportLocation=null;PaymentInspectionReport.follow(current);}
      else if(params.has('quality_tab')) {
        current.qualityLocation=null;PaymentInspection.restore(current,params,PaymentRows.scope()?.key);redrawInspection(current);
        if(PaymentSupplementReview.isLocation(params)) {current.presentedQuality=null;followLocation(current);}
      }
    });
    addEventListener('payment-review-log-change',()=>{if (current?.bundle && current.bundle===state.bundle) syncInspection(current,state.detail);});
    WorkpaperTabs.enableKeys($('.chat-views'));
    $('#chat-inspect-view').onclick=()=>{if (current) showView(current,'inspection');};
    $('#chat-history-view').onclick=()=>{if (current) showView(current,'history');};
    $('#payment-chat-open').onclick=()=>{if ($('#payment-chat-drawer').open) closeDrawer(); else openDrawer();};
    $('#chat-dismiss').onclick=closeDrawer;
    document.addEventListener('keydown',e=>{
      if (e.key==='Escape' && $('#payment-chat-drawer').open && !document.querySelector('dialog[open]:modal')) {
        e.preventDefault();closeDrawer();$('#payment-chat-open').focus();
      }
    });
    $('#payment-chat-drawer').addEventListener('close',()=>{if (!$('#payment-chat-drawer').open) closeDrawer();});
    narrow.addEventListener('change',()=>{if (!narrow.matches) closeDrawer();dispatchEvent(new Event('payment-chat-visibility'));});
    $('#chat-compose').onsubmit=e=>{e.preventDefault();if (current) send(current,$('#chat-question').value);};
    $('#chat-question').oninput=()=>{if (current) controls(current);};
    $('#chat-ask-scope').onchange=()=>{if(current) updateScopeLabel(current);};
    addEventListener('payment-original-change',()=>{if(current) updateScopeLabel(current);});
    $('#chat-question').onkeydown=e=>{
      if (e.key==='Enter' && !e.isComposing && e.keyCode!==229 && !e.shiftKey) {e.preventDefault();$('#chat-compose').requestSubmit();}
    };
    $('#chat-older').onclick=()=>{if (current) historyPage(current,Math.min(...[...current.turns.values()].map(t=>t.seq).filter(Number.isFinite)));};
  }
  function clear() {
    PaymentFieldHistory.reset();
    PaymentInspectionReport.close();
    if (!current) return;
    current.controller.abort();clearTimeout(current.timer);current=null;closeDrawer();
    $('#payment-chat').hidden=true;$('#payment-chat-open').hidden=true;
    dispatchEvent(new Event('payment-chat-visibility'));
    for (const id of ['chat-turns','chat-scope','chat-status','chat-inspection']) $('#'+id).replaceChildren();
    $('#chat-question').value='';
  }
  function render(detail,bundle) {
    const canChat=Boolean(detail.payment_request || bundle?.payment_rows?.length);
    if (detail.can_review===false || !(canChat || bundle)) {clear();return;}
    initialize();
    const rev=bundle?.rev || 0;
    const key=[Team.current?.id,Team.session?.user?.id,detail.id,rev,bundle?.sha256].join('/');
    const selectedRowKey=PaymentRows.scope()?.key;
    const reviewable=canReviewCurrentPaper();
    if (current?.key===key) {
      const refreshAnswers=current.bundle!==bundle || current.reviewable!==reviewable;
      if (current.selectedRowKey!==selectedRowKey || current.lineNumber!==PaymentRows.line()?.number) {
        Object.assign(current.queue,{whole:false,source:null,expense:null,section:null,invalid:false,filter:'',status:'',limit:12});
        current.qualityLocation=null;
      }
      current.selectedRowKey=selectedRowKey;current.lineNumber=PaymentRows.line()?.number;current.bundle=bundle;current.reviewable=reviewable;
      if(refreshAnswers && current.loaded) paint(current);
      if(bundle?.report.graph.payment_request) PaymentInspection.restore(current,Team.route().params,selectedRowKey);
      syncInspection(current,detail);
      if(bundle?.report.graph.payment_request || !bundle && detail.payment_request) followLocation(current);
      return;
    }
    current?.controller.abort();clearTimeout(current?.timer);PaymentInspectionReport.close();PaymentFieldHistory.reset();
    const wholeLabel=(bundle?bundle.report.graph.payment_request:detail.payment_request)?'整笔付款':'全部凭证';
    const ctx={id:detail.id,key,rev,bundle,reviewable,selectedRowKey,lineNumber:PaymentRows.line()?.number,wholeLabel,controller:new AbortController(),
      url:Team.cases()+'/'+detail.id+'/reports/'+rev+'/chat',turns:new Map(),older:false,loaded:false,sending:false,
      owners:new Map(),queue:{filter:'',status:'',limit:12,open:new Set()},positions:{}};
    current=ctx;$('#payment-chat').hidden=false;$('#payment-chat-open').hidden=false;
    dispatchEvent(new Event('payment-chat-visibility'));
    $('#payment-chat-title').textContent=canChat?'付款审核助手':'质检结果';
    const opener=$('#payment-chat-open');
    opener.textContent=canChat?'AI 质检':'质检结果';
    opener.setAttribute('aria-label',canChat?'打开 AI 质检与审核对话':'打开质检结果');
    $('.chat-views').hidden=!canChat;
    $('.chat-bottom').hidden=!canChat;
    $('#chat-question').value='';$('#chat-question').placeholder=bundle?'询问'+(wholeLabel==='整笔付款'?'这笔付款':'这版凭证')+'…':'底稿出具后可提问';
    $('#chat-turns').replaceChildren();$('#chat-older').hidden=true;$('#chat-empty').hidden=true;notice('');
    if (bundle) {
      ctx.index=graphIndex(bundle.report.graph);
      ctx.findings=new Map(bundle.report.findings.map(f=>[f.id,f]));
      if(bundle.report.graph.payment_request) PaymentInspection.restore(ctx,Team.route().params,selectedRowKey);
      for (const row of bundle.payment_rows || []) {
        if (!bundle.report.graph.payment_request) break;
        for (const id of new Set([...row.checks,...row.terms || []])) {
          if (!ctx.owners.has(id)) ctx.owners.set(id,[]);
          ctx.owners.get(id).push(row.key);
        }
      }
      if (canChat) historyPage(ctx);
    }
    syncInspection(ctx,detail);showView(ctx,'inspection');controls(ctx);
    if(bundle?.report.graph.payment_request || !bundle && detail.payment_request) followLocation(ctx);
  }
  function followLocation(ctx) {
    const params=Team.route().params;
    const recheck=PaymentSupplementReview.isLocation(params);
    const scoped=recheck || params.has('quality_tab') || params.has('run_event') || !ctx.bundle && (params.has('run_fee') || params.has('run') && params.has('expense_line'));
    if(scoped && ctx.presentedQuality!==params.toString()) {
      ctx.presentedQuality=params.toString();
      if(recheck) showView(ctx,'inspection');
      if(narrow.matches && !$('#payment-chat-drawer').open) openDrawer();
      if(recheck && !ctx.queue.invalid) {
        const id=params.get('recheck_finding');
        const head=params.has('recheck_return')?PaymentSupplementReview.revealRequirement(ctx.bundle,params):id && $('#chat-inspection [data-chat-finding="'+CSS.escape(id)+'"] > summary');
        if(head) {head.focus({preventScroll:true});head.scrollIntoView({block:params.has('recheck_source')?'center':'nearest'});}
      }
    } else if(!scoped) ctx.presentedQuality=null;
    if(ctx.bundle) {
      PaymentInspectionReport.follow(ctx);
      PaymentFieldHistory.follow(ctx.bundle);
    }
  }
  function readingScope(bundle) {
    const row=PaymentRows.scope()?.key;
    if(!row || !/^(?:[1-9]\d?|100)$/.test(row) || bundle.sha256!==current?.bundle?.sha256) return {};
    const queue=current.queue,fee=PaymentInspection.expense(bundle,queue.source?.expense || queue.expense,row);
    const tab=['rules','attention','guidance'].includes(queue.section)?queue.section:null;
    return {payrow:row,...(tab || fee?{quality_tab:tab || 'rules'}:{}),...(fee?{quality_fee:fee.fee.key}:{})};
  }
  return {render,clear,openInspection,openExpense,followExpense,inspectField,readingScope,
    closeInspectionDrawer:()=>{if ($('#payment-chat-drawer').open) closeDrawer();}};
})();
