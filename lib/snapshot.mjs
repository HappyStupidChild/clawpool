// SQLite online backup -> authenticated, encrypted single file. Never copy a live .db directly.
import { fork } from 'node:child_process';
import { backup, DatabaseSync } from 'node:sqlite';
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { appendFileSync, chmodSync, closeSync, constants, createReadStream, createWriteStream,
  fstatSync, fsyncSync, linkSync, lstatSync, mkdirSync, mkdtempSync, openSync, readSync,
  readdirSync, rmSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Worker, isMainThread, workerData } from 'node:worker_threads';
import {manageSnapshots} from './snapshot-admin.mjs';
import {claimSnapshot} from './snapshot-delete.mjs';

const magic=Buffer.from('CLAWDB01');
const headerSize=28, tagSize=16;
function keyFrom(env) {
  if (!/^[a-fA-F0-9]{64}$/.test(env.SNAPSHOT_KEY??'')) throw Error('SNAPSHOT_KEY 必须为随机生成的 64 位十六进制密钥');
  return Buffer.from(env.SNAPSHOT_KEY,'hex');
}
function setting(value,defaultValue,max) {
  if (value===undefined) return defaultValue;
  if (!/^[1-9]\d*$/.test(value) || Number(value)>max) throw Error('检查快照间隔和保留份数');
  return Number(value);
}
function privateDir(path) {
  if (!path?.trim()) throw Error('请指定专用 SNAPSHOT_DIR');
  const dir=resolve(path);
  mkdirSync(dir,{recursive:true,mode:0o700});
  const st=lstatSync(dir);
  if (!st.isDirectory() || st.uid!==process.getuid() || st.mode&0o077)
    throw Error('快照目录必须属于当前账户，权限应为 700，且不能是符号链接');
  return dir;
}
function sync(path) {
  const fd=openSync(path,'r');
  try { fsyncSync(fd); } finally { closeSync(fd); }
}
function checkDatabase(db) {
  db.exec('PRAGMA trusted_schema=OFF');
  if (db.prepare('PRAGMA integrity_check(1)').get()?.integrity_check!=='ok' ||
      db.prepare('PRAGMA foreign_key_check').get()) throw Error('数据库完整性检查失败');
  for (const name of ['nodes','jobs','events']) {
    if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(name))
      throw Error('非 ClawPool 数据库');
  }
}
async function seal({raw,encrypted,key,created}) {
  // Integrity scan of a large SQLite database is synchronous. Keep it off the controller thread.
  const db=new DatabaseSync(raw,{readOnly:true});
  try { checkDatabase(db); } finally { db.close(); }
  const iv=randomBytes(12);
  const header=Buffer.concat([magic,iv,Buffer.alloc(8)]);
  header.writeBigUInt64BE(BigInt(created),20);
  const cipher=createCipheriv('aes-256-gcm',key,iv,{authTagLength:tagSize});
  cipher.setAAD(header);
  writeFileSync(encrypted,header,{flag:'wx',mode:0o600});
  await pipeline(createReadStream(raw),cipher,createWriteStream(encrypted,{flags:'a'}));
  appendFileSync(encrypted,cipher.getAuthTag());
  sync(encrypted);
}
const family=key=>'clawpool-'+createHash('sha256').update(key).digest('hex').slice(0,16)+'-';
if (!isMainThread && workerData?.type==='clawpool-seal-v1') await seal(workerData);
if (!isMainThread && workerData?.type==='clawpool-verify-v1') {
  // A verification never selects a restore destination, or opens the live database.
  const info=await recover(workerData.file,undefined,workerData.env);
  if(!info.verified||Date.parse(info.created)!==workerData.createdAt)throw Error('快照时间不匹配');
}
function inBackground(type,data) {
  return new Promise((done,fail)=>{
    const worker=new Worker(new URL(import.meta.url),{
      workerData:{...data,type},env:{},execArgv:[]
    });
    worker.once('error',fail);
    worker.once('exit',code=>code?fail(Error('快照工作线程失败')):done());
  });
}

