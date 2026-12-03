import assert from 'node:assert/strict';
import {selectPaperView,requestTestSummary,browserInput,inspect,openFeedback,size} from './review-screen.mjs';

const q=s=>'document.querySelector('+JSON.stringify(s)+')';
const tab=key=>q('#payment-row-nav [role=tab][data-row-key='+JSON.stringify(key)+']');
const activeTab=q('#payment-row-nav [role=tab][aria-selected=true]');

export async function checkFlatRows(ctx,selector,count) {
  const geometry=await ctx.evaluate(`[...document.querySelectorAll(${JSON.stringify(selector)})].map(row=>{
    const r=row.getBoundingClientRect();
    return {height:r.height,cells:[...row.cells].every(c=>Math.abs(c.getBoundingClientRect().top-r.top)<1 && getComputedStyle(c).whiteSpace==="nowrap")};
  })`);
  assert.equal(geometry.length,count,selector);
  assert.ok(geometry.every(r=>r.height>0 && r.height<=48 && r.cells),selector+' occupies one line per payment');
}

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
    await wait(activeTab+'?.dataset.rowKey==='+JSON.stringify(key)+' && '+q('#payment-sheet')+'.dataset.revision==="'+rev+'"','selected payment row '+key);
    assert.ok(await evaluate(activeTab+'.tabIndex===0 && '+q('#payment-review-desk')+'.getAttribute("aria-labelledby")==='+activeTab+'.id'));
    assert.equal(await evaluate(`document.querySelectorAll('#payment-row-nav [role=tab][tabindex="0"]').length`),1);
    assert.equal(await evaluate(q('#payment-request-summary')+'.hidden'),!request);
    if (request) {
      assert.equal(await evaluate(q('#payment-request-payer')+'.textContent'),request.payer);
      assert.equal(await evaluate(q('#payment-request-currency')+'.textContent'),request.currency);
      const total=await evaluate(q('#payment-request-total')+'.textContent');
      assert.equal(total.replaceAll(',',''),'¥'+request.total);
      assert.ok(await evaluate(q('#payment-request-summary')+'.getBoundingClientRect().bottom<='+q('#payment-row-nav')+'.getBoundingClientRect().top+1'));
      assert.equal(await evaluate('!!'+q('#payment-sheet .payment-sheet-head')),false);
    }
  }
  async function inspectionIds() {
    return evaluate(`(()=>{
      const host=document.querySelector('#chat-inspection');
      host.querySelector('[data-queue="all"]').click();
      while (host.querySelector('.inspection-list > button')) host.querySelector('.inspection-list > button').click();
      return [...host.querySelectorAll('[data-finding]')].map(el=>el.dataset.finding).sort();
    })()`);
  }
  async function checkLedger(row) {
    assert.deepEqual(await inspectionIds(),[...new Set([...row.checks,...(row.terms || [])])].sort());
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
    const primary=facts.get(row.title || row.sources?.[0] || row.facts[0]);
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
  await call('Page.navigate',{url:turn});await selected('');
  await checkFlatRows(ctx,'#payment-row-content tr',rows.length);
  assert.equal(await evaluate(q('#case-title')+'.textContent'),task.title);
  assert.equal(await evaluate(q('#case-submitter')+'.textContent'),task.submitter_name || '原提单未记录');
  assert.equal(await evaluate(q('#case-department')+'.textContent'),task.submitter_department || '原提单未记录');
  assert.equal(await evaluate(q('#case-arrival')+'.dateTime'),task.created);
  if (!request) {
    for (const row of rows) {
      const item=q('#payment-receipt-'+row.key.replaceAll('/','-'));
      const printed=await evaluate(item+'.innerText');
      const links=await evaluate('[...'+item+'.querySelectorAll("a")].map(a=>a.href)');
      for (const key of ['payer','paid_on','payment_designation','transfer_amount','currency']) {
        const id=row.fields[key];
        if (!id) continue;
        assert.ok(printed.includes(facts.get(id).value),key+' visible before selecting a row');
        assert.ok(links.some(href=>new URL(href).searchParams.get('fact')===id && new URL(href).searchParams.get('payrow')===row.key));
      }
      if (!row.fields.currency) assert.ok(printed.includes('币种待核'));
    }
  }
  assert.ok(await evaluate(activeTab+'.compareDocumentPosition('+q('#payment-review-desk')+') & Node.DOCUMENT_POSITION_FOLLOWING'));
  await input.click(q('#file-progress'));
  await wait(q('#checkpoint-dialog')+'.open','processing records open in their own dialog');
  assert.equal(await evaluate('document.querySelectorAll(".checkpoint-document").length'),task.documents.length);
  await input.key('Escape');await wait('!'+q('#checkpoint-dialog')+'.open && document.activeElement.id==="file-progress"','return focus to processing records');
  await nav(last.key);await selected(last.key);
  assert.equal(await evaluate('document.querySelectorAll("#payment-row-nav [role=tab]").length'),rows.length+1);
  assert.equal(await evaluate('document.querySelectorAll("#payment-row-content > tr").length'),1);
  const identity=request?request.recipients.at(-1).name:facts.get(last.fields.payee)?.value || '收款人待核';
  assert.ok((await evaluate(activeTab+'.textContent')).includes(identity));
  assert.equal(await evaluate(q('.payee-name > strong')+'.textContent'),identity);
  await input.click(q('#payment-row-content .row-evidence-button'));
  await wait(q('#payment-row-dialog')+'.open','row evidence opens outside the table');
  const hrefs=await evaluate('[...document.querySelectorAll(\'#payment-row-proof a[href*="finding="]\')].map(a=>a.href)');
  assert.deepEqual(hrefs.map(a=>new URL(a).searchParams.get('finding')),last.checks);
  assert.ok(hrefs.every(a=>new URL(a).searchParams.get('payrow')===last.key));
  await input.key('Escape');
  await wait('!'+q('#payment-row-dialog')+'.open && document.activeElement.matches(".row-evidence-button")','close and return to row action');
  await checkLedger(last);
  for (const width of [1440,1024,820,768,390,320]) {
    await size(ctx,width);
    await checkFlatRows(ctx,'#payment-row-content tr',1);
    if ([1440,390].includes(width)) {
      await inspect(ctx,width,'#payment-row-nav',request?'declared-row':'receipt-row-r'+rev,'start');
    }
  }
  await size(ctx,1440);
  await selectPaperView(ctx,'evidence');await checkEvidence(last);
  const paperLocation=await evaluate('location.hash');
  await input.click(tab(last.key));
  assert.equal(await evaluate('location.hash'),paperLocation);
  assert.equal(await evaluate(q('#tabs [data-tab=evidence]')+'.ariaPressed'),'true');
  await call('Page.reload',{ignoreCache:true});await selected(last.key);await checkEvidence(last);
  if (rows.length>1) {
    await input.click(tab(rows.at(-2).key));await selected(rows.at(-2).key);
    assert.equal(await evaluate(q('#tabs [data-tab=evidence]')+'.getAttribute("aria-pressed")'),'true');
    await checkEvidence(rows.at(-2));
    await call('Page.reload',{ignoreCache:true});await selected(rows.at(-2).key);
    await checkEvidence(rows.at(-2));
    await input.click(tab(last.key));await selected(last.key);await checkEvidence(last);
  }
  await input.click(q('.source-library .text-button'));await selected('');
  assert.equal(await evaluate('document.querySelectorAll("#case-panel [data-attachment]").length'),graph.documents.length);
  await selectPaperView(ctx,'report');
  assert.deepEqual(await inspectionIds(),bundle.report.findings.map(f=>f.id).sort());
  await nav(last.key);await selected(last.key);
  await evaluate(activeTab+'.focus()');
  await input.key('ArrowLeft');await selected(rows.at(-2)?.key || '');
  await input.key('Home');await selected('');
  await input.key('ArrowLeft');await selected(last.key);
  await input.key('ArrowRight');await selected('');
  await input.key('End');await selected(last.key);
  await input.click(tab(first.key));await selected(first.key);
  assert.ok((await evaluate('location.hash')).includes('rev='+rev));
  await evaluate(tab('')+'.focus()');
  await input.key('Enter');await selected('');
  await evaluate(tab(first.key)+'.focus()');
  await input.key('Space');await selected(first.key);
  await checkLedger(first);
  if (request) {
    await input.click('[...document.querySelectorAll("button")].find(b=>b.textContent==="审核本笔付款")');
    assert.deepEqual(await evaluate('[...document.querySelectorAll("#review-context .review-payees tbody tr")].map(e=>e.cells[1].textContent)'),request.recipients.map(r=>r.name));
    await input.click(q('#review-dialog [data-close]'));
  }
  await input.click(q('#payment-row-content .row-evidence-button'));
  await wait(q('#payment-row-dialog')+'.open','inspect row evidence');
  let ref=request?first.sources[0]:first.title;
  if (!ref && graph.payment_contract_scope==='payment-recipient-contract/2') {
    const candidate=first.facts.map(id=>facts.get(id)).find(f=>['buyer','seller','contract_id'].includes(f.field));
    if (candidate) {
      ref=candidate.id;
      const link=q('.row-identity-review a[href*="fact='+encodeURIComponent(ref)+'"]');
      assert.equal(await evaluate(link+'.textContent'),(candidate.source_line?.text || candidate.quote)+' · 第 '+candidate.page+' 页');
      for (const width of [320,390,768,820,1024,1440]) {
        await size(ctx,width);await inspect(ctx,width,'#payment-row-dialog','payment-identity-review');
        await checkFlatRows(ctx,'#payment-row-content tr',1);
      }
    }
  }
  if (ref) {
    await input.click(q('#payment-row-proof a[href*="fact='+encodeURIComponent(ref)+'"]'));
    await wait(q('#page-dialog')+'.open && '+q('.evidence-row.located')+'?.dataset.fact==='+JSON.stringify(ref),'selected row opens the matching issued source');
    assert.equal(await evaluate(activeTab+'.dataset.rowKey'),first.key);
    await input.click(q('#page-dialog [data-close]'));
  } else {
    await input.click(q('#payment-row-dialog [data-close]'));
  }
  if (rows.length>1) {
    for (const [param,id,allowed] of [['fact',ref,last.facts],['finding',first.checks[0],last.checks]]) {
      if (!id || allowed.includes(id)) continue;
      await call('Page.navigate',{url:turn+'&payrow='+encodeURIComponent(last.key)+'&'+param+'='+encodeURIComponent(id)});
      await selected('');
      await wait(q('.payment-row-message')+'.textContent.includes("未归属此行")','mixed references open at report level');
    }
  }
  if (last.facts.length) {
    const other=graph.facts.find(f=>!last.facts.includes(f.id));
    if (other) {
      await call('Page.navigate',{url:turn+'&payrow='+encodeURIComponent(last.key)+'&preview='+encodeURIComponent(other.id)});
      await selected(last.key);await wait(q('.attachment-caption')+'?.textContent.includes("未列入")','unrelated field excluded from row preview');
      assert.equal(await evaluate('!!document.querySelector(".attachment-plane img")'),false);
    }
  }
  await nav(request?'d99':'99');
  await selected('');
  await wait(q('.payment-row-message')+'.getClientRects().length && '+q('.payment-row-message')+'.textContent.includes("没有所选付款行")','unknown location is explicit');
  const shared=bundle.report.findings.find(f=>f.rule==='F05');
  if (shared) await checkChatAccountSources(ctx,turn,shared,1440);
  console.log('PASS · '+(request?'付款申请':'历史凭证')+' R'+rev+' · '+rows.length+' 行、整笔决定、逐行检查与原页/字段隔离、刷新恢复、键盘及六种屏宽');
}

