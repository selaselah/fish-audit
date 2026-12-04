// Coordinates are relative to the upright verified image, including after the user rotates the viewer.
const ClaimPageRegion=(()=>{
  const extent=10000;
  function parse(value) {
    if (value==null) return null;
    const box=Array.isArray(value)?value:String(value).split(',').map(Number);
    if (box.length!==4 || !box.every(Number.isInteger) || box[0]<0 || box[1]<0 ||
        box[2]>extent || box[3]>extent || box[0]>=box[2] || box[1]>=box[3]) throw Error('原图框选位置无效。');
    return box;
  }
  function turn([x,y],angle) {
    if (angle===90) return [extent-y,x];
    if (angle===180) return [extent-x,extent-y];
    if (angle===270) return [y,extent-x];
    return [x,y];
  }
  function bounds(a,b) {return [Math.min(a[0],b[0]),Math.min(a[1],b[1]),Math.max(a[0],b[0]),Math.max(a[1],b[1])];}
  const bounded=n=>Math.max(0,Math.min(extent,Math.round(n)));
  function attach(surface,caption,{page,initial,cite,onChange,rotation,download,office=false,selectionOnly=false,subject=office?'原文':'票据'}) {
    let region=initial,selecting=false,first=null,pointer=null,press=null,cursor=[5000,5000];
    const mark=el('span','','claim-region-mark'),cross=el('span','','claim-region-cursor');
    mark.hidden=true;cross.hidden=true;
    mark.setAttribute('role','img');mark.setAttribute('aria-label','审核标记的'+subject+'位置');
    surface.append(mark,cross);
    const message=el('span','','claim-region-hint');message.setAttribute('role','status');
    const select=action('框选'+subject,()=>selecting?stop():start(),'plain');
    const apply=action('',()=>cite(region),'plain');
    select.dataset.selectRegion=String(page);apply.dataset.citePage=String(page);
    const clear=action('清除',()=>{stop();region=null;draw();onChange(region);},'plain');
    clear.dataset.clearRegion=String(page);clear.setAttribute('aria-label','清除第 '+page+' 页的选框');
    const cut=link('下载选区','#','claim-region-download');cut.download='凭证第'+page+'页-选区.png';
    caption.append(cut);
    if (cite) caption.append(select,clear,...(selectionOnly?[]:[apply]),message);
    function draw() {
      const preview=selecting && first?bounds(first,cursor):region;
      mark.hidden=!preview;
      if (preview) {
        const [x,y,r,b]=bounds(turn(preview.slice(0,2),rotation()),turn(preview.slice(2),rotation()));
        Object.assign(mark.style,{left:x/100+'%',top:y/100+'%',width:(r-x)/100+'%',height:(b-y)/100+'%'});
      }
      cross.hidden=!selecting;
      if (selecting) {
        const [x,y]=turn(cursor,rotation());
        cross.style.left=x/100+'%';cross.style.top=y/100+'%';
      }
      clear.hidden=!region || selecting;
      cut.hidden=!region || selecting || !download;if(region && download) cut.href=download(region);
      apply.disabled=selecting;apply.textContent=region?'引用选区':'引用本页';apply.classList.toggle('claim-use-region',!!region);
      select.textContent=selecting?'取消框选':region?'重新框选':'框选'+subject;select.setAttribute('aria-pressed',String(selecting));
      if (region) surface.dataset.region=region.join(',');else delete surface.dataset.region;
    }
    function start() {
      selecting=true;first=pointer=press=null;cursor=[5000,5000];surface.classList.add('select-region');
      surface.tabIndex=0;surface.setAttribute('aria-label','第 '+page+' 页'+subject+'选区。方向键移动，回车选定两个对角，Esc 取消。');
      message.textContent='拖动或点两个对角';surface.focus({preventScroll:true});draw();
    }
    function stop() {
      selecting=false;first=pointer=press=null;surface.classList.remove('select-region');
      surface.removeAttribute('tabindex');surface.removeAttribute('aria-label');message.textContent='';draw();
    }
    function finish(end) {
      const next=bounds(first,end);
      if (next[0]===next[2] || next[1]===next[3]) return;
      region=next;stop();onChange(region);(selectionOnly?select:apply).focus({preventScroll:true});
    }
    function at(event) {
      const rect=surface.getBoundingClientRect();
      const pixel=[bounded((event.clientX-rect.left)/rect.width*extent),bounded((event.clientY-rect.top)/rect.height*extent)];
      return turn(pixel,(360-rotation())%360);
    }
    surface.addEventListener('pointerdown',event=>{
      if (!selecting || pointer!==null || event.button!==0) return;
      event.preventDefault();pointer=event.pointerId;surface.setPointerCapture(pointer);
      cursor=at(event);press={x:event.clientX,y:event.clientY,second:!!first};if(!first) first=cursor;
      draw();
    });
    surface.addEventListener('pointermove',event=>{
      if (!selecting || pointer!==null && event.pointerId!==pointer) return;
      cursor=at(event);draw();
    });
    surface.addEventListener('pointerup',event=>{
      if (!selecting || pointer!==event.pointerId) return;
      cursor=at(event);
      const complete=press.second || Math.hypot(event.clientX-press.x,event.clientY-press.y)>=4;
      pointer=press=null;if(complete) finish(cursor);else {message.textContent='请选择另一个对角';draw();}
    });
    surface.addEventListener('pointercancel',()=>{if(selecting){pointer=press=first=null;draw();}});
    surface.addEventListener('keydown',event=>{
      if(!selecting) return;
      if(event.key==='Escape') {event.preventDefault();event.stopPropagation();stop();select.focus();return;}
      if(event.key==='Enter' || event.key===' ') {
        event.preventDefault();if(first) finish(cursor);else{first=[...cursor];message.textContent='请选择另一个对角';draw();}
        return;
      }
      const delta={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]}[event.key];
      if(!delta) return;
      event.preventDefault();
      const pos=turn(cursor,rotation()),step=event.shiftKey?1000:100;
      cursor=turn(pos.map((v,i)=>bounded(v+step*delta[i])),(360-rotation())%360);draw();
    });
    draw();
    return {draw,choose(box){region=parse(box);stop();onChange(region);(selectionOnly?select:apply).focus({preventScroll:true});}};
  }
  return {parse,attach};
})();
