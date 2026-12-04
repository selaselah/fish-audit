import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {selectRecipientEntry,selectPaperView,accessibility,browserInput,openDebugIntake,openPageTools,size} from './review-screen.mjs';
import {checkFlatRows} from './payment-rows.mjs';

const q=selector=>'document.querySelector('+JSON.stringify(selector)+')';
const label=raw=>'¥'+new Intl.NumberFormat('zh-CN',{minimumFractionDigits:2,maximumFractionDigits:2}).format(Number(raw));

// Read-only walkthrough of the watermarked two-recipient payment and three-page combined attachment.
export async function checkPaymentRequest(ctx,id) {
  const {root,call,evaluate,wait}=ctx,{click}=browserInput(ctx);
  const response=await fetch(root+'/api/cases/'+id);
  assert.equal(response.status,200);
  const task=await response.json(), request=task.payment_request;
  assert.ok(task.title.startsWith('合成演练') && request.recipients.length===2);
  const rev=task.rev, paper=(await (await fetch(root+'/api/cases/'+id+'/reports/'+rev)).json()).report;
  const invoice=paper.graph.facts.find(f=>f.field==='buyer' && paper.graph.documents_by_kind.invoice.includes(f.unit || f.doc));
  assert.ok(invoice?.source_line?.rects?.length);
  assert.ok(paper.findings.some(f=>f.rule==='F02' && f.status==='missing' && f.evidence.includes('payment/recipient/2')));
  if (paper.graph.payment_contract_scope) {
    const edges=paper.graph.edges.filter(e=>e.type==='payment_contract_basis');
    assert.deepEqual(edges.map(e=>e.from),['payment/recipient/1']);
    assert.ok(paper.findings.some(f=>f.rule==='F04' && f.status==='missing' && f.evidence.includes('payment/recipient/2')));
  }
  async function image(name) {
    if (!process.env.AUDIT_UI_SHOTS) return;
    const capture=await call('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});
    await writeFile(join(process.env.AUDIT_UI_SHOTS,name+'.png'),Buffer.from(capture.data,'base64'));
  }
  const widths=[1440,1024,820,768,390,320];
  await call('Page.navigate',{url:root+'/app?walkat=payment-subnav#desk'});
  await wait(q('#queue-all strong')+'?.textContent.match(/^[0-9]/)','payment inbox');
  await wait(q('#queue-all')+'.classList.contains("walk-mark") && document.activeElement.id==="queue-all"','existing walkthrough returns to all payments');
  assert.equal(await evaluate(q('header #desk-banner h1')+'.textContent'),'财务审核工作台');
  assert.ok(await evaluate(q('#workspace-home')+'.innerText.trim()==="" && '+q('#workspace-home img')+'.naturalWidth>0 && '+q('#workspace-home')+'.ariaLabel.includes("首页")'));
  const sorting=q('#task-list-head #desk-sort');
  assert.ok(await evaluate(q('[data-column=time]')+'.contains('+sorting+') && !'+q('#desk-filters')));
  await evaluate(sorting+'.value="created";'+sorting+'.dispatchEvent(new Event("change",{bubbles:true}))');
  const recent=(await (await fetch(root+'/api/inbox?object=payment&sort=created')).json()).cases.map(item=>item.id);
  const visibleIds='[...document.querySelectorAll("#case-list [data-case-id]")].map(a=>a.dataset.caseId)';
  await wait('JSON.stringify('+visibleIds+')==='+JSON.stringify(JSON.stringify(recent)),'rows follow submission order');
  await call('Page.reload',{ignoreCache:true});
  await wait(sorting+'?.value==="created" && JSON.stringify('+visibleIds+')==='+JSON.stringify(JSON.stringify(recent)),'sort and rows survive reload');
  await evaluate(sorting+'.value="updated";'+sorting+'.dispatchEvent(new Event("change",{bubbles:true}))');
  assert.equal(await evaluate('document.title'),'财务审核工作台');
  assert.ok(await evaluate(q('#payment-subnav')+'.hidden && '+q('#connection')+'.dataset.payment==="true" && '+q('#connection')+'.hidden===('+q('#connection')+'.dataset.offline!=="true") && '+q('#queue-all')+'.closest(".board").contains('+q('#case-list')+')'));
  assert.equal(await evaluate(q('#desk-views [data-desk-view=list]')+'.ariaPressed'),'true');
  assert.equal(await evaluate(q('#new-case')+'.getClientRects().length'),0);
  assert.equal(await evaluate(q('#desk-object')+'.value'),'finance');
  const counts=(await (await fetch(root+'/api/inbox?object=payment')).json()).counts;
  for (const key of ['all','processing','pending_review','returned','approved']) {
    assert.equal(await evaluate(q('[data-metric='+key+'] strong')+'.textContent'),counts[key].toLocaleString('zh-CN'));
  }
  assert.equal(counts.all,counts.processing+counts.pending_review+counts.returned+counts.approved);
  for (const queue of ['processing','pending_review','returned','approved']) {
    await click(q('[data-metric='+queue+']'));
    await wait(q('[data-metric='+queue+']')+'.getAttribute("aria-pressed")==="true"','selected workflow queue');
    assert.equal(await evaluate(q('#queue-count')+'.textContent'),counts[queue].toLocaleString('zh-CN')+' 项');
  }
  await evaluate('location.hash="desk?object=legacy&queue=pending_review"');
  await wait(q('#desk-object')+'.value==="legacy" && '+q('#queue-pending-review')+'.ariaPressed==="true"','old-workpaper bookmark');
  await click(q('#desk-title-head'));
  await click(q('[data-column=title] .column-clear'));
  await wait(q('#desk-object')+'.value==="finance" && '+q('#queue-pending-review')+'.ariaPressed==="true"','clearing the title column keeps the other filters');
  await click(q('#queue-all'));
  await wait(q('#queue-all')+'.ariaPressed==="true"','return to all payment applications');
  assert.equal(await evaluate(q('#queue-count')+'.textContent'),counts.all.toLocaleString('zh-CN')+' 项');
  for(const width of widths) {
    await size(ctx,width);
    assert.ok(await evaluate('(()=>{const title=document.createRange();title.selectNodeContents('+q('#desk-banner h1')+');return title.getClientRects().length===1 && [...document.querySelectorAll("[data-column] summary")].filter(el=>el.getBoundingClientRect().width>0).length===4})()'),'single-line page title and four visible column menus at '+width);
    assert.ok(await evaluate(`(()=>{
      const strip=document.querySelector('#desk-metrics'), toggle=document.querySelector('#page-tools-toggle');
      const r=toggle.getBoundingClientRect();
      return strip.scrollWidth<=strip.clientWidth+1 && innerWidth-r.right<=24 && innerHeight-r.bottom<=24
        && r.width>=44 && r.height>=44 && toggle.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
    })()`),'page tools reachable in the lower right at '+width);
    assert.equal(await evaluate(q('#walk-launch')+'.getClientRects().length'),0);
    await openPageTools(ctx);
    assert.ok(await evaluate(q('#walk-launch')+'.getClientRects().length && '+q('#new-case')+'.getClientRects().length'));
    await browserInput(ctx).key('Escape');
    assert.equal(await evaluate('document.activeElement.id'),'page-tools-toggle');
    if (width<=390) {
      await evaluate('window.scrollTo({top:document.scrollingElement.scrollHeight,behavior:"instant"})');
      await click('[...document.querySelectorAll("#case-list [data-preview-case]")].at(-1)');
      await wait(q('#case-preview')+'.open','last task opens beside the floating tools');
      await click(q('#case-preview [data-close]'));
      await evaluate('window.scrollTo({top:0,behavior:"instant"})');
    }
    if (width===1440 || width===390) await accessibility(ctx,'财务审核工作台 '+width);
  }
  await size(ctx,1440);
  const change=async (selector,value,event='change')=>evaluate(q(selector)+'.value='+JSON.stringify(value)+';'+q(selector)+'.dispatchEvent(new Event('+JSON.stringify(event)+',{bubbles:true}))');
  for (const column of ['title','status','verdict','time']) {
    for (const direction of ['asc','desc']) {
      await click(q('#desk-'+column+'-head'));
      await click(q('[data-column='+column+'] [data-direction='+direction+']'));
      const params=new URLSearchParams({object:'payment',sort:column==='time'?'updated':column,dir:direction});
      const ids=(await (await fetch(root+'/api/inbox?'+params)).json()).cases.map(c=>c.id);
      await wait(q('[data-column='+column+']')+'.dataset.order==='+JSON.stringify(direction)+' && JSON.stringify('+visibleIds+')==='+JSON.stringify(JSON.stringify(ids)),'column order '+column+' '+direction);
    }
  }
  const row=(await (await fetch(root+'/api/inbox?object=payment&q='+id)).json()).cases[0];
  const day=new Date(row.created).toLocaleDateString('sv-SE',{timeZone:'Asia/Shanghai'});
  await click(q('#desk-title-head'));await change('#desk-title',row.title,'input');
  await wait(q('[data-column=title]')+'.dataset.filtered==="true"','literal title filter');
  await click(q('#desk-status-head'));await change('#desk-status',row.workflow_status);
  await click(q('#desk-verdict-head'));await change('#desk-verdict',row.verdict || 'pending');
  await click(q('#desk-time-head'));await change('#desk-sort','created');
  await change('#desk-from',day,'input');await change('#desk-to',day,'input');await click(q('#desk-dates button'));
  await click(q('#desk-title-head'));await click(q('[data-column=title] [data-direction=desc]'));
  await call('Page.reload',{ignoreCache:true});
  await wait('document.querySelectorAll("[data-column][data-filtered=true]").length===4 && '+q('#desk-sort')+'.value==="created" && '+q('[data-column=title]')+'.dataset.order==="desc" && '+visibleIds+'.includes('+JSON.stringify(id)+')','all four filters and the independent date field survive reload');
  await click(q('#desk-status-head'));await click(q('[data-column=status] .column-clear'));
  await wait('document.querySelectorAll("[data-column][data-filtered=true]").length===3 && '+q('#desk-status')+'.value==="all"','clearing one column keeps the other three');
  await evaluate('location.hash="desk"');
  await wait(q('#queue-count')+'.textContent==='+JSON.stringify(counts.all.toLocaleString('zh-CN')+' 项')+' && !document.querySelector("[data-filtered=true]")','all filters cleared at the desk entry');
  await openDebugIntake(ctx);
  await selectRecipientEntry(ctx);
  assert.equal(await evaluate('document.querySelectorAll("#payment-payer").length'),1);
  await evaluate(q('#payment-total')+'.value="0.30";'+q('#add-payee')+'.click()');
  await evaluate('[...document.querySelectorAll("#payment-rows [data-field=amount]")].forEach((el,i)=>{el.value=i?"0.20":"0.10";el.dispatchEvent(new Event("input",{bubbles:true}))})');
  assert.equal(await evaluate(q('#payment-balance')+'.textContent'),'已分配 ¥0.30');
  await evaluate(q('#payment-total')+'.value="0.29";'+q('#payment-total')+'.dispatchEvent(new Event("input",{bubbles:true}))');
  assert.equal(await evaluate(q('#payment-balance')+'.textContent'),'已分配 ¥0.30 · 差额 ¥−0.01');
  for (const width of [1440,390,320]) {
    await size(ctx,width);await checkFlatRows(ctx,'#payment-rows tr',2);
  }
  await click(q('#payment-rows tr:first-child .recipient-remove'));
  assert.equal(await evaluate(q('#payment-rows [data-field=name]')+'.getAttribute("aria-label")'),'第 1 行，收款人全称');
  assert.equal(await evaluate(q('#payment-rows [data-field=amount]')+'.value'),'0.20');
  await click(q('#apply .back'));
  await call('Page.navigate',{url:root+'/app?walkat=upload-title#apply?scope=travel'});
  await wait(q('#apply #upload-title')+'?.classList.contains("walk-mark") && document.activeElement.id==="upload-title" && '+q('#upload-profile')+'.value==="cn-travel-reimbursement/v1"','business note returns to the selected field and scope');
  await call('Page.navigate',{url:root+'/workpaper/'+id+'?rev='+rev});
  await wait(q('#payment-sheet')+'?.getClientRects().length && '+q('#version')+'?.value==='+JSON.stringify(String(rev)),'issued payment');
  assert.equal(await evaluate(q('#case-submitter')+'.textContent'),task.submitter_name);
  assert.equal(await evaluate(q('#case-department')+'.textContent'),task.submitter_department);
  assert.equal(await evaluate(q('#case-arrival')+'.dateTime'),task.created);
  assert.equal(await evaluate(q('#payment-request-payer')+'.textContent'),request.payer);
  assert.deepEqual(await evaluate('[...document.querySelectorAll(".payee-name > strong")].map(e=>e.textContent)'),request.recipients.map(r=>r.name));
  assert.deepEqual(await evaluate('[...document.querySelectorAll(".payee-amount > strong")].map(e=>e.textContent)'),request.recipients.map(r=>label(r.amount)));
  if (paper.graph.payment_contract_scope) {
    const scope=await evaluate(q('.performance-panel > p')+'.textContent');
    assert.ok(scope.includes(request.recipients[0].name) && !scope.includes(request.recipients[1].name));
  }
  await click('[...document.querySelectorAll("button")].find(e=>e.textContent==="审核本笔付款")');
  assert.equal(await evaluate(q('#review-title')+'.textContent'),'本笔付款审核');
  const lines=await evaluate('[...document.querySelectorAll(".review-payees tbody tr")].map(el=>el.textContent)');
  request.recipients.forEach((r,i)=>assert.ok(lines[i].includes(r.name) && lines[i].includes(label(r.amount))));
  for (const width of [1440,390,320]) {
    await size(ctx,width);await checkFlatRows(ctx,'.review-payees tbody tr',request.recipients.length);
  }
  await click(q('#review-dialog [data-close]'));
  for (const width of widths) {
    await size(ctx,width);
    if ([1440,390].includes(width)) {
      await evaluate('window.scrollTo({top:0,behavior:"instant"})');
      await image('payment-request-'+width);
      await click(q('#file-progress'));
      await wait(q('#checkpoint-dialog')+'.open','file processing record');
      await image('processing-records-'+width);
      await click(q('#checkpoint-dialog [data-close]'));
    }
  }
  await selectPaperView(ctx,'evidence');
  await wait(q('.attachment-plane img')+'?.naturalWidth>0','preview first page');
  for (const width of widths) {
    await size(ctx,width);
    await click(q('#attachment-keys summary'));
    await wait(q('#attachment-keys')+'.open && '+q('[data-attachment-fact]')+'?.getClientRects().length','searchable original fields');
    const field=q('#attachment-keys input');
    await evaluate(field+'.value="发票抬头";'+field+'.dispatchEvent(new Event("input"))');
    await click(q('[data-attachment-fact="'+invoice.id+'"]'));
    await wait(q('.attachment-plane img')+'?.naturalWidth>0 && '+q('.attachment-caption')+'.textContent.includes("发票抬头")','invoice page loaded');
    assert.equal(await evaluate(q('#attachment-page')+'.value'),String(invoice.page));
    assert.equal(await evaluate(q('.archive-open[aria-pressed=true]')+'.dataset.attachment'),invoice.doc);
    assert.equal(await evaluate('document.querySelectorAll(".attachment-plane svg rect").length'),invoice.source_line.rects.length);
    if ([1440,390].includes(width)) {
      assert.equal(new URLSearchParams((await evaluate('location.hash')).split('?')[1]).get('preview'),invoice.id);
      await call('Page.reload',{ignoreCache:true});
      await wait(q('#attachment-preview')+'?.dataset.preview==='+JSON.stringify(invoice.id)+' && '+q('.attachment-caption')+'?.textContent.includes("发票抬头")','reload into the invoice field');
      assert.equal(await evaluate(q('#attachment-page')+'.value'),String(invoice.page));
      assert.equal(await evaluate(q('#page-dialog')+'.open'),false);
      assert.equal(await evaluate('document.querySelectorAll(".attachment-plane svg rect").length'),invoice.source_line.rects.length);
      await accessibility(ctx,'双栏原件与发票抬头 '+width);
      await evaluate(q('.attachment-workspace')+'.scrollIntoView({block:"start",behavior:"instant"})');
      await image('payment-sources-'+width);
    }
  }
  console.log('PASS · 一笔付款、多个收款人、分币差额、整笔签收、处理记录、六种屏宽及合订原件页行导航');
}
