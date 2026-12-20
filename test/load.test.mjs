// Validate elapsed occupancy independently of live CPU usage and task counts.
// Fixtures use an isolated controller, local workers and synthetic timestamps.
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {Pool} from '../lib/pool.mjs';
import {executionLoad} from '../lib/load.mjs';
import {createPoolServer} from '../lib/http.mjs';

const path='executions/load',hour=3_600_000,day=24*hour,now=Date.UTC(2027,1,20,11,17,37,543);
const key=()=>randomBytes(32).toString('base64url');
const empty={nodes:0,attempts:0,active:0,busyMs:0,workMs:0,peak:0,uncertain:0};
const row=(node,patch={})=>({node,agent:null,name:'',registered:true,online:false,
  attempts:0,active:0,uncertain:0,busyMs:0,workMs:0,peak:0,lastAt:null,...patch});
const byId=(a,b)=>a===b?0:a<b?-1:1;
const identity=r=>r.node+'/'+r.agent;

function history(t,ids=[]){
  const p=new Pool({file:':memory:',enabled:new Set(ids),clock:()=>now});
  t.after(()=>p.close());
  const insert=p.sql(`INSERT INTO job_attempts(jobId,attempt,node,agent,startedAt,endedAt,outcome)
    VALUES(?,?,?,?,?,?,?)`);
  let seq=0;
  function add(node,agent,start,end,outcome=end===null?'running':'succeeded',job='private-job-'+(++seq),attempt=1){
    insert.run(job,attempt,node,agent,start,end,outcome);
  }
  return {p,add,load:body=>executionLoad(p,body)};
}

async function fixture(t,demo=false){
  t.mock.timers.enable({apis:['setInterval']});
  const admin=key(),workers={mini:key(),standby:key()};
  const secrets=new Set([admin,...Object.values(workers)]);
  let at=now;
  const {pool,server}=createPoolServer({file:':memory:',admin,workers:{...workers},clock:()=>at,demo,
    accountingEnv:{},recoveryEnv:{}});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const base='http://127.0.0.1:'+server.address().port+'/api/';
  async function api(route,body,token=admin,status=200){
    const headers={'Content-Type':'application/json'};
    if(token)headers.Authorization='Bearer '+token;
    const r=await fetch(base+route,{method:body===undefined?'GET':'POST',body:JSON.stringify(body),
      headers,redirect:'error',signal:AbortSignal.timeout(5000)});
    const text=await r.text();
    assert.equal(r.headers.get('cache-control'),'no-store');
    assert.equal(r.status,status,route+' expected '+status+' got '+r.status);
    if(route.startsWith(path)){
      assert.doesNotMatch(text,/private-|hostname|fingerprint|lease|prompt|output|requestKey|requestId|usage|jobId|cp_/);
      for(const secret of secrets)assert.ok(!text.includes(secret));
    }
    const value=JSON.parse(text);
    if(value.token)secrets.add(value.token);
    return value;
  }
  const load=(body={},token,status)=>api(path,body,token,status);
  const member=async role=>(await api('users',{role,id:'private-'+role,department:'private-dept',agents:['writer']},admin,201)).token;
  const worker=(verb,body={})=>api('worker/'+verb,{id:'mini',instance:'private-instance',...body},workers.mini);
  const beat=(agents=['writer','review'],roster=agents)=>worker('heartbeat',{mock:false,slots:4,cpu:9,memory:12,
    agents,tags:['private-tag'],running:[],machine:{agents:roster.map(id=>({id})),fingerprint:'f'.repeat(64),
      hostname:'private-host',ready:true,gateway:true,checkedAt:at,skills:[],model:'private-model'}});
  const policy=(id,paused=false)=>api('nodes/mini/agents/'+id,{roles:['private-role'],limit:2,paused});
  const submit=async(patch={})=>{
    const {id}=await api('jobs',{agent:'writer',pin:'mini',prompt:'private-prompt',...patch},admin,201);
    secrets.add(id);
    return id;
  };
  const claim=async id=>{
    const {job}=await worker('claim');
    assert.equal(job?.id,id);
    secrets.add(job.lease);
    return job;
  };
  const finish=(job,result={ok:true})=>worker('finish',{jobId:job.id,lease:job.lease,output:'private-output',...result});
  return {pool,api,load,admin,workers,member,beat,policy,submit,claim,finish,advance:ms=>{at+=ms;}};
}

