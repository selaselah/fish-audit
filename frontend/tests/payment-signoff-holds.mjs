import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {controls,inNewTab,login,submitPayment} from './payment-service-period.mjs';
import {inspect,openPageTools,size} from './review-screen.mjs';

const js=JSON.stringify;
const q=selector=>'document.querySelector('+js(selector)+')';

async function checkAmountScopes(ctx,fixture) {
  const {call,evaluate,wait,root}=ctx,{click}=controls(ctx);
  const {payer}=fixture.request,{name,reference,account,expenses}=fixture.request.recipients[0];
  const part={name,account,reference};
  const lines=expenses.map(({amount,description,invoice_id},i)=>({description,amount:i===0?'17699.99':'1060.01',
    allocations:[{...part,amount,invoice_id}]}));
  for(const split of [true,false]) {
    const request={payer,total:split?'18760.00':'18765.00',recipients:[{...part,amount:'18761.00',expenses}]};
    const id=await submitPayment(ctx,{...fixture,request,localEmployee:true,
      beforeSubmit:split?()=>evaluate('PaymentApplication.reset('+js({payer,total:request.total,expense_lines:lines})+')'):null});
    const paper=root+'/workpaper/'+id;
    await call('Page.navigate',{url:paper});
    await wait('state.detail?.id==='+js(id)+' && state.bundle?.rev===1','issued single-payee payment',90000);
    assert.equal(await evaluate('state.bundle.expense_review.payment_type'),'general');
    const findings=await evaluate('PaymentSignoffChecks.required(state.bundle)');
    assert.deepEqual(findings.map(f=>f.rule),split?['F16','F16']:['F01','F07']);
    for(const [i,f] of findings.entries()) {
      await call('Page.navigate',{url:paper+'?rev=1&expense_line='+(i===0?2:1)+'&quality_tab=rules'});
      const card='#chat-inspection .signoff-holds',item=card+' [data-signoff-check="'+f.id+'"]';
      await click(card+' > summary');await click(item);
      await wait(q('#chat-inspection [data-chat-finding="'+f.id+'"]')+'?.open','jump to the exact '+f.rule+' requirement');
      if(split) assert.equal(await evaluate('PaymentRows.line()?.number'),i+1);
      else assert.equal(await evaluate('PaymentRows.scope()?.key || ""'),f.rule==='F01'?'':'1');
    }
  }
}

