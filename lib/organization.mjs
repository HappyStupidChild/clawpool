import {createHash} from 'node:crypto';
import {check,validId} from './pool.mjs';
import {containsSensitiveText} from './templates.mjs';

const clean=(value,length)=>typeof value==='string'&&value.length<=length&&value===value.trim()&&
  value.isWellFormed()&&!/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value);
export function checkDepartment(pool,department){
  check(clean(department,64),'部门名称须在 64 字以内，不能含首尾空格或不可见字符');
  if(department&&pool.organization)check(!pool.organization.department.get(department)?.archived,'部门已归档，请先恢复部门',409);
}
export function checkPositions(pool,department,roles){
  if(pool.organization)for(const id of roles)
    check(!pool.organization.position.get(department,id)?.archived,'岗位已归档，请先恢复岗位',409);
}

const fields=(body,keys)=>body&&typeof body==='object'&&!Array.isArray(body)&&
  Object.keys(body).length===keys.length&&keys.every(k=>Object.hasOwn(body,k));
const digest=data=>createHash('sha256').update(JSON.stringify(data)).digest('hex');
const pair=(node,agent)=>node+'/'+agent;
const positionId=id=>validId(id)&&!['constructor','prototype'].includes(id);
const initial=id=>({id,name:id,description:'',revision:0,archived:false});
const byName=(a,b)=>a.name.localeCompare(b.name,'zh-CN')||a.id.localeCompare(b.id);
const sensitive=s=>containsSensitiveText(s)||/tk_[a-z0-9_-]{29}/i.test(s);

// The keys already stored in grants, documents and job history are immutable.
// A display name never participates in matching or widens an employee grant.
export class Organization{
  constructor(pool){
    this.p=pool;
    pool.db.exec(`CREATE TABLE IF NOT EXISTS org_departments(
      id TEXT PRIMARY KEY,name TEXT NOT NULL,description TEXT NOT NULL,
      archived INTEGER NOT NULL,revision INTEGER NOT NULL
    ) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS org_positions(
      department TEXT NOT NULL,id TEXT NOT NULL,name TEXT NOT NULL,description TEXT NOT NULL,
      archived INTEGER NOT NULL,revision INTEGER NOT NULL,PRIMARY KEY(department,id)
    ) WITHOUT ROWID`);
    this.department=pool.sql('SELECT * FROM org_departments WHERE id=?');
    this.position=pool.sql('SELECT * FROM org_positions WHERE department=? AND id=?');
    this.policies=pool.sql(`SELECT node,agent,policy,department FROM agent_policies
      JOIN inventory USING(node) ORDER BY node,agent`);
    pool.organization=this;
  }

  // Discover legacy configuration without persisting a row on a read, even
  // when the last reporting Mac temporarily stops listing a configured agent.
  list(nodes=this.p.nodes({readOnly:true}),users=this.p.access.users()){
    const departments=new Map(),positions=new Map();
    const dept=(id,row=initial(id))=>{
      if(!departments.has(id))departments.set(id,{...row,archived:!!row.archived,users:[],nodes:[],positions:[],documents:0});
      return departments.get(id);
    };
    const role=(department,id,row=initial(id))=>{
      const key=JSON.stringify([department,id]);
      if(!positions.has(key)){
        const parent=dept(department);
        if(!row.archived)parent.positions.push(id);
        positions.set(key,{...row,department,archived:!!row.archived,users:[],targets:[]});
      }
      return positions.get(key);
    };
    for(const row of this.p.sql('SELECT * FROM org_departments').iterate())dept(row.id,row);
    for(const row of this.p.sql('SELECT * FROM org_positions').iterate())role(row.department,row.id,row);
    for(const n of nodes)dept(n.department).nodes.push(n.id);
    for(const u of users)if(u.department){
      dept(u.department).users.push(u.id);
      for(const id of u.roles??[])role(u.department,id).users.push(u.id);
    }
    for(const {node,agent,department,policy} of this.policies.iterate())
      for(const id of JSON.parse(policy).roles)role(department,id).targets.push({node,agent});
    for(const r of this.p.sql("SELECT department,count(*) n FROM documents WHERE department<>'' GROUP BY department").iterate())
      dept(r.department).documents=r.n;
    return {departments:[...departments.values()].sort(byName),positions:[...positions.values()].sort(byName)};
  }

