import {createHash} from 'node:crypto';
import {check,validId} from './pool.mjs';
import {checkPositions} from './organization.mjs';

const validList=values=>Array.isArray(values) && values.length<=256 && values.every(validId);

export function checkTargets(agents,roles){
  check(validList(agents) && validList(roles) && roles.every(id=>!['constructor','prototype'].includes(id)),
    '智能体和岗位各限 256 项，请检查 ID 格式');
  check(agents.length+roles.length>0,'请至少分配一个智能体或岗位');
}

// Aggregate over the effective agent list, after local permissions, pool policy,
// per-agent pauses and automatic throttling. Never send machine or staffing data.
export function employeeTargets(user,nodes,enabled){
  const statuses=['missing','offline','busy','ready'];
  const agents=new Map(user.agents.map(id=>[id,0]));
  const roles=new Map(user.roles.map(id=>[id,0]));
  const mark=(map,id,level)=>{if(map.has(id)&&map.get(id)<level)map.set(id,level);};
  for(const node of nodes){
    if(node.department!==user.department || (enabled && !enabled.has(node.id)))continue;
    const machine=new Map(node.machine?.agents.map(a=>[a.id,a]));
    const open=node.online && node.ready!==false && !node.paused && !node.maintenance;
    for(const id of node.agents){
      const a=machine.get(id);
      const free=node.active<node.slots && (!a || a.active<(a.policy.limit??64));
      const level=!open?1:free?3:2;
      mark(agents,id,level);
      for(const role of a?.policy.roles??[])mark(roles,role,level);
    }
  }
  const rows=(map,byRole)=>Array.from(map,([agent,level])=>({agent,byRole,status:statuses[level]}));
  return [...rows(agents,false),...rows(roles,true)];
}

const difference=(from,to)=>({
  agents:from.agents.filter(id=>!to.agents.includes(id)),
  roles:from.roles.filter(id=>!to.roles.includes(id))
});

// Both endpoints evaluate the same rows in a controller transaction. The
// confirmation binds the actual jobs and plan revisions, even if two previews
// happen to have equal counts. It never replaces authentication or authorization.
export function employeeScope(access,actor,id,body,preview){
  const p=access.p;
  check(actor.role==='admin' && !p.demo,'仅正式环境的管理员可调整派单范围',403);
  const fields=preview?['agents','roles','revision']:['agents','roles','revision','confirmation'];
  check(body && Object.keys(body).length===fields.length && fields.every(key=>Object.hasOwn(body,key)) &&
    Number.isSafeInteger(body.revision) && body.revision>0,'请提交完整的派单范围和当前版本');
  checkTargets(body.agents,body.roles);
  return p.transaction(()=>{
    const current=access.identity(id);
    check(current?.role==='employee','未找到在用的员工账号',404);
    check(body.revision===current.revision,'员工权限已变更，请刷新后重新核对',409);
    const next={...current,agents:[...new Set(body.agents)],roles:[...new Set(body.roles)],revision:current.revision+1};
    const added=difference(next,current),removed=difference(current,next);
    checkPositions(p,current.department,added.roles);
    check(added.agents.length || added.roles.length || removed.agents.length || removed.roles.length,'派单范围没有变化');
    const denied=row=>!access.allowed(next,{...row,byRole:!!row.byRole});
    const jobs=p.sql(`SELECT j.id,j.status,j.agent,j.pin,j.tag,j.attempts,r.job IS NOT NULL byRole
      FROM jobs j JOIN grants g ON g.job=j.id LEFT JOIN routing r ON r.job=j.id
      WHERE g.owner=? AND j.status IN ('queued','running') ORDER BY j.id`)
      .all('user:'+id).filter(denied);
    const plans=p.schedules?p.sql(`SELECT id,agent,byRole,pin,revision FROM schedules
      WHERE owner=? AND status='active' ORDER BY id`).all(id).filter(denied):[];
    const queued=jobs.filter(j=>j.status==='queued').map(j=>j.id);
    const impact={queued:queued.length,running:jobs.length-queued.length,schedules:plans.length};
    const confirmation=createHash('sha256').update(JSON.stringify([actor.id,current,next,jobs,plans])).digest('hex');
    if(preview)return {added,removed,impact,confirmation};
    check(body.confirmation===confirmation,'任务、计划或派单范围已变化，请重新预览后再确认',409);
    p.sql('UPDATE members SET agents=? WHERE id=?').run(JSON.stringify(next.agents),id);
    p.sql(`INSERT INTO employee_scopes(id,roles,revision) VALUES(?,?,?)
      ON CONFLICT(id) DO UPDATE SET roles=excluded.roles,revision=excluded.revision`)
      .run(id,JSON.stringify(next.roles),next.revision);
    if(queued.length){
      const ids=JSON.stringify(queued),reason='员工派单权限已变更，已撤回排队任务';
      const changed=p.sql(`UPDATE jobs SET status='cancelled',output=?,updatedAt=?
        WHERE status='queued' AND id IN (SELECT value FROM json_each(?))`).run(reason,p.clock(),ids).changes;
      check(changed===impact.queued,'排队状态已变化，请重新预览',409);
      if(p.schedules)p.sql(`UPDATE schedule_runs SET waitingUntil=NULL,reason=?
        WHERE jobId IN (SELECT value FROM json_each(?))`).run(reason,ids);
    }
    const paused=p.schedules?.restrict(next)??0;
    check(paused===impact.schedules,'计划已变化，请重新预览',409);
    return {ok:true,revision:next.revision,impact};
  });
}
