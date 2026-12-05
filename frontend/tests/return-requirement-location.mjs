import assert from 'node:assert/strict';
import {controls} from './payment-service-period.mjs';
import {checkVisiblePageTools,inspect,openFeedback,size} from './review-screen.mjs';

const js=JSON.stringify;
const q=s=>'document.querySelector('+js(s)+')';

// Exercise the recorder and its saved link after finance has opened one original requirement.
export async function revisitRequirement(ctx,{old,current,basis,originRev,facet,negative=false,pick=false}) {
  const {call,evaluate,wait}=ctx,{click,fill}=controls(ctx);
  const message='回访原退回 '+old.finding+' · '+old.expense;
  await openFeedback(ctx);
  if(pick) {await wait(q('#walk-pick')+'?.disabled===false','control picker ready');await click('#walk-pick');await click(facet);}
  await wait(q('#walk-location')+'?.textContent.includes('+js('原退回 R'+originRev)+')','recorder identifies the selected signed requirement');
  await fill('#walk-text',message);await click('#walk-save');
  await wait('!'+q('#walk-dialog')+'.open','requirement feedback saved');
  const saved=await evaluate('api(Team.apiPath("/walkthrough")).then(r=>r.notes.find(n=>n.text==='+js(message)+')?.context)');
  assert.deepEqual([saved.recheck_basis,saved.recheck_return,saved.recheck_origin],[basis,old.finding,old.expense]);
  assert.equal(saved.quality_fee,current || undefined);assert.equal(saved.payrow,current?.split('/')[2]);
  assert.equal(saved.recheck_finding,undefined);
  const place='#walk-history a[href*="recheck_return='+old.finding+'"][href*="recheck_origin='+encodeURIComponent(old.expense)+'"]';
  async function fromHistory() {
    await openFeedback(ctx);await click('#walk-saved');
    await wait(q(place)+'?.getClientRects().length','saved requirement link in walkthrough history');
    const href=await evaluate(q(place)+'.href');await click(place);return href;
  }
  const href=await fromHistory();
  await wait(q(facet)+'===document.activeElement','history opens the correct signed requirement');
  await call('Page.reload',{ignoreCache:true});
  await wait(q(facet)+'===document.activeElement','refresh restores the signed requirement and its disclosure');
  assert.equal(await evaluate(q('#chat-inspection .quality-recheck')+'.dataset.recheckScope'),current || 'whole');
  if(negative) {
    const location=new URL(href),[route,query]=location.hash.split('?');
    const wrong=new URLSearchParams(query);wrong.set('recheck_origin','payment/expense/1/99');location.hash=route+'?'+wrong;
    await call('Page.navigate',{url:location.href});
    await wait(q('#chat-inspection .inspection-empty')+'?.innerText.includes("补件复核")','a different original requirement cannot be substituted');
    assert.equal(await evaluate(q('#chat-inspection [data-return-comparison][open]')+'===null'),true);
    await call('Page.navigate',{url:href});
    await wait(q(facet)+'===document.activeElement','valid original requirement reopens');
    if(facet.endsWith(' > summary')) {
      await click(facet);
      await fromHistory();
      await wait(q(facet)+'===document.activeElement && '+q(facet)+'.parentElement.open','history restores a closed requirement even at the same URL');
    }
  }
  return saved;
}

