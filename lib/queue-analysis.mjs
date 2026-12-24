import {check,validId} from './pool.mjs';
import {assessRoute,dispatchSnapshot,routeOrder} from './preflight.mjs';
import {queueWindow} from './approvals.mjs';
import {inPreferenceWindow,preferredDevices} from './routing.mjs';
export const waitMs=300000;

const pageSize=25;
const states=['ready','busy','unavailable'];
const causes=[...routeOrder,'authority','expired'];
const sources=['manual','employee','app','integration','workflow','schedule','trial'];
const countsFor=keys=>Object.fromEntries(keys.map(k=>[k,0]));

// A new attempt can retain a previous assignee and output. Neither one is
// a dispatch constraint. The only job text we read here is routing metadata.
// A standalone Pool creates the source tables only as modules attach.
function select(p){
  let joins='',sources='';
  if(p.trials){
    joins+=' LEFT JOIN trial_items t ON t.jobId=j.id';
    sources+=" WHEN t.jobId IS NOT NULL THEN 'trial'";
  }
  if(p.schedules){
    joins+=' LEFT JOIN schedule_runs s ON s.jobId=j.id';
    sources+=" WHEN s.jobId IS NOT NULL THEN 'schedule'";
  }
  if(p.businessApps){
    joins+=' LEFT JOIN market_jobs mj ON mj.jobId=j.id';
    sources+=" WHEN mj.jobId IS NOT NULL THEN 'workflow'";
  }
  if(p.studio){
    joins+=' LEFT JOIN studio_jobs sj ON sj.jobId=j.id';
    sources+=" WHEN sj.jobId IS NOT NULL THEN 'workflow'";
  }
  if(p.workflows){
    joins+=' LEFT JOIN workflow_jobs w ON w.jobId=j.id';
    sources+=" WHEN w.jobId IS NOT NULL THEN 'workflow'";
  }
  if(p.apps){
    joins+=' LEFT JOIN app_jobs aj ON aj.job=j.id LEFT JOIN apps a ON a.id=aj.appId';
    sources+=" WHEN aj.job IS NOT NULL THEN 'app'";
  }
  return `SELECT j.id,j.status,j.agent,j.pin,j.tag,j.priority,j.attempts,j.node,j.updatedAt since,j.createdAt,
  r.job IS NOT NULL byRole,coalesce(req.skill,'') skill,coalesce(req.desktop,0) desktop,
  g.owner,g.allowed,g.department,
  ${p.handoffs?'(SELECT binary FROM handoff_jobs WHERE job=j.id)':'NULL'} needsFiles,
  ${p.apps?'aj.appId,aj.capability,a.expiresAt appExpires,a.revokedAt appRevoked':
    'NULL appId,NULL capability,NULL appExpires,NULL appRevoked'},
  ${p.trials?'t.waitingUntil':'NULL'} trialUntil,${p.schedules?'s.waitingUntil':'NULL'} scheduleUntil,
  CASE${sources}
    WHEN g.owner GLOB 'app:*' THEN 'app'
    WHEN g.owner GLOB 'integration:*' OR (g.owner IS NULL AND j.requestKey GLOB 'integration:*') THEN 'integration'
    WHEN g.department IS NOT NULL AND g.department<>'' THEN 'employee'
    ELSE 'manual' END source
  FROM jobs j
  LEFT JOIN routing r ON r.job=j.id LEFT JOIN requirements req ON req.job=j.id
  LEFT JOIN grants g ON g.job=j.id${joins}`;
}

// Reuse the projection in older staff views so their wait reason follows
// exactly the same eligibility and deadline checks as the analysis page.
export function queuedRecord(p){
  return p.sql(select(p)+' WHERE j.id=?');
}

function criteria({page=1,q='',pin='',source='',availability='',cause='',longWait=false,byRole=false,desktop=false,...extra}){
  check(!Object.keys(extra).length&&Number.isSafeInteger(page)&&page>0&&page<=1000000&&
    (pin===''||validId(pin))&&(source===''||sources.includes(source))&&
    (availability===''||states.includes(availability))&&(cause===''||causes.includes(cause))&&
    [longWait,byRole,desktop].every(b=>typeof b==='boolean'),'请检查队列筛选条件和页码');
  check(typeof q==='string'&&q.length<=120&&q.isWellFormed()&&!/[\x00-\x1f\x7f]/.test(q),'请检查搜索词，最多 120 个字符');
  return {page,q:q.trim().toLowerCase(),pin,source,availability,cause,longWait,byRole,desktop};
}

function metadata(j){
  const {id,agent,skill,pin,tag,attempts,priority,since,source}=j;
  return {id,agent,byRole:!!j.byRole,skill,pin,tag,desktop:!!j.desktop,priority,attempts,since,source,
    appId:j.appId??'',capability:j.capability??''};
}

function held(cause,reason,action){
  return {availability:'unavailable',cause,reason,action,options:[],
    summary:{total:0,ready:0,busy:0,unavailable:0,freeSlots:0}};
}

// Worker claims expire these rows before matching them. Observe the same
// boundaries here without running the sweep or changing any grant or job.
export function queueHold(p,j,now,actors){
  if((j.trialUntil!==null&&now>=j.trialUntil)||(j.scheduleUntil!==null&&now>=j.scheduleUntil)||
    (j.source==='app'&&(now>=j.createdAt+queueWindow||j.appExpires!==null&&now>=j.appExpires)))
    return held('expired','已到等待或授权期限，等待控制端清理','刷新任务核对最终状态，检查来源和等待期限');
  if(j.source==='app'&&(j.appExpires===null||j.appRevoked!==null||!j.allowed||j.owner!=='app:'+j.appId))
    return held('authority','原应用授权已失效','核对原应用的接入状态与授权范围');
  const reason=p.queuedBlock(j,actors);
  if(reason)return held('authority',reason,'核对原任务的来源和当前派单授权');
}

