const $ = selector => document.querySelector(selector);
const state = {cases: [], filter: 'all', detail: null, bundle: null, tab: 'report', pinned: 0,
  timer: null, epoch: 0, key: null, review: null};
let displayedPaper = null;
const ruleChecks = new WeakMap();
const labels = {
  queued: '排队中', running: '处理中', ready: '待复核', in_review: '待第二人复核', closed: '已归档', failed: '处理已中断',
  pending_review: '待复核', approved: '已通过', returned: '已驳回',
  prepare: '资料分页', extract: '多模态解析', graph: '证据建图', controls: '规则执行', expert: '专家复核',
  attestation: '人工核图', pass: '建议通过', review: '需要人工校验', reject: '建议不通过',
  ok: '相符', issue: '问题', risk: '风险', missing: '证据不足', anchored: '已匹配文字层',
  visual: '待核原图', confirmed: '人工已确认', disputed: '人工有异议', unsupported: '引用不支持取值',
  approve: '通过', return: '退回补件', escalate: '提交复核', top: '上部', middle: '中部', bottom: '下部',
};
const tabs = {report:'审核结论', evidence:'原件与引文', reviewlog:'处理记录', activity:'流程记录'};
const travelProfile = 'cn-travel-reimbursement/v1';
const bankProfile = 'cn-bank-contract-payment/v1';
const performanceProfile = 'cn-contract-performance/v1';
const profileName = profile => profile===PaymentApplication.profile?'付款申请':IntakeProfiles.find(p=>p.id===profile)?.label || profile;
const tone = {ready: 'risk', in_review: 'risk', pending_review: 'risk', approved: 'ok', returned: 'issue', failed: 'issue', pass: 'ok', review: 'risk', reject: 'issue',
  visual: 'risk', unsupported: 'issue', disputed: 'issue', confirmed: 'ok', anchored: 'ok'};
