import {check} from './pool.mjs';
import {availableAgent,availability,desktopLocks,inPreferenceWindow,preferredDevices} from './routing.mjs';
import {dispatchLimits} from './resource-policy.mjs';
import {snapshotHealth} from './monitoring.mjs';
import {queueHold,queuedRecord,waitMs} from './queue-analysis.mjs';

const pageSize=25;
export function attention(p){
  const now=p.clock();
  const queue=p.sql("SELECT count(*) total,min(updatedAt) oldestAt FROM jobs WHERE status='queued' AND updatedAt<?").get(now-waitMs);
  const operations=p.sql("SELECT count(*) total,min(createdAt) oldestAt FROM operations WHERE status='pending'").get();
  return {queue:{...queue,thresholdSeconds:waitMs/1000},operations,backup:{...snapshotHealth(p),
    ...(p.snapshotSchedule?{schedule:p.snapshotSchedule}:{})}};
}

// Cursor values describe the saved position, even if an old job has since been
// claimed. updatedAt measures this wait, excluding approval time and earlier runs.
export function waiting(p,apps,params){
  check([...params.keys()].every(k=>k==='after')&&params.getAll('after').length<=1,'排队游标无效');
  const now=p.clock(),values=[now-waitMs];
  if(params.has('after')){
    const match=/^(\d{1,16})\.(\d{1,16})$/.exec(params.get('after'));
    check(match&&Number.isSafeInteger(+match[1])&&Number.isSafeInteger(+match[2])&&+match[2]>0,'排队游标无效');
    values.push(+match[1],+match[2]);
  }
  const rows=p.sql(`SELECT jobs.rowid AS seq,id,agent,pin,tag,attempts,updatedAt,status,skill,desktop,
    routing.job IS NOT NULL byRole FROM jobs LEFT JOIN routing ON routing.job=jobs.id
    LEFT JOIN requirements ON requirements.job=jobs.id
    WHERE status='queued' AND updatedAt<? `+(values.length>1?' AND (updatedAt,jobs.rowid)>(?,?)':'')+
    ' ORDER BY updatedAt,jobs.rowid LIMIT ?').all(...values,pageSize+1);
  const more=rows.length>pageSize;
  if(more)rows.pop();
  const last=rows.at(-1);
  const jobs=rows.map(({seq,byRole,desktop,...j})=>({...j,byRole:!!byRole,desktop:!!desktop}));
  apps.annotate(jobs,p.nodes({now,readOnly:true}));
  return {now,thresholdSeconds:waitMs/1000,jobs,nextAfter:more?last.updatedAt+'.'+last.seq:null};
}

// Staff views share a read-only roster, including registered Workers that
// have not sent their first heartbeat. Never add these details to app APIs.
export function queueRoute(p,nodes,now){
  const byId=new Map(nodes.map(n=>[n.id,n]));
  const locks=desktopLocks(p),actors=new Map(),quota=p.modelLimits?.blocker(now);
  function forStaff(candidates,j){
    if(candidates.length && candidates.every(n=>!n.online)){
      const first=candidates.find(n=>!n.unregistered);
      if(!first)return {availability:'unavailable',reason:'设备未登记'};
      if(first.awaitingHeartbeat)return {availability:'unavailable',reason:'已登记，等待首次心跳'};
    }
    const state=availability(candidates,locks,j,null,null,quota);
    if(state.availability!=='unavailable')return state;
    const eligible=candidates.filter(n=>n.online && !n.paused && !n.maintenance && (!j.tag||n.tags.includes(j.tag)));
    if(eligible.length && eligible.every(n=>n.delivery?.blocked)){
      state.reason=eligible.some(n=>n.delivery.fault)
        ?'执行机回传队列异常，请检查本地存储、身份和调度器版本'
        :'执行机正在补传结果，确认后将恢复接单';
    }
    return state;
  }
  return (j,detail=false)=>{
    const blocked=queueHold(p,j,now,actors);
    if(blocked)return {availability:'unavailable',reason:blocked.reason,options:[]};
    const ids=j.allowed?new Set(JSON.parse(j.allowed)):j.pin?[j.pin]:p.enabled??byId.keys();
    const candidates=[];
    for(const id of ids){
      if(j.pin && j.pin!==id)continue;
      const n=byId.get(id),registered=p.enabled?p.enabled.has(id):!!n;
      if(j.department && (!registered || n?.department!==j.department))continue;
      // A restored policy record does not establish a current machine binding.
      const reported=n && !(n.lastSeen===0 && n.paused && !n.machine);
      candidates.push(registered && reported?n:{
        id,active:0,slots:0,online:false,unregistered:!registered,awaitingHeartbeat:registered
      });
    }
    const report=forStaff(candidates,j);
    if(!detail)return report;
    const options=candidates.map(n=>{
      const state=forStaff([n],j);
      const choice=state.availability==='ready'?availableAgent(n,j,null,quota):null;
      return {id:n.id,name:n.name||'',...state,candidate:choice?.id??null,active:n.active,slots:n.slots};
    });
    const rank={ready:0,busy:1,unavailable:2};
    const dispatch=dispatchLimits(p);
    if(!j.pin&&inPreferenceWindow(now,j.since,dispatch)){
      const preferred=preferredDevices(options,byId,dispatch,j.node);
      for(const item of options)if(preferred.has(item.id))item.preferred=true;
    }
    options.sort((a,b)=>rank[a.availability]-rank[b.availability]);
    return {...report,options};
  };
}

export function diagnose(p,id){
  const j=queuedRecord(p).get(id);
  check(j,'任务不存在',404);
  check(j.status==='queued','任务已离开队列，请刷新查看执行结果',409);
  const summary={id:j.id,agent:j.agent,byRole:!!j.byRole,skill:j.skill,pin:j.pin,tag:j.tag,desktop:!!j.desktop,
    since:j.since,now:p.clock()};
  const inspect=queueRoute(p,p.nodes({now:summary.now,readOnly:true}),summary.now);
  return {...summary,...inspect(j,true)};
}
