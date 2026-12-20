// One explicit confirmation authorizes exactly one batch of fixed direct jobs.
import {createHash} from 'node:crypto';
import {check,validId} from './pool.mjs';
import {trialPrompt} from './protocol.mjs';
import {trialVersion} from './trial-target.mjs';
import {latestTrials,observedTrialVersion} from './trial-coverage.mjs';

const lifetime=10*60_000;
const fields=(obj,...keys)=>obj && typeof obj==='object' && !Array.isArray(obj) &&
  Object.keys(obj).length===keys.length && keys.every(k=>Object.hasOwn(obj,k));

function owner(p,user){
  check(validId(user?.id) && ['admin','operator'].includes(user.role) && p.access.active(user.id),
    '仅在用的管理员和操作员可以管理验收试单',403);
  return user.id;
}

function validate(body,id){
  check(validId(id),'请提供有效的 Idempotency-Key');
  check(fields(body,'targets','confirm') && body.confirm===true,'请确认发送验收试单，仅允许 targets 和 confirm');
  check(Array.isArray(body.targets) && body.targets.length>=1 && body.targets.length<=10,'每批请选择 1 至 10 个验收目标');
  const seen=new Set();
  for(const target of body.targets){
    check(fields(target,'node','agent','version') && validId(target.node) && validId(target.agent) &&
      typeof target.version==='string' && /^[a-f0-9]{64}$/.test(target.version),'试单目标或验收报告版本无效');
    const key=target.node+'/'+target.agent;
    check(!seen.has(key),'同一批次不能重复选择 '+key);
    seen.add(key);
  }
}

export function prepareTrials(p){
  p.db.exec(`
    CREATE TABLE IF NOT EXISTS trial_batches (
      seq INTEGER PRIMARY KEY,owner TEXT NOT NULL,id TEXT NOT NULL,createdAt INTEGER NOT NULL,
      targetDigest TEXT,UNIQUE(owner,id)
    );
    CREATE INDEX IF NOT EXISTS trials_by_owner ON trial_batches(owner,seq);
    CREATE TABLE IF NOT EXISTS trial_items (
      jobId TEXT PRIMARY KEY REFERENCES jobs(id),batch INTEGER NOT NULL REFERENCES trial_batches(seq),
      position INTEGER NOT NULL,version TEXT NOT NULL,waitingUntil INTEGER,matched INTEGER,UNIQUE(batch,position)
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS trial_expiry ON trial_items(waitingUntil) WHERE waitingUntil IS NOT NULL;
    CREATE INDEX IF NOT EXISTS active_pins ON jobs(pin,agent,id) WHERE pin<>'' AND status IN ('queued','running');
    CREATE TABLE IF NOT EXISTS trial_heads (
      node TEXT NOT NULL,agent TEXT NOT NULL,jobId TEXT NOT NULL REFERENCES trial_items(jobId),PRIMARY KEY(node,agent)
    ) WITHOUT ROWID;
  `);
  // There is no independent record of the original target list in older
  // batches. Never certify today's rows by filling the digest retroactively.
  if(!p.sql("SELECT 1 FROM pragma_table_info('trial_batches') WHERE name='targetDigest'").get())
    p.db.exec('ALTER TABLE trial_batches ADD COLUMN targetDigest TEXT');
  const elapsed=p.sql('UPDATE trial_items SET waitingUntil=NULL WHERE waitingUntil<=? RETURNING jobId');
  const cancel=p.sql(`UPDATE jobs SET status='cancelled',updatedAt=?,output=?
    WHERE id=? AND status='queued' AND attempts=0 RETURNING pin,agent`);
  function cancelWaiting(jobId,now,action,message){
    const job=cancel.get(now,message,jobId);
    if(job)p.access.audit({id:'system:trials'},action,job.pin+' / '+job.agent+' / '+jobId);
  }
  const trial=p.sql('SELECT 1 FROM trial_items WHERE jobId=?');
  const mark=p.sql('UPDATE trial_items SET matched=? WHERE jobId=?');
  const passed=p.sql(`SELECT h.node,h.agent,j.updatedAt FROM trial_heads h
    JOIN trial_items t ON t.jobId=h.jobId JOIN jobs j ON j.id=h.jobId
    WHERE t.matched=1 AND j.status='succeeded' AND j.node=h.node AND j.agent=h.agent ORDER BY h.node,h.agent`);
  const clear=p.sql('DELETE FROM trial_heads WHERE node=? RETURNING jobId');
  const remove=p.sql('DELETE FROM trial_heads WHERE node=? AND agent=? RETURNING jobId');
  const current=p.sql('SELECT agent FROM trial_heads WHERE node=?');
  p.trials={
    expire(now=p.clock()){
      p.transaction(()=>{
        // Retire each deadline just once. Claim, cancellation and recovery all
        // take precedence over this timer, even when a claim is still running.
        for(const {jobId} of elapsed.all(now))
          cancelWaiting(jobId,now,'试单排队超时','验收试单排队满 10 分钟仍未领取，已自动取消');
      });
    },
    retryBlocked(id){
      if(trial.get(id))return '验收试单不可手动重试，请重新选择目标并确认发送';
    },
    succeeded(id,output){
      // Compute exactly once in the original completion transaction. Both
      // history and live acceptance use the same bit, including Unicode trim.
      if(trial.get(id))mark.run(+(output.trim()==='CLAWPOOL_OK'),id);
    },
    successes(){return passed.all().map(row=>({...row}));},
    observe(node,previous,next){
      // A changed target needs fresh consent. Leave running work alone but
      // invalidate its evidence so a later result cannot approve a different setup.
      p.transaction(()=>{
        const changed=({jobId})=>cancelWaiting(jobId,p.clock(),'验收目标已变化',
          '设备、版本或智能体配置已变化，未领取的试单已取消，请核对后重新发送');
        if(!previous || !next || ['fingerprint','workerVersion','version','model'].some(k=>previous[k]!==next[k])){
          for(const row of clear.all(node))changed(row);
          return;
        }
        const heads=current.all(node);
        if(!heads.length)return;
        // Dispatch, the trial preview and the directory use the first entry
        // when a legacy Worker reports an ID more than once.
        const models=m=>{
          const ids=new Map();
          for(const a of m.agents??[])if(!ids.has(a.id))ids.set(a.id,a.model);
          return ids;
        };
        const before=models(previous),after=models(next);
        for(const {agent} of heads)if(!before.has(agent)||!after.has(agent)||before.get(agent)!==after.get(agent))
          changed(remove.get(node,agent));
      });
    }
  };
  p.trials.expire();
}

