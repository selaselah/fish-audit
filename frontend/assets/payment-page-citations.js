// Open the exact original and the issued check in either direction.
const PaymentPageCitations=(()=>{
  const names={expense_line:'发票项目',expense_header:'票面表头',field:'票面字段',page:'整页影像'};
  function priority(use) {
    if(['expense_line','period_line'].includes(use.kind) || ['subject','identity_row','clause','invoice','roster_row'].includes(use.section)) return 0;
    return use.kind==='field' || use.kind==='page'?2:1;
  }

  function openCheck(bundle,group,finding,source) {
    if(state.bundle?.sha256!==bundle.sha256) return;
    const graph=graphIndex(bundle.report.graph),params=PaymentReviewLog.sourceParams(source,bundle.rev,finding.id);
    let fact=source.kind==='field'?graph.facts.get(source.ref):null;
    let original={doc:graph.documents.get(source.doc),page:source.page};
    if(source.expense) {
      original=['delivery_scope_line','fee_acceptance_line','roster_line'].includes(source.kind)?
        PaymentDeliveryScope.locate(bundle,params)?.source:PaymentExpenses.fromRoute(bundle,params);
    } else if(source.kind==='period_line') {
      const held=PaymentInspection.periodLineFromRoute(bundle,params);
      if(!held) return;
      fact=held.fact;original={...original,rawLine:held.line,option:source.label+' · 第 '+held.line+' 行'};
    }
    if(!original) return;
    if(group.kind!=='allocation') PaymentRows.reveal(group.recipients?.length===1?group.recipients[0].row:'');
    if(PaymentChat.openInspection(finding,group.expense,'rules')) PaymentReviewDesk.followCitation(fact,original);
  }

  function location(data, point, group, bundle, findings) {
    const uses=[...point.uses].sort((a,b)=>priority(a)-priority(b));
    const primary=uses.filter(u=>priority(u)===priority(uses[0]));
    const flagged=priorityFindings(primary.map(u=>findings.get(u.finding)))[0];
    const use=primary.find(u=>u.finding===flagged?.id) || primary[0];
    const place={name:data.name,doc:data.doc,page:data.page,line:point.line,worksheet:point.worksheet};
    const original=PaymentReviewLog.sourceLink({...place,...use},bundle.report.case_id,data.source_rev,use.finding);
    const position=PaymentDeliveryScope.cellLocation(point) || (point.line?'第 '+point.line+' 行':'第 '+data.page+' 页');
    const label=use.label || names[use.kind] || '原文';
    original.textContent=position+' · '+label;
    original.setAttribute('aria-label',data.name+'，第 '+data.page+' 页，'+(point.line?position+'，':'')+label);
    const row=el('li','','citation-position');row.append(original);row.dataset.citationRef=use.ref;
    if(point.quote && uses.some(u=>priority(u)<2)) row.append(el('blockquote',point.quote));
    const rules=box('citation-rules');
    const seen=new Set();
    for(const link of uses) {
      const id=link.finding;
      if(seen.has(id)) continue;
      seen.add(id);
      const f=findings.get(id);
      const label=f.rule+' '+f.title+' · '+statusName(f.status);
      const button=action(f.rule+' '+statusName(f.status),()=>openCheck(bundle,group,f,{...place,...link}));
      button.title=label;button.setAttribute('aria-label','查看质检规则 '+label);
      button.dataset.citationFinding=id;button.dataset.state=f.status;rules.append(button);
    }
    row.append(rules);return row;
  }

  function groupView(group,data,bundle,findings,expanded) {
    const direct=group.kind==='allocation', section=el('details','','citation-group');
    section.open=expanded;section.dataset.citationGroup=group.expense || group.kind;
    const heading=el('summary');
    const title=direct?'费用 '+group.number+' · '+group.description:group.kind==='shared'?'收款资料共用检查':'整单检查';
    heading.append(el('strong',title));
    if(direct) heading.append(el('small',group.payee+' · ¥'+PaymentApplication.display(PaymentApplication.cents(group.amount))));
    if(group.recipients) heading.append(el('small',group.recipients.map(r=>r.name).join('、')));
    section.append(heading);
    const main=el('ul'),other=el('ul');
    const points=[...group.sources].sort((a,b)=>(a.line || 0)-(b.line || 0));
    const primary=new Set(points.filter(p=>p.uses.some(u=>priority(u)===0)));
    for(const p of points) {
      const list=primary.size && !primary.has(p)?other:main;
      list.append(location(data,p,group,bundle,findings));
    }
    section.append(main);
    if(other.children.length) {
      const fold=el('details','','citation-support');
      fold.append(el('summary','其他引用 · '+other.children.length+' 处'),other);section.append(fold);
    }
    return section;
  }

  async function show(host,bundle,scope,expense,ref,signal) {
    if(!ref) {host.append(el('p','选择原页后可查看本页引用。','small'));return;}
    const [doc,part]=ref.split('/p'),page=Number(part);
    const url=Team.cases()+'/'+bundle.report.case_id+'/reports/'+bundle.rev+'/documents/'+doc+'/page-citations?'+
      new URLSearchParams({page,basis:bundle.sha256});
    const info=el('p','正在核对本页引用…','citation-summary');info.setAttribute('role','status');host.append(info);
    try {
      const data=await api(url,{signal});
      if(signal.aborted || !host.isConnected || state.bundle?.sha256!==bundle.sha256) return;
      const index=graphIndex(bundle.report.graph);
      if(data.rev!==bundle.rev || data.basis!==bundle.sha256 || data.doc!==doc || data.page!==page ||
          data.page_sha256!==index.nodes.get(ref)?.sha256 || data.source_sha256!==index.documents.get(doc)?.sha256 ||
          data.source_rev!==(bundle.review_log?.rev ?? bundle.rev) ||
          data.source_basis!==(bundle.report.peer_review?.source_hash ?? bundle.sha256)) throw Error('原页与这版底稿的引用不一致。');
      if(!data.groups.length) {info.textContent='本版质检没有可定位到此页的引文。';return;}
      const findings=new Map(bundle.report.findings.map(f=>[f.id,f]));
      const checked=new Set(data.groups.flatMap(g=>g.sources.flatMap(s=>s.uses.map(u=>u.finding))));
      if([...checked].some(id=>!findings.has(id))) throw Error('此页有无法对应到本版质检的引用。');
      info.textContent='整单引用 · R'+data.source_rev+' 第 '+page+' 页 · '+checked.size+' 项检查';
      const active=expense?.key || scope?.member;
      const focused=g=>!!(active?g.expense===active:scope?.expenseLine && g.number===scope.expenseLine);
      const groups=[...data.groups].sort((a,b)=>Number(focused(b))-Number(focused(a)));
      const direct=groups.filter(g=>g.kind==='allocation');
      const hasFocus=groups.some(focused);
      for(const [i,g] of groups.entries()) {
        const expanded=focused(g) || (i===0 && !hasFocus) ||
          (!active && !scope?.expenseLine && g.kind==='allocation' && direct.length<=2);
        host.append(groupView(g,data,bundle,findings,expanded));
      }
    } catch(error) {
      if(signal.aborted || !host.isConnected) return;
      info.textContent=error.message;
      const retry=action('重新核对',()=>{host.replaceChildren();show(host,bundle,scope,expense,ref,signal);},'text-button');
      host.append(retry);
    }
  }
  return {show,openCheck};
})();
