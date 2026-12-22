// Scheduling and human-facing diagnostics must agree about policy, per-agent skills and concurrency.
export const dispatchLoad=n=>60*n.active/n.slots + 0.2*n.cpu + 0.2*n.memory;
export const matchesAgent=(j,id,a)=>j.byRole ? !!a?.policy.roles.includes(j.agent) : id===j.agent;
export const hasSkill=(a,skill)=>!skill || !!a?.skills?.some(s=>s.name===skill && s.enabled && s.eligible===true);
export const agentLimit=(n,a)=>Math.min(n.slots,a?.policy.limit??64);

export function availableAgent(n,j,probe) {
  const options=[];
  for(const id of n.agents) {
    if(!j.byRole && id!==j.agent) continue;
    const a=n.machine?.agents.find(x=>x.id===id);
    if(!matchesAgent(j,id,a)) continue;
    if(probe) probe.matched=true;
    if(!hasSkill(a,j.skill)) continue;
    if(probe) probe.skilled=true;
    const limit=agentLimit(n,a);
    if(a?.active>=limit) continue;
    options.push({id,load:(a?.active??0)/limit,serial:a?.serial??0});
  }
  return options.sort((x,y)=>x.load-y.load||x.serial-y.serial)[0];
}

export function desktopLocks(p) {
  return new Set(p.sql("SELECT node FROM jobs JOIN requirements ON requirements.job=jobs.id WHERE status='running' AND desktop=1").all().map(r=>r.node));
}

// No hostnames, employee names, credentials or raw CLI errors in explanations.
export function availability(nodes,locked,j,allowed=null,department=null) {
  const unavailable=reason=>({availability:'unavailable',reason});
  const busy=reason=>({availability:'busy',reason});
  let candidates=nodes.filter(n=>(!j.pin||j.pin===n.id) && (!allowed||allowed.includes(n.id)) && (!department||n.department===department));
  if(!candidates.length) return unavailable('没有符合派单范围的设备，请核对设备接入和授权');
  candidates=candidates.filter(n=>n.online);
  if(!candidates.length) return unavailable('可选设备均离线，请检查 Worker 和网络');
  candidates=candidates.filter(n=>!n.paused && !n.maintenance);
  if(!candidates.length) return unavailable('设备已暂停或正在维护，请核查后恢复接单');
  candidates=candidates.filter(n=>!j.tag||n.tags.includes(j.tag));
  if(!candidates.length) return unavailable('在线设备缺少所需标签');
  if(j.needsFiles){
    candidates=candidates.filter(n=>n.machine?.acceptsAttachments);
    if(!candidates.length)return unavailable('执行机不支持文件交接，请更新并重载 Worker');
  }
  candidates=candidates.filter(n=>n.ready!==false);
  if(!candidates.length) return unavailable('请检查 Gateway、智能体授权或探测时间');
  let matched=false,skilled=false,desktop=false;
  for(const n of candidates){
    // A lock outranks device and member limits, but only on a Mac with
    // the requested member and skill. Do not reuse another Mac's probe.
    const probe={};
    const agent=availableAgent(n,j,probe);
    matched ||= !!probe.matched;
    skilled ||= !!probe.skilled;
    if(j.desktop && probe.skilled && locked.has(n.id)){desktop=true;continue;}
    if(agent && n.active<n.slots)return {availability:'ready',reason:'已有可用执行位置，等待调度与 Worker 领取'};
  }
  if(!matched) return unavailable('没有可接单的目标智能体，请核对角色、授权及暂停状态');
  if(!skilled) return unavailable('目标智能体的技能尚未核实或不可用，请检查独立技能清单');
  return busy(desktop?'桌面正在使用':'设备或目标智能体的并发已满，等待释放');
}
