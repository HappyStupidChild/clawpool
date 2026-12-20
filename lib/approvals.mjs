import {createHash} from 'node:crypto';
import {check,validId} from './pool.mjs';
import {availability,desktopLocks} from './routing.mjs';

export const approvalWindow=3600000;
export const queueWindow=86400000;
// Read-only projections can run before the expiry sweep. Keep the same
// pending and queued cutoffs on every receipt, order and approval screen.
// Bind :now once for the whole read. j = jobs, a = apps.
export const effectiveAppStatus=`CASE WHEN j.status IN ('pending','queued') AND
    (a.secret IS NULL OR a.revokedAt IS NOT NULL OR a.expiresAt<=:now
     OR (j.status='pending' AND j.createdAt<=:now-${approvalWindow})
     OR (j.status='queued' AND j.createdAt<=:now-${queueWindow}))
  THEN 'cancelled' ELSE j.status END`;
const urgentWindow=600000;
const pageSize=25;
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function prepareApprovals(p){
  // Job status continues to change as a Worker claims and finishes the job.
  // Record the actual decision separately. Never reconstruct one from status.
  p.db.exec(`CREATE INDEX IF NOT EXISTS app_jobs_request ON app_jobs(requestId);
  CREATE TABLE IF NOT EXISTS app_decisions(
    job TEXT PRIMARY KEY, appId TEXT NOT NULL, actor TEXT NOT NULL,
    action TEXT NOT NULL CHECK(action IN ('approve','reject')), at INTEGER NOT NULL,
    decisionId TEXT COLLATE NOCASE, UNIQUE(appId,decisionId)
  ) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS app_approval_order(
    singleton INTEGER PRIMARY KEY CHECK(singleton=1), revision INTEGER NOT NULL
  );
  INSERT OR IGNORE INTO app_approval_order VALUES(1,0);
  CREATE TRIGGER IF NOT EXISTS approval_deadlines_changed AFTER UPDATE OF expiresAt ON apps
    WHEN OLD.expiresAt<>NEW.expiresAt AND EXISTS(
      SELECT 1 FROM jobs j JOIN app_jobs x ON x.job=j.id WHERE x.appId=OLD.id AND j.status='pending'
      AND j.createdAt+${approvalWindow}>min(OLD.expiresAt,NEW.expiresAt))
    BEGIN
      UPDATE app_approval_order SET revision=revision+1 WHERE singleton=1;
    END`);
}

const deadline=`min(j.createdAt+${approvalWindow},a.expiresAt)`;
const summary=`j.id,x.appId,a.name,x.capability,x.requestId,j.createdAt,${deadline} expiresAt,
  coalesce(q.desktop,0) desktop,j.agent,r.job IS NOT NULL byRole`;
const source=`FROM jobs j JOIN app_jobs x ON x.job=j.id JOIN apps a ON a.id=x.appId
  LEFT JOIN requirements q ON q.job=j.id`;
const routing='LEFT JOIN routing r ON r.job=j.id';
const pending=`j.status='pending' AND j.createdAt>? AND a.expiresAt>?
  AND a.revokedAt IS NULL AND a.secret IS NOT NULL`;
const item=({desktop,byRole,...row})=>({...row,desktop:!!desktop,byRole:!!byRole});

// Keep the existing dashboard preview bounded even for 16k-character inputs.
// The actual approval form always reads the full, current request separately.
export function approvalPreview(p,now){
  return p.sql(`SELECT ${summary},substr(j.prompt,1,81) prompt ${source} ${routing}
    WHERE ${pending} ORDER BY ${deadline},j.rowid LIMIT 100`)
    .all(now-approvalWindow,now).map(item);
}