export async function checkManyRowTabs(ctx,cid) {
  const {root,call,evaluate,wait}=ctx, input=browserInput(ctx);
  await call('Page.navigate',{url:root+'/workpaper/'+cid+'?rev=1&payrow=100'});
  const strip=q('.payment-row-tabs'), forward=q('.row-tabs-scroll:last-child');
  const visible='(()=>{const s='+strip+'.getBoundingClientRect(),t='+activeTab+'.getBoundingClientRect();return t.left>=s.left-1 && t.right<=s.right+1})()';
  for (const width of [1440,390,320]) {
    await size(ctx,width);await wait(activeTab+'?.dataset.rowKey==="100" && '+visible,'last active tab fits '+width);
    assert.equal(await evaluate(strip+'.children.length'),101);
    assert.equal(await evaluate(q('#payment-recipient-100 .payee-name strong')+'.textContent.length'),120);
    await checkFlatRows(ctx,'#payment-row-content tr',1);
    await evaluate(activeTab+'.focus()');await input.key('ArrowLeft');
    await wait(q('#payment-recipient-99 .payee-amount strong')+'?.textContent==="¥99.00"','same payee, different payment');
    await input.key('Home');await wait(activeTab+'.dataset.rowKey==="" && '+visible,'first tab is visible');
    await checkFlatRows(ctx,'#payment-row-content tr',100);
    await input.click(forward);await wait(strip+'.scrollLeft>0','browse more payees without changing the selected row');
    assert.equal(await evaluate(activeTab+'.dataset.rowKey'),'');
    await evaluate(activeTab+'.focus()');await input.key('End');
    await wait(activeTab+'.dataset.rowKey==="100" && '+visible,'last tab reached by keyboard');
  }
  await call('Page.reload',{ignoreCache:true});
  await wait(activeTab+'?.dataset.rowKey==="100" && '+visible,'last tab restored on reload');
  console.log('PASS · 100 条同名长名称付款行，横向滚动、键盘首尾跳转及第 100 行刷新恢复');
}

