import {check,validId} from './pool.mjs';

const day=86400_000, size=20;
const groups=['review','running','queued','replayed','failed','succeeded'];
const replay="outcome='uncertain' AND requeued=1";

export function prepareImpact(p){
  p.db.exec(`
    CREATE INDEX IF NOT EXISTS jobs_by_target ON jobs(pin,updatedAt,id) WHERE status='queued' AND pin<>'';
    CREATE INDEX IF NOT EXISTS jobs_by_result ON jobs(status,node,updatedAt,id);
    CREATE INDEX IF NOT EXISTS replay_dates ON job_attempts(endedAt,node) WHERE ${replay};
  `);
}

// Count jobs against their present owner. A queued retry may still have the old
// node stored on jobs for load balancing. Only pin is binding in that state.
function workByNode(p,now){
  const rows=new Map();
  for(const {node,kind,n} of p.sql(`
    SELECT pin node,'queued' kind,count(*) n FROM jobs WHERE status='queued' AND pin<>'' GROUP BY pin
    UNION ALL SELECT node,'review',count(*) FROM jobs WHERE status='review' AND node<>'' GROUP BY node
    UNION ALL SELECT node,'replayed',count(*) FROM job_attempts WHERE ${replay}
      AND endedAt BETWEEN ? AND ? GROUP BY node`).all(now-day,now)){
    if(!rows.has(node))rows.set(node,{queued:0,review:0,replayed:0});
    rows.get(node)[kind]=n;
  }
  return rows;
}
function describe(n,now,work){
  // Keep explicit pauses and maintenance visible after a heartbeat resumes.
  const reasons=[];
  if(!n.online)reasons.push('offline');
  else if(!n.ready){
    if(n.delivery?.blocked)reasons.push(n.delivery.fault?'outbox':'draining');
    else if(!n.machine)reasons.push('inventory');
    else if(!n.machine.checkedAt || Math.abs(now-n.machine.checkedAt)>=90_000)reasons.push('stale');
    else if(!n.machine.gateway)reasons.push('gateway');
    else if(!n.agents.length)reasons.push('agents');
    else reasons.push('probe');
  }
  if(n.maintenance)reasons.push('maintenance');
  if(n.paused)reasons.push('paused');
  return {id:n.id,name:n.name,resourceGroup:n.group,lastSeen:n.lastSeen,checkedAt:n.machine?.checkedAt??null,reasons,
    counts:{running:n.active,...(work??{queued:0,review:0,replayed:0})}};
}

export function affected(p,nodes=p.nodes(),now=p.clock()){
  const work=workByNode(p,now);
  const items=nodes.map(n=>describe(n,now,work.get(n.id))).filter(({reasons,counts:c})=>
    c.review || c.replayed || (reasons.length && (c.queued || c.running)));
  items.sort((a,b)=>b.counts.review-a.counts.review || b.counts.replayed-a.counts.replayed ||
    b.counts.running-a.counts.running || b.counts.queued-a.counts.queued || a.id.localeCompare(b.id));
  return {now,items};
}

export function impactSummary(p,nodes,now){
  const {items}=affected(p,nodes,now);
  const result={nodes:items.length,review:0,replayed:0,queued:0,running:0};
  for(const {counts,reasons} of items){
    result.review+=counts.review;
    result.replayed+=counts.replayed;
    if(reasons.length){
      result.queued+=counts.queued;
      result.running+=counts.running;
    }
  }
  return result;
}

// A replay is a historical execution event, not a terminal job status. Keep
// it visible even after the job succeeds elsewhere. Never expose the lease.
export function impact(p,id,params){
  check([...params.keys()].every(k=>['group','after'].includes(k)&&params.getAll(k).length===1),'未知或重复的筛选条件');
  const selected=params.get('group');
  check(!params.has('group')||groups.includes(selected),'请选择有效的任务分类');
  check(!params.has('after')||selected,'翻页时请保留原分类');
  const n=validId(id)&&p.nodes().find(n=>n.id===id);
  check(n,'未找到设备，请刷新后重试',404);
  const now=p.clock();
  const device=describe(n,now,workByNode(p,now).get(id));
  const counts=device.counts;
  for(const status of ['failed','succeeded']){
    counts[status]=p.sql('SELECT count(*) n FROM jobs WHERE status=? AND node=? AND updatedAt BETWEEN ? AND ?')
      .get(status,id,now-day,now).n;
  }
  const group=selected||groups.find(k=>counts[k])||'running';
  const historical=group==='replayed', pinned=group==='queued', recent=group==='succeeded'||group==='failed';
  const order=recent||historical?'DESC':'ASC';
  const values=historical?[id,now-day,now]:[group,id];
  if(recent)values.push(now-day,now);
  let after='';
  if(params.has('after')){
    const m=/^(\d{1,16})\.([\w-]{1,64})(?:\.([1-9]\d{0,15}))?$/.exec(params.get('after'));
    check(m&&Number.isSafeInteger(+m[1])&&validId(m[2])&&
      (historical?Number.isSafeInteger(+m[3]):m[3]===undefined),'翻页位置无效');
    values.push(+m[1],m[2]);
    if(historical){
      values.push(+m[3]);
      after=' AND (a.endedAt,a.jobId,a.attempt)<(?,?,?)';
    }else after=' AND (j.updatedAt,j.id)'+(recent?'<':'>')+'(?,?)';
  }
  const query=historical?
    `SELECT j.id,j.status,a.attempt,a.agent,a.endedAt at FROM job_attempts a JOIN jobs j ON j.id=a.jobId
      WHERE ${replay} AND a.node=? AND a.endedAt BETWEEN ? AND ?`+after+' ORDER BY a.endedAt DESC,a.jobId DESC,a.attempt DESC':
    `SELECT j.id,j.status,j.agent,j.attempts,j.updatedAt at,r.job IS NOT NULL byRole,
        CASE WHEN j.status='queued' THEN NULL ELSE coalesce(r.assignedAgent,j.agent) END assignedAgent
      FROM jobs j LEFT JOIN routing r ON j.id=r.job WHERE j.status=? AND `+(pinned?'j.pin':'j.node')+'=?'+
      (recent?' AND j.updatedAt BETWEEN ? AND ?':'')+after+' ORDER BY j.updatedAt '+order+',j.id '+order;
  const jobs=p.sql(query+' LIMIT ?').all(...values,size+1);
  const more=jobs.length>size;
  if(more)jobs.pop();
  if(!historical)for(const row of jobs)row.byRole=!!row.byRole;
  const last=jobs.at(-1);
  return {now,...device,group,jobs,nextAfter:more?last.at+'.'+last.id+(historical?'.'+last.attempt:''):null};
}
