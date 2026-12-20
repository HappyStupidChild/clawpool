// Read-only suggestions must match both the scoped preflight and actual claims.
// All registrations, actors, handoffs and quotas below use a loopback controller.
import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {createPoolServer} from '../lib/http.mjs';

const route='dispatch/coverage',start=Date.UTC(2027,0,1,11);
const token=()=>randomBytes(32).toString('base64url');
const target={agent:'brief',byRole:true};
const cap={id:'edit',description:'private-contract',nodes:['east','west'],...target,
  skill:'copy.edit',tag:'office',desktop:true,approval:true};
const sale='销售部',hr='人事部';
const nothing={all:0,lost:0,affected:0,unavailable:0,single:0,multiple:0,ready:0,busy:0,
  quota:0,approval:0,employees:0,applications:0};
const skill={name:'copy.edit',enabled:true,eligible:true};

async function setup(t){
  // Observe the cutoff between maintenance ticks, without expiring jobs on read.
  t.mock.timers.enable({apis:['setInterval']});
  let now=start;
  const admin=token(),workers={east:token(),west:token(),north:token(),waiting:token()};
  const {server,pool,apps}=createPoolServer({admin,workers:{...workers},clock:()=>now,accountingEnv:{},recoveryEnv:{}});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const url='http://127.0.0.1:'+server.address().port+'/api/';
  const secrets=new Set([admin,...Object.values(workers)]);
  async function api(path,body,key=admin,status=200){
    const headers={'Content-Type':'application/json'};
    if(key)headers.authorization='Bearer '+key;
    const r=await fetch(url+path,{method:body===undefined?'GET':'POST',headers,
      body:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(5000)});
    const text=await r.text();
    assert.equal(r.headers.get('cache-control'),'no-store');
    const data=JSON.parse(text);
    assert.equal(r.status,status,path+' '+(data.error||''));
    if(data.token)secrets.add(data.token);
    if(path.startsWith(route)){
      assert.doesNotMatch(text,/private-|fingerprint|hostname|cpuHistory|prompt|lease|requestId|requestKey|description|lastUsedAt/);
      for(const secret of secrets)assert.ok(!text.includes(secret));
    }
    return data;
  }
  const list=(body={},key,status)=>api(route,body,key,status);
  const create=async(id,fields={})=>(await api('users',{role:'employee',id,department:sale,...fields},admin,201)).token;
  const app=async(id,fields={})=>(await api('apps',{id,name:'private-integration',capabilities:[cap],...fields},admin,201)).token;
  const worker=(id,verb,fields={})=>api('worker/'+verb,{id,instance:'private-'+id,...fields},workers[id]);
  const claim=async id=>(await worker(id,'claim')).job;
  const finish=(id,job)=>worker(id,'finish',{jobId:job.id,lease:job.lease,ok:true,output:'private-output'});
  const assign=(id,agent,settings={})=>api('nodes/'+id+'/agents/'+agent,{roles:['brief'],limit:2,paused:false,...settings});
  function beat(id,{agents,roster,skills=[skill],machine,...rest}={}){
    agents??=id==='west'?['writer']:['writer','copy','brief'];
    roster??=agents.map(id=>({id,skills:id==='writer'?skills:[]}));
    return worker(id,'heartbeat',{mock:false,agents,tags:['office'],slots:3,cpu:10,memory:20,running:[],...rest,
      machine:{agents:roster,skills:[skill],gateway:true,ready:true,checkedAt:now,hostname:'private-host',
        fingerprint:createHash('sha256').update(id).digest('hex'),error:'private-logs',...machine}});
  }
  for(const id of ['east','west','north']){
    await beat(id);
    await api('nodes/'+id+'/settings',{department:id==='north'?hr:sale,group:'group-'+id});
    await assign(id,'writer');
    if(id!=='west')await assign(id,'copy');
  }
  const noChange=async fn=>{
    const changes=()=>pool.sql('SELECT total_changes() n').get().n;
    const before=changes(),meters=Array.from(apps.rates,([id,m])=>[id,{...m}]);
    pool.db.exec('PRAGMA query_only=ON');
    try{
      await fn();
      assert.equal(changes(),before);
      assert.deepEqual(Array.from(apps.rates),meters);
    }finally{pool.db.exec('PRAGMA query_only=OFF');}
  };
  return {admin,api,workers,apps,pool,advance:ms=>{now+=ms;},app,create,list,claim,finish,beat,assign,noChange};
}

