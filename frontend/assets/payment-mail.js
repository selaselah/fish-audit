// MIME positions include the plain-text and HTML bodies, so duplicate filenames remain distinguishable.
const PaymentMail=(()=>{
  const previews=new WeakMap();
  const isMail=file=>/\.eml$/i.test(file.name);
  const locationLabel=source=>source.name+' · 邮件第 '+source.part+' 项';
  function preview(file) {
    let current=previews.get(file);
    const path=Team.apiPath('/payment-mails/preview'),actor=Team.paymentActor();
    if(current?.path===path && current.actor===actor) return current;
    current={path,actor};previews.set(file,current);
    const form=new FormData();form.append('file',file);
    current.ready=api(path,{method:'POST',body:form}).then(data=>{current.data=data;},error=>{current.error=error.message;});
    return current;
  }
  function intake(file,refresh) {
    const item=preview(file),wrap=el('div','','payment-mail-intake');
    const render=()=>{
      if(item.error) {
        wrap.replaceChildren(el('span',item.error),action('重新读取',()=>{previews.delete(file);drawIntakeFiles(pendingFiles);},'text-button'));
      } else if(item.data) {
        const details=el('details');details.append(el('summary',item.data.attachments.length+' 份业务附件'));
        for(const a of item.data.attachments) details.append(el('small','第 '+a.part+' 项 · '+a.name+' · '+fileSize(a.size)));
        wrap.replaceChildren(details);
      } else wrap.textContent='正在读取邮件目录…';
    };
    render();
    if(!item.data && !item.error) item.ready.then(()=>{if(wrap.isConnected){render();refresh();}});
    return wrap;
  }
  function button(id,rev,source,label) {
    const b=action(label || locationLabel(source),()=>open(id,rev,source),'text-button mail-source-link');
    b.dataset.mailSource=source.sha256;if(source.part) b.dataset.mailPart=source.part;
    b.setAttribute('aria-haspopup','dialog');return b;
  }
  function rule(ctx,finding) {
    const mail=ctx.bundle?.report.graph.payment_mail?.messages.find(m=>m.sha256===finding.mail);
    if(!mail) return [];
    const panel=el('div','','payment-mail-proof'),body=mail.bodies.find(b=>b.excerpt);
    if(body) panel.append(el('blockquote',body.excerpt[1]),el('small',body.name+' · 第 '+body.excerpt[0]+' 行摘录'));
    panel.append(button(ctx.id,ctx.bundle.rev,mail,'查看原始邮件'));
    if(PaymentReviewLog.writable(ctx.bundle) && mail.bodies.some(b=>b.total)) {
      const cite=action('引用正文',()=>PaymentMailLines.choose(ctx.bundle,finding,s=>PaymentReviewLog.open(finding,'note',s,true)),'text-button');
      cite.dataset.citeMail=finding.id;panel.append(cite);
    }
    return [panel];
  }
  let epoch=0;
  async function open(id,rev,source,options={}) {
    const dialog=$('#payment-mail-dialog'),host=$('#payment-mail-content'),base=Team.cases()+'/'+id+'/payment-mails/'+source.sha256;
    const serial=++epoch,valid=()=>serial===epoch && dialog.open;
    const url=params=>{
      const q=new URLSearchParams(params);if(rev) q.set('rev',rev);
      return base+(q.size?'?'+q:'');
    };
    host.replaceChildren(el('p','正在核对原始邮件…'));
    $('#payment-mail-name').textContent=source.name;
    if(!dialog.open) dialog.showModal();
    try {
      const m=await api(url({}));if(!valid()) return;
      const citation=options.citation;
      if(citation) PaymentMailLines.checkMessage(citation,m);
      const picker=options.picker && PaymentMailLines.picker(options.picker,m,dialog,valid);
      const headers=el('dl','','payment-mail-headers'),labels={from:'发件人',to:'收件人',cc:'抄送',date:'日期',subject:'主题'};
      for(const [key,value] of m.headers) headers.append(el('dt',labels[key.toLowerCase()] || key),el('dd',value));
      const body=el('section','','payment-mail-body'),choice=el('select'),rows=el('ol'),stateLabel=el('output');
      choice.setAttribute('aria-label','邮件正文版本');rows.setAttribute('aria-label','原始邮件正文');
      for(const b of m.bodies) choice.add(new Option(b.name,b.part));
      const initial=(citation && m.bodies.find(b=>b.part===citation.part)) || m.bodies.find(b=>b.excerpt) || m.bodies[0];
      if(initial) choice.value=initial.part;
      const prev=action('上一段',()=>load(start-40),'plain'),next=action('下一段',()=>load(start+40),'plain');
      const paging=box('payment-mail-paging',prev,stateLabel,next);
      let start=1,seq=0;
      async function load(first) {
        const request=++seq;picker?.reset();prev.disabled=next.disabled=true;rows.replaceChildren();stateLabel.textContent='读取中…';
        try {
          const result=await api(url({part:choice.value,line:first}));
          if(!valid() || request!==seq) return;
          const p=result.passage;start=p.first;rows.start=start;
          const pointed=citation && choice.value===citation.part && citation.line>=start && citation.line<start+p.lines.length;
          if(pointed && (p.text_sha256!==citation.text_sha256 || p.lines[citation.line-start]!==citation.quote))
            throw Error('邮件原行与财务引用的原文不符。');
          rows.replaceChildren(...p.lines.map((quote,i)=>{
            const row=el('li'),line=start+i;row.dataset.mailLine=line;
            if(picker) picker.lineChoice(row,choice.value,line,quote);else row.textContent=quote;
            if(pointed && line===citation.line) row.setAttribute('aria-current','true');
            return row;
          }));
          if(pointed) {
            const row=rows.querySelector('[aria-current="true"]');
            rows.scrollTop+=row.getBoundingClientRect().top-rows.getBoundingClientRect().top-12;
          }
          stateLabel.textContent=p.total?'第 '+start+'–'+(start+p.lines.length-1)+' 行 / '+p.total+' 行':'正文为空';
          prev.disabled=start===1;next.disabled=start+p.lines.length>p.total;
        } catch(error) {
          if(valid() && request===seq) stateLabel.replaceChildren(el('span',error.message),action('重新读取',()=>load(first),'text-button'));
        }
      }
      choice.onchange=()=>load(1);
      if(m.bodies.length) {
        body.append(m.bodies.length>1?choice:el('h3',m.bodies[0].name),rows,paging);
        if(picker) body.append(picker.controls);
      }
      const list=el('ul','','payment-mail-members');
      for(const a of m.attachments) {
        const row=el('li'),label='第 '+a.part+' 项 · '+a.name;
        row.dataset.part=a.part;
        if(a.doc) {
          const target=url({attachment:a.part});
          row.append(link(label,target,'source-jump'),el('small',fileSize(a.size)));
        } else row.append(el('span',label),el('small','本次未沿用'));
        if(a.part===source.part) {row.classList.add('selected');row.append(el('small','当前附件'));}
        list.append(row);
      }
      const raw=link('下载原始邮件',url({download:1}),'source-jump');raw.download=m.name;
      host.replaceChildren(headers,body,el('h3','邮件附件'),list,raw);
      if(initial) await load(citation?.line || initial.excerpt?.[0] || 1);
    } catch(error) {
      if(valid()) host.replaceChildren(el('p',error.message),action('重新核对',()=>open(id,rev,source,options),'text-button'));
    }
  }
  document.getElementById('payment-mail-dialog').addEventListener('close',event=>{if(!event.target.open) epoch++;});
  return {isMail,preview,intake,locationLabel,button,rule,open};
})();
