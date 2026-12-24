import {randomUUID,createHash} from 'node:crypto';
import {check,validId} from './pool.mjs';
import {jobTitle} from './job-sent.mjs';

const starters=[
  ['report','工作周报','按本周成果、关键数据、风险与下周计划整理一份简明周报。缺失的数据请标注待补充。'],
  ['minutes','会议纪要','将会议记录整理成决议、待办和开放问题。待办逐项列出负责人、截止日期与验收条件，未提及的标注待确认。'],
  ['compare','方案对比','用表格对比各方案的收益、成本、风险和适用条件，标注证据来源并给出建议与待确认项。'],
  ['reply','商务回复','根据来信和我的意图起草一封简洁、专业的中文回复。列出待核实的承诺，只写草稿，不对外发送。'],
  ['review','材料审阅','检查材料中的数据冲突、表述歧义与遗漏。按影响排序，列出原文位置、理由和修改建议。'],
  ['translate','中英互译','将中文译为英文、英文译为中文。保留原文格式、数字和专有名词，单列有歧义的术语。']
].map(([id,name,prompt])=>({source:'starter:'+id,name,prompt}));
const allowed=(u,t)=>typeof t.byRole==='boolean'&&validId(t.agent)&&u[t.byRole?'roles':'agents'].includes(t.agent);
function fields(d,keys){
  check(d&&typeof d==='object'&&!Array.isArray(d)&&Object.keys(d).length===keys.length&&keys.every(k=>Object.hasOwn(d,k)),'工作台参数不完整或含多余字段');
}

