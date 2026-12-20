// Real controller over loopback with isolated employees, a manual clock and
// simulated inventory. No application service, Worker process or model calls.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {once} from 'node:events';
import {randomBytes} from 'node:crypto';
import {join} from 'node:path';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {createPoolServer} from '../lib/http.mjs';
import {master} from '../lib/access.mjs';

const key=()=>randomBytes(32).toString('base64url');
const dept='财务部',other='市场部',agent='weekly',mac='mini';
const path='users/target-guides/',list=path+'list',save=path+'save';
const browse={department:'',q:'',page:1,filter:'all'};
const fresh={agent,byRole:false,name:'',description:'',revision:0,active:true};
const entry={department:dept,agent,byRole:false,name:'财务周报',description:'仅整理已确认的票据',revision:0};
const direct={id:'author',role:'employee',department:dept,agents:[agent]};
const clear=(revision,patch={})=>({...entry,revision,name:'',description:'',...patch});
const at=Date.UTC(2027,3,23);
function temp(t){
  const root=join(import.meta.dirname,'../.local/tmp');
  mkdirSync(root,{recursive:true,mode:0o700});
  const dir=mkdtempSync(join(root,'target-guides-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  return join(dir,'controller.db');
}
async function fixture(t,{file=':memory:',demo=false,workers={[mac]:key()}}={}){
  let now=at;
  const admin=key();
  const {server,pool:p,targetGuides:guides,fleet}=createPoolServer({
    admin,workers,file,demo,clock:()=>now,accountingEnv:{},recoveryEnv:{}
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  let closed=false;
  const close=async()=>{
    if(!closed){
      closed=true;
      const done=once(server,'close');
      server.close();
      await done;
    }
  };
  t.after(close);
  const base='http://127.0.0.1:'+server.address().port+'/api/';
  const api=async(endpoint,body,token=admin,status=200)=>{
    const r=await fetch(base+endpoint,{method:body===undefined?'GET':'POST',
      headers:{...(token?{authorization:'Bearer '+token}:{}),'content-type':'application/json'},
      body:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(10000)});
    const result=await r.json();
    assert.equal(r.status,status,endpoint+' '+(result.error??r.status));
    return result;
  };
  const issue=async input=>(await api('users',input,admin,201)).token;
  const read=async token=>(await api('state',undefined,token)).employeeTargets;
  const inventory=async()=>{
    const agents=[agent,'local-writer','unrelated'];
    await api('worker/heartbeat',{id:mac,mock:demo,instance:'local',agents,tags:[],slots:2,
      cpu:5,memory:12,running:[],machine:{fingerprint:'1'.repeat(64),gateway:true,ready:true,checkedAt:now,
        agents:agents.map(id=>({id})),skills:[]}},workers[mac]);
    fleet.settings(mac,{department:dept});
    fleet.agentSettings(mac,'local-writer',{roles:[agent,'internal-role'],limit:1,paused:false},'fixture');
  };
  const count=()=>p.sql('SELECT total_changes() n').get().n;
  return {p,guides,admin,workers,api,inventory,issue,close,read,fleet,count,advance:ms=>now+=ms};
}

test('guide endpoints require an active administrator, exact POST bodies and currently linked keys',async t=>{
  const {api,workers,admin,issue,guides,p,count}=await fixture(t);
  const employee=await issue(direct);
  const operator=await issue({id:'ops',role:'operator',department:other});
  const viewer=await issue({id:'reader',role:'viewer'});
  const admin2=await issue({id:'chief',role:'admin'});
  const before=count();
  for(const [endpoint,body] of [[list,browse],[save,entry]]){
    for(const token of [employee,operator,viewer])await api(endpoint,body,token,403);
    for(const token of [null,workers[mac]])await api(endpoint,body,token,401);
    await api(endpoint,undefined,admin,405);
    await api(endpoint+'?extra=1',body,admin,400);
    await api(endpoint,{...body,unexpected:'field'},admin,400);
    await api(endpoint,{...body,large:'z'.repeat(5000)},admin,413);
    for(const field of Object.keys(body)){
      const incomplete={...body};
      delete incomplete[field];
      await api(endpoint,incomplete,admin,400);
    }
  }
  for(const bad of [{department:' '+dept},{department:1},{department:'\u001f'},{q:'a'.repeat(121)},
    {q:1},{filter:'active'},{filter:null},{page:-1},{page:0},{page:1.1},{page:'1'}])
    await api(list,{...browse,...bad},admin,400);
  for(const bad of [{department:''},{department:' '+dept},{agent:'invalid agent'},{byRole:1},
    {name:1},{name:' '},{name:'f'.repeat(33)},{description:false},{description:'好'.repeat(101)},
    {name:'',description:'only'},{revision:-1},{revision:'0'},{revision:0.5}])
    await api(save,{...entry,...bad},admin,400);
  for(const value of ['内容\n内容','\u2028','\u202e','\ud800','someone@example.org','密码：123456',
    'Bearer '+key(),'cp_'+key(),'tk_'+'f'.repeat(29),'github_pat_'+'z'.repeat(28),admin]){
    await api(list,{...browse,q:value},admin,400);
    await api(save,{...entry,description:value},admin,400);
  }
  await api(save,{...entry,department:other},admin,409);
  await api(save,{...entry,byRole:true},admin,409);
  await api(save,{...entry,agent:'Weekly'},admin,409);
  await api(save,clear(0),admin,409);
  const page=await api(list,browse,admin2);
  assert.deepEqual(page,{departments:[dept],department:dept,items:[fresh],total:1,page:1});
  assert.deepEqual(await api(list,{...browse,department:other}),
    {departments:[dept],department:other,items:[],total:0,page:1});
  assert.equal(count(),before,'read-only checks and discarded changes wrote to the controller');
  const old=p.access.identity('chief');
  await api('users/chief/revoke',{});
  for(const actor of [old,{...old,id:'author'},{...old,id:'ops'},null]){
    assert.throws(()=>guides.list(actor,browse),{status:403});
    assert.throws(()=>guides.save(actor,entry),{status:403});
  }
  await api(save,entry,admin2,401);
});

test('the same ID has distinct guides by department and mode without changing grants, prompts or assignment',async t=>{
  const {api,workers,inventory,issue,read,p}=await fixture(t);
  const author=await issue({...direct,roles:[agent]});
  const peer=await issue({...direct,id:'peer',agents:[],roles:[agent]});
  const remote=await issue({...direct,id:'remote',department:other});
  const otherAdmin=await issue({id:'chief',role:'admin'});
  await inventory();
  const before=await api('state',undefined,author);
  const named={name:entry.name,description:entry.description};
  const role={name:'流水核验',description:'按日汇总并查漏'};
  const sales={name:'门店周报',description:''};
  const target={agent,byRole:false,status:'ready'};
  assert.deepEqual(before.employeeTargets,[target,{...target,byRole:true}]);
  const initial=await api(save,entry);
  assert.deepEqual(initial,{...entry,active:true,revision:1});
  await api(save,{...entry,...role,byRole:true},otherAdmin);
  await api(save,{...entry,...sales,department:other});
  await api(save,{...entry,agent:'internal-role',name:'仅供内部核对',byRole:true});
  const after=await api('state',undefined,author);
  assert.deepEqual(after.user,before.user);
  assert.deepEqual(after.employeeTargets,[{...target,...named},{...target,...role,byRole:true}]);
  assert.deepEqual(after.nodes,[]);
  assert.deepEqual(await read(peer),[{...target,...role,byRole:true}]);
  assert.deepEqual(await read(remote),[{...target,...sales,status:'missing'}]);
  assert.doesNotMatch(JSON.stringify(after),/仅供内部核对|门店周报|local-writer|internal-role/);
  assert.equal(p.sql('SELECT count(*) n FROM jobs').get().n,0);
  const prompt='仅整理模拟数据';
  const created=await api('jobs',{agent,byRole:true,prompt},author,201);
  const state={id:mac,instance:'local'};
  const {job}=await api('worker/claim',state,workers[mac]);
  assert.equal(job.id,created.id);
  assert.equal(job.agent,'local-writer');
  assert.equal(job.prompt,prompt);
  assert.doesNotMatch(JSON.stringify(job),/流水核验|按日汇总并查漏/);
  assert.deepEqual(await read(author),[{...target,...named},{...target,...role,byRole:true,status:'busy'}]);
  await api(save,clear(1,{byRole:true}));
  assert.deepEqual(await read(author),[{...target,...named},{...target,byRole:true,status:'busy'}]);
  assert.equal(p.get(job.id).status,'running');
  const audit=await api('audit/history?action='+path+'save');
  assert.equal(audit.rows.length,5);
  assert.equal(audit.rows[3].actor,'chief');
  assert.match(audit.rows[0].target,/财务部.*岗位.*weekly.*清除.*版本 2/);
  assert.doesNotMatch(JSON.stringify([audit,(await api('state')).events]),
    /流水核验|按日汇总并查漏|门店周报|财务周报|仅整理已确认的票据|仅供内部核对/);
});

test('stale revisions do not overwrite another editor, clear and re-create or a rolled-back audit',async t=>{
  const {api,issue,p,guides}=await fixture(t);
  await issue(direct);
  const otherAdmin=await issue({id:'chief',role:'admin'});
  const initial=await api(save,{...entry,name:' '+entry.name+' ',description:' '+entry.description+' '});
  assert.deepEqual(initial,{...entry,active:true,revision:1});
  const edit={...entry,revision:1,name:'第二版'};
  await api(save,entry,otherAdmin,409);
  assert.equal((await api(save,edit,otherAdmin)).revision,2);
  await api(save,clear(1),undefined,409);
  const cleared=await api(save,clear(2));
  assert.deepEqual(cleared,{...clear(3),active:true});
  assert.deepEqual((await api(list,browse)).items,[{...fresh,revision:3}]);
  await api(save,entry,undefined,409);
  const original=p.access.audit;
  const rewrite={...entry,revision:3};
  try{
    p.access.audit=()=>{throw Error('synthetic audit rollback');};
    assert.throws(()=>guides.save(master,rewrite),/synthetic audit rollback/);
  }finally{p.access.audit=original;}
  assert.deepEqual((await api(list,browse)).items,[{...fresh,revision:3}]);
  const restored=await api(save,rewrite);
  assert.equal(restored.revision,4);
  assert.equal((await api('audit/history?action='+path+'save')).rows.length,4);
});

test('withdrawn grants and offboarding hide guides immediately, even if another employee keeps the same target',async t=>{
  const {api,issue,guides,p,read}=await fixture(t);
  const original=await issue({...direct,roles:[agent]});
  const peer=await issue({...direct,id:'peer'});
  const firstIdentity=p.access.identity(direct.id);
  await api(save,entry);
  const cached=await read(original);
  assert.equal(cached[0].name,entry.name);
  const root='users/author/scope',input={agents:[],roles:[agent],revision:1};
  const {confirmation}=await api(root+'/preview',input);
  await api(root,{...input,confirmation});
  assert.deepEqual(await read(original),[{agent,byRole:true,status:'missing'}]);
  guides.annotate(firstIdentity,cached);
  assert.ok(cached.every(row=>!Object.hasOwn(row,'name')&&!Object.hasOwn(row,'description')));
  assert.equal((await read(peer))[0].name,entry.name);
  const saved={...entry,revision:1,name:'仅剩一人使用'};
  const latest=await api(save,saved);
  assert.equal(latest.active,true);
  await api('users/peer/revoke',{});
  await api('state',undefined,peer,401);
  const inactive=await api(list,{...browse,filter:'named'});
  assert.deepEqual(inactive.items,[{...fresh,name:saved.name,description:entry.description,revision:2,active:false}]);
  await api(save,{...entry,revision:2},undefined,409);
  assert.deepEqual(await api(save,clear(2)),{...clear(3),active:false});
  assert.deepEqual((await api(list,browse)).items,[{...fresh,byRole:true}]);
  const newReader=await issue({...direct,id:'new'});
  await api(save,entry,undefined,409);
  assert.deepEqual((await api(list,{...browse,filter:'agent'})).items,[{...fresh,revision:3}]);
  assert.deepEqual(await read(newReader),[{agent,byRole:false,status:'missing'}]);
  await api(save,{...entry,revision:3});
  assert.equal((await read(newReader))[0].name,entry.name);
});

test('device-only guides follow effective roster, registration, policy and department assignment without clearing offline history',async t=>{
  const {api,inventory,advance,fleet,p}=await fixture(t);
  const query={...browse,department:dept};
  const ids=async()=>(await api(list,query)).items.map(item=>[item.agent,item.byRole,item.active]);
  const expected=[['local-writer',false,true],['unrelated',false,true],[agent,false,true],['internal-role',true,true],[agent,true,true]];
  const empty={departments:[],department:'',items:[],total:0,page:1};
  assert.deepEqual(await api(list,browse),empty);
  await inventory();
  const active=await api(save,{...entry,byRole:true});
  assert.equal(active.active,true);
  await api('nodes/mini/pause',{});
  assert.deepEqual(await ids(),expected);
  await api('nodes/mini/resume',{});
  advance(21_000);
  const history=()=>p.nodes({readOnly:true})[0].cpuHistory;
  const samples=history();
  assert.ok(samples.length>0);
  assert.deepEqual(await ids(),expected);
  await api(save,{...entry,byRole:true,revision:1});
  assert.deepEqual(history(),samples);
  fleet.agentSettings(mac,'local-writer',{paused:true,limit:1,roles:[agent]},'fixture');
  assert.deepEqual(await ids(),[['unrelated',false,true],[agent,false,true],[agent,true,false]]);
  fleet.policy({name:'*',allowedAgents:[agent]},'fixture');
  assert.deepEqual(await ids(),[[agent,false,true],[agent,true,false]]);
  fleet.settings(mac,{department:other});
  assert.deepEqual(await ids(),[[agent,true,false]]);
  const next=await api(list,{...browse,department:other});
  assert.deepEqual(next.items,[fresh]);
  assert.equal((await api(save,clear(2,{byRole:true}))).active,false);
  const removed=await api(list,query);
  assert.deepEqual(removed,{...empty,department:dept,departments:[other]});
  p.enabled.delete(mac);
  assert.deepEqual(await api(list,browse),empty);
});

test('a full employee scope lists 512 exact targets in stable pages and only annotates named grants',async t=>{
  const {api,issue,read}=await fixture(t);
  const ids=Array.from({length:256},(_,i)=>'entry-'+String(i).padStart(3,'0'));
  ids[255]='z'.repeat(64);
  const user=await issue({...direct,agents:ids,roles:ids});
  const named={...entry,agent:ids[255],byRole:true,name:'核'.repeat(32),description:'报告'.repeat(49)+'复审'};
  const changed=await api(save,named);
  assert.equal(changed.description.length,100);
  await api(save,{...entry,agent:ids[0],name:'Monthly',description:'档案整理'});
  const all=[];
  for(let page=1;page<=26;page++){
    const rows=await api(list,{...browse,page});
    assert.equal(rows.page,page);
    assert.equal(rows.total,512);
    assert.equal(rows.items.length,page===26?12:20);
    all.push(...rows.items.map(({agent,byRole})=>[agent,byRole]));
  }
  assert.deepEqual(all,[...ids.map(id=>[id,false]),...ids.map(id=>[id,true])]);
  assert.deepEqual((await api(list,{...browse,page:27})).items,[]);
  for(const [filter,total] of [['role',256],['agent',256],['named',2],['unnamed',510]]){
    assert.equal((await api(list,{...browse,filter})).total,total);
  }
  for(const [q,total] of [['NUm',0],[' entry-12 ',20],['MoNTH',1],['复审',1],['Z'.repeat(64),2]]){
    assert.equal((await api(list,{...browse,q})).total,total);
  }
  const targets=await read(user);
  assert.equal(targets.length,512);
  assert.deepEqual(targets.filter(t=>t.name).map(t=>[t.agent,t.byRole,t.name]),
    [[ids[0],false,'Monthly'],[ids[255],true,named.name]]);
  assert.ok(targets.every(t=>!Object.hasOwn(t,'revision')&&!Object.hasOwn(t,'active')));
});

test('restart keeps names and cleared revisions without granting withdrawn employees access',async t=>{
  const file=temp(t);
  const first=await fixture(t,{file});
  const token=await first.issue({...direct,roles:[agent]});
  await first.api(save,entry);
  await first.api(save,{...entry,byRole:true});
  await first.api(save,clear(1));
  await first.close();
  const next=await fixture(t,{file});
  assert.deepEqual((await next.api(list,browse)).items,[
    {...fresh,revision:2},{...fresh,byRole:true,name:entry.name,description:entry.description,revision:1}
  ]);
  await next.api(save,entry,undefined,409);
  assert.equal((await next.read(token))[1].name,entry.name);
  await next.api('users/author/revoke',{});
  await next.close();
  const last=await fixture(t,{file});
  await last.api('state',undefined,token,401);
  assert.deepEqual((await last.api(list,browse)).items,[{
    ...fresh,byRole:true,name:entry.name,description:entry.description,revision:1,active:false
  }]);
  await last.api(save,clear(1,{byRole:true}));
  assert.deepEqual((await last.api(list,browse)).departments,[]);
  await last.close();
});

test('local in-memory demo can label simulated roles without authenticating employees or creating jobs',async t=>{
  const {inventory,api,p}=await fixture(t,{demo:true});
  await inventory();
  await api(save,{...entry,byRole:true},null);
  const result=await api(list,{...browse,filter:'named'},null);
  assert.deepEqual(result.items,[{...fresh,byRole:true,revision:1,name:entry.name,description:entry.description}]);
  assert.deepEqual(p.access.users(),[]);
  assert.equal(p.sql('SELECT count(*) n FROM jobs').get().n,0);
});
