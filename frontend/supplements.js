const ReturnAllocationForm=(()=>{
  const fields=new Map();
  let options=[];
  function refresh(expanded=document.activeElement) {
    if(!fields.size) return;
    options=PaymentAttachmentForm.choices().filter(o=>o.target.allocation);
    const byKey=new Map(options.map(o=>[o.key,o]));
    const selected=new Set([...fields.values()].map(s=>s.value).filter(Boolean));
    for(const select of fields.values()) {
      const previous=select.value;
      const entries=[new Option('选择本次对应分配（选填）','')];
      const selectedOption=byKey.get(previous);
      const choices=select===expanded?options:selectedOption?[selectedOption]:[];
      for(const o of choices) {
        const amount=PaymentApplication.cents(o.amount);
        const label=o.text+' · 分配 '+o.target.allocation+(amount===null?'':' · ¥'+PaymentApplication.display(amount));
        const option=new Option(label,o.key);
        option.dataset.expense=o.target.expense;option.dataset.allocation=o.target.allocation;
        option.disabled=o.key!==previous && selected.has(o.key);
        entries.push(option);
      }
      if(previous && !selectedOption) {
        const missing=new Option('已移除的分配，请重新选择',previous);missing.disabled=true;entries.push(missing);
      }
      select.replaceChildren(...entries);select.value=previous;
    }
  }
  function mount(host) {
    for(const group of host.querySelectorAll('[data-return-member],[data-return-expense]')) {
      const key=group.dataset.returnMember || group.dataset.returnExpense;
      const select=el('select'),label=el('label','','return-link-picker');
      select.dataset.returnAllocation=key;
      const fee=group.closest('[data-return-line]')?.dataset.returnLine;
      select.setAttribute('aria-label',[fee?'原费用 '+fee:'退回费用',group.querySelector(':scope > p')?.textContent,'补件对应到本次分配'].filter(Boolean).join(' · '));
      label.append(el('span','补件对应到'),select);group.append(label);fields.set(key,select);
      select.onfocus=()=>refresh(select);
      select.onpointerdown=()=>{if(document.activeElement!==select) select.focus({preventScroll:true});};
      select.onchange=()=>{state.key=null;};
    }
    refresh();
  }
  function read(parent) {
    refresh();
    const items=[];
    for(const [previous,select] of fields) {
      if(!select.value) continue;
      const choice=options.find(o=>o.key===select.value);
      if(!choice) {select.focus();throw Error('已指定的本次分配被移除，请重新选择或清空对应。');}
      items.push({previous,...choice.target});
    }
    return items.length?{parent:parent.id,rev:parent.rev,basis:parent.basis,items}:null;
  }
  function reset() {fields.clear();options=[];}
  return {mount,refresh,read,reset};
})();

function resetIntake() {
  ReturnAllocationForm.reset();
  PaymentAttachmentForm.reset();
  state.intakeParent = null;
  state.key = null;
  $('#upload-form').reset();
  $('#retain-files').replaceChildren(el('legend','沿用前案原件'));
  $('#return-reason').textContent = '';
  $('#return-expense').replaceChildren();$('#return-expense').hidden=true;
  $('#upload-error').textContent = '';
  $('#upload-heading').textContent = '新建付款申请';
  $('#payment-entry').hidden=false;$('#payment-entry').disabled=false;
  PaymentApplication.reset();
  $('#upload-file-label').textContent = '待审资料';
  $('#supplement-fields').hidden = true;
  $('#upload-profile').disabled = false;
  $('#upload-files').required = true;
  $('.intake-requirements').open=false;
  drawIntakeFiles([]);
  profileChanged();
}

