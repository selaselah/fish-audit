import assert from 'node:assert/strict';
import {accessibility,browserInput,inspect,size} from './review-screen.mjs';

const q=s=>'document.querySelector('+JSON.stringify(s)+')';
export async function checkDocuments(ctx,cid) {
  const {root,call,evaluate,wait}=ctx,input=browserInput(ctx);
  const task=await (await fetch(root+'/api/cases/'+cid)).json();
  const address=root+'/api/cases/'+cid+'/reports/'+task.rev;
  const saved=await (await fetch(address)).json(),graph=saved.report.graph;
  const units=graph.documents_by_kind.invoice,rows=saved.payment_rows;
  assert.ok(units.length>=2 && rows.length>=2,'multi-invoice and multi-recipient fixture');
  const historyUrl=address+'/chat?thread=payment', history=(await (await fetch(historyUrl)).json()).turns;
  const target=saved.report.findings.find(f=>f.rule==='F03' && rows[1].checks.includes(f.id));
  const card='#chat-inspection [data-chat-finding="'+target.id+'"]';
  for (const width of [1440,390]) {
    await size(ctx,width);
    await call('Page.navigate',{url:root+'/workpaper/'+cid+'?rev='+task.rev});
    await wait(q('#payment-information [data-page-fact]')+'?.getClientRects().length && '+q('#chat-inspect-view')+'?.ariaPressed==="true"','default payment workbench');
    if (width===390) await input.click(q('#payment-chat-open'));
    assert.equal(await evaluate('Number('+q('#chat-inspection [data-queue=all] strong')+'.textContent)'),saved.report.findings.length);
    await input.click(q('#chat-inspection [data-queue=all]'));
    const status=q('#chat-inspection select');
    await evaluate(status+'.value='+JSON.stringify(target.status)+';'+status+'.dispatchEvent(new Event("change"))');
    await input.click(q(card+' > summary'));
    await wait(q(card+' .chat-originals summary')+'?.isConnected','finding directly cites attachments');
    if (width===1440) await inspect(ctx,width,'#case-actions','payment-qc-workbench','start');
    if (width===390) await inspect(ctx,width,'#payment-chat-drawer','payment-qc-drawer','start');
    await input.click(q(card+' .chat-originals summary'));
    const citation=q(card+' .chat-original-link[data-original-ref*="/f"]');
    await wait(citation+'?.getClientRects().length','physical source in the issued check');
    const ref=await evaluate(citation+'.dataset.originalRef'), f=graph.facts.find(v=>v.id===ref);
    assert.ok(rows[1].facts.includes(ref) && target.evidence.includes(ref));
    const permalink=await evaluate(citation+'.href');
    await input.click(citation);
    const located=q('#payment-original')+'?.dataset.reviewFact==='+JSON.stringify(ref)+' && '+
      q('#payment-information [aria-current=true]')+'?.dataset.pageFact==='+JSON.stringify(ref)+' && !'+q('#payment-chat-drawer')+'.open';
    await wait(located,'right-side check opens its exact field and original on the left');
    assert.equal(await evaluate('PaymentRows.scope()?.key'),rows[1].key);
    if (f.source_line?.rects?.length) assert.ok(await evaluate(q('#payment-original svg rect')+'?.isConnected'));
    await call('Page.navigate',{url:permalink});await wait(located,'opening the original citation as a standalone payment workpaper');
    await call('Page.reload',{ignoreCache:true});await wait(located,'original field and highlight survive reload');
    const checks=new Set([...rows[1].checks,...rows[1].terms]);
    const expected=saved.report.findings.filter(item=>checks.has(item.id) && item.evidence.includes(ref)).map(item=>item.id);
    await input.click(q('#payment-information [aria-current=true] .field-checks'));
    await wait(q('.inspection-source')+'?.getClientRects().length','original field opens its cited checks');
    assert.equal(await evaluate('Number('+q('#chat-inspection [data-queue=all] strong')+'.textContent)'),expected.length);
    assert.deepEqual(await evaluate('[...document.querySelectorAll("#chat-inspection [data-chat-finding]")].map(n=>n.dataset.chatFinding).sort()'),expected.sort());
    if (width===1440) await inspect(ctx,width,'#case-actions','payment-field-inspection','start');
    await input.click(q('.inspection-source button'));
    assert.equal(await evaluate('Number('+q('#chat-inspection [data-queue=all] strong')+'.textContent)'),saved.report.findings.length);
    if (width===390) await input.click(q('#chat-dismiss'));
  }
  assert.deepEqual((await (await fetch(historyUrl)).json()).turns,history);
  const url=root+'/app#case/'+cid+'?rev='+task.rev+'&walktab=evidence';
  const invoices=q('#case-panel [data-document-readings]'),select=q('#case-panel .document-detail select');
  await call('Page.navigate',{url});await wait('state.tab==="evidence" && '+invoices+'?.getClientRects().length','document fields');
  assert.ok(await evaluate(q('.application-facts')+'.textContent.includes('+JSON.stringify(graph.payment_request.payer)+')'));
  await input.click(invoices);
  for (const unit of units) {
    const id=JSON.stringify(unit);
    await evaluate(select+'.value='+id+';'+select+'.dispatchEvent(new Event("change"))');
    const actual=await evaluate('[...document.querySelectorAll("[data-invoice-fact]")].map(n=>n.dataset.invoiceFact)');
    const expected=graph.facts.filter(f=>(f.unit || f.doc)===unit && f.field==='total');
    assert.ok(expected.length && expected.every(f=>actual.includes(f.id)));
    assert.ok(actual.every(ref=>graph.facts.some(f=>f.id===ref && (f.unit || f.doc)===unit)));
    const f=expected[0],row='[data-invoice-fact="'+f.id+'"]';
    await input.click(q(row+' button'));
    await wait(q('#attachment-preview')+'?.dataset.preview==='+JSON.stringify(f.id),'exact invoice line in the original');
    assert.equal(new URLSearchParams((await evaluate('location.hash')).split('?')[1]).get('preview'),f.id);
    await call('Page.reload',{ignoreCache:true});
    await wait(invoices+'?.ariaPressed==="true" && '+q('#attachment-preview')+'?.dataset.preview==='+JSON.stringify(f.id),'invoice fields and exact original restored together');
    if (task.status==='ready') {
      await input.click(q(row+' button:last-child'));
      await wait(q('#amend-dialog')+'.open && !'+q('#amend-submit')+'.disabled','actual source image before correction');
      assert.equal(await evaluate(q('#amend-value')+'.value'),f.value);
      assert.equal(await evaluate(q('#amend-field')+'.value'),f.field);
      await input.key('Escape');
    }
  }
  for (const row of rows) {
    await call('Page.navigate',{url:url+'&payrow='+row.key});
    await wait('PaymentRows.scope()?.key==='+JSON.stringify(row.key)+' && '+invoices+'?.getClientRects().length','recipient scope');
    await input.click(invoices);
    const options=await evaluate('[...document.querySelectorAll(".document-detail option")].map(o=>o.value).filter(Boolean)');
    for (const key of options) {
      await evaluate(select+'.value='+JSON.stringify(key)+';'+select+'.dispatchEvent(new Event("change"))');
      const refs=await evaluate('[...document.querySelectorAll("[data-invoice-fact]")].map(n=>n.dataset.invoiceFact)');
      assert.ok(refs.every(ref=>row.facts.includes(ref)),'only this recipient’s cited observations');
    }
  }
  for (const width of [1440,390,320]) {await size(ctx,width);await accessibility(ctx,'付款申请与发票核对 '+width);}
  await call('Page.navigate',{url:root+'/app#apply'});
  await wait(q('#payment-entry')+'?.getClientRects().length','payment intake');
  await evaluate(q('#application-details')+'.open=true');
  const set=(key,value)=>q('[data-application='+key+']')+'.value='+JSON.stringify(value)+';'+q('[data-application='+key+']')+'.dispatchEvent(new Event("input",{bubbles:true}))';
  await evaluate(set('purpose','离线填表走查')+';'+set('period_start','2026-12-02')+';'+set('period_end','2026-12-01'));
  assert.equal(await evaluate(q('[data-application=period_end]')+'.checkValidity()'),false);
  await evaluate(set('period_end','2026-12-03'));
  assert.deepEqual(await evaluate('PaymentApplication.read().application'),{purpose:'离线填表走查',period_start:'2026-12-02',period_end:'2026-12-03'});
  assert.equal((await (await fetch(address)).json()).sha256,saved.sha256);
  console.log('PASS · 从质检定位原页和字段、反查所选付款行的质检、刷新与手机抽屉、两张发票独立核对');
}
