import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {controls} from './payment-service-period.mjs';
import {checkVisiblePageTools,inspect,openFeedback,size} from './review-screen.mjs';
import {verifyArchive} from './payment-signoff-holds.mjs';

const js=JSON.stringify;
const q=s=>'document.querySelector('+js(s)+')';

export async function checkBatchFields(ctx,fixture,{app,workpaper,signedIn,upload,designate}) {
  const {root,call,evaluate,wait,scratch}=ctx,{click,fill}=controls(ctx);
  const {workspace,request,files}=fixture;
  const lineOnly=process.argv.includes('--from-expense-line');
  assert.ok(!['8000','8010'].includes(new URL(root).port));
  await fill('#upload-title',process.argv.includes('--shared-invoice')?'合成批量付款 · 两笔现场服务费共用票面行':'合成批量付款 · 同票两项费用');
  for(const [i,line] of request.expense_lines.slice(1).entries()) {
    await click('#add-batch-expense');
    const form='[data-batch-line]:nth-child('+(i+2)+')';
    for(const key of ['description','amount']) await fill(form+' .batch-line-head [data-batch-field='+key+']',line[key]);
    for(const [j,part] of line.allocations.entries()) {
      if(j) await click(form+' [data-add-allocation]');
      for(const [key,value] of Object.entries(part))
        await fill(form+' .batch-member:nth-child('+(j+1)+') [data-batch-field='+key+']',value);
    }
  }
  assert.equal(await evaluate(q('#payment-entry-type')+'.textContent'),'批量付款');
  await upload(files);
  for(const i of [0,1]) {
    await designate(i,'invoice','[data-use-expense="2"][data-use-allocation="'+(i+1)+'"]');
    await click('#attachment-use-targets [data-use-expense="'+(i?3:1)+'"]:not([data-use-allocation])');
  }
  await click('#submit-files');
  await wait('state.detail?.id && state.detail.can_review===false','employee submits the three expenses and both invoices');
  const id=await evaluate('state.detail.id'),paper=workpaper(id);
  await signedIn('auditor');
  const api=root+'/api'+(workspace?'/w/'+workspace:'')+'/cases/'+id+'/reports/';
  const fee='payment/expense/2/1',other='payment/expense/2/2',scope='payment/expense-line/2';
  const split='.batch-sheet [data-split-key="'+fee+'"]';
  const original='#payment-original',modal='#field-history-dialog';
  const dialogScope=key=>q(modal)+'?.dataset.historyScope==='+js(key);
  const close=()=>click(modal+' [aria-label="关闭字段更正记录"]');
  await size(ctx,1440);
  await call('Page.navigate',{url:paper+'?rev=1&expense_line=2&quality_tab=rules'});
  await wait('state.bundle?.rev===1 && PaymentRows.line()?.number===2','second submitted expense in R1');
  const first=await evaluate('state.bundle');
  if(process.argv.includes('--invoice-return') && process.argv.includes('--prior-invoice')) {
    const {checkInvoiceReturn}=await import('./invoice-return.mjs');
    await checkInvoiceReturn(ctx,fixture,first,{id,paper,api,app,signedIn,workpaper,upload,designate});return;
  }
  if(process.argv.includes('--prior-invoice')) {
    const {checkPriorInvoice}=await import('./prior-invoice.mjs');
    await checkPriorInvoice(ctx,fixture,first,{id,paper,api,app,signedIn,workpaper});return;
  }
  if(process.argv.includes('--shared-invoice')) {
    const {checkSharedInvoice}=await import('./shared-invoice.mjs');
    await checkSharedInvoice(ctx,fixture,first,{id,paper,api,app,signedIn});return;
  }
  if(process.argv.includes('--batch-chat-scope')) {
    const {checkScopeChat}=await import('./batch-chat-scope.mjs');
    await checkScopeChat(ctx,fixture,first,{id,paper,api,app,signedIn,upload,designate,workpaper});return;
  }
  const candidate=first.report.graph.facts.find(f=>f.doc==='d02' && f.field==='invoice_id');
  const field='#payment-information [data-page-fact="'+candidate.id+'"]';
  const printed=request.expense_lines[1].allocations[1].invoice_id;
  assert.equal(candidate.value,'0'+printed);
  await verifyArchive(ctx,api+'1/bundle','batch-field-original');
  if(!lineOnly) {
    await click(split+' td:last-child button');
    await wait(q(split)+'?.getAttribute("aria-current")==="true"','second recipient within the second expense');
  }
  await click(original+' [data-payment-file="d02"]');
  await click('#payment-information [data-document-readings]');
  await wait(q(field)+'?.innerText.includes('+js(candidate.value)+')','unresolved reading on the declared original');
  if(!lineOnly) assert.match(await evaluate(q(field)+'.innerText'),/本范围暂无质检引用/);
  await click(field+' .page-field-actions button:last-child');
  await wait(q('#amend-dialog')+'?.open && !'+q('#amend-submit')+'.disabled','actual original loaded for correction');
  if(!workspace) await fill('#amend-reviewer','演练财务');
  const note='核对乙方发票第 1 页第 4 行，发票号码多读一位零。';
  await fill('#amend-value',printed);await fill('#amend-quote','发票号码：'+printed);await fill('#amend-note',note);
  await click('#amend-submit');
  const position='Team.route().params.get("quality_fee")==='+js(lineOnly?null:fee)+' && PaymentRows.line()?.number===2';
  await wait('["queued","running"].includes(state.detail?.status) && '+position,'recalculation retains the allocation');
  await wait(q('.payment-run progress')+'?.getClientRects().length','progress before corrected edition');
  await call('Page.reload',{ignoreCache:true});
  await wait('state.bundle?.rev===1 && '+position+' && '+q('.payment-run progress')+'?.getClientRects().length','reload while recalculating');
  await writeFile(join(scratch,'release-recalculation'),'');
  const restored='state.bundle?.rev===2 && '+position+' && '+q(original)+'.dataset.reviewFact==='+js(candidate.id);
  try {
    await wait(restored,'corrected edition at the original field and the same allocation',18000);
  } catch(error) {
    const seen=await evaluate('({route:Team.route().params.toString(),status:state.detail?.status,issued:state.detail?.rev,shown:state.bundle?.rev,'+
      'pending:!!PaymentFieldHistory.pendingFor(state.detail),line:PaymentRows.line()?.number,source:document.querySelector("#payment-original").dataset.reviewFact})');
    throw new Error(error.message+' '+JSON.stringify(seen),{cause:error});
  }
  await call('Page.reload',{ignoreCache:true});await wait(restored,'corrected original survives reload');
  const second=await evaluate('state.bundle');
  assert.notEqual(second.sha256,first.sha256);
  const record=second.report.graph.facts.find(f=>f.id===candidate.id);
  assert.equal(record.amendment.note,note);assert.equal(record.amendment.source_check.report_hash,first.sha256);
  assert.equal(record.amendment.source_check.original_sha256,candidate.source_sha256);
  assert.equal(record.amendment.source_check.page_sha256,candidate.page_sha256);
  await click('#chat-inspection .field-history-open');await wait(dialogScope(lineOnly?scope:fee),'history at corrected scope');
  const amount=key=>'[data-history-check="F09"][data-history-expense="'+key+'"]';
  await wait(q(amount(fee))+'?.getClientRects().length','matched amount finding');
  assert.ok(!await evaluate(q(amount(other))));
  assert.deepEqual(await evaluate('[...document.querySelectorAll(".field-history-value strong")].map(e=>e.textContent)'),[candidate.value,printed]);
  assert.match(await evaluate(q(amount(fee))+'.textContent'),/费用 2.*现场服务费.*分配 2.*演练乙服务公司/);
  assert.match(await evaluate(q(amount(fee))+'.textContent'),/R1 待补证.*R2 相符/);
  await click('.field-history-scope button');
  await wait(q(amount(other))+'?.getClientRects().length','invoice shared with third expense');
  assert.match(await evaluate(q(amount(other))+'.textContent'),/费用 3.*设备调试费.*分配 1/);
  assert.equal(await evaluate('document.querySelectorAll("[data-history-expense^=\'payment/expense/1/\']").length'),0);
  await click(amount(other)+' summary');
  await wait(q(amount(other))+'.querySelectorAll("a").length>=2','both issued workpapers are linked');
  const jump=await evaluate(q(amount(other))+'.querySelectorAll("a")[1].href');
  await checkVisiblePageTools(ctx,modal);
  await inspect(ctx,1440,amount(other),'batch-field-history','center');
  await size(ctx,390);await checkVisiblePageTools(ctx,modal);
  await inspect(ctx,390,'.field-history-values','batch-field-history','start');await close();
  await size(ctx,1440);
  await call('Page.navigate',{url:jump});
  await wait('PaymentRows.line()?.number===3 && Team.route().params.get("quality_fee")==='+js(other)+' && '+q('#chat-inspection [data-chat-finding^="F09-"][open]')+'?.getClientRects().length','paired finding opens the third expense in R2');
  await click('#payment-row-nav [data-expense-tab="2"]');
  await click('#chat-inspection .field-history-open');await wait(dialogScope(scope),'whole submitted expense history');
  assert.ok(!await evaluate(q(amount(other))));
  await openFeedback(ctx);
  const feedback='演练：核对现场服务费所引用的票号更正。';
  await fill('#walk-text',feedback);await click('#walk-save');
  await wait('!'+q('#walk-dialog')+'.open && '+q(modal)+'.open','feedback returns to the open change history');
  const saved=await evaluate('api(Team.apiPath("/walkthrough")).then(r=>r.notes.find(n=>n.text==='+js(feedback)+').context)');
  assert.deepEqual([saved.case_id,saved.rev,saved.field_history,saved.history_basis,saved.history_scope],
    [id,2,candidate.id,second.sha256,scope]);
  await close();
  await click('#payment-row-nav [data-expense-tab="1"]');
  assert.ok(!await evaluate(q('#chat-inspection .field-history-open')));
  const missing=second.report.findings.find(f=>f.rule==='F13' && f.status==='missing' && f.evidence.includes(other));
  const checkbox='#review-return-items [data-return-finding="'+missing.id+'"] input';
  await click('#payment-outcome .payment-return');
  if(!await evaluate(q('#review-return-items > details')+'.open')) await click('#review-return-items > details > summary');
  await wait(q(checkbox)+'?.getClientRects().length','remaining contract requirement is available for return');
  await click(checkbox);
  if(!workspace) await fill('#reviewer','演练财务');
  await fill('#review-note','请补交乙方设备调试费 800 元的合同交付依据。');await click('#submit-review');
  await wait('state.bundle?.payment_signoff?.decision==="return"','whole payment returned for outstanding evidence');
  const items=await evaluate('state.detail.decisions.at(-1).return_items.map(i=>i.finding)');
  assert.deepEqual(items,[missing.id]);
  const pins=[second.sha256,await evaluate('state.bundle.payment_signoff.sha256')];
  await verifyArchive(ctx,api+'2/bundle','batch-field-corrected',pins);
  await writeFile(join(process.env.AUDIT_UI_SHOTS || scratch,'batch-field-pins.json'),JSON.stringify({original:first.sha256,corrected:pins}));
  const previous=await evaluate('api(Team.cases()+"/'+id+'/reports/1/field-history?"+new URLSearchParams('+js({basis:first.sha256,fact:candidate.id})+'))');
  assert.equal(previous.signoff,null);assert.equal(previous.reading.value,candidate.value);assert.equal(previous.change,null);
  await signedIn('employee');await call('Page.navigate',{url:app+'reimbursements'});
  await click('#reimbursements [data-returned-payment="'+id+'"]');
  await wait('state.detail?.id==='+js(id)+' && state.detail.can_review===false && state.detail.decisions.at(-1)?.return_items?.length===1','employee opens returned allocation');
  const item=await evaluate('state.detail.decisions.at(-1).return_items[0]');
  assert.deepEqual([item.expense_line,item.expense,item.rule,item.payee],[3,other,'F13',request.expense_lines[2].allocations[0].name]);
  console.log('PASS · 批量付款字段核图、跨费用引用和整单退回 · '+(workspace?'企业':'本机'));
}
