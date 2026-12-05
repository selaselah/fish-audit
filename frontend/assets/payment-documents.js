// Invoice readings are grouped by the workpaper's document sections. Unconfirmed titles stay on their own page.
const PaymentDocuments=(()=>{
  const fields={invoice_id:'发票号码',invoice_code:'发票代码',issued_on:'开票日期',service_on:'费用发生日期',buyer:'购买方抬头',seller:'销售方名称',
    subject:'项目名称',net:'不含税金额',tax:'税额',total:'价税合计',currency:'币种',unit:'金额单位',contract_id:'关联合同编号'};
  const essential=new Set(['invoice_id','issued_on','buyer','seller','net','tax','total']);
  const citationIndexes=new WeakMap();
  function citing(report,ref,allowed) {
    let index=citationIndexes.get(report);
    if (!index) {
      index=new Map();
      const facts=graphIndex(report.graph).facts;
      for (const finding of report.findings) for (const id of new Set(finding.evidence)) {
        if (!facts.has(id)) continue;
        if (!index.has(id)) index.set(id,[]);
        index.get(id).push(finding);
      }
      citationIndexes.set(report,index);
    }
    const found=index.get(ref) || [];
    return allowed?found.filter(f=>allowed.has(f.id)):found;
  }
  function openApplicationDate(planned) {
    PaymentChat.closeInspectionDrawer();
    state.tab='evidence';PaymentRows.pinTab('evidence');renderCase(true);
    const tab=$('.payment-documents [data-application-view]');
    if (!tab) return;
    tab.click();
    const field=$(planned?'.payment-documents [data-submitted-plan-date]':'.payment-documents [data-application-period]') || tab;
    field.focus({preventScroll:true});field.scrollIntoView({block:'center'});
  }
  function invoices(graph,scope) {
    const docs=new Map(graph.documents.map(d=>[d.id,d])), nodes=graphIndex(graph).nodes, groups=new Map();
    const verified=new Set(graph.documents_by_kind.invoice || []);
    const visible=f=>!scope || scope.refs.has(f.id);
    function add(key,doc,page,confirmed) {
      if (!docs.has(doc) || groups.has(key)) return;
      groups.set(key,{key,doc,page,confirmed,name:docs.get(doc).name,facts:[]});
    }
    for (const key of verified) {
      const section=nodes.get(key);
      if (!scope || (scope.pages.has(section?.source || key) && (!section?.page || scope.pages.get(section.source).has(section.page))))
        add(key,section?.source || key,section?.page,true);
    }
    const otherKinds=new Set(Object.entries(graph.documents_by_kind).filter(([k])=>k!=='invoice').flatMap(([,units])=>units));
    for (const f of graph.facts) {
      if (f.field==='invoice' && visible(f) && !verified.has(f.unit || f.doc) && !otherKinds.has(f.unit || f.doc))
        add(f.doc+'/p'+f.page,f.doc,f.page,false);
    }
    for (const f of graph.facts) {
      if (!visible(f)) continue;
      const group=groups.get(f.unit || f.doc) || groups.get(f.doc+'/p'+f.page);
      if (group) group.facts.push(f);
    }
    return [...groups.values()].filter(g=>!scope || g.facts.length);
  }
  function panel(bundle,detail,scope,read,{workbench=false,receiptEntry=null,submission=null,readable}={}) {
    const graph=bundle.report.graph, request=graph.payment_request, groups=workbench?[]:invoices(graph,scope);
    const root=el('section','','panel payment-documents');
    root.setAttribute('aria-label',workbench?'单据字段、原页引用与申请信息':'申请信息与发票字段');
    const tabs=box('document-views'),content=box('document-detail');
    tabs.setAttribute('role','group');tabs.setAttribute('aria-label','核对资料');
    const application=action('申请信息',()=>view('application'));
    const readings=action(workbench?'单据字段':'发票字段',()=>view('readings'));
    readings.dataset.documentReadings='';
    application.dataset.applicationView='';
    const citations=workbench && detail.can_review!==false?action('本页引用',()=>view('citations')):null;
    if(citations) citations.dataset.pageCitations='';
    tabs.append(...(workbench?[readings,...(citations?[citations]:[]),application]:[application,readings]));root.append(tabs,content);
    let page,active,original,selected,expense,lookup,allowedChecks=scope?.checks;
    const byPage=new Map();
    if (workbench) for (const f of graph.facts) {
      if (!readable(f)) continue;
      const key=f.doc+'/p'+f.page;
      if (!byPage.has(key)) byPage.set(key,[]);
      byPage.get(key).push(f);
    }
    function description(group) {
      const numbers=[...new Set(group.facts.filter(f=>f.field==='invoice_id').map(f=>f.value))];
      const label=numbers.length===1?' · '+numbers[0]:'';
      return group.name+(group.page?' · 第 '+group.page+' 页':'')+label+(group.confirmed?'':' · 票种待核');
    }
    function applicationView() {
      const source=el('small','提单人填报 · R'+bundle.rev,'small');
      const summary=PaymentApplication.details(request.application);
      const id=el('code',detail.id);
      const copy=action('复制单号',async()=>{
        try {await navigator.clipboard.writeText(detail.id);copy.textContent='已复制';}
        catch {const range=document.createRange();range.selectNodeContents(id);const selection=getSelection();selection.removeAllRanges();selection.addRange(range);copy.textContent='单号已选中';}
      },'text-button');
      const submitted=[['提单人',detail.submitter_name],['提单部门',detail.submitter_department],['付款主体',request.payer],
        ['申请总额',request.currency+' '+PaymentApplication.display(PaymentApplication.cents(request.total))]];
      for (const [key,value] of submitted.reverse()) if (value) summary.prepend(box('',el('dt',key),el('dd',value)));
      return [source,summary,box('application-id',id,copy)];
    }
    function invoiceView() {
      if (!groups.length) return [el('p',scope?'本行没有引用可辨识的发票。':'本版没有可辨识的发票。','small')];
      const group=groups.find(g=>g.key===active);
      const select=el('select');select.setAttribute('aria-label','选择发票');
      if (!group) {const placeholder=new Option('选择发票','');placeholder.disabled=true;select.add(placeholder);}
      for (const g of groups) select.add(new Option(description(g),g.key));
      select.value=group?.key || '';
      select.onchange=()=>{
        const next=groups.find(g=>g.key===select.value);
        active=next.key;
        const first=next.facts.find(f=>f.field==='invoice') || next.facts[0];
        const number=next.page || first?.page;
        if (number) read(next.doc,number);
        view('readings');content.querySelector('select')?.focus({preventScroll:true});
      };
      if (!group) return [select,el('p','当前原页未归入发票，选择一张发票可核对票面字段。','small')];
      const table=el('table','','invoice-readings');
      table.setAttribute('aria-label','发票字段及原件依据');
      const header=table.createTHead().insertRow();
      for (const title of ['票面字段','提取值','原件依据']) {const th=el('th',title);th.scope='col';header.append(th);}
      const body=table.createTBody();
      for (const [field,label] of Object.entries(fields)) {
        const readings=group.facts.filter(f=>f.field===field);
        if (!readings.length && !essential.has(field)) continue;
        const different=new Set(readings.map(f=>f.value)).size>1;
        for (const f of readings.length?readings:[null]) {
          const row=body.insertRow(), title=el('th',label);title.scope='row';row.append(title);
          if (!f) {row.insertCell().textContent=scope?'本行无引用':'未提取';row.insertCell().textContent='—';continue;}
          row.dataset.invoiceFact=f.id;
          const value=row.insertCell(), evidence=row.insertCell();
          value.append(el('strong',f.value),tag(f.status));
          if (different) value.append(el('small','多种读数','invoice-ambiguity'));
          const at='第 '+f.page+' 页'+(f.source_line?.number?' · 第 '+f.source_line.number+' 行':'');
          const jump=action(at,()=>{read(f.doc,f.page,f);const pane=$('#attachment-preview');pane.focus({preventScroll:true});pane.scrollIntoView({block:'center'});},'text-button');
          jump.dataset.attachmentFact=f.id;
          jump.title=f.source_line?.text || f.quote;
          evidence.append(jump);
          if (canReviewCurrentPaper()) evidence.append(action('更正',()=>openAmend(f.doc,f.page,f),'text-button'));
        }
      }
      return [select,table];
    }
    function pageView() {
      const facts=byPage.get(original) || [];
      const mark=receiptEntry?.visual;
      let observed=null;
      if(mark && original===mark.doc+'/p'+mark.page) observed=PaymentReceiptMarks.readings(receiptEntry,bundle);
      else if(submission && original?.split('/')[0]===submission.reply.attachment.doc) {
        observed=el('section','','receipt-mark-readings');observed.dataset.employeeFile=String(submission.point.seq);
        observed.append(el('strong','员工指定资料 · '+PaymentReceiptMarks.names[submission.point.visual.purpose]));
        if(submission.reply.note) observed.append(el('p',submission.reply.note));
      }
      if (!facts.length) return [observed || el('p',scope?'所选付款行在此页没有引用字段。':'此页没有可核对的提取字段。','small')];
      const list=el('dl','','page-readings');
      for (const f of facts) {
        const label=f.label || fields[f.field] || f.field;
        const line=f.source_line?.number;
        const at=line?'原文第 '+line+' 行':'查看第 '+f.page+' 页';
        const jump=action(at,()=>read(f.doc,f.page,f),'text-button');
        jump.setAttribute('aria-label','核对'+label+'，'+at);
        const value=f.field.includes('account')?'账号见原页':f.value;
        const title=el('dt',label),dd=el('dd');
        title.append(tag(f.status));dd.append(el('strong',value));
        const actions=box('page-field-actions',jump);
        const checks=citing(bundle.report,f.id,allowedChecks);
        if(scope?.expenseLine && !checks.length) dd.append(el('small','本范围暂无质检引用','small'));
        if(f.amendment) {
          const key=scope?.expenseLine && request.expense_lines?scope.member || 'payment/expense-line/'+scope.expenseLine:
            expense && checks.length?expense.key:scope?.key?'payment/recipient/'+scope.key:null;
          actions.append(PaymentFieldHistory.button(bundle,[f],scope && !key?'整单更正记录':'更正记录',key));
        }
        if (detail.can_review!==false && checks.length) {
          const related=action(checks.length+' 项质检',()=>{
            read(f.doc,f.page,f);PaymentChat.inspectField(bundle,f.id,scope?.key);
          },'text-button field-checks');
          related.setAttribute('aria-label','查看引用'+label+'的 '+checks.length+' 项质检');actions.append(related);
        }
        if (canReviewCurrentPaper()) actions.append(action('更正',()=>openAmend(f.doc,f.page,f),'text-button'));
        dd.append(actions);
        const row=box('page-reading',title,dd);row.dataset.pageFact=f.id;
        if (selected===f.id) row.setAttribute('aria-current','true');
        list.append(row);
      }
      return observed?[observed,list]:[list];
    }
    function view(key) {
      lookup?.abort();lookup=null;
      page=key;
      application.setAttribute('aria-pressed',String(key==='application'));readings.setAttribute('aria-pressed',String(key==='readings'));
      citations?.setAttribute('aria-pressed',String(key==='citations'));
      if(key==='citations') {
        lookup=new AbortController();
        const host=box('page-citations');content.replaceChildren(host);content.scrollTop=0;
        PaymentPageCitations.show(host,bundle,scope,expense,original,lookup.signal);
      } else content.replaceChildren(...(key==='application'?applicationView():workbench?pageView():invoiceView()));
    }
    function follow(doc,number,resumeInvoice=false,fact=null) {
      if (workbench) {
        const key=doc+'/p'+number, changed=original!==key;
        original=key;selected=fact?.id;
        if(changed && page==='citations' && !resumeInvoice) view('citations');
        else if ((changed && page==='readings') || (resumeInvoice && page!=='readings')) view('readings');
        else if (page==='readings') {
          for (const row of content.querySelectorAll('[data-page-fact]')) {
            if (row.dataset.pageFact===selected) row.setAttribute('aria-current','true');
            else row.removeAttribute('aria-current');
          }
        }
        if (resumeInvoice && selected) {
          const row=content.querySelector('[aria-current=true]');
          if (row) content.scrollTop+=row.getBoundingClientRect().top-content.getBoundingClientRect().top;
        }
        return;
      }
      const group=groups.find(g=>g.doc===doc && (!g.page || g.page===number));
      if (group?.key!==active || resumeInvoice && group) {
        active=group?.key;if (page==='readings' || resumeInvoice && group) view('readings');
      }
    }
    view(workbench?'readings':'application');
    function setExpense(fee) {
      if(expense?.key===fee?.key) return;
      expense=fee;allowedChecks=fee?new Set(fee.checks):scope?.checks;
      if(page==='readings' || page==='citations') view(page);
    }
    return {root,follow,setExpense,showCitations:()=>{if(citations && page!=='citations') view('citations');},dispose:()=>lookup?.abort()};
  }
  return {panel,openApplicationDate,citing};
})();
