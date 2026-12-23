// Synthetic Worker and real loopback HTTP. Drive tick explicitly to test the hand-off
// between job state changes and workflow advancement, even at identical timestamps.
import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {randomBytes} from 'node:crypto';
import {createPoolServer} from '../lib/http.mjs';

const token=()=>randomBytes(32).toString('base64url');
const start=Date.UTC(2027,5,11,10);
const first={agent:'writer',prompt:'private-instruction'};
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';

async function fixture(t,file=':memory:',again=false){
  if(!again)t.mock.timers.enable({apis:['setInterval']});
  let now=start;
  const admin=token(),worker=token();
  const {pool,workflows,server}=createPoolServer({
    file,clock:()=>now,workers:{mini:worker},admin,accountingEnv:{},recoveryEnv:{}
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const close=()=>server.listening?new Promise(resolve=>server.close(resolve)):undefined;
  t.after(close);
  const base='http://127.0.0.1:'+server.address().port+'/api/';
  async function api(path,body,key=admin,expected=200,requestId){
    const headers={'Content-Type':'application/json'};
    if(key)headers.authorization='Bearer '+key;
    if(requestId!==undefined)headers['Idempotency-Key']=requestId;
    const response=await fetch(base+path,{headers,method:body===undefined?'GET':'POST',
      body:JSON.stringify(body),signal:AbortSignal.timeout(5000),redirect:'error'});
    const data=await response.json();
    assert.equal(response.headers.get('cache-control'),'no-store');
    if(Array.isArray(expected)){
      assert.ok(expected.includes(response.status),path+' '+response.status);
      return {status:response.status,data};
    }
    assert.equal(response.status,expected,path+' '+(data.error??''));
    return data;
  }
  const member=async(role,id='person-'+role)=>(await api('users',{role,id,department:'sales',agents:['writer']},admin,201)).token;
  const create=(input,key,status=201,requestId)=>api('workflows',input,key,status,requestId);
  const detail=(id,key,status)=>api('workflows/'+id,undefined,key,status);
  const history=(params={},key,status)=>api('workflows/history',params,key,status);
  const receipt=(requestId,key,status)=>api('workflows/receipt',{requestId},key,status);
  const cancel=(id,cancelGuard,key,status)=>api('workflows/'+id+'/cancel',{cancelGuard},key,status);
  const send=(name,body={})=>api('worker/'+name,{id:'mini',instance:'runtime',...body},worker);
  async function connect(){
    const agents=[{id:'writer'},{id:'auditor',skills:[{name:'Check.v2',enabled:true,eligible:true}]}];
    await send('heartbeat',{agents:agents.map(a=>a.id),tags:['blue'],cpu:10,memory:20,slots:3,running:[],mock:false,
      machine:{agents,skills:[],ready:true,managed:true,gateway:true,checkedAt:now,fingerprint:'a'.repeat(64),hostname:'private-host'}});
    await api('nodes/mini/agents/auditor',{roles:['Proof'],limit:2,paused:false});
  }
  const claim=async()=>(await send('claim')).job;
  const finish=(job,result={ok:true})=>send('finish',{jobId:job.id,lease:job.lease,output:'private-response',...result});
  return {close,admin,worker,pool,api,member,create,detail,history,receipt,cancel,connect,claim,finish,
    tick:()=>workflows.tick(),advance:ms=>{now+=ms;}};
}

const parallel={...first,prompt:'另一支',parallel:true};
const baseSteps=[first,parallel,{...first,prompt:'汇总'}];
test('parallel leases, ordered join, delayed administrator consent and request replay',async t=>{
  const {connect,create,claim,finish,detail,tick,advance,api,cancel,member}=await fixture(t);
  await connect();
  const steps=[first,parallel,{...first,prompt:'汇总',approval:true,delaySeconds:30}];
  const body={name:'并行调研',steps,requestId:'join'};
  const {id}=await create(body);
  assert.equal((await create(body,undefined,200)).id,id);
  await create({...body,steps:baseSteps},undefined,409);
  const before=await detail(id);
  const a=await claim(),b=await claim();
  assert.ok(a&&b&&a.id!==b.id);
  await cancel(id,before.cancelGuard,undefined,409);
  await finish(b,{ok:true,output:'乙方'});tick();tick();
  assert.ok(!await claim());
  await finish(a,{ok:true,output:'甲方'});tick();tick();
  const w=await detail(id);
  assert.deepEqual(w.group,{start:1,end:2});
  assert.deepEqual(w.steps[2].handoff.steps,[1,2]);
  assert.equal(w.status,'review');
  assert.equal(w.gates[0].readyAt,start+30000);
  const approval={revision:w.gates[0].revision,decision:'approve'};
  const path='workflows/'+id+'/decision';
  await api(path,approval,undefined,409);
  advance(30000);await connect();
  await api(path,approval,await member('operator'),403);
  await api(path,approval);await api(path,approval,undefined,409);
  tick();tick();
  const last=await claim();
  assert.match(last.prompt,/甲方[\s\S]*乙方/);
  await finish(last);tick();
  assert.equal((await detail(id)).status,'succeeded');
  assert.ok(!await claim());
});
test('failed parallel branch can be resumed without replaying successful siblings',async t=>{
  const {connect,create,claim,finish,detail,tick,api}=await fixture(t);
  await connect();
  const {id}=await create({name:'失败隔离',steps:baseSteps});
  const a=await claim(),b=await claim();
  await finish(b,{ok:false,output:'failed'});tick();
  assert.equal((await detail(id)).status,'running');
  await finish(a);tick();
  const w=await detail(id);
  assert.equal(w.status,'failed');assert.equal(w.step,2);
  const [row]=(await api('reliability/list',{view:'checkpoints'})).items;
  assert.equal(row.reason,'');
  const request={job:b.id,workflow:id,revision:row.revision,note:'重新核对，无外部写入'};
  await api('reliability/resume',request);await api('reliability/resume',request,undefined,409);
  const retry=await claim();assert.equal(retry.id,b.id);
  await finish(retry);tick();await finish(await claim());tick();
  assert.deepEqual((await detail(id)).steps.map(s=>s.attempts),[1,2,1]);
});
test('parallel cancellation covers every queued branch and stale sibling checks invalidate consent',async t=>{
  const {connect,create,claim,finish,detail,tick,cancel}=await fixture(t);
  await connect();
  const {id}=await create({name:'取消',steps:[first,parallel,parallel,first]});
  const a=await claim(),before=await detail(id),b=await claim();
  await cancel(id,before.cancelGuard,undefined,409);
  await cancel(id,(await detail(id)).cancelGuard);
  await finish(b);await finish(a);tick();
  assert.deepEqual((await detail(id)).steps.map(s=>s.status),['succeeded','succeeded','cancelled','skipped']);
});
test('condition selects one prompt on the same route, rejects peer references and ambiguous dependencies',async t=>{
  const {connect,create,claim,finish,detail,tick}=await fixture(t);await connect();
  const choose={...first,ifContains:'通过',elsePrompt:'请重新核对'};
  for(const steps of [[first,parallel],[first,parallel,choose],[first,{...parallel,handoff:{steps:[1]}},first],
    [first,{...parallel,approval:true},first],[first,{...first,delaySeconds:604801}]]){
    await create({name:'invalid',steps},undefined,400);
  }
  for(const hit of [true,false]){
    const {id}=await create({name:'条件',steps:[first,choose]});
    await finish(await claim(),{ok:true,output:hit?'通过':'待修订'});tick();
    const next=await claim();
    assert.ok(next.prompt.startsWith(hit?first.prompt:choose.elsePrompt));
    assert.equal((await detail(id)).steps[1].condition,hit);
    await finish(next);tick();
  }
});

test('a durable gate survives two SQLite reopens before and after approval without a duplicate job',async t=>{
  const root=join(import.meta.dirname,'../.local/tmp');
  mkdirSync(root,{recursive:true});
  const dir=mkdtempSync(join(root,'group-restart-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,'pool.db'),setup=await fixture(t,file);
  await setup.connect();
  const spec={name:'恢复测试',requestId:'restart',steps:[first,parallel,{...first,approval:true}]};
  const {id}=await setup.create(spec);
  for(const job of [await setup.claim(),await setup.claim()])await setup.finish(job);
  setup.tick();
  const {revision}=(await setup.detail(id)).gates[0];
  await setup.close();
  const resumed=await fixture(t,file,true);
  resumed.tick();
  const view=await resumed.detail(id);
  assert.equal(view.status,'review');assert.equal(view.gates[0].revision,revision);
  assert.equal(view.steps[2].jobId,null);
  const decision='workflows/'+id+'/decision';
  const check=await resumed.api(decision,{revision,decision:'inspect'});
  assert.equal(check.rows[0].prompt,first.prompt);
  await resumed.api(decision,{revision,decision:'approve'});
  await resumed.close();
  const final=await fixture(t,file,true);
  await final.connect();final.tick();final.tick();
  assert.equal((await final.create(spec,undefined,200)).id,id);
  const job=await final.claim();
  assert.equal(job.id,(await final.detail(id)).steps[2].jobId);
  assert.ok(!await final.claim());await final.finish(job);final.tick();
  assert.equal((await final.detail(id)).status,'succeeded');
  assert.equal(final.pool.sql('SELECT count(*) n FROM workflow_jobs').get().n,3);
});
test('delay releases once and rejected approval cannot be resumed',async t=>{
  const {connect,claim,finish,api,detail,create,tick,advance}=await fixture(t);
  await connect();
  const {id}=await create({name:'定时暂停',steps:[first,{...first,delaySeconds:2},{...first,approval:true}]});
  await finish(await claim());tick();advance(1999);tick();
  assert.ok(!await claim());advance(1);tick();tick();
  await finish(await claim());tick();
  const gate=(await detail(id)).gates[1];
  const path='workflows/'+id+'/decision';
  await api(path,{revision:gate.revision,decision:'reject'});tick();
  await api(path,{revision:gate.revision,decision:'approve'},undefined,409);
  assert.equal((await detail(id)).status,'cancelled');
  assert.ok(!await claim());
});
