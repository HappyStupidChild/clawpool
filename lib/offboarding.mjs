import {createHash} from 'node:crypto';

const openFlows="status IN ('running','review')";
const waitingOps="status IN ('pending','queued')";
const stopReason='计划发起人已停用';
const installed=p=>new Set(p.sql("SELECT name FROM sqlite_schema WHERE type='table'").all().map(r=>r.name));

// Start with live jobs, not an account's entire history. A trial or a scheduled
// run normally has a grant too. Each job can contribute only one row.
function liveJobs(p,id,tables){
  const owned=["EXISTS(SELECT 1 FROM grants WHERE job=j.id AND owner='user:'||?)"];
  if(tables.has('schedules') && tables.has('schedule_runs'))
    owned.push(`EXISTS(SELECT 1 FROM schedule_runs r JOIN schedules s ON s.id=r.scheduleId
      WHERE r.jobId=j.id AND s.owner=?)`);
  if(tables.has('trial_batches') && tables.has('trial_items'))
    owned.push(`EXISTS(SELECT 1 FROM trial_items t JOIN trial_batches b ON b.seq=t.batch
      WHERE t.jobId=j.id AND b.owner=?)`);
  if(tables.has('workflows')){
    // Cancellation stops future steps, but the last one may still be running.
    if(tables.has('workflow_jobs'))
      owned.push(`EXISTS(SELECT 1 FROM workflow_jobs h JOIN workflows w ON w.id=h.workflowId
        WHERE h.jobId=j.id AND w.actor=?)`);
    const filter=tables.has('workflow_jobs')?' AND '+openFlows:'';
    owned.push('j.id IN (SELECT jobId FROM workflows WHERE actor=?'+filter+')');
  }
  return p.sql(`SELECT j.id,j.status,j.attempts,j.node FROM jobs j
    WHERE j.status IN ('queued','running') AND (`+owned.join(' OR ')+') ORDER BY j.id')
    .all(...owned.map(()=>id));
}

// Digest stable identities and lifecycle state only. Prompts, results, file
// contents, secret material and lease renewal timestamps are never read.
export function offboardingPreview(p,id){
  return p.transaction(()=>{
    const tables=installed(p);
    const rows=(table,query)=>tables.has(table)?p.sql(query+' ORDER BY 1').all(id):[];
    const jobs=liveJobs(p,id,tables);
    const reminders=rows('personal_reminders','SELECT id,revision FROM personal_reminders WHERE owner=?');
    const market=rows('market_apps',"SELECT id,status,revision FROM market_apps WHERE owner=? AND status='live'")
      .concat(rows('market_runs',"SELECT id,status,revision FROM market_runs WHERE owner=? AND status IN ('active','approval')"));
    const automations=rows('automation_rules',"SELECT id,status,revision FROM automation_rules WHERE owner=? AND status<>'archived'");
    const plans=rows('schedules',`SELECT id,status,revision FROM schedules WHERE owner=? AND status<>'archived'`);
    const operations=rows('operations',`SELECT id,status,node,kind FROM operations WHERE actor=?
      AND (`+waitingOps+" OR status='running')");
    const workflows=rows('workflows',`SELECT w.id,w.status,w.step,w.jobId,j.status stepStatus,j.attempts
      FROM workflows w LEFT JOIN jobs j ON j.id=w.jobId WHERE w.actor=? AND w.`+openFlows);
    workflows.push(...rows('studio_runs',`SELECT r.id,r.status,r.revision FROM studio_runs r JOIN studio_versions v ON r.versionId=v.id
      WHERE v.owner=? AND r.parent='' AND r.status IN ('active','failed')`));
    const files=rows('documents','SELECT id FROM documents WHERE owner=?');
    const templates=rows('job_templates','SELECT id FROM job_templates WHERE owner=?');
    const drafts=rows('job_drafts','SELECT id,revision FROM job_drafts WHERE owner=? AND content IS NOT NULL');
    const running=jobs.filter(row=>row.status==='running').length;
    const runningOperations=operations.filter(row=>row.status==='running').length;
    const impact={queued:jobs.length-running,running,plans:plans.length,
      operations:operations.length-runningOperations,runningOperations,
      workflows:workflows.length,files:files.length,templates:templates.length};
    if(reminders.length)impact.reminders=reminders.length;
    if(market.length)impact.market=market.length;
    if(automations.length)impact.automations=automations.length;
    if(drafts.length)impact.drafts=drafts.length;
    const fingerprint=createHash('sha256')
      .update(JSON.stringify([id,jobs,plans,operations,workflows,files,templates,drafts,automations,reminders,market])).digest('hex');
    return {impact,fingerprint};
  });
}

