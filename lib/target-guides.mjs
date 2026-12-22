import {check,validId} from './pool.mjs';
import {containsSensitiveText} from './templates.mjs';

const pageSize=20;
const key=(agent,byRole)=>(byRole?'role:':'agent:')+agent;
const exact=(body,fields)=>body&&typeof body==='object'&&!Array.isArray(body)&&
  Object.keys(body).length===fields.length&&fields.every(field=>Object.hasOwn(body,field));
const validDepartment=value=>typeof value==='string'&&value.length<=64&&value.trim()===value&&
  value.isWellFormed()&&!/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value);
const sensitive=value=>containsSensitiveText(value)||/tk_[a-z0-9_-]{29}/i.test(value);
const singleLine=(value,limit)=>typeof value==='string'&&value.isWellFormed()&&value.length<=limit&&
  !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value)&&!sensitive(value);
const employees=`FROM members m LEFT JOIN employee_scopes s ON s.id=m.id
  WHERE m.role='employee' AND m.revokedAt IS NULL AND m.token IS NOT NULL AND m.department<>''`;

const nodesForGuides=p=>p.nodes({readOnly:true}).filter(n=>n.department&&(!p.enabled||p.enabled.has(n.id)));

// Check grants first. Updating a linked employee target can stop at the
// first matching grant without loading the fleet or materializing a catalog.
function* sources(p,department,nodes){
  for(const row of p.sql(`SELECT m.agents,s.roles ${employees} AND m.department=?`).iterate(department)){
    yield {agents:JSON.parse(row.agents),roles:JSON.parse(row.roles??'[]')};
  }
  // Offline or temporarily paused machines still have a configured set of
  // targets. Use the same effective agent list as employee availability.
  for(const node of nodes??nodesForGuides(p)){
    if(node.department!==department)continue;
    const enabled=new Set(node.agents),roles=[];
    for(const member of node.machine?.agents??[]){
      if(enabled.delete(member.id))roles.push(...member.policy.roles);
    }
    yield {agents:node.agents,roles};
  }
}

