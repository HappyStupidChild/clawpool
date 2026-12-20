// Real loopback API, synthetic inventories and Worker leases only.
import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createHash,randomBytes} from 'node:crypto';
import {createPoolServer} from '../lib/http.mjs';

const start=Date.UTC(2027,5,1,12),path='agents/directory';
const token=()=>randomBytes(32).toString('base64url');
const fingerprint=id=>createHash('sha256').update('fixture-'+id).digest('hex');
const skill=(name,enabled=true,eligible=true)=>({name,enabled,eligible});
const agent=(id,skills=[skill('Write')],extra={})=>({id,skills,...extra});
const main={agent:'main'},brief={agent:'Brief',byRole:true};
const empty={agents:0,nodes:0,ready:0,busy:0,unavailable:0,active:0,freeSlots:0,roles:0,none:0,single:0,multi:0};
const identities=page=>page.items.map(a=>a.node+'/'+a.agent);
const roles=page=>page.items.map(item=>item.role);

async function fixture(t,ids=['a','b']){
  let now=start;
  const admin=token(),workers=Object.fromEntries(ids.map(id=>[id,token()]));
  const {pool,server}=createPoolServer({file:':memory:',admin,workers:{...workers},clock:()=>now,accountingEnv:{},recoveryEnv:{}});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const base='http://127.0.0.1:'+server.address().port+'/api/';
  async function api(url,body,key=admin,status=200){
    const headers={'Content-Type':'application/json'};
    if(key)headers.authorization='Bearer '+key;
    const result=await fetch(base+url,{method:body===undefined?'GET':'POST',body:JSON.stringify(body),headers,
      redirect:'error',signal:AbortSignal.timeout(5000)});
    const data=await result.json();
    assert.equal(result.headers.get('cache-control'),'no-store');
    assert.equal(result.status,status,url+' '+(data.error??''));
    return data;
  }
  const member=async role=>(await api('users',{id:'person-'+role,role,department:'sales',agents:['main']},admin,201)).token;
  const list=(body={},key,status)=>api(path,body,key,status);
  const coverage=(body={})=>list({view:'roles',...body});
  const preview=body=>api('dispatch/preview',body);
  const worker=(id,action,body={})=>api('worker/'+action,{id,instance:'fixture-'+id,...body},workers[id]);
  const beat=(id,roster=[agent('main')],{machine,...overrides}={})=>worker(id,'heartbeat',{
    mock:false,cpu:10,memory:20,tags:['online'],slots:4,agents:roster.map(a=>a.id),running:[],
    machine:{fingerprint:fingerprint(id),checkedAt:now,gateway:true,ready:true,managed:true,hostname:'private-host',
      error:'private-log',skills:[skill('device-only')],agents:roster,...machine},...overrides
  });
  const node=(id,action,body={})=>api('nodes/'+id+'/'+action,body);
  const configure=(id,target,roles,limit=null,paused=false)=>node(id,'agents/'+target,{roles,limit,paused});
  const submit=async query=>(await api('jobs',{prompt:'private-instruction',...query},admin,201)).id;
  const claim=async id=>(await worker(id,'claim')).job;
  const finish=(id,job)=>worker(id,'finish',{jobId:job.id,lease:job.lease,ok:true,output:'private-output'});
  const checkRows=async(query={})=>{
    const data=await list(query);
    const nodes=(!query.skill&&!query.desktop)?(await api('state')).nodes:null;
    for(const item of data.items){
      const {options:[n]}=await preview({agent:item.agent,pin:item.node,desktop:!!query.desktop,skill:query.skill||''});
      const [entry]=n.agents;
      assert.equal(entry.id,item.agent);
      for(const field of ['active','limit','freeSlots','availability','reason','action'])
        assert.equal(item[field],entry[field],item.node+'/'+item.agent+' '+field);
      assert.equal(item.slots,n.slots);
      assert.equal(item.nodeActive,n.active);
      if(nodes){
        const member=nodes.find(node=>node.id===item.node).machine.agents.find(a=>a.id===item.agent);
        const {availability,reason,action,freeSlots}=entry;
        assert.deepEqual(member.dispatch,{availability,reason,action,freeSlots});
      }
    }
    return data;
  };
  return {pool,admin,workers,api,member,list,coverage,preview,worker,beat,node,configure,submit,claim,finish,checkRows,
    advance:ms=>{now+=ms;}};
}

