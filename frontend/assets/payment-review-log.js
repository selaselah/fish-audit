// Human follow-up stays attached to the issued finding and its original report hash.
const PaymentReviewLog=(()=>{
  const names={review:'完成复核',reopen:'重新打开',note:'添加备注'};
  let draft;

  function writable(bundle) {
    return bundle?.review_log && state.detail?.can_review!==false && state.detail.rev===bundle.rev &&
      ['ready','in_review'].includes(state.detail.status);
  }
  function pending(bundle) {
    if (!bundle?.review_log) return [];
    const states=bundle.review_log.states;
    return bundle.report.findings.filter(f=>f.status!=='ok' && states[f.id]?.action!=='review');
  }
  function address(bundle) {return Team.cases()+'/'+bundle.report.case_id+'/reports/'+bundle.rev+'/review-log';}
  function goToFinding(item) {
    if ($('#payment-chat-drawer').open) $('#payment-chat-drawer').close();
    PaymentRows.reveal('');state.tab='report';PaymentRows.pinTab('report');renderCase(true);
    revealPaperTarget($('#case-panel [data-finding="'+CSS.escape(item.id)+'"]'));
  }
  function notice(items,dialog) {
    return box('review-gate',el('span','整笔还有 '+items.length+' 项待复核，通过前需逐项记录依据。'),
      action('查看待复核项',()=>{
        $('#'+dialog).close();
        if (!PaymentChat.openInspection(items[0])) goToFinding(items[0]);
      },'text-button'));
  }
  function open(item,kind) {
    const bundle=state.bundle;
    if (!writable(bundle)) return;
    const finding=item?.id || '';
    draft={bundle,finding,kind,expected:bundle.review_log.states[finding]?.seq || 0,key:crypto.randomUUID()};
    const user=Team.current?Team.session.user:null;
    $('#finding-review-title').textContent=names[kind];
    $('#finding-review-context').textContent='R'+bundle.rev+' · '+(item?item.id+' '+item.title:'整笔付款');
    $('#finding-reviewer').value=user?.name || $('#reviewer').value;
    $('#finding-reviewer').readOnly=!!user;
    $('#finding-note-label').textContent={review:'已核对的依据与处理结论',reopen:'重新打开的原因',note:'备注内容'}[kind];
    $('#finding-note').value='';
    $('#finding-review-error').hidden=true;
    $('#finding-review-save').disabled=false;
    $('#finding-review-dialog').showModal();
    $(user || $('#finding-reviewer').value?'#finding-note':'#finding-reviewer').focus();
  }
  async function save(event) {
    event.preventDefault();
    const edit=draft, submit=$('#finding-review-save'), message=$('#finding-review-error');
    if (!edit || state.bundle!==edit.bundle || submit.disabled) return;
    submit.disabled=true;message.hidden=true;
    const payload={key:edit.key,sha256:edit.bundle.sha256,finding:edit.finding,action:edit.kind,expected:edit.expected,
      note:$('#finding-note').value.trim(),reviewer:$('#finding-reviewer').value.trim()};
    try {
      const log=await post(address(edit.bundle),payload);
      if (edit!==draft || state.bundle!==edit.bundle) return;
      edit.bundle.review_log=log;
      $('#finding-review-dialog').close();
      renderCase(true);
    } catch (error) {
      if (edit!==draft || state.bundle!==edit.bundle) return;
      message.textContent=error.message;message.hidden=false;
      if (error.status===409) {
        try {
          const updated=await api(address(edit.bundle));
          if (edit===draft && state.bundle===edit.bundle) {
            edit.bundle.review_log=updated;
            const latest=updated.states[edit.finding];
            if (edit.kind!=='note' && (latest?.seq || 0)!==edit.expected) {
              edit.kind='note';edit.expected=latest?.seq || 0;edit.key=crypto.randomUUID();
              $('#finding-review-title').textContent='添加备注';
              $('#finding-note-label').textContent='备注内容';
              message.textContent='这项检查刚被其他人处理。你可以把已填内容保存为备注。';
            }
            renderCase(true);
          }
        } catch { /* The saved text stays in the dialog. */ }
      }
    } finally {if (edit===draft) submit.disabled=false;}
  }
  function bind() {
    $('#finding-review-form').addEventListener('submit',save);
    $('#finding-review-form').addEventListener('input',()=>{if (draft) draft.key=crypto.randomUUID();});
    $('#finding-review-dialog').addEventListener('close',()=>{draft=null;});
  }
  function findingControls(item,bundle) {
    const controls=box('finding-review-actions');
    if (!bundle?.review_log) return controls;
    const entry=bundle.review_log.states[item.id];
    if (entry?.action==='review') controls.append(el('small','已复核 · '+entry.reviewer,'reviewed-by'));
    if (writable(bundle)) {
      const next=entry?.action==='review'?'reopen':'review';
      if (item.status!=='ok' || ['F08','F09'].includes(item.rule)) {
        const button=action(names[next],()=>open(item,next),'outline');button.dataset.reviewFinding=item.id;
        controls.append(button);
      }
      controls.append(action('写备注',()=>open(item,'note'),'text-button'));
    }
    return controls;
  }
  function historyPanel(bundle,detail) {
    const panel=box('panel payment-review-history'), title=el('h2','处理记录');
    const controls=box('history-tools'), info=el('span','','small');info.setAttribute('role','status');
    const list=el('ol','','review-entries');
    let cursor,older, records=[];
    const refresh=action('刷新',()=>load(),'text-button');
    const more=action('更早记录',()=>load(cursor),'text-button');
    controls.append(refresh);
    if (writable(bundle)) controls.append(action('写付款备注',()=>open(null,'note'),'outline'));
    panel.append(box('panel-head',title,controls),info,list,more);
    const entries=new Map(bundle.report.findings.map(f=>[f.id,f]));
    function draw(log,append) {
      records=append?[...records,...log.entries]:[...log.entries];
      cursor=records.at(-1)?.seq;older=log.older;more.hidden=!older;
      const decisions=detail.decisions.filter(d=>d.rev===bundle.rev || d.rev===log.rev);
      const timeline=[
        {created:detail.created,reviewer:detail.submitter_name || '提单人',label:'提交付款申请'},
        {created:bundle.created,reviewer:'系统',label:'出具 R'+bundle.rev+' 付款底稿'},
        ...decisions.map(d=>({...d,created:d.time,label:'整笔签收 · '+statusName(d.decision)})),
        ...records.map(r=>({...r,label:names[r.action]+(r.finding?' · '+r.finding:' · 整笔付款')}))
      ].sort((a,b)=>b.created.localeCompare(a.created) || (b.seq || 0)-(a.seq || 0));
      list.replaceChildren(...timeline.map(entry=>{
        const li=el('li'), when=el('time',time(entry.created));when.dateTime=entry.created;
        li.append(box('review-entry-title',el('strong',entry.label),when),el('small',entry.reviewer));
        if (entry.note) li.append(el('p',entry.note));
        const finding=entries.get(entry.finding);
        if (finding) li.append(Team.paperLink(finding.title,detail.id,'text-button',new URLSearchParams({rev:log.rev,finding:finding.id})));
        return li;
      }));
    }
    async function load(before) {
      more.disabled=true;refresh.disabled=true;
      try {
        const log=await api(address(bundle)+(before?'?before='+before:''));
        if (!panel.isConnected || state.bundle!==bundle) return;
        if (!before) {bundle.review_log=log;dispatchEvent(new Event('payment-review-log-change'));}
        draw(log,!!before);info.textContent='';
      } catch (error) {if (panel.isConnected) info.textContent=error.message;}
      finally {refresh.disabled=false;more.disabled=false;}
    }
    draw(bundle.review_log,false);
    queueMicrotask(()=>{if (panel.isConnected) load();});
    return panel;
  }
  return {bind,open,pending,writable,goToFinding,notice,findingControls,historyPanel};
})();
