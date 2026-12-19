// A scheduling scenario, not a measure of model throughput. No CLI, accounts or physical hosts.
import assert from 'node:assert/strict';
import {randomBytes,createHash} from 'node:crypto';
import {once} from 'node:events';
import {createPoolServer} from '../lib/http.mjs';
import {releaseVersion,trialPrompt} from '../lib/protocol.mjs';
const token=()=>randomBytes(32).toString('hex');
const nodes=Array.from({length:30},(_,i)=>'sample-'+(i+1));
const agents=Array.from({length:20},(_,i)=>'agent-'+(i+1));
const workers=Object.fromEntries(nodes.map(n=>[n,token()]));
const admin=token();
let now=1781680000000;
const {server,pool}=createPoolServer({workers,admin,clock:()=>now,recoveryEnv:{}});
const start=performance.now();
try{
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port+'/api/';
  async function api(path,body,id,requestId){
    const r=await fetch(base+path,{method:body?'POST':'GET',body:body?JSON.stringify(id?{...body,id,instance:id}:body):undefined,
      headers:{...(requestId?{'Idempotency-Key':requestId}:{}),'Content-Type':'application/json',Authorization:'Bearer '+(id?workers[id]:admin)},signal:AbortSignal.timeout(15000)});
    const result=await r.json();
    assert.ok(r.ok,path+' '+r.status+' '+result.error);
    return result;
  }
  const heartbeat=(id,removed=false)=>api('worker/heartbeat',{agents,slots:5,tags:[],cpu:12,memory:50,mock:false,running:[],
    workerVersion:releaseVersion,delivery:{pending:0,oldestAt:null,expired:0,fault:false,blocked:false},
    machine:{fingerprint:createHash('sha256').update(id).digest('hex'),ready:true,gateway:true,checkedAt:now,
      agents:agents.map((agent,i)=>({id:agent,skills:removed&&!i?null:[{name:'digest',enabled:true,eligible:true}]})),skills:[]}},id);
  await Promise.all(nodes.map(n=>heartbeat(n)));
  const {id}=await api('blueprints',{name:'简报组',roles:['news'],limit:1,skills:['digest']});
  const path='blueprints/'+id;
  const {targets}=await api(path);
  assert.equal(targets.length,600);
  // One preview split across independent batches must remain valid for untouched targets.
  for(let i=0;i<targets.length;i+=50){
    const part=targets.slice(i,i+50).map(({node,agent,version})=>({node,agent,version}));
    const result=await api(path+'/apply',{targets:part});
    assert.equal(result.changed,50);
  }
  const status=async()=>(await api('state')).blueprintSummary;
  assert.deepEqual(await status(),{assigned:600,drift:0,unavailable:0});
  const submit=()=>api('jobs',{byRole:true,agent:'news',skill:'digest',prompt:'模拟简报'});
  const ids=new Set((await Promise.all(Array.from({length:151},submit))).map(r=>r.id));
  const active=new Map();
  for(let slot=0;slot<5;slot++)await Promise.all(nodes.map(async n=>{
    const {job}=await api('worker/claim',{},n);
    assert.ok(job&&ids.delete(job.id));
    assert.equal(job.skill,'digest');
    assert.ok(agents.includes(job.agent));
    assert.ok(!active.has(n+'/'+job.agent));
    active.set(n+'/'+job.agent,{n,job});
  }));
  assert.equal(active.size,150);
  assert.equal(ids.size,1);
  for(const n of nodes)assert.equal((await api('worker/claim',{},n)).job,null);
  assert.ok((await api('state')).nodes.every(n=>n.freeSlots===0&&n.active===5));
  await Promise.all([...active.values()].map(({n,job})=>api('worker/finish',{jobId:job.id,lease:job.lease,ok:true,output:'ok'},n)));
  assert.equal(pool.state().counts.succeeded,150);
  await api('jobs/'+[...ids][0]+'/cancel',{expectedAttempt:0});
  await heartbeat(nodes[0],true);
  assert.deepEqual(await status(),{assigned:600,drift:1,unavailable:1});
  now+=21_000;
  assert.deepEqual(await status(),{assigned:600,drift:1,unavailable:600});
  await Promise.all(nodes.map(n=>heartbeat(n)));
  assert.deepEqual(await status(),{assigned:600,drift:0,unavailable:0});
  assert.equal((await api('blueprints')).changes.length,12);
  const checksMs=Math.round(performance.now()-start);
  const check=()=>api('readiness?requireTrials=1&requireBlueprints=1');
  const missing=await check();
  assert.equal(missing.nodes.length,30);
  assert.ok(missing.nodes.every(n=>n.agentsPassed===0 && n.trialReady && n.agentsRequired===20));
  const trialTargets=missing.nodes.flatMap(n=>n.agents.map(a=>({node:n.id,agent:a.id,version:a.version})));
  const outstanding=new Map();
  for(let i=0;i<targets.length;i+=10){
    const slice=trialTargets.slice(i,i+10);
    const batch=await api('trials',{targets:slice,confirm:true},null,'check-'+i);
    assert.equal(batch.items.length,10);
    for(const {jobId,node,agent} of batch.items)outstanding.set(jobId,{node,agent});
  }
  assert.equal(outstanding.size,600);
  for(let wave=0;wave<4;wave++){
    const leased=[];
    for(let i=0;i<5;i++)await Promise.all(nodes.map(async n=>{
      const {job}=await api('worker/claim',{},n);
      assert.ok(job && job.prompt===trialPrompt && job.timeoutSec===120);
      assert.deepEqual(outstanding.get(job.id),{node:n,agent:job.agent});
      assert.ok(outstanding.delete(job.id));
      leased.push([n,job]);
    }));
    assert.equal(leased.length,150);
    await Promise.all(leased.map(([n,job])=>api('worker/finish',{jobId:job.id,lease:job.lease,
      ok:true,output:'CLAWPOOL_OK',durable:true},n)));
  }
  assert.equal(outstanding.size,0);
  assert.equal((await api('state')).jobs.length,200);
  const ready=await check();
  assert.ok(ready.nodes.every(n=>!n.issues.length && n.agentsPassed===20 && n.agents.every(a=>a.latestSuccess)));
  // Local simulation has no controller backup. Agent coverage cannot bypass this blocker.
  assert.equal(ready.automaticPass,false);
  assert.ok(ready.blockers.some(s=>s.includes('备份')));
  const batches=new Set();
  for(let next='',page=0;page<3;page++){
    const {items,nextBefore}=await api('trials'+next);
    for(const batch of items){
      assert.ok(batch.items.every(i=>i.matched===true));
      batches.add(batch.id);
    }
    next=nextBefore?'?before='+nextBefore:'';
    assert.equal(Boolean(next),page<2);
  }
  assert.equal(batches.size,60);
  console.log(JSON.stringify({simulatedMacs:30,agents:600,batches:12,parallelLeases:150,queuedAtCapacity:1,
    duplicateAssignments:0,checksMs,trialBatches:batches.size,matchedTrials:600,backupBlockerPreserved:true}));
}finally{
  await new Promise(done=>server.close(done));
}
