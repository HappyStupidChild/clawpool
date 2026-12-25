// Only startSnapshots can register a live scheduler. No API accepts a path,
// key, retention override, restore destination or user-supplied file.
import {lstat,readdir,statfs} from 'node:fs/promises';
import {basename,join} from 'node:path';
import {snapshotHealth} from './monitoring.mjs';
import {check} from './pool.mjs';
import {rehearsalAdmin} from './rehearsal-admin.mjs';
import {deleteSnapshot,snapshotRevision} from './snapshot-delete.mjs';
import {validSnapshotSchedule,nextSnapshotAt} from './snapshot-time.mjs';

const running=new WeakMap();
const manualDelay=300000,verifyDelay=30000;
const idFormat=/^[a-f0-9]{24}$/;

async function inspectFile(file){
  const st=await lstat(file,{bigint:true});
  if(!st.isFile()||st.nlink!==1n||st.uid!==BigInt(process.getuid())||(st.mode&0o077n))return null;
  // A replacement, rewrite or permissions change invalidates old verification evidence.
  const signature=[st.dev,st.ino,st.size,st.mtimeNs,st.ctimeNs].join('/');
  return {signature,bytes:Number(st.size)};
}

async function enumerate(config){
  const {dir,pattern}=config,folder=await lstat(dir,{bigint:true});
  if(!folder.isDirectory()||folder.uid!==BigInt(process.getuid())||(folder.mode&0o077n))throw Error('unsafe directory');
  const entries=await readdir(dir,{withFileTypes:true});
  const items=[],seen=new Set();
  let bytes=0;
  for(const entry of entries){
    if(!entry.isFile())continue;
    const fields=entry.name.match(pattern);
    if(!fields)continue;
    const [,manual,stamp,id]=fields;
    const file=join(dir,entry.name);
    let info;
    try{info=await inspectFile(file)}
    catch(error){if(error.code==='ENOENT')continue;throw error}
    if(!info)continue;
    if(seen.has(id))throw Error('ambiguous snapshot');
    seen.add(id);
    bytes+=info.bytes;
    items.push({id,file,...info,createdAt:Number(stamp),manual:!!manual});
  }
  items.sort((a,b)=>b.createdAt-a.createdAt||b.id.localeCompare(a.id));
  const disk=await statfs(dir).catch(()=>null);
  const freeBytes=disk&&Number.isSafeInteger(disk.bavail*disk.bsize)?disk.bavail*disk.bsize:null;
  return {available:true,count:items.length,bytes,freeBytes,items,dirIdentity:[folder.dev,folder.ino].join('/')};
}
const unavailable={available:false,count:0,bytes:0,freeBytes:null,items:[]};
function inventory(manager){
  if(!manager)return Promise.resolve(unavailable);
  if(!manager.scan){
    const scan=enumerate(manager.config).catch(()=>unavailable).finally(()=>{
      if(manager.scan===scan)manager.scan=null;
    });
    manager.scan=scan;
  }
  return manager.scan;
}

function record(pool,actor,action,target){
  // File names (including key identifiers) and verification errors must never
  // be included in the staff event stream or an audit note.
  pool.sql('INSERT INTO audits(at,actor,action,target) VALUES (?,?,?,?)')
    .run(pool.clock(),actor,'snapshots/'+action,target??'');
}
function marker(pool,id){
  return pool.sql('SELECT * FROM snapshot_checks WHERE id=?').get(id);
}
function cooldown(pool){
  const last=marker(pool,'manual')?.startedAt;
  return last==null?null:last+manualDelay;
}
function listed(pool,{id,createdAt,manual,bytes,signature}){
  const result=marker(pool,id);
  const current=result?.signature===signature?result:null;
  return {id,createdAt,bytes,manual,revision:snapshotRevision({id,createdAt,manual,signature}),verifiedAt:current?.verifiedAt??null,failedAt:current?.failedAt??null,
    verifyAllowedAt:current?current.startedAt+verifyDelay:null};
}

export async function snapshotDashboard(pool,requestedPage=1){
  const manager=running.get(pool);
  let files,version;
  // A deletion or a completed backup supersedes any scan already in flight.
  do{
    version=manager?.version;
    files=await inventory(manager);
  }while(manager?.version!==version);
  const {available,count,bytes,freeBytes,items}=files;
  const pages=Math.max(1,Math.ceil(count/50)),page=Math.min(pages,requestedPage);
  // Verification applies to the exact file revision, across all pages.
  // Only the selected page and the potential replacement are sent to the UI.
  const verification={passed:0,failed:0,pending:0,newest:null,firstFailedPage:null};
  const rows=[];
  let manual=null;
  for(const [i,entry] of items.entries()){
    const item=listed(pool,entry);
    if(item.failedAt!=null){
      verification.failed++;
      verification.firstFailedPage??=Math.floor(i/50)+1;
    }else if(item.verifiedAt!=null){
      verification.passed++;
      verification.newest??=item.createdAt;
    }else verification.pending++;
    if(item.manual)manual??=item;
    if(i>=(page-1)*50&&i<page*50)rows.push(item);
  }
  return {now:pool.clock(),...snapshotHealth(pool),configured:!!manager,schedule:manager?.schedule??null,
    keep:manager?.config.keep??null,nextAt:manager?.nextAt??null,available,count,bytes,freeBytes,
    page,pages,autoCount:items.filter(item=>!item.manual).length,manualId:manual?.id??null,manual,verification,
    items:rows,active:manager?.active??null,
    drill:manager?.drills.report()??null,last:manager?.last??null,backupAllowedAt:manager?cooldown(pool):null};
}

