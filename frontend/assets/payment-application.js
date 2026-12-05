const PaymentApplication = {
  profile:'cn-payment-request/v1',
  money:/^(?:0|[1-9][0-9]{0,12})(?:\.[0-9]{1,2})?$/,
  cents(s) {
    if (!this.money.test(s)) return null;
    const [units,fraction='']=s.split('.');
    return BigInt(units)*100n+BigInt(fraction.padEnd(2,'0'));
  },
  display(cents) {
    const n=cents<0n?-cents:cents;
    return (cents<0n?'−':'')+(n/100n).toLocaleString('zh-CN')+'.'+String(n%100n).padStart(2,'0');
  },
  row(data={}) {
    const row=el('tr','','recipient-entry'), heading=el('th');heading.scope='row';row.append(heading);
    for (const field of ['name','amount','account','reference']) {
      const input=el('input');input.dataset.field=field;input.value=data[field] || '';
      input.required=field==='name' || field==='amount';input.maxLength=field==='amount'?16:120;
      if (field==='amount') {input.inputMode='decimal';input.pattern=this.money.source;}
      row.insertCell().append(input);
    }
    const remove=action('移除',()=>{
      const target=row.nextElementSibling || row.previousElementSibling;
      PaymentExpenses.remove(row);row.remove();this.balance();state.key=null;target?.querySelector('input')?.focus();
    },'recipient-remove');
    row.insertCell().append(remove);$('#payment-rows').append(row);PaymentExpenses.editor(row,data);this.balance();
    return row.querySelector('input');
  },
  balance() {
    if(PaymentBatchForm.mode()) {
      PaymentBatchForm.refresh();
      $('#payment-entry-type').textContent=PaymentBatchForm.kind(PaymentBatchForm.read().flatMap(f=>f.allocations));
      return;
    }
    if($('#attachment-use-editor').open) PaymentAttachmentForm.refresh();
    const rows=[...$('#payment-rows').children];
    $('#payment-entry-type').textContent=PaymentBatchForm.kind(rows.map(row=>({name:row.querySelector('[data-field=name]').value})));
    let sum=0n,complete=true;
    for (const [i,row] of rows.entries()) {
      if (row.cells[0].textContent!==String(i+1)) {
        row.cells[0].textContent=String(i+1);
        const headers=row.closest('table').tHead.rows[0].cells;
        for (const input of row.querySelectorAll('input')) {
          input.setAttribute('aria-label','第 '+(i+1)+' 行，'+headers[input.parentElement.cellIndex].textContent);
        }
      }
      const remove=row.querySelector('button');remove.hidden=rows.length===1;
      remove.setAttribute('aria-label','移除第 '+(i+1)+' 行收款人');
      const cents=this.cents(row.querySelector('[data-field=amount]').value);
      if (cents===null || cents===0n) complete=false;else sum+=cents;
    }
    const total=this.cents($('#payment-total').value),delta=total===null?null:total-sum;
    const out=$('#payment-balance');out.dataset.mismatch=String(complete && delta!==null && delta!==0n);
    out.textContent='已分配 ¥'+this.display(sum)+(complete && delta!==null && delta!==0n?' · 差额 ¥'+this.display(delta):'');
    PaymentExpenses.refresh(rows);
    if(state.intakeParent) ReturnAllocationForm.refresh();
    $('#add-payee').disabled=rows.length>=100;
  },
  reset(request) {
    $('#payment-payer').value=request?.payer || '';
    $('#payment-total').value=request?.total || '';
    $('#application-details').open=Object.keys(request?.application || {}).some(k=>k!=='planned_on');
    for (const input of $('#payment-entry').querySelectorAll('[data-application]')) input.value=request?.application?.[input.dataset.application] || '';
    this.period();
    $('#expense-editors').replaceChildren();
    $('#payment-expense-entry').open=!!request?.recipients?.some(r=>r.expenses?.length);
    $('#payment-rows').replaceChildren();
    for (const row of (request?.expense_lines?null:request?.recipients) || [{}]) this.row(row);
    PaymentBatchForm.reset(request);
  },
  read() {
    const details=Object.fromEntries([...$('#payment-entry').querySelectorAll('[data-application]')]
      .map(input=>[input.dataset.application,input.value.trim()]).filter(([,value])=>value));
    return {payer:$('#payment-payer').value.trim(),total:$('#payment-total').value,currency:'CNY',scope:$('#upload-profile').value,
      ...(Object.keys(details).length?{application:details}:{}),
      ...(PaymentBatchForm.mode()?{expense_lines:PaymentBatchForm.read()}:{recipients:[...$('#payment-rows').children].map(row=>({...Object.fromEntries(
        [...row.querySelectorAll('input')].map(field=>[field.dataset.field,field.value.trim()])),...PaymentExpenses.read(row)}))})};
  },
  bind() {
    PaymentBatchForm.bind();
    $('#application-details').addEventListener('input',()=>this.period());
    $('#payment-total').pattern=this.money.source;
    $('#add-payee').addEventListener('click',()=>{this.row().focus();state.key=null;});
    $('#payment-entry').addEventListener('input',()=>{this.balance();state.key=null;});
    for (const id of ['upload-submitter','upload-department']) $('#'+id).addEventListener('input',()=>{state.key=null;});
    this.reset();
  },
  period(start=$('[data-application=period_start]'),end=$('[data-application=period_end]')) {
    end.min=start.value;
    end.setCustomValidity(start.value && end.value && end.value<start.value?'费用期间止日早于起日。':'');
  },
  details(data) {
    const fields=el('dl','','application-facts');
    const labels={purpose:'付款事由',category:'费用类别',cost_center:'成本中心',planned_on:'计划付款日',method:'计划结算方式',
      period_start:'费用期间起日',period_end:'费用期间止日',accrual_ref:'关联预提单号'};
    for (const [key,label] of Object.entries(labels)) {
      if (!data?.[key]) continue;
      const value=el('dd',data[key]);
      if (key==='planned_on') {value.dataset.submittedPlanDate='';value.tabIndex=-1;}
      if (key.startsWith('period_')) {value.dataset.applicationPeriod=key;value.tabIndex=-1;}
      fields.append(box('',el('dt',label),value));
    }
    return fields;
  },
  table(label,headers) {
    const table=el('table','','payment-grid'), head=table.createTHead().insertRow();
    table.setAttribute('aria-label',label);
    for (const title of headers) {const th=el('th',title);th.scope='col';head.append(th);}
    const frame=box('payment-table-scroll',table);frame.tabIndex=0;
    frame.setAttribute('role','region');frame.setAttribute('aria-label',label+'，可滚动');
    return {frame,body:table.createTBody()};
  },
  summary(request) {
    if(request.expense_lines) {
      const summary=box('review-payment-summary',el('p',PaymentBatchForm.kind(request.recipients)+' · '+request.payer+' · ¥'+this.display(this.cents(request.total)),'review-payment'),
        PaymentBatchDesk.summary(request));
      if(request.application) summary.append(fold('提单人填报的申请信息',this.details(request.application)));
      return summary;
    }
    const {frame,body}=this.table('待签收的分款',['行','收款人','本行金额','收款账号','合同编号']);
    frame.classList.add('review-payees');
    request.recipients.forEach((row,i)=>{
      const tr=body.insertRow(), number=el('th',String(i+1));number.scope='row';tr.append(number);
      for (const value of [row.name,'¥'+this.display(this.cents(row.amount)),row.account || '未填报',row.reference || '未填报']) {
        tr.insertCell().textContent=value;
      }
    });
    const summary=box('review-payment-summary',el('p',request.payer+' · 本次付款 ¥'+this.display(this.cents(request.total)),'review-payment'),frame);
    if (request.recipients.some(r=>r.expenses?.length)) summary.append(PaymentExpenses.sheet(request,null,'',false));
    if (request.application) summary.append(fold('提单人填报的申请信息',this.details(request.application)));
    const difference=this.difference(request);
    if (difference!==0n) summary.append(el('p','分款差额 ¥'+this.display(difference)+'，须退回更正后才能通过。','note'));
    return summary;
  },
  difference(request) {
    return this.cents(request.total)-request.recipients.reduce((sum,row)=>sum+this.cents(row.amount),0n);
  }
};
