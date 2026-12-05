import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {controls} from './payment-service-period.mjs';
import {checkVisiblePageTools,inspect,size} from './review-screen.mjs';
import {verifyArchive} from './payment-signoff-holds.mjs';

const js=JSON.stringify;
const q=s=>'document.querySelector('+js(s)+')';

export async function checkSharedInvoice(ctx,fixture,first,{id,paper,api,app,signedIn}) {
  const {call,evaluate,wait,scratch}=ctx,{click,fill}=controls(ctx);
  const balanced=process.argv.includes('--balanced');
  const keys=['payment/expense/2/1','payment/expense/2/2'];
  const checks=keys.map(key=>first.report.findings.find(f=>f.rule==='F09' && f.evidence.includes(key)));
  const [one,two]=checks;
  const expected={members:keys,doc:'d02',page:1,line:6,invoice_amount:'2000.00',claimed_total:balanced?'2000.00':'2800.00',difference:balanced?'0.00':'800.00'};
  const card=f=>'#chat-inspection [data-chat-finding="'+f.id+'"][open] [data-shared-invoice="d02/p1/l6"]';
  const group='[data-shared-invoice="d02/p1/l6"]';
  await call('Page.navigate',{url:paper+'?rev=1&payrow=2&walktab=report&finding='+one.id});
  await wait(q('#chat-inspection')+'?.innerText.includes("费用行含税金额")','amount check in the finance sidebar');
  assert.deepEqual(checks.map(f=>f.status),Array(2).fill(balanced?'missing':'issue'));
  for(const f of checks) assert.deepEqual(f.shared_invoice,expected);
  const independent=first.report.findings.filter(f=>f.rule==='F09' && !f.shared_invoice);
  assert.deepEqual(independent.map(f=>f.status),['ok','ok']);
  const holders=first.expense_review.approval_holds;
  assert.deepEqual(checks.filter(f=>holders.includes(f.id)),balanced?[]:checks);
  await wait(q(card(one))+'?.getClientRects().length','first allocation and its shared invoice line');
  assert.match(await evaluate(q(card(one))+'.innerText'),balanced?/合计相符/:/合计超出票面 ¥800.00/);
  if(!balanced) {
    const holds='#chat-inspection .signoff-holds';
    await click(holds+' > summary');
    const heading=holds+' [data-shared-hold="invoice/d02/p1/l6"]';
    await wait(q(heading)+'?.getClientRects().length','one whole-payment hold group for the original line');
    assert.equal(await evaluate(q(heading)+'.querySelectorAll("[data-signoff-check]").length'),2);
    assert.equal((await evaluate(q(heading)+'.innerText')).match(/合计超出票面/gu).length,1);
    await click(holds+' > summary');
  }
  await click(card(one)+' [data-shared-expense="'+keys[1]+'"]');
  await wait(q(card(two))+'?.getClientRects().length','open the other amount finding from the shared invoice');
  assert.equal(await evaluate('PaymentRows.line()?.number'),3,'the second finding also selects the third submitted expense');
  assert.equal(await evaluate(q(card(two)+' [aria-current="true"]')+'.dataset.sharedExpense'),keys[1]);
  const rule='#chat-inspection [data-chat-finding="'+two.id+'"][open]';
  await click(rule+' [data-return-allocation]');
  await wait('state.review?.returnPicker?.ready && '+q('#review-dialog')+'.open','draft a return directly from the second amount check');
  const proposed=await evaluate('[...document.querySelectorAll("#review-return-items input:checked")].map(e=>e.value)');
  assert.deepEqual(proposed,balanced?[two.id]:checks.map(f=>f.id));
  await click('#review-dialog [data-close]');
  await click(card(two)+' [data-expense-source="d02/p1/l6"]');
  await wait(q('#page-dialog')+'.open && state.bundle.rev===1 && Team.route().params.get("walkline")==="6"','original tax-inclusive row for the second allocation');
  assert.equal(await evaluate('Team.route().params.get("expense")'),keys[1]);
  await call('Page.reload',{ignoreCache:true});
  await wait(q('#page-dialog')+'?.open && Team.route().params.get("walkline")==="6" && PaymentRows.line()?.number===3','reopen the same physical row and expense from its original link');
  await click('#page-dialog [data-close]');
  await verifyArchive(ctx,api+'1/bundle','shared-invoice-issued');
  await call('Page.navigate',{url:paper+'?rev=1&expense_line=2&quality_tab=rules'});
  await wait('PaymentRows.line()?.number===2','second submitted fee in the workbench');
  await click('#payment-original [data-payment-file="d02"]');
  await fill('#chat-ask-scope','document/d02');
  await writeFile(join(scratch,'release-chat'),'');
  await fill('#chat-question','这张发票覆盖的全部费用中，哪些分配引用了同一票面行？');
  await wait('!'+q('#chat-send')+'.disabled','chat composer ready');await click('#chat-send');
  const turn='#chat-turns [data-ask-scope="document/d02"]',answer=turn+' '+group;
  await wait(q(answer)+'?.isConnected','the original is represented once in the conversation');
  await click('#chat-history-view');
  assert.equal(await evaluate(q(turn)+'.querySelectorAll("[data-shared-invoice]").length'),1);
  assert.equal(await evaluate(q(answer)+'.querySelectorAll("[data-shared-expense]").length'),2);
  assert.ok(!await evaluate(q(answer+' [aria-current="true"]')));
  assert.ok(!await evaluate(q(turn+' [data-answer-allocation]')));
  await inspect(ctx,1440,answer,'shared-invoice','center');
  await fill('#chat-question','这份发票重复引用的金额检查是哪些？');await click('#chat-send');
  await wait('document.querySelectorAll('+js(turn+' '+group+'[data-chat-finding]')+').length===1','both issued rule IDs resolve to one comparison in a findings answer');
  assert.equal(await evaluate('document.querySelectorAll('+js(answer)+').length'),2);
  assert.equal(await evaluate(q(turn+' '+group+'[data-chat-finding]')+'.querySelectorAll("[data-shared-expense]").length'),2);
  await size(ctx,390);await click('#payment-chat-open');await click('#chat-history-view');
  await checkVisiblePageTools(ctx,'#payment-chat-drawer');
  await inspect(ctx,390,turn+' '+group+'[data-chat-finding]','shared-invoice','center');
  const screenshotDir=process.env.AUDIT_UI_SHOTS || scratch;
  if(balanced) {
    assert.match(await evaluate(q(answer)+'.innerText'),/分摊依据待核/);
    await writeFile(join(screenshotDir,'pins.json'),JSON.stringify({issued:first.sha256,items:checks.map(f=>f.id)}));
  } else {
    await click(answer+' [data-chat-return]');
    await wait('state.review?.returnPicker?.ready && '+q('#review-dialog')+'.open','read both issued findings for a whole-payment return');
    const chosen=await evaluate('[...document.querySelectorAll("#review-return-items input:checked")].map(e=>e.value)');
    assert.deepEqual(chosen,checks.map(f=>f.id));
    if(!fixture.workspace) await fill('#reviewer','演练财务');
    await fill('#review-note','请核对乙方两笔现场服务费，说明各笔分摊或补交独立凭证。');await click('#submit-review');
    await wait('state.bundle?.payment_signoff?.decision==="return"','finance signs the full payment return');
    const signoff=await evaluate('state.bundle.payment_signoff.sha256');
    await verifyArchive(ctx,api+'1/bundle','shared-invoice-returned',[first.sha256,signoff]);
    await size(ctx,1440);await signedIn('employee');await call('Page.navigate',{url:app+'reimbursements'});
    await click('#reimbursements [data-returned-payment="'+id+'"]');
    await wait('state.detail?.can_review===false && state.detail.decisions?.at(-1)?.return_items?.length===2','employee receives two attributable requirements');
    const items=await evaluate('state.detail.decisions.at(-1).return_items');
    assert.deepEqual(items.map(i=>i.expense),keys);assert.deepEqual(items.map(i=>i.expense_line),[2,3]);
    for(const item of items) {
      assert.match(item.requirement,/申报合计 2,800.00 元，票面该行 2,000.00 元，合计超出票面 800.00 元/);
      assert.deepEqual(item.sources.map(s=>[s.doc,s.page,s.line]),[['d02',1,6],['d02',1,5]]);
    }
    if(process.argv.includes('--link-supplement')) {
      const {checkLinkedSupplement}=await import('./linked-supplement.mjs');
      await checkLinkedSupplement(ctx,{id,paper,api,app,signedIn,items,issued:first.sha256,signoff,workspace:fixture.workspace});return;
    }
    await writeFile(join(screenshotDir,'pins.json'),JSON.stringify({issued:first.sha256,signoff,items:items.map(i=>i.finding)}));
  }
  console.log('PASS · 同一票面行的两个费用、合计、原行和质检对话 · '+(balanced?'合计相符待核':'超额整单退回')+' · '+(fixture.workspace?'企业':'本机'));
}
