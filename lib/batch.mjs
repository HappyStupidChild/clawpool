import {check,validId} from './pool.mjs';

// The HTTP handler wraps both the state changes and per-node audit in one transaction.
export function setIntake(pool,access,user,body){
  const {ids,paused}=body;
  check(Array.isArray(ids)&&ids.length>=1&&ids.length<=50&&ids.every(validId),'请选择 1 至 50 台设备');
  check(typeof paused==='boolean'&&Object.keys(body).every(k=>k==='ids'||k==='paused'),'请指定暂停或恢复接单');
  const targets=new Set(ids);
  const nodes=new Map(pool.nodes().map(node=>[node.id,node]));
  const verb=paused?'pause':'resume';
  let changed=0;
  for(const id of targets){
    const node=nodes.get(id);
    check(node,id+' · 未找到设备，请刷新列表后重新选择',404);
    if(node.paused===paused) continue;
    check(!node.maintenance,id+' · 设备正在维护，请先核查运维记录',409);
    try{
      pool.action(id,verb);
    }catch(error){
      if(error.status)check(false,id+' · '+error.message,error.status);
      throw error;
    }
    access.audit(user,'nodes/'+id+'/'+verb,id);
    changed++;
  }
  return {changed,unchanged:targets.size-changed};
}
