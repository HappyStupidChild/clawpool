import {randomUUID,createHash} from 'node:crypto';
import {check,validId} from './pool.mjs';
import {only} from './device-settings.mjs';
import {parseDefinition} from './workflow-groups.mjs';
import {outputWarning} from './protocol.mjs';

const hash=obj=>createHash('sha256').update(JSON.stringify(obj)).digest('hex');
const scope=(n,id)=>hash([n.id,id,n.machine.fingerprint,n.department]);
const text=(x,n,empty=false)=>typeof x==='string'&&x.length<=n&&(empty||!!x.trim())&&x.isWellFormed()&&!x.includes('\0');
const name=(x,n)=>text(x,n)&&!/\p{C}/u.test(x)&&x===x.trim();
const teamRow=r=>({...r,archived:!!r.archived,members:JSON.parse(r.members)});
const final=s=>['succeeded','failed','cancelled'].includes(s);
const decode=r=>({...r,files:JSON.parse(r.files),team:JSON.parse(r.team)});
const state=r=>r.accepted<0?'closed':r.accepted?'accepted':r.status==='succeeded'?'inspect':r.status;
function structure(members){
  check(Array.isArray(members)&&members.length>=2&&members.length<=10,'请选择 2 至 10 名不同的团队成员');
  const keys=new Set(members.map(x=>x?.key));
  check(keys.size===members.length,'同一设备智能体不能重复加入');
  const leaders=members.filter(x=>x?.supervisor==='');
  check(leaders.length===1,'团队必须有且只有一位负责人');
  for(const x of members){
    check(only(x,['key','identity','role','supervisor'])&&name(x.role,64),'请填写每位成员的分工');
    const seen=new Set([x.key]);
    let v=x;
    while(v.supervisor!==''){
      check(keys.has(v.supervisor)&&!seen.has(v.supervisor),'直属上级必须在团队内，且不能循环汇报');
      seen.add(v.supervisor);v=members.find(i=>i.key===v.supervisor);
    }
  }
  return leaders[0];
}
function build(team,goal,memory,files,mode,extra){
  const lead=team.members.find(x=>!x.supervisor);
  const route=(x,prompt,steps,parallel=false,jobs=[])=>{
    const [pin,agent]=x.key.split('/');
    return {agent,pin,prompt,handoff:{steps,jobs},...(parallel?{parallel:true}:{})};
  };
  const common='团队约定\n'+team.memory+'\n项目记忆\n'+memory+'\n目标\n'+goal;
  const shared={context:common,files};
  const roles=team.members.map((x,i)=>(i+1)+'. '+x.key+' · '+x.role.slice(0,28).toWellFormed()+
    (x.supervisor?' → '+(team.members.findIndex(v=>v.key===x.supervisor)+1):'（负责人）')).join('\n');
  const peer='如需其他成员补充，只可另起一行写「@委派 设备ID/智能体ID 具体要求」，待人工确认。请勿代为执行其他成员的步骤。';
  if(extra){
    const receiver=team.members.find(x=>x.key===extra.to);
    check(receiver,'未找到指定的团队成员',409);
    const first=route(receiver,'你的分工是'+receiver.role+'。请根据以下审核要求和随附成果重新处理。\n'+extra.note+'\n'+peer,[],false,extra.source?[extra.source]:[]);
    return {shared,steps:[first,route(lead,'根据本轮要求复核新成果并给出可交付的完整答复，明确说明仍未解决的问题。\n'+extra.note,[1],false,extra.previous?[extra.previous]:[])]};
  }
  const steps=[route(lead,'请拆解项目。按以下成员及分工分别列明子任务、取证要求、依赖和验收标准，保留每位成员的设备和智能体 ID。只输出计划。\n'+roles,[])];
  const pending=team.members.filter(x=>x!==lead);
  const completed=new Map([[lead.key,1]]);
  while(pending.length){
    const wave=pending.filter(x=>completed.has(x.supervisor));
    check(wave.length,'团队层级无效');
    for(const x of wave){
      const previous=completed.get(x.supervisor);
      const inputs=mode==='serial'?Array.from({length:steps.length},(_,i)=>i+1):[...new Set([1,previous])];
      const prompt='你是 '+x.key+'，负责'+x.role+'，直接向 '+x.supervisor+' 汇报。参照负责人拆解的计划，完成你负责的部分。附上依据、局限与需要协作的事项。\n'+peer;
      steps.push(route(x,prompt,inputs,mode==='parallel'&&x!==wave[0]));
      completed.set(x.key,steps.length);pending.splice(pending.indexOf(x),1);
    }
  }
  steps.push(route(lead,'请按项目目标、最初计划与各成员的实际成果，复核冲突与遗漏，整合最终交付物。明确标注仍需人工复核的结论。',steps.map((_,i)=>i+1)));
  return {steps,shared};
}
export class Teams{
  constructor(p){
    this.p=p;p.teams=this;
    p.db.exec(`CREATE TABLE IF NOT EXISTS teams(
        id TEXT PRIMARY KEY,owner TEXT,name TEXT,memory TEXT,members TEXT,archived INTEGER,revision TEXT,updated INTEGER);
      CREATE TABLE IF NOT EXISTS team_projects(
        id TEXT PRIMARY KEY,owner TEXT,name TEXT,team TEXT,space TEXT,goal TEXT,memory TEXT,mode TEXT,files TEXT,
        flow TEXT UNIQUE,revision TEXT,accepted INTEGER,review TEXT,delivery TEXT,updated INTEGER);
      CREATE INDEX IF NOT EXISTS team_projects_owner ON team_projects(owner,updated);
      CREATE TABLE IF NOT EXISTS team_runs(
        flow TEXT PRIMARY KEY REFERENCES workflows(id),project TEXT REFERENCES team_projects(id),round INTEGER,kind TEXT,
        note TEXT,source TEXT,receiver TEXT,created INTEGER,UNIQUE(project,round));
      CREATE INDEX IF NOT EXISTS team_runs_project ON team_runs(project,round);
      CREATE TABLE IF NOT EXISTS team_receipts(actor TEXT,request TEXT,fingerprint TEXT,result TEXT,PRIMARY KEY(actor,request));
      CREATE TEMP TRIGGER IF NOT EXISTS team_actor AFTER INSERT ON main.workflow_jobs
        WHEN EXISTS(SELECT 1 FROM team_runs WHERE flow=NEW.workflowId) BEGIN
        INSERT INTO grants(job,owner) SELECT NEW.jobId,'user:'||actor FROM workflows WHERE id=NEW.workflowId;
      END;`);
  }
  roster(){
    const p=this.p;
    return p.nodes({readOnly:true}).filter(n=>!n.mock&&n.machine?.fingerprint&&!n.setupPending&&p.enabled.has(n.id)).flatMap(n=>
      n.agents.flatMap(id=>{
        const a=n.machine.agents.find(x=>x.id===id);
        return a?[{key:n.id+'/'+id,identity:scope(n,id),label:(a.name||id)+' · '+n.id+'/'+id,
          ready:!!(n.online&&!n.maintenance&&!n.paused&&n.ready!==false)}]:[];
      }));
  }
  verify(members){
    structure(members);
    const roster=this.roster();
    for(const m of members)check(roster.some(a=>a.key===m.key&&a.identity===m.identity),'成员身份、部门或接单范围变化，请更新团队',409);
  }
  // Bind every workflow stage to the actual Mac and agent reviewed at launch.
  problem(job,n,agent){
    const row=this.p.sql(`SELECT t.team,t.flow,r.flow run,t.accepted,t.space,t.owner,t.files FROM workflow_jobs h JOIN team_runs r ON r.flow=h.workflowId
      JOIN team_projects t ON t.id=r.project WHERE h.jobId=?`).get(job);
    if(!row)return;
    if(row.flow!==row.run||row.accepted)return '已进入下一轮或已验收，停止旧任务';
    if(row.space){
      const u=this.p.access.identity(row.owner);
      if(!u||!['operator','admin'].includes(u.role))return '项目发起人已停用';
      const s=this.p.drive.spaces(u).find(x=>x.type==='project'&&x.id===row.space&&x.role!=='read');
      if(!s)return '项目空间授权已变化，停止交接';
      for(const version of JSON.parse(row.files)){
        if(!this.p.sql("SELECT 1 FROM drive_versions v JOIN drive_items i ON i.id=v.item WHERE v.id=? AND i.space=? AND i.trash=''").get(version,row.space))
          return '资料已移出项目空间，停止交接';
      }
    }
    const m=JSON.parse(row.team).members.find(x=>x.key===n.id+'/'+agent);
    if(!m||!n.machine?.fingerprint||scope(n,agent)!==m.identity)return '协作成员的设备身份或部门已变化，请重新核对成员';
  }
  team(id){
    const row=validId(id)&&this.p.sql('SELECT * FROM teams WHERE id=?').get(id);
    check(row,'团队不存在',404);return teamRow(row);
  }
  save(u,d){
    const p=this.p,old=d.id===undefined?null:this.team(d.id);
    check(!old||old.owner===u.id||u.role==='admin','仅创建人或管理员可以修改团队',403);
    check(!old||old.revision===d.revision,'团队已更改，请刷新',409);
    check(only(d,['id','revision','name','memory','members','archived'])&&name(d.name,64)&&text(d.memory,1000,true)&&typeof d.archived==='boolean','请核对团队名称与约定');
    if(!d.archived)this.verify(d.members);
    else check(old&&hash(old.members)===hash(d.members),'请单独归档已有团队');
    const id=old?.id||randomUUID();
    p.sql('INSERT OR REPLACE INTO teams VALUES(?,?,?,?,?,?,?,?)').run(id,old?.owner||u.id,d.name,d.memory,JSON.stringify(d.members),+d.archived,randomUUID(),p.clock());
    return {id};
  }
  list(u){
    const p=this.p;
    const teams=p.sql('SELECT * FROM teams ORDER BY updated DESC').all().map(teamRow);
    const spaces=p.drive.spaces(u).filter(s=>s.type==='project'&&s.role!=='read').map(({id,name})=>({id,name}));
    const projects=p.sql(`SELECT p.id,p.name,p.owner,p.updated,p.accepted,p.mode,w.status,w.step,w.total,
        json_extract(p.team,'$.name') team,
        (SELECT count(*) FROM workflow_jobs h JOIN jobs j ON j.id=h.jobId WHERE h.workflowId=w.id AND j.status='succeeded') done
      FROM team_projects p JOIN workflows w ON p.flow=w.id WHERE p.owner=? OR ? ORDER BY p.updated DESC`)
      .all(u.id,+(u.role==='admin')).map(r=>({...r,status:state(r)}));
    return {teams,projects,spaces,roster:this.roster()};
  }
  project(u,id,write=false){
    const r=validId(id)&&this.p.sql(`SELECT p.*,w.status,w.step,w.total,w.updatedAt flowUpdated
      FROM team_projects p JOIN workflows w ON p.flow=w.id WHERE p.id=?`).get(id);
    check(r&&(r.owner===u.id||!write&&u.role==='admin'),'项目不存在或无权访问',404);
    return decode(r);
  }
  detail(u,id){
    const p=this.p,r=this.project(u,id);
    const runs=p.sql(`SELECT r.*,w.status,w.definition FROM team_runs r JOIN workflows w ON w.id=r.flow
      WHERE r.project=? ORDER BY r.round DESC`).all(id).map(({definition,...run})=>{
      const steps=parseDefinition(definition);
      const jobs=p.sql(`SELECT step,jobId,j.status,j.attempts,j.updatedAt,length(j.output) size,substr(j.output,1,300) excerpt,
          CASE WHEN j.status='succeeded' THEN j.output ELSE '' END result FROM workflow_jobs h JOIN jobs j ON j.id=h.jobId WHERE h.workflowId=? ORDER BY step`).all(run.flow);
      return {...run,steps:steps.map((s,i)=>{
        const j=jobs.find(x=>x.step===i+1),key=s.pin+'/'+s.agent;
        const offers=[];
        if(j?.result)for(const m of j.result.matchAll(/^@委派[ \t]+([a-zA-Z0-9_-]+\/[a-zA-Z0-9_-]+)[ \t]+([^\r\n]{1,500})$/gm)){
          if(m[1]!==key&&r.team.members.some(x=>x.key===m[1]))offers.push({to:m[1],note:m[2]});
          if(offers.length===3)break;
        }
        const {result,...meta}=j||{};
        return {step:i+1,key,parallel:!!s.parallel,status:'pending',...meta,offers};
      })};
    });
    return {...r,status:state(r),runs};
  }
  launch(u,project,kind,extra){
    const p=this.p,t=project.team;
    this.verify(t.members);
    if(project.space){
      const s=p.drive.space(u,project.space,true);
      check(s.type==='project','请选择可编辑的项目空间');
    }
    for(const v of project.files){
      const doc=p.drive.version(u,v);
      check(project.space&&p.drive.item(u,doc.item).space===project.space,'请选择同一项目空间的资料');
    }
    const round=p.sql('SELECT count(*) n FROM team_runs WHERE project=?').get(project.id).n+1;
    check(round<=50,'项目最多 50 轮，请另建项目');
    const plan=build(t,project.goal,project.memory,project.files,project.mode,extra);
    const {id:flow}=p.workflows.submit({name:(project.name+' · '+round).slice(0,64).toWellFormed(),...plan},u.id,randomUUID());
    p.sql('INSERT INTO team_runs VALUES(?,?,?,?,?,?,?,?)').run(flow,project.id,round,kind,extra?.note||'',extra?.source||'',extra?.to||'',p.clock());
    // The first job predates the run record. Subsequent steps use team_actor.
    p.sql("INSERT INTO grants(job,owner) SELECT jobId,? FROM workflow_jobs WHERE workflowId=?").run('user:'+u.id,flow);
    p.sql('UPDATE team_projects SET flow=?,updated=?,revision=? WHERE id=?').run(flow,p.clock(),randomUUID(),project.id);
    return {id:project.id,flow};
  }
  change(u,op,d){
    const p=this.p;
    if(op==='save')return this.save(u,d);
    if(op==='start'){
      check(only(d,['team','revision','name','goal','memory','mode','space','files'])&&name(d.name,64)&&text(d.goal,1800)&&text(d.memory,1000,true)&&
        ['serial','parallel'].includes(d.mode)&&Array.isArray(d.files)&&d.files.length<=6&&d.files.every(validId)&&new Set(d.files).size===d.files.length&&
        (d.space===''||validId(d.space)),'请核对项目、资料和协作方式');
      const team=this.team(d.team);
      check(!team.archived&&team.revision===d.revision,'团队已更改或归档',409);
      const id=randomUUID();
      p.sql("INSERT INTO team_projects VALUES(?,?,?,?,?,?,?,?,?,NULL,?,0,'','',?)")
        .run(id,u.id,d.name,JSON.stringify(team),d.space,d.goal,d.memory,d.mode,JSON.stringify(d.files),randomUUID(),p.clock());
      return this.launch(u,{...d,team,id},'start');
    }
    const r=this.project(u,d.id,op!=='close');
    check(r.revision===d.revision&&r.flow===d.flow&&!r.accepted,'项目已变化或已验收，请刷新',409);
    if(op==='memory'){
      check(text(d.memory,1000,true),'项目记忆过长');
      p.sql('UPDATE team_projects SET memory=?,revision=?,updated=? WHERE id=?').run(d.memory,randomUUID(),p.clock(),r.id);
      return {id:r.id};
    }
    check(final(r.status)&&!p.sql(`SELECT 1 FROM workflow_jobs h JOIN jobs j ON j.id=h.jobId
      WHERE h.workflowId=? AND j.status IN ('running','queued','review')`).get(r.flow),'请先结束本轮执行并核查未决任务',409);
    const last=p.sql('SELECT j.* FROM workflow_jobs h JOIN jobs j ON j.id=h.jobId WHERE h.workflowId=? AND step=?').get(r.flow,r.total);
    if(op==='close'){
      check(text(d.note,500),'请记录终止原因');
      p.sql('UPDATE team_projects SET accepted=-1,review=?,revision=?,updated=? WHERE id=?').run(d.note,randomUUID(),p.clock(),r.id);
      return {id:r.id};
    }
    if(op==='accept'){
      check(r.status==='succeeded'&&last?.status==='succeeded'&&!outputWarning(last.output)&&p.handoffs.canUse(u,last.id),'只可验收完整且可使用的汇总结果',409);
      check(text(d.note,500,true)&&typeof d.publish==='boolean','请核对审核意见');
      let delivery='';
      if(d.publish){
        check(r.space,'未绑定项目空间');
        const version=p.drive.create(u,{space:r.space,name:'交付-'+r.id+'.md'},'file',Buffer.from(last.output));
        delivery=version.version;
      }
      p.sql('UPDATE team_projects SET accepted=?,review=?,delivery=?,revision=?,updated=? WHERE id=?').run(p.clock(),d.note,delivery,randomUUID(),p.clock(),r.id);
      return {id:r.id,delivery};
    }
    if(op==='rerun')return this.launch(u,r,'rerun');
    check(['delegate','return'].includes(op)&&text(d.note,600),'请说明补充或退回要求');
    const row=validId(d.source)&&p.sql(`SELECT j.id,w.step FROM workflow_jobs w JOIN jobs j ON j.id=w.jobId
      WHERE w.workflowId=? AND w.jobId=? AND j.status='succeeded'`).get(r.flow,d.source);
    check(row&&p.handoffs.canUse(u,row.id),'只能使用本轮完整的已完成成果',409);
    return this.launch(u,r,op,{to:d.to,note:d.note,source:row.id,previous:last?.status==='succeeded'&&last.id!==row.id?last.id:''});
  }
  handle(u,op,d,key){
    check(['admin','operator'].includes(u.role)&&!this.p.demo,'需要正式派单权限',403);
    if(op==='list')return this.list(u);
    if(op==='detail')return this.detail(u,d.id);
    if(op==='files'){
      const s=this.p.drive.space(u,d.space,true);
      check(s.type==='project','请先选择项目空间');
      const {q='',page=1}=d;
      check(text(q,120,true)&&Number.isInteger(page)&&page>0&&page<=100000,'请检查搜索条件');
      const rows=this.p.sql(`SELECT id,name,head,parent FROM drive_items WHERE space=? AND kind='file' AND trash=''
        AND instr(folded,?)>0 ORDER BY updated DESC,id LIMIT 51 OFFSET ?`).all(s.id,q.trim().normalize('NFC').toLowerCase(),(page-1)*50);
      const folders=new Map(this.p.sql("SELECT id,parent,name FROM drive_items WHERE space=? AND kind='folder' AND trash=''").all(s.id).map(x=>[x.id,x]));
      return {page,more:rows.length>50,items:rows.slice(0,50).map(x=>{
        const path=[x.name];let parent=x.parent;
        while(parent&&folders.has(parent)&&path.length<=32){const f=folders.get(parent);path.unshift(f.name);parent=f.parent;}
        return {id:x.id,head:x.head,name:path.join(' / ')};
      })};
    }
    const p=this.p;
    check(validId(key),'请指定唯一请求号');
    p.ensureIntake();
    return p.transaction(()=>{
      const digest=hash([op,d]);
      const cached=p.sql('SELECT fingerprint,result FROM team_receipts WHERE actor=? AND request=?').get(u.id,key);
      if(cached){
        check(cached.fingerprint===digest,'请求号已用于其他协作操作',409);
        return {...JSON.parse(cached.result),duplicate:true};
      }
      const result=this.change(u,op,d);
      p.sql('INSERT INTO team_receipts VALUES(?,?,?,?)').run(u.id,key,digest,JSON.stringify(result));
      p.access.audit(u,'teams/'+op,result.id);
      return result;
    });
  }
}
