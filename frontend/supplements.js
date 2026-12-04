function resetIntake() {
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
      state.intakeParent = {id:parent.id,rev:decision.rev,documents:parent.documents};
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
      if(decision.return_target) {
        const holder=$('#return-expense');holder.hidden=false;
        holder.replaceChildren(returnedExpense(parent.id,decision.rev,decision.return_target,true));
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
  panel.replaceChildren();
  panel.hidden = !(parent || children.length || returned);
  if (panel.hidden) return;
  const header=box('panel-head',el('h2','补件往来'));
  if (returned) header.append(action('提交补件',()=>openIntake(detail),'button'));
  panel.append(header);
  const decision=returned && detail.decisions.find(d=>d.rev===detail.rev && d.decision==='return');
  if(decision?.return_target) panel.append(returnedExpense(detail.id,decision.rev,decision.return_target));
  if (parent) panel.append(Team.paperLink('退回底稿 · '+parent.title+' · R'+parent.rev,parent.id,'source-jump',new URLSearchParams({rev:parent.rev})));
  if(parent?.point_replies?.length && detail.submitted_questions?.length) panel.append(PaymentReturnPoints.submitted(detail));
  if(detail.submitted_mail_question) {
    const target=detail.submitted_mail_question,reply=parent.point_replies?.find(r=>r.entry===target.mail_entry);
    panel.append(PaymentMailLines.withReply(parent.id,parent.rev,target,reply,detail.documents,detail.id,null));
  }
  for (const child of children) panel.append(box('panel-head',
    Team.paperLink(child.title,child.id,'source-jump'),tag(child.status)));
}

function returnedExpense(caseId,rev,target,editable=false) {
  if(target.kind==='mail_lines') return PaymentMailLines.returned(caseId,rev,target,editable);
  const panel=el('section','','return-target');panel.dataset.returnExpense=target.expense;
  const label=({F08:'需补费用与票据的对应依据',F09:'需核实收款分配金额',F13:'需补合同交付依据',F14:'需补验收材料'})[target.rule];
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
  for(const s of target.sources) {
    const label={subject:'本项验收明细',table_header:'对应表头',table_issue:'待核表头',table_opinion:'整体验收意见'}[s.section];
    const details=el('details','','return-source'),summary=el('summary',(label || s.name)+' · 第 '+s.page+' 页第 '+s.line+' 行');
    details.append(summary);
    if(label) details.append(el('small',s.name));
    if(s.mail_source) details.append(PaymentMail.button(caseId,rev,s.mail_source));
    details.append(el('blockquote',s.quote));
    details.addEventListener('toggle',()=>{
      if(!details.open || details.querySelector('figure')) return;
      const figure=el('figure','','return-source-image'),img=el('img');img.alt=s.name+'，第 '+s.page+' 页，标记第 '+s.line+' 行。';
      const params=new URLSearchParams({return_rev:rev,return_line:s.line});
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
    panel.append(details);
  }
  return panel;
}

function expenseFollowup(report,rev) {
  const previous=report.supplement,change=previous?.expense_followup;
  if(!change) return null;
  const old=change.target;
  const pane=el('section','','return-target');pane.dataset.expenseFollowup=change.state;
  pane.append(box('return-target-head',el('strong','退回费用 · '+old.description),el('small',old.payee)));
  function check(label,id,version,expense,finding,sources) {
    const row=expense.split('/')[2];
    const s=sources[0],prefix=({F08:'expense-item',F09:'expense-item',F13:'delivery-scope',F14:'fee-acceptance'})[old.rule];
    const params=new URLSearchParams(s?{rev:version,payrow:row,expense,expense_rule:finding,walktab:'report',
      walkdoc:s.doc,walkpage:s.page,walkline:s.line,walkraw:prefix+'/'+s.doc+'/p'+s.page+'/l'+s.line}:{rev:version,payrow:row,finding});
    const group=el('div','','return-version');
    const a=Team.paperLink(s?s.name+' · 第 '+s.page+' 页第 '+s.line+' 行':'查看检查',id,'source-jump',params);
    a.setAttribute('aria-label',label+'，'+a.textContent);
    a.dataset.followupFinding=finding;
    group.append(el('strong',label,'small'));
    if(s) group.append(el('blockquote',s.quote));
    group.append(a);
    return group;
  }
  pane.append(check('退回时 · R'+previous.rev,previous.parent,previous.rev,old.expense,old.finding,old.sources));
  const byPoint=!!(old.observations || previous.point_replies?.length);
  if(old.observation && !byPoint) pane.append(PaymentReceiptMarks.comparison(old.observation,previous.parent,previous.rev,old.basis));
  if(change.state==='matched') {
    pane.append(check('本次 · '+statusName(change.status),report.case_id,rev,change.current.expense,change.finding,change.sources),el('p',change.detail,'small'));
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

function returnComparison(report, revision) {
  const source = report.supplement;
  const panel = box('panel return-comparison',el('h2','前案退回事项'),el('blockquote',source.reason),
    el('small',source.returned_by+' · '+time(source.returned_at)+' · R'+source.rev,'small'));
  const followup=source.mail_followup?PaymentMailLines.followup(report,revision):expenseFollowup(report,revision);
  if(followup) panel.append(followup);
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
