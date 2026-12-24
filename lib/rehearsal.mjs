// The only destinations are supplied by the operator at process startup.
// Local plaintext exists only in a private throwaway directory. The replica
// receives an authenticated .cps file and never sees a database or a key.
import {DatabaseSync} from 'node:sqlite';
import {createHash,randomUUID} from 'node:crypto';
import {constants as C,copyFileSync,createReadStream,openSync,closeSync,lstatSync,fsyncSync,readFileSync,
  mkdtempSync,rmSync,linkSync,unlinkSync,realpathSync,readdirSync,writeFileSync} from 'node:fs';
import {join,basename,resolve,isAbsolute,dirname} from 'node:path';
import {recover} from './snapshot.mjs';

const marker='.clawpool-replica';
const ensure=(ok)=>{if(!ok)throw Error('未通过恢复条件检查');};
function safe(path,dir=false){
  const st=lstatSync(path);
  ensure((dir?st.isDirectory():st.isFile()&&st.nlink===1)&&!(st.mode&0o077)&&st.uid===process.getuid());
  return st;
}
function sync(path){
  const fd=openSync(path,C.O_RDONLY|C.O_NOFOLLOW);
  try{fsyncSync(fd);}finally{closeSync(fd);}
}
function mounted(env){
  const dir=env.SNAPSHOT_REPLICA_DIR;
  ensure(isAbsolute(dir)&&resolve(dir)===realpathSync(dir)&&safe(dir,true).dev!==safe(env.SNAPSHOT_DIR,true).dev);
  if(env.DB_PATH)ensure(safe(dir,true).dev!==lstatSync(env.DB_PATH,{throwIfNoEntry:false})?.dev);
  return dir;
}
export function initializeReplica(env){
  const dir=mounted(env);
  ensure(readdirSync(dir).length===0);
  const id=randomUUID(),path=join(dir,marker);
  writeFileSync(path,id+'\n',{flag:'wx',mode:0o600});
  sync(path);sync(dir);
  return id;
}
function replica(env){
  const dir=mounted(env),path=join(dir,marker);
  ensure(safe(path).size===37&&/^[0-9a-f-]{36}$/.test(env.SNAPSHOT_REPLICA_ID)&&
    readFileSync(path,'utf8')===env.SNAPSHOT_REPLICA_ID+'\n');
  return dir;
}
function family(env){
  ensure(/^[0-9a-f]{64}$/i.test(env.SNAPSHOT_KEY));
  return 'clawpool-'+createHash('sha256').update(Buffer.from(env.SNAPSHOT_KEY,'hex')).digest('hex').slice(0,16)+'-';
}
const validName=(name,env)=>new RegExp('^'+family(env)+'(?:manual-)?([0-9]{13})-([a-f0-9]{24})[.]cps$').exec(name);
async function digest(path){
  const hash=createHash('sha256');
  for await(const chunk of createReadStream(path,{flags:C.O_RDONLY|C.O_NOFOLLOW|C.O_NONBLOCK}))hash.update(chunk);
  return hash.digest('hex');
}
function quarantineProof(path){
  const db=new DatabaseSync(path,{readOnly:true});
  try{
    db.exec('PRAGMA trusted_schema=OFF');
    const tables=new Set(db.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all().map(r=>r.name));
    for(const [table,unsafe] of [
      ['nodes','paused IS NOT 1 OR lastSeen IS NOT 0'],
      ['jobs',"status IN ('pending','queued','running') OR lease IS NOT NULL"],
      ['operations',"status IN ('pending','queued','running')"],
      ['workflows',"status IN ('running','review')"],['schedules',"status IN ('active','paused','review')"],
      ['update_plans',"state IN ('applying','observing')"],['delivery_leases','1'],['healing_rules','1'],['elastic_policy','1'],
      ['model_channels','1'],['model_routes','1'],['model_receipts','1'],['duty_schedule','1'],['duty_reports','1'],['duty_thread_plans','1'],['duty_threads','1'],['duty_model','1'],['duty_policy','1'],['duty_checks','1'],['duty_goals','1'],['duty_plans','1'],['duty_incidents','1'],['duty_dialog','1'],['duty_notes','1'],['duty_activity','1'],['duty_dispatch','1'],
      ['staff_plans',"state IN ('waiting','sent','verify')"],['claw_bindings','1'],['agent_transfers',"stage IN ('creating','skills')"],
      ['devices','secret IS NOT NULL OR invite IS NOT NULL'],['members','token IS NOT NULL']
    ])if(tables.has(table))ensure(!db.prepare('SELECT 1 FROM '+table+' WHERE '+unsafe+' LIMIT 1').get());
    ensure(db.prepare('PRAGMA integrity_check(1)').get().integrity_check==='ok'&&!db.prepare('PRAGMA foreign_key_check').get());
  }finally{db.close();}
}
async function verify(file,env,createdAt){
  const scratch=mkdtempSync(join(env.SNAPSHOT_DIR,'.drill-'));
  try{
    const result=await recover(file,join(scratch,'isolated'),env);
    ensure(Date.parse(result.created)===createdAt);
    quarantineProof(result.output);
    return {jobs:result.jobs,operations:result.operations};
  }finally{rmSync(scratch,{recursive:true,force:true});}
}
async function copy(file,env,createdAt){
  const dir=replica(env),target=join(dir,basename(file));
  const original=await digest(file);
  const temp=join(dir,'.pending-'+randomUUID());
  try{
    copyFileSync(file,temp,C.COPYFILE_EXCL);
    try{
      sync(temp);
      ensure(original===await digest(temp));
      await verify(temp,env,createdAt);
      ensure(replica(env)===dir);
      try{linkSync(temp,target);}
      catch(e){if(e.code!=='EEXIST')throw e;}
    }finally{unlinkSync(temp);}
    sync(dir);
    safe(target);
    ensure(replica(env)===dir&&original===await digest(target));
    // Read back the published file too. A previous interrupted run may
    // already have published the exact same contents.
    await verify(target,env,createdAt);
  }catch{throw Error('副本发布或回读失败');}
}
export async function rehearse(file,env){
  let stage='local';
  try{
    safe(env.SNAPSHOT_DIR,true);safe(file);
    const meta=validName(basename(file),env);
    ensure(meta&&resolve(dirname(file))===resolve(env.SNAPSHOT_DIR));
    const result=await verify(file,env,+meta[1]);
    if(env.SNAPSHOT_REPLICA_DIR||env.SNAPSHOT_REPLICA_ID){
      stage='replica';
      await copy(file,env,+meta[1]);
    }
    return {stage:'ok',...result};
  }catch{return {stage};}
}

