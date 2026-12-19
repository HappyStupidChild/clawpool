import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {createMachine} from '../lib/machine.mjs';
import {executeAssignment} from '../lib/worker.mjs';
import {Pool} from '../lib/pool.mjs';
import {Fleet} from '../lib/fleet.mjs';

const skill={name:'copy.edit',eligible:true,modelVisible:true,blockedByAgentFilter:false};
function fixture(t,agents=['main','editor','missing']) {
  const tmp=join(import.meta.dirname,'../.local/tmp');
  mkdirSync(tmp,{recursive:true,mode:0o700});
  const directory=mkdtempSync(join(tmp,'discovery-'));
  t.after(()=>rmSync(directory,{recursive:true,force:true}));
  const state={
    now:1800000000000,version:'OpenClaw 2026.12.14',health:{ok:true},
    list:[{id:'main',isDefault:true},{id:'editor',isDefault:false},{id:'personal',isDefault:false}],
    scope:id=>({agentId:id,skills:id==='main'?[]:[skill]}),
  };
  const calls=[];
  let active=0,peak=0;
  // No real CLI process, credentials, OS identifiers or storage probes.
  const runFile=async(command,args)=>{
    assert.equal(command,'synthetic-cli');
    calls.push(args);
    const [kind,,option,id]=args;
    const json=value=>({stdout:JSON.stringify(value)});
    if(kind==='--version')return {stdout:state.version};
    if(kind==='health'){
      if(state.health instanceof Error)throw state.health;
      return json(state.health);
    }
    if(kind==='models')return json({defaultModel:'fixture/small'});
    if(kind==='agents')return json(state.list);
    if(kind==='skills' && option!=='--agent')return json({skills:[skill]});
    if(kind==='skills'){
      peak=Math.max(peak,++active);
      try { return json(await state.scope(id)); }
      finally { active--; }
    }
    throw Error('Unrecognized fixture action');
  };
  const clock=()=>state.now;
  const machine=createMachine({
    id:'mini',agents,clock,directory,runFile,executable:'synthetic-cli',
    env:{WORKER_MANAGED:'1',WORKER_SKILLS:'copy.edit'},
    identify:async()=>({fingerprint:'a'.repeat(64)}),
    storage:()=>({bavail:32,bsize:1024**3})
  });
  return {machine,state,calls,clock,peak:()=>peak};
}

test('first discovery admits only configured local IDs and supports explicit agentId without a workspace',async t=>{
  const {machine,state}=fixture(t);
  assert.equal(machine.refreshDue,true);
  const first=await machine.refresh();
  assert.equal(first.ready,true);
  assert.deepEqual(first.agents.map(a=>a.id),['main','editor','personal']);
  assert.deepEqual(machine.roster,['main','editor']);
  const run=agent=>executeAssignment(machine,{agent,skill:'copy.edit'},()=>agent);
  assert.equal(run('editor'),'editor');
  assert.throws(()=>run('main'),/技能/);
  assert.throws(()=>run('personal'),/允许列表/);
  assert.throws(()=>run('missing'),/允许列表/);
  state.list={agents:[{id:'personal'}]};
  assert.equal((await machine.refresh()).ready,false);
  assert.deepEqual(machine.roster,[]);
  state.list={agents:[{id:'editor'}]};
  state.version='version unavailable';
  assert.equal((await machine.refresh()).ready,false);
  assert.throws(()=>run('editor'),/健康检查/);
});

test('gateway errors invalidate readiness without treating ordinary channel details as a failed gateway',async t=>{
  const {machine,state}=fixture(t);
  let launches=0;
  const launch=()=>executeAssignment(machine,{agent:'main'},()=>++launches);
  state.health={ok:true,status:'ok',error:null,channels:{optional:{ok:false,error:'private detail'}}};
  assert.equal((await machine.refresh()).ready,true);
  launch();
  for(const response of [
    {ok:false},{ok:'true'},{ok:true,error:'private detail'},{ok:true,status:'error'},
    {ok:true,status:'FAILED'},null,new Error('private detail')
  ]){
    state.health=response;
    const current=await machine.refresh();
    assert.equal(current.gateway,false);
    assert.equal(current.ready,false);
    assert.match(current.error,/Gateway/);
    assert.ok(!JSON.stringify(current).includes('private detail'));
    assert.throws(launch,/健康检查/);
  }
  assert.equal(launches,1);
  state.health={ok:true};
  await machine.refresh();
  assert.equal(launch(),2);
});

