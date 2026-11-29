import assert from 'node:assert/strict';
import {browserInput,inspect,size} from './review-screen.mjs';

async function checkPriorityReview(ctx,task,report,path,rev) {
  const {call,evaluate,wait}=ctx,{click,key}=browserInput(ctx),q=s=>'document.querySelector('+JSON.stringify(s)+')';
  await call('Page.navigate',{url:path});
  await wait(q('.conclusion-panel')+' && state.bundle?.rev==='+rev,'issued workpaper overview');
  const signoff=q('.paper-outcome-head .primary'), source='.queue-sources', next=q('.queue-step:last-child');
  const editable=task.status==='ready' && task.rev===rev && !task.decisions.some(d=>d.rev===rev);
  assert.equal(await evaluate('!!'+signoff),editable);
  for (const width of [1440,390,320]) {
    await size(ctx,width);await evaluate('window.scrollTo(0,0)');
    if (editable) assert.ok(await evaluate(signoff+'.getBoundingClientRect().bottom<=innerHeight'),'signoff in the first screen at '+width);
  }
  const queue=['issue','risk','missing'].flatMap(status=>report.findings.filter(f=>f.status===status));
  for (const [i,finding] of queue.entries()) {
    const row=report.graph.signature_purposes?.rows.find(s=>finding.signature_purposes?.includes(s.id) && s.report_reference?.coverage);
    const ref=row?.report_reference,c=ref?.coverage,r=c?.readings, outside=r?.state==='outside', identity=r?.state==='identity';
    const item=outside?r.rows.find(n=>n.within===false):identity?r.rows.find(n=>n.on_receipt===false):c?.state==='short'?c.report_rows.count:null;
    if (!item) assert.equal(await evaluate(q(source)),null,'no uncited exception for '+finding.id);
    else {
      const raw='inspection-report-line/'+ref.candidates[0].doc+'/p1/l'+item.line;
      const basis=outside?c.basis.contract_limit:identity?c.basis.received_serials:c.basis.clause;
      const buttons=[['[data-inspection-line]','data-source-ref',raw,item.quote],['[data-inspection-basis]','data-fact',basis.fact,basis.quote]];
      assert.equal(await evaluate(q(source)+'.dataset.priorityFinding'),finding.id);
      assert.match(await evaluate(q(source+' h3')+'.textContent'),outside?(r.limit.operator==='≤'?/高于合同上限/u:/低于合同下限/u):identity?/编号/u:/台数/u);
      if (identity) assert.doesNotMatch(await evaluate(q(source)+'.textContent'),/高于|低于|超限|合同 [≤≥]/u);
      if (!i) {
        const detail=q('.paper-procedure-details'), summary=q('.paper-procedure-details > summary');
        assert.equal(await evaluate(detail+'.open'),false);
        await click(summary);await wait(detail+'.open && '+q('.phase-choices')+'?.getBoundingClientRect().height>0','installment register expands');
        await click(summary);await wait('!'+detail+'.open','return to priority review');
        assert.equal(await evaluate('(()=>{const r=structuredClone(state.bundle.report);r.calls.expert.input.procedures=[];return Boolean(SignaturePurposes.priorityComparison(r,r.findings.find(f=>f.id==='+JSON.stringify(finding.id)+')))})()'),false);
      }
      for (const [selector,attribute,refId,quote] of buttons) {
        const control=q(source+' '+selector);
        assert.equal(await evaluate(control+'.title'),quote);
        if (i) continue;
        await evaluate(control+'.focus()');await key('Enter');
        await wait(q('#page-dialog[open] .located['+attribute+'="'+refId+'"] blockquote')+'?.textContent==='+JSON.stringify(quote),'overview opens cited original');
        await key('Escape');await wait('!'+q('#page-dialog')+'.open','return to overview');
      }
    }
    if (i+1<queue.length) {
      if (!i) await evaluate(next+'.scrollIntoView({block:"end",behavior:"instant"})');
      await click(next);
    }
  }
  if (await evaluate('!!'+q('.paper-procedure-details #reader-view-contract-dates #contract-calendar'))) {
    await call('Page.navigate',{url:path+'&view=calendar'});
    const pane='.paper-procedure-details[open] #reader-view-contract-dates:not([hidden]) #contract-calendar';
    await wait(q(pane)+'?.getBoundingClientRect().height>0','direct link opens the archived contract dates');
    await call('Page.navigate',{url:ctx.root+'/app?walkat=contract-calendar#case/'+report.case_id+'?rev='+rev+'&walktab=report'});
    await wait(q(pane+'.walk-mark')+'?.getBoundingClientRect().height>0','saved control opens its original workpaper section and reader tab');
  }
  await size(ctx,1440);
}