async function readOnly(pool,fn){
  const writes=()=>pool.sql('SELECT total_changes() n').get().n;
  const before=writes();
  pool.db.exec('PRAGMA query_only=ON');
  try{await fn();assert.equal(writes(),before);}
  finally{pool.db.exec('PRAGMA query_only=OFF');}
}

test('clip straddling intervals, union overlapping hosts and count exact-time handoffs without fictitious peaks',t=>{
  const {add,load}=history(t,['A','B']);
  const begin=now-day;
  add('A','old',begin-100,begin);
  add('A','writer',begin-50,begin+10);
  add('A','review',begin,begin+20,'uncertain');
  add('B','writer',begin+10,begin+30,'failed');
  add('A','writer',begin+15,begin+25);
  add('B','peer',begin+hour-1,begin+hour+2);
  add('A','review',begin+hour+2,begin+hour+2,'uncertain');
  add('B','peer',now-20,null);
  add('A','writer',now,null);
  add('A','future',now+1,now+10);
  const data=load();
  const series=Array.from({length:24},(_,i)=>({from:begin+i*hour,until:begin+(i+1)*hour,
    peak:0,workMs:0,attempts:0}));
  Object.assign(series[0],{peak:3,workMs:61,attempts:4});
  Object.assign(series[1],{peak:1,workMs:2,attempts:1});
  Object.assign(series[23],{peak:1,workMs:20,attempts:2});
  assert.deepEqual(data,{now,from:begin,period:'24h',view:'nodes',page:1,pageSize:20,total:2,
    counts:{all:2,used:2,unused:0,history:0},series,
    summary:{nodes:2,attempts:8,active:2,busyMs:53,workMs:83,peak:3,uncertain:2},
    items:[
      row('B',{attempts:3,active:1,busyMs:43,workMs:43,peak:1,lastAt:now-20}),
      row('A',{attempts:5,active:1,busyMs:25,workMs:40,peak:2,uncertain:2,lastAt:now})
    ]});
  const filtered=load({node:'A',view:'agents',filter:'history',q:'REVIEW'});
  assert.deepEqual(filtered.summary,{...empty,nodes:1,attempts:2,busyMs:20,workMs:20,peak:1,uncertain:2});
  assert.deepEqual(filtered.items,[row('A',{agent:'review',registered:false,attempts:2,busyMs:20,workMs:20,
    peak:1,uncertain:2,lastAt:begin+hour+2})]);
  assert.equal(filtered.series[1].attempts,1);
  assert.equal(filtered.series[1].peak,0);
  assert.equal(filtered.series[1].workMs,0);
});

test('rolling windows use the exact query clock, count each intersecting claim and attribute new starts to one bucket',t=>{
  for(const [period,width,n] of [['24h',day,24],['7d',7*day,28],['30d',30*day,30]]){
    const {load,add}=history(t,['anchor','edge']);
    const from=now-width,step=width/n;
    add('anchor','older',from-1,now);
    add('edge','early',from-1,from);
    for(let i=0;i<n;i++)add('edge','boundary',from+i*step,from+(i+1)*step);
    add('edge','instant',now,now);
    const r=load({period});
    assert.equal(r.from,from);
    assert.equal(r.period,period);
    assert.equal(r.items[0].lastAt,from-1);
    assert.equal(r.items[1].lastAt,now);
    assert.deepEqual(r.summary,{...empty,nodes:2,attempts:n+2,workMs:width*2,busyMs:width,peak:2});
    assert.deepEqual(r.series,Array.from({length:n},(_,i)=>({from:from+step*i,until:from+step*(i+1),
      attempts:i===n-1?2:1,peak:2,workMs:step*2})));
  }
});