export class Workbench {
  constructor(p,templates,drafts){
    this.p=p;
    this.templates=templates;
    this.drafts=drafts;
    p.db.exec(`CREATE TABLE IF NOT EXISTS employee_desks(
      owner TEXT,department TEXT,version INTEGER,shortcuts TEXT,request TEXT,fingerprint TEXT,
      PRIMARY KEY(owner,department))`);
  }
  handle(user,op,d,request){
    const p=this.p,u=user&&p.access.identity(user.id);
    check(!p.demo&&u?.role==='employee'&&u.department&&u.department===user.department&&user.role===u.role&&
      u.revision===user.revision&&p.access.active(u.id),'员工授权已变更，请重新登录',403);
    const args=[u.id,u.department];
    const state=()=>p.sql('SELECT * FROM employee_desks WHERE owner=? AND department=?').get(...args)||
      {version:0,shortcuts:'[]'};
    const sources=[...starters.map(({source,name})=>({source,name})),...this.templates.list(u).map(t=>({source:'template:'+t.id,name:t.name}))];
    const exists=x=>sources.some(s=>s.source===x.source);
    const reason=x=>!allowed(u,x)?'派单授权已变更':!exists(x)?'个人模板已删除':'';
    if(op==='view'){
      fields(d,[]);
      const row=state(),scope='dept:'+u.department;
      const granted=new Set([...u.roles.map(x=>'role:'+x),...u.agents.map(x=>'agent:'+x)]);
      const stars=p.sql('SELECT target FROM chat_stars WHERE owner=? AND scope=?').all(u.id,scope).map(x=>x.target).filter(t=>granted.has(t));
      const rooms=p.sql(`SELECT id,title,pinned,updated FROM chat_rooms WHERE owner=? AND scope=? AND archived=0
        ORDER BY pinned DESC,updated DESC,rowid DESC LIMIT 4`).all(u.id,scope);
      const plans=p.sql(`SELECT id,name,nextAt,agent,byRole FROM schedules WHERE owner=? AND status='active'
        ORDER BY nextAt,id LIMIT 4`).all(u.id);
      const drafts=this.drafts.list(u);
      const activity={};
      for(const [key,condition] of Object.entries({
        active:"j.status IN ('queued','running')",
        attention:"j.status IN ('failed','review') OR (j.status='succeeded' AND w.warning IS NOT NULL)",
        done:"j.status='succeeded' AND w.warning IS NULL"
      })){
        activity[key]=p.sql(`SELECT j.id,j.status,j.agent,j.updatedAt,r.job IS NOT NULL byRole,
          coalesce(t.title,plan.name) title,w.warning IS NOT NULL warning
          FROM grants g JOIN jobs j ON j.id=g.job LEFT JOIN routing r ON r.job=j.id
          LEFT JOIN job_titles t ON t.job=j.id AND t.owner=g.owner
          LEFT JOIN schedule_runs s ON s.jobId=j.id LEFT JOIN schedules plan ON plan.id=s.scheduleId AND plan.owner=?
          LEFT JOIN result_warnings w ON w.job=j.id
          WHERE g.owner=? AND g.department IS ? AND (${condition})
          ORDER BY j.updatedAt DESC,j.rowid DESC LIMIT 6`).all(u.id,'user:'+u.id,u.department);
      }
      return {version:row.version,sources,stars,rooms,plans,activity,drafts:drafts.items.slice(0,4),
        shortcuts:JSON.parse(row.shortcuts).map(x=>({...x,reason:reason(x)}))};
    }
    const validate=row=>check(d.version===row.version,'常用任务已变化，请刷新后重新核对',409);
    if(op==='prepare'){
      fields(d,d?.id!==undefined?['version','id']:['version','source','byRole','agent']);
      const row=state();
      validate(row);
      const item=d.id===undefined?d:JSON.parse(row.shortcuts).find(x=>x.id===d.id);
      check(item&&!reason(item),'常用任务、模板或授权已变化，请重新选择',409);
      const {agent,byRole,source}=item;
      const t=starters.find(x=>x.source===source)??this.templates.get(u,source.slice('template:'.length));
      return {name:item.name||t.name,agent,byRole,prompt:t.prompt,source};
    }
    check(op==='save'&&validId(request),'请提供请求号');
    const action=d?.action;
    check(['add','edit','up','down','remove'].includes(action),'未知的常用任务操作');
    fields(d,['version','action',...(action==='add'?[]:['id']),...(['add','edit'].includes(action)?['name','source','agent','byRole']:[])]);
    p.ensureIntake();
    return p.transaction(()=>{
      const row=state(),items=JSON.parse(row.shortcuts);
      const fingerprint=createHash('sha256').update(JSON.stringify(d)).digest('hex');
      if(row.request===request){
        check(row.fingerprint===fingerprint,'同一请求号不能更改内容',409);
        return {version:row.version,duplicate:true};
      }
      validate(row);
      const i=items.findIndex(x=>x.id===d.id);
      check(action==='add'||i>=0,'找不到常用任务',404);
      if(action==='remove')items.splice(i,1);
      else if(action==='up'||action==='down'){
        const j=i+(action==='up'?-1:1);
        check(items[j],'已到达边界');
        [items[i],items[j]]=[items[j],items[i]];
      }else{
        check(!reason(d),'请选择仍获授权的目标和可用模板',409);
        const name=jobTitle(d.name);
        check(name&&!items.some((x,j)=>i!==j&&x.name===name),'请填写不重复的名称');
        check(i>=0||items.length<12,'最多保存 12 个常用任务');
        items[i<0?items.length:i]={name,id:i<0?randomUUID():d.id,source:d.source,agent:d.agent,byRole:d.byRole};
      }
      const version=row.version+1;
      p.sql(`INSERT INTO employee_desks(owner,department,version,shortcuts,request,fingerprint) VALUES(?,?,?,?,?,?)
        ON CONFLICT(owner,department) DO UPDATE SET version=excluded.version,shortcuts=excluded.shortcuts,
          request=excluded.request,fingerprint=excluded.fingerprint`).run(...args,version,JSON.stringify(items),request,fingerprint);
      p.access.audit(u,'workbench/'+action);
      return {version};
    });
  }
}
