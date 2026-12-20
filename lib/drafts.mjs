import {check,checkRoute,validId} from './pool.mjs';
import {canonicalReferences,reference} from './knowledge.mjs';
import {jobTitle} from './job-sent.mjs';
import {containsSensitiveText} from './templates.mjs';

const limit=20;
const fields=['title','agent','byRole','prompt','knowledge'];
const settings=['pin','tag','skill','desktop','priority','timeoutSec'];
const uuid=value=>typeof value==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value);
const integer=(n,min,max=Number.MAX_SAFE_INTEGER-1)=>Number.isSafeInteger(n)&&n>=min&&n<=max;
const exact=(body,keys)=>body&&typeof body==='object'&&!Array.isArray(body)&&
  Object.keys(body).length===keys.length&&keys.every(k=>Object.hasOwn(body,k));
const conflict='草稿已变化、已删除或已派单，请先核对草稿箱和我的派单';
const unavailable='草稿不存在';

function uniqueReferences(items){
  const refs=canonicalReferences(items);
  check(new Set(refs.map(r=>r.id??r)).size===refs.length,'每份资料只能引用一次');
  return refs;
}

// The source version is part of the dispatch receipt. A replay must still
// match the consumed draft after its editable content has been removed.
export function draftSource(user,source,input,key){
  check(exact(source,['id','revision','missing'])&&uuid(source.id)&&integer(source.revision,1)&&
    integer(source.missing,0,3)&&validId(key),'请核对草稿编号、版本、失效资料数和派单请求号');
  const allowed=user.role==='employee'?fields:[...fields,...settings,'maxAttempts','safeToReplay'];
  check(Object.keys(input).every(k=>allowed.includes(k)),'草稿仅支持普通派单，请核对派单字段和权限');
  uniqueReferences(input.knowledge??[]);
  return JSON.stringify(['draft',source.id,source.revision,source.missing]);
}

function normalize(user,body){
  const staff=user.role!=='employee';
  check(exact(body,['revision','missing',...fields,...(staff?settings:[])])&&
    integer(body.missing,0,body.revision?3:0),'请核对草稿字段、权限和当前版本');
  const {agent,byRole,prompt}=body;
  const title=jobTitle(body.title);
  check(typeof prompt==='string'&&prompt.isWellFormed()&&prompt.length<=16000&&
    prompt.replace(/\p{Cf}/gu,'').trim()&&!/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/.test(prompt),
    '请填写 1 到 16000 个字符的草稿指令');
  // An unfinished draft may have no target. Never substitute a default on read.
  const {pin,tag,skill,desktop}=checkRoute({...body,agent:agent===''?'main':agent});
  check(![prompt,agent,pin,tag,skill].some(containsSensitiveText),'请移除草稿中的账号、邮箱或凭据信息');
  const item={title,agent,byRole,prompt,knowledge:uniqueReferences(body.knowledge)};
  if(staff){
    const {priority,timeoutSec}=body;
    check(integer(priority,0,9)&&integer(timeoutSec,30,3600),'请检查优先级和超时设置');
    Object.assign(item,{pin,tag,skill,desktop,priority,timeoutSec});
  }
  return item;
}

function metadata({id,revision,updatedAt},{title,agent,byRole,knowledge}){
  return {id,revision,updatedAt,title,agent,byRole,referenceCount:knowledge.length};
}

export class Drafts {
  constructor(pool,access){
    this.pool=pool;
    this.access=access;
    // A closed ID is reserved. A delayed create from another tab must not
    // resurrect text after deletion, dispatch, revocation or disaster recovery.
    pool.db.exec(`CREATE TABLE IF NOT EXISTS job_drafts(
      id TEXT PRIMARY KEY,owner TEXT NOT NULL,role TEXT NOT NULL,department TEXT NOT NULL,
      revision INTEGER NOT NULL,updatedAt INTEGER NOT NULL,content TEXT
    );
    CREATE INDEX IF NOT EXISTS active_drafts ON job_drafts(owner,updatedAt) WHERE content IS NOT NULL;`);
  }

