// Follow each signed return request from the finance draft to the employee's files and the next review.
const PaymentReturnPoints=(()=>{
  const fileKeys=new WeakMap(),digests=new WeakMap(),expanded=new WeakMap();
  let selection=0;
  const points=target=>target?.observations || (target?.observation?[target.observation]:[]);
  const purpose=entry=>entry.kind==='mail_lines'?'邮件核实要求':PaymentReceiptMarks.names[entry.visual.purpose];
  function picker(bundle,finding,initial,target) {
    const checked=new Set(initial?[initial.seq]:[]),available=new Map();
    const root=el('fieldset','','return-mark-picker'),count=el('output'),list=el('div'),status=el('small');
    const more=action('较早的核图记录',()=>load(cursor),'text-button');
    root.append(el('legend','附上的核图要求'),count,list,status,more);root.hidden=true;more.hidden=true;
    let cursor=null;
    function sync() {
      delete target.entry;delete target.entries;
      const ids=[...checked];
      if(ids.length===1) target.entry=ids[0];
      else if(ids.length) target.entries=ids;
      count.textContent='已选 '+ids.length+' 处';
    }
    function add(entry) {
      if(!entry.visual || entry.finding!==finding.id || entry.visual.expense!==target.expense || available.has(entry.seq)) return;
      available.set(entry.seq,entry);
      const check=el('input');check.type='checkbox';check.value=String(entry.seq);check.checked=checked.has(entry.seq);
      check.onchange=()=>{if(check.checked) checked.add(entry.seq);else checked.delete(entry.seq);sync();};
      const label=el('label','','return-mark-choice');
      label.append(check,box('',el('strong',purpose(entry)),el('span',entry.note),el('small',entry.reviewer+' · '+entry.visual.name+' · 第 '+entry.visual.page+' 页')));
      const link=PaymentReceiptMarks.link(entry,bundle.report.case_id,bundle.rev,bundle.sha256);
      link.textContent='原图';link.target='_blank';link.rel='noopener';
      list.append(box('return-mark-option',label,link));root.hidden=false;
    }
    async function load(before) {
      more.disabled=true;
      try {
        const query=new URLSearchParams({finding:finding.id});if(before) query.set('before',String(before));
        const data=await api(Team.cases()+'/'+bundle.report.case_id+'/reports/'+bundle.rev+'/review-log?'+query);
        if(state.review?.returnTarget!==target || !root.isConnected) return;
        if(data.sha256!==target.basis || data.rev!==bundle.rev) throw Error('核图记录与所选底稿版本不符。');
        for(const entry of data.entries) add(entry);
        cursor=data.entries.at(-1)?.seq;more.hidden=!data.older;root.hidden=!available.size && !data.older;
        status.textContent='';more.textContent='较早的核图记录';sync();
      } catch(error) {
        if(state.review?.returnTarget!==target) return;
        root.hidden=false;status.textContent=error.message;more.hidden=false;more.textContent='重新读取';
      } finally {more.disabled=false;}
    }
    if(initial) add(initial);
    for(const entry of bundle.review_log?.entries || []) add(entry);
    sync();queueMicrotask(()=>load(null));return root;
  }
  function replyEditor(point) {
    const editor=el('details','','return-point-editor');editor.dataset.replyEntry=String(point.seq);
    const note=el('textarea');note.rows=2;note.maxLength=2000;note.setAttribute('aria-label',purpose(point)+'的补件说明');
    const source=el('select');source.setAttribute('aria-label',purpose(point)+'对应的补件资料');
    const status=el('small');status.setAttribute('role','status');source.onchange=()=>{status.textContent='';};
    const label=(s,node)=>{const l=el('label',s);l.append(node);return l;};
    editor.append(el('summary','回复这项要求'),label('对应资料',source),label('补件说明',note),status);
    return editor;
  }
  function fileKey(file) {
    if(!fileKeys.has(file)) fileKeys.set(file,crypto.randomUUID());
    return fileKeys.get(file);
  }
  function choices(retained,files) {
    const byId=new Map((state.intakeParent?.documents || []).map(d=>[d.id,d]));
    return [...retained.map(input=>{const doc=byId.get(input.value);return {key:'retained/'+doc.id,label:'沿用 · '+doc.name+(doc.mail_source?' · '+PaymentMail.locationLabel(doc.mail_source):''),sha:doc.sha256};}),
      ...files.flatMap(file=>{
        if(!PaymentMail.isMail(file)) return [{key:fileKey(file),label:'本次上传 · '+file.name,file}];
        const mail=!fileProblem(file) && PaymentMail.preview(file).data;
        return (mail?.attachments || []).map(a=>({key:fileKey(file)+'/'+a.part,
          label:'本次上传 · '+a.name+' · '+mail.name+' 第 '+a.part+' 项',sha:a.sha256}));
      })];
  }
  function refreshFiles(retained,files) {
    const editors=$('#return-expense').querySelectorAll('[data-reply-entry]');
    if(!editors.length) return;
    const all=choices(retained,files),keys=JSON.stringify(all.map(a=>a.key));
    for(const editor of editors) {
      const select=editor.querySelector('select');if(select.dataset.choices===keys) continue;
      const old=select.value;
      select.replaceChildren(new Option('选择资料（选填）',''),...all.map(a=>new Option(a.label,a.key)));
      if(old && all.some(a=>a.key===old)) select.value=old;
      else if(old) editor.querySelector('[role=status]').textContent='之前选的附件已移除。可重新选择对应资料。';
      select.dataset.choices=keys;
    }
  }
  async function hash(file) {
    if(!digests.has(file)) {
      const result=file.arrayBuffer().then(bytes=>crypto.subtle.digest('SHA-256',bytes))
        .then(bytes=>Array.from(new Uint8Array(bytes),v=>v.toString(16).padStart(2,'0')).join(''));
      digests.set(file,result);
      result.catch(()=>digests.delete(file));
    }
    return digests.get(file);
  }
  async function replies(retained,files) {
    const editors=[...$('#return-expense').querySelectorAll('[data-reply-entry]')];
    if(!editors.length) return [];
    const all=choices(retained,files);
    const pending=[];
    for(const editor of editors) {
      const note=editor.querySelector('textarea').value.trim(),key=editor.querySelector('select').value;
      if(!note && !key) continue;
      const reply={entry:Number(editor.dataset.replyEntry),note};
      const index=all.findIndex(a=>a.key===key);
      if(key && index<0) throw Error('所选补件附件已变化，请重新选择资料。');
      const source=all[index];
      pending.push(source?Promise.resolve(source.sha || hash(source.file)).then(sha256=>({...reply,attachment:{doc:'d'+String(index+1).padStart(2,'0'),sha256}})):reply);
    }
    return Promise.all(pending);
  }
  function employeeAnswer(reply,documents,caseId,rev,selectSource) {
    const group=el('div','','point-employee-answer');
    if(!reply) {group.append(el('small','员工尚未逐项说明'));return group;}
    group.append(el('strong','员工补件'));
    if(reply.note) group.append(el('p',reply.note));
    if(reply.attachment) {
      const file=documents.find(d=>d.id===reply.attachment.doc && d.sha256===reply.attachment.sha256);
      if(file) {
        const name=file.mail_source?file.name+' · '+PaymentMail.locationLabel(file.mail_source):file.name;
        const open=action(name,()=>{selectSource?.(file);openPage(file.id,1);},'text-button');
        open.dataset.pointAttachment=file.id;
        if(state.bundle?.report.case_id===caseId && state.bundle.rev===rev) group.append(open);
        else group.append(link(name,Team.cases()+'/'+caseId+'/documents/'+file.id+'/original','source-jump'));
      }
    }
    return group;
  }
  function submitted(detail) {
    const parent=detail.supplement_of,section=el('details','','sent-point-replies');
    section.append(el('summary','已提交的逐项回复 · '+parent.point_replies.length+'/'+detail.submitted_questions.length+' 处'));
    for(const point of detail.submitted_questions) {
      const reply=parent.point_replies.find(r=>r.entry===point.seq),m=point.visual;
      const row=el('article','','employee-return-point');row.dataset.submittedPoint=String(point.seq);
      const url=Team.cases()+'/'+parent.id+'/documents/'+m.doc+'/pages/'+m.page+'?'+new URLSearchParams({return_rev:parent.rev,return_mark:point.seq,crop:1});
      const original=link('查看退回选区',url,'source-jump');original.target='_blank';original.rel='noopener';
      row.append(box('return-target-head',el('strong',purpose(point)),original),el('p',point.note),employeeAnswer(reply,detail.documents,detail.id,null));
      section.append(row);
    }
    return section;
  }
  function comparison(report,rev,change) {
    const parent=report.supplement,target=change.target,bundle=state.bundle,group=el('section','','receipt-point-list');
    const signed=points(target),answers=parent.point_replies || [];
    if(!expanded.has(report)) expanded.set(report,new Set());
    const shown=expanded.get(report);
    group.append(el('h4','逐项补件 · '+signed.length+' 处'));
    for(const point of signed) {
      const response=answers.find(a=>a.entry===point.seq);
      const review=bundle?.receipt_point_marks?.[point.seq];
      const row=el('details','','receipt-point-review');row.dataset.followupPoint=String(point.seq);
      row.open=shown.has(point.seq);
      row.ontoggle=()=>{if(row.isConnected){if(row.open) shown.add(point.seq);else shown.delete(point.seq);}};
      const stateLabel=change.state!=='matched'?'费用待对应':review?'已记录复查':response?'已回复 · 待复查':'待逐项说明';
      const summary=el('summary');summary.append(el('strong',purpose(point)),el('small',stateLabel));
      const error=el('small');error.setAttribute('role','status');
      const selectEmployee=()=>{selection++;if(bundle?.report===report) PaymentReviewDesk.previewSubmitted(bundle,point.seq);};
      summary.addEventListener('click',async()=>{
        const request=++selection;
        if(row.open || change.state!=='matched' || !row.closest('#chat-inspection') || bundle?.report!==report) return;
        if(!review) {selectEmployee();return;}
        const m=review.visual,{rev:edition,sha256:basis}=bundle.review_log;
        try {
          const path=Team.cases()+'/'+report.case_id+'/reports/'+edition+'/receipt-marks/'+review.seq;
          const saved=await api(path+'?'+new URLSearchParams({basis,finding:m.finding,expense:m.expense}));
          if(request===selection && row.open && row.isConnected && state.bundle===bundle && saved.entry.visual.return_entry===point.seq) {
            error.textContent='';PaymentReviewDesk.previewReceipt(bundle,saved.entry);
          }
        } catch(e) {if(request===selection && row.isConnected) error.textContent=e.message;}
      });
      row.append(summary,PaymentReceiptMarks.comparison(point,parent.parent,parent.rev,target.basis,'退回时'),employeeAnswer(response,report.graph.documents,report.case_id,rev,selectEmployee));
      if(review) row.append(PaymentReceiptMarks.comparison(review,report.case_id,bundle.review_log.rev,bundle.review_log.sha256,'本次核图'));
      if(change.state==='matched' && bundle?.report===report && PaymentReviewLog.writable(bundle)) {
        const finding=report.findings.find(f=>f.id===change.finding);
        const open=action(review?'继续核对':'核对此处补件',()=>PaymentReceiptMarks.open(bundle,finding,null,{point,doc:response?.attachment?.doc}),'text-button');
        open.dataset.recheckPoint=String(point.seq);row.append(open);
      }
      row.append(error);group.append(row);
    }
    return group;
  }
  return {points,picker,replyEditor,refreshFiles,replies,comparison,submitted,employeeAnswer};
})();
