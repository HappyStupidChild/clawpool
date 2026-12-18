import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { createPoolServer } from '../lib/http.mjs';
import { evaluate } from '../ops/acceptance.mjs';

const token=randomBytes(32).toString('hex');
async function listen(t,server) {
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>server.close());
  return 'http://127.0.0.1:'+server.address().port;
}
function cli(url,...args) {
  return new Promise(resolve=>{
    execFile(process.execPath,[join(import.meta.dirname,'../ops/acceptance.mjs'),'--url',url,...args],
      {env:{ACCEPTANCE_TOKEN:token,TMPDIR:join(import.meta.dirname,'../.local/tmp')},timeout:12000},
      (e,out,err)=>resolve({code:e?.code??0,out,err}));
  });
}
test('loopback controller: one real-mode protocol fixture, only bounded state GETs and no secret disclosure',async t=>{
  const {server,pool,fleet}=createPoolServer({admin:token,workers:{mini:randomBytes(32).toString('hex')}});
  const seen=[];
  server.on('request',req=>seen.push([req.method,req.url,!!req.headers.authorization]));
  const origin=await listen(t,server);
  fleet.heartbeat({id:'mini',instance:'x',mock:false,agents:['main'],tags:[],slots:1,running:[],
    cpu:5,memory:40,machine:{fingerprint:'a'.repeat(64),ready:true,gateway:true,agents:[{id:'main'}],skills:[],
      checkedAt:Date.now(),hostname:'DO_NOT_DISCLOSE_HOST',backups:['cfg-123']}});
  fleet.remote('mini',{remoteId:'12345678901234'},false);
  pool.create({agent:'main',prompt:'DO_NOT_DISCLOSE_PROMPT'});
  const {job}=pool.claim('mini');
  pool.finish({id:'mini',jobId:job.id,lease:job.lease,ok:true,output:'DO_NOT_DISCLOSE_OUTPUT'});
  pool.event('备份完成','DO_NOT_DISCLOSE_EVENT');
  for (let i=0;i<205;i++) pool.create({agent:'main',prompt:'DO_NOT_DISCLOSE_PROMPT'});
  assert.ok(!pool.state().jobs.some(j=>j.status==='succeeded'));
  const before=pool.state().events.length;
  const result=await cli(origin,'--agent','main','--nodes','mini','--json');
  assert.equal(result.code,0,result.err);
  const report=JSON.parse(result.out);
  assert.equal(report.evidenceSource,'database');
  assert.equal(report.nodes.length,1);
  assert.equal(report.nodes[0].rustDesk,'已登记');
  assert.equal(report.automaticPass,true);
  assert.ok(report.manual.some(v=>v.includes('混合')));
  assert.ok(report.manual.some(v=>v.includes('RustDesk')));
  assert.ok(!(result.out+result.err).includes(token));
  assert.doesNotMatch(result.out+result.err,/DO_NOT_DISCLOSE|12345678901234|aaaaaaa/);
  assert.deepEqual(seen,[['GET','/api/state',false],['GET','/api/state',true]]);
  assert.equal(pool.state().events.length,before);
  assert.equal((await cli(origin,'--nodes','mini,missing')).code,1);
  assert.equal((await cli(origin,'--agent','missing')).code,1);
});
test('no credentials go to a demo or redirect and CLI never accepts remote hosts',async t=>{
  const seen=[];
  const origin=await listen(t,createServer((req,res)=>{
    seen.push(Boolean(req.headers.authorization));
    if (seen.length===1) res.end(JSON.stringify({demo:true}));
    else res.writeHead(302,{location:'/api/jobs'}).end();
  }));
  assert.equal((await cli(origin)).code,2);
  assert.equal((await cli(origin.replace('127.0.0.1','localhost'))).code,2);
  assert.deepEqual(seen,[false,false]);
  for (const url of ['https://example.org:443','http://127.0.0.1:4310@fake.test:443',
    origin+'/api/worker/claim',origin+'?access='+token,'http://192.168.1.1:4310']) {
    const result=await cli(url);
    assert.equal(result.code,2);
    assert.ok(!result.err.includes(token));
    assert.match(result.err,/回环/);
  }
  assert.deepEqual(seen,[false,false]);
});
test('readiness, pending review, backup freshness and job evidence are independently checked',()=>{
  const now=Date.now();
  const state={now,user:{role:'operator'},demo:false,workers:[],events:[{kind:'备份完成',at:now}],
    commands:[],workflows:[],counts:{succeeded:1},
    jobs:[{node:'mini',agent:'main',status:'succeeded',attempts:1,updatedAt:now}],
    nodes:[{id:'mini',mock:false,online:true,ready:true,paused:false,maintenance:false,
      slots:1,active:0,agents:['main'],machine:{ready:true,gateway:true,agents:[{id:'main'}]}}]};
  assert.equal(evaluate(state).automaticPass,true);
  assert.equal(evaluate(state).nodes[0].rustDesk,'角色不可见');
  const evidence={lastBackup:{at:now,kind:'备份完成'},successes:[{node:'mini',agent:'main',updatedAt:now}],
    review:{operations:0,workflows:0,approvals:0}};
  assert.equal(evaluate({...state,jobs:[],events:[],evidence}).automaticPass,true);
  assert.equal(evaluate({...state,evidence:{...evidence,successes:[]}}).automaticPass,false);
  assert.equal(evaluate({...state,evidence:{...evidence,lastBackup:null}}).automaticPass,false);
  assert.equal(evaluate({...state,evidence:{...evidence,review:{...evidence.review,operations:1}}}).automaticPass,false);
  for (const patch of [{mock:true},{ready:false},{paused:true},{maintenance:true},{agents:[]},
    {online:false},{machine:{...state.nodes[0].machine,gateway:false}}]) {
    assert.equal(evaluate({...state,nodes:[{...state.nodes[0],...patch}]}).automaticPass,false);
  }
  for (const patch of [{nodes:[]},{commands:[{status:'review'}]},{workflows:[{status:'review'}]},
    {counts:{review:1}},{jobs:[]},{jobs:[{...state.jobs[0],updatedAt:now-86_400_001}]},
    {events:[]},{events:[{kind:'备份失败',at:now},...state.events]}]) {
    assert.equal(evaluate({...state,...patch}).automaticPass,false);
  }
  assert.throws(()=>evaluate({...state,demo:true}),/演示/);
  assert.throws(()=>evaluate({...state,user:{role:'viewer'}}),/管理员/);
});

