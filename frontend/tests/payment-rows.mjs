import assert from 'node:assert/strict';
import {browserInput,inspect,size} from './review-screen.mjs';

const q=s=>'document.querySelector('+JSON.stringify(s)+')';

export async function checkRowSwitch(ctx,cid,revision) {
  const {root,call,evaluate,wait}=ctx, input=browserInput(ctx);
  const base=root+'/api/cases/'+cid, task=await (await fetch(base)).json();
  assert.ok(task.title.startsWith('合成演练'));
  const rev=revision || task.rev, bundle=await (await fetch(base+'/reports/'+rev)).json();
  const rows=bundle.payment_rows, graph=bundle.report.graph, request=graph.payment_request;
  assert.ok(rows.length);
  const facts=new Map(graph.facts.map(f=>[f.id,f]));
  const last=rows.at(-1), first=rows[0], turn=root+'/workpaper/'+cid+'?rev='+rev;
  const nav=key=>call('Page.navigate',{url:turn+'&payrow='+encodeURIComponent(key)});
  async function selected(key) {
    await wait(q('#payment-row-picker')+'?.value==='+JSON.stringify(key)+' && '+q('#payment-sheet')+'.dataset.revision==="'+rev+'"','selected payment row '+key);
  }
  async function checkLedger(row) {
    const ids=await evaluate('[...document.querySelectorAll("#case-panel .findings-ledger [data-finding]")].map(el=>el.dataset.finding)');
    assert.deepEqual(ids.toSorted(),[...row.checks,...(row.terms || [])].toSorted());
    assert.equal(await evaluate('!!document.querySelector("#case-panel .performance-panel")'),false);
  }
  async function checkEvidence(row) {
    const allowed=new Set(row.facts.map(id=>facts.get(id).doc));
    const docs=await evaluate('[...document.querySelectorAll("#case-panel [data-attachment]")].map(b=>b.dataset.attachment)');
    assert.deepEqual(docs.toSorted(),[...allowed].toSorted());
    if (!allowed.size) {
      assert.match(await evaluate(q('#case-panel')+'.innerText'),/本行尚无可定位的原件依据/u);
      assert.equal(await evaluate('!!document.querySelector(".attachment-preview img")'),false);
      return;
    }
    const primary=facts.get(row.title || row.sources[0]);
    await wait(q('.attachment-plane img')+'?.naturalWidth>0','row original loaded');
    assert.equal(await evaluate(q('[data-attachment][aria-pressed=true]')+'.dataset.attachment'),primary.doc);
    const allowedPages=row.facts.map(id=>facts.get(id)).filter(f=>f.doc===primary.doc).map(f=>f.page);
    assert.deepEqual(await evaluate('[...document.querySelector("#attachment-page").options].map(o=>Number(o.value))'),[...new Set(allowedPages)].sort((a,b)=>a-b));
    assert.equal(await evaluate('Number('+q('#attachment-page')+'.value)'),primary.page);
    await input.click(q('#attachment-keys summary'));
    await wait('document.querySelectorAll("[data-attachment-fact]").length>0','referenced fields shown');
    const fieldIds=await evaluate('[...document.querySelectorAll("[data-attachment-fact]")].map(b=>b.dataset.attachmentFact)');
    assert.deepEqual(fieldIds.toSorted(),row.facts.toSorted());
    await input.click(q('#attachment-keys summary'));
  }
  await nav(last.key);await selected(last.key);
  assert.equal(await evaluate(q('#payment-row-picker')+'.options.length'),rows.length+1);
  assert.equal(await evaluate('document.querySelectorAll("#payment-row-content > li").length'),1);
  assert.ok(await evaluate(q('#payment-row-next')+'.disabled'));
  const identity=request?request.recipients.at(-1).name:facts.get(last.fields.payee)?.value || '收款人待核';
  assert.equal(await evaluate(q('.payee-name > strong')+'.textContent'),identity);
  const hrefs=await evaluate('[...document.querySelectorAll(".payee-amount a")].map(a=>a.href)');
  assert.deepEqual(hrefs.map(a=>new URL(a).searchParams.get('finding')),last.checks);
  assert.ok(hrefs.every(a=>new URL(a).searchParams.get('payrow')===last.key));
  await checkLedger(last);
  for (const width of [1440,1024,820,768,390,320]) {
    await size(ctx,width);
    if ([1440,390].includes(width)) {
      await inspect(ctx,width,'#payment-sheet',request?'declared-row':'receipt-row-r'+rev,'start');
    }
  }
  await size(ctx,1440);
  await input.click(q('#tabs [data-tab=evidence]'));await checkEvidence(last);
  await call('Page.reload',{ignoreCache:true});await selected(last.key);await checkEvidence(last);
  if (rows.length>1) {
    await input.click(q('#payment-row-previous'));await selected(rows.at(-2).key);
    assert.equal(await evaluate(q('#tabs [data-tab=evidence]')+'.getAttribute("aria-pressed")'),'true');
    await checkEvidence(rows.at(-2));
    await call('Page.reload',{ignoreCache:true});await selected(rows.at(-2).key);
    await checkEvidence(rows.at(-2));
    await input.click(q('#payment-row-next'));await selected(last.key);await checkEvidence(last);
  }
  await input.click(q('.source-library .text-button'));await selected('');
  assert.equal(await evaluate('document.querySelectorAll("#case-panel [data-attachment]").length'),graph.documents.length);
  await input.click(q('#tabs [data-tab=report]'));
  assert.equal(await evaluate('document.querySelectorAll("#case-panel .findings-ledger [data-finding]").length'),bundle.report.findings.length);
  await nav(last.key);await selected(last.key);
  await input.click(q('#payment-row-previous'));await selected(rows.at(-2)?.key || '');
  await evaluate(q('#payment-row-picker')+'.value="";'+q('#payment-row-picker')+'.dispatchEvent(new Event("change"))');
  await selected('');
  assert.ok(await evaluate(q('#payment-row-previous')+'.disabled'));
  await input.click(q('#payment-row-next'));await selected(first.key);
  assert.ok((await evaluate('location.hash')).includes('rev='+rev));
  await evaluate(q('#payment-row-previous')+'.focus()');
  await input.key('Enter');await selected('');
  await evaluate(q('#payment-row-next')+'.focus()');
  await input.key('Space');await selected(first.key);
  await checkLedger(first);
  if (request) {
    await input.click('[...document.querySelectorAll("button")].find(b=>b.textContent==="审核本笔付款")');
    assert.deepEqual(await evaluate('[...document.querySelectorAll("#review-context .review-payees li")].map(e=>e.textContent.split(" · ")[0])'),request.recipients.map(r=>r.name));
    await input.click(q('#review-dialog [data-close]'));
  }
  const ref=request?first.sources[0]:first.title;
  assert.ok(ref);
  const source=q('#payment-row-content a[href*="fact='+encodeURIComponent(ref)+'"]');
  await input.click(source);
  await wait(q('#page-dialog')+'.open && '+q('.evidence-row.located')+'?.dataset.fact==='+JSON.stringify(ref),'selected row opens the matching issued source');
  assert.equal(await evaluate(q('#payment-row-picker')+'.value'),first.key);
  await input.click(q('#page-dialog [data-close]'));
  if (rows.length>1) {
    for (const [param,id,allowed] of [['fact',ref,last.facts],['finding',first.checks[0],last.checks]]) {
      if (!id || allowed.includes(id)) continue;
      await call('Page.navigate',{url:turn+'&payrow='+encodeURIComponent(last.key)+'&'+param+'='+encodeURIComponent(id)});
      await selected('');
      await wait(q('.payment-row-message')+'.textContent.includes("未归属此行")','mixed references open at report level');
    }
  }
  await nav(request?'d99':'99');
  await selected('');
  await wait(q('.payment-row-message')+'.getClientRects().length && '+q('.payment-row-message')+'.textContent.includes("没有所选付款行")','unknown location is explicit');
  console.log('PASS · '+(request?'付款申请':'历史凭证')+' R'+rev+' · '+rows.length+' 行、整笔决定、逐行检查与原页/字段隔离、刷新恢复、键盘及六种屏宽');
}