test('directory reads require staff, reveal only directory data and do not reclaim an expired lease or write any state',async t=>{
  t.mock.timers.enable({apis:['setInterval']});
  const {pool,admin,workers,api,member,beat,configure,list,submit,claim,finish,advance}=await fixture(t);
  await beat('a');
  await configure('a','main',['Brief']);
  const operator=await member('operator'),viewer=await member('viewer'),employee=await member('employee');
  const {token:app}=await api('apps',{id:'external',name:'private-platform',capabilities:[{
    id:'draft',description:'private-description',nodes:['a'],agent:'main'
  }]},admin,201);
  for(const key of [null,workers.a,app,viewer,employee]){
    const status=key===viewer||key===employee?403:401;
    await list({},key,status);
    await list({view:'roles'},key,status);
  }
  for(const [q,key] of [[admin,admin],[operator,operator],[app,admin]]){
    const denied=await list({q},key,400);
    assert.ok(!JSON.stringify(denied).includes(q));
  }
  assert.equal((await api('state')).apps.find(a=>a.id==='external').lastUsedAt,null);
  await submit(main);
  await finish('a',await claim('a'));
  const id=await submit({...main,pin:'a'});
  const job=await claim('a');
  const queued=await submit({...main,pin:'a'});
  advance(46_000);
  const changes=()=>pool.sql('SELECT total_changes() n').get().n;
  const count=changes();
  pool.db.exec('PRAGMA query_only=ON');
  try{
    const result=await list();
    assert.deepEqual(await list({},operator),result);
    assert.deepEqual(result.summary,{...empty,nodes:1,agents:1,roles:1,none:1,active:1,unavailable:1});
    assert.equal(result.now,start+46_000);
    assert.equal(result.unreportedNodes,1);
    assert.equal(result.items[0].online,false);
    assert.equal(result.items[0].queued,1);
    assert.equal(result.items[0].nodeActive,1);
    const role=await list({view:'roles'},operator);
    assert.deepEqual(role.summary,result.summary);
    assert.deepEqual(await list({view:'roles'}),role);
    const text=JSON.stringify([result,role]);
    for(const secret of [id,queued,job.lease,admin,operator,viewer,employee,app,workers.a,workers.b,fingerprint('a')])
      assert.ok(!text.includes(secret));
    assert.doesNotMatch(text,/private-|fixture-|lease|credential|fingerprint|hostname|requestKey|prompt|output|remoteId|cpuHistory/);
    assert.equal((await list({q:'private-instruction'})).total,0);
    assert.equal((await api('jobs/'+id)).status,'running');
    assert.equal((await api('jobs/'+queued)).status,'queued');
    assert.equal(changes(),count);
  }finally{pool.db.exec('PRAGMA query_only=OFF');}
});

