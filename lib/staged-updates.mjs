// Future phases are inert database records, not operations with long deadlines.
// Every actual wave goes through the existing signed Worker / OpenClaw paths.
import {createHash,randomUUID} from 'node:crypto';
import {check,validId} from './pool.mjs';
import {newerWorker} from './worker-release.mjs';
import {validateRollout} from './worker-rollout.mjs';
import {newerOpenClaw} from './protocol.mjs';
import {only} from './device-settings.mjs';

const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const range=(x,a,b)=>Number.isInteger(x)&&x>=a&&x<=b;
const fail=message=>check(false,message,409);
const running="state IN ('applying','observing')";
const open="status IN ('pending','queued','running','review')";
const byNode=p=>new Map(p.nodes({readOnly:true}).map(n=>[n.id,n]));
const gap=60000;
function baseline(n){
  const m=n.machine;
  return hash([m.fingerprint,m.model||'',m.agents.map(a=>[a.id,a.model||'',!!a.isDefault]).sort(),
    m.skills.filter(s=>s.enabled&&s.eligible!==false).map(s=>[s.name,s.version||'']).sort(),
    n.reportedAgents.slice().sort()]);
}
function ready(n,s,now){
  const m=n?.machine;
  if(!m||!n.online||n.mock||n.setupPending||n.paused||!n.ready||!m.gateway||!m.agents.length||
    m.inventoryOverflow||!m.checkedAt||Math.abs(m.checkedAt-now)>90000)return '设备或 Gateway 未就绪，或智能体清单不完整';
  if(!m.model&&!m.agents.some(a=>a.model))return '尚未报告模型配置';
  if(m.power?.pendingPower||n.protection?.hold||n.protection?.retain<100)return '存在电源计划或触发了设备保护';
  if(!n.delivery||n.delivery.blocked||n.delivery.pending||n.delivery.fault)return '结果补传未就绪或未排空';
  if(n.cpu>=s.cpu||n.memory>=s.memory)return 'CPU 或内存达到停止线';
}
function eligible(n,s,now){
  const reason=ready(n,s,now);
  if(reason)return reason;
  if(s.kind==='upgrade'){
    const m=n.machine;
    if(!m.managed||!m.upgradeVersions?.includes(s.version)||!newerOpenClaw(m.version,s.version))return '本机未授权目标 OpenClaw 版本或当前版本已变化';
  }
}
function config(body){
  check(body&&typeof body==='object','请核对计划参数');
  const {kind,version,nodes,phases,cpu=95,memory=92,minSuccess=95}=body;
  check(only(body,['kind','version','nodes','phases','cpu','memory','minSuccess'])&&
    ['worker.update','upgrade'].includes(kind)&&typeof version==='string'&&version.length<=60&&
    Array.isArray(nodes)&&range(nodes.length,1,200)&&nodes.every(validId)&&new Set(nodes).size===nodes.length&&
    Array.isArray(phases)&&range(phases.length,1,10)&&phases.every(x=>only(x,['count','minutes'])&&
      range(x.count,1,200)&&range(x.minutes,1,1440))&&phases[0].count===1&&
    phases.reduce((a,x)=>a+x.count,0)===nodes.length&&range(cpu,50,100)&&range(memory,50,100)&&
    range(minSuccess,1,100),'请核对目标设备、首台试点、各阶段数量、观察分钟及停止线');
  return {kind,version,nodes,phases:phases.map(({count,minutes})=>({count,minutes})),cpu,memory,minSuccess};
}
export class StagedUpdates{
  constructor(p){
    this.p=p;
    p.db.exec(`CREATE TABLE IF NOT EXISTS update_plans(
      id TEXT PRIMARY KEY,actor TEXT NOT NULL,request TEXT NOT NULL,revision TEXT NOT NULL,
      spec TEXT NOT NULL,state TEXT NOT NULL,phase INTEGER NOT NULL,createdAt INTEGER NOT NULL,
      checkedAt INTEGER NOT NULL,untilAt INTEGER,reason TEXT,UNIQUE(actor,request));
      CREATE INDEX IF NOT EXISTS plan_active ON update_plans(state);
      CREATE TABLE IF NOT EXISTS update_targets(
        plan TEXT NOT NULL,ordinal INTEGER NOT NULL,phase INTEGER NOT NULL,node TEXT NOT NULL,
        beforeVersion TEXT NOT NULL,baseline TEXT NOT NULL,operation TEXT UNIQUE,batch TEXT,verified INTEGER,
        PRIMARY KEY(plan,node),UNIQUE(plan,ordinal));
      CREATE INDEX IF NOT EXISTS plan_nodes ON update_targets(node);
    `);
    p.stages=this;
  }
  guard(actor){
    const p=this.p;
    check(!p.demo&&p.access?.identity(actor)?.role==='admin','需要有效的正式管理员身份',403);
    p.ensureIntake();
  }
  reserved(node){
    return this.p.sql('SELECT plan FROM update_targets t JOIN update_plans u ON t.plan=u.id WHERE node=? AND '+running).get(node)?.plan;
  }
  preview(actor,input){
    this.guard(actor);
    const p=this.p,s=config(input),nodes=byNode(p),now=p.clock();
    if(s.kind==='worker.update'){
      const version=p.workerReleases?.current();
      check(version?.version===s.version,'请重新检查已签名 Worker 包',409);
      s.sha256=version.sha256;
      validateRollout(p,s.nodes,version);
    }
    let phase=0,through=s.phases[phase].count;
    const targets=s.nodes.map((id,i)=>{
      if(i>=through)through+=s.phases[++phase].count;
      const n=nodes.get(id),reason=eligible(n,s,now);
      check(!reason,id+' · '+reason,409);
      check(!this.reserved(id)&&!p.sql('SELECT 1 FROM operations WHERE node=? AND '+open).get(id),
        id+' 已有发布计划或未完成运维',409);
      return {node:id,phase,before:s.kind==='worker.update'?n.workerVersion:n.machine.version,baseline:baseline(n)};
    });
    return {spec:s,targets,revision:hash([actor,s,targets])};
  }
  create(actor,body){
    const p=this.p;
    check(only(body,['requestId','revision','spec'])&&validId(body.requestId)&&typeof body.revision==='string'&&
      body.spec&&typeof body.spec==='object','请提交已核对的发布计划');
    return p.transaction(()=>{
      this.guard(actor);
      const prior=p.sql('SELECT * FROM update_plans WHERE actor=? AND request=?').get(actor,body.requestId);
      if(prior){
        const {sha256,...saved}=JSON.parse(prior.spec);
        check(prior.revision===body.revision&&hash(config(body.spec))===hash(saved),'原发布请求已用于另一计划',409);
        return {id:prior.id,duplicate:true};
      }
      const {spec,targets,revision}=this.preview(actor,body.spec);
      check(revision===body.revision,'版本、设备或配置已变化，请重新预览',409);
      const id=randomUUID(),now=p.clock();
      p.sql("INSERT INTO update_plans VALUES(?,?,?,?,?,'applying',0,?,?,NULL,NULL)")
        .run(id,actor,body.requestId,revision,JSON.stringify(spec),now,now);
      targets.forEach((t,i)=>p.sql('INSERT INTO update_targets(plan,ordinal,phase,node,beforeVersion,baseline) VALUES(?,?,?,?,?,?)')
        .run(id,i,t.phase,t.node,t.before,t.baseline));
      p.event('新建分阶段升级',actor+' · '+id+' · '+spec.version);
      this.advance(id);
      return {id};
    });
  }
  targets(id){
    return this.p.sql(`SELECT t.node,t.ordinal,t.phase,t.beforeVersion,t.baseline,t.operation,t.batch,t.verified,
      o.status,o.updatedAt FROM update_targets t LEFT JOIN operations o ON o.id=t.operation
      WHERE plan=? ORDER BY ordinal`).all(id);
  }
  stop(id,reason){
    const p=this.p,now=p.clock();
    const r=p.sql("UPDATE update_plans SET state='stopped',reason=?,checkedAt=?,untilAt=NULL WHERE id=? AND "+running)
      .run(reason,now,id);
    if(!r.changes)return;
    p.sql(`UPDATE operations SET status='cancelled',updatedAt=?,message='分阶段升级已停止，未下发'
      WHERE status='queued' AND id IN (SELECT operation FROM update_targets WHERE plan=?)`).run(now,id);
    p.event('停止分阶段升级',id+' · '+reason);
  }
  cancel(actor,id){
    const p=this.p;
    check(!p.demo&&p.access?.identity(actor)?.role==='admin','管理员身份已变化',403);
    return p.transaction(()=>{
      check(validId(id)&&p.sql('SELECT 1 FROM update_plans WHERE id=? AND '+running).get(id),'发布计划已结束',409);
      this.stop(id,actor+' 手动停止');return {ok:true};
    });
  }
  stats(plan){
    return this.p.sql(`SELECT count(*) total,coalesce(sum(a.outcome='succeeded'),0) successes
      FROM update_targets t JOIN job_attempts a ON a.node=t.node AND a.startedAt>=t.verified
      WHERE t.plan=? AND a.outcome<>'running' AND a.endedAt<=?`)
      .get(plan.id,['applying','observing'].includes(plan.state)?this.p.clock():plan.checkedAt);
  }
  inspect(plan,targets,nodes,s,now){
    const p=this.p;
    this.guard(plan.actor);
    if(now<plan.checkedAt||now-plan.checkedAt>gap)fail('调度监测中断或时钟变化，请核查后重新制定计划');
    if(s.kind==='worker.update'){
      const release=p.workerReleases?.current();
      if(release?.version!==s.version||release.sha256!==s.sha256)fail('已签名的目标包已变化');
    }
    for(const t of targets){
      const n=nodes.get(t.node),m=n?.machine;
      if(t.operation&&!['queued','running','done'].includes(t.status))fail(t.node+' 升级中断、回退或结果待核查');
      if(t.status==='running')continue; // Gateway and Worker may be deliberately offline.
      if(t.phase>plan.phase)continue;
      const reason=t.status==='done'?ready(n,s,now):eligible(n,s,now);
      if(reason)fail(t.node+' · '+reason);
      if(baseline(n)!==t.baseline)fail(t.node+' 身份、智能体、模型或可用技能发生变化');
      const version=s.kind==='worker.update'?n.workerVersion:m.version;
      if(t.status==='done'){
        if(version!==s.version)fail(t.node+' 运行版本未通过复核');
        if(s.kind==='upgrade'){
          const proof=m.upgradeCheck;
          if(!proof?.healthy||proof.split||proof.pending||proof.cliVersion!==s.version||
            proof.gatewayVersion!==s.version||!t.verified&&Math.abs(now-proof.checkedAt)>120000)
            fail(t.node+' CLI 与 Gateway 缺少一致的升级证据');
        }
      }else if(version!==t.beforeVersion)fail(t.node+' 当前版本已变化');
    }
    const stats=this.stats(plan);
    if(stats.total&&100*stats.successes<s.minSuccess*stats.total)fail('升级后的任务成功率低于停止线');
  }
  // Called between selecting an operation and marking it as running, in the
  // same transaction. A failed peer must stop a second dispatch before tick().
  canSend(operation){
    const p=this.p;
    const plan=p.sql('SELECT u.* FROM update_plans u JOIN update_targets t ON u.id=t.plan WHERE t.operation=?').get(operation);
    if(!plan)return true;
    if(plan.state!=='applying')return false;
    try{
      this.inspect(plan,this.targets(plan.id),byNode(p),JSON.parse(plan.spec),p.clock());
      return true;
    }catch(err){
      if(!err.status)throw err;
      this.stop(plan.id,err.message);return false;
    }
  }
  advance(id){
    const p=this.p,now=p.clock();
    const plan=p.sql('SELECT * FROM update_plans WHERE id=? AND '+running).get(id);
    if(!plan)return;
    const s=JSON.parse(plan.spec),targets=this.targets(id),nodes=byNode(p);
    this.inspect(plan,targets,nodes,s,now);
    const phase=targets.filter(t=>t.phase===plan.phase);
    const verify=p.sql('UPDATE update_targets SET verified=? WHERE plan=? AND node=?');
    for(const t of phase)if(t.status==='done'&&!t.verified)verify.run(now,id,t.node);
    // A gap longer than one minute never counts toward an observation period.
    if(now-plan.checkedAt>=10000)p.sql('UPDATE update_plans SET checkedAt=? WHERE id=?').run(now,id);
    if(plan.state==='observing'){
      if(now<plan.untilAt)return;
      if(phase.some(t=>nodes.get(t.node).lastSeen<plan.untilAt))return;
      if(plan.phase+1===s.phases.length){
        p.sql("UPDATE update_plans SET state='done',checkedAt=?,untilAt=NULL WHERE id=?").run(now,id);
        p.event('分阶段升级完成',id+' · '+s.version);
      }else{
        p.sql("UPDATE update_plans SET state='applying',checkedAt=?,phase=phase+1,untilAt=NULL WHERE id=?").run(now,id);
        p.event('通过升级观察',id+' · 第 '+(plan.phase+1)+' 阶段');
      }
      return;
    }
    if(phase.every(t=>t.status==='done')){
      const until=now+s.phases[plan.phase].minutes*60000;
      p.sql("UPDATE update_plans SET state='observing',checkedAt=?,untilAt=? WHERE id=?").run(now,until,id);
      p.event('开始升级观察',id+' · 第 '+(plan.phase+1)+' 阶段');
      return;
    }
    if(phase.some(t=>['running','queued'].includes(t.status)))return;
    const next=phase.filter(t=>!t.operation).slice(0,3);
    check(next.length,'升级阶段记录不完整',409);
    const args=s.kind==='upgrade'?{version:s.version}:{version:s.version,sha256:s.sha256};
    const result=p.fleet.submit({nodes:next.map(t=>t.node),kind:s.kind,args,requestId:randomUUID()},
      {role:'admin',id:plan.actor},undefined,id);
    const record=p.sql('UPDATE update_targets SET operation=?,batch=? WHERE plan=? AND node=?');
    next.forEach((t,i)=>record.run(result.ids[i],result.batchId,id,t.node));
    p.sql('UPDATE update_plans SET checkedAt=? WHERE id=?').run(now,id);
  }
  tick(){
    const p=this.p;
    for(const {id} of p.sql('SELECT id FROM update_plans WHERE '+running).all()){
      try{p.transaction(()=>this.advance(id));}
      catch(e){
        if(p.storageIncident)throw e;
        p.transaction(()=>this.stop(id,e.status?e.message:'发布监测出现异常，请核对执行记录'));
        if(!e.status)throw e;
      }
    }
  }
  list(offset=0){
    check(range(offset,0,1000000),'页码无效');
    const p=this.p;
    const now=p.clock(),worker=p.workerReleases?.current()||null;
    const machines=p.nodes({readOnly:true}).filter(n=>n.machine&&!n.mock).map(n=>{
      const m=n.machine,reason=ready(n,{cpu:100,memory:100},now);
      const blocked=reason||(this.reserved(n.id)||n.maintenance?'存在未完成计划或运维':'');
      return {id:n.id,blocked,worker:!blocked&&!!worker&&!!m.workerUpdate?.enabled&&newerWorker(n.workerVersion,worker.version),
        openclaw:blocked||!m.managed?[]:(m.upgradeVersions||[]).filter(v=>newerOpenClaw(m.version,v))};
    });
    return {now,runtime:process.versions.node,worker,machines,total:p.sql('SELECT count(*) n FROM update_plans').get().n,
      items:p.sql('SELECT * FROM update_plans ORDER BY rowid DESC LIMIT 10 OFFSET ?').all(offset).map(r=>{
        const {request,revision,spec,...item}=r;
        return {...item,spec:JSON.parse(spec),stats:this.stats(r),
          targets:this.targets(r.id).map(({baseline,...t})=>t)};
      })};
  }
}