test('duplicate IDs and failed list envelopes never become dispatch or configuration evidence',async t=>{
  const {machine,state,calls}=fixture(t);
  await machine.refresh();
  state.list=[{id:'editor',workspace:'one'},{id:'main'},{id:'editor',workspace:'two'}];
  const partial=await machine.refresh();
  assert.equal(partial.ready,true);
  assert.deepEqual(machine.roster,['main']);
  assert.match(partial.error,/重复/);
  assert.ok(!partial.agents.some(a=>a.id==='editor'));
  const add=()=>machine.command({id:'test',kind:'agent.add',args:{agent:'editor'}});
  assert.equal((await add()).ok,false);
  state.list={ok:false,agents:[{id:'editor'}],error:'private detail'};
  assert.equal((await machine.refresh()).ready,false);
  assert.deepEqual(machine.roster,[]);
  assert.equal((await add()).ok,false);
  assert.ok(!calls.some(([kind,action])=>kind==='config'||action==='add'));
  state.list=[{id:'editor'}];
  assert.equal((await machine.refresh()).ready,true);
  assert.deepEqual(machine.roster,['editor']);
});

test('missing or contradictory skill evidence does not authorize skill tasks or block ordinary work',async t=>{
  const {machine,state}=fixture(t);
  state.list=[{id:'editor',workspace:''}];
  for(const raw of [
    {workspaceDir:'',skills:[skill]}, {agentId:'other',skills:[skill]},
    {agentId:'editor',ok:false,skills:[skill]}, {agentId:'editor',skills:[{...skill,eligible:undefined}]},
    {agentId:'editor',skills:[{...skill,enabled:false}]}, {agentId:'editor',skills:[{...skill,modelVisible:false}]},
    {agentId:'editor',skills:[{...skill,blockedByAgentFilter:true}]}
  ]){
    state.scope=()=>raw;
    await machine.refresh();
    let launches=0;
    assert.throws(()=>executeAssignment(machine,{agent:'editor',skill:'copy.edit'},()=>++launches),/技能/);
    assert.equal(launches,0);
    assert.equal(executeAssignment(machine,{agent:'editor'},()=>++launches),1);
  }
});

test('a role claim cannot launch with an expired per-agent skill between discovery sweeps',async t=>{
  const agents=Array.from({length:16},(_,i)=>'editor'+i);
  const {machine,state,clock,calls,peak}=fixture(t,agents);
  state.list=agents.map(id=>({id}));
  const first=await machine.refresh();
  assert.equal(first.agents.filter(a=>a.skills).length,8);
  assert.equal(calls.filter(a=>a[2]==='--agent').length,8);
  assert.equal(peak(),2);
  state.now+=175_000;
  const second=await machine.refresh();
  assert.equal(second.agents.filter(a=>a.skills).length,16);
  const pool=new Pool({clock});
  t.after(()=>pool.close());
  const fleet=new Fleet(pool);
  const heartbeat=()=>fleet.heartbeat({id:'mini',instance:'fixture',agents:machine.roster,machine:machine.snapshot,
    mock:false,cpu:5,memory:10,slots:2,tags:[],running:[]});
  heartbeat();
  fleet.agentSettings('mini','editor0',{roles:['copydesk'],paused:false,limit:2},'test');
  const task={agent:'copydesk',byRole:true,skill:'copy.edit',prompt:'示例'};
  pool.create(task);
  const {job}=pool.claim('mini');
  assert.equal(job.agent,'editor0');
  assert.equal(job.skill,task.skill);
  state.now+=5001;
  assert.equal(machine.refreshDue,false);
  assert.equal(machine.snapshot.ready,true);
  assert.equal(machine.snapshot.agents[0].skills,null);
  assert.equal(machine.snapshot.agents[8].skills[0].eligible,true);
  let launches=0;
  assert.throws(()=>executeAssignment(machine,job,()=>++launches),/技能/);
  assert.equal(launches,0);
  pool.finish({id:'mini',jobId:job.id,lease:job.lease,ok:false,output:'未调用 CLI'});
  heartbeat();
  const next=pool.create(task);
  assert.equal(pool.claim('mini').job,null);
  state.now+=40_000;
  assert.equal(machine.refreshDue,true);
  await machine.refresh();
  heartbeat();
  const refreshed=pool.claim('mini').job;
  assert.equal(refreshed.id,next.id);
  assert.equal(executeAssignment(machine,refreshed,()=>++launches),1);
});

