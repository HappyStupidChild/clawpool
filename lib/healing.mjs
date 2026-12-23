// A policy never grants machine management. Admission changes are reversible
// and do not change a human pause or interrupt an existing lease.
import {randomUUID} from 'node:crypto';
import {check,validId} from './pool.mjs';
import {only} from './device-settings.mjs';

const defaults=Object.freeze({enabled:false,restart:false,interval:30,failures:3,attempts:2,cooldown:300,
  cpu:90,memory:92,disk:10,retain:50,quarantine:true,notify:true});
const bounds={interval:[15,60],failures:[1,12],attempts:[1,5],cooldown:[60,3600],
  cpu:[40,100],memory:[50,100],disk:[1,4096],retain:[10,100]};
const validPolicy=v=>only(v,Object.keys(defaults))&&Object.keys(defaults).every(k=>{
  const b=bounds[k];
  return b?Number.isInteger(v[k])&&v[k]>=b[0]&&v[k]<=b[1]:typeof v[k]==='boolean';
})&&(!v.restart||v.enabled);
const hour=3600000;
const empty=()=>({last:0,probe:0,failed:0,hot:0,verified:false,hold:'',normal:0,limited:false,
  manualStop:false,operation:null,alert:'',locked:false});
const open="status IN ('pending','queued','running','review')";
const reasons={disk:'可用磁盘低于保护线',memory:'内存达到保护线',cpu:'CPU 持续繁忙，已降低并发',
  gateway:'Gateway 健康检查失败',exhausted:'自动重启次数已达上限，请人工核对',stale:'探测报告已过期',
  stopped:'保留手动停机状态',review:'重启结果未确认，请核查运维记录',blocked:'设备未授权、启动服务异常或缺少新版本能力',
  recovering:'已提交受控重启，等待健康检查',cooldown:'等待重启冷却期',busy:'等待设备、运维及结果补传排空'};
export function prepareHealing(p){
  p.db.exec(`
    CREATE TABLE IF NOT EXISTS healing_rules(node TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, revision TEXT NOT NULL,
      policy TEXT NOT NULL, actor TEXT NOT NULL, updatedAt INTEGER NOT NULL, state TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS healing_events(seq INTEGER PRIMARY KEY AUTOINCREMENT, node TEXT NOT NULL, at INTEGER NOT NULL,
      kind TEXT NOT NULL, operation TEXT, report TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS healing_by_node ON healing_events(node,seq DESC);
    CREATE INDEX IF NOT EXISTS healing_by_kind ON healing_events(node,kind,at);
    CREATE TRIGGER IF NOT EXISTS forget_healing AFTER DELETE ON inventory BEGIN
      DELETE FROM healing_rules WHERE node=OLD.node;
      DELETE FROM healing_events WHERE node=OLD.node;
    END;
  `);
}
function record(p,node,kind,report={},operation=null){
  p.sql('INSERT INTO healing_events(node,at,kind,operation,report) VALUES(?,?,?,?,?)')
    .run(node,p.clock(),kind,operation,JSON.stringify(report));
  p.event('自愈策略',node+' · '+kind+(operation?' · '+operation:''));
  // Retain all events in the active attempt window, even across edits.
  p.sql('DELETE FROM healing_events WHERE node=? AND at<? AND seq<(SELECT seq FROM healing_events WHERE node=? ORDER BY seq DESC LIMIT 1 OFFSET 199)')
    .run(node,p.clock()-hour,node);
}
const budget=(p,node)=>p.sql("SELECT count(*) count,max(at) latest FROM healing_events WHERE node=? AND kind='受控重启' AND at>?")
  .get(node,p.clock()-hour);