function prepareIntake(parent=null) {
  const form=$('#upload-form'), actor=Team.paymentActor();
  if (form.dataset.actor!==actor || (state.intakeParent?.id || null) !== (parent?.id || null) || parent && parent.rev!==state.intakeParent?.rev) {
    resetIntake();
    form.dataset.actor=actor;
    if (parent) {
      const decision = parent.decisions.find(d=>d.rev===parent.rev && d.decision==='return');
      if (!decision) return false;
      state.intakeParent = {id:parent.id,rev:decision.rev,documents:parent.documents,basis:decision.return_basis};
      $('#upload-heading').textContent = '提交补件';
      $('#upload-title').value = parent.title.slice(0,94)+' · 补件';
      $('#upload-profile').value = parent.payment_request?.scope || parent.profile;
      $('#upload-department').value=parent.submitter_department || '';
      if(!Team.current) $('#upload-submitter').value=parent.submitter_name || '';
      $('#payment-entry').hidden=!parent.payment_request;$('#payment-entry').disabled=!parent.payment_request;
      if (parent.payment_request) PaymentApplication.reset(parent.payment_request);
      $('#upload-profile').disabled = true;
      $('#upload-file-label').textContent = '新增或替换的资料';
      $('#upload-files').required = false;
      $('#return-reason').textContent = 'R'+decision.rev+' 退回意见 · '+decision.note;
      $('#supplement-fields').hidden = false;
      if(decision.return_target || decision.return_items?.length) {
        const holder=$('#return-expense');holder.hidden=false;
        holder.replaceChildren(decision.return_items?returnedItems(parent.id,decision.rev,decision.return_items):
          returnedExpense(parent.id,decision.rev,decision.return_target,true));
        if(parent.payment_request && decision.return_basis) ReturnAllocationForm.mount(holder);
      }
      for (const doc of parent.documents) {
        const check = el('input');
        check.type='checkbox'; check.checked=true; check.value=doc.id; check.dataset.bytes=String(doc.size);
        const label = el('label','','check-label');
        label.append(check,el('span',doc.name+(doc.mail_source?' · '+PaymentMail.locationLabel(doc.mail_source):'')));
        $('#retain-files').append(label);
      }
      PaymentAttachmentForm.restore(parent.payment_request);
      profileChanged(); renderIntakeLimits();
    }
  }
  $('#intake-workspace').textContent=Team.current?.name || '本机工作区';
  const submitter=$('#upload-submitter'), identity=Team.current?Team.session.user.name:Team.localPaymentEmployee()?Team.localNames.employee:'';
  submitter.readOnly=Boolean(identity);
  if(identity) submitter.value=identity;
  const payment=!$('#payment-entry').disabled;
  $('#upload-submitter').required=payment;$('#upload-department').required=payment;
  return true;
}

function openIntake(parent=null) {
  if (prepareIntake(parent)) $('#upload-dialog').showModal();
}

function renderSupplementFamily(detail, revision) {
  const panel = $('#supplement-family');
  const parent = detail.supplement_of;
  const children = detail.supplements || [];
  const returned = detail.decisions.some(d=>d.rev===detail.rev && d.decision==='return') && (!revision || revision===detail.rev);
  const employee=detail.can_review===false && !!detail.payment_request;
  const returnKeys=['return_rev','return_basis','return_signoff','return_expense'];
  const params=Team.route().params,locate=employee && returnKeys.some(key=>params.has(key));
  panel.replaceChildren();
  panel.hidden = !(parent || children.length || returned || locate);
  if (panel.hidden) return;
  const header=box('panel-head',el('h2','补件往来'));
  if (returned && (!employee || !children.some(child=>child.parent_rev===detail.rev)))
    header.append(action('提交补件',()=>openIntake(detail),'button'));
  panel.append(header);
  const decision=returned && detail.decisions.find(d=>d.rev===detail.rev && d.decision==='return');
  if(employee && decision && !decision.return_target && !decision.return_items?.length)
    panel.append(el('p',decision.note,'return-whole-note'));
  if(decision?.return_target) panel.append(returnedExpense(detail.id,decision.rev,decision.return_target));
  if(decision?.return_items) panel.append(returnedItems(detail.id,decision.rev,decision.return_items));
  if (parent) {
    const original=new URLSearchParams(employee?{return_rev:parent.rev,return_basis:parent.parent_hash,return_signoff:parent.signoff_hash}:{rev:parent.rev});
    panel.append(Team.paperLink('退回底稿 · '+parent.title+' · R'+parent.rev,parent.id,'source-jump',original));
  }
  if(parent?.point_replies?.length && detail.submitted_questions?.length) panel.append(PaymentReturnPoints.submitted(detail));
  if(detail.submitted_allocations?.length) {
    const receipt=el('details','','return-target');receipt.dataset.submittedAllocations='';
    receipt.append(el('summary','已提交的分配对应 · '+detail.submitted_allocations.length+' 笔'));
    for(const d of detail.submitted_allocations) receipt.append(allocationDeclaration(d));
    panel.append(receipt);
  }
  if(detail.submitted_mail_question) {
    const target=detail.submitted_mail_question,reply=parent.point_replies?.find(r=>r.entry===target.mail_entry);
    panel.append(PaymentMailLines.withReply(parent.id,parent.rev,target,reply,detail.documents,detail.id,null));
  }
  for (const child of children) {
    const badge=caseStatus(child);
    if(employee) badge.textContent=employeePaymentStatus(child) || statusName(child.status);
    const a=Team.paperLink(child.title,child.id,'source-jump');a.dataset.supplementChild=child.id;
    panel.append(box('panel-head',a,badge));
  }
  if(locate) {
    const expense=params.get('return_expense');
    const valid=decision && decision.return_basis && String(decision.rev)===params.get('return_rev') && decision.return_basis===params.get('return_basis')
      && decision.return_signoff===params.get('return_signoff')
      && [...params.keys()].every(k=>returnKeys.includes(k) && params.getAll(k).length===1);
    const target=valid && (expense===null?header:[...panel.querySelectorAll('[data-return-member],[data-return-expense]')]
      .find(node=>(node.dataset.returnMember || node.dataset.returnExpense)===expense));
    const located=target || el('p','该链接与本单签收的退回要求不符。请从付款补件列表重新打开。','return-location-error');
    if(target) target.dataset.locatedReturn=expense || 'whole';
    else {located.setAttribute('role','status');panel.prepend(located);}
    if(state.openedCitation!==location.hash) {
      state.openedCitation=location.hash;
      located.tabIndex=-1;
      requestAnimationFrame(()=>{if(located.isConnected) {located.focus({preventScroll:true});located.scrollIntoView({block:'center'});}});
    }
  }
}

