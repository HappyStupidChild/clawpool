import {validSkillName,deliveredText,storedText,outputWarning,maxWorkerLabels,onlineMs} from './protocol.mjs';
import {prepareResultWarnings} from './result-warnings.mjs';
import {rejectHeartbeat} from './worker-connections.mjs';
import {metrics} from './monitoring.mjs';
import {availableAgent,desktopLocks,dispatchLoad,inPreferenceWindow} from './routing.mjs';
import {dispatchLimits} from './resource-policy.mjs';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export function check(ok, message, status = 400) {
  if (!ok) throw Object.assign(new Error(message), { status });
}
export const validId = value => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(value);
const integer = (x, lo, hi) => Number.isInteger(x) && x >= lo && x <= hi;
const labels = a => Array.isArray(a) && a.length <= maxWorkerLabels && a.every(validId);
export { onlineMs };
const leaseMs = 45_000;
const historySize = 24;

export function checkRoute({agent,tag='',pin='',byRole=false,skill='',desktop=false}) {
  check(validId(agent) && (tag === '' || validId(tag)) && (pin === '' || validId(pin)), '检查智能体、标签或节点名');
  check(typeof byRole==='boolean','当前来源不允许按角色派单');
  check((skill===''||validSkillName(skill))&&typeof desktop==='boolean','技能或桌面要求无效');
  return {agent,byRole,tag,pin,skill,desktop};
}

export function resultOutcome(result) {
  const {jobId,lease,ok,uncertain,output}=result;
  const valid=uncertain===true ? !Object.hasOwn(result,'ok') :
    (uncertain===undefined || uncertain===false) && typeof ok==='boolean';
  check(validId(jobId) && validId(lease) && valid &&
    typeof output==='string' && output.length<=64000,'结果格式不合法');
  return uncertain?'uncertain':ok?'succeeded':'failed';
}

export class Pool {
  #history = new Map();

