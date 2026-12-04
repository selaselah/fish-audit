import assert from 'node:assert/strict';
import {controls} from './payment-service-period.mjs';
import {inspect,openFeedback,size} from './review-screen.mjs';

const js=JSON.stringify,q=sel=>'document.querySelector('+js(sel)+')';
const viewer='#page-dialog[open]',desk='#payment-original',pane=' .transcript-pane:not([hidden])';
const token=(parent,at)=>parent+' [data-transcript-at="'+at+'"]';
async function selectText(ctx,parent) {
  const {click}=controls(ctx);
  await click(parent+' .transcript-switch button:last-child');
  await ctx.wait(q(parent+pane+' .transcript-head')+'?.getClientRects().length','verified transcript in '+parent);
}
export async function checkPrintedTranscript(ctx) {
  const {click}=controls(ctx),{evaluate,wait,call,root}=ctx;
  await size(ctx,1440);
  const where=await evaluate('location.href'),source='#chat-inspection [data-expense-source^="d01/p1/l"]';
  await wait(q(source)+'?.getClientRects().length','printed invoice source in the expense quality panel');
  const clause=await evaluate(q(source)+'.dataset.expenseSource.split("/").at(-1)');
  await click(source);
  await wait(q(viewer+' .source-scroll svg rect')+'?.getClientRects().length','right-hand quality opens the printed invoice line');
  await selectText(ctx,viewer);
  await wait(q(token(viewer,clause))+'?.getAttribute("aria-current")==="location"','quality citation and exact transcript line agree');
  await click(viewer+' [data-close]');
  await call('Page.navigate',{url:where});
  await wait(q('.quality-scope select')+'?.value==="payment/expense/1/2"','return to the fee quality panel');
  await click(desk+' [data-payment-file="d02"]');
  await selectText(ctx,desk);
  const line=await evaluate('[...'+q(desk+pane)+'.querySelectorAll(".transcript-line")].find(e=>e.textContent.includes("合同编号")).dataset.transcriptAt');
  await click(token(desk,line)+' span');
  await openFeedback(ctx);
  await wait(q('#walk-location')+'?.textContent.includes("原文第 '+line.slice(1)+' 行")','global feedback follows the active transcript in the workbench');
  await click('#walk-close');
  await click(desk+' .transcript-export > summary');
  const reference=await evaluate(q(desk+' .transcript-export a[target="_blank"]')+'.href');
  assert.equal(new URL(reference).searchParams.get('transcript_at'),line);
  assert.equal(new URL(reference).searchParams.get('quality_fee'),'payment/expense/1/2');
  const markdown=await evaluate('fetch('+q(desk+' .transcript-export a[download]')+'.href).then(async r=>[r.status,r.headers.get("Content-Disposition"),await r.text()])');
  assert.equal(markdown[0],200);assert.match(markdown[1],/attachment/);assert.match(markdown[2],/### 原件文字层/);
  assert.ok(markdown[2].includes('合同编号'));
  await call('Browser.grantPermissions',{origin:root,permissions:['clipboardReadWrite','clipboardSanitizedWrite']});
  await click(desk+' .transcript-export button');
  await wait(q(desk+' .transcript-notice')+'?.textContent.includes("已复制")','page markdown copied');
  assert.match(await evaluate('navigator.clipboard.readText()'),/页图 SHA-256/);
  await click(desk+' .transcript-export > summary');
  await inspect(ctx,1440,token(desk,line),'payment-transcript-desk');
  await click(token(desk,line)+' button');
  await wait(q(desk+' .payment-original-scroll:not([hidden]) svg rect')+'?.getClientRects().length','printed line has verified original rectangle');
  await call('Page.navigate',{url:reference});
  await wait(q(token(viewer,line))+'?.getAttribute("aria-current")==="location"','same edition and exact printed line reopen');
  await openFeedback(ctx);await wait(q('#walk-dialog')+'?.open','feedback above transcript dialog');
  await evaluate(q('#walk-text')+'.value="演练：请复核合同编号的原件印字。"');
  await click('#walk-save');await wait('!'+q('#walk-dialog')+'.open','feedback saved and transcript remains');
  const note=await evaluate('api(Team.apiPath("/walkthrough")).then(r=>r.notes.find(n=>n.context.transcript_at==='+js(line)+'))');
  assert.equal(note.context.transcript_doc,'d02');assert.equal(note.context.transcript_basis,await evaluate('state.bundle.sha256'));
  assert.equal(note.context.quality_fee,'payment/expense/1/2');
  await click(token(viewer,line)+' button');
  await wait(q(viewer+' .source-scroll:not([hidden]) svg rect')+'?.getClientRects().length','reader returns to proven rectangle');
  await click(viewer+' [data-close]');
  await wait(q('.quality-scope select')+'?.value==="payment/expense/1/2"','underlying installation fee restored');
  console.log('PASS · 原件文字层、两个原图定位、复制与整份导出、按版本回访及站内意见');
}
export async function checkScannedTranscript(ctx,quantity) {
  const {evaluate,wait}=ctx,{click}=controls(ctx);
  await size(ctx,1440);
  const response='#chat-inspection [data-followup-point="'+quantity+'"]';
  if(!await evaluate(q(response)+'.open')) await click(response+' > summary');
  await wait(q('#payment-original')+'.dataset.reviewPage==="d03/p1"','employee-nominated scan in original workbench');
  await click(desk+' [data-payment-file="d03"]');await selectText(ctx,desk);
  assert.equal(await evaluate(q(desk+pane+' .transcript-line')+'===null'),true);
  const row=desk+pane+' .transcript-reading';
  assert.ok(await evaluate(q(row)+'?.querySelector("blockquote").textContent'));
  assert.equal(await evaluate(q(row+' button')+'.textContent'),'查看整页');
  await click(desk+' .original-zoom-label');
  await wait(q(viewer+pane+' .transcript-reading')+'?.getClientRects().length','same scan in enlarged transcript');
  await size(ctx,390);await inspect(ctx,390,viewer+pane+' .transcript-readings','payment-transcript-scan');
  await click(viewer+pane+' .transcript-reading button');
  await wait(q(viewer+' .source-scroll:not([hidden]) img')+'?.naturalWidth','scan image review');
  assert.equal(await evaluate(q(viewer+' .source-scroll svg rect')+'===null'),true);
  await click(viewer+' [data-close]');await size(ctx,1440);
  await click(desk+' .transcript-switch button:first-child');
  console.log('PASS · 扫描摘录未冒充全文，移动端对照整页，没有伪造行框');
}
export async function checkCorrectedTranscript(ctx,invoice,second) {
  const {click}=controls(ctx),{wait,evaluate}=ctx;
  await selectText(ctx,desk);
  const id=invoice.id.split('/').at(-1),changed=token(desk,'c'+id),old=token(desk,id);
  assert.equal(await evaluate(q(changed+' strong')+'.textContent'),invoice.value);
  assert.ok((await evaluate(q(changed)+'.textContent')).includes(invoice.amendment.note));
  assert.equal(await evaluate(q(old+' strong')+'.textContent'),invoice.original_candidate.value);
  await click(changed+' .transcript-before');
  await wait(q(old)+'?.getAttribute("aria-current")==="location" && '+q(old)+'.closest("details").open','initial model value selected');
  await click(old+' .transcript-ref button:last-child');
  await wait(q(changed)+'?.getAttribute("aria-current")==="location"','back to corrected print and receipt');
  await inspect(ctx,1440,changed,'payment-transcript-corrected');
  await click(changed+' .field-history-open');await wait(q('#field-history-dialog')+'?.dataset.historyBasis==='+js(second.sha256),'source receipt matches issued edition');
  await click('#field-history-dialog [aria-label="关闭字段更正记录"]');
  await click(desk+' .transcript-switch button:first-child');
  console.log('PASS · 发票原号、模型初读与人工核图分列，保留两版凭证');
}
