import {test} from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {randomBytes} from 'node:crypto';
import {createPoolServer} from '../lib/http.mjs';
import {master} from '../lib/access.mjs';

const key=()=>randomBytes(32).toString('hex');
const agentPath='nodes/mini/agents/main',settings='nodes/mini/settings',capacity='nodes/mini/capacity';
const agentPolicy=node=>node.machine.agents[0].policy;
const nodeSettings=({name,group,department,allowedAgents,localThrottle})=>
  ({name,group,department,allowedAgents,autoThrottle:localThrottle});

async function fixture(t){
  const admin=key(),now=1767225600000;
  const {server,pool,fleet}=createPoolServer({admin,workers:{mini:key()},clock:()=>now,recoveryEnv:{}});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(done=>server.close(done)));
  const other=pool.access.issue({id:'partner',role:'admin'},master).token;
  const operator=pool.access.issue({id:'ops',role:'operator'},master).token;
  const beat=(memory=60)=>fleet.heartbeat({id:'mini',instance:'demo',mock:false,agents:['main','writer'],slots:8,
    running:[],tags:[],cpu:10,memory,machine:{fingerprint:'a'.repeat(64),ready:true,gateway:true,managed:true,
      checkedAt:now,agents:[{id:'main'},{id:'writer'}],skills:[]}});
  beat();
  const call=async(path,body,token=admin)=>{
    const response=await fetch('http://127.0.0.1:'+server.address().port+'/api/'+path,{
      method:body?'POST':'GET',headers:{authorization:'Bearer '+token,'content-type':'application/json'},
      body:JSON.stringify(body)
    });
    return {status:response.status,data:await response.json()};
  };
  const api=async(path,body,token,status=200)=>{
    const r=await call(path,body,token);
    assert.equal(r.status,status,path+' '+(r.data.error||''));
    return r.data;
  };
  const writes=()=>pool.sql('SELECT (SELECT count(*) FROM audits) audits,(SELECT count(*) FROM events) events,(SELECT count(*) FROM policy_log) policies').get();
  const conflict=async(path,body,token=other)=>{
    const before=writes();
    const {error}=await api(path,body,token,409);
    assert.match(error,/已变化.*刷新/);
    assert.deepEqual(writes(),before);
  };
  const node=async()=>(await api('state')).nodes[0];
  return {api,node,other,operator,fleet,pool,call,conflict,beat};
}

test('two administrators editing one agent from the same snapshot cannot overwrite each other',async t=>{
  const {api,node,other,operator,call}=await fixture(t);
  const expected=agentPolicy(await node());
  assert.deepEqual(expected,{roles:[],paused:false,limit:null});
  const edits=[{roles:['brief'],limit:2,paused:false},{roles:['reports'],limit:4,paused:true}];
  const responses=await Promise.all(edits.map((policy,i)=>call(agentPath,{...policy,expected},i?other:undefined)));
  assert.deepEqual(responses.map(r=>r.status).sort(),[200,409]);
  const winner=edits[responses.findIndex(r=>r.status===200)];
  assert.deepEqual(agentPolicy(await node()),winner);
  assert.equal((await api('audit')).length,1);
  await api(agentPath,{...winner,expected:winner},operator,403);
  const {roles,paused,limit}=winner;
  await api(agentPath,{...winner,paused:!paused,expected:{roles,paused,limit}},other);
  assert.deepEqual(agentPolicy(await node()),{...winner,paused:!paused});
});

test('a stale toggle or edit cannot undo a newly applied agent policy on another screen',async t=>{
  const {api,node,pool,fleet,conflict}=await fixture(t);
  const initial={roles:['news'],limit:3,paused:false};
  await api(agentPath,initial);
  const before=agentPolicy(await node());
  const next={roles:['digest'],limit:1,paused:false};
  pool.transaction(()=>fleet.agentSettings('mini','main',{...next,expected:before},'partner'));
  await conflict(agentPath,{...before,paused:true,expected:before});
  await conflict(agentPath,{...before,limit:5,expected:before});
  await conflict(agentPath,{...before,expected:null});
  await conflict(agentPath,{...before,expected:{paused:false}});
  assert.deepEqual(agentPolicy(await node()),next);
  await api('nodes/mini/agents/writer',{...initial,expected:{roles:[],limit:null,paused:false}});
  await api(agentPath,{...next,paused:true,expected:next});
  assert.deepEqual((await node()).machine.agents[1].policy,initial);
});

