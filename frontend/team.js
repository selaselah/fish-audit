/* Workspace identity is resolved from the URL. The server checks every scoped request. */
const Team = {
  session: null,
  current: null,
  authMode: 'login',
  roles: {admin:'财务负责人', auditor:'财务', employee:'员工', legal:'法务'},
  localNames: {employee:'林悦', auditor:'陈珂', admin:'陆宁', legal:'许衡'},
  reviewerName() { return this.current?this.session.user.name:this.localNames[this.session?.local_review_role || 'auditor']; },
  defaultPage(role) { return role==='employee'?'reimbursements':role==='legal'?'contracts':'desk'; },
  route() {
    const [raw, query] = location.hash.slice(1).split("?");
    const params = new URLSearchParams(query);
    const match = /^w\/([a-f0-9]{32})(?:\/(.*))?$/.exec(raw);
    if(match) return {id:match[1],page:match[2] || 'desk',params};
    if(raw.startsWith('employee/')) {
      const employee=/^employee\/(my-payments|apply|case\/[a-f0-9]{32})$/.exec(raw);
      return {id:null,page:employee?.[1] || 'my-payments',params,employee:true};
    }
    return {id:null,page:raw || 'desk',params,employee:raw==='my-payments'};
  },
  localPaymentEmployee() { return this.session?.mode==='local' && !this.current && !!this.route().employee; },
  paymentEmployee() { return this.current?.role==='employee' || this.localPaymentEmployee(); },
  paymentActor() {
    if(this.current) return this.current.id+'/'+(this.session?.user?.id || '');
    return 'local/'+(this.localPaymentEmployee()?'employee':this.session?.local_review_role || 'auditor');
  },
  hash(page) {
    if(this.current) return '#w/'+this.current.id+'/'+page;
    const view=page.split('?')[0];
    const mine=this.session?.mode==='local' && (view==='my-payments' ||
      (this.localPaymentEmployee() || this.route().page==='reimbursements') && (view==='apply' || /^case\/[a-f0-9]{32}$/.test(view)));
    return '#'+(mine?'employee/':'')+page;
  },
  workspaceEntry() { return /^#(desk|contracts|reimbursements|reimbursement-review)$/.exec(location.hash)?.[1]; },
  paperLink(label, caseId, className, params, openInPlace) {
    const suffix = params ? '?'+params : '';
    const target = this.hash('case/'+caseId+suffix);
    const path = target.startsWith('#employee/') ? '/app'+target : (this.current ? '/w/'+this.current.id : '')+'/workpaper/'+caseId+suffix;
    const anchor = link(label,path,className);
    anchor.addEventListener('click',event=>{
      if (anchor.target && anchor.target !== '_self') return;
      if (event.button===0 && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey) {
        event.preventDefault();
        if (openInPlace?.(target)) return;
        if (location.hash===target) { state.openedCitation=null; refresh(); }
        else location.hash = target;
      }
    });
    return anchor;
  },
  apiPath(path) {
    const local=this.localPaymentEmployee() && /^\/(cases|inbox|payment-requests|payment-mails)(\/|\?|$)/.test(path);
    return (this.current ? '/api/w/'+this.current.id : local?'/api/employee':'/api')+path;
  },
  cases() { return this.apiPath('/cases'); },
  async load() { this.session = await api('/api/session'); return this.session; },
  announceAccountChange() {
    dispatchEvent(new Event('audit-account-change'));
    // Other tabs need to close their previous account's recorder. Only signal that a change occurred.
    try { localStorage.setItem('fish-audit-account-change',crypto.randomUUID()); } catch { /* Storage can be disabled. */ }
  },
  syncNav(view,paymentView) {
    const signed = this.session.user;
    const guest = !signed && this.session.mode === 'saas';
    const employee=this.paymentEmployee();
    const titles={desk:employee?'我的付款申请':'财务审核工作台',case:employee?'我的付款申请':'付款审核',contracts:'合同审核',contract:'合同审核详情',
      apply:'新建付款申请',library:'证据检索',rules:'规则',team:'企业成员',account:'企业工作区',
      reimbursements:this.route().page.startsWith('reimbursement-review')?'报销审核':'我的报销'};
    document.title=titles[view] || '审核工作台';
    $('#workspace-home').href = this.current ? '/?workspace='+this.current.id+'#workspaces' : '/#workspaces';
    $('#nav-apply').hidden = !employee || ['contract','contracts'].includes(view);
    $('#nav-apply').href = this.hash('apply');
    const reviewingClaims=view==='reimbursements' && this.route().page.startsWith('reimbursement-review');
    $('#payment-subnav').hidden = employee || (!reviewingClaims && (!paymentView || !['desk','library','rules'].includes(view)));
    const claimQueue=$('#nav-reimbursement-review');
    claimQueue.href=this.hash('reimbursement-review');
    claimQueue.hidden=guest || employee || this.current && !['auditor','admin'].includes(this.current.role);
    if (reviewingClaims) claimQueue.setAttribute('aria-current','page'); else claimQueue.removeAttribute('aria-current');
    $('#desk-banner').hidden = view!=='desk';
    $('#desk-banner h1').textContent=titles.desk;
    $('#case-actions').hidden = view!=='case';
    $('#desk-debug').hidden = this.session.mode!=='local' || !!this.current;
    const localRole= employee || view==='reimbursements' && !reviewingClaims ? 'employee' : ['contracts','contract'].includes(view)?'legal':this.session.local_review_role || 'auditor';
    const shownRole=this.current?.role || localRole;
    const badge=$('#company-persona');
    badge.hidden=guest || ['account','team'].includes(view);
    badge.textContent=(this.current?signed.name:this.localNames[shownRole])+' · '+this.roles[shownRole];
    badge.title=this.current?this.current.name:'本机演示身份';
    $('#debug-persona').value=localRole;
    $('#payment-ledger-link').hidden = guest;
    $('#payment-ledger-link').href = this.hash(employee?'my-payments':'desk');
    const health=$('#connection');
    health.dataset.payment=String(paymentView);
    health.hidden=!paymentView || health.dataset.offline!=='true';
    const account=$('#nav-account');
    account.textContent=signed?'我的账号':'员工登录';
    account.title=signed?signed.name+' · 账号与退出登录':'使用员工账号登录';
    const search=$('#quick-open'), searchTitle=view==='case'?'查找底稿':'查找操作', shortcut=search.querySelector('kbd').textContent;
    search.querySelector('span').textContent=searchTitle;
    search.title=(view==='case'?'查找本版审核发现、原件或操作':'查找当前工作区可用的操作')+' · '+shortcut;
    search.setAttribute('aria-label',searchTitle+' '+shortcut);
    $('#quick-title').textContent=searchTitle;
    $('#quick-query').placeholder=view==='case'?'查找本版审核发现、原件或操作':'查找工作区操作';
    $('#nav-team').hidden = this.current?.role !== 'admin';
    $('#workspace-nav').hidden = $('#nav-team').hidden && $('#nav-apply').hidden;
    $('#nav-library').hidden = employee || (!signed && this.session.mode === 'saas');
    $('#nav-library').href = this.hash('library');
    const name = this.current?.name || '本机工作区';
    $('#workspace-name').textContent=this.current?.name || '';
    $('#workspace-name').hidden=!this.current;
    $('#library-scope').textContent = name;
    $('#nav-team').href = this.hash('team');
    $('#nav-rules').href = this.hash('rules');
    $('#nav-rules').hidden=employee || this.current?.role==='legal';
    for (const back of document.querySelectorAll('.back')) back.href = guest ? '#account' : this.hash(employee?'my-payments':'desk');
    $('#rules .back').textContent = guest ? '返回员工登录' : '返回工作台';
  },
  field(form, title, key, options = {}) {
    const field = el('input');
    field.name = key; field.required = true; field.type = options.type || 'text';
    field.maxLength = options.max || 80; field.autocomplete = options.auto || 'off';
    if (options.min) field.minLength = options.min;
    const label = el('label',title); label.append(field); form.append(label);
    return field;
  },
  submit(form, title, callback) {
    const error = el('p'); error.setAttribute('role','alert');
    const button = el('button',title,'primary'); button.type = 'submit';
    form.append(error, button); form.addEventListener('submit',async event => {
      event.preventDefault(); button.disabled = true; error.textContent = '';
      try { await callback(Object.fromEntries(new FormData(form))); }
      catch (problem) { error.textContent = problem.message; }
      finally { button.disabled = false; }
    });
  },
  async logout() {
    await post('/api/auth/logout',{});
    Desk.reset(); resetIntake(); this.authMode = 'login'; this.freshInvite = null; this.returnTo = null;
    this.session = null; this.current = null; state.bundle = null; state.detail = null; state.cases = [];
    this.announceAccountChange();
    for (const id of ['case-panel','case-list','team-panel']) $('#'+id).replaceChildren();
    location.hash = 'account'; await refresh();
  },
  go(id) {
    const route=this.route();
    const keepPage=!route.id && /^(?:apply|contracts|contract\/[a-f0-9]{32}|reimbursements|reimbursement-review)$/.test(route.page);
    const query=keepPage && route.page==='apply' && route.params.size?'?'+route.params:'';
    const role=this.session.workspaces.find(w=>w.id===id)?.role;
    location.hash='w/'+id+'/'+(keepPage?route.page:this.defaultPage(role))+query;
  },
  account(invite) {
    const panel = $('#account-panel'); panel.replaceChildren();
    const session = this.session;
    const intake=invite ? null : requestedIntakeProfile();
    const route=this.route(), applying=!route.id && route.page==='apply', entry=this.workspaceEntry();
    const accountTitle=invite?'加入企业':session.user?'我的账号':this.authMode==='register'?'注册员工账号':'员工登录';
    $('#account-title').textContent=document.title=accountTitle;
    if (session.user) {
      const user = session.user;
      const current = box('panel',el('h2',user.name),el('p',user.login,'muted'));
      current.append(action('退出登录',()=>this.logout().catch(alertText),'plain'));
      if (invite) {
        const form = el('form'); form.append(el('p','使用当前账号接受企业邀请。'));
        this.submit(form,'接受邀请',async () => {
          const data = await post('/api/workspaces/join',{invite}); await this.load(); this.go(data.selected);
        }); current.append(form);
      }
      const multiple=session.mode==='saas' && !this.current && session.workspaces.length>1;
      const choosing=multiple && (intake || applying), choosingEntry=multiple && entry && !choosing;
      const page=applying?'apply'+(route.params.size?'?'+route.params:''):entry || 'desk';
      const actionLabel=choosing?'在此新建':choosingEntry?({contracts:'进入合同审核',reimbursements:'进入员工报销',desk:'进入付款审核','reimbursement-review':'进入报销审核'}[entry]):'进入工作区';
      const list = box('panel',el('h2',choosing?'选择本次审计所属企业':choosingEntry?'选择工作区':'我的企业'));
      if (choosing) list.append(el('p',intake?.label || '新建付款申请','small'));
      for (const space of session.workspaces) list.append(box('line panel-head',
        box('',el('strong',space.name),el('small',this.roles[space.role],'small')),
        link(actionLabel,'#w/'+space.id+'/'+(choosing || choosingEntry?page:this.defaultPage(space.role)),'button')));
      if (!session.workspaces.length) list.append(el('p','可创建企业或打开财务负责人发给你的邀请链接。'));
      const form = el('form'); this.field(form,'企业名称','name');
      this.submit(form,'创建企业',async data => {
        const result = await post('/api/workspaces',data); await this.load(); this.go(result.selected);
      });
      list.append(fold('创建新的企业工作区',form));
      if (choosing) list.append(link('取消新建','/app#account','text-button'));
      panel.append(box('account-grid',current,list));
      return;
    }
    const registering = this.authMode === 'register';
    const form = el('form','','panel auth-card');
    form.append(el('h2',registering ? (invite ? '注册并加入企业' : '开通企业工作区') : '登录工作区'));
    if (intake) form.append(el('p','登录后继续新建「'+intake.label+'」审计。','small'));
    if (registering && !invite) this.field(form,'企业名称','workspace');
    if (registering) this.field(form,'姓名','name',{max:50,auto:'name'});
    this.field(form,'登录名','login',{min:3,auto:'username'});
    this.field(form,registering?'密码（至少 12 个字符）':'密码','password',{type:'password',max:128,
      min:registering?12:1,auto:registering?'new-password':'current-password'});
    this.submit(form,registering ? '注册并进入' : '登录',async data => {
      if (invite && registering) data.invite = invite;
      const info = await post('/api/auth/'+(registering?'register':'login'),data);
      this.session = info;
      this.announceAccountChange();
      if (invite && !registering) {
        const result = await post('/api/workspaces/join',{invite}); await this.load(); this.go(result.selected); return;
      }
      const next = info.selected || info.workspaces[0]?.id;
      const wanted = this.returnTo;
      this.returnTo = null;
      if (wanted && info.workspaces.some(w=>wanted.startsWith('#w/'+w.id+'/'))) location.hash = wanted;
      else if (next && !((intake || applying || entry) && info.mode==='saas' && info.workspaces.length>1)) this.go(next);
      else if (applying || entry) await refresh();
      else { location.hash = 'account'; await refresh(); }
    });
    form.append(action(registering?'已有账号，去登录':(invite?'创建账号并接受邀请':'创建企业账号'),()=>{
      this.authMode = registering?'login':'register'; this.account(invite);
    },'text-button'));
    const mark = el('img'); mark.src = '/assets/fish-mark.png'; mark.alt = ''; mark.width = mark.height = 42;
    const info = box('auth-aside document-mat',mark,el('h2','企业工作区'),el('p','员工提交报销，财务核对原件并反馈结果，法务登记合同。财务负责人维护企业规则与成员。'));
    if (session.mode === 'local') info.append(link('打开本机工作台','#desk','button'));
    else info.append(link('查看产品演示','/','button'));
    panel.append(box('account-grid access-layout',form,info));
  },
  usagePanel(usage) {
    const limits = usage.limits;
    const list = el('dl','','usage-list');
    const rows = [
      ['本月新建任务',usage.monthly_cases+' / '+limits.monthly_cases],
      ['正在排队或处理',usage.active_cases+' / '+limits.active_cases],
      ['原件存储',(usage.storage_bytes/1048576).toLocaleString('zh-CN',{maximumFractionDigits:2})+' / '+limits.storage_mib+' MiB'],
      ['本月模型请求',usage.requests+' / '+limits.monthly_requests],
      ['模型已报告的输入 / 输出 token',usage.input_tokens.toLocaleString('zh-CN')+' / '+usage.output_tokens.toLocaleString('zh-CN')],
    ];
    for (const [title,value] of rows) list.append(el('dt',title),el('dd',value));
    const panel = box('panel',box('panel-head',el('h2','企业用量'),el('small',usage.period+' · 北京时间','small')),list);
    if (usage.unreported) panel.append(el('p',usage.unreported+' 次请求尚无完整 token 回执。','muted'));
    return panel;
  },
  async team(epoch) {
    const space = this.current; const url = '/api/workspaces/'+space.id;
    const data = await api(url+'/team'); if (epoch !== state.epoch) return;
    const list = box('panel',el('h2',space.name+' · 成员'));
    for (const member of data.members) {
      const group = box('panel-head line',box('',el('strong',member.name),el('small',member.login,'small')));
      const select = el('select'); select.setAttribute('aria-label',member.name+'的角色');
      for (const [value,title] of Object.entries(this.roles)) select.add(new Option(title,value,false,value===member.role));
      select.add(new Option('移出企业','remove'));
      const update = action('保存', async ()=>{
        if (select.value==='remove' && !window.confirm('确认将 '+member.name+' 移出此企业？')) return;
        update.disabled=true;
        try { await post(url+'/members/'+member.id,{role:select.value}); await this.load(); await refresh(); }
        catch(error){alertText(error);} finally {update.disabled=false;}
      }); group.append(box('flow',select,update)); list.append(group);
    }
    const form = el('form','','panel'); form.append(el('h2','邀请成员'));
    const label = el('label','邀请角色'); const select = el('select'); select.name='role';
    select.add(new Option('员工 · 提交和跟踪自己的资料','employee'));
    select.add(new Option('财务 · 审核付款和报销','auditor'));
    select.add(new Option('法务 · 登记与核查合同','legal'));label.append(select);form.append(label);
    this.submit(form,'生成邀请链接',async values=>{
      const invite=await post(url+'/invites',values);
      this.freshInvite={workspace:space.id,id:invite.id,url:location.origin+location.pathname+'#invite/'+invite.token};await refresh();
    });
    const fresh=this.freshInvite;
    if (fresh?.workspace===space.id && data.invites.some(row=>row.id===fresh.id)) {
      const input=el('input');input.value=fresh.url;input.readOnly=true;input.setAttribute('aria-label','本次生成的邀请链接');
      const copy=action('复制链接',async()=>{try{await navigator.clipboard.writeText(input.value);copy.textContent='已复制';}
        catch{input.focus();input.select();}});
      form.append(el('p','此链接 72 小时内可使用一次，请直接交给受邀人。','muted'),input,copy);
    }
    const invites=box('panel',el('h2','待使用的邀请'));
    for(const item of data.invites) invites.append(box('line panel-head',el('span',this.roles[item.role]+' · '+time(item.expires*1000)+' 到期'),
      action('撤销',async()=>{try{await post(url+'/invites/'+item.id+'/cancel',{});await refresh();}catch(e){alertText(e);}})));
    if(!data.invites.length) invites.append(el('p','暂无待使用的邀请。','muted'));
    const names={workspace_created:'创建企业',invite_created:'生成邀请',invite_accepted:'接受邀请',invite_cancelled:'撤销邀请',member_changed:'变更成员权限'};
    const timeline=fold('查看成员操作记录',...data.events.map(row=>box('line',el('strong',row.actor+' · '+names[row.action]),
      el('small',time(row.at*1000)+' · '+(this.roles[row.target]||row.target),'small'))));
    $('#team-panel').replaceChildren(box('grid',box('',list,this.usagePanel(data.usage)),box('',form,invites)),timeline);
  }
};
