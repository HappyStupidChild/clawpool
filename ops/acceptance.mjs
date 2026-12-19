#!/usr/bin/env node
// Local read-only preflight. Never print raw state, user names, remote IDs, errors, or credentials.
import { get as httpGet } from 'node:http';
import { get as httpsGet } from 'node:https';
import { parseArgs } from 'node:util';

const slug=x=>typeof x==='string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(x);
const count=x=>Number.isSafeInteger(x) && x>=0;
class Fault extends Error {}
function check(ok,msg) { if (!ok) throw new Fault(msg); }
const usage='node --env-file=ops/server.env ops/acceptance.mjs [--nodes mini-01,mini-02] [--agent main | --all-agents] [--require-attempts] [--require-outbox] [--require-power-status] [--require-blueprints] [--hours 24] [--url http://127.0.0.1:4310] [--json]';

function checkSelection(agent,allAgents) {
  check(!allAgents || agent===undefined,'--agent 和 --all-agents 不能同时使用');
}

function settings(args,env) {
  const str={type:'string'};
  const {values:v}=parseArgs({args,options:{
    nodes:str, agent:str, hours:str, url:str, json:{type:'boolean'}, help:{type:'boolean'},
    'all-agents':{type:'boolean'},'require-attempts':{type:'boolean'},'require-outbox':{type:'boolean'},
    'require-power-status':{type:'boolean'},'require-blueprints':{type:'boolean'}
  }});
  if (v.help) return v;
  checkSelection(v.agent,v['all-agents']);
  const url=v.url??env.ACCEPTANCE_URL??'http://127.0.0.1:4310';
  const m=/^(https?):\/\/(127\.0\.0\.1|localhost|\[::1\]):([1-9]\d{0,4})\/?$/.exec(url);
  check(m && Number(m[3])<=65535,'仅接受带端口的本机回环根地址');
  const token=env.ACCEPTANCE_TOKEN??env.ADMIN_TOKEN;
  check(/^[A-Za-z0-9_-]{32,256}$/.test(token??''),'需配置有效的 ACCEPTANCE_TOKEN 或 ADMIN_TOKEN');
  const nodes=v.nodes?.split(',').map(id=>id.trim());
  check(!nodes || (nodes.every(slug) && new Set(nodes).size===nodes.length),'请使用逗号分隔不重复的节点 ID');
  check(v.agent===undefined || slug(v.agent),'目标 Agent ID 不合法');
  const hours=v.hours??'24';
  check(/^[1-9]\d{0,3}$/.test(hours) && Number(hours)<=8760,'检查时段应为 1 至 8760 小时');
  return {nodes,agent:v.agent,hours:Number(hours),json:v.json,token,https:m[1]==='https',
    allAgents:v['all-agents'],requireAttempts:v['require-attempts'],requireOutbox:v['require-outbox'],
    requirePowerStatus:v['require-power-status'],requireBlueprints:v['require-blueprints'],
    host:m[2]==='[::1]'?'::1':'127.0.0.1',port:Number(m[3]),localhost:m[2]==='localhost'};
}

// No DNS lookups, global proxy agent, redirects, mutation APIs or task body retrieval.
function readState(opts,authenticated) {
  return new Promise((resolve,reject)=>{
    const get=opts.https?httpsGet:httpGet;
    const req=get({
      hostname:opts.host,port:opts.port,path:'/api/state',agent:false,
      signal:AbortSignal.timeout(10_000),
      ...(opts.https?{rejectUnauthorized:true,...(opts.localhost?{servername:'localhost'}:{})}:{}),
      headers:authenticated?{authorization:'Bearer '+opts.token}:{}
    },res=>{
      res.on('error',reject);
      if (!authenticated || res.statusCode!==200) {
        const status=res.statusCode;
        res.destroy();
        if (!authenticated && status===401) return resolve();
        return reject(new Fault(!authenticated && status===200?'拒绝未启用身份验证的控制端或演示环境':
          status===401||status===403?'控制端拒绝凭据':'未获得预期响应，检查本机服务与端口'));
      }
      const parts=[];
      let size=0;
      res.on('data',b=>{
        size+=b.length;
        if (size>64*1024*1024) return res.destroy(new Fault('状态数据超过 64 MiB，请人工核对'));
        parts.push(b);
      });
      res.on('end',()=>{
        try { resolve(JSON.parse(Buffer.concat(parts).toString())); }
        catch { reject(new Fault('状态响应格式无效')); }
      });
    });
    req.on('error',reject);
  });
}

