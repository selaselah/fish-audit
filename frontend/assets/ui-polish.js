(() => {
  // 1. Subtle glass header elevation when content scrolls beneath sticky headers
  const headers = [...document.querySelectorAll('.site-header, .bar')];
  if (headers.length) {
    let frame = 0;
    const syncScroll = () => {
      frame = 0;
      const scrolled = window.scrollY > 8;
      for (const header of headers) {
        if (scrolled) header.dataset.scrolled = 'true';
        else delete header.dataset.scrolled;
      }
    };
    const queue = () => { if (!frame) frame = requestAnimationFrame(syncScroll); };
    window.addEventListener('scroll', queue, { passive: true });
    window.addEventListener('pageshow', syncScroll);
    syncScroll();
  }

  // 2. Whisper-subtle pointer specular light tracking on frosted glass surfaces
  const finePointer = matchMedia('(hover: hover) and (pointer: fine)');
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const glassSelector = '.specimen.document-mat, .signing-sample, .inspection-sample, .start-preview, .audit-card';
  let pendingTarget = null, pendingX = 0, pendingY = 0, moveFrame = 0;

  const paintSheen = () => {
    moveFrame = 0;
    if (!pendingTarget) return;
    const rect = pendingTarget.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      pendingTarget.style.setProperty('--gx', `${(pendingX - rect.left).toFixed(1)}px`);
      pendingTarget.style.setProperty('--gy', `${(pendingY - rect.top).toFixed(1)}px`);
    }
  };

  document.addEventListener('pointermove', event => {
    if (!finePointer.matches || reducedMotion.matches || event.pointerType !== 'mouse') return;
    const card = event.target?.closest?.(glassSelector);
    if (!card) return;
    pendingTarget = card;
    pendingX = event.clientX;
    pendingY = event.clientY;
    if (!moveFrame) moveFrame = requestAnimationFrame(paintSheen);
  }, { passive: true });

  // 3. Natural backdrop-click dismissal for read-only viewer & preview dialogs
  const dismissibleDialogs = new Set(['sample-review', 'sample-compare', 'case-preview', 'payment-row-dialog', 'payment-mail-dialog']);
  document.addEventListener('click', event => {
    const dialog = event.target;
    if (!(dialog instanceof HTMLDialogElement) || !dialog.open || !dismissibleDialogs.has(dialog.id)) return;
    const rect = dialog.getBoundingClientRect();
    if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) {
      dialog.close();
    }
  });

  // 4. Gently keep newly selected horizontal tabs centered/visible
  document.addEventListener('click', event => {
    const tab = event.target?.closest?.('.payment-row-tab, .payment-subnav a');
    if (!tab || reducedMotion.matches) return;
    tab.scrollIntoView({ inline: 'nearest', block: 'nearest', behavior: 'smooth' });
  });

  // 5. Unified frosted-glass InfoTip popovers (hover preview, click to pin, click outside / Esc to close)
  const FILE_GROUPS = {
    pdf:    { label: 'PDF 文档',   exts: ['.pdf'], note: '含扫描件' },
    word:   { label: 'Word 文档',  exts: ['.doc', '.docx'] },
    excel:  { label: 'Excel 表格', exts: ['.xlsx', '.xlsm', '.xls'] },
    excelX: { label: 'Excel 表格', exts: ['.xlsx'] },
    ppt:    { label: '演示文稿',   exts: ['.ppt', '.pptx'] },
    image:  { label: '照片与图片', exts: ['.png', '.jpg', '.jpeg', '.webp', '.heic', '.heif', '.tif', '.tiff'] },
    mail:   { label: '电子邮件',   exts: ['.eml'] },
    zip:    { label: '压缩包',     exts: ['.zip'] },
  };
  const FORMAT_PRESETS = {
    reimbursement: ['pdf', 'word', 'excel', 'ppt', 'image', 'mail', 'zip'],
    payment:       ['pdf', 'word', 'excelX', 'image', 'mail'],
    standard:      ['pdf', 'word', 'image'],
    landing:       ['pdf', 'word', 'excel', 'ppt', 'image', 'mail', 'zip'],
  };

  function makeEl(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  function renderFormats(host, preset) {
    if (!host) return;
    const keys = FORMAT_PRESETS[preset] || FORMAT_PRESETS.standard;
    const list = makeEl('dl', 'info-tip-list');
    for (const key of keys) {
      const group = FILE_GROUPS[key];
      if (!group) continue;
      const row = makeEl('div');
      const dt = makeEl('dt', '', group.label);
      const dd = makeEl('dd');
      for (const ext of group.exts) dd.append(makeEl('code', '', ext));
      if (group.note) dd.append(makeEl('small', 'info-tip-ext-note', group.note));
      row.append(dt, dd);
      list.append(row);
    }
    host.replaceChildren(list);
  }

  function renderSpecs(host, specs) {
    if (!host) return;
    const list = makeEl('dl', 'info-tip-list info-tip-specs');
    for (const [label, value] of specs) {
      const row = makeEl('div');
      row.append(makeEl('dt', '', label), makeEl('dd', '', value));
      list.append(row);
    }
    host.replaceChildren(list);
  }

  function createInfoTip({ label, title, preset, specs, note, id, className, contentId }) {
    const details = makeEl('details', 'info-tip' + (className ? ' ' + className : ''));
    if (id) details.id = id;
    const summary = makeEl('summary', 'info-tip-trigger');
    summary.append(makeEl('span', '', label), makeEl('span', 'info-tip-icon', 'i'));
    summary.lastChild.setAttribute('aria-hidden', 'true');
    const card = makeEl('div', 'info-tip-card');
    card.setAttribute('role', 'region');
    card.setAttribute('aria-label', title || label);
    if (title) card.append(makeEl('p', 'info-tip-title', title));
    const body = makeEl('div', 'info-tip-body');
    if (contentId) body.id = contentId;
    if (preset) renderFormats(body, preset);
    else if (specs) renderSpecs(body, specs);
    card.append(body);
    if (note) card.append(makeEl('p', 'info-tip-note', note));
    details.append(summary, card);
    return details;
  }

  const hoverTimers = new WeakMap();
  let lastPointerType = 'mouse';

  function clearTipTimer(tip) {
    const timer = hoverTimers.get(tip);
    if (timer) { clearTimeout(timer); hoverTimers.delete(tip); }
  }

  function closeTip(tip) {
    if (!tip) return;
    clearTipTimer(tip);
    delete tip.dataset.pinned;
    delete tip.dataset.hoverOpen;
    if (tip.open) tip.open = false;
  }

  function positionTip(tip) {
    const summary = tip.querySelector(':scope > summary');
    const card = tip.querySelector(':scope > .info-tip-card');
    if (!summary || !card) return;
    card.style.setProperty('--tip-x', '0px');
    delete tip.dataset.placement;
    const pad = 12;
    const dialog = tip.closest('dialog[open]');
    const dRect = dialog ? dialog.getBoundingClientRect() : null;
    const minLeft = Math.max(pad, dRect ? dRect.left + pad : pad);
    const maxRight = Math.min(window.innerWidth - pad, dRect ? dRect.right - pad : window.innerWidth - pad);
    const maxBottom = Math.min(window.innerHeight - pad, dRect ? dRect.bottom - pad : window.innerHeight - pad);
    const minTop = Math.max(pad, dRect ? dRect.top + pad : pad);

    const sr = summary.getBoundingClientRect();
    let cr = card.getBoundingClientRect();
    let shiftX = 0;
    if (cr.right > maxRight) shiftX = maxRight - cr.right;
    if (cr.left + shiftX < minLeft) shiftX = minLeft - cr.left;
    card.style.setProperty('--tip-x', Math.round(shiftX) + 'px');

    const spaceBelow = maxBottom - sr.bottom - 8;
    const spaceAbove = sr.top - minTop - 8;
    if (cr.height > spaceBelow && spaceAbove > spaceBelow) {
      tip.dataset.placement = 'top';
    }
  }

  document.addEventListener('pointerdown', event => {
    lastPointerType = event.pointerType || 'mouse';
    for (const tip of document.querySelectorAll('.info-tip[open]')) {
      if (!tip.contains(event.target)) closeTip(tip);
    }
    const userMenu = document.getElementById('user-menu');
    if (userMenu?.open && !userMenu.contains(event.target)) userMenu.open = false;
  }, true);

  document.addEventListener('click', event => {
    const menuItem = event.target?.closest?.('#user-menu a[role="menuitem"]');
    if (menuItem) {
      const userMenu = document.getElementById('user-menu');
      if (userMenu) userMenu.open = false;
    }
  });

  document.addEventListener('pointermove', event => {
    if (event.pointerType) lastPointerType = event.pointerType;
  }, { passive: true });

  document.addEventListener('mouseover', event => {
    if (lastPointerType !== 'mouse' || !finePointer.matches) return;
    const tip = event.target?.closest?.('.info-tip');
    if (!tip) return;
    clearTipTimer(tip);
    if (!tip.open && !tip.dataset.pinned) {
      for (const other of document.querySelectorAll('.info-tip[open]')) {
        if (other !== tip && !other.dataset.pinned) closeTip(other);
      }
      tip.dataset.hoverOpen = 'true';
      tip.open = true;
      positionTip(tip);
    }
  });

  document.addEventListener('mouseout', event => {
    const tip = event.target?.closest?.('.info-tip');
    if (!tip || tip.dataset.pinned === 'true') return;
    if (event.relatedTarget && tip.contains(event.relatedTarget)) return;
    clearTipTimer(tip);
    hoverTimers.set(tip, setTimeout(() => {
      hoverTimers.delete(tip);
      if (tip.dataset.pinned !== 'true' && !tip.matches(':hover')) {
        delete tip.dataset.hoverOpen;
        tip.open = false;
      }
    }, 130));
  });

  document.addEventListener('click', event => {
    const summary = event.target?.closest?.('.info-tip > summary');
    if (!summary) return;
    event.preventDefault();
    const tip = summary.parentElement;
    clearTipTimer(tip);
    if (tip.dataset.pinned === 'true') {
      closeTip(tip);
      return;
    }
    for (const other of document.querySelectorAll('.info-tip[open]')) {
      if (other !== tip) closeTip(other);
    }
    tip.dataset.pinned = 'true';
    delete tip.dataset.hoverOpen;
    tip.open = true;
    positionTip(tip);
  });

  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || event.isComposing) return;
    const userMenu = document.getElementById('user-menu');
    if (userMenu?.open) {
      event.preventDefault();
      event.stopPropagation();
      userMenu.open = false;
      document.getElementById('user-menu-trigger')?.focus({ preventScroll: true });
      return;
    }
    const openTips = [...document.querySelectorAll('.info-tip[open]')];
    if (!openTips.length) return;
    event.preventDefault();
    event.stopPropagation();
    const active = document.activeElement;
    for (const tip of openTips) {
      const returnFocus = active && tip.contains(active);
      closeTip(tip);
      if (returnFocus) tip.querySelector(':scope > summary')?.focus({ preventScroll: true });
    }
  }, true);

  document.addEventListener('toggle', event => {
    const tip = event.target;
    if (!(tip instanceof HTMLDetailsElement) || !tip.classList.contains('info-tip')) return;
    if (!tip.open) {
      clearTipTimer(tip);
      delete tip.dataset.pinned;
      delete tip.dataset.hoverOpen;
    } else {
      positionTip(tip);
    }
  }, true);

  window.addEventListener('resize', () => {
    for (const tip of document.querySelectorAll('.info-tip[open]')) positionTip(tip);
  }, { passive: true });

  function hydrateDeclarativeTips() {
    for (const host of document.querySelectorAll('[data-format-preset]')) {
      renderFormats(host, host.dataset.formatPreset);
    }
  }

  // 6. Automatically mark required form field labels with a red asterisk (optional fields stay clean)
  const REQ_CONTROL = ':scope > :is(input:not([type=checkbox]):not([type=radio]):not([type=file]):not([type=hidden]), select, textarea)[required]';
  function markRequiredLabels(root = document) {
    if (!root?.querySelectorAll) return;
    const labels = root instanceof Element && root.matches('label') ? [root] : [...root.querySelectorAll('label')];
    for (const label of labels) {
      if (label.classList.contains('upload-zone') || label.classList.contains('search-field') || label.classList.contains('check-label') || label.classList.contains('intake-scope')) continue;
      if (!label.querySelector(REQ_CONTROL)) continue;
      const first = label.firstChild;
      if (!first) continue;
      if (first.nodeType === Node.ELEMENT_NODE && first.matches('span, strong')) {
        first.classList.add('req-label');
      } else if (first.nodeType === Node.TEXT_NODE && first.textContent.trim()) {
        const span = makeEl('span', 'req-label', first.textContent);
        label.replaceChild(span, first);
      }
    }
  }

  let reqFrame = 0;
  const queueRequiredScan = () => {
    if (reqFrame) return;
    reqFrame = requestAnimationFrame(() => {
      reqFrame = 0;
      markRequiredLabels(document);
    });
  };

  function bootPolish() {
    hydrateDeclarativeTips();
    markRequiredLabels(document);
    new MutationObserver(queueRequiredScan).observe(document.body, { childList: true, subtree: true });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bootPolish, { once: true });
  else bootPolish();

  window.InfoTip = { create: createInfoTip, renderFormats, renderSpecs, close: closeTip, position: positionTip };

  // 7. Local SQLite photo avatar client (/api/avatars/...)
  let cachedPresets = null;
  let presetsPromise = null;

  async function apiJson(url, opts = {}) {
    const res = await fetch(url, { credentials: 'same-origin', ...opts });
    const text = await res.text();
    let data = {};
    if (text) {
      try { data = JSON.parse(text); } catch { data = {}; }
    }
    if (!res.ok) throw new Error(data.error || '头像操作失败，请稍后重试。');
    return data;
  }

  function renderAvatar(host, opts = {}) {
    if (!host) return;
    const url = typeof opts === 'string' ? opts : (opts.url || '');
    const fallback = (typeof opts === 'object' && opts.fallback) ? opts.fallback : '';
    if (!url) {
      host.textContent = fallback;
      return;
    }
    const existing = host.firstElementChild;
    if (existing && existing.tagName === 'IMG' && existing.dataset.src === url && !existing.dataset.failed) {
      return;
    }
    const img = document.createElement('img');
    img.alt = '';
    img.decoding = 'async';
    img.dataset.src = url;
    img.onerror = () => {
      img.dataset.failed = '1';
      if (fallback) host.textContent = fallback;
    };
    img.src = url;
    host.replaceChildren(img);
  }

  function listPresets() {
    if (cachedPresets) return Promise.resolve(cachedPresets);
    if (!presetsPromise) {
      presetsPromise = apiJson('/api/avatars/presets')
        .then(d => { cachedPresets = Array.isArray(d.presets) ? d.presets : []; return cachedPresets; })
        .catch(err => { presetsPromise = null; throw err; });
    }
    return presetsPromise;
  }

  function getMeta(userKey) {
    return apiJson('/api/avatars/' + encodeURIComponent(userKey) + '/meta');
  }

  function selectPreset(userKey, presetId, csrf) {
    const headers = { 'Content-Type': 'application/json' };
    if (csrf) headers['X-CSRF-Token'] = csrf;
    return apiJson('/api/avatars/' + encodeURIComponent(userKey) + '/preset', {
      method: 'POST',
      headers,
      body: JSON.stringify({ preset: presetId }),
    });
  }

  function upload(userKey, file, csrf) {
    if (!file || !/^image\//.test(file.type)) {
      return Promise.reject(new Error('请选择 JPG、PNG 或 WebP 图片。'));
    }
    if (file.size > 5 * 1024 * 1024) {
      return Promise.reject(new Error('头像图片不能超过 5 MB。'));
    }
    const form = new FormData();
    form.append('file', file);
    const headers = {};
    if (csrf) headers['X-CSRF-Token'] = csrf;
    return apiJson('/api/avatars/' + encodeURIComponent(userKey), {
      method: 'POST',
      headers,
      body: form,
    });
  }

  function reset(userKey, csrf) {
    const headers = {};
    if (csrf) headers['X-CSRF-Token'] = csrf;
    return apiJson('/api/avatars/' + encodeURIComponent(userKey), {
      method: 'DELETE',
      headers,
    });
  }

  window.UserAvatar = { render: renderAvatar, presets: listPresets, meta: getMeta, selectPreset, upload, reset };
})();
