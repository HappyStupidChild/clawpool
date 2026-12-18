import { DatabaseSync } from 'node:sqlite';
import { snapshot, recover } from '../lib/snapshot.mjs';

process.umask(0o077);
const [action,file,target]=process.argv.slice(2);
try {
  if (action==='backup' && process.argv.length===4) {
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
  } else throw Error('用法 backup <源数据库> | verify <快照> | restore <快照> <不存在的新目录>');
} catch (error) {
  console.error(error.code==='EEXIST'?'目标已存在，未覆盖':error.message);
  process.exitCode=1;
}