  constructor({ file = ':memory:', clock = Date.now, demo = false, enabled }) {
    if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(file);
    this.clock = clock;
    this.demo = demo;
    this.enabled = enabled;
    this.db.exec(`
      PRAGMA busy_timeout = 5000;
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = FULL;
      PRAGMA busy_timeout = 3000;
      CREATE TABLE IF NOT EXISTS storage_probe (id INTEGER PRIMARY KEY,payload BLOB);
      CREATE TABLE IF NOT EXISTS nodes (
        id TEXT PRIMARY KEY, agents TEXT, tags TEXT, slots INTEGER,
        mock INTEGER, cpu INTEGER, memory INTEGER, lastSeen INTEGER, paused INTEGER DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS limits (id TEXT PRIMARY KEY, cap INTEGER);
      CREATE TABLE IF NOT EXISTS jobs (
        id TEXT PRIMARY KEY, agent TEXT, tag TEXT, pin TEXT, prompt TEXT,
        priority INTEGER, status TEXT, node TEXT DEFAULT '', attempts INTEGER DEFAULT 0,
        maxAttempts INTEGER, timeoutSec INTEGER, createdAt INTEGER, updatedAt INTEGER,
        output TEXT DEFAULT '', lease TEXT, expires INTEGER, deadline INTEGER, requestKey TEXT UNIQUE
      );
      CREATE TABLE IF NOT EXISTS job_attempts (
        jobId TEXT NOT NULL, attempt INTEGER NOT NULL CHECK(attempt>0),
        node TEXT NOT NULL, agent TEXT NOT NULL, startedAt INTEGER NOT NULL, endedAt INTEGER,
        outcome TEXT NOT NULL DEFAULT 'running' CHECK(outcome IN ('running','succeeded','failed','uncertain')),
        requeued INTEGER NOT NULL DEFAULT 0 CHECK(requeued IN (0,1)),
        PRIMARY KEY(jobId,attempt)
      ) WITHOUT ROWID;
      CREATE INDEX IF NOT EXISTS traced_success ON job_attempts(node,agent,endedAt DESC)
        WHERE outcome='succeeded' AND endedAt IS NOT NULL;
      CREATE TABLE IF NOT EXISTS requirements (job TEXT PRIMARY KEY,skill TEXT NOT NULL,desktop INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS routing (job TEXT PRIMARY KEY,assignedAgent TEXT);
      CREATE TABLE IF NOT EXISTS dispatch_order (node TEXT, agent TEXT, serial INTEGER, PRIMARY KEY(node,agent));
      CREATE INDEX IF NOT EXISTS dispatch_serial ON dispatch_order(serial);
      CREATE TABLE IF NOT EXISTS grants (job TEXT PRIMARY KEY, owner TEXT NOT NULL, allowed TEXT, department TEXT);
      CREATE INDEX IF NOT EXISTS grants_owner ON grants(owner);
      CREATE TABLE IF NOT EXISTS integration_holds (job TEXT PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS resolutions (job TEXT PRIMARY KEY, actor TEXT NOT NULL, note TEXT NOT NULL, at INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS job_filter ON jobs(status,createdAt);
      CREATE TABLE IF NOT EXISTS replayable (id TEXT PRIMARY KEY);
      CREATE INDEX IF NOT EXISTS job_queue ON jobs(status,priority DESC,createdAt);
      CREATE INDEX IF NOT EXISTS success_time ON jobs(node,agent,updatedAt DESC) WHERE status='succeeded';
      CREATE INDEX IF NOT EXISTS job_wait ON jobs(updatedAt) WHERE status='queued';
      CREATE INDEX IF NOT EXISTS job_recent ON jobs(createdAt DESC);
      CREATE TABLE IF NOT EXISTS market_jobs(jobId TEXT PRIMARY KEY,run TEXT,step TEXT);
      CREATE TABLE IF NOT EXISTS studio_jobs(jobId TEXT PRIMARY KEY,run TEXT,step TEXT,session TEXT,tools TEXT);
      CREATE TABLE IF NOT EXISTS events (at INTEGER, kind TEXT, detail TEXT);
      CREATE INDEX IF NOT EXISTS event_backup ON events(kind) WHERE kind IN ('备份完成','备份失败','灾备恢复');
      CREATE INDEX IF NOT EXISTS event_backup_removed ON events(kind) WHERE kind='定时副本已清空';
    `);
    prepareResultWarnings(this);
    this.prepareRetryHistory();
  }
  prepareRetryHistory() {
    // Old restored databases recorded a recovery event, but no per-job quarantine.
    // Only migrate those once. A current snapshot seals exact job IDs during recovery.
    if (!this.sql("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='restored_jobs'").get()) {
      this.transaction(()=>{
        this.db.exec('CREATE TABLE restored_jobs (job TEXT PRIMARY KEY)');
        const recovery=this.sql("SELECT rowid FROM events WHERE kind='灾备恢复' ORDER BY rowid DESC LIMIT 1").get();
        // Legacy create() recorded "agent · UUID". Compare insertion order across the recovery
        // boundary, not timestamps from different hosts. Missing provenance stays quarantined.
        if(recovery) this.sql(`INSERT INTO restored_jobs SELECT id FROM jobs
          WHERE status IN ('failed','review','queued','running') AND (agent || ' · ' || id) NOT IN
          (SELECT detail FROM events WHERE rowid>? AND kind='新建任务' AND detail IS NOT NULL)`).run(recovery.rowid);
      });
    }
    this.retrySource=this.sql(`SELECT g.owner,g.department,j.agent,j.pin,j.tag,r.job IS NOT NULL byRole,
      EXISTS (SELECT 1 FROM integration_holds WHERE job=j.id) held,
      EXISTS (SELECT 1 FROM restored_jobs WHERE job=j.id) restored
      FROM jobs j LEFT JOIN grants g ON g.job=j.id LEFT JOIN routing r ON r.job=j.id WHERE j.id=?`);
  }
  // The grant freezes the original department. Re-check the requested target
  // (never the last concrete assignee) against current membership on each run.
  #userBlocked({owner,department,agent,byRole,pin,tag},actors) {
    if(!owner?.startsWith('user:'))return;
    const id=owner.slice(5);
    let actor=actors?.get(id);
    if(actor===undefined){
      actor=this.access?.identity(id)??null;
      actors?.set(id,actor);
    }
    if(!actor)return '原提交用户已停用或授权无效，请核查后重新申请';
    const sameScope=actor.role==='employee'?department && actor.department===department:!department;
    if(!sameScope || !this.access.allowed(actor,{agent,byRole:!!byRole,pin,tag}))
      return '原提交用户的部门或派单授权已变化，请核查后重新申请';
  }
  queuedBlock(job,actors) {
    return job.attempts?this.retryBlocked(job.id,'queued'):this.#userBlocked(job,actors);
  }
  retryBlocked(id,status,verified=false) {
    if(verified!=='external'){
      const reason=this.reliability?.guard(id,status);
      if(reason)return reason;
    }
    if(this.handoffs?.held.get(id))return '交接资料已移除，请重新选择来源并创建任务';
    const source=this.retrySource.get(id)??{};
    const {owner,restored,held}=source;
    if(restored) return '灾备恢复前的任务已隔离，请先核查原执行结果，重新授权后再新建任务';
    if(this.sql('SELECT 1 FROM market_jobs WHERE jobId=?').get(id))return '请在应用市场查看并重新提交';
    if(this.studio&&this.sql('SELECT 1 FROM studio_jobs WHERE jobId=?').get(id))return '请在工作流画布核查并重试此节点';
    const trial=this.trials?.retryBlocked(id);
    if(trial)return trial;
    const schedule=this.schedules?.retryBlocked(id);
    if(schedule)return schedule;
    if(held)return '集成授权已变更，请先核查原任务，再通过已授权的入口重新申请';
    if(owner?.startsWith('app:')) return '外部应用任务须由原应用重新申请，避免绕过审批与配额';
    return this.#userBlocked(source) ?? this.workflows?.retryBlocked(id,status,verified==='checkpoint');
  }
  publicJob({lease,expires,deadline,requestKey,...job}) {
    job.byRole=!!job.byRole;
    if(!job.byRole) job.assignedAgent=job.node?job.agent:null;
    if(job.status==='failed'||job.status==='review'){
      if(this.reliability?.detail(job.id)?.protected)job.requiresReview=true;
      const reason=this.retryBlocked(job.id,job.status);
      if(reason) job.retryBlocked=reason;
    }
    return job;
  }
  close() { this.db.close(); }
  sql(query) { return this.db.prepare(query); }
  event(kind, detail) {
    this.sql('INSERT INTO events VALUES(?,?,?)').run(this.clock(), kind, detail);
  }
  // Lease expiry and an inconclusive Worker report have the same replay rules.
  // Never infer failure or success from a missing result.
  #settle({id,node,attempts,maxAttempts},now,outcome,output) {
    const uncertain=outcome==='uncertain';
    const requeued=outcome!=='succeeded' && attempts<maxAttempts &&
      (!uncertain || !!this.sql('SELECT 1 FROM replayable WHERE id=?').get(id)) &&
      !this.retryBlocked(id,uncertain?'review':'failed');
    const status=requeued?'queued':uncertain?'review':outcome;
    // Normalize before writing SQLite TEXT, including reports from earlier
    // Workers. Receipt deduplication still uses the original wire payload.
    if(outcome==='succeeded')output=deliveredText(output);
    const message=output??(requeued?'已按声明允许重复执行的策略重新排队':
      '心跳中断或已超过执行期限，请先核查实际执行结果，再决定是否重试。');
    const changed=this.sql(`UPDATE jobs SET status=?,updatedAt=?,lease=NULL,output=?
      WHERE id=? AND status='running' AND attempts=?`).run(status,now,message,id,attempts);
    check(changed.changes,'任务租约已失效',409);
    if(outcome==='succeeded')this.trials?.succeeded(id,output);
    this.schedules?.settled(id);
    // A lease already running at upgrade has no reliable claim record. Leave
    // it missing rather than inventing a start time or backfilling from events.
    this.sql(`UPDATE job_attempts SET endedAt=?,outcome=?,requeued=?
      WHERE jobId=? AND attempt=? AND outcome='running'`).run(now,outcome,+requeued,id,attempts);
    // Only expiry without a Worker result can leave an open delivery window.
    this.deliveries?.settle(id,attempts,output===undefined?now:null);
    const event={succeeded:'任务完成',failed:'执行失败',review:'待核查',
      queued:!uncertain?'自动重试':output===undefined?'失联重派':'结果不明重派'};
    this.event(event[status],node+' · '+id);
  }
  expire() {
    return this.transaction(()=>{
      this.fleet?.expire();
      this.apps?.expire();
      const now=this.clock();
      this.deliveries?.expire(now);
      this.trials?.expire(now);
      this.schedules?.expire(now);
      const lost=this.sql(`SELECT id,node,attempts,maxAttempts FROM jobs
        WHERE status='running' AND expires<=?`).all(now);
      for(const job of lost)this.#settle(job,now,'uncertain');
    });
  }
  transaction(fn) {
    if(this.db.isTransaction) return fn();
    try {
      this.db.exec('BEGIN IMMEDIATE');
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      // SQLITE_FULL can auto-rollback a transaction. Never hide it behind a
      // second rollback error or acknowledge a mutation without its audit.
      if(this.db.isTransaction)this.db.exec('ROLLBACK');
      this.observeStorage(error);
      throw error;
    }
  }
  observeStorage(error){
    if(error?.code!=='ERR_SQLITE_ERROR'||(error.errcode&255)!==13)return false;
    const now=this.clock();
    if(!this.storageIncident)this.storageIncident={since:now,next:now+60000};
    return true;
  }
  ensureIntake(){
    check(!this.storageIncident,'调度数据库空间不足，暂缓派单。请释放空间并等待写入复检',503);
  }
  probeStorage(){
    const incident=this.storageIncident,now=this.clock();
    if(!incident||this.db.isTransaction||now<incident.next&&now>=incident.since)return;
    incident.next=now+60000;
    this.transaction(()=>{
      this.sql('INSERT OR REPLACE INTO storage_probe VALUES(1,zeroblob(65536))').run();
      this.event('数据库写入复检','可提交测试写入，正在确认清理');
    });
    this.transaction(()=>{
      this.db.exec('DELETE FROM storage_probe');
      this.event('数据库空间恢复','恢复接收和派发任务');
    });
    this.storageIncident=null;
  }
  heartbeat({ id, agents, tags, slots, mock, cpu, memory, running }) {
    check(validId(id) && labels(agents) && labels(tags), '节点或能力列表不合法');
    if(mock!==this.demo)rejectHeartbeat('mock_mismatch');
    check(integer(slots,1,64) && integer(cpu,0,100) && integer(memory,0,100), '节点负载不合法');
    check(Array.isArray(running) && running.length <= 64 &&
      running.every(j => validId(j?.id) && validId(j.lease)), '执行列表不合法');
    const now = this.clock();
    const prev = this.sql('SELECT lastSeen FROM nodes WHERE id=?').get(id);
    this.sql(`INSERT INTO nodes(id,agents,tags,slots,mock,cpu,memory,lastSeen) VALUES(?,?,?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET agents=excluded.agents,tags=excluded.tags,slots=excluded.slots,
      mock=excluded.mock,cpu=excluded.cpu,memory=excluded.memory,lastSeen=excluded.lastSeen`)
      .run(id,JSON.stringify(agents),JSON.stringify(tags),slots,+mock,cpu,memory,now);
    const reconnect = !prev || now < prev.lastSeen || now - prev.lastSeen > onlineMs;
    if (reconnect) this.event('节点上线', id);
    const renew = this.sql(`UPDATE jobs SET expires=min(?,deadline)
      WHERE id=? AND node=? AND status='running' AND lease=? AND expires>?`);
    const invalidated=[];
    for (const j of running) {
      if(!renew.run(now+leaseMs,j.id,id,j.lease,now).changes) invalidated.push({id:j.id,lease:j.lease});
    }
    const samples = reconnect ? [] : this.#history.get(id) ?? [];
    samples.push({cpu, memory});
    if (samples.length > historySize) samples.shift();
    this.#history.set(id, samples);
    return invalidated.length ? {ok:true,invalidated} : {ok:true};
  }
  capacity(id,limit,expected,defer=false) {
    check(!this.enrollment?.pendingNode(id),'请先确认开通设备，再单独调整并发',409);
    const n = this.sql('SELECT slots,cap FROM nodes LEFT JOIN limits USING(id) WHERE id=?').get(id);
    check(n && (limit===null || integer(limit,1,64)) && typeof defer==='boolean','请核对节点、并发上限（1 至 64）及待授权选项');
    const ceiling=this.fleet?.slotCeiling(id)??n.slots;
    const pending=limit!==null && limit>ceiling;
    check(!pending||defer,'超过执行机授权上限，请由管理员确认保存目标并在执行机放行');
    check(expected===undefined || expected===n.cap,'单机并发上限已变化，请刷新后重新打开并核对设置',409);
    if (limit===null) this.sql('DELETE FROM limits WHERE id=?').run(id);
    else this.sql('INSERT OR REPLACE INTO limits VALUES(?,?)').run(id,limit);
    this.event('调整并发',id+' · '+(limit ?? '跟随本机')+(pending?' · 待执行机放行上限':''));
    return {ok:true};
  }
  nodes({now=this.clock(),readOnly=false}={}) {
    const records=this.sql(`SELECT n.*,l.cap,count(j.id) active FROM nodes n LEFT JOIN limits l ON n.id=l.id LEFT JOIN jobs j
      ON n.id=j.node AND j.status='running' GROUP BY n.id ORDER BY n.id`).all().map(n => {
      const online = now>=n.lastSeen && now-n.lastSeen <= onlineMs && (!this.enabled || this.enabled.has(n.id));
      if (!online && !readOnly) this.#history.delete(n.id);
      const samples = this.#history.get(n.id) ?? [];
      return {
        ...n, localSlots:n.slots, slots:Math.min(n.cap??64,n.slots), agents: JSON.parse(n.agents), tags: JSON.parse(n.tags),
        mock: !!n.mock, paused: !!n.paused, online,
        cpuHistory: samples.map(s => s.cpu), memoryHistory: samples.map(s => s.memory)
      };
    });
    return this.fleet?this.fleet.decorate(records,now):records;
  }
  create({ agent, byRole = false, tag = '', pin = '', skill = '', desktop = false, prompt, priority = 0, timeoutSec = 300, maxAttempts = 1, safeToReplay = false }, key = null, integration = false, scope=null) {
    checkRoute({agent,byRole,tag,pin,skill,desktop});
    const employeeRole=scope?.employeeRole===true && scope.owner?.startsWith('user:') && !!scope.department;
    check(!(byRole && (integration || (scope?.department && !employeeRole) ||
      (scope?.allowed && !scope.owner?.startsWith('app:')))), '当前来源不允许按角色派单');
    if(scope?.owner?.startsWith('user:')){
      const reason=this.#userBlocked({owner:scope.owner,department:scope.department,agent,byRole,pin,tag});
      check(!reason,reason,403);
    }
    check(typeof prompt === 'string' && prompt.trim() && !prompt.includes('\0') && prompt.length <= 16000, '任务正文应为 1 到 16000 字符');
    check(integer(priority,0,9) && integer(timeoutSec,30,3600) && integer(maxAttempts,1,3), '检查优先级、超时和尝试次数');
    check(typeof safeToReplay==='boolean' && (!safeToReplay || maxAttempts>1),'失联重派需允许多次执行');
    if (key !== null) {
      check(validId(key), 'Idempotency-Key 不合法');
      if(scope) key='scope:'+scope.owner+':'+key;
      else if (integration) key = 'integration:' + key;
      const prev = this.sql('SELECT * FROM jobs WHERE requestKey=?').get(key);
      if (prev) {
        check(byRole===!!this.sql("SELECT job FROM routing WHERE job=?").get(prev.id),"该请求的派单方式不同",409);
        check(safeToReplay===!!this.sql('SELECT id FROM replayable WHERE id=?').get(prev.id),'该请求的重派策略不同',409);
        const conditions=this.sql('SELECT * FROM requirements WHERE job=?').get(prev.id);
        check((conditions?.skill??'')===skill && !!conditions?.desktop===desktop,'任务资源要求已改变',409);
        const attrs = { agent, tag, pin, prompt, priority, timeoutSec, maxAttempts };
        check(Object.keys(attrs).every(k => prev[k] === attrs[k]), '该请求编号已用于其他内容', 409);
        return { id: prev.id, duplicate: true };
      }
    }
    this.ensureIntake();
    const id = randomUUID(), now = this.clock();
    this.sql(`INSERT INTO jobs (id,agent,tag,pin,prompt,priority,status,maxAttempts,timeoutSec,
      createdAt,updatedAt,requestKey) VALUES(?,?,?,?,?,?,'queued',?,?,?,?,?)`)
      .run(id,agent,tag,pin,prompt,priority,maxAttempts,timeoutSec,now,now,key);
    if(byRole) this.sql('INSERT INTO routing(job) VALUES(?)').run(id);
    if(skill || desktop) this.sql('INSERT INTO requirements VALUES(?,?,?)').run(id,skill,+desktop);
    if (scope) this.sql('INSERT INTO grants(job,owner,allowed,department) VALUES(?,?,?,?)').run(id,scope.owner,
      scope.allowed?JSON.stringify(scope.allowed):null,scope.department||null);
    if (safeToReplay) this.sql('INSERT INTO replayable(id) VALUES(?)').run(id);
    this.event('新建任务', agent + ' · ' + id);
    return { id };
  }
  claim(id,exclude=[],acceptsAttachments=false,chatSupport=false) {
    check(Array.isArray(exclude) && exclude.length<=64 && exclude.every(validId),'跳过列表仅接受最多 64 个有效任务 ID');
    return this.transaction(()=>this.#claim(id,new Set(exclude),acceptsAttachments,chatSupport));
  }
  #claim(id,excluded,acceptsAttachments,chatSupport) {
    this.ensureIntake();
    const checkedAt=this.clock();
    this.apps?.expire(checkedAt);
    this.trials?.expire(checkedAt);
    this.schedules?.expire(checkedAt);
    if(!this.sql("SELECT 1 FROM jobs WHERE status='queued' LIMIT 1").get()) return {job:null};
    const locked=desktopLocks(this);
    const nodes = this.nodes().filter(n => n.online && !n.paused && n.ready!==false && !n.maintenance && n.active < n.slots);
    const here = nodes.find(n => n.id === id);
    if (!here) return { job: null };
    // A short preference window allows for polling jitter. Then any eligible idle slot can take over.
    const selectedAt = this.clock(),dispatch=dispatchLimits(this);
    const quota=this.modelLimits?.blocker(selectedAt);
    const targets = new Set(here.agents);
    for(const a of here.machine?.agents??[]) {
      if(here.agents.includes(a.id)) for(const role of a.policy.roles) targets.add(role);
    }
    const eligible = this.sql(`SELECT id,agent,tag,pin,node,createdAt,updatedAt,prompt,timeoutSec,attempts,owner,allowed,department,skill,desktop,
      ${this.handoffs?'(SELECT binary FROM handoff_jobs WHERE job=jobs.id)':'NULL'} AS needsFiles,
      routing.job IS NOT NULL byRole FROM jobs LEFT JOIN routing ON routing.job=jobs.id
      LEFT JOIN grants ON grants.job=jobs.id LEFT JOIN requirements ON requirements.job=jobs.id
      WHERE status='queued' AND (pin='' OR pin=?) AND agent IN (SELECT value FROM json_each(?))
      AND (tag='' OR tag IN (SELECT value FROM json_each(?)))
      ORDER BY priority DESC,createdAt,jobs.rowid`);
    let job;
    const stale=[],actors=new Map();
    for (const j of eligible.iterate(id,JSON.stringify([...targets]),JSON.stringify(here.tags))) {
      // The local Worker may still be acknowledging an earlier attempt of this same job.
      if(excluded.has(j.id))continue;
      // A previous controller may have queued this job before permissions changed.
      if(this.queuedBlock(j,actors)){
        stale.push({id:j.id,attempts:j.attempts});
        continue;
      }
      const allowed=j.allowed?JSON.parse(j.allowed):null;
      const permitted=n=>(!allowed || allowed.includes(n.id)) && (!j.department || n.department===j.department) &&
        (!j.desktop || !locked.has(n.id)) && (!j.needsFiles || (n.machine?.acceptsAttachments && (n.id!==id || acceptsAttachments===true)));
      if (!permitted(here)) continue;
      const selected=availableAgent(here,j,null,quota);
      if(!selected) continue;
      if (!j.pin && inPreferenceWindow(selectedAt,j.updatedAt,dispatch) && nodes.some(n =>
        n.id!==id && permitted(n) && (!j.tag || n.tags.includes(j.tag)) && availableAgent(n,j,null,quota) &&
        dispatchLoad(n,dispatch,j.node)<dispatchLoad(here,dispatch,j.node))) continue;
      const teamIssue=this.businessApps?.problem(j.id,here,selected.id)||this.teams?.problem(j.id,here,selected.id);
      if(teamIssue){
        stale.push({id:j.id,attempts:j.attempts,problem:teamIssue});
        continue;
      }
      const evidence=this.library?.delivery(j.id,here,selected.id);
      if(evidence?.problem){
        stale.push({id:j.id,attempts:j.attempts,problem:evidence.problem});
        continue;
      }
      const studio=this.studio?.assignment(j.id,here,selected.id,chatSupport);
      if(studio?.problem){
        stale.push({id:j.id,attempts:j.attempts,problem:studio.problem});
        continue;
      }
      const chat=studio?.chat||this.conversations?.assignment(j.id,here,chatSupport);
      if(chat?.problem){
        stale.push({id:j.id,attempts:j.attempts,problem:chat.problem});
        continue;
      }
      const transfer=j.needsFiles!=null?this.handoffs.deliver(j.id):null;
      if(transfer?.problem){
        stale.push({id:j.id,attempts:j.attempts,problem:transfer.problem});
        continue;
      }
      job = {...j,chat,agent:selected.id,prompt:(studio?.prompt??j.prompt)+(evidence?.text||'')+(transfer?.text||''),attachments:transfer?.attachments,publish:transfer?.publish};
      break;
    }
    for(const {id:staleId,attempts,problem} of stale) {
      const message=problem||(attempts?'重试授权已失效，请核查原执行结果':'派单授权已失效，任务未执行');
      this.sql(`UPDATE jobs SET status=?,updatedAt=?,lease=NULL,output=?
        WHERE id=? AND status='queued'`).run(attempts?'review':'cancelled',selectedAt,message,staleId);
      this.schedules?.settled(staleId);
      this.event(attempts?'待核查':'取消任务',staleId+' · '+message);
    }
    if (!job) return { job: null };
    const lease = randomUUID();
    // A busy queue scan may straddle a deadline. Apply the deadline at the
    // same instant used for the atomic state transition and attempt record.
    const now=this.clock();
    if(now!==checkedAt){
      if(job.owner?.startsWith('app:'))this.apps?.expire(now);
      this.trials?.expire(now);
      this.schedules?.expire(now);
    }
    const claimed=this.sql(`UPDATE jobs SET node=?,status='running',attempts=attempts+1,updatedAt=?,output='',
      lease=?,expires=?,deadline=? WHERE id=? AND status='queued' RETURNING attempts`)
      .get(id,now,lease,now+leaseMs,now+job.timeoutSec*1000+30_000,job.id);
    if(!claimed)return {job:null};
    this.sql('INSERT INTO job_attempts(jobId,attempt,node,agent,startedAt) VALUES(?,?,?,?,?)')
      .run(job.id,claimed.attempts,id,job.agent,now);
    this.ledger?.claim(job.id,claimed.attempts,id,job.agent,now);
    this.staff?.bindJob(job.id,claimed.attempts,here,job.agent);
    if(job.byRole) this.sql('UPDATE routing SET assignedAgent=? WHERE job=?').run(job.agent,job.id);
    this.sql('INSERT OR REPLACE INTO dispatch_order SELECT ?,?,coalesce(max(serial),0)+1 FROM dispatch_order').run(id,job.agent);
    this.event('领取任务', id + ' / ' + job.agent + ' · ' + job.id);
    return { job: { id: job.id, agent: job.agent, prompt: this.reliability?.instruction(job.id,job.prompt)??job.prompt, timeoutSec: job.timeoutSec, ...(job.skill?{skill:job.skill}:{}),
      ...(job.chat?{chat:job.chat}:{}), ...(job.attachments?.length?{attachments:job.attachments}:{}), ...(job.publish?{publish:job.publish}:{}), lease } };
  }
  finish(result) {
    const {id,jobId,lease,output}=result;
    const outcome=resultOutcome(result);
    return this.transaction(()=>{
      const now=this.clock();
      const job=this.sql(`SELECT id,node,attempts,maxAttempts FROM jobs
        WHERE id=? AND node=? AND lease=? AND status='running' AND expires>?`).get(jobId,id,lease,now);
      check(job,'任务租约已失效',409);
      this.handoffs?.complete(jobId,outcome,output,result.artifact);
      this.#settle(job,now,outcome,output);
      return {ok:true};
    });
  }
  action(id, verb, expectedAttempt,verified=false) {
    if(expectedAttempt!==undefined && ['cancel','retry'].includes(verb)){
      check(Number.isSafeInteger(expectedAttempt)&&expectedAttempt>=0,'执行次数无效');
      check(this.sql('SELECT 1 FROM jobs WHERE id=? AND attempts=?').get(id,expectedAttempt),
        '执行次数已变化，请刷新并核实最近一次结果',409);
    }
    let result;
    if (verb === 'pause' || verb === 'resume') {
      if(verb==='resume'){
        // Recovery may retain a paused record before the new registration's
        // first heartbeat. Unpausing it would also break safe withdrawal.
        check(!this.sql('SELECT 1 FROM nodes WHERE id=? AND lastSeen=0').get(id),
          '尚未收到设备心跳，请先核对接入诊断，报到后再恢复接单',409);
        this.fleet?.checkResume(id);
      }
      result = this.sql('UPDATE nodes SET paused=? WHERE id=?').run(+(verb==='pause'),id);
    } else if (verb === 'cancel') {
      result = this.sql("UPDATE jobs SET status='cancelled',updatedAt=? WHERE id=? AND status='queued'").run(this.clock(),id);
    } else if (verb === 'retry') {
      this.ensureIntake();
      const current=this.sql("SELECT status FROM jobs WHERE id=? AND status IN ('failed','review')").get(id);
      check(current,'当前状态不允许该操作',409);
      const reason=this.retryBlocked(id,current.status,verified);
      check(!reason,reason,409);
      this.handoffs?.retry(id);
      result = this.sql(`UPDATE jobs SET status='queued',updatedAt=?,node='',output=''
        WHERE id=? AND status IN ('failed','review')`).run(this.clock(),id);
      if(result.changes) this.sql('UPDATE routing SET assignedAgent=NULL WHERE job=?').run(id);
    }
    check(result?.changes, '当前状态不允许该操作', 409);
    if(verb==='cancel')this.schedules?.settled(id);
    this.event(({pause:'暂停节点',resume:'恢复节点',cancel:'取消任务',retry:'人工重试'})[verb],id);
    return { ok: true };
  }
  resolve(id,{note,expectedAttempt},actor) {
    check(!this.reliability?.detail(id)?.protected,'请在任务核查中处理业务结果',409);
    check(typeof note==='string'&&note.trim().length>=4&&note.length<=160&&note.isWellFormed()&&
      !/[\x00-\x1f\x7f]/.test(note)&&Number.isSafeInteger(expectedAttempt),'请提供 4 至 160 字的核查说明及对应的执行次数');
    return this.transaction(()=>{
      const now=this.clock();
      const r=this.sql(`UPDATE jobs SET status='cancelled',updatedAt=?,output='已人工核查并关闭调度记录，不代表外部操作未发生'
        WHERE id=? AND status='review' AND attempts=?`).run(now,id,expectedAttempt);
      check(r.changes,'核查状态或尝试次数已变化，请刷新核对',409);
      this.sql('INSERT INTO resolutions VALUES(?,?,?,?)').run(id,actor,note.trim(),now);
      this.event('核查结案',actor+' · '+id);
      return {id,status:'cancelled'};
    });
  }
  history({status='',before='',limit=100,oldest=false,q='',owner='',appRequestId='',appId=''}={}) {
    check(typeof q==='string' && q.trim().length<=120 && !/[\x00-\x1f\x7f]/.test(q),'搜索词最长 120 个字符，不能含控制字符');
    q=q.trim();
    check(['','review','queued','pending','running','cancelled','failed','succeeded'].includes(status) &&
      integer(limit,1,200) && (!before || validId(before)), '任务筛选或分页参数无效');
    const where=[],args=[];
    if (owner) {where.push('jobs.id IN (SELECT job FROM grants WHERE owner=?)');args.push(owner);}
    if (status){where.push('jobs.status=?');args.push(status);}
    if(appId||appRequestId){
      check(this.apps&&!owner&&(!appId||validId(appId)),'请提供完整应用 ID');
      const filter=[];
      if(appId){filter.push('appId=?');args.push(appId);}
      if(appRequestId){
        check(!q&&validId(appRequestId),'请单独提供完整应用请求号');
        filter.push('requestId=?');args.push(appRequestId);
      }
      where.push('jobs.id IN (SELECT job FROM app_jobs WHERE '+filter.join(' AND ')+')');
    }
    // Only match the same excerpt and routing metadata available to the caller.
    // instr treats wildcard characters as text. Keep the regular polling query cheap.
    const includeSource=q && !owner && this.apps;
    if(q){
      const fields=['jobs.id','jobs.agent','substr(jobs.prompt,1,320)'];
      if(!owner) {
        const assigned="jobs.status NOT IN ('queued','pending','cancelled') OR EXISTS (SELECT 1 FROM resolutions WHERE job=jobs.id)";
        fields.push('jobs.tag','jobs.pin','requirements.skill',
          'CASE WHEN '+assigned+' THEN jobs.node END',
          'CASE WHEN '+assigned+' THEN routing.assignedAgent END');
        if(includeSource) fields.push('app_jobs.appId','app_jobs.capability');
      }
      where.push('('+fields.map(col=>'instr(lower('+col+'),lower(?))>0').join(' OR ')+')');
      args.push(...fields.map(()=>q));
    }
    if (before){
      const anchor=owner
        ? this.sql('SELECT rowid,createdAt FROM jobs WHERE id=? AND id IN (SELECT job FROM grants WHERE owner=?)').get(before,owner)
        : this.sql('SELECT rowid,createdAt FROM jobs WHERE id=?').get(before);
      check(anchor,'当前分页位置已失效，请返回最新记录');
      where.push('(jobs.createdAt,jobs.rowid)'+(oldest?'>':'<')+'(?,?)');
      args.push(anchor.createdAt,anchor.rowid);
    }
    const order=oldest?'ASC':'DESC';
    const result=this.sql(`SELECT id,agent,tag,pin,substr(prompt,1,320) prompt,priority,status,node,
      attempts,maxAttempts,timeoutSec,createdAt,updatedAt,skill,desktop,routing.job IS NOT NULL byRole,assignedAgent,
      (SELECT warning FROM result_warnings WHERE job=jobs.id) outputWarning
      FROM jobs LEFT JOIN routing ON routing.job=jobs.id LEFT JOIN requirements ON requirements.job=jobs.id
      `+(includeSource?'LEFT JOIN app_jobs ON app_jobs.job=jobs.id ':'')+
      (where.length?'WHERE '+where.join(' AND '):'')+' ORDER BY createdAt '+order+',jobs.rowid '+order+' LIMIT ?')
      .all(...args,limit+1);
    const jobs=result.slice(0,limit).map(({outputWarning,...row})=>
      this.publicJob(outputWarning?{...row,outputWarning}:row));
    return {jobs,nextBefore:result.length>limit?jobs.at(-1).id:null};
  }
  integrationJob(id) {
    const row = this.sql('SELECT requestKey FROM jobs WHERE id=?').get(id);
    check(row?.requestKey?.startsWith('integration:'), '任务不存在',404);
    return this.get(id);
  }
  get(id) {
    const job = this.sql('SELECT jobs.*,CAST(output AS BLOB) outputBytes,routing.job IS NOT NULL byRole,assignedAgent FROM jobs LEFT JOIN routing ON routing.job=jobs.id WHERE id=?').get(id);
    check(job,'任务不存在',404);
    if(job.status==='succeeded'){
      job.output=storedText(job.outputBytes);
      const warning=outputWarning(job.output);
      if(warning)job.outputWarning=warning;
    }
    delete job.outputBytes;
    const req=this.sql('SELECT skill,desktop FROM requirements WHERE job=?').get(id);
    return {...this.publicJob(job),skill:req?.skill||'',desktop:!!req?.desktop,safeToReplay:!!this.sql('SELECT id FROM replayable WHERE id=?').get(id)};
  }
  state() {
    const {jobs}=this.history({limit:200});
    const counts = Object.fromEntries(this.sql('SELECT status,count(*) n FROM jobs GROUP BY status').all().map(r=>[r.status,r.n]));
    return { demo:this.demo, now:this.clock(), counts, nodes:this.nodes(), jobs,
      events:this.sql('SELECT * FROM events ORDER BY rowid DESC LIMIT 200').all() };
  }
  evidence(){
    const lastBackup=this.sql(`SELECT at,kind FROM events
      WHERE kind IN ('备份完成','备份失败','灾备恢复') OR kind='定时副本已清空' ORDER BY rowid DESC LIMIT 1`).get()??null;
    const successes=this.sql("SELECT node,coalesce(assignedAgent,agent) agent,max(updatedAt) updatedAt FROM jobs LEFT JOIN routing ON routing.job=jobs.id WHERE status='succeeded' AND attempts>0 GROUP BY 1,2").all();
    const review=this.sql(`SELECT (SELECT count(*) FROM operations WHERE status='review') operations,
      (SELECT count(*) FROM workflows WHERE status='review') workflows,
      (SELECT count(*) FROM operations WHERE status='pending') + (SELECT count(*) FROM jobs WHERE status='pending') approvals`).get();
    const tracedSuccesses=this.sql(`SELECT node,agent,max(endedAt) updatedAt FROM job_attempts
      WHERE outcome='succeeded' AND endedAt IS NOT NULL GROUP BY node,agent`).all();
    return {lastBackup,successes,tracedSuccesses,review,...(this.trials?{trialSuccesses:this.trials.successes()}:{})};
  }
  metrics() { return metrics(this); }
}
