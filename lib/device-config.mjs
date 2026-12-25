import {prepareStatus,observeStatus,diagnose,trackRuntime,reconcile} from './configuration-status.mjs';
import {randomUUID} from 'node:crypto';
import {batchRequest,saveBatch} from './operation-history.mjs';
import {check,validId} from './pool.mjs';
import {changeIssue,cleanReport,only,revisionId,validChange} from './device-settings.mjs';

// The general inventory, operation history, backups and operator accounts never
// receive the endpoint list, transport public key or sealed private payload.
export function prepareConfiguration(p){
  prepareStatus(p);
  p.db.exec('CREATE TEMP TABLE IF NOT EXISTS device_reports(node TEXT PRIMARY KEY, report TEXT NOT NULL);'+
    'CREATE TEMP TABLE IF NOT EXISTS configuration_writes(operation TEXT PRIMARY KEY, payload TEXT NOT NULL);'+
    'CREATE TEMP TRIGGER IF NOT EXISTS drop_device_report AFTER DELETE ON main.inventory BEGIN '+
    'DELETE FROM device_reports WHERE node=OLD.node; END;'+
    "CREATE TEMP TRIGGER IF NOT EXISTS expire_config_payload AFTER UPDATE OF status ON main.operations WHEN NEW.kind='config.apply' AND NEW.status<>'queued' BEGIN "+
    'DELETE FROM configuration_writes WHERE operation=NEW.id; END;');
  // Never reconstruct an interrupted configuration request from the public audit summary.
  p.sql("UPDATE operations SET status='cancelled',updatedAt=?,message='调度端已重启，请刷新配置并重新确认' WHERE kind='config.apply' AND status='queued'").run(p.clock());
}
export function observeConfiguration(p,body,m){
  const report=!p.demo&&body.mock===false&&cleanReport(body.machine?.configuration,m.managed);
  if(!p.demo&&body.mock===false)observeStatus(p,body,m,report);
  if(!report){p.sql('DELETE FROM device_reports WHERE node=?').run(body.id);return;}
  const value=JSON.stringify(report);
  p.sql('INSERT INTO device_reports VALUES(?,?) ON CONFLICT(node) DO UPDATE SET report=excluded.report WHERE report<>excluded.report').run(body.id,value);
}
export function reportFor(p,node){
  const row=p.sql('SELECT report FROM device_reports WHERE node=?').get(node);
  return row?JSON.parse(row.report):null;
}
const nodeList=nodes=>Array.isArray(nodes)&&nodes.length>0&&nodes.length<=50&&nodes.every(validId)&&new Set(nodes).size===nodes.length;
export function readConfiguration(p,body){
  check(only(body,['nodes'])&&nodeList(body.nodes),'请选择 1 至 50 台不同的设备');
  const state=new Map(p.nodes({readOnly:true}).map(n=>[n.id,n]));
  return {items:body.nodes.map(node=>{
    const configuration=reportFor(p,node);
    return {node,configuration,diagnostics:diagnose(p,state.get(node),configuration)};
  })};
}
export function reconcileConfiguration(p,user,body){
  check(!p.demo&&user?.role==='admin','仅正式环境管理员可核对配置',403);
  check(validId(body?.node),'请选择设备');
  return reconcile(p,user,body,reportFor(p,body.node));
}
export function submitConfiguration(p,user,body,key){
  check(!p.demo&&user?.role==='admin','仅正式环境管理员可更新配置',403);
  const {targets,change,requestId}=body;
  check(only(body,['targets','change','requestId'])&&validId(requestId)&&Array.isArray(targets)&&
    targets.every(t=>only(t,['node','revision','seal','diagnosisRevision'])&&revisionId(t.revision)&&
      (t.diagnosisRevision===undefined||revisionId(t.diagnosisRevision)))&&validChange(change),'请核对变更内容、目标设备及请求号');
  const nodes=targets.map(t=>t.node);
  check(nodeList(nodes),'请选择 1 至 50 台不同的设备');
  const kind='config.apply';
  const batch=batchRequest(p,user.id,{nodes,kind,args:{targets,change},requestId},key);
  if(batch.prior)return batch.prior;
  const state=new Map(p.nodes().map(n=>[n.id,n]));
  const urls=new Set();
  for(const target of targets){
    const {node,revision,seal}=target,n=state.get(node),report=reportFor(p,node);
    check(n?.online&&!n.mock&&!n.setupPending&&n.machine?.managed&&report,node+' 未上线、未确认或尚未启用管理',409);
    check(!n.machine.power?.pendingPower&&!n.delivery?.blocked&&!n.delivery?.fault,node+' 有电源计划或结果补传异常',409);
    check(!p.sql("SELECT 1 FROM operations WHERE node=? AND status IN ('pending','queued','running','review')").get(node),node+' 有未结束的运维操作',409);
    check(report.revision===revision,node+' 配置或授权已变化，请重新读取',409);
    if(target.diagnosisRevision){
      const current=diagnose(p,n,report);
      check(current?.complete&&current.revision===target.diagnosisRevision,node+' 核验目标已变化，请重新读取',409);
    }
    const issue=changeIssue(report,change,seal);
    check(!issue,node+' '+issue,409);
    if(change.keyAction==='rotate')urls.add(change.baseUrl||report.claw.providers.find(p=>p.id===change.id)?.baseUrl);
  }
  check(urls.size<=1,'不同请求地址不能共用一次密钥轮换');
  const fields=Object.keys(change).filter(k=>!['type','keyAction','id','model'].includes(k));
  if(change.model)fields.push(...(change.type==='runtime'?['model']:Object.keys(change.model).map(k=>'model.'+k)));
  const summary={type:change.type,fields,...(change.type==='provider'?{provider:change.id,keyAction:change.keyAction}:{})};
  const ids=[],batchId=randomUUID(),time=p.clock(),status='queued';
  for(const {node,revision,seal} of targets){
    const id=randomUUID();
    ids.push(id);
    p.sql('INSERT INTO operations(id,node,kind,args,status,actor,createdAt,updatedAt) VALUES(?,?,?,?,?,?,?,?)')
      .run(id,node,kind,JSON.stringify(summary),status,user.id,time,time);
    p.sql('INSERT INTO configuration_writes VALUES(?,?)').run(id,JSON.stringify({revision,change,seal}));
    trackRuntime(p,state.get(node),reportFor(p,node),change,user.id,id);
    p.event('提交配置变更',user.id+' · '+node+' · '+change.type+' · '+id);
  }
  saveBatch(p,batch,user.id,batchId,status,ids);
  return {ids,status,batchId};
}
export function configurationPayload(p,op,node){
  const row=p.sql('SELECT payload FROM configuration_writes WHERE operation=?').get(op.id);
  const report=reportFor(p,node);
  const params=row&&JSON.parse(row.payload);
  if(params&&report?.revision===params.revision&&!changeIssue(report,params.change,params.seal))return params;
  p.sql("UPDATE operations SET status='cancelled',message='设备配置或授权已变化，请重新读取并确认',updatedAt=? WHERE id=?")
    .run(p.clock(),op.id);
  p.event('取消过期配置变更',node+' · '+op.id);
}

