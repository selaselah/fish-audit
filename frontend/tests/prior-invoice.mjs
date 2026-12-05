import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {controls} from './payment-service-period.mjs';
import {checkVisiblePageTools,inspect,size} from './review-screen.mjs';
import {verifyArchive} from './payment-signoff-holds.mjs';

const js=JSON.stringify;
const q=selector=>'document.querySelector('+js(selector)+')';

export async function checkPriorInvoice(ctx,fixture,first,{id,paper,api,app,signedIn}) {
  const {call,evaluate,wait,scratch}=ctx,{click,fill}=controls(ctx);
  const checks=first.report.findings.filter(f=>f.rule==='I02');
  const hit=checks.find(f=>f.status==='risk'),excluded=checks.find(f=>f.status==='ok');
  const prior=first.report.graph.prior_invoices.find(r=>r.id===hit.invoice_lookup.candidates[0].id);
  assert.deepEqual([prior.case_id,prior.rev,prior.decision,prior.source.line],[fixture.prior,2,'return',4]);
  const member='payment/expense/2/1',other='payment/expense/1/2';
  const rules='#chat-inspection ',card=id=>rules+'[data-chat-finding="'+id+'"]';
  const history=card(hit.id)+' .invoice-history-card';
  async function openPart(key,finding) {
    const row=key.split('/')[2];
    await call('Page.navigate',{url:paper+'?rev=1&payrow='+row+'&quality_fee='+key+'&quality_tab=rules'});
    await wait(q('#chat-ask-scope')+'?.value==='+js(key)+' && '+q(card(finding.id))+'?.isConnected','scoped invoice check');
    await click(card(finding.id)+' > summary');
    await wait(q(card(finding.id)+' .invoice-history-card')+'?.getClientRects().length','archived signed source');
  }
  await openPart(other,excluded);
  assert.ok(!(await evaluate(q(card(hit.id))+'?.isConnected')));
  const ruledOut=await evaluate(q(card(excluded.id)+' .invoice-history-card')+'.innerText');
  assert.match(ruledOut,/同号异代码，已排除/);assert.match(ruledOut,/099926001011/);
  await openPart(member,hit);
  assert.ok(!(await evaluate(q(card(excluded.id))+'?.isConnected')));
  const shown=await evaluate(q(history)+'.innerText');
  for(const label of ['前案签收 · 1 份','完整标识相同','退回补件','第 4 行']) assert.ok(shown.includes(label),label);
  const links=await evaluate('[...'+q(history)+'.querySelectorAll("a")].map(a=>[a.textContent,a.href])');
  const origin=links.find(([label])=>label==='查看签收版原页')[1],decision=links.find(([label])=>label==='查看签收意见')[1];
  assert.equal(new URL(origin).searchParams.get('fact'),prior.fact);
  assert.equal(new URL(decision).searchParams.get('signoff'),prior.signoff_hash);
  await inspect(ctx,1440,history,'invoice-history','center');
  await fill('#chat-question','这笔分配的发票以前出现过吗？前案财务怎么签收的？');
  await wait('!'+q('#chat-send')+'.disabled','ready to ask about the selected split');await click('#chat-send');
  await click('#chat-history-view');
  const turn='#chat-turns [data-ask-scope="'+member+'"]';
  await wait(q(turn+' .invoice-history-card')+'?.innerText.includes("退回补件")','prior decision in the answer card');
  assert.ok(!(await evaluate(q(turn)+'.innerText')).includes('同号异代码'));
  await fill('#chat-question','前案的签收是否能证明已经重复打款？');await click('#chat-send');
  await wait(q('#chat-turns')+'?.innerText.includes("实际转账情况待核实")','bank settlement stays unconfirmed');
  await size(ctx,390);await click('#payment-chat-open');await click('#chat-history-view');
  await checkVisiblePageTools(ctx,'#payment-chat-drawer');
  await inspect(ctx,390,turn+' .invoice-history-card','invoice-history','center');
  await size(ctx,1440);
  await call('Page.navigate',{url:origin});
  await wait('state.detail?.id==='+js(prior.case_id)+' && state.bundle?.rev===2 && '+q('#page-dialog')+'?.open && '+q('.located')+'?.textContent.includes('+js(prior.quote)+')','R2 original and cited invoice number');
  await call('Page.navigate',{url:decision});
  await wait(q('#quality-report-dialog article')+'?.dataset.reportSignoff==='+js(prior.signoff_hash)+' && '+q('#quality-report-dialog #report-outcome')+'?.innerText.includes("补交现场服务验收记录后再核")','second reviewer and the signed return note');
  await checkVisiblePageTools(ctx,'#quality-report-dialog');
  await call('Page.reload',{ignoreCache:true});
  await wait(q('#quality-report-dialog article')+'?.dataset.reportSignoff==='+js(prior.signoff_hash),'previous signed edition after reload');
  const archives=api.replace(id+'/reports/',prior.case_id+'/reports/');
  await verifyArchive(ctx,archives+'1/bundle','prior-escalated');
  await verifyArchive(ctx,archives+'2/bundle','prior-signed',[prior.report_hash,prior.signoff_hash]);
  await verifyArchive(ctx,api+'1/bundle','current-issued');
  const output=process.env.AUDIT_UI_SHOTS || scratch;
  await writeFile(join(output,'pins.json'),JSON.stringify({id,prior:prior.case_id,basis:first.sha256,prior_basis:prior.report_hash,
    signoff:prior.signoff_hash,same:hit.id,different:excluded.id}));
  await signedIn('employee');await call('Page.navigate',{url:app+'reimbursements'});
  const own=fixture.workspace?api:api.replace('/api/cases/','/api/employee/cases/');
  const otherDecision=fixture.workspace?decision:decision.replace('/api/cases/','/api/employee/cases/');
  assert.equal(await evaluate('fetch('+js(own+'1')+').then(r=>r.status)'),403);
  assert.ok([403,404].includes(await evaluate('fetch('+js(otherDecision)+').then(r=>r.status)')));
  if(fixture.workspace) {
    const account=await evaluate('post("/api/auth/login",{login:"expense-outside",password:"synthetic-expenses-17"})');
    const outside=account.workspaces[0].id;
    assert.notEqual(outside,fixture.workspace);
    assert.equal(await evaluate('fetch('+js(decision.replace(fixture.workspace,outside))+').then(r=>r.status)'),404);
  }
  console.log('PASS · 两笔费用引用同一签收版，同号异代码独立排除，前案 R2 原票、签收意见与访问范围');
}