  #admin(actor){
    check(!this.p.demo&&actor?.role==='admin'&&this.p.access.identity(actor.id)?.role==='admin',
      '仅正式环境的管理员可管理部门和岗位',403);
  }
  inactive(actor,body){
    this.#admin(actor);
    check(fields(body,['q','page'])&&clean(body.q,64)&&!sensitive(body.q)&&
      Number.isSafeInteger(body.page)&&body.page>0,'请核对检索词和页码，勿输入凭据');
    const where=`FROM members m LEFT JOIN member_profiles f USING(id)
      WHERE m.revokedAt IS NOT NULL AND (instr(lower(m.id),lower(:q)) OR
        instr(lower(m.department),lower(:q)) OR instr(lower(f.displayName),lower(:q)))`;
    const total=this.p.sql('SELECT count(*) n '+where).get({q:body.q}).n;
    const pages=Math.ceil(total/20)||1,page=Math.min(pages,body.page);
    const items=this.p.sql(`SELECT m.id,m.department,m.role,m.revokedAt,coalesce(f.displayName,'') displayName
      ${where} ORDER BY m.revokedAt DESC,m.id LIMIT 20 OFFSET :offset`).all({q:body.q,offset:(page-1)*20});
    return {items,page,pages,total};
  }
  save(actor,kind,body){
    this.#admin(actor);
    const role=kind==='positions';
    check((role||kind==='departments')&&fields(body,['id','name','description','archived','revision',...(role?['department']:[])]),
      '请核对部门或岗位字段');
    const {id,department,name,description,archived,revision}=body;
    check(typeof archived==='boolean'&&Number.isSafeInteger(revision)&&revision>=0,'请核对版本和归档状态');
    check(clean(name,64)&&name&&clean(description,240),'名称限 1 至 64 字，说明限 240 字，请去除首尾空白及不可见字符');
    check(role?positionId(id):clean(id,64)&&id,'部门标识限 64 字，岗位 ID 请用字母或数字开头，支持短横线和下划线');
    check(![id,name,description].some(sensitive),'请移除名称、标识或说明中的邮箱与凭据');
    return this.p.transaction(()=>{
      const {departments,positions}=this.list();
      if(role){
        checkDepartment(this.p,department);
        check(!department||departments.some(d=>d.id===department),'请先创建所属部门',409);
      }
      const current=role?positions.find(r=>r.id===id&&r.department===department):departments.find(d=>d.id===id);
      check(revision===(current?.revision??0),'目录已变化，请刷新后重新核对',409);
      if(archived){
        check(current,'无法归档不存在的条目',404);
        check(!current.users.length,'请先转出关联用户或撤销岗位授权',409);
        if(role)check(!current.targets.length,'请先移除岗位关联的智能体',409);
        else check(!current.nodes.length&&!current.positions.length,'请先移出设备并归档所有岗位',409);
      }
      const args=[id,name,description,+archived,revision+1];
      if(role)this.p.sql(`INSERT INTO org_positions VALUES(?,?,?,?,?,?) ON CONFLICT(department,id)
        DO UPDATE SET name=excluded.name,description=excluded.description,archived=excluded.archived,revision=excluded.revision`)
        .run(department,...args);
      else this.p.sql(`INSERT INTO org_departments VALUES(?,?,?,?,?) ON CONFLICT(id)
        DO UPDATE SET name=excluded.name,description=excluded.description,archived=excluded.archived,revision=excluded.revision`)
        .run(...args);
      const action=archived?'归档':current?.archived?'恢复':revision?'编辑':'登记';
      this.p.access.audit(actor,action+(role?'岗位':'部门'),(role?(department||'未分组')+' / ':'')+id+' · v'+(revision+1));
      return {ok:true,id,revision:revision+1};
    });
  }

  // A policy can be edited and restored, or an agent can disappear and
  // reappear under the same ID. Reuse the fleet's durable revision history.
  #epochs(nodes){
    if(!this.p.blueprints)return [];
    return this.p.sql(`SELECT node,agent,epoch FROM agent_policy_epochs WHERE node IN
      (SELECT value FROM json_each(?)) ORDER BY node,agent`).all(JSON.stringify(nodes));
  }
  #roster(department,id){
    checkDepartment(this.p,department);
    check(positionId(id),'岗位 ID 无效');
    const nodes=this.p.nodes({readOnly:true}),users=this.p.access.users();
    const role=this.list(nodes,users).positions.find(r=>r.department===department&&r.id===id);
    check(role&&!role.archived,'岗位不存在或已归档',409);
    const agents=[],policies=new Map(),identities=[];
    for(const n of nodes)if(n.department===department){
      const enabled=!this.p.enabled||this.p.enabled.has(n.id);
      identities.push([n.id,n.machine?.fingerprint,enabled]);
      for(const a of n.machine?.agents??[]){
        agents.push({node:n.id,agent:a.id,nodeName:n.name,agentName:a.name||'',
          selected:a.policy.roles.includes(id),available:enabled&&n.agents.includes(a.id)});
        policies.set(pair(n.id,a.id),a.policy);
      }
    }
    // Keep an orphaned policy visible for explicit removal. Never assign an
    // additional role to a missing agent or overwrite its other settings.
    for(const {node,agent} of role.targets)if(!policies.has(pair(node,agent))){
      const policy=JSON.parse(this.p.sql('SELECT policy FROM agent_policies WHERE node=? AND agent=?').get(node,agent).policy);
      policies.set(pair(node,agent),policy);
      agents.push({node,agent,nodeName:'',agentName:'',selected:true,available:false,missing:true});
    }
    const epochs=this.#epochs(identities.map(([node])=>node));
    const version=digest([role,identities,agents,[...policies],this.department.get(department)?.revision,epochs]);
    return {view:{department,id,version,users:role.users,agents},policies};
  }
  targets(actor,params){
    this.#admin(actor);
    check(params.size===2&&params.has('department')&&params.has('id'),'请指定部门和岗位');
    return this.#roster(params.get('department'),params.get('id')).view;
  }
  assign(actor,body){
    this.#admin(actor);
    check(fields(body,['department','id','version','targets'])&&Array.isArray(body.targets),'请核对分配范围');
    const {department,id,version,targets}=body;
    return this.p.transaction(()=>{
      const {view,policies}=this.#roster(department,id);
      check(version===view.version,'成员、授权或策略已变化，请重新核对',409);
      const chosen=new Set();
      for(const t of targets){
        check(fields(t,['node','agent'])&&validId(t.node)&&validId(t.agent),'请核对节点和智能体 ID');
        const key=pair(t.node,t.agent);
        check(policies.has(key)&&!chosen.has(key),'智能体重复或不属于该部门');
        chosen.add(key);
      }
      let added=0,removed=0;
      for(const {node,agent,selected,missing} of view.agents){
        const key=pair(node,agent);
        if(chosen.has(key)===selected)continue;
        const policy=policies.get(key);
        const roles=selected?policy.roles.filter(r=>r!==id):[...policy.roles,id];
        if(missing){
          this.p.sql('UPDATE agent_policies SET policy=? WHERE node=? AND agent=?').run(JSON.stringify({...policy,roles}),node,agent);
          this.p.access.audit(actor,'解除未上报的岗位',node+' / '+agent+' · '+id);
        }else this.p.fleet.agentSettings(node,agent,{...policy,roles,expected:policy},actor.id);
        if(selected)removed++;else added++;
      }
      check(added||removed,'岗位分配没有变化');
      this.p.sql('INSERT OR IGNORE INTO org_positions VALUES(?,?,?,?,0,1)').run(department,id,id,'');
      this.p.access.audit(actor,'分配岗位智能体',(department||'未分组')+' / '+id+' · 新增 '+added+' · 移除 '+removed);
      return {ok:true,added,removed};
    });
  }

  // Device moves carry existing routing IDs. Include even paused agents
  // because a later resume can make those grants effective.
  move(node,department){
    const p=this.p;
    checkDepartment(p,department);
    const old=p.sql(`SELECT n.agents,i.department,i.fingerprint,i.machine FROM nodes n LEFT JOIN inventory i ON i.node=n.id
      WHERE n.id=?`).get(node);
    check(old,'设备不存在',404);
    const from=old.department||'';
    const agents=new Set(JSON.parse(old.agents));
    for(const a of JSON.parse(old.machine||'null')?.agents??[])agents.add(a.id);
    const roles=new Set(),policies=p.sql('SELECT agent,policy FROM agent_policies WHERE node=? ORDER BY agent').all(node);
    for(const r of policies)for(const role of JSON.parse(r.policy).roles)roles.add(role);
    checkPositions(p,department,roles);
    const matched=p.access.users().filter(u=>u.role==='employee'&&[from,department].includes(u.department)&&
      (u.agents.some(id=>agents.has(id))||u.roles.some(id=>roles.has(id))));
    const affected=dept=>matched.filter(u=>u.department===dept).map(u=>u.id);
    const waiting=p.sql(`SELECT j.id,g.department FROM jobs j JOIN grants g ON g.job=j.id
      LEFT JOIN routing r ON r.job=j.id WHERE j.status='queued' AND g.department IN (?,?) AND
      ((r.job IS NULL AND j.agent IN (SELECT value FROM json_each(?))) OR
       (r.job IS NOT NULL AND j.agent IN (SELECT value FROM json_each(?)))) ORDER BY j.id`)
      .all(from,department,JSON.stringify([...agents]),JSON.stringify([...roles]));
    return {node,from,department,roles:[...roles],leaving:affected(from),joining:affected(department),queued:waiting.length,
      version:digest([node,from,department,old.fingerprint,[...agents],policies,matched,waiting,this.#epochs([node]),
        this.department.get(from)?.revision,this.department.get(department)?.revision])};
  }
}
