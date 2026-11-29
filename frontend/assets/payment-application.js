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
    const row=el('fieldset','','recipient-entry');
    const heading=el('legend');
    const name=el('input'), amount=el('input'), account=el('input'), reference=el('input');
    const label=(title,input,field,required=false)=>{
      const node=el('label',title);input.dataset.field=field;input.required=required;
      input.maxLength=field==='amount'?16:120;input.value=data[field] || '';node.append(input);return node;
    };
    amount.inputMode='decimal'; amount.pattern=this.money.source;
    row.append(heading,box('request-pair',label('收款人全称',name,'name',true),label('本次金额（元）',amount,'amount',true)),
      box('request-pair',label('收款账号（选填）',account,'account'),label('合同编号（选填）',reference,'reference')));
    const remove=action('移除',()=>{
      const target=row.nextElementSibling || row.previousElementSibling;
      row.remove();this.balance();state.key=null;target?.querySelector('input')?.focus();
    },'recipient-remove');
    row.append(remove);$('#payment-rows').append(row);this.balance();
    return name;
  },
  balance() {
    const rows=[...$('#payment-rows').children];
    let sum=0n,complete=true;
    for (const [i,row] of rows.entries()) {
      row.querySelector('legend').textContent='收款人 '+(i+1);
      const remove=row.querySelector('button');remove.hidden=rows.length===1;
      remove.setAttribute('aria-label','移除第 '+(i+1)+' 行收款人');
      const cents=this.cents(row.querySelector('[data-field=amount]').value);
      if (cents===null || cents===0n) complete=false;else sum+=cents;
    }
    const total=this.cents($('#payment-total').value),delta=total===null?null:total-sum;
    const out=$('#payment-balance');out.dataset.mismatch=String(complete && delta!==null && delta!==0n);
    out.textContent='已分配 ¥'+this.display(sum)+(complete && delta!==null && delta!==0n?' · 差额 ¥'+this.display(delta):'');
    $('#add-payee').disabled=rows.length>=100;
  },
  reset(request) {
    $('#payment-payer').value=request?.payer || '';
    $('#payment-total').value=request?.total || '';
    $('#payment-rows').replaceChildren();
    for (const row of request?.recipients || [{}]) this.row(row);
  },
  read() {
    return {payer:$('#payment-payer').value.trim(),total:$('#payment-total').value,currency:'CNY',scope:$('#upload-profile').value,
      recipients:[...$('#payment-rows').children].map(row=>Object.fromEntries(
        [...row.querySelectorAll('input')].map(field=>[field.dataset.field,field.value.trim()])))};
  },
  bind() {
    $('#payment-total').pattern=this.money.source;
    $('#add-payee').addEventListener('click',()=>{this.row().focus();state.key=null;});
    $('#payment-entry').addEventListener('input',()=>{this.balance();state.key=null;});
    for (const id of ['upload-submitter','upload-department']) $('#'+id).addEventListener('input',()=>{state.key=null;});
    this.reset();
  },
  summary(request) {
    const list=el('ol','','review-payees');
    for (const row of request.recipients) {
      list.append(el('li',row.name+' · ¥'+this.display(this.cents(row.amount))+(row.account?' · '+row.account:'')));
    }
    const summary=box('review-payment-summary',el('p',request.payer+' · 本次付款 ¥'+this.display(this.cents(request.total)),'review-payment'),list);
    const difference=this.difference(request);
    if (difference!==0n) summary.append(el('p','分款差额 ¥'+this.display(difference)+'，须退回更正后才能通过。','note'));
    return summary;
  },
  difference(request) {
    return this.cents(request.total)-request.recipients.reduce((sum,row)=>sum+this.cents(row.amount),0n);
  },
  render(detail,bundle) {
    const panel=$('#payment-sheet'), request=bundle?.report.graph.payment_request || detail.payment_request;
    if (!request) {panel.hidden=true;panel.replaceChildren();delete panel.dataset.sheet;return;}
    const key=JSON.stringify([detail.id,request,bundle?.rev]);
    if (panel.dataset.sheet===key) return;
    panel.dataset.sheet=key; panel.hidden=false;
    const heading=box('payment-sheet-head',box('',el('small','付款主体'),el('h2',request.payer)),
      box('payment-total',el('small','本次申请 · 人民币'),el('strong','¥'+this.display(this.cents(request.total)))));
    const list=el('ol','','payment-payees');
    for (const [i,row] of request.recipients.entries()) {
      const item=el('li');
      item.id='payment-recipient-'+(i+1); item.tabIndex=-1; item.dataset.caseField='收款人 '+(i+1)+' · '+row.name;
      const text=box('payee-name',el('strong',row.name));
      if (row.reference) text.append(el('small','合同 '+row.reference));
      if (row.account) text.append(fold('收款账号 · 尾号 '+row.account.slice(-4),el('span',row.account,'mono')));
      else text.append(el('small','收款账号未填报'));
      const side=box('payee-amount',el('strong','¥'+this.display(this.cents(row.amount))));
      for (const finding of bundle?.report.findings.filter(f=>['F02','F03'].includes(f.rule) && f.evidence.includes('payment/recipient/'+(i+1))) || []) {
        const kind=finding.rule==='F02'?'收款依据':'本期应付';
        const stateLabel={ok:'相符',missing:'待补证',issue:'有问题',risk:'有风险'}[finding.status] || statusName(finding.status);
        const jump=Team.paperLink(kind+' · '+stateLabel,detail.id,'source-jump',new URLSearchParams({rev:String(bundle.rev),finding:finding.id}));
        jump.setAttribute('aria-label',row.name+'，'+jump.textContent);side.append(jump);
      }
      item.append(text,side);list.append(item);
    }
    panel.replaceChildren(heading,el('h3','收款明细 · '+request.recipients.length+' 行'),list);
  }
};
