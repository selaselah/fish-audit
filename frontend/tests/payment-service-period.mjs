import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdir,mkdtemp,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {selectRecipientEntry,browserInput,inspect,openDebugIntake,selectPaperView,size} from './review-screen.mjs';

const q=selector=>'document.querySelector('+JSON.stringify(selector)+')';
const js=JSON.stringify;
// CK006 in expense-review-demo.html covers 2026-11-01 through 2027-10-31 inclusively.
const serviceValue='2026.11.01 — 2027.10.31';
const serviceQuote='服务周期：'+serviceValue;
const severity={ok:'相符',risk:'风险',missing:'待补证'};
const reviewer='演练财务陈珂';
const notes=['','安装费止日比合同约定晚一天，已核对服务周期原行。','安装费延至 2027-11-01，合同仅至 2027-10-31，请提供延期依据。'];
const returnNote='退回补证：云桥安装费超出合同一天，南桥安装费合同缺少起日。';

function expectedOffsets(fee,kind) {
  if(fee.service_start==='2026-10-31' && kind==='service') return {days_before:1};
  if(fee.service_end==='2027-11-01') return {days_after:1};
  return {};
}

export function controls(ctx) {
  const input=browserInput(ctx);
  async function click(selector) {
    await ctx.wait(q(selector)+'?.getClientRects().length','visible '+selector);
    await ctx.evaluate(q(selector)+'.scrollIntoView({block:"center",behavior:"instant"})');
    await input.click(q(selector));
  }
  async function fill(selector,value) {
    await ctx.wait(q(selector)+'?.getClientRects().length','visible input '+selector);
    await ctx.evaluate('(()=>{const field='+q(selector)+';field.focus();field.value='+js(value)+';'+
      'for(const name of ["input","change"]) field.dispatchEvent(new Event(name,{bubbles:true}));})()');
  }
  return {click,fill};
}

export async function login(ctx,role,wid) {
  await ctx.wait('typeof Team!=="undefined" && !!Team.session','browser sign-in session');
  const credentials={login:'expense-'+role,password:'synthetic-expenses-17'};
  const session=await ctx.evaluate('post("/api/auth/login",'+js(credentials)+')');
  assert.ok(session.workspaces.some(w=>w.id===wid && w.role===role),'fixture account in the expected workspace');
  await ctx.evaluate('Team.load()');
}

