import assert from 'node:assert/strict';
import {resolve} from 'node:path';
import {browserInput,inspect,openDeskTool,openFeedback,size} from './review-screen.mjs';

const q=s=>'document.querySelector('+JSON.stringify(s)+')';

export async function checkContractModules(ctx,wid) {
  const {root,call,evaluate,wait}=ctx, {click}=browserInput(ctx);
  assert.ok(!['8000','8010'].includes(new URL(root).port),'manual decisions use a disposable instance');
  const base=wid?'/api/w/'+wid:'/api';
  async function chooseWorkspace(entry,page) {
    assert.equal(await evaluate(q('header nav a:is([href="#desk"],[href$="/desk"],[href="#contracts"],[href$="/contracts"])')),null);
    await click(q('#workspace-home'));
    await wait('document.readyState==="complete" && '+q('main #workspaces #home-payment')+'?.getClientRects().length && '+q('main #workspaces #home-contracts')+'?.getClientRects().length','both workspace choices visible in the home page content');
    assert.equal(await evaluate(q('header [data-workspace-entry],header #workspaces')),null);
    const target=q('#home-'+entry);
    assert.equal(await evaluate(target+'.hash'),(wid?'#w/'+wid+'/':'#')+page);
    await click(target);
    await wait(q('#'+page)+' && !'+q('#'+page)+'.hidden','chosen workspace');
  }
  const payments=()=>evaluate('fetch('+JSON.stringify(base+'/inbox?object=payment')+').then(r=>r.json()).then(d=>d.total)');
  const before=await payments();
  await evaluate('performance.clearResourceTimings()');
  await size(ctx,1440);
  await chooseWorkspace('contracts','contracts');
  await wait(q('#contract-list h2')+'?.textContent==="尚未登记合同"','separate empty manual ledger');
  assert.ok(await evaluate(q('#payment-subnav')+'.hidden && '+q('#connection')+'.hidden && '+q('#desk')+'.hidden && '+q('#case')+'.hidden'));
  await click(q('#contract-new'));
  const form=q('#contract-create-form');
  await evaluate(form+'.elements.title.value="合成演练 · 独立合同";'+form+'.elements.counterparty.value="云桥演练设备中心";'+form+'.elements.reference.value="HT-2026"');
  if (!wid) await evaluate(form+'.elements.submitter_name.value="演练登记员"');
  const dom=await call('DOM.getDocument');
  const {nodeId}=await call('DOM.querySelector',{nodeId:dom.root.nodeId,selector:'#contract-create-form input[type=file]'});
  await call('DOM.setFileInputFiles',{nodeId,files:[resolve('frontend/showcase/contract.pdf')]});
  await click(q('#contract-create-form button[type=submit]'));
  await wait(q('.contract-policy-entry')+' && '+q('#contract-body h1')+'.textContent==="合成演练 · 独立合同"','contract registered under default company policy');
  const record=await evaluate('location.href'), sign=q('#contract-decision-form');
  async function switchAccount(login,password) {
    await evaluate('post("/api/auth/login",'+JSON.stringify({login,password})+').then(()=>Team.load()).then(()=>refresh())');
  }
  if (wid) {
    const invitation=await evaluate('post('+JSON.stringify('/api/workspaces/'+wid+'/invites')+',{role:"legal"})');
    const response=await fetch(root+'/api/auth/register',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({login:'contract-walker',password:'synthetic-legal-17',name:'法务走查员',invite:invitation.token})});
    assert.equal(response.status,201);
    await switchAccount('contract-walker','synthetic-legal-17');
  }
  await wait(sign,'legal sign-off');
  await evaluate(sign+'.closest("details").open=true');
  const docUrl=await evaluate(q('.contract-originals a')+'.href');
  assert.equal(await evaluate('fetch('+JSON.stringify(docUrl)+').then(r=>r.headers.get("Content-Type"))'),'application/pdf');
  await wait(q('.contract-page-frame img')+'?.naturalWidth>0','contract original rendered locally');
  const requested=await evaluate('performance.getEntriesByType("resource").map(e=>new URL(e.name).pathname)');
  assert.deepEqual(requested.filter(path=>['cases','payment-requests','inbox','controls'].some(key=>
    path===base+'/'+key || path.startsWith(base+'/'+key+'/'))),[]);
  for (const width of [1440,1024,820,768,390,320]) {
    await size(ctx,width);
    if ([1440,390].includes(width)) await inspect(ctx,width,'#contract',wid?'contract-team':'contract-manual','start');
  }
  await size(ctx,390);
  await evaluate(sign+'.elements.decision.value="return";'+sign+'.elements.location.value="第 1 页，验收标准";'+sign+'.elements.note.value="请与双方核对验收标准。"');
  if (!wid) await evaluate(sign+'.elements.reviewer.value="演练审核员"');
  await evaluate('document.dispatchEvent(new Event("visibilitychange"))');
  await wait(sign+'.elements.note.value==="请与双方核对验收标准。"','review draft survives refresh');
  await openFeedback(ctx);
  await wait(q('#walk-dialog')+'?.open && !'+q('#walk-save')+'.disabled','feedback on this manual contract');
  await evaluate(q('#walk-text')+'.value="合成走查 · 合同签收按钮";'+q('#walk-text')+'.dispatchEvent(new Event("input"))');
  await click(q('#walk-save'));
  await wait('!'+q('#walk-dialog')+'.open','product feedback saved');
  const context=await evaluate('fetch('+JSON.stringify(base+'/walkthrough')+').then(r=>r.json()).then(d=>d.notes.find(n=>n.text==="合成走查 · 合同签收按钮").context)');
  assert.equal(context.screen,'contract');
  assert.equal(context.contract_id,new URL(record).hash.split('/').at(-1));
  assert.equal(await evaluate(sign+'.elements.note.value'),'请与双方核对验收标准。');
  await click(q('#contract-sign'));
  await wait(q('.contract-signed')+'?.innerText.includes("请与双方核对验收标准。")','human opinion recorded');
  await click(q('#contract-back'));
  await wait(q('.contract-register .tag')+'?.textContent==="已退回"','signed contract is in its own ledger');
  if (wid) await switchAccount('point-walker','synthetic-point-17');
  await chooseWorkspace('payment','desk');
  assert.ok(await evaluate('!'+q('#payment-subnav')+'.hidden && '+q('#nav-rules')+'.getClientRects().length'));
  assert.equal(await payments(),before);
  assert.equal(await evaluate('!![...document.querySelectorAll("#case-list a")].find(a=>a.textContent.includes("独立合同"))'),false);
  await openDeskTool(ctx,'证据检索');await wait('!'+q('#library')+'.hidden && !'+q('#payment-subnav')+'.hidden','workspace evidence search');
  await call('Page.navigate',{url:'about:blank'});
  await call('Page.navigate',{url:record});
  await wait(q('.contract-signed')+'?.textContent.includes("验收标准")','permanent contract location');
  assert.equal(await evaluate('performance.getEntriesByType("resource").some(e=>new URL(e.name).pathname==="/api/health")'),false);
  await chooseWorkspace('payment','desk');
  await wait(q('#connection')+'.dataset.payment==="true" && ('+q('#connection')+'.dataset.offline==="true" ? !'+q('#connection')+'.hidden && '+q('#connection')+'.textContent==="模型密钥待配置" : '+q('#connection')+'.dataset.offline==="false" && '+q('#connection')+'.hidden)','only actionable payment health appears after entering from contract');
  assert.equal(await evaluate(q('#workspace-name')+'.hidden'),!wid);
  assert.equal(await evaluate(q('#nav-account')+'.textContent'),wid?'我的账号':'员工登录');
  assert.equal(await evaluate(q('#quick-open span')+'.textContent'),'查找操作');
  if (!wid) {
    const configured=(await (await fetch(root+'/api/health')).json()).audit.configured;
    await call('Network.enable');await call('Network.setBlockedURLs',{urls:['*/api/health']});
    await evaluate('checkConnection()');
    await wait('!'+q('#connection')+'.hidden && '+q('#connection')+'.textContent==="连接中断"','payment health warns on an actual connection failure');
    await call('Network.setBlockedURLs',{urls:[]});await evaluate('checkConnection()');
    assert.equal(await evaluate(q('#connection')+'.hidden'),configured);
  }
  if (wid) {
    await call('Page.navigate',{url:record});
    await wait(q('.contract-signed')+'?.textContent.includes("验收标准")','authorized enterprise source');
    await evaluate(q('#nav-account')+'.addEventListener("click",e=>{e.preventDefault();window.contractPeer=open("/app#account","contract-signout")},{once:true});true');
    await click(q('#nav-account'));
    await wait('window.contractPeer?.document.querySelector("#account-panel .plain")?.textContent==="退出登录"','signed-in second tab');
    await evaluate('contractPeer.document.querySelector("#account-panel .plain").click()');
    await wait(q('#account-panel input[name=password]')+' && !'+q('#contract-body h1')+' && !'+q('.contract-originals img'),'cross-tab sign-out clears contract originals');
  }
  console.log('PASS · '+(wid?'企业':'本机')+'人工合同登记、打开原件、签收与重开、付款台账隔离、六种屏宽');
}
