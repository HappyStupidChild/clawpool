// Isolated controller, generated user tokens and synthetic Worker inventories.
// No deployed database, OpenClaw installation or external service is touched.
import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {randomBytes} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {master} from '../lib/access.mjs';
import {createPoolServer} from '../lib/http.mjs';

const token=()=>randomBytes(32).toString('base64url');
const base={name:'简报岗',roles:['brief'],skills:['report.export'],limit:2};
const change={name:'季度报表',roles:['report'],skills:[],limit:1,revision:1};
const batch=targets=>({targets:targets.map(({node,agent,version})=>({node,agent,version}))});
async function fixture(t,file=':memory:'){
  const workers={east:token(),west:token()},admin=token(),now=Date.now();
  const {pool,server,fleet}=createPoolServer({file,workers,admin,clock:()=>now,recoveryEnv:{},accountingEnv:{}});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const api=async(path,body,status=200,who=admin)=>{
    const res=await fetch('http://127.0.0.1:'+server.address().port+'/api/'+path,{
      headers:{authorization:'Bearer '+who,'content-type':'application/json'},method:body===undefined?'GET':'POST',
      body:JSON.stringify(body),signal:AbortSignal.timeout(5000)});
    const data=await res.json();
    assert.equal(res.status,status,path+' '+(data.error||''));
    return data;
  };
  function heartbeat(id,blocked=false){
    const east=id==='east';
    fleet.heartbeat({id,instance:'local-'+id,agents:['main'],slots:4,tags:[],running:[],mock:false,cpu:0,memory:0,
      delivery:{blocked,pending:0,expired:0,fault:false,oldestAt:null},
      machine:{ready:true,checkedAt:now,fingerprint:(east?'a':'b').repeat(64),gateway:true,managed:true,
        agents:[{id:'main',name:east?'上海小编':'西安小编',skills:[{name:'report.export',enabled:true,eligible:true}]}],skills:[]}});
  }
  for(const id of Object.keys(workers)){
    heartbeat(id);
    fleet.settings(id,{department:id==='east'?'华东':'西部'});
  }
  const create=async(data=base)=>'blueprints/'+(await api('blueprints',data,201)).id;
  const user=(role,department='华东',roles=[])=>pool.access.issue({id:'member-'+role,role,department,roles},master).token;
  const policy=node=>pool.nodes().find(n=>n.id===node).machine.agents[0].policy;
  return {api,create,user,workers,fleet,pool,policy,heartbeat};
}

test('editing the definition invalidates old previews without changing an associated agent until explicit rollout',async t=>{
  const {api,create,user,policy}=await fixture(t);
  const path=await create(),editor=user('admin');
  const original=await api(path),first=batch(original.targets);
  assert.equal(original.plan.revision,1);
  assert.deepEqual(original.targets.map(t=>[t.node,t.department,t.agentName]),
    [['east','华东','上海小编'],['west','西部','西安小编']]);
  await api(path+'/apply',first);
  const frozen=batch((await api(path)).targets);
  const next=await api(path+'/update',change,200,editor);
  assert.equal(next.revision,2);
  assert.equal(next.creator,'admin');
  assert.equal(next.updatedBy,'member-admin');
  assert.equal(next.assigned,2);
  assert.equal(next.drift,2);
  await api(path+'/apply',frozen,409);
  await api(path+'/detach',frozen,409);
  await api(path+'/update',change,409);
  assert.deepEqual(policy('east'),{roles:base.roles,limit:2,paused:false});
  assert.deepEqual(policy('west'),policy('east'));
  const fresh=(await api(path)).targets;
  const repair=await api(path+'/apply',batch(fresh.slice(0,1)));
  assert.deepEqual(policy('east'),{roles:change.roles,limit:1,paused:false});
  assert.deepEqual(policy('west').roles,base.roles);
  const {changes}=await api('blueprints');
  assert.deepEqual(changes.map(c=>[c.name,c.applied.revision,c.applied.roles]),
    [[change.name,2,change.roles],[base.name,1,base.roles]]);
  await api(path+'/undo',{changeId:repair.changeId});
  assert.deepEqual(policy('east').roles,base.roles);
  assert.equal((await api(path)).plan.revision,2);
  await api(path+'/update',{...base,revision:2});
  // Even editing back to identical visible values invalidates a stale preview.
  await api(path+'/apply',frozen,409);
  await api(path+'/detach',batch((await api(path)).targets));
  await api(path+'/delete',{},409);
  await api(path+'/delete',{revision:2},409);
  await api(path+'/delete',{revision:3});
  assert.deepEqual(policy('west').roles,base.roles);
  assert.equal((await api('blueprints')).changes[0].applied.revision,2);
});

