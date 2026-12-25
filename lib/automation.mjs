import {randomUUID} from 'node:crypto';
import {check,validId} from './pool.mjs';
import {digest,text,title} from './studio-plan.mjs';
import {binding} from './studio-resources.mjs';
import {normalizeCalendar,nextSlots} from './calendar.mjs';
import {containsSensitiveText} from './templates.mjs';

const kinds={clock:'日历定时',cpu:'CPU 使用率',memory:'内存使用率',offline:'设备离线',queue:'排队任务',
  'job.failed':'我的任务失败','job.review':'我的任务待核查','job.succeeded':'我的任务完成',
  'flow.done':'画布流程完成','flow.failed':'画布流程失败'};
const metric=k=>['cpu','memory','offline','queue'].includes(k);
const integer=(n,min,max)=>Number.isSafeInteger(n)&&n>=min&&n<=max;
const exact=(d,fields)=>check(d&&typeof d==='object'&&!Array.isArray(d)&&Object.keys(d).length===fields.length&&
  fields.every(k=>Object.hasOwn(d,k)),'请检查规则字段，不接受额外参数');
const stale='规则或预览内容已变化，请刷新后重新核对';
const parse=r=>({...r,config:JSON.parse(r.config),sample:JSON.parse(r.sample)});
const validActor=(p,u,scope)=>u&&['admin','operator'].includes(u.role)&&p.access.active(u.id)&&p.studio.scope(u)===scope;
const timeout=600000;
const bodyFor=(spec,event)=>spec.body.replace(/\{\{(event|time|subject|value)\}\}/g,(_,name)=>({
  event:kinds[spec.kind],time:new Date(event.at).toISOString(),subject:event.source||'调度端',value:String(event.value)
})[name]);