export async function submitPayment(ctx,{workspace,files,request,title,localEmployee=false,beforeSubmit}) {
  const {call,evaluate,wait,root}=ctx,{click,fill}=controls(ctx);
  await size(ctx,1440);
  if(workspace) {
    await login(ctx,'employee',workspace);
    await call('Page.navigate',{url:root+'/app#w/'+workspace+'/my-payments'});
    await wait('Team.route().page==="my-payments" && Team.current?.role==="employee"','employee payment desk');
    await click('#nav-apply');
  } else if(localEmployee) {
    await call('Page.navigate',{url:root+'/app#reimbursements'});
    await click('#reimbursements .claim-secondary-link');
    await wait('Team.route().employee && document.title==="我的付款申请"','own payment ledger');
    await click('#nav-apply');
  } else {
    await call('Page.navigate',{url:root+'/app#desk'});
    await openDebugIntake(ctx);
  }
  await selectRecipientEntry(ctx);
  await wait(q('#apply #payment-rows .recipient-entry')+'?.getClientRects().length','new payment form');
  await fill('#upload-title',title || '合成演练 · CK006 两位安装收款人的服务期');
  if(localEmployee) {
    assert.equal(await evaluate(q('#upload-submitter')+'.readOnly && '+q('#upload-submitter')+'.value'),'林悦');
  } else if(!workspace) await fill('#upload-submitter','演练经办林悦');
  await fill('#upload-department','合成采购部');
  await fill('#payment-payer',request.payer);
  await fill('#payment-total',request.total);
  if(request.application?.planned_on) {
    await fill('[data-application="planned_on"]',request.application.planned_on);
  }
  if(request.application?.category) {
    if(!await evaluate(q('#application-details')+'.open')) await click('#application-details > summary');
    await fill('[data-application="category"]',request.application.category);
  }
  await click('#payment-expense-entry > summary');
  for(const [i,payee] of request.recipients.entries()) {
    if(i) await click('#add-payee');
    const row='#payment-rows tr:nth-child('+(i+1)+')', group='#expense-editors section:nth-child('+(i+1)+')';
    for(const key of ['name','amount','account','reference']) await fill(row+' [data-field="'+key+'"]',payee[key]);
    for(const [j,fee] of payee.expenses.entries()) {
      await click(group+' .expense-input-head button');
      const line=group+' .expense-input-line:nth-child('+(j+1)+')';
      const field=k=>line+' [data-expense-field="'+k+'"]';
      await click(line+' button[aria-controls]');
      for(const [key,value] of Object.entries(fee)) await fill(field(key),value);
      if(!title && i===0 && j===0) {
        const end=field('service_end');
        for(const key of ['service_start','service_end']) {
          const input=q(field(key));
          assert.ok(await evaluate(input+'.type==="date" && '+input+'.labels[0]?.textContent.includes("服务")'),'labelled service date input');
        }
        await fill(end,'2026-10-31');
        assert.equal(await evaluate(q(end)+'.checkValidity()'),false,'reversed service dates are invalid on this fee');
        assert.ok(await evaluate(q(end)+'.validationMessage'),'date validation explains the problem');
        await fill(end,fee.service_end);
        assert.ok(await evaluate(q(end)+'.checkValidity()'),'corrected inclusive dates accepted');
        await inspect(ctx,1440,line,'intake-service-dates');
      }
    }
  }
  const {root:dom}=await call('DOM.getDocument');
  const {nodeId}=await call('DOM.querySelector',{nodeId:dom.nodeId,selector:'#upload-files'});
  await call('DOM.setFileInputFiles',{nodeId,files});
  if(beforeSubmit) await beforeSubmit();
  assert.equal(await evaluate(q('#upload-form')+'.checkValidity()'),true,'valid form including the one-sided fee');
  await click('#submit-files');
  await wait('Team.route().page.startsWith("case/") || '+q('#upload-error')+'?.textContent','submitted browser payment');
  assert.equal(await evaluate(q('#upload-error')+'.textContent'),'');
  const id=await evaluate('Team.route().page.slice(5)');
  assert.match(id,/^[a-f0-9]{32}$/);
  if(workspace) await login(ctx,'auditor',workspace);
  return id;
}

