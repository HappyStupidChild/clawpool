import {check,validId} from './pool.mjs';

// Numbered attempts are immutable once closed. A retry on the same Mac or a
// different Agent must not move older pages or inherit another attempt's usage.
export function attempts(p,id,params=new URLSearchParams()){
  const cursor=params.get('before');
  check(params.size===0 || params.size===1 && /^[1-9]\d{0,15}$/.test(cursor) && Number.isSafeInteger(Number(cursor)),
    '仅支持使用正整数执行序号 before 翻页');
  const job=validId(id) && p.sql(`SELECT status,attempts,
    (SELECT count(*) FROM job_attempts WHERE jobId=jobs.id) AS tracked
    FROM jobs WHERE id=?`).get(id);
  check(job,'任务不存在',404);

  // Standalone Pool instances need no accounting tables. A missing usage
  // report is unknown, distinct from a report containing exactly zero tokens.
  const has=p.sql("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?");
  const metered=has.get('usage_runs'),late=has.get('late_reports');
  const rows=p.sql(`SELECT a.attempt,a.node,a.agent,a.startedAt,a.endedAt,a.outcome,a.requeued,
      ${metered?'u.tokens':'NULL'} AS tokens
      ${late?',r.receivedAt,r.outcome lateOutcome,r.tokens lateTokens':''}
    FROM job_attempts a
    ${metered?'LEFT JOIN usage_runs u USING(jobId,attempt)':''}
    ${late?'LEFT JOIN late_reports r USING(jobId,attempt)':''}
    WHERE a.jobId=? AND a.attempt<=? ORDER BY a.attempt DESC LIMIT 21`)
    .all(id,cursor===null?job.attempts:Number(cursor)-1);
  const more=rows.length>20;
  if(more)rows.pop();
  return {now:p.clock(),id,status:job.status,attempts:job.attempts,missing:job.attempts-job.tracked,
    nextBefore:more?rows.at(-1).attempt:null,runs:rows.map(({receivedAt,lateOutcome,lateTokens,...row})=>({
      ...row,requeued:!!row.requeued,
      ...(receivedAt!=null?{late:{receivedAt,outcome:lateOutcome,tokens:lateTokens}}:{})
    }))};
}
