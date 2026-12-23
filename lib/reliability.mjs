// A business reference identifies one intended effect across users and HTTP requests.
// Retain the binding even after cancellation, recovery or manual reconciliation.
import {parseDefinition} from './workflow-groups.mjs';
import {stepsOf} from './business.mjs';
import {createHash,randomUUID} from 'node:crypto';
import {check,validId} from './pool.mjs';
const labels={copy:'文案生成',analysis:'数据分析',query:'只读查询',file:'文件修改',email:'邮件发送',
  order:'订单写入',inventory:'库存变更',publish:'内容发布',approval:'提交审批',finance:'财务操作',other:'其他外部写入'};
const risky=kind=>!['copy','analysis','query'].includes(kind);
const fields=(v,keys)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).every(k=>keys.includes(k));
const ref=v=>validId(v)&&!/^cp_|^gh[pousr]_|^sk-/i.test(v);
const validNote=value=>typeof value==='string'&&value.isWellFormed()&&value.trim().length>=4&&value.length<=160&&
  !/[\p{Cc}\p{Cf}]|cp_[a-z\d_-]{43}|(?:bearer\s|sk-|gh[pousr]_)[a-z\d_-]{10,}/iu.test(value);
const decisions={resume:'恢复工作流断点',take:'人工接管',release:'解除接管',retry:'核实未执行后重试',confirmed:'业务已完成',compensated:'已在业务系统补偿',close:'终止处理'};
const blocked='涉及外部操作，请在「管理中心 → 任务核查」接管并核对业务结果';
export function validateReliability(input,job){
  if(input===undefined)return null;
  check(fields(input,['kind','businessId'])&&typeof input.kind==='string'&&Object.hasOwn(labels,input.kind),
    '请选择任务可靠性类型');
  const {kind,businessId=''}=input;
  check(ref(businessId)||businessId===''&&!risky(kind),'外部操作需要 1 至 64 位业务编号，只允许英文字母、数字、下划线和短横线，请勿输入凭据');
  if(risky(kind))check((job.maxAttempts===undefined||job.maxAttempts===1)&&
    (job.safeToReplay===undefined||job.safeToReplay===false),'外部操作禁止自动重试与失联重派');
  return {kind,businessId};
}
export class Reliability {
  constructor(p){
    this.p=p;
    p.db.exec(`CREATE TABLE IF NOT EXISTS reliability(
      job TEXT PRIMARY KEY REFERENCES jobs(id),kind TEXT NOT NULL,businessId TEXT NOT NULL COLLATE NOCASE,
      owner TEXT,revision TEXT NOT NULL,decision TEXT,retryAttempt INTEGER,reports INTEGER);
      CREATE UNIQUE INDEX IF NOT EXISTS unique_business ON reliability(businessId) WHERE businessId<>'';
      CREATE TABLE IF NOT EXISTS reconciliation_events(
        seq INTEGER PRIMARY KEY AUTOINCREMENT,job TEXT NOT NULL,attempt INTEGER NOT NULL,actor TEXT NOT NULL,
        action TEXT NOT NULL,at INTEGER NOT NULL,note TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS reconciliation_history ON reconciliation_events(job,seq DESC);`);
    this.byJob=p.sql('SELECT * FROM reliability WHERE job=?');
    this.byRef=p.sql("SELECT job FROM reliability WHERE businessId=? AND businessId<>''");
    p.reliability=this;
  }
  prior(prev,value){
    const existing=prev&&this.byJob.get(prev.id);
    if(prev)check((!value&&!existing)||(value&&value.kind===existing?.kind&&value.businessId===existing?.businessId),
      '原请求的业务编号或任务策略不同',409);
    if(value?.businessId){
      const other=this.byRef.get(value.businessId);
      check(!other||other.job===prev?.id,'此业务编号已有派单记录，请先核查原业务，禁止换号重复提交',409);
    }
  }
  bind(id,value){
    if(value)this.p.sql('INSERT INTO reliability(job,kind,businessId,revision) VALUES(?,?,?,?)')
      .run(id,value.kind,value.businessId,randomUUID());
  }
  detail(id){
    const r=this.byJob.get(id);
    return r&&{kind:r.kind,label:labels[r.kind],businessId:r.businessId,protected:risky(r.kind),
      decision:decisions[r.decision]||null};
  }
  instruction(id,prompt){
    const row=this.detail(id);
    if(!row?.protected)return prompt;
    return '业务编号 '+row.businessId+'（'+row.label+'）。先核对业务系统是否已执行，支持幂等键时使用此编号。已执行或无法确认时禁止重复写入，报告核对结果。\n\n'+prompt;
  }
  evidence(id){
    return this.p.sql("SELECT count(*) n,coalesce(sum(outcome='succeeded'),0) successes FROM late_reports WHERE jobId=?").get(id);
  }
  guard(id,status,attempts){
    const r=this.byJob.get(id);
    if(!r&&this.p.workflows?.stepOwner.get(id)&&this.evidence(id).successes)return '原步骤已有成功补传，请核查后处理，禁止重复执行';
    if(!r||!risky(r.kind))return;
    if(status!=='queued')return blocked;
    attempts??=this.p.sql('SELECT attempts FROM jobs WHERE id=?').get(id)?.attempts;
    if(r.retryAttempt!==attempts||r.reports!==this.evidence(id).n)return '补传证据或重试授权已变化，请重新核查业务结果';
  }
  checkpoints({query='',offset=0}={}){
    const p=this.p;
    check(Number.isSafeInteger(offset)&&offset>=0&&offset<=10000000&&typeof query==='string'&&query.length<=64,'断点筛选无效');
    const clause=`FROM workflows w JOIN jobs j ON j.id=w.jobId
      WHERE w.status IN ('failed','review') AND j.status IN ('failed','review') AND j.attempts>0
      AND (?='' OR instr(lower(w.name),?) OR instr(lower(w.id),?) OR instr(lower(j.id),?))`;
    const args=Array(4).fill(query.trim().toLowerCase());
    const total=p.sql('SELECT count(*) n '+clause).get(...args).n;
    const items=p.sql(`SELECT w.*,j.attempts,j.agent,j.node,j.status state,j.updatedAt changed
      ${clause} ORDER BY w.updatedAt DESC,w.id LIMIT 40 OFFSET ?`).all(...args,offset).map(w=>this.checkpoint(w));
    return {items,total,offset,now:p.clock()};
  }
  checkpoint(w){
    const p=this.p,job=w.jobId,reports=this.evidence(job);
    const revision=createHash('sha256').update(JSON.stringify([w.id,w.updatedAt,w.state,w.status,w.step,w.definition,
      job,w.attempts,w.changed,reports.n])).digest('hex');
    let reason=p.retryBlocked(job,w.state,'checkpoint');
    const valid=p.sql(`SELECT count(*) n FROM workflow_jobs wf JOIN jobs j ON j.id=wf.jobId
      WHERE wf.workflowId=? AND wf.step BETWEEN 1 AND ? AND j.status='succeeded'`).get(w.id,w.step-1);
    const attempt=p.sql('SELECT outcome FROM job_attempts WHERE jobId=? AND attempt=?').get(job,w.attempts);
    try{
      if(w.step<1||w.step>w.total||stepsOf(parseDefinition(w.definition)).length!==w.total||
        valid.n!==w.step-1||!['failed','uncertain'].includes(attempt?.outcome))reason='工作流记录不完整，无法恢复';
    }catch{reason='工作流定义无效，无法恢复';}
    if(!['admin','operator'].includes(p.access?.identity(w.actor)?.role))reason='发起人权限已变化';
    if(p.sql('SELECT 1 FROM job_input_holds WHERE job=?').get(job))reason='原步骤已隔离，无法恢复';
    return {job,workflow:w.id,name:w.name,revision,step:w.step,total:w.total,label:'工作流第 '+w.step+' / '+w.total+' 步',
      status:w.state,node:w.node,agent:w.agent,attempts:w.attempts,updatedAt:w.changed,seconds:null,
      reports:reports.n,successes:reports.successes,reason:reason||'',events:this.history(job)};
  }
  history(id){
    return this.p.sql('SELECT attempt,actor,action,at,note FROM reconciliation_events WHERE job=? ORDER BY seq DESC LIMIT 10')
      .all(id).map(e=>({...e,label:decisions[e.action]}));
  }
  resume(user,input){
    const p=this.p;
    check(user.role==='admin','仅管理员可恢复工作流',403);
    check(fields(input,['job','workflow','revision','note'])&&validId(input.job)&&validId(input.workflow)&&
      validNote(input.note),'请提交有效的断点和核查依据');
    return p.transaction(()=>{
      const w=p.sql(`SELECT w.*,j.attempts,j.agent,j.node,j.status state,j.updatedAt changed FROM workflows w JOIN jobs j ON j.id=w.jobId
        WHERE w.id=? AND j.id=? AND w.status IN ('failed','review') AND j.status IN ('failed','review') AND j.attempts>0`).get(input.workflow,input.job);
      check(w,'工作流断点已变化',409);
      const row=this.checkpoint(w);
      check(row.revision===input.revision&&!row.reason,row.reason||'执行记录或补传已变化，请刷新',409);
      p.action(row.job,'retry',w.attempts,'checkpoint');
      p.workflows.setStatus(w,'running');
      p.sql('INSERT INTO reconciliation_events(job,attempt,actor,action,at,note) VALUES(?,?,?,?,?,?)')
        .run(row.job,w.attempts,user.id,'resume',p.clock(),input.note.trim());
      p.event('恢复工作流断点',w.id+' · '+w.step+' · '+user.id);
      return {ok:true,job:row.job};
    });
  }
  list({view='attention',query='',offset=0}={}){
    if(view==='checkpoints')return this.checkpoints({query,offset});
    const p=this.p;
    const filter={attention:"j.status IN ('review','failed')",running:"j.status IN ('running','queued')",
      closed:"r.decision IN ('confirmed','compensated','close')",all:'1'};
    check(Object.hasOwn(filter,view)&&Number.isSafeInteger(offset)&&offset>=0&&offset<=10000000&&
      typeof query==='string'&&query.length<=64,'核查视图或页码无效');
    const pattern=query.trim().toLowerCase(),clause=`FROM reliability r JOIN jobs j ON r.job=j.id
      WHERE ${filter[view]} AND (?='' OR instr(lower(r.businessId),?) OR instr(lower(j.id),?))`;
    const args=[pattern,pattern,pattern];
    const total=p.sql('SELECT count(*) n '+clause).get(...args).n;
    const now=p.clock();
    const items=p.sql(`SELECT r.*,j.status,j.attempts,j.node,j.agent,j.updatedAt,j.timeoutSec,j.deadline
      ${clause} ORDER BY j.updatedAt DESC,j.id LIMIT 40 OFFSET ?`).all(...args,offset).map(r=>this.describe(r,now));
    return {items,offset,total,now};
  }
  describe(r,now){
    const p=this.p,id=r.job,proof=this.evidence(id);
    const seconds=r.status==='running'?Math.ceil((r.deadline-now-30000)/1000):null;
    const phase=seconds===null?'':seconds<=0?'超时待回执':seconds<=r.timeoutSec*.2?'即将超时':'执行中';

    const code=[r.revision,r.attempts,r.status,proof.n].join('/');
    const mayRetry=risky(r.kind)&&['failed','review'].includes(r.status)&&r.kind!=='finance'&&!proof.successes&&r.attempts>0&&
      !p.retryBlocked(id,r.status,'external');
    return {job:id,...this.detail(id),owner:r.owner,revision:code,attempts:r.attempts,node:r.node,
      agent:r.agent,status:r.status,updatedAt:r.updatedAt,phase,seconds,reports:proof.n,successes:proof.successes,
      mayRetry,events:this.history(id)};
  }
  decide(user,input){
    const p=this.p;
    check(user.role==='admin','仅管理员可核查业务任务',403);
    check(fields(input,['job','action','note','revision','businessId','fileVersion'])&&validId(input.job)&&
      typeof input.action==='string'&&input.action!=='resume'&&Object.hasOwn(decisions,input.action),'核查操作无效');
    const {job,action,note,revision,businessId}=input;
    check(validNote(note),
      '核查依据为 4 至 160 字，不得包含凭据或控制字符');
    return p.transaction(()=>{
      const r=p.sql(`SELECT r.*,j.status,j.attempts,j.node,j.agent,j.updatedAt,j.timeoutSec,j.deadline
        FROM reliability r JOIN jobs j ON r.job=j.id WHERE r.job=?`).get(job);
      check(r&&risky(r.kind)&&['review','failed'].includes(r.status),'任务已变化或不属于外部操作核查队列',409);
      const now=p.clock(),row=this.describe(r,now);
      check(revision===row.revision&&businessId===r.businessId,'执行次数、核查人、补传或业务编号已变化，请刷新核对',409);
      const actor=user.id;
      check(action==='take'?r.owner!==actor:r.owner===actor,'请先接管任务并核对处理人',409);
      const fileRetry=action==='retry'&&r.kind==='file';
      check(fileRetry?typeof input.fileVersion==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/.test(input.fileVersion)&&
        validNote('原文件版本 '+input.fileVersion):input.fileVersion===undefined,'请核对并提交原文件版本号');
      const evidence=fileRetry?'原文件版本 '+input.fileVersion+' · '+note.trim():note.trim();
      if(action==='retry'){
        check(row.mayRetry,'财务、已有成功补传或授权变化的任务禁止原地重试',409);
        p.action(job,'retry',r.attempts,'external');
      }else if(!['take','release'].includes(action)){
        const result=p.sql(`UPDATE jobs SET status='cancelled',updatedAt=?
          WHERE id=? AND attempts=? AND status IN ('review','failed')`).run(now,job,r.attempts);
        check(result.changes,'任务已变化',409);
        p.sql('INSERT INTO resolutions VALUES(?,?,?,?)').run(job,actor,note.trim(),now);
      }
      p.sql('UPDATE reliability SET owner=?,revision=?,decision=?,retryAttempt=?,reports=? WHERE job=?')
        .run(action==='take'?actor:null,randomUUID(),action,action==='retry'?r.attempts:null,row.reports,job);
      p.sql('INSERT INTO reconciliation_events(job,attempt,actor,action,at,note) VALUES(?,?,?,?,?,?)')
        .run(job,r.attempts,actor,action,now,evidence);
      p.event('业务核查',job+' · '+actor+' · '+decisions[action]);
      return {ok:true,job,action};
    });
  }
}
