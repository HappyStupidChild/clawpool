import {upgradeReceiptMs} from './upgrade-evidence.mjs';
import {createHash} from 'node:crypto';
import {check,validId} from './pool.mjs';

const names={
  probe:'刷新设备信息','gateway.start':'启动网关','gateway.restart':'重启网关','gateway.stop':'停止网关',
  'dispatch.extend':'扩展接单授权','model.set':'设置模型','agent.add':'添加智能体','agent.remove':'解绑智能体','agent.skills':'设置智能体技能',
  'skill.enable':'启用技能','skill.disable':'停用技能',backup:'备份主配置',restore:'恢复主配置',upgrade:'升级 OpenClaw','worker.update':'升级 Worker','config.apply':'更新设备配置','remote.scan':'读取远程清单','remote.apply':'远程管理变更',
  'power.autorestart':'断电恢复','power.schedule':'定时唤醒或开机','power.restart':'重启设备','power.shutdown':'关闭设备'
};
export const isOperationKind=kind=>typeof kind==='string'&&Object.hasOwn(names,kind);
const states=['pending','queued','running','review','done','failed','rejected','cancelled'];
const pageSize=25;
export const waitMs=30*60_000,powerMs=30_000,receiptMs=15*60_000;
export function deadline({status,kind,updatedAt}){
  if(status==='running')return updatedAt+(kind==='upgrade'?upgradeReceiptMs:receiptMs);
  if(status==='queued'||status==='pending')return updatedAt+(kind.startsWith('remote.')?600000:kind.startsWith('power.')?powerMs:waitMs);
  return null;
}

// Both indexes can be read backwards, including the implicit rowid tiebreaker.
// Keep the poll and the interactive history fast even with years of archived work.
const active="status IN ('pending','queued','running','review')";
const rank="CASE status WHEN 'review' THEN 0 WHEN 'pending' THEN 1 WHEN 'queued' THEN 2 WHEN 'running' THEN 3 ELSE 4 END";
const due=`CASE WHEN status IN ('pending','queued') THEN updatedAt + CASE WHEN kind LIKE 'remote.%' THEN 600000 WHEN kind LIKE 'power.%' THEN ${powerMs} ELSE ${waitMs} END
    WHEN status IN ('review','running') THEN updatedAt ELSE -createdAt END`;
const priority=` ORDER BY ${rank},${due},o.rowid DESC`;

export function prepareOperations(p){
  // Old operations intentionally have no batch. Concurrent requests can have identical timestamps.
  p.db.exec(`CREATE INDEX IF NOT EXISTS ops_status_time ON operations(status,updatedAt);
    CREATE INDEX IF NOT EXISTS worker_update_queue ON operations(status) WHERE kind='worker.update';
    CREATE INDEX IF NOT EXISTS ops_status_created ON operations(status,createdAt);
    CREATE INDEX IF NOT EXISTS ops_recent ON operations(${active},createdAt);
    CREATE INDEX IF NOT EXISTS ops_priority ON operations(${rank} DESC,${due} DESC);
    CREATE TABLE IF NOT EXISTS operation_batches(
      batchId TEXT PRIMARY KEY,actor TEXT NOT NULL,requestId TEXT,initialStatus TEXT NOT NULL,
      fingerprint TEXT,memberCount INTEGER CHECK(memberCount BETWEEN 1 AND 50),UNIQUE(actor,requestId)
    );
    CREATE TABLE IF NOT EXISTS operation_members(
      operation TEXT PRIMARY KEY,batchId TEXT NOT NULL,ordinal INTEGER NOT NULL,UNIQUE(batchId,ordinal)
    );
    CREATE TABLE IF NOT EXISTS operation_decisions(
      seq INTEGER PRIMARY KEY,operation TEXT NOT NULL,verb TEXT NOT NULL,actor TEXT NOT NULL,at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS decisions_by_op ON operation_decisions(operation,seq)`);
  // Older submissions have no independent record of the original count.
  // Do not infer it from the very rows the check is intended to verify.
  if(!p.sql("SELECT 1 FROM pragma_table_info('operation_batches') WHERE name='memberCount'").get())
    p.db.exec('ALTER TABLE operation_batches ADD COLUMN memberCount INTEGER CHECK(memberCount BETWEEN 1 AND 50)');
}

// All permitted arguments are scalar values or ordered arrays of strings.
// Retain only a digest for replay matching, never a second copy of the request.
export function batchRequest(p,actor,{nodes,kind,args={},requestId},key=requestId){
  check(requestId===undefined||requestId===key,'请确认运维请求号一致');
  if(key===undefined)return {key:null,fingerprint:null};
  check(validId(key),'运维请求号无效');
  const fingerprint=createHash('sha256').update(JSON.stringify([nodes,kind,Object.keys(args).sort().map(k=>[k,args[k]])])).digest('hex');
  const row=lookup(p,actor,key);
  if(row){
    check(fingerprint===row.fingerprint,'该运维请求号已用于不同操作，请查回原批次',409);
    const {nodes:targets,requestId:_,...prior}=receipt(p,row,true);
    check(targets.length===nodes.length&&targets.every((id,i)=>id===nodes[i]),
      '运维批次设备顺序不匹配，请人工核查',409);
    return {prior:{...prior,duplicate:true}};
  }
  return {key,fingerprint};
}

function lookup(p,actor,key){
  return p.sql('SELECT batchId,initialStatus,fingerprint,memberCount,actor,requestId FROM operation_batches WHERE actor=? AND requestId=?').get(actor,key);
}

