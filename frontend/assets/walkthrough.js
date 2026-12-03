import {captureContext, describeContext, originalLine, returnUrl} from './walkthrough-context.js';
import {notebook,weekendGroups} from './walkthrough-store.js';
import {createThread,noteStates,statusMark} from './walkthrough-thread.js';
import {feedbackOwner,updateToolsLabel} from './walkthrough-entry.js';
import {pickPoint,pointLabel,pointPage,samePointPage,showDraftPoint} from './walkthrough-point.js';

const style = document.createElement('link');
style.rel='stylesheet'; style.href='/assets/walkthrough.css'; document.head.append(style);
const dialog = document.createElement('dialog');
dialog.id='walk-dialog'; dialog.setAttribute('aria-labelledby','walk-title');
const rail=document.createElement('aside');
rail.id='walk-rail'; rail.setAttribute('popover','manual'); rail.setAttribute('aria-labelledby','walk-title');
for (const surface of [dialog,rail]) surface.dataset.walkthroughUi='';
const wide=matchMedia('(min-width:1280px)');
const content=document.createElement('div');
content.innerHTML = `<header class="walk-head"><h2 id="walk-title">产品走查</h2><button type="button" id="walk-dock" hidden>并排走查</button><button type="button" id="walk-close" aria-label="关闭走查"><i class="ui-glyph ic-x-lg" aria-hidden="true"></i></button></header>
  <nav class="walk-views" aria-label="走查视图"><button type="button" id="walk-compose" aria-pressed="true">写意见</button><button type="button" id="walk-saved" aria-pressed="false">已记录 <span></span></button></nav>
  <form id="walk-form"><div class="walk-location"><div><small id="walk-origin">记录位置</small><p id="walk-location"></p><div id="walk-excerpt" hidden></div></div><div class="walk-pick-actions"><button type="button" id="walk-pick">点选控件</button><button type="button" id="walk-point" hidden>标记原图</button></div></div>
    <label for="walk-text">修改意见</label><textarea id="walk-text" required maxlength="2000" rows="4" placeholder="你希望这里怎么改？"></textarea>
    <div class="walk-actions"><small class="walk-scope"></small><button type="submit" id="walk-save">保存意见</button></div></form>
  <section id="walk-history" aria-label="已记录的意见" hidden>
    <div class="walk-select-tools" hidden><button type="button" id="walk-select" aria-pressed="false">选择意见</button>
      <select id="walk-weekend" aria-label="按北京时间的周末选择意见" hidden></select><span role="status" id="walk-selected-count"></span></div>
    <ol></ol><div class="walk-export" hidden><button type="button" id="walk-copy">复制给 Codex</button><button type="button" id="walk-download">下载 Markdown</button></div></section>
  <p id="walk-status" role="status"></p><button type="button" id="walk-retry" hidden>重试连接</button>`;
dialog.append(content); document.body.append(dialog);
const q = sel => content.querySelector(sel);
const launcher = document.getElementById('walk-launch');
let returnTrigger;
function focusLauncher() {
  if (returnTrigger?.isConnected && returnTrigger.getClientRects().length) {returnTrigger.focus({preventScroll:true});return;}
  const menu=launcher.closest('#page-tools');
  (menu && !menu.open?menu.querySelector('summary'):launcher).focus({preventScroll:true});
}
const text = q('#walk-text');
const saveButton=q('#walk-save'), shortcut=document.createElement('kbd');
const mac=/Mac/i.test(navigator.userAgentData?.platform || navigator.platform);
shortcut.textContent=mac?'⌘ ↵':'Ctrl ↵';shortcut.setAttribute('aria-hidden','true');
saveButton.append(shortcut);
saveButton.title=mac?'保存意见（⌘ + Enter）':'保存意见（Ctrl + Enter）';
saveButton.setAttribute('aria-keyshortcuts','Control+Enter Meta+Enter');
const uuid = () => crypto.randomUUID().replaceAll('-','');
let owner, book, context, baseline, draftKey, ident, attempted, records, pick, busy=false, docked=false, generation=0, successTimer;
let selectedNotes=null;
const drafts = new Map();
let selectedElement;
function markSelection(element) {
  selectedElement?.classList.remove('walk-selected');
  selectedElement?.closest('#performance-index')?.style.removeProperty('--walk-source-height');
  selectedElement=element;
  selectedElement?.classList.add('walk-selected');
}

