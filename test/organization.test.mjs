// Isolated HTTP controller. No external Worker, customer data or model calls.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {join} from 'node:path';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {master} from '../lib/access.mjs';
import {createPoolServer} from '../lib/http.mjs';

const key=()=>randomBytes(32).toString('base64url');
const dept='organization/departments',pos='organization/positions',targets=pos+'/targets';
const base={id:'market',name:'市场部',description:'',archived:false,revision:0};
const writer={...base,id:'writer',department:'market',name:'文案岗',description:'起草文案'};
const binding=department=>({department,id:'writer'});
const get=department=>targets+'?'+new URLSearchParams(binding(department));
const policy=(roles,limit=null,paused=false)=>({roles,limit,paused});
const grant=(id,department='market')=>({id,role:'employee',department,roles:['writer']});
const team=(department,node='a')=>({path:'nodes/'+node+'/settings',body:{department}});
async function setup(t,options={}){
  const admin=key(),workers={a:key(),b:key(),c:key()},now=Date.now();
  const {server,pool,fleet}=createPoolServer({file:':memory:',workers,admin,clock:()=>now,
    accountingEnv:{},recoveryEnv:{},...options});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>server.listening?new Promise(resolve=>server.close(resolve)):undefined);
  const base='http://127.0.0.1:'+server.address().port+'/api/';
  async function api(path,body,status=200,as=admin){
    const r=await fetch(base+path,{method:body?'POST':'GET',redirect:'error',signal:AbortSignal.timeout(6000),
      headers:{authorization:'Bearer '+as,'content-type':'application/json'},body:JSON.stringify(body)});
    const data=await r.json();
    assert.equal(r.status,status,path+' '+(data.error||''));
    return data;
  }
  function mac(id,department='market',hide=false){
    fleet.heartbeat({id,instance:'fixture',mock:false,cpu:0,memory:5,slots:2,tags:[],agents:hide?[]:['main'],running:[],
      machine:{fingerprint:id.repeat(64),checkedAt:now,ready:true,gateway:true,agents:hide?[]:[{id:'main',name:'小编'}],skills:[]}});
    if(department!==null)fleet.settings(id,{name:'共享设备',department});
  }
  return {server,pool,api,mac,fleet,issue:body=>pool.access.issue(body,master).token};
}

test('pre-existing policies, employees and documents are discoverable without mutating grants or keys',async t=>{
  const {api,pool,mac,fleet,issue}=await setup(t);
  mac('a');mac('b','design');
  for(const id of ['a','b'])fleet.agentSettings(id,'main',policy(['writer']),master.id);
  const em=issue({...grant('someone'),agents:['writer']});
  const other=issue(grant('another','design'));
  await api('files',{name:'doc.txt',kind:'file',department:'market',data:'YQ=='},201);
  const {organization:org}=await api('state');
  const entry=org.departments.find(r=>r.id==='market');
  assert.deepEqual(entry.users,['someone']);
  assert.deepEqual(entry.nodes,['a']);
  assert.equal(entry.documents,1);
  assert.equal(entry.revision,0);
  assert.equal(org.positions.length,2);
  assert.equal(pool.sql('SELECT count(*) n FROM org_positions').get().n,0);
  await api(dept,base);
  await api(pos,writer);
  await api(pos,{...writer,department:'design',name:'设计岗'});
  await api(dept,{...base,name:'市场中心',revision:1});
  const employee=await api('state',undefined,200,em);
  assert.equal(employee.organization,undefined);
  assert.equal(employee.user.department,'market');
  assert.equal(employee.files.length,1);
  assert.equal(employee.employeeTargets.find(x=>x.byRole).name,'文案岗');
  assert.equal(employee.employeeTargets.find(x=>!x.byRole).name,undefined);
  assert.equal((await api('state',undefined,200,other)).employeeTargets[0].name,'设计岗');
  await api('users/target-guides/save',{department:'market',agent:'writer',byRole:true,name:'简报',description:'',revision:0});
  assert.equal((await api('state',undefined,200,em)).employeeTargets.find(x=>x.byRole).name,'简报');
  await api(dept,{...base,revision:2,archived:true},409);
  await api(pos,{...writer,revision:1,archived:true},409);
  await api(pos,{...writer,revision:0},409);
});