test('unreported counts use only registration, node, department and group, and retiring a dynamic Mac removes its roster',async t=>{
  const {api,admin,worker,workers,node,beat,configure,list,coverage}=await fixture(t,['legacy','waiting']);
  assert.deepEqual(await list(),{now:start,view:'agents',page:1,pageSize:25,total:0,unreportedNodes:2,summary:empty,items:[]});
  await worker('legacy','heartbeat',{agents:['obsolete'],tags:[],slots:2,cpu:10,memory:20,running:[],mock:false});
  await node('legacy','settings',{name:'Legacy Mac',department:'sales',group:'team'});
  const {invitations:[{id,code}]}=await api('invitations',{ids:['dynamic']},admin,201);
  assert.equal((await list()).unreportedNodes,2);
  workers[id]=(await api('enroll',{id,code},null)).token;
  const noMatch={q:'unknown',role:'missing',skill:'not-found',status:'busy',desktop:true};
  assert.equal((await list(noMatch)).unreportedNodes,3);
  assert.equal((await coverage({role:'missing',status:'single',department:'sales'})).unreportedNodes,1);
  assert.equal((await list({node:'legacy',group:'team'})).unreportedNodes,1);
  assert.equal((await list({node:'legacy',department:null})).unreportedNodes,0);
  assert.equal((await list({node:'missing'})).unreportedNodes,0);
  assert.equal((await list({group:null,department:null})).unreportedNodes,2);
  await beat(id,[]);
  assert.equal((await list()).unreportedNodes,2);
  await beat(id);
  await configure(id,'main',['Brief']);
  assert.deepEqual(identities(await list()),['dynamic/main']);
  assert.deepEqual(roles(await coverage()),['Brief']);
  await node(id,'pause');
  assert.equal((await coverage()).summary.none,1);
  await node(id,'revoke');
  assert.deepEqual((await list()).summary,empty);
  assert.equal((await list()).unreportedNodes,2);
  assert.equal((await coverage({node:id})).total,0);
});

test('skill evidence is per agent, deduplicated and filterable beyond five names, with exact labels and ordinary substring search',async t=>{
  const {beat,configure,node,list,coverage,checkRows}=await fixture(t,['MacA','MacB','MacC']);
  const skills=[skill('Zeta'),skill('Zeta'),skill('disabled',false),skill('Alpha'),skill('ambiguous',true,null),
    skill('blocked',true,false),skill('third'),skill('fourth'),skill('fifth'),skill('hidden.Six')];
  const first=agent('Yuri',skills,{model:'vendor/Creative-7',isDefault:true});
  await beat('MacA',[first,agent('Yuri',[skill('second-record')]),agent('Dormant',[])],{agents:['Yuri','Yuri'],machine:{model:'vendor/base'}});
  await beat('MacB',[agent('Yuri',null)]);
  await beat('MacC',[agent('Other',[])]);
  await node('MacA','settings',{name:'上海创意台',department:'Sales',group:'Group-1'});
  await node('MacB','settings',{department:'sales'});
  await configure('MacA','Yuri',['Copy','Review'],2);
  await configure('MacB','Yuri',['Copy']);
  const result=await checkRows();
  assert.deepEqual(identities(result),['MacA/Dormant','MacA/Yuri','MacB/Yuri','MacC/Other']);
  const [inactive,a,b,c]=result.items;
  assert.equal(inactive.availability,'unavailable');
  assert.equal(inactive.model,'vendor/base');
  assert.equal(a.isDefault,true);
  assert.equal(a.model,'vendor/Creative-7');
  assert.deepEqual(a.policy,{roles:['Copy','Review'],limit:2,paused:false});
  assert.deepEqual(a.skills,['Zeta','Alpha','third','fourth','fifth']);
  assert.equal(a.skillCount,6);
  assert.equal(b.skillCount,null);
  assert.equal(c.skillCount,0);
  assert.deepEqual(b.skills,[]);
  assert.equal((await list({skill:'device-only'})).total,0);
  for(const name of ['disabled','blocked','ambiguous','hidden.six','second-record'])
    assert.deepEqual((await list({skill:name})).summary,empty);
  const exact={node:'MacA',department:'Sales',group:'Group-1',role:'Copy',skill:'hidden.Six',status:'ready'};
  const hit=await checkRows(exact);
  assert.deepEqual(hit.items,[a]);
  assert.deepEqual(hit.summary,{...empty,agents:1,nodes:1,roles:1,single:1,ready:1,freeSlots:2});
  for(const patch of [{department:'sales'},{group:'group-1'},{node:'maca'},{role:'copy'},{status:'busy'}])
    assert.equal((await list({...exact,...patch})).total,0);
  assert.deepEqual(identities(await list({department:null})),['MacC/Other']);
  assert.deepEqual(identities(await list({group:null})),['MacB/Yuri','MacC/Other']);
  assert.deepEqual(identities(await list({department:'',group:''})),identities(result));
  for(const q of ['CREATIVE','  revIew ','Six','DISABLED'])assert.deepEqual((await list({q})).items,[a]);
  for(const q of ['创意','MACa','oup-1'])assert.deepEqual((await list({q})).items,[inactive,a]);
  assert.equal((await list({q:'SALEs'})).total,3);
  assert.equal((await list({q:'YuRi'})).total,2);
  for(const q of ['disabled','Creative','上海','Yuri','*','%'])assert.equal((await coverage({q})).total,0);
  assert.deepEqual(roles(await coverage({q:'OpY'})),['Copy']);
  assert.deepEqual(roles(await coverage({role:'Copy',skill:'hidden.Six'})),['Copy']);
  assert.equal((await coverage({role:'Copy',skill:'hidden.Six'})).summary.single,1);
});

