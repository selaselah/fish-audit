const launcher = document.createElement('button');
launcher.type = 'button';
launcher.className = 'walk-launch';
launcher.id = 'walk-launch';
launcher.title = '记录产品走查意见';
launcher.setAttribute('aria-haspopup', 'dialog');
launcher.innerHTML = '<i class="ui-glyph ic-journal-text" aria-hidden="true"></i><span>提意见</span>';
const pageTools=document.getElementById('page-tools'), toolsToggle=document.getElementById('page-tools-toggle');
const defaultHost = document.getElementById('page-tools-feedback');
defaultHost.append(launcher);
const menuFeedback=launcher.cloneNode(true);
menuFeedback.removeAttribute('id');
const modalTools=document.createElement('div');
modalTools.className='modal-page-tools';
modalTools.setAttribute('role','group');
modalTools.setAttribute('aria-label','页面工具');
for (const control of [launcher,pageTools,modalTools]) control.dataset.walkthroughUi='';

const diagnostics=document.createElement('dl');
diagnostics.className='page-diagnostics';
diagnostics.setAttribute('aria-label','页面诊断');
diagnostics.innerHTML='<dt>当前窗口</dt><dd></dd><dt>视口尺寸</dt><dd></dd>';
pageTools.querySelector('.page-tools-list').prepend(diagnostics);
const [surfaceName,viewportSize]=diagnostics.querySelectorAll('dd');
function openMenu() {
  return [...document.querySelectorAll('.ledger-column[open],.mobile-menu[open]')].find(menu=>menu.getClientRects().length);
}
function refreshDiagnostics() {
  if (!pageTools.open || pageTools.parentElement!==modalTools) return;
  const panel=modalTools.closest('dialog') || openMenu() || document.getElementById('walk-rail');
  surfaceName.textContent=panel?.id || panel?.querySelector('summary')?.textContent.trim() || document.title;
  viewportSize.textContent=innerWidth+' × '+innerHeight;
}
pageTools.addEventListener('toggle',refreshDiagnostics);
addEventListener('resize',refreshDiagnostics);

export function updateToolsLabel() {
  const inGroup=pageTools.parentElement===modalTools;
  const picking=Boolean(launcher.dataset.picking);
  const label=inGroup?'Debug':picking?'取消点选':'页面工具';
  const caption=inGroup || picking?label:'•••';
  toolsToggle.setAttribute('aria-label',label);
  toolsToggle.title=inGroup?'查看页面诊断':label;
  const span=toolsToggle.querySelector('span');
  if (span.textContent!==caption) span.textContent=caption;
}

