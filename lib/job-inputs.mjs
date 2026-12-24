import {Reliability,validateReliability} from './reliability.mjs';
import {check,validId} from './pool.mjs';
import {manualHandoff} from './handoff.mjs';
import {jobTitle} from './job-sent.mjs';
import {Drafts,draftSource} from './drafts.mjs';
import {canonicalReferences,referencePrefix,validReferences} from './knowledge.mjs';

const finished=status=>['succeeded','failed','cancelled'].includes(status);
const natural=n=>Number.isSafeInteger(n)&&n>=0;
const stale='原任务已变化，请重新打开详情核对';
const ambiguous='无法从历史记录中单独还原原始指令，请重新填写';

// Keep just the original text boundary, ordered reference IDs and optional
// provenance. The assembled instruction already lives in jobs.prompt.
export class JobInputs{
  constructor(pool,access){
    this.pool=pool;
    this.reliability=new Reliability(pool);
    this.access=access;
    this.drafts=new Drafts(pool,access);
    pool.db.exec(`CREATE TABLE IF NOT EXISTS job_inputs(
      job TEXT PRIMARY KEY REFERENCES jobs(id),promptLength INTEGER NOT NULL,
      knowledge TEXT NOT NULL,copiedFrom TEXT,revision TEXT
    ) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS job_titles(
      job TEXT PRIMARY KEY REFERENCES jobs(id),owner TEXT NOT NULL,title TEXT NOT NULL
    ) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS job_input_holds(job TEXT PRIMARY KEY) WITHOUT ROWID;`);
    // A legacy restore could turn an in-flight task into a cancelled record.
    // The event sequence is reliable even when clocks differ between hosts.
    const recovery=pool.sql("SELECT rowid FROM events WHERE kind='灾备恢复' ORDER BY rowid DESC LIMIT 1").get();
    if(recovery)pool.sql(`INSERT OR IGNORE INTO job_input_holds SELECT j.id FROM jobs j
      JOIN grants g ON g.job=j.id WHERE g.owner GLOB 'user:*' AND (j.agent || ' · ' || j.id) NOT IN
      (SELECT detail FROM events WHERE rowid>? AND kind='新建任务' AND detail IS NOT NULL)`).run(recovery.rowid);

    // Scheduled runs and acceptance trials also have user grants. Never
    // present an automated input, another account's text or a resolved
    // uncertain operation as a personal manual job.
    this.byId=pool.sql(`SELECT j.id,j.status,j.attempts,j.updatedAt,j.agent,j.prompt,
        j.pin,j.tag,j.priority,j.timeoutSec,r.job IS NOT NULL byRole,
        coalesce(req.skill,'') skill,coalesce(req.desktop,0) desktop,
        g.owner,g.department,i.promptLength,i.knowledge,i.copiedFrom
      FROM jobs j JOIN grants g ON g.job=j.id
      LEFT JOIN job_inputs i ON i.job=j.id LEFT JOIN routing r ON r.job=j.id
      LEFT JOIN requirements req ON req.job=j.id
      WHERE j.id=? AND g.owner GLOB 'user:*'
        AND NOT EXISTS(SELECT 1 FROM schedule_runs WHERE jobId=j.id)
        AND NOT EXISTS(SELECT 1 FROM trial_items WHERE jobId=j.id)
        AND NOT EXISTS(SELECT 1 FROM workflow_jobs WHERE jobId=j.id)
        AND NOT EXISTS(SELECT 1 FROM market_jobs WHERE jobId=j.id)
      AND NOT EXISTS(SELECT 1 FROM studio_jobs WHERE jobId=j.id)
        AND NOT EXISTS(SELECT 1 FROM app_jobs WHERE job=j.id)
        AND NOT EXISTS(SELECT 1 FROM restored_jobs WHERE job=j.id)
        AND NOT EXISTS(SELECT 1 FROM job_input_holds WHERE job=j.id)
        AND NOT EXISTS(SELECT 1 FROM resolutions WHERE job=j.id)`);
  }