function returnedExpense(caseId,rev,target,editable=false) {
  if(target.kind==='mail_lines') return PaymentMailLines.returned(caseId,rev,target,editable);
  const panel=el('section','','return-target');panel.dataset.returnExpense=target.expense;
  const label=target.sources?.some(s=>s.identity_question)?'需核实验收归属':
    ({F08:'需补费用与票据的对应依据',F09:'需核实收款分配金额',F13:'需补合同交付依据',F14:'需补验收材料',F17:'需核实具名清单金额'})[target.rule];
  panel.append(box('return-target-head',el('strong',target.description),el('span',label,'small')),
    el('p',[target.payee,target.reference,'¥'+PaymentApplication.display(PaymentApplication.cents(target.amount))].filter(Boolean).join(' · '),'small'));
  for(const observation of PaymentReturnPoints.points(target)) {
    const m=observation.visual,url=Team.cases()+'/'+caseId+'/documents/'+m.doc+'/pages/'+m.page+'?'+new URLSearchParams({return_rev:rev,return_mark:observation.seq});
    const mark=el('span'),[x,y,r,b]=m.region,figure=el('figure','','return-source-image'),image=el('img');
    image.alt=m.name+'第 '+m.page+' 页，财务标记的'+PaymentReceiptMarks.names[m.purpose];image.loading='lazy';image.src=url;
    Object.assign(mark.style,{left:x/100+'%',top:y/100+'%',width:(r-x)/100+'%',height:(b-y)/100+'%'});
    figure.append(image,mark);
    const details=el('details','','return-source');details.dataset.returnMark=String(observation.seq);
    const cropped=el('img','','receipt-mark-cut');cropped.loading='lazy';cropped.alt='财务引用的验收选区';cropped.src=url+'&crop=1';
    const whole=el('details');whole.append(el('summary','查看整页位置'),figure);
    details.append(el('summary',m.name+' · 第 '+m.page+' 页 · '+PaymentReceiptMarks.names[m.purpose]),PaymentReceiptMarks.cropPreview(cropped),whole,link('下载财务选区',url+'&download=1','source-jump'));
    const point=el('article','','employee-return-point');point.dataset.requestedPoint=String(observation.seq);
    point.append(box('return-target-head',el('strong',PaymentReceiptMarks.names[m.purpose]),el('small',observation.reviewer+' · 核图备注')),el('blockquote',observation.note),details);
    if(editable) point.append(PaymentReturnPoints.replyEditor(observation));
    panel.append(point);
  }
  for(const s of target.sources) panel.append(returnedSource(caseId,rev,s));
  return panel;
}