let owner;
export function feedbackOwner() { return owner || null; }
const openModals = [];
const narrow = matchMedia('(max-width:650px)');
const comparison = document.getElementById('revision-comparison');
const timingTools=document.createElement('div');
timingTools.className='signer-mobile-tools'; timingTools.hidden=true;
const openTiming=document.createElement('button'); openTiming.type='button';
timingTools.append(openTiming); document.body.append(timingTools);
let watchedProof,watchedTiming,timingAction;
openTiming.addEventListener('click',()=>timingAction?.click());
const panelVisibility = new IntersectionObserver(placeLauncher);
function visiblePanel(panel) {
  if (!panel || panel.dataset.outOfStage==='true' || panel.closest('.paper-procedure-details:not([open])')) return false;
  const r=panel.getBoundingClientRect();
  return r.height>0 && r.bottom>0 && r.top<innerHeight;
}
function placeLauncher() {
  for (let i=openModals.length-1;i>=0;i--) {
    if (!openModals[i].open || !openModals[i].isConnected) openModals.splice(i,1);
  }
  const surface = openModals.at(-1);
  const top = openModals.findLast(panel=>panel.id!=='walk-dialog');
  const bar = !top && narrow.matches && comparison && !comparison.closest('[hidden]') && comparison.querySelector('.revision-actions');
  const proof = narrow.matches ? document.getElementById('payment-proof') : null;
  const timing = narrow.matches ? document.getElementById('signer-timing') : null;
  if (proof!==watchedProof || timing!==watchedTiming) {
    panelVisibility.disconnect();
    if (proof) panelVisibility.observe(proof);
    if (timing) panelVisibility.observe(timing);
    watchedProof=proof; watchedTiming=timing;
  }
  const tools = !top && visiblePanel(proof) && proof.querySelector('.debit-controls');
  const inTiming = !top && !bar && !tools && visiblePanel(timing);
  timingTools.hidden=!inTiming;
  if (inTiming) {
    const schedule=timing.querySelector('.signer-body:not([hidden])');
    const name=schedule?.querySelector('.signer-event[aria-pressed=true] .signer-event-name')?.textContent;
    timingAction=schedule?schedule.querySelector('.signer-preview .signer-original'):timing.querySelector('.signer-view-switch button');
    openTiming.hidden=!timingAction;
    const label=schedule?(name || '当前记录')+'原件':'返回签认时序';
    if (openTiming.textContent!==label) openTiming.textContent=label;
  } else timingAction=null;
  const docked=document.body.classList.contains('walk-docked');
  const toolsParent=surface?.querySelector('[data-modal-tools-host],.preview-footer,.chat-bottom') || surface || ((docked || openMenu()) && document.body);
  if (toolsParent && modalTools.parentElement!==toolsParent) {
    pageTools.open=false;
    toolsParent.append(modalTools);
  }
  const menuParent=toolsParent?modalTools:document.body;
  if (pageTools.parentElement!==menuParent) {pageTools.open=false;menuParent.append(pageTools);}
  pageTools.hidden=false;
  const host=toolsParent?modalTools:bar || tools || (inTiming?timingTools:defaultHost);
  if (toolsParent || host===defaultHost) menuFeedback.remove();
  else if (!menuFeedback.isConnected) defaultHost.append(menuFeedback);
  if (host!==launcher.parentElement) host===modalTools?host.prepend(launcher):host.append(launcher);
  if (!toolsParent) modalTools.remove();
  updateToolsLabel();
  if (top===owner) return;
  owner = top;
  launcher.dispatchEvent(new Event('walkthrough-owner-change'));
}
function trackDialog(panel) {
  const i = openModals.indexOf(panel);
  if (i >= 0 && !panel.open) openModals.splice(i, 1);
  if (i < 0 && panel.open) openModals.push(panel);
  placeLauncher();
}
document.addEventListener('toggle', event => {
  const panel = event.target;
  if (panel.matches?.('.paper-procedure-details,.ledger-column,.mobile-menu')) {placeLauncher();return;}
  if (panel instanceof HTMLDialogElement) trackDialog(panel);
}, true);
for (const panel of document.querySelectorAll('dialog[open]')) openModals.push(panel);
// Modal siblings become inert immediately. Follow the top dialog before the next input event.
new MutationObserver(records=>{
  for (const {target} of records) if (target instanceof HTMLDialogElement) trackDialog(target);
}).observe(document.body,{subtree:true,attributes:true,attributeFilter:['open']});
new MutationObserver(placeLauncher).observe(document.body,{attributes:true,attributeFilter:['class']});
addEventListener('payment-chat-visibility',placeLauncher);
placeLauncher();
// Navigation can remove an open workpaper dialog without dispatching its close or toggle event.
const placement = new MutationObserver(records => {
  if (!pageTools.isConnected || !launcher.isConnected || owner && !owner.isConnected ||
      records.some(r=>r.target.id==='desk' && r.attributeName==='hidden') ||
      narrow.matches && (document.getElementById('payment-proof') || document.getElementById('signer-timing') ||
        records.some(r=>r.target===comparison || r.type==='attributes'))) placeLauncher();
});
placement.observe(document.body,{childList:true,subtree:true});
const desk=document.getElementById('desk');
if (desk) placement.observe(desk,{attributes:true,attributeFilter:['hidden']});
if (comparison) {
  placement.observe(comparison.closest('#case'),{childList:true,subtree:true,attributes:true,attributeFilter:['hidden','data-out-of-stage']});
  narrow.addEventListener('change',placeLauncher);
}