// Bind only immutable fields. A job can change state after submission, and
// the acceptance evidence may have been retired by a model change or restore.
function digest(owner,id,createdAt,rows){
  const targets=rows.map(r=>[r.node,r.agent,r.jobId,r.version]);
  return createHash('sha256').update(JSON.stringify([owner,id,createdAt,targets])).digest('hex');
}

function read(p,{seq,id,owner,createdAt,targetDigest},targets){
  const rows=p.sql(`SELECT j.pin node,j.agent,j.node actual,t.jobId,j.status,t.matched,t.version,t.position,g.owner
    FROM trial_items t LEFT JOIN jobs j ON j.id=t.jobId LEFT JOIN grants g ON g.job=t.jobId
    WHERE t.batch=? ORDER BY t.position LIMIT 11`).all(seq);
  check(validId(id)&&Number.isSafeInteger(createdAt)&&createdAt>=0&&createdAt<=8.64e15&&
    rows.length>0&&rows.length<=10&&new Set(rows.map(r=>r.node+'/'+r.agent)).size===rows.length&&
    rows.every((r,i)=>r.position===i&&validId(r.node)&&validId(r.agent)&&validId(r.jobId)&&
      typeof r.version==='string'&&/^[a-f0-9]{64}$/.test(r.version)&&
      (r.owner===null||r.owner==='user:'+owner)&&
      (r.status==='succeeded'?r.actual===r.node&&(r.matched===0||r.matched===1):
        ['queued','running','review','failed','cancelled'].includes(r.status)&&r.matched===null))&&
    (targetDigest===null||targetDigest===digest(owner,id,createdAt,rows)),
    '试单批次记录不完整，请核对原始任务，勿重复发送',409);
  // Replays confirm the original submission even if a machine later changed.
  if(targets)check(rows.length===targets.length && rows.every((r,i)=>r.node===targets[i].node &&
    r.agent===targets[i].agent && r.version===targets[i].version),'此请求号已用于其他试单，请刷新并核对',409);
  return {id,createdAt,items:rows.map(({node,agent,jobId,status,matched})=>({
    node,agent,jobId,status,matched:status==='succeeded'?matched===1:null
  }))};
}
function find(p,actor,id){
  return p.sql('SELECT seq,id,owner,createdAt,targetDigest FROM trial_batches WHERE owner=? AND id=?').get(actor,id);
}

