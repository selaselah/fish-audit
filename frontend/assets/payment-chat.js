// The server selects references. Every amount, conclusion and citation is rendered from the pinned report.
const PaymentChat = (() => {
  const narrow=matchMedia('(max-width:1000px)');
  const labels={issue:'问题',risk:'风险',missing:'待补证',ok:'相符'};
  let current, initialized=false;

  function paperLink(ctx,text,params,cls='chat-link') {
    const query=new URLSearchParams({rev:String(ctx.rev),...(ctx.row?{payrow:ctx.row.key}:{}),...params});
    const a=Team.paperLink(text,ctx.id,cls,query);
    a.addEventListener('click',e=>{
      if (!e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey && $('#payment-chat-drawer').open) $('#payment-chat-drawer').close();
    });
    return a;
  }
  function findingLink(ctx,f) {
    const a=paperLink(ctx,'',{finding:f.id},'chat-check');
    a.append(el('span',labels[f.status],'chat-severity '+f.status),el('span',f.title),el('span','›','chat-chevron'));
    return a;
  }
  function submittedSources(ctx,f) {
    const sources=[];
    for (const ref of new Set(f.evidence)) {
      const node=ctx.index.nodes.get(ref);
      if (node?.type!=='payment_request' && node?.type!=='payment_recipient') continue;
      const line=node.type==='payment_recipient'?node.line:null;
      if (line && ctx.row && ctx.row.key!==String(line)) continue;
      const account=!!line && f.rule==='F05';
      const label=line?'提单第 '+line+' 行 · '+node.label:'提单 · 付款主体与总额';
      const b=action(label,()=>{
        if (current!==ctx) return;
        if ($('#payment-chat-drawer').open) closeDrawer();
        PaymentRows.openSource(line,account);
      },'chat-source chat-submitted-source');
      b.dataset.paymentSource=ref;
      if (account) b.setAttribute('aria-label',label+'，查看填报账号');
      sources.push(b);
    }
    if (sources.length<=2) return sources;
    const more=el('details','','chat-extra-sources');
    more.append(el('summary','其余 '+(sources.length-2)+' 条提单来源'),...sources.slice(2));
    return [...sources.slice(0,2),more];
  }
  function citations(ctx,f) {
    const allowed=ctx.row && new Set(ctx.row.facts);
    const originals=f.evidence.filter(ref=>!allowed || allowed.has(ref)).map(ref=>ctx.index.facts.get(ref)).filter(Boolean).slice(0,2).map(fact=>{
      const a=paperLink(ctx,(fact.label || fact.field)+' · 第 '+fact.page+' 页',{fact:fact.id},'chat-source');
      a.prepend(glyph('file-earmark-text'));a.title=(fact.name || '')+' · '+(fact.source_line?.text || fact.quote);
      return a;
    });
    return [...submittedSources(ctx,f),...originals];
  }
  function checkDisclosure(ctx,f) {
    const fold=el('details','','chat-disclosure'), header=el('summary','','chat-check');
    fold.dataset.chatFinding=f.id;
    header.append(el('span',labels[f.status],'chat-severity '+f.status),el('span',f.title),el('span','›','chat-chevron'));
    fold.append(header);
    fold.addEventListener('toggle',()=>{
      if (fold.open && !fold.querySelector('.chat-check-body')) {
        fold.append(box('chat-check-body',el('p',f.detail),...citations(ctx,f),
          paperLink(ctx,'查看检查 '+f.id,{finding:f.id},'chat-source')));
      }
    });
    return fold;
  }
  function resultCard(ctx) {
    const {report}=ctx.bundle, result=report.result, findings=[...ctx.findings.values()];
    const card=el('article','','chat-result-card');
    const counts=ctx.row?Object.fromEntries(Object.keys(labels).map(s=>[s,findings.filter(f=>f.status===s).length])):result.counts;
    const heading=el('h3',ctx.row?'本行审核发现':'付款审核结果');
    card.setAttribute('aria-label',heading.textContent);
    const issued=el('time',time(ctx.bundle.created));issued.dateTime=ctx.bundle.created;
    card.append(box('chat-card-heading',heading,issued));
    const scopeName=report.graph.payment_request?'整笔':'整版';
    const mark=ctx.row?el('span',scopeName+'建议','chat-verdict-scope'):
      glyph(result.verdict==='pass'?'shield-check':'clipboard-check');
    const verdict=box('payment-ai-result',mark,tag(result.verdict));
    appendHumanReview(verdict,result,'small');
    if (ctx.row) {
      const whole=action('查看'+scopeName,()=>{
        if (ctx!==current) return;
        PaymentRows.reveal('');
        const next=$('#chat-result article');
        if (next) {next.tabIndex=-1;next.focus({preventScroll:true});}
      },'text-button chat-whole');
      verdict.append(whole);
    }
    card.append(verdict);
    const metrics=box('chat-metrics'), list=box('chat-checks');
    let filter='', expanded=false;
    function fill() {
      const pending=priorityFindings(findings);
      const matches=filter?findings.filter(f=>f.status===filter):(pending.length?pending:findings);
      list.replaceChildren();
      for (const f of expanded?matches:matches.slice(0,2)) list.append(checkDisclosure(ctx,f));
      if (!findings.length) list.append(el('p',ctx.row?'本版底稿没有单独归属本行的检查。':'本版底稿没有检查记录。','small'));
      if (matches.length>2) {
        const more=action(expanded?'收起检查':'展开其余 '+(matches.length-2)+' 项',()=>{
          expanded=!expanded;fill();list.querySelector('button')?.focus({preventScroll:true});
        },'text-button chat-more');
        more.setAttribute('aria-expanded',String(expanded));list.append(more);
      }
      for (const button of metrics.children) button.setAttribute('aria-pressed',String(button.dataset.status===filter));
    }
    for (const status of ['issue','risk','missing','ok']) {
      const button=action('',()=>{filter=filter===status?'':status;expanded=false;fill();},'chat-metric');
      button.dataset.status=status;button.disabled=!counts[status];
      button.append(el('strong',String(counts[status] || 0)),el('span',labels[status]));metrics.append(button);
    }
    card.append(metrics,list);fill();
    return card;
  }
  function showProgress(detail) {
    const host=$('#chat-result');
    let card=host.querySelector('.chat-progress');
    if (!card) {
      card=el('article','','chat-result-card chat-progress');
      const meter=el('progress');meter.max=100;meter.setAttribute('aria-label','付款审核完成进度');
      card.append(box('chat-card-heading',el('h3'),el('span')),meter,el('p'));
      host.replaceChildren(el('small','审核助手','chat-byline'),card);
    }
    const working=detail.status==='queued' || detail.status==='running';
    card.querySelector('h3').textContent=working?'付款审核进度':statusName(detail.status);
    const value=detail.progress, known=working && Number.isFinite(value) && value>=0 && value<=100;
    card.querySelector('.chat-card-heading span').textContent=known?value+'%':'';
    const meter=card.querySelector('progress');meter.hidden=!known;if (known) meter.value=value;
    card.querySelector('p').textContent=detail.message || (working?statusName(detail.stage):'等待出具审核结果。');
  }
  function answerCard(ctx,answer) {
    if (answer.kind==='summary') return resultCard(ctx);
    const card=box('chat-answer');
    if (answer.kind==='payment') {
      const instruction=ctx.bundle.report.graph.payment_request;
      card.append(el('strong','提单中的收款明细'),el('small','付款主体 · '+instruction.payer));
      for (const key of answer.rows) {
        const row=instruction.recipients[Number(key)-1];if (!row) continue;
        card.append(paperLink(ctx,'第 '+key+' 行 · '+row.name,{payrow:key}),
          el('p','¥'+PaymentApplication.display(PaymentApplication.cents(row.amount))+(row.reference?' · '+row.reference:'')));
      }
    } else if (answer.kind==='findings') {
      for (const id of answer.findings) {
        const f=ctx.findings.get(id);if (!f) continue;
        const check=box('chat-answer-check',findingLink(ctx,f),el('p',f.detail),...citations(ctx,f));
        check.dataset.chatFinding=f.id;card.append(check);
      }
    } else if (answer.kind==='evidence') {
      for (const ref of answer.facts) {
        const f=ctx.index.facts.get(ref);if (!f || ctx.row && !ctx.row.facts.includes(ref)) continue;
        const item=box('chat-answer-check',el('strong',f.label),el('small',statusName(f.status),'chat-proof-state'));
        item.append(el('blockquote',f.field.includes('account')?'账号见原页':f.source_line?.text || f.quote),
          paperLink(ctx,f.name+' · 第 '+f.page+' 页',{fact:f.id},'chat-source'));card.append(item);
      }
    } else card.append(el('p','这版底稿中没有足以回答这个问题的依据。'));
    return card;
  }
  function ready(ctx) {
    const pending=[...ctx.turns.values()].some(t=>t.status==='pending');
    return !!ctx.bundle && ctx.loaded && !ctx.sending && !pending;
  }
  function controls(ctx) {
    const enabled=ready(ctx);
    $('#chat-question').disabled=!ctx.bundle;
    $('#chat-send').disabled=!enabled || !$('#chat-question').value.trim();
    for (const b of $('#chat-prompts').children) b.disabled=!enabled;
  }
  function showJump() {
    const jump=$('#chat-result-jump'), log=$('.chat-scroll');
    const overflow=log.scrollHeight-log.clientHeight;
    const atReplies=log.scrollTop>0 && log.scrollTop>=Math.min($('#chat-result').offsetHeight,log.clientHeight/2,overflow-1);
    jump.hidden=!current?.bundle || !current.turns.size || overflow<=0;
    jump.textContent=atReplies?'查看审核卡':'最近问答';
    jump.dataset.target=atReplies?'result':'latest';
  }
  function scrollEnd() {const log=$('.chat-scroll');log.scrollTop=log.scrollHeight;showJump();}
  function paint(ctx,scroll=false) {
    const log=$('#chat-turns');log.replaceChildren();
    for (const t of [...ctx.turns.values()].sort((a,b)=>(a.seq ?? Infinity)-(b.seq ?? Infinity))) {
      const group=box('chat-turn',el('p',t.question,'chat-user'));
      group.dataset.key=t.key;
      if (t.status==='done') {
        const card=answerCard(ctx,t.answer);
        const receipt=el('details','','chat-receipt');
        receipt.append(el('summary','问答回执'),el('small',t.answer.model),el('code',t.answer.response_id));
        group.append(el('small','审核助手 · R'+ctx.rev,'chat-byline'),card,receipt);
      } else if (t.status==='pending') group.append(el('p','正在查阅底稿…','chat-pending'));
      else {
        const retry=action('重试',()=>send(ctx,t.question,t.key),'text-button');
        retry.disabled=!ready(ctx);group.append(box('chat-error',el('p',t.error),retry));
      }
      log.append(group);
    }
    $('#chat-older').hidden=!ctx.older;
    controls(ctx);if (scroll) scrollEnd();else showJump();
  }
  function listUrl(ctx,before) {
    const query=new URLSearchParams();
    if (ctx.row) query.set('payrow',ctx.row.key);
    if (before) query.set('before',String(before));
    return ctx.url+(query.size?'?'+query:'');
  }
  function notice(text,retry) {
    const node=$('#chat-status');node.textContent=text;node.classList.toggle('visually-hidden',text==='已回答');
    if (retry) node.append(action('重试',retry,'text-button'));
  }
  function poll(ctx) {
    clearTimeout(ctx.timer);
    if (!ctx.sending && [...ctx.turns.values()].some(t=>t.status==='pending')) {
      ctx.timer=setTimeout(()=>historyPage(ctx),2500);
    }
  }
  async function historyPage(ctx,before) {
    const log=$('.chat-scroll'), prior=log.scrollHeight, bottom=log.scrollHeight-log.scrollTop-log.clientHeight<35;
    try {
      const data=await api(listUrl(ctx,before),{signal:ctx.controller.signal});
      if (current!==ctx) return;
      if (data.sha256!==ctx.bundle.sha256) throw Error('对话所据的底稿版本已变化。');
      for (const t of data.turns) ctx.turns.set(t.key,t);
      if (!ctx.loaded || before) ctx.older=data.older;
      const initial=!ctx.loaded;ctx.loaded=true;paint(ctx,!initial && bottom && !before && ctx.turns.size>0);
      if (before) log.scrollTop+=log.scrollHeight-prior;
      notice('');poll(ctx);
    } catch (e) {
      if (current===ctx) notice(e.message,()=>historyPage(ctx,before));
    }
  }
  async function send(ctx,text,key=crypto.randomUUID()) {
    if (current!==ctx || !ready(ctx) || !text.trim()) return;
    const question=text.trim(), existing=ctx.turns.get(key);
    ctx.sending=true;ctx.turns.set(key,{...existing,key,question,status:'pending'});
    $('#chat-question').value='';notice('');paint(ctx,true);
    try {
      const data=await api(listUrl(ctx),{method:'POST',headers:{'Content-Type':'application/json'},signal:ctx.controller.signal,
        body:JSON.stringify({key,question})});
      if (ctx!==current) return;
      if (data.sha256!==ctx.bundle.sha256 || data.turn.key!==key) throw Error('回答与当前底稿不一致。');
      ctx.turns.set(key,data.turn);
      if (data.turn.status==='done') notice('已回答');
    } catch (e) {
      if (ctx!==current) return;
      ctx.turns.set(key,{...existing,key,question,status:'failed',error:e.message});
    } finally {
      if (ctx===current) {ctx.sending=false;paint(ctx,true);poll(ctx);}
    }
  }
  function closeDrawer() {
    const d=$('#payment-chat-drawer');
    if (d.open) d.close();
    $('#payment-chat').append($('#payment-chat-content'));
    $('#payment-chat-open').setAttribute('aria-expanded','false');
  }
  function initialize() {
    if (initialized) return;
    initialized=true;
    addEventListener('audit-account-change',clear);
    $('.chat-scroll').addEventListener('scroll',showJump,{passive:true});
    new ResizeObserver(showJump).observe($('.chat-scroll'));
    $('#chat-result-jump').onclick=()=>{
      const latest=$('#chat-result-jump').dataset.target==='latest';
      const target=latest?$('#chat-turns .chat-turn:last-child'):$('#chat-result article');
      const log=$('.chat-scroll');
      if (latest && target) log.scrollTop+=target.getBoundingClientRect().top-log.getBoundingClientRect().top-8;
      else log.scrollTop=0;
      if (target) {target.tabIndex=-1;target.focus({preventScroll:true});}
      showJump();
    };
    $('#payment-chat-open').onclick=()=>{
      const d=$('#payment-chat-drawer');
      d.append($('#payment-chat-content'));d.showModal();showJump();
      $('#payment-chat-open').setAttribute('aria-expanded','true');$('#chat-dismiss').focus();
    };
    $('#chat-dismiss').onclick=closeDrawer;
    $('#payment-chat-drawer').addEventListener('close',()=>{if (!$('#payment-chat-drawer').open) closeDrawer();});
    narrow.addEventListener('change',()=>{if (!narrow.matches) closeDrawer();dispatchEvent(new Event('payment-chat-visibility'));});
    $('#chat-compose').onsubmit=e=>{e.preventDefault();if (current) send(current,$('#chat-question').value);};
    $('#chat-question').oninput=()=>{if (current) controls(current);};
    $('#chat-question').onkeydown=e=>{
      if (e.key==='Enter' && !e.isComposing && e.keyCode!==229 && !e.shiftKey) {e.preventDefault();$('#chat-compose').requestSubmit();}
    };
    $('#chat-older').onclick=()=>{if (current) historyPage(current,Math.min(...[...current.turns.values()].map(t=>t.seq).filter(Number.isFinite)));};
  }
  function clear() {
    if (!current) return;
    current.controller.abort();clearTimeout(current.timer);current=null;closeDrawer();
    $('#payment-chat').hidden=true;$('#payment-chat-open').hidden=true;
    dispatchEvent(new Event('payment-chat-visibility'));
    for (const id of ['chat-result','chat-turns','chat-prompts','chat-scope','chat-status']) $('#'+id).replaceChildren();
    $('#chat-question').value='';
  }
  function render(detail,bundle) {
    if (detail.can_review===false || !(detail.payment_request || bundle?.payment_rows?.length)) {clear();return;}
    initialize();
    const rowKey=PaymentRows.scope()?.key || '', rev=bundle?.rev || 0;
    const key=[Team.current?.id,Team.session?.user?.id,detail.id,rev,bundle?.sha256,rowKey].join('/');
    if (current?.key===key) {
      if (!bundle) showProgress(detail);
      return;
    }
    current?.controller.abort();clearTimeout(current?.timer);
    const row=bundle?.payment_rows?.find(r=>r.key===rowKey);
    const rowNumber=row && bundle.payment_rows.indexOf(row)+1;
    const wholeLabel=(bundle?bundle.report.graph.payment_request:detail.payment_request)?'整笔付款':'全部凭证';
    const ctx={id:detail.id,key,rev,row,bundle,rowLabel:row?'第 '+rowNumber+' 行':wholeLabel,controller:new AbortController(),
      url:Team.cases()+'/'+detail.id+'/reports/'+rev+'/chat',turns:new Map(),older:false,loaded:false,sending:false};
    current=ctx;$('#payment-chat').hidden=false;$('#payment-chat-open').hidden=false;
    dispatchEvent(new Event('payment-chat-visibility'));
    const recipient=row && bundle.report.graph.payment_request?.recipients[rowNumber-1];
    $('#chat-scope').textContent=[ctx.rowLabel,recipient?.name,rev?'R'+rev:''].filter(Boolean).join(' · ');
    $('#chat-question').value='';$('#chat-question').placeholder=row?'询问这行付款…':wholeLabel==='整笔付款'?'询问这笔付款…':'询问这版凭证…';
    $('#chat-turns').replaceChildren();$('#chat-prompts').replaceChildren();$('#chat-older').hidden=true;notice('');
    if (bundle) {
      ctx.index=graphIndex(bundle.report.graph);
      const allowed=row && new Set([...row.checks,...row.terms || []]);
      ctx.findings=new Map(bundle.report.findings.filter(f=>!allowed || allowed.has(f.id)).map(f=>[f.id,f]));
      $('#chat-result').replaceChildren(el('small','审核助手 · R'+rev,'chat-byline'),resultCard(ctx));
      const prompts=row?['这行为什么要复核？','需要补哪些原件？']:['有哪些风险？','需要补哪些原件？'];
      for (const prompt of prompts) $('#chat-prompts').append(action(prompt,()=>send(ctx,prompt),'chat-prompt'));
      historyPage(ctx);
    } else showProgress(detail);
    controls(ctx);$('.chat-scroll').scrollTop=0;showJump();
  }
  return {render,clear};
})();