test('role coverage counts physical Macs, shares remaining slots across agents and agrees with real Worker claims',async t=>{
  const {beat,configure,coverage,list,node,preview,submit,claim,finish,checkRows}=await fixture(t);
  await beat('a',[agent('X'),agent('Y'),agent('Z')],{slots:3});
  await beat('b',[agent('Other')]);
  await configure('a','X',['Brief','Solo'],1);
  await configure('a','Y',['Brief','Solo'],3);
  await configure('a','Z',['Disabled'],null,true);
  await configure('b','Other',['Brief'],2);
  const first=await checkRows(),byRole=await coverage();
  assert.deepEqual(first.summary,{...empty,agents:4,nodes:2,ready:3,unavailable:1,freeSlots:5,roles:3,none:1,single:1,multi:1});
  assert.deepEqual(byRole.summary,first.summary);
  assert.deepEqual(roles(byRole),['Disabled','Solo','Brief']);
  assert.deepEqual(byRole.items[1],{role:'Solo',agents:2,nodes:1,ready:2,busy:0,unavailable:0,active:0,freeSlots:3,
    eligibleNodes:1,readyNodes:1,coverage:'single'});
  assert.deepEqual((await coverage({status:'none'})).summary,
    {...empty,agents:1,nodes:1,unavailable:1,roles:1,none:1});
  assert.deepEqual((await coverage({status:'single'})).summary,
    {...empty,agents:2,nodes:1,ready:2,freeSlots:3,roles:1,single:1});
  assert.deepEqual((await coverage({q:'bri'})).summary,
    {...empty,agents:3,nodes:2,ready:3,freeSlots:5,roles:1,multi:1});
  assert.equal((await coverage({desktop:true})).summary.freeSlots,2);
  const take=async(query,expected)=>{
    const before=await preview(query);
    const {items:[entry]}=await coverage({role:'Brief',desktop:query.desktop,node:query.pin||''});
    assert.equal(entry.freeSlots,before.summary.freeSlots);
    const candidate=before.options.find(n=>n.preferred);
    assert.equal(candidate.id,expected);
    const id=await submit(query);
    const job=await claim(expected);
    assert.equal(job.id,id);
    assert.equal(job.agent,candidate.candidate);
    return job;
  };
  const active=await take({...brief,desktop:true,pin:'a'},'a');
  assert.equal(active.agent,'X');
  await submit({agent:'X',pin:'a'});
  await submit({...brief,pin:'a',desktop:true});
  assert.equal(await claim('a'),null);
  const current=await checkRows();
  const [x,y]=current.items;
  assert.equal(x.active,1);
  assert.equal(x.queued,1);
  assert.equal(x.availability,'busy');
  assert.equal(y.queued,0);
  assert.equal(y.nodeActive,1);
  assert.equal(y.freeSlots,2);
  assert.equal(current.summary.active,1);
  assert.equal(current.summary.freeSlots,4);
  assert.deepEqual(identities(await list({status:'busy'})),['a/X']);
  assert.deepEqual(identities(await list({status:'ready'})),['a/Y','b/Other']);
  const desktop=await checkRows({desktop:true});
  assert.deepEqual(desktop.summary,{...first.summary,active:1,ready:1,busy:2,freeSlots:1});
  assert.match(desktop.items[1].reason,/桌面/);
  const other=await take({...brief,desktop:true},'b');
  const briefing=async()=>(await coverage({role:'Brief',desktop:true})).items[0];
  // Both desktops are held. Each device still qualifies for the role.
  assert.deepEqual(await briefing(),{role:'Brief',agents:3,nodes:2,ready:0,busy:3,unavailable:0,active:2,
    freeSlots:0,eligibleNodes:2,readyNodes:0,coverage:'multi'});
  await node('b','pause');
  assert.equal((await briefing()).coverage,'single');
  await node('a','pause');
  assert.equal((await briefing()).coverage,'none');
  await finish('a',active);await finish('b',other);
  await node('b','resume');
  assert.equal((await briefing()).readyNodes,1);
  assert.equal((await briefing()).active,0);
});

