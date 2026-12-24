import {createHash,randomUUID} from 'node:crypto';
import {check,validId} from './pool.mjs';
import {managementIssue,newAgentId,routeId} from './managed-operations.mjs';
import {maxWorkerLabels,agentInventoryLimit} from './protocol.mjs';
import {only} from './device-settings.mjs';
import {containsSensitiveText} from './templates.mjs';

const digest=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const target=(n,a)=>digest([n.id,n.machine.fingerprint,n.department,a]);
const active="('waiting','sent','verify')";
const clean=(s,n)=>typeof s==='string'&&s.length<=n&&s.trim()===s&&!/[\p{Cc}\p{Cf}]/u.test(s)&&s.isWellFormed()&&!containsSensitiveText(s);
function specs(a){
  return {agent:a.agent,...(a.model?{model:a.model}:{})};
}
function eligible(p,n,row,count=0){
  const m=n?.machine,d=m?.delegation;
  return n?.online&&p.enabled.has(n.id)&&!n.mock&&!n.setupPending&&!n.maintenance&&!n.paused&&!n.active&&m?.managed&&
    m.fingerprint&&d&&m.ready&&m.gateway&&!m.inventoryOverflow&&m.agents.length+count<agentInventoryLimit(false)&&
    (d.allowedAgents.includes(row.agent)||d.allowedAgents.length+count<maxWorkerLabels)&&
    Math.abs(p.clock()-m.checkedAt)<90000&&!managementIssue(m,'agent.add',specs(row))&&
    !p.sql("SELECT 1 FROM agent_transfers WHERE target=? AND member=? AND stage IN ('creating','skills')").get(n.id,row.agent)&&
    !p.sql('SELECT 1 FROM staff_profiles WHERE identity=?').get(digest([n.id,row.agent,m.fingerprint,n.department||'']))&&
    !p.sql('SELECT 1 FROM agent_policies WHERE node=? AND agent=?').get(n.id,row.agent);
}
export class Staffing{
  constructor(p){
    this.p=p;p.staffing=this;
    p.db.exec(`CREATE TABLE IF NOT EXISTS staff_plans(
      id TEXT PRIMARY KEY,batch TEXT,actor TEXT,node TEXT,agent TEXT,spec TEXT,identity TEXT,state TEXT,
      operation TEXT,note TEXT,created INTEGER,updated INTEGER);
      CREATE TABLE IF NOT EXISTS staff_duty_batches(batch TEXT PRIMARY KEY);
      CREATE INDEX IF NOT EXISTS staff_operation ON staff_plans(operation);
      CREATE INDEX IF NOT EXISTS staff_batches ON staff_plans(batch);
      CREATE INDEX IF NOT EXISTS staff_active ON staff_plans(state,node);
      CREATE UNIQUE INDEX IF NOT EXISTS staff_target ON staff_plans(node,agent) WHERE state IN ${active};
      CREATE TRIGGER IF NOT EXISTS staff_cancel_node AFTER DELETE ON inventory BEGIN
        UPDATE staff_plans SET state='stopped',note='设备已移除' WHERE node=OLD.node AND state IN ${active};
      END;`);
  }
  assistant(r,n){
    if(!this.p.sql('SELECT 1 FROM staff_duty_batches WHERE batch=?').get(r.batch))return false;
    const policy=this.p.duty?.config().policy;
    const authorized=policy?.enabled&&policy.grants.includes('agent.add')&&policy.grants.includes('staff.provision')&&
      policy.scope.some(s=>s.id===n.id&&s.identity===digest([n.id,n.machine?.fingerprint,n.department||'']));
    return authorized?'approved':'revoked';
  }
  allowDelivery(op,node,m){
    const p=this.p,row=p.sql('SELECT * FROM staff_plans WHERE operation=?').get(op.id);
    if(!row)return true;
    const department=p.sql('SELECT department FROM inventory WHERE node=?').get(node)?.department;
    if(this.assistant(row,{id:node,machine:m,department})!=='revoked'&&row.state==='sent'&&row.node===node&&m?.delegation&&p.access.identity(row.actor)?.role==='admin'&&
      target({id:node,machine:m,department},row.agent)===row.identity)return true;
    p.sql("UPDATE operations SET status='cancelled',message='员工创建身份或授权已变化',updatedAt=? WHERE id=? AND status='queued'").run(p.clock(),op.id);
    this.update(row,'stopped','设备、登记或管理员授权已变化');
    return false;
  }
  holds(){
    return new Set(this.p.sql("SELECT node,agent FROM staff_plans WHERE state IN ('sent','verify')").all().map(x=>x.node+'/'+x.agent));
  }
  options(){
    const p=this.p;
    const nodes=p.nodes({readOnly:true}).filter(n=>!n.mock&&n.machine?.managed&&p.enabled.has(n.id)&&n.machine.delegation)
      .map(n=>({id:n.id,name:n.name,department:n.department,online:n.online,create:n.machine.delegation.create,
        allowed:n.machine.delegation.allowedAgents,
        models:[...new Set([...n.machine.delegation.allowedModels,...(n.machine.delegation.models?n.machine.delegation.availableModels:[])])]}));
    const plans=p.sql(`SELECT s.id,s.batch,s.actor,s.node,s.agent,s.state,s.operation,s.note,s.updated,o.status operationState
      FROM staff_plans s LEFT JOIN operations o ON o.id=s.operation WHERE s.state IN ${active}
        OR s.batch IN (SELECT batch FROM staff_plans ORDER BY created DESC,rowid DESC LIMIT 60)
      ORDER BY s.created DESC,s.rowid`).all();
    return {nodes,plans};
  }
  preview(d,scope={}){
    const p=this.p,{department,rows}=d;
    check(only(d,['department','rows'])&&clean(department,64)&&Array.isArray(rows)&&rows.length>=1&&rows.length<=30,'请为同一部门准备 1 至 30 个智能体');
    const nodes=(scope.nodes||p.nodes({readOnly:true})).filter(n=>n.department===department);
    const roles=scope.roles||p.organization.list().positions.filter(x=>x.department===department&&!x.archived);
    const reserved=new Set(p.sql('SELECT DISTINCT node FROM staff_plans WHERE state IN '+active).all().map(r=>r.node));
    const assigned=new Set(),loads=new Map(),plan=[];
    for(const row of rows){
      check(only(row,['node','agent','name','role','duties','model'])&&newAgentId(row.agent)&&clean(row.name,64)&&row.name&&clean(row.duties,480)&&
        (row.node===''||validId(row.node))&&(row.model===''||routeId(row.model))&&(row.role===''||roles.some(x=>x.id===row.role)),
        '请核对岗位、姓名、模型和小写字母开头的新 ID');
      const score=n=>((loads.get(n.id)||0)+n.active)/Math.max(1,n.slots)+n.memory/100+n.cpu/200;
      const n=nodes.filter(n=>(!row.node||row.node===n.id)&&!reserved.has(n.id)&&!assigned.has(n.id+'/'+row.agent)&&
        eligible(p,n,row,loads.get(n.id)||0)).sort((a,b)=>score(a)-score(b)||a.id.localeCompare(b.id))[0];
      check(n,'没有可创建 '+row.agent+' 的空闲受管设备，请核对部门、本机授权和现有 ID',409);
      assigned.add(n.id+'/'+row.agent);loads.set(n.id,(loads.get(n.id)||0)+1);
      plan.push({...row,node:n.id,department,identity:target(n,row.agent)});
    }
    return {plan,revision:digest(plan)};
  }
  commit(u,d){
    check(only(d,['spec','revision','confirmed'])&&d.confirmed===true&&d.spec,'请预览并确认实际设备和岗位');
    const p=this.p,{plan,revision}=this.preview(d.spec);
    check(d.revision===revision,'设备或自动分配结果已变化，请重新预览',409);
    const id=randomUUID(),now=p.clock();
    for(const row of plan)p.sql("INSERT INTO staff_plans VALUES(?,?,?,?,?,?,?,'waiting','','',?,?)")
      .run(randomUUID(),id,u.id,row.node,row.agent,JSON.stringify(row),row.identity,now,now);
    return {id};
  }
  stop(u,d){
    check(validId(d.batch)&&d.confirmed===true,'请确认停止未提交的创建任务');
    const p=this.p;
    const stopped=p.sql("UPDATE staff_plans SET state='stopped',note='管理员停止',updated=? WHERE batch=? AND state='waiting'").run(p.clock(),d.batch).changes;
    check(stopped,'该批次已没有等待项',409);
    return {id:d.batch,stopped};
  }
  update(r,state,note='',operation=r.operation){
    this.p.sql('UPDATE staff_plans SET state=?,note=?,operation=?,updated=? WHERE id=?').run(state,note,operation,this.p.clock(),r.id);
  }
  advance(r,n){
    const p=this.p,row=JSON.parse(r.spec),actor=p.access.identity(r.actor),now=p.clock();
    if(!n?.machine?.fingerprint||target(n,r.agent)!==r.identity||actor?.role!=='admin')
      return this.update(r,'stopped','发起人、设备身份或部门已变化，请核对运维记录');
    if(r.state==='waiting'){
      const duty=this.assistant(r,n);
      if(duty==='revoked')return this.update(r,'stopped','值班助手权限或范围已变化');
      if(now-r.created>3600000)return this.update(r,'stopped','等待超过一小时，请重新预览');
      if(n.maintenance||n.active||!n.online)return;
      if(!eligible(p,n,row))return this.update(r,'stopped','当前设备或本机授权不再满足创建条件');
      if(row.role&&!p.organization.list().positions.some(x=>x.id===row.role&&x.department===row.department&&!x.archived))return this.update(r,'stopped','岗位已归档');
      const task=p.fleet.submit({nodes:[r.node],kind:'agent.add',args:specs(row),requestId:randomUUID()},actor);
      if(duty)this.p.duty.register(task.ids[0],r.node,r.actor,false);
      this.update(r,'sent','',task.ids[0]);
      return;
    }
    const op=p.sql('SELECT status,updatedAt FROM operations WHERE id=?').get(r.operation);
    if(['pending','queued','running'].includes(op?.status))return;
    if(op?.status!=='done')return this.update(r,'failed','创建未获成功回执，请核查运维记录');
    const agent=n.machine.agents.find(a=>a.id===r.agent);
    if(!agent||!n.online||row.model&&agent.model!==row.model){
      if(now-op.updatedAt>300000)return this.update(r,'failed','未收到匹配清单，请核对设备和模型');
      if(r.state!=='verify')this.update(r,'verify','等待设备清单和模型确认');
      return;
    }
    if(p.sql('SELECT 1 FROM agent_policies WHERE node=? AND agent=?').get(n.id,agent.id))
      return this.update(r,'failed','目标已存在单独设置，未覆盖');
    p.staff.created(actor,n,agent,row);
    this.update(r,'done','已核对设备清单，实际接单仍受调度策略限制');
  }
  tick(){
    const p=this.p;
    const pending=p.sql('SELECT * FROM staff_plans WHERE state IN '+active+' ORDER BY rowid').all();
    if(!pending.length)return;
    const nodes=new Map(p.nodes({readOnly:true}).map(n=>[n.id,n])),seen=new Set();
    for(const r of pending){
      if(seen.has(r.node))continue;
      seen.add(r.node);
      try{p.transaction(()=>{p.ensureIntake();this.advance(r,nodes.get(r.node));});}
      catch(e){
        if(!e.status)throw e;
        p.transaction(()=>this.update(r,'failed','条件已变化，请重新核对设备和运维记录'));
      }
    }
  }
}
