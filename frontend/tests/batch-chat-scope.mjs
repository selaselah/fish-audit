import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {controls} from './payment-service-period.mjs';
import {checkVisiblePageTools,inspect,size} from './review-screen.mjs';
import {verifyArchive} from './payment-signoff-holds.mjs';

const js=JSON.stringify;
const q=s=>'document.querySelector('+js(s)+')';

export async function checkScopeChat(ctx,fixture,first,entry) {
  const {id,paper,api,app,signedIn}=entry;
  const {root,call,evaluate,wait,scratch}=ctx,{click,fill}=controls(ctx);
  assert.ok(!['8000','8010'].includes(new URL(root).port));
  const member='payment/expense/2/1',extra='payment/expense/2/2',doc='document/d02';
  const selector='#chat-ask-scope',chat='#chat-turns';
  const turn=key=>chat+' [data-ask-scope="'+key+'"]';
  const at=key=>q(selector)+'.value==='+js(key);
  async function ask(text) {
    await fill('#chat-question',text);
    await wait('!'+q('#chat-send')+'.disabled','composer ready');await click('#chat-send');
  }
  async function history() {
    await click('#chat-history-view');
    await wait('!'+q('#chat-history')+'.hidden','visible conversation');
  }
  await click('.batch-sheet [data-split-key="'+member+'"] td:last-child button');
  await wait(at(member),'composer follows the selected split');
  await ask('这笔现场服务费分配的票面金额在哪一行？');
  await wait(q(turn(member)+' .chat-pending')+'?.isConnected','first question is in progress');
  await click('#payment-row-nav [data-expense-tab="3"]');
  await wait(at('payment/expense-line/3'),'switch expense while answer is pending');
  await writeFile(join(scratch,'release-chat'),'');
  await history();
  await wait(q(turn(member)+' [data-answer-allocation="'+member+'"]')+'?.getClientRects().length','first answer stays with the original question');
  assert.match(await evaluate(q(turn(member))+'.innerText'),/费用 2.*现场服务费.*分配 2/u);
  const old=await evaluate(q(turn(member))+'.innerText');
  assert.ok(old.includes('2,000.00') && !old.includes('2,800.00') && !old.includes('设备调试费'));
  assert.ok((await evaluate(q(turn(member)+' a.review-source-link')+'.href')).includes('walkline=6'));
  await click('#payment-original [data-payment-file="d02"]');
  await fill(selector,doc);await ask('这份发票实际支持全部哪些费用？请分别列出票面金额和原行。');
  await wait(q(turn(doc))+ '?.querySelectorAll("[data-answer-allocation]").length===2','two grounded rows in the explicit document scope');
  const reads=await evaluate('[...'+q(turn(doc))+'.querySelectorAll("[data-answer-allocation]")].map(e=>[e.dataset.answerAllocation,e.innerText,e.querySelector(".review-source-link").href])');
  for(const [i,[key,text,href]] of reads.entries()) {
    assert.equal(key,i?extra:member);assert.ok(text.includes(i?'800.00':'2,000.00'));
    if(i && process.argv.includes('--chat-mismatch')) {
      assert.ok(text.includes('750.00') && text.includes('超出票面 ¥50.00'));
      assert.equal(first.report.findings.find(f=>f.rule==='F09' && f.evidence.includes(extra)).status,'issue');
    }
    const p=new URL(href).searchParams;
    assert.deepEqual(['rev','expense','walkdoc','walkpage','walkline'].map(k=>p.get(k)),['1',key,'d02','1',String(i+6)]);
  }
  await click(turn(doc)+' .chat-receipt summary');
  assert.ok((await evaluate(q(turn(doc)+' .chat-receipt')+'.innerText')).includes(first.sha256));
  await click(turn(doc)+' .chat-receipt summary');
  await inspect(ctx,1440,turn(doc)+' .chat-answer','batch-chat-invoice','center');
  await size(ctx,390);await click('#payment-chat-open');await history();
  await checkVisiblePageTools(ctx,'#payment-chat-drawer');await inspect(ctx,390,turn(doc)+' .chat-answer','batch-chat-invoice','center');
  await click(turn(doc)+' [data-answer-allocation="'+extra+'"] a.review-source-link');
  await wait(q('#page-dialog')+'?.open && Team.route().params.get("walkline")==="7"','open the issued invoice line for the 800 yuan fee');
  await checkVisiblePageTools(ctx,'#page-dialog');await click('#page-dialog [data-close]');
  await size(ctx,1440);
  await call('Page.navigate',{url:paper+'?rev=1&payrow=2&quality_fee='+encodeURIComponent(extra)+'&quality_tab=rules'});
  await wait(at(extra),'further question from the third expense');
  await ask('这笔设备调试费还缺什么合同交付依据？');
  await wait(q(turn(extra)+' [data-chat-finding^="F13-"]')+'?.getClientRects().length','missing contract evidence for this allocation');
  const check=first.report.findings.find(f=>f.rule==='F13' && f.evidence.includes(extra));
  assert.ok((await evaluate(q(turn(extra))+'.innerText')).includes(check.detail));
  await fill(selector,'payment/request');await ask('整笔付款的申报金额是多少？');
  await wait(q(turn('payment/request'))+'?.innerText.includes("整单申报 ¥6,400.00")','explicit whole-payment question');
  await call('Page.reload',{ignoreCache:true});await history();
  await wait(q(turn(doc)+' [data-answer-allocation="'+extra+'"]')+'?.isConnected','previous document scope survives reload');
  assert.equal(await evaluate('state.bundle.sha256'),first.sha256);
  assert.deepEqual(await evaluate('state.detail.decisions'),[]);
  await verifyArchive(ctx,api+'1/bundle','scope-chat-before');
  const endpoint=await evaluate('Team.cases()')+'/'+id;
  await evaluate('post('+js(endpoint+'/rerun')+',{rev:1})');
  await wait('fetch('+js(endpoint)+').then(r=>r.json()).then(d=>d.rev===2)','new edition issued',30000);
  await call('Page.navigate',{url:paper+'?rev=2&expense_line=2&quality_tab=rules'});
  await wait('state.bundle?.rev===2 && !'+q('#chat-empty')+'.hidden','new version starts with its own thread');
  await history();assert.equal(await evaluate(q(chat)+'.children.length'),0);
  const second=await evaluate('state.bundle');
  await verifyArchive(ctx,api+'2/bundle','scope-chat-next');
  await writeFile(join(process.env.AUDIT_UI_SHOTS || scratch,'scope-chat-pins.json'),JSON.stringify([first.sha256,second.sha256]));
  if(process.argv.includes('--chat-return')) {
    const {checkChatReturn}=await import('./batch-chat-return.mjs');
    return checkChatReturn(ctx,fixture,{...entry,first,second});
  }
  await signedIn('employee');await call('Page.navigate',{url:app+'reimbursements'});
  await wait('typeof Team!=="undefined" && !!Team.session','employee portal');
  const employee=fixture.workspace?endpoint:'/api/employee/cases/'+id;
  const denied=await evaluate('fetch('+js(employee+'/reports/1/chat?thread=payment')+').then(r=>r.status)');
  assert.ok([403,404].includes(denied));
  console.log('PASS · 从收款分配和共用发票追问、原行回访、版本与员工权限 · '+(fixture.workspace?'企业':'本机'));
}
