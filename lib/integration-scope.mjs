// Static connector grants are loaded once at start. Reconcile persisted jobs before
// opening any listener. Never widen the authority attached to an older request.
export function reconcileIntegrationJobs(pool,access,legacy,sources){
  pool.transaction(()=>{
    const rows=pool.sql(`SELECT j.id,j.status,j.attempts,j.agent,j.pin,j.tag,g.owner,g.allowed,
        EXISTS(SELECT 1 FROM replayable r WHERE r.id=j.id) AS replay
      FROM jobs j LEFT JOIN grants g ON g.job=j.id
      WHERE j.status IN ('queued','running','failed','review')
        AND (g.owner GLOB 'integration:*' OR (g.owner IS NULL AND j.requestKey GLOB 'integration:*'))
        AND NOT EXISTS(SELECT 1 FROM integration_holds h WHERE h.job=j.id)`).all();
    if(!rows.length)return;
    const now=pool.clock();
    const grant=pool.sql('UPDATE grants SET allowed=? WHERE job=?');
    const seal=pool.sql('INSERT INTO integration_holds(job) VALUES(?)');
    const stop=pool.sql("UPDATE jobs SET status=?,updatedAt=?,output=? WHERE id=? AND status='queued'");
    const noReplay=pool.sql('DELETE FROM replayable WHERE id=?');
    const single=pool.sql('UPDATE jobs SET maxAttempts=1 WHERE id=?');
    const record=(row,action)=>access.audit({id:'system:integrations'},action,(row.owner||'integration:legacy')+' / '+row.id);
    for(const row of rows){
      const channel=row.owner?.slice('integration:'.length)??'legacy';
      const fixed=channel==='legacy';
      const rule=fixed?legacy:sources.get(channel);
      let blocked=!rule || row.agent!==rule.agent || row.tag!==(rule.tag??'') || row.pin!==(rule.pin??'');
      if(!blocked && !fixed){
        const original=JSON.parse(row.allowed??'null');
        const allowed=new Set(rule.nodes);
        const common=Array.isArray(original)?original.filter(id=>allowed.has(id)):[];
        blocked=!common.length;
        if(!blocked&&common.length<original.length){
          grant.run(JSON.stringify(common),row.id);
          record(row,'收紧集成派单范围');
        }
      }
      if(!blocked && row.replay && !rule.replay){
        noReplay.run(row.id);
        single.run(row.id);
        record(row,'关闭集成任务自动重试');
        blocked=row.attempts>0&&row.status==='queued';
      }
      if(!blocked)continue;
      // Do not pretend a running attempt was stopped. Its lease may still finish.
      // The hold prevents failover, automatic requeue and later manual retries.
      seal.run(row.id);
      if(row.status==='queued'){
        stop.run(row.attempts?'review':'cancelled',now,'集成授权已变更，请先核对原业务记录',row.id);
      }
      record(row,'隔离旧集成任务');
    }
  });
}