export function approvalPage(p,params){
  const now=p.clock(),cutoff=now+urgentWindow;
  const conditions=[pending],values=[now-approvalWindow,now];
  const ids=['appId','capability','requestId'];
  const keys=[...ids,'urgent','desktop'];
  check(params.size<=6 && [...params.keys()].every(k=>(keys.includes(k)||k==='after')&&params.getAll(k).length===1),
    '请检查审批筛选条件，不能重复传参');
  for(const key of ids){
    if(!params.has(key))continue;
    const id=params.get(key);
    check(validId(id),'请填写有效的应用、能力或请求号');
    conditions.push('x.'+key+'=?');
    values.push(id);
  }
  for(const key of ['urgent','desktop'])if(params.has(key))check(params.get(key)==='1','筛选开关只支持 1');
  if(params.has('urgent')){
    conditions.push(deadline+'<=?');
    values.push(cutoff);
  }
  if(params.has('desktop'))conditions.push('q.desktop=1');
  // Bind the saved position to the original filters, independent of parameter
  // order. The last row need not exist anymore when the next page is requested.
  const scope=createHash('sha256').update(JSON.stringify(keys.map(k=>params.get(k)))).digest('base64url').slice(0,16);
  const where='WHERE '+conditions.join(' AND ');
  // A live token rotation can move previously returned rows across the
  // saved position. Reject that cursor, even if the anchor was removed.
  const {revision}=p.sql('SELECT revision FROM app_approval_order WHERE singleton=1').get();
  const cursor=[];
  if(params.has('after')){
    const match=/^([1-9]\d{0,15})\.([1-9]\d{0,15})\.([\w-]{16})\.(0|[1-9]\d{0,15})$/.exec(params.get('after'));
    check(match && match[3]===scope && Number.isSafeInteger(+match[1]) && Number.isSafeInteger(+match[2]),
      '审批游标无效或筛选条件已变化，请从第一页重新查询');
    check(+match[4]===revision,'令牌到期时间变动，审批顺序可能已变化，请刷新列表',409);
    cursor.push(+match[1],+match[2]);
  }
  const counts=p.sql(`SELECT count(*) total,count(*) FILTER(WHERE ${deadline}<=?) urgent,
    count(*) FILTER(WHERE q.desktop=1) desktop ${source} ${where}`).get(cutoff,...values);
  const rows=p.sql(`SELECT j.rowid seq,${summary} ${source} ${routing} ${where}`+
    (cursor.length?' AND ('+deadline+',j.rowid)>(?,?)':'')+` ORDER BY ${deadline},j.rowid LIMIT ?`)
    .all(...values,...cursor,pageSize+1);
  const more=rows.length>pageSize;
  if(more)rows.pop();
  const last=rows.at(-1);
  const nextAfter=more?last.expiresAt+'.'+last.seq+'.'+scope+'.'+revision:null;
  return {now,...counts,items:rows.map(({seq,...row})=>item(row)),nextAfter};
}

export function readApproval(p,appId,job){
  const now=p.clock();
  const row=p.sql(`SELECT ${summary},${effectiveAppStatus} status
    ${source} ${routing} WHERE x.job=? AND x.appId=?`).get({now},job,appId);
  check(row,'未找到应用任务',404);
  const data=item(row);
  const decision=p.sql(`SELECT actor,action,at,decisionId FROM app_decisions WHERE job=? AND appId=?`).get(job,appId)??null;
  if(data.status!=='pending')return {...data,now,prompt:'',rule:null,decision};
  const {prompt,capabilities}=p.sql('SELECT j.prompt,a.capabilities FROM jobs j,apps a WHERE j.id=? AND a.id=?')
    .get(job,appId);
  const rule=JSON.parse(capabilities).find(c=>c.id===data.capability);
  check(rule?.approval,'应用授权有变，请重新核对',409);
  const {availability:state}=availability(p.nodes({now,readOnly:true}),desktopLocks(p),rule,rule.nodes);
  return {...data,now,prompt,rule:{...rule,availability:state},decision};
}

export function decideApproval(p,appId,job,action,actor,body){
  const receipt=Object.hasOwn(body,'decisionId');
  check(Object.keys(body).length===(receipt?1:0) && (!receipt||typeof body.decisionId==='string'&&uuid.test(body.decisionId)),
    '请提供有效的审批编号');
  check(action==='approve'||action==='reject','无效审批操作');
  return p.transaction(()=>{
    const decisionId=receipt?body.decisionId:null;
    if(receipt)check(!p.sql('SELECT 1 FROM app_decisions WHERE appId=? AND decisionId=?').get(appId,decisionId),
      '审批编号已使用，请查询原审批结果',409);
    const at=p.clock(),ok=action==='approve',status=ok?'queued':'cancelled';
    const result=p.sql(`UPDATE jobs SET status=?,updatedAt=? WHERE id=? AND status='pending' AND createdAt>?
      AND EXISTS (SELECT 1 FROM app_jobs x JOIN apps a ON a.id=x.appId WHERE x.job=jobs.id AND x.appId=?
        AND a.revokedAt IS NULL AND a.secret IS NOT NULL AND a.expiresAt>?)`)
      .run(status,at,job,at-approvalWindow,appId,at);
    check(result.changes,'任务已经处理或授权过期',409);
    p.sql('INSERT INTO app_decisions(job,appId,actor,action,at,decisionId) VALUES(?,?,?,?,?,?)')
      .run(job,appId,actor,action,at,decisionId);
    p.event(ok?'批准应用任务':'拒绝应用任务',appId+' · '+job);
    return {id:job,status,...(receipt?{decision:{actor,action,at,decisionId}}:{})};
  });
}
