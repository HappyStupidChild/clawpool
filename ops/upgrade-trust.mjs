// Local provisioning only. Run as the enrolled account from the Worker
// distribution. This is not a remotely callable Worker operation.
import {readdirSync,realpathSync} from 'node:fs';
import {join} from 'node:path';
import {upgradeAccessStore} from '../lib/worker-delegation.mjs';
import {permissionState} from './worker-permission.mjs';
import {readConfig} from './worker-settings.mjs';

export function provisionUpgradeTrust([action,controller,install,...extra]){
  if(extra.length||!['status','allow-profile-v1','revoke'].includes(action)||
     !controller||!install?.startsWith('/')||realpathSync(install)!==install)
    throw Error('invalid provisioning parameters');
  const dir=join(install,'ops');
  const files=readdirSync(dir).filter(x=>x.endsWith('.env'));
  if(files.length!==1)throw Error('expected exactly one registration');
  const id=files[0].slice(0,-4);
  const inspect=()=>{
    const {env}=readConfig(dir,id);
    if(env.WORKER_ID!==id||env.POOL_URL!==controller||new URL(controller).origin!==controller||
       !(controller.startsWith('https://')||/^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/.test(controller))||
       !permissionState(dir,id).enabled||env.WORKER_MANAGED!=='1'||env.WORKER_OUTBOX==='0')
      throw Error('unconfirmed registration');
    return upgradeAccessStore.readDelegation(dir,id);
  };
  const {grants,revision}=inspect();
  if(action!=='status'&&grants.profileV1!==(action==='allow-profile-v1')){
    if(inspect().revision!==revision)throw Error('registration changed');
    upgradeAccessStore.saveDelegation(dir,id,revision,{profileV1:action==='allow-profile-v1'});
  }
  return {id,profileV1:inspect().grants.profileV1};
}

if(import.meta.main){
  try{console.log(JSON.stringify(provisionUpgradeTrust(process.argv.slice(2))));}
  catch{
    console.error('用法 node ops/upgrade-trust.mjs <status|allow-profile-v1|revoke> <已登记的调度端地址> <独立安装目录绝对路径>。请使用登记账户检查唯一登记、受限管理和远程升级授权。');
    process.exitCode=1;
  }
}
