import {check,validId} from './pool.mjs';
import {cell} from './ledger-export.mjs';
import {staffIdentity} from './staff.mjs';

const hour=3600000,day=24*hour,intervals={'24h':[day,24],'7d':[7*day,7],'30d':[30*day,30],'90d':[90*day,30]};
const groups=['node','person','department','model','source'];
const sources=['manual','trial','workflow','schedule','app','integration','other'];
const orders=['attempts','jobs','success','retries','p95','cost','tokens','gaps','score','time','rate'];
const dimensions=['node','agent','department','model','source','identity'];
const criteria=[...dimensions,'period','from','until','page','group','sort','mode','quality'];
const quality=['all','missing','retry','failed','uncertain','unrated'];
const clean=(s,n)=>typeof s==='string'&&s.length<=n&&s.isWellFormed()&&!/[\p{Cc}\p{Cf}]/u.test(s);
const safe=n=>Number.isFinite(n)&&n>=0&&n<=Number.MAX_SAFE_INTEGER;
const rank=(a,b)=>a<b?-1:a>b?1:0;

function options(d,now){
  check(d&&typeof d==='object'&&!Array.isArray(d)&&Object.keys(d).every(k=>criteria.includes(k)),'请核对分析字段');
  const {period='7d',group='node',sort='attempts',page=1,mode='report',quality:subset='all'}=d;
  check(groups.includes(group)&&orders.includes(sort)&&Number.isSafeInteger(page)&&page>0&&page<=100000&&
    ['report','details','export'].includes(mode)&&quality.includes(subset),'请检查分析视图、排序和页码');
  const filters={};
  for(const key of dimensions){
    const v=d[key];
    if(v===undefined)continue;
    if(v===null)check(!['node','agent'].includes(key),'设备和智能体不能为空');
    else check(key==='node'||key==='agent'?validId(v):key==='identity'?typeof v==='string'&&/^[a-f0-9]{64}$/.test(v):
      key==='source'?sources.includes(v):clean(v,key==='department'?100:301)&&v.trim(),'请核对分析范围');
    filters[key]=v;
  }
  let {from,until}=d,bins;
  if(period==='custom'){
    check(Number.isSafeInteger(from)&&Number.isSafeInteger(until)&&from>0&&until-from>=60000&&
      until-from<=91*day&&until<=now+60000,'选择过去的时间段，跨度为 1 分钟至 91 天');
    until=Math.min(until,now+1);
    check(from<until,'起始时间需早于当前时间');
    bins=Math.min(30,Math.ceil((until-from)/(until-from<=day?hour:day)));
  }else{
    check(from===undefined&&until===undefined&&typeof period==='string'&&Object.hasOwn(intervals,period),'请检查分析周期');
    const [ms,n]=intervals[period];
    until=now+1;from=until-ms;bins=n;
  }
  return {from,until,bins,period,filters,group,sort,page,mode,quality:subset};
}

function empty(){
  return {ids:new Set(),successIds:new Set(),attempts:0,retries:0,failures:0,uncertain:0,requeued:0,
    durations:[],time:0,waits:0,waiting:0,priced:0,unreported:0,missingRate:0,incomplete:0,legacy:0,
    knownCost:0,knownTokens:0,metered:0,ratings:0,points:0};
}
function count(m,r){
  m.ids.add(r.jobId);
  m.attempts++;
  if(r.outcome==='succeeded')m.successIds.add(r.jobId);
  if(r.outcome==='failed')m.failures++;
  if(r.outcome==='uncertain')m.uncertain++;
  if(r.attempt>1)m.retries++;
  if(r.requeued)m.requeued++;
  if(r.duration!==null){m.durations.push(r.duration);m.time+=r.duration;}
  if(r.wait!==null){m.waits++;m.waiting+=r.wait;}
  if(r.score!==null){m.points+=r.score;m.ratings++;}
  if(r.tokens!==null){m.metered++;m.knownTokens+=r.tokens;}
  if(r.cost!==null){m.priced++;m.knownCost+=r.cost;}
  else if(r.pricing==='unreported')m.unreported++;
  else if(r.pricing==='missing_rate')m.missingRate++;
  else if(r.pricing==='legacy')m.legacy++;
  else m.incomplete++;
}
function finish(m){
  const {ids,successIds,durations,points,waiting,knownCost,knownTokens,...s}=m;
  const n=durations.length;
  durations.sort((a,b)=>a-b);
  return {...s,jobs:ids.size,success:successIds.size,rate:m.attempts?successIds.size/m.attempts:null,
    timed:n,p95:n?durations[Math.ceil(n*.95)-1]:null,mean:n?m.time/n:null,wait:m.waits?waiting/m.waits:null,
    score:m.ratings?points/m.ratings:null,gaps:m.attempts-m.priced,
    cost:m.priced&&safe(knownCost)?knownCost:null,tokens:m.metered&&Number.isSafeInteger(knownTokens)?knownTokens:null};
}