function returnSourceLabel(s) {
  if(s.identity_question) {
    const {field,printed,declared}=s.identity_question;
    return (field==='contract_id'?'合同号':'供应方')+'待核 · 表内 '+printed+' · 申报 '+declared;
  }
  return {expense_line:'票面项目',expense_header:'金额表头'}[s.kind] ||
    {invoice_number:'本次发票号码',roster_row:'清单具名行',roster_header:'清单金额表头',subject:'本项验收明细',identity_row:'验收归属待核原行',table_header:'对应表头',table_issue:'待核表头',table_opinion:'整体验收意见'}[s.section];
}
function returnedSource(caseId,rev,s,finding,expense) {
  const label=returnSourceLabel(s);
  const position=PaymentDeliveryScope.cellLocation(s) || '第 '+s.page+' 页'+(s.line?'第 '+s.line+' 行':'');
  const title=[label,s.name,position].filter(Boolean).join(' · ');
  const details=el('details','','return-source'),summary=el('summary',title);
  details.append(summary);
  if(s.mail_source) details.append(PaymentMail.button(caseId,rev,s.mail_source));
  if(s.quote) details.append(el('blockquote',s.quote));
  details.addEventListener('toggle',()=>{
    if(!details.open || details.querySelector('figure')) return;
    const figure=el('figure','','return-source-image'),img=el('img');img.alt=s.name+'，'+position+'。';
    const params=new URLSearchParams({return_rev:rev});
    if(expense) {
      params.set('return_expense',expense);params.set('return_ref',s.ref);
    } else params.set('return_line',s.line);
    if(finding) params.set('return_item',finding);
    img.src=Team.cases()+'/'+caseId+'/documents/'+s.doc+'/pages/'+s.page+'?'+params;
    img.onerror=()=>figure.replaceChildren(el('p','无法核对这版原页，请刷新后重试。'));
    figure.append(img);
    for(const [x,y,right,bottom] of s.rects) {
      const mark=el('span');mark.setAttribute('aria-hidden','true');
      Object.assign(mark.style,{left:x*100+'%',top:y*100+'%',width:(right-x)*100+'%',height:(bottom-y)*100+'%'});
      figure.append(mark);
    }
    details.append(figure);
  });
  return details;
}

async function loadReturnItems(id,rev,basis,peer=false) {
  const path=peer?'peer-return-items':'return-items';
  const data=await api(Team.cases()+'/'+id+'/reports/'+rev+'/'+path+'?basis='+basis);
  if(data.rev!==rev || data.basis!==basis) throw Error('补件事项与所选底稿版本不符。');
  return data.items;
}

function returnItemKey(item) {
  return item.rule==='I02'?item.finding+'@'+item.expense:item.finding;
}
function returnItemSelector(item) {
  return item.rule==='I02'?{finding:item.finding,expense:item.expense}:item.finding;
}

