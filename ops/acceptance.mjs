#!/usr/bin/env node
// Local read-only preflight. Never print raw state, user names, remote IDs, errors, or credentials.
import { get as httpGet } from 'node:http';
import { get as httpsGet } from 'node:https';
import { parseArgs } from 'node:util';

import { evaluate, ReadinessError as Fault } from '../lib/readiness.mjs';
export { evaluate };

const slug=x=>typeof x==='string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(x);
function check(ok,msg) { if (!ok) throw new Fault(msg); }
const usage='node --env-file=ops/server.env ops/acceptance.mjs [--nodes mini-01,mini-02] [--agent main | --all-agents] [--require-attempts] [--require-trials] [--require-version] [--require-outbox] [--require-power-status] [--require-blueprints] [--hours 24] [--url http://127.0.0.1:4310] [--json]';

function checkSelection(agent,allAgents) {
  check(!allAgents || agent===undefined,'--agent 和 --all-agents 不能同时使用');
}

function settings(args,env) {
  const str={type:'string'};
  const {values:v}=parseArgs({args,options:{
    nodes:str, agent:str, hours:str, url:str, json:{type:'boolean'}, help:{type:'boolean'},
    'all-agents':{type:'boolean'},'require-attempts':{type:'boolean'},'require-outbox':{type:'boolean'},
    'require-trials':{type:'boolean'},'require-version':{type:'boolean'},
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
    requireTrials:v['require-trials'],requireVersion:v['require-version'],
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

function format(r) {
  const result=r.automaticPass?'自动检查通过，仍须人工验收':'自动检查未通过';
  const lines=[result,r.checkedAt+'  ·  最近 '+r.hours+' 小时  ·  Agent '+(r.allAgents?'全部有效岗位':r.agent??'任一有效岗位')];
  lines.push('验收依据  ·  '+(r.requireTrials?'仅成功试单轨迹':r.requireAttempts?'成功执行轨迹':'成功执行记录'));
  if (r.requireVersion) lines.push('控制端版本 '+(r.controllerVersion??'未上报'));
  for (const n of r.nodes) lines.push([
    n.id,n.issues.length?n.issues.join('、'):'通过',
    ...(r.requireVersion?['Worker 版本 '+(n.workerVersion??'未上报')]:[]),
    ...(r.allAgents?['Agent 达标 '+(n.agentsRequired===undefined?'未知':n.agentsPassed+'/'+n.agentsRequired)]:[]),
    ...(r.requirePowerStatus?['电源状态上报 '+(n.powerStatusKnown?'完整':'未知')]:[]),
    ...(r.requireOutbox?[n.outbox?'本地回传队列  ·  待确认 '+n.outbox.pending+'  ·  累计过期 '+n.outbox.expired:'本地回传队列 未上报']:[]),
    (r.requireTrials?'近期成功试单轨迹 ':r.requireAttempts?'近期成功执行轨迹 ':'近期成功 ')+(n.latestSuccess??'无可见记录'),
    'RustDesk '+(n.rustDesk??'未知')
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
