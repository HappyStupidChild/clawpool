import {join} from 'node:path';
import {remoteScopes,scopeLabels} from './remote-contract.mjs';
import {remoteStore} from './worker-delegation.mjs';
import {readConfig,LocalError} from '../ops/worker-settings.mjs';

const store=remoteStore(remoteScopes);
export function localRemote(dir,id){
  return {...store.readDelegation(dir,id),labels:scopeLabels};
}
export function saveRemote(dir,id,revision,grants){
  if(!grants||typeof grants!=='object'||Object.keys(grants).length!==remoteScopes.length||
    !remoteScopes.every(k=>typeof grants[k]==='boolean'))throw new LocalError('请核对远程管理授权。');
  for(const k of remoteScopes)if(grants[k]){
    if(['apps','startup','updates'].includes(k)&&!grants.mac)throw new LocalError('请先勾选 Mac 清单。');
    if(['agents','workspaceRead','workspace','plugins','channels','sessions','cron'].includes(k)&&!grants.claw)
      throw new LocalError('请先勾选 OpenClaw 清单。');
    if(k==='workspace'&&!grants.workspaceRead)throw new LocalError('请先勾选工作区读取授权。');
  }
  return store.saveDelegation(dir,id,revision,grants);
}
export function currentRemote(directory,id,env){
  try{
    const dir=join(directory,'ops');
    const local=readConfig(dir,id).env;
    if(env.WORKER_ID!==id||local.WORKER_ID!==id||local.POOL_URL!==env.POOL_URL||local.WORKER_TOKEN!==env.WORKER_TOKEN||
      local.WORKER_MANAGED!=='1'||env.WORKER_MANAGED!=='1')return;
    const {revision,grants}=store.readDelegation(dir,id);
    return {protocol:1,revision,scopes:remoteScopes.filter(k=>grants[k])};
  }catch{return;}
}