export async function checkRowFeedback(ctx,cid,wid) {
  const {root,call,evaluate,wait}=ctx, {click}=browserInput(ctx);
  assert.ok(!['8000','8010'].includes(new URL(root).port));
  await size(ctx,390);
  const prefix=wid?'/w/'+wid:'';
  await call('Page.navigate',{url:root+prefix+'/workpaper/'+cid+'?rev=1&payrow=2'});
  await wait(activeTab+'?.dataset.rowKey==="2"','selected row in disposable workspace');
  await openFeedback(ctx);await wait(q('#walk-dialog')+'?.open && !'+q('#walk-save')+'.disabled','row recorder opened');
  await click(q('#walk-pick'));await click(q('#file-progress'));
  await wait(q('#walk-location')+'.textContent.includes("付款行 2")','pinned row in recorder');
  await evaluate(q('#walk-text')+'.value="合成走查 · 运输方的付款行";'+q('#walk-text')+'.dispatchEvent(new Event("input"))');
  await click(q('#walk-save'));await wait('!'+q('#walk-dialog')+'.open','row note saved');
  await click(tab('1'));
  await openFeedback(ctx);
  await wait(q('#walk-dialog')+'.open && '+q('#walk-saved')+'.getClientRects().length && !'+q('#walk-saved')+'.disabled','saved row notes available');
  await click(q('#walk-saved'));
  const back=q('#walk-history a[href*="payrow=2"]');
  await wait(back+'?.getClientRects().length','row feedback history');
  const addr=new URL(await evaluate(back+'.href'));
  assert.equal(addr.searchParams.get('walkat'),'file-progress');
  await click(back);
  await wait(activeTab+'?.dataset.rowKey==="2" && '+q('#file-progress')+'.matches(".walk-mark")','reopened exact row and control');
  assert.equal(await evaluate(q('#payment-sheet .payee-name > strong')+'.textContent'),'演练运输方');
  console.log('PASS · '+(wid?'企业':'本机')+'走查意见回到 R1 付款行 2 和资料处理记录');

  await click(tab(''));
  await click(q('#payment-recipient-2 .row-evidence-button'));
  await wait(q('#payment-row-dialog #walk-launch')+'?.getClientRects().length','recorder in the second row details');
  await openFeedback(ctx);await wait(q('#walk-dialog')+'.open && '+q('#walk-location')+'.textContent.includes("付款行 2")','row details location');
  await evaluate(q('#walk-text')+'.value="合成走查 · 第二行明细与依据";'+q('#walk-text')+'.dispatchEvent(new Event("input"))');
  await click(q('#walk-save'));await wait('!'+q('#walk-dialog')+'.open','save row details feedback');
  await click(q('#payment-row-dialog [data-close]'));await click(tab('1'));
  await openFeedback(ctx);await wait(q('#walk-dialog')+'.open && !'+q('#walk-saved')+'.disabled','reopen history');await click(q('#walk-saved'));
  const rowDetails=q('#walk-history a[href*="walkat=payment-row-proof"]');
  await wait(rowDetails+'?.getClientRects().length','row details in the feedback list');await click(rowDetails);
  await wait(q('#payment-row-dialog')+'?.open && '+activeTab+'.dataset.rowKey==="2" && '+q('#payment-row-dialog-title')+'.textContent.includes("演练运输方")','same row details reopened');

  await call('Page.navigate',{url:root+prefix+'/workpaper/'+cid+'?rev=1&preview=d01/p1'});
  await wait(q('#attachment-preview')+'?.dataset.preview==="d01/p1" && '+q('.attachment-plane img')+'?.naturalWidth>0','inline page bookmark');
  await click(q('#attachment-keys summary'));
  const field=q('[data-attachment-fact="d01/p1/f1"]');
  await wait(field+'?.getClientRects().length','field offered on original');
  await click(field);
  await wait(q('.attachment-caption')+'.textContent.includes("TEST-17")','original field selected');
  await openFeedback(ctx);
  await wait(q('#walk-dialog')+'.open && !'+q('#walk-save')+'.disabled','record the selected inline field');
  await evaluate(q('#walk-text')+'.value="合成走查 · 保留当前附件字段";'+q('#walk-text')+'.dispatchEvent(new Event("input"))');
  await click(q('#walk-save'));await wait('!'+q('#walk-dialog')+'.open','inline feedback saved');
  await selectPaperView(ctx,'report');await openFeedback(ctx);
  await wait(q('#walk-dialog')+'.open && !'+q('#walk-saved')+'.disabled','reopen the recorder');
  await click(q('#walk-saved'));
  const preview=q('#walk-history a[href*="preview="]');
  await wait(preview+'?.getClientRects().length','inline feedback link in recorder');
  const params=new URLSearchParams(new URL(await evaluate(preview+'.href')).hash.split('?')[1]);
  assert.equal(params.get('preview'),'d01/p1/f1');assert.equal(params.get('walktab'),'evidence');
  assert.ok(!params.has('walkdoc') && !params.has('fact'));
  await click(preview);
  await wait(q('#attachment-preview')+'?.dataset.preview==="d01/p1/f1" && '+q('.attachment-caption')+'.textContent.includes("TEST-17")','note reopened the same field inline');
  assert.equal(await evaluate(q('#page-dialog')+'.open'),false);
  console.log('PASS · '+(wid?'企业':'本机')+'走查记录可返回原来的内嵌附件、页码和识别字段');
}

