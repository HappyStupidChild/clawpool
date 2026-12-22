import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {randomBytes} from 'node:crypto';
import {createPoolServer} from '../lib/http.mjs';

const preview='dispatch/preview',key=()=>randomBytes(32).toString('hex');
const manual={byRole:true,agent:'brief',tag:'docs',skill:'copy.edit',desktop:true};
const draft={...manual,nodes:['mini-a','mini-b']};
const published={appId:'desk',capability:'compose'};
const employee={employeeId:'writer',agent:'brief',byRole:true};
const ids=report=>report.options.map(n=>n.id);

async function setup(t){
  let now=Date.parse('2028-08-16T10:00:00Z');
  const admin=key(),workers={'mini-a':key(),'mini-b':key(),'mini-c':key(),waiting:key()};
  const {pool,server,apps}=createPoolServer({admin,workers,clock:()=>now,accountingEnv:{},recoveryEnv:{}});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(r=>server.close(r)));
  const url='http://127.0.0.1:'+server.address().port+'/api/';
  async function api(path,body,token=admin,status=200){
    const headers={'Content-Type':'application/json'};
    if(token)headers.authorization='Bearer '+token;
    const r=await fetch(url+path,{redirect:'error',method:body?'POST':'GET',body:JSON.stringify(body),headers});
    assert.equal(r.headers.get('cache-control'),'no-store');
    const value=await r.json();
    assert.equal(r.status,status,path+' '+r.status+' '+(value.error||''));
    return value;
  }
  const create=async(role,id=role)=>(await api('users',{role,id,department:'sales',
    ...(role==='employee'?{agents:['main'],roles:['brief']}:{})},admin,201)).token;
  const operator=await create('operator'),author=await create('employee','writer'),viewer=await create('viewer');
  for(const suffix of ['a','b','c']){
    const id='mini-'+suffix;
    const agents=['main','editor'];
    await api('worker/heartbeat',{id,agents,tags:['docs'],mock:false,slots:2,instance:'testing',acceptsAttachments:suffix==='a',
      cpu:suffix==='a'?20:10,memory:30,running:[],machine:{checkedAt:now,gateway:true,ready:true,
        fingerprint:suffix.repeat(64),hostname:'private-host',version:'2026.12.12',skills:[],
        agents:agents.map(id=>({id,skills:id==='editor'?[{name:'copy.edit',eligible:true,enabled:true}]:[]}))}
    },workers[id]);
    await api('nodes/'+id+'/settings',{department:suffix==='a'?'sales':'other',name:'Mac '+suffix});
    for(const agent of agents)await api('nodes/'+id+'/agents/'+agent,{limit:2,paused:false,roles:['brief']});
  }
  const application=await api('apps',{id:published.appId,name:'Private app',days:1,dailyLimit:2,maxActive:1,
    capabilities:[{...draft,id:published.capability,description:'private contract'}]},admin,201);
  return {pool,api,admin,author,operator,viewer,apps,workers,app:application.token,advance:ms=>{now+=ms;}};
}

test('preview scopes are disjoint, staff-only and never write, reserve or charge',async t=>{
  const {pool,api,admin,author,operator,viewer,workers,apps,app}=await setup(t);
  const changes=pool.sql('SELECT total_changes() n');
  const before=changes.get().n;
  const direct=await api(preview,manual,operator);
  assert.equal(direct.scope.kind,'manual');
  assert.deepEqual(direct.query,{...manual,pin:''});
  assert.deepEqual(direct.summary,{total:4,ready:3,unavailable:1,busy:0,preferred:2,freeSlots:3});
  assert.deepEqual(ids(direct),['mini-b','mini-c','mini-a','waiting']);
  const example=await api(preview,draft);
  const live=await api(preview,published);
  assert.deepEqual(live.query,example.query);
  assert.deepEqual(ids(live),['mini-b','mini-a']);
  assert.deepEqual(live.options,example.options);
  assert.deepEqual(live.scope,{kind:'application',...published,approval:true,limits:{dailyLimit:2,maxActive:1,today:0,active:0}});
  assert.deepEqual((await api(preview,employee)).scope,{kind:'employee',employeeId:'writer',department:'sales'});
  for(const body of [manual,employee,draft,published]){
    for(const token of [null,app,workers['mini-a'],viewer,author])
      await api(preview,body,token,token===viewer||token===author?403:401);
    if(body!==manual)await api(preview,body,operator,403);
    const data=JSON.stringify(await api(preview,body));
    for(const value of [admin,operator,author,app,workers['mini-a'],'private-host','private contract','fingerprint','lastUsedAt','cpuHistory'])
      assert.ok(!data.includes(value));
  }
  assert.equal(changes.get().n,before);
  assert.equal(pool.sql("SELECT lastUsedAt FROM apps WHERE id='desk'").get().lastUsedAt,null);
  assert.equal(apps.rates.size,0);
  assert.equal(pool.sql('SELECT count(*) n FROM jobs').get().n,0);
});

