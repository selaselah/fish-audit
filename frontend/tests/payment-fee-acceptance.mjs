import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import {controls,submitPayment} from './payment-service-period.mjs';
import {inspect,openPageTools,size} from './review-screen.mjs';

const js=JSON.stringify,q=s=>'document.querySelector('+js(s)+')';

export async function checkFeeAcceptance(ctx,fixture) {
  const {root,call,evaluate,wait}=ctx,{click,fill}=controls(ctx),wid=fixture.workspace;
  if(process.env.AUDIT_UI_SHOTS) await mkdir(process.env.AUDIT_UI_SHOTS,{recursive:true});
  const id=await submitPayment(ctx,fixture),prefix=wid?'/w/'+wid:'',api='/api'+prefix+'/cases/';
  const paper=k=>root+prefix+'/workpaper/'+k;
  const login=async role=>{
    if(!wid) return;
    await evaluate('post("/api/auth/login",'+js({login:'expense-'+role,password:'synthetic-expenses-17'})+')');
    await evaluate('Team.load()');
  };
  await call('Page.navigate',{url:paper(id)});
  await wait('state.detail?.id==='+js(id)+' && state.bundle?.rev===1','issued service receipt',90000);
  const f=await evaluate('state.bundle.report.findings.filter(f=>f.rule==="F14")');
  assert.deepEqual(f.map(x=>x.fee_acceptance.state),['confirmation','failed','identity']);
  const fee=f[1].fee_acceptance.expense;
  const src=await evaluate('state.bundle.acceptance_sources['+js(f[1].id)+'].find(s=>s.section==="subject")');
  const href=paper(id)+'?'+new URLSearchParams({rev:1,payrow:'1',quality_fee:fee,quality_tab:'rules'});
  const card='#chat-inspection [data-chat-finding="'+f[1].id+'"]',pane=card+' [data-receipt-finding]';
  for(const width of [1440,390]) {
    await size(ctx,width);
    await call('Page.navigate',{url:href});
    await wait(q(card)+'?.getClientRects().length','issued expense card');
    if(!await evaluate(q(card)+'.open')) await click(card+' > summary');
    await wait(q(pane)+'?.innerText.includes("记载不合格")','failed item visible');
    const body=await evaluate(q(pane)+'.innerText');
    assert.ok(body.includes(src.quote) && body.includes('沈妍') && body.includes('2026-11-27'));
    assert.ok(!body.includes(fixture.request.recipients[0].expenses[0].description));
    await inspect(ctx,width,pane,'per-fee-acceptance');
    await click(pane+' [data-scope-source="'+src.ref+'"]');
    const located='#page-dialog[open] .located[data-source-ref="'+src.ref+'"]';
    await wait(q(located)+'?.textContent.includes('+js(src.quote)+')','verified physical receipt line');
    await wait(q('#page-dialog [data-page-sha256="'+src.page_sha256+'"]'),'verified full page');
    if(width===390) {
      await openPageTools(ctx);
      assert.ok(await evaluate(q('#walk-launch')+'.getClientRects().length'));
      if(!wid) assert.ok(await evaluate(q('#desk-debug')+'.getClientRects().length'));
      await click('#page-tools-toggle');
    }
    await inspect(ctx,width,located,'per-fee-acceptance-original');
  }
  await size(ctx,1440);await call('Page.navigate',{url:href});
  await wait(q(card)+'?.getClientRects().length','open parent fee');
  if(!await evaluate(q(card)+'.open')) await click(card+' > summary');
  await click(pane+' [data-return-expense="'+fee+'"]');
  await wait(q('#review-dialog[open] #review-return-target')+'?.innerText.includes("数据迁移")','draft scoped return');
  assert.equal(await evaluate('state.detail.decisions.length'),0);
  if(!wid) await fill('#reviewer','合成财务');
  await click('#submit-review');
  await wait('state.detail.decisions.some(d=>d.return_target?.expense==='+js(fee)+')','finance signed target');
  await login('employee');
  if(wid) {
    await call('Page.navigate',{url:root+'/app#w/'+wid+'/reimbursements'});
    const myPayments='#reimbursements .claim-secondary-link';
    await wait(q(myPayments)+'?.getClientRects().length','employee payment history from reimbursement home');
    await click(myPayments);
    const own='#case-list a[href="/w/'+wid+'/workpaper/'+id+'"]';
    await wait(q(own)+'?.getClientRects().length','returned item in employee payment history');
    await click(own);
  } else {
    await call('Page.navigate',{url:paper(id)});
  }
  await wait(q('#supplement-family [data-return-expense="'+fee+'"]')+'?.getClientRects().length','employee can see targeted fee');
  if(wid) assert.equal(await evaluate('fetch('+js(api+id+'/reports/1')+').then(r=>r.status)'),403);
  await click('#supplement-family .panel-head button');
  await wait(q('#upload-dialog[open] #return-expense')+'?.innerText.includes("数据迁移")','returned payment intake');
  await size(ctx,390);await click('#return-expense .return-source summary');
  await wait(q('#return-expense figure img')+'?.naturalWidth>0','employee opened signed original page');
  assert.ok(await evaluate(q('#return-expense figure span')+'!==null'));
  await inspect(ctx,390,'#return-expense figure','employee-returned-receipt');
  await size(ctx,1440);await click('#retain-files input[value="d03"]');
  await fill('#supplement-note','替换原验收单。迁移服务现已完成第一批验收，请核对其余交付。');
  const {root:dom}=await call('DOM.getDocument');
  const {nodeId}=await call('DOM.querySelector',{nodeId:dom.nodeId,selector:'#upload-files'});
  await call('DOM.setFileInputFiles',{nodeId,files:[fixture.replacement]});
  assert.ok(await evaluate(q('#upload-form')+'.checkValidity()'),'valid resubmission');
  await click('#submit-files');
  await wait('Team.route().page.startsWith("case/") && Team.route().page!=="case/'+id+'" || '+q('#upload-error')+'.textContent','submitted the amendment');
  assert.equal(await evaluate(q('#upload-error')+'.textContent'),'');
  const child=await evaluate('Team.route().page.slice(5)');
  await login('auditor');
  await call('Page.navigate',{url:paper(child)});
  await wait('state.detail?.id==='+js(child)+' && state.bundle?.report.supplement?.expense_followup','issued comparison for the replacement',90000);
  const follow=await evaluate('state.bundle.report.supplement.expense_followup');
  assert.equal(follow.state,'matched');assert.equal(follow.status,'risk');
  assert.ok(follow.target.sources[0].quote.includes('不合格') && follow.sources[0].quote.includes('部分验收'));
  const cur=paper(child)+'?'+new URLSearchParams({rev:1,payrow:'1',quality_fee:fee,quality_tab:'rules'});
  await call('Page.navigate',{url:cur});
  const diff='#chat-inspection [data-expense-followup="matched"]';
  await wait(q(diff)+'?.innerText.includes("部分验收")','child comparison in right sidebar');
  assert.deepEqual(await evaluate('[...'+q(diff)+'.querySelectorAll(".return-version blockquote")].map(q=>q.textContent)'),[follow.target.sources[0].quote,follow.sources[0].quote]);
  await inspect(ctx,1440,diff,'finance-receipt-comparison');
  for(const [finding,phrase] of [[follow.target.finding,'不合格'],[follow.finding,'部分验收']]) {
    await call('Page.navigate',{url:cur});await wait(q(diff)+'?.getClientRects().length','both receipt versions');
    const links=await evaluate('[...'+q(diff)+'.querySelectorAll("a")].map(a=>a.href)');
    await call('Page.navigate',{url:links[phrase==='不合格'?0:1]});
    const selected='#page-dialog[open] .located[data-expense-rule="'+finding+'"]';
    await wait(q(selected)+'?.textContent.includes('+js(phrase)+')','historical and current source pinned to the fee');
    assert.equal(await evaluate(q(selected)+'.dataset.expenseRule'),finding);
  }
  console.log('逐项验收、财务退回、员工替换及两版验收原页回访通过 · '+(wid?'企业':'本机'));
}
