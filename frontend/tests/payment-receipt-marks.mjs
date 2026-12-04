import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import {controls,submitPayment} from './payment-service-period.mjs';
import {inspect,openPageTools,openFeedback,size} from './review-screen.mjs';

const js=JSON.stringify,q=s=>'document.querySelector('+js(s)+')';
export async function checkReceiptMarks(ctx,fixture) {
  const {root,call,evaluate,wait}=ctx,wid=fixture.workspace,{click,fill}=controls(ctx);
  if(process.env.AUDIT_UI_SHOTS) await mkdir(process.env.AUDIT_UI_SHOTS,{recursive:true});
  const id=await submitPayment(ctx,fixture),prefix=wid?'/w/'+wid:'',paper=k=>root+prefix+'/workpaper/'+k;
  const login=async role=>{if(wid){await evaluate('post("/api/auth/login",'+js({login:'expense-'+role,password:'synthetic-expenses-17'})+')');await evaluate('Team.load()');}};
  async function go(k) {
    await call('Page.navigate',{url:paper(k)});await wait('state.detail?.id==='+js(k)+' && state.bundle?.rev===1','issued payment '+k,90000);
    const f=await evaluate('state.bundle.report.findings.find(x=>x.rule==="F14" && x.fee_acceptance.expense==="payment/expense/1/2")');
    const card='#chat-inspection [data-chat-finding="'+f.id+'"]';
    await call('Page.navigate',{url:paper(k)+'?'+new URLSearchParams({rev:1,payrow:1,quality_fee:f.fee_acceptance.expense,quality_tab:'rules'})});
    await wait(q(card)+'?.getClientRects().length','own receipt finding');if(!await evaluate(q(card)+'.open')) await click(card+' > summary');
    const pin=card+' [data-receipt-finding] button[data-receipt-reader]';await wait(q(pin)+'?.getClientRects().length','receipt review on this fee');await click(pin);
    await wait(q('#receipt-mark-dialog[open] .receipt-mark-paper img')+'?.naturalWidth','trusted source opened');return f;
  }
  const dlg='#receipt-mark-dialog',picker='#receipt-printed-location';
  const original=await go(id);assert.equal(await evaluate(q(picker)+'.options.length'),6);
  await evaluate(q(picker)+'.value="1";'+q(picker)+'.dispatchEvent(new Event("change"))');
  const claim='原页记载历史项目空间迁移 12 个已完成，请提供这条费用的迁移明细和签认依据。';
  await fill('#receipt-mark-note',claim);
  await inspect(ctx,1440,dlg,'receipt-table-quantity');await click('[data-mark-save]');
  await wait(q(dlg+' [data-receipt-mark]')+'?.getClientRects().length','durable receipt mark');
  const pin=await evaluate(q(dlg+' [data-receipt-mark]')+'.href');
  await call('Page.navigate',{url:pin});await wait(q(dlg+' .receipt-mark-form blockquote')+'?.textContent.includes("12 个")','saved row opened by its actual URL');
  await openPageTools(ctx);
  assert.ok(await evaluate(q('#modal-tools')+'?.closest("dialog")?.id==="receipt-mark-dialog" || '+q('#page-tools')+'?.closest("dialog")?.id==="receipt-mark-dialog"'));
  await evaluate('if(document.querySelector("#page-tools").open) document.querySelector("#page-tools-toggle").click()');
  await openFeedback(ctx);
  const feedback='演练 · 保留验收单上这一行的数量原样。';await fill('#walk-text',feedback);await click('#walk-save');
  await wait('!'+q('#walk-dialog')+'.open && '+q(dlg)+'.open','stored walkthrough returns to the same receipt');
  const note=await evaluate('api(Team.apiPath("/walkthrough")).then(x=>x.notes.find(n=>n.text==='+js(feedback)+'))');
  assert.equal(note.context.receipt_mark,new URL(pin).searchParams.get('receipt_mark'));
  await call('Page.navigate',{url:root+'/app#'+(wid?'w/'+wid+'/':'')+'desk'});
  await wait(q('#desk:not([hidden])')+'?.getClientRects().length','return to payment desk');
  await openFeedback(ctx);
  await wait(q('#walk-dialog')+'?.open && !'+q('#walk-saved')+'.disabled && '+q('#walk-saved')+'.getClientRects().length','saved notebook loaded');
  await click('#walk-saved');
  const revisit='#walk-history a[href*="receipt_mark='+note.context.receipt_mark+'"]';
  await click(revisit);
  await wait(q(dlg+'[open] blockquote')+'?.textContent.includes("历史项目空间迁移")','walkthrough history reopens the original receipt row');
  const signedRegion=await evaluate('state.bundle.review_log.entries.find(e=>e.seq==='+Number(note.context.receipt_mark)+').visual.region.join(",")');
  await wait(q(dlg+' .receipt-mark-paper')+'?.dataset.region==='+js(signedRegion),'walkthrough opens the exact saved region');
  await wait(q('#payment-information [data-receipt-fields]')+'?.textContent.includes("数量12 个")','native quantity in the linked document fields');
  await click(dlg+' [data-mark-return]');await wait(q('#review-dialog[open] #review-return-target')+'?.textContent.includes("核图")','selected position in return decision');
  if(!wid) await fill('#reviewer','合成复核财务');await click('#submit-review');
  await wait('state.detail?.decisions.some(d=>d.return_target?.observation)','signed returned visual');
  await login('employee');await call('Page.navigate',{url:paper(id)});
  await wait(q('#supplement-family [data-return-mark]')+'?.getClientRects().length','employee opens returned observation');
  if(wid) assert.equal(await evaluate('fetch('+js('/api'+prefix+'/cases/'+id+'/reports/1/receipt-marks')+').then(r=>r.status)'),403);
  await click('#supplement-family .panel-head button');await size(ctx,390);
  await wait(q('#return-expense [data-return-mark]')+'?.getClientRects().length','returned selection in employee intake');
  await click('#return-expense [data-return-mark] summary');await wait(q('#return-expense [data-return-mark] img')+'?.naturalWidth','employee reads the same physical page');
  await wait(q('#return-expense .receipt-mark-cut')+'?.naturalWidth>0','enlarged verified crop for employee');const crop=await evaluate(q('#return-expense [data-return-mark] a')+'.href');assert.equal(await evaluate('fetch('+js(crop)+').then(r=>r.headers.get("content-type"))'),'image/png');
  await click('#return-expense [data-crop-zoom]');
  await wait('(()=>{const v='+q('#return-expense .receipt-crop-viewport')+';return v.scrollLeft>0 && v.scrollWidth>=v.clientWidth*1.95})()','employee can pan the magnified original on a phone');
  await inspect(ctx,390,'#return-expense [data-return-mark]','employee-marked-table');
  await size(ctx,1440);await click('#retain-files input[value="d03"]');await fill('#supplement-note','补交迁移实际交付的扫描件。');
  const {root:dom}=await call('DOM.getDocument'),{nodeId}=await call('DOM.querySelector',{nodeId:dom.nodeId,selector:'#upload-files'});
  await call('DOM.setFileInputFiles',{nodeId,files:[fixture.replacement]});await click('#submit-files');
  await wait('Team.route().page.startsWith("case/") && Team.route().page!=="case/'+id+'"','employee submitted replacement');const child=await evaluate('Team.route().page.slice(5)');
  await login('auditor');const replacement=await go(child);assert.notEqual(replacement.status,'ok');assert.equal(await evaluate(q(picker)+'===null'),true);
  await size(ctx,390);await click(dlg+' [data-select-region]');
  await evaluate(`(()=>{const s=document.querySelector('.receipt-mark-paper');const key=(key,shiftKey=false)=>s.dispatchEvent(new KeyboardEvent('keydown',{key,shiftKey,bubbles:true}));key('ArrowLeft',true);key('ArrowLeft',true);key('ArrowLeft',true);key('ArrowLeft',true);for(let i=0;i<4;i++)key('ArrowLeft');key('ArrowUp',true);key('ArrowUp');key('ArrowUp');key('Enter');for(let i=0;i<8;i++)key('ArrowRight',true);for(let i=0;i<4;i++)key('ArrowRight');for(let i=0;i<9;i++)key('ArrowDown');key('Enter');})()`);
  await wait(q(dlg+' .receipt-mark-paper')+'?.dataset.region','scan area selected by keyboard');
  await fill('#receipt-mark-note','扫描件列出迁移 9 个已完成、3 个待整改，请核对尚欠的复验。');
  await click(dlg+' [data-crop-zoom]');await wait(q(dlg+' .receipt-crop-viewport[data-magnified]')+'?.scrollLeft>0','magnified scan quantities on a phone');
  await inspect(ctx,390,dlg,'receipt-scan-selection');await click('[data-mark-save]');
  await wait(q(dlg+' [data-receipt-mark]')+'?.getClientRects().length','saved checked scan');
  const scan=await evaluate('state.bundle.review_log.entries.find(e=>e.visual)?.visual');assert.ok(scan.region_rgb_sha256 && !scan.printed);
  const newPin=await evaluate(q(dlg+' [data-receipt-mark]')+'.href');await click(dlg+' [data-close]');await size(ctx,1440);
  const diff='#chat-inspection [data-expense-followup="matched"]';await wait(q(diff+' [data-receipt-mark]')+'?.getClientRects().length','old receipt mark in current fee comparison');
  assert.deepEqual(await evaluate('[...'+q(diff)+'.querySelectorAll("[data-receipt-mark]")].map(a=>a.href)'),[pin,newPin]);
  await wait('[...'+q(diff)+'.querySelectorAll("img.receipt-mark-cut")].every(i=>i.naturalWidth>0)','both checked pixel strips in re-review');
  const center='#payment-original [data-receipt-mark]';
  await wait(q(center)+'?.href==='+js(newPin)+' && '+q('#payment-original')+'.dataset.reviewPage==="d03/p1"','workbench synchronizes the actual receipt with the AI card');
  await wait(q('#payment-original [data-native-page="d03/p1"] svg rect')+'?.getAttribute("width")>0','selected region highlighted on the full original');
  const reading='#payment-information [data-receipt-fields]';
  await wait(q(reading)+'?.textContent.includes("核对位置项目与数量")','scan context belongs to the selected fee');
  assert.ok(!await evaluate(q(reading)+'.textContent.includes("验收结果")'),'scan results require the original');
  await inspect(ctx,1440,diff,'receipt-mark-comparison');
  await click(center);await wait(q(dlg+'[open] .receipt-mark-paper')+'?.dataset.region==='+js(scan.region.join(',')),'middle preview leads back to the precise finance note');
  for(const [line,member] of [[1,'payment/expense/1/1'],[3,'payment/expense/2/1']]) {
    await click(dlg+' [data-close]');await click('#payment-row-nav [data-expense-tab="'+line+'"]');
    await wait(q('#payment-sheet')+'.dataset.expenseLine==='+js(String(line))+' && '+q('.batch-sheet [data-split-key="'+member+'"]')+
      ' && !'+q(reading)+' && !'+q(center),'another expense cannot inherit the migration receipt observation');
    if(line===1) {
      await call('Page.navigate',{url:newPin});
      await wait(q(dlg+'[open] .receipt-mark-paper')+'?.dataset.region==='+js(scan.region.join(',')),'reopen the migration scan for the other payee check');
    }
  }
  console.log('验收表三列原行、员工原选区补件、扫描复验、跨版回访通过 · '+(wid?'企业':'本机'));
}
