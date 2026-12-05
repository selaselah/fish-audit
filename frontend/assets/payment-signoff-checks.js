// Finance can record a review while the issued workpaper still requires the whole payment to be returned.
const PaymentSignoffChecks=(()=>{
  function required(bundle) {
    if(!bundle?.expense_review) return [];
    const holds=new Set(bundle.expense_review.approval_holds);
    // F01 and the original recipient-form F07 are also checked independently at both kinds of sign-off.
    return bundle.report.findings.filter(f=>holds.has(f.id) || f.status==='issue' && (f.rule==='F01' || f.rule==='F07'));
  }

  function locationOf(bundle,f) {
    const {expense_lines:lines,groups}=bundle.expense_review;
    const owner=PaymentInspection.findingExpense(bundle,f);
    if(owner) {
      const {group,fee}=owner;
      const line=lines.find(l=>l.allocations.some(a=>a.key===fee.key));
      if(line) return {key:fee.key,owner,label:'费用 '+line.number+' · '+line.description,
        payee:group.name+' · ¥'+PaymentApplication.display(PaymentApplication.cents(fee.amount))};
    }
    const line=lines.find(l=>f.evidence.includes(l.key) && l.checks.includes(f.id));
    if(line) return {key:line.key,line:line.number,label:'费用 '+line.number+' · '+line.description};
    const rows=groups.filter(g=>g.checks.includes(f.id) && f.evidence.includes('payment/recipient/'+g.row));
    if(f.rule!=='F01' && rows.length) {
      return {key:'rows/'+rows.map(r=>r.row).join('/'),row:rows.length===1?rows[0].row:null,
        label:'收款资料 · '+rows.map(r=>r.name).join('、')};
    }
    return {key:'payment',label:'整笔付款'};
  }

  function openFinding(bundle,f) {
    const where=locationOf(bundle,f);
    if(where.owner && f.fee_acceptance?.identity_questions?.length) {
      const rows=bundle.acceptance_sources[f.id].filter(s=>s.section==='identity_row');
      if(rows.length===1) {
        PaymentPageCitations.openCheck(bundle,{kind:'allocation',expense:where.key},f,rows[0]);return true;
      }
    } else if(where.owner && f.status==='issue' && ['F13','F14','F17'].includes(f.rule)) {
      const rows=originals(bundle,f,where);
      const item=f.fee_acceptance?.state==='failed'?rows.filter(s=>s.section==='subject'):rows;
      if(item.length===1) {
        PaymentPageCitations.openCheck(bundle,{kind:'allocation',expense:where.key},f,item[0]);return true;
      }
    }
    if(where.owner) return PaymentChat.openInspection(f,where.key,'rules');
    if(where.row) PaymentRows.reveal(where.row);
    else PaymentRows.selectLine(where.line || 0,true);
    return PaymentChat.openInspection(f,null,'rules');
  }

  function originals(bundle,f,where) {
    if(f.rule==='F17') return (bundle.roster_sources[f.id] || []).filter(s=>s.section==='roster_row');
    if(f.rule==='F13') return bundle.delivery_sources[f.id].filter(s=>s.section==='clause');
    if(f.rule==='F14') return bundle.acceptance_sources[f.id].filter(s=>['subject','result','note','table_issue','table_opinion'].includes(s.section));
    if(f.rule==='F09' && where.owner) {
      const {group,fee}=where.owner;
      const rows=fee.sources.filter(s=>f.evidence.includes(s.doc+'/p'+s.page));
      if(rows.length===1) {
        const s=rows[0],ref='expense-item/'+s.doc+'/p'+s.page+'/l'+s.line;
        const hit=PaymentExpenses.locate(bundle,{...s,expense:fee.key,payrow:group.row,raw_ref:ref,expense_rule:f.id});
        if(hit) return [{...s,name:hit.doc.name,expense:fee.key,payrow:group.row,ref}];
      }
    }
    return [];
  }

  function reason(f,where) {
    if(f.delivery_scope?.state==='excluded') return '合同明确排除本项目';
    if(f.fee_acceptance?.state==='failed') return '本项验收不合格';
    if(f.rule==='F09' && where.owner) return PaymentExpenses.difference(where.owner.fee) || f.title;
    if(f.rule==='F17' && f.roster?.difference) {
      const d=f.roster.difference;
      return (d.startsWith('-')?'低于清单 ¥':'超出清单 ¥')+PaymentApplication.display(PaymentApplication.cents(d.replace(/^-/u,'')));
    }
    const totals={F01:'申请总额与收款合计不符',F07:'费用合计与收款金额不符',F16:'本行金额与分配合计不符'};
    return totals[f.rule] || f.title;
  }

  function list(bundle,checks,separate=false) {
    if(!checks.length) return null;
    const fold=el('details','','signoff-holds'),items=el('ul');
    const summary=el('summary');
    const current=bundle.rev===state.detail.rev && ['ready','in_review'].includes(state.detail.status);
    summary.append(el('span',current?'整单须补件':'出具时须补件'),el('b',checks.length+' 项'));
    if(checks.length===1 && !separate && bundle.expense_review.payment_type==='batch') {
      const check=checks[0],where=locationOf(bundle,check);
      if(where.owner) summary.append(el('small',where.label+' · '+where.owner.group.name+' · '+reason(check,where),'hold-allocation'));
    }
    fold.append(summary,items);
    fold.addEventListener('toggle',()=>{
      if(!fold.open || items.childElementCount) return;
      const groups=new Map(),rev=bundle.review_log?.rev ?? bundle.rev,id=bundle.report.case_id;
      for(const f of checks) {
        const where=locationOf(bundle,f),shared=f.shared_invoice;
        const key=shared?'invoice/'+shared.doc+'/p'+shared.page+'/l'+shared.line:where.key;
        if(!groups.has(key)) {
          const group=el('li'),head=el('div',shared?'共用票面行 · 第 '+shared.page+' 页第 '+shared.line+' 行':where.label,'signoff-scope');
          if(shared) {
            group.dataset.sharedHold=key;
            head.append(el('small',where.owner.group.name+' · 合计超出票面 ¥'+PaymentApplication.display(PaymentApplication.cents(shared.difference))));
          } else if(where.payee) head.append(el('small',where.payee));
          group.append(head);groups.set(key,group);items.append(group);
        }
        const params=new URLSearchParams({rev,walktab:'report',finding:f.id});
        const label=shared?where.label+' · ¥'+PaymentApplication.display(PaymentApplication.cents(where.owner.fee.amount)):reason(f,where);
        const check=Team.paperLink(f.rule+' · '+label,id,'signoff-check',params);
        check.title=f.title;
        check.dataset.signoffCheck=f.id;
        if(separate) {
          check.target='_blank';check.rel='noopener';
          check.setAttribute('aria-label',check.textContent+'，在新标签页查看');
        }
        const reviewed=bundle.review_log?.states[f.id]?.action==='review';
        const row=box('signoff-check-row',check,el('small',reviewed?'已复核':'待复核'));
        const links=originals(bundle,f,where).map(s=>PaymentReviewLog.sourceLink(s,id,rev,f.id,separate));
        if(links.length===1) row.append(links[0]);
        if(links.length>1) {
          const refs=el('details','','signoff-originals');
          refs.append(el('summary','依据原文 · '+links.length+' 处'),...links);row.append(refs);
        }
        groups.get(key).append(row);
      }
    });
    return fold;
  }

  function decisionContext(bundle,holder,dialog) {
    if(!bundle.report.graph.payment_request) return false;
    const checks=required(bundle),pending=PaymentReviewLog.pending(bundle);
    const holds=list(bundle,checks,true);
    if(holds) holder.append(holds);
    if(pending.length) holder.append(PaymentReviewLog.notice(pending,dialog));
    return !!(checks.length || pending.length || PaymentApplication.difference(bundle.report.graph.payment_request)!==0n);
  }
  return {required,openFinding,list,decisionContext};
})();
