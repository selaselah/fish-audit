import assert from 'node:assert/strict';
import {browserInput,openFeedback,size} from './review-screen.mjs';

export async function checkOfficeOriginals(ctx,{id,base,employee,finance,shot,signed}) {
  const {evaluate,wait,call}=ctx,q=selector=>'document.querySelector('+JSON.stringify(selector)+')';
  const input=browserInput(ctx),click=selector=>input.click(q(selector));
  const reader='.visual-reader',notice='.claim-return-notice button',decision='#claim-decision';
  const quote='第二条　安装未通过，整改后复验。';
  const pageFigure=n=>reader+' figure[data-page="'+n+'"]';
  const next=reader+' [aria-label="下一页"]';
  async function employeeReturn(label) {
    await employee();
    await wait(q('.claim-row[href]')+'?.textContent.includes("待补件")','employee sees returned Office evidence');
    await click('.claim-row[href]');
    await wait(q(notice)+'?.textContent.includes('+JSON.stringify(label)+')','receipt identifies cited Office location');
    await click(notice);
  }
  async function resubmit(note,attach=false) {
    await click('.claim-return-notice a');await wait(q('#claim-form [name=note]')+'?.isConnected','employee opens correction');
    if(attach) {
      await evaluate(`(()=>{
        const files=document.querySelector('#claim-files'),transfer=new DataTransfer();
        transfer.items.add(new File([Uint8Array.from(atob(${JSON.stringify(signed)}),c=>c.charCodeAt(0))],'复验签收.pdf',{type:'application/pdf'}));
        files.files=transfer.files;files.dispatchEvent(new Event('change',{bubbles:true}));
        const choices=document.querySelectorAll('.claim-edit-row')[1].querySelectorAll('input[type=checkbox]');
        choices[choices.length-1].click();
      })()`);
    }
    await evaluate(q('#claim-form [name=note]')+'.value='+JSON.stringify(note));await click('#claim-form [type=submit]');
    await wait(q('#reimbursements .claim-status')+'?.textContent==="待审核"','corrected claim submitted');
    await finance();await call('Page.navigate',{url:base('reimbursement-review/'+id)});
    await wait(q(decision+' [value=approve]')+'?.getClientRects().length','finance opens the new submission');
    await click('.claim-line-tabs button:nth-child(2)');
  }
  async function returnWith(note) {
    assert.equal(await evaluate(q(decision+' [name=line]')+'.value'),'2');
    await evaluate(q(decision+' [name=note]')+'.value='+JSON.stringify(note));await click(decision+' [value=return]');
    await wait(q('#reimbursements .claim-status')+'?.textContent==="待补件"','finance sealed the cited layout');
  }
  await size(ctx,1024);await click('.claim-line-tabs button:nth-child(2)');
  await click('.claim-original button[data-ref$="/d06"]');
  await wait(q(reader)+'?.dataset.page==="1" && '+q(reader+' .claim-reader-position')+'.textContent.includes("/ 2 页")','Word paginates inline');
  await click(next);
  await wait(q(pageFigure(2)+' summary')+'?.isConnected','second Word page has printed-text locations');
  await click(pageFigure(2)+' summary');
  const clause='[...document.querySelectorAll('+JSON.stringify(pageFigure(2)+' .claim-office-lines li button')+')].find(b=>b.textContent==='+JSON.stringify(quote)+')';
  await wait('!!'+clause,'printed Chinese clause with verified geometry');await input.click(clause);
  const region=await evaluate(q(pageFigure(2)+' .claim-page-paper')+'.dataset.region');
  assert.match(region,/^\d+,\d+,\d+,\d+$/);
  await click('[data-cite-page="2"]');
  assert.match(await evaluate(q('.claim-citation')+'.textContent'),/原件含批注.*安装未通过/);
  await returnWith('请补第二条所需的复验记录');
  await employeeReturn('验收纪要.docx · Word 排版 · 第 2 页');await size(ctx,390);
  await wait(q(pageFigure(2)+' .claim-page-paper')+'?.dataset.region==='+JSON.stringify(region),'employee opens the same exact clause');
  await wait(q(reader+' .claim-office-excerpt span')+'?.textContent==='+JSON.stringify(quote),'signed clause is readable on mobile');
  assert.equal(await evaluate(q(reader+' .claim-reader-head .claim-office-note')+'.textContent'),'原件含批注');
  assert.ok(await evaluate(q(reader+' .claim-reader-toolbar a')+'.hasAttribute("download")'));
  await evaluate(q(reader)+'.scrollIntoView({block:"center",behavior:"instant"})');await shot('claim-word-clause-mobile');
  assert.ok(await evaluate('document.documentElement.scrollWidth<=innerWidth+1'));
  await resubmit('请结合会议演示文稿第 3 张复核安装情况。');
  await size(ctx,1440);await click('.claim-original button[data-ref$="/d07"]');
  await wait(q(reader)+'?.dataset.page==="1" && '+q(reader+' .claim-reader-position')+'.textContent.includes("/ 3 张")','all three slides include the hidden draft');
  await click(next);await wait(q(pageFigure(2))+'?.dataset.slideVisibility==="hidden" && '+q(reader)+'?.dataset.page==="2"','draft identified by native slide flag');
  const full='[...document.querySelectorAll(".visual-reader .claim-reader-toolbar button")].find(b=>b.textContent==="全屏")';
  await input.click(full);await wait(q('.claim-reader-dialog')+'?.open','slide opens in the shared full-screen reader');
  await wait(q(reader+' .claim-reader-head .claim-office-note')+'?.textContent==="隐藏幻灯片"','draft warning is visible above the slide');
  await evaluate(q(pageFigure(2))+'.scrollIntoView({block:"center",behavior:"instant"})');await shot('claim-hidden-slide');
  await openFeedback(ctx);
  await wait(q('#walk-location')+'?.textContent.includes("第 2 张幻灯片 · 隐藏幻灯片") && !'+q('#walk-save')+'.disabled','feedback identifies the hidden draft');
  await evaluate(q('#walk-text')+'.value="演练：此项意见指向第二张隐藏草稿。"');await click('#walk-save');
  await wait('!'+q('#walk-dialog')+'.open && '+q('.claim-reader-dialog')+'?.open','saved feedback returns to the open presentation');
  await input.click('[...document.querySelectorAll(".visual-reader .claim-reader-toolbar button")].find(b=>b.textContent==="收起")');
  await wait('!'+q('.claim-reader-dialog')+' && '+q(next)+'?.getClientRects().length && '+q(reader)+'.dataset.page==="2"','restored current slide in the inline reader');
  await click(next);await wait(q(pageFigure(3))+'?.dataset.slideVisibility==="shown"','current reinspection is slide three');
  await click('[data-cite-page="3"]');
  assert.match(await evaluate(q('.claim-citation')+'.textContent'),/复验会议.pptx · 第 3 张幻灯片/);
  await returnWith('第 3 张载明安装未通过，请提供双方签署的复验单。');
  await employeeReturn('第 3 张幻灯片');
  await wait(q(reader)+'?.dataset.page==="3" && '+q(pageFigure(3))+'?.dataset.slideVisibility==="shown"','employee opens the cited slide, without moving to the hidden draft');
  await resubmit('已提交双方复验签收单。',true);
  const approved='[...document.querySelectorAll(".claim-original")].find(r=>r.textContent.includes("复验签收.pdf"))?.querySelector("button")';
  await wait('!!'+approved,'signed reinspection attached to second expense only');
  await input.click(approved);await wait(q(reader+' img')+'?.alt.includes("复验签收.pdf") && '+q(reader)+'?.dataset.page==="1"','new reinspection original opened before approval');
  console.log('PASS · Word 原文和批注提示、隐藏幻灯片、员工回到同一条款与补交复验签收单');
}
