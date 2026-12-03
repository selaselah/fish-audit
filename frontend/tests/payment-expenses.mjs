import assert from 'node:assert/strict';
import {inspect,openFeedback,requestTestSummary,size} from './review-screen.mjs';

export async function checkPaymentExpenses(ctx,cid,wid) {
  const {root,call,evaluate,wait}=ctx;
  assert.ok(!['8000','8010'].includes(new URL(root).port));
  const q=s=>'document.querySelector('+JSON.stringify(s)+')';
  const click=s=>evaluate(q(s)+'.click()');
  const scope=wid?'/w/'+wid:'',apiBase='/api'+scope;
  const paper=root+scope+'/workpaper/'+cid;
  const app=root+'/app#'+(wid?'w/'+wid+'/':'');
  const load=path=>evaluate('fetch('+JSON.stringify(apiBase+path)+').then(r=>r.json())');
  const bundle=await load('/cases/'+cid+'/reports/1');
  const [equipment,installation]=bundle.expense_review.groups[0].lines;
  const source=installation.sources[0], archive=bundle.report.calls.pages[0].payment_expense_rects;
  const branch='#chat-inspection [data-expense-key="'+installation.key+'"]';
  const currentQuote=quote=>q('#page-dialog')+'.open && '+q('#page-content .located blockquote')+'?.textContent==='+JSON.stringify(quote);
  await call('Page.navigate',{url:paper+'?rev=1'});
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
    if (width===390) {
      await call('Page.reload',{ignoreCache:true});
      await wait(currentQuote(source.header_quote),'restored amount header on mobile');
      assert.equal(await evaluate('document.querySelectorAll("#page-content .source-plane svg rect").length'),archive[String(source.header_line)].length);
      assert.equal(await evaluate('Team.route().params.get("expense")'),installation.key);
    }
    await click('#page-dialog [data-close]');
    if (width===390) {
      assert.ok(await evaluate(q('#payment-chat-drawer')+'.open && '+q(branch)+'?.open'));
    }
    await evaluate('if(document.querySelector("#payment-chat-drawer").open) document.querySelector("#chat-dismiss").click()');
  }
  await size(ctx,1440);
  await requestTestSummary(ctx);
  await wait(q('#chat-turns .expense-tree [data-expense-key="'+equipment.key+'"]')+'?.isConnected','three levels in answer');
  await click('#chat-inspect-view');
  const id=installation.checks[1];
  await click('#payment-sheet [data-expense-row="'+installation.key+'"] button');
  const expenseRule=branch+' [data-expense-rule="'+id+'"]';
  await wait(q(expenseRule)+'?.getClientRects().length','installation rule');
  await click(expenseRule);
  const ruleSource='#chat-inspection [data-chat-finding="'+id+'"] [data-expense-source$="/l'+source.line+'"]';
  await wait(q(ruleSource)+'?.getClientRects().length','rule on the installation invoice row');
  const address=new URL(await evaluate(q(ruleSource)+'.href'));
  assert.equal(address.pathname,scope+'/workpaper/'+cid);
  assert.equal(address.searchParams.get('expense_rule'),id);
  assert.equal(address.searchParams.get('payrow'),'1');
  assert.equal(address.searchParams.get('expense'),installation.key);
  await click(ruleSource);await wait(currentQuote(source.quote),'open source from the F09 result');
  await call('Page.reload',{ignoreCache:true});await wait(currentQuote(source.quote),'refresh returns to the issued invoice value');
  await call('Page.navigate',{url:address.href});await wait(currentQuote(source.quote),'open the copied workpaper URL in the browser');
  assert.equal(await evaluate('document.querySelectorAll("#page-content .source-plane svg rect").length'),archive[String(source.line)].length);
  await openFeedback(ctx);
  await wait(q('#walk-excerpt blockquote')+'?.textContent==='+JSON.stringify(source.quote),'recorder quotes the same invoice line');
  assert.ok((await evaluate(q('#walk-location')+'.textContent')).includes(installation.description));
  await inspect(ctx,1440,'#walk-location','payment-invoice-feedback');
  const text='合成走查 · 请核对安装费的含税金额';
  await evaluate(q('#walk-text')+'.value='+JSON.stringify(text)+';'+q('#walk-text')+'.dispatchEvent(new Event("input"))');
  await click('#walk-save');
  await wait('!'+q('#walk-text')+'.value && !'+q('#walk-save')+'.disabled','stored invoice line opinion');
  const notes=await load('/walkthrough');
  const note=notes.notes.find(n=>n.text===text);
  assert.ok(note);
  const saved=note.context;
  assert.deepEqual([saved.rev,saved.payrow,saved.expense,saved.expense_rule,saved.doc,saved.page,saved.line,saved.raw_ref],
    [1,'1',installation.key,id,source.doc,source.page,source.line,address.searchParams.get('walkraw')]);
  for (const [patch,status] of [[{expense:equipment.key,expense_rule:equipment.checks[1]},404],
    [{expense_rule:equipment.checks[1]},404],[{payrow:'2'},400],[{expense:undefined},400],
    [{line:source.line+2,raw_ref:'expense-item/'+source.doc+'/p'+source.page+'/l'+(source.line+2)},404]]) {
    const payload={id:'a'.repeat(32),text,context:{...saved,...patch}};
    const code=await evaluate('api('+JSON.stringify(apiBase+'/walkthrough')+',{method:"POST",headers:{"Content-Type":"application/json"},body:'+
      JSON.stringify(JSON.stringify(payload))+'}).then(()=>201,e=>e.status)');
    assert.equal(code,status,JSON.stringify(patch));
  }
  const wrong=new URL(address);
  wrong.searchParams.set('expense',equipment.key);wrong.searchParams.set('expense_rule',equipment.checks[1]);
  for (const [param,value] of [['walkline',String(source.line+1)],['payrow','2'],['expense_rule','F07-1'],['finding',id]]) {
    const mixed=new URL(address);mixed.searchParams.set(param,value);
    assert.equal((await fetch(mixed,{redirect:'manual'})).status,400,param);
  }
  await call('Page.navigate',{url:wrong.href});
  await wait(q('#payment-sheet .payment-row-message')+'?.textContent.includes("未引用")','same payee, different fee rejected');
  assert.equal(await evaluate(q('#page-dialog')+'.open'),false);
  const mixedHash=new URLSearchParams(address.search);
  mixedHash.set('fact',bundle.report.graph.facts[0].id);
  await call('Page.navigate',{url:app+'case/'+cid+'?'+mixedHash});
  await wait('Team.route().params.has("fact") && '+q('#payment-sheet .payment-row-message')+'?.textContent.includes("未引用")','conflicting workpaper anchors rejected');
  assert.equal(await evaluate(q('#page-dialog')+'.open'),false);
  await call('Page.navigate',{url:app+'desk'});
  await wait('!'+q('#desk')+'.hidden','leave workpaper');
  await openFeedback(ctx);await wait('!'+q('#walk-saved')+'.disabled','notebook available');
  await click('#walk-saved');
  const back='#walk-history a[href*="expense_rule="]';
  await wait(q(back)+'?.getClientRects().length','rule-specific return link');
  await click(back);await wait(currentQuote(source.quote),'history reopens installation, invoice and printed line');
  assert.equal(await evaluate('state.detail.rev'),2);
  assert.equal(await evaluate(q('#reader-revision')+'.textContent'),'R1');
  await click('#page-dialog [data-close]');
  await wait(q(branch)+'?.open && '+q(expenseRule)+'?.getAttribute("aria-current")==="true"','returned to the original right-hand expense rule');
  await call('Page.navigate',{url:paper+'?rev=2'});
  await wait('state.bundle?.rev===2 && '+q('#payment-sheet [data-expense-row]')+'?.isConnected','current workpaper can be signed');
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
  if (wid) {
    console.log('PASS · 企业财务从右侧费用行到 R1 发票，R2 独立复核，员工、法务和其他企业访问隔离');
    return;
  }
  await call('Page.navigate',{url:app+'apply'});
  await wait(q('#payment-rows .recipient-entry')+' && '+q('#payment-expense-entry')+'?.getClientRects().length','normal intake');
  await click('#payment-expense-entry > summary');await click('#expense-editors button');await click('#expense-editors button');
  await evaluate('(()=>{const rows=document.querySelectorAll(".expense-input-line");for(const [i,row] of [...rows].entries()){row.querySelector("[data-expense-field=description]").value=["设备款","安装费"][i];row.querySelector("[data-expense-field=amount]").value=["4000","1200"][i];}})()');
  await click('#add-payee');
  await click('#expense-editors section:nth-child(2) button');
  await evaluate('document.querySelector("#expense-editors section:nth-child(2) [data-expense-field=description]").value="运费";document.querySelector("#expense-editors section:nth-child(2) [data-expense-field=amount]").value="80"');
  assert.deepEqual(await evaluate('PaymentApplication.read().recipients.map(r=>r.expenses.map(l=>l.description))'),[['设备款','安装费'],['运费']]);
  await click('#payment-rows tr:first-child button');
  assert.deepEqual(await evaluate('PaymentApplication.read().recipients.map(r=>r.expenses.map(l=>l.description))'),[['运费']]);
  console.log('PASS · 同收款人两项费用、差额 300 元、独立复核；行值及表头刷新、意见按规则回到原文、跨费用串引拒绝');
}
