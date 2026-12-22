import {storedText,outputWarning} from './protocol.mjs';
import {check,validId} from './pool.mjs';
import {queueAssessment,waitMs} from './queue-analysis.mjs';

const pageSize=20;
const statuses=['queued','running','succeeded','failed','review','cancelled'];
const tips={
  ready:['有可用位置，正在等待领取','无需重复提交。若长时间未开始，请把任务 ID 提供给管理员。'],
  busy:['当前可接单的智能体都在忙','可继续等待。若不再需要，领取前可以取消。'],
  unavailable:['当前没有可接单的授权目标','请把任务 ID 提供给管理员，核对本部门的派单配置。'],
  authority:['原派单授权或重试条件已变化','请联系管理员核查原任务，确认前不要重复提交。'],
  expired:['已到定时任务的等待期限','请刷新核对最终状态。需要后续执行时，请检查原计划。'],
  running:['正在执行','等待本次执行结束。离开页面不会停止任务。'],
  succeeded:['执行已完成','请在任务详情中查看结果。'],
  failed:['执行失败','请把任务 ID 提供给管理员，核实业务影响后再决定是否重试。'],
  review:['执行结果暂时无法确认','请联系管理员核查实际结果，切勿重复提交。'],
  resolved:['已核查结案','关闭记录不会撤销已发生的业务操作。再次提交前请核实实际结果。'],
  cancelled:['任务已取消','已停止后续派发。如曾执行，请先核实实际业务结果。']
};

const warningTips={
  empty:['未收到文字结果','请把任务 ID 提供给管理员，核对执行记录，避免重复派单。'],
  truncated:['正文过长，已截断','请联系管理员获取完整原文，再使用结果。'],
  omitted:['附件未传输','请联系管理员核对原始附件，再使用结果。'],
  invalid:['正文中的无效字符已替换','请对照原文核实替换处，尤其是数字和名称。']
};

function requireEmployee(user){
  check(user?.role==='employee'&&validId(user.id),'仅员工可查看个人进度',403);
  return 'user:'+user.id;
}

function criteria({page=1,filter='',source='',target='',q='',...extra}){
  check(!Object.keys(extra).length&&Number.isSafeInteger(page)&&page>=1&&page<=1000000&&
    ['','attention',...statuses].includes(filter)&&['','manual','schedule'].includes(source)&&
    ['','agent','role'].includes(target),'请检查个人任务筛选条件和页码');
  check(typeof q==='string'&&q.length<=120&&q.isWellFormed()&&!/[\x00-\x1f\x7f]/.test(q),'请检查任务 ID 或目标，最多 120 个字符');
  return {page,filter,source,target,q:q.trim().toLowerCase()};
}

// Select only the authenticated owner's rows. The original department and
// target determine eligibility even when the last assignee has changed.
// List queries never touch prompts, outputs, Worker names or operator notes.
function select(detail,p){
  return `SELECT j.id,j.agent,j.status,j.attempts,j.createdAt,j.updatedAt,j.pin,j.tag,
    r.job IS NOT NULL byRole,coalesce(req.skill,'') skill,coalesce(req.desktop,0) desktop,
    g.owner,g.department,g.allowed,s.waitingUntil scheduleUntil,NULL trialUntil,
    ${p.handoffs?'(SELECT binary FROM handoff_jobs WHERE job=j.id)':'NULL'} needsFiles,
    CASE WHEN s.jobId IS NULL THEN 'manual' ELSE 'schedule' END source,
    res.at resolvedAt,
    ${detail?`j.prompt,j.priority,j.timeoutSec,j.maxAttempts,
      CASE WHEN j.status='succeeded' THEN CAST(j.output AS BLOB) ELSE NULL END outputBytes,
      EXISTS(SELECT 1 FROM replayable WHERE id=j.id) safeToReplay`:
      `CASE WHEN j.status='succeeded' THEN (SELECT warning FROM result_warnings WHERE job=j.id) END warning`}
    FROM grants g JOIN jobs j ON j.id=g.job
    LEFT JOIN routing r ON r.job=j.id LEFT JOIN requirements req ON req.job=j.id
    LEFT JOIN schedule_runs s ON s.jobId=j.id LEFT JOIN resolutions res ON res.job=j.id
    WHERE g.owner=?`;
}