test('effective limits, throttling and all authorization layers give the same reasons as direct dispatch preview',async t=>{
  const {api,admin,beat,node,configure,checkRows,list,coverage}=await fixture(t,['a']);
  const roster=['main','worker','paused','local','global','group'];
  const except=id=>roster.filter(name=>name!==id);
  const report=extra=>beat('a',roster.map(id=>agent(id)),{slots:16,agents:except('worker'),cpu:92,...extra});
  await report();
  for(const id of roster)await configure('a',id,['Brief'],id==='main'?5:null,id==='paused');
  await node('a','settings',{group:'compute',allowedAgents:except('local')});
  await node('a','capacity',{limit:9});
  await api('policies',{name:'*',allowedAgents:except('global'),maxSlots:11});
  await api('policies',{name:'compute',allowedAgents:except('group'),maxSlots:7,autoThrottle:true});
  const state=await checkRows();
  assert.deepEqual(state.summary,{...empty,agents:6,nodes:1,roles:1,single:1,ready:1,unavailable:5,freeSlots:3});
  const row=id=>state.items.find(item=>item.agent===id);
  assert.equal(row('main').policy.limit,5);
  assert.equal(row('main').limit,3);
  assert.ok(state.items.every(x=>x.slots===3));
  for(const [id,reason] of Object.entries({worker:/Worker/,paused:/暂停/,local:/设备授权/,global:/全局/,group:/资源池/})){
    assert.match(row(id).reason,reason);
    assert.ok(row(id).action);
    assert.equal(row(id).freeSlots,0);
  }
  await report({cpu:91});
  assert.equal((await list()).summary.freeSlots,5);
  const unavailable=async reason=>{
    const result=await checkRows();
    assert.equal(result.summary.unavailable,6);
    assert.match(result.items[0].reason,reason);
    assert.equal((await coverage()).items[0].coverage,'none');
  };
  await report({machine:{gateway:false}});
  await unavailable(/Gateway/);
  await report({machine:{checkedAt:start-90000}});
  await unavailable(/过期/);
  await report({delivery:{fault:true,pending:0,expired:0,oldestAt:null,blocked:false}});
  await unavailable(/回传/);
  await report();
  await api('commands',{nodes:['a'],kind:'probe'},admin,201);
  await unavailable(/维护/);
});

