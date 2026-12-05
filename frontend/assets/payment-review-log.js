// Human follow-up stays attached to the issued finding and its original report hash.
const PaymentReviewLog=(()=>{
  const names={review:'完成复核',reopen:'重新打开',note:'添加备注'};
  const catalogs=new WeakMap();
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
  function sourceName(s) {
    if (s.kind==='mail_line') return s.attachment?'邮件原行与附件':'邮件原行';
    if (['delivery_scope_line','fee_acceptance_line','roster_line'].includes(s.kind)) return s.description+' · '+s.label;
    if (s.expense) return s.description+' · '+(s.kind==='expense_header'?'金额表头':'发票原行');
    return s.kind==='field'?s.label:'整页影像';
  }
  function sourceParams(s,rev,finding) {
    const p=new URLSearchParams({rev});
    if(s.section==='invoice_number') {
      if(s.kind==='field') p.set('fact',s.ref);
      else {p.set('walkdoc',s.doc);p.set('walkpage',s.page);}
      return p;
    }
    finding=s.source_finding || finding;
    if (s.payrow) p.set('payrow',s.payrow);
    if (s.kind==='period_line') {
      for(const [k,v] of Object.entries({period_finding:finding,walktab:'report',walkdoc:s.doc,walkpage:s.page,walkline:s.line})) p.set(k,v);
    } else if (s.expense) {
      for (const [key,value] of Object.entries({payrow:s.payrow,expense:s.expense,expense_rule:finding,walktab:'report',
        walkdoc:s.doc,walkpage:s.page,walkline:s.line,walkraw:s.ref})) p.set(key,value);
    } else if (s.kind==='mail_line') {p.set('mail_finding',finding);p.set('mail_ref',s.ref);
    } else {p.set('review_finding',finding);p.set('review_ref',s.ref);}
    return p;
  }
  function sourceLink(s,caseId,rev,finding,separate=false) {
    const where=s.kind==='mail_line'?PaymentMailLines.locationText(s):s.name+' · '+
      (PaymentDeliveryScope.cellLocation(s) || '第 '+s.page+' 页'+(s.line?'第 '+s.line+' 行':''));
    const a=Team.paperLink(where,caseId,'review-source-link',sourceParams(s,rev,finding));
    if (separate) {a.target='_blank';a.rel='noopener';a.setAttribute('aria-label',where+' · 在新标签页核对');}
    return a;
  }
  function sourceCard(s,caseId,rev,finding,remove) {
    const card=box('review-source',el('strong',sourceName(s)),sourceLink(s,caseId,rev,finding,!!remove));
    card.dataset.reviewSource=s.ref;
    if (s.quote) card.append(s.kind==='mail_line'?PaymentMailLines.quotation(s.quote):el('blockquote',s.quote));
    if (remove) {
      const button=action('',remove,'icon-button');button.append(glyph('x-lg'));
      button.setAttribute('aria-label','移除'+sourceName(s));card.append(button);
    } else {
      const proof=el('details','','review-source-hashes');proof.append(el('summary','核验摘要'));
      const values=el('dl');
      const hashes=s.kind==='mail_line'?[['原始邮件',s.source_sha256],['正文原件',s.body_sha256],['正文文字',s.text_sha256],['随附文件',s.attachment?.sha256]]:
        [['原件',s.source_sha256],['页图',s.page_sha256],['页文字',s.text_sha256]];
      for (const [label,digest] of hashes) {
        if (digest) values.append(el('dt',label+' SHA-256'),el('dd',digest));
      }
      proof.append(values);card.append(proof);
    }
    return card;
  }
  function catalog(bundle,finding) {
    let saved=catalogs.get(bundle);
    if (!saved) {saved=new Map();catalogs.set(bundle,saved);}
    if (!saved.has(finding)) {
      const url=Team.cases()+'/'+bundle.report.case_id+'/reports/'+bundle.rev+'/review-sources?finding='+encodeURIComponent(finding);
      saved.set(finding,api(url).then(data=>{
        if (data.sha256!==bundle.sha256 || data.rev!==bundle.rev || data.finding!==finding) throw Error('底稿版本已变化。');
        return data;
      }).catch(error=>{saved.delete(finding);throw error;}));
    }
    return saved.get(finding);
  }
  async function fromRoute(bundle,p) {
    const keys=['rev','payrow','review_finding','review_ref'];
    if (!bundle || p.get('rev')!==String(bundle.rev) || [...p.keys()].some(k=>!keys.includes(k) || p.getAll(k).length!==1)) return null;
    const finding=bundle.report.findings.find(f=>f.id===p.get('review_finding'));
    if (!finding || !p.get('review_ref') || bundle.review_log?.rev!==bundle.rev) return null;
    const choices=await catalog(bundle,finding.id);
    const source=choices.sources.find(s=>!s.expense && s.ref===p.get('review_ref') && (s.payrow || null)===p.get('payrow'));
    return source?{source,finding}:null;
  }
  function receipts(sources,caseId,rev,finding) {
    const group=el('details','','review-source-receipt');
    group.append(el('summary','复核凭证 · '+sources.length+' 处'));
    for (const s of sources) group.append(sourceCard(s,caseId,rev,finding));
    return group;
  }
  function ruleProof(rule) {
    const proof=el('details');
    proof.append(el('summary','规则编号与摘要'),el('code',rule.id),el('code','SHA-256 '+rule.sha256));
    return proof;
  }
  function ruleReceipt(rule) {
    const group=el('details','','review-rule-receipt');
    group.append(el('summary','所据企业规则 · '+rule.name+' · V'+rule.revision),el('blockquote',rule.basis),ruleProof(rule));
    group.dataset.ruleReceipt=rule.id;
    return group;
  }
  function citedRule(bundle,finding,pin) {
    const fold=el('details','','finance-rule-trace'),body=box('finance-rule-origin');
    const summary=el('summary','财务引用 · '+pin.name+' V'+pin.revision);
    fold.dataset.financeRule=pin.id;fold.append(summary,body);
    let loaded=false,loading=false;
    async function read() {
      if(!fold.open || loaded || loading) return;
      loading=true;body.textContent='读取引用记录…';
      try {
        const original=bundle.review_log;
        let entry=original.entries.find(row=>row.seq===pin.seq);
        if(!entry) {
          const query=new URLSearchParams({finding:finding.id,before:String(pin.seq+1)});
          const page=await api(address(bundle)+'?'+query);
          if(page.rev!==original.rev || page.sha256!==original.sha256) throw Error('规则记录与所选底稿版本不符。');
          entry=page.entries.find(row=>row.seq===pin.seq);
        }
        const rule=entry?.rule;
        if(entry?.finding!==finding.id || entry.reviewer!==pin.reviewer || rule?.sha256!==pin.sha256 ||
           rule.id!==pin.id || rule.revision!==pin.revision || rule.name!==pin.name) throw Error('无法核对这次引用的制度版本。');
        body.replaceChildren(el('small',entry.reviewer+' · '+time(entry.created)+' · '+names[entry.action]),el('blockquote',rule.basis),ruleProof(rule));
        loaded=true;
      } catch(error) {body.replaceChildren(el('small',error.message),action('重试',read,'text-button'));}
      finally {loading=false;}
    }
    fold.addEventListener('toggle',read);
    return fold;
  }
  function updateSave(edit) {
    $('#finding-review-save').disabled=!!(edit.saving || edit.awaitingPin || edit.ruleStale);
  }
  async function loadRules(edit) {
    const host=$('#finding-review-rule');
    try {
      const data=await api(Team.apiPath('/rules'));
      if(draft!==edit || state.bundle!==edit.bundle) return;
      const rules=data.rules.filter(r=>r.revision>0 && (r.manual || r.id===edit.procedure));
      const selected=edit.rule;
      edit.ruleStale=!!selected && !rules.some(r=>r.id===selected.id && r.revision===selected.revision);
      const select=el('select');select.id='finding-rule-choice';
      if(edit.ruleStale) {
        const stale=new Option(selected.name+' · V'+selected.revision+' 已失效','stale',true,true);
        stale.disabled=true;select.add(stale);
      }
      select.add(new Option('本次不引用企业规则',''));
      for(const [manual,label] of [[false,'本项检查的企业说明'],[true,'企业人工规则']]) {
        const group=el('optgroup');group.label=label;
        for(const rule of rules.filter(r=>r.manual===manual)) group.append(new Option(rule.name+' · V'+rule.revision,rule.id));
        if(group.children.length) select.append(group);
      }
      const title=el('label','引用企业规则（选填）');title.htmlFor=select.id;
      const basis=el('blockquote',selected?.basis || '','finding-rule-basis');basis.hidden=!selected;
      if(selected && !edit.ruleStale) select.value=selected.id;
      select.onchange=()=>{
        edit.rule=rules.find(r=>r.id===select.value) || null;edit.ruleStale=false;edit.key=crypto.randomUUID();
        basis.textContent=edit.rule?.basis || '';basis.hidden=!edit.rule;updateSave(edit);
        const message=$('#finding-review-error');
        if(message.dataset.issue==='rule') {message.hidden=true;delete message.dataset.issue;}
      };
      host.replaceChildren(title,select,basis);host.hidden=!rules.length && !selected;
      select.disabled=!!edit.saving;updateSave(edit);
    } catch(error) {
      if(draft!==edit || state.bundle!==edit.bundle) return;
      host.hidden=false;host.querySelector('.rule-load-error')?.remove();
      host.append(box('rule-load-error',el('small',error.message),action('重新读取企业规则',()=>loadRules(edit),'text-button')));
    }
  }
  function findingHistory(item,bundle,count) {
    const group=el('details','','finding-history'),list=el('ol','','review-entries'),info=el('small');
    group.dataset.handlingHistory=item.id;info.setAttribute('role','status');
    group.append(el('summary','人工处理记录 · '+count+' 条'),list,info);
    let cursor=0,loaded=false,busy=false;
    const more=action('更早记录',()=>load(),'text-button');group.append(more);more.hidden=true;
    function add(entries,older) {
      for (const entry of entries) {
        const li=el('li'),when=el('time',time(entry.created));when.dateTime=entry.created;
        li.append(box('review-entry-title',el('strong',names[entry.action]+' · '+entry.reviewer),when),el('p',entry.note));
        if (entry.rule) li.append(ruleReceipt(entry.rule));
        if (entry.visual) li.append(PaymentReceiptMarks.link(entry,bundle.report.case_id,bundle.review_log.rev,bundle.review_log.sha256));
        if (entry.sources?.length) li.append(receipts(entry.sources,bundle.report.case_id,bundle.review_log.rev,entry.finding));
        if(canReviewCurrentPaper() && item.rule==='F15' && ['note','review'].includes(entry.action) &&
           entry.sources?.length && entry.sources.every(s=>s.kind==='mail_line')) {
          const send=action('按此邮件退回补件',()=>draftSupplement(entry.note,item,entry),'text-button');
          send.dataset.returnMailEntry=entry.seq;li.append(send);
        }
        list.append(li);cursor=entry.seq;
      }
      loaded=true;more.hidden=!older;
    }
    async function load() {
      if (busy) return;
      const log=bundle.review_log;
      const recent=log.entries.filter(e=>e.finding===item.id);
      if (!loaded && count===recent.length) {add(recent,false);return;}
      busy=true;more.disabled=true;info.textContent='正在读取…';
      try {
        const params=new URLSearchParams({finding:item.id});if (cursor) params.set('before',cursor);
        const page=await api(address(bundle)+'?'+params);
        if (!group.isConnected || state.bundle!==bundle) return;
        if (page.rev!==log.rev || page.sha256!==log.sha256) throw Error('处理记录与当前底稿版本不符。');
        add(page.entries,page.older);info.textContent='';more.textContent='更早记录';
      } catch (error) {
        if (group.isConnected) {info.textContent=error.message;more.hidden=false;more.textContent='重新读取';}
      } finally {busy=false;more.disabled=false;}
    }
    group.addEventListener('toggle',()=>{if (group.open && !loaded) load();});
    return group;
  }
  function drawSelection(edit) {
    const host=$('#finding-review-sources');
    const select=el('select');select.id='finding-source-choice';
    select.setAttribute('aria-label','选择已核对的原文');
    select.add(new Option('选择已核对的原文…',''));
    for (const [i,s] of edit.choices.entries()) {
      const label=s.kind==='mail_line'?PaymentMailLines.locationText(s):sourceName(s)+' · '+s.name+' · '+s.page+' 页'+(s.line?' '+s.line+' 行':'');
      const option=new Option(label,String(i));
      option.dataset.sourceRef=s.ref;
      option.disabled=edit.selected.has(s);select.add(option);
    }
    const atLimit=edit.selected.size>=edit.limit;
    select.disabled=atLimit || edit.saving;
    const title=el('label','复核凭证（选填）');title.htmlFor=select.id;
    const list=box('review-source-list');
    const update=()=>{edit.key=crypto.randomUUID();drawSelection(edit);$('#finding-source-choice')?.focus();};
    for (const s of edit.selected) list.append(sourceCard(s,edit.bundle.report.case_id,edit.bundle.rev,edit.finding,()=>{
      if (!edit.saving) {edit.selected.delete(s);update();}
    }));
    select.onchange=()=>{
      if (!edit.saving && select.value!=='' && !atLimit) {edit.selected.add(edit.choices[Number(select.value)]);update();}
    };
    host.replaceChildren(title);
    const finding=edit.bundle.report.findings.find(f=>f.id===edit.finding);
    const mail=PaymentMailLines.messageOf(edit.bundle,finding);
    if(mail) {
      const pick=action('从邮件正文选取',()=>PaymentMailLines.choose(edit.bundle,finding,s=>{
        if(draft!==edit || edit.saving || edit.selected.size>=edit.limit) return;
        const existing=edit.choices.find(choice=>choice.ref===s.ref);
        if(!existing) edit.choices.push(s);
        edit.selected.add(existing || s);update();
      }),'text-button');
      pick.disabled=atLimit || edit.saving;title.removeAttribute('for');host.append(pick);
    } else host.append(select);
    host.append(list);
    if (atLimit) host.append(el('small','已选 '+edit.limit+' 处原文'));
    host.hidden=!edit.choices.length && !mail;
  }
  async function loadChoices(edit,pin) {
    const host=$('#finding-review-sources');
    host.replaceChildren(el('small','正在读取这项检查的原文…'));host.hidden=false;
    try {
      const data=await catalog(edit.bundle,edit.finding);
      if (draft!==edit || state.bundle!==edit.bundle) return;
      edit.choices=[...data.sources];edit.limit=data.limit;
      if (pin) {
        if(pin.kind==='mail_line') {
          const item=edit.bundle.report.findings.find(f=>f.id===edit.finding);
          const source=await PaymentMailLines.resolve(edit.bundle,item,pin.ref);
          if(draft!==edit || state.bundle!==edit.bundle) return;
          edit.choices.push(source);
        }
        const cited=edit.choices.find(s=>s.ref===pin.ref && s.expense===pin.expense);
        if (!cited) throw Error('当前检查未引用所选原文。');
        edit.selected.add(cited);edit.awaitingPin=false;
      }
      updateSave(edit);
      drawSelection(edit);
    } catch (error) {
      if (draft!==edit) return;
      host.replaceChildren(el('small',error.message),action('重新读取原文',()=>loadChoices(edit,pin),'text-button'));
    }
  }
  function notice(items,dialog) {
    return box('review-gate',el('span','整笔还有 '+items.length+' 项待复核，通过前需逐项记录依据。'),
      action('查看待复核项',()=>{
        $('#'+dialog).close();
        PaymentChat.openInspection(items[0]);
      },'text-button'));
  }
  function open(item,kind,pin,fromChat=false) {
    const bundle=state.bundle;
    if (!writable(bundle)) return;
    const finding=item?.id || '';
    draft={bundle,finding,kind,expected:bundle.review_log.states[finding]?.seq || 0,key:crypto.randomUUID(),
      selected:new Set(),awaitingPin:!!pin,saving:false,fromChat,procedure:item?.rule,rule:null};
    const user=Team.current?Team.session.user:null;
    $('#finding-review-title').textContent=names[kind];
    $('#finding-review-context').textContent='R'+bundle.rev+' · '+(item?item.id+' '+item.title:'整笔付款');
    $('#finding-reviewer').value=user?.name || $('#reviewer').value;
    $('#finding-reviewer').readOnly=!!user;
    $('#finding-note-label').textContent={review:'已核对的依据与处理结论',reopen:'重新打开的原因',note:'备注内容'}[kind];
    $('#finding-note').value='';$('#finding-note').readOnly=false;
    $('#finding-review-error').hidden=true;
    $('#finding-review-save').disabled=!!pin;
    $('#finding-review-sources').hidden=true;
    $('#finding-review-rule').hidden=true;$('#finding-review-rule').replaceChildren();
    if (finding) loadChoices(draft,pin);
    loadRules(draft);
    $('#finding-review-dialog').showModal();
    $(user || $('#finding-reviewer').value?'#finding-note':'#finding-reviewer').focus();
  }
  async function save(event) {
    event.preventDefault();
    const edit=draft, submit=$('#finding-review-save'), message=$('#finding-review-error');
    if (!edit || state.bundle!==edit.bundle || edit.awaitingPin || edit.ruleStale || submit.disabled) return;
    edit.saving=true;submit.disabled=true;message.hidden=true;
    $('#finding-note').readOnly=true;$('#finding-reviewer').readOnly=true;
    if($('#finding-rule-choice')) $('#finding-rule-choice').disabled=true;
    if (edit.choices) drawSelection(edit);
    const payload={key:edit.key,sha256:edit.bundle.sha256,finding:edit.finding,action:edit.kind,expected:edit.expected,
      note:$('#finding-note').value.trim(),reviewer:$('#finding-reviewer').value.trim(),
      sources:[...edit.selected].map(s=>s.expense?{ref:s.ref,expense:s.expense}:{ref:s.ref})};
    if(edit.rule) payload.rule={id:edit.rule.id,revision:edit.rule.revision};
    try {
      const log=await post(address(edit.bundle),payload);
      if (edit!==draft || state.bundle!==edit.bundle) return;
      edit.bundle.review_log=log;
      $('#finding-review-dialog').close();
      renderCase(true);
      if (edit.fromChat && (edit.selected.size || edit.rule || PaymentExpenses.isExpenseRule(edit.procedure))) {
        PaymentChat.openInspection(edit.bundle.report.findings.find(f=>f.id===edit.finding));
        const history=$('#chat-inspection [data-handling-history="'+CSS.escape(edit.finding)+'"]');
        if (history) history.open=true;
      }
    } catch (error) {
      if (edit!==draft || state.bundle!==edit.bundle) return;
      message.textContent=error.message;message.hidden=false;delete message.dataset.issue;
      if (error.status===409) {
        if(edit.rule) {await loadRules(edit);if(edit.ruleStale) message.dataset.issue='rule';}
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
              delete message.dataset.issue;
            }
            renderCase(true);
          }
        } catch { /* The saved text stays in the dialog. */ }
      }
    } finally {
      if (edit===draft) {
        edit.saving=false;updateSave(edit);$('#finding-note').readOnly=false;$('#finding-reviewer').readOnly=!!Team.current;
        if($('#finding-rule-choice')) $('#finding-rule-choice').disabled=false;
        if (edit.choices) drawSelection(edit);
      }
    }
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
    const count=bundle.review_log.counts?.[item.id];
    if (count) controls.append(findingHistory(item,bundle,count));
    if (writable(bundle)) {
      const next=entry?.action==='review'?'reopen':'review';
      const start=(event,kind)=>open(item,kind,undefined,!!event.currentTarget.closest('#payment-chat-content'));
      if (item.status!=='ok' || PaymentExpenses.isExpenseRule(item.rule)) {
        const button=action(names[next],event=>start(event,next),'outline');button.dataset.reviewFinding=item.id;
        controls.append(button);
      }
      controls.append(action('写备注',event=>start(event,'note'),'text-button'));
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
    const archive=link('下载证据包',Team.cases()+'/'+detail.id+'/reports/'+bundle.rev+'/bundle','text-button');
    archive.dataset.reviewBundle=String(bundle.rev);archive.setAttribute('aria-label','下载 R'+bundle.rev+' 底稿和复核凭证');
    controls.append(refresh,archive);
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
        if (entry.finding) li.dataset.reviewEntryFinding=entry.finding;
        li.append(box('review-entry-title',el('strong',entry.label),when),el('small',entry.reviewer));
        if (entry.note) li.append(el('p',entry.note));
        if (entry.visual) li.append(PaymentReceiptMarks.link(entry,detail.id,log.rev,log.sha256));
        if (entry.rule) li.append(ruleReceipt(entry.rule));
        if (entry.sources?.length) li.append(receipts(entry.sources,detail.id,log.rev,entry.finding));
        const finding=entries.get(entry.finding);
        if (finding) li.append(Team.paperLink(finding.title,detail.id,'text-button',new URLSearchParams({rev:log.rev,walktab:'report',finding:finding.id})));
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
  return {bind,open,pending,writable,notice,findingControls,historyPanel,fromRoute,citedRule,sourceLink,sourceParams};
})();
