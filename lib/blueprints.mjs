import {validSkillName as skill} from './protocol.mjs';
import {randomUUID,createHash} from 'node:crypto';
import {check,validId} from './pool.mjs';
import {checkPositions} from './organization.mjs';

const fields=(body,keys)=>body&&typeof body==='object'&&!Array.isArray(body)&&
  Object.keys(body).length===keys.length&&keys.every(k=>Object.hasOwn(body,k));
const role=x=>validId(x)&&!['constructor','prototype','__proto__'].includes(x);
const group=(items,valid)=>Array.isArray(items)&&items.length<=32&&items.every(valid)&&new Set(items).size===items.length;
const same=(a,b)=>a.length===b.length&&a.every(v=>b.includes(v));
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const pair=(node,agent)=>node+'/'+agent;
const counts=()=>({assigned:0,drift:0,unavailable:0});
const defaults=()=>({paused:false,roles:[],limit:null});
function positionConflict(pool,department,roles){
  try{checkPositions(pool,department,roles);return '';}
  catch(error){if(error.status===409)return error.message;throw error;}
}
const summary=(state,view)=>{
  state.assigned++;
  if(view.differences.length)state.drift++;
  if(view.blocked.length)state.unavailable++;
};

// A blueprint describes controller routing only. Skills are verified, never installed or granted.
// No machine credentials, workspace paths or worker commands are stored in a rollout.
export class Blueprints {
  constructor(p){
    this.p=p;
    p.db.exec(`CREATE TABLE IF NOT EXISTS blueprints (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, nameKey TEXT NOT NULL UNIQUE, roles TEXT NOT NULL,
      cap INTEGER, skills TEXT NOT NULL, creator TEXT NOT NULL, createdAt INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS blueprint_members (
        node TEXT,agent TEXT,planId TEXT NOT NULL,changeId TEXT NOT NULL,PRIMARY KEY(node,agent));
      CREATE INDEX IF NOT EXISTS blueprint_assigned ON blueprint_members(planId);
      CREATE TABLE IF NOT EXISTS blueprint_changes (
        id TEXT PRIMARY KEY,planId TEXT NOT NULL,name TEXT NOT NULL,actor TEXT NOT NULL,
        at INTEGER NOT NULL,previous TEXT NOT NULL,undoneAt INTEGER,undoneBy TEXT,archived INTEGER DEFAULT 0);
      CREATE TABLE IF NOT EXISTS agent_policy_epochs (
        node TEXT,agent TEXT,epoch INTEGER NOT NULL,PRIMARY KEY(node,agent));`);
    // Existing immutable plans start at revision 1. A rollout keeps its
    // original definition even when the plan changes or is later removed.
    const has=p.sql('SELECT 1 FROM pragma_table_info(?) WHERE name=?');
    for(const [table,column,type] of [
      ['blueprints','revision','INTEGER NOT NULL DEFAULT 1'],
      ['blueprints','updatedBy','TEXT'],['blueprints','updatedAt','INTEGER'],
      ['blueprint_changes','applied','TEXT']
    ])if(!has.get(table,column))p.db.exec('ALTER TABLE '+table+' ADD COLUMN '+column+' '+type);
    // Even a manual edit that returns to the same visible values invalidates an old rollback.
    for(const table of ['agent_policies','blueprint_members'])for(const verb of ['INSERT','UPDATE','DELETE']){
      const row=verb==='DELETE'?'OLD':'NEW';
      const prefix=table==='agent_policies'?'agent_policy_':'blueprint_assignment_';
      p.db.exec('CREATE TRIGGER IF NOT EXISTS '+prefix+verb+' AFTER '+verb+' ON '+table+' BEGIN '+
        'INSERT INTO agent_policy_epochs VALUES('+row+'.node,'+row+'.agent,1) '+
        'ON CONFLICT(node,agent) DO UPDATE SET epoch=epoch+1; END;');
    }
    this.invalidate=p.sql('INSERT INTO agent_policy_epochs VALUES(?,?,1) ON CONFLICT(node,agent) DO UPDATE SET epoch=epoch+1');
    p.blueprints=this;
  }
  // Even an agent with default settings can disappear and be recreated under
  // the same ID. A missing observation invalidates previews, never grants access.
  observeRoster(node,previous,current){
    if(!previous)return;
    const reported=new Set(current.agents.map(a=>a.id));
    for(const a of JSON.parse(previous).agents??[])if(!reported.has(a.id))this.invalidate.run(node,a.id);
  }
  definition(body,editing=false){
    const keys=['name','roles','limit','skills'];
    if(editing)keys.push('revision');
    check(fields(body,keys),'请核对方案名称、路由角色、并发上限和技能要求');
    const {name,roles,limit,skills}=body;
    check(typeof name==='string'&&name.length<=40&&name.trim()&&name.isWellFormed()&&!/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(name),'方案名称应为 1 到 40 个字符');
    check(group(roles,role)&&group(skills,skill),'角色和技能分别最多 32 项，不能重复，请检查格式');
    check(limit===null||Number.isInteger(limit)&&limit>=1&&limit<=64,'并发上限应为 1 到 64 或跟随设备');
    return {name:name.trim(),roles,limit,skills,key:name.normalize('NFKC').trim().replace(/\s+/gu,' ').toLowerCase()};
  }
  create(body,user){
    const p=this.p,{name,roles,limit,skills,key}=this.definition(body);
    check(p.sql('SELECT count(*) n FROM blueprints').get().n<50,'集群最多保留 50 个岗位方案，请先清理未使用的方案',409);
    const id=randomUUID(),createdAt=p.clock();
    check(p.sql('INSERT INTO blueprints(id,name,nameKey,roles,cap,skills,creator,createdAt) VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(nameKey) DO NOTHING')
      .run(id,name,key,JSON.stringify(roles),limit,JSON.stringify(skills),user.id,createdAt).changes,'已有同名岗位方案',409);
    p.access.audit(user,'blueprints/create',id);
    return {id,name,roles,limit,skills,creator:user.id,createdAt,revision:1,updatedAt:null,updatedBy:null,...counts()};
  }
  current(id,revision){
    check(Number.isSafeInteger(revision)&&revision>0,'请提交方案的当前版本');
    const plan=this.plans().get(id);
    check(plan,'岗位方案不存在',404);
    check(plan.revision===revision,'岗位方案已更新，请重新核对当前版本',409);
    return plan;
  }
  update(id,body,user){
    const p=this.p,{name,roles,limit,skills,key}=this.definition(body,true);
    const old=this.current(id,body.revision);
    check(old.name!==name||old.limit!==limit||!same(old.roles,roles)||!same(old.skills,skills),'岗位方案没有变化');
    this.preserve(old);
    check(p.sql(`UPDATE OR IGNORE blueprints SET name=?,nameKey=?,roles=?,cap=?,skills=?,
      updatedAt=?,updatedBy=?,revision=revision+1 WHERE id=? AND revision=?`)
      .run(name,key,JSON.stringify(roles),limit,JSON.stringify(skills),p.clock(),user.id,id,old.revision).changes,
      '已有同名岗位方案',409);
    p.access.audit(user,'blueprints/update',id);
    // A definition change never writes an agent policy. Differences become
    // visible for explicit review, including targets in other departments.
    return this.preview(id).plan;
  }
  preserve({id,roles,limit,skills,revision}){
    // Legacy rows had no applied specification, but their original plan
    // was immutable. Capture it before the first edit or removal.
    if(revision===1)this.p.sql('UPDATE blueprint_changes SET applied=? WHERE planId=? AND applied IS NULL')
      .run(JSON.stringify({roles,limit,skills,revision}),id);
  }
  plans(){
    return new Map(this.p.sql('SELECT id,name,roles,cap,skills,creator,createdAt,revision,updatedAt,updatedBy FROM blueprints ORDER BY rowid DESC').all()
      .map(({cap,roles,skills,...r})=>[r.id,{...r,roles:JSON.parse(roles),skills:JSON.parse(skills),limit:cap,...counts()}]));
  }
  remove(id,body,user){
    const legacy=fields(body,[]);
    check(legacy||fields(body,['revision']),'请核对方案版本');
    const plan=this.current(id,legacy?1:body.revision);
    check(!this.p.sql('SELECT 1 FROM blueprint_members WHERE planId=?').get(id),'请先解除此方案的全部关联',409);
    this.preserve(plan);
    check(this.p.sql('DELETE FROM blueprints WHERE id=?').run(id).changes,'岗位方案不存在',404);
    this.p.access.audit(user,'blueprints/delete',id);
    return {ok:true};
  }
  // Build one consistent view for the preview, telemetry and the transactional recheck.
  snapshot(nodes=this.p.nodes()){
    const p=this.p, now=p.clock(), policies=p.fleet.policies(),plans=this.plans();
    const members=new Map(p.sql('SELECT * FROM blueprint_members ORDER BY node,agent').all().map(m=>[pair(m.node,m.agent),m]));
    const epochs=new Map(p.sql('SELECT * FROM agent_policy_epochs').all().map(r=>[pair(r.node,r.agent),r.epoch]));
    const targets=new Map(),positionChecks=new Map();
    for(const n of nodes){
      const m=n.machine;
      const filters=[n.allowedAgents,policies['*']?.allowedAgents,policies[n.group]?.allowedAgents].filter(Boolean);
      const key=hash([m?.fingerprint,n.department,n.group,n.allowedAgents,policies['*'],policies[n.group]]);
      const reported=new Set(n.reportedAgents);
      for(const a of m?.agents||[]){
        const k=pair(n.id,a.id);
        if(targets.has(k)){targets.get(k).blocked.push('智能体 ID 重复，请先核对设备清单');continue;}
        const blocked=[],notes=[];
        if(!n.online)blocked.push('设备离线');
        if(n.setupPending)blocked.push('设备接入配置待确认');
        if(n.delivery?.blocked)blocked.push('执行端结果回传受阻');
        if(n.maintenance)blocked.push('设备正在维护或等待电源操作确认');
        if(!m.checkedAt||Math.abs(now-m.checkedAt)>=90000)blocked.push('设备探测已过期');
        if(!m.ready||!m.gateway)blocked.push('OpenClaw 未就绪');
        if(!reported.has(a.id))blocked.push('Worker 未允许此智能体');
        if(filters.some(list=>!list.includes(a.id)))blocked.push('设备、全局或分组策略限制了此智能体');
        if(n.paused)notes.push('设备将保持暂停');
        if(a.policy.paused)notes.push('智能体将保持暂停');
        if(a.active)notes.push('运行中的任务继续执行');
        targets.set(k,{node:n.id,agent:a.id,agentName:a.name||'',department:n.department,policy:a.policy,active:a.active,skills:a.skills,blocked,notes,slots:n.slots,nodePaused:n.paused,
          context:key,epoch:epochs.get(k)||0,member:members.get(k),positionChecks});
      }
    }
    // Missing targets stay visible, so an administrator can detach them without a healthy Worker.
    for(const [key,member] of members)if(!targets.has(key)){
      targets.set(key,{node:member.node,agent:member.agent,member,policy:defaults(),active:0,blocked:['设备或智能体已不在清单中'],notes:[],missing:true});
    }
    return {plans,members,targets};
  }
  compare(plan,t,includeVersion=true){
    const {node,agent,policy,active,member}=t;
    const assigned=member?.planId===plan.id;
    const differences=[],blocked=[...t.blocked],notes=[...t.notes];
    if(member&&!assigned)blocked.push('已关联其他岗位方案，请先解除关联');
    if(t.missing)differences.push('目标已缺失');
    else{
      // Many agents can share the same role in a department. Only reuse
      // checks within this snapshot, never across authorization changes.
      const key=JSON.stringify([plan.id,t.department]);
      if(!t.positionChecks.has(key))t.positionChecks.set(key,positionConflict(this.p,t.department,plan.roles));
      const conflict=t.positionChecks.get(key);
      if(conflict)blocked.push(conflict);
      if(!same(policy.roles,plan.roles))differences.push('路由角色不同');
      if(policy.limit!==plan.limit)differences.push('并发上限不同');
      if(plan.limit>t.slots)notes.push('当前受设备并发上限 '+t.slots+' 限制');
      const missing=plan.skills.filter(name=>!t.skills?.some(item=>item.name===name&&item.enabled&&item.eligible===true));
      if(missing.length){
        const note='所需技能不可用或未核实 · '+missing.join('、');
        differences.push(note);
        blocked.push(note);
      }
    }
    const version=includeVersion?hash([plan.id,plan.revision,node,agent,t.agentName,t.context,t.epoch,member?.changeId,policy,blocked,
      t.nodePaused,t.slots]):undefined;
    return {node,agent,agentName:t.agentName||'',department:t.department||'',version,...policy,active,assigned,missing:!!t.missing,differences,blocked,notes};
  }
  summary(nodes){
    const result=counts();
    if(!this.p.sql('SELECT 1 FROM blueprint_members LIMIT 1').get())return result;
    const {plans,members,targets}=this.snapshot(nodes);
    for(const [key,item] of members)summary(result,this.compare(plans.get(item.planId),targets.get(key),false));
    return result;
  }
  preview(id){
    const snapshot=this.snapshot(),plan=snapshot.plans.get(id);
    check(plan,'岗位方案不存在',404);
    const targets=[];
    for(const t of snapshot.targets.values()){
      if(t.missing&&t.member.planId!==id)continue;
      const v=this.compare(plan,t);
      v.boundName=snapshot.plans.get(t.member?.planId)?.name||null;
      if(v.assigned)summary(plan,v);
      targets.push(v);
    }
    return {plan,targets};
  }
  checkUndo(row,previous,snapshot){
    if(row.undoneAt!==null)return '已回退';
    if(row.archived)return '灾备恢复前的批次已归档';
    if(!snapshot.plans.has(row.planId))return '方案已删除';
    for(const old of previous){
      const key=pair(old.node,old.agent),t=snapshot.targets.get(key);
      if(!t||t.member?.changeId!==row.id||t.member.planId!==row.planId)return key+' 已解除关联或已有新批次';
      if(t.blocked.length)return key+' · '+t.blocked[0];
      if(t.context!==old.context||t.epoch!==old.epoch)return key+' 的设置或资源池已变化';
      const conflict=positionConflict(this.p,t.department,old.policy.roles);
      if(conflict)return key+' · '+conflict;
    }
    return '';
  }
  list(page=1){
    check(Number.isSafeInteger(page)&&page>=1,'请核对应用记录页码');
    const snapshot=this.snapshot();
    const {plans,members,targets}=snapshot;
    for(const [key,item] of members){
      const plan=plans.get(item.planId);
      summary(plan,this.compare(plan,targets.get(key),false));
    }
    const total=this.p.sql('SELECT count(*) n FROM blueprint_changes').get().n;
    const pages=Math.max(1,Math.ceil(total/20));
    page=Math.min(page,pages);
    const changes=this.p.sql('SELECT * FROM blueprint_changes ORDER BY rowid DESC LIMIT 20 OFFSET ?').all((page-1)*20).map(row=>{
      const previous=JSON.parse(row.previous);
      const reason=this.checkUndo(row,previous,snapshot);
      const items=previous.map(({node,agent,policy,member})=>({node,agent,roles:policy.roles,limit:policy.limit,assigned:!!member}));
      const {id,actor,at,name,planId,undoneAt,undoneBy}=row;
      const applied=row.applied?JSON.parse(row.applied):null;
      return {id,planId,name,actor,at,applied,count:items.length,undoneAt,undoneBy,canUndo:!reason,reason,targets:items};
    });
    return {plans:[...plans.values()],changes,page,pages,total};
  }
  change(id,verb,body,user){
    const p=this.p;
    check(fields(body,['targets'])&&Array.isArray(body.targets)&&body.targets.length>0&&body.targets.length<=50,
      '请选择 1 到 50 个智能体');
    const keys=new Set();
    for(const item of body.targets){
      check(fields(item,['node','agent','version'])&&validId(item.node)&&role(item.agent)&&
        typeof item.version==='string'&&/^[a-f0-9]{64}$/.test(item.version),'目标或预览版本无效');
      const key=pair(item.node,item.agent);
      check(!keys.has(key),'同一智能体不能重复选择');
      keys.add(key);
    }
    const snapshot=this.snapshot(),plan=snapshot.plans.get(id);
    check(plan,'岗位方案不存在',404);
    const selected=[];
    for(const {node,agent,version} of body.targets){
      const key=pair(node,agent),t=snapshot.targets.get(key);
      const v=t&&this.compare(plan,t);
      check(v&&v.version===version,key+' 已变化，请刷新方案后重新勾选',409);
      if(verb==='detach')check(v.assigned,key+' 已没有关联此方案',409);
      else{
        check(!v.blocked.length,key+' · '+v.blocked[0],409);
        if(v.assigned&&!v.differences.length)continue;
      }
      selected.push(t);
    }
    const batch=selected.length?randomUUID():null;
    const log=t=>p.access.audit(user,'blueprints/'+id+'/'+batch+'/'+verb,pair(t.node,t.agent));
    if(verb==='detach'){
      for(const t of selected){
        p.sql('DELETE FROM blueprint_members WHERE node=? AND agent=?').run(t.node,t.agent);
        log(t);
      }
      return {changed:selected.length};
    }
    const changeId=batch,previous=[];
    const epoch=p.sql('SELECT epoch FROM agent_policy_epochs WHERE node=? AND agent=?');
    for(const t of selected){
      const {node,agent,policy,context}=t;
      checkPositions(p,t.department,plan.roles);
      if(!same(plan.roles,policy.roles)||plan.limit!==policy.limit){
        p.fleet.agentSettings(node,agent,{roles:plan.roles,limit:plan.limit,paused:policy.paused,expected:policy},user.id);
      }
      p.sql('INSERT OR REPLACE INTO blueprint_members VALUES(?,?,?,?)').run(node,agent,id,changeId);
      previous.push({node,agent,policy,context,member:t.member||null,epoch:epoch.get(node,agent)?.epoch||0});
      log(t);
    }
    if(changeId){
      const {roles,skills,limit,revision}=plan;
      p.sql('INSERT INTO blueprint_changes(id,planId,name,actor,at,previous,applied) VALUES(?,?,?,?,?,?,?)')
        .run(changeId,id,plan.name,user.id,p.clock(),JSON.stringify(previous),JSON.stringify({roles,skills,limit,revision}));
    }
    return {changed:selected.length,unchanged:keys.size-selected.length,changeId};
  }
  undo(id,body,user){
    const p=this.p;
    check(fields(body,['changeId'])&&validId(body.changeId),'请指定需要回退的批次');
    const row=p.sql('SELECT * FROM blueprint_changes WHERE id=? AND planId=?').get(body.changeId,id);
    check(row,'找不到此批次',404);
    const previous=JSON.parse(row.previous),snapshot=this.snapshot();
    const reason=this.checkUndo(row,previous,snapshot);
    check(!reason,'无法回退，'+reason,409);
    for(const old of previous){
      const {node,agent,policy,member}=old;
      const target=snapshot.targets.get(pair(node,agent)),current=target.policy;
      checkPositions(p,target.department,policy.roles);
      if(!same(current.roles,policy.roles)||current.limit!==policy.limit){
        p.fleet.agentSettings(node,agent,{...policy,paused:current.paused,expected:current},user.id);
      }
      if(member)p.sql('UPDATE blueprint_members SET changeId=? WHERE node=? AND agent=?').run(member.changeId,node,agent);
      else p.sql('DELETE FROM blueprint_members WHERE node=? AND agent=?').run(node,agent);
      p.access.audit(user,'blueprints/'+id+'/'+row.id+'/undo',pair(node,agent));
    }
    p.sql('UPDATE blueprint_changes SET undoneAt=?,undoneBy=? WHERE id=?').run(p.clock(),user.id,row.id);
    return {changed:previous.length};
  }
  write(id,verb,body,user){
    check(user.role==='admin','只有管理员可修改岗位方案',403);
    return this.p.transaction(()=>{
      if(verb==='create')return this.create(body,user);
      if(verb==='update')return this.update(id,body,user);
      if(verb==='delete')return this.remove(id,body,user);
      if(verb==='undo')return this.undo(id,body,user);
      check(verb==='apply'||verb==='detach','岗位方案操作不存在',404);
      return this.change(id,verb,body,user);
    });
  }
}
