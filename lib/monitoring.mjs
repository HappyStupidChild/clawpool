// All labels except the existing, validated node IDs have a fixed set of values.
import {isReleaseVersion,releaseVersion} from './protocol.mjs';
import {slotBudget} from './routing.mjs';

const statuses=['pending','queued','running','review','succeeded','failed','cancelled'];
const scheduleStates=['active','paused','review','finished','archived'];

export function snapshotHealth(pool) {
  // Use insertion order across restores and clock changes. Never read event details.
  const latest=pool.sql(`SELECT rowid,at FROM events
    WHERE kind IN ('备份完成','备份失败','灾备恢复') AND kind=? ORDER BY rowid DESC LIMIT 1`);
  const cleared=pool.sql("SELECT rowid FROM events WHERE kind='定时副本已清空' ORDER BY rowid DESC LIMIT 1").get();
  const restored=Math.max(latest.get('灾备恢复')?.rowid??0,cleared?.rowid??0);
  const success=latest.get('备份完成');
  const lastSuccess=success?.rowid>restored?success.at:null;
  const lastFailed=latest.get('备份失败')?.rowid>Math.max(restored,success?.rowid??0);
  const intervalSeconds=pool.snapshotIntervalSeconds??null;
  const enabled=intervalSeconds>0;
  const age=pool.clock()-lastSuccess;
  return {enabled,lastSuccess,lastFailed,overdue:enabled && (lastSuccess===null || age<0 || age>2*intervalSeconds*1000),intervalSeconds};
}

export function capacity(node) {
  if(!node.online || node.paused || node.maintenance || node.ready===false) return 0;
  const free=Math.max(0,node.slots-node.active);
  if(!node.machine) return node.agents.length?free:0;
  const allowed=new Set(node.agents),countFree=slotBudget(node,free);
  let agentSlots=0;
  for(const a of node.machine.agents) {
    if(allowed.delete(a.id)) agentSlots+=countFree(a,Math.max(0,(a.policy?.limit??node.slots)-(a.active??0)));
  }
  return Math.min(free,agentSlots);
}

