import {check} from './pool.mjs';
import {bound,targets,hash,safeText} from './oncall-actions.mjs';
import {only} from './device-settings.mjs';
import {containsSensitiveText} from './templates.mjs';

const market=[
  ['lead','研究负责人','明确调研目标、范围与验收标准'],
  ['rivals','竞品分析师','分析竞品特性、渠道与定价'],
  ['insight','数据分析师','整理数据，验证样本与统计口径'],
  ['users','用户研究员','设计访谈，分析客户需求'],
  ['report','报告撰写员','汇总调研结论，列明出处和局限'],
  ['review','质量审核员','复核证据、引用和关键结论'],
  ['trend','行业研究员','分析行业趋势和市场规模'],
  ['pricing','定价分析师','核算价格区间与敏感度'],
  ['sales','渠道研究员','比较销售渠道和触达效果'],
  ['risk','风险评估员','识别风险与假设，提出验证方法']
];
const common=[
  ['lead','项目负责人','分配任务并审查交付'],
  ['research','资料研究员','整理材料和证据'],
  ['analysis','业务分析师','分析数据和业务需求'],
  ['delivery','交付专员','整理业务成果'],
  ['review','质量审核员','核对依据与交付质量']
];
export function staffIntent(q){
  const s=q.trim().replace(/[。！!]$/,'').replace(/^(?:(?:请你|请|帮我|给我|麻烦)\s*)+/u,'');
  const m=/^(?:创建|新建|组建)(?:一个)?\s*([\p{L}\p{N}_-]{1,32}?)\s*(?:部门|团队)[，, ]*(?:并)?(?:配置|创建|分配|安排)\s*(10|[1-9一二两三四五六七八九十])\s*(?:名|位|个)(?:不同岗位的?)?\s*(?:智能体|AI\s*员工)(?:[，, ]*(?:并)?(?:自动)?分配到(?:当前)?(?:资源最充足|最空闲)的设备上?)?$/u.exec(s);
  if(!m)return null;
  return {kind:'staff.provision',department:m[1],count:Number(m[2])||'零一二三四五六七八九十'.indexOf(m[2].replace('两','二'))};
}
function scoped(p,policy){
  const allowed=new Map(policy.scope.map(s=>[s.id,s.identity]));
  return targets(p).filter(n=>allowed.get(n.id)===bound(n));
}
function canAssign(p,n,department){
  if(n.department||n.active||n.machine.agents.some(a=>a.queued)||n.delivery?.pending||n.delivery?.blocked||n.machine.inventoryOverflow)return null;
  if(p.sql("SELECT 1 FROM staff_profiles WHERE substr(member,1,length(?)+1)=?||'/'").get(n.id,n.id))return null;
  if(p.sql("SELECT 1 FROM jobs WHERE pin=? AND status IN ('queued','running','review')").get(n.id))return null;
  const move=p.organization.move(n.id,department);
  if(move.queued||move.roles.length||move.leaving.length||move.joining.length)return null;
  const prev=p.sql('SELECT name,groupName,allowed,throttle FROM inventory WHERE node=?').get(n.id);
  if(!prev)return null;
  return {id:n.id,agents:n.machine.agents.map(a=>a.id),version:move.version,
    settings:{name:prev.name,group:prev.groupName,allowedAgents:prev.allowed?JSON.parse(prev.allowed):null,autoThrottle:!!prev.throttle}};
}
export function planHiring(p,policy,d){
  check(only(d,['kind','department','count'])&&safeText(d.department,32)&&/^[\p{L}\p{N}_-]+$/u.test(d.department)&&
    !containsSensitiveText(d.department)&&Number.isInteger(d.count)&&d.count>=1&&d.count<=10,'请核对部门和人数');
  check(policy.enabled&&['agent.add','staff.provision'].every(k=>policy.grants.includes(k)),
    '请在值班权限中开启值班并授权「创建智能体」和「组建部门和岗位并分配未分部门设备」',403);
  const all=p.organization.list(),matches=all.departments.filter(x=>[x.name,x.id].includes(d.department));
  check(matches.length<=1&&!matches[0]?.archived,'部门重名或已归档，请在部门管理核对',409);
  const prior=matches[0],department=prior?.id||d.department;
  check(!prior||prior.id,'请选择已命名的部门');
  const roles=/市场|调研/.test(d.department)?market:common;
  check(d.count<=roles.length,'通用方案最多 5 个岗位，市场调研方案最多 10 个，请调整人数');
  const prefix='cp-'+hash(department).slice(0,8)+'-';
  const positions=roles.slice(0,d.count).map(([key,name,description])=>({id:prefix+key,department,name,description,archived:false,revision:0}));
  check(!all.positions.some(x=>x.department===department&&positions.some(r=>r.id===x.id||r.name===x.name)),
    '已存在同名或同 ID 岗位，请在员工档案中选用现有岗位',409);
  const rows=positions.map(r=>({node:'',agent:r.id,role:r.id,name:r.name,duties:r.description,model:''}));
  const candidates=[],moves=new Map();
  for(const n of scoped(p,policy)){
    if(n.department===department)candidates.push(n);
    else if(!prior&&!n.department){
      const move=canAssign(p,n,department);
      if(move){moves.set(n.id,move);candidates.push({...n,department});}
    }
  }
  check(candidates.length,'请将目标部门的设备加入值班范围。新部门需要已授权且未分部门、无关联岗位和档案的空闲设备',409);
  const {plan}=p.staffing.preview({department,rows},{nodes:candidates,roles:positions});
  const used=[...new Set(plan.map(x=>x.node))],changes=used.map(id=>moves.get(id)).filter(Boolean);
  const spec={department,rows:rows.map((r,i)=>({...r,node:plan[i].node}))};
  const items=[...changes.map(x=>x.id+' · 整台设备从未分部门转入「'+department+'」，现有智能体 '+x.agents.join('、')+' 一并转入，更新值班范围身份并暂停原身份跟踪'),
    ...plan.map(r=>r.node+'/'+r.agent+' · '+r.name+' · '+r.duties+' · 设备默认模型')];
  return {hiring:true,description:(prior?'使用部门':'新建部门')+'「'+(prior?.name||department)+'」 · ID '+department+
    '，登记 '+d.count+' 个岗位并在 '+used.length+' 台设备创建智能体。整机转部门 '+changes.length+' 台。岗位职责仅用于平台档案，创建进度见员工档案的创建记录',
    items,changes,spec,revision:hash(plan),positions,existing:prior?.revision??null};
}
export function provision(p,user,c,preview){
  const {spec,revision,positions,changes,existing}=preview,{department}=spec;
  if(existing===null)p.organization.save(user,'departments',{id:department,name:department,description:'',archived:false,revision:0});
  for(const pos of positions)p.organization.save(user,'positions',pos);
  for(const m of changes){
    p.fleet.settings(m.id,{...m.settings,department,moveVersion:p.organization.move(m.id,department).version});
    p.access.audit(user,'staff/department',m.id+' → '+department);
  }
  if(changes.length){
    const live=new Map(targets(p).map(n=>[n.id,bound(n)]));
    const scope=c.policy.scope.map(x=>changes.some(m=>m.id===x.id)?{id:x.id,identity:live.get(x.id)}:x);
    p.duty.save(user,{...c.policy,scope},c.revision);
  }
  const {id}=p.staffing.commit(user,{spec,revision,confirmed:true});
  p.sql('INSERT INTO staff_duty_batches VALUES(?)').run(id);
  return id;
}

export function modelDifferences(p,policy){
  const r=p.modelCenter.alignment(policy);
  if(r.reason)return r.reason;
  const {counts,expected}=r,diff=r.items.filter(x=>x.status!=='same');
  const lines=diff.slice(0,12).map(a=>a.node+'/'+a.agent+' · '+(a.current||'未上报')+' → '+(a.issue||expected));
  return ['按模型中心通用路由首选 '+expected+' 比较值班范围内 '+r.devices+' 台已上报设备的 '+r.total+' 个智能体。未读取密钥。',
    '一致 '+counts.same+'，需核查 '+counts.blocked+'，建议调整 '+counts.change+'。'+(r.missing?'另有 '+r.missing+' 台设备缺少有效身份，请先核对值班范围。':''),
    ...lines,...(diff.length>lines.length?['摘要列出前 '+lines.length+' 项，其余请打开完整方案查看。']:[]),
    '请在模型中心按智能体 ID 分批预览，每批最多 50 台。确认后才会提交，当前没有修改配置。'].join('\n');
}
