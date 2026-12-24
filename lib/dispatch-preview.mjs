import {check,checkRoute,validId} from './pool.mjs';
import {inspectDispatch} from './preflight.mjs';

const only=(input,fields)=>check(Object.keys(input).every(k=>fields.includes(k)),
  '预检只接受一种派单范围及其调度字段，请勿提交指令、资料或令牌');

// Resolve grant boundaries from current controller data, never from an
// operator-provided department or a browser copy of a published capability.
export function previewDispatch(pool,user,body){
  const admin=user?.role==='admin';
  check(admin || user?.role==='operator','当前角色无权预检派单',403);
  const restricted=key=>{
    if(!Object.hasOwn(body,key))return false;
    check(admin,'仅管理员可预检员工或应用的授权范围',403);
    return true;
  };
  let query,scope,allowed=null,department=null;
  if(restricted('employeeId')){
    only(body,['employeeId','agent','byRole']);
    check(validId(body.employeeId),'请提供员工账号 ID');
    const employee=pool.access.identity(body.employeeId);
    check(employee?.role==='employee','未找到在用的员工账号，请刷新后核对',404);
    query=checkRoute(body);
    check(pool.access.allowed(employee,query),'员工未获该派单目标的授权，请刷新后核对岗位和智能体',403);
    department=employee.department;
    scope={kind:'employee',employeeId:employee.id,department};
  }else if(restricted('appId')){
    only(body,['appId','capability']);
    const {appId,capability}=body;
    const {rule,limits,submissionsPaused}=pool.apps.grantedRoute(appId,capability);
    query=checkRoute(rule);
    allowed=rule.nodes;
    scope={kind:'application',appId,capability,approval:rule.approval,limits,...(submissionsPaused?{submissionsPaused}: {})};
  }else if(restricted('nodes')){
    only(body,['nodes','agent','byRole','tag','skill','desktop']);
    const draft=pool.apps.draftRoute(body);
    query=checkRoute(draft);
    allowed=draft.nodes;
    scope={kind:'draft'};
  }else{
    only(body,['agent','byRole','tag','skill','desktop','pin','needsFiles']);
    check(body.needsFiles===undefined||typeof body.needsFiles==='boolean','文件交接要求须为布尔值');
    query=checkRoute(body);
    if(body.needsFiles)query.needsFiles=true;
    scope={kind:'manual'};
  }
  const owner=scope.kind==='manual'?'user:'+user.id:scope.kind==='employee'?'user:'+scope.employeeId:null;
  return {scope,query,...inspectDispatch(pool,{...query,owner},{allowed,department})};
}
