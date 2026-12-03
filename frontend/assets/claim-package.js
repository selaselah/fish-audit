// Each breadcrumb identifies an ordinal in the original MIME message or ZIP directory.
const ClaimPackage=(()=>{
  const names={mail:'邮件',zip:'压缩包',pdf:'PDF',image:'图片',workbook:'工作簿',word:'Word 文档',slides:'演示文稿',body:'正文',file:'附件'};
  const labels={from:'发件人',to:'收件人',cc:'抄送',date:'发送时间',subject:'主题'};

  function open(host,doc,url,initial={},onCite=null) {
    const root=box('claim-reader package-reader');root.dataset.source=doc.ref;
    const expand=ClaimOriginals.fullscreen(host,root,'邮件与压缩包原件');
    const full=link('下载原件',url);full.download=doc.name;
    const trail=el('nav','','package-trail');trail.setAttribute('aria-label','附件路径');
    const envelope=box('package-envelope'),menu=box('package-menu'),content=box('package-content');
    const status=el('p','','claim-reader-message');status.setAttribute('role','status');
    root.append(box('claim-reader-head',el('strong',doc.name),box('claim-reader-toolbar',expand.button,full)),
      trail,envelope,box('package-layout',menu,content),status);
    host.replaceChildren(root);
    let pending,closed=false,releaseChild,catalog;

    async function fetchItem(part,line,signal) {
      const params=new URLSearchParams({part,line:line || 1});
      const response=await fetch(url+'/package?'+params,{cache:'no-store',signal});
      const data=await response.json();
      if(!response.ok) throw new Error(data.error || '附件暂时无法读取。');
      if(data.sha256!==doc.sha256 || data.item.part!==part) throw new Error('附件与这次提交的原件不符。');
      return data;
    }
    function breadcrumbs(data) {
      trail.replaceChildren();
      if(!data.chain.length) return;
      trail.append(action('原件目录',()=>show(''),'plain'));
      for(const entry of data.chain) {
        trail.append(el('span','›'));
        trail.append(entry.part===data.item.part?el('strong',entry.name):action(entry.name,()=>show(entry.part),'plain'));
      }
    }
    function directory(data,active) {
      catalog=data;envelope.replaceChildren();menu.replaceChildren();
      if(data.headers?.length) {
        const fields=el('dl','','package-headers');
        for(const [key,value] of data.headers) fields.append(el('dt',labels[key.toLowerCase()] || key),el('dd',value));
        envelope.append(fields);
      }
      const picker=el('select','','package-picker');picker.setAttribute('aria-label','选择正文或附件');
      picker.add(new Option('选择条目',''));
      const list=el('div','','package-list');list.setAttribute('role','group');list.setAttribute('aria-label','原件目录');
      for(const entry of data.entries) {
        const option=new Option(entry.name+(entry.blocked?' · '+entry.blocked:''),entry.part);
        option.disabled=!!entry.blocked;picker.add(option);
        const button=action('',()=>show(entry.part),'package-entry');
        const type=entry.blocked || ((entry.ext && entry.kind!=='body'?entry.ext.slice(1).toUpperCase():names[entry.kind]) || '附件');
        button.append(glyph(entry.kind==='zip'?'folder2-open':entry.kind==='body'?'file-earmark-text':'paperclip'),
          box('package-entry-name',el('strong',entry.name),el('small',[type,entry.size==null?'':fileSize(entry.size),'#'+entry.part].filter(Boolean).join(' · '))));
        button.dataset.part=entry.part;button.disabled=!!entry.blocked;
        button.setAttribute('aria-pressed',String(active===entry.part));list.append(button);
      }
      picker.value=active;picker.onchange=()=>{if(picker.value) show(picker.value);};
      menu.append(el('strong',data.item.kind==='mail'?'正文与附件':'压缩包目录','package-menu-title'),picker,list);
      if(!data.entries.length) menu.append(el('p','目录为空。','muted'));
    }
    function bodyView(data) {
      const b=data.body,meta=data.item;
      const head=box('package-body-head',el('strong',b.html?'HTML 正文转文字':'邮件正文'),el('small',b.charset,'muted'));
      const rows=el('ol','','package-body-lines'),controls=box('package-body-controls'),selection=box('package-body-selection');
      function select(n) {
        root.dataset.bodyLine=String(n);
        for(const button of rows.querySelectorAll('button')) button.setAttribute('aria-pressed',String(Number(button.dataset.line)===n));
        selection.replaceChildren(el('span','正文第 '+n+' 行'));
        if(onCite) selection.append(action('引用此行',()=>onCite({document:doc.ref,part:meta.part,body_line:n},
          meta.name+' · 第 '+n+' 行'),'plain'));
      }
      b.lines.forEach((line,i)=>{
        const n=b.first+i,li=el('li'),button=action('',()=>select(n),'package-body-line');
        button.dataset.line=String(n);button.append(el('small',String(n)),el('span',line || ' '));li.append(button);rows.append(li);
      });
      if(b.total) select(b.line);
      const previous=action('上一段',()=>show(meta.part,{body_line:b.first-1})),next=action('下一段',()=>show(meta.part,{body_line:b.first+b.lines.length}));
      previous.disabled=b.first<=1;next.disabled=b.first+b.lines.length>b.total;
      if(b.total>b.lines.length) controls.append(el('small',b.first+'–'+(b.first+b.lines.length-1)+' / '+b.total+' 行'),previous,next);
      content.append(head,rows,controls,selection);
      if(!b.total) content.append(el('p','这段正文为空。','muted'));
    }
    function view(data,options) {
      const meta=data.item,part=meta.part;
      breadcrumbs(data);content.replaceChildren();delete root.dataset.bodyLine;
      if(part) root.dataset.part=part;else delete root.dataset.part;
      if(!part) return;
      const address=url+'/members/'+part;
      const download=link('下载此项',address);download.download=meta.name+(meta.named?'':meta.ext);
      const actions=box('package-member-actions',el('small',names[meta.kind]+' · '+fileSize(meta.size)+' · #'+part),download);
      if(onCite && meta.kind!=='body') actions.append(action('引用此附件',()=>onCite({document:doc.ref,part},meta.name+' · #'+part),'plain'));
      content.append(actions);
      if(data.body) {bodyView(data);return;}
      if(['workbook','image','pdf','word','slides'].includes(meta.kind)) {
        const frame=box('package-inline-reader'),file={...meta,ref:doc.ref};content.append(frame);
        const cite=onCite?(point,label)=>onCite({...point,part},label):null;
        releaseChild=meta.kind==='workbook'?ClaimWorkbook.open(frame,file,address,options,cite,true):ClaimOriginals.open(frame,file,address,options,cite,true);
      }
    }
    async function show(part,options={}) {
      pending?.abort();const request=new AbortController();pending=request;
      releaseChild?.();releaseChild=null;delete root.dataset.part;delete root.dataset.bodyLine;
      status.textContent='正在核对原件…';content.replaceChildren();
      root.setAttribute('aria-busy','true');let readingPart=part;
      const current=()=>!closed && pending===request;
      try {
        let data=await fetchItem(part,options.body_line,request.signal);
        if(!current()) return;
        if(options.member_sha && options.member_sha!==data.item.sha256) throw new Error('附件摘要与签收记录不符。');
        if(data.entries) {
          directory(data,'');view(data,options);
          const bodies=data.entries.filter(e=>e.kind==='body' && !e.blocked);
          if(data.item.kind==='mail' && bodies.length && !options.member_sha) {
            const preferred=bodies.find(e=>e.ext==='.txt') || bodies[0];
            readingPart=preferred.part;
            data=await fetchItem(preferred.part,1,request.signal);
            if(!current()) return;
            directory(catalog,preferred.part);view(data,{});
          }
        } else {
          const parent=part.split('.').slice(0,-1).join('.');
          const listing=catalog?.item.part===parent?catalog:await fetchItem(parent,1,request.signal);
          if(!current()) return;
          directory(listing,part);view(data,options);
        }
        status.textContent='';
      } catch(error) {
        if(!current()) return;
        status.textContent=error.message;
        if(readingPart) status.append(' ',link('下载此项',url+'/members/'+readingPart));
        status.append(' ',action('原件目录',()=>show(''),'plain'));
      } finally {if(current()) root.setAttribute('aria-busy','false');}
    }
    show(initial.part || '',initial);
    return ()=>{closed=true;pending?.abort();releaseChild?.();expand.close();};
  }
  return {open};
})();