const statusName = value => labels[value] || value;
function appendHumanReview(row, result, className) {
  if (result.verdict==='review' && result.human_required===true) return;
  const label=result.human_required===true?'需人工校验':result.human_required===false?'无专项待核项':'人工校验要求待核';
  row.append(el('span',label,className));
}
function priorityFindings(findings) {
  return ['issue','risk','missing'].flatMap(status=>findings.filter(item=>item.status===status));
}
const base = () => Team.cases() + '/' + state.detail.id;
const workpaperSource = (doc,path) => base()+'/documents/'+doc+'/'+path+(state.bundle ? '?rev='+state.bundle.rev : '');
const time = value => new Date(value).toLocaleString('zh-CN', {hour12: false, month: '2-digit',
  day: '2-digit', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Shanghai'});

function el(tag, text = '', className = '') {
  const node = document.createElement(tag);
  if (text !== '') node.textContent = text;
  if (className) node.className = className;
  return node;
}
function box(className, ...children) {
  const node = el('div', '', className);
  node.append(...children);
  return node;
}
function glyph(name) {
  const icon = el('i', '', 'ui-glyph ic-' + name);
  icon.setAttribute('aria-hidden', 'true');
  return icon;
}
function tag(value) {
  const badge = el('span', statusName(value), 'tag ' + (tone[value] || value));
  badge.dataset.state = value;
  return badge;
}
function caseStatus(task) {
  if (task.status !== 'closed') return tag(task.status);
  const decision = task.decision || task.decisions?.find(d=>d.rev===task.rev)?.decision;
  return tag(task.workflow_status || ({approve:'approved',return:'returned'})[decision] || 'pending_review');
}
function employeePaymentStatus(task) {
  if(task.status==='queued') return '等待 AI 质检';
  if(task.status==='running') return 'AI 质检中 · '+task.progress+'%';
  if(task.status==='failed') return '质检未完成';
  if(task.status==='in_review') return '财务复核中';
  if(task.status==='ready') return '待财务审核';
  if(task.status!=='closed') return '';
  const decision=task.decision || task.decisions?.find(d=>d.rev===task.rev)?.decision;
  if(decision==='approve') return '付款审核通过';
  if(decision==='return') return task.has_supplement || task.supplements?.some(s=>s.parent_rev===task.rev)?'已提交补件':'待我补件';
  return '';
}
function action(label, callback, className = '') {
  const node = el('button', label, className);
  node.type = 'button';
  node.addEventListener('click', callback);
  return node;
}
function link(label, target, className = '') {
  const node = el('a', label, className);
  node.href = target;
  return node;
}
function fold(title, ...children) {
  const block = el('details');
  block.append(el('summary', title), ...children);
  return block;
}
function alertText(error) {
  $('#network-error').textContent = error.message;
  $('#network-error').hidden = false;
}
async function api(url, options = {}) {
  let response;
  const headers = new Headers(options.headers || {});
  if (options.method && options.method !== 'GET' && Team.session?.csrf) headers.set('X-CSRF-Token', Team.session.csrf);
  try { response = await fetch(url, {cache: 'no-store', ...options, headers}); }
  catch (error) {
    if (options.signal?.aborted) throw error;
    const connection=$('#connection');
    connection.textContent='连接中断';connection.dataset.offline='true';
    connection.hidden=connection.dataset.payment!=='true';
    throw new Error('暂时无法连接本机审核服务。服务恢复后可查看已提交任务。');
  }
  const data = await response.json();
  if (!response.ok) {
    const problem = new Error(data.error || '服务请求失败。');
    problem.status = response.status;
    problem.invoiceHistory = data.invoice_history;
    problem.incompleteNumbers = data.incomplete_numbers;
    problem.paymentSource = data.payment_source;
    throw problem;
  }
  return data;
}
function post(url, body) {
  return api(url, {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body)});
}
function caseName(row, pinRevision=false) {
  const prefix='合成演练 · ';
  const training=row.title.startsWith(prefix) && row.title.length>prefix.length;
  const params=pinRevision && row.rev>0 ? new URLSearchParams({rev:String(row.rev)}) : undefined;
  const label=training ? row.title.slice(prefix.length) : row.title;
  const title=row.task_kind==='reimbursement'?link(label,Team.hash('reimbursement-review/'+row.id),'case-link'):Team.paperLink(label,row.id,'case-link',params);
  title.dataset.caseId=row.id;
  if (training) title.setAttribute('aria-label',row.title);
  return {title,training};
}
function peekButton(row,sequence) {
  const button=action('',()=>Desk.peek(row,sequence),'icon-button case-peek');
  button.append(glyph('layout-sidebar-inset-reverse'));
  button.dataset.previewCase=row.id; button.title='速览任务';
  button.setAttribute('aria-label','速览 '+row.title); button.setAttribute('aria-haspopup','dialog');
  return button;
}
function renderList() {
  const list = $('#case-list');
  const visible = state.cases;
  list.replaceChildren();
  for (const row of visible) {
    const {title,training} = caseName(row);
    if (row.task_kind==='reimbursement') {
      const to=link('审核详情',Team.hash('reimbursement-review/'+row.id),'claim-ledger-open');
      const metadata=el('span','员工报销 · '+row.submitter_name+' · '+Reimbursements.money(row.claim_total),'small case-meta');
      list.append(box('ledger-row',box('case-name',box('case-glyph',glyph('receipt')),box('',title,metadata)),
        box('',Reimbursements.badge(row.stage)),el('span','人工审核','small'),el('span',time($('#desk-sort').value==='updated'?row.updated:row.created),'small row-date'),to));
      continue;
    }
    const metadata = el('span', [training ? '合成演练' : '',row.payer ? row.payer+' · ¥'+PaymentApplication.display(PaymentApplication.cents(row.payment_total))+' · '+row.recipient_count+' 行收款':profileName(row.profile)].filter(Boolean).join(' · '), 'small case-meta');
    if(row.supplement_parent) {
      const label='补件 · 原单 R'+row.parent_rev;
      let parent;
      if(Team.paymentEmployee()) {
        const target=row.payer?{return_rev:row.parent_rev,return_basis:row.parent_basis,return_signoff:row.parent_signoff}:{rev:row.parent_rev};
        parent=Team.paperLink(label,row.supplement_parent,'source-jump',new URLSearchParams(target));
      } else {
        const pins=new URLSearchParams({basis:row.parent_basis,signoff:row.parent_signoff});
        parent=link(label,Team.cases()+'/'+row.supplement_parent+'/reports/'+row.parent_rev+'/signed-decision?'+pins,'source-jump');
      }
      metadata.append(' · ',parent);
    }
    const badge=caseStatus(row),employeeStatus=row.payer && Team.paymentEmployee() && employeePaymentStatus(row);
    if(employeeStatus) badge.textContent=employeeStatus;
    const status = box('',badge);
    if (row.status === 'running' && !employeeStatus) status.append(el('small', row.progress + '%', 'small'));
    const result = row.verdict ? statusName(row.verdict) : '尚无建议';
    const verdict = box('row-result', el('span',result));
    verdict.dataset.verdict = row.verdict || '';
    if (row.issues || row.risks) verdict.append(el('small',
      [row.issues ? row.issues+' 项问题' : '', row.risks ? row.risks+' 项风险' : ''].filter(Boolean).join(' · '),'small'));
    const icon = box('case-glyph',glyph(row.profile===bankProfile || row.profile===travelProfile ? 'receipt' : 'journal-text'));
    list.append(box('ledger-row', box('case-name',icon,box('',title,metadata)), status, verdict,
      el('span', time($('#desk-sort').value==='updated' ? row.updated : row.created), 'small row-date'),peekButton(row,visible.filter(item=>item.task_kind!=='reimbursement'))));
  }
  if (!visible.length) list.append(el('p',Desk.emptyMessage(),'empty'));
  for (const button of document.querySelectorAll('[data-filter]')) {
    button.setAttribute('aria-pressed', String(button.dataset.filter === state.filter));
  }
}
async function loadReviewImage(image, source, signal, expectedHash) {
  const response = await fetch(source, {cache:'no-store',signal});
  if (!response.ok) {
    const detail = [401,403,404,409].includes(response.status) && await response.json().catch(()=>null);
    throw new Error(detail?.error || '原页加载失败。');
  }
  const blob = await response.blob();
  if (expectedHash) {
    if(!globalThis.crypto?.subtle) throw Error('当前浏览器无法核对原页摘要。');
    const digest = await crypto.subtle.digest('SHA-256',await blob.arrayBuffer());
    const actual = Array.from(new Uint8Array(digest),v=>v.toString(16).padStart(2,'0')).join('');
    if (actual!==expectedHash) throw Error('收到的原页与归档摘要不符。');
  }
  signal?.throwIfAborted();
  const objectUrl = URL.createObjectURL(blob);
  try {
    image.src = objectUrl;
    await image.decode();
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}
function markPageRects(overlay, rects) {
  overlay.replaceChildren();
  for (const bounds of rects) {
    if (!Array.isArray(bounds) || bounds.length!==4 || !bounds.every(n=>Number.isFinite(n) && n>=0 && n<=1)) continue;
    const [left,top,right,bottom]=bounds;
    if (right<=left || bottom<=top) continue;
    const rect=document.createElementNS('http://www.w3.org/2000/svg','rect');
    for (const [name,value] of Object.entries({x:left,y:top,width:right-left,height:bottom-top}))
      rect.setAttribute(name,String(1000*value));
    overlay.append(rect);
  }
}

function openPage(docId, pageNumber, highlight, lineHint, registerPair, rawRef) {
  const documents = state.bundle?.report.graph.documents || state.detail.documents;
  const item = documents.find(doc => doc.id===docId);
  if (item) OriginalReader.open(item,pageNumber,{highlight,lineHint,registerPair,rawRef});
}

function renderOriginalPage(item, pageNumber, {highlight,lineHint,registerPair,rawRef,printedSource,walkPoint,periodLine,transcriptAt}, selected, pageUrl, signal,readingMode) {
  const docId = item.id;
  const image = el('img', '', 'page-image');
  image.alt = item.name + ' 第 ' + pageNumber + ' 页';
  const enlarged = link('', pageUrl); enlarged.target = '_blank'; enlarged.rel = 'noopener';
  enlarged.title = '单独打开页图'; enlarged.setAttribute('aria-label',enlarged.title);
  enlarged.append(glyph('arrows-angle-expand'),el('span',enlarged.title));
  const overlay = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  overlay.setAttribute('viewBox', '0 0 1000 1000');
  overlay.setAttribute('preserveAspectRatio', 'none');
  overlay.setAttribute('aria-hidden', 'true');
  const plane = box('source-plane',image,overlay);
  const sheet = box('image-sheet',plane);
  const canvas = box('source-scroll',sheet);
  canvas.tabIndex=0; canvas.setAttribute('role','region'); canvas.setAttribute('aria-label','可滚动的原件页图');
  const levels = [100,125,150,200,300,400];
  let zoom = 0, turns = 0;
  const decrease = action('',()=>setZoom(zoom-1),'icon-button');
  const increase = action('',()=>setZoom(zoom+1),'icon-button');
  const fit = action('适宽',()=>setZoom(0),'zoom-fit');
  decrease.append(glyph('zoom-out')); increase.append(glyph('zoom-in'));
  decrease.setAttribute('aria-label','缩小原页'); increase.setAttribute('aria-label','放大原页');
  const scale = el('output','100%','zoom-scale'); scale.setAttribute('aria-label','相对适宽比例');
  const rotateLeft=action('',()=>rotate(-1),'turn-page'), rotateRight=action('',()=>rotate(1),'turn-page');
  rotateLeft.append(glyph('arrow-counterclockwise')); rotateRight.append(glyph('arrow-clockwise'));
  for (const [button,label] of [[rotateLeft,'向左旋转 90°'],[rotateRight,'向右旋转 90°']]) {
    button.setAttribute('aria-label',label); button.title=label; button.disabled=true;
  }
  const direction=el('output','','visually-hidden'); direction.setAttribute('aria-label','页图方向');
  const tools = box('source-tools',box('source-adjust',box('zoom-group',decrease,scale,increase,fit),
    box('zoom-group',rotateLeft,rotateRight,direction)),enlarged);
  const left = box('viewer-original',tools,canvas);
  const right = box('viewer-facts', el('h3', '本页引文'));
  if(item.mail_source) right.append(PaymentMail.button(state.detail.id,state.bundle?.rev,item.mail_source));
  left.id = 'viewer-original'; right.id = 'viewer-facts';
  left.tabIndex = right.tabIndex = -1;
  const pageFacts = (state.bundle?.report.graph.facts || []).filter(fact => fact.doc === docId && fact.page === pageNumber)
    .map(fact=>MandateOriginals.images.has(item.ext) && fact.source_line?{...fact,source_line:null}:fact);
  const boardRefs = boardPageReferences(state.bundle?.report.graph, docId, pageNumber, pageFacts);
  const repairRefs = repairPageReferences(state.bundle?.report.graph, docId, pageNumber, pageFacts);
  const paper=state.bundle?.report;
  const word=WordSigning.resolve(paper?.findings.find(f=>f.rule==='H01'),paper?.graph,paper?.calls.pages);
  const registerRefs=ReinspectionTrail.pageReferences(paper?.findings.find(f=>f.rule==='H02'),paper?.graph,docId,pageNumber);
  const timingRows=ReinspectionTiming.pageReferences(paper?.findings.find(f=>f.rule==='H02'),paper?.graph,docId,pageNumber);
  const useRefs=InspectionUse.pageReferences(paper,docId,pageNumber);
  const signingRefs=contractSigningSources(paper).filter(s=>s.doc.id===docId && s.page===pageNumber);
  const numberRefs=measurementNumberSources(paper).filter(s=>s.doc.id===docId && s.page===pageNumber && s.rawLine && s.rects.length);
  const equipmentRefs=InspectionCoverage.registerSources(paper).filter(s=>s.doc.id===docId && s.page===pageNumber && s.rawLine && s.rects.length);
  const otherRefs = [...(printedSource?[printedSource]:[]), ...SignaturePurposes.reportLines(paper,docId,pageNumber), ...equipmentRefs, ...numberRefs, ...signingRefs, ...PaymentQuality.pageReferences(paper,docId,pageNumber), ...InstallmentCount.pageReferences(paper,docId,pageNumber), ...useRefs, ...registerRefs, ...boardRefs, ...repairRefs, ...PhaseEvidence.pageReferences(paper?.graph,docId,pageNumber,pageFacts,lineHint,paper?.calls.pages)];
  const timingRefs=timingRows.filter(s=>!otherRefs.some(r=>r.rawLine===s.rawLine));
  const contractRefs=[...ContractFolios.pageReferences(docId,pageNumber),...ContractCalendar.pageReferences(docId,pageNumber)];
  const preferred=[...contractRefs,...otherRefs].find(r=>r.ref===rawRef);
  const pageRefs=[];
  for (const row of [...(preferred?[preferred]:[]),...timingRefs,...otherRefs,...contractRefs]) {
    if (!pageRefs.some(r=>r.ref===row.ref || (row.rawLine && r.rawLine===row.rawLine))) pageRefs.push(row);
  }
  const comparedFact=registerPair && pageFacts.find(f=>f.id===registerPair.fact && f.field==='acceptance_result' && f.source_line?.rects?.length);
  const comparedNote=registerPair && registerRefs.find(s=>s.rawLine===registerPair.line && s.rawLine!==comparedFact?.source_line.number);
  const comparison=comparedFact && comparedNote ? box('trail-reader-pair') : null;
  if (comparison) {
    comparison.setAttribute('role','group'); comparison.setAttribute('aria-label','切换同页核对位置');
    const announce=el('output','','visually-hidden');
    for (const [ref,label,line,quote] of [[comparedFact.id,'复验结论',comparedFact.source_line.number,comparedFact.quote],
                                         [comparedNote.ref,'复验附注',comparedNote.rawLine,comparedNote.quote]]) {
      const control=action('',()=>{selectReference(ref,false); announce.textContent=quote;});
      control.dataset.pairRef=ref;
      control.append(el('strong',label),el('small','第 '+line+' 行'));
      comparison.append(control);
    }
    comparison.append(announce); left.insertBefore(comparison,canvas);
  }
  const rawLines = pageRefs.filter(source => source.rawLine);
  const initialRaw = !periodLine && rawLines.find(source => source.rawLine === lineHint);
  let showAllFacts = !initialRaw && !pageFacts.some(f=>f.id===highlight);
  const coverage = state.bundle?.report.graph.delegation_coverage;
  const nameHolds = new Map([...(coverage?.agent_holds || []),...(coverage?.signer_holds || [])]
    .filter(h=>h.doc===docId && h.page===pageNumber && h.lines?.length).map(h=>[h.fact,h]));
  const editable = canReviewCurrentPaper();
  const reviewedParties=PartyReadings.onPage(state.bundle?.report,docId,pageNumber);
  let focusRow, annotations,transcript;
  function setZoom(index) {
    zoom = Math.max(0,Math.min(index,levels.length-1));
    sheet.style.width=levels[zoom]+'%';
    scale.textContent=levels[zoom]+'%';
    decrease.disabled=zoom===0;
    increase.disabled=zoom===levels.length-1;
    if (!zoom) canvas.scrollLeft=0;
    revealPageMark();
  }
  function orient() {
    const w=image.naturalWidth,h=image.naturalHeight;
    if (!w || !h) return;
    sheet.style.aspectRatio=turns%2?h+' / '+w:w+' / '+h;
    sheet.dataset.turn=String(turns);
    plane.style.width=(turns%2?100*w/h:100)+'%';
    plane.style.aspectRatio=w+' / '+h;
  }
  function rotate(step) {
    const before=sheet.getBoundingClientRect(), pane=canvas.getBoundingClientRect();
    if (!before.width || !before.height || !image.naturalWidth) return;
    const center=(a,b,start,end)=>(Math.max(a,start)+Math.min(b,end))/2;
    const x=(center(before.left,before.right,pane.left,pane.right)-before.left)/before.width;
    const y=(center(before.top,before.bottom,pane.top,pane.bottom)-before.top)/before.height;
    turns=(turns+step+4)%4; orient();
    const after=sheet.getBoundingClientRect();
    canvas.scrollLeft+=(after.left+(step===1?1-y:y)*after.width)-(pane.left+canvas.clientWidth/2);
    canvas.scrollTop+=(after.top+(step===1?x:1-x)*after.height)-(pane.top+canvas.clientHeight/2);
    direction.textContent=turns?'顺时针 '+(turns*90)+'°':'原始方向';
    revealPageMark();
  }
  decrease.disabled=increase.disabled=fit.disabled=true;
  function revealPageMark() {
    if (!left.isConnected || !image.naturalWidth) return;
    const mark=plane.querySelector('.walk-point-cursor') || overlay.firstElementChild || plane.querySelector('.walk-point-draft,.walk-point-saved');
    const rect = mark?.getBoundingClientRect();
    if (!rect) return;
    const pane = canvas.getBoundingClientRect();
    if (rect.top < pane.top + 8 || rect.bottom > pane.bottom - 8)
      canvas.scrollTop += (rect.top + rect.bottom - pane.top - pane.bottom) / 2;
    if (rect.left < pane.left + 8 || rect.right > pane.right - 8)
      canvas.scrollLeft += (rect.left + rect.right - pane.left - pane.right) / 2;
  }
  function locate(fact, raw) {
    const ref = fact?.id || raw?.ref || '';
    annotations?.sync(ref);
    comparison?.querySelectorAll('button').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.pairRef===ref)));
    markPageRects(overlay,fact?.source_line?.rects || raw?.rects || []);
    transcript?.anchor(PaymentTranscript.keyFor(fact,raw?.rawLine),true);
    for (const row of right.querySelectorAll('.evidence-row')) {
      const rowRef = row.dataset.fact || row.dataset.sourceRef;
      row.classList.toggle('located', Boolean(ref) && rowRef === ref);
      if (rowRef) row.hidden = !showAllFacts && rowRef !== ref;
    }
    if (fieldPicker) fieldPicker.value=showAllFacts ? '' : ref;
    if (compareButton) {
      const next = pageRefs[(pageRefs.findIndex(source => source.ref === ref) + 1) % pageRefs.length];
      compareButton.textContent = '对照' + next.label;
      compareButton.dataset.nextRef = next.ref;
    }
    revealPageMark();
  }
  function focusObservation(source, raw=null, moveFocus=true) {
    locate(source, raw);
    const target = right.querySelector('.located');
    if (!moveFocus || !target) return;
    target.tabIndex = -1;
    target.focus({preventScroll:true});
    target.scrollIntoView({block:'nearest'});
  }
  function selectReference(ref, moveFocus) {
    const fact = pageFacts.find(f => f.id === ref);
    const raw = rawLines.find(source => source.ref === ref);
    showAllFacts = !fact && !raw;
    right.classList.toggle('quote-index',showAllFacts);
    if (showAllFacts) {
      if(fieldPicker) fieldPicker.value='';
      annotations?.sync('');
      comparison?.querySelectorAll('button').forEach(b=>b.setAttribute('aria-pressed','false'));
      markPageRects(overlay,[]);
      for (const row of right.querySelectorAll('.evidence-row')) {
        row.hidden = false; row.classList.remove('located');
      }
      return;
    }
    focusObservation(fact, raw, moveFocus);
  }
  let fieldPicker, compareButton;
  if (pageFacts.length || rawLines.length) {
    fieldPicker=el('select'); fieldPicker.setAttribute('aria-label','定位本页引文');
    fieldPicker.id='reader-citation-picker';
    const pickerLabel = el('label','本页引文');
    pickerLabel.htmlFor=fieldPicker.id;
    right.querySelector('h3').replaceChildren(pickerLabel);
    fieldPicker.add(new Option('全部引文 · '+(pageFacts.length + rawLines.length)+' 项',''));
    const listed = new Set();
    for (const [label,refs] of [['复验间隔原行',timingRefs],['审批决定与待核原文',boardRefs],['整改状态与原行',repairRefs],['复验附注',registerRefs],['原件依据',pageRefs]]) {
      const group = el('optgroup');
      group.label = label;
      for (const source of refs) {
        if (!listed.has(source.ref) && pageRefs.some(r=>r.ref===source.ref)) {
          group.append(new Option(source.option,source.ref)); listed.add(source.ref);
        }
      }
      if (group.childElementCount) fieldPicker.append(group);
    }
    for (const fact of pageFacts) {
      if (!pageRefs.some(source => source.ref === fact.id)) fieldPicker.add(new Option(fact.label+' · '+fact.value,fact.id));
    }
    for (const option of fieldPicker.options) {
      const pair=reviewedParties.get(option.value);
      if (pair) option.textContent=pair.role+' · '+(option.value===pair.added.id?'据原件补录':'模型观察');
    }
    fieldPicker.addEventListener('change',() => selectReference(fieldPicker.value,annotations?.button.getAttribute('aria-pressed')!=='true'));
    fieldPicker.addEventListener('keydown',event=>{
      if (annotations?.button.getAttribute('aria-pressed')!=='true' || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      const last=fieldPicker.options.length-1, at=fieldPicker.selectedIndex;
      const next={ArrowUp:Math.max(0,at-1),ArrowDown:Math.min(last,at+1),Home:0,End:last}[event.key];
      if (next===undefined) return;
      event.preventDefault(); fieldPicker.selectedIndex=next; selectReference(fieldPicker.value,false);
    });
    const navigator = box('field-navigator',right.querySelector('h3'),fieldPicker);
    if (pageRefs.length > 1 && !comparison) {
      const announcement = el('output','','visually-hidden');
      compareButton = action('对照'+pageRefs[0].label,() => {
        const next = pageRefs.find(source => source.ref === compareButton.dataset.nextRef);
        selectReference(next.ref, false);
        announcement.textContent = next.label+' · '+next.quote;
      },'approval-switch');
      compareButton.dataset.nextRef = pageRefs[0].ref;
      fieldPicker.before(compareButton);
      navigator.append(announcement);
    }
    right.prepend(navigator);
  }
  const selectionCount = el('span','','small');
  function selectionText() {
    selectionCount.textContent = selected.size ? '本页已选 '+selected.size+' 项引文' : '';
  }
  function indexButton(ref, label, value) {
    const button = action('',()=>selectReference(ref,true),'reader-quote');
    button.append(box('reader-quote-text',el('small',label),el('strong',value)),glyph('chevron-down'));
    return button;
  }
  right.classList.toggle('quote-index',showAllFacts);
  for (const fact of pageFacts) {
    const row = box('evidence-row');
    row.dataset.fact = fact.id;
    const label = el('label', '', 'check-label');
    if (editable) {
      const check = el('input'); check.type = 'checkbox'; check.value = fact.id;
      check.checked = selected.has(fact.id);
      check.setAttribute('aria-label','选择'+fact.label+'，'+fact.value);
      check.addEventListener('change', () => {
        if (check.checked) selected.add(fact.id); else selected.delete(fact.id);
        submit.disabled = selected.size === 0;
        selectionText();
      });
      label.append(check);
    }
    label.append(el('strong', fact.label + ' · ' + fact.value));
    const pair=reviewedParties.get(fact.id), isModel=pair?.model.id===fact.id;
    row.append(label, indexButton(fact.id,fact.label,fact.value), tag(fact.status));
    if (isModel) row.append(PartyReadings.panel(pair,editable,()=>{
      markPageRects(overlay,pair.added.source_line.rects);
      revealPageMark();
      left.focus({preventScroll:true});
      (overlay.querySelector('rect') || left).scrollIntoView({block:'center'});
    },()=>selectReference(pair.added.id,true)));
    else row.append(el('blockquote',fact.quote));
    row.append(el('small',fact.id+' · '+(fact.source_line?'文字层第 '+fact.source_line.number+' 行':'模型定位：页'+statusName(fact.region)),'small'));
    if (pair?.added.id===fact.id) row.append(action('对照模型初读',()=>selectReference(pair.model.id,true),'ref'));
    if (fact.source_line) row.append(fold('对照本机文字层', el('blockquote', fact.source_line.text)));
    const nameHold = nameHolds.get(fact.id);
    if (nameHold) {
      const native = box('mandate-name-source',el('strong','核对姓名栏原文'));
      native.dataset.mandateKind = nameHold.kind;
      for (const line of nameHold.lines) native.append(el('small','原页第 '+line.line+' 行','small'),el('blockquote',line.quote));
      row.append(native);
    }
    if (fact.origin === 'verified_printed_heading') row.append(el('small','标题来自可定位文字层，经模型对照页图复检。','small'));
    if (fact.origin === 'printed_quality_number') {
      const trace=state.bundle.report.calls.pages.find(t=>t.doc===docId && t.page===pageNumber);
      const check=trace?.check;
      const review=fold('核对编号字段的两项读图结果');
      review.classList.add('quality-number-check');
      for (const key of [fact.id.split('/f').pop(),fact.classification_index]) {
        const input=check?.input?.find(v=>v.index===key);
        const vote=check?.output?.checks?.find(v=>v.index===key);
        if (input && vote) review.append(el('p',input.field+' · '+({clear:'与原页相符',conflict:'与原页冲突',unreadable:'无法辨读'}[vote.support])),
          el('blockquote',input.quote));
      }
      row.append(review);
    }
    if (fact.origin === 'printed_claim_pair') row.append(el('small','模型原列为随附票号。原页同一行明列代码和号码，逐项读图复检已核对这段引文。','small'));
    const qualityHold = state.bundle.report.graph.quality_references?.holds.find(h => h.fact === fact.id);
    if (qualityHold) {
      const note = box('quality-number-hold');
      note.append(el('strong', '需核对完整编号'));
      for (const line of qualityHold.lines) {
        note.append(el('blockquote', '本页第 '+line.number+' 行 · '+line.quote));
        const source = pageFacts.find(f => f.id !== fact.id && f.source_line?.number === line.number && f.source_line.text === line.quote);
        if (source) note.append(action('定位同页展示说明', () => focusObservation(source), 'ref'));
      }
      for (const observation of qualityHold.observations) {
        note.append(el('blockquote', '本页读图引文 · '+observation.quote));
        const source = pageFacts.find(f => f.id === observation.fact);
        if (source) note.append(tag(source.status), action('定位同页展示说明', () => focusObservation(source), 'ref'));
      }
      row.append(note);
    }
    if (state.bundle.report.graph.number_masks?.facts.some(m=>m.fact===fact.id))
      row.append(el('small','原文含遮盖位或只列尾号。取得完整票号后可重新核对。','small'));
    const partialTransfer = state.bundle.report.graph.transfer_references?.facts.find(m=>m.fact===fact.id);
    if (partialTransfer) {
      const pending = partialTransfer.state==='pending_note';
      const unchecked = partialTransfer.state==='visibility_unchecked';
      row.append(el('strong',unchecked?'待核整页展示范围':pending?'流水展示说明待核图':'流水号待补全'));
      for (const line of partialTransfer.lines.filter(l=>l.number!==fact.source_line?.number))
        row.append(el('blockquote','本页第 '+line.number+' 行 · '+line.text));
      for (const note of partialTransfer.notes || []) {
        const source = pageFacts.find(f=>f.id===note.fact);
        if (source) row.append(el('blockquote',note.quote),tag(note.status),action('定位同页展示说明',()=>focusObservation(source),'ref'));
      }
      row.append(el('small',unchecked?'核对整张回单的流水栏、页脚和备注后，可在核图意见中记录展示范围。':
        pending?'核对这条说明后可重新审核。':'取得完整流水后可查找相同回单、复算累计付款。','small'));
      if (editable && unchecked) row.append(action('记录流水展示范围',()=>{
        openReview([fact.id],true);
      },'ref'));
    }
    if (fact.visual_check) row.append(el('small', '模型二次读图 · ' +
      ({clear:'可辨认', conflict:'存在差异', unreadable:'无法核实'}[fact.visual_check] || fact.visual_check), 'small'));
    if (fact.source_line?.rects?.length) row.append(action('定位原文', () => locate(fact), 'ref'));
    if (fact.attestation) {
      row.append(el('p', fact.attestation.reviewer + ' · ' + fact.attestation.note, 'muted'));
      const scope=fact.attestation.source_check?.reference_visibility;
      if (scope) row.append(el('strong',scope.opinion==='complete'?'整页核图已确认流水完整显示':'整页核图已确认流水仅部分显示'));
    }
    if (fact.amendment) {
      const previous = fact.original_candidate;
      row.append(fold('人工' + (previous ? '更正' : '补录') + '来源', el('p', fact.amendment.reviewer + ' · ' +
        fact.amendment.note), el('p', previous ? '原模型引文：' + previous.quote + '（' + previous.value + '）' : '此字段由审计人员据图补录。')));
    }
    const checks = new Map();
    for (const record of [fact.amendment,fact.attestation]) {
      const check = record?.source_check;
      if (check) checks.set(check.rev+'@'+check.checked_at,check);
    }
    for (const check of checks.values()) {
      const anchor = link('打开核图时的第 '+check.page+' 页',base()+'/documents/'+check.doc+'/pages/'+check.page+'?rev='+check.rev,'source-jump');
      anchor.target = '_blank'; anchor.rel='noopener';
      const params = new URLSearchParams({rev:String(check.rev)});
      if (check.operation!=='add') params.set('fact',fact.id);
      const paper = Team.paperLink('查看核图时的底稿 R'+check.rev,state.detail.id,'source-jump',params);
      paper.target='_blank'; paper.rel='noopener';
      const download = link('下载当时的原件',base()+'/documents/'+check.doc+'/original?rev='+check.rev);
      const receipt = fold('核图时的原件与页图 · R'+check.rev,
        el('p',time(check.checked_at)+' · '+({confirm:'确认字段',correct:'更正字段',add:'补录字段'}[check.operation])),
        box('chips',anchor,paper,download),el('p','原件 SHA-256'),el('code',check.original_sha256),el('p','页图 SHA-256'),el('code',check.page_sha256),
        el('p','核图时的底稿 SHA-256'),el('code',check.report_hash));
      receipt.classList.add('field-source-check'); row.append(receipt);
    }
    if (editable && !(isModel && pair.row.state==='pending')) row.append(action('更正字段', () => openAmend(docId, pageNumber, fact), 'ref'));
    if (fact.id === highlight) focusRow = row;
    right.append(row);
  }
  const gaps = (state.bundle?.report.graph.gaps || []).filter(g => g.doc === docId && g.page === pageNumber && g.quote && (!periodLine || g.line!==periodLine.line));
  if (periodLine) gaps.push({line:periodLine.line,quote:periodLine.quote,quality:'service_period_hold'});
  const addenda = state.bundle?.report.graph.quality_addenda;
  if (addenda && lineHint && !gaps.some(g=>g.line===lineHint)) {
    const count = addenda.quantities?.lines.find(s=>s.doc===docId && s.page===pageNumber && s.line===lineHint);
    const payment=PhaseEvidence.amendmentLines(state.bundle.report.graph).find(s=>s.doc===docId && s.page===pageNumber && s.line===lineHint);
    const note = count || payment || [...addenda.signals,...addenda.limited_numbers].find(s=>s.doc===docId && s.page===pageNumber && s.line===lineHint);
    if (note) gaps.push({...note,field:note.field==='quantity_note'?'other':note.field,
      quality:count?'quantity_reference':payment?'payment_amendment_reference':'addendum_reference'});
  }
  const signers = state.bundle?.report.graph.acceptance_authority_sources;
  if (signers && lineHint && !gaps.some(g=>g.line===lineHint)) {
    const source = [...signers.clauses,...signers.signatures].find(s=>s.doc===docId && s.page===pageNumber && s.line===lineHint);
    if (source) gaps.push({...source,quality:'signer_reference'});
  }
  const batches=state.bundle?.report.graph.delivery_batch_sources;
  const batchNote = lineHint && batches?.remarks?.find(row => row.doc===docId && row.page===pageNumber && row.line===lineHint);
  if (batchNote && !gaps.some(g=>g.line===lineHint)) gaps.push({...batchNote,quality:'delivery_batch_clause'});
  const monetary=state.bundle?.report.graph.stage_payment_sources;
  const modelLines=state.bundle?.report.graph.equipment_model_sources?.lines;
  if (lineHint && modelLines && !gaps.some(g=>g.line===lineHint)) {
    const line=modelLines.find(r=>r.doc===docId && r.page===pageNumber && r.line===lineHint);
    if (line) gaps.push({...line,quality:'equipment_model_reference'});
  }
  if (monetary && lineHint && !gaps.some(g=>g.line===lineHint)) {
    const note=monetary.notes.find(r=>r.doc===docId && r.page===pageNumber && r.line===lineHint);
    const raw=monetary.pages.find(p=>p.doc===docId && p.page===pageNumber)?.uncovered.find(r=>r.line===lineHint);
    const row=note || raw;
    if (row) gaps.push({...row,quality:'stage_transfer_reference'});
  }
  const packets=state.bundle?.report.graph.receipt_packet_sources?.packets;
  if (packets && lineHint && !gaps.some(g=>g.line===lineHint)) {
    const page=packets.find(p=>p.doc===docId)?.pages.find(p=>p.page===pageNumber);
    const row=page?.rows.find(r=>r.line===lineHint);
    if (row) gaps.push({...row,quality:'receipt_page_reference',field:['continuation','partial_number'].includes(row.field)?null:row.field});
  }
  if (batches && lineHint && !gaps.some(g=>g.line===lineHint)) {
    const source=batches.signals.find(s=>s.doc===docId && s.page===pageNumber && s.line===lineHint);
    if (source) gaps.push({...source,quality:'delivery_batch_clause'});
  }
  const effect=state.bundle?.report.graph.contract_effect_sources;
  for (const source of rawLines) {
    if (!gaps.some(g => g.line === source.rawLine))
      gaps.push({line:source.rawLine,quote:source.quote,quality:source.quality || 'approval_reference'});
  }
  if (effect && lineHint && !gaps.some(g=>g.line===lineHint)) {
    const source=effect.conditions.find(s=>s.doc===docId && s.page===pageNumber && s.line===lineHint);
    if (source) gaps.push({...source,quality:source.kind==='approval_note'?'approval_reference':'effect_reference'});
  }
  const warranty=state.bundle?.report.graph.warranty_sources;
  if (warranty && lineHint && !gaps.some(g=>g.line===lineHint)) {
    const source=warranty.lines.find(s=>s.doc===docId && s.page===pageNumber && s.line===lineHint);
    if (source) gaps.push({...source,quality:'warranty_reference'});
  }
  const windows=state.bundle?.report.graph.payment_window_sources;
  if (windows && lineHint && !gaps.some(g=>g.line===lineHint)) {
    const source=windows.lines.find(s=>s.doc===docId && s.page===pageNumber && s.line===lineHint);
    if (source) gaps.push({...source,quality:'payment_window_reference'});
  }
  const reservations=state.bundle?.report.graph.acceptance_reservation_sources;
  if (reservations && lineHint && !gaps.some(g=>g.line===lineHint)) {
    const source=[...reservations.lines,...(reservations.supplier_rows || [])].find(s=>s.doc===docId && s.page===pageNumber && s.line===lineHint);
    if (source) gaps.push({...source,quality:['seller','delivery_note'].includes(source.kind)?'supplier_reference':'reservation_reference'});
  }
  if (lineHint && !gaps.some(g=>g.line===lineHint)) {
    const report=state.bundle?.report, h02=report?.findings.find(f=>f.quality_comparison?.reading_notes || f.reading_caveats);
    const note=(h02?.quality_comparison?.reading_notes || h02?.reading_caveats)?.find(n=>n.doc===docId && n.page===pageNumber && n.line===lineHint);
    if (note && PaymentQuality.bind(h02,report)) gaps.push({line:note.line,quote:note.quote,quality:'measurement_precision'});
  }
  for (const gap of gaps) {
    const label = {inspection_reference:'设备检验原行',contract_signing_reference:'合同签章原行',payment_release_reference:'放行依据原行',acceptance_opinion_reference:'付款意见原行',payment_amendment_reference:'付款变更所据原行',invoice_receipt_reference:'收票条件所据原行',repair_completion_reference:'整改记录原行',equipment_model_reference:'设备型号核对原行',stage_transfer_reference:'分笔付款所据原行',receipt_page_reference:'验收合订件原行',addendum_reference:'补充协议所据原文',quantity_reference:'交付数量核对原文',signer_reference:'验收签认所据原文',delivery_batch_clause:'分批交付待核原文',effect_reference:'合同生效所据原文',approval_reference:'董事会审批记录原文',warranty_reference:'质保金所据原文',payment_window_reference:'付款时限所据原文',reservation_reference:'验收附注原文',supplier_reference:'供应方核对原文'}[gap.quality] || '待核的原文字层';
    const held=gap.quality==='service_period_hold';
    const timingRow=timingRefs.find(r=>r.rawLine===gap.line);
    const raw = !held && rawLines.find(source => source.rawLine === gap.line);
    const heading=held?'服务期间待核条款':contractRefs.includes(raw) || ['acceptance_clock_source','signer_date_source','payment_execution_source','batch_stamp_source','advance_guarantee_source','warranty_date_source','inspection_use_source','installment_count_source','contract_form_source','measurement_number_source','delivery_register_source','inspection_report_source','payment_expense_line','invoice_number_line','delivery_scope_line','fee_acceptance_line','roster_line'].includes(raw?.quality)
      ? raw.label : timingRow?.label || (gap.quality==='register_reference'?'复验附注':gap.quality==='measurement_precision'?'测量精度说明':label);
    const quote=['batch_stamp_source','advance_guarantee_source','warranty_date_source','inspection_use_source','delivery_register_source','inspection_report_source','payment_expense_line','invoice_number_line','delivery_scope_line','fee_acceptance_line','roster_line'].includes(raw?.quality)?raw.quote:gap.quote;
    const locationLabel=raw?.worksheet?PaymentDeliveryScope.cellLocation(raw):'第 '+gap.line+' 行';
    const section = box('evidence-row',el('h4',heading+' · '+locationLabel),el('blockquote',quote));
    if (raw?.invoiceReview) PaymentInvoiceReview.register(section,raw.invoiceReview);
    if (raw?.quality==='installment_count_source') section.append(el('small','模型摘录（独立复读支持） · '+raw.modelQuote,'small'));
    section.dataset.gapLine = String(gap.line);
    if (raw) {
      section.dataset.sourceRef = raw.ref;
      if (['payment_expense_line','delivery_scope_line','fee_acceptance_line','roster_line'].includes(raw.quality)) {
        section.dataset.expense=raw.expense;section.dataset.payrow=raw.payrow;
        if (raw.expense_rule) section.dataset.expenseRule=raw.expense_rule;
      }
      section.prepend(indexButton(raw.ref,heading+' · 第 '+gap.line+' 行',quote));
      if (boardRefs.includes(raw)) section.dataset.boardRef = raw.ref;
    }
    if (gap.line===lineHint) {
      section.classList.add('located');
      focusRow=section;
    }
    if (['payment_expense_line','delivery_scope_line','fee_acceptance_line','roster_line'].includes(raw?.quality) && raw.expense_rule && PaymentReviewLog.writable(state.bundle)) {
      const finding=paper.findings.find(f=>f.id===raw.expense_rule);
      const cite=action('引用作复核凭证',()=>{
        const reviewed=state.bundle.review_log.states[finding.id]?.action==='review';
        PaymentReviewLog.open(finding,reviewed?'note':'review',raw);
      },'text-button');
      cite.dataset.citeReview=raw.ref;section.append(cite);
    }
    const field = ['mandate_clause','addendum_clause','acceptance_authority_clause','delivery_batch_clause'].includes(gap.quality) ? null : gap.field || gap.title_hint;
    const signing=word?.readings.find(r=>r.row.doc===docId && r.row.page===pageNumber &&
      r.row.line===gap.line && r.row.quote===gap.quote);
    if (raw?.invoiceReview && editable) {
      const match=PaymentInvoiceReview.binding(raw.invoiceReview);
      if (match) section.append(action('核图更正票号',()=>openAmend(docId,pageNumber,match.fact,{invoiceReview:raw.invoiceReview}),'ref'));
    } else if (signing) {
      const edit=WordSigning.editButton(signing);
      if (edit) section.append(edit);
    } else if (editable && field) {
      const unresolved=pageFacts.filter(f=>['visual','unsupported'].includes(f.status));
      const matching=unresolved.filter(f=>f.source_line?.number===gap.line && f.source_line.text===gap.quote);
      const candidates=matching.length?matching:unresolved.filter(f=>f.field===field && !f.source_line);
      const label=candidates.length && candidates[0].field!==field?'据原文更正字段类别':'据此行更正候选';
      if (candidates.length <= 1) section.append(action(candidates.length ? label : '据此行补录',
        ()=>openAmend(docId,pageNumber,candidates[0],{field,quote:gap.quote}),'ref'));
    }
    right.append(section);
  }
  if (!pageFacts.length && !rawLines.length && !periodLine) right.append(el('p', '本页尚无可展示的提取记录。', 'muted'));
  const submit = action('记录所选引文的核图意见', () => {
    openReview([...selected]);
  }, 'primary');
  submit.disabled = true;
  selectionText();
  if (editable) {
    const reviewActions=box('review-selection');
    if (pageFacts.length) reviewActions.append(submit);
    reviewActions.append(action('补录本页字段', () => openAmend(docId, pageNumber, null)),selectionCount);
    right.append(reviewActions);
  }
  const controls = editable ? [...right.querySelectorAll('button:enabled,input:enabled')].filter(control => control!==compareButton && !control.classList.contains('reader-quote')) : [];
  for (const control of controls) control.disabled = true;
  const notice=box('source-error');
  const loadStatus=el('span','原页加载失败。');
  const retry=action('重新加载页图',load,'ref');
  notice.append(loadStatus,retry); notice.setAttribute('role','alert');
  annotations=OriginalReader.markCitations(state.bundle,docId,pageNumber,plane,tools,selectReference);
  async function load() {
    const returnFocus=document.activeElement===retry;
    retry.disabled=true;
    if (notice.isConnected) { loadStatus.textContent='正在重新载入原页…'; notice.setAttribute('aria-busy','true'); }
    try {
      await loadReviewImage(image,pageUrl,signal);
      if (signal.aborted) return;
      notice.remove();
      sheet.hidden=false; image.hidden=false; overlay.removeAttribute('hidden'); orient();
      if (annotations) annotations.button.hidden=false;
      rotateLeft.disabled=rotateRight.disabled=fit.disabled=false;
      setZoom(zoom);
      for (const control of controls) control.disabled=false;
      submit.disabled = !selected.size;
      if (paper) {
        const digest=graphIndex(paper.graph).nodes.get(docId+'/p'+pageNumber)?.sha256;
        if (/^[a-f0-9]{64}$/u.test(digest)) pageView.dataset.pageSha256=digest;
      }
      if (returnFocus && canvas.isConnected && $('#page-dialog').open) canvas.focus({preventScroll:true});
    } catch (error) {
      if (signal.aborted) return;
      delete pageView.dataset.pageSha256;
      sheet.hidden=true; image.hidden=true; overlay.setAttribute('hidden','');
      decrease.disabled=increase.disabled=fit.disabled=rotateLeft.disabled=rotateRight.disabled=true;
      loadStatus.textContent=error.message && error.name==='Error' ? error.message : '原页加载失败。'; notice.removeAttribute('aria-busy'); retry.disabled=false;
      if (!notice.isConnected) left.prepend(notice);
      if (returnFocus && retry.isConnected && $('#page-dialog').open) retry.focus({preventScroll:true});
      return;
    }
    if (walkPoint!==undefined) {
      try {
        const {restorePoint}=await import('./assets/walkthrough-point.js');
        if (!signal.aborted && pageView.isConnected) restorePoint(pageView,walkPoint,()=>{
          if (zoom===0 && canvas.clientWidth>0 && canvas.clientWidth<600) {
            const available=Math.min(300,100*image.naturalWidth/canvas.clientWidth);
            setZoom(Math.max(0,levels.findLastIndex(level=>level<=available)));
          }
        });
      } catch {
        if (!signal.aborted && pageView.isConnected) tools.append(el('span','走查标记未载入，刷新可重试。','small'));
      }
    }
  }
  $('#page-title').replaceChildren(item.name,el('span',' · 第 '+pageNumber+' 页',item.pages>1?'visually-hidden':''));
  $('#page-title').title = item.name;
  const jumpTo = (pane, target) => {
    pane.focus({preventScroll:true});
    (target || pane).scrollIntoView({block:'center'});
  };
  const originalButton = action('看原页', () => {transcript?.mode(false);jumpTo(left,overlay.querySelector('rect'));});
  const quotesButton = action('看引文', () => jumpTo(right,right.querySelector('.located')));
  originalButton.setAttribute('aria-controls',left.id); quotesButton.setAttribute('aria-controls',right.id);
  const pageView = box('page-view', left, right);
  pageView.dataset.doc = docId; pageView.dataset.page = String(pageNumber);
  if (paper) { pageView.dataset.caseId=paper.case_id; pageView.dataset.rev=String(state.bundle.rev); }
  if (lineHint) pageView.dataset.line = String(lineHint);
  const viewerNav=box('viewer-nav', originalButton, quotesButton);
  $('#page-content').replaceChildren(viewerNav, pageView);
  if (!$('#page-dialog').open) $('#page-dialog').showModal();
  if(paper?.graph.payment_request) {
    transcript=PaymentTranscript.create(state.bundle,{
      onMode(text) {readingMode.text=text;tools.hidden=text;canvas.hidden=text;if(!text) revealPageMark();},
      onOriginal({fact,rects,line}) {
        selectReference(fact || '',false);markPageRects(overlay,rects);
        if(line) pageView.dataset.line=String(line);else delete pageView.dataset.line;
        revealPageMark();canvas.focus({preventScroll:true});
      }
    });
    const compact=matchMedia('(max-width:760px)');
    function placeMode() {
      if(compact.matches) {originalButton.remove();viewerNav.prepend(transcript.controls);}
      else {left.prepend(transcript.controls);viewerNav.prepend(originalButton);}
    }
    placeMode();compact.addEventListener('change',placeMode,{signal});
    for(const button of transcript.controls.querySelectorAll('button')) button.setAttribute('aria-controls',left.id);
    transcript.controls.addEventListener('click',()=>{if(compact.matches) jumpTo(left,transcript.isText()?transcript.pane:canvas);});
    canvas.after(transcript.pane);
    transcript.setPage(item,pageNumber,transcriptAt || PaymentTranscript.keyFor(pageFacts.find(f=>f.id===highlight),lineHint));
    transcript.mode(readingMode.text);
    signal.addEventListener('abort',()=>transcript.dispose(),{once:true});
  }
  load();
  if (focusRow) {
    const fact=pageFacts.find(f=>f.id===highlight);
    if (fact || initialRaw) locate(fact, initialRaw);
    if (periodLine) focusRow.classList.add('located');
    focusRow.scrollIntoView({block: 'nearest'});
  }
}
function citation(ref,finding) {
  const index = state.bundle && graphIndex(state.bundle.report.graph);
  const prior = index?.prior.get(ref);
  if (prior) {
    const label = prior.title+' · R'+prior.rev+' 第 '+prior.page+' 页 · '+(prior.label || '发票号码');
    return Team.paperLink(label,prior.case_id,'button ref',new URLSearchParams({rev:String(prior.rev),fact:prior.fact}));
  }
  const source = index?.nodes.get(ref);
  if (ref.startsWith('payment/expense/')) {
    const owner=PaymentInspection.expense(state.bundle,ref);
    return owner?PaymentInspection.expenseSource(owner,'ref'):el('span','费用行待核','small');
  }
  if (source?.type==='payment_request' || source?.type==='payment_recipient') {
    const row=source.type==='payment_recipient';
    if (!row && (finding?.rule==='F06' || finding?.rule==='F11')) {
      const planned=finding.rule==='F11';
      return action(planned?'核对申请计划付款日':'核对申请费用期间',()=>PaymentDocuments.openApplicationDate(planned),'ref period-source');
    }
    const amount=PaymentApplication.display(PaymentApplication.cents(row?source.amount:source.total));
    return action((row?'申请第 '+source.line+' 行':'付款申请')+' · '+source.label+' · ¥'+amount,
      ()=>PaymentRows.openSource(row?source.line:null,finding?.rule==='F05'),'ref');
  }
  if (['pdf_signature_purpose','signed_inspection_reference','inspection_report_reading','inspection_report_date','inspection_receipt_line'].includes(source?.type))
    return SignaturePurposes.citation(state.bundle.report,finding,ref,state.bundle.rev) || el('span','签名原因与所属原件待核','small');
  if (['acceptance_signer_date','acceptance_clock_line'].includes(source?.type)) {
    const row=SignerEvidence.citedRow(state.bundle.report,ref,finding);
    return row?action(row.quote,()=>SignerEvidence.openRow(row),'ref'):el('span','签认与付款时序原行待核','small');
  }
  if (source?.type==='payment_execution_line') {
    return PaymentProof.citation(state.bundle.report,ref,finding) || el('span','扣款凭证原行待核','small');
  }
  if (source?.type==='measurement_number_review') {
    const row=measurementNumberSources(state.bundle?.report,finding).find(s=>s.ref===ref);
    return row?workpaperLineButton(row):el('span','验收数值原件待核','small');
  }
  if (source?.type==='contract_signing_requirement') {
    const row=contractSigningSources(state.bundle?.report,finding).find(s=>s.ref===ref);
    return row?workpaperLineButton(row):el('span','合同签署要求原行待核','small');
  }
  if (ref.startsWith('party-line/') && state.bundle) return PartyReadings.citation(state.bundle.report,ref,finding);
  if (ref.startsWith('installment-count/') && state.bundle) return InstallmentCount.citation(state.bundle.report,ref,finding);
  if (ref.startsWith('acceptance-original/') && state.bundle) return PerformanceIndex.nativeReceiptCitation(state.bundle.report,ref,finding);
  if ((ref.startsWith('addendum-pdf/') || ref.startsWith('addendum-original/') || ref.startsWith('addendum-word/')) && state.bundle) return AddendumSigning.citation(ref,finding);
  if (ref.startsWith('advance-guarantee/')) {
    return AdvanceGuarantee.citation(ref,finding,state.bundle?.report) || el('span','保函引文待核','small');
  }
  if (ref.startsWith('inspection-use/') || ref.startsWith('payment-approval/') || ref.startsWith('payment-clock/') || ref.startsWith('contract-approver/') || ref.startsWith('approval-change/')) {
    return InspectionUse.citation(ref,finding,state.bundle?.report) || el('span','付款用途原行待核','small');
  }
  if (ref.startsWith('mandate-pdf/') && state.bundle) return PerformanceIndex.mandateCitation(state.bundle.report,ref);
  if (ref.startsWith('mandate-original/') || ref.startsWith('mandate-word/')) {
    return PerformanceIndex.mandateCitation(state.bundle.report,ref,finding);
  }
  if (source?.type==='acceptance_pdf_inspection') {
    return PerformanceIndex.receiptCitation(state.bundle.report.graph,ref) || el('span','验收 PDF 签署来源待核','small');
  }
  if (['contract_word_review','contract_word_comment'].includes(source?.type)) return AcceptanceComments.citation(ref,'contract');
  if (['acceptance_word_review','acceptance_word_comment'].includes(source?.type)) return AcceptanceComments.citation(ref);
  if (source?.type==='supplier_page_inspection') {
    const page=SupplierPages.current(state.bundle.report)?.pages.find(p=>p.id===ref);
    return page ? evidenceJump(page.filename+' · 第 '+page.page+' 页供货主体','supplier-pages') : el('span','供货主体证据关系待核','small');
  }
  if (source?.type==='pdf_signature_inspection') {
    const original=index.documents.get(source.doc);
    if (original?.ext!=='.pdf' || original.sha256!==source.sha256) return el('span','PDF 签署来源待核','small');
    return evidenceJump(original.name+' · 签署凭证','pdf-signatures');
  }
  if (source?.type==='payment_acceptance_line') {
    const graph=state.bundle.report.graph,row=PaymentAcceptance.sources(graph).find(r=>r.id===ref);
    return row ? action(row.quote,()=>PaymentAcceptance.open(row,graph),'ref') : el('span','回单引用来源待核','small');
  }
  if (source?.type==='contract_date_line') return ContractCalendar.citation(ref);
  if (source?.type==='contract_folio_line') return ContractFolios.citation(ref);
  if (source?.type==='reinspection_time_line') {
    const report=state.bundle.report;
    const row=ReinspectionTiming.sources(report.graph,report.findings.find(f=>f.rule==='H02')).find(r=>r.id===ref);
    return row ? action(row.quote,()=>ReinspectionTiming.open(row),'ref') : el('span','复验间隔原行待核','small');
  }
  if (ref.startsWith('inspection-line/')) {
    const graph=state.bundle.report.graph;
    const original=InspectionCoverage.registerSources(state.bundle.report,finding).find(r=>r.ref===ref);
    if (original) return workpaperLineButton(original);
    const row=InspectionCoverage.sources(graph).find(r=>r.id===ref);
    return row ? action(row.quote,()=>InspectionCoverage.open(row,graph),'ref') : el('span','设备检验原行待核','small');
  }
  if (source?.type==='prior_installment_term') {
    const graph=state.bundle.report.graph;
    const row=PriorInstallment.sources(graph).find(r=>r.id===ref);
    return row ? action(row.quote,()=>PriorInstallment.open(row,graph),'ref') : el('span','前款约定原行待核','small');
  }
  if (source?.type==='contract_signing_line') {
    const graph=state.bundle.report.graph;
    const row=SigningParties.sources(graph).find(r=>r.id===ref);
    return row ? action(row.quote,()=>SigningParties.open(row,graph),'ref') : el('span','签章原行待核','small');
  }
  if (source?.type==='method_reference') {
    const method=state.bundle.report.policy.sources?.[ref.slice('source/'.length)];
    if (!method || method.url!==source.url || !method.url.startsWith('https://')) return el('span','制度来源待核','small');
    const anchor=link(method.edition+' · '+method.title,method.url,'button ref');
    anchor.target='_blank'; anchor.rel='noopener noreferrer';
    return anchor;
  }
  if (source?.type === 'document' || source?.type === 'document_section') {
    const doc = source.source || ref;
    const page = source.page || 1;
    return action(source.label + ' · 查看原件', () => openPage(doc,page), 'ref');
  }
  const [doc, rawPage] = ref.split('/');
  const page = Number((rawPage || '').slice(1));
  const item = index?.documents.get(doc) || state.detail.documents.find(document => document.id === doc);
  const fact = index?.facts.get(ref);
  return action((item?.name || doc) + ' p.' + page + (fact ? ' · ' + fact.label : ''),
    () => openPage(doc, page, ref), 'ref');
}
$('.skip').addEventListener('click', event => {
  event.preventDefault();
  $('#content').focus();
});
function sourceList() {
  const graph = state.bundle?.report.graph;
  const scope=state.tab==='evidence' && PaymentRows.scope();
  const originals = graph?.documents || state.detail.documents;
  const documents = scope ? originals.filter(doc=>scope.pages.has(doc.id)) : originals;
  const heading=box('archive-heading',el('h2',scope?'本行引用的原件':'提交资料'),el('small',documents.length+' 份原件'));
  const panel = box('panel source-library',heading);
  if (scope) {
    heading.append(PaymentRows.wholeButton());
    if (!documents.length) {
      panel.append(el('p','本行尚无可定位的原件依据。','muted'));
      if (graph?.payment_request) return box('',panel,PaymentDocuments.panel(state.bundle,state.detail,scope).root);
      return panel;
    }
  }
  let preview;
  for (const item of documents) {
    const pages = OriginalReader.pageNumbers(item,graph).filter(n=>!scope || scope.pages.get(item.id).has(n));
    const open = AttachmentPreview.fileButton(item,pages,graph,()=>preview?preview.openDocument(item,pages[0]):openPage(item.id,pages[0]));
    open.dataset.attachment=item.id;open.id='attachment-nav-'+item.id;
    const download = link('下载',workpaperSource(item.id,'original'),'archive-download');
    download.setAttribute('aria-label','下载原件 '+item.name);
    const receipt = box('archive-hash',el('small','原件 SHA-256'),el('code',item.sha256));
    receipt.id = 'archive-hash-'+item.id; receipt.hidden = true;
    const info = action('',()=>{
      receipt.hidden = !receipt.hidden;
      info.setAttribute('aria-expanded',String(!receipt.hidden));
    },'archive-info');
    info.setAttribute('aria-label','存证摘要 '+item.name); info.title = '存证摘要';
    info.setAttribute('aria-expanded','false'); info.setAttribute('aria-controls',receipt.id); info.append(glyph('receipt'));
    panel.append(box('source-doc archive-file',open,download,info,receipt));
  }
  if (graph && state.tab==='evidence') {
    preview=AttachmentPreview.create(panel,graph,documents,scope);
    return preview.root;
  }
  return panel;
}
function calculationPanel(calculation) {
  const operands = calculation.operands.map(operand => {
    const refs = fold('币种与计量单位', citation(operand.currency_fact), citation(operand.unit_fact));
    return box('formula-operand', el('span', operand.sign < 0 ? '−' : '+', 'formula-sign'),
      box('', el('strong', operand.label), citation(operand.amount_fact), refs), el('span', operand.decimal, 'amount'));
  });
  return box('formula', el('h4', calculation.label), ...operands,
    box('formula-result', el('strong', '复算结果'), el('strong', calculation.result + ' 元', 'amount')));
}

