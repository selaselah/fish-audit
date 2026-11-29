import assert from 'node:assert/strict';
import {accessibility,browserInput,openFeedback,size} from './review-screen.mjs';

const q=s=>'document.querySelector('+JSON.stringify(s)+')';
export async function checkPaymentDesk(ctx,cid,wid,disposable=false) {
  const {root,call,evaluate,wait}=ctx, input=browserInput(ctx);
  const route='/app#'+(wid?'w/'+wid+'/':'')+'case/'+cid;
  await call('Page.navigate',{url:root+route+'?walktab=graph'});
  await wait(q('#payment-outcome .primary')+'?.getClientRects().length && '+q('.payment-original-scroll img')+'?.naturalWidth>0','application, original and pending decision');
  const rev=await evaluate('state.bundle.rev'), recipients=await evaluate('state.bundle.report.graph.payment_request.recipients.length');
  for (const [width,height] of [[1440],[1280,720],[1024],[820],[768],[390],[375,667],[320]]) {
    await size(ctx,width);
    if (height) await call('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:width<600});
    await evaluate('scrollTo({top:0,behavior:"instant"})');
    const layout=await evaluate(`(()=>{
      const rect=id=>document.getElementById(id).getBoundingClientRect();
      const tabs=rect('payment-row-nav'), sheet=rect('payment-sheet'), original=rect('payment-original'), outcome=rect('payment-outcome');
      return {stacked:tabs.bottom<=sheet.top && sheet.bottom<=original.top && original.bottom<=outcome.top &&
        sheet.left===original.left && sheet.right===original.right && original.right===outcome.right,
        chatColumn:rect('payment-chat').width>0 && rect('payment-chat').left>=original.right,
        chatTrigger:rect('payment-chat-open').width>0, back:rect('case-back').height>0 && document.getElementById('payment-subnav').hidden};
    })()`);
    assert.deepEqual(layout,{stacked:true,chatColumn:width>1000,chatTrigger:width<=1000,back:true},'one workpaper column and a responsive assistant at '+width);
    const inView=await evaluate('["#payment-request-summary","#payment-row-content tr","#payment-original .payment-original-frame","#payment-outcome .primary"].every(s=>{const r=document.querySelector(s).getBoundingClientRect();return r.top>=0 && r.height>0 && r.bottom<=innerHeight})');
    assert.ok(inView,'payer, original and decision are in the first viewport at '+width);
    const clickable=await evaluate('["#payment-original .original-zoom-label","#payment-outcome .primary"].every(s=>{const b=document.querySelector(s),r=b.getBoundingClientRect();return document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)?.closest("button")===b})');
    assert.ok(clickable,'reviewer can read and sign without overlays covering the controls at '+width);
    assert.ok(await evaluate('["#payment-original-page","#payment-original .original-zoom-label"].every(s=>document.querySelector(s).getBoundingClientRect().height>=44)'),'original page controls at '+width);
    if ([390,1440].includes(width)) await accessibility(ctx,'付款同屏审核 '+width);
  }
  const picker=q('#payment-original-page');
  await evaluate(picker+'.selectedIndex='+picker+'.options.length-1;'+picker+'.dispatchEvent(new Event("change"))');
  const ref=await evaluate(picker+'.value');
  await call('Page.reload',{ignoreCache:true});
  await wait(picker+'?.value==='+JSON.stringify(ref)+' && '+q('.payment-original-scroll img')+'?.naturalWidth>0 && '+q('#tabs [data-tab=graph]')+'?.ariaPressed==="true"','same original page and graph after refresh');
  if (disposable) {
    assert.ok(!['8000','8010'].includes(new URL(root).port),'save feedback only in isolated workspaces');
    await openFeedback(ctx);
    await wait(q('#walk-dialog')+'.open && !'+q('#walk-save')+'.disabled','record the page beside the graph');
    await evaluate(q('#walk-text')+'.value="演练走查 · 同屏原页";'+q('#walk-text')+'.dispatchEvent(new Event("input"))');
    await input.click(q('#walk-save'));await wait('!'+q('#walk-dialog')+'.open','save a graph-tab original');
    await input.click(q('#tabs [data-tab=report]'));await openFeedback(ctx);
    await wait(q('#walk-dialog')+'.open && !'+q('#walk-saved')+'.disabled','open saved notes');await input.click(q('#walk-saved'));
    const link=q('#walk-history a[href*="walkat=payment-original"]');
    await wait(link+'?.getClientRects().length','graph-tab note in history');await input.click(link);
    await wait(q('#payment-original')+'?.matches(".walk-mark") && '+picker+'?.value==='+JSON.stringify(ref)+' && '+q('#tabs [data-tab=graph]')+'?.ariaPressed==="true"','return to the same original alongside the graph');
  }
  await input.click(q('#payment-original .original-zoom-label'));
  const [doc,page]=ref.split('/p');
  await wait(q('#page-dialog')+'.open && '+q('.page-view')+'?.dataset.doc==='+JSON.stringify(doc)+' && '+q('.page-view')+'.dataset.page==='+JSON.stringify(page),'enlarge the selected original');
  await input.key('Escape');
  await input.click(q('#payment-outcome .primary'));
  await wait(q('#review-dialog')+'.open','human review opens directly on graph tab');
  assert.equal(await evaluate('document.querySelectorAll("#review-context .review-payees tbody tr").length'),recipients);
  if (!disposable) {
    await input.key('Escape');console.log('PASS · 付款申请、可读原页与人工结论八种视口同屏，跨页原件可刷新、放大并审核整笔付款');return;
  }
  assert.ok(!['8000','8010'].includes(new URL(root).port),'sign only an isolated test payment');
  if (!wid) await evaluate(q('#reviewer')+'.value="演练初核员"');
  const decision=wid?'return':'escalate';
  await evaluate(q('#review-decision input[value='+decision+']')+'.click();'+q('#review-note')+'.value="演练：请复核收款行的账号依据。";'+q('#review-form')+'.requestSubmit()');
  await wait(q('.payment-final-status')+'?.dataset.decision==='+JSON.stringify(decision),'signed decision on the overview');
  if (!wid) {
    await input.click(q('#payment-outcome .primary'));
    await wait(q('#peer-dialog')+'.open','independent local peer decision');
    await evaluate(q('#peer-reviewer')+'.value="演练复核员";'+q('#peer-findings input')+'.click();'+q('#peer-decision')+'.value="return";'+q('#peer-note')+'.value="演练复核：补充不同收款人使用该账号的依据。";'+q('#peer-form')+'.requestSubmit()');
    await wait(q('.payment-final-status')+'?.dataset.decision==="return"','final peer decision');
    assert.equal(await evaluate('state.bundle.rev'),rev+1);
  }
  await call('Page.reload',{ignoreCache:true});
  await wait(q('.payment-final-status')+'?.textContent==="已驳回" && '+q('.payment-signature')+'?.textContent.includes("依据")','posted result and reason survive reload');
  assert.equal(await evaluate('!!document.querySelector("#payment-outcome > .primary")'),false);
  assert.equal(await evaluate(q('.payment-ai-result .tag')+'.textContent'),'需要人工校验');
  console.log('PASS · '+(wid?'企业人工退回':'本机两人复核')+'从同屏审核提交后显示签收人、意见和版次');
}
