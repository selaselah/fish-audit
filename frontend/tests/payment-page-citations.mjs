import assert from 'node:assert/strict';
import {controls} from './payment-service-period.mjs';
import {inspect,size} from './review-screen.mjs';

const q=s=>'document.querySelector('+JSON.stringify(s)+')';
const tab='#payment-information [data-page-citations]';
const section=key=>'.page-citations [data-citation-group="'+key+'"]';

export async function checkSharedInvoice(ctx,paper,bundle) {
  const {call,evaluate,wait}=ctx,{click}=controls(ctx);
  const [equipment,installation]=bundle.expense_review.groups[0].lines;
  const invoice=installation.sources[0],rule=installation.checks.find(id=>id.startsWith('F09-'));
  const position=section(installation.key)+' [data-citation-ref$="/l'+invoice.line+'"]';
  for(const width of [1440,390]) {
    await size(ctx,width);await call('Page.navigate',{url:paper+'?rev=1'});
    await click(tab);
    await wait(q(position+' a')+'?.getClientRects().length','both expenses are traceable from the invoice');
    assert.equal(await evaluate(q(position+' blockquote')+'.textContent'),invoice.quote);
    assert.ok(!await evaluate(q(section(equipment.key))+'.textContent.includes('+JSON.stringify(invoice.quote)+')'));
    const link=new URL(await evaluate(q(position+' a')+'.href'));
    assert.equal(link.searchParams.get('expense'),installation.key);
    assert.equal(link.searchParams.get('expense_rule'),rule);
    await inspect(ctx,width,tab,'payment-page-citations','center');
    await click(position+' a');
    await wait(q('#page-dialog')+'.open && '+q('#page-content .located blockquote')+'?.textContent==='+JSON.stringify(invoice.quote),'printed row from reverse citation');
    assert.equal(await evaluate(q('#reader-revision')+'.textContent'),'R1');
    await call('Page.navigate',{url:paper+'?rev=1'});await click(tab);
    await click(position+' [data-citation-finding="'+rule+'"]');
    await wait(q('#chat-inspection [data-chat-finding="'+rule+'"]')+'?.open && Team.route().params.get("quality_fee")==='+JSON.stringify(installation.key),'exact allocation and rule card');
    await wait(q('#payment-original .original-status')+'?.textContent.includes("第 '+invoice.line+' 行") && '+q(tab)+'?.getAttribute("aria-pressed")==="true"','source remains highlighted beside the check');
    if(width===390) assert.ok(await evaluate(q('#payment-chat-drawer')+'.open'));
  }
  await size(ctx,1440);await call('Page.navigate',{url:paper+'?rev=1'});await click(tab);
  const next='#payment-original [data-payment-file="d02"]';
  await click(next);await wait(q('.page-citations [data-citation-group]')+' && '+q('#payment-original')+'.dataset.reviewPage==="d02/p1"','replaced invoice with contract citations');
  assert.ok(await evaluate('[...document.querySelectorAll(".page-citations [data-citation-ref]")].every(e=>e.dataset.citationRef.includes("d02/p1"))'));
  await click('#payment-information [data-document-readings]');
}

export async function checkReceiptOriginal(ctx,src,findings) {
  const {wait,evaluate}=ctx,{click}=controls(ctx);
  await click('#payment-original [data-payment-file="'+src.doc+'"]');await click(tab);
  const target=findings.find(f=>f.fee_acceptance.expense===src.expense);
  const group=section(src.expense);
  await wait(q(group)+'?.isConnected','shared acceptance document cites the expense');
  if(!await evaluate(q(group)+'.open')) await click(group+' > summary');
  const row=group+' [data-citation-ref="'+src.ref+'"]';
  assert.equal(await evaluate(q(row+' blockquote')+'.textContent'),src.quote);
  for(const f of findings.filter(f=>f.id!==target.id)) {
    const other=section(f.fee_acceptance.expense);
    assert.ok(!await evaluate('!!'+q(other)+'?.textContent.includes('+JSON.stringify(src.quote)+')'));
  }
  const link=await evaluate(q(row+' a')+'.href');
  assert.equal(new URL(link).searchParams.get('expense_rule'),target.id);
  await click(row+' [data-citation-finding="'+target.id+'"]');
  await wait(q('#chat-inspection [data-chat-finding="'+target.id+'"]')+'?.open && '+q('#payment-original')+
    '.dataset.reviewPage==='+JSON.stringify(src.doc+'/p'+src.page)+' && '+q('#payment-original .original-status')+
    '?.textContent.includes("第 '+src.line+' 行")','expense check keeps the right acceptance document and printed line');
  await click(row+' a');
  await wait(q('#page-dialog')+'?.open && '+q('#page-content .located')+'?.textContent.includes('+JSON.stringify(src.quote)+')','reverse link opens the exact acceptance row');
}

export async function checkBatchOriginal(ctx,line,member,issue) {
  const {evaluate,wait}=ctx,{click}=controls(ctx);
  await click(tab);
  const party=section(member);
  await wait(q(party+' [data-citation-finding="'+issue+'"]')+'?.getClientRects().length','batch invoice linked to the one allocation');
  const groups='.page-citations [data-citation-group^="payment/expense/"]';
  assert.equal(await evaluate('document.querySelectorAll('+JSON.stringify(groups)+').length'),1);
  assert.ok(await evaluate(q(party)+'.textContent.includes('+JSON.stringify(line.allocations[1].name)+')'));
  assert.ok(!await evaluate(q(party)+'.textContent.includes('+JSON.stringify(line.allocations[0].name)+')'));
  await click(party+' [data-citation-finding="'+issue+'"]');
  await wait(q('#chat-inspection [data-chat-finding="'+issue+'"]')+'?.open','batch allocation opens its own amount check');
}