// Enqueue matching transitions in the same transaction as the source result.
// Only IDs and status enter the queue. Never forward job inputs or outputs.
const schema=`CREATE TABLE IF NOT EXISTS automation_rules(
  id TEXT PRIMARY KEY,owner TEXT,scope TEXT,name TEXT,kind TEXT,source TEXT,guard TEXT,config TEXT,status TEXT,
  revision INTEGER,used INTEGER,nextAt INTEGER,lastAt INTEGER,sample TEXT,updated INTEGER,note TEXT);
CREATE INDEX IF NOT EXISTS automation_owner ON automation_rules(owner,scope,status);
CREATE INDEX IF NOT EXISTS automation_watch ON automation_rules(kind,status,owner);
CREATE INDEX IF NOT EXISTS automation_due ON automation_rules(status,nextAt);
CREATE TABLE IF NOT EXISTS automation_events(
  seq INTEGER PRIMARY KEY AUTOINCREMENT,rule TEXT,source TEXT,at INTEGER,value TEXT);
CREATE INDEX IF NOT EXISTS automation_pending ON automation_events(rule,seq);
CREATE TABLE IF NOT EXISTS automation_history(
  seq INTEGER PRIMARY KEY AUTOINCREMENT,rule TEXT,revision INTEGER,at INTEGER,kind TEXT,subject TEXT,value TEXT,
  outcome TEXT,reason TEXT,run TEXT,seen INTEGER,occurred INTEGER);
CREATE INDEX IF NOT EXISTS automation_by_rule ON automation_history(rule,seq);
CREATE TABLE IF NOT EXISTS automation_origins(run TEXT PRIMARY KEY,rule TEXT,path TEXT);
CREATE INDEX IF NOT EXISTS automation_issued ON automation_origins(rule);
CREATE TABLE IF NOT EXISTS automation_writes(owner TEXT,scope TEXT,request TEXT,hash TEXT,result TEXT,PRIMARY KEY(owner,scope,request));
CREATE TRIGGER IF NOT EXISTS automation_backlog AFTER INSERT ON automation_events
  WHEN EXISTS(SELECT 1 FROM automation_events WHERE rule=NEW.rule LIMIT 1 OFFSET 256)
  BEGIN
    INSERT INTO automation_history(rule,revision,at,kind,subject,value,outcome,reason,run,seen,occurred)
      SELECT id,revision,NEW.at,kind,NEW.source,NEW.value,'error','待处理事件超过 256 条，已停止并清空该规则的积压事件，请核对后再启用。','',0,NEW.at
      FROM automation_rules WHERE id=NEW.rule;
    DELETE FROM automation_history WHERE rule=NEW.rule AND seq<=
      (SELECT seq FROM automation_history WHERE rule=NEW.rule ORDER BY seq DESC LIMIT 1 OFFSET 200);
    UPDATE automation_rules SET status='review',revision=revision+1,note='事件积压，请查看记录',updated=NEW.at WHERE id=NEW.rule;
    DELETE FROM automation_events WHERE rule=NEW.rule;
  END;
CREATE TRIGGER IF NOT EXISTS automation_job AFTER UPDATE OF status ON jobs
  WHEN NEW.status<>OLD.status AND NEW.status IN ('succeeded','failed','review')
  AND EXISTS(SELECT 1 FROM automation_rules WHERE kind='job.'||NEW.status AND status='enabled')
  BEGIN
    INSERT INTO automation_events(rule,source,at,value)
      SELECT a.id,NEW.id,NEW.updatedAt,NEW.status FROM automation_rules a JOIN grants g ON g.job=NEW.id AND g.owner='user:'||a.owner
      WHERE a.kind='job.'||NEW.status AND a.status='enabled' AND (a.source='' OR a.source=(CASE WHEN EXISTS(SELECT 1 FROM routing WHERE job=NEW.id) THEN 'role:' ELSE 'agent:' END)||NEW.agent)
      AND (EXISTS(SELECT 1 FROM job_inputs WHERE job=NEW.id) OR EXISTS(SELECT 1 FROM schedule_runs WHERE jobId=NEW.id))
      AND NOT EXISTS(SELECT 1 FROM market_jobs WHERE jobId=NEW.id)
      AND NOT EXISTS(SELECT 1 FROM studio_jobs WHERE jobId=NEW.id)
      AND NOT EXISTS(SELECT 1 FROM chat_answers WHERE job=NEW.id)
      AND NOT EXISTS(SELECT 1 FROM workflow_jobs WHERE jobId=NEW.id)
      AND NOT EXISTS(SELECT 1 FROM trial_items WHERE jobId=NEW.id);
  END;
CREATE TRIGGER IF NOT EXISTS automation_flow AFTER UPDATE OF status ON studio_runs
  WHEN NEW.status<>OLD.status AND NEW.status IN ('failed','done') AND NEW.parent='' AND NEW.single=''
  BEGIN
    INSERT INTO automation_events(rule,source,at,value)
      SELECT a.id,NEW.id,NEW.updated,NEW.status FROM automation_rules a JOIN studio_versions v
        ON a.owner=v.owner AND a.scope=v.scope AND a.source=v.flow
      WHERE v.id=NEW.versionId AND a.kind='flow.'||NEW.status AND a.status='enabled';
  END;`;

