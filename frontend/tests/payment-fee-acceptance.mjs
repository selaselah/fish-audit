import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import {controls,submitPayment} from './payment-service-period.mjs';
import {inspect,openPageTools,size} from './review-screen.mjs';
import {checkReceiptOriginal} from './payment-page-citations.mjs';
import {revisitRequirement,revisitSource} from './return-requirement-location.mjs';

const js=JSON.stringify,q=s=>'document.querySelector('+js(s)+')';

export async function checkFeeAcceptance(ctx,fixture) {
  const {root,call,evaluate,wait}=ctx,{click,fill}=controls(ctx),wid=fixture.workspace;
  const table=fixture.acceptanceTable,firstResult=table?'待复验':'不合格';
  const feeName=fixture.request.recipients[0].expenses[1].description;
  const shot=name=>(table?'acceptance-table-':'')+name;
  if(process.env.AUDIT_UI_SHOTS) await mkdir(process.env.AUDIT_UI_SHOTS,{recursive:true});
  const id=await submitPayment(ctx,{...fixture,localEmployee:table && !wid}),prefix=wid?'/w/'+wid:'',api='/api'+prefix+'/cases/';
  const paper=k=>root+prefix+'/workpaper/'+k;
  const login=async role=>{
    if(!wid) return;
    await evaluate('post("/api/auth/login",'+js({login:'expense-'+role,password:'synthetic-expenses-17'})+')');
    await evaluate('Team.load()');
  };
  await call('Page.navigate',{url:paper(id)});
  await wait('state.detail?.id==='+js(id)+' && state.bundle?.rev===1','issued service receipt',90000);
  if(fixture.paymentMail) {
    const docs=await evaluate('state.bundle.report.graph.documents');
    assert.deepEqual(docs.slice(1).map(d=>[d.name,d.mail_source.part]),[['付款依据.pdf','3'],['付款依据.pdf','4']]);
    assert.notEqual(docs[1].sha256,docs[2].sha256);
    assert.ok(await evaluate('state.bundle.report.findings.some(f=>f.rule==="F15" && f.status==="risk")'));
    const group='#payment-original [data-mail-group="'+docs[1].mail_source.sha256+'"]';
    await wait(q(group)+'?.getClientRects().length','mail group on the review desk');
    assert.deepEqual(await evaluate('[...'+q(group)+'.querySelectorAll("[data-payment-file]")].map(b=>b.dataset.paymentFile)'),['d02','d03']);
    await call('Page.navigate',{url:paper(id)+'?rev=1&quality_tab=rules'});
    await wait('state.bundle?.report.case_id==='+js(id),'whole payment mail rule');
    const mailId=await evaluate('state.bundle.report.findings.find(f=>f.rule==="F15").id');
    await fill('#chat-inspection [aria-label="按质检结论筛选"]','risk');
    const mailCard='#chat-inspection [data-chat-finding="'+mailId+'"]';
    await click(mailCard+' > summary');
    await wait(q(mailCard+' .payment-mail-proof blockquote')+'?.innerText.includes("现场联调复验")','F15 quotes the submitted correspondence');
    await click(mailCard+' [data-mail-source]');
    await wait(q('#payment-mail-dialog[open] ol')+'?.innerText.includes("现场联调复验")','open original from F15');
    await click('#payment-mail-dialog [aria-label="关闭原始邮件"]');
    await call('Page.navigate',{url:paper(id)+'?rev=1&source_mail='+docs[1].mail_source.sha256});
    await wait(q('#payment-mail-dialog[open] ol')+'?.innerText.includes("现场联调复验")','report deep link opens the issued source');
    await click('#payment-mail-dialog [aria-label="关闭原始邮件"]');
  }
  const f=await evaluate('state.bundle.report.findings.filter(f=>f.rule==="F14")');
  assert.deepEqual(f.map(x=>x.fee_acceptance.state),['confirmation',table?'pending':'failed','identity']);
  const fee=f[1].fee_acceptance.expense;
  const src=await evaluate('state.bundle.acceptance_sources['+js(f[1].id)+'].find(s=>s.section==="subject")');
  await checkReceiptOriginal(ctx,src,f);
  const href=paper(id)+'?'+new URLSearchParams({rev:1,payrow:'1',quality_fee:fee,quality_tab:'rules'});
  const card='#chat-inspection [data-chat-finding="'+f[1].id+'"]',pane=card+' [data-receipt-finding]';
  const scope=await evaluate('state.bundle.report.findings.find(f=>f.rule==="F13" && f.delivery_scope.expense==='+js(fee)+')');
  for(const width of [1440,390]) {
    await size(ctx,width);
    await call('Page.navigate',{url:href});
    await wait(q(card)+'?.getClientRects().length','issued expense card');
    if(!await evaluate(q(card)+'.open')) await click(card+' > summary');
    await wait(q(pane)+'?.innerText.includes('+js(firstResult)+')','selected item verdict visible');
    if(fixture.paymentMail) {
      const jump=pane+' [data-mail-part="4"]',dialog='#payment-mail-dialog[open]';
      await click(jump);
      await wait(q(dialog+' ol')+'?.innerText.includes("安装费须经现场联调复验")','verified source email body');
      const names=await evaluate('[...'+q(dialog)+'.querySelectorAll(".payment-mail-members a")].map(a=>[a.textContent,new URL(a.href).searchParams.get("attachment")])');
      assert.deepEqual(names,[['第 3 项 · 付款依据.pdf','3'],['第 4 项 · 付款依据.pdf','4']]);
      await fill(dialog+' .payment-mail-body select','2');
      await wait(q(dialog+' ol')+'?.children.length===2','HTML alternative normalized without running HTML');
      await wait(q(dialog+' [data-modal-tools-host] #walk-launch')+'?.getClientRects().length','feedback available inside mail dialog');
      await inspect(ctx,width,dialog,shot('payment-mail-source'));
      await click(dialog+' [aria-label="关闭原始邮件"]');
      assert.ok(await evaluate(q(card)+'.open'));
    }
    const body=await evaluate(q(pane)+'.innerText');
    if(table) {
      assert.equal(src.rects.length,3);
      assert.deepEqual([src.table.subject,src.table.result,src.table.note],[feeName,firstResult,'现场联调未完成']);
      assert.ok(body.includes(src.table.note));
    } else assert.ok(body.includes(src.quote) && body.includes('沈妍') && body.includes('2026-11-27'));
    assert.ok(!body.includes(fixture.request.recipients[0].expenses[0].description));
    const contract=pane+' [data-receipt-contract="'+scope.id+'"]';
    await click(contract+' > summary');
    const clause=await evaluate('state.bundle.delivery_sources['+js(scope.id)+'].find(s=>s.section==="clause")');
    const clauseLink=contract+' [data-scope-source="'+clause.ref+'"]';
    await wait(q(clauseLink)+'?.getClientRects().length','contract quoted under this receipt');
    const url=new URL(await evaluate(q(clauseLink)+'.href'));
    assert.equal(url.searchParams.get('expense_rule'),scope.id);
    assert.equal(url.searchParams.get('expense'),fee);
    await inspect(ctx,width,pane,shot('per-fee-acceptance'));
    if(table) {
      const before=await evaluate('location.href');
      if(width===390) await evaluate('('+function(path) {
        const fetchPage=window.fetch;
        window.fetch=async (...args)=>{
          const response=await fetchPage(...args);
          if(!document.querySelector('#page-dialog').open || new URL(args[0],location.href).pathname!==path) return response;
          window.fetch=fetchPage;
          return new Promise(resolve=>{window.finishContractImage=()=>resolve(response);});
        };
      }.toString()+')('+js(api+id+'/documents/'+clause.doc+'/pages/'+clause.page)+')');
      await click(clauseLink);
      await wait(q('#page-dialog[open] .located[data-source-ref="'+clause.ref+'"]')+'?.textContent.includes('+js(clause.quote)+')','same-fee original contract clause');
      if(width===390) {
        await wait('typeof window.finishContractImage==="function"','physical contract page held');
        const bounds=q('#page-dialog [aria-label="关闭原件"]')+'.getBoundingClientRect().toJSON()';
        const initial=await evaluate(bounds);
        await evaluate('window.finishContractImage();delete window.finishContractImage');
        await wait(q('#page-dialog [data-page-sha256="'+clause.page_sha256+'"]'),'contract page decoded');
        assert.deepEqual(await evaluate(bounds),initial,'close stays at the same position while the contract page loads');
      }
      await click('#page-dialog [aria-label="关闭原件"]');
      await wait('location.href==='+js(before)+' && '+q(contract)+'?.open && '+q(card)+'?.open','close contract and continue the receipt');
      assert.equal(await evaluate('document.activeElement.dataset.scopeSource'),clause.ref);
    }
    await click(pane+' [data-scope-source="'+src.ref+'"]');
    const located='#page-dialog[open] .located[data-source-ref="'+src.ref+'"]';
    await wait(q(located)+'?.textContent.includes('+js(src.quote)+')','verified physical receipt line');
    await wait(q('#page-dialog [data-page-sha256="'+src.page_sha256+'"]'),'verified full page');
    if(width===390) {
      await openPageTools(ctx);
      assert.ok(await evaluate(q('#walk-launch')+'.getClientRects().length'));
      if(!wid) assert.ok(await evaluate(q('#desk-debug')+'.getClientRects().length'));
      await click('#page-tools-toggle');
    }
    await inspect(ctx,width,located,shot('per-fee-acceptance-original'));
  }
  await size(ctx,1440);await call('Page.navigate',{url:href});
  await wait(q(card)+'?.getClientRects().length','open parent fee');
  if(!await evaluate(q(card)+'.open')) await click(card+' > summary');
  await click(pane+' [data-return-expense="'+fee+'"]');
  await wait(q('#review-dialog[open] #review-return-target')+'?.innerText.includes('+js(feeName)+')','draft scoped return');
  assert.equal(await evaluate('state.detail.decisions.length'),0);
  if(!wid) await fill('#reviewer','合成财务');
  await click('#submit-review');
  await wait('state.detail.decisions.some(d=>d.return_target?.expense==='+js(fee)+')','finance signed target');
  if(table) {
    const frozen=await evaluate('state.detail.decisions.find(d=>d.return_target).return_target.sources');
    assert.equal(frozen.length,2);
    if(fixture.paymentMail) assert.deepEqual(frozen.map(s=>s.mail_source.part),['4','4']);
    assert.equal(frozen[0].quote,src.quote);
    assert.equal(frozen[1].line,src.table.header);
    assert.deepEqual(frozen.map(s=>s.section),['subject','table_header']);
    assert.ok(frozen[1].quote.includes('整改事项'));
  }
  await login('employee');
  if(table) {
    await call('Page.navigate',{url:root+'/app#'+(wid?'w/'+wid+'/':'')+'reimbursements'});
    const notice='#reimbursements [data-returned-payment="'+id+'"]';
    await wait(q(notice)+'?.innerText.includes("现场联调未完成")','employee home shows the signed installation return');
    await click(notice);
    await wait('state.detail?.id==='+js(id)+' && state.detail.can_review===false','employee can read the return under own identity');
  } else if(wid) {
    await call('Page.navigate',{url:root+'/app#w/'+wid+'/reimbursements'});
    const myPayments='#reimbursements .claim-secondary-link';
    await wait(q(myPayments)+'?.getClientRects().length','employee payment history from reimbursement home');
    await click(myPayments);
    const own='#case-list a[href="/w/'+wid+'/workpaper/'+id+'"]';
    await wait(q(own)+'?.getClientRects().length','returned item in employee payment history');
    await click(own);
  } else {
    await call('Page.navigate',{url:paper(id)});
  }
  await wait(q('#supplement-family [data-return-expense="'+fee+'"]')+'?.getClientRects().length','employee can see targeted fee');
  if(wid) assert.equal(await evaluate('fetch('+js(api+id+'/reports/1')+').then(r=>r.status)'),403);
  await click('#supplement-family .panel-head button');
  await wait(q('#upload-dialog[open] #return-expense')+'?.innerText.includes('+js(feeName)+')','returned payment intake');
  if(table) {
    const labels=await evaluate('[...'+q('#return-expense')+'.querySelectorAll(".return-source summary")].map(s=>s.textContent)');
    assert.ok(labels[0].startsWith('本项验收明细') && labels[1].startsWith('对应表头'));
  }
  await size(ctx,390);await click('#return-expense .return-source summary');
  await wait(q('#return-expense figure img')+'?.naturalWidth>0','employee opened signed original page');
  if(fixture.paymentMail) {
    await click('#return-expense .return-source[open] [data-mail-part="4"]');
    await wait(q('#payment-mail-dialog[open] ol')+'?.innerText.includes("安装费须经现场联调复验")','employee can read returned source under own identity');
    await click('#payment-mail-dialog [aria-label="关闭原始邮件"]');
  }
  assert.ok(await evaluate(q('#return-expense figure span')+'!==null'));
  assert.equal(await evaluate(q('#return-expense figure')+'.querySelectorAll("span").length'),src.rects.length);
  await inspect(ctx,390,'#return-expense figure',shot('employee-returned-receipt'));
  await size(ctx,1440);await click('#retain-files input[value="d03"]');
  await fill('#supplement-note',feeName+'已完成第一批验收。请核对补交的记录和剩余交付。');
  const {root:dom}=await call('DOM.getDocument');
  const {nodeId}=await call('DOM.querySelector',{nodeId:dom.nodeId,selector:'#upload-files'});
  await call('DOM.setFileInputFiles',{nodeId,files:[fixture.replacement]});
  assert.ok(await evaluate(q('#upload-form')+'.checkValidity()'),'valid resubmission');
  await click('#submit-files');
  await wait('Team.route().page.startsWith("case/") && Team.route().page!=="case/'+id+'" || '+q('#upload-error')+'.textContent','submitted the amendment');
  assert.equal(await evaluate(q('#upload-error')+'.textContent'),'');
  const child=await evaluate('Team.route().page.slice(5)');
  await login('auditor');
  await call('Page.navigate',{url:paper(child)});
  await wait('state.detail?.id==='+js(child)+' && state.bundle?.report.supplement?.expense_followup','issued comparison for the replacement',90000);
  if(fixture.paymentMail) {
    const mails=await evaluate('state.bundle.report.graph.payment_mail.messages');
    assert.deepEqual(mails.map(m=>m.attachments.map(a=>[a.part,a.doc||null])),[[['3','d02'],['4',null]],[['2','d03']]]);
    assert.notEqual(mails[0].sha256,mails[1].sha256);
  }
  const follow=await evaluate('state.bundle.report.supplement.expense_followup');
  assert.equal(follow.state,'matched');assert.equal(follow.status,'risk');
  assert.ok(follow.target.sources[0].quote.includes(firstResult) && follow.sources[0].quote.includes('部分验收'));
  if(table) assert.ok(follow.sources[0].quote.includes('操作培训记录待补'));
  const cur=paper(child)+'?'+new URLSearchParams({rev:1,payrow:'1',quality_fee:fee,quality_tab:'rules'});
  await call('Page.navigate',{url:cur});
  const diff='#chat-inspection [data-expense-followup="matched"]';
  await wait(q(diff)+'?.innerText.includes("部分验收")','child comparison in right sidebar');
  const summary='#chat-inspection .quality-recheck';
  assert.equal(await evaluate(q(summary)+'.dataset.recheckScope'),fee);
  assert.equal(await evaluate(q(summary+' [data-recheck-count="attention"]')+'.innerText'),'仍有异常 1');
  await click(summary+' .recheck-jump');
  assert.equal(await evaluate(q(diff)+'===document.activeElement'),true);
  await revisitRequirement(ctx,{old:follow.target,current:follow.current.expense,basis:await evaluate('state.bundle.sha256'),originRev:1,facet:diff});
  assert.deepEqual(await evaluate('[...'+q(diff)+'.querySelectorAll(".return-version")].map(v=>v.querySelector("blockquote").textContent)'),[follow.target.sources[0].quote,follow.sources[0].quote]);
  await revisitSource(ctx,{card:diff,old:follow.target,current:follow.current.expense,basis:await evaluate('state.bundle.sha256'),
    token:'current.1',source:follow.sources[0],edition:1,fromQuote:true});
  await inspect(ctx,1440,diff,shot('finance-receipt-comparison'));
  for(const [finding,phrase] of [[follow.target.finding,firstResult],[follow.finding,'部分验收']]) {
    await call('Page.navigate',{url:cur});await wait(q(diff)+'?.getClientRects().length','both receipt versions');
    const side=phrase===firstResult?'previous.1':'current.1';
    const link=await evaluate(q(diff+' a[data-recheck-source="'+side+'"]')+'.href');
    await call('Page.navigate',{url:link});
    const selected='#page-dialog[open] .located[data-expense-rule="'+finding+'"]';
    await wait(q(selected)+'?.textContent.includes('+js(phrase)+')','historical and current source pinned to the fee');
    assert.equal(await evaluate(q(selected)+'.dataset.expenseRule'),finding);
  }
  console.log('逐项验收、财务退回、员工替换及两版验收原页回访通过 · '+(wid?'企业':'本机'));
}
