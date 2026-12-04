import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {controls,submitPayment} from './payment-service-period.mjs';
import {inspect,openFeedback,openPageTools,size} from './review-screen.mjs';

const js=JSON.stringify;
const q=s=>'document.querySelector('+js(s)+')';

export async function checkInvoiceNumber(ctx,fixture) {
  const {root,call,evaluate,wait,scratch}=ctx,{click,fill}=controls(ctx);
  if(process.env.AUDIT_UI_SHOTS) await mkdir(process.env.AUDIT_UI_SHOTS,{recursive:true});
  const id=await submitPayment(ctx,fixture);
  const wid=fixture.workspace,prefix=wid?'/w/'+wid:'',paper=root+prefix+'/workpaper/'+id,api='/api'+prefix+'/cases/'+id;
  await call('Page.navigate',{url:paper});
  await wait('state.detail?.id==='+js(id)+' && (state.bundle?.rev===1 || state.detail.status==="failed")','initial invoice review',90000);
  assert.equal(await evaluate('state.detail.status'),'ready');
  const bundle=await evaluate('state.bundle'),findings=bundle.report.findings;
  const [eq,fee]=bundle.expense_review.groups[0].lines, other=bundle.expense_review.groups[1].lines[0];
  const number=fixture.request.recipients[0].expenses[1].invoice_id;
  const find=(key,rule)=>findings.find(f=>f.rule===rule && f.evidence.includes(key));
  const f=find(fee.key,'F12'), project=find(fee.key,'F08'), foreign=find(other.key,'F08');
  assert.equal(f.status,'missing');assert.equal(project.status,'missing');
  const addr=(rev,row,key,tab)=>paper+'?'+new URLSearchParams({rev,payrow:row,quality_fee:key,quality_tab:tab});
  const card=check=>'#chat-inspection [data-chat-finding="'+check.id+'"]';
  async function openReview(width,check,row,key,tab) {
    await size(ctx,width);await call('Page.navigate',{url:addr(1,row,key,tab)});
    const c=card(check),pane=c+' .invoice-number-review';
    await wait(q(c)+'?.getClientRects().length','issued finding '+check.id);
    if(!await evaluate(q(c)+'.open')) await click(c+' > summary');
    await click(pane+' > summary');
    await wait(q(pane+' dl')+' || '+q(pane+' a')+' || '+q(pane+' .invoice-number-body p')+'?.textContent.includes("刷新")','invoice lookup result');
    return pane;
  }
  const unrelated=await openReview(1440,foreign,'2',other.key,'attention');
  assert.ok(await evaluate(q(unrelated)+'?.innerText.includes("未找到唯一")'));
  assert.equal(await evaluate(q(unrelated+' dl')+' || '+q(unrelated+' button')),null);
  const params=new URLSearchParams({basis:bundle.sha256,expense:fee.key,finding:f.id});
  const endpoint=api+'/reports/1/invoice-number-review?';
  const http=p=>evaluate('fetch('+js(p)+').then(r=>r.status)');
  assert.equal(await http(endpoint+params+'&basis='+bundle.sha256),400);
  assert.equal(await http(endpoint+new URLSearchParams({basis:bundle.sha256,expense:eq.key,finding:f.id})),404);
  const resolved=await evaluate('api('+js(endpoint+params)+')');
  assert.equal(resolved.source.value,number);assert.equal(resolved.candidate.value,'0'+number);
  assert.ok(resolved.source.rects.length);
  const fact=resolved.candidate.id, s=resolved.source;
  let savedLocation;
  for(const [width,check] of [[1440,project],[390,f]]) {
    const pane=await openReview(width,check,'1',fee.key,'rules');
    assert.deepEqual(await evaluate('[...'+q(pane)+'.querySelectorAll("dd span")].map(n=>n.textContent)'),[number,'0'+number,number]);
    assert.deepEqual(await evaluate('[...'+q(pane)+'.querySelectorAll("dd small")].map(n=>n.textContent)'),['20 位','21 位','20 位']);
    await inspect(ctx,width,pane,'invoice-number-comparison');
    const original=pane+' .invoice-number-actions > a';
    if(width===1440) {
      const permalink=await evaluate(q(original)+'.href');
      assert.equal(new URL(permalink).searchParams.get('invoice_fee'),fee.key);
      await call('Page.navigate',{url:permalink});
    } else await click(original);
    await wait(q('#page-dialog[open] [data-source-ref="'+('invoice-number/'+s.doc+'/p'+s.page+'/l'+s.line)+'"].located')+'?.textContent.includes('+js(s.quote)+')',
      'cited printed invoice number on original');
    await wait(q('#page-dialog [data-page-sha256="'+s.page_sha256+'"]')+' && '+q('#page-dialog .located button.ref:enabled'),
      'the verified image has loaded and the correction control is enabled');
    await click('#page-dialog .located button.ref');
    await wait(q('#amend-dialog')+'.open && !'+q('#amend-submit')+'.disabled','original image ready');
    assert.equal(await evaluate(q('#amend-value')+'.value'),number);
    assert.equal(await evaluate(q('#amend-quote')+'.value'),s.quote);
    assert.ok(await evaluate(q('#amend-marks')+'.childElementCount>0 && '+q('#amend-field')+'.disabled'));
    assert.equal(await evaluate(q('#amend-form')+'.checkValidity()'),false);
    await wait(q('#amend-original[data-invoice-view=line] canvas')+'?.width>0','crop from the original image bytes');
    await click('.invoice-number-strip button');
    assert.ok(await evaluate(q('#amend-image')+'.getClientRects().length'));
    await click('.invoice-number-strip button');
    await inspect(ctx,width,'#amend-invoice-candidate','invoice-number-correction');
    if(width===1440) {
      await openFeedback(ctx);
      await wait(q('#walk-dialog')+'?.open && '+q('#walk-location')+'.textContent.includes("票号原行")','walkthrough identifies the original for this fee');
      await fill('#walk-text','演练：请看安装费票号原行。');await click('#walk-save');
      await wait('!'+q('#walk-dialog')+'.open && '+q('#amend-dialog')+'.open','feedback returns to the open correction');
      const note=await evaluate('api(Team.apiPath("/walkthrough")).then(r=>r.notes.find(n=>n.text==="演练：请看安装费票号原行。"))');
      assert.equal(note.context.invoice_basis,bundle.sha256);assert.equal(note.context.invoice_fee,fee.key);
      assert.equal(note.context.invoice_finding,check.id);
      savedLocation=await evaluate('import("/assets/walkthrough-context.js").then(m=>m.returnUrl('+js(note.context)+','+js(wid)+'))');
      await click('#amend-dialog [data-close]');
    } else {
      await openPageTools(ctx);
      assert.ok(await evaluate(q('#walk-launch')+'.getClientRects().length'));
      if(!wid) assert.ok(await evaluate(q('#desk-debug')+'.getClientRects().length'));
      await click('#page-tools-toggle');
      await fill('#amend-reviewer',wid?'演练财务陈珂':'演练财务');
      await fill('#amend-note','逐字核对原票第 '+s.page+' 页第 '+s.line+' 行，原模型多读一位零。');
      await click('#amend-submit');
    }
  }
  await wait('state.detail?.id==='+js(id)+' && ["queued","running"].includes(state.detail.status) && !'+q('#amend-dialog')+'.open','correction queued');
  await wait(q('#chat-inspection progress')+' && location.hash.includes("quality_fee=")','recalculation progress for the same fee');
  await call('Page.reload',{ignoreCache:true});
  await wait(q('#chat-inspection progress')+' && state.bundle?.rev===1 && '+q('#payment-sheet')+'.dataset.payrow==="1"','scope survives reload during recalculation');
  assert.equal(await evaluate('Team.route().params.get("quality_fee")'),fee.key);
  await writeFile(join(scratch,'release-recalculation'),'continue');
  await wait('state.bundle?.rev===2 || state.detail?.status==="failed"','new human-corrected edition',90000);
  assert.equal(await evaluate('state.detail.status'),'ready');
  const next=await evaluate('state.bundle'),category=next.report.findings.filter(x=>x.rule==='F12');
  assert.deepEqual(category.map(c=>c.status),['ok','risk','missing']);
  const selected=category.find(x=>x.evidence.includes(fee.key));
  await wait(q(card(selected))+'.open && '+q('#quality-tab-rules')+'.getAttribute("aria-selected")==="true"','reopened exactly the same fee and rule');
  assert.equal(await evaluate('Team.route().params.get("rev")'),'2');
  assert.equal(await evaluate('Team.route().params.get("quality_fee")'),fee.key);
  const edit=next.report.graph.facts.find(f=>f.id===fact);
  assert.equal(edit.original_candidate.value,'0'+number);assert.equal(edit.value,number);
  assert.equal(edit.amendment.source_check.report_hash,bundle.sha256);
  assert.equal(edit.source_line.number,s.line);
  const history=await evaluate('api('+js(api+'/reports/2/field-history?'+new URLSearchParams({fact,basis:next.sha256,scope:fee.key}))+')');
  assert.ok(JSON.stringify(history).includes('多读一位零'));
  await click(card(selected)+' .field-history-open');
  await wait(q('#field-history-dialog[open]')+'?.textContent.includes("多读一位零")','corrected check links directly to the original model and the signed change');
  assert.equal(await evaluate(q('#field-history-dialog')+'.dataset.historyScope'),fee.key);
  await call('Page.navigate',{url:new URL(savedLocation,root+'/app').href});
  await wait(q('#page-dialog[open] .located')+'?.textContent.includes('+js(s.quote)+')','saved feedback returns to the precise historical original');
  assert.equal(await evaluate('state.bundle.rev'),1);
  assert.equal(await evaluate(q('#page-dialog .located')+'.innerText.includes("核图更正票号")'),false);
  const archive=await openReview(390,f,'1',fee.key,'rules');
  assert.equal(await evaluate(q(archive+' .invoice-number-actions')+'.children.length'),1);
  assert.equal(await evaluate('state.bundle.sha256'),bundle.sha256);
  if(wid) {
    for(const role of ['employee','legal']) {
      await evaluate('post("/api/auth/login",'+js({login:'expense-'+role,password:'synthetic-expenses-17'})+')');
      await evaluate('Team.load()');
      assert.equal(await http(endpoint+params),403,role);
    }
    const outside=await evaluate('post("/api/auth/login",'+js({login:'expense-outside',password:'synthetic-expenses-17'})+')');
    assert.equal(await http(endpoint.replace(wid,outside.selected)+params),404,'another workspace cannot read the invoice');
  }
  console.log('Invoice number review verified in '+(wid?'enterprise':'local')+' mode, including a page reload during recalculation.');
}
