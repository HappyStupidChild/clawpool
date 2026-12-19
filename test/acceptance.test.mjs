import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { createPoolServer } from '../lib/http.mjs';
import { evaluate } from '../ops/acceptance.mjs';
import { evaluate as sharedEvaluate, evaluateConsole } from '../lib/readiness.mjs';
import { releaseVersion } from '../lib/protocol.mjs';
import { startTrials } from '../lib/trials.mjs';
import { trialVersion } from '../lib/trial-target.mjs';

const token=randomBytes(32).toString('hex');
const healthyOutbox={pending:0,oldestAt:null,expired:0,blocked:false,fault:false};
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
  fleet.heartbeat({id:'mini',instance:'x',mock:false,agents:['main'],tags:[],slots:1,running:[],delivery:healthyOutbox,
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
  assert.equal(report.requireAttempts,false);
  assert.equal(report.blueprintScope,'fleet');
  assert.deepEqual(report.blueprintSummary,{assigned:0,drift:0,unavailable:0});
  assert.equal(report.nodes.length,1);
  assert.equal(report.nodes[0].rustDesk,'已登记');
  assert.equal(report.automaticPass,true);
  assert.ok(report.manual.some(v=>v.includes('混合')));
  assert.ok(report.manual.some(v=>v.includes('RustDesk')));
  assert.ok(!(result.out+result.err).includes(token));
  assert.doesNotMatch(result.out+result.err,/DO_NOT_DISCLOSE|12345678901234|aaaaaaa/);
  assert.deepEqual(seen,[['GET','/api/state',false],['GET','/api/state',true]]);
  const strict=await cli(origin,'--nodes','mini','--agent','main','--require-attempts','--require-outbox','--json');
  assert.equal(strict.code,0,strict.err);
  const checked=JSON.parse(strict.out);
  assert.equal(checked.requireAttempts,true);
  assert.equal(checked.requireOutbox,true);
  assert.deepEqual(checked.nodes[0].outbox,{pending:0,blocked:false,fault:false,expired:0});
  assert.equal(checked.nodes[0].latestSuccess,new Date(pool.evidence().tracedSuccesses[0].updatedAt).toISOString());
  for (const privateValue of [token,job.id,job.lease,'DO_NOT_DISCLOSE','12345678901234'])
    assert.ok(!(strict.out+strict.err).includes(privateValue));
  assert.deepEqual(seen.slice(2),seen.slice(0,2));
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

test('strict attempts must match the current Mac and authorized Agent within the precise window',()=>{
  const state=multiAgentState(),opts={requireAttempts:true,hours:1};
  state.user.role='operator';
  const end=state.now-3600_000;
  const trace=(node,agent,updatedAt=end)=>({node,agent,updatedAt});
  const traces=state.evidence.tracedSuccesses=[
    trace('mini-01','main'),trace('mini-01','editor'),trace('mini-02','main'),
    trace('mini-02','main',end+1),trace('mini-02','paused'),trace('retired','editor'),
    trace('mini-02','editor',state.now+1),trace('mini-02','editor',end-1)
  ];
  assert.equal(evaluate(state,opts).automaticPass,true);
  assert.equal(evaluate(state,{...opts,agent:'editor'}).automaticPass,false);
  assert.equal(evaluate(state,{...opts,agent:'main'}).automaticPass,true);
  assert.equal(evaluate(state,{...opts,nodes:['mini-01'],allAgents:true}).automaticPass,true);
  const fail=evaluate(state,{...opts,allAgents:true});
  assert.equal(fail.requireAttempts,true);
  assert.equal(fail.automaticPass,false);
  assert.deepEqual(fail.nodes.map(n=>[n.agentsPassed,n.agentsRequired]),[[2,2],[1,2]]);
  assert.match(fail.nodes[1].issues.join(' '),/成功执行轨迹/);
  assert.equal(fail.nodes[0].latestSuccess,new Date(end).toISOString());
  assert.equal(fail.nodes[1].latestSuccess,new Date(end+1).toISOString());
  assert.equal(evaluate(state,{allAgents:true,hours:1}).automaticPass,true);
  traces.push(trace('mini-02','editor',state.now));
  const pass=evaluate(state,{...opts,allAgents:true});
  assert.equal(pass.automaticPass,true);
  assert.ok(pass.manual.some(item=>item.includes('Worker 版本')));
  state.user.role='admin';
  state.blueprintSummary={assigned:1,drift:0,unavailable:0};
  const combined={...opts,allAgents:true,requirePowerStatus:true,requireBlueprints:true};
  assert.equal(evaluate(state,combined).automaticPass,true);
  state.evidence.review.operations=1;
  assert.equal(evaluate(state,combined).automaticPass,false);
});

test('strict attempts never fall back to legacy job successes or untraced database summaries',()=>{
  const state=multiAgentState(),opts={requireAttempts:true};
  state.events.push(state.evidence.lastBackup);
  state.jobs=state.evidence.successes.map(row=>({...row,status:'succeeded',attempts:1}));
  for(const evidence of [state.evidence,undefined]){
    const legacy={...state,evidence};
    assert.equal(evaluate(legacy).automaticPass,true);
    assert.equal(evaluate(legacy).requireAttempts,false);
    const strict=evaluate(legacy,opts);
    assert.equal(strict.automaticPass,false);
    assert.match(strict.blockers.join(' '),/未提供成功执行轨迹/);
    assert.ok(strict.nodes.every(n=>n.latestSuccess===null));
  }
  state.evidence.tracedSuccesses=[];
  assert.equal(evaluate(state,opts).automaticPass,false);
  assert.equal(evaluate(state).automaticPass,true);
});

test('strict attempt CLI checks the actual Agent assigned to a role and excludes untraced jobs',async t=>{
  const {server,pool,fleet}=createPoolServer({admin:token,workers:{mini:randomBytes(32).toString('hex')}});
  const origin=await listen(t,server);
  fleet.heartbeat({id:'mini',instance:'fixture',mock:false,agents:['main','writer'],tags:[],slots:2,running:[],
    cpu:5,memory:40,machine:{fingerprint:'a'.repeat(64),ready:true,gateway:true,
      agents:[{id:'main'},{id:'writer'}],skills:[],checkedAt:Date.now()}});
  fleet.agentSettings('mini','main',{roles:['writer'],paused:false,limit:1},'admin');
  pool.create({agent:'writer',byRole:true,prompt:'DO_NOT_DISCLOSE'});
  const {job}=pool.claim('mini');
  assert.equal(job.agent,'main');
  pool.finish({id:'mini',jobId:job.id,lease:job.lease,ok:true,output:'DO_NOT_DISCLOSE'});
  pool.event('备份完成','fixture');
  const args=['--require-attempts','--nodes','mini'];
  const pass=await cli(origin,...args,'--agent','main');
  assert.equal(pass.code,0,pass.err);
  assert.match(pass.out,/近期成功执行轨迹/);
  assert.match(pass.out,/Worker 版本/);
  assert.equal((await cli(origin,...args,'--agent','writer')).code,1);
  const fail=await cli(origin,...args,'--all-agents');
  assert.equal(fail.code,1);
  assert.match(fail.out,/Agent 达标 1\/2/);
  assert.doesNotMatch(pass.out+fail.out,/DO_NOT_DISCLOSE/);
  // Simulate a successful job migrated from a controller without attempt storage.
  pool.sql('DELETE FROM job_attempts WHERE jobId=?').run(job.id);
  assert.equal((await cli(origin,'--agent','main')).code,0);
  const legacy=await cli(origin,...args,'--agent','main','--json');
  assert.equal(legacy.code,1);
  assert.equal(JSON.parse(legacy.out).nodes[0].latestSuccess,null);
});

test('strict attempts reject malformed aggregates without echoing input, while default mode ignores them',async t=>{
  const state=multiAgentState();
  const valid=state.evidence.successes[0];
  for(const bad of [null,false,{},[null],[{}],[{...valid,node:''}],[{...valid,agent:'a b'}],
    [{...valid,updatedAt:null}],[{...valid,updatedAt:1.25}],[{...valid,updatedAt:'DO_NOT_DISCLOSE'}]]){
    state.evidence.tracedSuccesses=bad;
    assert.equal(evaluate(state).automaticPass,true);
    assert.throws(()=>evaluate(state,{requireAttempts:true}),/成功执行轨迹汇总格式无效/);
  }
  const origin=await listen(t,createServer((req,res)=>{
    if (!req.headers.authorization) res.writeHead(401).end();
    else res.end(JSON.stringify(state));
  }));
  const bad=await cli(origin,'--require-attempts','--json');
  assert.equal(bad.code,2);
  assert.match(bad.err,/成功执行轨迹汇总格式无效/);
  assert.doesNotMatch(bad.out+bad.err,/DO_NOT_DISCLOSE/);
  delete state.evidence.tracedSuccesses;
  const missing=await cli(origin,'--require-attempts');
  assert.equal(missing.code,1);
  assert.match(missing.out,/未提供成功执行轨迹/);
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

test('blueprints are optional on older and unassigned fleets, strict mode needs actual associations',()=>{
  const state=multiAgentState(),strict={requireBlueprints:true};
  assert.equal(evaluate(state).blueprintSummary,null);
  assert.equal(evaluate(state).automaticPass,true);
  const missing=evaluate(state,strict);
  assert.equal(missing.automaticPass,false);
  assert.match(missing.blockers.join(' '),/未提供全群岗位方案/);
  state.blueprintSummary={assigned:0,drift:0,unavailable:0};
  assert.equal(evaluate(state).automaticPass,true);
  assert.equal(evaluate(state,strict).automaticPass,false);
  state.blueprintSummary.assigned=1;
  assert.equal(evaluate(state,{...strict,allAgents:true,requirePowerStatus:true}).automaticPass,true);
  state.user.role='operator';
  assert.equal(evaluate(state,strict).automaticPass,true);
  state.evidence.successes=[];
  assert.equal(evaluate(state,strict).automaticPass,false);
});

test('fleet-wide blueprint checks allow overlapping counts and do not narrow with node or agent filters',()=>{
  const state=multiAgentState();
  const options={nodes:['mini-01'],agent:'main'};
  for(const [drift,unavailable] of [[2,0],[0,2],[2,2]]){
    const counts={assigned:2,drift,unavailable};
    state.blueprintSummary={...counts,details:['DO_NOT_DISCLOSE'],owner:'DO_NOT_DISCLOSE'};
    const report=evaluate(state,options);
    assert.equal(report.automaticPass,true);
    assert.equal(report.blueprintScope,'fleet');
    assert.deepEqual(report.blueprintSummary,counts);
    assert.deepEqual(report.nodes.map(n=>n.id),['mini-01']);
    assert.doesNotMatch(JSON.stringify(report),/DO_NOT_DISCLOSE/);
    const strict=evaluate(state,{...options,requireBlueprints:true});
    assert.equal(strict.automaticPass,false);
    assert.equal(strict.requireBlueprints,true);
    const expected=Number(!!drift)+Number(!!unavailable);
    assert.equal(report.warnings.filter(m=>m.includes('全群')).length,expected);
    assert.equal(strict.blockers.filter(m=>m.includes('全群')).length,expected);
    assert.equal(strict.warnings.filter(m=>m.includes('全群')).length,0);
  }
});

test('malformed blueprint evidence never passes as zero or leaks its contents',()=>{
  const state=multiAgentState();
  const counts={assigned:2,drift:0,unavailable:0};
  const bad=[null,{},[],false,{assigned:1,drift:0},{...counts,drift:3},{...counts,unavailable:3}];
  for(const key of Object.keys(counts))for(const value of [-1,0.5,Number.MAX_SAFE_INTEGER+1,null,'0',false,{}]){
    bad.push({...counts,[key]:value});
  }
  for(const blueprintSummary of bad)for(const requireBlueprints of [true,false]){
    assert.throws(()=>evaluate({...state,blueprintSummary},{requireBlueprints}),/岗位方案汇总格式无效/);
  }
});

test('CLI blueprint summary is read-only, explicit about fleet scope, sanitized and opt-in for blocking',async t=>{
  const state=multiAgentState();
  const seen=[];
  const origin=await listen(t,createServer((req,res)=>{
    seen.push([req.method,req.url,!!req.headers.authorization]);
    if (!req.headers.authorization) res.writeHead(401).end();
    else res.end(JSON.stringify(state));
  }));
  const run=async(status,...args)=>{
    const {code,out,err}=await cli(origin,'--nodes','mini-01',...args);
    assert.equal(code,status,err);
    assert.doesNotMatch(out+err,/DO_NOT_DISCLOSE|mini-02/);
    assert.ok(!(out+err).includes(token));
    return out+err;
  };
  assert.match((await cli(origin,'--help')).out,/--require-blueprints/);
  assert.equal(seen.length,0);
  assert.match(await run(0),/全群岗位方案.*未提供汇总/);
  assert.equal(JSON.parse(await run(1,'--require-blueprints','--json')).blueprintSummary,null);
  state.blueprintSummary={assigned:1,drift:1,unavailable:1,detail:'DO_NOT_DISCLOSE'};
  const warn=await run(0);
  assert.match(warn,/全群岗位方案.*--nodes.*已关联 1.*配置偏差 1.*暂不可应用 1.*重叠/);
  assert.match(warn,/\[提醒\] 全群/);
  assert.match(await run(1,'--require-blueprints'),/\[阻断\] 全群/);
  state.user.role='operator';
  state.blueprintSummary={assigned:1,drift:0,unavailable:0,detail:'DO_NOT_DISCLOSE'};
  const ok=JSON.parse(await run(0,'--require-blueprints','--all-agents','--json'));
  assert.equal(ok.requireBlueprints,true);
  assert.equal(ok.blueprintScope,'fleet');
  assert.deepEqual(ok.blueprintSummary,{assigned:1,drift:0,unavailable:0});
  state.blueprintSummary.drift='DO_NOT_DISCLOSE';
  assert.match(await run(2,'--json'),/岗位方案汇总格式无效/);
  assert.deepEqual(seen,Array.from({length:12},(_,i)=>['GET','/api/state',i%2===1]));
});

test('a real controller reports off-selection blueprint drift without disclosing its source',async t=>{
  const workers={selected:randomBytes(32).toString('hex'),spare:randomBytes(32).toString('hex')};
  const {server,pool,fleet}=createPoolServer({admin:token,workers,recoveryEnv:{}});
  const origin=await listen(t,server);
  for(const id of Object.keys(workers))fleet.heartbeat({id,instance:'fixture',mock:false,agents:['main'],tags:[],
    cpu:10,memory:20,slots:1,running:[],machine:{fingerprint:(id==='selected'?'a':'b').repeat(64),ready:true,
      gateway:true,agents:[{id:'main'}],skills:[],checkedAt:Date.now(),backups:['cfg-123']}});
  pool.create({agent:'main',pin:'selected',prompt:'fixture'});
  const {job}=pool.claim('selected');
  pool.finish({id:'selected',jobId:job.id,lease:job.lease,ok:true,output:'fixture'});
  pool.event('备份完成','fixture');
  const user={id:'admin',role:'admin'};
  const plan=pool.blueprints.write(null,'create',{name:'DO_NOT_DISCLOSE',roles:['draft'],limit:1,skills:[]},user);
  const {node,agent,version}=pool.blueprints.preview(plan.id).targets.find(t=>t.node==='spare');
  pool.blueprints.write(plan.id,'apply',{targets:[{node,agent,version}]},user);
  const opts=['--nodes','selected','--all-agents','--json'];
  const pass=await cli(origin,...opts,'--require-blueprints');
  assert.equal(pass.code,0,pass.err);
  assert.deepEqual(JSON.parse(pass.out).blueprintSummary,{assigned:1,drift:0,unavailable:0});
  fleet.agentSettings('spare','main',{paused:false,roles:['other'],limit:1},user.id);
  fleet.settings('spare',{allowedAgents:[]});
  for(const strict of [false,true]){
    const result=await cli(origin,...opts,...(strict?['--require-blueprints']:[]));
    assert.equal(result.code,strict?1:0,result.err);
    assert.deepEqual(JSON.parse(result.out).blueprintSummary,{assigned:1,drift:1,unavailable:1});
    assert.doesNotMatch(result.out+result.err,/DO_NOT_DISCLOSE|spare/);
  }
});

test('outbox readiness is opt-in, per selected Mac and independent of successful Agent evidence',()=>{
  const state=multiAgentState();
  const [a,b]=state.nodes;
  const strict={requireOutbox:true};
  a.machine.delivery=healthyOutbox;
  const defaults=evaluate(state);
  assert.ok(!Object.hasOwn(defaults,'requireOutbox'));
  assert.ok(!Object.hasOwn(defaults.nodes[0],'outbox'));
  assert.equal(evaluate(state,strict).automaticPass,false);
  a.delivery={...healthyOutbox,raw:'DO_NOT_DISCLOSE'};
  assert.deepEqual(evaluate(state),defaults);
  const all=evaluate(state,strict);
  assert.equal(all.requireOutbox,true);
  assert.equal(all.automaticPass,false);
  assert.deepEqual(all.nodes[0].outbox,{pending:0,blocked:false,fault:false,expired:0});
  assert.equal(all.nodes[1].outbox,null);
  assert.match(all.nodes[1].issues.join(' '),/未上报本地回传队列/);
  assert.doesNotMatch(JSON.stringify(all),/DO_NOT_DISCLOSE|oldestAt/);
  assert.ok(all.manual.some(s=>s.includes('补传')));
  b.delivery={...healthyOutbox,fault:true,blocked:true};
  state.blueprintSummary={assigned:1,drift:0,unavailable:0};
  state.evidence.tracedSuccesses=state.evidence.successes;
  const opts={...strict,nodes:[a.id],requireAttempts:true,requireBlueprints:true,allAgents:true};
  assert.equal(evaluate(state,{...opts,requirePowerStatus:true}).automaticPass,true);
  state.user.role='operator';
  assert.equal(evaluate(state,opts).automaticPass,true);
  assert.equal(evaluate(state,{...strict,nodes:['missing']}).automaticPass,false);
  for(const role of ['employee','viewer']){
    state.user.role=role;
    assert.throws(()=>evaluate(state,opts),/管理员/);
  }
});

test('outbox faults, blocking and any outstanding results impede acceptance, historic expiry only warns',()=>{
  const state=multiAgentState(),n=state.nodes[0];
  const opts={requireOutbox:true,nodes:[n.id],agent:'main'};
  for(const [patch,issue] of [
    [{fault:true,blocked:true},/故障/],[{fault:true},/故障/],[{blocked:true},/阻塞/],
    [{pending:1,oldestAt:state.now},/未确认/],[{pending:256,oldestAt:state.now-5000},/未确认/]
  ]){
    n.delivery={...healthyOutbox,...patch};
    assert.equal(evaluate(state).automaticPass,true);
    const report=evaluate(state,opts);
    assert.equal(report.automaticPass,false);
    assert.match(report.nodes[0].issues.join(' '),issue);
  }
  n.delivery={...healthyOutbox,expired:3};
  const report=evaluate(state,opts);
  assert.equal(report.automaticPass,true);
  assert.equal(report.nodes[0].outbox.expired,3);
  assert.ok(report.warnings.some(w=>w.includes('过期的待回传结果')));
  assert.ok(!evaluate(state).warnings.some(w=>w.includes('回传')));
  state.counts.review=1;
  assert.equal(evaluate(state,opts).automaticPass,false);
});

test('invalid outbox evidence cannot satisfy strict acceptance or affect unselected nodes',()=>{
  const state=multiAgentState();
  state.nodes[1].delivery=healthyOutbox;
  for(const bad of [null,{},[],false,{pending:0},{...healthyOutbox,pending:-1},
    {...healthyOutbox,pending:257,oldestAt:state.now},{...healthyOutbox,pending:1},
    {...healthyOutbox,pending:1,oldestAt:-1},{...healthyOutbox,oldestAt:state.now},
    {...healthyOutbox,fault:0},{...healthyOutbox,blocked:'false'},
    {...healthyOutbox,expired:1.5},{...healthyOutbox,expired:Number.MAX_SAFE_INTEGER+1}]){
    state.nodes[0].delivery=bad;
    assert.equal(evaluate(state).automaticPass,true);
    assert.equal(evaluate(state,{nodes:['mini-02'],requireOutbox:true}).automaticPass,true);
    assert.throws(()=>evaluate(state,{requireOutbox:true}),/回传队列状态格式无效/);
  }
});

test('outbox CLI only reads loopback state and does not echo extra fields or malformed evidence',async t=>{
  const state=multiAgentState(),seen=[];
  state.user.role='operator';
  const origin=await listen(t,createServer((req,res)=>{
    seen.push([req.method,req.url,!!req.headers.authorization]);
    if(!req.headers.authorization) res.writeHead(401).end();
    else res.end(JSON.stringify(state));
  }));
  const run=async(status,...args)=>{
    const {out,err,code}=await cli(origin,'--nodes','mini-01','--require-outbox',...args);
    assert.equal(code,status,err);
    assert.doesNotMatch(out+err,/DO_NOT_DISCLOSE|mini-02/);
    assert.ok(!(out+err).includes(token));
    return out+err;
  };
  assert.match((await cli(origin,'--help')).out,/--require-outbox/);
  assert.deepEqual(seen,[]);
  assert.match(await run(1),/回传队列 未上报/);
  const n=state.nodes[0];
  n.delivery={...healthyOutbox,pending:1,oldestAt:state.now,error:'DO_NOT_DISCLOSE'};
  assert.match(await run(1),/本地回传队列.*待确认 1/);
  n.delivery={...healthyOutbox,expired:2,path:'DO_NOT_DISCLOSE'};
  const success=JSON.parse(await run(0,'--all-agents','--json'));
  assert.equal(success.requireOutbox,true);
  assert.deepEqual(success.nodes[0].outbox,{pending:0,blocked:false,fault:false,expired:2});
  n.delivery.expired='DO_NOT_DISCLOSE';
  assert.match(await run(2,'--json'),/回传队列状态格式无效/);
  assert.deepEqual(seen,Array.from({length:8},(_,i)=>['GET','/api/state',i%2===1]));
});

function consoleState(){
  const {now,nodes,user,demo,counts,evidence}=multiAgentState();
  for(const n of nodes){
    n.workerVersion=releaseVersion;
    n.machine.version='2026.12.14-2';
    n.delivery={...healthyOutbox};
  }
  evidence.tracedSuccesses=structuredClone(evidence.successes);
  return {now,nodes,user,demo,counts,evidence,controllerVersion:releaseVersion,registeredNodes:nodes.map(n=>n.id),
    blueprintSummary:{assigned:2,drift:0,unavailable:0}};
}
const asCLI=state=>({...state,jobs:[],events:[],commands:[],workflows:[]});

test('graphical and CLI checks share one engine; projection supplies only current Agent evidence and safe version fields',()=>{
  assert.equal(evaluate,sharedEvaluate);
  const state=consoleState(),n=state.nodes[0];
  n.remoteId='987654321098765';
  n.machine.hostname='DO_NOT_DISCLOSE_HOST';
  n.machine.fingerprint='DO_NOT_DISCLOSE_FINGERPRINT';
  n.machine.model='DO_NOT_DISCLOSE_MODEL';
  n.machine.agents[0].workspace='DO_NOT_DISCLOSE_WORKSPACE';
  n.machine.agents[2].policy={paused:true};
  n.agents.push('main','paused','absent');
  state.user.id='DO_NOT_DISCLOSE_OWNER';
  state.evidence.tracedSuccesses[0].output='DO_NOT_DISCLOSE_ANSWER';
  state.evidence.tracedSuccesses[1].updatedAt=state.now-86_400_001;
  const before=structuredClone(state);
  const consoleReport=evaluateConsole(state);
  assert.deepEqual(state,before);
  assert.equal(consoleReport.demo,false);
  assert.equal(consoleReport.automaticPass,false);
  assert.equal(consoleReport.requireTrials,false);
  assert.equal(consoleReport.hours,24);
  assert.equal(consoleReport.controllerVersion,releaseVersion);
  const strict={allAgents:true,requireOutbox:true,requireVersion:true,requireAttempts:true};
  for(const key of Object.keys(strict)) assert.equal(consoleReport[key],true);
  const cliReport=evaluate(asCLI(state),strict);
  assert.equal(cliReport.automaticPass,consoleReport.automaticPass);
  assert.deepEqual(cliReport.nodes.map(x=>x.issues),consoleReport.nodes.map(x=>x.issues));
  const first=consoleReport.nodes[0];
  assert.equal(first.workerVersion,releaseVersion);
  assert.equal(first.openClawVersion,'2026.12.14-2');
  assert.equal(first.trialReady,true);
  assert.equal(first.online,true);
  assert.deepEqual(first.agents,[{id:'main',latestSuccess:new Date(state.now).toISOString(),version:trialVersion(n,'main')},
    {id:'editor',latestSuccess:null,version:trialVersion(n,'editor')}]);
  assert.ok(!JSON.stringify(cliReport).includes(first.agents[0].version));
  assert.doesNotMatch(JSON.stringify(consoleReport),/DO_NOT_DISCLOSE|987654321098765|absent|paused/);
  const filtered=evaluateConsole(state,{agent:'main'});
  assert.equal(filtered.automaticPass,true);
  assert.deepEqual(filtered.nodes[0].agents,[first.agents[0]]);
  assert.equal(evaluateConsole(state,{allAgents:false}).automaticPass,true);
  assert.deepEqual(evaluateConsole(state,{agent:'absent'}).nodes[0].agents,[]);
  assert.equal(evaluateConsole(state,{agent:'absent'}).nodes[0].trialReady,false);
});

test('current registrations include unseen static and enrolled Macs, exclude retired rows and keep legacy fallback',()=>{
  const s=consoleState();
  s.registeredNodes=['mini-01','static-new','dynamic-new'];
  s.nodes[1].mock=true;
  for(const evaluateState of [opts=>evaluateConsole(s,opts),opts=>evaluate(asCLI(s),opts)]){
    const all=evaluateState();
    assert.equal(all.automaticPass,false);
    assert.deepEqual(all.nodes.map(n=>n.id),s.registeredNodes);
    for(const row of all.nodes.slice(1))assert.match(row.issues.join(' '),/首次心跳/);
    assert.equal(evaluateState({nodes:['mini-01']}).automaticPass,true);
    const retired=evaluateState({nodes:['mini-02']});
    assert.equal(retired.automaticPass,false);
    assert.match(retired.nodes[0].issues.join(' '),/没有找到/);
  }
  const missing=evaluateConsole(s).nodes[1];
  assert.deepEqual(missing.agents,[]);
  assert.equal(missing.trialReady,false);
  assert.equal(missing.online,false);
  assert.equal(missing.openClawVersion,null);
  assert.equal(missing.workerVersion,null);
  s.registeredNodes=[];
  assert.equal(evaluateConsole(s).automaticPass,false);
  assert.deepEqual(evaluate(asCLI(s)).nodes,[]);
  delete s.registeredNodes;
  s.nodes[1].mock=false;
  assert.equal(evaluate(asCLI(s)).automaticPass,true);
  assert.equal(evaluate(asCLI(s)).nodes.length,2);
  for(const malformed of [null,{},'bad',[1],['invalid id']]){
    s.registeredNodes=malformed;
    assert.throws(()=>evaluateConsole(s),/已登记节点清单/);
  }
});

test('trial readiness follows dispatch eligibility independently of version, proof, occupancy and backup requirements',()=>{
  const s=consoleState(),n=s.nodes[0];
  const opts={nodes:[n.id]};
  s.evidence.lastBackup=null;
  s.evidence.tracedSuccesses=[];
  n.active=n.slots;
  delete n.workerVersion;
  delete n.delivery;
  const result=evaluateConsole(s,opts);
  assert.equal(result.automaticPass,false);
  assert.equal(result.nodes[0].trialReady,true);
  assert.equal(result.nodes[0].busy,true);
  assert.ok(result.nodes[0].agents.every(a=>a.latestSuccess===null));
  for(const change of [{online:false},{maintenance:true},{paused:true},{ready:false},{agents:[]},
    {machine:null},{machine:{...n.machine,gateway:false}},{machine:{...n.machine,ready:false}},
    {delivery:{...healthyOutbox,blocked:true}},{delivery:{...healthyOutbox,fault:true}}]){
    assert.equal(evaluateConsole({...s,nodes:[{...n,...change}]},opts).nodes[0].trialReady,false);
  }
});

test('demo previews never pass; the console uses controller time and the CLI enforces its local time and identity checks',()=>{
  const s=consoleState();
  s.now=500000;
  s.evidence.lastBackup.at=s.now;
  for(const t of s.evidence.tracedSuccesses)t.updatedAt=s.now;
  assert.equal(evaluateConsole(s).automaticPass,true);
  assert.throws(()=>evaluate(asCLI(s)),/时间/);
  s.demo=true;
  for(const n of s.nodes)n.mock=true;
  const demo=evaluateConsole(s);
  assert.equal(demo.demo,true);
  assert.equal(demo.automaticPass,false);
  assert.match(demo.blockers.join(' '),/演示/);
  assert.ok(demo.nodes.every(n=>n.trialReady && n.agents.every(a=>a.latestSuccess)));
  assert.throws(()=>evaluate(asCLI(s),{web:true,allowDemo:true}),/演示/);
  assert.throws(()=>evaluateConsole({...s,evidence:undefined}),{status:400});
  for(const bad of [null,[],{hours:0},{hours:8761},{hours:'1'},{nodes:'mini-01'},{nodes:['dup','dup']},
    {nodes:['bad id']},{agent:'bad id'},{agent:'main',allAgents:true},{requireTrials:'false'},{requireVersion:1}]){
    assert.throws(()=>evaluateConsole(s,bad),{status:400});
  }
  s.user.role='operator';
  assert.throws(()=>evaluateConsole(s,{requirePowerStatus:true}),{status:403});
  for(const role of ['employee','viewer']){
    s.user.role=role;
    assert.throws(()=>evaluateConsole(s),{status:403});
  }
});

test('strict version comparisons require both valid reports and use the selected machines only',()=>{
  const s=consoleState();
  s.user.role='operator';
  const strict={requireVersion:true};
  s.nodes[1].workerVersion='1.0.0-rc.1';
  assert.equal(evaluate(asCLI(s)).automaticPass,true);
  assert.equal(evaluate(asCLI(s),strict).automaticPass,false);
  assert.equal(evaluateConsole(s).automaticPass,false);
  assert.equal(evaluateConsole(s,{nodes:['mini-01']}).automaticPass,true);
  assert.equal(evaluateConsole(s,{requireVersion:false}).automaticPass,true);
  s.nodes[1].workerVersion=s.controllerVersion;
  const first=s.nodes[0];
  first.machine.workerVersion=releaseVersion;
  first.machine.version='DO_NOT_DISCLOSE';
  for(const bad of [undefined,null,0,'','DO_NOT_DISCLOSE','1.0.1 extra','1.0.0-rc.100000']){
    first.workerVersion=bad;
    const report=evaluateConsole(s);
    assert.equal(report.automaticPass,false);
    assert.equal(report.nodes[0].workerVersion,null);
    assert.equal(report.nodes[0].openClawVersion,null);
    assert.doesNotMatch(JSON.stringify(report),/DO_NOT_DISCLOSE/);
    first.workerVersion=releaseVersion;
    const legacy=evaluate(asCLI({...s,controllerVersion:bad}),strict);
    assert.equal(legacy.automaticPass,false);
    assert.equal(legacy.controllerVersion,null);
    assert.match(legacy.blockers.join(' '),/控制端.*版本/);
    assert.doesNotMatch(JSON.stringify(legacy),/DO_NOT_DISCLOSE/);
  }
});

test('the strict trial mode uses only in-window matched trials for the actual node and Agent',()=>{
  const state=consoleState();
  const opts={allAgents:true,requireTrials:true,requireAttempts:false,hours:1};
  const strict=()=>evaluateConsole(state,opts);
  assert.equal(evaluateConsole(state).automaticPass,true);
  const missing=strict();
  assert.equal(missing.requireTrials,true);
  assert.equal(missing.requireAttempts,true);
  assert.equal(missing.automaticPass,false);
  assert.match(missing.blockers.join(' '),/试单/);
  assert.ok(missing.nodes.every(n=>n.latestSuccess===null));
  const evidence=state.evidence;
  for(const invalid of [null,'bad',[null],[{node:'mini-01',agent:'editor',updatedAt:'bad'}]]){
    evidence.trialSuccesses=invalid;
    assert.throws(strict,/成功试单轨迹汇总格式无效/);
    assert.equal(evaluateConsole(state).automaticPass,true);
  }
  const trials=evidence.trialSuccesses=structuredClone(evidence.tracedSuccesses);
  assert.equal(strict().automaticPass,true);
  const edge=state.now-3600_000;
  trials[0].updatedAt=edge;
  trials[1].updatedAt=edge-1;
  trials.push({...trials[1],updatedAt:state.now+1},{...trials[3]});
  const partial=strict();
  assert.equal(partial.automaticPass,false);
  assert.equal(partial.nodes[0].agentsPassed,1);
  assert.equal(partial.nodes[0].agents[1].latestSuccess,null);
  assert.equal(partial.nodes[0].latestSuccess,new Date(edge).toISOString());
  assert.equal(evaluate(asCLI(state),opts).automaticPass,false);
  assert.equal(evaluateConsole(state,{...opts,nodes:['mini-02']}).automaticPass,true);
  trials[1].updatedAt=edge;
  delete evidence.tracedSuccesses;
  assert.equal(strict().automaticPass,true);
  assert.equal(evaluate(asCLI(state),opts).automaticPass,true);
  delete state.evidence;
  const legacy=asCLI(state);
  legacy.events=[evidence.lastBackup];
  legacy.jobs=trials.map(t=>({...t,status:'succeeded',attempts:1}));
  assert.equal(evaluate(legacy).automaticPass,true);
  assert.equal(evaluate(legacy,opts).automaticPass,false);
});

test('CLI version and trial checks are opt-in, sanitized and use only the same two local reads',async t=>{
  const state=asCLI(consoleState()),seen=[];
  const origin=await listen(t,createServer((req,res)=>{
    seen.push([req.method,req.url,!!req.headers.authorization]);
    if(!req.headers.authorization)res.writeHead(401).end();
    else res.end(JSON.stringify(state));
  }));
  const run=async(code,...args)=>{
    const r=await cli(origin,...args);
    assert.equal(r.code,code,r.err);
    assert.doesNotMatch(r.out+r.err,/DO_NOT_DISCLOSE/);
    assert.ok(!(r.out+r.err).includes(token));
    return r.out+r.err;
  };
  const help=await run(0,'--help');
  for(const flag of ['--require-version','--require-trials'])assert.ok(help.includes(flag));
  assert.deepEqual(seen,[]);
  state.registeredNodes.push('new-worker');
  assert.match(await run(1),/首次心跳/);
  const opts=['--nodes','mini-01','--require-version','--require-trials','--all-agents'];
  assert.match(await run(1,...opts),/未提供成功试单轨迹/);
  state.evidence.trialSuccesses=state.evidence.successes;
  const pass=JSON.parse(await run(0,...opts,'--json'));
  assert.ok(pass.requireTrials && pass.requireAttempts && pass.requireVersion);
  assert.equal(pass.nodes[0].workerVersion,pass.controllerVersion);
  const text=await run(0,...opts);
  assert.match(text,/仅成功试单轨迹/);
  assert.match(text,/控制端版本/);
  assert.match(text,/Worker 版本/);
  state.controllerVersion='DO_NOT_DISCLOSE';
  assert.equal(JSON.parse(await run(1,...opts,'--json')).controllerVersion,null);
  state.evidence.trialSuccesses=[{agent:'DO_NOT_DISCLOSE'}];
  assert.match(await run(2,...opts),/试单轨迹汇总格式无效/);
  const basic=JSON.parse(await run(0,'--nodes','mini-01','--json'));
  assert.equal(basic.requireTrials,false);
  assert.ok(!Object.hasOwn(basic,'controllerVersion'));
  assert.deepEqual(seen,Array.from({length:14},(_,i)=>['GET','/api/state',i%2===1]));
});

test('live read-only reports agree on standard trials, version and a provisioned Mac with no first heartbeat',async t=>{
  const workers={checked:randomBytes(32).toString('hex'),waiting:randomBytes(32).toString('hex')};
  const {server,pool,fleet}=createPoolServer({admin:token,workers,recoveryEnv:{}});
  const origin=await listen(t,server);
  const seen=[];
  server.on('request',req=>seen.push([req.method,req.url]));
  fleet.heartbeat({id:'checked',instance:'fixture',mock:false,agents:['main'],tags:[],slots:2,running:[],
    workerVersion:releaseVersion,delivery:healthyOutbox,cpu:10,memory:20,
    machine:{fingerprint:'a'.repeat(64),ready:true,gateway:true,agents:[{id:'main'}],skills:[],
      checkedAt:Date.now(),version:'2026.12.14',hostname:'DO_NOT_DISCLOSE'}});
  pool.event('备份完成','fixture');
  const preview=async()=>{
    const response=await fetch(origin+'/api/readiness?nodes=checked&requireTrials=1',{
      headers:{authorization:'Bearer '+token},signal:AbortSignal.timeout(3000)
    });
    assert.equal(response.status,200);
    return response.json();
  };
  const issue=async(id,output)=>{
    const [node]=(await preview()).nodes;
    assert.equal(node.trialReady,true);
    const [{id:agent,version}]=node.agents;
    assert.equal(version,trialVersion(pool.nodes().find(n=>n.id==='checked'),'main'));
    startTrials(pool,{id:'admin',role:'admin'},{confirm:true,targets:[{node:node.id,agent,version}]},id);
    const {job}=pool.claim('checked');
    pool.finish({id:'checked',jobId:job.id,lease:job.lease,ok:true,output});
  };
  await issue('fixture-1','CLAWPOOL_OK');
  const args=['--all-agents','--require-trials','--require-outbox','--require-version','--json'];
  const group=await cli(origin,...args);
  assert.equal(group.code,1,group.err);
  assert.match(JSON.parse(group.out).nodes.find(n=>n.id==='waiting').issues.join(' '),/首次心跳/);
  const compare=async passed=>{
    const result=await cli(origin,...args,'--nodes','checked');
    assert.equal(result.code,passed?0:1,result.err);
    const fromCLI=JSON.parse(result.out);
    const web=await preview();
    assert.equal(web.automaticPass,passed);
    assert.equal(web.nodes[0].trialReady,true);
    assert.equal(web.nodes[0].agents[0].latestSuccess,fromCLI.nodes[0].latestSuccess);
    assert.deepEqual(web.nodes[0].issues,fromCLI.nodes[0].issues);
    assert.doesNotMatch(JSON.stringify([web,fromCLI]),/DO_NOT_DISCLOSE|CLAWPOOL_OK/);
  };
  await compare(true);
  await issue('fixture-2','CLAWPOOL_OK DO_NOT_DISCLOSE');
  await compare(false);
  assert.ok(seen.every(([method,path])=>method==='GET' &&
    (path==='/api/state' || path==='/api/readiness?nodes=checked&requireTrials=1')));
  assert.equal(pool.sql('SELECT count(*) n FROM jobs').get().n,2);
});
