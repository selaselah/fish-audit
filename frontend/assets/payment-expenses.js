const PaymentExpenses = (() => {
  const editors=new WeakMap();
  const feeCount=groups=>groups.reduce((n,g)=>n+g.lines.length,0);
  const money=value=>'¥'+PaymentApplication.display(PaymentApplication.cents(value));
  const verdict={pass:'相符',review:'待核验',reject:'发现问题'};
  const severity={ok:'相符',missing:'待补证',risk:'风险',issue:'问题'};

  function editor(payee,data) {
    const group=el('section','','expense-input-group'), title=el('strong'), total=el('output');
    total.setAttribute('aria-live','polite');
    const list=box('expense-input-lines');
    function add(item={},focus=false) {
      const entry=box('expense-input-line');
      for (const [key,label] of [['description','费用项目'],['amount','本次金额（元）'],['invoice_id','发票号码（选填）']]) {
        const field=el('label',label), input=el('input');
        input.dataset.expenseField=key;input.value=item[key] || '';
        input.maxLength=key==='amount'?16:120;input.required=key!=='invoice_id';
        if (key==='amount') {input.inputMode='decimal';input.pattern=PaymentApplication.money.source;}
        field.append(input);entry.append(field);
      }
      const remove=action('移除',()=>{
        const next=entry.nextElementSibling || entry.previousElementSibling;
        entry.remove();PaymentApplication.balance();state.key=null;
        (next?.querySelector('input') || addButton).focus();
      },'text-button');
      remove.setAttribute('aria-label','移除费用行');entry.append(remove);list.append(entry);
      if (focus) {PaymentApplication.balance();state.key=null;entry.querySelector('input').focus();}
    }
    const addButton=action('＋ 添加费用行',()=>add({},true),'text-button');
    group.append(box('expense-input-head',title,addButton),list,total);
    $('#expense-editors').append(group);
    editors.set(payee,{group,title,list,total,addButton});
    for (const item of data.expenses || []) add(item);
  }
  function remove(payee) {editors.get(payee)?.group.remove();}
  function refresh(rows) {
    const count=$('#expense-editors').querySelectorAll('.expense-input-line').length;
    for (const [i,row] of rows.entries()) {
      const field=editors.get(row);if (!field) continue;
      field.title.textContent='收款行 '+(i+1)+' · '+(row.querySelector('[data-field=name]').value || '未填收款人');
      field.addButton.disabled=count>=100;
      const costs=[...field.list.querySelectorAll('[data-expense-field=amount]')].map(input=>PaymentApplication.cents(input.value));
      const sum=costs.reduce((a,b)=>a+(b || 0n),0n), declared=PaymentApplication.cents(row.querySelector('[data-field=amount]').value);
      field.total.hidden=!costs.length;
      field.total.textContent=costs.length+' 条费用 · 合计 ¥'+PaymentApplication.display(sum);
      if (costs.every(c=>c!==null) && declared!==null && declared!==sum) field.total.textContent+=' · 与收款行相差 ¥'+PaymentApplication.display(declared-sum);
    }
    $('#expense-entry-count').textContent=count?'· '+count+' 条':'';
  }
  function read(payee) {
    const rows=editors.get(payee).list.children;
    if (!rows.length) return {};
    return {expenses:[...rows].map(row=>Object.fromEntries([...row.querySelectorAll('input')]
      .map(input=>[input.dataset.expenseField,input.value.trim()]).filter(([,value])=>value)))};
  }
  function groups(request,bundle) {
    return bundle?.expense_review?.groups || request.recipients.map((r,i)=>({row:String(i+1),name:r.name,
      lines:(r.expenses || []).map((l,j)=>({...l,key:'payment/expense/'+(i+1)+'/'+(j+1),number:j+1,checks:[]}))}));
  }
  function lineStatus(line) {
    return line.checks.length?verdict[line.result.verdict]:(line.result?'未出具行级结论':'待质检');
  }
  function statusPill(line) {
    const pill=el('span',lineStatus(line),'expense-status');
    pill.dataset.verdict=line.checks.length?line.result.verdict:'pending';return pill;
  }
  function sheet(request,bundle,rowKey='',interactive=true) {
    const groupList=groups(request,bundle).filter(g=>!rowKey || g.row===rowKey);
    const count=feeCount(groupList), section=el('section','','expense-sheet');
    section.setAttribute('aria-label','提单费用明细');
    const header=box('expense-sheet-head',el('strong','费用明细'),el('small',count?count+' 条':'原提单未拆分费用'));
    section.append(header);
    if (!count) return section;
    const {frame,body}=PaymentApplication.table('逐项填报的费用明细',['费用项目','收款人','本次金额',interactive?'行级结论':'发票号码']);
    frame.classList.add('expense-sheet-scroll');
    for (const g of groupList) {
      for (const line of g.lines) {
        const tr=body.insertRow(), th=el('th',line.description);th.scope='row';tr.dataset.expenseRow=line.key;
        tr.append(th);tr.insertCell().textContent=g.name;tr.insertCell().textContent=money(line.amount);
        const last=tr.insertCell();
        if (!interactive) last.textContent=line.invoice_id || '未填报';
        else if (line.checks.length) {
          const jump=action('',()=>PaymentChat.openExpense(line.key),'expense-jump');
          jump.append(statusPill(line),glyph('chevron-right'));jump.setAttribute('aria-label','查看'+line.description+'的行级结论');last.append(jump);
        } else last.append(statusPill(line));
      }
      if (!g.lines.length) {
        const tr=body.insertRow();tr.insertCell().textContent='未拆分费用';tr.insertCell().textContent=g.name;
        tr.insertCell().colSpan=2;
      }
    }
    section.append(frame);return section;
  }
  function ruleRows(ctx,ids) {
    const list=box('expense-rule-list');
    for (const id of ids) {
      const f=ctx.findings.get(id);if (!f) continue;
      const row=action('',()=>PaymentChat.openInspection(f),'expense-rule');
      row.dataset.expenseRule=id;
      const reviewed=ctx.bundle.review_log?.states[id]?.action==='review';
      const name=el('span',f.title);if (reviewed) name.append(el('small',' · 已复核'));
      row.append(el('span',f.rule,'expense-rule-code'),name,el('span',severity[f.status],'chat-severity '+f.status));
      list.append(row);
    }
    return list;
  }
  function shared(ctx,label,ids) {
    const available=ids.filter(id=>ctx.findings.has(id));
    if (!available.length) return null;
    const group=el('details','','expense-common'), summary=el('summary',label);
    summary.append(el('small',available.length+' 项'));group.append(summary);
    group.addEventListener('toggle',()=>{if (group.open && !group.lastElementChild.matches('.expense-rule-list')) group.append(ruleRows(ctx,available));});
    return group;
  }
  function original(ctx,source) {
    const doc=ctx.index.documents.get(source.doc);
    const call=ctx.bundle.report.calls.pages.find(p=>p.doc===source.doc && p.page===source.page);
    function jump(n,quote,label) {
      const ref='expense-item/'+source.doc+'/p'+source.page+'/l'+n;
      const rects=call?.payment_expense_rects?.[String(n)] || [];
      const button=action(label+' · 第 '+source.page+' 页第 '+n+' 行',()=>{
        if (state.bundle?.sha256!==ctx.bundle.sha256 || !doc) return;
        const reading={doc,page:source.page,rawLine:n,ref,quote,rects,label,option:label+' · 第 '+n+' 行',quality:'payment_expense_line'};
        OriginalReader.open(doc,source.page,{lineHint:n,rawRef:ref,printedSource:reading});
      },'text-button');
      button.dataset.expenseSource=source.doc+'/p'+source.page+'/l'+n;
      button.setAttribute('aria-label',(doc?.name || '发票')+' · '+button.textContent);
      button.setAttribute('aria-haspopup','dialog');return button;
    }
    const proof=box('expense-original',el('blockquote',source.quote),jump(source.line,source.quote,'查看原文'));
    if (source.header_quote) proof.append(jump(source.header_line,source.header_quote,'查看金额表头'));
    return proof;
  }
  function ruleSources(ctx,f) {
    if (!['F08','F09'].includes(f.rule)) return [];
    for (const group of ctx.bundle.expense_review?.groups || []) {
      const line=group.lines.find(item=>item.checks.includes(f.id));
      if (line) return line.sources.map(source=>original(ctx,source));
    }
    return [];
  }
  function hierarchy(ctx,rowKey) {
    const review=ctx.bundle.expense_review;
    if (!review) return null;
    const groupList=review.groups.filter(g=>!rowKey || g.row===rowKey);
    const count=feeCount(groupList), tree=el('section','','expense-tree');
    tree.setAttribute('aria-label','费用行与规则级结论');
    tree.append(box('expense-tree-head',el('h3','费用行结论'),el('small',count+' 条')));
    if (!count) tree.append(el('p','原提单未拆分费用，本版仅有整单及收款行共用检查。','expense-empty'));
    for (const group of groupList) {
      for (const line of group.lines) {
        const branch=el('details','','expense-branch'), summary=el('summary');
        branch.dataset.expenseKey=line.key;
        summary.append(box('expense-branch-label',el('strong',line.description),el('small','收款行 '+group.row+' · '+group.name)),
          box('expense-branch-value',el('b',money(line.amount)),statusPill(line)),glyph('chevron-down'));
        if (line.comparison) {
          const diff=line.comparison.difference;
          if (diff!=='0.00') summary.firstElementChild.append(el('small',(diff.startsWith('-')?'低于票面 ':'超出票面 ')+money(diff.replace(/^-/u,'')),'expense-difference'));
        }
        const reviewed=line.checks.filter(id=>ctx.bundle.review_log?.states[id]?.action==='review').length;
        if (reviewed) summary.firstElementChild.append(el('small','人工已复核 '+reviewed+'/'+line.checks.length+' 项'));
        branch.append(summary);
        branch.addEventListener('toggle',()=>{
          if (!branch.open || branch.children.length>1) return;
          const rules=ruleRows(ctx,line.checks);
          rules.prepend(el('small','规则级结论 · '+line.checks.length+' 项','expense-rule-caption'));
          if (line.comparison) rules.append(el('small','本次填报 '+money(line.amount)+' · 票面该项 '+money(line.comparison.invoice_amount),'expense-invoice-number'));
          if (line.invoice_id) rules.append(el('small','填报发票号码 '+line.invoice_id,'expense-invoice-number'));
          for (const source of line.sources) rules.append(original(ctx,source));
          branch.append(rules);
        });
        tree.append(branch);
      }
      const common=shared(ctx,'收款行 '+group.row+' 共用检查',group.checks);if (common) tree.append(common);
    }
    if (!rowKey) {const common=shared(ctx,'整单共用检查',review.common);if (common) tree.append(common);}
    return tree;
  }
  return {editor,remove,refresh,read,sheet,hierarchy,ruleSources};
})();
