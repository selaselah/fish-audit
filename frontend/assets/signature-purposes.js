const SignaturePurposes = (() => {
  const format='signed-pdf-purpose-v1', revisionFormat='signed-pdf-purpose-v2', referenceFormat='signed-pdf-purpose-v3';
  const labels={contract:'合同',acceptance:'验收报告',reinspection:'复验报告'};
  const states={unlocated:'待查报告原件',unidentified:'所引编号待核',multiple:'有多份报告',uncertain:'编号归属待核',
    other_contract:'合同编号不同',different:'报告编号不同',matched:'已定位报告 · 终验待核'};
  const fields={title:'报告标题',number:'报告编号',contract:'合同编号',conclusion:'报告所载结论',issued:'报告日期'};
  const receiptFields={title:'签收单标题',number:'签收报告号',contract:'签收合同号',recipient:'收件单位',signer:'收件人',
    status:'签收状态',received:'登记收件日',digest:'签收单所列报告摘要'};
  const scopeFields={metric:'检测项目',scope:'报告检测范围',count:'报告所载台数',criterion:'报告判定依据'};
  const scopeStates={sample:'样机台数待核',review:'检测口径待核',short:'报告台数不足',count_only:'台数相符 · 逐台记录待核'};
  const readingStates={outside:'逐台读数超限',within:'所列读数符合限值',identity:'检测设备编号待核',
    repeated:'设备编号重复',records:'逐台记录未对齐',review:'逐台读数待核'};
  const sum=value=>typeof value==='string' && /^[a-f0-9]{64}$/u.test(value);
  const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
  const anchor=(finding,row)=>'signature-purpose-'+finding.id+'-'+row.doc+(row.coverage?'-r'+row.revision:'');
  function bind(report,finding,id) {
    const graph=report?.graph, ledger=graph?.signature_purposes;
    if (!finding?.signature_purposes?.includes(id) || ![format,revisionFormat,referenceFormat].includes(ledger?.format) || report.policy.signature_purposes!==ledger.format ||
        !sum(report.policy.code_sha256?.['signature_purposes.py'])) return null;
    const row=ledger.rows?.find(r=>r.id===id);
    if (!row || row.id!=='signature-purpose/'+row.doc+(row.coverage?'/r'+row.revision:'') ||
        !Object.hasOwn(labels,row.role) || !['quantity_only','as_stated'].includes(row.scope) ||
        !finding.scope.includes(row.doc) || !graph.documents_by_kind[row.role]?.includes(row.doc) || typeof row.reason!=='string' || !row.reason.trim()) return null;
    const contract=row.role==='contract', direct=contract?'H01':'H02';
    if (finding.rule!==direct && !(['H04','H05'].includes(finding.rule) && finding.stage)) return null;
    const index=graphIndex(graph), doc=index.documents.get(row.doc), result='finding/'+finding.id;
    const parent=contract?graph.pdf_execution_sources?.documents?.find(r=>r.doc===row.doc && same(r.units,[row.doc])):
      graph.acceptance_pdf_sources?.records?.find(r=>r.unit===row.doc && r.doc===row.doc);
    const matches=parent?.signatures?.filter(s=>s.field===row.field && s.revision===row.revision) || [];
    const [sig]=matches;
    if (doc?.ext!=='.pdf' || matches.length!==1 || !sum(doc.sha256) || doc.sha256!==row.original_sha256 || index.nodes.get(doc.id)?.sha256!==doc.sha256 ||
        parent.id!==row.source || parent.original_sha256!==doc.sha256 || parent.state!=='current' ||
        !sum(sig.certificate_sha256) || sig.certificate_sha256!==row.certificate_sha256) return null;
    const current=sig.state==='current' && sig.coverage==='ENTIRE_FILE' && sig.ends_at===doc.size;
    if (row.coverage) {
      const earlier=sig.state==='earlier' && sig.coverage==='ENTIRE_REVISION' && sig.ends_at>0 && sig.ends_at<doc.size;
      if (ledger.format===format || parent.signatures.length<2 || !Number.isSafeInteger(row.revision) || row.revision<1 ||
          (!earlier && !current) || sig.coverage!==row.coverage || row.ends_at!==sig.ends_at || !sum(row.signed_sha256) ||
          (row.signed_sha256===doc.sha256)!==current) return null;
    } else if (!current || parent.signatures.length!==1) return null;
    const edges=graph.edges, node=index.nodes.get(id), inspection=index.nodes.get(row.source), procedure=index.nodes.get(result);
    if ((!contract && (!Array.isArray(parent.pages) || !Array.isArray(parent.fields))) ||
        inspection?.type!==(contract?'pdf_signature_inspection':'acceptance_pdf_inspection') || inspection.doc!==doc.id ||
        inspection.sha256!==doc.sha256 || procedure?.status!==finding.status || procedure.detail!==finding.detail ||
        !edges.some(e=>e.type===(contract?'pdf_signature_source':'acceptance_pdf_source') && e.from===doc.id && e.to===row.source &&
          same(e.evidence,contract?[doc.id]:[doc.id,...parent.pages.map(p=>p.ref),...parent.fields]))) return null;
    if (node?.type!=='pdf_signature_purpose' || node.doc!==row.doc || node.label!==row.reason ||
        !edges.some(e=>e.type==='declares_signature_purpose' && e.from===row.source && e.to===id && same(e.evidence,[doc.id,row.source])) ||
        ![id,doc.id,row.source].every(ref=>finding.evidence.includes(ref) && edges.some(e=>e.type==='supports_result' &&
          e.from===ref && e.to===result && same(e.evidence,[ref])))) return null;
    const expert=report.calls?.expert, used=ledger.rows.filter(r=>finding.signature_purposes.includes(r.id));
    if (!expert?.response_id || !expert.input?.procedures?.some(p=>p.rule===finding.rule && p.status===finding.status &&
        p.observation===finding.detail && same(p.evidence,finding.evidence) && same(p.stage,finding.stage) && same(p.signature_purposes,used) &&
        same(p.inspection_report_dates,finding.inspection_report_dates))) return null;
    if (row.report_reference && !validReference(report,finding,row,index)) return null;
    return {row,doc};
  }
  function validReference(report,finding,row,index) {
    const ref=row.report_reference, graph=report.graph, node=index.nodes.get(ref.id), result='finding/'+finding.id;
    const edge=(from,to,type,evidence)=>graph.edges.some(e=>e.from===from && e.to===to && e.type===type && same(e.evidence,evidence));
    const cited=id=>finding.evidence.includes(id) && edge(id,result,'supports_result',[id]);
    if (graph.signature_purposes.format!==referenceFormat || !sum(report.policy.code_sha256['inspection_reports.py']) ||
        !Object.hasOwn(states,ref.state) || !['检测报告','检验报告'].includes(ref.kind) || row.role==='contract' || finding.status==='ok' ||
        ref.id!==row.id.replace('signature-purpose/','inspection-report/') || node?.type!=='signed_inspection_reference' ||
        node.doc!==row.doc || node.label!==ref.kind || !Array.isArray(ref.candidates) || !cited(ref.id) ||
        !edge(row.id,ref.id,'requires_inspection_report',[row.id])) return false;
    const contract=ref.signed_contract;
    if (contract) {
      const fact=index.facts.get(contract.fact);
      if (fact?.doc!==row.doc || fact.field!=='contract_id' || fact.source_line?.number!==contract.line ||
          fact.source_line.text!==contract.quote || fact.value!==contract.value || !cited(contract.fact) ||
          !edge(contract.fact,ref.id,'inspection_contract_number',[contract.fact])) return false;
    }
    const others=ref.other_reports || [], chosen=ref.candidates[0];
    if (!Array.isArray(others)) return false;
    if (others.length && (ref.state!=='matched' || ref.candidates.length!==1 || !ref.number || !contract ||
        chosen.number?.value!==ref.number || chosen.contract?.value!==contract.value ||
        others.some(c=>!c.number?.value || !c.contract?.value || c.number.value===ref.number && c.contract.value===contract.value))) return false;
    const reports=[...ref.candidates,...others];
    if (new Set(reports.map(c=>c.doc)).size!==reports.length || ref.coverage && !validScope(report,ref,index,cited,edge)) return false;
    if (ref.issued_ref) {
      const date=index.nodes.get(ref.issued_ref), page=chosen?.doc+'/p1';
      if (ref.state!=='matched' || ref.candidates.length!==1 || chosen.number?.value!==ref.number ||
          chosen.contract?.value!==contract?.value || !located(chosen.issued) || !WarrantyDates.printedDay(chosen.issued.value) ||
          ref.issued_ref!=='inspection-report-line/'+page+'/l'+chosen.issued.line || date?.type!=='inspection_report_date' ||
          date.label!==chosen.issued.quote || date.line!==chosen.issued.line || date.doc!==chosen.doc || date.page!==1 ||
          !edge(page,date.id,'contains_inspection_date',[page]) || !edge(date.id,ref.id,'inspection_date_basis',[date.id])) return false;
    }
    if (finding.inspection_report_dates?.some(c=>c.reference===ref.id) && !dateComparison(report,finding,ref)) return false;
    if (finding.rule==='H02' && ref.receipt_record?.signers?.acceptance && !ReportSignerReview.bind(report,finding,ref)?.length) return false;
    return reports.every(c=>{
      const doc=index.documents.get(c.doc), pid=c.doc+'/p1', page=index.nodes.get(pid);
      const linked=others.includes(c)?edge(pid,ref.id,'distinguishes_inspection_report',[row.id,contract.fact,c.doc,pid]):
        edge(pid,ref.id,'inspection_attachment_page',[c.doc,pid]);
      return c.page===1 && c.kind===ref.kind && doc?.ext==='.pdf' && doc.pages===1 && sum(doc.sha256) && doc.sha256===c.original_sha256 &&
        index.nodes.get(doc.id)?.sha256===doc.sha256 && page?.type==='page' && page.layer==='text' && page.clause_text_only &&
        sum(page.sha256) && page.sha256===c.page_sha256 && edge(doc.id,pid,'contains',[pid]) &&
        linked && cited(doc.id) && cited(pid) &&
        c.title && Object.keys(fields).every(key=>!c[key] || located(c[key]));
    });
  }
  function located(r) {
    return Number.isSafeInteger(r?.line) && r.line>0 && typeof r.quote==='string' && r.rects?.length &&
      r.rects.every(b=>Array.isArray(b) && b.length===4 && b.every(x=>Number.isFinite(x) && x>=0 && x<=1) && b[2]>b[0] && b[3]>b[1]);
  }
  function validReadings(report,ref,index,cited,edge) {
    const c=ref.coverage, r=c.readings, doc=ref.candidates[0].doc, page=doc+'/p1';
    if (!sum(report.policy.code_sha256?.['inspection_report_readings.py']) || r.format!=='inspection-report-readings-v1' ||
        !Object.hasOwn(readingStates,r.state) || !Array.isArray(r.rows) || !r.rows.length ||
        new Set(r.rows.map(item=>item.line)).size!==r.rows.length) return false;
    const roster=c.basis.received_serials?.value.split(/[、，,]/u).map(s=>s.trim());
    for (const item of r.rows) {
      const id='inspection-report-line/'+page+'/l'+item.line, node=index.nodes.get(id);
      if (!located(item) || node?.type!=='inspection_report_reading' || node.doc!==doc || node.page!==1 ||
          node.line!==item.line || node.label!==item.quote || !cited(id) || !edge(page,id,'contains_inspection_reading',[page]) ||
          !edge(id,ref.id,'inspection_reading_basis',[id])) return false;
      if (r.state!=='review' && (!roster || item.on_receipt!==roster.includes(item.serial) ||
          !/^-?[0-9]{1,3}(?:\.[0-9]{1,4})?$/u.test(item.value))) return false;
    }
    const compared=['outside','within'].includes(r.state);
    if (!compared) return r.rows.every(item=>item.within===null) && !r.conclusion_conflict;
    const bound=r.limit;
    if (!bound || !['≤','≥'].includes(bound.operator) || bound.unit!=='℃' || !c.basis.contract_limit || !c.basis.receipt_limit ||
        r.rows.length!==c.reported || new Set(r.rows.map(item=>item.serial)).size!==r.rows.length) return false;
    return r.rows.every(item=>item.on_receipt===true && item.within===(bound.operator==='≤'?
      Number(item.value)<=Number(bound.value):Number(item.value)>=Number(bound.value))) &&
      (r.state==='outside')===r.rows.some(item=>item.within===false);
  }
  function validScope(report,ref,index,cited,edge) {
    const c=ref.coverage;
    if (!sum(report.policy.code_sha256?.['inspection_report_scope.py']) || ref.state!=='matched' || ref.candidates.length!==1 ||
        c.format!=='inspection-report-scope-v1' || !Object.hasOwn(scopeStates,c.state) || !c.basis || !c.report_rows) return false;
    for (const [key,item] of Object.entries(c.report_rows)) {
      if (!Object.hasOwn(scopeFields,key) || !located(item) || typeof item.value!=='string') return false;
    }
    for (const line of Object.values(c.basis)) {
      const f=index.facts.get(line.fact);
      if (!f || !['anchored','confirmed'].includes(f.status) || f.page!==1 || f.source_line?.number!==line.line ||
          f.source_line.text!==line.quote || f.quote!==line.quote || ![line.value,line.quote].includes(f.value) ||
          !cited(f.id) || !edge(f.id,ref.id,'inspection_scope_basis',[f.id])) return false;
    }
    const count=v=>{const m=/^(0|[1-9][0-9]{0,5})\s*台$/u.exec(v || '');return m ? Number(m[1]) : null;};
    if (count(c.report_rows.count?.value)!==c.reported || count(c.basis.accepted?.value)!==c.received ||
        count(c.basis.ordered?.value)!==c.ordered) return false;
    if (c.readings && !validReadings(report,ref,index,cited,edge)) return false;
    if (c.state==='short' || c.state==='count_only') {
      return c.basis.clause && c.basis.acceptance_scope && c.ordered>0 && c.ordered===c.received &&
        Number.isSafeInteger(c.required) && c.required>0 && c.required<=c.ordered && Number.isSafeInteger(c.reported) &&
        c.reported<=c.ordered && c.difference===Math.max(0,c.required-c.reported) && (c.state==='short')===(c.difference>0);
    }
    return c.difference===null;
  }
  function printed(candidate,key,r=candidate[key]) {
    const label=candidate.fields?receiptFields[key]:key==='reading'?'单机测温':fields[key] || scopeFields[key];
    return {ref:'inspection-report-line/'+candidate.doc+'/p1/l'+r.line,doc:candidate.doc,page:1,rawLine:r.line,quote:r.quote,
      rects:r.rects,label,option:label+' · 第 '+r.line+' 行',quality:'inspection_report_source'};
  }
  function reportLines(report,doc,page) {
    if (page!==1 || report?.policy?.signature_purposes!==referenceFormat) return [];
    const graph=report.graph, lines=new Map();
    for (const row of graph.signature_purposes.rows) {
      const ref=row.report_reference;
      const candidate=ref?.candidates.find(c=>c.doc===doc) || ref?.other_reports?.find(c=>c.doc===doc);
      const record=ref?.receipt_record;
      if (record?.doc===doc && report.findings.some(f=>f.inspection_report_dates?.some(c=>c.reference===ref.id && c.receipt?.doc===doc) &&
          bind(report,f,row.id))) {
        for (const [key,item] of Object.entries(record.fields)) {
          const source=printed(record,key,item);lines.set(source.ref,source);
        }
      }
      if (!candidate) continue;
      const cited=report.findings.filter(f=>f.signature_purposes?.includes(row.id));
      const owner=cited.find(f=>f.rule==='H02') || cited[0];
      if (!bind(report,owner,row.id)) continue;
      for (const key of Object.keys(fields)) {
        if (candidate[key]) {const source=printed(candidate,key);lines.set(source.ref,source);}
      }
      if (!ref.candidates.includes(candidate)) continue;
      for (const [key,item] of Object.entries(row.report_reference.coverage?.report_rows || {})) {
        const source=printed(candidate,key,item);lines.set(source.ref,source);
      }
      for (const item of row.report_reference.coverage?.readings?.rows || []) {
        const source=printed(candidate,'reading',item);lines.set(source.ref,source);
      }
    }
    return [...lines.values()];
  }
  function reportButton(report,file,source,label,cls='purpose-report-line') {
    const b=action('',()=>{
      if (state.bundle?.report===report) OriginalReader.open(file,1,{lineHint:source.rawLine,rawRef:source.ref,printedSource:source});
    },cls);
    Object.assign(b.dataset,{inspectionLine:source.ref,doc:file.id});
    b.setAttribute('aria-haspopup','dialog'); b.setAttribute('aria-controls','page-dialog'); b.title=source.quote;
    if (label) b.append(label);
    return b;
  }
  function basisButton(report,line,label,cls) {
    const fact=line && graphIndex(report.graph).facts.get(line.fact);
    if (!fact) return null;
    const button=action('',()=>{if (state.bundle?.report===report) openPage(fact.doc,fact.page,fact.id);},cls);
    button.dataset.inspectionBasis=fact.id; button.title=line.quote;
    button.setAttribute('aria-haspopup','dialog');button.setAttribute('aria-controls','page-dialog');
    button.append(label);
    return button;
  }
  function priorityComparison(report,finding) {
    if (!finding?.signature_purposes?.length) return null;
    const references=report.graph.signature_purposes?.rows?.filter(row=>row.report_reference && finding.signature_purposes.includes(row.id));
    if (references?.length!==1) return null;
    const id=references[0].id, ref=bind(report,finding,id)?.row.report_reference, c=ref?.coverage;
    if (!c) return null;
    const r=c.readings, candidate=ref.candidates[0];
    if (r?.state==='outside' || r?.state==='identity') {
      const outside=r.state==='outside', rows=r.rows.filter(item=>outside?item.within===false:item.on_receipt===false);
      if (!rows[0]?.serial) return null;
      const first=rows[0], heading=outside?(r.limit.operator==='≤'?'实测温度高于合同上限':'实测温度低于合同下限'):'检测设备编号未见于验收清单';
      return {id,heading,count:rows.length,source:printed(candidate,'reading',first),observed:first.serial+' · '+first.value+' ℃',
        basis:outside?c.basis.contract_limit:c.basis.received_serials,
        expected:outside?'合同 '+r.limit.operator+' '+r.limit.value+' ℃':'验收设备清单'};
    }
    if (c.state==='short') return {id,heading:'检测台数低于合同要求',count:1,
      source:printed(candidate,'count',c.report_rows.count),observed:'报告检测 '+c.reported+' 台',
      basis:c.basis.clause,expected:'合同应检至少 '+c.required+' 台'};
    return null;
  }
  function priorityEvidence(report,finding,rev) {
    const proof=priorityComparison(report,finding);
    if (!proof) return null;
    const index=graphIndex(report.graph), file=index.documents.get(proof.source.doc);
    const fact=index.facts.get(proof.basis.fact), basisFile=fact && index.documents.get(fact.doc);
    if (!file || !basisFile) return null;
    const caption=(label,doc,page,line)=>box('queue-source-caption',el('strong',label),
      box('queue-source-location',el('small',doc.name),el('small','第 '+page+' 页 · 第 '+line+' 行')));
    const original=reportButton(report,file,proof.source,caption(proof.observed,file,1,proof.source.rawLine),'queue-source');
    const basis=basisButton(report,proof.basis,caption(proof.expected,basisFile,fact.page,proof.basis.line),'queue-source');
    for (const button of [original,basis]) button.append(glyph('arrows-angle-expand'));
    const sources=el('section','','queue-sources');
    Object.assign(sources.dataset,{caseId:report.case_id,rev:String(rev),priorityFinding:finding.id,purpose:proof.id});
    sources.setAttribute('aria-label','当前事项的两处原文');
    const title=el('h3',proof.heading);
    if (proof.count>1) title.append(el('small','共 '+proof.count+' 条，显示首条'));
    sources.append(title,box('queue-source-pair',original,basis));
    return sources;
  }
  function readingsPanel(report,file,candidate,r,limitButton) {
    const section=el('section','','report-readings');section.setAttribute('aria-label','报告逐台测温');
    const heading=box('report-readings-head',el('h6',readingStates[r.state]));
    if (limitButton) heading.append(limitButton);
    section.append(heading);
    if (r.conclusion_conflict) section.append(el('p','读数与报告所列合格结论冲突。'));
    const rest=el('details','','report-reading-rest'), other=[];
    for (const item of r.rows) {
      const flagged=item.within===false || item.on_receipt===false;
      const outcome=item.on_receipt===false?'编号待核':item.within===false?'超限':item.within===true?'符合限值':'待核';
      const b=reportButton(report,file,printed(candidate,'reading',item),null,'report-reading-row');
      b.dataset.outcome=outcome;
      const reading=item.value==null?'读数待核':item.value+' ℃';
      b.append(el('strong',item.serial || '编号待核'),el('span',reading),el('small',outcome),el('small','第 '+item.line+' 行'));
      if (flagged) section.append(b); else other.push(b);
    }
    if (other.length) {
      rest.append(el('summary',(other.length===r.rows.length?'查看 ':'其余 ')+other.length+' 条测温记录'),...other);
      section.append(rest);
    }
    return section;
  }
  function scopePanel(report,ref,file) {
    const c=ref.coverage, candidate=ref.candidates[0];
    const block=el('section','','report-scope'); block.setAttribute('aria-label','检测范围对照');
    const heading=el('h6',c.required==null?'验收与检测范围':'合同应检下限 '+c.required+' 台');
    if (c.state==='short') heading.textContent='报告台数比合同下限少 '+c.difference+' 台';
    const basisControl=(key,label,cls)=>basisButton(report,c.basis[key],label,cls);
    const tile=(label,value)=>box('report-scope-value',el('small',label),el('strong',value));
    const count=n=>n==null?'待核':n+' 台';
    const received=tile('验收单实收',count(c.received)), tested=tile('报告检测',count(c.reported));
    const compare=box('report-scope-counts',basisControl('accepted',received,'report-scope-tile') || received);
    const measured=c.report_rows.count;
    if (measured) compare.append(reportButton(report,file,printed(candidate,'count',measured),tested,'report-scope-tile'));
    else compare.append(tested);
    block.append(heading,compare);
    if (c.readings) {
      const limit=c.readings.limit;
      const label=limit?'合同 '+limit.operator+' '+limit.value+' ℃':'核对合同限值';
      block.append(readingsPanel(report,file,candidate,c.readings,basisControl('contract_limit',el('span',label),'scope-open-original')));
      const roster=basisControl('received_serials',el('span','查看验收设备清单'),'scope-open-original report-roster-link');
      if (roster) block.append(roster);
    }
    const origins=el('div','','report-scope-basis');
    for (const [key,label] of [['clause',c.basis.clause?.value],['ordered',c.ordered==null?'合同交付数量':'合同交付 '+c.ordered+' 台'],
      ['acceptance_scope',c.basis.acceptance_scope?.value]]) {
      const control=basisControl(key,el('span',label || ''),'scope-open-original');
      if (control) origins.append(control);
    }
    if (c.readings) {
      for (const [key,label] of [['ordered_serials','合同设备清单'],['receipt_limit','验收所用限值']]) {
        const b=basisControl(key,el('span',label),'scope-open-original');
        if (b) origins.append(b);
      }
    }
    if (origins.childElementCount && c.readings) {
      const more=el('details','','report-scope-sources');more.append(el('summary','合同与验收依据'),origins);block.append(more);
    } else if (origins.childElementCount) block.append(origins);
    return block;
  }
  function paymentDate(report,finding,ref) {
    if (finding?.rule!=='H05' || !finding.stage || !ref) return null;
    const check=finding.inspection_report_dates?.find(c=>c.reference===ref.id), w=finding.payment_window;
    if (!ref.other_reports?.length && !check) return null;
    if (check && w && (w.paid_ref!==check.paid_ref || w.paid_on!==check.paid_on)) return null;
    const expected=check || w, index=graphIndex(report.graph), fact=index.facts.get(expected?.paid_ref);
    const banks=(report.graph.documents_by_kind.bank_receipt || []).filter(id=>finding.scope.includes(id));
    if (!expected?.paid_on || fact?.field!=='paid_on' || banks.length!==1 || fact.doc!==banks[0] ||
        report.graph.facts.filter(f=>f.doc===fact.doc && f.field==='paid_on').length!==1 || !finding.evidence.includes(fact.id) ||
        !fact.source_line?.number || fact.source_line.text!==fact.quote || WarrantyDates.parse(fact)?.iso!==expected.paid_on ||
        !report.graph.edges.some(e=>e.type==='supports_result' && e.from===fact.id && e.to==='finding/'+finding.id && same(e.evidence,[fact.id]))) return null;
    return {fact:fact.id,line:fact.source_line.number,quote:fact.quote,value:expected.paid_on};
  }
  function receiptComparison(report,finding,ref,check,index,cited,original) {
    const r=ref.receipt_record, claim=check.receipt, file=index.documents.get(r?.doc), pid=r?.doc+'/p1', page=index.nodes.get(pid);
    const f=r?.fields;
    const edge=(from,to,type,proof)=>report.graph.edges.some(e=>e.type===type && e.from===from && e.to===to && same(e.evidence,proof));
    if (!r || !claim || !f || !sum(report.policy.code_sha256?.['inspection_report_receipts.py']) || file?.ext!=='.pdf' || file.pages!==1 ||
        r.page!==1 || r.kind!==ref.kind || claim.doc!==r.doc || !sum(r.original_sha256) || file.sha256!==r.original_sha256 ||
        index.nodes.get(r.doc)?.sha256!==file.sha256 || page?.type!=='page' || page.layer!=='text' || !page.clause_text_only ||
        !sum(page.sha256) || page.sha256!==r.page_sha256 || !edge(r.doc,pid,'contains',[pid]) || !cited(pid) || !cited(r.doc) ||
        !Object.keys(receiptFields).every(k=>k==='digest' || located(f[k])) || f.number.value!==ref.number ||
        f.contract.value!==ref.signed_contract?.value || !['已签收','已收件'].includes(f.status.value) ||
        !Array.isArray(r.parties) || r.parties.length!==2 || new Set(r.parties).size!==2) return null;
    const signed=ref.signed_contract.fact.split('/')[0], contract=check.clause_ref.split('/')[0];
    const parties=[...r.parties,r.agreement].map(id=>index.facts.get(id));
    const body=quote=>quote.slice(quote.search(/[：:]/u)+1).trim();
    if (!parties.every((p,i)=>original(p) && p.doc===(i===1?signed:contract) && finding.scope.includes(p.doc) &&
        p.field===(i===2?'contract_id':'buyer') && ['anchored','confirmed'].includes(p.status) && p.source_line?.text===p.quote &&
        p.source_line?.rects?.length && body(p.quote)===(i===2?f.contract.value:f.recipient.value) &&
        cited(p.id) && edge(p.id,ref.id,'inspection_receipt_party',[p.id]))) return null;
    for (const [key,item] of Object.entries(f)) {
      if (!Object.hasOwn(receiptFields,key) || !located(item) || (key==='title'?item.quote.trim()!==ref.kind+'签收单':body(item.quote)!==item.value)) return null;
      const id='inspection-report-line/'+pid+'/l'+item.line, node=index.nodes.get(id);
      if (node?.type!=='inspection_receipt_line' || node.doc!==r.doc || node.page!==1 || node.line!==item.line || node.label!==item.quote ||
          !edge(pid,id,'contains_inspection_receipt_line',[pid]) || !edge(id,ref.id,'inspection_receipt_basis',[id]) || !cited(id)) return null;
    }
    const received=WarrantyDates.printedDay(f.received.value), digest=typeof f.digest?.value==='string'?f.digest.value.toLowerCase():null;
    if (!received || f.digest && !sum(digest)) return null;
    const state=digest && digest!==ref.candidates[0].original_sha256?'different_file':
      received<check.report_on?'before_issue':digest?'same_file':'by_number';
    const key=state==='different_file'?'digest':'received', source=printed(r,key,f[key]);
    if (claim.state!==state || r.state!==state || claim.source_ref!==source.ref) return null;
    const comparable=['same_file','by_number'].includes(state);
    if (comparable?(claim.received_on!==received || claim.days!==(Date.parse(received)-Date.parse(check.paid_on))/86400000):
                   (claim.received_on!==undefined || claim.days!==undefined)) return null;
    if ((!comparable || claim.days>0) && !['risk','issue'].includes(finding.status)) return null;
    if (!same(r.signers,claim.signers) || claim.signers && !ReportSignerReview.bind(report,finding,ref)?.length) return null;
    return {file,source,claim,received};
  }
  function dateComparison(report,finding,ref) {
    const checks=finding?.inspection_report_dates?.filter(c=>c.reference===ref?.id);
    if (checks?.length!==1 || !ref.issued_ref) return null;
    const [check]=checks, candidate=ref.candidates[0], index=graphIndex(report.graph);
    const paid=paymentDate(report,finding,ref), clause=index.facts.get(check.clause_ref);
    const cited=id=>finding.evidence.includes(id) && index.supports.get('finding/'+finding.id)?.has(id);
    const original=f=>f && sum(f.source_sha256) && sum(f.page_sha256) && index.documents.get(f.doc)?.sha256===f.source_sha256 &&
      index.nodes.get(f.doc+'/p'+f.page)?.sha256===f.page_sha256 &&
      report.graph.edges.some(e=>e.from===f.doc+'/p'+f.page && e.to===f.id && e.type==='records' && same(e.evidence,[f.id]));
    if (!paid || !candidate.issued || check.report_ref!==ref.issued_ref || WarrantyDates.printedDay(candidate.issued.value)!==check.report_on ||
        !Number.isSafeInteger(check.days) || check.days!==(Date.parse(check.report_on)-Date.parse(paid.value))/86400000 ||
        check.days>0 && !['issue','risk'].includes(finding.status) || !cited(check.report_ref) ||
        !original(index.facts.get(paid.fact)) || !original(clause) || clause.field!=='payment_stage' || clause.id!==finding.stage.clause_ref || !cited(clause.id) ||
        !finding.scope.includes(clause.doc) || !report.graph.documents_by_kind.contract?.includes(clause.doc) ||
        !['anchored','confirmed'].includes(clause.status) || !clause.source_line?.rects?.length || clause.source_line.text!==clause.quote) return null;
    const receipt=(check.receipt || ref.receipt_record) && receiptComparison(report,finding,ref,check,index,cited,original);
    if ((check.receipt || ref.receipt_record) && !receipt) return null;
    return {check,candidate,paid,clause:{fact:clause.id,quote:clause.quote,line:clause.source_line.number},receipt};
  }
  function receiptOrder(claim) {
    if (claim.state==='different_file') return '报告摘要不同';
    if (claim.state==='before_issue') return '收件早于出具';
    const d=claim.days;
    return d>0?'登记收件晚于付款 '+d+' 天':d<0?'登记收件早于付款 '+(-d)+' 天':'收件与付款同日';
  }
  function namesPanel(report,finding,row,rev) {
    const names=ReportSignerReview.bind(report,finding,row.report_reference), index=graphIndex(report.graph);
    const panel=ReportSignerReview.panel(names,(source,name)=>{
      const file=index.documents.get(source.doc);
      const button=source.fact?basisButton(report,source,el('span',name),'scope-open-original'):
        reportButton(report,file,source,el('span',name),'scope-open-original');
      button.setAttribute('aria-description','打开《'+file.name+'》第 1 页第 '+(source.line || source.rawLine)+' 行');
      return button;
    });
    if (panel) Object.assign(panel.dataset,{rev:String(rev),caseId:report.case_id,purposeAnchor:anchor(finding,row)});
    return panel;
  }
  function chronologyPanel(report,finding,row,rev) {
    const ref=row.report_reference, proof=ref && dateComparison(report,finding,ref);
    if (!proof) return null;
    const {check,candidate,paid,clause,receipt}=proof, index=graphIndex(report.graph), file=index.documents.get(candidate.doc);
    const panel=el('section','','report-payment-chronology');
    Object.assign(panel.dataset,{caseId:report.case_id,rev:String(rev),purposeAnchor:anchor(finding,row)});
    const relation=check.days>0?'报告晚于付款 '+check.days+' 天':check.days<0?'报告早于付款 '+(-check.days)+' 天':'同日 · 先后待核';
    const exception=check.days>0 || receipt && (receipt.claim.days>0 || receipt.claim.days===undefined);
    panel.append(box('report-chronology-head',el('h4',receipt?'验收款与报告签收':'验收款与报告日期'),
      el('strong',receipt?receiptOrder(receipt.claim):relation,exception?'report-date-late':'')));
    const caption=(label,date)=>box('report-date-value',el('small',label),el('strong',date));
    const bank=basisButton(report,paid,caption('回单付款日',check.paid_on),'scope-open-original');
    const issue=reportButton(report,file,printed(candidate,'issued'),caption('所引报告日',check.report_on),'scope-open-original');
    const describe=(button,doc,page,line)=>button.setAttribute('aria-description','打开《'+doc.name+'》第 '+page+' 页第 '+line+' 行');
    const bankFact=index.facts.get(paid.fact), termFact=index.facts.get(clause.fact);
    describe(bank,index.documents.get(bankFact.doc),bankFact.page,paid.line);
    describe(issue,file,candidate.page,candidate.issued.line);
    panel.append(box('report-date-pair',bank,issue));
    if (receipt) {
      const {claim,file:record,source,received}=receipt;
      const label=claim.state==='different_file'?'签收单所列文件':'采购方签收单 · 登记收件日';
      const content=box('report-receipt-value',el('small',label),el('strong',claim.state==='different_file'?'打开摘要原行':received));
      const b=reportButton(report,record,source,content,'scope-open-original report-receipt-source');
      b.append(glyph('arrows-angle-expand'));
      describe(b,record,1,source.rawLine);panel.append(b);
      if (claim.signers) {
        const names=namesPanel(report,finding,row,rev);
        if (names) panel.append(names);
      }
      if (claim.state==='different_file') {
        const hashes=el('dl'), verify=originalFileCheck(workpaperSource(file.id,'original'),candidate.original_sha256);
        for (const [name,value] of [['签收单所列 SHA-256',ref.receipt_record.fields.digest.value],['所引报告文件 SHA-256',candidate.original_sha256]]) {
          const dd=el('dd'); dd.append(el('code',value)); hashes.append(el('dt',name),dd);
        }
        verify.querySelector('button').textContent='复算报告文件';
        const detail=fold('比对完整摘要',hashes,verify);detail.className='report-receipt-digests';panel.append(detail);
      }
    }
    const terms=basisButton(report,clause,el('span',finding.stage.name+' · '+finding.stage.clause),'scope-open-original report-date-terms');
    describe(terms,index.documents.get(termFact.doc),termFact.page,clause.line);
    terms.append(glyph('arrows-angle-expand'));panel.append(terms);
    return panel;
  }
  function paymentLag(candidate,ref,paid,finding) {
    if (!paid || candidate.contract?.value!==ref.signed_contract?.value) return '';
    const issued=WarrantyDates.printedDay(candidate.issued?.value);
    if (!issued) return '';
    const days=(Date.parse(issued)-Date.parse(paid.value))/86400000;
    return days>0 && Number.isInteger(days) && finding.detail.includes('付款日 '+paid.value+' 晚 '+days+' 天')?'晚于付款 '+days+' 天':'';
  }
  function attachmentPanel(report,ref,rev,finding) {
    const section=el('section','','purpose-report');
    Object.assign(section.dataset,{caseId:report.case_id,rev:String(rev)});
    section.append(el('h5',ref.kind+'核对'));
    if (!ref.candidates.length) {
      section.append(el('p','尚未定位到可核对的报告原页。请检查已交附件，必要时补件。'));
      return section;
    }
    const docs=graphIndex(report.graph).documents;
    const others=ref.other_reports || [];
    const more=others.length?fold('另附'+ref.kind+'（'+others.length+'）'):null;
    const paid=more && paymentDate(report,finding,ref);
    if (more) {
      more.className='other-inspection-reports';
      if (paid) more.append(basisButton(report,paid,el('span','本期付款日 '+paid.value),'scope-open-original'));
    }
    for (const candidate of [...ref.candidates,...others]) {
      const file=docs.get(candidate.doc), block=el('div','','purpose-report-file');
      const other=others.includes(candidate), coverage=other?null:ref.coverage;
      block.dataset.reportDoc=file.id;
      block.append(el('small',(more && !other?'签名所引 · ':'')+file.name+' · 第 1 页'));
      if (coverage) block.append(scopePanel(report,ref,file));
      const keys=candidate.number || candidate.contract || candidate.conclusion || candidate.issued ? ['number','contract','issued','scope','criterion','conclusion'] : ['title'];
      for (const key of keys) {
        const item=candidate[key] || coverage?.report_rows[key];
        if (!item) continue;
        const source=printed(candidate,key,item), button=reportButton(report,file,source);
        const caption=el('span',source.quote);
        const lag=other && key==='issued' && paymentLag(candidate,ref,paid,finding);
        if (lag) caption.append(el('small',lag,'report-date-lag'));
        button.append(caption,el('small','第 '+source.rawLine+' 行'),glyph('arrows-angle-expand'));
        block.append(button);
      }
      const download=link('下载报告原件',workpaperSource(file.id,'original'),'scope-open-original');
      download.download=file.name;
      block.append(download);
      (other?more:section).append(block);
    }
    if (more) section.append(more);
    return section;
  }
  function params(finding) {
    if (finding.rule==='H01') return {view:'contract-checks'};
    if (finding.rule==='H02') return {view:'acceptance-checks'};
    return {view:'payment-checks',stage:finding.id};
  }
  function panel(report,finding,rev) {
    const group=document.createDocumentFragment(), series=new Map();
    for (const id of finding.signature_purposes || []) {
      const proof=bind(report,finding,id);
      if (!proof) continue;
      const {row,doc}=proof, detail=el('details','','signature-purpose');
      const chronology=chronologyPanel(report,finding,row,rev);
      if (chronology) group.prepend(chronology);
      if (finding.rule==='H02' && row.report_reference?.receipt_record?.signers?.acceptance) {
        const names=namesPanel(report,finding,row,rev);
        if (names) group.prepend(names);
      }
      const summary=el('summary');
      summary.id=anchor(finding,row);
      Object.assign(summary.dataset,{signaturePurpose:id,findingKey:finding.id,caseId:report.case_id,rev:String(rev)});
      const older=row.coverage==='ENTIRE_REVISION', edition='修订 '+row.revision;
      const title=row.coverage?box('purpose-edition',el('strong',edition),el('small',older?'较早签名':'覆盖提交件')):
        el('strong',labels[row.role]+'签名原因');
      summary.append(box('purpose-title',title,glyph('chevron-down')),el('q',row.reason));
      if (row.report_reference) {
        const ref=row.report_reference;
        const status=ref.coverage?.readings ? readingStates[ref.coverage.readings.state] : scopeStates[ref.coverage?.state];
        summary.append(el('small',status?'已定位报告 · '+status:states[ref.state],'purpose-report-state'));
      }
      if (!row.coverage) summary.append(el('small',doc.name+' · PDF 签名属性'));
      const source=row.coverage?link('下载'+edition,base()+'/reports/'+rev+'/documents/'+doc.id+'/signed-revisions/'+row.revision,'scope-open-original'):
        link('下载所签原件',workpaperSource(doc.id,'original'),'scope-open-original');
      source.download=row.coverage?doc.name.slice(0,-4)+'-修订'+row.revision+'.pdf':doc.name;
      const list=el('dl');
      for (const [key,text] of [['签名域',row.field],['签名覆盖','文件'+edition+' · '+(older?'较早修订':'整份提交件')]])
        list.append(el('dt',key),el('dd',text));
      const hash=el('dd',row.certificate_sha256,'purpose-fingerprint');
      hash.dir='ltr';
      list.append(el('dt','签名证书 SHA-256'),hash);
      if (row.coverage) {
        const hash=el('dd',row.signed_sha256,'purpose-fingerprint');
        hash.dir='ltr';list.append(el('dt','所签修订 SHA-256'),hash);
      }
      const download=row.coverage?box('purpose-download',source,el('small',row.ends_at.toLocaleString('zh-CN')+' 字节')):source;
      detail.append(summary);
      if (row.report_reference) detail.append(attachmentPanel(report,row.report_reference,rev,finding));
      detail.append(box('purpose-attributes',list,download));
      if (row.coverage) {
        if (!series.has(doc.id)) {
          const section=el('section','','purpose-series');
          section.append(el('h4',doc.name+' · 签名原因'));series.set(doc.id,section);group.append(section);
        }
        detail.name='purposes-'+finding.id+'-'+doc.id;
        series.get(doc.id).append(detail);
      } else group.append(detail);
    }
    return group.childElementCount?group:null;
  }
  function locate(report,anchor) {
    const match=/^signature-purpose-(H0[1245]-[1-9]\d*)-(d\d{2,8})(?:-r([1-9]\d{0,7}))?$/u.exec(anchor || '');
    if (!match) return null;
    const finding=report.findings.find(f=>f.id===match[1]), proof=bind(report,finding,'signature-purpose/'+match[2]+(match[3]?'/r'+match[3]:''));
    return proof && {...proof,finding};
  }
  function citation(report,finding,ref,rev) {
    if (ref.startsWith('inspection-report-line/')) {
      const n=graphIndex(report.graph).nodes.get(ref);
      const selected=n && reportLines(report,n.doc,n.page).find(s=>s.ref===ref);
      if (!selected || finding && !finding.evidence.includes(ref)) return null;
      return Team.paperLink(selected.quote,report.case_id,'button ref',new URLSearchParams({rev:String(rev),walktab:'report',
        walkdoc:n.doc,walkpage:String(n.page),walkline:String(n.line),walkraw:ref}));
    }
    const attachment=ref.startsWith('inspection-report/');
    const id=attachment ? ref.replace('inspection-report/','signature-purpose/') : ref;
    const owner=finding || report.findings.find(f=>['H01','H02'].includes(f.rule) && f.signature_purposes?.includes(id));
    const proof=bind(report,owner,id);
    if (!proof) return null;
    if (attachment && proof.row.report_reference?.id!==ref) return null;
    const mark=anchor(owner,proof.row);
    const target=Team.hash('case/'+report.case_id+'?'+new URLSearchParams({rev:String(rev),...params(owner)}));
    const where=proof.row.coverage?'修订 '+proof.row.revision+' 签名原因':'签名原因';
    const label=attachment ? proof.row.report_reference.kind+' · '+states[proof.row.report_reference.state] : proof.doc.name+' · '+where;
    return link(label,'/app?walkat='+mark+target,'button ref');
  }
  return {panel,bind,locate,params,citation,reportLines,priorityComparison,priorityEvidence,paymentDate,dateComparison};
})();
