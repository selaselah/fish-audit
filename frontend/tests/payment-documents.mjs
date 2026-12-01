import assert from 'node:assert/strict';
import {accessibility,browserInput,size} from './review-screen.mjs';

const q=s=>'document.querySelector('+JSON.stringify(s)+')';
export async function checkDocuments(ctx,cid) {
  const {root,call,evaluate,wait}=ctx,input=browserInput(ctx);
  const task=await (await fetch(root+'/api/cases/'+cid)).json();
  const address=root+'/api/cases/'+cid+'/reports/'+task.rev;
  const saved=await (await fetch(address)).json(),graph=saved.report.graph;
  const units=graph.documents_by_kind.invoice,rows=saved.payment_rows;
  assert.ok(units.length>=2 && rows.length>=2,'multi-invoice and multi-recipient fixture');
  const url=root+'/app#case/'+cid+'?rev='+task.rev+'&walktab=evidence';
  const invoices=q('.document-views button:last-child'),select=q('.document-detail select');
  await call('Page.navigate',{url});await wait(invoices+'?.getClientRects().length','document fields');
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
  console.log('PASS · 两张发票分开、跨付款行无串引、原页定位与更正预览、申请期间校验及移动端');
}
