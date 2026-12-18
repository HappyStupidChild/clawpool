import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomBytes } from 'node:crypto';
import { createPoolServer } from '../lib/http.mjs';

const token = () => randomBytes(32).toString('hex');
const admin = token(), workers = { a:token(), b:token() };
const bridge = { id:'bridge', token:token(), nodes:['a'], agent:'main' };
const role = { agent:'writer', byRole:true, prompt:'draft' };
const report = { name:'reports', enabled:true, eligible:true };
const agent = (node,id) => node.machine.agents.find(a=>a.id===id);

async function setup(t) {
  const now = Date.now();
  const {server} = createPoolServer({file:':memory:',admin,workers,integrations:[bridge],clock:()=>now});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const base = 'http://127.0.0.1:'+server.address().port+'/api/';
  async function call(path,body,key=admin,status=200,idem) {
    const headers = { authorization:'Bearer '+key, 'content-type':'application/json' };
    if (idem) headers['idempotency-key'] = idem;
    const res = await fetch(base+path,{headers,method:body?'POST':'GET',body:JSON.stringify(body)});
    const data = await res.json();
    assert.equal(res.status,status,path+' '+(data.error||''));
    return data;
  }
  const worker = (id,verb,body={},status) => call('worker/'+verb,{id,instance:'proc-'+id,...body},workers[id],status);
  const beat = (id,{main=[],editor=[],skills=[],cpu=30,agents=['main','editor']}={}) => worker(id,'heartbeat',{
    agents,tags:[],slots:4,mock:false,cpu,memory:35,running:[],
    machine:{fingerprint:id.repeat(64),gateway:true,ready:true,checkedAt:now,managed:true,skills,
      agents:[{id:'main',isDefault:true,skills:main},{id:'editor',skills:editor}]}
  });
  const policy = (id,name,extra={},key,status) => call('nodes/'+id+'/agents/'+name,
    {paused:false,limit:null,roles:['writer'],...extra},key,status);
  const enqueue = (job=role) => call('jobs',job,admin,201);
  const claim = async (id='a') => (await worker(id,'claim')).job;
  const finish = (id,j,total=1,ok=true,status) => worker(id,'finish',{
    jobId:j.id,lease:j.lease,ok,output:'done',usage:{total},agent:'spoofed'
  },status);
  return {call,beat,policy,enqueue,claim,finish};
}

test('explicit agent is the default even for a matching role name, and idle role members rotate',async t=>{
  const {call,beat,policy,enqueue,claim,finish} = await setup(t);
  await beat('a');
  await policy('a','editor',{roles:['main','writer']});
  await enqueue({agent:'main',prompt:'direct'});
  await enqueue({agent:'main',byRole:true,prompt:'role'});
  const direct = await claim(), routed = await claim();
  assert.equal(direct.agent,'main');
  assert.equal(routed.agent,'editor');
  const state = await call('state');
  assert.deepEqual(state.jobs.map(j=>[j.id,j.agent,j.byRole,j.assignedAgent]),[
    [routed.id,'main',true,'editor'],[direct.id,'main',false,'main']
  ]);
  assert.equal(agent(state.nodes[0],'main').active,1);
  assert.equal(agent(state.nodes[0],'editor').active,1);
  await finish('a',direct);
  await finish('a',routed);
  await policy('a','main');
  const sequence=[];
  for (let i=0;i<4;i++) {
    await enqueue();
    const job = await claim();
    sequence.push(job.agent);
    await finish('a',job);
  }
  assert.deepEqual(sequence,['main','editor','main','editor']);
});

test('direct and role leases share normalized load, pause and concurrency limits',async t=>{
  const {call,beat,policy,enqueue,claim,finish} = await setup(t);
  await beat('a');
  await policy('a','main',{limit:2});
  await policy('a','editor',{limit:3});
  await enqueue({agent:'main',prompt:'first'});
  const first = await claim();
  await enqueue();
  const second = await claim();
  assert.equal(second.agent,'editor');
  // Main was used less recently but is at 1/2 load versus 1/3 on editor.
  await enqueue();
  assert.equal((await claim()).agent,'editor');
  await policy('a','editor',{paused:true});
  const waiting = await enqueue({agent:'editor',pin:'a',prompt:'pinned'});
  await enqueue();
  const fourth = await claim();
  assert.equal(fourth.agent,'main');
  await finish('a',second);
  await enqueue();
  assert.equal(await claim(),null);
  const [node] = (await call('state')).nodes;
  assert.deepEqual(node.agents,['main']);
  assert.equal(agent(node,'editor').queued,1);
  assert.equal(agent(node,'editor').active,1);
  assert.equal(agent(node,'main').active,2);
  await finish('a',first);
  assert.equal((await claim()).agent,'main');
  await policy('a','editor',{limit:2});
  assert.equal((await claim()).id,waiting.id);
});

test('node load preference, pin and all three agent allowlists still apply to roles',async t=>{
  const {call,beat,policy,enqueue,claim} = await setup(t);
  await beat('a',{cpu:70});
  await beat('b',{cpu:10});
  for (const id of ['a','b']) await policy(id,'editor');
  await enqueue();
  assert.equal(await claim('a'),null);
  assert.equal((await claim('b')).agent,'editor');
  const pinned = await enqueue({...role,pin:'a'});
  assert.equal(await claim('b'),null);
  await call('nodes/a/settings',{group:'news',allowedAgents:['main']});
  assert.equal(await claim(),null);
  await call('nodes/a/settings',{group:'news'});
  await call('policies',{name:'news',allowedAgents:['main']});
  assert.equal(await claim(),null);
  await call('policies',{name:'news'});
  await beat('a',{agents:['main']});
  assert.equal(await claim(),null);
  await beat('a');
  assert.equal((await claim()).id,pinned.id);
});

