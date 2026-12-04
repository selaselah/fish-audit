import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {selectRecipientEntry,browserInput,inspect,openDebugIntake,openFeedback,openPageTools,requestTestSummary,size} from './review-screen.mjs';
import {checkFlatRows} from './payment-rows.mjs';

const q=s=>'document.querySelector('+JSON.stringify(s)+')';
export async function checkChatOpinion(ctx,id,inspectionLimit=false) {
  const {root,call,evaluate,wait}=ctx, input=browserInput(ctx);
  const base=root+'/api/cases/'+id, task=await (await fetch(base)).json();
  assert.ok(task.title.startsWith('合成演练'));
  const {report,payment_rows:rows}=await (await fetch(base+'/reports/1')).json();
  const checks=rows.map(row=>report.findings.find(f=>row.checks.includes(f.id) && f.rule==='F03'));
  assert.deepEqual(checks.map(f=>f.status),['ok','risk']);
  const ledger=report.graph.acceptance_reservation_sources;
  const note=inspectionLimit?ledger.lines.find(n=>n.kind==='limited'):ledger.payment_opinions.find(n=>n.stance==='hold');
  const label=inspectionLimit?'验收范围与保留意见':'验收单付款意见';
  const page=note.doc+'/p'+note.page;
  assert.ok(checks[1].evidence.includes(page) && !checks[0].evidence.includes(page));
  const original='[data-'+(inspectionLimit?'reservation':'opinion')+'-original="'+page+'/l'+note.line+'"]';
  for (const width of [1440,390,320]) {
    await size(ctx,width);
    for (const [index,f] of checks.entries()) {
      const url=root+'/workpaper/'+id+'?rev=1&payrow='+rows[index].key;
      await call('Page.navigate',{url});
      await wait('PaymentRows.scope()?.key==='+JSON.stringify(rows[index].key),'selected recipient');
      if (width<=1000) await input.click(q('#payment-chat-open'));
      await requestTestSummary(ctx);
      await input.click(q('.chat-turn:last-child .chat-result-card [data-status="'+f.status+'"]'));
      const card='.chat-turn:last-child .chat-result-card [data-chat-finding="'+f.id+'"]';
      if (!await evaluate(q(card))) await input.click(q('.chat-turn:last-child .chat-result-card .chat-more'));
      await input.click(q(card+' > summary'));await wait(q(card+' .chat-check-body'),'expanded settlement');
      const opinion='[...document.querySelectorAll('+JSON.stringify(card+' details > summary')+')].find(s=>s.textContent==='+JSON.stringify(label)+')';
      if (index===0) {assert.equal(await evaluate('!!'+opinion),false);continue;}
      await input.click(opinion);await wait(q(card+' '+original+' q')+'?.textContent==='+JSON.stringify(note.quote),'printed qualification on the selected acceptance sheet');
      await inspect(ctx,width,card+' '+original,inspectionLimit?'recipient-inspection-limit':'recipient-payment-opinion');
      const a=card+' '+original+' a';await input.click(q(a));
      const atLine=q('#page-dialog')+'.open && '+q('.page-view')+'?.dataset.doc==='+JSON.stringify(note.doc)+' && '+q('.page-view')+'.dataset.page==='+JSON.stringify(String(note.page))+' && '+q('#page-dialog .located')+'?.textContent.includes('+JSON.stringify(note.quote)+')';
      await wait(atLine,'open the quoted line on the issued original');
      await call('Page.reload',{ignoreCache:true});await wait(atLine,'issued opinion link survives reload');
      assert.equal(await evaluate('PaymentRows.scope()?.key'),rows[index].key);
    }
  }
  console.log('PASS · 两个收款人的结算卡独立，'+label+'可在桌面和手机回到同版验收原行');
}

