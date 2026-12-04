// The expense is the review scope. A split identifies its destination and the original evidence for that payment.
const PaymentBatchDesk=(()=>{
  const money=value=>'¥'+PaymentApplication.display(PaymentApplication.cents(value));
  const lineKey=n=>'payment/expense-line/'+n;
  function lines(request,bundle) {
    if(!request) return [];
    if(bundle?.expense_review?.expense_lines) return bundle.expense_review.expense_lines;
    const groups=PaymentExpenses.groups(request,bundle);
    const items=groups.flatMap(group=>group.lines.map((fee,i)=>({row:group.row,key:fee.key || 'payment/expense/'+group.row+'/'+(i+1),name:group.name,amount:fee.amount,fee})));
    if(!request.expense_lines) return items.map(({fee,...a},i)=>({
      key:lineKey(i+1),number:i+1,description:fee.description,amount:fee.amount,allocations:[a],checks:fee.checks || [],shared:[],result:fee.result
    }));
    const counters=new Map(),destinations=new Map(request.recipients.map((r,i)=>[JSON.stringify([r.name,r.account,r.reference]),i+1]));
    return request.expense_lines.map((line,i)=>({...line,key:lineKey(i+1),number:i+1,checks:[],shared:[],allocations:line.allocations.map(a=>{
      const row=destinations.get(JSON.stringify([a.name,a.account,a.reference])),n=(counters.get(row) || 0)+1;counters.set(row,n);
      return {key:'payment/expense/'+row+'/'+n,row:String(row),name:a.name,amount:a.amount};
    })}));
  }
  function selected(all,params) {
    if(params.has('expense_line')) return !params.has('payrow') && params.getAll('expense_line').length===1?all.find(line=>String(line.number)===params.get('expense_line')) || null:null;
    const key=params.get('quality_fee') || params.get('expense') || params.get('run_fee');
    return key?all.find(line=>line.allocations.some(a=>a.key===key && a.row===params.get('payrow'))) || null:null;
  }
  function status(line) {
    const result=line.result?.verdict;
    const node=el('span',({pass:'相符',review:'待核验',reject:'发现问题'})[result] || '待质检','expense-status');
    node.dataset.verdict=result || 'pending';return node;
  }
  function payees(line) {
    const names=[...new Set(line.allocations.map(a=>a.name))];
    return names.length<2?names[0]:names[0]+' 等 '+names.length+' 个收款人';
  }
  function allocations(request,bundle,line,detail,interactive) {
    const {frame,body}=PaymentApplication.table('本费用的收款分配',['收款人','分配金额','收款账号','合同编号','凭证依据']);
    const params=Team.route().params,selected=params.get('quality_fee') || params.get('expense') || params.get('run_fee');
    const issues=new Set((bundle?.report.findings || []).filter(f=>f.status==='issue').map(f=>f.id));
    for(const a of line.allocations) {
      const tr=body.insertRow(),party=request.recipients[Number(a.row)-1];tr.dataset.splitKey=a.key;
      if(interactive && a.key===selected) tr.setAttribute('aria-current','true');
      const th=el('th',a.name);th.scope='row';tr.append(th);
      tr.insertCell().textContent=money(a.amount);
      const account=tr.insertCell();
      if(party.account) {
        const digits=party.account.replace(/\D/g,''),masked=digits?'尾号 '+digits.slice(-4):'查看账号';
        const button=action(masked,()=>{
          const show=button.getAttribute('aria-pressed')!=='true';
          button.textContent=show?party.account:masked;button.setAttribute('aria-pressed',String(show));
        },'row-cell-button payment-row-account');
        button.setAttribute('aria-pressed','false');account.append(button);
      } else account.textContent='未填报';
      tr.insertCell().textContent=party.reference || '未填报';
      const evidence=tr.insertCell();
      if(interactive && detail.can_review!==false && (bundle || PaymentRun.active(detail))) {
        const b=action(bundle?'核对依据':'跟进质检',()=>PaymentChat.followExpense(a.row,a.key),'text-button');
        b.setAttribute('aria-label','核对'+line.description+'付给'+a.name+'的依据');evidence.append(b);
        if(a.attention?.length) {
          const count=a.attention.filter(id=>issues.has(id)).length;
          const note=el('small',count?count+' 项问题':a.attention.length+' 项待核','allocation-attention');
          if(count) note.dataset.issue='true';
          evidence.append(note);
        }
      } else {
        const number=Number(a.key.split('/').at(-1));evidence.textContent=party.expenses?.[number-1]?.invoice_id || '未填票号';
      }
    }
    return frame;
  }
  function sheet(request,bundle,all,line,detail,choose,party) {
    const panel=el('section','','expense-sheet batch-sheet');panel.setAttribute('aria-label','费用与收款分配');
    if(line) {
      panel.dataset.expenseLine=String(line.number);
      const first=line.allocations[0],index=Number(first.key.split('/').at(-1))-1;
      const submitted=request.expense_lines?.[line.number-1] || request.recipients[Number(first.row)-1].expenses[index];
      const title=PaymentExpenses.declaredTerms(submitted,line.description) || el('strong',line.description);
      panel.append(box('batch-sheet-head',title,el('b',money(line.amount)),el('small',line.allocations.length+' 笔分配'),status(line)),
        allocations(request,bundle,line,detail,!!choose));
      return panel;
    }
    const {frame,body}=PaymentApplication.table('付款费用行',['费用项目','费用金额','收款分配','行级结论']);
    for(const entry of all.filter(l=>!party || l.allocations.some(a=>a.row===party.key))) {
      const tr=body.insertRow(),th=el('th');th.scope='row';tr.dataset.expenseLine=entry.number;
      const only=entry.allocations.length===1?entry.allocations[0]:null;
      if(only) tr.dataset.expenseRow=only.key;
      const open=()=>only && detail.can_review!==false?PaymentChat.followExpense(only.row,only.key):choose(entry.number);
      th.append(choose?action(entry.description,open,'row-cell-button'):el('span',entry.description));
      tr.append(th);tr.insertCell().textContent=money(entry.amount);tr.insertCell().textContent=payees(entry);
      const cell=tr.insertCell();
      if(choose && detail.can_review!==false) {
        const jump=action('',open,'expense-jump');jump.append(status(entry),glyph('chevron-right'));cell.append(jump);
      } else cell.append(status(entry));
    }
    if(party) panel.append(el('small','涉及 '+party.name+' 的费用','small'));
    panel.append(frame);
    return panel;
  }
  function evidenceScope(bundle,line,member) {
    if(!bundle || !line) return null;
    const members=member?line.allocations.filter(a=>a.key===member):line.allocations;
    const groups=bundle.expense_review.groups;
    const ids=member?members.flatMap(a=>{
      const g=groups.find(g=>g.row===a.row);return [...(g?.lines.find(f=>f.key===a.key)?.checks || []),...(g?.checks || [])];
    }):[...line.checks,...line.shared];
    const checks=new Set(ids),graph=bundle.report.graph,index=graphIndex(graph),refs=new Set(),pages=new Map();
    function add(doc,page) {if(!pages.has(doc)) pages.set(doc,new Set());pages.get(doc).add(page);}
    for(const finding of bundle.report.findings) {
      if(!checks.has(finding.id)) continue;
      for(const ref of finding.evidence) {
        const fact=index.facts.get(ref);
        if(fact) {refs.add(ref);add(fact.doc,fact.page);continue;}
        const page=/^(?:unit\/)?(d\d+)\/p(\d+)$/.exec(ref);
        if(page && index.nodes.has(page[1]+'/p'+page[2])) {add(page[1],Number(page[2]));continue;}
        const doc=index.documents.get(ref);
        if(doc) for(const n of OriginalReader.pageNumbers(doc,graph)) add(doc.id,n);
      }
    }
    return {key:member?members[0]?.row:null,expenseLine:line.number,member,refs,pages,checks,terms:new Set(),whole:'整笔付款'};
  }
  function summary(request,bundle=null,detail={}) {
    const all=lines(request,bundle),group=box('batch-summary');
    for(const line of all) {
      const fold=el('details');fold.open=all.length===1;
      fold.append(el('summary',line.description+' · '+money(line.amount)+' · '+line.allocations.length+' 笔收款分配'),allocations(request,bundle,line,detail,false));
      group.append(fold);
    }
    return group;
  }
  function tree(ctx,line,member=null,row=null) {
    const all=ctx.bundle.expense_review.expense_lines,host=box('expense-tree batch-tree');
    if(member && !line) line=all.find(item=>item.allocations.some(a=>a.key===member.fee.key));
    if(line) {
      const parent=action('费用 '+line.number+' · '+line.description,()=>PaymentRows.selectLine(line.number,true),'text-button');
      host.append(box('expense-tree-head',parent,el('strong',money(line.amount)),status(line)));
    } else host.append(box('expense-tree-head',el('h3','费用行结论')));
    if(member) {
      const amount=member.fee.comparison,who=el('strong','付给'+member.group.name+' · '+money(member.fee.amount));
      const where=box('batch-member-focus',who);
      if(amount) {
        const below=amount.difference.startsWith('-');
        const delta=amount.difference==='0.00'?'':' · '+(below?'低于':'超出')+'票面 '+money(amount.difference.replace(/^-/u,''));
        where.append(el('small','票面该项 '+money(amount.invoice_amount)+delta,'expense-invoice-number'));
      }
      const roster=member.fee.checks.map(id=>ctx.findings.get(id)).find(f=>f?.rule==='F17' && f.status==='issue');
      const row=roster && ctx.bundle.roster_sources?.[roster.id]?.find(s=>s.section==='roster_row');
      if(row) {
        const jump=action('清单列示 '+money(roster.roster.amount),()=>PaymentPageCitations.openCheck(ctx.bundle,
          {kind:'allocation',expense:member.fee.key},roster,row),'text-button');
        jump.title=row.name+' · '+(PaymentDeliveryScope.cellLocation(row) || '第 '+row.page+' 页第 '+row.line+' 行');where.append(jump);
      }
      host.append(where);return host;
    }
    if(line) {
      for(const a of line.allocations) {
        const btn=action('',()=>PaymentChat.followExpense(a.row,a.key),'batch-tree-row');
        btn.dataset.splitKey=a.key;
        const who=el('span',a.name);
        const first=priorityFindings((a.attention || []).map(id=>ctx.findings.get(id)).filter(Boolean))[0];
        if(first) who.append(el('small',first.title+' · '+statusName(first.status),'allocation-attention'));
        btn.append(who,el('strong',money(a.amount)),glyph('chevron-right'));host.append(btn);
      }
    } else for(const item of all.filter(item=>!row || item.allocations.some(a=>a.row===row))) {
      const btn=action('',()=>PaymentRows.selectLine(item.number,true),'batch-tree-row');btn.dataset.qualityLine=item.number;
      btn.append(el('span',item.description),status(item),glyph('chevron-right'));host.append(btn);
    }
    return host;
  }
  return {lines,selected,sheet,evidenceScope,summary,tree,status};
})();