async function checkRevisionPair(ctx,report,path,rev,title) {
  const {call,evaluate,wait}=ctx, {click,key}=browserInput(ctx);
  const q=s=>'document.querySelector('+JSON.stringify(s)+')';
  const rows=report.graph.signature_purposes.rows;
  const fields=title.includes('数量签认在后')?['QualityReview','SyntheticApproval']:['SyntheticApproval','QualityReview'];
  assert.deepEqual(rows.map(r=>[r.field,r.revision,r.coverage]),[
    [fields[0],2,'ENTIRE_REVISION'],[fields[1],3,'ENTIRE_FILE']]);
  assert.notEqual(rows[0].certificate_sha256,rows[1].certificate_sha256);
  for (const f of report.findings.filter(f=>['H01','H02','H04','H05'].includes(f.rule))) {
    const view=f.rule==='H01'?'contract-checks':f.rule==='H02'?'acceptance-checks':'payment-checks&stage='+f.id;
    await call('Page.navigate',{url:path+'&view='+view});
    await wait(q('#performance-index[open] .scope-check[aria-pressed=true]')+'?.dataset.check==='+JSON.stringify(f.id),'selected '+f.id);
    const expected=f.rule==='H02' || ['H04','H05'].includes(f.rule) && ['第二期','第三期'].includes(f.stage.name);
    assert.deepEqual(await evaluate('[...document.querySelectorAll(".purpose-series q")].map(e=>e.textContent)'),expected?rows.map(r=>r.reason):[]);
    if (f.rule!=='H05') continue;
    const doc=report.graph.documents.find(d=>d.id===rows[0].doc);
    const source=row=>'#signature-purpose-'+f.id+'-'+row.doc+'-r'+row.revision;
    for (const width of [1440,1024,768,390,360,320]) {
      await size(ctx,width);
      for (const row of rows) assert.ok(await evaluate(q(source(row))+'.scrollWidth<='+q(source(row))+'.clientWidth+1'));
      if (![1440,390].includes(width)) continue;
      await inspect(ctx,width,'.purpose-series','signed-revisions');
      for (const row of rows) {
        const summary=q(source(row)),detail=summary+'.parentElement';
        await evaluate(summary+'.focus()');await key('Enter');await wait(detail+'.open','signed edition expanded');
        assert.deepEqual(await evaluate('[...'+detail+'.querySelectorAll("dd")].map(e=>e.textContent)'),[row.field,
          '文件修订 '+row.revision+' · '+(row.coverage==='ENTIRE_FILE'?'整份提交件':'较早修订'),row.certificate_sha256,row.signed_sha256]);
        const link=detail+'.querySelector("a")';
        const response=await fetch(await evaluate(link+'.href'));
        assert.equal(response.status,200);assert.equal(response.headers.get('etag'),'"'+row.signed_sha256+'"');
        const bytes=Buffer.from(await response.arrayBuffer());
        assert.equal(bytes.length,row.ends_at);assert.equal(Buffer.from(await crypto.subtle.digest('SHA-256',bytes)).toString('hex'),row.signed_sha256);
        await inspect(ctx,width,'.purpose-series details[open]','signed-revision-'+row.revision);
        await key('Enter');await wait('!'+detail+'.open','fold signed attributes');
      }
    }
    for (const row of rows) {
      const control=q(source(row));
      await click(q('#walk-launch'));await wait(q('#walk-dialog[open]')+' && !'+q('#walk-save')+'.disabled','recorder ready');
      await click(q('#walk-pick'));await click(control);
      await wait(q('#walk-excerpt blockquote')+'?.textContent==='+JSON.stringify(row.reason),'selected revision quote');
      const place=await evaluate(q('#walk-location')+'.textContent');
      assert.ok(place.includes(doc.name) && place.includes('修订 '+row.revision));assert.doesNotMatch(place,/第\s*\d+\s*(页|行)/u);
      await click(q('#walk-close'));
      await size(ctx,1024);await click(q('#performance-index .scope-actions > button:last-child'));
      const finding='.finding[data-finding="'+f.id+'"]';
      const refs='[...'+q(finding)+'.querySelectorAll(".finding-body details > summary")].find(n=>n.textContent.startsWith("查看本项全部引文"))';
      await wait(refs+'?.getClientRects().length','finding citations');
      if (!await evaluate(refs+'.parentElement.open')) await click(refs);
      const citation=q(finding+' a[href*="walkat='+source(row).slice(1)+'"]');
      await wait(citation+'?.getClientRects().length','exact revision link');await click(citation);
      await wait(control+'?.matches("#performance-index[open] .walk-mark")','revision restored from finding');
    }
    const invalid=await evaluate('(()=>{const r=structuredClone(state.bundle.report),p=r.graph.signature_purposes.rows;'+
      'p[0].ends_at=p[1].ends_at;return SignaturePurposes.bind(r,r.findings.find(f=>f.id==='+JSON.stringify(f.id)+'),p[0].id)})()');
    assert.equal(invalid,null);
  }
  console.log('PASS R'+rev,'both signed PDF revisions, exact downloads, role, installments, citations and individual feedback');
}