function summary(options,exclude=[]){
  const match=options.filter(o=>o.availability!=='unavailable'&&!exclude.includes(o.id));
  const ready=match.filter(o=>o.availability==='ready').length;
  return {eligible:match.length,ready,busy:match.length-ready,freeSlots:match.reduce((n,o)=>n+o.freeSlots,0),
    only:match.length===1?match[0].id:'',availability:ready?'ready':match.length?'busy':'unavailable'};
}

// Assess eligible physical devices once, regardless of how many of their
// agents could take this job. A busy device can still provide redundancy.
async function compare(api,{items,exclude}){
  for(const row of items){
    const {kind,owner,capability,agent,byRole}=row;
    const scope=kind==='employee'?{employeeId:owner,agent,byRole}:{appId:owner,capability};
    const live=await api('dispatch/preview',scope);
    assert.deepEqual(row.limits,live.scope.limits??null);
    assert.equal(row.approval,live.scope.approval??false);
    for(const [result,removed] of [[row.current,[]],[row.after,exclude]]){
      const {reason,action,...actual}=result;
      assert.deepEqual(actual,summary(live.options,removed));
      assert.ok(typeof reason==='string' && reason.length);
      assert.equal(typeof action,'string');
      if(actual.availability!=='ready')assert.ok(action.length);
    }
    assert.equal(row.lost,row.current.eligible>0 && !row.after.eligible);
    assert.equal(row.affected,row.current.eligible>row.after.eligible);
    if(!exclude.length)assert.deepEqual(row.current,row.after);
  }
}

test('coverage is admin-only and private, independent of prior jobs, desktop approval and application usage',async t=>{
  const {api,app,admin,workers,list,create,pool,noChange}=await setup(t);
  assert.deepEqual(await list(),{now:start,demo:false,exclude:[],page:1,pageSize:20,total:0,counts:nothing,items:[]});
  const admin2=await create('lead',{role:'admin'});
  const operator=await create('ops',{role:'operator'}),viewer=await create('view',{role:'viewer'});
  // App and employee IDs are independent namespaces, as are role and agent IDs.
  const employee=await create('Sales',{agents:['brief','brief'],roles:['brief','brief']});
  const key=await app('Sales');
  for(const secret of [null,workers.east,key])await list({},secret,401);
  for(const secret of [operator,viewer,employee])await list({exclude:['east']},secret,403);
  await noChange(async()=>{
    const page=await list();
    assert.deepEqual(await list({},admin2),page);
    assert.equal(page.total,3);
    assert.deepEqual(page.counts,{...nothing,all:3,employees:1,applications:1,ready:3,multiple:2,single:1,approval:1});
    const {current,after,...employeeFields}=page.items[0];
    assert.deepEqual(employeeFields,{kind:'employee',owner:'Sales',department:sale,capability:'',agent:'brief',byRole:false,
      tag:'',skill:'',desktop:false,approval:false,limits:null,quota:false,lost:false,affected:false});
    assert.equal(current.only,'east');
    assert.equal(after.freeSlots,3);
    const application=page.items.find(r=>r.kind==='application');
    const {current:base,after:remaining,...fields}=application;
    assert.deepEqual(fields,{kind:'application',owner:'Sales',department:'',capability:'edit',agent:'brief',byRole:true,
      tag:'office',skill:'copy.edit',desktop:true,approval:true,limits:{today:0,active:0,dailyLimit:100,maxActive:5},
      quota:false,lost:false,affected:false});
    assert.equal(base.freeSlots,2);
    assert.deepEqual(base,remaining);
    await compare(api,page);
    assert.equal(pool.sql('SELECT count(*) n FROM jobs').get().n,0);
    assert.equal(pool.sql('SELECT lastUsedAt FROM apps').get().lastUsedAt,null);
  });
  await api('users/lead/revoke',{});
  await list({},admin2,401);
  await list({},admin);
});