  #owner(user,row){
    return row?.owner==='user:'+user.id&&
      (user.role==='employee'?!!row.department&&row.department===user.department:!row.department);
  }

  #original(row){
    // Never split on the separator: an author can type it in the instruction.
    // Older records without one are plain text. A legacy mixed input is
    // intentionally ineligible, even if the first separator looks convincing.
    if(row.promptLength===null){
      if(row.prompt.includes(referencePrefix))return null;
      return {prompt:row.prompt,refs:[]};
    }
    let refs;
    try{refs=JSON.parse(row.knowledge);}catch{return null;}
    const n=row.promptLength;
    if(!validReferences(refs)||!natural(n)||!n||
      (refs.length?!row.prompt.startsWith(referencePrefix,n):n!==row.prompt.length))return null;
    const prompt=row.prompt.slice(0,n);
    return prompt.isWellFormed()&&prompt.trim()?{prompt,refs}:null;
  }

  annotate(user,detail){
    const row=this.byId.get(detail.id);
    if(!row)return;
    if(row.copiedFrom&&(user.role!=='employee'||this.#owner(user,row)))detail.copiedFrom=row.copiedFrom;
    const strategy=this.reliability.detail(detail.id);
    if(strategy&&user.role!=='viewer')detail.reliability=strategy;
    if(strategy?.protected||!finished(row.status)||!this.#owner(user,row))return;
    if(this.#original(row))detail.reusable=true;
    else detail.reuseUnavailable='legacy';
  }

  #source(user,id,submit=false){
    const row=validId(id)&&this.byId.get(id);
    check(row&&this.#owner(user,row),'可复用任务不存在',404);
    check(!this.reliability.detail(id)?.protected,'外部操作不能复用为新任务，请按业务编号核查',409);
    check(finished(row.status),submit?stale:'可复用任务不存在',submit?409:404);
    const original=this.#original(row);
    check(original,ambiguous,409);
    const knowledge=[];
    let missing=0;
    for(const ref of original.refs){
      let doc;
      try{doc=this.access.read(user,ref.id??ref);}
      catch(error){if(error.status!==404)throw error;}
      if(doc?.kind==='knowledge')knowledge.push({id:doc.id,name:doc.name,department:doc.department,
        ...(typeof ref==='string'?{}:{start:ref.start,end:ref.end})});
      else missing++;
    }
    return {row,prompt:original.prompt,knowledge,missing};
  }

  draft(user,id){
    const {row,prompt,knowledge,missing}=this.#source(user,id);
    const {agent,attempts,updatedAt,tag,pin,priority,timeoutSec,skill}=row;
    const byRole=!!row.byRole;
    const targetAllowed=this.access.allowed(user,{agent,byRole,tag,pin});
    const staff=user.role==='employee'?{}:{pin,tag,priority,timeoutSec,skill,desktop:!!row.desktop,
      pinAvailable:!pin||this.drafts.registered(pin)};
    return {id,updatedAt,attempts,agent,byRole,targetAllowed,prompt,knowledge,missing,...staff};
  }

  submit(user,body,key){
    const {title:label,fromDraft,handoff,reliability,...input}=body;
    const strategy=validateReliability(reliability,input);
    if(strategy)check(validId(key),'可靠性策略需要有效的 Idempotency-Key');
    const title=jobTitle(label);
    const {copyOf,acknowledgeMissing,knowledge=[],prompt}=input;
    let parent=null,revision=fromDraft===undefined?null:draftSource(user,fromDraft,input,key);
    if(copyOf!==undefined){
      check(copyOf&&typeof copyOf==='object'&&!Array.isArray(copyOf)&&Object.keys(copyOf).length===3&&
        validId(copyOf.id)&&natural(copyOf.attempts)&&natural(copyOf.updatedAt),'请提供原任务编号、更新时间和执行次数');
      parent=copyOf.id;
      revision=JSON.stringify([copyOf.updatedAt,copyOf.attempts,acknowledgeMissing??0]);
    }
    check(acknowledgeMissing===undefined||parent&&natural(acknowledgeMissing)&&
      acknowledgeMissing>=1&&acknowledgeMissing<=3,'请核对失效的引用资料数量');
    check(typeof prompt==='string'&&prompt.isWellFormed(),'请填写有效的任务指令');
    const refs=JSON.stringify(canonicalReferences(knowledge));
    const transfer=manualHandoff(handoff,knowledge);
    check(!transfer||this.pool.handoffs,'当前调度端未启用交接',409);
    const p=this.pool;
    return p.transaction(()=>{
      // Repeating a received request must not follow a changed source or
      // overwrite its original boundaries. Distinguish identical rendered
      // prompts composed from different documents or different source jobs.
      const prev=validId(key)&&p.sql(`SELECT j.id,j.prompt,i.promptLength,i.knowledge,i.copiedFrom,i.revision,
        coalesce(t.title,'') title FROM jobs j LEFT JOIN job_inputs i ON i.job=j.id
        LEFT JOIN job_titles t ON t.job=j.id WHERE j.requestKey=?`).get('scope:user:'+user.id+':'+key);
      this.reliability.prior(prev,strategy);
      if(prev){
        check(prev.title===title,'原请求的个人标题不同',409);
        check((p.handoffs?.byJob.get(prev.id)?.plan??null)===(transfer?JSON.stringify(transfer):null),
          '原请求的交接来源或背景不同',409);
        if(prev.promptLength!==null){
          check(prev.promptLength===prompt.length&&prev.prompt.slice(0,prev.promptLength)===prompt&&
            prev.knowledge===refs&&prev.copiedFrom===parent&&prev.revision===revision,
            '原请求的指令、资料或来源不同',409);
          // Documents may have been removed after the first commit. Recheck
          // authorization and every route option against the existing record
          // without re-reading documents or returning the assembled text.
          const prior=this.access.job(user,{...input,knowledge:[],prompt:prev.prompt},key);
          check(prior.duplicate&&prior.id===prev.id,'原任务回执已变化，请核对任务记录',409);
          return prior;
        }
        check(!parent&&!fromDraft,'原请求不包含来源任务或草稿',409);
      }else if(fromDraft){
        this.drafts.consume(user,fromDraft);
      }else if(parent){
        const {row,missing}=this.#source(user,parent,true);
        check(row.updatedAt===copyOf.updatedAt&&row.attempts===copyOf.attempts,stale,409);
        check(missing===(acknowledgeMissing??0),'引用资料已变化，请重新打开原任务并确认失效资料',409);
      }
      if((parent||fromDraft)&&body.pin)check(validId(body.pin)&&this.drafts.registered(body.pin),'固定设备已不可用，请重新选择',409);
      const receipt=this.access.job(user,input,key);
      if(!receipt.duplicate){
        this.reliability.bind(receipt.id,strategy);
        p.sql(`INSERT INTO job_inputs(job,promptLength,knowledge,copiedFrom,revision)
          VALUES(?,?,?,?,?)`).run(receipt.id,prompt.length,refs,parent,revision);
        if(transfer)p.handoffs.accept(receipt.id,user,transfer,input);
        if(title)p.sql('INSERT INTO job_titles(job,owner,title) VALUES(?,?,?)').run(receipt.id,'user:'+user.id,title);
      }
      return receipt;
    });
  }
}