function ruleReplayPanel(bundle) {
  const panel = box('panel rule-replay',el('h2','规则复算'),
    el('p','使用本版图谱与已保存的专家建议，逐项核对审核发现和整案建议。','muted'));
  const check = ruleChecks.get(bundle);
  const button = action(check?.state==='running'?'正在匹配版本并复算…':'复算本版规则',async()=>{
    ruleChecks.set(bundle,{state:'running'});
    panel.replaceWith(ruleReplayPanel(bundle));
    try {
      const result=await post(Team.cases()+'/'+bundle.report.case_id+'/reports/'+bundle.rev+'/replay',{});
      if (result.report_sha256!==bundle.sha256 || result.case_id!==bundle.report.case_id || result.rev!==bundle.rev)
        throw new Error('返回的复算记录与所选底稿摘要不符。');
      ruleChecks.set(bundle,result);
    } catch (error) {
      ruleChecks.set(bundle,{state:'error',message:error.message});
    }
    if (state.bundle===bundle) $('.rule-replay')?.replaceWith(ruleReplayPanel(bundle));
  });
  button.disabled=check?.state==='running';
  panel.append(button);
  if (!check) return panel;
  const status=el('p','','replay-status'); status.setAttribute('role','status');
  status.textContent=({running:'正在查找摘要匹配的规则源码。',
    verified:'复算一致 · '+check.finding_count+' 项发现 · 底稿建议「'+statusName(check.verdict)+'」',
    unavailable:'无法复算 · '+check.message,mismatch:'复算不一致 · '+check.message,error:check.message})[check.state];
  panel.append(status);
  if (check.checked_at) {
    const fields=[box('line',el('strong','底稿 SHA-256'),el('code',check.report_sha256))];
    if (check.commit) fields.push(box('line',el('strong','匹配规则的 Git 提交'),el('code',check.commit)));
    if (check.findings_sha256) fields.push(box('line',el('strong','审核发现 SHA-256'),el('code',check.findings_sha256)));
    if (check.result_sha256) fields.push(box('line',el('strong','整案建议 SHA-256'),el('code',check.result_sha256)));
    for (const [name,hash] of Object.entries(check.modules || {})) fields.push(box('line',el('strong',name),el('code',hash)));
    panel.append(fold('查看 '+time(check.checked_at)+' 的复算记录',...fields),
      action('下载复算记录',()=>{
        const url=URL.createObjectURL(new Blob([JSON.stringify(check,null,2)+'\n'],{type:'application/json'}));
        const save=link('',url);
        save.download='复算记录-'+check.case_id+'-R'+check.rev+'.json';
        document.body.append(save); save.click(); save.remove(); setTimeout(()=>URL.revokeObjectURL(url),1000);
      },'text-button'));
  }
  return panel;
}