function issued(bundle,request) {
  const {graph,findings}=bundle.report;
  const rows=graph.payment_request.recipients;
  assert.deepEqual(rows,request.recipients,'the submitted payees, contract numbers and ISO fee dates survived intake');
  const checks=findings.filter(f=>f.rule==='F10'), statuses=[['ok','risk','risk','missing'],['missing']];
  assert.equal(checks.length,5);
  const selected=[];
  for(const [i,row] of rows.entries()) {
    const docs=graph.documents.filter(d=>graph.documents_by_kind.contract.includes(d.id) &&
      [[row.reference,'contract_id'],[request.payer,'buyer'],[row.name,'seller']].every(([value,field])=>
        graph.facts.some(f=>f.doc===d.id && f.field===field && f.value===value)));
    assert.equal(docs.length,1,'exactly one contract matches the number and both parties');
    const doc=docs[0], facts=graph.facts.filter(f=>f.doc===doc.id);
    const source=facts.find(f=>f.field===(i?'valid_until':'contract_service_range'));
    assert.equal(source.value,i?'2027.10.31':serviceValue);
    assert.equal(source.quote,i?'合同有效期至：2027.10.31':serviceQuote);
    assert.equal(source.source_line.text,source.quote);
    assert.ok(source.source_line.number>0 && source.source_line.rects.length,'printed date has real coordinates');
    const page=bundle.report.calls.pages.find(p=>p.doc===doc.id && p.page===source.page);
    assert.ok(page.output.facts.some(f=>f.field===source.field && f.value===source.value && f.quote===source.quote),
      'the synthetic multimodal response preserves the literal PDF value and complete quote');
    const group=bundle.expense_review.groups[i];
    assert.equal(group.name,row.name);
    for(const [j,fee] of row.expenses.entries()) {
      const line=group.lines[j], f=checks.find(f=>f.service_period.expense===line.key);
      assert.equal(f?.title,'费用服务期与合同期间');
      assert.equal(f.status,statuses[i][j],fee.description+' '+row.name+' '+f.detail);
      assert.deepEqual(line.checks.filter(id=>checks.some(check=>check.id===id)),[f.id]);
      const p=f.service_period;
      assert.deepEqual([p.start,p.end,p.contract],[fee.service_start,fee.service_end ?? null,doc.id]);
      assert.deepEqual(f.evidence.filter(ref=>ref.startsWith('payment/expense/')),[line.key]);
      assert.ok(f.evidence.includes(source.id));
      assert.ok(p.ranges.every(r=>r.refs.length && r.refs.every(ref=>facts.some(fact=>fact.id===ref))));
      assert.ok(p.ranges.some(r=>r.kind===(i?'validity':'service') && r.start===(i?null:'2026-11-01') &&
        r.end==='2027-10-31' && r.refs.includes(source.id)));
      if(!i) assert.ok(p.ranges.some(r=>r.kind==='validity' && r.start==='2026-10-01' && r.end==='2027-10-31'));
      for(const r of p.ranges) {
        const actual=Object.fromEntries(Object.entries(r).filter(([key])=>['days_before','days_after'].includes(key)));
        assert.deepEqual(actual,expectedOffsets(fee,r.kind),fee.description+' '+r.kind+' inclusive calendar-day offsets');
      }
      for(const ref of f.evidence.filter(ref=>/^d\d+\//.test(ref))) assert.equal(ref.split('/')[0],doc.id,'unrelated contract in F10');
      assert.equal(p.holds.length>0,f.status==='missing');
      assert.ok(p.holds.every(h=>h.reason && h.refs.length && h.refs.every(ref=>f.evidence.includes(ref))));
      selected.push({f,line,fee,row,doc,source});
    }
  }
  return selected;
}

const cardFor=id=>'#chat-inspection [data-chat-finding="'+id+'"]';
async function selectFee(ctx,item) {
  const {click,fill}=controls(ctx),{f,line,row}=item;
  const scope='#chat-inspection select[aria-label="质检范围"]';
  await fill(scope,line.key);
  const branch='#chat-inspection [data-expense-key="'+line.key+'"]';
  await ctx.wait(q(branch)+'?.open && '+q('#payment-sheet')+'.dataset.payrow==='+js(line.key.split('/')[2]),'active recipient and fee');
  assert.ok((await ctx.evaluate(q(branch+' > summary')+'.innerText')).includes(row.name));
  assert.equal(await ctx.evaluate('document.querySelectorAll("#chat-inspection [data-expense-key]").length'),1);
  await click(branch+' [data-expense-rule="'+f.id+'"]');
  const card=cardFor(f.id);
  await ctx.wait(q(card)+'?.open && '+q(card+' .finding-detail')+'?.getClientRects().length','expanded F10 on '+line.key);
  assert.ok((await ctx.evaluate(q(card+' > summary')+'.innerText')).includes(severity[f.status]));
  const text=await ctx.evaluate(q(card)+'.innerText');
  for(const value of [line.description,item.fee.service_start,item.fee.service_end].filter(Boolean)) assert.ok(text.includes(value),text);
  const panel=card+' [aria-label="服务期间对照"]';
  const dates=await ctx.evaluate('(()=>{const result=[];for(const row of '+q(panel+' table')+'.tBodies[0].rows){'+
    'if(row.querySelector("th")) result.push({dates:[...row.cells].map(c=>c.querySelector("time")?.dateTime || c.innerText.trim()),text:row.innerText});'+
    'else result.at(-1).text+=" "+row.innerText;}return result;})()');
  const expected=[['本项申报',item.fee.service_start || '未填',item.fee.service_end || '未填'],...f.service_period.ranges.map(r=>
    [r.kind==='service'?'合同服务期':'合同有效期',r.start || '待核',r.end || '待核'])];
  assert.deepEqual(dates.map(r=>r.dates),expected,'accessible comparison table is specific to this fee');
  for(const [i,r] of f.service_period.ranges.entries()) {
    const {days_before,days_after}=expectedOffsets(item.fee,r.kind);
    const hints=[];
    if(days_before) hints.push('申报起日早'+days_before+'天');
    if(days_after) hints.push('申报止日晚'+days_after+'天');
    const visible=dates[i+1].text.replace(/\s+/gu,'').match(/申报(?:起日早|止日晚)\d+天/gu) || [];
    assert.deepEqual(visible,hints,item.line.description+' · '+expected[i+1][0]+' 的可见越界天数');
  }
  if(!item.fee.service_start || !item.fee.service_end) {
    const absent=item.fee.service_start?'止日':'起日';
    assert.ok((await ctx.evaluate(q(panel+' [aria-label="待核事项"]')+'.innerText')).includes('缺少服务'+absent),'specific missing service date');
  }
  assert.ok((await ctx.evaluate(q(panel)+'.innerText')).includes(item.doc.name));
  for(const hold of f.service_period.holds) assert.ok(text.includes(hold.reason));
  const excerpts=await ctx.evaluate(q(panel)+'.querySelectorAll(\'[aria-label="待核事项"] details\').length');
  assert.equal(excerpts,f.service_period.holds.filter(h=>h.lines?.length).length,'only held printed clauses have excerpts');
  return card;
}

async function located(ctx,item,rev) {
  const {source,doc}=item, row='#page-content .located[data-fact="'+source.id+'"]';
  await ctx.wait(q('#page-dialog')+'?.open && '+q(row)+'?.getClientRects().length && '+q('#page-content img.page-image')+'?.naturalWidth>0','opened original '+source.quote);
  assert.equal(await ctx.evaluate(q('#reader-revision')+'.textContent'),'R'+rev);
  assert.ok((await ctx.evaluate(q('#page-title')+'.textContent')).includes(doc.name));
  assert.equal(await ctx.evaluate(q(row+' blockquote')+'.textContent'),source.quote);
  assert.equal(await ctx.evaluate('document.querySelectorAll("#page-content .source-plane svg rect").length'),source.source_line.rects.length);
}

async function captureFee(ctx,item,width,name) {
  const sheet='#payment-sheet .batch-sheet-head';
  if(width===1440) {
    await controls(ctx).click(sheet+' summary');
    const declared=await ctx.evaluate(q(sheet)+'.innerText');
    for(const value of [item.fee.service_start,item.fee.service_end]) assert.ok(declared.includes(value),declared);
  }
  await inspect(ctx,width,cardFor(item.f.id)+' [aria-label="服务期间对照"]',name);
  if(width===1440) await controls(ctx).click(sheet+' summary');
}

async function review(ctx,item,rev,team) {
  const {click,fill}=controls(ctx),{f,source}=item;
  await click(cardFor(f.id)+' [data-review-finding="'+f.id+'"]');
  const choice='#finding-source-choice',option=choice+' option[data-source-ref="'+source.id+'"]';
  await ctx.wait(q(option)+' && !'+q(option)+'.disabled','contract date available for financial review');
  const choices=await ctx.evaluate('[...'+q(choice)+'.options].filter(o=>o.dataset.sourceRef).map(o=>o.dataset.sourceRef)');
  assert.ok(choices.every(ref=>ref.startsWith(item.doc.id+'/p')),'the reviewer can cite only this fee’s contract');
  await fill(choice,await ctx.evaluate(q(option)+'.value'));
  assert.equal(await ctx.evaluate(q('#finding-review-sources blockquote')+'.textContent'),source.quote);
  if(!team) await fill('#finding-reviewer',reviewer);
  await fill('#finding-note',notes[rev]);
  await click('#finding-review-save');
  await ctx.wait('!'+q('#finding-review-dialog')+'.open && state.bundle?.review_log.states['+js(f.id)+']?.action==="review"','financial disposition saved');
}

async function waitForDownload(path) {
  for(let i=0;i<150;i++) {
    try { return await readFile(path); }
    catch(e) { if(e.code!=='ENOENT') throw e; }
    await delay(100);
  }
  throw Error('Missing Chrome download '+path);
}

async function checkReport(ctx,bundle,items,width) {
  const {click}=controls(ctx),modal='#quality-report-dialog',reader=modal+' article';
  await click('#chat-inspection [data-open-payment-report]');
  await ctx.wait(q(reader)+'?.dataset.paymentReport==='+js(bundle.sha256),'issued R'+bundle.rev+' report');
  assert.equal(await ctx.evaluate(q(reader)+'.dataset.version'),String(bundle.rev));
  for(const {f,line,source} of items) {
    const rule=reader+' .report-rule[data-rule="'+f.id+'"]';
    await click(rule+' > summary');
    const body=await ctx.evaluate(q(rule)+'.innerText');
    for(const s of [f.title,severity[f.status],f.detail,source.quote]) assert.ok(body.includes(s),'report '+f.id+' omits '+s);
    assert.equal(await ctx.evaluate(q(rule+' [data-report-finding]')+'.dataset.reportExpense'),line.key);
    const links=await ctx.evaluate('[...'+q(rule)+'.querySelectorAll(".report-proof")].map(p=>[p.querySelector("blockquote")?.textContent,p.querySelector("a").href])');
    const url=new URL(links.find(([quote])=>quote===source.quote)[1]);
    assert.deepEqual([url.searchParams.get('rev'),url.searchParams.get('review_finding'),url.searchParams.get('review_ref')],
      [String(bundle.rev),f.id,source.id]);
    assert.ok(!body.includes('2030.12.31'),'report cited another contract');
    if(line===items[1].line) await inspect(ctx,width,rule,'report-R'+bundle.rev);
  }
  await click(modal+' [download]');
  const filename='fish-audit-'+bundle.report.case_id.slice(0,10)+'-R'+bundle.rev+'.md';
  const markdown=(await waitForDownload(join(process.env.AUDIT_UI_SHOTS,filename))).toString();
  assert.ok(markdown.includes(bundle.sha256));
  for(const {f,source} of items) {
    const section=markdown.split('### '+f.id+' · ')[1]?.split('\n### ')[0];
    assert.ok(section?.includes(f.detail) && section.includes(source.quote),'downloaded Markdown for '+f.id);
  }
  await click(modal+' [aria-label="关闭付款审核报告"]');
}

async function history(ctx,bundle,item) {
  const {click}=controls(ctx),rev=bundle.rev;
  await selectPaperView(ctx,'reviewlog');
  const entry='.review-entries [data-review-entry-finding="'+item.f.id+'"]';
  await ctx.wait(q(entry)+'?.innerText.includes('+js(notes[rev])+') && !'+q('.history-tools button')+'.disabled',
    'loaded R'+rev+' review note on its own expense');
  const historyText=await ctx.evaluate(q('.review-entries')+'.innerText');
  assert.ok(historyText.includes(reviewer) && !historyText.includes(notes[3-rev]));
  assert.equal(historyText.includes(returnNote),rev===2);
  await click(entry+' .review-source-receipt > summary');
  const receipt=entry+' [data-review-source="'+item.source.id+'"]';
  assert.equal(await ctx.evaluate(q(receipt+' blockquote')+'.innerText'),item.source.quote);
  await ctx.evaluate(q(receipt+' a')+'.focus()');
  assert.ok(await ctx.evaluate('document.activeElement==='+q(receipt+' a')),'keyboard-accessible receipt link');
  await browserInput(ctx).key('Enter');
  await located(ctx,item,rev);
  await click('#page-dialog [aria-label="关闭原件"]');
  await selectPaperView(ctx,'reviewlog');
  await click('[data-review-bundle="'+rev+'"]');
  const path=join(process.env.AUDIT_UI_SHOTS,'fish-audit-'+bundle.report.case_id.slice(0,10)+'-R'+rev+'.zip');
  await waitForDownload(path);
  const python=process.env.AUDIT_PYTHON || 'server/.venv/bin/python';
  const result=execFileSync(python,['-B','server/verify.py','--rules',path],{encoding:'utf8'});
  assert.ok(result.includes('规则复算一致') && result.includes(bundle.report.case_id+' R'+rev),result);
  execFileSync(python,['-B','frontend/tests/service-period-archive.py',path,bundle.sha256,notes[rev],returnNote],{stdio:'inherit'});
  console.log('PASS · R'+rev+' 历史、合同原行与下载包：'+result.trim().split('\n').join(' '));
}

export async function inNewTab(ctx,open,check) {
  const pages=async()=>(await ctx.call('Target.getTargets')).targetInfos.filter(t=>t.type==='page');
  const existing=new Set((await pages()).map(t=>t.targetId));
  const created=await open();
  let targetId=created?.targetId;
  for(let n=0;!targetId && n<80;n++) {
    targetId=(await pages()).find(t=>!existing.has(t.targetId))?.targetId;
    if(!targetId) await delay(50);
  }
  assert.ok(targetId && !existing.has(targetId),'opened a distinct Chrome tab');
  try {
    const {sessionId}=await ctx.call('Target.attachToTarget',{targetId,flatten:true});
    const tab={call:(method,params)=>ctx.call(method,params,sessionId),
      evaluate:expr=>ctx.evaluate(expr,sessionId),wait:(expr,label,ms)=>ctx.wait(expr,label,ms,sessionId)};
    await tab.call('Runtime.enable');
    await check(tab);
  } finally {
    await ctx.call('Target.closeTarget',{targetId});
  }
}

async function checkPeriodLinks(ctx,{id,workspace,f,doc,source,cardLink}) {
  const {click}=controls(ctx),rule='#quality-report-dialog .report-rule[data-rule="'+f.id+'"]';
  const copied=new URL(await ctx.evaluate(q(cardLink)+'.href'));
  await click('#chat-inspection [data-open-payment-report]');
  await click(rule+' > summary');
  const reportLink=rule+' .report-proof a[href*="period_finding="]';
  await ctx.wait(q(reportLink)+'?.parentElement.querySelector("blockquote")?.innerText==='+js(source.quote),'report cites the held printed clause');
  const reportUrl=new URL(await ctx.evaluate(q(reportLink)+'.href'));
  const url=workspace?reportUrl:copied;
  assert.equal(url.origin,ctx.root);
  assert.equal(url.pathname,(workspace?'/w/'+workspace:'')+'/workpaper/'+id);
  for(const [key,val] of Object.entries({rev:'1',payrow:'1',period_finding:f.id,walktab:'report',walkdoc:doc.id,
    walkpage:String(source.page),walkline:String(source.line)})) assert.equal(url.searchParams.get(key),val,'actual workpaper link '+key);
  const open=workspace?()=>click(reportLink):()=>ctx.call('Target.createTarget',{url:copied.href});
  await inNewTab(ctx,open,async tab=>{
    const selected='#page-content .located';
    await tab.wait(q('#page-dialog')+'?.open && '+q(selected+' blockquote')+'?.innerText==='+js(source.quote)+' && '+
      q('#page-content img.page-image')+'?.naturalWidth>0','fresh /workpaper tab restores the held PDF line');
    assert.equal(await tab.evaluate(q('#reader-revision')+'.innerText'),'R1');
    assert.equal(await tab.evaluate(q('#page-content .page-view')+'.dataset.doc'),doc.id);
    assert.ok((await tab.evaluate(q('#page-title')+'.innerText')).includes('第 '+source.page+' 页'));
    assert.ok((await tab.evaluate(q(selected)+'.innerText')).includes('第 '+source.line+' 行'),'selected physical line in the reader');
    assert.equal(await tab.evaluate(q('#payment-sheet')+'.dataset.payrow'),'1');
  });
  const wrong=new URL(url);wrong.searchParams.set('payrow','2');
  await inNewTab(ctx,()=>ctx.call('Target.createTarget',{url:wrong.href}),async tab=>{
    const rejected='(()=>{if(document.querySelector("#page-dialog")?.open) return false;'+
      'if([400,403,404,409].includes(performance.getEntriesByType("navigation")[0]?.responseStatus)) return true;'+
      'return [...document.querySelectorAll(".payment-row-message,[role=alert]")].some(el=>el.getClientRects().length && '+
      '/未引用|不属于|不一致|无法定位|不符|不在|无效|未找到/.test(el.innerText));})()';
    await tab.wait(rejected,'foreign payee explicitly denied the original contract line');
    assert.ok(!await tab.evaluate(q('#page-content .located')+'?.innerText.includes('+js(source.quote)+')'));
  });
  await click('#quality-report-dialog [aria-label="关闭付款审核报告"]');
  console.log('PASS · '+(workspace?'报告中的真实链接':'复制的原行链接')+'在新标签页恢复原版、原页和原行，错绑第二收款行被拒绝。');
}

async function checkRenewal(ctx,fixture) {
  const {click}=controls(ctx),{renewal,workspace}=fixture;
  const id=await submitPayment(ctx,{...renewal,workspace});
  await ctx.call('Page.navigate',{url:ctx.root+(workspace?'/w/'+workspace:'')+'/workpaper/'+id});
  await ctx.wait('state.detail?.id==='+js(id)+' && (state.bundle?.rev===1 || state.detail.status==="failed")','issued automatic renewal case',90000);
  assert.equal(await ctx.evaluate('state.detail.status'),'ready',await ctx.evaluate('state.detail.error'));
  const bundle=await ctx.evaluate('state.bundle'),{graph,findings}=bundle.report;
  const checks=findings.filter(f=>f.rule==='F10'),row=renewal.request.recipients[0];
  assert.equal(checks.length,3);
  const [line,endOnly]=bundle.expense_review.groups[0].lines;
  const f=checks.find(f=>f.service_period.expense===line.key),period=f.service_period;
  const doc=graph.documents.find(d=>d.name==='设备采购合同.pdf');
  assert.equal(period.contract,doc.id);
  assert.equal(f.status,'missing','automatic renewal requires review even when both declared dates are covered');
  const quote='期满则自动续期';
  const source={doc:doc.id,page:1,line:renewal.line,quote};
  assert.deepEqual(period.holds.flatMap(h=>h.lines || []),[source]);
  const foreign=checks.find(check=>check.service_period.expense===bundle.expense_review.groups[1].lines[0].key);
  assert.ok(foreign && foreign.service_period.contract!==doc.id,'the second payee is real and has a separate contract');
  const incomplete=checks.find(f=>f.service_period.expense===endOnly.key);
  assert.equal(incomplete.status,'missing');
  await selectFee(ctx,{f:incomplete,line:endOnly,fee:row.expenses[1],row,doc});
  const card=await selectFee(ctx,{f,line,fee:row.expenses[0],row,doc});
  const proof=card+' [aria-label="待核事项"] details';
  await click(proof+' > summary');
  await ctx.wait(q(proof+' blockquote')+'?.innerText==='+js(quote),'expanded pending renewal quote');
  const link=proof+' a';
  assert.ok((await ctx.evaluate(q(link)+'.innerText')).includes('第 '+renewal.line+' 行'));
  await inspect(ctx,1440,proof,'automatic-renewal');
  await checkPeriodLinks(ctx,{id,workspace,f,doc,source,cardLink:link});
  await click(link);
  await ctx.wait(q('#page-dialog')+'.open && '+q('#page-content img.page-image')+'?.naturalWidth>0','opened renewal contract page');
  assert.equal(await ctx.evaluate(q('#reader-revision')+'.textContent'),'R1');
  assert.ok((await ctx.evaluate(q('#page-title')+'.textContent')).includes(doc.name));
  await size(ctx,390);
  try {
    await ctx.wait(q('#page-content .located blockquote')+'?.innerText==='+js(quote),'automatic renewal printed row '+renewal.line+' in '+doc.name);
  } catch(error) {
    await inspect(ctx,390,'#page-dialog','automatic-renewal-unlocated');
    throw error;
  }
  await inspect(ctx,390,'#page-content .located','automatic-renewal-original');
  console.log('PASS · 独立四份原件，含首尾的安装费因“'+quote+'”待补证，定位合同第 1 页第 '+renewal.line+' 行。');
}

async function checkItemized(ctx,fixture) {
  const {call,evaluate,wait,root}=ctx,{click,fill}=controls(ctx);
  const id=await submitPayment(ctx,fixture);
  const paper=root+(fixture.workspace?'/w/'+fixture.workspace:'')+'/workpaper/'+id;
  await call('Page.navigate',{url:paper});
  await wait('state.detail?.id==='+js(id)+' && (state.bundle?.rev===1 || state.detail.status==="failed")','first issued browser payment',90000);
  assert.equal(await evaluate('state.detail.status'),'ready',await evaluate('state.detail.error'));
  const bundle1=await evaluate('state.bundle'),items1=issued(bundle1,fixture.request);
  console.log('PASS · 网页提交七份原件及五条服务期，R1 包含首尾、越界与缺端结论');
  const [boundary,late,early,missing,other]=items1;
  const parent=bundle1.expense_review.expense_lines.find(line=>line.allocations.some(a=>a.key===late.line.key));
  await click('#payment-row-nav [data-expense-tab="'+parent.number+'"]');
  for(const item of [boundary,early,missing,other,late]) {
    const card=await selectFee(ctx,item);
    if(item===early) await captureFee(ctx,item,1440,'service-start-early');
    if(item===other || item===late) {
      await click(card+' [aria-label="服务期间对照"] [data-original-ref="'+item.source.id+'"]');
      await located(ctx,item,1);
      await click('#page-dialog [aria-label="关闭原件"]');
    }
  }
  await captureFee(ctx,late,1440,'installation-risk');
  await review(ctx,late,1,fixture.workspace);
  await checkReport(ctx,bundle1,items1,1440);
  await selectPaperView(ctx,'activity');
  await click('[data-trace-rerun]');
  await wait('state.bundle?.rev===2 || state.detail?.status==="failed"','retained R1 and issued R2',90000);
  assert.equal(await evaluate('state.detail.rev'),2,await evaluate('state.detail.error'));
  await selectPaperView(ctx,'report');
  const bundle2=await evaluate('state.bundle'),items2=issued(bundle2,fixture.request);
  assert.deepEqual([bundle1.rev,bundle2.rev],[1,2]);
  assert.ok(!bundle2.review_log.entries.some(e=>e.note===notes[1]),'R1 disposition is revision-specific');
  await size(ctx,390);
  await click('#payment-chat-open');
  await selectFee(ctx,items2[4]);
  await inspect(ctx,390,cardFor(items2[4].f.id)+' [aria-label="服务期间对照"]','second-installation-missing');
  await selectFee(ctx,items2[2]);
  await captureFee(ctx,items2[2],390,'service-start-early');
  const risk=items2[1],card=await selectFee(ctx,risk);
  await captureFee(ctx,risk,390,'installation-risk');
  await click(card+' [aria-label="服务期间对照"] [data-original-ref="'+risk.source.id+'"]');
  await located(ctx,risk,2);
  await inspect(ctx,390,'#page-content .located','contract-date-original');
  await click('#page-dialog [aria-label="关闭原件"]');
  await review(ctx,risk,2,fixture.workspace);
  await checkReport(ctx,bundle2,items2,390);
  if(await evaluate(q('#payment-chat-drawer')+'.open')) await click('#chat-dismiss');
  await size(ctx,1440);
  await click('#payment-outcome .payment-return');
  await wait(q('#review-dialog')+'.open && '+q('#review-decision input[value=return]')+'.checked','return decision selected');
  if(!fixture.workspace) await fill('#reviewer',reviewer);
  await fill('#review-note',returnNote);
  await click('#submit-review');
  await wait(q('.payment-final-status')+'?.dataset.decision==="return"','signed R2 return');
  for(const [bundle,item] of [[bundle1,late],[bundle2,risk]]) {
    await selectPaperView(ctx,'activity');
    await fill('#version',String(bundle.rev));
    await wait('state.bundle?.rev==='+bundle.rev+' && state.bundle.sha256==='+js(bundle.sha256),'selected historical issue R'+bundle.rev);
    await history(ctx,bundle,item);
  }
  console.log('PASS · 起日早 1 天、止日晚 1 天及缺端提示，桌面和手机均通过 aXe。');
}

export async function checkServicePeriod(ctx,fixture) {
  assert.ok(process.env.AUDIT_AXE_FILE,'set AUDIT_AXE_FILE to the local axe.min.js for this regression');
  const output=process.env.AUDIT_UI_SHOTS?resolve(process.env.AUDIT_UI_SHOTS):await mkdtemp(join(tmpdir(),'fish-service-period-'));
  await mkdir(output,{recursive:true});
  process.env.AUDIT_UI_SHOTS=output;
  await ctx.call('Browser.setDownloadBehavior',{behavior:'allow',downloadPath:output});
  const errors=[];
  for(const scenario of [checkItemized,checkRenewal]) {
    try {await scenario(ctx,fixture);}
    catch(error) {errors.push(error);console.error(error.message);}
  }
  if(errors.length) throw new AggregateError(errors,'CK006 browser regression failed');
  console.log('PASS · CK006 '+(fixture.workspace?'企业员工提单、财务退回':'本机提单、财务退回')+
    '。axe-core '+await ctx.evaluate('axe.version')+'，1440×950 和 390×844 均通过。'+output);
}