test('strict filters, request bounds and stale exclusions do not silently widen a report',async t=>{
  const {api,admin,list,pool}=await setup(t);
  const ids=Array.from({length:51},(_,i)=>'node-'+i);
  await api(route,undefined,admin,405);
  await api(route+'?kind=employee',{},admin,400);
  await list({q:'x'.repeat(32768)},admin,413);
  for(const input of [null,[],true,{kind:'app'},{filter:'all'},{target:'roles'},{q:null},{q:42},{q:'text\n'},
    {q:'\udc00'},{q:'z'.repeat(121)},{q:admin},{q:'cp_'+'o'.repeat(43)},{owner:'a b'},{owner:['Joe']},
    {owner:'a'.repeat(65)},{page:1e6+1},{page:'1'},{page:0},{page:1.2},{exclude:'east'},{exclude:ids},
    {exclude:['east','east']},{exclude:[null]},{exclude:['east west']},{exclude:['']},{exclude:[12]},
    {nodes:['east']},{employeeId:'Joe'},{appId:'Sales'},{department:sale},{prompt:'private-input'},
    {approval:true},{byRole:true},{filter:'constructor'},{kind:['employee']},{target:false}])
    await list(input,admin,400);
  for(const exclude of [['East'],['north','missing']])await list({exclude},admin,409);
  for(const id of ids)pool.enabled.add(id);
  const selected=ids.slice(0,50);
  const page=await list({exclude:selected,q:'a'.repeat(120),page:1e6});
  assert.equal(page.exclude.length,50);
  assert.deepEqual(new Set(page.exclude),new Set(selected));
  assert.deepEqual(page.items,[]);
  pool.enabled.delete(selected[49]);
  await list({exclude:selected},admin,409);
});

test('identical role and agent IDs respect department boundaries and multiple agents sharing a single Mac',async t=>{
  const {list,create,app,api,claim,finish,noChange}=await setup(t);
  const staff=await create('Sales',{roles:['brief','missing'],agents:['brief']});
  await create('Sales2',{department:hr,roles:['brief'],agents:['brief']});
  await create('Future',{department:'新部门',roles:['brief']});
  await app('Sales',{capabilities:[{...cap,nodes:['west','north']}]});
  await noChange(async()=>{
    const before=await list();
    assert.deepEqual(before.counts,{...nothing,all:7,employees:3,applications:1,ready:5,
      unavailable:2,single:3,multiple:2,approval:1});
    const own=await list({owner:'Sales',kind:'employee',target:'role',q:'BRIEF'});
    assert.equal(own.total,1);
    assert.equal(own.items[0].current.eligible,2);
    assert.equal(own.items[0].current.freeSlots,5); // 3 shared on east, 2 on west
    for(const exclude of [[],['east'],['north'],['west','east'],['east','west','north','waiting']])
      await compare(api,await list({exclude}));
    const exclude=['east','west'];
    const scoped=await list({exclude});
    assert.deepEqual(scoped.counts,{...nothing,all:7,employees:3,applications:1,ready:3,
      lost:2,affected:3,unavailable:4,single:3,approval:1});
    assert.deepEqual(scoped.items.map(r=>[r.lost,r.after.availability]),[
      [true,'unavailable'],[true,'unavailable'],[false,'unavailable'],[false,'unavailable'],
      [false,'ready'],[false,'ready'],[false,'ready']
    ]);
    assert.ok(scoped.items.slice(0,2).every(r=>r.kind==='employee'&&r.owner==='Sales'&&r.agent==='brief'));
    assert.ok(scoped.items.slice(-3).every(r=>r.after.only==='north'));
    for(const filter of ['lost','affected','unavailable','single','multiple','ready','busy','quota','approval']){
      const out=await list({exclude,filter});
      assert.deepEqual(out.counts,scoped.counts);
      assert.equal(out.total,scoped.counts[filter]);
      assert.equal(out.items.length,out.total);
    }
    assert.deepEqual(await list(),before);
  });
  // The simulation does not actually pause either node. An employee can
  // submit immediately and the scheduler enforces the inspected department.
  for(const byRole of [false,true]){
    const {id}=await api('jobs',{agent:'brief',byRole,prompt:'private-command'},staff,201);
    assert.equal(await claim('north'),null);
    if(!byRole)assert.equal(await claim('west'),null);
    const node=byRole?'west':'east';
    const taken=await claim(node);
    assert.equal(taken.id,id);
    assert.equal(taken.agent,byRole?'writer':'brief');
    await finish(node,taken);
  }
});

