import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {controls,inNewTab} from './payment-service-period.mjs';
import {checkVisiblePageTools,inspect,size} from './review-screen.mjs';
import {verifyArchive} from './payment-signoff-holds.mjs';
import {revisitRequirement} from './return-requirement-location.mjs';

const js=JSON.stringify;
const q=s=>'document.querySelector('+js(s)+')';

export async function checkInitialReturn(ctx,fixture,{app,workpaper,signedIn,upload,designate}) {
  const {root,call,evaluate,wait}=ctx,{click,fill}=controls(ctx);
  const {files,request,workspace}=fixture,parts=request.expense_lines[0].allocations;
  const chooser='#review-return-items',publicList='#supplement-family .employee-return-items';
  const panel='#chat-inspection .peer-return-comparison',pins={};

  async function finance(id) {
    await signedIn('auditor');await call('Page.navigate',{url:workpaper(id)+'?rev=1&expense_line=1&quality_tab=rules'});
    await wait('state.bundle?.report.case_id==='+js(id)+' && state.bundle.rev===1','current finance workpaper',45000);
    return evaluate('state.bundle');
  }
  async function signReturn(ids,note) {
    await click('#payment-outcome .payment-return');
    await wait(q(chooser+' details[open] input:checked')+' && !'+q(chooser)+'.hidden','definite issues appear in the payment return');
    assert.deepEqual(await evaluate('[...'+q(chooser)+'.querySelectorAll("input:checked")].map(i=>i.value)'),ids);
    if(!workspace) await fill('#reviewer','演练初核财务');
    await fill('#review-note',note);
    if(ids.length===2) {
      assert.equal(await evaluate(q(chooser)+'.querySelectorAll("[data-return-line]").length'),1);
      assert.equal(await evaluate(q(chooser)+'.querySelectorAll("[data-return-member]").length'),2);
      const selected=chooser+' [data-return-finding="'+ids[1]+'"]';
      await click(selected+' input');assert.equal(await evaluate(q(chooser+' > details > summary span')+'.textContent'),'已选 1 项');
      await click('#review-decision input[value=escalate]');await click('#review-decision input[value=return]');
      assert.equal(await evaluate(q(selected+' input')+'.checked'),false);
      await click(selected+' input');
      await inNewTab(ctx,()=>click(selected+' .review-source-link'),async tab=>{
        await tab.wait(q('#page-dialog[open] .located')+'?.textContent.includes("1700.00")','second payee invoice line in its original tab');
      });
      assert.equal(await evaluate(q('#review-note')+'.value'),note);
      await evaluate(q(chooser)+'.scrollIntoView({block:"center",behavior:"instant"})');
      await checkVisiblePageTools(ctx,'#review-dialog');
      await inspect(ctx,1440,chooser,'initial-return-selection');
    }
    await click('#submit-review');
    await wait('state.detail?.decisions.some(d=>d.decision==="return") || '+q('#review-error')+'.textContent','server accepted the return or explained the failure');
    assert.equal(await evaluate(q('#review-error')+'.textContent'),'');
    assert.equal(await evaluate(q('#review-dialog')+'.open'),false);
    await wait('state.bundle?.payment_signoff?.decision==="return"','signed report is available on the same workpaper');
    assert.deepEqual(await evaluate('state.detail.decisions.at(-1).return_items.map(i=>i.finding)'),ids);
  }
  async function archive(id,stem) {
    const bundle=await evaluate('state.bundle');
    pins[stem]=[bundle.sha256,bundle.payment_signoff.sha256];
    const api=await evaluate('Team.cases()');
    await verifyArchive(ctx,root+api+'/'+id+'/reports/1/bundle',stem,pins[stem]);
  }
  async function supplement(id,expected,oldDoc,newFile,note) {
    await signedIn('employee');await call('Page.navigate',{url:app+'reimbursements'});
    await click('#reimbursements [data-returned-payment="'+id+'"]');
    await wait('state.detail?.id==='+js(id)+' && state.detail.can_review===false && !state.bundle','employee opens the signed return');
    assert.equal(await evaluate(q('#case-status')+'.textContent'),'待我补件');
    assert.equal(await evaluate(q('#progress-panel')+'.hidden'),true);
    assert.equal(await evaluate(q('#payment-outcome')+'.hidden'),true);
    assert.ok(await evaluate(q('#case-panel .panel')+'.textContent.includes(state.detail.decisions.at(-1).reviewer)'), 'the employee sees the signer on their finance decision');
    const items=await evaluate('state.detail.decisions.at(-1).return_items');
    assert.deepEqual(items.map(i=>i.payee),expected);
    assert.equal(await evaluate(q(publicList)+'.querySelectorAll("[data-return-line]").length'),1);
    if(expected.length===2) {
      assert.ok(items[0].requirement.includes('200.00') && items[1].requirement.includes('300.00'));
      await inspect(ctx,1440,publicList,'initial-return-employee');
    }
    await click('#supplement-family .panel-head button');
    if(expected.length===2) {
      await size(ctx,390);
      const entry='#return-expense [data-return-finding="'+items[1].finding+'"] .return-source';
      await click(entry+' summary');await wait(q(entry+' figure img')+'?.naturalWidth>0','employee reads the second page');
      assert.ok(await evaluate(q(entry+' summary')+'.textContent.includes("第 2 页第 3 行") && '+q(entry+' blockquote')+'.textContent.includes("1700.00")'));
      await checkVisiblePageTools(ctx,'#upload-dialog');await inspect(ctx,390,entry,'initial-return-original');
      await size(ctx,1440);
    }
    await click('#retain-files input[value="'+oldDoc+'"]');await upload([newFile]);
    await fill('#supplement-note',note);await click('#submit-files');
    await wait('state.detail?.supplement_of?.id==='+js(id),'employee has submitted the new payment');
    return evaluate('state.detail.id');
  }

  await upload([fixture.short_first,files[1]]);
  await designate(0,'invoice','[data-use-allocation="1"]');await designate(1,'invoice','[data-use-allocation="2"]');
  await click('#submit-files');await wait('state.detail?.id && state.detail.can_review===false','submitted two original invoices');
  const first=await evaluate('state.detail.id'),issued=await finance(first);
  const checks=issued.report.findings.filter(f=>f.rule==='F09' && f.status==='issue').map(f=>f.id);
  assert.equal(checks.length,2);
  await signReturn(checks,'请按现场服务费的两笔收款分配分别补交票据。');await archive(first,'initial-return');
  const next=await supplement(first,parts.map(p=>p.name),'d01',files[0],'先补交甲方 3,000 元的发票。');
  const second=await finance(next),follow=second.report.supplement.return_items_followup.items;
  assert.deepEqual(follow.map(i=>[i.returned.payee,i.status]),[[parts[0].name,'ok'],[parts[1].name,'issue']]);
  await click(panel+' > summary');assert.equal(await evaluate(q(panel)+'.querySelectorAll("[data-return-line]").length'),1);
  const issue=panel+' [data-return-comparison="'+checks[1]+'"]';
  await click(issue+' > summary');
  await revisitRequirement(ctx,{old:follow[1].returned,current:follow[1].expense,basis:second.sha256,originRev:1,facet:issue+' > summary'});
  assert.equal(await evaluate(q(panel+' [data-return-member="'+follow[0].returned.expense+'"]')+'===null'),true);
  assert.ok(await evaluate(q(issue)+'.innerText.includes("1700.00")'));
  assert.ok(await evaluate(q(issue+' [data-same-return-rows]')+'?.innerText.includes("两版引用相同原文")'));
  assert.equal(await evaluate('[...'+q(issue)+'.querySelectorAll("blockquote")].filter(b=>b.textContent.includes("1700.00")).length'),1);
  const links=await evaluate('[...'+q(issue)+'.querySelectorAll(".review-source-link")].map(a=>a.href)');
  assert.equal(new URL(links[0]).pathname,new URL(workpaper(first)).pathname);
  assert.equal(new URL(links.at(-1)).pathname,new URL(workpaper(next)).pathname);
  await inspect(ctx,1440,panel,'initial-return-followup');
  await signReturn([follow[1].finding],'乙方仍差 300 元，请补交乙方本项服务票据。');await archive(next,'initial-partial-return');
  const final=await supplement(next,[parts[1].name],'d01',files[2],'补交乙方 2,000 元的发票。');
  const corrected=await finance(final);
  assert.deepEqual(corrected.report.supplement.return_items_followup.items.map(i=>[i.returned.payee,i.status]),[[parts[1].name,'ok']]);
  assert.deepEqual(corrected.expense_review.approval_holds,[]);
  for(const f of corrected.report.findings.filter(f=>f.status!=='ok')) {
    const entry={key:crypto.randomUUID(),sha256:corrected.sha256,finding:f.id,action:'review',expected:0,
      reviewer:'演练财务',note:'隔离用例已核对此项检查和相应的材料。'};
    await evaluate('post(Team.cases()+"/"+state.detail.id+"/reports/1/review-log",'+js(entry)+')');
  }
  await call('Page.reload',{ignoreCache:true});await wait('state.bundle?.report.case_id==='+js(final)+' && !PaymentReviewLog.pending(state.bundle).length','remaining financial checks recorded');
  await click('#payment-outcome .primary');await click('#review-decision input[value=approve]');
  if(!workspace) await fill('#reviewer','演练初核财务');
  await fill('#review-note','两份发票分别与两笔分配相符，已对照补件原文。');await click('#submit-review');
  await wait('state.bundle?.payment_signoff?.decision==="approve"','finance signs the corrected whole payment');
  await archive(final,'initial-approved');
  await signedIn('employee');
  for(const [id,outcome] of [[first,'已提交补件'],[final,'付款审核通过']]) {
    await call('Page.navigate',{url:app+(workspace?'':'employee/')+'case/'+id});
    await wait('state.detail?.id==='+js(id)+' && state.detail.can_review===false','employee revisits the archived application');
    assert.equal(await evaluate(q('#case-status')+'.textContent'),outcome);
    assert.equal(await evaluate(q('#progress-panel')+'.hidden'),true);
  }
  if(process.env.AUDIT_UI_SHOTS) await writeFile(join(process.env.AUDIT_UI_SHOTS,'initial-pins.json'),JSON.stringify(pins));
  console.log('PASS · 初核整单退回两笔分配、分两次补齐、财务逐项对照并签收 · '+(workspace?'企业':'本机'));
}
