import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {mkdtemp,readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {promisify} from 'node:util';
import {browserInput,inspect,openDeskTool,openFeedback,openPageTools,size} from './review-screen.mjs';

export async function checkWalkthrough(ctx,caseId,scratch) {
  const {root,call,evaluate,wait}=ctx;
  const q=s=>'document.querySelector('+JSON.stringify(s)+')';
  const press=s=>evaluate(q(s)+'.click()');
  const navigate=url=>call('Page.navigate',{url:root+url});
  const type=msg=>evaluate(q('#walk-text')+'.value='+JSON.stringify(msg)+';'+q('#walk-text')+'.dispatchEvent(new Event("input"))');
  async function open() {
    await openFeedback(ctx);
    await wait(q('#walk-dialog')+'?.open && !'+q('#walk-save')+'.disabled','ready to write');
  }
  async function history(count) {
    await press('#walk-saved');
    await wait(q('#walk-saved span')+'.textContent==='+JSON.stringify(String(count)),'saved note count');
  }
  async function save() {await press('#walk-save');await wait('!'+q('#walk-dialog')+'.open','saved and returned to the site');}
  const mouse=selector=>browserInput(ctx).click(q(selector));
  async function checkGlobalTools(surface) {
    const view=await evaluate(`['#walk-launch','#page-tools-toggle'].map(id=>{
      const control=${q(surface)}.querySelector(id), r=control.getBoundingClientRect();
      return r.height>=44 && r.top>=0 && r.bottom<=innerHeight && control.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
    })`);
    assert.deepEqual(view,[true,true],surface+' keeps both buttons in view and clickable');
  }
  async function dock() {
    await mouse('#walk-dock');
    await wait(q('#walk-rail')+'?.matches(":popover-open") && !'+q('#walk-dialog')+'.open','non-modal recorder');
  }
  const url='/?scene=payment-release&slip=late&token=discard-this-token#workflow';
  await navigate(url); await wait(q('#payment-release .release-pane')+'?.dataset.releaseView==="dates"','public example');
  const width=caseId?390:1440;
  if (caseId) {
    await size(ctx,320);
    await evaluate(`{
      const request=window.fetch.bind(window);
      window.fetch=(...args)=>{
        if (new URL(args[0],location.href).pathname!=='/api/session') return request(...args);
        window.fetch=request;
        return new Promise(resolve=>{window.releaseMenuSession=()=>resolve(request(...args));});
      };
    }`);
    await openPageTools(ctx);await wait('typeof window.releaseMenuSession==="function"','local debug is loading');
    const feedbackPoint=await browserInput(ctx).pointAt(q('#walk-launch'));
    await evaluate('window.releaseMenuSession();true');
    await wait(q('#new-case')+'.getClientRects().length','local debug is visible on the homepage');
    assert.ok(await evaluate(q('#walk-launch')+'.contains(document.elementFromPoint('+feedbackPoint.x+','+feedbackPoint.y+'))'),'loading debug leaves the feedback action under the pointer');
    await browserInput(ctx).key('Escape');
    await call('Network.enable');await call('Network.setBlockedURLs',{urls:['*/api/session']});
    await openFeedback(ctx);
    await wait(q('#walk-retry')+'?.getClientRects().length','initial connection can be retried in place');
    await type('重试前的草稿');
    assert.ok(await evaluate(q('#walk-dialog')+'.getBoundingClientRect().right<=innerWidth'));
    await call('Network.setBlockedURLs',{urls:[]});await press('#walk-retry');
    await wait('!'+q('#walk-save')+'.disabled','retry reconnects');
    assert.equal(await evaluate(q('#walk-text')+'.value'),'重试前的草稿');
    await type('');await press('#walk-close');
    // Hold the previous history request while the auditor closes and reopens the recorder.
    await evaluate(`{
      const request=window.fetch.bind(window);
      window.fetch=async (...args)=>{
        if (new URL(args[0],location.href).pathname==='/api/walkthrough') {
          window.fetch=request;
          await new Promise(resolve=>{window.resumeWalkHistory=resolve;});
        }
        return request(...args);
      };
    }`);
    await open();await wait('typeof window.resumeWalkHistory==="function"','first history is still loading');
    await type('核对原件位置');await press('#walk-close');
    await open();
    assert.equal(await evaluate(q('#walk-text')+'.value'),'核对原件位置');
    await type('现在核对第二个字段');await evaluate('window.resumeWalkHistory()');
    await history(0);await press('#walk-compose');
    assert.equal(await evaluate(q('#walk-text')+'.value'),'现在核对第二个字段');
    await type('');await press('#walk-close');
  }
  await size(ctx,width);
  await evaluate(q('#payment-release')+'.scrollIntoView({block:"center"})');
  await open();
  const opinion='希望在放行权限旁显示合同条款入口。';
  await type(opinion);await press('#walk-pick');
  const target='#payment-release .release-tab[data-view=authority]';
  if (width===390) {
    await call('Emulation.setTouchEmulationEnabled',{enabled:true});
    await browserInput(ctx).tap(q(target));
  } else await press(target);
  await wait(q('#walk-dialog')+'.open && '+q('#walk-location')+'.textContent.includes("放行权限")','point without activating the selected control');
  assert.equal(await evaluate(q('#payment-release .release-pane')+'.dataset.releaseView'),'dates');
  assert.equal(await evaluate(q('#walk-text')+'.value'),opinion);
  await inspect(ctx,width,'#walk-dialog','walkthrough-compose');
  if (caseId) {
    await call('Network.enable'); await call('Network.setBlockedURLs',{urls:['*/api/walkthrough']});
    await press('#walk-save');await wait(q('#walk-status')+'.textContent.includes("保存失败")','failed write stays editable');
    assert.equal(await evaluate(q('#walk-text')+'.value'),opinion);
    await call('Network.setBlockedURLs',{urls:[]});
  }
  await evaluate(q('#walk-text')+'.focus();'+q('#walk-text')+'.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",ctrlKey:true,isComposing:true,bubbles:true,cancelable:true}));true');
  assert.ok(await evaluate(q('#walk-dialog')+'.open && !'+q('#walk-save')+'.disabled'),'selecting a Chinese input candidate preserves the draft');
  for (const type of ['keyDown','keyUp']) await call('Input.dispatchKeyEvent',{type,key:'Enter',code:'Enter',windowsVirtualKeyCode:13,modifiers:caseId?4:2});
  await wait('!'+q('#walk-dialog')+'.open','keyboard shortcut saves the opinion and returns to the website');
  await call('Page.reload',{ignoreCache:true});await wait(q('#release-example')+'?.value==="late"','reload the selected example');
  await open();await history(1);
  const historyLink='#walk-history li a';
  const dest=new URL(await evaluate(q(historyLink)+'.href'));
  assert.equal(dest.searchParams.get('slip'),'late');assert.equal(dest.searchParams.get('token'),null);
  assert.equal(dest.searchParams.get('walkat'),await evaluate(q(target)+'.id'));
  // Capture the browser call without reading or replacing the operator's clipboard.
  await evaluate('Object.defineProperty(navigator.clipboard,"writeText",{configurable:true,value:async text=>{window.walkTestCopy=text}});true');
  await call('Page.bringToFront');
  const point=await browserInput(ctx).pointAt(q('#walk-copy'));
  for (const type of ['mousePressed','mouseReleased']) await call('Input.dispatchMouseEvent',{type,button:'left',clickCount:1,...point});
  await wait(q('#walk-status')+'.textContent.includes("已复制")','Codex clipboard handoff');
  const copied=await evaluate('window.walkTestCopy');
  assert.ok(copied.includes(opinion) && copied.includes(dest.href) && !copied.includes('discard-this-token'));
  await call('Browser.setDownloadBehavior',{behavior:'allow',downloadPath:scratch});
  await press('#walk-download');
  let exported;
  for (let i=0;i<60 && !exported;i++) {
    try {exported=await readFile(join(scratch,'Fish-Audit-走查意见.md'),'utf8');} catch {await new Promise(r=>setTimeout(r,60));}
  }
  assert.equal(exported,copied);
  await inspect(ctx,width,'#walk-dialog','walkthrough-list');
  await press(historyLink);
  await wait('location.search.indexOf("token")<0 && '+q(target)+'?.classList.contains("walk-mark")','return to highlighted original control');
  if (caseId) {
    await navigate('/app#case/'+caseId+'?rev=1&walktab=evidence&walkdoc=d01&walkpage=1');
    await wait(q('#page-dialog')+'?.open && '+q('#page-dialog #walk-launch')+' && '+q('#page-dialog .page-image')+'?.naturalWidth','private original-page launcher');
    await open();
    assert.match(await evaluate(q('#walk-location')+'.textContent'),/R1.*d01.*第 1 页.*合成页\.jpg/);
    await type('希望这里保留原页页码。');await press('#walk-close');
    await wait('!'+q('#walk-dialog')+'.open && '+q('#page-dialog')+'.open','underlying original stays open');
    await call('Page.reload',{ignoreCache:true});await wait(q('#page-dialog')+'?.open && '+q('#page-dialog .page-image')+'?.naturalWidth','original page and its draft after reload');
    await open();assert.match(await evaluate(q('#walk-text')+'.value'),/原页页码/);await save();
    await navigate('/app#desk');await wait(q('#case-list'),'desk');await open();await history(2);
    await press(historyLink);
    await wait(q('#page-dialog')+'?.open && '+q('#page-dialog .page-view')+'?.dataset.doc==="d01" && '+q('#reader-revision')+'.textContent==="R1"','saved route reopens the exact issued original');
    const notes=(await (await fetch(root+'/api/walkthrough')).json()).notes;
    assert.equal(notes.length,2);assert.equal(notes[0].context.case_id,caseId);
    assert.equal(notes[0].context.rev,1);assert.equal(notes[0].context.page,1);
    await navigate('/app?new=payment#desk');await wait(q('#upload-dialog')+'?.open && '+q('#upload-dialog #walk-launch'),'intake has a feedback action');
    await open();await type('付款回单的上传入口');await save();
    await navigate('/app#desk');await open();await history(3);
    assert.equal(new URL(await evaluate(q(historyLink)+'.href')).searchParams.get('new'),'payment');
    const entries=await evaluate('[...document.querySelectorAll("#walk-history li")].map(li=>({text:li.querySelector("p").textContent,link:li.querySelector("a").href}))');
    await mouse('#walk-select');
    assert.ok(await evaluate(q('#walk-copy')+'.disabled && '+q('#walk-download')+'.disabled'),'empty selection cannot be exported');
    await evaluate(q('#walk-history li input')+'.focus()');await browserInput(ctx).key('Space');
    await mouse('#walk-history li:nth-child(3) .walk-select-note');
    assert.equal(await evaluate(q('#walk-selected-count')+'.textContent'),'已选 2 / 3');
    await evaluate('Object.defineProperty(navigator.clipboard,"writeText",{configurable:true,value:async text=>{window.walkTestCopy=text}});true');
    await mouse('#walk-copy');await wait('window.walkTestCopy?.includes('+JSON.stringify(entries[2].text)+')','copy selected feedback');
    const selection=await evaluate('window.walkTestCopy');
    for (const [index,entry] of entries.entries()) {
      assert.equal(selection.includes(entry.text),index!==1);assert.equal(selection.includes(entry.link),index!==1);
    }
    assert.ok(selection.indexOf(entries[0].text)<selection.indexOf(entries[2].text));
    const selectedDir=await mkdtemp(join(scratch,'selection-'));
    await call('Browser.setDownloadBehavior',{behavior:'allow',downloadPath:selectedDir});
    await mouse('#walk-download');
    let selectedFile;
    for (let i=0;i<60 && !selectedFile;i++) {
      try {selectedFile=await readFile(join(selectedDir,'Fish-Audit-走查意见.md'),'utf8');} catch {await new Promise(r=>setTimeout(r,60));}
    }
    assert.equal(selectedFile,selection,'selected download and clipboard contain the same notes');
    await inspect(ctx,width,'#walk-dialog','walkthrough-selection');
    await evaluate('Object.defineProperty(navigator.clipboard,"writeText",{configurable:true,value:()=>new Promise((_,reject)=>{window.rejectCopy=reject})});true');
    await mouse('#walk-copy');await wait('typeof window.rejectCopy==="function"','pending clipboard permission');
    await mouse('#walk-history li:nth-child(3) .walk-select-note');
    await evaluate('window.rejectCopy(Error("clipboard unavailable"));true');
    assert.equal(await evaluate(q('#walk-copy-text')),null);
    assert.equal(await evaluate(q('#walk-status')+'.textContent'),'','old selection is not offered after clipboard failure');
    await evaluate('Object.defineProperty(navigator.clipboard,"writeText",{configurable:true,value:async text=>{window.walkTestCopy=text}});true');
    await mouse('#walk-select');await mouse('#walk-copy');
    assert.ok((await evaluate('window.walkTestCopy')).includes(entries[1].text),'leave selection to export the complete list');
    await press(historyLink);await wait(q('#upload-dialog')+'?.open && '+q('#upload-profile')+'.value==="cn-bank-contract-payment/v1"','return to the chosen intake');
    await mouse('#upload-dialog [data-close]');await wait('!'+q('#upload-dialog')+'.open && '+q('#page-tools-feedback > #walk-launch'),'back at the workbench');
    await size(ctx,1440);await open();await dock();
    await mouse('#walk-pick');
    await wait(q('.modal-page-tools #walk-launch')+'?.dataset.picking==="true" && '+q('#page-tools-toggle')+'.textContent==="Debug"','both actions remain available while pointing from the side panel');
    await openPageTools(ctx);await wait(q('.page-diagnostics dd')+'.textContent==="walk-rail"','diagnostics identify the open side panel');
    await browserInput(ctx).key('Escape');await mouse('#walk-launch');
    await wait(q('#walk-rail')+'?.matches(":popover-open") && !'+q('#walk-launch')+'.dataset.picking','cancelling returns to the same recorder');
    await type('请在台账里显示原件数量。');
    await evaluate(q('#walk-text')+'.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",isComposing:true,bubbles:true,cancelable:true}));true');
    assert.ok(await evaluate(q('#walk-rail')+'.matches(":popover-open")'),'dismissing a Chinese input candidate leaves the side panel open');
    const position=await evaluate(q('#walk-location')+'.textContent');
    await openDeskTool(ctx,'规则');await wait('!'+q('#rules')+'.hidden','navigate the site beside the recorder');
    assert.equal(await evaluate(q('#walk-text')+'.value'),'请在台账里显示原件数量。');
    assert.equal(await evaluate(q('#walk-location')+'.textContent'),position);
    await mouse('#walk-save');await wait(q('#walk-status')+'.textContent.includes("已保存")','stay open after saving');
    assert.match(await evaluate(q('#walk-location')+'.textContent'),/规则依据/);
    const filed=(await (await fetch(root+'/api/walkthrough')).json()).notes;
    assert.equal(filed.length,4);assert.equal(filed[0].context.screen,'desk');
    await type('规则目录草稿');await size(ctx,1024);
    await wait(q('#walk-dialog')+'.matches(":modal") && !'+q('#walk-rail'),'narrow view keeps the editor');
    for (const w of [1024,820,768,390,320,1280]) {
      await size(ctx,w);
      await wait(q('#walk-dock')+'.hidden==='+String(w<1280),'recorder mode at '+w);
      assert.equal(await evaluate(q('#walk-text')+'.value'),'规则目录草稿');
    }
    await dock();await browserInput(ctx).key('Escape');
    await wait('!document.body.classList.contains("walk-docked")','Escape closes the focused recorder');
    await open();assert.equal(await evaluate(q('#walk-text')+'.value'),'规则目录草稿');
    await dock();await mouse('#payment-ledger-link');await wait('!'+q('#desk')+'.hidden','change the intended location');
    await mouse('#walk-pick');await mouse('#queue-all');
    assert.ok(await evaluate(q('#walk-text')+'.value==="规则目录草稿"'),'picking a queue keeps the draft');
    await mouse('#walk-close');await open();
    assert.equal(await evaluate(q('#walk-text')+'.value'),'规则目录草稿');
    assert.match(await evaluate(q('#walk-location')+'.textContent'),/审核工作台.*全部审核任务/);
    await press('#walk-close');await openDeskTool(ctx,'规则');await wait('!'+q('#rules')+'.hidden','return to rules');await open();
    assert.equal(await evaluate(q('#walk-text')+'.value'),'','repinned draft follows the intended desk control');
    await type('规则依据还有一条意见');await dock();await mouse('#payment-ledger-link');
    await wait('!'+q('#desk')+'.hidden','desk has its own unsaved draft');await mouse('#walk-pick');await mouse('#queue-all');
    await mouse('#walk-save');await wait(q('#walk-status')+'.textContent.includes("已保存")','save the repinned note');
    assert.equal(await evaluate(q('#walk-text')+'.value'),'规则目录草稿','destination draft survives the other note');
    await press('#walk-close');
    await evaluate(q('#desk-sort')+'.value="created";'+q('#desk-sort')+'.dispatchEvent(new Event("change"))');
    await mouse('#queue-returned');await wait(q('#queue-title')+'.textContent==="已驳回"','human return queue');
    await open();await press('#walk-pick');await mouse('#queue-returned');
    await type('演练 · 核对已驳回队列');await save();
    await mouse('#queue-all');await open();await press('#walk-saved');
    await wait(q('#walk-history li a')+'?.href.includes("queue=returned") && '+q('#walk-history li a')+'.href.includes("sort=created")','saved queue and sort');
    await mouse('#walk-history li a');
    await wait(q('#queue-returned')+'?.matches(".walk-mark[aria-pressed=true]") && '+q('#queue-title')+'.textContent==="已驳回"','reopen the same workflow queue');
    await navigate('/workpaper/'+caseId+'?rev=1');await size(ctx,390);
    await wait(q('#file-progress')+'?.getClientRects().length && '+q('#file-progress strong')+'.textContent==="资料处理记录"','completed paper');
    const reportTop=await evaluate(q('#report-tools')+'.offsetTop');
    await mouse('#file-progress');
    const source='#checkpoint-source-d01-p1';
    await wait(q('#checkpoint-dialog[open] #walk-launch')+' && '+q(source)+'.getClientRects().length','single-page processing record');
    assert.equal(await evaluate(q('#report-tools')+'.offsetTop'),reportTop);
    assert.equal(await evaluate(q('#checkpoint-files details')),null);
    await open();await press('#walk-pick');await mouse(source);
    await type('演练 · 从资料处理记录核对第一页');await save();
    await navigate('/app#desk');await open();await press('#walk-saved');
    await wait(q('#walk-history li a')+'?.href.includes("checkpoint-source-d01-p1")','recorded page control');
    await mouse('#walk-history li a');
    await wait(q('#checkpoint-dialog')+'?.open && '+q(source)+'?.matches(".walk-mark:focus") && '+q('#version')+'.value==="1"','reopen exact document in processing drawer');
    await browserInput(ctx).key('Escape');
    await wait('!'+q('#checkpoint-dialog')+'.open','dismiss record and keep the report');
    const ledger='/app#desk?title=走查&queue=pending_review&sort=title&dir=desc&time=created&from=2000-01-01&to=2099-12-31';
    const globalFeedback='.modal-page-tools #walk-launch';
    await navigate(ledger);
    await wait(q('[data-preview-case="'+caseId+'"]')+'?.isConnected','filtered desk contains the saved fixture');
    await mouse('#desk-time-head');
    await wait(q('.ledger-column[data-column=time]')+'.open && '+q(globalFeedback)+'?.getClientRects().length','feedback sits alongside the open column menu');
    await browserInput(ctx).tap(q(globalFeedback));await wait(q('#walk-dialog')+'?.open','tap to record over the filter');
    await mouse('#walk-close');
    assert.ok(await evaluate(q('.ledger-column[data-column=time]')+'.open'),'opening and closing the recorder preserves the open filter');
    await mouse('#desk-time-head');
    await mouse('[data-preview-case="'+caseId+'"]');
    await wait(q('#case-preview .preview-open')+'?.isConnected','task preview has loaded');
    await evaluate(q('#preview-body')+'.scrollTop='+q('#preview-body')+'.scrollHeight');
    await checkGlobalTools('#case-preview');
    assert.ok(await evaluate(q('#case-preview #page-tools-toggle')+'.textContent==="Debug" && !'+q('#page-tools')+'.open'),'Debug is named before opening the menu');
    await openPageTools(ctx);
    await wait(q('#case-preview #new-case')+'?.getClientRects().length','preview exposes local debug');
    await browserInput(ctx).key('Escape');
    assert.ok(await evaluate(q('#case-preview')+'.open && !'+q('#page-tools')+'.open'),'Escape closes only Debug');
    await mouse(globalFeedback);
    await wait(q('#walk-dialog')+'?.open && !'+q('#walk-save')+'.disabled','global feedback opens over the preview');
    await checkGlobalTools('#walk-dialog');
    assert.ok(await evaluate(q('#walk-save')+'.getBoundingClientRect().bottom<='+q('#walk-dialog .modal-page-tools')+'.getBoundingClientRect().top'),'global tools leave the whole save button clickable');
    await mouse('#walk-pick');await wait(q('#case-preview #walk-launch')+'?.dataset.picking==="true"','pick a control in the preview');
    await openPageTools(ctx);await browserInput(ctx).key('Escape');
    assert.ok(await evaluate(q('#case-preview #walk-launch')+'.dataset.picking==="true" && !'+q('#page-tools')+'.open'),'dismissing Debug preserves the control selection');
    await mouse(globalFeedback);await wait(q('#walk-dialog')+'.open','return to writing');
    await type('演练 · 从当前任务速览记录');
    await openPageTools(ctx);
    await wait(q('#walk-dialog #new-case')+'?.getClientRects().length','tools follow the topmost modal');
    await mouse(globalFeedback);
    assert.equal(await evaluate(q('#walk-text')+'.value'),'演练 · 从当前任务速览记录');
    await save();
    await wait(q('#case-preview')+'.open && '+q('#case-preview #walk-launch')+'?.matches(":focus")','saving returns to the same preview and launcher');
    const saved=(await (await fetch(root+'/api/walkthrough')).json()).notes[0].context;
    assert.equal(saved.case_id,caseId);assert.equal(saved.dialog,'case-preview');assert.equal(saved.screen,'desk');
    for (const [key,value] of new URLSearchParams(ledger.split('?')[1])) assert.equal(saved[key],value);
    await mouse('#case-preview [data-close]');
    await open();await press('#walk-saved');
    const savedPreview='#walk-history li a[href*="peek='+caseId+'"]';
    await wait(q(savedPreview)+'?.getClientRects().length','saved note has loaded its task preview');
    await mouse(savedPreview);
    await wait(q('#case-preview')+'?.open && '+q('#case-preview')+'.dataset.caseId==='+JSON.stringify(caseId)+' && '+q('#preview-title')+'.textContent.includes("走查")','saved note reopens its task and filters');
    assert.equal(await evaluate(q('#desk-from')+'.value'),'2000-01-01');
    await size(ctx,1440);
    await open();await dock();await openPageTools(ctx);
    assert.ok(await evaluate(q('#page-tools-toggle')+'.getBoundingClientRect().right<='+q('#walk-rail')+'.getBoundingClientRect().left && '+
      q('#case-preview')+'.getBoundingClientRect().right<='+q('#walk-rail')+'.getBoundingClientRect().left'),'review rail leaves the preview and its global menu reachable');
    await mouse('#new-case');
    await wait('!'+q('#apply')+'.hidden && !'+q('#case-preview')+'.open','debug entry works from the preview');
    const second=(await (await fetch(root+'/api/inbox?object=payment')).json()).cases.find(task=>task.id!==caseId);
    await navigate('/app#desk?peek='+caseId);
    await wait(q('#case-preview')+'?.open && '+q('#case-preview')+'.dataset.caseId==='+JSON.stringify(caseId),'first task pinned');
    await navigate('/app#desk?peek='+second.id);
    await wait(q('#case-preview')+'?.open && '+q('#preview-title')+'.textContent==='+JSON.stringify(second.title),'another pinned task replaces the open preview');
    await browserInput(ctx).key('Escape');
    await wait('!'+q('#case-preview')+'.open && !location.hash.includes("peek=")','Escape dismisses the bookmarked preview');
    const savedNote=(await (await fetch(root+'/api/walkthrough')).json()).notes.find(n=>n.text==='演练 · 从当前任务速览记录');
    const row='#walk-history li[data-note="'+savedNote.id+'"]';
    const respond=(state,reply,seen)=>promisify(execFile)(process.env.AUDIT_PYTHON || 'server/.venv/bin/python',
      ['server/reply_walkthrough.py',savedNote.id,state,reply,'--seen',String(seen)],{env:{...process.env,AUDIT_DATA_DIR:join(scratch,'data')}});
    await size(ctx,390);await open();await press('#walk-saved');
    await wait(q(row)+'?.dataset.status==="open"','old note starts pending');
    await respond('done','速览底部已显示提意见和 Debug。',0);await press('#walk-saved');
    await wait(q(row+' .walk-note-mark')+'?.textContent==="✓" && '+q(row+' .walk-note-stamp')+'.textContent.includes("已完成") && '+q(row+' .walk-thread-excerpt')+'.textContent.includes("Debug")','already-open list refreshes the completed note');
    await inspect(ctx,390,row,'completed-walkthrough');
    await mouse(row+' summary');
    const supplement='合成补充 · 还需核对手机原件。';
    await wait(q(row+' textarea')+'?.isConnected','reply field');
    await evaluate(q(row+' textarea')+'.value='+JSON.stringify(supplement)+';'+q(row+' textarea')+'.dispatchEvent(new Event("input"))');
    await call('Page.reload',{ignoreCache:true});await open();await press('#walk-saved');await wait(q(row)+'?.isConnected','reload the same note');
    await mouse(row+' summary');await wait(q(row+' textarea')+'?.value==='+JSON.stringify(supplement),'supplement draft after refresh');
    await mouse(row+' .walk-reply-foot button');
    await wait(q(row)+'?.dataset.status==="open" && '+q(row+' .walk-thread-actor')+'.textContent==="我的补充"','supplement reopens the same note');
    await respond('needs_info','请补充原件所在页码。',2);await press('#walk-saved');
    await wait(q(row)+'?.dataset.status==="needs_info" && '+q(row+' details')+'.open && '+q(row+' .walk-thread-messages')+'.children.length===3','refresh keeps the conversation open');
    await inspect(ctx,390,row+' summary','walkthrough-followup');
    await evaluate('Object.defineProperty(navigator.clipboard,"writeText",{configurable:true,value:async value=>{window.threadExport=value}})');
    await mouse('#walk-copy');await wait('window.threadExport?.includes("请补充原件所在页码。") && window.threadExport?.includes('+JSON.stringify(supplement)+')','export includes the full exchange');
    await press('#walk-close');
  } else {
    await open();await dock();await size(ctx,1280);
    assert.ok(await evaluate(q('.site-header')+'.getBoundingClientRect().right<='+q('#walk-rail')+'.getBoundingClientRect().left'));
    await type('对照放行权限时保留这一条。');await mouse(target);
    await wait(q('#payment-release .release-pane')+'.dataset.releaseView==="authority"','public example still responds');
    assert.equal(await evaluate(q('#walk-text')+'.value'),'对照放行权限时保留这一条。');
    await size(ctx,1440);await inspect(ctx,1440,'#walk-rail','walkthrough-public-sidebar');
    await type('');await mouse('#walk-close');
    const wid=await evaluate(`fetch('/api/auth/register',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({login:'weekend-walker',name:'演练员',password:'synthetic-password-17',workspace:'演练企业'})}).then(r=>r.json()).then(r=>r.selected)`);
    assert.match(wid,/^[0-9a-f]{32}$/);await navigate('/app#w/'+wid+'/desk');await wait('typeof Team!=="undefined" && Team.current?.id==='+JSON.stringify(wid),'private workspace');
    await open();
    await checkGlobalTools('#walk-dialog');
    await openPageTools(ctx);
    await wait(q('.page-diagnostics dd')+'.textContent==="walk-dialog" && !'+q('#new-case')+'.getClientRects().length','enterprise diagnostics identify the current window while the local intake stays hidden');
    await browserInput(ctx).key('Escape');
    await wait(q('#walk-dialog')+'.open && !'+q('#page-tools')+'.open','return to the same enterprise recorder');
    await history(0);await press('#walk-compose');await type('这条意见属于企业走查。');await save();
    await open();await history(1);assert.equal(await evaluate(q('#walk-history li p')+'.textContent'),'这条意见属于企业走查。');
    await press('#walk-compose');await dock();await type('企业范围内的未提交意见');
    await evaluate('location.hash="account"');
    await wait('!document.body.classList.contains("walk-docked") && !'+q('#walk-text')+'.value','leaving the workspace clears the panel');
    await open();await history(0);
    assert.ok(!(await evaluate(q('#walk-history')+'.textContent')).includes('企业走查'));
    await press('#walk-close');await evaluate('location.hash='+JSON.stringify('w/'+wid+'/desk'));
    await wait('Team.current?.id==='+JSON.stringify(wid),'return to private workspace');
    await open();assert.equal(await evaluate(q('#walk-text')+'.value'),'企业范围内的未提交意见');
    await press('#walk-close');await evaluate('location.hash="account"');
    await wait(q('#account-panel .plain')+'?.textContent==="退出登录"','signed-in account page');
    await open();await dock();await type('账号页中的个人意见');
    await evaluate(q('#walk-compose')+'.addEventListener("click",()=>{window.walkPeer=window.open("/app#account","weekend-walkthrough-peer")},{once:true});true');
    await mouse('#walk-compose');
    await wait('window.walkPeer?.document.querySelector("#account-panel .plain")?.textContent==="退出登录"','second tab uses the same sign-in');
    await evaluate('walkPeer.document.querySelector("#page-tools-toggle").click();walkPeer.document.querySelector("#walk-launch").click()');
    await wait('walkPeer.document.querySelector("#walk-dialog")?.open && !walkPeer.document.querySelector("#walk-save").disabled','recorder in second tab');
    await mouse('#account-panel .plain');
    await wait('location.hash==="#account" && !document.body.classList.contains("walk-docked") && !'+q('#walk-text')+'.value','same-route logout clears the previous account');
    await wait('!walkPeer.document.querySelector("#walk-dialog").open','other tab clears the previous account');
    await evaluate('walkPeer.close()');await open();await history(1);
    assert.equal(await evaluate(q('#walk-history li p')+'.textContent'),opinion);
    await press('#walk-close');
    // Exercise a Beijing weekend that crosses the year while the browser runs in another time zone.
    const dated=[['2022-12-30T15:59:59.999Z','演练 · 周五草稿'],['2022-12-30T16:00:00.000Z','演练 · 周六开场'],
      ['2023-01-01T15:59:59.999Z','演练 · 周日收尾'],['2023-01-01T16:00:00.000Z','演练 · 周一复查'],
      ['2022-12-24T01:00:00.000Z','演练 · 较早周末']];
    await evaluate('for (const [created,text] of '+JSON.stringify(dated)+'){const id=crypto.randomUUID().replaceAll("-","");'+
      'localStorage.setItem("fish-walk-public:guest:"+id,JSON.stringify({created,text,id,context:{screen:"home"}}))}true');
    await call('Emulation.setTimezoneOverride',{timezoneId:'America/Los_Angeles'});
    await navigate('/');await open();await history(6);await mouse('#walk-select');
    const weekend=q('#walk-weekend'), batch=String(Date.UTC(2022,11,31));
    await evaluate(weekend+'.value='+JSON.stringify(batch)+';'+weekend+'.dispatchEvent(new Event("change"));true');
    await wait(q('#walk-selected-count')+'.textContent==="已选 2 / 6"','both Beijing weekend dates selected');
    await evaluate('Object.defineProperty(navigator.clipboard,"writeText",{configurable:true,value:async text=>{window.walkTestCopy=text}});true');
    await mouse('#walk-copy');await wait('typeof window.walkTestCopy==="string"','weekend notes copied');
    const batchText=await evaluate('window.walkTestCopy');
    for (const [i,[,msg]] of dated.entries()) assert.equal(batchText.includes(msg),i===1 || i===2);
    assert.ok(!batchText.includes(opinion) && batchText.includes('2022/12/31') && batchText.includes('2023/1/1'));
    assert.equal(await evaluate(weekend+'.value'),batch);
    for (const width of [1440,390,320]) {
      await size(ctx,width);await inspect(ctx,width,'#walk-dialog','walkthrough-weekend');
      assert.ok(await evaluate(q('#walk-dialog')+'.scrollWidth<='+q('#walk-dialog')+'.clientWidth+1'));
    }
    await evaluate(weekend+'.value='+JSON.stringify(String(Date.UTC(2022,11,24)))+';'+weekend+'.dispatchEvent(new Event("change"));true');
    await wait(q('#walk-selected-count')+'.textContent==="已选 1 / 6"','switching weekends replaces the previous selection');
    await mouse('#walk-select');await mouse('#walk-copy');
    const all=await evaluate('window.walkTestCopy');assert.ok(dated.every(([,s])=>all.includes(s)) && all.includes(opinion));
    const personal='#walk-history li[data-note]';
    await mouse(personal+' summary');await wait(q(personal+' textarea')+'?.isConnected','public feedback supplement');
    await evaluate(q(personal+' textarea')+'.value="演练 · 公开页补充";'+q(personal+' textarea')+'.dispatchEvent(new Event("input"))');
    await mouse(personal+' .walk-reply-foot button');await wait(q(personal+' .walk-thread-entry p')+'?.textContent==="演练 · 公开页补充"','public supplement in the browser notebook');
    await call('Page.reload',{ignoreCache:true});await open();await history(6);
    await wait(q(personal+' .walk-thread-excerpt')+'.textContent==="演练 · 公开页补充"','public note restored with its supplement');
    await call('Emulation.setTimezoneOverride',{timezoneId:''});
  }
  console.log('PASS · '+(caseId?'local workpaper and original revision':'public browser and private enterprise')+' · point, draft, save, reload, export and return');
}