export async function checkChatBasis(ctx,id,live) {
  const {root,call,evaluate,wait}=ctx, input=browserInput(ctx);
  const base=root+'/api/cases/'+id, task=await (await fetch(base)).json();
  assert.ok(task.title.startsWith('合成演练'));
  await call('Network.enable');
  await call('Network.setBlockedURLs',{urls:[root+'/api/controls*']});
  for (const rev of new Set([1,task.rev])) {
    const paper=base+'/reports/'+rev, bundle=await (await fetch(paper)).json(), {report}=bundle;
    const row=bundle.payment_rows[1], finding=report.findings.find(f=>row.checks.includes(f.id) && f.rule==='F03');
    const sourceKeys=report.policy.rule_sources[finding.rule], check='.chat-turn:last-child .chat-result-card [data-chat-finding="'+finding.id+'"]';
    const basis=check+' .chat-rule-basis', pane=basis+' .catalog-sources';
    assert.ok(sourceKeys.length>1);
    for (const width of [1440,1024,820,768,390,320]) {
      await size(ctx,width);await call('Page.navigate',{url:root+'/workpaper/'+id+'?rev='+rev+'&payrow='+row.key});
      await wait(q('#chat-scope')+'?.textContent.endsWith("R"+state.bundle?.rev)','pinned row');
      if (width<=1000) await input.click(q('#payment-chat-open'));
      await requestTestSummary(ctx);
      await input.click(q('.chat-turn:last-child .chat-result-card [data-status="'+finding.status+'"]'));
      if (!await evaluate(q(check))) await input.click(q('.chat-turn:last-child .chat-result-card .chat-more'));
      await input.click(q(check+' > summary'));await wait(q(basis)+'?.isConnected','archived procedure');
      assert.equal(await evaluate(q(basis)+'.open'),false);
      await input.click(q(basis+' > summary'));
      await wait(q(pane+' select')+'?.options.length==='+sourceKeys.length,'archived sources');
      assert.equal(await evaluate(q(basis+' > p')+'.textContent'),finding.basis);
      assert.equal(await evaluate(q(basis+' .chat-rule-version')+'.textContent'),finding.id+' · 规则版本 '+finding.version);
      for (const [index,key] of sourceKeys.entries()) {
        if (index) {
          await evaluate(q(pane+' [aria-label="下一条制度出处"]')+'.focus()');await input.key('Enter');
        }
        const source=report.policy.sources[key];
        await wait(q(pane)+'?.dataset.source==='+JSON.stringify(key),'switch signed references');
        assert.deepEqual(await evaluate('['+[q(pane+' .catalog-source-title')+'.textContent',q(pane+' .catalog-locator')+'.textContent',
          q(pane+' .catalog-scope p')+'.textContent',q(pane+' .catalog-official')+'.href'].join(',')+']'),
          [source.title,[source.locator,source.edition].filter(Boolean).join(' · '),source.scope,source.url]);
      }
      assert.ok(await evaluate(q(pane)+'.scrollWidth<='+q(pane)+'.clientWidth+1 && document.documentElement.scrollWidth<=innerWidth'));
      await inspect(ctx,width,pane,'payment-chat-basis-r'+rev);
      if (width===390 && live) {
        const {turns}=await (await fetch(paper+'/chat?payrow='+row.key)).json();
        const turn=turns.findLast(t=>t.answer?.kind==='basis' && t.answer.findings.includes(finding.id));
        assert.ok(turn?.answer.response_id);
        const reply='.chat-turn[data-key="'+turn.key+'"] [data-chat-finding="'+finding.id+'"] .chat-rule-basis';
        await wait(q(reply)+'?.open && '+q(reply+' .catalog-source-title')+'?.textContent==='+JSON.stringify(report.policy.sources[sourceKeys[0]].title),'answer opens its archived source');
        assert.equal(await evaluate(q(reply+' > p')+'.textContent'),finding.basis);
      }
    }
    assert.equal((await (await fetch(paper)).json()).sha256,bundle.sha256);
    console.log('PASS · R'+rev+' 第 '+row.key+' 行 '+finding.id+'、归档程序 '+finding.version+'、'+sourceKeys.length+' 条制度出处与适用范围，六种屏宽');
  }
  await call('Network.setBlockedURLs',{urls:[]});
}

