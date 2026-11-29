import assert from 'node:assert/strict';
import {browserInput,inspect,size} from './review-screen.mjs';

export async function checkPaymentQuality(ctx,cid) {
  const {root,call,evaluate,wait}=ctx, isolated=process.env.AUDIT_ISOLATED_QUALITY_ORIGIN;
  if (isolated) {
    assert.equal(root,isolated);
    assert.ok(!['8000','8010'].includes(new URL(root).port));
  }
  const json=async path=>{const r=await fetch(root+path);assert.equal(r.status,200);return r.json();};
  const base='/api/cases/'+cid, task=await json(base);assert.match(task.title,/^合成演练 · /u);
  const {report,rev}=await json(base+'/reports/'+(process.env.AUDIT_QUALITY_REV || task.rev));
  const findings=report.findings.filter(f=>['H04','H05'].includes(f.rule)), quality=findings.filter(f=>f.payment_quality);
  const h02=report.findings.find(f=>f.rule==='H02' && f.quality_comparison);
  const partial=report.findings.find(f=>f.rule==='H02' && f.reading_caveats);
  const current=quality.find(f=>f.rule==='H05') || quality[0], fixed=root+'/workpaper/'+cid+'?rev='+rev;
  const q=s=>'document.querySelector('+JSON.stringify(s)+')', visible=s=>q(s)+'?.getClientRects().length';
  const click=s=>evaluate(q(s)+'.click()'), go=url=>call('Page.navigate',{url});
  const history=new Map();
  async function revisionWithout(hasSource) {
    for (const n of task.revisions.map(r=>r.rev).filter(n=>n<rev).sort((a,b)=>b-a)) {
      if (!history.has(n)) history.set(n,(await json(base+'/reports/'+n)).report);
      if (!history.get(n).findings.some(hasSource)) return n;
    }
    return task.rev+1;
  }
  async function open(id) {
    await go(fixed+'&view=payment-checks&stage='+id);
    await wait(q('#performance-index')+'?.open && '+q('.scope-check-select')+'?.value==='+JSON.stringify(id),'specific issued installment '+id);
  }
  async function original(id,key) {
    const f=report.findings.find(x=>x.id===id),data=f.quality_comparison || f.payment_quality;
    const ref=data.fields[key],fact=report.graph.facts.find(x=>x.id===ref),limits=f.rule==='H02';
    const button=(limits?'#limits-':'#quality-')+id+'-'+key;
    assert.equal(await evaluate(q(button)+'.dataset.source'),ref);
    await click(button);
    await wait(q('#page-dialog')+'?.open && '+q('#page-content .located')+'?.dataset.fact==='+JSON.stringify(ref)+' && '+q('#page-content img')+'?.naturalWidth>0','source for '+key);
    assert.equal(await evaluate(q('#reader-revision')+'.textContent'),'R'+rev);
    assert.equal(await evaluate(q('#page-content .page-view')+'.dataset.doc'),fact.doc);
    assert.equal(await evaluate(q('#page-content .located')+'.dataset.fact'),fact.id);
    await evaluate(q('#page-dialog')+'.close()');
    assert.ok(await evaluate(limits?visible(button):q('#performance-index')+'.open'));
  }
  const noteKey=n=>'reading-'+n.doc+'-p'+n.page+'-l'+n.line;
  async function verifyDraft(card,f,notes) {
    const draft=card+' .quality-draft', expected=Boolean(notes?.length && report.policy.payment_quality==='acceptance-quality-payment-v4' &&
      rev===task.rev && task.status==='ready' && task.can_review!==false);
    assert.equal(Boolean(await evaluate(visible(draft))),expected,'supplement draft availability for '+f.id);
    if (!expected || !isolated) return;
    const n=notes[0], unit=report.graph.documents.find(d=>d.id===n.doc), pin=card.slice(1)+'-'+noteKey(n);
    const position=await evaluate('import("/assets/walkthrough-context.js").then(m=>m.captureContext('+
      (f.rule==='H02'?'null':q('#performance-index'))+','+q(draft)+'))');
    assert.equal(position.anchor,pin);
    const originalWidth=await evaluate('innerWidth');
    await size(ctx,390);await click(draft);
    await wait(q('#review-dialog')+'?.open && '+q('#review-decision input:checked')+'?.value==="return"','opens an editable return draft');
    const message=await evaluate(q('#review-note')+'.value');
    assert.ok(message.includes('R'+rev+' '+f.id) && message.includes('《'+unit.name+'》第 '+n.page+' 页第 '+n.line+' 行') && message.includes('原始记录'));
    assert.ok(await evaluate('document.activeElement==='+q('#review-note')));
    assert.ok(await evaluate(q('#review-note')+'.selectionStart===0 && '+q('#review-note')+'.scrollTop===0'));
    await inspect(ctx,390,'#review-dialog','measurement-draft');
    await evaluate(q('#review-note')+'.value+=" 请附仪器记录。";'+q('#review-dialog')+'.close()');
    await size(ctx,originalWidth);
    const after=await json(base);
    assert.deepEqual([after.status,after.rev,after.decisions],[task.status,task.rev,task.decisions]);
  }
  async function precisionPage(card,n,close=true) {
    const control=card+'-'+noteKey(n), ref='measurement-note/'+n.doc+'/p'+n.page+'/l'+n.line;
    await click(control);
    await wait(q('#page-dialog')+'?.open && '+q('#page-content .located')+'?.dataset.sourceRef==='+JSON.stringify(ref)+' && '+q('#page-content img')+'?.naturalWidth>0','printed precision note '+ref);
    assert.equal(await evaluate(q('#page-content .located blockquote')+'.textContent'),n.quote);
    const page=report.calls.pages.find(p=>p.doc===n.doc && p.page===n.page);
    const rects=page.measurement_note_rects[String(n.line)];
    const marks=await evaluate('[...document.querySelectorAll("#page-content .source-plane svg rect")].map(r=>["x","y","width","height"].map(k=>Number(r.getAttribute(k))))');
    assert.ok(rects.length);
    assert.deepEqual(marks,rects.map(([l,t,r,b])=>[l,t,r-l,b-t].map(v=>1000*v)));
    if (close) await evaluate(q('#page-dialog')+'.close()');
  }
  async function verifyLimits(card,comparison) {
    for (const [role,key] of [['contract','acceptance_criteria'],['inspection','inspection_basis']]) {
      const limit=comparison.limits[role], marker=card+'-'+key+' .quality-evaluation.'+limit.result;
      assert.ok(await evaluate(visible(marker)),key+' '+limit.result);
      const sign=['低于','小于','<'].includes(limit.operator)?'<':['高于','大于','>'].includes(limit.operator)?'>':
        ['不高于','不超过','至多','≤'].includes(limit.operator)?'≤':'≥';
      const label=(limit.name===comparison.observed.name?'':limit.name+' ')+sign+' '+limit.limit+' '+limit.unit;
      assert.equal(await evaluate(q(card+'-'+key+' strong')+'.textContent'),label);
      if (limit.result==='excluded_boundary') assert.match(await evaluate(q(marker)+'.textContent'),/等于[上下]限.*未满足/u);
      if (limit.result==='reading_required') assert.equal(await evaluate(q(marker)+'.textContent'),'原始读数待核');
    }
    for (const n of comparison.reading_notes || []) await precisionPage(card,n);
  }
  async function recordAcceptanceFeedback() {
    await go(fixed+'&view=acceptance-limits');
    const button='#limits-'+h02.id+'-inspection_basis';
    await wait(visible(button),'acceptance control');
    await click('#walk-launch');await wait(q('#walk-dialog')+'?.open && !'+q('#walk-save')+'.disabled','record a note on the acceptance finding');
    await evaluate(q('#walk-text')+'.value="想在这项验收核对上加一个补件入口。";'+q('#walk-text')+'.dispatchEvent(new Event("input"))');
    await click('#walk-save');await wait('!'+q('#walk-dialog')+'.open','store a note on the visible acceptance comparison');
    const [generalLimit]=(await json('/api/walkthrough')).notes;
    assert.equal(generalLimit.context.anchor,'limits-'+h02.id);
    assert.deepEqual(generalLimit.context.params,{view:'acceptance-limits'});
    await click('#walk-launch');await wait(q('#walk-dialog')+'?.open && !'+q('#walk-save')+'.disabled','record a note on an individual limit');
    const opinion='请核对这份验收单采用的限值。';
    await evaluate(q('#walk-text')+'.value='+JSON.stringify(opinion)+';'+q('#walk-text')+'.dispatchEvent(new Event("input"))');
    await click('#walk-pick');await browserInput(ctx).tap(q(button));
    await wait(q('#walk-dialog')+'.open && '+q(button)+'.classList.contains("walk-selected")','selected inspection limit');
    await inspect(ctx,390,'#walk-dialog','limits-feedback');
    await click('#walk-save');await wait('!'+q('#walk-dialog')+'.open','store a limit-specific walkthrough opinion');
    const [entry]=(await json('/api/walkthrough')).notes;
    assert.deepEqual(entry.context.params,{view:'acceptance-limits'});assert.equal(entry.context.anchor,button.slice(1));
    assert.match(entry.context.target,/检验依据.*第 1 页.*行/u);assert.equal(entry.context.rev,rev);
    const absent=await revisionWithout(f=>f.id===h02.id && f.quality_comparison?.fields?.inspection_basis);
    for (const [context,status] of [[{...entry.context,rev:absent},404],[{...entry.context,params:{finding:h02.id}},400]]) {
      const res=await fetch(root+'/api/walkthrough',{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({id:'c'.repeat(32),text:opinion,context})});assert.equal(res.status,status);
    }
    await go(root+'/app#desk');await wait(visible('#desk'),'desk before opening the limits note');
    await click('#walk-launch');await wait(q('#walk-dialog')+'?.open && !'+q('#walk-saved')+'.disabled','notebook');
    await click('#walk-saved');await wait(visible('#walk-history li a'),'recorded limit note');
    await click('#walk-history li a');await wait(q(button)+'?.classList.contains("walk-mark") && '+visible(button),'return to the recorded inspection limit');
    await original(h02.id,'inspection_basis');
    if (h02.quality_comparison.reading_notes?.length) await recordPrecisionFeedback('#limits-'+h02.id,h02.quality_comparison.reading_notes[0]);
  }
  async function recordPrecisionFeedback(card,n) {
    const target=card+'-'+noteKey(n);
    await click('#walk-launch');await wait(q('#walk-dialog')+'?.open && !'+q('#walk-save')+'.disabled','note on the precision control');
    await evaluate(q('#walk-text')+'.value="请补未取整的检测记录。";'+q('#walk-text')+'.dispatchEvent(new Event("input"))');
    await click('#walk-pick');await browserInput(ctx).tap(q(target));
    await wait(q('#walk-dialog')+'.open && '+q(target)+'.classList.contains("walk-selected")','precision note selected');
    await inspect(ctx,390,'#walk-dialog','precision-feedback');
    await click('#walk-save');await wait('!'+q('#walk-dialog')+'.open','precision control saved');
    const [stored]=(await json('/api/walkthrough')).notes;assert.equal(stored.context.anchor,target.slice(1));
    assert.deepEqual(stored.context.params,{view:'acceptance-limits'});
    const path=await evaluate('import("/assets/walkthrough-context.js").then(m=>m.returnUrl('+JSON.stringify(stored.context)+'))');
    await go(root+path);await wait(q(target)+'?.classList.contains("walk-mark") && '+visible(target),'precision control pin restored');
    await precisionPage(card,n,false);
    await inspect(ctx,390,'#page-dialog','precision-original');
    await click('#walk-launch');await wait(q('#walk-dialog')+'?.open && !'+q('#walk-save')+'.disabled','note on original precision line');
    await evaluate(q('#walk-text')+'.value="核对这一行的舍入说明。";'+q('#walk-text')+'.dispatchEvent(new Event("input"))');
    await click('#walk-save');await wait('!'+q('#walk-dialog')+'.open','save original precision source');
    const [entry]=(await json('/api/walkthrough')).notes;
    const raw='measurement-note/'+n.doc+'/p'+n.page+'/l'+n.line;
    assert.equal(entry.context.raw_ref,raw);assert.equal(entry.context.rev,rev);
    const dest=await evaluate('import("/assets/walkthrough-context.js").then(m=>m.returnUrl('+JSON.stringify(entry.context)+'))');
    await go(root+dest);await wait(q('#page-dialog')+'?.open && '+q('#page-content .located')+'?.dataset.sourceRef==='+JSON.stringify(raw),'exact precision line after reopening');
    const absent=await revisionWithout(f=>(f.quality_comparison?.reading_notes || f.reading_caveats)?.some(row=>noteKey(row)===noteKey(n)));
    for (const context of [{...stored.context,anchor:target.slice(1)+'0'},{...entry.context,rev:absent}]) {
      const res=await fetch(root+'/api/walkthrough',{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({id:'d'.repeat(32),text:'定位核验',context})});assert.equal(res.status,404);
    }
  }
  async function confirmIsolatedReturn() {
    assert.equal(root,isolated);
    assert.ok(!['8000','8010'].includes(new URL(root).port));
    const item=h02 || partial, n=(item.quality_comparison?.reading_notes || item.reading_caveats)[0];
    const card='#limits-'+item.id, draft=card+' .quality-draft', target=card+'-'+noteKey(n);
    await go(fixed+'&view=acceptance-limits');await wait(visible(draft),'draft on the current paper');
    await click('#walk-launch');await wait(q('#walk-dialog')+'?.open && !'+q('#walk-save')+'.disabled','note on the supplement action');
    await evaluate(q('#walk-text')+'.value="希望保留补件所据的行号。";'+q('#walk-text')+'.dispatchEvent(new Event("input"))');
    await click('#walk-pick');await browserInput(ctx).tap(q(draft));await wait(q('#walk-dialog')+'.open','selected draft action');
    await click('#walk-save');await wait('!'+q('#walk-dialog')+'.open','saved durable direction');
    const [note]=(await json('/api/walkthrough')).notes;assert.equal(note.context.anchor,target.slice(1));
    const dest=await evaluate('import("/assets/walkthrough-context.js").then(m=>m.returnUrl('+JSON.stringify(note.context)+'))');
    await click(draft);await wait(q('#review-dialog')+'.open && '+q('#review-decision input:checked')+'.value==="return"','return decision');
    await evaluate(q('#reviewer')+'.value="隔离演练复核员";'+q('#review-note')+'.value+=" 请附检测记录编号。"');
    const message=await evaluate(q('#review-note')+'.value');
    await click('#submit-review');
    await wait('!'+q('#review-dialog')+'.open && '+visible('#supplement-family button'),'human-confirmed return can receive documents');
    const after=await json(base);
    assert.equal(after.status,'closed');assert.equal(after.decisions.length,1);assert.equal(after.decisions[0].decision,'return');assert.equal(after.decisions[0].note,message);
    await click('#supplement-family button');await wait(q('#upload-dialog')+'.open','open normal supplement intake');
    assert.ok((await evaluate(q('#return-reason')+'.textContent')).includes(message));
    assert.equal(await evaluate('document.querySelectorAll("#retain-files input:checked").length'),report.graph.documents.length);
    await go(root+dest);await wait(q(target)+'?.classList.contains("walk-mark") && '+visible(target),'restore note after the task was returned');
    assert.equal(await evaluate(q(draft)+'===null'),true);
    await precisionPage(card,n);
  }
  // The real report and its installment picker expose the same control, including unknown-designation receipts.
  await open((current || findings.at(-1)).id);
  for (const f of findings) {
    if (!await evaluate('[...'+q('.scope-check-select')+'.options].some(o=>o.value==='+JSON.stringify(f.id)+')')) {
      await click('#performance-index .scope-filters button:last-child');
    }
    await evaluate('(()=>{const s='+q('.scope-check-select')+';s.value='+JSON.stringify(f.id)+';s.dispatchEvent(new Event("change"));})()');
    const card='#quality-'+f.id, data=f.payment_quality;
    assert.equal(await evaluate(q('[data-quality-finding]')+'?.id || null'),data?card.slice(1):null,f.id);
    if (!data) continue;
    assert.equal(await evaluate(q(card)+'?.dataset.rev'),String(rev));
    const observed=data.comparison?.observed || {value:data.measure.observed,unit:data.measure.unit};
    assert.equal(await evaluate(q(card+' .measured strong')+'.textContent'),observed.value+' '+observed.unit);
    if (data.comparison) {
      await verifyLimits(card,data.comparison);
      await verifyDraft(card,f,data.comparison.reading_notes);
      await original(f.id,'inspection_basis');
    }
    if (data.payment) {
      const days=data.payment.days;
      assert.equal(await evaluate(q(card+' .quality-order')+'.textContent'),days?'回单'+(days<0?'早 ':'晚 ')+Math.abs(days)+' 天':'同日，先后待核');
      await original(f.id,'paid_on');
    }
  }
  if (h02) {
    const card='#limits-'+h02.id, selector='[data-finding="'+h02.id+'"] .finding-disclosure > summary';
    await go(fixed);await wait(visible(selector),'acceptance in the ordinary findings ledger');
    await click(selector);await wait(visible(card),'limits on the ordinary acceptance finding');
    const picked=await evaluate('import("/assets/walkthrough-context.js").then(m=>m.captureContext(null,'+q(card+'-inspection_basis')+'))');
    assert.deepEqual(picked.params,{view:'acceptance-limits'});assert.equal(picked.anchor,card.slice(1)+'-inspection_basis');
    await go(fixed+'&view=acceptance-limits');
    await wait(visible(card),'issued acceptance limits');
    await verifyLimits(card,h02.quality_comparison);
    await verifyDraft(card,h02,h02.quality_comparison.reading_notes);
    const {contract,inspection}=h02.quality_comparison.limits;
    const strictSigns={'低于':'<','小于':'<','<':'<','高于':'>','大于':'>','>':'>'};
    const millionths=value=>{
      const [whole,fraction='']=value.split('.');
      return BigInt(whole+fraction.padEnd(6,'0'));
    };
    const mayAgree=Boolean(strictSigns[contract.operator]) && strictSigns[contract.operator]===strictSigns[inspection.operator] &&
      contract.result==='within' && inspection.result==='within' && contract.unit===inspection.unit &&
      contract.name===inspection.name && millionths(contract.limit)===millionths(inspection.limit);
    const withMatchingFinding=await evaluate(`(()=>{
      const paper=structuredClone(state.bundle.report);
      const finding=paper.findings.find(f=>f.quality_comparison);
      const node=paper.graph.nodes.find(n=>n.id==='finding/'+finding.id);
      finding.status='ok';
      node.status='ok';
      return Boolean(PaymentQuality.bind(finding,paper));
    })()`);
    assert.equal(withMatchingFinding,mayAgree);
    if (h02.quality_comparison.reading_notes?.length) {
      for (const fault of ['claim','line','coordinates','method']) {
        const mutation={claim:'v.limits.contract.result="excluded_boundary";',line:'v.reading_notes[0].quote="另一行";',
          coordinates:'delete p.calls.pages.find(c=>c.measurement_note_rects).measurement_note_rects;',method:'p.policy.version="2026.11.28.9";'}[fault];
        assert.equal(await evaluate('(()=>{const p=structuredClone(state.bundle.report),h=p.findings.find(f=>f.quality_comparison),v=h.quality_comparison;'+mutation+'return PaymentQuality.bind(h,p)===null})()'),true,fault);
      }
    }
    for (const key of ['measured_result','acceptance_criteria','inspection_basis','acceptance_result']) await original(h02.id,key);
    for (const width of [320,390,768,820,1024,1440]) {
      await size(ctx,width);
      assert.ok(await evaluate('[...'+q(card)+'.querySelectorAll("button")].every(b=>{const r=b.getBoundingClientRect();return r.width>=44 && r.height>=44 && r.left>=-1 && r.right<=innerWidth+1})'),'acceptance controls at '+width);
      await inspect(ctx,width,card,'limits-'+cid.slice(0,8));
    }
  } else if (partial) {
    const card='#limits-'+partial.id, [n]=partial.reading_caveats;
    await go(fixed+'&view=acceptance-limits');await wait(visible(card),'reading with incomplete acceptance scope');
    assert.equal(await evaluate(q(card+' .quality-limits')+'===null'),true);
    await precisionPage(card,n);
    await verifyDraft(card,partial,partial.reading_caveats);
    for (const width of [320,390,768,820,1024,1440]) {
      await size(ctx,width);await inspect(ctx,width,card,'incomplete-'+cid.slice(0,8));
    }
    if (isolated) {await size(ctx,390);await recordPrecisionFeedback(card,n);}
  } else {
    await go(fixed+'&view=acceptance-limits');
    await wait(q('#case-panel')+'?.textContent.includes("本版未出具合同与验收单的双限值对照")','no dual comparison on this edition');
    assert.equal(await evaluate(q('[data-limit-finding]')+'===null'),true);
  }
  if (!current) {
    if (h02 && isolated) {
      await size(ctx,390);
      await recordAcceptanceFeedback();
      const end=await json(base);
      assert.deepEqual([end.status,end.rev,end.decisions],[task.status,task.rev,task.decisions]);
    }
    if (process.env.AUDIT_EXERCISE_MEASUREMENT_RETURN==='1') await confirmIsolatedReturn();
    console.log('PASS · R'+rev+(partial?' · incomplete scope, qualified original reading and fixed-version feedback':h02?' · acceptance sources and fixed-version feedback':' · scoped findings retain their ordinary sources'));return;
  }
  const id=current.id, card='#quality-'+id, data=current.payment_quality;
  await go(fixed);
  const summary='[data-finding="'+id+'"] .finding-disclosure > summary';
  await wait(q(summary)+'?.textContent','installment in the ordinary findings ledger');
  await click(summary);
  const jump='[data-finding="'+id+'"] a[href*="view=payment-checks"][href*="stage='+id+'"]';
  await wait(q(jump)+'?.href','quality comparison on the ordinary finding');
  await click(jump);await wait(visible(card)+' && '+q('#performance-index')+'.open','ordinary finding to comparison');
  for (const key of ['acceptance_criteria','measured_result',...(data.accepted_on?['accepted_on']:[])]) await original(id,key);
  const folded=data.payment?'transfer_status':'acceptance_scope';
  await click(card+' summary');
  const basis=report.graph.facts.find(f=>f.id===data.fields.inspection_basis).source_line.text;
  if (!data.comparison) assert.equal(await evaluate(q(card+'-inspection_basis strong')+'.textContent'),basis.slice(basis.search(/[:：]/u)+1));
  await original(id,folded);await click(card+' summary');
  for (const width of [320,390,768,820,1024,1440]) {
    await size(ctx,width);
    assert.ok(await evaluate('[...'+q(card)+'.querySelectorAll("summary,button")].filter(n=>n.getClientRects().length).every(n=>{const r=n.getBoundingClientRect();return r.width>=44 && r.height>=44 && r.left>=-1 && r.right<=innerWidth+1})'),'controls at '+width);
    await inspect(ctx,width,card,'quality-'+cid.slice(0,8));
  }
  const corrupted=await evaluate('(()=>{const checks=[];for(const fault of ["edge","line","amount","method","date"]){const p=structuredClone(state.bundle.report);const i=p.findings.find(f=>f.id==='+JSON.stringify(id)+');const v=i.payment_quality;if(fault==="edge")p.graph.edges=p.graph.edges.filter(e=>e.type!=="acceptance_reading_for_payment");if(fault==="line")p.graph.payment_quality_sources.rows.find(r=>r.facts.includes(v.fields.measured_result)).line++;if(fault==="amount"){if(v.comparison)v.comparison.observed.value="1";else v.measure.observed="1"}if(fault==="method")delete p.policy.code_sha256["payment_quality.py"];if(fault==="date")v.accepted_on="1900-02-01";checks.push(PaymentQuality.bind(i,p)===null)}return checks})()');
  assert.deepEqual(corrupted,[true,true,true,true,true]);
  if (h02) {
    for (const fault of ['stage-inspection','h02-contract','h02-edge','h02-field']) {
      assert.equal(await evaluate('(()=>{const p=structuredClone(state.bundle.report),h=p.findings.find(f=>f.quality_comparison),i=p.findings.find(f=>f.id==='+JSON.stringify(id)+');'+
        ({'stage-inspection':'i.payment_quality.comparison.limits.inspection.result="altered";','h02-contract':'h.quality_comparison.limits.contract.limit="999";',
          'h02-edge':'p.graph.edges=p.graph.edges.filter(e=>e.type!=="measured_against_inspection_limits");',
          'h02-field':'h.quality_comparison.fields.inspection_basis=h.quality_comparison.fields.acceptance_criteria;'}[fault])+
        'return PaymentQuality.bind(i,p)===null})()'),true,fault);
    }
  }
  if (isolated) {
    assert.deepEqual((await json('/api/walkthrough')).notes,[]);
    // Pick a recorded field while the payment modal is open. Its own stage can differ from the route's initial selection.
    const last=quality.at(-1), fid=last.id, target='#quality-'+fid+'-measured_result';
    await open(id);await size(ctx,390);
    if (id!==fid) await evaluate('(()=>{const s='+q('.scope-check-select')+';s.value='+JSON.stringify(fid)+';s.dispatchEvent(new Event("change"));})()');
    await click('#walk-launch');await wait(q('#walk-dialog')+'?.open && !'+q('#walk-save')+'.disabled','start a note');
    const general='希望这笔付款的审批记录也能在此核对。';
    await evaluate(q('#walk-text')+'.value='+JSON.stringify(general)+';'+q('#walk-text')+'.dispatchEvent(new Event("input"))');
    await click('#walk-save');await wait('!'+q('#walk-dialog')+'.open','save a note without selecting a control');
    const [ordinary]=(await json('/api/walkthrough')).notes;
    assert.deepEqual(ordinary.context.params,{view:'payment-checks',stage:fid});
    assert.equal(ordinary.context.anchor,'quality-'+fid);assert.equal(ordinary.text,general);
    await click('#walk-launch');await wait(q('#walk-dialog')+'?.open && !'+q('#walk-save')+'.disabled','start a field note');
    const opinion='希望在终验实测旁也显示检验依据。';
    await evaluate(q('#walk-text')+'.value='+JSON.stringify(opinion)+';'+q('#walk-text')+'.dispatchEvent(new Event("input"))');
    await click('#walk-pick');await browserInput(ctx).tap(q(target));
    await wait(q('#walk-dialog')+'.open && '+q(target)+'.classList.contains("walk-selected")','pin the measured result');
    await inspect(ctx,390,'#walk-dialog','quality-feedback');
    await click('#walk-save');await wait('!'+q('#walk-dialog')+'.open','save the walkthrough note');
    const [note]= (await json('/api/walkthrough')).notes;
    assert.deepEqual(note.context.params,{view:'payment-checks',stage:fid});
    assert.equal(note.context.anchor,target.slice(1));assert.match(note.context.target,/(?:终验实测|验收单读数).*第 1 页.*行/u);
    assert.equal(note.context.case_id,cid);assert.equal(note.context.rev,rev);
    const stage=quality.find(f=>f.rule==='H04').id;
    const absent=await revisionWithout(f=>f.id===fid && f.payment_quality?.fields?.measured_result);
    for (const [context,status] of [[{...note.context,rev:absent},404],
      [{...note.context,anchor:'quality-'+stage+'-paid_on',params:{view:'payment-checks',stage}},404],
      [{...note.context,params:{view:'payment-checks',stage}},400]]) {
      const res=await fetch(root+'/api/walkthrough',{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({id:'e'.repeat(32),text:opinion,context})});
      assert.equal(res.status,status);
    }
    assert.equal((await json('/api/walkthrough')).notes.length,2);
    await go(root+'/app#desk');
    await wait(visible('#desk')+' && '+visible('#desk-feedback > #walk-launch'),'desk recorder after removing the open workpaper dialog');
    await click('#walk-launch');await wait(q('#walk-dialog')+'?.open && !'+q('#walk-saved')+'.disabled','notebook');
    await click('#walk-saved');await wait(visible('#walk-history li a'),'saved version and original');
    await evaluate('Object.defineProperty(navigator.clipboard,"writeText",{configurable:true,value:async text=>{window.qualityHandoff=text}});true');
    await browserInput(ctx).tap(q('#walk-copy'));await wait('typeof window.qualityHandoff==="string"','copy to Codex');
    const dest=await evaluate(q('#walk-history li a')+'.href'), handoff=await evaluate('window.qualityHandoff');
    assert.ok(handoff.includes(dest) && handoff.includes(opinion) && handoff.includes(general) && handoff.includes(note.context.target));
    await click('#walk-history li a');
    await wait(q(target)+'?.classList.contains("walk-mark") && '+visible(target),'return to same case, revision and receipt');
    await original(fid,'measured_result');
    // A field nested in a collapsed disclosure is restored even if the issued paper takes over six seconds to load.
    const deferred='#quality-'+fid+'-'+folded;
    await click('#quality-'+fid+' summary');
    const back=await evaluate('import("/assets/walkthrough-context.js").then(m=>m.returnUrl(m.captureContext('+q('#performance-index')+','+q(deferred)+')))');
    const delay=await call('Page.addScriptToEvaluateOnNewDocument',{source:'const normal=window.fetch;window.fetch=async(...args)=>{const r=await normal(...args);if(String(args[0]).includes("/reports/'+rev+'"))await new Promise(done=>setTimeout(done,6500));return r;};'});
    await go(root+back);
    await wait(q(deferred)+'?.classList.contains("walk-mark") && '+visible(deferred),'late report expands and pins the same source field',30000);
    await call('Page.removeScriptToEvaluateOnNewDocument',{identifier:delay.identifier});
    await original(fid,folded);
    if (h02) await recordAcceptanceFeedback();
    const end=await json(base);assert.deepEqual([end.status,end.rev,end.decisions],[task.status,task.rev,task.decisions]);
  }
  if (process.env.AUDIT_EXERCISE_MEASUREMENT_RETURN==='1') await confirmIsolatedReturn();
  console.log('PASS · R'+rev+' · '+quality.length+' installment and receipt comparisons, original lines, six widths'+(isolated?', note and Codex handoff':''));
}
