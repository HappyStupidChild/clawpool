import {createHash} from 'node:crypto';
import {agentBlock,assessNode} from './preflight.mjs';

// A batch never repeats a (Mac, Agent) pair. Its sequence, unlike a timestamp,
// is strictly ordered. History survives a changed target or a restore. Only a
// live trial_head can certify the current configuration. Never project output,
// prompts, operator identities or request IDs into the inspection report.
export function latestTrials(pool){
  const rows=pool.sql(`WITH latest AS (
      SELECT j.pin AS mac,j.agent,max(t.batch) AS batch
      FROM trial_items t JOIN jobs j ON j.id=t.jobId
      GROUP BY j.pin,j.agent
    )
    SELECT l.mac,l.agent,t.jobId,t.matched,j.status,j.updatedAt,
      h.jobId IS NOT NULL AS currentTarget, j.node=l.mac AS exactWorker
    FROM latest l JOIN trial_items t ON t.batch=l.batch
      JOIN jobs j ON j.id=t.jobId AND j.pin=l.mac AND j.agent=l.agent
      LEFT JOIN trial_heads h ON h.node=l.mac AND h.agent=l.agent AND h.jobId=t.jobId`).all();
  return new Map(rows.map(r=>[r.mac+'/'+r.agent,r]));
}

// The richer preview binds consent to the last observed trial as well as
// the target. An intervening trial can finish before the second operator
// confirms, even in the same millisecond. A repeat receipt uses its stored
// version and never needs to match today's state.
export function observedTrialVersion(target,row){
  return createHash('sha256').update(JSON.stringify(['trial/v2',target,row?.jobId,
    row?.status,row?.matched,row?.currentTarget,row?.updatedAt])).digest('hex');
}

function state(row,now,windowMs){
  if(!row)return 'missing';
  // Changing the model while a job is running invalidates future evidence,
  // but does not release the original job or a pending manual review.
  if(['queued','running','review'].includes(row.status))return row.status;
  if(!row.currentTarget)return 'changed';
  if(row.status!=='succeeded')return row.status;
  if(!row.exactWorker||row.matched!==1)return 'mismatch';
  return row.updatedAt>now||row.updatedAt<now-windowMs?'expired':'passed';
}

// Opt-in only. The CLI, general state polling, and anonymized downloads
// retain their original shape. The coverage includes excluded members, but
// never adds them to the report's eligibility set or acceptance denominator.
export function attachTrialCoverage(pool,report,nodes,now){
  const latest=latestTrials(pool),policies=pool.fleet.policies();
  const index=new Map(nodes.map(n=>[n.id,n]));
  for(const entry of report.nodes){
    entry.coverage=[];
    const node=pool.enabled.has(entry.id)&&index.get(entry.id);
    if(!node?.machine)continue;
    const usable=new Map(entry.agents.map(a=>[a.id,a]));
    const {inspect}=assessNode(node,{},now,null,policies);
    const seen=new Set();
    for(const member of node.machine.agents){
      const id=member.id;
      if(seen.has(id)||(report.agent&&id!==report.agent))continue;
      seen.add(id);
      const target=usable.get(id),row=latest.get(node.id+'/'+id);
      if(target)target.version=observedTrialVersion(target.version,row);
      // Authorization exclusions explain the denominator even on a Mac that
      // happens to be offline. Eligible members get the dispatcher's reason.
      const exclusion=!target&&agentBlock(node,id,member,'',policies);
      const {availability,reason,action}=exclusion||inspect(id,member).status;
      entry.coverage.push({id,model:member.model||node.machine.model||'',roles:member.policy.roles,
        eligible:!!target,availability,reason,action,state:state(row,now,report.hours*3600000),
        at:row?new Date(row.updatedAt).toISOString():null});
    }
  }
  return report;
}