test('agent and role pagination preserve ASCII order, whole-result counts and unique membership across pages',async t=>{
  const {beat,configure,list,coverage}=await fixture(t,['zMac','AlphaMac']);
  const names=(prefix,n)=>Array.from({length:n},(_,i)=>prefix+(n-1-i));
  const roster=['z','A','a','A_1','A-1','A0',...names('agent',52)];
  await beat('zMac',[agent('A')],{slots:2});
  await beat('AlphaMac',roster.map(id=>agent(id)),{slots:2});
  const none=names('Z-Failed',7),single=names('Solo',24),multi=names('A-Shared',23);
  await configure('AlphaMac','z',none,null,true);
  await configure('AlphaMac','a',single);
  await configure('AlphaMac','A',multi);
  await configure('zMac','A',multi);
  const common={...empty,nodes:2,roles:54,none:7,single:24,multi:23,freeSlots:4,unavailable:1};
  const allNames=[...roster.sort().map(id=>'AlphaMac/'+id),'zMac/A'];
  const allRoles=[...none.sort(),...single.sort(),...multi.sort()];
  for(let page=1;page<=4;page++){
    const agents=await list({page}),groups=await coverage({page});
    for(const result of [agents,groups]){
      assert.equal(result.page,page);
      assert.equal(result.pageSize,25);
      assert.equal(result.unreportedNodes,0);
    }
    assert.equal(agents.total,59);
    assert.equal(groups.total,54);
    assert.deepEqual(identities(agents),allNames.slice((page-1)*25,page*25));
    assert.deepEqual(roles(groups),allRoles.slice((page-1)*25,page*25));
    assert.deepEqual(agents.summary,{...common,agents:59,ready:58});
    assert.deepEqual(groups.summary,{...common,agents:4,ready:3});
  }
  assert.deepEqual(roles(await coverage({status:'multi'})),multi);
  const singleMac=await coverage({node:'AlphaMac',status:'single'});
  assert.equal(singleMac.total,47);
  assert.equal(singleMac.summary.freeSlots,2);
  assert.equal(singleMac.summary.agents,2);
  assert.equal(singleMac.summary.nodes,1);
  assert.equal(singleMac.summary.single,47);
  assert.equal((await list({page:1000000})).items.length,0);
});

test('jobs outside the selected role consume shared slots and desktop locks without inflating the role active count',async t=>{
  const {beat,configure,coverage,list,node,submit,claim,finish,preview}=await fixture(t,['a']);
  await beat('a',[agent('main'),agent('writer'),agent('editor')],{slots:2});
  for(const id of ['writer','editor'])await configure('a',id,['Brief']);
  const id=await submit({...main,desktop:true});
  const other=await claim('a');
  assert.equal(other.id,id);
  const filtered=await list({role:'Brief',skill:'Write'});
  assert.deepEqual(filtered.summary,{...empty,agents:2,nodes:1,roles:1,single:1,ready:2,freeSlots:1});
  assert.ok(filtered.items.every(row=>row.active===0&&row.nodeActive===1&&row.freeSlots===1));
  assert.equal((await preview({...brief,skill:'Write'})).summary.freeSlots,1);
  const restricted=await coverage({desktop:true,skill:'Write'});
  assert.deepEqual(restricted.summary,{...empty,agents:2,nodes:1,roles:1,single:1,busy:2});
  assert.equal(restricted.items[0].readyNodes,0);
  assert.equal((await preview({...brief,desktop:true,skill:'Write'})).availability,'busy');
  await node('a','capacity',{limit:1});
  assert.equal((await coverage()).summary.busy,2);
  await finish('a',other);
  assert.equal((await coverage()).summary.freeSlots,1);
  assert.equal((await coverage({desktop:true})).summary.freeSlots,1);
});