function verificationDir(path,env,key){
  const dir=privateDir(env.SNAPSHOT_DIR),file=resolve(path),name=basename(file);
  if(dirname(file)!==dir||!new RegExp('^'+family(key)+'(manual-)?[0-9]{13}-[0-9a-f]{24}[.]cps$').test(name))
    return mkdtempSync(join(dir,'.verify-'));
  const workspace=claimSnapshot(dir,name);
  if(!workspace)throw Error('本机快照正在校验或轮换，请稍后重试并检查上次操作是否中断');
  return workspace;
}
function identity(file){
  const st=lstatSync(file,{bigint:true,throwIfNoEntry:false});
  if(!st?.isFile()||st.nlink!==1n||st.uid!==BigInt(process.getuid())||(st.mode&0o077n))return null;
  return [st.dev,st.ino,st.size,st.mtimeNs,st.ctimeNs].join('/');
}
function rotationCandidates(dir,prefix,keep,created){
  const ours=new RegExp('^'+prefix+'([0-9]{13})-[0-9a-f]{24}[.]cps$');
  const entries=readdirSync(dir,{withFileTypes:true});
  const busy=new Set(entries.filter(x=>x.name.startsWith('.verify-')).map(x=>x.name.slice(8)));
  const prior=[];
  for(const entry of entries){
    if(!entry.isFile())continue;
    const name=entry.name,m=ours.exec(name);
    if(!m||Number(m[1])>=created||busy.has(name))continue;
    const signature=identity(join(dir,name));
    if(signature)prior.push({name,signature});
  }
  return prior.sort((a,b)=>a.name<b.name?1:a.name>b.name?-1:0).slice(keep-1);
}

export async function snapshot(db,env,{manual=false}={}) {
  const key=keyFrom(env),keep=manual?1:setting(env.SNAPSHOT_KEEP,14,3650);
  const dir=privateDir(env.SNAPSHOT_DIR);
  // A dashboard action can replace the last dashboard copy only. It cannot
  // rotate away the scheduled history, even when SNAPSHOT_KEEP is one.
  const prefix=family(key)+(manual?'manual-':'');
  const created=Date.now();
  const name=prefix+created+'-'+randomBytes(12).toString('hex')+'.cps';
  const destination=join(dir,name);
  // Freeze candidates before the first await. Overlapping writers must never
  // prune one another's output, even when retention is a single snapshot.
  const old=rotationCandidates(dir,prefix,keep,created);
  const temp=mkdtempSync(join(dir,'.clawpool-'));
  const raw=join(temp,'copy.db'), encrypted=join(temp,'pending');
  try {
    writeFileSync(raw,'',{mode:0o600,flag:'wx'});
    await backup(db,raw,{rate:128});
    chmodSync(raw,0o600);
    await inBackground('clawpool-seal-v1',{raw,encrypted,key,created});
    // Publish only a complete file. link() also rejects collisions without replacing anything.
    linkSync(encrypted,destination);
    sync(dir);
  } finally { rmSync(temp,{recursive:true,force:true}); }
  for(const candidate of old){
    const workspace=claimSnapshot(dir,candidate.name);
    if(!workspace)continue;
    try{
      const path=join(dir,candidate.name);
      if(identity(path)===candidate.signature)unlinkSync(path);
    }finally{rmdirSync(workspace);}
  }
  return destination;
}
export function startSnapshots(pool,env=process.env) {
  if (!env.SNAPSHOT_DIR) return async()=>{};
  const key=keyFrom(env),dir=privateDir(env.SNAPSHOT_DIR);
  const keep=setting(env.SNAPSHOT_KEEP,14,3650),minutes=setting(env.SNAPSHOT_MINUTES,60,10080);
  const config={SNAPSHOT_DIR:dir,SNAPSHOT_KEEP:String(keep),SNAPSHOT_KEY:env.SNAPSHOT_KEY};
  const {SNAPSHOT_REPLICA_DIR,SNAPSHOT_REPLICA_ID,DB_PATH}=env;
  return manageSnapshots(pool,{dir,prefix:family(key),keep,minutes,
    replica:!!(SNAPSHOT_REPLICA_DIR||SNAPSHOT_REPLICA_ID),
    destination:createHash('sha256').update(JSON.stringify([SNAPSHOT_REPLICA_ID??null,SNAPSHOT_REPLICA_DIR??null,dir,family(key)])).digest('hex'),
    drill:file=>runRehearsal(file,{...config,SNAPSHOT_REPLICA_DIR,SNAPSHOT_REPLICA_ID,DB_PATH}),
    backup:manual=>snapshot(pool.db,config,{manual}),
    verify:(file,createdAt)=>inBackground('clawpool-verify-v1',{file,createdAt,env:config})
  });
}

