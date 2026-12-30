import {check,validId,onlineMs} from './pool.mjs';
import {newerWorker,validWorkerVersion} from './worker-release.mjs';
import {deadline,receiptMs} from './operation-history.mjs';

const digest=x=>typeof x==='string'&&/^[0-9a-f]{64}$/.test(x);
export const workerArgs={version:validWorkerVersion,sha256:digest,
  applyDelegated:x=>x===undefined||x===true,requestFullAccess:x=>x===undefined||x===true,repair:x=>x===undefined||x===true,retryOf:x=>x===undefined||validId(x)};
const reasons=['source','platform','service','disabled','outbox','storage','activating'];
const limit=3;

// Never include an installer result, a local path or an arbitrary error string
// in inventory. The launch confirmation is consumed only on its own heartbeat.
export function workerCapability({machine,mock}){
  const u=machine?.workerUpdate;
  if(mock!==false||u?.protocol!==1||typeof u.enabled!=='boolean')return;
  return u.enabled&&u.reason===undefined?{protocol:1,enabled:true,...(u.delegated===true&&machine.managed===true?{delegated:true}:{}),...(u.repair===true?{repair:true}:{})}:
    {protocol:1,enabled:false,reason:reasons.includes(u.reason)?u.reason:'disabled'};
}

function problem(machine,{version,repair}){
  if(!machine?.workerUpdate)return '未上报升级能力，请先在本机安装支持远程升级的 Worker';
  if(!machine.workerUpdate.enabled)return '执行机尚未授权或不支持远程升级';
  if(repair){
    if(machine.workerVersion!==version||!machine.workerUpdate.repair)return '同版修复需要已验证的运行副本和同版签名包';
  }else if(!newerWorker(machine.workerVersion,version))return '目标必须高于当前 Worker 版本';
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
  if(args.applyDelegated)check(args.requestFullAccess&&newerWorker('1.0.0-rc.116',args.version),
    '自动应用需要明确选择管理权限和支持升级授权委托的版本',409);
  if(args.repair||args.retryOf)check(nodes.length===1,'请逐台确认修复或重新推送',409);
  check(approved(p,args),'Worker 升级包不可用或已变化，请重新检查发布版本',409);
  const selected=new Set(nodes);
  const found=new Map(p.nodes().filter(n=>selected.has(n.id)).map(n=>[n.id,n]));
  for(const id of nodes){
    const n=found.get(id);
    check(n?.online&&!n.mock&&!n.setupPending,id+' 请先上线并确认开通设备',409);
    if(args.requestFullAccess)check(n.machine?.managed,id+' 需先在执行机开启受限管理，才能申请管理权限',409);
    const error=problem({...n.machine,workerVersion:n.workerVersion,delivery:n.delivery},args);
    check(!error,id+' '+error,409);
    check(!n.delivery.blocked,id+' 回传队列阻塞，请先处理待补传结果',409);
  }
}

// This is a new, explicitly approved single-machine operation. Never
// reissue a command while the original installer can still be running.
// The enclosing submit transaction also owns review closure and the new batch.
export function checkWorkerRetry(p,node,args){
  const last=p.sql(`SELECT id,status,args,message FROM operations
    WHERE node=? AND kind='worker.update' ORDER BY rowid DESC LIMIT 1`).get(node);
  const previous=last&&JSON.parse(last.args);
  check(last?.id===args.retryOf&&!p.sql('SELECT 1 FROM upgrade_archive WHERE operation=?').get(last.id)&&
    (last.status==='failed'||(last.status==='review'&&last.message==='没有收到执行结果，请人工核查')),
    '原升级尚未超时、已处理或已有新记录，请刷新后核对',409);
  check(previous.version===args.version?previous.sha256===args.sha256:newerWorker(previous.version,args.version),
    '请核对原目标版本和签名包，不能重发已变更的同版包或降级',409);
  const n=p.nodes().find(n=>n.id===node);
  check(n?.online&&!n.active&&!n.delivery?.pending&&n.machine?.workerUpdate?.verifiedOperation!==last.id&&
    (last.status!=='review'||n.paused),'设备忙碌、暂停状态改变或已核验成功，请刷新后核对',409);
  return last.status;
}


// Deliver a time-limited request only after the exact signed activation has
// been verified. The controller never writes a local permission or decision.
export function offerWorkerAccess(p,body,m,reply){
  const report=body.machine?.workerUpdate,result=report?.result;
  if(!m.workerUpdate?.enabled||!m.managed||!validId(result?.id)||result.outcome!=='activated')return;
  const op=p.sql(`SELECT id,status,args,updatedAt,instance FROM operations
    WHERE node=? AND kind='worker.update' ORDER BY rowid DESC LIMIT 1`).get(body.id);
  if(!op||op.id!==result.id||op.status!=='done'||!op.instance||op.instance===body.instance)return;
  const {version,sha256,requestFullAccess,applyDelegated}=JSON.parse(op.args);
  if(!requestFullAccess||version!==result.version||version!==m.workerVersion||sha256!==result.sha256||
     p.sql('SELECT 1 FROM upgrade_archive WHERE operation=?').get(op.id))return;
  const expiresAt=op.updatedAt+86400000;
  const a=report.access,now=p.clock();
  if(now<op.updatedAt||now>=expiresAt)return;
  const known=a?.operation===op.id&&(['accepted','declined','pending'].includes(a.decision)||
    (applyDelegated&&['covered','applied'].includes(a.decision)));
  if(!known)reply.accessRequest={operation:op.id,version,expiresAt,...(applyDelegated?{applyDelegated:true}:{})};
  const access={operation:op.id,decision:known?a.decision:'sent',expiresAt};
  p.sql("UPDATE inventory SET machine=json_set(machine,'$.workerUpdate.access',json(?)) WHERE node=? AND instance=?")
    .run(JSON.stringify(access),body.id,body.instance);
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
  const error=problem(m,args);
  const bundle=!error&&approved(p,args);
  if(bundle)return bundle;
  p.sql("UPDATE operations SET status='cancelled',message=?,updatedAt=? WHERE id=?")
    .run(error||'Worker 升级包不可用或已变化，请重新核对发布版本',now,op.id);
  p.event('取消 Worker 升级',node+' · '+op.id);
  stopRollout(p,op.id,now);
}

