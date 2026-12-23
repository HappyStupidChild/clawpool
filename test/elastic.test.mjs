import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {randomBytes} from 'node:crypto';
import {createPoolServer} from '../lib/http.mjs';
import {master} from '../lib/access.mjs';

async function rig(t){
  let now=Date.UTC(2027,0,1);
  const key=()=>randomBytes(32).toString('hex'),admin=key();
  const {server,pool,fleet}=createPoolServer({file:':memory:',workers:{mini:key(),other:key()},admin,
    clock:()=>now,recoveryEnv:{},accountingEnv:{}});
  const staff=pool.access.issue({id:'shift',role:'operator'},master).token;
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>new Promise(r=>server.close(r)));
  const api=async(data,status=200,token=admin)=>{
    const r=await fetch('http://127.0.0.1:'+server.address().port+'/api/elastic',{
      method:data?'POST':'GET',body:data?JSON.stringify(data):undefined,
      headers:{authorization:'Bearer '+token,'content-type':'application/json'}});
    assert.equal(r.status,status);
    return r.json();
  };
  const beat=({node='mini',seconds=15,gateway=true,receipt,machine={},...rest}={})=>{
    now+=seconds*1000;
    return pool.transaction(()=>fleet.heartbeat({id:node,instance:node,agents:['main'],slots:6,tags:[],cpu:10,memory:20,
      running:[],mock:false,receipt,delivery:{blocked:false,fault:false,pending:0,oldestAt:null,expired:0},...rest,
      machine:{fingerprint:(node==='mini'?'a':'b').repeat(64),gateway,managed:true,ready:gateway,version:'2026.10.1',
        recoveryGuard:true,startup:{gateway:'ready'},agents:[{id:'main'}],skills:[],diskFreeGB:150,checkedAt:now,...machine}}));
  };
  const status=async()=>(await api()).items.find(n=>n.node==='mini');
  const body=async overrides=>{
    const {node,revision,policy,fingerprint}=await status();
    return {node,revision,fingerprint,policy:{...policy,enabled:true,base:2,...overrides}};
  };
  beat({seconds:0});
  return {api,staff,beat,status,body,pool,fleet,now:()=>now};
}


test('only administrators configure an opted-in, revision-bound, device-specific range',async t=>{
  const {api,staff,beat,status,body}=await rig(t);
  assert.equal((await status()).policy.enabled,false);
  const request=await body({});
  await api(undefined,403,staff);await api(request,403,staff);
  for(const data of [{min:3},{max:7},{base:0},{memory:99},{cpu:10},{browser:7},{other:1},
    {profiles:[{kind:'browser',agent:'unknown'}]},{profiles:[{kind:'click',agent:'main'}]}])await api(await body(data),400);
  await api({...request,fingerprint:'c'.repeat(64)},409);
  beat({node:'other'});
  await api(request);await api(request,409);
  assert.equal((await status()).slots,2);
  const other=(await api()).items.find(r=>r.node==='other');
  assert.equal(other.slots,6);
  assert.equal(other.policy.enabled,false);
});
test('full low-pressure samples grow gradually, CPU decreases and memory gates new work only',async t=>{
  const {api,beat,status,body,pool}=await rig(t);
  await api(await body({max:4}));
  for(let i=0;i<7;i++)pool.create({agent:'main',prompt:'test-'+i});
  const running=[pool.claim('mini').job,pool.claim('mini').job];
  assert.ok(running.every(Boolean));
  assert.equal(pool.claim('mini').job,null);
  for(let i=0;i<5;i++)beat({running});
  assert.equal((await status()).slots,3);
  running.push(pool.claim('mini').job);
  assert.ok(running[2]);
  await api(await body({}),409);
  beat({running,cpu:99});beat({running,cpu:99});
  assert.equal((await status()).slots,2);
  beat({running,memory:99});
  const n=pool.nodes()[0];
  assert.equal(n.active,3);assert.equal(n.ready,false);
  assert.equal(pool.claim('mini').job,null);
  beat({running,seconds:1});beat({running,seconds:1});beat({running,seconds:1});
  assert.equal(pool.nodes()[0].ready,false);
  beat({running});beat({running});beat({running});
  assert.equal(pool.nodes()[0].ready,true);
  assert.ok((await status()).agents[0].samples[0].samples>=10);
  assert.equal((await status()).agents[0].samples[0].peak,3);
  pool.capacity('mini',1);
  assert.equal((await status()).slots,1);
});
test('browser limits apply across agents and desktop locks work in both directions',async t=>{
  const {api,beat,body,pool}=await rig(t);
  const roster=['main','research','desktop','extra','office'];
  beat({agents:roster,machine:{agents:roster.map(id=>({id}))}});
  await api(await body({base:6,browser:1,profiles:roster.slice(0,4).map((agent,i)=>({agent,kind:i<2?'browser':'desktop'}))}));
  const take=(agent,desktop=false)=>{
    pool.create({agent,desktop,prompt:'task'});return pool.claim('mini').job;
  };
  assert.equal(take('main').agent,'main');
  assert.equal(take('research'),null);
  assert.equal(take('desktop').agent,'desktop');
  assert.equal(take('extra'),null);
  assert.equal(take('office',true),null);
  assert.equal(take('office').agent,'office');
  assert.equal(pool.nodes()[0].active,3);
});
test('a task explicitly requesting the desktop blocks a profile-based desktop claim',async t=>{
  const {api,beat,body,pool}=await rig(t);
  const roster=['main','desktop'];
  beat({agents:roster,machine:{agents:roster.map(id=>({id}))}});
  await api(await body({profiles:[{agent:'desktop',kind:'desktop'}]}));
  pool.create({agent:'main',desktop:true,prompt:'task'});assert.ok(pool.claim('mini').job);
  pool.create({agent:'desktop',prompt:'task'});assert.equal(pool.claim('mini').job,null);
});
test('an empty or reduced host grant never permits extra admission',async t=>{
  const {api,beat,status,body,pool}=await rig(t);
  await api(await body({base:4}));
  beat({slots:1});
  assert.equal((await status()).slots,1);
  pool.create({agent:'main',prompt:'first'});assert.ok(pool.claim('mini').job);
  pool.create({agent:'main',prompt:'second'});assert.equal(pool.claim('mini').job,null);
});


test('resource estimates require actual history and separate waiting roles from device IDs',async t=>{
  const {api,pool}=await rig(t);
  pool.create({agent:'writer',byRole:true,prompt:'sample'});
  const view=await api();
  assert.equal(view.hourly,null);
  assert.deepEqual(view.roles,[{role:'writer',waiting:1,devices:0}]);
  const insert=pool.sql("INSERT INTO job_attempts(jobId,attempt,node,agent,startedAt,endedAt,outcome) VALUES(?,1,'mini','main',?,?,'succeeded')");
  for(let i=0;i<20;i++)insert.run('fixture-'+i,pool.clock()-60000,pool.clock());
  const after=await api();
  assert.equal(after.hourly,after.free*60);
  assert.equal(after.items[0].agents[0].meanMs,60000);
});
