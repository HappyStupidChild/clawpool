// Admin-only evidence. Never copy raw configuration, URLs, credentials or sealed payloads to history.
import {createHash} from 'node:crypto';
import {check,validId} from './pool.mjs';
import {validRoute} from './claw-config.mjs';
import {only,validChange,changeIssue} from './device-settings.mjs';
import {maxWorkerLabels} from './protocol.mjs';

const runtime=['model','fallbacks','imageModel','maxConcurrent','subagentConcurrency','timeoutSeconds'];
const digest=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const list=a=>Array.isArray(a)&&a.length<=maxWorkerLabels&&a.every(validId)&&new Set(a).size===a.length;
const order=v=>Array.isArray(v)?[...v].sort():null;
const has=(o,k)=>Object.hasOwn(o,k);
const change=(field,value)=>({type:'runtime',[field]:value});

export function prepareStatus(p){
  p.db.exec(`
    CREATE TABLE IF NOT EXISTS config_targets(
      seq INTEGER PRIMARY KEY AUTOINCREMENT,node TEXT NOT NULL, fingerprint TEXT NOT NULL, field TEXT NOT NULL,
      value TEXT NOT NULL, prior TEXT NOT NULL, action TEXT NOT NULL, actor TEXT NOT NULL,
      createdAt INTEGER NOT NULL, operation TEXT);
    CREATE INDEX IF NOT EXISTS config_target_by_device ON config_targets(node,field,seq DESC);
    CREATE TABLE IF NOT EXISTS config_observed(node TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, digests TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS config_drift(
      seq INTEGER PRIMARY KEY AUTOINCREMENT,node TEXT NOT NULL,field TEXT NOT NULL,seenAt INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS config_drift_by_device ON config_drift(node,seq DESC);
    CREATE TEMP TABLE IF NOT EXISTS config_evidence(node TEXT PRIMARY KEY, data TEXT NOT NULL);
    CREATE TRIGGER IF NOT EXISTS clear_device_targets AFTER DELETE ON inventory BEGIN
      DELETE FROM config_targets WHERE node=OLD.node;
      DELETE FROM config_observed WHERE node=OLD.node;
      DELETE FROM config_drift WHERE node=OLD.node;
    END;
    CREATE TEMP TRIGGER IF NOT EXISTS clear_config_evidence AFTER DELETE ON main.inventory BEGIN
      DELETE FROM config_evidence WHERE node=OLD.node;
    END;
  `);
}

function fields(report){
  const c=report?.claw;
  if(!c||c.truncated)return {};
  return {...Object.fromEntries(runtime.map(k=>[k,c.defaults[k]??null])),
    'gateway.mode':c.gateway.mode,'gateway.bind':c.gateway.bind,'gateway.port':c.gateway.port,
    'gateway.auth':c.gateway.auth,'gateway.tls':c.gateway.tls,
    sandbox:c.defaults.sandbox,tools:c.tools.profile,plugins:c.plugins,channels:c.channels,
    // Only the digest is persisted. The endpoint itself never leaves the temporary report.
    providers:c.providers};
}

export function observeStatus(p,body,m,report){
  const a=body.machine?.activation,node=body.id;
  const valid=a&&Number.isInteger(a.limit)&&a.limit>0&&a.limit<=m.slotCeiling&&
    list(a.agents)&&typeof a.follow==='boolean'&&a.follow===m.followAgents;
  if(valid){
    const data=JSON.stringify({limit:a.limit,agents:order(a.agents),follow:a.follow,
      applying:validId(a.applying)?a.applying:null,stable:typeof a.stable==='boolean'?a.stable:null,cli:validRoute(a.cli)?a.cli:null});
    p.sql('INSERT INTO config_evidence VALUES(?,?) ON CONFLICT(node) DO UPDATE SET data=excluded.data WHERE data<>excluded.data').run(node,data);
  }else p.sql('DELETE FROM config_evidence WHERE node=?').run(node);
  if(!report?.claw||report.claw.truncated)return;
  const digests=Object.fromEntries(Object.entries(fields(report)).map(([k,v])=>[k,digest(v??null)]));
  const raw=JSON.stringify(digests);
  const previous=p.sql('SELECT digests FROM config_observed WHERE node=? AND fingerprint=?').get(node,m.fingerprint);
  if(previous?.digests===raw)return;
  if(previous){
    const old=JSON.parse(previous.digests);
    const changed=Object.keys(digests).filter(k=>has(old,k)&&old[k]!==digests[k]);
    for(const k of changed)p.sql('INSERT INTO config_drift(node,field,seenAt) VALUES(?,?,?)').run(node,k,p.clock());
    if(changed.length){
      p.event('检测到配置变化',node+' · '+changed.join('、'));
      p.sql('DELETE FROM config_drift WHERE node=? AND seq < (SELECT seq FROM config_drift WHERE node=? ORDER BY seq DESC LIMIT 1 OFFSET 199)').run(node,node);
    }
  }
  p.sql('INSERT OR REPLACE INTO config_observed VALUES(?,?,?)').run(node,m.fingerprint,raw);
}

