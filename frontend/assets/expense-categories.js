const ExpenseCategories = (() => {
  function mappingTable(entries) {
    const body=el('tbody'), table=el('table','','category-policy-table'), header=el('thead'), row=el('tr');
    table.setAttribute('aria-label','已发布归类');
    for (const label of ['票面项目原文','应归费用类别']) {const th=el('th',label);th.scope='col';row.append(th);}
    header.append(row);table.append(header,body);
    for (const entry of entries) {
      const tr=body.insertRow();tr.insertCell().textContent=entry.item;tr.insertCell().textContent=entry.category;
    }
    return table;
  }
  function catalog(initial, canManage, save, loadLatest) {
    let policy=initial;
    const panel=el('section','','category-policy');
    panel.setAttribute('aria-label','企业费用归类表');
    function view(focus=false) {
      const head=box('catalog-source-head',el('h3','企业费用归类表'),el('small','V'+policy.revision+' · '+policy.entries.length+' 项'));
      const editButton=action('维护归类表',edit,'category-edit');
      if (canManage) head.append(editButton);
      panel.replaceChildren(head);
      if (policy.publisher) panel.append(el('p',policy.publisher.name+' 发布 · '+new Date(policy.published_at).toLocaleString('zh-CN'),'small'));
      if (policy.entries.length) panel.append(mappingTable(policy.entries));
      else panel.append(el('p','尚无已发布的项目归类。','catalog-empty'));
      if (focus) editButton.focus();
    }
    function edit() {
      const form=el('form','','category-policy-form'), list=box('category-policy-rows');
      form.append(el('h3','编辑费用归类表'),el('p','填写票面完整项目名称。发布后供新出具的付款底稿使用。','small'),list);
      function add(values={},focus=false) {
        const row=box('category-policy-row');
        for (const [key,label] of [['item','票面项目原文'],['category','应归费用类别']]) {
          const input=Team.field(row,label,key,{max:120});
          input.value=values[key] || '';
        }
        const remove=action('移除',()=>{
          const next=row.nextElementSibling || row.previousElementSibling;
          row.remove();(next?.querySelector('input') || addButton).focus();
        },'text-button');
        row.append(remove);list.append(row);
        if (focus) row.querySelector('input').focus();
      }
      const addButton=action('添加项目',()=>add({},true),'text-button category-add');
      form.append(addButton);
      for (const row of policy.entries) add(row);
      if (!policy.entries.length) add();
      const reload=action('放弃草稿并载入新版',async ()=>{
        reload.disabled=true;
        try {policy=await loadLatest();view(true);}
        catch(error) {form.querySelector('[role=alert]').textContent=error.message;}
        finally {reload.disabled=false;}
      },'text-button category-reload');
      reload.hidden=true;
      Team.submit(form,'发布归类表',async ()=>{
        const entries=[...list.children].map(row=>({item:row.querySelector('[name=item]').value,category:row.querySelector('[name=category]').value}));
        try {policy=await save(policy.revision,entries);view(true);}
        catch(error) {if (error.status===409) reload.hidden=false;throw error;}
      });
      form.append(reload,action('取消',()=>view(true),'text-button'));
      panel.replaceChildren(form);(list.querySelector('input') || addButton).focus();
    }
    view();return panel;
  }

  function comparison(bundle,finding) {
    const data=finding.fee_category, policy=bundle.report.graph.expense_category_policy;
    if (!data || !policy || data.sha256!==policy.sha256 || data.revision!==policy.revision) return null;
    const pane=el('section','','category-comparison');
    pane.setAttribute('aria-label','费用类别对照');
    const values=el('dl'), pair=(name,value)=>box('category-value',el('dt',name),el('dd',value));
    const declaredLabel={application:'申报类别（整单）',expense:'申报类别（本行）'};
    values.append(pair(declaredLabel[data.declared_from] || '申报类别',data.declared || '未填写'),
      pair('企业应归类别',data.mapping?.category || '待核'));
    const note=el('small',policy.publisher?'企业归类表 V'+policy.revision+' · '+policy.publisher.name+' 发布':'企业归类表尚未发布');
    pane.append(values,note);
    if (data.mapping) pane.append(el('small','匹配项目 · '+data.mapping.item));
    if (policy.revision) {
      const archive=lazyFold('查看本版归类表 · '+policy.entries.length+' 项',()=>[
        ...(policy.entries.length?[mappingTable(policy.entries)]:[el('small','本版为空表。')]),
        el('small','发布时间 · '+new Date(policy.published_at).toLocaleString('zh-CN')),
        el('small','SHA-256 · '+policy.sha256,'category-fingerprint')
      ]);
      archive.className='category-archive';pane.append(archive);
    }
    return pane;
  }
  return {catalog,comparison};
})();