test('a desktop lock on another agent makes a surviving Mac busy, not lost, while quota and approval stay independent',async t=>{
  const {api,app,list,claim,finish,noChange}=await setup(t);
  const key=await app('Desk',{maxActive:1,dailyLimit:1});
  const lock=await api('jobs',{agent:'brief',desktop:true,pin:'east',prompt:'private-command'},undefined,201);
  const active=await claim('east');
  assert.equal(active.id,lock.id);
  const request={capability:'edit',requestId:'private-request',prompt:'private-request-body'};
  const held=await api('v1/jobs',request,key,201);
  assert.equal(held.status,'pending');
  const check=async(today,used)=>{
    const result=await list({filter:'quota',exclude:['west']});
    assert.deepEqual(result.counts,{...nothing,all:1,single:1,applications:1,busy:1,affected:1,approval:1,quota:1});
    await compare(api,result);
    const [row]=result.items;
    assert.deepEqual(row.limits,{today,active:used,dailyLimit:1,maxActive:1});
    assert.equal(row.current.freeSlots,1);
    assert.equal(row.after.only,'east');
    assert.match(row.after.reason,/桌面/);
    assert.equal((await list({exclude:['east'],filter:'affected'})).items[0].after.only,'west');
    assert.equal((await list({exclude:['east','west'],filter:'lost'})).total,1);
  };
  await noChange(()=>check(1,1));
  await api('apps/Desk/jobs/'+held.id+'/approve',{});
  assert.equal(await claim('east'),null);
  assert.equal(await claim('north'),null); // not granted to this application
  const taken=await claim('west');
  assert.equal(taken.id,held.id);
  assert.equal(taken.agent,'writer');
  await noChange(async()=>{
    const full=await list();
    assert.equal(full.items[0].current.eligible,2);
    assert.equal(full.items[0].current.busy,2);
    assert.equal(full.items[0].current.freeSlots,0);
    assert.equal(full.counts.multiple,1);
    assert.equal(full.counts.busy,1);
    await compare(api,full);
  });
  await finish('west',taken);
  await check(1,0);
  await api('v1/jobs',{...request,requestId:'later'},key,429);
  await finish('east',active);
  const free=await list();
  assert.equal(free.items[0].current.freeSlots,2);
  assert.equal(free.items[0].quota,true);
});

test('on-device skill, capacity, global and pool policies, pauses and freshness match accepted Worker claims',async t=>{
  const {list,api,app,assign,beat,claim,advance,finish}=await setup(t);
  const key=await app('Desk',{capabilities:[{...cap,nodes:['east'],approval:false,desktop:false}]});
  const request=await api('v1/jobs',{capability:'edit',requestId:'private-request',prompt:'private-command'},key,201);
  const inspect=async(expected,reason)=>{
    const out=await list();
    await compare(api,out);
    assert.equal(out.items[0].current.availability,expected);
    if(reason)assert.match(out.items[0].current.reason,reason);
    if(expected!=='ready')assert.equal(await claim('east'),null);
    return out.items[0].current;
  };
  await inspect('ready');
  for(const [data,reason] of [
    [{tags:[]},/标签/],
    [{skills:[{...skill,enabled:false}]},/技能/],
    [{skills:[{...skill,eligible:null}]},/技能/],
    [{machine:{ready:false}},/未就绪/],
    [{machine:{gateway:false}},/Gateway/],
    [{delivery:{pending:1,oldestAt:start,blocked:true,expired:0,fault:false}},/回传/],
    [{delivery:{pending:1,oldestAt:start,blocked:false,expired:0,fault:true}},/回传/],
    [{machine:{power:{pendingPower:'power.shutdown'}}},/维护/]
  ]){
    await beat('east',data);
    await inspect('unavailable',reason);
  }
  await beat('east',{machine:{checkedAt:start-89_999}});
  await inspect('ready');
  advance(1);
  await inspect('unavailable',/过期/);
  await beat('east');
  advance(20_000);
  await inspect('ready');
  advance(1);
  await inspect('unavailable',/离线/);
  await beat('east');
  await api('nodes/east/pause',{});
  await inspect('unavailable',/暂停/);
  await api('nodes/east/resume',{});
  await assign('east','copy',{roles:[]});
  await assign('east','writer',{paused:true});
  await inspect('unavailable',/暂停/);
  await assign('east','writer',{limit:1});
  for(const name of ['*','group-east']){
    await api('policies',{name,allowedAgents:['brief']});
    await inspect('unavailable',name==='*'?/全局/:/资源池/);
    await api('policies',{name});
  }
  const {ids:[probe]}=await api('commands',{kind:'probe',nodes:['east']},undefined,201);
  await inspect('unavailable',/维护/);
  await api('commands/'+probe+'/cancel',{expectedStatus:'queued'});
  const ready=await inspect('ready');
  assert.equal(ready.freeSlots,1);
  const taken=await claim('east');
  assert.equal(taken.id,request.id);
  const queued=await api('v1/jobs',{capability:'edit',requestId:'another',prompt:'private-command'},key,201);
  await inspect('busy',/并发/);
  await finish('east',taken);
  await inspect('ready');
  assert.equal((await claim('east')).id,queued.id);
});