function receipt(p,{batchId,initialStatus:status,memberCount,actor,requestId},includeNodes=false){
  const rows=p.sql(`SELECT m.ordinal,m.operation id,o.node,o.actor,o.kind,o.createdAt
    FROM operation_members m LEFT JOIN operations o ON o.id=m.operation
    WHERE m.batchId=? ORDER BY m.ordinal LIMIT 51`).all(batchId);
  const nodes=rows.map(row=>row.node);
  check(validId(batchId)&&rows.length>=1&&rows.length<=50&&(memberCount===null||memberCount===rows.length)&&
    new Set(nodes).size===rows.length&&['pending','queued'].includes(status)&&
    rows.every((r,i)=>r.ordinal===i&&r.actor===actor&&validId(r.id)&&validId(r.node)&&
      isOperationKind(r.kind)&&r.kind===rows[0].kind&&r.createdAt===rows[0].createdAt&&
      Number.isSafeInteger(r.createdAt)&&r.createdAt>=0&&r.createdAt<=8.64e15),
    '运维批次缺少或不匹配操作记录，请人工核查',409);
  return {batchId,ids:rows.map(r=>r.id),status,...(includeNodes?{nodes,requestId}:{})};
}

export function operationReceipt(p,actor,{requestId,includeNodes=false,...extra}){
  check(!Object.keys(extra).length&&typeof includeNodes==='boolean'&&validId(requestId),'请提供运维请求号');
  const row=lookup(p,actor,requestId);
  check(row,'当前账号尚未查到该批次，请稍后再查',404);
  return receipt(p,row,includeNodes);
}

export function saveBatch(p,{key,fingerprint},actor,batchId,status,ids){
  p.sql('INSERT INTO operation_batches(batchId,actor,requestId,initialStatus,fingerprint,memberCount) VALUES(?,?,?,?,?,?)')
    .run(batchId,actor,key,status,fingerprint,ids.length);
  const member=p.sql('INSERT INTO operation_members(operation,batchId,ordinal) VALUES(?,?,?)');
  ids.forEach((id,i)=>member.run(id,batchId,i));
}

const from=' FROM operations o LEFT JOIN operation_members m ON m.operation=o.id';
const select='SELECT o.id,o.node,o.kind,o.args,o.status,o.message,o.actor,o.createdAt,o.updatedAt,m.batchId'+from;
const item=o=>({...o,args:JSON.parse(o.args),deadlineAt:deadline(o)});

export function recentOperations(p){
  return p.sql(select+` ORDER BY ${active} DESC,o.createdAt DESC,o.rowid DESC LIMIT 500`)
    .all().map(item);
}

export function operationDetail(p,id){
  check(validId(id),'请检查操作 ID');
  const row=p.sql(select+' WHERE o.id=?').get(id);
  check(row,'运维记录不存在',404);
  const decisions=p.sql('SELECT actor,verb,at FROM operation_decisions WHERE operation=? ORDER BY seq').all(id);
  const evidence=row.kind==='upgrade'&&p.sql('SELECT detail FROM upgrade_evidence WHERE operation=?').get(id);
  return {...item(row),now:p.clock(),decisions,...(evidence?{upgradeEvidence:JSON.parse(evidence.detail)}:{})};
}

export function operationCounts(p,where='',args=[],includeBatch=false){
  const counts=Object.fromEntries(states.map(s=>[s,0]));
  const source=includeBatch?from:' FROM operations o';
  for(const {status,n} of p.sql('SELECT o.status,count(*) n'+source+where+' GROUP BY o.status').all(...args))
    if(states.includes(status))counts[status]=n;
  return counts;
}

export function operationHistory(p,actor,{page=1,q='',status='',node='',kind='',batchId='',mine=false,...extra}){
  check(!Object.keys(extra).length&&Number.isSafeInteger(page)&&page>=1&&page<=1000000&&
    (status===''||states.includes(status))&&(kind===''||isOperationKind(kind))&&
    (node===''||validId(node))&&(batchId===''||validId(batchId))&&typeof mine==='boolean','请检查运维筛选条件和页码');
  check(typeof q==='string'&&q.isWellFormed()&&q.length<=120&&!/[\x00-\x1f\x7f]/.test(q),'搜索词最长 120 个字符，不得含控制字符');
  const clauses=[],args=[],now=p.clock();
  const match=(column,value)=>{if(value){clauses.push(column+'=?');args.push(value);}};
  match('o.node',node);
  match('o.kind',kind);
  match('m.batchId',batchId);
  match('o.actor',mine?actor:'');
  q=q.trim();
  if(q){
    const terms=['o.id','o.node','o.kind','o.actor','m.batchId','o.message'].map(column=>{
      args.push(q);
      return 'instr(lower('+column+'),lower(?))>0';
    });
    for(const [id,name] of Object.entries(names)){
      if(name.toLowerCase().includes(q.toLowerCase())){terms.push('o.kind=?');args.push(id);}
    }
    clauses.push('('+terms.join(' OR ')+')');
  }
  const where=()=>clauses.length?' WHERE '+clauses.join(' AND '):'';
  const counts=operationCounts(p,where(),args,!!(batchId||q));
  const total=status?counts[status]:Object.values(counts).reduce((a,b)=>a+b,0);
  match('o.status',status);
  const offset=(page-1)*pageSize;
  const order=['done','failed','rejected','cancelled'].includes(status)?' ORDER BY o.createdAt DESC,o.rowid DESC':priority;
  const items=offset>=total?[]:p.sql(select+where()+order+' LIMIT ? OFFSET ?').all(...args,pageSize,offset).map(item);
  return {now,page,pageSize,total,counts,items};
}
