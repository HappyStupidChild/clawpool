import { DatabaseSync } from 'node:sqlite';
import { snapshot, recover } from '../lib/snapshot.mjs';
import {initializeReplica,inspectStandby,prepareStandby} from '../lib/rehearsal.mjs';

process.umask(0o077);
const [action,file,target]=process.argv.slice(2);
try {
  if(action==='init-replica'&&process.argv.length===3){
    console.log('SNAPSHOT_REPLICA_ID='+initializeReplica(process.env));
  }else if(action==='standby-check'&&process.argv.length===3){
    const {file:omitted,...report}=await inspectStandby(process.env);
    console.log(JSON.stringify({...report,created:new Date(report.createdAt).toISOString()}));
  }else if(action==='standby-prepare'&&process.argv.length===7&&process.argv[6]==='--primary-isolated'){
    const result=await prepareStandby(process.env,file,target,Number(process.argv[5]));
    console.log('备机已恢复到新目录，尚未开放入口。请核对隔离任务和运维操作',result.jobs,result.operations);
  }else if (action==='backup' && process.argv.length===4) {
    const db=new DatabaseSync(file,{readOnly:true});
    try { console.log('已生成快照',await snapshot(db,process.env)); }
    finally { db.close(); }
  } else if (action==='verify' && process.argv.length===4) {
    const {created}=await recover(file,undefined,process.env);
    console.log('快照认证和数据库检查通过，快照开始时间',created);
  } else if (action==='restore' && process.argv.length===5) {
    const result=await recover(file,target,process.env);
    console.log('已恢复到',result.output,'快照开始时间',result.created);
    console.log('所有节点需手动恢复接单。请先核查旧任务及运维结果，并重新授权成员和动态设备。');
  } else throw Error('用法 init-replica | standby-check | standby-prepare <摘要> <新目录> <最大分钟> --primary-isolated | backup <源数据库> | verify <快照> | restore <快照> <不存在的新目录>');
} catch (error) {
  console.error(error.code==='EEXIST'?'目标已存在，未覆盖':error.message);
  process.exitCode=1;
}