test('pending approvals, UTC resets, exact app expiry and key rotation take effect without a write sweep',async t=>{
  const {api,app,list,pool,advance,noChange}=await setup(t);
  const key=await app('Desk',{days:1,maxActive:1,dailyLimit:8});
  const job=await api('v1/jobs',{capability:'edit',requestId:'private-request',prompt:'private-command'},key,201);
  const hour=3_600_000;
  const check=async(active,today)=>{
    const report=await list();
    assert.equal(report.total,1);
    assert.deepEqual(report.items[0].limits,{maxActive:1,dailyLimit:8,active,today});
    assert.equal(report.counts.quota,active);
    assert.equal(report.items[0].quota,active===1);
  };
  await noChange(async()=>{
    advance(hour-1);
    await check(1,1);
    advance(1);
    await check(0,1);
    advance(12*hour);
    await check(0,0);
    advance(11*hour-1);
    await check(0,0);
    advance(1);
    assert.deepEqual((await list()).counts,nothing);
    assert.equal(pool.sql('SELECT status FROM jobs WHERE id=?').get(job.id).status,'pending');
    assert.equal(pool.sql('SELECT secret IS NOT NULL issued FROM apps').get().issued,1);
  });
  await api('apps/Desk/rotate',{days:3});
  await check(0,0);
  await api('apps/Desk/revoke',{});
  assert.deepEqual((await list()).counts,nothing);
});

test('only currently issued targets count after scope edits, app grant changes, deregistration and account revocation',async t=>{
  const {api,app,list,pool,create}=await setup(t);
  await create('Sales',{roles:['brief'],agents:['brief']});
  await app('CRM',{capabilities:[{...cap,id:'publish'}]});
  for(const [q,total] of [['salEs',2],['销售',2],['bRiEf',3],['  COPY.EDIT  ',1],['PuB',1],['FiCe',1],['%',0],['_',0],
    ['private-contract',0],['private-integration',0],['east',0],['   ',3]])
    assert.equal((await list({q})).total,total,q);
  assert.equal((await list({owner:'Sales'})).total,2);
  assert.equal((await list({owner:'sales'})).total,0);
  assert.equal((await list({kind:'application',owner:'CRM',target:'role',q:'BRIEF'})).total,1);
  assert.equal((await list({kind:'application',owner:'crm'})).total,0);
  const before=await list();
  const scope={agents:['writer'],roles:[],revision:1};
  const change={revision:0,dailyLimit:10,maxActive:2,
    capabilities:[{...cap,id:'process',nodes:['north'],approval:false,desktop:false}]};
  const scoped=await api('users/Sales/scope/preview',scope);
  const grant=await api('apps/CRM/grants/preview',change);
  assert.deepEqual(await list(),before);
  await api('users/Sales/scope',{...scope,confirmation:scoped.confirmation});
  await api('apps/CRM/grants/apply',{...change,confirm:true,confirmId:'CRM',changeId:randomUUID(),confirmation:grant.confirmation});
  const revised=await list();
  assert.deepEqual(revised.counts,{...nothing,all:2,single:1,multiple:1,ready:2,employees:1,applications:1});
  assert.equal((await list({q:'publish'})).total,0);
  assert.equal((await list({target:'agent'})).items[0].agent,'writer');
  const [rule]=(await list({target:'role'})).items;
  assert.equal(rule.capability,'process');
  assert.equal(rule.current.only,'north');
  assert.equal(rule.limits.dailyLimit,10);
  await compare(api,revised);
  // Even if the inventory row remains, a deregistered node cannot cover a grant.
  pool.enabled.delete('north');
  const stale=await list({filter:'unavailable'});
  assert.equal(stale.total,1);
  assert.equal(stale.items[0].owner,'CRM');
  await compare(api,stale);
  await api('users/Sales/revoke',{});
  assert.equal((await list()).counts.employees,0);
  await api('apps/CRM/revoke',{});
  assert.deepEqual((await list()).counts,nothing);
});