function installmentDetails(history) {
  const calc = history.calculation;
  if (calc.state!=='calculated') return lazyFold('核对累计范围',()=>[
    el('p',calc.reason),...history.matches.flatMap(m=>m.incomplete_references?.length
      ? m.incomplete_references.flatMap(field=>[
          Team.paperLink(m.title+' · R'+m.rev+' · 流水 '+field.value,m.case_id,'source-jump',new URLSearchParams({rev:m.rev,fact:field.fact})),
          ...(field.notes || []).map(note=>Team.paperLink('展示说明 · '+note.quote,m.case_id,'source-jump',
            new URLSearchParams({rev:m.rev,fact:note.fact})))])
      : [Team.paperLink(m.title+' · R'+m.rev,m.case_id,'source-jump',new URLSearchParams({rev:m.rev}))])]);
  return lazyFold('逐笔复算分期付款',()=>{
    const ledger = box('installment-ledger');
    const display = value=>value.replace(/\B(?=(\d{3})+\.)/g,',')+' 元';
    const positive = !calc.difference.startsWith('-') && calc.difference!=='0.00';
    const totals = box('installment-totals',
      box('',el('small','已见回单累计'),el('strong',display(calc.paid_total),'amount')),
      box('',el('small','合同总额'),el('strong',display(calc.contract_total),'amount'),citation(calc.contract_fact)),
      box(positive?'excess':'',el('small','累计减合同'),el('strong',(positive?'+':'')+display(calc.difference),'amount')));
    ledger.append(totals);
    for (const payment of calc.payments) {
      const row = box('installment-row',box('',el('small',payment.paid_on,'small'),el('strong',payment.reference,'mono')),
        el('strong',display(payment.amount),'amount'),citation(payment.amount_fact));
      if (payment.copies.length) row.append(lazyFold('同一流水的其他回单（'+payment.copies.length+'）',
        ()=>payment.copies.map(citation)));
      ledger.append(row);
    }
    return [ledger];
  });
}

function revealPaperTarget(target) {
  if (!target) return;
  target.dispatchEvent(new Event('reveal-evidence',{bubbles:true}));
  if (!target.closest('#payment-chat-content')) PaymentChat.closeInspectionDrawer();
  for (let fold = target.closest('details'); fold; fold = fold.parentElement?.closest('details')) fold.open = true;
  target.focus({preventScroll:true});
  target.scrollIntoView({block:'start'});
}
function evidenceJump(label, targetId) {
  const jump=action(label,()=>{
    if (!document.getElementById(targetId) && state.tab!=='report') {
      state.tab='report';
      renderCase();
    }
    revealPaperTarget(document.getElementById(targetId));
  },'text-button');
  jump.setAttribute('aria-controls',targetId);
  return jump;
}

function showFindingPath(item, compare = false, pair = null) {
  PaymentChat.closeInspectionDrawer();
  state.traceKey=state.detail.id+'@'+state.bundle.rev; state.traceId=item.id;
  state.tab='trace'; renderCase(true);
  if (compare) {
    const button=$('.trace-modes:not([hidden]) [data-mode="compare"]');
    if (button) {
      button.click();
      const shortcut=pair && $('.compare-presets [data-pair="'+CSS.escape(pair)+'"]');
      if (shortcut) { shortcut.click(); shortcut.focus(); } else button.focus();
      return;
    }
  }
  $('#trace-select')?.focus();
}

function findingTitle(item) {
  return item.stage ? item.stage.name + (item.stage.share ? ' · ' + item.stage.share + '%' : '') +
    (item.execution_basis ? ' 扣款凭证' : item.rule === 'H05' ? ' 实付时点' : item.rule==='H06'?' 回单合计':' 付款条件') : item.execution_basis?'扣款凭证':item.title;
}