test('device settings compare local values only and preserve an updated list and department',async t=>{
  const {api,node,other,operator,conflict,beat}=await fixture(t);
  const initial=nodeSettings(await node());
  await api('policies',{name:'*',autoThrottle:true});
  beat(94);
  await api(capacity,{limit:7},operator);
  await api(agentPath,{roles:['writer'],limit:6,paused:false});
  const first={name:'报告组',group:'两地协作',department:'销售',allowedAgents:['main'],autoThrottle:false};
  await api(settings,{...first,expected:initial},other);
  const current=await node();
  assert.equal(current.autoThrottle,true);
  assert.equal(current.localThrottle,false);
  assert.deepEqual(nodeSettings(current),first);
  await conflict(settings,{...initial,name:'old',expected:initial});
  await api(settings,{...first,autoThrottle:true,expected:nodeSettings(current)});
  await conflict(settings,{...first,expected:nodeSettings(current)});
  assert.deepEqual(nodeSettings(await node()),{...first,autoThrottle:true});
  await api(settings,{...first,expected:nodeSettings(await node())},operator,403);
});

test('policy snapshots distinguish an absent group from a new empty rule and scope edits by name',async t=>{
  const {api,other,conflict}=await fixture(t);
  const name='编辑部';
  await api('policies',{name,expected:null});
  await conflict('policies',{name,maxSlots:1,expected:null});
  const initial=(await api('state')).policies[name];
  await api('policies',{name:'*',maxSlots:5,expected:null},other);
  await api('policies',{name,maxSlots:2,expected:initial});
  await conflict('policies',{name,maxSlots:3,expected:initial});
  const global=(await api('state')).policies['*'];
  await api('policies',{name:'*',autoThrottle:true,allowedAgents:['main'],expected:global});
  await conflict('policies',{name:'*',expected:global});
  assert.deepEqual((await api('state')).policies,{
    [name]:{maxSlots:2,autoThrottle:false,allowedAgents:null},
    '*':{maxSlots:null,autoThrottle:true,allowedAgents:['main']}
  });
});

test('capacity edits compare the configured cap even when the effective slots do not change',async t=>{
  const {api,node,operator,conflict}=await fixture(t);
  await api('policies',{name:'*',maxSlots:1});
  const initial=await node();
  assert.equal(initial.cap,null);
  await api(capacity,{limit:6,expected:initial.cap},operator);
  assert.equal((await node()).slots,1);
  await conflict(capacity,{limit:2,expected:initial.cap});
  await api(capacity,{limit:4,expected:6});
  await conflict(capacity,{limit:null,expected:6},operator);
  await conflict(capacity,{limit:null,expected:'4'});
  assert.equal((await node()).cap,4);
  await api(capacity,{limit:null,expected:4},operator);
  await conflict(capacity,{limit:8,expected:4});
  assert.equal((await node()).cap,null);
});

test('older clients can still submit explicit updates without an expected snapshot',async t=>{
  const {api,node}=await fixture(t);
  for(const limit of [1,3]){
    await api(capacity,{limit});
    await api('policies',{name:'*',maxSlots:limit});
    await api(settings,{group:'team-'+limit});
    await api(agentPath,{limit,paused:false,roles:['role-'+limit]});
  }
  const current=await node();
  assert.equal(current.cap,3);
  assert.equal(current.group,'team-3');
  assert.equal((await api('state')).policies['*'].maxSlots,3);
  assert.deepEqual(agentPolicy(current),{roles:['role-3'],paused:false,limit:3});
});