// Never open decrypted data as SQLite until GCM authenticates the entire file.
async function decrypt(path,raw,key) {
  const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try {
    const info=fstatSync(fd);
    if (!info.isFile() || info.size<headerSize+tagSize+512) throw Error('快照文件无效');
    const header=Buffer.alloc(headerSize), tag=Buffer.alloc(tagSize);
    if (readSync(fd,header,0,headerSize,0)!==headerSize || !header.subarray(0,8).equals(magic) ||
        readSync(fd,tag,0,tagSize,info.size-tagSize)!==tagSize) throw Error('快照格式不支持');
    const decipher=createDecipheriv('aes-256-gcm',key,header.subarray(8,20),{authTagLength:tagSize});
    decipher.setAAD(header);
    decipher.setAuthTag(tag);
    await pipeline(createReadStream(path,{fd,autoClose:false,start:headerSize,end:info.size-tagSize-1}),
      decipher,createWriteStream(raw,{flags:'wx',mode:0o600}));
    return new Date(Number(header.readBigUInt64BE(20))).toISOString();
  } finally { closeSync(fd); }
}
export function quarantine(db) {
  const tables=new Set(db.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all().map(x=>x.name));
  const now=Date.now();
  db.exec('PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL; BEGIN IMMEDIATE;');
  try {
    db.exec(`UPDATE nodes SET lastSeen=0,paused=1;
      CREATE TRIGGER IF NOT EXISTS recovery_pause AFTER INSERT ON nodes BEGIN
        UPDATE nodes SET paused=1 WHERE id=NEW.id;
      END;`);
    const jobs=db.prepare(`UPDATE jobs SET status=CASE status WHEN 'running' THEN 'review' ELSE 'cancelled' END,
      updatedAt=?,lease=NULL,expires=NULL,deadline=NULL,output='灾备恢复已暂停旧任务，请核查原执行结果'
      WHERE status IN ('pending','queued','running')`).run(now).changes;
    // The restored controller knows only when it quarantined the work, not
    // whether the original Worker completed it. Older snapshots have no trace.
    if (tables.has('job_attempts')) db.prepare(`UPDATE job_attempts
      SET outcome='uncertain',endedAt=?,requeued=0 WHERE outcome='running'`).run(now);
    // A restored database has a new target directory and scheduler. Do not
    // inherit the source's disabled schedule, overdue timers or file evidence.
    if(tables.has('rehearsals'))db.exec('DELETE FROM rehearsals');
    if(tables.has('rehearsal_policy'))db.exec('DELETE FROM rehearsal_policy');
    if(tables.has('snapshot_checks'))db.exec('DELETE FROM snapshot_checks');
    if(tables.has('snapshot_schedule'))db.exec('DELETE FROM snapshot_schedule');
    // Old leases cannot supply new evidence after recovery, even for attempts
    // already marked uncertain before the backup. Preserve previously stored results.
    if (tables.has('delivery_leases')) db.exec('DELETE FROM delivery_leases');
    // Keep the history for review but require fresh checks of restored agents.
    if (tables.has('trial_heads')) db.exec('DELETE FROM trial_heads');
    // Keep manual retries quarantined too, including jobs that failed before the snapshot.
    // Materialize IDs at restore time so a clock change cannot authorize old work or block new jobs.
    db.exec(`CREATE TABLE IF NOT EXISTS restored_jobs (job TEXT PRIMARY KEY);
      INSERT OR IGNORE INTO restored_jobs SELECT id FROM jobs WHERE status IN ('review','failed');`);
    let operations=0;
    // Restored preferences and pending reminders require fresh consent.
    if(tables.has('message_notices'))db.exec('DELETE FROM message_notices; DELETE FROM message_deliveries');
    if(tables.has('outage_reviews'))db.exec('DELETE FROM outage_reviews');
    if(tables.has('outage_notices'))db.exec('DELETE FROM outage_notices');
    if(tables.has('outage_events'))db.exec('DELETE FROM outage_events');
    if(tables.has('automation_rules'))db.exec(`UPDATE automation_rules SET status='review',revision=revision+1,nextAt=NULL,
      note='灾备恢复后请重新核对' WHERE status='enabled';
      DELETE FROM automation_events;`);
    if(tables.has('market_apps'))db.exec("UPDATE market_apps SET status='offline',revision=revision+1 WHERE status='live'");
    if(tables.has('market_runs'))db.exec("UPDATE market_runs SET status='stopped',note='灾备恢复后已停止',revision=revision+1 WHERE status IN ('active','approval')");
    if(tables.has('studio_runs'))db.exec("UPDATE studio_runs SET status='stopped',revision=revision+1 WHERE status IN ('active','failed')");
    if(tables.has('expiry_notices'))db.exec('DELETE FROM expiry_notices');
    if(tables.has('approval_notices'))db.exec('DELETE FROM approval_notices');
    if(tables.has('approval_notice_events'))db.exec('DELETE FROM approval_notice_events');
    if(tables.has('follow_notices'))db.exec('DELETE FROM follow_notices');
    // Restored read markers may predate acknowledgements and new follows.
    if(tables.has('job_follows'))db.exec('DELETE FROM job_follows');
    // A saved draft may have been submitted after the snapshot. Preserve its
    // retired ID, but never allow it to be sent again on the restored host.
    if (tables.has('job_drafts')) db.exec('UPDATE job_drafts SET content=NULL WHERE content IS NOT NULL');
    // A read-only history must not become a reusable draft after recovery.
    if (tables.has('grants')) db.exec(`CREATE TABLE IF NOT EXISTS job_input_holds(job TEXT PRIMARY KEY) WITHOUT ROWID;
      INSERT OR IGNORE INTO job_input_holds SELECT job FROM grants WHERE owner GLOB 'user:*';`);
    if (tables.has('workflow_jobs')) db.exec(`CREATE TABLE IF NOT EXISTS job_input_holds(job TEXT PRIMARY KEY) WITHOUT ROWID;
      INSERT OR IGNORE INTO job_input_holds SELECT jobId FROM workflow_jobs;`);
    if (tables.has('operations')) db.exec(`CREATE TABLE IF NOT EXISTS upgrade_archive(operation TEXT PRIMARY KEY) WITHOUT ROWID;
      INSERT OR IGNORE INTO upgrade_archive SELECT id FROM operations WHERE kind IN ('upgrade','worker.update');`);
    if (tables.has('operations')) operations=db.prepare(`UPDATE operations SET
      status=CASE status WHEN 'running' THEN 'review' ELSE 'cancelled' END,
      updatedAt=?,message='灾备恢复停止重放，请人工核查'
      WHERE status IN ('running','pending','queued')`).run(now).changes;
    if (tables.has('workflows')) db.prepare("UPDATE workflows SET status='cancelled',updatedAt=? WHERE status IN ('running','review')").run(now);
    // Restored plans must never dispatch against a replacement fleet, including
    // plans owned by the built-in administrator. Keep their history for review.
    if (tables.has('schedules')) db.exec(`UPDATE schedules SET status='archived',nextAt=NULL,
      revision=revision+1,reason='灾备恢复已归档，请重新确认并新建计划'
      WHERE status IN ('active','paused','review')`);
    if (tables.has('schedule_runs')) db.exec('UPDATE schedule_runs SET waitingUntil=NULL WHERE waitingUntil IS NOT NULL');
    // Keep claim-time rate snapshots and change history. Re-confirm any
    // live price overrides against the new controller's configuration.
    if (tables.has('pricing_overrides')) db.exec('DELETE FROM pricing_overrides');
    if (tables.has('blueprint_members')) db.exec('DELETE FROM blueprint_members');
    if (tables.has('blueprint_changes')) db.exec('UPDATE blueprint_changes SET archived=1');
    if (tables.has('devices')) {
      db.exec('UPDATE devices SET secret=NULL,invite=NULL,expiresAt=NULL');
      if(db.prepare("SELECT 1 FROM pragma_table_info('devices') WHERE name='inviteId'").get())
        db.exec('UPDATE devices SET inviteId=NULL');
    }
    if (tables.has('members')) db.prepare('UPDATE members SET token=NULL,revokedAt=coalesce(revokedAt,?)').run(now);
    if (tables.has('apps')) db.prepare('UPDATE apps SET secret=NULL,revokedAt=coalesce(revokedAt,?)').run(now);
    if (tables.has('vault_refs')) db.exec('DELETE FROM vault_refs');
    if (tables.has('agent_policies')) db.exec('DELETE FROM agent_policies');
    // A restored identity must be independently enrolled and explicitly rearmed.
    if (tables.has('update_plans')) db.exec("UPDATE update_plans SET state='stopped',reason='恢复后须重新核对升级计划',untilAt=NULL WHERE state IN ('applying','observing')");
    if (tables.has('reliability')) db.exec("UPDATE reliability SET owner=NULL,revision=hex(randomblob(16)),retryAttempt=NULL,reports=NULL");
    if(tables.has('staff_plans'))db.exec("UPDATE staff_plans SET state='stopped',note='恢复后需重新核对' WHERE state IN ('waiting','sent','verify')");
    if(tables.has('agent_transfers'))db.exec("UPDATE agent_transfers SET stage='stopped' WHERE stage IN ('creating','skills')");
    if(tables.has('claw_bindings'))db.exec('DELETE FROM claw_bindings');
    if(tables.has('claw_receipts'))db.exec('DELETE FROM claw_receipts');
    for(const table of ['model_channels','model_routes','model_receipts','duty_schedule','duty_reports','duty_thread_plans','duty_threads','duty_model', 'duty_policy', 'duty_checks', 'duty_goals', 'duty_plans', 'duty_incidents', 'duty_dialog', 'duty_notes', 'duty_activity','duty_dispatch'])
      if(tables.has(table))db.exec('DELETE FROM '+table);
    if(tables.has('elastic_policy'))db.exec('DELETE FROM elastic_policy');
    if(tables.has('elastic_hours'))db.exec('DELETE FROM elastic_hours');
    if (tables.has('healing_rules')) db.exec('DELETE FROM healing_rules');
    if (tables.has('inventory')) db.exec('UPDATE inventory SET fingerprint=NULL,instance=NULL,machine=NULL,remoteId=NULL');
    const note='已暂停设备，隔离 '+jobs+' 项任务、'+operations+' 项运维操作，需核对并重新授权';
    db.prepare("INSERT INTO events VALUES(?,'灾备恢复',?)").run(now,note);
    if (tables.has('audits')) db.prepare("INSERT INTO audits(at,actor,action,target) VALUES(?,'offline','recovery',?)").run(now,note);
    db.exec('COMMIT');
    return {jobs,operations};
  } catch (error) { db.exec('ROLLBACK'); throw error; }
}
export async function recover(path,target,env) {
  const key=keyFrom(env);
  const restore=target!==undefined;
  const dir=restore?resolve(target):verificationDir(path,env,key);
  if (restore) mkdirSync(dir,{mode:0o700}); // An existing or linked directory always fails here.
  const raw=join(dir,'.pending.db'), output=join(dir,'clawpool.db');
  let published=false;
  try {
    const created=await decrypt(path,raw,key);
    const db=new DatabaseSync(raw);
    let result;
    try {
      checkDatabase(db);
      if (restore) { result=quarantine(db); checkDatabase(db); }
    } finally { db.close(); }
    if (!restore) return {verified:true,created};
    sync(raw);
    linkSync(raw,output);
    published=true;
    sync(dir);
    return {created,output,...result};
  } finally {
    for (const suffix of ['','-wal','-shm','-journal']) rmSync(raw+suffix,{force:true});
    if (!published) rmdirSync(dir);
  }
}

function runRehearsal(file,env){
  return new Promise(resolve=>{
    const child=fork(new URL('./rehearsal-runner.mjs',import.meta.url),[],{
      env:{},execArgv:[],stdio:['ignore','ignore','ignore','ipc']
    });
    let outcome;
    const timer=setTimeout(()=>{
      child.kill('SIGKILL');
      resolve({stage:'timeout'});
    },300000);
    child.once('message',message=>{outcome=message;});
    child.once('error',()=>{clearTimeout(timer);resolve({stage:'interrupted'});});
    child.once('exit',code=>{
      clearTimeout(timer);
      resolve(code===0&&outcome?outcome:{stage:'interrupted'});
    });
    child.send({file,env});
  });
}
