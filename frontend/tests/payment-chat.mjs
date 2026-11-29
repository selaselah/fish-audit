import assert from 'node:assert/strict';
import {browserInput,inspect,size} from './review-screen.mjs';
import {checkFlatRows} from './payment-rows.mjs';

const q=s=>'document.querySelector('+JSON.stringify(s)+')';
export async function checkPaymentChat(ctx,id,live) {
  const {root,call,evaluate,wait}=ctx, input=browserInput(ctx);
  const url=root+'/workpaper/'+id+'?rev=1';
  const task=await (await fetch(root+'/api/cases/'+id)).json();
  assert.ok(task.title.startsWith('合成演练') && task.payment_request.recipients.length>1);
  const bundle=await (await fetch(root+'/api/cases/'+id+'/reports/1')).json();
  await call('Page.navigate',{url});
  await wait(q('#chat-result h3')+'?.textContent==="付款审核结果" && !'+q('.chat-prompt')+'?.disabled','issued result appears as the first assistant card');
  assert.deepEqual(await evaluate('[...document.querySelectorAll(".chat-metric strong")].map(e=>Number(e.textContent))'),
    ['issue','risk','missing'].map(s=>bundle.report.result.counts[s]));
  for (const width of [1440,1024,820,768,390,320]) {
    await size(ctx,width);await evaluate('scrollTo({top:0,behavior:"instant"})');
    await checkFlatRows(ctx,'#payment-row-content > tr',task.payment_request.recipients.length);
    if (width<=1000) {
      await input.click(q('#payment-chat-open'));await wait(q('#payment-chat-drawer')+'.open','mobile conversation');
    } else {
      assert.ok(await evaluate(q('#payment-chat')+'.getBoundingClientRect().left >= '+q('#case-paper')+'.getBoundingClientRect().right'));
    }
    const composer=await evaluate('(()=>{const b=document.querySelector("#chat-send"),r=b.getBoundingClientRect();return r.bottom<=innerHeight && document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)===b})()');
    assert.ok(composer,'composer stays on screen and clear of feedback at '+width);
    await inspect(ctx,width,width<=1000?'#payment-chat-drawer':'#payment-chat','payment-chat');
    if (width<=1000) {
      await input.key('Escape');await wait('!'+q('#payment-chat-drawer')+'.open && document.activeElement.id==="payment-chat-open"','return to payment after chat');
    }
  }
  await size(ctx,1440);
  const status=['risk','issue','missing'].find(s=>bundle.report.result.counts[s]>0);
  await input.click(q('.chat-metric[data-status="'+status+'"]'));
  assert.ok(await evaluate('[...document.querySelectorAll("#chat-result .chat-check .chat-severity")].every(x=>x.classList.contains('+JSON.stringify(status)+'))'));
  await input.click(q('#chat-result .chat-disclosure summary'));
  await wait(q('#chat-result .chat-check-body a[href*="finding="]')+'?.getClientRects().length','open finding inside the assistant card');
  await call('Page.navigate',{url:url+'&payrow=1'});
  await wait(q('#chat-result h3')+'?.textContent==="本行审核发现" && !'+q('.chat-prompt')+'?.disabled','row-bound chat');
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
    await size(ctx,390);
    await input.click(q('#payment-chat-open'));
    await evaluate(q('.chat-scroll')+'.scrollTop='+q('.chat-scroll')+'.scrollHeight');
    await wait('!'+q('#chat-result-jump')+'.hidden','the current result is reachable from later replies');
    await input.click(q('#chat-result-jump'));
    assert.ok(await evaluate(q('.chat-scroll')+'.scrollTop===0 && document.activeElement.matches("#chat-result article")'));
    await input.click(q(sourceTurn+' .chat-source'));
    await wait(q('#page-dialog')+'.open && '+q('.evidence-row.located')+'?.dataset.fact==='+JSON.stringify(fact.id),'answer opens its archived original');
    assert.equal(await evaluate(q('#payment-chat-drawer')+'.open'),false);
    await input.key('Escape');await size(ctx,1440);await call('Page.navigate',{url:url+'&payrow=2'});
    await wait(q('#chat-scope')+'?.textContent.includes("第 2 行") && !'+q('.chat-prompt')+'?.disabled','second row visible');
    assert.equal(await evaluate('!!'+q(sourceTurn)),false);
  }
  await call('Page.navigate',{url:root+'/app#contracts'});await wait('!'+q('#contracts')+'.hidden','manual contracts open');
  assert.ok(await evaluate(q('#payment-chat')+'.hidden && !'+q('#payment-chat-drawer')+'.open'));
  console.log('PASS · 右侧 AI 对话、审核卡片筛选、整笔与本行隔离、手机抽屉和六种宽度'+(live?'、真实问答与原件回查':''));
}
