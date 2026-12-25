import {profileSlots,slotBudget,agentLimit,availableAgent,desktopLocks,preferredDevices,hasSkill,matchesAgent} from './routing.mjs';
import {dispatchLimits} from './resource-policy.mjs';

const ready={cause:'ready',availability:'ready',reason:'可接单',action:''};
const unavailable=(cause,reason,action)=>({cause,availability:'unavailable',reason,action});
const busy=(cause,reason,action)=>({cause,availability:'busy',reason,action});
const rank={ready:0,busy:1,unavailable:2};
// A job may fit several Macs. Report the closest match so, for example,
// one offline machine does not hide an otherwise eligible busy desktop.
export const routeOrder=['ready','desktop','capacity','quota','skill','agent','health','delivery','tag','paused','offline','scope'];

function deviceBlock(n,j,now) {
  if(!n.online)return unavailable('offline','设备离线，心跳已过期','检查 Worker 进程和到调度端的网络连接');
  if(n.setupPending)return unavailable('paused','待管理员勾选接单设置','在设备详情中确认智能体和并发上限');
  if(n.maintenance)return unavailable('paused','设备正在维护','核对运维队列和电源计划，确认完成后恢复接单');
  if(n.paused)return unavailable('paused','设备已暂停接单','核对设备状态，确认可以使用后恢复接单');
  if(j.tag && !n.tags.includes(j.tag))return unavailable('tag','设备缺少所需标签','检查 Worker 的标签配置或调整派单标签');
  if(j.needsFiles&&!n.machine?.acceptsAttachments)return unavailable('delivery','执行机不支持文件交接','更新并重载此设备的 Worker，检查文件交接能力');
  if(n.delivery?.blocked)return n.delivery.fault
    ?unavailable('delivery','执行结果回传异常','检查 Worker 的本地存储、登记身份和调度端版本')
    :unavailable('delivery','执行结果回传阻塞','检查网络并等待 Worker 完成结果补传');
  if(n.ready!==false)return;
  if(n.elastic?.hold)return unavailable('health','动态并发正在保护内存','等待连续低负载采样后自动恢复新派单');
  const m=n.machine;
  if(!m)return unavailable('health','未上报 OpenClaw 状态','升级 Worker 并核对本地 OpenClaw 配置');
  if(Math.abs(now-m.checkedAt)>=90000)return unavailable('health','OpenClaw 探测已过期','请在设备页重新探测并核对 Worker 状态');
  if(!m.gateway)return unavailable('health','Gateway 未就绪','检查本机 OpenClaw Gateway 是否启动并通过健康检查');
  if(!m.ready)return unavailable('health','OpenClaw 未就绪','检查本机 OpenClaw 和智能体清单后重新探测');
  // Fleet.ready also requires at least one effective agent. Explain
  // individual exclusions below when every reported agent was filtered.
  if(n.agents.length)return unavailable('health','设备尚未就绪','重新探测设备并检查最新心跳');
}

export function agentBlock(n,id,a,skill,policies) {
  if(!n.agents.includes(id)){
    if(!n.reportedAgents?.includes(id)){
      const action=n.slotCeiling===undefined?'请在执行机调整授权名单，升级 Worker 后可接收调度端的授权建议':
        n.allowedAgents?.includes(id)?'已保存调度目标，请在执行机控制台核对并保存本机授权':
        '在设备设置中选择此智能体，再到执行机控制台确认，或在本机直接勾选授权';
      return unavailable('agent','Worker 未授权此智能体',action);
    }
    if(a?.workHold)return unavailable('agent',a.workHold,'请在 AI 员工档案核对在职状态、工作日和班次');
    if(a?.policy.paused)return unavailable('agent','智能体已暂停接单','核对智能体调度设置后恢复接单');
    if(n.allowedAgents && !n.allowedAgents.includes(id))return unavailable('agent','设备授权不包含此智能体','核对设备设置中的智能体范围');
    if(policies['*']?.allowedAgents && !policies['*'].allowedAgents.includes(id))
      return unavailable('agent','全局策略不允许此智能体','核对全局资源池策略中的智能体范围');
    const group=policies[n.group]?.allowedAgents;
    if(group && !group.includes(id))return unavailable('agent','资源池策略不允许此智能体','核对设备所属资源池的智能体范围');
    return unavailable('agent','智能体未获派单授权','核对设备和智能体调度设置');
  }
  if(hasSkill(a,skill))return;
  if(!a?.skills)return unavailable('skill','智能体技能尚未核实','重新探测该智能体的独立技能清单');
  const entries=a.skills.filter(s=>s.name===skill);
  if(!entries.length)return unavailable('skill','智能体缺少所需技能','检查该智能体是否安装所需技能');
  if(!entries.some(s=>s.enabled))return unavailable('skill','所需技能未启用','核对该智能体的技能启用设置');
  return unavailable('skill','所需技能尚未就绪','检查技能依赖和配置，重新探测该智能体');
}