// Fleet summary intentionally omits addresses, credentials, setting values and device receipts.
export function verificationOverview(p,body){
  check(only(body,['nodes'])&&nodeList(body.nodes),'请选择 1 至 50 台不同的设备');
  const all=new Map(p.nodes({readOnly:true}).map(n=>[n.id,n]));
  return {items:body.nodes.map(node=>{
    const n=all.get(node),d=diagnose(p,n,reportFor(p,node));
    const issues=[];
    if(!n?.online)issues.push('设备离线');
    else if(!d?.fresh)issues.push('运行报告缺失或已过期');
    else{
      if(!d.gateway)issues.push('Gateway 健康异常');
      if(d.blocked)issues.push('结果补传异常');
      if(n.setupPending)issues.push('待确认接单设置');
      else if(!n.reportedAgents?.length)issues.push('没有可派单的智能体');
      else if(!n.agents?.length)issues.push('当前策略下没有接单智能体');
      const mismatch=d.rows.filter(r=>['pending','drift','blocked'].includes(r.status));
      if(mismatch.length)issues.push(mismatch.length+' 项差异');
      if(d.rows.some(r=>['failed','cancelled','review','rejected'].includes(r.status)))issues.push('配置变更未完成');
      if(n.cap!=null&&n.slotCeiling!=null&&n.cap>n.slotCeiling)issues.push('并发目标超过本机上限');
    }
    const waiting=d?.rows.some(r=>['queued','running','received'].includes(r.status));
    const state=!n?.online?'offline':issues.length?'attention':waiting?'waiting':
      !d?.complete||!d.workerEvidence?'partial':'observed';
    return {node,state,issues,checkedAt:n?.machine?.checkedAt??null,
      lastChange:d?.history[0]?.seenAt??null,exceptions:d?.rows.filter(r=>r.status==='except').length??0};
  })};
}
