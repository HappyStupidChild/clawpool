import {check,validId} from './pool.mjs';

const pageSize=20;
const periods={'24h':86400000,'7d':604800000,'30d':2592000000};
const filters={
  running:"a.outcome='running'",succeeded:"a.outcome='succeeded'",
  failed:"a.outcome='failed'",uncertain:"a.outcome='uncertain'",
  requeued:'a.requeued=1',later:'j.attempts>a.attempt',late:'l.jobId IS NOT NULL',
  review:"j.status='review'"
};
const buckets=Object.entries(filters).map(([key,condition])=>
  'count(*) FILTER (WHERE '+condition+') AS '+key).join(', ');

export function prepareExecutions(p){
  p.db.exec(`
    CREATE INDEX IF NOT EXISTS execution_open ON job_attempts(startedAt) WHERE endedAt IS NULL;
    CREATE INDEX IF NOT EXISTS execution_recent ON job_attempts(startedAt DESC,jobId DESC,attempt DESC);
    CREATE INDEX IF NOT EXISTS execution_device ON job_attempts(node,agent,startedAt DESC,jobId DESC,attempt DESC);
  `);
}

// Preserve who actually claimed this attempt. The current job and directory
// can name a different Mac or agent, or the agent may no longer be registered.
export function executionHistory(p,{node='',agent='',target='',period='',q='',filter='',page=1,...extra}){
  check(!Object.keys(extra).length&&Number.isSafeInteger(page)&&page>=1&&page<=1000000&&
    (node===''||validId(node))&&(agent===''||validId(agent))&&['','agent','role'].includes(target)&&
    typeof period==='string'&&(period===''||Object.hasOwn(periods,period))&&
    typeof filter==='string'&&(filter===''||Object.hasOwn(filters,filter)),'请检查执行记录筛选条件和页码');
  check(typeof q==='string'&&q.length<=120&&q.isWellFormed()&&!/[\x00-\x1f\x7f]/.test(q),
    '请检查搜索词，最长 120 个字符');
  q=q.trim();
  const now=p.clock(),args=[],conditions=[];
  if(node){conditions.push('a.node=?');args.push(node);}
  if(agent){conditions.push('a.agent=?');args.push(agent);}
  if(period){conditions.push('a.startedAt BETWEEN ? AND ?');args.push(now-periods[period],now);}
  if(target)conditions.push(target==='role'?'r.job IS NOT NULL':'r.job IS NULL');
  if(q){
    conditions.push(`(instr(lower(a.jobId),lower(?))>0 OR instr(lower(a.node),lower(?))>0
      OR instr(lower(a.agent),lower(?))>0 OR instr(lower(j.agent),lower(?))>0)`);
    args.push(q,q,q,q);
  }
  const from=` FROM job_attempts a JOIN jobs j ON j.id=a.jobId
    LEFT JOIN late_reports l ON l.jobId=a.jobId AND l.attempt=a.attempt`;
  const routes=' LEFT JOIN routing r ON r.job=a.jobId';
  const where=()=>' WHERE '+(conditions.length?conditions.join(' AND '):'1');
  // Compute every bucket in the same scope. Only the visible page needs
  // usage, resolution time and late report metadata. Never load output text.
  const counts=p.sql('SELECT count(*) AS "all",count(DISTINCT a.jobId) AS jobs,'+buckets+
    from+(target?routes:'')+where()).get(...args);
  const total=filter?counts[filter]:counts.all,offset=(page-1)*pageSize;
  if(filter)conditions.push(filters[filter]);
  const rows=offset>=total?[]:p.sql(`SELECT a.jobId id,a.attempt,a.node,a.agent,j.agent target,
      r.job IS NOT NULL byRole,a.startedAt,a.endedAt,a.outcome,a.requeued,j.attempts>a.attempt later,
      req.desktop,u.tokens,l.receivedAt,l.outcome lateOutcome,l.tokens lateTokens,j.status,j.attempts,x.at resolvedAt`+
    from+routes+` LEFT JOIN usage_runs u ON u.jobId=a.jobId AND u.attempt=a.attempt
    LEFT JOIN requirements req ON req.job=a.jobId
    LEFT JOIN resolutions x ON x.job=a.jobId`+where()+
    ' ORDER BY a.startedAt DESC,a.jobId DESC,a.attempt DESC LIMIT ? OFFSET ?').all(...args,pageSize,offset);
  const items=rows.map(({receivedAt,lateOutcome,lateTokens,byRole,requeued,later,desktop,...row})=>({
    ...row,...(desktop?{desktop:true}:{}),byRole:!!byRole,requeued:!!requeued,later:!!later,
    late:receivedAt===null?null:{receivedAt,outcome:lateOutcome,tokens:lateTokens}
  }));
  return {now,page,pageSize,total,counts,items};
}
