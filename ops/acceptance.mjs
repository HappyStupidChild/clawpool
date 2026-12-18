#!/usr/bin/env node
// Local read-only preflight. Never print raw state, user names, remote IDs, errors, or credentials.
import { get as httpGet } from 'node:http';
import { get as httpsGet } from 'node:https';
import { parseArgs } from 'node:util';

const slug=x=>typeof x==='string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(x);
const count=x=>Number.isSafeInteger(x) && x>=0;
class Fault extends Error {}
function check(ok,msg) { if (!ok) throw new Fault(msg); }
const usage='node --env-file=ops/server.env ops/acceptance.mjs [--nodes mini-01,mini-02] [--agent main] [--hours 24] [--url http://127.0.0.1:4310] [--json]';

function settings(args,env) {
  const str={type:'string'};
  const {values:v}=parseArgs({args,options:{
    nodes:str, agent:str, hours:str, url:str, json:{type:'boolean'}, help:{type:'boolean'}
  }});
  if (v.help) return v;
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

export function evaluate(state,{nodes,agent,hours=24}={}) {
  check(state?.demo===false,'拒绝演示或无法识别的控制端');
  check(['admin','operator'].includes(state.user?.role),'请使用管理员或操作员身份，其他角色看不到完整验收数据');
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
  const successes=evidence?.successes??state.jobs.filter(j=>j.status==='succeeded' && j.attempts>0);
  const latestByNode=new Map();
  for (const j of successes) {
    if (!recent(j.updatedAt) || !slug(j.agent) || !slug(j.node)) continue;
    const key=j.node+':'+j.agent;
    latestByNode.set(key,Math.max(latestByNode.get(key)??0,j.updatedAt));
  }
  const blockers=[], warnings=[];
  if (!evidence) warnings.push('当前版本只能检查近期任务、事件和流程列表，请额外核实历史记录');
  const selected=nodes??state.nodes.map(n=>n.id);
  if (!selected.length) blockers.push('没有可验收的节点');
  if (state.nodes.some(n=>n.mock!==false)) blockers.push('检测到模拟节点或来源未标明的节点');
  const rows=selected.map(id=>{
    const n=state.nodes.find(n=>n.id===id);
    if (!n) return {id,issues:['没有找到该节点']};
    const issues=[];
    const test=(pass,reason)=>{if (!pass) issues.push(reason);};
    test(n.mock===false,'非真实节点或来源未知');
    test(n.online===true,'离线');
    test(n.machine?.gateway===true,'Gateway 未确认可用');
    test(n.ready===true && n.machine?.ready===true,'尚未就绪');
    test(n.paused===false,'已暂停或暂停状态未知');
    test(n.maintenance===false,'运维锁定或运维状态未知');
    test(count(n.slots) && n.slots>0 && count(n.active),'并发配置异常');
    const usable=n.agents?.filter(a=>slug(a) && (!agent || a===agent) &&
      n.machine?.agents?.some(entry=>entry.id===a))??[];
    test(usable.length>0,'目标 Agent 未安装或不在有效授权中');
    const latest=n.mock===false?Math.max(0,...usable.map(a=>latestByNode.get(id+':'+a)??0)):0;
    test(latest>0,'窗口内缺少可用 Agent 的成功执行记录');
    const remote=state.user.role!=='admin'?'角色不可见':n.remoteId?'已登记':'未登记';
    return {id,issues,latestSuccess:latest?new Date(latest).toISOString():null,
      nodeConfigBackups:Array.isArray(n.machine?.backups)?n.machine.backups.length:null,slots:count(n.slots)?n.slots:null,
      busy:count(n.active)&&n.active>=n.slots,rustDesk:remote};
  });
  if (rows.some(r=>r.busy)) warnings.push('部分节点当前已满载，不代表节点故障');
  if (rows.some(r=>!r.nodeConfigBackups)) warnings.push('部分目标节点未发现本机 OpenClaw 配置备份，请核查独立备份');
  const review={jobs:state.counts.review??0,
    operations:evidence?.review.operations??state.commands.filter(c=>c.status==='review').length,
    workflows:evidence?.review.workflows??state.workflows.filter(w=>w.status==='review').length,
    approvals:evidence?.review.approvals??state.commands.filter(c=>c.status==='pending').length};
  if (review.jobs+review.operations+review.workflows) blockers.push('控制端存在待核查记录');
  if (review.approvals) warnings.push('有待审批的运维申请，请评估是否影响上线');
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
  return {automaticPass:!blockers.length && rows.every(r=>!r.issues.length),
    checkedAt:new Date(state.now).toISOString(),evidenceSource:evidence?'database':'recent',hours,agent:agent??null,nodes:rows,
    snapshot,review,blockers,warnings,manual};
}

function format(r) {
  const result=r.automaticPass?'自动检查通过，仍须人工验收':'自动检查未通过';
  const lines=[result,r.checkedAt+'  ·  最近 '+r.hours+' 小时  ·  Agent '+(r.agent??'任一有效岗位')];
  for (const n of r.nodes) lines.push([
    n.id,n.issues.length?n.issues.join('、'):'通过',
    '近期成功 '+(n.latestSuccess??'无可见记录'),'RustDesk '+(n.rustDesk??'未知')
  ].join('  ·  '));
  lines.push('控制端快照 '+r.snapshot,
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