function identity(p,node){
  return p.sql('SELECT i.fingerprint,i.machine,n.mock,n.lastSeen,n.paused,n.memory FROM inventory i JOIN nodes n ON i.node=n.id WHERE i.node=?').get(node);
}
export function healingOverview(p){
  const rules=new Map(p.sql('SELECT * FROM healing_rules').all().map(r=>[r.node,r]));
  return {defaults,bounds,now:p.clock(),items:p.nodes({readOnly:true}).filter(n=>n.machine&&!n.mock).map(n=>{
    const r=rules.get(n.id);
    const state=r?JSON.parse(r.state):empty(),policy=r?JSON.parse(r.policy):defaults;
    const used=budget(p,n.id);
    return {node:n.id,fingerprint:n.machine.fingerprint,revision:r?.revision??'',updatedAt:r?.updatedAt??null,
      policy,attempts:used.count,nextAttempt:used.latest==null?null:used.latest+policy.cooldown*1000,
      ...state,alert:reasons[state.alert]||'',hold:reasons[state.hold]||'',
      supported:n.machine.recoveryGuard===true&&n.machine.managed===true,
      events:p.sql('SELECT at,kind,operation,report FROM healing_events WHERE node=? ORDER BY seq DESC LIMIT 10').all(n.id)
        .map(e=>({...e,report:JSON.parse(e.report)}))};
  })};
}
export function saveHealing(p,user,body){
  check(!p.demo&&user.role==='admin','仅正式环境管理员可调整自愈策略',403);
  const {targets,policy}=body;
  check(only(body,['targets','policy'])&&validPolicy(policy)&&Array.isArray(targets)&&targets.length>=1&&targets.length<=50&&
    targets.every(t=>only(t,['node','revision','fingerprint'])&&validId(t.node))&&
    new Set(targets.map(t=>t.node)).size===targets.length,'请核对自愈策略、范围与设备数量');
  for(const {node,fingerprint,revision} of targets){
    const device=identity(p,node),m=device&&JSON.parse(device.machine);
    const previous=p.sql('SELECT * FROM healing_rules WHERE node=?').get(node);
    check(m&&!device.mock&&fingerprint===device.fingerprint&&revision===(previous?.revision??'')&&
      (!previous||previous.fingerprint===fingerprint),'设备身份或策略已变化，请刷新',409);
    if(policy.enabled){
      check(!p.enrollment?.pendingNode(node)&&(!p.enabled||p.enabled.has(node)),'请先完成设备接入',409);
      check(!policy.restart||m.managed&&m.recoveryGuard===true,'自动重启需要本机受限管理及支持受控重启的 Worker',409);
    }
    const state=previous?JSON.parse(previous.state):empty();
    if(state.operation){
      const op=p.sql('SELECT status FROM operations WHERE id=?').get(state.operation);
      check(!op||!['running','review'].includes(op.status),'请先核对在途自愈操作',409);
    }
    // Changing settings cannot erase the retry budget or override intentional stops.
    const next={...empty(),manualStop:state.manualStop,verified:state.verified&&!!m.gateway&&
      Math.abs(p.clock()-m.checkedAt)<90000&&p.clock()-state.last<=policy.interval*3000};
    if(policy.enabled){
      // Do not open even a one-heartbeat dispatch window while changing thresholds.
      if(m.diskFreeGB!=null&&m.diskFreeGB<policy.disk)next.hold='disk';
      else if(device.memory>=policy.memory)next.hold='memory';
      else if(state.hold==='memory'||state.hold==='disk'||state.hold==='exhausted'&&policy.quarantine)next.hold=state.hold;
      next.alert=next.hold;
      next.limited=state.limited&&policy.retain<100;
    }
    p.sql('INSERT OR REPLACE INTO healing_rules VALUES(?,?,?,?,?,?,?)')
      .run(node,fingerprint,randomUUID(),JSON.stringify(policy),user.id,p.clock(),JSON.stringify(next));
    record(p,node,policy.enabled?'保存保护策略':'停用保护策略',{actor:user.id,policy});
  }
  return {ok:true};
}

export function healingLimits(p){
  const limits=new Map();
  for(const r of p.sql("SELECT node,state,policy FROM healing_rules WHERE json_extract(policy,'$.enabled')=1").all()){
    const s=JSON.parse(r.state),policy=JSON.parse(r.policy);
    limits.set(r.node,{hold:reasons[s.hold]||'',retain:s.limited?policy.retain:100,
      alert:policy.notify?reasons[s.alert]||'':''});
  }
  return limits;
}
function blocked(p,body,m,delivery){
  return !!(body.receipt||body.running.length||m.power?.pendingPower||!delivery||delivery.pending||delivery.blocked||delivery.fault||
    p.enrollment?.pendingNode(body.id)||p.enabled&&!p.enabled.has(body.id)||
    p.sql('SELECT paused FROM nodes WHERE id=?').get(body.id)?.paused||
    p.sql("SELECT 1 FROM jobs WHERE node=? AND status='running'").get(body.id)||
    p.sql('SELECT 1 FROM operations WHERE node=? AND '+open).get(body.id));
}

