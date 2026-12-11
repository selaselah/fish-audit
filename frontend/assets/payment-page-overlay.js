// Interactive document field & OCR transcript overlays rendered directly on top of original page images.
const PaymentPageOverlay = (() => {
  const fieldLabels = {
    invoice_id: '发票号码', invoice_code: '发票代码', issued_on: '开票日期', service_on: '费用发生日期',
    buyer: '购买方抬头', seller: '销售方名称', subject: '项目名称', net: '不含税金额',
    tax: '税额', total: '价税合计', currency: '币种', unit: '金额单位', contract_id: '关联合同编号',
  };

  function unionRect(rects) {
    if (!Array.isArray(rects) || !rects.length) return null;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const r of rects) {
      if (!Array.isArray(r) || r.length < 4) continue;
      x0 = Math.min(x0, Number(r[0]));
      y0 = Math.min(y0, Number(r[1]));
      x1 = Math.max(x1, Number(r[2]));
      y1 = Math.max(y1, Number(r[3]));
    }
    if (!Number.isFinite(x0) || x1 <= x0 || y1 <= y0) return null;
    return [x0, y0, x1, y1];
  }

  function factTone(fact, checks) {
    if (fact.status === 'disputed' || fact.status === 'unsupported') return 'issue';
    if (checks.some(c => c.status === 'issue')) return 'issue';
    if (fact.status === 'visual' || fact.amendment) return 'attention';
    if (checks.some(c => c.status === 'risk' || c.status === 'missing')) return 'attention';
    return 'ok';
  }

  function create(bundle, detail, scope, { onSelectFact, onOpenSidebar } = {}) {
    const graph = bundle?.report?.graph;
    const allowedChecks = scope?.checks;
    const byPage = new Map();
    if (graph?.facts) {
      for (const f of graph.facts) {
        if (scope && !scope.refs.has(f.id)) continue;
        const key = f.doc + '/p' + f.page;
        if (!byPage.has(key)) byPage.set(key, []);
        byPage.get(key).push(f);
      }
    }

    const planes = new Map(); // ref -> { plane, fieldLayer, textLayer, unlocatedBar, popover }
    const transcriptCache = new Map(); // ref -> page payload
    const transcriptJobs = new Map(); // ref -> AbortController
    let showFields = true;
    let showTranscript = false;
    let activePopover = null; // { ref, factId, node }
    let activeFactId = null;
    let disposed = false;

    function closePopover() {
      if (!activePopover) return;
      activePopover.node.remove();
      const entry = planes.get(activePopover.ref);
      if (entry) {
        for (const elNode of entry.fieldLayer.querySelectorAll('[aria-expanded="true"]')) {
          elNode.setAttribute('aria-expanded', 'false');
        }
        for (const elNode of entry.unlocatedBar.querySelectorAll('[aria-expanded="true"]')) {
          elNode.setAttribute('aria-expanded', 'false');
        }
      }
      activePopover = null;
    }

    function onDocPointerDown(event) {
      if (!activePopover) return;
      if (event.target.closest?.('.field-overlay-popover, .field-overlay-box, .field-overlay-chip, .field-unlocated-pill')) return;
      closePopover();
    }
    function onDocKeyDown(event) {
      if (event.key === 'Escape' && activePopover) {
        event.stopPropagation();
        closePopover();
      }
    }
    document.addEventListener('pointerdown', onDocPointerDown, true);
    document.addEventListener('keydown', onDocKeyDown, true);

    function openPopover(ref, fact, anchorRectNorm) {
      const entry = planes.get(ref);
      if (!entry) return;
      if (activePopover && activePopover.ref === ref && activePopover.factId === fact.id) {
        closePopover();
        return;
      }
      closePopover();
      const label = fact.label || fieldLabels[fact.field] || fact.field;
      const value = fact.field?.includes('account') ? '账号见原页' : fact.value;
      const checks = bundle ? PaymentDocuments.citing(bundle.report, fact.id, allowedChecks) : [];
      const lineNo = fact.source_line?.number;

      const pop = box('field-overlay-popover');
      pop.setAttribute('role', 'dialog');
      pop.setAttribute('aria-label', label + ' 字段详情');

      const closeBtn = action('', () => closePopover(), 'field-popover-close');
      closeBtn.setAttribute('aria-label', '关闭字段详情');
      closeBtn.innerHTML = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>';

      const head = box('field-popover-head',
        box('field-popover-title', el('strong', label), tag(fact.status)),
        closeBtn
      );
      const valNode = el('p', value, 'field-popover-value');
      const metaParts = [];
      if (lineNo) metaParts.push('原文第 ' + lineNo + ' 行');
      else metaParts.push('第 ' + fact.page + ' 页');
      if (fact.amendment) metaParts.push('已人工更正');
      const metaNode = el('small', metaParts.join(' · '), 'field-popover-meta');

      const actions = box('field-popover-actions');
      if (detail.can_review !== false && checks.length) {
        const inspectBtn = action(checks.length + ' 项质检', () => {
          closePopover();
          onSelectFact?.(fact);
          PaymentChat.inspectField(bundle, fact.id, scope?.key);
        }, 'field-popover-btn accent');
        actions.append(inspectBtn);
      }
      if (fact.amendment) {
        const request = graph?.payment_request;
        const key = scope?.expenseLine && request?.expense_lines ? scope.member || 'payment/expense-line/' + scope.expenseLine
          : scope?.key ? 'payment/recipient/' + scope.key : null;
        const histBtn = PaymentFieldHistory.button(bundle, [fact], '更正记录', key);
        histBtn.classList.add('field-popover-btn');
        actions.append(histBtn);
      }
      if (canReviewCurrentPaper()) {
        const amendBtn = action('更正', () => {
          closePopover();
          openAmend(fact.doc, fact.page, fact);
        }, 'field-popover-btn');
        actions.append(amendBtn);
      }
      if (onOpenSidebar) {
        const listBtn = action('全部字段', () => {
          closePopover();
          onOpenSidebar('readings', fact);
        }, 'field-popover-btn plain');
        actions.append(listBtn);
      }

      pop.append(head, valNode, metaNode);
      if (actions.childElementCount) pop.append(actions);

      if (anchorRectNorm) {
        const [x0, y0, x1, y1] = anchorRectNorm;
        const placeLeft = Math.min(Math.max(x0 * 100, 2), 54);
        const placeAbove = y1 > 0.68;
        pop.style.left = placeLeft + '%';
        if (placeAbove) {
          pop.style.bottom = Math.max((1 - y0) * 100 + 1.2, 3) + '%';
        } else {
          pop.style.top = Math.min(y1 * 100 + 1.2, 76) + '%';
        }
      } else {
        pop.style.left = '12px';
        pop.style.bottom = '40px';
      }

      entry.plane.append(pop);
      activePopover = { ref, factId: fact.id, node: pop };
      for (const node of entry.fieldLayer.querySelectorAll('[data-overlay-fact="' + CSS.escape(fact.id) + '"]')) {
        node.setAttribute('aria-expanded', 'true');
      }
      for (const node of entry.unlocatedBar.querySelectorAll('[data-overlay-fact="' + CSS.escape(fact.id) + '"]')) {
        node.setAttribute('aria-expanded', 'true');
      }
      onSelectFact?.(fact);
    }

    function renderFields(ref) {
      const entry = planes.get(ref);
      if (!entry) return;
      entry.fieldLayer.replaceChildren();
      entry.unlocatedBar.replaceChildren();
      entry.fieldLayer.hidden = !showFields;
      entry.unlocatedBar.hidden = true;
      if (!showFields || !bundle) return;

      const facts = byPage.get(ref) || [];
      if (!facts.length) return;

      const located = [];
      const unlocated = [];
      for (const f of facts) {
        const rect = unionRect(f.source_line?.rects);
        if (rect) located.push({ fact: f, rect });
        else unlocated.push(f);
      }

      // Sort top-to-bottom so micro-label chips never collide vertically
      located.sort((a, b) => a.rect[1] - b.rect[1] || a.rect[0] - b.rect[0]);
      let lastRightChipTop = -10;
      const minStepPct = 2.65;

      for (const { fact, rect } of located) {
        const [x0, y0, x1, y1] = rect;
        const label = fact.label || fieldLabels[fact.field] || fact.field;
        const checks = PaymentDocuments.citing(bundle.report, fact.id, allowedChecks);
        const tone = factTone(fact, checks);
        const isCurrent = activeFactId === fact.id;

        const boxBtn = el('button', '', 'field-overlay-box tone-' + tone);
        boxBtn.type = 'button';
        boxBtn.dataset.overlayFact = fact.id;
        boxBtn.setAttribute('aria-expanded', String(activePopover?.factId === fact.id));
        boxBtn.setAttribute('aria-label', label + '：' + (fact.field?.includes('account') ? '账号见原页' : fact.value));
        boxBtn.title = label + ' · ' + (fact.field?.includes('account') ? '账号见原页' : fact.value);
        if (isCurrent) boxBtn.setAttribute('aria-current', 'true');
        boxBtn.style.left = (x0 * 100) + '%';
        boxBtn.style.top = (y0 * 100) + '%';
        boxBtn.style.width = ((x1 - x0) * 100) + '%';
        boxBtn.style.height = ((y1 - y0) * 100) + '%';
        boxBtn.onclick = e => { e.stopPropagation(); openPopover(ref, fact, rect); };

        const chip = el('button', '', 'field-overlay-chip tone-' + tone);
        chip.type = 'button';
        chip.dataset.overlayFact = fact.id;
        chip.setAttribute('aria-expanded', String(activePopover?.factId === fact.id));
        if (isCurrent) chip.setAttribute('aria-current', 'true');
        chip.append(el('span', label, 'field-chip-name'));
        if (checks.length) chip.append(el('span', String(checks.length), 'field-chip-count'));
        else if (fact.amendment) chip.append(el('span', '改', 'field-chip-count'));

        const fitsRight = x1 < 0.74;
        if (fitsRight) {
          let topPct = Math.max(y0 * 100 - 0.2, lastRightChipTop + minStepPct);
          topPct = Math.min(topPct, 95);
          lastRightChipTop = topPct;
          chip.style.left = 'calc(' + (x1 * 100).toFixed(2) + '% + 6px)';
          chip.style.top = topPct.toFixed(2) + '%';
        } else {
          chip.classList.add('chip-above');
          chip.style.left = (x0 * 100).toFixed(2) + '%';
          chip.style.top = Math.max(y0 * 100 - 2.6, 0.5).toFixed(2) + '%';
        }

        const pairHover = on => {
          boxBtn.classList.toggle('is-hovered', on);
          chip.classList.toggle('is-hovered', on);
        };
        boxBtn.addEventListener('pointerenter', () => pairHover(true));
        boxBtn.addEventListener('pointerleave', () => pairHover(false));
        chip.addEventListener('pointerenter', () => pairHover(true));
        chip.addEventListener('pointerleave', () => pairHover(false));
        chip.onclick = e => { e.stopPropagation(); openPopover(ref, fact, rect); };

        entry.fieldLayer.append(boxBtn, chip);
      }

      if (unlocated.length) {
        entry.unlocatedBar.hidden = false;
        entry.unlocatedBar.append(el('span', '整页字段', 'field-unlocated-label'));
        for (const fact of unlocated) {
          const label = fact.label || fieldLabels[fact.field] || fact.field;
          const checks = PaymentDocuments.citing(bundle.report, fact.id, allowedChecks);
          const tone = factTone(fact, checks);
          const pill = el('button', '', 'field-unlocated-pill tone-' + tone);
          pill.type = 'button';
          pill.dataset.overlayFact = fact.id;
          pill.setAttribute('aria-expanded', String(activePopover?.factId === fact.id));
          pill.append(el('span', label));
          if (checks.length) pill.append(el('span', String(checks.length), 'field-chip-count'));
          pill.onclick = e => { e.stopPropagation(); openPopover(ref, fact, null); };
          entry.unlocatedBar.append(pill);
        }
      }
    }

    function transcriptUrl(docId, params) {
      const root = Team.cases() + '/' + bundle.report.case_id + '/reports/' + bundle.rev + '/documents/';
      return root + docId + '/transcript?' + new URLSearchParams({ basis: bundle.sha256, ...params });
    }

    async function copyMarkdown(docId, pageNum, btn) {
      const orig = btn.textContent;
      btn.disabled = true;
      try {
        const res = await fetch(transcriptUrl(docId, { page: pageNum, format: 'markdown' }), { cache: 'no-store' });
        if (!res.ok) throw new Error('读取失败');
        const text = await res.text();
        await navigator.clipboard.writeText(text);
        btn.textContent = '已复制';
        setTimeout(() => { if (btn.isConnected) btn.textContent = orig; }, 1600);
      } catch {
        btn.textContent = '复制失败';
        setTimeout(() => { if (btn.isConnected) btn.textContent = orig; }, 1600);
      } finally {
        if (btn.isConnected) btn.disabled = false;
      }
    }

    function paintTranscript(ref, pageData) {
      const entry = planes.get(ref);
      if (!entry) return;
      entry.textLayer.replaceChildren();
      entry.textLayer.hidden = !showTranscript;
      if (!showTranscript) return;

      const [docId, pagePart] = ref.split('/p');
      const pageNum = Number(pagePart);

      const tools = box('transcript-overlay-tools');
      const copyBtn = action('复制文字稿', () => copyMarkdown(docId, pageNum, copyBtn), 'overlay-tool-btn');
      const dlLink = link('下载 Markdown', transcriptUrl(docId, { download: 1 }), 'overlay-tool-btn');
      dlLink.download = '';
      tools.append(copyBtn, dlLink);
      entry.textLayer.append(tools);

      const lines = pageData?.lines || [];
      const locations = pageData?.locations || {};
      let placedCount = 0;

      for (let i = 0; i < lines.length; i++) {
        const n = i + 1;
        const rect = unionRect(locations[n] || locations[String(n)]);
        if (!rect) continue;
        placedCount++;
        const [x0, y0, x1, y1] = rect;
        const row = el('div', '', 'transcript-overlay-line');
        row.dataset.line = String(n);
        row.style.left = (x0 * 100) + '%';
        row.style.top = (y0 * 100) + '%';
        row.style.minWidth = ((x1 - x0) * 100) + '%';
        row.style.minHeight = ((y1 - y0) * 100) + '%';
        const aspect = entry.plane.offsetHeight && entry.plane.offsetWidth
          ? entry.plane.offsetHeight / entry.plane.offsetWidth
          : 1.415;
        const scaledCqi = Math.min(Math.max((y1 - y0) * aspect * 76, 1.4), 4.2);
        row.style.fontSize = scaledCqi.toFixed(2) + 'cqi';
        const lineTag = el('span', String(n), 'transcript-overlay-num');
        lineTag.setAttribute('aria-hidden', 'true');
        const textSpan = el('span', lines[i], 'transcript-overlay-text');
        row.append(lineTag, textSpan);
        entry.textLayer.append(row);
      }

      if (!placedCount) {
        // Graceful fallback for scanned photos without PDF text-layer coordinates
        const fallback = box('transcript-overlay-sheet');
        if (lines.length) {
          fallback.append(el('p', '本页文字稿（扫描件无逐行坐标）', 'transcript-overlay-caption'));
          const pre = el('div', '', 'transcript-overlay-plain');
          for (let i = 0; i < lines.length; i++) {
            pre.append(box('transcript-overlay-plain-row', el('span', String(i + 1), 'transcript-overlay-num'), el('span', lines[i])));
          }
          fallback.append(pre);
        } else if (pageData?.readings?.length) {
          fallback.append(el('p', '本页为图片扫描件，以下为识别摘录：', 'transcript-overlay-caption'));
          for (const r of pageData.readings) {
            fallback.append(box('transcript-overlay-reading', el('span', r.label), el('strong', r.value)));
          }
        } else {
          fallback.append(el('p', '此页无可核验文字层。', 'transcript-overlay-caption'));
        }
        entry.textLayer.append(fallback);
      }
    }

    async function ensureTranscript(ref) {
      if (!showTranscript || !bundle || disposed) return;
      const entry = planes.get(ref);
      if (!entry) return;
      if (transcriptCache.has(ref)) {
        paintTranscript(ref, transcriptCache.get(ref));
        return;
      }
      transcriptJobs.get(ref)?.abort();
      const ctrl = new AbortController();
      transcriptJobs.set(ref, ctrl);
      const [docId, pagePart] = ref.split('/p');
      const pageNum = Number(pagePart);
      entry.textLayer.hidden = false;
      entry.textLayer.replaceChildren(box('transcript-overlay-loading', el('span', '正在加载文字稿图层…')));
      try {
        const data = await api(transcriptUrl(docId, { page: pageNum }), { signal: ctrl.signal });
        if (ctrl.signal.aborted || disposed) return;
        const p = data.pages?.[0];
        const expected = graphIndex(graph).nodes.get(ref);
        if (data.basis !== bundle.sha256 || data.rev !== bundle.rev || !p || p.ref !== ref ||
            (expected && p.page_sha256 !== expected.sha256)) {
          throw new Error('文字稿与当前底稿原页不符。');
        }
        transcriptCache.set(ref, p);
        paintTranscript(ref, p);
      } catch (err) {
        if (ctrl.signal.aborted || disposed) return;
        entry.textLayer.replaceChildren(box('transcript-overlay-loading', el('span', err.message || '文字稿加载失败')));
      }
    }

    function attach(item) {
      const { ref, plane } = item;
      const fieldLayer = box('page-overlay-fields');
      fieldLayer.setAttribute('aria-label', '单据字段叠加层');
      const textLayer = box('page-overlay-transcript');
      textLayer.setAttribute('aria-label', '文字稿叠加层');
      textLayer.hidden = true;
      const unlocatedBar = box('page-overlay-unlocated');
      unlocatedBar.hidden = true;
      plane.append(textLayer, fieldLayer, unlocatedBar);
      planes.set(ref, { plane, fieldLayer, textLayer, unlocatedBar });
      renderFields(ref);
      if (showTranscript) ensureTranscript(ref);
    }

    function setFieldsVisible(next) {
      showFields = Boolean(next);
      if (!showFields) closePopover();
      for (const ref of planes.keys()) renderFields(ref);
    }

    function setTranscriptVisible(next) {
      showTranscript = Boolean(next);
      for (const ref of planes.keys()) {
        const entry = planes.get(ref);
        if (!showTranscript) {
          entry.textLayer.hidden = true;
        } else {
          ensureTranscript(ref);
        }
      }
    }

    function highlightFact(ref, fact) {
      activeFactId = fact?.id || null;
      for (const [pageRef, entry] of planes.entries()) {
        for (const node of entry.fieldLayer.querySelectorAll('[data-overlay-fact]')) {
          if (fact && pageRef === ref && node.dataset.overlayFact === fact.id) {
            node.setAttribute('aria-current', 'true');
          } else {
            node.removeAttribute('aria-current');
          }
        }
      }
    }

    function clearPlanes() {
      closePopover();
      for (const ctrl of transcriptJobs.values()) ctrl.abort();
      transcriptJobs.clear();
      planes.clear();
    }

    function dispose() {
      disposed = true;
      clearPlanes();
      document.removeEventListener('pointerdown', onDocPointerDown, true);
      document.removeEventListener('keydown', onDocKeyDown, true);
    }

    return {
      attach,
      clearPlanes,
      setFieldsVisible,
      setTranscriptVisible,
      highlightFact,
      isFieldsVisible: () => showFields,
      isTranscriptVisible: () => showTranscript,
      dispose,
    };
  }

  return { create };
})();