test('physical machines and same-name agents remain distinct after membership and roster changes',t=>{
  const {p,add,load}=history(t,['Mini-01','Mini-02','Never']);
  const beat=(id,agents)=>p.heartbeat({id,agents,tags:[],mock:false,slots:4,running:[],memory:1,cpu:2});
  beat('Mini-01',['writer','spare']);beat('Mini-02',['writer']);beat('retired',['writer','other']);
  add('Mini-01','writer',now-40,now-30,'failed','private-retry',1);
  add('Mini-02','writer',now-30,now-20,'succeeded','private-retry',2);
  add('Mini-02','old',now-12,now-10);
  add('retired','writer',now-12,now-10);
  assert.deepEqual(load().counts,{all:4,used:2,unused:1,history:1});
  assert.deepEqual(load({filter:'unused'}).items,[row('Never')]);
  const view='agents';
  const all=load({view});
  assert.deepEqual(all.counts,{all:5,used:2,unused:1,history:2});
  assert.deepEqual(all.summary,{...empty,nodes:3,attempts:4,busyMs:22,workMs:24,peak:2});
  assert.deepEqual(load({view,filter:'used'}).items.map(identity),['Mini-01/writer','Mini-02/writer']);
  const retired=load({view,filter:'history'});
  assert.deepEqual(retired.counts,all.counts);
  assert.deepEqual(retired.summary,{...empty,nodes:2,attempts:2,busyMs:2,workMs:4,peak:2});
  assert.deepEqual(retired.items.map(r=>[r.node,r.agent,r.registered,r.online,r.name]),
    [['Mini-02','old',false,true,''],['retired','writer',false,false,'']]);
  assert.equal(load({q:'writer'}).total,0);
  assert.equal(load({view,q:'  WRITEr '}).total,3);
  assert.equal(load({view,q:'mini-01'}).total,2);
  assert.equal(load({node:'mini-01'}).total,0);
  assert.equal(load({view,node:'Mini-01',q:'writer'}).total,1);
  assert.deepEqual(load({view,q:'%_'}).summary,empty);
  assert.deepEqual(load({node:'retired',view,filter:'unused'}).items,[]);
  assert.equal(load({view,filter:'unused'}).items[0].agent,'spare');
});

test('all four sorts and tied labels are stable across pages with full-filter summary and series',t=>{
  const {load,add}=history(t);
  const rows=[];
  for(let n=0;n<8;n++)for(const agent of ['Z','a','A','a-Z','a-2','a_B']){
    const node='Mac-'+n;
    const i=rows.length,attempts=i%5+1,peak=Math.min(attempts,i%3+1),duration=10+i%4;
    let busyMs=0;
    for(let k=0;k<attempts;k++){
      const begin=now-1000+Math.floor(k/peak)*duration;
      add(node,agent,begin,begin+duration);
      if(k%peak===0)busyMs+=duration;
    }
    rows.push({node,agent,attempts,peak,busyMs});
  }
  const view='agents',base=load({view});
  for(const sort of ['busy','least','peak','attempts']){
    const ordered=rows.slice().sort((a,b)=>{
      const metric=sort==='busy'?b.busyMs-a.busyMs:sort==='least'?a.busyMs-b.busyMs:b[sort]-a[sort];
      return metric||byId(a.node,b.node)||byId(a.agent,b.agent);
    });
    const items=[];
    for(const page of [1,2,3,4]){
      const result=load({view,sort,page});
      assert.equal(result.total,48);
      assert.equal(result.page,page);
      assert.equal(result.items.length,[20,20,8,0][page-1]);
      for(const field of ['summary','counts','series'])assert.deepEqual(result[field],base[field]);
      items.push(...result.items);
    }
    assert.deepEqual(items.map(({node,agent,attempts,peak,busyMs})=>({node,agent,attempts,peak,busyMs})),ordered);
  }
  assert.equal(load({view,q:'_'}).total,8);
  assert.equal(load({view,q:'%'}).total,0);
});

