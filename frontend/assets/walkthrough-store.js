async function json(url, options) {
  const reply = await fetch(url, options);
  const data = await reply.json();
  if (!reply.ok) throw new Error(data.error || '走查记录未载入');
  return data;
}

const shanghaiDate = new Intl.DateTimeFormat('en',{year:'numeric',month:'numeric',day:'numeric',timeZone:'Asia/Shanghai'});
const rangeLabel = new Intl.DateTimeFormat('zh-CN',{year:'numeric',month:'short',day:'numeric',timeZone:'UTC'});
const dayMillis = 86400000;

export function weekendGroups(notes) {
  const groups=new Map();
  for (const note of notes) {
    const time=Date.parse(note.created);
    if (!Number.isFinite(time)) continue;
    const date=Object.fromEntries(shanghaiDate.formatToParts(time).map(part=>[part.type,part.value]));
    const localDay=Date.UTC(Number(date.year),Number(date.month)-1,Number(date.day));
    const weekday=new Date(localDay).getUTCDay();
    if (weekday!==6 && weekday!==0) continue;
    const start=weekday===6?localDay:localDay-dayMillis;
    if (!groups.has(start)) {
      const sat=new Date(start), sun=new Date(start+dayMillis);
      const end=sat.getUTCMonth()===sun.getUTCMonth()?sun.getUTCDate():(sun.getUTCMonth()+1)+'/'+sun.getUTCDate();
      const compact=sat.getUTCFullYear()+'/'+(sat.getUTCMonth()+1)+'/'+sat.getUTCDate()+'–'+end;
      groups.set(start,{key:String(start),label:rangeLabel.formatRange(sat,sun),compact,ids:[]});
    }
    groups.get(start).ids.push(note.id);
  }
  return [...groups.values()].sort((a,b)=>Number(b.key)-Number(a.key));
}

// The public SaaS page has no business workspace. Keep its notes in this browser.
function browserNotebook(author) {
  const prefix = 'fish-walk-public:'+author+':';
  const repliesPrefix='fish-walk-public-reply:'+author+':';
  function list() {
    const notes=[], threads=new Map();
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith(prefix)) notes.push(JSON.parse(localStorage.getItem(key)));
      else if (key.startsWith(repliesPrefix)) {
        const id=key.slice(repliesPrefix.length).split(':')[0];
        if (!threads.has(id)) threads.set(id,[]);
        threads.get(id).push(JSON.parse(localStorage.getItem(key)));
      }
    }
    for (const note of notes) {
      note.replies=(threads.get(note.id) || []).sort((a,b)=>a.created.localeCompare(b.created) || a.id.localeCompare(b.id));
      note.status='open';
    }
    return notes.sort((a,b)=>b.created.localeCompare(a.created) || b.id.localeCompare(a.id));
  }
  return {
    key:prefix, workspace:null, author, label:'本浏览器 · 公开页',
    list,
    async save(data) {
      if (!['home','account','rules'].includes(data.context.screen)) throw new Error('请进入所属企业工作区记录这条意见');
      const key = prefix+data.id;
      const previous = localStorage.getItem(key);
      if (previous) {
        const item = JSON.parse(previous);
        if (item.text!==data.text || JSON.stringify(item.context)!==JSON.stringify(data.context)) throw new Error('已有不同内容，请重新打开走查');
        return list().find(note=>note.id===data.id);
      }
      const item = {...data, created:new Date().toISOString()};
      localStorage.setItem(key, JSON.stringify(item));
      return {...item,status:'open',replies:[]};
    },
    async reply(noteId,data) {
      if (!localStorage.getItem(prefix+noteId)) throw new Error('未找到这条走查意见');
      const key=repliesPrefix+noteId+':'+data.id, previous=localStorage.getItem(key);
      if (previous && JSON.parse(previous).text!==data.text) throw new Error('此编号已有其他补充');
      if (!previous) localStorage.setItem(key,JSON.stringify({...data,created:new Date().toISOString(),speaker:'reviewer',status:'open'}));
      return list().find(note=>note.id===noteId);
    },
  };
}

export async function notebook() {
  const session = await json('/api/session');
  const wid = location.pathname === '/app' ? Team.route().id : null;
  const member = session.workspaces.find(w=>w.id===wid);
  if (wid && !member) throw new Error('请先登录并进入所属企业再记录意见');
  if (!wid && session.mode==='saas') return browserNotebook(session.user?.id || 'guest');
  const url = (wid ? '/api/w/'+wid : '/api') + '/walkthrough';
  async function postNote(path,payload) {
    const headers = {'Content-Type':'application/json'};
    if (wid) headers['X-CSRF-Token']=session.csrf;
    return (await json(path,{method:'POST',headers,body:JSON.stringify(payload)})).note;
  }
  return {
    workspace:wid, author:session.user?.id, key:wid ? wid+'/'+session.user.id : 'local', label:wid ? '本企业 · 仅自己可见' : '本机走查清单',
    async list() { return (await json(url)).notes; },
    save:note=>postNote(url,note),
    reply:(id,data)=>postNote(url+'/'+id+'/replies',data),
  };
}
