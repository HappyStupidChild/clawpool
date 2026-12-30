// A requested profile is a closed, versioned set. The controller cannot
// define a scope, change the preset or create the local authorization.
import {readConfig} from '../ops/worker-settings.mjs';
import {permissionState} from '../ops/worker-permission.mjs';
import {readDelegation,saveDelegation,upgradeAccessStore} from './worker-delegation.mjs';
import {localRemote,saveRemote} from './remote-local.mjs';
import {loadPolicy,applyRuntimeProfile} from './device-policy.mjs';
import {localShare} from './worker-share.mjs';
import {readAccessRequest,writeAccessRequest,decideAccessRequest} from './dispatch-settings.mjs';

const agentKeys=['create','agents','slots','models','skills','upgrades'];
const remoteKeys=['mac','claw','apps','startup','updates','agents','workspaceRead','workspace','plugins','channels','sessions','cron','market'];
const assert=ok=>{if(!ok)throw Error('请在本机重新核对登记和升级授权委托');};
const full=keys=>Object.fromEntries(keys.map(k=>[k,true]));
function complete(keys,{grants}){
  assert(Object.keys(grants).length===keys.length&&keys.every(k=>typeof grants[k]==='boolean'));
  return keys.every(k=>grants[k]);
}
function verify(dir,id,url,token){
  const {env}=readConfig(dir,id);
  assert(env.WORKER_ID===id&&env.POOL_URL===url&&env.WORKER_TOKEN===token&&
    env.WORKER_MANAGED==='1'&&env.WORKER_OUTBOX!=='0'&&permissionState(dir,id).enabled);
}

export function delegatedProfile(dir,id,url,token){
  verify(dir,id,url,token);
  return upgradeAccessStore.loadDelegation(dir,id).profileV1;
}

// Called after release verification, never from a command or a web route.
// Record pending *first*. A failed or interrupted write must not silently
// retry, reopen a refusal or turn an earlier manual request into a grant.
export function receiveUpgradeAccess(dir,id,url,token,request){
  const local=[dir,id,url,token];
  if(!writeAccessRequest(...local,request)||request.applyDelegated!==true)return;
  verify(...local);
  const trust=upgradeAccessStore.readDelegation(dir,id);
  const disk=localShare(...local);
  const snapshot=()=>{
    const agents=readDelegation(dir,id),remote=localRemote(dir,id),policy=loadPolicy(dir,id),share=disk.state();
    const needs={agents:!complete(agentKeys,agents),remote:!complete(remoteKeys,remote),
      policy:!policy.mac||!policy.runtime,disk:share.volumeMode!=='write'};
    return {agents,remote,policy,share,needs,covered:!Object.values(needs).some(Boolean)};
  };
  const before=snapshot();
  if(!before.covered&&!trust.grants.profileV1)return;
  function guard(){
    verify(...local);
    const current=readAccessRequest(...local);
    assert(current?.decision==='pending'&&current.operation===request.operation&&
      current.version===request.version&&current.expiresAt===request.expiresAt);
    if(!before.covered)assert(upgradeAccessStore.readDelegation(dir,id).revision===trust.revision);
  }
  // No CLI or network calls on the heartbeat path. Each settings store
  // separately checks its own revision and preserves unrelated grants.
  if(before.needs.policy){guard();applyRuntimeProfile(dir,id,before.policy);}
  if(before.needs.agents){guard();saveDelegation(dir,id,before.agents.revision,full(agentKeys));}
  if(before.needs.remote){guard();saveRemote(dir,id,before.remote.revision,full(remoteKeys));}
  if(before.needs.disk){guard();disk.setVolumeMode(before.share.revision,'write');}
  assert(snapshot().covered);
  guard();
  decideAccessRequest(...local,request.operation,before.covered?'covered':'applied');
}
