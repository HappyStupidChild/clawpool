import {randomUUID} from 'node:crypto';
import {check} from './pool.mjs';
import {digest} from './studio-plan.mjs';
import {containsSensitiveText} from './templates.mjs';
import {changeFollows,followList} from './follows.mjs';
import {outageFeed} from './outage-notices.mjs';
import {exact,interval,maxAge,NoticeDelivery,token,version} from './notice-delivery.mjs';

const day=86400000;
const scope=u=>JSON.stringify([u.role,u.department||'']);
const allowed=u=>!!u&&['employee','admin','operator'].includes(u.role);
const own=u=>[u.id,scope(u)];
const conflict='消息或权限已变化，请刷新后重新核对';
const categories=u=>u.role==='employee'?['reminder','later']:['reminder','later','automation','studio'];
const checkTime=(at,now)=>check(Number.isSafeInteger(at)&&at>now&&at<=now+366*day,'请选择未来 366 天内的时间');
const jobStates={queued:'排队中',running:'执行中',review:'待核查',succeeded:'已完成',cancelled:'已取消',failed:'失败'};
const opStates={pending:'待审批',failed:'执行失败',review:'待核查',rejected:'已驳回',done:'已完成',cancelled:'已取消'};
const eligible=(p,u)=>allowed(u)&&p.access.active(u.id);
const schema=`CREATE TABLE IF NOT EXISTS message_marks(
  owner TEXT,scope TEXT,item TEXT,stamp TEXT,seen INTEGER,untilAt INTEGER,revision TEXT,updated INTEGER,
  PRIMARY KEY(owner,scope,item));
CREATE TABLE IF NOT EXISTS personal_reminders(
  id TEXT PRIMARY KEY,owner TEXT,scope TEXT,title TEXT,due INTEGER,revision TEXT);
CREATE INDEX IF NOT EXISTS reminders_personal ON personal_reminders(owner,scope,due);
CREATE TABLE IF NOT EXISTS message_requests(
  owner TEXT,scope TEXT,request TEXT,hash TEXT,result TEXT,created INTEGER,PRIMARY KEY(owner,scope,request));
CREATE TABLE IF NOT EXISTS message_notices(
  owner TEXT PRIMARY KEY,scope TEXT,binding TEXT,revision TEXT,choices TEXT,enabledAt INTEGER,testAt INTEGER,testAfter INTEGER,
  nextAt INTEGER,lastAt INTEGER,lastStatus TEXT,lastKind TEXT,attempt TEXT);
CREATE TABLE IF NOT EXISTS message_deliveries(
  owner TEXT,identity TEXT,at INTEGER,PRIMARY KEY(owner,identity));
CREATE INDEX IF NOT EXISTS message_request_age ON message_requests(owner,created);
CREATE INDEX IF NOT EXISTS message_mark_age ON message_marks(owner,scope,updated);
CREATE INDEX IF NOT EXISTS studio_message_feed ON studio_messages(owner,scope,seen,at DESC);
CREATE INDEX IF NOT EXISTS message_due ON message_notices(nextAt);
CREATE INDEX IF NOT EXISTS message_operations ON operations(status,updatedAt);
CREATE INDEX IF NOT EXISTS message_operations_owner ON operations(actor,updatedAt);`;

