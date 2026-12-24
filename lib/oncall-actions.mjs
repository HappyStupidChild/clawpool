import {createHash,randomUUID} from 'node:crypto';
import {check,validId} from './pool.mjs';
import {only} from './device-settings.mjs';
import {managementIssue,newAgentId,routeId} from './managed-operations.mjs';
import {validSkillName} from './protocol.mjs';

export const rights=Object.freeze({
  probe:'核验设备',pause:'暂停接单',resume:'恢复接单',capacity:'调整并发',backup:'备份 OpenClaw',
  'gateway.start':'启动 Gateway','gateway.restart':'重启 Gateway','gateway.stop':'停止 Gateway',
  'model.set':'修改默认模型','agent.add':'创建智能体','skill.enable':'启用技能','skill.disable':'停用技能',
  'auto.probe':'异常时自动核验',
  'staff.provision':'组建部门和岗位并分配未分部门设备'
});
export const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
export const defaultPolicy=()=>({enabled:false,interval:60,threshold:3,scope:[],grants:[],share:false,digest:false});
const unique=(list,n)=>Array.isArray(list)&&list.length<=n&&new Set(list).size===list.length;
export const targets=p=>p.nodes({readOnly:true}).filter(n=>!n.mock&&n.machine?.fingerprint&&!n.setupPending);
export const bound=n=>hash([n.id,n.machine.fingerprint,n.department??'']);
export const safeText=(s,max)=>typeof s==='string'&&s.trim().length>0&&s.length<=max&&s.isWellFormed()&&
  !/[\u0000-\u0008\u000b-\u001f]|(?:密码|密钥|口令|接入码|token|password|secret|api[_-]?key)\s*[:：=]|bearer\s+|[a-zA-Z0-9_\-]{30,}|https?:\/\/\S+@/i.test(s);
