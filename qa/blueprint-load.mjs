// A scheduling scenario, not a measure of model throughput. No CLI, accounts or physical hosts.
import assert from 'node:assert/strict';
import {randomBytes,createHash} from 'node:crypto';
import {once} from 'node:events';
import {createPoolServer} from '../lib/http.mjs';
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
  async function api(path,body,id){
    const r=await fetch(base+path,{method:body?'POST':'GET',body:body?JSON.stringify(id?{...body,id,instance:id}:body):undefined,
      headers:{'Content-Type':'application/json',Authorization:'Bearer '+(id?workers[id]:admin)},signal:AbortSignal.timeout(15000)});
    const result=await r.json();
    assert.ok(r.ok,path+' '+r.status+' '+result.error);
    return result;
  }
  const heartbeat=(id,removed=false)=>api('worker/heartbeat',{agents,slots:5,tags:[],cpu:12,memory:50,mock:false,running:[],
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
  console.log(JSON.stringify({simulatedMacs:30,agents:600,batches:12,parallelLeases:150,queuedAtCapacity:1,
    duplicateAssignments:0,checksMs:Math.round(performance.now()-start)}));
}finally{
  await new Promise(done=>server.close(done));
}