test('invalid filters and non-directory input are rejected, while absent targets and literal search values return empty pages',async t=>{
  const {api,admin,beat,list}=await fixture(t,['a']);
  await beat('a');
  for(const body of [null,[],{view:'agent'},{view:null},{page:null},{page:'1'},{page:0},{page:-1},{page:1.2},
    {page:1000001},{node:null},{node:'a/b'},{node:'A'.repeat(65)},{role:3},{role:'two roles'},{role:'_name'},
    {q:1},{q:'word\nline'},{q:'x'.repeat(193)},{q:'\ud800'},{department:true},{department:' sales'},
    {group:'sales '},{group:'x'.repeat(65)},{group:'a\0b'},{skill:null},{skill:'bad..name'},{skill:'path/to'},
    {skill:'w'.repeat(101)},{desktop:1},{desktop:'true'},{status:'single'},{status:null},
    {view:'roles',status:'busy'},{view:'roles',status:'ready'},{view:'roles',status:'unavailable'},
    {view:'agents',status:'none'},{limit:30},{prompt:'private-command'},{agent:'writer'},{byRole:true}])
    await list(body,admin,400);
  await api(path,undefined,admin,405);
  await api(path+'?q=main',{},admin,400);
  await list({q:'x'.repeat(32768)},admin,413);
  for(const body of [{node:'missing'},{role:'unknown'},{skill:'unknown'},{q:'%'},{q:'*'},{q:'x'.repeat(120)}]){
    const result=await list(body);
    assert.equal(result.total,0);
    assert.deepEqual(result.items,[]);
    assert.deepEqual(result.summary,empty);
  }
  assert.equal((await list({q:'  ',status:'',view:'agents'})).total,1);
});

test('per-device member availability honors other members, role visibility and polling after completion',async t=>{
  const {api,member,configure,beat,claim,finish,submit,node}=await fixture(t,['mini']);
  const operator=await member('operator'),viewer=await member('viewer'),employee=await member('employee');
  await beat('mini',[agent('main'),agent('research'),agent('writer')],{slots:2});
  await node('mini','settings',{department:'sales'});
  await configure('mini','main',['brief'],1);
  const jobs=async key=>(await api('state',undefined,key)).nodes[0];
  const read=async key=>(await jobs(key)).machine.agents;
  const initial=await read();
  assert.deepEqual(initial.map(a=>a.dispatch.freeSlots),[1,2,2]);
  assert.equal((await jobs()).freeSlots,2);
  assert.deepEqual(initial.map(a=>a.dispatch),(await read(operator)).map(a=>a.dispatch));
  assert.ok((await read(viewer)).every(a=>!Object.hasOwn(a,'dispatch')));
  assert.equal(await jobs(employee),undefined);
  await submit({agent:'brief',byRole:true});
  const first=await claim('mini');
  assert.equal(first.agent,'main');
  const after=await read();
  assert.equal(after[0].dispatch.reason,'智能体并发已满');
  assert.deepEqual(after.map(a=>a.dispatch.freeSlots),[0,1,1]);
  await submit({agent:'research'});
  const second=await claim('mini');
  const full=await read(operator);
  assert.ok(full.every(a=>a.dispatch.reason==='设备并发已满'&&a.dispatch.freeSlots===0));
  assert.ok(full.every(a=>!JSON.stringify(a.dispatch).includes('private-')));
  await finish('mini',second);
  assert.equal((await read())[2].dispatch.freeSlots,1);
  await finish('mini',first);
  assert.deepEqual((await read()).map(a=>a.dispatch),initial.map(a=>a.dispatch));
});

test('complete 192-character model IDs distinguish otherwise identical directory rows',async t=>{
  const {beat,list}=await fixture(t);
  const model='m'.repeat(64)+'/'+'a'.repeat(126);
  for(const id of ['a','b'])await beat(id,[agent('writer',[],{model:model+id})]);
  const out=await list({q:model+'b'});
  assert.equal(out.total,1);
  assert.equal(out.items[0].node,'b');
  assert.equal(out.items[0].model,model+'b');
  assert.equal((await list({q:model})).total,2);
});