test('role grants are admin-only, user and integration scopes cannot be expanded, and dispatch mode is idempotent',async t=>{
  const {call,beat,policy,claim} = await setup(t);
  await beat('a');
  await beat('b');
  const {token:employee} = await call('users',{id:'writer',role:'employee',department:'news',agents:['main']},admin,201);
  const {token:operator} = await call('users',{id:'ops',role:'operator'},admin,201);
  await call('nodes/a/settings',{department:'news'});
  await policy('a','editor',{roles:['main']},operator,403);
  await policy('a','editor',{roles:['main']});
  const input = {agent:'main',byRole:true,prompt:'draft'};
  await call('jobs',input,employee,403);
  await call('jobs',{...input,byRole:'true'},admin,400);
  const {id} = await call('jobs',input,operator,201,'draft');
  assert.deepEqual(await call('jobs',input,operator,200,'draft'),{id,duplicate:true});
  await call('jobs',{...input,byRole:false},operator,409,'draft');
  assert.equal((await claim()).agent,'editor');
  const direct = await call('jobs',{agent:'main',prompt:'draft'},employee,201,'draft');
  const external = await call('integration/jobs',{...input,agent:'editor',pin:'b'},bridge.token,201,'draft');
  assert.equal(await claim('b'),null);
  for (const job of [direct,external]) {
    const j = await claim();
    assert.equal(j.id,job.id);
    assert.equal(j.agent,'main');
    assert.equal((await call('jobs/'+j.id)).byRole,false);
  }
  assert.equal((await call('state')).jobs.length,3);
});

test('explicit unknown, missing, disabled or ineligible agent skills never inherit node-wide eligibility',async t=>{
  const {call,beat,policy,enqueue,claim} = await setup(t);
  await beat('a',{main:null,skills:[report]});
  await policy('a','main');
  await policy('a','editor');
  const direct = await enqueue({agent:'main',skill:report.name,prompt:'specific'});
  const routed = await enqueue({...role,skill:report.name});
  assert.equal(await claim(),null);
  assert.equal(agent((await call('state')).nodes[0],'main').skills,null);
  for (const flags of [{enabled:false},{eligible:false},{eligible:null}]) {
    await beat('a',{main:[{...report,...flags}],skills:[report]});
    assert.equal(await claim(),null);
  }
  await beat('a',{main:null,editor:[report],skills:[{...report,enabled:false}]});
  const picked = await claim();
  assert.equal(picked.id,routed.id);
  assert.equal(picked.agent,'editor');
  assert.equal(await claim(),null);
  await beat('a',{main:[report]});
  assert.equal((await claim()).id,direct.id);
});

test('usage is attributed to the leased agent and node on each attempt, including retries',async t=>{
  const {call,beat,policy,enqueue,claim,finish} = await setup(t);
  await beat('a'); await beat('b');
  await policy('a','editor'); await policy('b','main');
  const retry = await enqueue({...role,maxAttempts:2});
  const first = await claim();
  assert.equal(first.agent,'editor');
  await finish('a',first,5,false);
  const second = await claim('b');
  assert.equal(second.id,retry.id);
  assert.equal(second.agent,'main');
  await finish('b',second,11);
  await finish('b',second,100,true,409);
  await enqueue({agent:'main',pin:'a',prompt:'local'});
  await finish('a',await claim(),7);
  const detail = await call('jobs/'+retry.id);
  assert.equal(detail.agent,'writer');
  assert.equal(detail.assignedAgent,'main');
  const state = await call('state');
  const a=state.nodes.find(n=>n.id==='a'), b=state.nodes.find(n=>n.id==='b');
  assert.deepEqual([a.usage.tokens,b.usage.tokens],[12,11]);
  assert.deepEqual([a,b].map(n=>n.machine.agents.map(x=>x.usage.tokens)),[[7,5],[11,0]]);
  assert.deepEqual((await call('report')).map(x=>[x.agent,x.succeeded,x.failed,x.tokens]),
    [['editor',0,1,5],['main',2,0,18]]);
  assert.deepEqual(state.evidence.successes.map(x=>[x.node,x.agent]).sort(),[['a','main'],['b','main']]);
});

test('agent.skills edits require an actual authorized change while retaining locked on and off entries',async t=>{
  const {call,beat} = await setup(t);
  const inventory = {skills:[report],main:null,editor:[
    {...report,editable:true,enabled:false},
    {...report,name:'fixed',editable:false},
    {...report,name:'restricted',editable:false,enabled:false}
  ]};
  await beat('a',inventory);
  const submit = (skills,status=400,agent='editor') => call('commands',
    {nodes:['a'],kind:'agent.skills',args:{agent,skills}},admin,status);
  await submit(['reports'],400,'main');
  await submit(['reports']);
  await submit(['reports','fixed','restricted']);
  await submit(['reports','fixed','unknown']);
  await submit(['reports','fixed','reports']);
  await submit(['fixed']);
  assert.equal((await call('state')).commands.length,0);
  const {ids:[id]} = await submit(['reports','fixed'],201);
  assert.deepEqual((await beat('a',inventory)).command,
    {id,kind:'agent.skills',args:{agent:'editor',skills:['reports','fixed']}});
});
