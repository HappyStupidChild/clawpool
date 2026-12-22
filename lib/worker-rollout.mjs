import {check,validId} from './pool.mjs';
import {newerWorker,validWorkerVersion} from './worker-release.mjs';
import {deadline} from './operation-history.mjs';

const digest=x=>typeof x==='string'&&/^[0-9a-f]{64}$/.test(x);
export const workerArgs={version:validWorkerVersion,sha256:digest};
const reasons=['source','platform','service','disabled','outbox','storage','activating'];
const limit=3;

// Never include an installer result, a local path or an arbitrary error string
// in inventory. The launch confirmation is consumed only on its own heartbeat.
export function workerCapability({machine,mock}){
  const u=machine?.workerUpdate;
  if(mock!==false||u?.protocol!==1||typeof u.enabled!=='boolean')return;
  return u.enabled&&u.reason===undefined?{protocol:1,enabled:true}:
    {protocol:1,enabled:false,reason:reasons.includes(u.reason)?u.reason:'disabled'};
}

function problem(machine,version){
  if(!machine?.workerUpdate)return '未上报升级能力，请先在本机安装支持远程升级的 Worker';
  if(!machine.workerUpdate.enabled)return '执行机尚未授权或不支持远程升级';
  if(!newerWorker(machine.workerVersion,version))return '目标必须高于当前 Worker 版本';
  if(!machine.delivery||machine.delivery.fault)return '未启用结果补传或本地回传队列异常';
  if(machine.power?.pendingPower)return '有待执行的电源计划';
}

// Only the controller's authenticated, cached artifact may be offered. A
// user's digest is a precondition on this choice, never a download location.
function approved(p,{version,sha256}){
  const current=p.workerReleases?.current();
  if(p.demo||current?.version!==version||current.sha256!==sha256)return;
  const bundle=p.workerReleases.get(version,sha256);
  if(bundle?.version===version&&bundle.sha256===sha256)return bundle;
}

export function validateRollout(p,nodes,args){
  check(approved(p,args),'Worker 升级包不可用或已变化，请重新检查发布版本',409);
  const selected=new Set(nodes);
  const found=new Map(p.nodes().filter(n=>selected.has(n.id)).map(n=>[n.id,n]));
  for(const id of nodes){
    const n=found.get(id);
    check(n?.online&&!n.mock&&!n.setupPending,id+' 请先上线并确认开通设备',409);
    const error=problem({...n.machine,workerVersion:n.workerVersion,delivery:n.delivery},args.version);
    check(!error,id+' '+error,409);
    check(!n.delivery.blocked,id+' 回传队列阻塞，请先处理待补传结果',409);
  }
}

// Only the first selected node drains initially. After its new instance is
// verified fill a bounded window across batches. Waiting machines continue
// serving jobs. Both dispatch and job claims evaluate this same SQLite view.
export function rolloutWindow(p){
  const window=new Set();
  const active=p.sql("SELECT count(*) n FROM operations WHERE kind='worker.update' AND status='running'").get().n;
  if(active>=limit)return window;
  const waiting=p.sql(`SELECT o.id,o.node FROM operations o
    JOIN operation_members m ON m.operation=o.id
    JOIN operation_members lead ON lead.batchId=m.batchId AND lead.ordinal=0
    JOIN operations first ON first.id=lead.operation
    WHERE o.kind='worker.update' AND o.status='queued'
      AND (m.ordinal=0 OR first.status='done')
    ORDER BY o.rowid LIMIT ?`).all(limit-active);
  for(const row of waiting)window.add(row.node);
  return window;
}

export function stopRollout(p,id,now){
  const rows=p.sql(`UPDATE operations SET status='cancelled',updatedAt=?,
    message='同批升级已中止，未下发此设备，请核对批次后重新提交'
    WHERE kind='worker.update' AND status='queued' AND id IN (
      SELECT m.operation FROM operation_members m
      JOIN operation_members origin ON m.batchId=origin.batchId WHERE origin.operation=?
    ) RETURNING node,id`).all(now,id);
  for(const row of rows)p.event('中止同批 Worker 升级',row.node+' · '+row.id);
}

export function rolloutBundle(p,op,node,m,now){
  if(!rolloutWindow(p).has(node))return;
  const args=JSON.parse(op.args);
  const error=problem(m,args.version);
  const bundle=!error&&approved(p,args);
  if(bundle)return bundle;
  p.sql("UPDATE operations SET status='cancelled',message=?,updatedAt=? WHERE id=?")
    .run(error||'Worker 升级包不可用或已变化，请重新核对发布版本',now,op.id);
  p.event('取消 Worker 升级',node+' · '+op.id);
  stopRollout(p,op.id,now);
}

// The old process cannot prove its replacement is live. Match the authenticated
// node, a new instance, the exact operation, the pinned artifact and the running
// release. Keep a timed out/restored or manually resolved operation closed.
export function reconcileWorker(p,body,m){
  const result=body.machine.workerUpdate?.result;
  if(!m.workerUpdate||!validId(result?.id)||!['activated','rolledBack'].includes(result.outcome))return;
  const op=p.sql(`SELECT kind,status,args,instance,updatedAt FROM operations
    WHERE node=? AND id=? AND kind='worker.update' AND status='running'`).get(body.id,result.id);
  if(!op||!op.instance||op.instance===body.instance)return;
  const {version,sha256}=JSON.parse(op.args);
  if(result.version!==version||result.sha256!==sha256)return;
  const now=p.clock();
  if(now>=deadline(op)){p.fleet.expire(now);return;}
  const done=result.outcome==='activated';
  if(done ? m.workerVersion!==version||!m.delivery||m.delivery.blocked||m.delivery.pending :
    !newerWorker(m.workerVersion,version))return;
  const message=done?'新实例已上线，Worker '+version+' 版本与升级包核验通过':
    '升级失败，已回退至 Worker '+m.workerVersion+'，请核对后恢复接单';
  p.sql('UPDATE operations SET status=?,updatedAt=?,message=? WHERE id=?')
    .run(done?'done':'failed',now,message,result.id);
  if(!done){
    p.sql('UPDATE nodes SET paused=1 WHERE id=?').run(body.id);
    stopRollout(p,result.id,now);
  }
  p.event(done?'Worker 升级核验通过':'Worker 升级回退，已暂停',body.id+' · '+result.id);
}
