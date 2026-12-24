// Only operator-selected runtime fields enter durable templates. Endpoint
// inventories, credential envelopes and complete device reports stay out.
import {createHash,randomUUID} from 'node:crypto';
import {check,validId} from './pool.mjs';
import {only,validChange,changeIssue,revisionId} from './device-settings.mjs';
import {validRoute} from './claw-config.mjs';
import {submitConfiguration} from './device-config.mjs';

const keys=['model','imageModel','fallbacks','maxConcurrent','subagentConcurrency','timeoutSeconds'];
const hash=o=>createHash('sha256').update(JSON.stringify(o)).digest('hex');
const rows=p=>new Map(p.nodes({readOnly:true}).filter(n=>n.machine&&!n.mock).map(n=>[n.id,n]));
const validRuntime=c=>c?.type==='runtime'&&validChange(c);
const report=(p,node)=>JSON.parse(p.sql('SELECT report FROM device_reports WHERE node=?').get(node)?.report??'null');
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
function runtime(r){
  const defaults=r?.claw?.defaults;
  if(!defaults||r.claw.truncated)return {};
  return Object.fromEntries(keys.filter(k=>validRuntime({type:'runtime',[k]:defaults[k]})).map(k=>[k,defaults[k]]));
}
function fields(s){return keys.filter(k=>Object.hasOwn(s,k));}
function read(p,id,version){
  check(validId(id)&&Number.isSafeInteger(version)&&version>0,'请选择模板版本');
  const row=p.sql('SELECT * FROM claw_templates WHERE id=? AND version=?').get(id,version);
  check(row,'模板版本不存在',404);
  return {...row,change:JSON.parse(row.change)};
}
function verify(p,n,r){
  return !n?.online||n.setupPending||!r?.claw||r.claw.truncated||
    !r.checkedAt||Math.abs(p.clock()-r.checkedAt)>90000?'设备离线或配置报告不完整':
    n.delivery?.blocked||n.delivery?.fault?'结果补传异常':p.stages?.reserved(n.id)?'设备在发布计划中':n.maintenance?'正在运维':'';
}
function audit(p,user,what,target){
  p.sql('INSERT INTO audits(at,actor,action,target) VALUES(?,?,?,?)').run(p.clock(),user.id,'templates/'+what,target);
}
function binding(p,node){
  const b=p.sql('SELECT * FROM claw_bindings WHERE node=?').get(node);
  if(!b)return null;
  const t=read(p,b.template,b.version);
  const override=JSON.parse(b.overrides);
  return {...b,overrides:override,name:t.name,change:{...t.change,...override}};
}
export function prepareTemplates(p){
  p.db.exec(`CREATE TABLE IF NOT EXISTS claw_templates(id TEXT,version INTEGER,name TEXT,change TEXT,actor TEXT,at INTEGER,
      PRIMARY KEY(id,version)) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS claw_bindings(node TEXT PRIMARY KEY,template TEXT,version INTEGER,overrides TEXT,
      fingerprint TEXT,revision TEXT,operation TEXT,at INTEGER);
    CREATE TABLE IF NOT EXISTS claw_receipts(actor TEXT,request TEXT,hash TEXT,result TEXT,PRIMARY KEY(actor,request)) WITHOUT ROWID;
    CREATE TRIGGER IF NOT EXISTS release_claw_binding AFTER DELETE ON inventory BEGIN
      DELETE FROM claw_bindings WHERE node=OLD.node;
    END;`);
}
export function describeTemplates(p){
  const templates=p.sql('SELECT * FROM claw_templates ORDER BY name,version DESC').all()
    .map(r=>({...r,change:JSON.parse(r.change)}));
  const nodes=[...rows(p).values()].map(n=>{
    const r=report(p,n.id),saved=runtime(r),b=binding(p,n.id);
    const different=b?fields(b.change).filter(k=>!same(b.change[k],saved[k])):[];
    const op=b?.operation?p.sql('SELECT status FROM operations WHERE id=?').get(b.operation):null;
    const blocked=verify(p,n,r);
    // A discovery is a draft suggestion, never a grant. Preview still checks the target report.
    const discoveredModels=[...new Set([saved.model,saved.imageModel,...saved.fallbacks??[],
      ...n.machine.delegation?.availableModels??[],
      ...r?.claw?.providers.flatMap(p=>p.models.map(m=>p.id+'/'+m.id))??[]].filter(validRoute))];
    return {node:n.id,blocked,revision:r?.revision??null,saved,models:r?.models??[],discoveredModels,
      runtimeAllowed:!!(r?.writable&&r.permissions.runtime),
      plugins:r?.claw?.plugins??[],gateway:r?.claw?.gateway??null,
      assignment:b?{template:b.template,version:b.version,name:b.name,overrides:b.overrides,change:b.change,
        revision:b.revision,operation:b.operation,status:op?.status??null,at:b.at,
        stale:n.machine.fingerprint!==b.fingerprint,different}:null};
  });
  return {templates,nodes};
}
function save(p,user,body){
  const {id,version,name,change}=body;
  check(only(body,['id','version','change','name'])&&typeof name==='string'&&name.trim()===name&&
    /^[\p{L}\p{N} ._（）()-]{1,48}$/u.test(name)&&validRuntime(change),'请核对模板名称及运行参数');
  check(!change.model||!change.fallbacks?.includes(change.model),'主模型与备用模型不能重复');
  check(id===''||validId(id),'请核对模板编号');
  const key=id||randomUUID(),current=p.sql('SELECT max(version) version FROM claw_templates WHERE id=?').get(key).version??0;
  check(validId(key)&&(id?current>0:id==='')&&version===current&&version<500,'模板版本已变化或达到版本上限',409);
  check(!p.sql('SELECT 1 FROM claw_templates WHERE name=? COLLATE NOCASE AND id<>?').get(name,key),'模板名称已使用',409);
  check(p.sql('SELECT count(*) n FROM claw_templates').get().n<2000,'请先检查版本记录容量',409);
  p.sql('INSERT INTO claw_templates VALUES(?,?,?,?,?,?)').run(key,version+1,name,JSON.stringify(change),user.id,p.clock());
  audit(p,user,'save',key+'/'+(version+1));
  return {id:key,version:version+1};
}
function preview(p,body){
  const {id,version,nodes,overrides}=body;
  const t=read(p,id,version),state=rows(p);
  check(only(body,['id','version','nodes','overrides'])&&Array.isArray(nodes)&&nodes.length&&nodes.length<=50&&
    nodes.every(validId)&&new Set(nodes).size===nodes.length&&only(overrides,fields(t.change))&&
    (!Object.keys(overrides).length||nodes.length===1),'请选择 1 至 50 台设备。覆盖参数只能设置在单台设备上');
  const change={...t.change,...overrides};
  check(validRuntime(change)&&!change.fallbacks?.includes(change.model),'覆盖参数不合法');
  const targets=nodes.map(node=>{
    const r=report(p,node),n=state.get(node),saved=runtime(r),before=binding(p,node);
    const blocked=verify(p,n,r)||changeIssue(r,change);
    const different=fields(change).filter(k=>!same(change[k],saved[k]));
    return {node,saved,blocked,different,revision:r?.revision??'',fingerprint:n?.machine.fingerprint??'',
      prior:before?.revision??'',replacesOverrides:!!before&&Object.keys(before.overrides).length>0};
  });
  return {change,targets,revision:hash([body,targets,change])};
}
function apply(p,user,body){
  const {spec,revision,requestId}=body;
  check(only(body,['spec','revision','requestId'])&&revisionId(revision)&&validId(requestId)&&spec,'请在预览后确认');
  const prior=p.sql('SELECT * FROM claw_receipts WHERE actor=? AND request=?').get(user.id,requestId);
  if(prior){
    check(prior.hash===hash([spec,revision]),'请求号已被使用',409);
    return {...JSON.parse(prior.result),duplicate:true};
  }
  const view=preview(p,spec);
  check(view.revision===revision&&!view.targets.some(t=>t.blocked),'设备、授权或配置已变化，请重新预览',409);
  const targets=view.targets.filter(t=>t.different.length).map(({node,revision})=>({node,revision}));
  const result=targets.length?submitConfiguration(p,user,{targets,change:view.change,requestId:randomUUID()}):{ids:[],status:'matched'};
  const ops=new Map(targets.map((t,i)=>[t.node,result.ids[i]]));
  for(const t of view.targets){
    p.sql('INSERT OR REPLACE INTO claw_bindings VALUES(?,?,?,?,?,?,?,?)')
      .run(t.node,spec.id,spec.version,JSON.stringify(spec.overrides),t.fingerprint,randomUUID(),ops.get(t.node)??null,p.clock());
    audit(p,user,'assign',t.node+'/'+spec.id+'/'+spec.version);
  }
  p.sql('INSERT INTO claw_receipts VALUES(?,?,?,?)').run(user.id,requestId,hash([spec,revision]),JSON.stringify(result));
  return result;
}
function adjust(p,user,body){
  const {node,action,revision,deviceRevision,fields:selected}=body;
  check(only(body,['action','node','revision','deviceRevision','fields'])&&validId(node)&&['detach','accept'].includes(action),'请核对模板操作');
  const b=binding(p,node),n=rows(p).get(node),r=report(p,node);
  check(b&&b.revision===revision&&!n?.maintenance,'关联已变化或正在运维',409);
  if(action==='detach')p.sql('DELETE FROM claw_bindings WHERE node=?').run(node);
  else{
    const saved=runtime(r);
    check(!verify(p,n,r)&&n.machine.fingerprint===b.fingerprint&&deviceRevision===r.revision,'请重新读取设备配置',409);
    check(Array.isArray(selected)&&selected.length&&selected.every(k=>fields(b.change).includes(k)&&Object.hasOwn(saved,k)),
      '只能接受设备已经明确保存的模板字段');
    const overrides={...b.overrides,...Object.fromEntries(selected.map(k=>[k,saved[k]]))};
    const merged={...b.change,...overrides};
    check(validRuntime(merged)&&!merged.fallbacks?.includes(merged.model),'例外值无效');
    p.sql('UPDATE claw_bindings SET revision=?,overrides=?,at=?,operation=NULL WHERE node=?')
      .run(randomUUID(),JSON.stringify(overrides),p.clock(),node);
  }
  audit(p,user,action,node+'/'+b.template+'/'+b.version);
  return {ok:true};
}
export function templates(p,user,action,body){
  check(!p.demo&&user.role==='admin','需要正式管理员权限',403);
  if(action==='list'){check(only(body,[]),'不允许额外参数');return describeTemplates(p);}
  p.ensureIntake();
  return p.transaction(()=>{
    if(action==='save')return save(p,user,body);
    if(action==='preview')return preview(p,body);
    if(action==='apply')return apply(p,user,body);
    if(action==='adjust')return adjust(p,user,body);
    check(false,'模板操作不存在',404);
  });
}