test('archived positions and departments cannot receive new grants or be bypassed by moving a Mac',async t=>{
  const {api,mac,fleet}=await setup(t);
  await api(dept,base);
  await api(pos,writer);
  mac('a','design');
  fleet.agentSettings('a','main',policy(['writer']),master.id);
  await api(dept,{...base,revision:1,archived:true},409);
  await api(pos,{...writer,revision:1,archived:true});
  await api('users',grant('staff'),409);
  await api('nodes/a/settings',{department:'market'},409);
  mac('b');
  await api('nodes/b/agents/main',policy(['writer']),409);
  await api('nodes/b/settings',{department:''});
  await api(dept,{...base,revision:1,archived:true});
  await api('users',{id:'admin2',role:'admin',department:'market'},409);
  await api('files',{name:'doc.txt',kind:'file',department:'market',data:'YQ=='},409);
  await api('nodes/b/settings',{department:'market'},409);
  await api(pos,{...writer,revision:2},409);
  await api(dept,{...base,revision:2});
  await api(pos,{...writer,revision:2});
  await api('users',grant('staff'),201);
  await api('nodes/b/settings',{department:'market'});
  await api('nodes/b/agents/main',policy(['writer']));
  assert.equal((await api(get('market'))).agents[0].selected,true);
});

test('department-local assignment is atomic and compares both policy and employee snapshots',async t=>{
  const {api,issue,mac,fleet,pool}=await setup(t);
  mac('a');mac('b');mac('c','design');
  await api(pos,writer);
  fleet.agentSettings('a','main',policy(['other'],3,true),master.id);
  const a={node:'a',agent:'main'},b={node:'b',agent:'main'},c={node:'c',agent:'main'};
  const save=(version,list,status)=>api(targets,{...binding('market'),version,targets:list},status);
  const one=await api(get('market'));
  assert.deepEqual(one.agents.map(x=>x.node),['a','b']);
  await save(one.version,[a,a],400);
  await save(one.version,[c],400);
  issue(grant('employee'));
  await save(one.version,[a,b],409);
  const two=await api(get('market'));
  assert.deepEqual(two.users,['employee']);
  fleet.agentSettings('b','main',policy(Array.from({length:32},(_,i)=>'role'+i)),master.id);
  await save(two.version,[a,b],409);
  await save((await api(get('market'))).version,[a,b],400);
  const current=()=>pool.nodes({readOnly:true})[0].machine.agents[0].policy;
  assert.deepEqual(current(),policy(['other'],3,true));
  const {version}=await api(get('market'));
  await save(version,[a]);
  assert.deepEqual(current(),policy(['other','writer'],3,true));
  await save(version,[],409);
  await save((await api(get('market'))).version,[]);
  assert.deepEqual(current(),policy(['other'],3,true));
  assert.equal(pool.sql("SELECT count(*) n FROM audits WHERE action='分配岗位智能体'").get().n,2);
});

test('recreated same-name agent or reverting a policy invalidates assignment and transfer previews',async t=>{
  const {api,mac,fleet}=await setup(t);
  mac('a');
  await api(pos,writer);
  const {path,body}=team('design');
  for(const revert of [false,true]){
    const {version}=await api(get('market'));
    const {version:moveVersion}=await api(path+'/preview',body);
    if(revert){
      fleet.agentSettings('a','main',policy(['new']),master.id);
      fleet.agentSettings('a','main',policy([]),master.id);
    }else{
      mac('a',null,true);
      mac('a',null);
    }
    await api(targets,{...binding('market'),version,targets:[{node:'a',agent:'main'}]},409);
    await api(path,{...body,moveVersion},409);
  }
});

