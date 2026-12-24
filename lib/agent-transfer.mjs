// Worker changes cover the model reference, local skills and routing. Staff profiles stay on the controller.
// The destination stays out of the effective roster until an explicit handoff.
import {createHash,randomUUID} from 'node:crypto';
import {check,validId} from './pool.mjs';
import {only,revisionId} from './device-settings.mjs';
import {managementIssue,newAgentId,routeId} from './managed-operations.mjs';
import {checkPositions} from './organization.mjs';
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const member=(n,id)=>n?.machine?.agents.find(a=>a.id===id);
const transferFields=['source','agent','target','member','skills','move'];
const stages="('creating','skills')";
const targets=p=>new Map(p.nodes({readOnly:true}).map(n=>[n.id,n]));
const skillList=a=>a?.skills?.filter(s=>s.enabled).map(s=>s.name).sort();
const identity=(n,a,copy)=>hash([n.machine.fingerprint,n.department,a.id,a.name,a.model||n.machine.model,
  copy?skillList(a):null,a.policy]);
const ready=(p,n)=>n?.online&&!n.mock&&!n.setupPending&&n.machine?.gateway&&n.machine.ready&&!n.machine.inventoryOverflow&&
  Math.abs(p.clock()-n.machine.checkedAt)<90000&&!n.maintenance&&!n.delivery?.blocked&&!n.delivery?.pending&&!p.stages?.reserved(n.id);
export function prepareTransfers(p){
  p.db.exec(`CREATE TABLE IF NOT EXISTS agent_transfers(
    id TEXT PRIMARY KEY,actor TEXT,request TEXT,revision TEXT,source TEXT,agent TEXT,target TEXT,member TEXT,
    spec TEXT,stage TEXT,operation TEXT,at INTEGER,updatedAt INTEGER,UNIQUE(actor,request));
    CREATE UNIQUE INDEX IF NOT EXISTS one_destination ON agent_transfers(target,member) WHERE stage IN ${stages};
    CREATE TRIGGER IF NOT EXISTS invalidate_transfer AFTER DELETE ON inventory BEGIN
      UPDATE agent_transfers SET stage='stopped' WHERE target=OLD.node AND stage IN ${stages};
    END;`);
}
export const transferHolds=p=>new Set(p.sql('SELECT target,member FROM agent_transfers WHERE stage IN '+stages)
  .all().map(r=>r.target+'/'+r.member));
