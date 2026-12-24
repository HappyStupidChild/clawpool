import {validSkillName} from './protocol.mjs';
import {randomBytes,createHash} from 'node:crypto';
import {check,validId} from './pool.mjs';
import {submissionQuota,validReceiptQuery,validSubmission,validFormSubmission,validBoundAppId} from './mcp.mjs';
import {availability,desktopLocks} from './routing.mjs';
import {queuedRecord} from './queue-analysis.mjs';
import {queueRoute} from './queue.mjs';
import {prepareAppForms,appForms,inputSignature,resolveAppPrompt} from './app-forms.mjs';
import {ApplicationGrants} from './app-grants.mjs';
import {approvalWindow,queueWindow as day,effectiveAppStatus,prepareApprovals,approvalPreview,decideApproval} from './approvals.mjs';

const outstanding=`(status='running' OR (status='pending' AND createdAt>?) OR (status='queued' AND createdAt>?))`;
const digest=x=>createHash('sha256').update(x).digest();
const createKey=()=>'cp_'+randomBytes(32).toString('base64url');
const label=(s,max)=>typeof s==='string' && !!s && s.length<=max && s.trim()===s && s.isWellFormed() && !/[\x00-\x1f\x7f]/.test(s);
const range=(n,lo,hi)=>Number.isInteger(n)&&n>=lo&&n<=hi;
const keys=(o,allowed)=>o && typeof o==='object' && !Array.isArray(o) && Object.keys(o).every(k=>allowed.includes(k));
const agentId=x=>validId(x)&&!['prototype','constructor'].includes(x.toLowerCase());
const owner=id=>'app:'+id;
// These labels are admin-only and never determine routing or access.
const settingsFields=['name','platform','environment','ownerLabel'];
const sensitiveLabel=/[\u202a-\u202e\u2066-\u2069]|cp_[a-z0-9_-]{43}|tk_[a-z0-9_-]{29}|\b(?:sk-|gh[pousr]_|github_pat_|xox[baprs]-)[a-z0-9_-]{16,}/i;
function settings({name,platform='',environment='',ownerLabel=''}){
  check(label(name,64)&&['','dify','n8n','openclaw','paperclip','coze','langchain','mcp','http','custom','other'].includes(platform)&&
    ['','development','staging','production'].includes(environment)&&
    (ownerLabel===''||label(ownerLabel,64)),'请核对应用名称、平台、环境和负责人');
  check(!sensitiveLabel.test(name+' '+ownerLabel),
    '应用资料不能包含凭据或方向控制字符');
  return {name,platform,environment,ownerLabel};
}
const grantRevision='coalesce((SELECT max(revision) FROM app_grant_changes WHERE appId=apps.id),0)';
// Check all reviewed versions inside the UPDATE. Rotation
// may leave expiresAt unchanged, and edits to grants do not rotate the token.
const mutableApp=`id=:id COLLATE BINARY AND revokedAt IS NULL AND
  (:tokenVersion IS NULL OR (tokenVersion=:tokenVersion AND ${grantRevision}=:revision))
  AND (:settingsVersion IS NULL OR settingsVersion=:settingsVersion)`;