// The scope is always the entire fleet. A target may be both different and unavailable.
function blueprintCounts(summary) {
  if (summary===undefined) return null;
  const {assigned,drift,unavailable}=summary??{};
  check([assigned,drift,unavailable].every(count) && drift<=assigned && unavailable<=assigned,
    '全群岗位方案汇总格式无效');
  return {assigned,drift,unavailable};
}

// A missing delivery report can mean an older Worker or disabled persistence.
// Never infer queue status from Agent success or from raw machine metadata.
function outboxStatus(delivery) {
  if (delivery===undefined) return null;
  const {pending,oldestAt,expired,blocked,fault}=delivery??{};
  check(count(pending) && pending<=256 && count(expired) &&
    (pending?count(oldestAt):oldestAt===null) &&
    typeof blocked==='boolean' && typeof fault==='boolean','执行机回传队列状态格式无效');
  return {pending,blocked,fault,expired};
}

export function evaluate(state,{nodes,agent,hours=24,allAgents=false,requireAttempts=false,requireOutbox=false,requirePowerStatus=false,requireBlueprints=false}={}) {
  checkSelection(agent,allAgents);
  check(state?.demo===false,'拒绝演示或无法识别的控制端');
  check(['admin','operator'].includes(state.user?.role),'请使用管理员或操作员身份，其他角色看不到完整验收数据');
  check(!requirePowerStatus || state.user.role==='admin','--require-power-status 需要管理员身份');
  check(Number.isSafeInteger(state.now) && Math.abs(Date.now()-state.now)<300_000 &&
    ['nodes','jobs','events','commands','workflows'].every(k=>Array.isArray(state[k])) &&
    state.nodes.every(n=>slug(n.id)) && state.counts && count(state.counts.review??0),
    '响应字段不完整或控制端时间偏差超过五分钟');
  const age=hours*3600_000;
  const recent=at=>Number.isSafeInteger(at) && at<=state.now && at>=state.now-age;
  const evidence=state.evidence;
  if (evidence!==undefined) check(Array.isArray(evidence?.successes) &&
    ['operations','workflows','approvals'].every(k=>count(evidence.review?.[k])) &&
    (evidence.lastBackup===null || Number.isSafeInteger(evidence.lastBackup?.at)), '验收证据格式不完整');
  const blockers=[], warnings=[];
  // Older controllers can prove terminal status but cannot prove which attempts ran.
  if (requireAttempts) {
    const traced=evidence?.tracedSuccesses;
    if (traced===undefined) blockers.push('控制端未提供成功执行轨迹汇总，请检查控制端版本');
    else check(Array.isArray(traced) && traced.every(t=>slug(t?.node) && slug(t.agent) && count(t.updatedAt)),
      '成功执行轨迹汇总格式无效');
  }
  const successes=requireAttempts?(evidence?.tracedSuccesses??[]):
    evidence?.successes??state.jobs.filter(j=>j.status==='succeeded' && j.attempts>0);
  const latestByNode=new Map();
  for (const j of successes) {
    // Older controllers return jobs rather than grouped evidence. In a role
    // dispatch the role name is not proof that an agent of that name ran.
    const actual=!requireAttempts && j.byRole?j.assignedAgent:j.agent;
    if (!recent(j.updatedAt) || !slug(actual) || !slug(j.node)) continue;
    const key=j.node+':'+actual;
    latestByNode.set(key,Math.max(latestByNode.get(key)??0,j.updatedAt));
  }
  if (!evidence) warnings.push('当前版本只能检查近期任务、事件和流程列表，请额外核实历史记录');
  const blueprintSummary=blueprintCounts(state.blueprintSummary);
  const notices=requireBlueprints?blockers:warnings;
  if (requireBlueprints && !blueprintSummary) blockers.push('控制端未提供全群岗位方案汇总，请检查控制端版本');
  else if (requireBlueprints && !blueprintSummary.assigned) blockers.push('全群尚未关联任何岗位方案');
  if (blueprintSummary?.drift) notices.push('全群岗位方案存在配置偏差，请在「节点管理」的「岗位方案」中核对差异');
  if (blueprintSummary?.unavailable) notices.push('全群部分关联目标暂不可应用岗位方案，请核对设备、智能体授权和技能状态');
  const selected=nodes??state.nodes.map(n=>n.id);
  if (!selected.length) blockers.push('没有可验收的节点');
  if (state.nodes.some(n=>n.mock!==false)) blockers.push('检测到模拟节点或来源未标明的节点');
  const rows=selected.map(id=>{
    const n=state.nodes.find(n=>n.id===id);
    if (!n) return {id,issues:['没有找到该节点'],...(requireOutbox?{outbox:null}:{})};
    const issues=[];
    const test=(pass,reason)=>{if (!pass) issues.push(reason);};
    test(n.mock===false,'非真实节点或来源未知');
    test(n.online===true,'离线');
    test(n.machine?.gateway===true,'Gateway 未确认可用');
    test(n.ready===true && n.machine?.ready===true,'尚未就绪');
    test(n.paused===false,'已暂停或暂停状态未知');
    test(n.maintenance===false,'运维锁定或运维状态未知');
    test(count(n.slots) && n.slots>0 && count(n.active),'并发配置异常');
    const outbox=requireOutbox?outboxStatus(n.delivery):null;
    if (requireOutbox) {
      test(outbox,'未上报本地回传队列，请核对版本及是否启用');
      if (outbox) {
        if (outbox.fault) issues.push('回传队列故障，请保留原文件并核查');
        else test(!outbox.blocked,'回传队列阻塞，暂不可接单');
        test(!outbox.pending,'仍有未确认的执行结果');
      }
    }
    const installed=new Set(n.machine?.agents?.map(entry=>entry.id));
    const usable=[...new Set(n.agents?.filter(a=>slug(a) && (!agent || a===agent) && installed.has(a)))];
    test(usable.length>0,'目标 Agent 未安装或不在有效授权中');
    const times=n.mock===false?usable.map(a=>latestByNode.get(id+':'+a)).filter(Boolean):[];
    const latest=Math.max(0,...times);
    const proof=requireAttempts?'成功执行轨迹':'成功执行记录';
    if (allAgents) test(times.length===usable.length,'窗口内部分有效 Agent 缺少'+proof);
    else test(latest>0,'窗口内缺少可用 Agent 的'+proof);
    const power=n.machine?.power;
    const powerStatusKnown=['on','off'].includes(power?.fileVault) && typeof power?.autoRestart==='boolean';
    if (requirePowerStatus) test(powerStatusKnown,'FileVault 或来电自启状态未明确上报');
    const remote=state.user.role!=='admin'?'角色不可见':n.remoteId?'已登记':'未登记';
    return {id,issues,latestSuccess:latest?new Date(latest).toISOString():null,
      ...(allAgents?{agentsPassed:times.length,agentsRequired:usable.length}:{}),
      ...(requireOutbox?{outbox}:{}),
      ...(requirePowerStatus?{powerStatusKnown}:{}),
      nodeConfigBackups:Array.isArray(n.machine?.backups)?n.machine.backups.length:null,slots:count(n.slots)?n.slots:null,
      busy:count(n.active)&&n.active>=n.slots,rustDesk:remote};
  });
  if (rows.some(r=>r.busy)) warnings.push('部分节点当前已满载，不代表节点故障');
  if (rows.some(r=>r.outbox?.expired)) warnings.push('部分目标节点曾清理过期的待回传结果，请核对执行轨迹和外部业务记录');
  if (rows.some(r=>!r.nodeConfigBackups)) warnings.push('部分目标节点未发现本机 OpenClaw 配置备份，请核查独立备份');
  const review={jobs:state.counts.review??0,
    operations:evidence?.review.operations??state.commands.filter(c=>c.status==='review').length,
    workflows:evidence?.review.workflows??state.workflows.filter(w=>w.status==='review').length,
    approvals:evidence?.review.approvals??state.commands.filter(c=>c.status==='pending').length};
  if (review.jobs+review.operations+review.workflows) blockers.push('控制端存在待核查记录');
  if (review.approvals) warnings.push('有待审批的运维申请或应用任务，请评估是否影响上线');
  const last=evidence?evidence.lastBackup:state.events.find(e=>['备份完成','备份失败','灾备恢复'].includes(e.kind));
  const snapshot=last?.kind==='备份完成'?(recent(last.at)?'近期成功':'成功记录已过期'):
    last?.kind==='备份失败'?'最近一次失败':last?.kind==='灾备恢复'?'恢复后尚无成功记录':'未发现快照记录';
  if (snapshot!=='近期成功') blockers.push('缺少近期控制端备份成功证据');
  const manual=[
    '按节点核对实际模型、输出正确性与数据权限，成功状态来自 Worker 上报。',
    '混合网络需分别验证同网与异地执行机的 HTTPS、重连、任务交接和管理面隔离。',
    '混合负载需验证桌面独占、浏览器账号隔离、后台并发以及本地和云端模型路由。',
    'RustDesk 仅检查绑定标记，需另行确认目标设备身份、授权、实际连通性及审计。',
    '另行核对机外备份、密钥托管和隔离恢复演练。检查更早的待核查及审批记录。'
  ];
  if (requireAttempts) manual.push('成功执行轨迹仅证明控制端记录了成功结果。请逐台核对 Worker 版本，确认是否全部升级。');
  if (requireOutbox) manual.push('回传队列仅核对当前心跳，请在隔离环境验证断网与执行机重启后的结果补传和去重。');
  if (requirePowerStatus) manual.push('电源与 FileVault 仅检查状态上报。请现场验证断电恢复、开机、解锁和执行机重新上线。');
  if (blueprintSummary?.assigned || requireBlueprints)
    manual.push('对照投产清单确认每个目标智能体的岗位关联与实际派单结果，全群汇总无法证明某台设备的覆盖情况。');
  return {automaticPass:!blockers.length && rows.every(r=>!r.issues.length),
    requireAttempts,blueprintScope:'fleet',blueprintSummary,...(requireBlueprints?{requireBlueprints:true}:{}),
    ...(allAgents?{allAgents:true}:{}),...(requirePowerStatus?{requirePowerStatus:true}:{}),
    ...(requireOutbox?{requireOutbox:true}:{}),
    checkedAt:new Date(state.now).toISOString(),evidenceSource:evidence?'database':'recent',hours,agent:agent??null,nodes:rows,
    snapshot,review,blockers,warnings,manual};
}

