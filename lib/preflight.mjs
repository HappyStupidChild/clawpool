import {agentLimit,availableAgent,desktopLocks,dispatchLoad,hasSkill,matchesAgent} from './routing.mjs';

const ready={availability:'ready',reason:'可接单',action:''};
const unavailable=(reason,action)=>({availability:'unavailable',reason,action});
const busy=(reason,action)=>({availability:'busy',reason,action});
const rank={ready:0,busy:1,unavailable:2};

function deviceBlock(n,j,now) {
  if(!n.online)return unavailable('设备离线，心跳已过期','检查 Worker 进程和到调度端的网络连接');
  if(n.maintenance)return unavailable('设备正在维护','核对运维队列和电源计划，确认完成后恢复接单');
  if(n.paused)return unavailable('设备已暂停接单','核对设备状态，确认可以使用后恢复接单');
  if(j.tag && !n.tags.includes(j.tag))return unavailable('设备缺少所需标签','检查 Worker 的标签配置或调整派单标签');
  if(n.delivery?.blocked)return n.delivery.fault
    ?unavailable('执行结果回传异常','检查 Worker 的本地存储、登记身份和调度端版本')
    :unavailable('执行结果回传阻塞','检查网络并等待 Worker 完成结果补传');
  if(n.ready!==false)return;
  const m=n.machine;
  if(!m)return unavailable('未上报 OpenClaw 状态','升级 Worker 并核对本地 OpenClaw 配置');
  if(Math.abs(now-m.checkedAt)>=90000)return unavailable('OpenClaw 探测已过期','请在设备页重新探测并核对 Worker 状态');
  if(!m.gateway)return unavailable('Gateway 未就绪','检查本机 OpenClaw Gateway 是否启动并通过健康检查');
  if(!m.ready)return unavailable('OpenClaw 未就绪','检查本机 OpenClaw 和智能体清单后重新探测');
  // Fleet.ready also requires at least one effective agent. Explain
  // individual exclusions below when every reported agent was filtered.
  if(n.agents.length)return unavailable('设备尚未就绪','重新探测设备并检查最新心跳');
}

function agentBlock(n,id,a,skill,policies) {
  if(!n.agents.includes(id)){
    if(!n.reportedAgents?.includes(id))return unavailable('Worker 未授权此智能体','在执行机上核对 Worker 允许的智能体列表');
    if(a?.policy.paused)return unavailable('智能体已暂停接单','核对智能体调度设置后恢复接单');
    if(n.allowedAgents && !n.allowedAgents.includes(id))return unavailable('设备授权不包含此智能体','核对设备设置中的智能体范围');
    if(policies['*']?.allowedAgents && !policies['*'].allowedAgents.includes(id))
      return unavailable('全局策略不允许此智能体','核对全局资源池策略中的智能体范围');
    const group=policies[n.group]?.allowedAgents;
    if(group && !group.includes(id))return unavailable('资源池策略不允许此智能体','核对设备所属资源池的智能体范围');
    return unavailable('智能体未获派单授权','核对设备和智能体调度设置');
  }
  if(hasSkill(a,skill))return;
  if(!a?.skills)return unavailable('智能体技能尚未核实','重新探测该智能体的独立技能清单');
  const entries=a.skills.filter(s=>s.name===skill);
  if(!entries.length)return unavailable('智能体缺少所需技能','检查该智能体是否安装所需技能');
  if(!entries.some(s=>s.enabled))return unavailable('所需技能未启用','核对该智能体的技能启用设置');
  return unavailable('所需技能尚未就绪','检查技能依赖和配置，重新探测该智能体');
}

// One assessment per Mac. The directory and dispatch preview must agree
// about availability, effective limits and the single desktop on this host.
export function assessNode(n,j,now,locked,policies){
  const blocked=deviceBlock(n,j,now);
  const capacity=Math.min(n.slots-n.active,j.desktop?1:Infinity);
  const occupied=j.desktop && locked.has(n.id)
    ?busy('桌面正在使用','等待当前桌面任务结束后再派单')
    :capacity<=0?busy('设备并发已满','等待任务释放并发，或核对设备和资源池上限'):null;
  function inspect(id,a,legacy){
    const limit=agentLimit(n,a),active=a?.active??legacy?.get(n.id+'/'+id)??0;
    const status=blocked??agentBlock(n,id,a,j.skill,policies)??occupied??
      (active>=limit?busy('智能体并发已满','等待当前任务结束，或核对智能体并发上限'):ready);
    return {status,active,limit,freeSlots:status===ready?Math.min(capacity,limit-active):0};
  }
  return {blocked,capacity,inspect};
}

