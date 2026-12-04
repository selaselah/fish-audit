import assert from 'node:assert/strict';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {controls,submitPayment} from './payment-service-period.mjs';
import {inspect,openPageTools,size} from './review-screen.mjs';

const js=JSON.stringify,q=selector=>'document.querySelector('+js(selector)+')';
export async function checkReturnPoints(ctx,fixture) {
  const {root,call,evaluate,wait}=ctx,{click,fill}=controls(ctx),wid=fixture.workspace;
  const scanned=fixture.replyLeaf?'d04':'d03',submittedChoice=fixture.replyLeaf?'复验邮件.eml 第 3 项':'本次上传';
  const prefix=wid?'/w/'+wid:'',paper=id=>root+prefix+'/workpaper/'+id;
  const dlg='#receipt-mark-dialog',form='#review-dialog',fee='payment/expense/1/2';
  if(process.env.AUDIT_UI_SHOTS) await mkdir(process.env.AUDIT_UI_SHOTS,{recursive:true});
  async function login(role) {
    if(!wid) return;
    await evaluate('post("/api/auth/login",'+js({login:'expense-'+role,password:'synthetic-expenses-17'})+')');
    await evaluate('Team.load()');
  }
  async function openFee(id) {
    await call('Page.navigate',{url:paper(id)+'?'+new URLSearchParams({rev:1,payrow:1,quality_fee:fee,quality_tab:'rules'})});
    await wait('state.bundle?.rev===1 && state.detail?.id==='+js(id),'issued version',90000);
    const finding=await evaluate('state.bundle.report.findings.find(f=>f.rule==="F14" && f.fee_acceptance.expense==='+js(fee)+').id');
    const card='#chat-inspection [data-chat-finding="'+finding+'"]';
    await wait(q(card)+'?.getClientRects().length','expense-specific finding');
    if(!await evaluate(q(card)+'.open')) await click(card+' > summary');
    return card;
  }
  async function printed(phrase,note) {
    const sel='#receipt-printed-location';
    await wait(q(sel)+'?.getClientRects().length','printed row selector');
    await evaluate('(()=>{const s='+q(sel)+';s.value=[...s.options].find(o=>o.textContent.includes('+js(phrase)+')).value;s.dispatchEvent(new Event("change"));})()');
    await fill('#receipt-mark-note',note);await click('[data-mark-save]');
    await wait(q(dlg+' .receipt-mark-form p')+'?.textContent==='+js(note)+' && '+q(dlg+' [data-receipt-mark]')+'?.getClientRects().length','saved '+phrase);
    return Number(await evaluate(q(dlg+' [data-receipt-mark]')+'.dataset.receiptMark'));
  }
  async function scan(region) {
    await wait(q(dlg+'[open] .receipt-mark-paper img')+'?.naturalWidth','physical scan loaded');
    await click(dlg+' [data-select-region]');
    await evaluate('('+function(values) {
      const surface=document.querySelector('.receipt-mark-paper');
      let x=5000,y=5000;
      const key=(key,shiftKey=false)=>surface.dispatchEvent(new KeyboardEvent('keydown',{key,shiftKey,bubbles:true}));
      function move(diff,negative,positive) {
        const k=diff<0?negative:positive,n=Math.abs(diff);
        for(let i=0;i<Math.floor(n/1000);i++) key(k,true);
        for(let i=0;i<n%1000/100;i++) key(k);
      }
      for(const [nx,ny] of [[values[0],values[1]],[values[2],values[3]]]) {
        move(nx-x,'ArrowLeft','ArrowRight');move(ny-y,'ArrowUp','ArrowDown');key('Enter');x=nx;y=ny;
      }
    }.toString()+')('+js(region)+')');
    await wait(q(dlg+' .receipt-mark-paper')+'?.dataset.region==='+js(region.join(',')),'exact hand-marked area');
  }
  const id=await submitPayment(ctx,{...fixture,localEmployee:!wid}),card=await openFee(id);
  if(process.argv.includes('--transcript')) {
    const {checkPrintedTranscript}=await import('./payment-transcript.mjs');
    await checkPrintedTranscript(ctx);await openFee(id);
  }
  await click(card+' [data-receipt-reader]');
  const quantity=await printed('历史项目空间迁移','请提交 12 个迁移项目的实际交付清单。');
  await click('[data-mark-next]');const date=await printed('验收日期','核过验收日期，本次无需员工另行说明。');
  await click('[data-mark-next]');const signer=await printed('验收人','请说明验收人是否实际签收，并提供相应凭证。');
  await click('[data-mark-return]');
  const choice=seq=>form+' .return-mark-choice input[value="'+seq+'"]';
  await wait(q(choice(quantity))+'?.getClientRects().length && '+q(choice(signer))+'.checked','draft lists the same fee observations');
  assert.equal(await evaluate(q(choice(date))+'.checked'),false);
  await click(choice(signer));await click(choice(quantity));await click(choice(signer));
  assert.deepEqual(await evaluate('state.review.returnTarget.entries'),[quantity,signer]);
  await fill('#review-note','请分别补充迁移交付清单及实际签认依据。');
  if(!wid) await fill('#reviewer','合成财务');
  await inspect(ctx,1440,'.return-mark-picker','return-multiple-regions');
  await click('#submit-review');await wait('state.detail?.decisions.some(d=>d.return_target?.observations?.length===2)','signed request for two original regions');
  await login('employee');
  const home=root+'/app#'+(wid?'w/'+wid+'/':'')+'reimbursements';
  const notice='#reimbursements [data-returned-payment="'+id+'"]';
  await call('Page.navigate',{url:home});
  await wait(q(notice)+'?.textContent.includes("请分别补充迁移交付清单")','actual signed request on the employee home');
  await size(ctx,390);await inspect(ctx,390,notice,'employee-payment-return-inbox');await size(ctx,1440);
  await click(notice);
  await wait(q('#supplement-family [data-requested-point="'+signer+'"]')+'?.getClientRects().length','employee sees both finance requests');
  assert.equal(await evaluate('state.detail.can_review'),false);
  const note=await evaluate('Promise.all([import("/assets/walkthrough-context.js"),import("/assets/walkthrough-store.js")]).then(async ([view,store])=>{const context=view.captureContext(null,'+q('#supplement-family [data-requested-point="'+signer+'"]')+');const book=await store.notebook();const saved=await book.save({id:crypto.randomUUID().replaceAll("-",""),text:"演练核对员工退回页面。",context});return view.returnUrl(saved.context,book.workspace);})');
  assert.ok(note.includes(wid?'#w/'+wid+'/case/'+id:'#employee/case/'+id),'walkthrough returns to the same employee portal and case');
  await call('Page.navigate',{url:new URL(note,root).href});
  await wait('state.detail?.id==='+js(id)+' && state.detail.can_review===false','revisit as the employee');
  const employeeBase=wid?'/api'+prefix:'/api/employee';
  assert.equal(await evaluate('fetch('+js(employeeBase+'/cases/'+id+'/reports/1')+').then(r=>r.status)'),403);
  const employeeApi=employeeBase+'/cases/'+id+'/documents/d03/pages/1?return_rev=1&return_mark=';
  assert.equal(await evaluate('fetch('+js(employeeApi+date)+').then(r=>r.status)'),404);
  for(const seq of [quantity,signer]) assert.equal(await evaluate('fetch('+js(employeeApi+seq+'&crop=1')+').then(r=>r.headers.get("content-type"))'),'image/png');
  await click('#supplement-family .panel-head button');await click('#retain-files input[value="d03"]');
  const {root:dom}=await call('DOM.getDocument'),{nodeId}=await call('DOM.querySelector',{nodeId:dom.nodeId,selector:'#upload-files'});
  await call('DOM.setFileInputFiles',{nodeId,files:[fixture.replacement]});
  const editor=seq=>'#return-expense [data-reply-entry="'+seq+'"]';
  const reply1='本次扫描件列明 9 个完成、3 个待整改。',reply2='沿用合同仅说明约定角色，尚缺验收人授权凭证。';
  async function chooseFile(seq,filename) {
    const select=editor(seq)+' select';await wait('[...'+q(select)+'.options].some(o=>o.text.includes('+js(filename)+'))','current uploaded and retained file choices');
    await evaluate('(()=>{const s='+q(select)+';s.value=[...s.options].find(o=>o.text.includes('+js(filename)+')).value;s.dispatchEvent(new Event("change",{bubbles:true}));})()');
  }
  for(const [seq,filename,note] of [[quantity,submittedChoice,reply1],[signer,'软件服务合同',reply2]]) {
    await click(editor(seq)+' > summary');await chooseFile(seq,filename);
    await fill(editor(seq)+' textarea',note);
  }
  await click('#chosen-files button');
  assert.equal(await evaluate(q(editor(quantity)+' select')+'.value'),'');
  assert.equal(await evaluate(q(editor(quantity)+' textarea')+'.value'),reply1);
  assert.match(await evaluate(q(editor(quantity)+' [role=status]')+'.textContent'),/已移除/);
  assert.equal(await evaluate(q(editor(signer)+' select')+'.value'),'retained/d02');
  await call('DOM.setFileInputFiles',{nodeId,files:[fixture.replacement]});await chooseFile(quantity,submittedChoice);
  await size(ctx,390);await inspect(ctx,390,editor(quantity),'employee-point-replies');
  await openPageTools(ctx);assert.equal(await evaluate(q('#walk-launch')+'.getClientRects().length>0'),true);await click('#page-tools-toggle');
  await size(ctx,1440);await click('#submit-files');
  await wait('(Team.route().page.startsWith("case/") && Team.route().page!=="case/'+id+'") || '+q('#upload-error')+'.textContent','employee submission');
  assert.equal(await evaluate(q('#upload-error')+'.textContent'),'');const child=await evaluate('Team.route().page.slice(5)');
  await click('#supplement-family .sent-point-replies > summary');
  await wait(q('[data-submitted-point="'+signer+'"]')+'?.textContent.includes('+js(reply2)+') && '+q('[data-submitted-point="'+quantity+'"]')+'?.textContent.includes("项目与数量")','employee can revisit both submitted replies under their original requests');
  await call('Page.navigate',{url:home});
  await wait(q('#reimbursements .claim-secondary-link')+'?.getClientRects().length','employee home after submitting the supplement');
  assert.equal(await evaluate('!!'+q(notice)),false);
  await login('auditor');await openFee(child);
  if(process.argv.includes('--transcript')) {
    const {checkScannedTranscript}=await import('./payment-transcript.mjs');
    await checkScannedTranscript(ctx,quantity);await openFee(child);
  }
  const change=await evaluate('state.bundle.report.supplement');
  assert.deepEqual(change.point_replies.map(r=>[r.entry,r.note,r.attachment.doc]),[[quantity,reply1,scanned],[signer,reply2,'d02']]);
  assert.equal(change.point_replies[0].attachment.sha256,createHash('sha256').update(await readFile(fixture.replyLeaf || fixture.replacement)).digest('hex'));
  const point=seq=>'#chat-inspection [data-followup-point="'+seq+'"]';
  await click(point(signer)+' > summary');
  await wait(q('#payment-information [data-employee-file="'+signer+'"]')+' && '+q('#payment-original')+'.dataset.reviewPage==="d02/p1"','workbench shows the employee-nominated contract');
  await click(point(signer)+' [data-point-attachment="d02"]');
  await wait(q('#page-dialog[open]')+'?.getClientRects().length','employee-linked contract opens');await click('#page-dialog [data-close]');
  const checked={};
  for(const [seq,region,note] of [[quantity,[600,3800,9000,4700],'原扫描页确有 9 个完成、3 个待整改，仍需复验。'],
      [signer,[600,6500,5500,6900],'验收栏只有排印姓名，仍待签认或授权原件。']]) {
    if(!await evaluate(q(point(seq))+'.open')) await click(point(seq)+' > summary');
    await click(point(seq)+' [data-recheck-point]');
    await wait(q(dlg+' [data-return-point="'+seq+'"]')+'?.getClientRects().length','selected original request in current review');
    if(seq===signer) await wait(q(dlg+' .receipt-parent-point')+'?.textContent.includes("软件服务合同")','review distinguishes the employee contract from the eligible acceptance scan');
    await scan(region);await fill('#receipt-mark-note',note);await click('[data-mark-save]');
    await wait(q(dlg+' [data-receipt-mark]')+'?.getClientRects().length','explicitly related new finance review');
    checked[seq]=Number(await evaluate(q(dlg+' [data-receipt-mark]')+'.dataset.receiptMark'));await click(dlg+' [data-close]');
  }
  await openFee(child);
  for(const seq of [quantity,signer]) {
    await click(point(seq)+' > summary');await wait(q(point(seq)+' [data-receipt-mark="'+checked[seq]+'"]')+'?.getClientRects().length','correct new mark survives reload');
    const entries=await evaluate('[...'+q(point(seq))+'.querySelectorAll("[data-receipt-mark]")].map(a=>Number(a.dataset.receiptMark))');
    assert.deepEqual(entries,[seq,checked[seq]]);
    await wait(q('#payment-information [data-receipt-fields="'+checked[seq]+'"]')+' && '+q('#payment-original')+'.dataset.reviewPage==='+js(scanned+'/p1'),'middle preview shows the exact rechecked original for this question');
    if(seq===quantity) await inspect(ctx,1440,point(seq),'finance-point-comparison');
  }
  await click(point(signer)+' [data-receipt-mark="'+checked[signer]+'"]');
  const original=dlg+' [data-return-point-original="'+signer+'"]';
  await wait(q(original)+'?.href.includes('+js('receipt_mark='+signer)+')','saved recheck links back to the selected signed request');
  assert.equal(await evaluate('new URL('+q(original)+'.href).pathname'),prefix+'/workpaper/'+id);
  await click(dlg+' [data-close]');
  assert.notEqual(change.expense_followup.status,'ok');
  if(fixture.replyLeaf) {
    const url=root+'/api'+prefix+'/cases/'+child+'/reports/1/bundle';
    const {cookies}=await call('Network.getCookies',{urls:[url]});
    const response=await fetch(url,{headers:{Cookie:cookies.map(c=>c.name+'='+c.value).join('; ')}});
    assert.equal(response.status,200);
    const archive=join(process.env.AUDIT_UI_SHOTS || ctx.scratch,'payment-mail-point-replies.zip');
    await writeFile(archive,Buffer.from(await response.arrayBuffer()));
    const replay=execFileSync(process.env.AUDIT_PYTHON || 'server/.venv/bin/python',['server/verify.py','--rules',archive],{encoding:'utf8'});
    assert.ok(replay.includes('规则复算一致') && replay.includes(child+' R1'));
  }
  console.log('两处签收退回、员工逐项选文件、财务独立复查与历史回访通过 · '+(wid?'企业':'本机'));
}
