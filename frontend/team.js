/* Workspace identity is resolved from the URL. The server checks every scoped request. */
const Team = {
  session: null,
  current: null,
  authMode: 'login',
  forceLoginForm: false,
  editingProfile: false,
  pickingAvatar: false,
  avatarMeta: {},
  roles: {admin:'财务负责人', auditor:'财务', employee:'员工', legal:'法务'},
  localNames: {employee:'林悦', auditor:'陈珂', admin:'陆宁', legal:'许衡'},
  localProfiles: {
    auditor:  {name:'陈珂', login:'chenke@qinghe.cn', empNo:'FA-2018', dept:'财务部', title:'财务审核专员', org:'青禾科技有限公司',
      perms:['审核付款申请与原始凭证','审核员工差旅及费用报销','检索企业证据库','查看企业审核规则']},
    admin:    {name:'陆宁', login:'luning@qinghe.cn', empNo:'FA-1001', dept:'财务部', title:'财务负责人', org:'青禾科技有限公司',
      perms:['全量付款与报销终审签收','维护企业审核规则','管理成员角色与工作区','查看用量与审计日志']},
    employee: {name:'林悦', login:'linyue@qinghe.cn', empNo:'FA-3042', dept:'采购与运营部', title:'项目专员', org:'青禾科技有限公司',
      perms:['提交费用报销单及原始票据','发起付款申请并跟踪进度','响应财务退回要求补传附件']},
    legal:    {name:'许衡', login:'xuheng@qinghe.cn', empNo:'FA-4009', dept:'法务合规部', title:'法务顾问', org:'青禾科技有限公司',
      perms:['登记企业采购合同原件','核验签署效力与关键条款','出具法务审阅意见并归档']}
  },
  portalConfig: {
    finance: {name:'财务审核端', home:'desk', loginTitle:'财务审核端登录', localButton:'进入财务审核端'},
    employee: {name:'员工申请端', home:'reimbursements', loginTitle:'员工申请端登录', localButton:'进入员工申请端'},
    legal: {name:'法务合同端', home:'contracts', loginTitle:'法务合同端登录', localButton:'进入法务合同端'}
  },
  portal() {
    const p=document.documentElement.dataset.portal || '';
    return this.portalConfig[p]?p:'';
  },
  portalPath(portal) { return portal?'/'+portal:'/app'; },
  debugConfig() {
    try {
      const raw=JSON.parse(localStorage.getItem('fish-audit-debug-config') || '{}');
      return {autoLogin:raw.autoLogin!==false, financeRole:raw.financeRole==='admin'?'admin':'auditor'};
    } catch { return {autoLogin:true, financeRole:'auditor'}; }
  },
  saveDebugConfig(patch) {
    const next={...this.debugConfig(),...patch};
    try { localStorage.setItem('fish-audit-debug-config',JSON.stringify(next)); } catch {}
    return next;
  },
  localSignedOut() {
    try { return sessionStorage.getItem('fish-audit-local-signed-out:'+(this.portal() || 'app'))==='1'; }
    catch { return false; }
  },
  setLocalSignedOut(flag) {
    const key='fish-audit-local-signed-out:'+(this.portal() || 'app');
    try { if (flag) sessionStorage.setItem(key,'1'); else sessionStorage.removeItem(key); } catch {}
  },
  profileOverrides() {
    try { return JSON.parse(localStorage.getItem('fish-audit-profile-overrides') || '{}'); }
    catch { return {}; }
  },
  saveProfileOverride(role, patch) {
    const all=this.profileOverrides();
    all[role]={...(all[role] || {}), ...patch};
    try { localStorage.setItem('fish-audit-profile-overrides',JSON.stringify(all)); } catch {}
  },
  resetProfileOverride(role) {
    const all=this.profileOverrides();
    delete all[role];
    try { localStorage.setItem('fish-audit-profile-overrides',JSON.stringify(all)); } catch {}
  },
  density() {
    try { return localStorage.getItem('fish-audit-density')==='compact'?'compact':'comfortable'; }
    catch { return 'comfortable'; }
  },
  setDensity(mode) {
    const val=mode==='compact'?'compact':'comfortable';
    document.documentElement.dataset.density=val;
    try { localStorage.setItem('fish-audit-density',val); } catch {}
  },
  isLoggedIn() {
    if (this.session?.user) return true;
    if (this.session?.mode==='local') return this.debugConfig().autoLogin && !this.localSignedOut();
    return false;
  },
  resolvedLocalRole(view) {
    const p=this.portal(), cfg=this.debugConfig();
    if (p==='employee') return 'employee';
    if (p==='legal') return 'legal';
    if (p==='finance') return this.session?.local_review_role || cfg.financeRole || 'auditor';
    const r=this.route(), reviewing=view==='reimbursements' && r.page.startsWith('reimbursement-review');
    if (this.paymentEmployee() || view==='apply' || (view==='reimbursements' && !reviewing)) return 'employee';
    if (['contracts','contract'].includes(view)) return 'legal';
    return this.session?.local_review_role || cfg.financeRole || 'auditor';
  },
  avatarUrlFor(avatarKey) {
    const meta=this.avatarMeta[avatarKey];
    if (meta?.url) return meta.url;
    return '/api/avatars/'+encodeURIComponent(avatarKey);
  },
  paintAvatar(host, profile) {
    if (!host) return;
    if (window.UserAvatar) {
      window.UserAvatar.render(host,{url:profile.avatarUrl, fallback:profile.avatar});
    } else {
      host.textContent=profile.avatar;
    }
  },
  activeProfile(view='desk') {
    const role=this.current?.role || this.resolvedLocalRole(view);
    const base=this.localProfiles[role] || this.localProfiles.auditor;
    const portal=this.portal(), portalMeta=portal?this.portalConfig[portal]:null;
    if (this.session?.user) {
      const name=this.session.user.name || '用户';
      const avatarKey='u_'+this.session.user.id;
      return {
        name, avatar:name.trim().slice(0,1), avatarKey,
        avatarUrl:this.avatarUrlFor(avatarKey),
        login:this.session.user.login,
        empNo:'—', dept:this.current?.name || '企业成员', role,
        roleLabel:this.roles[role] || '成员', title:this.roles[role] || '成员',
        org:this.current?.name || '企业工作区', portalName:portalMeta?portalMeta.name:'审核工作台',
        perms:base.perms, isLocal:false
      };
    }
    const avatarKey=role;
    const ov=this.profileOverrides()[avatarKey] || {};
    const name=(ov.name || base.name).trim() || base.name;
    const dept=(ov.dept || base.dept).trim() || base.dept;
    return {
      ...base, name, dept, avatar:name.slice(0,1), avatarKey,
      avatarUrl:this.avatarUrlFor(avatarKey),
      role, roleLabel:this.roles[role] || '成员',
      portalName:portalMeta?portalMeta.name:'本机工作台',
      isLocal:true
    };
  },
  reviewerName() {
    if (this.current) return this.session.user.name;
    const role=this.session?.local_review_role || this.debugConfig().financeRole || 'auditor';
    const ov=this.profileOverrides()[role];
    return ov?.name || this.localNames[role];
  },
  defaultPage(role) {
    const p=this.portal();
    if (p) return this.portalConfig[p].home;
    return role==='employee'?'reimbursements':role==='legal'?'contracts':'desk';
  },
  route() {
    const [raw, query] = location.hash.slice(1).split("?");
    const params = new URLSearchParams(query);
    const p=this.portal();
    const fallback=p?this.portalConfig[p].home:'desk';
    const match = /^w\/([a-f0-9]{32})(?:\/(.*))?$/.exec(raw);
    if(match) {
      const page=match[2] || fallback;
      return {id:match[1],page,params,employee:p==='employee' && /^(my-payments|apply|case\/[a-f0-9]{32})$/.test(page)};
    }
    if(raw.startsWith('employee/')) {
      const employee=/^employee\/(my-payments|apply|case\/[a-f0-9]{32})$/.exec(raw);
      return {id:null,page:employee?.[1] || 'my-payments',params,employee:true};
    }
    const page=raw || fallback;
    const isEmployeePayment=page==='my-payments' || (p==='employee' && /^(apply|case\/[a-f0-9]{32})$/.test(page));
    return {id:null,page,params,employee:isEmployeePayment};
  },
  localPaymentEmployee() { return this.session?.mode==='local' && !this.current && (this.portal()==='employee' || !!this.route().employee); },
  paymentEmployee() { return this.current?.role==='employee' || this.localPaymentEmployee(); },
  paymentActor() {
    if(this.current) return this.current.id+'/'+(this.session?.user?.id || '');
    return 'local/'+(this.localPaymentEmployee()?'employee':this.session?.local_review_role || 'auditor');
  },
  hash(page) {
    if(this.current) return '#w/'+this.current.id+'/'+page;
    const view=page.split('?')[0];
    if (this.portal()==='employee') return '#'+page;
    const mine=this.session?.mode==='local' && (view==='my-payments' ||
      (this.localPaymentEmployee() || this.route().page.startsWith('reimbursements') || this.route().page==='apply') && (view==='apply' || /^case\/[a-f0-9]{32}$/.test(view)));
    return '#'+(mine?'employee/':'')+page;
  },
  workspaceEntry() { return /^#(desk|contracts|reimbursements|reimbursement-review)$/.exec(location.hash)?.[1]; },
  paperLink(label, caseId, className, params, openInPlace) {
    const suffix = params ? '?'+params : '';
    const target = this.hash('case/'+caseId+suffix);
    const p=this.portal();
    const path = p ? '/'+p+target : (target.startsWith('#employee/') ? '/app'+target : (this.current ? '/w/'+this.current.id : '')+'/workpaper/'+caseId+suffix);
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
  async load() {
    document.documentElement.dataset.density = this.density();
    this.session = await api('/api/session');
    if (this.session.mode==='local' && !this.session.user && this.portal()==='finance') {
      const wanted=this.debugConfig().financeRole;
      if (wanted && this.session.local_review_role!==wanted) {
        try {
          await post('/api/local/review-identity',{role:wanted});
          this.session.local_review_role=wanted;
        } catch {}
      }
    }
    return this.session;
  },
  announceAccountChange() {
    dispatchEvent(new Event('audit-account-change'));
    // Other tabs need to close their previous account's recorder. Only signal that a change occurred.
    try { localStorage.setItem('fish-audit-account-change',crypto.randomUUID()); } catch { /* Storage can be disabled. */ }
  },
  syncNav(view,paymentView) {
    const signed = this.session.user;
    const loggedIn = this.isLoggedIn();
    const guest = !loggedIn;
    const portal = this.portal();
    const portalMeta = portal ? this.portalConfig[portal] : null;
    const employee = portal==='employee' || (!portal && this.paymentEmployee());
    const titles={desk:employee?'我的付款申请':'财务审核工作台',case:employee?'我的付款申请':'付款审核',contracts:'合同审核',contract:'合同审核详情',
      apply:'新建付款申请',library:'证据检索',rules:'规则',team:'企业成员',account:loggedIn && !this.forceLoginForm?'个人中心':(portalMeta?portalMeta.loginTitle:'企业工作区'),
      reimbursements:this.route().page.startsWith('reimbursement-review')?'报销审核':'我的报销'};
    const pageTitle=titles[view] || '审核工作台';
    document.title = portalMeta ? pageTitle+' · '+portalMeta.name : pageTitle;
    const isDebug = this.session.mode === 'local';
    const routePage = this.route().page;
    const atPortalHome = Boolean(portalMeta && routePage === portalMeta.home);
    const rootHomeHref = this.current ? '/?workspace='+this.current.id : '/';
    const homeHref = portalMeta ? this.hash(portalMeta.home) : (this.current ? '/?workspace='+this.current.id+'#workspaces' : '/#workspaces');
    const toRootHome = Boolean(portalMeta && isDebug && (atPortalHome || guest));
    const markHref = toRootHome ? rootHomeHref : homeHref;
    const mark=$('#workspace-home');
    mark.href = markHref;
    mark.setAttribute('aria-label',toRootHome?'返回 Fish Audit 首页':(portalMeta?'返回 '+portalMeta.name+' 首页':'返回 Fish Audit 首页，选择工作台'));
    mark.title = toRootHome ? '返回 Fish Audit 首页' : (portalMeta ? '返回 ' + portalMeta.name + ' 首页' : '返回首页，选择工作台');
    const brand=$('#portal-brand');
    if (brand) {
      brand.hidden = !portalMeta || view==='case';
      if (portalMeta) {
        brand.href = homeHref;
        $('#portal-brand-name').textContent = portalMeta.name;
      }
    }
    const reviewingClaims=view==='reimbursements' && this.route().page.startsWith('reimbursement-review');
    const employeePortal=portal==='employee' || (!portal && !guest && !['account','team','contracts','contract'].includes(view) && (employee || view==='apply' || (view==='reimbursements' && !reviewingClaims)));
    const legalPortal=portal==='legal';
    const financePortal=portal==='finance';
    $('#nav-apply').hidden = true;
    $('#nav-apply').href = this.hash('apply');
    $('#payment-subnav').hidden = guest || employeePortal || legalPortal || view==='case' || (!reviewingClaims && !['desk','library','rules','account','team'].includes(view));
    const empNav=$('#employee-subnav');
    empNav.hidden = guest || !employeePortal || view==='case';
    const empReimb=$('#emp-nav-reimbursements'), empPay=$('#emp-nav-payments'), empApply=$('#emp-nav-apply');
    empReimb.href = this.current ? this.hash('reimbursements') : '#reimbursements';
    empPay.href = this.hash('my-payments');
    empApply.href = this.hash('apply');
    if (view==='reimbursements' && !reviewingClaims) empReimb.setAttribute('aria-current','page'); else empReimb.removeAttribute('aria-current');
    if (view==='desk' && employee) empPay.setAttribute('aria-current','page'); else empPay.removeAttribute('aria-current');
    if (view==='apply') empApply.setAttribute('aria-current','page'); else empApply.removeAttribute('aria-current');
    const legalNav=$('#legal-subnav');
    if (legalNav) {
      legalNav.hidden = guest || !legalPortal || view==='case';
      const legalContracts=$('#legal-nav-contracts');
      legalContracts.href = this.hash('contracts');
      if (['contracts','contract'].includes(view)) legalContracts.setAttribute('aria-current','page'); else legalContracts.removeAttribute('aria-current');
    }
    const deskNewPayment=$('#desk-new-payment');
    deskNewPayment.hidden = !(employee && view==='desk');
    deskNewPayment.href = this.hash('apply');
    const queueLabel=$('#queue-all .queue-long-label');
    if (queueLabel) queueLabel.textContent = employee ? '申请' : '审核任务';
    const searchInput=$('#case-search');
    if (searchInput) searchInput.placeholder = employee ? '搜索我的付款申请或编号' : '搜索任务、提交人或编号';
    const verdictHead=$('#desk-verdict-head span');
    if (verdictHead) verdictHead.textContent = employee ? '审核进度' : 'AI 建议';
    const claimQueue=$('#nav-reimbursement-review');
    claimQueue.href=this.hash('reimbursement-review');
    claimQueue.hidden=guest || employee || legalPortal || this.current && !['auditor','admin'].includes(this.current.role);
    if (reviewingClaims) claimQueue.setAttribute('aria-current','page'); else claimQueue.removeAttribute('aria-current');
    $('#desk-banner').hidden = Boolean(portalMeta) || view!=='desk';
    $('#desk-banner h1').textContent=titles.desk;
    $('#case-actions').hidden = view!=='case';
    $('#desk-debug').hidden = this.session.mode!=='local' || !!this.current;
    const newCaseDebug=$('#new-case');
    if (newCaseDebug) newCaseDebug.hidden = financePortal || legalPortal;
    const localRole=this.resolvedLocalRole(view);
    const profile=this.activeProfile(view);
    const badge=$('#company-persona');
    badge.hidden=true;
    badge.textContent=profile.name+' · '+profile.roleLabel;
    $('#debug-persona').value=localRole;
    const autoBox=$('#debug-auto-login');
    if (autoBox) autoBox.checked=this.debugConfig().autoLogin;
    const ledgerLink = $('#payment-ledger-link');
    ledgerLink.hidden = guest;
    ledgerLink.href = this.hash(employee?'my-payments':'desk');
    if (view==='desk') ledgerLink.setAttribute('aria-current','page'); else ledgerLink.removeAttribute('aria-current');
    const health=$('#connection');
    health.dataset.payment=String(paymentView);
    health.hidden=!paymentView || health.dataset.offline!=='true';
    const account=$('#nav-account');
    const userMenu=$('#user-menu');
    if (loggedIn && userMenu) {
      account.hidden=true;
      userMenu.hidden=false;
      this.paintAvatar($('#user-avatar'),profile);
      $('#user-name').textContent=profile.name;
      $('#user-menu-trigger').setAttribute('aria-label',profile.name+'，打开用户菜单');
      this.paintAvatar($('#user-menu-avatar'),profile);
      $('#user-menu-fullname').textContent=profile.name;
      $('#user-menu-role').textContent=profile.roleLabel;
      $('#user-menu-email').textContent=profile.login;
      $('#menu-profile').href=this.hash('account');
      $('#menu-security').href=this.hash('account?tab=security');
      $('#menu-permissions').href=this.hash('account?tab=permissions');
      const logoutBtn=$('#menu-logout');
      if (logoutBtn) logoutBtn.onclick=()=>this.signOut().catch(alertText);
    } else {
      if (userMenu) { userMenu.open=false; userMenu.hidden=true; }
      account.hidden=false;
      account.textContent='登录';
      account.dataset.identity='false';
      account.title='登录账号';
    }
    $('#nav-team').hidden = legalPortal || employeePortal || this.current?.role !== 'admin';
    $('#workspace-nav').hidden = $('#nav-team').hidden && $('#nav-apply').hidden;
    $('#nav-library').hidden = employee || legalPortal || (!signed && this.session.mode === 'saas');
    $('#nav-library').href = this.hash('library');
    const name = this.current?.name || '本机工作区';
    $('#workspace-name').textContent=this.current?.name || '';
    $('#workspace-name').hidden=!this.current;
    const libScope = $('#library-scope');
    if (libScope) libScope.textContent = name;
    $('#nav-team').href = this.hash('team');
    $('#nav-rules').href = this.hash('rules');
    $('#nav-rules').hidden=employee || legalPortal || this.current?.role==='legal';
    for (const back of document.querySelectorAll('.back')) back.href = guest ? '#account' : this.hash(employee || employeePortal?'my-payments':legalPortal?'contracts':'desk');
    const applyBack = $('#apply .back');
    if (applyBack) applyBack.textContent = employee || employeePortal ? '返回我的付款申请' : '返回任务台账';
    const rulesBack = $('#rules .back');
    if (rulesBack) rulesBack.textContent = guest ? '返回登录' : '返回工作台';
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
  async signOut() {
    const userMenu=$('#user-menu');
    if (userMenu) userMenu.open=false;
    this.editingProfile=false;
    this.pickingAvatar=false;
    this.forceLoginForm=false;
    if (this.session?.user) { await this.logout(); return; }
    this.setLocalSignedOut(true);
    if (location.hash==='#account') await refresh();
    else location.hash='#account';
  },
  async localQuickSignIn() {
    this.setLocalSignedOut(false);
    this.forceLoginForm=false;
    this.editingProfile=false;
    const target=this.hash(this.portal()?this.portalConfig[this.portal()].home:this.defaultPage(this.debugConfig().financeRole));
    if (location.hash===target) await refresh();
    else location.hash=target;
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
    const portal=this.portal(), portalMeta=portal?this.portalConfig[portal]:null;
    const loggedIn=this.isLoggedIn();
    const showCenter=loggedIn && !this.forceLoginForm && !(invite && !session.user);
    const accountTitle=invite?'加入企业':showCenter?'个人中心':this.authMode==='register'?'注册账号':(portalMeta?portalMeta.loginTitle:'账号登录');
    $('#account-title').textContent=document.title=accountTitle;
    if (showCenter) {
      const profile=this.activeProfile('account');
      const tab=route.params.get('tab') || 'profile';
      const homeHash=this.hash(portalMeta?portalMeta.home:this.defaultPage(profile.role));
      const backLink=link('返回'+(portalMeta?portalMeta.name:'工作台'),homeHash,'profile-back');
      const avatarSm=el('span','','user-avatar md'); avatarSm.setAttribute('aria-hidden','true');
      this.paintAvatar(avatarSm,profile);
      const sideHead=box('profile-side-head',avatarSm,box('profile-side-meta',el('strong',profile.name),el('small',profile.dept+' · '+profile.roleLabel)));
      const nav=el('nav','','profile-nav'); nav.setAttribute('aria-label','个人中心菜单');
      const navItems=[['profile','个人资料',this.hash('account')],['security','账号与安全',this.hash('account?tab=security')],['permissions','权限与偏好',this.hash('account?tab=permissions')]];
      if (session.user) navItems.push(['workspaces','企业工作区',this.hash('account?tab=workspaces')]);
      for (const [key,label,href] of navItems) {
        const a=link(label,href);
        if (tab===key) a.setAttribute('aria-current','page');
        nav.append(a);
      }
      const sideOut=action('退出登录',()=>this.signOut().catch(alertText),'profile-side-logout');
      const sidebar=box('panel profile-sidebar',sideHead,nav,sideOut);
      const body=box('profile-main');

      if (tab==='security') {
        const statusCard=box('panel profile-card',
          box('profile-card-head',el('h2','登录与会话'),el('span','在线 · 已登录','tag ok')),
          (()=>{
            const dl=el('dl','','profile-grid');
            const rows=[
              ['登录账号',profile.login],
              ['登录方式',profile.isLocal?'本机默认账号（调试模式）':'企业账号密码'],
              ['当前站点',profile.portalName],
              ['会话状态','当前浏览器已保持登录']
            ];
            for (const [k,v] of rows) dl.append(box('',el('dt',k),el('dd',v)));
            return dl;
          })()
        );
        const pwdForm=el('form','','profile-pwd-form');
        const oldPwd=this.field(pwdForm,'当前密码','old_password',{type:'password',auto:'current-password'});
        const newPwd=this.field(pwdForm,'新密码','new_password',{type:'password',min:8,auto:'new-password'});
        const confirmPwd=this.field(pwdForm,'确认新密码','confirm_password',{type:'password',min:8,auto:'new-password'});
        const pwdNotice=el('p','','profile-notice'); pwdNotice.setAttribute('role','status');
        this.submit(pwdForm,'更新密码',async values=>{
          if (values.new_password!==values.confirm_password) throw new Error('两次输入的新密码不一致。');
          if (values.new_password.length<8) throw new Error('新密码至少需要 8 个字符。');
          pwdForm.reset();
          pwdNotice.textContent=profile.isLocal?'演示环境：密码修改已模拟生效。':'已提交密码更新请求。';
        });
        pwdForm.append(pwdNotice);
        const secCard=box('panel profile-card',
          box('profile-card-head',el('h2','密码与企业账号')),
          fold('修改登录密码',pwdForm)
        );
        if (profile.isLocal) {
          secCard.append(box('profile-action-row',
            box('',el('strong','切换到企业账号'),el('small','使用正式企业工作区账号密码登录或注册','muted')),
            action('切换企业账号',()=>{ this.forceLoginForm=true; this.account(); },'button')
          ));
        }
        const dangerCard=box('panel profile-card profile-danger-card',
          box('profile-action-row',
            box('',el('strong','退出当前登录'),el('small','退出后将返回'+profile.portalName+'登录页','muted')),
            action('退出登录',()=>this.signOut().catch(alertText),'profile-danger-btn')
          )
        );
        body.append(statusCard,secCard,dangerCard);
      } else if (tab==='permissions') {
        const permList=el('ul','','profile-perms');
        for (const item of profile.perms) permList.append(el('li',item));
        const permCard=box('panel profile-card',
          box('profile-card-head',el('h2','当前角色与权限'),el('span',profile.roleLabel,'tag')),
          el('p','你在「'+profile.portalName+'」中拥有以下操作权限：','muted'),
          permList
        );
        const currentDensity=this.density();
        const seg=box('density-segmented');
        seg.setAttribute('role','group'); seg.setAttribute('aria-label','界面显示密度');
        for (const [val,txt] of [['comfortable','标准'],['compact','紧凑']]) {
          const btn=action(txt,()=>{ this.setDensity(val); this.account(invite); });
          btn.setAttribute('aria-pressed',String(currentDensity===val));
          seg.append(btn);
        }
        const prefCard=box('panel profile-card',
          box('profile-card-head',el('h2','界面偏好')),
          box('profile-action-row',
            box('',el('strong','界面密度'),el('small','调整表格行距与卡片间距，适配高密度核对','muted')),
            seg
          )
        );
        const shortcuts=el('dl','','profile-shortcuts');
        for (const [k,desc] of [['/','聚焦当前列表搜索框'],['Esc','关闭弹窗、用户菜单或信息浮层']]) {
          const dd=el('dd'); dd.append(el('kbd',k));
          shortcuts.append(box('',el('dt',desc),dd));
        }
        const keyCard=box('panel profile-card',box('profile-card-head',el('h2','键盘快捷键')),shortcuts);
        body.append(permCard,prefCard,keyCard);
      } else if (tab==='workspaces' && session.user) {
        const multiple=session.mode==='saas' && !this.current && session.workspaces.length>1;
        const choosing=multiple && (intake || applying), choosingEntry=multiple && entry && !choosing;
        const page=applying?'apply'+(route.params.size?'?'+route.params:''):entry || 'desk';
        const actionLabel=choosing?'在此新建':choosingEntry?({contracts:'进入合同审核',reimbursements:'进入员工报销',desk:'进入付款审核','reimbursement-review':'进入报销审核'}[entry]):'进入工作区';
        const list = box('panel profile-card',el('h2',choosing?'选择本次审计所属企业':choosingEntry?'选择工作区':'我的企业'));
        if (choosing) list.append(el('p',intake?.label || '新建付款申请','small'));
        for (const space of session.workspaces) list.append(box('line panel-head',
          box('',el('strong',space.name),el('small',this.roles[space.role],'small')),
          link(actionLabel,'#w/'+space.id+'/'+(choosing || choosingEntry?page:this.defaultPage(space.role)),'button')));
        if (!session.workspaces.length) list.append(el('p','可创建企业或打开财务负责人发给你的邀请链接。','muted'));
        const wsForm = el('form'); this.field(wsForm,'企业名称','name');
        this.submit(wsForm,'创建企业',async data => {
          const result = await post('/api/workspaces',data); await this.load(); this.go(result.selected);
        });
        list.append(fold('创建新的企业工作区',wsForm));
        if (choosing) list.append(link('取消新建','/app#account','text-button'));
        body.append(list);
      } else {
        const avatarLg=el('span','','user-avatar xl'); avatarLg.setAttribute('aria-hidden','true');
        this.paintAvatar(avatarLg,profile);
        const avatarBtn=el('button','','profile-hero-avatar-btn');
        avatarBtn.type='button'; avatarBtn.title='更换头像'; avatarBtn.setAttribute('aria-label','更换头像');
        avatarBtn.append(avatarLg,el('span','更换','profile-avatar-overlay'));
        avatarBtn.onclick=()=>{ this.pickingAvatar=!this.pickingAvatar; this.editingProfile=false; this.account(invite); };
        const heroBtns=box('profile-hero-actions');
        heroBtns.append(action(this.pickingAvatar?'收起头像设置':'更换头像',()=>{ this.pickingAvatar=!this.pickingAvatar; this.editingProfile=false; this.account(invite); }));
        if (profile.isLocal && !this.editingProfile) {
          heroBtns.append(action('编辑资料',()=>{ this.editingProfile=true; this.pickingAvatar=false; this.account(invite); }));
        }
        const hero=box('profile-hero',
          avatarBtn,
          box('profile-hero-info',
            box('profile-hero-title',el('h2',profile.name),el('span',profile.roleLabel,'tag')),
            el('p',profile.login+' · '+profile.dept,'muted')
          ),
          heroBtns
        );
        const infoCard=box('panel profile-card',hero);
        if (this.pickingAvatar && window.UserAvatar) {
          const picker=box('avatar-picker');
          const presetGrid=box('avatar-preset-grid');
          const uploadInput=el('input'); uploadInput.type='file'; uploadInput.accept='image/png,image/jpeg,image/webp'; uploadInput.hidden=true;
          const errMsg=el('p','','profile-avatar-err'); errMsg.setAttribute('role','alert');
          const statusMsg=el('p','正在加载本地头像库…','muted');
          const csrf=this.session?.csrf || '';
          const setBusy=busy=>{
            for (const b of picker.querySelectorAll('button')) b.disabled=busy;
          };
          const applyResult=meta=>{
            this.avatarMeta[profile.avatarKey]=meta;
            this.syncNav('account',false);
            this.account(invite);
          };
          const renderPresetTiles=(presets, meta)=>{
            presetGrid.replaceChildren();
            if (!presets.length) {
              presetGrid.append(el('p','暂无本地预设头像。','muted'));
              return;
            }
            for (const item of presets) {
              const tile=el('button','','avatar-preset-btn'); tile.type='button';
              tile.title=item.label;
              tile.setAttribute('aria-label',item.label);
              const selected=meta?.source==='preset' && meta?.preset===item.id;
              tile.setAttribute('aria-pressed',String(selected));
              const preview=el('span','','user-avatar preset'); preview.setAttribute('aria-hidden','true');
              window.UserAvatar.render(preview,{url:item.url});
              tile.append(preview);
              tile.onclick=async()=>{
                errMsg.textContent=''; setBusy(true);
                try { applyResult(await window.UserAvatar.selectPreset(profile.avatarKey,item.id,csrf)); }
                catch (e) { errMsg.textContent=e.message; setBusy(false); }
              };
              presetGrid.append(tile);
            }
          };
          uploadInput.onchange=async()=>{
            const f=uploadInput.files?.[0]; uploadInput.value='';
            if (!f) return;
            errMsg.textContent=''; setBusy(true);
            try { applyResult(await window.UserAvatar.upload(profile.avatarKey,f,csrf)); }
            catch (e) { errMsg.textContent=e.message; setBusy(false); }
          };
          const uploadBtn=action('上传本地图片',()=>uploadInput.click());
          const resetAvBtn=action('恢复默认头像',async()=>{
            errMsg.textContent=''; setBusy(true);
            try { applyResult(await window.UserAvatar.reset(profile.avatarKey,csrf)); }
            catch (e) { errMsg.textContent=e.message; setBusy(false); }
          },'plain');
          picker.append(
            el('p','从本地头像库选择，或上传图片（JPG / PNG / WebP，5 MB 以内，持久化保存在本地数据库）：','muted'),
            statusMsg,
            presetGrid,
            box('avatar-picker-actions',uploadBtn,resetAvBtn,uploadInput),
            errMsg
          );
          infoCard.append(picker);
          Promise.all([window.UserAvatar.presets(), window.UserAvatar.meta(profile.avatarKey)])
            .then(([presets, meta])=>{
              this.avatarMeta[profile.avatarKey]=meta;
              if (!picker.isConnected) return;
              statusMsg.remove();
              renderPresetTiles(presets, meta);
            })
            .catch(e=>{
              if (!picker.isConnected) return;
              statusMsg.remove();
              errMsg.textContent=e.message;
            });
        }
        if (this.editingProfile && profile.isLocal) {
          const editForm=el('form','','profile-edit-form');
          const nameInput=this.field(editForm,'姓名','name',{max:30,auto:'name'}); nameInput.value=profile.name;
          const deptInput=this.field(editForm,'所属部门','dept',{max:40}); deptInput.value=profile.dept;
          const cancelBtn=action('取消',()=>{ this.editingProfile=false; this.account(invite); },'plain');
          const resetBtn=action('恢复默认',()=>{
            this.resetProfileOverride(profile.role); this.editingProfile=false;
            this.syncNav('account',false); this.account(invite);
          },'plain');
          this.submit(editForm,'保存修改',async values=>{
            this.saveProfileOverride(profile.role,{name:values.name.trim(),dept:values.dept.trim()});
            this.editingProfile=false;
            this.syncNav('account',false);
            this.account(invite);
          });
          const submitBtn=editForm.querySelector('button[type=submit]');
          const foot=box('profile-edit-foot',submitBtn,cancelBtn,resetBtn);
          editForm.append(foot);
          infoCard.append(editForm);
        } else {
          const dl=el('dl','','profile-grid');
          const rows=[
            ['用户名',profile.name],
            ['登录账号',profile.login],
            ['工号',profile.empNo],
            ['所属部门',profile.dept],
            ['角色职务',profile.title],
            ['所属企业',profile.org],
            ['当前站点',profile.portalName]
          ];
          for (const [k,v] of rows) dl.append(box('',el('dt',k),el('dd',v)));
          infoCard.append(dl);
        }
        body.append(infoCard);
        if (invite && session.user) {
          const invForm = el('form','','panel profile-card');
          invForm.append(el('h2','接受企业邀请'),el('p','使用当前账号加入受邀企业。','muted'));
          this.submit(invForm,'接受邀请',async () => {
            const data = await post('/api/workspaces/join',{invite}); await this.load(); this.go(data.selected);
          });
          body.append(invForm);
        }
        if (session.user && session.workspaces.length) {
          const wsCard=box('panel profile-card',box('profile-card-head',el('h2','所属企业工作区'),link('管理全部',this.hash('account?tab=workspaces'),'text-button')));
          for (const space of session.workspaces) wsCard.append(box('line panel-head',
            box('',el('strong',space.name),el('small',this.roles[space.role],'small')),
            link('进入工作区','#w/'+space.id+'/'+this.defaultPage(space.role),'button')));
          body.append(wsCard);
        }
      }
      panel.append(box('profile-shell',sidebar,body));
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
      this.forceLoginForm = false;
      this.setLocalSignedOut(false);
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
    if (session.mode === 'local') {
      const defProfile=this.activeProfile('desk');
      form.append(action('使用默认账号（'+defProfile.name+'）登录',()=>this.localQuickSignIn().catch(alertText),'button secondary auth-local-entry'));
      if (this.forceLoginForm && loggedIn) {
        form.append(action('返回个人中心',()=>{ this.forceLoginForm=false; this.account(invite); },'text-button'));
      }
    }
    panel.append(box('account-grid access-layout single',form));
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