function option(n,j,now,locked,policies,legacy) {
  const {blocked,capacity,inspect}=assessNode(n,j,now,locked,policies);
  const agents=[],seen=new Set();
  let state,freeSlots=0;
  // Include installed agents excluded by policy, but never unrelated agents.
  // Like availableAgent, resolve a repeated ID from its first roster entry.
  const roster=n.machine?.agents??(n.reportedAgents??n.agents).map(id=>({id}));
  for(const agent of roster){
    const {id}=agent;
    if(seen.has(id))continue;
    seen.add(id);
    const a=n.machine?agent:null;
    if(!matchesAgent(j,id,a))continue;
    const {status,...entry}=inspect(id,a,legacy);
    agents.push({id,...status,...entry});
    if(!state || rank[status.availability]<rank[state.availability])state=status;
    freeSlots+=entry.freeSlots;
  }
  state??=blocked??(j.byRole
    ?unavailable('没有智能体绑定此岗位','在智能体调度设置中检查岗位绑定')
    :unavailable('设备没有此智能体','检查本机 OpenClaw 的智能体 ID 并重新探测'));
  const candidate=state===ready?availableAgent(n,j).id:null;
  return {id:n.id,name:n.name||'',...state,active:n.active,slots:n.slots,freeSlots:Math.max(0,Math.min(capacity,freeSlots)),
    candidate,preferred:false,agents};
}

// A read-only snapshot of a new dispatch. No leases are expired, no positions
// reserved, and no queued jobs, user prompts or credentials are returned.
export function inspectDispatch(pool,query,{allowed=null,department=null}={}) {
  const now=pool.clock();
  const nodes=new Map(pool.nodes({now,readOnly:true}).map(n=>[n.id,n]));
  const ids=new Set(allowed??(query.pin?[query.pin]:pool.enabled??nodes.keys()));
  const locks=query.desktop?desktopLocks(pool):new Set();
  const policies=pool.fleet?.policies()??{};
  // A standalone Pool or older demo Worker has no decorated per-agent counts.
  const legacy=new Map();
  if([...nodes.values()].some(n=>!n.machine)){
    for(const r of pool.sql(`SELECT node,coalesce(assignedAgent,agent) concrete,count(*) count FROM jobs
      LEFT JOIN routing ON routing.job=jobs.id WHERE status='running' GROUP BY 1,2`).all())legacy.set(r.node+'/'+r.concrete,r.count);
  }
  const summary={total:0,ready:0,busy:0,unavailable:0,freeSlots:0,preferred:0},options=[];
  let lowest=Infinity;
  for(const id of ids){
    if(query.pin && query.pin!==id)continue;
    const n=nodes.get(id),registered=pool.enabled?pool.enabled.has(id):!!n;
    if(department && (!registered || n?.department!==department))continue;
    // Disaster recovery retains policy rows, but clears the machine binding
    // and sets lastSeen=0. Only a fresh heartbeat can confirm the roster.
    const reported=n && !(n.lastSeen===0 && n.paused && !n.machine);
    const item=registered && reported?option(n,query,now,locks,policies,legacy):{
      id,name:'',active:0,slots:0,freeSlots:0,candidate:null,preferred:false,agents:[],
      ...(registered?unavailable('已登记，等待首次心跳','启动对应执行机的 Worker 并核对接入地址')
        :unavailable('设备未登记','核对设备 ID 和接入登记，必要时更新派单范围'))
    };
    options.push(item);
    summary.total++;
    summary[item.availability]++;
    summary.freeSlots+=item.freeSlots;
    if(item.availability==='ready')lowest=Math.min(lowest,dispatchLoad(n));
  }
  // During the first 4500 ms, claim yields only to a strictly lighter
  // eligible node. Poll timing decides between equal scores.
  for(const item of options){
    if(item.availability==='ready' && dispatchLoad(nodes.get(item.id))===lowest){
      item.preferred=true;
      summary.preferred++;
    }
  }
  options.sort((a,b)=>Number(b.preferred)-Number(a.preferred)||rank[a.availability]-rank[b.availability]||(a.id<b.id?-1:a.id>b.id?1:0));
  const availability=summary.ready?'ready':summary.busy?'busy':'unavailable';
  const reason=summary.ready?'有可接单的设备，实际分配以领取时为准':
    !options.length?'没有符合派单范围的设备，请核对设备接入和授权':
    options.every(x=>x.reason===options[0].reason)?options[0].reason:
    summary.busy?'可匹配的设备当前繁忙，请等待执行位置释放':'没有可接单的设备，请查看各设备的排查建议';
  return {now,availability,reason,summary,options};
}