function findingDetails(item,rowScope,sources) {
  const detail=el('p',item.detail,'finding-detail'), basis=el('p','执行依据 · '+item.basis,'muted');
  const node=box('finding-body');
  const category=sources.find(source=>source.matches('.category-comparison'));
  if (category) {
    node.append(category,...(item.status==='missing'?[detail]:[]),...sources.filter(source=>source!==category),
      fold('核对说明',...(item.status==='missing'?[]:[detail]),basis));
    return finishFinding(item,node);
  }
  if (sources.some(source=>source.matches('.expense-period-comparison,.planned-date-comparison'))) {
    node.append(...sources,fold('核对说明',detail,basis));
    return finishFinding(item,node);
  }
  const receipt=sources.find(source=>source.hasAttribute('data-receipt-finding') && source.querySelector('.receipt-table-values'));
  if (receipt) {
    node.append(receipt,...sources.filter(source=>source!==receipt),fold('核对说明',detail,basis));
  } else {
    node.append(detail,basis,...sources);
  }
  if (item.rule==='F06') node.append(citation('payment/request',item));
  if (item.rule==='F05') {
    const accounts=PaymentRows.accountTable(item,state.bundle.report.graph);
    if (accounts) {node.append(accounts);return finishFinding(item,node);}
  }
  const contractAccount=PaymentRows.contractAccount(item,state.bundle.report.graph);
  if (contractAccount) node.append(contractAccount);
  if (rowScope) {
    const originalRefs=item.evidence.filter(id=>rowScope.refs.has(id));
    if (originalRefs.length) node.append(lazyFold('核对本行引文（'+originalRefs.length+'）',
      ()=>[box('chips',...originalRefs.map(ref=>citation(ref,item)))]));
    return finishFinding(item,node);
  }
  if (item.reading_caveats) {
    const notes=PaymentQuality.panel(item,state.bundle.report,state.bundle.rev);
    if (notes) {
      const docs=state.bundle.report.graph.documents;
      const citations=item.reading_caveats.map(n=>' 《'+docs.find(d=>d.id===n.doc).name+'》第 '+n.page+' 页第 '+n.line+' 行载“'+n.quote+'”。').join('');
      if (item.detail.endsWith(citations)) node.querySelector('.finding-detail').textContent=item.detail.slice(0,-citations.length);
      node.prepend(notes);
    }
  } else if (item.quality_comparison) {
    const limits=PaymentQuality.panel(item,state.bundle.report,state.bundle.rev);
    if (limits) {
      const explanation=[...node.children];
      node.replaceChildren(limits,lazyFold('查看验收核对说明',()=>explanation));
    }
  }
  if (item.stage) {
    const change=item.payment_change;
    const revised=change?.applies==='amended' && PhaseEvidence.amendmentFact(state.bundle.report.graph,item,change.revised_ref);
    const originalNumber=ContractFolios.numeralLink(item,state.bundle.report.graph);
    const clause=box('clause-source',el('q',revised?revised.quote:item.stage.clause),originalNumber || citation(revised?revised.id:item.stage.clause_ref));
    if (change && !revised) clause.prepend(el('small','原合同'));
    node.prepend(clause);
  }
  if (item.rule==='H03' && item.payment_change && !item.payment_change.scope_clear) {
    const graph=state.bundle.report.graph;
    const lines=PhaseEvidence.amendmentLines(graph);
    if (lines.length) node.append(lazyFold('核对付款变更原行',()=>lines.map(l=>reservationSource(l,graph))));
  }
  if (item.date_checks) {
    const dates = dateEvidencePanel(item,state.bundle.report.graph);
    if (dates) node.append(dates);
  }
  if (item.payment_acceptance) node.append(PaymentAcceptance.jump(item));
  if (item.signer_timing) node.append(SignerEvidence.jump(item));
  if (item.execution_basis) node.append(PaymentProof.jump(item));
  if (item.advance_guarantee) node.append(AdvanceGuarantee.jump(item));
  if (item.contract_comments) node.append(AcceptanceComments.current(state.bundle.report,'contract')?
    evidenceJump('按期核对合同付款批注','contract-comments'):el('span','合同批注来源待核','small'));
  if (item.acceptance_comments) node.append(AcceptanceComments.current(state.bundle.report)?
    evidenceJump('对照验收正文与 Word 批注','acceptance-comments'):el('span','验收批注来源待核','small'));
  if (item.inspection_coverage) node.append(evidenceJump(item.delivery_register?'核对合同与终验设备编号':'按设备核对验收范围','inspection-coverage'));
  if (item.reinspection) node.append(evidenceJump('核对整改复验原件','equipment-reinspection-trail'));
  if (item.delegations) node.append(mandatePanel(item.delegations, state.bundle.report.graph));
  if (item.quality_change) node.append(qualityChangePanel(item.quality_change, state.bundle.report.graph));
  if (item.acceptance_authority) node.append(acceptanceAuthorityPanel(item.acceptance_authority, state.bundle.report.graph));
  if (item.effect_review) {
    const clauses=contractEffectPanel(item,state.bundle.report.graph);
    if (clauses) node.append(clauses);
  }
  if (item.warranty_check) {
    node.append(warrantyPanel(item,state.bundle.report.graph));
    if (item.final_signature_condition) {
      const roster=batchSignatureEvidence(state.bundle.report,item);
      if (roster) node.append(roster);
    }
    const final=state.bundle.report.findings.find(f=>f.batch_acceptance?.separate_final)?.batch_acceptance.separate_final;
    if (final) {
      const links=box('flow',evidenceJump('核对质保起算的终验材料','batch-final-acceptance'));
      if (final.signing_requirement) links.append(evidenceJump('核对终验签字人','batch-signing-final'));
      node.append(links);
    }
  }
  if (item.payment_window) node.append(paymentWindowPanel(item,state.bundle.report.graph));
  for (const ref of item.party_readings || []) node.append(PartyReadings.citation(state.bundle.report,ref,item));
  if (item.rule==='H03' && item.installment_count) node.append(InstallmentCount.citation(state.bundle.report,item.installment_count,item));
  if (item.payment_quality) node.append(Team.paperLink('查看验收款质量对照',state.bundle.report.case_id,'source-jump',
    new URLSearchParams({rev:state.bundle.rev,view:'payment-checks',stage:item.id})));
  if (item.approval_change || item.retest_reference || item.inspection_use) node.append(Team.paperLink(item.approval_change?'核对签批人变更':item.inspection_use?'查看验收单付款用途':'核对回单所引的验收单',state.bundle.report.case_id,'source-jump',
    new URLSearchParams({rev:state.bundle.rev,view:'payment-checks',stage:item.id})));
  if (item.payment_opinion) {
    const graph=state.bundle.report.graph, rows=AcceptanceOpinion.rows(graph,item);
    if (rows.length) node.append(lazyFold('核对付款意见原行',()=>rows.map(row=>AcceptanceOpinion.source(row,graph))));
    const release=ReleaseEvidence.sources(graph,item).filter(s=>!['title','identity'].includes(s.role));
    if (release.length) node.append(lazyFold('核对放行约定、签认及所引原单',()=>release.map(row=>AcceptanceOpinion.source(row,graph))));
  }
  if (item.stage && !item.execution_basis && ['H04','H05'].includes(item.rule)) {
    const batch = state.bundle.report.findings.find(f => f.batch_acceptance)?.batch_acceptance;
    const remarks = phaseRemarks(item, batch, state.bundle.report.graph);
    if (remarks) node.append(remarks);
    const approvals=state.bundle.report.findings.find(f=>f.rule==='H01')?.effect_review?.approval_pages;
    if (approvals?.some(p=>item.evidence.includes(p.doc+'/p'+p.page)))
      node.append(evidenceJump('核对本期所据董事会决议','board-approval-evidence'));
  }
  if (item.acceptance_reservations?.lines.length || item.acceptance_reservations?.mixed_pages.length)
    node.append(reservationPanel(item,state.bundle.report.graph));
  const supplier=item.acceptance_reservations?.supplier;
  if (supplier) {
    const report=state.bundle.report;
    if (supplier.page_inspections?.length && report.findings.find(f=>f.rule==='H02')?.id===item.id) {
      node.append(SupplierPages.current(report) ? evidenceJump('对照供货主体与原页记录','supplier-pages') :
        el('span','供货主体证据关系待核','small'));
    } else node.append(supplierPanel(supplier,report.graph));
  }
  if (item.equipment_models) node.append(equipmentModelsPanel(item.equipment_models,state.bundle.report.graph));
  const exchangeEvidence=paymentExchangeEvidence(item,state.bundle.report);
  if (exchangeEvidence) node.append(exchangeEvidence);
  if (item.stage && /验收|质保|保修/.test(item.stage.clause)) {
    const models=state.bundle.report.findings.find(f=>f.equipment_models)?.equipment_models;
    if (models) {
      const records=models.records.filter(r=>item.scope.includes(r.unit) && r.identity.receipt.some(ref=>item.evidence.includes(ref)));
      if (records.length || !models.records.length) node.append(evidenceJump('核对本期所据的实收型号',
        records.length===1?'equipment-model-'+records[0].unit:'equipment-models'));
    }
  }
  const packets=state.bundle.report.graph.receipt_packet_sources?.packets;
  if (item.rule==='H02' && packets?.length) node.append(receiptPacketPanel(packets,state.bundle.report.graph));
  if (item.batch_acceptance) {
    const {graph,findings,calls}=state.bundle.report;
    node.append(deliveryBatchPanel(item,graph,findings.filter(f=>f.rule==='H04'),calls?.pages));
  }
  if (item.stage_payments) node.append(stagePaymentsPanel(item,state.bundle.report.graph,state.bundle.report.findings));
  if (item.stage?.batch_index && !item.stage_payments) {
    const {findings,graph,calls}=state.bundle.report;
    const acceptance=findings.find(f=>f.rule==='H02' && f.batch_acceptance), batch=acceptance?.batch_acceptance;
    const record=batch?.batches.find(b=>b.index===item.stage.batch_index);
    const versioned=item.rule==='H04' && (acceptance?.quality_change && !acceptance.quality_change.quantity || batch?.records.some(r=>r.standard));
    const proof=versioned && BatchPhase.resolve(item,acceptance,graph,calls?.pages);
    const sources=versioned?(proof?.records || []).map(r=>r.scope.id):
      (record?.records || []).map(unit=>batch.records.find(r=>r.unit===unit)?.scope_ref).filter(Boolean);
    const allocation=versioned?proof?.allocation?.id:record?.clause_ref;
    const qualified=(!versioned || proof?.status==='ok') && item.stage.batch_date;
    const evidence=box('flow',el('strong','第'+item.stage.batch_index+'批验收'),el('span',qualified || '合格日期待核','small'));
    if (allocation) evidence.append(citation(allocation));
    for (const ref of sources) evidence.append(citation(ref));
    if (record?.signing_requirement && allocation) evidence.append(evidenceJump('核对'+record.label+'签认','batch-signing-'+record.index));
    node.append(evidence);
  }
  if (item.rule.startsWith('H')) {
    const comparison = performanceComparison(item,state.bundle.report.graph);
    if (comparison) node.append(comparison);
  }
  if (item.scope.length) node.append(el('small', '检查范围 · ' + item.scope.map(id =>
    state.bundle.report.graph.audit_documents?.find(doc => doc.id === id)?.name ||
    state.detail.documents.find(doc => doc.id === id)?.name || id).join('、'), 'small'));
  if (item.calculations?.length) node.append(fold('查看金额算式与取数依据',
    ...item.calculations.map(calculationPanel)));
  if (item.rule==='B03') {
    const comparison=accountComparison(item,state.bundle.report.graph);
    if (comparison) node.append(comparison);
  }
  if (item.rule==='B08' && state.bundle.report.graph.payment_history?.installments)
    node.append(installmentDetails(state.bundle.report.graph.payment_history.installments));
  if (item.rule==='I02') {
    const index=graphIndex(state.bundle.report.graph);
    const sources=item.evidence.map(id=>index.prior.get(id)).filter(row=>row?.source?.format==='signed-invoice-v1');
    if (sources.length) node.append(lazyFold('核对前案签收依据（'+sources.length+'）',()=>sources.map(row=>
      signedInvoiceSource(row,item.invoice_lookup?.candidates.find(c=>c.id===row.id)?.comparison))));
  }
  if (item.evidence.length) node.append(lazyFold('查看本项全部引文（'+item.evidence.length+'）',()=>[box('chips',...item.evidence.map(ref=>citation(ref,item)))]));
  return finishFinding(item,node);
}
function finishFinding(item,node) {
  if (graphIndex(state.bundle.report.graph).nodes.has('finding/'+item.id))
    node.append(action('查看证据路径',()=>showFindingPath(item),'text-button'));
  const {report}=state.bundle, refs=RuleCatalog.findingSourceIds(report,item);
  if (refs.length) node.append(lazyFold('核对制度出处与适用范围',
    ()=>RuleCatalog.archivedSources(report.policy,refs,report.policy.version)));
  const log=state.bundle.review_log;
  if (log) node.append(PaymentReviewLog.findingControls(item,state.bundle));
  return node;
}
function reportPanel() {
  const report = state.bundle.report;
  const scope=PaymentRows.scope();
  const applicable=scope ? report.findings.filter(item=>scope.checks.has(item.id)) : report.findings;
  const performance = scope ? [] : report.findings.filter(PerformanceIndex.includes);
  const decision=state.detail.decisions.find(item=>item.rev===state.bundle.rev);
  const conclusion=box('panel conclusion-panel');
  conclusion.dataset.verdict=report.result.verdict;
  if (!report.graph.payment_request) {
    const header=box('paper-outcome-head');
    if (state.bundle.payment_rows?.length) header.append(el('h2','人工签收'));
    else {
      const verdict=report.result.verdict;
      const mark=box('verdict-symbol',glyph(({pass:'shield-check',reject:'exclamation-diamond',review:'clipboard-check'})[verdict] || 'question-circle'));
      const verdictLine=box('verdict-line',mark,box('verdict-name',el('span',scope?'本版审核建议':'审核建议','verdict-label'),el('h2',statusName(verdict))));
      appendHumanReview(verdictLine,report.result,'human-required');header.append(verdictLine);
    }
    conclusion.append(header);
    if (decision) {
      const human=fold((report.peer_review?'复核签收':'人工验收')+' · '+statusName(decision.decision),el('p',decision.note),
        el('small',decision.reviewer+' · '+time(decision.time),'small'));
      human.className='paper-decision';human.open=true;conclusion.append(human);
    } else if (canReviewCurrentPaper()) {
      header.append(action('填写验收意见',()=>openReview(null),'primary'));
    } else header.append(el('span',state.detail.rev===state.bundle.rev?'当前状态暂不能验收':'历史底稿','paper-readonly'));
  }
  if (state.bundle.invoice_approval && decision?.invoice_check_hash)
    (conclusion.querySelector('.paper-decision') || conclusion).append(invoiceApproval(state.bundle.invoice_approval,decision.invoice_check_hash));
  const priorities=scope || report.graph.payment_request?[]:priorityFindings(applicable);
  if (priorities.length) conclusion.append(priorityQueue(priorities,report,state.bundle.rev));
  const review=box('workpaper-grid');
  if (conclusion.childElementCount) review.append(conclusion);
  const peer = PeerReview.panel(state.detail,state.bundle);
  if (peer) review.append(peer);
  if (report.supplement) review.append(returnComparison(report,state.bundle.rev));
  const audit=report.graph.payment_request?el('details','','payment-paper-details'):review;
  if (audit!==review) {
    const summary=el('summary');summary.append(glyph('journal-text'),el('strong','查看审核底稿'),el('small','R'+state.bundle.rev+' · '+applicable.length+' 项检查'));
    audit.append(summary);review.append(audit);
  }
  if (performance.length) {
    const heading=box('performance-heading',el('h2',report.graph.payment_request?'本次付款的合同与验收依据':'合同履约审查'));
    const acceptance=performance.find(f=>f.rule==='H02');
    const index=graphIndex(report.graph);
    if (acceptance && index.nodes.has('finding/'+acceptance.id) &&
        traceReferences(report.graph,acceptance).filter(ref=>index.facts.has(ref)).length>=2) {
      const compare=action('对照验收原件',()=>showFindingPath(acceptance,true),'compare-jump');
      compare.prepend(glyph('layout-sidebar-inset-reverse')); heading.append(compare);
    }
    const conditions = box('panel performance-panel',heading);
    if (report.graph.payment_contract_scope) {
      const links=report.graph.edges.filter(e=>e.type==='payment_contract_basis');
      const names=links.map(link=>index.nodes.get(link.from)).filter(Boolean).map(node=>'第 '+node.line+' 行 · '+node.label);
      if (names.length) conditions.append(el('p','合同对应收款人：'+names.join('、'),'small'));
    }
    conditions.append(performanceOverview(performance,report.graph,Boolean(conclusion.querySelector('.queue-sources'))));
    audit.append(conditions);
  }
  const archive=fold('底稿文件 · R'+state.bundle.rev,
    link('下载底稿及证据包', base() + '/reports/' + state.bundle.rev + '/bundle', 'button'),
    el('p','出具时间 '+time(state.bundle.created),'small'),fold('底稿 SHA-256',el('code',state.bundle.sha256)));
  archive.className='panel paper-archive';
  audit.append(archive);
  return review;
}
// Internal graph inspector. Auditor navigation opens original documents or an individual finding's evidence.
function graphPanel() {
  return EntityBrowser.views(state.bundle.report, graphRelations);
}
function graphRelations(report) {
  const graph = report.graph;
  const {nodes,facts} = graphIndex(graph);
  const docIds = new Set((graph.audit_documents || graph.documents).map(doc => doc.id));
  const relations = graph.edges.filter(edge => docIds.has(edge.from) && !['contains','section_page','acceptance_reservation','acceptance_payment_opinion','payment_release_basis','supplier_identity_basis','delivery_quantity_basis','stage_invoice_clause','payment_amendment_basis'].includes(edge.type));
  const panel = box('panel', el('h2', '本案证据关系'), el('p', graph.nodes.length + ' 个节点 · ' +
    graph.edges.length + ' 条关系 · ' + graph.facts.length + ' 条提取记录', 'muted'));
  const grouped = new Map();
  const signing=SigningParties.relations(report.findings.find(f=>f.rule==='H01'),graph);
  if (signing) panel.append(signing);
  const opinions=AcceptanceOpinion.rows(graph);
  const released=ReleaseEvidence.sources(graph).filter(s=>!['title','identity'].includes(s.role));
  if (released.length) {
    const list=lazyFold('验收款暂缓与放行依据（'+released.length+'）',()=>released.map(s=>AcceptanceOpinion.source(s,graph)));
    list.classList.add('release-relations'); panel.append(list);
  }
  if (opinions.length) {
    const list=lazyFold('验收原件上的付款意见（'+opinions.length+'）',()=>opinions.map(row=>AcceptanceOpinion.source(row,graph)));
    list.classList.add('opinion-relations'); panel.append(list);
  }
  const changeTerms=PhaseEvidence.amendmentLines(graph);
  if (changeTerms.length) {
    const list=lazyFold('付款条款变更所据原行（'+changeTerms.length+'）',()=>changeTerms.map(row=>reservationSource(row,graph)));
    list.classList.add('payment-amendment-relations'); panel.append(list);
  }
  const receiptTerms=graph.invoice_receipt_sources?.lines.filter(row=>row.role==='clause');
  if (receiptTerms?.length) {
    const list=lazyFold('合同收票条款（'+receiptTerms.length+'）',()=>receiptTerms.map(row=>reservationSource(row,graph)));
    list.classList.add('invoice-clause-relations'); panel.append(list);
  }
  const reservations=graph.acceptance_reservation_sources?.lines;
  if (reservations?.length) {
    const list=lazyFold('验收保留意见与签收原页（'+reservations.length+'）',()=>reservations.map(line=>reservationSource(line,graph)));
    list.classList.add('reservation-relations');
    panel.append(list);
  }
  const supplierRows=graph.acceptance_reservation_sources?.supplier_rows;
  const modelLines=graph.equipment_model_sources?.lines;
  if (modelLines?.length) {
    const relations=graph.edges.filter(e=>e.type==='equipment_model_comparison');
    const list=lazyFold('设备型号与验收原行（'+modelLines.length+'）',()=>{
      const paired=new Set();
      const rows=relations.map(e=>{
        const row=box('line',box('flow',el('strong','约定与实收型号'),tag(e.status)));
        row.dataset.modelRelation=e.to;
        for (const [page,line] of [[e.from,e.ordered_line],[e.to,e.received_line]]) {
          const source=modelLines.find(s=>s.doc+'/p'+s.page===page && s.line===line);
          if (source) {
            paired.add(source);
            row.append(reservationSource(source,graph));
          }
        }
        return row;
      });
      return [...rows,...modelLines.filter(line=>!paired.has(line)).map(line=>reservationSource(line,graph))];
    });
    list.classList.add('equipment-model-relations');
    panel.append(list);
  }
  const exchangeCheck=report.findings.find(f=>f.equipment_models?.exchange)?.equipment_models;
  if (exchangeCheck) {
    const list=lazyFold('设备退回与换入的证据路径',()=>{
      const links=graph.edges.filter(e=>['equipment_exchange_returned','equipment_exchange_received'].includes(e.type));
      const rows=links.map(edge=>{
        const label=edge.type==='equipment_exchange_returned'?'初验清单与交接退回清单':'交接换入清单与复验清单';
        const row=box('line',box('flow',el('strong',label),tag(edge.status)),box('chips',citation(edge.from),citation(edge.to)));
        row.dataset.exchangeRelation=edge.type;
        return row;
      });
      if (!rows.length) rows.push(el('p','交接单的归属或所据单号待核。','muted'));
      return [...rows,exchangeSerialLists(exchangeCheck,graph)];
    });
    list.classList.add('equipment-exchange-relations');
    panel.append(list);
  }
  if (supplierRows?.length) {
    const list=lazyFold('供应方与交付原件（'+supplierRows.length+'）',()=>supplierRows.map(s=>reservationSource(s,graph)));
    list.classList.add('supplier-relations');
    panel.append(list);
  }
  const comparisons=graph.edges.filter(e=>e.type==='payment_window_comparison');
  const operands=graph.edges.filter(e=>e.type==='stage_transfer_operand');
  if (operands.length) {
    const list=lazyFold('本期约定与计入的流水（'+operands.length+'）',()=>operands.map(edge=>{
      const row=box('line');
      row.dataset.stageTransfer=edge.to;
      for (const ref of edge.evidence) row.append(box('batch-source',el('q',facts.get(ref).quote),citation(ref)));
      return row;
    }));
    list.classList.add('stage-transfer-relations');
    panel.append(list);
  }
  const countLines=graph.quality_addenda?.quantities?.lines;
  if (countLines?.length) {
    const list=lazyFold('交付数量变更与验收原行（'+countLines.length+'）',()=>countLines.map(line=>reservationSource(line,graph)));
    list.classList.add('quantity-relations');
    panel.append(list);
  }
  if (comparisons.length) {
    const list=lazyFold('付款期限与实付凭据（'+comparisons.length+'）',()=>comparisons.map(edge=>{
      const row=box('line',el('strong',({within:'期内付款',early:'早于起算日',late:'晚于付款末日',same_day:'同日待核时分',extension_unknown:'顺延口径待核'})[edge.outcome]));
      for (const id of [edge.from,edge.to]) row.append(box('batch-source',el('q',facts.get(id).quote),citation(id)));
      row.dataset.windowWitness=edge.from+'>'+edge.to;
      return row;
    }));
    list.classList.add('payment-window-relations');
    panel.append(list);
  }
  const warranties=graph.edges.filter(e=>e.type==='warranty_release_basis');
  if (warranties.length) {
    const links=lazyFold('质保金期次与期满确认（'+warranties.length+'）',()=>warranties.map(edge=>{
      const row=box('line');
      for (const id of [edge.from,edge.to]) row.append(box('batch-source',el('q',facts.get(id).quote),citation(id)));
      row.dataset.warrantyWitness=edge.from+'>'+edge.to;
      return row;
    }));
    links.classList.add('warranty-relations');
    panel.append(links);
  }
  const workOrders=report.findings.filter(f=>f.rule==='H07').map(finding=>({
    finding,pair:WarrantyRegisterEvidence.pair(finding,report),
  })).filter(record=>record.pair);
  if (workOrders.length) {
    const links=lazyFold('期满确认与工单状态（'+workOrders.length+'）',()=>workOrders.map(({finding,pair})=>{
      const compare=action('双页对照',()=>showFindingPath(finding,true,pair.key),'text-button');
      const row=box('line',box('flow',el('strong',finding.warranty_difference.number),compare));
      for (const fact of [pair.left,pair.right]) row.append(box('batch-source',el('q',fact.source_line.text),citation(fact.id)));
      row.dataset.warrantyDifference=finding.id;
      return row;
    }));
    links.classList.add('warranty-difference-relations'); panel.append(links);
  }
  const receiptEdges=graph.edges.filter(e=>e.type==='acceptance_page_identity');
  if (receiptEdges.length) {
    const nodes=graphIndex(graph).nodes;
    const list=lazyFold('验收单与原件页码（'+receiptEdges.length+'）',()=>receiptEdges.map(edge=>{
      const row=box('line',el('strong',nodes.get(edge.from).label),reservationSource({
        ...facts.get(edge.to),line:facts.get(edge.to).source_line.number,facts:[edge.to]},graph));
      row.dataset.packetWitness=edge.to;
      return row;
    }));
    list.classList.add('packet-relations');
    panel.append(list);
  }
  const batchLabels={delivery_batch_acceptance:'约定交付范围',batch_payment_basis:'本期付款条件',
    batch_named_signature:'本批指定人员与实际签认',batch_final_basis:'终验单引用的批次验收原件',
    final_named_signature:'合同指定的终验人与总单签字'};
  const batchEdges=graph.edges.filter(e=>Object.hasOwn(batchLabels,e.type));
  if (batchEdges.length) {
    const title=batchEdges.some(e=>e.type==='batch_final_basis')?'分批验收、终验与付款依据':'分批验收与付款依据';
    const list=lazyFold(title+'（'+batchEdges.length+'）',()=>batchEdges.map(edge=>{
      const row=box('line',el('strong',batchLabels[edge.type]),
        box('batch-source',el('q',facts.get(edge.from).quote),citation(edge.from)),
        box('batch-source',el('q',facts.get(edge.to).quote),citation(edge.to)));
      row.dataset.batchWitness=edge.from+'>'+edge.to;
      return row;
    }));
    list.classList.add('batch-relations');
    panel.append(list);
  }
  const remarkEdges=graph.edges.filter(e => ['batch_payment_hold','batch_inspection_note'].includes(e.type));
  if (remarkEdges.length) {
    const list=lazyFold('期款与验收备注（'+remarkEdges.length+'）',()=>remarkEdges.map(edge=>{
      const source=graph.delivery_batch_sources.remarks.find(r=>r.doc+'/p'+r.page===edge.to && r.line===edge.line && r.facts.every(ref=>edge.evidence.includes(ref)));
      const row=box('line',el('strong',edge.type==='batch_payment_hold'?'期款所据付款意见':'本批验收范围'),
        box('batch-source',el('q',facts.get(edge.from).quote),citation(edge.from)),reservationSource(source,graph));
      row.dataset.batchRemark=edge.from;
      return row;
    }));
    list.classList.add('batch-remark-relations');
    panel.append(list);
  }
  const signers = graph.edges.filter(edge=>edge.type==='named_acceptance_signature');
  if (signers.length) {
    const list=lazyFold('合同约定与签认关系（'+signers.length+'）',()=>signers.map(edge=>{
      const row=box('line',box('change-source',el('q',facts.get(edge.from).quote),citation(edge.from)),
        box('change-source',el('q',facts.get(edge.to).quote),citation(edge.to)));
      row.dataset.signerWitness=edge.to;
      return row;
    }));
    list.classList.add('signature-relations');
    panel.append(list);
  }
  if (graph.audit_documents) panel.append(fold('合订资料的原页归属', ...graph.audit_documents.filter(doc => doc.source)
    .map(doc => box('line', el('strong', doc.name), citation(doc.source + '/p' + doc.page)))));
  for (const edge of relations) {
    if (!grouped.has(edge.to)) grouped.set(edge.to, []);
    grouped.get(edge.to).push(edge);
  }
  const groups = [...grouped].sort((left, right) => right[1].length - left[1].length);
  if (groups.length) panel.append(lazyFold('查看实体与单据关联（'+groups.length+'）',()=>groups.map(([target, edges])=>
    lazyFold((edges[0].type.startsWith('incomplete_') ? facts.get(target).value+' · 号码待补全' : nodes.get(target).label)+' · '+edges.length+' 条关联',()=>edges.map(edge=>box('line',
      el('strong',nodes.get(edge.from).label),el('span','记载'+(facts.get(edge.evidence[0])?.label || edge.type)),
      box('chips',...edge.evidence.map(citation))))))));
  if (!groups.length) panel.append(el('p', '请在原件与引文中核对待确认记录，核图后系统会重建关系。'));
  if (graph.prior_invoices?.length) panel.append(lazyFold('跨案同号记录', ()=>graph.prior_invoices.map(row =>
    row.source?.format==='signed-invoice-v1' ? signedInvoiceSource(row) : box('line', Team.paperLink(row.title+' · R'+row.rev,row.case_id,'case-link',new URLSearchParams({rev:row.rev,fact:row.fact})), el('p', '历史人工决定 · ' + statusName(row.decision) + ' · ' +
      (row.document_kind === 'unclassified' ? '原资料类型待核' : '发票')),
      el('blockquote', row.quote), citation(row.id), el('small', '历史底稿 SHA-256 · ' + row.report_hash, 'small'),
      ...(row.signoff_hash ? [el('small','人工签收 SHA-256 · '+row.signoff_hash,'small')] : [])))));
  if (graph.payment_history) {
    const history = graph.payment_history;
    const comparison = (rule,kind,label) => report.findings.find(f=>f.rule===rule)?.status==='missing'
      ? label+'待补证' : label+'命中 '+history.counts[kind]+' 份';
    const matches = history.matches.map(match=>lazyFold(match.title+' · R'+match.rev,()=>[
      el('p',(match.kind==='same'?'相同付款户名与流水':'同合同的另一笔全额流水')+' · '+statusName(match.decision)+' · '+time(match.signed_at)+' 签收'),
      ...match.evidence.map(f=>box('trace-quote',citation(f.id),el('blockquote',f.quote))),
      el('small','历史底稿 SHA-256 · '+match.report_hash,'small')]));
    panel.append(fold('已签收付款底稿核查', el('p','截至 '+time(history.as_of)+'，'+comparison('B06','same','相同流水')+
      '，'+comparison('B07','full','同合同其他全额流水')+'。'),...matches));
  }
  if (graph.cautions?.length) panel.append(fold('原文中的结算及变更线索', ...graph.cautions.map(item =>
    box('line', el('blockquote', item.quote), el('span', '文字层第 ' + item.line + ' 行'), citation(item.page_id)))));
  if (graph.gaps.length) panel.append(fold('辨读与覆盖缺口', ...graph.gaps.map(item =>
    box('line', el('span', item.quality==='receipt_packet'?'验收单归属待核':item.quality === 'uncovered_title' ? '页首标题尚待核图补录' : item.quote ? '文字层第 ' + item.line + ' 行尚缺完整取值' :
      (item.quality === 'section_unresolved' ? '本页的单据归属待核对' : '页图存在辨读或提取缺口')),
      el('blockquote', item.quote || item.detail || '请查看原件或补传清晰资料。'), citation(item.id)))));
  panel.append(lazyFold('资料、页与观察记录的溯源关系', ()=>graph.edges.filter(edge => ['contains','records'].includes(edge.type))
    .map(edge => box('line', el('code', edge.from + ' → ' + edge.to), box('chips', ...edge.evidence.map(citation))))));
  return panel;
}
function activityPanel(log = ExecutionTrace.log(state.detail)) {
  const bundle = state.bundle;
  if (!bundle) return log;
  const panel = box('panel', el('h2', '执行程序'));
  const policy = bundle.report.policy;
  const methods = Object.entries(policy.code_sha256 || {});
  if (methods.length) panel.append(fold('执行程序与版本摘要', ...methods.map(([name, hash]) => {
    let file = el('strong', name);
    if (policy.archived_methods) {
      file = link(name, base() + '/reports/' + bundle.rev + '/methods/' + encodeURIComponent(name));
      file.target = '_blank'; file.rel = 'noopener';
    }
    return box('line', file, el('code', hash, 'small'));
  })));
  panel.append(el('p', '规则集版本 ' + bundle.report.policy.version, 'small'));
  const rerun = action('保留此版并重新审核', async event => {
    if (!rerun.isConnected || rerun.hidden || state.bundle !== bundle || state.detail?.id !== bundle.report.case_id ||
        state.detail.status !== 'ready' || state.detail.rev !== bundle.rev) return;
    event.currentTarget.disabled = true;
    try { await post(base() + '/rerun', {rev: bundle.rev}); chooseRevision(); await refresh(); }
    catch (error) { alertText(error); await refresh(); }
    finally { rerun.disabled = false; }
  });
  rerun.dataset.traceRerun = '';
  rerun.hidden = state.detail.status !== 'ready' || state.detail.rev !== bundle.rev;
  panel.append(rerun);
  return box('', box('execution-overview',ExecutionTrace.inspector(bundle),log), ruleReplayPanel(bundle), panel);
}
function paperViewContext(data, rev) {
  const canReview = data.status === 'ready' && data.rev === rev;
  switch (state.tab) {
    case 'report':
      return JSON.stringify([PaymentRows.scope()?.key, canReview, data.decisions.find(row => row.rev === rev),
        data.referrals?.find(row => row.rev === rev), Team.current?.role, Team.session.user?.id]);
    case 'evidence':
      return JSON.stringify([PaymentRows.scope()?.key,data.documents]);
    case 'reviewlog':
      return JSON.stringify([data.rev,data.status,data.decisions]);
    default:
      return '';
  }
}
function selectPaperView(id) {
  if (!state.bundle || !Object.hasOwn(tabs,id) || id==='reviewlog' && !state.bundle.review_log) return;
  state.tab=id;
  PaymentRows.pinTab(id);
  renderCase();
  if (id==='activity') revealPaperTarget($('#process-record'));
}
function renderPaperNavigation(bundle) {
  const nav=$('#tabs'), picker=$('#paper-view'), tools=$('#report-tools');
  tools.hidden=!bundle || !!bundle.report.graph.payment_request;
  if (tools.hidden) {
    if (nav.childElementCount) {nav.replaceChildren();picker.replaceChildren();picker.onchange=null;}
    return;
  }
  if (!nav.childElementCount) {
    const icons = {report:'card-checklist', evidence:'file-earmark-text', reviewlog:'journal-text', activity:'clock-history'};
    for (const [id, label] of Object.entries(tabs)) {
      const button = action('', () => selectPaperView(id));
      button.append(glyph(icons[id]),el('span',label));
      button.dataset.tab = id; nav.append(button);
      picker.add(new Option(label,id));
    }
    picker.onchange=()=>selectPaperView(picker.value);
  }
  const selectedTab=state.tab==='trace'?'report':state.tab;
  const scopedTabs=PaymentRows.scope() && {evidence:'本行原件'};
  for (const button of nav.children) {
    const id=button.dataset.tab, label=scopedTabs?.[id] || tabs[id];
    if (button.lastElementChild.textContent!==label) button.lastElementChild.textContent=label;
    const option=picker.querySelector('option[value="'+id+'"]');
    button.hidden=option.hidden=option.disabled=id==='reviewlog' && !bundle.review_log;
    if (option.textContent!==label) option.textContent=label;
    button.setAttribute('aria-pressed',String(selectedTab===id));
  }
  picker.value=selectedTab;
}
function renderCase(forcePanel = false) {
  const data = state.detail;
  OriginalReader.sync();
  const titleEl = $('#case-title');
  titleEl.textContent = data.title;
  titleEl.title = data.title;
  $('#case-submitter').textContent=data.submitter_name || '原提单未记录';
  $('#case-department').textContent=data.submitter_department || '原提单未记录';
  const arrival=$('#case-arrival');arrival.dateTime=data.created;
  arrival.textContent=new Date(data.created).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'});
  PaymentRows.render(data,state.bundle);
  PaymentReviewDesk.render(data,state.bundle);
  PaymentChat.render(data,state.bundle);
  PaymentFieldHistory.resume(data,state.bundle);
  const employeeStatus=data.payment_request && data.can_review===false && employeePaymentStatus(data),badge=caseStatus(data);
  if(employeeStatus) badge.textContent=employeeStatus;
  $('#case-status').replaceChildren(badge);
  const progress = $('#progress-panel');
  progress.hidden = Boolean(employeeStatus || state.bundle) && ['ready','closed','in_review'].includes(data.status) && !data.error && !data.waiting_for_database;
  progress.replaceChildren(box('panel-head', el('strong', statusName(data.stage)), el('span', data.progress + '%', 'mono')));
  const meter = el('progress'); meter.max = 100; meter.value = data.progress; meter.setAttribute('aria-label','审核任务进度');
  progress.append(meter, el('p', data.message, 'muted'));
  if (data.waiting_for_database) progress.append(el('p','后台任务正在等待数据库写入，解除占用后会继续。','note'));
  if (data.status === 'queued' || data.status === 'running') {
    const steps = ['prepare','extract','graph','controls','expert'];
    const position = steps.indexOf(data.stage);
    const timeline = el('ol','','stage-track');
    timeline.setAttribute('aria-label','审核执行阶段');
    for (const [index,key] of steps.entries()) {
      const step = el('li', statusName(key), index < position ? 'done' : '');
      if (index === position) step.setAttribute('aria-current','step');
      timeline.append(step);
    }
    progress.append(timeline);
  }
  if (data.error) {
    progress.append(el('p', data.error));
    if (data.can_review !== false) {
      const retry=action('从检查点重试',()=>PaymentRun.retry(data,retry));
      progress.append(retry);
    }
  }
  const bundle = state.bundle;
  $('#process-record').hidden=true;
  PageProgress.render(data,bundle?.rev);
  renderSupplementFamily(data,bundle?.rev);
  if (!bundle) renderPaperNavigation(null);
  RevisionComparison.sync(data,bundle);
  const previousLog = $('#case-panel .execution-events');
  const log = previousLog?.dataset.case === data.id ? previousLog : undefined;
  const logFocus = log?.contains(document.activeElement) ? document.activeElement : null;
  if (log) ExecutionTrace.updateLog(log,data);
  if (!bundle) {
    const source = JSON.stringify([data.id,data.documents,data.decisions]);
    if (displayedPaper?.bundle===null && displayedPaper.source===source) return;
    const content = [sourceList(), activityPanel(log)];
    const decision = data.decisions?.at(-1);
    if (decision && (data.can_review !== false || ['approve','return'].includes(decision.decision))) {
      const result=box('panel',el('h2',data.payment_request?'财务审核结果':'验收决定'),tag(decision.decision),el('p',decision.note));
      if(data.payment_request && data.can_review===false)
        result.append(el('small','R'+decision.rev+' · '+decision.reviewer+' · '+time(decision.time),'small'));
      content.unshift(result);
    }
    $('#case-panel').replaceChildren(...content);
    logFocus?.focus({preventScroll:true});
    displayedPaper = {bundle:null,source}; return;
  }
  if (!forcePanel && displayedPaper?.bundle === null && (logFocus || log?.querySelector('details[open]'))) state.tab = 'activity';
  if (state.tab==='reviewlog' && !bundle.review_log) state.tab='report';
  renderPaperNavigation(bundle);
  $('#process-record').hidden=state.tab!=='activity';
  $('#process-rules').href=Team.hash('rules');
  const versions = $('#version');
  if (versions.length !== data.revisions.length || data.revisions.some((row, i) => versions.options[i].value !== String(row.rev))) {
    versions.replaceChildren(...data.revisions.map(row => new Option('R'+row.rev+' · '+time(row.created),row.rev)));
  }
  if (versions.value !== String(bundle.rev)) versions.value = String(bundle.rev);
  const context = paperViewContext(data, bundle.rev);
  if (!forcePanel && displayedPaper?.bundle === bundle && displayedPaper.tab === state.tab && displayedPaper.context === context) {
    if (state.tab === 'activity') {
      $('#case-panel [data-trace-rerun]').hidden = data.status !== 'ready' || data.rev !== bundle.rev;
    }
    return;
  }
  const panel = state.tab==='activity' ? activityPanel(log) : state.tab==='reviewlog' ? PaymentReviewLog.historyPanel(bundle,data) :
    state.tab==='trace' ? provenancePanel(bundle.report) : state.tab==='evidence' ? sourceList() : reportPanel();
  if (bundle.report.graph.payment_request && state.tab!=='report') {
    const back=action('回到付款单',()=>{selectPaperView('report');revealPaperTarget($('#case-title'));},'text-button');
    back.dataset.returnToPayment='';
    panel.prepend(back);
  }
  $('#case-panel').replaceChildren(panel);
  if (state.tab === 'activity') logFocus?.focus({preventScroll:true});
  displayedPaper = {bundle, tab: state.tab, context};
}
function clearCaseView(keepChat=false) {
  RevisionComparison.clear();
  state.detail = null; state.bundle = null;
  OriginalReader.sync();
  displayedPaper = null;
  PageProgress.reset();
  PaymentReviewDesk.clear();
  if (!keepChat) PaymentChat.clear();
  PaymentRows.clear();
  for (const id of ['case-submitter','case-department','case-arrival']) $('#'+id).textContent='';
  $('#supplement-family').hidden = true; $('#supplement-family').replaceChildren();
  for (const id of ['case-panel','case-title','case-status','progress-panel','page-content'])
    $('#'+id).replaceChildren();
  $('#report-tools').hidden = true;
  $('#process-record').hidden=true;
}
async function refresh() {
  const epoch = ++state.epoch;
  clearTimeout(state.timer);
  const route = Team.route();
  let interval = 0;
  try {
    if (!Team.session) await Team.load();
    if (epoch !== state.epoch) return;
    const session = Team.session;
    Team.current = session.workspaces.find(w => w.id === route.id) || null;
    const match = /^case\/([a-f0-9]{32})$/.exec(route.page);
    const contract = /^contract\/([a-f0-9]{32})$/.exec(route.page);
    const claimRoute=Reimbursements.route(route.page);
    const invite = /^invite\/([A-Za-z0-9_-]{20,128})$/.exec(route.page)?.[1];
    let view = match ? 'case' : contract ? 'contract' : claimRoute?'reimbursements':(['apply','rules','account','team','library','contracts'].includes(route.page) ? route.page : 'desk');
    if (invite) view = 'account';
    if (route.id && !Team.current) {
      if (!session.user) Team.returnTo = location.hash;
      view = 'account';
    } else if (!route.id && session.mode === 'saas' && view !== 'account' && (view !== 'rules' || session.user)) {
      const chooseCompany=(view==='apply' || Team.workspaceEntry() || view==='desk' && requestedIntakeProfile()) && session.workspaces.length>1;
      if (session.workspaces.length && !chooseCompany) {
        const query=route.params.toString();
        location.replace(Team.hash('w/'+session.workspaces[0].id+'/'+route.page)+(query?'?'+query:''));
        return;
      }
      view = 'account';
    }
    if (view === 'team' && Team.current?.role !== 'admin') view = 'account';
    if (!Team.isLoggedIn() && view !== 'account' && !(session.mode === 'saas' && view === 'rules' && !session.user)) view = 'account';
    if (view !== 'account') { Team.forceLoginForm = false; Team.editingProfile = false; Team.pickingAvatar = false; }
    const portal=Team.portal();
    if (view!=='account' && portal) {
      let portalHome;
      if (portal==='finance' && (claimRoute?.portal==='mine' || ['contracts','contract','apply'].includes(view) || route.page==='my-payments')) portalHome='desk';
      if (portal==='employee' && (claimRoute?.portal==='review' || ['contracts','contract','rules','library','team'].includes(view) || (view==='desk' && route.page!=='my-payments'))) portalHome='reimbursements';
      if (portal==='legal' && !['contracts','contract'].includes(view)) portalHome='contracts';
      if (portalHome) {location.replace(Team.hash(portalHome));return;}
    }
    if (view!=='account' && Team.current) {
      const role=Team.current.role;
      let destination;
      if (role==='legal' && !['contract','contracts'].includes(view)) destination='contracts';
      if (role==='employee' && (claimRoute?.portal==='review' || ['rules','library'].includes(view) || (view==='desk' && route.page!=='my-payments'))) destination='reimbursements';
      if (['auditor','admin'].includes(role) && claimRoute?.portal==='mine') destination='reimbursement-review';
      if (destination) {location.replace(Team.hash(destination));return;}
    }
    if (view === 'library' && Team.current?.role === 'employee') view = 'desk';
    const connection = $('#connection'), enteringPayment = connection.dataset.payment!=='true';
    const paymentView=['desk','case','library','rules'].includes(view);
    Team.syncNav(view,paymentView);
    if (paymentView && (enteringPayment || connection.dataset.offline==='true')) checkConnection();
    for (const id of ['desk','apply','rules','case','account','team','library','contracts','contract','reimbursements']) $('#'+id).hidden = id !== view;
    for (const id of ['apply','rules','team','account','library']) {
      const nav = $('#nav-' + id);
      if (id===view) nav.setAttribute('aria-current','page');
      else nav.removeAttribute('aria-current');
    }
    const form=$('#upload-form'), host=view==='apply'?$('#apply'):$('#upload-dialog');
    const moved=form.parentElement!==host;
    if (moved) host.append(form);
    if (view==='reimbursements') {
      await Reimbursements.render(claimRoute,route.params,epoch);
      if (epoch===state.epoch) $('#network-error').hidden=true;
      return;
    }
    if (view==='apply') {
      prepareIntake();
      const scope=IntakeProfiles.find(p=>p.key===route.params.get('scope'));
      if (scope && (moved || form.dataset.scopeIntent!==scope.key)) {
        $('#upload-profile').value=scope.id;profileChanged();
      }
      form.dataset.scopeIntent=scope?.key || '';
      $('#network-error').hidden=true;return;
    }
    if (view==='contract' || view==='contracts') {
      if (view==='contract') await ContractReviews.detail(contract[1],epoch);
      else {
        await ContractReviews.list(route.params,epoch);
        if (epoch===state.epoch && route.params.get('new')==='1') {
          route.params.delete('new');
          history.replaceState(history.state,'',Team.hash('contracts'+(route.params.size?'?'+route.params:'')));
          ContractReviews.openIntake();
        }
      }
      if (epoch===state.epoch) $('#network-error').hidden=true;
      return;
    }
    if (view === 'account') { Team.account(invite); $('#network-error').hidden=true; return; }
    if (view === 'library') { await Desk.library(epoch); if (epoch === state.epoch) $('#network-error').hidden=true; return; }
    if (view === 'team') { await Team.team(epoch); if (epoch === state.epoch) $('#network-error').hidden=true; return; }
    if (view === 'case') {
      const data = await api(Team.cases() + '/' + match[1]);
      if (epoch !== state.epoch) return;
      const requested = Number(route.params.get('rev'));
      const run=PaymentRun.read(data,route.params);
      const pendingCorrection=PaymentFieldHistory.pendingFor(data);
      const rev = data.can_review === false ? 0 : run ? (run.target<=data.rev?run.target:0) : pendingCorrection ? data.rev :
        (state.pinned || (Number.isSafeInteger(requested) && requested>0 ? requested : data.rev));
      let bundle = state.bundle;
      const decision=data.decisions?.find(d=>d.rev===rev);
      const needsSignoff=bundle?.report.graph.payment_request && decision && bundle.payment_signoff?.decision!==decision.decision;
      if (rev && (bundle?.rev !== rev || bundle.report.case_id !== data.id || needsSignoff || (decision?.invoice_check_hash && !bundle.invoice_approval)))
        bundle = await api(Team.cases() + '/' + data.id + '/reports/' + rev);
      if (epoch !== state.epoch) return;
      state.detail = data; state.bundle = rev ? bundle : null;
      if(run && rev && !run.event) route.params=PaymentRun.promote(data,run);
      const reviewOriginal=route.params.has('review_finding') || route.params.has('review_ref');
      const periodOriginal=route.params.has('period_finding'), invoiceOriginal=PaymentInvoiceReview.hasRoute(route.params);
      const scopeOriginal=/^(?:delivery-scope|fee-acceptance|payment-roster)\//u.test(route.params.get('walkraw') || '') || /^F1[347]-/u.test(route.params.get('expense_rule') || '');
      const boundOriginal=reviewOriginal || periodOriginal || invoiceOriginal || scopeOriginal;
      const requestedFinding = boundOriginal?null:route.params.get('finding');
      const requestedView=boundOriginal?null:route.params.get('view');
      const savedTab=boundOriginal?null:route.params.get('walktab');
      const walkTab=boundOriginal?null:route.params.has('preview') && !bundle?.report.graph.payment_request?'evidence':
        (savedTab==='graph'?'report':savedTab) || (route.params.has('preview')?'evidence':null);
      let focusFinding, inspectionFinding;
      if (state.bundle && Object.hasOwn(tabs,walkTab) && !requestedView && !requestedFinding && state.openedCitation!==location.hash) {
        state.tab=walkTab;
        if (walkTab==='report' && bundle.report.graph.payment_request && route.params.has('preview')) focusFinding='#payment-original';
        if (!route.params.has('fact') && !route.params.has('walkdoc')) state.openedCitation=location.hash;
      }
      const requestedScope=requestedView?.endsWith('-checks') && state.bundle &&
        PerformanceIndex.groups(bundle.report.findings).find(g=>g.id+'-checks'===requestedView);
      if (periodOriginal || scopeOriginal) state.tab='report';
      else if (requestedFinding && state.openedCitation!==location.hash && state.bundle?.report.findings.some(f=>f.id===requestedFinding)) {
        state.openedCitation=location.hash; state.traceKey=data.id+'@'+rev; state.traceId=requestedFinding;
        if (savedTab!=='report' && graphIndex(bundle.report.graph).nodes.has('finding/'+requestedFinding)) {
          state.tab='trace'; focusFinding='#trace-select';
        } else {
          state.tab='report'; inspectionFinding=bundle.report.findings.find(f=>f.id===requestedFinding);
        }
      } else if (requestedScope && state.openedCitation!==location.hash) {
        state.openedCitation=location.hash; state.tab='report'; focusFinding='[data-audit-scope="'+requestedScope.id+'"]';
      } else if (requestedView==='contract-signing-form' && state.openedCitation!==location.hash && state.bundle) {
        const signed=bundle.report.findings.find(f=>f.rule==='H01');
        const controls=contractSigningSources(bundle.report,signed).map(s=>'form-'+signed.id+'-'+s.doc.id+'-p'+s.page+'-l'+s.rawLine);
        const saved=new URLSearchParams(location.search).get('walkat');
        state.openedCitation=location.hash; state.tab='report';
        inspectionFinding=signed;
        if (controls.length) focusFinding='#chat-inspection #'+(controls.includes(saved)?saved:controls[0]);
      } else if (requestedView==='acceptance-limits' && state.openedCitation!==location.hash && state.bundle) {
        state.openedCitation=location.hash; state.tab='report'; focusFinding='[data-limit-finding]';
      } else if (requestedView==='revision-comparison' && state.openedCitation!==location.hash && state.bundle) {
        state.openedCitation=location.hash;state.tab='report';focusFinding='#revision-comparison';
      } else if (requestedView==='board-decision' && state.openedCitation!==location.hash && state.bundle) {
        state.openedCitation=location.hash;state.tab='report';focusFinding='#board-decision';
      } else if (requestedView==='execution' && state.openedCitation!==location.hash && state.bundle) {
        state.openedCitation=location.hash; state.tab='activity'; focusFinding='#execution-trace-page';
      } else if (['warranty-register','warranty-certificate','addendum-signing','payment-release'].includes(requestedView) && state.openedCitation!==location.hash && state.bundle) {
        state.openedCitation=location.hash; state.tab='report'; focusFinding='#case-panel';
      } else if (requestedView==='replay' && state.openedCitation!==location.hash && state.bundle) {
        state.openedCitation=location.hash; state.tab='activity'; focusFinding='.rule-replay button';
      } else if (['reinspection','trial'].includes(route.params.get('view')) && state.openedCitation!==location.hash &&
                 bundle?.report.findings.some(f=>f.rule==='H02' && f.reinspection)) {
        state.openedCitation=location.hash; state.tab='report'; focusFinding='#equipment-reinspection-trail';
      } else if (route.params.get('view')==='contract-pages' && state.openedCitation!==location.hash &&
                 bundle?.report.findings.some(f=>f.rule==='H03' && f.contract_folios)) {
        state.openedCitation=location.hash; state.tab='report'; focusFinding='#contract-pages';
      } else if (route.params.get('view')==='signatures' && state.openedCitation!==location.hash &&
                 bundle?.report.findings.some(f=>f.rule==='H01' && f.effect_review?.word_signatures)) {
        state.openedCitation=location.hash; state.tab='report'; focusFinding='#word-signatures';
      } else if (route.params.get('view')==='signatures' && state.openedCitation!==location.hash &&
                 bundle?.report.findings.some(f=>f.rule==='H01' && f.effect_review?.pdf_execution)) {
        state.openedCitation=location.hash; state.tab='report'; focusFinding='#pdf-signatures';
      } else if (route.params.get('view')==='inspection' && state.openedCitation!==location.hash &&
                 bundle?.report.findings.some(f=>f.rule==='H02' && f.inspection_coverage)) {
        state.openedCitation=location.hash; state.tab='report'; focusFinding='#inspection-coverage';
      } else if (route.params.get('view')==='payment-proof' && state.openedCitation!==location.hash &&
                 bundle?.report.findings.some(f=>f.execution_basis)) {
        state.openedCitation=location.hash; state.tab='report'; focusFinding='#payment-proof';
      } else if (route.params.get('view')==='signer-timing' && state.openedCitation!==location.hash &&
                 bundle?.report.findings.some(f=>f.signer_timing)) {
        state.openedCitation=location.hash; state.tab='report'; focusFinding='#signer-timing';
      } else if (route.params.get('view')==='payment-acceptance' && state.openedCitation!==location.hash &&
                 bundle?.report.findings.some(f=>f.payment_acceptance)) {
        state.openedCitation=location.hash; state.tab='report'; focusFinding='#payment-acceptance';
      } else if (route.params.get('view')==='contract-comments' && state.openedCitation!==location.hash && AcceptanceComments.current(bundle?.report,'contract')) {
        state.openedCitation=location.hash; state.tab='report'; focusFinding='#contract-comments';
      } else if (route.params.get('view')==='acceptance-comments' && state.openedCitation!==location.hash && AcceptanceComments.current(bundle?.report)) {
        state.openedCitation=location.hash; state.tab='report'; focusFinding='#acceptance-comments';
      } else if (route.params.get('view')==='suppliers' && state.openedCitation!==location.hash && SupplierPages.current(bundle?.report)) {
        state.openedCitation=location.hash; state.tab='report'; focusFinding='#supplier-pages';
      } else if (route.params.get('view')==='calendar' && state.openedCitation!==location.hash &&
                 bundle?.report.findings.some(f=>f.rule==='H01' && f.effect_review?.calendar?.length)) {
        state.openedCitation=location.hash; state.tab='report'; focusFinding='#contract-calendar';
      } else if (route.params.get('view')==='entities' && state.openedCitation!==location.hash && state.bundle) {
        state.openedCitation=location.hash; state.tab='evidence'; focusFinding='#case-panel';
      }
      renderCase(Boolean(focusFinding));
      if (inspectionFinding) {
        if(savedTab==='report' && !route.params.has('payrow') && PaymentSignoffChecks.required(bundle).some(f=>f.id===inspectionFinding.id))
          PaymentSignoffChecks.openFinding(bundle,inspectionFinding);
        else {
          const owner=bundle.report.graph.payment_request?.expense_lines && PaymentInspection.findingExpense(bundle,inspectionFinding);
          const fee=owner && owner.group.row===route.params.get('payrow')?owner.fee.key:null;
          PaymentChat.openInspection(inspectionFinding,fee);
        }
      }
      if (focusFinding) {
        const target = $(focusFinding);
        if (!target?.closest('#chat-inspection')) PaymentChat.closeInspectionDrawer();
        const archive=target?.closest('.payment-paper-details');
        if (archive) archive.open=true;
        if (requestedView==='acceptance-limits') {
          if (target) revealPaperTarget(target);
          else $('#case-panel').prepend(el('p','本版未出具合同与验收单的双限值对照。','note'));
        } else if (requestedView==='board-decision' && !target) {
          const message=el('p','本版没有可定位的董事会审批原件。','note');
          message.id='board-unavailable';message.dataset.caseId=state.bundle.report.case_id;message.dataset.rev=String(state.bundle.rev);
          message.setAttribute('role','status');$('#case-panel').prepend(message);
        } else if (requestedView==='addendum-signing' && target) {
          AddendumSigning.locate(target,route.params);
        } else if (requestedView==='warranty-register' && target) {
          WarrantyRegisterEvidence.locate(target,route.params);
        } else if (requestedView==='warranty-certificate' && target) {
          WarrantyTimeline.locate(target,route.params);
        } else if (requestedView==='payment-release' && target) {
          ReleaseEvidence.locate(target,route.params);
        } else if (target?.dataset.auditScope) {
          target.focus();
          if (target.dataset.auditScope==='payment' && route.params.has('stage'))
            target.dispatchEvent(new CustomEvent('open-payment-stage',{detail:route.params.get('stage')}));
          else if (target.dataset.auditScope==='acceptance' && route.params.has('acceptance'))
            target.dispatchEvent(new CustomEvent('open-acceptance-source',{detail:route.params.getAll('acceptance').length===1 &&
              route.params.getAll('rev').length===1 && route.params.getAll('view').length===1?route.params.get('acceptance'):null}));
          else target.click();
        } else if (target?.id==='board-decision') {
          target.dispatchEvent(new CustomEvent('select-board-decision',{detail:route.params}));
          revealPaperTarget(target);
        } else if (target?.id==='payment-proof') {
          if (route.params.has('receipt')) target.dispatchEvent(new CustomEvent('select-proof',{detail:route.params.get('receipt')}));
          revealPaperTarget(target);
        } else if (target?.id==='signer-timing') {
          const receipt=route.params.get('receipt');
          if (receipt && bundle.report.findings.some(f=>f.id===receipt && f.signer_timing)) {
            target.dispatchEvent(new CustomEvent('select-signer-payment',{detail:receipt}));
          } else if (receipt) {
            const note=el('p','所选回单的签认时序待核。请核对本版所列的回单。','note');
            note.setAttribute('role','status'); target.prepend(note);
          }
          revealPaperTarget(target);
        } else if (target?.id==='payment-acceptance' && route.params.has('receipt')) {
          const receipt=route.params.get('receipt');
          if (bundle.report.findings.some(f=>f.id===receipt && f.payment_acceptance)) {
            target.dispatchEvent(new CustomEvent('select-reference',{detail:receipt}));
          } else {
            const message=el('p','该版未收录所选回单，请从本版回单中选择。','note');
            message.setAttribute('role','status');target.prepend(message);
          }
          revealPaperTarget(target);
        } else if (target?.id==='equipment-reinspection-trail' && route.params.get('view')==='trial' &&
            bundle.report.findings.some(f=>f.reinspection?.timing?.operation)) {
          target.open=true;
          $('#trail-tab-final')?.click();
          revealPaperTarget($('#reinspection-wait'));
        } else if (target?.dataset.finding || target?.dataset.formFinding || ['equipment-reinspection-trail','inspection-coverage','case-entity-browser','contract-pages','word-signatures','pdf-signatures','contract-calendar','supplier-pages','acceptance-comments','contract-comments','payment-acceptance'].includes(target?.id)) revealPaperTarget(target);
        else target?.focus();
      }
      const target = route.params.get('fact');
      const rawExpense=route.params.get('walkraw')?.startsWith('expense-item/') || route.params.has('expense') || route.params.has('expense_rule');
      if (target && !rawExpense && !boundOriginal && state.openedCitation !== location.hash && state.bundle) {
        const fact = state.bundle.report.graph.facts.find(f => f.id === target);
        if (fact) { state.openedCitation = location.hash; openPage(fact.doc,fact.page,fact.id); }
      }
      if (periodOriginal) {
        if (state.openedCitation!==location.hash) {
          const source=PaymentInspection.periodLineFromRoute(state.bundle,route.params);
          if (source) {
            state.openedCitation=location.hash;
            PaymentChat.openInspection(source.finding);
            PaymentInspection.openPeriodLine(source);
          } else {
            if ($('#page-dialog').open) $('#page-dialog').close();
            PaymentChat.closeInspectionDrawer();
            const message=$('#payment-sheet .payment-row-message') || el('p','','note');
            message.textContent='这版费用检查未引用该收款行的原文位置。';message.hidden=false;
            if (!message.isConnected) $('#case-panel').prepend(message);
          }
        }
      } else if (route.params.has('mail_ref')) {
        if(state.openedCitation!==location.hash) {
          state.openedCitation=location.hash;
          await PaymentMailLines.follow(state.bundle,route.params);
        }
      } else if (route.params.has('source_mail')) {
        if(state.openedCitation!==location.hash) {
          state.openedCitation=location.hash;
          const message=state.bundle?.report.graph.payment_mail?.messages.find(m=>m.sha256===route.params.get('source_mail'));
          if(message && route.params.get('rev')===String(state.bundle.rev)) PaymentMail.open(state.detail.id,state.bundle.rev,message);
          else alertText(new Error('所选版本没有登记这封付款邮件。'));
        }
      } else if (route.params.has('transcript_doc')) {
        if(state.openedCitation!==location.hash) {
          state.openedCitation=location.hash;
          if(!PaymentTranscript.follow(state.bundle,route.params)) alertText(new Error('该文字稿位置与当前付款底稿不符。'));
        }
      } else if (route.params.has('receipt_mark')) {
        if(state.openedCitation!==location.hash) {
          state.openedCitation=location.hash;
          await PaymentReceiptMarks.follow(state.bundle,route.params);
        }
      } else if (scopeOriginal) {
        PaymentDeliveryScope.follow(state.bundle,route.params);
      } else if (invoiceOriginal) {
        await PaymentInvoiceReview.follow(state.bundle,route.params);
        if (epoch!==state.epoch) return;
      } else if (reviewOriginal) {
        if (state.openedCitation!==location.hash) {
          const original=await PaymentReviewLog.fromRoute(state.bundle,route.params);
          if (epoch!==state.epoch) return;
          if (original) {
            state.openedCitation=location.hash;
            const {source,finding}=original;
            PaymentChat.openInspection(finding);
            const history=$('#chat-inspection [data-handling-history="'+CSS.escape(finding.id)+'"]');
            if (history) history.open=true;
            openPage(source.doc,source.page,source.kind==='field'?source.ref:undefined);
          } else {
            const message=$('#payment-sheet .payment-row-message');
            if (message) {message.textContent='这版检查未引用所选原文位置。';message.hidden=false;}
          }
        }
      } else if (rawExpense) {
        const source=PaymentExpenses.fromRoute(state.bundle,route.params);
        if (source && state.openedCitation!==location.hash) {
          state.openedCitation=location.hash;
          PaymentChat.openExpense(source.expense,false);
          OriginalReader.open(source.doc,source.page,{lineHint:source.rawLine,rawRef:source.ref,printedSource:source});
        } else if (!source) {
          const message=$('#payment-sheet .payment-row-message');
          if (message) {message.textContent='这版费用行未引用所选票面原文。';message.hidden=false;}
        }
      } else if (route.params.has('walkdoc') && !target && state.openedCitation!==location.hash) {
        const graph=state.bundle?.report.graph;
        const doc=(graph?.documents || data.documents).find(item=>item.id===route.params.get('walkdoc'));
        const page=Number(route.params.get('walkpage')), line=Number(route.params.get('walkline'));
        if (doc && OriginalReader.pageNumbers(doc,graph).includes(page)) {
          state.openedCitation=location.hash;
          const raw=route.params.get('walkraw');
          const ref=['inspection-use/','payment-approval/','payment-clock/','contract-approver/','approval-change/','installment-count/','measurement-note/','contract-signing-form/','measurement-number/','inspection-line/','inspection-report-line/','execution/','signer-date/','joint-clock/'].some(prefix=>raw===prefix+doc.id+'/p'+page+'/l'+line) ? raw : undefined;
          if (route.params.has('walkpoint') && state.bundle && route.params.get('rev')===String(state.bundle.rev) &&
              !route.params.has('walkline') && !raw) {
            OriginalReader.open(doc,page,{walkPoint:route.params.get('walkpoint')});
          } else openPage(doc.id,page,undefined,Number.isSafeInteger(line) && line>0?line:undefined,undefined,ref);
        }
      }
      if (['queued','running'].includes(data.status)) interval = 1600;
      if (data.status === 'in_review' || data.status==='failed' && data.payment_request && data.can_review) interval = 6000;
    } else if (view === 'rules') {
      const canReadRules=Team.current ? Team.current.role!=='employee' : session.mode==='local';
      const [data, custom]=await Promise.all([
        api('/api/controls'),
        canReadRules ? api(Team.apiPath('/rules')) : null,
      ]);
      if (epoch !== state.epoch) return;
      $('#catalog').replaceChildren(RuleCatalog.render(data,route.params,custom));
    } else {
      await Desk.load(epoch); if (epoch !== state.epoch) return; interval = 5000;
      const entry=new URL(location.href);
      const intakeProfile=requestedIntakeProfile();
      if (intakeProfile) {
        entry.searchParams.delete('new');
        history.replaceState(history.state,'',entry);
        openIntake();
        scopeSelect.value=intakeProfile.id;
        profileChanged();
      }
    }
    $('#network-error').hidden = true;
  } catch (error) {
    if (epoch !== state.epoch) return;
    if ([401,403,404].includes(error.status)) {
      clearCaseView(); ContractReviews.clear(); Reimbursements.clear(); Desk.reset(); state.cases=[];
      for (const id of ['case-panel','case-list','team-panel']) $('#'+id).replaceChildren();
      if (error.status === 401 || error.status === 403) {
        Team.session=null; dispatchEvent(new Event('audit-account-change')); resetIntake();
        for (const dialog of document.querySelectorAll('dialog[open]')) dialog.close();
      }
    }
    alertText(error); interval = 5000;
  }
  if (interval && epoch === state.epoch) state.timer = setTimeout(refresh, interval);
}
function chooseRevision(rev = 0, tab) {
  state.pinned = rev;
  const query=new URLSearchParams();
  if (rev) query.set('rev',rev);
  if (tab) query.set('walktab',tab);
  history.replaceState(null,'',Team.hash('case/'+state.detail.id+(query.size?'?'+query:'')));
}
function showPaymentSourceError(container, problem) {
  const source=problem.paymentSource;
  const params=new URLSearchParams({rev:String(source.rev)});
  if (source.fact) params.set('fact',source.fact);
  const anchor=Team.paperLink('查看 R'+source.rev+' 所据底稿',source.case_id,'source-jump',params);
  anchor.target='_blank'; anchor.rel='noopener';
  container.replaceChildren(el('strong',problem.message),anchor);
}