const includesStaff=d=>Object.hasOwn(d,'staff');
const fields=d=>includesStaff(d)?[...transferFields,'staff']:transferFields;
const sourceAllowed=(from,a,plan)=>from.agents.includes(a.id)||!!(plan.staff&&a.scheduleHold);
function preview(p,body){
  const {source,agent,target,member:id,skills,move}=body;
  check(only(body,fields(body))&&[source,agent,target].every(validId)&&
    newAgentId(id)&&(source!==target||!move&&includesStaff(body))&&typeof skills==='boolean'&&typeof move==='boolean','迁移需要不同的 Mac，同机复制请从员工档案发起');
  if(includesStaff(body))check(p.staff&&only(body.staff,['identity','revision','name'])&&
    revisionId(body.staff.identity)&&revisionId(body.staff.revision)&&typeof body.staff.name==='string','请检查来源档案和目标姓名');
  const nodes=targets(p),from=nodes.get(source),to=nodes.get(target),a=member(from,agent);
  check(ready(p,from)&&ready(p,to)&&a&&to.machine.managed&&to.machine.delegation,'请核对两端在线状态、清单、目标托管授权和运维队列',409);
  check(from.department===to.department,'仅支持同部门迁移，请先核对信任范围',409);
  check(sourceAllowed(from,a,body)&&!from.paused&&!to.paused,'请先核对来源接单范围与两端暂停状态',409);
  check(!p.sql('SELECT 1 FROM agent_policies WHERE node=? AND agent=?').get(target,id)&&!transferHolds(p).has(target+'/'+id),
    '目标已存在同名策略或迁移任务',409);
  checkPositions(p,to.department,a.policy.roles);
  const model=a.model||from.machine.model;
  check(routeId(model),'无法核实来源模型，需先明确指定已授权模型',409);
  const issue=managementIssue(to.machine,'agent.add',{agent:id,model});
  check(!issue,issue,409);
  const names=skills?skillList(a):[];
  check(names&&names.length<=256&&names.every(name=>to.machine.skills.some(s=>s.name===name&&s.enabled&&s.eligible===true)),
    '来源技能列表未核实或目标缺少可用技能，请先检查两端清单',409);
  if(p.staff)check(!p.sql("SELECT 1 FROM staff_plans WHERE node=? AND agent=? AND state IN ('waiting','sent','verify')").get(target,id),
    '目标已有在途员工创建计划',409);
  const plan={...body,model,names,policy:a.policy,sourceHash:identity(from,a,skills),targetHash:to.machine.fingerprint,
    department:to.department};
  if(body.staff)plan.profile=p.staff.transferProfile(nodes,plan);
  return {plan,revision:hash(plan)};
}
function start(p,user,body){
  const {spec,revision,requestId}=body;
  check(only(body,['spec','revision','requestId'])&&revisionId(revision)&&validId(requestId)&&spec,'请先核对迁移计划');
  const prior=p.sql('SELECT * FROM agent_transfers WHERE actor=? AND request=?').get(user.id,requestId);
  if(prior){
    const old=JSON.parse(prior.spec);
    check(prior.revision===revision&&only(spec,fields(old))&&Object.keys(spec).length===fields(old).length&&
      Object.entries(spec).every(([key,v])=>hash(old[key])===hash(v)),
      '请求号已被其他迁移使用',409);
    return {id:prior.id,duplicate:true};
  }
  const view=preview(p,spec);
  check(view.revision===revision,'来源或目标已变化，请重新预检',409);
  const {source,agent,target,member,model}=view.plan;
  const result=p.fleet.submit({nodes:[target],kind:'agent.add',args:{agent:member,model},requestId:randomUUID()},user);
  const id=randomUUID(),now=p.clock();
  p.sql("INSERT INTO agent_transfers VALUES(?,?,?,?,?,?,?,?,?,'creating',?,?,?)")
    .run(id,user.id,requestId,revision,source,agent,target,member,JSON.stringify(view.plan),result.ids[0],now,now);
  p.event('创建迁移',user.id+' · '+id+' · '+source+'/'+agent+' → '+target+'/'+member);
  return {id};
}
function review(p,row,nodes){
  const plan=JSON.parse(row.spec),from=nodes.get(row.source),to=nodes.get(row.target);
  const a=member(from,row.agent),b=member(to,row.member);
  if(['done','stopped'].includes(row.stage))return {next:'',reason:row.stage==='done'?'已核对并交接':'已结束，未删除本机数据'};
  if(row.status!=='done')return {next:'',reason:['running','pending','queued'].includes(row.status)?'等待目标操作回执':'操作未通过，请核查运维记录'};
  if(!ready(p,from)||!ready(p,to)||!a||!b||to.machine.fingerprint!==plan.targetHash||
    identity(from,a,plan.skills)!==plan.sourceHash||to.department!==plan.department||from.paused||to.paused||
    !sourceAllowed(from,a,plan))return {next:'',reason:'设备、部门或来源配置已变化，或尚未收到完整清单'};
  if(plan.staff){
    try{
      if(p.staff.transferProfile(nodes,plan).guard!==plan.profile.guard)return {next:'',reason:'汇报关系已变化，请结束本次交接并重新核对'};
    }catch(e){
      if(!e.status)throw e;
      return {next:'',reason:e.message};
    }
  }
  if(!to.reportedAgents.includes(b.id)||b.model!==plan.model||b.active)return {next:'',reason:'等待确认目标接单授权、显式模型和空闲状态'};
  if(plan.skills){
    if(!b.skills||plan.names.some(name=>!b.skills.some(s=>s.name===name)))
      return {next:'',reason:'目标智能体技能清单不完整'};
    if(hash(skillList(b))!==hash(plan.names)){
      if(row.stage==='skills'||b.skills.some(s=>!s.editable&&s.enabled!==plan.names.includes(s.name)))
        return {next:'',reason:'技能授权不足或结果不一致，请核对目标技能'};
      return {next:'skills',reason:'目标保持隔离，请确认同步所选技能'};
    }
    if(b.skills.some(s=>s.enabled&&s.eligible!==true))return {next:'',reason:'目标存在不可用的技能'};
  }
  if(b.policy.paused||b.policy.limit!==null||b.policy.roles.length)return {next:'',reason:'目标调度策略已被单独修改，请先核对'};
  if(plan.move&&(a.active||a.queued||p.sql(`SELECT 1 FROM market_jobs m JOIN jobs j ON j.id=m.jobId
    JOIN grants g ON g.job=j.id WHERE j.status='queued' AND j.agent=? AND g.allowed=?`).get(row.agent,JSON.stringify([row.source]))))return {next:'',reason:'等待来源任务排空，固定设备任务不会自动改写'};
  return {next:'complete',reason:plan.staff?(plan.move?'交接后停用来源档案并转交 '+plan.profile.reports+' 位直属员工':'复制档案，保留来源和汇报关系')+'，目标遵循原班次与在职状态':
    plan.move?'待确认启用目标并暂停来源接单':'待确认启用目标，保留来源接单'};
}
function advance(p,user,body){
  const {id,action,operation}=body;
  check(only(body,['id','action','operation'])&&validId(id)&&validId(operation)&&['skills','complete','stop'].includes(action),'请核对操作');
  const row=p.sql('SELECT t.*,o.status FROM agent_transfers t LEFT JOIN operations o ON o.id=t.operation WHERE t.id=? AND stage IN '+stages).get(id);
  check(row?.operation===operation,'迁移记录已经变化',409);
  const nodes=targets(p),plan=JSON.parse(row.spec);
  let stage='stopped',op=operation;
  if(action==='stop'){
    check(!['running','pending','queued','review'].includes(row.status),'请先取消或核对未结束的运维操作',409);
    const b=member(nodes.get(row.target),row.member);
    if(b)p.fleet.agentSettings(row.target,row.member,{...b.policy,paused:true},user.id);
  }else{
    const result=review(p,row,nodes);
    check(result.next===action,result.reason,409);
    if(action==='skills'){
      const receipt=p.fleet.submit({nodes:[row.target],kind:'agent.skills',args:{agent:row.member,skills:plan.names},requestId:randomUUID()},user,undefined,undefined,id);
      op=receipt.ids[0];stage='skills';
    }else{
      p.fleet.agentSettings(row.target,row.member,{...plan.policy,paused:false,expectedDepartment:plan.department},user.id);
      stage='done';
    }
  }
  p.sql('UPDATE agent_transfers SET stage=?,operation=?,updatedAt=? WHERE id=?').run(stage,op,p.clock(),id);
  if(stage==='done'){
    const n=targets(p).get(row.target);
    check(n?.agents.includes(row.member)&&n.ready,'目标被集群或设备策略限制，请核对后再交接',409);
    if(plan.staff)p.staff.transferProfile(nodes,plan,{actor:user.id,id});
    if(plan.move)p.fleet.agentSettings(row.source,row.agent,{...plan.policy,paused:true,expectedDepartment:plan.department},user.id);
  }
  p.event('迁移处理',user.id+' · '+id+' · '+action);
  return {ok:true};
}
export function transfer(p,user,action,body){
  check(!p.demo&&user.role==='admin','仅正式管理员可以迁移',403);
  if(action==='list'){
    check(only(body,[]),'请核对参数');
    const nodes=targets(p);
    return {items:p.sql(`SELECT t.*,o.status FROM agent_transfers t LEFT JOIN operations o ON o.id=t.operation
      ORDER BY (stage IN ${stages}) DESC,updatedAt DESC LIMIT 200`).all().map(r=>{
        const {id,source,agent,target,member,operation,status,stage,updatedAt}=r;
        const {profile,move}=JSON.parse(r.spec);
        return {id,source,agent,target,member,operation,status,stage,updatedAt,...(profile?{profile,move}:{}),...review(p,r,nodes)};
      })};
  }
  p.ensureIntake();
  return p.transaction(()=>{
    if(action==='preview')return preview(p,body);
    if(action==='start')return start(p,user,body);
    return advance(p,user,body);
  });
}