// The time basis is the attempt end, including when usage reaches us late.
// Historical identity must survive a department change or a reused node ID.
function query(p,o){
  const {from,until,filters,quality}=o;
  const fields={node:'a.node',agent:'a.agent',identity:'s.identity',department:'e.department',
    model:"u.provider||'/'||u.model",source:'e.source'};
  const conditions=[`a.endedAt>=? AND a.endedAt<?`],params=[from-(until-from),until];
  for(const [k,v] of Object.entries(filters)){
    conditions.push('('+fields[k]+') IS ?');
    params.push(v);
  }
  if(quality!=='all')conditions.push({
    missing:'e.costUsd IS NULL',retry:'a.attempt>1',failed:"a.outcome='failed'",uncertain:"a.outcome='uncertain'",
    unrated:"r.score IS NULL AND a.outcome IN ('succeeded','failed') AND s.identity IS NOT NULL"
  }[quality]);
  const rows=p.sql(`SELECT a.jobId,a.attempt,a.node,a.agent,a.startedAt,a.endedAt,a.requeued,a.outcome,s.identity,
      e.department,e.source,e.costUsd cost,r.score,u.tokens,u.provider||'/'||u.model model,
      CASE WHEN u.jobId IS NULL THEN 'unreported' WHEN e.jobId IS NULL THEN 'legacy'
        ELSE coalesce(e.priceState,'incomplete_usage') END pricing,
      CASE WHEN a.startedAt<=a.endedAt THEN a.endedAt-a.startedAt END duration,
      CASE WHEN a.attempt=1 AND j.createdAt<=a.startedAt THEN a.startedAt-j.createdAt END wait
    FROM job_attempts a
    LEFT JOIN jobs j ON j.id=a.jobId
    LEFT JOIN ledger_entries e USING(jobId,attempt)
    LEFT JOIN usage_runs u USING(jobId,attempt)
    LEFT JOIN staff_attempts s USING(jobId,attempt)
    LEFT JOIN staff_ratings r USING(jobId,attempt)
    WHERE ${conditions.join(' AND ')}
    ORDER BY a.endedAt DESC,a.jobId DESC,a.attempt DESC LIMIT 100001`);
  return rows.iterate(...params);
}

function roster(p){
  const devices=new Map(),staff=new Map();
  for(const n of p.nodes({readOnly:true})){
    if(!p.enabled.has(n.id)||n.mock||n.setupPending)continue;
    devices.set(n.id,n.name||'');
    if(!n.machine?.fingerprint)continue;
    for(const a of n.machine.agents||[]){
      const id=staffIdentity(n,a);
      staff.set(id,{node:n.id,agent:a.id,name:a.name||a.id});
    }
  }
  const profiles=new Map(p.sql("SELECT identity,json_extract(data,'$.name') name FROM staff_profiles").all().map(r=>[r.identity,r.name]));
  return {devices,staff,profiles};
}

function breakdown(o,r,roster){
  const {group}=o;
  if(group==='person'){
    const {node,agent,identity}=r,current=roster.staff.get(identity);
    const name=roster.profiles.get(identity)||current?.name||agent;
    return {name,filter:{node,agent,identity},current:!!current};
  }
  if(group==='node')return {name:roster.devices.get(r.node)||r.node,filter:{node:r.node},current:roster.devices.has(r.node)};
  return {name:r[group],filter:{[group]:r[group]}};
}