// One assessment per Mac. The directory and dispatch preview must agree
// about availability, effective limits and the single desktop on this host.
export function assessNode(n,j,now,locked,policies,quota){
  const blocked=deviceBlock(n,j,now);
  const capacity=Math.min(n.slots-n.active,j.desktop?1:Infinity);
  const occupied=j.desktop && (locked?.has(n.id)||n.elastic?.desktop)
    ?busy('desktop','桌面正在使用','等待当前桌面任务结束后再派单')
    :capacity<=0?busy('capacity','设备并发已满','等待任务释放并发，或核对设备和资源池上限'):null;
  function inspect(id,a,legacy){
    const limit=agentLimit(n,a),active=a?.active??legacy?.get(n.id+'/'+id)??0;
    const profile=profileSlots(n,a?.resourceKind);
    const assessment=blocked??agentBlock(n,id,a,j.skill,policies)??
      (quota?.(j,n,id)?busy('quota','月度执行限额已达','请管理员核对模型中心的执行限额，或等待下月自动重置'):null)??occupied??
      (profile===0?(a.resourceKind==='desktop'?busy('desktop','桌面正在使用','等待当前桌面任务结束后再派单'):
        busy('capacity','浏览器任务并发已满','等待浏览器任务结束，或核对设备动态并发的浏览器上限')):null)??
      (active>=limit?busy('capacity','智能体并发已满','等待当前任务结束，或核对智能体并发上限'):ready);
    const {cause,availability,reason,action}=assessment;
    return {status:{availability,reason,action},cause,active,limit,freeSlots:assessment===ready?Math.min(capacity,limit-active,profile):0};
  }
  return {blocked,capacity,inspect};
}

function option(n,j,{now,locks,policies,legacy,rosters,quota},detail) {
  const {blocked,capacity,inspect}=assessNode(n,j,now,locks,policies,quota);
  if(!detail&&blocked)return {id:n.id,...blocked,freeSlots:0};
  const agents=[],countFree=slotBudget(n,capacity);
  let state,freeSlots=0;
  // Include installed agents excluded by policy, but never unrelated agents.
  // Like availableAgent, resolve a repeated ID from its first roster entry.
  let roster=rosters.get(n.id);
  if(!roster){
    roster=new Map();
    for(const a of n.machine?.agents??(n.reportedAgents??n.agents).map(id=>({id})))
      if(!roster.has(a.id))roster.set(a.id,n.machine?a:null);
    rosters.set(n.id,roster);
  }
  for(const [id,a] of roster){
    if(!matchesAgent(j,id,a))continue;
    const {status,cause,active,limit,freeSlots:free}=inspect(id,a,legacy);
    if(detail)agents.push({id,...status,active,limit,freeSlots:free});
    if(!state || routeOrder.indexOf(cause)<routeOrder.indexOf(state.cause))state={cause,...status};
    freeSlots+=countFree(a,free);
    if(!detail&&freeSlots>0&&freeSlots>=capacity)break;
  }
  state??=blocked??(j.byRole
    ?unavailable('agent','没有智能体绑定此岗位','在智能体调度设置中检查岗位绑定')
    :unavailable('agent','设备没有此智能体','检查本机 OpenClaw 的智能体 ID 并重新探测'));
  freeSlots=Math.max(0,Math.min(capacity,freeSlots));
  if(!detail)return {id:n.id,...state,freeSlots};
  const candidate=state.availability==='ready'?availableAgent(n,j,null,quota).id:null;
  return {id:n.id,name:n.name||'',...state,active:n.active,slots:n.slots,freeSlots,
    candidate,agents};
}