test('live staff endpoint counts actual role members, retired agents and simultaneous leases beyond the 200-job dashboard',async t=>{
  const {pool,api,beat,policy,claim,finish,load,submit,advance}=await fixture(t);
  await beat(['writer','review'],['writer','review','unassigned']);
  await api('nodes/mini/settings',{name:'上海 Sales',department:'private-dept'});
  for(const id of ['writer','review'])await policy(id);
  const role={agent:'private-role',byRole:true};
  const first=await claim(await submit(role));
  advance(1000);
  const second=await claim(await submit(role));
  assert.notEqual(first.agent,second.agent);
  for(let i=0;i<210;i++)pool.create({agent:'writer',prompt:'private-history-'+i,pin:'standby'});
  assert.ok(!pool.history({limit:200}).jobs.some(j=>j.id===first.id||j.id===second.id));
  advance(1000);
  const view='agents';
  const active=await load({view});
  assert.deepEqual(active.counts,{all:3,used:2,unused:1,history:0});
  assert.deepEqual(active.items.map(r=>r.agent),[first.agent,second.agent,'unassigned']);
  assert.deepEqual(active.summary,{nodes:1,attempts:2,active:2,busyMs:2000,workMs:3000,peak:2,uncertain:0});
  assert.equal((await load({view,q:'sALes'})).total,3);
  assert.equal((await load({view,q:'上海'})).total,3);
  assert.equal((await load({view,q:'private-role'})).total,0);
  assert.equal((await load({q:'writer'})).total,0);
  assert.equal((await load({q:'Sales'})).total,1);
  await finish(first,{uncertain:true});
  advance(1000);
  await finish(second);
  await policy(second.agent,true);
  await beat([second.agent],[second.agent,'unassigned']);
  const after=await load({view});
  assert.deepEqual(after.summary,{nodes:1,attempts:2,active:0,busyMs:3000,workMs:4000,peak:2,uncertain:1});
  assert.deepEqual(after.counts,{all:3,used:1,unused:1,history:1});
  assert.deepEqual((await load({view,filter:'history'})).items,[
    row('mini',{agent:first.agent,name:'上海 Sales',registered:false,online:true,attempts:1,uncertain:1,
      peak:1,busyMs:2000,workMs:2000,lastAt:now})]);
  assert.deepEqual((await load({view,filter:'used'})).items.map(r=>r.agent),[second.agent]);
  assert.equal((await load({filter:'unused'})).items[0].node,'standby');
  await readOnly(pool,async()=>{
    const machines=await load({filter:'used'});
    assert.deepEqual(machines.summary,after.summary);
    assert.deepEqual(machines.series,after.series);
  });
});

test('HTTP reads are restricted to staff and return neither job identities nor private execution data',async t=>{
  const {pool,api,admin,workers,member,beat,claim,submit,finish,load,advance}=await fixture(t);
  const operator=await member('operator'),manager=await member('admin');
  const employee=await member('employee'),viewer=await member('viewer');
  await beat();
  const {token:app}=await api('apps',{id:'private-platform',name:'private-label',capabilities:[
    {id:'private-brief',description:'private-use',agent:'writer',nodes:['mini'],approval:false}]},admin,201);
  const job=await claim(await submit());
  advance(250);
  await finish(job,{ok:true,usage:{provider:'private-vendor',model:'private-model',total:10}});
  await readOnly(pool,async()=>{
    const expected=await load();
    assert.deepEqual(expected.items,[row('mini',{online:true,attempts:1,busyMs:250,workMs:250,peak:1,lastAt:now}),row('standby')]);
    for(const token of [operator,manager]){
      assert.deepEqual(await load({},token),expected);
      assert.equal((await load({view:'agents',q:'writer'},token)).total,1);
    }
    for(const token of [null,workers.mini,app,employee,viewer]){
      const denial=await load({},token,token===viewer||token===employee?403:401);
      assert.ok(!Object.hasOwn(denial,'items'));
    }
  });
  await api('users/private-operator/revoke',{});
  await load({},operator,401);
});

