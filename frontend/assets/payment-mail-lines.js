// A cited line belongs to one issued mail check, one MIME body and optionally one submitted attachment.
const PaymentMailLines=(()=>{
  function locationText(s) {
    const member=s.attachment;
    return s.name+' · '+s.body+'（第 '+s.part+' 项）第 '+s.line+' 行'+(member?' · 第 '+member.part+' 项 '+member.name:'');
  }
  function quotation(text) {
    const quote=el('blockquote',text);
    if(text.length<=240) return quote;
    const chars=Array.from(text),fold=el('details','','mail-long-quote'),summary=el('summary');
    summary.append(el('span',chars.slice(0,96).join('')+'…'),el('small','全文 '+chars.length+' 字'));
    fold.append(summary,quote);return fold;
  }
  function messageOf(bundle,finding) {
    return bundle?.report.graph.payment_mail?.messages.find(m=>finding?.rule==='F15' && m.sha256===finding.mail);
  }
  function refOf(digest,part,line,attachment) {
    return 'mail-line/'+digest+'/b'+part+'/l'+line+(attachment?'/a'+attachment:'');
  }
  async function resolve(bundle,finding,ref) {
    const q=new URLSearchParams({finding:finding.id,basis:bundle.sha256,mail_ref:ref});
    const result=await api(Team.cases()+'/'+bundle.report.case_id+'/reports/'+bundle.rev+'/review-sources?'+q);
    const source=result.sources?.[0];
    if(result.sha256!==bundle.sha256 || result.rev!==bundle.rev || result.finding!==finding.id ||
       result.sources?.length!==1 || source?.ref!==ref || source.kind!=='mail_line' || source.source_sha256!==finding.mail)
      throw Error('邮件引文与当前检查版本不符。');
    return source;
  }
  function checkMessage(citation,m) {
    const body=m.bodies.find(b=>b.part===citation.part),a=citation.attachment;
    const child=a && m.attachments.find(leaf=>leaf.part===a.part);
    if(citation.ref!==refOf(m.sha256,citation.part,citation.line,a?.part) || citation.source_sha256!==m.sha256 ||
       m.name!==citation.name || body?.sha256!==citation.body_sha256 || body.text_sha256!==citation.text_sha256 ||
       body.name!==citation.body || !Number.isInteger(citation.line) || citation.line<1 || citation.line>body.total ||
       (a && (!child?.doc || ['name','doc','sha256','size'].some(k=>child[k]!==a[k]))))
      throw Error('引用的邮件正文或附件与受理原件不符。');
  }
  function show(caseId,rev,s) {
    return PaymentMail.open(caseId,rev,{name:s.name,sha256:s.source_sha256,part:s.attachment?.part},{citation:s});
  }
  async function follow(bundle,p) {
    const route=location.hash,keys=['rev','mail_finding','mail_ref'];
    const finding=bundle?.report.findings.find(f=>f.id===p.get('mail_finding'));
    try {
      if(!messageOf(bundle,finding) || p.get('rev')!==String(bundle.rev) ||
         [...p.keys()].some(k=>!keys.includes(k) || p.getAll(k).length!==1)) throw Error('所选版本没有这项邮件引文。');
      const s=await resolve(bundle,finding,p.get('mail_ref'));
      if(location.hash===route && state.bundle===bundle) await show(bundle.report.case_id,bundle.rev,s);
    } catch(error) {if(location.hash===route) alertText(error);}
  }
  function choose(bundle,finding,accept) {
    const message=messageOf(bundle,finding);
    if(!message || !PaymentReviewLog.writable(bundle)) return;
    PaymentMail.open(bundle.report.case_id,bundle.rev,message,{picker:{bundle,finding,accept}});
  }
  function picker(options,message,dialog,valid) {
    let selected,request=0;
    const member=el('select');member.setAttribute('aria-label','引文关联的附件');
    member.add(new Option('仅引用正文',''));
    for(const a of message.attachments.filter(a=>a.doc && options.finding.scope.includes(a.doc))) member.add(new Option('同时引用第 '+a.part+' 项 · '+a.name,a.part));
    const status=el('small');status.setAttribute('role','status');
    const confirm=action('引用所选原行',async()=>{
      if(!selected || confirm.disabled) return;
      const serial=++request,{part,line,quote}=selected;
      confirm.disabled=true;status.textContent='正在核对原件…';
      try {
        const ref=refOf(message.sha256,part,line,member.value);
        const s=await resolve(options.bundle,options.finding,ref);
        if(!valid() || serial!==request || state.bundle!==options.bundle) return;
        if(s.quote!==quote) throw Error('所选原行已变化，请重新核对。');
        dialog.close();options.accept(s);
      } catch(error) {
        if(valid() && serial===request) {status.textContent=error.message;confirm.disabled=false;}
      }
    },'button');
    confirm.disabled=true;
    const reset=()=>{request++;selected=null;confirm.disabled=true;status.textContent='';};
    member.onchange=()=>{request++;confirm.disabled=!selected;status.textContent='';};
    function lineChoice(row,part,line,quote) {
      if(!quote.trim()) {row.textContent=quote;return;}
      const label=el('label'),input=el('input');input.type='radio';input.name='payment-mail-cited-line';
      input.setAttribute('aria-label','引用第 '+line+' 行');input.onchange=()=>{
        request++;selected={part,line,quote};confirm.disabled=false;status.textContent='';
      };
      label.append(input,el('span',quote));row.append(label);
    }
    return {reset,lineChoice,controls:box('mail-line-controls',member,confirm,status)};
  }
  function returned(caseId,rev,target,editable=false) {
    const panel=el('section','','return-target mail-return');panel.dataset.mailEntry=target.mail_entry;
    panel.append(box('return-target-head',el('strong','需核实的邮件原文'),el('small',target.reviewer)),el('p',target.note));
    for(const s of target.sources) {
      const jump=action(locationText(s),()=>show(caseId,rev,s),'text-button mail-source-link');
      jump.dataset.mailRef=s.ref;
      panel.append(box('return-version',quotation(s.quote),jump));
    }
    if(editable) panel.append(PaymentReturnPoints.replyEditor({seq:target.mail_entry,kind:target.kind}));
    return panel;
  }
  function withReply(caseId,rev,target,reply,documents,currentId,currentRev,selectFile) {
    const panel=returned(caseId,rev,target);
    panel.append(PaymentReturnPoints.employeeAnswer(reply,documents,currentId,currentRev,selectFile));
    return panel;
  }
  function followup(report,rev) {
    const previous=report.supplement,target=previous.mail_followup;
    const reply=previous.point_replies?.find(r=>r.entry===target.mail_entry);
    return withReply(previous.parent,previous.rev,target,reply,report.graph.documents,report.case_id,rev,
      doc=>PaymentReviewDesk.followInspection(null,{doc,page:1}));
  }
  return {locationText,quotation,messageOf,resolve,checkMessage,show,follow,choose,picker,returned,withReply,followup};
})();