function closeTools(returnFocus=false) {
  if (!pageTools.open) return;
  pageTools.open=false;
  if (returnFocus) toolsToggle.focus({preventScroll:true});
}
document.addEventListener('pointerdown',event=>{if (!pageTools.contains(event.target)) closeTools();});
document.addEventListener('focusin',event=>{if (!pageTools.contains(event.target)) closeTools();});
pageTools.addEventListener('keydown',event=>{
  if (event.key==='Escape' && !event.isComposing && event.keyCode!==229 && pageTools.open) {event.preventDefault();event.stopPropagation();closeTools(true);}
});
addEventListener('hashchange',()=>closeTools());
let recorder;
async function openFeedback(event) {
  const source=owner, trigger=pageTools.contains(event.currentTarget)?toolsToggle:launcher;
  closeTools(true);
  try {
    recorder ||= await import('./walkthrough.js');
    if (owner===source) await recorder.openRecorder(source,trigger);
  } catch {
    launcher.querySelector('span').textContent = '重试提意见';
    launcher.title = '走查面板未载入，点击重试';
  }
}
launcher.addEventListener('click',openFeedback);
menuFeedback.addEventListener('click',openFeedback);
document.getElementById('new-case')?.addEventListener('click',event=>{
  if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  closeTools();
  if (location.pathname==='/app' && location.hash==='#apply') {
    for (const panel of [...openModals].reverse()) panel.close();
    document.getElementById('upload-title')?.focus();
  }
});

