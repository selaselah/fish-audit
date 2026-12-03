import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {accessibility,browserInput,inspect,openFeedback,size} from './review-screen.mjs';

export async function checkInspection(ctx,id,wid) {
  const {root,call,evaluate,wait,scratch}=ctx,q=s=>'document.querySelector('+JSON.stringify(s)+')';
  const input=browserInput(ctx),click=s=>input.click(q(s));
  const base=(wid?'/w/'+wid:'')+'/workpaper/'+id,api='/api'+(wid?'/w/'+wid:'')+'/cases/'+id+'/reports/';
  const report=await evaluate('fetch('+JSON.stringify(api+'1')+').then(r=>r.json())');
  const [first,second]=report.expense_review.groups;
  assert.ok(second && first.lines.length===2 && second.lines[0].description===first.lines[1].description);
  const [equipment,install]=first.lines,other=second.lines[0],problem=install.checks[1];
  const f=report.report.findings.find(f=>f.id===problem),scope='#chat-inspection .quality-scope select';
  const tab=key=>'#quality-tab-'+key;
  const pinned=async (key,section)=>{
    await wait(q(scope)+'?.value==='+JSON.stringify(key)+' && '+q(tab(section))+'?.getAttribute("aria-selected")==="true"','issued scope and tab '+key+' '+section);
  };
  async function choose(key) {
    await evaluate('(()=>{const s='+q(scope)+';s.value='+JSON.stringify(key)+';s.dispatchEvent(new Event("change"));})()');
  }
  async function feedback(note,label) {
    await openFeedback(ctx);await wait(q('#walk-dialog')+'?.open && '+q('#walk-location')+'?.textContent.includes('+JSON.stringify(label)+') && !'+q('#walk-save')+'.disabled','walkthrough identifies '+label);
    await evaluate(q('#walk-text')+'.value='+JSON.stringify(note));
    await click('#walk-save');await wait('!'+q('#walk-dialog')+'.open','walkthrough saved');
  }
  await size(ctx,1440);await call('Page.navigate',{url:root+base+'?rev=1'});
  await pinned('','attention');
  assert.equal(await evaluate('Number('+q(tab('attention')+' strong')+'.textContent)'),report.report.findings.filter(i=>i.status!=='ok').length);
  assert.equal(await evaluate('Number('+q(tab('rules')+' strong')+'.textContent)'),report.report.findings.length);
  await click('#payment-sheet [data-expense-row="'+install.key+'"] button');await pinned(install.key,'attention');
  assert.equal(await evaluate('Number('+q(tab('attention')+' strong')+'.textContent)'),1);
  assert.deepEqual(await evaluate('[...document.querySelectorAll("#quality-panel [data-chat-finding]")].map(el=>el.dataset.chatFinding)'),[problem]);
  await click(tab('rules'));await pinned(install.key,'rules');
  assert.deepEqual((await evaluate('[...document.querySelectorAll("#quality-panel [data-chat-finding]")].map(el=>el.dataset.chatFinding)')).sort(),[...install.checks].sort());
  await input.key('End');await pinned(install.key,'guidance');
  await click('.quality-guide summary');await wait(q('[data-guide-finding="'+problem+'"]')+'?.getClientRects().length','rule-backed installation instruction');
  assert.ok((await evaluate(q('.quality-guide')+'.textContent')).includes(f.basis));
  assert.equal(await evaluate(q('.quality-guide .expense-difference')+'.textContent'),'超出票面 ¥300.00');
  const native=install.sources[0];
  await click('.quality-guide [data-expense-source$="/l'+native.line+'"]');
  await wait(q('#page-content .located blockquote')+'?.textContent==='+JSON.stringify(native.quote),'guidance opens original invoice line');
  await click('#page-dialog [data-close]');await pinned(install.key,'guidance');
  await wait(q('.quality-guide[open] [data-guide-finding="'+problem+'"]')+'?.getClientRects().length','return to the same guide');
  await wait(q('#payment-original')+'.dataset.reviewPage==='+JSON.stringify(native.doc+'/p'+native.page)+' && '+q('#payment-original .original-status')+'.textContent.includes('+JSON.stringify(native.line+' 行')+')','invoice stays on the same line in the workbench');
  await inspect(ctx,1440,'.quality-guide[open]','payment-guidance');
  await click('[data-guide-finding="'+problem+'"]');
  await pinned(install.key,'attention');await wait(q('#qc-'+problem)+'?.parentElement.open','action opens issued rule');
  assert.equal(await evaluate(q('#qc-'+problem)+'?.parentElement.querySelector(".finding-detail").textContent'),f.detail);
  await choose(other.key);
  await wait(q(scope)+'?.value==='+JSON.stringify(other.key)+' && '+q('#payment-sheet')+'.dataset.payrow==="2"','same fee title under different payee');
  await click(tab('rules'));await pinned(other.key,'rules');
  assert.deepEqual((await evaluate('[...document.querySelectorAll("#quality-panel [data-chat-finding]")].map(el=>el.dataset.chatFinding)')).sort(),[...other.checks].sort());
  assert.equal(await evaluate(q('#quality-panel')+'.textContent.includes("超出票面 ¥300.00")'),false);
  await size(ctx,390);await call('Page.reload',{ignoreCache:true});
  await wait(q('#payment-chat-drawer')+'?.open && '+q(scope)+'?.value==='+JSON.stringify(other.key),'mobile deep link returns to the same payee and fee');
  await feedback('演练：仅核对第二个收款人的安装费。','全部规则');
  await choose(equipment.key);await click(tab('attention'));await pinned(equipment.key,'attention');
  assert.equal(await evaluate(q(tab('attention')+' strong')+'.textContent'),'0');
  assert.ok(await evaluate('!'+q('#quality-panel [data-chat-finding]')));
  await choose('');await click(tab('guidance'));await pinned('','guidance');
  const h01=report.report.findings.find(check=>check.rule==='H01'),h02=report.report.findings.find(check=>check.rule==='H02');
  for(const [check,excerpt] of [[h01,'待盖章'],[h02,'不合格，安装待整改']]) {
    const guide='.quality-guide[data-guide-ids~="'+check.id+'"]';
    await click(guide+' summary');await wait(q(guide+' [data-guide-source]')+'?.getClientRects().length','contract or acceptance document identified');
    assert.ok((await evaluate(q(guide)+'.textContent')).includes(excerpt));
    const source=await evaluate('[...'+q(guide)+'.querySelectorAll(".quality-guide-proof")].find(p=>p.textContent.includes('+JSON.stringify(excerpt)+')).querySelector("a").dataset.guideSource');
    await click('[data-guide-source="'+source+'"]');await wait(q('#page-dialog')+'?.open && '+q('#page-content .located')+'?.dataset.fact==='+JSON.stringify(source),'original field of '+excerpt);
    await click('#page-dialog [data-close]');
    await pinned('','guidance');
    await wait(q('#payment-chat-drawer')+'?.open && '+q(guide)+'?.open','original closes back to its whole-payment guidance');
    assert.equal(await evaluate(q('#payment-original')+'.dataset.reviewFact'),source);
  }
  await click('[data-open-payment-report]');
  const modal='#quality-report-dialog',reader=modal+' article[data-payment-report]';
  await wait(q(reader)+'?.dataset.paymentReport==='+JSON.stringify(report.sha256),'archived report matches R1');
  await wait(q(modal+' #page-tools-toggle')+'?.getClientRects().length && '+q(modal+' #walk-launch')+'?.getClientRects().length','feedback and debug remain in the report');
  await click(modal+' #page-tools-toggle');
  await wait(q(modal+' #page-tools[open] .page-diagnostics')+'?.textContent.includes("quality-report-dialog")','debug inspects the active report');
  await click(modal+' #page-tools-toggle');
  assert.equal(await evaluate(q(reader)+'?.querySelectorAll(".report-party").length'),2);
  assert.equal(await evaluate(q(reader)+'?.querySelectorAll(".report-rule").length'),report.report.findings.length);
  await click(modal+' nav a[href="#report-rules"]');
  await wait('document.activeElement?.id==="report-rules"','report table of contents moves keyboard focus');
  const rule=modal+' .report-rule[data-rule="'+problem+'"]';
  await click(rule+' summary');
  assert.ok((await evaluate(q(rule)+'.textContent')).includes(native.line+' 行'));
  await inspect(ctx,390,rule,'payment-audit-report');
  await feedback('演练：这条意见指向 R1 的规则与依据章节。','规则与依据');
  assert.ok(await evaluate(q(modal)+'.open'),'global feedback returns to report');
  const docUrl=await evaluate(q(modal+' [target="_blank"]')+'.href');
  const mdUrl=await evaluate(q(modal+' [download]')+'.href');
  const fetchText=url=>evaluate('fetch('+JSON.stringify(url)+').then(async r=>[r.status,await r.text(),r.headers.get("X-Workpaper-SHA256")])');
  const [htmlCode,standalone,htmlHash]=await fetchText(docUrl),[mdCode,markdown,mdHash]=await fetchText(mdUrl);
  assert.equal(htmlCode,200);assert.equal(mdCode,200);assert.equal(mdHash,report.sha256);assert.equal(htmlHash,report.sha256);
  for(const body of [standalone,markdown]) {
    assert.ok(body.includes('5,380.00 CNY'));assert.ok(body.includes(f.detail));assert.ok(body.includes(other.description));
    assert.ok(body.includes('待盖章'));assert.ok(body.includes(report.sha256));
  }
  await call('Browser.grantPermissions',{origin:root,permissions:['clipboardReadWrite','clipboardSanitizedWrite']});
  await input.click('[...document.querySelectorAll("#quality-report-dialog button")].find(b=>b.textContent==="复制全文")');
  await wait(q(modal+' [role=status]')+'?.textContent.includes("已复制")','copy complete');
  assert.equal(await evaluate('navigator.clipboard.readText()'),markdown);
  await click(modal+' [download]');
  const file=join(scratch,'fish-audit-'+id.slice(0,10)+'-R1.md');
  let downloaded;
  for(let i=0;i<50 && !downloaded;i++) {
    try{downloaded=await readFile(file);}catch{await new Promise(resolve=>setTimeout(resolve,60));}
  }
  assert.ok(downloaded);assert.equal(createHash('sha256').update(downloaded).digest('hex'),createHash('sha256').update(markdown).digest('hex'));
  await click(modal+' [aria-label="关闭付款审核报告"]');
  await wait('!'+q(modal)+' && '+q('#payment-chat-drawer')+'.open','mobile reader closes back to inspection');
  const wrong=mdUrl.replace(report.sha256,'f'.repeat(64));
  assert.equal((await fetchText(wrong))[0],409);
  const history=await evaluate('api('+JSON.stringify('/api'+(wid?'/w/'+wid:'')+'/walkthrough')+')');
  const notes=history.notes;
  assert.ok(notes.some(n=>n.context.quality_fee===other.key && n.context.payrow==='2' && n.context.quality_tab==='rules'));
  const saved=notes.find(n=>n.context.quality_report===report.sha256);
  assert.equal(saved.context.report_section,'report-rules');
  const route=root+'/app#'+(wid?'w/'+wid+'/':'')+'case/'+id+'?rev=1&quality_report='+saved.context.quality_report+'&report_section='+saved.context.report_section;
  await call('Page.navigate',{url:route});await wait(q(reader)+'?.dataset.paymentReport==='+JSON.stringify(report.sha256)+' && document.activeElement?.id==="report-rules"','saved feedback restores exact report and chapter');
  await click(rule+' summary');await click(rule+' [data-report-finding]');
  await pinned(install.key,'attention');await wait(q('#qc-'+problem)+'?.parentElement.open','report opens action on the issued expense');
  await call('Page.navigate',{url:root+base+'?rev=1&quality_report='+'f'.repeat(64)});
  await wait(q(modal+' [role=status]')+'?.textContent.includes("不一致") && !'+q(reader),'changed hash cannot silently open a different report');
  await click(modal+' [aria-label="关闭付款审核报告"]');
  const mixed=new URL(root+base+'?rev=1&payrow=2&quality_tab=rules&quality_fee='+encodeURIComponent(install.key));
  assert.equal((await fetch(mixed,{redirect:'manual'})).status,400);
  const direct=root+'/app#'+(wid?'w/'+wid+'/':'')+'case/'+id+mixed.search;
  await call('Page.navigate',{url:direct});await wait(q('#chat-inspection')+'?.textContent.includes("无法定位")','mixed payee/fee never becomes a whole-payment verdict');
  await call('Page.navigate',{url:docUrl});await wait(q('article[data-payment-report]')+'?.dataset.paymentReport==='+JSON.stringify(report.sha256),'standalone R1 report');
  for(const width of [320,390,620,768,1024,1440]) await size(ctx,width);
  const contractRule='.report-rule[data-rule="'+h01.id+'"]';
  await click(contractRule+' summary');await accessibility(ctx,'standalone payment R1');
  const signedOriginal='[...document.querySelectorAll('+JSON.stringify(contractRule+' .report-proof')+')].find(p=>p.textContent.includes("待盖章")).querySelector("a")';
  const ref=await evaluate('new URL('+signedOriginal+'.href).searchParams.get("review_ref")');
  await input.click(signedOriginal);
  await wait(q('#page-dialog')+'?.open && '+q('#page-content .located')+'?.dataset.fact==='+JSON.stringify(ref),'standalone report cites the issued original contract field');
  console.log('PASS · 同名费用独立质检、合同和验收原文、R1 报告和 MD、章节回访与六种屏宽');
}