export async function checkChatOriginals(ctx,id) {
  const {root,call,evaluate,wait}=ctx, input=browserInput(ctx);
  const base=root+'/api/cases/'+id, task=await (await fetch(base)).json();
  assert.ok(task.title.startsWith('合成演练'));
  const bundle=await (await fetch(base+'/reports/1')).json(), {report}=bundle;
  const row=bundle.payment_rows[1], finding=report.findings.find(f=>row.checks.includes(f.id) && f.rule==='F03');
  const fields=new Map(report.graph.facts.map(f=>[f.id,f]));
  const pageIds=new Set(report.graph.nodes.filter(n=>n.type==='page').map(n=>n.id));
  const cited=[...new Set(finding.evidence)].filter(ref=>row.facts.includes(ref) || pageIds.has(ref) && row.facts.some(id=>id.startsWith(ref+'/')));
  const groups=Map.groupBy(cited,ref=>pageIds.has(ref)?ref:ref.slice(0,ref.lastIndexOf('/')));
  const last=cited.find(ref=>fields.get(ref)?.field==='acceptance_result'), lastPage=last.slice(0,last.lastIndexOf('/'));
  assert.ok(cited.length>2 && groups.size>=3 && cited.indexOf(last)>1);
  const url=root+'/workpaper/'+id+'?rev=1&payrow='+row.key;
  const check='.chat-turn:last-child .chat-result-card [data-chat-finding="'+finding.id+'"]', group=check+' .chat-originals';
  for (const width of [1440,1024,820,768,390,320]) {
    await size(ctx,width);
    await call('Page.navigate',{url});await wait(q('#chat-scope')+'?.textContent.endsWith("R"+state.bundle?.rev)','issued row');
    assert.equal(await evaluate('document.title'),'付款审核底稿');
    if (width<=1000) await input.click(q('#payment-chat-open'));
    await requestTestSummary(ctx);
      await input.click(q('.chat-turn:last-child .chat-result-card [data-status="'+finding.status+'"]'));
    if (!await evaluate(q(check))) await input.click(q('.chat-turn:last-child .chat-result-card .chat-more'));
    await input.click(q(check+' > summary'));
    await wait(q(group)+'?.getClientRects().length','complete original index');
    assert.match(await evaluate(q(group+' summary')+'.textContent'),new RegExp(groups.size+' 页 · '+cited.length+' 项'));
    await input.click(q(group+' summary'));
    await wait(q(group+' select')+'?.options.length==='+groups.size,'referenced pages');
    for (const [index,[page,refs]] of [...groups].entries()) {
      if (index) {
        await evaluate(q(group+' [aria-label="下一引用页"]')+'.focus()');
        await input.key('Enter');
      }
      await wait(q(group+' select')+'.value==='+JSON.stringify(page),'keyboard selects original page');
      const displayed=await evaluate('[...document.querySelectorAll('+JSON.stringify(group+' [data-original-ref]')+')].map(a=>a.dataset.originalRef)');
      assert.deepEqual(displayed,refs,'only the sources cited on this page, in their original order');
    }
    assert.equal(await evaluate(q(group+' select')+'.value'),lastPage);
    await inspect(ctx,width,group,'payment-chat-originals');
    await input.click(q(group+' [data-original-ref="'+last+'"]'));
    await wait(q('#page-dialog')+'.open && '+q('.evidence-row.located')+'?.dataset.fact==='+JSON.stringify(last),'source opens at the cited acceptance line');
    assert.equal(await evaluate(q('#reader-revision')+'.textContent'),'R1');
    assert.ok(await evaluate('new URLSearchParams(location.hash.split("?")[1]).get("payrow")==='+JSON.stringify(row.key)));
    if (width===390) {
      await call('Page.reload',{ignoreCache:true});
      await wait(q('#page-dialog')+'?.open && '+q('.evidence-row.located')+'?.dataset.fact==='+JSON.stringify(last),'reopen source from saved route');
    }
    const wholePage=cited.find(ref=>pageIds.has(ref));
    if (width===1440 && wholePage) {
      await input.key('Escape');
      await evaluate(q(group+' select')+'.value='+JSON.stringify(wholePage)+';'+q(group+' select')+'.dispatchEvent(new Event("change"))');
      await input.click(q(group+' [data-original-ref="'+wholePage+'"]'));
      await wait(q('#attachment-preview')+'?.dataset.preview==='+JSON.stringify(wholePage)+' && '+q('.attachment-plane img')+'?.naturalWidth>0','the cited whole page opens inline');
    }
  }
  console.log('PASS · R1 第 '+row.key+' 行，'+groups.size+' 页、'+cited.length+' 项引用全量核对、手机键盘切页、固定版次原行与刷新恢复');
}