// A saved link can point to an element that is rendered after the workpaper loads.
let stopJump, jumpRoute;
function returnToControl() {
  const url=new URL(location.href), anchor=url.searchParams.get('walkat');
  const route=url.pathname+url.hash;
  if (!anchor && jumpRoute===route) return;
  stopJump?.();
  for (const old of document.querySelectorAll('.walk-mark')) old.classList.remove('walk-mark');
  jumpRoute=null;
  if (!anchor || !/^[a-zA-Z][a-zA-Z0-9_-]{0,95}$/.test(anchor)) return;
  jumpRoute=route;
  const [path,query]=url.hash.split('?'), params=new URLSearchParams(query);
  let targetId=anchor==='case'?'case-title':anchor;
  if (['nav-contracts','nav-desk'].includes(anchor)) targetId='workspace-home';
  if (['desk-feedback','chat-feedback','payment-mobile-feedback','product-feedback'].includes(anchor)) targetId='page-tools-toggle';
  if (path==='#desk' || path.endsWith('/desk')) {
    if (['desk-filters','filter-count','reset-filters'].includes(anchor)) targetId='desk-time-head';
    if (['payment-subnav','payment-ledger-link'].includes(anchor)) targetId='queue-all';
    if (['nav-library','nav-rules'].includes(anchor)) targetId='quick-open';
  } else if (/^#(?:w\/[a-f0-9]{32}\/)?case\//.test(path)) {
    if (anchor==='case-meta') targetId='case-title';
    if (anchor==='case-paper' && params.get('walktab')==='graph') targetId='case-actions';
    if (anchor==='tabs' && matchMedia('(max-width:1000px)').matches) targetId='paper-view';
    if (['chat-result','chat-result-jump','chat-prompts','payment-chat-content'].includes(anchor))
      targetId=matchMedia('(max-width:1000px)').matches?'payment-chat-open':'payment-chat-title';
    if (['payment-subnav','payment-ledger-link'].includes(anchor)) targetId='case-back';
    if (['nav-library','nav-rules'].includes(anchor)) targetId='quick-open';
  }
  const comparison=anchor.startsWith('revision-') && params.get('view')==='revision-comparison'
    ? document.getElementById('revision-comparison') : null;
  const board=params.get('view')==='board-decision' && anchor.startsWith('board-');
  const receipt=params.get('view')==='payment-checks' && /^(?:quality|retest|inspection-use|payment-approval|payment-clock|contract-approver|approver-change|installment-count|mandate-date)-/.test(anchor);
  const party=anchor.startsWith('party-reading-');
  const amendmentSeal=/^amendment-seal-(H0[45]-[1-9]\d*)-(buyer|seller)$/.exec(anchor);
  const purpose=/^signature-purpose-(H0[1245]-[1-9]\d*)-(d\d{2,8})(?:-r([1-9]\d{0,7}))?$/.exec(anchor);
  const proof=/^(stage-)?proof-(H05-[1-9]\d*)-d\d+-p[1-9]\d*-l[1-9]\d*$/.exec(anchor);
  const timing=/^timing-(H05-[1-9]\d*)-(?:signer-date|joint-clock)-d\d+-p[1-9]\d*-l[1-9]\d*$/.exec(anchor);
  const limits=params.get('view')==='acceptance-limits' && anchor.startsWith('limits-H02-');
  const quality=/^qc-([A-Z][0-9]{2}-(?:[1-9][0-9]{0,7}|invalid))$/.exec(anchor);
  const form=/^(?:form|number|serial)-(H0[1245]-[1-9][0-9]*)-d[0-9]+-p[1-9][0-9]*-l[1-9][0-9]*$/.exec(anchor) ||
    /^serial-(H0[245]-[1-9][0-9]*)-(?:order|dispute-d[0-9]+-p1-[a-zA-Z0-9_-]+)$/.exec(anchor);
  const formView=form && ({H01:'contract-signing-form',H02:'acceptance-checks'}[form[1].slice(0,3)] || 'payment-checks');
  url.searchParams.delete('walkat');
  history.replaceState(history.state,'',url);
  let marked, fallbackTimer;
  const interaction=new AbortController(), observer=new MutationObserver(locate);
  function release() {
    observer.disconnect();
    clearTimeout(fallbackTimer);
    interaction.abort();
    marked?.classList.remove('walk-mark');
    stopJump=null;
  }
  stopJump=release;
  // Keep the selected position through late rendering, until the reader acts or leaves this route.
  for (const event of ['pointerdown','keydown'])
    document.addEventListener(event,release,{capture:true,signal:interaction.signal});
  function locate() {
    if (comparison && (url.hash!==location.hash || comparison.dataset.caseId!==path.split('/').at(-1) ||
        comparison.dataset.rev!==params.get('rev') || comparison.dataset.prior!==params.get('prior') ||
        (params.has('entry') && comparison.dataset.entry!==params.get('entry')))) return false;
    let el = document.getElementById(targetId);
    if (['tabs','paper-view','report-tools'].includes(anchor) && state.detail?.id===path.split('/').at(-1) &&
        state.bundle?.report.graph.payment_request && document.getElementById('report-tools').hidden) {
      el=document.getElementById('case-title');
    }
    if (quality) {
      if (url.hash!==location.hash || state.bundle?.report.case_id!==path.split('/').at(-1) ||
          params.get('rev')!==String(state.bundle.rev)) return false;
      if (!el?.getClientRects().length || !el.closest('details').open) {
        const finding=state.bundle.report.findings.find(f=>f.id===quality[1]);
        if (!finding || !PaymentChat.openInspection(finding)) return false;
        el=document.getElementById(targetId);
      }
    }
    const column=el?.closest('.ledger-column');
    if (column && !el.closest('summary') && !column.open && el!==column && !marked) column.open=true;
    if (anchor==='walk-launch' && pageTools.contains(el) && !pageTools.hidden && !marked && !pageTools.open) pageTools.open=true;
    if (['new-case','desk-debug'].includes(anchor) && (path==='#desk' || path.endsWith('/desk')) && !document.getElementById('desk').hidden) {
      const debug=document.getElementById('desk-debug');
      if (debug.hidden) {
        const business=document.getElementById('nav-apply');
        el=business.hidden?document.getElementById('queue-all'):business;
      } else {
        if (!pageTools.open) pageTools.open=true;
        el=document.getElementById('new-case');
      }
    }
    if (anchor==='payment-row-proof') {
      const sheet=document.getElementById('payment-sheet');
      if (!params.get('payrow') || url.hash!==location.hash || sheet?.dataset.caseId!==path.split('/').at(-1) ||
          sheet.dataset.revision!==params.get('rev') || sheet.dataset.payrow!==params.get('payrow')) return false;
      if (marked===el) return true;
      const trigger=sheet.querySelector('.row-evidence-button');
      if (!trigger) return false;
      if (!el.closest('dialog').open) {trigger.focus({preventScroll:true});trigger.click();}
    }
    if (el?.dataset.attachment && el.closest('.attachment-workspace') && el.getAttribute('aria-pressed')==='false') el.click();
    if (el?.closest('#checkpoint-dialog')) {
      if (url.hash!==location.hash || path.split('/').at(-1)!==state.detail?.id ||
          (params.has('rev') && params.get('rev')!==String(state.bundle?.rev)) || PageProgress.id!==state.detail.id) return false;
      PageProgress.open();
      const group=el.closest('details');
      if (group && !el.closest('summary') && !group.open) group.open=true;
    }
    if (amendmentSeal) {
      const card=el?.closest('#performance-index[open] .payment-edition-card');
      if (!card || url.hash!==location.hash || card.dataset.caseId!==path.split('/').at(-1) || card.dataset.rev!==params.get('rev') ||
          params.get('view')!=='payment-checks' || params.get('stage')!==amendmentSeal[1] ||
          card.dataset.editionFinding!==amendmentSeal[1] || el.dataset.sealSide!==amendmentSeal[2]) return false;
    }
    if (purpose) {
      const view={H01:'contract-checks',H02:'acceptance-checks'}[purpose[1].slice(0,3)] || 'payment-checks';
      if (!el?.matches('#performance-index[open] summary[data-signature-purpose]') || url.hash!==location.hash ||
          el.dataset.caseId!==path.split('/').at(-1) || el.dataset.rev!==params.get('rev') || el.dataset.findingKey!==purpose[1] ||
          el.dataset.signaturePurpose!=='signature-purpose/'+purpose[2]+(purpose[3]?'/r'+purpose[3]:'') || params.get('view')!==view ||
          (view==='payment-checks' && params.get('stage')!==purpose[1])) return false;
    }
    if (timing) {
      const area=el?.closest('#signer-timing');
      if (!area || url.hash!==location.hash || params.get('view')!=='signer-timing' || params.get('receipt')!==timing[1] ||
          area.dataset.findingKey!==timing[1] || area.dataset.caseId!==path.split('/').at(-1) || area.dataset.rev!==params.get('rev') ||
          area.dataset.outOfStage==='true') return false;
      if (el.getAttribute('aria-pressed')!=='true') el.click();
    }
    if (proof) {
      const area=proof[1]?el:el?.closest('#payment-proof[data-out-of-stage="false"]');
      if (!area || url.hash!==location.hash || area.dataset.caseId!==path.split('/').at(-1) || area.dataset.rev!==params.get('rev') ||
          (proof[1]?params.get('view')!=='payment-checks' || params.get('stage')!==proof[2] || !el.closest('#performance-index[open]'):
            params.get('view')!=='payment-proof' || params.get('receipt')!==proof[2] || area.dataset.selected!==proof[2])) return false;
      const details=el.closest('details');
      if (details && !details.open) details.open=true;
    }
    if (form && (!el || url.hash!==location.hash || (el.dataset.formFinding || el.dataset.numberFinding || el.dataset.serialFinding)!==form[1] ||
        el.dataset.caseId!==path.split('/').at(-1) || el.dataset.rev!==params.get('rev') ||
        params.get('view')!==formView || formView!=='contract-signing-form' && !el.closest('#performance-index[open]') ||
        formView==='payment-checks' && params.get('stage')!==form[1])) return false;
    if (limits) {
      const card=el?.closest('[data-limit-finding]');
      if (!card || url.hash!==location.hash || card.dataset.caseId!==path.split('/').at(-1) ||
          card.dataset.rev!==params.get('rev') || (anchor!==card.id && !anchor.startsWith(card.id+'-'))) return false;
    }
    if (party && (!el?.matches('#page-dialog[open] .located [data-party-reading]') || url.hash!==location.hash ||
        el.dataset.caseId!==path.split('/').at(-1) || el.dataset.rev!==params.get('rev') ||
        el.closest('.evidence-row')?.dataset.fact!==params.get('fact'))) return false;
    if (receipt) {
      const card=el?.closest('#performance-index[open] :is([data-quality-finding],[data-retest-finding],[data-use-finding],[data-count-finding],[data-mandate-payment])');
      if (!card || url.hash!==location.hash || card.dataset.caseId!==path.split('/').at(-1) ||
          card.dataset.rev!==params.get('rev') || (card.dataset.countFinding || card.dataset.useFinding || card.dataset.qualityFinding || card.dataset.retestFinding || card.dataset.mandatePayment)!==params.get('stage')) return false;
    }
    if (board) {
      const card=el?.closest('#board-decision,#board-unavailable');
      if (!card || url.hash!==location.hash || card.dataset.caseId!==path.split('/').at(-1) || card.dataset.rev!==params.get('rev') ||
          (params.has('filing') && card.dataset.boardFiling!==params.get('filing')) ||
          (params.has('part') && card.dataset.boardPart!==params.get('part'))) return false;
    }
    if (el?.closest('#revision-comparison:not([hidden]),#board-decision,[data-limit-finding],[data-quality-finding],[data-retest-finding],[data-use-finding],[data-count-finding],[data-form-finding],[data-number-finding],[data-serial-finding]')) {
      for (let parent=el.parentElement;parent && parent.id!=='revision-comparison';parent=parent.parentElement)
        if (parent.tagName==='DETAILS' && !parent.open) parent.open=true;
    }
    const procedures=el?.closest('.paper-procedure-details');
    if (procedures && url.hash===location.hash && path.split('/').at(-1)===state.detail?.id && params.get('rev')===String(state.bundle?.rev)) {
      if (!procedures.open) procedures.open=true;
      const phase=el.closest('[data-phase-finding][hidden]');
      if (phase) document.getElementById(phase.getAttribute('aria-labelledby'))?.click();
      if (el.closest('.paper-reader-pane[hidden]')) el.dispatchEvent(new Event('reveal-evidence',{bubbles:true}));
    }
    if (!el?.getClientRects().length) return false;
    if (marked===el) return true;
    const focusTarget=!marked || document.activeElement===marked || document.activeElement===document.body;
    marked?.classList.remove('walk-mark');
    marked=el;
    el.scrollIntoView({block:'center'});
    if (focusTarget && el.matches('button,a[href],input,select,textarea,summary,[tabindex]')) el.focus({preventScroll:true});
    el.classList.add('walk-mark');
    clearTimeout(fallbackTimer);
    return true;
  }
  observer.observe(document.body, {subtree:true, childList:true, attributes:true, attributeFilter:['hidden','open']});
  if (!locate() && !comparison && !board && !receipt && !party && !limits && !form && !proof && !timing && !purpose && !amendmentSeal)
    fallbackTimer = setTimeout(release,6000);
}
addEventListener('hashchange', returnToControl);
addEventListener('walkthrough-return', returnToControl);
returnToControl();
