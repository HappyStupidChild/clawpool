import {randomUUID} from 'node:crypto';
import {check,validId} from './pool.mjs';
import {only} from './device-settings.mjs';
import {safeText} from './oncall-actions.mjs';

const presets={
  default:{name:'值班助手',prompt:''},
  analyst:{name:'排障工程师',prompt:'区分已核实的事实和假设，按优先级列出核查步骤和判断标准。'},
  lead:{name:'部门主管',prompt:'先汇总业务影响和待决策事项，再给出责任分工与时间建议。'},
  coach:{name:'操作向导',prompt:'用适合首次使用者的语言解释术语，每步说明预期结果，不确定的细节明确标注。'}
};
const validSearch=v=>typeof v==='string'&&v.length<=100&&v.isWellFormed();
export function prepareThreads(p){
  p.db.exec(`CREATE TABLE IF NOT EXISTS duty_threads(
    id TEXT,owner TEXT,title TEXT,pinned INTEGER,persona TEXT,prompt TEXT,revision TEXT,at INTEGER,PRIMARY KEY(id,owner));
    CREATE TABLE IF NOT EXISTS duty_thread_plans(
      plan TEXT PRIMARY KEY REFERENCES duty_plans(id) ON DELETE CASCADE,thread TEXT NOT NULL);`);
  const columns=p.sql('PRAGMA table_info(duty_dialog)').all();
  for(const [name,type] of [['thread',"TEXT NOT NULL DEFAULT 'main'"],['source',"TEXT NOT NULL DEFAULT 'local'"],['attachment','TEXT']]){
    if(!columns.some(c=>c.name===name))p.db.exec('ALTER TABLE duty_dialog ADD COLUMN '+name+' '+type);
  }
  p.db.exec('CREATE INDEX IF NOT EXISTS duty_history ON duty_dialog(owner,thread,seq)');
}
export function threadOf(p,user,id='main'){
  check(validId(id),'请指定有效会话');
  const r=p.sql('SELECT * FROM duty_threads WHERE owner=? AND id=?').get(user.id,id)||
    (id==='main'?{id,title:'值班总览',persona:'default',prompt:'',revision:'initial',pinned:0,at:0}:null);
  check(r,'值班会话不存在或已删除',404);
  return r;
}
export function historyOf(p,user,{thread='main',q=''}={}){
  const current=threadOf(p,user,thread);
  check(validSearch(q),'搜索内容限 100 字');
  const messages=p.sql('SELECT seq,at,thread,question,answer,source,attachment FROM duty_dialog WHERE owner=? AND thread=? ORDER BY seq').all(user.id,thread);
  const stats=new Map(p.sql('SELECT thread,count(*) count,max(at) at FROM duty_dialog WHERE owner=? GROUP BY thread').all(user.id).map(r=>[r.thread,r]));
  const hits=new Map();
  if(q){
    const term=q.toLowerCase();
    for(const r of p.sql('SELECT thread,seq,question,answer FROM duty_dialog WHERE owner=? ORDER BY seq DESC').iterate(user.id)){
      if(hits.has(r.thread))continue;
      const text=[r.question,r.answer].find(s=>s.toLowerCase().includes(term));
      if(text){
        const start=Math.max(0,text.toLowerCase().indexOf(term)-22);
        hits.set(r.thread,{hit:r.seq,preview:(start?'…':'')+text.slice(start,start+130).toWellFormed()});
      }
    }
  }
  const list=p.sql('SELECT id,title,pinned,at FROM duty_threads WHERE owner=?').all(user.id);
  if(!list.some(r=>r.id==='main'))list.push({id:'main',title:'值班总览',at:0,pinned:0});
  const matches=s=>s.toLowerCase().includes(q.toLowerCase());
  const threads=list.map(r=>{
    const stat=stats.get(r.id);
    return {...r,at:Math.max(r.at,stat?.at||0),count:stat?.count||0,...hits.get(r.id)};
  }).filter(r=>matches(r.title)||r.hit).sort((a,b)=>b.pinned-a.pinned||b.at-a.at);
  return {threads,current,personas:presets,messages};
}
export function configureThread(p,user,d){
  check(only(d,['id','revision','title','pinned','persona','prompt','remove']),'请核对值班会话字段');
  const old=d.id===undefined?null:threadOf(p,user,d.id);
  check(!old||d.revision===old.revision,'会话设置已变化，请刷新核对',409);
  if(d.remove===true){
    check(old&&old.id!=='main','默认值班总览不可删除');
    clearThread(p,user,old.id);
    p.sql('DELETE FROM duty_threads WHERE id=? AND owner=?').run(old.id,user.id);
    p.access.audit(user,'oncall/thread/remove',old.id);
    return {id:'main',note:'已删除会话'};
  }
  const {title,pinned=false,persona='default',prompt=''}=d;
  check(safeText(title,48)&&!/[\r\n]/.test(title)&&typeof pinned==='boolean','请使用 1 至 48 字的单行名称');
  check(typeof persona==='string'&&Object.hasOwn(presets,persona)&&(prompt===''||safeText(prompt,600)),'请核对人格和自定义提示，勿填写凭据');
  check(old||p.sql('SELECT count(*) n FROM duty_threads WHERE owner=? AND id<>?').get(user.id,'main').n<49,'最多 50 个会话');
  const id=old?.id||randomUUID();
  p.sql('INSERT OR REPLACE INTO duty_threads VALUES(?,?,?,?,?,?,?,?)')
    .run(id,user.id,title.trim(),+pinned,persona,prompt.trim(),randomUUID(),p.clock());
  p.access.audit(user,'oncall/thread',id);
  return {id,note:'会话设置已保存'};
}
export function personality(r){
  return [presets[r.persona].prompt,r.prompt].filter(Boolean).join('\n');
}
export function clearThread(p,user,id='main'){
  const r=threadOf(p,user,id);
  p.sql('DELETE FROM duty_dialog WHERE owner=? AND thread=?').run(user.id,id);
  p.sql(`DELETE FROM duty_plans WHERE actor=? AND result IS NULL AND
    coalesce((SELECT thread FROM duty_thread_plans WHERE plan=duty_plans.id),'main')=?`).run(user.id,id);
  // Clearing even an empty thread invalidates replies that are still in flight.
  p.sql('INSERT OR REPLACE INTO duty_threads VALUES(?,?,?,?,?,?,?,?)')
    .run(id,user.id,r.title,r.pinned,r.persona,r.prompt,randomUUID(),p.clock());
}

