// Historical attempt fixtures in memory. The only socket is a temporary
// loopback HTTP controller. No OpenClaw processes or model calls are used.
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {randomBytes} from 'node:crypto';
import {createPoolServer} from '../lib/http.mjs';

const key=()=>randomBytes(32).toString('base64url');
const nodes=Array.from({length:30},(_,i)=>'Mini-'+(i+1));
const members=Array.from({length:20},(_,i)=>'Writer-'+(i+1));
const admin=key(),workers=Object.fromEntries(nodes.map(node=>[node,key()]));
const day=86400_000,end=Date.UTC(2027,3,1,12);
let now=end;
const {server,pool,fleet}=createPoolServer({admin,workers,file:':memory:',clock:()=>now,accountingEnv:{},recoveryEnv:{}});
const rows=[];
const compare=(a,b)=>b.startedAt-a.startedAt||(a.id<b.id?1:a.id>b.id?-1:b.attempt-a.attempt);
const count=entries=>{
  const result={all:entries.length,jobs:new Set(entries.map(r=>r.id)).size,
    running:0,succeeded:0,failed:0,uncertain:0,requeued:0,later:0,late:0,review:0};
  for(const r of entries){
    result[r.outcome]++;
    for(const property of ['requeued','later','late'])if(r[property])result[property]++;
    if(r.status==='review')result.review++;
  }
  return result;
};

function seed(){
  const job=pool.sql('UPDATE jobs SET status=?,attempts=?,node=?,updatedAt=?,output=? WHERE id=?');
  const assign=pool.sql('UPDATE routing SET assignedAgent=? WHERE job=?');
  const run=pool.sql(`INSERT INTO job_attempts(jobId,attempt,node,agent,startedAt,endedAt,outcome,requeued)
    VALUES(?,?,?,?,?,?,?,?)`);
  const usage=pool.sql(`INSERT INTO usage_runs(jobId,attempt,agent,ok,recordedAt,tokens,provider,model)
    VALUES(?,?,?,?,?,?,'private-provider','private-model')`);
  const lateReport=pool.sql('INSERT INTO late_reports(jobId,attempt,receivedAt,outcome,tokens,output) VALUES(?,?,?,?,?,?)');
  const resolution=pool.sql('INSERT INTO resolutions(job,actor,note,at) VALUES(?,?,?,?)');
  const groups=[
    ['succeeded'],['failed'],['uncertain'],['failed','succeeded'],
    ['uncertain','succeeded'],['failed','uncertain'],['failed','uncertain'],
    ['uncertain','failed','succeeded'],['failed','succeeded'],['uncertain']
  ];
  // Equal start times span pages. UUID order is intentionally unrelated to insertion order.
  // The same member name can occur on all thirty Macs and as a role name.
  for(let i=0;i<2400;i++){
    const variant=Math.floor(i/7)%groups.length,series=groups[variant],attempts=series.length;
    const auto=[3,4,6,7].includes(variant),lost=[4,7].includes(variant),closed=[6,9].includes(variant);
    const byRole=Math.floor(i/11)%2===0;
    const member=Math.floor(i/nodes.length)%members.length;
    const target=byRole?members[(member+11)%members.length]:members[member];
    const status=closed?'cancelled':series.at(-1)==='uncertain'?'review':series.at(-1);
    const first=end-32*day+Math.floor(i/37)*Math.floor((32*day-300_000)/65);
    const step=lost?50_000:0,last=first+step*(attempts-1);
    const resolvedAt=closed?last+100:null;
    now=first;
    const {id}=pool.create({agent:target,byRole,prompt:'private-instruction-'+i,maxAttempts:auto?2:1,safeToReplay:lost},
      'private-request-'+i);
    for(let n=0;n<attempts;n++){
      const attempt=n+1,node=nodes[(i+n)%nodes.length],outcome=series[n];
      const agent=byRole?members[(member+n)%members.length]:target;
      const startedAt=first+n*step,endedAt=startedAt+(lost&&n===0?45_000:0);
      const tokens=(i+n)%17===0?null:(i*123+n*59)%500;
      const later=attempt<attempts,requeued=auto&&n===0;
      const late=lost&&n===0?{receivedAt:last+1000,outcome:variant===4?'failed':'succeeded',tokens}:null;
      if(!later){
        job.run(status,attempts,node,resolvedAt??endedAt,'private-result-'+i,id);
        if(byRole)assign.run(agent,id);
        if(closed)resolution.run(id,'private-admin','private-note',resolvedAt);
      }
      run.run(id,attempt,node,agent,startedAt,endedAt,outcome,+requeued);
      usage.run(id,attempt,agent,outcome==='uncertain'?null:+(outcome==='succeeded'),late?.receivedAt??endedAt,tokens);
      if(late)lateReport.run(id,attempt,late.receivedAt,late.outcome,tokens,'private-late-result');
      rows.push({id,attempt,node,agent,target,byRole,startedAt,endedAt,outcome,requeued,later,tokens,late,status,attempts,resolvedAt});
    }
  }
  now=end;
  const node=nodes[0],agent=members[0];
  fleet.heartbeat({id:node,instance:'private-instance',mock:false,agents:members,tags:[],slots:3,cpu:8,memory:11,running:[],
    machine:{agents:members.map(id=>({id})),skills:[],gateway:true,ready:true,checkedAt:now,fingerprint:'a'.repeat(64)}});
  const {id}=pool.create({agent,prompt:'private-current'});
  const {job:active}=pool.claim(node);
  assert.equal(active.id,id);
  rows.push({id,attempt:1,node,agent,target:agent,byRole:false,startedAt:now,endedAt:null,outcome:'running',
    requeued:false,later:false,tokens:null,late:null,status:'running',attempts:1,resolvedAt:null});
  pool.create({agent,prompt:'private-unclaimed'});
  return {id:node,lease:active.lease,jobId:id};
}

