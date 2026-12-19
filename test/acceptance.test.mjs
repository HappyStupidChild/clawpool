import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { createPoolServer } from '../lib/http.mjs';
import { evaluate } from '../ops/acceptance.mjs';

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