async function checkReportReference(ctx,report,path) {
  const {call,evaluate,wait}=ctx, {click,key}=browserInput(ctx);
  const q=s=>'document.querySelector('+JSON.stringify(s)+')';
  async function checkMandateField(selector,id) {
    const control=q(selector), fact=report.graph.facts.find(v=>v.id===id), quote=JSON.stringify(fact.quote);
    assert.equal(await evaluate(control+'.title'),fact.quote);
    assert.ok((await evaluate(control+'.getAttribute("aria-description")')).includes('第 '+fact.page+' 页第 '+fact.source_line.number+' 行'));
    await evaluate(control+'.focus()');await key('Enter');
    await wait(q('#page-dialog[open] .located[data-fact="'+id+'"] blockquote')+'?.textContent==='+quote,'open mandate row '+id);
    await key('Escape');await wait('!'+q('#page-dialog')+'.open','return from mandate');
    await wait(q('#performance-index[open] #walk-launch')+'?.getBoundingClientRect().width>0','recorder returned from mandate');
    await click(q('#walk-launch'));await wait(q('#walk-dialog[open]')+' && !'+q('#walk-save')+'.disabled','record feedback on mandate');
    await click(q('#walk-pick'));await click(control);
    await wait(q('#walk-excerpt blockquote')+'?.textContent==='+quote,'pin mandate row '+id);
    await click(q('#walk-close'));
  }
  const row=report.graph.signature_purposes.rows.find(r=>r.report_reference), ref=row.report_reference;
  const scope=ref.coverage, scopeLabels={sample:'样机台数待核',short:'报告台数不足',count_only:'台数相符 · 逐台记录待核',review:'检测口径待核'};
  const readings=scope?.readings, readingLabels={outside:'逐台读数超限',within:'所列读数符合限值',identity:'检测设备编号待核'};
  const label=scope?'已定位报告 · '+(readings?readingLabels[readings.state]:scopeLabels[scope.state])
    : {unlocated:'待查报告原件',different:'报告编号不同',multiple:'有多份报告',matched:'已定位报告 · 终验待核'}[ref.state];
  assert.ok(label);
  for (const f of report.findings.filter(f=>['H01','H02','H04','H05'].includes(f.rule))) {
    const view=f.rule==='H01'?'contract-checks':f.rule==='H02'?'acceptance-checks':'payment-checks&stage='+f.id;
    await call('Page.navigate',{url:path+'&view='+view});
    await wait(q('#performance-index[open] .scope-check[aria-pressed=true]')+'?.dataset.check==='+JSON.stringify(f.id),'selected '+f.id);
    const summary='#signature-purpose-'+f.id+'-'+row.doc+(row.coverage?'-r'+row.revision:'');
    const selected=f.rule==='H02' || ['第二期','第三期'].includes(f.stage?.name);
    const display=await evaluate('[...document.querySelectorAll(".purpose-report-state")].map(s=>[s.parentElement.id,s.textContent])');
    assert.deepEqual(display,selected?[[summary.slice(1),label]]:[]);
    const chronological=f.inspection_report_dates?.find(c=>c.reference===ref.id), card='.report-payment-chronology';
    const pairTable='#performance-index[open] .report-signer-comparison', roles=ref.receipt_record?.signers || {};
    const shown=Object.entries(roles).filter(([role])=>f.rule==='H05' && chronological?.receipt?.signers || f.rule==='H02' && role==='acceptance');
    assert.equal(await evaluate('!!'+q(pairTable)),Boolean(shown.length));
    if (shown.length) {
      const differs=shown.some(([,c])=>c.state==='different');
      assert.equal(await evaluate(q(pairTable)+'.open'),differs);
      if (!differs) await click(q(pairTable+' summary'));
      for (const [role,entry] of shown) {
        const tr=pairTable+' tr[data-signer-role="'+role+'"]';
        const names=await evaluate('[...'+q(tr)+'.querySelectorAll("button")].map(b=>b.textContent)');
        assert.deepEqual(names,[entry.expected,entry.actual]);
        assert.equal(await evaluate('!!'+q(tr+' th small')),entry.state==='different');
        for (const id of [entry.clause_ref,entry.signed_ref]) {
          const raw=id.startsWith('inspection-report-line/'), attr=raw?'data-inspection-line':'data-inspection-basis';
          const b=q(tr+' button['+attr+'="'+id+'"]'), quote=raw?ref.receipt_record.fields.signer.quote:report.graph.facts.find(f=>f.id===id).quote;
          assert.equal(await evaluate(b+'.title'),quote);
          await evaluate(b+'.focus()');await key('Enter');
          await wait(q('#page-dialog[open] .located['+(raw?'data-source-ref':'data-fact')+'="'+id+'"] blockquote')+'?.textContent==='+JSON.stringify(quote),'actual document for '+role);
          await key('Escape');await wait('!'+q('#page-dialog')+'.open','return to named role');
          await wait(q('#performance-index[open] #walk-launch')+'?.getBoundingClientRect().width>0','open feedback where names were compared');
          await click(q('#walk-launch'));await wait(q('#walk-dialog[open]')+' && !'+q('#walk-save')+'.disabled','feedback ready on named role');
          await click(q('#walk-pick'));await click(b);await wait(q('#walk-excerpt blockquote')+'?.textContent==='+JSON.stringify(quote),'feedback names original');await click(q('#walk-close'));
        }
      }
      const grant=chronological?.receipt?.signers?.receipt?.mandate, box=pairTable+' .report-receipt-mandate';
      assert.equal(await evaluate('!!'+q(box)),Boolean(grant));
      if (grant) {
        const status=await evaluate(q(box+' header span')+'.textContent');
        if (grant.timing==='expired') assert.ok(status.includes('晚于截止 '+grant.days_from_end+' 天'));
        if (grant.scope==='dispatch') assert.ok(status.includes('仅限递送'));
        if (grant.timing==='inside' && grant.scope==='receipt' && grant.same_agent && grant.recorded_state==='有效') assert.equal(status,'签收日在期限内');
        for (const field of ['grant_scope','grant_until','grant_conditions','granted_on']) {
          if (field==='granted_on') await click(q(box+' details summary'));
          await checkMandateField(box+' [data-mandate-field="'+field+'"]',grant.basis[field]);
        }
        await click(q(box+' details summary'));
        for (const width of [1440,390,320]) {
          await size(ctx,width);assert.ok(await evaluate(q(box)+'.scrollWidth<='+q(box)+'.clientWidth+1'));
          await inspect(ctx,width,box,'report-receipt-mandate');
        }
        for (const change of ['delete p.signers.receipt.mandate.basis.grant_scope','p.signers.receipt.mandate.timing="invalid"',
               'r.graph.edges=r.graph.edges.filter(e=>e.type!=="compares_report_receipt_mandate")']) {
          assert.equal(await evaluate('(()=>{const r=structuredClone(state.bundle.report),f=r.findings.find(f=>f.id==='+JSON.stringify(f.id)+
            '),ref=r.graph.signature_purposes.rows.find(v=>v.report_reference).report_reference,p=ref.receipt_record;'+change+
            ';return ReportSignerReview.bind(r,f,ref)})()'),null);
        }
      }
      const limit=f.rule==='H02' && roles.acceptance?.mandate_limit, finalBox=pairTable+' .report-final-mandate-limit';
      assert.equal(await evaluate('!!'+q(finalBox)),Boolean(limit));
      if (limit) {
        for (const field of ['grant_conditions','grant_agent']) {
          await checkMandateField(finalBox+' [data-final-mandate-field="'+field+'"]',limit.basis[field]);
        }
        for (const width of [1440,390,320]) {
          await size(ctx,width);assert.ok(await evaluate(q(finalBox)+'.scrollWidth<='+q(finalBox)+'.clientWidth+1'));
          await inspect(ctx,width,finalBox,'report-final-mandate');
        }
        for (const change of ['ref.receipt_record.signers.acceptance.mandate_limit.quote="可签认终验"',
               'r.graph.edges=r.graph.edges.filter(e=>e.type!=="limits_report_receiver_acceptance")']) {
          const invalid=await evaluate('(()=>{const r=structuredClone(state.bundle.report),f=r.findings.find(f=>f.id==='+JSON.stringify(f.id)+
            '),ref=r.graph.signature_purposes.rows.find(v=>v.report_reference).report_reference;'+change+';return ReportSignerReview.bind(r,f,ref)})()');
          assert.equal(invalid,null);
        }
      }
      for (const width of [1440,390,320]) {
        await size(ctx,width);assert.ok(await evaluate(q(pairTable)+'.scrollWidth<='+q(pairTable)+'.clientWidth+1'));
        await inspect(ctx,width,pairTable,'report-signers-'+f.rule);
      }
      const rejected=await evaluate('(()=>{const r=structuredClone(state.bundle.report),f=r.findings.find(f=>f.id==='+JSON.stringify(f.id)+'),'+
        'ref=r.graph.signature_purposes.rows.find(r=>r.report_reference).report_reference;'+
        'r.graph.edges=r.graph.edges.filter(e=>e.type!=="compares_report_acceptor");return ReportSignerReview.bind(r,f,ref)})()');
      if (shown.some(([role])=>role==='acceptance')) assert.equal(rejected,null);
    }
    assert.equal(await evaluate('!!'+q(card)),Boolean(chronological));
    if (chronological) {
      const when=chronological, candidate=ref.candidates[0];
      const paid=report.graph.facts.find(f=>f.id===when.paid_ref), terms=report.graph.facts.find(f=>f.id===when.clause_ref);
      assert.deepEqual(await evaluate('[...'+q(card)+'.querySelectorAll(".report-date-value strong")].map(n=>n.textContent)'),[when.paid_on,when.report_on]);
      const incoming=when.receipt;
      const receiptCaption=incoming?.state==='different_file'?'报告摘要不同':incoming?.state==='before_issue'?'收件早于出具':
        incoming?.days>0?'登记收件晚于付款 '+incoming.days+' 天':incoming?.days<0?'登记收件早于付款 '+(-incoming.days)+' 天':'收件与付款同日';
      const relation=incoming?receiptCaption:when.days>0?'报告晚于付款 '+when.days+' 天':when.days<0?'报告早于付款 '+(-when.days)+' 天':'同日 · 先后待核';
      assert.equal(await evaluate(q(card+' .report-chronology-head strong')+'.textContent'),relation);
      assert.equal(await evaluate('!!'+q(card+' .report-receipt-source')),Boolean(incoming));
      const controls=[[true,when.report_ref,candidate.issued.quote],[false,paid.id,paid.quote],[false,terms.id,terms.quote]];
      if (incoming) {
        const record=ref.receipt_record, field=incoming.state==='different_file'?record.fields.digest:record.fields.received;
        controls.unshift([true,incoming.source_ref,field.quote]);
        assert.equal(await evaluate(q(card+' .report-receipt-source')+'.title'),field.quote);
        const refused=await evaluate('(()=>{const r=structuredClone(state.bundle.report);'+
          'r.graph.edges=r.graph.edges.filter(e=>e.type!=="inspection_receipt_party");'+
          'const f=r.findings.find(f=>f.id==='+JSON.stringify(f.id)+'),ref=r.graph.signature_purposes.rows.find(r=>r.report_reference).report_reference;'+
          'return SignaturePurposes.dateComparison(r,f,ref)})()');
        assert.equal(refused,null);
        const hashes=card+' .report-receipt-digests';
        assert.equal(await evaluate('!!'+q(hashes)),incoming.state==='different_file');
        if (incoming.state==='different_file') {
          await click(q(hashes+' summary'));
          assert.deepEqual(await evaluate('[...'+q(hashes)+'.querySelectorAll("dd code")].map(n=>n.textContent)'),
            [record.fields.digest.value,candidate.original_sha256]);
          await click(q(hashes+' button'));
          await wait(q(hashes+' .agreement-check')+'?.dataset.state==="match"','fetched report matches its archived SHA-256');
          await size(ctx,320);assert.ok(await evaluate(q(card)+'.scrollWidth<='+q(card)+'.clientWidth+1'));
          await size(ctx,390);await inspect(ctx,390,hashes,'inspection-receipt-hashes');
          await click(q(hashes+' summary'));
        }
      }
      for (const width of [1440,1024,768,390,320]) {
        await size(ctx,width);
        assert.ok(await evaluate(q(card)+'.scrollWidth<='+q(card)+'.clientWidth+1'));
        await inspect(ctx,width,card,'report-payment-dates-'+when.days);
      }
      for (const [raw,id,quote] of controls) {
        const source=q(card+' ['+(raw?'data-inspection-line':'data-inspection-basis')+'="'+id+'"]');
        assert.match(await evaluate(source+'.getAttribute("aria-description")'),/第 1 页第 [0-9]+ 行/u);
        await wait(q('#performance-index[open] #walk-launch')+'?.getBoundingClientRect().width>0','recorder returned to installment dates');
        await click(q('#walk-launch'));await wait(q('#walk-dialog[open]')+' && !'+q('#walk-save')+'.disabled','recorder ready on installment dates');
        await click(q('#walk-pick'));await click(source);
        await wait(q('#walk-excerpt blockquote')+'?.textContent==='+JSON.stringify(quote),'selected actual source of date comparison');
        await click(q('#walk-close'));await evaluate(source+'.focus()');await key('Enter');
        const located='#page-dialog[open] .located['+(raw?'data-source-ref':'data-fact')+'="'+id+'"]';
        await wait(q(located+' blockquote')+'?.textContent==='+JSON.stringify(quote),'original report date, bank date or contract');
        await key('Escape');await wait('!'+q('#page-dialog')+'.open','return to installment date comparison');
      }
    }
    if (f.rule!=='H05') continue;
    const detail=q(summary)+'.parentElement';
    await evaluate(q(summary)+'.focus()'); await key('Enter'); await wait(detail+'.open','report disclosure');
    const values=await evaluate('[...document.querySelectorAll(".report-scope-value strong")].map(n=>n.textContent)');
    const count=n=>n==null?'待核':n+' 台';
    assert.deepEqual(values,scope?[count(scope.received),count(scope.reported)]:[]);
    if (readings) {
      const marked=await evaluate('[...document.querySelectorAll(".report-reading-row")].map(n=>[n.title,n.dataset.outcome])');
      for (const item of readings.rows) assert.ok(marked.some(([quote,status])=>quote===item.quote && status===
        (item.within===false?'超限':item.on_receipt===false?'编号待核':item.within===true?'符合限值':'待核')));
    }
    for (const width of [1440,1024,768,390,360,320]) {
      await size(ctx,width);
      assert.ok(await evaluate(detail+'.scrollWidth<='+detail+'.clientWidth+1'));
      await inspect(ctx,width,readings?'.report-readings':scope?'.report-scope':'.purpose-report','inspection-'+(readings?.state || scope?.state || ref.state));
    }
    const others=ref.other_reports || [];
    assert.equal(await evaluate('!!'+q('.other-inspection-reports')),others.length>0);
    if (others.length) {
      await size(ctx,390);
      await click(q('.other-inspection-reports > summary'));
      assert.equal(await evaluate('!!'+q('.other-inspection-reports .report-reading-row')),false);
      if (f.detail.includes('付款日 2026-09-21 晚 3 天'))
        assert.equal(await evaluate(q('.other-inspection-reports .report-date-lag')+'.textContent'),'晚于付款 3 天');
      await inspect(ctx,390,'.other-inspection-reports','other-inspection-reports');
    }
    for (const candidate of [...ref.candidates,...others]) {
      const block='.purpose-report-file[data-report-doc="'+candidate.doc+'"]';
      const pdf=await fetch(await evaluate(q(block+' a')+'.href'));
      assert.ok(pdf.ok);
      assert.equal(Buffer.from(await crypto.subtle.digest('SHA-256',await pdf.arrayBuffer())).toString('hex'),candidate.original_sha256);
      await size(ctx,1440);
      const cited=ref.candidates.includes(candidate), count=cited && scope?.report_rows.count, last=cited && readings?.rows.at(-1);
      const disclose=async control=>{
        if (await evaluate(control+'.closest(".report-reading-rest")?.open===false')) await click(q('.report-reading-rest > summary'));
      };
      for (const item of [candidate.number,candidate.issued,count,last].filter(Boolean)) {
        const source='inspection-report-line/'+candidate.doc+'/p1/l'+item.line;
        const control=q('#performance-index[open] [data-inspection-line="'+source+'"]');
        await disclose(control);await evaluate(control+'.focus()');await key('Enter');
        await wait(q('#page-dialog[open] .located[data-source-ref="'+source+'"] blockquote')+
          '?.textContent==='+JSON.stringify(item.quote),'keyboard opens the printed report row');
        await key('Escape');await wait('!'+q('#page-dialog')+'.open','keyboard returns to installment');
      }
      for (const item of [candidate.number,candidate.conclusion,candidate.issued,count,last].filter(Boolean)) {
        await size(ctx,390);
        const source='inspection-report-line/'+candidate.doc+'/p1/l'+item.line, control=q('#performance-index[open] [data-inspection-line="'+source+'"]');
        await disclose(control);
        assert.equal(await evaluate(control+'.title'),item.quote);
        await wait(q('#performance-index[open] #walk-launch')+'?.getClientRects().length','recorder returned to payment check');
        await click(q('#walk-launch'));await wait(q('#walk-dialog[open]')+' && !'+q('#walk-save')+'.disabled','recorder ready');
        await click(q('#walk-pick'));await click(control);
        await wait(q('#walk-excerpt blockquote')+'?.textContent==='+JSON.stringify(item.quote),'attachment quote from panel');
        await click(q('#walk-close'));await click(control);
        const located='#page-dialog[open] .located[data-source-ref="'+source+'"]';
        await wait(q(located+' blockquote')+'?.textContent==='+JSON.stringify(item.quote),'actual report row in reader');
        await wait(q('#page-dialog .source-plane svg rect')+' && '+q('#page-dialog .page-image')+'?.naturalWidth','marked original image');
        await wait(q('#page-dialog #walk-launch')+'?.getClientRects().length','recorder in the original reader');
        await click(q('#walk-launch'));
        await wait(q('#walk-dialog[open]')+' && !'+q('#walk-save')+'.disabled && '+q('#walk-excerpt blockquote')+'?.textContent==='+JSON.stringify(item.quote),'feedback from actual original');
        await click(q('#walk-close'));await click(q('#page-dialog [data-close]'));
      }
    }
    if (others.length && f.payment_window?.paid_ref) {
      const fact=report.graph.facts.find(v=>v.id===f.payment_window.paid_ref);
      const button=q('.other-inspection-reports [data-inspection-basis="'+fact.id+'"]');
      assert.equal(await evaluate(button+'.textContent'),'本期付款日 '+f.payment_window.paid_on);
      await evaluate(button+'.focus()');await key('Enter');
      await wait(q('#page-dialog[open] .located[data-fact="'+fact.id+'"] blockquote')+'?.textContent==='+JSON.stringify(fact.quote),'current installment original date');
      await key('Escape');await wait('!'+q('#page-dialog')+'.open','return from payment day');
    }
    for (const field of ['clause','ordered','accepted','acceptance_scope','contract_limit','receipt_limit','received_serials','ordered_serials']) {
      const basis=scope?.basis[field];
      if (!basis) continue;
      const control=q('#performance-index[open] [data-inspection-basis="'+basis.fact+'"]');
      if (await evaluate(control+'.closest(".report-scope-sources")?.open===false')) await click(q('.report-scope-sources > summary'));
      await wait(q('#performance-index[open] #walk-launch')+'?.getClientRects().length','back at installment');
      await click(q('#walk-launch'));await wait(q('#walk-dialog[open]')+' && !'+q('#walk-save')+'.disabled','recorder ready');
      await click(q('#walk-pick'));await click(control);
      await wait(q('#walk-excerpt blockquote')+'?.textContent==='+JSON.stringify(basis.quote),'selected contract or receipt field');
      await click(q('#walk-close'));await wait('!'+q('#walk-dialog')+'.open','feedback closed');
      assert.ok(await evaluate('(async()=>{const b='+control+';b.focus();await new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)));return document.activeElement===b})()'),
        'focus remains on the selected evidence after closing feedback');
      await key('Enter');
      await wait(q('#page-dialog[open] .located[data-fact="'+basis.fact+'"] blockquote')+'?.textContent==='+JSON.stringify(basis.quote),'original '+field+' '+basis.fact);
      await key('Escape');await wait('!'+q('#page-dialog')+'.open','return from the cited field');
    }
    const scopeEdits=scope?["delete r.policy.code_sha256['inspection_report_scope.py']",
      "r.graph.edges=r.graph.edges.filter(e=>e.type!=='inspection_scope_basis')"]:[];
    if (others.length) scopeEdits.push("r.graph.edges=r.graph.edges.filter(e=>e.type!=='distinguishes_inspection_report')");
    if (chronological) scopeEdits.push("r.graph.edges=r.graph.edges.filter(e=>e.type!=='inspection_date_basis')",
      "r.calls.expert.input.procedures.filter(p=>p.inspection_report_dates).forEach(p=>delete p.inspection_report_dates)",
      "r.findings.filter(f=>f.inspection_report_dates).forEach(f=>f.inspection_report_dates[0].days+=1)");
    if (readings) scopeEdits.push("delete r.policy.code_sha256['inspection_report_readings.py']",
      "r.graph.nodes=r.graph.nodes.filter(n=>n.type!=='inspection_report_reading')",
      "r.graph.edges=r.graph.edges.filter(e=>e.type!=='inspection_reading_basis')");
    for (const edit of ["r.graph.edges=r.graph.edges.filter(e=>e.type!=='requires_inspection_report')",
      "delete r.policy.code_sha256['inspection_reports.py']", "r.calls.expert.input.procedures=[]", ...scopeEdits]) {
      const invalid=await evaluate('(()=>{const r=structuredClone(state.bundle.report);'+edit+
        ';return SignaturePurposes.bind(r,r.findings.find(f=>f.id==='+JSON.stringify(f.id)+'),'+JSON.stringify(row.id)+')})()');
      assert.equal(invalid,null);
    }
    if (readings) {
      await size(ctx,1024);await click(q('#performance-index .scope-actions > button:last-child'));
      const finding='.finding[data-finding="'+f.id+'"]', rid='inspection-report-line/'+ref.candidates[0].doc+'/p1/l'+readings.rows.at(-1).line;
      const all='[...'+q(finding)+'.querySelectorAll(".finding-body details > summary")].find(n=>n.textContent.startsWith("查看本项全部引文"))';
      await wait(all+'?.getClientRects().length','finding citations');
      if (!await evaluate(all+'.parentElement.open')) await click(all);
      const link=q(finding+' a[href*="walkraw='+encodeURIComponent(rid)+'"]');
      await wait(link+'?.getClientRects().length','individual reading citation');await click(link);
      await wait(q('#page-dialog[open] .located[data-source-ref="'+rid+'"] blockquote')+
        '?.textContent==='+JSON.stringify(readings.rows.at(-1).quote),'finding citation opens the archived observation');
    }
  }
  console.log('PASS',ref.state,row.id,'scope, original attachment, line selection and feedback');
}