async function checkChatAccountSources(ctx,url,finding,width,live=false) {
  const {call,evaluate,wait}=ctx, input=browserInput(ctx);
  const selector='[data-chat-finding="'+finding.id+'"]', card='.chat-turn:last-child .chat-result-card '+selector;
  const ids=container=>evaluate('[...document.querySelectorAll('+JSON.stringify(container+' [data-payment-source]')+')].map(b=>b.dataset.paymentSource)');
  async function openRisk() {
    if (width<=1000) await input.click(q('#payment-chat-open'));
    await requestTestSummary(ctx);
    await input.click(q('.chat-turn:last-child .chat-metric[data-status=risk]'));
    if (!await evaluate('!!'+q(card))) await input.click(q('.chat-turn:last-child .chat-more'));
    await input.click(q(card+' summary'));
    await wait(q(card+' [data-payment-source]')+'?.getClientRects().length','submitted rows in the shared-account card');
  }
  await size(ctx,width);await call('Page.navigate',{url});
  await wait(q('#chat-scope')+'?.textContent.endsWith("R"+state.bundle?.rev)','issued payment result and conversation ready');
  await openRisk();
  assert.deepEqual(await ids(card),finding.evidence);
  let target=card;
  if (live) {
    assert.ok(!['8000','8010'].includes(new URL(url).port),'live question only in the isolated workpaper');
    await evaluate(q('#chat-question')+'.value="哪项风险检查提示多个收款人填报同一账号？请引用这项检查。";'+q('#chat-question')+'.dispatchEvent(new Event("input"))');
    await input.click(q('#chat-send'));
    target='#chat-turns .chat-turn:last-child '+selector;
    const turn='#chat-turns .chat-turn:last-child';
    await wait(q(turn+' .chat-answer')+' || '+q(turn+' .chat-error'),'model reply or recorded error',120000);
    assert.equal(await evaluate(q(turn+' .chat-error p')+'?.textContent || ""'),'','live source lookup');
    assert.deepEqual(await ids(target),finding.evidence);
  }
  const ref=finding.evidence[1], line=ref.split('/').at(-1), account=q('#payment-recipient-'+line+' .payment-row-account');
  await input.click(q(target+' [data-payment-source="'+ref+'"]'));
  await wait(activeTab+'?.dataset.rowKey==='+JSON.stringify(line)+' && '+account+'?.ariaPressed==="true" && document.activeElement==='+account,'focus the cited account on the original row');
  assert.equal(await evaluate(q('#payment-chat-drawer')+'.open'),false);
  assert.equal(await evaluate(account+'.textContent'),await evaluate('state.bundle.report.graph.payment_request.recipients['+(Number(line)-1)+'].account'));
  await openRisk();
  assert.deepEqual(await ids(card),finding.evidence);
  if (width<=1000) await input.key('Escape');
}