export function validatePolicy(value,nodes,connected){
  check(only(value,Object.keys(defaultPolicy()))&&['enabled','share','digest'].every(k=>typeof value[k]==='boolean')&&
    [30,60,120,300].includes(value.interval)&&Number.isInteger(value.threshold)&&value.threshold>=1&&value.threshold<=10&&
    unique(value.grants,30)&&value.grants.every(k=>typeof k==='string'&&Object.hasOwn(rights,k))&&
    Array.isArray(value.scope)&&value.scope.length<=500&&value.scope.every(s=>only(s,['id','identity'])&&validId(s.id))&&
    unique(value.scope.map(s=>s.id),500),'请核对助手权限、频率与设备范围');
  for(const s of value.scope)check(nodes.some(n=>n.id===s.id&&bound(n)===s.identity),'设备身份或部门已变化，请重新选择',409);
  check(!value.grants.includes('auto.probe')||value.grants.includes('probe'),'自动核验还需勾选核验设备');
  check(!value.digest||value.share,'自动研判需要允许发送脱敏摘要');
  check(connected||!value.share,'请先在「模型接入」配置并核验值班模型',409);
}
export const dutyModes={
  watch:{label:'只读巡检',hint:'查看设备状态，不下发操作',interval:60,threshold:3,grants:[]},
  daily:{label:'日常运维',hint:'核验设备、调整接单和并发、备份配置',interval:60,threshold:3,
    grants:['probe','pause','resume','capacity','backup']},
  incident:{label:'故障处置',hint:'快速告警，允许人工确认重启网关',interval:30,threshold:1,
    grants:['probe','pause','resume','backup','gateway.restart']},
  release:{label:'升级保障',hint:'频繁检查，逐台核验、暂停、备份和恢复接单',interval:30,threshold:2,
    grants:['probe','pause','resume','backup']},
  night:{label:'夜间值守',hint:'减少抖动提醒，允许网关异常时自动核验',interval:120,threshold:3,grants:['probe','auto.probe']},
  analysis:{label:'智能研判',hint:'只读巡检，持续异常时自动发送摘要给已配置模型',interval:60,threshold:2,grants:[],share:true,digest:true}
};
export function presetPolicy(policy,mode){
  check(typeof mode==='string'&&Object.hasOwn(dutyModes,mode),'请选择预置模式');
  const {interval,threshold,grants,share=false,digest=false}=dutyModes[mode];
  return {...policy,interval,threshold,grants:[...grants],share,digest};
}
export function presetName(policy){
  return Object.keys(dutyModes).find(id=>{
    const s=presetPolicy(policy,id);
    return s.interval===policy.interval&&s.threshold===policy.threshold&&s.share===policy.share&&s.digest===policy.digest&&
      s.grants.length===policy.grants.length&&s.grants.every(k=>policy.grants.includes(k));
  })||'custom';
}
export function localIntent(raw){
  const s=raw.trim().replace(/[。！]$/u,'').replace(/^(?:(?:请|帮我|给我|麻烦|现在|我想要|请你)\s*)+/u,'').replace(/\s+/g,' ');
  const id='([A-Za-z0-9][A-Za-z0-9_-]{0,63})';
  if(/^(开启|启用|暂停|关闭)(?:助手)?值班(?:助手)?$/.test(s))
    return {kind:'enabled',value:/^(开启|启用)/.test(s)};
  let m;
  const batch=/^(?:批量)?(核验设备|暂停接单|恢复接单|备份 OpenClaw|重启网关|启动网关|停止网关|调整并发|修改默认模型) *([A-Za-z0-9_-]+(?:[、，, ]+[-A-Za-z0-9_]+)+?)(?: *(?:为|到|至) *(\S+))?$/i.exec(s);
  if(batch){
    const kind=({'核验设备':'probe','暂停接单':'pause','恢复接单':'resume','备份 openclaw':'backup','重启网关':'gateway.restart',
      '启动网关':'gateway.start','停止网关':'gateway.stop','调整并发':'capacity','修改默认模型':'model.set'})[batch[1].toLowerCase()];
    return {kind,nodes:batch[2].split(/[、，, ]+/),...(batch[3]?{value:kind==='capacity'?Number(batch[3]):batch[3]}:{})};
  }
  for(const [id,preset] of Object.entries(dutyModes)){
    if(new RegExp('^(?:切换到|切换为|使用|应用) *'+preset.label+'(?:模式)?$').test(s))return {kind:'preset',value:id};
  }
  if((m=/^(?:将)?(?:巡检|值班)(?:间隔|频率)? *(?:改为|设为|调整为|每)? *(30|60|120|300) *秒(?:一次)?$/.exec(s)))
    return {kind:'interval',value:+m[1]};
  if((m=/^连续 *([1-9]|10) *次(?:异常)?(?:后)?告警$/.exec(s)))return {kind:'threshold',value:+m[1]};
  if((m=/^(授予|授权|允许|撤销|取消|禁止)\s*(?:值班)?(?:助手)?\s*(.*?)\s*(?:的)?(?:权限)?$/.exec(s))){
    const item=Object.keys(rights).find(k=>rights[k].replaceAll(' ','').toLowerCase()===m[2].replaceAll(' ','').toLowerCase());
    if(item)return {kind:'grant',value:item,allow:['授予','授权','允许'].includes(m[1])};
  }
  if((m=new RegExp('^(纳入值班|移出值班|允许助手管理|取消助手管理) *'+id+'$').exec(s)))
    return {kind:'scope',node:m[2],allow:['纳入值班','允许助手管理'].includes(m[1])};
  if((m=new RegExp('^(?:把|将)? *'+id+' *(?:的)?并发(?:上限)? *(?:设置|调整|调|改|设)?(?:成|到|为)? *([0-9]{1,2})$').exec(s)))
    return {kind:'capacity',node:m[1],value:Number(m[2])};
  if((m=new RegExp('^(?:在|给|把|将)? *'+id+' *(?:的)?(?:默认模型|模型|创建智能体|启用技能|停用技能) *(?:设置为|改成|切换为|改为)? *([^ ]+)$').exec(s))){
    const op=s.slice(s.indexOf(m[1])+m[1].length,s.length-m[2].length);
    const kind=op.includes('创建智能体')?'agent.add':op.includes('启用技能')?'skill.enable':op.includes('停用技能')?'skill.disable':'model.set';
    return {kind,node:m[1],value:m[2]};
  }
  for(const [kind,verb] of Object.entries({probe:'核验设备|核验版本|检查设备|探测|核验',pause:'暂停接单|暂停派单|暂停',resume:'恢复接单|恢复派单|恢复',
    backup:'备份 *OpenClaw|备份','gateway.restart':'重启 *(?:Gateway|网关)','gateway.stop':'停止 *(?:Gateway|网关)','gateway.start':'启动 *(?:Gateway|网关)'})){
    if((m=new RegExp('^(?:'+verb+') *'+id+'$','i').exec(s))||
       (m=new RegExp('^'+id+' *(?:的)?(?:'+verb+')$','i').exec(s)))return {kind,node:m[1]};
    if(kind.startsWith('gateway.')&&(m=new RegExp('^'+verb.slice(0,2)+' *'+id+' *(?:的)? *(?:Gateway|网关)$','i').exec(s)))return {kind,node:m[1]};
  }
  return null;
}
export function describe(p,policy,intent,model=false,available){
  if(intent?.nodes!==undefined){
    const {kind,nodes,value}=intent;
    check(!model&&only(intent,['kind','nodes','value'])&&typeof kind==='string'&&Object.hasOwn(rights,kind)&&!['auto.probe','staff.provision'].includes(kind)&&
      unique(nodes,30)&&nodes.length>=2&&nodes.every(validId),'批量操作请明确选择 2 至 30 台不同设备');
    const all=targets(p);
    const batch=nodes.map(node=>{
      const item={kind,node,...(value===undefined?{}:{value})};
      try{return {item,preview:describe(p,policy,item,false,all)};}
      catch(e){if(e.status)check(false,node+' · '+e.message,e.status);throw e;}
    });
    return {description:'批量'+rights[kind]+' · '+nodes.length+' 台',batch};
  }
  check(only(intent,['kind','node','value','allow']),'无法识别操作参数');
  const {kind,node,value,allow}=intent;
  if(!model&&kind==='preset'){
    check(only(intent,['kind','value']),'模式参数不正确');
    const next=presetPolicy(policy,value);
    const names=g=>g.map(k=>rights[k]).join('、')||'无';
    return {next,description:dutyModes[value].label+' · '+policy.scope.length+' 台 · '+(policy.enabled?'值班中':'仍为暂停')+
      ' · 每 '+next.interval+' 秒巡检，连续 '+next.threshold+' 次后告警。替换原权限（'+names(policy.grants)+'），新权限为 '+names(next.grants)+
      (next.share?'。允许共享上下文，开启异常自动研判。':'。关闭上下文共享和自动研判。')};
  }
  if(!model&&['enabled','interval','threshold'].includes(kind)){
    check(only(intent,['kind','value'])&&policy[kind]!==value,'请核对值班设置，当前无需修改',409);
    const next={...policy,[kind]:value};
    validatePolicy(next,targets(p),!!p.duty?.gateway);
    const label={enabled:'值班开关',interval:'巡检间隔（秒）',threshold:'连续告警次数'}[kind];
    const pretty=v=>typeof v==='boolean'?(v?'开启':'暂停'):v;
    return {description:label+' · '+pretty(policy[kind])+' → '+pretty(value)+' · '+policy.scope.length+' 台设备'+
      (next.enabled&&next.grants.includes('auto.probe')?' · 允许自动核验':'')+(next.enabled&&next.digest?' · 允许自动研判':''),next};
  }
  const nodes=available||targets(p),n=nodes.find(n=>n.id===node);
  if(!model&&['grant','scope'].includes(kind)){
    check(only(intent,['kind','allow',kind==='grant'?'value':'node'])&&typeof allow==='boolean','请核对授权变更');
    const list=kind==='grant'?policy.grants:policy.scope.map(s=>s.id);
    const id=kind==='grant'?value:node;
    check(kind==='grant'?typeof id==='string'&&Object.hasOwn(rights,id):!!n,'请核对权限项目或设备');
    check(list.includes(id)!==allow,'已是该设置，无需修改',409);
    const next=structuredClone(policy);
    if(kind==='grant'){
      next.grants=allow?[...list,id]:list.filter(k=>k!==id);
      if(!allow&&id==='probe')next.grants=next.grants.filter(k=>k!=='auto.probe');
    }else next.scope=allow?[...next.scope,{id,identity:bound(n)}]:next.scope.filter(s=>s.id!==id);
    const label=kind==='grant'?rights[id]:id;
    return {description:label+(kind==='grant'?' · 覆盖 '+policy.scope.length+' 台设备':' · '+(policy.grants.map(k=>rights[k]).join('、')||'仅观察'))+' · '+(allow?'未授权 → 允许':'允许 → 撤销')+
      (kind==='grant'&&!allow&&id==='probe'&&list.includes('auto.probe')?'，同时撤销自动核验':''),next};
  }
  check(typeof kind==='string'&&Object.hasOwn(rights,kind)&&!['auto.probe','staff.provision'].includes(kind)&&allow===undefined,'仅支持已登记的管理动作');
  check(policy.enabled&&policy.grants.includes(kind),'请先在权限设置中启用助手并勾选「'+rights[kind]+'」',403);
  check(n&&policy.scope.some(s=>s.id===node&&s.identity===bound(n)),'设备未授权、已更换或已转部门，请重新核对范围',403);
  check(!n.maintenance&&!p.stages.reserved(node),'设备正在维护或分批升级',409);
  const m=n.machine;
  let args={},description=node+' · '+rights[kind];
  if(kind!=='pause')check(n.online&&Math.abs(m.checkedAt-p.clock())<90000,'设备不在线或清单已过期',409);
  if(kind!=='probe'&&kind!=='pause')check(!n.active&&!n.delivery?.pending&&!n.delivery?.blocked,'请先排空运行任务及结果补传',409);
  if(kind==='capacity'){
    const max=n.slotCeiling??n.localSlots;
    check(Number.isInteger(value)&&value>=1&&value<=max,'并发需在本机允许范围内，当前上限 '+max);
    description+=' · '+(n.cap??'跟随本机')+' → '+value;
  }else if(kind==='model.set'){
    check(routeId(value)&&m.delegation?.allowedModels?.concat(m.delegation?.availableModels||[]).includes(value),'请使用设备授权的服务商/模型 ID');
    args={model:value};description+=' · '+(m.model||'未知')+' → '+value;
  }else if(kind==='agent.add'){
    check(newAgentId(value)&&(m.delegation?.create||m.delegation?.allowedAgents.includes(value)),'请核对新智能体 ID 和设备创建授权',409);
    args={agent:value};description+=' · '+value+'，可能扩大接单范围';
  }else if(kind.startsWith('skill.')){
    check(validSkillName(value)&&m.skills?.some(s=>s.name===value),'请使用设备已报告的技能名称');
    args={skill:value};description+=' · '+value;
  }else check(value===undefined,'操作无需附加参数');
  if(kind==='pause'||kind==='resume')check(Boolean(n.paused)===(kind==='resume'),'当前已是该状态',409);
  if(!['capacity','pause','resume','probe'].includes(kind)){
    check(m.managed,'设备未开启受限管理',409);
    const issue=managementIssue(m,kind,args);check(!issue,issue,409);
  }
  return {description,args,identity:bound(n),expected:hash([n.cap,n.paused,m.model,m.delegation,m.gateway,m.agents?.map(a=>a.id),m.skills?.map(s=>[s.name,s.enabled])])};
}
export function enact(p,user,intent,preview){
  const {kind,node,value}=intent;
  if(kind==='capacity')p.capacity(node,value);
  else if(kind==='pause'||kind==='resume')p.action(node,kind);
  else return p.fleet.submit({nodes:[node],kind,args:preview.args,requestId:randomUUID()},user).ids[0];
  return null;
}
