import {prepareReports,configureReport,getReports,readReport,deliverReports,parseSchedule} from './oncall-reports.mjs';
import {prepareThreads,threadOf,historyOf,personality,configureThread,clearThread,readDutyFile} from './oncall-threads.mjs';
import {randomUUID} from 'node:crypto';
import {check,validId} from './pool.mjs';
import {only} from './device-settings.mjs';
import {staffIntent,planHiring,provision,modelDifferences} from './oncall-staff.mjs';
import {dutyModes,presetName,rights,hash,defaultPolicy,bound,targets,validatePolicy,safeText,localIntent,describe,enact} from './oncall-actions.mjs';
import {snapshotHealth} from './monitoring.mjs';
import {localReport} from './local-status.mjs';
import {certificateStatus} from './certificate-window.mjs';

const minute=60000,day=1440*minute;
const findings={
  offline:'设备离线',gateway:'Gateway 未就绪',delivery:'结果补传积压',pressure:'资源持续紧张',
  review:'任务结果待核查',operation:'运维结果待核查',queue:'任务排队超过 10 分钟',storage:'调度端存储异常',
  backup:'备份失败或逾期',doctor:'调度端体检缺失或过期',certificate:'入口证书需要处理',
  identity:'受管设备身份已变化',approval:'工作流等待审批'
};
const stringify=JSON.stringify;
const serial=(p,actor,action,target)=>p.sql('INSERT INTO audits(at,actor,action,target) VALUES(?,?,?,?)')
  .run(p.clock(),actor,'oncall/'+action,target);
const conditions={online:'设备上线',ready:'可接单',idle:'可接单且无执行中任务',delivered:'补传队列清空'};
const goalRows="SELECT g.*,c.condition,c.hits,c.seen,c.observed,c.outcome,c.reason FROM duty_goals g LEFT JOIN duty_checks c ON c.goal=g.id";
function observe(condition,n){
  if(!n.online)return '设备离线';
  if(condition==='online')return '';
  if(condition==='delivered'){
    if(!n.delivery)return '未收到补传队列报告';
    const {blocked,fault,expired,pending}=n.delivery;
    return blocked||fault||expired?'补传队列异常或有过期记录':pending===0?'':'仍有待补传结果';
  }
  if(n.maintenance||n.paused)return '维护或暂停接单中';
  if(!n.ready)return '接单检查未通过';
  if(n.delivery?.pending||n.delivery?.fault||n.delivery?.expired)return '请核对补传队列';
  if(n.active>=n.slots)return '接单名额已满';
  return condition==='idle'&&n.active!==0?'仍有任务执行中':'';
}

const scheduleMinutes=[5,15,30,60,180,360,720,1440];