function prepareReturnItems(review,bundle,initial=null) {
  const host=$('#review-return-items');host.replaceChildren();host.inert=false;
  if(review.facts || !bundle.expense_review?.expense_lines?.length) return;
  const selected=new Set(),holds=new Set(bundle.expense_review.approval_holds);
  const details=el('details','','initial-return-picker'),head=el('summary'),count=el('span','选择事项');
  const body=el('div');head.append(el('strong','发给提单人的补件事项'),count);details.append(head,body);host.append(details);
  let loaded=false,loading=false,shown=false,suggestedNote='',issuedItems;
  const picker={selected,basis:bundle.sha256,ready:!holds.size && !initial,
    findings:()=>(issuedItems || []).filter(i=>selected.has(returnItemKey(i))).map(returnItemSelector),show() {
    if(!shown && (holds.size || initial)) {details.open=true;load();}
    shown=true;
  }};
  review.returnPicker=picker;
  function updateCount() {
    count.textContent=selected.size?'已选 '+selected.size+' 项':'只发整单意见';
    if(picker.ready && state.review===review && review.waitingForReturnItems) {
      $('#review-error').textContent='';delete review.waitingForReturnItems;
    }
    const note=$('#review-note');
    if(initial && state.review===review && note.value===suggestedNote) {
      suggestedNote=selected.size?'请按下列 '+selected.size+' 项要求补件后重新提交付款单。':'';
      note.value=suggestedNote;
    }
  }
  const choose={included:id=>selected.has(id),toggle(id,on) {
    if(on) selected.add(id);else selected.delete(id);
    if(initial) renderSelection(id);
    updateCount();
  }};
  function renderSelection(changed) {
    const expanded=body.querySelector('details[open]') || changed && !selected.has(changed);
    const chosen=issuedItems.filter(i=>selected.has(returnItemKey(i))),others=issuedItems.filter(i=>!selected.has(returnItemKey(i)));
    body.replaceChildren();
    if(chosen.length) body.append(returnedItems(review.id,review.rev,chosen,choose,''));
    if(others.length) {
      const more=el('details','','optional-return-items');
      more.open=Boolean(expanded);
      more.append(el('summary','添加其他补件事项 · '+others.length+' 项'),returnedItems(review.id,review.rev,others,choose,''));
      body.append(more);
    }
    if(changed) body.querySelector('input[value="'+CSS.escape(changed)+'"]')?.focus({preventScroll:true});
  }
  async function load() {
    if(!details.open || loaded || loading) return;
    loading=true;picker.ready=false;count.textContent='正在读取…';
    body.replaceChildren(el('p','正在读取本版费用和收款依据…','small'));
    try {
      const items=await loadReturnItems(review.id,review.rev,picker.basis);
      if(!details.isConnected) return;
      if(initial && !items.some(i=>i.finding===initial.finding && i.expense===initial.expense))
        throw Error('这版底稿的补件事项中无法定位提问所指的分配和检查。');
      issuedItems=items;
      for(const item of items) {
        const named=item.finding===initial?.finding && item.expense===initial?.expense;
        if(named || !initial?.finding.startsWith('I02-') && holds.has(item.finding)) selected.add(returnItemKey(item));
      }
      if(initial) {
        renderSelection();
      } else body.replaceChildren(items.length?returnedItems(review.id,review.rev,items,choose,'',selected.size?holds:null):
          el('p','本版没有可单独指定的费用事项，可在退回原因中说明需补的材料。','small'));
      loaded=picker.ready=true;updateCount();
    } catch(error) {
      count.textContent='读取失败';
      body.replaceChildren(el('p',error.message,'note'),action('重新读取',load,'text-button'),
        action('只发送整单意见',()=>{loaded=picker.ready=true;updateCount();body.replaceChildren();details.open=false;},'text-button'));
    } finally {loading=false;}
  }
  details.addEventListener('toggle',load);
}

function returnedItems(caseId,rev,items,choose=null,heading=choose?'随退回发给提单人的事项':'财务要求补交的材料',required=null) {
  const section=el('section','','employee-return-items'),fees=new Map(),groups=new Map(),others=new Map();
  if(heading) section.append(el('h3',heading));
  for(const item of items) {
    let group=groups.get(item.expense);
    if(!group) {
      let fee=fees.get(item.expense_line);
      if(!fee) {
        fee=el('section','','return-target');fee.dataset.returnLine=item.expense_line;
        fee.append(el('strong','费用 '+item.expense_line+' · '+item.description));fees.set(item.expense_line,fee);section.append(fee);
      }
      group=el('div','','return-allocation');group.dataset.returnMember=item.expense;
      const scope=[item.payee,'¥'+PaymentApplication.display(PaymentApplication.cents(item.amount)),
        item.account_tail?'尾号 '+item.account_tail:'',item.reference].filter(Boolean);
      group.append(el('p',scope.join(' · '),'small'));
      groups.set(item.expense,group);fee.append(group);
    }
    const row=el('div','','employee-return-check');row.dataset.returnFinding=item.finding;
    if(choose) {
      const key=returnItemKey(item);
      const include=el('input');include.type='checkbox';include.value=key;include.checked=choose.included(key);
      include.onchange=()=>choose.toggle(key,include.checked);
      const label=el('label','','check-label');label.append(include,el('span',item.requirement));row.append(label);
      for(const s of item.sources) {
        row.append(returnItemLink(s,caseId,rev,item.expense,item.finding,true));
      }
    } else {
      row.append(el('strong',item.requirement));
      for(const s of item.sources) row.append(returnedSource(caseId,rev,s,item.finding,item.rule==='I02'?item.expense:null));
    }
    let extra=others.get(item.expense);
    if(required && !required.has(item.finding)) {
      if(!extra) {
        extra=el('details','','optional-return-items');extra.append(el('summary'));
        group.append(extra);others.set(item.expense,extra);
      }
      extra.append(row);extra.firstChild.textContent='其他可选事项 · '+(extra.childElementCount-1)+' 项';
    } else group.insertBefore(row,extra || null);
  }
  return section;
}

