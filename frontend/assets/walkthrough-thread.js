export const noteStates={open:'待处理',needs_info:'待补充',done:'已完成'};
const writer=speaker=>speaker==='agent'?'AI 回复':'我的补充';

function element(tag,cls,text) {
  const node=document.createElement(tag);
  if (cls) node.className=cls;
  if (text) node.textContent=text;
  return node;
}

export function statusMark(item) {
  const state=item.status || 'open', label=noteStates[state];
  const icon=element('span','walk-note-mark',state==='done'?'✓':state==='needs_info'?'?':'');
  icon.dataset.status=state;icon.title=label;
  icon.setAttribute('aria-hidden','true');
  return icon;
}

export function createThread(note,book,changed,dateLabel) {
  const details=element('details','walk-note-thread'), summary=element('summary');
  const actor=element('span','walk-thread-actor'), excerpt=element('span','walk-thread-excerpt');
  summary.append(actor,excerpt);details.append(summary);
  const key='fish-walk-reply:'+book.key+':'+note.id;
  let messages,input,send,notice,id,storedText='',drawn=-1;
  function draft() {
    try {return JSON.parse(sessionStorage.getItem(key)) || {};} catch {return {};}
  }
  function writeDraft() {
    if (input.value!==storedText) {id=crypto.randomUUID().replaceAll('-','');storedText=input.value;}
    try {
      if (storedText) sessionStorage.setItem(key,JSON.stringify({id,text:storedText}));
      else sessionStorage.removeItem(key);
    } catch { /* The field still holds the draft in this tab. */ }
  }
  function drawMessages() {
    if (!messages) return;
    const replies=note.replies || [];
    if (drawn!==replies.length) {
      messages.replaceChildren();
      for (const reply of replies) {
        const entry=element('div','walk-thread-entry'), time=element('time','',dateLabel(reply.created));
        entry.dataset.speaker=reply.speaker;
        time.dateTime=reply.created;time.title=dateLabel(reply.created,true)+'（北京时间）';
        const header=element('div','walk-thread-byline');
        header.append(element('strong','',writer(reply.speaker)),time);
        entry.append(header,element('p','',reply.text));messages.append(entry);
      }
      drawn=replies.length;
    }
    send.textContent=note.status==='done'?'补充并重新打开':'发送补充';
  }
  function update(item) {
    note=item;
    const last=note.replies?.at(-1);
    actor.textContent=last?writer(last.speaker):'';
    actor.hidden=!last || details.open;
    excerpt.textContent=details.open && last?'处理记录（'+note.replies.length+'）':last?last.text:'补充信息';
    summary.title=last?'查看全部回复或补充信息':'补充这条走查意见';
    drawMessages();
  }
  details.addEventListener('toggle',()=>{
    update(note);
    if (!details.open || messages) return;
    messages=element('div','walk-thread-messages');
    const form=element('form','walk-reply-form'), label=element('label','','补充信息');
    input=element('textarea');input.rows=2;input.maxLength=2000;input.required=true;
    input.id='walk-reply-'+note.id;label.htmlFor=input.id;
    const saved=draft();
    input.value=storedText=saved.text || '';id=saved.id || crypto.randomUUID().replaceAll('-','');
    input.addEventListener('input',writeDraft);
    send=element('button');send.type='submit';
    notice=element('span','walk-thread-notice');notice.setAttribute('role','status');
    const foot=element('div','walk-reply-foot');foot.append(notice,send);
    form.append(label,input,foot);details.append(messages,form);
    form.onsubmit=async event=>{
      event.preventDefault();
      if (!input.value.trim() || send.disabled) {input.focus();return;}
      writeDraft();
      send.disabled=true;input.readOnly=true;notice.textContent='正在保存…';
      try {
        const result=await book.reply(note.id,{id,text:input.value.trim()});
        const stored=draft();
        if (stored.id===id) {try {sessionStorage.removeItem(key);} catch {}}
        input.value=storedText='';id=crypto.randomUUID().replaceAll('-','');
        notice.textContent='补充已保存';
        changed(result);
      } catch (err) {notice.textContent=err.message;}
      finally {send.disabled=false;input.readOnly=false;}
    };
    drawMessages();
  });
  update(note);
  return {details,update};
}
