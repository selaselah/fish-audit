import assert from 'node:assert/strict';
import {controls} from './payment-service-period.mjs';
import {checkVisiblePageTools,inspect,size} from './review-screen.mjs';
import {verifyArchive} from './payment-signoff-holds.mjs';
import {revisitRequirement,revisitSource} from './return-requirement-location.mjs';

const js=JSON.stringify;
const q=s=>'document.querySelector('+js(s)+')';
const equipment='payment/expense/2/2',service='payment/expense/2/1';

export async function checkUnresolvedInvoice(ctx,{variant,fresh,change,version,pins,whole}) {
  const {call,evaluate,wait}=ctx,{click}=controls(ctx);
  const group='#chat-inspection .quality-recheck';
  assert.equal(change.expense,equipment);
  assert.equal(fresh.report.supplement.signoff_hash,pins[1]);
  const current=fresh.report.findings.find(f=>f.rule==='I02' && f.evidence.includes(service));
  assert.equal(current.status,'risk');
  if(variant==='shared') {
    assert.deepEqual([change.state,change.status,change.finding],['matched','risk',current.id]);
    assert.ok(current.evidence.includes(equipment));
  } else {
    assert.equal(change.state,'unchecked');
    assert.ok(!change.finding && !change.status && !current.evidence.includes(equipment));
  }
  await call('Page.navigate',{url:whole});
  await wait(q(group)+'?.dataset.recheckScope==="whole"','whole supplement comparison');
  const count=variant==='shared'?'attention':'unchecked';
  assert.equal(await evaluate(q(group+' [data-recheck-count="'+count+'"]')+'.innerText'),variant==='shared'?'仍有异常 1':'本版未出检查 1');
  assert.equal(await evaluate(q(group+' [data-recheck-count=ok]')+'===null'),true);
  const lead=group+' [data-other-finding="'+current.id+'"]';
  assert.equal(await evaluate(q(lead)+'.dataset.otherExpense'),service);
  const location=new URL(await evaluate(q(lead)+'.href'));
  assert.deepEqual(['recheck_basis','recheck_finding','quality_fee'].map(k=>location.searchParams.get(k)),[fresh.sha256,current.id,service]);
  if(variant==='shared') assert.match(await evaluate(q(lead)+'.innerText'),/同项其他分配/);
  await size(ctx,390);await click('#payment-chat-open');await checkVisiblePageTools(ctx,'#payment-chat-drawer');
  await evaluate('document.querySelector("#chat-inspection").closest(".chat-scroll").scrollTop=0');
  await inspect(ctx,390,group,'supplement-'+variant,'nearest');
  const issues=group+' .peer-return-comparison';
  await click(issues+' > summary');
  const check=issues+' [data-return-comparison="'+change.returned.finding+'"]';
  await click(check+' > summary');
  await revisitRequirement(ctx,{old:change.returned,current:change.expense,basis:fresh.sha256,originRev:version,facet:check+' > summary'});
  if(variant==='unchecked') {
    const links=await evaluate('[...'+q(check)+'.querySelectorAll("a")].map(a=>a.href)');
    assert.ok(links.some(h=>h.includes(fresh.report.supplement.parent) && h.includes('walkline=7')));
    assert.ok(!links.some(h=>h.includes(fresh.report.case_id)));
    const {href,saved}=await revisitSource(ctx,{card:check,old:change.returned,current:change.expense,basis:fresh.sha256,token:'previous.2',source:change.returned.sources[1],edition:1,fromQuote:true});
    const invalid={...saved,recheck_source:'current.1'};
    assert.equal(await evaluate('post(Team.apiPath("/walkthrough"),{id:crypto.randomUUID().replaceAll("-",""),text:"查看本版引文",context:'+js(invalid)+'}).then(()=>201,e=>e.status)'),404);
    await call('Page.navigate',{url:href.replace('recheck_source=previous.2','recheck_source=current.1')});
    await wait(q('#chat-inspection .inspection-empty')+'?.innerText.includes("补件复核")','missing current evidence is never replaced by a prior citation');
    assert.equal(await evaluate(q('#chat-inspection a[data-located-recheck-source]')+'===null'),true);
  }
  await call('Page.navigate',{url:whole});await wait(q(group)+'?.dataset.recheckScope==="whole"','return to all current anomalies');
  if(!await evaluate(q('#payment-chat-drawer')+'.open')) await click('#payment-chat-open');
  await click(lead);
  await wait(q('#chat-inspection [data-chat-finding="'+current.id+'"]')+'?.open && '+q('#chat-ask-scope')+'.value==='+js(service),
    'the other use opens the proper current check on its own allocation');
  assert.equal(await evaluate(q(group)+'===null'),true);
  if(variant==='shared') {
    const wrong=new URL(location);wrong.searchParams.set('quality_fee',equipment);
    await call('Page.navigate',{url:wrong.href});
    await wait(q('#chat-inspection .inspection-empty')+'?.innerText.includes("补件复核")','the already covered use of the shared check cannot masquerade as the other use');
    assert.equal(await evaluate(q('#chat-inspection [data-chat-finding][open]')+'===null'),true);
    await call('Page.navigate',{url:location.href});
    await wait(q('#chat-inspection [data-chat-finding="'+current.id+'"] > summary')+'===document.activeElement','valid shared location restores the uncovered use');
  }
  await size(ctx,1440);
  const base=await evaluate('new URL(Team.cases()+"/"+state.detail.id+"/reports/"+state.bundle.rev,location.origin).href');
  await verifyArchive(ctx,base+'/bundle','supplement-'+variant);
  console.log('PASS · 补件复核 · '+count+' · 原单 R'+version+' · 另一笔分配保留本轮检查');
}