export function startTrials(p,user,body,requestId){
  return p.transaction(()=>{
    const actor=owner(p,user);
    validate(body,requestId);
    const {targets}=body;
    const createdAt=p.clock();
    p.trials.expire(createdAt);
    const previous=find(p,actor,requestId);
    if(previous)return {...read(p,previous,targets),duplicate:true};
    const nodes=new Map(p.nodes().map(n=>[n.id,n]));
    const history=latestTrials(p);
    // This check also covers trials sent by other operators, even when a
    // hardware change has invalidated their acceptance evidence.
    const pending=p.sql(`SELECT 1 FROM jobs j JOIN trial_items t ON t.jobId=j.id
      WHERE j.pin<>'' AND j.pin=? AND j.agent=? AND j.status IN ('queued','running') LIMIT 1`);
    for(const {node,agent,version} of targets){
      const n=nodes.get(node),key=node+' / '+agent;
      check(n?.online && n.ready && !n.paused && !n.maintenance && n.machine?.ready && n.machine.gateway,
        key+' 所在设备未就绪、已暂停或正在维护，请刷新后核对',409);
      check(n.agents.includes(agent) && n.machine.agents.some(a=>a.id===agent),key+' 未安装或不在有效授权中',409);
      check(!pending.get(node,agent),key+' 已有排队或执行中的验收试单',409);
      const last=history.get(node+'/'+agent),base=trialVersion(n,agent);
      check(last?.status!=='review',key+' 最近试单仍待核查，请先核查并结案',409);
      check(base===version||observedTrialVersion(base,last)===version,
        key+' 设备、版本、模型或最新试单已变化，请刷新验收报告后重新确认',409);
    }
    // Deduplicate the entire batch by (owner,id). Ordinary job request keys
    // remain untouched and cannot alias a trial, even for the same owner.
    const seq=p.sql('INSERT INTO trial_batches(owner,id,createdAt) VALUES(?,?,?)').run(actor,requestId,createdAt).lastInsertRowid;
    const add=p.sql('INSERT INTO trial_items(jobId,batch,position,version,waitingUntil) VALUES(?,?,?,?,?)');
    const latest=p.sql(`INSERT INTO trial_heads(node,agent,jobId) VALUES(?,?,?)
      ON CONFLICT(node,agent) DO UPDATE SET jobId=excluded.jobId`);
    const submitted=[];
    for(const [position,{node,agent,version}] of targets.entries()){
      const {id}=p.access.job(user,{pin:node,agent,prompt:trialPrompt,timeoutSec:120,maxAttempts:1,safeToReplay:false});
      submitted.push({node,agent,version,jobId:id});
      add.run(id,seq,position,version,createdAt+lifetime);
      latest.run(node,agent,id);
      p.access.audit(user,'发送验收试单',node+' / '+agent+' / '+id);
    }
    const targetDigest=digest(actor,requestId,createdAt,submitted);
    p.sql('UPDATE trial_batches SET targetDigest=? WHERE seq=?').run(targetDigest,seq);
    return read(p,{seq,id:requestId,owner:actor,createdAt,targetDigest});
  });
}

export function getTrial(p,user,requestId){
  const actor=owner(p,user);
  check(validId(requestId),'试单请求号无效');
  const batch=find(p,actor,requestId);
  check(batch,'未找到本人的验收试单',404);
  return read(p,batch);
}

export function listTrials(p,user,params=new URLSearchParams()){
  const actor=owner(p,user),cursor=params.get('before');
  check(params.size===0 || params.size===1 && /^[1-9]\d{0,15}$/.test(cursor) && Number.isSafeInteger(+cursor),
    '仅支持使用有效的 before 翻页');
  const rows=p.sql('SELECT seq,id,owner,createdAt,targetDigest FROM trial_batches WHERE owner=? AND seq<? ORDER BY seq DESC LIMIT 21')
    .all(actor,cursor===null?Number.MAX_SAFE_INTEGER:+cursor);
  const more=rows.length>20;
  if(more)rows.pop();
  return {items:rows.map(row=>read(p,row)),nextBefore:more?rows.at(-1).seq:null};
}