test('all pages, including filtered pages, honor stable risk ordering and unfiltered facet counts',async t=>{
  const {list,create,app,noChange}=await setup(t);
  const missing=Array.from({length:39},(_,i)=>'future-'+(39-i));
  await app('Desk');
  await create('Bravo',{agents:['brief','writer',...missing]});
  await create('Alpha',{agents:['brief','writer'],roles:['brief']});
  await noChange(async()=>{
    const read=async(page,filter='')=>list({exclude:['east'],filter,page});
    const a=await read(1),b=await read(2),c=await read(3),d=await read(4);
    const counts={...nothing,all:45,employees:2,applications:1,lost:2,unavailable:41,
      affected:6,single:4,ready:4,approval:1};
    for(const [i,page] of [a,b,c,d].entries()){
      assert.equal(page.page,i+1);
      assert.equal(page.total,45);
      assert.equal(page.items.length,[20,20,5,0][i]);
      assert.deepEqual(page.counts,counts);
    }
    assert.deepEqual(await read(2),b);
    const rows=[...a.items,...b.items,...c.items];
    assert.deepEqual(rows.slice(0,2).map(r=>r.owner),['Alpha','Bravo']);
    assert.deepEqual(rows.slice(2,41).map(r=>r.agent),missing);
    assert.deepEqual(rows.slice(-4).map(r=>[r.owner,r.agent]),[
      ['Alpha','writer'],['Alpha','brief'],['Bravo','writer'],['Desk','brief']
    ]);
    for(const [filter,n] of [['unavailable',41],['lost',2],['single',4],['approval',1],['affected',6]]){
      const pages=await Promise.all([1,2,3].map(page=>read(page,filter)));
      for(const page of pages){
        assert.equal(page.total,n);
        assert.deepEqual(page.counts,counts);
      }
      const expected=rows.filter(r=>filter==='single'?r.after.eligible===1:
        filter==='unavailable'?!r.after.eligible:r[filter]);
      assert.deepEqual(pages.flatMap(p=>p.items),expected);
    }
  });
});

test('sharing a route never shares application identities, approvals or usage counters',async t=>{
  const {api,app,list,noChange}=await setup(t);
  const first=await app('First',{maxActive:1,dailyLimit:1});
  await app('Second',{capabilities:[{...cap,id:'revise',approval:false,desktop:false}],maxActive:3,dailyLimit:9});
  await app('Third',{capabilities:[{...cap,id:'review'}],maxActive:4,dailyLimit:12});
  await api('v1/jobs',{capability:'edit',requestId:'private-request',prompt:'private-command'},first,201);
  await noChange(async()=>{
    const result=await list({exclude:['east']});
    await compare(api,result);
    assert.deepEqual(result.items.map(r=>[r.owner,r.capability,r.approval,r.quota,r.limits.today,r.limits.dailyLimit]),[
      ['First','edit',true,true,1,1],['Second','revise',false,false,0,9],['Third','review',true,false,0,12]
    ]);
    assert.equal(result.counts.quota,1);
    assert.equal(result.counts.approval,2);
  });
});
