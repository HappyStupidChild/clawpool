import {randomUUID} from 'node:crypto';
import {check,validId} from './pool.mjs';
import {normalizeCalendar,nextSlots,localDate} from './calendar.mjs';
import {validateTemplate} from './templates.mjs';

const grace=10*60_000,queueLifetime=30*60_000;
const roles=['admin','operator','employee'];
const statuses=['active','paused','review','finished','archived'];
const metadata='id,owner,name,agent,byRole,pin,zone,time,days,runLimit,revision,status,used,nextAt,reason,createdAt';
const system={id:'system:schedules'};
const fields=(data,keys)=>data && typeof data==='object' && !Array.isArray(data) &&
  Object.keys(data).every(k=>keys.includes(k));
const changedScope='当前派单权限已变化，请核对后再恢复';
const render=(prompt,date)=>prompt.replaceAll('{{date}}',date);

function validate(input,create=false){
  const keys=['name','prompt','agent','byRole','pin','zone','time','days','limit'];
  if(create)keys.push('confirm','expectedNextAt');
  check(fields(input,keys),'定时派单字段无效，请检查计划内容');
  const {zone,time,days,agent,byRole=false,pin='',limit}=input;
  const {name,prompt}=validateTemplate({name:input.name,prompt:input.prompt});
  check(render(prompt,'2000-01-01').length<=16000,'替换日期后指令不能超过 16000 字符');
  check(validId(agent) && typeof byRole==='boolean' && (pin===''||validId(pin)),'检查目标智能体、角色和指定设备');
  check(Number.isInteger(limit)&&limit>=1&&limit<=90,'计划次数须为 1 至 90 的整数');
  if(create)confirmation(input);
  return {name,prompt,agent,byRole,pin,...normalizeCalendar({zone,time,days}),limit};
}
function confirmation(body){
  check(body.confirm===true && Number.isSafeInteger(body.expectedNextAt),'请预览下次派单时间并明确确认');
}
function publicPlan(row){
  const {days,runLimit,byRole,...plan}=row;
  return {...plan,limit:runLimit,byRole:!!byRole,days:JSON.parse(days)};
}
const preview=(plan,after,remaining=plan.limit)=>remaining?nextSlots(plan,after,Math.min(5,remaining)):[];
function sameRequest(row,plan,at){
  const prev=publicPlan(row);
  return row.initialAt===at && Object.keys(plan).every(k=>k==='days'?
    prev.days.join(',')===plan.days.join(','):prev[k]===plan[k]);
}

