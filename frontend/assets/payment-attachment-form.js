const PaymentAttachmentForm=(()=>{
  const ids=new WeakMap(),digests=new WeakMap();
  const drafts=new Map();
  let serial=0,selected='',rejected=null;
  function keyFor(object) {
    if(!ids.has(object)) ids.set(object,String(++serial));
    return ids.get(object);
  }
  function files() {
    const parent=state.intakeParent,items=[];
    const checked=new Set([...$('#retain-files').querySelectorAll('input:checked')].map(input=>input.value));
    for(const d of parent?.documents || []) if(checked.has(d.id)) {
      items.push({key:'retain/'+d.id,name:d.name,sha256:d.sha256,where:d.mail_source?PaymentMail.locationLabel(d.mail_source):'沿用原件'});
    }
    for(const file of pendingFiles) {
      const key='upload/'+keyFor(file);
      if(PaymentMail.isMail(file)) {
        if(!fileProblem(file)) for(const a of PaymentMail.preview(file).data?.attachments || []) {
          items.push({key:key+'/'+a.part,name:a.name,where:file.name+' · 第 '+a.part+' 项',sha256:a.sha256});
        }
      } else items.push({key,file,name:file.name});
    }
    return items;
  }
  function choices() {
    const options=[];let number=0;
    function add(line,parts,name) {
      number++;
      const prefix='费用 '+number+' · '+(name || '待填项目');
      const key='line/'+keyFor(line);
      options.push({key,binding:name,text:prefix,target:{expense:number}});
      for(const [i,{node,payee,account}] of parts.entries()) {
        options.push({key:'part/'+keyFor(node),parent:key,binding:JSON.stringify([name,payee,account]),text:prefix+' / '+(payee || '收款分配 '+(i+1)),
          amount:node.querySelector('[data-batch-field=amount],[data-expense-field=amount]').value,
          target:{expense:number,allocation:i+1}});
      }
    }
    if(PaymentBatchForm.mode()) {
      for(const line of $('#batch-expenses').children) {
        const parts=[...line.querySelectorAll('[data-allocation]')].map(node=>({node,
          payee:node.querySelector('[data-batch-field=name]').value.trim(),account:node.querySelector('[data-batch-field=account]').value.trim()}));
        add(line,parts,line.querySelector('[data-batch-field=description]').value.trim());
      }
    } else {
      const groups=$('#expense-editors').children;
      for(const [i,row] of [...$('#payment-rows').children].entries()) {
        for(const node of groups[i]?.querySelectorAll('.expense-input-line') || []) {
          add(node,[{node,payee:row.querySelector('[data-field=name]').value.trim(),account:row.querySelector('[data-field=account]').value.trim()}],
            node.querySelector('[data-expense-field=description]').value.trim());
        }
      }
    }
    return options;
  }
  function reset() {
    drafts.clear();selected='';rejected=null;$('#attachment-use-editor').open=false;
    $('#attachment-use-file').replaceChildren();$('#attachment-use-kind').value='';
    $('#attachment-use-scope').value='payment';$('#attachment-use-scope').parentElement.hidden=true;
    $('#attachment-use-targets').replaceChildren();$('#attachment-use-targets').hidden=true;
  }
  function selectedTargets(draft,options) {
    if(!draft?.specific) return [];
    const targets=options.filter(o=>draft.targets.get(o.key)===o.binding).map(o=>o.target);
    return targets.length && targets.length===draft.targets.size?targets:null;
  }
  function restore(request) {
    if(!request?.attachment_uses) return;
    const options=choices();
    for(const u of request.attachment_uses) {
      const targets=new Map();
      for(const t of u.targets) {
        const choice=options.find(o=>o.target.expense===t.expense && o.target.allocation===t.allocation);
        if(choice) targets.set(choice.key,choice.binding);
        else targets.set('unmatched/'+t.expense+'/'+(t.allocation || ''),null);
      }
      drafts.set('retain/'+u.doc,{kind:u.kind,specific:!!u.targets.length,targets});
    }
  }
  function refresh() {
    const host=$('#attachment-use-editor');
    if($('#payment-entry').disabled) {host.hidden=true;return;}
    const items=files();
    if(rejected && (!items.some(f=>f.key===rejected.key) || selectedTargets(drafts.get(rejected.key),choices()))) {
      const error=$('#upload-error');
      if(error.textContent===rejected.message) error.textContent='';
      rejected=null;
    }
    host.hidden=!items.length;
    const count=items.filter(f=>drafts.has(f.key)).length;
    $('#attachment-use-count').textContent=count?count+' / '+items.length+' 份已标注':'选填';
    if(!host.open || host.hidden) return;
    const pick=$('#attachment-use-file');
    if(!items.some(f=>f.key===selected)) selected=items[0].key;
    pick.replaceChildren(...items.map((f,i)=>new Option((i+1)+'. '+f.name+(f.where?' · '+f.where:'')+(drafts.has(f.key)?' · '+PaymentAttachmentUses.kinds[drafts.get(f.key).kind]:''),f.key)));
    pick.value=selected;
    const draft=drafts.get(selected), kind=$('#attachment-use-kind'),scope=$('#attachment-use-scope');
    kind.value=draft?.kind || '';
    scope.parentElement.hidden=!draft;scope.value=draft?.specific?'specific':'payment';
    const list=$('#attachment-use-targets');list.hidden=!draft?.specific;
    if(list.hidden) {list.replaceChildren();return;}
    const options=choices(),active=document.activeElement?.dataset.attachmentTarget;
    const rows=options.map(o=>{
      const input=el('input');input.type='checkbox';input.dataset.attachmentTarget=o.key;input.checked=draft.targets.get(o.key)===o.binding;
      input.dataset.useExpense=o.target.expense;
      if(o.target.allocation) input.dataset.useAllocation=o.target.allocation;
      input.addEventListener('change',()=>{
        if(input.checked) {
          if(o.parent) draft.targets.delete(o.parent);
          else for(const part of options.filter(p=>p.parent===o.key)) draft.targets.delete(part.key);
          draft.targets.set(o.key,o.binding);
        } else draft.targets.delete(o.key);
        state.key=null;refresh();
      });
      const label=el('label','','check-label');label.append(input,el('span',o.text));return label;
    });
    const missing=[...draft.targets.keys()].filter(k=>!options.some(o=>o.key===k && o.binding===draft.targets.get(k)));
    if(missing.length) rows.unshift(action('清除已变更或移除的关联（'+missing.length+'）',()=>{
      for(const k of missing) draft.targets.delete(k);state.key=null;refresh();
    },'text-button'));
    list.replaceChildren(...(rows.length?rows:[el('small','请先填写费用行，或选择整张付款单。')]));
    if(active) list.querySelector('[data-attachment-target="'+CSS.escape(active)+'"]')?.focus({preventScroll:true});
  }
  function bind() {
    $('#attachment-use-kind').append(...Object.entries(PaymentAttachmentUses.kinds).map(([key,name])=>new Option(name,key)));
    $('#attachment-use-editor').addEventListener('toggle',refresh);
    $('#attachment-use-file').onchange=e=>{selected=e.target.value;refresh();};
    $('#attachment-use-kind').onchange=e=>{
      if(e.target.value) drafts.set(selected,{specific:false,targets:new Map(),...drafts.get(selected),kind:e.target.value});
      else drafts.delete(selected);
      state.key=null;refresh();
    };
    $('#attachment-use-scope').onchange=e=>{
      const d=drafts.get(selected);d.specific=e.target.value==='specific';if(!d.specific) d.targets.clear();
      state.key=null;refresh();
    };
  }
  async function read() {
    if(!drafts.size) return [];
    const options=choices(),items=files(),result=[];
    for(const [i,item] of items.entries()) {
      const draft=drafts.get(item.key);
      if(!draft) continue;
      const targets=selectedTargets(draft,options);
      if(!targets) {
        rejected={key:item.key,message:'请为《'+item.name+'》选择当前费用或收款分配，或改为整张付款单。'};
        selected=item.key;$('#attachment-use-editor').open=true;refresh();
        throw Error(rejected.message);
      }
      if(!item.sha256 && !digests.has(item.file)) {
        const bytes=await item.file.arrayBuffer(),hash=await crypto.subtle.digest('SHA-256',bytes);
        digests.set(item.file,Array.from(new Uint8Array(hash),n=>n.toString(16).padStart(2,'0')).join(''));
      }
      result.push({doc:'d'+String(i+1).padStart(2,'0'),sha256:item.sha256 || digests.get(item.file),kind:draft.kind,targets});
    }
    return result;
  }
  return {bind,reset,restore,refresh,read,choices};
})();
