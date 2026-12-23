// Explicit, one-time creation. A dropped table must never silently create an empty fleet.
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync,existsSync,mkdirSync,copyFileSync,chmodSync,lstatSync} from 'node:fs';
import {join} from 'node:path';
import {configuration,connect,initialize} from './postgres.mjs';
import {Pages} from './pages.mjs';
process.umask(0o077);
const [mode,source,...rest]=process.argv.slice(2);
async function seed(){
  const snapshot=()=>{
    const stat=lstatSync(source,{bigint:true});
    if(!stat.isFile()||stat.size<512n||stat.size>2147483648n||
       ['-wal','-shm','-journal'].some(ext=>existsSync(source+ext)))
      throw Error('请先停单机服务、隔离入口、核对无日志的源库副本');
    return [stat.dev,stat.ino,stat.size,stat.mtimeNs,stat.ctimeNs].join('/');
  };
  const before=snapshot();
  const dir=process.env.CLAWPOOL_HA_DIR;
  mkdirSync(dir,{recursive:true,mode:0o700});
  const tmp=mkdtempSync(join(dir,'seed-')),file=join(tmp,'copy.db');
  try{
    // A WAL-mode database may need writable sidecars even when opened read-only.
    // Touch only the private copy, never the operator's read-only mount.
    copyFileSync(source,file);
    if(snapshot()!==before)throw Error('导入过程中源库被改动');
    chmodSync(file,0o600);
    const old=new DatabaseSync(file);
    try{
      for(const table of ['jobs','nodes','inventory','operations','audits'])
        if(!old.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(table))throw Error('请使用已停止的 ClawPool 库');
      if(old.prepare("SELECT 1 FROM jobs WHERE status='running'").get()||
         old.prepare("SELECT 1 FROM operations WHERE status IN ('queued','running')").get())throw Error('请先排空运行任务和运维操作');
      old.exec('PRAGMA journal_mode=WAL');
      return new Pages(file,old).capture();
    }finally{old.close();}
  }finally{rmSync(tmp,{recursive:true,force:true});}
}
let client;
try{
  if(rest.length||!(mode==='--empty'&&!source||mode==='--from-stopped'&&source))throw Error('请选择 --empty 或 --from-stopped 文件名');
  const cfg=configuration(),image=source?await seed():null;
  client=await connect(cfg,()=>{process.exitCode=1;});
  await initialize(client,cfg,image);
  console.log('PostgreSQL 集群已初始化',cfg.cluster,image?.count??0,'页');
}catch(e){
  console.error('未初始化共享调度状态，请核对参数、库完整性、版本和集群是否已存在',e.code||e.name);
  process.exitCode=1;
}finally{await client?.end();}