// Called inside the accepted heartbeat transaction. Only a new probe can raise
// the failure counter. The same stale inventory may be sent many times.
export function observeHealing(fleet,body,m,delivery,reply){
  const p=fleet.p,id=body.id;
  if(p.demo||body.mock)return;
  const row=p.sql('SELECT * FROM healing_rules WHERE node=? AND fingerprint=?').get(id,m.fingerprint);
  if(!row)return;
  const policy=JSON.parse(row.policy);
  if(!policy.enabled)return;
  const now=p.clock(),s=JSON.parse(row.state);
  if(m.recoveryGuard)reply.probeSeconds=policy.interval;
  const emergency=m.diskFreeGB!=null&&m.diskFreeGB<policy.disk?'disk':body.memory>=policy.memory?'memory':'';
  if(s.last&&now>=s.last&&now-s.last<policy.interval*1000){
    // Act on every pressure report, but count only spaced samples for recovery.
    if(emergency&&(s.hold!==emergency||s.normal)){
      if(s.hold!==emergency)record(p,id,reasons[emergency],{cpu:body.cpu,memory:body.memory,diskGB:m.diskFreeGB});
      s.hold=emergency;s.normal=0;s.alert=emergency;
      p.sql('UPDATE healing_rules SET state=? WHERE node=?').run(JSON.stringify(s),id);
    }
    return;
  }
  const before=s.alert;
  const fresh=m.checkedAt>0&&Math.abs(now-m.checkedAt)<90_000;
  const changed=fresh&&m.checkedAt>s.probe;
  const missed=s.last&&(now<s.last||now-s.last>policy.interval*3000);
  if(missed){s.failed=0;s.hot=0;s.normal=0;s.verified=false;}
  s.last=now;
  const sample={cpu:body.cpu,memory:body.memory,diskGB:m.diskFreeGB,gateway:m.gateway,checkedAt:m.checkedAt};
  if(emergency){s.hold=emergency;s.normal=0;}
  else if(s.hold==='memory'||s.hold==='disk'){
    if(s.hold!=='disk'||changed&&m.diskFreeGB!=null)s.normal++;
    if(s.normal>=2){s.hold='';s.normal=0;}
  }
  s.hot=body.cpu>=policy.cpu?Math.min(policy.failures,s.hot+1):0;
  s.limited=s.hot>=policy.failures&&policy.retain<100;
  if(changed){
    s.probe=m.checkedAt;
    s.failed=m.gateway?0:Math.min(s.failed+1,policy.failures);
    if(m.gateway){
      s.verified=true;s.manualStop=false;s.locked=false;
      if(s.hold==='exhausted')s.hold='';
    }
  }
  const op=s.operation&&p.sql('SELECT status FROM operations WHERE id=? AND node=?').get(s.operation,id);
  if(op&&['done','failed','cancelled'].includes(op.status)){
    record(p,id,op.status==='done'?'重启回执成功':op.status==='failed'?'重启失败':'重启已取消',sample,s.operation);
    s.operation=null;
  }
  let scheduled=null;
  let reason=s.hold||(!fresh?'stale':!m.gateway?'gateway':s.limited?'cpu':'');
  if(s.operation)reason=op?.status==='review'?'review':'recovering';
  else if(fresh&&!m.gateway&&s.failed>=policy.failures&&policy.restart&&!s.hold){
    const recent=budget(p,id);
    const lastManual=p.sql("SELECT kind FROM operations WHERE node=? AND kind IN ('gateway.stop','gateway.start','gateway.restart') AND status='done' ORDER BY updatedAt DESC,rowid DESC LIMIT 1").get(id);
    if(lastManual?.kind==='gateway.stop')s.manualStop=true;
    if(s.manualStop||m.startup?.gateway==='disabled')reason='stopped';
    else if(!s.verified||!m.recoveryGuard||!m.managed||!['ready','stopped'].includes(m.startup?.gateway)||!m.version)reason='blocked';
    else if(recent.count>=policy.attempts){
      reason='exhausted';s.locked=true;
      if(policy.quarantine)s.hold='exhausted';
    }else if(recent.latest!=null&&now-recent.latest<policy.cooldown*1000)reason='cooldown';
    else if(p.storageIncident||blocked(p,body,m,delivery))reason='busy';
    else if(changed){
      p.db.exec('SAVEPOINT recover_gateway');
      try{
        const result=fleet.submit({kind:'gateway.restart',args:{},nodes:[id],requestId:randomUUID()},
          {role:'admin',id:'system-healing'});
        record(p,id,'受控重启',sample,result.ids[0]);
        p.db.exec('RELEASE recover_gateway');
        s.operation=result.ids[0];scheduled=s.operation;
        reason='recovering';
      }catch(err){
        if(p.db.isTransaction)p.db.exec('ROLLBACK TO recover_gateway; RELEASE recover_gateway');
        if(![400,403,409].includes(err.status))throw err;
        reason='blocked';
      }
    }
  }
  s.alert=reason;
  if(before!==reason)record(p,id,reasons[reason]||'恢复正常',sample);
  p.sql('UPDATE healing_rules SET state=? WHERE node=?').run(JSON.stringify(s),id);
  return scheduled;
}
