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
  const runFile=async(command,args,options)=>{
    assert.equal(command,'synthetic-cli');
    calls.push(args);
    const [kind,,option,id]=args;
    if(state.before)await state.before(kind,options,args);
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

test('discovery starts with health and agent checks and caps all concurrent CLI reads including update status',async t=>{
  const {machine,state,calls}=fixture(t);
  let active=0,peak=0;
  const timeouts=new Map();
  state.before=async (kind,options,args)=>{
    peak=Math.max(peak,++active);
    timeouts.set(args[2]==='--agent'?'scope':kind,options.timeout);
    await new Promise(resolve=>setImmediate(resolve));
    active--;
  };
  const report=await machine.refresh(undefined,{checkUpgrade:true});
  assert.deepEqual(calls.slice(0,2).map(args=>args[0]),['health','agents']);
  assert.equal(report.ready,true);
  assert.equal(peak,2);
  assert.equal(active,0);
  assert.equal(timeouts.get('health'),25_000);
  assert.equal(timeouts.get('agents'),25_000);
  assert.equal(timeouts.get('update'),35_000);
  assert.ok(timeouts.get('scope')>0&&timeouts.get('scope')<=10_000);
});

test('an exhausted discovery window does not start queued commands or reuse an old roster',async t=>{
  const {machine,state,calls}=fixture(t);
  let now=0;
  t.mock.method(performance,'now',()=>now);
  assert.equal((await machine.refresh()).ready,true);
  const start=calls.length;
  state.before=async kind=>{
    if(kind==='health'){
      now+=60_000;
      throw Object.assign(Error('private path'),{code:'ETIMEDOUT'});
    }
  };
  const report=await machine.refresh(undefined,{checkUpgrade:true});
  assert.deepEqual(calls.slice(start).map(args=>args[0]),['health']);
  assert.equal(report.ready,false);
  assert.deepEqual(machine.roster,[]);
  assert.match(report.error,/探测超时/);
  assert.doesNotMatch(report.error,/private|未发现智能体|未识别默认模型/);
  state.before=null;
  assert.equal((await machine.refresh()).ready,true);
});

test('CLI timeouts withdraw dispatch, explain the failed probes and recover without false capacity warnings',async t=>{
  const {machine,state}=fixture(t);
  machine.setDispatch(['main'],true);
  const current=await machine.refresh();
  assert.equal(current.ready,true);
  state.before=async kind=>{
    if(kind!=='--version')throw Object.assign(Error('private value'),{killed:true,signal:'SIGKILL',stderr:'private path'});
  };
  const failed=await machine.refresh();
  assert.equal(failed.gateway,false);
  assert.equal(failed.ready,false);
  assert.deepEqual(machine.roster,[]);
  assert.deepEqual(machine.sharedWorkspaces,[]);
  for(const name of ['Gateway 健康检查','智能体清单','模型状态','技能列表','探测超时'])assert.ok(failed.error.includes(name));
  assert.doesNotMatch(failed.error,/private|256|未发现智能体|未识别默认模型|技能列表不可用/);
  assert.throws(()=>executeAssignment(machine,{agent:'main'},()=>true),/允许列表/);
  state.before=null;
  const recovered=await machine.refresh();
  assert.equal(recovered.ready,true);
  assert.equal(recovered.error,'');
  assert.deepEqual(machine.roster,['main','editor','personal']);
});

test('tool failures show bounded cause categories and keep a valid empty roster distinct',async t=>{
  const {machine,state}=fixture(t);
  machine.setDispatch(['main'],true);
  for(const [code,category] of [['ENOENT',/PATH/],['EPERM',/权限/],['EAGAIN',/资源/],['ERR_CHILD_PROCESS_STDIO_MAXBUFFER',/上限/],[1,/命令执行失败/]]){
    state.before=async kind=>{if(kind==='agents')throw Object.assign(Error('private diagnostic'),{code})};
    const sample=await machine.refresh();
    assert.equal(sample.ready,false);
    assert.match(sample.error,category);
    assert.doesNotMatch(sample.error,/private|256|未发现智能体/);
  }
  state.before=null;
  state.list=[];
  const none=await machine.refresh();
  assert.equal(none.error,'未发现智能体');
});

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

test('a sole local agent at the end of forty discoveries keeps its skills across successive rotations',async t=>{
  const {machine,state,calls,peak}=fixture(t,['id40']);
  state.list=Array.from({length:40},(_,i)=>({id:'id'+(i+1)}));
  const launch=()=>executeAssignment(machine,{agent:'id40',skill:'copy.edit'},()=>true);
  for(let i=0;i<16;i++) {
    if(i){
      state.now+=44_999;
      assert.equal(machine.refreshDue,false);
      state.now+=3001; // Next heartbeat after the discovery interval.
      assert.equal(machine.refreshDue,true);
      assert.ok(machine.snapshot.agents.at(-1).skills);
    }
    const start=calls.length;
    await machine.refresh();
    const probes=calls.slice(start).filter(a=>a[2]==='--agent');
    assert.equal(probes.length,8);
    assert.equal(new Set(probes.map(a=>a[3])).size,8);
    if(i===0)assert.equal(probes[0][3],'id40');
    assert.deepEqual(machine.roster,['id40']);
    if(i<8)assert.ok(machine.snapshot.agents.at(-1).skills); // Cold start and idle.
    else assert.equal(launch(),true);
    assert.throws(()=>executeAssignment(machine,{agent:'id1'},()=>{}),/允许列表/);
  }
  assert.equal(peak(),2);
  assert.equal(new Set(calls.filter(a=>a[2]==='--agent').map(a=>a[3])).size,40);
});

test('the 512th discovery gets a bounded priority probe and overflow withdraws the entire roster until rechecked',async t=>{
  const last='z'.repeat(64);
  const {machine,state,calls,peak}=fixture(t,[last]);
  const launch=()=>executeAssignment(machine,{agent:last,skill:'copy.edit'},()=>true);
  const probes=()=>calls.filter(args=>args[2]==='--agent');
  state.list=[...Array.from({length:511},(_,i)=>({id:'other'+i})),{id:last}];
  const found=await machine.refresh();
  assert.equal(found.agents.length,512);
  assert.equal(probes().length,8);
  assert.equal(probes()[0][3],last);
  assert.equal(peak(),2);
  assert.deepEqual(machine.roster,[last]);
  assert.equal(launch(),true);
  state.list.push({id:last});
  const overflow=await machine.refresh();
  assert.equal(overflow.inventoryOverflow,true);
  assert.match(overflow.error,/超过 512/);
  assert.equal(overflow.ready,false);
  assert.deepEqual(overflow.agents,[]);
  assert.deepEqual(machine.roster,[]);
  assert.equal(probes().length,8);
  assert.throws(launch,/允许列表/);
  state.list.pop();
  state.scope=id=>({agentId:id,skills:[]});
  const recovered=await machine.refresh();
  assert.equal(recovered.inventoryOverflow,undefined);
  assert.equal(recovered.ready,true);
  assert.equal(probes().length,16);
  assert.equal(probes()[8][3],last);
  assert.deepEqual(machine.roster,[last]);
  assert.throws(launch,/技能/);
  assert.equal(executeAssignment(machine,{agent:last},()=>true),true);
});

test('large rosters favor recently used IDs, explicit targets and local grants while rotating other discoveries',async t=>{
  const agents=Array.from({length:80},(_,i)=>'local'+i);
  const extra=Array.from({length:32},(_,i)=>'other'+i);
  const {machine,state,calls,peak}=fixture(t,agents);
  state.list=[...extra,...agents].map(id=>({id}));
  const scan=async priority=>{
    const start=calls.length;
    await machine.refresh(priority);
    const scanned=calls.slice(start).filter(a=>a[2]==='--agent').map(a=>a[3]);
    assert.equal(scanned.length,8);
    return scanned;
  };
  assert.deepEqual(await scan(),agents.slice(0,8));
  // A successful ordinary job identifies an active agent even before its first skill sweep.
  const launch=skill=>executeAssignment(machine,{agent:'local79',skill},()=>true);
  assert.throws(()=>launch('copy.edit'),/技能/);
  assert.equal(launch(),true);
  state.now+=48_000;
  assert.equal((await scan())[0],'local79');
  for(let i=1;i<=48;i++) {
    state.now+=48_000;
    assert.equal(launch('copy.edit'),true);
    const scanned=await scan('local0');
    assert.equal(scanned[0],'local0');
    assert.equal(launch('copy.edit'),true);
  }
  assert.equal(peak(),2);
  assert.equal(new Set(calls.filter(a=>a[2]==='--agent').map(a=>a[3])).size,state.list.length);
  const ordinary=state.scope;
  state.scope=id=>id==='local79'?{agentId:'other0',skills:[skill]}:ordinary(id);
  state.now+=96_000;
  assert.ok((await scan('local1')).includes('local79'));
  assert.throws(()=>launch('copy.edit'),/技能/);
  assert.equal(launch(),true);
  state.scope=ordinary;
  state.now+=48_000;
  assert.equal((await scan('local79'))[0],'local79');
  assert.equal(launch('copy.edit'),true);
  state.now+=180_001;
  assert.ok(!(await scan()).includes('local79')); // Recent work preference expires too.
  assert.throws(()=>launch('copy.edit'),/技能/);
});

test('scopes rotate on equal clocks and recent valid work outranks unrelated inventories under the byte cap',async t=>{
  const agents=Array.from({length:24},(_,i)=>'agent'+i);
  const {machine,state,calls}=fixture(t,agents);
  state.now=0;
  state.list=agents.map(id=>({id}));
  for(let n=0;n<3;n++)await machine.refresh();
  assert.equal(new Set(calls.filter(a=>a[2]==='--agent').map(a=>a[3])).size,24);
  assert.equal(executeAssignment(machine,{agent:'agent23',skill:'copy.edit'},()=>true),true);
  const many=Array.from({length:1024},(_,i)=>({...skill,name:'report'+i+'x'.repeat(90)}));
  state.scope=id=>({agentId:id,skills:many});
  state.now+=96_000;
  assert.equal((await machine.refresh('agent22')).agents[22].skills?.length,1024);
  state.now+=48_000;
  const snapshot=await machine.refresh();
  const scopes=snapshot.agents.map(a=>a.skills);
  assert.equal(scopes[23]?.length,1024);
  assert.ok(scopes.some(rows=>rows===null));
  assert.ok(scopes.every(rows=>!rows || rows.length===1024 || rows.length===1));
  assert.ok(scopes.reduce((n,rows)=>n+(rows?Buffer.byteLength(JSON.stringify(rows)):0),0)<=1100*1024);
  assert.ok(!JSON.stringify(snapshot).includes('lastLaunch'));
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