// Read only routing metadata. The originating view remains the authority for
// detailed content and every approval. An acknowledgement cannot advance work.
function sources(p,u,now){
  const rows=[],admin=u.role==='admin',staff=u.role!=='employee',args=own(u);
  const put=(type,id,rev,at,title,detail,route,action=false,seen=false,channel='',native=false)=>{
    const item=type+':'+id;
    rows.push({item,type,id,stamp:digest([item,rev]),at,title,detail,route,action,seen,channel,native});
  };
  for(const r of p.sql('SELECT * FROM personal_reminders WHERE owner=? AND scope=? ORDER BY due').all(...args))
    put('reminder',r.id,r.revision,r.due,r.title,'个人提醒',null,true,false,'reminder');
  for(const j of followList(p,u).items){
    const attention=!j.resolved&&(['failed','review'].includes(j.status)||!!j.outputWarning);
    put('follow',j.id,j.revision,j.updatedAt,j.title||((j.byRole?'岗位':'智能体')+' · '+j.agent),
      '关注的任务 · '+(j.outputWarning?'结果需核对':jobStates[j.status])+(j.resolved?' · 已核查':''),
      {kind:'job',id:j.id},attention,!j.unread,'',true);
  }
  for(const s of p.sql("SELECT id,name,revision,createdAt FROM schedules WHERE owner=? AND status='review'").all(u.id))
    put('schedule',s.id,s.revision,s.createdAt,s.name,'定时派单需要核对 · 时间为计划创建时间',{kind:'schedule',id:s.id},true);
  if(p.businessApps){
    const names={done:'已完成',failed:'执行失败',stopped:'已停止',approval:'等待管理员审批'};
    for(const r of p.sql(`SELECT r.id,r.status,r.revision,r.updated,v.name FROM market_runs r
      JOIN market_versions v ON v.app=r.app AND v.version=r.version WHERE r.owner=? AND r.scope=? AND r.status!='active'
      ORDER BY r.updated DESC LIMIT 100`).all(...args))
      if(!admin||r.status!=='approval')put('marketplace',r.id,r.revision,r.updated,r.name,names[r.status],{kind:'marketplace',id:r.id},r.status==='failed');
    if(admin)for(const r of p.sql(`SELECT r.id,r.revision,r.updated,v.name FROM market_runs r
      JOIN market_versions v ON v.app=r.app AND v.version=r.version WHERE r.status='approval' ORDER BY r.updated DESC`).all())
      put('approval','market-'+r.id,r.revision,r.updated,r.name,'企业应用待审批',{kind:'marketplace',id:r.id},true);
    for(const r of p.sql(`SELECT m.seq,m.run,m.step,m.at,v.name FROM market_notes m JOIN market_runs r ON r.id=m.run
      JOIN market_versions v ON v.app=r.app AND v.version=r.version WHERE m.owner=? AND m.scope=? ORDER BY m.seq DESC LIMIT 100`).all(...args))
      put('marketplace','step-'+r.seq,r.at,r.at,r.name,'应用流程通知 · '+r.step,{kind:'marketplace',id:r.run});
  }
  if(!staff)return rows;
  for(const r of p.sql(`SELECT h.seq,h.at,h.outcome,h.reason,h.seen,a.name,a.id rule,a.status,a.revision=h.revision+1 latest FROM automation_history h
      JOIN automation_rules a ON a.id=h.rule WHERE a.owner=? AND a.scope=? AND h.outcome IN ('message','error')
      ORDER BY h.seen,h.seq DESC LIMIT 200`).all(...args))
    put('automation',r.seq,r.at,r.at,r.name,r.reason.slice(0,240),{kind:'automation',id:r.rule,seq:r.seq},r.outcome==='error'&&r.status==='review'&&!!r.latest,!!r.seen,'automation',true);
  for(const r of p.sql(`SELECT m.id,m.at,m.seen,m.run,m.step,v.name FROM studio_messages m JOIN studio_runs r ON m.run=r.id
      JOIN studio_versions v ON v.id=r.versionId WHERE m.owner=? AND m.scope=? AND v.owner=m.owner AND v.scope=m.scope
      ORDER BY m.seen,m.at DESC,m.rowid DESC LIMIT 200`).all(...args))
    put('studio',r.id,r.at,r.at,r.name,'画布节点通知 · '+r.step,{kind:'studio',id:r.run},false,!!r.seen,'studio',true);
  for(const r of p.sql(`SELECT r.id,coalesce(json_extract(x.value,'$.ended'),json_extract(x.value,'$.started'),r.updated) at,
      v.name,x.key step,json_extract(x.value,'$.status') state,json_array_length(x.value,'$.history') retries
      FROM studio_runs r JOIN studio_versions v ON v.id=r.versionId JOIN json_each(r.states) x
      WHERE v.owner=? AND v.scope=? AND r.status IN ('active','failed')
      AND json_extract(x.value,'$.status') IN ('approval','failed') ORDER BY at DESC,r.rowid DESC,x.key LIMIT 200`).all(...args)){
    const approval=r.state==='approval';
    // An acknowledgement belongs to one attempt, independent of other branches.
    put(approval?'approval':'studio',r.id+'/'+r.step,r.retries?[r.state,r.retries]:r.state,r.at,r.name,
      (approval?'画布审批':'节点失败')+' · '+r.step,{kind:'studio',id:r.id},true,false,'studio');
  }
  if(admin)for(const r of p.sql(`SELECT g.flow,g.revision,g.readyAt,g.step,w.updatedAt,w.name FROM workflow_gates g
    JOIN workflows w ON w.id=g.flow WHERE g.state='waiting' AND w.status='review' ORDER BY w.updatedAt DESC LIMIT 200`).all())
    put('approval',r.flow,r.revision,r.updatedAt,r.name,'工作流审批 · 步骤 '+r.step+(r.readyAt>now?' · 等待审批时间':''),
      {kind:'workflows',id:r.flow},true);
  for(const r of p.sql(`SELECT o.id,o.kind,o.actor,o.status,o.updatedAt,o.node,m.batchId FROM operations o
    LEFT JOIN operation_members m ON m.operation=o.id WHERE
    (o.actor=? AND o.status IN ('failed','rejected','done','cancelled','review')) OR
    (? AND o.status IN ('pending','review')) ORDER BY o.status IN ('pending','review') DESC,o.updatedAt DESC LIMIT 200`).all(u.id,+admin)){
    const approval=r.status==='pending'&&r.actor!==u.id;
    put(approval?'approval':'operation',r.id,[r.status,r.updatedAt],r.updatedAt,r.node+' · '+opStates[r.status],
      '运维操作 · '+r.kind+' · '+r.actor,{kind:'commands',id:r.id,node:r.node,batch:r.batchId},
      approval||r.status==='review');
  }
  for(const r of p.sql(`SELECT t.id,t.name,t.revision,w.status,w.updatedAt FROM team_projects t JOIN workflows w ON w.id=t.flow
    WHERE t.owner=? AND t.accepted=0 AND w.status IN ('succeeded','review','failed') ORDER BY w.updatedAt DESC LIMIT 100`).all(u.id))
    put('team',r.id,[r.revision,r.status],r.updatedAt,r.name,r.status==='succeeded'?'团队项目待验收':'团队项目需要核对',
      {kind:'teams',id:r.id},true);
  for(const r of outageFeed(p,now))
    put('outage',r.seq,r.recoveredAt,r.recoveredAt||r.detectedAt,r.node,r.recoveredAt?'心跳已恢复':'持续离线，请核对设备',
      {kind:'nodes',id:r.node},!r.recoveredAt);
  if(admin){
    const c=p.duty.config();
    if(c.policy.enabled)for(const r of p.sql("SELECT * FROM duty_incidents WHERE stage='open' AND hits>=? ORDER BY last DESC LIMIT 100").all(c.policy.threshold))
      put('duty',r.id,r.first,r.first,r.scope||'调度端','值班助手 · 事件待接管',{kind:'oncall'},true);
    for(const r of p.sql('SELECT date,at,zone FROM duty_reports WHERE owner=? ORDER BY at DESC LIMIT 30').all(u.id))
      put('duty',r.date+'/'+r.zone,r.at,r.at,'值班日报 · '+r.date,'按 '+r.zone+' 汇总',{kind:'oncall'});
  }
  return rows;
}