test('bad requests and late reads never sweep overdue leases, edit jobs or advance the worker roster',async t=>{
  const {pool,api,admin,beat,claim,load,submit,advance}=await fixture(t);
  await beat();
  const job=await claim(await submit());
  advance(50000);
  await readOnly(pool,async()=>{
    await api(path,undefined,admin,405);
    for(const suffix of ['?page=1','?q=','?q=writer'])await api(path+suffix,{},admin,400);
    for(const body of [null,[],1,'string',{page:0},{page:-1},{page:'1'},{page:1.5},{page:1000001},{pageSize:20},
      {filter:'running'},{filter:'constructor'},{filter:['unused']},{filter:null},{period:'1d'},{period:30},
      {period:'toString'},{period:['7d']},{sort:'time'},{sort:['busy']},{sort:null},{view:'jobs'},{view:['nodes']},
      {node:'bad id'},{node:'node/a'},{node:'A'.repeat(65)},{node:1},{node:null},{agent:'writer'},
      {q:'x'.repeat(121)},{q:'bad\ntext'},{q:'\x7f'},{q:'\ud800'},{q:false}])
      await load(body,admin,400);
    for(const field of ['q','node'])for(const token of [admin,'cp_'+key()]){
      const denied=await load({[field]:'a'+token+'b'},admin,400);
      assert.ok(!JSON.stringify(denied).includes(token));
    }
    await load({q:'x'.repeat(32768)},admin,413);
    assert.equal((await load({node:'x'.repeat(64)})).total,0);
    assert.equal((await load({q:'x'.repeat(120)})).total,0);
    assert.equal((await load({page:1000000})).items.length,0);
    const read=await load({node:'mini'});
    assert.equal(read.items[0].online,false);
    assert.equal(read.items[0].active,1);
    assert.equal(read.items[0].workMs,50000);
    assert.equal(pool.get(job.id).status,'running');
  });
  pool.expire();
  const expired=await load({node:'mini'});
  assert.equal(expired.summary.active,0);
  assert.equal(expired.summary.uncertain,1);
  assert.equal(expired.summary.workMs,50000);
});

test('the isolated demo can use the same read-only view without any enrolled Worker',async t=>{
  const {load,pool}=await fixture(t,true);
  await readOnly(pool,async()=>{
    const page=await load({},null);
    assert.equal(page.total,2);
    assert.deepEqual(page.counts,{all:2,used:0,unused:2,history:0});
    assert.deepEqual(page.summary,{...empty,nodes:2});
    assert.equal((await load({view:'agents'},null)).total,0);
  });
});

test('standalone pools without an enrollment registry fall back to their local Worker roster',t=>{
  const p=new Pool({file:':memory:',clock:()=>now});
  t.after(()=>p.close());
  assert.deepEqual(executionLoad(p).summary,empty);
  p.heartbeat({id:'mini',agents:['writer','review'],tags:[],slots:2,mock:false,cpu:8,memory:20,running:[]});
  const {id}=p.create({agent:'writer',prompt:'private-instruction'});
  assert.equal(p.claim('mini').job.id,id);
  const current=executionLoad(p,{view:'agents',filter:'used'});
  assert.deepEqual(current.counts,{all:2,used:1,unused:1,history:0});
  assert.deepEqual(current.items,[row('mini',{agent:'writer',online:true,attempts:1,active:1,lastAt:now})]);
  assert.equal(executionLoad(p).summary.nodes,1);
});
