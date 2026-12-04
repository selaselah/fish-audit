import assert from 'node:assert/strict';
import {accessibility,browserInput,inspect,selectPaperView,size} from './review-screen.mjs';

export async function checkRuleCitation(ctx,id,wid) {
  const {call,evaluate,wait,root}=ctx,input=browserInput(ctx);
  const q=s=>'document.querySelector('+JSON.stringify(s)+')',click=s=>input.click(q(s));
  const api='/api'+(wid?'/w/'+wid:''),paper=root+(wid?'/w/'+wid:'')+'/workpaper/'+id;
  const session=await fetch(root+(wid?'/api/auth/login':'/api/local/review-identity'),{method:'POST',
    headers:{'Content-Type':'application/json',Origin:root},body:JSON.stringify(wid?{login:'expense-admin',password:'synthetic-expenses-17'}:{role:'admin'})});
  assert.equal(session.status,200);
  const account=await session.json();
  const headers={Cookie:session.headers.getSetCookie().map(c=>c.split(';')[0]).join('; '),Origin:root,'Content-Type':'application/json'};
  if(wid) headers['X-CSRF-Token']=account.csrf;
  async function publish(method,path,body) {
    const response=await fetch(root+api+'/rules'+path,{method,headers,body:JSON.stringify(body)});
    assert.ok(response.ok,'rule publication '+response.status);return response.json();
  }
  const title='设备安装尾款的复验要求';
  const text1='验收结论不合格时，取得安装复验单后再支付尾款。',text2='复验单须经申请部门和供应商双方签认。';
  const rule=(await publish('POST','',{name:title,basis:text1})).rule;
  await publish('PUT','/F09',{name:'企业安装费票面核对',basis:'逐行核对含税金额。',revision:0});
  await publish('PUT','/H02',{name:'企业交付验收核对',basis:'核对整改与复验凭证。',revision:0});
  await call('Page.navigate',{url:paper+'?rev=2'});
  await wait('state.bundle?.rev===2','finance opens its payment workpaper');
  await call('Page.navigate',{url:root+'/app#'+(wid?'w/'+wid+'/':'')+'rules?rule='+rule.id});
  await wait(q('.catalog-rule-code')+'?.textContent.includes("企业 V1") && '+q('.catalog-detail h2')+'?.textContent==='+JSON.stringify(title),'finance sees the published edition');
  assert.ok(!await evaluate(q('.catalog-edit-rule')));
  const postStatus=(path,body)=>evaluate('post('+JSON.stringify(path)+','+JSON.stringify(body)+').then(()=>200,e=>e.status)');
  assert.equal(await postStatus(api+'/rules',{name:title,basis:'演练中的普通财务写入请求'}),403);
  const base=api+'/cases/'+id+'/reports/2',get=path=>evaluate('fetch('+JSON.stringify(path)+').then(r=>r.json())');
  const bundle=await get(base);
  const item=bundle.report.findings.find(f=>f.rule==='F09' && f.status==='issue');
  if(wid) {
    const outside=await fetch(root+'/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json',Origin:root},
      body:JSON.stringify({login:'expense-outside',password:'synthetic-expenses-17'})});
    const org=await outside.json();assert.notEqual(org.workspaces[0].id,wid);
    const added=await fetch(root+'/api/w/'+org.workspaces[0].id+'/rules',{method:'POST',headers:{'Content-Type':'application/json',
      Origin:root,Cookie:outside.headers.getSetCookie().map(c=>c.split(';')[0]).join('; '),'X-CSRF-Token':org.csrf},body:JSON.stringify({name:title,basis:'另一家公司的复验要求。'})});
    assert.equal(added.status,201);const foreign=(await added.json()).rule;
    assert.equal(await postStatus(base+'/review-log',{key:'foreign-company-rule-entry',sha256:bundle.sha256,finding:item.id,
      action:'note',expected:0,note:'合成跨企业验证',rule:{id:foreign.id,revision:1}}),409);
  }
  const url=paper+'?'+new URLSearchParams({rev:2,payrow:'1',walktab:'report',finding:item.id});
  await size(ctx,1440);await call('Page.navigate',{url});
  const start='#chat-inspection [data-review-finding="'+item.id+'"]';
  await wait(q(start)+'?.getClientRects().length','editable payment amount finding');await click(start);
  const choice='#finding-rule-choice',pick=async(select,value)=>evaluate('(()=>{const s='+q(select)+';s.value='+JSON.stringify(value)+';s.dispatchEvent(new Event("change",{bubbles:true}));})()');
  await wait(q(choice)+'?.options.length===3','manual rule and matching procedure only');
  assert.deepEqual(new Set(await evaluate('[...'+q(choice)+'.options].map(o=>o.value)')),new Set(['',rule.id,'F09']));
  await pick(choice,rule.id);assert.equal(await evaluate(q('.finding-rule-basis')+'.textContent'),text1);
  await wait(q('#finding-source-choice')+'?.options.length>1','printed invoice row available');
  const row=await evaluate('[...'+q('#finding-source-choice')+'.options].find(o=>o.textContent.includes("发票原行")).value');
  await pick('#finding-source-choice',row);
  if(!wid) await evaluate(q('#finding-reviewer')+'.value="合成财务审核员"');
  const note='票面安装费差额 300 元，复验资料待补。';
  await evaluate(q('#finding-note')+'.value='+JSON.stringify(note));
  await publish('PUT','/'+rule.id,{name:title,basis:text2,revision:1});
  await click('#finding-review-save');
  await wait(q('#finding-review-dialog')+'.open && '+q(choice)+'.value==="stale" && '+q('#finding-review-save')+'.disabled','old rule is explicitly pending reselection');
  assert.equal(await evaluate(q('#finding-note')+'.value'),note);
  assert.equal(await evaluate('document.querySelectorAll("#finding-review-sources [data-review-source]").length'),1);
  await pick(choice,rule.id);assert.equal(await evaluate(q('.finding-rule-basis')+'.textContent'),text2);
  assert.ok(await evaluate(q('#finding-review-error')+'.hidden'));
  await inspect(ctx,1440,'#finding-review-rule','payment-company-rule','center');
  await click('#finding-review-save');
  const receipt='[data-handling-history="'+item.id+'"] [data-rule-receipt="'+rule.id+'"]';
  await wait(q(receipt)+'?.getClientRects().length','human review cites V2 in the inspection sidebar');
  if(process.argv.includes('--signed-report')) {
    const trace='[data-chat-finding="'+item.id+'"] [data-finance-rule="'+rule.id+'"]';
    await wait(q(trace)+'?.textContent.includes("V2")','published citation immediately after saving the review');
    await click(trace+' > summary');await wait(q(trace+' blockquote')+'?.textContent==='+JSON.stringify(text2),'reviewer reads the cited edition without leaving the active fee');
    await click(trace+' > summary');
  }
  await click(receipt+' > summary');
  assert.equal(await evaluate(q(receipt+' blockquote')+'.textContent'),text2);
  await publish('DELETE','/'+rule.id,{revision:2});
  await click('#payment-outcome .payment-return');
  await wait(q('#review-dialog')+'?.open','sign return');
  if(!wid) await evaluate(q('#reviewer')+'.value="合成复核人"');
  await evaluate(q('#review-note')+'.value="安装复验记录待补，按已引用的企业规则退回。"');await click('#submit-review');
  await wait(q('.payment-final-status')+'?.dataset.decision==="return"','return sealed with original rule edition');
  await selectPaperView(ctx,'reviewlog');
  const archived='.payment-review-history [data-rule-receipt="'+rule.id+'"]';
  await wait(q(archived)+'?.getClientRects().length','archived receipt after rule removal');
  await size(ctx,390);await click(archived+' > summary');
  assert.ok((await evaluate(q(archived)+'.textContent')).includes(text2));
  assert.equal((await get(base+'/review-log')).entries[0].rule.revision,2);
  await inspect(ctx,390,archived,'payment-company-rule-signed','center');
  await accessibility(ctx,'enterprise rule on a signed payment');
  if(process.argv.includes('--signed-report')) {
    const {checkSignedReport}=await import('./payment-signed-report.mjs');
    await checkSignedReport(ctx,{id,wid,item,rule,text2,originalBasis:text1,note});
  } else {await click('[data-review-bundle="2"]');await ctx.checkArchive();}
  console.log('PASS · 企业规则并发更新、费用原行、删除后回访付款签收版本与离线证据包');
}
