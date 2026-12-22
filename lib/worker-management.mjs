// Only the Worker reads/writes this installation's own enrollment. No caller
// supplies paths, env keys, free-form patches or a replacement credential.
import {join} from 'node:path';
import {readDelegation} from './worker-delegation.mjs';
import {localDispatch} from './dispatch-settings.mjs';
import {readConfig,saveConfig} from '../ops/worker-settings.mjs';
import {memberId,routeId,validExtension} from './managed-operations.mjs';
import {maxWorkerLabels,validSkillName} from './protocol.mjs';

const guard=ok=>{if(!ok)throw Error('本机配置、登记或托管权限发生变化')};
export function workerManagement(directory,id,env){
  const dir=join(directory,'ops');
  function read(){
    const current=readConfig(dir,id),config=current.env;
    guard(config.WORKER_ID===env.WORKER_ID&&config.POOL_URL===env.POOL_URL&&
      config.WORKER_TOKEN===env.WORKER_TOKEN&&config.WORKER_MANAGED==='1'&&env.WORKER_MANAGED==='1');
    const {revision,grants}=readDelegation(dir,id);
    return {current,revision,grants,dispatch:localDispatch(config)};
  }
  function verify(initial){
    const next=read();
    guard(initial&&initial.revision===next.revision&&initial.current.inode===next.current.inode&&
      initial.current.original===next.current.original);
    return next;
  }
  function extend(initial,args,created=false){
    guard(validExtension(args));
    const {current,dispatch,grants}=verify(initial),changes={};
    if(args.agents.length){
      guard(created?grants.create&&args.agents.length===1&&args.slots===null:grants.agents);
      const ids=dispatch.agents.concat(args.agents);
      guard(ids.length<=maxWorkerLabels&&new Set(ids).size===ids.length);
      changes.AGENTS=ids.join(',');
    }
    if(args.slots!==null){
      guard(!created&&grants.slots&&args.slots>dispatch.slotCeiling);
      changes.WORKER_SLOT_CEILING=String(args.slots);
    }
    saveConfig(dir,id,current,changes);
    const next=read();
    guard(next.revision===initial.revision&&Object.entries(changes).every(([k,v])=>next.current.env[k]===v));
    return next.dispatch;
  }
  return {read,verify,extend};
}

export function describeManagement(state,inventory,{models,skills,removable}){
  const bounded=(items,valid)=>[...new Set(items)].filter(valid).slice(0,maxWorkerLabels);
  const claw=inventory.configuration?.claw;
  const configured=[inventory.model,...inventory.agents.map(a=>a.model)];
  if(claw&&!claw.truncated){
    for(const p of claw.providers){
      if(!p.redacted)for(const m of p.models)if(!m.redacted)configured.push(p.id+'/'+m.id);
    }
  }
  return {...state.grants,allowedAgents:state.dispatch.agents,allowedModels:bounded(models,routeId),
    availableModels:bounded(configured,routeId),allowedSkills:bounded(skills,validSkillName),removable:bounded(removable,memberId)};
}