function appendReturnSource(container,source,link,side,index) {
  const token=side+'.'+(index+1);
  if(source.quote) {
    const quote=el('blockquote',source.quote);quote.dataset.recheckSource=token;container.append(quote);
  }
  link.dataset.recheckSource=token;container.append(link);
}

function expenseFollowup(report,rev) {
  const previous=report.supplement,change=previous?.expense_followup;
  if(!change) return null;
  const old=change.target;
  const pane=el('section','','return-target');pane.dataset.expenseFollowup=change.state;
  pane.append(box('return-target-head',el('strong','退回费用 · '+old.description),el('small',old.payee)));
  if(change.declaration) pane.append(allocationDeclaration(change.declaration));
  function check(side,label,id,version,expense,finding,sources) {
    const row=expense.split('/')[2];
    const group=el('div','','return-version');
    group.append(el('strong',label,'small'));
    if(!sources.length) {
      const a=Team.paperLink('查看检查',id,'source-jump',new URLSearchParams({rev:version,payrow:row,finding}));
      a.setAttribute('aria-label',label+'，查看检查');a.dataset.followupFinding=finding;group.append(a);return group;
    }
    const extra=sources.length>1?el('details','','return-prior-note'):null;
    if(extra) extra.append(el('summary','其他原文 · '+(sources.length-1)+' 处'));
    const prefix=({F08:'expense-item',F09:'expense-item',F13:'delivery-scope',F14:'fee-acceptance',F17:'payment-roster'})[old.rule];
    for(const [i,s] of sources.entries()) {
      const ref=s.ref || prefix+'/'+s.doc+'/p'+s.page+'/l'+s.line;
      const a=returnItemLink({...s,ref},id,version,expense,finding);
      a.classList.add('source-jump');
      a.setAttribute('aria-label',label+'，'+a.textContent);a.dataset.followupFinding=finding;
      appendReturnSource(i?extra:group,s,a,side,i);
    }
    if(extra) group.append(extra);
    return group;
  }
  pane.append(check('previous','退回时 · R'+previous.rev,previous.parent,previous.rev,old.expense,old.finding,old.sources));
  const byPoint=!!(old.observations || previous.point_replies?.length);
  if(old.observation && !byPoint) pane.append(PaymentReceiptMarks.comparison(old.observation,previous.parent,previous.rev,old.basis));
  if(change.state==='matched') {
    pane.append(check('current','本次 · '+statusName(change.status),report.case_id,rev,change.current.expense,change.finding,change.sources),el('p',change.detail,'small'));
    if(old.observation && !byPoint && state.bundle?.report===report) {
      const marks=state.bundle.receipt_followup_marks || [];
      for(const entry of marks) pane.append(PaymentReceiptMarks.comparison(entry,report.case_id,state.bundle.review_log.rev,state.bundle.review_log.sha256));
    }
  } else {
    const notes={ambiguous:'同一项目对应多条费用，请人工对应。',unmatched:'请核对两版的付款方、收款人、合同号、费用项目、票号和服务期间，手动确认对应关系。',unchecked:'已找到同一费用，本次没有出具相应检查。'};
    pane.append(el('p',notes[change.state]));
  }
  if(byPoint) pane.append(PaymentReturnPoints.comparison(report,rev,change));
  return pane;
}

function returnItemLink(s,caseId,rev,expense,finding,separate=false) {
  const a=PaymentReviewLog.sourceLink({...s,expense,payrow:expense.split('/')[2]},caseId,rev,finding,separate);
  const label=returnSourceLabel(s);
  if(label) {
    a.prepend(label+' · ');
    if(separate) a.setAttribute('aria-label',a.textContent+' · 在新标签页核对');
  }
  return a;
}

function sameReturnRows(old,current) {
  const fields=['source_sha256','page_sha256','text_sha256','name','kind','page','line','quote'];
  return old.length>0 && old.length===current.length && old.every((s,i)=>fields.every(k=>s[k] && s[k]===current[i][k]));
}

