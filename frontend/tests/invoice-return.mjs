import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {controls} from './payment-service-period.mjs';
import {checkVisiblePageTools,inspect,openFeedback,size} from './review-screen.mjs';
import {verifyArchive} from './payment-signoff-holds.mjs';
import {checkOriginalLocations,revisitRequirement,revisitSource} from './return-requirement-location.mjs';

const js=JSON.stringify;
const q=s=>'document.querySelector('+js(s)+')';
const service='payment/expense/2/1',equipment='payment/expense/2/2';

export async function checkInvoiceReturn(ctx,fixture,first,{id,paper,api,app,signedIn,workpaper,upload,designate}) {
  const {call,evaluate,wait}=ctx,{click,fill}=controls(ctx),{workspace}=fixture;
  const variant=process.argv.includes('--retain-shared-invoice')?'shared':process.argv.includes('--missing-supplement-invoice')?'unchecked':null;
  const hit=first.report.findings.find(f=>f.rule==='I02' && f.status==='risk');
  if(process.argv.includes('--paired-return-locations') || process.argv.includes('--whole-return-location')) {
    await checkOriginalLocations(ctx,{id,first,hit,signedIn,app,workpaper,plain:process.argv.includes('--whole-return-location')});return;
  }
  const prior=first.report.graph.prior_invoices.find(p=>p.id===hit.invoice_lookup.candidates[0].id);
  assert.deepEqual([prior.rev,prior.decision],[2,workspace?'approve':'return']);
  const openPart=paper+'?rev=1&payrow=2&quality_fee='+equipment+'&quality_tab=rules';
  const card='#chat-inspection [data-chat-finding="'+hit.id+'"]';
  const start=card+' [data-invoice-return="'+equipment+'"]';
  async function atPart() {
    await call('Page.navigate',{url:openPart});
    await wait(q('#chat-ask-scope')+'?.value==='+js(equipment),'quality scoped to the 800 yuan allocation');
    await click(card+' > summary');
    await wait(q(start)+'?.getClientRects().length','return action on the named allocation');
  }
  await fill('.quality-scope select','');
  await wait(q('.quality-scope select')+'?.value==="" && '+q(card)+'?.isConnected','whole-payment invoice check');
  await click(card+' > summary');await click(card+' .invoice-return-choices > summary');
  assert.deepEqual(await evaluate('[...'+q(card)+'.querySelectorAll("[data-invoice-return]")].map(b=>b.dataset.invoiceReturn)'),[service,equipment]);
  await atPart();
  assert.equal(await evaluate(q(card)+'.querySelectorAll("[data-invoice-return]").length'),1);
  const priorDecision=await evaluate(q(card+' a[href*="signed-decision"]')+'.href');
  await call('Page.navigate',{url:priorDecision});
  const priorNote=workspace?'前案经办已说明服务范围':'补交现场服务验收记录后再核';
  await wait(q('#report-outcome')+'?.innerText.includes('+js(priorNote)+')','opening the exact prior human verdict');
  await atPart();
  if(workspace) {
    await fill('#chat-question','设备调试费这笔分配的发票在前案如何签收？');await click('#chat-send');
    await click('#chat-history-view');
    const turn='#chat-turns [data-ask-scope="'+equipment+'"]';
    await wait(q(turn+' [data-invoice-return]')+'?.isConnected','draft on a recorded answer');
    await click('#payment-row-nav [data-expense-tab="1"]');await click('#chat-history-view');
    await click(turn+' [data-invoice-return="'+equipment+'"]');
  } else await click(start);
  const draft='#review-return-items',choice=(host,key)=>host+' [data-return-member="'+key+'"] [data-return-finding="'+hit.id+'"] input';
  const checked=host=>evaluate('[...document.querySelectorAll('+js(host+' input:checked')+')].map(input=>input.value)');
  await wait('state.review?.returnPicker?.ready && '+q(choice(draft,equipment))+'?.checked','the exact named allocation is preselected');
  assert.deepEqual(await checked(draft),[hit.id+'@'+equipment]);
  const more=draft+' .optional-return-items';
  await click(more+' > summary');await click(choice(draft,service));
  assert.equal((await checked(draft)).length,2);
  await click(choice(draft,service));await click(more+' > summary');
  assert.deepEqual(await checked(draft),[hit.id+'@'+equipment]);
  await inspect(ctx,1440,draft,'invoice-return-selection');
  await size(ctx,390);await checkVisiblePageTools(ctx,'#review-dialog');await inspect(ctx,390,draft,'invoice-return-selection');
  await size(ctx,1440);
  if(workspace) {
    await click('#review-decision input[value=escalate]');await fill('#review-note','请第二位财务核对这张发票的申报用途。');
    await click('#submit-review');await wait('state.detail?.status==="in_review"','peer referral issued');
    await signedIn('admin');await call('Page.navigate',{url:paper+'?rev=1'});
    await wait(q('#payment-outcome .primary')+'?.textContent==="填写复核意见"','second reviewer opens the whole payment');
    await click('#payment-outcome .primary');await fill('#peer-decision','return');await click('#peer-findings input[value="'+hit.id+'"]');
    const peer='#peer-return-items';
    await wait(q(choice(peer,service))+'?.isConnected && '+q(choice(peer,equipment))+'?.isConnected','two separate outgoing items under one checked finding');
    assert.deepEqual(await checked(peer),[]);
    await click(choice(peer,equipment));
    await fill('#peer-note','请按所列事项补件。');await click('#peer-submit');
  } else {
    await fill('#reviewer','本单财务');await fill('#review-note','请按所列事项补件。');
    await click('#submit-review');
  }
  const version=workspace?2:1;
  await wait('state.bundle?.rev==='+version+' && state.bundle.payment_signoff?.decision==="return"','one whole-payment return is signed');
  const returned=await evaluate('state.bundle'),pins=[returned.sha256,returned.payment_signoff.sha256];
  await verifyArchive(ctx,api+version+'/bundle','current-returned',pins);
  await verifyArchive(ctx,api.replace(id+'/reports/',prior.case_id+'/reports/')+'2/bundle','prior-signed',[prior.report_hash,prior.signoff_hash]);
  const home=app+'reimbursements';
  await signedIn('employee');await call('Page.navigate',{url:home});
  const obligation='#reimbursements article:has([data-returned-payment="'+id+'"])';
  const allocated=obligation+' [data-return-allocation="'+equipment+'"]';
  await wait(q(allocated)+'?.isConnected','signed allocation appears even with only a generic cover note');
  const excerpt=await evaluate(q(obligation)+'.innerText');
  for(const phrase of ['请按所列事项补件','设备调试费','800.00']) assert.ok(excerpt.includes(phrase),phrase);
  assert.ok(!excerpt.includes('2,000.00'));
  const allocationLink=await evaluate(q(allocated)+'.href');
  for(const width of [1440,390]) {await size(ctx,width);await inspect(ctx,width,obligation,'employee-signed-allocation');}
  await call('Page.navigate',{url:allocationLink.replace(pins[1],'0'.repeat(64))});
  await wait(q('#supplement-family .return-location-error')+'?.getClientRects().length','changed signature never locates a different allocation');
  assert.equal(await evaluate(q('#supplement-family [data-located-return]')+'===null'),true);
  await call('Page.navigate',{url:allocationLink});
  const located='#supplement-family [data-located-return="'+equipment+'"]';
  await wait(q(located)+'===document.activeElement','an employee link opened on its own restores the signed fee');
  await call('Page.reload',{ignoreCache:true});
  await wait(q(located)+'===document.activeElement','reload preserves the original allocation and keyboard focus');
  await wait('state.detail?.can_review===false && state.detail.decisions.at(-1)?.return_items?.length===1','employee receives the one signed request');
  const decision=await evaluate('state.detail.decisions.at(-1)'),[item]=decision.return_items;
  assert.deepEqual([item.expense,item.amount,item.sources.map(s=>s.line)],[equipment,'800.00',[4,7]]);
  for(const privateText of [prior.case_id,priorNote,'prior/','2000.00']) assert.ok(!JSON.stringify(decision).includes(privateText));
  const own=await evaluate('Team.cases()');
  const denied=url=>evaluate('fetch('+js(url)+').then(r=>r.status)');
  assert.ok([403,404].includes(await denied(own+'/'+prior.case_id+'/reports/2')));
  assert.ok([403,404].includes(await denied(own+'/'+prior.case_id+'/documents/d02/pages/1')));
  await size(ctx,1440);await click('#supplement-family .panel-head button');
  const panel='#return-expense [data-return-finding="'+hit.id+'"]';
  await click(panel+' .return-source:last-child > summary');
  await wait(q(panel+' img')+'?.naturalWidth>0','employee opens the signed expense row');
  const image=new URL(await evaluate(q(panel+' img')+'.src'));
  assert.deepEqual(['return_rev','return_item','return_expense','return_ref'].map(k=>image.searchParams.get(k)),
    [String(version),hit.id,equipment,'expense-item/d02/p1/l7']);
  image.searchParams.set('return_expense',service);
  assert.equal(await denied(image.href),404);
  await size(ctx,390);await checkVisiblePageTools(ctx,'#upload-dialog');await inspect(ctx,390,panel,'invoice-return-original');
  await size(ctx,1440);
  if(variant!=='shared') await fill('[data-batch-line]:nth-child(3) [data-batch-field=invoice_id]',fixture.number);
  const mapping='#return-expense select[data-return-allocation="'+equipment+'"]';
  await evaluate(q(mapping)+'.focus()');
  await fill(mapping,await evaluate(q(mapping+' option[data-expense="3"][data-allocation="1"]')+'.value'));
  if(!await evaluate(q('#attachment-use-editor')+'.open')) await click('#attachment-use-editor > summary');
  await fill('#attachment-use-file','retain/d02');
  const oldTarget='#attachment-use-targets [data-use-expense="3"]:not([data-use-allocation])';
  if(variant!=='shared' && await evaluate(q(oldTarget)+'?.checked')) await click(oldTarget);
  if(!variant) {
    await upload([fixture.replacement]);
    await designate(2,'invoice','[data-use-expense="3"][data-use-allocation="1"]');
  }
  const note=variant==='shared'?'两项费用均沿用原发票。':variant==='unchecked'?'更正申报票号，本次沿用两份原件。':'已补交 800 元设备调试费的发票，现场服务费仍引用原票。';
  await fill('#supplement-note',note);await click('#submit-files');
  await wait('state.detail?.supplement_of?.id==='+js(id)+' || '+q('#upload-error')+'.textContent','corrected submission arrives',45000);
  assert.equal(await evaluate(q('#upload-error')+'.textContent'),'');
  const child=await evaluate('state.detail.id');
  await wait('state.detail?.id==='+js(child)+' && state.detail.status==="ready"','completed recheck awaits finance',90000);
  await call('Page.navigate',{url:home+'?return_view=progress'});
  const submitted='#reimbursements [data-submitted-payment="'+child+'"]';
  await wait(q(submitted)+'?.innerText.includes("待财务审核")','employee can follow the new whole payment');
  const recent=submitted+' + .claim-parent-link';
  await click(recent);
  await wait(q('#supplement-family [data-supplement-child="'+child+'"]')+'?.isConnected && '+q('#case-status')+'?.innerText==="已提交补件"','original return links to the submitted version');
  assert.equal(await evaluate(q('#supplement-family .panel-head button')+'===null'),true);
  await signedIn('auditor');await call('Page.navigate',{url:app+'desk?queue=pending_review'});
  const pendingRow='#case-list .ledger-row:has(.case-meta a[href*="'+id+'"])';
  await wait(q(pendingRow)+'?.innerText.includes("补件 · 原单 R'+version+'")','new payment arrives in finance pending queue with original return');
  await click(pendingRow+' .case-meta a');
  await wait('state.bundle?.rev==='+version+' && state.bundle.sha256==='+js(pins[0])+' && '+
    q('#report-outcome')+'?.innerText.includes("请按所列事项补件")','finance queue links to the actual signed decision');
  await call('Page.navigate',{url:workpaper(child)+'?rev=1&payrow=2&quality_fee='+equipment+'&quality_tab=rules'});
  await wait('state.bundle?.report?.supplement?.parent==='+js(id),'issued new workpaper',90000);
  const fresh=await evaluate('state.bundle'),follow=fresh.report.supplement;
  const [change]=(follow.return_items_followup || follow.peer_return_followup).items;
  if(variant) {
    const {checkUnresolvedInvoice}=await import('./supplement-review.mjs');
    await checkUnresolvedInvoice(ctx,{variant,fresh,change,version,pins,whole:workpaper(child)+'?rev=1'});
    return;
  }
  assert.equal(follow.signoff_hash,pins[1]);assert.equal(change.status,'ok');assert.equal(change.declaration.previous_line,3);
  assert.deepEqual(change.sources.map(s=>[s.doc,s.line]),[['d03',4],['d03',6]]);
  const sibling=fresh.report.findings.find(f=>f.rule==='I02' && f.evidence.includes(service));
  assert.equal(sibling.status,'risk');assert.ok(!sibling.evidence.includes(equipment));assert.ok(!fresh.payment_signoff);
  const section='#chat-inspection .quality-recheck';
  await call('Page.navigate',{url:workpaper(child)+'?rev=1'});
  await wait(q(section)+'?.dataset.recheckScope==="whole"','finance sees the whole supplement before selecting a fee');
  const headline=section+' .peer-return-comparison > summary';
  assert.match(await evaluate(q(headline)+'.innerText'),/设备调试费.*800\.00/);
  assert.equal(await evaluate(q(headline+' [data-recheck-count=ok]')+'.innerText'),'相符 1');
  assert.equal(await evaluate(q('#chat-inspection [data-recheck-signoff]')+'.innerText'),'待财务签收');
  const rest=fresh.report.findings.filter(f=>f.status!=='ok' && f.id!==change.finding);
  assert.equal(await evaluate('Number('+q(section+' [data-other-checks]')+'.dataset.otherChecks)'),rest.length);
  const lead=section+' [data-other-finding="'+sibling.id+'"]';
  const outstanding=new URL(await evaluate(q(lead)+'.href'));
  assert.equal(outstanding.searchParams.get('recheck_basis'),fresh.sha256);
  assert.equal(outstanding.searchParams.get('recheck_finding'),sibling.id);
  assert.equal(outstanding.searchParams.get('quality_fee'),service);
  assert.equal(await evaluate(q(section+' [data-other-finding]')+'.dataset.otherFinding'),sibling.id);
  assert.match(await evaluate(q(lead)+'.innerText'),/现场服务费.*2,000\.00/);
  await click(section+' .recheck-others-head button');
  assert.deepEqual((await evaluate('[...'+q(section)+'.querySelectorAll("[data-other-finding]")].map(n=>n.dataset.otherFinding)')).sort(),rest.map(f=>f.id).sort());
  const across=rest.find(f=>f.rule==='I02' && f.evidence.filter(k=>k.startsWith('payment/expense/')).length>1);
  const multiple=section+' [data-other-finding="'+across.id+'"]';
  const multiURL=new URL(await evaluate(q(multiple)+'.href'));
  assert.match(await evaluate(q(multiple)+'.innerText'),/2 笔分配/);
  assert.equal(multiURL.searchParams.has('quality_fee') || multiURL.searchParams.has('payrow'),false);
  await click(section+' .recheck-others-head button');
  await evaluate('document.querySelector("#chat-inspection").closest(".chat-scroll").scrollTop=0;window.scrollTo(0,0)');
  await inspect(ctx,1440,section,'finance-supplement-review','nearest');
  await size(ctx,390);await click('#payment-chat-open');
  await checkVisiblePageTools(ctx,'#payment-chat-drawer');
  await inspect(ctx,390,section,'finance-supplement-review','nearest');
  await click(lead);
  const exact='#chat-inspection [data-chat-finding="'+sibling.id+'"] > summary';
  await wait(q(exact)+'===document.activeElement','the outstanding check opens on the specific current allocation');
  assert.equal(await evaluate(q('#chat-ask-scope')+'.value'),service);
  assert.equal(await evaluate(q(section)+'===null'),true);
  await call('Page.reload',{ignoreCache:true});await wait(q(exact)+'===document.activeElement','reloading preserves the specific rule');
  await checkVisiblePageTools(ctx,'#payment-chat-drawer');
  await openFeedback(ctx);await fill('#walk-text','走查补件中现场服务费的同票检查。');await click('#walk-save');
  await wait('!'+q('#walk-dialog')+'.open','feedback saved on the open check');
  const feedback=await evaluate('api(Team.apiPath("/walkthrough")).then(d=>d.notes.find(n=>n.text==="走查补件中现场服务费的同票检查。")?.context)');
  assert.deepEqual([feedback.recheck_basis,feedback.recheck_finding,feedback.quality_fee],[fresh.sha256,sibling.id,service]);
  const back=await evaluate('import("/assets/walkthrough-context.js").then(m=>new URL(m.returnUrl('+js(feedback)+','+js(workspace || null)+'),location.href).href)');
  const wrong=new URL(outstanding);wrong.searchParams.set('quality_fee',equipment);
  await call('Page.navigate',{url:wrong.href});
  await wait(q('#chat-inspection .inspection-empty')+'?.innerText.includes("补件复核")','unrelated allocation link fails closed');
  assert.equal(await evaluate(q('#chat-inspection [data-chat-finding][open]')+'===null'),true);
  const stale=new URL(outstanding);stale.searchParams.set('recheck_basis','0'.repeat(64));
  await call('Page.navigate',{url:stale.href});
  await wait(q('#chat-inspection .inspection-empty')+'?.innerText.includes("补件复核")','mismatched report fingerprint shows an explicit location error');
  assert.equal(await evaluate(q('#chat-inspection [data-chat-finding][open]')+'===null'),true);
  await call('Page.navigate',{url:back});await wait(q(exact)+'===document.activeElement','feedback restores the same original finding and allocation');
  await call('Page.navigate',{url:multiURL.href});
  await wait(q('#chat-inspection [data-chat-finding="'+across.id+'"] > summary')+'===document.activeElement','a check covering multiple other allocations opens at whole-payment scope');
  assert.equal(await evaluate(q('#chat-ask-scope')+'.value'),'payment/request');
  await size(ctx,1440);
  await call('Page.navigate',{url:workpaper(child)+'?rev=1&expense_line=3&quality_tab=rules'});
  await wait(q(section)+'?.dataset.recheckScope==="payment/expense-line/3"','returned equipment requirement follows the fee tab');
  assert.equal(await evaluate(q(lead)+'===null'),true);
  await call('Page.navigate',{url:workpaper(child)+'?rev=1&payrow=2&quality_fee='+equipment+'&quality_tab=rules'});
  await wait(q(section)+'?.dataset.recheckScope==='+js(equipment),'the allocation keeps only applicable rechecks');
  const comparison='#chat-inspection .peer-return-comparison',check=comparison+' [data-return-comparison]';
  await click(comparison+' > summary');await click(check+' > summary');
  const returnedContext=await revisitRequirement(ctx,{old:change.returned,current:change.expense,basis:fresh.sha256,
    originRev:follow.rev,facet:check+' > summary',negative:true});
  const sourceRev=(follow.return_items_followup || follow.peer_return_followup).source_rev;
  const sourceNotes=[];
  for(const [token,edition,source] of [['previous.2',sourceRev,change.returned.sources[1]],['current.2',fresh.rev,change.sources[1]]])
    sourceNotes.push(await revisitSource(ctx,{card:check,old:change.returned,current:change.expense,basis:fresh.sha256,token,source,edition,fromQuote:true}));
  assert.notEqual(sourceNotes[0].href,sourceNotes[1].href);
  await inspect(ctx,1440,check+' a[data-located-recheck-source]','replacement-invoice-source','nearest');
  const links=await evaluate('[...'+q(check)+'.querySelectorAll("a")].map(a=>a.href)');
  const oldLine=links.find(a=>a.includes(id) && new URL(a).searchParams.get('walkline')==='7');
  const newLine=links.find(a=>a.includes(child) && new URL(a).searchParams.get('walkline')==='6');
  assert.equal(await evaluate('[...'+q(check)+'.querySelectorAll(".return-version a")].every(a=>a.checkVisibility())'),true);
  for(const [link,line,key] of [[oldLine,7,id],[newLine,6,child]]) {
    assert.match(new URL(link).searchParams.get('expense_rule'),/^F08-/);
    assert.equal(new URL(link).searchParams.get('rev'),String(key===id?(follow.return_items_followup || follow.peer_return_followup).source_rev:fresh.rev));
    await call('Page.navigate',{url:link});
    await wait('state.detail?.id==='+js(key)+' && '+q('#page-dialog')+'?.open && '+q('.located')+'?.textContent.includes("设备调试费")','signed fee row '+line);
  }
  await call('Page.navigate',{url:workpaper(child)+'?rev=1'});
  await wait('state.bundle?.report.case_id==='+js(child)+' && !'+q('#page-dialog')+'.open','finance signs the corrected whole payment');
  if(process.argv.includes('--repeat-payment-return')) {
    await evaluate('post(Team.cases()+"/"+state.detail.id+"/signoff",'+js({rev:1,decision:'return',reviewer:'经办财务',
      note:'请补充现场服务款的付款依据。',return_target:{kind:'expense_items',basis:fresh.sha256,
        findings:[{finding:sibling.id,expense:service}]}})+')');
    await signedIn('employee');await call('Page.navigate',{url:home+'?return_view=progress'});
    await wait(q(submitted)+'?.innerText.includes("财务再次退回")','employee sees the second return in supplement progress');
    await click(recent);
    await wait('state.detail?.id==='+js(child)+' && '+q('#supplement-family [data-located-return=whole]')+'?.isConnected',
      'progress opens the newly signed return on the child payment');
    const received=await evaluate('state.detail.decisions.at(-1)');
    assert.deepEqual(received.return_items.map(i=>[i.expense,i.amount]),[[service,'2000.00']]);
    assert.notEqual(received.return_signoff,pins[1]);
    await call('Page.navigate',{url:home+'?return_view=pending'});
    const current='#reimbursements article:has([data-returned-payment="'+child+'"])';
    await wait(q(current+' [data-return-allocation="'+service+'"]')+'?.isConnected','new request also arrives in employee to-dos');
    assert.equal(await evaluate(q(current+' [data-return-allocation="'+equipment+'"]')+'===null'),true);
    console.log('PASS · 补件再次退回时，员工从进度打开本次 2,000 元要求，前次 800 元仍留在原单');
    return;
  }
  for(const f of fresh.report.findings.filter(f=>f.status!=='ok')) {
    await evaluate('post(Team.cases()+"/"+state.detail.id+"/reports/1/review-log",'+js({key:crypto.randomUUID(),sha256:fresh.sha256,
      finding:f.id,action:'review',expected:0,reviewer:'本单财务',note:'隔离走查，已复核该项原件及前案用途。'})+')');
  }
  await call('Page.reload',{ignoreCache:true});
  await wait('state.bundle?.rev===1 && !PaymentReviewLog.pending(state.bundle).length','all open checks reviewed');
  await click('#payment-outcome .primary');await click('#review-decision input[value=approve]');
  if(!workspace) await fill('#reviewer','本单财务');
  await fill('#review-note','已复核补交的设备调试发票、现场服务的前案说明和整单资料。');await click('#submit-review');
  await wait('state.bundle?.payment_signoff?.decision==="approve"','new edition approved by finance');
  const signed=await evaluate('state.bundle.payment_signoff');
  await wait(q('#chat-inspection [data-recheck-signoff]')+'?.innerText==="财务已签收通过"','human signoff has its own state beside the issued AI suggestion');
  await verifyArchive(ctx,api.replace(id+'/reports/',child+'/reports/')+'1/bundle','supplement-approved',[fresh.sha256,signed.sha256]);
  await signedIn('employee');
  if(workspace) {
    await call('Page.navigate',{url:outstanding.href});
    await wait('state.detail?.id==='+js(child)+' && state.detail.can_review===false','employee opens own task under enterprise permissions');
    assert.equal(await evaluate(q('#payment-chat')+'.hidden && !state.bundle'),true);
    const response=await evaluate('post(Team.apiPath("/walkthrough"),{id:crypto.randomUUID().replaceAll("-",""),text:"核对这笔分配",context:'+js(feedback)+'}).then(()=>201,e=>e.status)');
    assert.equal(response,403);
    assert.equal(await evaluate('post(Team.apiPath("/walkthrough"),{id:crypto.randomUUID().replaceAll("-",""),text:"核对原要求",context:'+js(returnedContext)+'}).then(()=>201,e=>e.status)'),403);
    assert.equal(await evaluate('post(Team.apiPath("/walkthrough"),{id:crypto.randomUUID().replaceAll("-",""),text:"核对本次引文",context:'+js(sourceNotes[1].saved)+'}).then(()=>201,e=>e.status)'),403);
  }
  await call('Page.navigate',{url:home+'?return_view=progress'});
  await wait(q(submitted)+'?.innerText.includes("付款审核通过")','signed human outcome on the employee home');
  await click('#refresh-supplements');await wait(q(submitted)+'?.innerText.includes("付款审核通过")','refresh keeps the signed status');
  for(const width of [1440,390]) {await size(ctx,width);await inspect(ctx,width,submitted,'employee-supplement-progress');}
  await click(submitted);
  await wait('state.detail?.id==='+js(child)+' && '+q('#case-status')+'?.innerText==="付款审核通过"','employee reads the final whole-payment signoff');
  if(workspace) {
    const account=await evaluate('post("/api/auth/login",{login:"expense-outside",password:"synthetic-expenses-17"})');
    const outside=account.workspaces[0].id;
    assert.equal(await denied(priorDecision.replace(workspace,outside)),404);
    assert.equal(await denied(api.replace(workspace,outside)+version+'/return-items?basis='+returned.sha256),404);
    assert.ok([403,404].includes(await denied('/api/w/'+workspace+'/reimbursements/mine?return_view=progress')));
    assert.ok([403,404].includes(await denied('/api/w/'+outside+'/cases/'+child)));
  }
  const saved={prior:{id:prior.case_id,rev:2,basis:prior.report_hash,signoff:prior.signoff_hash,decision:prior.decision},
    returned:{id,rev:version,basis:pins[0],signoff:pins[1],finding:hit.id},approved:{id:child,rev:1,basis:fresh.sha256,signoff:signed.sha256}};
  await writeFile(join(process.env.AUDIT_UI_SHOTS || ctx.scratch,'pins.json'),JSON.stringify(saved));
  console.log('PASS · 同票问题按指定分配整单退回、员工核对本次原件、补件两版对照、财务签收');
}