export class Messages{
  constructor(p,transport){
    this.p=p;
    p.db.exec(schema);
    this.delivery=new NoticeDelivery(p,transport,'message_notices');
    this.delivery.reconcile(allowed);
    // Changing department or role must never reactivate a previous channel.
    for(const r of p.sql('SELECT owner,scope FROM message_notices').all()){
      const u=p.access.identity(r.owner);
      if(!u||r.scope!==scope(u))p.sql('DELETE FROM message_notices WHERE owner=?').run(r.owner);
    }
    this.badges=new Map();
    p.messages=this;
  }
  actor(u){
    const p=this.p,current=p.access.identity(u?.id);
    check(!p.demo&&eligible(p,current)&&scope(current)===scope(u),'当前身份不能查看个人消息',403);
    return current;
  }
  project(u,now){
    const p=this.p;
    const marks=new Map(p.sql('SELECT * FROM message_marks WHERE owner=? AND scope=?').all(...own(u)).map(x=>[x.item,x]));
    return sources(p,u,now).map(x=>{
      const m=marks.get(x.item),mark=m?.stamp===x.stamp?m:null;
      const due=mark?.untilAt??x.at,later=mark?.untilAt!=null;
      const future=due>now&&(later||x.type==='reminder');
      const seen=later?!!mark.seen:x.native?x.seen:!!mark?.seen;
      return {...x,seen,at:due,original:x.at,later,future,
        channel:later?'later':x.channel,delivery:digest([x.stamp,mark?.untilAt||0]),
        revision:digest([x.stamp,mark?.revision||'',seen,future])};
    }).sort((a,b)=>a.future!==b.future?a.future-b.future:a.future?a.at-b.at:b.at-a.at||a.item.localeCompare(b.item));
  }
  summary(u,items,now){
    const active=items.filter(x=>!x.future),fresh=active.filter(x=>!x.seen);
    const result={total:active.length,unread:fresh.length,action:active.filter(x=>x.action).length,
      future:items.length-active.length,recent:fresh[0]?.delivery||'',at:fresh[0]?.at||0};
    if(this.badges.size>=512)this.badges.clear();
    this.badges.set(u.id,{scope:scope(u),result,now});
    return result;
  }
  badge(u){
    const now=this.p.clock(),prev=this.badges.get(u.id);
    if(prev&&prev.scope===scope(u)&&prev.now<=now&&now-prev.now<15000)return prev.result;
    return this.summary(u,this.project(u,now),now);
  }
  list(u,d){
    const p=this.p,now=p.clock(),items=this.project(u,now);
    const {page=1,tab='all',type='',q=''}=d;
    check(['all','unread','action','future'].includes(tab)&&Number.isSafeInteger(page)&&page>0&&page<=10000&&
      typeof q==='string'&&q.length<=80&&typeof type==='string'&&type.length<=30,'请检查消息筛选条件');
    const matches=items.filter(x=>(tab==='future'?x.future:!x.future&&(tab==='action'?x.action:tab!=='unread'||!x.seen))&&
      (!type||x.type===type)&&(x.title+' '+x.detail).toLowerCase().includes(q.trim().toLowerCase()));
    const pages=Math.max(1,Math.ceil(matches.length/20)),num=Math.min(page,pages);
    return {now,summary:this.summary(u,items,now),page:num,pages,count:matches.length,
      items:matches.slice((num-1)*20,num*20).map(({native,stamp,delivery,channel,...x})=>x)};
  }
  channel(u){
    const p=this.p,binding=this.delivery.binding(u.id);
    const r=p.sql('SELECT * FROM message_notices WHERE owner=? AND scope=? AND binding=?').get(...own(u),binding);
    return {available:!!binding,revision:binding?r?.revision||this.delivery.revision(u.id,binding):null,
      choices:r?JSON.parse(r.choices):[],options:categories(u),testAfter:r?.testAfter||0,now:p.clock(),
      last:r?.testAt!=null?{at:r.testAt,status:'queued',kind:'messageTest'}:
        r?.lastAt!=null?{at:r.lastAt,status:r.lastStatus,kind:r.lastKind}:null};
  }
  preferences(u,op,d){
    const p=this.p,c=this.channel(u),binding=this.delivery.binding(u.id),now=p.clock(),test=op==='test';
    exactOrFail(d,test?['revision']:['revision','choices']);
    check(c.available&&version(d.revision)&&d.revision===c.revision,'推送绑定或选择已变化，请重新核对',409);
    if(test)check(c.testAfter<=now&&c.last?.status!=='sending'&&c.last?.status!=='queued','请等待上次测试完成，间隔至少 60 秒',409);
    else check(Array.isArray(d.choices)&&new Set(d.choices).size===d.choices.length&&d.choices.every(x=>c.options.includes(x)),'请检查提醒类型');
    p.sql('DELETE FROM message_notices WHERE owner=? AND (scope<>? OR binding<>?)').run(...own(u),binding);
    p.sql(`INSERT OR IGNORE INTO message_notices(owner,scope,binding,choices,enabledAt,testAfter,nextAt) VALUES(?,?,?,'[]',?,0,?)`)
      .run(...own(u),binding,now,now);
    if(test)p.sql('UPDATE message_notices SET revision=?,testAt=?,testAfter=? WHERE owner=?').run(token(),now,now+interval,u.id);
    else{
      p.sql(`UPDATE message_notices SET choices=?,revision=?,enabledAt=?,testAt=NULL WHERE owner=?`)
        .run(JSON.stringify(d.choices),token(),now,u.id);
    }
    return {ok:true};
  }
  handle(user,op,d,key){
    const p=this.p,u=this.actor(user);
    check(d&&typeof d==='object'&&!Array.isArray(d),'无效的消息请求');
    if(op==='list'){
      check(Object.keys(d).every(k=>['tab','type','q','page'].includes(k)),'请检查消息筛选条件');
      return this.list(u,d);
    }
    if(op==='channel'){exactOrFail(d,[]);return this.channel(u);}
    check(typeof key==='string'&&/^[a-zA-Z0-9_-]{1,64}$/.test(key),'请提供独立请求号');
    p.ensureIntake();
    const result=p.transaction(()=>{
      const args=[...own(u),key],hash=digest([op,d]);
      const old=p.sql('SELECT hash,result FROM message_requests WHERE owner=? AND scope=? AND request=?').get(...args);
      if(old){
        check(old.hash===hash,'请求号已用于其他操作',409);
        return JSON.parse(old.result);
      }
      // Keep successful writes replayable across retries. Prune receipts
      // after 30 days, but preserve acknowledgements of visible older items.
      const cutoff=p.clock()-30*day;
      p.sql('DELETE FROM message_requests WHERE owner=? AND created<?').run(u.id,cutoff);
      if(p.sql('SELECT 1 FROM message_marks WHERE owner=? AND scope=? AND updated<? LIMIT 1').get(...own(u),cutoff)){
        const keep=sources(p,u,p.clock()).map(x=>x.item);
        p.sql(`DELETE FROM message_marks WHERE owner=? AND scope=? AND updated<? AND (untilAt IS NULL OR untilAt<?)
          AND item NOT IN (SELECT value FROM json_each(?))`).run(...own(u),cutoff,cutoff,JSON.stringify(keep));
      }
      const receipt=['test','settings'].includes(op)?this.preferences(u,op,d):this.change(u,op,d);
      p.sql('INSERT INTO message_requests VALUES(?,?,?,?,?,?)').run(...args,hash,JSON.stringify(receipt),p.clock());
      p.access.audit(u,'messages/'+op,receipt.id||String(receipt.count||''));
      return receipt;
    });
    this.badges.delete(u.id);
    return result;
  }
  change(u,op,d){
    const p=this.p,now=p.clock(),args=own(u);
    if(op==='remind'){
      exactOrFail(d,['title','at']);
      checkTime(d.at,now);
      check(typeof d.title==='string'&&d.title.trim()&&d.title.isWellFormed()&&d.title.length<=90&&
        !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(d.title)&&!containsSensitiveText(d.title),'请填写 1 至 90 字的单行提醒，不要包含凭据');
      check(p.sql('SELECT count(*) n FROM personal_reminders WHERE owner=? AND scope=?').get(...args).n<100,'最多保留 100 条个人提醒，请先完成或取消旧提醒');
      const id=randomUUID();
      p.sql('INSERT INTO personal_reminders VALUES(?,?,?,?,?,?)').run(id,...args,d.title.trim(),d.at,token());
      return {id};
    }
    const later=op==='later',finish=op==='finish',wake=op==='wake';
    check(later||finish||wake||op==='seen','未知的消息操作');
    exactOrFail(d,later?['items','at']:['items']);
    if(later)checkTime(d.at,now);
    check(Array.isArray(d.items)&&d.items.length>=1&&d.items.length<=(op==='seen'?20:1)&&
      new Set(d.items.map(x=>x?.item)).size===d.items.length,'请选择要操作的消息');
    const present=new Map(this.project(u,now).map(x=>[x.item,x]));
    const follow=[];
    for(const ref of d.items){
      exactOrFail(ref,['item','revision']);
      const x=present.get(ref.item);
      check(x&&ref.revision===x.revision,conflict,409);
      if(finish){
        check(x.type==='reminder','只能结束个人提醒');
        p.sql('DELETE FROM personal_reminders WHERE owner=? AND scope=? AND id=?').run(...args,x.id);
        p.sql('DELETE FROM message_marks WHERE owner=? AND scope=? AND item=?').run(...args,x.item);
        continue;
      }
      if(later&&x.type==='reminder'){
        p.sql('UPDATE personal_reminders SET due=?,revision=? WHERE id=?').run(d.at,token(),x.id);
        continue;
      }
      check(wake?x.later&&x.future:later||!x.future,conflict,409);
      if(x.native&&!x.seen){
        if(x.type==='follow'){
          const item=p.sql('SELECT revision FROM job_follows WHERE owner=? AND job=?').get(u.id,x.id);
          check(item,conflict,409);
          follow.push({id:x.id,revision:item.revision});
        }
        if(x.type==='automation')p.sql('UPDATE automation_history SET seen=1 WHERE seq=?').run(x.id);
        if(x.type==='studio')p.sql('UPDATE studio_messages SET seen=1 WHERE id=? AND owner=? AND scope=?').run(x.id,...args);
      }
      const until=later?d.at:wake?now:x.later?x.at:null;
      p.sql(`INSERT INTO message_marks VALUES(?,?,?,?,?,?,?,?)
        ON CONFLICT(owner,scope,item) DO UPDATE SET stamp=excluded.stamp,seen=excluded.seen,untilAt=excluded.untilAt,
        revision=excluded.revision,updated=excluded.updated`).run(...args,x.item,x.stamp,+(!later&&!wake),until,token(),now);
    }
    if(follow.length)changeFollows(p,u,{action:'seen',items:follow});
    return {count:d.items.length};
  }
  reserve(owner,now){
    const p=this.p;
    return p.transaction(()=>{
      const r=p.sql('SELECT * FROM message_notices WHERE owner=?').get(owner),u=p.access.identity(owner);
      if(!r)return;
      if(!eligible(p,u)||r.scope!==scope(u)||r.binding!==this.delivery.binding(owner)){
        p.sql('DELETE FROM message_notices WHERE owner=?').run(owner);
        return;
      }
      let kind;
      if(r.testAt!=null&&now>=r.testAt&&now-r.testAt<=maxAge){
        kind='messageTest';
        p.sql('UPDATE message_notices SET testAt=NULL,testAfter=? WHERE owner=?').run(now+interval,owner);
      }else{
        if(r.testAt!=null)p.sql('UPDATE message_notices SET testAt=NULL WHERE owner=?').run(owner);
        if(r.nextAt>now)return;
        p.sql('UPDATE message_notices SET nextAt=? WHERE owner=?').run(now+15000,owner);
        const choices=JSON.parse(r.choices);
        const due=this.project(u,now).filter(x=>!x.seen&&!x.future&&x.at>r.enabledAt&&x.at<=now&&now-x.at<=maxAge&&choices.includes(x.channel));
        p.sql('DELETE FROM message_deliveries WHERE owner=? AND at<?').run(owner,now-day);
        const mark=p.sql('INSERT OR IGNORE INTO message_deliveries VALUES(?,?,?)');
        let count=0;
        for(const x of due)count+=mark.run(owner,x.delivery,now).changes;
        if(!count)return;
        kind='messageDigest';
        p.sql('UPDATE message_notices SET nextAt=? WHERE owner=?').run(now+interval,owner);
      }
      const attempt=token();
      p.sql("UPDATE message_notices SET attempt=?,lastAt=?,lastKind=?,lastStatus='sending' WHERE owner=?")
        .run(attempt,now,kind,owner);
      return {kind,attempt};
    });
  }
  tick(){
    if(this.p.storageIncident||this.p.ha?.transfer)return;
    return this.delivery.tick((now,n)=>this.p.sql(`SELECT owner FROM message_notices WHERE testAt IS NOT NULL
      OR (choices<>'[]' AND nextAt<=?) ORDER BY testAt IS NULL,nextAt,owner LIMIT ?`).all(now,n),(owner,now)=>this.reserve(owner,now));
  }
  close(){this.delivery.close();}
}
function exactOrFail(d,fields){check(exact(d,fields),'请核对消息参数');}
