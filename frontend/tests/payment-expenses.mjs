import assert from 'node:assert/strict';
import {inspect,requestTestSummary,size} from './review-screen.mjs';

export async function checkPaymentExpenses(ctx,cid) {
  const {root,call,evaluate,wait}=ctx;
  assert.ok(!['8000','8010'].includes(new URL(root).port));
  const q=s=>'document.querySelector('+JSON.stringify(s)+')';
  const click=s=>evaluate(q(s)+'.click()');
  const paper=root+'/workpaper/'+cid+'?rev=1';
  const bundle=await (await fetch(root+'/api/cases/'+cid+'/reports/1')).json();
  const [equipment,installation]=bundle.expense_review.groups[0].lines;
  const source=installation.sources[0], archive=bundle.report.calls.pages[0].payment_expense_rects;
  const branch='#chat-inspection [data-expense-key="'+installation.key+'"]';
  await call('Page.navigate',{url:paper});
  await wait(q('#payment-sheet [data-expense-row]')+' && '+q('#chat-inspection .expense-tree'),'two expense book entries');
  for (const width of [1440,1024,768,390,320]) {
    await size(ctx,width);
    assert.deepEqual(await evaluate('[...document.querySelectorAll("#payment-sheet [data-expense-row] .expense-status")].map(b=>b.textContent)'),['相符','发现问题']);
    await click('#payment-sheet [data-expense-row="'+installation.key+'"] button');
    await wait(q(branch)+'?.open && '+q(branch+' [data-expense-source]')+'?.getClientRects().length','scoped expense result '+width);
    assert.deepEqual(await evaluate('[...'+q(branch)+'.querySelectorAll("[data-expense-rule]")].map(x=>x.dataset.expenseRule)'),installation.checks);
    assert.match(await evaluate(q(branch+' .expense-difference')+'.textContent'),/300\.00/);
    await inspect(ctx,width,branch,'itemized-quality');
    await click(branch+' [data-expense-source]');
    await wait(q('#page-dialog')+'.open && '+q('#page-content .located blockquote')+'?.textContent==='+JSON.stringify(source.quote),'original expense row');
    assert.equal(await evaluate(q('#reader-revision')+'.textContent'),'R1');
    assert.equal(await evaluate('document.querySelectorAll("#page-content .source-plane svg rect").length'),archive[String(source.line)].length);
    await click('#page-dialog [data-close]');
    await click(branch+' [data-expense-source$="/l'+source.header_line+'"]');
    await wait(q('#page-content .located blockquote')+'?.textContent==='+JSON.stringify(source.header_quote),'amount column heading');
    await click('#page-dialog [data-close]');
    await evaluate('if(document.querySelector("#payment-chat-drawer").open) document.querySelector("#chat-dismiss").click()');
  }
  await size(ctx,1440);
  await requestTestSummary(ctx);
  await wait(q('#chat-turns .expense-tree [data-expense-key="'+equipment.key+'"]')+'?.isConnected','three levels in answer');
  await click('#chat-inspect-view');
  async function confirm(line) {
    await click('#payment-sheet [data-expense-row="'+line.key+'"] button');
    const id=line.checks[1], rule='#chat-inspection [data-expense-key="'+line.key+'"] [data-expense-rule="'+id+'"]';
    await wait(q(rule)+'?.getClientRects().length','expense-specific rule '+id);
    await click(rule);
    const button='#chat-inspection [data-review-finding="'+id+'"]';
    await wait(q(button)+'?.getClientRects().length','review this expense rule');
    await click(button);
    await evaluate('document.querySelector("#finding-reviewer").value="走查人员";document.querySelector("#finding-note").value="逐项核对该费用的发票原行";document.querySelector("#finding-review-form").requestSubmit()');
    await wait('!'+q('#finding-review-dialog')+'.open && state.bundle.review_log.states['+JSON.stringify(id)+']?.action==="review"','record one independent review');
  }
  await confirm(installation);
  assert.equal(await evaluate('state.bundle.review_log.states['+JSON.stringify(equipment.checks[1])+']?.action || null'),null);
  await confirm(equipment);
  await call('Page.reload',{ignoreCache:true});
  await wait('document.querySelectorAll("#chat-inspection .expense-branch").length===2','reload preserved lines');
  assert.ok(await evaluate('[...document.querySelectorAll("#chat-inspection .expense-branch")].every(n=>n.textContent.includes("人工已复核 1/2 项"))'));
  await call('Page.navigate',{url:root+'/app#apply'});
  await wait(q('#payment-rows .recipient-entry')+' && '+q('#payment-expense-entry')+'?.getClientRects().length','normal intake');
  await click('#payment-expense-entry > summary');await click('#expense-editors button');await click('#expense-editors button');
  await evaluate('(()=>{const rows=document.querySelectorAll(".expense-input-line");for(const [i,row] of [...rows].entries()){row.querySelector("[data-expense-field=description]").value=["设备款","安装费"][i];row.querySelector("[data-expense-field=amount]").value=["4000","1200"][i];}})()');
  await click('#add-payee');
  await click('#expense-editors section:nth-child(2) button');
  await evaluate('document.querySelector("#expense-editors section:nth-child(2) [data-expense-field=description]").value="运费";document.querySelector("#expense-editors section:nth-child(2) [data-expense-field=amount]").value="80"');
  assert.deepEqual(await evaluate('PaymentApplication.read().recipients.map(r=>r.expenses.map(l=>l.description))'),[['设备款','安装费'],['运费']]);
  await click('#payment-rows tr:first-child button');
  assert.deepEqual(await evaluate('PaymentApplication.read().recipients.map(r=>r.expenses.map(l=>l.description))'),[['运费']]);
  console.log('PASS · 同收款人同票两项费用、差额 300 元、双端三级质检、票面原行和表头、独立人工记录、提单费用归属');
}
