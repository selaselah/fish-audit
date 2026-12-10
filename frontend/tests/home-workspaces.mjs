import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';

const q = selector => 'document.querySelector('+JSON.stringify(selector)+')';

async function checkDeskFocus({call,evaluate,wait}) {
  const search = q('#case-search');
  const appearanceOf = control => `(()=>{
    const input=${control}, style=getComputedStyle(input);
    return {border:style.borderTopColor,width:style.borderTopWidth,outline:style.outlineStyle,shadow:style.boxShadow,
      bounds:input.getBoundingClientRect().toJSON()};
  })()`;
  const appearance = appearanceOf(search);
  for (const width of [1440,390]) {
    await call('Emulation.setDeviceMetricsOverride',{width,height:844,deviceScaleFactor:1,mobile:width<600});
    const navigation = await evaluate(`(()=>{
      const nav = document.querySelector('.bar #payment-subnav.top-nav');
      if (!nav) return null;
      const title = document.getElementById('portal-brand').getBoundingClientRect();
      const ledger = document.getElementById('payment-ledger-link');
      const bounds = ledger.getBoundingClientRect();
      return {divider:getComputedStyle(nav,'::before').content,
        active:ledger.hasAttribute('aria-current'),overlap:bounds.left<title.right && bounds.top<title.bottom};
    })()`);
    if (navigation) assert.deepEqual(navigation,{divider:'none',active:true,overlap:false},'portal title and tabs are separated by space');
    const initial = await evaluate(appearance);
    const {x,y,width:w,height:h} = initial.bounds;
    for (const type of ['mousePressed','mouseReleased']) {
      await call('Input.dispatchMouseEvent',{type,x:x+w/2,y:y+h/2,button:'left',clickCount:1});
    }
    await wait(search+'===document.activeElement','search accepts pointer focus');
    const focused = await evaluate(appearance);
    assert.notEqual(focused.border,initial.border);
    assert.deepEqual([focused.width,focused.outline,focused.shadow,focused.bounds],[initial.width,'none','none',initial.bounds]);
    for (const modifiers of [8,0]) {
      for (const type of ['keyDown','keyUp']) {
        await call('Input.dispatchKeyEvent',{type,key:'Tab',code:'Tab',windowsVirtualKeyCode:9,modifiers});
      }
    }
    assert.equal(await evaluate(search+'===document.activeElement'),true,'keyboard can focus the search');
    assert.deepEqual(await evaluate(appearance),focused,'keyboard uses the same single border');
    await evaluate(search+'.blur()');
  }
  await call('Emulation.setEmulatedMedia',{features:[{name:'forced-colors',value:'active'}]});
  const initial = await evaluate(appearance);
  await evaluate(search+'.focus()');
  await wait('('+appearance+').border!=='+JSON.stringify(initial.border),'high contrast mode keeps a visible focus border');
  await call('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});

  await call('Emulation.setDeviceMetricsOverride',{width:1440,height:900,deviceScaleFactor:1,mobile:false});
  const statusHead = q('#desk-status-head'), status = q('#desk-status');
  await evaluate(statusHead+'.focus();'+statusHead+'.click()');
  await wait(status+'?.checkVisibility()','status filter opens');
  const before = await evaluate(appearanceOf(status));
  const sortButtons = await evaluate(statusHead+'.parentElement.querySelectorAll(".column-orders button").length');
  for (let i=0;i<=sortButtons;i++) {
    for (const type of ['keyDown','keyUp']) {
      await call('Input.dispatchKeyEvent',{type,key:'Tab',code:'Tab',windowsVirtualKeyCode:9});
    }
  }
  await wait(status+'===document.activeElement','Tab reaches the status filter');
  const focused = await evaluate(appearanceOf(status));
  assert.notEqual(focused.border,before.border,'focus darkens the status filter border');
  assert.deepEqual([focused.width,focused.outline,focused.shadow,focused.bounds],[before.width,'none','none',before.bounds]);
  await evaluate(statusHead+'.click()');

  const quick = q('#quick-query'), frameBorder = 'getComputedStyle('+q('.quick-input')+').borderBottomColor';
  await evaluate(q('#quick-open')+'.focus();'+q('#quick-open')+'.click()');
  await wait(quick+'===document.activeElement','quick search focuses its input');
  const activeFrame = await evaluate(frameBorder);
  const field = await evaluate(appearanceOf(quick));
  assert.deepEqual([field.width,field.outline,field.shadow],['0px','none','none']);
  await evaluate(q('#quick-close')+'.focus()');
  assert.notEqual(await evaluate(frameBorder),activeFrame,'only the active composite field border changes');
  const closeButton = await evaluate('getComputedStyle('+q('#quick-close')+').outlineWidth');
  assert.ok(['0px','1px'].includes(closeButton),'dialog controls use the shared focus width');
  await evaluate(q('#quick-close')+'.click()');
  await wait('document.activeElement.id==="quick-open"','closing search restores focus to the opener');
}

export async function checkHomeWorkspaces({root,call,evaluate,wait}) {
  const roles = [
    ['payment','desk','/finance'],
    ['reimbursements','reimbursements','/employee'],
    ['contracts','contracts','/legal']
  ];
  const {mode} = await (await fetch(root+'/api/ready')).json();
  const tab = name => q('#workspace-tab-'+name);
  const active = name => q('#workspaces [role=tabpanel]:not([hidden])')+'?.id==='+JSON.stringify('workspace-'+name);
  async function press(key) {
    const event = {key,code:key,...(key==='Escape'?{windowsVirtualKeyCode:27}:{})};
    await call('Input.dispatchKeyEvent',{type:'keyDown',...event});
    await call('Input.dispatchKeyEvent',{type:'keyUp',...event});
  }

  await wait(active('payment'),'finance tab opens by default');
  assert.equal(await evaluate('document.querySelectorAll(\'a[href$="#account"]\').length'),0,'homepage has no sign-in link');
  assert.equal(await evaluate(q('.purchase-example-details')+'.open'),false);
  await call('Emulation.setDeviceMetricsOverride',{width:1440,height:900,deviceScaleFactor:1,mobile:false});
  await call('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'no-preference'}]});
  for (const [name] of roles) {
    await evaluate(tab(name)+'.click()');
    const link = q('#home-'+name);
    const bounds = link+'.getBoundingClientRect().toJSON()';
    const fill = 'getComputedStyle('+link+').backgroundColor';
    await call('Input.dispatchMouseEvent',{type:'mouseMoved',x:1,y:1});
    const original = await evaluate(bounds);
    const background = await evaluate(fill);
    await call('Input.dispatchMouseEvent',{type:'mouseMoved',x:original.x+original.width/2,y:original.y+original.height/2});
    await wait(link+'.matches(":hover") && '+fill+'!=='+JSON.stringify(background),'entry shows hover colour');
    await evaluate('Promise.all('+link+'.getAnimations().map(a=>a.finished)).then(()=>true)');
    assert.deepEqual(await evaluate(bounds),original,'hover keeps the entry in place');
  }
  await call('Input.dispatchMouseEvent',{type:'mouseMoved',x:1,y:1});
  await call('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});
  for (const width of [1440,1024,768,390,320]) {
    const height = width<600?844:900;
    await call('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:width<600});
    await evaluate(tab('payment')+'.focus({preventScroll:true})');
    const backgrounds = new Set(), heights = new Set();
    for (const [index,[name,page,portal]] of roles.entries()) {
      await press(index?'ArrowRight':'Home');
      assert.ok(await evaluate('document.activeElement==='+tab(name)+' && '+active(name)));
      assert.equal(await evaluate('getComputedStyle(document.activeElement).outlineWidth'),'1px');
      const geometry = await evaluate(`(()=>{
        const stage=document.getElementById('workspaces');
        const panel=document.getElementById('workspace-'+${JSON.stringify(name)});
        const rect=node=>node.getBoundingClientRect();
        const selected=stage.querySelector('[role=tab][aria-selected=true]');
        const actions=panel.querySelectorAll('a,button');
        return {tabs:[...stage.querySelectorAll('[role=tab]')].map(tab=>[tab.tabIndex,rect(tab).height]),
          panels:stage.querySelectorAll('[role=tabpanel]:not([hidden])').length, actions:actions.length,
          reflows:document.documentElement.scrollWidth>innerWidth+1 || rect(panel).right>innerWidth ||
            rect(actions[0]).bottom>innerHeight || rect(panel.querySelector('.workspace-preview')).bottom>rect(panel).bottom,
          selected:selected.id, ground:getComputedStyle(panel).getPropertyValue('--field-bottom'),height:rect(panel).height};
      })()`);
      assert.equal(geometry.selected,'workspace-tab-'+name);
      assert.deepEqual(geometry.tabs.map(([i])=>i),roles.map((_,i)=>i===index?0:-1));
      assert.ok(geometry.tabs.every(([,h])=>h>=44));
      assert.deepEqual([geometry.panels,geometry.actions,geometry.reflows],[1,1,false],width+' '+name);
      backgrounds.add(geometry.ground);
      heights.add(geometry.height);
      const link=q('#home-'+name);
      assert.ok(await evaluate(link+'.pathname==='+JSON.stringify(portal)+' || '+link+'.hash==='+JSON.stringify('#'+page)));
      if (process.env.AUDIT_UI_SHOTS && [1440,390].includes(width)) {
        await evaluate('scrollTo(0,0);document.activeElement.blur()');
        if (name==='contracts') await wait(q('#workspace-contracts img')+'?.naturalWidth>0','contract preview');
        const {data}=await call('Page.captureScreenshot',{format:'png'});
        await writeFile(join(process.env.AUDIT_UI_SHOTS,'home-'+name+'-'+width+'.png'),Buffer.from(data,'base64'));
        await evaluate(tab(name)+'.focus({preventScroll:true})');
      }
    }
    assert.equal(backgrounds.size,3);
    assert.ok(Math.max(...heights)-Math.min(...heights)<5,width+' preserves the height of the panel');
  }
  await press('ArrowRight');
  assert.ok(await evaluate(active('payment')),'navigation wraps to the first tab');
  await press('End');
  assert.ok(await evaluate(active('contracts')));
  await press('Tab');
  assert.equal(await evaluate('document.activeElement.id'),'home-contracts','Tab reaches the selected workspace entry');
  await evaluate(q('.workspace-example-link')+'.click()');
  await wait(q('.purchase-example-details')+'.open && location.hash==="#sample"','the existing payment example is available');
  const citedLine=q('#sheet-acceptance .purchase-line');
  await wait(citedLine+'?.naturalWidth>0','the published evidence renders inside the expanded example');
  await evaluate(q('#sheet-acceptance .evidence-note .open-sample-review')+'.click()');
  await wait(q('#sample-review')+'?.open && '+q('#sample-review canvas')+'?.dataset.fact==="d04/p1/f11"','the original opens at the cited line');
  await press('Escape');
  await wait('!'+q('#sample-review')+'.open','the original viewer closes');
  await evaluate(q('.purchase-example-details summary')+'.click()');
  await evaluate(q('.workspace-example-link')+'.click()');
  assert.ok(await evaluate(q('.purchase-example-details')+'.open'),'the case can reopen without a URL change');
  await call('Page.navigate',{url:root+'/?walkat=home-reimbursements'});
  await wait(active('reimbursements'),'saved feedback selects the employee tab');
  for (const [name,page] of roles) {
    await call('Page.navigate',{url:root+'/#workspaces'});
    await wait(tab(name)+'?.getClientRects().length','role tabs before navigation');
    await evaluate(tab(name)+'.click()');
    await evaluate(q('#home-'+name)+'.click()');
    if (mode==='local') {
      await wait(q('#'+page)+' && !'+q('#'+page)+'.hidden','entry opens '+page);
      if (page==='desk') await checkDeskFocus({call,evaluate,wait});
    }
    else await wait(q('#account-panel input[name=password]'),'signed-out entry from '+name);
  }
  const workspace='a'.repeat(32);
  const markup=await (await fetch(root+'/?workspace='+workspace)).text();
  for (const [,page,portal] of roles) {
    assert.ok(['/app',portal].some(path=>markup.includes('href="'+path+'#w/'+workspace+'/'+page+'"')),page+' preserves workspace context');
  }
  console.log('PASS · 首页三 Tab、键盘切换、五种屏宽、付款案例回访及三个工作区入口 · '+mode);
}
