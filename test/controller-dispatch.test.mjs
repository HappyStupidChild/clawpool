import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {randomBytes} from 'node:crypto';
import {createPoolServer} from '../lib/http.mjs';
import {master} from '../lib/access.mjs';

const key=()=>randomBytes(32).toString('hex');
const capacity='nodes/mini/capacity',settings='nodes/mini/settings';
const legacy={machine:{slotCeiling:undefined,followAgents:undefined}};

async function setup(t){
  const now=Date.UTC(2026,10,1),admin=key(),worker=key(),fingerprint=key();
  const {server,pool}=createPoolServer({admin,workers:{mini:worker},file:':memory:',clock:()=>now,accountingEnv:{},recoveryEnv:{}});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(done=>server.close(done)));
  const operator=pool.access.issue({id:'ops',role:'operator'},master).token;
  const viewer=pool.access.issue({id:'view',role:'viewer'},master).token;
  async function api(path,body,token=admin,status=200){
    const res=await fetch('http://127.0.0.1:'+server.address().port+'/api/'+path,{
      method:body===undefined?'GET':'POST',redirect:'error',
      headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify(body)
    });
    const data=await res.json();
    assert.equal(res.status,status,path+' '+(data.error||''));
    return data;
  }
  const identity={id:'mini',instance:'demo'};
  const beat=({machine,...other}={},status=200)=>api('worker/heartbeat',{
    ...identity,agents:['main'],tags:[],slots:2,running:[],mock:false,cpu:1,memory:3,...other,
    machine:{ready:true,gateway:true,managed:false,fingerprint,checkedAt:now,
      agents:[{id:'main'},{id:'qc'},{id:'private'}],skills:[],slotCeiling:2,followAgents:false,...machine}
  },worker,status);
  const node=async token=>(await api('state',undefined,token)).nodes[0];
  const claim=async()=>(await api('worker/claim',identity,worker)).job;
  const submit=async(agent='main')=>(await api('jobs',{agent,pin:'mini',prompt:'test'},admin,201)).id;
  return {api,node,beat,claim,submit,operator,viewer};
}

test('only an administrator can stage capacity, and only local Worker grants allow new agents to run',async t=>{
  const {api,node,beat,claim,submit,operator,viewer}=await setup(t);
  assert.deepEqual(await beat(),{ok:true,dispatchLimit:2});
  assert.equal((await node(operator)).slotCeiling,2);
  assert.equal((await node()).machine.followAgents,false);
  assert.equal((await node(viewer)).slotCeiling,undefined);
  assert.equal((await node(viewer)).machine.followAgents,undefined);
  await api(capacity,{limit:6},undefined,400);
  await api(capacity,{limit:6,defer:true},operator,403);
  await api(capacity,{limit:2,defer:true},operator,403);
  await api(capacity,{limit:1},viewer,403);
  await api(capacity,{limit:6,defer:'true'},undefined,400);
  for(const limit of [0,65,2.5,'6'])await api(capacity,{limit,defer:true},undefined,400);
  assert.equal((await node()).cap,null);
  await api(capacity,{limit:6,expected:null,defer:true});
  await api(capacity,{limit:1,expected:null},operator,409);
  await api(settings,{allowedAgents:['main','qc','qc','future']});
  const dispatchRequest={slots:6,agents:['qc']};
  assert.deepEqual(await beat({machine:{followAgents:true}}),{ok:true,dispatchLimit:2,dispatchRequest});
  const pending=await node();
  assert.deepEqual([pending.localSlots,pending.slots,pending.cap],[2,2,6]);
  assert.deepEqual(pending.agents,['main']);
  assert.equal(pending.machine.followAgents,true);
  const qc=pending.machine.agents.find(a=>a.id==='qc');
  assert.match(qc.dispatch.reason,/Worker 未授权/);
  assert.match(qc.dispatch.action,/已保存/);
  const job=await submit('qc');
  assert.equal(await claim(),null);
  assert.deepEqual(await beat({machine:{slotCeiling:4}}),{ok:true,dispatchLimit:4,dispatchRequest});
  assert.equal((await node()).slots,4);
  assert.equal(await claim(),null);
  assert.deepEqual(await beat({agents:['main','qc'],machine:{slotCeiling:8}}),{ok:true,dispatchLimit:6});
  assert.equal((await node()).slots,6);
  assert.equal((await claim()).id,job);
  assert.deepEqual(await beat(legacy),{ok:true});
  const downgraded=await node();
  assert.deepEqual([downgraded.slotCeiling,downgraded.slots,downgraded.cap],[undefined,2,6]);
  assert.deepEqual(downgraded.agents,['main']);
  assert.equal(downgraded.machine.followAgents,undefined);
  await api(capacity,{limit:3,expected:6},operator,400);
  await submit('qc');
  assert.equal(await claim(),null);
});

