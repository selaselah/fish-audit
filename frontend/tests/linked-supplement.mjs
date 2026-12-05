import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {controls} from './payment-service-period.mjs';
import {verifyArchive} from './payment-signoff-holds.mjs';
import {checkVisiblePageTools,inspect,size} from './review-screen.mjs';
import {revisitRequirement,revisitSource} from './return-requirement-location.mjs';

const js=JSON.stringify;
const q=selector=>'document.querySelector('+js(selector)+')';

export async function checkLinkedSupplement(ctx,{id,paper,api,signedIn,items,issued,signoff,workspace}) {
  const {call,evaluate,wait,scratch}=ctx,{click,fill}=controls(ctx);
  const manual=process.argv.includes('--manual-supplement');
  assert.equal(await evaluate('state.detail.decisions.at(-1).return_basis'),issued);
  await click('#supplement-family .panel-head button');
  const field=key=>'#return-expense select[data-return-allocation="'+key+'"]';
  const option=(selector,line,part)=>selector+' option[data-expense="'+line+'"][data-allocation="'+part+'"]';
  for(const item of items) assert.equal(await evaluate(q(field(item.expense))+'.value'),'');
  await fill('[data-batch-line]:nth-child(3) [data-batch-field=description]','设备调试费');
  await fill('#supplement-note','原费用 3 的 800 元实际为设备调试费，沿用乙方发票第 7 行。');
  if(!await evaluate(q('#attachment-use-editor')+'.open')) await click('#attachment-use-editor > summary');
  await wait(q('#attachment-use-file option[value="retain/d02"]')+'?.isConnected','retained invoice available for declaration');
  await fill('#attachment-use-file','retain/d02');
  assert.equal(await evaluate(q('#attachment-use-file')+'.value'),'retain/d02');
  await fill('#attachment-use-scope','payment');await fill('#attachment-use-scope','specific');
  await click('#attachment-use-targets [data-use-expense="2"][data-use-allocation="2"]');
  await click('#attachment-use-targets [data-use-expense="3"][data-use-allocation="1"]');
  if(!manual) {
    if(workspace) {
      const selector=field(items[1].expense);
      const last='[data-batch-line]:nth-child(4)';
      await click('#add-batch-expense');await fill(last+' [data-batch-field=description]','待移除费用');
      await evaluate(q(selector)+'.focus()');
      const removed=await evaluate(q(option(selector,4,1))+'.value');
      await fill(selector,removed);await click(last+' [data-remove-expense]');await click('#submit-files');
      await wait(q('#upload-error')+'.textContent.includes("已指定的本次分配被移除")','employee must revisit the removed target');
      await click('#add-batch-expense');await evaluate(q(selector)+'.focus()');
      assert.notEqual(await evaluate(q(option(selector,4,1))+'.value'),removed);
      assert.equal(await evaluate(q(selector)+'.value'),removed);
      await click(last+' [data-remove-expense]');
    }
    for(const [i,item] of items.entries()) {
      const selector=field(item.expense),current=option(selector,i+2,i?1:2);
      await evaluate(q(selector)+'.focus()');
      const value=await evaluate(q(current)+'.value');
      await fill(selector,value);
      assert.equal(await evaluate(q(selector)+'.value'),value);
    }
    await evaluate(q(field(items[0].expense))+'.focus()');
    assert.equal(await evaluate(q(option(field(items[0].expense),3,1))+'.disabled'),true);
    await inspect(ctx,1440,field(items[1].expense),'supplement-application');
    await checkVisiblePageTools(ctx,'#upload-dialog');
  }
  await click('#submit-files');
  await wait('state.detail?.supplement_of?.id==='+js(id)+' || '+q('#upload-error')+'.textContent','employee submits the corrected payment',30000);
  assert.equal(await evaluate(q('#upload-error')+'.textContent'),'');
  const child=await evaluate('state.detail.id');
  const currentApi=api.replace(id,child);
  const declared=await evaluate('state.detail.payment_request.allocation_links || null');
  if(manual) assert.equal(declared,null);
  else {
    assert.deepEqual(declared,{parent:id,rev:1,basis:issued,items:[
      {previous:items[0].expense,expense:2,allocation:2},{previous:items[1].expense,expense:3,allocation:1}]});
    await click('#supplement-family [data-submitted-allocations] > summary');
    assert.match(await evaluate(q('#supplement-family [data-declared-allocation="3/1"]')+'.innerText'),/现场服务费 → 设备调试费/);
  }
  await signedIn('auditor');await call('Page.navigate',{url:paper.replace(id,child)+'?rev=1'+(manual?'':'&expense_line=3&quality_tab=rules')});
  await wait('state.bundle?.report?.supplement?.return_items_followup?.items.length===2','finance compares both signed requirements',90000);
  const childHash=await evaluate('state.bundle.sha256');
  const comparisons=await evaluate('state.bundle.report.supplement.return_items_followup.items');
  assert.deepEqual(comparisons.map(c=>c.state),Array(2).fill(manual?'ambiguous':'matched'));
  assert.deepEqual(await evaluate('state.bundle.report.findings.filter(f=>f.rule==="F09").map(f=>f.status)'),Array(4).fill('ok'));
  assert.equal(await evaluate('state.detail.decisions.length'),0);
  const pane='#chat-inspection .peer-return-comparison';
  const overview='#chat-inspection .quality-recheck';
  const expected=manual?'unmapped':'ok';
  await wait(q(overview+' [data-recheck-count="'+expected+'"]')+'?.getClientRects().length','matched and ambiguous rechecks are distinguished before expanding');
  assert.equal(await evaluate(q(overview+' [data-recheck-count="'+expected+'"]')+'.innerText'),manual?'待人工对应 2':'相符 1');
  if(manual) {
    await call('Page.navigate',{url:paper.replace(id,child)+'?rev=1&expense_line=3&quality_tab=rules'});
    await wait('PaymentRows.line()?.number===3','open identically named current expense');
    assert.equal(await evaluate(q(overview)+'===null'),true);
    await call('Page.navigate',{url:paper.replace(id,child)+'?rev=1'});
    await wait(q(overview+' [data-recheck-count=unmapped]')+'?.isConnected','unassigned requirements stay on the whole payment');
  }
  await click(pane+' > summary');
  if(manual) {
    assert.ok(comparisons.every(c=>!c.expense && !c.declaration && !c.finding));
    assert.match(await evaluate(q(pane)+'.innerText'),/待人工对应/);
    const slots=comparisons.map(c=>pane+' [data-return-member="'+c.returned.expense+'"] [data-return-comparison="'+c.returned.finding+'"]');
    for(const slot of slots) await click(slot+' > summary');
    await revisitRequirement(ctx,{old:comparisons[1].returned,basis:childHash,originRev:1,facet:slots[1]+' > summary'});
    assert.equal(await evaluate(q(slots[0])+'.open'),false);
    assert.equal(await evaluate(q(slots[1])+'?.innerText.includes("人工对应")'),true);
    assert.equal(await evaluate(q('#chat-ask-scope')+'.value'),'payment/request');
    await revisitSource(ctx,{card:slots[1],old:comparisons[1].returned,basis:childHash,token:'previous.1',
      source:comparisons[1].returned.sources[0],edition:1,fromQuote:true});
  } else {
    const member=items[1];
    const check=pane+' [data-return-comparison="'+member.finding+'"]';
    for(const [i,c] of comparisons.entries()) {
      assert.equal(c.expense,items[i].expense);assert.equal(c.status,'ok');
      assert.deepEqual(c.returned.sources.map(s=>s.line),[6,5]);
      assert.deepEqual(c.sources.map(s=>s.line),[6+i,5]);
      assert.equal(c.sources[0].source_sha256,c.returned.sources[0].source_sha256);
    }
    assert.deepEqual(comparisons[1].declaration.changes,[{field:'description',before:'现场服务费',after:'设备调试费'}]);
    assert.deepEqual(comparisons[0].declaration.changes,[]);
    assert.equal(await evaluate(q(pane)+'.querySelectorAll("[data-return-comparison]").length'),1);
    assert.match(await evaluate(q(pane)+'.innerText'),/提单人指定对应/);
    await click(check+' > summary');
    const links=await evaluate('[...'+q(check)+'.querySelectorAll("a")].map(a=>a.href)');
    assert.ok(links.some(h=>h.includes(id) && h.includes('walkline=6')));
    assert.ok(links.some(h=>h.includes(child) && h.includes('walkline=7')));
    const group=pane+' [data-return-member="'+member.expense+'"]';
    await inspect(ctx,1440,group,'supplement-review');
    await size(ctx,390);await click('#payment-chat-open');
    if(!await evaluate(q(pane)+'.open')) await click(pane+' > summary');
    if(!await evaluate(q(check)+'.open')) await click(check+' > summary');
    await checkVisiblePageTools(ctx,'#payment-chat-drawer');await inspect(ctx,390,group,'supplement-review');
    await click(check+' a[href*="'+child+'"][href*="walkline=7"]');
    await wait(q('#page-dialog')+'.open && state.bundle?.report.case_id==='+js(child)+' && Team.route().params.get("walkline")==="7"','current corrected line on the original invoice');
    await checkVisiblePageTools(ctx,'#page-dialog');
    await call('Page.navigate',{url:links.find(h=>h.includes(id) && h.includes('walkline=6'))});
    await wait(q('#page-dialog')+'.open && state.bundle?.sha256==='+js(issued)+' && Team.route().params.get("walkline")==="6"','old line on the signed original invoice');
    await size(ctx,1440);await call('Page.navigate',{url:paper.replace(id,child)+'?rev=1&expense_line=3'});
    await click('.batch-sheet [data-split-key="'+member.expense+'"] td:last-child button');
    await wait(q('#chat-ask-scope option[value="'+member.expense+'"]')+'?.isConnected','selected allocation offered in the composer');
    await fill('#chat-ask-scope',member.expense);
    await fill('#chat-question','凭更正的发票和提单人指定的分配，能证明这笔 800 元已经转给乙方了吗？');
    await wait('!'+q('#chat-send')+'.disabled','corrected allocation ready for a question');await click('#chat-send');
    const turn='#chat-turns [data-ask-scope="'+member.expense+'"]';
    await wait(q(turn)+'?.textContent.includes("实际转账情况待核实")','a corrected invoice cannot establish bank execution');
    assert.equal(await evaluate(q(turn)+'.querySelectorAll("[data-chat-finding]").length'),0);
  }
  await verifyArchive(ctx,currentApi+'1/bundle','linked-supplement');
  await writeFile(join(process.env.AUDIT_UI_SHOTS || scratch,'pins.json'),JSON.stringify({
    parent:id,child,issued,signoff,childHash,manual,items:items.map(i=>i.finding)}));
  console.log('PASS · 整单补件后两笔同名分配 · '+(manual?'待人工对应':'员工指定、新旧原行与本次检查')+' · '+(workspace?'企业':'本机'));
}
