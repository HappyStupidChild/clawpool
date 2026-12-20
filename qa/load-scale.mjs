// Validate the interval calculation with an independent minute grid.
// All fixture boundaries are aligned to exact minutes relative to a fixed
// clock. No production history, scheduler writes, listeners or agents.
import assert from 'node:assert/strict';
import {Pool} from '../lib/pool.mjs';
import {executionLoad} from '../lib/load.mjs';
import {prepareExecutions} from '../lib/executions.mjs';

const minute=60000,day=1440,span=30*day,now=Date.UTC(2027,1,18,10,12,17,123);
const epoch=i=>now+(i-span)*minute;
const labels=(base,count)=>Array.from({length:count},(_,i)=>base+'-'+String(i+1).padStart(2,'0'));
const nodes=labels('mini',30),members=labels('agent',20),removed='historical';
const p=new Pool({file:':memory:',enabled:new Set(nodes),clock:()=>now});
prepareExecutions(p);
const runs=[];
function seed(){
  const insert=p.sql(`INSERT INTO job_attempts(jobId,attempt,node,agent,startedAt,endedAt,outcome)
    VALUES(?,1,?,?,?,?,?)`);
  function add(node,agent,start,end){
    const index=runs.length;
    const outcome=end===null?'running':index%97===0?'uncertain':index%13===0?'failed':'succeeded';
    insert.run('private-'+index,node,agent,epoch(start),end===null?null:epoch(end),outcome);
    runs.push({node,agent,start,end,outcome});
  }
  for(const [i,node] of nodes.entries()){
    p.heartbeat({id:node,agents:members,tags:[],slots:5,mock:false,cpu:8,memory:30,running:[]});
    // Keep the final member idle. Include a former member on each Mac.
    for(let d=0;d<30;d++){
      for(let shift=0;shift<2;shift++)for(let j=0;j<members.length-1;j++){
        const begin=d*day+60+shift*720+3*(i%7)+10*Math.floor(j/4);
        add(node,members[j],begin,begin+1+(d+i+j+shift)%9);
      }
      add(node,'former',d*day+30,d*day+31+i%5);
    }
    add(node,members[0],span-3-i%3,null);
  }
  // The historical node has an interval already open at the left boundary
  // of each range. No new start may be counted for the clipped portion.
  for(const days of [30,7,1]){
    const from=span-days*day;
    add(removed,'former',from-1,from+1);
  }
  add(nodes[0],members[1],span,null);
  add(nodes[1],members[1],span,span);
  add('outside','former',-10,0);
}

const stats=()=>({attempts:0,active:0,uncertain:0,workMs:0,busyMs:0,peak:0});
function occupancy(data,grid){
  for(const depth of grid.values()){
    if(depth>0)data.busyMs+=minute;
    data.workMs+=depth*minute;
    data.peak=Math.max(data.peak,depth);
  }
}
const compare=(a,b)=>a===b?0:a<b?-1:1;
function expected(days,view,filter,node){
  const begin=span-day*days,n=days===30?30:days===7?28:24,width=(span-begin)/n;
  const rows=new Map(),grid=new Uint16Array(span-begin);
  const identify=(id,agent,registered)=>{
    const k=id+'/'+agent;
    if(!rows.has(k))rows.set(k,{node:id,agent,registered,name:'',online:nodes.includes(id),
      ...stats(),lastAt:null,records:[]});
    return rows.get(k);
  };
  for(const id of nodes){
    if(node&&node!==id)continue;
    if(view==='agents')for(const member of members)identify(id,member,true);
    else identify(id,null,true);
  }
  for(const run of runs){
    if(node&&node!==run.node||run.start<begin&&run.end!==null&&run.end<=begin)continue;
    identify(run.node,view==='agents'?run.agent:null,false).records.push(run);
  }
  const series=Array.from({length:n},(_,i)=>({from:epoch(begin+i*width),until:epoch(begin+(i+1)*width),
    attempts:0,peak:0,workMs:0}));
  const summary={nodes:0,...stats()},counts={all:0,used:0,unused:0,history:0},items=[];
  for(const {records,...row} of rows.values()){
    const kind=!row.registered?'history':records.length?'used':'unused';
    counts.all++;counts[kind]++;
    if(filter!=='all'&&kind!==filter)continue;
    const rowGrid=new Map();
    for(const run of records){
      row.attempts++;
      if(run.outcome==='running')row.active++;
      if(run.outcome==='uncertain')row.uncertain++;
      row.lastAt=Math.max(row.lastAt??0,epoch(run.start));
      if(run.start>=begin)series[Math.min(n-1,Math.floor((run.start-begin)/width))].attempts++;
      for(let i=Math.max(begin,run.start);i<(run.end??span);i++){
        rowGrid.set(i,(rowGrid.get(i)||0)+1);
        grid[i-begin]++;
      }
    }
    occupancy(row,rowGrid);
    for(const field of ['attempts','active','uncertain'])summary[field]+=row[field];
    items.push(row);
  }
  summary.nodes=new Set(items.map(r=>r.node)).size;
  occupancy(summary,grid);
  for(const [i,depth] of grid.entries()){
    const bucket=series[Math.floor(i/width)];
    bucket.workMs+=depth*minute;
    bucket.peak=Math.max(bucket.peak,depth);
  }
  items.sort((a,b)=>b.busyMs-a.busyMs||compare(a.node,b.node)||compare(a.agent,b.agent));
  return {items,counts,summary,series};
}

let pages=0;
function verify(days,view,filter='all',node=''){
  const period=days===1?'24h':days+'d';
  const {items,counts,summary,series}=expected(days,view,filter,node);
  const seen=new Set();
  for(let page=1;page<=Math.ceil(items.length/20)+1;page++){
    const result=executionLoad(p,{period,view,filter,node,page});
    pages++;
    assert.deepEqual(result,{period,view,now,from:epoch(span-days*day),page,pageSize:20,total:items.length,
      counts,summary,series,items:items.slice((page-1)*20,page*20)});
    for(const r of result.items)seen.add(r.node+'/'+r.agent);
  }
  assert.equal(seen.size,items.length);
  return {counts,summary};
}

try{
  p.transaction(seed);
  const changes=()=>p.sql('SELECT total_changes() n').get().n;
  const before=changes(),start=performance.now();
  p.db.exec('PRAGMA query_only=ON');
  const agents=verify(30,'agents');
  const machines=verify(30,'nodes');
  assert.deepEqual(agents.summary,machines.summary);
  assert.deepEqual(agents.counts,{all:631,used:570,unused:30,history:31});
  assert.deepEqual(machines.counts,{all:31,used:30,unused:0,history:1});
  assert.equal(agents.summary.attempts,runs.length-1);
  verify(7,'nodes');
  verify(7,'agents','history');
  verify(1,'agents','unused');
  verify(1,'agents','used');
  verify(30,'agents','all',nodes.at(-1));
  assert.equal(changes(),before);
  console.log(JSON.stringify({macs:nodes.length,agents:nodes.length*members.length,attempts:agents.summary.attempts,
    historicalMembers:agents.counts.history,peak:agents.summary.peak,pages,writes:changes()-before,
    elapsedMs:Math.round(performance.now()-start)}));
}finally{p.close();}