test('only administrators can edit; malformed, duplicate and concurrent updates leave the original definition intact',async t=>{
  const {api,create,user,pool}=await fixture(t);
  const path=await create();
  await create({...base,name:'Report'});
  for(const role of ['operator','viewer','employee'])
    await api(path+'/update',change,403,user(role,'华东',role==='employee'?['brief']:[]));
  for(const fields of [base,{...base,revision:1},{...change,revision:0},{...change,revision:'1'},
    {...change,revision:null},{...change,skills:['not..valid']},{...change,agents:['main']},
    {...change,roles:['a','a']},{...change,limit:65},{...change,name:'\u200B'}])
    await api(path+'/update',fields,400);
  await api(path+'/update',{...change,name:'ＲＥＰＯＲＴ'},409);
  assert.equal((await api(path)).plan.revision,1);
  assert.equal(pool.sql("SELECT count(*) n FROM audits WHERE action='blueprints/update'").get().n,0);
  const stale=batch((await api(path)).targets);
  await api(path+'/update',change);
  await api(path+'/update',{...base,revision:2});
  await api(path+'/apply',stale,409);
  assert.equal((await api(path)).plan.assigned,0);
  const record=pool.access.audit.bind(pool.access);
  pool.access.audit=()=>{throw Object.assign(Error('simulated rollback'),{status:409})};
  try{await api(path+'/update',{...change,revision:3},409)}finally{pool.access.audit=record;}
  assert.equal((await api(path)).plan.revision,3);
  assert.equal(pool.sql("SELECT count(*) n FROM audits WHERE action='blueprints/update'").get().n,2);
});

test('same-name agents across departments can receive only their own employees’ authorized role jobs',async t=>{
  const {api,create,user,pool,heartbeat}=await fixture(t);
  const employee=user('employee','华东',['brief']);
  const path=await create();
  const old=(await api(path)).targets;
  heartbeat('west',true);
  const paused=(await api(path)).targets;
  assert.match(paused.find(t=>t.node==='west').blocked.join(' '),/结果回传/);
  await api(path+'/apply',batch(old),409);
  assert.equal((await api(path)).plan.assigned,0);
  heartbeat('west');
  await api(path+'/apply',batch((await api(path)).targets));
  const job={agent:'brief',byRole:true,prompt:'路由验证'};
  await api('jobs',{...job,agent:'main',byRole:false},403,employee);
  await api('jobs',{...job,agent:'report'},403,employee);
  const queued=await api('jobs',job,201,employee);
  assert.equal(pool.claim('west').job,null);
  const assigned=pool.claim('east').job;
  assert.equal(assigned.id,queued.id);
  assert.equal(assigned.agent,'main');
  await api(path+'/update',change);
  await api(path+'/apply',batch((await api(path)).targets.filter(t=>t.node==='east')));
  await api('jobs',{...job,agent:'report'},403,employee);
  assert.equal(pool.get(queued.id).status,'running');
  assert.deepEqual((await api('state',undefined,200,employee)).employeeTargets.map(t=>[t.agent,t.byRole,t.status]),
    [['brief',true,'missing']]);
});

