import {createHash} from 'node:crypto';
import {availableAgent,desktopLocks,dispatchLoad,inPreferenceWindow} from './routing.mjs';
import {dispatchLimits} from './resource-policy.mjs';

const priorities=['pinned','uncovered','busy','covered'];
const cap=100;

// claim() first expires these records. Model its cutoffs without updating
// jobs, consuming an approval or advancing the scheduler during a preview.
function waiting(p,now){
  let joins='',criteria='';
  const args=[];
  if(p.apps){
    joins+=' LEFT JOIN app_jobs x ON x.job=j.id LEFT JOIN apps a ON a.id=x.appId';
    criteria+=` AND (x.job IS NULL OR (a.secret IS NOT NULL AND a.revokedAt IS NULL AND a.expiresAt>?
      AND j.createdAt>?-CASE WHEN j.status='pending' THEN 3600000 ELSE 86400000 END))`;
    args.push(now,now);
  }
  if(p.trials){
    joins+=' LEFT JOIN trial_items t ON t.jobId=j.id';
    criteria+=' AND (t.waitingUntil IS NULL OR t.waitingUntil>?)';
    args.push(now);
  }
  if(p.schedules){
    joins+=' LEFT JOIN schedule_runs s ON s.jobId=j.id';
    criteria+=' AND (s.waitingUntil IS NULL OR s.waitingUntil>?)';
    args.push(now);
  }
  const rows=p.sql(`SELECT ${p.handoffs?'(SELECT binary FROM handoff_jobs WHERE job=j.id)':'NULL'} needsFiles,
      j.id,j.agent,coalesce(j.pin,'') pin,coalesce(j.tag,'') tag,j.attempts,j.node,j.updatedAt,
      r.job IS NOT NULL byRole,g.owner,g.allowed,g.department,coalesce(q.skill,'') skill,q.desktop
    FROM jobs j LEFT JOIN routing r ON r.job=j.id LEFT JOIN grants g ON g.job=j.id
      LEFT JOIN requirements q ON q.job=j.id`+joins+
    ' WHERE j.status=?'+criteria+' ORDER BY j.createdAt,j.id');
  return status=>rows.iterate(status,...args);
}

function routing(nodes,selected,locked,dispatch){
  // A selected device may have stopped accepting new work already. Ignore
  // only that intake switch, never a health, authorization or policy failure.
  const live=nodes.filter(n=>n.online && !n.maintenance && n.ready!==false && (!n.paused || selected.has(n.id)))
    .sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0);
  const sources=live.filter(n=>selected.has(n.id)),others=live.filter(n=>!selected.has(n.id));
  const cache=new Map();
  function eligible(n,j,allowed){
    if((allowed && !allowed.has(n.id)) || (j.department && j.department!==n.department) ||
      (j.needsFiles&&!n.machine?.acceptsAttachments) || (j.tag && !n.tags.includes(j.tag)))return null;
    const probe={},agent=availableAgent(n,j,probe);
    // probe.skilled stays true when every matching agent is at its cap.
    if(!probe.skilled)return null;
    return !!agent && n.active<n.slots && (!j.desktop || !locked.has(n.id));
  }
  return j=>{
    const key=JSON.stringify([j.agent,j.byRole,j.pin,j.tag,j.skill,j.desktop,j.department,j.allowed,j.needsFiles]);
    if(cache.has(key))return cache.get(key);
    const allowed=j.allowed?new Set(JSON.parse(j.allowed)):null;
    // Check the selected machines first, so unrelated requests never trigger
    // a search through all possible alternatives.
    const affected=j.pin?[j.pin]:sources.filter(n=>eligible(n,j,allowed)!==null).map(n=>n.id);
    let match=null;
    if(affected.length){
      const spares=[],free=[];
      if(!j.pin)for(const n of others){
        const ready=eligible(n,j,allowed);
        if(ready===null)continue;
        spares.push([n.id,ready]);
        if(ready)free.push(n);
      }
      // Keep the load preference advisory. The confirmation is tied to the
      // actual sets of eligible and idle machines, not live CPU fluctuations.
      const fingerprint=createHash('sha256').update(JSON.stringify([key,affected,spares])).digest('hex');
      free.sort((a,b)=>dispatchLoad(a,dispatch)-dispatchLoad(b,dispatch));
      match={status:j.pin?'pinned':free.length?'covered':spares.length?'busy':'uncovered',
        alternatives:spares.length,first:free[0]?.id??null,second:free[1]?.id??null,fingerprint};
    }
    if(cache.size>=4096)cache.clear();
    cache.set(key,match);
    return match;
  };
}

export function maintenanceImpact(pool,nodes,selected,user){
  let restricted=0;
  const now=pool.clock(),summary={queued:0,pending:0,schedules:0,pinned:0,covered:0,busy:0,uncovered:0};
  const digest=createHash('sha256').update(JSON.stringify([...selected].sort()));
  const groups=Object.fromEntries(priorities.map(status=>[status,[]]));
  const dispatch=dispatchLimits(pool);
  const route=routing(nodes,selected,desktopLocks(pool),dispatch);
  const actors=new Map();
  function authorized(j,plan){
    if(!plan && j.attempts)return !pool.retryBlocked(j.id,'queued');
    if(!plan && !j.owner?.startsWith('user:'))return true;
    const id=plan?j.owner:j.owner.slice(5);
    if(!actors.has(id))actors.set(id,pool.access?.identity(id));
    const actor=actors.get(id);
    if(!actor || !pool.access.allowed(actor,j))return false;
    // The task keeps its original department, a plan uses current membership.
    const department=actor.role==='employee'?actor.department:null;
    if(plan)j.department=department;
    return (j.department||null)===department;
  }
  function inspect(kind,j){
    if(j.pin && !selected.has(j.pin))return;
    const plan=kind==='schedule';
    j.byRole=!!j.byRole;
    j.desktop=!!j.desktop;
    if(!authorized(j,plan))return;
    const match=route(j);
    if(!match)return;
    const {status,alternatives,first,second,fingerprint}=match;
    summary[plan?'schedules':kind]++;
    summary[status]++;
    digest.update(JSON.stringify([kind,j.id,j.owner,j.attempts,j.node,j.updatedAt,j.revision,j.nextAt,fingerprint]));
    // Operators must confirm the complete impact, including plans whose
    // individual details are accessible only to the owner and administrators.
    if(plan && user?.role==='operator' && j.owner!==user.id){restricted++;return;}
    if(groups[status].length>=cap)return;
    // Use the same retry preference window as claim().
    const candidate=second && j.node===first && inPreferenceWindow(now,j.updatedAt,dispatch)?second:first;
    groups[status].push({kind,id:j.id,agent:j.agent,byRole:j.byRole,pin:j.pin,tag:j.tag,skill:j.skill,
      desktop:j.desktop,nextAt:j.nextAt??null,status,alternatives,candidate});
  }
  if(selected.size){
    const rows=waiting(pool,now);
    for(const kind of ['queued','pending'])for(const j of rows(kind))inspect(kind,j);
    if(pool.schedules){
      const plans=pool.sql(`SELECT id,owner,revision,agent,byRole,pin,nextAt,'' tag,'' skill FROM schedules
        WHERE status='active' ORDER BY nextAt,id`);
      for(const row of plans.iterate())inspect('schedule',row);
    }
  }
  return {summary,restricted,items:priorities.flatMap(status=>groups[status]).slice(0,cap),revision:digest.digest('hex')};
}
