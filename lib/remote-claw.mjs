import {directConfig} from './device-policy.mjs';
import {atom,plain,protectedText,visibleName,digest} from './remote-contract.mjs';
import {ensure,describeConfig,toggleChannel,workspaceFile} from './remote-config.mjs';

function safe(v,n=90){
  return plain(v,n)&&!protectedText(v)&&!/[\\\/@]/.test(v)?v:'';
}
const list=(res,k)=>{
  ensure(res?.ok!==false&&!res?.error);
  const items=Array.isArray(res)?res:res?.[k];
  ensure(Array.isArray(items));
  return items;
};
const uniqueBy=(items,id)=>{
  ensure(new Set(items.map(x=>x?.[id])).size===items.length);
  return items;
};
const label=s=>s?'已启用':'已停用';
const toggle=v=>v?'disable':'enable';
const when=t=>Number.isSafeInteger(t)&&t>0&&t<8640000000000000?new Date(t).toISOString().slice(0,16).replace('T',' ')+' UTC':'';
function schedule(s){
  if(s?.kind==='at')return safe(s.at);
  if(s?.kind==='every'&&Number.isSafeInteger(s.everyMs))return '每 '+s.everyMs/1000+' 秒';
  if(s?.kind==='cron'&&plain(s.expr,100)&&/^[\w*/?,# -]+$/.test(s.expr))return s.expr+' '+(/^[a-zA-Z_+/0-9-]{1,48}$/.test(s.tz)?s.tz:'');
  return '自定义计划';
}
export async function clawInventory(c){
  const {topic,add,json,cli,mutate}=c;
  if(topic==='workspace')return workspaceFile(c);
  if(topic==='config')return describeConfig(c,await c.configFile());
  if(topic==='agents'){
    const load=async()=>uniqueBy(list(await json('agents','list'),'agents'),'id');
    for(const a of await load()){
      if(!atom(a.id))continue;
      const name=safe(a.identityName)||safe(a.name);
      add([a.id,a.workspace,a.name,a.identityName],name||a.id,a.id+(a.isDefault?' · 默认智能体':'')+
        (a.name&&a.name!==name?' · 配置名称 '+safe(a.name):''),c.allowed.has(a.id)?'本机已授权':'仅查看',
        !c.allowed.has(a.id)?{}:{rename:async()=>{
          ensure(visibleName(c.value)&&c.value!==name);
          const backup=c.backup(await c.configFile());
          mutate();
          const result=await json('agents','set-identity','--agent',a.id,'--name',c.value);
          ensure(result?.ok!==false&&!result?.error);
          const after=(await load()).find(x=>x.id===a.id);
          ensure(after?.identityName===c.value||after?.name===c.value&&!after.identityName);
          return '已核对智能体身份名称，未更改 ID。原配置备份 '+backup;
        }});
    }
    return '名称可重复。执行目标始终按设备和智能体 ID 识别。显示名称还可能受工作区身份文件影响。';
  }
  if(topic==='plugins'){
    const load=async()=>list(await json('plugins','list'),'plugins');
    const all=await load();
    for(const [i,v] of all.entries()){
      if(!plain(v.id,120)||!v.id||!safe(v.id,120))continue;
      const enabled=v.enabled,op=toggle(enabled);
      const editable=atom(v.id)&&typeof enabled==='boolean'&&all.filter(p=>p.id.toLowerCase()===v.id.toLowerCase()).length===1;
      add([v.id,v.version,v.source,enabled,editable?0:i],v.id,
        [safe(v.name),safe(v.version),safe(v.origin),safe(v.status)].filter(Boolean).join(' · '),
        typeof enabled==='boolean'?label(enabled):'未知',!editable?{}:{[op]:async()=>{
          const backup=c.backup(await c.configFile());
          mutate();await cli(['plugins',op,v.id],60000);
          const after=(await load()).filter(x=>x.id===v.id);
          ensure(after.length===1&&after[0].enabled===!enabled);
          return '已核对插件状态，按需重载网关。原配置备份 '+backup;
        }});
    }
    return '仅操作已安装的唯一插件 ID。需要额外许可或交互确认的插件请在设备上完成。';
  }
  if(topic==='channels'){
    const current=await c.configFile(),raw=directConfig(current.bytes);
    ensure(raw);
    for(const [id,v] of Object.entries(raw.channels||{})){
      if(!atom(id)||['defaults','modelByChannel','channelRoutes','aliases'].includes(id)||!v||typeof v!=='object'||Array.isArray(v))continue;
      const enabled=v.enabled;
      const ops={};
      for(const op of ['enable','disable'])if(enabled!==(op==='enable'))ops[op]=()=>toggleChannel(c,current,id,op==='enable');
      add([id,digest(current.bytes)],id,'已配置账号条目 '+Object.keys(v.accounts||{}).length,
        typeof enabled==='boolean'?label(enabled):'继承默认',ops);
    }
    return '只展示主配置中已有的渠道。开关作用于整个渠道，不能证明上游账号在线。';
  }
  if(topic==='cron'){
    const load=async()=>{
      const r=await json('cron','list','--all'),items=uniqueBy(list(r,'jobs'),'id');
      ensure(!r.hasMore&&(!Number.isInteger(r.total)||r.total===items.length));
      return items;
    };
    for(const j of await load()){
      const owner=j.agentId,canEdit=owner&&c.allowed.has(owner)&&atom(j.id)&&typeof j.enabled==='boolean'&&!j.state?.runningAtMs;
      const op=toggle(j.enabled);
      add([j.id,j.agentId,j.name,j.enabled,j.schedule,j.payload,j.updatedAtMs],safe(j.name)||'定时任务 '+digest(j.id).slice(0,8),
        [atom(owner)?owner:'默认归属',schedule(j.schedule),when(j.state?.nextRunAtMs),safe(j.state?.lastRunStatus)].filter(Boolean).join(' · '),
        j.state?.runningAtMs?'执行中':typeof j.enabled==='boolean'?label(j.enabled):'未知',canEdit?{[op]:async()=>{
          mutate();await cli(['cron',op,j.id],45000);
          const after=(await load()).find(x=>x.id===j.id);
          ensure(after?.enabled===!j.enabled&&after.agentId===owner);
          return '已回读 OpenClaw 定时任务的启用状态';
        }}:{});
    }
    return '仅可操作归属明确、由本机授权且未运行的任务。启用后按原计划调度，不修改任务正文。';
  }
  if(topic==='sessions'){
    const r=await json('sessions','--all-agents','--limit','100').catch(()=>null);
    ensure(r);
    const items=list(r,'sessions');
    for(const s of items){
      const agent=s.agentId,key=s.key;
      if(!atom(agent)||typeof key!=='string'||!key.startsWith('agent:'+agent+':')||!c.allowed.has(agent))continue;
      const age=c.clock()-s.updatedAt;
      const allowed=/^agent:[\w-]+:clawpool:[a-zA-Z0-9_-]+$/.test(key)&&!s.archived&&!s.archivedAt&&
        Number.isSafeInteger(s.updatedAt)&&age>3600000&&!s.active;
      add([agent,key,s.updatedAt,s.sessionId],agent+' · '+digest(key).slice(-10),
        [when(s.updatedAt),safe(s.kind),safe(s.model),Number.isSafeInteger(s.totalTokens)?s.totalTokens+' Token':''].filter(Boolean).join(' · '),
        s.archived||s.archivedAt?'已归档':age<=3600000?'近期活跃':'已记录',!allowed?{}:{archive:async()=>{
          const args=['sessions','archive',key,'--agent',agent];
          const dry=await json(...args,'--dry-run');
          ensure(dry.ok===true&&dry.dryRun===true&&dry.results?.length===1&&dry.results[0].key===key&&dry.results[0].ok===true&&dry.results[0].status==='would_archive');
          const recent=list(await json('sessions','--all-agents','--limit','100'),'sessions').find(x=>x.key===key);
          ensure(recent&&!recent.active&&!recent.archived&&!recent.archivedAt&&recent.agentId===agent&&
            recent.updatedAt===s.updatedAt&&recent.sessionId===s.sessionId);
          mutate();
          const after=await json(...args);
          ensure(after.ok===true&&after.results?.length===1&&after.results[0].key===key&&after.results[0].status==='archived');
          return 'Gateway 已确认归档，保留原会话记录';
        }});
    }
    return '仅上报最近 100 条中的本机授权会话摘要。归档限一小时未活跃的 ClawPool 专用会话，主会话与外部会话不可归档。';
  }
  throw Error();
}