function record(p,n,k,value,prior,action,actor,operation=null){
  p.sql('INSERT INTO config_targets(node,fingerprint,field,value,prior,action,actor,createdAt,operation) VALUES(?,?,?,?,?,?,?,?,?)')
    .run(n.id,n.machine.fingerprint,k,JSON.stringify(value),JSON.stringify(prior??null),action,actor,p.clock(),operation);
}
export function trackRuntime(p,n,report,patch,actor,id){
  if(patch.type!=='runtime')return;
  for(const k of runtime)if(has(patch,k))record(p,n,k,patch[k],report.claw.defaults[k],'submit',actor,id);
}
function targets(p,n){
  return p.sql(`SELECT t.*,o.status,o.updatedAt FROM config_targets t LEFT JOIN operations o
    ON o.id=t.operation AND o.node=t.node AND o.kind='config.apply'
    WHERE t.seq IN (SELECT max(seq) FROM config_targets WHERE node=? AND fingerprint=? GROUP BY field)`)
    .all(n.id,n.machine.fingerprint);
}
function statusOf(saved,running,target,fresh,op){
  if(!fresh)return 'stale';
  if(op?.operation&&op.status!=='done')return op.status||'review';
  if(op?.action==='except')return 'except';
  if(target!==undefined&&!same(saved,target))return 'drift';
  if(running==null)return 'unverified';
  if(saved==null)return 'observed';
  return same(running,saved)?'matched':'pending';
}
export function diagnose(p,n,r){
  if(!n?.machine||n.mock)return null;
  const now=p.clock(),m=n.machine;
  const fresh=n.online&&m.checkedAt>0&&Math.abs(m.checkedAt-now)<90_000;
  const recent=fresh&&!!r&&Math.abs(r.checkedAt-now)<90_000;
  const a=JSON.parse(p.sql('SELECT data FROM config_evidence WHERE node=?').get(n.id)?.data??'null');
  const active=targets(p,n),byKey=new Map(active.map(t=>[t.field,t]));
  const saved=fields(r),rows=[];
  function row(key,value,actual,target,source,op,verified=fresh){
    const status=statusOf(value,actual,target,verified,op);
    rows.push({key,saved:value??null,running:actual??null,target:target??null,source,status,
      ...(op?{operation:op.operation,actor:op.actor,at:op.createdAt,receipt:op.status}:{} )});
    return rows.at(-1);
  }
  const ceiling=n.slotCeiling;
  const cap=n.cap??n.localSlots;
  const limit=row('slots',n.localSlots,a?.limit,cap,'worker');
  // The administrator's cap intentionally overrides the local default.
  if(fresh)limit.status=ceiling!=null&&cap>ceiling?'blocked':!a?'unverified':a.limit===cap?'matched':'pending';
  if(a?.follow)row('agents',null,order(n.reportedAgents),undefined,'follow');
  else row('agents',a?.agents,order(n.reportedAgents),undefined,'worker');
  row('stable',m.delegation?.upgrades,a?.stable,undefined,'probe');
  const activeFixed=Array.isArray(m.fixedUpgradeVersions)&&Array.isArray(m.upgradeVersions)?
    m.upgradeVersions.filter(v=>v!==m.managedStable||m.fixedUpgradeVersions.includes(v)):null;
  row('fixed',order(m.fixedUpgradeVersions),order(activeFixed),undefined,'worker');
  for(const k of runtime){
    const op=byKey.get(k),target=op?JSON.parse(op.value):undefined;
    const value=saved[k],running=k==='model'?a?.cli:null;
    const item=row(k,value,running,target,k==='model'?'cli':'saved',op,recent);
    if(item.status==='running'&&a?.applying===op?.operation)item.status='received';
    if(!has(saved,k)&&!['queued','running','received','failed','cancelled','review'].includes(item.status))item.status='unknown';
    if(!recent||n.setupPending||!has(saved,k)||['queued','running','received','review'].includes(item.status))continue;
    const allowed=v=>validChange(change(k,v))&&!changeIssue(r,change(k,v));
    const prior=op?JSON.parse(op.prior):null;
    item.canAccept=!!(!op||item.status==='drift'||op.action==='except'||['failed','cancelled'].includes(op.status));
    item.canExcept=!!op&&op.action!=='except'&&!same(value,target);
    if(op&&op.action!=='except'&&!same(value,target)&&allowed(target))item.restore=target;
    if(op?.action==='submit'&&op.status==='done'&&same(value,target)&&!same(value,prior)&&allowed(prior))item.rollback=prior;
  }
  for(const k of ['gateway.mode','gateway.port','gateway.bind','gateway.auth','gateway.tls','sandbox','tools']){
    const item=row(k,saved[k],null,undefined,'saved',null,recent);
    if(item.status==='running'&&a?.applying===op?.operation)item.status='received';
    if(!has(saved,k)&&!['queued','running','received','failed','cancelled','review'].includes(item.status))item.status='unknown';
  }
  for(const k of ['worker','gateway']){
    const state=m.startup?.[k];
    const installed=['ready','stopped'].includes(state)?true:['missing','disabled'].includes(state)?false:null;
    const item=row(k+'Startup',installed,k==='worker'?n.online:m.gateway,undefined,'startup');
    if(fresh)item.status=state==='mismatch'?'blocked':!installed?'unverified':item.running?'matched':'pending';
  }
  const history=p.sql('SELECT field,seenAt FROM config_drift WHERE node=? ORDER BY seq DESC LIMIT 20').all(n.id);
  const changes=p.sql('SELECT field,action,actor,createdAt,operation FROM config_targets WHERE node=? AND fingerprint=? ORDER BY seq DESC LIMIT 20').all(n.id,m.fingerprint);
  const revision=digest([n.id,m.fingerprint,r?.revision,active.map(t=>[t.seq,t.status]),saved]);
  return {revision,rows,history,changes,fresh,complete:recent&&!!r?.claw&&!r.claw.truncated,
    effectiveSlots:n.slots,ceiling,ready:n.ready,paused:n.paused,delivery:n.delivery?.pending,
    blocked:!!(n.delivery?.blocked||n.delivery?.fault),gateway:m.gateway,workerEvidence:!!a};
}

export function reconcile(p,user,body,report){
  const {node,field,action,revision}=body;
  check(only(body,['node','field','action','revision'])&&validId(node)&&runtime.includes(field)&&
    ['accept','except'].includes(action),'请核对节点、字段及处理方式');
  const n=p.nodes().find(n=>n.id===node);
  const current=diagnose(p,n,report);
  check(current?.complete&&current.revision===revision&&!n.setupPending,'设备、配置或目标已变化，请刷新后重新核对',409);
  const item=current.rows.find(r=>r.key===field);
  check(!p.sql("SELECT 1 FROM operations WHERE node=? AND status IN ('pending','queued','running','review')").get(node),
    '有未结束的运维操作，请先核对',409);
  check(action==='accept'?item.canAccept:item.canExcept,'当前字段无法执行此操作',409);
  const value=action==='accept'?item.saved:item.target;
  record(p,n,field,value,item.target,action,user.id);
  p.event(action==='accept'?'接受当前配置':'标记配置例外',user.id+' · '+node+' · '+field);
  return {ok:true};
}
