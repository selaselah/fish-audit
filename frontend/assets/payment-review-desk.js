// Keep the submitted payment, the original page and the human decision accessible on every workpaper tab.
const PaymentReviewDesk = (() => {
  let sourceKey, outcomeKey, stream, transcript, overlay, selectPage, fields, selectedReceipt, activeExpense, priorReader;

  function clear() {
    priorReader?.abort();priorReader=null;
    fields?.dispose();
    overlay?.dispose();overlay=null;
    stream?.dispose();stream=null;transcript?.dispose();transcript=null;selectPage=null;fields=null;sourceKey=null;outcomeKey=null;
    selectedReceipt=null;activeExpense=null;
    const info=$('#payment-information');
    if (info.closest('#payment-original')) $('#payment-original').after(info);
    if ($('#payment-outcome').parentElement!==$('#payment-review-desk')) $('#payment-sheet').after($('#payment-outcome'));
    $('#payment-review-desk').classList.remove('combined');
    for (const id of ['payment-original','payment-information','payment-outcome']) {
      const panel=$('#'+id);panel.hidden=true;panel.replaceChildren();
      delete panel.dataset.reviewPage;delete panel.dataset.reviewFact;
    }
  }

  function originals(detail,bundle,scope) {
    const panel=$('#payment-original'), graph=bundle?.report.graph;
    const desk=state.tab==='report' && !!bundle;
    const params=Team.route().params;
    const citation=desk && detail.can_review!==false && params.has('recheck_return') && params.has('recheck_source') &&
      PaymentSupplementReview.locationTarget({bundle},params)?.citation;
    const observed=PaymentRun.pagePoint(detail);
    const receipt=desk && selectedReceipt?.basis===bundle.sha256 && (!scope?.key || scope.key===selectedReceipt.row)?selectedReceipt:null;
    const mark=receipt?.entry?.visual,submission=receipt?.submission;
    const submittedDoc=submission?.reply.attachment.doc;
    const markedPage=mark && mark.doc+'/p'+mark.page;
    const key=JSON.stringify([detail.id,bundle?.rev,bundle?.sha256,scope?.key,scope?.expenseLine,scope?.member,desk,observed?.seq,receipt?.entry?.seq,submission?.point.seq,canReviewCurrentPaper(),citation?params.toString():null,bundle?null:detail.documents.map(d=>[d.id,d.pages,d.sha256])]);
    if (key===sourceKey) return;
    fields?.dispose();fields=null;overlay?.dispose();overlay=null;priorReader?.abort();priorReader=null;
    sourceKey=key;stream?.dispose();stream=null;transcript?.dispose();transcript=null;selectPage=null;delete panel.dataset.reviewPage;delete panel.dataset.reviewFact;
    const info=$('#payment-information');info.hidden=!desk;info.replaceChildren();
    if ((!desk || citation?.previous) && panel.contains(info)) panel.after(info);
    if(citation?.previous) {
      info.hidden=true;priorReader=new AbortController();
      panel.replaceChildren(PaymentSupplementReview.archivedOriginal(bundle,citation,params,priorReader.signal));return;
    }
    const source=citation?.source,sourceRef=source && source.doc+'/p'+source.page;
    if(source) {
      const index=graphIndex(graph);
      if(!source.source_sha256 || !source.page_sha256 || index.documents.get(source.doc)?.sha256!==source.source_sha256 ||
          index.nodes.get(sourceRef)?.sha256!==source.page_sha256) {
        if(panel.contains(info)) panel.after(info);
        info.hidden=true;panel.replaceChildren(el('p','本次原件与所选引用的归档摘要不符。','original-status'));return;
      }
    }
    const request=graph?.payment_request || detail.payment_request;
    const allDocs=graph?.documents || detail.documents, declared=new Map();
    const lines=request?.attachment_uses?.length?PaymentBatchDesk.lines(request,bundle):[];
    for(const doc of allDocs) {
      const use=PaymentAttachmentUses.material(request,doc);
      if(use) declared.set(doc.id,use);
    }
    const applicable=doc=>PaymentAttachmentUses.applies(declared.get(doc),lines,scope);
    const readable=f=>!scope || scope.refs.has(f.id) || scope.expenseLine && applicable(f.doc);
    fields=desk?PaymentDocuments.panel(bundle,detail,scope,(doc,page,fact)=>{
      selectPage?.(doc+'/p'+page,fact,true);
      const reader=transcript?.isText()?transcript.pane:viewport;
      reader.focus({preventScroll:true});reader.scrollIntoView({block:'nearest'});
    },{workbench:true,receiptEntry:receipt?.entry,submission,readable}):null;
    if (fields) info.append(fields.root);
    const docs=allDocs.filter(d=>!scope || scope.pages.has(d.id) || applicable(d.id) || observed?.doc===d.id || mark?.doc===d.id || submittedDoc===d.id || source?.doc===d.id);
    const ordinary=(doc,page)=>!scope || scope.pages.get(doc)?.has(page);
    const options=new Map(), files=new Map();
    const nav=el('nav','','payment-file-list');nav.setAttribute('aria-label','付款附件列表');
    const groups=new Map();
    for (const doc of docs) {
      const pages=OriginalReader.pageNumbers(doc,graph).filter(page=>ordinary(doc.id,page) || applicable(doc.id) || observed?.ref===doc.id+'/p'+page || markedPage===doc.id+'/p'+page || submittedDoc===doc.id || sourceRef===doc.id+'/p'+page);
      const first=pages.length?doc.id+'/p'+pages[0]:'';
      const button=AttachmentPreview.fileButton(doc,pages,graph,()=>{
        if (button.getAttribute('aria-pressed')!=='true') selectPage(first,null,true);
        else if (bundle && panel.dataset.reviewPage && (ordinary(doc.id,options.get(panel.dataset.reviewPage)?.page) || applicable(doc.id))) {
          PaymentRows.pinTab(state.tab,panel.dataset.reviewFact || panel.dataset.reviewPage);
          dispatchEvent(new Event('payment-original-change'));
        }
      });
      button.dataset.paymentFile=doc.id;
      if(declared.has(doc.id)) button.querySelector('.archive-name small').prepend('申报'+PaymentAttachmentUses.kinds[declared.get(doc.id).kind]+' · ');
      if (first) button.dataset.firstPage=first;
      button.setAttribute('aria-pressed','false');button.setAttribute('aria-controls','payment-original-preview');
      let host=nav;
      if(doc.mail_source) {
        const src=doc.mail_source;
        if(!groups.has(src.sha256)) {
          const group=el('details','','payment-mail-group');group.dataset.mailGroup=src.sha256;group.open=true;
          group.append(el('summary',src.name),PaymentMail.button(detail.id,bundle?.rev,{name:src.name,sha256:src.sha256},'查看邮件正文'));
          groups.set(src.sha256,group);nav.append(group);
        }
        host=groups.get(src.sha256);
        button.querySelector('.archive-name small').prepend('第 '+src.part+' 项 · ');
      }
      host.append(button);files.set(doc.id,{button,pages});
      for (const page of pages) options.set(doc.id+'/p'+page,{doc,page});
    }
    const extra=observed && !ordinary(observed.doc,observed.page);
    const scopeLabel=scope?.member?'本笔分配附件':scope?.expenseLine?'本条费用附件':scope?'本收款行附件':'付款附件';
    const heading=box('review-pane-heading',el('h2',scopeLabel+(extra?'及执行原页':'')),el('small',docs.length+' 份'));
    const position=el('output');position.id='payment-original-page';position.setAttribute('aria-label','当前原件页码');
    const zoom=action('',()=>{
      const current=options.get(panel.dataset.reviewPage);
      if (current) openPage(current.doc.id,current.page,panel.dataset.reviewFact);
    },'original-zoom-label');
    zoom.append(glyph('arrows-angle-expand'),el('span','放大原页'));zoom.title='放大原页';
    const name=el('h3','原页预览');
    const overlayToggles=box('preview-overlay-toggles');
    let fieldsToggle=null, transcriptToggle=null, sidebarToggle=null;
    const viewport=box('payment-original-scroll');viewport.tabIndex=0;
    viewport.setAttribute('role','region');viewport.setAttribute('aria-label','付款原页，可连续滚动阅读');
    const toolbar=box('payment-preview-tools',name,position,overlayToggles,zoom);
    const frame=box('payment-original-frame',toolbar,viewport),message=el('p','','original-status');message.setAttribute('role','status');
    const preview=box('payment-file-preview',frame,message);preview.id='payment-original-preview';
    const declaration=box('file-declared-use');declaration.hidden=true;
    if(fields) fields.root.querySelector('.document-detail').before(declaration);
    else preview.append(declaration);
    const rail=box('payment-file-rail',heading,nav);
    const layout=PaymentAttachmentLayout.layout(rail,preview,desk?info:null,{defaultFieldsOpen:false});
    panel.replaceChildren(layout);
    position.hidden=true;zoom.hidden=true;
    if (!options.size) {
      message.textContent=scope?'本行尚无可定位的附件。':docs.length?(graph?'此版未留存页图。':'等待附件分页。'):'尚无附件。';
      if (scope) message.append(PaymentRows.wholeButton());
      frame.hidden=true;return;
    }
    let selectedFile,selectedRects=[];
    if(bundle && typeof PaymentPageOverlay!=='undefined') {
      overlay=PaymentPageOverlay.create(bundle,detail,scope,{
        onSelectFact(fact) {
          if (fact) select(fact.doc+'/p'+fact.page,fact,false,true);
        },
        onOpenSidebar(tab,fact) {
          if (layout.setFieldsOpen) {
            layout.setFieldsOpen(true);
            if (sidebarToggle) sidebarToggle.setAttribute('aria-pressed','true');
          }
          if (fact) fields?.follow(fact.doc,fact.page,true,fact);
        }
      });
      fieldsToggle=action('单据字段',()=>{
        const next=!overlay.isFieldsVisible();
        overlay.setFieldsVisible(next);
        fieldsToggle.setAttribute('aria-pressed',String(next));
      },'overlay-toggle-btn');
      fieldsToggle.id='overlay-fields-toggle';
      fieldsToggle.setAttribute('aria-pressed','true');
      fieldsToggle.title='在原图上叠加显示单据字段';

      transcriptToggle=action('文字稿',()=>{
        const next=!overlay.isTranscriptVisible();
        overlay.setTranscriptVisible(next);
        transcriptToggle.setAttribute('aria-pressed',String(next));
      },'overlay-toggle-btn');
      transcriptToggle.id='overlay-transcript-toggle';
      transcriptToggle.setAttribute('aria-pressed','false');
      transcriptToggle.title='在原图上叠加显示可选中的文字稿图层';

      overlayToggles.append(fieldsToggle,transcriptToggle);
    }
    if (desk && layout.setFieldsOpen) {
      sidebarToggle=action('核对资料',()=>{
        const next=!layout.isFieldsOpen();
        layout.setFieldsOpen(next);
        sidebarToggle.setAttribute('aria-pressed',String(next));
      },'overlay-toggle-btn');
      sidebarToggle.id='overlay-sidebar-toggle';
      sidebarToggle.setAttribute('aria-pressed','false');
      sidebarToggle.title='展开或收起右侧单据字段、本页引用与申请信息侧栏';
      overlayToggles.append(sidebarToggle);
    }
    function select(ref,fact=null,pin=false,fromScroll=false,invoice=null) {
      if (!options.has(ref) || fact && (ref!==fact.doc+'/p'+fact.page || !readable(fact))) return;
      const {doc,page}=options.get(ref), file=files.get(doc.id);
      if (selectedFile!==file) {
        const use=declared.get(doc.id);declaration.hidden=!use;
        declaration.replaceChildren(...(use?[PaymentAttachmentUses.description(use,lines,desk)]:[]));
        selectedFile?.button.setAttribute('aria-pressed','false');file.button.setAttribute('aria-pressed','true');selectedFile=file;
        const listRect=nav.getBoundingClientRect(),fileRect=file.button.getBoundingClientRect();
        if (fileRect.top<listRect.top) nav.scrollTop+=fileRect.top-listRect.top;
        else if (fileRect.bottom>listRect.bottom) nav.scrollTop+=fileRect.bottom-listRect.bottom;
        name.textContent=doc.name;name.title=doc.name;stream.mount(doc,file.pages);
      }
      const line=fact && !MandateOriginals.images.has(doc.ext) && fact.source_line;
      position.dataset.page=ref;position.value='第 '+page+' 页 / 共 '+OriginalReader.pageNumbers(doc,graph).length+' 页';
      position.hidden=false;zoom.hidden=false;frame.hidden=false;
      if(transcript) transcript.controls.hidden=false;
      if (fact) panel.dataset.reviewFact=fact.id;
      else delete panel.dataset.reviewFact;
      fields?.follow(doc.id,page,!!fact,fact);
      panel.dataset.reviewPage=ref;zoom.setAttribute('aria-label','放大原页 · '+doc.name+' 第 '+page+' 页');
      const visual=ref===markedPage && !fact && !invoice;
      const nominated=doc.id===submittedDoc && !fact && !invoice;
      const reading=ref===observed?.ref && !fact && !invoice;
      message.hidden=!fact && !invoice && !visual && !nominated && !reading;
      message.textContent=fact?[fact.label || fact.field,line?.number?'原文第 '+line.number+' 行':'第 '+page+' 页',statusName(fact.status)].join(' · '):invoice?.option || '';
      if(visual) {
        const back=PaymentReceiptMarks.link(receipt.entry,detail.id,bundle.rev,bundle.sha256);
        back.textContent='财务核图 · '+PaymentReceiptMarks.names[mark.purpose];message.append(back);
      }
      if(nominated) message.textContent='员工补件 · '+PaymentReceiptMarks.names[submission.point.visual.purpose];
      if(reading) message.textContent='整笔质检读取页'+(extra?' · 本行质检未引用此页':'');
      const rects=line?.rects || invoice?.rects || (visual?[mark.region.map(v=>v/10000)]:[]);
      selectedRects=rects;
      overlay?.highlightFact(ref,fact);
      if (!fromScroll) stream.show(ref,rects);
      else stream.highlight(rects);
      if (pin && bundle && (ordinary(doc.id,page) || applicable(doc.id))) {
        PaymentRows.pinTab(state.tab,fact?.id || ref);
        if (state.tab==='evidence' && !fromScroll) renderCase(true);
        dispatchEvent(new Event('payment-original-change'));
      }
    }
    stream=PaymentPageStream.create(viewport,ref=>{if (panel.dataset.reviewPage!==ref) select(ref,null,true,true);},observed,source,item=>{
      if (!item) overlay?.clearPlanes();
      else overlay?.attach(item);
    });
    selectPage=select;
    if(source) {
      if(!options.has(sourceRef)) {frame.hidden=true;message.textContent='本次附件没有这条引用对应的原页。';return;}
      selectPage(sourceRef,null,false,false,{rawLine:source.line,rects:source.rects,option:'本次原文 · '+PaymentSupplementReview.sourcePosition(source)});
      return;
    }
    if(observed && options.has(observed.ref)) {selectPage(observed.ref);return;}
    if(markedPage && options.has(markedPage)) {selectPage(markedPage);return;}
    if(submittedDoc && files.get(submittedDoc)?.pages.length) {
      selectPage(submittedDoc+'/p'+files.get(submittedDoc).pages[0]);return;
    }
    const requested=params.get('preview');
    const preferred=requested || scope?.preferred || '', pageRef=preferred.split('/').slice(0,2).join('/');
    const fact=graph && graphIndex(graph).facts.get(preferred);
    if (requested && (params.getAll('preview').length!==1 || params.getAll('rev').length!==1 || params.getAll('payrow').length>1 ||
        !options.has(pageRef) || params.get('rev')!==String(bundle?.rev) || (params.get('payrow') || '')!==(scope?.key || '') ||
        requested!==pageRef && (!fact || !readable(fact)))) {
      frame.hidden=true;
      if(transcript) transcript.controls.hidden=true;
      message.textContent='此位置未列入当前版本或付款行。请选择左侧文件。';
      return;
    }
    selectPage(options.has(pageRef)?pageRef:options.keys().next().value,requested?fact:null);
  }

  function outcome(detail,bundle) {
    const panel=$('#payment-outcome'), rev=bundle?.rev ?? detail.rev;
    const signed=detail.decisions.find(d=>d.rev===rev), pin=detail.referrals?.find(r=>r.rev===rev);
    const key=JSON.stringify([detail.id,rev,!!bundle,bundle?.payment_signoff?.sha256,detail.rev,detail.status,signed,pin,detail.can_review,Team.session.user?.id]);
    if (key===outcomeKey) return;
    outcomeKey=key;
    const final={approve:'已通过',return:'已驳回',escalate:'待第二人复核'}[signed?.decision];
    const waiting=rev && rev!==detail.rev?'本版未签收':['queued','running','failed'].includes(detail.status)?'待完成审核':'待人工复核';
    const stateLabel=el('strong',final || waiting,'payment-final-status');
    stateLabel.dataset.decision=signed?.decision || 'pending';
    panel.replaceChildren(box('review-pane-heading',el('h2','人工签收'),el('small',rev?'整笔 · R'+rev:'整笔付款')),stateLabel);
    if (signed) {
      panel.append(box('payment-signature',el('strong',signed.reviewer),el('time',time(signed.time)),el('p',signed.note)));
      if(bundle?.payment_signoff) {
        const report=action('查看签收报告',()=>PaymentInspectionReport.openSigned(bundle),'text-button');
        report.dataset.signedReport=bundle.payment_signoff.sha256;report.setAttribute('aria-haspopup','dialog');panel.append(report);
      }
      if (pin?.resolved_rev) {
        panel.append(Team.paperLink('查看最终签收 R'+pin.resolved_rev,detail.id,'source-jump',new URLSearchParams({rev:pin.resolved_rev})));
      } else if (bundle && PeerReview.canResolve(detail,pin,signed)) {
        panel.append(action('填写复核意见',()=>PeerReview.open(detail,bundle,pin,signed),'primary'));
      } else if (pin && !pin.resolved_rev && signed.decision==='escalate') {
        panel.append(el('small','等待另一位审核人员签收。','small'));
      }
    } else if (bundle && canReviewCurrentPaper()) panel.append(action('退回补件',()=>{
      openReview(null);$('#review-decision input[value=return]').click();$('#review-note').focus();
    },'outline payment-return'),action('审核本笔付款',()=>openReview(null),'primary'));
  }

  function render(detail,bundle) {
    if (!(bundle?bundle.report.graph.payment_request:detail.payment_request)) {
      if (sourceKey || outcomeKey) clear();
      return;
    }
    const scope=PaymentRows.documentScope(),line=PaymentRows.line();
    if(selectedReceipt && (selectedReceipt.basis!==bundle?.sha256 || !containsExpense(scope,selectedReceipt.row,selectedReceipt.expense))) selectedReceipt=null;
    const desk=$('#payment-review-desk'), sheet=$('#payment-sheet'), original=$('#payment-original'), decision=$('#payment-outcome');
    desk.classList.add('combined');
    original.hidden=false;decision.hidden=detail.can_review===false;
    originals(detail,bundle,scope);
    if(decision.hidden) {
      if(outcomeKey) {decision.replaceChildren();outcomeKey=null;}
    } else outcome(detail,bundle);
    // An actionable whole-payment decision belongs beside the title. Signed editions retain their full receipt.
    const heading=$('#case-paper > .heading'), actionable=!!decision.querySelector('.payment-return');
    if (actionable && decision.parentElement!==heading) heading.append(decision);
    if (!actionable && decision.parentElement!==desk) sheet.after(decision);
    const first=bundle && state.tab==='report' && !scope && !line ? original : sheet;
    if (desk.firstElementChild!==first) desk.prepend(first);
  }
  addEventListener('attachment-preview-change',()=>{
    const ref=$('#attachment-preview')?.dataset.preview?.split('/').slice(0,2).join('/');
    if (ref && $('#payment-original')?.dataset.reviewPage!==ref) selectPage?.(ref);
  });
  function followInspection(fact,source) {
    if(fact) selectPage?.(fact.doc+'/p'+fact.page,fact);
    else if(source) selectPage?.(source.doc.id+'/p'+source.page,null,false,false,source.rawLine?source:null);
  }
  function followCitation(fact,source) {
    followInspection(fact,source);fields?.showCitations();
  }
  function openDeclared(bundle,doc,point) {
    if(state.bundle?.sha256!==bundle.sha256 || state.tab!=='report') return;
    const page=point?.page || OriginalReader.pageNumbers(doc,bundle.report.graph)[0];
    if(!page) return;
    const fact=point?.kind==='field'?graphIndex(bundle.report.graph).facts.get(point.ref):null;
    let location=null;
    if(point?.line) {
      const rects=point.rects || fact?.source_line?.rects || [];
      location={rawLine:point.line,rects,option:(point.label || '质检引用')+' · '+(PaymentDeliveryScope.cellLocation(point) || '第 '+point.line+' 行')};
      if(point.kind==='expense_line' || point.kind==='expense_header') {
        const params=PaymentReviewLog.sourceParams({...point,doc:doc.id},bundle.rev,point.finding);
        location=PaymentExpenses.fromRoute(bundle,params) || location;
      }
    }
    PaymentChat.closeInspectionDrawer();
    const scope=PaymentRows.documentScope();
    selectPage?.(doc.id+'/p'+page,fact && (!scope || scope.refs.has(fact.id))?fact:null,true,false,location);
    fields?.showCitations();
    const selected=$('#payment-original [data-payment-file="'+CSS.escape(doc.id)+'"]');
    selected?.focus({preventScroll:true});selected?.scrollIntoView({block:'nearest'});
  }
  function containsExpense(scope,row,expense) {
    const line=PaymentRows.line();
    return (!scope?.key || scope.key===row) && (!scope?.member || scope.member===expense) &&
      (!line || line.allocations.some(a=>a.key===expense));
  }
  function previewReceipt(bundle,entry) {
    if(state.bundle?.sha256!==bundle.sha256 || !entry?.visual || state.tab!=='report') return;
    const mark=entry.visual,row=mark.expense.split('/')[2],scope=PaymentRows.documentScope();
    if(!containsExpense(scope,row,mark.expense)) return;
    selectedReceipt={basis:bundle.sha256,row,expense:mark.expense,entry};
    originals(state.detail,bundle,scope);
    selectPage?.(mark.doc+'/p'+mark.page);
  }
  function previewSubmitted(bundle,seq) {
    if(state.bundle?.sha256!==bundle.sha256 || state.tab!=='report') return;
    const source=bundle.report.supplement,follow=source?.expense_followup;
    if(follow?.state!=='matched') return;
    const point=PaymentReturnPoints.points(follow.target).find(p=>p.seq===seq);
    const reply=source.point_replies?.find(r=>r.entry===seq);
    const doc=reply?.attachment && bundle.report.graph.documents.find(d=>d.id===reply.attachment.doc && d.sha256===reply.attachment.sha256);
    const expense=follow.current.expense,row=expense.split('/')[2],scope=PaymentRows.documentScope();
    if(!point || !doc || !containsExpense(scope,row,expense)) return;
    const pages=OriginalReader.pageNumbers(doc,bundle.report.graph);
    if(!pages.length) return;
    selectedReceipt={basis:bundle.sha256,row,expense,submission:{point,reply}};
    originals(state.detail,bundle,scope);selectPage?.(doc.id+'/p'+pages[0]);
  }
  function setExpense(fee) {
    const next=fee?.key;
    if(selectedReceipt && next!==activeExpense && next!==selectedReceipt.expense) {
      selectedReceipt=null;originals(state.detail,state.bundle,PaymentRows.documentScope());
    }
    activeExpense=next;fields?.setExpense(fee);
  }
  return {render,clear,followInspection,followCitation,openDeclared,setExpense,previewReceipt,previewSubmitted};
})();