// Transient attachments never become part of model settings, memory or the
// stored message. Only a display name is retained with the answer.
export function readDutyFile(value){
  if(value===undefined)return;
  check(only(value,['name','data'])&&safeText(value.name,120)&&!/[\\\/\r\n]/.test(value.name)&&
    typeof value.data==='string'&&value.data.length<=1398104,'请核对附件名称、大小和编码');
  const bytes=Buffer.from(value.data,'base64');
  check(bytes.length&&bytes.length<=1048576&&bytes.toString('base64')===value.data,'附件为空、过大或编码无效');
  if(/\.(md|txt|csv|json)$/i.test(value.name)){
    let body='';
    try{body=new TextDecoder('utf-8',{fatal:true}).decode(bytes).replaceAll('\r\n','\n');}catch{}
    check(safeText(body,12000),'附件限 12000 字 UTF-8 文本，不能含凭据');
    return {name:value.name,body};
  }
  const png=bytes.subarray(0,8).toString('hex')==='89504e470d0a1a0a',jpeg=bytes.subarray(0,3).toString('hex')==='ffd8ff';
  check((png&&/\.png$/i.test(value.name))||(jpeg&&/\.jpe?g$/i.test(value.name)),'支持 PNG、JPEG 或 UTF-8 文本附件');
  return {name:value.name,url:'data:image/'+(png?'png':'jpeg')+';base64,'+value.data};
}
