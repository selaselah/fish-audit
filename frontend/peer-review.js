const PeerReview = {
  pending: null,

  canResolve(detail,pin,first) {
    return pin && !pin.resolved_rev && pin.rev===detail.rev && detail.status==='in_review' && detail.can_review!==false &&
      first?.decision==='escalate' && (!Team.current || first.actor!==Team.session.user?.id);
  },

  findingLink(caseId, rev, finding, separate=false) {
    const params = new URLSearchParams({rev:String(rev),finding:finding.id});
    const original = Team.paperLink(finding.rule+' · '+finding.title,caseId,'source-jump',params);
    if (!separate) return original;
    const tab = link('查看依据',original.href,'source-jump');
    tab.target = '_blank'; tab.rel = 'noopener';
    tab.setAttribute('aria-label',finding.rule+' '+finding.title+'，在新页查看依据');
    return tab;
  },

  panel(detail,bundle) {
    const receipt = bundle.report.peer_review;
    if (receipt) {
      const first = receipt.referral;
      const panel = box('panel peer-panel',el('h3','复核依据'),
        el('p',first.reviewer+' 在 R'+first.rev+' 转交复核'),el('blockquote',first.note));
      const href = Team.paperLink('查看转交底稿 R'+first.rev,detail.id,'source-jump',new URLSearchParams({rev:first.rev}));
      panel.append(href,el('h4','复核人核对的发现'));
      const cited = new Set(receipt.findings);
      for (const f of bundle.report.findings.filter(f=>cited.has(f.id)))
        panel.append(box('line',this.findingLink(detail.id,first.rev,f)));
      const record = fold('签收身份与版本存证',el('p','底稿 SHA-256'),el('code',receipt.source_hash),
        el('p','转交意见 SHA-256'),el('code',receipt.referral_hash));
      if (first.workspace==='local') record.append(el('p','此本机演练使用手填签收姓名。','small'));
      else record.append(el('p','转交账号'),el('code',first.actor),el('p','复核账号'),el('code',receipt.resolution.actor));
      panel.append(record);
      return panel;
    }
    const pin = detail.referrals?.find(row=>row.rev===bundle.rev);
    if (!pin || bundle.report.graph.payment_request) return null;
    const first = detail.decisions.find(row=>row.rev===pin.rev);
    const panel = box('panel peer-panel',el('h3','复核签收'));
    if (pin.resolved_rev) {
      panel.append(Team.paperLink('查看复核签收版 R'+pin.resolved_rev,detail.id,'source-jump',new URLSearchParams({rev:pin.resolved_rev})));
    } else if (!this.canResolve(detail,pin,first)) {
      panel.append(el('p','已转交，等待同企业另一位审计人员复核。','muted'));
    } else {
      panel.append(el('p','核对转交意见与原版发现后，记录复核决定。','muted'),
        action('填写复核意见',()=>this.open(detail,bundle,pin,first),'primary'));
    }
    return panel;
  },

  open(detail,bundle,pin,first) {
    this.pending = {url:Team.cases()+'/'+detail.id+'/peer-review',rev:pin.rev,
      report_hash:pin.report_hash, signoff_hash:pin.signoff_hash};
    $('#peer-form').reset(); $('#peer-error').replaceChildren();
    $('#peer-origin').textContent = detail.title+' · R'+pin.rev+' · '+first.reviewer+' 转交：'+first.note;
    const payment=$('#peer-payment'), request=bundle.report.graph.payment_request;
    this.returnDraft=request?{id:detail.id,rev:pin.rev,basis:pin.report_hash,omitted:new Set()}:null;
    $('#peer-return-items').replaceChildren();$('#peer-return-items').hidden=true;
    payment.hidden=!request;
    payment.replaceChildren();
    if (request) payment.append(PaymentApplication.summary(request));
    $('#peer-decision option[value="approve"]').disabled=PaymentSignoffChecks.decisionContext(bundle,payment,'peer-dialog');
    $('#peer-reviewer').value = Team.reviewerName();
    $('#peer-reviewer').readOnly = !!Team.current;
    const list = $('#peer-findings'); list.replaceChildren();
    const found = bundle.report.findings;
    const row = finding=>{
      const label = el('label','','check-label');
      const input = el('input'); input.type='checkbox'; input.value=finding.id;
      label.append(input,el('span',finding.rule+' · '+finding.title+' · '+statusName(finding.status)));
      return box('peer-finding',label,this.findingLink(detail.id,pin.rev,finding,true));
    };
    const exceptions = found.filter(f=>f.status!=='ok');
    const matching = found.filter(f=>f.status==='ok');
    list.append(...exceptions.map(row));
    if (matching.length && exceptions.length) list.append(fold('相符的程序（'+matching.length+'）',...matching.map(row)));
    else list.append(...matching.map(row));
    $('#peer-dialog').showModal();
  },

  async returnItems() {
    const host=$('#peer-return-items'),draft=this.returnDraft;
    host.hidden=!draft || $('#peer-decision').value!=='return';
    if(host.hidden) return;
    if(!draft.items) {
      if(draft.loading) return;
      draft.loading=true;host.replaceChildren(el('p','正在核对可随退回发送的费用依据…','small'));
      try {
        const data=await api(Team.cases()+'/'+draft.id+'/reports/'+draft.rev+'/peer-return-items?basis='+draft.basis);
        if(data.rev!==draft.rev || data.basis!==draft.basis) throw Error('补件事项与转交底稿版本不符。');
        draft.items=data.items;
      } catch(error) {
        if(this.returnDraft===draft) host.replaceChildren(el('p',error.message,'note'),
          action('重新读取',()=>this.returnItems(),'text-button'),action('只发送整单意见',()=>{
            draft.items=[];this.returnItems();
          },'text-button'));
        return;
      } finally { draft.loading=false; }
      if(this.returnDraft!==draft || $('#peer-decision').value!=='return') return;
    }
    const checked=new Set([...$('#peer-findings').querySelectorAll('input:checked')].map(i=>i.value));
    const items=draft.items.filter(item=>checked.has(item.finding));
    host.replaceChildren(items.length?returnedItems(draft.id,draft.rev,items,{
      included:id=>!draft.omitted.has(id),toggle:(id,on)=>on?draft.omitted.delete(id):draft.omitted.add(id)
    }):el('p','本次将向提单人发送整单退回意见。','small'));
  },

  bind() {
    for(const id of ['#peer-findings','#peer-decision']) $(id).addEventListener('change',()=>this.returnItems());
    $('#peer-form').addEventListener('submit',async event=>{
      event.preventDefault();
      const pending = this.pending;
      if (!pending) return;
      const findings = [...$('#peer-findings').querySelectorAll('input:checked')].map(input=>input.value);
      const error = $('#peer-error'); error.replaceChildren();
      if (!findings.length) { error.textContent='请勾选至少一项已核对的审核发现。'; return; }
      const decision=$('#peer-decision').value,draft=this.returnDraft;
      const shared={};
      if(decision==='return' && draft) {
        if(!draft.items) {error.textContent='请在补件事项读取后核对要发给提单人的内容。';return;}
        shared.return_findings=draft.items.filter(item=>findings.includes(item.finding) && !draft.omitted.has(item.finding)).map(item=>item.finding);
      }
      const submit = $('#peer-submit'); submit.disabled = true;
      try {
        const {url,...pins} = pending;
        const saved = await post(url,{...pins,findings,...shared,decision,
          reviewer:$('#peer-reviewer').value,note:$('#peer-note').value});
        $('#peer-dialog').close(); chooseRevision(saved.rev); state.tab='report'; await refresh();
      } catch (failure) {
        if (failure.paymentSource) {
          showPaymentSourceError(error,failure);
          return;
        }
        if (failure.invoiceHistory || failure.incompleteNumbers) {
          const decision=$('#peer-decision');
          decision.querySelector('option[value=approve]').disabled=true;
          decision.value='';
          showInvoiceReviewConflict(error,failure);
          error.append(action('选择退回补件',()=>{
            $('#peer-decision').value='return'; $('#peer-note').focus();
          },'text-button'));
          return;
        }
        error.textContent = failure.message;
        if (failure.status===409) error.append(' ',action('查看最新底稿',async()=>{
          $('#peer-dialog').close(); chooseRevision(); await refresh();
        },'text-button'));
      } finally { submit.disabled=false; }
    });
  },
};