export function analytics(p,body){
  const now=p.clock(),o=options(body,now),{from,until,bins,group,sort,mode,filters,page}=o;
  const span=until-from,history=from-span;
  const totals=[empty(),empty()],series=Array.from({length:bins},()=>empty());
  const rows=new Map(),details=[],devices=new Set(),people=new Set();
  const directory=roster(p);
  const key=r=>group==='person'?JSON.stringify([r.node,r.agent,r.identity]):r[group];
  const include=r=>{
    let target=rows.get(key(r));
    if(!target){
      target={...breakdown(o,r,directory),m:empty()};
      rows.set(key(r),target);
    }
    return target.m;
  };
  // Only show the current inactive roster when no historical business
  // filter is requested. A present assignment cannot prove an old one.
  if(mode!=='details'&&o.quality==='all'&&Object.keys(filters).every(k=>['node','agent','identity'].includes(k))){
    if(group==='node'&&!filters.agent&&!Object.hasOwn(filters,'identity')){
      for(const node of directory.devices.keys())if(!filters.node||filters.node===node)include({node});
    }else if(group==='person'){
      for(const [identity,r] of directory.staff)if(Object.entries(filters).every(([k,v])=>v===(k==='identity'?identity:r[k])))include({...r,identity});
    }
  }
  const choices=Object.fromEntries(['node','department','agent','model'].map(k=>[k,new Set()]));
  let scanned=0;
  for(const r of query(p,o)){
    check(++scanned<=100000,'本期与上期合计超过 10 万次执行，请缩短周期或筛选设备',413);
    if(r.endedAt<from){
      if(mode!=='details')count(totals[1],r);
      continue;
    }
    if(mode==='details'){
      if(totals[0].attempts>=(page-1)*20&&details.length<20)details.push(r);
      totals[0].attempts++;
      continue;
    }
    count(totals[0],r);
    count(series[Math.min(bins-1,Math.floor((r.endedAt-from)*bins/span))],r);
    count(include(r),r);
    devices.add(r.node);people.add(JSON.stringify([r.node,r.agent,r.identity]));
    for(const [k,values] of Object.entries(choices))if(r[k]!==null)values.add(r[k]);
  }
  const base={now,history,from,until,group,filters,quality:o.quality,period:o.period,sort};
  if(mode==='details')return {...base,page,total:totals[0].attempts,items:details};
  const groups=[...rows].map(([key,{m,...desc}])=>({key,...desc,...finish(m)}));
  groups.sort((a,b)=>(a[sort]===null)-(b[sort]===null)||rank(b[sort],a[sort])||rank(a.key,b.key));
  const exporting=mode==='export';
  check(!exporting||groups.length<=5000,'导出超过 5000 行，请缩小范围',413);
  const n=Math.min(page,Math.max(1,Math.ceil(groups.length/12)));
  for(const node of directory.devices.keys())choices.node.add(node);
  for(const s of directory.staff.values())if(!filters.node||filters.node===s.node)choices.agent.add(s.agent);
  const limit=exporting?groups.length:12,offset=exporting?0:(n-1)*limit;
  const result={...base,total:groups.length,page:exporting?1:n,items:groups.slice(offset,offset+limit)};
  if(exporting)return {...result,summary:finish(totals[0])};
  return {...result,summary:{...finish(totals[0]),devices:devices.size,people:people.size},previous:finish(totals[1]),
    series:series.map((m,i)=>({from:from+Math.ceil(i*span/bins),until:from+Math.ceil((i+1)*span/bins),...finish(m)})),
    choices:Object.fromEntries(Object.entries(choices).map(([k,v])=>[k,[...v].sort()]))};
}

export function exportAnalytics(p,user,body){
  check(user.role==='admin'&&p.access.identity(user.id)?.role==='admin'&&body.mode==='export','仅管理员可导出分析报表',403);
  const result=analytics(p,body);
  const columns={jobs:'涉及任务',attempts:'结束次数',success:'成功交付',rate:'执行成功比例',failures:'失败次数',
    uncertain:'结果不明',retries:'重试执行',requeued:'自动重排',time:'累计执行毫秒',mean:'平均执行毫秒',p95:'P95 执行毫秒',
    wait:'平均首次等待毫秒',waits:'首次等待样本',priced:'已计价次数',gaps:'计价缺口',unreported:'未回传',missingRate:'缺单价',
    incomplete:'用量不全或溢出',legacy:'缺历史快照',cost:'已估部分 USD',metered:'有 Token 次数',tokens:'已知 Token',
    ratings:'评价次数',score:'平均评价'};
  const rows=[['开始 UTC','结束 UTC（不含）','分组','筛选条件','名称','归属标识',...Object.values(columns)]];
  const meta=[new Date(result.from).toISOString(),new Date(result.until).toISOString(),result.group,
    JSON.stringify({...result.filters,quality:result.quality})];
  for(const r of [{name:'合计',...result.summary},...result.items])
    rows.push([...meta,r.name,JSON.stringify(r.filter),...Object.keys(columns).map(k=>r[k])]);
  const filename='ClawPool-'+result.group+'-'+result.now+'.csv';
  p.access.audit(user,'导出数据分析',filename+' / '+result.total);
  return {filename,content:'\uFEFF'+rows.map(row=>row.map(cell).join(',')).join('\r\n')+'\r\n'};
}