function status(message) { q('#walk-status').textContent=message; }
function draft() {
  if (!draftKey) return;
  const item = {text:text.value,context,id:ident,attempted};
  const pinned=(context?.target || context?.page_point) && JSON.stringify(context)!==JSON.stringify(baseline);
  if (text.value || pinned) drafts.set(draftKey,item);
  else drafts.delete(draftKey);
  try {
    if (drafts.has(draftKey)) sessionStorage.setItem(draftKey,JSON.stringify(item));
    else sessionStorage.removeItem(draftKey);
  } catch { /* The current tab still retains its draft. */ }
}
function switchView(history) {
  if (history && pick?.page) endPick(null,false);
  if (history) {markSelection(null);showDraftPoint(pointPage(owner),null);}
  q('#walk-form').hidden=history;
  q('#walk-history').hidden=!history;
  q('#walk-compose').setAttribute('aria-pressed',String(!history));
  q('#walk-saved').setAttribute('aria-pressed',String(history));
  if (!history && (dialog.open || docked)) updatePoint();
  status('');
}
function showLocation() {
  const place=q('#walk-location'), full=describeContext(context);
  const source=typeof state!=='undefined' && state.detail?.id===context.case_id ? originalLine(context,state.bundle) : null;
  const excerpt=q('#walk-excerpt');
  excerpt.hidden=!source;
  excerpt.replaceChildren();
  if (source) {
    const quote=document.createElement('blockquote');
    quote.textContent=source.text;
    if ([...source.text].length>72) {
      const details=document.createElement('details'), summary=document.createElement('summary');
      summary.textContent=source.attribute?'查看签名原因全文':'查看原行全文';
      details.append(summary,quote); excerpt.append(details);
    } else excerpt.append(quote);
  }
  const signing=context.raw_ref?.startsWith('contract-signing-form/') || context.anchor?.startsWith('form-H') || context.raw_ref?.startsWith('measurement-number/') || context.anchor?.startsWith('number-H') ||
    context.raw_ref?.startsWith('inspection-line/') || context.anchor?.startsWith('serial-H');
  const comparison=context.params?.view==='revision-comparison' && context.params.prior && context.anchor?.startsWith('revision-');
  const timing=context.anchor?.startsWith('timing-H') || /^(?:signer-date|joint-clock)\//.test(context.raw_ref || '');
  const compact=source || (docked || signing || timing || comparison || /^(?:party-reading-|mandate-date-|(?:stage-)?proof-)/.test(context.anchor || '')) && context.screen==='case' && context.rev && (context.target || context.page_point);
  const editions=comparison?'R'+context.params.prior+' / R'+context.rev:'R'+context.rev;
  q('#walk-origin').textContent=compact?'底稿 '+context.case_id.slice(0,8)+' · '+editions:'记录位置';
  place.textContent=compact?[source?.expense,context.expense_rule,context.target || source?.file || context.doc,context.doc && '第 '+context.page+' 页',context.line && '第 '+context.line+' 行',
    context.page_point && pointLabel(context.page_point)].filter(Boolean).join(' · '):full;
  if (context.anchor?.startsWith('mandate-date-')) {
    const label=place.textContent, day=/\b\d{4}-\d{2}-\d{2}\b/u.exec(label);
    if (day) {
      const time=document.createElement('time');
      time.dateTime=day[0]; time.textContent=day[0];
      place.replaceChildren(label.slice(0,day.index),time,label.slice(day.index+day[0].length));
    }
  }
  place.title=full;
  updatePoint();
}
function updatePoint() {
  const view=pointPage(owner), button=q('#walk-point');
  button.hidden=!view; button.disabled=!book || busy;
  if (pick?.page && pick.page!==view) endPick(null,Boolean(owner?.open));
  if ((docked || dialog.open) && !q('#walk-form').hidden) showDraftPoint(view,context);
}
const reader=document.getElementById('page-content');
if (reader) new MutationObserver(changes=>{
  if (!book || !(dialog.open || docked || pick?.page)) return;
  if (changes.some(change=>change.target===reader || change.attributeName==='data-page-sha256')) updatePoint();
}).observe(reader,{childList:true,subtree:true,attributes:true,attributeFilter:['data-page-sha256']});
function draftAddress(position) {
  const address={...position};
  if (address.dialog==='page-dialog' && address.doc) delete address.target;
  return 'fish-walk-draft:'+book.key+':'+JSON.stringify(address);
}
function storedDraft(key) {
  const cached=drafts.get(key);
  if (cached) return cached;
  try {return JSON.parse(sessionStorage.getItem(key));} catch {return null;}
}
function forgetDraft(key) {
  drafts.delete(key);
  try {sessionStorage.removeItem(key);} catch { /* The in-memory draft is already cleared. */ }
}
function prepareDraft(position) {
  baseline=position; context=position; ident=uuid(); attempted='';
  draftKey=draftAddress(position);
  const last=storedDraft(draftKey);
  if (last?.context && !text.value) {
    context=last.context; text.value=last.text; ident=last.id; attempted=last.attempted;
  }
  showLocation();
  if (text.value) draft();
}
function renderedPosition() {
  const next=captureContext(owner);
  // A route change can precede the arrival of its workpaper. Keep the recorded place until it renders.
  if (location.pathname==='/app' && Team.route().page.startsWith('case/') && next.screen!=='case') return null;
  return next;
}
function followLocation() {
  if (!docked || !book || busy || pick || text.value || context!==baseline) return;
  const next=renderedPosition();
  if (next && JSON.stringify(next)!==JSON.stringify(baseline)) prepareDraft(next);
}
function updateDockButton() {
  q('#walk-dock').hidden=docked || !wide.matches || typeof rail.showPopover!=='function';
}
function mountRail() {
  owner=feedbackOwner();
  const host=owner || document.body;
  // A native modal makes its siblings inert. Keep the recorder in the active dialog's focus scope.
  if (rail.parentElement!==host) host.append(rail);
  if (!rail.matches(':popover-open')) rail.showPopover();
}
function leaveRail() {
  if (rail.matches(':popover-open')) rail.hidePopover();
  dialog.append(content); rail.remove(); docked=false;
  document.body.classList.remove('walk-docked'); updateDockButton(); showLocation(); resetButton();
}
function closeRecorder() {
  showDraftPoint(pointPage(owner),null);
  if (docked) {
    draft(); if (pick) endPick(null,false);
    leaveRail(); markSelection(null); focusLauncher();
  } else if (dialog.open) dialog.close();
}
q('#walk-dock').onclick=()=>{
  if (!book || !wide.matches || busy) return;
  docked=true; dialog.close(); rail.append(content);
  document.body.classList.add('walk-docked'); mountRail(); updateDockButton(); showLocation(); resetButton();
  (q('#walk-form').hidden?q('#walk-saved'):text).focus({preventScroll:true});
};
launcher.addEventListener('walkthrough-owner-change',()=>{
  if (docked) {mountRail(); followLocation(); updatePoint();}
  else if (pick?.page && !owner?.open) endPick(null,false);
});
wide.addEventListener('change',()=>{
  if (docked && !wide.matches) {
    if (pick) endPick(null,false);
    leaveRail(); dialog.showModal(); (q('#walk-form').hidden?q('#walk-saved'):text).focus();
  }
  updateDockButton();
});
updateDockButton();
function dateLabel(value,withYear=false) {
  return new Date(value).toLocaleString('zh-CN',{year:withYear?'numeric':undefined,month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false,timeZone:'Asia/Shanghai'});
}
function linkTo(note) { return returnUrl(note.context,book.workspace); }
async function readHistory() {
  const token=generation;
  const rows=await book.list();
  if (token!==generation || !(docked || dialog.open)) return;
  mergeNotes(rows);
}
window.addEventListener('focus',()=>{
  if (book && (docked || dialog.open) && !q('#walk-history').hidden) readHistory().catch(()=>{});
});
function mergeNotes(rows) {
  const notes=new Map(records.map(note=>[note.id,note]));
  let updated=false;
  for (const row of rows) {
    const previous=notes.get(row.id);
    // A history request started before submission may return after the new reply.
    if (!previous || (row.replies?.length || 0)>(previous.replies?.length || 0)) {
      notes.set(row.id,row);updated=true;
    }
  }
  if (!updated) return;
  records=[...notes.values()].sort((a,b)=>b.created.localeCompare(a.created) || b.id.localeCompare(a.id));
  renderHistory();
}
const threadViews=new Map();
function renderHistory() {
  const list=q('#walk-history ol');
  const active=list.contains(document.activeElement)?document.activeElement:null, scroll=list.scrollTop;
  const fragment=document.createDocumentFragment();
  if (!records.length) threadViews.clear();
  for (const item of records) {
    const li=document.createElement('li'), meta=document.createElement('div'), place=document.createElement('a');
    const time=document.createElement('time'), note=document.createElement('p');
    const c=item.context, full=describeContext(c);
    const original=c.screen==='case' && c.dialog==='page-dialog' && c.target && c.line && c.rev && !c.anchor && !c.page_point && !c.params?.view &&
      (c.params?.fact || c.raw_ref?.startsWith('inspection-report-line/') || c.expense);
    place.href=linkTo(item);
    place.textContent=original?[c.case_id.slice(0,8),'R'+c.rev,c.expense && '费用 '+c.expense.split('/').at(-1),c.expense_rule,
      c.target,'第 '+c.page+' 页','第 '+c.line+' 行'].filter(Boolean).join(' · '):full;
    place.title=full;place.setAttribute('aria-label','回到记录位置 · '+full);
    time.dateTime=item.created; time.textContent=dateLabel(item.created); time.title=dateLabel(item.created,true)+'（北京时间）';
    place.addEventListener('click',event=>{
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const url=linkTo(item);
      closeRecorder();
      if (url===location.pathname+location.search+location.hash) {
        event.preventDefault();
        if (item.context.screen==='case') { state.openedCitation=null; refresh(); }
        dispatchEvent(new Event('walkthrough-return'));
      }
    });
    const heading=document.createElement('div');heading.className='walk-note-heading';
    const stamp=document.createElement('span');stamp.className='walk-note-stamp';
    stamp.append(noteStates[item.status || 'open']+' · ',time);
    meta.className='walk-note-meta';meta.append(place,stamp);note.textContent=item.text;
    heading.append(statusMark(item),note);
    let thread=threadViews.get(item.id);
    if (!thread) {
      const origin=book;
      thread=createThread(item,origin,result=>{if (book===origin) mergeNotes([result]);},dateLabel);
      threadViews.set(item.id,thread);
    } else thread.update(item);
    li.dataset.note=item.id;li.dataset.status=item.status || 'open';
    li.append(heading,meta,thread.details);
    if (selectedNotes) {
      const label=document.createElement('label'), checkbox=document.createElement('input');
      checkbox.type='checkbox'; checkbox.checked=selectedNotes.has(item.id);
      checkbox.setAttribute('aria-label','选择意见 · '+item.text.slice(0,96));
      checkbox.addEventListener('change',()=>{
        if (checkbox.checked) selectedNotes.add(item.id); else selectedNotes.delete(item.id);
        q('#walk-weekend').value='';
        status(''); updateExport();
      });
      label.className='walk-select-note';label.append(checkbox);li.prepend(label);
    }
    fragment.append(li);
  }
  if (!records.length) {
    const empty=document.createElement('li'); empty.className='walk-empty'; empty.textContent='还没有保存的意见。'; fragment.append(empty);
  }
  list.replaceChildren(fragment);
  if (active?.isConnected) active.focus({preventScroll:true});
  list.scrollTop=scroll;
  q('#walk-saved span').textContent=String(records.length);
  q('.walk-export').hidden=!records.length;
  const weekend=q('#walk-weekend');
  weekend.replaceChildren(new Option('按周末选',''));
  if (selectedNotes) {
    for (const group of weekendGroups(records)) {
      if (group.ids.length===records.length) continue;
      const selected=group.ids.length===selectedNotes.size && group.ids.every(id=>selectedNotes.has(id));
      const option=new Option(group.compact+' · '+group.ids.length+' 条',group.key,false,selected);
      option.title=group.label+'（北京时间）';weekend.add(option);
    }
  }
  weekend.hidden=weekend.options.length===1;
  updateExport();
}
function updateExport() {
  q('#walk-copy-text')?.remove();
  q('.walk-select-tools').hidden=records.length<2;
  q('#walk-select').textContent=selectedNotes?'退出选择':'选择意见';
  q('#walk-select').setAttribute('aria-pressed',String(Boolean(selectedNotes)));
  q('#walk-selected-count').textContent=selectedNotes?'已选 '+selectedNotes.size+' / '+records.length:'';
  q('#walk-copy').disabled=q('#walk-download').disabled=selectedNotes?.size===0;
}
q('#walk-select').onclick=()=>{
  selectedNotes=selectedNotes?null:new Set();
  status(''); renderHistory();
};
q('#walk-weekend').onchange=event=>{
  const group=weekendGroups(records).find(item=>item.key===event.target.value);
  if (!group || !selectedNotes) return;
  selectedNotes=new Set(group.ids);
  renderHistory();
  status('已选 '+group.label+' 的 '+group.ids.length+' 条意见。');
};
function markdown() {
  const quote = s => s.split(/\r?\n/).map(l=>'> '+l).join('\n');
  const exportNotes=selectedNotes?records.filter(n=>selectedNotes.has(n.id)):records;
  return '# Fish Audit 产品走查\n\n'+exportNotes.map((n,i)=>
    '## '+(i+1)+' · '+dateLabel(n.created,true)+'（北京时间） · '+noteStates[n.status || 'open']+'\n\n'+quote(describeContext(n.context))+
    '\n\n[回到页面]('+new URL(linkTo(n),location.origin).href+')\n\n'+quote(n.text)+
    (n.replies || []).map(r=>'\n\n'+(r.speaker==='agent'?'AI 回复':'我的补充')+' · '+dateLabel(r.created,true)+' · '+noteStates[r.status]+'\n\n'+quote(r.text)).join('')
  ).join('\n\n')+'\n';
}
function resetButton() {
  clearTimeout(successTimer); launcher.querySelector('span').textContent=docked?'回到走查':'提意见';
}
function revealSelectedSource() {
  const el=selectedElement;
  if (!dialog.open || !el?.closest('.revision-approval-sources,[data-proof-target],[data-timing-ref],[data-mandate-date],[data-bank-role-source],[data-signature-purpose],[data-inspection-line],[data-inspection-basis],[data-edition-field],[data-edition-draft]') || !matchMedia('(max-width:650px)').matches) return;
  const bottom=dialog.getBoundingClientRect().top-12;
  if (el.closest('#performance-index[open]') && matchMedia('(max-width:560px)').matches) {
    const scope=el.closest('#performance-index');
    scope.style.setProperty('--walk-source-height',Math.max(48,bottom-scope.getBoundingClientRect().top)+'px');
    el.scrollIntoView({block:'nearest',behavior:'instant'});
  } else if (!el.closest('dialog')) {
    const quote=el.getBoundingClientRect();
    if (quote.bottom>bottom && quote.height<=bottom-(window.visualViewport?.offsetTop || 0))
      window.scrollBy({top:quote.bottom-bottom,behavior:'instant'});
  }
}
window.visualViewport?.addEventListener('resize',revealSelectedSource);
function showPicking(active) {
  if (active) {
    launcher.dataset.picking='true'; launcher.querySelector('span').textContent='取消点选';
  } else {
    launcher.removeAttribute('data-picking'); resetButton();
  }
  updateToolsLabel();
}
function endPick(el, reopen=true, pagePoint=null) {
  if (!pick) return;
  const old=pick; pick=null;
  old.controller.abort(); old.mark?.classList.remove('walk-mark');
  if (old.page) {q('#walk-point').textContent='标记原图';saveButton.disabled=!book || busy;}
  showPicking(false); q('#walk-pick').textContent='点选控件'; status('');
  if (el || pagePoint) {
    const position=renderedPosition();
    if (position && (!pagePoint || (old.page===pointPage(owner) && samePointPage(old.page,{...position,page_point:pagePoint})))) {
      const address=draftAddress(position);
      // When repinning across pages, preserve any independent draft already at the destination.
      if (address!==draftKey && !storedDraft(address)) {
        forgetDraft(draftKey); draftKey=address; baseline=position;
      }
      context=captureContext(owner,el,pagePoint); markSelection(el); showLocation(); draft();
    } else status('底稿正在打开，请稍后再点选。');
  }
  if (reopen) {
    if (!docked) dialog.showModal();
    updatePoint(); text.focus();
    revealSelectedSource();
  }
}
q('#walk-point').onclick=()=>{
  if (pick) {endPick(null);return;}
  const view=pointPage(owner);
  if (!view || !book || busy) return;
  markSelection(null);
  const controller=new AbortController();
  pick={controller,page:view};
  q('#walk-point').textContent='取消标记'; saveButton.disabled=true;
  if (!docked) dialog.close();
  showPicking(true);
  pickPoint(view,samePointPage(view,context)?context.page_point:null,controller.signal,p=>endPick(null,true,p));
};
function choosePosition() {
  if (pick) {endPick(null);return;}
  markSelection(null);
  document.querySelectorAll('.walk-mark').forEach(el=>el.classList.remove('walk-mark'));
  if (!docked) dialog.close();
  const controller=new AbortController();
  pick={controller,mark:null};
  showPicking(true);
  if (docked) {q('#walk-pick').textContent='取消点选'; status('点选页面中的控件，按 Esc 取消。');}
  const options={capture:true,signal:controller.signal};
  const select=target=>{
    if (!(target instanceof Element) || target.closest('#page-tools,#walk-launch,#walk-dialog,#walk-rail')) return null;
    return target.closest('button,a,input,select,textarea,label,summary,[data-case-field],[role=tab],[role=switch],h1,h2,h3,h4,[data-warranty-order],[data-warranty-note],[data-board-note],[data-board-row],[data-party-reading],#board-unavailable,.quality-order,.warranty-certificate,[data-finding]') || target;
  };
  document.addEventListener('pointerover',e=>{
    const el=select(e.target);
    pick.mark?.classList.remove('walk-mark'); pick.mark=el; el?.classList.add('walk-mark');
  },options);
  const stop=e=>{e.preventDefault();e.stopImmediatePropagation();};
  const inDebug=e=>e.target.closest?.('.modal-page-tools .page-tools');
  for (const name of ['pointerdown','mousedown','pointerup','mouseup','contextmenu']) {
    document.addEventListener(name,e=>{if (!inDebug(e)) stop(e);},options);
  }
  document.addEventListener('click',e=>{if (!inDebug(e)) {stop(e);endPick(select(e.target));}},options);
  document.addEventListener('keydown',e=>{
    if (e.isComposing || e.keyCode===229 || inDebug(e) && (e.key!=='Escape' || document.getElementById('page-tools').open)) return;
    if (e.key==='Escape') {stop(e);endPick(null);}
    else if (e.key==='Enter' || e.key===' ') {stop(e);endPick(select(e.target));}
  },options);
}
q('#walk-pick').onclick=choosePosition;
q('#walk-close').onclick=closeRecorder;
q('#walk-compose').onclick=()=>{switchView(false);text.focus();};
q('#walk-saved').onclick=async()=>{
  const token=generation;
  switchView(true);
  if (!book) return;
  try { await readHistory(); }
  catch (err) {if (token===generation) status('清单未载入，请再次点「已记录」。'+err.message);}
};
text.addEventListener('input',draft);
text.addEventListener('focus',followLocation);
addEventListener('payment-row-change',followLocation);
addEventListener('attachment-preview-change',followLocation);
addEventListener('payment-original-change',followLocation);
text.addEventListener('beforeinput',followLocation);
text.addEventListener('keydown',event=>{
  if (event.key==='Enter' && (event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey &&
      !event.isComposing && event.keyCode!==229 && !event.repeat && !saveButton.disabled) {
    event.preventDefault();q('#walk-form').requestSubmit(saveButton);
  }
});
dialog.addEventListener('close',()=>{
  if (docked || pick || dialog.open) return;
  markSelection(null); showDraftPoint(pointPage(owner),null); draft();
  const active=document.activeElement;
  if ((!active || active===document.body || active===owner || dialog.contains(active)) &&
      (!owner || owner.open) && feedbackOwner()===(owner || null))
    focusLauncher();
});
content.addEventListener('keydown',e=>{
  if (e.key==='Escape') {
    e.stopPropagation();
    if (!e.isComposing && e.keyCode!==229) {e.preventDefault(); closeRecorder();}
  }
});
q('#walk-form').addEventListener('submit',async event=>{
  event.preventDefault();
  if (pick?.page) return;
  if (busy || !book || !text.value.trim()) { if (!text.value.trim()) {status('请填写修改意见');text.focus();} return; }
  const token=generation, body=text.value.trim(), key=JSON.stringify([body,context]);
  if (attempted && attempted!==key) ident=uuid();
  attempted=key; draft(); busy=true; saveButton.disabled=true; text.readOnly=true; q('#walk-pick').disabled=true; updatePoint(); status('正在保存…');
  try {
    const saved=await book.save({id:ident,text:body,context});
    if (generation!==token) return;
    mergeNotes([saved]);
    text.value=''; context=baseline; forgetDraft(draftKey);
    draftKey=null;
    if (docked) {
      markSelection(null); prepareDraft(renderedPosition() || baseline); status('意见已保存。');
      if (!q('#walk-form').hidden && (content.contains(document.activeElement) || document.activeElement===document.body)) text.focus({preventScroll:true});
    } else {
      dialog.close(); launcher.querySelector('span').textContent='已记录'; successTimer=setTimeout(resetButton,1700);
    }
  } catch (err) { if (generation===token) status('保存失败，意见已保留。'+err.message); }
  finally {if (generation===token) {busy=false;saveButton.disabled=false;text.readOnly=false;q('#walk-pick').disabled=false;updatePoint();}}
});
q('#walk-copy').onclick=async()=>{
  const token=generation,content=markdown();
  const current=()=>token===generation && (docked || dialog.open) && !q('#walk-history').hidden && content===markdown();
  try {await navigator.clipboard.writeText(content);if (current()) status('已复制，可以粘贴到 Codex。');}
  catch {
    if (!current()) return;
    const area=q('#walk-copy-text') || document.createElement('textarea');
    area.id='walk-copy-text'; area.readOnly=true; area.setAttribute('aria-label','可复制的 Markdown 清单');
    q('#walk-history').append(area); area.value=content; area.focus(); area.select();
    let copied=false;
    try {copied=document.execCommand('copy');} catch { /* Leave the selected text available. */ }
    if (copied) {
      area.remove(); q('#walk-copy').focus(); status('已复制，可以粘贴到 Codex。');
    } else status('已选中清单，可手动复制或下载 Markdown。');
  }
};
q('#walk-download').onclick=()=>{
  const url=URL.createObjectURL(new Blob([markdown()],{type:'text/markdown;charset=utf-8'}));
  const a=document.createElement('a'); a.href=url; a.download='Fish-Audit-走查意见.md'; a.click();
  setTimeout(()=>URL.revokeObjectURL(url),1500);
};
function clearRecorder() {
  if (pick) endPick(null,false);
  closeRecorder(); draft(); draftKey=null; book=null; generation++; records=[]; selectedNotes=null; text.value='';
  baseline=null; context=null; markSelection(null); q('#walk-location').textContent=''; q('#walk-location').title='';
  q('#walk-excerpt').replaceChildren(); q('#walk-excerpt').hidden=true;
  q('#walk-origin').textContent='记录位置'; q('.walk-scope').textContent=''; status(''); renderHistory();
}
addEventListener('hashchange',()=>{
  if (pick) endPick(null,false);
  if (docked && (location.pathname==='/' || book?.workspace===Team.route().id &&
      (book.key==='local' || book.author===(Team.session?.user?.id || 'guest')))) return;
  clearRecorder();
});
addEventListener('audit-account-change',clearRecorder);
addEventListener('storage',event=>{
  if (event.key==='fish-audit-account-change' && event.storageArea===localStorage) clearRecorder();
});
export async function openRecorder(sourceDialog,trigger) {
  if (dialog.open) {switchView(false);text.focus();return;}
  returnTrigger=trigger;
  if (pick) {endPick(null);return;}
  if (docked) {(q('#walk-form').hidden?q('#walk-saved'):text).focus();return;}
  resetButton();
  const token=++generation;
  owner=sourceDialog; book=null; busy=false; draftKey=null; records=[]; selectedNotes=null;
  baseline=captureContext(owner); context=baseline; ident=uuid(); attempted='';
  text.value=''; text.readOnly=false; showLocation(); renderHistory(); switchView(false);
  q('#walk-dock').disabled=true; saveButton.disabled=true; q('#walk-pick').disabled=true; q('#walk-saved').disabled=true;
  q('.walk-scope').textContent='';
  dialog.showModal(); text.focus();
  await connect();
  if (token!==generation) return;
  const selected=context?.anchor && document.getElementById(context.anchor);
  if (dialog.open && selected?.matches('.signer-event[data-walk-selected][aria-pressed=true]')) {
    markSelection(selected); revealSelectedSource();
  }
}
q('#walk-retry').onclick=connect;
async function connect() {
  const token=generation;
  q('#walk-retry').hidden=true; status('正在打开清单…');
  try {
    const store=await notebook();
    if (token!==generation || !dialog.open) return;
    book=store;
    prepareDraft(baseline);
    q('.walk-scope').textContent=book.label;
    q('#walk-dock').disabled=false;saveButton.disabled=false;q('#walk-pick').disabled=false;q('#walk-saved').disabled=false;
    status('');
    await readHistory();
  } catch (err) {
    if (token===generation && (docked || dialog.open)) {
      q('#walk-retry').hidden=Boolean(book);
      status((book?'清单未载入，可再次点「已记录」。':'暂时无法连接，已输入的意见仍在这里。')+err.message);
    }
  }
}
