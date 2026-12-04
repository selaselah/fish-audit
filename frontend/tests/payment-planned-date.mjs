import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import {controls,submitPayment} from './payment-service-period.mjs';
import {inspect,size} from './review-screen.mjs';

const q=s=>'document.querySelector('+JSON.stringify(s)+')';
const js=JSON.stringify;

export async function checkPlannedDate(ctx,fixture) {
  const {call,evaluate,wait,root}=ctx,{click,fill}=controls(ctx);
  if(process.env.AUDIT_UI_SHOTS) await mkdir(process.env.AUDIT_UI_SHOTS,{recursive:true});
  const id=await submitPayment(ctx,fixture);
  const path=(fixture.workspace?'/w/'+fixture.workspace:'')+'/workpaper/'+id;
  const paper=root+path, scope='#chat-inspection select[aria-label="质检范围"]';
  await call('Page.navigate',{url:paper});
  await wait('state.detail?.id==='+js(id)+' && (state.bundle?.rev===1 || state.detail.status==="failed")','first planned payment',90000);
  assert.equal(await evaluate('state.detail.status'),'ready');
  const bundle=await evaluate('state.bundle'), plan=fixture.request.application.planned_on;
  assert.equal(bundle.report.graph.payment_request.application.planned_on,plan);
  const checks=bundle.report.findings.filter(f=>f.rule==='F11');
  assert.deepEqual(checks.map(f=>f.status),['risk','ok','missing'],JSON.stringify(checks.map(f=>[f.status,f.detail])));
  const [late,same,held]=checks;
  assert.deepEqual(checks.map(f=>f.planned_date.delta_days),[1,0,null]);
  assert.deepEqual(checks.map(f=>f.planned_date.contract),['d02','d04','d05']);
  assert.deepEqual(checks.map(f=>f.planned_date.due_on),['2026-10-10','2026-10-11',null]);
  assert.equal(late.planned_date.base.doc,'d03');
  assert.ok(bundle.expense_review.groups.every(g=>g.lines.every(line=>line.checks.every(fid=>!fid.startsWith('F11-')))));
  const card=f=>'#chat-inspection [data-chat-finding="'+f.id+'"]';
  async function open(f,row,width) {
    await size(ctx,width);
    await call('Page.navigate',{url:paper+'?rev=1&payrow='+row+'&quality_tab=rules'});
    await wait(q(scope)+'?.value==='+js(row)+' && '+q('#quality-tab-rules')+'?.getAttribute("aria-selected")==="true"','quality scope '+row);
    await wait(q(card(f))+'?.getClientRects().length','visible '+f.id);
    if(!await evaluate(q(card(f))+'.open')) await click(card(f)+' > summary');
    const panel=card(f)+' [data-planned-date="'+row+'"]';
    await wait(q(panel)+'?.getClientRects().length','open date comparison');
    assert.equal(await evaluate(q(panel+' .planned-date-bounds')+'.querySelector("time").textContent'),plan);
    const times=await evaluate('Array.from('+q(panel)+'.querySelectorAll(".planned-date-bounds time"),t=>t.dateTime)');
    assert.deepEqual(times,[plan,...(f.planned_date.due_on?[f.planned_date.due_on]:[])]);
    return panel;
  }
  async function original(panel,source) {
    await click(panel+' [data-original-ref="'+source.ref+'"]');
    await wait(q('#page-dialog')+'?.open && '+q('#page-content .located')+'?.textContent.includes('+js(source.quote)+')','original physical line '+source.ref);
    assert.ok((await evaluate(q('#page-title')+'.textContent')).includes(bundle.report.graph.documents.find(d=>d.id===source.doc).name));
    await click('#page-dialog [aria-label="关闭原件"]');
  }
  let panel=await open(late,'1',1440);
  assert.equal(await evaluate(q(panel+' .planned-date-delta')+'.innerText'),'计划晚 1 个自然日');
  await original(panel,late.planned_date.base);
  await original(panel,late.planned_date.term);
  await click(panel+' .planned-date-calendar > summary');
  await wait(q(panel+' .planned-date-calendar ol')+'?.children.length===10','all counted and skipped working days');
  assert.ok((await evaluate(q(panel+' .planned-date-calendar li:last-child')+'.innerText')).includes('调休上班'));
  await click(panel+' .planned-date-calendar > summary');
  await inspect(ctx,1440,panel,'planned-payment-deadline');
  await click(card(late)+' [data-payment-source="payment/request"]');
  await wait(q('[data-submitted-plan-date]')+'===document.activeElement && document.activeElement.textContent==='+js(plan),'submitted date in original application');
  panel=await open(same,'2',1440);
  assert.equal(await evaluate(q(panel+' .planned-date-delta')+'.innerText'),'同日到期');
  assert.equal(await evaluate('!!'+q(panel+' .planned-date-calendar')),false);
  panel=await open(held,'3',1440);
  const excerpt=held.planned_date.holds.flatMap(h=>h.lines || [])[0];
  assert.ok(excerpt);
  await click('#payment-original [data-payment-file="'+excerpt.doc+'"]');await click('#payment-information [data-page-citations]');
  const reverse='.page-citations a[href*="period_finding='+held.id+'"][href*="walkline='+excerpt.line+'"]';
  await wait(q(reverse)+'?.isConnected','held contract term is cited by the planned-date check');
  await evaluate(q(reverse)+'.closest(".citation-group").open=true');
  await click(reverse);
  await wait(q('#page-dialog')+'?.open && '+q('#page-content .located')+'?.innerText.includes('+js(excerpt.quote)+')','original contract term reached from this page');
  panel=await open(held,'3',1440);
  await click(panel+' .expense-hold-originals > summary');
  const ref=panel+' .expense-hold-originals a[href*="period_finding"]';
  await wait(q(ref)+'?.getClientRects().length','linked held clause');
  const link=await evaluate(q(ref)+'.href');
  await click(ref);
  await wait(q('#page-dialog')+'?.open && '+q('#page-content .located')+'?.innerText.includes('+js(excerpt.quote)+')','open missing stage original');
  await call('Page.navigate',{url:link});
  await wait(q('#page-dialog')+'?.open && '+q('#page-content .located')+'?.innerText.includes('+js(excerpt.quote)+')','copied F11 held clause');
  await call('Page.navigate',{url:link.replace(/payrow=3/,'payrow=2')});
  await wait('!'+q('#page-dialog')+'?.open && (['+
    '400,403,404,409].includes(performance.getEntriesByType("navigation")[0]?.responseStatus) || '+
    '[...document.querySelectorAll(".payment-row-message,[role=alert]")].some(e=>e.getClientRects().length && /未引用|不属于|不一致|无法定位|不符|不在|无效|未找到/.test(e.innerText)))',
    'other recipient explicitly denied the cited clause');
  panel=await open(late,'1',390);
  await inspect(ctx,390,panel,'planned-payment-deadline');
  await original(panel,late.planned_date.base);
  const api='/api'+(fixture.workspace?'/w/'+fixture.workspace:'')+'/cases/'+id+'/reports/1';
  const formats=await evaluate('Promise.all(["html","md"].map(format=>fetch('+js(api+'/inspection-report?basis='+bundle.sha256+'&format=')+'+format).then(async r=>[r.status,await r.text()])))');
  for(const [status,body] of formats) {
    assert.equal(status,200,body.slice(0,250));
    for(const s of [late.planned_date.term.quote,late.planned_date.base.quote,'计划晚 1 个自然日','2026-10-10','调休上班',excerpt.quote]) assert.ok(body.includes(s),s);
  }
  if(await evaluate(q('#payment-chat-drawer')+'.open')) await click('#chat-dismiss');
  await size(ctx,1440);
  await click('#payment-outcome .payment-return');
  await wait(q('#review-dialog')+'.open && '+q('#review-decision input[value=return]')+'.checked','date return decision');
  if(!fixture.workspace) await fill('#reviewer','演练财务陈珂');
  await fill('#review-note','计划超过设备款合同最迟付款日一天，技术服务款需补充期次依据。');
  await click('#submit-review');
  await wait(q('.payment-final-status')+'?.dataset.decision==="return"','R1 finance signoff');
  console.log('PASS · '+(fixture.workspace?'企业员工与财务':'本机员工与财务')+'提交及签收 · 三个收款行分别核对 · 合同和确认单原行 · 日历逐日计数 · 手机桌面 · HTML/Markdown报告');
}
