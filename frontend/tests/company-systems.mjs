import assert from 'node:assert/strict';
import {join} from 'node:path';
import {readFile,writeFile} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {browserInput,openFeedback,openPageTools,size} from './review-screen.mjs';
import {checkReceiptPhoto} from './claim-photo.mjs';
import {checkOfficeOriginals} from './claim-office.mjs';
import {checkClaimFollowup,checkPaymentProgress} from './reimbursement-followup.mjs';

export async function checkCompanySystems(ctx,enterprise) {
  const {root,call,evaluate,wait}=ctx, q=selector=>'document.querySelector('+JSON.stringify(selector)+')';
  const click=selector=>browserInput(ctx).click(q(selector));
  let wid='';
  const base=page=>root+'/app#'+(wid?'w/'+wid+'/':'')+page;
  const navigate=async url=>{await call('Page.navigate',{url});};
  await navigate('about:blank');await wait('location.href==="about:blank" && document.readyState==="complete"','fixture document');
  async function receipt(label,amount,pages) {
    const markup='<style>@page{size:A5;margin:18mm}body{font:16px sans-serif;color:#202736}article+article{break-before:page}h1{margin-top:4em}</style>'+
      Array.from({length:pages},(_,i)=>'<article><p>合成验收 · 虚构凭证</p><h1>'+label+'</h1><p>费用金额　¥'+amount+'</p><p>2026 年 12 月 2 日</p><hr><p>实施组 · 第 '+(i+1)+' 页</p></article>').join('');
    await evaluate('document.body.innerHTML='+JSON.stringify(markup));
    return (await call('Page.printToPDF',{preferCSSPageSize:true})).data;
  }
  const ticket=await receipt('去程车票','52.50',1),material=await receipt('现场耗材','18.02',2);
  const signed=await receipt('双方签收 · 整改后安装复验通过','18.02',1);
  const allocation=process.argv.includes('--claim-followup')?await receipt('耗材分摊确认 · 现场实施组','19.52',1):null;
  const fixture=name=>readFile(new URL('../../server/tests/fixtures/'+name,import.meta.url),'base64');
  const [word,slides]=await Promise.all([fixture('acceptance-minutes.docx'),fixture('acceptance-slides.pptx')]);
  const workbook=execFileSync(process.env.AUDIT_PYTHON || 'server/.venv/bin/python',['server/tests/workbook_fixture.py'],{encoding:'utf8'}).trim();
  const mail=execFileSync(process.env.AUDIT_PYTHON || 'server/.venv/bin/python',['server/tests/package_fixture.py'],{encoding:'utf8'}).trim();
  const scan=execFileSync(process.env.AUDIT_PYTHON || 'server/.venv/bin/python',['server/tests/receipt_photo_fixture.py'],{encoding:'utf8'}).trim();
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
    const rule=await fetch(root+'/api/w/'+wid+'/rules',{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':lead.session.csrf,Cookie:lead.cookie},
      body:JSON.stringify({name:'现场项目费用',basis:'核对现场耗材的用途。'})});assert.equal(rule.status,201);
    for(const [role,login,name] of [['auditor','company-finance','周会计'],['employee','company-staff','叶员工'],['legal','company-legal','安法务']]) {
      const response=await fetch(root+'/api/workspaces/'+wid+'/invites',{method:'POST',
        headers:{'Content-Type':'application/json','X-CSRF-Token':lead.session.csrf,Cookie:lead.cookie},body:JSON.stringify({role})});
      assert.equal(response.status,201);await register(login,name,(await response.json()).token);
    }
    await login('company-staff');
  } else {
    await navigate(root+'/');
    await wait(q('#workspace-tab-reimbursements')+'?.getClientRects().length','employee workspace tab');
    assert.equal(await evaluate('document.querySelectorAll("#workspaces [role=tab]").length'),3);
    await click('#workspace-tab-reimbursements');
    await click('#home-reimbursements');
  }
  await wait(q('#reimbursements h1')+'?.textContent==="我的报销"','employee opens own claims');
  assert.match(await evaluate(q('#company-persona')+'.textContent'),/员工/);
  await size(ctx,1440);
  await click('#reimbursements .claim-heading .primary');
  await wait(q('#claim-form')+'?.getClientRects().length','employee form');
  await evaluate(`(()=>{
    const form=document.getElementById('claim-form'), files=form.querySelector('[type=file]'), transfer=new DataTransfer();
    const pdf=base64=>Uint8Array.from(atob(base64),c=>c.charCodeAt(0));
    transfer.items.add(new File([pdf(${JSON.stringify(ticket)})],'去程.pdf',{type:'application/pdf'}));
    transfer.items.add(new File([pdf(${JSON.stringify(material)})],'耗材.pdf',{type:'application/pdf'}));
    transfer.items.add(new File([pdf(${JSON.stringify(workbook)})],'现场账簿.xlsx'));
    transfer.items.add(new File([pdf(${JSON.stringify(mail)})],'结算往来.eml',{type:'message/rfc822'}));
    transfer.items.add(new File([pdf(${JSON.stringify(scan)})],'双票合拍.tiff',{type:'image/tiff'}));
    transfer.items.add(new File([pdf(${JSON.stringify(word)})],'验收纪要.docx'));
    transfer.items.add(new File([pdf(${JSON.stringify(slides)})],'复验会议.pptx'));
    files.files=transfer.files;files.dispatchEvent(new Event('change',{bubbles:true}));
    form.elements.title.value='现场验收差旅';form.elements.department.value='实施组';
    [...form.querySelectorAll('button')].find(b=>b.textContent==='添加费用行').click();
    const rows=[...form.querySelectorAll('.claim-edit-row')];
    for(let i=0;i<2;i++) {
      rows[i].querySelector('[name=description]').value=['车票','耗材'][i];rows[i].querySelector('[name=spent_on]').value='2026-12-02';
      const amount=rows[i].querySelector('[name=amount]');amount.value=['52.50','18.02'][i];amount.dispatchEvent(new Event('input',{bubbles:true}));
      rows[i].querySelectorAll('input[type=checkbox]')[i].click();
      rows[i].querySelectorAll('input[type=checkbox]')[4].click();
      if(i===1) for(const n of [2,3,5,6]) rows[i].querySelectorAll('input[type=checkbox]')[n].click();
    }
    return form.reportValidity();
  })()`).then(valid=>assert.equal(valid,true));
  assert.match(await evaluate(q('.claim-total')+'.textContent'),/70.52/);
  for (const width of [1440,1024,820,768,390,320]) {
    await size(ctx,width);
    assert.ok(await evaluate('document.documentElement.scrollWidth<=innerWidth+1'),'expense form fits '+width);
  }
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
  await wait(q('.claim-reader-pages img')+'?.naturalWidth>0 && '+q('.claim-reader-position')+'.textContent.includes("/ 2 页")','verified two-page PDF inline');
  await shot('claim-finance-desktop');
  await evaluate(q('.claim-reader-frame')+'.scrollTop=100000');
  await wait('document.querySelectorAll(".claim-reader-pages figure").length===2','second physical page loads by scrolling');
  await click('.claim-reader-toolbar [aria-label="顺时针旋转原件"]');
  assert.match(await evaluate(q('.claim-page-paper img')+'.style.transform'),/90deg/);
  await click('.claim-reader-toolbar [aria-label="放大原件"]');
  assert.equal(await evaluate(q('.claim-reader-pages')+'.style.width'),'125%');
  await evaluate('[...document.querySelectorAll(".claim-reader-toolbar button")].find(b=>b.textContent==="全屏").click()');
  await wait(q('.claim-reader-dialog')+'?.open','expanded original reader');
  await openPageTools(ctx);assert.equal(await evaluate(q('#page-tools')+'.closest("dialog")?.className'),'claim-reader-dialog');
  await evaluate(q('#page-tools')+'.open=false;'+q('.claim-reader-dialog')+'.close()');
  assert.match(await evaluate(q('.claim-original')+'.textContent'),/耗材.pdf/);
  assert.equal(await evaluate(q('.claim-support a')+'.getAttribute("href").includes("/review/")'),true);
  await click('.claim-original button[data-ref$="/d03"]');
  await wait(q('.sheet-grid [data-cell=B2]')+'?.textContent==="18.02"','stored Excel amount');
  await evaluate(`(()=>{const s=document.querySelector('.sheet-controls select');s.value='2';s.dispatchEvent(new Event('change'));})()`);
  await wait(q('.sheet-grid [data-cell=B7]')+'?.textContent==="000728"','zero-prefixed identifier on second sheet');
  await evaluate(q('.sheet-jump input')+'.value="AA27";'+q('.sheet-jump')+'.requestSubmit()');
  await wait(q('.sheet-details strong')+'?.textContent.includes("AA27") && '+q('.sheet-grid [data-cell=AA27]')+'?.textContent==="跨区凭据"','jump past both visible axes');
  await evaluate(q('.sheet-jump input')+'.value="c7";'+q('.sheet-jump')+'.requestSubmit()');
  await wait(q('.sheet-details')+'?.textContent.includes("36.0400") && '+q('.sheet-details')+'.textContent.includes("=18.02*2")','precalculated value and literal formula retained');
  for(const width of [1440,1024,820,768,390,320]) {
    await size(ctx,width);
    assert.ok(await evaluate('document.documentElement.scrollWidth<=innerWidth+1'),'workbook grid contained at '+width);
  }
  await size(ctx,1440);
  await click('.sheet-reader .claim-reader-toolbar button');
  await wait(q('.claim-reader-dialog')+'?.open','full-screen workbook');
  await openFeedback(ctx);
  await wait(q('#walk-dialog')+'?.open && '+q('#walk-location')+'.textContent.includes("工作表 2 · C7") && !'+q('#walk-save')+'.disabled','feedback captures current cell in modal');
  await evaluate(q('#walk-text')+'.value="验收演练，核对保存值"');await click('#walk-save');
  await wait('!'+q('#walk-dialog')+'.open && '+q('.claim-reader-dialog')+'?.open','feedback saved over the workbook');
  await click('.sheet-reader .claim-reader-toolbar button');
  await wait('!'+q('.claim-reader-dialog'),'returned to inline workbook');
  await click('.sheet-reading-head button');
  assert.equal(await evaluate(q('#claim-decision [name=line]')+'.value'),'2');
  assert.match(await evaluate(q('.claim-citation')+'.textContent'),/现场明细!C7/);
  await evaluate(q('.sheet-reader')+'.scrollIntoView({block:"start",behavior:"instant"})');
  await shot('claim-workbook');
  await evaluate(q('#claim-decision [name=note]')+'.value="请确认耗材用途"');
  if(enterprise) await evaluate(`(()=>{const s=document.querySelector('#claim-decision [name=rule]');s.closest('details').open=true;s.selectedIndex=1;s.dispatchEvent(new Event('change'));})()`);
  await click('#claim-decision [value=return]');
  await wait(q('#reimbursements .claim-status')+'?.textContent==="待补件"','return recorded');
  if (enterprise) await login('company-staff'); else await localRole('employee');
  await wait(q('.claim-row[href]')+'?.textContent.includes("待补件")','employee sees return');
  await click('.claim-row[href]');
  await wait(q('.claim-return-notice p')+'?.textContent==="请确认耗材用途"','employee sees feedback');
  if(enterprise) assert.match(await evaluate(q('.claim-history')+'.textContent'),/现场项目费用 · R1.*核对现场耗材的用途/);
  await click('.claim-return-notice button');
  assert.match(await evaluate(q('.claim-line-info')+'.textContent'),/耗材/);
  await wait(q('.sheet-details strong')+'?.textContent.includes("现场明细 · C7")','employee lands on the cited cell');
  assert.match(await evaluate(q('.claim-history')+'.textContent'),/36\.0400/);
  await click('.claim-return-notice a');
  await wait(q('#claim-form [name=note]')+'?.getClientRects().length','resubmit form');
  await evaluate(q('#claim-form [name=note]')+'.value="耗材用于安装支架"');
  await click('#claim-form [type=submit]');
  await wait(q('#reimbursements .claim-status')+'?.textContent==="待审核"','employee resubmitted');
  if (enterprise) await login('company-finance'); else await localRole('auditor');
  await navigate(base('reimbursement-review/'+id));await wait(q('#claim-decision [value=approve]')+'?.getClientRects().length','approval available');
  await click('.claim-line-tabs button:nth-child(2)');await click('.claim-original button[data-ref$="/d04"]');
  await wait(q('.package-reader')+'?.dataset.part==="1" && '+q('.package-headers')+'.textContent.includes("合成供应商")','message envelope and regular body');
  async function pickPart(part) {
    const selector='.package-entry[data-part="'+part+'"]';
    await wait(q(selector)+'?.isConnected','member '+part);
    if(await evaluate(q(selector)+'.getClientRects().length>0')) await click(selector);
    else await evaluate('(()=>{const s=document.querySelector(".package-picker");s.value='+JSON.stringify(part)+';s.dispatchEvent(new Event("change"));})()');
  }
  await size(ctx,390);await pickPart('2');
  await wait(q('.package-body-head')+'?.textContent.includes("HTML 正文转文字")','translated HTML body on mobile');
  assert.ok(await evaluate('!document.querySelector(".package-content img") && !performance.getEntriesByType("resource").some(r=>r.name.includes("mail-image.example.invalid"))'));
  await pickPart('3');await wait(q('.package-menu-title')+'?.textContent==="压缩包目录"','nested settlement ZIP');
  await pickPart('3.2');
  await wait(q('.package-inline-reader .claim-reader-pages img')+'?.naturalWidth>0 && '+q('.claim-reader-position')+'.textContent.includes("/ 2 页")','verified embedded PDF');
  await evaluate(q('.package-inline-reader .claim-reader-frame')+'.scrollTop=100000');
  await wait('document.querySelectorAll(".package-inline-reader figure").length===2','second page of email ZIP member');
  await click('.package-inline-reader [data-cite-page="2"]');
  assert.match(await evaluate(q('.claim-citation')+'.textContent'),/签收单.pdf · 第 2 页/);
  await click('.package-inline-reader [data-select-region="2"]');
  for(const key of ['Enter','ArrowRight','ArrowDown','Enter']) await browserInput(ctx).key(key);
  await wait(q('.package-inline-reader figure[data-page="2"] .claim-page-paper')+'?.dataset.region==="5000,5000,5100,5100"','keyboard marks just this attachment page');
  await pickPart('3.3');await wait(q('.sheet-grid [data-cell=B2]')+'?.textContent==="18.02"','embedded original workbook');
  await evaluate('(()=>{const s=document.querySelector(".sheet-controls select");s.value="2";s.dispatchEvent(new Event("change"));})()');
  await wait(q('.sheet-grid [data-cell=C7]')+'?.isConnected','embedded formula cell');
  await click('.sheet-grid [data-cell=C7]');
  await wait(q('.sheet-details')+'?.textContent.includes("36.0400")','embedded formula and cache');
  await openFeedback(ctx);await wait(q('#walk-dialog')+'?.open && '+q('#walk-location')+'.textContent.includes("附件 #3.3") && '+q('#walk-location')+'.textContent.includes("工作表 2 · C7") && !'+q('#walk-save')+'.disabled','feedback includes nesting and original cell');
  await evaluate(q('#walk-text')+'.value="验收演练，邮件附件的公式定位"');await click('#walk-save');
  await wait('!'+q('#walk-dialog')+'.open','saved member feedback');
  for(const width of [320,390,768,820,1024,1440]) {
    await size(ctx,width);assert.ok(await evaluate('document.documentElement.scrollWidth<=innerWidth+1'),'nested reader at '+width);
  }
  await click('.package-trail button');
  await wait(q('.package-reader')+'?.dataset.part==="1" && !!'+q('.package-body-line[data-line="2"]'),'back at email body');
  await click('.package-body-line[data-line="2"]');await click('.package-body-selection button');
  assert.match(await evaluate(q('.claim-citation')+'.textContent'),/第 2 行/);
  await evaluate(q('.package-reader')+'.scrollIntoView({block:"center",behavior:"instant"})');await shot('claim-mail');
  await evaluate(q('#claim-decision [name=note]')+'.value="请补邮件正文所指的安装签收记录"');
  await click('#claim-decision [value=return]');
  await wait(q('#reimbursements .claim-status')+'?.textContent==="待补件"','return cites immutable email line');
  if(enterprise) await login('company-staff');else await localRole('employee');
  await wait(q('.claim-row[href]')+'?.textContent.includes("待补件")','employee sees second return');
  await click('.claim-row[href]');await wait(q('.claim-return-notice button')+'?.textContent.includes("第 2 行")','return links to body');
  await click('.claim-return-notice button');
  await wait(q('.package-body-line[data-line="2"][aria-pressed=true]')+'?.textContent.includes("安装费待项目负责人签收后结算")','employee sees cited words');
  await click('.claim-return-notice a');await wait(q('#claim-form [name=note]')+'?.isConnected','second resubmission');
  await evaluate(q('#claim-form [name=note]')+'.value="补充安装签收说明"');await click('#claim-form [type=submit]');
  await wait(q('#reimbursements .claim-status')+'?.textContent==="待审核"','third submission received');
  if(enterprise) await login('company-finance');else await localRole('auditor');
  await navigate(base('reimbursement-review/'+id));await wait(q('#claim-decision [value=approve]')+'?.getClientRects().length','new version ready');
  const people={id,base,shot,employee:()=>enterprise?login('company-staff'):localRole('employee'),
    finance:()=>enterprise?login('company-finance'):localRole('auditor')};
  await checkReceiptPhoto(ctx,people);
  await checkOfficeOriginals(ctx,{...people,signed});
  if(allocation) await checkClaimFollowup(ctx,{...people,signed,allocation});
  await click('#claim-decision [value=approve]');
  await wait(q('#reimbursements .claim-status')+'?.textContent==="待付款"','approve remains payable');
  assert.match(await evaluate(q('.claim-progress')+'.textContent'),/财务已通过.*待付款登记/);
  assert.equal(await evaluate('!!document.querySelector(".claim-payment-record")'),false);
  await evaluate(q('#claim-decision [name=note]')+'.value="合成回执 001"');
  await click('#claim-decision [value=pay]');
  await wait(q('#reimbursements .claim-status')+'?.textContent==="已报销"','paid entry recorded');
  for (const width of [1440,1024,820,768,390,320]) {
    await size(ctx,width);
    assert.ok(await evaluate('document.documentElement.scrollWidth<=innerWidth+1'),'finance workpaper fits '+width);
  }
  await size(ctx,390);
  assert.ok(await evaluate('document.documentElement.scrollWidth<=innerWidth+1'),'mobile detail fits');
  await shot('claim-history-mobile');
  if (enterprise) await login('company-boss'); else await localRole('admin');
  await navigate(base('rules'));
  await wait('[...document.querySelectorAll("#catalog button")].some(b=>b.textContent==="新增人工规则")','finance lead can manage rules');
  await evaluate('[...document.querySelectorAll("#catalog button")].find(b=>b.textContent==="新增人工规则").click()');
  await evaluate(`(()=>{const f=document.querySelector('.catalog-rule-form');f.elements.name.value='报销验收规则';
    f.elements.basis.value='核对每条费用所据凭证';f.requestSubmit();})()`);
  await wait(q('.catalog-detail h2')+'?.textContent==="报销验收规则"','lead saves a company rule');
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
  await click('.claim-row[href]');await wait(q('.claim-history a[href*="receipt=3"]')+'?.getClientRects().length','paid claim still links to the earlier marked expense');
  if(allocation) await checkPaymentProgress(ctx);
  await click('.claim-history a[href*="receipt=3"]');
  await wait(q('#reimbursements')+'.dataset.version==="3" && '+q('.visual-reader')+'?.dataset.region && '+q('.visual-reader')+'.dataset.page==="2"','payment retains the exact R3 returned ticket');
  console.log(enterprise?'Enterprise company roles and complete reimbursement verified':'Local identities and complete reimbursement verified');
}
