import {check,validId} from './pool.mjs';
import {outputWarning,storedText} from './protocol.mjs';

const pageSize=20;
const warnings=['truncated','omitted','invalid','empty'];
const periods={'24h':1,'7d':7,'30d':30};
const sources=['manual','schedule','trial','app','integration','workflow','other'];
const origin=`CASE
  WHEN EXISTS(SELECT 1 FROM trial_items WHERE jobId=j.id) THEN 'trial'
  WHEN EXISTS(SELECT 1 FROM schedule_runs WHERE jobId=j.id) THEN 'schedule'
  WHEN EXISTS(SELECT 1 FROM market_jobs WHERE jobId=j.id) THEN 'workflow'
  WHEN EXISTS(SELECT 1 FROM studio_jobs WHERE jobId=j.id) THEN 'workflow'
  WHEN EXISTS(SELECT 1 FROM workflow_jobs WHERE jobId=j.id) THEN 'workflow'
  WHEN g.owner GLOB 'app:*' THEN 'app'
  WHEN g.owner GLOB 'integration:*' THEN 'integration'
  WHEN g.owner GLOB 'user:*' THEN 'manual' ELSE 'other' END`;
const routing=' LEFT JOIN routing r ON r.job=j.id LEFT JOIN app_jobs a ON a.job=j.id';

export function prepareResults(pool){
  pool.db.exec(`CREATE TABLE IF NOT EXISTS result_stars(
    owner TEXT NOT NULL,job TEXT NOT NULL REFERENCES jobs(id),PRIMARY KEY(owner,job)
  ) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS finished_results ON jobs(updatedAt DESC,id DESC) WHERE status='succeeded';`);
}

// The bookmark is a personal preference, never an authorization grant. Apply
// the same owner predicate before counting, paging, previewing or changing it.
function scope(user){
  check(['employee','admin','operator'].includes(user?.role)&&validId(user.id),'当前账号无权查看结果',403);
  const personal=user.role==='employee';
  const from=personal?' FROM grants g JOIN jobs j ON j.id=g.job':' FROM jobs j LEFT JOIN grants g ON g.job=j.id';
  const where=" WHERE j.status='succeeded'"+(personal?" AND g.owner=? AND ("+origin+") IN ('manual','schedule')":'');
  return {personal,from,where,args:personal?['user:'+user.id]:[]};
}

function projection(personal){
  return `SELECT j.id,j.agent,r.job IS NOT NULL byRole,`+origin+` source,
    j.createdAt,j.updatedAt,j.attempts,b.job IS NOT NULL starred,CAST(j.output AS BLOB) raw`+
    (personal?'':',j.node,CASE WHEN r.job IS NULL THEN nullif(j.agent,\'\') ELSE r.assignedAgent END assignedAgent,a.appId,a.capability');
}
function present({raw,byRole,starred,...row},detail){
  const output=storedText(raw);
  return {...row,byRole:!!byRole,starred:!!starred,bytes:Buffer.byteLength(output),outputWarning:outputWarning(output),
    ...(detail?{output}:{})};
}
const stars=' LEFT JOIN result_stars b ON b.owner=? AND b.job=j.id';

export function listResults(pool,user,{page=1,q='',period='',source='',starred=false,warning='',...extra}){
  const {personal,from,where,args}=scope(user);
  check(!Object.keys(extra).length&&Number.isSafeInteger(page)&&page>=1&&page<=1_000_000&&typeof starred==='boolean',
    '请核对页码和收藏筛选条件');
  check(typeof q==='string'&&q.length<=120&&q.isWellFormed()&&!/[\x00-\x1f\x7f]/.test(q)&&
    !/cp_[a-z0-9_-]{43}/i.test(q),'搜索词最多 120 个字符，请勿输入令牌或控制字符');
  check(typeof period==='string'&&(!period||Object.hasOwn(periods,period)),'无效的完成时间范围');
  check(source===''||(personal?['manual','schedule']:sources).includes(source),'无效的任务来源');
  check(warning===''||warning==='any'||warnings.includes(warning),'无效的结果提醒类型');
  const now=pool.clock();
  let filter=where;
  if(period){filter+=' AND j.updatedAt>=?';args.push(now-periods[period]*86400000);}
  if(source){filter+=' AND ('+origin+')=?';args.push(source);}
  q=q.trim();
  if(q){
    const fields=['j.id','j.agent'];
    if(!personal)fields.push('j.node','r.assignedAgent','a.appId','a.capability');
    filter+=' AND ('+fields.map(key=>'instr(lower('+key+'),lower(?))>0').join(' OR ')+')';
    args.push(...fields.map(()=>q));
  }
  const params=[user.id,...args];
  // Count each facet over the authorized search, including the other
  // facet's selection. No output bodies are needed until we have page IDs.
  const tables=from+stars+(q&&!personal?routing:'');
  const groups=pool.sql('SELECT w.warning,count(*) AS "all",count(b.job) starred'+tables+
    ' LEFT JOIN result_warnings w ON w.job=j.id'+filter+' GROUP BY w.warning').all(...params);
  const counts={all:0,starred:0},warningCounts={any:0,...Object.fromEntries(warnings.map(key=>[key,0]))};
  for(const row of groups){
    if(row.warning){
      warningCounts[row.warning]=starred?row.starred:row.all;
      warningCounts.any+=warningCounts[row.warning];
    }
    if(!warning||(warning==='any'?row.warning:row.warning===warning)){
      counts.all+=row.all;
      counts.starred+=row.starred;
    }
  }
  const total=starred?counts.starred:counts.all,offset=(page-1)*pageSize;
  const items=[];
  if(offset<total){
    // Sort lightweight IDs first. Even when personal filters need a sort,
    // SQLite should never materialize the entire history of outputs.
    if(starred)filter+=' AND b.job IS NOT NULL';
    if(warning&&warning!=='any'){filter+=' AND w.warning=?';params.push(warning);}
    const pageIds=pool.sql('SELECT j.id'+tables+(warning?' JOIN result_warnings w ON w.job=j.id':'')+filter+
      ' ORDER BY j.updatedAt DESC,j.id DESC LIMIT ? OFFSET ?')
      .all(...params,pageSize,offset);
    const read=pool.sql(projection(personal)+from+stars+routing+where+' AND j.id=?');
    for(const {id} of pageIds)items.push(present(read.get(user.id,...(personal?['user:'+user.id]:[]),id),false));
  }
  return {now,page,pageSize,total,counts,warningCounts,items};
}

export function getResult(pool,user,id){
  const {personal,from,where,args}=scope(user);
  const row=validId(id)&&pool.sql(projection(personal)+from+stars+routing+where+' AND j.id=?').get(user.id,...args,id);
  check(row,'结果不存在',404);
  return present(row,true);
}

export function starResult(pool,user,id,{starred,...extra}){
  const {from,where,args}=scope(user);
  check(typeof starred==='boolean'&&!Object.keys(extra).length,'请明确指定是否收藏');
  return pool.transaction(()=>{
    check(validId(id)&&pool.sql('SELECT 1'+from+where+' AND j.id=?').get(...args,id),'结果不存在',404);
    pool.sql(starred?'INSERT OR IGNORE INTO result_stars(owner,job) VALUES(?,?)':
      'DELETE FROM result_stars WHERE owner=? AND job=?').run(user.id,id);
    return {id,starred};
  });
}
