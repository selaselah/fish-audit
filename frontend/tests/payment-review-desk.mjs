import assert from 'node:assert/strict';
import {selectPaperView,browserInput,inspect,openFeedback,openPageTools,size} from './review-screen.mjs';

const q=s=>'document.querySelector('+JSON.stringify(s)+')';
export async function checkWorkpaperTabs(ctx) {
  const {call,evaluate,wait}=ctx, input=browserInput(ctx);
  async function switchGroup(selector,height) {
    const group=q(selector), options=group+'.querySelectorAll(":scope > button")';
    const selected=group+'.querySelector(":scope > button:is([aria-selected=true],[aria-pressed=true])")';
    await wait(selected+'?.checkVisibility()',selector+' is visible');
    const check=async expected=>{
      assert.deepEqual(await evaluate(`(()=>{
        const buttons=[...${options}], active=${selected}, style=getComputedStyle(active), line=getComputedStyle(active,'::after');
        return {index:buttons.indexOf(active),focus:document.activeElement===active,
          tabStops:buttons.filter(b=>b.tabIndex===0).length, height:Math.round(active.getBoundingClientRect().height),
          stroke:line.borderBottomWidth,shadow:style.boxShadow,outline:style.outlineWidth};
      })()`),{index:expected,focus:true,tabStops:1,height,stroke:'2px',shadow:'none',outline:'1px'},selector);
    };
    await evaluate(selected+'.focus({preventScroll:true})');
    await input.key('End');await check(await evaluate(options+'.length')-1);
    await input.key('Home');await check(0);
  }

  await call('Emulation.setTouchEmulationEnabled',{enabled:false});
  await size(ctx,1440);
  for (const selector of ['.payment-row-tabs','.transcript-switch','.document-views','.chat-views','.quality-tabs','.inspection-filters']) {
    await switchGroup(selector,40);
  }
  await input.click(q('#payment-original .original-zoom-label'));
  await wait(q('#page-dialog')+'.open','original reader opens');
  await switchGroup('#page-dialog .transcript-switch',40);
  await input.key('Escape');

  await size(ctx,390);
  await call('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:1});
  await switchGroup('.payment-row-tabs',44);
  await switchGroup('.attachment-pane-shortcuts',44);
  await input.tap(q('#payment-chat-open'));
  await wait(q('#payment-chat-drawer')+'.open','AI assistant opens on mobile');
  await switchGroup('#payment-chat-drawer .chat-views',44);
  await switchGroup('#payment-chat-drawer .quality-tabs',44);
  assert.ok(await evaluate('document.documentElement.scrollWidth<=innerWidth'),'narrow tab groups fit the viewport');
  await input.key('Escape');
  await call('Emulation.setTouchEmulationEnabled',{enabled:false});
  await size(ctx,1440);
  console.log('PASS · 付款底稿、原件阅读器和手机 AI 侧栏共用标签视觉及键盘行为');
}

export async function checkPaymentDesk(ctx,cid,wid,disposable=false) {
  const {root,call,evaluate,wait}=ctx, input=browserInput(ctx);
  const route='/app#'+(wid?'w/'+wid+'/':'')+'case/'+cid;
  await call('Page.navigate',{url:root+route+'?walktab=graph'});
  await wait(q('#payment-outcome .primary')+'?.getClientRects().length && '+q('.payment-original-scroll img')+'?.naturalWidth>0','application, original and pending decision');
  await size(ctx,1440);await input.click(q('#chat-inspect-view'));
  await checkWorkpaperTabs(ctx);
  const rev=await evaluate('state.bundle.rev'), recipients=await evaluate('state.bundle.report.graph.payment_request.recipients.length');
  for (const [width,height] of [[1920],[1440],[1280,720],[1024],[820],[768],[390],[375,667],[320]]) {
    await size(ctx,width);
    if (height) await call('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:width<600});
    await evaluate('scrollTo({top:0,behavior:"instant"})');
    const layout=await evaluate(`(()=>{
      const rect=id=>document.getElementById(id).getBoundingClientRect();
      const tabs=rect('payment-row-nav'), sheet=rect('payment-sheet'), original=rect('payment-original'), outcome=rect('payment-outcome'), fields=rect('payment-information');
      const rail=document.querySelector('.payment-file-rail').getBoundingClientRect(), preview=rect('payment-original-preview');
      const full=[document.getElementById('case'),document.querySelector('.header-inner')].every(node=>{
        const r=node.getBoundingClientRect();return r.left===0 && Math.abs(r.right-document.documentElement.clientWidth)<1;
      });
      return {flow:outcome.bottom<=tabs.top && tabs.bottom<=original.top && original.bottom<=sheet.top && original.left===sheet.left,
        viewSwitcher:document.getElementById('tabs').childElementCount || rect('paper-view').width,
        full,split:rail.left===original.left && rail.right<=preview.left && preview.left-rail.right<=12 && rail.top===preview.top && preview.width>rail.width,
        fieldsBeside:fields.top===preview.top && fields.left>=preview.right && fields.left-preview.right<=12 && (innerWidth<=565?Math.abs(fields.width-original.width)<1:Math.abs(fields.width-preview.width)<1),
        chatColumn:rect('payment-chat').width>0 && rect('payment-chat').left>=sheet.right,
        chatTrigger:rect('payment-chat-open').width>0, back:rect('case-back').height>0 && document.getElementById('payment-subnav').hidden};
    })()`);
    assert.deepEqual(layout,{flow:true,viewSwitcher:0,full:true,split:true,fieldsBeside:true,chatColumn:width>1000,chatTrigger:width<=1000,back:true},'edge-to-edge payment workbench, file list, original and global assistant at '+width);
    if (width<=565) {
      const fits=await evaluate(`(()=>{
        const scroll=document.querySelector('.attachment-column-scroll');
        const fields=document.getElementById('payment-information').getBoundingClientRect();
        return Math.abs(fields.left-scroll.getBoundingClientRect().right)<1;
      })()`);
      assert.ok(fits,'no partial field column in the original view at '+width);
    }
    const inView=await evaluate('["#payment-request-summary","#payment-original .original-zoom-label","#payment-outcome .primary"].every(s=>{const r=document.querySelector(s).getBoundingClientRect();return r.top>=0 && r.height>0 && r.bottom<=innerHeight})');
    if (!inView) assert.fail('付款主体、附件或签收按钮离开首屏 '+width+' · '+await evaluate(
      'JSON.stringify([".bar","#payment-request-summary","#payment-original .original-zoom-label","#payment-original .payment-original-frame","#payment-outcome .primary"].map(s=>{const r=document.querySelector(s).getBoundingClientRect();return [s,r.top,r.bottom]}))'));
    const clickable=await evaluate('["#payment-original .original-zoom-label","#payment-outcome .primary"].every(s=>{const b=document.querySelector(s),r=b.getBoundingClientRect();return document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)?.closest("button")===b})');
    assert.ok(clickable,'reviewer can read and sign without overlays covering the controls at '+width);
    assert.ok(await evaluate('document.querySelector("#payment-original-page").tagName==="OUTPUT" && document.querySelector("#payment-original .original-zoom-label").getBoundingClientRect().height>=44'),'page counter and enlarge control at '+width);
    if ([390,1440].includes(width)) await inspect(ctx,width,'#case-actions','payment-inspection-desk','start');
  }
  const picker=q('#payment-original-page');
  const lastFile=q('.payment-file-list button:enabled:last-of-type');
  await input.click(lastFile);
  const selectedDoc=await evaluate(lastFile+'.dataset.paymentFile');
  assert.equal(await evaluate(lastFile+'.ariaPressed'),'true');
  const pages=await evaluate('[...document.querySelectorAll("#payment-original [data-native-page]")].map(p=>p.dataset.nativePage)');
  assert.ok(pages.length && pages.every(ref=>ref.split('/')[0]===selectedDoc));
  const ref=pages.at(-1);
  await evaluate('document.querySelector(".payment-original-scroll").scrollTop=document.querySelector(".payment-original-scroll").scrollHeight');
  await wait(picker+'?.dataset.page==='+JSON.stringify(ref),'continuous scroll selects the last physical page');
  await call('Page.reload',{ignoreCache:true});
  await wait(picker+'?.dataset.page==='+JSON.stringify(ref)+' && '+q('[data-native-page="'+ref+'"] img')+'?.naturalWidth>0 && state.tab==="report"','same original page and report after refresh');
  if (disposable) {
    assert.ok(!['8000','8010'].includes(new URL(root).port),'save feedback only in isolated workspaces');
    await openFeedback(ctx);
    await wait(q('#walk-dialog')+'.open && !'+q('#walk-save')+'.disabled','record the page on the workpaper');
    await evaluate(q('#walk-text')+'.value="演练走查 · 同屏原页";'+q('#walk-text')+'.dispatchEvent(new Event("input"))');
    await input.click(q('#walk-save'));await wait('!'+q('#walk-dialog')+'.open','save a workpaper original');
    await selectPaperView(ctx,'report');await openFeedback(ctx);
    await wait(q('#walk-dialog')+'.open && !'+q('#walk-saved')+'.disabled','open saved notes');await input.click(q('#walk-saved'));
    const link=q('#walk-history a[href*="walkat=payment-original"]');
    await wait(link+'?.getClientRects().length','workpaper note in history');await input.click(link);
    await wait(q('#payment-original')+'?.matches(".walk-mark") && '+picker+'?.dataset.page==='+JSON.stringify(ref)+' && state.tab==="report"','return to the same original in the workpaper');
  }
  await input.click(q('#payment-original .original-zoom-label'));
  const [doc,page]=ref.split('/p');
  await wait(q('#page-dialog')+'.open && '+q('.page-view')+'?.dataset.doc==='+JSON.stringify(doc)+' && '+q('.page-view')+'.dataset.page==='+JSON.stringify(page),'enlarge the selected original');
  await input.key('Escape');
  await input.click(q('#payment-outcome .payment-return'));
  await wait(q('#review-decision input[value=return]')+'.checked','returning the whole payment requires a reason');
  await input.key('Escape');
  await input.click(q('#payment-outcome .primary'));
  await wait(q('#review-dialog')+'.open','human review opens directly on the workpaper');
  assert.equal(await evaluate('document.querySelectorAll("#review-context .review-payees tbody tr").length'),recipients);
  if (!disposable) {
    await input.key('Escape');console.log('PASS · 九种视口三栏核对、连续滚页、刷新、放大原件并审核整笔付款');return;
  }
  assert.ok(!['8000','8010'].includes(new URL(root).port),'sign only an isolated test payment');
  assert.ok(await evaluate(q('#review-context .application-facts')+'?.textContent.includes("演练设备尾款")'));
  await checkFindingReview(ctx,wid);
  if (!wid) await evaluate(q('#reviewer')+'.value="演练初核员"');
  const decision=wid?'return':'escalate';
  await evaluate(q('#review-decision input[value='+decision+']')+'.click();'+q('#review-note')+'.value="演练：请复核收款行的账号依据。";'+q('#review-form')+'.requestSubmit()');
  await wait(q('.payment-final-status')+'?.dataset.decision==='+JSON.stringify(decision),'signed decision on the overview');
  if (!wid) {
    await input.click(q('#payment-outcome .primary'));
    await wait(q('#peer-dialog')+'.open','independent local peer decision');
    await evaluate(q('#peer-reviewer')+'.value="演练复核员";'+q('#peer-findings input')+'.click();'+q('#peer-decision')+'.value="return";'+q('#peer-decision')+'.dispatchEvent(new Event("change"));'+q('#peer-note')+'.value="演练复核：补充不同收款人使用该账号的依据。"');
    await wait('!'+q('#peer-return-items')+'.hidden && !'+q('#peer-return-items')+'.textContent.includes("正在核对")','evidence to return with the peer decision');
    await evaluate(q('#peer-form')+'.requestSubmit()');
    await wait(q('.payment-final-status')+'?.dataset.decision==="return"','final peer decision');
    assert.equal(await evaluate('state.bundle.rev'),rev+1);
  }
  await call('Page.reload',{ignoreCache:true});
  await wait(q('.payment-final-status')+'?.textContent==="已驳回" && '+q('.payment-signature')+'?.textContent.includes("依据")','posted result and reason survive reload');
  assert.equal(await evaluate('!!document.querySelector("#payment-outcome > .primary")'),false);
  assert.ok(!await evaluate(q('#chat-result')));
  console.log('PASS · '+(wid?'企业人工退回':'本机两人复核')+'从同屏审核提交后显示签收人、意见和版次');
}

async function checkFindingReview(ctx,wid) {
  const {call,evaluate,wait}=ctx,input=browserInput(ctx);
  assert.ok(await evaluate(q('#review-decision input[value=approve]')+'.disabled'));
  await input.click(q('#review-context .review-gate button'));
  const target=q('#chat-inspection .chat-disclosure[open] [data-review-finding]');
  await wait(target+'?.getClientRects().length','signoff opens the outstanding check in AI inspection');
  const id=await evaluate(target+'.dataset.reviewFinding');
  const reviewed='state.bundle.review_log.states['+JSON.stringify(id)+']?.action==="review"';
  await openFeedback(ctx);
  await wait(q('#walk-dialog')+'.open && !'+q('#walk-pick')+'.disabled','record feedback about a quality check');
  await input.click(q('#walk-pick'));await input.click(q('#qc-'+id));
  await wait(q('#walk-dialog')+'.open && !'+q('#walk-save')+'.disabled','quality item selected');
  await evaluate(q('#walk-text')+'.value="演练走查 · 这项质检的依据";'+q('#walk-text')+'.dispatchEvent(new Event("input"))');
  await input.click(q('#walk-save'));await wait('!'+q('#walk-dialog')+'.open','quality feedback saved');
  const saved=await evaluate('fetch(Team.cases().replace(/cases$/,"walkthrough")).then(r=>r.json()).then(r=>r.notes.find(n=>n.text==="演练走查 · 这项质检的依据")?.context)');
  assert.equal(saved?.anchor,'qc-'+id,JSON.stringify(saved));
  await openFeedback(ctx);await wait(q('#walk-dialog')+'.open && !'+q('#walk-saved')+'.disabled','quality feedback history ready');await input.click(q('#walk-saved'));
  const located=q('#walk-history a[href*="walkat=qc-'+id+'"]');
  await wait(located+'?.getClientRects().length','return link to this issued quality check');
  await input.click(located);
  await wait(q('#payment-chat-drawer')+'.open && '+q('#qc-'+id)+'?.matches(".walk-mark") && '+target+'?.isConnected','return to the exact expanded quality card');
  async function record(note) {
    await wait(q('#finding-review-dialog')+'.open','human disposition dialog');
    await wait('["#walk-launch","#page-tools-toggle"].every(s=>document.querySelector("#finding-review-dialog "+s)?.getClientRects().length)','feedback and Debug remain accessible inside finding review');
    if (!wid) await evaluate(q('#finding-reviewer')+'.value="演练审计员"');
    await evaluate(q('#finding-note')+'.value='+JSON.stringify(note));
    await input.click(q('#finding-review-save'));
    await wait('!'+q('#finding-review-dialog')+'.open','human disposition saved');
  }
  const item='#chat-inspection [data-chat-finding="'+id+'"]';
  const pendingBefore=await evaluate('Number('+q('#chat-inspection [data-queue=pending] strong')+'.textContent)');
  await evaluate(`(() => {
    const original=window.fetch;
    let resolve;
    const held=new Promise(done=>{resolve=done;});
    window.resumeReviewChoices=()=>{window.fetch=original;resolve();};
    window.fetch=(url,options)=>{
      const response=original(url,options),path=String(url);
      return path.endsWith('/rules') || path.includes('/review-sources?')?response.then(async r=>{await held;return r;}):response;
    };
  })()`);
  await input.click(target);
  await wait(q('#finding-review-dialog')+'.open && '+q('#finding-review-dialog #page-tools-toggle')+'?.getClientRects().length','review dialog controls before the optional sources finish');
  const savePosition=()=>evaluate(q('#finding-review-save')+'.getBoundingClientRect().toJSON()');
  const before=await savePosition();
  await evaluate('resumeReviewChoices();delete window.resumeReviewChoices');
  await wait(q('#finding-review-rule select')+' && !'+q('#finding-review-sources')+'.textContent.includes("正在读取")','actual rules and source choices finished loading');
  const after=await savePosition();
  assert.ok(Math.abs(after.y-before.y)<1 && Math.abs(after.x-before.x)<1,'save stays under the pointer while choices arrive: '+JSON.stringify([before,after]));
  const width=await evaluate('innerWidth');
  await openPageTools(ctx);
  assert.ok(await evaluate(`(() => {
    const tools=document.querySelector('#finding-review-dialog .page-tools-list').getBoundingClientRect();
    const dialog=document.querySelector('#finding-review-dialog').getBoundingClientRect();
    return tools.width>0 && tools.left>=dialog.left && tools.right<=dialog.right && tools.top>=dialog.top;
  })()`),'the Debug menu fits in the review dialog');
  await input.click(q('#page-tools-toggle'));
  if(width<600) {
    await size(ctx,390);await inspect(ctx,390,'#finding-review-dialog','payment-review-stable-actions');await size(ctx,width);
  }
  await record('查阅原页后完成此项复核。');
  assert.equal(await evaluate(reviewed),true);
  assert.equal(await evaluate('Number('+q('#chat-inspection [data-queue=pending] strong')+'.textContent)'),pendingBefore-1);
  assert.equal(await evaluate('!!'+q(item)),false);
  await input.click(q('#chat-inspection [data-queue=reviewed]'));
  assert.equal(await evaluate(q(item+' .inspection-reviewed')+'.textContent'),'已复核');
  await size(ctx,1440);
  await selectPaperView(ctx,'reviewlog');
  await wait(q('.review-entries')+'?.textContent.includes("查阅原页后完成此项复核。")','finding note and author');
  await input.click(q('.history-tools .outline'));await record('整笔付款需要核对补件。');
  await call('Page.reload',{ignoreCache:true});
  await wait(q('.review-entries')+'?.textContent.includes("整笔付款需要核对补件。")','case note after reload');
  await selectPaperView(ctx,'report');
  await input.click(q('#chat-inspect-view'));await input.click(q('#chat-inspection [data-queue=reviewed]'));
  if (!await evaluate(q(item)+'.open')) await input.click(q(item+' > summary'));
  await wait(q(item+' [data-review-finding]')+'?.getClientRects().length','reopen action in the reviewed check');
  await input.click(q(item+' [data-review-finding]'));await record('新资料待核，重新打开。');
  assert.equal(await evaluate(reviewed),false);
  const period=await evaluate('state.bundle.report.findings.find(f=>f.rule==="F06").id');
  await input.click(q('#chat-inspection [data-queue=pending]'));
  const periodHead=q('#chat-inspection [data-chat-finding="'+period+'"] > summary');
  await input.click(periodHead);
  const source=q('#chat-inspection [data-chat-finding="'+period+'"] .period-source');
  await wait(source+'?.getClientRects().length','expense period in the issued payment check');
  await input.click(source);
  await wait('document.activeElement?.dataset.applicationPeriod==="period_start" && document.activeElement.textContent==="2026-11-01"','expense period anchored in the submitted application');
  await input.click(q('#payment-outcome .primary'));
  await wait(q('#review-dialog')+'.open && '+q('#review-decision input[value=approve]')+'.disabled','whole-payment approval still gated');
}
