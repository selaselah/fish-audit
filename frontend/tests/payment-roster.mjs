import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {controls,inNewTab} from './payment-service-period.mjs';
import {checkVisiblePageTools,inspect,openFeedback,size} from './review-screen.mjs';
import {verifyArchive} from './payment-signoff-holds.mjs';

const js=JSON.stringify;
const q=s=>'document.querySelector('+js(s)+')';

async function substitutePageOnReturn(ctx,from,to,href) {
  await ctx.evaluate(`(()=>{
    const real=window.fetch.bind(window);
    window.fetch=(input,init)=>{
      if(new URL(input,location.href).pathname===${js(from)}) {window.fetch=real;return real(${js(to)},init);}
      return real(input,init);
    };
    location.hash=${js(new URL(href).hash)};
  })()`);
}

export async function checkPaymentRoster(ctx,fixture,{app,workpaper,signedIn,upload,designate}) {
  const {root,call,evaluate,wait}=ctx,{click,fill}=controls(ctx);
  const parts=fixture.request.expense_lines[0].allocations,pins={};
  const workbook=fixture.short_roster.endsWith('.xlsx'), shortAmount=workbook?'D6 1700':'1700.00';
  const incorrectRef='payment-roster/d03/p2/l'+(workbook?5:3);
  if(workbook) assert.ok(await evaluate(q('#upload-files')+'.accept.split(",").includes(".xlsx")'));
  async function finance(id) {
    await signedIn('auditor');await call('Page.navigate',{url:workpaper(id)+'?rev=1&expense_line=1&quality_tab=rules'});
    await wait('state.bundle?.report.case_id==='+js(id),'finance sees the issued batch payment',45000);
    return evaluate('state.bundle');
  }
  async function archive(id,name) {
    const bundle=await evaluate('state.bundle');
    pins[name]=[bundle.sha256,bundle.payment_signoff.sha256];
    await verifyArchive(ctx,root+await evaluate('Team.cases()')+'/'+id+'/reports/1/bundle',name,pins[name]);
  }
  await upload([fixture.files[0],fixture.files[2],fixture.short_roster]);
  await designate(0,'invoice','[data-use-allocation="1"]');await designate(1,'invoice','[data-use-allocation="2"]');
  await designate(2,'roster','[data-use-expense="1"]:not([data-use-allocation])');
  await click('#submit-files');await wait('state.detail?.id && state.detail.can_review===false','employee submits both invoices and one roster');
  const first=await evaluate('state.detail.id'),bundle=await finance(first);
  const [good,bad]=bundle.report.findings.filter(f=>f.rule==='F17');
  assert.deepEqual([good.status,bad.status],['ok','issue']);
  assert.deepEqual(bundle.report.findings.filter(f=>f.rule==='F09').map(f=>f.status),['ok','ok']);
  assert.deepEqual(bundle.expense_review.approval_holds,[bad.id]);
  for(const [i,check] of [good,bad].entries()) {
    const page=workbook?2:i+1, line=workbook?4+i:3;
    const cell=workbook?'现场服务费 · B'+(5+i)+' / D'+(5+i)+' / C'+(5+i):'第 '+page+' 页 '+line+' 行';
    const member=check.roster.expense,declared='#chat-inspection .declared-review-files';
    await click('.batch-sheet [data-split-key="'+member+'"] td:last-child button');
    await wait(q('#chat-inspection .quality-scope select')+'?.value==='+js(member),'selected the recipient');
    if(i) await wait(q('#payment-original')+'.dataset.reviewPage==="d03/p2" && '+q('#chat-inspection [data-chat-finding="'+bad.id+'"]')+'?.open','one click opens the incorrect roster line and its rule');
    if(!await evaluate(q(declared)+'.open')) await click(declared+' > summary');
    const file=declared+' [data-declared-doc="d03"]';
    await wait(q(file)+'?.getClientRects().length','the selected payee has an exact reference in the shared roster');
    assert.ok(await evaluate(q(file)+'.parentElement.textContent.includes('+js('本笔分配 · F17 '+(i?'问题':'相符')+' · '+cell)+')'));
    await click(file);
    await wait(q('#payment-original')+'.dataset.reviewPage==="d03/p'+page+'" && '+q('.page-citations [data-citation-finding="'+check.id+'"]')+'?.getClientRects().length','reverse references appear on the correct roster page');
    const choice='.page-citations [data-citation-ref="payment-roster/d03/p'+page+'/l'+line+'"] [data-citation-finding="'+check.id+'"]';
    await click(choice);
    await wait(q('#chat-inspection [data-payment-roster="'+check.id+'"]')+'?.innerText.includes('+js(parts[i].name)+')','original points back to the same payee rule');
    if(workbook && !i) {
      const declaredPayee='#chat-inspection [data-chat-finding="'+check.id+'"] [data-payment-source="payment/recipient/1"]';
      assert.ok(await evaluate(q(declaredPayee)+'.textContent.includes("申报收款人")'));
      await click(declaredPayee);
      await wait('document.activeElement.closest("tr")?.dataset.splitKey==='+js(member)+' && PaymentRows.line()?.number===1','source returns to the payee within the same declared fee');
    }
    if(!i) continue;
    const card='#chat-inspection [data-payment-roster="'+bad.id+'"]';
    assert.ok(await evaluate(q(card)+'.textContent.includes('+js(shortAmount)+') && '+q(card)+'.textContent.includes("人民币元")'));
    if(workbook) assert.ok(await evaluate(q(card)+'.textContent.includes('+js(cell)+')'));
    await inspect(ctx,1440,'#payment-sheet','roster-row-workbench','start');
    await size(ctx,390);
    if(!await evaluate(q('#payment-chat-drawer')+'.open')) await click('#payment-chat-open');
    const row=card+' [data-scope-source="'+incorrectRef+'"]';
    await inspect(ctx,390,card,'roster-row-chat');
    await click(row);
    await wait(q('#page-dialog[open] .located')+'?.textContent.includes('+js(shortAmount)+')','mobile opens the specific roster amount');
    if(workbook) assert.ok(await evaluate(q('#page-dialog .located h4')+'.textContent.includes('+js(cell)+')'));
    await checkVisiblePageTools(ctx,'#page-dialog');
    await wait(q('#page-dialog .page-image')+'?.naturalWidth>0 && '+q('#page-dialog .source-plane svg')+'?.childElementCount>0','page image and physical row highlight');
    const onScreen=await evaluate("(()=>{const r=document.querySelector('#page-dialog .source-plane svg rect').getBoundingClientRect(),v=document.querySelector('#page-dialog .viewer-nav').getBoundingClientRect();return r.top>=v.bottom && r.bottom<innerHeight && r.width>0})()");
    assert.ok(onScreen,'the selected printed amount is visible below the mobile reader controls');
    await inspect(ctx,390,'#page-dialog','roster-row-original','center');
    await openFeedback(ctx);await wait(q('#walk-dialog')+'.open','global feedback opens above the roster original');
    await fill('#walk-text','合成走查，请核对乙方的清单原行。');await click('#walk-save');
    await wait('!'+q('#walk-dialog')+'.open && '+q('#page-dialog')+'.open','feedback saved on the roster page');
    const feedback=await evaluate('api(Team.apiPath("/walkthrough")).then(r=>r.notes.find(n=>n.text.includes("核对乙方的清单原行")))');
    assert.deepEqual([feedback.context.raw_ref,feedback.context.expense,feedback.context.expense_rule],
      [incorrectRef,bad.roster.expense,bad.id]);
  }
  await size(ctx,1440);await finance(first);
  await click('#payment-outcome .payment-return');
  const chooser='#review-return-items [data-return-finding="'+bad.id+'"]';
  await wait(q(chooser+' input')+'?.checked','the exact roster discrepancy blocks signoff');
  assert.ok(await evaluate(q(chooser)+'.innerText.includes("高出清单 300.00")'));
  await inNewTab(ctx,()=>click(chooser+' .review-source-link'),async tab=>{
    await tab.wait(q('#page-dialog[open] .located')+'?.textContent.includes('+js(shortAmount)+')','return preview opens the named roster row');
  });
  if(!fixture.workspace) await fill('#reviewer','演练财务');
  await fill('#review-note','请补交乙方的具名金额依据。');await click('#submit-review');
  await wait('state.bundle?.payment_signoff?.decision==="return"','whole payment returned');await archive(first,'roster-return');
  await signedIn('employee');await call('Page.navigate',{url:app+'reimbursements'});
  await click('#reimbursements [data-returned-payment="'+first+'"]');
  await wait('state.detail?.decisions.at(-1)?.return_items?.length===1','employee receives only the incorrect transfer');
  const item=await evaluate('state.detail.decisions.at(-1).return_items[0]');
  assert.equal(item.payee,parts[1].name);assert.equal(item.sources[0].section,'roster_row');
  await click('#supplement-family .panel-head button');
  const employee='#return-expense [data-return-finding="'+bad.id+'"] .return-source';
  await click(employee+' summary');await wait(q(employee+' figure img')+'?.naturalWidth>0','employee sees the issued roster page');
  assert.ok(await evaluate(q(employee)+'.innerText.includes("清单具名行") && '+q(employee)+'.innerText.includes('+js(shortAmount)+')'));
  if(workbook) assert.ok(await evaluate(q(employee+' summary')+'.textContent.includes("现场服务费 · B6 / D6 / C6")'));
  await click('#retain-files input[value=d03]');await upload([fixture.roster]);
  await designate(2,'roster','[data-use-expense="1"]:not([data-use-allocation])');
  await fill('#supplement-note','保留两张发票，补交更正后的乙方具名清单。');await click('#submit-files');
  await wait('state.detail?.supplement_of?.id==='+js(first),'replacement roster submitted');
  const child=await evaluate('state.detail.id'),corrected=await finance(child);
  assert.deepEqual(corrected.expense_review.approval_holds,[]);
  const [follow]=corrected.report.supplement.return_items_followup.items;
  const before=follow.returned.sources[0],after=follow.sources[0];
  assert.equal(follow.status,'ok');
  if(workbook) {
    assert.deepEqual([before.worksheet.name,before.worksheet.amount,after.worksheet.name,after.worksheet.amount],
      ['现场服务费','D6','更正分配','D9']);
    assert.ok(before.quote.includes(shortAmount) && after.quote.includes('D9 2000'));
  } else assert.deepEqual([before.quote,after.quote],[parts[1].name+' | 1700.00',parts[1].name+' | 2000.00']);
  const panel='#chat-inspection .peer-return-comparison';
  await click(panel+' > summary');await click(panel+' [data-return-comparison="'+bad.id+'"] > summary');
  await inspect(ctx,1440,panel,'roster-corrected-followup');
  if(workbook) {
    const {revisitSource}=await import('./return-requirement-location.mjs');
    const card=panel+' [data-return-comparison="'+bad.id+'"]';
    const archived='#payment-original [data-return-original-rev="1"]';
    const cases=await evaluate('Team.cases()'),former=cases+'/'+first+'/documents/'+before.doc+'/pages/'+before.page;
    const replacement=cases+'/'+child+'/documents/'+after.doc+'/pages/'+after.page;
    let previousHref;
    for(const [token,source] of [['previous.1',before],['current.1',after]]) {
      const result=await revisitSource(ctx,{card,old:follow.returned,current:follow.expense,basis:corrected.sha256,token,source,edition:1,fromQuote:true});
      if(token==='previous.1') {
        assert.equal(before.doc,after.doc);assert.notEqual(before.page_sha256,after.page_sha256);
        previousHref=result.href;
        await inspect(ctx,1440,archived,'return-original-workbook','nearest');
        await size(ctx,390);
        if(await evaluate(q('#payment-chat-drawer')+'.open')) await click('#chat-dismiss');
        await inspect(ctx,390,archived,'return-original-workbook','nearest');
        await size(ctx,1440);
        await click('#chat-history-view');
        await wait(q('#chat-inspection')+'.hidden','the archived original remains available during a finance conversation');
        await openFeedback(ctx);await click('#walk-pick');await click(archived+' blockquote');
        await wait(q('#walk-location')+'?.textContent.includes("退回时 R1") && '+q('#walk-location')+'.textContent.includes("D6")','archived left pane records the original sheet');
        await fill('#walk-text','从退回时原件核对 D6。');await click('#walk-save');
        await wait('!'+q('#walk-dialog')+'.open','archived workbook note persisted');
        const recorded=await evaluate('api(Team.apiPath("/walkthrough")).then(d=>d.notes.find(n=>n.text==="从退回时原件核对 D6。").context)');
        assert.deepEqual([recorded.recheck_source,recorded.recheck_basis,recorded.recheck_origin],[token,corrected.sha256,follow.returned.expense]);
        assert.equal(await evaluate('[...'+q('#chat-ask-scope')+'.options].some(o=>o.value.startsWith("document/"))'),false);
        await click(archived+' a');
        await wait('!'+q(archived)+' && !Team.route().params.has("recheck_source") && '+q('#payment-information')+'.checkVisibility()','return to current materials in the same requirement');
        await substitutePageOnReturn(ctx,former,replacement+'?rev=1',result.href);
        await wait(q(archived+' .original-status')+'?.textContent.includes("归档摘要不符")','new workbook bytes are rejected for the signed original');
        assert.equal(await evaluate(q(archived+' img')+'.naturalWidth'),0);
        await click(archived+' .original-status button');
        await wait(q(archived)+'.dataset.pageHash==='+js(before.page_sha256),'retry restores the verified old page');
      } else {
        await call('Page.navigate',{url:previousHref});await wait(q(archived)+'?.dataset.pageHash','finance switches to the signed sheet');
        await substitutePageOnReturn(ctx,replacement,former+'?rev=1',result.href);
        const page='#payment-original [data-native-page="'+source.doc+'/p'+source.page+'"]';
        await wait(q(page+' .stream-error')+'?.textContent.includes("归档摘要不符")','old bytes are rejected for the current sheet');
        assert.equal(await evaluate(q(page+' img')+'.naturalWidth'),0);
        await click(page+' .stream-error button');await wait(q(page+' img')+'.naturalWidth>0','retry opens the verified new worksheet');
      }
      await click(card+' a[data-located-recheck-source]');
      await wait(q('#page-dialog')+'?.open && '+q('.located')+'?.textContent.includes('+js(source.worksheet.amount)+')','saved source opens the actual workbook cells');
      await call('Page.navigate',{url:result.href});await wait(q(card+' a[data-located-recheck-source]')+'===document.activeElement','return to the same workbook citation');
    }
  }
  for(const f of corrected.report.findings.filter(f=>f.status!=='ok')) {
    const entry={key:crypto.randomUUID(),sha256:corrected.sha256,finding:f.id,expected:0,action:'review',note:'演练财务已对照资料核实此项。',reviewer:'演练财务'};
    await evaluate('post(Team.cases()+"/"+state.detail.id+"/reports/1/review-log",'+js(entry)+')');
  }
  await call('Page.reload',{ignoreCache:true});await wait('state.bundle?.report.case_id==='+js(child)+' && !PaymentReviewLog.pending(state.bundle).length','other finance reviews recorded');
  await click('#payment-outcome .primary');await click('#review-decision input[value=approve]');
  if(!fixture.workspace) await fill('#reviewer','演练财务');
  await fill('#review-note','已对照更正后的清单与每笔分配。');await click('#submit-review');
  await wait('state.bundle?.payment_signoff?.decision==="approve" || '+q('#review-error')+'?.textContent','finance approval response');
  assert.equal(await evaluate('state.bundle?.payment_signoff?.decision || '+q('#review-error')+'.textContent'),'approve');
  await archive(child,'roster-approved');
  if(process.env.AUDIT_UI_SHOTS) await writeFile(join(process.env.AUDIT_UI_SHOTS,'roster-pins.json'),JSON.stringify(pins));
  await signedIn('employee');await call('Page.navigate',{url:app+(fixture.workspace?'':'employee/')+'apply'});
  await fill('#upload-title','同名与缺行的具名清单');await fill('#upload-department','运营');
  await fill('#payment-payer',fixture.request.payer);await fill('#payment-total','5000');
  await fill('.batch-line-head [data-batch-field=description]','现场服务费');await fill('.batch-line-head [data-batch-field=amount]','5000');
  for(const [i,part] of parts.entries()) {
    if(i) await click('[data-add-allocation]');
    for(const [key,value] of Object.entries(part)) await fill('.batch-member:nth-child('+(i+1)+') [data-batch-field='+key+']',value);
  }
  await upload([fixture.files[0],fixture.files[2],fixture.duplicate_roster]);
  await designate(2,'roster','[data-use-expense="1"]:not([data-use-allocation])');
  await click('#submit-files');await wait('state.detail?.id && state.detail.id!=='+js(child)+' && state.detail.can_review===false','employee submits a roster with a duplicate and a missing payee');
  const unclear=await evaluate('state.detail.id'),report=await finance(unclear);
  assert.deepEqual(report.expense_review.approval_holds,[]);
  const uncertain=report.report.findings.filter(f=>f.rule==='F17');
  assert.deepEqual(uncertain.map(f=>f.status),['missing','missing']);
  for(const [i,check] of uncertain.entries()) {
    await call('Page.navigate',{url:workpaper(unclear)+'?rev=1&walktab=report&finding='+check.id});
    const finding='#chat-inspection [data-chat-finding="'+check.id+'"]',card=finding+' [data-payment-roster]';
    await wait(q(finding)+'?.open && '+q(card)+'?.getClientRects().length','finance sees why this allocation needs manual reconciliation');
    assert.ok(await evaluate(q(finding)+'.innerText.includes('+js(i?'缺少可对应':'2 行同名记录')+')'));
    assert.equal(await evaluate(q(card)+'.querySelectorAll("[data-scope-source],blockquote").length'),0);
    const declared='#chat-inspection .declared-review-files';
    if(!await evaluate(q(declared)+'.open')) await click(declared+' > summary');
    await wait(q(declared+' [data-declared-doc="d03"]')+'?.parentElement.innerText.includes("具名行待定位")','the file has no verified row for this payee');
    await click(card+' button');
    await wait(q('#payment-original')+'.dataset.reviewPage==="d03/p1"','whole roster opens for manual reading');
    if(!i) await inspect(ctx,1440,card,'roster-duplicate-review');
  }
  console.log('PASS · 同一具名清单逐笔核对，单笔差异整单退回，替换清单后签收；重名、缺行可人工查原页 · '+(fixture.workspace?'企业':'本机'));
}
