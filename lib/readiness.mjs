// Shared, read-only checks. Build reports from explicit fields only.
import { isReleaseVersion } from './protocol.mjs';
import { trialVersion } from './trial-target.mjs';

const slug=x=>typeof x==='string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(x);
const count=x=>Number.isSafeInteger(x) && x>=0;
const release=x=>isReleaseVersion(x)?x:null;
const openClaw=x=>typeof x==='string' && /^20\d\d\.\d{1,2}\.\d{1,2}(?:-\d{1,4})?$/.test(x)?x:null;
const iso=value=>value===undefined?null:new Date(value).toISOString();
export class ReadinessError extends Error {
  constructor(message,status=400){super(message);this.status=status;}
}
function check(ok,msg,status) { if (!ok) throw new ReadinessError(msg,status); }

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

// Keep the CLI's trust boundary separate from user-selectable options.
export function evaluate(state,options={}) {
  return assess(state,options,false);
}

export function evaluateConsole(state,options={}) {
  return assess(state,options,true);
}

function assess(state,options,web) {
  check(options && typeof options==='object' && !Array.isArray(options),'验收参数格式无效');
  const {nodes,agent,hours=24,allAgents=web && agent===undefined,requireTrials=false,
    requireAttempts:attempts=web,requireOutbox=web,requireVersion=web,requirePowerStatus=false,requireBlueprints=false}=options;
  check([allAgents,attempts,requireTrials,requireOutbox,requireVersion,requirePowerStatus,requireBlueprints]
    .every(v=>typeof v==='boolean'),'验收检查项需使用布尔值');
  check(nodes===undefined || (Array.isArray(nodes) && nodes.every(slug) && new Set(nodes).size===nodes.length),
    '请使用不重复的节点 ID');
  check(agent===undefined || slug(agent),'目标 Agent ID 不合法');
  check(!allAgents || agent===undefined,'--agent 和 --all-agents 不能同时使用');
  check(Number.isSafeInteger(hours) && hours>=1 && hours<=8760,'检查时段应为 1 至 8760 小时');
  const requireAttempts=attempts || requireTrials;
  check(state?.demo===false || (web && state?.demo===true),'拒绝演示或无法识别的控制端');
  check(['admin','operator'].includes(state.user?.role),'请使用管理员或操作员身份，其他角色看不到完整验收数据',403);
  check(!requirePowerStatus || state.user.role==='admin','--require-power-status 需要管理员身份',403);
  check(count(state.now) && state.now<=8_640_000_000_000_000 && Array.isArray(state.nodes) &&
    state.nodes.every(n=>slug(n?.id)) && state.counts && count(state.counts.review??0),'响应字段不完整');
  if (!web) check(Math.abs(Date.now()-state.now)<300_000 &&
    ['jobs','events','commands','workflows'].every(k=>Array.isArray(state[k])),
    '响应字段不完整或控制端时间偏差超过五分钟');
  const roster=state.registeredNodes;
  check(roster===undefined || (Array.isArray(roster) && roster.every(slug)),'已登记节点清单格式无效');
  const registered=roster===undefined?null:new Set(roster);
  const known=new Map(state.nodes.filter(n=>!registered || registered.has(n.id)).map(n=>[n.id,n]));
  const controllerVersion=release(state.controllerVersion);
  const age=hours*3600_000;
  const recent=at=>count(at) && at<=state.now && at>=state.now-age;
  const evidence=state.evidence;
  if (web || evidence!==undefined) check(Array.isArray(evidence?.successes) &&
    ['operations','workflows','approvals'].every(k=>count(evidence.review?.[k])) &&
    (evidence.lastBackup===null || Number.isSafeInteger(evidence.lastBackup?.at)), '验收证据格式不完整');
  const blockers=[], warnings=[];
  if (state.demo) blockers.push('演示环境仅供预演，不能通过正式投产检查');
  if (requireVersion && !controllerVersion) blockers.push('控制端未提供有效版本，请检查控制端版本');
  // Older controllers can prove terminal status but cannot prove which attempts ran.
  const proof=requireTrials?'成功试单轨迹':requireAttempts?'成功执行轨迹':'成功执行记录';
  const traced=requireTrials?evidence?.trialSuccesses:evidence?.tracedSuccesses;
  if (requireAttempts) {
    if (traced===undefined) blockers.push('控制端未提供'+proof+'汇总，请检查控制端版本');
    else check(Array.isArray(traced) && traced.every(t=>slug(t?.node) && slug(t.agent) && count(t.updatedAt)),
      proof+'汇总格式无效');
  }
  const successes=requireAttempts?(traced??[]):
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
  // With a registration list, stale rows from removed static credentials no
  // longer count. Conversely, a registration without a heartbeat must count.
  const selected=nodes??[...(registered??known.keys())];
  if (!selected.length) blockers.push('没有可验收的节点');
  const trusted=n=>n.mock===false || (state.demo && n.mock===true);
  if ([...known.values()].some(n=>!trusted(n))) blockers.push('检测到模拟节点或来源未标明的节点');
  const rows=selected.map(id=>{
    const n=known.get(id);
    const workerVersion=release(n?.workerVersion);
    if (!n) return {id,issues:[registered?.has(id)?'已登记，尚未收到首次心跳':'没有找到该节点'],
      ...(requireOutbox?{outbox:null}:{}),...(requireVersion||web?{workerVersion}:{}),
      ...(web?{online:false,trialReady:false,openClawVersion:null,agents:[],latestSuccess:null}:{})};
    const issues=[];
    const test=(pass,reason)=>{if (!pass) issues.push(reason);};
    test(trusted(n),'非真实节点或来源未知');
    test(n.online===true,'离线');
    test(n.machine?.gateway===true,'Gateway 未确认可用');
    test(n.ready===true && n.machine?.ready===true,'尚未就绪');
    test(n.paused===false,'已暂停或暂停状态未知');
    test(n.maintenance===false,'运维锁定或运维状态未知');
    test(count(n.slots) && n.slots>0 && count(n.active),'并发配置异常');
    const entries=Array.isArray(n.machine?.agents)?n.machine.agents:[];
    const installed=new Set(entries.filter(entry=>entry && !entry.policy?.paused).map(entry=>entry.id));
    const allowed=Array.isArray(n.agents)?n.agents:[];
    const usable=[...new Set(allowed.filter(a=>slug(a) && (!agent || a===agent) && installed.has(a)))];
    test(usable.length>0,'目标 Agent 未安装或不在有效授权中');
    // Dispatch readiness is separate from acceptance evidence. A trial can
    // still be queued when a healthy machine is temporarily at capacity.
    const trialReady=!issues.length && !n.delivery?.blocked && !n.delivery?.fault;
    if (requireVersion) {
      if (!workerVersion) issues.push('Worker 未上报有效版本');
      else if (controllerVersion) test(workerVersion===controllerVersion,'Worker 与控制端版本不一致');
    }
    const outbox=requireOutbox?outboxStatus(n.delivery):null;
    if (requireOutbox) {
      test(outbox,'未上报本地回传队列，请核对版本及是否启用');
      if (outbox) {
        if (outbox.fault) issues.push('回传队列故障，请保留原文件并核查');
        else test(!outbox.blocked,'回传队列阻塞，暂不可接单');
        test(!outbox.pending,'仍有未确认的执行结果');
      }
    }
    const success=a=>trusted(n)?latestByNode.get(id+':'+a):undefined;
    const times=usable.map(success).filter(t=>t!==undefined);
    const latest=times.length?Math.max(...times):undefined;
    if (allAgents) test(times.length===usable.length,'窗口内部分有效 Agent 缺少'+proof);
    else test(latest!==undefined,'窗口内缺少可用 Agent 的'+proof);
    const power=n.machine?.power;
    const powerStatusKnown=['on','off'].includes(power?.fileVault) && typeof power?.autoRestart==='boolean';
    if (requirePowerStatus) test(powerStatusKnown,'FileVault 或来电自启状态未明确上报');
    const remote=state.user.role!=='admin'?'角色不可见':n.remoteId?'已登记':'未登记';
    return {id,issues,latestSuccess:iso(latest),
      ...(requireVersion||web?{workerVersion}:{}),
      ...(web?{online:n.online===true,trialReady,openClawVersion:openClaw(n.machine?.version),
        agents:usable.map(id=>({id,latestSuccess:iso(success(id)),version:trialVersion(n,id)}))}:{}),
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
  const last=evidence?evidence.lastBackup:state.events.find(e=>['备份完成','备份失败','灾备恢复','定时副本已清空'].includes(e.kind));
  const snapshot=last?.kind==='备份完成'?(recent(last.at)?'近期成功':'成功记录已过期'):
    last?.kind==='备份失败'?'最近一次失败':last?.kind==='灾备恢复'?'恢复后尚无成功记录':
    last?.kind==='定时副本已清空'?'已删除全部定时快照':'未发现快照记录';
  if (snapshot!=='近期成功') blockers.push('缺少近期控制端备份成功证据');
  const manual=[
    '按节点核对实际模型、输出正确性与数据权限，成功状态来自 Worker 上报。',
    '混合网络需分别验证同网与异地执行机的 HTTPS、重连、任务交接和管理面隔离。',
    '混合负载需验证桌面独占、浏览器账号隔离、后台并发以及本地和云端模型路由。',
    'RustDesk 仅检查绑定标记，需另行确认目标设备身份、授权、实际连通性及审计。',
    '另行核对机外备份、密钥托管和隔离恢复演练。检查更早的待核查及审批记录。'
  ];
  if (requireAttempts) manual.push('成功执行轨迹仅证明控制端记录了成功结果。请逐台核对 Worker 版本，确认是否全部升级。');
  if (requireTrials) manual.push('本次仅采用已有的成功试单轨迹。检查本身不创建试单，请核对试单范围与执行记录。');
  if (requireOutbox) manual.push('回传队列仅核对当前心跳，请在隔离环境验证断网与执行机重启后的结果补传和去重。');
  if (requirePowerStatus) manual.push('电源与 FileVault 仅检查状态上报。请现场验证断电恢复、开机、解锁和执行机重新上线。');
  if (blueprintSummary?.assigned || requireBlueprints)
    manual.push('对照投产清单确认每个目标智能体的岗位关联与实际派单结果，全群汇总无法证明某台设备的覆盖情况。');
  return {automaticPass:!state.demo && !blockers.length && rows.every(r=>!r.issues.length),
    ...(web?{demo:state.demo}:{}),...(web||requireVersion?{controllerVersion,requireVersion}:{}),
    requireAttempts,requireTrials,blueprintScope:'fleet',blueprintSummary,...(requireBlueprints?{requireBlueprints:true}:{}),
    ...(allAgents?{allAgents:true}:{}),...(requirePowerStatus?{requirePowerStatus:true}:{}),
    ...(requireOutbox?{requireOutbox:true}:{}),
    checkedAt:new Date(state.now).toISOString(),evidenceSource:evidence?'database':'recent',hours,agent:agent??null,nodes:rows,
    snapshot,review,blockers,warnings,manual};
}