export class Schedules{
  constructor(p,access){
    this.pool=p;
    this.access=access;
    this.expiryReason='排队超过 30 分钟未领取，已自动取消';
    p.db.exec(`
      CREATE TABLE IF NOT EXISTS schedules (
        id TEXT PRIMARY KEY,owner TEXT NOT NULL,requestId TEXT NOT NULL,
        name TEXT NOT NULL,prompt TEXT NOT NULL,agent TEXT NOT NULL,byRole INTEGER NOT NULL,pin TEXT NOT NULL,
        zone TEXT NOT NULL,time TEXT NOT NULL,days TEXT NOT NULL,runLimit INTEGER NOT NULL,
        used INTEGER NOT NULL DEFAULT 0,nextAt INTEGER,initialAt INTEGER NOT NULL,
        status TEXT NOT NULL DEFAULT 'active',reason TEXT NOT NULL DEFAULT '',
        revision INTEGER NOT NULL DEFAULT 1,createdAt INTEGER NOT NULL,UNIQUE(owner,requestId)
      );
      CREATE INDEX IF NOT EXISTS schedule_due ON schedules(status,nextAt,id);
      CREATE INDEX IF NOT EXISTS schedule_pin ON schedules(pin,status) WHERE pin<>'';
      CREATE INDEX IF NOT EXISTS schedule_owner ON schedules(owner,createdAt);
      CREATE INDEX IF NOT EXISTS schedules_review_owner ON schedules(owner) WHERE status='review';
      CREATE INDEX IF NOT EXISTS schedule_recent ON schedules(createdAt);
      CREATE TABLE IF NOT EXISTS schedule_runs (
        scheduleId TEXT NOT NULL REFERENCES schedules(id),dueAt INTEGER NOT NULL,
        jobId TEXT UNIQUE REFERENCES jobs(id),reason TEXT NOT NULL DEFAULT '',waitingUntil INTEGER,
        PRIMARY KEY(scheduleId,dueAt)
      ) WITHOUT ROWID;
      CREATE INDEX IF NOT EXISTS schedule_run_dates ON schedule_runs(dueAt);
      CREATE INDEX IF NOT EXISTS schedule_wait ON schedule_runs(waitingUntil) WHERE waitingUntil IS NOT NULL;
    `);
    this.lookup=p.sql('SELECT * FROM schedules WHERE id=?');
    this.findKey=p.sql('SELECT * FROM schedules WHERE owner=? AND requestId=?');
    this.link=p.sql('SELECT scheduleId FROM schedule_runs WHERE jobId=?');
    this.due=p.sql(`SELECT id FROM schedules WHERE status='active' AND nextAt<=? ORDER BY nextAt,id LIMIT 20`);
    this.elapsed=p.sql('UPDATE schedule_runs SET waitingUntil=NULL WHERE waitingUntil<=? RETURNING scheduleId,jobId');
    this.cancel=p.sql(`UPDATE jobs SET status='cancelled',updatedAt=?,output=?
      WHERE id=? AND status='queued' AND attempts=0`);
    this.live=p.sql(`SELECT j.id,j.status FROM schedule_runs r JOIN jobs j ON j.id=r.jobId
      WHERE r.scheduleId=? AND j.status IN ('queued','running')`);
    this.add=p.sql('INSERT INTO schedule_runs(scheduleId,dueAt,jobId,reason,waitingUntil) VALUES(?,?,?,?,?)');
    this.reviewAll=p.sql("SELECT count(*) n FROM schedules WHERE status='review'");
    this.reviewMine=p.sql("SELECT count(*) n FROM schedules WHERE status='review' AND owner=?");
    this.sources=p.sql(`SELECT jobId,dueAt,scheduleId,owner FROM schedule_runs
      JOIN schedules ON schedules.id=scheduleId WHERE jobId IN (SELECT value FROM json_each(?))`);
    p.schedules=this;
  }
  reviewCount(user){
    if(!roles.includes(user.role))return;
    return user.role==='admin'?this.reviewAll.get().n:this.reviewMine.get(user.id).n;
  }
  // Only annotate jobs after the list has been filtered for this user.
  // Operators can inspect execution timing but cannot open other users' plans.
  annotate(user,jobs){
    if(!jobs.length||!roles.includes(user.role))return;
    const rows=this.sources.all(JSON.stringify(jobs.map(j=>j.id)));
    const byJob=new Map(rows.map(row=>[row.jobId,row]));
    for(const job of jobs){
      const record=byJob.get(job.id);
      if(!record)continue;
      job.scheduleDueAt=record.dueAt;
      if(record.owner===user.id||user.role==='admin')job.scheduleId=record.scheduleId;
    }
  }
  #actor(user){
    const actor=validId(user?.id)&&this.access.identity(user.id);
    check(actor && actor.role===user.role && roles.includes(actor.role),'当前用户无权管理定时派单',403);
    return actor;
  }
  #registered(pin){
    return !pin || !this.pool.enabled || this.pool.enabled.has(pin);
  }
  #eligible(actor,plan){
    return roles.includes(actor?.role) && this.access.allowed(actor,{
      agent:plan.agent,byRole:!!plan.byRole,pin:plan.pin,tag:'',
    });
  }
  #checkAccess(actor,plan){
    check(this.#eligible(actor,plan),'定时派单超出当前授权，请核对岗位、智能体及派单范围',403);
    check(this.#registered(plan.pin),'指定设备未登记或已移除，请重新选择',409);
  }
  #visible(actor,id){
    const row=validId(id) && this.lookup.get(id);
    check(row && (row.owner===actor.id||actor.role==='admin'),'计划不存在或无权查看',404);
    return row;
  }
  #slots(row){
    const left=row.runLimit-row.used;
    if(left<=0 || ['finished','archived'].includes(row.status))return [];
    const plan=publicPlan(row);
    if(row.status==='active'){
      const more=left>1?nextSlots(plan,row.nextAt,Math.min(left-1,4)):[];
      return [row.nextAt,...more];
    }
    // A wall-clock rollback must never resurrect a previously consumed date.
    const last=this.pool.sql('SELECT max(dueAt) at FROM schedule_runs WHERE scheduleId=?').get(row.id).at;
    const now=this.pool.clock();
    return preview(plan,last===null?now:Math.max(last,now),left);
  }
  #detail(actor,row){
    const {requestId,initialAt,prompt,...data}=row;
    const runs=this.pool.sql(`SELECT r.dueAt,r.jobId,coalesce(j.status,'skipped') status,
        CASE WHEN x.job IS NOT NULL THEN '结果不明的任务已人工核查并结案' ELSE r.reason END reason
      FROM schedule_runs r LEFT JOIN jobs j ON j.id=r.jobId LEFT JOIN resolutions x ON x.job=r.jobId
      WHERE r.scheduleId=? ORDER BY r.dueAt DESC`)
      .all(row.id).map(r=>({...r}));
    return {...publicPlan(data),...(actor.id===row.owner?{prompt}:{}),slots:this.#slots(row),runs};
  }
  preview(user,body){
    const actor=this.#actor(user),plan=validate(body);
    this.#checkAccess(actor,plan);
    return {slots:preview(plan,this.pool.clock())};
  }
  create(user,body,key){
    const p=this.pool;
    return p.transaction(()=>{
      const actor=this.#actor(user);
      check(validId(key),'定时派单需要有效的 Idempotency-Key');
      const plan=validate(body,true);
      const old=this.findKey.get(actor.id,key);
      if(old){
        check(sameRequest(old,plan,body.expectedNextAt),'请求号已用于其他计划',409);
        return {...this.#detail(actor,old),duplicate:true};
      }
      this.#checkAccess(actor,plan);
      const now=p.clock(),next=nextSlots(plan,now,1)[0];
      check(next===body.expectedNextAt,'派单时间已变化，请重新预览并确认',409);
      check(p.sql("SELECT count(*) n FROM schedules WHERE owner=? AND status<>'archived'").get(actor.id).n<20,
        '每人最多保存 20 个未归档计划，请先归档旧计划',409);
      const id=randomUUID();
      p.sql(`INSERT INTO schedules(id,owner,requestId,name,prompt,agent,byRole,pin,zone,time,days,runLimit,nextAt,initialAt,createdAt)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(id,actor.id,key,plan.name,plan.prompt,plan.agent,+plan.byRole,plan.pin,
          plan.zone,plan.time,JSON.stringify(plan.days),plan.limit,next,next,now);
      this.access.audit(actor,'新建定时派单',id);
      return this.#detail(actor,this.lookup.get(id));
    });
  }
  receipt(user,key){
    const actor=this.#actor(user);
    check(validId(key),'定时派单需要有效的 Idempotency-Key');
    const row=this.findKey.get(actor.id,key);
    check(row,'未查到本人的定时派单回执',404);
    return this.#detail(actor,row);
  }
  detail(user,id){
    const actor=this.#actor(user);
    return this.#detail(actor,this.#visible(actor,id));
  }
  list(user,params=new URLSearchParams()){
    const actor=this.#actor(user);
    for(const k of params.keys())check(['scope','page','status'].includes(k)&&params.getAll(k).length===1,'未知或重复的筛选条件');
    const scope=params.get('scope')??'mine',raw=params.get('page')??'1',page=Number(raw);
    check(['mine','all'].includes(scope) && /^[1-9]\d{0,14}$/.test(raw) && Number.isSafeInteger(page*20),'计划范围或页码无效');
    check(scope!=='all'||actor.role==='admin','仅管理员可查看全部计划',403);
    const filters=[],args=[];
    if(scope==='mine'){filters.push('owner=?');args.push(actor.id);}
    if(params.has('status')){
      const value=params.get('status');
      check(statuses.includes(value),'计划状态无效');
      filters.push('status=?');args.push(value);
    }
    const from=' FROM schedules'+(filters.length?' WHERE '+filters.join(' AND '):'');
    const total=this.pool.sql('SELECT count(*) n'+from).get(...args).n;
    const items=this.pool.sql('SELECT '+metadata+from+' ORDER BY createdAt DESC,rowid DESC LIMIT 20 OFFSET ?')
      .all(...args,(page-1)*20).map(publicPlan);
    return {items,total,page};
  }

  #update(row,status,nextAt,reason,used=row.used){
    const saved=this.pool.sql(`UPDATE schedules SET status=?,nextAt=?,reason=?,used=?,revision=revision+1
      WHERE id=? AND revision=?`).run(status,nextAt,reason,used,row.id,row.revision);
    check(saved.changes,'计划已变化，请刷新后重新核对',409);
  }
  #cancel(jobId,now,reason){
    if(!this.cancel.run(now,reason,jobId).changes)return false;
    this.pool.sql('UPDATE schedule_runs SET reason=?,waitingUntil=NULL WHERE jobId=?').run(reason,jobId);
    this.access.audit(system,'撤回排队中的定时任务',jobId);
    return true;
  }
  #stop(row,status,reason){
    for(const job of this.live.all(row.id))if(job.status==='queued')this.#cancel(job.id,this.pool.clock(),reason);
    this.#update(row,status,null,reason);
  }
  change(user,id,action,body){
    return this.pool.transaction(()=>{
      const actor=this.#actor(user),row=this.#visible(actor,id);
      check(['pause','resume','archive'].includes(action),'计划操作无效');
      check(row.owner===actor.id||action==='pause','只有本人可以恢复或归档此计划',403);
      check(fields(body,action==='resume'?['revision','confirm','expectedNextAt']:['revision']) &&
        Number.isSafeInteger(body.revision) && body.revision>0,'请提供计划当前修订号');
      check(row.revision===body.revision,'计划已变化，请刷新后重新核对',409);
      if(action==='resume'){
        confirmation(body);
        check(['paused','review'].includes(row.status) && row.used<row.runLimit,'当前计划不能恢复',409);
        this.#checkAccess(actor,publicPlan(row));
        const next=this.#slots(row)[0];
        check(body.expectedNextAt===next,'下次派单时间已变化，请刷新后重新确认',409);
        this.#update(row,'active',next,'');
      }else if(action==='pause'){
        check(row.status==='active','仅可暂停启用中的计划',409);
        this.#stop(row,'paused',actor.id===row.owner?'本人暂停计划':'管理员暂停计划');
      }else{
        check(row.status!=='archived','该计划已经归档',409);
        this.#stop(row,'archived','本人归档计划');
      }
      this.access.audit(actor,{pause:'暂停定时派单',resume:'恢复定时派单',archive:'归档定时派单'}[action],row.id);
      return this.#detail(actor,this.lookup.get(id));
    });
  }
  // On startup the registry includes both static and enrolled Workers. During
  // removal the in-memory registry still contains the ID until the write commits.
  reconcileDevices(removed=null){
    const p=this.pool;
    p.transaction(()=>{
      // The last run can still be waiting after a plan exhausts its quota.
      const plans=p.sql(`SELECT id,revision,used,status,pin FROM schedules
        WHERE pin<>'' AND (status='active' OR id IN (
          SELECT r.scheduleId FROM schedule_runs r JOIN jobs j ON r.jobId=j.id
          WHERE r.waitingUntil IS NOT NULL AND j.status='queued'))`+
        (removed===null?'':' AND pin=?')).all(...(removed===null?[]:[removed]));
      for(const row of plans){
        if(removed===null && this.#registered(row.pin))continue;
        this.#stop(row,row.status==='active'?'paused':row.status,'指定设备已移除，请核对设备后重新安排');
        this.access.audit(system,'指定设备已移除，停止定时派单',row.id+' / '+row.pin);
      }
    });
  }
  // Called inside the scope update transaction after pending jobs have been
  // withdrawn. Running work may finish but only the owner can resume a plan.
  restrict(user){
    const active=this.pool.sql(`SELECT id,revision,used,agent,byRole,pin FROM schedules
      WHERE owner=? AND status='active'`).all(user.id);
    let paused=0;
    for(const row of active){
      if(this.#eligible(user,row))continue;
      this.#update(row,'paused',null,changedScope);
      this.access.audit(system,'权限变化暂停定时派单',row.id);
      paused++;
    }
    return paused;
  }
  revoke(ownerId){
    this.pool.transaction(()=>{
      const plans=this.pool.sql("SELECT * FROM schedules WHERE owner=? AND status<>'archived'").all(ownerId);
      for(const row of plans){
        this.#stop(row,'archived','计划发起人已停用');
        this.access.audit(system,'身份停用归档定时派单',row.id);
      }
    });
  }
  retryBlocked(jobId){
    if(this.link.get(jobId))return '定时派单不能手动重试，请先核查原任务，按需另行派单';
  }
  expire(now=this.pool.clock()){
    this.pool.transaction(()=>{
      for(const {scheduleId,jobId} of this.elapsed.all(now)){
        if(!this.#cancel(jobId,now,this.expiryReason))continue;
        const row=this.lookup.get(scheduleId);
        if(row && row.status!=='archived')this.#update(row,row.status,row.nextAt,this.expiryReason);
      }
    });
  }
  settled(jobId){
    const link=this.link.get(jobId);
    if(!link)return;
    const p=this.pool;
    p.transaction(()=>{
      const {status}=p.sql('SELECT status FROM jobs WHERE id=?').get(jobId);
      if(['queued','running'].includes(status))return;
      const reason={failed:'任务执行失败',review:'任务执行时结果不明，请核对最新任务记录',cancelled:'任务已取消'}[status]??'';
      const closed=p.sql(`UPDATE schedule_runs SET reason=?,waitingUntil=NULL
        WHERE jobId=? AND reason=''`).run(reason,jobId);
      if(!closed.changes||!reason)return;
      const row=this.lookup.get(link.scheduleId);
      if(row.status==='archived')return;
      const review=status==='failed'||status==='review';
      const next=review && row.used<row.runLimit?'review':row.status;
      this.#update(row,next,next==='active'?row.nextAt:null,reason);
      if(review)this.access.audit(system,'定时任务需核查',row.id+' / '+jobId);
    });
  }

  #dispatch(id){
    const p=this.pool,row=this.lookup.get(id),now=p.clock();
    if(!row || row.status!=='active' || row.nextAt===null || row.nextAt>now)return;
    const actor=this.access.identity(row.owner);
    if(!actor){this.revoke(row.owner);return;}
    if(!this.#registered(row.pin)){this.reconcileDevices(row.pin);return;}
    const plan=publicPlan(row),at=row.nextAt;
    if(!this.#eligible(actor,plan)){
      this.#stop(row,'paused',changedScope);
      this.access.audit(system,'权限变化暂停定时派单',id);
      return;
    }
    // A long outage can cost multiple dates, but never causes backfill.
    // Today's slot can still be due within grace even after a long outage.
    let dueAt=at,used=row.used,reason='';
    while(used<row.runLimit && now-dueAt>=grace){
      reason='已错过 10 分钟派单窗口，跳过本次';
      this.add.run(id,dueAt,null,reason,null);
      if(++used<row.runLimit)dueAt=nextSlots(plan,dueAt,1)[0];
    }
    if(used>row.used)this.access.audit(system,'定时派单错过窗口',id);
    if(used<row.runLimit && dueAt<=now){
      if(this.live.get(id)){
        reason='上次任务尚未结束，跳过本次';
        this.add.run(id,dueAt,null,reason,null);
        this.access.audit(system,'跳过重叠的定时派单',id);
      }else{
        reason='';
        const prompt=render(row.prompt,localDate(plan,dueAt));
        const {id:jobId}=this.access.job(actor,{agent:row.agent,byRole:plan.byRole,pin:row.pin,
          prompt,maxAttempts:1,safeToReplay:false});
        this.add.run(id,dueAt,jobId,'',now+queueLifetime);
        this.access.audit(actor,'触发定时派单',id+' / '+jobId);
      }
      if(++used<row.runLimit)dueAt=nextSlots(plan,dueAt,1)[0];
    }
    const done=used>=row.runLimit;
    this.#update(row,done?'finished':'active',done?null:dueAt,reason,used);
  }
  tick(){
    const p=this.pool,now=p.clock(),start=performance.now();
    this.expire(now);
    // Bound work per maintenance pass. Recheck inside each write lock, even
    // if another controller scanned the same due rows a moment earlier.
    for(const {id} of this.due.all(now)){
      p.transaction(()=>{
        p.db.exec('SAVEPOINT schedule_dispatch');
        try{
          this.#dispatch(id);
          p.db.exec('RELEASE schedule_dispatch');
        }catch(error){
          p.db.exec('ROLLBACK TO schedule_dispatch; RELEASE schedule_dispatch');
          if(![400,403,409].includes(error.status))throw error;
          const row=this.lookup.get(id);
          if(row?.status==='active'){
            this.#stop(row,'review','计划参数或授权失效，请核查');
            this.access.audit(system,'定时派单需核查',id);
          }
        }
      });
      if(performance.now()-start>=40)break;
    }
  }
}
