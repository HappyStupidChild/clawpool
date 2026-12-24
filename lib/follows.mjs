import {check,validId} from './pool.mjs';

const limit=30;
const unavailable='任务不存在或不在可关注范围内';
const conflict='任务状态或关注记录已变化，请刷新后重新核对';
const exact=(value,keys)=>value&&typeof value==='object'&&!Array.isArray(value)&&
  Object.keys(value).length===keys.length&&keys.every(k=>Object.hasOwn(value,k));

// A fresh opaque revision on every transition also catches two changes in
// one millisecond, even if a later state looks identical to an earlier one.
// Lease renewals and reads never mark a task unread. Acknowledging a version
// deliberately leaves that version stable for a second device.
export function prepareFollows(pool){
  pool.db.exec(`CREATE TABLE IF NOT EXISTS job_follows(
      owner TEXT NOT NULL,job TEXT NOT NULL REFERENCES jobs(id),followedAt INTEGER NOT NULL,
      revision TEXT NOT NULL,unread INTEGER NOT NULL DEFAULT 0 CHECK(unread IN (0,1)),
      PRIMARY KEY(owner,job)
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS follows_job ON job_follows(job);
    CREATE TRIGGER IF NOT EXISTS follow_job_update AFTER UPDATE OF status,attempts,updatedAt ON jobs
    WHEN old.status IS NOT new.status OR old.attempts IS NOT new.attempts OR old.updatedAt IS NOT new.updatedAt
    BEGIN
      UPDATE job_follows SET revision=lower(hex(randomblob(32))), unread=1 WHERE job=new.id;
    END;
    CREATE TRIGGER IF NOT EXISTS follow_job_resolution AFTER INSERT ON resolutions BEGIN
      UPDATE job_follows SET revision=lower(hex(randomblob(32))), unread=1 WHERE job=new.job;
    END;`);
}

function actorScope(pool,user){
  const actor=pool.access.identity(user?.id);
  if(!actor||actor.role!==user.role||actor.department!==user.department||
    !['employee','operator','admin'].includes(actor.role))return null;
  const employee=actor.role==='employee';
  if(employee&&!actor.department)return null;
  return [actor.id,'user:'+actor.id,employee?actor.department:null];
}

// A follow is only a preference. Recheck ownership and source on every
// projection and mutation, including for staff with global job visibility.
const eligible=`g.owner=? AND g.department IS ?
  AND j.status IN ('queued','running','review','succeeded','failed','cancelled')
  AND NOT EXISTS(SELECT 1 FROM trial_items WHERE jobId=j.id)
  AND NOT EXISTS(SELECT 1 FROM workflow_jobs WHERE jobId=j.id)
  AND NOT EXISTS(SELECT 1 FROM market_jobs WHERE jobId=j.id)
      AND NOT EXISTS(SELECT 1 FROM studio_jobs WHERE jobId=j.id)
  AND NOT EXISTS(SELECT 1 FROM app_jobs WHERE job=j.id)`;
const lookup=`SELECT f.revision,f.unread FROM jobs j JOIN grants g ON g.job=j.id
  LEFT JOIN job_follows f ON f.owner=? AND f.job=j.id WHERE `+eligible+' AND j.id=?';

export function canFollow(pool,user,id){
  const scope=actorScope(pool,user);
  return !!(scope&&validId(id)&&pool.sql(lookup).get(...scope,id));
}

export function followList(pool,user,compact=false){
  const scope=actorScope(pool,user);
  check(scope,'当前账号无权使用任务关注',403);
  // Keep the frequent /state projection independent of personal titles and
  // drive the joins from at most 30 follows, never from the entire job log.
  const details=compact?'':`,j.agent,j.status,j.attempts,j.createdAt,j.updatedAt,f.followedAt,
    EXISTS(SELECT 1 FROM routing WHERE job=j.id) byRole,
    EXISTS(SELECT 1 FROM resolutions WHERE job=j.id) resolved,
    (SELECT warning FROM result_warnings WHERE job=j.id) warning,
    CASE WHEN EXISTS(SELECT 1 FROM schedule_runs WHERE jobId=j.id) THEN 'schedule' ELSE 'manual' END source,
    coalesce((SELECT title FROM job_titles WHERE job=j.id AND owner=g.owner),'') title`;
  const rows=pool.sql(`SELECT j.id,f.revision,f.unread`+details+` FROM job_follows f
    CROSS JOIN jobs j ON j.id=f.job CROSS JOIN grants g ON g.job=j.id
    WHERE f.owner=? AND `+eligible+' ORDER BY f.unread DESC,j.updatedAt DESC,j.rowid DESC').all(...scope);
  const items=rows.map(({warning,...row})=>({...row,unread:!!row.unread,
    ...(compact?{}:{byRole:!!row.byRole,resolved:!!row.resolved}),
    ...(row.status==='succeeded'&&warning?{outputWarning:warning}:{})}));
  return {now:pool.clock(),limit,total:items.length,unread:items.filter(item=>item.unread).length,items};
}

export function changeFollows(pool,user,body){
  return pool.transaction(()=>{
    const scope=actorScope(pool,user);
    check(scope,'当前账号无权使用任务关注',403);
    const [owner]=scope;
    const {action,id,items}=body??{};
    const find=pool.sql(lookup);
    if(action==='follow'){
      check(exact(body,['action','id'])&&validId(id),'请核对关注的任务 ID');
      const task=find.get(...scope,id);
      check(task,unavailable,404);
      if(task.revision)return {ok:true,action,changed:0};
      check(pool.sql('SELECT count(*) n FROM job_follows WHERE owner=?').get(owner).n<limit,
        '最多关注 30 项任务，请先取消部分关注',409);
      pool.sql(`INSERT INTO job_follows(owner,job,followedAt,revision)
        VALUES(?,?,?,lower(hex(randomblob(32))))`).run(owner,id,pool.clock());
      return {ok:true,action,changed:1};
    }

    check(exact(body,['action','items'])&&['unfollow','seen'].includes(action)&&Array.isArray(items)&&
      items.length>=1&&items.length<=(action==='seen'?limit:1),'请核对关注操作和任务数量');
    const ids=new Set();
    for(const item of items){
      check(exact(item,['id','revision'])&&validId(item.id)&&!ids.has(item.id)&&
        typeof item.revision==='string'&&/^[a-f0-9]{64}$/.test(item.revision),'请核对任务 ID 和关注版本');
      ids.add(item.id);
      const task=find.get(...scope,item.id);
      check(task,unavailable,404);
      check(task.revision===item.revision,conflict,409);
    }
    const change=pool.sql((action==='seen'?'UPDATE job_follows SET unread=0 WHERE unread=1 AND ':
      'DELETE FROM job_follows WHERE ')+'owner=? AND job=? AND revision=?');
    let changed=0;
    for(const item of items)changed+=change.run(owner,item.id,item.revision).changes;
    return {ok:true,action,changed};
  });
}