export async function checkOriginalLocations(ctx,{id,first,hit,signedIn,app,workpaper,plain}) {
  const {call,evaluate,wait}=ctx,{click,fill}=controls(ctx);
  const keys=['payment/expense/2/1','payment/expense/2/2'];
  const reason=plain?'请补充整单说明。':'请分别说明两笔分配的票据用途。';
  const decision={rev:1,reviewer:'本单财务',decision:'return',note:reason};
  if(!plain) decision.return_target={kind:'expense_items',basis:first.sha256,findings:keys.map(expense=>({finding:hit.id,expense}))};
  await evaluate('post(Team.cases()+"/"+state.detail.id+"/signoff",'+js(decision)+')');
  await signedIn('employee');await call('Page.navigate',{url:app+'reimbursements'});
  await click('#reimbursements [data-returned-payment="'+id+'"]');
  await click('#supplement-family .panel-head button');await fill('#supplement-note','沿用原件，提交财务复核。');
  await click('#submit-files');await wait('state.detail?.supplement_of?.id==='+js(id)+' || '+q('#upload-error')+'.textContent','employee submits the signed requirements');
  assert.equal(await evaluate(q('#upload-error')+'.textContent'),'');
  const child=await evaluate('state.detail.id');
  await signedIn('auditor');const whole=workpaper(child)+'?rev=1';await call('Page.navigate',{url:whole});
  await wait('state.bundle?.report.supplement?.parent==='+js(id),'finance opens the issued supplement',90000);
  const bundle=await evaluate('state.bundle'),prior=bundle.report.supplement,area='#chat-inspection .quality-recheck';
  assert.equal(prior.report_hash,first.sha256);
  if(plain) {
    await click(area+' .recheck-note > summary');
    assert.equal(await evaluate(q(area+' .recheck-note p')+'.textContent'),reason);
    assert.equal(await evaluate(q(area+' [data-return-comparison]')+'===null'),true);
    await openFeedback(ctx);await wait(q('#walk-dialog')+'?.open','recorder opens on the whole-payment message');
    assert.equal(await evaluate(q('#walk-location')+'.textContent.includes("原退回 R")'),false);
    const invented={screen:'case',case_id:child,rev:1,quality_tab:'rules',recheck_basis:bundle.sha256,recheck_return:hit.id,recheck_origin:keys[1]};
    assert.equal(await evaluate('post(Team.apiPath("/walkthrough"),{id:crypto.randomUUID().replaceAll("-",""),text:"原单分项",context:'+js(invented)+'}).then(()=>201,e=>e.status)'),404);
    console.log('PASS · 整单留言保留财务原话，回访不会生成分配级退回要求');return;
  }
  const rows=prior.return_items_followup.items;
  assert.deepEqual(rows.map(c=>[c.returned.finding,c.returned.expense,c.expense]),keys.map(k=>[hit.id,k,k]));
  const root=area+' .peer-return-comparison';
  const cards=keys.map(k=>root+' [data-return-member="'+k+'"] [data-return-comparison="'+hit.id+'"]');
  for(const [i,width] of [[0,1440],[1,390]]) {
    await size(ctx,width);await call('Page.navigate',{url:whole});await wait(q(area)+'?.dataset.recheckScope==="whole"','whole payment with two uses of one signed check');
    if(width===390 && !await evaluate(q('#payment-chat-drawer')+'.open')) await click('#payment-chat-open');
    await click(root+' > summary');
    // On mobile, use the recorder's control picker to switch from the other open use of the same rule.
    for(const slot of (i?[i,1-i]:[1-i,i])) await click(cards[slot]+' > summary');
    const row=rows[i];await revisitRequirement(ctx,{old:row.returned,current:row.expense,basis:bundle.sha256,originRev:1,facet:cards[i]+' > summary',pick:width===390});
    assert.equal(await evaluate(q(cards[1-i])+'===null'),true);
    assert.ok((await evaluate(q(cards[i]+' > summary')+'.getAttribute("aria-label")')).includes(row.returned.payee));
    const links=await evaluate('[...'+q(cards[i])+'.querySelectorAll("a")].map(a=>a.href)');
    for(const caseId of [id,child]) assert.ok(links.some(h=>h.includes(caseId) && new URL(h).searchParams.get('walkline')===String(i?7:6)));
    if(width===390) await checkVisiblePageTools(ctx,'#payment-chat-drawer');
    await inspect(ctx,width,cards[i],'signed-requirement-location','nearest');
  }
  console.log('PASS · 同一原检查点名两笔分配，财务从两条意见分别回到 2,000 元和 800 元的两版原件');
}
