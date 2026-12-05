const PaymentExpenses = (() => {
  const editors=new WeakMap();
  const feeCount=groups=>groups.reduce((n,g)=>n+g.lines.length,0);
  const money=value=>'¥'+PaymentApplication.display(PaymentApplication.cents(value));
  const verdict={pass:'相符',review:'待核验',reject:'发现问题'};
  const severity={ok:'相符',missing:'待补证',risk:'风险',issue:'问题'};
  const invoiceRules=new Set(['F08','F09','F12']);
  const isExpenseRule=rule=>invoiceRules.has(rule) || ['F10','F13','F14','F17'].includes(rule);
  let nextPeriodId=0;

  function periodEditor(item) {
    const fields=box('expense-period-fields');
    fields.id='expense-service-period-'+(++nextPeriodId);
    fields.setAttribute('role','group');fields.setAttribute('aria-label','费用类别与服务期间');
    const toggle=action('类别与期间',()=>expand(fields.hidden),'text-button expense-period-toggle');
    toggle.append(glyph('chevron-down'));toggle.setAttribute('aria-controls',fields.id);
    function expand(open) {
      fields.hidden=!open;toggle.setAttribute('aria-expanded',String(open));
    }
    function date(key,label) {
      const field=el('label',label), input=el('input');
      input.type='date';input.max='9999-12-31';input.dataset.expenseField=key;
      input.value=item[key] || '';
      input.addEventListener('invalid',()=>{
        $('#payment-expense-entry').open=true;expand(true);
      });
      field.append(input);fields.append(field);return input;
    }
    const label=el('label','本行费用类别'), category=el('input');
    category.maxLength=120;category.dataset.expenseField='category';category.value=item.category || '';
    category.placeholder='沿用整单类别';label.append(category);fields.append(label);
    const start=date('service_start','服务起日'), end=date('service_end','服务止日');
    const copy=action('使用申请费用期间',()=>{
      start.value=$('[data-application=period_start]').value;
      end.value=$('[data-application=period_end]').value;
      end.dispatchEvent(new Event('input',{bubbles:true}));
    },'text-button expense-copy-period');
    function sync() {
      PaymentApplication.period(start,end);
      const filled=Boolean(category.value || start.value || end.value);
      toggle.dataset.filled=String(filled);
      toggle.title=[category.value,start.value || end.value?(start.value || '未填起日')+' 至 '+(end.value || '未填止日'):''].filter(Boolean).join(' · ') || '本行费用类别与服务期间（选填）';
    }
    fields.append(copy);fields.addEventListener('input',sync);
    expand(false);sync();
    return {toggle,fields};
  }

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
      const period=periodEditor(item);
      remove.setAttribute('aria-label','移除费用行');
      entry.append(box('expense-input-actions',period.toggle,remove),period.fields);list.append(entry);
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
    const list=$('#expense-editors'), count=list.querySelectorAll('.expense-input-line').length;
    const start=$('[data-application=period_start]'), end=$('[data-application=period_end]');
    const canCopy=(start.value || end.value) && [start,end].every(input=>input.validity.valid && (!input.value || input.value.length===10));
    for (const button of list.querySelectorAll('.expense-copy-period')) button.disabled=!canCopy;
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
    return {expenses:[...rows].map(row=>Object.fromEntries([...row.querySelectorAll('[data-expense-field]')]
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
  function declaredTerms(fee,label) {
    if(!fee?.category && !fee?.service_start && !fee?.service_end) return null;
    const details=fold(label);
    if(fee.category) details.append(el('small','本行费用类别 · '+fee.category));
    if(fee.service_start || fee.service_end) details.append(el('small','服务期间 · '+(fee.service_start || '未填起日')+' 至 '+(fee.service_end || '未填止日')));
    details.className='expense-sheet-period';return details;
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
        const tr=body.insertRow(), th=el('th');th.scope='row';tr.dataset.expenseRow=line.key;
        const fee=request.recipients[Number(g.row)-1]?.expenses?.[line.number-1];
        th.append(declaredTerms(fee,line.description) || el('span',line.description));
        tr.append(th);tr.insertCell().textContent=g.name;tr.insertCell().textContent=money(line.amount);
        const last=tr.insertCell();
        if (!interactive) last.textContent=line.invoice_id || '未填报';
        else if (line.checks.length) {
          const jump=action('',()=>PaymentChat.openExpense(line.key),'expense-jump');
          jump.append(statusPill(line),glyph('chevron-right'));jump.setAttribute('aria-label','查看'+line.description+'的行级结论');last.append(jump);
        } else if(!bundle && state.detail?.can_review && PaymentRun.active(state.detail)) {
          const jump=action('',()=>PaymentChat.followExpense(g.row,line.key),'expense-jump');
          jump.append(statusPill(line),glyph('chevron-right'));jump.setAttribute('aria-label','跟进'+g.name+'的'+line.description+'质检');last.append(jump);
        } else last.append(statusPill(line));
      }
      if (!g.lines.length) {
        const tr=body.insertRow();tr.insertCell().textContent='未拆分费用';tr.insertCell().textContent=g.name;
        tr.insertCell().colSpan=2;
      }
    }
    section.append(frame);return section;
  }
  function ruleRows(ctx,ids,feeKey) {
    const list=box('expense-rule-list');
    for (const id of ids) {
      const f=ctx.findings.get(id);if (!f) continue;
      const row=action('',()=>PaymentChat.openInspection(f,feeKey),'expense-rule');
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
  function locate(bundle,{expense,payrow,raw_ref,doc,page,line,expense_rule}) {
    const report=bundle?.report;
    if (report?.graph.payment_expense_sources?.format!=='invoice-expense-lines/1' ||
        raw_ref!=='expense-item/'+doc+'/p'+page+'/l'+line) return null;
    const group=bundle.expense_review?.groups.find(group=>group.row===payrow);
    const fee=group?.lines.find(item=>item.key===expense);
    if (!fee || !report.findings.some(f=>invoiceRules.has(f.rule) && fee.checks.includes(f.id) &&
      (expense_rule==null || f.id===expense_rule && f.evidence.includes(doc+'/p'+page) && (f.rule!=='F12' ||
        f.fee_category?.origin?.kind==='line' && f.fee_category.origin.doc===doc && f.fee_category.origin.page===page &&
        [f.fee_category.origin.line,f.fee_category.origin.header_line].includes(line))))) return null;
    const source=fee.sources?.find(s=>s.doc===doc && s.page===page && (s.line===line || s.header_line===line));
    const file=report.graph.documents.find(d=>d.id===doc);
    if (!source || !file) return null;
    const header=source.header_line===line, label=header?(expense_rule?.startsWith('F12-')?'项目表头':'金额表头'):'费用项目原行';
    const call=report.calls.pages.find(p=>p.doc===doc && p.page===page);
    return {doc:file,page,rawLine:line,ref:raw_ref,quote:header?source.header_quote:source.quote,
      rects:call?.payment_expense_rects?.[String(line)] || [],label,option:label+' · 第 '+line+' 行',
      quality:'payment_expense_line',description:fee.description,expense,payrow,expense_rule};
  }
  function fromRoute(bundle,params) {
    const keys=['rev','payrow','expense','expense_rule','walktab','walkdoc','walkpage','walkline','walkraw'];
    if (!bundle || params.get('rev')!==String(bundle.rev) || params.has('walktab') && params.get('walktab')!=='report' ||
        [...params.keys()].some(k=>!keys.includes(k) || params.getAll(k).length!==1)) return null;
    const page=params.get('walkpage'), line=params.get('walkline'), positive=/^[1-9]\d{0,7}$/u;
    if (!positive.test(page) || !positive.test(line)) return null;
    return locate(bundle,{payrow:params.get('payrow'),expense:params.get('expense'),expense_rule:params.get('expense_rule'),
      raw_ref:params.get('walkraw'),doc:params.get('walkdoc'),page:Number(page),line:Number(line)});
  }
  function original(ctx,source,group,fee,rule) {
    const doc=ctx.index.documents.get(source.doc);
    function jump(n,label) {
      const params=new URLSearchParams({rev:ctx.bundle.rev,payrow:group.row,expense:fee.key,walktab:'report',
        walkdoc:source.doc,walkpage:source.page,walkline:n,walkraw:'expense-item/'+source.doc+'/p'+source.page+'/l'+n});
      if (rule) params.set('expense_rule',rule);
      const button=Team.paperLink(label+' · '+n+' 行',ctx.id,'text-button',params);
      button.dataset.expenseSource=source.doc+'/p'+source.page+'/l'+n;
      button.setAttribute('aria-label',(doc?.name || '发票')+' · 第 '+source.page+' 页 · '+label+'第 '+n+' 行');
      button.setAttribute('aria-haspopup','dialog');return button;
    }
    const links=box('expense-source-actions',jump(source.line,'发票原行'));
    if (source.header_quote) links.append(jump(source.header_line,rule?.startsWith('F12-')?'项目表头':'金额表头'));
    if(doc?.mail_source) links.append(PaymentMail.button(ctx.id,ctx.bundle.rev,doc.mail_source));
    const file=el('small',(doc?.name || '发票')+' · 第 '+source.page+' 页','expense-source-file');
    return box('expense-original',file,el('blockquote',source.quote),links);
  }
  function difference(line) {
    const value=line.comparison?.difference;
    return value && value!=='0.00'?(value.startsWith('-')?'低于票面 ':'超出票面 ')+money(value.replace(/^-/u,'')):'';
  }
  function sharedInvoice(ctx,finding,selectedKey) {
    const shared=finding.shared_invoice,owner=PaymentInspection.findingExpense(ctx.bundle,finding);
    if(!shared || !owner || !shared.members.includes(owner.fee.key)) return null;
    const source=owner.fee.sources.find(s=>s.doc===shared.doc && s.page===shared.page && s.line===shared.line);
    if(!source || !finding.evidence.includes(source.doc+'/p'+source.page)) return null;
    const panel=el('section','','shared-invoice-card');
    panel.dataset.sharedInvoice=source.doc+'/p'+source.page+'/l'+source.line;
    panel.append(box('shared-invoice-title',el('strong','共用同一票面行'),tag(finding.status)),
      el('small',owner.group.name+' · '+owner.fee.description,'scoped-chat-payee'));
    const amounts=el('dl','','scoped-chat-amounts');
    for(const [label,value] of [['票面该行',shared.invoice_amount],['申报合计',shared.claimed_total]]) {
      amounts.append(box('',el('dt',label),el('dd',money(value))));
    }
    const delta=shared.difference,below=delta.startsWith('-');
    panel.append(amounts,el('strong',delta==='0.00'?'合计相符 · 分摊依据待核':
      (below?'合计低于票面 ':'合计超出票面 ')+money(below?delta.slice(1):delta),'shared-invoice-difference'));
    const members=el('ul','','shared-invoice-members'),keys=new Set(shared.members);
    for(const line of ctx.bundle.expense_review.expense_lines) {
      line.allocations.forEach((part,index)=>{
        if(!keys.has(part.key)) return;
        const peer=line.checks.map(id=>ctx.findings.get(id)).find(f=>f?.rule==='F09' && f.evidence.includes(part.key));
        if(!peer?.shared_invoice?.members.includes(owner.fee.key)) return;
        const link=Team.paperLink('',ctx.id,'',new URLSearchParams({rev:ctx.bundle.rev,payrow:part.row,walktab:'report',finding:peer.id}));
        link.append(el('span','费用 '+line.number+' · 分配 '+(index+1)),el('strong',money(part.amount)),glyph('chevron-right'));
        link.dataset.sharedExpense=part.key;
        if(part.key===(selectedKey===undefined?owner.fee.key:selectedKey)) link.setAttribute('aria-current','true');
        const li=el('li');li.append(link);members.append(li);
      });
    }
    if(members.children.length!==keys.size) return null;
    panel.append(members,original(ctx,source,owner.group,owner.fee,finding.id));
    return panel;
  }
  function ruleSources(ctx,f,showAmount=false) {
    if (f.rule==='F15') return PaymentMail.rule(ctx,f);
    if (f.rule==='F17') return PaymentDeliveryScope.roster(ctx,f);
    if (f.rule==='F14') return PaymentDeliveryScope.receipt(ctx,f);
    if (f.rule==='F13') return PaymentDeliveryScope.comparison(ctx,f);
    if (!invoiceRules.has(f.rule)) return [];
    const owner=PaymentInspection.findingExpense(ctx.bundle,f);
    const review=PaymentInvoiceReview.disclosure(ctx,f,owner);
    if (f.rule==='F12') {
      const pane=ExpenseCategories.comparison(ctx.bundle,f);
      if (!pane) return review;
      const proof=f.fee_category.origin;
      if (proof?.kind==='line' && owner) {
        const src=owner.fee.sources.find(s=>s.doc===proof.doc && s.page===proof.page && s.line===proof.line);
        if (src) pane.append(original(ctx,src,owner.group,owner.fee,f.id));
      } else if (proof?.kind==='fact' && ctx.index.facts.has(proof.ref)) {
        const doc=ctx.index.documents.get(proof.doc), query=new URLSearchParams({rev:ctx.bundle.rev,fact:proof.ref});
        pane.append(el('blockquote',proof.quote),Team.paperLink((doc?.name || '发票')+' · 第 '+proof.page+' 页',ctx.id,'text-button',query));
      }
      return [pane,...review];
    }
    for (const group of ctx.bundle.expense_review?.groups || []) {
      const line=group.lines.find(item=>item.checks.includes(f.id));
      if (line) {
        const shared=f.shared_invoice && sharedInvoice(ctx,f);
        const items=shared?[shared]:(line.sources || []).filter(s=>f.evidence.includes(s.doc+'/p'+s.page)).map(source=>original(ctx,source,group,line,f.id));
        const amount=showAmount && f.rule==='F09' && difference(line);
        if(amount && items.length) items.unshift(el('strong',amount,'expense-difference'));
        if(['F08','F09'].includes(f.rule) && ctx.bundle.expense_review?.allocation_returns && f.status!=='ok' && canReviewCurrentPaper()) {
          const button=shared?action('拟整单退回补件',()=>draftSupplement('',f,null,ctx.bundle),'outline'):
            action('按此分配退回补件',()=>draftSupplement('请补充'+line.description+'付给'+group.name+'的凭证，核对本次分配 ¥'+line.amount+'。',f,null,ctx.answerBundle),'outline');
          button.dataset.returnAllocation=line.key;items.push(button);
        }
        return [...review,...items];
      }
    }
    return [];
  }
  function hierarchy(ctx,rowKey,feeKey=null) {
    const review=ctx.bundle.expense_review;
    if (!review) return null;
    const route=Team.route().params;
    const groupList=review.groups.filter(g=>!rowKey || g.row===rowKey);
    const count=feeCount(groupList), tree=el('section','','expense-tree');
    tree.setAttribute('aria-label','费用行与规则级结论');
    tree.append(box('expense-tree-head',el('h3','费用行结论'),el('small',(feeKey?1:count)+' 条')));
    if (!count) tree.append(el('p','原提单未拆分费用，本版仅有整单及收款行共用检查。','expense-empty'));
    for (const group of groupList) {
      for (const line of group.lines) {
        if(feeKey && feeKey!==line.key) continue;
        const branch=el('details','','expense-branch'), summary=el('summary');
        branch.dataset.expenseKey=line.key;
        summary.append(box('expense-branch-label',el('strong',line.description),el('small','收款行 '+group.row+' · '+group.name)),
          box('expense-branch-value',el('b',money(line.amount)),statusPill(line)),glyph('chevron-down'));
        const amount=difference(line);
        if(amount) summary.firstElementChild.append(el('small',amount,'expense-difference'));
        const reviewed=line.checks.filter(id=>ctx.bundle.review_log?.states[id]?.action==='review').length;
        if (reviewed) summary.firstElementChild.append(el('small','人工已复核 '+reviewed+'/'+line.checks.length+' 项'));
        branch.append(summary);
        branch.addEventListener('toggle',()=>{
          if (!branch.open || branch.children.length>1) return;
          const rules=ruleRows(ctx,line.checks,line.key);
          rules.prepend(el('small','规则级结论 · '+line.checks.length+' 项','expense-rule-caption'));
          if (line.comparison) rules.append(el('small','本次填报 '+money(line.amount)+' · 票面该项 '+money(line.comparison.invoice_amount),'expense-invoice-number'));
          if (line.invoice_id) rules.append(el('small','填报发票号码 '+line.invoice_id,'expense-invoice-number'));
          if (line.checks.some(id=>invoiceRules.has(ctx.findings.get(id)?.rule))) {
            for (const source of line.sources || []) rules.append(original(ctx,source,group,line));
          }
          if (branch.dataset.selectedRule) rules.querySelector('[data-expense-rule="'+CSS.escape(branch.dataset.selectedRule)+'"]')?.setAttribute('aria-current','true');
          branch.append(rules);
        });
        if (feeKey===line.key || route.get('payrow')===group.row && route.get('expense')===line.key && route.get('rev')===String(ctx.bundle.rev)) {
          branch.open=true;
          if (line.checks.includes(route.get('expense_rule'))) branch.dataset.selectedRule=route.get('expense_rule');
        }
        tree.append(branch);
      }
      if(!feeKey) {const common=shared(ctx,'收款行 '+group.row+' 共用检查',group.checks);if (common) tree.append(common);}
    }
    if (!rowKey && !feeKey) {const common=shared(ctx,'整单共用检查',review.common);if (common) tree.append(common);}
    return tree;
  }
  return {periodEditor,declaredTerms,editor,remove,refresh,read,groups,sheet,hierarchy,isExpenseRule,ruleSources,locate,fromRoute,difference,sharedInvoice};
})();