// A read-only snapshot of a new dispatch. No leases are expired, no positions
// reserved, and no queued jobs, user prompts or credentials are returned.
export function dispatchSnapshot(pool,now=pool.clock()) {
  const nodes=new Map(pool.nodes({now,readOnly:true}).map(n=>[n.id,n]));
  const locks=desktopLocks(pool);
  const policies=pool.fleet?.policies()??{};
  // A standalone Pool or older demo Worker has no decorated per-agent counts.
  const legacy=new Map();
  if([...nodes.values()].some(n=>!n.machine)){
    for(const r of pool.sql(`SELECT node,coalesce(assignedAgent,agent) concrete,count(*) count FROM jobs
      LEFT JOIN routing ON routing.job=jobs.id WHERE status='running' GROUP BY 1,2`).all())legacy.set(r.node+'/'+r.concrete,r.count);
  }
  return {now,nodes,enabled:pool.enabled,locks,policies,legacy,rosters:new Map(),dispatch:dispatchLimits(pool),quota:pool.modelLimits?.blocker(now)};
}

export function assessRoute(snapshot,query,{allowed=null,department=null,detail=true}={}) {
  const {nodes,enabled}=snapshot;
  if(department&&!query.department)query={...query,department};
  const ids=allowed?new Set(allowed):query.pin?[query.pin]:enabled??nodes.keys();
  const summary={total:0,ready:0,busy:0,unavailable:0,freeSlots:0},options=[];
  for(const id of ids){
    if(query.pin && query.pin!==id)continue;
    const n=nodes.get(id),registered=enabled?enabled.has(id):!!n;
    if(department && (!registered || n?.department!==department))continue;
    // Disaster recovery retains policy rows, but clears the machine binding
    // and sets lastSeen=0. Only a fresh heartbeat can confirm the roster.
    const reported=n && !(n.lastSeen===0 && n.paused && !n.machine);
    const item=registered && reported?option(n,query,snapshot,detail):{
      id,name:'',active:0,slots:0,freeSlots:0,candidate:null,agents:[],
      ...(registered?unavailable('offline','已登记，等待首次心跳','启动对应执行机的 Worker 并核对接入地址')
        :unavailable('scope','设备未登记','核对设备 ID 和接入登记，必要时更新派单范围'))
    };
    options.push(item);
    summary.total++;
    summary[item.availability]++;
    summary.freeSlots+=item.freeSlots;
  }
  return {summary,options};
}

export function inspectDispatch(pool,query,scope) {
  const snapshot=dispatchSnapshot(pool);
  const {now,nodes}=snapshot;
  const {summary,options}=assessRoute(snapshot,query,scope);
  const preferred=query.pin||snapshot.dispatch.preferenceMs?preferredDevices(options,nodes,snapshot.dispatch):new Set();
  summary.preferred=preferred.size;
  for(const item of options){
    delete item.cause;
    item.preferred=preferred.has(item.id);
  }
  options.sort((a,b)=>Number(b.preferred)-Number(a.preferred)||rank[a.availability]-rank[b.availability]||(a.id<b.id?-1:a.id>b.id?1:0));
  const availability=summary.ready?'ready':summary.busy?'busy':'unavailable';
  const reason=summary.ready?'有可接单的设备，实际分配以领取时为准':
    !options.length?'没有符合派单范围的设备，请核对设备接入和授权':
    options.every(x=>x.reason===options[0].reason)?options[0].reason:
    summary.busy?'可匹配的设备当前繁忙，请等待执行位置释放':'没有可接单的设备，请查看各设备的排查建议';
  return {now,availability,reason,summary,options};
}