export async function checkSharedAccounts(ctx,cid,wid,live=false) {
  const {root,call,evaluate,wait}=ctx, input=browserInput(ctx);
  const prefix=wid?'/w/'+wid:'', base='/api'+prefix+'/cases/'+cid;
  const bundle=await evaluate('fetch('+JSON.stringify(base+'/reports/1')+').then(r=>r.json())');
  const finding=bundle.report.findings.find(f=>f.rule==='F05');
  assert.deepEqual(finding.evidence,['payment/recipient/1','payment/recipient/2']);
  const expected=bundle.report.graph.payment_request.recipients.slice(0,2);
  const link=root+prefix+'/workpaper/'+cid+'?rev=1', card='.shared-accounts[data-account-finding="'+finding.id+'"]';
  await call('Page.navigate',{url:link+'&payrow=1&finding='+finding.id});
  await wait(q(card)+'?.getClientRects().length','shared account finding open on the first row');
  const values=()=>evaluate('[...document.querySelectorAll('+JSON.stringify(card+' tbody tr')+')].map(r=>[r.cells[1].textContent,r.cells[2].textContent])');
  assert.deepEqual(await values(),expected.map(row=>[row.name,'尾号 7314']));
  for (const width of [320,390,768,820,1024,1440]) {
    await size(ctx,width);
    assert.ok(await evaluate('document.documentElement.scrollWidth<=innerWidth+1'),'comparison fits '+width);
    if ([390,1440].includes(width)) await inspect(ctx,width,card,'shared-account');
  }
  await size(ctx,390);await input.click(q(card+' .shared-account-toggle'));
  assert.deepEqual(await values(),expected.map(row=>[row.name,row.account]));
  await checkFlatRows(ctx,card+' tbody tr',expected.length);
  await input.click(q(card+' tbody tr:nth-child(2) button'));
  await wait(activeTab+'.dataset.rowKey==="2" && '+q('#payment-recipient-2 .payment-row-account')+'?.ariaPressed==="true" && document.activeElement==='+q('#payment-recipient-2 .payment-row-account'),'return to original declared account');
  await call('Page.navigate',{url:link+'&payrow=2&finding='+finding.id});
  await wait(q(card)+'?.getClientRects().length','second recipient has the same finding');
  if (bundle.payment_rows.length>2) {
    await call('Page.navigate',{url:link+'&payrow=3'});
    await wait(activeTab+'?.dataset.rowKey==="3"','unrelated payee selected');
    assert.equal(await evaluate(q(card)),null);
  }
  await checkChatAccountSources(ctx,link,finding,390,live);
  console.log('PASS · 共用账号核对、原始提单行定位、六种屏宽及审核卡所引账号'+(live?'，已验证真实追问':''));
}