const versionConflict='应用不存在、已撤销或版本已变化，请刷新后重新核对';
function appVersions(body,fields=[]){
  check(keys(body,[...fields,'tokenVersion','revision','settingsVersion']),'请核对应用操作字段');
  // Legacy clients omit settingsVersion or all versions. Explicit nulls never skip a check.
  if(!['tokenVersion','revision','settingsVersion'].some(k=>Object.hasOwn(body,k)))
    return {tokenVersion:null,revision:null,settingsVersion:null};
  const {tokenVersion,revision}=body;
  check(Number.isSafeInteger(tokenVersion)&&tokenVersion>0&&Number.isSafeInteger(revision)&&revision>=0,
    '请同时提供有效的令牌版本和授权版本');
  if(Object.hasOwn(body,'settingsVersion'))check(Number.isSafeInteger(body.settingsVersion)&&body.settingsVersion>=0,
    '请核对应用设置版本');
  return {tokenVersion,revision,settingsVersion:body.settingsVersion??null};
}
function applicationRoute({nodes,agent,byRole=false,tag='',skill='',desktop=false},known){
  check(agentId(agent)&&typeof byRole==='boolean' && typeof desktop==='boolean','检查应用能力目标和派单方式');
  check((tag===''||validId(tag)) && (skill===''||validSkillName(skill)),
    '能力的标签或技能无效');
  check(Array.isArray(nodes)&&range(nodes.length,1,256)&&nodes.every(x=>validId(x)&&known.has(x))&&new Set(nodes).size===nodes.length,
    '请为每项能力勾选 1 至 256 台已登记设备');
  return {nodes,agent,byRole,tag,skill,desktop};
}
function defineCapability(config,known){
  check(keys(config,['id','description','nodes','agent','byRole','tag','skill','desktop','approval','timeoutSec']),'能力配置包含未支持字段');
  const {id,description,approval=true,timeoutSec=300}=config;
  check(agentId(id)&&label(description,240)&&range(timeoutSec,30,3600) &&
    typeof approval==='boolean' && (!config.desktop||approval),
    '检查能力 ID、说明、目标、超时与审批。独占桌面的能力必须逐次审批');
  return {id,description,...applicationRoute(config,known),approval,timeoutSec};
}

