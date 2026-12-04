import assert from 'node:assert/strict';
import {selectRecipientEntry,inspect,openFeedback,requestTestSummary,selectPaperView,size} from './review-screen.mjs';
import {checkSharedInvoice} from './payment-page-citations.mjs';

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
  await checkSharedInvoice(ctx,paper,bundle);
  await call('Page.navigate',{url:paper+'?rev=1'});
  await wait(q('#payment-sheet [data-expense-row]')+' && '+q('#chat-inspection .expense-tree'),'two expense book entries');
  for (const width of [1440,1024,768,390,320]) {
    await size(ctx,width);
    await click('#payment-row-tab-0');
    assert.deepEqual(await evaluate('[...document.querySelectorAll("#payment-sheet [data-expense-row] .expense-status")].map(b=>b.textContent)'),['待核验','发现问题']);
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
  await click('#payment-row-tab-0');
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
  const current=await load('/cases/'+cid+'/reports/2');
  const endpoint=apiBase+'/cases/'+cid+'/reports/2/review-log';
  const sourceRefs=(id)=>load('/cases/'+cid+'/reports/2/review-sources?finding='+id);
  async function chooseSource(ref) {
    const option=q('#finding-source-choice option[data-source-ref="'+ref+'"]');
    await wait(option+' && !'+option+'.disabled','available review original '+ref);
    await evaluate(q('#finding-source-choice')+'.value='+option+'.value;'+q('#finding-source-choice')+'.dispatchEvent(new Event("change"))');
  }
  async function storeReview(id,note) {
    await evaluate(q('#finding-reviewer')+'.value="走查人员";'+q('#finding-note')+'.value='+JSON.stringify(note)+';'+q('#finding-review-form')+'.requestSubmit()');
    await wait('!'+q('#finding-review-dialog')+'.open && state.bundle.review_log.states['+JSON.stringify(id)+']?.action==="review"','signed rule '+id);
  }
  async function confirm(line) {
    await click('#payment-row-tab-0');
    await click('#payment-sheet [data-expense-row="'+line.key+'"] button');
    const id=line.checks[1], rule='#chat-inspection [data-expense-key="'+line.key+'"] [data-expense-rule="'+id+'"]';
    await wait(q(rule)+'?.getClientRects().length','expense-specific rule '+id);
    await click(rule);
    const button='#chat-inspection [data-review-finding="'+id+'"]';
    await wait(q(button)+'?.getClientRects().length','review this expense rule');
    const note=line===installation?'安装费申请 1,200 元，发票含税金额为 900 元，差额 300 元待补依据。':'设备款申请与发票所列金额均为 4,000 元。';
    if (line===installation) {
      await click(ruleSource);await wait(currentQuote(source.quote),'reviewer reads the current original');
      await click('#page-content .located [data-cite-review]');
      await wait(q('#finding-review-dialog')+'.open && '+q('#finding-review-sources .review-source blockquote')+'?.textContent==='+JSON.stringify(source.quote),'invoice row selected from original');
      await chooseSource('expense-item/'+source.doc+'/p'+source.page+'/l'+source.header_line);
      await evaluate(q('#finding-note')+'.value='+JSON.stringify(note));
      await inspect(ctx,1440,'#finding-review-dialog','signed-invoice-citations');
    } else await click(button);
    await storeReview(id,note);
    if (await evaluate(q('#page-dialog')+'.open')) await click('#page-dialog [data-close]');
  }
  await confirm(installation);
  assert.equal(await evaluate('state.bundle.review_log.states['+JSON.stringify(equipment.checks[1])+']?.action || null'),null);
  await confirm(equipment);
  const versions=await sourceRefs(installation.checks[1]);
  const printing=versions.sources.find(s=>s.kind==='expense_line');
  assert.equal(printing.quote,source.quote);
  const seed={key:'bound-fee-evidence-test',sha256:current.sha256,action:'note',expected:0,reviewer:'走查人员',note:'合成测试',finding:installation.checks[1]};
  for (const [body,expected] of [
    [{...seed,finding:equipment.checks[1],sources:[{ref:printing.ref,expense:installation.key}]},404],
    [{...seed,sources:[{ref:printing.ref,expense:equipment.key}]},404],
    [{...seed,sources:[{ref:printing.ref,expense:installation.key,quote:'自行填入的文字'}]},400],
    [{...seed,finding:'',sources:[{ref:printing.ref,expense:installation.key}]},400]]) {
    const status=await evaluate('api('+JSON.stringify(endpoint)+',{method:"POST",headers:{"Content-Type":"application/json"},body:'+
      JSON.stringify(JSON.stringify(body))+'}).then(()=>201,e=>e.status)');
    assert.equal(status,expected);
  }
  await call('Page.reload',{ignoreCache:true});
  await wait(q('#chat-inspection .quality-scope select')+'?.value==='+JSON.stringify(equipment.key),'reload restores the last reviewed fee');
  await evaluate('(()=>{const s='+q('#chat-inspection .quality-scope select')+';s.value="";s.dispatchEvent(new Event("change"));})()');
  await wait('document.querySelectorAll("#chat-inspection .expense-branch").length===2','whole-payment scope includes both reviewed expenses');
  for (const line of [equipment,installation]) {
    const branch='#chat-inspection .expense-branch[data-expense-key="'+line.key+'"]';
    assert.ok(await evaluate(q(branch)+'.textContent.includes("人工已复核 1/'+line.checks.length+' 项")'));
  }
  await size(ctx,390);
  for (const [rule,fields] of [['H01',['effect_clause','seller_signature']],['H02',['acceptance_result']]]) {
    const item=current.report.findings.find(f=>f.rule===rule),choices=await sourceRefs(item.id);
    const selected=fields.map(field=>choices.sources.find(s=>s.field===field));
    assert.ok(selected.every(s=>s && s.kind==='field'));
    if (rule==='H02') selected.push(choices.sources.find(s=>s.kind==='page' && s.doc===selected[0].doc));
    await call('Page.navigate',{url:paper+'?rev=2&walktab=report&finding='+item.id});
    const button='#chat-inspection [data-review-finding="'+item.id+'"]';
    await wait(q(button)+'?.getClientRects().length && '+q('#payment-chat-drawer')+'.open','mobile contract or acceptance inspection');
    await click(button);
    for (const s of selected) await chooseSource(s.ref);
    await storeReview(item.id,'核对'+selected.map(s=>s.label || '验收整页').join('、'));
    const proof='#chat-inspection [data-chat-finding="'+item.id+'"] .review-source-receipt';
    await wait(q(proof)+'?.isConnected','reviewer receipt on the rule');
    await evaluate(q(proof)+'.open=true');
    assert.ok((await evaluate(q(proof)+'.textContent')).includes(rule==='H01'?'待盖章':'不合格'));
    if (rule==='H01') await inspect(ctx,390,proof,'signed-contract-citations');
    const s=selected.at(-1),card=proof+' [data-review-source="'+s.ref+'"]';
    await click(card+' .review-source-hashes summary');
    assert.ok((await evaluate(q(card+' .review-source-hashes')+'.textContent')).includes(s.source_sha256));
    const original=new URL(await evaluate(q(card+' a')+'.href'));
    assert.equal(original.searchParams.get('review_finding'),item.id);
    assert.equal(original.searchParams.get('review_ref'),s.ref);
    assert.equal(original.searchParams.get('payrow'),s.payrow || null);
    await call('Page.navigate',{url:original.href});
    const pageLoaded=q('#page-dialog')+'.open && '+q('#page-content .page-view')+'?.dataset.doc==='+JSON.stringify(s.doc)+' && '+q('#page-content img.page-image')+'?.naturalWidth>0';
    const found=s.kind==='field'?pageLoaded+' && '+q('#page-content .located[data-fact="'+s.ref+'"]')+'?.isConnected':pageLoaded;
    await wait(found,'human receipt opens the cited contract field or whole acceptance page');
    await call('Page.reload',{ignoreCache:true});await wait(found,'original review location survives mobile reload');
    if (s.kind==='page') assert.equal(await evaluate('document.querySelectorAll("#page-content .located").length'),0);
    await click('#page-dialog [data-close]');
    await wait(q('#payment-chat-drawer')+'.open && '+q('#chat-inspection [data-handling-history="'+item.id+'"]')+'?.open','original closes to the originating rule history');
    if (rule==='H01') {
      original.searchParams.set('review_finding',current.report.findings.find(f=>f.rule==='H02').id);
      await call('Page.navigate',{url:original.href});
      await wait(q('#payment-sheet .payment-row-message')+'?.textContent.includes("未引用")','unrelated contract clause cannot be opened as acceptance evidence');
      assert.equal(await evaluate(q('#page-dialog')+'.open'),false);
    }
  }
  await size(ctx,1440);
  await selectPaperView(ctx,'reviewlog');
  const history='.review-entries [data-review-entry-finding="'+id+'"]';
  await wait(q(history+' .review-source-receipt')+'?.isConnected','official history with two original locations');
  await click(history+' .review-source-receipt summary');
  const header=history+' [data-review-source$="/l'+source.header_line+'"] a';
  assert.equal(new URL(await evaluate(q(header)+'.href')).searchParams.get('rev'),'2');
  await click(header);await wait(currentQuote(source.header_quote),'official history returns to the signed amount header');
  assert.equal(await evaluate(q('#reader-revision')+'.textContent'),'R2');
  await click('#page-dialog [data-close]');
  await click('#payment-outcome .payment-return');
  await wait(q('#review-dialog')+'.open && '+q('#review-decision input[value=return]')+'.checked','return the whole payment');
  if (!wid) await evaluate(q('#reviewer')+'.value="走查人员"');
  await evaluate(q('#review-note')+'.value="乙方待盖章，安装验收不合格，请补件。";'+q('#review-form')+'.requestSubmit()');
  await wait('state.detail?.decisions?.some(s=>s.rev===2 && s.decision==="return")','signed return with original receipts');
  await selectPaperView(ctx,'reviewlog');
  await wait(q('[data-review-bundle="2"]')+'?.getClientRects().length','evidence export on signed history');
  await click('[data-review-bundle="2"]');
  await ctx.checkArchive();
  if (wid) {
    console.log('PASS · 企业 R1 回访、R2 逐项凭证、合同待盖章和验收整改、历史原行、员工法务及企业隔离');
    return;
  }
  await call('Page.navigate',{url:app+'apply'});
  await selectRecipientEntry(ctx);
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