export async function checkSignoffHolds(ctx,fixture) {
  const {root,call,evaluate,wait}=ctx,{click,fill}=controls(ctx);
  const wid=fixture.workspace,prefix=wid?'/w/'+wid:'';
  assert.ok(!['8000','8010'].includes(new URL(root).port));
  const id=await submitPayment(ctx,{...fixture,localEmployee:!wid});
  const paper=root+prefix+'/workpaper/'+id,api='/api'+prefix+'/cases/'+id;
  await call('Page.navigate',{url:paper});
  await wait('state.detail?.id==='+js(id)+' && state.bundle?.rev===1','issued batch payment',90000);
  const bundle=await evaluate('state.bundle');
  const checks=bundle.report.findings.filter(f=>bundle.expense_review.approval_holds.includes(f.id));
  assert.deepEqual(checks.map(f=>f.rule),['F13','F14']);
  const [contract,receipt]=checks,ids=checks.map(f=>f.id);
  const member=contract.delivery_scope.expense,fee=fixture.request.recipients[0].expenses[1];
  assert.equal(member,receipt.fee_acceptance.expense);
  assert.ok(bundle.report.findings.some(f=>f.rule==='F09' && f.evidence.includes(member) && f.status==='ok'));
  assert.ok(bundle.report.findings.filter(f=>['F01','F07'].includes(f.rule)).every(f=>f.status==='ok'));
  const clause=bundle.delivery_sources[contract.id].find(s=>s.section==='clause');
  const result=bundle.acceptance_sources[receipt.id].find(s=>s.section==='subject');
  assert.ok(clause.quote.includes('排除项目') && result.quote.includes('不合格'));
  const card='#chat-inspection .signoff-holds';
  const item=(holder,f)=>holder+' [data-signoff-check="'+f.id+'"]';
  const source=(holder,f,ref)=>holder+' .signoff-check-row:has([data-signoff-check="'+f.id+'"]) a[href*="'+encodeURIComponent(ref)+'"]';
  async function openList(selector,status) {
    await click(selector+' > summary');
    await wait(q(item(selector,receipt))+'?.getClientRects().length','unfold the issued return requirements');
    assert.deepEqual(await evaluate('[...'+q(selector)+'.querySelectorAll("[data-signoff-check]")].map(a=>a.dataset.signoffCheck)'),ids);
    assert.equal(await evaluate(q(item(selector,contract))+'.innerText'),'F13 · 合同明确排除本项目');
    assert.equal(await evaluate(q(item(selector,receipt))+'.innerText'),'F14 · 本项验收不合格');
    assert.deepEqual(await evaluate('[...'+q(selector)+'.querySelectorAll(".signoff-check-row > small")].map(e=>e.innerText)'),[status,status]);
    assert.equal(await evaluate(q(selector)+'.querySelectorAll("li").length'),1);
    const label=await evaluate(q(selector+' .signoff-scope')+'.innerText');
    assert.ok(label.includes('费用 2') && label.includes(fee.description) && label.includes(fixture.request.recipients[0].name) && label.includes('1,060.00'),label);
  }
  async function located(tab,s) {
    const row='#page-dialog[open] .located[data-source-ref="'+s.ref+'"]';
    await tab.wait(q(row)+'?.textContent.includes('+js(s.quote)+')','quoted physical line of the selected original');
    await tab.wait(q('#page-dialog [data-page-sha256="'+s.page_sha256+'"]'),'original page digest');
    assert.equal(await tab.evaluate('state.bundle.rev'),1);
  }
  const start=paper+'?rev=1&expense_line=1&quality_tab=rules';
  await call('Page.navigate',{url:start});
  await wait('PaymentRows.line()?.number===1','unaffected first expense');
  await openList(card,'待复核');
  await inspect(ctx,1440,card,'whole-payment-holds');
  await click(item(card,contract));
  await wait(q('#chat-inspection [data-chat-finding="'+contract.id+'"]')+'?.open && '+q('.quality-scope select')+'?.value==='+js(member),'go from an unrelated expense to the contract issue');
  assert.equal(await evaluate('PaymentRows.line()?.number'),2);
  await size(ctx,390);await call('Page.navigate',{url:start});
  await wait(q('#payment-chat-drawer[open] .quality-scope select')+'?.value==="line/1"','AI drawer on a phone');
  await openList(card,'待复核');
  await inspect(ctx,390,card,'whole-payment-holds');
  await click(source(card,receipt,result.ref));await located(ctx,result);
  await openPageTools(ctx);
  assert.ok(await evaluate(q('#walk-launch')+'.getClientRects().length'));
  if(!wid) assert.ok(await evaluate(q('#desk-debug')+'.getClientRects().length'));
  await size(ctx,1440);await call('Page.navigate',{url:paper});
  await wait('state.bundle?.rev===1','original edition');
  for(const finding of bundle.report.findings.filter(f=>f.status!=='ok')) {
    const entry={key:crypto.randomUUID(),sha256:bundle.sha256,finding:finding.id,action:'review',
      expected:0,reviewer:'演练初核财务',note:'隔离走查。已登记本项纸面依据及待补材料。'};
    await evaluate('post(Team.cases()+"/"+state.detail.id+"/reports/1/review-log",'+js(entry)+')');
  }
  await call('Page.reload',{ignoreCache:true});
  await wait('state.bundle?.rev===1 && !PaymentReviewLog.pending(state.bundle).length','all findings reviewed');
  await click('#payment-outcome .primary');
  assert.equal(await evaluate(q('#review-decision input[value=approve]')+'.disabled'),true);
  await openList('#review-dialog .signoff-holds','已复核');
  await click('#review-decision input[value=escalate]');
  if(!wid) await fill('#reviewer','演练初核财务');
  await fill('#review-note','迁移项目的合同范围和验收情况，请第二位财务复核。');
  await click('#submit-review');
  await wait('state.detail?.status==="in_review"','first reviewer referred the whole payment');
  if(wid) await login(ctx,'admin',wid);
  await call('Page.navigate',{url:paper+'?rev=1'});
  await wait(q('#payment-outcome .primary')+'?.textContent==="填写复核意见"','second reviewer can decide');
  await click('#payment-outcome .primary');
  assert.equal(await evaluate(q('#peer-decision option[value=approve]')+'.disabled'),true,'the second reviewer cannot approve after acknowledging both issues');
  const peer='#peer-dialog .signoff-holds',note='实施与数据迁移支持 1,060 元：请补交合同范围变更依据和该项目的合格验收记录。';
  await openList(peer,'已复核');
  await fill('#peer-decision','return');if(!wid) await fill('#peer-reviewer','演练复核财务');
  const first=bundle.rev;
  const pin=await evaluate('state.detail.referrals.find(r=>r.rev==='+first+')');
  const attempt={rev:first,report_hash:pin.report_hash,signoff_hash:pin.signoff_hash,findings:ids,
    reviewer:await evaluate(q('#peer-reviewer')+'.value'),decision:'approve',note:'隔离测试：两项已查明问题均未补正。'};
  const conflict=await evaluate('post('+js(api+'/peer-review')+','+js(attempt)+').then(()=>null,e=>[e.status,e.message])');
  assert.ok(conflict?.[0]===409 && conflict[1].includes('整单退回'),JSON.stringify(conflict));
  await click('#peer-findings input[value="'+contract.id+'"]');await fill('#peer-note',note);
  await inNewTab(ctx,()=>click(source(peer,receipt,result.ref)),tab=>located(tab,result));
  await inNewTab(ctx,()=>click(item(peer,contract)),async tab=>{
    await tab.wait(q('#chat-inspection [data-chat-finding="'+contract.id+'"]')+'?.open && '+q('.quality-scope select')+'?.value==='+js(member),'selected rule in its original workpaper');
    assert.equal(await tab.evaluate('state.bundle.sha256'),bundle.sha256);
  });
  assert.equal(await evaluate(q('#peer-dialog')+'.open && '+q('#peer-note')+'.value'),note);
  assert.deepEqual(await evaluate('[...document.querySelectorAll("#peer-findings input:checked")].map(i=>i.value)'),[contract.id]);
  await click('#peer-findings input[value="'+receipt.id+'"]');await click('#peer-submit');
  await wait('state.bundle?.rev===2 && state.bundle.payment_signoff?.decision==="return"','returned whole payment and signed R2');
  const signed=await evaluate('state.bundle');
  assert.deepEqual(signed.report.peer_review.findings,ids);
  assert.equal(signed.review_log.rev,1);
  assert.deepEqual(await evaluate('state.detail.decisions.map(d=>[d.rev,d.decision]).sort()'),[[1,'escalate'],[2,'return']]);
  await openList(card,'已复核');
  assert.ok(await evaluate(q(card+' > summary')+'.textContent.includes("出具时")'));
  for(const link of [item(card,contract),source(card,receipt,result.ref)]) {
    assert.equal(new URL(await evaluate(q(link)+'.href')).searchParams.get('rev'),'1');
  }
  const address=api+'/reports/2/inspection-report?'+new URLSearchParams({basis:signed.sha256,signoff:signed.payment_signoff.sha256,format:'md'});
  const [status,report]=await evaluate('fetch('+js(address)+').then(async r=>[r.status,await r.text()])');
  assert.equal(status,200);assert.ok(report.includes(note) && ids.every(id=>report.includes(id)));
  const archiveURL=root+api+'/reports/2/bundle';
  const {cookies}=await call('Network.getCookies',{urls:[archiveURL]});
  const response=await fetch(archiveURL,{headers:{cookie:cookies.map(c=>c.name+'='+c.value).join('; ')}});
  assert.equal(response.status,200);
  const file=join(process.env.AUDIT_UI_SHOTS || ctx.scratch,'peer-payment-return.zip');
  await writeFile(file,Buffer.from(await response.arrayBuffer()));
  const pins=[signed.sha256,signed.payment_signoff.sha256];
  const verified=execFileSync(process.env.AUDIT_PYTHON || 'server/.venv/bin/python',['-B','server/verify.py','--rules','--payment-report',...pins,file],{encoding:'utf8'});
  assert.ok(verified.includes('规则复算一致') && verified.includes('财务签收摘要均匹配'),verified);
  if(process.env.AUDIT_UI_SHOTS) await writeFile(join(process.env.AUDIT_UI_SHOTS,'peer-payment-pins.json'),JSON.stringify(pins));
  if(wid) await login(ctx,'employee',wid);
  await call('Page.navigate',{url:root+'/app#'+(wid?'w/'+wid+'/':'')+'reimbursements'});
  await click('#reimbursements [data-returned-payment="'+id+'"]');
  await wait('state.detail?.id==='+js(id)+' && state.detail.can_review===false','employee opens their returned payment');
  await click('#supplement-family .panel-head button');
  assert.ok(await evaluate(q('#return-reason')+'.textContent.includes('+js(note)+')'));
  assert.equal(await evaluate(q('#return-reason')+'.textContent.startsWith("R2 ")'),true);
  if(!wid) await checkAmountScopes(ctx,fixture);
  console.log('PASS · 两项非金额问题、跨费用定位、原件页行、两人复核、整单退回和签收报告 · '+(wid?'企业':'本机'));
}