function classify(j,assess){
  if(j.status==='cancelled'&&j.resolvedAt!==null)return 'resolved';
  if(j.status!=='queued')return j.status;
  const {cause,availability}=assess(j);
  return cause==='authority'||cause==='expired'?cause:availability;
}

function requiresAttention(j,code,now){
  if(j.status==='queued')return now-j.updatedAt>waitMs||!['ready','busy'].includes(code);
  return !!j.warning||['failed','resolved','review'].includes(code);
}

function describe(j,code,now,latest){
  const [reason,action]=j.warning?warningTips[j.warning]:tips[code];
  return {now,code,source:j.source,reason,action,needsReview:code==='review'||code==='resolved',
    attention:requiresAttention(j,code,now),waitingUntil:j.status==='queued'?j.scheduleUntil:null,
    startedAt:latest?.startedAt??null,endedAt:latest?.endedAt??null,resolvedAt:j.resolvedAt};
}

export function personalProgress(p,user,input){
  const owner=requireEmployee(user);
  const {page,filter,source,target,q}=criteria(input);
  const args=[owner],offset=(page-1)*pageSize;
  let sql=select(false,p);
  if(source)sql+=source==='schedule'?' AND s.jobId IS NOT NULL':' AND s.jobId IS NULL';
  if(target)sql+=target==='role'?' AND r.job IS NOT NULL':' AND r.job IS NULL';
  if(q){
    sql+=' AND (instr(lower(j.id),?)>0 OR instr(lower(j.agent),?)>0)';
    args.push(q,q);
  }
  const now=p.clock(),assess=queueAssessment(p,now);
  const counts={all:0,attention:0,...Object.fromEntries(statuses.map(s=>[s,0]))},items=[];
  const current=p.sql('SELECT startedAt,endedAt FROM job_attempts WHERE jobId=? AND attempt=?');
  let total=0;
  for(const j of p.sql(sql+' ORDER BY j.updatedAt DESC,j.rowid DESC').iterate(...args)){
    const {id,agent,byRole,status,attempts,createdAt,updatedAt}=j;
    const code=classify(j,assess),attention=requiresAttention(j,code,now);
    counts.all++;
    counts[status]++;
    if(attention)counts.attention++;
    if(filter==='attention'?!attention:filter&&status!==filter)continue;
    total++;
    if(total<=offset||items.length===pageSize)continue;
    const latest=attempts?current.get(id,attempts):null;
    items.push({id,agent,byRole:!!byRole,status,attempts,createdAt,updatedAt,
      ...(j.warning?{outputWarning:j.warning}:{}),progress:describe(j,code,now,latest)});
  }
  return {now,page,pageSize,total,counts,items};
}

// Do not forward staff diagnostics on failed or uncertain runs. Fetch only
// recorded attempts. An older controller may have no evidence of an attempt.
export function personalDetail(p,user,id){
  const owner=requireEmployee(user);
  const j=p.sql(select(true,p)+' AND j.id=?').get(owner,id);
  check(j,'任务不存在',404);
  const now=p.clock(),code=classify(j,queueAssessment(p,now));
  const runs=p.sql(`SELECT attempt,startedAt,endedAt,outcome,requeued FROM job_attempts
    WHERE jobId=? ORDER BY attempt DESC LIMIT 10`).all(id).map(row=>({...row,requeued:!!row.requeued}));
  const totalRuns=p.sql('SELECT count(*) total FROM job_attempts WHERE jobId=?').get(id).total;
  const {agent,status,attempts,createdAt,updatedAt,priority,timeoutSec,maxAttempts,prompt}=j;
  const output=storedText(j.outputBytes);
  if(status==='succeeded')j.warning=outputWarning(output);
  const progress=describe(j,code,now,runs[0]?.attempt===j.attempts?runs[0]:null);
  return {id,agent,byRole:!!j.byRole,status,attempts,createdAt,updatedAt,priority,timeoutSec,maxAttempts,
    prompt,output,...(j.warning?{outputWarning:j.warning}:{}),node:'',tag:'',pin:'',skill:'',desktop:false,safeToReplay:!!j.safeToReplay,
    progress:{...progress,runs,totalRuns}};
}
