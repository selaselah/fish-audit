import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {controls} from './payment-service-period.mjs';
import {checkVisiblePageTools,inspect,openFeedback,size} from './review-screen.mjs';
import {verifyArchive} from './payment-signoff-holds.mjs';

const js=JSON.stringify;
const q=selector=>'document.querySelector('+js(selector)+')';

export async function checkSupplierAcceptance(ctx,fixture,{app,workpaper,signedIn,upload,designate}) {
  const {root,call,evaluate,wait}=ctx,{click,fill}=controls(ctx),pins={};
  const [service,extra]=fixture.request.expense_lines,[first,second]=service.allocations;
  const fee=n=>'[data-use-expense="'+n+'"]:not([data-use-allocation])';
  const target=(n,i)=>'[data-use-expense="'+n+'"][data-use-allocation="'+i+'"]';
  async function sharedReceipt() {
    await designate(4,'acceptance',fee(1));
    await click('#attachment-use-targets '+fee(2));
  }
  async function finance(id) {
    await signedIn('auditor');
    await call('Page.navigate',{url:workpaper(id)+'?rev=1&quality_tab=rules'});
    await wait('state.bundle?.report.case_id==='+js(id),'finance opens the issued payment',45000);
    return evaluate('state.bundle');
  }
  async function archive(id,name) {
    const bundle=await evaluate('state.bundle');
    pins[name]=[bundle.sha256,bundle.payment_signoff.sha256];
    await verifyArchive(ctx,root+await evaluate('Team.cases()')+'/'+id+'/reports/1/bundle',name,pins[name]);
  }
  await click('#add-batch-expense');
  const line='[data-batch-line]:nth-child(2)';
  for(const field of ['description','amount']) await fill(line+' .batch-line-head [data-batch-field='+field+']',extra[field]);
  for(const [field,value] of Object.entries(extra.allocations[0])) await fill(line+' .batch-member [data-batch-field='+field+']',value);
  await upload(fixture.obscured_receipt?[...fixture.files.slice(0,4),fixture.obscured_receipt]:fixture.files);
  for(const [index,kind] of ['invoice','invoice','contract','contract'].entries()) {
    const payee=index%2+1;
    await designate(index,kind,target(1,payee));
    if(payee===2) await click('#attachment-use-targets '+fee(2));
  }
  await sharedReceipt();await click('#submit-files');
  await wait('state.detail?.id && state.detail.can_review===false','employee submits two fees sharing a receipt');
  let parent=await evaluate('state.detail.id'),bundle=await finance(parent);
  if(fixture.obscured_receipt) {
    const {clarifyReceipt}=await import('./receipt-identity.mjs');
    parent=await clarifyReceipt(ctx,fixture,parent,bundle,{app,signedIn,archive,upload,sharedReceipt});
    bundle=await finance(parent);
    const follow=bundle.report.supplement.expense_followup;
    assert.equal(follow.state,'matched');
    assert.equal(follow.target.sources[0].section,'identity_row');
    assert.ok(follow.target.sources[0].quote.includes('HT-****'));
    assert.ok(follow.sources[0].quote.includes(second.reference) && follow.sources[0].quote.includes('不合格'));
  }
  const checks=bundle.report.findings;
  const [a,b,c]=checks.filter(f=>f.rule==='F14');
  assert.deepEqual(checks.filter(f=>['F09','F13'].includes(f.rule)).map(f=>f.status),Array(6).fill('ok'));
  assert.deepEqual([a,b,c].map(f=>f.fee_acceptance.state),['confirmation','failed','confirmation']);
  assert.deepEqual(bundle.expense_review.approval_holds,[b.id]);
  const holds='#chat-inspection .signoff-holds',summary=await evaluate(q(holds+' .hold-allocation')+'.innerText');
  for(const text of [service.description,second.name,'验收不合格']) assert.ok(summary.includes(text),summary);
  await click(holds+' > summary');await click(holds+' [data-signoff-check="'+b.id+'"]');
  const card='#chat-inspection [data-receipt-finding="'+b.id+'"]';
  const location='fee-acceptance/d05/p1/l6';
  await wait(q('#payment-original')+'.dataset.reviewPage==="d05/p1" && '+q(card)+'?.getClientRects().length','whole-payment hold opens the original receipt and the failed rule');
  assert.ok(await evaluate(q(card)+'.parentElement.firstElementChild==='+q(card)),'the printed result precedes the general rule explanation');
  const originalRow=bundle.acceptance_sources[b.id].find(s=>s.section==='subject');
  assert.equal(originalRow.ref,location);
  const fields=await evaluate(q(card+' .receipt-table-values')+'.innerText');
  for(const text of [second.name,second.reference,'不合格','接口需复验']) assert.ok(fields.includes(text),fields);
  assert.ok(!fields.includes(first.name) && !fields.includes(extra.description));
  const contract=checks.find(f=>f.delivery_scope?.expense===b.fee_acceptance.expense);
  await click(card+' [data-receipt-contract="'+contract.id+'"] > summary');
  const clause=bundle.delivery_sources[contract.id].find(s=>s.section==='clause');
  await wait(q(card+' [data-scope-source="'+clause.ref+'"]')+'?.getClientRects().length','finance can cross-check the applicable service clause');
  assert.equal(clause.doc,'d04');
  await click('#payment-row-nav [data-expense-tab="2"]');
  await click('.batch-sheet [data-split-key="'+c.fee_acceptance.expense+'"] td:last-child button');
  const extraCard='#chat-inspection [data-receipt-finding="'+c.id+'"]';
  await click('#chat-inspection .declared-review-files > summary');
  await click('#chat-inspection [data-declared-doc="d05"]');
  const reverse='.page-citations [data-citation-ref="fee-acceptance/d05/p1/l7"] [data-citation-finding="'+c.id+'"]';
  await click(reverse);await wait(q(extraCard+' .receipt-table-values')+'?.innerText.includes("合格")','the other fee of the same supplier has its own receipt row');
  assert.equal(await evaluate(q(extraCard)+'?.innerText.includes("接口需复验")'),false);
  await click('#payment-row-nav [data-expense-tab="1"]');
  await click('.batch-sheet [data-split-key="'+b.fee_acceptance.expense+'"] td:last-child button');
  await wait(q('#payment-original')+'.dataset.reviewPage==="d05/p1" && '+q(card)+'?.getClientRects().length','the selected transfer opens its failed acceptance directly');
  await inspect(ctx,1440,'#payment-sheet','supplier-acceptance-workbench','start');
  await size(ctx,390);
  if(!await evaluate(q('#payment-chat-drawer')+'.open')) await click('#payment-chat-open');
  await click(card+' [data-scope-source="'+location+'"]');
  const located='#page-dialog[open] .located[data-source-ref="'+location+'"]';
  await wait(q(located)+'?.textContent.includes('+js(originalRow.quote)+')','the mobile reader shows the original failed row');
  await wait(q('#page-dialog .page-image')+'?.naturalWidth>0 && '+q('#page-dialog .source-plane svg rect')+'?.getBoundingClientRect().width>0','the receipt image highlights its printed line');
  await checkVisiblePageTools(ctx,'#page-dialog');
  await inspect(ctx,390,'#page-dialog','supplier-acceptance-original','center');
  await openFeedback(ctx);
  await fill('#walk-text','合成走查，乙方现场服务的复验记载。');await click('#walk-save');
  await wait('!'+q('#walk-dialog')+'.open && '+q('#page-dialog')+'.open','feedback saved over the receipt');
  const note=await evaluate('api(Team.apiPath("/walkthrough")).then(r=>r.notes.find(n=>n.text.includes("乙方现场服务的复验记载")))');
  assert.deepEqual([note.context.raw_ref,note.context.expense,note.context.expense_rule],[location,b.fee_acceptance.expense,b.id]);

  await size(ctx,1440);await finance(parent);await click('#payment-outcome .payment-return');
  const chooser='#review-return-items [data-return-finding="'+b.id+'"]';
  await wait(q(chooser+' input')+'?.checked','only the identified failed acceptance needs supplementing');
  if(!fixture.workspace) await fill('#reviewer','演练财务');
  await fill('#review-note','请补交乙方现场服务费的整改及复验记录。');await click('#submit-review');
  await wait('state.bundle?.payment_signoff?.decision==="return"','whole payment returned');await archive(parent,'acceptance-return');
  await signedIn('employee');await call('Page.navigate',{url:app+'reimbursements'});
  await click('#reimbursements [data-returned-payment="'+parent+'"]');
  await wait('state.detail?.decisions.at(-1)?.return_items?.length===1','employee receives one supplement item');
  const item=await evaluate('state.detail.decisions.at(-1).return_items[0]');
  assert.deepEqual([item.expense_line,item.description,item.payee,item.sources[0].quote],[1,service.description,second.name,originalRow.quote]);
  await click('#supplement-family .panel-head button');
  const source='#return-expense [data-return-finding="'+b.id+'"] .return-source';
  await click(source+' summary');await wait(q(source+' figure img')+'?.naturalWidth>0','employee can see the failed receipt');
  assert.ok(await evaluate(q(source)+'.innerText.includes('+js(originalRow.quote)+')'));
  await click('#retain-files input[value=d05]');await upload([fixture.corrected_receipt]);await sharedReceipt();
  await fill('#supplement-note','保留两家发票和合同，补交含乙方整改结果的复验单。');await click('#submit-files');
  await wait('state.detail?.supplement_of?.id==='+js(parent),'employee submits the corrected original');
  const child=await evaluate('state.detail.id'),corrected=await finance(child);
  assert.deepEqual(corrected.expense_review.approval_holds,[]);
  const [follow]=corrected.report.supplement.return_items_followup.items;
  assert.equal(follow.returned.sources[0].quote,originalRow.quote);
  assert.ok(follow.sources.some(s=>s.doc==='d05' && s.line===7 && s.quote.includes(second.name) && s.quote.includes(service.description) && s.quote.includes(' | 合格 |')));
  assert.deepEqual(corrected.report.findings.filter(f=>f.rule==='F14').map(f=>f.fee_acceptance.state),Array(3).fill('confirmation'));
  assert.ok(await evaluate('PaymentReviewLog.pending(state.bundle).length>0 && !state.bundle.payment_signoff'));
  for(const f of corrected.report.findings.filter(f=>f.status!=='ok')) {
    const entry={key:crypto.randomUUID(),sha256:corrected.sha256,finding:f.id,expected:0,action:'review',note:'演练财务已对照本项原件并核实签认情况。',reviewer:'演练财务'};
    await evaluate('post(Team.cases()+"/"+state.detail.id+"/reports/1/review-log",'+js(entry)+')');
  }
  await call('Page.reload',{ignoreCache:true});await wait('state.bundle?.report.case_id==='+js(child)+' && !PaymentReviewLog.pending(state.bundle).length','other manual checks are recorded');
  await click('#payment-outcome .primary');await click('#review-decision input[value=approve]');
  if(!fixture.workspace) await fill('#reviewer','演练财务');
  await fill('#review-note','乙方现场服务已复验，整单人工复核通过。');await click('#submit-review');
  await wait('state.bundle?.payment_signoff?.decision==="approve" || '+q('#review-error')+'?.textContent','financial sign-off');
  assert.equal(await evaluate('state.bundle?.payment_signoff?.decision || '+q('#review-error')+'.textContent'),'approve');
  await archive(child,'acceptance-approved');
  if(process.env.AUDIT_UI_SHOTS) await writeFile(join(process.env.AUDIT_UI_SHOTS,'acceptance-pins.json'),JSON.stringify(pins));
  await signedIn('employee');await call('Page.navigate',{url:app+(fixture.workspace?'':'employee/')+'case/'+parent});
  await wait('state.detail?.id==='+js(parent)+' && state.detail.can_review===false','employee reopens their original application');
  assert.equal(await evaluate(q('#case-status')+'.textContent'),'已提交补件');
  await click('#supplement-family a[href*="'+child+'"]');
  await wait('state.detail?.id==='+js(child)+' && !state.detail.can_review && state.detail.decisions.at(-1)?.decision==="approve"','employee sees finance sign-off for the whole payment');
  assert.equal(await evaluate(q('#case-status')+'.textContent'),'付款审核通过');
  console.log('PASS · 联合验收单按供应方、合同和费用定位，整单退回、补件复核及人工签收 · '+(fixture.workspace?'企业':'本机'));
}
