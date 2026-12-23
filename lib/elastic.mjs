// Admission control on the controller only. It can never increase the
// concurrency that a Worker, administrator or resource group has approved.
import {randomUUID} from 'node:crypto';
import {check,validId} from './pool.mjs';
import {only} from './device-settings.mjs';
import {nominalSlots} from './resource-policy.mjs';

const minute=60000,day=1440*minute;
const types=['office','browser','analysis','build','model','desktop'];
const blank=base=>({enabled:false,min:1,base,max:base,cpu:70,memory:85,browser:Math.min(2,base),profiles:[]});
const fits=(n,lo,hi)=>Number.isInteger(n)&&n>=lo&&n<=hi;
const ceiling=(n,rules)=>nominalSlots(n,n.slotCeiling,[rules['*'],rules[n.group]].filter(Boolean));
const fresh=(base,now)=>({limit:base,at:0,changed:now,idle:0,full:0,cool:0,hot:0,hold:false,reason:'初始并发'});
const parse=row=>({...row,policy:JSON.parse(row.policy),state:JSON.parse(row.state)});
export function prepareElastic(p){
  p.db.exec(`CREATE TABLE IF NOT EXISTS elastic_policy(
    node TEXT PRIMARY KEY,fingerprint TEXT NOT NULL,revision TEXT NOT NULL,policy TEXT NOT NULL,state TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS elastic_hours(
      node TEXT,agent TEXT,kind TEXT,hour INTEGER,samples INTEGER,cpu INTEGER,memory INTEGER,peak INTEGER,hot INTEGER,
      PRIMARY KEY(node,agent,kind,hour)) WITHOUT ROWID;
    CREATE TRIGGER IF NOT EXISTS forget_elastic AFTER DELETE ON inventory BEGIN
      DELETE FROM elastic_policy WHERE node=OLD.node;
      DELETE FROM elastic_hours WHERE node=OLD.node;
    END;`);
}
export const elasticRules=p=>new Map(p.sql('SELECT * FROM elastic_policy').all().map(r=>[r.node,parse(r)]));
export function configureElastic(p,user,body){
  check(only(body,['node','fingerprint','revision','policy'])&&validId(body.node),'请确认设备');
  const n=p.nodes({readOnly:true}).find(x=>x.id===body.node);
  check(!p.demo&&n?.online&&n.machine&&!n.mock&&!n.maintenance&&!n.setupPending&&
    n.machine.fingerprint===body.fingerprint&&!n.active,'请等待设备上线、完成初始配置并排空运行任务和运维',409);
  const current=elasticRules(p).get(n.id);
  check(body.revision===(current?.revision??''),'设备策略已修改，请重新核对',409);
  const s=body.policy,max=ceiling(n,p.fleet.policies());
  check(only(s,Object.keys(blank(max)))&&typeof s.enabled==='boolean'&&fits(s.min,1,max)&&fits(s.max,s.min,max)&&
    fits(s.base,s.min,s.max)&&fits(s.cpu,30,95)&&fits(s.memory,50,98)&&fits(s.browser,1,s.max)&&
    Array.isArray(s.profiles)&&s.profiles.length<=n.machine.agents.length&&s.profiles.every(r=>
      only(r,['agent','kind'])&&n.machine.agents.some(a=>a.id===r.agent)&&types.includes(r.kind))&&
    new Set(s.profiles.map(r=>r.agent)).size===s.profiles.length,
    '请核对并发范围、浏览器上限、资源阈值和本机智能体。可用上限为 '+max);
  const revision=randomUUID();
  p.sql('INSERT OR REPLACE INTO elastic_policy VALUES(?,?,?,?,?)').run(n.id,n.machine.fingerprint,revision,
    JSON.stringify(s),JSON.stringify(fresh(s.base,p.clock())));
  p.sql("INSERT INTO audits(at,actor,action,target) VALUES(?,?,'elastic/replace',?)").run(p.clock(),user.id,n.id+'/'+revision);
  p.event('动态并发',n.id+(s.enabled?' · 启用 '+s.min+' 至 '+s.max+'，初始 '+s.base:' · 已关闭'));
  return {revision};
}
function sample(p,node,agent,kind,hour,cpu,memory,count,hot){
  p.sql(`INSERT INTO elastic_hours VALUES(?,?,?,?,1,?,?,?,?)
    ON CONFLICT(node,agent,kind,hour) DO UPDATE SET samples=samples+1,cpu=cpu+excluded.cpu,
    memory=memory+excluded.memory,peak=max(peak,excluded.peak),hot=hot+excluded.hot`)
    .run(node,agent,kind,hour,cpu,memory,count,+hot);
}
export function observeElastic(p,body,m,delivery){
  const {id,cpu,memory}=body;
  const row=p.sql('SELECT * FROM elastic_policy WHERE node=? AND fingerprint=?').get(id,m.fingerprint);
  if(!row)return;
  const {policy:s,state:r}=parse(row),now=p.clock();
  if(!s.enabled)return;
  const gap=now-r.at;
  if(r.at&&gap>=0&&gap<15000&&(memory<s.memory||r.hold))return;
  if(gap<0||gap>45000)Object.assign(r,fresh(s.base,now),r.hold?{hold:true,limit:s.min,reason:'等待内存压力解除'}:{});
  const hour=Math.floor(now/3600000);
  if(Math.floor(r.at/3600000)!==hour)p.sql('DELETE FROM elastic_hours WHERE node=? AND hour<?').run(id,hour-167);
  r.at=now;
  const active=p.sql(`SELECT coalesce(assignedAgent,agent) agent,count(*) qty FROM jobs
    LEFT JOIN routing ON routing.job=jobs.id WHERE node=? AND status='running' GROUP BY 1`).all(id);
  const count=active.reduce((v,a)=>v+a.qty,0);
  const hot=cpu>=s.cpu||memory>=s.memory;
  sample(p,id,'','',hour,cpu,memory,count,hot);
  for(const a of active){
    const kind=s.profiles.find(x=>x.agent===a.agent)?.kind??'office';
    sample(p,id,a.agent,kind,hour,cpu,memory,a.qty,hot);
  }
  const busy=count>=r.limit&&m.ready&&m.gateway&&!delivery?.blocked&&!delivery?.pending;
  const safe=memory<=s.memory-5&&cpu<=s.cpu-10;
  r.cool=safe?r.cool+1:0;
  r.hot=cpu>=s.cpu?r.hot+1:0;
  r.idle=count===0?r.idle+1:0;
  r.full=busy&&safe?(r.full??0)+1:0;
  const previous=r.limit,held=r.hold;
  if(memory>=s.memory){
    r.limit=s.min;r.hold=true;r.reason='内存压力，暂停新派单';
  }else if(r.hold&&r.cool>=3){
    r.hold=false;r.reason='压力解除，从最低并发恢复';
  }else if(!r.hold&&r.hot>=2&&now-r.changed>=30000){
    r.limit=Math.max(s.min,r.limit-1);r.reason='CPU 持续达到目标，降低并发';r.hot=0;
  }else if(!r.hold&&r.full>=3&&now-r.changed>=60000&&r.limit<s.max){
    r.limit++;r.full=0;r.reason='连续满载且资源充足，增加并发';
  }else if(!r.hold&&r.idle>=8&&r.limit!==s.base&&safe){
    r.limit=s.base;r.reason='持续空闲，恢复初始并发';
  }
  if(r.limit!==previous||r.hold!==held){
    r.changed=now;
    p.event('动态并发',id+' · '+r.reason+' · '+r.limit);
  }
  p.sql('UPDATE elastic_policy SET state=? WHERE node=?').run(JSON.stringify(r),id);
}
export function elasticLimit(record,machine,desktop,now,running){
  if(!record?.policy.enabled||!machine||machine.fingerprint!==record.fingerprint)return null;
  const {state,policy:s}=record;
  let browser=0;
  for(const a of machine.agents){
    a.resourceKind=s.profiles.find(x=>x.agent===a.id)?.kind??'office';
  }
  for(const row of s.profiles){
    const active=running.get(record.node+'/'+row.agent)??0;
    if(row.kind==='browser')browser+=active;
    if(row.kind==='desktop'&&active)desktop=true;
  }
  const stale=now<state.at||now-state.at>45000;
  return {limit:stale?s.base:state.limit,hold:state.hold,browser,browserLimit:s.browser,desktop,
    reason:stale?'等待新负载采样':state.reason};
}


