// Coordinates and cell readings come from a checksum-verified, immutable submission.
const ClaimWorkbook=(()=>{
  function column(n) {
    let name='';
    while(n>0) {n--;name=String.fromCharCode(65+n%26)+name;n=Math.floor(n/26);}
    return name;
  }
  function reading(cell,legacy=false) {
    const list=el('dl','','sheet-reading-values');
    const pair=(label,value)=>list.append(el('dt',label),el('dd',value));
    if(Object.hasOwn(cell,'formula_type')) {
      let expression=cell.formula;
      if(!expression && cell.formula_type==='shared') expression='共享公式组 '+cell.formula_group;
      pair('公式',expression || cell.formula_type);
      if(cell.formula_range) pair('公式区域',cell.formula_range);
      pair('保存的缓存值',cell.value===null?'原件未保存缓存值':cell.value);
    } else pair(legacy?'XLS 保存值':'原件保存值',cell.value ?? '');
    if(cell.display!=null && cell.display!==cell.value) pair('按格式换读',cell.display);
    if(cell.format && cell.format!=='General') pair('数字格式',cell.format);
    return list;
  }
  function open(host,doc,url,initial={},onCite=null,embedded=false) {
    const root=box('claim-reader sheet-reader'),bar=box('sheet-controls'),sheet=el('select'),coord=el('input');
    sheet.setAttribute('aria-label','工作表');coord.setAttribute('aria-label','单元格地址');
    coord.maxLength=10;coord.spellcheck=false;coord.autocomplete='off';
    const go=el('button','定位');go.type='submit';
    const jump=el('form','','sheet-jump');jump.append(coord,go);
    const status=el('p','','claim-reader-message');status.setAttribute('role','status');
    const frame=box('sheet-frame'),info=box('sheet-details'),nav=box('sheet-pages');
    const expand=embedded?null:ClaimOriginals.fullscreen(host,root,'工作簿原件');
    const range=el('span','','sheet-range');
    const head=box('claim-reader-head',el('strong',doc.name));if(expand) head.append(box('claim-reader-toolbar',expand.button));
    bar.append(sheet,jump);
    root.append(head,bar,status,frame,nav,info);host.replaceChildren(root);
    let pending,closed=false,data;
    const previousRows=action('上组行',()=>load(data.sheet,column(data.left)+(data.top-20)));
    const nextRows=action('下组行',()=>load(data.sheet,column(data.left)+(data.top+20)));
    const previousCols=action('上组列',()=>load(data.sheet,column(data.left-6)+data.top));
    const nextCols=action('下组列',()=>load(data.sheet,column(data.left+6)+data.top));
    nav.append(range,previousRows,nextRows,previousCols,nextCols);
    function render(book,moveFocus) {
      data=book;sheet.replaceChildren();
      root.dataset.source=doc.ref;root.dataset.sheet=String(book.sheet);root.dataset.cell=book.address;
      book.sheets.forEach((s,i)=>sheet.add(new Option(s.name+(s.state==='visible'?'':'（隐藏）'),String(i+1))));
      sheet.value=String(book.sheet);coord.value=book.address;
      frame.replaceChildren();info.replaceChildren();
      nav.hidden=!book.columns.length;
      if(!book.columns.length) {status.textContent='这张工作表没有存储单元格值。';return;}
      const table=el('table','','sheet-grid'),thead=el('thead'),tr=el('tr');
      table.setAttribute('aria-label',book.sheets[book.sheet-1].name+' 单元格');
      tr.append(el('td'));
      for(const col of book.columns) {const th=el('th',col);th.scope='col';tr.append(th);}
      thead.append(tr);table.append(thead);
      const body=el('tbody');let selected;
      for(const n of book.rows) {
        const row=el('tr'),index=el('th',String(n));index.scope='row';row.append(index);
        for(const col of book.columns) {
          const addr=col+n,td=el('td');
          if(addr===book.address) {selected=td;td.className='sheet-selected';}
          if(Object.hasOwn(book.cells,addr)) {
            const b=action(book.cells[addr] || '空文本',()=>load(book.sheet,addr,true),'sheet-cell');
            b.dataset.cell=addr;b.setAttribute('aria-label',addr+' '+(book.cells[addr] || '空文本'));
            b.setAttribute('aria-pressed',String(addr===book.address));td.append(b);
          }
          row.append(td);
        }
        body.append(row);
      }
      table.append(body);frame.append(table);
      if(selected) {
        const cell=selected.getBoundingClientRect(),view=frame.getBoundingClientRect(),header=thead.getBoundingClientRect().height;
        if(cell.top<view.top+header) frame.scrollTop+=cell.top-view.top-header;
        else if(cell.bottom>view.bottom) frame.scrollTop+=cell.bottom-view.bottom;
        if(cell.left<view.left) frame.scrollLeft+=cell.left-view.left;
        else if(cell.right>view.right) frame.scrollLeft+=cell.right-view.right;
      }
      range.textContent=book.columns[0]+book.rows[0]+' – '+book.columns.at(-1)+book.rows.at(-1);
      previousRows.disabled=book.top<=1;nextRows.disabled=book.rows.at(-1)>=book.height;
      previousCols.disabled=book.left<=1;nextCols.disabled=book.left+book.columns.length>book.width;
      const focus=book.focus;
      const title=box('sheet-reading-head',el('strong',book.sheets[book.sheet-1].name+' · '+book.address));
      info.append(title);
      if(focus) {
        info.append(reading(focus,book.legacy));
        if(onCite) title.append(action('引用到退回意见',()=>onCite({document:doc.ref,sheet:book.sheet,cell:book.address},
          doc.name+' · '+book.sheets[book.sheet-1].name+'!'+book.address),'plain'));
      } else info.append(el('span','这个坐标没有存储值。','muted'));
      if(moveFocus) frame.querySelector('[data-cell="'+book.address+'"]')?.focus({preventScroll:true});
    }
    async function load(index,address,moveFocus=false) {
      pending?.abort();const request=new AbortController();pending=request;
      delete root.dataset.sheet;delete root.dataset.cell;
      status.textContent='正在读取原表…';info.replaceChildren();nav.hidden=true;
      try {
        const params=new URLSearchParams({sheet:index,cell:address});
        const response=await fetch(url+'/workbook?'+params,{cache:'no-store',signal:request.signal});
        const result=await response.json();
        if(!response.ok) throw new Error(result.error || '工作表暂时无法读取。');
        if(result.sha256!==doc.sha256) throw new Error('工作表与提交时的原件摘要不符。');
        if(closed || pending!==request) return;
        status.textContent='';render(result,moveFocus);
      } catch(error) {
        if(closed || pending!==request) return;
        frame.replaceChildren();info.replaceChildren();nav.hidden=true;status.textContent=error.message;
        status.append(' ',action('回到首表',()=>load(1,'A1'),'plain'));
      }
    }
    sheet.onchange=()=>load(sheet.value,'A1');
    jump.onsubmit=e=>{e.preventDefault();load(sheet.value || initial.sheet || 1,coord.value.trim().toUpperCase());};
    load(initial.sheet || 1,initial.cell || 'A1');
    return ()=>{closed=true;pending?.abort();expand?.close();};
  }
  return {open,reading};
})();