export async function checkRowFeedback(ctx,cid,wid) {
  const {root,call,evaluate,wait}=ctx, {click}=browserInput(ctx);
  assert.ok(!['8000','8010'].includes(new URL(root).port));
  await size(ctx,390);
  const prefix=wid?'/w/'+wid:'';
  await call('Page.navigate',{url:root+prefix+'/workpaper/'+cid+'?rev=1&payrow=2'});
  await wait(q('#payment-row-picker')+'?.value==="2"','selected row in disposable workspace');
  await click(q('#walk-launch'));await wait(q('#walk-dialog')+'?.open && !'+q('#walk-save')+'.disabled','row recorder opened');
  await click(q('#walk-pick'));await click(q('#file-progress'));
  await wait(q('#walk-location')+'.textContent.includes("付款行 2")','pinned row in recorder');
  await evaluate(q('#walk-text')+'.value="合成走查 · 运输方的付款行";'+q('#walk-text')+'.dispatchEvent(new Event("input"))');
  await click(q('#walk-save'));await wait('!'+q('#walk-dialog')+'.open','row note saved');
  await click(q('#payment-row-previous'));
  await click(q('#walk-launch'));
  await wait(q('#walk-dialog')+'.open && '+q('#walk-saved')+'.getClientRects().length && !'+q('#walk-saved')+'.disabled','saved row notes available');
  await click(q('#walk-saved'));
  const back=q('#walk-history a[href*="payrow=2"]');
  await wait(back+'?.getClientRects().length','row feedback history');
  const addr=new URL(await evaluate(back+'.href'));
  assert.equal(addr.searchParams.get('walkat'),'file-progress');
  await click(back);
  await wait(q('#payment-row-picker')+'?.value==="2" && '+q('#file-progress')+'.matches(".walk-mark")','reopened exact row and control');
  assert.equal(await evaluate(q('#payment-sheet .payee-name > strong')+'.textContent'),'演练运输方');
  console.log('PASS · '+(wid?'企业':'本机')+'走查意见回到 R1 付款行 2 和资料处理记录');
}
