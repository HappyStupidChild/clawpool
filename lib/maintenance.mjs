import {createHash} from 'node:crypto';
import {check,validId} from './pool.mjs';
import {setIntake} from './batch.mjs';
import {maintenanceImpact} from './maintenance-impact.mjs';

function selection(user,body,pause){
  check(user?.role==='admin'||user?.role==='operator','当前角色无权检查设备维护状态',403);
  const {ids}=body;
  check(Array.isArray(ids)&&ids.length>=1&&ids.length<=50&&ids.every(validId)&&
    new Set(ids).size===ids.length,'请选择 1 至 50 台不同的设备');
  const keys=pause?['ids','confirmation','confirm']:['ids'];
  check(Object.keys(body).every(k=>keys.includes(k)),'请只提交所选设备和必要的确认信息');
  if(pause)check(body.confirm===true && typeof body.confirmation==='string' &&
    /^[a-f0-9]{64}$/.test(body.confirmation),'请先检查影响范围并明确确认暂停接单');
  return [...ids].sort();
}

// Drained only describes ClawPool work. It does not attest to the state of
// unrelated processes, the desktop, a third-party caller or a future request.
function progress(n,row,ops,busyAtHeartbeat){
  if(!row.online)return ['offline','设备离线或心跳时间异常，恢复连接后再检查'];
  if(row.review)return ['review','请先核查执行结果或运维记录'];
  if(ops.length||n.maintenance)return ['review',ops.some(x=>x.status==='pending')?'有运维请求待审批，请核对运维记录':
    '运维进行中或关机、重启仍待核实，请核对运维记录'];
  if(!row.paused)return ['needsPause',n.ready?'仍可接收新任务，暂停后再检查':'设备暂未就绪，需先暂停接单再检查排空状态'];
  if(row.active||row.workerRunning)return ['running','等待调度器和 Worker 的在途任务结束'];
  if(!n.machine)return ['unknown','缺少设备清单，请更新 Worker 并重新上报'];
  if(row.workerRunning===null)return ['waiting','等待暂停后收到新的 Worker 心跳'];
  if(row.pending===null)return ['unknown','未上报结果回传状态，请检查 Worker 和本地补传队列'];
  if(n.delivery.fault)return ['delivery','回传异常，请保留本地队列并核对存储、权限和回执'];
  if(n.delivery.blocked||row.pending)return ['delivery','等待结果回传完成和队列恢复'];
  if(busyAtHeartbeat)return ['waiting','最后一个在途任务刚结束，等待 Worker 再次上报'];
  return ['drained','本平台的在途任务与待回传结果已清空'];
}

function snapshot(pool,user,ids){
  const now=pool.clock(),all=pool.nodes({now,readOnly:true});
  const byId=new Map(all.map(n=>[n.id,n]));
  const receipt=pool.sql(`SELECT r.running,r.seenAt,r.generation,r.busyAtHeartbeat,i.fingerprint,i.instance
    FROM nodes n LEFT JOIN inventory i ON n.id=i.node LEFT JOIN temp.maintenance_receipts r ON r.node=n.id WHERE n.id=?`);
  const work=pool.sql(`SELECT id,attempts,status FROM jobs WHERE node=? AND status IN ('running','review') ORDER BY id`);
  const operations=pool.sql(`SELECT id,status FROM operations WHERE node=? AND
    (status IN ('pending','queued','running','review') OR
    (kind IN ('power.shutdown','power.restart') AND status IN ('done','failed') AND updatedAt>?)) ORDER BY id`);
  const signature=createHash('sha256').update(JSON.stringify([user.id,user.role,user.revision,ids]));
  const summary={total:ids.length,paused:0,drained:0,running:0,review:0,pending:0};
  let conflict=false;
  const nodes=ids.map(id=>{
    const n=byId.get(id);
    check(n,'未找到所选设备，请刷新列表后重新选择',404);
    const {name,paused,active,lastSeen}=n;
    const online=n.online;
    const proof=receipt.get(id);
    const recent=online&&proof?.seenAt===lastSeen;
    const workerRunning=recent?proof.running:null;
    const pending=recent?n.delivery?.pending??null:null;
    const jobs=work.all(id),ops=operations.all(id,now-180_000);
    const review=jobs.filter(j=>j.status==='review').length+ops.filter(o=>o.status==='review').length;
    const row={id,name,paused,online,active,workerRunning,pending,review,lastSeen};
    const [phase,reason]=progress(n,row,ops,proof?.busyAtHeartbeat);
    if(!paused&&(n.maintenance||ops.length))conflict=true;
    summary.paused+=+paused;
    summary.drained+=+(phase==='drained');
    summary.running+=active;
    summary.review+=review;
    summary.pending+=pending??0;
    // Ignore changing telemetry and heartbeat time. Bind the check to the
    // actual instance, intake generation, and job/operation IDs, not counts.
    signature.update(JSON.stringify([id,name,paused,online,active,workerRunning,pending,phase,
      proof?.fingerprint,proof?.instance,proof?.generation,jobs,ops]));
    return {...row,phase,reason};
  });
  const {summary:counts,items,revision,restricted}=maintenanceImpact(pool,all,new Set(ids),user);
  const confirmation=conflict||summary.paused===ids.length?null:signature.update(revision).digest('hex');
  return {now,demo:pool.demo,ids,confirmation,summary,nodes,impact:{summary:counts,items,restricted}};
}

export function checkMaintenance(pool,user,body,pause=false){
  const ids=selection(user,body,pause);
  if(!pause)return snapshot(pool,user,ids);
  return pool.transaction(()=>{
    const {confirmation}=snapshot(pool,user,ids);
    check(confirmation&&confirmation===body.confirmation,'设备状态或受影响的任务已变化，请重新检查后确认',409);
    return setIntake(pool,pool.access,user,{ids,paused:true});
  });
}