function multiAgentState() {
  const now=Date.now();
  const nodes=['mini-01','mini-02'].map(id=>({
    id,mock:false,online:true,ready:true,paused:false,maintenance:false,slots:2,active:0,
    agents:['main','editor'],reportedAgents:['main','editor','paused'],
    machine:{ready:true,gateway:true,agents:[{id:'main'},{id:'editor'},{id:'paused'}],
      power:{fileVault:'off',autoRestart:false}}
  }));
  const successes=nodes.flatMap(n=>n.agents.map(agent=>({node:n.id,agent,updatedAt:now})));
  return {now,nodes,user:{role:'admin'},demo:false,events:[],commands:[],workflows:[],counts:{},jobs:[],
    evidence:{successes,lastBackup:{kind:'备份完成',at:now},review:{operations:0,workflows:0,approvals:0}}};
}

test('all-agents counts distinct authorized agents on each selected machine within the window',()=>{
  const state=multiAgentState();
  const opts={allAgents:true,hours:1};
  assert.equal(evaluate(state,opts).automaticPass,true);
  const successes=state.evidence.successes;
  successes[3].updatedAt=state.now-3600_001;
  successes.push({...successes[2]}, {...successes[3],updatedAt:state.now+1}, {...successes[2],agent:'paused'});
  assert.equal(evaluate(state,{hours:1}).automaticPass,true);
  assert.equal(evaluate(state,{...opts,nodes:['mini-01']}).automaticPass,true);
  const result=evaluate(state,opts);
  assert.equal(result.automaticPass,false);
  assert.deepEqual(result.nodes.map(n=>[n.agentsPassed,n.agentsRequired]),[[2,2],[1,2]]);
  successes[3].updatedAt=state.now-3600_000;
  assert.equal(evaluate(state,opts).automaticPass,true);
  state.nodes[0].agents=[];
  assert.equal(evaluate(state,opts).automaticPass,false);
  assert.throws(()=>evaluate(state,{...opts,agent:'main'}),/不能同时/);
});