function allocationDeclaration(d) {
  const panel=el('div','','return-declaration');panel.dataset.declaredAllocation=d.expense_line+'/'+d.allocation;
  panel.append(el('b','提单人指定对应'),
    el('span','原费用 '+d.previous_line+' / 分配 '+d.previous_allocation+' → 本次费用 '+d.expense_line+' / 分配 '+d.allocation),
    el('small',d.description+' · '+d.payee+' · ¥'+PaymentApplication.display(PaymentApplication.cents(d.amount))));
  const fields={payer:'付款主体',description:'费用项目',payee:'收款人',amount:'分配金额',account:'收款账号',reference:'合同编号',
    invoice_id:'发票号码',service_start:'服务起日',service_end:'服务止日',category:'费用类别'};
  for(const c of d.changes) {
    const format=v=>!v?'未填':c.field==='account'?'尾号 '+v:c.field==='amount'?'¥'+PaymentApplication.display(PaymentApplication.cents(v)):v;
    const values=c.field==='account' && c.before===c.after?'两版尾号均为 '+c.after:format(c.before)+' → '+format(c.after);
    panel.append(el('small',fields[c.field]+'变更 · '+values));
  }
  return panel;
}

function returnItemsFollowup(report,rev,items) {
  const prior=report.supplement,follow=prior?.return_items_followup || prior?.peer_return_followup;
  if(!follow) return null;
  items ??= follow.items;
  if(!items.length) return null;
  const fold=el('details','','return-target peer-return-comparison');
  fold.append(el('summary',(prior.return_items_followup?'前次退回':'前次复核退回')+' · '+items.length+' 项'));
  const previous=Team.paperLink('查看 R'+prior.rev+' 退回签收',prior.parent,'source-jump',
    new URLSearchParams({rev:prior.rev,quality_report:prior.report_hash,report_signoff:prior.signoff_hash,report_section:'report-outcome'}));
  fold.append(previous);
  const fees=new Map(),groups=new Map(),checks=new Map(report.findings.map(f=>[f.id,f]));
  for(const change of items) {
    const item=change.returned;
    let group=groups.get(item.expense);
    if(!group) {
      let fee=fees.get(item.expense_line);
      if(!fee) {
        fee=el('section');fee.dataset.returnLine=item.expense_line;
        fee.append(el('strong','原费用 '+item.expense_line+' · '+item.description));fees.set(item.expense_line,fee);fold.append(fee);
      }
      group=el('section','','peer-followup-fee');
      group.dataset.returnMember=item.expense;
      group.append(el('small',item.payee+' · ¥'+PaymentApplication.display(PaymentApplication.cents(item.amount))));
      if(change.declaration) group.append(allocationDeclaration(change.declaration));
      fee.append(group);groups.set(item.expense,group);
    }
    const card=el('details','','employee-return-check');card.dataset.returnComparison=item.finding;
    const head=el('summary'),title=checks.get(change.finding)?.title || item.requirement;
    const outcome=change.state==='matched'?tag(change.status):el('small',change.state==='unchecked'?'本次未出具检查':'待人工对应');
    if(change.declaration && change.state==='matched') outcome.prepend('本次');
    head.append(el('span',item.rule+' · '+title),outcome);card.append(head);
    head.setAttribute('aria-label',[item.description,item.payee,'¥'+PaymentApplication.display(PaymentApplication.cents(item.amount)),item.rule,title,outcome.textContent].join('，'));
    if(change.declaration) {
      const requirement=el('details','','return-prior-note');requirement.append(el('summary','原退回要求'),el('p',item.requirement));card.append(requirement);
    } else card.append(el('p',item.requirement));
    group.append(card);
    function citations(side,title,id,version,expense,finding,sources) {
      const group=el('div','','return-version');group.append(el('b',title));
      const extra=change.declaration && sources.length>1?el('details','','return-prior-note'):null;
      if(extra) extra.append(el('summary','其他原文 · '+(sources.length-1)+' 处'));
      for(const [i,s] of sources.entries()) {
        const target=i && extra || group;
        appendReturnSource(target,s,returnItemLink(s,id,version,expense,finding),side,i);
      }
      if(extra) group.append(extra);
      if(!sources.length) group.append(Team.paperLink('查看检查',id,'source-jump',new URLSearchParams({rev:version,walktab:'report',finding})));
      return group;
    }
    if(change.state==='matched' && sameReturnRows(item.sources,change.sources)) {
      const shared=el('div','','return-version');shared.dataset.sameReturnRows='';shared.append(el('b','两版引用相同原文'));
      for(const [i,s] of item.sources.entries()) {
        const before=returnItemLink(s,prior.parent,follow.source_rev,item.expense,item.finding);
        const now=returnItemLink(change.sources[i],report.case_id,rev,change.expense,change.finding);
        before.dataset.recheckSource='previous.'+(i+1);now.dataset.recheckSource='current.'+(i+1);
        shared.append(el('small',before.textContent),el('blockquote',s.quote));
        for(const [a,label] of [[before,'退回时原页'],[now,'本次原页']]) {
          a.setAttribute('aria-label',label+' · '+a.textContent);a.textContent=label;
        }
        shared.append(box('return-edition-links',before,now));
      }
      card.append(shared);continue;
    }
    card.append(citations('previous','退回时 · R'+follow.source_rev+' 原文',prior.parent,follow.source_rev,item.expense,item.finding,item.sources));
    if(change.state==='matched') card.append(citations('current','本次 · '+statusName(change.status),report.case_id,rev,change.expense,change.finding,change.sources));
    else card.append(el('p',({unmatched:'两版费用或收款资料尚未对应，请人工核对。',ambiguous:'有多笔相同的费用分配，请人工对应。',unchecked:'已找到该笔分配，本版尚无对应检查。'})[change.state]));
  }
  return fold;
}

