// The HTTP layer authenticates the current Worker and checks its active instance
// before using these receipts. A digest alone never authorizes a result.
import {createHash} from 'node:crypto';
import {check,validId,resultOutcome} from './pool.mjs';
import {usageDetails} from './accounting.mjs';

const day=86400_000;
const hash=value=>createHash('sha256').update(value).digest();
const number=s=>/^[1-9]\d{0,15}$/.test(s) && Number.isSafeInteger(Number(s));

export function prepareDeliveries(p){
  p.db.exec(`
    CREATE TABLE IF NOT EXISTS finish_receipts (digest BLOB PRIMARY KEY) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS delivery_leases (
      jobId TEXT NOT NULL,attempt INTEGER NOT NULL,node TEXT NOT NULL,digest BLOB NOT NULL,
      validUntil INTEGER,PRIMARY KEY(jobId,attempt)
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS delivery_expiry ON delivery_leases(validUntil) WHERE validUntil IS NOT NULL;
    CREATE TABLE IF NOT EXISTS late_reports (
      jobId TEXT NOT NULL,attempt INTEGER NOT NULL,receivedAt INTEGER NOT NULL,
      outcome TEXT NOT NULL CHECK(outcome IN ('succeeded','failed','uncertain')),
      tokens INTEGER,output TEXT NOT NULL,PRIMARY KEY(jobId,attempt)
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS late_dates ON late_reports(receivedAt,jobId,attempt);
  `);
  const open=p.sql('UPDATE delivery_leases SET validUntil=? WHERE jobId=? AND attempt=?');
  const close=p.sql('DELETE FROM delivery_leases WHERE jobId=? AND attempt=?');
  const prune=p.sql('DELETE FROM delivery_leases WHERE validUntil<?');
  p.deliveries={
    settle(id,attempt,lostAt){
      if(lostAt===null) close.run(id,attempt);
      else open.run(lostAt+day,id,attempt);
    },
    expire(now){prune.run(now);}
  };
  p.deliveries.expire(p.clock());
}

// Called in the same transaction as the claim. Retain no second copy of the
// lease, Worker identity token, task inputs or mutable role assignment.
export function trackClaim(p,id,job){
  const added=p.sql(`INSERT INTO delivery_leases(jobId,attempt,node,digest)
    SELECT id,attempts,node,? FROM jobs WHERE id=? AND node=? AND status='running' AND lease=?`)
    .run(hash(job.lease),job.id,id,job.lease);
  check(added.changes,'任务租约已失效',409);
}

export function finishDelivery(p,accounting,body){
  const {id,instance,jobId,lease,ok,uncertain,output}=body;
  const durable=body.durable===true;
  const usage=usageDetails(body.usage);
  const outcome=durable?resultOutcome(body):undefined;
  // Preserve the pre-upgrade field order and omission of undefined values.
  // New outbox records survive a Worker restart but remain tied to the Mac.
  const digest=hash(JSON.stringify(durable
    ? {durable:true,id,jobId,lease,outcome,output,usage,artifact:body.artifact}
    : {id,instance,jobId,lease,ok,uncertain,output,usage,artifact:body.artifact}));
  return p.transaction(()=>{
    if(p.sql('SELECT 1 FROM finish_receipts WHERE digest=?').get(digest)) return {ok:true,duplicate:true};
    const now=p.clock();
    const late=durable && p.sql(`SELECT d.attempt FROM delivery_leases d
      JOIN job_attempts a USING(jobId,attempt,node)
      WHERE d.jobId=? AND d.node=? AND d.digest=? AND d.validUntil>=?
      AND a.outcome='uncertain' AND a.endedAt BETWEEN ? AND ?`)
      .get(jobId,id,hash(lease),now,now-day,now);
    if(late){
      // A late report supplies evidence only. Never finish/reopen the current
      // job, rerun its workflows or touch the original attempt's outcome.
      const metered=accounting.recordLate(body,late.attempt,now);
      check(metered,'该次执行已有回执',409);
      p.sql(`INSERT INTO late_reports(jobId,attempt,receivedAt,outcome,tokens,output)
        VALUES(?,?,?,?,?,?)`).run(jobId,late.attempt,now,outcome,metered.tokens,body.artifact?
          output+'\n[迟到回执，文件未采纳，请核对原执行]':output);
      p.deliveries.settle(jobId,late.attempt,null);
    }else{
      p.finish(body);
      accounting.record(body);
      if(p.conversations&&Array.isArray(body.tools)&&body.tools.length<=64&&body.tools.every(x=>typeof x==='string'&&/^[\w.:-]{1,96}$/.test(x)))
      {
        p.sql('UPDATE chat_answers SET tools=? WHERE job=?').run(JSON.stringify(body.tools),jobId);
        if(p.studio)p.sql('UPDATE studio_jobs SET tools=? WHERE jobId=?').run(JSON.stringify(body.tools),jobId);
      }
    }
    p.sql('INSERT INTO finish_receipts VALUES(?)').run(digest);
    return late?{ok:true,late:true}:{ok:true};
  });
}

// Only the explicitly authorized, audited detail route may read output.
export function lateResult(p,id,attempt){
  check((typeof attempt==='string'||typeof attempt==='number') && number(attempt),'执行序号无效');
  const data=validId(id) && p.sql(`SELECT r.jobId id,r.attempt,a.node,a.agent,r.receivedAt,r.outcome,r.tokens,r.output
    FROM late_reports r JOIN job_attempts a USING(jobId,attempt) WHERE r.jobId=? AND r.attempt=?`).get(id,Number(attempt));
  check(data,'未找到迟到回传',404);
  return {...data};
}

export function lateSummary(p){
  const now=p.clock();
  return {...p.sql(`SELECT count(*) total,max(receivedAt) latestAt FROM late_reports
    WHERE receivedAt BETWEEN ? AND ?`).get(now-day,now)};
}

export function lateList(p,params=new URLSearchParams()){
  const now=p.clock(),args=[];
  let where='';
  if(params.size){
    const cursor=/^(\d{1,16})\.([\w-]{1,64})\.([1-9]\d{0,15})$/.exec(params.get('before'));
    check(params.size===1 && cursor && Number.isSafeInteger(+cursor[1]) && validId(cursor[2]) && number(cursor[3]),
      '请使用有效的 before 翻页位置');
    where=' WHERE (r.receivedAt,r.jobId,r.attempt)<(?,?,?)';
    args.push(+cursor[1],cursor[2],+cursor[3]);
  }
  const items=p.sql(`SELECT r.jobId id,r.attempt,a.node,a.agent,r.receivedAt,r.outcome,j.status
    FROM late_reports r JOIN job_attempts a USING(jobId,attempt) JOIN jobs j ON j.id=r.jobId`+
    where+' ORDER BY r.receivedAt DESC,r.jobId DESC,r.attempt DESC LIMIT 21').all(...args);
  const more=items.length>20;
  if(more)items.pop();
  const last=items.at(-1);
  return {now,items:items.map(row=>({...row})),nextBefore:more?last.receivedAt+'.'+last.id+'.'+last.attempt:null};
}