test('manual preview uses only a boolean file requirement and excludes older Workers',async t=>{
  const {api,operator,admin}=await setup(t);
  const report=await api(preview,{...manual,needsFiles:true},operator);
  assert.equal(report.query.needsFiles,true);
  assert.equal(report.summary.ready,1);
  assert.deepEqual(report.options.filter(n=>n.availability==='ready').map(n=>n.id),['mini-a']);
  const unsupported=await api(preview,{...manual,pin:'mini-b',needsFiles:true});
  assert.equal(unsupported.availability,'unavailable');
  assert.match(unsupported.options[0].reason,/不支持文件交接/);
  assert.equal((await api(preview,{...manual,pin:'mini-b',needsFiles:false})).availability,'ready');
  for(const needsFiles of ['true',1,null,{},['doc']])await api(preview,{...manual,needsFiles},admin,400);
  for(const input of [employee,draft,published])await api(preview,{...input,needsFiles:true},admin,400);
  for(const input of [{handoff:{}},{files:['a']},{publish:'工作簿.xlsx'},{context:'private'}])
    await api(preview,{...manual,needsFiles:true,...input},admin,400);
});

test('preview never accepts prompt, knowledge, forged scope, ambiguous fields or malformed limits',async t=>{
  const {api,admin}=await setup(t);
  for(const input of [{}, {...manual,tag:[]},{...manual,skill:'x..y'},{...manual,agent:1},
    {...manual,byRole:1},{...manual,pin:'a b'},{...manual,desktop:'yes'},{...manual,agent:admin},
    {...manual,prompt:'private'},{...manual,knowledge:['private']},{...manual,allowed:['mini-b']},
    {...manual,department:'other'},{...manual,priority:5},{...employee,tag:''},{...employee,pin:'mini-c'},
    {...employee,skill:'copy.edit'},{...employee,byRole:'yes'},{...employee,employeeId:[]},
    {...published,agent:'editor'},{...published,desktop:false},{...published,nodes:['mini-a']},
    {...published,employeeId:'writer'},{appId:'desk'},{capability:'compose'},
    {...draft,nodes:['mini-a','mini-a']},{...draft,nodes:[]},{...draft,nodes:['waiting']},
    {...draft,agent:'constructor'},{...draft,skill:'x..y'},{...draft,pin:'mini-a'},
    {...draft,description:'private'},{...draft,approval:false}])
    await api(preview,input,admin,400);
  await api(preview+'?agent=main',manual,admin,400);
  await api(preview,undefined,admin,404);
  await api(preview,{...manual,tag:'a'.repeat(32768)},admin,413);
  for(const input of [{...published,appId:'Desk'},{...published,capability:'Compose'},
    {...employee,employeeId:'operator'},{...employee,employeeId:'Writer'}])
    await api(preview,input,admin,404);
});

test('employee previews follow current scoped grants and department, never a guessed role',async t=>{
  const {api,admin,author}=await setup(t);
  const role=await api(preview,employee);
  assert.deepEqual(ids(role),['mini-a']);
  assert.equal(role.summary.freeSlots,2);
  await api(preview,{...employee,byRole:false},admin,403);
  await api(preview,{...employee,agent:'main'},admin,403);
  const {id}=await api('jobs',{agent:'brief',byRole:true,prompt:'private text'},author,201);
  assert.deepEqual(ids(await api('jobs/'+id+'/diagnostics')),ids(role));
  const change={revision:1,roles:[],agents:['main']};
  const path='users/writer/scope';
  const {confirmation}=await api(path+'/preview',change);
  await api(path,{...change,confirmation});
  await api(preview,employee,admin,403);
  const target={employeeId:'writer',agent:'main'};
  assert.deepEqual(ids(await api(preview,target)),['mini-a']);
  await api('nodes/mini-a/settings',{department:'other'});
  assert.equal((await api(preview,target)).summary.total,0);
  await api('users/writer/revoke',{});
  await api(preview,target,admin,404);
});

test('a full or expired application cannot use preview to consume, release or renew quota',async t=>{
  const {api,admin,app,pool,advance}=await setup(t);
  const body={capability:'compose',requestId:'initial',prompt:'private text'};
  const first=await api('v1/jobs',body,app,201);
  assert.equal(first.status,'pending');
  const report=await api(preview,published);
  assert.equal(report.scope.limits.active,1);
  assert.equal(report.scope.limits.today,1);
  assert.equal(report.summary.freeSlots,2);
  assert.ok(!JSON.stringify(report).includes(body.prompt));
  await api('v1/jobs',{...body,requestId:'followup'},app,429);
  const original=pool.sql('SELECT status FROM jobs WHERE id=?');
  assert.equal(original.get(first.id).status,'pending');
  advance(86400000);
  await api(preview,published,admin,409);
  assert.equal(original.get(first.id).status,'pending');
  await api('apps/desk/rotate',{days:3});
  assert.equal((await api(preview,published)).scope.limits.today,0);
  await api('apps/desk/revoke',{});
  await api(preview,published,admin,409);
});
