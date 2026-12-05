// A question keeps the workpaper, expense or original it was asked about.
const PaymentChatScope=(()=>{
  const money=n=>'¥'+PaymentApplication.display(PaymentApplication.cents(n));
  function amount(label,value) {return box('',el('dt',label),el('dd',money(value)));}
  function locate(bundle,key) {
    if(!key || !bundle?.report.graph.payment_request?.expense_lines) return null;
    if(key==='payment/request') return {whole:true,label:'整笔付款'};
    if(key.startsWith('document/')) {
      const doc=bundle.report.graph.documents.find(d=>'document/'+d.id===key);
      return doc?{doc,label:doc.name+' · 整单内引用'}:null;
    }
    for(const line of bundle.expense_review.expense_lines) {
      const label='费用 '+line.number+' · '+line.description;
      if(line.key===key) return {line,label};
      const index=line.allocations.findIndex(a=>a.key===key);
      if(index>=0) return {line,part:line.allocations[index],label:label+' / 分配 '+(index+1)+' · '+line.allocations[index].name};
    }
    return null;
  }
  function sync(ctx) {
    const bar=$('#chat-ask-range'),select=$('#chat-ask-scope');
    bar.hidden=!ctx?.bundle?.report.graph.payment_request?.expense_lines;
    if(bar.hidden) return;
    const line=PaymentRows.line(),member=PaymentRows.documentScope()?.member;
    const doc=ctx.index?.documents.get(($('#payment-original').dataset.reviewPage || '').split('/')[0]);
    const position=member || line?.key || 'payment/request',source=doc?'document/'+doc.id:'';
    if(ctx.askPosition===position && ctx.askSource===source) return;
    const keep=ctx.askPosition!==position?position:select.value.startsWith('document/')?source || position:select.value;
    const options=[new Option('整笔付款','payment/request')];
    if(line) options.push(new Option('费用 '+line.number+' · '+line.description,line.key));
    const part=line?.allocations.find(a=>a.key===member);
    if(part) options.push(new Option('本笔分配 · '+part.name+' · '+money(part.amount),member));
    if(doc) options.push(new Option('附件 · '+doc.name+'（整单）',source));
    select.replaceChildren(...options);
    select.value=options.some(o=>o.value===keep)?keep:position;
    ctx.askPosition=position;ctx.askSource=source;
  }
  function selected(ctx) {
    sync(ctx);
    return !$('#chat-ask-range').hidden?$('#chat-ask-scope').value:'';
  }
  function returnButton(ctx,finding) {
    const owner=PaymentInspection.findingExpense(ctx.bundle,finding);
    if(!owner || finding.status==='ok' || state.bundle!==ctx.bundle || !canReviewCurrentPaper()) return null;
    const button=action('拟退回补件',()=>draftSupplement('',finding,null,ctx.bundle),'text-button');
    button.dataset.chatReturn=finding.id;
    button.setAttribute('aria-label','拟整单退回补件 · '+owner.fee.description+' · '+owner.group.name);
    return button;
  }
  function invoiceReturn(ctx,finding,place) {
    if(!ctx.bundle.expense_review?.invoice_returns || state.bundle!==ctx.bundle || !canReviewCurrentPaper() ||
       !finding.invoice_lookup?.candidates.some(c=>c.comparison==='same' || c.comparison==='uncertain')) return null;
    if(place===undefined) {
      const key=ctx.queue?.source?.expense || ctx.queue?.expense || PaymentRows.documentScope()?.member || PaymentRows.line()?.key;
      place=locate(ctx.bundle,key);
    }
    const parts=finding.evidence.filter(ref=>ref.startsWith('payment/expense/')).map(ref=>locate(ctx.bundle,ref)).filter(p=>{
      if(!p?.part || place?.part && place.part.key!==p.part.key || place?.line && place.line.key!==p.line.key) return false;
      if(place?.doc) return ctx.bundle.report.findings.some(f=>f.rule==='F08' && f.status==='ok' && f.evidence.includes(p.part.key) &&
        finding.invoice_lookup.number?.facts.some(id=>f.evidence.includes(id) && ctx.index.facts.get(id)?.doc===place.doc.id));
      return place || !ctx.row || p.part.row===ctx.row.key;
    });
    if(!parts.length) return null;
    const actions=parts.map(({part,line})=>{
      const label=line.description+' · '+part.name+' · '+money(part.amount);
      const button=action(parts.length===1?'将这笔列入补件':label,()=>draftSupplement('',finding,null,ctx.bundle,part.key),'text-button');
      button.dataset.invoiceReturn=part.key;button.setAttribute('aria-label','拟整单退回补件 · '+label);
      return button;
    });
    if(actions.length===1) return actions[0];
    const list=el('details','','invoice-return-choices');
    list.append(el('summary','选择需补件的分配 · '+actions.length+' 笔'),...actions);
    return list;
  }
  function sharedAnswer(ctx,finding,place) {
    const panel=PaymentExpenses.sharedInvoice(ctx,finding,place.part?.key || null);
    if(panel) {
      const draft=returnButton(ctx,finding);
      if(draft) panel.append(draft);
    }
    return panel;
  }
  function card(ctx,answer,place) {
    const card=box('chat-answer scoped-chat-card');
    if(answer.kind==='summary') {
      if(place.whole) return null;
      card.append(el('strong',place.line && !place.part?'费用审核结论':'已归档的相关检查'));
      if(place.line && !place.part) card.append(el('p',({pass:'相符',review:'待核验',reject:'发现问题'})[place.line.result.verdict]));
      card.append(el('small',Object.entries({issue:'问题',risk:'风险',missing:'待补证',ok:'相符'}).map(([k,n])=>n+' '+(answer.counts?.[k] || 0)).join(' · ')));
      return card;
    }
    if(!['invoice_items','payment'].includes(answer.kind)) return null;
    const original=answer.kind==='invoice_items';
    card.append(el('strong',original?'票面项目与本次分配':'提单中的收款分配','scoped-chat-title'));
    if(!original && place.whole) card.append(el('small','整单申报 '+money(ctx.bundle.report.graph.payment_request.total)));
    if(!original && place.line && !place.part) card.append(el('small','本费用申报 '+money(place.line.amount)));
    const records=[],sharedRows=new Set();
    let represented=0;
    for(const [i,item] of (answer.items || []).entries()) {
      const entry=locate(ctx.bundle,item.key),owner=PaymentInspection.expense(ctx.bundle,item.key);
      if(!owner || !entry?.part || place.part && entry.part.key!==place.part.key || place.line && entry.line.key!==place.line.key) continue;
      const {line,part}=entry;
      const heading=box('scoped-chat-heading',el('span','费用 '+line.number),el('strong',line.description));
      const amounts=el('dl','','scoped-chat-amounts');amounts.append(amount('申报金额',part.amount));
      const record=box('scoped-chat-item',heading,el('small',part.name,'scoped-chat-payee'),amounts);
      if(original) {
        const finding=ctx.findings.get(answer.findings[i]),s=item.source,fee=owner.fee;
        const page=ctx.index.nodes.get(s.doc+'/p'+s.page),doc=ctx.index.documents.get(s.doc);
        const printed=fee.sources.find(r=>r.doc===s.doc && r.page===s.page && r.line===s.line && r.quote===s.quote);
        if(!printed || finding?.rule!=='F09' || !fee.checks.includes(finding.id) || !finding.evidence.includes(page?.id) ||
           s.expense!==part.key || doc?.sha256!==s.source_sha256 || page?.sha256!==s.page_sha256 || place.doc && doc.id!==place.doc.id ||
           (finding.shared_invoice?finding.shared_invoice.invoice_amount!==item.shared_invoice?.invoice_amount:
             fee.comparison?.invoice_amount!==item.invoice_amount)) continue;
        if(finding.shared_invoice) {
          const panel=sharedAnswer(ctx,finding,place);
          if(!panel || panel.dataset.sharedInvoice!==s.doc+'/p'+s.page+'/l'+s.line) continue;
          represented++;
          if(sharedRows.has(panel.dataset.sharedInvoice)) continue;
          sharedRows.add(panel.dataset.sharedInvoice);
          records.push(panel);continue;
        }
        const rule=Team.paperLink('',ctx.id,'scoped-chat-rule',new URLSearchParams({
          rev:ctx.rev,payrow:owner.group.row,walktab:'report',finding:finding.id}));
        rule.setAttribute('aria-label','查看费用 '+line.number+' · '+part.name+'的金额检查 '+finding.id);
        const badge=tag(finding.status);badge.append(glyph('chevron-right'));rule.append(badge);heading.append(rule);
        amounts.append(amount('票面金额',fee.comparison.invoice_amount));
        const difference=PaymentExpenses.difference(fee);
        if(difference) record.append(el('strong',difference,'expense-difference'));
        const link=PaymentReviewLog.sourceLink(s,ctx.id,ctx.rev,finding.id);
        link.setAttribute('aria-label',link.textContent);link.textContent='看原件 · 第 '+s.page+' 页 '+s.line+' 行';
        const excerpt=el('details','','scoped-chat-excerpt');excerpt.append(el('summary','引文'),el('blockquote',printed.quote));
        const sources=box('scoped-chat-sources',link,excerpt),draft=returnButton(ctx,finding);
        if(draft) sources.append(draft);
        record.append(sources);
      }
      record.dataset.answerAllocation=part.key;records.push(record);represented++;
    }
    if(!records.length) card.append(el('p','这版底稿无法定位所选记录。'));
    else {
      if(answer.available>represented) card.append(el('small','本次列出 '+represented+' 项 · 本范围共 '+answer.available+' 项'));
      card.append(...records.slice(0,3));
      if(records.length>3) {
        const more=el('details');more.append(el('summary','其余 '+(records.length-3)+' 项'),...records.slice(3));card.append(more);
      }
    }
    return card;
  }
  return {locate,sync,selected,card,returnButton,invoiceReturn,sharedAnswer};
})();