// Count one primary cause per job. For mixed scopes the detail still shows
// each Mac's own reason, eligible agents and shared slot limit.
function evaluate(snapshot,j,detail){
  const {summary,options}=assessRoute(snapshot,j,{detail,allowed:j.allowed?JSON.parse(j.allowed):null,department:j.department});
  if(!options.length)return held('scope','没有符合派单范围的设备','核对已接入设备和原任务的派单授权');
  const rank=o=>routeOrder.indexOf(o.cause);
  const best=options.reduce((a,b)=>rank(a)<=rank(b)?a:b);
  const {availability,cause}=best;
  const reason=availability==='ready'?'有可用位置，等待 Worker 领取':best.reason;
  const action=availability==='ready'?'若持续等待，请检查 Worker 领取状态、任务优先级和队列负载':best.action;
  const result={summary,availability,cause,reason,action};
  if(detail){
    if(!j.pin&&inPreferenceWindow(snapshot.now,j.since,snapshot.dispatch)){
      const preferred=preferredDevices(options,snapshot.nodes,snapshot.dispatch,j.node);
      for(const item of options)if(preferred.has(item.id))item.preferred=true;
    }
    options.sort((a,b)=>rank(a)-rank(b)||(a.id<b.id?-1:a.id>b.id?1:0));
    result.options=options;
  }
  return result;
}

export function queueInspection(p,id){
  check(validId(id),'请检查任务 ID');
  const j=queuedRecord(p).get(id);
  check(j,'任务不存在',404);
  check(j.status==='queued','任务已离开队列，请刷新后查看实际结果',409);
  const now=p.clock();
  const state=queueHold(p,j,now)??evaluate(dispatchSnapshot(p,now),j,true);
  // Only the staff inspection reads occupancy. A blocker may not match
  // the requested agent or be among the latest jobs. Never return the
  // occupant's job contents, owner or request number with this snapshot.
  const byNode=new Map();
  for(const option of state.options){
    option.occupants=[];
    if(option.active>0&&option.cause!=='scope')byNode.set(option.id,option.occupants);
  }
  if(byNode.size){
    const running=p.sql(`SELECT j.node,coalesce(a.agent,r.assignedAgent,
        CASE WHEN r.job IS NULL THEN j.agent END) agent,a.startedAt,q.desktop
      FROM jobs j LEFT JOIN job_attempts a ON a.jobId=j.id AND a.attempt=j.attempts
      LEFT JOIN routing r ON r.job=j.id LEFT JOIN requirements q ON q.job=j.id
      WHERE j.status='running' ORDER BY q.desktop DESC,a.startedAt,j.id`);
    for(const {node,agent,startedAt,desktop} of running.iterate())
      byNode.get(node)?.push({agent,startedAt,desktop:!!desktop});
  }
  return {now,...metadata(j),...state};
}

export function queueAssessment(p,now){
  const actors=new Map(),routes=new Map();
  let snapshot;
  return j=>{
    // Recheck each job's authority before consulting the shared route cache.
    // Reuse only within this read, including all scope and resource fields.
    let state=queueHold(p,j,now,actors);
    if(!state){
      const key=JSON.stringify([j.agent,j.byRole,j.pin,j.tag,j.skill,j.desktop,j.allowed,j.department,j.needsFiles,j.owner]);
      state=routes.get(key);
      if(!state){
        snapshot??=dispatchSnapshot(p,now);
        state=evaluate(snapshot,j,false);
        if(routes.size<4096)routes.set(key,state);
      }
    }
    return state;
  };
}

export function queueAnalysis(p,input){
  const {page,q,pin,source,availability,cause,longWait,byRole,desktop}=criteria(input);
  const now=p.clock(),cutoff=now-waitMs,offset=(page-1)*pageSize;
  const counts=countsFor(states),breakdown=countsFor(causes);
  const assess=queueAssessment(p,now),items=[];
  let total=0,oldestAt=null,longCount=0;
  const query=select(p)+" WHERE j.status='queued'"+(longWait?' AND j.updatedAt<?':'')+
    (pin?' AND j.pin=?':'')+(byRole?' AND r.job IS NOT NULL':'')+(desktop?' AND req.desktop=1':'')+
    ' ORDER BY j.updatedAt,j.rowid';
  const args=[];
  if(longWait)args.push(cutoff);
  if(pin)args.push(pin);
  for(const j of p.sql(query).iterate(...args)){
    if(source&&source!==j.source)continue;
    if(q&&![j.id,j.agent,j.pin,j.tag,j.skill,j.appId,j.capability].some(s=>s?.toLowerCase().includes(q)))continue;
    const state=assess(j);
    counts[state.availability]++;
    breakdown[state.cause]++;
    oldestAt??=j.since;
    if(j.since<cutoff)longCount++;
    if((availability&&availability!==state.availability)||(cause&&cause!==state.cause))continue;
    total++;
    if(total<=offset||items.length===pageSize)continue;
    const {options,...summary}=state;
    items.push({...metadata(j),...summary});
  }
  return {now,page,pageSize,total,thresholdSeconds:waitMs/1000,counts,causes:breakdown,oldestAt,longCount,items};
}