// Whole-machine samples when an agent was active. They are correlated
// measurements, never an attribution of processor time to that process.
export function elasticOverview(p){
  const now=p.clock(),since=now-7*day,rules=p.fleet.policies(),configs=elasticRules(p);
  const samples=new Map();
  for(const r of p.sql(`SELECT node,agent,kind,sum(samples) samples,round(1.0*sum(cpu)/sum(samples),1) cpu,
    round(1.0*sum(memory)/sum(samples),1) memory,max(peak) peak,sum(hot) hot
    FROM elastic_hours WHERE hour>=? AND hour<=? GROUP BY node,agent,kind`)
    .all(Math.floor(now/3600000)-167,Math.floor(now/3600000))){
    if(!samples.has(r.node))samples.set(r.node,[]);
    samples.get(r.node).push(r);
  }
  const actual=new Map(p.sql(`SELECT node,agent,count(*) attempts,sum(outcome='succeeded') succeeded,
    round(avg(endedAt-startedAt)) duration FROM job_attempts
    WHERE startedAt>=? AND endedAt BETWEEN startedAt AND ? GROUP BY node,agent`).all(since,now)
    .map(x=>[x.node+'/'+x.agent,x]));
  const demand=p.sql(`SELECT j.agent role,count(*) waiting FROM jobs j JOIN routing r ON r.job=j.id
    WHERE j.status='queued' GROUP BY j.agent ORDER BY waiting DESC,j.agent LIMIT 50`).all();
  const roleSupply=new Map(demand.map(r=>[r.role,new Set()]));
  let free=0,active=0;
  const items=p.nodes({readOnly:true}).filter(n=>n.machine&&!n.mock).map(n=>{
    const old=configs.get(n.id),max=ceiling(n,rules),policy=old?.policy??blank(max);
    const rows=samples.get(n.id)??[],host=rows.find(a=>!a.agent)??null;
    const agents=n.machine.agents.map(a=>{
      const stats=actual.get(n.id+'/'+a.id);
      return {id:a.id,name:a.name??'',attempts:stats?.attempts??0,success:stats?.succeeded??0,
        meanMs:stats?.duration??null,samples:rows.filter(r=>r.agent===a.id)};
    });
    const usable=n.ready&&!n.paused&&!n.maintenance&&n.online;
    // Do not add up overlapping agent slots as physical capacity.
    const capacity={browser:0,desktop:0,other:0};
    for(const a of n.machine.agents){
      if(!n.agents.includes(a.id))continue;
      const group=['browser','desktop'].includes(a.resourceKind)?a.resourceKind:'other';
      capacity[group]+=Math.max(0,Math.min(a.policy.limit??64,n.slots)-a.active);
    }
    const browser=Math.max(0,Math.min(capacity.browser,(n.elastic?.browserLimit??0)-(n.elastic?.browser??0)));
    const available=usable?Math.max(0,Math.min(n.slots-n.active,
      capacity.other+browser+(n.elastic?.desktop?0:Math.min(capacity.desktop,1)))):0;
    if(available)for(const a of n.machine.agents){
      if(!n.agents.includes(a.id)||a.active>=Math.min(n.slots,a.policy.limit??64))continue;
      if(a.resourceKind==='desktop'&&n.elastic?.desktop||a.resourceKind==='browser'&&!browser)continue;
      for(const role of a.policy.roles)roleSupply.get(role)?.add(n.id);
    }
    active+=n.active;free+=available;
    const busy=host?.samples>=40&&host.hot/host.samples>=0.2;
    const guidance=!policy.enabled?'未开启动态并发':!host||host.samples<40?'负载样本不足':
      busy?'频繁达到资源阈值，建议分流':!host.peak?'采样期间未发现运行任务':
      host.peak>=n.slots&&host.cpu<policy.cpu-10&&host.memory<policy.memory-5?'有并发扩容潜力，先核对岗位限制':'维持观察';
    return {node:n.id,fingerprint:n.machine.fingerprint,revision:old?.revision??'',policy,max,
      slots:n.slots,available,active:n.active,reason:n.elastic?.reason??'',host,agents,guidance,
      editable:n.online&&!n.active&&!n.setupPending&&!n.maintenance};
  });
  const roles=demand.map(r=>({...r,devices:roleSupply.get(r.role).size}));
  const recent=p.sql(`SELECT count(*) samples,avg(endedAt-startedAt) duration FROM job_attempts
    WHERE outcome='succeeded' AND startedAt>=? AND endedAt BETWEEN startedAt+1 AND ?`).get(since,now);
  const hourly=recent.samples>=20?Math.floor(3600000*free/recent.duration):null;
  return {now,types,items,active,free,hourly,roles,samples:recent.samples};
}
