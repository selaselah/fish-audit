const PaymentAttachmentLayout=(()=>{
  const storageKey='fish-payment-attachment-widths-v1';
  const initial=[17,58.5], clamp=(n,min,max)=>Math.max(min,Math.min(n,max));
  function layout(rail,preview,fields,{defaultFieldsOpen=true}={}) {
    const grid=box('attachment-columns');
    if (!fields) {grid.classList.add('no-fields');grid.append(rail,preview);return grid;}
    let saved;
    try {saved=JSON.parse(localStorage.getItem(storageKey));} catch {}
    let widths=Array.isArray(saved) && saved.length===2 && saved.every(Number.isFinite)?saved:[...initial];
    const bars=[];
    const scroll=box('attachment-column-scroll',grid), wrapper=box('attachment-column-layout',scroll);
    scroll.setAttribute('role','region');scroll.setAttribute('aria-label','附件、连续原页与单据字段');scroll.tabIndex=0;
    let fieldsOpen=defaultFieldsOpen;
    function limits(i) {
      if (i===0) return [11,Math.min(25,(widths[1]-2)/2,98-widths[1])];
      const minimum=Math.max(27,widths[0]+2);
      return [widths[0]+minimum,100-minimum];
    }
    function draw() {
      widths[0]=clamp(widths[0],11,25);
      widths[1]=clamp(widths[1],...limits(1));
      const sizes=[widths[0],widths[1]-widths[0],100-widths[1]];
      for (const [i,value] of sizes.entries()) grid.style.setProperty('--pane-'+i,value+'fr');
      grid.style.setProperty('--pane-0-rest',(100-widths[0])+'fr');
      bars.forEach((bar,i)=>{
        const [min,max]=limits(i);
        for (const [k,val] of Object.entries({min,max,now:widths[i]})) bar.setAttribute('aria-value'+k,String(Math.round(val)));
        bar.setAttribute('aria-valuetext','分隔位置 '+Math.round(widths[i])+'%');
      });
    }
    function save() {try {localStorage.setItem(storageKey,JSON.stringify(widths));} catch {}}
    function resize(i,value) {widths[i]=clamp(value,...limits(i));draw();}
    function separator(i,label) {
      const bar=el('div','','attachment-resizer');bar.tabIndex=0;bar.setAttribute('role','separator');
      bar.setAttribute('aria-orientation','vertical');bar.setAttribute('aria-label',label);
      bar.title=label+'，可拖动或用左右方向键，双击恢复默认宽度';
      let drag;
      bar.onpointerdown=e=>{
        if (e.button!==0) return;
        drag={id:e.pointerId,x:e.clientX,start:widths[i],pixels:grid.clientWidth-bars.reduce((n,b)=>n+b.offsetWidth,0)};
        bar.setPointerCapture(e.pointerId);bar.classList.add('dragging');
      };
      bar.onpointermove=e=>{if (drag?.id===e.pointerId) resize(i,drag.start+(e.clientX-drag.x)*100/drag.pixels);};
      bar.onlostpointercapture=()=>{if (drag) {drag=null;bar.classList.remove('dragging');save();}};
      bar.ondblclick=()=>{widths=[...initial];draw();save();};
      bar.onkeydown=e=>{
        const [min,max]=limits(i),step=e.shiftKey?5:1;
        const positions={ArrowLeft:widths[i]-step,ArrowRight:widths[i]+step,Home:min,End:max};
        if (!(e.key in positions)) return;
        e.preventDefault();resize(i,positions[e.key]);save();
      };
      bars.push(bar);return bar;
    }
    const sep0=separator(0,'调整附件列表宽度'), sep1=separator(1,'调整原页与字段宽度');
    grid.append(rail,sep0,preview,sep1,fields);draw();
    const tabs=box('attachment-pane-shortcuts workpaper-tabs');
    tabs.setAttribute('role','group');tabs.setAttribute('aria-label','付款资料区域');
    const originals=action('附件与原页',()=>showPane(false));
    const readings=action('核对资料',()=>showPane(true));
    tabs.append(originals,readings);
    WorkpaperTabs.enableKeys(tabs);
    WorkpaperTabs.selectMode(tabs,originals);
    function showPane(showReadings) {
      scroll.scrollLeft=showReadings?scroll.scrollWidth-scroll.clientWidth:0;
      WorkpaperTabs.selectMode(tabs,showReadings?readings:originals);
    }
    scroll.addEventListener('scroll',()=>{
      WorkpaperTabs.selectMode(tabs,scroll.scrollLeft>scroll.clientWidth/2?readings:originals);
    },{passive:true});
    function setFieldsOpen(open) {
      fieldsOpen=Boolean(open);
      grid.classList.toggle('fields-collapsed',!fieldsOpen);
      sep1.hidden=!fieldsOpen;
      fields.hidden=!fieldsOpen;
      tabs.hidden=!fieldsOpen;
      if (!fieldsOpen) scroll.scrollLeft=0;
    }
    wrapper.prepend(tabs);
    setFieldsOpen(fieldsOpen);
    wrapper.setFieldsOpen=setFieldsOpen;
    wrapper.isFieldsOpen=()=>fieldsOpen;
    return wrapper;
  }
  return {layout};
})();