export class OnCall{
  constructor(p,{gateway,localStatusFile,certificates=[]}={}){
    this.p=p;this.gateway=gateway;this.statusFile=localStatusFile;this.certs=certificates;
    this.next=0;this.busy=false;this.fault=false;
    p.db.exec(`
      CREATE TABLE IF NOT EXISTS duty_policy(id INTEGER PRIMARY KEY,revision TEXT,owner TEXT,policy TEXT,checked INTEGER,digest INTEGER);
      CREATE TABLE IF NOT EXISTS duty_incidents(id TEXT PRIMARY KEY,scope TEXT,kind TEXT,first INTEGER,last INTEGER,
        hits INTEGER,normal INTEGER,stage TEXT,owner TEXT,revision TEXT,operation TEXT);
      CREATE UNIQUE INDEX IF NOT EXISTS duty_current ON duty_incidents(scope,kind) WHERE stage!='resolved';
      CREATE TABLE IF NOT EXISTS duty_activity(seq INTEGER PRIMARY KEY,at INTEGER,actor TEXT,note TEXT,operation TEXT);
      CREATE TABLE IF NOT EXISTS duty_goals(id TEXT PRIMARY KEY,owner TEXT,node TEXT,identity TEXT,interval INTEGER,next INTEGER,
        last INTEGER,state TEXT,revision TEXT,untilAt INTEGER);
      CREATE TABLE IF NOT EXISTS duty_checks(goal TEXT PRIMARY KEY REFERENCES duty_goals(id) ON DELETE CASCADE,
        condition TEXT NOT NULL,hits INTEGER NOT NULL DEFAULT 0,seen INTEGER,observed INTEGER,outcome TEXT,reason TEXT);
      CREATE TABLE IF NOT EXISTS duty_dispatch(operation TEXT PRIMARY KEY,identity TEXT,actor TEXT,automatic INTEGER);
      CREATE TABLE IF NOT EXISTS duty_dialog(seq INTEGER PRIMARY KEY,owner TEXT,at INTEGER,question TEXT,answer TEXT);
      CREATE TABLE IF NOT EXISTS duty_notes(id TEXT PRIMARY KEY,owner TEXT,at INTEGER,note TEXT);
      CREATE TABLE IF NOT EXISTS duty_plans(id TEXT PRIMARY KEY,actor TEXT,revision TEXT,intent TEXT,preview TEXT,
        expires INTEGER,model INTEGER,result TEXT);
      CREATE INDEX IF NOT EXISTS duty_expiry ON duty_plans(expires);
    `);
    prepareThreads(p);prepareReports(p);
    this.nextReports=0;
  }
  config(){
    const row=this.p.sql('SELECT * FROM duty_policy WHERE id=1').get();
    return row?{...row,policy:JSON.parse(row.policy)}:{owner:'',revision:'initial',checked:null,digest:null,policy:defaultPolicy()};
  }
  record(actor,note,operation=null){
    const p=this.p;
    p.sql('INSERT INTO duty_activity(at,actor,note,operation) VALUES(?,?,?,?)').run(p.clock(),actor,note,operation);
    p.sql('DELETE FROM duty_activity WHERE seq<=(SELECT max(seq)-1000 FROM duty_activity)').run();
  }
  save(user,policy,revision){
    const p=this.p,old=this.config();
    check(revision===old.revision,'值班策略已更新，请重新读取',409);
    validatePolicy(policy,targets(p),!!this.gateway);
    const rev=randomUUID();
    p.sql('DELETE FROM duty_plans WHERE result IS NULL AND revision<>?').run(old.revision);
    p.sql('INSERT OR REPLACE INTO duty_policy VALUES(1,?,?,?,?,?)').run(rev,user.id,stringify(policy),null,old.digest);
    const delta=(a,b)=>a.filter(x=>!b.includes(x)).map(x=>rights[x]).join('、');
    const add=delta(policy.grants,old.policy.grants),removed=delta(old.policy.grants,policy.grants);
    const label=(policy.enabled?'值班开启':'值班暂停')+' · '+policy.scope.length+' 台 · 每 '+policy.interval+' 秒 · 连续 '+policy.threshold+' 次'+
      (add?' · 授予 '+add:'')+(removed?' · 撤销 '+removed:'')+(policy.share?' · 允许共享上下文':' · 不共享上下文');
    this.record(user.id,label);
    serial(p,user.id,'policy',rev+' · '+label);
    const identities=new Set(policy.scope.map(s=>s.identity));
    for(const row of p.sql("SELECT * FROM duty_goals WHERE state='active'").all()){
      if(!policy.enabled||!identities.has(row.identity))
        p.sql("UPDATE duty_goals SET state='paused',revision=? WHERE id=?").run(randomUUID(),row.id);
    }
    p.sql("UPDATE duty_checks SET hits=0,observed=NULL,seen=?,reason='值班范围或策略变化，等待重新核验' WHERE outcome IS NULL").run(p.clock());
    for(const oldTarget of old.policy.scope){
      if(!identities.has(oldTarget.identity))
        p.sql("UPDATE duty_incidents SET stage='resolved',revision=?,last=? WHERE scope=? AND stage!='resolved'").run(randomUUID(),p.clock(),oldTarget.id);
    }
    this.next=0;
    return {revision:rev};
  }
  facts(policy,all=new Map(targets(this.p).map(n=>[n.id,n]))){
    const p=this.p,now=p.clock(),alerts=[],nodes=[];
    const add=(kind,scope='')=>alerts.push({kind,scope,label:findings[kind]});
    for(const s of policy.scope){
      const n=all.get(s.id);
      if(!n||bound(n)!==s.identity){add('identity',s.id);continue;}
      nodes.push({id:n.id,online:n.online,maintenance:!!n.maintenance,paused:!!n.paused,active:n.active,slots:n.slots,
        gateway:n.online?n.machine.gateway:null,pending:n.delivery?.pending??null});
      if(n.paused||n.maintenance)continue;
      if(!n.online)add('offline',n.id);
      else{
        if(!n.machine.gateway||!n.machine.ready)add('gateway',n.id);
        if(n.delivery?.blocked||n.delivery?.fault||n.delivery?.expired||n.delivery?.pending)add('delivery',n.id);
        if(n.cpu>=90||n.memory>=90)add('pressure',n.id);
      }
    }
    const backup=snapshotHealth(p);
    if(backup.lastFailed||backup.overdue)add('backup');
    if(p.storageIncident)add('storage');
    let cert=this.certs.some(c=>certificateStatus(c,now)!=='ok');
    if(this.statusFile){
      const r=localReport(this.statusFile,now,true);
      if(!r.checkedAt||r.stale||r.checks?.some(c=>c.state==='error'))add('doctor');
      cert=cert||r.issue==='certificate'||['error','warn'].includes(r.certificateMonitor?.state);
    }
    if(cert)add('certificate');
    const count=(table,condition,...args)=>p.sql('SELECT count(*) n FROM '+table+' WHERE '+condition).get(...args).n;
    const counts={review:count('jobs',"status='review'"),queue:count('jobs',"status='queued' AND updatedAt<?",now-10*minute),
      operation:count('operations',"status='review'"),approval:count('workflow_gates g',"state='waiting' AND EXISTS(SELECT 1 FROM workflows w WHERE w.id=g.flow AND w.status='review')")};
    for(const [k,n] of Object.entries(counts))if(n)add(k);
    return {nodes,counts,alerts,backup:{enabled:backup.enabled,lastSuccess:backup.lastSuccess},at:now};
  }
  summary(facts,node=''){
    const nodes=facts.nodes.filter(n=>!node||n.id===node),alerts=facts.alerts.filter(a=>!node||a.scope===node);
    return (node?node+' · ':'')+nodes.filter(n=>n.online).length+'/'+nodes.length+' 台在线，'+nodes.reduce((s,n)=>s+n.active,0)+' 个任务执行中。'+
      (alerts.length?alerts.slice(0,8).map(a=>(!node&&a.scope?a.scope+' ':'')+a.label).join('，')+
        (alerts.length>8?'等 '+alerts.length+' 项':'')+'。':nodes.length?'当前检查未发现异常。':'当前范围没有设备。');
  }
  dialogue(owner,q,a,thread='main',source='local',attachment=null){
    const p=this.p;
    p.sql('INSERT INTO duty_dialog(owner,at,question,answer,thread,source,attachment) VALUES(?,?,?,?,?,?,?)').run(owner,p.clock(),q,a,thread,source,attachment);
    p.sql('DELETE FROM duty_dialog WHERE owner=? AND thread=? AND seq NOT IN(SELECT seq FROM duty_dialog WHERE owner=? AND thread=? ORDER BY seq DESC LIMIT 50)').run(owner,thread,owner,thread);
  }
  register(id,node,actor,automatic){
    const identity=this.config().policy.scope.find(s=>s.id===node).identity;
    this.p.sql('INSERT INTO duty_dispatch VALUES(?,?,?,?)').run(id,identity,actor,+automatic);
  }
  owned(node){
    return !!this.p.sql("SELECT 1 FROM duty_incidents WHERE scope=? AND stage='owned'").get(node);
  }
  allowDelivery(op,node,machine){
    const p=this.p,row=p.sql('SELECT * FROM duty_dispatch WHERE operation=?').get(op.id);
    if(!row)return true;
    const s=this.config().policy;
    const department=p.sql('SELECT department FROM inventory WHERE node=?').get(node)?.department||'';
    if(s.enabled&&s.grants.includes(op.kind)&&s.scope.some(a=>a.id===node&&a.identity===row.identity)&&
      machine&&bound({id:node,machine,department})===row.identity&&p.access.identity(row.actor)?.role==='admin'&&
      (!row.automatic||s.grants.includes('auto.probe')&&!this.owned(node)&&(!machine.gateway||!machine.ready)))return true;
    const msg='值班策略、设备身份、账号或现场状态已变更，停止下发';
    p.sql("UPDATE operations SET status='cancelled',message=?,updatedAt=? WHERE id=? AND status='queued'").run(msg,p.clock(),op.id);
    this.record('system',node+' · '+msg,op.id);
    serial(p,row.actor,'cancel',op.id);
    return false;
  }
  badge(){
    const c=this.config();
    if(!c.policy.enabled)return null;
    const count=this.p.sql("SELECT count(*) n FROM duty_incidents WHERE hits>=? AND stage='open'").get(c.policy.threshold).n;
    return this.fault||this.p.storageIncident||c.checked!=null&&this.p.clock()-c.checked>c.policy.interval*2500?
      '巡检中断，请核对调度端':count?count+' 项事件待接管':null;
  }
  incident(p,alert,prior,now,policy,owner){
    const {kind,scope}=alert;
    const row=prior||{id:randomUUID(),scope,kind,first:now,stage:'open',hits:0,owner:null,revision:randomUUID(),operation:null};
    if(row.normal&&row.hits<policy.threshold){row.hits=0;row.first=now;}
    row.hits++;row.last=now;row.normal=0;
    const reached=row.hits>=policy.threshold;
    if(row.hits===policy.threshold)this.record('system',(scope||'调度端')+' · '+findings[kind]+'，需跟进');
    if(reached&&row.stage==='open'&&kind==='gateway'&&!this.owned(scope)&&!row.operation&&policy.grants.includes('auto.probe')&&
       policy.grants.includes('probe')&&p.access.identity(owner)?.role==='admin'){
      const last=p.sql("SELECT max(createdAt) at FROM operations WHERE node=? AND kind='probe'").get(scope).at;
      if(last==null||now-last>=30*minute){
        p.db.exec('SAVEPOINT automatic_probe');
        try{
          const intent={kind:'probe',node:scope};
          const preview=describe(p,policy,intent);
          row.operation=enact(p,{id:owner,role:'admin'},intent,preview);
          this.register(row.operation,scope,owner,true);
          this.record('system',scope+' · 已按值班策略提交一次核验',row.operation);
          serial(p,owner,'auto.probe',scope+' · '+row.operation);
        }catch(e){
          if(!e.status||!p.db.isTransaction)throw e;
          p.db.exec('ROLLBACK TO automatic_probe');
          row.operation=null;
        }
        p.db.exec('RELEASE automatic_probe');
      }
    }
    p.sql('INSERT OR REPLACE INTO duty_incidents VALUES(?,?,?,?,?,?,?,?,?,?,?)')
      .run(row.id,scope,kind,row.first,now,row.hits,0,row.stage,row.owner,row.revision,row.operation);
  }
  followUp(){
    const p=this.p;
    const completed=p.sql(`SELECT d.*,o.node,o.kind,o.status FROM duty_dispatch d
      LEFT JOIN operations o ON o.id=d.operation WHERE o.status IS NULL OR o.status NOT IN ('queued','running','pending') LIMIT 100`).all();
    if(!completed.length)return;
    p.transaction(()=>{
      for(const r of completed){
        const status={done:'执行成功',review:'结果待核查，确认实际状态后再决定是否重试',failed:'执行失败，请核对设备日志',
          cancelled:'已取消，未继续执行'}[r.status]||'记录不可用，请人工核查';
        const note=(r.node||'设备')+' · '+(rights[r.kind]||'操作')+' · '+status;
        this.record('system',note,r.operation);
        if(p.access.identity(r.actor)?.role==='admin')
          this.dialogue(r.actor,r.automatic?'自动核验回执':'操作回执',note+' · 操作号 '+r.operation);
        p.sql('DELETE FROM duty_dispatch WHERE operation=?').run(r.operation);
      }
    });
  }
  checkGoals(f,s,now,devices){
    const p=this.p;
    const goals=p.sql(goalRows+" WHERE (g.state='active' AND (c.goal IS NOT NULL OR g.next<=?)) OR (g.state!='done' AND g.untilAt<=?)").all(now,now);
    for(const g of goals){
      const n=devices.get(g.node),owner=p.access.identity(g.owner)?.role==='admin';
      const live=owner&&n&&bound(n)===g.identity&&s.scope.some(a=>a.id===g.node&&a.identity===g.identity);
      let state=g.untilAt<=now?'done':live?'active':'paused';
      let msg=state==='done'?g.node+' 跟踪到期':state==='paused'?g.node+' 权限或身份变化，跟踪暂停':this.summary(f,g.node);
      if(g.condition){
        let hits=0,outcome=null,reason;
        if(state==='done'){
          outcome='expired';
          reason='到期前未确认达成';
        }else if(!live){
          reason='权限或身份变化，跟踪暂停';
        }else{
          reason=observe(g.condition,n);
          if(!reason&&n.lastSeen>(g.seen??0)){
            const consecutive=g.hits===1&&g.observed<=now-s.interval*1000&&now-g.observed<=s.interval*1500;
            hits=consecutive?2:1;
            reason=hits===2?'连续两轮收到符合条件的新心跳':'首次符合，等待下一轮新心跳';
            if(hits===2){state='done';outcome='met';}
          }else if(!reason)reason='等待新的设备心跳';
        }
        p.sql('UPDATE duty_checks SET hits=?,observed=?,seen=?,reason=?,outcome=? WHERE goal=?')
          .run(hits,now,live?n.lastSeen:null,reason,outcome,g.id);
        if(state==='active')continue;
        msg=g.node+' · '+conditions[g.condition]+' · '+reason;
      }
      p.sql('UPDATE duty_goals SET state=?,last=?,next=?,revision=? WHERE id=?')
        .run(state,now,now+g.interval*minute,state===g.state?g.revision:randomUUID(),g.id);
      this.record('system',msg);
      if(owner)this.dialogue(g.owner,g.condition?'条件跟踪':'定时跟踪',msg);
    }
  }
  scan(){
    const p=this.p,now=p.clock();
    if(p.demo||p.storageIncident)return;
    if(this.nextReports<=now||this.nextReports-now>30000){
      this.nextReports=now+30000;
      if(this.config().policy.enabled)deliverReports(this,now);
    }
    if(this.next>now&&this.next-now<=300000)return;
    this.next=now+30000;
    this.followUp();
    const c=this.config(),s=c.policy;
    if(!s.enabled){this.fault=false;return;}
    this.next=now+s.interval*1000;
    if(c.checked!==null&&c.checked<=now&&now-c.checked<s.interval*1000){this.next=c.checked+s.interval*1000;return;}
    const devices=new Map(targets(p).map(n=>[n.id,n])),f=this.facts(s,devices);
    let ask=false;
    p.transaction(()=>{
      const key=a=>a.kind+'|'+a.scope;
      const active=new Map(p.sql("SELECT * FROM duty_incidents WHERE stage!='resolved'").all().map(r=>[key(r),r]));
      for(const a of f.alerts){
        this.incident(p,a,active.get(key(a)),now,s,c.owner);
        active.delete(key(a));
      }
      for(const row of active.values()){
        const n=f.nodes.find(n=>n.id===row.scope);
        if(row.scope&&row.kind!=='identity'&&(!n||n.paused||n.maintenance||(!n.online&&row.kind!=='offline')))continue;
        if(row.normal>=1){
          p.sql("UPDATE duty_incidents SET stage='resolved',revision=?,last=? WHERE id=?").run(randomUUID(),now,row.id);
          if(row.hits>=s.threshold)this.record('system',(row.scope||'调度端')+' · '+findings[row.kind]+'，连续两次未再检出');
        }else p.sql('UPDATE duty_incidents SET normal=1 WHERE id=?').run(row.id);
      }
      this.checkGoals(f,s,now,devices);
      if(s.share&&s.digest&&this.gateway&&!this.busy&&p.access.identity(c.owner)?.role==='admin'&&(!c.digest||now-c.digest>=3600000)){
        const open=new Set(p.sql("SELECT scope,kind FROM duty_incidents WHERE hits>=? AND stage='open' AND last=?").all(s.threshold,now).map(key));
        f.alerts=f.alerts.filter(a=>open.has(key(a)));
        ask=f.alerts.length>0;
      }
      p.sql('UPDATE duty_policy SET checked=?,digest=? WHERE id=1').run(now,ask?now:c.digest);
      p.sql('DELETE FROM duty_incidents WHERE stage=\'resolved\' AND last<?').run(now-30*day);
      p.sql("DELETE FROM duty_goals WHERE state='done' AND untilAt<?").run(now-30*day);
      p.sql('DELETE FROM duty_plans WHERE expires<?').run(now-day);
    });
    this.fault=false;
    if(ask)void this.digest(c,f).catch(()=>{this.fault=true;});
  }
  async digest(c,f){
    this.busy=true;
    let message;
    try{
      if(this.p.ha){
        await this.p.ha.commit();
        if(this.config().revision!==c.revision||this.p.access.identity(c.owner)?.role!=='admin')return;
      }
      const r=await this.gateway({summary:this.summary(f),counts:f.counts,question:'值班交接。按影响排序说明可能原因、核查步骤和需人工决策的事项。'});
      message='模型研判 · '+r.answer;
    }catch{message='值班模型暂不可用，本地巡检继续。';}
    finally{this.busy=false;}
    if(this.p.db.isOpen&&this.config().revision===c.revision&&this.p.access.identity(c.owner)?.role==='admin')this.record('system',message);
  }
  overview(user,selection={}){
    const p=this.p,c=this.config(),now=p.clock();
    const incidents=p.sql(`SELECT * FROM duty_incidents WHERE stage!='resolved' AND (hits>=? OR stage='owned')
      ORDER BY first DESC`).all(c.policy.threshold).map(r=>({...r,label:findings[r.kind]}));
    const activity=p.sql(`SELECT a.seq,a.at,a.note,a.actor,a.operation,o.status FROM duty_activity a
      LEFT JOIN operations o ON o.id=a.operation ORDER BY a.seq DESC LIMIT 80`).all();
    const goals=p.sql(goalRows+" ORDER BY (g.state='done'),(g.state='active') DESC,g.rowid DESC LIMIT 100").all();
    const pending=p.sql(`SELECT o.id,o.node,o.kind,o.status,o.createdAt FROM duty_dispatch d JOIN operations o ON o.id=d.operation
      WHERE d.actor=? AND o.status IN ('queued','pending','running') ORDER BY o.createdAt DESC LIMIT 100`).all(user.id);
    return {pending,reports:getReports(p,user),now,revision:c.revision,checked:c.checked,policy:c.policy,owner:c.owner,fault:this.fault,
      modelAccess:this.models.status(),modes:dutyModes,mode:presetName(c.policy),connected:!!this.gateway,busy:this.busy,rights,conditions,intervals:scheduleMinutes,goals,incidents,activity,
      devices:targets(p).map(n=>({id:n.id,name:n.name,identity:bound(n),online:n.online,cpu:n.cpu,memory:n.memory,model:n.machine.model,ceiling:n.slotCeiling??n.localSlots,
        models:[...new Set([...(n.machine.delegation?.allowedModels||[]),...(n.machine.delegation?.models?n.machine.delegation.availableModels:[])])],
        skills:(n.machine.skills||[]).map(s=>({name:s.name,enabled:s.enabled}))})),
      facts:this.facts(c.policy),notes:p.sql('SELECT id,at,note FROM duty_notes WHERE owner=? ORDER BY at DESC').all(user.id),
      ...historyOf(p,user,selection)};
  }
  preview(user,c,intent,model){
    if(!model&&intent?.kind==='staff.provision')return planHiring(this.p,c.policy,intent);
    if(!model&&intent?.kind==='briefing'){
      check(only(intent,['kind','text']),'请核对汇报计划');
      check(c.policy.enabled,'请先开启值班巡检，再配置部门日报',409);
      const calendar=typeof intent.text==='string'&&parseSchedule(intent.text);
      check(calendar,'请核对汇报时间');
      const old=getReports(this.p,user);
      return {calendar,revision:old.revision,description:(old.enabled?'替换已有汇报计划，':'')+'每天 '+calendar.time+'（'+calendar.zone+'）将所有部门前一天的汇总发送至本人的值班总览。'};
    }
    return describe(this.p,c.policy,intent,model);
  }
  plan(user,intent,model=false){
    const p=this.p,c=this.config();
    const preview=this.preview(user,c,intent,model);
    if(preview.next)validatePolicy(preview.next,targets(p),!!this.gateway);
    const id=randomUUID(),expires=p.clock()+120000;
    p.sql('DELETE FROM duty_plans WHERE expires<?').run(p.clock()-day);
    check(p.sql('SELECT count(*) n FROM duty_plans WHERE actor=? AND result IS NULL AND expires>?').get(user.id,p.clock()).n<30,
      '待核对的提议过多，请两分钟后再试',429);
    p.sql('INSERT INTO duty_plans VALUES(?,?,?,?,?,?,?,NULL)').run(id,user.id,c.revision,stringify(intent),hash(preview),expires,+model);
    return {id,expires,description:preview.description,kind:intent.kind,model,policy:!!(preview.next||preview.calendar),items:preview.items??preview.batch?.map(r=>r.preview.description)};
  }
  confirm(user,id){
    const p=this.p,c=this.config();
    check(validId(id),'提议无效');
    const r=p.sql('SELECT * FROM duty_plans WHERE actor=? AND id=?').get(user.id,id);
    check(r,'提议不存在或属于其他账号',404);
    if(r.result)return {...JSON.parse(r.result),duplicate:true};
    check(r.revision===c.revision&&r.expires>p.clock()&&r.expires-p.clock()<=120000,'权限已变更或提议已过期，请重新核对',409);
    const intent=JSON.parse(r.intent),preview=this.preview(user,c,intent,!!r.model);
    check(hash(preview)===r.preview,'设备、授权或配置已变化，请重新核对',409);
    const operations=[];
    let batchId;
    if(preview.hiring)batchId=provision(p,user,c,preview);
    else if(preview.next)this.save(user,preview.next,c.revision);
    else if(preview.calendar)configureReport(p,user,{revision:preview.revision,enabled:true,calendar:preview.calendar});
    else if(preview.batch&&!['capacity','pause','resume'].includes(intent.kind)){
      const batch=p.fleet.submit({nodes:intent.nodes,kind:intent.kind,args:preview.batch[0].preview.args,requestId:randomUUID()},user);
      batchId=batch.batchId;
      for(const [i,op] of batch.ids.entries()){
        this.register(op,intent.nodes[i],user.id,false);
        this.record(user.id,preview.batch[i].preview.description,op);
        operations.push(op);
      }
    }else for(const task of preview.batch||[{item:intent,preview}]){
      const op=enact(p,user,task.item,task.preview);
      if(op){
        this.register(op,task.item.node,user.id,false);
        operations.push(op);
      }
      if(preview.batch)this.record(user.id,task.preview.description,op);
    }
    const operation=operations[0]||null;
    const note=preview.description+(preview.hiring?' · 创建批次 '+batchId:operation?' · 已提交，等待设备回执':' · 已保存');
    this.record(user.id,note,preview.batch?null:operation);
    this.dialogue(user.id,'管理员确认',note,p.sql('SELECT thread FROM duty_thread_plans WHERE plan=?').get(id)?.thread);
    serial(p,user.id,'confirm',note+' · '+(operation||id));
    const result={note,operation,...(preview.hiring?{staffBatch:batchId}:{}),...(preview.batch?{operations,...(batchId?{batchId}:{})}:{})};
    p.sql('UPDATE duty_plans SET result=? WHERE id=?').run(stringify(result),id);
    return result;
  }
  goal(user,d){
    const {node,hours,condition}=d,p=this.p,c=this.config(),n=targets(p).find(n=>n.id===node);
    check(condition===undefined||typeof condition==='string'&&Object.hasOwn(conditions,condition)&&d.interval===undefined,'请选择完成条件或定时汇报');
    const interval=condition?5:d.interval;
    check(c.policy.enabled&&n&&c.policy.scope.some(s=>s.id===node&&s.identity===bound(n)),'请先开通该机的值班范围',409);
    check(scheduleMinutes.includes(interval)&&Number.isInteger(hours)&&hours>=1&&hours<=720&&hours*60>=interval,'请选择合理的间隔和跟踪时间');
    check(p.sql("SELECT count(*) n FROM duty_goals WHERE state<>'done'").get().n<50,'最多保留 50 项未完成跟踪',409);
    check(!p.sql("SELECT id FROM duty_goals WHERE state!='done' AND owner=? AND node=?").get(user.id,node),'已有跟踪，请先调整或结束原任务',409);
    const now=p.clock(),id=randomUUID();
    p.sql("INSERT INTO duty_goals VALUES(?,?,?,?,?,?,NULL,'active',?,?)")
      .run(id,user.id,node,bound(n),interval,now,randomUUID(),now+hours*3600000);
    if(condition)p.sql('INSERT INTO duty_checks(goal,condition,seen,reason) VALUES(?,?,?,?)')
      .run(id,condition,n.lastSeen,'等待两轮新心跳');
    const note=condition?'开始跟踪 '+node+' · '+conditions[condition]+'，连续两轮巡检确认后在这里汇报。最多等待 '+hours+' 小时。':'开始跟踪 '+node+' · 每 '+interval+' 分钟，持续 '+hours+' 小时';
    this.record(user.id,note);serial(p,user.id,'track',id+' · '+note);
    return {id,note};
  }
  change(user,verb,d){
    const p=this.p;
    if(verb==='briefing'){
      check(!d.enabled||this.config().policy.enabled,'请先开启值班巡检',409);
      return configureReport(p,user,d);
    }
    if(verb==='report')return readReport(p,user,d);
    if(verb==='thread')return configureThread(p,user,d);
    if(verb==='settings'){
      check(only(d,['revision','policy']),'请核对值班设置');
      return this.save(user,d.policy,d.revision);
    }
    if(verb==='plan')return this.plan(user,d);
    if(verb==='confirm'){
      check(only(d,['id','confirmed'])&&d.confirmed===true,'请明确确认操作');
      return this.confirm(user,d.id);
    }
    if(verb==='track'){
      check(only(d,['node','hours','interval','condition']),'跟踪参数无效');
      return this.goal(user,d);
    }
    if(verb==='goal'){
      check(only(d,['id','revision','state','interval'])&&validId(d.id)&&['active','paused','done'].includes(d.state),'请核对计划状态');
      const g=p.sql(goalRows+" WHERE g.id=? AND g.state<>'done'").get(d.id);
      check(g&&g.revision===d.revision,'跟踪状态已更新',409);
      check(!g.condition||d.interval===undefined,'条件跟踪按值班巡检间隔检查');
      const interval=d.interval??g.interval;
      check(scheduleMinutes.includes(interval),'请选择支持的跟踪频率');
      if(d.state==='active'){
        const c=this.config().policy;
        const n=targets(p).find(n=>n.id===g.node);
        check(c.enabled&&n&&bound(n)===g.identity&&c.scope.some(s=>s.identity===g.identity)&&g.untilAt>p.clock()&&
          p.access.identity(g.owner)?.role==='admin','请核对账号、设备、权限与到期时间',409);
      }
      p.sql('UPDATE duty_goals SET revision=?,state=?,interval=?,next=? WHERE id=?').run(randomUUID(),d.state,interval,p.clock(),g.id);
      if(g.condition)p.sql('UPDATE duty_checks SET hits=0,observed=NULL,seen=?,reason=?,outcome=? WHERE goal=?')
        .run(p.clock(),d.state==='done'?'人工结束':d.state==='paused'?'已暂停':'等待两轮新心跳',d.state==='done'?'stopped':null,g.id);
      const note=g.node+' · '+({paused:'跟踪暂停',active:'跟踪已启用',done:'跟踪已结束'})[d.state]+' · '+(g.condition?conditions[g.condition]:interval+' 分钟');
      this.record(user.id,note);serial(p,user.id,'goal',g.id+' · '+note);
      return {ok:true};
    }
    if(verb==='incident'){
      check(only(d,['id','revision','take'])&&validId(d.id)&&typeof d.take==='boolean','请核对事件');
      const r=p.sql('SELECT * FROM duty_incidents WHERE id=?').get(d.id);
      check(r&&r.revision===d.revision&&r.stage===(d.take?'open':'owned'),'事件已变化，请重新核对',409);
      p.sql('UPDATE duty_incidents SET stage=?,owner=?,revision=? WHERE id=?')
        .run(d.take?'owned':'open',d.take?user.id:null,randomUUID(),r.id);
      const note=(r.scope||'调度端')+' · '+findings[r.kind]+(d.take?' · 人工接管':' · 交回值班');
      this.record(user.id,note);serial(p,user.id,'incident',r.id+' · '+note);
      return {ok:true};
    }
    if(verb==='forget'){
      check(only(d,['id'])&&validId(d.id),'请核对记忆');
      check(p.sql('DELETE FROM duty_notes WHERE id=? AND owner=?').run(d.id,user.id).changes,'记忆不存在',404);
      serial(p,user.id,'forget',d.id);return {ok:true};
    }
    if(verb==='clear'){
      check(only(d,['confirm','thread','revision'])&&d.confirm===true,'请确认清空本人对话');
      check(d.revision===undefined||threadOf(p,user,d.thread).revision===d.revision,'会话设置已变更，请核对后清空',409);
      clearThread(p,user,d.thread);
      serial(p,user.id,'clear',user.id);return {ok:true};
    }
    check(false,'助手操作不存在',404);
  }
  generation(user,d,stop=false){
    check(only(d,['generation'])&&validId(d.generation),'请核对生成编号');
    const run=this.streaming;
    if(!run||run.id!==d.generation||run.owner!==user.id)return {active:false};
    if(stop)run.controller.abort();
    const active=!run.controller.signal.aborted&&run.valid();
    if(!active)run.controller.abort();
    return {active,preview:active?run.preview:''};
  }
  async chat(user,data,authenticate){
    const p=this.p,c=this.config();
    check(only(data,['text','askModel','revision','policyRevision','thread','threadRevision','generation','file'])&&safeText(data.text,500)&&[true,false,undefined].includes(data.askModel),'请使用 1 至 500 字，勿发送凭据或秘密');
    const topic=threadOf(p,user,data.thread),thread=topic.id;
    check((data.threadRevision===undefined&&thread==='main')||
      data.threadRevision===topic.revision,'会话设置已变更，请刷新后重新发送',409);
    check(data.generation===undefined||data.askModel&&validId(data.generation),'请核对模型请求编号');
    const file=readDutyFile(data.file);
    check(!file||data.askModel===true,'上传附件分析需勾选本次请模型分析');
    const q=data.text.trim(),f=this.facts(c.policy);
    const note=/^(?:请)?记住[ ：:]+(.+)$/u.exec(q);
    if(note&&!file)return p.transaction(()=>{
      check(p.sql('SELECT count(*) n FROM duty_notes WHERE owner=?').get(user.id).n<20,'最多 20 条个人偏好');
      check(safeText(note[1],160),'请将个人偏好限制在 160 字内');
      const id=randomUUID();
      p.sql('INSERT INTO duty_notes VALUES(?,?,?,?)').run(id,user.id,p.clock(),note[1].trim());
      serial(p,user.id,'remember',id);
      const answer='已保存个人偏好，可在记忆中删除。偏好不会授予权限。';
      this.dialogue(user.id,'新增个人偏好',answer,thread);
      return {answer};
    });
    const wait=/^(?:请)?等(?:到)?\s*([a-zA-Z0-9_-]+)\s*(上线|恢复在线|恢复接单|可接单|空闲|补传完成|补传队列清空)(?:后|时|了)?[，, ]*(?:再)?(?:告诉我|通知我|提醒我)(?:[，, ]*(?:最多|最长|等)\s*(\d+)\s*小时)?[。！!]?$/.exec(q);
    if(wait&&!file)return p.transaction(()=>{
      const condition=({上线:'online',恢复在线:'online',恢复接单:'ready',可接单:'ready',空闲:'idle',补传完成:'delivered',补传队列清空:'delivered'})[wait[2]];
      const goal=this.goal(user,{node:wait[1],condition,hours:wait[3]===undefined?24:+wait[3]});
      this.dialogue(user.id,q,goal.note,thread);
      return {answer:goal.note};
    });
    const track=/^(?:请)?(?:跟踪|关注|盯住)\s*([a-zA-Z0-9_-]+)[，, ]+每\s*(\d+)\s*分钟(?:汇报)?[，, ]+(?:持续)?\s*(\d+)\s*小时$/.exec(q);
    if(track&&!file)return p.transaction(()=>{
      const goal=this.goal(user,{node:track[1],interval:+track[2],hours:+track[3]});
      this.dialogue(user.id,q,goal.note,thread);
      return {answer:goal.note};
    });
    if(!file&&/^(?:(?:请|帮我|请你)\s*)*(?:找出|对比|检查|核对|列出|查看).*模型.*(?:差异|配置|方案|智能体)/u.test(q)){
      const answer=modelDifferences(p,c.policy);
      this.dialogue(user.id,q,answer,thread,'alignment');
      return {answer};
    }
    let intent=file?null:parseSchedule(q)?{kind:'briefing',text:q}:staffIntent(q)||localIntent(q),answer='',model=false,requested=false;
    if(!intent&&data.askModel){
      requested=true;
      check(this.gateway,'请先在「模型接入」配置可用的独立值班模型，问题未发送',409);
      const shared=c.policy.enabled&&c.policy.share;
      const gateway=this.gateway;
      // Legacy clients can only request analysis under the existing sharing policy.
      if(!shared||data.revision!==undefined||data.policyRevision!==undefined){
        check(data.policyRevision===c.revision&&data.revision===this.models.revision,
          '请刷新值班助手，核对模型和共享范围后重新勾选',409);
      }
      check(!this.busy,'模型正在处理上一次请求，请稍后再试',429);
      const valid=()=>gateway===this.gateway&&c.revision===this.config().revision&&
        (p.sql('SELECT revision FROM duty_threads WHERE id=? AND owner=?').get(thread,user.id)?.revision??(thread==='main'?'initial':null))===topic.revision;
      const context=()=>{
        if(!shared)return {};
        const history=p.sql("SELECT question,answer FROM duty_dialog WHERE owner=? AND thread=? AND source<>'report' AND question NOT IN ('自动核验回执','操作回执') ORDER BY seq DESC LIMIT 4").all(user.id,thread).reverse();
        const notes=p.sql('SELECT note FROM duty_notes WHERE owner=? ORDER BY rowid DESC LIMIT 10').all(user.id).map(r=>r.note);
        return {history,notes};
      };
      const memory=context();
      const stream=data.generation?{owner:user.id,id:data.generation,controller:new AbortController(),preview:'',valid}:null;
      const options={stream,file,persona:personality(topic),valid};
      this.streaming=stream;
      this.busy=true;
      try{
        if(p.ha){
          await p.ha.commit();
          const current=authenticate();
          check(current?.id===user.id&&current.role==='admin'&&valid()&&hash(context())===hash(memory),'会话已变化',409);
        }
        const r=shared?await gateway({summary:this.summary(f),counts:f.counts,nodes:f.nodes.slice(0,50),
          permitted:c.policy.grants.filter(k=>k!=='auto.probe'),...memory,question:q},options):
          await gateway({question:q},{...options,questionOnly:true});
        answer=r.answer;intent=shared&&!file?r.intent:null;model=true;
      }catch{answer='值班模型暂时不可用，已保留本地检查。'+this.summary(f);}
      finally{this.busy=false;this.streaming=null;}
      const actor=authenticate();
      check(actor?.role==='admin'&&actor.id===user.id,'会话已失效',403);
      check(valid()&&hash(context())===hash(memory),'权限或会话已经变化，已放弃旧回复',409);
      if(stream?.controller.signal.aborted)return {stopped:true};
    }
    p.ensureIntake();
    return p.transaction(()=>{
      let plan,card=false;
      if(intent){
        try{plan=this.plan(user,intent,model);}
        catch(e){if(!model||!e.status)throw e;answer='模型提议超出已授权范围或缺少有效参数，未执行任何操作。';}
        if(plan)answer=(model?'模型建议 · ':'')+plan.description+'。请核对后确认，目前尚未执行。';
      }else if(!answer){
        const device=f.nodes.find(n=>q.split(/[^\w-]+/).includes(n.id));
        if(/权限|授权范围/.test(q))answer='授权范围 · '+(c.policy.scope.map(s=>s.id).join('、')||'暂无设备')+'。已勾选 · '+
          (c.policy.grants.map(k=>rights[k]).join('、')||'无')+'。';
        else if(/状态|汇报|情况|异常|巡检|简报|查看|检查|在线/.test(q)){answer=this.summary(f,device?.id);card=true;}
        else answer='未识别明确操作。可输入「查看值班情况」「暂停接单 mini-01」「授权助手调整并发」，也可从操作列表选择。';
      }
      if(plan)p.sql('INSERT INTO duty_thread_plans VALUES(?,?)').run(plan.id,thread);
      this.dialogue(user.id,q,answer,thread,requested?'analysis':card?'status':'local',file?.name);
      return {answer,model,plan};
    });
  }
}