export async function checkContractAccountRows(ctx,cid) {
  const {root,call,evaluate,wait}=ctx, input=browserInput(ctx);
  const bundle=await (await fetch(root+'/api/cases/'+cid+'/reports/1')).json();
  const {graph,findings}=bundle.report, issued=findings.filter(f=>f.rule==='F02');
  assert.deepEqual(issued.map(f=>f.status),['ok','risk','missing']);
  const fact=graph.facts.find(f=>f.field==='contract_account' && f.status==='anchored');
  const base=root+'/workpaper/'+cid+'?rev=1';
  for (const [i,f] of issued.entries()) {
    const key=String(i+1), selector='[data-contract-account="'+f.id+'"]', proof=selector+' .contract-account-proof';
    await call('Page.navigate',{url:base+'&payrow='+key+'&finding='+f.id});
    await wait(q(selector+' > summary')+'?.getClientRects().length','row account in the evidence trail');
    await input.click(q(selector+' > summary'));
    await wait(q(proof)+'?.getClientRects().length','raw comparison available');
    const values=()=>evaluate('[...document.querySelectorAll('+JSON.stringify(proof+' tbody tr')+')].map(tr=>tr.cells[1].textContent)');
    assert.deepEqual(await values(),[i===2?'字符待核':'尾号 2361','尾号 2361']);
    if (i===1) {
      assert.match(await evaluate(q(proof)+'.innerText'),/第 11 位开始不同/);
      for (const width of [320,390,768,820,1024,1440]) {
        await size(ctx,width);await inspect(ctx,width,proof,'contract-account');
      }
    }
    await input.click(q(proof+' .shared-account-toggle'));
    assert.deepEqual(await values(),[graph.payment_request.recipients[i].account,fact.source_line.text]);
    await input.click(q(proof+' .source-jump'));
    await wait(q('#page-dialog')+'.open && '+q('.evidence-row.located')+'?.dataset.fact==='+JSON.stringify(fact.id),'matching original page and field');
    assert.equal(await evaluate(activeTab+'.dataset.rowKey'),key);
    await input.click(q('#page-dialog [data-close]'));
    await call('Page.navigate',{url:base+'&payrow='+key});
    if (f.status==='ok') continue;
    const finding='[data-finding="'+f.id+'"]';
    await wait(q(finding+' > summary')+'?.getClientRects().length','issued account in row checks');
    await input.click(q(finding+' > summary'));
    await input.click(q(selector+' > summary'));
    await wait(q(proof)+'?.getClientRects().length','row comparison expanded');
    await input.click(q(proof+' tbody tr:first-child button'));
    await wait(q('#payment-recipient-'+key+' .payment-row-account')+'?.ariaPressed==="true"','declared value opened in original payment row');
    await checkFlatRows(ctx,'#payment-row-content tr',1);
  }
  console.log('PASS · 三行合同账号逐位核对、原字符回显、原件定位与六种屏宽');
}