// Access.revoke owns the account change and its audit. Reuse the same SQLite
// transaction so no new lease can slip between the preview check and withdrawal.
export function offboard(p,id){
  p.transaction(()=>{
    const tables=installed(p),now=p.clock();
    const queued=liveJobs(p,id,tables).filter(j=>j.status==='queued').map(j=>j.id);
    // Let the scheduler record its normal withdrawal reasons and per-plan audit.
    p.businessApps?.retire(id);
    if(tables.has('automation_rules')){
      p.sql("UPDATE automation_rules SET status='archived',revision=revision+1,nextAt=NULL,note=? WHERE owner=? AND status<>'archived'").run(stopReason,id);
      p.sql('DELETE FROM automation_events WHERE rule IN (SELECT id FROM automation_rules WHERE owner=?)').run(id);
    }
    if(p.studio)for(const row of p.sql(`SELECT r.id FROM studio_runs r JOIN studio_versions v ON r.versionId=v.id
      WHERE v.owner=? AND r.parent='' AND r.status IN ('active','failed')`).all(id))p.studio.stop(p.studio.row(row.id));
    if(p.schedules)p.schedules.revoke(id);
    else if(tables.has('schedules'))
      p.sql(`UPDATE schedules SET status='archived',nextAt=NULL,reason=?,revision=revision+1
        WHERE owner=? AND status<>'archived'`).run(stopReason,id);
    if(queued.length){
      const ids=JSON.stringify(queued);
      p.sql(`UPDATE jobs SET status='cancelled',updatedAt=? WHERE status='queued'
        AND id IN (SELECT value FROM json_each(?))`).run(now,ids);
      if(tables.has('schedule_runs'))
        p.sql(`UPDATE schedule_runs SET waitingUntil=NULL,reason=?
          WHERE jobId IN (SELECT value FROM json_each(?)) AND waitingUntil IS NOT NULL`).run(stopReason,ids);
      if(tables.has('trial_items'))
        p.sql(`UPDATE trial_items SET waitingUntil=NULL WHERE jobId IN (SELECT value FROM json_each(?))`).run(ids);
    }
    for(const table of ['message_notices','message_deliveries','message_marks','personal_reminders','message_requests'])
      if(tables.has(table))p.sql(`DELETE FROM ${table} WHERE owner=?`).run(id);
    if(tables.has('outage_reviews'))p.sql('DELETE FROM outage_reviews WHERE owner=?').run(id);
    if(tables.has('outage_notices'))p.sql('DELETE FROM outage_notices WHERE owner=?').run(id);
    if(tables.has('expiry_notices'))p.sql('DELETE FROM expiry_notices WHERE owner=?').run(id);
    if(tables.has('approval_notices'))p.sql('DELETE FROM approval_notices WHERE owner=?').run(id);
    if(tables.has('follow_notices'))p.sql('DELETE FROM follow_notices WHERE owner=?').run(id);
    if(tables.has('job_follows'))p.sql('DELETE FROM job_follows WHERE owner=?').run(id);
    if(tables.has('job_drafts'))
      p.sql('UPDATE job_drafts SET content=NULL WHERE owner=? AND content IS NOT NULL').run(id);
    if(tables.has('operations'))
      p.sql("UPDATE operations SET status='cancelled',updatedAt=? WHERE actor=? AND "+waitingOps).run(now,id);
    if(tables.has('workflows'))
      p.sql("UPDATE workflows SET status='cancelled',updatedAt=? WHERE actor=? AND "+openFlows).run(now,id);
  });
}