function invalidate(manager){
  manager.version++;
  manager.scan=null;
}

export async function snapshotCommand(pool,user,action,body,authorize){
  const verify=action==='verify',remove=action==='delete',drill=action==='drill';
  const manager=running.get(pool);
  if(action==='drill-policy'){
    authorize();
    check(manager,'尚未配置快照存储',409);
    return manager.drills.configure(user.id,body);
  }
  const keys=Object.keys(body);
  if(action==='schedule')check(validSnapshotSchedule(body),'请核对自动备份计划、间隔、时间和时区');
  else if(remove)check(keys.length===4&&typeof body.id==='string'&&idFormat.test(body.id)&&
    typeof body.revision==='string'&&/^[a-f0-9]{32}$/.test(body.revision)&&
    body.confirm===true&&typeof body.lastCopy==='boolean','请核对要删除的快照及确认信息');
  else check(verify||drill?keys.length===1&&typeof body.id==='string'&&idFormat.test(body.id):
    action==='backup'&&!keys.length,'请核对快照操作参数');
  check(manager,'尚未配置快照存储，请先配置快照目录与密钥',409);
  if(action==='schedule'){
    authorize();
    return manager.configure(user,body);
  }
  check(!manager.active,'已有快照操作正在处理，请等待完成',409);
  const previous=manager.version;
  const files=await inventory(manager);
  authorize();
  check(manager===running.get(pool)&&!manager.active&&previous===manager.version,'快照状态已变化，请刷新后重试',409);
  check(files.available,'快照目录不可用，请核对权限和磁盘状态',409);
  if(remove){
    try{
      const result=deleteSnapshot(pool,user,manager,files,body);
      if(manager.last?.id===body.id)manager.last=null;
      return result;
    }finally{invalidate(manager)}
  }
  const item=verify||drill?files.items.find(row=>row.id===body.id):null;
  check(!(verify||drill)||item,'快照不存在或已经轮换，请刷新列表',404);
  const now=pool.clock();
  if(drill){
    const prior=manager.drills.report().items[0];
    check(!prior||prior.startedAt+30000<=now,'演练间隔至少 30 秒',429);
  }else if(verify)check((listed(pool,item).verifyAllowedAt??0)<=now,'同一快照的校验间隔至少 30 秒',429);
  else check((cooldown(pool)??0)<=now,'手动备份间隔至少 5 分钟',429);
  pool.transaction(()=>{
    record(pool,user.id,action,item?.id);
    if(drill)return;
    pool.sql(`INSERT OR REPLACE INTO snapshot_checks(id,signature,startedAt) VALUES(?,?,?)`)
      .run(item?.id??'manual',item?.signature??'',now);
  });
  return manager.begin(action,item,user.id);
}