function showInvoiceReviewConflict(container,problem) {
  const history = problem.invoiceHistory;
  const list = el('ul','','invoice-changes');
  const partial=problem.incompleteNumbers;
  if (partial) {
    for (const field of partial.facts) {
      const params=new URLSearchParams({rev:String(partial.rev),fact:field.fact});
      const anchor=Team.paperLink('查看 R'+partial.rev+' 第 '+field.page+' 页原文',partial.case_id,'source-jump',params);
      anchor.target='_blank'; anchor.rel='noopener';
      const row=el('li');
      row.append(el('strong',field.value),anchor);
      for (const line of field.lines || []) row.append(el('small','第 '+line.number+' 行 · '+line.text,'small'));
      for (const note of field.notes || []) {
        const source=Team.paperLink('展示说明 · '+note.quote,partial.case_id,'source-jump',new URLSearchParams({rev:partial.rev,fact:note.fact}));
        source.target='_blank'; source.rel='noopener';
        row.append(source,tag(note.status));
      }
      list.append(row);
    }
    container.replaceChildren(el('strong',problem.message),list);
    if (partial.count>partial.facts.length) container.append(el('p','本版共 '+partial.count+' 处号码待补全。','small'));
    return;
  }
  const source = (item,label)=>{
    const params = new URLSearchParams({rev:String(item.rev),fact:item.fact});
    const anchor = Team.paperLink(label+' · '+item.title+' R'+item.rev+' · '+statusName(item.decision),item.case_id,'source-jump',params);
    anchor.target='_blank'; anchor.rel='noopener';
    return anchor;
  };
  for (const {previous,current} of history.changes) {
    const row = el('li');
    row.append(el('strong',(current || previous).quote));
    if (previous) row.append(source(previous,'原引版本'));
    if (current) row.append(source(current,previous?'最新签收':'新增签收'));
    list.append(row);
  }
  container.replaceChildren(el('strong',problem.message),list);
  if (history.count>history.changes.length)
    container.append(el('p','显示 '+history.changes.length+' / '+history.count+' 处变化，重新审核可核对全部匹配。','small'));
}
function canReviewCurrentPaper() {
  return state.detail?.status==='ready' && state.detail.rev===state.bundle?.rev &&
    (!Team.current || ['admin','auditor'].includes(Team.current.role));
}
function draftSupplement(note,finding=null,entry=null,answerBundle=null,allocation=null) {
  if (!canReviewCurrentPaper() || answerBundle && state.bundle!==answerBundle) return;
  const owner=finding && PaymentInspection.findingExpense(state.bundle,finding);
  const key=allocation || owner?.fee.key;
  const item=answerBundle && key && !entry?{finding:finding.id,expense:key}:null;
  openReview(undefined,false,item);
  if(!item && owner && (['F13','F14','F17'].includes(finding.rule) || state.bundle.expense_review?.allocation_returns && ['F08','F09'].includes(finding.rule))) {
    state.review.returnTarget={basis:state.bundle.sha256,finding:finding.id,expense:owner.fee.key,...(entry?{entry:entry.seq}:{})};
    const holder=$('#review-return-target');
    holder.replaceChildren(box('return-target-head',el('strong','退回费用 · '+owner.fee.description),
      el('small',owner.group.name+' · ¥'+owner.fee.amount),action('移除定位',()=>{
        delete state.review.returnTarget;updateReviewDecision();$('#review-note').focus();
      },'text-button')));
    if(finding.rule==='F14') holder.append(PaymentReturnPoints.picker(state.bundle,finding,entry,state.review.returnTarget));
    holder.hidden=false;
  } else if(finding?.rule==='F15' && entry?.finding===finding.id && entry.sources?.length) {
    state.review.returnTarget={basis:state.bundle.sha256,finding:finding.id,mail_entry:entry.seq};
    const holder=$('#review-return-target');
    holder.replaceChildren(PaymentMailLines.returned(state.detail.id,state.bundle.rev,{...entry,mail_entry:entry.seq}),
      action('移除定位',()=>{delete state.review.returnTarget;updateReviewDecision();$('#review-note').focus();},'text-button'));
    holder.hidden=false;
  }
  $('#review-decision input[value=return]').click();
  const input=$('#review-note');
  input.value=item?'':note;input.classList.add('prefilled-review');
  if(item) $('#review-return-items > details > summary').focus();
  else {input.focus();input.setSelectionRange(0,0);input.scrollTop=0;}
}

