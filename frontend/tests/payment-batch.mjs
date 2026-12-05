import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {controls,login} from './payment-service-period.mjs';
import {inspect,size} from './review-screen.mjs';
import {checkBatchOriginal} from './payment-page-citations.mjs';

const js=JSON.stringify;
const q=selector=>'document.querySelector('+js(selector)+')';

export async function checkBatchAllocations(ctx,fixture,scenario) {
  const initialReturn=scenario==='initial';
  const {root,call,evaluate,wait,scratch}=ctx,{click,fill}=controls(ctx);
  const {request,files,workspace}=fixture,[line]=request.expense_lines;
  const prefix=workspace?'w/'+workspace+'/':'',app=root+'/app#'+prefix;
  const employee=workspace?app:app+'employee/';
  const workpaper=id=>root+(workspace?'/w/'+workspace:'')+'/workpaper/'+id;
  const signedIn=role=>workspace?login(ctx,role,workspace):Promise.resolve();
  const member='payment/expense/2/1';
  async function upload(paths) {
    const {root:dom}=await call('DOM.getDocument');
    const {nodeId}=await call('DOM.querySelector',{nodeId:dom.nodeId,selector:'#upload-files'});
    await call('DOM.setFileInputFiles',{nodeId,files:paths});
  }
  async function designate(index,kind,target) {
    if(!await evaluate(q('#attachment-use-editor')+'.open')) await click('#attachment-use-editor > summary');
    await wait(q('#attachment-use-file')+'.options.length>'+index,'附件用途中的原件选项');
    const value=await evaluate(q('#attachment-use-file')+'.options['+index+'].value');
    await fill('#attachment-use-file',value);await fill('#attachment-use-kind',kind);
    await fill('#attachment-use-scope','specific');await click('#attachment-use-targets '+target);
  }
  assert.ok(!['8000','8010'].includes(new URL(root).port));
  await size(ctx,1440);
  await signedIn('employee');
  await call('Page.navigate',{url:employee+'apply'});
  await fill('#upload-title',initialReturn?'合成现场服务费 · 两笔分配补件':'合成现场服务批量付款');await fill('#upload-department','运营');
  await fill('#payment-payer',request.payer);await fill('#payment-total',request.total);
  await fill('.batch-line-head [data-batch-field=description]',line.description);
  await fill('.batch-line-head [data-batch-field=amount]',line.amount);
  assert.equal(await evaluate(q('.batch-member [data-batch-field=amount]')+'.value'),line.amount);
  for(const [i,part] of line.allocations.entries()) {
    if(i) await click('[data-add-allocation]');
    for(const [key,value] of Object.entries(part)) await fill('.batch-member:nth-child('+(i+1)+') [data-batch-field='+key+']',value);
    assert.equal(await evaluate(q('#payment-entry-type')+'.textContent'),i?'批量付款':'通用付款');
  }
  if(scenario==='supplier') {
    await writeFile(join(scratch,'release-allocations'),'');
    const {checkSupplierAcceptance}=await import('./supplier-acceptance.mjs');
    await checkSupplierAcceptance(ctx,fixture,{app,workpaper,signedIn,upload,designate});return;
  }
  if(scenario==='fields') {
    await writeFile(join(scratch,'release-allocations'),'');
    const {checkBatchFields}=await import('./batch-field-history.mjs');
    await checkBatchFields(ctx,fixture,{app,workpaper,signedIn,upload,designate});return;
  }
  if(scenario==='roster') {
    await writeFile(join(scratch,'release-allocations'),'');
    const {checkPaymentRoster}=await import('./payment-roster.mjs');
    await checkPaymentRoster(ctx,fixture,{app,workpaper,signedIn,upload,designate});return;
  }
  if(initialReturn) {
    await writeFile(join(scratch,'release-allocations'),'');
    const {checkInitialReturn}=await import('./payment-initial-return.mjs');
    await checkInitialReturn(ctx,fixture,{app,workpaper,signedIn,upload,designate});return;
  }
  await upload([...files.slice(0,2),fixture.roster]);
  await designate(0,'invoice','[data-use-allocation="1"]');
  await designate(1,'invoice','[data-use-allocation="2"]');
  await fill('.batch-member:nth-child(2) [data-batch-field=name]','待核实的收款人');
  await click('#submit-files');
  await wait(q('#upload-error')+'.textContent.includes("选择当前费用或收款分配")','a renamed payee cannot inherit the invoice');
  await fill('.batch-member:nth-child(2) [data-batch-field=name]',line.allocations[1].name);
  await click('[data-add-allocation]');
  await designate(2,'roster','[data-use-allocation="3"]');
  await click('.batch-member:nth-child(3) [data-remove-allocation]');
  await click('#submit-files');
  await wait(q('#attachment-use-targets button')+'?.textContent.includes("移除的关联") && '+q('#upload-error')+'.textContent.includes("选择当前费用或收款分配")','removed allocation needs a new designation');
  await click('#attachment-use-targets button');
  await click('#attachment-use-targets [data-use-allocation="1"]');await click('#attachment-use-targets [data-use-allocation="2"]');
  assert.equal(await evaluate('document.querySelectorAll("#attachment-use-targets input:checked").length'),2);
  await click('#attachment-use-targets [data-use-expense="1"]:not([data-use-allocation])');
  assert.equal(await evaluate('document.querySelectorAll("#attachment-use-targets input:checked").length'),1);
  assert.equal(await evaluate(q('#upload-error')+'.textContent'),'');
  await inspect(ctx,1440,'#attachment-use-editor','payment-attachment-declaration');
  await size(ctx,390);await inspect(ctx,390,'#attachment-use-editor','payment-attachment-declaration');
  await size(ctx,1440);
  await click('#submit-files');
  await wait('!!state.detail?.id && state.detail.can_review===false','employee submitted');
  const id=await evaluate('state.detail.id');
  await signedIn('auditor');await call('Page.navigate',{url:workpaper(id)+'?run=1'});
  await wait('state.detail?.can_review && '+q('.payment-run select')+'?.getClientRects().length','finance opens the active run');
  const scope='#chat-inspection .quality-scope select';
  await click('#payment-row-nav [data-expense-tab="1"]');
  await wait('Team.route().params.get("run")==="1" && '+q('.payment-run select')+'?.value==="line/1"','follow expense before issue');
  await call('Page.reload',{ignoreCache:true});
  await wait(q('.payment-run select')+'?.value==="line/1"','refresh keeps the pending expense');
  await writeFile(join(scratch,'release-allocations'),'');
  await wait('state.bundle?.rev===1 && Team.route().params.get("expense_line")==="1" && '+q(scope)+'?.value==="line/1"','issued edition at the same expense',30000);
  assert.equal(await evaluate('document.querySelectorAll(".batch-sheet [data-split-key]").length'),2);
  assert.equal(await evaluate(q('#payment-request-type')+'.textContent'),'批量付款');
  const issue=await evaluate('state.bundle.report.findings.find(f=>f.rule==="F09" && f.status==="issue").id');
  const holds='#chat-inspection .signoff-holds';
  await click(holds+' > summary');
  const cited=holds+' .signoff-check-row:has([data-signoff-check="'+issue+'"]) .review-source-link';
  await wait(q(cited)+'?.getClientRects().length','issued invoice discrepancy in whole-payment signoff');
  assert.ok(await evaluate(q(holds+' [data-signoff-check="'+issue+'"]')+'.innerText.includes("超出票面 ¥300.00")'));
  assert.ok(await evaluate(q(holds+' .signoff-scope')+'.innerText.includes('+js(line.allocations[1].name)+')'));
  const target=new URL(await evaluate(q(cited)+'.href'));
  assert.deepEqual(['expense','walkdoc','walkpage','walkline','expense_rule'].map(k=>target.searchParams.get(k)),[member,'d02','2','3',issue]);
  await click(holds+' > summary');
  await click('.batch-sheet [data-split-key="'+member+'"] td:last-child button');
  await wait(q(scope)+'?.value==='+js(member)+' && '+q('.batch-member-focus')+'?.textContent.includes("300.00")','second allocation and its difference');
  assert.deepEqual(await evaluate('[...document.querySelectorAll("#payment-original [data-payment-file]")].map(b=>b.dataset.paymentFile)'),['d02','d03']);
  assert.equal(await evaluate('document.querySelectorAll(".batch-member-focus .expense-status").length'),0);
  const declared='#chat-inspection .declared-review-files';
  await click(declared+' > summary');
  const invoiceFile=declared+' [data-declared-doc="d02"]',rosterFile=declared+' [data-declared-doc="d03"]';
  await wait(q(invoiceFile)+'?.getClientRects().length','verified positions in the chosen allocation');
  const picker='.declared-review-file:has([data-declared-doc="d02"]) select';
  assert.equal(await evaluate(q(picker)+'.selectedOptions[0].textContent'),'本笔分配 · F09 问题 · 第 2 页 3 行');
  assert.ok(await evaluate(q(rosterFile)+'.parentElement.textContent.includes("本笔分配 · F17 相符 · 第 1 页 4 行")'));
  await click(rosterFile);
  await wait(q('#payment-original')+'.dataset.reviewPage==="d03/p1" && '+q('.file-declared-use')+'?.innerText.includes("具名清单") && '+
    q('.citation-summary')+' && !'+q('.citation-summary')+'.innerText.includes("正在核对")','declared roster is readable in the allocation');
  assert.equal(await evaluate('document.querySelectorAll(".page-citations [data-citation-finding^=F09]").length'),0);
  await inspect(ctx,1440,'#payment-original','declared-roster-review','start');
  await click(invoiceFile);
  await wait(q('#payment-original')+'.dataset.reviewPage==="d02/p2" && '+q('#payment-original .original-status')+
    '?.textContent.includes("第 3 行")','the employee assigned invoice opens at the actual amount, on its second page');
  await inspect(ctx,1440,'#payment-original','declared-invoice-second-page','start');
  await fill(picker,'1');await wait(q('#payment-original')+'.dataset.reviewPage==="d02/p1"','finance can inspect the other cited page');
  await fill(picker,'0');await wait(q('#payment-original')+'.dataset.reviewPage==="d02/p2"','return to the actual item row');
  await evaluate(q('.payment-original-scroll')+'.scrollTop=0');
  await wait(q('#payment-original')+'.dataset.reviewPage==="d02/p1"','manual scrolling can still revisit the cover');
  await click(invoiceFile);
  await wait(q('#payment-original')+'.dataset.reviewPage==="d02/p2"','one click recovers the cited row');
  await checkBatchOriginal(ctx,line,member,issue);
  await call('Page.reload',{ignoreCache:true});await wait(q(scope)+'?.value==='+js(member),'refresh keeps the allocation');
  const row='#chat-inspection [data-chat-finding="'+issue+'"]';
  if(!await evaluate(q(row)+'.open')) await click(row+' > summary');
  await wait(q(row+' [data-return-allocation]')+'?.getClientRects().length','return precisely this allocation');
  await inspect(ctx,1440,'#payment-sheet','batch-expense-allocations','start');
  await size(ctx,390);
  if(!await evaluate(q('#payment-chat-drawer')+'.open')) await click('#payment-chat-open');
  await inspect(ctx,390,row,'batch-expense-issue','start');
  await click(row+' [data-return-allocation]');
  await wait(q('#review-dialog')+'.open && '+q('#review-decision input[value=return]')+'.checked','whole-payment return');
  assert.ok(await evaluate(q('#review-return-target')+'.textContent.includes('+js(line.allocations[1].name)+') && '+q('#review-decision input[value=approve]')+'.disabled'));
  if(!workspace) await fill('#reviewer','演练财务');
  await fill('#review-note','请核实乙方的 300 元差额。');await click('#submit-review');
  await wait('state.detail?.decisions.some(s=>s.return_target?.expense==='+js(member)+')','signed return');
  await size(ctx,1440);await signedIn('employee');await call('Page.navigate',{url:app+'reimbursements'});
  await click('#reimbursements [data-returned-payment="'+id+'"]');
  await wait('state.detail?.can_review===false && '+q('#supplement-family .return-target')+'?.textContent.includes('+js(line.allocations[1].name)+')','employee receives the exact issue');
  await click('#supplement-family .panel-head button');await click('#retain-files input[value=d02]');
  await upload(files.slice(2));await designate(2,'invoice','[data-use-allocation="2"]');
  await fill('#supplement-note','补交乙方本次服务发票。');await click('#submit-files');
  await wait('state.detail?.supplement_of?.id==='+js(id),'new employee submission retains its parent');
  const child=await evaluate('state.detail.id');
  await signedIn('auditor');await call('Page.navigate',{url:workpaper(child)});
  await wait('state.bundle?.report?.supplement?.expense_followup?.state==="matched"','finance compares versions',30000);
  const changes=await evaluate('state.bundle.report.supplement.expense_followup');
  const uses=await evaluate('state.bundle.report.graph.payment_request.attachment_uses');
  assert.deepEqual(uses.map(u=>[u.doc,u.kind,u.targets]),[['d01','invoice',[{expense:1,allocation:1}]],
    ['d02','roster',[{expense:1}]],['d03','invoice',[{expense:1,allocation:2}]]]);
  assert.equal(changes.status,'ok');assert.ok(changes.sources[0].quote.includes('2000.00'));
  assert.deepEqual(await evaluate('state.bundle.expense_review.approval_holds'),[]);
  assert.equal(await evaluate(q(holds)),null,'returned evidence was corrected in the newly issued edition');
  console.log('PASS · 费用下两笔分配、逐份标注、原件页引用、问题分配整单退回、沿用原件与财务复查 · '+(workspace?'企业':'本机'));
}
