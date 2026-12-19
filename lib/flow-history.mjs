import {createHash} from 'node:crypto';
import {check,checkRoute,validId} from './pool.mjs';

const states=['running','review','succeeded','failed','cancelled'];
const pageSize=25;
const summary=`SELECT w.id,w.name,w.actor,w.step,w.total,w.jobId,w.status,w.createdAt,w.updatedAt,
  j.status jobStatus,j.attempts,j.updatedAt jobUpdatedAt
  FROM workflows w LEFT JOIN jobs j ON j.id=w.jobId`;
const active=w=>w.status==='running'||w.status==='review';

export function flowHistory(p,{page=1,q='',status='',...extra}){
  check(!Object.keys(extra).length && Number.isSafeInteger(page)&&page>0&&page<=1000000&&
    (status===''||states.includes(status)),'请检查工作流筛选条件和页码');
  check(typeof q==='string'&&q.length<=120&&q.isWellFormed()&&!/[\x00-\x1f\x7f]/.test(q),'请检查搜索词，最长 120 个字符');
  q=q.trim();
  const now=p.clock(),args=q?[q,q,q,q]:[];
  // Match literal substrings, including % and _. Never search a definition or task content.
  const match=q?`(instr(lower(w.name),lower(?))>0 OR instr(lower(w.actor),lower(?))>0 OR
    instr(lower(w.id),lower(?))>0 OR EXISTS (SELECT 1 FROM workflow_jobs h
    WHERE h.workflowId=w.id AND instr(lower(h.jobId),lower(?))>0))`:'1';
  const counts=Object.fromEntries(states.map(s=>[s,0]));
  for(const {state,n} of p.sql('SELECT w.status state,count(*) n FROM workflows w WHERE '+match+' GROUP BY w.status').all(...args))
    if(states.includes(state))counts[state]=n;
  const total=status?counts[status]:Object.values(counts).reduce((a,b)=>a+b,0);
  const offset=(page-1)*pageSize;
  if(status)args.push(status);
  const items=offset>=total?[]:p.sql(summary+' WHERE '+match+(status?' AND w.status=?':'')+
    ' ORDER BY w.createdAt DESC,w.rowid DESC LIMIT ? OFFSET ?').all(...args,pageSize,offset);
  return {now,page,pageSize,total,counts,items};
}

export function flowReceipt(p,actor,{requestId,...extra}){
  check(!Object.keys(extra).length&&validId(requestId),'请提供工作流请求号');
  const flow=p.sql('SELECT id FROM workflows WHERE actor=? AND requestId=?').get(actor,requestId);
  check(flow,'当前账号尚未查到这次启动记录，请稍后再查',404);
  return flow;
}

function current(p,id) {
  check(validId(id),'请检查工作流 ID');
  const w=p.sql(summary+' WHERE w.id=?').get(id);
  check(w,'流程不存在',404);
  return w;
}

// A preview is not a reservation. Recompute this in the write transaction,
// including the step's job so a claim, retry or finish invalidates consent
// even before tick() has caught up with that job.
function guard(p,w){
  if(!active(w)||!w.jobStatus||['cancelled','failed'].includes(w.jobStatus)||
      (w.jobStatus==='succeeded'&&w.step===w.total))return null;
  if(!p.sql('SELECT 1 FROM workflow_jobs WHERE workflowId=? AND step=? AND jobId=?').get(w.id,w.step,w.jobId))return null;
  return createHash('sha256').update(JSON.stringify([w.id,w.status,w.updatedAt,w.step,w.total,
    w.jobId,w.jobStatus,w.attempts,w.jobUpdatedAt])).digest('hex');
}

export function confirmFlowCancel(p,id,body){
  check(Object.keys(body).every(k=>k==='cancelGuard'),'请核对取消工作流的参数');
  if(!Object.hasOwn(body,'cancelGuard'))return; // Existing API clients send {}.
  const expected=guard(p,current(p,id));
  check(expected!==null&&body.cancelGuard===expected,'工作流或当前任务状态已变化，请重新核对后再取消',409);
}

export function flowDetail(p,id){
  const now=p.clock(),w=current(p,id);
  check(Number.isInteger(w.total)&&w.total>=2&&w.total<=12&&Number.isInteger(w.step)&&
    w.step>=1&&w.step<=w.total&&states.includes(w.status),'工作流步骤记录异常，请核对数据库',409);
  const definition=p.sql('SELECT definition FROM workflows WHERE id=?').get(id).definition;
  let routes;
  try{
    const steps=JSON.parse(definition);
    if(Array.isArray(steps)&&steps.length===w.total)routes=steps.map(checkRoute);
  }catch{ /* Still show recorded tasks if an old definition is unreadable. */ }
  const rows=p.sql(`SELECT h.step,h.jobId,j.status,j.attempts,j.createdAt,j.updatedAt,j.node,j.agent,j.pin,j.tag,
    r.job IS NOT NULL byRole,r.assignedAgent,req.skill,req.desktop
    FROM workflow_jobs h LEFT JOIN jobs j ON j.id=h.jobId LEFT JOIN routing r ON r.job=j.id
    LEFT JOIN requirements req ON req.job=j.id WHERE h.workflowId=?`).all(id);
  const linked=new Map(rows.map(row=>[row.step,row]));
  const steps=Array.from({length:w.total},(_,i)=>{
    const step=i+1,j=linked.get(step);
    const route=j?.status?{agent:j.agent,byRole:!!j.byRole,pin:j.pin,tag:j.tag,skill:j.skill??'',desktop:!!j.desktop}
      :routes?.[i]??{agent:'',byRole:false,pin:'',tag:'',skill:'',desktop:false};
    const absent=j||step<=w.step||!routes?'missing':active(w)?'waiting':'skipped';
    return {step,...route,jobId:j?.jobId??null,status:j?.status??absent,attempts:j?.attempts??null,
      createdAt:j?.createdAt??null,updatedAt:j?.updatedAt??null,node:j?.node||'',
      assignedAgent:j?.node?(j.byRole?j.assignedAgent||'':j.agent):''};
  });
  return {...w,now,cancelGuard:guard(p,w),steps};
}
