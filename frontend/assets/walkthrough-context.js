import {pointLabel} from './walkthrough-point.js';

const screens = {home:'产品首页',desk:'付款审核工作台',apply:'业务提单',case:'付款审核底稿',library:'证据检索',rules:'规则依据',team:'企业成员',account:'账号与登录',contracts:'合同台账',contract:'合同审核',reimbursements:'报销单'};
const sections = {main:'',sample:'采购底稿演示',payments:'分期案例',workflow:'采购付款案例',start:'新建付款申请'};
const deskQueues = {processing:'处理中',pending_review:'待复核',returned:'已驳回',approved:'已通过'};
const caseTabs = {report:'审核结论',evidence:'原件与引文',graph:'知识图谱',activity:'执行记录',reviewlog:'处理记录'};
const dialogs = {'page-dialog':'资料原页','sample-review':'演练原件','sample-compare':'原件对照','upload-dialog':'上传资料','contract-upload-dialog':'登记合同',
  'review-dialog':'人工验收','peer-dialog':'复核签收','finding-review-dialog':'检查处理','amend-dialog':'补录原文','case-preview':'任务速览',
  'quick-dialog':'查找操作与底稿','case-finder':'查找案例','checkpoint-dialog':'资料处理记录'};
const homeKeys = ['scene','slip','copy','edition','batch','record','pdf','carrier'];
const caseKeys = ['view','stage','instrument','receipt','ticket','call','agreement','acceptance','finding','fact','prior','entry','filing','part'];
const identifier = /^[a-zA-Z][a-zA-Z0-9_-]{0,95}$/;
const factID = /^d\d{2}\/p[1-9]\d*\/(?:[ft][1-9]\d*|h[a-f0-9]{12})$/;
function fileLabel(name) {
  if (!name || /[\p{C}\p{Z}]/u.test(name.replaceAll(' ',''))) return undefined;
  const chars=[...name];
  return chars.length<=96?name:chars.slice(0,65).join('')+'…'+chars.slice(-30).join('');
}
export function originalLine(context, bundle) {
  const ref=context.params?.fact || context.params?.preview, report=bundle?.report;
  if (context.expense && report?.case_id===context.case_id && bundle.rev===context.rev) {
    const source=PaymentExpenses.locate(bundle,context);
    return source?{file:source.doc.name,text:source.quote,expense:source.description}:null;
  }
  if (context.raw_ref?.startsWith('inspection-report-line/') && report?.case_id===context.case_id && bundle.rev===context.rev) {
    const source=SignaturePurposes.reportLines(report,context.doc,context.page).find(s=>s.ref===context.raw_ref && s.rawLine===context.line);
    return source?{file:graphIndex(report.graph).documents.get(context.doc).name,text:source.quote}:null;
  }
  if (context.anchor?.startsWith('signature-purpose-') && report?.case_id===context.case_id && bundle?.rev===context.rev) {
    const source=SignaturePurposes.locate(report,context.anchor);
    return source?{file:source.doc.name,text:source.row.reason,attribute:true}:null;
  }
  if ((!context.params?.preview && context.dialog!=='page-dialog') || !context.line || !factID.test(ref || '') ||
      !report || report.case_id!==context.case_id || bundle.rev!==context.rev) return null;
  const {facts,documents,nodes}=graphIndex(report.graph);
  const fact=facts.get(ref), file=documents.get(context.doc), page=nodes.get(context.doc+'/p'+context.page);
  const line=fact?.source_line;
  if (!file?.sha256 || !page?.sha256 || fact?.doc!==context.doc || fact.page!==context.page ||
      fact.source_sha256!==file.sha256 || fact.page_sha256!==page.sha256 || line?.number!==context.line ||
      !line.rects?.length || typeof line.text!=='string' || !line.text.trim()) return null;
  return {file:file.name,text:line.text};
}
function printedRef(context, ref) {
  const address=context.doc+'/p'+context.page+'/l'+context.line;
  return context.rev && ['expense-item/','delivery-scope/','fee-acceptance/','payment-roster/','inspection-use/','payment-approval/','payment-clock/','contract-approver/','approval-change/','installment-count/','measurement-note/','contract-signing-form/','measurement-number/','inspection-line/','inspection-report-line/','execution/','signer-date/','joint-clock/'].some(prefix=>ref===prefix+address);
}
function knownParams(search, keys) {
  const out = {};
  for (const key of keys) {
    const value = search.get(key);
    if (value && /^[A-Za-z0-9][A-Za-z0-9_/-]{0,79}$/.test(value)) out[key] = value;
  }
  return out;
}
export function captureContext(owner, element, pagePoint) {
  const context=capturePosition(owner,element,pagePoint);
  if(owner?.id==='receipt-mark-dialog' || element?.closest('#receipt-mark-dialog[open]')) {
    const mark=PaymentReceiptMarks.feedback();if(mark) return mark;
  }
  if(context.screen==='case' && !pagePoint) {
    const run=PaymentRun.feedback(owner,element);
    if(run) return run;
    const transcript=PaymentTranscript.feedback(owner,element);
    if(transcript) return transcript;
    const original=PaymentInvoiceReview.walkthrough(owner,element);
    if(original) return original;
  }
  const inspection=document.getElementById('chat-inspection');
  const history=element?.closest('#field-history-dialog[open]') || owner?.closest('#field-history-dialog[open]');
  if(context.screen==='case' && history?.dataset.historyFact && history.dataset.historyRev===String(context.rev) &&
      history.dataset.historyBasis===state.bundle?.sha256) {
    const fact=state.bundle.report.graph.facts.find(f=>f.id===history.dataset.historyFact);
    if(fact) return {screen:'case',case_id:context.case_id,rev:context.rev,field_history:fact.id,history_basis:history.dataset.historyBasis,
      ...(history.dataset.historyScope?{history_scope:history.dataset.historyScope}:{}),
      target:fileLabel('字段更正 · '+(fact.label || fact.field)+' · '+fact.name)};
  }
  const reportDialog=element?.closest('#quality-report-dialog[open]') || owner?.closest('#quality-report-dialog[open]');
  const report=reportDialog?.querySelector('article[data-payment-report]');
  if(context.screen==='case' && report && report.dataset.version===String(context.rev) && report.dataset.paymentReport===state.bundle?.sha256) {
    const top=reportDialog.querySelector('.quality-report-reader').getBoundingClientRect().top;
    const section=element?.closest('section') || [...report.querySelectorAll('section')].find(s=>s.getBoundingClientRect().bottom>top+25);
    const selected=report.dataset.reportSignoff && (element?.closest('.report-rule') ||
      (section?.id==='report-rules' && [...section.querySelectorAll('.report-rule[open]')].find(f=>f.getBoundingClientRect().bottom>top+25 && f.getBoundingClientRect().top<top+110)));
    const name=report.dataset.reportSignoff?'付款签收报告':'付款审核报告';
    return {screen:'case',case_id:context.case_id,rev:context.rev,quality_report:report.dataset.paymentReport,
      ...(report.dataset.reportSignoff?{report_signoff:report.dataset.reportSignoff}:{}),...(selected?{report_check:selected.dataset.rule}:{}),
      report_section:section?.id || 'report-outcome',target:name+' · '+(selected?.dataset.rule || section?.querySelector('h2')?.textContent || '整单结论')};
  }
  if (context.screen==='case' && context.rev && !pagePoint && state.bundle?.report.case_id===context.case_id && state.bundle.rev===context.rev) {
    const requirement=PaymentSupplementReview.feedback(state.bundle,owner,element);
    if(requirement) return {screen:'case',case_id:context.case_id,rev:context.rev,...requirement,target:fileLabel(requirement.target)};
  }
  if (context.screen==='case' && context.rev && inspection && !inspection.hidden) {
    const clicked=element?.closest('#chat-inspection a[data-other-finding]');
    const position=clicked?new URL(clicked.href).searchParams:Team.route().params;
    const check=position.get('recheck_finding'),opened=element?.closest('[data-chat-finding]');
    if(check && !pagePoint && (!owner || owner.id==='payment-chat-drawer') &&
       (clicked || opened?.dataset.chatFinding===check || !element && inspection.querySelector('[data-chat-finding="'+CSS.escape(check)+'"][open]')) &&
       state.bundle?.sha256===position.get('recheck_basis')) {
      const keys=['quality_tab','recheck_basis','recheck_finding','quality_fee','payrow'];
      return {screen:'case',case_id:context.case_id,rev:context.rev,...Object.fromEntries(keys.filter(k=>position.has(k)).map(k=>[k,position.get(k)])),
        target:fileLabel('补件复核 · '+check)};
    }
    const expanded=inspection.querySelectorAll('[data-chat-finding][open]');
    const selected=(!element?.closest('.finding-body') && element?.closest('#chat-inspection [data-chat-finding]')) ||
      (!element && owner?.id==='payment-chat-drawer' && expanded.length===1?expanded[0]:null);
    const finding=selected && state.bundle?.report.findings.find(f=>f.id===selected.dataset.chatFinding);
    if (finding) return {screen:'case',case_id:context.case_id,rev:context.rev,tab:'report',
      anchor:'qc-'+finding.id,target:fileLabel(finding.id+' · '+finding.title)};
    const tab=inspection.querySelector('[data-quality-tab][aria-selected=true]');
    if(tab && !inspection.querySelector('.inspection-source') &&
       (element?.closest('.quality-tabs,.quality-content,.quality-scope') || !element &&
        (owner?.id==='payment-chat-drawer' || !owner && Team.route().params.has('quality_tab')))) {
      const picker=inspection.querySelector('.quality-scope select'),key=picker?.value || '',row=PaymentRows.scope()?.key;
      const location={screen:'case',case_id:context.case_id,rev:context.rev,quality_tab:tab.dataset.qualityTab,
        target:fileLabel((picker?.selectedOptions[0]?.textContent || '整笔付款')+' · '+tab.querySelector('span').textContent)};
      if(row) location.payrow=row;
      if(key.startsWith('payment/expense/')) location.quality_fee=key;
      return location;
    }
  }
  const rowDialog=element?.closest('#payment-row-dialog[open]') || owner?.closest('#payment-row-dialog[open]');
  if (rowDialog && context.screen==='case' && context.rev && rowDialog.dataset.caseId===context.case_id &&
      rowDialog.dataset.revision===String(context.rev) && state.bundle?.payment_rows?.some(row=>row.key===rowDialog.dataset.payrow)) {
    return {screen:'case',case_id:context.case_id,rev:context.rev,tab:'report',payrow:rowDialog.dataset.payrow,
      anchor:'payment-row-proof',target:'付款行明细与依据'};
  }
  const desk=document.getElementById('payment-original')?.dataset;
  const field=element?.closest('#payment-information [data-page-fact]')?.dataset.pageFact;
  const file=element?.closest('[data-payment-file][aria-pressed=false]');
  const compact=context.rev && !context.dialog && (file?file.dataset.firstPage:
    field || (context.tab==='report' && desk?.reviewFact) || desk?.reviewPage);
  if (compact && (field || element?.closest('#payment-original') || !element && !owner && context.tab!=='evidence' && Team.route().params.get('preview')===compact)) {
    const [doc,page]=compact.split('/');
    context.params={preview:compact};context.doc=doc;context.page=Number(page.slice(1));
    const graph=graphIndex(state.bundle.report.graph),line=graph.facts.get(compact)?.source_line?.number;
    if (line) context.line=line;
    context.anchor='payment-original';context.target=fileLabel(graph.documents.get(doc).name);
  }
  if (context.tab==='evidence' && !context.dialog && (!element || element.closest('#attachment-preview')) &&
      (!owner || owner.closest('#attachment-preview'))) {
    const ref=document.getElementById('attachment-preview')?.dataset.preview;
    if (ref) {
      const [doc,p]=ref.split('/'), graph=graphIndex(state.bundle.report.graph);
      context.params={preview:ref};context.doc=doc;context.page=Number(p.slice(1));
      const line=graph.facts.get(ref)?.source_line?.number;
      if (line) context.line=line;
      context.target=fileLabel(graph.documents.get(doc).name);
      context.anchor=element?.closest('[id]')?.id || 'attachment-preview';
    }
  }
  const sheet=document.getElementById('payment-sheet')?.dataset;
  if (context.screen==='case' && context.rev && sheet?.caseId===context.case_id &&
      sheet.revision===String(context.rev) && sheet.payrow && Team.route().params.get('payrow')===sheet.payrow) {
    const scope=PaymentRows.scope(), params=context.params;
    if (scope && (!context.doc || scope.pages.get(context.doc)?.has(context.page)) &&
        (!factID.test(params?.preview || '') || scope.refs.has(params.preview)) &&
        (!params?.fact || scope.refs.has(params.fact)) && (!params?.finding || scope.checks.has(params.finding)))
      context.payrow=sheet.payrow;
  }
  return context;
}
function capturePosition(owner, element, pagePoint) {
  let context;
  if (location.pathname === '/') {
    const near = element || document.elementFromPoint(Math.floor(innerWidth / 2), Math.floor(innerHeight * .4));
    const fragment = location.hash.slice(1);
    const region = near?.closest('#workflow,#payments,#start,#sample,.hero');
    const section = region ? region.id || 'main' : Object.hasOwn(sections,fragment) ? fragment : 'main';
    context = {screen:'home', section};
    if (section === 'workflow') {
      context.params = knownParams(new URLSearchParams(location.search), homeKeys);
      const sample = document.querySelector('#workflow .workflow-demo > [role=tabpanel]:not([hidden]) .signing-sample-header select');
      const slip = document.getElementById('release-example');
      const example = [sample,slip].filter(select=>select?.getClientRects().length).map(select=>select.selectedOptions[0]?.textContent).filter(Boolean).join(' · ');
      if (example) context.example=example;
    }
  } else {
    const route = Team.route();
    const screen = ['case','desk','apply','library','rules','team','account','contracts','contract','reimbursements'].find(id => !document.getElementById(id).hidden) || 'desk';
    context = {screen};
    if(route.employee && ['desk','case','apply'].includes(screen)) context.my_payments='1';
    if (screen==='reimbursements') {
      const claim=Reimbursements.route(route.page);
      context.portal=claim.portal;
      if (claim.id==='new') context.form='new';
      else if (claim.id) context.claim_id=claim.id;
      if (claim.edit) context.form='edit';
      const snapshot=document.getElementById('reimbursements').dataset;
      if (snapshot.claim===claim.id && snapshot.version) context.version=snapshot.version;
      const selected=document.querySelector('.claim-line-tabs [aria-selected=true]');
      if (selected) context.row=String([...selected.parentElement.children].indexOf(selected)+1);
      const source=document.querySelector('.claim-original [aria-pressed=true]')?.dataset.ref;
      if (source) context.source=source;
      const member=document.querySelector('.package-reader[data-part]')?.dataset;
      if(source && member?.source===source) {
        context.part=member.part;
        if(member.bodyLine) context.body_line=member.bodyLine;
      }
      const workbook=document.querySelector('.sheet-reader[data-sheet][data-cell]')?.dataset;
      if(source && workbook?.source===source) {context.sheet=workbook.sheet;context.cell=workbook.cell;}
      const visual=document.querySelector('.visual-reader[data-page][data-page-sha256]')?.dataset;
      if(source && visual?.source===source) {
        context.page=visual.page;context.page_sha256=visual.pageSha256;
        if(visual.region) context.region=visual.region;
        if(visual.officeKind) context.office_kind=visual.officeKind;
        if(visual.slideVisibility) context.slide_visibility=visual.slideVisibility;
      }
      if (route.params.has('stage')) context.stage=route.params.get('stage');
    }
    if (screen==='contract') context.contract_id=route.page.split('/')[1];
    if (screen==='contracts' && owner?.id==='contract-upload-dialog') context.dialog=owner.id;
    if (screen==='desk' && document.getElementById('desk-object').value==='legacy') context.object='legacy';
    if (screen==='desk' && Object.hasOwn(deskQueues,state.filter)) context.queue=state.filter;
    if (screen==='desk') {
      if (route.page==='my-payments') context.my_payments='1';
      if (Desk.order!=='updated') context.sort=Desk.order;
      for (const key of ['dir','time','q','title','profile','verdict']) {
        if (route.params.get(key)) context[key]=route.params.get(key);
      }
      Object.assign(context,Desk.dateRange);
      if (Desk.page>1) context.ledger_page=String(Desk.page);
      if (owner?.id==='case-preview' && /^[a-f0-9]{32}$/.test(owner.dataset.caseId)) context.case_id=owner.dataset.caseId;
    }
    if (screen==='apply' || screen==='desk' && owner?.id==='upload-dialog') {
      const profile=IntakeProfiles.find(p=>p.id===document.getElementById('upload-profile').value);
      if (profile) context.intake=profile.key;
    }
    if (screen === 'case') {
      const cid = /^case\/([a-f0-9]{32})$/.exec(route.page)?.[1];
      if (!cid || state.detail?.id !== cid) return {screen:'desk'};
      context.case_id = cid;
      if (state.bundle?.report.case_id === cid) {
        context.rev = state.bundle.rev;
        context.tab = state.tab==='trace'?'report':state.tab;
        const attachment = element?.closest('[data-attachment-fact]');
        if (attachment && state.tab==='evidence') {
          const graph=graphIndex(state.bundle.report.graph), fact=graph.facts.get(attachment.dataset.attachmentFact);
          if (fact && factID.test(fact.id)) {
            const source={screen:'case',case_id:cid,rev:context.rev,tab:'evidence',dialog:'page-dialog',
              doc:fact.doc,page:fact.page,params:{fact:fact.id},target:fileLabel(graph.documents.get(fact.doc)?.name)};
            if (fact.source_line?.number>0) source.line=fact.source_line.number;
            return source;
          }
        }
        context.params = knownParams(route.params, caseKeys);
        const view=context.params.view;
        const viewTab=view==='entities'?'graph':['execution','replay'].includes(view)?'activity':'report';
        if (context.params.fact || (view && viewTab!==state.tab) || (context.params.finding && state.traceId!==context.params.finding)) context.params={};
        const finding = element?.closest('[data-finding]')?.dataset.finding;
        if (finding && /^[A-Z]\d{2}-[1-9]\d*$/.test(finding)) context.params = {finding};
        let limits=element?.closest('[data-limit-finding]');
        if (!element && !owner && state.tab==='report') {
          const center=document.elementFromPoint(Math.floor(innerWidth/2),Math.floor(innerHeight*.4));
          limits=center?.closest('[data-limit-finding]');
          if (!limits && view==='acceptance-limits') {
            const card=document.querySelector('[data-limit-finding]'), rect=card?.getBoundingClientRect();
            if (rect?.height && rect.top<innerHeight && rect.bottom>0) limits=card;
          }
        }
        if (limits && limits.dataset.caseId===cid && limits.dataset.rev===String(context.rev)) {
          context.params={view:'acceptance-limits'};
          if (!element) {context.anchor=limits.id;context.target=limits.getAttribute('aria-label');}
        }
        const stage = element?.closest('.release-card')?.closest('[data-phase-finding]')?.dataset.phaseFinding;
        if (stage && /^H04-[1-9]\d*$/.test(stage)) context.params = {view:'payment-release',stage};
        const instrument=element?.closest('[data-release-set] [data-instrument]');
        if (instrument) context.params={view:'payment-release',stage:instrument.parentElement.dataset.releaseSet,instrument:instrument.dataset.instrument};
        const receiptSelector='[data-quality-finding],[data-retest-finding],[data-use-finding],#performance-index [data-form-finding],#performance-index [data-number-finding],#performance-index [data-serial-finding]';
        const receiptCard=element?.closest(receiptSelector+',[data-count-finding]') || (!element && owner?.id==='performance-index' &&
          (owner.querySelector(receiptSelector) || owner.querySelector('[data-count-finding]')));
        const certificate=element?.closest('.warranty-certificate')?.closest('[data-phase-finding]')?.dataset.phaseFinding;
        if (certificate) {
          const payment=element.closest('[data-warranty-payment]')?.dataset.warrantyPayment;
          context.params={view:'warranty-certificate',stage:/^H05-[1-9]\d*$/.test(payment || '')?payment:certificate};
        }
        const board=element ? element.closest('#board-decision') : view==='board-decision' ? document.getElementById('board-decision') : null;
        if (board?.dataset.boardFiling) context.params={view:'board-decision',filing:board.dataset.boardFiling,part:board.dataset.boardPart};
        else if (view==='board-decision' && document.getElementById('board-unavailable')) context.params={view:'board-decision'};
        const comparison=element?element.closest('#revision-comparison'):document.getElementById('revision-comparison');
        if (comparison && !comparison.hidden && comparison.dataset.entry)
          context.params={view:'revision-comparison',prior:comparison.dataset.prior,entry:comparison.dataset.entry};
        if (receiptCard) {
          const finding=receiptCard.dataset.countFinding || receiptCard.dataset.useFinding || receiptCard.dataset.qualityFinding || receiptCard.dataset.retestFinding || receiptCard.dataset.formFinding || receiptCard.dataset.numberFinding || receiptCard.dataset.serialFinding;
          context.params=finding.startsWith('H02-')?{view:'acceptance-checks'}:{view:'payment-checks',stage:finding};
          if (!element) {context.anchor=receiptCard.id;context.target=receiptCard.getAttribute('aria-label') || receiptCard.dataset.originalLabel;}
        }
        if (element?.closest('[data-form-finding^="H01-"]')) context.params={view:'contract-signing-form'};
        const mandate=element?element.closest('[data-mandate-payment]'):owner?.id==='performance-index' && owner.querySelector('[data-mandate-payment]');
        if (mandate?.dataset?.caseId===cid && mandate.dataset.rev===String(context.rev) && mandate.closest('#performance-index[open]'))
          context.params={view:'payment-checks',stage:mandate.dataset.mandatePayment};
        const bankCard=!element && owner?.matches('#performance-index[open]') && owner.querySelector('[data-bank-party]');
        if (bankCard?.dataset?.caseId===cid && bankCard.dataset.rev===String(context.rev) &&
            owner.querySelector('.scope-check[aria-pressed=true]')?.dataset.check===bankCard.dataset.finding)
          context.params={view:'payment-checks',stage:bankCard.dataset.finding};
        const activeProof=element?element.closest('#payment-proof'):owner?null:
          (view==='payment-proof'?document.getElementById('payment-proof'):document.getElementById('walk-launch')?.closest('#payment-proof'));
        if (activeProof?.dataset.caseId===cid && activeProof.dataset.rev===String(context.rev) &&
            activeProof.dataset.outOfStage==='false' && activeProof.getClientRects().length && /^H05-[1-9]\d*$/.test(activeProof.dataset.selected)) {
          context.params={view:'payment-proof',receipt:activeProof.dataset.selected};
        }
        const currentTiming=view==='signer-timing' || document.getElementById('walk-launch')?.closest('.signer-mobile-tools');
        const timeline=element?element.closest('#signer-timing'):!owner?document.getElementById('signer-timing'):null;
        if (timeline?.dataset.caseId===cid && timeline.dataset.rev===String(context.rev) &&
            timeline.dataset.outOfStage!=='true' && timeline.getClientRects().length && /^H05-[1-9]\d*$/u.test(timeline.dataset.findingKey)) {
          if (!element) {
            const selected=timeline.querySelector('.signer-event[data-walk-selected][aria-pressed=true]');
            const bounds=selected?.getBoundingClientRect();
            if (bounds?.height && bounds.bottom>0 && bounds.top<innerHeight) element=selected;
          }
          if (element || currentTiming) context.params={view:'signer-timing',receipt:timeline.dataset.findingKey};
        }
        const proof=element?.closest('[data-proof-target]');
        if (proof) {
          const link=document.getElementById(proof.dataset.proofTarget);
          const pin=/^(stage-)?proof-(H05-[1-9]\d*)-/.exec(link?.id || '');
          const place=pin?.[1]?link:link?.closest('#payment-proof[data-out-of-stage="false"]');
          if (place?.dataset.caseId===cid && place.dataset.rev===String(context.rev) &&
              (pin?.[1]?link.closest('#performance-index[open]'):place.dataset.selected===pin?.[2])) {
            context.params=pin[1]?{view:'payment-checks',stage:pin[2]}:{view:'payment-proof',receipt:pin[2]};
            context.anchor=link.id;
          }
        }
      }
      if (owner?.id === 'page-dialog') {
        const page = document.querySelector('#page-content .page-view');
        if (page?.dataset.doc && +page.dataset.page > 0) {
          context.doc = page.dataset.doc; context.page = +page.dataset.page;
          delete context.params;
          const files=context.rev?state.bundle.report.graph.documents:state.detail.documents;
          const name=fileLabel(files?.find(file=>file.id===context.doc)?.name);
          if (!element && name) context.target=name;
          if (pagePoint) context.page_point=pagePoint;
          const row=pagePoint ? null : element?.closest('.evidence-row') || owner.querySelector('.evidence-row.located');
          const cited=row?.dataset.fact;
          const fact=context.rev && factID.test(cited || '') && graphIndex(state.bundle.report.graph).facts.get(cited);
          if (fact && fact.doc===context.doc && fact.page===context.page) {
            context.params={fact:cited};
            if (fact.source_line?.number>0) context.line=fact.source_line.number;
            const card=element ? element.closest('[data-party-reading]') : row.querySelector('[data-party-reading]');
            const proof=card && PartyReadings.bind(state.bundle.report,card.dataset.partyReading);
            if (proof?.model.id===cited && card.dataset.rev===String(context.rev) && card.dataset.caseId===context.case_id) {
              context.line=proof.row.line; context.anchor=card.id; context.target=card.dataset.originalLabel;
            }
          } else if (+row?.dataset.gapLine>0) {
            context.line=+row.dataset.gapLine;
            const raw=row.dataset.sourceRef;
            if (printedRef(context,raw) && (!/^(signer-date|joint-clock)\//u.test(raw) || SignerEvidence.citedRow(state.bundle.report,raw))) context.raw_ref=raw;
            if (/^(?:expense-item|delivery-scope|fee-acceptance|payment-roster)\//u.test(context.raw_ref || '')) {
              context.payrow=row.dataset.payrow;context.expense=row.dataset.expense;
              if (row.dataset.expenseRule) context.expense_rule=row.dataset.expenseRule;
            }
          }
        }
      }
    }
  }
  const bankSource=element?.closest('[data-bank-role-source]');
  const editionField=element?.closest('[data-edition-field]'), sealGroup=element?.closest('.edition-seal-notice[data-seal-side]');
  const edition=(editionField || sealGroup)?.closest('[data-edition-finding]') ||
    (!element && owner?.matches('#performance-index[open]') && owner.querySelector('.payment-edition-card'));
  if (edition?.isConnected && context.tab==='report' && edition.dataset.caseId===context.case_id &&
      edition.dataset.rev===String(context.rev) && state.bundle?.rev===context.rev && state.bundle.report.case_id===context.case_id) {
    const report=state.bundle.report, finding=report.findings.find(f=>f.id===edition.dataset.editionFinding);
    const proof=PaymentEditionReview.bind(report,finding), source=proof?.sources[editionField?.dataset.editionField];
    if (source && editionField.dataset.source===source.fact.id) {
      return {screen:'case',case_id:report.case_id,rev:context.rev,tab:'report',dialog:'page-dialog',doc:source.fact.doc,
        page:source.fact.page,line:source.line,params:{fact:source.fact.id},target:source.doc.name};
    }
    if (!editionField && sealGroup && proof?.c.seal_notices?.some(n=>n.side===sealGroup.dataset.sealSide) &&
        sealGroup.id==='amendment-seal-'+finding.id+'-'+sealGroup.dataset.sealSide && edition.closest('#performance-index[open]')) {
      const party=sealGroup.dataset.sealSide==='buyer'?'甲方':'乙方', draft=element.closest('[data-edition-draft]');
      return {screen:'case',case_id:report.case_id,rev:context.rev,tab:'report',params:{view:'payment-checks',stage:finding.id},
        anchor:sealGroup.id,target:party+'签章'+(draft?' · 起草补件意见':'核对栏')};
    }
    if (proof && edition.closest('#performance-index[open]')) context.params={view:'payment-checks',stage:finding.id};
  }
  const control=element?.closest('[data-inspection-basis],[data-inspection-line]');
  const panel=control?.closest('#performance-index[open] .purpose-report,#performance-index[open] .report-payment-chronology,#performance-index[open] .report-signer-comparison,.findings-queue .queue-sources');
  if (panel?.isConnected && context.tab==='report' && panel.dataset.rev===String(context.rev) && panel.dataset.caseId===context.case_id &&
      state.bundle?.rev===context.rev && state.bundle.report.case_id===context.case_id) {
    const report=state.bundle.report, index=graphIndex(report.graph), id=control.dataset.inspectionBasis, raw=control.dataset.inspectionLine;
    let source, basis;
    if (panel.classList.contains('queue-sources')) {
      const finding=report.findings.find(f=>f.id===panel.dataset.priorityFinding);
      const proof=SignaturePurposes.priorityComparison(report,finding);
      if (proof && proof.id===panel.dataset.purpose) {
        if (proof.basis.fact===id) basis=proof.basis;
        if (proof.source.ref===raw && proof.source.doc===control.dataset.doc) source=proof.source;
      }
    } else if (panel.classList.contains('report-signer-comparison')) {
      const purpose=SignaturePurposes.locate(report,panel.dataset.purposeAnchor),ref=purpose?.row.report_reference;
      const {mandateField,finalMandateField}=control.dataset;
      const role=mandateField?'receipt':finalMandateField?'acceptance':control.closest('tr')?.dataset.signerRole;
      const name=ref && ReportSignerReview.bind(report,purpose.finding,ref)?.find(r=>r.role===role);
      if (name) {
        const grantSource=mandateField?name.mandate?.sources?.[mandateField]:name.terminalLimit?.sources?.[finalMandateField];
        basis=grantSource?.fact===id && id?grantSource:[name.clause,name.actual].find(s=>id && s.fact===id);
        if (raw && name.actual.ref===raw && name.actual.doc===control.dataset.doc) source=name.actual;
      }
    } else if (panel.classList.contains('report-payment-chronology')) {
      const purpose=SignaturePurposes.locate(report,panel.dataset.purposeAnchor), ref=purpose?.row.report_reference;
      const dated=ref && SignaturePurposes.dateComparison(report,purpose.finding,ref);
      if (dated) {
        basis=[dated.paid,dated.clause].find(line=>line.fact===id);
        if (raw===dated.check.report_ref && control.dataset.doc===dated.candidate.doc)
          source=SignaturePurposes.reportLines(report,dated.candidate.doc,1).find(s=>s.ref===raw);
        if (dated.receipt?.source.ref===raw && dated.receipt?.file.id===control.dataset.doc && raw)
          source=dated.receipt.source;
      }
    } else {
      const mark=panel.closest('.signature-purpose')?.querySelector('summary');
      const proof=SignaturePurposes.locate(report,mark?.id), ref=proof?.row.report_reference;
      if (id && ref) {
        const paid=SignaturePurposes.paymentDate(report,proof.finding,ref);
        basis=paid?.fact===id?paid:Object.values(ref.coverage?.basis || {}).find(line=>line.fact===id);
      }
      if (raw && ref && [...ref.candidates,...(ref.other_reports || [])].some(c=>c.doc===control.dataset.doc))
        source=SignaturePurposes.reportLines(report,control.dataset.doc,1).find(s=>s.ref===raw);
    }
    const fact=basis && index.facts.get(basis.fact), file=fact && index.documents.get(fact.doc);
    if (file) {
      return {screen:'case',case_id:report.case_id,rev:context.rev,tab:'report',dialog:'page-dialog',doc:fact.doc,page:fact.page,
        line:basis.line,params:{fact:fact.id},target:fileLabel(file.name)};
    }
    if (source) return {screen:'case',case_id:report.case_id,rev:context.rev,tab:'report',dialog:'page-dialog',
      doc:source.doc,page:source.page,line:source.rawLine,raw_ref:source.ref,target:fileLabel(index.documents.get(source.doc).name)};
  }
  const purpose=element?.closest('#performance-index[open] [data-signature-purpose]');
  if (purpose && purpose.dataset.caseId===context.case_id && purpose.dataset.rev===String(context.rev) && state.bundle?.rev===context.rev) {
    const source=SignaturePurposes.locate(state.bundle.report,purpose.id);
    if (source) {
      const attribute=(source.row.coverage?'修订 '+source.row.revision+' ':'')+'签名属性';
      return {screen:'case',case_id:context.case_id,rev:context.rev,tab:'report',anchor:purpose.id,
        params:SignaturePurposes.params(source.finding),target:fileLabel(source.doc.name+' · '+attribute) || attribute};
    }
  }
  if (bankSource && context.rev && context.case_id===state.bundle?.report.case_id) {
    const selected=ReceiptParties.selection(bankSource,state.bundle.report,context.rev);
    if (selected) return {screen:'case',case_id:context.case_id,rev:context.rev,tab:'report',dialog:'page-dialog',
      doc:selected.fact.doc,page:selected.fact.page,line:selected.line,params:{fact:selected.fact.id},target:fileLabel(selected.doc.name)};
  }
  if (Object.hasOwn(dialogs, owner?.id)) context.dialog = owner.id;
  if (context.expense && context.dialog==='page-dialog') {
    context.target=fileLabel(state.bundle.report.graph.documents.find(file=>file.id===context.doc)?.name);
    return context;
  }
  if (owner?.id==='checkpoint-dialog') { context.anchor='checkpoint-title'; delete context.params; }
  if (element) {
    const fieldLabel=element.labels?.[0]?.cloneNode(true);
    fieldLabel?.querySelectorAll('input,select,textarea').forEach(control=>control.remove());
    const item=element.closest('.release-instrument'), file=item?.querySelector('.release-instrument-name')?.textContent;
    const control=element.closest('.release-decision-line') ? '放行决定' : element.closest('.release-compare-field')?.querySelector('small')?.textContent;
    const note=element.closest('[data-warranty-note]');
    const boardNote=element.closest('[data-board-note]');
    const boardFile=boardNote?.closest('#board-decision')?.querySelector('.warranty-file')?.textContent;
    const boardRow=element.closest('[data-board-row]');
    const date=element.closest('.warranty-date-source'), order=element.closest('[data-warranty-order]');
    const sourceLabel = element.closest('[data-original-label]')?.dataset.originalLabel ||
      (element.closest('.quality-order') ? '两单日期 · '+element.closest('.quality-order').textContent : null) ||
      (element.id==='board-unavailable' ? element.textContent :
      boardRow ? [boardRow.querySelector('small').textContent,boardRow.querySelector('button').textContent].join(' · ') :
      boardNote ? [boardFile,'原批注',boardNote.querySelector('button')?.textContent].filter(Boolean).join(' · ') :
      date ? ['small','time','.warranty-date-place span'].map(s=>date.querySelector(s).textContent).join(' · ') :
      order ? '两单日期 · '+order.textContent : note?'期满确认单批注'+(note.querySelector('button')?' · '+note.querySelector('button').textContent:''):
      file && control ? file+' · '+control : element.closest('.source-plane,#sample-review canvas') ? '原件页图' :
      element.closest('.evidence-row,.sample-records [data-ref]') ? '证据引文' :
      element.closest('.release-entry')?.querySelector('small')?.textContent);
    const text = sourceLabel || element.dataset.caseField || element.getAttribute('aria-label') || fieldLabel?.textContent ||
      (element.matches('button,a,summary,label,h1,h2,h3,h4,[role=tab]') && element.textContent) || element.title;
    const label = text && text.replace(/\s+/g,' ').trim();
    const side=element.closest('#revision-comparison .revision-side')?.querySelector('h3')?.textContent;
    const target=label && (side?side+' · '+label:label);
    context.target = target && target.length <= 96 ? target : '所选位置';
    const precisionSource=element.closest('.quality-payment .quality-draft')?.getAttribute('aria-describedby');
    const named = precisionSource ? document.getElementById(precisionSource) : element.closest('[id]');
    if (!element.closest('[data-proof-target]') && named && identifier.test(named.id) && !['content','case-panel','main'].includes(named.id)) context.anchor = named.id;
  }
  return context;
}
export function describeContext(c) {
  if(c.recheck_return) return '补件 R'+c.rev+' · '+(c.target || '原退回 '+c.recheck_return+' · '+c.recheck_origin);
  if(c.transcript_doc) return 'R'+c.rev+' · '+(c.target || c.transcript_doc+' 第 '+c.transcript_page+' 页文字稿')+
    (c.transcript_at?.startsWith('l')?' · 原文第 '+c.transcript_at.slice(1)+' 行':c.transcript_at?.startsWith('c')?' · 人工更正':c.transcript_at?' · 模型初读':'');
  if(c.receipt_mark) return '验收选区 · 收款行 '+c.payrow+' · 费用 '+c.receipt_fee.split('/').at(-1)+' · R'+c.rev;
  if(c.invoice_finding) return 'R'+c.rev+' · 收款行 '+c.invoice_fee.split('/')[2]+' · 费用 '+c.invoice_fee.split('/')[3]+' · '+c.invoice_finding+' · '+(c.target || '票号原行');
  const screen = c.screen==='case' ? screens.case+' '+c.case_id.slice(0,8) : screens[c.screen];
  const edition=c.params?.view==='revision-comparison' ? '履约对照 R'+c.params.prior+' / R'+c.rev : c.rev && 'R'+c.rev;
  const board=c.params?.view==='board-decision' && ({decision:'董事会决议原文',signing:'董事会签发版本',payments:'董事会决议关联期款'}[c.params.part] || '董事会审批原件');
  const register=c.raw_ref?.startsWith('inspection-report-line/')?'报告核对原行':c.raw_ref?.startsWith('inspection-line/')?'设备编号原行':
    c.anchor?.startsWith('serial-H') && (c.anchor.endsWith('-order')?'设备代用批准日期':'设备编号清单');
  const signing=register || (c.raw_ref?.startsWith('measurement-number/')?'验收数值原行':c.anchor?.startsWith('number-H02-')?'验收数值核对':c.raw_ref?.startsWith('contract-signing-form/') ? '合同签署原行' : c.anchor?.startsWith('form-H02-') ? '验收签署条件' : c.params?.view==='contract-signing-form' && '合同签署条件');
  const receipt=c.params?.view==='signer-timing' && c.params.receipt?'签认与付款时序 '+c.params.receipt:
    c.params?.view==='payment-proof' && c.params.receipt?'扣款凭证 '+c.params.receipt:
    c.params?.view==='payment-checks' && (c.anchor?.startsWith('stage-proof-')?'扣款凭证 '+c.params.stage:c.anchor?.startsWith('payment-approval-')?'付款审批单 '+c.params.stage:
    c.anchor?.startsWith('form-H04-')?'期款条件 '+c.params.stage:
    c.anchor?.startsWith('form-H05-')?'实付回单 '+c.params.stage:
    c.anchor?.startsWith('mandate-date-')?'签约授权 '+c.params.stage:
    c.anchor?.startsWith('contract-approver-')?'合同签批人 '+c.params.stage:
    c.anchor?.startsWith('installment-count-')?'合同分期总述 '+c.params.stage:
    c.anchor?.startsWith('payment-clock-')?'银行回单时刻 '+c.params.stage:
    c.anchor?.startsWith('inspection-use-')?'验收单付款用途 '+c.params.stage:
    c.anchor?.startsWith('retest-')?'复验回单核对 '+c.params.stage:
    c.anchor?.startsWith('quality-') && '验收款核对 '+c.params.stage);
  const limits=c.params?.view==='acceptance-limits' && '验收限值对照';
  const paymentRow=c.payrow && (/^[0-9]+$/.test(c.payrow)?'付款行 '+c.payrow:'付款凭证 '+c.payrow);
  const expense=c.expense?'费用 '+c.expense.split('/').at(-1):c.screen==='reimbursements' && c.row && '费用 '+c.row;
  const cell=c.sheet && c.cell && '工作表 '+c.sheet+' · '+c.cell;
  const member=c.part && '附件 #'+c.part+(c.body_line?' · 正文第 '+c.body_line+' 行':'');
  const officePage=c.office_kind==='slides'?'第 '+c.page+' 张幻灯片':c.office_kind==='word'?'Word 排版 · 第 '+c.page+' 页':'凭证第 '+c.page+' 页';
  const visual=c.screen==='reimbursements' && c.page && [officePage,c.slide_visibility==='hidden' && '隐藏幻灯片',
    c.region && (c.office_kind?'框选原文':'框选票据')].filter(Boolean).join(' · ');
  return [screen, deskQueues[c.queue], c.example || sections[c.section], edition, paymentRow, expense, c.expense_rule, member, cell, visual, caseTabs[c.tab], board, receipt, signing, limits, dialogs[c.dialog],
    c.doc && (c.doc+' · 第 '+c.page+' 页'), c.line && '第 '+c.line+' 行', c.target, c.page_point && pointLabel(c.page_point)].filter(Boolean).join(' › ');
}
export function returnUrl(c, workspace) {
  const route = new URLSearchParams();
  if (c.anchor && identifier.test(c.anchor)) route.set('walkat',c.anchor);
  if (c.screen === 'home') {
    for (const [key,value] of Object.entries(knownParams(new URLSearchParams(c.params),homeKeys))) route.set(key,value);
    const search = route.toString();
    return '/' + (search ? '?'+search : '') + (c.section && c.section !== 'main' ? '#'+c.section : '');
  }
  if (c.screen==='desk' && c.dialog==='upload-dialog' && ['contract','purchase','travel','payment'].includes(c.intake)) route.set('new',c.intake);
  const base = '/app'+(route.size?'?'+route:'')+'#' + (workspace ? 'w/'+workspace+'/' : c.my_payments==='1'?'employee/':'');
  if (c.screen==='contract') return base+'contract/'+c.contract_id;
  if (c.screen==='reimbursements') {
    const path=c.portal==='review'?'reimbursement-review':'reimbursements';
    const detail=c.claim_id?'/'+c.claim_id+(c.form==='edit'?'/edit':''):c.form==='new'?'/new':'';
    const params=new URLSearchParams();
    if (c.version) params.set('v',c.version);
    if (c.row) params.set('row',c.row);
    if (c.source) params.set('source',c.source);
    if (c.part) params.set('part',c.part);
    if (c.body_line) params.set('body_line',c.body_line);
    for(const key of ['page','page_sha256','region']) if(c[key]) params.set(key,c[key]);
    if (c.sheet && c.cell) {params.set('sheet',c.sheet);params.set('cell',c.cell);}
    if (c.stage) params.set('stage',c.stage);
    return base+path+detail+(params.size?'?'+params:'');
  }
  if (c.screen !== 'case') {
    const filters=new URLSearchParams();
    if (c.screen==='apply' && ['contract','purchase','travel','payment'].includes(c.intake)) filters.set('scope',c.intake);
    if (c.screen==='contracts' && c.dialog==='contract-upload-dialog') filters.set('new','1');
    if (c.screen==='desk' && Object.hasOwn(deskQueues,c.queue)) filters.set('queue',c.queue);
    if (c.screen==='desk' && c.object==='legacy') filters.set('object','legacy');
    if (c.screen==='desk') {
      for (const key of ['sort','dir','time','q','title','profile','verdict','from','to']) if (c[key]) filters.set(key,c[key]);
      if (c.ledger_page) filters.set('page',c.ledger_page);
      if (c.dialog==='case-preview' && c.case_id) filters.set('peek',c.case_id);
    }
    const employeeDesk=c.my_payments==='1' || workspace && typeof Team!=='undefined' && Team.current?.id===workspace && Team.current.role==='employee';
    const destination=c.screen==='desk' && employeeDesk?'my-payments':c.screen;
    return base+destination+(filters.size?'?'+filters:'');
  }
  if(c.run && c.run_event) return base+'case/'+c.case_id+'?'+PaymentRun.parameters(c.run,c.payrow,c.run_fee,c.run_event);
  const query = new URLSearchParams(knownParams(new URLSearchParams(c.params), [...caseKeys,'preview']));
  if (c.rev) query.set('rev', c.rev);
  if (c.rev && c.payrow) query.set('payrow',c.payrow);
  for(const key of ['receipt_mark','receipt_fee','receipt_finding','receipt_basis','quality_tab','quality_fee','recheck_basis','recheck_finding','recheck_return','recheck_origin','recheck_source','quality_report','report_section','report_signoff','report_check','field_history','history_basis','history_scope',
    'invoice_finding','invoice_fee','invoice_basis','invoice_tab','transcript_doc','transcript_page','transcript_basis','transcript_at']) if(c[key]) query.set(key,c[key]);
  if (c.expense) query.set('expense',c.expense);
  if (c.expense_rule) query.set('expense_rule',c.expense_rule);
  if (c.tab) query.set('walktab', c.tab);
  if (c.doc && !query.has('fact') && !query.has('preview')) {
    query.set('walkdoc', c.doc); query.set('walkpage', c.page);
    if (c.page_point) query.set('walkpoint',[c.page_point.x,c.page_point.y,c.page_point.page_sha256].join('.'));
    if (c.line) query.set('walkline', c.line);
    if (printedRef(c,c.raw_ref)) query.set('walkraw',c.raw_ref);
  }
  return base+'case/'+c.case_id+(query.size?'?'+query:'');
}