export function metrics(pool) {
  const lines=[],now=pool.clock();
  const age=at=>at==null?0:Math.max(0,(now-at)/1000);
  function gauge(name,help,value,label) {
    const key='clawpool_'+name;
    lines.push('# HELP '+key+' '+help,'# TYPE '+key+' gauge');
    if(label) {
      for(const [id,v] of Object.entries(value)) lines.push(key+'{'+label+'="'+id+'"} '+(+v));
    } else lines.push(key+' '+(+value));
  }

  // The console pages cap results. Read counts from the complete database instead.
  const rows=pool.sql('SELECT status,count(*) n FROM jobs GROUP BY status').all();
  const counts=new Map(rows.map(row=>[row.status,row.n]));
  const jobs=Object.fromEntries(statuses.map(s=>[s,counts.get(s)??0]));
  const oldest=pool.sql('SELECT min(updatedAt) at FROM jobs WHERE status=?');
  gauge('jobs','Stored jobs by current status, including historical records.',jobs,'status');
  gauge('queue_oldest_seconds','Longest wait since entering the current queue, excluding previous attempts.',age(oldest.get('queued').at));
  const has=pool.sql("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?");
  // Include attempts on retired Macs, even after a later attempt succeeds.
  // Missing trace storage indicates unavailable evidence, not a measured zero.
  if(has.get('job_attempts')){
    const replays=pool.sql(`SELECT count(*) n FROM job_attempts
      WHERE outcome='uncertain' AND requeued=1 AND endedAt BETWEEN ? AND ?`).get(now-86400_000,now);
    gauge('uncertain_replays_24h','Attempts automatically requeued after an uncertain outcome in the last 24 hours.',replays.n);
  }
  if(has.get('late_reports')){
    const reports=pool.sql('SELECT count(*) n FROM late_reports WHERE receivedAt BETWEEN ? AND ?').get(now-86400_000,now);
    gauge('late_reports_24h','Late result reports accepted in the last 24 hours, independent of job status.',reports.n);
  }
  if(pool.ledger && has.get('ledger_entries') && has.get('usage_runs') && has.get('job_attempts')){
    // Count received attempts by receipt time. Never reprice using today's
    // rates or expose rate, model, department, owner or job dimensions.
    const since=now-86400_000;
    const {n,...known}=pool.sql(`SELECT count(*) n,
      count(*) FILTER(WHERE e.jobId IS NULL) legacy,
      count(*) FILTER(WHERE e.costUsd IS NOT NULL AND e.priceState='priced') priced,
      count(*) FILTER(WHERE e.costUsd IS NULL AND e.priceState='missing_rate') missing_rate,
      count(*) FILTER(WHERE e.costUsd IS NULL AND e.priceState='incomplete_usage') incomplete_usage,
      count(*) FILTER(WHERE e.costUsd IS NULL AND e.priceState='overflow') overflow
      FROM usage_runs u LEFT JOIN ledger_entries e USING(jobId,attempt)
      WHERE u.recordedAt BETWEEN ? AND ?`).get(since,now);
    const other=n-Object.values(known).reduce((a,b)=>a+b,0);
    // An ended attempt without a receipt has only its end time. A late
    // receipt removes this gap even if a newer attempt has already finished.
    const unreported=pool.sql(`SELECT count(*) n FROM job_attempts a LEFT JOIN usage_runs u USING(jobId,attempt)
      WHERE a.endedAt BETWEEN ? AND ? AND u.jobId IS NULL`).get(since,now).n;
    gauge('usage_24h','Usage reports by pricing status and ended attempts still lacking a report in the last 24 hours.',
      {...known,other,unreported},'state');
  }
  // Use the same calendar, thresholds and cache as the controller. Never
  // turn new summary fields into labels or publish department names or spend.
  const budget=pool.budgets?.summary();
  if(budget){
    const {configured,warning,exceeded,incomplete}=budget;
    const counts={configured,warning,exceeded,incomplete};
    if(Object.values(counts).every(n=>Number.isSafeInteger(n) && n>=0) &&
        warning+exceeded<=configured && incomplete<=configured)
      gauge('budget_departments','Departments with monthly budgets in Asia/Shanghai. Incomplete data can overlap either threshold.',
        counts,'state');
  }
  // A standalone Pool or an older database cannot attest that scheduling
  // is running. Leave missing telemetry distinct from an idle scheduler.
  if(pool.schedules && has.get('schedules')) {
    const rows=pool.sql(`SELECT status,count(*) n,count(*) FILTER(WHERE nextAt<=?) due,min(nextAt) oldest
      FROM schedules GROUP BY status`).all(now);
    const plans=new Map(rows.map(row=>[row.status,row]));
    const active=plans.get('active');
    gauge('schedules','Stored schedules by current state, including archived plans.',
      Object.fromEntries(scheduleStates.map(s=>[s,plans.get(s)?.n??0])),'state');
    gauge('schedule_due','Active schedules due for processing, counted once per plan.',active?.due??0);
    gauge('schedule_oldest_seconds','Longest delay processing a due active schedule, before job creation.',age(active?.oldest));
    if(has.get('schedule_runs') && pool.schedules.expiryReason) {
      // Use dueAt rather than mutable job timestamps. A restored or manually
      // cancelled job must not be counted as a queue expiry.
      const rows=pool.sql(`SELECT r.jobId IS NULL skipped,
        r.reason=? AND j.status='cancelled' expired,j.status,count(*) n
        FROM schedule_runs r LEFT JOIN jobs j ON j.id=r.jobId
        WHERE r.dueAt BETWEEN ? AND ? GROUP BY skipped,expired,j.status`)
        .all(pool.schedules.expiryReason,now-86400_000,now);
      const runs=Object.fromEntries(['skipped','expired',...statuses,'other'].map(s=>[s,0]));
      for(const {skipped,expired,status,n} of rows) {
        const state=skipped?'skipped':expired?'expired':statuses.includes(status)?status:'other';
        runs[state]+=n;
      }
      gauge('schedule_runs_24h','Recorded triggers due in the last 24 hours by current outcome. Expiries exclude other cancellations.',
        runs,'state');
    }
  }
  const ops=has.get('operations')?pool.sql(`SELECT count(*) FILTER(WHERE status='pending') pending,
    min(updatedAt) FILTER(WHERE status='pending') at,count(*) FILTER(WHERE status='review') review
    FROM operations WHERE status IN ('pending','review')`).get():{pending:0,review:0,at:null};
  const workflow=has.get('workflows')?pool.sql("SELECT count(*) n FROM workflows WHERE status='review'").get().n:0;
  gauge('review','Records requiring human review. Jobs can also belong to workflows.',
    {job:jobs.review,operation:ops.review,workflow},'kind');
  gauge('approvals','Requests awaiting approval.',{app:jobs.pending,operation:ops.pending},'kind');
  gauge('approval_oldest_seconds','Age of the oldest pending approval by kind.',
    {app:age(oldest.get('pending').at),operation:age(ops.at)},'kind');

  const allNodes=pool.nodes();
  const plans=pool.blueprints?.summary(allNodes)??{assigned:0,drift:0,unavailable:0};
  gauge('blueprint_agents','Assignments, policy or skill mismatches, and blocked agents. Counts may overlap.',plans,'state');
  const nodes=allNodes.filter(n=>(!pool.enabled || pool.enabled.has(n.id)) && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(n.id));
  const registered=pool.enabled?.size??nodes.length;
  // Report the last known comparison, even while a Worker is offline.
  // A registration (or recovery) without a heartbeat has no version evidence.
  const versions={current:0,mismatch:0,unknown:0,unseen:registered};
  for(const {lastSeen,workerVersion} of nodes){
    if(!lastSeen)continue;
    versions.unseen--;
    if(!isReleaseVersion(workerVersion))versions.unknown++;
    else if(workerVersion===releaseVersion)versions.current++;
    else versions.mismatch++;
  }
  gauge('worker_versions','Registered Workers by version compared with this controller at their last heartbeat.',versions,'state');
  // Count registered nodes, including those with no accepted heartbeat. An
  // incumbent may still be online while another Worker repeatedly fails.
  // A bare Pool has no authenticated heartbeat history to measure.
  if(pool.workerConnections && pool.enabled){
    const recent=pool.workerConnections.snapshot(pool.enabled,now);
    let repeating=0,recovered=0;
    for(const row of recent){
      if(row.recoveredAt!==null)recovered++;
      else if(row.lastAt-row.firstAt>=60_000 && now-row.lastAt<30_000)repeating++;
    }
    gauge('worker_heartbeats','Registered nodes with rejected heartbeats in the last 30 minutes of this process. Repeating and recovered are subsets of recent.',
      {recent:recent.length,repeating,recovered},'state');
  }
  // Use the last report even when a Mac disconnects. Missing reports, including
  // before the first heartbeat, cannot be interpreted as a healthy empty queue.
  const delivery={reported:0,unknown:registered,blocked:0,fault:0};
  let pending=0,expired=0,oldestAge=0;
  for(const {delivery:d} of nodes){
    if(!d)continue;
    delivery.reported++;
    delivery.unknown--;
    if(d.blocked || d.fault)delivery.blocked++;
    if(d.fault)delivery.fault++;
    pending+=d.pending;
    expired+=d.expired;
    if(d.pending)oldestAge=Math.max(oldestAge,age(d.oldestAt));
  }
  gauge('delivery_nodes','Enrolled nodes by last delivery report. Faults are a subset of blocked nodes.',delivery,'state');
  gauge('delivery_pending','Results awaiting acknowledgement in the last reported worker queues.',pending);
  gauge('delivery_oldest_seconds','Age of the oldest reported pending result, or zero if none is known.',oldestAge);
  gauge('delivery_expired','Sum of last reported expiry counts. May decrease when nodes or reports change.',expired);
  const online=nodes.filter(n=>n.online).length;
  const slots=nodes.map(capacity);
  const available=slots.filter(n=>n>0).length;
  gauge('nodes','Fleet counts. Available nodes have at least one free permitted agent slot.',
    {registered,online,offline:registered-online,available},'state');
  gauge('available_slots','Free slots after node and agent limits, before task-specific restrictions.',
    slots.reduce((a,b)=>a+b,0));
  const fields={
    online:'Last heartbeat is current.', paused:'Scheduling is paused.', active:'Running jobs.',
    slots:'Effective node slot limit.', cpu:'Last reported CPU usage in percent.',
    memory:'Last reported memory usage in percent.', ready:'Agent readiness check passed.',
    maintenance:'Scheduling blocked by maintenance.'
  };
  for(const [name,help] of Object.entries(fields)) {
    const values=nodes.map(n=>[n.id,n[name]??(name==='ready'?n.online && n.agents.length>0:false)]);
    gauge('node_'+name,help,Object.fromEntries(values),'node');
  }

  // Report only the leaf loaded by each native HTTPS listener. Never infer a
  // certificate from an advertised URL or read replacement files on a scrape.
  if(!pool.demo && Array.isArray(pool.tlsCertificates)){
    const start={},end={},remaining={},valid={};
    for(const kind of ['WORKER','APP','MOBILE']){
      const cert=pool.tlsCertificates.find(c=>c?.kind===kind);
      if(!cert)continue;
      const {validFrom,validTo}=cert,id=kind.toLowerCase();
      if(!Number.isSafeInteger(validFrom)||!Number.isSafeInteger(validTo)||validFrom>=validTo)continue;
      start[id]=validFrom/1000;
      end[id]=validTo/1000;
      remaining[id]=(validTo-now)/1000;
      valid[id]=validFrom<=now && now<validTo;
    }
    if(Object.keys(valid).length){
      gauge('tls_certificate_not_before_timestamp_seconds','Native HTTPS leaf certificate notBefore as Unix time.',start,'kind');
      gauge('tls_certificate_not_after_timestamp_seconds','Native HTTPS leaf certificate notAfter as Unix time.',end,'kind');
      gauge('tls_certificate_remaining_seconds','Time to native HTTPS leaf expiry on the controller clock. Negative after expiry.',remaining,'kind');
      gauge('tls_certificate_valid','One if the controller clock is within the native HTTPS leaf validity window.',valid,'kind');
    }
  }

  const drill=pool.rehearsalStatus?.();
  if(drill){
    gauge('rehearsal_automatic','Automatic recovery drill after backup.',drill.enabled);
    gauge('rehearsal_replica_configured','An external replica directory or identifier is configured.',drill.replica);
    const finished=drill.items.find(i=>i.stage!=='running');
    gauge('rehearsal_last_failed','Most recent completed recovery rehearsal failed.',
      !!finished&&finished.stage!=='ok');
    gauge('rehearsal_snapshot_timestamp_seconds','Creation time of the last successfully rehearsed snapshot or zero.',
      (drill.last?.createdAt??0)/1000);
  }
  const health=snapshotHealth(pool);
  gauge('snapshot_interval_seconds','Configured snapshot period, or zero if disabled.',health.intervalSeconds??0);
  gauge('snapshot_last_success_timestamp_seconds','Last success after the latest restore, or zero if none.',
    (health.lastSuccess??0)/1000);
  gauge('snapshot_last_failed','Most recent snapshot attempt failed since the latest restore.',health.lastFailed);
  gauge('snapshot_overdue','Scheduled snapshot missing, older than two periods, or dated in the future.',health.overdue);
  return lines.join('\n')+'\n';
}
