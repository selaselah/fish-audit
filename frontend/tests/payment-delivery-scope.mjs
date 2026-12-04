import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import {controls,submitPayment} from './payment-service-period.mjs';
import {inspect,openFeedback,openPageTools,size} from './review-screen.mjs';

const js=JSON.stringify,q=s=>'document.querySelector('+js(s)+')';

export async function checkDeliveryScope(ctx,fixture) {
  const {root,call,evaluate,wait}=ctx,{click,fill}=controls(ctx);
  if(process.env.AUDIT_UI_SHOTS) await mkdir(process.env.AUDIT_UI_SHOTS,{recursive:true});
  async function attachContract() {
    await click('#attachment-use-editor > summary');
    const pick=q('#attachment-use-file');
    await wait(pick+'.options.length===3','all original files listed');
    for(const [index,expenses] of [[1,[1,2]],[2,[2]]]) {
      await fill('#attachment-use-file',await evaluate(pick+'.options['+index+'].value'));
      await fill('#attachment-use-kind','contract');await fill('#attachment-use-scope','specific');
      for(const n of expenses) await click('#attachment-use-targets [data-use-expense="'+n+'"]:not([data-use-allocation])');
    }
  }
  const id=await submitPayment(ctx,{...fixture,beforeSubmit:attachContract});
  const wid=fixture.workspace,prefix=wid?'/w/'+wid:'',paper=root+prefix+'/workpaper/'+id,api='/api'+prefix+'/cases/'+id;
  await call('Page.navigate',{url:paper});
  await wait('state.detail?.id==='+js(id)+' && (state.bundle?.rev===1 || state.detail.status==="failed")','issued delivery checks',90000);
  assert.equal(await evaluate('state.detail.status'),'ready');
  const bundle=await evaluate('state.bundle'),[annual,migration,other]=bundle.report.findings.filter(f=>f.rule==='F13');
  assert.deepEqual([annual,migration,other].map(f=>f.status),['ok','issue','missing']);
  const sources=bundle.delivery_sources[migration.id];
  const invoice=sources.find(s=>s.section==='invoice'),clause=sources.find(s=>s.section==='clause');
  const card='#chat-inspection [data-chat-finding="'+migration.id+'"]',pane=card+' .delivery-scope-card';
  const url=paper+'?'+new URLSearchParams({rev:1,payrow:'1',quality_fee:migration.delivery_scope.expense,quality_tab:'rules'});
  const sourceLink=s=>pane+' [data-scope-source="'+s.ref+'"]';
  const disposition='已核对票面项目与范围附件。请补充迁移服务的单独约定。';
  let originalHref,returnUrl;
  for(const [width,source] of [[1440,clause],[390,invoice]]) {
    await size(ctx,width);
    await call('Page.navigate',{url});
    await wait(q(card)+'?.getClientRects().length','the expense owns its scope rule');
    const materials='#chat-inspection .declared-review-files';
    await click(materials+' > summary');
    const appendix=materials+' [data-declared-doc="'+clause.doc+'"]';
    await wait(q(appendix)+'?.parentElement.textContent.includes("F13")','the separate annex cites this expense’s scope rule');
    if(width===1440) {
      const scope='#chat-inspection .quality-scope select';
      await fill(scope,annual.delivery_scope.expense);
      await click(materials+' > summary');
      await wait(q(materials+' [data-declared-doc="d02"]')+'?.parentElement.textContent.includes("本笔分配")','annual service has its own contract check');
      assert.equal(await evaluate(q(appendix)),null,'the migration annex is not assigned to annual service at the same payee');
      await fill(scope,migration.delivery_scope.expense);
      await click(materials+' > summary');
      await wait(q(appendix)+'?.parentElement.textContent.includes("本笔分配")','switching back restores the migration annex');
    }
    await click(appendix);
    await wait(q('#payment-original')+'.dataset.reviewPage==='+js(clause.doc+'/p'+clause.page)+' && '+
      q('#payment-original .original-status')+'?.textContent.includes("第 '+clause.line+' 行")','open the archived exclusion clause');
    await inspect(ctx,width,'#payment-original','declared-excluded-service','start');
    if(width===390) {
      assert.ok(!await evaluate(q('#payment-chat-drawer')+'.open'));
      await click('#payment-chat-open');
    }
    if(await evaluate(q(materials)+'.open')) await click(materials+' > summary');
    if(!await evaluate(q(card)+'.open')) await click(card+' > summary');
    await wait(q(pane)+'?.innerText.includes('+js(clause.quote)+')','scoped invoice and clause');
    assert.deepEqual(await evaluate('[...'+q(pane)+'.querySelectorAll(":scope > .delivery-scope-source blockquote")].map(e=>e.textContent)'),[invoice.quote,clause.quote]);
    assert.ok(await evaluate(q(pane)+'?.innerText.includes("明确排除")'));
    assert.ok(!await evaluate(q(pane)+'.innerText.includes('+js(fixture.request.recipients[0].expenses[0].description)+')'));
    await inspect(ctx,width,pane,'delivery-scope-comparison');
    await click(pane+' details > summary');
    assert.deepEqual(await evaluate('[...'+q(pane)+'.querySelectorAll(":scope > details [data-scope-source]")].map(e=>e.dataset.scopeSource)'),sources.filter(s=>s.section==='binding').map(s=>s.ref));
    await click(pane+' details > summary');
    const href=await evaluate(q(sourceLink(source))+'.href');
    if(width===1440) {originalHref=href;await call('Page.navigate',{url:href});}
    else await click(sourceLink(source));
    const located='#page-dialog[open] [data-source-ref="'+source.ref+'"].located';
    await wait(q(located)+'?.textContent.includes('+js(source.quote)+')','native quote and pinned physical line');
    await wait(q('#page-dialog [data-page-sha256="'+source.page_sha256+'"]')+' && '+q(located+' [data-cite-review]'),'original file identity and review citation');
    await inspect(ctx,width,located,'delivery-scope-original');
    if(width===1440) {
      await openFeedback(ctx);await wait(q('#walk-dialog')+'.open','feedback above original');
      await fill('#walk-text','合成走查：请核对这条迁移服务的范围附件。');
      await click('#walk-save');
      await wait('!'+q('#walk-dialog')+'.open && '+q('#page-dialog')+'.open','feedback saved on the original');
      const note=await evaluate('api(Team.apiPath("/walkthrough")).then(r=>r.notes.find(n=>n.text.includes("核对这条迁移服务")))');
      assert.equal(note.context.raw_ref,source.ref);assert.equal(note.context.expense,source.expense);
      assert.equal(note.context.expense_rule,migration.id);
      returnUrl=await evaluate('import("/assets/walkthrough-context.js").then(m=>m.returnUrl('+js(note.context)+','+js(wid)+'))');
    } else {
      await openPageTools(ctx);
      assert.ok(await evaluate(q('#walk-launch')+'.getClientRects().length'));
      if(!wid) assert.ok(await evaluate(q('#desk-debug')+'.getClientRects().length'));
      await click('#page-tools-toggle');
    }
    await click(located+' [data-cite-review]');
    await wait(q('#finding-review-sources [data-review-source="'+source.ref+'"]')+'?.innerText.includes('+js(source.quote)+')','original is preselected for human review');
    if(width===390) {
      const option=q('#finding-source-choice option[data-source-ref="'+clause.ref+'"]');
      await evaluate(q('#finding-source-choice')+'.value='+option+'.value;'+q('#finding-source-choice')+'.dispatchEvent(new Event("change"))');
      await wait(q('#finding-review-sources [data-review-source="'+clause.ref+'"]')+' && '+q('#finding-review-sources [data-review-source="'+invoice.ref+'"]'),'both originals selected');
      if(!wid) await fill('#finding-reviewer','合成财务');
      await fill('#finding-note',disposition);
      await click('#finding-review-save');
      await wait('state.bundle.review_log.states['+js(migration.id)+']?.action==="review"','reviewer saved both original lines');
    }
  }
  await call('Page.navigate',{url:new URL(returnUrl,root+'/app').href});
  await wait(q('#page-dialog[open] .located')+'?.dataset.sourceRef==='+js(clause.ref),'walkthrough restores the specific historical clause');
  const swapped=new URL(originalHref);swapped.searchParams.set('expense',annual.delivery_scope.expense);
  await call('Page.navigate',{url:swapped.href});
  await wait(q('#payment-sheet .payment-row-message')+'?.textContent.includes("未引用") && !'+q('#page-dialog')+'.open','cross-expense URL is rejected');
  const bad=new URL(originalHref);bad.searchParams.set('payrow','2');
  assert.equal(await evaluate('fetch('+js(bad.href)+').then(r=>r.status)'),400);
  const otherUrl=paper+'?'+new URLSearchParams({rev:1,payrow:'2',quality_fee:other.delivery_scope.expense,quality_tab:'rules'});
  await call('Page.navigate',{url:otherUrl});
  const otherCard='#chat-inspection [data-chat-finding="'+other.id+'"]';
  await wait(q(otherCard)+'?.getClientRects().length','the second recipient owns a separate expense');
  if(!await evaluate(q(otherCard)+'.open')) await click(otherCard+' > summary');
  await click(otherCard+' .delivery-scope-card > button');
  const project=bundle.report.findings.find(f=>f.rule==='F08' && f.evidence.includes(other.delivery_scope.expense));
  await wait(q('#chat-inspection [data-chat-finding="'+project.id+'"]')+'?.open','missing invoice opens the exact fee project check');
  const endpoint=api+'/reports/1/inspection-report?'+new URLSearchParams({basis:bundle.sha256,format:'md'});
  const md=await evaluate('fetch('+js(endpoint)+').then(r=>r.text())');
  assert.ok(md.includes(clause.quote) && md.includes('delivery-scope%2F'+clause.doc));
  await call('Page.navigate',{url});
  await wait(q(card)+'?.getClientRects().length','return to the reviewed fee');
  if(!await evaluate(q(card)+'.open')) await click(card+' > summary');
  await click(pane+' > button');
  await wait(q('#review-dialog[open]')+' && '+q('#review-decision input[value=return]')+'.checked','supplement draft for this expense');
  const note=await evaluate(q('#review-note')+'.value');
  assert.ok(note.includes(fixture.request.recipients[0].name) && note.includes(fixture.request.recipients[0].expenses[1].description));
  assert.ok(note.includes(clause.name) && note.includes(clause.quote) && note.includes('第 '+clause.line+' 行'));
  assert.equal(await evaluate('state.detail.decisions.length'),0,'draft does not sign the payment');
  if(!wid) await fill('#reviewer','合成财务');
  await evaluate(q('#review-form')+'.requestSubmit()');
  await wait('state.detail.decisions.some(s=>s.rev===1 && s.decision==="return")','finance signed the return');
  if(wid) {
    for(const role of ['employee','legal']) {
      await evaluate('post("/api/auth/login",'+js({login:'expense-'+role,password:'synthetic-expenses-17'})+')');
      await evaluate('Team.load()');
      assert.equal(await evaluate('fetch('+js(api+'/reports/1')+').then(r=>r.status)'),403);
      const citations=api+'/reports/1/declared-citations?'+new URLSearchParams({basis:bundle.sha256,expense_line:2});
      assert.equal(await evaluate('fetch('+js(citations)+').then(r=>r.status)'),403);
      if(role==='employee') {
        const own=await evaluate('api('+js(api)+')');
        assert.ok(own.decisions.some(d=>d.decision==='return' && d.note===note),'employee can see the reason for the returned payment');
      }
    }
  }
  console.log('CK010 delivery scope verified in '+(wid?'enterprise':'local')+' mode at 1440 and 390 pixels.');
}