  #actor(user){
    const active=this.access.identity(user?.id);
    check(active&&['admin','operator','employee'].includes(active.role)&&
      active.role===user.role&&active.department===user.department,'当前账号无权使用任务草稿',403);
    return active;
  }

  #row(actor,id,create=false){
    check(uuid(id),'请核对草稿编号');
    const row=this.pool.sql('SELECT * FROM job_drafts WHERE id=?').get(id);
    if(!row&&create)return;
    check(row&&row.owner===actor.id&&row.role===actor.role&&row.department===actor.department,unavailable,404);
    return row;
  }

  registered(pin){
    const p=this.pool;
    return (!p.enabled||p.enabled.has(pin))&&!!p.sql('SELECT 1 FROM nodes WHERE id=?').get(pin);
  }

  // Only coordinates are stored. Re-read access and the original UTF-16
  // ranges every time before allowing a previously saved item to be replaced.
  #references(actor,refs){
    const knowledge=[];
    for(const ref of refs){
      try{
        const {id,name,department,start,end}=reference(this.access,actor,ref,true);
        knowledge.push({id,name,department,...(typeof ref==='string'?{}:{start,end})});
      }catch(error){
        if(error.status!==404)throw error;
      }
    }
    return {knowledge,missing:refs.length-knowledge.length};
  }

  #verify(actor,row,source){
    check(row.content&&row.revision===source.revision,conflict,409);
    const {missing}=this.#references(actor,JSON.parse(row.content).knowledge);
    check(missing===source.missing,'引用资料已变化，请重新打开草稿核对失效资料',409);
  }

  list(user){
    const actor=this.#actor(user);
    const items=this.pool.sql(`SELECT id,revision,updatedAt,json_extract(content,'$.title') title,
        json_extract(content,'$.agent') agent,json_extract(content,'$.byRole') byRole,
        json_array_length(content,'$.knowledge') referenceCount
      FROM job_drafts WHERE owner=? AND role=? AND department=? AND content IS NOT NULL
      ORDER BY updatedAt DESC,rowid DESC LIMIT ?`).all(actor.id,actor.role,actor.department,limit);
    return {items:items.map(row=>({...row,byRole:!!row.byRole})),limit};
  }

  get(user,id){
    const actor=this.#actor(user);
    const {revision,updatedAt,content}=this.#row(actor,id);
    check(content,unavailable,404);
    const item=JSON.parse(content);
    const refs=this.#references(actor,item.knowledge);
    const targetAllowed=!!item.agent&&this.access.allowed(actor,item);
    return {id,revision,updatedAt,...item,...refs,targetAllowed,
      ...(actor.role==='employee'?{}:{pinAvailable:!item.pin||this.registered(item.pin)})};
  }

  save(user,id,body){
    const p=this.pool;
    return p.transaction(()=>{
      const actor=this.#actor(user);
      check(integer(body?.revision,0),'请核对草稿版本');
      const row=this.#row(actor,id,body.revision===0);
      const item=normalize(actor,body);
      // Include the acknowledged count in a stable representation so an
      // ambiguous retry can only match the very same update.
      const content=JSON.stringify({...item,missing:body.missing});
      if(row){
        if(row.revision===body.revision+1&&row.content===content)return {item:metadata(row,item),created:false};
        this.#verify(actor,row,body);
      }else{
        const {count}=p.sql('SELECT count(*) count FROM job_drafts WHERE owner=? AND content IS NOT NULL').get(actor.id);
        check(count<limit,'每人最多保存 20 份草稿，请先删除不再使用的草稿',409);
      }
      check(!item.agent||this.access.allowed(actor,item),'岗位或指派范围超出授权',403);
      check(!item.pin||this.registered(item.pin),'指定设备已不可用，请重新选择',409);
      for(const ref of item.knowledge)reference(this.access,actor,ref,true);
      const updatedAt=p.clock(),revision=body.revision+1;
      if(row)p.sql('UPDATE job_drafts SET revision=?,updatedAt=?,content=? WHERE id=?')
        .run(revision,updatedAt,content,id);
      else p.sql('INSERT INTO job_drafts(id,owner,role,department,revision,updatedAt,content) VALUES(?,?,?,?,?,?,?)')
        .run(id,actor.id,actor.role,actor.department,revision,updatedAt,content);
      this.access.audit(actor,row?'drafts/update':'drafts/create');
      return {item:metadata({id,revision,updatedAt},item),created:!row};
    });
  }

  remove(user,id,body){
    const p=this.pool;
    return p.transaction(()=>{
      const actor=this.#actor(user);
      check(exact(body,['revision'])&&integer(body.revision,1),'请核对要删除的草稿版本');
      const row=this.#row(actor,id);
      check(row.content&&row.revision===body.revision,conflict,409);
      p.sql('UPDATE job_drafts SET content=NULL WHERE id=?').run(id);
      this.access.audit(actor,'drafts/delete');
      return {ok:true};
    });
  }

  // Called only inside the same transaction as the job and its receipt.
  consume(user,source){
    const actor=this.#actor(user);
    this.#verify(actor,this.#row(actor,source.id),source);
    this.pool.sql('UPDATE job_drafts SET content=NULL WHERE id=?').run(source.id);
  }
}