// Offline standby preparation only. No listener, scheduler or model is started.
export async function inspectStandby(env){
  const dir=replica(env);
  const snapshots=readdirSync(dir).map(name=>({name,meta:validName(name,env)})).filter(r=>r.meta)
    .sort((a,b)=>Number(b.meta[1])-Number(a.meta[1])||b.name.localeCompare(a.name));
  const first=snapshots[0];
  ensure(first);
  const file=join(dir,first.name),createdAt=+first.meta[1];
  safe(file);
  const sha256=await digest(file);
  const result=await verify(file,env,createdAt);
  ensure(sha256===await digest(file));
  return {file,sha256,createdAt,...result};
}
export async function prepareStandby(env,expected,target,maxAgeMinutes){
  ensure(Number.isInteger(maxAgeMinutes)&&maxAgeMinutes>0&&maxAgeMinutes<=10080);
  const report=await inspectStandby(env);
  const age=Date.now()-report.createdAt;
  ensure(report.sha256===expected&&age>=0&&age<=maxAgeMinutes*60000);
  const parent=dirname(resolve(target));
  ensure(safe(parent,true).dev!==safe(replica(env),true).dev);
  // recover creates a new directory exclusively. Pin a local ciphertext copy
  // first, so a mount rotation cannot substitute an older valid snapshot.
  const scratch=mkdtempSync(join(parent,'.standby-'));
  try{
    const file=join(scratch,'source.cps');
    copyFileSync(report.file,file,C.COPYFILE_EXCL);
    ensure(await digest(file)===expected);
    const result=await recover(file,target,env);
    quarantineProof(result.output);
    return result;
  }finally{rmSync(scratch,{recursive:true,force:true});}
}