try{
  const lease=pool.transaction(seed);
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const url='http://127.0.0.1:'+server.address().port+'/api/executions/history';
  let largestPageBytes=0;
  async function history(body){
    const r=await fetch(url,{method:'POST',headers:{Authorization:'Bearer '+admin,'Content-Type':'application/json'},
      body:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(10000)});
    assert.equal(r.status,200);
    const text=await r.text();
    assert.doesNotMatch(text,/private-|prompt|output|requestKey|lease|hostname|fingerprint|usage|provider/);
    largestPageBytes=Math.max(largestPageBytes,Buffer.byteLength(text));
    return JSON.parse(text);
  }
  const ordered=rows.sort(compare);
  const changes=()=>pool.sql('SELECT total_changes() n').get().n;
  const before=changes(),started=performance.now();
  async function scan(query,scope,selected=scope){
    const counts=count(scope),pages=Math.ceil(selected.length/20),seen=new Set();
    for(let page=1;page<=pages+1;page++){
      const result=await history({...query,page});
      assert.deepEqual(result,{now,page,pageSize:20,total:selected.length,counts,
        items:selected.slice((page-1)*20,page*20)});
      for(const item of result.items)seen.add(item.id+'/'+item.attempt);
    }
    assert.equal(seen.size,selected.length);
    return pages;
  }
  const pages=await scan({},ordered);
  const node=nodes[0],agent=members[0];
  await scan({node},ordered.filter(r=>r.node===node));
  await scan({agent},ordered.filter(r=>r.agent===agent));
  await scan({node,agent},ordered.filter(r=>r.node===node&&r.agent===agent));
  const recent=ordered.filter(r=>r.byRole&&r.startedAt>=now-7*day);
  await scan({period:'7d',target:'role',filter:'review'},recent,recent.filter(r=>r.status==='review'));
  const late=ordered.filter(r=>r.late);
  await scan({filter:'late'},ordered,late);
  const first=ordered.at(-1);
  await scan({q:first.id.toUpperCase()},ordered.filter(r=>r.id===first.id));
  const match=ordered.filter(r=>!r.byRole&&r.startedAt>=now-day&&r.node.toLowerCase().includes('mini-1'));
  await scan({target:'agent',period:'24h',q:'miNi-1',filter:'later'},match,match.filter(r=>r.later));
  await scan({q:'private-'},[]);
  assert.equal(changes(),before);
  const readMs=Math.round(performance.now()-started);
  pool.finish({...lease,ok:true,output:'private-finished'});
  const updated=await history({filter:'running'});
  assert.equal(updated.total,0);
  assert.equal(updated.counts.succeeded,count(ordered).succeeded+1);
  console.log(JSON.stringify({nodes:nodes.length,members:nodes.length*members.length,pages,
    counts:count(ordered),largestPageBytes,readMs}));
}finally{
  server.closeAllConnections();
  await new Promise(resolve=>server.close(resolve));
}
