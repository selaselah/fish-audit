import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdir,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {controls,submitPayment} from './payment-service-period.mjs';
import {size,inspect} from './review-screen.mjs';

const js=JSON.stringify;
const q=s=>'document.querySelector('+js(s)+')';

export async function checkCategories(ctx,fixture) {
  const {root,evaluate,call,wait,scratch}=ctx,{click,fill}=controls(ctx), wid=fixture.workspace;
  const base=wid?'/w/'+wid:'', rules=root+'/app#'+(wid?'w/'+wid+'/':'')+'rules?rule=F12';
  if(process.env.AUDIT_UI_SHOTS) await mkdir(process.env.AUDIT_UI_SHOTS,{recursive:true});
  async function identity(role) {
    await wait('typeof Team!=="undefined" && !!Team.session','signed session available');
    if(wid) await evaluate('post("/api/auth/login",'+js({login:'expense-'+role,password:'synthetic-expenses-17'})+')');
    else await evaluate('post("/api/local/review-identity",'+js({role})+')');
    await evaluate('Team.load()');
    await call('Page.navigate',{url:rules});
    await wait('Team.route().page==="rules"','rule directory address');
    await evaluate('refresh()');
    await wait(q('.category-policy h3')+'?.textContent==="企业费用归类表" && '+
      (role==='admin'?'!!':'!')+q('.category-edit'),'issued directory for '+role);
  }
  await size(ctx,1440);
  await identity('admin');
  async function publish(version) {
    await click('.category-edit');
    const fields=(n,k)=>'.category-policy-row:nth-child('+n+') [name='+k+']';
    if(version===1) {
      await fill(fields(1,'item'),'设备款');await fill(fields(1,'category'),'设备采购');
      await click('.category-add');
      await fill(fields(2,'item'),'安装费');await fill(fields(2,'category'),'安装服务');
    } else {
      const index=await evaluate('[...document.querySelectorAll(".category-policy-row [name=item]")].findIndex(e=>e.value==="安装费")+1');
      assert.ok(index>0);await fill(fields(index,'category'),'办公用品');
    }
    await click('.category-policy-form [type=submit]');
    await wait(q('.category-policy .catalog-source-head')+'?.innerText.includes("V'+version+'")','published employee category policy');
  }
  await publish(1);
  assert.equal(await evaluate(q('.category-policy-table')+'.tBodies[0].rows.length'),2);
  await inspect(ctx,1440,'.category-policy','company-category-policy');
  await identity('auditor');
  assert.equal(await evaluate(q('.category-edit')+'===null'),true);
  const endpoint='/api'+base+'/rules/expense-categories';
  assert.equal(await evaluate('api('+js(endpoint)+',{method:"PUT",headers:{"Content-Type":"application/json"},body:JSON.stringify({revision:1,entries:[]})}).then(()=>200,e=>e.status)'),403);
  const id=await submitPayment(ctx,fixture);
  const paper=root+base+'/workpaper/'+id, api='/api'+base+'/cases/'+id+'/reports/1';
  await call('Page.navigate',{url:paper});
  await wait('state.detail?.id==='+js(id)+' && (state.bundle?.rev===1 || state.detail.status==="failed")','issued payment categories',90000);
  assert.equal(await evaluate('state.detail.status'),'ready',await evaluate('state.detail.error || state.detail.message'));
  const bundle=await evaluate('state.bundle'), checks=bundle.report.findings.filter(f=>f.rule==='F12');
  assert.deepEqual(checks.map(f=>f.status),['ok','risk','missing'],JSON.stringify(checks));
  const [equipment,install,other]=checks;
  assert.deepEqual(checks.map(f=>f.fee_category.declared_from),['application','expense','application']);
  assert.equal(other.fee_category.origin,null);
  const [first,second]=bundle.expense_review.groups;
  assert.ok(first.lines[0].checks.includes(equipment.id) && first.lines[1].checks.includes(install.id) && second.lines[0].checks.includes(other.id));
  const card='#chat-inspection [data-chat-finding="'+install.id+'"]', panel=card+' [aria-label="费用类别对照"]';
  const route=paper+'?'+new URLSearchParams({rev:1,payrow:'1',quality_fee:first.lines[1].key,quality_tab:'rules'});
  async function show(width) {
    await size(ctx,width);await call('Page.navigate',{url:route});
    await wait(q(card)+'?.getClientRects().length','correct fee inspection in sidebar');
    if(!await evaluate(q(card)+'.open')) await click(card+' > summary');
    await wait(q(panel)+'?.getClientRects().length','category comparison');
    const text=await evaluate(q(panel)+'.innerText');
    for(const word of ['本行','办公用品','安装服务','归类表 V1','安装费']) assert.ok(text.includes(word),text);
    assert.ok(!text.includes('设备款'));
    await inspect(ctx,width,panel,'installation-category');
  }
  await show(1440);
  const proof=install.fee_category.origin, anchor=panel+' [data-expense-source="'+proof.doc+'/p'+proof.page+'/l'+proof.line+'"]';
  const source=await evaluate(q(anchor)+'.href');
  await click(anchor);
  await wait(q('#page-dialog')+'?.open && '+q('#page-content .located')+'?.innerText.includes('+js(proof.quote)+')','original line for installation');
  await call('Page.navigate',{url:source});
  await wait(q('#page-dialog')+'?.open && '+q('#page-content .located')+'?.innerText.includes('+js(proof.quote)+')','shared original link');
  await show(390);
  await identity('admin');
  await publish(2);
  await click('.category-edit');
  const draft='.category-policy-row:nth-child(1) [name=category]';
  await fill(draft,'尚未发布的草稿');
  await evaluate('api('+js(endpoint)+',{method:"PUT",headers:{"Content-Type":"application/json"},body:JSON.stringify({revision:2,entries:[{item:"设备款",category:"设备采购"}]})})');
  await click('.category-policy-form [type=submit]');
  await wait(q('.category-policy-form [role=alert]')+'?.innerText.includes("新版本")','stale draft stayed visible');
  assert.equal(await evaluate(q(draft)+'.value'),'尚未发布的草稿');
  await click('.category-reload');
  await wait(q('.category-policy-table')+'?.tBodies[0].rows.length===1','explicitly reloaded current entries');
  await identity('auditor');
  await show(1440);
  await click(panel+' .category-archive > summary');
  await wait(q(panel+' .category-policy-table')+'?.tBodies[0].rows.length===2','old workpaper has both archived mappings');
  assert.ok((await evaluate(q(panel+' .category-policy-table')+'.innerText')).includes('安装服务'));
  assert.ok((await evaluate(q(panel+' .category-fingerprint')+'.textContent')).includes(install.fee_category.sha256));
  const unchanged=await evaluate('state.bundle.sha256');
  assert.equal(unchanged,bundle.sha256);
  const formats=await evaluate('Promise.all(["html","md"].map(fmt=>fetch('+js(api+'/inspection-report?basis='+unchanged+'&format=')+'+fmt).then(async r=>[r.status,await r.text()])))');
  for(const [status,body] of formats) {
    assert.equal(status,200);for (const t of ['安装费','本行申报 · 办公用品','企业应归类别 · 安装服务','企业归类表 V1']) assert.ok(body.includes(t),t);
  }
  await click('#payment-outcome .payment-return');
  await wait(q('#review-dialog')+'?.open','finance return');
  if(!wid) await fill('#reviewer','演练财务陈珂');
  await fill('#review-note','核对企业归类表 V1 与安装发票原行，安装费申报类别待员工更正。');
  await click('#submit-review');
  await wait(q('.payment-final-status')+'?.dataset.decision==="return"','signed original category edition');
  const {cookies}=await call('Network.getCookies',{urls:[root+api+'/bundle']});
  const response=await fetch(root+api+'/bundle',{headers:{Cookie:cookies.map(c=>c.name+'='+c.value).join('; ')}});
  assert.equal(response.status,200);
  const archive=join(scratch,'signed-category.zip');
  await writeFile(archive,Buffer.from(await response.arrayBuffer()));
  execFileSync(process.env.AUDIT_PYTHON || 'server/.venv/bin/python',['server/verify.py','--rules',archive],{stdio:'pipe'});
  console.log('PASS · '+(wid?'企业':'本机')+'负责人发布 V1/V2、员工逐项申报、财务核对票面原行、签收及离线复算');
}
