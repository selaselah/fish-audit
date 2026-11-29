import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {browserInput,inspect,openDebugIntake,openFeedback,openPageTools,size} from './review-screen.mjs';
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
      await wait(q('#chat-result h3')+'?.textContent==="本行审核发现" && PaymentRows.scope()?.key==='+JSON.stringify(rows[index].key),'selected recipient');
      if (width<=1000) await input.click(q('#payment-chat-open'));
      await input.click(q('#chat-result [data-status="'+f.status+'"]'));
      const card='#chat-result [data-chat-finding="'+f.id+'"]';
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
    const sourceKeys=report.policy.rule_sources[finding.rule], check='#chat-result [data-chat-finding="'+finding.id+'"]';
    const basis=check+' .chat-rule-basis', pane=basis+' .catalog-sources';
    assert.ok(sourceKeys.length>1);
    for (const width of [1440,1024,820,768,390,320]) {
      await size(ctx,width);await call('Page.navigate',{url:root+'/workpaper/'+id+'?rev='+rev+'&payrow='+row.key});
      await wait(q('#chat-result h3')+'?.textContent==="本行审核发现"','pinned row');
      if (width<=1000) await input.click(q('#payment-chat-open'));
      await input.click(q('#chat-result [data-status="'+finding.status+'"]'));
      if (!await evaluate(q(check))) await input.click(q('#chat-result .chat-more'));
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
  const check='#chat-result [data-chat-finding="'+finding.id+'"]', group=check+' .chat-originals';
  for (const width of [1440,1024,820,768,390,320]) {
    await size(ctx,width);
    await call('Page.navigate',{url});await wait(q('#chat-result h3')+'?.textContent==="本行审核发现"','issued row');
    assert.equal(await evaluate('document.title'),'付款审核底稿');
    if (width<=1000) await input.click(q('#payment-chat-open'));
    await input.click(q('#chat-result [data-status="'+finding.status+'"]'));
    if (!await evaluate(q(check))) await input.click(q('#chat-result .chat-more'));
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
  await evaluate(q('#upload-title')+'.value="合成演练 · 审核进度卡";'+q('#upload-submitter')+'.value="演练经办员";'+
    q('#upload-department')+'.value="演练采购部";'+q('#payment-payer')+'.value='+JSON.stringify(payment.payer)+';'+
    q('#payment-total')+'.value='+JSON.stringify(payment.total)+';'+q('#add-payee')+'.click()');
  await evaluate('for(const [i,row] of '+JSON.stringify(payment.recipients)+'.entries()) for(const [k,v] of Object.entries(row)) {'+
    'const field=document.querySelectorAll("#payment-rows tr")[i].querySelector("[data-field="+k+"]");field.value=v;field.dispatchEvent(new Event("input",{bubbles:true}));}');
  const {root:dom}=await call('DOM.getDocument');
  const {nodeId}=await call('DOM.querySelector',{nodeId:dom.nodeId,selector:'#upload-files'});
  await call('DOM.setFileInputFiles',{nodeId,files:['合成演练1.pdf','合成演练2.pdf'].map(name=>join(dir,name))});
  await input.click(q('#submit-files'));
  await wait(q('#chat-result .chat-progress progress')+'?.getClientRects().length && state.detail.progress>0','server-backed progress inside the first chat card',120000);
  assert.ok(await evaluate(q('#chat-question')+'.disabled && !'+q('.chat-metric')+' && '+q('.chat-progress progress')+'.value===state.detail.progress && '+q('.chat-progress p')+'.textContent===state.detail.message'));
  await wait(q('#chat-result h3')+'?.textContent==="付款审核结果" && !'+q('.chat-prompt')+'?.disabled','issued result replaces progress in the same conversation',240000);
  const id=await evaluate('state.detail.id'), bundle=await (await fetch(root+'/api/cases/'+id+'/reports/1')).json();
  assert.deepEqual(await evaluate('[...document.querySelectorAll("#chat-result .chat-metric")].map(b=>Number(b.querySelector("strong").textContent))'),
    ['issue','risk','missing','ok'].map(key=>bundle.report.result.counts[key]));
  console.log('PASS · 独立业务提单、走查位置、真实分页审核进度和同一对话中的 R1 结果卡');
}
export async function checkPaymentChat(ctx,id,live) {
  const {root,call,evaluate,wait}=ctx, input=browserInput(ctx);
  const url=root+'/workpaper/'+id+'?rev=1';
  const task=await (await fetch(root+'/api/cases/'+id)).json();
  assert.ok(task.title.startsWith('合成演练') && task.payment_request.recipients.length>1);
  const bundle=await (await fetch(root+'/api/cases/'+id+'/reports/1')).json();
  await call('Page.navigate',{url});
  await wait(q('#chat-result h3')+'?.textContent==="付款审核结果" && !'+q('.chat-prompt')+'?.disabled','issued result appears as the first assistant card');
  assert.deepEqual(await evaluate('[...document.querySelectorAll(".chat-metric strong")].map(e=>Number(e.textContent))'),
    ['issue','risk','missing','ok'].map(s=>bundle.report.result.counts[s]));
  assert.equal(await evaluate(q('#chat-result > .chat-byline')+'.textContent'),'审核助手 · R1');
  assert.equal(await evaluate(q('#chat-result time')+'.dateTime'),bundle.created);
  for (const width of [1440,1024,820,768,390,320]) {
    await size(ctx,width);await evaluate('scrollTo({top:0,behavior:"instant"})');
    await checkFlatRows(ctx,'#payment-row-content > tr',task.payment_request.recipients.length);
    if (width<=1000) {
      await input.click(q('#payment-chat-open'));await wait(q('#payment-chat-drawer')+'.open','mobile conversation');
      const edges=await evaluate('(()=>{const r=document.querySelector("#payment-chat-drawer").getBoundingClientRect();return [r.left,r.right,innerWidth]})()');
      assert.ok(edges[0]>0 && edges[1]===edges[2],'the drawer opens from the right and leaves a visible backdrop');
    } else {
      assert.ok(await evaluate(q('#payment-chat')+'.getBoundingClientRect().left >= '+q('#case-paper')+'.getBoundingClientRect().right'));
    }
    const composer=await evaluate('(()=>{const b=document.querySelector("#chat-send"),r=b.getBoundingClientRect();return r.bottom<=innerHeight && document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)===b})()');
    assert.ok(composer,'composer stays on screen and clear of feedback at '+width);
    if (width<=1000) assert.ok(await evaluate(q('#page-tools-toggle')+'.getBoundingClientRect().top>='+q('.chat-scroll')+'.getBoundingClientRect().bottom && '+
      q('#payment-chat-drawer .modal-page-tools')+'.getBoundingClientRect().top>='+q('#chat-compose')+'.getBoundingClientRect().bottom'),'feedback leaves the last message and compose field readable');
    if ([320,390,1440].includes(width)) {
      await openPageTools(ctx);
      assert.ok(await evaluate(q('#new-case')+'.getClientRects().length'),'debug is reachable from the same menu as feedback');
      await openFeedback(ctx);
      await wait(q('#walk-dialog')+'?.open && !'+q('#walk-save')+'.disabled','feedback in the current payment');
      await input.click(q('#walk-close'));
      await wait('document.activeElement.id==='+JSON.stringify(width<=1000?'walk-launch':'page-tools-toggle')+' && !'+q('#page-tools')+'.open','focus returns to the feedback trigger');
    }
    await inspect(ctx,width,width<=1000?'#payment-chat-drawer':'#payment-chat','payment-chat');
    if (width<=1000) {
      if (width===390) {
        for (const type of ['mousePressed','mouseReleased']) await call('Input.dispatchMouseEvent',{type,button:'left',clickCount:1,x:4,y:160});
      } else await input.key('Escape');
      await wait('!'+q('#payment-chat-drawer')+'.open && document.activeElement.id==="payment-chat-open"','return to payment after chat');
    }
  }
  await size(ctx,1440);
  await wait(q('#payment-chat #chat-result .chat-metric')+'?.getClientRects().length && !'+q('#payment-chat-drawer')+'.open','desktop result card after closing the drawer');
  if (bundle.report.result.counts.ok) {
    await input.click(q('#chat-result .chat-metric[data-status=ok]'));
    const matched=bundle.report.findings.find(f=>f.status==='ok');
    await wait(q('#chat-result [data-chat-finding="'+matched.id+'"] summary')+'?.getClientRects().length','matching check in the desktop card');
    await input.click(q('#chat-result [data-chat-finding="'+matched.id+'"] summary'));
    await wait(q('#chat-result [data-chat-finding="'+matched.id+'"] a[href*="finding="]')+'?.getClientRects().length','matched checks can be audited from the card');
  }
  const status=['risk','issue','missing'].find(s=>bundle.report.result.counts[s]>0);
  await input.click(q('.chat-metric[data-status="'+status+'"]'));
  assert.ok(await evaluate('[...document.querySelectorAll("#chat-result .chat-check .chat-severity")].every(x=>x.classList.contains('+JSON.stringify(status)+'))'));
  await input.click(q('#chat-result .chat-disclosure summary'));
  await wait(q('#chat-result .chat-check-body a[href*="finding="]')+'?.getClientRects().length','open finding inside the assistant card');
  await call('Page.navigate',{url:url+'&payrow=1'});
  await wait(q('#chat-result h3')+'?.textContent==="本行审核发现" && !'+q('.chat-prompt')+'?.disabled','row-bound chat');
  assert.ok(await evaluate(q('#chat-scope')+'.textContent.includes('+JSON.stringify(task.payment_request.recipients[0].name)+')'));
  assert.equal(await evaluate(q('#chat-result .chat-verdict-scope')+'.textContent'),'整笔建议');
  assert.equal(await evaluate(q('#chat-result .payment-ai-result .tag')+'.textContent'),await evaluate('statusName('+JSON.stringify(bundle.report.result.verdict)+')'));
  if (live) {
    const history=()=>evaluate('(async()=>{const u=Team.cases()+"/"+state.detail.id+"/reports/1/chat?payrow=1";return (await api(u)).turns})()');
    async function ask(question,kind) {
      let saved=(await history()).find(t=>t.question===question && t.status==='done');
      if (!saved) {
        await evaluate(q('#chat-question')+'.value='+JSON.stringify(question)+';'+q('#chat-question')+'.dispatchEvent(new Event("input"))');
        await input.click(q('#chat-send'));
        await wait(q('#chat-status')+'?.textContent==="已回答" || !!document.querySelector("#chat-turns .chat-turn:last-child .chat-error")','assistant replies to a real question',120000);
        saved=(await history()).at(-1);
      }
      assert.equal(saved.status,'done',saved.error);assert.equal(saved.answer.kind,kind);
      assert.ok(saved.answer.response_id);return saved;
    }
    const source=await ask('第一行填报的合同号和原合同第 1 页印的合同号有差异，原合同那一行的原文是什么？请引用原件字段。','evidence');
    const fact=bundle.report.graph.facts.find(f=>f.id===source.answer.facts[0]);
    assert.equal(fact.field,'contract_id');
    const sourceTurn='.chat-turn[data-key="'+source.key+'"]';
    assert.ok(await evaluate(q(sourceTurn)+'.textContent.includes('+JSON.stringify(fact.source_line.text)+')'));
    const follow=await ask('那这个合同号差异，对本行的收款依据检查有什么影响？','findings');
    assert.ok(follow.answer.findings.every(k=>bundle.payment_rows[0].checks.includes(k)));
    for (const id of follow.answer.findings) {
      const f=bundle.report.findings.find(f=>f.id===id), source='#chat-turns .chat-turn[data-key="'+follow.key+'"] [data-chat-finding="'+id+'"]';
      const refs=f.evidence.filter(ref=>bundle.report.graph.nodes.some(n=>n.id===ref && (n.type==='payment_request' || n.type==='payment_recipient' && n.line===1)));
      assert.deepEqual(await evaluate('[...document.querySelectorAll('+JSON.stringify(source+' [data-payment-source]')+')].map(b=>b.dataset.paymentSource)'),[...new Set(refs)]);
      const payer=bundle.report.graph.nodes.find(n=>n.type==='payment_request' && refs.includes(n.id));
      if (payer) {
        await input.click(q(source+' [data-payment-source="'+payer.id+'"]'));
        assert.ok(await evaluate('document.activeElement.id==="payment-request-summary" && '+q('#payment-sheet')+'.dataset.payrow==="1"'));
      }
    }
    await inspect(ctx,1440,'#payment-chat','payment-chat-answer');
    await call('Page.reload',{ignoreCache:true});
    await wait(q(sourceTurn)+' && '+q('.chat-turn[data-key="'+follow.key+'"]'),'server-backed conversation survives refresh');
    assert.equal(await evaluate(q('.chat-scroll')+'.scrollTop'),0,'a saved conversation opens at its audit result');
    await size(ctx,390);
    await input.click(q('#payment-chat-open'));
    await wait('!'+q('#chat-result-jump')+'.hidden && '+q('#chat-result-jump')+'.dataset.target==="latest"','previous replies remain reachable from the card');
    await input.click(q('#chat-result-jump'));
    await wait(q('#chat-result-jump')+'.dataset.target==="result" && document.activeElement.matches(".chat-turn:last-child")','the current result is reachable from later replies');
    await input.click(q('#chat-result-jump'));
    assert.ok(await evaluate(q('.chat-scroll')+'.scrollTop===0 && document.activeElement.matches("#chat-result article")'));
    await input.click(q(sourceTurn+' .chat-source'));
    await wait(q('#page-dialog')+'.open && '+q('.evidence-row.located')+'?.dataset.fact==='+JSON.stringify(fact.id),'answer opens its archived original');
    assert.equal(await evaluate(q('#payment-chat-drawer')+'.open'),false);
    await input.key('Escape');await size(ctx,1440);await call('Page.navigate',{url:url+'&payrow=2'});
    await wait(q('#chat-scope')+'?.textContent.includes("第 2 行") && !'+q('.chat-prompt')+'?.disabled','second row visible');
    assert.equal(await evaluate('!!'+q(sourceTurn)),false);
  }
  await size(ctx,390);await input.click(q('#payment-chat-open'));
  await input.click(q('#chat-result .chat-whole'));
  await wait(q('#payment-chat-drawer')+'.open && '+q('#chat-scope')+'.textContent.startsWith("整笔付款") && '+q('#chat-result h3')+'.textContent==="付款审核结果"','switch from a row to the whole verdict inside chat');
  await call('Page.navigate',{url:root+'/app#contracts'});await wait('!'+q('#contracts')+'.hidden','manual contracts open');
  assert.ok(await evaluate(q('#payment-chat')+'.hidden && !'+q('#payment-chat-drawer')+'.open'));
  console.log('PASS · 右侧 AI 对话、审核卡片筛选、整笔与本行隔离、手机抽屉和六种宽度'+(live?'、真实问答与原件回查':''));
}