// A progress message is diagnostic only. Never move the dispatch timestamp or
// expose a client-provided string, digest, instance ID or installer result.
function waiting(op,body,m,result,args){
  if(!op.instance||op.instance===body.instance)return '升级包已下发，等待新 Worker 实例上线并核验';
  if(!m.workerUpdate)return '新实例尚未上报 Worker 升级能力，等待核验';
  if(m.workerUpdate.reason==='activating')return '新 Worker 正在试运行，等待启动检查与升级回执';
  if(!validId(result?.id)||!['activated','rolledBack'].includes(result.outcome))
    return '已收到新实例心跳，等待本次 Worker 升级回执';
  if(result.id!==op.id)return '新实例回执与本次操作号不一致，等待匹配的升级回执';
  if(result.version!==args.version||result.sha256!==args.sha256)
    return '新实例回执的版本或升级包摘要不一致，等待核验';
  if(result.outcome==='rolledBack'){
    if(!newerWorker(m.workerVersion,args.version)&&!(args.repair===true&&m.workerVersion===args.version))return '收到回退报告，运行版本尚未核实';
    return;
  }
  if(m.workerVersion!==args.version)return '新实例的 Worker 运行版本与目标版本不一致，等待核验';
  if(!m.delivery||m.delivery.blocked||m.delivery.fault||m.delivery.pending)
    return '新 Worker 版本已匹配，等待结果补传队列恢复并清空';
}

// Only the authenticated current node can attest to its latest operation.
// A timeout stops the batch and pauses dispatch. Two consecutive heartbeats
// from the same replacement may settle that operation, never the pause or plan.
export function reconcileWorker(p,body,m,old){
  const op=p.sql(`SELECT id,kind,status,args,instance,createdAt,updatedAt,message FROM operations
    WHERE rowid=(SELECT rowid FROM operations WHERE node=? ORDER BY rowid DESC LIMIT 1)
      AND kind='worker.update' AND status IN ('running','review','failed')`).get(body.id);
  if(!op)return;
  const result=body.machine.workerUpdate?.result;
  const now=p.clock(),running=op.status==='running';
  if(running&&now>=deadline(op)){p.fleet.expire(now);return;}
  if(!running&&(!result||op.updatedAt-op.createdAt<receiptMs||op.updatedAt>now||
    p.sql('SELECT 1 FROM upgrade_archive WHERE operation=?').get(op.id)))return;
  const args=JSON.parse(op.args);
  const progress=waiting(op,body,m,result,args);
  if(progress){
    if(running&&op.message!==progress)
      p.sql('UPDATE operations SET message=? WHERE id=?').run(progress,op.id);
    return;
  }
  const done=result.outcome==='activated',version=args.version;
  if(!running){
    if(!done)return;
    const resolved=p.sql("SELECT 1 FROM operation_decisions WHERE operation=? AND verb='resolve'").get(op.id);
    if(op.status==='failed'){
      // Keep the administrator's decision and original status intact. Only
      // attest to this exact activation while fresh heartbeats still prove it.
      if(resolved&&op.message==='已人工核查，请手动恢复接单'){
        m.workerUpdate.verifiedOperation=op.id;
        p.sql("UPDATE inventory SET machine=json_set(machine,'$.workerUpdate.verifiedOperation',?) WHERE node=? AND instance=?")
          .run(op.id,body.id,body.instance);
      }
      return;
    }
    if(resolved||op.message!=='没有收到执行结果，请人工核查'||now-op.updatedAt>86400_000)return;
    // Cleared on every heartbeat, pause change and controller restart.
    if(old?.workerProof!==op.id||old.instance!==body.instance||now<=old.lastSeen||now-old.lastSeen>onlineMs){
      p.sql('UPDATE temp.maintenance_receipts SET workerProof=? WHERE node=?').run(op.id,body.id);
      return;
    }
    p.sql("UPDATE operations SET status='done',updatedAt=?,message=? WHERE id=?")
      .run(now,'原升级回执超时，后续连续两次核验 Worker '+version+' 与升级包一致。设备保持暂停，请核对后恢复接单。',op.id);
    p.event('Worker 升级后续核验通过',body.id+' · '+op.id);
    return;
  }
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