const reviewDecisions = {
  approve: {label:'通过', icon:'shield-check', note:'签收依据', submit:'确认签收通过'},
  return: {label:'退回补件', icon:'folder2-open', note:'需补资料与原因', submit:'确认退回补件'},
  escalate: {label:'提交复核', icon:'layers', note:'需复核的事项', submit:'确认提交复核'},
  confirm: {label:'原图与引文一致', icon:'clipboard-check', note:'核图依据', submit:'保存核图记录'},
  dispute: {label:'字段或引文有异议', icon:'exclamation-diamond', note:'异议内容与依据', submit:'记录字段异议'},
};
function updateReviewDecision() {
  const value = $('#review-form').elements.decision.value;
  const choice = reviewDecisions[value];
  const visibility = $('#review-visibility');
  visibility.hidden = !visibility.childElementCount || value!=='confirm';
  $('#review-return-target').hidden=value!=='return' || !state.review?.returnTarget;
  const holder=$('#review-return-items'),picker=state.review?.returnPicker;
  holder.hidden=value!=='return' || !picker || Boolean(state.review?.returnTarget);
  if(!holder.hidden) picker.show();
  $('#review-note-label').textContent = choice?.note || '核验依据与处理意见';
  $('#submit-review').textContent = choice?.submit || '保存核验记录';
}
$('#review-dialog').addEventListener('keydown',event=>{
  if (event.key==='Escape' && !event.defaultPrevented && !event.isComposing && $('#page-dialog').open) {
    event.preventDefault(); event.stopPropagation(); event.currentTarget.close();
  }
});

function reviewContext(facts) {
  const {rev,report} = state.bundle;
  const context = $('#review-context');
  const version = el('span','R'+rev,'review-version');
  version.setAttribute('aria-label','底稿版本 R'+rev);
  context.replaceChildren(box('review-case-heading',glyph('journal-text'),el('strong',state.detail.title),version));
  const request=report.graph.payment_request;
  if (request && !facts) context.append(PaymentApplication.summary(request));
  if (facts) {
    const chosen = el('ul','','review-source-list');
    const index = graphIndex(report.graph);
    for (const id of facts) {
      const fact = index.facts.get(id);
      const row = el('li');
      if (fact) {
        const source = Team.paperLink(fact.name+' · 第 '+fact.page+' 页 ↗',state.detail.id,'source-jump',
          new URLSearchParams({rev:String(rev),fact:id}));
        source.target='_blank'; source.rel='noopener';
        row.append(el('strong',fact.label || fact.field),el('span',fact.quote),source);
      } else row.append(el('span',id));
      chosen.append(row);
    }
    context.append(fold('核对所选 '+facts.length+' 条引文',chosen));
    return;
  }
  const result = report.result;
  const line = box('review-recommendation',el('span','系统建议'),tag(result.verdict));
  const counts = ['issue','risk','missing'].filter(key=>result.counts?.[key]>0)
    .map(key=>result.counts[key]+' 项'+statusName(key));
  if (counts.length) line.append(el('span',counts.join(' · '),'review-counts'));
  context.append(line);
}

