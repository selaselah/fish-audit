import assert from 'node:assert/strict';
import {browserInput,inspect,size} from './review-screen.mjs';

export async function checkPaymentEdition(ctx,cid,requested) {
  const {root,call,evaluate,wait}=ctx, {click,key}=browserInput(ctx), q=s=>'document.querySelector('+JSON.stringify(s)+')';
  const api=root+'/api/cases/'+cid, task=await (await fetch(api)).json();
  assert.ok(task.title.startsWith('合成演练 · '));
  const rev=Number(requested || task.rev), {report}=await (await fetch(api+'/reports/'+rev)).json();
  const base=root+'/workpaper/'+cid+'?rev='+rev+'&view=payment-checks&stage=';
  const box='#performance-index[open] .payment-edition-card', selected=f=>box+'[data-edition-finding="'+f.id+'"]';
  const labels={original:'原合同',amended:'补充协议',same_day:'同日待核',pending:'生效待核'};
  const related=report.findings.filter(f=>f.payment_change?.scope_clear);
  assert.ok(related.some(f=>f.rule==='H05'));
  for (const f of related) {
    const c=f.payment_change, card=selected(f), main={original:'original_ref',amended:'revised_ref',same_day:'timing_ref',pending:'effect_ref'}[c.applies];
    await call('Page.navigate',{url:base+f.id});
    await wait(q(card)+'?.getClientRects().length','current edition for '+f.id);
    assert.equal(await evaluate(q(card+' .payment-edition-head strong')+'.textContent'),labels[c.applies]);
    assert.equal(await evaluate(q(card+' > .edition-original')+'.dataset.source'),c[main]);
    assert.equal(await evaluate('Boolean('+q(card+' .edition-date-order')+')'),Boolean(c.recorded_order));
    assert.equal(await evaluate(q(card)+'.querySelectorAll(".edition-seal-notice").length'),c.seal_notices?.length || 0);
    for (const width of [1440,1024,768,390,320]) {
      await size(ctx,width);assert.ok(await evaluate(q(card)+'.scrollWidth<='+q(card)+'.clientWidth+1'));
      if (width===1440 || width===390) await inspect(ctx,width,card,'payment-edition-'+f.id);
    }
    const id=c.paid_ref || c[main], fact=report.graph.facts.find(v=>v.id===id);
    const button=q(card+' [data-source="'+id+'"]');
    await evaluate(button+'.focus()');await key('Enter');
    await wait(q('#page-dialog[open] .located[data-fact="'+id+'"] blockquote')+'?.textContent==='+JSON.stringify(fact.source_line.text),'actual edition source');
    await key('Escape');await wait(q('#performance-index[open] #walk-launch')+'?.getBoundingClientRect().width>0','back to clause');
    await click(q('#walk-launch'));await wait(q('#walk-dialog[open]')+' && !'+q('#walk-save')+'.disabled','recorder');
    await click(q('#walk-pick'));await click(button);
    await wait(q('#walk-excerpt blockquote')+'?.textContent==='+JSON.stringify(fact.source_line.text),'pin selected payment row');
    await wait('(()=>{const r='+button+'.getBoundingClientRect(),sheet='+q('#walk-dialog')+'.getBoundingClientRect();return r.top>=0 && r.bottom<=sheet.top})()','selected row stays above the phone recorder');
    await click(q('#walk-close'));
    for (const notice of c.seal_notices || []) {
      const group=card+' .edition-seal-notice[data-seal-side="'+notice.side+'"]', target=q(group+' [data-source="'+notice.signature_ref+'"]');
      const mark=report.graph.facts.find(f=>f.id===notice.signature_ref), day=report.graph.facts.find(f=>f.id===notice.date_ref);
      assert.equal(await evaluate(target+'.querySelector("strong").textContent'),notice.notation);
      assert.equal(await evaluate(q(group)+'.querySelectorAll("[data-source]").length'),day?2:1);
      if (day) assert.equal(await evaluate(q(group+' [data-source="'+day.id+'"] strong')+'.textContent'),notice.stated_on);
      await click(q('#walk-launch'));await wait(q('#walk-dialog[open]')+' && !'+q('#walk-save')+'.disabled','recorder on negative signing column');
      await click(q('#walk-pick'));await click(target);
      await wait(q('#walk-excerpt blockquote')+'?.textContent==='+JSON.stringify(mark.quote),'feedback on this exact signing column');
      await wait('(()=>{const r='+target+'.getBoundingClientRect();return r.top>=0 && r.bottom<='+q('#walk-dialog')+'.getBoundingClientRect().top})()','signing column stays above recorder');
      await click(q('#walk-close'));
      const draft=q(group+' .edition-seal-draft'), editable=task.rev===rev && task.status==='ready' && task.can_review!==false;
      assert.equal(await evaluate('Boolean('+draft+')'),editable);
      const anchor='amendment-seal-'+f.id+'-'+notice.side, context=control=>evaluate('import("/assets/walkthrough-context.js").then(m=>m.captureContext('+q('#performance-index')+','+control+'))');
      const noticeContext=await context(q(group));assert.equal(noticeContext.anchor,anchor);assert.equal(noticeContext.params.stage,f.id);
      if (editable) {
        const position=await context(draft);
        assert.equal(position.anchor,anchor);assert.deepEqual(position.params,{view:'payment-checks',stage:f.id});
        await click(draft);await wait(q('#review-dialog[open]')+' && '+q('#review-decision input:checked')+'?.value==="return"','return draft, awaiting human decision');
        const value=await evaluate(q('#review-note')+'.value');
        assert.ok(value.includes('R'+rev+' '+f.id) && value.includes('签署记录'));
        for (const basis of [mark,day].filter(Boolean)) assert.ok(value.includes('《'+basis.name+'》第 '+basis.page+' 页第 '+basis.source_line.number+' 行“'+basis.quote+'”'));
        await key('Escape');await wait('!'+q('#review-dialog')+'.open','dismiss draft');
        const after=await (await fetch(api)).json();assert.deepEqual([after.status,after.rev,after.decisions],[task.status,task.rev,task.decisions]);
      }
    }
    const others=related.filter(v=>v.rule==='H05' && f.rule==='H05' && v.id!==f.id && v.stage.clause_ref===f.stage.clause_ref);
    if (others.length) {
      const other=others[0], control=q(card+' [data-edition-receipt="'+other.id+'"]');
      await evaluate(control+'.focus()');await key('Enter');
      await wait(q(selected(other)+' .edition-receipt[aria-pressed=true]')+'===document.activeElement','switch between same-stage receipts by keyboard');
      assert.equal(await evaluate(q(selected(other)+' [data-edition-field=paid_ref]')+'.dataset.source'),other.payment_change.paid_ref);
      assert.notEqual(c.paid_ref,other.payment_change.paid_ref);
    }
    const edits=['r.graph.edges=r.graph.edges.filter(e=>e.type!=="payment_amendment_basis")','r.calls.expert.input.procedures=[]','delete r.calls.pages'];
    if (c.recorded_order) edits.push('f.payment_change.recorded_order.days+=1;r.calls.expert.input.procedures.find(p=>p.rule===f.rule && p.payment_change?.paid_ref===f.payment_change.paid_ref).payment_change.recorded_order.days+=1');
    if (c.seal_notices?.some(n=>n.date_ref)) edits.push('r.graph.edges=r.graph.edges.filter(e=>e.type!=="compares_amendment_seal_date")');
    if (c.seal_notices?.length) edits.push('const p=r.calls.expert.input.procedures.find(p=>p.rule===f.rule && p.observation===f.detail);p.payment_change.seal_notices[0].signature_ref=f.payment_change.seal_notices[0].signature_ref=f.payment_change.effect_ref');
    for (const edit of edits) {
      const valid=await evaluate('(()=>{const r=structuredClone(state.bundle.report),f=r.findings.find(f=>f.id==='+JSON.stringify(f.id)+');'+edit+';return Boolean(PaymentEditionReview.bind(r,f))})()');
      assert.equal(valid,false);
    }
  }
  const unrelated=report.findings.find(f=>f.rule==='H04' && !f.payment_change);
  if (unrelated) {
    await call('Page.navigate',{url:base+unrelated.id});await wait(q('#performance-index[open] .scope-check[aria-pressed=true]')+'?.dataset.check==='+JSON.stringify(unrelated.id),'other installment');
    assert.equal(await evaluate('!!'+q(box)),false);
  }
  const payment=related.findLast(f=>f.rule==='H05'), phase=related.find(f=>f.rule==='H04' && f.stage.clause_ref===payment.stage.clause_ref);
  assert.ok(phase);
  await size(ctx,1440);await call('Page.navigate',{url:root+'/workpaper/'+cid+'?rev='+rev});
  const details=q('.paper-procedure-details'), stage=q('[data-phase-choice="'+phase.id+'"]');
  await wait('Boolean('+stage+')','issued installment overview');
  if (await evaluate('Boolean('+details+' && !'+details+'.open)')) await click(q('.paper-procedure-details > summary'));
  await click(stage);
  const field=q('.phase-evidence .proof-edition[data-edition-finding="'+payment.id+'"] [data-edition-field]');
  await wait(field+'?.getClientRects().length','applicable clause on the installment itself');
  const id=await evaluate(field+'.dataset.source'), fact=report.graph.facts.find(v=>v.id===id);
  assert.equal(id,payment.payment_change[await evaluate(field+'.dataset.editionField')]);
  await click(q('#walk-launch'));await wait(q('#walk-dialog[open]')+' && !'+q('#walk-save')+'.disabled','recorder on the installment');
  await click(q('#walk-pick'));await click(field);
  await wait(q('#walk-excerpt blockquote')+'?.textContent==='+JSON.stringify(fact.source_line.text),'phase feedback uses the original clause');
  await click(q('#walk-close'));
  await evaluate(field+'.focus()');await key('Enter');
  await wait(q('#page-dialog[open] .located[data-fact="'+id+'"] blockquote')+'?.textContent==='+JSON.stringify(fact.source_line.text),'phase clause opens the same original');
  console.log('PASS R'+rev,related.length,'issued clause selections, linked originals, scoped feedback and responsive controls');
}
