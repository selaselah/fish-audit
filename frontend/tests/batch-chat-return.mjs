import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {controls} from './payment-service-period.mjs';
import {checkVisiblePageTools,inspect,openFeedback,size} from './review-screen.mjs';
import {verifyArchive} from './payment-signoff-holds.mjs';

const js=JSON.stringify;
const q=selector=>'document.querySelector('+js(selector)+')';
const expense='payment/expense/2/2',documentKey='document/d02';
const turn=scope=>'#chat-turns [data-ask-scope="'+scope+'"]';
const amount=turn(documentKey)+' [data-answer-allocation="'+expense+'"]';
const form='#review-return-items',dialog='#review-dialog';

export async function checkChatReturn(ctx,fixture,{id,paper,api,app,signedIn,first,second,upload,designate,workpaper}) {
  const {call,evaluate,wait,scratch}=ctx,{click,fill}=controls(ctx);
  const mismatch=process.argv.includes('--chat-mismatch'),fromInvoice=process.argv.includes('--from-chat-invoice');
  const retry=process.argv.includes('--chat-return-retry');
  const finding=(key,rule)=>second.report.findings.find(f=>f.rule===rule && f.evidence.includes(key)).id;
  const invoice=finding(expense,'F09'),contract=finding(expense,'F13'),other=finding('payment/expense/1/1','F13');
  const contractCard=turn(expense)+' [data-chat-finding="'+contract+'"]';
  const option=id=>form+' [data-return-finding="'+id+'"] input';
  const reviewed=id=>'#chat-inspection [data-chat-finding="'+id+'"][open]';
  const chosen=()=>evaluate('[...document.querySelectorAll('+js(form+' input:checked')+')].map(e=>e.value).sort()');
  async function ask(text) {
    await fill('#chat-question',text);
    await wait('!'+q('#chat-send')+'.disabled','chat accepts a new question');
    await click('#chat-send');
  }
  assert.ok(!['8000','8010'].includes(new URL(paper).port));
  assert.equal(second.rev,2);
  await size(ctx,1440);
  await call('Page.navigate',{url:paper+'?rev=1&expense_line=1'});
  await wait('state.bundle?.rev===1 && PaymentRows.line()?.number===1','viewing another payee on the archived edition');
  await click('#chat-history-view');
  await wait(q(amount)+'?.isConnected','historical invoice answer');
  assert.ok(!await evaluate(q(amount+' [data-chat-return]')));
  const link=await evaluate(q(amount+' .scoped-chat-rule')+'.href');
  const historical=new URL(link).searchParams;
  assert.deepEqual(['rev','payrow','finding'].map(k=>historical.get(k)),['1','2',invoice]);
  await call('Page.navigate',{url:link});
  await wait('PaymentRows.line()?.number===3 && '+q(reviewed(invoice))+'?.getClientRects().length','copied historical link opens the correct fee and rule');
  assert.ok(!await evaluate(q(reviewed(invoice)+' [data-return-allocation]')));

  await call('Page.navigate',{url:paper+'?rev=2&payrow=2&quality_fee='+encodeURIComponent(expense)+'&quality_tab=rules'});
  await wait('state.bundle?.rev===2 && '+q('#chat-ask-scope')+'.value==='+js(expense),'same allocation in current edition');
  await ask('这笔设备调试费还缺什么合同交付依据？');
  await wait(q(contractCard)+'?.isConnected','current contract answer');
  await click('#payment-original [data-payment-file="d02"]');await fill('#chat-ask-scope',documentKey);
  await ask('这张发票支持全部哪些费用？');
  await wait(q(amount)+'?.isConnected','current invoice answer');
  await click('#payment-row-nav [data-expense-tab="1"]');await click('#chat-history-view');
  assert.equal(await evaluate('PaymentRows.line().number'),1);
  assert.equal(!!await evaluate(q(amount+' [data-chat-return]')),mismatch);
  if(fromInvoice) {
    assert.ok(mismatch);
    await click(amount+' .scoped-chat-rule');
    await wait('PaymentRows.line()?.number===3 && '+q(reviewed(invoice))+'?.getClientRects().length','amount badge selects the actual allocation in the workbench');
    await click('#payment-row-nav [data-expense-tab="1"]');await click('#chat-history-view');
  }
  if(retry) {
    const requested=new URL(api+'2/return-items');
    requested.searchParams.set('basis',second.sha256);
    await evaluate('(()=>{const original=window.fetch;window.fetch=function(input,...rest){'+
      'if(new URL(input instanceof Request?input.url:input,location.href).href==='+js(requested.href)+'){'+
      'window.fetch=original;return Promise.resolve(Response.json({error:"暂时无法读取补件事项"},{status:503}));}'+
      'return original.call(window,input,...rest);};})()');
  }
  await click(fromInvoice?amount+' [data-chat-return]':contractCard+' .delivery-scope-card button');
  await wait(q(dialog)+'.open && !'+q(form)+'.hidden','whole-payment draft started from the original answer');
  const manual='请核实所选费用事项后补交资料。';
  if(retry) {
    await wait(q(form)+'?.innerText.includes("读取失败")','unavailable items can be retried');
    await fill('#review-note',manual);
    assert.ok(!await evaluate('state.review.returnPicker.ready'));
    await click('#submit-review');
    assert.match(await evaluate(q('#review-error')+'.textContent'),/补件事项读取后/);
    assert.equal(await evaluate('state.detail.decisions.length'),0);
    await click(form+' .initial-return-picker button');
  }
  await wait('state.review?.returnPicker?.ready && '+q(option(fromInvoice?invoice:contract))+'?.isConnected','issued return items are available');
  assert.equal(await evaluate('state.review.returnPicker.basis'),second.sha256);
  assert.equal(await evaluate(q('#review-error')+'.textContent'),'');
  const initial=mismatch?(fromInvoice?[invoice]:[invoice,contract]):[contract];
  assert.deepEqual(await chosen(),initial.toSorted());
  assert.ok(!await evaluate(q(option(other))+'.checked'));
  const add=form+' .optional-return-items';
  await click(add+' > summary');
  if(fromInvoice) await click(option(contract));
  if(!mismatch) await click(option(other));
  const expected=mismatch?[invoice,contract]:[contract,other];
  assert.deepEqual(await chosen(),expected.toSorted());
  if(retry) assert.equal(await evaluate(q('#review-note')+'.value'),manual);
  else assert.ok((await evaluate(q('#review-note')+'.value')).includes('2 项'));
  await click(add+' > summary');
  if(mismatch && !fromInvoice) {
    assert.match(await evaluate(q(form+' [data-return-finding="'+invoice+'"]')+'.innerText'),/750\.00.*50\.00/u);
    await inspect(ctx,1440,form,'chat-return-finance','center');
    for(const width of [320,390]) {
      await size(ctx,width);await checkVisiblePageTools(ctx,dialog);
      const separate=await evaluate('(()=>{const confirm=document.querySelector("#submit-review").getBoundingClientRect();'+
        'const tools=document.querySelector("#review-dialog .modal-page-tools").getBoundingClientRect();'+
        'return confirm.right<=tools.left || tools.right<=confirm.left || confirm.bottom<=tools.top || tools.bottom<=confirm.top;})()');
      assert.ok(separate,'global page tools leave the confirmation unobstructed at '+width);
    }
    await openFeedback(ctx);await wait(q('#walk-dialog')+'.open','feedback over the return draft');await click('#walk-close');
    await wait(q(dialog+' #page-tools-toggle')+'?.getClientRects().length','tools return to the draft');
    await click('#page-tools-toggle');assert.ok(await evaluate(q('#page-tools')+'.open'));await click('#page-tools-toggle');
    assert.deepEqual(await chosen(),expected.toSorted());
    await inspect(ctx,390,form,'chat-return-finance','center');
  }
  if(!fixture.workspace) await fill('#reviewer','演练财务');
  await fill('#review-note',manual);await click('#submit-review');
  await wait('state.bundle?.payment_signoff?.decision==="return"','auditor confirmed the whole-payment return');
  const signed=await evaluate('state.bundle.payment_signoff');
  assert.deepEqual(await evaluate('state.detail.decisions.at(-1).return_items.map(i=>i.finding).sort()'),expected.toSorted());
  assert.equal(await evaluate('state.detail.decisions.at(-1).note'),manual);
  await size(ctx,1440);await click('#chat-history-view');
  await wait(q(amount)+'?.isConnected && !'+q(amount+' [data-chat-return]'),'signed edition keeps its answer and closes the return action');
  const pins=[second.sha256,signed.sha256];
  await verifyArchive(ctx,api+'2/bundle','chat-return-signed',pins);
  const archives={original:first.sha256,returned:pins,items:expected};

  await signedIn('employee');await call('Page.navigate',{url:app+'reimbursements'});
  await click('#reimbursements [data-returned-payment="'+id+'"]');
  await wait('state.detail?.id==='+js(id)+' && state.detail.can_review===false && state.detail.decisions.at(-1)?.return_items?.length===2','employee receives only the signed issues');
  const items=await evaluate('state.detail.decisions.at(-1).return_items');
  assert.deepEqual(items.map(i=>i.finding).sort(),expected.toSorted());
  const missing=items.find(i=>i.finding===contract),part=fixture.request.expense_lines[2].allocations[0];
  assert.deepEqual([missing.expense_line,missing.expense,missing.payee,missing.amount,missing.reference,missing.sources],
    [3,expense,part.name,'800.00',part.reference,[]]);
  await click('#supplement-family .panel-head button');
  const employee='#return-expense [data-return-finding="'+invoice+'"]';
  if(mismatch) {
    const item=items.find(i=>i.finding===invoice);
    assert.ok(item.requirement.includes('750.00') && item.requirement.includes('50.00'));
    assert.deepEqual(item.sources.map(s=>[s.doc,s.page,s.line]),[['d02',1,7],['d02',1,5]]);
    await click(employee+' .return-source > summary');
    await wait(q(employee+' .return-source img')+'?.naturalWidth>0','employee can view the exact returned original');
    const url=new URL(await evaluate(q(employee+' img')+'.src'));
    assert.deepEqual(['return_rev','return_item','return_line'].map(k=>url.searchParams.get(k)),['2',invoice,'7']);
    await size(ctx,390);await inspect(ctx,390,employee,'chat-return-employee','start');
  } else {
    assert.equal(items.find(i=>i.finding===other).expense_line,1);
  }
  const endpoint=await evaluate('Team.cases()');
  const denied=await evaluate('fetch('+js(endpoint+'/'+id+'/reports/2/chat?thread=payment')+').then(r=>r.status)');
  assert.ok([403,404].includes(denied));
  if(mismatch) {
    await size(ctx,1440);await click('#retain-files input[value="d02"]');
    await upload(fixture.supplement_files);
    for(const [index,kind] of [[1,'invoice'],[2,'contract']]) {
      await designate(index,kind,'[data-use-expense="2"][data-use-allocation="2"]');
      await click('#attachment-use-targets [data-use-expense="3"]:not([data-use-allocation])');
    }
    await fill('#supplement-note','已补交乙方更正发票及列明设备调试的交付范围合同。');
    await click('#submit-files');await wait('state.detail?.supplement_of?.id==='+js(id),'new submission after both requested materials arrive');
    const child=await evaluate('state.detail.id');
    await signedIn('auditor');await call('Page.navigate',{url:workpaper(child)+'?rev=1&payrow=2&quality_fee='+encodeURIComponent(expense)+'&quality_tab=rules'});
    await wait('state.bundle?.report?.supplement?.return_items_followup?.items.length===2','finance receives a fresh comparison',45000);
    const corrected=await evaluate('state.bundle'),follow=corrected.report.supplement;
    assert.equal(follow.parent,id);assert.equal(follow.signoff_hash,pins[1]);assert.equal(follow.return_items_followup.source_rev,2);
    for(const change of follow.return_items_followup.items) {
      assert.equal(change.expense,expense);assert.equal(change.status,'ok',JSON.stringify(change));
      const current=change.sources.find(s=>change.returned.rule==='F09'?s.quote.includes('800.00'):s.quote.includes('交付项目') && s.quote.includes('设备调试费'));
      assert.ok(current,JSON.stringify(change));
      assert.ok(current.name.startsWith(change.returned.rule==='F09'?'补交':'乙方交付范围'));
    }
    assert.ok(!corrected.payment_signoff);
    await click('#chat-inspection .peer-return-comparison > summary');
    const comparison='#chat-inspection [data-return-comparison="'+contract+'"]';
    await click(comparison+' > summary');
    const source=comparison+' .review-source-link';
    const url=new URL(await evaluate(q(source)+'.href'));
    assert.deepEqual(['expense','expense_rule','walkdoc','walkpage','walkline'].map(k=>url.searchParams.get(k)),[expense,contract,'d03','1','6']);
    await click(source);await wait(q('#page-dialog')+'?.open','finance opens the contract supplied by the employee');
    assert.equal(await evaluate('Team.route().params.get("walkline")'),'6','opened original retains the line in its shareable location');
    await call('Page.reload',{ignoreCache:true});
    await wait(q('#page-dialog')+'?.open && Team.route().params.get("walkdoc")==="d03" && Team.route().params.get("walkline")==="6"','reload restores the same issued clause');
    await checkVisiblePageTools(ctx,'#page-dialog');await click('#page-dialog [data-close]');
    await wait('Team.route().params.get("quality_fee")==='+js(expense)+' && PaymentRows.line()?.number===3','closing the original returns to the corrected expense');
    const correctedAPI=ctx.root+await evaluate('Team.cases()')+'/'+child+'/reports/1/bundle';
    await verifyArchive(ctx,correctedAPI,'chat-return-corrected');
    archives.corrected=corrected.sha256;
  }
  await writeFile(join(process.env.AUDIT_UI_SHOTS || scratch,'chat-return-pins.json'),JSON.stringify(archives));
  console.log('PASS · 按对话所指分配整单退回，核对员工原件和签收事项'+(mismatch?'，补票和合同后逐项复查':'')+' · '+(fixture.workspace?'企业':'本机'));
}
