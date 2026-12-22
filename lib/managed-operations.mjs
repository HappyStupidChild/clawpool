// Shared, bounded public capability. Do not forward arbitrary local files or environment data.
import {maxWorkerLabels,validSkillName} from './protocol.mjs';

export const managementScopes=['create','agents','slots','models','skills','upgrades'];
export const disabledScopes=()=>Object.fromEntries(managementScopes.map(key=>[key,false]));
export const memberId=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(x)&&!/^(prototype|constructor)$/i.test(x);
export const newAgentId=x=>memberId(x)&&/^[a-z][a-z0-9_-]*$/.test(x)&&!['main','default'].includes(x);
export const routeId=x=>typeof x==='string'&&!x.includes('..')&&/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,63}\/[a-zA-Z0-9][a-zA-Z0-9_.:/@+-]{0,126}$/.test(x);
const list=(items,valid)=>Array.isArray(items)&&items.length<=maxWorkerLabels&&
  items.every(valid)&&new Set(items).size===items.length;
const lists={allowedAgents:memberId,allowedModels:routeId,availableModels:routeId,allowedSkills:validSkillName,removable:memberId};
export function cleanDelegation(raw){
  if(!raw||!managementScopes.every(k=>typeof raw[k]==='boolean')||
    !Object.entries(lists).every(([k,valid])=>list(raw[k],valid)))return;
  return Object.fromEntries([...managementScopes,...Object.keys(lists)].map(k=>[k,raw[k]]));
}
export function validExtension(args){
  return !!args&&Object.keys(args).length===2&&list(args.agents,memberId)&&
    (args.slots===null||Number.isInteger(args.slots)&&args.slots>0&&args.slots<=64)&&
    (args.agents.length>0||args.slots!==null);
}
export function extensionIssue(m,args){
  const d=m?.delegation;
  if(!d)return '需要支持调度端托管的 Worker';
  if(!validExtension(args))return '请选择要追加的成员或更高的并发授权上限';
  if(args.agents.length){
    if(!d.agents)return '未授权调度端追加接单成员';
    if(m.inventoryOverflow||args.agents.some(id=>!m.agents.some(a=>a.id===id)||d.allowedAgents.includes(id)))
      return '智能体已在授权名单或不在本机清单，请重新核对';
    if(d.allowedAgents.length+args.agents.length>maxWorkerLabels)return '授权名单不能超过 256 个成员';
  }
  if(args.slots!==null){
    if(!d.slots)return '未授权调度端提高并发上限';
    if(!Number.isInteger(m.slotCeiling)||args.slots<=m.slotCeiling)return '目标必须高于当前本机并发授权上限';
  }
}
export function managementIssue(m,kind,args){
  if(kind==='dispatch.extend')return extensionIssue(m,args);
  const d=m.delegation;
  // Legacy Workers can still service their original local allowlists.
  if(!d)return;
  if(kind==='agent.add'){
    if(!newAgentId(args.agent))return '新 ID 须为小写字母开头且不能使用保留名称';
    if(m.agents.some(a=>a.id.toLowerCase()===args.agent))return '智能体 ID 已存在';
    if(!d.allowedAgents.includes(args.agent)){
      if(!d.create)return '未授权托管创建此智能体，请核对本机调度端托管范围';
      if(d.allowedAgents.length>=maxWorkerLabels)return '本机成员授权名单已满';
    }
  }
  if((kind==='agent.add'||kind==='model.set')&&args.model!==undefined&&
      !d.allowedModels.includes(args.model)&&!(d.models&&d.availableModels.includes(args.model)))
    return '该模型不在本机授权范围内';
  if((kind==='model.set'||kind==='agent.skills'||kind==='agent.remove')&&args.agent!==undefined&&
     !d.allowedAgents.includes(args.agent))return '请先为该智能体追加本机授权';
  if(kind==='agent.remove'&&!d.removable.includes(args.agent))return '该成员未授权解绑';
  if((kind==='skill.enable'||kind==='skill.disable')&&!d.skills&&!d.allowedSkills.includes(args.skill))
    return '未授权管理该技能';
}
