import {check,validId} from './pool.mjs';

const day=86_400_000;
const periods={'24h':[day,24],'7d':[7*day,28],'30d':[30*day,30]};
const pageSize=20;
const compare=(a,b)=>a===b?0:a<b?-1:1;
const metric=()=>({attempts:0,active:0,busyMs:0,workMs:0,peak:0,uncertain:0});

function criteria({view='nodes',period='24h',node='',q='',filter='all',sort='busy',page=1,...other}){
  check(!Object.keys(other).length&&['nodes','agents'].includes(view)&&
    typeof period==='string'&&Object.hasOwn(periods,period)&&(node===''||validId(node))&&
    ['all','used','unused','history'].includes(filter)&&['busy','least','peak','attempts'].includes(sort)&&
    Number.isSafeInteger(page)&&page>=1&&page<=1000000,'请核对负载分析的范围、排序与页码');
  check(typeof q==='string'&&q.length<=120&&q.isWellFormed()&&!/[\x00-\x1f\x7f]/.test(q),
    '请输入最多 120 个字符的设备或智能体关键词');
  return {view,period,node,q:q.trim().toLowerCase(),filter,sort,page};
}

// Times are relative to the window. Encode an end as 2*t and a start as
// 2*t+1 so touching half-open intervals never create a spurious peak.
// A second sweep over the selected rows computes the true concurrent peak,
// not the sum of each Mac's maximum. No per-minute sampling or rounding.
function measure(stats,edges,series){
  edges.sort((a,b)=>a-b);
  let previous=0,depth=0,bin=0;
  for(const edge of edges){
    const time=Math.floor(edge/2);
    if(depth&&time>previous){
      stats.peak=Math.max(stats.peak,depth);
      stats.busyMs+=time-previous;
      stats.workMs+=depth*(time-previous);
      if(series){
        let t=previous+series[0].from;
        const end=time+series[0].from;
        while(t<end){
          while(series[bin].until<=t)bin++;
          const part=series[bin],next=Math.min(end,part.until);
          part.peak=Math.max(part.peak,depth);
          part.workMs+=(next-t)*depth;
          t=next;
        }
      }
    }
    depth+=edge%2?1:-1;
    previous=time;
  }
}

// This report compares recorded execution intervals. The current roster is
// used only to identify unused and historical identities, never to infer
// past capacity, uptime, or who processed an old task.
export function executionLoad(pool,input={}){
  const {view,period,node,q,filter,sort,page}=criteria(input);
  const now=pool.clock(),[duration,bins]=periods[period],from=now-duration,width=duration/bins;
  const series=Array.from({length:bins},(_,i)=>({from:from+i*width,until:from+(i+1)*width,peak:0,workMs:0,attempts:0}));
  const details=new Map(pool.nodes({now,readOnly:true}).map(n=>[n.id,n]));
  const enabled=pool.enabled??new Set(details.keys());
  const rows=new Map(),allEdges=[],summary={nodes:0,...metric()};
  const identify=(id,agent,registered,agentName='')=>{
    const key=agent===null?id:id+'/'+agent;
    if(rows.has(key))return rows.get(key);
    const n=enabled.has(id)?details.get(id):null;
    const name=n?.name||'';
    if(q&&![id,name,agent,agentName].some(value=>value?.toLowerCase().includes(q))){
      rows.set(key,null);
      return null;
    }
    const row={node:id,agent,name,...(agentName?{agentName}:{}),registered,online:!!n?.online,...metric(),lastAt:null};
    const record={row,edges:[]};
    rows.set(key,record);
    return record;
  };
  for(const id of enabled){
    if(node&&node!==id)continue;
    if(view==='nodes')identify(id,null,true);
    else{
      const n=details.get(id);
      // Only label a current node/agent pair from that same node's inventory.
      if(n?.machine?.agents)for(const a of n.machine.agents)identify(id,a.id,true,a.name);
      else for(const agent of n?.reportedAgents??n?.agents??[])identify(id,agent,true);
    }
  }

  // Both branches have partial indexes. A claim that precedes the window
  // can contribute time even when there have been no new claims today.
  const cols='SELECT node,agent,startedAt,endedAt,outcome FROM job_attempts WHERE startedAt<=? ';
  const narrowed=node?' AND node=?':'';
  const query=cols+'AND endedAt>=?'+narrowed+' UNION ALL '+cols+'AND endedAt IS NULL'+narrowed;
  const args=node?[now,from,node,now,node]:[now,from,now];
  for(const run of pool.sql(query).iterate(...args)){
    const {startedAt,endedAt,outcome}=run;
    if(startedAt<from&&endedAt===from)continue;
    const record=identify(run.node,view==='nodes'?null:run.agent,false);
    if(!record)continue;
    const {row,edges}=record;
    row.attempts++;
    if(outcome==='running')row.active++;
    if(outcome==='uncertain')row.uncertain++;
    row.lastAt=row.lastAt===null?startedAt:Math.max(row.lastAt,startedAt);
    if(filter!=='all'&&filter!==(row.registered?'used':'history'))continue;
    const left=Math.max(from,startedAt)-from,right=Math.min(now,endedAt??now)-from;
    if(startedAt>=from)series[Math.min(bins-1,Math.floor(left/width))].attempts++;
    if(right>left){
      edges.push(2*left+1,2*right);
      allEdges.push(2*left+1,2*right);
    }
  }

  const counts={all:0,used:0,unused:0,history:0},matched=[],devices=new Set();
  for(const record of rows.values()){
    if(!record)continue;
    const {row,edges}=record;
    const kind=!row.registered?'history':row.attempts?'used':'unused';
    counts.all++;
    counts[kind]++;
    if(filter!=='all'&&filter!==kind)continue;
    measure(row,edges);
    devices.add(row.node);
    summary.active+=row.active;
    summary.attempts+=row.attempts;
    summary.uncertain+=row.uncertain;
    matched.push(row);
  }
  summary.nodes=devices.size;
  measure(summary,allEdges,series);
  const rank=row=>sort==='least'?row.busyMs:sort==='busy'?-row.busyMs:-row[sort];
  matched.sort((a,b)=>rank(a)-rank(b)||compare(a.node,b.node)||compare(a.agent,b.agent));
  const offset=(page-1)*pageSize;
  return {now,from,view,period,page,pageSize,total:matched.length,counts,summary,series,
    items:matched.slice(offset,offset+pageSize)};
}
