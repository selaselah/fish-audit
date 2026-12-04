import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {browserInput,inspect,size} from './review-screen.mjs';

const q=selector=>'document.querySelector('+JSON.stringify(selector)+')';
const request='请核对现场耗材分摊金额，并补交实施组签认的分摊单。';
const answer='按实施组签认的分摊单更正为 19.52 元，车票另行报销。';

export async function checkClaimFollowup(ctx,{id,base,employee,finance,signed,allocation}) {
  const {evaluate,wait,call}=ctx;
  const click=selector=>browserInput(ctx).click(q(selector));
  const priorVersion=Number(await evaluate(q('#reimbursements')+'.dataset.version'));
  await size(ctx,1440);
  await click('.claim-original button[data-ref$="/d03"]');
  await wait(q('.sheet-controls select')+'?.options.length===2','original workbook loaded');
  await evaluate('(()=>{const s=document.querySelector(".sheet-controls select");s.value="2";s.dispatchEvent(new Event("change"));})()');
  await wait(q('.sheet-grid [data-cell=C7]')+'?.isConnected','cost allocation cell on the second sheet');
  await click('.sheet-grid [data-cell=C7]');
  await wait(q('.sheet-details')+'?.textContent.includes("36.0400") && '+q('.sheet-reading-head button')+'?.getClientRects().length','cite the loaded saved value');
  await click('.sheet-reading-head button');
  assert.equal(await evaluate(q('#claim-decision [name=line]')+'.value'),'2');
  await evaluate(q('#claim-decision [name=note]')+'.value='+JSON.stringify(request));
  await click('#claim-decision [value=return]');
  await wait(q('#reimbursements .claim-status')+'?.textContent==="待补件" || '+q('#claim-decision .claim-error')+'?.textContent','finance return received');
  assert.equal(await evaluate(q('#reimbursements .claim-status')+'.textContent'),'待补件',await evaluate(q('#claim-decision .claim-error')+'?.textContent'));

  await employee();
  await wait(q('.claim-row[href]')+'?.textContent.includes("待补件")','returned claim in own ledger');
  assert.match(await evaluate(q('.claim-row .claim-return-excerpt')+'.textContent'),/费用 2 · 耗材.*核对现场耗材分摊金额/);
  await click('.claim-row[href]');await wait(q('.claim-return-notice p')+'?.textContent==='+JSON.stringify(request),'exact finance question');
  assert.match(await evaluate(q('.claim-progress')+'.textContent'),/财务已退回.*待员工补件/);
  assert.equal(await evaluate(q('.claim-line-tabs [aria-selected=true]')+'.textContent'),'费用 2');
  await wait(q('.sheet-details strong')+'?.textContent.includes("现场明细 · C7")','ledger opens directly to the signed cell');
  await size(ctx,390);
  assert.ok(await evaluate(q('.claim-return-notice')+'.getBoundingClientRect().top<'+q('.claim-reading')+'.getBoundingClientRect().top'),'employee sees the request before the long attachment list');
  await click('.claim-return-notice a');await wait(q('.claim-form-return a')+'?.isConnected','question alongside employee draft');
  const oldUrl=await evaluate(q('.claim-form-return a')+'.href');
  const at=new URLSearchParams(oldUrl.split('?')[1]);
  assert.equal(at.get('v'),String(priorVersion));assert.equal(at.get('row'),'2');assert.equal(at.get('sheet'),'2');assert.equal(at.get('cell'),'C7');
  assert.equal(await evaluate(q('.claim-form-return a')+'.target'),'_blank');
  assert.match(await evaluate(q('.claim-form-return a')+'.textContent'),/现场账簿.xlsx.*现场明细!C7/);
  const returned='.claim-edit-row[data-previous-line="2"]';
  const amount=returned+' [name=amount]';
  await evaluate(q(amount)+'.value="19.52";'+q(amount)+'.dispatchEvent(new Event("input",{bubbles:true}));');
  await evaluate(q('#claim-form [name=note]')+'.value='+JSON.stringify(answer));
  await click(returned+' > button');
  const undo='[...document.querySelectorAll(".claim-form-return button")].find(b=>b.textContent==="恢复这条费用")';
  await browserInput(ctx).click(undo);
  assert.equal(await evaluate(q(amount)+'.value'),'19.52');
  await evaluate(`(()=>{
    const picker=document.querySelector('.claim-form-return [type=file]'),files=new DataTransfer();
    const used=document.querySelectorAll('.claim-edit-row[data-previous-line="2"] input:checked').length;
    for(let i=0;i<13-used;i++) files.items.add(new File(['demo'],'额外'+i+'.pdf'));
    picker.files=files.files;picker.dispatchEvent(new Event('change',{bubbles:true}));
  })()`);
  assert.match(await evaluate(q('.claim-attach-status')+'.textContent'),/每条费用最多关联 12 份/);
  // A return-specific file picker must not associate the upload with another expense.
  await evaluate(`(()=>{
    const picker=document.querySelector('.claim-form-return [type=file]'),files=new DataTransfer();
    for (const [name,data] of ${JSON.stringify([['实施组分摊确认.pdf',allocation],['复验签收副本.pdf',signed]])}) {
      files.items.add(new File([Uint8Array.from(atob(data),c=>c.charCodeAt(0))],name,{type:'application/pdf'}));
    }
    picker.files=files.files;picker.dispatchEvent(new Event('change',{bubbles:true}));
  })()`);
  for(const number of [1,2]) {
    const rows=await evaluate('[...'+q('.claim-edit-row[data-previous-line="'+number+'"]')+'.querySelectorAll("label:has(input:checked) span")].map(e=>e.textContent)');
    assert.equal(rows.includes('实施组分摊确认.pdf'),number===2);
    assert.equal(rows.includes('复验签收副本.pdf'),number===2);
  }
  assert.match(await evaluate(q('.claim-attach-status')+'.textContent'),/本行已补传 实施组分摊确认.pdf、复验签收副本.pdf/);
  await click('.claim-edit-row[data-previous-line="1"] > button');
  assert.equal(await evaluate(q('.claim-index')+'.textContent'),'1');
  assert.match(await evaluate(q('.claim-total')+'.textContent'),/19.52/);
  for(const width of [320,390,768,1024,1440]) await size(ctx,width);
  await inspect(ctx,1440,'.claim-form-return','claim-correction-form','start');
  await click('#claim-form [type=submit]');
  await wait(q('#reimbursements .claim-status')+'?.textContent==="待审核" && '+q('.claim-comparison')+'?.dataset.scope==="expense"','employee sees the linked resubmission');
  assert.match(await evaluate(q('.claim-follow-scope')+'.textContent'),/原费用 2 → 本次费用 1 · 耗材.*18.02.*19.52/);

  await call('Page.navigate',{url:oldUrl});
  await wait(q('#reimbursements')+'.dataset.version==='+JSON.stringify(String(priorVersion))+' && '+q('.sheet-details strong')+'?.textContent.includes("现场明细 · C7")','original return still opens at its old expense and cell');
  assert.equal(await evaluate(q('.claim-line-tabs [aria-selected=true]')+'.textContent'),'费用 2');
  assert.match(await evaluate(q('.sheet-details')+'.textContent'),/36\.0400/);
  assert.match(await evaluate(q('.claim-progress')+'.textContent'),/财务已退回.*员工已重新提交/);

  await finance();await call('Page.navigate',{url:base('reimbursement-review/'+id)});
  await wait(q('.claim-comparison[open] [data-file-change=uploaded]')+'?.textContent.includes("实施组分摊确认.pdf") && '+q('.visual-reader img')+'?.naturalWidth>0','finance opens at new allocation evidence');
  assert.match(await evaluate(q('.visual-reader img')+'.alt'),/实施组分摊确认.pdf/);
  assert.match(await evaluate(q('.claim-follow-request')+'.textContent'),/财务退回.*现场账簿.xlsx/);
  assert.match(await evaluate(q('.claim-follow-answer')+'.textContent'),/员工补交.*19.52 元/);
  assert.match(await evaluate(q('[data-file-change=same_bytes]')+'.textContent'),/与既有文件同内容.*复验签收副本.pdf/);
  const selectedDownload=await evaluate(q('.claim-original:has(button[aria-pressed=true]) a')+'.href');
  const verified=await evaluate(`(async()=>{
    const response=await fetch(${JSON.stringify(selectedDownload)});
    const digest=await crypto.subtle.digest('SHA-256',await response.arrayBuffer());
    return [response.status,response.headers.get('X-Original-SHA256'),[...new Uint8Array(digest)].map(b=>b.toString(16).padStart(2,'0')).join('')];
  })()`);
  const independent=createHash('sha256').update(Buffer.from(allocation,'base64')).digest('hex');
  assert.deepEqual(verified,[200,independent,independent]);
  assert.equal(await evaluate('document.querySelectorAll(".claim-comparison .claim-digest").length'),2);
  for(const width of [320,390,768,1024,1440]) await size(ctx,width);
  assert.ok(await evaluate(q('.claim-support-list')+'.clientHeight<'+q('.claim-support-list')+'.scrollHeight'));
  await click('[data-file-change=same_bytes] button');
  await wait(q('.visual-reader img')+'?.alt.includes("复验签收副本.pdf")','open the duplicate explicitly');
  await click('[data-file-change=uploaded] button');
  await wait(q('.visual-reader img')+'?.alt.includes("实施组分摊确认.pdf")','return to the new original');
  await inspect(ctx,1440,'.claim-comparison','claim-correction-review','start');
  console.log('PASS · 财务指定费用 2 与 C7，员工改金额、删前一行、定向补两份实物 PDF；财务打开费用 1 和原字节核验的新 PDF');
}

export async function checkPaymentProgress(ctx) {
  const {evaluate}=ctx;
  const steps=await evaluate('[...document.querySelectorAll(".claim-progress li")].map(li=>[li.querySelector("strong").textContent,li.dataset.state,li.querySelector("time")?.dateTime,li.querySelector(".claim-step-by span")?.textContent])');
  assert.deepEqual(steps.map(s=>s.slice(0,2)),[['员工已补交','done'],['财务已通过','done'],['财务已登记报销','done']]);
  assert.ok(steps.every(s=>Number.isFinite(Date.parse(s[2])) && s[3]));
  assert.notEqual(steps[0][3],steps[1][3]);
  assert.equal(await evaluate(q('.claim-payment-record span')+'.textContent'),'合成回执 001');
  await size(ctx,390);await inspect(ctx,390,'.claim-progress','claim-employee-paid-mobile','center');
}
