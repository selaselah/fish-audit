const PageProgress = {
  id: null,
  files: new Map(),
  states: {prepared:'已分页', read:'已保存提取', checked:'已记录视觉复检', invalid:'提取记录待检查'},
  operations: {prepare:'校验原件并分页', read:'多模态读取', check:'逐字段视觉复检', integrity:'校验页图'},

  reset() {
    this.id = null;
    this.files.clear();
    if ($('#checkpoint-dialog').open) $('#checkpoint-dialog').close();
    $('#file-progress').hidden = true;
    $('#checkpoint-totals').textContent = '';
    $('#checkpoint-files').replaceChildren();
  },

  open() {
    if (!this.id || $('#file-progress').hidden) return;
    const dialog = $('#checkpoint-dialog');
    if (!dialog.open) dialog.showModal();
  },

  render(detail,viewedRevision) {
    const progress = detail.page_progress;
    if (!progress) { this.reset(); return; }
    const trigger = $('#file-progress');
    if (this.id !== detail.id) {
      this.reset();
      this.id = detail.id;
      trigger.hidden = false;
      $('#checkpoint-dialog .checkpoint-body').scrollTop=0;
      for (const doc of detail.documents) {
        const group = el('section','','checkpoint-document');
        const name = el('h3',doc.name);
        name.id='checkpoint-name-'+doc.id;
        group.setAttribute('aria-labelledby',name.id);
        const label = el('p','','small');
        const list = el('ul','','checkpoint-pages');
        const more = el('details','','checkpoint-more');
        const summary = el('summary');
        summary.id='checkpoint-pages-'+doc.id;
        const count = el('span');
        summary.append(count,glyph('chevron-down')); more.append(summary);
        group.append(name,label,list);
        $('#checkpoint-files').append(group);
        this.files.set(doc.id,{group,label,name,list,more,count,rows:new Map()});
      }
    }
    const counts = progress.counts;
    const recomputing = ['queued','running','failed'].includes(detail.status);
    const completed = viewedRevision === detail.rev && ['ready','in_review','closed'].includes(detail.status);
    const title = completed ? '资料处理记录' : '逐份资料进度';
    const caption = detail.documents.length+' 份资料'+(recomputing && counts.prepared ? ' · 已提取 '+counts.read+'/'+counts.prepared+' 页' : '');
    for (const [node,value] of [[trigger.querySelector('strong'),title],[$('#checkpoint-title'),title],[trigger.querySelector('.checkpoint-count'),caption]]) {
      if (node.textContent!==value) node.textContent=value;
    }
    const scope = viewedRevision && (viewedRevision<detail.rev || recomputing) ? '当前任务进度 · 正在查看 R'+viewedRevision+' · ' : '';
    const expert = progress.expert ? ' · R'+progress.expert.target_rev+' 专家响应已保存' : '';
    const total = scope+'已分页 '+counts.prepared+' 页 · 已提取 '+counts.read+' 页 · 有复检记录 '+counts.checked+' 页'+expert;
    if ($('#checkpoint-totals').textContent!==total) $('#checkpoint-totals').textContent = total;
    for (const [doc,file] of this.files) {
      const pages = progress.documents[doc] || [];
      const present = new Set(pages.map(p=>p.page));
      for (const [number,saved] of file.rows) {
        if (!present.has(number)) { saved.row.remove(); file.rows.delete(number); }
      }
      const active = progress.activity?.doc===doc ? progress.activity : null;
      const at = detail.status==='failed' ? '中断位置 · ' : '正在';
      const activity = active ? at+this.operations[active.operation]+(active.page?' · 第 '+active.page+' 页':'') : '';
      const read = pages.filter(p=>p.state==='read' || p.state==='checked').length;
      const status = pages.length ? '已提取 '+read+' / '+pages.length+' 页' : '等待分页';
      const label = activity ? status+' · '+activity : status;
      if (file.label.textContent!==label) file.label.textContent = label;
      file.label.hidden = !activity && pages.length===1;
      const multiple=pages.length>1;
      if (multiple && !file.more.isConnected) {
        const focus=file.list.contains(document.activeElement) && document.activeElement;
        file.group.append(file.more);
        file.more.append(file.list);
        if (focus) { file.more.open=true; focus.focus({preventScroll:true}); }
      } else if (!multiple && file.more.isConnected) {
        file.group.append(file.list); file.more.remove();
      }
      const pageCount='查看 '+pages.length+' 页记录';
      if (multiple && file.count.textContent!==pageCount) file.count.textContent=pageCount;
      for (const p of pages) {
        let saved = file.rows.get(p.page);
        if (!saved) {
          const row = el('li');
          const source = link('第 '+p.page+' 页原图',Team.cases()+'/'+detail.id+'/documents/'+doc+'/pages/'+p.page);
          source.id='checkpoint-source-'+doc+'-p'+p.page;
          source.setAttribute('aria-label',file.name.textContent+'，第 '+p.page+' 页原图');
          source.target='_blank'; source.rel='noopener';
          const text = el('span');
          row.append(text,source); file.list.append(row);
          saved = {row,text}; file.rows.set(p.page,saved);
        }
        const current = active?.page===p.page;
        const state = current ? this.states[p.state]+' · '+activity : this.states[p.state];
        if (saved.text.textContent!==state) saved.text.textContent = state;
        saved.row.classList.toggle('checkpoint-active',current);
      }
    }
  },
};

document.getElementById('file-progress').addEventListener('click',()=>PageProgress.open());