export function manageSnapshots(pool,config){
  check(!running.has(pool),'定时快照已启用',409);
  pool.db.exec(`CREATE TABLE IF NOT EXISTS snapshot_checks(
    id TEXT PRIMARY KEY,signature TEXT NOT NULL,startedAt INTEGER NOT NULL,verifiedAt INTEGER,failedAt INTEGER
  );
  CREATE TABLE IF NOT EXISTS snapshot_schedule(
    id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL, definition TEXT NOT NULL, nextAt INTEGER
  )`);
  config.pattern=new RegExp('^'+config.prefix+'(manual-)?([0-9]{13})-([a-f0-9]{24})[.]cps$');
  const load=()=>pool.sql('SELECT revision,definition,nextAt FROM snapshot_schedule WHERE id=1').get();
  const saved=load();
  const schedule=saved?JSON.parse(saved.definition):{
    revision:0,enabled:true,mode:'interval',minutes:config.minutes,at:'02:00',timeZone:'Asia/Shanghai'
  };
  check(validSnapshotSchedule(schedule)&&(!saved||saved.revision===schedule.revision&&
    (schedule.enabled?Number.isSafeInteger(saved.nextAt):saved.nextAt===null)),'调度端自动备份计划无效，请核对数据库');
  const manager={config,schedule,drills:rehearsalAdmin(pool,config),version:0,nextAt:saved?.nextAt??null,begin,configure};
  running.set(pool,manager);
  pool.rehearsalStatus=manager.drills.report;
  let timer,busy,scheduled=false;
  function publish(){
    const plan=manager.schedule;
    pool.snapshotSchedule=plan;
    pool.snapshotIntervalSeconds=plan.enabled?(plan.mode==='daily'?86400:plan.minutes*60):null;
  }
  function configure(user,body){
    const updated={...body,revision:body.revision+1};
    const nextAt=nextSnapshotAt(updated,pool.clock());
    pool.transaction(()=>{
      check(body.revision===manager.schedule.revision&&body.revision===(load()?.revision??0),
        '备份计划已由其他管理员更改，请刷新后重新确认',409);
      pool.sql('INSERT OR REPLACE INTO snapshot_schedule(id,revision,definition,nextAt) VALUES(1,?,?,?)')
        .run(updated.revision,JSON.stringify(updated),nextAt);
      const when=updated.mode==='daily'?'daily/'+updated.at+'/'+updated.timeZone:'interval/'+updated.minutes;
      record(pool,user.id,'schedule',(updated.enabled?'on/':'off/')+when);
    });
    manager.schedule=updated;
    manager.nextAt=nextAt;
    // Do not interrupt a running file operation. Discard an old pending tick.
    scheduled=false;
    publish();
    arm();
    return updated;
  }
  function arm(){
    clearTimeout(timer);
    if(manager.nextAt===null||running.get(pool)!==manager)return;
    // Recheck wall time after sleep or a clock correction. No stale interval
    // callback can start a backup once a plan has been switched off.
    const delay=Math.max(0,Math.min(60000,manager.nextAt-pool.clock()));
    timer=setTimeout(tick,delay).unref();
  }
  function tick(){
    if(running.get(pool)!==manager||manager.nextAt===null)return;
    const now=pool.clock();
    if(manager.nextAt<=now){
      // Coalesce missed intervals into one run. Never run two file jobs together.
      manager.nextAt=nextSnapshotAt(manager.schedule,now);
      if(!manager.active)begin('backup');
      else if(!manager.active.automatic)scheduled=true;
    }
    arm();
  }
  function begin(action,item,actor){
    const automatic=!actor;
    const task={action,id:item?.id??null,startedAt:pool.clock(),automatic};
    manager.active=task;
    busy=execute(task,item,actor).finally(()=>{
      manager.active=null;
      invalidate(manager);
      if(scheduled&&running.get(pool)===manager&&manager.schedule.enabled){
        scheduled=false;
        begin('backup');
      }
    });
    return task;
  }
  async function execute(task,item,actor){
    const revision=manager.schedule.revision;
    let id=task.id,ok=false,followUp;
    try{
      if(task.action==='drill'){
        ok=await manager.drills.execute(item);
      }else if(item){
        await config.verify(item.file,item.createdAt);
        ok=(await inspectFile(item.file))?.signature===item.signature;
      }else{
        const file=await config.backup(!task.automatic);
        const match=basename(file).match(config.pattern);
        id=match[3];
        if(manager.drills.policy().enabled)followUp={id,file,createdAt:Number(match[2])};
        ok=true;
      }
    }catch(error){
      if(task.automatic)console.error('控制端快照失败',error.code??'请检查磁盘和数据库');
    }
    const finishedAt=pool.clock();
    manager.last={...task,id,ok,finishedAt};
    try{
      if(task.automatic){
        // Dashboard actions cannot turn an overdue automatic schedule green.
        pool.transaction(()=>{
          pool.event(ok?'备份完成':'备份失败',ok?'控制端加密快照已写入':'请检查磁盘和数据库');
          // A plan changed during a file write owns its own next occurrence.
          if(revision&&revision===manager.schedule.revision)
            pool.sql('UPDATE snapshot_schedule SET nextAt=? WHERE id=1 AND revision=?').run(manager.nextAt,revision);
        });
      }else{
        pool.transaction(()=>{
          if(task.action==='verify')pool.sql('UPDATE snapshot_checks SET verifiedAt=?,failedAt=? WHERE id=?')
            .run(ok?finishedAt:null,ok?null:finishedAt,id);
          record(pool,actor,task.action+(ok?'/succeeded':'/failed'),id);
        });
      }
    }catch{console.error('无法记录快照操作结果')}
    // Keep snapshot success independent of a failed remote mount or drill.
    if(followUp){
      manager.active={action:'drill',automatic:true,id,startedAt:pool.clock()};
      invalidate(manager);
      try{await manager.drills.execute(followUp);}
      catch{console.error('无法记录恢复演练结果');}
    }
  }
  publish();
  if(!saved){
    // Preserve the environment-defined interval on existing deployments.
    // A recent run already covers a restart and need not rotate another file.
    const health=snapshotHealth(pool),now=pool.clock();
    const fresh=!health.lastFailed&&health.lastSuccess!=null&&health.lastSuccess<=now;
    manager.nextAt=fresh?nextSnapshotAt(schedule,health.lastSuccess):now;
  }
  tick();
  return async()=>{
    clearTimeout(timer);
    if(running.get(pool)===manager){
      running.delete(pool);
      delete pool.snapshotIntervalSeconds;
      delete pool.snapshotSchedule;
      delete pool.rehearsalStatus;
    }
    await busy;
  };
}