export class Applications {
  constructor(pool,access,accounting){
    this.p=pool;
    this.access=access;
    this.accounting=accounting;
    this.rates=new Map();
    pool.db.exec(`CREATE TABLE IF NOT EXISTS apps (
      id TEXT PRIMARY KEY COLLATE NOCASE, name TEXT NOT NULL, capabilities TEXT NOT NULL, secret BLOB UNIQUE,
      dailyLimit INTEGER NOT NULL,maxActive INTEGER NOT NULL,createdAt INTEGER NOT NULL,
      expiresAt INTEGER NOT NULL,lastUsedAt INTEGER,revokedAt INTEGER
    );
    CREATE TABLE IF NOT EXISTS app_jobs(
      job TEXT PRIMARY KEY,appId TEXT NOT NULL,capability TEXT NOT NULL,requestId TEXT NOT NULL,
      UNIQUE(appId,requestId)
    );
    CREATE INDEX IF NOT EXISTS app_jobs_source ON app_jobs(appId);
    CREATE INDEX IF NOT EXISTS apps_expiry ON apps(expiresAt) WHERE secret IS NOT NULL;`);
    // Identical expiry times are possible across rotations. This generation
    // is public to administrators and independent of the stored credential.
    if(!pool.sql("SELECT 1 FROM pragma_table_info('apps') WHERE name='tokenVersion'").get())
      pool.db.exec('ALTER TABLE apps ADD COLUMN tokenVersion INTEGER NOT NULL DEFAULT 1');
    // A historical request (including a legacy, unbound one) is not evidence
    // that this grant and token have ever read an ID-bound catalog.
    if(!pool.sql("SELECT 1 FROM pragma_table_info('apps') WHERE name='catalogReadAt'").get())
      pool.db.exec('ALTER TABLE apps ADD COLUMN catalogReadAt INTEGER');
    // Existing grants remain open. Rotation and grant edits don't change the
    // intake switch. A paused app can still read and cancel existing work.
    const columns=new Set(pool.sql("SELECT name FROM pragma_table_info('apps')").all().map(r=>r.name));
    for(const [name,definition] of Object.entries({
      platform:"TEXT NOT NULL DEFAULT ''",environment:"TEXT NOT NULL DEFAULT ''",ownerLabel:"TEXT NOT NULL DEFAULT ''",
      submissionsPaused:'INTEGER NOT NULL DEFAULT 0',settingsVersion:'INTEGER NOT NULL DEFAULT 0'
    }))if(!columns.has(name))pool.db.exec(`ALTER TABLE apps ADD COLUMN ${name} ${definition}`);
    prepareApprovals(pool);
    this.grants=new ApplicationGrants(this);
    prepareAppForms(pool);
    pool.apps=this;
  }
  #knownNodes(){
    const rows=this.p.sql('SELECT node FROM inventory WHERE fingerprint IS NOT NULL').all();
    return new Set(rows.map(r=>r.node).filter(id=>this.p.enabled.has(id)));
  }
  draftRoute(input){
    return applicationRoute(input,this.#knownNodes());
  }
  // Read an existing grant without using its credential, touching lastUsedAt,
  // expiring jobs or spending quota. Do not return the description or token.
  grantedRoute(id,capability){
    check(agentId(id)&&agentId(capability),'请提供应用和能力 ID');
    const app=this.p.sql(`SELECT id,capabilities,dailyLimit,maxActive,expiresAt,revokedAt,submissionsPaused,secret IS NOT NULL issued
      FROM apps WHERE id=? COLLATE BINARY`).get(id);
    check(app,'未找到应用',404);
    check(app.issued && app.revokedAt===null && app.expiresAt>this.p.clock(),'应用已过期或撤销，请重新核对授权',409);
    const rule=JSON.parse(app.capabilities).find(c=>c.id===capability);
    check(rule,'未找到该应用已授权的能力',404);
    return {rule,limits:this.limits(app),submissionsPaused:!!app.submissionsPaused};
  }
  validateGrant({dailyLimit,maxActive,capabilities},previous=[]){
    check(range(dailyLimit,1,100000)&&range(maxActive,1,1000),'每日上限应为 1 至 100000，未完成任务上限为 1 至 1000');
    check(Array.isArray(capabilities)&&range(capabilities.length,1,32),'应用需发布 1 至 32 项能力');
    const known=this.#knownNodes();
    const checked=capabilities.map(c=>defineCapability(c,known));
    for(const c of checked){
      const existing=previous.find(old=>old.id===c.id);
      if(!existing)check(!sensitiveLabel.test(c.id),'公开能力 ID 不能包含凭据');
      if(existing?.description!==c.description)
        check(!sensitiveLabel.test(c.description),'公开能力说明不能包含凭据或方向控制字符');
    }
    check(new Set(checked.map(c=>c.id.toLowerCase())).size===checked.length,'应用内能力 ID 不能重复');
    return checked;
  }
  issue(body) {
    check(keys(body,['id',...settingsFields,'submissionsPaused','capabilities','days','dailyLimit','maxActive']),'未知应用字段');
    const {id,capabilities,days=30,dailyLimit=100,maxActive=5,submissionsPaused=false}=body;
    const {name,platform,environment,ownerLabel}=settings(body);
    check(validBoundAppId(id)&&range(days,1,365)&&typeof submissionsPaused==='boolean','请检查应用 ID、有效期和新单开关');
    const checked=this.validateGrant({dailyLimit,maxActive,capabilities});
    check(!this.p.sql('SELECT 1 FROM apps WHERE id=?').get(id),'此应用 ID 已使用，请更换 ID',409);
    const now=this.p.clock(),expiresAt=now+days*day,token=createKey();
    this.p.sql(`INSERT INTO apps(id,name,capabilities,secret,dailyLimit,maxActive,createdAt,expiresAt,
      platform,environment,ownerLabel,submissionsPaused) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(id,name,JSON.stringify(checked),digest(token),dailyLimit,maxActive,now,expiresAt,platform,environment,ownerLabel,+submissionsPaused);
    this.p.event('创建应用',id+' · '+checked.map(c=>c.id).join(','));
    return {id,token,expiresAt};
  }
  // Called inside the same transaction as the audit record. Separate the
  // switch from labels so editing a contact can never resume submissions.
  configure(id,body){
    const intake=Object.hasOwn(body,'submissionsPaused');
    const fields=intake?['submissionsPaused']:settingsFields;
    const versions=appVersions(body,['confirmId',...fields]);
    check(versions.settingsVersion!==null&&body.confirmId===id&&fields.every(k=>Object.hasOwn(body,k)),
      '请核对完整应用 ID、版本和设置');
    let saved,action;
    if(intake){
      check(typeof body.submissionsPaused==='boolean','请明确是否暂停新单');
      const paused=+body.submissionsPaused;
      saved=this.p.sql(`UPDATE apps SET submissionsPaused=:paused,settingsVersion=settingsVersion+1
        WHERE ${mutableApp} AND submissionsPaused<>:paused AND (:paused=1 OR (expiresAt>:now AND secret IS NOT NULL))`)
        .run({id,...versions,paused,now:this.p.clock()});
      action=paused?'pause':'resume';
    }else{
      saved=this.p.sql(`UPDATE apps SET name=:name,platform=:platform,environment=:environment,ownerLabel=:ownerLabel,
        settingsVersion=settingsVersion+1 WHERE ${mutableApp}`).run({id,...versions,...settings(body)});
      action='profile';
    }
    check(saved.changes===1,'应用状态或版本已变化，请刷新并核对令牌有效期与新单开关',409);
    return {id,action,settingsVersion:versions.settingsVersion+1};
  }
  rotate(id,body) {
    const versions=appVersions(body,['days']);
    check(range(body.days,1,365),'请指定 1 至 365 天的有效期');
    const expiresAt=this.p.clock()+body.days*day,token=createKey();
    const r=this.p.sql(`UPDATE apps SET secret=:secret,expiresAt=:expiresAt,tokenVersion=tokenVersion+1,
      catalogReadAt=NULL WHERE ${mutableApp}`).run({id,secret:digest(token),expiresAt,...versions});
    check(r.changes===1,versionConflict,409);
    return {id,token,expiresAt};
  }
  stopJobs(id,reason,now=this.p.clock()){
    const res=this.p.sql(`UPDATE jobs SET status='cancelled',output=?,updatedAt=? WHERE status IN ('pending','queued')
      AND id IN (SELECT job FROM app_jobs WHERE appId=?)`).run(reason,now,id);
    if(res.changes)this.p.event(reason,id+' · '+res.changes);
    return res.changes;
  }
  revoke(id,body={}) {
    const versions=appVersions(body);
    const r=this.p.sql(`UPDATE apps SET secret=NULL,catalogReadAt=NULL,revokedAt=:now WHERE ${mutableApp}`)
      .run({id,now:this.p.clock(),...versions});
    check(r.changes===1,versionConflict,409);
    this.rates.delete(id);
    return {id,cancelled:this.stopJobs(id,'应用已撤销')};
  }
  expire(now=this.p.clock()){
    for(const row of this.p.sql('UPDATE apps SET secret=NULL,catalogReadAt=NULL WHERE expiresAt<=? AND secret IS NOT NULL RETURNING id').all(now))
      this.stopJobs(row.id,'应用令牌已过期',now);
    this.expireWaiting(now);
  }
  expireWaiting(now,id=null){
    for(const row of this.p.sql(`UPDATE jobs SET status='cancelled',output='应用任务已过等待期限',updatedAt=?
      WHERE ((status='pending' AND createdAt<=?) OR (status='queued' AND createdAt<=?))
      AND EXISTS (SELECT 1 FROM app_jobs WHERE job=jobs.id AND (? IS NULL OR appId=?)) RETURNING id`)
      .all(now,now-approvalWindow,now-day,id,id))
      this.p.event('应用任务已过等待期限',row.id);
  }
  authenticate(header,charge=false,expectedId) {
    check(/^Bearer cp_[A-Za-z0-9_-]{43}$/.test(header??''),'请使用有效的应用令牌',401);
    const now=this.p.clock();
    const app=this.p.sql(`SELECT id,dailyLimit,maxActive,expiresAt,capabilities,lastUsedAt,submissionsPaused,${grantRevision} revision FROM apps
      WHERE secret=? AND revokedAt IS NULL AND expiresAt>?`).get(digest(header.slice(7)),now);
    check(app,'应用令牌无效或已过期',401);
    check(expectedId===undefined||expectedId===app.id,'应用入口与当前授权不匹配，请核对应用 ID 和令牌',403);
    if(charge){
      let meter=this.rates.get(app.id);
      if(!meter||meter.until<=now) this.rates.set(app.id,meter={until:now+60000,requests:0});
      check(++meter.requests<=600,'请求频率过高，请稍后再试',429);
      if(!app.lastUsedAt||now-app.lastUsedAt>=10000)
        this.p.sql('UPDATE apps SET lastUsedAt=? WHERE id=?').run(now,app.id);
    }
    return {...app,capabilities:JSON.parse(app.capabilities)};
  }
  // Grant previews are read-only and may arrive between expiry ticks. Use
  // the same boundaries for quota and affected work as for actual expiry.
  outstandingJobs(id,now){
    return this.p.sql(`SELECT id,status,capability FROM jobs JOIN app_jobs ON job=jobs.id
      WHERE appId=? AND ${outstanding} ORDER BY id`).all(id,now-approvalWindow,now-day);
  }
  limits({id,dailyLimit,maxActive},now=this.p.clock()){
    const start=Math.floor(now/day)*day;
    const {today,active}=this.p.sql(`SELECT count(*) FILTER(WHERE createdAt>=?) today,
      count(*) FILTER(WHERE ${outstanding}) active
      FROM jobs JOIN app_jobs ON job=jobs.id WHERE appId=?`).get(start,now-approvalWindow,now-day,id);
    return {dailyLimit,maxActive,today,active};
  }
  // This is the first bound catalog read after creation, rotation or a
  // grant change. It does not claim the caller received the response or
  // that a task ran. The route calls this synchronously after resolving it.
  confirmCatalog(id){
    const now=this.p.clock();
    this.p.sql(`UPDATE apps SET catalogReadAt=? WHERE id=? COLLATE BINARY AND catalogReadAt IS NULL
      AND revokedAt IS NULL AND secret IS NOT NULL AND expiresAt>?`).run(now,id,now);
  }
  catalog(app,bound=false) {
    const forms=appForms(this.p,app.id,app.revision,bound);
    const now=this.p.clock(),limits=this.limits(app,now);
    const nodes=this.p.nodes({now,readOnly:true}),locks=desktopLocks(this.p);
    const capabilities=app.capabilities.map(c=>{
      const {id,description,approval,desktop,timeoutSec}=c;
      return {id,description,approval,desktop,timeoutSec,...(forms.has(id)?{form:forms.get(id)}:{}),availability:availability(nodes,locks,c,c.nodes).availability};
    });
    return {capabilities,limits,quota:submissionQuota(limits,now),...(app.submissionsPaused?{submissionsPaused:true}:{}),
      expiresAt:app.expiresAt,demo:this.p.demo};
  }
  submit(app,body,bound=false){
    const form=bound&&validFormSubmission(body);
    check(form||validSubmission(body),'请核对能力、请求号、正文，或通过绑定入口提交版本和表单字段');
    const {capability,requestId}=body;
    const signature=form?inputSignature(body):null;
    const rule=app.capabilities.find(c=>c.id===capability);
    return this.p.transaction(()=>{
      const prev=this.p.sql(`SELECT x.job,x.capability,j.prompt,f.signature FROM app_jobs x JOIN jobs j ON x.job=j.id
        LEFT JOIN app_input_jobs f ON f.job=x.job WHERE x.appId=? AND x.requestId=?`)
        .get(app.id,requestId);
      // The same app can still recover an old receipt after a capability
      // was removed. Only currently granted capabilities may start new work.
      if(prev && prev.capability===capability && (form?prev.signature===signature:prev.signature===null&&prev.prompt===body.prompt))
        return {...this.get(app,prev.job),duplicate:true};
      check(rule,'应用未获此能力授权',403);
      check(!prev,'请求号已用于其他内容',409);
      check(requestId!=='REPLACE_WITH_BUSINESS_ID','请替换示例业务请求号');
      // Check the switch after same-ID receipt recovery, before consuming quota.
      check(this.p.sql('SELECT submissionsPaused FROM apps WHERE id=? COLLATE BINARY').get(app.id)?.submissionsPaused===0,
        '此应用已暂停新单，可继续查询已有任务和回执',423);
      const now=this.p.clock(),quota=submissionQuota(this.limits(app,now),now);
      check(quota.dailyRemaining>0,'今日任务额度已用完，UTC 零点重置',429);
      check(quota.activeRemaining>0,'待审批、排队和运行中的任务已达上限',429);
      const prompt=resolveAppPrompt(this.p,app.id,body,form);
      const {agent,byRole,skill,desktop,tag,timeoutSec}=rule;
      const {id}=this.p.create({agent,byRole,skill,desktop,tag,timeoutSec,prompt},requestId,false,{owner:owner(app.id),allowed:rule.nodes});
      this.p.sql('INSERT INTO app_jobs VALUES(?,?,?,?)').run(id,app.id,capability,requestId);
      if(form)this.p.sql('INSERT INTO app_input_jobs VALUES(?,?,?)').run(id,body.formVersion,signature);
      if(rule.approval) this.p.sql("UPDATE jobs SET status='pending' WHERE id=?").run(id);
      this.access.audit({id:owner(app.id)},'应用申请 · '+capability,id);
      return {...this.get(app,id),duplicate:false};
    });
  }
  // A request ID belongs to a single app, even after its capabilities change.
  // Use the unique (appId,requestId) index. Never fetch task text or results.
  receipts(appId,body,project=false){
    check(validReceiptQuery(body),'请提供 1 至 50 个不重复的原请求号，不要包含令牌');
    check(validId(appId)&&this.p.sql('SELECT 1 FROM apps WHERE id=? COLLATE BINARY').get(appId),'应用不存在',404);
    const warnings=Object.hasOwn(body,'includeOutputWarnings')&&body.includeOutputWarnings;
    const now=this.p.clock();
    const lookup=this.p.sql(`SELECT j.id,x.capability,${project?effectiveAppStatus:'j.status'} status,j.createdAt,j.updatedAt,
        j.status='review' OR (j.status='cancelled' AND r.job IS NOT NULL) needsReview
        ${warnings?',(SELECT warning FROM result_warnings WHERE job=j.id) warning':''}
      FROM app_jobs x JOIN jobs j ON j.id=x.job LEFT JOIN resolutions r ON r.job=j.id
      ${project?'JOIN apps a ON a.id=x.appId':''}
      WHERE x.appId=? AND x.requestId=?`);
    const items=body.requestIds.map(requestId=>{
      const match=project?lookup.get({now},appId,requestId):lookup.get(appId,requestId);
      if(!match)return {requestId,found:false};
      const {warning,...row}=match;
      return {requestId,found:true,...row,needsReview:!!row.needsReview,
        ...(warnings&&row.status==='succeeded'?{outputWarning:warning??''}:{})};
    });
    return {items};
  }
  get(app,id) {
    const entry=this.p.sql('SELECT capability,requestId FROM app_jobs WHERE job=? AND appId=?').get(id,app.id);
    check(entry,'任务不存在',404);
    const j=this.p.get(id);
    const {status,createdAt,updatedAt}=j;
    const resolved=status==='cancelled'&&this.p.sql('SELECT 1 FROM resolutions WHERE job=?').get(id);
    const reason={pending:'等待管理员审批',running:'执行中',succeeded:'',failed:'执行失败，请联系管理员核查',
      cancelled:resolved?'已人工核查关闭，外部操作可能已发生，勿重复执行':'任务已取消、未获批准或等待超时',review:'执行结果不确定，请联系管理员核查，勿重复提交'}[status];
    return {id,...entry,status,createdAt,updatedAt,output:status==='succeeded'?j.output:'',
      ...(j.outputWarning?{outputWarning:j.outputWarning}:{}),
      reason:status==='queued'?availability(this.p.nodes(),desktopLocks(this.p),j,
        app.capabilities.find(c=>c.id===entry.capability)?.nodes??[]).reason:reason};
  }
  cancel(app,id){
    return this.p.transaction(()=>{
      const j=this.get(app,id);
      if(j.status==='cancelled')return j;
      check(['pending','queued'].includes(j.status),'只能取消待审批或排队中的任务',409);
      this.p.sql("UPDATE jobs SET status='cancelled',updatedAt=? WHERE id=?").run(this.p.clock(),id);
      this.access.audit({id:owner(app.id)},'应用撤回',id);
      return this.get(app,id);
    });
  }
  decide(id,job,verb,actor='admin',body={}){
    return decideApproval(this.p,id,job,verb,actor,body);
  }
  overview(nodes,now=this.p.clock()) {
    const locks=desktopLocks(this.p);
    const usage=new Map(this.accounting.report('app').map(({agent,department,...row})=>[agent,row]));
    return this.p.sql(`SELECT id,name,platform,environment,ownerLabel,submissionsPaused,settingsVersion,
      dailyLimit,maxActive,capabilities,createdAt,lastUsedAt,expiresAt,revokedAt,tokenVersion,
      CASE WHEN revokedAt IS NULL AND secret IS NOT NULL AND expiresAt>? THEN catalogReadAt END catalogReadAt,
      ${grantRevision} revision
      FROM apps ORDER BY createdAt DESC,rowid DESC`).all(now).map(app=>{
        const limits=this.limits(app,now),forms=appForms(this.p,app.id,app.revision);
        const {today,active}=limits;
        return {...app,submissionsPaused:!!app.submissionsPaused,quota:submissionQuota(limits,now),capabilities:JSON.parse(app.capabilities).map(c=>({...c,...(forms.has(c.id)?{form:forms.get(c.id)}:{}),availability:availability(nodes,locks,c,c.nodes).availability})),
          stats:{today,active,succeeded:0,failed:0,tokens:0,costUsd:0,...usage.get(app.id)}};
      });
  }
  approvals(now=this.p.clock()){return approvalPreview(this.p,now);}
  annotate(jobs,nodes,includeRequest=false,project=false){
    const now=this.p.clock();
    const lookup=this.p.sql('SELECT appId,capability,requestId FROM app_jobs WHERE job=?');
    let queued,inspect,projected;
    const resolution=this.p.sql('SELECT actor,note,at FROM resolutions WHERE job=?');
    for(const j of jobs) {
      if(j.status==='cancelled')j.resolution=resolution.get(j.id);
      if(project&&(j.status==='pending'||j.status==='queued')){
        const state=(projected??=this.p.sql(`SELECT ${effectiveAppStatus} status FROM jobs j
          JOIN app_jobs x ON x.job=j.id JOIN apps a ON a.id=x.appId WHERE j.id=?`)).get({now},j.id);
        if(state)j.status=state.status;
      }
      const row=j.status==='queued'?(queued??=queuedRecord(this.p)).get(j.id):null;
      const info=row&&!includeRequest?row:lookup.get(j.id);
      if(info?.appId)Object.assign(j,{appId:info.appId,capability:info.capability});
      if(includeRequest&&info?.appId)j.appRequestId=info.requestId;
      if(j.status==='pending')j.waitReason='等待管理员在应用接入页审批';
      if(row){
        inspect??=queueRoute(this.p,nodes,now);
        j.waitReason=inspect(row).reason;
      }
    }
  }
}