test('archived department positions block only that department and cannot be restored by an old rollback',async t=>{
  const {api,create,fleet,pool,policy}=await fixture(t);
  const position=(id,revision,archived)=>api('organization/positions',{
    id,name:id,department:'西部',description:'',revision,archived});
  await position('brief',0,false);
  await position('original',0,false);
  fleet.agentSettings('west','main',{roles:['original'],limit:null,paused:false},'admin');
  const path=await create();
  const first=(await api(path)).targets;
  await position('brief',1,true);
  const blocked=(await api(path)).targets;
  assert.match(blocked.find(t=>t.node==='west').blocked.join(' '),/归档/);
  assert.deepEqual(blocked.find(t=>t.node==='east').blocked,[]);
  await api(path+'/apply',batch(first),409);
  assert.deepEqual(policy('east').roles,[]);
  await position('brief',2,false);
  const {changeId}=await api(path+'/apply',batch((await api(path)).targets));
  await position('original',1,true);
  const record=(await api('blueprints')).changes[0];
  assert.equal(record.canUndo,false);
  assert.match(record.reason,/归档/);
  await api(path+'/undo',{changeId},409);
  assert.deepEqual(policy('east').roles,['brief']);
  assert.deepEqual(policy('west').roles,['brief']);
  await position('original',2,false);
  await api(path+'/undo',{changeId});
  assert.deepEqual(policy('west').roles,['original']);
});

test('older history pages remain actionable and undo restores only the selected batch',async t=>{
  const {api,create,user,policy}=await fixture(t);
  const path=await create(),operator=user('operator');
  const select=async node=>batch((await api(path)).targets.filter(t=>t.node===node));
  const first=await api(path+'/apply',await select('east'));
  for(let n=0;n<20;n++){
    await api(path+'/apply',await select('west'));
    if(n<19)await api(path+'/detach',await select('west'));
  }
  const index=await api('blueprints'),older=await api('blueprints?page=2',undefined,200,operator);
  assert.equal(index.changes.length,20);
  assert.deepEqual([index.page,index.pages,index.total],[1,2,21]);
  assert.deepEqual(older.changes.map(c=>[c.id,c.canUndo]),[[first.changeId,true]]);
  await api(path+'/undo',{changeId:first.changeId});
  assert.deepEqual(policy('east').roles,[]);
  assert.deepEqual(policy('west').roles,base.roles);
  assert.equal((await api('blueprints?page=2')).changes[0].canUndo,false);
  for(const query of ['?page=0','?page=-1','?page=1&page=2','?other=1'])
    await api('blueprints'+query,undefined,400);
});

test('legacy snapshots migrate as revision one and retain the original applied policy after updates',async t=>{
  const root=join(import.meta.dirname,'../.local/tmp');
  mkdirSync(root,{recursive:true,mode:0o700});
  const dir=mkdtempSync(join(root,'blueprint-legacy-')),file=join(dir,'legacy.db');
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const old=new DatabaseSync(file);
  try{
    old.exec(`CREATE TABLE blueprints(id TEXT PRIMARY KEY,name TEXT,nameKey TEXT UNIQUE,roles TEXT,
      cap INTEGER,skills TEXT,creator TEXT,createdAt INTEGER);
      CREATE TABLE blueprint_changes(id TEXT PRIMARY KEY,planId TEXT,name TEXT,actor TEXT,
      at INTEGER,previous TEXT,undoneAt INTEGER,undoneBy TEXT,archived INTEGER DEFAULT 0);
      INSERT INTO blueprints VALUES('legacy','旧方案','旧方案','["brief"]',2,'[]','admin',1);
      INSERT INTO blueprint_changes VALUES('legacy-history','legacy','旧方案','admin',2,'[]',NULL,NULL,1);`);
  }finally{old.close();}
  const {api}=await fixture(t,file);
  assert.equal((await api('blueprints/legacy')).plan.revision,1);
  await api('blueprints/legacy/update',change);
  const previous=(await api('blueprints')).changes[0];
  assert.deepEqual(previous.applied,{roles:['brief'],limit:2,skills:[],revision:1});
  assert.equal(previous.canUndo,false);
});
