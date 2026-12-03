import assert from 'node:assert/strict';
import {join} from 'node:path';
import {writeFile} from 'node:fs/promises';
import {browserInput,openPageTools,size} from './review-screen.mjs';

export async function checkCompanySystems(ctx,enterprise) {
  const {root,call,evaluate,wait}=ctx, q=selector=>'document.querySelector('+JSON.stringify(selector)+')';
  const click=selector=>browserInput(ctx).click(q(selector));
  let wid='';
  const base=page=>root+'/app#'+(wid?'w/'+wid+'/':'')+page;
  const navigate=async url=>{await call('Page.navigate',{url});};
  async function shot(name) {
    if (!process.env.AUDIT_COMPANY_SCREENSHOTS) return;
    const pic=await call('Page.captureScreenshot',{format:'png'});
    await writeFile(join(process.env.AUDIT_COMPANY_SCREENSHOTS,name+'.png'),Buffer.from(pic.data,'base64'));
  }
  async function register(login,name,invite=null) {
    const response=await fetch(root+'/api/auth/register',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({login,name,password:'company-fixture-123',workspace:'合成验收企业',invite})});
    assert.equal(response.status,201);return {session:await response.json(),cookie:response.headers.get('set-cookie').split(';')[0]};
  }
  async function login(user) {
    await navigate(root+'/app#account');
    await wait('typeof Team!=="undefined" && !!Team.session','session ready');
    if(await evaluate('!!Team.session.user')) {
      await evaluate('Team.logout()');
    }
    await wait(q('#account-panel [name=login]')+'?.getClientRects().length','login form');
    await evaluate(`(()=>{const f=document.querySelector('#account-panel [name=login]').form;
      f.elements.login.value=${JSON.stringify(user)};f.elements.password.value='company-fixture-123';f.requestSubmit();})()`);
    await wait('Team.session?.user?.login==='+JSON.stringify(user)+' && !!Team.current && Team.route().page===Team.defaultPage(Team.current.role)','signed in at role default');
  }
  async function localRole(role) {
    await openPageTools(ctx);
    await evaluate(`(()=>{const s=document.getElementById('debug-persona');s.value=${JSON.stringify(role)};s.dispatchEvent(new Event('change',{bubbles:true}));})()`);
    await wait(q('#debug-persona')+'.disabled===false && !'+q('#page-tools')+'.open','debug identity applied');
  }
  if(enterprise) {
    const lead=await register('company-boss','季主管');wid=lead.session.selected;
    for(const [role,login,name] of [['auditor','company-finance','周会计'],['employee','company-staff','叶员工'],['legal','company-legal','安法务']]) {
      const response=await fetch(root+'/api/workspaces/'+wid+'/invites',{method:'POST',
        headers:{'Content-Type':'application/json','X-CSRF-Token':lead.session.csrf,Cookie:lead.cookie},body:JSON.stringify({role})});
      assert.equal(response.status,201);await register(login,name,(await response.json()).token);
    }
    await login('company-staff');
  } else {
    await navigate(root+'/');
    await wait(q('#home-reimbursements')+'?.getClientRects().length','three homepage doors');
    assert.equal(await evaluate('document.querySelectorAll("#workspaces a").length'),3);
    await click('#home-reimbursements');
  }
  await wait(q('#reimbursements h1')+'?.textContent==="我的报销"','employee opens own claims');
  assert.match(await evaluate(q('#company-persona')+'.textContent'),/员工/);
  await size(ctx,1440);
  await click('#reimbursements .claim-heading .primary');
  await wait(q('#claim-form')+'?.getClientRects().length','employee form');
  await evaluate(`(()=>{
    const form=document.getElementById('claim-form'), files=form.querySelector('[type=file]'), transfer=new DataTransfer();
    transfer.items.add(new File(['synthetic ticket'],'去程.pdf',{type:'application/pdf'}));
    transfer.items.add(new File(['synthetic receipt'],'耗材.pdf',{type:'application/pdf'}));
    files.files=transfer.files;files.dispatchEvent(new Event('change',{bubbles:true}));
    form.elements.title.value='现场验收差旅';form.elements.department.value='实施组';
    [...form.querySelectorAll('button')].find(b=>b.textContent==='添加费用行').click();
    const rows=[...form.querySelectorAll('.claim-edit-row')];
    for(let i=0;i<2;i++) {
      rows[i].querySelector('[name=description]').value=['车票','耗材'][i];rows[i].querySelector('[name=spent_on]').value='2026-12-02';
      const amount=rows[i].querySelector('[name=amount]');amount.value=['52.50','18.02'][i];amount.dispatchEvent(new Event('input',{bubbles:true}));
      rows[i].querySelectorAll('input[type=checkbox]')[i].click();
    }
    return form.reportValidity();
  })()`).then(valid=>assert.equal(valid,true));
  assert.match(await evaluate(q('.claim-total')+'.textContent'),/70.52/);
  await size(ctx,390);
  assert.ok(await evaluate('document.documentElement.scrollWidth<=innerWidth+1'),'mobile form fits');
  await shot('claim-form-mobile');
  await click('#claim-form [type=submit]');
  await wait(q('#reimbursements h1')+'?.textContent==="现场验收差旅" && !!'+q('.claim-history'),'submitted claim');
  const id=await evaluate('Team.route().page.split("/")[1]');
  assert.match(id,/^[a-f0-9]{32}$/);
  assert.equal(await evaluate(q('#reimbursements .claim-status')+'.textContent'),'待审核');
  if (enterprise) await login('company-finance'); else await localRole('auditor');
  await wait('!'+q('#desk')+'.hidden && '+q('#nav-reimbursement-review')+'.getClientRects().length','finance opens own review workbench');
  await wait(q('#case-list a.case-link')+'?.textContent==="现场验收差旅"','employee claim visible on the default finance ledger');
  assert.equal(await evaluate(q('#queue-pending-review strong')+'.textContent'),'1');
  await click('#nav-reimbursement-review');
  await wait(q('.claim-row[href]')+'?.textContent.includes("现场验收差旅")','finance sees employee submission');
  await click('.claim-row[href]');
  await wait(q('#claim-decision')+'?.getClientRects().length','finance details');
  await size(ctx,1440);
  assert.equal(await evaluate('document.querySelectorAll(".claim-line-tabs button").length'),2);
  await click('.claim-line-tabs button:nth-child(2)');
  assert.match(await evaluate(q('.claim-original')+'.textContent'),/耗材.pdf/);
  assert.equal(await evaluate(q('.claim-support a')+'.getAttribute("href").includes("/review/")'),true);
  await shot('claim-finance-desktop');
  await evaluate(q('#claim-decision [name=note]')+'.value="请确认耗材用途"');
  await click('#claim-decision [value=return]');
  await wait(q('#reimbursements .claim-status')+'?.textContent==="待补件"','return recorded');
  if (enterprise) await login('company-staff'); else await localRole('employee');
  await wait(q('.claim-row[href]')+'?.textContent.includes("待补件")','employee sees return');
  await click('.claim-row[href]');
  await wait(q('.claim-return-notice p')+'?.textContent==="请确认耗材用途"','employee sees feedback');
  await click('.claim-return-notice a');
  await wait(q('#claim-form [name=note]')+'?.getClientRects().length','resubmit form');
  await evaluate(q('#claim-form [name=note]')+'.value="耗材用于安装支架"');
  await click('#claim-form [type=submit]');
  await wait(q('#reimbursements .claim-status')+'?.textContent==="待审核"','employee resubmitted');
  if (enterprise) await login('company-finance'); else await localRole('auditor');
  await navigate(base('reimbursement-review/'+id));await wait(q('#claim-decision [value=approve]')+'?.getClientRects().length','approval available');
  await click('#claim-decision [value=approve]');
  await wait(q('#reimbursements .claim-status')+'?.textContent==="待付款"','approve remains payable');
  await evaluate(q('#claim-decision [name=note]')+'.value="合成回执 001"');
  await click('#claim-decision [value=pay]');
  await wait(q('#reimbursements .claim-status')+'?.textContent==="已报销"','paid entry recorded');
  await size(ctx,390);
  assert.ok(await evaluate('document.documentElement.scrollWidth<=innerWidth+1'),'mobile detail fits');
  await shot('claim-history-mobile');
  if (enterprise) await login('company-boss'); else await localRole('admin');
  await navigate(base('rules'));
  await wait('[...document.querySelectorAll("#catalog button")].some(b=>b.textContent==="新增人工规则")','finance lead can manage rules');
  if (enterprise) await login('company-legal'); else await localRole('legal');
  await wait('!'+q('#contracts')+'.hidden && '+q('#contract-new')+'.getClientRects().length','legal defaults to contracts');
  await click('#contract-new');
  await wait(q('#contract-upload-dialog')+'.open','legal contract registration');
  await openPageTools(ctx);
  assert.ok(await evaluate(q('#page-tools')+'.closest("dialog")?.id==="contract-upload-dialog"'),'global tools available in modal');
  await evaluate(q('#page-tools')+'.open=false');
  await evaluate(`(()=>{const f=document.getElementById('contract-create-form');f.elements.title.value='合成服务协议';
    const t=new DataTransfer();t.items.add(new File(['synthetic contract'],'服务协议.pdf',{type:'application/pdf'}));
    f.elements.files.files=t.files;f.requestSubmit();})()`);
  await wait(q('#contract-body h1')+'?.textContent==="合成服务协议" && '+q('#contract-body')+'.textContent.includes("登记时默认通过")','registered under default policy');
  if (enterprise) await login('company-staff'); else await localRole('employee');
  await wait(q('.claim-row[href]')+'?.textContent.includes("已报销")','employee sees final paid status');
  console.log(enterprise?'Enterprise company roles and complete reimbursement verified':'Local identities and complete reimbursement verified');
}