function openReview(facts,reviewVisibility=false,initialReturn=null) {
  state.review = {id: state.detail.id, rev: state.bundle.rev, facts};
  prepareReturnItems(state.review,state.bundle,initialReturn);
  $('#review-error').textContent = '';
  $('#review-title').textContent = facts ? '记录原图核验' : state.bundle.report.graph.payment_request?'本笔付款审核':'人工验收';
  reviewContext(facts);
  const blocked=!facts && PaymentSignoffChecks.decisionContext(state.bundle,$('#review-context'),'review-dialog');
  const decisions = $('#review-decision'); decisions.replaceChildren();
  decisions.closest('fieldset').disabled=false;
  const instruction=state.bundle.report.graph.payment_request;
  $('#review-legend').textContent = facts ? '原图核验决定' : instruction?'整笔付款决定':'验收决定';
  for (const value of facts ? ['confirm','dispute'] : ['approve','return','escalate']) {
    const {label,icon} = reviewDecisions[value];
    const radio = el('input'); radio.type='radio'; radio.name='decision'; radio.value=value; radio.required=true;
    if (value==='approve') radio.disabled=blocked;
    radio.checked=reviewVisibility && value==='confirm';
    const tile = el('label','','review-choice');
    tile.append(glyph(icon),radio,el('span',label)); decisions.append(tile);
  }
  decisions.onchange=updateReviewDecision;
  const visibility=$('#review-visibility');
  visibility.replaceChildren();
  const graph=state.bundle.report.graph;
  if (facts && graph.profile==='cn-bank-contract-payment/v1') {
    for (const fact of graph.facts.filter(f=>facts.includes(f.id) && f.field==='transfer_ref')) {
      const page=graph.nodes.find(n=>n.id===fact.doc+'/p'+fact.page);
      if (page?.layer==='text' && fact.source_line?.rects?.length) continue;
      const input=el('select');
      input.dataset.reference=fact.id;
      input.add(new Option('仅核对栏内字符',''));
      const limited=graph.transfer_references?.facts.find(m=>m.fact===fact.id);
      const whole=new Option('已核对整页，流水号完整显示','complete');
      whole.disabled=!!limited && (!['visibility_unchecked','reviewed_partial'].includes(limited.state) || !!limited.notes?.length || !!limited.lines?.length);
      input.add(whole);
      input.add(new Option('已核对整页，流水号仅部分显示','partial'));
      const label=el('label','流水 '+fact.value+' · 展示范围');
      label.append(input);
      const original=link('重新查看第 '+fact.page+' 页整张回单',workpaperSource(fact.doc,'pages/'+fact.page),'source-jump');
      original.target='_blank'; original.rel='noopener';
      visibility.append(label,original);
    }
  }
  $('#submit-review').disabled=false;
  updateReviewDecision();
  $('#reviewer').value=Team.reviewerName(); $('#reviewer').readOnly=!!Team.current;
  $('#review-note').classList.remove('prefilled-review');
  $('#review-note').value = '';
  $('#review-dialog').showModal();
}
async function openAmend(doc, page, fact, printed) {
  try {
    const issued=state.bundle;
    state.fields ||= (await api('/api/controls')).fields;
    if (state.bundle!==issued || !canReviewCurrentPaper()) return;
    const current = state.detail;
    let counterpart, bankProof;
    const invoice=printed?.invoiceReview;
    if (invoice) {
      if (PaymentInvoiceReview.binding(invoice)?.fact!==fact || invoice.source.doc!==doc || invoice.source.page!==page) return;
      printed={field:'invoice_id',quote:invoice.source.quote};
    }
    if (printed?.bankParty) {
      bankProof=ReceiptParties.bind(issued.report,issued.report.findings.find(f=>f.id===printed.finding),printed.bankParty);
      if (state.bundle!==issued || !canReviewCurrentPaper() || !bankProof || bankProof.bank.fact!==fact ||
          bankProof.row.doc!==doc || bankProof.row.page!==page || bankProof.row.state!=='pending') return;
      printed={quote:bankProof.row.quote,field:bankProof.row.printed_role};
    }
    if (printed?.partyLine) {
      const proof=PartyReadings.bind(state.bundle?.report,printed.partyLine);
      if (state.bundle!==issued || !canReviewCurrentPaper() || !proof || proof.model!==fact ||
          proof.row.doc!==doc || proof.row.page!==page || proof.row.state!=='pending') return;
      counterpart=proof.added;
      printed={quote:counterpart.quote,field:counterpart.field};
    }
    state.amend = {id:current.id, rev:state.bundle.rev, doc, page, target:fact?.id || null};
    if (invoice) state.amend.invoice_review={basis:invoice.basis,expense:invoice.expense,finding:invoice.finding};
    state.amend.returnToFee=PaymentFieldHistory.intent(issued,fact,invoice);
    $('#amend-form').reset();
    $('#amend-reviewer').value=Team.reviewerName(); $('#amend-reviewer').readOnly=!!Team.current;
    $('#amend-error').textContent = '';
    $('#amend-title').textContent = invoice ? '核图更正票号' : fact ? '核图更正字段' : '核图补录字段';
    const modelValue=$('#amend-invoice-candidate');
    modelValue.hidden=!invoice;
    if (invoice) modelValue.replaceChildren(PaymentInvoiceReview.editorValues(invoice));
    $('#amend-dialog').classList.toggle('invoice-number-editing',Boolean(invoice));
    PaymentInvoiceReview.register($('#amend-dialog'),invoice);
    for (const id of ['field','region','quote','value']) $('#amend-'+id).closest('label').hidden=Boolean(invoice);
    const image = el('img','','page-image');
    image.id = 'amend-image'; image.alt = '本次核对的原页';
    $('#amend-image').replaceWith(image);
    const source = workpaperSource(doc,'pages/'+page);
    const submit = $('#amend-submit'); submit.disabled = true;submit.textContent='留存更正并重算';
    const item = current.documents.find(item => item.id === doc);
    const line=invoice?{number:invoice.source.line,rects:invoice.source.rects}:counterpart?.source_line ||
      (fact?.doc===doc && fact.page===page && (!printed || printed.quote===fact.source_line?.text) ? fact.source_line : null);
    const marks=$('#amend-marks'), pane=$('#amend-original');
    pane.querySelector('.invoice-number-strip')?.remove();delete pane.dataset.invoiceView;
    pane.querySelector('.bank-role-preview')?.remove(); delete pane.dataset.bankView;
    $('#amend-dialog').classList.toggle('bank-role-editing',Boolean(bankProof));
    markPageRects(marks,line?.rects || []);
    image.alt=item.name+' 第 '+page+' 页';
    $('#amend-context').textContent = item.name + ' · 第 ' + page + ' 页' + (marks.childElementCount?' · 第 '+line.number+' 行':'') + ' · 底稿 R' + state.bundle.rev +
      (bankProof?' · 原模型字段 '+ReceiptParties.names[bankProof.row.model_role]:invoice?' · '+invoice.description:'');
    pane.setAttribute('aria-label',$('#amend-context').textContent+'，更正所据原页');
    const select = $('#amend-field'); select.replaceChildren(new Option('请选择字段', ''));
    for (const [key, label] of Object.entries(state.fields)) select.add(new Option(label, key));
    select.value = printed?.field || fact?.field || '';
    select.disabled=$('#amend-region').disabled=Boolean(invoice);
    $('#amend-value').readOnly=$('#amend-quote').readOnly=Boolean(invoice);
    $('#amend-quote').value = printed?.quote || fact?.quote || '';
    $('#amend-value').value = invoice?.source.value || bankProof?.printedValue || counterpart?.value || (printed ? '' : (fact?.value || ''));
    $('#amend-region').value = invoice?.source.region || counterpart?.region || fact?.region || 'top';
    $('#page-dialog').close();
    $('#amend-dialog').showModal();
    try {
      await loadReviewImage(image,source);
      if (image.isConnected) {
        submit.disabled = false;
        const mark=marks.firstElementChild?.getBoundingClientRect(), area=pane.getBoundingClientRect();
        if (mark && pane.scrollHeight>pane.clientHeight)
          pane.scrollTop+=(mark.top+mark.bottom-area.top-area.bottom)/2;
        if (bankProof) ReceiptParties.amendPreview(bankProof,image,issued.report.graph).catch(()=>{});
        if (invoice) PaymentInvoiceReview.originalStrip(invoice,image).catch(()=>{});
      }
    } catch {
      if (image.isConnected) $('#amend-error').textContent = '原页加载失败，请重新打开并核对原图。';
    }
  } catch (error) { alertText(error); }
}
$('#amend-form').addEventListener('submit', async event => {
  event.preventDefault();
  if ($('#amend-submit').disabled) return;
  const editing=state.amend;
  const {id, returnToFee, ...source} = editing;
  const button = $('#amend-submit'); button.disabled = true;
  const label = button.textContent; button.textContent = '正在核对原件与页图…';
  try {
    const field=$('#amend-field').value;
    const result=await post(Team.cases() + '/' + id + '/amend', {...source, field,
      quote:$('#amend-quote').value, value:$('#amend-value').value, region:$('#amend-region').value,
      reviewer:$('#amend-reviewer').value, note:$('#amend-note').value});
    if (state.amend!==editing || state.detail?.id!==id || !$('#amend-dialog').open) {
      if (state.detail?.id===id) await refresh();
      return;
    }
    $('#amend-dialog').close();
    if (returnToFee && returnToFee.actor===PaymentInspection.actor() && result.id===id && result.fact===returnToFee.target &&
        state.bundle?.sha256===returnToFee.basis)
      PaymentFieldHistory.remember({...returnToFee,field});
    else chooseRevision();
    await refresh();
  } catch (error) { if (state.amend===editing) $('#amend-error').textContent = error.message; }
  finally { if (state.amend===editing) {button.disabled = false; button.textContent=label;} }
});
$('#review-form').addEventListener('submit', async event => {
  event.preventDefault();
  const pending = state.review; if (!pending) return;
  const button = $('#submit-review'); if (button.disabled) return;
  const decision = event.currentTarget.elements.decision.value;
  if (!decision) return;
  if(decision==='return' && !pending.returnTarget && pending.returnPicker && !pending.returnPicker.ready) {
    pending.waitingForReturnItems=true;
    $('#review-error').textContent='请在补件事项读取后核对要发给提单人的内容。';
    $('#review-return-items summary')?.focus();return;
  }
  button.disabled = true;
  const choices=$('#review-decision').closest('fieldset'); choices.disabled=true;
  $('#review-return-items').inert=true;
  button.textContent = decision==='confirm' ? '正在核对原件与页图…' : '正在保存…';
  try {
    const visibility={};
    if (!$('#review-visibility').hidden)
      for (const input of $('#review-visibility').querySelectorAll('select')) if (input.value) visibility[input.dataset.reference]=input.value;
    const picker=pending.returnPicker;
    const target=pending.returnTarget || (picker?.selected.size ?
      {kind:'expense_items',basis:picker.basis,findings:picker.findings()}:null);
    await post(Team.cases() + '/' + pending.id + (pending.facts ? '/attest' : '/signoff'), {rev: pending.rev,
      reviewer: $('#reviewer').value, note: $('#review-note').value, decision,
      facts: pending.facts,...(decision==='return' && target?{return_target:target}:{}),
      ...(Object.keys(visibility).length?{reference_visibility:visibility}:{})});
    if (pending===state.review) {
      $('#review-dialog').close();
      if (pending.facts) $('#page-dialog').close();
      chooseRevision(); await refresh();
    }
  } catch (error) {
    if (pending!==state.review) return;
    const message = $('#review-error');
    if (error.paymentSource) {
      showPaymentSourceError(message,error);
      return;
    }
    if (error.invoiceHistory || error.incompleteNumbers) {
      const approve=$('#review-decision input[value=approve]');
      approve.checked=false; approve.disabled=true;
      updateReviewDecision();
      showInvoiceReviewConflict(message,error);
      message.append(action('保留 R'+pending.rev+' 并重新审核',async e=>{
        const rerun = e.currentTarget; rerun.disabled = true;
        try {
          await post(Team.cases()+'/'+pending.id+'/rerun',{rev:pending.rev});
          $('#review-dialog').close(); chooseRevision(); state.tab='report'; await refresh();
        } catch (problem) { message.append(el('p',problem.message)); rerun.disabled=false; }
      }));
      return;
    }
    message.textContent = error.message;
    if (error.status === 409) message.append(' ',action('查看最新执行记录',async()=>{
      $('#review-dialog').close();
      if (pending.facts) $('#page-dialog').close();
      chooseRevision(); state.tab='activity'; await refresh();
    },'text-button'));
  }
  finally {
    if (pending===state.review) { button.disabled=false; choices.disabled=false; $('#review-return-items').inert=false; updateReviewDecision(); }
  }
});
$('#supplement-fields').addEventListener('input',()=>{state.key=null; renderIntakeLimits();});
$('#supplement-fields').addEventListener('change',()=>{state.key=null;});
const fileInput = $('#upload-files');
const canEditFileList = typeof DataTransfer === 'function';
let pendingFiles = [];
function fileSize(bytes) {
  if (!bytes) return '0 KiB';
  if (bytes<1024**2) return Math.ceil(bytes/1024)+' KiB';
  return (bytes/1024**2).toLocaleString('zh-CN',{maximumFractionDigits:2})+' MiB';
}
function fileProblem(file) {
  if (!file.size) return '空文件';
  if (file.size>16*1024**2) return '超过 16 MiB';
  const extension=file.name.match(/\.[^.]+$/)?.[0].toLowerCase();
  if (!fileInput.accept.split(',').includes(extension)) return '不支持此格式';
  if(PaymentMail.isMail(file)) return PaymentMail.preview(file).error || '';
  return '';
}
function renderIntakeLimits() {
  PaymentAttachmentForm.refresh();
  const retained=[...$('#retain-files').querySelectorAll('input:checked')];
  PaymentReturnPoints.refreshFiles(retained,pendingFiles);
  const retainedIds=new Set(retained.map(f=>f.value));
  const envelopes=new Map((state.intakeParent?.documents || []).filter(d=>retainedIds.has(d.id) && d.mail_source)
    .map(d=>[d.mail_source.sha256,d.mail_source.size]));
  let count=retained.length,bytes=retained.reduce((sum,f)=>sum+Number(f.dataset.bytes),0);
  for(const file of pendingFiles) {
    const mail=PaymentMail.isMail(file) && !fileProblem(file) && PaymentMail.preview(file).data;
    if(mail) {
      count+=mail.attachments.length;envelopes.set(mail.sha256,mail.size);
      bytes+=mail.attachments.reduce((total,a)=>total+a.size,0);
    } else {count++;bytes+=file.size;}
  }
  for(const size of envelopes.values()) bytes+=size;
  const error=count>12?'整案超过 12 份，请移除多余文件。':bytes>48*1024**2?'整案超过 48 MiB，请缩减资料。':
    pendingFiles.some(fileProblem)?'请处理清单中标出的问题文件。':'';
  const capacity=$('#intake-capacity');
  capacity.hidden=!count; capacity.dataset.invalid=String(Boolean(error));
  capacity.querySelector('progress').value=count;
  $('#intake-count').textContent='已选 '+count+' / 12 份'+(retained.length?'，含沿用 '+retained.length+' 份':'');
  $('#intake-size').textContent=fileSize(bytes)+' / 48 MiB'+(envelopes.size?'（含原始邮件）':'');
  $('#upload-error').textContent=error;
  return error;
}
function drawIntakeFiles(files) {
  pendingFiles=files;
  $('#chosen-files').replaceChildren(...files.map((file,index) => {
    const row = el('li');
    const problem=fileProblem(file);
    row.dataset.invalid=String(Boolean(problem));
    row.append(glyph('file-earmark-text'),el('span',file.name),el('small',problem || fileSize(file.size)));
    if (canEditFileList) {
      const remove = action('移除',() => {
        if ($('#submit-files').disabled) return;
        replaceFiles(files.filter((_,i)=>i!==index));
        const next = $('#chosen-files').children[index] || $('#chosen-files').lastElementChild;
        (next?.querySelector('button') || fileInput).focus();
      },'plain');
      remove.setAttribute('aria-label','移除 '+file.name);
      row.append(remove);
    }
    if(PaymentMail.isMail(file) && file.size && file.size<=16*1024**2 && fileInput.accept.includes('.eml')) {
      row.append(PaymentMail.intake(file,renderIntakeLimits));
    }
    return row;
  }));
  renderIntakeLimits();
}
function replaceFiles(files) {
  const selection = new DataTransfer();
  for (const file of files) selection.items.add(file);
  fileInput.files = selection.files;
  state.key=null; drawIntakeFiles(files);
}
fileInput.addEventListener('change', () => {
  // A second trip through the native picker replaces FileList. Keep earlier attachments in the case.
  if (canEditFileList) replaceFiles([...pendingFiles,...fileInput.files]);
  else { state.key=null; drawIntakeFiles([...fileInput.files]); }
});
if (canEditFileList) {
  const zone = fileInput.closest('label');
  $('#drop-hint').hidden = false;
  zone.addEventListener('dragover', event => {
    if (!Array.from(event.dataTransfer.types).includes('Files')) return;
    event.preventDefault(); event.dataTransfer.dropEffect = 'copy'; zone.classList.add('drag-over');
  });
  zone.addEventListener('dragleave', event => {
    if (!zone.contains(event.relatedTarget)) zone.classList.remove('drag-over');
  });
  zone.addEventListener('drop', event => {
    event.preventDefault(); zone.classList.remove('drag-over');
    if ($('#submit-files').disabled || !event.dataTransfer.files.length) return;
    replaceFiles([...fileInput.files,...event.dataTransfer.files]);
  });
}
$('#upload-title').addEventListener('input', () => { state.key = null; });
const scopeSelect=$('#upload-profile'), scopeGroup=$('#intake-scopes');
for (const option of scopeSelect.options) {
  const label=el('label','','intake-scope'), radio=el('input');
  radio.type='radio'; radio.name='intake-scope'; radio.value=option.value;
  radio.defaultChecked=option.defaultSelected || option.index===0;
  radio.addEventListener('change',()=>{
    if (radio.checked && !scopeSelect.disabled) {
      scopeSelect.value=radio.value;
      scopeSelect.dispatchEvent(new Event('change'));
    }
  });
  label.append(glyph(option.dataset.icon),box('scope-text',el('strong',option.text),el('small',option.dataset.scope)),radio);
  scopeGroup.append(label);
}
scopeSelect.parentElement.hidden=true;
scopeGroup.closest('fieldset').hidden=false;
scopeSelect.closest('.intake-fields').classList.add('with-scopes');
function profileChanged() {
  state.key = null;
  const payment=!$('#payment-entry').disabled;
  const paymentTypes=['.xlsx','.eml'];
  fileInput.accept=fileInput.accept.split(',').filter(x=>!paymentTypes.includes(x)).concat(payment?paymentTypes:[]).join(',');
  const fileTypesHost=$('#payment-file-types');
  if (fileTypesHost) {
    fileTypesHost.dataset.formatPreset=payment?'payment':'standard';
    window.InfoTip?.renderFormats?.(fileTypesHost,payment?'payment':'standard');
  }
  scopeGroup.closest('fieldset').disabled=scopeSelect.disabled;
  for (const radio of scopeGroup.querySelectorAll('input')) radio.checked=radio.value===scopeSelect.value;
  $('#profile-note').textContent = IntakeProfiles.find(p=>p.id===scopeSelect.value)?.note || '';
}
$('#upload-profile').addEventListener('change', profileChanged);
$('#upload-form').addEventListener('submit', async event => {
  event.preventDefault();
  const actor=Team.paymentActor(),route=location.hash;
  const current=()=>actor===Team.paymentActor() && route===location.hash;
  const files = [...$('#upload-files').files]; const data = new FormData();
  data.append('title', $('#upload-title').value);
  const payment=!$('#payment-entry').disabled;
  data.append('profile', payment?PaymentApplication.profile:$('#upload-profile').value);
  const instruction=payment?PaymentApplication.read():null;
  if (!Team.current && $('#upload-submitter').value.trim()) data.append('submitter_name',$('#upload-submitter').value.trim());
  if ($('#upload-department').value.trim()) data.append('submitter_department',$('#upload-department').value.trim());
  const button = $('#submit-files'); button.disabled = true; button.textContent = '正在提交…';
  const form=event.currentTarget;form.inert=true;
  try {
    const parent = state.intakeParent;
    const retained = parent ? [...$('#retain-files').querySelectorAll('input:checked')] : [];
    if (!(files.length+retained.length)) throw new Error('请选择沿用原件或添加资料。');
    await Promise.all(files.filter(f=>PaymentMail.isMail(f) && !fileProblem(f)).map(f=>PaymentMail.preview(f).ready));
    if(!current()) return;
    const problem = renderIntakeLimits();
    if (problem) throw new Error(problem);
    if(instruction) {
      const uses=await PaymentAttachmentForm.read();
      if(!current()) return;
      if(uses.length || parent) instruction.attachment_uses=uses;
      const links=parent && ReturnAllocationForm.read(parent);
      if(links) instruction.allocation_links=links;
      data.append('payment_request',JSON.stringify(instruction));
    }
    const url=parent?Team.cases()+'/'+parent.id+'/supplements':Desk.tenantPath('payment-requests');
    const key=state.key ||= crypto.randomUUID();
    for (const file of files) data.append('files', file);
    if (parent) {
      data.append('rev',String(parent.rev)); data.append('note',$('#supplement-note').value);
      for (const input of retained) data.append('retain',input.value);
      const replies=await PaymentReturnPoints.replies(retained,pendingFiles);
      if(replies.length) data.append('point_replies',JSON.stringify(replies));
    }
    if(!current()) return;
    const {id} = await api(url, {method:'POST', headers:{'Idempotency-Key':key}, body:data});
    if(!current()) return;
    $('#upload-dialog').close(); resetIntake(); location.hash = Team.hash('case/' + id);
  } catch (error) { if(current()) $('#upload-error').textContent = error.message; }
  finally { form.inert=false;button.disabled = false; button.textContent = '提交并开始审核'; }
});
for (const button of document.querySelectorAll('[data-close]')) button.addEventListener('click', () => button.closest('dialog').close());
Desk.bind();
ContractReviews.bind();
PaymentAttachmentForm.bind();
PaymentApplication.bind();
PaymentReviewLog.bind();
new ResizeObserver(([header])=>{
  document.documentElement.style.setProperty('--paper-header-height',header.borderBoxSize[0].blockSize+'px');
}).observe($('.bar'));
PeerReview.bind();
window.addEventListener('storage', event => {
  if (event.key==='fish-audit-account-change' && event.storageArea===localStorage && Team.route().id) location.reload();
});
$('#version').addEventListener('change', () => {
  chooseRevision(Number($('#version').value),state.tab==='activity'?'activity':null);
  refresh();
});
window.addEventListener('hashchange', () => {
  ContractReviews.clear();
  Reimbursements.clear();
  const route=Team.route(), keepChat=state.detail && route.page==='case/'+state.detail.id &&
    (Team.current?.id || null)===route.id && Number(route.params.get('rev') || state.detail.rev)===(state.bundle?.rev || 0);
  state.openedCitation=null; state.traceId=null; state.traceKey=null; state.bundle = null; state.detail = null; state.pinned = 0; state.tab = 'report';
  if ((Team.current?.id || null) !== Team.route().id) {
    Desk.reset(); state.key=null; state.cases=[]; $('#case-list').replaceChildren(); $('#team-panel').replaceChildren();
    resetIntake();
  }
  for (const dialog of document.querySelectorAll('dialog[open]')) if (!keepChat || dialog.id!=='payment-chat-drawer') dialog.close();
  clearCaseView(keepChat);
  refresh();
});
let checkingConnection = false;
async function checkConnection() {
  const connection=$('#connection');
  if (checkingConnection || connection.dataset.payment!=='true') return;
  checkingConnection = true;
  let problem='';
  try {
    const data = await api('/api/health');
    if (!data.audit.configured) problem='模型密钥待配置';
  } catch { problem='连接中断'; }
  connection.dataset.offline=String(Boolean(problem));
  connection.textContent=problem;
  connection.hidden=connection.dataset.payment!=='true' || !problem;
  checkingConnection = false;
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') {
    checkConnection();
    if (!document.querySelector('dialog[open]') && !Reimbursements.hasDraft()) refresh();
  }
});
window.addEventListener('online', () => {
  checkConnection();
  if (!document.querySelector('dialog[open]') && !Reimbursements.hasDraft()) refresh();
});
refresh();
