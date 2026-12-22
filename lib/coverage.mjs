import {check,validId} from './pool.mjs';
import {submissionQuota} from './mcp.mjs';
import {dispatchSnapshot,assessRoute,routeOrder} from './preflight.mjs';

const pageSize=20;
const filters=['lost','affected','unavailable','single','multiple','ready','busy','quota','approval'];

function criteria({q='',owner='',kind='',target='',filter='',exclude=[],page=1,...extra}){
  check(!Object.keys(extra).length && Number.isSafeInteger(page) && page>=1 && page<=1_000_000 &&
    (owner===''||validId(owner)) && ['','employee','application'].includes(kind) &&
    ['','role','agent'].includes(target) && (filter===''||filters.includes(filter)),
    '请核对授权覆盖的筛选条件和页码');
  check(typeof q==='string' && q.isWellFormed() && q.length<=120 && !/[\x00-\x1f\x7f]/.test(q),
    '请检查搜索词，最多 120 个字符');
  check(Array.isArray(exclude) && exclude.length<=50 && exclude.every(validId) &&
    new Set(exclude).size===exclude.length,'请选择最多 50 台不同的已登记设备');
  return {q:q.trim().toLowerCase(),owner,kind,target,filter,exclude,page};
}

// Only current employee targets and published application capabilities.
// Emit only routing fields and counters, never prompts, descriptions or credentials.
function* grants(p,now,{kind,owner}){
  if(kind!=='application'){
    for(const u of p.access.users()){
      if(u.role!=='employee'||(owner && owner!==u.id))continue;
      for(const byRole of [false,true]){
        for(const agent of new Set(byRole?u.roles:u.agents)){
          if(!p.access.allowed(u,{agent,byRole}))continue;
          yield {allowed:null,owner:u.id,item:{kind:'employee',department:u.department,capability:'',
            agent,byRole,tag:'',skill:'',desktop:false,approval:false,limits:null,quota:false}};
        }
      }
    }
  }
  if(kind==='employee')return;
  const apps=p.sql(`SELECT id,dailyLimit,maxActive,capabilities,submissionsPaused FROM apps
    WHERE revokedAt IS NULL AND secret IS NOT NULL AND expiresAt>? ORDER BY id`);
  for(const app of apps.iterate(now)){
    if(owner && owner!==app.id)continue;
    const limits=p.apps.limits(app,now);
    const quota=submissionQuota(limits,now).blockers.length>0;
    for(const c of JSON.parse(app.capabilities)){
      yield {allowed:c.nodes,owner:app.id,item:{kind:'application',department:'',capability:c.id,
        agent:c.agent,byRole:!!c.byRole,tag:c.tag||'',skill:c.skill||'',desktop:!!c.desktop,
        approval:!!c.approval,limits,quota,...(app.submissionsPaused?{submissionsPaused:true}:{})}};
    }
  }
}

// A saturated Mac can still provide coverage once a slot frees up. Multiple
// eligible agents on a single Mac share that failure domain and its slot limit.
function summarize(options){
  let ready=0,busy=0,freeSlots=0,only='',best;
  for(const option of options){
    if(!best||routeOrder.indexOf(option.cause)<routeOrder.indexOf(best.cause))best=option;
    if(option.availability==='unavailable')continue;
    only=option.id;
    if(option.availability==='ready')ready++;
    else busy++;
    freeSlots+=option.freeSlots;
  }
  const eligible=ready+busy;
  return {eligible,ready,busy,freeSlots,only:eligible===1?only:'',
    availability:ready?'ready':busy?'busy':'unavailable',
    reason:best?.reason??'范围内没有设备',action:best?.action??'请核对部门、应用设备范围和接入登记'};
}

function routeCheck(snapshot,excluded){
  const cache=new Map();
  return (item,allowed)=>{
    const {department,agent,byRole,tag,skill,desktop}=item;
    const key=JSON.stringify([item.kind,department,agent,byRole,tag,skill,desktop,allowed]);
    if(cache.has(key))return cache.get(key);
    // Project both views from the SAME preflight result. No pause, expiry,
    // reservation, quota consumption or second read of a live roster.
    const {options}=assessRoute(snapshot,item,{allowed,department,detail:false});
    const current=summarize(options);
    const after=excluded.size?summarize(options.filter(o=>!excluded.has(o.id))):current;
    const affected=current.eligible>after.eligible,lost=affected&&!after.eligible;
    if(lost && options.every(o=>excluded.has(o.id))){
      after.reason='若暂停所选设备，授权范围内将没有其他设备';
      after.action='请保留匹配的设备，或先准备其他已授权的接单设备';
    }
    const report={current,after,lost,affected};
    // Employee rows within a department differ only in owner for this key.
    // Application capabilities, limits and approval flags are never shared.
    const result={report,employee:item.kind==='employee'?{...item,...report}:null};
    if(cache.size>=4096)cache.clear();
    cache.set(key,result);
    return result;
  };
}

export function grantCoverage(p,user,body){
  check(user?.role==='admin','仅管理员可查看授权覆盖',403);
  const input=criteria(body);
  const {q,target,filter,exclude,page}=input;
  check(exclude.every(id=>p.enabled.has(id)),'所选设备的登记状态已变化，请刷新后重新选择',409);
  const snapshot=dispatchSnapshot(p);
  const route=routeCheck(snapshot,new Set(exclude));
  const counts={all:0,employees:0,applications:0,...Object.fromEntries(filters.map(k=>[k,0]))};
  // Stream by owner for distinct counts. Keep references only through the
  // requested page per rank, then materialize just the rows on that page.
  const groups=Array.from({length:4},()=>({owners:[],rows:[]}));
  let previousOwner='',previousKind='';
  for(const {allowed,item,owner} of grants(p,snapshot.now,input)){
    if(target && item.byRole!==(target==='role'))continue;
    if(q && ![owner,item.department,item.capability,item.agent,item.skill,item.tag].some(s=>s.toLowerCase().includes(q)))continue;
    if(previousOwner!==owner||previousKind!==item.kind){
      counts[item.kind==='employee'?'employees':'applications']++;
      previousOwner=owner;
      previousKind=item.kind;
    }
    const {report,employee}=route(item,allowed);
    const {after,lost,affected}=report;
    const flags=[after.availability];
    if(lost)flags.push('lost');
    if(affected)flags.push('affected');
    if(after.eligible)flags.push(after.eligible===1?'single':'multiple');
    if(item.quota)flags.push('quota');
    if(item.approval)flags.push('approval');
    counts.all++;
    for(const key of flags)counts[key]++;
    if(filter&&!flags.includes(filter))continue;
    const group=groups[lost?0:!after.eligible?1:after.eligible===1?2:3];
    if(group.rows.length<page*pageSize){
      group.owners.push(owner);
      group.rows.push(employee??{...item,...report});
    }
  }
  const total=filter?counts[filter]:counts.all;
  let offset=(page-1)*pageSize;
  const items=[];
  for(const {owners,rows} of groups){
    for(let i=offset;i<rows.length&&items.length<pageSize;i++)items.push({owner:owners[i],...rows[i]});
    offset=Math.max(0,offset-rows.length);
    if(items.length===pageSize)break;
  }
  return {now:snapshot.now,demo:p.demo,exclude,page,pageSize,total,counts,items};
}
