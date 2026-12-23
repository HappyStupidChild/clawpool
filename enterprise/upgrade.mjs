// Upgrade only while ingress and all controllers are stopped. The old version
// cannot re-acquire the database lock after the version fence is advanced.
import {mkdtempSync,rmSync,mkdirSync} from 'node:fs';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {snapshot,recover} from '../lib/snapshot.mjs';
import {configuration,connect} from './postgres.mjs';
import {materialize} from './pages.mjs';
process.umask(0o077);
let client,tmp;
try{
  const config=configuration();
  const [mode,from,cluster,...other]=process.argv.slice(2);
  const parse=v=>v?.match(/^1\.0\.0-rc\.([1-9]\d*)$/)?.[1];
  if(mode!=='--from'||!(+parse(from)<+parse(config.version))||cluster!==config.cluster||other.length)
    throw Error('请核对源版本和集群名称');
  client=await connect(config,()=>{process.exitCode=1;});
  const {rows:[{won}]}=await client.query('SELECT pg_try_advisory_lock(hashtextextended($1,0)) won',['cp-ha:'+cluster]);
  if(!won)throw Error('仍有主节点');
  const {rows:[meta]}=await client.query('SELECT * FROM cp_ha_cluster WHERE cluster=$1 AND version=$2 AND config=$3',
    [cluster,from,config.config]);
  if(!meta?.pages)throw Error('请核对版本和非空源库');
  mkdirSync(process.env.CLAWPOOL_HA_DIR,{recursive:true,mode:0o700});
  tmp=mkdtempSync(join(process.env.CLAWPOOL_HA_DIR,'upgrade-'));
  const path=join(tmp,'pool.db');
  await materialize(client,meta,path);
  const db=new DatabaseSync(path,{readOnly:true});
  try{
    if(db.prepare("SELECT 1 FROM jobs WHERE status IN ('queued','running')").get()||
       db.prepare("SELECT 1 FROM operations WHERE status IN ('queued','running')").get()||
       db.prepare("SELECT 1 FROM workflows WHERE status='running'").get()||
       db.prepare("SELECT 1 FROM update_plans WHERE state IN ('applying','observing')").get())
      throw Error('请先排空调度任务');
    const destination=join(process.env.SNAPSHOT_DIR,'before-'+from+'-'+cluster+'-'+meta.epoch);
    const env={...process.env,SNAPSHOT_DIR:destination};
    const saved=await snapshot(db,env);
    if(!(await recover(saved,undefined,env)).verified)throw Error('升级前备份校验未通过');
  }finally{db.close();}
  const changed=await client.query(`UPDATE cp_ha_cluster SET version=$2 WHERE cluster=$1 AND version=$3
    AND epoch=$4 AND revision=$5 AND root=$6`,[cluster,config.version,from,meta.epoch,meta.revision,meta.root]);
  if(changed.rowCount!==1)throw Error('版本或库发生变化');
  console.log('备份校验通过，已更新集群版本约束',cluster,from,config.version);
}catch(e){
  console.error('无法确认升级，请核对集群锁、版本、待处理任务和快照，检查共享库后再启动服务',e.code||e.name);
  process.exitCode=1;
}finally{
  await client?.end();
  if(tmp)rmSync(tmp,{recursive:true,force:true});
}