test('periodic refresh, expired discovery and a backwards clock are handled before launching newly claimed work',async t=>{
  const {machine,state}=fixture(t);
  await machine.refresh();
  const launch=()=>executeAssignment(machine,{agent:'editor'},()=>true);
  state.now+=44_999;
  assert.equal(machine.refreshDue,false);
  state.now++;
  assert.equal(machine.refreshDue,true);
  assert.equal(launch(),true);
  state.now+=45_000;
  assert.equal(machine.snapshot.ready,false);
  assert.throws(launch,/过期/);
  await machine.refresh();
  assert.equal(launch(),true);
  state.now-=1000;
  assert.equal(machine.refreshDue,true);
  assert.equal(machine.snapshot.ready,false);
  assert.equal(machine.snapshot.agents[1].skills,null);
  assert.throws(launch,/过期/);
  await machine.refresh();
  assert.equal(launch(),true);
});

test('failed gateway evidence takes effect immediately, recovery waits for the entire refresh',async t=>{
  const {machine,state}=fixture(t);
  await machine.refresh();
  let launches=0;
  const launch=()=>executeAssignment(machine,{agent:'editor'},()=>++launches);
  for(const ok of [false,true]) {
    const gate=Promise.withResolvers(),started=Promise.withResolvers();
    state.health={ok};
    state.scope=async id=>{
      if(id==='editor'){started.resolve();await gate.promise;}
      return {agentId:id,skills:[skill]};
    };
    const pending=machine.refresh();
    await started.promise;
    try {
      assert.equal(machine.snapshot.ready,false);
      assert.equal(machine.snapshot.gateway,false);
      assert.throws(launch,/健康检查/);
    } finally {
      gate.resolve();
      await pending;
    }
  }
  assert.equal(launches,0);
  assert.equal(launch(),1);
});

test('A slow sibling probe cannot extend a removed agent or skill while ordinary work can still run',async t=>{
  const {machine,state}=fixture(t);
  await machine.refresh();
  const gate=Promise.withResolvers(),started=Promise.withResolvers();
  state.list=[{id:'editor'},{id:'personal'},{id:'missing'}];
  state.scope=async id=>{
    if(id==='personal'){started.resolve();await gate.promise;}
    return {agentId:id,skills:[]};
  };
  const pending=machine.refresh();
  await started.promise;
  await new Promise(resolve=>setImmediate(resolve));
  try {
    assert.deepEqual(machine.roster,['editor']);
    let calls=0;
    const launch=()=>++calls;
    assert.throws(()=>executeAssignment(machine,{agent:'main'},launch),/允许列表/);
    assert.throws(()=>executeAssignment(machine,{agent:'editor',skill:'copy.edit'},launch),/技能/);
    assert.throws(()=>executeAssignment(machine,{agent:'missing'},launch),/允许列表/);
    assert.equal(executeAssignment(machine,{agent:'editor'},launch),1);
  } finally {
    gate.resolve();
    await pending;
  }
  assert.deepEqual(machine.roster,['editor','missing']);
});
