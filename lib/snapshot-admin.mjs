// Only startSnapshots can register a live scheduler. No API accepts a path,
// key, retention override, restore destination or user-supplied file.
import {lstat,readdir,statfs} from 'node:fs/promises';
import {basename,join} from 'node:path';
import {snapshotHealth} from './monitoring.mjs';
import {check} from './pool.mjs';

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
  const {dir,pattern}=config,folder=await lstat(dir);
  if(!folder.isDirectory()||folder.uid!==process.getuid()||(folder.mode&0o077))throw Error('unsafe directory');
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
  return {available:true,count:items.length,bytes,freeBytes,items:items.slice(0,50)};
}
const unavailable={available:false,count:0,bytes:0,freeBytes:null,items:[]};
function inventory(manager){
  if(!manager)return Promise.resolve(unavailable);
  if(!manager.scan)manager.scan=enumerate(manager.config).catch(()=>unavailable).finally(()=>{manager.scan=null});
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
  return {id,createdAt,bytes,manual,verifiedAt:current?.verifiedAt??null,failedAt:current?.failedAt??null,
    verifyAllowedAt:current?current.startedAt+verifyDelay:null};
}

export async function snapshotDashboard(pool){
  const manager=running.get(pool),last=manager?.last;
  let files=await inventory(manager);
  // Do not report completion against the file list from before publication.
  if(last!==manager?.last)files=await inventory(manager);
  const now=pool.clock();
  return {now,...snapshotHealth(pool),keep:manager?.config.keep??null,nextAt:manager?.nextAt??null,
    ...files,items:files.items.map(item=>listed(pool,item)),active:manager?.active??null,
    last:manager?.last??null,backupAllowedAt:manager?cooldown(pool):null};
}

export async function snapshotCommand(pool,user,action,body,authorize){
  const verify=action==='verify';
  check(verify?Object.keys(body).length===1&&typeof body.id==='string'&&idFormat.test(body.id):
    action==='backup'&&!Object.keys(body).length,'请核对快照操作参数');
  const manager=running.get(pool);
  check(manager,'尚未配置定时快照，请先配置快照目录与密钥',409);
  check(!manager.active,'已有快照操作正在处理，请等待完成',409);
  const previous=manager.last;
  const files=await inventory(manager);
  authorize();
  check(manager===running.get(pool)&&!manager.active&&previous===manager.last,'快照状态已变化，请刷新后重试',409);
  check(files.available,'快照目录不可用，请核对权限和磁盘状态',409);
  const item=verify?files.items.find(row=>row.id===body.id):null;
  check(!verify||item,'快照不存在或已经轮换，请刷新列表',404);
  const now=pool.clock();
  if(verify)check((listed(pool,item).verifyAllowedAt??0)<=now,'同一快照的校验间隔至少 30 秒',429);
  else check((cooldown(pool)??0)<=now,'手动备份间隔至少 5 分钟',429);
  pool.transaction(()=>{
    record(pool,user.id,action,item?.id);
    pool.sql(`INSERT OR REPLACE INTO snapshot_checks(id,signature,startedAt) VALUES(?,?,?)`)
      .run(item?.id??'manual',item?.signature??'',now);
  });
  return manager.begin(action,item,user.id);
}

export function manageSnapshots(pool,config){
  check(!running.has(pool),'定时快照已启用',409);
  pool.db.exec(`CREATE TABLE IF NOT EXISTS snapshot_checks(
    id TEXT PRIMARY KEY,signature TEXT NOT NULL,startedAt INTEGER NOT NULL,verifiedAt INTEGER,failedAt INTEGER
  )`);
  config.pattern=new RegExp('^'+config.prefix+'(manual-)?([0-9]{13})-([a-f0-9]{24})[.]cps$');
  const interval=config.minutes*60000;
  const manager={config,nextAt:pool.clock()+interval,begin};
  running.set(pool,manager);
  pool.snapshotIntervalSeconds=config.minutes*60;
  let busy,scheduled=false;
  function begin(action,item,actor){
    const automatic=!actor;
    const task={action,id:item?.id??null,startedAt:pool.clock(),automatic};
    manager.active=task;
    busy=execute(task,item,actor).finally(()=>{
      manager.active=null;
      if(scheduled&&running.get(pool)===manager){
        scheduled=false;
        begin('backup');
      }
    });
    return task;
  }
  async function execute(task,item,actor){
    let id=task.id,ok=false;
    try{
      if(item){
        await config.verify(item.file,item.createdAt);
        ok=(await inspectFile(item.file))?.signature===item.signature;
      }else{
        const file=await config.backup(!task.automatic);
        id=basename(file).match(config.pattern)[3];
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
        pool.event(ok?'备份完成':'备份失败',ok?'控制端加密快照已写入':'请检查磁盘和数据库');
      }else{
        pool.transaction(()=>{
          if(item)pool.sql('UPDATE snapshot_checks SET verifiedAt=?,failedAt=? WHERE id=?')
            .run(ok?finishedAt:null,ok?null:finishedAt,id);
          record(pool,actor,task.action+(ok?'/succeeded':'/failed'),id);
        });
      }
    }catch{console.error('无法记录快照操作结果')}
  }
  begin('backup');
  const timer=setInterval(()=>{
    manager.nextAt=pool.clock()+interval;
    if(!manager.active)begin('backup');
    // A long manual verification must not suppress an automatic run.
    else if(!manager.active.automatic)scheduled=true;
  },interval).unref();
  return async()=>{
    clearInterval(timer);
    if(running.get(pool)===manager){
      running.delete(pool);
      delete pool.snapshotIntervalSeconds;
    }
    await busy;
  };
}