function returnComparison(report, revision) {
  const source = report.supplement;
  const panel = box('panel return-comparison',el('h2','前案退回事项'),el('blockquote',source.reason),
    el('small',source.returned_by+' · '+time(source.returned_at)+' · R'+source.rev,'small'));
  const followup=source.mail_followup?PaymentMailLines.followup(report,revision):expenseFollowup(report,revision);
  if(followup) panel.append(followup);
  const items=returnItemsFollowup(report,revision);
  if(items) panel.append(items);
  if (source.note) panel.append(el('p','补件说明 · '+source.note));
  const originals = new Map(report.graph.documents.map(d=>[d.id,d]));
  const retained = new Set(source.retained.map(r=>r.doc));
  panel.append(fold('本次资料 · 沿用 '+retained.size+' 份，新增 '+(originals.size-retained.size)+' 份',
    ...[...originals.values()].map(d=>box('line',el('span',retained.has(d.id)?'沿用':'新增'),
      link(d.name,workpaperSource(d.id,'original'))))));
  if (source.parent_rule_version!==report.policy.version) panel.append(el('p','前案规则集 '+source.parent_rule_version+'，本次规则集 '+report.policy.version+'。','muted'));
  for (const group of source.comparisons) {
    const open = group.after.filter(f=>f.status!=='ok').length;
    const issues = group.after.filter(f=>f.status==='issue').length;
    const result = !group.after.length ? '本次未执行' : issues ? '本次有 '+issues+' 项问题' : open ? '本次待核 '+open+' 项' : '本次均相符';
    panel.append(lazyFold(group.rule+' '+group.title+' · '+result,()=>[
      ...group.before.map(f=>box('line',Team.paperLink('前案 · '+f.id+' · '+statusName(f.status),source.parent,'source-jump',
        new URLSearchParams({rev:source.rev,finding:f.id})),el('p',f.detail))),
      ...group.after.map(f=>Team.paperLink('本次 · '+f.id+' · '+statusName(f.status),report.case_id,'source-jump',
        new URLSearchParams({rev:revision,finding:f.id})))]));
  }
  const compared = new Set(source.comparisons.map(g=>g.rule));
  const other = report.findings.filter(f=>f.status!=='ok' && !compared.has(f.rule));
  if (other.length) panel.append(lazyFold('本次其他风险与缺口（'+other.length+'）',()=>other.map(f=>
    box('line',Team.paperLink(f.rule+' '+f.title+' · '+statusName(f.status),report.case_id,'source-jump',
      new URLSearchParams({rev:revision,finding:f.id})),el('p',f.detail)))));
  return panel;
}