test('cross-department moves expose potential access and reject outdated approvals',async t=>{
  const {api,mac,fleet,issue}=await setup(t);
  mac('a');
  fleet.agentSettings('a','main',policy(['writer']),master.id);
  const old=issue(grant('employee'));
  issue(grant('newcomer','design'));
  await api('jobs',{agent:'writer',byRole:true,prompt:'test'},201,old);
  const {path,body}=team('design');
  const preview=await api(path+'/preview',body);
  assert.deepEqual(preview.leaving,['employee']);
  assert.deepEqual(preview.joining,['newcomer']);
  assert.equal(preview.queued,1);
  await api(path,body,409);
  issue(grant('another','design'));
  await api(path,{...body,moveVersion:preview.version},409);
  await api(path,{...body,moveVersion:(await api(path+'/preview',body)).version});
  await api('nodes/a/agents/main',{...policy(['other']),expectedDepartment:'market'},409);
  assert.equal((await api('state',undefined,200,old)).employeeTargets[0].status,'missing');
});

test('admin reads of inactive accounts are paginated and restricted to profile metadata',async t=>{
  const {api,issue,pool}=await setup(t);
  for(let i=0;i<21;i++){
    const user={...grant('retired-'+i),displayName:'成员'+i};
    issue(user);
    pool.access.revoke(user.id,master);
  }
  issue({...grant('active'),displayName:'成员0'});
  const list=(q,page=1)=>api('users/inactive/list',{q,page});
  assert.equal((await list('')).total,21);
  assert.equal((await list('market',2)).items.length,1);
  const {items}=await list('成员0');
  assert.deepEqual(items,[{role:'employee',department:'market',id:'retired-0',displayName:'成员0',revokedAt:pool.clock()}]);
  assert.equal((await list('RETIRED-0')).total,1);
  await api('users/inactive/list',{q:'',page:0},400);
});

test('organization data is admin-only and new writes reject invisible characters and unsafe names',async t=>{
  const {api,issue}=await setup(t);
  for(const token of [issue(grant('reader')),issue({id:'ops',role:'operator'}),issue({id:'view',role:'viewer'})]){
    assert.equal((await api('state',undefined,200,token)).organization,undefined);
    for(const [route,body] of [[dept,base],[pos,writer],[get('market')],[targets,{}],['users/inactive/list',{q:'',page:1}]])
      await api(route,body,403,token);
  }
  for(const id of ['bad\u200b','bad\u2028','\tbad','bad ','\ud800']){
    await api(dept,{...base,id},400);
    await api('users',grant('staff',id),400);
    await api(pos,{...writer,name:id},400);
  }
  await api(pos,{...writer,department:'unknown'},409);
  await api(pos,{...writer,id:'constructor'},400);
  await api(pos,{...writer,name:'me@example.org'},400);
  await api(dept,{...base,extra:true},400);
  const demo=await setup(t,{demo:true});
  assert.equal((await demo.api('state')).organization,undefined);
  await demo.api(dept,base,403);
});

test('catalog versions and archives survive a restart and new departments are budget candidates',async t=>{
  const root=join(import.meta.dirname,'../.local/tmp');
  mkdirSync(root,{recursive:true,mode:0o700});
  const dir=mkdtempSync(join(root,'org-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,'state.db');
  const first=await setup(t,{file});
  await first.api(dept,base);
  await first.api(pos,writer);
  await first.api(pos,{...writer,revision:1,archived:true});
  await new Promise(resolve=>first.server.close(resolve));
  const {api,pool}=await setup(t,{file});
  assert.equal((await api('state')).organization.positions[0].archived,true);
  assert.ok(pool.budgets.list().items.some(item=>item.department===base.id));
  await api(pos,{...writer,revision:2});
  assert.equal((await api('state')).organization.positions[0].revision,3);
});
