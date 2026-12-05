// New applications identify an expense first, then the transfers that pay it.
const PaymentBatchForm=(()=>{
  const host=()=>$('#batch-expenses');
  const fields={name:'收款人全称',amount:'分配金额',account:'收款账号',reference:'合同编号',invoice_id:'发票号码'};
  const number=s=>PaymentApplication.cents(s) ?? 0n;
  const lineInputs=line=>line.querySelector('.batch-line-head');
  const splits=line=>[...line.querySelectorAll('[data-allocation]')];
  function kind(parties) {
    const names=new Set(parties.map(row=>row.name?.trim()).filter(Boolean));
    return names.size>1?'批量付款':'通用付款';
  }
  function input(key,label,value,required=false) {
    const cell=el('label'),node=el('input');cell.append(el('span',label),node);
    node.dataset.batchField=key;node.value=value || '';node.required=required;node.maxLength=key==='amount'?16:120;
    if(key==='amount') {node.inputMode='decimal';node.pattern=PaymentApplication.money.source;}
    return cell;
  }
  function addMember(line,data={},focus=false) {
    const row=el('div','','batch-member');row.dataset.allocation='';
    for(const [key,label] of Object.entries(fields)) row.append(input(key,label,data[key],['name','amount'].includes(key)));
    const remove=action('移除',()=>{
      const other=row.previousElementSibling || row.nextElementSibling;
      row.remove();refresh();other?.querySelector('input').focus();state.key=null;
    },'text-button');
    remove.dataset.removeAllocation='';row.append(remove);line.querySelector('.batch-members').append(row);
    if(focus) {refresh();row.querySelector('input').focus();state.key=null;}
  }
  function addLine(data={},focus=false) {
    const line=el('section','','batch-form-line');line.dataset.batchLine='';
    const title=el('strong'),head=box('batch-line-head',title,input('description','费用项目',data.description,true),input('amount','费用金额（元）',data.amount,true));
    const extra=PaymentExpenses.periodEditor(data);
    const remove=action('移除费用',()=>{
      const other=line.previousElementSibling || line.nextElementSibling;
      line.remove();refresh();other?.querySelector('input').focus();state.key=null;
    },'text-button');remove.dataset.removeExpense='';head.append(extra.toggle,remove);
    const members=box('batch-members'),balance=el('output');
    const add=action('＋ 添加收款人',()=>addMember(line,{},true),'outline');add.dataset.addAllocation='';
    line.append(head,extra.fields,members,box('batch-actions',add,balance));host().append(line);
    for(const part of data.allocations || [{}]) addMember(line,part);
    if(data.allocations?.length===1 && number(data.allocations[0].amount)!==number(data.amount)) {
      members.querySelector('[data-batch-field=amount]').dataset.edited='true';
    }
    if(focus && !data.allocations) {
      const previous=read().slice(0,-1).flatMap(item=>item.allocations);
      const destinations=new Set(previous.map(p=>JSON.stringify([p.name,p.account,p.reference])));
      if(previous[0]?.name && destinations.size===1) {
        for(const key of ['name','account','reference']) splits(line)[0].querySelector('[data-batch-field='+key+']').value=previous[0][key] || '';
      }
    }
    if(focus) {refresh();head.querySelector('input').focus();state.key=null;}
  }
  function values(group) {
    return Object.fromEntries([...group.querySelectorAll('input')].map(f=>[f.dataset.batchField || f.dataset.expenseField,f.value.trim()]).filter(([,v])=>v));
  }
  function read() {
    return [...host().children].map(line=>({...values(lineInputs(line)),...values(line.querySelector('.expense-period-fields')),allocations:splits(line).map(values)}));
  }
  function refresh() {
    if($('#attachment-use-editor').open) PaymentAttachmentForm.refresh();
    if(state.intakeParent) ReturnAllocationForm.refresh();
    const lines=[...host().children];
    const count=lines.reduce((n,line)=>n+splits(line).length,0);
    let declared=0n,paid=0n;
    for(const [index,line] of lines.entries()) {
      const head=lineInputs(line),parts=splits(line),amount=number(head.querySelector('[data-batch-field=amount]').value);
      head.querySelector('strong').textContent='费用 '+(index+1);
      head.querySelector('[data-remove-expense]').disabled=lines.length===1;
      const sum=parts.reduce((s,p)=>s+number(p.querySelector('[data-batch-field=amount]').value),0n);
      declared+=amount;paid+=sum;
      for(const [i,part] of parts.entries()) {
        const button=part.querySelector('[data-remove-allocation]');button.disabled=parts.length===1;
        button.setAttribute('aria-label','移除费用 '+(index+1)+' 的第 '+(i+1)+' 笔分配');
      }
      line.querySelector('[data-add-allocation]').disabled=count>=100;
      const balance=line.querySelector('output');
      balance.textContent='已分配 ¥'+PaymentApplication.display(sum)+(amount && amount!==sum?' · 差额 ¥'+PaymentApplication.display(amount-sum):'');
      balance.dataset.mismatch=String(!!amount && amount!==sum);
    }
    $('#add-batch-expense').disabled=count>=100;
    const total=number($('#payment-total').value),out=$('#batch-balance');
    out.textContent=lines.length+' 条费用 · 合计 ¥'+PaymentApplication.display(declared)+(total && total!==declared?' · 与申请相差 ¥'+PaymentApplication.display(total-declared):'');
    out.dataset.mismatch=String(!!total && (total!==declared || paid!==declared));
  }
  function mode() {return $('#payment-entry-mode').value==='expenses';}
  function switchMode() {
    for(const [id,show] of [['batch-entry',mode()],['recipient-entry',!mode()]]) {
      const area=$('#'+id);area.hidden=!show;area.disabled=!show;
    }
    PaymentApplication.balance();
  }
  function reset(request) {
    host().replaceChildren();
    for(const row of request?.expense_lines || [{}]) addLine(row);
    $('#payment-entry-mode').value=request && !request.expense_lines?'recipients':'expenses';switchMode();
  }
  function bind() {
    $('#payment-entry-mode').onchange=()=>{switchMode();state.key=null;};
    $('#add-batch-expense').onclick=()=>addLine({},true);
    host().addEventListener('input',event=>{
      const input=event.target;
      if(input.dataset.batchField!=='amount') return;
      const line=input.closest('[data-batch-line]'),members=splits(line);
      if(input.closest('[data-allocation]')) {input.dataset.edited='true';return;}
      if(members.length===1) {
        const allocation=members[0].querySelector('[data-batch-field=amount]');
        if(!allocation.dataset.edited) allocation.value=input.value;
      }
    });
  }
  return {mode,reset,bind,read,refresh,kind};
})();