export class Automation {
  constructor(p){
    this.p=p;
    // Existing controllers retain the previous trigger with IF NOT EXISTS.
    const old=p.sql("SELECT sql FROM sqlite_schema WHERE type='trigger' AND name='automation_job'").get();
    if(old&&!old.sql.includes('market_jobs'))p.transaction(()=>{
      p.db.exec('DROP TRIGGER automation_job');
      p.db.exec(schema);
    });
    else p.db.exec(schema);
    p.automation=this;
  }
  choices(u){
    const p=this.p;
    const flows=p.sql(`SELECT id,flow,name,version FROM studio_versions WHERE owner=? AND scope=? ORDER BY created DESC,rowid DESC`)
      .all(u.id,p.studio.scope(u));
    const nodes=p.nodes({readOnly:true}).filter(n=>!n.mock&&p.enabled.has(n.id)&&n.machine?.fingerprint&&!n.setupPending)
      .map(n=>({id:n.id,name:n.name||n.id,online:n.online,agents:n.agents,roles:[...new Set(n.machine.agents.flatMap(x=>x.policy?.roles||[]))]}));
    return {flows,nodes,kinds};
  }
  rule(u,id){
    const row=validId(id)&&this.p.sql('SELECT * FROM automation_rules WHERE id=? AND owner=? AND scope=?')
      .get(id,u.id,this.p.studio.scope(u));
    check(row,'未找到个人规则',404);
    return parse(row);
  }
  list(u,d){
    const p=this.p,scope=p.studio.scope(u);
    const rules=p.sql(`SELECT a.*,(SELECT count(*) FROM automation_history h WHERE h.rule=a.id AND seen=0) unread,
       (SELECT count(*) FROM automation_events e WHERE e.rule=a.id) pending
       FROM automation_rules a WHERE owner=? AND scope=? AND status<>'archived' ORDER BY updated DESC,rowid DESC`)
      .all(u.id,scope).map(row=>{
        const {guard,scope,owner,...r}=parse(row);
        return r;
      });
    const plans=p.sql(`SELECT id,name,status,nextAt FROM schedules WHERE owner=? AND status<>'archived'
      ORDER BY nextAt IS NULL,nextAt`).all(u.id);
    return {rules,plans,...(d.refresh?{}:this.choices(u))};
  }
  history(u,d){
    const p=this.p;
    if(d.id)this.rule(u,d.id);
    check(!d.before||integer(d.before,1,Number.MAX_SAFE_INTEGER),'无效的记录位置');
    const rows=p.sql(`SELECT h.*,a.name,r.status runStatus FROM automation_history h JOIN automation_rules a ON h.rule=a.id
      LEFT JOIN studio_runs r ON r.id=h.run WHERE a.owner=? AND a.scope=? AND (?='' OR h.rule=?) AND h.seq<?
      ORDER BY h.seq DESC LIMIT 31`).all(u.id,p.studio.scope(u),d.id||'',d.id||'',d.before||Number.MAX_SAFE_INTEGER);
    return {items:rows.slice(0,30),more:rows.length>30};
  }
  sample(c,nodes){
    if(c.kind==='queue'){
      const value=this.p.sql("SELECT count(*) n FROM jobs WHERE status='queued'").get().n;
      return {value,hit:value>=c.threshold,guard:''};
    }
    const n=nodes.find(x=>x.id===c.source&&this.p.enabled.has(x.id)&&!x.mock&&x.machine?.fingerprint&&!x.setupPending);
    check(n,'设备已移除或身份暂不可用，请重新核对',409);
    const guard=digest([n.id,n.machine.fingerprint,n.department]);
    if(c.kind==='offline')return {guard,value:n.online?'在线':'离线',hit:!n.online};
    const value=n.online?n[c.kind]:null;
    return {guard,value,hit:Number.isFinite(value)&&value>=c.threshold};
  }
  inspect(u,c){
    exact(c,['name','kind','source','threshold','hold','calendar','cooldown','limit','version','body']);
    check(title(c.name)&&!containsSensitiveText(c.name)&&typeof c.kind==='string'&&Object.hasOwn(kinds,c.kind),'请核对名称和触发类型');
    check(text(c.body,4000)&&c.body.trim()&&!containsSensitiveText(c.body)&&!/\{\{|\}\}/.test(
      c.body.replace(/\{\{(event|time|subject|value)\}\}/g,'')),'请检查消息、变量或敏感信息，最多 4000 字');
    check(integer(c.limit,1,10000)&&integer(c.cooldown,0,10080),'总次数为 1 至 10000，冷却时间为 0 至 10080 分钟');
    const p=this.p,kind=c.kind,now=p.clock();
    let slots=[],reading=null,guard='',action=null;
    if(kind==='clock'){
      const calendar=normalizeCalendar(c.calendar);
      slots=nextSlots(calendar,now,Math.min(3,c.limit));
    }else check(c.calendar===null,'请清除无关的日历设置');
    if(metric(kind)){
      check(integer(c.hold,0,1440),'持续时间为 0 至 1440 分钟');
      check(kind==='offline'?c.threshold===0:integer(c.threshold,1,kind==='queue'?1000000:100),'请检查触发阈值');
      reading=this.sample(c,kind==='queue'?[]:p.nodes({readOnly:true}));
      guard=reading.guard;
    }else check(c.hold===0&&c.threshold===0,'请清除无关的指标设置');
    if(kind.startsWith('flow.')){
      check(validId(c.source)&&p.sql('SELECT 1 FROM studio_versions WHERE flow=? AND owner=? AND scope=?').get(c.source,u.id,p.studio.scope(u)),'请选择自己的来源流程');
    }else if(kind.startsWith('job.'))check(c.source===''||typeof c.source==='string'&&/^(agent|role):/.test(c.source)&&validId(c.source.split(':').slice(1).join(':')),'请选择智能体或岗位类型并核对 ID');
    else if(kind==='clock'||kind==='queue')check(c.source==='','此条件不需要来源');
    if(c.version!==''){
      const v=p.studio.version(u,c.version);
      check(v.flow!==c.source,'不能用流程结果再次启动同一个流程');
      const steps=[];
      const visit=(n,depth=0)=>{
        binding(p.studio,u,n);
        steps.push({name:n.name,type:n.type,depth});
        if(['loop','subflow'].includes(n.type)){
          check(!depth,'子流程层级过深');
          p.studio.version(u,n.target).nodes.forEach(child=>visit(child,1));
        }
      };
      v.nodes.forEach(n=>visit(n));
      action={name:v.name,version:v.version,steps};
    }
    return {action,slots,reading,guard};
  }
  preview(u,d){
    exact(d,['id','revision','config']);
    const old=d.id===''?null:this.rule(u,d.id);
    check((old?.revision||0)===d.revision&&(!old||['paused','review','finished'].includes(old.status)),stale,409);
    const c=d.config,{slots,action,reading,guard}=this.inspect(u,c);
    check(c.limit>(old?.used||0),'总次数必须大于已执行次数');
    const confirmation=digest([u.id,this.p.studio.scope(u),d,slots[0]||null,guard,action]);
    const sample=bodyFor(c,{at:slots[0]||this.p.clock(),source:slots.length?'日历':reading?c.source||'调度端':'示例编号',value:c.calendar?.time??reading?.value??c.kind.split('.')[1]??'无数据'});
    return {confirmation,slots:slots.slice(0,c.limit-(old?.used||0)),action,reading:reading&&{value:reading.value,hit:reading.hit},sample,remaining:c.limit-(old?.used||0)};
  }
  handle(u,op,d,key){
    const p=this.p,scope=p.studio.scope(u);
    check(!p.demo&&validActor(p,p.access.identity(u.id),scope),'请使用有效的管理员或运维账号',403);
    check(d&&typeof d==='object'&&!Array.isArray(d),'自动化请求格式错误');
    if(op==='list')return this.list(u,d);
    if(op==='history')return this.history(u,d);
    if(op==='preview')return this.preview(u,d);
    check(validId(key),'请提供独立请求号');
    p.ensureIntake();
    return p.transaction(()=>{
      const args=[u.id,scope,key],hash=digest([op,d]);
      const prev=p.sql('SELECT hash,result FROM automation_writes WHERE owner=? AND scope=? AND request=?').get(...args);
      if(prev){
        check(prev.hash===hash,'请求号已用于其他操作',409);
        return JSON.parse(prev.result);
      }
      const result=this.change(u,op,d);
      p.sql('INSERT INTO automation_writes VALUES(?,?,?,?,?)').run(...args,hash,JSON.stringify(result));
      p.access.audit(u,'automation/'+op,result.id);
      return result;
    });
  }
  change(u,op,d){
    const p=this.p,now=p.clock(),scope=p.studio.scope(u);
    if(op==='save'){
      const {confirmation,enable,...spec}=d;
      const {slots,confirmation:expected}=this.preview(u,spec);
      check(typeof enable==='boolean'&&confirmation===expected,stale,409);
      const c=spec.config,id=spec.id||randomUUID(),revision=spec.revision+1;
      const old=spec.id?this.rule(u,id):null;
      const guard=metric(c.kind)&&c.kind!=='queue'?this.sample(c,p.nodes({readOnly:true})).guard:'';
      if(!old)check(p.sql("SELECT count(*) n FROM automation_rules WHERE owner=? AND status<>'archived'").get(u.id).n<50,'每人最多保留 50 条未归档规则');
      check(!p.sql("SELECT 1 FROM automation_rules WHERE owner=? AND scope=? AND name=? AND id<>? AND status<>'archived'")
        .get(u.id,scope,c.name.trim(),id),'请使用不重复的规则名称',409);
      const due=enable?(slots[0]??(metric(c.kind)?now:null)):null;
      p.sql(`INSERT INTO automation_rules VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET name=excluded.name,kind=excluded.kind,source=excluded.source,guard=excluded.guard,
        config=excluded.config,status=excluded.status,revision=excluded.revision,nextAt=excluded.nextAt,
        sample=excluded.sample,updated=excluded.updated,note=''`).run(id,u.id,scope,c.name.trim(),c.kind,c.source,guard,
          JSON.stringify(c),enable?'enabled':'paused',revision,0,due,null,'{}',now,'');
      return {id,revision};
    }
    if(op==='seen'){
      exact(d,['seq']);
      const row=integer(d.seq,1,Number.MAX_SAFE_INTEGER)&&p.sql('SELECT rule FROM automation_history WHERE seq=?').get(d.seq);
      check(row,'没有这条记录',404);
      this.rule(u,row.rule);
      p.sql('UPDATE automation_history SET seen=1 WHERE seq=?').run(d.seq);
      return {id:row.rule};
    }
    exact(d,['id','revision']);
    const r=this.rule(u,d.id);
    check(r.revision===d.revision&&r.status!=='archived',stale,409);
    check(op==='pause'?r.status==='enabled':op==='archive'&&r.status!=='enabled','请先暂停后归档');
    this.stop(r,op==='pause'?'paused':'archived',op==='pause'?'已手动暂停':'已归档');
    return {id:r.id,revision:r.revision+1};
  }
  stop(r,status,note){
    const p=this.p;
    const removed=p.sql('DELETE FROM automation_events WHERE rule=?').run(r.id).changes;
    if(removed)note+='，已停止 '+removed+' 条待处理事件';
    p.sql('UPDATE automation_rules SET status=?,nextAt=NULL,note=?,updated=?,revision=revision+1 WHERE id=?')
      .run(status,note,p.clock(),r.id);
  }
  record(r,event,outcome,reason,run=''){
    const p=this.p;
    p.sql(`INSERT INTO automation_history(rule,revision,at,kind,subject,value,outcome,reason,run,seen,occurred)
      VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(r.id,r.revision,p.clock(),r.kind,event.source,String(event.value??''),outcome,reason,run,
        +!['message','error'].includes(outcome),event.at);
    // Keep history bounded. Workflow records and the audit log have their own lifetimes.
    p.sql(`DELETE FROM automation_history WHERE rule=? AND seq<=
      (SELECT seq FROM automation_history WHERE rule=? ORDER BY seq DESC LIMIT 1 OFFSET 200)`).run(r.id,r.id);
    p.sql('UPDATE automation_rules SET updated=?,note=? WHERE id=?').run(p.clock(),outcome==='message'?'已生成站内消息':reason,r.id);
  }
  fire(r,u,e){
    const p=this.p,c=r.config,now=p.clock();
    const skip=reason=>this.record(r,e,'skipped',reason);
    if(e.at>now||now-e.at>timeout)return skip('已超出 10 分钟触发窗口');
    if(r.lastAt!==null&&now-r.lastAt<c.cooldown*60000)return skip('仍在冷却期');
    const path=r.kind.startsWith('flow.')?JSON.parse(p.sql('SELECT path FROM automation_origins WHERE run=?').get(e.source)?.path||'[]'):[];
    if(path.includes(r.id)||path.length>=6)return skip('已阻止重复规则或过深的流程联动');
    const input=bodyFor(c,e);
    if(c.version){
      if(p.sql(`SELECT 1 FROM automation_origins a JOIN studio_runs s ON a.run=s.id
          WHERE a.rule=? AND s.status IN ('active','failed') LIMIT 1`).get(r.id))return skip('上次流程尚在执行或需人工处理');
      const v=p.studio.version(u,c.version);
      const {id}=p.studio.start(u,v,input);
      p.sql('INSERT INTO automation_origins VALUES(?,?,?)').run(id,r.id,JSON.stringify([...path,r.id]));
      this.record(r,e,'started','已启动 '+v.name+' · v'+v.version,id);
    }else this.record(r,e,'message',input);
    p.sql('UPDATE automation_rules SET lastAt=?,used=used+1 WHERE id=?').run(now,r.id);
    if(r.used+1>=c.limit)this.stop(r,'finished','已达到执行次数');
  }
  advance(r,event,nodes){
    const p=this.p,c=r.config,now=p.clock(),u=p.access.identity(r.owner);
    check(validActor(p,u,r.scope),'规则创建人授权已变更',403);
    if(event){
      check(p.sql('DELETE FROM automation_events WHERE seq=?').run(event.seq).changes===1,'触发事件已变化',409);
      return this.fire(r,u,event);
    }
    if(c.kind==='clock'){
      let at=r.nextAt;
      // A stale cursor can predate a different slot still within the inclusive grace window.
      if(now-at>timeout){
        const [recent]=nextSlots(c.calendar,now-timeout-1,1);
        if(recent<=now)at=recent;
      }
      const [next]=nextSlots(c.calendar,now,1);
      p.sql('UPDATE automation_rules SET nextAt=? WHERE id=?').run(next,r.id);
      return this.fire(r,u,{source:'日历',value:c.calendar.time,at});
    }
    const {value,hit,guard}=this.sample(c,nodes);
    check(guard===r.guard,'设备身份或所属部门变化，请核对后重新启用',409);
    const last=r.sample;
    const gap=!Number.isFinite(last.at)||now-last.at>30000||last.at>now;
    // Unknown readings interrupt the hold, but cannot prove recovery.
    const since=hit?(!gap&&last.hit?last.since:now):null;
    const fire=hit&&!last.latched&&now-since>=c.hold*60000;
    const latched=fire||!!(last.latched&&(hit||value===null));
    p.sql('UPDATE automation_rules SET nextAt=?,sample=? WHERE id=?')
      .run(now+10000,JSON.stringify({at:now,value,hit,since,latched}),r.id);
    if(fire)this.fire(r,u,{source:c.source||'调度端',value,at:now});
  }
  tick(){
    const p=this.p;
    if(p.demo||p.storageIncident||p.ha?.transfer)return;
    const now=p.clock();
    const due=p.sql("SELECT id FROM automation_rules WHERE status='enabled' AND nextAt<=? ORDER BY nextAt,id LIMIT 32").all(now);
    const queue=p.sql('SELECT * FROM automation_events ORDER BY seq LIMIT 32').all();
    if(!due.length&&!queue.length)return;
    p.ensureIntake();
    let nodes;
    for(const task of [...due,...queue]){
      const id=task.rule||task.id;
      try{
        p.transaction(()=>{
          const row=p.sql("SELECT * FROM automation_rules WHERE id=? AND status='enabled'").get(id);
          if(!row)return;
          const r=parse(row);
          if(metric(r.kind)&&r.kind!=='queue')nodes??=p.nodes({readOnly:true});
          this.advance(r,task.rule?task:null,nodes);
        });
      }catch(e){
        if(!e.status||p.storageIncident)throw e;
        p.transaction(()=>{
          const row=p.sql("SELECT * FROM automation_rules WHERE id=? AND status='enabled'").get(id);
          if(!row)return;
          this.record(row,task.rule?task:{at:now,source:row.source},'error',e.message.slice(0,240));
          this.stop(row,'review','执行受阻，请查看记录');
        });
      }
    }
  }
}
