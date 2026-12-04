import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {controls,login} from './payment-service-period.mjs';
import {inspect,size} from './review-screen.mjs';
import {checkBatchOriginal} from './payment-page-citations.mjs';

const js=JSON.stringify;
const q=selector=>'document.querySelector('+js(selector)+')';

export async function checkBatchAllocations(ctx,fixture) {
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
  assert.ok(!['8000','8010'].includes(new URL(root).port));
  await size(ctx,1440);
  await signedIn('employee');
  await call('Page.navigate',{url:employee+'apply'});
  await fill('#upload-title','合成现场服务批量付款');await fill('#upload-department','运营');
  await fill('#payment-payer',request.payer);await fill('#payment-total',request.total);
  await fill('.batch-line-head [data-batch-field=description]',line.description);
  await fill('.batch-line-head [data-batch-field=amount]',line.amount);
  assert.equal(await evaluate(q('.batch-member [data-batch-field=amount]')+'.value'),line.amount);
  for(const [i,part] of line.allocations.entries()) {
    if(i) await click('[data-add-allocation]');
    for(const [key,value] of Object.entries(part)) await fill('.batch-member:nth-child('+(i+1)+') [data-batch-field='+key+']',value);
    assert.equal(await evaluate(q('#payment-entry-type')+'.textContent'),i?'批量付款':'通用付款');
  }
  await upload(files.slice(0,2));await click('#submit-files');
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
  await click('.batch-sheet [data-split-key="'+member+'"] td:last-child button');
  await wait(q(scope)+'?.value==='+js(member)+' && '+q('.batch-member-focus')+'?.textContent.includes("300.00")','second allocation and its difference');
  assert.deepEqual(await evaluate('[...document.querySelectorAll("#payment-original [data-payment-file]")].map(b=>b.dataset.paymentFile)'),['d02']);
  assert.equal(await evaluate('document.querySelectorAll(".batch-member-focus .expense-status").length'),0);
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
  await upload(files.slice(2));await fill('#supplement-note','补交乙方本次服务发票。');await click('#submit-files');
  await wait('state.detail?.supplement_of?.id==='+js(id),'new employee submission retains its parent');
  const child=await evaluate('state.detail.id');
  await signedIn('auditor');await call('Page.navigate',{url:workpaper(child)});
  await wait('state.bundle?.report?.supplement?.expense_followup?.state==="matched"','finance compares versions',30000);
  const changes=await evaluate('state.bundle.report.supplement.expense_followup');
  assert.equal(changes.status,'ok');assert.ok(changes.sources[0].quote.includes('2000.00'));
  assert.deepEqual(await evaluate('state.bundle.expense_review.approval_holds'),[]);
  console.log('PASS · 费用下两笔分配、执行进度、仅引用乙方原票、整单退回补件及财务复查 · '+(workspace?'企业':'本机'));
}