function format(r) {
  const result=r.automaticPass?'自动检查通过，仍须人工验收':'自动检查未通过';
  const lines=[result,r.checkedAt+'  ·  最近 '+r.hours+' 小时  ·  Agent '+(r.allAgents?'全部有效岗位':r.agent??'任一有效岗位')];
  for (const n of r.nodes) lines.push([
    n.id,n.issues.length?n.issues.join('、'):'通过',
    ...(r.allAgents?['Agent 达标 '+(n.agentsRequired===undefined?'未知':n.agentsPassed+'/'+n.agentsRequired)]:[]),
    ...(r.requirePowerStatus?['电源状态上报 '+(n.powerStatusKnown?'完整':'未知')]:[]),
    ...(r.requireOutbox?[n.outbox?'本地回传队列  ·  待确认 '+n.outbox.pending+'  ·  累计过期 '+n.outbox.expired:'本地回传队列 未上报']:[]),
    (r.requireAttempts?'近期成功执行轨迹 ':'近期成功 ')+(n.latestSuccess??'无可见记录'),'RustDesk '+(n.rustDesk??'未知')
  ].join('  ·  '));
  const b=r.blueprintSummary;
  lines.push('全群岗位方案（不受 --nodes 筛选）'+(r.requireBlueprints?'  ·  严格检查':'')+
    (b?'  ·  已关联 '+b.assigned+'  ·  配置偏差 '+b.drift+'  ·  暂不可应用 '+b.unavailable+'（后两项可重叠）':
      '  ·  控制端未提供汇总'),
    '控制端快照 '+r.snapshot,
    '全局待核查  ·  任务 '+r.review.jobs+'  ·  运维 '+r.review.operations+'  ·  流程 '+r.review.workflows+
    '  ·  待审批 '+r.review.approvals);
  for (const [label,items] of [['阻断',r.blockers],['提醒',r.warnings],['待人工验证',r.manual]])
    for (const item of items) lines.push('['+label+'] '+item);
  return lines.join('\n');
}
if (import.meta.main) {
  try {
    const opts=settings(process.argv.slice(2),process.env);
    if (opts.help) console.log(usage);
    else {
      await readState(opts,false);
      const report=evaluate(await readState(opts,true),opts);
      console.log((opts.json?JSON.stringify(report,null,2):format(report)).replaceAll(opts.token,'[已隐藏]'));
      if (!report.automaticPass) process.exitCode=1;
    }
  } catch (error) {
    console.error(error instanceof Fault ? error.message : '无法完成检查，请核对命令参数、本机控制端及证书。');
    process.exitCode=2;
  }
}