test('effective capacity and real claims share per-agent, group, fleet and load limits',async t=>{
  const {api,node,beat,claim,submit,operator}=await setup(t);
  const approved={agents:['main','qc'],machine:{slotCeiling:8}};
  assert.deepEqual(await beat(approved),{ok:true,dispatchLimit:2});
  assert.equal((await node()).slots,2);
  await api(capacity,{limit:7,expected:null},operator);
  assert.equal((await node()).slots,7);
  await api('policies',{name:'*',maxSlots:6});
  assert.equal((await node()).slots,6);
  await api('policies',{name:'ops',maxSlots:4,autoThrottle:true});
  await api(settings,{group:'ops'});
  await api('nodes/mini/agents/qc',{paused:false,limit:1,roles:[]});
  assert.equal((await node()).slots,4);
  assert.deepEqual(await beat({...approved,cpu:93}),{ok:true,dispatchLimit:7});
  assert.equal((await node()).slots,2);
  const first=await submit('qc');
  await submit('qc');
  assert.equal((await claim()).id,first);
  assert.equal(await claim(),null);
  for(let i=0;i<5;i++)await submit();
  assert.equal((await claim()).agent,'main');
  assert.equal(await claim(),null);
  assert.equal((await node()).freeSlots,0);
  await beat(approved);
  assert.equal((await node()).freeSlots,2);
  assert.equal((await claim()).agent,'main');
  assert.equal((await claim()).agent,'main');
  assert.equal(await claim(),null);
  await api(capacity,{limit:null,expected:7},operator);
  assert.deepEqual(await beat(approved),{ok:true,dispatchLimit:2});
  const reset=await node();
  assert.deepEqual([reset.slots,reset.freeSlots,reset.active],[2,0,4]);
  assert.equal(await claim(),null);
});

test('invalid grants do not replace the last good heartbeat, and cleared requests disappear',async t=>{
  const {api,node,beat}=await setup(t);
  assert.deepEqual(await beat(legacy),{ok:true});
  await api(capacity,{limit:64,defer:true});
  await api(settings,{allowedAgents:['main','qc']});
  assert.deepEqual(await beat(legacy),{ok:true});
  assert.equal((await node()).slots,2);
  assert.deepEqual(await beat({machine:{slotCeiling:64}}),{ok:true,dispatchLimit:64,dispatchRequest:{slots:null,agents:['qc']}});
  for(const slotCeiling of [1,65,null,'4',2.5])await beat({machine:{slotCeiling},agents:['qc']},400);
  for(const followAgents of [0,'true',null])await beat({machine:{followAgents}},400);
  const last=await node();
  assert.deepEqual([last.slotCeiling,last.slots,last.reportedAgents],[64,64,['main']]);
  await api(settings,{allowedAgents:null});
  assert.deepEqual(await beat(),{ok:true,dispatchLimit:2,dispatchRequest:{slots:64,agents:[]}});
  await api(capacity,{limit:null,expected:64});
  assert.deepEqual(await beat(),{ok:true,dispatchLimit:2});
});