// A guide describes one existing grant or routing target. It cannot create
// a grant, choose a Worker, change a prompt or affect the dispatcher.
export class TargetGuides {
  constructor(pool){
    this.p=pool;
    pool.db.exec(`CREATE TABLE IF NOT EXISTS target_guides(
      department TEXT NOT NULL,byRole INTEGER NOT NULL,agent TEXT NOT NULL,
      name TEXT NOT NULL,description TEXT NOT NULL,revision INTEGER NOT NULL,
      PRIMARY KEY(department,byRole,agent)
    ) WITHOUT ROWID`);
  }
  #admin(actor){
    check(actor?.role==='admin'&&this.p.access.identity(actor.id)?.role==='admin','仅管理员可管理派单说明',403);
  }

  #catalog(department){
    const p=this.p,departments=new Set(),targets=new Map();
    const nodes=nodesForGuides(p);
    for(const n of nodes)departments.add(n.department);
    for(const r of p.sql(`SELECT DISTINCT m.department ${employees}`).iterate())departments.add(r.department);
    for(const r of p.sql("SELECT DISTINCT department FROM target_guides WHERE name<>''").iterate())
      departments.add(r.department);
    const choices=[...departments].sort((a,b)=>a.localeCompare(b,'zh-CN')||(a<b?-1:a>b?1:0));
    const selected=choices.length?department||choices[0]:'';
    if(selected&&departments.has(selected)){
      const include=(agent,byRole)=>{
        const id=key(agent,byRole);
        if(!targets.has(id))targets.set(id,{agent,byRole,name:'',description:'',revision:0,active:true});
      };
      for(const {agents,roles} of sources(p,selected,nodes)){
        for(const id of agents)include(id,false);
        for(const id of roles)include(id,true);
      }
      for(const row of p.sql(`SELECT agent,byRole,name,description,revision FROM target_guides
        WHERE department=?`).iterate(selected)){
        const byRole=!!row.byRole,id=key(row.agent,byRole),active=targets.has(id);
        // A cleared row is retained as a revision tombstone only.
        if(active||row.name)targets.set(id,{...row,byRole,active});
      }
    }
    return {departments:choices,department:selected,targets};
  }

  list(actor,body){
    this.#admin(actor);
    check(exact(body,['department','q','page','filter'])&&validDepartment(body.department)&&
      Number.isSafeInteger(body.page)&&body.page>=1&&['all','agent','role','named','unnamed'].includes(body.filter),
      '请核对部门、页码和筛选条件');
    check(singleLine(body.q,120),'搜索词限 120 个字符的单行文字，请勿输入账号、邮箱或凭据');
    const {page,filter}=body,q=body.q.trim().toLowerCase();
    const {departments,department,targets}=this.#catalog(body.department);
    const matches=[];
    for(const item of targets.values()){
      if(filter==='agent'&&item.byRole||filter==='role'&&!item.byRole||
        filter==='named'&&!item.name||filter==='unnamed'&&item.name)continue;
      if(q&&![item.agent,item.name,item.description].some(field=>field.toLowerCase().includes(q)))continue;
      matches.push(item);
    }
    matches.sort((a,b)=>Number(a.byRole)-Number(b.byRole)||(a.agent<b.agent?-1:a.agent>b.agent?1:0));
    const start=(page-1)*pageSize;
    return {departments,department,items:matches.slice(start,start+pageSize),total:matches.length,page};
  }

  save(actor,body){
    this.#admin(actor);
    check(exact(body,['department','agent','byRole','name','description','revision'])&&
      body.department&&validDepartment(body.department)&&validId(body.agent)&&typeof body.byRole==='boolean'&&
      Number.isSafeInteger(body.revision)&&body.revision>=0,'请核对部门、目标和说明版本');
    const {department,agent,byRole,revision}=body,clear=body.name===''&&body.description==='';
    check(singleLine(body.name,32)&&singleLine(body.description,100)&&(clear||body.name.trim()),
      '名称限 1 至 32 个字符，说明限 100 个字符。请使用单行文字，勿填写账号、邮箱或凭据');
    const name=body.name.trim(),description=body.description.trim(),p=this.p;
    return p.transaction(()=>{
      const current=p.sql('SELECT name,revision FROM target_guides WHERE department=? AND byRole=? AND agent=?')
        .get(department,+byRole,agent);
      check((current?.revision??0)===revision,'派单说明或目标已变化，请刷新后重新核对',409);
      let active=false;
      for(const {agents,roles} of sources(p,department)){
        if((byRole?roles:agents).includes(agent)){active=true;break;}
      }
      check(clear?current?.name:active,clear?'当前没有可清除的派单说明':'目标已失去关联，只能清除说明',409);
      const next=revision+1;
      p.sql(`INSERT INTO target_guides(department,byRole,agent,name,description,revision) VALUES(?,?,?,?,?,?)
        ON CONFLICT(department,byRole,agent) DO UPDATE SET
          name=excluded.name,description=excluded.description,revision=excluded.revision`)
        .run(department,+byRole,agent,name,description,next);
      const label=value=>sensitive(value)?'已隐藏':value;
      p.access.audit(actor,'users/target-guides/save',[
        label(department),byRole?'岗位':'智能体',label(agent),clear?'清除':'保存','版本 '+next
      ].join(' · '));
      return {department,agent,byRole,name,description,revision:next,active};
    });
  }

  // Only use indexed lookups for this employee's current grants. Polling
  // state must not load the fleet again or expose other department guides.
  annotate(employee,targets){
    if(!Array.isArray(targets)||!targets.length)return;
    for(const row of targets){delete row.name;delete row.description;}
    if(employee?.role!=='employee'||!employee.department)return;
    const current=this.p.access.identity(employee.id);
    if(current?.role!=='employee'||current.department!==employee.department)return;
    const lookup=this.p.sql(`SELECT agent,name,description FROM target_guides
      WHERE department=? AND byRole=? AND agent IN (SELECT value FROM json_each(?)) AND name<>''`);
    for(const byRole of [false,true]){
      const allowed=byRole?current.roles:current.agents;
      if(!allowed.length)continue;
      const guides=new Map();
      if(byRole&&this.p.organization){
        for(const {id,name,description} of this.p.sql(`SELECT id,name,description FROM org_positions
          WHERE department=? AND archived=0 AND id IN (SELECT value FROM json_each(?))`)
          .iterate(current.department,JSON.stringify(allowed))){
          if(name!==id||description)guides.set(id,{name,description});
        }
      }
      for(const row of lookup.iterate(current.department,+byRole,JSON.stringify(allowed)))
        guides.set(row.agent,{name:row.name,description:row.description});
      for(const row of targets)if(row.byRole===byRole&&guides.has(row.agent))Object.assign(row,guides.get(row.agent));
    }
  }
}
