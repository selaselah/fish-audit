// Earlier releases used fragments at the site root for workpapers and invitations.
function restoreWorkspaceLink() {
  if (/^#(?:w\/|case\/|invite\/|(?:desk|account|team|rules|library)(?:\?|$))/.test(location.hash)) {
    location.replace('/app' + location.search + location.hash);
    return true;
  }
  return false;
}
if (!restoreWorkspaceLink()) {
  if (location.hash!=='#workspaces') document.documentElement.classList.add('m-enter');
  window.addEventListener('hashchange', restoreWorkspaceLink);
  const startForm=document.querySelector('.audit-start'), startPreview=startForm?.querySelector('.start-preview');
  if (startForm && startPreview) {
    function showStartProfile() {
      const choice=startForm.querySelector('input:checked'), profile=IntakeProfiles.find(p=>p.key===choice?.value);
      if (!profile) { startPreview.hidden=true; return; }
      startPreview.querySelector('h3').textContent=profile.label;
      for (const [selector,entries,icon] of [['.start-materials',profile.documents,'file-earmark-text'],['.start-checks',profile.checks,'clipboard-check']]) {
        startPreview.querySelector(selector+' ul').replaceChildren(...entries.map(entry=>{
          const row=document.createElement('li'), mark=document.createElement('i');
          mark.className='ui-glyph ic-'+icon; mark.setAttribute('aria-hidden','true');
          row.append(mark,entry); return row;
        }));
      }
      startPreview.hidden=false;
    }
    startForm.addEventListener('change',showStartProfile);
    window.addEventListener('pageshow',showStartProfile);
    showStartProfile();
  }
  const sectionLinks=[...document.querySelectorAll('.section-nav a[href^="#"],.mobile-menu a[href^="#"]')];
  if (sectionLinks.length) {
    const sections=[...new Set(sectionLinks.map(link=>document.getElementById(link.hash.slice(1))))].filter(Boolean);
    let currentSection, navigationFrame;
    function markSection() {
      navigationFrame=0;
      const edge=document.querySelector('.site-header').getBoundingClientRect().bottom+Math.min(140,innerHeight*.2);
      const page=document.scrollingElement;
      const atEnd=page.scrollTop>0 && page.scrollHeight-page.scrollTop-page.clientHeight<2;
      const current=(atEnd?sections.at(-1):sections.filter(section=>section.getBoundingClientRect().top<=edge).at(-1))?.id || '';
      if (current===currentSection) return;
      currentSection=current;
      for (const link of sectionLinks) {
        if (link.hash==='#'+current) link.setAttribute('aria-current','location');
        else link.removeAttribute('aria-current');
      }
    }
    const queueSection=()=>{ if (!navigationFrame) navigationFrame=requestAnimationFrame(markSection); };
    window.addEventListener('scroll',queueSection,{passive:true}); window.addEventListener('resize',queueSection);
    window.addEventListener('pageshow',queueSection); queueSection();
  }
  const workspace=new URLSearchParams(location.search).get('workspace');
  if (!workspace) {
    const menu=document.getElementById('page-tools');
    let checking=false;
    async function localActions() {
      if (checking || !menu.open) return;
      checking=true;
      try {
        const response=await fetch('/api/session',{cache:'no-store'});
        if (response.ok) {
          const session=await response.json();
          document.getElementById('desk-debug').hidden=session.mode!=='local';
          menu.removeEventListener('toggle',localActions);
        }
      } catch {} finally {checking=false;}
    }
    menu.addEventListener('toggle',localActions);
    localActions();
    const autoBox=document.getElementById('debug-auto-login'), finSelect=document.getElementById('debug-finance-default');
    const DEBUG_KEY='fish-audit-debug-config';
    function readDebugCfg() {
      try { const raw=JSON.parse(localStorage.getItem(DEBUG_KEY) || '{}'); return {autoLogin:raw.autoLogin!==false,financeRole:raw.financeRole==='admin'?'admin':'auditor'}; }
      catch { return {autoLogin:true,financeRole:'auditor'}; }
    }
    function writeDebugCfg(patch) {
      const next={...readDebugCfg(),...patch};
      try { localStorage.setItem(DEBUG_KEY,JSON.stringify(next)); } catch {}
      return next;
    }
    if (autoBox && finSelect) {
      const cfg=readDebugCfg();
      autoBox.checked=cfg.autoLogin;
      finSelect.value=cfg.financeRole;
      autoBox.addEventListener('change',()=>{
        writeDebugCfg({autoLogin:autoBox.checked});
        if (autoBox.checked) { try { for (const p of ['finance','employee','legal','app']) sessionStorage.removeItem('fish-audit-local-signed-out:'+p); } catch {} }
      });
      finSelect.addEventListener('change',async()=>{
        writeDebugCfg({financeRole:finSelect.value});
        try { await fetch('/api/local/review-identity',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({role:finSelect.value})}); } catch {}
      });
    }
  }
  const mobileMenu=document.querySelector('.mobile-menu');
  if (mobileMenu) {
    mobileMenu.addEventListener('click',event=>{if (event.target.closest('a')) mobileMenu.open=false;});
    function closeOutside(event) {
      if (mobileMenu.open && !mobileMenu.contains(event.target) && !event.target.closest('[data-walkthrough-ui]')) mobileMenu.open=false;
    }
    document.addEventListener('pointerdown',closeOutside);
    document.addEventListener('focusin',closeOutside);
    document.addEventListener('keydown',event=>{
      if (mobileMenu.open && event.key==='Escape' && !event.isComposing && !event.target.closest('[data-walkthrough-ui]') && !document.querySelector('dialog[open]')) {
        event.preventDefault();mobileMenu.open=false;mobileMenu.querySelector('summary').focus();
      }
    });
  }
  function enableTabs(tabs, changed) {
    function selectTab(tab, userAction=false) {
      for (const item of tabs) {
        const selected = item === tab;
        item.setAttribute('aria-selected', String(selected));
        item.tabIndex = selected ? 0 : -1;
        document.getElementById(item.getAttribute('aria-controls')).hidden = !selected;
      }
      if (userAction) changed?.(tab);
    }
    tabs.forEach((tab, index) => {
      tab.addEventListener('click', () => selectTab(tab,true));
      tab.addEventListener('keydown', event => {
        const vertical=tab.parentElement.getAttribute('aria-orientation')==='vertical';
        const positions = {[vertical?'ArrowUp':'ArrowLeft']: (index + tabs.length - 1) % tabs.length, [vertical?'ArrowDown':'ArrowRight']: (index + 1) % tabs.length, Home: 0, End: tabs.length - 1};
        if (!(event.key in positions)) return;
        event.preventDefault();
        const next = tabs[positions[event.key]];
        selectTab(next,true);
        next.focus();
      });
    });
    return selectTab;
  }
  const workspaceTabs = [...document.querySelectorAll('#workspaces [role="tab"]')];
  const selectWorkspace = enableTabs(workspaceTabs);
  const anchor = document.getElementById(new URLSearchParams(location.search).get('walkat'));
  const selectedWorkspace = workspaceTabs.find(tab =>
    tab === anchor || document.getElementById(tab.getAttribute('aria-controls')).contains(anchor));
  if (selectedWorkspace) selectWorkspace(selectedWorkspace);

  const example = document.querySelector('.purchase-example-details');
  function revealExample() {
    if (location.hash !== '#sample') return;
    example.open = true;
    document.getElementById('sample').scrollIntoView({block:'start'});
  }
  const exampleLink = document.querySelector('.workspace-example-link');
  exampleLink.addEventListener('click', event => {
    if (location.hash === '#sample' && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
      event.preventDefault();
      revealExample();
    }
  });
  window.addEventListener('hashchange', revealExample);
  revealExample();

  enableTabs([...document.querySelectorAll('.file-tabs [role="tab"]')]);
  const scenes = document.querySelector('.scene-tabs');
  if (scenes) {
  const sceneTabs = [...scenes.querySelectorAll('[role="tab"]')];
  const contractExample=document.getElementById('signing-example');
  const inspectionExample=document.getElementById('inspection-example');
  const paymentExample=document.getElementById('payment-example');
  const desktopScenes=matchMedia('(min-width:961px)');
  const sceneOrientation=()=>scenes.setAttribute('aria-orientation',desktopScenes.matches?'vertical':'horizontal');
  sceneOrientation(); desktopScenes.addEventListener('change',sceneOrientation);
  for (const [i,select] of [contractExample,inspectionExample,paymentExample].entries()) {
    sceneTabs[i].querySelector('small').textContent=select.options.length+' 个场景';
  }
  const examples={company:{scene:'signing',revision:9},word:{scene:'word-signing',revision:6},calendar:{scene:'contract-dates',revision:6},pdf:{scene:'pdf-signing'},addendum:{scene:'addendum-signing'}};
  const inspectionRoutes={readings:'acceptance',standards:'batch-standards',signers:'acceptance-signers',equipment:'inspection',named:'named-inspection',supplier:'suppliers',comments:'word-comments'};
  const paymentRoutes={comments:'contract-comments',guarantee:'guarantee-period',warranty:'warranty-register',invoice:'addendum-invoice',release:'payment-release',reference:'payment-acceptance',timing:'signer-timing',clock:'signer-clock',proof:'payment-proof',folios:'folios'};
  const scripts=new Map(), loadedScripts=new Set(), opening=new WeakSet();
  function loadScript(name) {
    if (!scripts.has(name)) {
      scripts.set(name,new Promise((resolve,reject)=>{
        const script=document.createElement('script');
        script.addEventListener('load',()=>{loadedScripts.add(name);resolve();},{once:true});
        script.addEventListener('error',()=>{script.remove();scripts.delete(name);reject(new Error(name));},{once:true});
        script.src='/assets/'+name+'.js';document.head.append(script);
      }));
    }
    return scripts.get(name);
  }
  function openCase(slot,component,presenter,open) {
    if (opening.has(slot)) return;
    const previous=slot.querySelector(':scope > .case-tools-retry');
    if (previous?.contains(document.activeElement)) {slot.tabIndex=-1;slot.focus({preventScroll:true});}
    previous?.remove();
    if (loadedScripts.has(component) && loadedScripts.has(presenter)) {open();return;}
    opening.add(slot);slot.setAttribute('aria-busy','true');
    Promise.all([loadScript(component),loadScript(presenter)]).then(()=>{
      opening.delete(slot);slot.removeAttribute('aria-busy');
      if (!slot.closest('[hidden]')) open();
    },()=>{
      opening.delete(slot);slot.removeAttribute('aria-busy');
      const fallback=document.createElement('div'), notice=document.createElement('span'), retry=document.createElement('button');
      fallback.className='case-tools-retry';notice.setAttribute('role','status');notice.textContent='案例控件未载入';
      retry.type='button';retry.className='standard-retry';retry.textContent='重新载入';
      retry.addEventListener('click',()=>openCase(slot,component,presenter,open));fallback.append(notice,retry);slot.append(fallback);
    });
  }
  function sceneAddress(name) {
    const url=new URL(location.href);
    const scene=name==='inspection'?inspectionRoutes[inspectionExample.value]:name==='folios'?paymentRoutes[paymentExample.value]:name;
    url.searchParams.set('scene',name==='signing' ? examples[contractExample.value].scene : scene);
    if (url.searchParams.get('scene')==='pdf-signing') url.searchParams.set('pdf',PublicPdfSigning.selected());
    else url.searchParams.delete('pdf');
    if (url.searchParams.get('scene')==='addendum-signing') PublicAddendumSigning.address(url);
    else url.searchParams.delete('copy');
    PublicAgreementCarriers.address(url);
    PublicAcceptanceOriginals.address(url);
    const slip=document.getElementById('release-example');
    if (scene!=='payment-release') url.searchParams.delete('slip');
    else if (slip) url.searchParams.set('slip',slip.value);
    if (scene==='batch-standards') PublicBatchStandards.address(url);
    else { url.searchParams.delete('edition'); url.searchParams.delete('batch'); }
    url.hash='workflow';
    history.replaceState(history.state,'',url);
  }
  const selectScene = enableTabs(sceneTabs,tab=>sceneAddress(tab.id.slice('scene-tab-'.length)));
  const requested=new URLSearchParams(location.search).get('scene');
  if (['signing','inspection','folios'].includes(requested)) selectScene(document.getElementById('scene-tab-'+requested));
  const paymentChoice=Object.keys(paymentRoutes).find(key=>paymentRoutes[key]===requested);
  if (paymentChoice) {
    paymentExample.value=paymentChoice;
    selectScene(document.getElementById('scene-tab-folios'));
  }
  const paymentsScene=document.getElementById('scene-folios');
  function showPayments() {
    const comments=paymentExample.value==='comments', slot=document.getElementById('payment-comments');
    const reference=paymentExample.value==='reference',demo=document.getElementById('payment-reference');
    const timing=document.getElementById('payment-signer-timing');
    const clock=document.getElementById('payment-signer-clock');
    const proof=document.getElementById('payment-execution');
    const release=document.getElementById('payment-release');
    const period=document.getElementById('payment-guarantee-period');
    const warranty=document.getElementById('payment-warranty-register');
    const invoice=document.getElementById('payment-addendum-invoice');
    invoice.hidden=paymentExample.value!=='invoice';
    warranty.hidden=paymentExample.value!=='warranty';
    period.hidden=paymentExample.value!=='guarantee';
    proof.hidden=paymentExample.value!=='proof';
    release.hidden=paymentExample.value!=='release';
    clock.hidden=paymentExample.value!=='clock';
    timing.hidden=paymentExample.value!=='timing';
    document.getElementById('payment-folios').hidden=paymentExample.value!=='folios';
    demo.hidden=!reference;
    slot.hidden=!comments;
    const edition=document.getElementById('payment-version');
    if (edition) edition.hidden=true;
    if (!invoice.hidden && !paymentsScene.hidden) PublicAddendumSigning.openInvoice();
    if (!release.hidden) {
      const files=[...release.querySelectorAll(':scope > a[data-slip]')];
      const choice=release.dataset.requestedSlip || new URL(location.href).searchParams.get('slip');
      const selected=files.find(a=>a.dataset.slip===choice) || files[0];
      for (const file of files) file.hidden=file!==selected;
      if (!paymentsScene.hidden) openCase(release,'release-card','public-release-examples',()=>PublicReleaseExamples.open());
    }
    if (!warranty.hidden) {
      if (!paymentsScene.hidden) openCase(warranty,'warranty-register','public-warranty-register',()=>PublicWarrantyRegister.open());
    }
    if (!period.hidden) {
      if (!paymentsScene.hidden) openCase(period,'guarantee-period-card','public-guarantee-period',()=>PublicGuaranteePeriod.open());
    }
    if (!proof.hidden) {
      if (!paymentsScene.hidden) openCase(proof,'payment-proof-card','public-payment-proof',()=>PublicPaymentProof.open());
    }
    if (reference) {
      if (!paymentsScene.hidden) openCase(demo,'payment-reference-card','public-payment-acceptance',()=>PublicPaymentAcceptance.open());
    }
    if (!timing.hidden || !clock.hidden) {
      const active=clock.hidden?timing:clock;
      if (!paymentsScene.hidden) openCase(active,'signer-timeline','public-signer-timing',()=>PublicSignerTiming.open(active===clock));
    }
    if (comments && !paymentsScene.hidden) PublicAcceptanceComments.open('contract');
  }
  new MutationObserver(showPayments).observe(paymentsScene,{attributes:true,attributeFilter:['hidden']});
  paymentExample.addEventListener('change',()=>{showPayments();sceneAddress('folios');});
  document.getElementById('payment-example-choice').hidden=false;
  showPayments();
  function selectContractExample() {
    for (const key of Object.keys(examples)) document.getElementById('signing-'+key).hidden=key!==contractExample.value;
    const edition=document.getElementById('signing-example-version');
    if (edition) edition.hidden=true;
    if (contractExample.value==='pdf') PublicPdfSigning.open();
    else if (contractExample.value==='addendum') PublicAddendumSigning.open();
  }
  const requestedExample=Object.keys(examples).find(key=>examples[key].scene===requested);
  if (requestedExample) {
    selectScene(document.getElementById('scene-tab-signing'));
    contractExample.value=requestedExample;
  }
  contractExample.addEventListener('change',()=>{ selectContractExample(); sceneAddress('signing'); });
  selectContractExample();
  document.getElementById('signing-example-choice').hidden=false;
  const inspectionScene=document.getElementById('scene-inspection');
  const selection=Object.keys(inspectionRoutes).find(key=>inspectionRoutes[key]===requested);
  if (selection) {
    inspectionExample.value=selection; selectScene(document.getElementById('scene-tab-inspection'));
  }
  const loadedInspections=new Set();
  const inspectionRevisions={readings:8,equipment:11,supplier:5,comments:7};
  async function showInspection() {
    const choice=inspectionExample.value;
    for (const key of Object.keys(inspectionRoutes)) document.getElementById('inspection-'+key).hidden=key!==choice;
    const version=document.getElementById('inspection-version');
    if (version) version.hidden=true;
    if (inspectionScene.hidden || choice==='readings') return;
    if (choice==='standards') { PublicBatchStandards.open(); return; }
    if (choice==='supplier') {openCase(document.getElementById('inspection-supplier'),'supplier-card','public-suppliers',()=>PublicSuppliers.open());return;}
    if (choice==='comments') {PublicAcceptanceComments.open();return;}
    if (choice==='signers') {
      openCase(document.getElementById('inspection-signers'),'acceptance-roster-card','public-acceptance-roster',()=>PublicAcceptanceRoster.open());return;
    }
    if (loadedInspections.has(choice)) return;
    loadedInspections.add(choice);
    const named=choice==='named';
    const target=document.getElementById(named?'named-inspection-demo':'inspection-demo');
    try {
      const response=await fetch(named?'/assets/named-inspection.json':'/assets/showcase-inspection.json');
      if (!response.ok) throw new Error('sample unavailable');
      const sample=await response.json(), docs=sample.documents;
      const roles=new Map(Object.entries(docs).map(([id,doc])=>[id,doc.role]));
      if (!InspectionCoverage.quantities(sample.check,sample.rows,roles)) throw new Error('sample evidence incomplete');
      inspectionRevisions[choice]=sample.rev;
      target.replaceChildren(InspectionCoverage.deviceView(sample.check,sample.rows,(row,label)=>{
        const doc=docs[row.doc], anchor=document.createElement('a');
        anchor.href=doc.pdf; anchor.target='_blank'; anchor.rel='noopener'; anchor.textContent=label;
        if (doc.lines.some(l=>l.ref===row.id)) {
          anchor.setAttribute('aria-haspopup','dialog'); anchor.setAttribute('aria-controls','sample-review');
          anchor.addEventListener('click',event=>{
            if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
            const request=new CustomEvent('inspect-sample-line',{cancelable:true,detail:{doc,ref:row.id,opener:anchor}});
            if (!document.dispatchEvent(request)) event.preventDefault();
          });
        }
        return anchor;
      },{expanded:true,publicSample:true,excerpt:async row=>{
        const line=docs[row.doc].lines.find(l=>l.ref===row.id);
        if (!line?.crop) return null;
        const img=new Image(); img.alt=''; img.src=line.crop; await img.decode(); return img;
      }}));
    } catch {
      loadedInspections.delete(choice);
    }
  }
  const observer=new MutationObserver(showInspection);
  observer.observe(inspectionScene,{attributes:true,attributeFilter:['hidden']});
  inspectionExample.addEventListener('change',()=>{ showInspection(); sceneAddress('inspection'); });
  document.getElementById('inspection-example-choice').hidden=false;
  showInspection();
  scenes.hidden = false;
  PublicCaseFinder.mount(sceneTabs,[contractExample,inspectionExample,paymentExample],(tab,picker,value,query)=>{
    if (picker===paymentExample && value==='release') {
      const slip=/扫描|照片/u.test(query)?'scan':/草稿|会签|批注/u.test(query)?'comment':
        /前版|签后|追加/u.test(query)?'earlier':/本版/u.test(query)?'current':'late';
      document.getElementById('payment-release').dataset.requestedSlip=slip;
    }
    if (picker===paymentExample && value==='invoice') PublicAgreementCarriers.forQuery(query);
    if (picker===inspectionExample && value==='comments') PublicAcceptanceOriginals.forQuery(query);
    picker.value=value; selectScene(tab); picker.dispatchEvent(new Event('change'));
    picker.focus({preventScroll:true});
    document.getElementById(tab.getAttribute('aria-controls')).scrollIntoView({block:'center',behavior:'instant'});
  });
  }
  const readingSwitch = document.querySelector('.reading-switch');
  if (readingSwitch) {
    const readings = [...readingSwitch.querySelectorAll('button')];
    function selectReading(button) {
      for (const option of readings) {
        const selected = option === button;
        option.setAttribute('aria-pressed', String(selected));
        document.getElementById(option.getAttribute('aria-controls')).hidden = !selected;
      }
    }
    for (const button of readings) button.addEventListener('click', () => selectReading(button));
    selectReading(readings[0]);
    readingSwitch.hidden = false;
  }

  const ledgerSwitch=document.querySelector('.ledger-switch');
  if (ledgerSwitch) {
  const ledgerModes=[...ledgerSwitch.querySelectorAll('button')];
  function selectLedger(button) {
    for (const choice of ledgerModes) {
      const selected=choice===button;
      choice.setAttribute('aria-pressed',String(selected));
      document.getElementById(choice.getAttribute('aria-controls')).hidden=!selected;
    }
  }
  for (const [index,button] of ledgerModes.entries()) {
    button.addEventListener('click',()=>selectLedger(button));
    button.addEventListener('keydown',event=>{
      if (!['ArrowLeft','ArrowRight','Home','End'].includes(event.key)) return;
      event.preventDefault();
      const next=ledgerModes[event.key==='Home'?0:event.key==='End'?ledgerModes.length-1:1-index];
      selectLedger(next); next.focus();
    });
  }
  ledgerSwitch.hidden=false;

  const phases=[...document.querySelectorAll('.phase-ledger .phase')];
  async function showPrintedTerms() {
    try {
      const response=await fetch('/assets/installment-originals.json');
      if (!response.ok) return;
      const doc=await response.json();
      for (const [i,phase] of phases.entries()) {
        const row=doc.lines[i], quote=phase.querySelector('.phase-detail q');
        if (!row || quote?.textContent!==row.value) continue;
        const link=document.createElement('a'); link.className='phase-original-clause';
        link.href=doc.pdf; link.target='_blank'; link.rel='noopener';
        link.setAttribute('aria-label',row.label+'，'+row.value+'，查看合同原行');
        link.setAttribute('aria-haspopup','dialog');
        const image=new Image(); image.alt=''; image.decoding='async';image.loading='lazy';
        image.width=row.width;image.height=row.height;
        image.onload=()=>{
          if (image.naturalWidth!==row.width || image.naturalHeight!==row.height) {image.remove();return;}
          quote.hidden=true;link.dataset.ready='true';
        };
        image.onerror=()=>image.remove();
        link.addEventListener('click',event=>{
          if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
          const request=new CustomEvent('inspect-sample-line',{cancelable:true,detail:{doc,ref:row.ref,opener:link}});
          if (!document.dispatchEvent(request)) event.preventDefault();
        });
        quote.replaceWith(link);link.append(quote,image);image.src=row.crop;
      }
    } catch { /* The printed terms remain readable in the markup. */ }
  }
  const phaseObserver=new IntersectionObserver(records=>{
    if (records.some(r=>r.isIntersecting)) {phaseObserver.disconnect();showPrintedTerms();}
  },{rootMargin:'160px'});
  phaseObserver.observe(document.querySelector('.phase-ledger'));
  const shares=phases.map(p=>Number.parseFloat(p.querySelector('.phase-share').textContent));
  const dial=document.querySelector('.phase-dial');
  if (shares.every(n=>n>0) && shares.reduce((a,b)=>a+b,0)===100) {
    function selected() { return phases.findIndex(p=>p.open); }
    function draw() {
      const current=selected();
      const stops=[];
      let start=0;
      shares.forEach((n,i)=>{
        const end=start+n;
        const color=i===current?'var(--accent)':i%2?'#a0b2d3':'#cad5e8';
        stops.push(color+' '+start+'% '+(end-.6)+'%','white '+(end-.6)+'% '+end+'%'); start=end;
      });
      dial.style.setProperty('--installments','conic-gradient('+stops.join(',')+')');
      const share=current<0?'100%':shares[current]+'%';
      const basis=current<0?'合同合计':'约定占比';
      dial.querySelector('.dial-share').textContent=share;
      dial.querySelector('.dial-label').textContent=basis;
      const name=current<0?'合同合计':phases[current].querySelector('.phase-name').textContent;
      dial.setAttribute('aria-label',share+' '+basis+'，'+name+'，切换到下一期');
      dial.title='切换到下一期';
    }
    function choose(index) {
      phases[index].open=true;
      // Explicitly synchronize browsers that do not implement exclusive details groups.
      phases.forEach((p,i)=>{ if (i!==index) p.open=false; });
      draw();
    }
    phases.forEach((p,i)=>{
      p.addEventListener('toggle',()=>{ if (p.open) choose(i); else draw(); });
    });
    function showLinkedPhase(hash) {
      const index=phases.findIndex(p=>'#'+p.id===hash);
      if (index<0) return;
      selectLedger(ledgerModes[0]); choose(index);
      phases[index].querySelector('summary').focus({preventScroll:true});
    }
    document.querySelector('.phase-jump').addEventListener('click',event=>{
      if (!event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) showLinkedPhase(event.currentTarget.hash);
    });
    window.addEventListener('hashchange',()=>showLinkedPhase(location.hash));
    showLinkedPhase(location.hash);
    dial.setAttribute('aria-controls',phases.map(p=>p.id).join(' '));
    dial.addEventListener('click',()=>choose((selected()+1)%phases.length));
    dial.addEventListener('keydown',event=>{
      const i=selected();
      const target={ArrowLeft:(i<=0?phases.length:i)-1,ArrowRight:(i+1)%phases.length,Home:0,End:phases.length-1}[event.key];
      if (target!==undefined) { event.preventDefault(); choose(target); }
    });
    draw(); dial.hidden=false;
  }
  }
}
