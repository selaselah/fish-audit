import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {controls,inNewTab,login,submitPayment} from './payment-service-period.mjs';
import {browserInput,checkVisiblePageTools,inspect,openFeedback,openPageTools,size} from './review-screen.mjs';

const js=JSON.stringify;
const q=selector=>'document.querySelector('+js(selector)+')';

export async function verifyArchive(ctx,url,name,pins=[]) {
  const {cookies}=await ctx.call('Network.getCookies',{urls:[url]});
  const response=await fetch(url,{headers:{cookie:cookies.map(c=>c.name+'='+c.value).join('; ')}});
  assert.equal(response.status,200);
  const file=join(process.env.AUDIT_UI_SHOTS || ctx.scratch,name+'.zip');
  await writeFile(file,Buffer.from(await response.arrayBuffer()));
  const args=['-B','server/verify.py','--rules'];
  if(pins.length) args.push('--payment-report',...pins);
  const check=execFileSync(process.env.AUDIT_PYTHON || 'server/.venv/bin/python',[...args,file],{encoding:'utf8'});
  assert.ok(check.includes('规则复算一致') && (!pins.length || check.includes('财务签收摘要均匹配')),check);
}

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
  const other=bundle.report.findings.find(f=>f.rule==='F14' && f.fee_acceptance.expense.startsWith('payment/expense/2/'));
  await click('#peer-findings input[value="'+receipt.id+'"]');
  await click('#peer-findings input[value="'+other.id+'"]');
  const outgoing='#peer-return-items [data-return-finding="';
  await click(outgoing+other.id+'"] input');
  assert.deepEqual(await evaluate('[...document.querySelectorAll("#peer-return-items input:checked")].map(i=>i.value)'),ids);
  for(const width of [1440,390]) {
    if(width===390) await size(ctx,width);
    await evaluate(q('#peer-return-items')+'.scrollIntoView({block:"center",behavior:"instant"})');
    await checkVisiblePageTools(ctx,'#peer-dialog');
    await openPageTools(ctx);
    await wait(q('.page-diagnostics dd')+'.textContent==="peer-dialog"','Debug identifies the current sign-off');
    await browserInput(ctx).key('Escape');
    await openFeedback(ctx);
    await wait(q('#walk-dialog')+'?.open','feedback opens over the scrolled sign-off');
    await click('#walk-close');
    await wait(q('#peer-dialog #walk-launch')+' && !'+q('#walk-dialog')+'.open','tools return to sign-off');
    assert.equal(await evaluate(q('#peer-note')+'.value'),note);
    assert.deepEqual(await evaluate('[...document.querySelectorAll("#peer-return-items input:checked")].map(i=>i.value)'),ids);
  }
  await size(ctx,1440);
  await inspect(ctx,1440,'#peer-return-items','peer-return-selection');
  await click('#peer-submit');
  await wait('state.bundle?.rev===2 && state.bundle.payment_signoff?.decision==="return"','returned whole payment and signed R2');
  const signed=await evaluate('state.bundle');
  assert.deepEqual(signed.report.peer_review.findings,[...ids,other.id]);
  const sharedAtSignoff=signed.report.peer_review.return_items;
  assert.deepEqual(sharedAtSignoff.map(item=>[item.finding,item.expense_line,item.expense,item.amount]),ids.map(fid=>[fid,2,member,'1060.00']));
  assert.match(signed.report.peer_review.resolution.return_items_sha256,/^[0-9a-f]{64}$/u);
  const repeat={...attempt,findings:[...ids,other.id],decision:'return',note,return_findings:ids};
  assert.deepEqual(await evaluate('post('+js(api+'/peer-review')+','+js(repeat)+')'),{id,rev:2});
  assert.equal(await evaluate('post('+js(api+'/peer-review')+','+js({...repeat,return_findings:[contract.id]})+').then(()=>200,e=>e.status)'),409);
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
  assert.ok(report.includes('发给提单人的补件事项') && sharedAtSignoff.every(item=>report.includes(item.requirement)));
  const pins=[signed.sha256,signed.payment_signoff.sha256];
  await verifyArchive(ctx,root+api+'/reports/2/bundle','peer-payment-return',pins);
  if(process.env.AUDIT_UI_SHOTS) await writeFile(join(process.env.AUDIT_UI_SHOTS,'peer-payment-pins.json'),JSON.stringify(pins));
  if(wid) await login(ctx,'employee',wid);
  await call('Page.navigate',{url:root+'/app#'+(wid?'w/'+wid+'/':'')+'reimbursements'});
  await click('#reimbursements [data-returned-payment="'+id+'"]');
  await wait('state.detail?.id==='+js(id)+' && state.detail.can_review===false','employee opens their returned payment');
  const shared=await evaluate('state.detail.decisions.find(d=>d.rev===2)?.return_items || []');
  assert.deepEqual(shared,sharedAtSignoff,'employee receives exactly what the second reviewer shared');
  assert.ok(await evaluate('!state.bundle && !state.detail.referrals && !state.detail.decisions.find(d=>d.rev===2).return_items_sha256'));
  const publicCard='#supplement-family .employee-return-items';
  assert.deepEqual(await evaluate('[...'+q(publicCard)+'.querySelectorAll("[data-return-finding]")].map(e=>e.dataset.returnFinding)'),ids);
  assert.equal(await evaluate(q(publicCard)+'.querySelectorAll("[data-return-member]").length'),1);
  assert.ok(!(await evaluate(q(publicCard)+'.innerText')).includes(fixture.request.recipients[1].name));
  await inspect(ctx,1440,publicCard,'employee-peer-return');
  const base=await evaluate('Team.cases()')+'/'+id;
  assert.equal(await evaluate('fetch('+js(base+'/reports/1')+').then(r=>r.status)'),403);
  assert.equal(await evaluate('fetch('+js(base+'/reports/1/peer-return-items?basis='+bundle.sha256)+').then(r=>r.status)'),403);
  await click('#supplement-family .panel-head button');
  assert.ok(await evaluate(q('#return-reason')+'.textContent.includes('+js(note)+')'));
  assert.equal(await evaluate(q('#return-reason')+'.textContent.startsWith("R2 ")'),true);
  await size(ctx,390);
  const issued='#return-expense [data-return-finding="'+receipt.id+'"]';
  assert.ok(await evaluate(q(issued+' .return-source summary')+'.textContent.includes('+js(result.name)+')'),'the original filename is visible before opening it');
  await click(issued+' .return-source summary');
  await wait(q(issued+' figure img')+'?.naturalWidth>0','the returned original is readable under employee identity');
  const image=new URL(await evaluate(q(issued+' figure img')+'.src'));
  assert.equal(image.searchParams.get('return_item'),receipt.id);
  assert.equal(image.searchParams.get('return_rev'),'2');
  assert.equal(await evaluate(q(issued+' blockquote')+'.innerText'),result.quote);
  image.searchParams.set('return_item',contract.id);
  assert.equal(await evaluate('fetch('+js(image.href)+').then(r=>r.status)'),404);
  await inspect(ctx,390,issued,'employee-peer-original');
  await size(ctx,1440);await click('#retain-files input[value=d03]');
  const {root:dom}=await call('DOM.getDocument');
  const upload=await call('DOM.querySelector',{nodeId:dom.nodeId,selector:'#upload-files'});
  await call('DOM.setFileInputFiles',{nodeId:upload.nodeId,files:[fixture.replacement]});
  await fill('#supplement-note','迁移项目现有部分验收记录，合同范围仍待双方补签。');
  await click('#submit-files');
  await wait('state.detail?.supplement_of?.id==='+js(id),'employee submitted supplement to the R2 return');
  const child=await evaluate('state.detail.id');
  if(wid) await login(ctx,'auditor',wid);
  const newPaper=root+prefix+'/workpaper/'+child;
  await call('Page.navigate',{url:newPaper+'?rev=1&expense_line=2&quality_tab=rules'});
  await wait('state.bundle?.report.supplement?.peer_return_followup','finance sees both signed requirements on the new payment',45000);
  const follow=await evaluate('state.bundle.report.supplement.peer_return_followup');
  assert.deepEqual(follow.items.map(c=>[c.returned.finding,c.state,c.status]),[[contract.id,'matched','issue'],[receipt.id,'matched','risk']]);
  assert.ok(follow.items[1].sources.some(s=>s.quote.includes('部分验收')));
  const comparison='#chat-inspection .peer-return-comparison';
  await click(comparison+' > summary');
  await click(comparison+' [data-return-comparison="'+receipt.id+'"] > summary');
  assert.ok(await evaluate(q(comparison)+'.innerText.includes("部分验收") && '+q(comparison)+'.innerText.includes("不合格")'));
  const {revisitRequirement}=await import('./return-requirement-location.mjs');
  await revisitRequirement(ctx,{old:follow.items[1].returned,current:follow.items[1].expense,basis:await evaluate('state.bundle.sha256'),
    originRev:2,facet:comparison+' [data-return-comparison="'+receipt.id+'"] > summary'});
  const urls=await evaluate('[...'+q(comparison+' [data-return-comparison="'+receipt.id+'"]')+'.querySelectorAll(".review-source-link")].map(a=>a.href)');
  assert.equal(new URL(urls[0]).pathname,prefix+'/workpaper/'+id);
  assert.equal(new URL(urls[0]).searchParams.get('rev'),'1');
  assert.equal(new URL(urls.at(-1)).pathname,prefix+'/workpaper/'+child);
  await inspect(ctx,1440,comparison,'peer-return-followup');
  await call('Page.navigate',{url:newPaper+'?rev=1&expense_line=1&quality_tab=rules'});
  await wait('PaymentRows.line()?.number===1','switch to unrelated annual expense');
  assert.equal(await evaluate(q(comparison)),null);
  await verifyArchive(ctx,root+'/api'+prefix+'/cases/'+child+'/reports/1/bundle','peer-payment-supplement');
  if(!wid) await checkAmountScopes(ctx,fixture);
  console.log('PASS · 两项非金额问题、跨费用定位、原件页行、两人复核、整单退回和签收报告 · '+(wid?'企业':'本机'));
}
