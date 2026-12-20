// Loopback only. Every agent has two roles and shares its Mac's concurrency limit.
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createHash,randomBytes} from 'node:crypto';
import {master} from '../lib/access.mjs';
import {createPoolServer} from '../lib/http.mjs';

const key=()=>randomBytes(32).toString('base64url');
const admin=key(),workers=Object.fromEntries(Array.from({length:30},(_,i)=>['mini-'+i,key()]));
const nodes=Object.keys(workers).sort(),agents=Array.from({length:20},(_,i)=>'writer-'+i).sort();
const now=Date.parse('2027-01-05T08:00:00Z');
const {pool,fleet,server}=createPoolServer({admin,workers,clock:()=>now,file:':memory:',accountingEnv:{},recoveryEnv:{}});
try{
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const url='http://127.0.0.1:'+server.address().port+'/api/';
  const post=async(path,body)=>{
    const r=await fetch(url+path,{headers:{Authorization:'Bearer '+admin,'Content-Type':'application/json'},
      method:'POST',body:JSON.stringify(body),signal:AbortSignal.timeout(10000),redirect:'error'});
    assert.ok(r.ok,path+' '+r.status);
    return r.json();
  };
  const list=body=>post('agents/directory',body);
  for(const [index,id] of nodes.entries()){
    fleet.heartbeat({id,instance:id,mock:false,tags:[],slots:5,cpu:10,memory:20,running:[],agents,
      machine:{gateway:true,ready:true,fingerprint:createHash('sha256').update(id).digest('hex'),checkedAt:now,
        agents:agents.map(id=>({id,skills:[{name:'writing',enabled:true,eligible:true}]})),skills:[]}});
    fleet.settings(id,{department:'team-'+index%3});
    for(const agent of agents)fleet.agentSettings(id,agent,{paused:false,limit:1,roles:['brief','local-'+id]},master.id);
  }
  const expected=nodes.flatMap(id=>agents.map(a=>id+'/'+a));
  const actual=[];
  for(let page=1;page<=24;page++){
    const result=await list({page,skill:'writing'});
    assert.deepEqual(result.summary,{agents:600,nodes:30,ready:600,busy:0,unavailable:0,freeSlots:150,
      active:0,roles:31,none:0,single:30,multi:1});
    assert.equal(result.items.length,25);
    actual.push(...result.items.map(a=>a.node+'/'+a.agent));
  }
  assert.deepEqual(actual,expected);
  const check=async(desktop,expected)=>{
    const options={view:'roles',desktop};
    const all=await list(options);
    assert.equal(all.summary.freeSlots,expected);
    assert.equal(all.summary.agents,600);
    const rows=[...all.items,...(await list({...options,page:2})).items];
    assert.deepEqual(rows.map(r=>r.role),[...nodes.map(n=>'local-'+n),'brief']);
    const role=rows.at(-1);
    const {summary}=await post('dispatch/preview',{agent:'brief',byRole:true,desktop});
    assert.equal(role.freeSlots,expected);
    assert.equal(role.freeSlots,summary.freeSlots);
    assert.equal(role.readyNodes,summary.ready);
    assert.equal(role.eligibleNodes,30);
    assert.equal(role.nodes,30);
  };
  const checkMembers=async(free,busy)=>{
    const response=await fetch(url+'state',{headers:{Authorization:'Bearer '+admin},redirect:'error'});
    assert.equal(response.status,200);
    const state=await response.json(),pairs=state.nodes.flatMap(n=>n.machine.agents);
    assert.equal(pairs.length,600);
    assert.equal(state.nodes.reduce((sum,n)=>sum+n.freeSlots,0),free);
    assert.equal(pairs.filter(a=>a.dispatch.availability==='busy').length,busy);
    for(const n of state.nodes){
      for(const a of n.machine.agents){
        const blocked=n.active>=n.slots||a.active>=a.policy.limit;
        assert.equal(a.dispatch.freeSlots,blocked?0:1);
        assert.equal(a.dispatch.availability,blocked?'busy':'ready');
      }
    }
  };
  await checkMembers(150,0);
  await check(false,150);
  await check(true,30);
  assert.equal((await list({department:'team-1'})).summary.freeSlots,50);
  for(const pin of nodes){
    await post('jobs',{agent:'brief',byRole:true,desktop:true,pin,prompt:'fixture'});
    assert.equal(pool.claim(pin).job.agent,agents[0]);
  }
  await checkMembers(120,30);
  await check(false,120);
  await check(true,0);
  for(const id of nodes.slice(0,10))pool.capacity(id,1);
  await checkMembers(80,220);
  console.log('PASS 600 per-Mac member states and shared capacity before claims, during execution and after changing 10 caps');
  await check(false,80);
  const active=await list({view:'roles',status:'single'});
  assert.deepEqual([active.total,active.summary.active,active.summary.busy,active.summary.freeSlots],[30,30,220,80]);
  console.log('PASS directory 30 Macs × 20 agents across 24 pages, 31 overlapping roles, 150 shared positions, 30 desktop locks and live cap changes agree with dispatch');
}finally{
  server.close();
  await once(server,'close');
}
