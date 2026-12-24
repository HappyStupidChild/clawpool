import {randomUUID,createHash} from 'node:crypto';
import {check,validId} from './pool.mjs';
import {normalizeCalendar,workMoment} from './calendar.mjs';
import {containsSensitiveText} from './templates.mjs';
import {Staffing} from './staffing.mjs';
import {only} from './device-settings.mjs';

const hash=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const clean=(x,n)=>typeof x==='string'&&x.trim()===x&&x.length<=n&&x.isWellFormed()&&!/[\p{Cc}\p{Cf}]/u.test(x)&&!containsSensitiveText(x);
const binding=(node,agent,fingerprint,dept)=>hash([node,agent,fingerprint,dept||'']);
const changes=['name','avatar','duties','supervisor','shift','state'];
const defaults={name:'',avatar:'user',duties:'',supervisor:'',shift:null,state:'active'};
const avatars=['user','book','chart','globe','lab','code','art','check'];
const memberKey=(n,a)=>n.id+'/'+a.id;
export const staffIdentity=(n,a)=>binding(n.id,a.id,n.machine.fingerprint,n.department);
const prepared=r=>r?{...JSON.parse(r.data),version:r.version}:{...defaults,version:'initial'};
export function shiftBlock(profile,now){
  if(profile.state==='leave')return '休假中';
  if(profile.state==='inactive')return '已停用';
  const s=profile.shift;
  if(!s)return '';
  const {weekday,time}=workMoment(s.zone,now);
  const today=s.days.includes(weekday);
  const open=s.start<s.end?today&&s.start<=time&&time<s.end:
    today&&time>=s.start||s.days.includes(weekday===1?7:weekday-1)&&time<s.end;
  return open?'':'非工作时间';
}
export class Staff{
  constructor(p){
    p.staff=this;this.p=p;this.hiring=new Staffing(p);
    p.db.exec(`CREATE TABLE IF NOT EXISTS staff_profiles(
        identity TEXT PRIMARY KEY,member TEXT,data TEXT,version TEXT,actor TEXT,updated INTEGER);
      CREATE TABLE IF NOT EXISTS staff_attempts(jobId TEXT,attempt INTEGER,identity TEXT,PRIMARY KEY(jobId,attempt)) WITHOUT ROWID;
      CREATE INDEX IF NOT EXISTS staff_work ON staff_attempts(identity);
      CREATE TABLE IF NOT EXISTS staff_ratings(jobId TEXT,attempt INTEGER,score INTEGER,note TEXT,
        actor TEXT,at INTEGER,revision TEXT,PRIMARY KEY(jobId,attempt)) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS staff_links(
        transfer TEXT PRIMARY KEY,origin TEXT,destination TEXT,source TEXT,target TEXT,moved INTEGER,at INTEGER);
      CREATE INDEX IF NOT EXISTS staff_link_origin ON staff_links(origin,at DESC);
      CREATE INDEX IF NOT EXISTS staff_link_target ON staff_links(destination,at DESC);
      CREATE TABLE IF NOT EXISTS staff_receipts(actor TEXT,request TEXT,fingerprint TEXT,result TEXT,PRIMARY KEY(actor,request));`);
  }
  created(u,n,agent,row){
    const p=this.p,identity=staffIdentity(n,agent),key=memberKey(n,agent);
    const profile={...defaults,name:row.name,duties:row.duties};
    check(!p.sql('SELECT 1 FROM staff_profiles WHERE identity=?').get(identity),'已存在同 ID 档案',409);
    if(row.role)p.fleet.agentSettings(n.id,agent.id,{paused:false,limit:null,roles:[row.role],expectedDepartment:row.department},u.id);
    p.sql('INSERT INTO staff_profiles VALUES(?,?,?,?,?,?)').run(identity,key,JSON.stringify(profile),randomUUID(),u.id,p.clock());
    p.access.audit(u,'staff/created',key);
  }
  transferProfile(nodes,plan,apply){
    const {source,agent,target,member,staff,move,department}=plan,p=this.p;
    const src=nodes.get(source),dst=nodes.get(target),a=src?.machine?.agents.find(x=>x.id===agent);
    check(src&&dst&&a&&src.department===department&&dst.department===department,'员工归属已变化',409);
    const from=staffIdentity(src,a),to=staffIdentity(dst,{id:member}),key=target+'/'+member;
    const get=p.sql('SELECT * FROM staff_profiles WHERE identity=?');
    const original=prepared(get.get(from)),{version,...profile}=original;
    check(from===staff.identity&&hash([from,version,a.policy])===staff.revision,'来源档案或岗位已更改，请重新核对',409);
    check(!get.get(to)&&!p.sql("SELECT 1 FROM staff_plans WHERE node=? AND agent=? AND state IN ('waiting','sent','verify')").get(target,member),
      '目标已有档案或创建计划，请使用新的 ID',409);
    const same=new Map();
    for(const n of nodes.values())if(n.department===department&&p.enabled.has(n.id)&&!n.mock&&!n.setupPending&&n.machine?.fingerprint)
      for(const x of n.machine.agents)same.set(staffIdentity(n,x),memberKey(n,x));
    check(same.has(from),'来源设备未启用',409);
    const chain=[],seen=new Set([from,to]);
    for(let id=profile.supervisor;id;){
      check(same.has(id)&&!seen.has(id),'来源主管已变更或汇报关系成环，请先编辑档案',409);
      const parent=prepared(get.get(id));
      chain.push([id,parent.version]);
      seen.add(id);id=parent.supervisor;
    }
    const reports=move?p.sql("SELECT * FROM staff_profiles WHERE json_extract(data,'$.supervisor')=? ORDER BY identity")
      .all(from).filter(r=>same.has(r.identity)):[];
    const proposed={...profile,name:staff.name};
    check(clean(staff.name,64)&&staff.name,'请输入目标员工姓名，限 64 个字符，请勿包含敏感信息');
    const info={name:staff.name,state:profile.state,shift:profile.shift,supervisor:same.get(profile.supervisor)||'',
      reports:reports.length,reportKeys:reports.slice(0,20).map(r=>r.member),
      guard:hash([from,to,version,chain,reports.map(r=>[r.identity,r.version])])};
    if(!apply)return info;
    check(same.has(to)&&plan.profile.guard===info.guard,'档案或主管关系已变化，请重新核对',409);
    const {actor,id}=apply,now=p.clock();
    // Never reassign ratings, attempts, grants or historical charges to a new identity.
    p.sql('INSERT INTO staff_profiles VALUES(?,?,?,?,?,?)').run(to,key,JSON.stringify(proposed),randomUUID(),actor,now);
    const update=p.sql('UPDATE staff_profiles SET data=?,version=?,actor=?,updated=? WHERE identity=?');
    if(move){
      if(version==='initial')p.sql('INSERT INTO staff_profiles VALUES(?,?,?,?,?,?)')
        .run(from,same.get(from),JSON.stringify({...profile,state:'inactive'}),randomUUID(),actor,now);
      else update.run(JSON.stringify({...profile,state:'inactive'}),randomUUID(),actor,now,from);
      for(const r of reports)update.run(JSON.stringify({...JSON.parse(r.data),supervisor:to}),randomUUID(),actor,now,r.identity);
    }
    p.sql('INSERT INTO staff_links VALUES(?,?,?,?,?,?,?)').run(id,from,to,same.get(from),key,+move,now);
    p.access.audit({id:actor},move?'staff/move':'staff/copy',same.get(from)+' → '+key+' · '+id);
  }
  bindJob(job,attempt,n,agent){
    if(n.machine?.fingerprint)this.p.sql('INSERT INTO staff_attempts VALUES(?,?,?)').run(job,attempt,binding(n.id,agent,n.machine.fingerprint,n.department));
  }
  roster(){
    const holds=this.hiring.holds();
    const rows=new Map(this.p.sql('SELECT identity,data FROM staff_profiles').all().map(r=>[r.identity,JSON.parse(r.data)]));
    return (node,agent,fingerprint,department,now)=>{
      if(holds.has(node+'/'+agent))return '待核对创建结果';
      if(!rows.size)return '';
      const item=rows.get(binding(node,agent,fingerprint,department));
      return item?shiftBlock(item,now):'';
    };
  }
  list(u){
    const knowledge=u&&this.p.library?.bindings(u);
    const p=this.p,nodes=p.nodes({readOnly:true}),profiles=new Map(p.sql('SELECT * FROM staff_profiles').all().map(r=>[r.identity,prepared(r)]));
    const stats=new Map(p.sql(`SELECT s.identity,count(*) attempts,sum(a.outcome='succeeded') done,
      sum(a.outcome='running') running,sum(a.outcome='failed') failures,sum(a.outcome='uncertain') uncertain,
      sum(e.costUsd) cost,count(e.costUsd) priced,total(u.tokens) tokens,count(u.tokens) metered,
      avg(a.endedAt-a.startedAt) duration,count(r.score) ratings,avg(r.score) score
      FROM staff_attempts s JOIN job_attempts a USING(jobId,attempt)
      LEFT JOIN usage_runs u USING(jobId,attempt) LEFT JOIN ledger_entries e USING(jobId,attempt)
      LEFT JOIN staff_ratings r USING(jobId,attempt) WHERE a.startedAt>=? GROUP BY s.identity`)
      .all(p.clock()-30*86400000).map(({identity,...data})=>[identity,data]));
    const {positions}=p.organization.list(nodes);
    const items=nodes.filter(n=>p.enabled.has(n.id)&&!n.mock&&!n.setupPending&&n.machine?.fingerprint).flatMap(n=>n.machine.agents.map(a=>{
      const identity=staffIdentity(n,a),key=memberKey(n,a),profile=profiles.get(identity)||prepared(null);
      const skills=(a.skills||[]).filter(s=>s.enabled&&s.eligible===true).map(s=>s.name);
      return {key,identity,revision:hash([identity,profile.version,a.policy]),profile,
        name:profile.name||a.name||a.id,sourceName:a.name||'',department:n.department,node:n.id,agent:a.id,roles:a.policy.roles,
        libraries:knowledge?.(n,key),model:a.model||n.machine.model,skills,stats:stats.get(identity)||null,active:a.active,
        status:a.workHold||(!n.online?'设备离线':n.paused||a.policy.paused?'已暂停':!n.agents.includes(a.id)?'未参与调度':
          !n.ready||n.maintenance?'设备未就绪':a.active?'执行中':'可接单')};
    }));
    return {avatars,items,positions:positions.filter(x=>!x.archived).map(({department,id,name})=>({department,id,name}))};
  }
  work(u,d){
    const {page=1}=d;
    check(Number.isInteger(page)&&page>0&&page<=1000000,'请检查成果页码');
    const item=this.list().items.find(x=>x.identity===d.identity);
    check(item,'智能体或设备归属已变化，请刷新',409);
    const rows=this.p.sql(`SELECT s.jobId,s.attempt,a.startedAt,a.endedAt,a.outcome,u.tokens,e.costUsd,
      r.score,r.note,r.actor,r.revision,j.attempts=s.attempt current,
      CASE WHEN j.attempts=s.attempt AND j.status='succeeded' THEN substr(j.output,1,240) ELSE '' END excerpt
      FROM staff_attempts s JOIN job_attempts a USING(jobId,attempt) JOIN jobs j ON s.jobId=j.id
      LEFT JOIN usage_runs u USING(jobId,attempt) LEFT JOIN ledger_entries e USING(jobId,attempt)
      LEFT JOIN staff_ratings r USING(jobId,attempt) WHERE s.identity=? ORDER BY a.startedAt DESC,s.jobId DESC,s.attempt DESC
      LIMIT 21 OFFSET ?`).all(item.identity,(page-1)*20);
    const links=this.p.sql(`SELECT origin,destination,source,target,moved,at FROM staff_links
      WHERE origin=? OR destination=? ORDER BY at DESC,rowid DESC LIMIT 100`).all(item.identity,item.identity);
    return {item,page,links,more:rows.length>20,items:rows.slice(0,20)};
  }
  rate(u,d){
    const {identity,jobId,attempt,score,note,revision}=d,p=this.p;
    check(only(d,['identity','jobId','attempt','score','note','revision'])&&typeof identity==='string'&&validId(jobId)&&
      Number.isSafeInteger(attempt)&&Number.isInteger(score)&&score>=1&&score<=5&&clean(note,400),'请核对成果和 1 至 5 分的评价');
    const row=p.sql(`SELECT r.revision FROM staff_attempts s JOIN job_attempts a USING(jobId,attempt)
      LEFT JOIN staff_ratings r USING(jobId,attempt)
      WHERE s.identity=? AND s.jobId=? AND s.attempt=? AND a.outcome IN ('succeeded','failed')`).get(identity,jobId,attempt);
    check(row&&(row.revision||'initial')===revision,'成果仍未确定或评价已更改',409);
    p.sql('INSERT OR REPLACE INTO staff_ratings VALUES(?,?,?,?,?,?,?)').run(jobId,attempt,score,note,u.id,p.clock(),randomUUID());
    return {id:jobId};
  }
  validate(profile,item,items){
    check(only(profile,changes)&&clean(profile.name,64)&&clean(profile.duties,480)&&avatars.includes(profile.avatar)&&
      ['active','leave','inactive'].includes(profile.state)&&typeof profile.supervisor==='string','请核对姓名、头像、职责与状态');
    const next={...profile};
    const s=profile.shift;
    if(s!==null){
      check(only(s,['zone','days','start','end'])&&s.start!==s.end,'请核对班次起止时间');
      const {zone,days}=normalizeCalendar({zone:s.zone,time:s.start,days:s.days});
      normalizeCalendar({zone:s.zone,time:s.end,days:s.days});
      next.shift={zone,days,start:s.start,end:s.end};
    }
    const seen=new Set([item.identity]);
    let key=profile.supervisor;
    while(key){
      const supervisor=items.find(x=>x.identity===key);
      check(supervisor&&supervisor.department===item.department&&!seen.has(key),'请选择同部门直属领导，不能形成循环汇报');
      seen.add(key);key=supervisor.profile.supervisor;
    }
    return next;
  }
  save(u,d){
    const p=this.p,{items,positions}=this.list();
    const item=items.find(i=>i.identity===d.identity);
    check(item&&item.revision===d.revision,'设备、部门或档案已更改，请刷新',409);
    check(!p.sql("SELECT 1 FROM agent_transfers WHERE target=? AND member=? AND stage IN ('creating','skills')").get(item.node,item.agent),
      '目标正在交接，请在确认或结束后再修改档案',409);
    check(only(d,['identity','revision','profile','roles'])&&Array.isArray(d.roles)&&
      d.roles.every(id=>item.roles.includes(id)||positions.some(x=>x.id===id&&x.department===item.department)),'请选择本部门有效岗位，新增岗位请先到岗位管理登记');
    const profile=this.validate(d.profile,item,items);
    if(hash(d.roles)!==hash(item.roles)){
      const a=p.nodes({readOnly:true}).find(n=>n.id===item.node).machine.agents.find(a=>a.id===item.agent);
      p.fleet.agentSettings(item.node,item.agent,{...a.policy,roles:d.roles,expected:a.policy,expectedDepartment:item.department},u.id);
    }
    p.sql('INSERT OR REPLACE INTO staff_profiles VALUES(?,?,?,?,?,?)')
      .run(item.identity,item.key,JSON.stringify(profile),randomUUID(),u.id,p.clock());
    return {id:item.key};
  }
  handle(u,op,d,key){
    const p=this.p;
    check(!p.demo&&['admin','operator'].includes(u.role),'需要正式管理员或运维账号',403);
    if(op==='list')return this.list(u);
    if(op==='work')return this.work(u,d);
    check(u.role==='admin','仅管理员可以更改员工档案或评价',403);
    if(op==='options')return this.hiring.options();
    if(op==='preview')return this.hiring.preview(d);
    check(validId(key),'请提供有效请求号');
    p.ensureIntake();
    return p.transaction(()=>{
      const cached=p.sql('SELECT * FROM staff_receipts WHERE actor=? AND request=?').get(u.id,key);
      const fingerprint=hash([op,d]);
      if(cached){
        check(cached.fingerprint===fingerprint,'请求号已使用',409);
        return {...JSON.parse(cached.result),duplicate:true};
      }
      const result=op==='rate'?this.rate(u,d):op==='provision'?this.hiring.commit(u,d):op==='stop'?this.hiring.stop(u,d):this.save(u,d);
      p.sql('INSERT INTO staff_receipts VALUES(?,?,?,?)').run(u.id,key,fingerprint,JSON.stringify(result));
      p.access.audit(u,'staff/'+op,result.id);
      return result;
    });
  }
}
