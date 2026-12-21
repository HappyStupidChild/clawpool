import {validSkillName} from './protocol.mjs';
import {check,validId} from './pool.mjs';
import {assessNode} from './preflight.mjs';
import {desktopLocks,hasSkill} from './routing.mjs';

const pageSize=25;
const fields=['view','page','q','node','department','group','role','skill','desktop','status'];
const risk=['none','single','multi'];
const compare=(a,b)=>a===b?0:a<b?-1:1;
const clean=(value,n)=>typeof value==='string'&&value.length<=n&&value.isWellFormed()&&!/[\x00-\x1f\x7f]/.test(value);
const label=v=>v===null||clean(v,64)&&v.trim()===v;
const matches=(filter,value)=>filter===''||(filter??'')===(value??'');
const includes=(value,q)=>value.toLowerCase().includes(q);

function parse(input){
  check(Object.keys(input).every(k=>fields.includes(k)),'请只提交目录筛选条件');
  const {view='agents',page=1,q='',node='',department='',group='',role='',skill='',desktop=false,status=''}=input;
  check(['agents','roles'].includes(view)&&Number.isSafeInteger(page)&&page>=1&&page<=1000000,'视图或页码无效');
  check(status===''||(view==='roles'?risk:['ready','busy','unavailable']).includes(status),'请选择有效的筛选状态');
  check(clean(q,192)&&label(department)&&label(group),'请核对关键词、部门和资源池');
  check((node===''||validId(node))&&(role===''||validId(role)),'请核对设备 ID 和岗位 ID');
  check((skill===''||validSkillName(skill))&&
    typeof desktop==='boolean','技能名或独占桌面条件无效');
  return {view,page,q:q.trim().toLowerCase(),node,department,group,role,skill,desktop,status};
}

function memberMatches(n,a,q){
  return !q||[n.id,n.name,n.department,n.group,a.id,a.name||'',a.model||n.machine.model||'',...a.policy.roles]
    .some(s=>includes(s,q))||a.skills?.some(s=>includes(s.name,q));
}

// Rows are ordered by Mac before being grouped. A member can have multiple
// roles. Sum an individual Mac's free positions only up to its remaining
// capacity, including positions in use by agents outside the current filter.
function totals(rows){
  const result={agents:rows.length,nodes:0,ready:0,busy:0,unavailable:0,active:0,freeSlots:0,
    eligibleNodes:0,readyNodes:0};
  let node,eligible,ready,remaining;
  for(const row of rows){
    if(node!==row.n.id){
      node=row.n.id;
      result.nodes++;
      eligible=ready=false;
      remaining=Math.max(0,row.capacity);
    }
    const {availability}=row.status;
    result[availability]++;
    result.active+=row.active;
    if(!eligible&&availability!=='unavailable'){
      result.eligibleNodes++;
      eligible=true;
    }
    if(!ready&&availability==='ready'){
      result.readyNodes++;
      ready=true;
    }
    const free=Math.min(remaining,row.freeSlots);
    remaining-=free;
    result.freeSlots+=free;
  }
  return result;
}

function describe({n,a,status,active,limit,freeSlots}){
  const names=a.skills?new Set(a.skills.filter(s=>s.enabled&&s.eligible===true).map(s=>s.name)):null;
  return {node:n.id,name:n.name,department:n.department,group:n.group,agent:a.id,...(a.name?{agentName:a.name}:{}),model:a.model||n.machine.model||'',
    isDefault:!!a.isDefault,online:n.online,policy:a.policy,active,queued:a.queued,limit,slots:n.slots,nodeActive:n.active,
    freeSlots,...status,skills:names?[...names].slice(0,5):[],skillCount:names?.size??null};
}

export function directory(pool,user,input){
  check(['admin','operator'].includes(user?.role),'当前角色不能查询智能体目录',403);
  const query=parse(input),{view,page,q,node,department,group,role,skill,desktop,status}=query;
  const now=pool.clock();
  const nodes=new Map(pool.nodes({now,readOnly:true}).map(n=>[n.id,n]));
  const locked=desktop?desktopLocks(pool):new Set();
  const policies=pool.fleet.policies(),byRole=new Map();
  const members=[];
  let unreportedNodes=0;
  // Old registration metadata can survive a restore or removal. Only use a
  // registered Worker and its current roster, never a stale policy alone.
  for(const id of [...pool.enabled].sort()){
    const n=nodes.get(id);
    if((node&&node!==id)||!matches(department,n?.department)||!matches(group,n?.group))continue;
    if(!n?.machine){unreportedNodes++;continue;}
    const {inspect,capacity}=assessNode(n,query,now,locked,policies);
    const seen=new Set();
    const agents=n.machine.agents.slice().sort((a,b)=>compare(a.id,b.id));
    for(const a of agents){
      if(seen.has(a.id))continue;
      seen.add(a.id);
      if(role&&!a.policy.roles.includes(role))continue;
      if(!hasSkill(a,skill))continue;
      if(view==='agents'&&!memberMatches(n,a,q))continue;
      const row={n,a,capacity,...inspect(a.id,a)};
      if(view==='agents'&&status&&row.status.availability!==status)continue;
      members.push(row);
      for(const key of a.policy.roles){
        if((role&&role!==key)||(view==='roles'&&q&&!includes(key,q)))continue;
        if(!byRole.has(key))byRole.set(key,[]);
        byRole.get(key).push(row);
      }
    }
  }
  const roles=[],counts={none:0,single:0,multi:0},included=new Set();
  for(const [name,rows] of byRole){
    const stats=totals(rows);
    const coverage=risk[Math.min(stats.eligibleNodes,2)];
    if(view==='roles'&&status&&status!==coverage)continue;
    roles.push({role:name,...stats,coverage});
    counts[coverage]++;
    if(view==='roles')for(const row of rows)included.add(row);
  }
  if(view==='roles')roles.sort((a,b)=>risk.indexOf(a.coverage)-risk.indexOf(b.coverage)||compare(a.role,b.role));
  const matched=view==='roles'?members.filter(row=>included.has(row)):members;
  const {eligibleNodes,readyNodes,...summary}=totals(matched);
  const start=(page-1)*pageSize,end=start+pageSize;
  const items=view==='roles'?roles.slice(start,end):members.slice(start,end).map(describe);
  return {now,view,page,pageSize,unreportedNodes,total:view==='roles'?roles.length:members.length,
    summary:{...summary,roles:roles.length,...counts},items};
}
