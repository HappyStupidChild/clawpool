// Extended definitions have a versioned envelope. A sequential-only controller
// must fail closed if pointed at the same database after a rollback.
import {randomUUID} from 'node:crypto';
import {check} from './pool.mjs';

export const controls=['parallel','approval','delaySeconds','ifContains','elsePrompt'];
const text=(s,max)=>typeof s==='string'&&s.trim().length>0&&s.length<=max&&s.isWellFormed()&&!s.includes('\0');
export function rules(s,i,total){
  const {parallel=false,approval=false,delaySeconds=0,ifContains,elsePrompt}=s;
  check(typeof parallel==='boolean'&&typeof approval==='boolean'&&Number.isSafeInteger(delaySeconds)&&
    delaySeconds>=0&&delaySeconds<=604800,'等待时间应为 0 至 604800 秒');
  check(i>0||!(parallel||approval||delaySeconds||ifContains!==undefined),'首步不能等待上一组');
  check(!parallel||i<total-1,'最后一步必须独立汇总');
  check(!parallel||!(approval||delaySeconds||ifContains!==undefined),'并行分支共用本组首步的等待和审批设置');
  check(ifContains===undefined&&elsePrompt===undefined||text(ifContains,80)&&text(elsePrompt,2000),
    '条件分支须同时填写匹配文本和未匹配时的指令');
  return {...(parallel?{parallel}:{}),...(approval?{approval}:{}),...(delaySeconds?{delaySeconds}:{}),
    ...(ifContains?{ifContains,elsePrompt}:{})};
}
export const grouped=steps=>steps.some(s=>controls.some(k=>Object.hasOwn(s,k)));
export function parseDefinition(raw){
  const d=JSON.parse(raw);
  if(Array.isArray(d))return d;
  check(d?.format===2&&Array.isArray(d.steps)&&grouped(d.steps),'工作流版本或步骤无效');
  return d.steps;
}
export function range(steps,i){
  let start=i,end=i;
  while(start>0&&steps[start]?.parallel)start--;
  while(steps[end+1]?.parallel)end++;
  return {start,end};
}
export function dependencies(steps,i){
  const {start}=range(steps,i);
  const previous=start?range(steps,start-1).start:0;
  return Array.from({length:start-previous},(_,k)=>previous+k+1);
}
export function createGroupTables(p){
  p.db.exec(`CREATE TABLE IF NOT EXISTS workflow_gates(
    flow TEXT,step INTEGER,revision TEXT NOT NULL,readyAt INTEGER NOT NULL,
    state TEXT NOT NULL,actor TEXT,decidedAt INTEGER,PRIMARY KEY(flow,step)
  ) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS workflow_choices(
    flow TEXT,step INTEGER,matched INTEGER,PRIMARY KEY(flow,step)
  ) WITHOUT ROWID;`);
}
export function gateFor(p,id,step){
  return p.sql('SELECT step,revision,readyAt,state,actor,decidedAt FROM workflow_gates WHERE flow=? AND step=?').get(id,step);
}
export function decide(p,id,user,body){
  check(user.role==='admin','仅管理员可审批流程',403);
  check(Object.keys(body).every(k=>k==='revision'||k==='decision')&&typeof body.revision==='string'&&
    ['inspect','approve','reject'].includes(body.decision),'请核对审批决定和版本');
  const w=p.sql('SELECT * FROM workflows WHERE id=?').get(id);
  check(w&&w.status==='review','流程已变化，请刷新',409);
  const steps=parseDefinition(w.definition),step=range(steps,w.step-1).end+2;
  const gate=gateFor(p,id,step);
  check(gate?.state==='waiting'&&gate.revision===body.revision&&steps[step-1]?.approval,'审批状态已变化，请刷新',409);
  if(body.decision==='inspect'){
    const {end}=range(steps,step-1);
    const plan=JSON.parse(p.handoffs.byFlow.get(id).plan);
    const rows=steps.slice(step-1,end+1).map((s,i)=>{
      const h=plan[step+i-1];
      return {...s,step:step+i,sources:h.steps,contextLength:h.context.length,files:h.files.length,jobs:h.jobs.length};
    });
    p.event('查看待审步骤',user.id+' · '+w.id+' · '+step);
    return {rows};
  }
  const yes=body.decision==='approve',now=p.clock();
  check(!yes||now>=gate.readyAt,'尚未到达可审批时间',409);
  p.sql('UPDATE workflow_gates SET state=?,actor=?,decidedAt=? WHERE flow=? AND step=?')
    .run(yes?'approved':'rejected',user.id,now,id,step);
  p.sql('UPDATE workflows SET status=?,updatedAt=? WHERE id=?').run(yes?'running':'cancelled',now,id);
  p.event(yes?'通过工作流审批':'拒绝工作流审批',id+' · '+step+' · '+user.id);
  return {ok:true};
}
export function enqueueGroup(p,w,steps,plan,start,firstJob=null){
  const {end}=range(steps,start);
  let first=firstJob;
  for(let i=start;i<=end;i++){
    if(i===0&&firstJob)continue;
    let route=steps[i];
    if(route.ifContains){
      const src=JSON.parse(plan.plan)[i].steps;
      check(src.length===1,'条件分支需且只能选择一项前序结果');
      const j=p.sql(`SELECT j.status,j.output,(SELECT warning FROM result_warnings WHERE job=j.id) outputWarning FROM workflow_jobs h JOIN jobs j ON j.id=h.jobId
        WHERE h.workflowId=? AND h.step=?`).get(w.id,src[0]);
      check(j?.status==='succeeded'&&!j.outputWarning,'条件来源无效或结果不完整');
      const hit=j.output.includes(route.ifContains);
      p.sql('INSERT INTO workflow_choices VALUES(?,?,?)').run(w.id,i+1,Number(hit));
      if(!hit)route={...route,prompt:route.elsePrompt};
    }
    const {id:job}=p.create(route);
    p.handoffs.advance({...w,step:i},plan,job,route);
    p.sql('INSERT INTO workflow_jobs VALUES(?,?,?)').run(w.id,i+1,job);
    first??=job;
  }
  return first;
}
function cursor(p,w,row,status){
  if(status===w.status&&w.jobId===row.jobId&&w.step===row.step)return;
  p.sql('UPDATE workflows SET status=?,step=?,jobId=?,updatedAt=? WHERE id=?')
    .run(status,row.step,row.jobId,p.clock(),w.id);
  p.event('工作流进度',w.id+' · '+row.step+' · '+status);
}
export function advanceGroup(p,w,steps){
  check(steps.length===w.total&&w.step>=1&&w.step<=w.total,'工作流步骤记录异常');
  const {start,end}=range(steps,w.step-1);
  const jobs=p.sql(`SELECT h.jobId,h.step,j.status FROM workflow_jobs h LEFT JOIN jobs j ON h.jobId=j.id
    WHERE h.workflowId=? ORDER BY h.step`).all(w.id);
  check(jobs.length===end+1&&jobs.every((j,i)=>j.status&&j.step===i+1&&(i>=start||j.status==='succeeded'))&&
    jobs[w.step-1].jobId===w.jobId,'工作流记录不完整');
  const group=jobs.slice(start);
  // Drain work in this group before presenting the first failed checkpoint.
  const busy=group.find(j=>j.status==='running'||j.status==='queued');
  if(busy)return cursor(p,w,busy,'running');
  const error=group.find(j=>j.status==='cancelled')||group.find(j=>j.status!=='succeeded');
  if(error)return cursor(p,w,error,['cancelled','review'].includes(error.status)?error.status:'failed');
  if(end===steps.length-1)return cursor(p,w,jobs[end],'succeeded');
  const index=end+1,step=index+1,next=steps[index];
  const plan=p.handoffs?.byFlow.get(w.id);
  check(plan,'缺少交接计划',409);
  if(next.delaySeconds||next.approval){
    let gate=gateFor(p,w.id,step);
    if(!gate){
      const readyAt=p.clock()+(next.delaySeconds||0)*1000;
      p.sql('INSERT INTO workflow_gates VALUES(?,?,?,?,?,NULL,NULL)')
        .run(w.id,step,randomUUID(),readyAt,next.approval?'waiting':'delay');
      gate=gateFor(p,w.id,step);
      p.event('工作流等待',w.id+' · '+step);
    }
    if(gate.readyAt>p.clock()||gate.state==='waiting')return cursor(p,w,jobs[end],next.approval?'review':'running');
    check(gate.state===(next.approval?'approved':'delay'),'审批状态异常',409);
  }
  const jobId=enqueueGroup(p,w,steps,plan,index);
  cursor(p,w,{jobId,step},'running');
}