export async function checkSignaturePurposes(ctx,cid,requested) {
  const {root,call,evaluate,wait}=ctx,{click,key}=browserInput(ctx);
  const base=root+'/api/cases/'+cid, task=await (await fetch(base)).json();
  assert.ok(task.title.startsWith('合成演练') && /到货数量|两次签名|签名所引检测报告|四台逐台测温合同|终验所引/u.test(task.title));
  const rev=Number(requested || task.rev), {report}=await (await fetch(base+'/reports/'+rev)).json();
  const row=report.graph.signature_purposes?.rows[0];
  const q=s=>'document.querySelector('+JSON.stringify(s)+')';
  const path=root+'/workpaper/'+cid+'?rev='+rev;
  await checkPriorityReview(ctx,task,report,path,rev);
  if (report.graph.signature_purposes?.rows.some(r=>r.report_reference)) return checkReportReference(ctx,report,path);
  if (task.title.includes('两次签名') && row) return checkRevisionPair(ctx,report,path,rev,task.title);
  const stage=f=>f.rule==='H01'?'contract-checks':f.rule==='H02'?'acceptance-checks':'payment-checks&stage='+f.id;
  for (const f of report.findings.filter(f=>['H01','H02','H04','H05'].includes(f.rule))) {
    await call('Page.navigate',{url:path+'&view='+stage(f)});
    await wait(q('#performance-index[open] .scope-check[aria-pressed=true]')+'?.dataset.check==='+JSON.stringify(f.id),'chosen check '+f.id);
    const summary=q('.signature-purpose > summary');
    assert.equal(await evaluate('Boolean('+summary+')'),Boolean(f.signature_purposes));
    if (!f.signature_purposes) continue;
    assert.deepEqual(f.signature_purposes,[row.id]);
    assert.equal(await evaluate(q('.signature-purpose q')+'.textContent'),row.reason);
    assert.ok((await evaluate(summary+'.textContent')).includes(row.role==='contract'?'合同签名原因':'验收报告签名原因'));
    if (f.rule!=='H05') continue;
    const doc=report.graph.documents.find(d=>d.id===row.doc);
    for (const width of [1440,1024,768,390,360,320]) {
      await size(ctx,width);
      assert.ok(await evaluate(summary+'.scrollWidth<='+summary+'.clientWidth+1'));
      if (![1440,390].includes(width)) continue;
      await inspect(ctx,width,'.signature-purpose','signature-purpose-'+row.role);
      await evaluate(summary+'.focus()');await key('Enter');
      await wait(q('.signature-purpose[open] a')+'?.getClientRects().length','signed file attributes');
      assert.deepEqual(await evaluate('[...document.querySelectorAll(".purpose-attributes dd")].map(n=>n.textContent)'),
        [row.field,'文件修订 '+row.revision+' · 整份提交件',row.certificate_sha256]);
      const a=q('.purpose-attributes a');
      assert.equal(await evaluate(a+'.download'),doc.name);
      const digest=await evaluate('(async()=>{const r=await fetch('+a+'.href);if(!r.ok)throw Error(r.status);const h=await crypto.subtle.digest("SHA-256",await r.arrayBuffer());return [...new Uint8Array(h)].map(x=>x.toString(16).padStart(2,"0")).join("")})()');
      assert.equal(digest,row.original_sha256);
      await inspect(ctx,width,'.signature-purpose','signature-attributes-'+row.role);
      await key('Enter');await wait('!'+q('.signature-purpose')+'.open','fold attributes');
    }
    await click(q('#walk-launch'));await wait(q('#walk-dialog[open]')+' && !'+q('#walk-save')+'.disabled','walkthrough ready');
    await click(q('#walk-pick'));await click(summary);
    await wait(q('#walk-excerpt blockquote')+'?.textContent==='+JSON.stringify(row.reason),'exact PDF attribute');
    assert.ok((await evaluate(q('#walk-location')+'.textContent')).includes(doc.name));
    assert.doesNotMatch(await evaluate(q('#walk-location')+'.textContent'),/第\s*\d+\s*(页|行)/u);
    await click(q('#walk-close'));
    for (const change of ["r.graph.edges=r.graph.edges.filter(e=>e.type!=='declares_signature_purpose')",
      "r.graph.signature_purposes.rows[0].certificate_sha256='x'","r.calls.expert.input.procedures=[]"]) {
      const bound=await evaluate('(()=>{const r=structuredClone(state.bundle.report),f=r.findings.find(f=>f.id==='+JSON.stringify(f.id)+');'+change+
        ';return Boolean(SignaturePurposes.bind(r,f,'+JSON.stringify(row.id)+'))})()');
      assert.equal(bound,false);
    }
    await size(ctx,1024);
    await click(q('#performance-index .scope-actions > button:last-child'));
    const finding='.finding[data-finding="'+f.id+'"]';
    const refs='[...'+q(finding)+'.querySelectorAll(".finding-body details > summary")].find(n=>n.textContent.startsWith("查看本项全部引文"))';
    await wait(refs+'?.getClientRects().length','full finding citations');
    await click(refs);
    const anchor='signature-purpose-'+f.id+'-'+doc.id, citation=q(finding+' a[href*="walkat='+anchor+'"]');
    await wait(citation+'?.getClientRects().length','signed attribute in evidence list');
    await click(citation);
    await wait(q('#'+anchor)+'?.matches("#performance-index[open] .walk-mark")','citation returns to the same signed attribute');
  }
  console.log('PASS R'+rev,row?.role || 'historical','signed PDF purpose, owner and installment coverage');
}