test('role-based fallback evidence counts the assigned Agent rather than the requested role',()=>{
  const state=multiAgentState();
  state.events.push(state.evidence.lastBackup);
  state.jobs=state.evidence.successes.map(row=>({...row,status:'succeeded',attempts:1}));
  delete state.evidence;
  const job=state.jobs[1];
  Object.assign(job,{byRole:true,assignedAgent:'main'});
  assert.equal(evaluate(state,{allAgents:true}).automaticPass,false);
  Object.assign(job,{agent:'writer',assignedAgent:'editor'});
  assert.equal(evaluate(state,{allAgents:true}).automaticPass,true);
});

test('power-status checks only known values and requires an administrator',()=>{
  const state=multiAgentState();
  const opts={requirePowerStatus:true};
  const machine=state.nodes[0].machine;
  for (const power of [{fileVault:'on',autoRestart:true},{fileVault:'off',autoRestart:false}]) {
    machine.power=power;
    const report=evaluate(state,opts);
    assert.equal(report.automaticPass,true);
    assert.equal(report.nodes[0].powerStatusKnown,true);
    assert.ok(report.manual.some(line=>line.includes('解锁')));
  }
  for (const power of [null,{}, {fileVault:'unknown',autoRestart:true},
    {fileVault:'on',autoRestart:null},{fileVault:'off',autoRestart:'false'}]) {
    machine.power=power;
    assert.equal(evaluate(state,opts).automaticPass,false);
    assert.equal(evaluate(state,{...opts,nodes:['mini-02']}).automaticPass,true);
    assert.equal(evaluate(state).automaticPass,true);
  }
  state.user.role='operator';
  assert.equal(evaluate(state,{allAgents:true}).automaticPass,true);
  assert.throws(()=>evaluate(state,opts),/管理员/);
});

test('CLI enforces selection before requests and prints agent scope and sanitized power coverage',async t=>{
  const state=multiAgentState();
  const seen=[];
  const origin=await listen(t,createServer((req,res)=>{
    seen.push([req.method,req.url]);
    if (!req.headers.authorization) res.writeHead(401).end();
    else res.end(JSON.stringify(state));
  }));
  const bad=await cli(origin,'--agent','main','--all-agents');
  assert.equal(bad.code,2);
  assert.match(bad.err,/不能同时/);
  assert.equal(seen.length,0);
  const args=['--all-agents','--require-power-status'];
  const pass=await cli(origin,...args);
  assert.equal(pass.code,0,pass.err);
  assert.match(pass.out,/Agent 达标 2\/2/);
  assert.match(pass.out,/电源状态上报 完整/);
  state.evidence.successes.pop();
  state.nodes[1].machine.power.fileVault='DO_NOT_DISCLOSE';
  const fail=await cli(origin,...args,'--json');
  assert.equal(fail.code,1);
  assert.doesNotMatch(fail.out,/DO_NOT_DISCLOSE/);
  const target=JSON.parse(fail.out).nodes[1];
  assert.equal(target.agentsPassed,1);
  assert.equal(target.agentsRequired,2);
  assert.equal(target.powerStatusKnown,false);
  state.user.role='operator';
  assert.equal((await cli(origin,...args)).code,2);
  assert.deepEqual(seen,Array.from({length:6},()=>['GET','/api/state']));
});