export async function checkPaymentChatProgress(ctx) {
  const {root,call,evaluate,wait}=ctx,input=browserInput(ctx);
  assert.ok(!['8000','8010'].includes(new URL(root).port),'live submission uses a disposable local workspace');
  const dir=resolve('docs/samples/generated/相似合同编号的两方分款');
  const payment=JSON.parse(await readFile(join(dir,'付款申请.json'),'utf8'));
  await size(ctx,1440);await call('Page.navigate',{url:root+'/app#desk'});
  await openDebugIntake(ctx);
  await openFeedback(ctx);
  await wait(q('#walk-dialog')+'.open && !'+q('#walk-save')+'.disabled','feedback on the separate business form');
  const note='合成走查 · 核对业务提单页的录入位置';
  await evaluate(q('#walk-text')+'.value='+JSON.stringify(note)+';'+q('#walk-text')+'.dispatchEvent(new Event("input"))');
  await input.click(q('#walk-save'));await wait('!'+q('#walk-dialog')+'.open','business walkthrough saved');
  const saved=(await (await fetch(root+'/api/walkthrough')).json()).notes.find(n=>n.text===note);
  assert.equal(saved.context.screen,'apply');assert.equal(saved.context.intake,'purchase');
  await selectRecipientEntry(ctx);
  await evaluate(q('#upload-title')+'.value="合成演练 · 审核进度卡";'+q('#upload-submitter')+'.value="演练经办员";'+
    q('#upload-department')+'.value="演练采购部";'+q('#payment-payer')+'.value='+JSON.stringify(payment.payer)+';'+
    q('#payment-total')+'.value='+JSON.stringify(payment.total)+';'+q('#add-payee')+'.click()');
  await evaluate('for(const [i,row] of '+JSON.stringify(payment.recipients)+'.entries()) for(const [k,v] of Object.entries(row)) {'+
    'const field=document.querySelectorAll("#payment-rows tr")[i].querySelector("[data-field="+k+"]");field.value=v;field.dispatchEvent(new Event("input",{bubbles:true}));}');
  const {root:dom}=await call('DOM.getDocument');
  const {nodeId}=await call('DOM.querySelector',{nodeId:dom.nodeId,selector:'#upload-files'});
  await call('DOM.setFileInputFiles',{nodeId,files:['合成演练1.pdf','合成演练2.pdf'].map(name=>join(dir,name))});
  await input.click(q('#submit-files'));
  const meter=q('#chat-inspection .payment-run progress');
  await wait(meter+'?.getClientRects().length && state.detail.progress>0','server-backed progress inside the finance sidebar',120000);
  assert.ok(await evaluate(q('#chat-question')+'.disabled && !'+q('.chat-result-card')+' && '+meter+'.value===state.detail.progress'));
  await wait(q('#chat-scope')+'?.textContent.endsWith("R1") && !'+q('#chat-question')+'.disabled','issued revision is ready for explicit questions',240000);
  assert.ok(await evaluate(q('#chat-inspection .inspection-card')+'?.getClientRects().length && !'+q('#chat-turns .chat-result-card')));
  console.log('PASS · 提单流程、资料处理进度和 R1 助手状态');
}
export async function checkPaymentChat(ctx,id) {
  const {root,call,evaluate,wait}=ctx, input=browserInput(ctx);
  const url=root+'/workpaper/'+id+'?rev=1', api=root+'/api/cases/'+id+'/reports/1';
  const bundle=await (await fetch(api)).json(), rows=bundle.payment_rows;
  const saved=await (await fetch(api+'/chat?thread=payment')).json();
  assert.ok(rows.length>=2 && saved.sha256===bundle.sha256);
  const field=q('#chat-question'), turns=q('#chat-turns'), tab=n=>q('#payment-row-nav [data-row-key="'+rows[n].key+'"]');
  const draft='请核对第二位收款人的验收依据';
  for (const width of [1440,1024,820,768,390,320]) {
    await size(ctx,width);
    await call('Page.navigate',{url:url+'&walktab=graph'});
    await wait(q('#chat-scope')+'?.textContent==="整笔付款 · R1" && state.bundle?.rev===1','legacy graph link opens the auditor workpaper');
    assert.equal(await evaluate('state.tab'),'report');
    assert.ok(!await evaluate('document.querySelector("#tabs [data-tab=graph],.graph-directions,.graph-relations,#chat-result,#chat-prompts")'));
    await checkFlatRows(ctx,'#payment-row-content > tr',rows.length);
    const layout=await evaluate(`(()=>{
      const bar=document.querySelector('.bar').getBoundingClientRect(), back=document.querySelector('#case-back').getBoundingClientRect();
      const banner=document.querySelector('#workspace-home').getBoundingClientRect();
      const controls=[...document.querySelectorAll('#case-actions a,#case-actions button,#case-actions select')].map(b=>b.getBoundingClientRect()).filter(r=>r.width);
      const p=document.querySelector('#case').getBoundingClientRect();
      return {toolbar:controls.every(r=>r.top>=bar.top && r.bottom<=bar.bottom && r.top<banner.bottom && r.bottom>banner.top),
        inside:back.top>=bar.top, left:p.left,right:innerWidth-p.right,overflow:document.documentElement.scrollWidth-innerWidth};
    })()`);
    assert.ok(layout.toolbar && layout.inside && layout.left<=24 && Math.abs(layout.left-layout.right)<=1 && layout.overflow===0,
      'banner and full-width payment sheet at '+width+' '+JSON.stringify(layout));
    if (width<=1000) await input.click(q('#payment-chat-open'));
    if (width===1440 || width===390) {
      const finding=bundle.report.findings.find(f=>f.status==='risk') || bundle.report.findings[0];
      const entry=q('#chat-inspection [data-finding="'+finding.id+'"]');
      assert.equal(await evaluate('document.querySelectorAll("#case-panel [data-finding]").length'),0);
      await evaluate('PaymentChat.openInspection(state.bundle.report.findings.find(f=>f.id==='+JSON.stringify(finding.id)+'))');
      assert.ok(await evaluate(entry+'?.open && !!'+entry+'.querySelector(".finding-body") && document.activeElement==='+entry+'.querySelector("summary")'));
      assert.ok(await evaluate(entry+'.querySelector(".finding-body .muted").textContent.includes('+JSON.stringify(finding.basis)+')'));
      assert.ok(await evaluate('document.documentElement.scrollWidth<=innerWidth'));
    }
    await wait(turns+'.children.length==='+saved.turns.length,'combined saved history');
    await evaluate(field+'.value='+JSON.stringify(draft)+';'+field+'.dispatchEvent(new Event("input"));window.savedThread=document.querySelector("#chat-turns").firstChild;window.chatReads=performance.getEntriesByType("resource").filter(e=>e.name.includes("/chat?")).length');
    if (width<=1000) await input.key('Escape');
    await input.click(tab(0));await input.click(tab(1));
    await wait('PaymentRows.scope()?.key==='+JSON.stringify(rows[1].key),'second payment row');
    if (width<=1000) await input.click(q('#payment-chat-open'));
    assert.ok(await evaluate(field+'.value==='+JSON.stringify(draft)+' && '+turns+'.firstChild===window.savedThread && '+q('#chat-scope')+'.textContent==="整笔付款 · R1" && performance.getEntriesByType("resource").filter(e=>e.name.includes("/chat?")).length===window.chatReads'));
    if (width===390) {
      await openPageTools(ctx);await input.key('Escape');await openFeedback(ctx);
      await wait(q('#walk-dialog')+'.open','feedback above chat');
      await input.click(q('#walk-close'));assert.equal(await evaluate(field+'.value'),draft);
    }
    if (width===1440) {
      await requestTestSummary(ctx,true);
      await input.click(tab(0));await evaluate('window.finishTestAnswer()');
      await wait(q('.chat-turn:last-child .chat-result-card')+'?.isConnected','answer survives switching rows while in flight');
      assert.deepEqual(await evaluate('[...document.querySelectorAll(".chat-turn:last-child .chat-metric strong")].map(e=>Number(e.textContent))'),
        ['issue','risk','missing','ok'].map(s=>bundle.report.result.counts[s]));
    }
    if (width===1440 || width===390) await inspect(ctx,width,width===1440?'#case-actions':'#payment-chat-drawer','payment-workpaper-final','start');
    if (width<=1000) await input.key('Escape');
  }
  for (const width of [1440,390]) {
    await size(ctx,width);
    for (const [anchor,target] of [['case-paper','case-actions'],['tabs',await evaluate('!!state.bundle?.report.graph.payment_request')?'case-title':width>1000?'tabs':'paper-view'],
      ['chat-result',width>1000?'payment-chat-title':'payment-chat-open']]) {
      await call('Page.navigate',{url:root+'/app?walkat='+anchor+'#case/'+id+'?rev=1&payrow=2&walktab=graph'});
      await wait(q('#'+target)+'?.matches(".walk-mark") && PaymentRows.scope()?.key==="2"','saved feedback target '+anchor);
      assert.equal(await evaluate('state.tab'),'report');
    }
  }
  await call('Page.navigate',{url:root+'/app#contracts'});await wait('!'+q('#contracts')+'.hidden','manual contract module');
  assert.ok(await evaluate(q('#case-actions')+'.hidden && '+q('#payment-chat')+'.hidden && !'+q('#payment-chat-drawer')+'.open'));
  assert.deepEqual((await (await fetch(api+'/chat?thread=payment')).json()).turns,saved.turns);
  console.log('PASS · 六种屏宽的顶栏、全宽底稿、图谱旧链接、整笔对话、切行保留草稿与回复、弹窗工具及合同模块隔离');
}
